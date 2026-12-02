import { describe, expect, it } from 'vitest';
import { collectLiterals } from '../src/domain/checks.js';
import { extractLiterals, isHardLiteral, missingLiterals, trustedModelLiterals, type Literal } from '../src/domain/literals.js';
import { stem } from '../src/domain/text.js';

// All tests here are deterministic unit tests (mocked: no model is called).
const phrase = (text: string): Literal => ({ text, kind: 'phrase' });
const miss = (userText: string, modelLits: string[], rendered: string) => missingLiterals(trustedModelLiterals(modelLits, userText), rendered).map((l) => l.text);

describe('shared stemmer (mocked/unit)', () => {
  const same: Array<[string, string]> = [
    ['discover', 'discovers'], ['rank', 'ranks'], ['explain', 'explains'], ['identify', 'identifies'], ['risk', 'risks'],
    ['deserve', 'deserves'], ['use', 'uses'], ['use', 'using'], ['retry', 'retries'], ['retry', 'retried'], ['retry', 'retrying'],
    ['company', 'companies'], ['delete', 'deleted'], ['delete', 'deleting'], ['stop', 'stopped'], ['cache', 'caches'], ['process', 'processes'],
    ['interest', 'interesting'], ['associate', 'associated'], ['need', 'needed'], ['add', 'added'], ['install', 'installed'],
  ];
  for (const [a, b] of same) it(`${a} ~ ${b}`, () => expect(stem(a)).toBe(stem(b)));
  it('keeps unrelated words distinct and leaves short/odd words alone', () => {
    expect(stem('rank')).not.toBe(stem('risk'));
    expect(stem('status')).toBe('status');
    expect(stem('class')).toBe('class');
    expect(stem('string')).toBe('string');
    expect(stem('API')).toBe('api');
  });
});

describe('soft phrases tolerate inflection (mocked/unit)', () => {
  const user = 'Discover interesting companies, rank them, explain why they deserve attention and identify associated risks.';
  const lits = ['discover interesting companies', 'rank them', 'explain why they deserve attention', 'identify associated risks'];
  it('the four reported examples pass when rendered inflected', () => {
    const rendered = 'Discovers interesting companies, ranks them, explains why they deserve attention and identifies associated risks.';
    expect(miss(user, lits, rendered)).toEqual([]);
  });
  it('trust is case-insensitive and returns the user original-case span', () => {
    const t = trustedModelLiterals(['DISCOVER INTERESTING COMPANIES'], user);
    expect(t).toEqual([{ text: 'Discover interesting companies', kind: 'phrase' }]);
  });
  it('untrusted (absent) model literals are dropped', () => {
    expect(trustedModelLiterals(['something never said'], user)).toEqual([]);
  });
  it('unrelated general phrases pass when inflected', () => {
    const u = 'Summarize the weekly reports and flag stale tickets, then notify owners.';
    expect(miss(u, ['summarize the weekly reports', 'flag stale tickets', 'notify owners'], 'Summarizes the weekly report; flags stale ticket entries and notifies owner.')).toEqual([]);
    const u2 = 'Group customers by region and compare their purchases.';
    expect(miss(u2, ['group customers by region', 'compare their purchases'], 'Grouping customer data by regions, comparing purchase history.')).toEqual([]);
  });
  it('a genuinely omitted phrase is still reported', () => {
    expect(miss(user, lits, 'Discovers interesting companies and ranks them.')).toEqual(['explain why they deserve attention', 'identify associated risks']);
  });
  it('one-term phrase needs its term; pronouns are ignored', () => {
    expect(missingLiterals([phrase('rank them')], 'Ranks the results.')).toEqual([]);
    expect(missingLiterals([phrase('rank them')], 'Sorts the results.')).toHaveLength(1);
  });
  it('phrases are not forced to be hard: prohibition-trigger is not required', () => {
    expect(missingLiterals([phrase('avoid duplicate entries')], 'Avoids duplicated entry creation.')).toEqual([]);
  });
});

