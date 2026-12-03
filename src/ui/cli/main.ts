#!/usr/bin/env node
import { constants as fsConstants, readFileSync, realpathSync } from 'node:fs';
import { access, mkdir } from 'node:fs/promises';
import { isInstalled, runDoctor } from '../../app/doctor-service.js';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildApp, buildUsageRecorder, type App } from '../../composition/build.js';
import { loadConfig, type Config } from '../../config/config.js';
import { resolveDataDir } from '../../adapters/usage/jsonl-usage-recorder.js';
import type { UsageRecorder } from '../../ports/usage-recorder.js';
import { summarizeUsage, type Metric } from '../../domain/usage-summary.js';
import { sanitizeTerminal } from '../../domain/text.js';
import type { GenerateResult } from '../../app/generate-service.js';

export const EXIT = { ok: 0, usage: 2, failure: 3, cancelled: 130 } as const;

export interface CliDeps {
  env: NodeJS.ProcessEnv;
  out: (s: string) => void;
  err: (s: string) => void;
  stdinIsTTY: boolean;
  stderrIsTTY: boolean;
  readStdin: () => Promise<string>;
  onSigint: (cb: () => void) => () => void;
  confirm: (question: string) => Promise<boolean>;
  buildApp: typeof buildApp;
  usageRecorder: (env: NodeJS.ProcessEnv) => UsageRecorder;
  /** Optional override (tests); default tries to create/write a probe file in the data dir. */
  checkDataDir?: (dir: string) => Promise<{ ok: boolean; detail: string }>;
}

