# PromptForge Design (Phase 0)

> Partial recovery. Sections marked PENDING are not yet specified. This document is not a complete recovery of the Phase 0 design.

## Product
PromptForge is a local-first TypeScript/Node 22 (npm) CLI that turns informal requirements into structured prompts for coding agents. It is not an autonomous agent: it never modifies target repos, never executes prompts, never launches agents.

Runtime: Ollama by default; OpenCode deferred to Phase 4.
Stack: TypeScript, node:sqlite, zod (only runtime dependency), Ollama HTTP API, readline+ANSI TUI, Vitest.
Data dir: `~/Library/Application Support/PromptForge` (override `PROMPTFORGE_HOME`; dir 0700, db 0600).

## Layers
Dependencies point down only (enforced by an import-boundary test):
`ui/ -> app/ -> domain/ + ports/`; `adapters/` implement ports; `composition/` wires adapters (constructor DI).
- `domain/` is pure (no I/O, no fetch).
- `fetch` only in `adapters/providers/*`.
- Target repos touched only by `adapters/fs/ReadOnlyRepoReader`; git only via `adapters/git/GitReader`.

## Layout
`src/domain/{intent,clarify,prompt,context,policy,quality,usage,agents,knowledge}`, `src/ports`,
`src/app` (GenerateService, ClarifyService, RefineService, ProjectService, HistoryService, UsageService, ModelService, DoctorService, ExportService, ConfigService),
`src/adapters/{providers/{ollama,opencode,mock},sqlite,fs,git,macos,tokens,log}`, `src/ui/{cli,tui}`, `src/composition`, `eval/`, `migrations/`, `test/{unit,integration,smoke-real}`, `docs/`.

## Key interfaces (summary)
- `ModelProvider {descriptor, health, listModels, describeModel, generate(AuthorizedRequest, AbortSignal): AsyncIterable<StreamEvent>}`
- `StreamEvent` = delta | reasoning | first-token | usage | done(stop|length|cancelled) | error(kind)
- `ProviderUsage` fields nullable (unknown != zero).
- `AuthorizationGate` is the only minter of branded `AuthorizedRequest` (loopback auto; remote needs scoped expiring grant; no provider fallback).
- `UsageRecorder.begin/finish` per attempt; `BudgetGuard.check` atomic with reservation.
- `RepoReader {list, read}` jailed to project root.
- `PolicyEngine.resolve` precedence hard > agent > project > global; same-scope stricter wins; ties reported as conflicts.
- `ContextItem` provenance: verified-repo | user-provided | model-assumption.

## SQLite
`node:sqlite` DatabaseSync behind a `Db` wrapper; WAL, foreign_keys, busy_timeout 5000, BEGIN IMMEDIATE tx helper. FTS5 availability UNVERIFIED (fallback: LIKE + indexed search_text).
Tables: schema_migrations, projects, sessions, conversations, turns, clarifications, remembered_answers, prompts, prompt_versions (immutable), requirements (ledger), prompt_facts, context_cache, context_snapshots, agent_profiles, policies, models_cache, benchmark_runs/results, usage_calls, usage_attempts, budgets, budget_reservations, budget_alerts (UNIQUE budget/period/threshold), grants, audit_log.
Migrations: forward-only numbered .sql; lock via BEGIN IMMEDIATE; checksum recorded; VACUUM INTO backup before applying; DB newer than code opened read-only; each migration tested from an old fixture.

## Usage idempotency
- call_id minted once per logical call; retries are new attempt_no under the same call_id.
- begin(): INSERT ON CONFLICT DO NOTHING; finish(): UPDATE WHERE status='started' (second finish is a no-op).
- Finalised rows immutable; stale 'started' rows become 'abandoned' with NULL tokens; NULL means unknown.
- Local models: cost_basis='local-free'.
- Budgets scoped global/project/session, never provider/model, so switching cannot reset counters.
- Thresholds 50/75/90 alert once; hard stop at limit; raising a limit requires confirmation and is audited.

## Generate flow
Steps 1-10 (recovered):
1. Intake (project, agent profile, session)
2. Intent (deterministic; user override wins)
3. Complexity
4. Deterministic bounded context plan with F-ids
5. Clarify
6. Authorization
7. Budget check + reservation
8. Meta-prompt compile (fixed system rules + schema; user data block; nonce-fenced untrusted repo data block)
9. Stream with cancel via AbortSignal
10. Parse/validate JSON with zod

