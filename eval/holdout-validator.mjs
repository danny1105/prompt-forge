// Runs the validator over eval/holdout/cases.json (no model). Usage: node eval/holdout-validator.mjs [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { validateConstraints } from '../dist/domain/constraints.js';
const cases = JSON.parse(readFileSync(new URL('./holdout/cases.json', import.meta.url), 'utf8'));
const rows = [];
for (const c of cases) {
  for (const [kind, list] of [['valid', c.valid], ['corrupt', c.corrupt]]) for (const e of list) {
    const f = validateConstraints({ request: c.request, enhanced: e, intent: c.intent });
    const crit = f.filter((x) => x.severity === 'critical');
    rows.push({ id: c.id, kind, enhanced: e, critical: crit.map((x) => x.kind), uncertain: f.filter((x) => x.severity === 'uncertain').map((x) => x.kind), rejected: crit.length > 0 });
  }
}
const v = rows.filter((r) => r.kind === 'valid');
const k = rows.filter((r) => r.kind === 'corrupt');
const falseReject = v.filter((r) => r.rejected);
const falseAccept = k.filter((r) => !r.rejected);
const pct = (n, d) => `${((100 * n) / d).toFixed(1)}% (${n}/${d})`;
console.log(JSON.stringify({ cases: cases.length, validVariants: v.length, corruptVariants: k.length, falseRejectionRate: pct(falseReject.length, v.length), falseAcceptanceRate: pct(falseAccept.length, k.length), corruptionDetectionRate: pct(k.length - falseAccept.length, k.length) }, null, 1));
console.log('\nFALSE REJECTIONS (valid flagged critical):'); for (const r of falseReject) console.log(` ${r.id} [${r.critical}] ${r.enhanced}`);
console.log('\nFALSE ACCEPTANCES (corrupt not flagged critical):'); for (const r of falseAccept) console.log(` ${r.id} [uncertain: ${r.uncertain}] ${r.enhanced}`);
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(rows, null, 1));
