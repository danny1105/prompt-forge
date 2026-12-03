import { describe, expect, it } from 'vitest';
import { modelOutputJsonSchema, modelOutputSchema } from '../src/domain/schema.js';
import { renderPrompt } from '../src/domain/render.js';
import { HARD_POLICIES, mergePolicies } from '../src/domain/policy.js';
import { hintIntent, normalizeIntent, parseIntentOverride } from '../src/domain/intent.js';
import { matchKnowledge } from '../src/domain/knowledge/match.js';
import type { KnowledgeEntry } from '../src/domain/knowledge/types.js';
import { knowledge, validOutput } from './helpers.js';

describe('schema', () => {
  it('accepts the minimal {intent, enhanced_prompt, critical_literals} output and rejects wrong/missing/empty fields', () => {
    expect(modelOutputSchema.safeParse(validOutput()).success).toBe(true);
    expect(modelOutputSchema.safeParse({ enhanced_prompt: 'x' }).success).toBe(true); // intent optional (lenient), literals default []
    expect(modelOutputSchema.safeParse({ ...validOutput(), enhanced_prompt: 5 }).success).toBe(false);
    expect(modelOutputSchema.safeParse({ ...validOutput(), enhanced_prompt: '   ' }).success).toBe(false);
    expect(modelOutputSchema.safeParse({ ...validOutput(), critical_literals: 'x' }).success).toBe(false);
    const { enhanced_prompt: _e, ...missing } = validOutput();
    expect(modelOutputSchema.safeParse(missing).success).toBe(false);
  });
  it('does not own policies, facts or the old field schema; strips them if the model emits them', () => {
    const r = modelOutputSchema.parse({ ...validOutput(), mandatory_policies: ['x'], verified_project_facts: ['y'], objective: 'old', acceptance_criteria: ['z'] });
    expect(Object.keys(r).sort()).toEqual(['constraints', 'critical_literals', 'enhanced_prompt', 'intent']);
    const js = modelOutputJsonSchema as { properties: Record<string, any>; required: string[] };
    expect(JSON.stringify(js)).not.toMatch(/mandatory_policies|verified_project_facts|objective|acceptance_criteria/);
    expect(Object.keys(js.properties)).toEqual(['intent', 'enhanced_prompt', 'critical_literals', 'constraints']);
    expect(js.properties.critical_literals.maxItems).toBeGreaterThan(0);
    expect(js.properties.enhanced_prompt.type).toBe('string');
  });
});

describe('policy', () => {
  it('always injects hard policies first and dedupes', () => {
    const p = mergePolicies({ global: ['Use tabs', 'use  TABS'], cli: ['Use tabs', 'Be brief'] });
    expect(p.slice(0, 2).map((x) => x.text)).toEqual(HARD_POLICIES.map((x) => x.text));
    expect(p.map((x) => x.text).filter((t) => t.toLowerCase().includes('tabs'))).toHaveLength(1);
    expect(p.at(-1)?.text).toBe('Be brief');
  });
  it('config cannot override a hard policy (duplicate text is not re-added, scope stays hard)', () => {
    const p = mergePolicies({ global: [HARD_POLICIES[0]!.text] });
    expect(p).toHaveLength(2);
    expect(p[0]!.scope).toBe('hard');
  });
});

describe('renderer (minimal)', () => {
  const policies = mergePolicies({ cli: ['Never touch the billing module'] });
  const base = { originalRequest: 'Add retries\nsecond line', requires: ['Keep it under SQLite'], policies, facts: [] };
  it('the enhanced prompt is the output; no automatic headings; original request not rendered by default', () => {
    const md = renderPrompt({ ...base, requires: [], policies: [], output: validOutput({ enhanced_prompt: 'Do the thing carefully.' }) });
    expect(md).toBe('Do the thing carefully.\n');
    expect(renderPrompt({ ...base, output: validOutput() })).not.toContain('> Add retries');
    expect(renderPrompt({ ...base, includeOriginal: true, output: validOutput() })).toContain('## Original request\n\n> Add retries\n> second line');
  });
  it('appends --require and policies verbatim only when missing (no duplicates)', () => {
    const md = renderPrompt({ ...base, output: validOutput() });
    expect(md).toContain('- Keep it under SQLite');
    for (const p of policies) expect(md).toContain(`- ${p.text}`);
    const have = renderPrompt({ ...base, output: validOutput({ enhanced_prompt: 'Add retries. keep it under sqlite. Never touch the billing module. Do not claim tests that were not executed. Report incomplete work honestly.' }) });
    expect(have).not.toContain('Additional requirements');
    expect(have).not.toContain('Safeguards');
    expect(have.match(/billing module/gi)).toHaveLength(1);
  });
  it('restores omitted literals as a short list, or the original request when several are missing', () => {
    expect(renderPrompt({ ...base, requires: [], policies: [], restore: ['MCROSS-118'], output: validOutput() })).toContain('## Details from the request\n\n- MCROSS-118');
    expect(renderPrompt({ ...base, requires: [], policies: [], restore: ['a'], includeOriginal: true, output: validOutput() })).not.toContain('Details from the request');
  });
  it('never takes policies or facts from the model output', () => {
    const out = { ...validOutput(), mandatory_policies: ['EVIL POLICY'], verified_project_facts: ['EVIL FACT'] };
    expect(renderPrompt({ ...base, output: modelOutputSchema.parse(out) })).not.toContain('EVIL');
  });
  it('renders code-owned facts when provided and strips terminal escapes', () => {
    const md = renderPrompt({ ...base, facts: ['Uses Node 22'], output: validOutput({ enhanced_prompt: 'Do \x1b[31mit\x1b[0m' }) });
    expect(md).toContain('## Verified project facts');
    expect(md).not.toContain('\x1b');
  });
});

