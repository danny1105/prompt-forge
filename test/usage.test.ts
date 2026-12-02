import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JsonlUsageRecorder, resolveDataDir } from '../src/adapters/usage/jsonl-usage-recorder.js';
import { summarizeUsage } from '../src/domain/usage-summary.js';
import type { UsageRecord } from '../src/ports/usage-recorder.js';

const rec = (over: Partial<UsageRecord> = {}): UsageRecord => ({
  callId: 'c1',
  attemptNo: 1,
  sessionId: 's',
  provider: 'ollama',
  model: 'm1',
  operation: 'generate',
  status: 'ok',
  inputTokens: 10,
  outputTokens: 5,
  reasoningTokens: null,
  contextTokensEstimated: 12,
  totalDurationMs: null,
  loadDurationMs: null,
  promptEvalDurationMs: null,
  evalDurationMs: null,
  wallMs: 100,
  ttftMs: null,
  generationTokensPerSec: null,
  costUsd: 0,
  costBasis: 'local-free',
  errorKind: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = () => {
  const d = path.join(mkdtempSync(path.join(tmpdir(), 'pf-')), 'data');
  dirs.push(path.dirname(d));
  return d;
};

describe('jsonl usage recorder', () => {
  it('appends, is idempotent per (callId, attemptNo), and uses 0700/0600 permissions', async () => {
    const dir = tmp();
    const r = new JsonlUsageRecorder(dir);
    expect(await r.record(rec())).toBe(true);
    expect(await r.record(rec({ outputTokens: 999 }))).toBe(false);
    expect(await r.record(rec({ attemptNo: 2 }))).toBe(true);
    // a fresh instance (new process) also ignores duplicates
    expect(await new JsonlUsageRecorder(dir).record(rec())).toBe(false);
    const all = await r.readAll();
    expect(all).toHaveLength(2);
    expect(all[0]!.outputTokens).toBe(5);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(dir, 'usage.jsonl')).mode & 0o777).toBe(0o600);
    expect(readFileSync(path.join(dir, 'usage.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2);
  });
  it('concurrent duplicate writes produce one row', async () => {
    const r = new JsonlUsageRecorder(tmp());
    const results = await Promise.all([r.record(rec()), r.record(rec()), r.record(rec())]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await r.readAll()).toHaveLength(1);
  });
  it('returns [] for a missing file and honours PROMPTFORGE_HOME', async () => {
    expect(await new JsonlUsageRecorder(tmp()).readAll()).toEqual([]);
    expect(resolveDataDir({ PROMPTFORGE_HOME: '/x/y' })).toBe('/x/y');
    expect(resolveDataDir({})).toContain('PromptForge');
  });
});

describe('usage summary', () => {
  it('treats unknown as unknown, never zero', () => {
    const s = summarizeUsage([
      rec({ callId: 'a' }),
      rec({ callId: 'b', inputTokens: null, outputTokens: null, status: 'failed' }),
      rec({ callId: 'c', model: 'm2', inputTokens: null, outputTokens: null, costUsd: null, costBasis: 'unknown' }),
    ]);
    const m1 = s.perModel.find((m) => m.model === 'm1')!;
    expect(m1.inputTokens).toEqual({ value: 10, availableCount: 1, unknownCount: 1 });
    expect(m1.byStatus).toEqual({ ok: 1, failed: 1 });
    const m2 = s.perModel.find((m) => m.model === 'm2')!;
    expect(m2.inputTokens).toEqual({ value: null, availableCount: 0, unknownCount: 1 });
    expect(m2.costUsd.value).toBeNull();
    expect(s.total.attempts).toBe(3);
    expect(s.total.reasoningTokens).toEqual({ value: null, availableCount: 0, unknownCount: 3 });
  });
});
