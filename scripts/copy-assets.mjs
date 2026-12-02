import { chmodSync, cpSync, mkdirSync } from 'node:fs';
mkdirSync('dist/domain/knowledge', { recursive: true });
cpSync('src/domain/knowledge/entries', 'dist/domain/knowledge/entries', { recursive: true });
chmodSync('dist/ui/cli/main.js', 0o755);
