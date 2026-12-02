import type { Config } from '../../config/config.js';
import type { GenerateRequest, ModelProvider, ProviderUsage, StreamErrorKind, StreamEvent } from '../../ports/model-provider.js';
import { checkLoopbackBaseUrl } from '../../domain/loopback.js';
import { safeDiagnostics } from '../../domain/text.js';

type FetchLike = typeof fetch;

function loopbackOrThrow(baseUrl: string): string {
  const c = checkLoopbackBaseUrl(baseUrl);
  if (!c.ok) throw new Error(c.reason);
  return c.url;
}

const OPEN = '<think>';
const CLOSE = '</think>';

/** Removes <think>...</think> segments from streamed text, even when tags are split across chunks. */
export class ThinkFilter {
  private buf = '';
  private inThink = false;
  /** Characters of suppressed thinking text. */
  thinkChars = 0;

  private static partialSuffix(s: string, tag: string): number {
    for (let k = Math.min(tag.length - 1, s.length); k > 0; k--) if (s.endsWith(tag.slice(0, k))) return k;
    return 0;
  }

  push(text: string): string {
    this.buf += text;
    let out = '';
    for (;;) {
      if (!this.inThink) {
        const i = this.buf.indexOf(OPEN);
        if (i >= 0) {
          out += this.buf.slice(0, i);
          this.buf = this.buf.slice(i + OPEN.length);
          this.inThink = true;
          continue;
        }
        const k = ThinkFilter.partialSuffix(this.buf, OPEN);
        out += this.buf.slice(0, this.buf.length - k);
        this.buf = this.buf.slice(this.buf.length - k);
        return out;
      }
      const i = this.buf.indexOf(CLOSE);
      if (i >= 0) {
        this.thinkChars += i;
        this.buf = this.buf.slice(i + CLOSE.length);
        this.inThink = false;
        continue;
      }
      const k = ThinkFilter.partialSuffix(this.buf, CLOSE);
      this.thinkChars += this.buf.length - k;
      this.buf = this.buf.slice(this.buf.length - k);
      return out;
    }
  }

  /** End of stream: held-back partial tag text is released unless still inside a think block. */
  flush(): string {
    const rest = this.inThink ? '' : this.buf;
    if (this.inThink) this.thinkChars += this.buf.length;
    this.buf = '';
    return rest;
  }
}

const msFromNs = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v / 1e6 : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function classify(status: number | null, text: string, model: string): { kind: StreamErrorKind; message: string } {
  const detail = safeDiagnostics(text, 300);
  if (/memory|alloc/i.test(text)) {
    return { kind: 'out-of-memory', message: `Ollama ran out of memory (${detail}). Use a smaller context (--num-ctx) or a smaller model manually; nothing was changed automatically.` };
  }
  if (status === 404 || /not found/i.test(text)) {
    return { kind: 'model-missing', message: `Model "${model}" is not installed. Install it manually with: ollama pull ${model}` };
  }
  return { kind: 'other', message: status === null ? `Ollama error: ${detail}` : `Ollama returned HTTP ${status}: ${detail}` };
}

/**
 * Ollama adapter (loopback only). Timeout semantics: `req.timeoutMs` bounds the WHOLE request
 * (connect + streaming), not just time-to-first-byte. No retries, no fallback, no model switching.
 * Only one generate call may be in flight per provider (maxConcurrent = 1); a second one throws.
 */
