# Semantic constraint preservation and validation

Improving readability must never change what the user asked for. This page describes how PromptForge keeps the
**qualifiers, negations, conditions, limits, ordering, ownership and operations** of a request attached to the same
things after enhancement, what happens when it cannot, and what the check **cannot** promise.

> The validator is a deterministic lexical/structural heuristic. It is **not** a proof of semantic equivalence.
> It reduces, and makes visible, a known failure class; it can still miss meaning changes and can still reject a
> valid paraphrase.

## The failure it addresses

| Original | Enhanced (defective) | What was lost |
| --- | --- | --- |
| Use **my private** accounts github creds | Use **the provided** GitHub credentials | ownership ("my") and qualifier ("private") replaced by a generic reference |
| **update** the main | **switch to** the main branch | a different operation |

Before this change these were reported only as `possible-dropped-requirement` *warnings* (a term-overlap heuristic) and
the defective prompt was still printed. Root causes: (1) the model instructions only said "preserve all requirements",
and told the model that `critical_literals` must never contain requirements; (2) the deterministic checks only knew
ids/paths/numbers and a narrow prohibition regex, and term overlap cannot see that a *qualifier* was detached from its
noun; (3) no check could block the output, and there was no correction path.

## Pipeline

```
request -> [model call 1] -> parse -> render -> validate (deterministic, no model)
                                                  |
                  no critical finding ------------+--> return enhanced prompt        (1 model call)
                  critical finding  -> [model call 2: targeted correction] -> validate
                                          |  passes -> return corrected prompt        (2 calls)
                                          |  fails / call fails -> return the ORIGINAL request unchanged + error diagnostic
```

* The success path costs **no extra model call**. Validation is pure code.
* Corrections are bounded by `maxCorrections` (default `1`, max `2`). There are no unbounded retries and no silent
  acceptance of a known critical failure.
* A correction is not a user retry: it happens inside one logical generation and is recorded as its own usage row
  (`operation: correct`, call id `<callId>:fixN`). Context limits are never raised; if the correction prompt does
  not fit `numCtx`, the original request is returned.
* On rejection stdout carries **only the original request**; the explanation goes to stderr as
  `ERROR [enhancement-rejected] ...`. Exit code is unchanged (`0`), consistent with other check errors.

## What the validator checks (`src/domain/constraints.ts`)

It splits the request and the rendered prompt into clauses, matches each request clause to its best rendered unit
(fuzzy word equality: inflection, one-letter typos, truncations such as `creds`/`credentials`) and then checks
**closed grammatical classes** and **structure**, not domain vocabulary:

| Check | Critical when | Example |
| --- | --- | --- |
| Negation / exclusion | request negates, rendered unit does not (or the reverse) | `Do not use Redis` -> `Use Redis if necessary` |
| Exclusivity, limits, quantifiers, conditions | `only`/`restricted to`, `at most`/`under $5`, `all/every`, `if/unless/when` missing | `Deploy only if all tests pass` -> `Deploy and run tests` |
| Hedges / weakened obligation | `if necessary`, `where possible`, `may`... added to a restrictive clause; `must` -> `should` | `Do not upload PII` -> `Avoid ... where possible` |
| Ordering | the required order of two steps is reversed (any wording: `before`, `after`, `once`, `then`) | `A before B` -> `B before A` |
| Ownership | `my/our/own` replaced by a *generic or indefinite* reference (`the provided`, `an`, `any`, `available`) | `my private account` -> `the provided account` |
| Qualifier loss | a modifier of a retained word is dropped, or replaced by a generic word, or a number changes | `local database` -> `database`, `3 times` -> `30 times` |
| **Qualifier binding** | the qualifier survives but is in a different sentence from what it qualified | `my personal credentials` -> `credentials. Personal projects only.` |
| Operation change | lead verb missing from a clause that sits in a sequence/condition (`once X, update Y`) or that the model flagged | `once done, update main` -> `after, switch to main` |
| Missing requirement | a restrictive/conditional/sequenced clause is not recognisable in the output | `staging instead of production` -> `the environment` |

Hard literals (ids, URLs, paths, flags) remain the job of the existing literal layer (`literals.ts`), which restores
omitted ones verbatim.

### Critical vs uncertain

* **critical** - a structural rule fired. It triggers correction, then fallback.
* **uncertain** - printed as `WARNING [possible-constraint-change]`, never blocks. Used when the evidence is lexical
  only: a qualifier replaced by a *different specific* word (`sometimes` -> `intermittently`), a lost tail noun
  (`API calls` -> `API spend`), a bare verb swap (`Add` -> `Implement`), an ownership word dropped before an
  ordinary object (`my scheduler` -> `the scheduler`), a changed negation count, a request that contradicts itself
  (both readings are preserved and reported).

### Use of the existing model response (no extra call)

