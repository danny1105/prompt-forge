import { keyTerms } from './checks.js';
import { stem } from './text.js';

/**
 * Critical literals that must survive rendering: ticket ids, paths, backticked/command
 * text, flags, numbers with units/limits, and prohibition sentences. Deterministic, no model.
 * 'exact'/'loose' are hard literals (strict); 'sentence' is a negation/prohibition (stem overlap in ONE rendered
 * sentence that also carries a negation marker or synonym); 'phrase' is a soft natural-language requirement that
 * tolerates inflection ("rank them" ~ "ranks them"). 'sentence' and 'phrase' still require their hard TOKENS
 * (numbers, identifiers, paths, URLs, quoted spans...) to appear verbatim.
 */
export interface Literal {
  text: string;
  kind: 'exact' | 'loose' | 'sentence' | 'phrase';
  /** Set on results of missingLiterals when a hard token (number, identifier, path...) of a soft literal was missing. */
  hardMiss?: boolean;
}

export const PATH_RE = /(?<![\w/])(?:[\w@.-]+\/){2,}[\w@.-]+(?![\w/])|\b[\w-]+\.(?:ts|tsx|js|jsx|mjs|py|json|ya?ml|sql|md|toml|go|rs|java|sh|rb)\b/g;
const TICKET_RE = /\b[A-Z][A-Z0-9]{1,9}-\d+\b/g;
const BACKTICK_RE = /`([^`\n]{2,80})`/g;
const FLAG_RE = /(?<![\w-])--[a-z][\w-]+/g;
const CALL_RE = /\b[A-Za-z_]\w*(?:\.\w+)*\(\)/g;
const NUMBER_RE = /\b\d+(?:[.,]\d+)?\s?(?:ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|hours?|h|days?|KB|MB|GB|TB|%|req\/s|rps|retries|attempts|times|requests|items|users|nodes|per\s+\w+)\b/gi;
export const PROHIBITION_RE = /\b(?:do not|don['’]t|dont|never|must not|mustn['’]t|cannot|can['’]t|only|without|no new|no extra|but not|except|avoid)\b/i;

export function extractLiterals(text: string): Literal[] {
  const out = new Map<string, Literal>();
  const add = (t: string, kind: Literal['kind']) => {
    const s = t.trim().replace(/[.,;:]+$/, '');
    if (s.length >= 2 && !out.has(s)) out.set(s, { text: s, kind });
  };
  for (const m of text.matchAll(TICKET_RE)) add(m[0], 'exact');
  const urls = new RegExp(URL_RE.source, 'gi');
  for (const m of text.matchAll(urls)) add(m[0], 'exact');
  for (const m of text.replace(urls, ' ').matchAll(PATH_RE)) if (!/^https?:/i.test(m[0])) add(m[0], 'exact');
  for (const m of text.matchAll(BACKTICK_RE)) add(m[1]!, 'exact');
  for (const m of text.matchAll(FLAG_RE)) add(m[0], 'exact');
  for (const m of text.matchAll(CALL_RE)) add(m[0], 'exact');
  for (const m of text.matchAll(NUMBER_RE)) add(m[0], 'loose');
  for (const s of text.split(SENTENCE_SPLIT)) if (PROHIBITION_RE.test(s)) add(s, 'sentence');
  return [...out.values()];
}

const SENTENCE_SPLIT = /(?<=[.!?;])\s+|\n+/;
const compact = (s: string) => s.replace(/\s+/g, '');
const norm = (s: string) => s.toLowerCase().replace(/[`*_>]/g, '').replace(/\s+/g, ' ').replace(/[.,;:!?]+$/, '').trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const deHyphen = (s: string) => s.replace(/-/g, ' ');

/** Pronouns, wh-words and quantifiers ignored when comparing soft phrases (in addition to the shared stopwords). */
const PHRASE_STOP = new Set('them him her his hers its itself themselves they their there here which what why how when where who whom whose every'.split(' '));

