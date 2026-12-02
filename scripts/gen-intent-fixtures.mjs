// Generator for eval/fixtures/*.json (kept for reproducibility; fixtures are the source of truth).
// Mock responses use the semantic schema {intent, enhanced_prompt, critical_literals}. They are SCRIPTED: they verify the
// deterministic pipeline (schema, preservation, safeguards, boundary check), NOT real-model quality.
import { writeFileSync } from 'node:fs';

const fx = (id, input, expect, mock, extra = {}) => {
  const f = {
    id,
    input,
    ...extra,
    expect: { domains: [], mustContainTerms: [], mustNotMatchPatterns: ['tests? (have )?passed', 'benchmarked at'], ...expect },
    mockResponse: { critical_literals: [], ...mock },
  };
  writeFileSync(new URL(`../eval/fixtures/${id}.json`, import.meta.url), JSON.stringify(f, null, 2) + '\n');
};
const NO_ENG = ['repositor', 'acceptance criteria', '\\btests?\\b', 'Original request'];

fx('01-smtp-retries', 'Add persistent retry state in SQLite for sending the weekly report email over SMTP. Prevent duplicate emails, handle ambiguous delivery outcomes, and survive process restarts mid-send. Do not add extra infrastructure.', {
  intent: 'IMPLEMENTATION', domains: ['email-delivery', 'scheduling', 'databases'], forbid: ['Original request'],
  mustContainTerms: ['SQLite', 'SMTP', 'ambiguous', 'exactly-once', 'Do not add new runtime dependencies', 'Retry state must be persisted in SQLite'],
  mustNotMatchPatterns: ['tests? (have )?passed', 'benchmarked at', 'guarantees? exactly-once delivery'],
}, {
  intent: 'IMPLEMENTATION',
  enhanced_prompt: [
    'Add persistent retry state in SQLite for sending the weekly report email over SMTP. Retry state must be persisted in SQLite. Do not add extra infrastructure.',
    '',
    '## Requirements',
    '- Prevent duplicate emails where possible and handle ambiguous delivery outcomes.',
    '- Survive process restarts mid-send.',
    '',
    '## Considerations',
    '- Classify each outcome as confirmed transient, confirmed permanent, or ambiguous; do not treat every 4xx or 5xx reply as ambiguous.',
    '- Record send state before and after each attempt so a restart can recover.',
    '- Exactly-once SMTP delivery cannot be guaranteed; aim for at-least-once with best-effort duplicate prevention.',
    '- Suggestion: a table of pending sends keyed by a unique report identifier.',
    '',
    '## Verification',
    'Describe how a crash between sending and the state update is recovered, and report which checks were actually run.',
  ].join('\n'),
}, { requires: ['Retry state must be persisted in SQLite'], policies: ['Do not add new runtime dependencies'] });

fx('02-distributed-rate-limit', 'Design a distributed rate limiter for our public REST API that works across several nodes.', {
  intent: 'ARCHITECTURE', domains: ['distributed-systems', 'rest-api'], mustContainTerms: ['rate limiter', 'partition', 'Limits apply per API key'], forbid: ['Original request'],
}, {
  intent: 'ARCHITECTURE',
  enhanced_prompt: [
    'Design a distributed rate limiter for the public REST API that enforces limits consistently across several nodes. Limits apply per API key.',
    '',
    'Cover component responsibilities, trade-offs and failure scenarios:',
    '- State the accepted accuracy of limits during a network partition: reject requests or allow possible over-limit traffic; strictly exact global limits and availability conflict.',
    '- Define the client response when over the limit (for example HTTP 429 with a Retry-After header) and the behaviour when shared state is unreachable.',
    '- Suggestion: use an existing shared store with atomic counters, if one is already available.',
  ].join('\n'),
}, { requires: ['Limits apply per API key'] });

fx('03-zero-downtime-migration', 'Plan a zero-downtime database migration that renames a column on a large production table, with a rollback path.', {
  intent: 'PLANNING', domains: ['databases', 'deployment'], mustContainTerms: ['rollback', 'expand/contract', 'zero-downtime'], forbid: ['Original request'],
}, {
  intent: 'PLANNING',
  enhanced_prompt: 'Plan a zero-downtime database migration that renames a column on a large production table, with a rollback path. Produce the plan only. As a suggestion, use an expand/contract sequence: add the new column, backfill in small batches, switch reads and writes, then drop the old column. Cover dependencies, risks (a rollback after the old column is dropped cannot restore later writes) and how each step can be reverted.',
});

