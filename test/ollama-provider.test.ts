import { describe, expect, it, vi } from 'vitest';
import { createOllamaProvider, ThinkFilter } from '../src/adapters/providers/ollama-provider.js';
import { GenerateService } from '../src/app/generate-service.js';
import { MemoryUsageRecorder } from '../src/adapters/usage/memory-usage-recorder.js';
import { defaultConfig, type Config } from '../src/config/config.js';
import type { GenerateRequest, StreamEvent } from '../src/ports/model-provider.js';
import { knowledge, validOutput } from './helpers.js';

const enc = new TextEncoder();
const L = (o: object) => JSON.stringify(o) + '\n';
const chunk = (s: string) => L({ message: { role: 'assistant', content: s }, done: false });
const final = (extra: object = {}) => L({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', ...extra });
const STATS = { prompt_eval_count: 100, eval_count: 50, total_duration: 2e9, load_duration: 1e8, prompt_eval_duration: 5e8, eval_duration: 1e9 };

function streamOf(parts: string[], hang = false): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < parts.length) c.enqueue(enc.encode(parts[i++]!));
      else if (!hang) c.close();
      else return new Promise<void>(() => undefined);
    },
  });
}
const ok = (parts: string[], hang = false) => new Response(streamOf(parts, hang), { status: 200 });
const mkFetch = (h: (url: string, init?: RequestInit) => Promise<Response> | Response) =>
  vi.fn(async (url: string | URL | Request, init?: RequestInit) => h(String(url), init)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

const req = (over: Partial<GenerateRequest> = {}): GenerateRequest => ({
  callId: 'c', model: 'qwen3:8b', system: 'SYS-RULES', user: 'SUPERSECRETPROMPT', format: { type: 'object' }, think: false,
  temperature: 0.2, numCtx: 4096, numPredict: 1024, keepAlive: '2m', timeoutMs: 90000, ...over,
});
async function collect(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const text = (evs: StreamEvent[]) => evs.flatMap((e) => (e.t === 'delta' ? [e.text] : [])).join('');
const last = (evs: StreamEvent[]) => evs[evs.length - 1]!;
const cfg = (over: Partial<Config> = {}): Config => ({ ...defaultConfig, ...over });

describe('ollama provider: request and streaming', () => {
  it('sends exactly the expected request and maps stream + usage', async () => {
    const f = mkFetch(() => ok([chunk('{"a"'), chunk(':1}'), final(STATS)]));
    const evs = await collect(createOllamaProvider(cfg(), f).generate(req(), new AbortController().signal));
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = (f as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
    expect(url).toBe('http://localhost:11434/api/chat');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string);
    expect(Object.keys(body).sort()).toEqual(['format', 'keep_alive', 'messages', 'model', 'options', 'stream', 'think']);
    expect(body).toMatchObject({ model: 'qwen3:8b', stream: true, think: false, keep_alive: '2m', format: { type: 'object' }, options: { temperature: 0.2, num_ctx: 4096, num_predict: 1024 } });
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user']);
    expect(evs.map((e) => e.t)).toEqual(['first-token', 'delta', 'delta', 'usage', 'done']);
    expect(text(evs)).toBe('{"a":1}');
    const u = evs.find((e) => e.t === 'usage');
    expect(u && u.t === 'usage' && u.usage).toMatchObject({ inputTokens: 100, outputTokens: 50, reasoningTokens: null, totalDurationMs: 2000, loadDurationMs: 100, promptEvalDurationMs: 500, evalDurationMs: 1000, thinkingChars: null });
    expect(last(evs)).toEqual({ t: 'done', reason: 'stop' });
  });

  it('missing usage fields stay null, never 0', async () => {
    const f = mkFetch(() => ok([chunk('x'), final()]));
    const evs = await collect(createOllamaProvider(cfg(), f).generate(req(), new AbortController().signal));
    const u = evs.find((e) => e.t === 'usage');
    expect(u && u.t === 'usage' && Object.values(u.usage)).toEqual([null, null, null, null, null, null, null, null]);
  });

  it('handles split lines, multiple lines per chunk, blank lines and a trailing line without newline', async () => {
    const whole = chunk('ab') + '\n' + chunk('cd') + chunk('ef') + final(STATS).trimEnd();
    for (const size of [1, 3, 7, 1000]) {
      const parts = whole.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!;
      const f = mkFetch(() => ok(parts));
      const evs = await collect(createOllamaProvider(cfg(), f).generate(req(), new AbortController().signal));
      expect(text(evs), `size ${size}`).toBe('abcdef');
      expect(last(evs)).toEqual({ t: 'done', reason: 'stop' });
    }
  });

  it('malformed line -> invalid-response with no prompt content', async () => {
    const f = mkFetch(() => ok([chunk('a'), 'this is not json\n', chunk('b')]));
    const evs = await collect(createOllamaProvider(cfg(), f).generate(req(), new AbortController().signal));
    expect(text(evs)).toBe('a');
    const e = last(evs);
    expect(e).toMatchObject({ t: 'error', kind: 'invalid-response' });
    expect(JSON.stringify(e)).not.toContain('SUPERSECRETPROMPT');
  });

  it('stream ending without done and empty body are invalid-response', async () => {
    const a = await collect(createOllamaProvider(cfg(), mkFetch(() => ok([chunk('a')]))).generate(req(), new AbortController().signal));
    expect(last(a)).toMatchObject({ t: 'error', kind: 'invalid-response' });
    const b = await collect(createOllamaProvider(cfg(), mkFetch(() => new Response(null, { status: 200 }))).generate(req(), new AbortController().signal));
    expect(last(b)).toMatchObject({ t: 'error', kind: 'invalid-response' });
  });

  it('done_reason length -> done length', async () => {
    const f = mkFetch(() => ok([chunk('{"a'), final({ done_reason: 'length', ...STATS })]));
    const evs = await collect(createOllamaProvider(cfg(), f).generate(req(), new AbortController().signal));
    expect(last(evs)).toEqual({ t: 'done', reason: 'length' });
  });
});

describe('ollama provider: thinking suppression', () => {
  it('never emits message.thinking and strips <think> tags split across chunks', async () => {
    const f = mkFetch(() =>
      ok([
        L({ message: { thinking: 'secret' }, done: false }),
        chunk('<thi'),
        chunk('nk>hid'),
        chunk('den</th'),
        chunk('ink>{"a":'),
        L({ message: { content: '1}', thinking: 'secret' }, done: false }),
        final(STATS),
      ]),
    );
    const evs = await collect(createOllamaProvider(cfg(), f).generate(req(), new AbortController().signal));
    expect(text(evs)).toBe('{"a":1}');
    expect(JSON.stringify(evs)).not.toMatch(/secret|hidden/);
    const u = evs.find((e) => e.t === 'usage');
    expect(u && u.t === 'usage' && u.usage.thinkingChars).toBe(12 + 6);
    expect(u && u.t === 'usage' && u.usage.reasoningTokens).toBeNull();
  });
  it('ThinkFilter keeps partial tag text that never completes', () => {
    const t = new ThinkFilter();
    expect(t.push('a < b <th') + t.flush()).toBe('a < b <th');
  });
});

describe('ollama provider: errors, cancel, timeout', () => {
  it('cancellation mid-stream -> done cancelled, single fetch', async () => {
    const f = mkFetch(() => ok([chunk('a')], true));
    const ac = new AbortController();
    const evs: StreamEvent[] = [];
    for await (const e of createOllamaProvider(cfg(), f).generate(req(), ac.signal)) {
      evs.push(e);
      if (e.t === 'delta') ac.abort();
    }
    expect(last(evs)).toEqual({ t: 'done', reason: 'cancelled' });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('timeout is a distinct error kind', async () => {
    const f = mkFetch(() => ok([chunk('a')], true));
    const evs = await collect(createOllamaProvider(cfg(), f).generate(req({ timeoutMs: 30 }), new AbortController().signal));
    expect(last(evs)).toMatchObject({ t: 'error', kind: 'timeout' });
  });
  it('connection failure -> unavailable with start hint', async () => {
    const f = mkFetch(() => Promise.reject(new TypeError('fetch failed')));
    const e = last(await collect(createOllamaProvider(cfg(), f).generate(req(), new AbortController().signal)));
    expect(e).toMatchObject({ t: 'error', kind: 'unavailable' });
    expect(JSON.stringify(e)).toMatch(/ollama serve/);
  });
  it('404 -> model-missing with exact pull hint; never pulls', async () => {
    const f = mkFetch(() => new Response('{"error":"model \\"x\\" not found, try pulling it first"}', { status: 404 }));
    const e = last(await collect(createOllamaProvider(cfg(), f).generate(req(), new AbortController().signal)));
    expect(e).toMatchObject({ t: 'error', kind: 'model-missing' });
    expect((e as { message: string }).message).toContain('ollama pull qwen3:8b');
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('out-of-memory via HTTP body and via mid-stream error', async () => {
    const a = last(await collect(createOllamaProvider(cfg(), mkFetch(() => new Response('{"error":"model requires more system memory"}', { status: 500 }))).generate(req(), new AbortController().signal)));
    expect(a).toMatchObject({ t: 'error', kind: 'out-of-memory' });
    const b = last(await collect(createOllamaProvider(cfg(), mkFetch(() => ok([chunk('a'), L({ error: 'failed to allocate buffer' })]))).generate(req(), new AbortController().signal)));
    expect(b).toMatchObject({ t: 'error', kind: 'out-of-memory' });
    expect((b as { message: string }).message).toMatch(/smaller context|smaller model/);
  });
  it('other non-2xx -> other with status and no prompt text', async () => {
    const e = last(await collect(createOllamaProvider(cfg(), mkFetch(() => new Response('boom password=hunter2hunter2', { status: 503 }))).generate(req(), new AbortController().signal)));
    expect(e).toMatchObject({ t: 'error', kind: 'other' });
    const m = (e as { message: string }).message;
    expect(m).toContain('503');
    expect(m).not.toContain('hunter2hunter2');
    expect(m).not.toContain('SUPERSECRETPROMPT');
  });
  it('second concurrent request is rejected, not queued', async () => {
    const f = mkFetch(() => new Promise<Response>(() => undefined));
    const p = createOllamaProvider(cfg(), f);
    const ac = new AbortController();
    const first = p.generate(req(), ac.signal)[Symbol.asyncIterator]();
    const pending = first.next();
    await expect(p.generate(req(), new AbortController().signal)[Symbol.asyncIterator]().next()).rejects.toThrow(/already in flight/);
    ac.abort();
    expect((await pending).value).toEqual({ t: 'done', reason: 'cancelled' });
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('ollama provider: loopback only, health, models', () => {
  it('refuses non-loopback hosts and credentials; accepts loopback forms', () => {
    for (const u of ['http://example.com:11434', 'http://192.168.1.5:11434', 'http://localhost.evil.com', 'http://user:pw@localhost:11434', 'ftp://localhost']) {
      expect(() => createOllamaProvider(cfg({ baseUrl: u }), mkFetch(() => ok([]))), u).toThrow();
    }
    expect(() => createOllamaProvider(cfg({ baseUrl: 'http://example.com' }), mkFetch(() => ok([])))).toThrow(/non-loopback.*future authorization/s);
    for (const u of ['http://localhost:11434', 'http://127.0.0.1:11434/', 'http://[::1]:11434']) {
      expect(() => createOllamaProvider(cfg({ baseUrl: u }), mkFetch(() => ok([]))), u).not.toThrow();
    }
  });
  it('health and listModels use GET /api/tags and report failures honestly', async () => {
    const f = mkFetch(() => new Response(JSON.stringify({ models: [{ name: 'qwen3:8b' }, { name: 'qwen2.5:7b' }] }), { status: 200 }));
    const p = createOllamaProvider(cfg(), f);
    expect(await p.listModels!(new AbortController().signal)).toEqual(['qwen3:8b', 'qwen2.5:7b']);
    expect(await p.health!(new AbortController().signal)).toMatchObject({ ok: true });
    expect((f as unknown as { mock: { calls: string[][] } }).mock.calls[0]![0]).toBe('http://localhost:11434/api/tags');
    const down = createOllamaProvider(cfg(), mkFetch(() => Promise.reject(new TypeError('fetch failed'))));
    expect(await down.health!(new AbortController().signal)).toMatchObject({ ok: false });
    await expect(down.listModels!(new AbortController().signal)).rejects.toThrow(/ollama serve/);
  });
});

describe('through the generate service with the ollama adapter', () => {
  function svc(f: typeof fetch, over: Partial<Config> = {}) {
    const config = cfg(over);
    const recorder = new MemoryUsageRecorder();
    return { recorder, service: new GenerateService({ provider: createOllamaProvider(config, f), recorder, config, knowledge: knowledge() }) };
  }
  const input = { text: 'SUPERSECRETPROMPT: add retries to the weekly email', requires: [], policies: [] };
  const good = JSON.stringify(validOutput());

  it('success records exact provider usage as local-free', async () => {
    const { service, recorder } = svc(mkFetch(() => ok([chunk(good), final(STATS)])));
    const r = await service.generate(input);
    expect(r.ok).toBe(true);
    expect(await recorder.readAll()).toMatchObject([{ provider: 'ollama', status: 'ok', inputTokens: 100, outputTokens: 50, evalDurationMs: 1000, generationTokensPerSec: 50, costUsd: 0, costBasis: 'local-free' }]);
  });
  it('schema-invalid output (valid stream) is a recorded failure with one fetch', async () => {
    const f = mkFetch(() => ok([chunk('{"objective":1}'), final(STATS)]));
    const { service, recorder } = svc(f);
    const r = await service.generate(input);
    expect(!r.ok && r.kind).toBe('schema-invalid');
    expect(f).toHaveBeenCalledTimes(1);
    expect(await recorder.readAll()).toMatchObject([{ status: 'invalid', errorKind: 'schema-invalid', outputTokens: 50 }]);
  });
  it('truncation is recorded, not retried, limits unchanged', async () => {
    const f = mkFetch(() => ok([chunk('{"objective":"x'), final({ done_reason: 'length', ...STATS })]));
    const { service, recorder } = svc(f);
    const r = await service.generate(input);
    expect(!r.ok && r.kind).toBe('truncated');
    expect(f).toHaveBeenCalledTimes(1);
    const body = JSON.parse(((f as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]![1].body) as string);
    expect(body.options).toMatchObject({ num_ctx: 4096, num_predict: 1024 });
    expect(await recorder.readAll()).toMatchObject([{ status: 'invalid', errorKind: 'truncated' }]);
  });
  it('failures (503, connection, timeout, cancel) are recorded; no retry, no fallback host', async () => {
    for (const [name, handler, kind, status] of [
      ['503', () => new Response('nope', { status: 503 }), 'provider-error', 'failed'],
      ['conn', () => Promise.reject(new TypeError('fetch failed')), 'provider-error', 'failed'],
    ] as const) {
      const f = mkFetch(handler);
      const { service, recorder } = svc(f);
      const r = await service.generate(input);
      expect(!r.ok && r.kind, name).toBe(kind);
      expect(f, name).toHaveBeenCalledTimes(1);
      for (const c of (f as unknown as { mock: { calls: string[][] } }).mock.calls) expect(c[0]).toMatch(/^http:\/\/localhost:11434\//);
      expect((await recorder.readAll())[0]!.status).toBe(status);
      expect(JSON.stringify(r)).not.toContain('SUPERSECRETPROMPT');
    }
    const t = svc(mkFetch(() => ok([chunk('{')], true)), { timeoutMs: 40 });
    const rt = await t.service.generate(input);
    expect(!rt.ok && rt.kind).toBe('timeout');
    const ac = new AbortController();
    const c = svc(mkFetch(() => ok([chunk('{'), chunk('x')], true)));
    const rc = await c.service.generate(input, { signal: ac.signal, onDelta: () => ac.abort() });
    expect(!rc.ok && rc.kind).toBe('cancelled');
    expect((await c.recorder.readAll())[0]!.status).toBe('cancelled');
  });
  it('thinking never reaches the rendered prompt; diagnostic is recorded', async () => {
    const { service, recorder } = svc(mkFetch(() => ok([L({ message: { thinking: 'PRIVATE-REASONING' }, done: false }), chunk('<think>PRIVATE-TAGS</think>' + good), final(STATS)])));
    const r = await service.generate(input);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/PRIVATE/);
    expect((await recorder.readAll())[0]!.thinkingChars).toBe('PRIVATE-REASONING'.length + 'PRIVATE-TAGS'.length);
  });
  it('invalid-response diagnostics hold no prompt text', async () => {
    const { service } = svc(mkFetch(() => ok(['garbage\n'])));
    const r = await service.generate(input);
    expect(!r.ok && r.kind).toBe('provider-error');
    expect(JSON.stringify(r)).not.toContain('SUPERSECRETPROMPT');
  });
});