// ---- negation / contrast markers (a literal carrying one must find a marker of the same family in the same rendered unit) ----
const NEG_WORDS = 'not|no|never|cannot|dont|nor|neither|without|except|excluding|excludes?|excluded|avoids?|avoided|avoiding|instead of|rather than|steer clear|refrain from|forbidden|prohibited|prohibits?|omit|omits|omitted|leave out';
const NEG_RE = new RegExp(`\\b(?:${NEG_WORDS})\\b|n['’]t\\b`, 'i');
const NEG_STRIP_RE = new RegExp(`\\b(?:${NEG_WORDS}|only|solely|exclusively|merely|just)\\b|\\b\\w+n['’]t\\b`, 'gi');
const ONLY_RE = /\b(?:only|solely|exclusively|merely)\b/i;
const ONLY_LITERAL_RE = /\bonly\b/i;

const phraseTerms = (soft: string) => keyTerms(deHyphen(soft).replace(NEG_STRIP_RE, ' ')).filter((t) => !PHRASE_STOP.has(t));

// ---- hard tokens ----
interface Analysis {
  /** Tokens that must appear verbatim (case-sensitive): digits, / . : _ # @ $, internal capitals, flags. */
  hard: string[];
  /** Short ALLCAPS acronyms (CEO, API, EU): matched case-insensitively, plural-tolerant. */
  acr: string[];
  /** Backticked / double-quoted spans. */
  quoted: string[];
  /** The remaining natural-language words. */
  soft: string;
}

const COMMON_2 = new Set('is it in on or of to do go no so up we he me my an as at be by if am ok oh hi'.split(' '));

