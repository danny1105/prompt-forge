import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { knowledgeEntrySchema, type KnowledgeEntry } from '../../domain/knowledge/types.js';

/** Works from src/ (tests) and dist/ (build copies entries next to the compiled domain). */
export function defaultEntriesDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../domain/knowledge/entries');
}

export function loadKnowledgeEntries(dir: string = defaultEntriesDir()): KnowledgeEntry[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => knowledgeEntrySchema.parse(JSON.parse(readFileSync(path.join(dir, f), 'utf8'))));
}
