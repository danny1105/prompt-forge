import { randomUUID } from 'node:crypto';
import type { ModelProvider, ProviderUsage, StreamErrorKind } from '../ports/model-provider.js';
import type { UsageRecord, UsageRecorder, UsageStatus } from '../ports/usage-recorder.js';
import type { Config } from '../config/config.js';
import { ENGINEERING_INTENTS, hintIntent, normalizeIntent, parseIntentOverride, type Intent } from '../domain/intent.js';
import { matchKnowledge } from '../domain/knowledge/match.js';
import type { KnowledgeEntry, KnowledgeMatch } from '../domain/knowledge/types.js';
import { applicablePolicies, mergePolicies, type PolicyRule } from '../domain/policy.js';
import { buildMetaPrompt, estimateTokens, tokenCount, type TokenCount } from '../domain/context-budget.js';
import { MAX_MODEL_LITERALS, modelOutputJsonSchema, modelOutputSchema, type ModelOutput } from '../domain/schema.js';
import { collectLiterals, runChecks, type Issue } from '../domain/checks.js';
import { missingLiterals } from '../domain/literals.js';
import { renderPrompt } from '../domain/render.js';
import { safeDiagnostics } from '../domain/text.js';

export interface GenerateInput {
  text: string;
  requires: string[];
  policies: string[];
  intent?: string;
}

export interface GenerateOptions {
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}

export type FailureKind =
  | 'context-overflow'
  | 'invalid-json'
  | 'schema-invalid'
  | 'task-executed'
  | 'truncated'
  | 'timeout'
  | 'cancelled'
  | 'provider-error'
  | 'bad-input';

export interface GenerateMeta {
  provider: string;
  model: string;
  inputTokens: TokenCount;
  outputTokens: TokenCount | null;
  wallMs: number;
  tokensPerSec: number | null;
  /** Thinking text suppressed by the provider (diagnostic; never shown). */
  thinkingChars?: number | null;
}

export type GenerateResult =
  | {
      ok: true;
      callId: string;
      attemptNo: number;
      intent: Intent;
      intentSource: 'override' | 'model' | 'hint' | 'fallback';
      matches: KnowledgeMatch[];
      policies: PolicyRule[];
      output: ModelOutput;
      rawOutput: string;
      rendered: string;
      issues: Issue[];
      meta: GenerateMeta;
    }
  | {
      ok: false;
      callId: string;
      attemptNo: number;
      kind: FailureKind;
      message: string;
      /** First 500 chars of raw output, redacted. */
      diagnostics: string;
      /** Failed/truncated/invalid attempts can be retried only by explicit user action. */
      retryable: boolean;
      meta: GenerateMeta;
    };

export interface GenerateServiceDeps {
  provider: ModelProvider;
  recorder: UsageRecorder;
  config: Config;
  knowledge: KnowledgeEntry[];
  sessionId?: string;
  now?: () => number;
}

const STATUS_BY_FAILURE: Record<FailureKind, UsageStatus> = {
  'context-overflow': 'failed',
  'invalid-json': 'invalid',
  'schema-invalid': 'invalid',
  'task-executed': 'invalid',
  truncated: 'invalid',
  timeout: 'timeout',
  cancelled: 'cancelled',
  'provider-error': 'failed',
  'bad-input': 'failed',
};

const STRONG_KNOWLEDGE_SCORE = 4;

const stripThinking = (s: string) => s.replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').trim();
const stripFence = (s: string) => {
  const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(s.trim());
  return m?.[1] ?? s.trim();
};

export class GenerateService {
  private readonly sessionId: string;
  private readonly now: () => number;

  constructor(private readonly deps: GenerateServiceDeps) {
    this.sessionId = deps.sessionId ?? randomUUID();
    this.now = deps.now ?? Date.now;
  }

  /** New logical call, attempt 1. Never retries by itself. */
  generate(input: GenerateInput, opts: GenerateOptions = {}): Promise<GenerateResult> {
    return this.attempt(randomUUID(), 1, input, opts);
  }

