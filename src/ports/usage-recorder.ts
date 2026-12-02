export type UsageStatus = 'ok' | 'failed' | 'cancelled' | 'timeout' | 'invalid';

export interface UsageRecord {
  callId: string;
  attemptNo: number;
  sessionId: string;
  provider: string;
  model: string;
  operation: string;
  status: UsageStatus;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  /** Always an estimate (ceil(chars/4)) of the prompt we sent. */
  contextTokensEstimated: number;
  totalDurationMs: number | null;
  loadDurationMs: number | null;
  promptEvalDurationMs: number | null;
  evalDurationMs: number | null;
  /** Diagnostic: suppressed thinking characters (null = none seen/unknown). */
  thinkingChars?: number | null;
  wallMs: number;
  ttftMs: number | null;
  generationTokensPerSec: number | null;
  costUsd: number | null;
  costBasis: 'local-free' | 'unknown';
  errorKind: string | null;
  createdAt: string;
}

export interface UsageRecorder {
  /** Returns false when (callId, attemptNo) already existed (duplicate ignored). */
  record(rec: UsageRecord): Promise<boolean>;
  readAll(): Promise<UsageRecord[]>;
}
