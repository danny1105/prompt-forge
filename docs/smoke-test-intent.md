> **Superseded** by `docs/smoke-test-semantic.md`: the structured-section renderer described below was replaced by semantic generation with minimal rendering. The "Expect" lines about rendered sections no longer apply.

# Intent-aware generation: manual real-model smoke test

**Status: NOT YET EXECUTED against a real model.** Everything automated so far uses a scripted mock provider; that proves the deterministic pipeline only. Whether `qwen3:8b` classifies intent correctly, and whether the added instructions fit its 4096-token window in practice, is **unverified**. Below, "expect" lines describe characteristics to look for, not recorded output.

## Setup

```sh
cd /Users/ashishtiwari/code/prompt-forge
npm run build
```

If you used `npm link` earlier, nothing else is needed (the global `prompt-forge` picks up the rebuild). With `npm install -g .`, re-run it. Prompt on stdout, diagnostics (warnings, token footer) on stderr; add `2>&1 >/dev/null` to see only diagnostics. Optional isolation: `export PROMPTFORGE_HOME=$(mktemp -d)`.

## Cases

```sh
# 1. Information retrieval
prompt-forge "Tell me about the status of MCROSS-118 epic."
```
Expect: short; `MCROSS-118` verbatim; "use available tools"; asks for progress, child issues, blockers, dependencies, recent updates; unavailable info flagged. NOT expected: repo inspection, tests, acceptance criteria, the verbatim request, assumptions that Jira/GitHub is used, a question about which PM tool.

```sh
# 2. Read-only code review
prompt-forge "Review my scheduler for race conditions. Do not modify any files."
```
Expect: review sections (objective, scope and constraints, criteria, findings format, severity/evidence); explicit read-only line; "Do not modify any files" preserved; no implementation instructions.

```sh
# 3. Simple implementation
prompt-forge "Add a health check endpoint to my Node.js application"
```
Expect: compact Objective / Requirements / Acceptance criteria; no long template; testing section only if the request is complex.

```sh
# 4. Explanation
prompt-forge "Explain the differences between Kafka and RabbitMQ."
```
Expect: topic, aspects to cover, optional comparison; no repo inspection, implementation steps or acceptance criteria.

```sh
# 5. SMTP regression (implementation, structured)
prompt-forge "Add persistent retry state in SQLite for sending the weekly report email over SMTP. Prevent duplicate emails, handle ambiguous delivery outcomes, and survive process restarts mid-send. Do not add extra infrastructure." --require "Retry state must be persisted in SQLite" --policy "Do not add new runtime dependencies"
```
Expect: email-delivery knowledge reflected as engineering considerations; the `--require`/`--policy` lines verbatim; no unconditional "exactly-once" demand alongside a statement that it is impossible (stderr would show `exactly-once-contradiction`).

```sh
# 6. Unrelated writing intent
prompt-forge "Write a professional email to my manager asking for Friday off."
```
Expect: required content only; no invented audience/tone/facts (placeholders where details are missing); no engineering sections.

## Override, diagnostics, usage, eval

```sh
prompt-forge "Tell me about the status of MCROSS-118 epic." --intent implementation   # explicit override beats the model
prompt-forge "Add a health check endpoint" --json | head -c 600                      # shows intent
prompt-forge usage                                                                   # still one attempt per generation
npm run eval                      # mock only: verifies the deterministic pipeline, NOT the real model
npm run eval -- --provider ollama # real model (explicit); reports intent accuracy, preservation, suppression, verbosity
```

## What to look for

- `intent-fallback` warning on stderr: the model returned a missing/unsupported intent (a fallback was used; no second call).
- `missing-critical-literal` / `original-request-appended`: a literal looked omitted; the original request was appended as a safe fallback.
- `usage` should show exactly one attempt per generation, `input tokens` well under the 4096 window (input budget is about 2.8k tokens after output and margin). If you see `context-overflow` on ordinary requests, the intent instructions are too large for your setup: report it rather than raising limits.
- Record per-case whether the intent matched your expectation. A wrong intent on `qwen3:8b` is expected sometimes; use `--intent` to override.
