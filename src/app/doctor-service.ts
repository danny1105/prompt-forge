import type { Config } from '../config/config.js';
import type { ModelProvider } from '../ports/model-provider.js';
import { checkLoopbackBaseUrl } from '../domain/loopback.js';

export interface DoctorCheck {
  name: string;
  status: 'ok' | 'fail' | 'unknown';
  detail: string;
}

/** True when `model` is installed (an untagged name matches `:latest`). */
export function isInstalled(model: string, installed: string[]): boolean {
  const want = model.includes(':') ? model : `${model}:latest`;
  return installed.includes(model) || installed.includes(want);
}

export async function runDoctor(i: {
  config: Config;
  nodeVersion: string;
  getProvider: () => Promise<ModelProvider>;
  checkDataDir: () => Promise<{ ok: boolean; detail: string }>;
  signal: AbortSignal;
}): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  const major = Number(i.nodeVersion.replace(/^v/, '').split('.')[0]);
  out.push({ name: 'node', status: major >= 22 ? 'ok' : 'fail', detail: `Node ${i.nodeVersion} (need >= 22)` });

  const lb = checkLoopbackBaseUrl(i.config.baseUrl);
  out.push({ name: 'baseUrl', status: lb.ok ? 'ok' : 'fail', detail: lb.ok ? `${lb.url} is loopback` : lb.reason });

  let provider: ModelProvider | null = null;
  if (lb.ok) {
    try {
      provider = await i.getProvider();
    } catch (e) {
      out.push({ name: 'provider', status: 'fail', detail: e instanceof Error ? e.message : String(e) });
    }
  }
  if (provider?.health && provider.listModels) {
    const h = await provider.health(i.signal);
    out.push({ name: 'ollama', status: h.ok ? 'ok' : 'fail', detail: h.detail });
    if (h.ok) {
      try {
        const names = await provider.listModels(i.signal);
        const has = isInstalled(i.config.model, names);
        out.push({
          name: 'model',
          status: has ? 'ok' : 'fail',
          detail: has ? `${i.config.model} is installed` : `${i.config.model} is NOT installed. Install manually: ollama pull ${i.config.model}`,
        });
      } catch (e) {
        out.push({ name: 'model', status: 'unknown', detail: `Could not list models: ${e instanceof Error ? e.message : String(e)}` });
      }
    } else {
      out.push({ name: 'model', status: 'unknown', detail: 'Not checked because Ollama is unreachable.' });
    }
  } else if (lb.ok && !out.some((c) => c.name === 'provider')) {
    out.push({ name: 'ollama', status: 'unknown', detail: 'Provider does not support health checks.' });
  }

  const d = await i.checkDataDir();
  out.push({ name: 'dataDir', status: d.ok ? 'ok' : 'fail', detail: d.detail });
  return out;
}