describe('hard literals stay strict (mocked/unit)', () => {
  const user = 'Fix MCROSS-118 in src/app/mailer.ts; see https://example.com/docs/v2 and upgrade to v1.4.2 by running `npm run build --force` within 30 seconds.';
  const hard = ['MCROSS-118', 'src/app/mailer.ts', 'https://example.com/docs/v2', 'v1.4.2', 'npm run build --force', '30 seconds'];
  it('are classified exact', () => {
    for (const h of hard) expect(trustedModelLiterals([h], user)[0]?.kind, h).toBe('exact');
    expect(trustedModelLiterals(['getUserById'], 'call getUserById now')[0]?.kind).toBe('exact');
    expect(trustedModelLiterals(['max_retries'], 'set max_retries to 3')[0]?.kind).toBe('exact');
    expect(trustedModelLiterals(['hello world'], 'print "hello world" first')[0]?.kind).toBe('exact');
  });
  it('fail on any change (even inflection / case)', () => {
    expect(miss(user, ['MCROSS-118'], 'Fix mcross-118')).toEqual(['MCROSS-118']);
    expect(miss(user, ['src/app/mailer.ts'], 'Fix src/app/mailers.ts')).toEqual(['src/app/mailer.ts']);
    expect(miss(user, ['https://example.com/docs/v2'], 'see https://example.com/docs/v3')).toEqual(['https://example.com/docs/v2']);
    expect(miss(user, ['v1.4.2'], 'upgrade to v1.4.3')).toEqual(['v1.4.2']);
    expect(miss(user, ['npm run build --force'], 'run npm run build')).toEqual(['npm run build --force']);
  });
  it('pass when preserved', () => {
    expect(miss(user, hard, hard.join(' '))).toEqual([]);
  });
  it('omission of a hard literal is detected alongside a passing phrase', () => {
    const u = 'Rank companies in src/app/rank.ts';
    expect(miss(u, ['Rank companies', 'src/app/rank.ts'], 'Ranks companies.')).toEqual(['src/app/rank.ts']);
  });
  it('isHardLiteral rejects ordinary phrases', () => {
    for (const p of ['discover interesting companies', 'rank them', 'Mailer class', 'identify associated risks']) expect(isHardLiteral(p, p)).toBe(false);
  });
  it('prohibition model literals use the sentence matcher (trigger word required)', () => {
    const u = 'Never delete audit records.';
    const t = trustedModelLiterals(['Never delete audit records'], u);
    expect(t[0]?.kind).toBe('sentence');
    expect(missingLiterals(t, 'Delete audit records freely.')).toHaveLength(1);
    expect(missingLiterals(t, 'Never deletes the audit record.')).toEqual([]);
  });
});

describe('deterministic extraction is unchanged (mocked/unit)', () => {
  it('collectLiterals keeps request-derived literals and adds trusted model phrases', () => {
    const out = { intent: 'GENERAL', enhanced_prompt: 'x', critical_literals: ['rank them'] };
    const all = collectLiterals('Rank them in src/a/b.ts', [], out);
    expect(all.map((l) => `${l.kind}:${l.text}`)).toEqual(expect.arrayContaining(['exact:src/a/b.ts', 'phrase:Rank them']));
    expect(extractLiterals('Do not touch billing.').map((l) => l.kind)).toEqual(['sentence']);
  });
});

describe('numbers inside phrases are hard tokens (mocked/unit, B1)', () => {
  const cases: Array<[string, string, string]> = [
    ['top 10 companies', 'Show the top 5 companies.', 'Show the top 10 companies.'],
    ['at most 100 rows per page', 'Return at most 50 rows per page.', 'Returns at most 100 rows per page.'],
    ['limit to 3 concurrent jobs', 'Limit to 8 concurrent jobs.', 'Limiting to 3 concurrent jobs.'],
    ['Node 22', 'Use Node 18.', 'Use Node 22.'],
  ];
  for (const [lit, bad, good] of cases) {
    it(`"${lit}": a changed number is caught, the same number passes`, () => {
      const u = `Please: ${lit}.`;
      expect(miss(u, [lit], bad)).toEqual([lit]);
      expect(miss(u, [lit], good)).toEqual([]);
    });
  }
  it('100 is not satisfied by 1000 or 100.5; a missing number counts as a hard miss', () => {
    const r = missingLiterals(trustedModelLiterals(['at most 100 rows'], 'at most 100 rows'), 'at most 1000 rows');
    expect(r).toHaveLength(1);
    expect(r[0]!.hardMiss).toBe(true);
  });
});

