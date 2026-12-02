# PromptForge

Local-first CLI that turns an informal request into a structured prompt for a coding agent. It never edits your repo, never runs the prompt, never launches an agent. One local model call per generation; no cloud fallback, no model downloads, no model switching.

Status: **Phase 1a** (mock + Ollama adapter). Not yet verified against a real model.

## Install

Node 22+. Only runtime dependency: `zod`.

**Local build**

```sh
cd /Users/ashishtiwari/code/prompt-forge && npm install && npm run build
```

**Global install** (no sudo, no publishing). Either:

```sh
npm link              # symlinks this checkout; rebuilds are picked up automatically
npm install -g .      # copies a snapshot; re-run after each rebuild
```

**Verify PATH**

```sh
which prompt-forge
npm prefix -g         # its bin/ directory must be on PATH
```

(The `promptforge` alias is also installed.) Bundled assets are resolved relative to the installed module (symlinks followed), never the current directory, so it works from any cwd.

**Update:** `npm run build` (with `npm link` nothing else; with `-g` re-run `npm install -g .`).
**Uninstall:** `npm unlink -g prompt-forge` (or `npm uninstall -g prompt-forge`).

## Use

```sh
prompt-forge "Add retries to the weekly report email"      # same as `generate`
prompt-forge --require "Keep state in SQLite" --policy "No new runtime dependencies" "Add retries"
echo "The export sometimes fails." | prompt-forge          # stdin (or `generate -`)
prompt-forge "..." --json                  # structured result on stdout
prompt-forge "..." --provider mock         # scripted offline provider
prompt-forge usage [--json]                # per-model usage summary (unknown stays unknown)
prompt-forge config                        # effective configuration
prompt-forge models                        # installed Ollama models (never downloads)
prompt-forge doctor                        # node, baseUrl, Ollama, model, data dir
prompt-forge --help | --version
```

If the first argument is not a subcommand (`generate usage config models doctor help`), it is treated as `generate`. To generate text equal to a subcommand word, use `prompt-forge generate config`. Pass the request as ONE quoted argument (multiline is fine).

**Clipboard:** stdout is only the prompt, so `prompt-forge "..." | pbcopy` works; diagnostics stay on stderr (`2>/dev/null` to hide).

**Coding-agent shells** (e.g. `! prompt-forge "..."` in Claude Code): works only if the agent permits the executable and access to localhost Ollama; sandbox/enterprise restrictions are not bypassed.

**Data** (config, `usage.jsonl`) lives in `$PROMPTFORGE_HOME` or `~/Library/Application Support/PromptForge`, never in the current directory.

**Loopback only:** `baseUrl` must be `localhost`, `127.0.0.1` or `::1` (no credentials in the URL). Anything else is refused; there is no remote-inference authorization or bypass in this build. Override with `--base-url` or `PROMPTFORGE_BASE_URL`.

Manual real-model checklist: `docs/smoke-test-phase1a.md` (not yet executed).

The final prompt goes to stdout; progress, check warnings/errors and a footer (model, exact vs estimated tokens, duration, tokens/s) go to stderr. Exit codes: 0 ok, 2 usage, 3 generation failure, 130 cancelled (Ctrl-C).

Failures are never retried silently. On an interactive terminal you are asked `Retry once? [y/N]`; otherwise the exact rerun command (with `--call-id` / `--attempt-no`) is printed.

## Semantic generation, minimal rendering

The model owns exactly one thing: `{"intent", "enhanced_prompt", "critical_literals"}` (one of `IMPLEMENTATION`, `CODE_REVIEW`, `DEBUGGING`, `ARCHITECTURE`, `INFORMATION_RETRIEVAL`, `EXPLANATION`, `WRITING`, `PLANNING`, `GENERAL`). `enhanced_prompt` is natural-language instructions for the downstream assistant and **is the output**: no automatic headings per intent, no repeated objective/requirements, no verbatim original request, no truncation. The system prompt is a compact "prompt compiler" prompt (about 700 estimated tokens) in `src/domain/context-budget.ts` (`SYSTEM_RULES`) and `src/domain/schema.ts` (`SCHEMA_INSTRUCTIONS`).

