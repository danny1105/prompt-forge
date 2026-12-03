import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { criticalFindings, validateConstraints } from '../src/domain/constraints.js';

interface Case { id: string; intent: string; request: string; valid: string[]; corrupt: string[] }
const cases = JSON.parse(readFileSync('eval/holdout/cases.json', 'utf8')) as Case[];
const run = (c: Case, e: string) => criticalFindings(validateConstraints({ request: c.request, enhanced: e, intent: c.intent })).length > 0;

/**
 * Holdout set written BEFORE the validator was run against it (initial, untuned: 20.0% false rejection, 19.7% false
 * acceptance; see eval/holdout/results-initial.json and docs/holdout-results.md). These bounds pin the tuned state so a
 * regression is noticed; they are not a claim of generalization.
 */
describe('holdout validator evaluation (no model)', () => {
  const valid = cases.flatMap((c) => c.valid.map((e) => ({ c, e })));
  const corrupt = cases.flatMap((c) => c.corrupt.map((e) => ({ c, e })));
  it('has at least 30 unseen cases with valid and corrupted enhancements', () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(valid.length).toBeGreaterThanOrEqual(30);
    expect(corrupt.length).toBeGreaterThanOrEqual(60);
  });
  it('false rejection of valid paraphrases stays <= 5%', () => {
    const rejected = valid.filter(({ c, e }) => run(c, e));
    expect(rejected.length / valid.length, rejected.map((r) => `${r.c.id}: ${r.e}`).join('\n')).toBeLessThanOrEqual(0.05);
  });
  it('false acceptance of corrupted enhancements stays <= 17%', () => {
    const accepted = corrupt.filter(({ c, e }) => !run(c, e));
    expect(accepted.length / corrupt.length, accepted.map((r) => `${r.c.id}: ${r.e}`).join('\n')).toBeLessThanOrEqual(0.17);
  });
});
