# PromptForge Implementation Plan

## Build policy
Sonnet only; Low effort default; Medium when justified; High only for architecture and independent review. Never Opus/Haiku/xhigh/max. No silent escalation. One automatic retry max per task, consuming the original task budget.

## Budgets (API-equivalent estimates; billed cost unverified)
Additional initial budget $15:
- Documentation: $0.50
- Orchestrator stabilization: $3.90
- PromptForge Phase 1: $4.00
- Unallocated reserve: $6.60 (not authorized for spending)

Per-task ceilings: Low $0.40, Medium $1.00, High $1.50. Warnings at 50/75/90%.

## Phases
- **Phase 0 (finalisation):** docs persisted, orchestrator baseline and stabilization, approvals.
- **Phase 1a (thin vertical slice):** npm/TS/Vitest scaffold; domain types; zod output schema (model-owned fields only); deterministic renderer; ModelProvider port, mock provider, Ollama adapter (streaming, cancel, timeout, done_reason handling, thinking suppression, num_predict); minimal knowledge library; requirement/policy preservation checks; eval fixtures (SMTP retry plus several unrelated domains); working `promptforge generate`. **Gate:** user runs a real qwen3:8b smoke test and approves before 1b.
- **Phase 1b:** SQLite wrapper, migrations, config, usage ledger, budget interfaces, models/doctor commands, FTS5 check, tests.
- **Phase 2:** project registration, read-only context, path/secret/injection protections, policies.
- **Phase 3:** requirements ledger, refinement, history, versions, expanded knowledge, agent profiles, clipboard, export, harness.
- **Phase 4:** usage CLI, benchmark automation, memory pressure validation, optional authorized OpenCode.
- **Phase 5:** interactive UX, voice, extensible knowledge.
- Final stabilization.

No automatic phase transitions. Phase 1 is conditional on orchestrator stabilization being activated and confirmed by the user.

## Review cadence
Sonnet High only for architecture, security, concurrency and correctness-sensitive changes.
