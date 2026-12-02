import type { KnowledgeEntry, KnowledgeMatch } from './types.js';

function termRegex(term: string): RegExp {
  const body = term.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![A-Za-z0-9_])${body}(?![A-Za-z0-9_])`, 'i');
}

/**
 * Deterministic: score = sum of distinct signal hits (multi-word/hyphenated signals weigh 2).
 * Any excludeSignal hit removes the entry. Ties break by id. No model call.
 */
export function matchKnowledge(text: string, entries: KnowledgeEntry[], topN = 3): KnowledgeMatch[] {
  const out: KnowledgeMatch[] = [];
  for (const entry of entries) {
    if (entry.excludeSignals.some((x) => termRegex(x).test(text))) continue;
    const matchedTerms: string[] = [];
    let score = 0;
    for (const s of entry.signals) {
      if (termRegex(s).test(text)) {
        matchedTerms.push(s);
        score += /[\s-]/.test(s.trim()) ? 2 : 1;
      }
    }
    if (score > 0) out.push({ entry, score, matchedTerms });
  }
  out.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  return out.slice(0, Math.max(0, topN));
}
