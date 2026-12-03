# PromptForge

A local-first CLI that turns an informal request into a structured prompt for a coding agent.

PromptForge **never edits your repo, never runs the generated prompt, and never launches an agent**. It makes one local model call per generation (Ollama by default). There is no cloud fallback, no model downloading and no model switching.

> **Status: Phase 1a.** The mock provider and Ollama adapter are implemented. The Ollama adapter has only been tested against mocked streams and is **not yet verified against a real model**.

## Contents

- [Quick start](#quick-start)
- [Usage](#usage)
- [How it works](#how-it-works)
- [Configuration](#configuration)
- [Development](#development)
- [Project layout](#project-layout)
- [Documentation](#documentation)
- [Known limitations](#known-limitations)

## Quick start

Requirements: Node 22+ and, for real generation, a local [Ollama](https://ollama.com) with a model already pulled (default `qwen3:8b`). The only runtime dependency is `zod`.

```sh
git clone https://github.com/danny1105/prompt-forge.git
cd prompt-forge
npm install
npm run build
npm link            # puts `prompt-forge` (alias `promptforge`) on your PATH
```

Try it offline with the scripted mock provider, then check your setup:

```sh
prompt-forge "Add retries to the weekly report email" --provider mock
prompt-forge doctor      # node, baseUrl, Ollama, model, data dir
```

`npm link` symlinks this checkout, so rebuilds are picked up automatically. Alternatively `npm install -g .` copies a snapshot; re-run it after each rebuild. Uninstall with `npm unlink -g prompt-forge`. If `which prompt-forge` finds nothing, make sure `$(npm prefix -g)/bin` is on your `PATH`.

## Usage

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

- If the first argument is not a subcommand (`generate usage config models doctor help`), it is treated as `generate`. To generate text equal to a subcommand word, use `prompt-forge generate config`.
- Pass the request as **one quoted argument** (multiline is fine).
- **Output:** the final prompt goes to stdout; progress, check warnings and a footer (model, exact vs estimated tokens, duration, tokens/s) go to stderr. So `prompt-forge "..." | pbcopy` copies only the prompt.
- **Exit codes:** `0` ok, `2` usage, `3` generation failure, `130` cancelled (Ctrl-C).
- **Retries:** failures are never retried silently. On an interactive terminal you are asked `Retry once? [y/N]`; otherwise the exact rerun command is printed.
- **Coding-agent shells** (e.g. `! prompt-forge "..."` in Claude Code) work only if the agent permits the executable and access to localhost Ollama.

## How it works

The model owns exactly one thing: `{"intent", "enhanced_prompt", "critical_literals", "constraints"}` (`constraints` is optional), where intent is one of `IMPLEMENTATION`, `CODE_REVIEW`, `DEBUGGING`, `ARCHITECTURE`, `INFORMATION_RETRIEVAL`, `EXPLANATION`, `WRITING`, `PLANNING`, `GENERAL`. `enhanced_prompt` is natural-language instructions for the downstream assistant and **is the output**. There are no per-intent headings, nothing is truncated, and the original request is not repeated.

Application-owned text is appended only when something is missing:

| Addition | When it is added |
| --- | --- |
| **Safeguards** | Built-in policies for the intent (e.g. review is read-only, no unverified test claims), request-driven protections ("do not run tests") and your `--policy` items. Skipped when a key-phrase check finds them already present. |
| **Additional requirements** | `--require` items not already in the prompt, verbatim. |
| **Details from the request** | Critical literals (ticket ids, paths, commands, numbers with units, "do not ..." sentences) that the prompt omitted. If more than two are missing, the quoted original request is appended. |

Other behaviour:

- A missing or unsupported intent never fails generation: it falls back to a conservative hint, else `GENERAL`, with a warning. One model call is made per generation on the normal path.
- **Semantic constraint validation:** the enhanced prompt is compared with the request (negations, `only`, limits, conditions, ordering, ownership such as "my private account", qualifiers, operations). A *critical* finding triggers one targeted correction call (`maxCorrections`); if that still fails, the **original request is printed unchanged** and stderr explains why (`ERROR [enhancement-rejected]`). Uncertain findings are warnings only. This is a heuristic, not proof of equivalence: see [`docs/semantic-validation.md`](docs/semantic-validation.md).
- `--intent <name>` overrides the model's intent.
- **Task-execution boundary:** a deterministic check rejects output that is obviously the deliverable instead of instructions (a finished email, mostly code, or a status asserted as fact). Generation then fails with kind `task-executed` (exit 3, nothing on stdout) and no second call is made. This is a heuristic and will miss subtler cases.
- Length is informational only (`excessive-length` warning).
- `--json` prints `modelOutput` and the final `prompt`; `--raw` prints the raw model JSON.

## Configuration

Precedence: defaults < `<data dir>/config.json` < `PROMPTFORGE_*` environment < CLI flags.

- **Data dir:** `$PROMPTFORGE_HOME`, else `~/Library/Application Support/PromptForge` (directory `0700`, files `0600`). Config and `usage.jsonl` live here, never in the current directory.
- **Loopback only:** `baseUrl` must be `localhost`, `127.0.0.1` or `::1`, with no credentials in the URL. Anything else is refused. Override with `--base-url` or `PROMPTFORGE_BASE_URL`.
- **Defaults:** provider `ollama`, model `qwen3:8b`, baseUrl `http://localhost:11434`, think `false`, stream `true`, keepAlive `2m`, temperature `0.2`, numCtx `4096`, numPredict `1024`, timeoutMs `90000`, maxConcurrent `1`, knowledgeTopN `3`, maxWords `1800`, constraintCheck `true`, maxCorrections `1`, globalPolicies `[]`.
- **Environment variables:** `PROMPTFORGE_MODEL`, `_PROVIDER`, `_BASE_URL`, `_NUM_CTX`, `_NUM_PREDICT`, `_TIMEOUT_MS`, `_TEMPERATURE`, `_KEEP_ALIVE`, `_THINK`, `_STREAM`, `_KNOWLEDGE_TOP_N`, `_MAX_WORDS`, `_CONSTRAINT_CHECK`, `_MAX_CORRECTIONS`.

Run `prompt-forge config` to see the effective values.

## Development

```sh
npm test            # vitest, mocks only, no network
npm run typecheck
npm run build
npm run eval        # fixtures through the mock provider
npm run eval -- --provider ollama   # real model; explicit opt-in only
npm run eval:semantic -- --provider ollama   # semantic-preservation dataset; add --dist <other build> to compare versions
```

## Project layout

```
src/
  ui/cli/        CLI entry point
  app/           generate and doctor services
  domain/        pure logic: intent, checks, literals, policy, rendering, schema
  ports/         model-provider and usage-recorder interfaces
  adapters/      Ollama and mock providers, JSONL usage recorder, knowledge loader
  config/        configuration loading
  composition/   dependency wiring
eval/            fixtures and runner
docs/            design, ADRs, security, smoke tests, benchmarks
test/            unit tests
```

Dependencies point down only: `ui -> app -> domain + ports`. `adapters` implement ports and `composition` wires them together.

## Documentation

- [`docs/design.md`](docs/design.md): design overview (partial recovery of the Phase 0 design)
- [`docs/adr/`](docs/adr): architecture decision records (ADR-001 to ADR-020)
- [`docs/semantic-validation.md`](docs/semantic-validation.md): constraint preservation, validation, correction, limitations, evaluation
- [`docs/security.md`](docs/security.md): security notes
- [`docs/implementation-plan.md`](docs/implementation-plan.md): phased plan
- [`docs/benchmark-plan.md`](docs/benchmark-plan.md) and [`docs/benchmark-results.md`](docs/benchmark-results.md)
- Manual real-model checklists: [`smoke-test-phase1a.md`](docs/smoke-test-phase1a.md), [`smoke-test-semantic.md`](docs/smoke-test-semantic.md), [`smoke-test-intent.md`](docs/smoke-test-intent.md) (not yet executed)

## Known limitations

- The Ollama adapter has not been run against a real Ollama.
- Knowledge matching is keyword-based (no embeddings). The checks (literal/policy presence, contradiction, task-execution boundary, semantic constraint validation) are heuristics, not semantic validation; see [`docs/semantic-validation.md`](docs/semantic-validation.md).
- Token counts are estimates (`chars/4`) unless the provider reports exact counts.
- No project/repo context, SQLite store, budgets, clipboard or export yet (later phases).
- Check errors are printed but do not change the exit code (exit 0 if a prompt was produced).

## License

Unlicensed. Private project (`"private": true` in `package.json`).
