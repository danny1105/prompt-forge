import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXIT, main, type CliDeps } from '../src/ui/cli/main.js';
import { buildApp, createProvider } from '../src/composition/build.js';
import { defaultConfig } from '../src/config/config.js';
import { createMockProvider, type MockScript } from '../src/adapters/providers/mock-provider.js';
import { MemoryUsageRecorder } from '../src/adapters/usage/memory-usage-recorder.js';
import { okScript } from './helpers.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function harness(script: MockScript = okScript(), over: Partial<CliDeps> = {}, stdinText = '') {
  const home = mkdtempSync(path.join(tmpdir(), 'pf-cli-'));
  dirs.push(home);
  const recorder = new MemoryUsageRecorder();
  const provider = createMockProvider(script);
  let out = '';
  let err = '';
  let sigint: (() => void) | null = null;
  const deps: CliDeps = {
    env: { PROMPTFORGE_HOME: home },
    out: (s) => void (out += s),
    err: (s) => void (err += s),
    stdinIsTTY: false,
    stderrIsTTY: false,
    readStdin: async () => stdinText,
    onSigint: (cb) => {
      sigint = cb;
      return () => void (sigint = null);
    },
    confirm: async () => false,
    buildApp: (o) => buildApp({ ...o, provider, recorder }),
    usageRecorder: () => recorder,
    ...over,
  };
  return { deps, recorder, provider, get out() { return out; }, get err() { return err; }, fire: () => sigint?.() };
}

