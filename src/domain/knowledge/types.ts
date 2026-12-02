import { z } from 'zod';

const list = z.array(z.string());

export const knowledgeEntrySchema = z.object({
  id: z.string().min(1),
  domain: z.string().min(1),
  version: z.string().min(1),
  signals: list,
  excludeSignals: list,
  considerations: list,
  failureScenarios: list,
  limitations: list,
  verificationSteps: list,
  examples: list.optional(),
});

export type KnowledgeEntry = z.infer<typeof knowledgeEntrySchema>;

export interface KnowledgeMatch {
  entry: KnowledgeEntry;
  score: number;
  matchedTerms: string[];
}
