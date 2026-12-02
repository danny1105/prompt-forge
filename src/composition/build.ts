import type { ModelProvider } from '../ports/model-provider.js';
import type { UsageRecorder } from '../ports/usage-recorder.js';
import { GenerateService } from '../app/generate-service.js';
import { loadConfig, type Config } from '../config/config.js';
import { createMockProvider } from '../adapters/providers/mock-provider.js';
import { JsonlUsageRecorder, resolveDataDir } from '../adapters/usage/jsonl-usage-recorder.js';
import { loadKnowledgeEntries } from '../adapters/knowledge/fs-knowledge-loader.js';

export type FetchLike = typeof fetch;

/**
 * The Ollama adapter lives in ../adapters/providers/ollama-provider.ts and must export
 * `createOllamaProvider(config: Config, fetchImpl?: typeof fetch): ModelProvider`.
 * Loaded dynamically so this build works before that file exists.
 */
export async function createProvider(config: Config, fetchImpl?: FetchLike): Promise<ModelProvider> {
  if (config.provider === 'mock') return createMockProvider();
  if (config.provider === 'ollama') {
    const specifier = '../adapters/providers/ollama-provider.js';
    let mod: { createOllamaProvider?: (c: Config, f?: FetchLike) => ModelProvider };
    try {
      mod = (await import(specifier)) as typeof mod;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND' || /Cannot find module|Failed to load/i.test(String((e as Error).message))) {
        throw new Error('Ollama adapter not installed in this build (src/adapters/providers/ollama-provider.ts is missing).');
      }
      throw e;
    }
    if (typeof mod.createOllamaProvider !== 'function') {
      throw new Error('Ollama adapter not installed in this build: ollama-provider does not export createOllamaProvider.');
    }
    return mod.createOllamaProvider(config, fetchImpl);
  }
  throw new Error(`Unknown provider "${config.provider}". Supported: mock, ollama. There is no cloud fallback.`);
}

export interface App {
  config: Config;
  dataDir: string;
  recorder: UsageRecorder;
  service: GenerateService;
  provider: ModelProvider;
}

export async function buildApp(opts: {
  env?: NodeJS.ProcessEnv;
  overrides?: Partial<Config>;
  fetchImpl?: FetchLike;
  recorder?: UsageRecorder;
  provider?: ModelProvider;
  /** Override where knowledge entries are read from (eval build output has no copied entries). */
  knowledgeDir?: string;
}): Promise<App> {
  const env = opts.env ?? process.env;
  const dataDir = resolveDataDir(env);
  const config = loadConfig({ dataDir, env, overrides: opts.overrides });
  const provider = opts.provider ?? (await createProvider(config, opts.fetchImpl));
  const recorder = opts.recorder ?? new JsonlUsageRecorder(dataDir);
  const service = new GenerateService({ provider, recorder, config, knowledge: loadKnowledgeEntries(opts.knowledgeDir) });
  return { config, dataDir, recorder, service, provider };
}

/** Recorder-only wiring for commands that never call a provider (usage, config). */
export function buildUsageRecorder(env: NodeJS.ProcessEnv = process.env): UsageRecorder {
  return new JsonlUsageRecorder(resolveDataDir(env));
}
