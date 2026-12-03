import { STOPWORDS } from './checks.js';
import { PATH_RE, URL_RE } from './literals.js';
import { stem } from './text.js';

/**
 * Semantic constraint validator: compares the ORIGINAL request with the ENHANCED prompt and reports where a
 * constraint was lost, weakened, reversed or replaced. Pure and deterministic (no model call).
 *
 * It does not use a topic/keyword list. It relies on closed grammatical classes (negation, restriction, limits,
 * conditions, ordering, possessives, quantifiers, modal strength) and on structure (clause matching, modifier->head
 * adjacency, lead verb, order of clauses). Anything outside those classes is "uncertain" at most.
 *
 * LIMITATIONS (by design, see docs/semantic-validation.md): it is a conservative lexical/structural heuristic, not
 * semantic equivalence. Synonym swaps of a modifier or lead verb ("update" -> "bring up to date") are reported as
 * critical (a false positive costs one bounded correction call); meaning changes that keep the same words
 * (e.g. scope shifts via word order, pronoun reference) can be missed.
 */
export type FindingKind =
  | 'missing-requirement'
  | 'removed-negation'
  | 'introduced-negation'
  | 'weakened-constraint'
  | 'qualifier-loss'
  | 'ownership-loss'
  | 'changed-operation'
  | 'introduced-assumption'
  | 'order-violation'
  | 'conflicting-requirements'
  | 'negation-change';

export interface ConstraintFinding {
  /** critical = confirmed by a structural rule (blocks / triggers correction); uncertain = heuristic, warning only. */
  severity: 'critical' | 'uncertain';
  kind: FindingKind;
  /** The original clause the finding is about. */
  source: string;
  detail: string;
}

export interface ValidateInput {
  /** Validated intent: operation (lead-verb) changes are critical for state-changing work (IMPLEMENTATION) and for model-flagged operations; elsewhere they are warnings. */
  intent?: string;
  request: string;
  enhanced: string;
  /** Spans the model flagged as constraints; trusted only when they literally occur in the request. */
  modelConstraints?: string[];
}

// ---- closed-class families (function words, not domain vocabulary) ----
type Family = 'NEG' | 'ONLY' | 'LIMIT' | 'COND' | 'ORDER' | 'OWN' | 'ALL';
const W = (alts: string) => new RegExp(`(?<![\\w-])(?:${alts})(?![\\w-])`, 'i');
const FAMILY_RE: Record<Family, RegExp> = {
  NEG: W('no|not|never|without|cannot|neither|nor|none|nothing|nobody|avoid\\w*|exclud\\w+|except|prohibit\\w*|forbid\\w*|forbidden|instead of|rather than|unless|refrain|omit\\w*|leav(?:e|es|ing) out|untouched|unchanged|unmodified'),
  ONLY: W('only|solely|exclusively|exactly|strictly|alone|restricted to|limited to|reserved for|just'),
  LIMIT: W('at most|at least|up to|maximum|minimum|max|min|exceed\\w*|cap(?:ped)? (?:at|of)|(?:under|below|over|above|within)\\s+[$€£]?\\d'),
  COND: new RegExp(`${W('if|unless|whenever|provided|in case|when').source}|^\\s*(?:should|were|had)\\s+(?:the|this|that|it|a|an|any)\\b`, 'i'),
  ORDER: W('before|after|once|then|followed|prior to|until|afterwards|beforehand|subsequently'), // not first/next/finally: ordinal adjectives ("first line")
  OWN: new RegExp(`${W('my|mine|our|ours|own|myself').source}|(?<=\\p{L})['’]s(?![\\w-])`, 'iu'),
  ALL: W('all|every|each|both'),
};
/** Families whose loss or whose clause scope makes the whole clause "restrictive": every non-predicate word must survive. */
const RESTRICTIVE: Family[] = ['NEG', 'ONLY', 'LIMIT', 'ALL'];
/** Words that turn a specific reference into an unspecified one ("my account" -> "the provided account", "an account"). */
const GENERIC = new Set('any some available provided given default suitable appropriate relevant applicable existing specified certain necessary'.split(' '));
const FAMILY_WORDS = new Set(
  'no not never without cannot neither nor none nothing nobody avoid except instead rather than unless refrain only solely exclusively exactly strictly alone restricted limited reserved just most least up maximum minimum max min exceed cap capped above if whenever provided case when before after once then first finally followed prior until afterwards next beforehand subsequently my mine our ours own myself all every each both sure please also'.split(' '),
);
const OBLIG_RE = W('must|shall|required?|always|ensure|make sure|mandatory|need to|have to');
const HEDGE_RE = W('if (?:necessary|needed|possible|appropriate|applicable|required|you (?:want|like|wish))|where (?:possible|feasible|applicable|appropriate|necessary)|as (?:needed|necessary|appropriate)|when (?:appropriate|needed|necessary)|optionally|ideally|preferably|consider(?:ing)?|try to|feel free|at your discretion|may|might|could');
const WEAK_RE = new RegExp(`${HEDGE_RE.source}|(?<![\\w-])(?:recommended|ought)(?![\\w-])|(?<!^)(?<![\\w-])should(?![\\w-])`, 'i'); // sentence-initial "Should X fail" is a conditional, not a modal