Steps 11 onward (deterministic render details): PENDING SPECIFICATION: to be specified during the implementing task
Clarify flow (design section 3.2): PENDING SPECIFICATION: to be specified during the implementing task
Refine flow (design section 3.3): PENDING SPECIFICATION: to be specified during the implementing task
Context-selection flow (design section 3.4): PENDING SPECIFICATION: to be specified during the implementing task

## Revisions after Phase 0 (user decisions)
a. One model call per ordinary generation; deterministic intent/domain detection; no silent retry of invalid/truncated output; user must explicitly authorize another attempt; failed attempts still recorded.
b. Mandatory policies and verified project facts are owned by trusted code and excluded from the model output schema; merged deterministically with provenance.
c. Explicit context budgeting: on overflow remove optional repo context, then lower-priority knowledge, deduplicate, trim examples; never truncate mandatory policies or explicit requirements; clear error if they cannot fit; never auto-increase context window; label exact token counts vs estimates.
d. Engineering knowledge library: local JSON entries (domain id, signals, considerations, failure scenarios, limitations, verification steps, applicable/exclusion conditions, optional examples, version); deterministic matching; relevant entries only; never mandatory unless user policy says so; no vectors/embeddings.
e. Pipeline: user input -> intent/requirement extraction -> domain classification -> knowledge + project context -> mandatory policy injection -> structured composition -> schema+semantic validation -> deterministic rendering.
f. Requirement classes: explicit user requirements, mandatory user policies, mandatory project policies, verified project facts, engineering considerations, suggested approaches, unverified assumptions, unresolved decisions, acceptance criteria. Model assumptions never become mandatory.

## Runtime default config (all configurable; provisional pending the automated harness)
provider ollama; model qwen3:8b; baseUrl http://localhost:11434; think false; stream true; keep_alive 2m; temperature 0.2; num_ctx 4096; num_predict 1024; request timeout 90s; max concurrent requests 1; auto cloud fallback / model download / model switching all disabled; qwen2.5:7b manually selectable; raw thinking never shown.

## Phase 1a implementation notes
Specified minimally during Phase 1a (previously PENDING):
- **Steps 11+ (deterministic render):** model JSON -> zod (model-owned fields only; unknown keys such as `mandatory_policies` are stripped, never read) -> `runChecks` (warnings/errors, never blocking) -> `renderPrompt`. Policies and verified facts are inserted by code. Sections with no content are omitted; model-generated sections are labelled (suggestions, unverified assumptions). `<think>` blocks are stripped and never rendered.
- **Context budget:** input budget = `num_ctx - num_predict - 256` tokens (estimate = ceil(chars/4), labelled `estimated`; provider counts are `exact`). Drop order: examples, then lowest-score knowledge entries one at a time; duplicate knowledge lines are always removed up front (deviation: dedupe is not a separate late step). Mandatory content is never truncated; overflow returns a `context-overflow` failure telling the user to raise `num_ctx` manually.
- **Retry:** `GenerateService.attempt(callId, attemptNo, ...)` is one provider call. Retry is user-initiated only (`--call-id X --attempt-no N`, or an interactive `Retry once? [y/N]`). Usage rows are keyed by `(callId, attemptNo)`.
- **Usage store (1a):** append-only JSONL `usage.jsonl` in the data dir (dir 0700, file 0600); SQLite ledger arrives in 1b. Unknown values are `null`; local Ollama rows have `costUsd=0, costBasis='local-free'`; other providers `null/'unknown'`.
- **Knowledge:** JSON entries in `src/domain/knowledge/entries`, loaded by `adapters/knowledge` (domain stays I/O-free). Score = distinct signal hits (multi-word/hyphenated weigh 2); any `excludeSignals` hit removes the entry. Entries are advisory only.
- **Intent:** keyword scoring with weights; ties resolve by declaration order; `--intent` overrides.
- **Provider factory:** `ollama` is loaded by dynamic import of `adapters/providers/ollama-provider.ts` exporting `createOllamaProvider(config, fetchImpl?)`.
- **Eval:** `eval/run.ts` defaults to the scripted mock provider (verifies the pipeline only); a real model is used only with `--provider ollama`.
