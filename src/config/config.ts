import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const configSchema = z.object({
  provider: z.string().min(1).default('ollama'),
  model: z.string().min(1).default('qwen3:8b'),
  baseUrl: z.string().url().default('http://localhost:11434'),
  think: z.boolean().default(false),
  stream: z.boolean().default(true),
  keepAlive: z.string().default('2m'),
  temperature: z.number().min(0).max(2).default(0.2),
  numCtx: z.number().int().positive().default(4096),
  numPredict: z.number().int().positive().default(1024),
  timeoutMs: z.number().int().positive().default(90000),
  maxConcurrent: z.number().int().positive().default(1),
  globalPolicies: z.array(z.string()).default([]),
  knowledgeTopN: z.number().int().min(0).default(3),
  maxWords: z.number().int().positive().default(1800),
  /** Semantic constraint validation of the enhanced prompt against the request (deterministic, no model call). */
  constraintCheck: z.boolean().default(true),
  /** Max extra model calls to correct a CRITICAL constraint violation (0 = none: fall back to the original request). */
  maxCorrections: z.number().int().min(0).max(2).default(1),
});

export type Config = z.infer<typeof configSchema>;
export const defaultConfig: Config = configSchema.parse({});

const bool = (v: string) => /^(1|true|yes|on)$/i.test(v);
const num = (v: string) => Number(v);

const ENV_MAP: Record<string, [keyof Config, (v: string) => unknown]> = {
  PROMPTFORGE_PROVIDER: ['provider', String],
  PROMPTFORGE_MODEL: ['model', String],
  PROMPTFORGE_BASE_URL: ['baseUrl', String],
  PROMPTFORGE_THINK: ['think', bool],
  PROMPTFORGE_STREAM: ['stream', bool],
  PROMPTFORGE_KEEP_ALIVE: ['keepAlive', String],
  PROMPTFORGE_TEMPERATURE: ['temperature', num],
  PROMPTFORGE_NUM_CTX: ['numCtx', num],
  PROMPTFORGE_NUM_PREDICT: ['numPredict', num],
  PROMPTFORGE_TIMEOUT_MS: ['timeoutMs', num],
  PROMPTFORGE_MAX_CONCURRENT: ['maxConcurrent', num],
  PROMPTFORGE_KNOWLEDGE_TOP_N: ['knowledgeTopN', num],
  PROMPTFORGE_MAX_WORDS: ['maxWords', num],
  PROMPTFORGE_CONSTRAINT_CHECK: ['constraintCheck', bool],
  PROMPTFORGE_MAX_CORRECTIONS: ['maxCorrections', num],
};

/** Precedence: defaults < <dataDir>/config.json < PROMPTFORGE_* env < CLI overrides. */
export function loadConfig(opts: {
  dataDir: string;
  env?: NodeJS.ProcessEnv;
  overrides?: Partial<Config>;
  readFile?: (p: string) => string;
}): Config {
  const read = opts.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  let fileCfg: Record<string, unknown> = {};
  try {
    fileCfg = JSON.parse(read(path.join(opts.dataDir, 'config.json'))) as Record<string, unknown>;
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error(`Invalid JSON in ${path.join(opts.dataDir, 'config.json')}: ${e.message}`);
    /* missing file is fine */
  }
  const envCfg: Record<string, unknown> = {};
  for (const [name, [key, conv]] of Object.entries(ENV_MAP)) {
    const v = opts.env?.[name];
    if (v !== undefined && v !== '') envCfg[key] = conv(v);
  }
  const defined = Object.fromEntries(Object.entries(opts.overrides ?? {}).filter(([, v]) => v !== undefined));
  const parsed = configSchema.safeParse({ ...fileCfg, ...envCfg, ...defined });
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}