  /** One provider call. A user-approved retry reuses callId with attemptNo + 1. */
  async attempt(callId: string, attemptNo: number, input: GenerateInput, opts: GenerateOptions = {}): Promise<GenerateResult> {
    const { provider, recorder, config } = this.deps;
    const started = this.now();
    const userAll = [input.text, ...input.requires].join('\n');
    const baseMeta = (over: Partial<GenerateMeta> = {}): GenerateMeta => ({
      provider: provider.id,
      model: config.model,
      inputTokens: { value: 0, basis: 'estimated' },
      outputTokens: null,
      wallMs: this.now() - started,
      tokensPerSec: null,
      ...over,
    });

    let override: Intent | null = null;
    try {
      if (input.intent) override = parseIntentOverride(input.intent);
    } catch (e) {
      return this.fail(callId, attemptNo, 'bad-input', (e as Error).message, '', 0, null, null, started, baseMeta());
    }
    // Pre-inference hint: NOT authoritative; it only limits knowledge injection and is the parse fallback.
    const hint = hintIntent(input.text);
    const gate = override ?? hint;
    const matches = matchKnowledge(userAll, this.deps.knowledge, config.knowledgeTopN).filter((m) => (gate && ENGINEERING_INTENTS.has(gate)) || m.score >= STRONG_KNOWLEDGE_SCORE);
    const mergedPolicies = mergePolicies({ global: config.globalPolicies, cli: input.policies });
    const built = buildMetaPrompt(
      {
        intent: override ?? hint ?? 'none',
        intentLocked: override !== null,
        userRequest: input.text,
        requires: input.requires,
        policies: mergedPolicies.filter((p) => p.scope !== 'hard').map((p) => p.text),
        knowledge: matches.map((m) => ({ entry: m.entry, score: m.score })),
        examples: [],
      },
      { numCtx: config.numCtx, numPredict: config.numPredict },
    );
    if (!built.ok) {
      return this.fail(callId, attemptNo, 'context-overflow', built.error, '', built.neededTokens, null, null, started, baseMeta());
    }
    const estIn = built.estimatedTokens.value;

    // Abort wiring: external signal + our own timeout.
    const ac = new AbortController();
    let timedOut = false;
    const onExternal = () => ac.abort();
    if (opts.signal?.aborted) ac.abort();
    else opts.signal?.addEventListener('abort', onExternal, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, config.timeoutMs);

    let raw = '';
    let usage: ProviderUsage | null = null;
    let ttftMs: number | null = null;
    let doneReason: 'stop' | 'length' | 'cancelled' | null = null;
    let streamError: { kind: StreamErrorKind; message: string } | null = null;
    try {
      for await (const ev of provider.generate(
        {
          callId,
          model: config.model,
          system: built.system,
          user: built.user,
          format: modelOutputJsonSchema,
          think: config.think,
          temperature: config.temperature,
          numCtx: config.numCtx,
          numPredict: config.numPredict,
          keepAlive: config.keepAlive,
          timeoutMs: config.timeoutMs,
        },
        ac.signal,
      )) {
        if (ev.t === 'delta') {
          raw += ev.text;
          opts.onDelta?.(ev.text);
        } else if (ev.t === 'first-token') ttftMs = ev.atMs;
        else if (ev.t === 'usage') usage = ev.usage;
        else if (ev.t === 'done') doneReason = ev.reason;
        else if (ev.t === 'error') streamError = { kind: ev.kind, message: ev.message };
      }
    } catch (e) {
      streamError = { kind: 'other', message: e instanceof Error ? e.message : String(e) };
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onExternal);
    }

    const outTok = tokenCount(usage?.outputTokens, raw);
    const inTok = tokenCount(usage?.inputTokens, '');
    const meta = baseMeta({
      inputTokens: typeof usage?.inputTokens === 'number' ? inTok : { value: estIn, basis: 'estimated' },
      outputTokens: usage ? outTok : null,
      thinkingChars: usage?.thinkingChars ?? null,
    });
    const fail = (kind: FailureKind, message: string) =>
      this.fail(callId, attemptNo, kind, message, raw, estIn, usage, ttftMs, started, meta);

    if (timedOut || streamError?.kind === 'timeout') return fail('timeout', `Generation timed out after ${config.timeoutMs} ms. No retry was made; limits were not raised.`);
    if (opts.signal?.aborted || doneReason === 'cancelled') return fail('cancelled', 'Generation cancelled.');
    if (streamError) return fail('provider-error', `${streamError.kind}: ${streamError.message}`);
    if (doneReason === null) return fail('provider-error', 'Provider stream ended without a done event.');
    if (doneReason === 'length') {
      return fail('truncated', `Output was truncated at num_predict=${config.numPredict}; the JSON is incomplete. Limits were not raised automatically.`);
    }

