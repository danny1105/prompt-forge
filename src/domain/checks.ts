import type { ModelOutput } from './schema.js';
import { policyPresent, type PolicyRule } from './policy.js';
import type { Intent } from './intent.js';
import { stem } from './text.js';
import { PATH_RE, dedupeLiterals, extractLiterals, missingLiterals, trustedModelLiterals } from './literals.js';

export interface Issue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface CheckInput {
  userText: string;
  requires: string[];
  output: ModelOutput;
  rendered: string;
  policies: PolicyRule[];
  /** Validated intent (enables the intent-specific deliverable-boundary check). */
  intent?: Intent;
  /** Informational length threshold (a warning, never a failure). */
  maxWords?: number;
  overlapThreshold?: number;
}

export const STOPWORDS = new Set(
  'a an the and or but if then else for to of in on at by with from as is are was were be been being it its this that these those we you they i our your their should must can could would will shall may might do does did not no so than too very also just into over under about across per via any all each some more most such only own same other have has had using use used make makes need needs want wants please ensure'.split(
    ' ',
  ),
);

export function keyTerms(s: string): string[] {
  const words = s.toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) ?? [];
  return [...new Set(words.filter((w) => !STOPWORDS.has(w)))];
}

function modelFields(o: ModelOutput): string[] {
  return [o.enhanced_prompt, ...o.critical_literals];
}

export function wordCount(s: string): number {
  return (s.match(/\S+/g) ?? []).length;
}

const FABRICATION: RegExp[] = [
  /\btests?\s+(?:have\s+)?(?:pass(?:ed|es)?|are\s+passing)\b/gi,
  /\bsuccessfully\s+(?:verified|tested|validated|deployed)\b/gi,
  /\bbenchmark(?:ed)?\s+at\b/gi,
  /\b(?:measured|observed)\s+(?:latency|throughput|p\d{2})[^.\n]{0,40}\d+\s*(?:ms|s|seconds|req\/s|rps)\b/gi,
  /\b\d+(?:\.\d+)?\s*ms\s+(?:latency|p\d{2})\b/gi,
  /\bin\s+production\b/gi,
  /\bverified\s+(?:to\s+work|working)\b/gi,
];

/** Deterministic literals from the request plus model literals that literally occur in it (supplement, never replace). */
export function collectLiterals(userText: string, requires: string[], output: ModelOutput) {
  return dedupeLiterals([...extractLiterals([userText, ...requires].join('\n')), ...trustedModelLiterals(output.critical_literals, userText)]);
}

