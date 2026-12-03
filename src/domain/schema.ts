import { z } from 'zod';
import { INTENTS } from './intent.js';

/** Upper bound for model-supplied critical literals (enforced via the JSON schema; extras are sliced, never fatal). */
export const MAX_MODEL_LITERALS = 12;
export const MAX_MODEL_CONSTRAINTS = 8;

/**
 * Model-owned output ONLY: {intent, enhanced_prompt, critical_literals}. Policies, facts, --require
 * and --policy are owned by trusted code. Unknown keys a model emits are stripped and never read.
 *
 * `intent` is kept as a raw optional string here: it is validated/normalised by the service
 * (a missing or unsupported value must not fail the whole response).
 */
export const modelOutputSchema = z.object({
  intent: z.string().optional(),
  enhanced_prompt: z.string().refine((s) => s.trim().length > 0, 'enhanced_prompt must not be empty'),
  critical_literals: z.array(z.string()).default([]),
  /** Spans copied from the request that restrict who/what/where/when/how. Optional; trusted only when they occur in the request. */
  constraints: z.array(z.string()).default([]),
});

/** `constraints` is optional on the type so callers/fixtures written before it existed keep compiling. */
export type ModelOutput = Omit<z.infer<typeof modelOutputSchema>, 'constraints'> & { constraints?: string[] };

/** JSON schema passed as Ollama `format`: intent is constrained to the enum; literals are bounded. */
export const modelOutputJsonSchema: object = {
  type: 'object',
  properties: {
    intent: { type: 'string', enum: [...INTENTS] },
    enhanced_prompt: { type: 'string', minLength: 1 },
    critical_literals: { type: 'array', items: { type: 'string' }, maxItems: MAX_MODEL_LITERALS },
    constraints: { type: 'array', items: { type: 'string' }, maxItems: MAX_MODEL_CONSTRAINTS },
  },
  required: ['intent', 'enhanced_prompt', 'critical_literals'],
};

/** Output contract + compact semantic-enrichment guidance (appended to SYSTEM_RULES). */
export const SCHEMA_INSTRUCTIONS = [
  'Return ONE JSON object and nothing else: {"intent": ..., "enhanced_prompt": ..., "critical_literals": [...], "constraints": [...]}.',
  '- intent: one of ' + INTENTS.join(', ') + ' (the ACTION requested, not the technology; for mixed requests pick the primary action and keep every secondary requirement).',
  '  IMPLEMENTATION build/change; CODE_REVIEW assess existing code; DEBUGGING find a problem\'s cause; ARCHITECTURE design a system; INFORMATION_RETRIEVAL look up facts/status; EXPLANATION teach a concept; WRITING produce text; PLANNING plan steps; GENERAL none fit.',
  '- enhanced_prompt: the natural-language instructions for the other assistant (Markdown only if the task is complex).',
  '- critical_literals: string[] (max ' + MAX_MODEL_LITERALS + ') of identifiers, paths, URLs, commands, versions, quoted strings and numbers copied EXACTLY; never ordinary verb phrases or requirements.',
  '- constraints: string[] (max ' + MAX_MODEL_CONSTRAINTS + ') of spans copied EXACTLY from the request that restrict who/what/where/when/how (ownership, negation, "only", limit, condition, order, exact operation).',
  'Read the whole request before choosing the primary action; honor implicit contrasts ("X but not Y", "instead of", "rather than"). If wording is ambiguous or contradictory, keep both readings and state the ambiguity or assumption; never silently pick one or override a requirement.',
  'Enrichment is illustrative, never mandatory; add only what fits the task. Retrieval: sources, progress, blockers, dependencies, recent updates, evidence. Implementation: constraints, failure scenarios, concurrency, verification. Review: scope, evidence, severity, affected components, recommendations. Writing: tone, audience, structure, placeholders. Debugging: symptoms, diagnostic scope, root cause, verification. Architecture: responsibilities, trade-offs, failure scenarios.',
  'Do not introduce numeric limits, technologies, algorithms, architectural decisions or permissions the request did not give. Do not tell the assistant to contact people, send messages, modify files or take other external actions unless the request authorizes it. Mark your own suggestions as suggestions, not requirements. Do not assume specific services; say "available tools".',
].join('\n');