The model may add an optional `constraints: string[]` (max 8) to the JSON it already returns: spans copied from the
request that restrict who/what/where/when/how. Entries are trusted **only if they literally occur in the request**.
A flagged span is enforced strictly: any lost or swapped word, and any change of the operation verb, is critical.
The field is optional; older models and fixtures keep working. Its output-token cost has **not** been measured on a real model (estimate: a few dozen tokens).

## Model instructions

`SYSTEM_RULES` now states: fidelity beats readability; copy qualifier/negation/condition/limit/order/ownership words
verbatim and keep them attached; never generalize a restricted entity, swap an operation, weaken a requirement, drop a
negation or condition, or add credentials, permissions, facts or assumptions; keep ambiguity as written. Input text
is delimited data (`<<<...>>>` markers inside it are defused), also in the correction prompt. The system prompt grew
from 794 to 956 estimated tokens (+162, `chars/4`).

## Configuration

| Setting | Env | Default | Meaning |
| --- | --- | --- | --- |
| `constraintCheck` | `PROMPTFORGE_CONSTRAINT_CHECK` | `true` | `false` restores the previous behaviour (no semantic validation, no correction). |
| `maxCorrections` | `PROMPTFORGE_MAX_CORRECTIONS` | `1` | Extra model calls allowed after a critical finding (`0`-`2`). `0`: reject straight to the original request. |

## Examples

Request: `Use my private accounts github creds to push this project ... Once initial commmit is done, update the main then add a thorough readme`

* Defective output -> `ownership-loss`, `qualifier-loss` (`private`, `accounts`), `changed-operation` (`update`) -> one
  correction call quoting these problems -> corrected prompt keeps `my private ...` and `update the main branch`.
* If the correction is still defective (or the call fails/times out) -> the request is printed unchanged and stderr says
  `ERROR [enhancement-rejected] Enhancement rejected after 2 model call(s); the original request is returned unchanged. [ownership-loss] ...`.

## Known limitations

* **Synonyms.** Replacing a qualifier or lead verb by an equivalent word (`private` -> `personal`, `Update` -> `Bring up to date`) inside a *sequence/condition or a model-flagged span* is reported critical (a false positive costs one correction call, and the correction prompt asks for the user's own words). Elsewhere it is only uncertain, so a genuine operation swap outside a sequence (`Update main` -> `Switch to main`) is **not blocked** unless the model flagged it.
* **No semantics.** Meaning changes that keep the words (scope shifts via word order, pronoun/reference changes, tone) can pass; negation scope across long sentences is approximate.
* Matching is English-oriented; non-English requests are only partially covered (hard literals and numbers still are).
* Matching uses the **rendered** prompt including application safeguards, so a protection the existing renderer adds (e.g. the read-only safeguard for reviews) counts as preserved. Restored literal details ("Details from the request") do **not** count, otherwise they would hide a contradiction in the model's own wording.
* A fallback returns the unmodified request: no safeguards, policies or `--require` items are appended to it.
* Heuristic thresholds were tuned against the dataset in `eval/semantic/cases.json` and the reported example; the dataset is small (38 cases) and in-sample.
* An independent holdout (36 cases, written before the first run) gave **20.0% false rejection and 19.7% false acceptance** untuned, and 5.0% / 16.9% after six targeted fixes (no longer holdout evidence). Inherent misses (antonyms, direction and entity swaps with the same words) are listed in [`holdout-results.md`](holdout-results.md). Neither result is a real-model measurement.

## Evaluation methodology

* `test/constraints.test.ts`, `test/semantic-dataset.test.ts` (38 hand-written cases, each with a faithful paraphrase and, for 33 of them, a corruption; 6 intents) and `test/recovery.test.ts` run in CI with mocks (no network).
* `npm run eval:semantic` (`eval/semantic-eval.ts`) runs the dataset through the whole pipeline. A hand-written **oracle** per case (regexes independent of the validator) decides whether a final prompt preserves the constraints. Metrics: constraint preservation rate, incorrect-rejection rate (first output satisfied the oracle but was flagged critical), missed-violation rate, correction-attempt rate, fallback rate, average model calls, average provider-reported input/output tokens and latency (cost is `0` for local Ollama).
* Compare versions on identical data and model config with `--dist <other build>` (e.g. a build of the baseline commit). `--provider mock` only verifies the harness; **only `--provider ollama` produces model results**.

## Troubleshooting

| Symptom | Cause / action |
| --- | --- |
| stdout is your request verbatim and stderr shows `enhancement-rejected` | The model could not keep a critical constraint within `maxCorrections`. Read the listed findings; rerun, use a larger model, or set `PROMPTFORGE_MAX_CORRECTIONS=2`. |
| A valid paraphrase was rejected | Expected occasionally (see Known limitations). Re-run, keep the original wording of the flagged words, or set `PROMPTFORGE_CONSTRAINT_CHECK=false` for that run. |
| `model calls: 2` in the footer | A critical finding triggered one correction; both calls appear in `usage`. |
| Many `possible-constraint-change` warnings | Uncertain findings only; review the listed wording. They never block. |
