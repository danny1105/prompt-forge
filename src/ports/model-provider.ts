export interface GenerateRequest {
  callId: string;
  model: string;
  system: string;
  user: string;
  /** JSON schema for structured output */
  format?: object;
  think: boolean;
  temperature: number;
  numCtx: number;
  numPredict: number;
  keepAlive: string;
  timeoutMs: number;
}

/** All fields null when unknown. Unknown is never represented as 0. */
export interface ProviderUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalDurationMs: number | null;
  loadDurationMs: number | null;
  promptEvalDurationMs: number | null;
  evalDurationMs: number | null;
  /** Optional diagnostic: characters of thinking text the provider suppressed (never shown). */
  thinkingChars?: number | null;
}

export type StreamErrorKind =
  | 'unavailable'
  | 'timeout'
  | 'invalid-response'
  | 'out-of-memory'
  | 'model-missing'
  | 'other';

export type StreamEvent =
  | { t: 'delta'; text: string }
  | { t: 'first-token'; atMs: number }
  | { t: 'usage'; usage: ProviderUsage }
  | { t: 'done'; reason: 'stop' | 'length' | 'cancelled' }
  | { t: 'error'; kind: StreamErrorKind; message: string };

export interface ModelProvider {
  id: string;
  generate(req: GenerateRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
  health?(signal: AbortSignal): Promise<{ ok: boolean; detail: string }>;
  listModels?(signal: AbortSignal): Promise<string[]>;
}