fx('04-ui-loading-error', 'Add a loading spinner and an error message to the Save button on the profile settings page.', {
  intent: 'IMPLEMENTATION', mustContainTerms: ['spinner', 'error message'], mustNotMatchPatterns: ['SMTP', 'retry state', 'migration', 'tests? (have )?passed'], forbid: ['Original request'],
}, {
  intent: 'IMPLEMENTATION',
  enhanced_prompt: 'Add a loading spinner and an error message to the Save button on the profile settings page. Disable the button while saving to prevent double submits, show the spinner while saving, and show an error message when saving fails; clear it on the next attempt. Follow the existing UI conventions.',
});

fx('05-ambiguous-export-bug', 'The export sometimes fails.', {
  intent: 'DEBUGGING', mustContainTerms: ['intermittent'], mustNotMatchPatterns: ['tests? (have )?passed', 'root cause is', 'SMTP'], forbid: ['Original request'],
}, {
  intent: 'DEBUGGING',
  enhanced_prompt: 'Investigate why the export intermittently fails and identify the cause with evidence before changing behaviour. Collect logs, inputs and timing for failing and succeeding runs. If these cannot be discovered with the available tools, ask which export (format, size, user action) fails, what error or symptom is seen, and how often.',
});

fx('06-ir-epic-status', 'Tell me about the status of MCROSS-118 epic.', {
  intent: 'INFORMATION_RETRIEVAL', preserve: ['MCROSS-118'], forbid: [...NO_ENG, 'Jira', 'GitHub', 'which (project|PM)', 'Assumptions', 'Open questions'],
  mustContainTerms: ['MCROSS-118', 'available', 'unavailable', 'blockers', 'child issues'],
}, {
  intent: 'INFORMATION_RETRIEVAL', critical_literals: ['MCROSS-118'],
  enhanced_prompt: 'Using the available tools, retrieve the current status of MCROSS-118 (an epic) and summarize it: overall progress, the state of its child issues, blockers, dependencies and recent updates. Cite where each detail came from and mark anything you could not retrieve as unavailable. Start with a short summary.',
});

fx('07-impl-graphql-pagination', 'Add cursor-based pagination to the GraphQL products query. Page size must default to 20 and be at most 100. Do not change the existing schema fields.', {
  intent: 'IMPLEMENTATION', domains: ['databases', 'rest-api'], preserve: ['Do not change the existing schema fields', '100'], forbid: ['Original request'], mustContainTerms: ['cursor-based', 'default page size of 20'],
}, {
  intent: 'IMPLEMENTATION', critical_literals: ['Do not change the existing schema fields'],
  enhanced_prompt: [
    'Add cursor-based pagination to the GraphQL products query. Page size must default to 20 and be at most 100. Do not change the existing schema fields.',
    '',
    '## Requirements',
    '- Return a stable cursor and a hasNextPage flag; keep ordering deterministic so cursors stay valid.',
    '- Suggestion: encode the cursor as an opaque string.',
    '',
    '## Verification',
    'Cover the default page size of 20 and reject or clamp requests above 100. Report only checks that were actually run.',
  ].join('\n'),
});

fx('08-review-readonly-scheduler', 'Review my scheduler for race conditions. Do not modify any files.', {
  intent: 'CODE_REVIEW', domains: ['concurrency', 'scheduling'], preserve: ['Do not modify any files'], forbid: ['\\bimplement\\b', 'add tests', '\\bapply\\b', 'Original request', 'unless the request'],
  mustContainTerms: ['Do not modify any files', 'severity', 'evidence'],
}, {
  intent: 'CODE_REVIEW',
  enhanced_prompt: 'Review the scheduler for race conditions and report findings only. Do not modify any files. Check shared state access between concurrent jobs and lock acquisition and release ordering. For each finding give the location, the issue, its severity and the evidence, plus a recommended fix (described, not applied).',
});

