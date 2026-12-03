import { describe, expect, it } from 'vitest';
import { makeService, okScript, validOutput } from './helpers.js';

/**
 * Default-configuration counterparts of the tests that run the legacy literal layer in isolation with
 * `constraintCheck: false`. Same inputs, default config: they must either still be handled, or be rejected safely.
 */
const base = { requires: [] as string[], policies: [] as string[] };
const codes = (r: { ok: boolean; issues?: Array<{ code: string }> }) => (r.ok ? r.issues!.map((i) => i.code) : []);

describe('default pipeline: counterparts of the isolated legacy-literal tests', () => {
  it('intent fallback paths still make exactly one call with faithful output (default config)', async () => {
    const text = 'Review src/app/a/b.ts. Do not modify files.';
    const faithful = 'Review src/app/a/b.ts. Do not modify files.';
    for (const o of [validOutput({ intent: 'CODE_REVIEW', enhanced_prompt: faithful }), validOutput({ intent: 'banana', enhanced_prompt: faithful }), validOutput({ intent: 'CODE_REVIEW', enhanced_prompt: faithful, critical_literals: ['src/app/a/b.ts'] })]) {
      const { service, provider } = makeService(okScript(o));
      const r = await service.generate({ ...base, text });
      expect(r.ok && r.enhancement).toBe('accepted');
      expect(provider.calls).toHaveLength(1);
    }
  });
  it('omitted HARD literals only (ids, paths) are still restored verbatim with ONE call', async () => {
    const text = 'Fix MCROSS-118 in src/app/mailer.ts and keep the report short.';
    const { service, provider } = makeService(okScript(validOutput({ intent: 'GENERAL', enhanced_prompt: 'Fix the mailer and keep the report short.', critical_literals: ['MCROSS-118', 'src/app/mailer.ts'] })));
    const r = await service.generate({ ...base, text });
    if (!r.ok) throw new Error('setup');
    expect(provider.calls).toHaveLength(1);
    expect(r.enhancement).toBe('accepted');
    expect(codes(r)).toContain('literals-appended');
    expect(r.rendered).toContain('MCROSS-118');
    expect(r.rendered).toContain('src/app/mailer.ts');
  });
  it('several omissions incl. a prohibition: no defective prompt is returned (rejected -> original, <= 2 calls)', async () => {
    const text = 'Add retries for MCROSS-118 in src/app/mailer.ts, at most 5 attempts. Never delete audit records.';
    const { service, provider } = makeService(okScript(validOutput({ enhanced_prompt: 'Add retry handling to the mailer.' })));
    const r = await service.generate({ ...base, text });
    if (!r.ok) throw new Error('setup');
    expect(r.enhancement).toBe('rejected');
    expect(r.rendered.trim()).toBe(text);
    expect(provider.calls.length).toBeLessThanOrEqual(2);
  });
  it.each([
    ['dropped negation', 'Ship the build with no telemetry.', 'Ship the build with telemetry.'],
    ['changed number in a phrase', 'Show the top 10 companies on each page.', 'Show the top 5 companies on each page.'],
    ['number-suffixed limit became longer', 'Return at most 10 rows.', 'Return at most 100 rows.'],
    ['changed path/branch', 'Rebase onto origin/main and keep main clean.', 'Rebase onto origin/master; main is stale.'],
  ])('%s: rejected to the original request by default (never returned as enhanced)', async (_n, text, bad) => {
    const { service, provider } = makeService(okScript(validOutput({ intent: 'GENERAL', enhanced_prompt: bad })));
    const r = await service.generate({ ...base, text });
    if (!r.ok) throw new Error('setup');
    expect(r.enhancement, `${text} -> ${bad}`).toBe('rejected');
    expect(r.rendered.trim()).toBe(text);
    expect(provider.calls).toHaveLength(2);
  });
  it('unchanged numbers and faithful wording still pass with one call', async () => {
    const { service, provider } = makeService(okScript(validOutput({ intent: 'GENERAL', enhanced_prompt: 'Show the top 10 companies on each page.' })));
    const r = await service.generate({ ...base, text: 'Show the top 10 companies on each page.' });
    expect(r.ok && r.enhancement).toBe('accepted');
    expect(provider.calls).toHaveLength(1);
  });
});

describe('model-supplied constraints are supplementary, never authoritative', () => {
  const text = 'Use my private GitHub account. Do not push to main.';
  const bad = 'Use a GitHub account and push to main.';
  it('an empty list, omitted list, or irrelevant/ungrounded list cannot suppress a finding', async () => {
    for (const constraints of [[], ['something unrelated to the request'], ['summary', 'tone'], undefined]) {
      const { service } = makeService(okScript(validOutput({ enhanced_prompt: bad, ...(constraints ? { constraints } : {}) })));
      const r = await service.generate({ ...base, text });
      expect(r.ok && r.enhancement, JSON.stringify(constraints)).toBe('rejected');
    }
  });
  it('flagging more spans only makes validation stricter, never more lenient', async () => {
    const faithful = 'Use my private GitHub account. Do not push to main.';
    const { service } = makeService(okScript(validOutput({ enhanced_prompt: faithful, constraints: ['my private GitHub account', 'Do not push to main'] })));
    const r = await service.generate({ ...base, text });
    expect(r.ok && r.enhancement).toBe('accepted'); // a faithful prompt still passes when everything is flagged
  });
  it('a model that flags nothing still gets the deterministic checks (the reported defect is caught)', async () => {
    const req = 'Use my private accounts github creds to push. Once initial commmit is done, update the main then add a thorough readme.';
    const defect = 'Use the provided GitHub credentials to push. After the initial commit, switch to the main branch and add a thorough README.';
    const { service } = makeService(okScript(validOutput({ enhanced_prompt: defect, constraints: [] })));
    const r = await service.generate({ ...base, text: req });
    expect(r.ok && r.enhancement).toBe('rejected');
  });
});
