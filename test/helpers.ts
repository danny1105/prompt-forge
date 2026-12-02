import path from 'node:path';
import { GenerateService } from '../src/app/generate-service.js';
import { defaultConfig, type Config } from '../src/config/config.js';
import { createMockProvider, type MockScript } from '../src/adapters/providers/mock-provider.js';
import { MemoryUsageRecorder } from '../src/adapters/usage/memory-usage-recorder.js';
import { loadKnowledgeEntries } from '../src/adapters/knowledge/fs-knowledge-loader.js';
import type { ModelOutput } from '../src/domain/schema.js';

export const entriesDir = path.resolve('src/domain/knowledge/entries');
export const knowledge = () => loadKnowledgeEntries(entriesDir);

export function validOutput(over: Partial<ModelOutput> = {}): ModelOutput {
  return {
    intent: 'IMPLEMENTATION',
    enhanced_prompt: 'Add a retry mechanism. Inspect the existing code first and keep the change scoped.',
    critical_literals: [],
    ...over,
  };
}

export function makeService(script: MockScript, cfg: Partial<Config> = {}) {
  const provider = createMockProvider(script);
  const recorder = new MemoryUsageRecorder();
  const config: Config = { ...defaultConfig, provider: 'mock', ...cfg };
  const service = new GenerateService({ provider, recorder, config, knowledge: knowledge() });
  return { provider, recorder, service, config };
}

export const okScript = (out: ModelOutput = validOutput()): MockScript => ({ chunks: [JSON.stringify(out)] });
