import { randomUUID } from 'node:crypto';
import type { ModelProvider, ProviderUsage, StreamErrorKind } from '../ports/model-provider.js';
import type { UsageRecord, UsageRecorder, UsageStatus } from '../ports/usage-recorder.js';
import type { Config } from '../config/config.js';
import { ENGINEERING_INTENTS, hintIntent, normalizeIntent, parseIntentOverride, type Intent } from '../domain/intent.js';
import { matchKnowledge } from '../domain/knowledge/match.js';
import type { KnowledgeEntry, KnowledgeMatch } from '../domain/knowledge/types.js';
import { applicablePolicies, mergePolicies, type PolicyRule } from '../domain/policy.js';
import { buildMetaPrompt, estimateTokens, tokenCount, type BudgetResult, type MetaPromptParts, type TokenCount } from '../domain/context-budget.js';
import { MAX_MODEL_CONSTRAINTS, MAX_MODEL_LITERALS, modelOutputJsonSchema, modelOutputSchema, type ModelOutput } from '../domain/schema.js';
import { collectLiterals, runChecks, type Issue } from '../domain/checks.js';
import { missingLiterals } from '../domain/literals.js';
import { criticalFindings, validateConstraints, type ConstraintFinding } from '../domain/constraints.js';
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
  /** Model calls made for this logical generation (1 on the normal path; 2+ only after a critical constraint violation). */
  modelCalls?: number;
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
      /** accepted: first output passed; corrected: fixed by a targeted correction call; rejected: original request returned unchanged. */
      enhancement: 'accepted' | 'corrected' | 'rejected';
      modelCalls: number;
      findings: ConstraintFinding[];
      /** One entry per model call: the enhanced prompt it produced and its critical finding kinds (evaluation/diagnostics). */
      rounds: Array<{ enhancedPrompt: string; critical: string[] }>;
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