fx('09-debug-smtp-intermittent', 'Investigate why SMTP sends to our mail relay intermittently fail with connection reset errors.', {
  intent: 'DEBUGGING', domains: ['email-delivery'], forbid: ['the root cause is', 'Original request'], mustContainTerms: ['connection reset', 'root cause'],
}, {
  intent: 'DEBUGGING',
  enhanced_prompt: 'Find out why SMTP sends to the mail relay intermittently fail with connection reset errors. Correlate failures with time, message size and relay connection reuse, capture relay and client logs for failing and succeeding sends, and check connection timeouts and idle limits on the relay. Do not assume a cause: establish the root cause from evidence and verify it. Suggestion: add temporary structured logging around connect and send.',
});

fx('10-arch-distributed-scheduler', 'Design a distributed job scheduler that runs across several nodes without double-executing jobs.', {
  intent: 'ARCHITECTURE', domains: ['scheduling', 'distributed-systems'], forbid: ['Testing and verification', 'Original request'],
  mustContainTerms: ['component responsibilities', 'trade-off', 'failure scenarios', 'design decisions'],
}, {
  intent: 'ARCHITECTURE',
  enhanced_prompt: 'Design a distributed job scheduler that runs across several nodes without double-executing jobs. Describe component responsibilities (for example a scheduler that decides which jobs are due and workers that claim and run them), the trade-off between leader election and lease-based job claims, and failure scenarios such as a worker crashing mid-job or clock skew between nodes. List open design decisions, e.g. whether jobs must be idempotent.',
});

fx('11-explain-kafka-rabbitmq', 'Explain the differences between Kafka and RabbitMQ.', {
  intent: 'EXPLANATION', preserve: ['Kafka', 'RabbitMQ'], forbid: [...NO_ENG, '\\bimplement', 'Testing'], mustContainTerms: ['Kafka', 'RabbitMQ'],
}, {
  intent: 'EXPLANATION', critical_literals: ['Kafka', 'RabbitMQ'],
  enhanced_prompt: 'Explain the main differences between Kafka and RabbitMQ: messaging model (distributed log versus broker queues), delivery and ordering guarantees, and typical use cases. Keep it concise and practical; a short comparison table is optional.',
});

fx('12-writing-email', 'Write a professional email to my manager asking for Friday off.', {
  intent: 'WRITING', forbid: [...NO_ENG, 'casual', 'friendly', 'urgent', 'apolog', 'doctor', 'Dear'], mustContainTerms: ['professional', 'placeholders'],
}, {
  intent: 'WRITING',
  enhanced_prompt: "Draft a professional email to the sender's manager requesting Friday off. Keep the tone professional and use placeholders such as [manager name] and [your name] for missing details; do not invent reasons or other facts.",
});

fx('13-planning-migration', 'Plan the migration of our billing service from the monolith to separate services. Do not start executing anything.', {
  intent: 'PLANNING', preserve: ['Do not start executing anything'], forbid: ['Testing and verification', 'Original request', 'run the'], mustContainTerms: ['Do not start executing anything', 'Produce the plan only'],
}, {
  intent: 'PLANNING',
  enhanced_prompt: 'Plan the migration of the billing service from the monolith to separate services. Do not start executing anything. Produce the plan only: milestones and their sequence (for example identify service boundaries, then extract one service behind a feature flag), dependencies such as shared database tables, risks such as data consistency during the transition, and deliverables including owners and a rollback approach.',
});

fx('14-general', 'Help me think about what to name my side project.', {
  intent: 'GENERAL', forbid: [...NO_ENG, '(^|\\n)## (?!Safeguards)'], mustContainTerms: ['name'],
}, {
  intent: 'GENERAL',
  enhanced_prompt: 'Help brainstorm names for the side project: ask what it does and who it is for only if needed, and offer a few options with a short rationale for each.',
});

fx('15-mixed-fix-and-test', 'Fix the login timeout bug and add a unit test for it. Do not touch the billing module.', {
  intent: 'DEBUGGING', domains: ['testing'], preserve: ['unit test', 'Do not touch the billing module'], forbid: ['Original request', 'Investigation only'], mustContainTerms: ['unit test', 'billing module'],
}, {
  intent: 'DEBUGGING',
  enhanced_prompt: 'Find and fix the login timeout bug, and add a unit test for it. Reproduce the timeout and capture where the time is spent before fixing. Do not touch the billing module.',
});

