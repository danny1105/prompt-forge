import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { EXIT, main, type CliDeps } from '../src/ui/cli/main.js';
import { buildApp } from '../src/composition/build.js';
import { createMockProvider } from '../src/adapters/providers/mock-provider.js';
import { MemoryUsageRecorder } from '../src/adapters/usage/memory-usage-recorder.js';

const root = path.resolve(import.meta.dirname, '..');
const entry = path.join(root, 'dist/ui/cli/main.js');
const tmps: string[] = [];
const mk = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'pf-g-'));
  tmps.push(d);
  return d;
};
afterAll(() => tmps.forEach((d) => rmSync(d, { recursive: true, force: true })));

function inproc(argv: string[], stdin = '', tty = false) {
  const recorder = new MemoryUsageRecorder();
  const provider = createMockProvider();
  let out = '';
  let err = '';
  const deps: CliDeps = {
    env: { PROMPTFORGE_HOME: mk() },
    out: (s) => void (out += s),
    err: (s) => void (err += s),
    stdinIsTTY: tty,
    stderrIsTTY: false,
    readStdin: async () => stdin,
    onSigint: () => () => {},
    confirm: async () => false,
    buildApp: (o) => buildApp({ ...o, provider, recorder }),
    usageRecorder: () => recorder,
  };
  return main(argv, deps).then((code) => ({ code, out, err, provider }));
}

function run(bin: string, args: string[], cwd: string, input = '') {
  const home = mk();
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, input, encoding: 'utf8', env: { PATH: process.env.PATH, PROMPTFORGE_HOME: home } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('default generation (in-process)', () => {
  it('bare text behaves like generate', async () => {
    const a = await inproc(['Add a retry mechanism']);
    const b = await inproc(['generate', 'Add a retry mechanism']);
    expect(a.code).toBe(0);
    expect(a.out).toBe(b.out);
    expect(a.out).toContain('Implement the change described');
    expect(a.out).not.toMatch(/^## (Objective|Requirements)/m); // minimal rendering: no automatic headings
  });
  it('leading generate flag, multiline text, piped stdin', async () => {
    const a = await inproc(['--require', 'Keep small', 'line one\nline two "q" $HOME']);
    expect(a.code).toBe(0);
    expect(a.out).toContain('Keep small');
    const s = await inproc([], 'from stdin');
    expect(s.code).toBe(0);
    expect(s.out).toContain('Implement the change described');
  });
  it('no args on TTY prints help; --help/--version/help work', async () => {
    const t = await inproc([], '', true);
    expect(t.out).toContain('Usage:');
    expect((await inproc(['--help'])).code).toBe(0);
    expect((await inproc(['help'])).out).toContain('Usage:');
    expect((await inproc(['--version'])).out.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });
  it('subcommands still dispatch', async () => {
    expect((await inproc(['config'])).out).toContain('"model"');
    expect((await inproc(['usage'])).out).toContain('No usage');
    expect((await inproc(['models'])).code).toBe(0);
    expect((await inproc(['generate', 'config'])).out).toContain('Implement the change described');
    expect((await inproc(['a', 'b'])).code).toBe(EXIT.usage);
  });
});

describe('built entry', () => {
  it('package.json bins point at a built file with shebang and exec bit', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(Object.keys(pkg.bin)).toContain('prompt-forge');
    for (const f of Object.values<string>(pkg.bin)) {
      const p = path.join(root, f);
      expect(existsSync(p)).toBe(true);
      expect(readFileSync(p, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
      expect(statSync(p).mode & 0o111).toBeTruthy();
    }
    expect(pkg.files).toContain('dist');
  });
  it('runs from another cwd; stdout only the prompt; no ANSI; no files in cwd', () => {
    const cwd = mk();
    const r = run(entry, ['Add a health check endpoint', '--provider', 'mock'], cwd);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Implement the change described');
    expect(r.out.endsWith('\n') && !r.out.endsWith('\n\n')).toBe(true);
    expect(r.out).not.toContain('tokens/s');
    expect(r.err).toContain('tokens/s');
    expect(r.out + r.err).not.toMatch(/\x1b/);
    expect(readdirSync(cwd)).toEqual([]);
  });
  it('intent-aware: diagnostics (intent/literal warnings) on stderr only; stdout is only the prompt; --intent accepted case-insensitively', () => {
    const cwd = mk();
    const r = run(entry, ['Review src/app/deep/scheduler.ts for MCROSS-118. Do not modify any files.', '--provider', 'mock', '--intent', 'Code_Review'], cwd);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Read-only: do not modify, create or delete any files'); // request-driven protection appended (mock output lacks it)
    expect(r.out).toMatch(/## Details from the request[\s\S]*MCROSS-118[\s\S]*src\/app\/deep\/scheduler\.ts/); // mock output omits the literals -> original wording appended
    expect(r.out).not.toMatch(/WARNING|tokens\/s|\[missing-critical-literal\]/);
    expect(r.err).toMatch(/WARNING \[missing-critical-literal\]/);
    expect(r.err).toContain('tokens/s');
    expect(r.out + r.err).not.toMatch(/\x1b/);
    expect(readdirSync(cwd)).toEqual([]);
    expect(run(entry, ['x task', '--provider', 'mock', '--intent', 'banana'], cwd).code).toBe(3);
  });
  it('works through a symlink with multiline argument', () => {
    const dir = mk();
    const link = path.join(dir, 'prompt-forge');
    symlinkSync(entry, link);
    const cwd = mk();
    const r = run(link, ['--provider', 'mock', 'first line\nsecond "line" $x'], cwd);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Implement the change described');
    expect(readdirSync(cwd)).toEqual([]);
  });
  it('exit codes: usage 2, unavailable provider 3', () => {
    const cwd = mk();
    expect(run(entry, ['a', 'b'], cwd).code).toBe(2);
    expect(run(entry, ['--bogus'], cwd).code).toBe(2);
    const f = run(entry, ['hello world task', '--provider', 'ollama', '--base-url', 'http://127.0.0.1:1', '--timeout-ms', '2000'], cwd);
    expect(f.code).toBe(3);
    expect(f.out).toBe('');
    expect(f.err).toContain('Generation failed');
  });
});
