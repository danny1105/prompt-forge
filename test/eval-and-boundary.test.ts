import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadFixtures, runFixtureWithMock } from '../eval/run.js';
import { loadConfig } from '../src/config/config.js';

describe('eval fixtures (mock provider; verifies the pipeline, not any real model)', () => {
  const fixtures = loadFixtures();
  it('has the 5 original fixtures plus the intent fixtures', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(17);
  });
  for (const f of fixtures) {
    it(`fixture ${f.id}`, async () => {
      const report = await runFixtureWithMock(f);
      expect(report.failures).toEqual([]);
      expect(report.passed).toBe(true);
    });
  }
  it('SMTP knowledge does not trigger on the UI fixture', async () => {
    const ui = fixtures.find((f) => f.id.startsWith('04'))!;
    const r = await runFixtureWithMock(ui);
    expect(r.result.ok && r.result.matches).toEqual([]);
    expect(r.result.ok && r.result.rendered).not.toMatch(/SMTP/i);
  });
});

describe('config', () => {
  it('defaults match the design', () => {
    const c = loadConfig({ dataDir: '/nonexistent', env: {} });
    expect(c).toMatchObject({ provider: 'ollama', model: 'qwen3:8b', baseUrl: 'http://localhost:11434', think: false, stream: true, keepAlive: '2m', temperature: 0.2, numCtx: 4096, numPredict: 1024, timeoutMs: 90000, maxConcurrent: 1, globalPolicies: [], knowledgeTopN: 3, maxWords: 1800 });
  });
  it('precedence: file < env < flags; invalid values rejected', () => {
    const readFile = () => JSON.stringify({ model: 'from-file', numCtx: 2048 });
    const c = loadConfig({ dataDir: '/d', readFile, env: { PROMPTFORGE_MODEL: 'from-env' }, overrides: { numCtx: 8192, model: undefined } });
    expect(c.model).toBe('from-env');
    expect(c.numCtx).toBe(8192);
    expect(() => loadConfig({ dataDir: '/d', env: { PROMPTFORGE_NUM_CTX: 'abc' } })).toThrow(/Invalid configuration/);
  });
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('import boundaries', () => {
  const forbidden = /\bfetch\s*\(|node:net|node:http|node:https|node:child_process|\bfrom\s+['"](?:net|http|https|child_process)['"]/;
  for (const layer of ['src/domain', 'src/app', 'src/ports']) {
    it(`${layer} has no network or process I/O`, () => {
      for (const file of walk(layer)) {
        expect(readFileSync(file, 'utf8'), file).not.toMatch(forbidden);
      }
    });
  }
  it('domain does not import fs or higher layers', () => {
    for (const file of walk('src/domain')) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/from\s+['"]node:(fs|fs\/promises|os)['"]/);
      expect(text, file).not.toMatch(/from\s+['"]\.\.\/(?:\.\.\/)?(?:app|adapters|ui|composition)\//);
    }
  });
});
