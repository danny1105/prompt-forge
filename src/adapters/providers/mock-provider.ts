import type { GenerateRequest, ModelProvider, ProviderUsage, StreamEvent, StreamErrorKind } from '../../ports/model-provider.js';

export interface MockScript {
  /** Chunks streamed as deltas. */
  chunks?: string[];
  /** Usage event emitted before done. Omit for none. */
  usage?: Partial<ProviderUsage>;
  /** Delay before each chunk (abortable). */
  delayMs?: number;
  /** Emit an error event after the chunks. */
  error?: { kind: StreamErrorKind; message: string };
  /** Finish with done:length. */
  truncate?: boolean;
  /** After the chunks, wait until aborted, then finish as cancelled. */
  hang?: boolean;
  /** Throw from the generator after the chunks. */
  throws?: string;
}

const nullUsage: ProviderUsage = {
  inputTokens: null,
  outputTokens: null,
  reasoningTokens: null,
  totalDurationMs: null,
  loadDurationMs: null,
  promptEvalDurationMs: null,
  evalDurationMs: null,
};

function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export interface MockProvider extends ModelProvider {
  readonly calls: GenerateRequest[];
}

export function createMockProvider(script: MockScript = {}): MockProvider {
  const calls: GenerateRequest[] = [];
  return {
    id: 'mock',
    calls,
    async *generate(req: GenerateRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
      calls.push(req);
      const chunks = script.chunks ?? [JSON.stringify(DEFAULT_MOCK_RESPONSE)];
      const start = Date.now();
      let first = true;
      for (const chunk of chunks) {
        if (script.delayMs) await sleep(script.delayMs, signal);
        if (signal.aborted) {
          yield { t: 'done', reason: 'cancelled' };
          return;
        }
        if (first) {
          first = false;
          yield { t: 'first-token', atMs: Date.now() - start };
        }
        yield { t: 'delta', text: chunk };
      }
      if (script.hang) {
        await new Promise<void>((resolve) => {
          if (signal.aborted) return resolve();
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        yield { t: 'done', reason: 'cancelled' };
        return;
      }
      if (script.throws) throw new Error(script.throws);
      if (script.error) {
        yield { t: 'error', kind: script.error.kind, message: script.error.message };
        return;
      }
      if (script.usage) yield { t: 'usage', usage: { ...nullUsage, ...script.usage } };
      yield { t: 'done', reason: script.truncate ? 'length' : 'stop' };
    },
    async health() {
      return { ok: true, detail: 'mock provider' };
    },
    async listModels() {
      return ['mock'];
    },
  };
}

/** Used by `--provider mock` when no script is supplied. */
export const DEFAULT_MOCK_RESPONSE = {
  intent: 'IMPLEMENTATION',
  enhanced_prompt: 'Implement the change described in the request below. Inspect the existing code and conventions first, keep the change scoped, and verify the behaviour the user asked for.',
  critical_literals: [] as string[],
};