function tokenClass(t: string): 'hard' | 'acr' | 'soft' {
  if (/^(?:[a-z]\.)+[a-z]?$/i.test(t)) return 'soft'; // e.g. i.e. U.S.
  if (/\d|[/._:#@$\\]|[a-z][A-Z]|^--[a-z]/.test(t)) return 'hard';
  // short ALLCAPS acronyms; shouted ordinary words (MUST, NEVER, ALWAYS, IMPORTANT, DO, IT) stay soft
  if (/^[A-Z]{2,4}s?$/.test(t) && !NEG_RE.test(t) && !ONLY_RE.test(t)) {
    const low = t.toLowerCase();
    if (low.length <= 2 ? !COMMON_2.has(low) : keyTerms(low).length > 0) return 'acr';
  }
  return 'soft';
}

function analyze(text: string): Analysis {
  const quoted: string[] = [];
  const rest = text.replace(/`([^`\n]+)`|"([^"\n]+)"|“([^”\n]+)”/g, (_m, a?: string, b?: string, c?: string) => {
    quoted.push((a ?? b ?? c)!);
    return ' ';
  });
  const out: Analysis = { hard: [], acr: [], quoted, soft: '' };
  const soft: string[] = [];
  const put = (t: string) => {
    const c = tokenClass(t);
    if (c === 'soft') soft.push(t);
    else out[c].push(t);
  };
  for (const raw of rest.split(/\s+/)) {
    const t = raw.replace(/^[(\[{<"'“‘]+|[)\]}>,.;:!?"'”’]+$/g, '').replace(/['’]s$/, '');
    if (!t) continue;
    // and/or, he/she, CI/CD: a side that is a function word/short acronym makes it prose, so judge each side; other slash tokens (origin/main, src/app) stay hard
    if (/^[A-Za-z]+(?:\/[A-Za-z]+)+$/.test(t) && t.split('/').some((p) => keyTerms(p.toLowerCase()).length === 0)) t.split('/').forEach(put);
    else put(t);
  }
  out.soft = soft.join(' ');
  return out;
}

/**
 * Whole-token match (whitespace-tolerant): not inside a longer word/number (10 != 100, 10.5, 10,000; v2.1 != v2.1.9;
 * MCROSS-11 != MCROSS-118; 5 attempts != 15 attempts). Case-sensitive unless `ci`.
 */
const hasToken = (rendered: string, tok: string, ci = false) => {
  const body = tok.split(/\s+/).filter(Boolean).map(escapeRe).join('\\s*');
  const pre = /^\w/.test(tok) ? '(?<!\\w)(?<!\\d[.,])' : '';
  const post = /\w$/.test(tok) ? '(?!\\w|[.,]\\d)' : '';
  return new RegExp(pre + body + post, ci ? 'i' : '').test(rendered);
};
const isSlashPair = (t: string) => /^[A-Za-z]+\/[A-Za-z]+$/.test(t);
/** Acronym match: case-insensitive, optional plural s in either direction. */
const hasAcronym = (rendered: string, tok: string) => {
  const base = tok.length > 2 && /s$/.test(tok) ? tok.slice(0, -1) : tok;
  // 2-letter acronyms are case-sensitive so US/EU/AI do not match the words "us"/"eu"/"ai" in prose
  return new RegExp(`(?<!\\w)${escapeRe(base)}(?:['’]?s)?(?!\\w)`, base.length <= 2 ? '' : 'i').test(rendered);
};

// ---- classification of whole literals ----
export const URL_RE = /\b(?:https?|ftp|ssh|s3):\/\/[^\s)>\]"'`]+|\bwww\.[\w-]+\.[a-z]{2,}[^\s)>\]"'`]*/i;
const VERSION_RE = /\bv?\d+\.\d+(?:\.\d+)*(?:[-+][\w.]+)?\b/;
const BARE_NUMBER_RE = /^\d+(?:[.,]\d+)?$/;
const COMMAND_RE = /^(?:npm|npx|pnpm|yarn|git|docker|kubectl|cargo|pip3?|terraform|pytest|vitest|jest)\s+\S/;
const QUOTE_PAIRS: Array<[string, string]> = [['"', '"'], ["'", "'"], ['`', '`'], ['“', '”'], ['‘', '’']];

const full = (re: RegExp, s: string) => new RegExp(`^(?:${re.source})$`, re.flags.replace('g', '')).test(s);

/** True when `s` (a span of `userText`) is entirely hard: path, id, URL, command/flag, call, version, number with unit, quoted text, or only hard tokens. */
export function isHardLiteral(s: string, userText = ''): boolean {
  if ([TICKET_RE, PATH_RE, FLAG_RE, CALL_RE, NUMBER_RE, URL_RE, VERSION_RE, BACKTICK_RE].some((re) => full(re, s))) return true;
  if (BARE_NUMBER_RE.test(s) || COMMAND_RE.test(s)) return true;
  if (QUOTE_PAIRS.some(([o, c]) => (s.startsWith(o) && s.endsWith(c) && s.length > 2) || userText.includes(o + s + c))) return true;
  const a = analyze(s);
  return a.hard.length + a.quoted.length > 0 && a.acr.length === 0 && a.soft === '';
}

const LIST_RE = /^\s*(?:[-*•]|\d+[.)])\s+/;
const LEAD_MAX_WORDS = 5;
/**
 * Rendered text as matching units: sentences (never split on ';'), list items alone, and list items joined to
 * their lead-in ("Do not:" + "- delete audit records") so a shared negation covers its list. A lead-in is the last
 * clause of a short line ending in ':' directly above the list; a blank line or any other line ends it.
 */
function renderedUnits(rendered: string): string[] {
  const units: string[] = [];
  let lead = '';
  for (const line of rendered.split('\n')) {
    const t = line.trim();
    if (!t) {
      lead = '';
      continue;
    }
    if (LIST_RE.test(line)) {
      const item = t.replace(LIST_RE, '');
      units.push(item);
      if (lead) units.push(`${lead} ${item}`);
    } else {
      units.push(...t.split(/(?<=[.!?])\s+/));
      const last = t.split(/(?<=[.!?;])\s+/).pop()!;
      lead = last.endsWith(':') && last.slice(0, -1).trim().split(/\s+/).length <= LEAD_MAX_WORDS ? last : '';
    }
  }
  return units;
}

/** Literals from `literals` that are not present in `rendered` (exact for ids/paths/commands). */
export function missingLiterals(literals: Literal[], rendered: string): Literal[] {
  const rc = compact(rendered);
  const rcl = rc.toLowerCase();
  const rn = norm(rendered);
  const rTerms = new Set(keyTerms(deHyphen(rendered)).map(stem));
  const units = renderedUnits(rendered).map((text) => ({ text, stems: new Set(keyTerms(deHyphen(text)).map(stem)) }));
  const out: Literal[] = [];
  for (const l of literals) {
    if (l.kind === 'exact') {
      if (!hasToken(rendered, l.text)) out.push(l);
      continue;
    }
    if (l.kind === 'loose') {
      if (!hasToken(rendered, l.text, true)) out.push(l);
      continue;
    }
    // hard tokens first: the whole-text shortcut below has no token boundaries ("at most 10" is inside "at most 100")
    const a = analyze(l.text);
    const lost = a.hard.filter((h) => !hasToken(rendered, h));
    if (lost.length || a.quoted.some((q) => !rc.includes(compact(q)))) {
      // a slash pair (pros/cons) whose two sides both survive as separate words is only a light miss
      const split = (h: string) => isSlashPair(h) && h.split('/').every((w) => hasToken(rendered, w, true));
      out.push(lost.every(split) && !a.quoted.some((q) => !rc.includes(compact(q))) ? l : { ...l, hardMiss: true });
      continue;
    }
    if (rn.includes(norm(l.text))) continue;
    const terms = phraseTerms(a.soft);
    const hasHard = a.hard.length + a.quoted.length + a.acr.length > 0;
    const hitIn = (stems: Set<string>) => terms.filter((t) => stems.has(stem(t))).length;
    const acrOk = a.acr.every((t) => hasAcronym(rendered, t));
    let ok: boolean;
    let hardMiss: boolean | undefined;
    if (l.kind === 'phrase') {
      // one missing term is tolerated only for long phrases (>=5 key terms); shorter ones need every term
      ok = acrOk && (terms.length ? terms.length - hitIn(rTerms) <= (terms.length >= 5 ? Math.floor(terms.length * 0.25) : 0) : hasHard);
    } else {
      const neg = NEG_RE.test(l.text);
      const only = ONLY_LITERAL_RE.test(l.text);
      const marked = (text: string) => (!neg || NEG_RE.test(text)) && (!only || ONLY_RE.test(text));
      const ratio = (stems: Set<string>) => (terms.length ? hitIn(stems) / terms.length : 1);
      ok = acrOk && (terms.length > 0 || hasHard) && units.some((u) => ratio(u.stems) >= 0.75 && marked(u.text));
      if (!ok) {
        // heavy only when the negation was really dropped (terms match, marker absent) or the sentence is mostly absent
        const best = Math.max(0, ...units.map((u) => ratio(u.stems)));
        hardMiss = best >= 0.75 || best < 0.34 ? true : undefined;
      }
    }
    if (!ok) out.push(hardMiss ? { ...l, hardMiss } : l);
  }
  return out;
}

/**
 * Model-supplied literals are trusted only when they literally occur in the user's text (case-insensitive;
 * the user's original-case span is returned). Fully hard spans stay strict ('exact'); spans with a
 * negation/contrast marker use the 'sentence' matcher; everything else is a soft 'phrase' that tolerates
 * inflection. Hard tokens inside soft literals (numbers, identifiers...) are still checked verbatim.
 */
export function trustedModelLiterals(modelLiterals: string[], userText: string): Literal[] {
  const lower = userText.toLowerCase();
  const out: Literal[] = [];
  for (const raw of modelLiterals) {
    const s = raw.trim();
    if (s.length < 2) continue;
    let text: string | undefined;
    if (userText.includes(s)) text = s;
    else if (lower.length === userText.length) {
      const i = lower.indexOf(s.toLowerCase());
      if (i >= 0) text = userText.slice(i, i + s.length);
    }
    if (text === undefined) continue;
    const kind: Literal['kind'] = isHardLiteral(text, userText) ? 'exact' : NEG_RE.test(text) || ONLY_LITERAL_RE.test(text) ? 'sentence' : 'phrase';
    out.push({ text, kind });
  }
  return out;
}

const STRICTNESS: Record<Literal['kind'], number> = { phrase: 0, sentence: 1, loose: 2, exact: 3 };

/** Drops duplicates by normalised text, keeping the first position and the stricter kind. */
export function dedupeLiterals(literals: Literal[]): Literal[] {
  const out = new Map<string, Literal>();
  for (const l of literals) {
    const k = norm(l.text);
    const prev = out.get(k);
    if (!prev) out.set(k, l);
    else if (STRICTNESS[l.kind] > STRICTNESS[prev.kind]) out.set(k, l);
  }
  return [...out.values()];
}
