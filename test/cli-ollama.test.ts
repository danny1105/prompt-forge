import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXIT, main, type CliDeps } from '../src/ui/cli/main.js';
import { buildApp } from '../src/composition/build.js';
import { MemoryUsageRecorder } from '../src/adapters/usage/memory-usage-recorder.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function harness(fetchFn: typeof fetch) {
  const home = mkdtempSync(path.join(tmpdir(), 'pf-oll-'));
  dirs.push(home);
  const recorder = new MemoryUsageRecorder();
  let out = '';
  let err = '';
  const deps: CliDeps = {
    env: { PROMPTFORGE_HOME: home },
    out: (s) => void (out += s),
    err: (s) => void (err += s),
    stdinIsTTY: false,
    stderrIsTTY: false,
    readStdin: async () => '',
    onSigint: () => () => undefined,
    confirm: async () => false,
    buildApp: (o) => buildApp({ ...o, fetchImpl: fetchFn, recorder }),
    usageRecorder: () => recorder,
    checkDataDir: async () => ({ ok: true, detail: 'writable (test)' }),
  };
  return { deps, get out() { return out; }, get err() { return err; } };
}
const tags = (names: string[]) => vi.fn(async () => new Response(JSON.stringify({ models: names.map((name) => ({ name })) }), { status: 200 })) as unknown as typeof fetch;

describe('promptforge models / doctor', () => {
  it('models lists installed models and marks the configured default', async () => {
    const f = tags(['qwen3:8b', 'qwen2.5:7b']);
    const h = harness(f);
    expect(await main(['models'], h.deps)).toBe(EXIT.ok);
    expect(h.out).toContain('* qwen3:8b');
    expect(h.out).toContain('  qwen2.5:7b');
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('models warns with a manual pull hint when the default is missing', async () => {
    const h = harness(tags(['qwen2.5:7b']));
    expect(await main(['models'], h.deps)).toBe(EXIT.ok);
    expect(h.err).toContain('ollama pull qwen3:8b');
  });
  it('doctor reports ok items and exits 0', async () => {
    const h = harness(tags(['qwen3:8b']));
    expect(await main(['doctor'], h.deps)).toBe(EXIT.ok);
    expect(h.out).toMatch(/OK\s+node/);
    expect(h.out).toMatch(/OK\s+ollama/);
    expect(h.out).toMatch(/OK\s+model: qwen3:8b is installed/);
    expect(h.out).toMatch(/OK\s+dataDir/);
  });
  it('doctor reports failures and unknowns honestly when Ollama is down', async () => {
    const h = harness(vi.fn(async () => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch);
    expect(await main(['doctor'], h.deps)).toBe(EXIT.failure);
    expect(h.out).toMatch(/FAIL\s+ollama/);
    expect(h.out).toMatch(/UNKNOWN\s+model/);
  });
  it('doctor flags a missing model with the manual pull command', async () => {
    const h = harness(tags(['other:1b']));
    expect(await main(['doctor'], h.deps)).toBe(EXIT.failure);
    expect(h.out).toContain('ollama pull qwen3:8b');
  });
  it('non-loopback --base-url is refused for generate, models and doctor; no request is made', async () => {
    for (const argv of [['generate', 'Add a retry', '--base-url', 'http://example.com:11434'], ['models', '--base-url', 'http://example.com:11434'], ['doctor', '--base-url', 'http://example.com:11434']]) {
      const f = tags(['qwen3:8b']);
      const h = harness(f);
      const code = await main(argv, h.deps);
      expect(code, argv[0]).toBe(EXIT.failure);
      expect(h.err + h.out).toMatch(/non-loopback/);
      expect(f).not.toHaveBeenCalled();
    }
  });
  it('generate through ollama with a down server fails with exit 3 and one request only', async () => {
    const f = vi.fn(async () => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
    const h = harness(f);
    expect(await main(['generate', 'Add a retry'], h.deps)).toBe(EXIT.failure);
    expect(f).toHaveBeenCalledTimes(1);
    expect(h.err).toMatch(/ollama serve/);
  });
});
