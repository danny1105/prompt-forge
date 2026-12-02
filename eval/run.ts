import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GenerateService, type GenerateResult } from '../src/app/generate-service.js';
import { defaultConfig, type Config } from '../src/config/config.js';
import { createMockProvider } from '../src/adapters/providers/mock-provider.js';
import { MemoryUsageRecorder } from '../src/adapters/usage/memory-usage-recorder.js';
import { loadKnowledgeEntries } from '../src/adapters/knowledge/fs-knowledge-loader.js';
import { buildApp } from '../src/composition/build.js';
import type { KnowledgeEntry } from '../src/domain/knowledge/types.js';

export interface Fixture {
  id: string;
  input: string;
  requires?: string[];
  policies?: string[];
  intentOverride?: string;
  expect: {
    intent: string;
    domains: string[];
    mustContainTerms: string[];
    mustNotMatchPatterns: string[];
    /** Requirement preservation: strings that must appear in the rendered prompt. */
    preserve?: string[];
    /** Irrelevant-section suppression: regexes that must NOT match the rendered prompt. */
    forbid?: string[];
    /** The scripted model performs the task instead of writing instructions: generation must fail with kind task-executed. */
    boundaryViolation?: boolean;
  };
  mockResponse: unknown;
}

export const DIMENSIONS = ['intent', 'preservation', 'suppression', 'boundary'] as const;

/** Headings the previous renderer added automatically for an intent/field; minimal rendering must never emit them. */
const AUTO_HEADINGS = /^## (?:Objective|Review objective|Observed problem|Design objective|Topic|Goal|Information to retrieve|Requirements and constraints|Acceptance criteria|Testing and verification|Policies|Relevant sources and tools|Expected response format|Aspects to cover)\s*$/m;

export interface FixtureReport {
  id: string;
  passed: boolean;
  failures: string[];
  warnings: string[];
  result: GenerateResult;
  /** Deterministic dimension scores (undefined when generation failed unexpectedly). */
  scores?: Partial<Record<(typeof DIMENSIONS)[number], boolean>>;
  /** Informational only (never fails a fixture): word count of the final prompt. */
  words?: number;
}

export function loadFixtures(dir = path.resolve('eval/fixtures')): Fixture[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as Fixture);
}

export function evaluate(f: Fixture, result: GenerateResult): FixtureReport {
  const failures: string[] = [];
  const warnings: string[] = [];
  if (f.expect.boundaryViolation) {
    const hit = !result.ok && result.kind === 'task-executed';
    if (!hit) failures.push(result.ok ? 'expected a task-execution boundary violation, but a prompt was produced' : `expected kind task-executed, got ${result.kind}: ${result.message}`);
    return { id: f.id, passed: hit, failures, warnings, result, scores: { boundary: hit } };
  }
  if (!result.ok) {
    failures.push(`generation failed (${result.kind}): ${result.message}`);
    return { id: f.id, passed: false, failures, warnings, result };
  }
  if (result.intent !== f.expect.intent) failures.push(`intent ${result.intent} != ${f.expect.intent}`);
  const matched = result.matches.map((m) => m.entry.id);
  for (const d of f.expect.domains) if (!matched.includes(d)) failures.push(`domain not matched: ${d} (matched: ${matched.join(',') || 'none'})`);
  if (f.expect.domains.length === 0 && matched.length > 0) failures.push(`unexpected knowledge matched: ${matched.join(',')}`);
  const lower = result.rendered.toLowerCase();
  for (const t of f.expect.mustContainTerms) if (!lower.includes(t.toLowerCase())) failures.push(`missing term: ${t}`);
  for (const p of f.expect.mustNotMatchPatterns) if (new RegExp(p, 'i').test(result.rendered)) failures.push(`forbidden pattern matched: ${p}`);
  const words = (result.rendered.match(/\S+/g) ?? []).length;
  const missing = (f.expect.preserve ?? []).filter((t) => !result.rendered.includes(t));
  const leaked = [...(f.expect.forbid ?? []).filter((p) => new RegExp(p, 'i').test(result.rendered)), ...(AUTO_HEADINGS.test(result.rendered) ? ['automatic intent heading (boilerplate)'] : [])];
  const scores = { intent: result.intent === f.expect.intent, preservation: missing.length === 0, suppression: leaked.length === 0, boundary: true };
  for (const t of missing) failures.push(`requirement not preserved: ${t}`);
  for (const p of leaked) failures.push(`irrelevant content present (pattern): ${p}`);
  for (const i of result.issues) (i.severity === 'error' ? failures : warnings).push(`[${i.code}] ${i.message}`);
  return { id: f.id, passed: failures.length === 0, failures, warnings, result, scores, words };
}

/** Runs one fixture through the real service with the scripted mock provider. */
export async function runFixtureWithMock(f: Fixture, knowledge?: KnowledgeEntry[], config: Config = { ...defaultConfig, provider: 'mock' }): Promise<FixtureReport> {
  const provider = createMockProvider({ chunks: [JSON.stringify(f.mockResponse)] });
  const service = new GenerateService({
    provider,
    recorder: new MemoryUsageRecorder(),
    config,
    knowledge: knowledge ?? loadKnowledgeEntries(path.resolve('src/domain/knowledge/entries')),
  });
  const result = await service.generate({ text: f.input, requires: f.requires ?? [], policies: f.policies ?? [], intent: f.intentOverride });
  return evaluate(f, result);
}

async function cli(): Promise<number> {
  const { values } = parseArgs({ options: { provider: { type: 'string', default: 'mock' } } });
  const real = values.provider === 'ollama';
  if (values.provider !== 'mock' && !real) {
    console.error('--provider must be mock (default) or ollama');
    return 2;
  }
  console.log(real ? 'MODE: REAL MODEL (ollama) - results below reflect the actual model.' : 'MODE: MOCK - scripted responses; this verifies the pipeline, NOT any real model.');
  const fixtures = loadFixtures();
  const reports: FixtureReport[] = [];
  const app = real ? await buildApp({ overrides: { provider: 'ollama' }, knowledgeDir: path.resolve('src/domain/knowledge/entries') }) : null;
  for (const f of fixtures) {
    if (app) {
      const result = await app.service.generate({ text: f.input, requires: f.requires ?? [], policies: f.policies ?? [], intent: f.intentOverride });
      reports.push(evaluate(f, result));
    } else {
      reports.push(await runFixtureWithMock(f));
    }
  }
  for (const r of reports) {
    console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.id}${r.words !== undefined ? `  (info: ${r.words} words)` : ''}`);
    r.failures.forEach((x) => console.log(`   - ${x}`));
    r.warnings.forEach((x) => console.log(`   ~ warning ${x}`));
  }
  console.log('');
  for (const d of DIMENSIONS) {
    const scored = reports.filter((r) => r.scores?.[d] !== undefined);
    console.log(`score ${d}: ${scored.filter((r) => r.scores![d]).length}/${scored.length}`);
  }
  const passed = reports.filter((r) => r.passed).length;
  console.log(`\n${passed}/${reports.length} fixtures passed (${real ? 'real model' : 'mock provider'})`);
  if (!real) console.log('NOTE: mock results validate the deterministic pipeline only (scripted model output). They are NOT evidence of real-model (qwen3:8b) quality: intent accuracy, semantic enrichment and the task-execution boundary must be checked with --provider ollama (word counts are informational, never pass/fail).');
  return passed === reports.length ? 0 : 1;
}

function isEntry(): boolean {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1]!)).href;
  } catch {
    return false;
  }
}
if (isEntry()) cli().then((c) => process.exit(c));
