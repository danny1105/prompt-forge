import { describe, expect, it } from 'vitest';
import { loadFixtures, runFixtureWithMock, type Fixture } from '../eval/run.js';
import { runChecks } from '../src/domain/checks.js';
import { buildMetaPrompt, estimateTokens, SYSTEM_RULES } from '../src/domain/context-budget.js';
import { INTENTS } from '../src/domain/intent.js';
import { applicablePolicies, mergePolicies } from '../src/domain/policy.js';
import { renderPrompt } from '../src/domain/render.js';
import { modelOutputJsonSchema, SCHEMA_INSTRUCTIONS } from '../src/domain/schema.js';
import { knowledge, makeService, okScript, validOutput } from './helpers.js';

const fixtures = loadFixtures();
const fx = (prefix: string): Fixture => fixtures.find((f) => f.id.startsWith(prefix))!;
async function rendered(prefix: string): Promise<string> {
  const r = await runFixtureWithMock(fx(prefix));
  if (!r.result.ok) throw new Error(r.failures.join('; '));
  return r.result.rendered;
}
const words = (s: string) => (s.match(/\S+/g) ?? []).length;
const modelJson = (o: Record<string, unknown>) => ({ chunks: [JSON.stringify({ ...validOutput(), ...o })] });
const baseInput = { requires: [], policies: [] };

