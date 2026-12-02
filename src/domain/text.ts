/** Strip ANSI escapes and control characters (keeps \n and \t). */
export function sanitizeTerminal(s: string): string {
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0d\x0e-\x1f\x7f-\x9f]/g, '');
}

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\b(?:sk|pk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /\b(api[_-]?key|secret|password|passwd|token)\b(\s*[:=]\s*)["']?[^\s"',;]{6,}["']?/gi,
];

export function redactSecrets(s: string): string {
  let out = s;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m, k?: string, sep?: string) =>
      typeof k === 'string' && typeof sep === 'string' ? `${k}${sep}[REDACTED]` : '[REDACTED]',
    );
  }
  return out;
}

/** First `max` chars, redacted and terminal-safe. */
export function safeDiagnostics(raw: string, max = 500): string {
  return sanitizeTerminal(redactSecrets(raw.slice(0, max)));
}

export function normalizeText(s: string): string {
  return s.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Light deterministic stemmer shared by every term-overlap check. Folds common English
 * inflections (plural, -ed, -ing, -ies/-ied, trailing e) so discover/discovers, rank/ranks,
 * explain/explains, identify/identifies, risk/risks, deserve/deserves and use/uses/using compare equal.
 * Not linguistically exact; it only has to map inflections of one word to the same key.
 */
export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length <= 2) return w;
  let stripped = false;
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('ied')) return w.slice(0, -3) + 'y';
  if (/(?:s|x|z|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) w = w.slice(0, -1);
  for (const suf of ['ing', 'ed']) {
    const base = w.slice(0, -suf.length);
    if (w.endsWith(suf) && base.length >= (suf === 'ing' ? 2 : 3) && /[aeiouy]/.test(base)) {
      w = base;
      stripped = true;
      break;
    }
  }
  if (stripped && w.length > 3 && /([^aeioulsz])\1$/.test(w)) w = w.slice(0, -1);
  if (w.length >= 3 && w.endsWith('e') && /[aeiouy]/.test(w.slice(0, -1))) w = w.slice(0, -1);
  return w;
}
