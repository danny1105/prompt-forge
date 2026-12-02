# Benchmark Results

**Caveat:** this is one manual, subjective, single-case evaluation by the user. It is not a controlled benchmark, and the timing comparison was not fully controlled.

## Task
Engineering prompt for weekly email report scheduling with SMTP failures, persistent retry state, SQLite, duplicate prevention, ambiguous SMTP outcomes, crashes, no extra infrastructure.

## Results
| Model / variant | Score | Notes |
|---|---|---|
| qwen2.5:7b, basic prompt | 6.5/10 | |
| qwen2.5:7b, improved prompt | 7.2/10 | |
| qwen3:8b, thinking | 7.8/10 | ~24 t/s in a separate test, 5.3 GB loaded |
| qwen3:8b, non-thinking | 7.6/10 | 24.34 t/s, 5.3 GB, 100% GPU, num_ctx 4096, total 19.636 s, 445 generated tokens, prompt eval 301 tokens at 253.81 t/s |
| qwen3:4b | 3/10 | 37.02 t/s, 2.9 GB, 100% GPU, num_ctx 4096, total 181.228 s, 6668 generated tokens |

## Qwen3 4B observed failures
Ignored requested format; produced Python code instead of a prompt; fabricated production testing claims and performance measurements; claimed non-existent tests; wrong implementation details; excessive reasoning. Thinking suppression may not have worked and the output cap may not have applied in that test. This does not show qwen3:4b is universally inferior.

## Recorded engineering lesson (evaluation fixture, not a product overfit)
SQLite transactions plus unique delivery IDs cannot guarantee exactly-once SMTP delivery, because the server may accept a message before the app records success. Prompts must distinguish confirmed transient failures, confirmed permanent failures and ambiguous outcomes, and must not treat every 4xx/5xx as ambiguous.

## Unverified
Memory pressure under concurrent dev workloads.