describe('minimal rendering of the enhanced prompt (fixtures, mock provider)', () => {
  const AUTO = /^## (?:Objective|Review objective|Observed problem|Design objective|Topic|Goal|Requirements and constraints|Acceptance criteria|Testing and verification|Policies)\s*$/m;
  it('(1) INFORMATION_RETRIEVAL: epic status keeps MCROSS-118, short, retrieval via available tools, no engineering template', async () => {
    const md = await rendered('06');
    expect(md).toContain('MCROSS-118');
    expect(md).toMatch(/available tools/);
    expect(md).not.toMatch(/repositor|\btests?\b|acceptance criteria|Original request|Jira|GitHub|which (project|PM)/i);
    expect(md).not.toContain('> Tell me about');
    expect(words(md)).toBeLessThan(200);
  });
  it('(2) IMPLEMENTATION: GraphQL pagination keeps the prohibition and numeric limits; no automatic headings', async () => {
    const md = await rendered('07');
    expect(md).toContain('Do not change the existing schema fields');
    expect(md).toContain('at most 100');
    expect(md).not.toMatch(AUTO);
  });
  it('(3) read-only CODE_REVIEW: prohibition kept, no implementation authorization, nothing redundant appended', async () => {
    const md = await rendered('08');
    expect(md).toContain('Do not modify any files');
    expect(md).not.toMatch(/unless the request|\bimplement\b|apply (the )?fix/i);
    expect(md).not.toContain('Read-only:'); // the model output already carries the read-only protection
    expect(md).not.toContain('Support every finding with evidence'); // review policy already represented (key phrases)
  });
  it('(4) DEBUGGING: no assumed root cause, no automatic root-cause/remediation sections', async () => {
    const md = await rendered('09');
    expect(md).toContain('Do not assume a cause');
    expect(md).not.toMatch(/^## (Root cause analysis|Proposed remediation|Diagnostic steps)/m);
  });
  it('(5) ARCHITECTURE: semantic coverage comes from the model text, not rendered sections', async () => {
    const md = await rendered('10');
    for (const t of ['component responsibilities', 'trade-off', 'failure scenarios', 'design decisions']) expect(md).toContain(t);
    expect(md).not.toMatch(AUTO);
  });
  it('(6) EXPLANATION: no repo inspection / implementation / acceptance criteria', async () => {
    const md = await rendered('11');
    expect(md).not.toMatch(/repositor|implement|acceptance criteria|inspect/i);
  });
  it('(7) WRITING: instructions only, nothing invented about audience/tone/facts', async () => {
    const md = await rendered('12');
    expect(md).toContain('placeholders');
    expect(md).not.toMatch(/casual|friendly|apolog|urgent|repositor|acceptance|^Dear\b/im);
  });
  it('(8) PLANNING: plan only, no execution authorization', async () => {
    const md = await rendered('13');
    expect(md).toContain('Produce the plan only');
    expect(md).toContain('Do not start executing anything');
  });
  it('(9) GENERAL: concise, no template; only the Safeguards block may be appended', async () => {
    const md = await rendered('14');
    expect(md.match(/^## .*/gm) ?? []).toEqual(['## Safeguards']);
    expect(words(md)).toBeLessThan(120);
  });
  it('(10) mixed intent: primary DEBUGGING keeps the secondary unit-test requirement and prohibition', async () => {
    const md = await rendered('15');
    expect(md).toContain('add a unit test for it');
    expect(md).toContain('Do not touch the billing module');
  });
  it('(11) explicit "review only, do not run tests" is preserved and never overridden by defaults', async () => {
    const md = await rendered('16');
    expect(md).toContain('do not run tests');
    expect(md).not.toMatch(/run the (relevant|existing)|add tests/i);
    const noTests = (enhanced_prompt: string) => renderPrompt({ originalRequest: 'Add retries. Do not run tests.', intent: 'IMPLEMENTATION', output: validOutput({ enhanced_prompt }), requires: [], policies: [], facts: [] });
    expect(noTests('Add retries to the sender.')).toContain('- Do not run tests.'); // constraint missing -> appended
    expect(noTests('Add retries to the sender. Do not run tests.')).not.toContain('Safeguards'); // present -> not duplicated
  });
  it('(13) never renders empty sections; simple requests stay short and get no automatic sections', async () => {
    for (const f of fixtures) {
      if (f.expect.boundaryViolation) continue;
      const md = await rendered(f.id.slice(0, 2));
      expect(md, f.id).not.toMatch(/## [^\n]+\n\n(?=##|$)/);
      expect(md, f.id).not.toMatch(/\n- \n|\n-\s*$/m);
      expect(md, f.id).not.toMatch(AUTO);
    }
    const md = await rendered('17');
    expect(md).not.toContain('Testing and verification');
    expect(words(md)).toBeLessThan(200);
  });
  it('SMTP regression fixture: IMPLEMENTATION, original request not rendered, no exactly-once contradiction', async () => {
    const r = await runFixtureWithMock(fx('01'));
    expect(r.passed).toBe(true);
    if (!r.result.ok) return;
    expect(r.result.intent).toBe('IMPLEMENTATION');
    expect(r.result.rendered).not.toContain('Original request');
    expect(r.result.issues.map((i) => i.code)).not.toContain('exactly-once-contradiction');
    expect(r.result.rendered).toContain('Do not add new runtime dependencies');
    expect(r.result.rendered).toContain('Do not add extra infrastructure');
  });
});

describe('intent resolution (single provider call)', () => {
  it('(12) missing intent: falls back to the pre-inference hint with a warning; ONE call', async () => {
    const { intent: _i, ...noIntent } = validOutput();
    const { service, provider } = makeService({ chunks: [JSON.stringify(noIntent)] });
    const r = await service.generate({ ...baseInput, text: 'Add a retry mechanism' });
    expect(r.ok && [r.intent, r.intentSource]).toEqual(['IMPLEMENTATION', 'hint']);
    expect(r.ok && r.issues.map((i) => i.code)).toContain('intent-fallback');
    expect(provider.calls).toHaveLength(1);
  });
  it('(12) unsupported intent ("banana") with no confident hint: GENERAL + warning; ONE call; no schema failure', async () => {
    const { service, provider } = makeService(modelJson({ intent: 'banana' }));
    const r = await service.generate({ ...baseInput, text: 'hello there task' });
    expect(r.ok && [r.intent, r.intentSource]).toEqual(['GENERAL', 'fallback']);
    expect(r.ok && r.issues.find((i) => i.code === 'intent-fallback')?.message).toContain('banana');
    expect(provider.calls).toHaveLength(1);
    const n = makeService(modelJson({ intent: 5 }));
    expect((await n.service.generate({ ...baseInput, text: 'hello there task' })).ok).toBe(true);
  });
  it('other schema failures keep invalid-response handling (one call, no retry)', async () => {
    const { service, provider } = makeService({ chunks: ['{"intent":"GENERAL","enhanced_prompt":3}'] });
    const r = await service.generate({ ...baseInput, text: 'Add x' });
    expect(!r.ok && r.kind).toBe('schema-invalid');
    expect(provider.calls).toHaveLength(1);
  });
  it('model intent beats the hint; an explicit --intent override beats the model (case-insensitive, legacy mapped)', async () => {
    const m = makeService(modelJson({ intent: 'explanation' }));
    const a = await m.service.generate({ ...baseInput, text: 'Add a retry mechanism' });
    expect(a.ok && [a.intent, a.intentSource]).toEqual(['EXPLANATION', 'model']);
    const o = makeService(modelJson({ intent: 'EXPLANATION' }));
    const b = await o.service.generate({ ...baseInput, text: 'Add a retry mechanism', intent: 'code_review' });
    expect(b.ok && [b.intent, b.intentSource]).toEqual(['CODE_REVIEW', 'override']);
    expect(o.provider.calls[0]!.user).toContain('Intent (set by user; use exactly): CODE_REVIEW');
    const l = makeService(modelJson({ intent: 'EXPLANATION' }));
    const c = await l.service.generate({ ...baseInput, text: 'Add a retry mechanism', intent: 'bug-fix' });
    expect(c.ok && c.intent).toBe('DEBUGGING');
  });
  it('(15) exactly one provider invocation incl. fallback paths; limits never raised', async () => {
    const scripts = [modelJson({}), modelJson({ intent: 'banana' }), modelJson({ critical_literals: ['src/app/a/b.ts'] })];
    for (const s of scripts) {
      const { service, provider } = makeService(s, { constraintCheck: false }); // this test is about intent resolution, not constraint validation
      await service.generate({ ...baseInput, text: 'Review src/app/a/b.ts. Do not modify files.' });
      expect(provider.calls).toHaveLength(1);
      expect(provider.calls[0]).toMatchObject({ numCtx: 4096, numPredict: 1024, think: false });
    }
  });
  it('model-facing JSON schema requires an enum-constrained intent', () => {
    const s = modelOutputJsonSchema as { required: string[]; properties: { intent: { enum: string[] } } };
    expect(s.required).toContain('intent');
    expect(s.properties.intent.enum).toEqual([...INTENTS]);
  });
});

describe('knowledge gating by pre-inference hint', () => {
  it('injects engineering knowledge only for engineering hints', async () => {
    const eng = makeService(modelJson({}));
    await eng.service.generate({ ...baseInput, text: 'Add retries to the weekly report email over SMTP' });
    expect(eng.provider.calls[0]!.user).toContain('Candidate considerations');
    const exp = makeService(modelJson({ intent: 'EXPLANATION' }));
    await exp.service.generate({ ...baseInput, text: 'Explain how SMTP email retries work' });
    expect(exp.provider.calls[0]!.user).not.toContain('Candidate considerations');
  });
});

describe('preservation of critical literals', () => {
  const text = 'Add retries for MCROSS-118 in src/app/mailer.ts with at most 5 attempts. Never delete audit records.';
  it('(14) preserved literals: no fallback section', async () => {
    const out = validOutput({ enhanced_prompt: 'Add retries for MCROSS-118 in src/app/mailer.ts with at most 5 attempts. Never delete audit records.' });
    const { service } = makeService({ chunks: [JSON.stringify(out)] });
    const r = await service.generate({ ...baseInput, text });
    expect(r.ok && r.rendered).not.toContain('## Original request');
    expect(r.ok && r.rendered).not.toContain('## Details from the request');
    expect(r.ok && r.issues.map((i) => i.code)).not.toContain('missing-critical-literal');
  });
  it('(14) several omitted literals (id, path, numeric limit, prohibition): warnings + Original request fallback; one call', async () => {
    const out = validOutput({ enhanced_prompt: 'Add retry handling to the mailer.' });
    // legacy literal-restoration layer in isolation (with the constraint check on, the dropped prohibition would trigger correction/fallback instead)
    const { service, provider } = makeService({ chunks: [JSON.stringify(out)] }, { constraintCheck: false });
    const r = await service.generate({ ...baseInput, text });
    if (!r.ok) throw new Error('setup');
    const missing = r.issues.filter((i) => i.code === 'missing-critical-literal').map((i) => i.message).join('\n');
    for (const lit of ['MCROSS-118', 'src/app/mailer.ts', '5 attempts', 'Never delete audit records']) expect(missing).toContain(lit);
    expect(r.issues.map((i) => i.code)).toContain('original-request-appended');
    expect(r.rendered).toContain(`## Original request\n\n> ${text}`);
    expect(provider.calls).toHaveLength(1);
  });
  it('(8) a single omitted literal is appended in its original wording (no Original request section)', async () => {
    const out = validOutput({ enhanced_prompt: 'Add retries in src/app/mailer.ts with at most 5 attempts. Never delete audit records.' });
    const { service } = makeService({ chunks: [JSON.stringify(out)] });
    const r = await service.generate({ ...baseInput, text });
    if (!r.ok) throw new Error('setup');
    expect(r.rendered).toContain('## Details from the request\n\n- MCROSS-118');
    expect(r.rendered).not.toContain('## Original request');
    expect(r.issues.map((i) => i.code)).toContain('literals-appended');
  });
  it('model critical_literals SUPPLEMENT the deterministic extraction; untrusted ones (not in the request) are ignored', async () => {
    const t = 'Add retries to the Mailer class.';
    const keep = makeService(okScript(validOutput({ enhanced_prompt: 'Add retries.', critical_literals: ['Mailer class'] })));
    const a = await keep.service.generate({ ...baseInput, text: t });
    expect(a.ok && a.rendered).toContain('- Mailer class'); // model literal enforced...
    const det = makeService(okScript(validOutput({ enhanced_prompt: 'Add retries.', critical_literals: [] })));
    const b = await det.service.generate({ ...baseInput, text: 'Add retries in src/app/mailer.ts' });
    expect(b.ok && b.rendered).toContain('src/app/mailer.ts'); // ...and deterministic extraction still works with none
    const bogus = makeService(okScript(validOutput({ enhanced_prompt: 'Add retries.', critical_literals: ['SECRET-999'] })));
    const c = await bogus.service.generate({ ...baseInput, text: t });
    expect(c.ok && c.rendered).not.toContain('SECRET-999');
  });
  it('--require / --policy items are present verbatim when the model omits them', async () => {
    const { service } = makeService(okScript(validOutput({ enhanced_prompt: 'Something else' })));
    const r = await service.generate({ text: 'Add a retry mechanism', requires: ['Keep Exact-Case SQLite'], policies: ['Never email customers'] });
    expect(r.ok && r.rendered).toContain('- Keep Exact-Case SQLite');
    expect(r.ok && r.rendered).toContain('- Never email customers');
  });
});

describe('intent-aware policies and checks', () => {
  const merged = mergePolicies({ cli: ['Use tabs'] });
  it('renders only applicable built-in policies; user policies always', () => {
    const texts = (i: (typeof INTENTS)[number]) => applicablePolicies(merged, i).map((p) => p.text);
    expect(texts('IMPLEMENTATION').join('|')).toMatch(/Do not claim verification[\s\S]*Report incomplete/);
    expect(texts('INFORMATION_RETRIEVAL').join('|')).toMatch(/Distinguish information you verified/);
    expect(texts('INFORMATION_RETRIEVAL').join('|')).not.toMatch(/Report incomplete|Do not claim verification/);
    expect(texts('CODE_REVIEW').join('|')).toMatch(/evidence[\s\S]*read-only/);
    expect(texts('EXPLANATION').join('|')).toMatch(/unsupported factual claims/);
    for (const i of INTENTS) expect(texts(i)).toContain('Use tabs');
  });
  it('mandatory-policy check is intent-aware: applicable required, non-applicable not forced', () => {
    const output = validOutput({ intent: 'INFORMATION_RETRIEVAL' });
    const pol = applicablePolicies(merged, 'INFORMATION_RETRIEVAL');
    const md = renderPrompt({ originalRequest: 'Add a retry mechanism', output, intent: 'INFORMATION_RETRIEVAL', requires: [], policies: pol, facts: [] });
    const ok = runChecks({ userText: 'Add a retry mechanism', requires: [], output, rendered: md, policies: pol });
    expect(ok.filter((i) => i.code === 'missing-mandatory-policy')).toEqual([]);
    const missing = runChecks({ userText: 'Add a retry mechanism', requires: [], output, rendered: 'nothing', policies: pol });
    expect(missing.filter((i) => i.code === 'missing-mandatory-policy').length).toBe(pol.length);
  });
  it('(7) exactly-once contradiction: acknowledging AND demanding is flagged; either alone is not', () => {
    const run = (t: string) => runChecks({ userText: 'Send emails', requires: [], output: validOutput({ enhanced_prompt: t }), rendered: '', policies: [] }).map((i) => i.code);
    const demand = 'Guarantee exactly-once delivery of every email.';
    const ack = 'SMTP cannot guarantee exactly-once delivery; aim for at-least-once with duplicate suppression.';
    expect(run(`Send emails. ${demand}\n${ack}`)).toContain('exactly-once-contradiction');
    expect(run(`Send emails. ${demand}`)).not.toContain('exactly-once-contradiction');
    expect(run(`Send emails. ${ack}`)).not.toContain('exactly-once-contradiction');
  });
});

describe('context budget with the compact semantic system prompt', () => {
  it('mandatory content fits num_ctx 4096 / num_predict 1024 with realistic input; system prompt stays compact', () => {
    const system = SYSTEM_RULES + '\n\n' + SCHEMA_INSTRUCTIONS;
    expect(estimateTokens(system)).toBeLessThan(1000); // estimate = ceil(chars/4); semantic-fidelity rules added 162 tokens to the 794-token prompt
    const entries = knowledge();
    const r = buildMetaPrompt(
      { intent: 'IMPLEMENTATION', userRequest: 'Add persistent retry state in SQLite for the weekly SMTP report. '.repeat(8), requires: ['Keep state in SQLite'], policies: ['No new runtime dependencies'], knowledge: ['email-delivery', 'databases', 'scheduling'].map((id, i) => ({ entry: entries.find((e) => e.id === id)!, score: 9 - i })), examples: [] },
      { numCtx: 4096, numPredict: 1024 },
    );
    expect(r.ok).toBe(true);
  });
});

describe('inflected natural-language requirements (mocked provider)', () => {
  const text = 'Discover interesting companies, rank them, explain why they deserve attention and identify associated risks.';
  const lits = ['discover interesting companies', 'rank them', 'explain why they deserve attention', 'identify associated risks'];
  const codes = (r: { ok: boolean; issues?: Array<{ code: string }> }) => (r.ok ? (r.issues ?? []).map((i) => i.code) : []);

  it('mocked: inflected rendering of model-listed phrases raises no warning and no Original request', async () => {
    const out = validOutput({ intent: 'GENERAL', enhanced_prompt: 'Discovers interesting companies, ranks them, explains why they deserve attention and identifies associated risks.', critical_literals: lits });
    const { service } = makeService(okScript(out));
    const r = await service.generate({ ...baseInput, text });
    if (!r.ok) throw new Error('setup');
    expect(codes(r)).not.toContain('missing-critical-literal');
    expect(codes(r)).not.toContain('original-request-appended');
    expect(codes(r)).not.toContain('literals-appended');
    expect(r.rendered).not.toContain('## Original request');
    expect(r.rendered).not.toContain('## Details from the request');
  });
  it('mocked: genuinely omitted soft phrases use the lighter Details list, never the whole request', async () => {
    const out = validOutput({ intent: 'GENERAL', enhanced_prompt: 'Handle the task.', critical_literals: lits });
    const { service } = makeService(okScript(out));
    const r = await service.generate({ ...baseInput, text });
    if (!r.ok) throw new Error('setup');
    expect(codes(r).filter((c) => c === 'missing-critical-literal')).toHaveLength(4);
    expect(codes(r)).toContain('literals-appended');
    expect(codes(r)).not.toContain('original-request-appended');
    expect(r.rendered).toContain('## Details from the request');
    expect(r.rendered).not.toContain('## Original request');
  });
  it('mocked: omitted hard literals still warn and fall back to the Original request', async () => {
    const t = 'Rank companies for MCROSS-118 in src/app/rank.ts, see https://example.com/spec and require v2.3.1.';
    const out = validOutput({ intent: 'GENERAL', enhanced_prompt: 'Ranks companies.', critical_literals: ['Rank companies', 'https://example.com/spec', 'v2.3.1'] });
    const { service } = makeService(okScript(out));
    const r = await service.generate({ ...baseInput, text: t });
    if (!r.ok) throw new Error('setup');
    const msgs = r.issues.filter((i) => i.code === 'missing-critical-literal').map((i) => i.message).join('\n');
    for (const lit of ['MCROSS-118', 'src/app/rank.ts', 'https://example.com/spec', 'v2.3.1']) expect(msgs).toContain(lit);
    expect(msgs).not.toContain('"Rank companies"');
    expect(codes(r)).toContain('original-request-appended');
    expect(r.rendered).toContain('## Original request');
  });
  it('mocked: an implicit-contrast request keeps both parts and the contrast is not flagged', async () => {
    const t = 'Review the scheduler design but not the implementation, rather than rewriting it.';
    const out = validOutput({ intent: 'CODE_REVIEW', enhanced_prompt: 'Reviews the scheduler design but not the implementation, rather than rewriting it.', critical_literals: ['review the scheduler design', 'rather than rewriting it'] });
    const { service } = makeService(okScript(out));
    const r = await service.generate({ ...baseInput, text: t });
    if (!r.ok) throw new Error('setup');
    expect(codes(r)).not.toContain('missing-critical-literal');
    expect(r.rendered).toMatch(/not the implementation/);
  });
  it('mocked: identifier-like words (GitHub, YouTube, TypeScript) do not trigger warnings or the heavy fallback', async () => {
    const t = 'Find startups on GitHub, rank them on YouTube, explain TypeScript risks.';
    const out = validOutput({ intent: 'GENERAL', enhanced_prompt: 'Finds startups on GitHub, ranks them on YouTube and explains TypeScript risks.', critical_literals: ['Find startups on GitHub', 'rank them on YouTube', 'explain TypeScript risks'] });
    const { service } = makeService(okScript(out));
    const r = await service.generate({ ...baseInput, text: t });
    if (!r.ok) throw new Error('setup');
    expect(codes(r)).not.toContain('missing-critical-literal');
    expect(r.rendered).not.toContain('## Original request');
  });
  it('mocked: a changed number inside a phrase is a warning (hard miss), unchanged numbers pass', async () => {
    const t = 'Show the top 10 companies on each page.';
    const bad = makeService(okScript(validOutput({ intent: 'GENERAL', enhanced_prompt: 'Show the top 5 companies on each page.', critical_literals: ['top 10 companies'] })), { constraintCheck: false }); // legacy literal layer in isolation; with the check on, a changed number is a critical finding (see recovery tests)
    const rb = await bad.service.generate({ ...baseInput, text: t });
    expect(codes(rb)).toContain('missing-critical-literal');
    const good = makeService(okScript(validOutput({ intent: 'GENERAL', enhanced_prompt: 'Shows the top 10 companies on each page.', critical_literals: ['top 10 companies'] })));
    const rg = await good.service.generate({ ...baseInput, text: t });
    expect(codes(rg)).not.toContain('missing-critical-literal');
  });
  it('mocked: duplicate model + extractor literals are warned once; two omissions never trigger the Original request', async () => {
    const t = 'Fix MCROSS-118 in src/app/mailer.ts and keep the report short.';
    const out = validOutput({ intent: 'GENERAL', enhanced_prompt: 'Fix the mailer and keep the report short.', critical_literals: ['MCROSS-118', 'src/app/mailer.ts'] });
    const { service } = makeService(okScript(out));
    const r = await service.generate({ ...baseInput, text: t });
    if (!r.ok) throw new Error('setup');
    expect(codes(r).filter((c) => c === 'missing-critical-literal')).toHaveLength(2);
    expect(codes(r)).toContain('literals-appended');
    expect(codes(r)).not.toContain('original-request-appended');
    expect(r.rendered).not.toContain('## Original request');
  });
  it('mocked: a dropped negation ("no telemetry" rendered as "with telemetry") is reported', async () => {
    const t = 'Ship the build with no telemetry.';
    const { service } = makeService(okScript(validOutput({ intent: 'GENERAL', enhanced_prompt: 'Ship the build with telemetry.', critical_literals: ['ship the build with no telemetry'] })), { constraintCheck: false });
    const r = await service.generate({ ...baseInput, text: t });
    expect(codes(r)).toContain('missing-critical-literal');
  });
  it('mocked: acronyms and e.g. in ordinary prose (CEO/CEOs, API/APIs, ALWAYS/Always) never produce the Original request', async () => {
    const t = 'Identify each CEO. Document the public APIs. ALWAYS cite sources. Rank companies, e.g. by revenue.';
    const out = validOutput({ intent: 'GENERAL', enhanced_prompt: 'Identify the CEOs, document each public API, always cite sources and rank companies by revenue.', critical_literals: ['Identify each CEO', 'Document the public APIs', 'ALWAYS cite sources', 'Rank companies, e.g. by revenue'] });
    const { service } = makeService(okScript(out));
    const r = await service.generate({ ...baseInput, text: t });
    if (!r.ok) throw new Error('setup');
    expect(codes(r)).not.toContain('missing-critical-literal');
    expect(r.rendered).not.toContain('## Original request');
  });
  it('mocked: prohibitions rendered as a Markdown list under one "Do not:" lead-in are preserved (no fallback)', async () => {
    const t = 'Do not modify the billing module. Never delete audit records. Avoid new dependencies.';
    const out = validOutput({ intent: 'GENERAL', enhanced_prompt: 'Do not:\n- modify the billing module\n- delete audit records\n- add new dependencies', critical_literals: [] });
    const { service } = makeService(okScript(out));
    const r = await service.generate({ ...baseInput, text: t });
    if (!r.ok) throw new Error('setup');
    expect(codes(r)).not.toContain('missing-critical-literal');
    expect(r.rendered).not.toContain('## Original request');
    expect(r.rendered).not.toContain('## Details from the request');
  });
  it('mocked: a changed slash path is warned; a pros/cons pair rendered as words costs only a light Details entry', async () => {
    const bad = makeService(okScript(validOutput({ intent: 'GENERAL', enhanced_prompt: 'Rebase onto origin/master; main is stale.', critical_literals: ['origin/main'] })), { constraintCheck: false });
    const rb = await bad.service.generate({ ...baseInput, text: 'Rebase onto origin/main' });
    expect(codes(rb)).toContain('missing-critical-literal');
    const soft = makeService(okScript(validOutput({ intent: 'GENERAL', enhanced_prompt: 'List the pros and cons.', critical_literals: ['list pros/cons'] })));
    const rs = await soft.service.generate({ ...baseInput, text: 'Please list pros/cons.' });
    if (!rs.ok) throw new Error('setup');
    expect(codes(rs)).not.toContain('original-request-appended');
    expect(rs.rendered).not.toContain('## Original request');
  });
  it('mocked: a number-suffixed limit that became a longer number is a hard miss', async () => {
    const t = 'Return at most 10';
    const { service } = makeService(okScript(validOutput({ intent: 'GENERAL', enhanced_prompt: 'Return at most 100 rows.', critical_literals: ['at most 10'] })), { constraintCheck: false });
    const r = await service.generate({ ...baseInput, text: t });
    expect(codes(r)).toContain('missing-critical-literal');
  });
});

describe('foundation prompt guidance', () => {
  const system = SYSTEM_RULES + '\n\n' + SCHEMA_INSTRUCTIONS;
  it('tells the model to read the whole request, honor implicit contrasts and flag ambiguity', () => {
    expect(SCHEMA_INSTRUCTIONS).toMatch(/whole request before choosing the primary action/);
    for (const c of ['but not', 'instead of', 'rather than']) expect(SCHEMA_INSTRUCTIONS).toContain(c);
    expect(SCHEMA_INSTRUCTIONS).toMatch(/ambiguous or contradictory, keep both readings/);
    expect(SCHEMA_INSTRUCTIONS).toMatch(/never silently pick one or override a requirement/);
  });
  it('critical_literals asks for hard literals only, not verb phrases', () => {
    expect(SCHEMA_INSTRUCTIONS).toMatch(/critical_literals[^\n]*identifiers, paths, URLs, commands, versions, quoted strings and numbers copied EXACTLY; never ordinary verb phrases/);
  });
  it('stays under budget (estimateTokens)', () => {
    console.log(`system prompt estimate: ${estimateTokens(system)} tokens (baseline before the semantic-fidelity change: 794)`);
    expect(estimateTokens(system)).toBeLessThan(1000);
    expect(estimateTokens(system) - 794).toBeLessThanOrEqual(170); // fidelity rules + constraints field; keep the prompt compact
  });
});
