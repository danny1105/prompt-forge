import { describe, expect, it } from 'vitest';
import { runChecks } from '../src/domain/checks.js';
import { mergePolicies } from '../src/domain/policy.js';
import { renderPrompt } from '../src/domain/render.js';
import type { ModelOutput } from '../src/domain/schema.js';
import { validOutput } from './helpers.js';

function check(userText: string, out: Partial<ModelOutput>, o: { requires?: string[]; maxWords?: number; renderedOverride?: string } = {}) {
  const output = validOutput(out);
  const policies = mergePolicies({});
  const requires = o.requires ?? [];
  const rendered = o.renderedOverride ?? renderPrompt({ originalRequest: userText, output, requires, policies, facts: [] });
  return runChecks({ userText, requires, output, rendered, policies, maxWords: o.maxWords });
}
const codes = (xs: { code: string }[]) => xs.map((x) => x.code);

const P = (t: string) => ({ enhanced_prompt: t });

describe('checks', () => {
  it('clean output has no issues', () => {
    expect(check('Add a retry mechanism', {})).toEqual([]);
  });
  it('(a) warns (informational) on a dropped requirement, not on a preserved one', () => {
    const dropped = check('Add retries. Persist state in SQLite database tables.', P('Add retries.'));
    expect(codes(dropped)).toContain('possible-dropped-requirement');
    expect(dropped.find((i) => i.code === 'possible-dropped-requirement')!.severity).toBe('warning');
    const kept = check('Add retries. Persist state in SQLite database tables.', P('Add retries and persist state in SQLite database tables.'));
    expect(codes(kept)).not.toContain('possible-dropped-requirement');
    const req = check('Add retries', P('Add retries'), { requires: ['Never delete audit records permanently'] });
    expect(codes(req)).toContain('possible-dropped-requirement');
  });
  it('(a) threshold is configurable', () => {
    const output = validOutput({ enhanced_prompt: 'alpha beta' });
    const base = { userText: 'alpha beta gamma delta', requires: [], output, rendered: '', policies: [] };
    expect(codes(runChecks({ ...base, overlapThreshold: 0.9 }))).toContain('possible-dropped-requirement');
    expect(codes(runChecks({ ...base, overlapThreshold: 0.4 }))).not.toContain('possible-dropped-requirement');
  });
  it('(b) errors when a mandatory policy is absent from rendered output; key-phrase presence counts as present', () => {
    const issues = check('Add a retry mechanism', {}, { renderedOverride: 'nothing here' });
    expect(issues.filter((i) => i.code === 'missing-mandatory-policy' && i.severity === 'error').length).toBeGreaterThan(0);
    const ok = check('Add a retry mechanism', {}, { renderedOverride: 'Do not claim tests that were not executed. Report incomplete work honestly.' });
    expect(codes(ok)).not.toContain('missing-mandatory-policy');
  });
  it('(c) errors on fabricated verification claims unless in user input', () => {
    const bad = check('Add a retry mechanism', P('Add retries. All tests passed and it was successfully verified.'));
    expect(bad.filter((i) => i.code === 'fabricated-verification-claim' && i.severity === 'error').length).toBeGreaterThanOrEqual(2);
    const ok = check('Our tests passed last week; add a retry mechanism', P('Add a retry mechanism. The tests passed previously.'));
    expect(codes(ok)).not.toContain('fabricated-verification-claim');
  });
  it('(d) warns on invented file paths and identifiers, not ones the user gave', () => {
    const bad = check('Add a retry mechanism', P('Add retries: edit src/app/mailer.ts and call `Mailer.send.retry`.'));
    expect(bad.filter((i) => i.code === 'invented-repo-fact').length).toBeGreaterThanOrEqual(2);
    const ok = check('Add a retry mechanism in src/app/mailer.ts', P('Add a retry mechanism: edit src/app/mailer.ts'));
    expect(codes(ok)).not.toContain('invented-repo-fact');
  });
  it('(e) warns on code fences unless the user asked for code', () => {
    const fenced = P('Add a retry mechanism. Use:\n```ts\nconst a = 1\n```');
    expect(codes(check('Add a retry mechanism', fenced))).toContain('unrequested-code');
    expect(codes(check('Add a retry mechanism and show a code snippet', fenced))).not.toContain('unrequested-code');
  });
  it('(f) length is informational only (a warning, never an error), configurable, and nothing is truncated', () => {
    const long = P('Add a retry mechanism. ' + Array(60).fill('word').join(' '));
    const issues = check('Add a retry mechanism', long, { maxWords: 50 });
    expect(codes(issues)).toContain('excessive-length');
    expect(issues.find((i) => i.code === 'excessive-length')!.severity).toBe('warning');
    expect(codes(check('Add a retry mechanism', long))).not.toContain('excessive-length');
  });
  it('(g) warns on invented mandatory numbers unless the user gave them', () => {
    const bad = check('Add a retry mechanism', P('Add retries. Retries must happen exactly 7 times.'));
    expect(codes(bad)).toContain('invented-mandatory-number');
    const ok = check('Add a retry mechanism with 7 attempts', P('Add retries. Retries must happen exactly 7 times.'));
    expect(codes(ok)).not.toContain('invented-mandatory-number');
  });
});
