import type { ModelOutput } from './schema.js';
import { policyPresent, type PolicyRule } from './policy.js';
import type { Intent } from './intent.js';
import { sanitizeTerminal } from './text.js';

export interface RenderInput {
  originalRequest: string;
  output: ModelOutput;
  /** Validated intent (defaults to IMPLEMENTATION). Only selects request-driven safeguards. */
  intent?: Intent;
  /** CLI --require items: appended verbatim only when not already present. */
  requires: string[];
  /** Code-owned and already filtered to the intent. Never taken from the model. */
  policies: PolicyRule[];
  /** Code-owned verified facts. Empty in Phase 1a. */
  facts: string[];
  /** Original wording of critical literals/constraints missing from the enhanced prompt (appended as a short list). */
  restore?: string[];
  /** Safe fallback: append the original request (several literals were omitted). */
  includeOriginal?: boolean;
}

const one = (s: string) => sanitizeTerminal(s).replace(/\s*\n\s*/g, ' ').trim();
const loose = (s: string) => s.toLowerCase().replace(/[`*_>]/g, '').replace(/\s+/g, ' ').replace(/[.,;:!?]+/g, '');
const bullets = (items: string[]) => items.map((i) => `- ${i}`).join('\n');

const READ_ONLY_RE = /\bread[- ]only\b|\b(?:review|audit|analy[sz]e|inspect)\s+only\b|\bonly\s+(?:review|audit|analy[sz]e|inspect)\b|\b(?:do not|don't|never|without)\s+(?:modify|modifying|change|changing|edit|editing|write|writing|touch|touching|alter|altering)\b/i;
const NO_TESTS_RE = /\b(?:do not|don't|never|without|no)\s+(?:run|running|execut\w*|add|adding|writ\w*)?\s*(?:any\s+|the\s+)?tests?\b/i;
const INVESTIGATE_ONLY_RE = /\b(?:do not|don't|never|without)\s+(?:fix|fixing|change|changing|modify|modifying|edit|editing)\b|\bonly\s+(?:investigate|diagnose)\b|\b(?:investigat|diagnos)\w*\s+only\b|\bjust\s+(?:investigate|find|diagnose|identify)\b/i;

// Does the enhanced prompt already carry the protection? (key-phrase heuristics, not semantic validation)
const HAS_READ_ONLY = /read[- ]only|\b(?:do not|don't|never|without|must not)\s+(?:\w+\s+){0,2}(?:modify|modifying|change|changing|edit|editing|write|writing|alter)\b|\bno (?:file )?(?:modification|changes)\b/i;
const HAS_NO_TESTS = /\b(?:do not|don't|never|without|must not)\s+(?:\w+\s+){0,2}tests?\b|\bno tests\b/i;
const HAS_INVESTIGATE_ONLY = /\b(?:investigat|diagnos)\w*\s+only\b|\bonly\s+(?:investigate|diagnose)\b|\b(?:do not|don't|never|without|must not)\s+(?:\w+\s+){0,2}(?:fix|fixes|modify|apply|change)\b/i;

export const FALLBACK_TITLE = 'Original request';

/**
 * Minimal rendering: the model's `enhanced_prompt` is the output. Application-owned text is appended
 * ONLY when something is missing: request-driven protections (read-only / investigate-only / no-tests),
 * trusted policies not already represented, --require/--policy items, and omitted literals.
 */
export function renderPrompt(input: RenderInput): string {
  const intent: Intent = input.intent ?? 'IMPLEMENTATION';
  const body = sanitizeTerminal(input.output.enhanced_prompt).trim();
  const userAll = [input.originalRequest, ...input.requires].join('\n');
  const parts: string[] = [body];
  const S = (title: string, text: string) => text.trim() && parts.push(`## ${title}\n\n${text}`);
  const seen = () => parts.join('\n');

  const requires = input.requires.map((r) => sanitizeTerminal(r).trim()).filter(Boolean);
  const missingReq = requires.filter((r, i) => !loose(seen()).includes(loose(r)) && requires.findIndex((x) => loose(x) === loose(r)) === i);
  if (missingReq.length) S('Additional requirements', bullets(missingReq));

  const safeguards: string[] = [];
  const add = (text: string, present: boolean) => {
    if (!present && !loose(seen() + '\n' + safeguards.join('\n')).includes(loose(text))) safeguards.push(text);
  };
  if (intent === 'CODE_REVIEW' && READ_ONLY_RE.test(userAll)) add('Read-only: do not modify, create or delete any files; report findings only.', HAS_READ_ONLY.test(body));
  if (intent === 'DEBUGGING' && INVESTIGATE_ONLY_RE.test(userAll)) add('Investigation only: do not modify code or apply fixes.', HAS_INVESTIGATE_ONLY.test(body));
  if (NO_TESTS_RE.test(userAll)) add('Do not run tests.', HAS_NO_TESTS.test(body));
  for (const p of input.policies) add(p.text, policyPresent(seen() + '\n' + safeguards.join('\n'), p));
  if (safeguards.length) S('Safeguards', bullets(safeguards.map(one)));

  const facts = input.facts.map(one).filter(Boolean);
  if (facts.length) S('Verified project facts', bullets(facts));

  if (input.includeOriginal) {
    S(
      FALLBACK_TITLE,
      sanitizeTerminal(input.originalRequest)
        .trim()
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n'),
    );
  } else if (input.restore?.length) {
    S('Details from the request', bullets(input.restore.map(one)));
  }
  return parts.join('\n\n') + '\n';
}
