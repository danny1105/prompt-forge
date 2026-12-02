/** Typed request intent: classified by the REQUESTED ACTION, not by technical keywords. */
export const INTENTS = [
  'IMPLEMENTATION',
  'CODE_REVIEW',
  'DEBUGGING',
  'ARCHITECTURE',
  'INFORMATION_RETRIEVAL',
  'EXPLANATION',
  'WRITING',
  'PLANNING',
  'GENERAL',
] as const;
export type Intent = (typeof INTENTS)[number];

/** Intents for which engineering knowledge may be injected and engineering sections rendered. */
export const ENGINEERING_INTENTS: ReadonlySet<Intent> = new Set<Intent>(['IMPLEMENTATION', 'DEBUGGING', 'ARCHITECTURE', 'CODE_REVIEW']);

const canon = (s: string) => s.trim().toUpperCase().replace(/[\s-]+/g, '_');

/** Legacy (pre-typed) `--intent` values, mapped to the typed enum. */
export const LEGACY_INTENT_MAP: Readonly<Record<string, Intent>> = {
  FEATURE: 'IMPLEMENTATION',
  BUG_FIX: 'DEBUGGING',
  BUG_INVESTIGATION: 'DEBUGGING',
  REFACTOR: 'IMPLEMENTATION',
  ARCHITECTURE: 'ARCHITECTURE',
  REVIEW: 'CODE_REVIEW',
  SECURITY: 'IMPLEMENTATION',
  PERFORMANCE: 'IMPLEMENTATION',
  TESTS: 'IMPLEMENTATION',
  DOCS: 'WRITING',
  RESEARCH: 'INFORMATION_RETRIEVAL',
  GENERAL: 'GENERAL',
};

/** Lenient: typed names (any case, `-`/space tolerated) or legacy values; otherwise null. */
export function normalizeIntent(raw: unknown): Intent | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const c = canon(raw);
  if ((INTENTS as readonly string[]).includes(c)) return c as Intent;
  return LEGACY_INTENT_MAP[c] ?? null;
}

/** Strict, for the `--intent` flag. */
export function parseIntentOverride(raw: string): Intent {
  const i = normalizeIntent(raw);
  if (!i) throw new Error(`Unknown intent "${raw}". Valid: ${INTENTS.join(', ')} (case-insensitive; legacy names such as feature, bug-fix, review are mapped).`);
  return i;
}

// Leading action verb (after politeness filler) -> intent. Conservative: first match wins.
const FILLER = /^(?:please\s+|can you\s+|could you\s+|i (?:want|need) (?:you )?to\s+|help me\s+(?:to\s+)?)+/i;
const LEADING: Array<[RegExp, Intent]> = [
  [/^(?:review|audit|critique)\b/, 'CODE_REVIEW'],
  [/^(?:investigate|debug|diagnose|troubleshoot|fix)\b/, 'DEBUGGING'],
  [/^(?:design|architect)\b/, 'ARCHITECTURE'],
  [/^(?:plan|outline a plan|roadmap)\b/, 'PLANNING'],
  [/^(?:explain|describe|teach|compare|what (?:is|are)\b|how (?:does|do)\b|difference between)/, 'EXPLANATION'],
  [/^(?:tell me about|find|locate|where\b|look up|list|show me|fetch|retrieve|get (?:me )?(?:the )?(?:status|details))/, 'INFORMATION_RETRIEVAL'],
  [/^(?:draft|compose)\b/, 'WRITING'],
  [/^write\b(?=.*\b(?:email|e-mail|letter|message|post|article|blog|announcement|reply|memo|summary|proposal)\b)/, 'WRITING'],
  [/^(?:add|implement|build|create|write|refactor|migrate|introduce|update|change|remove|rename|support)\b/, 'IMPLEMENTATION'],
];

// Legacy keyword scores, used only when no leading verb matches and the signal is strong (>= 2).
const KEYWORDS: Array<[Intent, Array<[string, number]>]> = [
  ['DEBUGGING', [['intermittent', 2], ['sometimes', 2], ['root cause', 2], ['flaky', 2], ['regression', 2], ['not working', 2], ['crash', 1], ['fail', 1], ['broken', 1]]],
  ['ARCHITECTURE', [['architecture', 2], ['system design', 2], ['trade-off', 1], ['tradeoff', 1]]],
  ['CODE_REVIEW', [['code review', 2], ['audit', 1]]],
  ['IMPLEMENTATION', [['implement', 1], ['new feature', 2]]],
];
const kwRe = (k: string) => new RegExp(`(?<![A-Za-z0-9_])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?:s|es|ed|ing)?(?![A-Za-z0-9_])`, 'i');

/**
 * Conservative, deterministic PRE-inference hint. NOT authoritative: it only limits knowledge
 * injection and is the fallback when the model's intent is missing/unsupported. null = not confident.
 */
export function hintIntent(text: string): Intent | null {
  const t = text.trim().replace(FILLER, '').toLowerCase();
  for (const [re, intent] of LEADING) if (re.test(t)) return intent;
  let best: { intent: Intent; score: number } | null = null;
  let tie = false;
  for (const [intent, kws] of KEYWORDS) {
    const score = kws.reduce((s, [k, w]) => s + (kwRe(k).test(text) ? w : 0), 0);
    if (score > 0 && (!best || score > best.score)) {
      best = { intent, score };
      tie = false;
    } else if (best && score === best.score) tie = true;
  }
  return best && best.score >= 2 && !tie ? best.intent : null;
}