    let json: unknown;
    try {
      json = JSON.parse(stripFence(stripThinking(raw)));
    } catch {
      return fail('invalid-json', 'Model output was not valid JSON.');
    }
    // Lenient intent: a missing/odd value must not fail the response; it is resolved below.
    let rawIntent: unknown;
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      const { intent: ri, ...restJson } = json as Record<string, unknown>;
      rawIntent = ri;
      json = restJson;
    }
    const parsed = modelOutputSchema.safeParse(json);
    if (!parsed.success) {
      return fail('schema-invalid', `Model output did not match the schema: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
    }

    const issues: Issue[] = [];
    const modelIntent = normalizeIntent(rawIntent);
    let intent: Intent;
    let intentSource: 'override' | 'model' | 'hint' | 'fallback';
    if (override) [intent, intentSource] = [override, 'override'];
    else if (modelIntent) [intent, intentSource] = [modelIntent, 'model'];
    else {
      [intent, intentSource] = hint ? [hint, 'hint'] : ['GENERAL', 'fallback'];
      issues.push({ severity: 'warning', code: 'intent-fallback', message: `Model intent ${rawIntent === undefined ? 'missing' : 'unsupported (' + safeDiagnostics(String(rawIntent), 40) + ')'}; using ${intent} (${hint ? 'pre-inference hint' : 'safe fallback'}). No second model call was made.` });
    }
    const output: ModelOutput = { ...parsed.data, intent, critical_literals: parsed.data.critical_literals.slice(0, MAX_MODEL_LITERALS) };
    const policies = applicablePolicies(mergedPolicies, intent);
    const base = { originalRequest: input.text, output, intent, requires: input.requires, policies, facts: [] as string[] };
    let rendered = renderPrompt(base);
    issues.push(...runChecks({ userText: input.text, requires: input.requires, output, rendered, policies, intent, maxWords: config.maxWords }));
    // Task-execution boundary: the model wrote the deliverable instead of instructions. Fail safely (no second call, nothing rendered).
    const boundary = issues.find((i) => i.code === 'deliverable-instead-of-instructions');
    if (boundary) return fail('task-executed', `${boundary.message} No retry was made and nothing was printed to stdout.`);
    // Omitted literals/constraints: append their original wording; several omissions -> the original request.
    const missing = missingLiterals(collectLiterals(input.text, input.requires, output), rendered);
    if (missing.length) {
      // Only hard literals / prohibitions can trigger the heavy whole-request fallback; soft phrases use the lighter list.
      const whole = missing.filter((l) => l.kind === 'exact' || l.kind === 'loose' || l.hardMiss).length > 2;
      rendered = renderPrompt({ ...base, restore: missing.map((l) => l.text), includeOriginal: whole });
      issues.push({ severity: 'warning', code: whole ? 'original-request-appended' : 'literals-appended', message: whole ? 'Several literals/constraints were omitted; the original request was appended to the prompt as a fallback.' : 'A literal/constraint was omitted; its original wording was appended to the prompt.' });
    }
    const rec = this.buildRecord(callId, attemptNo, 'ok', null, estIn, usage, ttftMs, started);
    await this.deps.recorder.record(rec);
    return {
      ok: true,
      callId,
      attemptNo,
      intent,
      intentSource,
      matches,
      policies,
      output,
      rawOutput: raw,
      rendered,
      issues,
      meta: { ...meta, wallMs: rec.wallMs, tokensPerSec: rec.generationTokensPerSec },
    };
  }

  private async fail(
    callId: string,
    attemptNo: number,
    kind: FailureKind,
    message: string,
    raw: string,
    estIn: number,
    usage: ProviderUsage | null,
    ttftMs: number | null,
    started: number,
    meta: GenerateMeta,
  ): Promise<GenerateResult> {
    const rec = this.buildRecord(callId, attemptNo, STATUS_BY_FAILURE[kind], kind, estIn, usage, ttftMs, started);
    await this.deps.recorder.record(rec);
    return {
      ok: false,
      callId,
      attemptNo,
      kind,
      message,
      diagnostics: safeDiagnostics(raw),
      retryable: kind !== 'cancelled' && kind !== 'bad-input' && kind !== 'context-overflow',
      meta: { ...meta, wallMs: rec.wallMs, tokensPerSec: rec.generationTokensPerSec },
    };
  }

  private buildRecord(
    callId: string,
    attemptNo: number,
    status: UsageStatus,
    errorKind: string | null,
    estIn: number,
    usage: ProviderUsage | null,
    ttftMs: number | null,
    started: number,
  ): UsageRecord {
    const { provider, config } = this.deps;
    const out = usage?.outputTokens ?? null;
    const evalMs = usage?.evalDurationMs ?? null;
    const local = provider.id === 'ollama';
    return {
      callId,
      attemptNo,
      sessionId: this.sessionId,
      provider: provider.id,
      model: config.model,
      operation: 'generate',
      status,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: out,
      reasoningTokens: usage?.reasoningTokens ?? null,
      contextTokensEstimated: estIn,
      totalDurationMs: usage?.totalDurationMs ?? null,
      loadDurationMs: usage?.loadDurationMs ?? null,
      promptEvalDurationMs: usage?.promptEvalDurationMs ?? null,
      evalDurationMs: evalMs,
      thinkingChars: usage?.thinkingChars ?? null,
      wallMs: this.now() - started,
      ttftMs,
      generationTokensPerSec: out !== null && evalMs !== null && evalMs > 0 ? out / (evalMs / 1000) : null,
      costUsd: local ? 0 : null,
      costBasis: local ? 'local-free' : 'unknown',
      errorKind,
      createdAt: new Date(this.now()).toISOString(),
    };
  }
}

export { estimateTokens };