/** Contractions and comparative limits are normalised so they reach the right family. */
function normalize(s: string): string {
  return s
    .replace(/\b(do|does|did|is|are|was|were|can|could|should|would|must|have|has|had|wo)nt\b/gi, '$1 not') // missing apostrophe
    .replace(/\b(can)['’]t\b/gi, '$1 not')
    .replace(/\b(\w+)n['’]t\b/gi, '$1 not')
    .replace(/\bno (more|greater|higher|longer) than\b/gi, 'at most')
    .replace(/\bno (less|fewer|lower|shorter) than\b/gi, 'at least')
    .replace(/\bnot (?:more|greater|higher) than\b/gi, 'at most')
    .replace(/\bnot (?:to )?exceed\b/gi, 'at most');
}
const families = (s: string): Set<Family> => new Set((Object.keys(FAMILY_RE) as Family[]).filter((f) => FAMILY_RE[f].test(s)));
/** Words that flip the polarity of a verb (as opposed to scope words like "except"). */
const POLARITY_RE = W('not|no|never|cannot|without');
const negCount = (s: string) => (s.match(new RegExp(FAMILY_RE.NEG.source, 'gi')) ?? []).length;

// ---- tokens and fuzzy equality ----
interface Tok {
  w: string;
  raw: string;
  i: number;
  /** Sentence number inside the text (qualifier binding never crosses a sentence). */
  s: number;
}
const tokens = (s: string): Tok[] => [...s.matchAll(/\$?\d+(?:[.,]\d+)*|\p{L}[\p{L}\p{N}]*/gu)].map((m, i) => ({ w: m[0].toLowerCase(), raw: m[0], i, s: (s.slice(0, m.index).match(/[.!?;]\s/g) ?? []).length }));
const STOP = new Set([...STOPWORDS, 'one', 'thing', 'things', 'stuff', 'them', 'him', 'her', 'his', 'hers', 'itself', 'themselves', 'there', 'here', 'which', 'what', 'who', 'whom', 'whose', 'where', 'why', 'how', 'every', 'anything', 'something', 'everything']);
/** Single capital letters are labels (account A / B); "A" and "I" count only mid-sentence (they are also words). */
const isLabel = (t: Tok, first: boolean) => /^[A-Z]$/.test(t.raw) && !(first && /^[AI]$/.test(t.raw));
const isContent = (t: Tok, first: boolean) => isLabel(t, first) || /\d/.test(t.w) || (t.w.length >= 3 && !STOP.has(t.w) && !FAMILY_WORDS.has(t.w));
/** Verb-like inflections are tolerated when substituted inside a restrictive clause ("pushed" -> "included"). */
const isPredicate = (w: string) => w.length > 4 && /(?:ed|ing)$/.test(w);

/** True when a and b differ by at most one insertion, deletion, substitution or adjacent swap. */
function lev1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
}
/** Same word modulo inflection, typo (1 edit, len >= 5) or truncation (creds/credentials, shorter >= 4 chars and >= 40%). */
function same(a: string, b: string): boolean {
  if (a === b) return true;
  const sa = stem(a);
  const sb = stem(b);
  if (sa === sb) return true;
  const [s, l] = sa.length <= sb.length ? [sa, sb] : [sb, sa];
  if (s.length >= 4 && l.startsWith(s) && s.length / l.length >= 0.4) return true;
  return s.length >= 5 && lev1(sa, sb);
}
const hasWord = (pool: Tok[], w: string) => pool.some((t) => same(t.w, w));

// ---- clause segmentation ----
interface Clause {
  text: string;
  /** The whole sentence the clause belongs to (family/hedge checks use it so "After X, do Y" keeps its marker). */
  sentence: string;
}
const LEAD_SUB_RE = /^((?:once|after|before|when|if|unless|until|while|as soon as)\b[^,]*),\s+(.+)$/i;
const THEN_RE = /\s*,?\s+(?:and\s+)?then\s+/i;

function stripLiterals(s: string): string {
  return s.replace(new RegExp(URL_RE.source, 'gi'), ' ').replace(/"[^"\n]*"|“[^”\n]*”/g, ' ').replace(new RegExp(PATH_RE.source, 'g'), ' ').replace(/`[^`\n]*`/g, ' ').replace(/\b[A-Z][A-Z0-9]{1,9}-\d+\b|(?<![\w-])--[a-z][\w-]+/g, ' '); // ids/flags: enforced exactly by the literal layer
}
function splitClauses(text: string): Clause[] {
  const out: Clause[] = [];
  for (const raw of normalize(stripLiterals(text)).split(/(?<=[.!?;])\s+|\n+/)) {
    const sentence = raw.replace(/^[\s#>*•-]+|^\d+[.)]\s+/g, '').replace(/[.!?;:\s]+$/g, '').trim();
    if (!sentence) continue;
    const sub = LEAD_SUB_RE.exec(sentence);
    const parts = (sub ? [sub[1]!, ...sub[2]!.split(THEN_RE)] : sentence.split(THEN_RE)).flatMap((p) => p.split(/,\s+(?=(?:but|however|although|though)\s)/i));
    for (const p of parts) if (p.trim()) out.push({ text: p.trim(), sentence });
  }
  return out;
}

// ---- ordering ----
const ORDER_SPLIT: Array<[RegExp, boolean]> = [
  [/^(?:once|after|as soon as|when)\s+(.+?),\s*(.+)$/i, false],
  [/^before\s+(.+?),\s*(.+)$/i, true],
  [/^(.+?)\s+(?:before|prior to)\s+(.+)$/i, false],
  [/^(.+?)\s+(?:after|following|once|as soon as)\s+(.+)$/i, true],
  [/^(.+?)\s+(?:and then|followed by)\s+(.+)$/i, false],
];
/** [earlier, later] pairs expressed in a sentence. */
function orderPairs(sentence: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [re, swap] of ORDER_SPLIT) {
    const m = re.exec(sentence);
    if (m) out.push(swap ? [m[2]!, m[1]!] : [m[1]!, m[2]!]);
  }
  const chain = sentence.split(THEN_RE);
  for (let i = 0; i + 1 < chain.length; i++) out.push([chain[i]!, chain[i + 1]!]);
  return out;
}
const contentOf = (s: string) => tokens(s).filter((t, i) => isContent(t, i === 0));

// ---- the validator ----
const cover = (need: Tok[], pool: Tok[]) => (need.length ? need.filter((t) => hasWord(pool, t.w)).length / need.length : 1);
const FILLER_LEAD = /^(?:(?:and|also|then|please|so|but|now|next|finally|first|afterwards|just|make sure(?: that)?|be sure to|i (?:want|need) you to|you (?:should|must|need to|will)|can you|could you|do not|never|always|ensure(?: that)?)\s+)+/i;

/** Prepositions (closed class) never count as a replacement qualifier. */
const PREP = new Set('of in on at by to for with from into onto over under against across via per about through between among within upon during after before'.split(' '));
type Slot = 'emptied' | 'generic' | 'substituted';
/**
 * What replaced a lost qualifier? Looks at the 2 rendered words next to its retained neighbour (the word it used to
 * qualify): a generic/indefinite word -> 'generic'; a different specific word -> 'substituted' (cannot be verified
 * lexically); nothing -> 'emptied' (the restriction is simply gone).
 */
function slotState(toks: Tok[], idx: number, kept: (t: Tok) => boolean, rendered: Tok[], sourceAll: Tok[], articlesGeneric = false): Slot {
  const content = (t: Tok, k: number) => isContent(t, k === 0);
  let head = -1;
  let before = true;
  for (let k = idx + 1; k < toks.length; k++) if (content(toks[k]!, k) && kept(toks[k]!)) { head = k; break; }
  if (head < 0) {
    before = false;
    for (let k = idx - 1; k >= 0; k--) if (content(toks[k]!, k) && kept(toks[k]!)) { head = k; break; }
  }
  if (head < 0) return 'emptied';
  const h = rendered.findIndex((t) => same(t.w, toks[head]!.w));
  if (h < 0) return 'emptied';
  const win = before ? rendered.slice(Math.max(0, h - 2), h) : rendered.slice(h + 1, h + 3);
  if (win.some((t) => GENERIC.has(t.w) || (articlesGeneric && before && (t.w === 'a' || t.w === 'an')))) return 'generic';
  return win.some((t) => isContent(t, false) && !PREP.has(t.w) && !hasWord(sourceAll, t.w)) ? 'substituted' : 'emptied';
}

const sFamOrderCond = (sentence: string) => FAMILY_RE.ORDER.test(sentence) || FAMILY_RE.COND.test(sentence);

export function validateConstraints(input: ValidateInput): ConstraintFinding[] {
  const findings: ConstraintFinding[] = [];
  const src = splitClauses(input.request);
  const dst = splitClauses(input.enhanced);
  const dstSentences = [...new Map(dst.map((c) => [c.sentence, c])).values()];
  const pairs = dstSentences.slice(1).map((c, i) => ({ text: `${dstSentences[i]!.sentence}. ${c.sentence}`, sentence: `${dstSentences[i]!.sentence}. ${c.sentence}` }));
  const units = [...dst, ...dstSentences.map((c) => ({ text: c.sentence, sentence: c.sentence })), ...pairs].map((c) => ({ ...c, toks: tokens(c.text), sToks: tokens(c.sentence) }));
  const srcToks = tokens(normalize(input.request));
  const negSrc = src.filter((c) => families(c.text).has('NEG'));
  const reqLower = normalize(input.request).toLowerCase();
  const flagged = (input.modelConstraints ?? []).map((c) => normalize(c).toLowerCase().trim()).filter((c) => c.length >= 3 && reqLower.includes(c));

  const add = (severity: ConstraintFinding['severity'], kind: FindingKind, source: string, detail: string) => findings.push({ severity, kind, source: source.slice(0, 160), detail });

  for (const c of src) {
    const toks = tokens(c.text);
    const fam = families(c.text);
    const sentFam = families(c.sentence);
    const modelFlag = flagged.some((f) => normalize(c.text).toLowerCase().includes(f) || f.includes(normalize(c.text).toLowerCase()));
    const restrictive = modelFlag || RESTRICTIVE.some((f) => fam.has(f));
    const content = toks.filter((t, i) => isContent(t, i === 0)).filter((t, i, a) => a.findIndex((x) => x.w === t.w) === i);
    if (!content.length || /:$/.test(c.text) || (toks.length <= 2 && !fam.size)) continue; // labels ("Remote url:") carry only literals

    // best unit: highest coverage; near-ties prefer the unit with the same number of negations and the same families
    let best = { cov: -1, score: -1, u: units[0] };
    for (const u of units) {
      const cov = cover(content, u.toks);
      const score = cov + (negCount(u.text) === negCount(c.text) ? 0.05 : 0) + ([...fam].every((f) => families(u.sentence).has(f)) ? 0.02 : 0);
      if (score > best.score) best = { cov, score, u };
    }
    const u = best.u;
    if (!u || best.cov < 0.5) {
      // a step inside a condition/sequence ("if X fails, roll back"; "then add Y") is part of the constraint
      if (restrictive || fam.has('COND') || sentFam.has('COND') || sentFam.has('ORDER') || /^(?:but|however|although|though)\b/i.test(c.text)) add('critical', 'missing-requirement', c.text, 'The requirement (a constraint, condition, limit or sequenced step) does not appear in the enhanced prompt.');
      continue; // plain unmatched clauses are covered by the term-overlap warning in runChecks
    }
    const sTxt = u.sentence;
    const sFam = families(sTxt);
    const sToks = u.sToks;

    // 1. marker families that must survive (order is verified separately below)
    if (fam.has('NEG') && !sFam.has('NEG')) add('critical', 'removed-negation', c.text, 'A negation/exclusion in the request is missing from the matching enhanced instruction.');
    else if (!fam.has('NEG') && POLARITY_RE.test(u.text) && best.cov >= 0.75 && !negSrc.some((n) => cover(contentOf(n.text), u.toks) >= 0.5)) add('critical', 'introduced-negation', c.text, 'The matching enhanced instruction is negated but the request is not.');
    else if (fam.has('NEG') && negCount(c.text) !== negCount(u.text) && u.text !== u.sentence) add('uncertain', 'negation-change', c.text, 'The number of negations differs; check the polarity (double negation?).');
    for (const f of ['ONLY', 'LIMIT', 'COND', 'ALL'] as Family[]) {
      if (fam.has(f) && !sFam.has(f)) add('critical', 'weakened-constraint', c.text, `The ${({ ONLY: 'exclusivity ("only")', LIMIT: 'limit/bound', COND: 'condition', ALL: 'quantifier (all/every/each)' } as Record<string, string>)[f]} in the request is missing from the enhanced prompt.`);
    }
    if (fam.has('OWN') && !sFam.has('OWN')) {
      // dropping "my" before an ordinary object is harmless; replacing it with a generic/indefinite reference is not
      const own = toks.findIndex((t) => FAMILY_RE.OWN.test(t.w));
      const state = own >= 0 ? slotState(toks, own, (t) => hasWord(sToks, t.w), sToks, srcToks, true) : 'emptied';
      const generic = state === 'generic';
      add(generic || modelFlag ? 'critical' : 'uncertain', 'ownership-loss', c.text, generic || modelFlag ? 'Ownership ("my/our/own") was replaced by an unspecified or generic reference.' : 'Ownership ("my/our/own") was dropped; check that "whose" account/resource is still unambiguous.');
    }

    // 2. introduced hedges / weakened obligations
    const hedgeNew = WEAK_RE.test(sTxt) && !WEAK_RE.test(c.text);
    if (hedgeNew && restrictive) add('critical', 'introduced-assumption', c.text, 'A hedge ("if necessary", "where possible", "may"...) turns a constraint into an optional recommendation.');
    else if (hedgeNew && OBLIG_RE.test(c.text) && !OBLIG_RE.test(sTxt)) add('critical', 'weakened-constraint', c.text, 'A mandatory requirement became a recommendation.');

    // 3. changed operation: the lead verb of an imperative clause must be kept
    const body = c.text.replace(FILLER_LEAD, '');
    const lead = tokens(body)[0];
    // operation changes are critical when the model flagged the operation, or the operation sits in a sequence/condition
    // ("once X, update Y", "if it fails, roll back"); a bare verb swap (Add -> Implement) cannot be verified lexically.
    const strictOps = modelFlag || sFamOrderCond(c.sentence);
    if (lead && lead.w.length >= 3 && !STOP.has(lead.w) && !FAMILY_WORDS.has(lead.w) && !FAMILY_RE.COND.test(lead.w) && !hasWord(sToks, lead.w)) {
      add(strictOps ? 'critical' : 'uncertain', 'changed-operation', c.text, `The requested operation "${lead.raw}" is not present; it may have been replaced by a different operation.`);
    }

    // 4. lost qualifiers: dropped or genericized = critical; replaced by a different specific word = uncertain (not verifiable lexically)
    const lostHard: string[] = [];
    const lostSoft: string[] = [];
    const keptTok = (t: Tok) => hasWord(sToks, t.w);
    // a retained qualifier must still be in the same sentence as what it qualified ("my personal creds" -> "creds. Personal projects only.")
    const detached = (idx: number) => {
      const near = [idx - 1, idx + 1].filter((k) => k >= 0 && k < toks.length && isContent(toks[k]!, k === 0) && keptTok(toks[k]!) && toks[k]!.w !== lead?.w);
      if (!near.length) return false;
      const at = (w: string) => sToks.filter((x) => same(x.w, w));
      return !near.some((k) => at(toks[idx]!.w).some((a) => at(toks[k]!.w).some((b) => a.s === b.s)));
    };
    toks.forEach((t, idx) => {
      if (!isContent(t, idx === 0) || (lead && t.w === lead.w)) return;
      if (keptTok(t)) {
        if (detached(idx) && !lostHard.includes(t.raw)) lostHard.push(`${t.raw} (kept, but no longer attached to what it qualified)`);
        return;
      }
      if (toks.findIndex((x) => x.w === t.w) !== idx) return; // report a repeated word once
      const isLost = (k: number) => isContent(toks[k]!, k === 0) && !keptTok(toks[k]!);
      let nextKept = -1;
      for (let k = idx + 1; k < toks.length && k <= idx + 4; k++) {
        if (!isContent(toks[k]!, k === 0)) break; // adjacency: a stopword ends the modifier chain
        if (!isLost(k)) { nextKept = k; break; }
      }
      const prevKept = idx > 0 && isContent(toks[idx - 1]!, idx === 1) && !isLost(idx - 1) && /^[A-Z0-9]/.test(t.raw);
      const afterLead = idx > 0 && !!lead && toks[idx - 1]!.w === lead.w && !isLost(idx - 1); // direct object of the lead verb
      const hard = /\d/.test(t.w); // a number/amount must never change
      if (!hard) {
        if (restrictive) {
          if (isPredicate(t.w)) return;
          // modifier of a retained head, object of the lead verb, or a model-flagged span must be kept; a lost tail noun is only uncertain
          if (nextKept < 0 && !afterLead && !prevKept && !modelFlag) {
            lostSoft.push(t.raw);
            return;
          }
        } else if (nextKept < 0 && !prevKept) return;
      }
      if (hard) {
        lostHard.push(t.raw);
        return;
      }
      const slot = slotState(toks, idx, keptTok, sToks, srcToks);
      (slot === 'substituted' && !modelFlag ? lostSoft : lostHard).push(t.raw); // a span the model itself flagged must be kept verbatim
    });
    const qualMsg = (xs: string[]) => `Qualifier(s) of the request missing from the enhanced prompt: ${xs.join(', ')}. Dropping or generalizing a qualifier broadens the restricted entity or operation.`;
    if (lostHard.length) add('critical', 'qualifier-loss', c.text, qualMsg(lostHard));
    else if (lostSoft.length) add('uncertain', 'qualifier-loss', c.text, `Qualifier(s) replaced by different wording (cannot verify they are equivalent): ${lostSoft.join(', ')}.`);
  }

  // 5. ordering of dependent steps
  for (const s of new Set(src.map((c) => c.sentence))) {
    for (const [first, second] of orderPairs(s)) {
      const a = contentOf(first);
      const b = contentOf(second);
      const da = a.filter((t) => !hasWord(b, t.w));
      const db = b.filter((t) => !hasWord(a, t.w));
      if (!da.length || !db.length) continue;
      const hit = (side: Tok[], text: string) => side.filter((t) => hasWord(tokens(text), t.w)).length;
      let fwd = 0;
      let rev = 0;
      let parsed = false;
      for (const d of dstSentences) {
        for (const [rf, rs] of orderPairs(d.sentence)) {
          parsed = true;
          fwd += hit(da, rf) + hit(db, rs);
          rev += hit(db, rf) + hit(da, rs);
        }
      }
      if (!parsed) {
        const all = tokens(normalize(input.enhanced));
        const pos = (side: Tok[]) => Math.min(...side.map((t) => all.findIndex((x) => same(x.w, t.w))).filter((p) => p >= 0), Infinity);
        const [pa, pb] = [pos(da), pos(db)];
        if (pa !== Infinity && pb !== Infinity) {
          fwd = pa < pb ? 1 : 0;
          rev = pa < pb ? 0 : 1;
        }
      }
      if (rev > fwd) add('critical', 'order-violation', s, `The required order ("${first.slice(0, 50)}" before "${second.slice(0, 50)}") is reversed in the enhanced prompt.`);
    }
  }

  // 6. the request contradicts itself: preserve both, tell the user (never blocks)
  const neg = src.filter((c) => families(c.text).has('NEG'));
  for (const n of neg) {
    const nt = contentOf(n.text);
    if (nt.length < 1) continue;
    for (const p of src) {
      if (families(p.text).has('NEG') || p === n) continue;
      if (cover(nt, tokens(p.text)) >= 0.99 && contentOf(p.text).length <= nt.length + 2) add('uncertain', 'conflicting-requirements', n.text, `The request both asks for and forbids the same thing ("${p.text.slice(0, 80)}" vs "${n.text.slice(0, 80)}"); both were kept as written.`);
    }
  }
  return dedupe(findings);
}

function dedupe(fs: ConstraintFinding[]): ConstraintFinding[] {
  const seen = new Set<string>();
  return fs.filter((f) => {
    const k = `${f.kind}|${f.source}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export const criticalFindings = (fs: ConstraintFinding[]) => fs.filter((f) => f.severity === 'critical');
