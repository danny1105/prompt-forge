# Holdout evaluation (validator only; no model)

`eval/holdout/cases.json`: 36 requests written after the validator was finished and **before** it was run against them
(domains: Kubernetes, finance, healthcare data, calendars, backups, access control, research, email, security, ML,
HR, travel, legal, IoT, sales, games, accounting, caching, mobile, cooking, databases, support, performance, injection).
Each has faithful paraphrases (40 total, some enriched like real LLM output) and deliberately corrupted enhancements
(71 total). Run: `node eval/holdout-validator.mjs` (after `npm run build`).

| | Initial (untuned, first run) | After targeted fixes |
| --- | --- | --- |
| False rejection (valid flagged critical) | **20.0%** (8/40) | 5.0% (2/40) |
| False acceptance (corrupt not flagged critical) | **19.7%** (14/71) | 16.9% (12/71) |
| Corruption detection | 80.3% | 83.1% |

The initial per-variant results are preserved in `eval/holdout/results-initial.json`. **The "after" column is no longer
holdout evidence**: the fixes were derived from the failures listed here, so those cases are now in-sample.

## Fixes made after the first run (each from an observed failure)

* Pronouns (`them`) counted as lost qualifiers.
* "Detached qualifier" used a 4-word distance, which flagged a moved adverb (`... under $500 automatically` -> `Automatically approve ... under $500`). Now only a different sentence counts as detached. Side effect: a year swap (`2022`<->`2023`, h13) is no longer caught.
* Negation synonyms `leaving out`, `omit`, `untouched`, `unchanged`, `unmodified` added to the negation class.
* Sentence-initial `Should/Were/Had X ...` is a conditional, not a hedge.
* `X once Y` / `X as soon as Y` recognised as ordering.
* A dropped `but ...` clause is a missing requirement (and `, but` splits clauses).

## Remaining errors (inherent to a lexical check; not fixed)

* **False rejections:** a dropped modifier that is arguably redundant (`top 3 slowest` -> `3 slowest`, `on app launch` -> `at launch`).
* **False acceptances:** antonym/direction/entity swaps with the same words or a different specific word: `under`->`over`, `enable`->`disable`, `nullable`->`non-null`, `Spanish`->`English`, `Friday`->`Saturday`, `staging`->`production`, `sync A from B`->`sync B from A`, `March`->`April`, `vegetarian`->`vegan`; a broader operation (`Clean up old logs` -> `Delete all logs`) outside a sequence. These are reported as uncertain warnings or not at all.

These rates are for the deterministic validator on hand-written enhancements. They say nothing about what `qwen3:8b`
actually produces; **no real-model evaluation has been run** (Ollama is unreachable from the development sandbox).