export function createOllamaProvider(config: Config, fetchImpl: FetchLike = fetch): ModelProvider {
  const base = loopbackOrThrow(config.baseUrl);
  let inFlight = false;

  async function getTags(signal: AbortSignal): Promise<string[]> {
    const b = loopbackOrThrow(config.baseUrl);
    let res: Response;
    try {
      res = await fetchImpl(`${b}/api/tags`, { method: 'GET', signal });
    } catch {
      throw new Error(`Cannot reach Ollama at ${b}. Start it with "ollama serve" and check baseUrl.`);
    }
    if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status} for /api/tags.`);
    const json = (await res.json()) as { models?: Array<{ name?: unknown }> };
    return (json.models ?? []).map((m) => m.name).filter((n): n is string => typeof n === 'string');
  }

  return {
    id: 'ollama',

    async health(signal) {
      try {
        const names = await getTags(signal);
        return { ok: true, detail: `Ollama reachable at ${base}; ${names.length} model(s) installed.` };
      } catch (e) {
        return { ok: false, detail: e instanceof Error ? e.message : String(e) };
      }
    },

    listModels: (signal) => getTags(signal),

    async *generate(req: GenerateRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
      if (inFlight) throw new Error('Another Ollama request is already in flight (maxConcurrent = 1); refusing to queue.');
      inFlight = true;
      const ac = new AbortController();
      let timedOut = false;
      const onAbort = () => ac.abort();
      if (signal.aborted) ac.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, req.timeoutMs);
      const aborted = new Promise<'abort'>((resolve) => {
        if (ac.signal.aborted) resolve('abort');
        else ac.signal.addEventListener('abort', () => resolve('abort'), { once: true });
      });
      const stopEvent = (): StreamEvent =>
        timedOut
          ? { t: 'error', kind: 'timeout', message: `Request timed out after ${req.timeoutMs} ms.` }
          : { t: 'done', reason: 'cancelled' };
      const started = Date.now();
      const think = new ThinkFilter();
      let thinkingSeen = 0;
      let firstToken = false;
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

      try {
        const body = JSON.stringify({
          model: req.model,
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
          stream: true,
          think: req.think,
          ...(req.format ? { format: req.format } : {}),
          keep_alive: req.keepAlive,
          options: { temperature: req.temperature, num_ctx: req.numCtx, num_predict: req.numPredict },
        });
        let res: Response;
        try {
          const pending = fetchImpl(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: ac.signal });
          pending.catch(() => undefined); // avoid unhandled rejection if abort wins the race
          const r = await Promise.race([pending, aborted]);
          if (r === 'abort') {
            yield stopEvent();
            return;
          }
          res = r;
        } catch {
          if (ac.signal.aborted) {
            yield stopEvent();
            return;
          }
          yield { t: 'error', kind: 'unavailable', message: `Cannot reach Ollama at ${base}. Start it with "ollama serve" and check baseUrl.` };
          return;
        }
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          const c = classify(res.status, text, req.model);
          yield { t: 'error', ...c };
          return;
        }
        if (!res.body) {
          yield { t: 'error', kind: 'invalid-response', message: 'Ollama response had no body.' };
          return;
        }
        reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finished = false;

        const handleLine = function* (line: string): Generator<StreamEvent> {
          let obj: Record<string, unknown>;
          try {
            obj = JSON.parse(line) as Record<string, unknown>;
          } catch {
            yield { t: 'error', kind: 'invalid-response', message: `Malformed JSON line from Ollama: "${safeDiagnostics(line, 80)}"` };
            finished = true;
            return;
          }
          if (typeof obj.error === 'string') {
            yield { t: 'error', ...classify(null, obj.error, req.model) };
            finished = true;
            return;
          }
          const msg = (obj.message ?? {}) as { content?: unknown; thinking?: unknown };
          if (typeof msg.thinking === 'string') thinkingSeen += msg.thinking.length; // never emitted
          const emit = function* (text: string): Generator<StreamEvent> {
            if (!text) return;
            if (!firstToken) {
              firstToken = true;
              yield { t: 'first-token', atMs: Date.now() - started };
            }
            yield { t: 'delta', text };
          };
          if (typeof msg.content === 'string') yield* emit(think.push(msg.content));
          if (obj.done === true) {
            yield* emit(think.flush());
            const usage: ProviderUsage & { thinkingChars: number | null } = {
              inputTokens: count(obj.prompt_eval_count),
              outputTokens: count(obj.eval_count),
              reasoningTokens: null,
              totalDurationMs: msFromNs(obj.total_duration),
              loadDurationMs: msFromNs(obj.load_duration),
              promptEvalDurationMs: msFromNs(obj.prompt_eval_duration),
              evalDurationMs: msFromNs(obj.eval_duration),
              thinkingChars: think.thinkChars + thinkingSeen > 0 ? think.thinkChars + thinkingSeen : null,
            };
            yield { t: 'usage', usage };
            yield { t: 'done', reason: obj.done_reason === 'length' ? 'length' : 'stop' };
            finished = true;
          }
        };

        while (!finished) {
          let chunk: Awaited<ReturnType<typeof reader.read>> | 'abort';
          try {
            const pendingRead = reader.read();
            pendingRead.catch(() => undefined);
            chunk = await Promise.race([pendingRead, aborted]);
          } catch {
            if (ac.signal.aborted) {
              yield stopEvent();
              return;
            }
            yield { t: 'error', kind: 'unavailable', message: 'Connection to Ollama was lost mid-stream.' };
            return;
          }
          if (chunk === 'abort') {
            yield stopEvent();
            return;
          }
          if (chunk.done) {
            buffer += decoder.decode();
            const last = buffer.trim();
            buffer = '';
            if (last) yield* handleLine(last);
            if (!finished) yield { t: 'error', kind: 'invalid-response', message: 'Ollama stream ended without a final done message.' };
            return;
          }
          buffer += decoder.decode(chunk.value, { stream: true });
          let nl: number;
          while (!finished && (nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (line) yield* handleLine(line);
          }
        }
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (reader) void reader.cancel().catch(() => undefined);
        inFlight = false;
      }
    },
  };
}
