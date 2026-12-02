import type { Intent } from './intent.js';

export type PolicyScope = 'hard' | 'project' | 'global' | 'cli';

export interface PolicyRule {
  id: string;
  text: string;
  mandatory: boolean;
  scope: PolicyScope;
  /** Built-in rules only: intents this rule applies to (omitted = all). User policies always apply. */
  intents?: readonly Intent[];
  /** Built-in rules only: key phrases showing the rule is already represented in a prompt (avoids duplicate text). */
  present?: RegExp;
}

const ENG: readonly Intent[] = ['IMPLEMENTATION', 'DEBUGGING', 'ARCHITECTURE'];

/** Always injected where applicable; not overridable by config, CLI or model. */
export const HARD_POLICIES: readonly PolicyRule[] = [
  {
    id: 'hard-no-false-verification',
    text: 'Do not claim verification, tests or measurements that were not actually performed',
    mandatory: true,
    scope: 'hard',
    intents: ENG,
    present: /\b(?:do not|don't|never|avoid|without)\b[^.\n]{0,40}\b(?:claim\w*|stat\w*|report\w*|assert\w*|say\w*)\b[^.\n]{0,60}\b(?:tests?|verif\w*|measurements?|benchmarks?|results?)\b|\b(?:were|was|been|are)\s+not\s+(?:actually\s+)?(?:run|executed|performed)\b/i,
  },
  {
    id: 'hard-honest-reporting',
    text: 'Report incomplete or unverified work honestly',
    mandatory: true,
    scope: 'hard',
    intents: [...ENG, 'CODE_REVIEW', 'PLANNING'],
    present: /\bhonest(?:ly)?\b|\b(?:report|state|say|flag|mark)\b[^.\n]{0,40}\b(?:incomplete|unverified)\b/i,
  },
];

/** Additional built-in, intent-specific rules (application-owned; the model cannot alter them). */
export const INTENT_POLICIES: readonly PolicyRule[] = [
  {
    id: 'hard-ir-verified-vs-unavailable',
    text: 'Distinguish information you verified with the available tools from information that is unavailable; never guess or fabricate missing details',
    mandatory: true,
    scope: 'hard',
    intents: ['INFORMATION_RETRIEVAL'],
    present: /\bunavailable\b|\b(?:could|can)(?:\s+not|not|'t)\s+(?:be\s+)?(?:retriev|verif|find|found|determin)|\bnot\s+(?:be\s+)?(?:available|retriev|found|verif)/i,
  },
  {
    id: 'hard-review-evidence',
    text: 'Support every finding with evidence (location and reasoning) and respect any read-only constraint in the request',
    mandatory: true,
    scope: 'hard',
    intents: ['CODE_REVIEW'],
    present: /^(?=[\s\S]*\bevidence\b)(?=[\s\S]*(?:read[- ]only|\b(?:do not|don't|never|without)\s+(?:modify|modifying|change|changing|edit|editing|writ\w+)))/i,
  },
  {
    id: 'hard-no-unsupported-claims',
    text: 'Avoid unsupported factual claims; say so when you are unsure',
    mandatory: true,
    scope: 'hard',
    intents: ['EXPLANATION', 'WRITING', 'GENERAL', 'PLANNING'],
    present: /\bunsupported\b|\b(?:do not|don't|avoid|never)\s+(?:\w+\s+){0,3}(?:invent|fabricat|guess|speculat|assum)\w*|\bnot sure\b|\buncertain/i,
  },
];

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const loose = (s: string) => s.toLowerCase().replace(/[`*_>]/g, '').replace(/\s+/g, ' ').replace(/[.,;:!?]+/g, '');

/** True when `text` already contains the rule verbatim (loosely normalised) or its key-phrase marker. */
export function policyPresent(text: string, p: PolicyRule): boolean {
  return loose(text).includes(loose(p.text)) || Boolean(p.present?.test(text));
}

/** Precedence hard > project > global (cli sits after global). First occurrence wins on dedupe. */
export function mergePolicies(input: { global?: string[]; project?: string[]; cli?: string[] }): PolicyRule[] {
  const out: PolicyRule[] = [...HARD_POLICIES];
  const seen = new Set(out.map((p) => norm(p.text)));
  const add = (scope: PolicyScope, texts: string[] = []) => {
    texts.forEach((raw, i) => {
      const text = raw.trim();
      if (!text || seen.has(norm(text))) return;
      seen.add(norm(text));
      out.push({ id: `${scope}-${i + 1}`, text, mandatory: true, scope });
    });
  };
  add('project', input.project);
  add('global', input.global);
  add('cli', input.cli);
  return out;
}

/**
 * Policies to render/enforce for a validated intent: applicable built-ins first, then every
 * user policy verbatim. Non-applicable built-ins are neither rendered nor required.
 */
export function applicablePolicies(merged: PolicyRule[], intent: Intent): PolicyRule[] {
  const applies = (p: PolicyRule) => !p.intents || p.intents.includes(intent);
  return [...merged.filter((p) => p.scope === 'hard' && applies(p)), ...INTENT_POLICIES.filter(applies), ...merged.filter((p) => p.scope !== 'hard')];
}