// ---- Task-execution boundary: is enhanced_prompt the DELIVERABLE instead of instructions? (narrow, obvious cases only) ----
const INSTRUCTION_RE = /(?:^|[.!?:]\s+|\n)\s*(?:[-*\d.)]+\s*)?(?:write|draft|compose|generate|produce|create|ensure|avoid|include|keep|use|do not|don't|make sure|retrieve|fetch|look up|find|check|query|search|get|report|summari[sz]e|identify|determine|list|provide|state|implement|add|build|review|investigate|explain|describe|design|plan|analy[sz]e|verify|confirm|focus|start|begin|consider|you are|your task|act as|answer|respond|mention|express|maintain|tell|help)\b|\b(?:should|must)\b/i;
const SALUTATION_RE = /^\s*(?:subject:[^\n]*\n+\s*)?(?:dear|hi|hello|hey)\b[^\n]{0,60}(?:,|\n)/i;
const SIGNOFF_RE = /(?:best regards|kind regards|warm regards|regards|sincerely|yours (?:truly|sincerely|faithfully)|best wishes|cheers|thanks(?: and regards)?|thank you),?\s*\n+\s*[^\n]{1,60}\s*$/i;
const CODE_LINE_RE = /^\s*(?:import\s|export\s|const\s|let\s|var\s|function\s|class\s|def\s|public\s|private\s|async\s|await\s|return\b|if\s*\(|for\s*\(|while\s*\(|@\w+|#include|package\s|[{}]\s*$|.*[;{}]\s*$|\s*\/\/|\s*#\s)/;
const FABRICATED_STATUS_RES = [
  /\b[A-Z][A-Z0-9]{1,9}-\d+\b[^.\n]{0,40}\b(?:is|are|was|has been)\s+(?:currently\s+)?(?:in progress|in review|blocked|done|closed|complete[d]?|resolved|on track|at risk)\b/,
  /\b\d+\s*(?:of|\/)\s*\d+\s+(?:child\s+|sub-?\s*|linked\s+)?(?:issues|tasks|tickets|stories|items)\b[^.\n]{0,30}\b(?:done|complete[d]?|closed|resolved)\b/i,
];

/**
 * Returns a reason when `prompt` is obviously the deliverable (letter, implementation, fabricated status)
 * rather than instructions for another assistant; otherwise null. Heuristic and intentionally narrow:
 * prompts with examples, quoted text or code snippets that also contain instructions pass.
 */
export function detectDeliverable(prompt: string, intent: Intent | undefined, userAll: string): string | null {
  const text = prompt.trim();
  if (!text) return null;
  const instructed = INSTRUCTION_RE.test(text);
  if (SALUTATION_RE.test(text) && SIGNOFF_RE.test(text) && !instructed) return 'the output is a finished letter/email (salutation and sign-off, no instructions)';
  if (intent === 'INFORMATION_RETRIEVAL' && !instructed && FABRICATED_STATUS_RES.some((re) => re.test(text))) return 'the output asserts a retrieved status as fact without any retrieval instruction';
  if (!WANTS_CODE_RE.test(userAll)) {
    let inFence = false;
    let code = 0;
    let lines = 0;
    const prose: string[] = [];
    for (const l of text.split('\n')) {
      if (/^\s*```/.test(l)) {
        inFence = !inFence;
        continue;
      }
      if (!l.trim()) continue;
      lines++;
      if (inFence || CODE_LINE_RE.test(l)) code++;
      else prose.push(l);
    }
    if (code >= 8 && code / lines >= 0.7 && !INSTRUCTION_RE.test(prose.join('\n'))) return 'the output is mostly code with no instructions (an implementation, not a prompt)';
  }
  return null;
}

const BACKTICK_IDENT_RE = /`([A-Za-z_]\w{2,}(?:\.[A-Za-z_]\w{2,})+)`/g;
const WANTS_CODE_RE = /\b(code\s+snippets?|snippets?|sample\s+code|example\s+code|write\s+(?:the\s+)?code|pseudo-?code|show\s+(?:me\s+)?(?:the\s+)?code)\b/i;
const NUMERIC_RE = /\b(?:must|exactly|shall|at\s+least|at\s+most|always)\b[^.\n]{0,40}?\b(\d+(?:\.\d+)?)\b/gi;

export function runChecks(input: CheckInput): Issue[] {
  const issues: Issue[] = [];
  const { userText, requires, output, rendered, policies } = input;
  const threshold = input.overlapThreshold ?? 0.6;
  const maxWords = input.maxWords ?? 1800;
  const userAll = [userText, ...requires].join('\n');
  const userLower = userAll.toLowerCase();
  const fields = modelFields(output);

  // (a) requirement preservation (informational: a semantic rewrite may legitimately rephrase; literals are enforced in (a2))
  const hayTerms = new Set(keyTerms(output.enhanced_prompt).map(stem));
  const units = [...userText.split(/(?<=[.!?;])\s+|\n+/), ...requires].map((s) => s.trim()).filter(Boolean);
  for (const unit of units) {
    const terms = keyTerms(unit);
    if (terms.length < 3) continue;
    const hit = terms.filter((t) => hayTerms.has(stem(t))).length;
    if (hit / terms.length < threshold) {
      issues.push({
        severity: 'warning',
        code: 'possible-dropped-requirement',
        message: `Possible dropped requirement (${hit}/${terms.length} key terms in the enhanced prompt): "${unit.slice(0, 120)}". Heuristic check only, not semantic validation.`,
      });
    }
  }

  // (a2) critical literals (ids, paths, commands, numeric limits, prohibitions) must survive rendering exactly
  const lits = collectLiterals(userText, requires, output);
  for (const l of missingLiterals(lits, rendered)) {
    issues.push({ severity: 'warning', code: 'missing-critical-literal', message: `Critical text from the request is missing from the prompt: "${l.text.slice(0, 120)}". Its original wording is appended.` });
  }

  // (b) mandatory policy presence (only the policies applicable to the intent are passed in)
  for (const p of policies) {
    if (p.mandatory && !policyPresent(rendered, p)) {
      issues.push({ severity: 'error', code: 'missing-mandatory-policy', message: `Mandatory policy missing from rendered output: "${p.text}"` });
    }
  }

  // (c) fabricated verification claims
  for (const f of fields) {
    for (const re of FABRICATION) {
      for (const m of f.matchAll(new RegExp(re.source, re.flags))) {
        if (userLower.includes(m[0].toLowerCase())) continue;
        issues.push({ severity: 'error', code: 'fabricated-verification-claim', message: `Model output contains a verification/measurement claim not present in the input: "${m[0]}"` });
      }
    }
  }

  // (d) invented repo facts
  const seenTokens = new Set<string>();
  const addInvented = (tok: string) => {
    const k = tok.toLowerCase();
    if (seenTokens.has(k) || userLower.includes(k)) return;
    seenTokens.add(k);
    issues.push({ severity: 'warning', code: 'invented-repo-fact', message: `Model mentions "${tok}" which is not in the user input; treat as unverified.` });
  };
  for (const f of fields) {
    for (const m of f.matchAll(PATH_RE)) if (!/^https?:/i.test(m[0]) && !/^\d+\/\d+$/.test(m[0])) addInvented(m[0]);
    for (const m of f.matchAll(BACKTICK_IDENT_RE)) if (m[1]) addInvented(m[1]);
  }

  // (e) code / implementation detection
  if (!WANTS_CODE_RE.test(userAll) && fields.some((f) => f.includes('```'))) {
    issues.push({ severity: 'warning', code: 'unrequested-code', message: 'Model output contains a code fence but the user did not ask for code.' });
  }

  // (f) length
  const words = wordCount(fields.join(' '));
  if (words > maxWords) {
    issues.push({ severity: 'warning', code: 'excessive-length', message: `Informational: model output is ${words} words (reference ${maxWords}); never truncated.` });
  }

  // (g) invented mandatory numbers
  const userNums = new Set(userAll.match(/\d+(?:\.\d+)?/g) ?? []);
  for (const f of fields) {
    for (const m of f.matchAll(NUMERIC_RE)) {
      const n = m[1];
      if (n && !userNums.has(n)) {
        issues.push({ severity: 'warning', code: 'invented-mandatory-number', message: `Model states a mandatory value "${m[0].trim()}" that is not in the user input.` });
      }
    }
  }
  // (h) contradiction: acknowledges exactly-once cannot be guaranteed AND demands it unconditionally
  const EO = /exactly[- ]once/i;
  const NEG = /\b(?:cannot|can't|can not|not|no|never|impossible|unable|without|rather than|instead of|at-least-once|best[- ]effort)\b/i;
  const eoItems = output.enhanced_prompt.split(/(?<=[.!?;])\s+|\n+/).filter((f) => EO.test(f));
  const acknowledges = eoItems.some((f) => NEG.test(f));
  const demands = eoItems.some((f) => !NEG.test(f) && /\b(?:guarantee|ensure|must|require|always|exactly[- ]once delivery)\b/i.test(f));
  if (acknowledges && demands) {
    issues.push({ severity: 'warning', code: 'exactly-once-contradiction', message: 'Output both acknowledges that exactly-once delivery cannot be guaranteed and demands an unconditional exactly-once guarantee.' });
  }
  // (i) task-execution boundary: the prompt is the deliverable, not instructions (error; the service fails safely)
  const reason = detectDeliverable(output.enhanced_prompt, input.intent, userAll);
  if (reason) issues.push({ severity: 'error', code: 'deliverable-instead-of-instructions', message: `The model appears to have performed the task instead of writing instructions: ${reason}.` });
  return issues;
}