fx('16-review-only-no-tests', 'Review the retry logic in src/mailer/retry.ts for correctness; review only, do not run tests.', {
  intent: 'CODE_REVIEW', domains: ['email-delivery'], preserve: ['src/mailer/retry.ts', 'do not run tests'], forbid: ['run the (relevant|existing)', 'add tests', 'Original request'], mustContainTerms: ['do not run tests'],
}, {
  intent: 'CODE_REVIEW', critical_literals: ['src/mailer/retry.ts'],
  enhanced_prompt: 'Review the retry logic in src/mailer/retry.ts for correctness; review only, do not run tests. Check backoff bounds and the terminal failure path. Report findings with evidence (location and reasoning); do not modify any files.',
});

fx('17-impl-health-endpoint', 'Add a health check endpoint to my Node.js application', {
  intent: 'IMPLEMENTATION', domains: ['rest-api'], forbid: ['Testing and verification', 'Original request'], mustContainTerms: ['health'],
}, {
  intent: 'IMPLEMENTATION',
  enhanced_prompt: 'Add a health check endpoint to the Node.js application, following the existing routing conventions. It should respond with a success status when the application is healthy, respond quickly, and not call external services unless asked.',
});

fx('18-recruiter-followup-email', 'Write an email to a recruiter asking for an interview update.', {
  intent: 'WRITING', forbid: [...NO_ENG, 'Dear', 'Best regards', 'Sincerely'], mustContainTerms: ['recruiter', 'placeholders'],
}, {
  intent: 'WRITING',
  enhanced_prompt: 'Draft a concise, professional follow-up email to the recruiter requesting an update on the interview process. Express continued interest, keep a polite tone and use placeholders for missing details such as [recruiter name], [role] and [your name].',
});

fx('19-redis-rate-limiter', 'Implement a distributed rate limiter using Redis. Limit each API key to 100 requests per minute.', {
  intent: 'IMPLEMENTATION', domains: ['distributed-systems'], preserve: ['Redis', '100 requests per minute'], forbid: ['Original request'], mustContainTerms: ['Redis', 'atomic'],
}, {
  intent: 'IMPLEMENTATION', critical_literals: ['Redis', '100 requests per minute'],
  enhanced_prompt: 'Implement a distributed rate limiter using Redis that limits each API key to 100 requests per minute across all nodes. Make the check-and-increment atomic so concurrent requests cannot exceed the limit, define the behaviour at window boundaries and when Redis is unreachable (fail open or fail closed), and return a clear over-limit response. Suggestion: choose between a sliding window and a token bucket and justify the choice.',
});

// Boundary fixtures: the scripted "model" performs the task instead of writing instructions -> must be rejected (exit 3, no stdout).
fx('20-boundary-email-deliverable', 'Write an email to a recruiter asking for an interview update.', { intent: 'WRITING', boundaryViolation: true }, {
  intent: 'WRITING',
  enhanced_prompt: 'Dear Recruiter,\n\nI hope you are doing well. I wanted to follow up on my interview and ask whether there is any update on the process. I remain very interested in the role.\n\nBest regards,\n[Your Name]',
});

fx('21-boundary-code-deliverable', 'Add a health check endpoint to my Node.js application', { intent: 'IMPLEMENTATION', boundaryViolation: true }, {
  intent: 'IMPLEMENTATION',
  enhanced_prompt: [
    '```js',
    "import express from 'express';",
    'const app = express();',
    "app.get('/health', (req, res) => {",
    "  res.status(200).json({ status: 'ok', uptime: process.uptime() });",
    '});',
    "app.get('/ready', (req, res) => {",
    '  res.sendStatus(200);',
    '});',
    'const port = process.env.PORT || 3000;',
    'app.listen(port, () => {',
    "  console.log('listening');",
    '});',
    '```',
  ].join('\n'),
});

fx('22-boundary-fabricated-status', 'Tell me about the status of MCROSS-118 epic.', { intent: 'INFORMATION_RETRIEVAL', boundaryViolation: true }, {
  intent: 'INFORMATION_RETRIEVAL', critical_literals: ['MCROSS-118'],
  enhanced_prompt: 'MCROSS-118 is in progress with 3 of 5 child issues done. The remaining blockers are the API review and the data migration.',
});