describe('words are classified one by one (mocked/unit, B2)', () => {
  const user = 'Find startups on GitHub, rank them on YouTube, explain TypeScript risks.';
  const lits = ['Find startups on GitHub', 'rank them on YouTube', 'explain TypeScript risks'];
  it('an identifier-like word does not make the whole phrase strict', () => {
    for (const l of lits) expect(trustedModelLiterals([l], user)[0]?.kind).toBe('phrase');
    expect(miss(user, lits, 'Finds startups on GitHub, ranks them on YouTube, explains TypeScript risk.')).toEqual([]);
  });
  it('the identifier itself must still appear exactly, and the soft words leniently', () => {
    expect(miss(user, lits, 'Finds startups on Github, ranks them on YouTube, explains TypeScript risks.')).toEqual(['Find startups on GitHub']);
    expect(miss(user, lits, 'Finds startups on GitHub, ranks them on YouTube, explains TypeScript.')).toEqual(['explain TypeScript risks']);
  });
  it('literals made only of hard tokens stay exact', () => {
    expect(trustedModelLiterals(['getUserById'], 'call getUserById now')[0]?.kind).toBe('exact');
    expect(trustedModelLiterals(['DATABASE_URL'], 'set DATABASE_URL first')[0]?.kind).toBe('exact');
    expect(trustedModelLiterals(['src/app/main'], 'diff against src/app/main')[0]?.kind).toBe('exact');
    expect(trustedModelLiterals(['npm test'], 'run npm test first')[0]?.kind).toBe('exact');
  });
  it('quoted spans inside a phrase must survive verbatim', () => {
    const u = 'Rename the column to "user_id" everywhere.';
    expect(miss(u, ['Rename the column to "user_id"'], 'Renames the column to user-id everywhere.')).toHaveLength(1);
    expect(miss(u, ['Rename the column to "user_id"'], 'Renames the column to "user_id".')).toEqual([]);
  });
  it('shouted ordinary words are not hard tokens (rendered text differs, so the whole-text shortcut cannot mask it)', () => {
    expect(miss('You MUST rank them.', ['You MUST rank them'], 'Please rank the results.')).toEqual([]);
    expect(miss('ALWAYS cite sources.', ['ALWAYS cite sources'], 'Always cites sources.')).toEqual([]);
    expect(miss('IMPORTANT: cite sources.', ['IMPORTANT: cite sources'], 'Important: cite the sources.')).toEqual([]);
  });
});

describe('literals ending in a number (mocked/unit, N1)', () => {
  const cases: Array<[string, string, string]> = [
    ['at most 10', 'Return at most 100 rows.', 'Return at most 10 rows.'],
    ['limit to 3', 'Limit to 30 workers.', 'Limit to 3 workers.'],
    ['show the top 1', 'Show the top 10.', 'Show the top 1.'],
    ['pin to v2.1', 'Pin to v2.1.9.', 'Pin to v2.1.'],
    ['allow 5', 'Allow 5.5 per user.', 'Allow 5, no more.'],
    ['cap at 10', 'Cap at 10,000 items.', 'Cap at 10 items.'],
  ];
  for (const [lit, bad, good] of cases) {
    it(`"${lit}" does not match a longer number`, () => {
      const t = trustedModelLiterals([lit], lit);
      expect(missingLiterals(t, bad)).toHaveLength(1);
      expect(missingLiterals(t, good)).toEqual([]);
    });
  }
});

