import type {
  UsageLedgerCacheBucket, UsageLedgerHourlyBreakdown, UsageLedgerSession, UsageLedgerTokenBreakdown,
} from "./usage-ledger.js";

export interface LedgerMaps {
  sessions: ReadonlyMap<string, UsageLedgerSession>;
  hourlyBuckets: ReadonlyMap<string, number>;
  rawHourlyBuckets: ReadonlyMap<string, number>;
  detailedHourlyBuckets: ReadonlyMap<string, ReadonlyMap<string, UsageLedgerHourlyBreakdown>>;
  hourlyCacheBuckets: ReadonlyMap<string, UsageLedgerCacheBucket>;
  updatedAt?: string;
}

export function ledgerDay(hour: string) {
  const d = new Date(hour);
  if (!Number.isFinite(d.getTime())) throw new Error("invalid_ledger_time");
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
}

type DailyDelta = UsageLedgerTokenBreakdown & { effective: number; turns: number; ids: Set<string> };

// 只有绑定持久层的实例追踪变化，普通快照和分析用临时实例不持有额外索引。
export class LedgerChanges {
  readonly dirtySessionIds = new Set<string>();
  readonly dirtyBucketKeys = new Set<string>();
  readonly dirtyDetailedPairs = new Map<string, Set<string>>();
  readonly dirtyDailyKeys = new Map<string, DailyDelta>();
  readonly replaced = new Set<string>();

  record(hour: string, id: string, effective: number, raw: number, detail: UsageLedgerTokenBreakdown) {
    this.dirtySessionIds.add(id);
    this.dirtyBucketKeys.add(hour);
    const ids = this.dirtyDetailedPairs.get(hour) ?? new Set<string>();
    ids.add(id);
    this.dirtyDetailedPairs.set(hour, ids);
    const day = ledgerDay(hour);
    const delta = this.dirtyDailyKeys.get(day) ?? {
      effective: 0, totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0,
      reasoningOutputTokens: 0, turns: 0, ids: new Set<string>(),
    };
    delta.effective += effective;
    delta.totalTokens += raw;
    delta.inputTokens += detail.inputTokens;
    delta.cachedInputTokens += detail.cachedInputTokens;
    delta.outputTokens += detail.outputTokens;
    delta.reasoningOutputTokens += detail.reasoningOutputTokens;
    delta.turns += detail.totalTokens > 0 ? 1 : 0;
    delta.ids.add(id);
    this.dirtyDailyKeys.set(day, delta);
  }

  // 压缩只改变桶分布，日累计不变。源桶与目标桶在同一事务中整体替换。
  merge(source: string, target: string) {
    this.replaced.add(source);
    this.replaced.add(target);
    this.dirtyBucketKeys.add(source);
    this.dirtyBucketKeys.add(target);
  }

  clear() {
    this.dirtySessionIds.clear();
    this.dirtyBucketKeys.clear();
    this.dirtyDetailedPairs.clear();
    this.dirtyDailyKeys.clear();
    this.replaced.clear();
  }
}
