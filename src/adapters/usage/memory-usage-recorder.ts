import type { UsageRecord, UsageRecorder } from '../../ports/usage-recorder.js';

export class MemoryUsageRecorder implements UsageRecorder {
  readonly records: UsageRecord[] = [];
  async record(rec: UsageRecord): Promise<boolean> {
    if (this.records.some((r) => r.callId === rec.callId && r.attemptNo === rec.attemptNo)) return false;
    this.records.push(rec);
    return true;
  }
  async readAll(): Promise<UsageRecord[]> {
    return [...this.records];
  }
}
