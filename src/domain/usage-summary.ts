import type { UsageRecord } from '../ports/usage-recorder.js';

/** value is the sum of known values (null when none known). Unknown is never counted as 0. */
export interface Metric {
  value: number | null;
  availableCount: number;
  unknownCount: number;
}

export interface ModelUsageSummary {
  model: string;
  provider: string;
  attempts: number;
  byStatus: Record<string, number>;
  inputTokens: Metric;
  outputTokens: Metric;
  reasoningTokens: Metric;
  costUsd: Metric;
  wallMs: Metric;
}

function metric(values: Array<number | null | undefined>): Metric {
  const known = values.filter((v): v is number => typeof v === 'number');
  return {
    value: known.length ? known.reduce((a, b) => a + b, 0) : null,
    availableCount: known.length,
    unknownCount: values.length - known.length,
  };
}

export function summarizeUsage(records: UsageRecord[]): { total: ModelUsageSummary; perModel: ModelUsageSummary[] } {
  const build = (model: string, provider: string, rs: UsageRecord[]): ModelUsageSummary => {
    const byStatus: Record<string, number> = {};
    for (const r of rs) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    return {
      model,
      provider,
      attempts: rs.length,
      byStatus,
      inputTokens: metric(rs.map((r) => r.inputTokens)),
      outputTokens: metric(rs.map((r) => r.outputTokens)),
      reasoningTokens: metric(rs.map((r) => r.reasoningTokens)),
      costUsd: metric(rs.map((r) => r.costUsd)),
      wallMs: metric(rs.map((r) => r.wallMs)),
    };
  };
  const groups = new Map<string, UsageRecord[]>();
  for (const r of records) {
    const k = `${r.provider}\u0000${r.model}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const perModel = [...groups.entries()]
    .map(([k, rs]) => {
      const [provider = '', model = ''] = k.split('\u0000');
      return build(model, provider, rs);
    })
    .sort((a, b) => a.model.localeCompare(b.model));
  return { total: build('*', '*', records), perModel };
}
