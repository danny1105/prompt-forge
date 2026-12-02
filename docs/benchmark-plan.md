# PromptForge Benchmark Plan

## Harness (built in a later phase)
Proposed interface: `promptforge benchmark --models <list> --suite engineering --runs 3`.
Supports multiple models, fixtures, repeated runs, thinking on/off, cold/warm start, configurable context and output limits, persisted results.

## Fixtures
SMTP delivery retries, distributed rate limiting, cache invalidation, zero-downtime DB migration, auth token refresh, event-driven processing, concurrency, API design, simple UI change, ambiguous bug report, architecture review, security improvement, performance optimisation, prompt refinement, requirement conflicts.

## Metrics
Explicit requirement preservation, mandatory policy preservation, schema validity, unsupported claims, invented repo facts, invented mandatory requirements, technical-limitation recognition, acceptance-criteria quality, conciseness, latency, token use, generation speed, memory where observable, run-to-run consistency.

## Initial targets (not guarantees)
- 100% deterministic mandatory-policy preservation
- Zero invented verified repo facts
- >=95% schema validity
- >=90% explicit requirement preservation in model evaluation (app must detect omissions)
- Zero fabricated verification claims in accepted outputs
- Warm completion within 30s for ordinary prompts
- First token under 3s warm (aspirational)

## Method limits
Deterministic checks and manual rubrics only; no paid LLM judges. Subjective scores are not objective benchmarks.

## Hardware
Apple Silicon, 16 GB unified memory (user-verified). Agents' sandbox cannot reach Ollama, so real runs happen in the user's terminal. Hardware detection reports `Detected{value,source}` or unknown with methods tried.