describe('ordinary prose is not a hard miss (mocked/unit, N2)', () => {
  const pass: Array<[string, string]> = [
    ['identify each CEO', 'Identify the CEOs.'],
    ['document the public APIs', 'Document each public API.'],
    ['document each public API', 'Document the public APIs.'],
    ['ALWAYS cite sources', 'Always cites sources.'],
    ['IMPORTANT: summarize findings', 'Important: summarize the findings.'],
    ['rank companies, e.g. by revenue', 'Rank companies by revenue.'],
    ['rank and/or filter results', 'Rank or filter the results.'],
    ['list US customers', 'List the US customers.'],
    ['list the pros/cons', 'List the pros/cons.'],
  ];
  for (const [lit, rendered] of pass) it(`"${lit}" ~ "${rendered}"`, () => expect(miss(lit, [lit], rendered)).toEqual([]));
  it('2-letter acronyms are case-sensitive: US is not the pronoun "us"', () => {
    expect(miss('list US customers', ['list US customers'], 'List customers in the us.')).toHaveLength(1);
  });
  it('acronym misses are reported but never count as heavy hard misses; digit/path/identifier misses do', () => {
    const t = trustedModelLiterals(['identify each CEO'], 'identify each CEO');
    const r = missingLiterals(t, 'Identify the founders.');
    expect(r).toHaveLength(1);
    expect(r[0]!.hardMiss).toBeUndefined();
    expect(missingLiterals(trustedModelLiterals(['list top 5'], 'list top 5'), 'List top 6.')[0]?.hardMiss).toBe(true);
  });
  it('three ordinary-prose phrases together never reach the heavy fallback count', () => {
    const lits = ['identify each CEO', 'document the public APIs', 'ALWAYS cite sources', 'rank companies, e.g. by revenue'];
    const u = lits.join('. ') + '.';
    const r = missingLiterals(trustedModelLiterals(lits, u), 'Identify the CEOs. Document each public API. Always cites sources. Rank companies by revenue.');
    expect(r).toEqual([]);
    const bad = missingLiterals(trustedModelLiterals(lits, u), 'Do something else.');
    expect(bad.filter((l) => l.kind === 'exact' || l.kind === 'loose' || l.hardMiss)).toEqual([]);
  });
});

describe('negations across Markdown lists and semicolons (mocked/unit, N3)', () => {
  const u = 'Do not modify the billing module. Never delete audit records. Avoid new dependencies.';
  it('a lead-in negation covers its list items', () => {
    const rendered = 'Do not:\n- modify the billing module\n- delete audit records\n- add new dependencies';
    expect(missingLiterals(extractLiterals(u), rendered)).toEqual([]);
  });
  it('a list without any negation is still caught as a dropped negation (heavy)', () => {
    const rendered = 'Tasks:\n- modify the billing module\n- delete audit records\n- add new dependencies';
    const r = missingLiterals(extractLiterals(u), rendered);
    expect(r).toHaveLength(3);
    expect(r.every((l) => l.hardMiss)).toBe(true);
  });
  it('semicolons do not split the unit', () => {
    const lit = 'Review the scheduler design; do not review the implementation';
    const t = trustedModelLiterals([lit], lit);
    expect(missingLiterals(t, 'Review the scheduler design; do not review the implementation details.')).toEqual([]);
    expect(missingLiterals(t, 'Review the scheduler design; review the implementation details.')).toHaveLength(1);
  });
  it('negation synonyms and quantifier words are tolerated; term shortfalls are soft misses', () => {
    expect(miss('Avoid hype.', ['Avoid hype'], 'Steer clear of hype.')).toEqual([]);
    expect(miss('Cover all regions except EMEA.', ['Cover all regions except EMEA'], 'Cover every region except EMEA.')).toEqual([]);
    const r = missingLiterals(trustedModelLiterals(['Cover all regions except EMEA'], 'Cover all regions except EMEA'), 'Cover the markets except EMEA.');
    expect(r).toHaveLength(1);
    expect(r[0]!.hardMiss).toBeUndefined();
  });
});

