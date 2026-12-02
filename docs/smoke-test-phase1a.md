# Phase 1a manual smoke test (real Ollama)

**Status: NOT YET EXECUTED.** The Ollama adapter is verified only against mocked `fetch` streams in unit tests. This checklist is the Phase 1a gate: run it yourself on macOS (zsh) and judge the outputs. Nothing below shows real results; "expect" lines describe characteristics only.

PromptForge never pulls models. If a model is missing, install it yourself: `ollama pull qwen3:8b`.

## 1. Build and run

```sh
cd /Users/ashishtiwari/code/prompt-forge
npm run build
node dist/ui/cli/main.js --help      # or: npm link && promptforge --help
```

Examples below use `promptforge`; substitute `node dist/ui/cli/main.js` if you did not `npm link`. Optional: `export PROMPTFORGE_HOME=$(mktemp -d)` for an isolated data dir (usage log, config).

## 2. Connectivity

```sh
curl -s http://localhost:11434/api/tags
ollama ps
promptforge doctor
promptforge models
```

Expect: `/api/tags` returns JSON listing installed models; `doctor` prints one line per check (node, baseUrl, ollama, model, dataDir) with OK/FAIL/UNKNOWN and exits 0 only if nothing FAILs; `models` lists installed names with `*` on the configured default (`qwen3:8b`).

## 3. SMTP retry requirement

```sh
promptforge generate "Our weekly report email is sent over SMTP on a schedule. Sometimes SMTP fails or the connection drops. Add persistent retry state in SQLite, prevent duplicate emails, handle ambiguous SMTP outcomes and process crashes mid-send. Do not add extra infrastructure." \
  --require "Retry state must be persisted in SQLite" \
  --policy "Do not add new runtime dependencies"
```

Expect: streaming progress on stderr; Markdown prompt on stdout; footer with model, tokens (exact vs estimated), seconds, tokens/s. Knowledge `email-delivery` (and probably `scheduling`, `databases`) should be injected.

## 4. Distributed rate limiting

```sh
promptforge generate "Design a distributed rate limiter for our public REST API that works across several nodes." \
  --require "Limits apply per API key"
```

Expect: possibly a `possible-dropped-requirement` warning about "Limits apply per API key" (intentionally preserved; the verbatim original request and the `--require` item are still rendered).

## 5. Unrelated UI change

```sh
promptforge generate "Add a loading spinner and an error message to the Save button on the profile settings page."
```

Expect: no SMTP/database/email knowledge injected; no invented file paths.

## 6. Usage

```sh
promptforge usage
promptforge usage --json
ollama ps          # loaded model footprint / keep_alive (default 2m)
```

Expect: one row per attempt in the JSON (status, exact tokens and durations from Ollama, `costUsd` 0 / `local-free`); unknown values show as `null`/`unknown`, never 0.

## 7. Failure modes (each must fail clearly, with NO silent retry)

```sh
# Ctrl-C mid-stream: start a generate, press Ctrl-C while progress is printing
promptforge generate "Design a distributed rate limiter for our public REST API"; echo "exit=$?"   # expect 130
promptforge usage --json                                           # last record status "cancelled"

# Missing model: expect 'ollama pull does-not-exist:1b' hint, exit 3
promptforge generate "Add a retry" --model does-not-exist:1b; echo "exit=$?"

# Ollama stopped (quit the Ollama app / stop `ollama serve`): expect 'ollama serve' hint, exit 3
promptforge generate "Add a retry"; echo "exit=$?"

# Wrong loopback port: expect unavailable, exit 3
promptforge generate "Add a retry" --base-url http://localhost:1; echo "exit=$?"
PROMPTFORGE_BASE_URL=http://127.0.0.1:1 promptforge generate "Add a retry"

# Non-loopback must be refused before any request: expect "Refusing non-loopback host", exit 3
promptforge generate "Add a retry" --base-url http://example.com:11434; echo "exit=$?"

# Truncation: expect 'truncated' failure, a rerun command printed, no second request
promptforge generate "Design a distributed rate limiter for our public REST API" --num-predict 64; echo "exit=$?"

# Timeout: expect 'timeout' failure, exit 3
promptforge generate "Design a distributed rate limiter for our public REST API" --timeout-ms 500; echo "exit=$?"
```

After these, `promptforge usage --json` should show a record for each failed attempt (`cancelled`, `failed`, `invalid` with `errorKind: truncated`, `timeout`). On an interactive terminal a failure may ask `Retry once? [y/N]`; answer `n` for this test.

## 8. Eval

```sh
npm run eval                                  # MOCK responses: verifies the pipeline only, NOT model quality
npm run eval -- --provider ollama             # real model path (implemented, UNEXECUTED)
```

`npm run eval` prints `MODE: MOCK` and uses scripted responses; its 5/5 says nothing about a real model. The `--provider ollama` path builds the real app (loopback Ollama, default config), runs the 5 fixtures and checks intent, matched knowledge, required terms and forbidden patterns. A real model may legitimately fail fixtures (e.g. phrasing); judge failures by reading the output, not only the count. The rate-limit fixture's `Limits apply per API key` warning is intentionally kept.

## Inspection checklist

- [ ] Output is valid structured content; no `<think>` text or reasoning visible anywhere (a footer note `N chars of model thinking suppressed` is fine).
- [ ] Original request appears verbatim; every `--require` item and `--policy` appears verbatim; the two hard policies are present.
- [ ] Knowledge appears only when relevant (SMTP entry not injected for the UI request); it is presented as considerations, not requirements.
- [ ] No invented file names, APIs, test results, benchmarks or "verified" claims (check the stderr ERROR/WARNING lines too).
- [ ] Suggestions, assumptions and open questions are labelled as such; email-delivery guidance does not claim exactly-once SMTP.
- [ ] Footer shows exact vs estimated token counts and tokens/s; usage JSON has `null` for unknowns.
- [ ] Each failure above: clear message, correct exit code, one request only, usage row written.

## Known issues

- `npm audit` reports 3 dev-dependency vulnerabilities (vitest, @vitest/mocker, tinypool); these need remediation before any release. `npm audit --omit=dev` reports 0.
- Evaluation so far is mock-only; no real-model result exists yet.
- The distributed rate-limiting fixture warning ('possible dropped requirement' for "Limits apply per API key") is intentionally preserved for real-model evaluation.
- `thinking` suppression and Ollama error classification are based on documented API behaviour and mocked streams; confirm against your Ollama version.
