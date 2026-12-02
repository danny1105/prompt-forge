import { appendFile, chmod, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { UsageRecord, UsageRecorder } from '../../ports/usage-recorder.js';

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PROMPTFORGE_HOME && env.PROMPTFORGE_HOME.length > 0
    ? env.PROMPTFORGE_HOME
    : path.join(homedir(), 'Library', 'Application Support', 'PromptForge');
}

const key = (r: { callId: string; attemptNo: number }) => `${r.callId}#${r.attemptNo}`;

export class JsonlUsageRecorder implements UsageRecorder {
  private readonly file: string;
  private seen: Set<string> | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly dir: string) {
    this.file = path.join(dir, 'usage.jsonl');
  }

  async readAll(): Promise<UsageRecord[]> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    const out: UsageRecord[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as UsageRecord);
      } catch {
        /* skip corrupt line; file is append-only and never rewritten */
      }
    }
    return out;
  }

  record(rec: UsageRecord): Promise<boolean> {
    const run = this.chain.then(() => this.write(rec));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async write(rec: UsageRecord): Promise<boolean> {
    if (!this.seen) this.seen = new Set((await this.readAll()).map(key));
    if (this.seen.has(key(rec))) return false;
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700);
    await appendFile(this.file, JSON.stringify(rec) + '\n', { mode: 0o600 });
    await chmod(this.file, 0o600);
    this.seen.add(key(rec));
    return true;
  }
}
