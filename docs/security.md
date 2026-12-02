# PromptForge Security (threat -> mitigation)

| Threat | Mitigation |
|---|---|
| Path traversal | Resolve against root_realpath; `path.relative` must not start with `..` or be absolute; reject null bytes; globs on repo-relative paths. |
| Symlink escape | lstat each component, realpath re-check, open O_NOFOLLOW, fstat dev+ino compare, regular files only. Residual risk: hardlink to an outside file. |
| Secrets | Non-overridable denylist (`.env*` except `.example`, `*.pem`, `*.key`, `id_*`, `.npmrc`, `.netrc`, `.aws/`, `.ssh/`, `*.tfstate`, kubeconfig) plus content scanner (key shapes, PEM headers, JWTs, high-entropy `secret=` values). A file with a hit is excluded whole; a line in a doc becomes `[REDACTED:type]`. Same scan on user input and generated output before display/save/copy/export. The scanner can miss novel formats, so the denylist is primary. |
| Prompt injection | Model has no tools; repo content only in the nonce-fenced untrusted-data block, never the system message; model fills schema slots, code inserts policies and facts; post-check flags instruction-like text, URLs, unknown paths. |
| Logs | Single redacting logger; metadata only by default. |
| Keychain | SecretStore via `security` CLI; pass secrets via stdin not argv (UNVERIFIED); not needed until a credentialed adapter exists. |
| External disclosure | Branded AuthorizedRequest; scoped expiring grants (provider, model, project, data scope); audit_log; no fallback. |
| Read-only guarantee | RepoReader has no write API; git only via GitReader with read-only subcommand allowlist, `--no-optional-locks`, `-c core.fsmonitor=false -c core.hooksPath=/dev/null`, scrubbed env, timeout, output cap (fsmonitor behaviour UNVERIFIED on this git). |
| Generated prompts executed | Never executed. Sinks: terminal display, pbcopy via stdin, export files; terminal escapes stripped. |
| Telemetry | None; fetch only in provider adapters. |

## Verification
Unit tests, planted-secret fixtures, malicious `.git/config` fixture, import-boundary test.
