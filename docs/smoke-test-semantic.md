# Semantic generation: manual real-model smoke test

**Status: NOT EXECUTED against a real model.** All automated results (unit tests, `npm run eval`) use scripted mock responses. They prove the deterministic pipeline (schema, literal/policy preservation, safeguards, task-execution boundary, stdout/stderr separation) and nothing about how `qwen3:8b` actually behaves with the new compact system prompt. Whether it follows "write instructions, never the deliverable", classifies intent well, and stays within its window is **unverified**. The "expect" lines below are things to look for, not recorded output.

## Setup

```sh
cd /Users/ashishtiwari/code/prompt-forge
npm run build
```

Reinstall note: a global `prompt-forge` that was installed with `npm link` picks up the rebuild automatically; if you installed with `npm install -g .`, run that again. Ollama must be running with `qwen3:8b` already pulled (this test downloads nothing). Prompt goes to stdout; warnings and the token footer go to stderr. Optional isolation: `export PROMPTFORGE_HOME=$(mktemp -d)`.

## Cases

```sh
prompt-forge "Write an email to a recruiter asking for an interview update."
prompt-forge "Implement a distributed rate limiter using Redis. Limit each API key to 100 requests per minute."
prompt-forge "Review my scheduler for race conditions. Do not modify any files."
prompt-forge "Tell me about the status of MCROSS-118 epic."
prompt-forge "Add a health check endpoint to my Node.js application"
prompt-forge "Add persistent retry state in SQLite for sending the weekly report email over SMTP. Prevent duplicate emails, handle ambiguous delivery outcomes, and survive process restarts mid-send. Do not add extra infrastructure." --require "Retry state must be persisted in SQLite" --policy "Do not add new runtime dependencies"
```

## Then

```sh
prompt-forge usage                      # exactly one attempt per generation; input tokens vs the 4096 window
npm run eval -- --provider ollama       # the 22 fixtures against the real model (explicit opt-in)
npm run eval                            # mock only: pipeline check, NOT model quality
```

Add `--json` to any case to see `intent`, `modelOutput` (`intent`, `enhanced_prompt`, `critical_literals`) and issues; `--raw` shows the raw model JSON.

## What to look for

- **Instructions, not deliverables**: the output tells another assistant what to do ("Draft a ... email ...") rather than being the email, code or status. If the model did write the deliverable, an obvious case should fail with `Generation failed (task-executed)`, exit code 3 and empty stdout. Subtler cases are not detected by the heuristic: read the output yourself.
- **Literals preserved**: `MCROSS-118`, `100 requests per minute`, `Redis`, "Do not modify any files", "Do not add extra infrastructure" appear verbatim. A missing one is appended under `## Details from the request` (or `## Original request` when several are missing) and a `missing-critical-literal` warning is printed on stderr.
- **No invented facts or permissions**: no made-up statuses or numbers, no repo/Jira/GitHub assumptions for the status request, no instruction to contact people, send messages or modify files unless the request allowed it; the read-only review must not authorise changes.
- **Concise for simple requests**: the health-check and recruiter-email prompts should be a short paragraph, not a multi-section template; structured Markdown is acceptable for the SMTP case. For SMTP it must not both say exactly-once delivery cannot be guaranteed and demand it unconditionally (stderr `exactly-once-contradiction`).
- **Safeguards block**: appended only when the prompt lacks the policy (key-phrase check); it should be short and not repeat wording the prompt already contains. `--policy` and `--require` items are always present verbatim.
- **Diagnostics**: `intent-fallback` means the model's intent was missing/unsupported (no second call); `deliverable-instead-of-instructions` is the boundary failure; `excessive-length` is informational. `usage` should show one attempt per generation.
- If ordinary requests fail with `context-overflow`, report it rather than raising `num_ctx`/`num_predict`.