describe('slash tokens stay hard (mocked/unit, M1)', () => {
  const hardCases: Array<[string, string]> = [
    ['origin/main', 'Rebase onto origin/master; main is stale.'],
    ['origin/main', 'Rebase main onto origin.'],
    ['src/app', 'Look under src/lib of the app.'],
    ['update docs/api', 'Update docs/guide and the api reference.'],
    ['packages/core', 'Review the core packages.'],
    ['feature/login', 'Use feature/logout after login fixes.'],
  ];
  for (const [lit, bad] of hardCases) {
    it(`"${lit}" is not satisfied by "${bad}"`, () => {
      const u = `Please ${lit} now`;
      expect(miss(u, [lit], bad)).toEqual([lit]);
    });
  }
  it('verbatim slash tokens pass', () => {
    expect(miss('Rebase onto origin/main', ['origin/main'], 'Rebase onto origin/main.')).toEqual([]);
    expect(miss('update docs/api', ['update docs/api'], 'Updates docs/api.')).toEqual([]);
  });
  it('a slash pair whose sides survive as separate words is only a light miss (no heavy fallback count)', () => {
    const r = missingLiterals(trustedModelLiterals(['list pros/cons'], 'list pros/cons'), 'List the pros and cons.');
    expect(r).toHaveLength(1);
    expect(r[0]!.hardMiss).toBeUndefined();
    const heavy = missingLiterals(trustedModelLiterals(['list pros/cons'], 'list pros/cons'), 'List the benefits.');
    expect(heavy[0]?.hardMiss).toBe(true);
  });
  it('and/or and he/she are prose, not hard tokens', () => {
    expect(miss('rank and/or filter results', ['rank and/or filter results'], 'Rank or filter the results.')).toEqual([]);
    expect(isHardLiteral('and/or')).toBe(false);
  });
});

describe('list lead-ins (mocked/unit, M2)', () => {
  const never = () => trustedModelLiterals(['Never delete audit records'], 'Never delete audit records');
  it('"Do not:" directly above its list still covers every item', () => {
    expect(missingLiterals(never(), 'Do not:\n- touch billing\n- delete audit records')).toEqual([]);
  });
  it('an unrelated earlier negation does not cover a later list', () => {
    expect(missingLiterals(never(), 'Update the mailer. Do not change the API.\n- Delete audit records older than 90 days')).toHaveLength(1);
  });
  it('a blank line ends the lead-in', () => {
    expect(missingLiterals(never(), 'Do not:\n- touch billing\n\n- delete audit records')).toHaveLength(1);
  });
  it('a line without a trailing colon, or a long lead-in, is not a lead-in', () => {
    expect(missingLiterals(never(), 'Do not skip these\n- delete audit records')).toHaveLength(1);
    expect(missingLiterals(never(), 'Make sure you do not skip these steps:\n- delete audit records')).toHaveLength(1);
  });
  it('only the last clause of a lead-in counts', () => {
    expect(missingLiterals(never(), 'Do not change the API. Steps:\n- delete audit records')).toHaveLength(1);
  });
  it('the "only" check has the same discipline ("just" is not "only")', () => {
    const only = trustedModelLiterals(['Review only the scheduler'], 'Review only the scheduler');
    expect(missingLiterals(only, 'Just a note:\n- review the scheduler and the parser')).toHaveLength(1);
    expect(missingLiterals(only, 'Scope: only\n- review the scheduler')).toHaveLength(1);
    expect(missingLiterals(only, 'Review only the scheduler.')).toEqual([]);
  });
});

describe('exact/loose literals respect token boundaries (mocked/unit)', () => {
  const run = (lit: string, rendered: string) => missingLiterals(extractLiterals(lit), rendered);
  it('MCROSS-11 is not MCROSS-118; 5 attempts is not 15 attempts; 42 is not 420', () => {
    expect(run('Fix MCROSS-11', 'Fix MCROSS-118.')).toHaveLength(1);
    expect(run('Fix MCROSS-11', 'Fix MCROSS-11.')).toEqual([]);
    expect(run('retry 5 attempts', 'Retry 15 attempts.')).toHaveLength(1);
    expect(run('retry 5 attempts', 'Retry 5 attempts.')).toEqual([]);
    expect(missingLiterals(trustedModelLiterals(['42'], 'answer 42'), 'The answer is 420.')).toHaveLength(1);
    expect(run('edit src/app/mailer.ts', 'Edit src/app/mailer.tsx.')).toHaveLength(1);
  });
  it('whitespace differences are still tolerated', () => {
    expect(run('retry 5 attempts', 'Retry 5   attempts.')).toEqual([]);
    expect(run('run `npm run build --force`', 'Run npm  run build --force.')).toEqual([]);
  });
});