async function defaultCheckDataDir(dir: string): Promise<{ ok: boolean; detail: string }> {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await access(dir, fsConstants.W_OK);
    return { ok: true, detail: `${dir} is writable` };
  } catch (e) {
    return { ok: false, detail: `${dir} is not writable: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const HELP = `PromptForge - turn informal requirements into structured prompts for coding agents

Usage:
  prompt-forge "<text>" [options]             (same as: prompt-forge generate "<text>")
  prompt-forge generate "<text>" [options]    (text from stdin if "-" or absent and stdin is piped)
  prompt-forge usage [--json]
  prompt-forge config
  prompt-forge models                         (list installed Ollama models; never downloads)
  prompt-forge doctor                         (node, loopback baseUrl, Ollama, model, data dir)
  prompt-forge --help | --version

To generate text equal to a subcommand word (e.g. "config"), use: prompt-forge generate config

generate options:
  --require "<req>"      explicit requirement, always included verbatim (repeatable)
  --policy "<policy>"    mandatory policy, included verbatim (repeatable)
  --intent <name>        override the model's intent: IMPLEMENTATION, CODE_REVIEW, DEBUGGING, ARCHITECTURE,
                         INFORMATION_RETRIEVAL, EXPLANATION, WRITING, PLANNING, GENERAL (case-insensitive;
                         legacy names such as feature, bug-fix, review are mapped)
  --model <m>  --provider mock|ollama  --base-url <loopback url>  --num-ctx <n>  --num-predict <n>  --timeout-ms <n>
  --json                 machine-readable result on stdout
  --raw                  print the raw model JSON instead of the rendered prompt
  --no-stream            do not show streaming progress

Exit codes: 0 ok, 2 usage error, 3 generation failure, 130 cancelled.
`;

const shq = (s: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

function fmtMetric(m: Metric): string {
  if (m.value === null) return 'unknown';
  return m.unknownCount ? `${m.value} (+${m.unknownCount} unknown)` : String(m.value);
}

function footer(r: GenerateResult): string {
  const m = r.meta;
  const tok = (t: { value: number; basis: string } | null) => (t ? `${t.value} (${t.basis})` : 'unknown');
  const tps = m.tokensPerSec === null ? 'n/a' : m.tokensPerSec.toFixed(1);
  const think = m.thinkingChars ? ` | note: ${m.thinkingChars} chars of model thinking suppressed (never shown)` : '';
  const calls = m.modelCalls && m.modelCalls > 1 ? ` | model calls: ${m.modelCalls} (totals)` : '';
  return `[${m.provider}/${m.model}] input tokens: ${tok(m.inputTokens)} | output tokens: ${tok(m.outputTokens)} | ${(m.wallMs / 1000).toFixed(1)}s | tokens/s: ${tps}${calls}${think}`;
}

const intOpt = (v: string | undefined, name: string): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new UsageError(`--${name} must be a positive integer`);
  return n;
};

class UsageError extends Error {}
const KNOWN = new Set(['generate', 'usage', 'config', 'models', 'doctor', 'help']);

export async function main(argv: string[], deps: CliDeps): Promise<number> {
  try {
    return await run(argv, deps);
  } catch (e) {
    if (e instanceof UsageError) {
      deps.err(`error: ${e.message}\n\n${HELP}`);
      return EXIT.usage;
    }
    deps.err(`error: ${sanitizeTerminal(e instanceof Error ? e.message : String(e))}\n`);
    return EXIT.failure;
  }
}

async function run(argv: string[], deps: CliDeps): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        require: { type: 'string', multiple: true },
        policy: { type: 'string', multiple: true },
        intent: { type: 'string' },
        model: { type: 'string' },
        provider: { type: 'string' },
        'base-url': { type: 'string' },
        'num-ctx': { type: 'string' },
        'num-predict': { type: 'string' },
        'timeout-ms': { type: 'string' },
        json: { type: 'boolean' },
        raw: { type: 'boolean' },
        'no-stream': { type: 'boolean' },
        'call-id': { type: 'string' },
        'attempt-no': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean' },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const { values, positionals } = parsed;
  let [cmd, ...rest] = positionals;
  if (values.version) {
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string };
    deps.out(pkg.version + '\n');
    return EXIT.ok;
  }
  if (values.help || cmd === 'help') {
    deps.out(HELP);
    return EXIT.ok;
  }
  if (!cmd) {
    if (deps.stdinIsTTY) {
      deps.out(HELP);
      return EXIT.usage;
    }
    cmd = 'generate'; // piped stdin, no args
  } else if (!KNOWN.has(cmd)) {
    rest = positionals; // default command: treat as generate text
    cmd = 'generate';
  }

  const overrides: Partial<Config> = {
    model: values.model,
    provider: values.provider,
    baseUrl: values['base-url'],
    numCtx: intOpt(values['num-ctx'], 'num-ctx'),
    numPredict: intOpt(values['num-predict'], 'num-predict'),
    timeoutMs: intOpt(values['timeout-ms'], 'timeout-ms'),
    ...(values['no-stream'] ? { stream: false } : {}),
  };

  if (cmd === 'config') {
    const cfg = loadConfig({ dataDir: resolveDataDir(deps.env), env: deps.env, overrides });
    deps.out(JSON.stringify(cfg, null, 2) + '\n');
    return EXIT.ok;
  }

  if (cmd === 'usage') {
    const records = await deps.usageRecorder(deps.env).readAll();
    const s = summarizeUsage(records);
    if (values.json) {
      deps.out(JSON.stringify(s, null, 2) + '\n');
      return EXIT.ok;
    }
    if (!records.length) {
      deps.out('No usage recorded yet.\n');
      return EXIT.ok;
    }
    const lines = [...s.perModel, s.total].map(
      (m) =>
        `${m.model === '*' ? 'TOTAL' : `${m.provider}/${m.model}`}: attempts ${m.attempts} (${Object.entries(m.byStatus).map(([k, v]) => `${k}=${v}`).join(', ')}) | input ${fmtMetric(m.inputTokens)} | output ${fmtMetric(m.outputTokens)} | reasoning ${fmtMetric(m.reasoningTokens)} | cost USD ${fmtMetric(m.costUsd)}`,
    );
    deps.out(lines.join('\n') + '\n');
    return EXIT.ok;
  }

  if (cmd === 'models') {
    const app = await deps.buildApp({ env: deps.env, overrides });
    if (!app.provider.listModels) throw new Error(`Provider "${app.provider.id}" cannot list models.`);
    const names = await app.provider.listModels(AbortSignal.timeout(5000));
    if (!names.length) deps.out('No models installed. Install one manually, e.g.: ollama pull ' + app.config.model + '\n');
    for (const n of names) deps.out(`${n === app.config.model ? '*' : ' '} ${sanitizeTerminal(n)}\n`);
    if (names.length && !isInstalled(app.config.model, names)) {
      deps.err(`Configured model "${app.config.model}" is not installed. Install manually: ollama pull ${app.config.model}\n`);
    }
    deps.err('(* = configured default; PromptForge never downloads models)\n');
    return EXIT.ok;
  }

  if (cmd === 'doctor') {
    const cfg = loadConfig({ dataDir: resolveDataDir(deps.env), env: deps.env, overrides });
    const dataDir = resolveDataDir(deps.env);
    const checks = await runDoctor({
      config: cfg,
      nodeVersion: process.version,
      getProvider: async () => (await deps.buildApp({ env: deps.env, overrides })).provider,
      checkDataDir: () => (deps.checkDataDir ?? defaultCheckDataDir)(dataDir),
      signal: AbortSignal.timeout(5000),
    });
    for (const c of checks) deps.out(`${c.status.toUpperCase().padEnd(7)} ${c.name}: ${sanitizeTerminal(c.detail)}\n`);
    return checks.some((c) => c.status === 'fail') ? EXIT.failure : EXIT.ok;
  }

  if (cmd !== 'generate') throw new UsageError(`unknown command "${cmd}"`);

  let text = rest.join(' ').trim();
  if (rest.length > 1) throw new UsageError('pass the request as ONE quoted argument');
  if (text === '-' || (!text && !deps.stdinIsTTY)) text = (await deps.readStdin()).trim();
  if (!text) throw new UsageError('no request text given');
  const attemptNo = intOpt(values['attempt-no'], 'attempt-no') ?? 1;

  const app: App = await deps.buildApp({ env: deps.env, overrides });
  const ac = new AbortController();
  const offSigint = deps.onSigint(() => ac.abort());
  const requires = values.require ?? [];
  const policies = values.policy ?? [];
  let chars = 0;
  const onDelta =
    values['no-stream'] || !app.config.stream || !deps.stderrIsTTY
      ? undefined
      : (t: string) => {
          chars += t.length;
          deps.err(`\rgenerating... ${chars} chars`);
        };
  const input = { text, requires, policies, intent: values.intent };
  let result: GenerateResult;
  try {
    result = values['call-id']
      ? await app.service.attempt(values['call-id'], attemptNo, input, { signal: ac.signal, onDelta })
      : await app.service.generate(input, { signal: ac.signal, onDelta });
    if (!result.ok && result.retryable && deps.stdinIsTTY && !ac.signal.aborted && result.attemptNo === 1) {
      deps.err(`\n${sanitizeTerminal(result.message)}\n`);
      if (await deps.confirm('Retry once? [y/N] ')) {
        result = await app.service.attempt(result.callId, result.attemptNo + 1, input, { signal: ac.signal, onDelta });
      }
    }
  } finally {
    offSigint();
  }
  if (chars) deps.err('\n');

  if (!result.ok) {
    deps.err(`Generation failed (${result.kind}): ${sanitizeTerminal(result.message)}\n`);
    if (result.diagnostics) deps.err(`Raw output (first 500 chars, redacted):\n${result.diagnostics}\n`);
    deps.err(footer(result) + '\n');
    if (result.kind === 'cancelled') return EXIT.cancelled;
    if (result.retryable) {
      const cmdline = ['promptforge', 'generate', shq(text), ...requires.flatMap((r) => ['--require', shq(r)]), ...policies.flatMap((p) => ['--policy', shq(p)])];
      for (const k of ['intent', 'model', 'provider', 'num-ctx', 'num-predict', 'timeout-ms'] as const) {
        const v = values[k];
        if (v !== undefined) cmdline.push(`--${k}`, shq(v));
      }
      cmdline.push('--call-id', result.callId, '--attempt-no', String(result.attemptNo + 1));
      deps.err(`No retry was made. To retry once, run:\n  ${cmdline.join(' ')}\n`);
    }
    return EXIT.failure;
  }

  if (values.json) {
    deps.out(
      JSON.stringify(
        { callId: result.callId, attemptNo: result.attemptNo, intent: result.intent, prompt: result.rendered, enhancement: result.enhancement, modelCalls: result.modelCalls, findings: result.findings, modelOutput: result.output, issues: result.issues, matchedKnowledge: result.matches.map((m) => ({ id: m.entry.id, score: m.score, terms: m.matchedTerms })), meta: result.meta },
        null,
        2,
      ) + '\n',
    );
  } else if (values.raw) {
    deps.out(sanitizeTerminal(result.rawOutput) + '\n');
  } else {
    deps.out(sanitizeTerminal(result.rendered));
  }
  for (const i of result.issues) deps.err(`${i.severity.toUpperCase()} [${i.code}] ${sanitizeTerminal(i.message)}\n`);
  deps.err(footer(result) + '\n');
  return EXIT.ok;
}

function realDeps(): CliDeps {
  return {
    env: process.env,
    out: (s) => void process.stdout.write(s),
    err: (s) => void process.stderr.write(s),
    stdinIsTTY: Boolean(process.stdin.isTTY),
    stderrIsTTY: Boolean(process.stderr.isTTY),
    readStdin: async () => {
      const chunks: Buffer[] = [];
      for await (const c of process.stdin) chunks.push(c as Buffer);
      return Buffer.concat(chunks).toString('utf8');
    },
    onSigint: (cb) => {
      process.on('SIGINT', cb);
      return () => void process.off('SIGINT', cb);
    },
    confirm: (q) =>
      new Promise((resolve) => {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        rl.question(q, (a) => {
          rl.close();
          resolve(/^y(es)?$/i.test(a.trim()));
        });
      }),
    buildApp,
    usageRecorder: buildUsageRecorder,
  };
}

function isEntry(): boolean {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1]!)).href;
  } catch {
    return false;
  }
}

if (isEntry()) {
  main(process.argv.slice(2), realDeps()).then((code) => process.exit(code));
}