describe('cli', () => {
  it('generate: prompt on stdout, footer/warnings on stderr, exit 0', async () => {
    const h = harness();
    const code = await main(['generate', 'Add a retry mechanism', '--require', 'Keep it small', '--policy', 'No new deps', '--provider', 'mock'], h.deps);
    expect(code).toBe(EXIT.ok);
    expect(h.out).toContain('Inspect the existing code first');
    expect(h.out).not.toContain('## Objective');
    expect(h.out).toContain('Keep it small');
    expect(h.out).toContain('No new deps');
    expect(h.out).not.toContain('tokens/s');
    expect(h.err).toMatch(/input tokens: \d+ \(estimated\)/);
    expect(h.err).toContain('tokens/s');
    expect(h.provider.calls).toHaveLength(1);
  });
  it('--json prints machine-readable output; --raw prints raw model JSON', async () => {
    const j = harness();
    expect(await main(['generate', 'Add a retry mechanism', '--json'], j.deps)).toBe(0);
    const parsed = JSON.parse(j.out);
    expect(parsed.prompt).toContain('Inspect the existing code first');
    expect(Object.keys(parsed.modelOutput).sort()).toEqual(['constraints', 'critical_literals', 'enhanced_prompt', 'intent']);
    const r = harness();
    expect(await main(['generate', 'Add a retry mechanism', '--raw'], r.deps)).toBe(0);
    expect(JSON.parse(r.out).enhanced_prompt).toContain('Add a retry mechanism');
  });
  it('reads from stdin when text is "-" or absent and piped', async () => {
    const a = harness(okScript(), {}, 'Add a retry mechanism from stdin');
    expect(await main(['generate', '-'], a.deps)).toBe(0);
    expect(a.provider.calls[0]!.user).toContain('from stdin');
    const b = harness(okScript(), {}, 'piped text');
    expect(await main(['generate'], b.deps)).toBe(0);
    expect(b.provider.calls[0]!.user).toContain('piped text');
  });
  it('usage errors exit 2', async () => {
    for (const argv of [[], ['generate', '--bogus', 'x'], ['generate', 'a', 'b'], ['generate', 'x', '--num-ctx', 'abc']]) {
      const h = harness();
      expect(await main(argv, h.deps), argv.join(' ')).toBe(EXIT.usage);
    }
    const empty = harness(okScript(), {}, '   ');
    expect(await main(['generate'], empty.deps)).toBe(EXIT.usage);
    expect(await main(['--help'], harness().deps)).toBe(0);
  });
  it('generation failure exits 3, prints exact rerun command, makes one provider call (non-interactive)', async () => {
    const h = harness({ chunks: ['not json'] });
    const code = await main(['generate', "Add it's retry", '--require', 'R1'], h.deps);
    expect(code).toBe(EXIT.failure);
    expect(h.provider.calls).toHaveLength(1);
    expect(h.err).toContain('Generation failed (invalid-json)');
    expect(h.err).toMatch(/promptforge generate 'Add it'\\''s retry' --require R1 --call-id \S+ --attempt-no 2/);
    expect(h.out).toBe('');
  });
  it('interactive TTY: asks to retry once; yes performs exactly one more attempt', async () => {
    let asked = 0;
    const h = harness({ chunks: ['not json'] }, { stdinIsTTY: true, confirm: async (q) => (asked++, q.includes('Retry once? [y/N]')) });
    const code = await main(['generate', 'Add a retry'], h.deps);
    expect(code).toBe(EXIT.failure);
    expect(asked).toBe(1);
    expect(h.provider.calls).toHaveLength(2);
    expect((await h.recorder.readAll()).map((r) => r.attemptNo)).toEqual([1, 2]);
  });
  it('--call-id/--attempt-no performs a single explicit second attempt', async () => {
    const h = harness();
    expect(await main(['generate', 'Add a retry', '--call-id', 'abc', '--attempt-no', '2'], h.deps)).toBe(0);
    expect(await h.recorder.readAll()).toMatchObject([{ callId: 'abc', attemptNo: 2 }]);
  });
  it('SIGINT aborts, records cancelled, exits 130', async () => {
    const h = harness({ chunks: ['{'], hang: true });
    const p = main(['generate', 'Add a retry'], h.deps);
    await new Promise((r) => setTimeout(r, 20));
    h.fire();
    expect(await p).toBe(EXIT.cancelled);
    expect(await h.recorder.readAll()).toMatchObject([{ status: 'cancelled' }]);
  });
  it('config prints effective config with overrides; usage summarises', async () => {
    const h = harness();
    expect(await main(['config', '--model', 'qwen2.5:7b', '--num-ctx', '8192'], h.deps)).toBe(0);
    const cfg = JSON.parse(h.out);
    expect(cfg).toMatchObject({ model: 'qwen2.5:7b', numCtx: 8192, provider: 'ollama', think: false, timeoutMs: 90000, knowledgeTopN: 3 });
    const u = harness();
    expect(await main(['usage'], u.deps)).toBe(0);
    expect(u.out).toContain('No usage recorded');
    await main(['generate', 'Add a retry'], u.deps);
    const j = harness(okScript(), { usageRecorder: () => u.recorder });
    expect(await main(['usage', '--json'], j.deps)).toBe(0);
    expect(JSON.parse(j.out).total.attempts).toBe(1);
  });
  it('strips terminal escape sequences from output', async () => {
    const h = harness({ chunks: [JSON.stringify({ intent: 'IMPLEMENTATION', enhanced_prompt: 'Add a retry to the \u001b[31mred sender', critical_literals: [] })] });
    await main(['generate', 'Add a retry'], h.deps);
    expect(h.out).not.toContain('\u001b');
  });
  it('provider factory: mock works, unknown rejected, ollama is clear when adapter missing (no network)', async () => {
    expect((await createProvider({ ...defaultConfig, provider: 'mock' })).id).toBe('mock');
    await expect(createProvider({ ...defaultConfig, provider: 'openai' })).rejects.toThrow(/Unknown provider/);
    try {
      expect((await createProvider(defaultConfig)).id).toBe('ollama'); // adapter installed: creation must not touch the network
    } catch (e) {
      expect((e as Error).message).toMatch(/Ollama adapter not installed/);
    }
  });
});