interface OkCall {
  ok: true;
  raw: string;
  estIn: number;
  usage: ProviderUsage | null;
  ttftMs: number | null;
  meta: GenerateMeta;
  rawIntent: unknown;
  data: ModelOutput;
}
interface BadCall {
  ok: false;
  kind: FailureKind;
  message: string;
  raw: string;
  estIn: number;
  usage: ProviderUsage | null;
  ttftMs: number | null;
  meta: GenerateMeta;
}
const uncertainIssue = (f: ConstraintFinding): Issue => ({ severity: 'warning', code: 'possible-constraint-change', message: `${f.detail} (${f.kind}; heuristic, not confirmed) "${f.source.slice(0, 100)}"` });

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

  /** One logical generation: model call, validation, and (only on a CRITICAL constraint violation) bounded correction. */
  async attempt(callId: string, attemptNo: number, input: GenerateInput, opts: GenerateOptions = {}): Promise<GenerateResult> {
    const { provider, config } = this.deps;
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
    const parts: MetaPromptParts = {
      intent: override ?? hint ?? 'none',
      intentLocked: override !== null,
      userRequest: input.text,
      requires: input.requires,
      policies: mergedPolicies.filter((p) => p.scope !== 'hard').map((p) => p.text),
      knowledge: matches.map((m) => ({ entry: m.entry, score: m.score })),
      examples: [],
    };
    const limits = { numCtx: config.numCtx, numPredict: config.numPredict };
    const built = buildMetaPrompt(parts, limits);
    if (!built.ok) {
      return this.fail(callId, attemptNo, 'context-overflow', built.error, '', built.neededTokens, null, null, started, baseMeta());
    }

    let call = await this.callModel(built, opts, config.timeoutMs, baseMeta);
    if (!call.ok) return this.fail(callId, attemptNo, call.kind, call.message, call.raw, call.estIn, call.usage, call.ttftMs, started, call.meta);

    const metas: GenerateMeta[] = [call.meta];
    let record: (status: UsageStatus, errorKind: string | null) => Promise<UsageRecord> = (status, errorKind) => this.recordCall(callId, attemptNo, 'generate', status, errorKind, call as OkCall, started);
    let a = this.assess(call, input, override, hint, mergedPolicies);
    // Task-execution boundary: the model wrote the deliverable instead of instructions. Fail safely (no second call, nothing rendered).
    if (a.boundary) {
      await record('invalid', 'task-executed');
      return this.fail(callId, attemptNo, 'task-executed', `${a.boundary.message} No retry was made and nothing was printed to stdout.`, call.raw, call.estIn, call.usage, call.ttftMs, started, call.meta, false);
    }

    let critical = criticalFindings(a.findings);
    const rounds = [{ enhancedPrompt: a.output.enhanced_prompt, critical: critical.map((f) => f.kind) }];
    let modelCalls = 1;
    let enhancement: 'accepted' | 'corrected' | 'rejected' = 'accepted';
    let correctionNote = '';
    if (critical.length) {
      await record('invalid', 'constraint-violation');
      enhancement = 'rejected';
      for (let n = 1; n <= config.maxCorrections && critical.length; n++) {
        if (opts.signal?.aborted) break;
        const fixBuilt = buildMetaPrompt({ ...parts, correction: { previous: a.output.enhanced_prompt, problems: critical.slice(0, 6).map((f) => `[${f.kind}] "${f.source}": ${f.detail}`) } }, limits);
        if (!fixBuilt.ok) {
          correctionNote = ' The correction prompt did not fit the context budget.';
          break;
        }
        const next = await this.callModel(fixBuilt, opts, config.timeoutMs, baseMeta);
        modelCalls++;
        if (!next.ok) {
          await this.recordFailure(`${callId}:fix${n}`, attemptNo, next, started);
          metas.push(next.meta);
          if (next.kind === 'cancelled') return this.fail(callId, attemptNo, 'cancelled', 'Generation cancelled.', '', next.estIn, null, null, started, next.meta, false);
          correctionNote = ` The correction call failed (${next.kind}).`;
          break;
        }
        metas.push(next.meta);
        call = next;
        record = (status, errorKind) => this.recordCall(`${callId}:fix${n}`, attemptNo, 'correct', status, errorKind, next, started);
        a = this.assess(next, input, override, hint, mergedPolicies);
        if (a.boundary) {
          await record('invalid', 'task-executed');
          correctionNote = ' The correction was rejected: it performed the task instead of writing instructions.';
          break;
        }
        critical = criticalFindings(a.findings);
        rounds.push({ enhancedPrompt: a.output.enhanced_prompt, critical: critical.map((f) => f.kind) });
        if (!critical.length) {
          enhancement = 'corrected';
          break;
        }
        await record('invalid', 'constraint-violation');
      }
    }

    const meta = this.sumMeta(metas, started, modelCalls);
    if (enhancement === 'rejected') {
      // Never return a prompt with a known critical loss: the original request is returned UNCHANGED, with an explicit diagnostic.
      const why = critical.slice(0, 6).map((f) => `[${f.kind}] "${f.source}": ${f.detail}`).join(' | ');
      const issues: Issue[] = [
        { severity: 'error', code: 'enhancement-rejected', message: `Enhancement rejected after ${modelCalls} model call(s); the original request is returned unchanged. ${why}${correctionNote}` },
        ...a.issues.filter((i) => i.code !== 'missing-critical-literal'),
        ...a.findings.filter((f) => f.severity === 'uncertain').map(uncertainIssue),
      ];
      return {
        ok: true, callId, attemptNo, intent: a.intent, intentSource: a.intentSource, matches, policies: [], output: a.output, rawOutput: call.raw,
        rendered: input.text.endsWith('\n') ? input.text : `${input.text}\n`, issues, enhancement, modelCalls, findings: a.findings, rounds, meta,
      };
    }

    const issues = [...a.issues, ...a.findings.filter((f) => f.severity === 'uncertain').map(uncertainIssue)];
    if (enhancement === 'corrected') issues.push({ severity: 'warning', code: 'enhancement-corrected', message: `A constraint violation was detected and fixed by one targeted correction call (${modelCalls} model calls in total).` });
    // Omitted literals/constraints: append their original wording; several omissions -> the original request.
    const base = { originalRequest: input.text, output: a.output, intent: a.intent, requires: input.requires, policies: a.policies, facts: [] as string[] };
    let rendered = a.rendered;
    const missing = missingLiterals(collectLiterals(input.text, input.requires, a.output), rendered);
    if (missing.length) {
      // Only hard literals / prohibitions can trigger the heavy whole-request fallback; soft phrases use the lighter list.
      const whole = missing.filter((l) => l.kind === 'exact' || l.kind === 'loose' || l.hardMiss).length > 2;
      rendered = renderPrompt({ ...base, restore: missing.map((l) => l.text), includeOriginal: whole });
      issues.push({ severity: 'warning', code: whole ? 'original-request-appended' : 'literals-appended', message: whole ? 'Several literals/constraints were omitted; the original request was appended to the prompt as a fallback.' : 'A literal/constraint was omitted; its original wording was appended to the prompt.' });
    }
    const rec = await record('ok', null);
    const final: GenerateMeta = modelCalls === 1 ? { ...meta, wallMs: rec.wallMs, tokensPerSec: rec.generationTokensPerSec } : meta;
    return { ok: true, callId, attemptNo, intent: a.intent, intentSource: a.intentSource, matches, policies: a.policies, output: a.output, rawOutput: call.raw, rendered, issues, enhancement, modelCalls, findings: a.findings, rounds, meta: final };
  }

  /** One provider call + JSON/schema parsing. Pure with respect to usage recording (the caller records it). */
  private async callModel(built: Extract<BudgetResult, { ok: true }>, opts: GenerateOptions, timeoutMs: number, baseMeta: (over?: Partial<GenerateMeta>) => GenerateMeta): Promise<OkCall | BadCall> {
    const { provider, config } = this.deps;
    const callStart = this.now();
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
    }, timeoutMs);

    let raw = '';
    let usage: ProviderUsage | null = null;
    let ttftMs: number | null = null;
    let doneReason: 'stop' | 'length' | 'cancelled' | null = null;
    let streamError: { kind: StreamErrorKind; message: string } | null = null;
    try {
      for await (const ev of provider.generate(
        {
          callId: 'n/a',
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
      wallMs: this.now() - callStart,
    });
    const bad = (kind: FailureKind, message: string): BadCall => ({ ok: false, kind, message, raw, estIn, usage, ttftMs, meta });
    if (timedOut || streamError?.kind === 'timeout') return bad('timeout', `Generation timed out after ${timeoutMs} ms. No retry was made; limits were not raised.`);
    if (opts.signal?.aborted || doneReason === 'cancelled') return bad('cancelled', 'Generation cancelled.');
    if (streamError) return bad('provider-error', `${streamError.kind}: ${streamError.message}`);
    if (doneReason === null) return bad('provider-error', 'Provider stream ended without a done event.');
    if (doneReason === 'length') return bad('truncated', `Output was truncated at num_predict=${config.numPredict}; the JSON is incomplete. Limits were not raised automatically.`);

    let json: unknown;
    try {
      json = JSON.parse(stripFence(stripThinking(raw)));
    } catch {
      return bad('invalid-json', 'Model output was not valid JSON.');
    }
    // Lenient intent: a missing/odd value must not fail the response; it is resolved by assess().
    let rawIntent: unknown;
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      const { intent: ri, ...restJson } = json as Record<string, unknown>;
      rawIntent = ri;
      json = restJson;
    }
    const parsed = modelOutputSchema.safeParse(json);
    if (!parsed.success) {
      return bad('schema-invalid', `Model output did not match the schema: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
    }
    return { ok: true, raw, estIn, usage, ttftMs, meta, rawIntent, data: parsed.data };
  }

  /** Intent resolution, rendering and ALL deterministic validation for one model output (no I/O). */
  private assess(call: OkCall, input: GenerateInput, override: Intent | null, hint: Intent | null, mergedPolicies: PolicyRule[]) {
    const { config } = this.deps;
    const issues: Issue[] = [];
    const modelIntent = normalizeIntent(call.rawIntent);
    let intent: Intent;
    let intentSource: 'override' | 'model' | 'hint' | 'fallback';
    if (override) [intent, intentSource] = [override, 'override'];
    else if (modelIntent) [intent, intentSource] = [modelIntent, 'model'];
    else {
      [intent, intentSource] = hint ? [hint, 'hint'] : ['GENERAL', 'fallback'];
      issues.push({ severity: 'warning', code: 'intent-fallback', message: `Model intent ${call.rawIntent === undefined ? 'missing' : 'unsupported (' + safeDiagnostics(String(call.rawIntent), 40) + ')'}; using ${intent} (${hint ? 'pre-inference hint' : 'safe fallback'}). No second model call was made.` });
    }
    const output: ModelOutput = { ...call.data, intent, critical_literals: call.data.critical_literals.slice(0, MAX_MODEL_LITERALS), constraints: (call.data.constraints ?? []).slice(0, MAX_MODEL_CONSTRAINTS) };
    const policies = applicablePolicies(mergedPolicies, intent);
    const rendered = renderPrompt({ originalRequest: input.text, output, intent, requires: input.requires, policies, facts: [] });
    issues.push(...runChecks({ userText: input.text, requires: input.requires, output, rendered, policies, intent, maxWords: config.maxWords }));
    const boundary = issues.find((i) => i.code === 'deliverable-instead-of-instructions');
    // Compare the rendered prompt (model wording + deterministic safeguards/--require items, NOT restored literals) with the request:
    // restored original wording would hide a contradiction in the model's own text.
    const findings = config.constraintCheck && !boundary ? validateConstraints({ intent, request: [input.text, ...input.requires].join('\n'), enhanced: rendered, modelConstraints: output.constraints }) : [];
    return { output, intent, intentSource, policies, rendered, issues, boundary, findings };
  }

  private async recordCall(callId: string, attemptNo: number, operation: string, status: UsageStatus, errorKind: string | null, c: OkCall, started: number): Promise<UsageRecord> {
    const rec = this.buildRecord(callId, attemptNo, status, errorKind, c.estIn, c.usage, c.ttftMs, started, operation);
    await this.deps.recorder.record(rec);
    return rec;
  }

  private async recordFailure(callId: string, attemptNo: number, c: BadCall, started: number): Promise<void> {
    await this.deps.recorder.record(this.buildRecord(callId, attemptNo, STATUS_BY_FAILURE[c.kind], c.kind, c.estIn, c.usage, c.ttftMs, started, 'correct'));
  }

  /** Totals across the model calls of one logical generation (exact only when every call reported exact counts). */
  private sumMeta(metas: GenerateMeta[], started: number, modelCalls: number): GenerateMeta {
    const last = metas[metas.length - 1]!;
    const sum = (xs: Array<TokenCount | null>): TokenCount | null => {
      if (xs.some((x) => x === null)) return null;
      const t = xs as TokenCount[];
      return { value: t.reduce((n, x) => n + x.value, 0), basis: t.every((x) => x.basis === 'exact') ? 'exact' : 'estimated' };
    };
    const wallMs = this.now() - started;
    const out = sum(metas.map((m) => m.outputTokens));
    return { ...last, inputTokens: sum(metas.map((m) => m.inputTokens))!, outputTokens: out, wallMs, tokensPerSec: out && wallMs > 0 ? out.value / (wallMs / 1000) : last.tokensPerSec, modelCalls };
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
    record = true,
  ): Promise<GenerateResult> {
    const rec = this.buildRecord(callId, attemptNo, STATUS_BY_FAILURE[kind], kind, estIn, usage, ttftMs, started);
    if (record) await this.deps.recorder.record(rec);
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
    operation = 'generate',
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
      operation,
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
