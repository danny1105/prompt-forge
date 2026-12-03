/**
 * Semantic-preservation evaluation over eval/semantic/cases.json.
 *
 *   node dist-eval/eval/semantic-eval.js --provider ollama [--model qwen3:8b] [--dist <build dir of another version>] [--json out.json]
 *   node dist-eval/eval/semantic-eval.js --provider mock --scenario good|bad-then-good|always-bad   (pipeline check only, NOT a model result)
 *
 * The oracle (per-case regexes written by hand, independent of the validator) decides whether a prompt preserves the
 * constraints. `--dist` loads buildApp from another compiled build (e.g. the baseline commit) so both versions run
 * the same dataset with the same model configuration.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

interface Case { id: string; intent: string; request: string; valid: string[]; invalid: string[]; oracle: string[] }
interface Round { enhancedPrompt: string; critical: string[] }
const { values } = parseArgs({ options: { provider: { type: 'string', default: 'mock' }, model: { type: 'string' }, dist: { type: 'string' }, scenario: { type: 'string', default: 'good' }, json: { type: 'string' }, limit: { type: 'string' } } });

const oraclePass = (cs: Case, text: string) => cs.oracle.every((o) => new RegExp(o, 'i').test(text));
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}% (${n}/${d})` : 'n/a');

async function main(): Promise<number> {
  const cases = (JSON.parse(readFileSync('eval/semantic/cases.json', 'utf8')) as Case[]).slice(0, values.limit ? Number(values.limit) : undefined);
  const dist = path.resolve(values.dist ?? 'dist');
  const build = (await import(pathToFileURL(path.join(dist, 'composition/build.js')).href)) as { buildApp: (o: Record<string, unknown>) => Promise<{ service: { generate: (i: unknown) => Promise<any> }; config: Record<string, unknown> }> };
  const real = values.provider === 'ollama';
  console.log(real ? `MODE: REAL MODEL (ollama${values.model ? ' ' + values.model : ''}); build: ${dist}` : `MODE: MOCK scenario=${values.scenario} - pipeline check only, NOT a model result; build: ${dist}`);
  const rows: any[] = [];
  for (const c of cases) {
    let provider: unknown;
    if (!real) {
      const { createMockProvider } = (await import(pathToFileURL(path.join(dist, 'adapters/providers/mock-provider.js')).href)) as any;
      const out = (p: string) => JSON.stringify({ intent: c.intent, enhanced_prompt: p, critical_literals: [], constraints: [] });
      const good = out(c.valid[0] ?? c.request);
      const bad = out(c.invalid[0] ?? c.valid[0] ?? c.request);
      let n = 0;
      const providers = values.scenario === 'good' ? [createMockProvider({ chunks: [good] })] : values.scenario === 'always-bad' ? [createMockProvider({ chunks: [bad] })] : [createMockProvider({ chunks: [bad] }), createMockProvider({ chunks: [good] })];
      provider = { id: 'mock', async *generate(req: unknown, signal: AbortSignal) { yield* providers[Math.min(n++, providers.length - 1)].generate(req, signal); }, health: async () => ({ ok: true, detail: '' }), listModels: async () => [] };
    }
    const { MemoryUsageRecorder } = (await import(pathToFileURL(path.join(dist, 'adapters/usage/memory-usage-recorder.js')).href)) as any;
    const app = await build.buildApp({ env: { ...process.env, PROMPTFORGE_HOME: path.join(tmpdir(), 'pf-semantic-eval') }, recorder: new MemoryUsageRecorder(), overrides: { provider: real ? 'ollama' : 'mock', ...(values.model ? { model: values.model } : {}) }, knowledgeDir: path.resolve('src/domain/knowledge/entries'), ...(provider ? { provider } : {}) });
    const t0 = Date.now();
    const r = await app.service.generate({ text: c.request, requires: [], policies: [] });
    const wallMs = Date.now() - t0;
    if (!r.ok) { rows.push({ id: c.id, failed: r.kind, wallMs }); console.log(`FAIL ${c.id}: ${r.kind}`); continue; }
    const rounds: Round[] = r.rounds ?? [{ enhancedPrompt: r.output.enhanced_prompt, critical: [] }]; // baseline build has no rounds: one call, no validation
    const first = rounds[0]!;
    const enhancement: string = r.enhancement ?? 'accepted';
    const row = {
      id: c.id,
      enhancement,
      calls: r.modelCalls ?? 1,
      finalPreserved: enhancement === 'rejected' ? 'fallback-original' : oraclePass(c, r.rendered),
      firstPreserved: oraclePass(c, first.enhancedPrompt),
      firstFlaggedCritical: first.critical.length > 0,
      inTok: r.meta.inputTokens, outTok: r.meta.outputTokens, wallMs: r.meta.wallMs,
    };
    rows.push(row);
    console.log(`${row.finalPreserved === true ? 'OK  ' : row.finalPreserved === 'fallback-original' ? 'FALL' : 'LOST'} ${c.id} [${enhancement}, calls=${row.calls}, first ${row.firstPreserved ? 'preserved' : 'violated'}${row.firstFlaggedCritical ? ', flagged' : ''}]`);
  }
  const ok = rows.filter((r) => !r.failed);
  const n = ok.length;
  const preserved = ok.filter((r) => r.finalPreserved === true || r.finalPreserved === 'fallback-original').length;
  const enhancedPreserved = ok.filter((r) => r.finalPreserved === true).length;
  const falseReject = ok.filter((r) => r.firstFlaggedCritical && r.firstPreserved).length;
  const missed = ok.filter((r) => !r.firstFlaggedCritical && !r.firstPreserved).length;
  const exact = (xs: any[]) => xs.every((t) => t && t.basis === 'exact');
  const sum = (k: 'inTok' | 'outTok') => ok.map((r) => r[k]?.value).filter((v) => typeof v === 'number') as number[];
  const summary = {
    mode: real ? 'real-model' : 'mock', build: dist, cases: rows.length, generationFailures: rows.length - n,
    constraintPreservationRate_final: pct(preserved, n), enhancedAndPreserved: pct(enhancedPreserved, n),
    firstOutputViolatedOracle: pct(ok.filter((r) => !r.firstPreserved).length, n),
    incorrectRejectionRate: pct(falseReject, ok.filter((r) => r.firstPreserved).length),
    missedViolationRate: pct(missed, ok.filter((r) => !r.firstPreserved).length),
    correctionAttemptRate: pct(ok.filter((r) => r.calls > 1).length, n), fallbackRate: pct(ok.filter((r) => r.enhancement === 'rejected').length, n),
    avgModelCalls: avg(ok.map((r) => r.calls)), avgInputTokens: avg(sum('inTok')), avgOutputTokens: avg(sum('outTok')),
    tokenBasis: exact(ok.map((r) => r.inTok)) && exact(ok.map((r) => r.outTok)) ? 'provider-reported' : 'estimated/unknown for some calls',
    avgLatencyMs: avg(ok.map((r) => r.wallMs)), costUsd: real ? 0 : null, costBasis: real ? 'local-free (ollama)' : 'n/a (mock)',
  };
  console.log('\n' + JSON.stringify(summary, null, 2));
  if (values.json) writeFileSync(values.json, JSON.stringify({ summary, rows }, null, 2));
  return 0;
}
main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });
