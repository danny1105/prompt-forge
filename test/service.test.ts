import { describe, expect, it } from 'vitest';
import { makeService, okScript, validOutput } from './helpers.js';

const input = { text: 'Add retries to the weekly report email over SMTP', requires: ['Keep it simple'], policies: ['Never email customers directly'] };

describe('generate service', () => {
  it('success: one provider call, rendered prompt with code-owned policies, usage recorded', async () => {
    const { service, provider, recorder } = makeService({ ...okScript(), usage: { inputTokens: 100, outputTokens: 50, evalDurationMs: 1000 }, delayMs: 1 });
    const deltas: string[] = [];
    const r = await service.generate(input, { onDelta: (t) => deltas.push(t) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]!.format).toBeTruthy();
    expect(provider.calls[0]!.user).toContain('Add retries to the weekly report email over SMTP');
    expect(deltas.join('')).toBe(JSON.stringify(validOutput()));
    expect(r.rendered).toContain('Never email customers directly');
    expect(r.rendered).toContain('Keep it simple');
    expect(r.intent).toBe('IMPLEMENTATION');
    expect(r.matches[0]!.entry.id).toBe('email-delivery');
    expect(r.meta.inputTokens).toEqual({ value: 100, basis: 'exact' });
    expect(r.meta.tokensPerSec).toBe(50);
    const recs = await recorder.readAll();
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ status: 'ok', attemptNo: 1, inputTokens: 100, outputTokens: 50, generationTokensPerSec: 50 });
    expect(recs[0]!.ttftMs).not.toBeNull();
    expect(recs[0]!.reasoningTokens).toBeNull();
  });

  it('unknown usage stays null, never 0', async () => {
    const { service, recorder } = makeService(okScript());
    const r = await service.generate(input);
    expect(r.ok).toBe(true);
    const [rec] = await recorder.readAll();
    expect(rec).toMatchObject({ inputTokens: null, outputTokens: null, generationTokensPerSec: null, costUsd: null });
    expect(rec!.contextTokensEstimated).toBeGreaterThan(0);
    if (r.ok) expect(r.meta.inputTokens.basis).toBe('estimated');
  });

  it('invalid JSON: structured failure, redacted diagnostics, exactly one call, failed attempt recorded', async () => {
    const { service, provider, recorder } = makeService({ chunks: ['password=hunter2hunter2 {not json'] });
    const r = await service.generate(input);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.kind).toBe('invalid-json');
    expect(r.retryable).toBe(true);
    expect(r.diagnostics).toContain('[REDACTED]');
    expect(r.diagnostics).not.toContain('hunter2hunter2');
    expect(provider.calls).toHaveLength(1);
    expect(await recorder.readAll()).toMatchObject([{ status: 'invalid', errorKind: 'invalid-json' }]);
  });

  it('diagnostics are capped at 500 chars', async () => {
    const { service } = makeService({ chunks: ['x'.repeat(3000)] });
    const r = await service.generate(input);
    expect(!r.ok && r.diagnostics.length).toBe(500);
  });

  it('schema failure', async () => {
    const { service, provider } = makeService({ chunks: ['{"intent":"GENERAL","enhanced_prompt": 1}'] });
    const r = await service.generate(input);
    expect(!r.ok && r.kind).toBe('schema-invalid');
    expect(provider.calls).toHaveLength(1);
  });

  it('truncation (done: length) is a failure, no silent retry, limits unchanged', async () => {
    const { service, provider, recorder } = makeService({ chunks: ['{"objective":"x'], truncate: true });
    const r = await service.generate(input);
    expect(!r.ok && r.kind).toBe('truncated');
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]!.numPredict).toBe(1024);
    expect(provider.calls[0]!.numCtx).toBe(4096);
    expect(await recorder.readAll()).toMatchObject([{ status: 'invalid', errorKind: 'truncated' }]);
  });

  it('timeout', async () => {
    const { service, provider, recorder } = makeService({ chunks: ['{'], hang: true }, { timeoutMs: 30 });
    const r = await service.generate(input);
    expect(!r.ok && r.kind).toBe('timeout');
    expect(provider.calls).toHaveLength(1);
    expect(await recorder.readAll()).toMatchObject([{ status: 'timeout' }]);
  });

  it('cancellation mid-stream is recorded as cancelled', async () => {
    const { service, provider, recorder } = makeService({ chunks: ['{"objective"', ':"x"}'] });
    const ac = new AbortController();
    const r = await service.generate(input, { signal: ac.signal, onDelta: () => ac.abort() });
    expect(!r.ok && r.kind).toBe('cancelled');
    expect(!r.ok && r.retryable).toBe(false);
    expect(provider.calls).toHaveLength(1);
    expect(await recorder.readAll()).toMatchObject([{ status: 'cancelled' }]);
  });

  it('provider error and thrown exceptions', async () => {
    const a = makeService({ chunks: [], error: { kind: 'unavailable', message: 'connection refused' } });
    const ra = await a.service.generate(input);
    expect(!ra.ok && ra.kind).toBe('provider-error');
    expect(!ra.ok && ra.message).toContain('connection refused');
    expect(await a.recorder.readAll()).toMatchObject([{ status: 'failed', errorKind: 'provider-error' }]);
    const b = makeService({ chunks: [], throws: 'boom' });
    const rb = await b.service.generate(input);
    expect(!rb.ok && rb.message).toContain('boom');
    expect(b.provider.calls).toHaveLength(1);
  });

  it('context overflow fails before any provider call and never raises num_ctx', async () => {
    const { service, provider, recorder } = makeService(okScript(), { numCtx: 1500, numPredict: 1024 });
    const r = await service.generate(input);
    expect(!r.ok && r.kind).toBe('context-overflow');
    expect(provider.calls).toHaveLength(0);
    expect(await recorder.readAll()).toHaveLength(1);
  });

  it('explicit second attempt reuses callId with attemptNo + 1; usage is idempotent per attempt', async () => {
    const { service, provider, recorder } = makeService({ chunks: ['nope'] });
    const first = await service.generate(input);
    expect(provider.calls).toHaveLength(1);
    const second = await service.attempt(first.callId, first.attemptNo + 1, input);
    expect(second.callId).toBe(first.callId);
    expect(second.attemptNo).toBe(2);
    expect(provider.calls).toHaveLength(2);
    // re-running the same attempt number must not duplicate the usage row
    await service.attempt(first.callId, 2, input);
    const recs = await recorder.readAll();
    expect(recs.map((r) => `${r.callId}#${r.attemptNo}`)).toEqual([`${first.callId}#1`, `${first.callId}#2`]);
  });

  it('intent override and bad intent', async () => {
    const { service } = makeService(okScript());
    const r = await service.generate({ ...input, intent: 'security' });
    expect(r.ok && r.intent).toBe('IMPLEMENTATION'); // legacy 'security' maps to IMPLEMENTATION
    const bad = await service.generate({ ...input, intent: 'zzz' });
    expect(!bad.ok && bad.kind).toBe('bad-input');
  });

  it('model-supplied thinking tags are stripped before parsing and never rendered', async () => {
    const { service } = makeService({ chunks: ['<think>secret reasoning</think>', JSON.stringify(validOutput())] });
    const r = await service.generate(input);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.rendered).not.toContain('secret reasoning');
  });
});