Application-owned text is appended only when something is missing:

- **Safeguards** (short block): trusted built-in policies for the model's intent (retrieval: use available sources and say what is unavailable; review: read-only + evidence; implementation: no unverified test/measurement claims; others: no unsupported claims), request-driven protections (read-only review, investigate-only, "do not run tests") and your `--policy` items. Each is skipped when a key-phrase check finds it already represented in the prompt (heuristic, not semantic validation).
- **Additional requirements**: `--require` items not already present, verbatim.
- **Details from the request** / **Original request**: critical literals (ticket ids, paths, commands, numbers with units, "do not ..." sentences, extracted deterministically; model `critical_literals` only supplement them) that the prompt omitted are appended in their original wording; if more than two are missing the quoted original request is appended. A warning is printed on stderr.

Other behaviour:

- A missing or unsupported model intent never fails the generation: PromptForge falls back to a conservative pre-inference hint, else `GENERAL`, with a stderr warning. Exactly one model call is made per generation; never a second one.
- `--intent <name>` overrides the model (case-insensitive; legacy names map as before). Model intent (or the override) selects the safeguards; the pre-inference hint only gates knowledge injection.
- **Task-execution boundary**: a narrow, deterministic check rejects output that is obviously the deliverable instead of instructions (a finished letter/email with salutation and sign-off and no instructions; a response that is mostly code with no instructions; for retrieval, a status asserted as fact without a retrieval instruction, e.g. "MCROSS-118 is in progress with 3 of 5 child issues done"). On a violation generation **fails** (kind `task-executed`, exit 3, nothing on stdout, redacted diagnostics on stderr, usage recorded as `invalid`); there is no second call, and the usual explicit retry command is printed. Prompts that merely contain examples, quoted text or code snippets alongside instructions pass. This is a heuristic and will miss subtler cases.
- Length is informational only (`excessive-length` warning, never a failure, nothing is truncated).
- `--json` prints `modelOutput` as `{intent, enhanced_prompt, critical_literals}` and `prompt` as the final text; `--raw` prints the raw model JSON.

Manual real-model checks: `docs/smoke-test-semantic.md`. Behaviour of `qwen3:8b` with the new prompt is **unverified**.

## Configuration

Precedence: defaults < `<data dir>/config.json` < `PROMPTFORGE_*` env < CLI flags. Data dir: `PROMPTFORGE_HOME` or `~/Library/Application Support/PromptForge` (dir 0700, files 0600).

Defaults: provider `ollama`, model `qwen3:8b`, baseUrl `http://localhost:11434`, think false, stream true, keepAlive `2m`, temperature 0.2, numCtx 4096, numPredict 1024, timeoutMs 90000, maxConcurrent 1, knowledgeTopN 3, maxWords 1800, globalPolicies `[]`. Env names: `PROMPTFORGE_MODEL`, `_PROVIDER`, `_BASE_URL`, `_NUM_CTX`, `_NUM_PREDICT`, `_TIMEOUT_MS`, `_TEMPERATURE`, `_KEEP_ALIVE`, `_THINK`, `_STREAM`, `_KNOWLEDGE_TOP_N`, `_MAX_WORDS`.

## Development

```sh
npm test            # vitest, mocks only, no network
npm run typecheck
npm run eval        # fixtures through the mock provider (add `-- --provider ollama` for a real model, explicit only)
```

Architecture: `ui -> app -> domain + ports`; `adapters` implement ports; `composition` wires. See `docs/design.md`.

## Known limitations

- The Ollama adapter is tested only against mocked streams; it has not been run against a real Ollama.
- Knowledge matching is keyword-based (no embeddings); the checks (literal/policy presence, contradiction and task-execution boundary) are heuristics (regex/term overlap), not perfect semantic validation.
- Token counts are estimates (`chars/4`) unless the provider reports exact counts.
- No project/repo context, SQLite store, budgets, clipboard or export yet (later phases).
- Check errors are printed but do not change the exit code (exit 0 if a prompt was produced).