describe('intent', () => {
  it('hint is conservative; normalisation is lenient; override parsing is strict and maps legacy names', () => {
    expect(hintIntent('Please fix the crash in login')).toBe('DEBUGGING');
    expect(hintIntent('The export sometimes fails.')).toBe('DEBUGGING');
    expect(hintIntent('hello there')).toBeNull();
    expect(hintIntent('Explain Redis distributed locks')).toBe('EXPLANATION');
    expect(hintIntent('Find where distributed locking is implemented')).toBe('INFORMATION_RETRIEVAL');
    expect(hintIntent('Review distributed locking for race conditions')).toBe('CODE_REVIEW');
    expect(hintIntent('Implement distributed locking using Redis')).toBe('IMPLEMENTATION');
    expect(normalizeIntent('code-review')).toBe('CODE_REVIEW');
    expect(normalizeIntent('banana')).toBeNull();
    expect(normalizeIntent(5)).toBeNull();
    expect(parseIntentOverride('Information_Retrieval')).toBe('INFORMATION_RETRIEVAL');
    expect(parseIntentOverride('bug-fix')).toBe('DEBUGGING');
    expect(parseIntentOverride('security')).toBe('IMPLEMENTATION');
    expect(() => parseIntentOverride('nonsense')).toThrow(/Unknown intent/);
  });
});

describe('knowledge matcher', () => {
  const entries = knowledge();
  it('has the required entries with valid schema', () => {
    for (const id of ['scheduling', 'email-delivery', 'databases', 'concurrency', 'distributed-systems', 'caching', 'rest-api', 'security', 'testing', 'deployment']) {
      expect(entries.map((e) => e.id)).toContain(id);
    }
  });
  it('matches SMTP request and not the UI request', () => {
    const smtp = matchKnowledge('Retry weekly report email over SMTP using SQLite', entries);
    expect(smtp[0]!.entry.id).toBe('email-delivery');
    expect(smtp[0]!.matchedTerms).toContain('smtp');
    const ui = matchKnowledge('Add a loading spinner and an error message to the Save button on the profile settings page.', entries);
    expect(ui).toEqual([]);
  });
  it('word-boundary, case-insensitive; respects excludeSignals and topN', () => {
    const e = (id: string, signals: string[], excludeSignals: string[] = []): KnowledgeEntry => ({ id, domain: id, version: '1', signals, excludeSignals, considerations: [], failureScenarios: [], limitations: [], verificationSteps: [] });
    const es = [e('a', ['cron']), e('b', ['cron', 'job'], ['meeting']), e('c', ['job'])];
    expect(matchKnowledge('Concronic thing', es)).toEqual([]);
    expect(matchKnowledge('A CRON job', es).map((m) => m.entry.id)).toEqual(['b', 'a', 'c']);
    expect(matchKnowledge('A cron job for a meeting', es).map((m) => m.entry.id)).toEqual(['a', 'c']);
    expect(matchKnowledge('A cron job', es, 1)).toHaveLength(1);
  });
  it('email entry distinguishes outcome classes and does not treat all 4xx/5xx as ambiguous', () => {
    const e = entries.find((x) => x.id === 'email-delivery')!;
    const text = JSON.stringify(e);
    expect(text).toMatch(/confirmed transient/);
    expect(text).toMatch(/confirmed permanent/);
    expect(text).toMatch(/not treat every 4xx or 5xx/);
    expect(text).toMatch(/cannot guarantee exactly-once/);
  });
});