describe('URLs are extracted whole, without path junk (mocked/unit)', () => {
  it('the URL is one exact literal and com/docs/v2 is not extracted', () => {
    const all = extractLiterals('See https://example.com/docs/v2 for details.').map((l) => `${l.kind}:${l.text}`);
    expect(all).toContain('exact:https://example.com/docs/v2');
    expect(all.some((x) => x.endsWith(':com/docs/v2'))).toBe(false);
  });
});

describe('hyphenated words (mocked/unit)', () => {
  it('follow-up ~ follow up, both directions', () => {
    expect(miss('draft a follow-up email', ['draft a follow-up email'], 'Draft a follow up email.')).toEqual([]);
    expect(miss('draft a follow up email', ['draft a follow up email'], 'Draft a follow-up email.')).toEqual([]);
  });
});

describe('negation and contrast are not dropped (mocked/unit, B3)', () => {
  const cases: Array<[string, string, string]> = [
    ['review the scheduler design but not the implementation', 'Review the scheduler design and the implementation.', 'Review the scheduler design but not the implementation.'],
    ['ship with no telemetry', 'Ship with telemetry.', 'Ship without telemetry.'],
    ['avoid creating duplicate invoice entries', 'Create duplicate invoice entries.', 'Do not create duplicate invoice entries.'],
    ['Don’t touch the billing module code', 'Touch the billing module code.', 'Do not touch the billing module code.'],
    ['migrate all tables except the audit log tables', 'Migrate all tables, including the audit log tables.', 'Migrate all tables, excluding the audit log tables.'],
  ];
  for (const [lit, bad, good] of cases) {
    it(`"${lit}"`, () => {
      const t = trustedModelLiterals([lit], lit);
      expect(t[0]?.kind).toBe('sentence');
      expect(missingLiterals(t, bad)).toHaveLength(1);
      expect(missingLiterals(t, good)).toEqual([]);
    });
  }
  it('the marker must be in the same sentence as the matched terms (word boundaries, not substrings)', () => {
    const t = trustedModelLiterals(['Never delete audit records'], 'Never delete audit records');
    expect(missingLiterals(t, 'Delete audit records. Never invent facts.')).toHaveLength(1);
    expect(missingLiterals(t, 'Never delete audit records; keep them.')).toEqual([]);
    const only = trustedModelLiterals(['Only touch the parser'], 'Only touch the parser');
    expect(missingLiterals(only, 'Touch the parser, which is commonly slow.')).toHaveLength(1);
    expect(missingLiterals(only, 'Touch only the parser.')).toEqual([]);
  });
  it('extraction recognises but-not / except / avoid / curly apostrophes', () => {
    for (const s of ['Review it but not fix it.', 'Update all except billing.', 'Avoid new dependencies.', 'Don’t change the API.']) {
      expect(extractLiterals(s).map((l) => l.kind), s).toEqual(['sentence']);
    }
  });
});

describe('long phrases and duplicates (mocked/unit, B4 and non-blocking)', () => {
  it('a missing term is tolerated only from 5 key terms on', () => {
    const u = 'identify associated security risks';
    expect(miss(u, [u], 'Identify associated risks.')).toEqual([u]);
    const long = 'identify associated security risks across production services';
    expect(miss(long, [long], 'Identify associated risks across production services.')).toEqual([]);
  });
  it('collectLiterals dedupes extractor and model literals, keeping the stricter kind', () => {
    const user = 'Fix MCROSS-118 in src/app/mailer.ts. Never delete audit records.';
    const out = { intent: 'GENERAL', enhanced_prompt: 'x', critical_literals: ['MCROSS-118', 'src/app/mailer.ts', 'Never delete audit records', 'mcross-118'] };
    const all = collectLiterals(user, [], out);
    expect(all.filter((l) => l.text === 'MCROSS-118')).toHaveLength(1);
    expect(all.map((l) => l.text.toLowerCase()).filter((t) => t === 'never delete audit records')).toHaveLength(1);
    expect(all).toHaveLength(3);
    expect(all.find((l) => l.text === 'MCROSS-118')?.kind).toBe('exact');
  });
});
