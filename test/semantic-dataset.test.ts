import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { criticalFindings, validateConstraints } from '../src/domain/constraints.js';

interface Case { id: string; intent: string; request: string; valid: string[]; invalid: string[]; oracle: string[]; note?: string }
const cases = JSON.parse(readFileSync('eval/semantic/cases.json', 'utf8')) as Case[];
/** Documented limitations of the lexical validator (see docs/semantic-validation.md); asserted so that a change in either direction is noticed. */
const KNOWN_MISSED_CORRUPTIONS = new Set<string>([]);
const KNOWN_FALSE_POSITIVES = new Set<string>([]);

const crit = (c: Case, enhanced: string) => criticalFindings(validateConstraints({ request: c.request, enhanced, intent: c.intent }));

describe('diverse semantic dataset (eval/semantic/cases.json)', () => {
  it('has real diversity', () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(new Set(cases.map((c) => c.intent)).size).toBeGreaterThanOrEqual(5);
  });
  it('every faithful paraphrase satisfies its own oracle (dataset sanity) and every corruption violates it', () => {
    for (const c of cases) {
      for (const v of c.valid) for (const o of c.oracle) expect(new RegExp(o, 'i').test(v), `${c.id} valid "${v}" vs /${o}/`).toBe(true);
      for (const v of c.invalid) expect(c.oracle.every((o) => new RegExp(o, 'i').test(v)), `${c.id} invalid "${v}" should violate the oracle`).toBe(false);
    }
  });
  for (const c of cases) {
    for (const bad of c.invalid) {
      const known = KNOWN_MISSED_CORRUPTIONS.has(c.id);
      it(`${known ? '[known gap] ' : ''}corruption is critical: ${c.id}`, () => {
        const f = crit(c, bad);
        if (known) expect(f).toEqual([]);
        else expect(f.length, `"${c.request}" -> "${bad}"`).toBeGreaterThan(0);
      });
    }
    for (const ok of c.valid) {
      const known = KNOWN_FALSE_POSITIVES.has(c.id);
      it(`${known ? '[known false positive] ' : ''}faithful paraphrase is not critical: ${c.id}`, () => {
        const f = crit(c, ok);
        if (known) expect(f.length).toBeGreaterThan(0);
        else expect(f.map((x) => `${x.kind}: ${x.detail}`), `"${c.request}" -> "${ok}"`).toEqual([]);
      });
    }
  }
});
