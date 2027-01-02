import type { LedgerChanges, LedgerMaps } from "./usage-ledger-changes.js";
import type { ServerMessage, SessionOutputPayload } from "./protocol.js";
import type { SessionTimelineEntry } from "./session-history.js";
import type {
  SessionTokenUsageSnapshot,
  SessionTokenUsageStoreSnapshot,
} from "./session-token-usage.js";

export type LightweightLlmChannel = "botgroup-router" | "botgroup-handoff" | "memory-distill" | "ai-draft";

export interface UsageLedgerSessionMeta {
  kind: "lightweight";
  usageSource: "botgroup" | "memory";
  channel: LightweightLlmChannel;
  provider?: string;
  providerConfigId?: string;
  providerDisplayName?: string;
  model?: string;
  title?: string;
}

/**
 * 判断账本条目是否属于无状态单轮 HTTP 轻量调用（群聊路由、自动接棒、记忆蒸馏、AI 草稿）：
 * 这类请求基本无法命中前缀缓存，需保留其 Token 总量与费用统计，但应剔除出缓存命中率统计。
 */
export function isLightweightLedgerSession(
  sessionId: string,
  meta?: UsageLedgerSessionMeta,
): boolean {
  return meta?.kind === "lightweight" || sessionId.startsWith("lw:");
}

export interface LightweightLlmUsageRecord {
  channel: LightweightLlmChannel;
  providerId?: string;
  providerName?: string;
  providerType?: string;
  model: string;
  usage: {
    inputTokens: number;
    cachedInputTokens?: number;
    outputTokens: number;
    reasoningOutputTokens?: number;
    totalTokens?: number;
  };
  timestamp?: string;
}

export interface UsageLedgerSession {
  sessionId: string;
  totalTokens: number;
  lastTokens: number;
  rawTotalTokens?: number;
  rawLastTokens?: number;
  updatedAt: string;
  meta?: UsageLedgerSessionMeta;
}

export interface UsageLedgerCacheBucket {
  inputTokens: number;
  cachedInputTokens: number;
}

export interface UsageLedgerSnapshot {
  version: 1 | 2 | 3;
  sessions: Record<string, UsageLedgerSession>;
  hourlyBuckets: Record<string, number>;
  rawHourlyBuckets?: Record<string, number>;
  detailedHourlyBuckets?: Record<string, Record<string, UsageLedgerHourlyBreakdown>>;
  hourlyCacheBuckets?: Record<string, UsageLedgerCacheBucket>;
  updatedAt?: string;
}

export interface UsageLedgerHourlyBreakdown extends UsageLedgerTokenBreakdown {
  /** 老账本没有轮次，仅可按非空会话小时桶保守估计。 */
  turnCount?: number;
}

export interface UsageLedgerTokenBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface UsageLedgerTrendPoint {
  hour: string;
  tokens: number;
}

export interface UsageLedgerSummary {
  totalTokens: number;
  sevenDayTokens: number;
  todayTokens: number;
  lastHourTokens: number;
  peakHourlyTokens: number;
  points: UsageLedgerTrendPoint[];
}

interface ParsedTokenUsage {
  sessionId: string;
  totalTokens: number;
  lastTokens: number;
  rawTotalTokens: number;
  rawLastTokens: number;
  lastBreakdown: UsageLedgerTokenBreakdown;
  updatedAt: string;
  mode: "absolute" | "delta";
}

/** 小时级明细保留天数；更早的数据合并成按本地自然日的桶，最长统计周期为 30 天。 */
export const USAGE_LEDGER_HOURLY_RETENTION_DAYS = 40;

export class UsageLedgerStore {
  private lastCompactionDayKey: string | undefined;
  private sessions = new Map<string, UsageLedgerSession>();
  private hourlyBuckets = new Map<string, number>();
  private rawHourlyBuckets = new Map<string, number>();
  private detailedHourlyBuckets = new Map<string, Map<string, UsageLedgerHourlyBreakdown>>();
  private hourlyCacheBuckets = new Map<string, UsageLedgerCacheBucket>();
  private updatedAt: string | undefined;

  constructor(seed?: UsageLedgerSnapshot, private readonly changes?: LedgerChanges) {
    if (!seed) {
      return;
    }
    for (const session of Object.values(seed.sessions ?? {})) {
      if (session.sessionId) {
        const meta = sanitizeLedgerSessionMeta(session.meta);
        this.sessions.set(session.sessionId, {
          sessionId: session.sessionId,
          totalTokens: Math.max(0, Math.trunc(session.totalTokens || 0)),
          lastTokens: Math.max(0, Math.trunc(session.lastTokens || 0)),
          rawTotalTokens: Math.max(0, Math.trunc(session.rawTotalTokens || 0)),
          rawLastTokens: Math.max(0, Math.trunc(session.rawLastTokens || 0)),
          updatedAt: session.updatedAt,
          ...(meta ? { meta } : {}),
        });
      }
    }
    for (const [hour, tokens] of Object.entries(seed.hourlyBuckets ?? {})) {
      this.hourlyBuckets.set(hour, Math.max(0, Math.trunc(tokens || 0)));
    }
    for (const [hour, tokens] of Object.entries(seed.rawHourlyBuckets ?? {})) {
      this.rawHourlyBuckets.set(hour, Math.max(0, Math.trunc(tokens || 0)));
    }
    for (const [hour, sessions] of Object.entries(seed.detailedHourlyBuckets ?? {})) {
      this.detailedHourlyBuckets.set(
        hour,
        new Map(
          Object.entries(sessions).map(([sessionId, breakdown]) => [
            sessionId,
            normalizeBreakdown(breakdown),
          ]),
        ),
      );
    }
    for (const [hour, bucket] of Object.entries(seed.hourlyCacheBuckets ?? {})) {
      const normalized = normalizeCacheBucket(bucket);
      if (normalized.inputTokens > 0) {
        this.hourlyCacheBuckets.set(hour, normalized);
      }
    }
    this.updatedAt = seed.updatedAt;
    this.compactOldBuckets();
  }

  /** 仅供同步持久化使用，不复制或排序全量历史。 */
  persistenceView(): LedgerMaps {
    return {
      sessions: this.sessions, hourlyBuckets: this.hourlyBuckets, rawHourlyBuckets: this.rawHourlyBuckets,
      detailedHourlyBuckets: this.detailedHourlyBuckets, hourlyCacheBuckets: this.hourlyCacheBuckets,
      updatedAt: this.updatedAt,
    };
  }

  static fromHistories(
    histories: Map<string, SessionTimelineEntry[]>,
    existing?: UsageLedgerSnapshot,
  ): UsageLedgerStore {
    const store = new UsageLedgerStore();
    for (const entries of histories.values()) {
      for (const entry of entries) {
        store.recordTimelineEntry(entry);
      }
    }
    if (existing) {
      store.mergePreservedHistory(existing);
    }
    return store;
  }

  recordTimelineEntry(entry: SessionTimelineEntry): boolean {
    const usage = parseTokenUsage(entry.message);
    if (!usage) {
      return false;
    }
    return this.applyParsedUsage(usage);
  }

  /**
   * 将非会话流轻量模型调用（群聊调度、自动交棒、记忆蒸馏）按「通道 + Provider + 模型」聚合记入账本：
   * - 控制账本键数量有界（不按每次请求生成新 key）；
   * - 不写入 SessionStore，绝不污染普通会话列表。
   */
  recordLightweightUsage(record: LightweightLlmUsageRecord): boolean {
    const inputTokens = Math.max(0, Math.trunc(record.usage.inputTokens || 0));
    const cachedInputTokens = Math.min(
      inputTokens,
      Math.max(0, Math.trunc(record.usage.cachedInputTokens || 0)),
    );
    const outputTokens = Math.max(0, Math.trunc(record.usage.outputTokens || 0));
    const reasoningOutputTokens = Math.max(0, Math.trunc(record.usage.reasoningOutputTokens || 0));
    const explicitTotal = Math.max(0, Math.trunc(record.usage.totalTokens || 0));
    const rawLastTokens = explicitTotal > 0 ? explicitTotal : inputTokens + outputTokens;
    const effectiveLastTokens =
      inputTokens === 0 && outputTokens === 0
        ? rawLastTokens
        : Math.max(0, inputTokens - cachedInputTokens) + outputTokens;
    if (rawLastTokens <= 0 && effectiveLastTokens <= 0) {
      return false;
    }

    const providerKey = (record.providerId || record.providerType || "unknown").trim().slice(0, 64);
    const modelKey = (record.model || "unknown").trim().slice(0, 80);
    const sessionId = `lw:${record.channel}:${providerKey}:${modelKey}`;
    const channelLabel =
      record.channel === "botgroup-router"
        ? "群聊智能调度"
        : record.channel === "botgroup-handoff"
          ? "群聊自动接棒"
          : record.channel === "ai-draft"
            ? "AI 创建草稿"
            : "记忆聚批蒸馏";
    const meta: UsageLedgerSessionMeta = {
      kind: "lightweight",
      usageSource: record.channel === "memory-distill" ? "memory" : "botgroup",
      channel: record.channel,
      ...(record.providerType ? { provider: record.providerType } : {}),
      ...(record.providerId ? { providerConfigId: record.providerId } : {}),
      ...(record.providerName ? { providerDisplayName: record.providerName } : {}),
      ...(record.model ? { model: record.model } : {}),
      title: `${channelLabel} · ${record.model || "轻量模型"}`,
    };
    const updatedAt = record.timestamp ?? new Date().toISOString();
    return this.applyParsedUsage(
      {
        sessionId,
        totalTokens: effectiveLastTokens,
        lastTokens: effectiveLastTokens,
        rawTotalTokens: rawLastTokens,
        rawLastTokens,
        lastBreakdown: {
          totalTokens: rawLastTokens,
          inputTokens,
          cachedInputTokens,
          outputTokens,
          reasoningOutputTokens,
        },
        updatedAt,
        mode: "delta",
      },
      meta,
    );
  }

  private applyParsedUsage(
    usage: ParsedTokenUsage,
    meta?: UsageLedgerSessionMeta,
  ): boolean {
    const existing = this.sessions.get(usage.sessionId);
    const existingRawTotal = existing
      ? Math.max(0, Math.trunc(existing.rawTotalTokens ?? existing.totalTokens ?? 0))
      : 0;
    const existingEffectiveTotal = existing
      ? Math.max(0, Math.trunc(existing.totalTokens ?? 0))
      : 0;
    // Codex 等运行时在续聊重开 thread 或上下文压缩后，上报的 absolute total 可能从 0 重新计数。
    // 当新 total 小于既有累计值时，改为按本步增量单调累加，避免覆盖并丢失历史用量。
    const absoluteReset = usage.mode !== "delta"
      && Boolean(existing)
      && (usage.rawTotalTokens < existingRawTotal || usage.totalTokens < existingEffectiveTotal);
    const resolvedMeta = meta ?? existing?.meta;
    const nextSession: UsageLedgerSession =
      usage.mode === "delta" || absoluteReset
        ? {
            sessionId: usage.sessionId,
            totalTokens: existingEffectiveTotal + usage.lastTokens,
            lastTokens: usage.lastTokens,
            rawTotalTokens: existingRawTotal + usage.rawLastTokens,
            rawLastTokens: usage.rawLastTokens,
            updatedAt: usage.updatedAt,
            ...(resolvedMeta ? { meta: resolvedMeta } : {}),
          }
        : {
            sessionId: usage.sessionId,
            totalTokens: usage.totalTokens,
            lastTokens: usage.lastTokens,
            rawTotalTokens: usage.rawTotalTokens,
            rawLastTokens: usage.rawLastTokens,
            updatedAt: usage.updatedAt,
            ...(resolvedMeta ? { meta: resolvedMeta } : {}),
          };

    this.sessions.set(usage.sessionId, nextSession);
    const hour = floorToHour(new Date(usage.updatedAt)).toISOString();
    this.hourlyBuckets.set(hour, (this.hourlyBuckets.get(hour) ?? 0) + usage.lastTokens);
    this.rawHourlyBuckets.set(hour, (this.rawHourlyBuckets.get(hour) ?? 0) + usage.rawLastTokens);
    const sessionBuckets = this.detailedHourlyBuckets.get(hour) ?? new Map();
    sessionBuckets.set(
      usage.sessionId,
      addBreakdowns(sessionBuckets.get(usage.sessionId), usage.lastBreakdown),
    );
    this.detailedHourlyBuckets.set(hour, sessionBuckets);
    if (
      usage.lastBreakdown.inputTokens > 0
      && !isLightweightLedgerSession(usage.sessionId, resolvedMeta)
    ) {
      this.hourlyCacheBuckets.set(
        hour,
        addCacheBucket(this.hourlyCacheBuckets.get(hour), usage.lastBreakdown),
      );
    }
    this.changes?.record(hour, usage.sessionId, usage.lastTokens, usage.rawLastTokens, usage.lastBreakdown);
    this.updatedAt = usage.updatedAt;
    // 热路径直接用本条事件时间作基准，避免每次扫描全部桶。
    const eventTime = new Date(usage.updatedAt);
    if (Number.isFinite(eventTime.getTime())) {
      this.compactOldBuckets(eventTime);
    }
    return true;
  }

  /**
   * 把超过保留期的小时桶合并到“本地自然日零点”这个桶里。
   *
   * 长期运行时按小时 × 会话累积的明细会无限增长，每次快照都要完整序列化。
   * 合并后各周期总量、按天/按月归属保持不变（读取方只按时间区间求和或按本地日/月分组），
   * 只是超过保留期的数据不再有小时粒度。每个自然日最多执行一次。
   * 以账本里最新的数据时间为基准，不依赖当前时钟，避免时钟回拨或长期停用后误合并“最近”的数据。
   */
  compactOldBuckets(reference?: Date): void {
    const now = reference ?? this.latestDataTime();
    if (!now) {
      return;
    }
    const dayKey = localDayStart(now).toISOString();
    if (this.lastCompactionDayKey === dayKey) {
      return;
    }
    this.lastCompactionDayKey = dayKey;
    const cutoff = localDayStart(now);
    cutoff.setDate(cutoff.getDate() - USAGE_LEDGER_HOURLY_RETENTION_DAYS);
    const cutoffMs = cutoff.getTime();
    compactNumberBuckets(this.hourlyBuckets, cutoffMs, this.changes);
    compactNumberBuckets(this.rawHourlyBuckets, cutoffMs, this.changes);
    for (const [hour, sessions] of [...this.detailedHourlyBuckets.entries()]) {
      const target = compactedBucketKey(hour, cutoffMs);
      if (!target || target === hour) {
        continue;
      }
      this.changes?.merge(hour, target);
      this.detailedHourlyBuckets.delete(hour);
      const merged = this.detailedHourlyBuckets.get(target) ?? new Map<string, UsageLedgerHourlyBreakdown>();
      for (const [sessionId, breakdown] of sessions) {
        merged.set(sessionId, addBreakdowns(merged.get(sessionId), breakdown));
      }
      this.detailedHourlyBuckets.set(target, merged);
    }
    for (const [hour, bucket] of [...this.hourlyCacheBuckets.entries()]) {
      const target = compactedBucketKey(hour, cutoffMs);
      if (!target || target === hour) {
        continue;
      }
      this.changes?.merge(hour, target);
      this.hourlyCacheBuckets.delete(hour);
      this.hourlyCacheBuckets.set(
        target,
        addCacheBucket(this.hourlyCacheBuckets.get(target), bucket),
      );
    }
  }

  recoverFromSessionTokenUsage(
    snapshot: SessionTokenUsageStoreSnapshot | undefined,
  ): number {
    let recoveredCount = 0;
    for (const [sessionId, sessionUsage] of Object.entries(
      snapshot?.sessions ?? {},
    )) {
      const recovered = sessionFromTokenUsageSnapshot(sessionId, sessionUsage);
      const existing = this.sessions.get(sessionId);
      if (
        existing
        && Math.max(0, Math.trunc(existing.rawTotalTokens ?? 0))
          >= Math.max(0, Math.trunc(recovered.rawTotalTokens ?? 0))
      ) {
        continue;
      }
      this.sessions.set(sessionId, recovered);
      this.changes?.dirtySessionIds.add(sessionId);
      recoveredCount += 1;
    }
    return recoveredCount;
  }

  private latestDataTime(): Date | undefined {
    let latestMs = Date.parse(this.updatedAt ?? "");
    for (const hour of this.rawHourlyBuckets.keys()) {
      const time = Date.parse(hour);
      if (Number.isFinite(time) && !(time <= latestMs)) {
        latestMs = time;
      }
    }
    return Number.isFinite(latestMs) ? new Date(latestMs) : undefined;
  }

  toSnapshot(sessionsOnly = false): UsageLedgerSnapshot {
    // 总览按会话累计值聚合，不复制或排序小时明细。
    if (sessionsOnly) return {
      version: 3, sessions: Object.fromEntries(this.sessions), updatedAt: this.updatedAt,
      hourlyBuckets: {}, rawHourlyBuckets: {},
    };
    return {
      version: 3,
      sessions: Object.fromEntries(this.sessions.entries()),
      hourlyBuckets: Object.fromEntries([...this.hourlyBuckets.entries()].sort(([left], [right]) => left.localeCompare(right))),
      rawHourlyBuckets: Object.fromEntries([...this.rawHourlyBuckets.entries()].sort(([left], [right]) => left.localeCompare(right))),
      detailedHourlyBuckets: Object.fromEntries(
        [...this.detailedHourlyBuckets.entries()]
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([hour, sessions]) => [hour, Object.fromEntries(sessions.entries())]),
      ),
      ...(this.hourlyCacheBuckets.size > 0
        ? {
            hourlyCacheBuckets: Object.fromEntries(
              [...this.hourlyCacheBuckets.entries()].sort(([left], [right]) => left.localeCompare(right)),
            ),
          }
        : {}),
      updatedAt: this.updatedAt,
    };
  }

  // 遥测只复制最近两天的桶，避免每次定时任务复制并排序所有历史明细。
  telemetrySnapshot(since: number): UsageLedgerSnapshot {
    const snapshot = this.toSnapshot(true);
    const details: NonNullable<UsageLedgerSnapshot["detailedHourlyBuckets"]> = {};
    for (const [hour, rows] of this.detailedHourlyBuckets) {
      if (Date.parse(hour) >= since) details[hour] = Object.fromEntries(rows);
    }
    snapshot.detailedHourlyBuckets = details;
    for (const [hour, tokens] of this.rawHourlyBuckets.size ? this.rawHourlyBuckets : this.hourlyBuckets) {
      if (Date.parse(hour) >= since) snapshot.rawHourlyBuckets![hour] = tokens;
    }
    return snapshot;
  }

  detailedBuckets(): ReadonlyMap<string, ReadonlyMap<string, UsageLedgerHourlyBreakdown>> {
    return this.detailedHourlyBuckets;
  }

  summarize(now = new Date(), windowHours = 12): UsageLedgerSummary {
    const startMs = floorToHour(now).getTime() - (windowHours - 1) * 60 * 60 * 1000;
    const points: UsageLedgerTrendPoint[] = [];
    for (let index = 0; index < windowHours; index += 1) {
      const hour = new Date(startMs + index * 60 * 60 * 1000).toISOString();
      points.push({ hour, tokens: this.rawHourlyBuckets.get(hour) ?? 0 });
    }

    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    const todayTokens = [...this.rawHourlyBuckets.entries()]
      .filter(([hour]) => Date.parse(hour) >= todayStart.getTime())
      .reduce((total, [, tokens]) => total + tokens, 0);

    const sevenDayStart = new Date(todayStart);
    sevenDayStart.setDate(sevenDayStart.getDate() - 6);
    const sevenDayTokens = [...this.rawHourlyBuckets.entries()]
      .filter(([hour]) => Date.parse(hour) >= sevenDayStart.getTime())
      .reduce((total, [, tokens]) => total + tokens, 0);

    return {
      totalTokens: [...this.sessions.values()]
        .reduce((total, session) => total + Math.max(0, Math.trunc(session.rawTotalTokens || 0)), 0),
      sevenDayTokens,
      todayTokens,
      lastHourTokens: points.at(-1)?.tokens ?? 0,
      peakHourlyTokens: points.reduce((max, point) => Math.max(max, point.tokens), 0),
      points,
    };
  }

  private mergePreservedHistory(existing: UsageLedgerSnapshot): void {
    for (const session of Object.values(existing.sessions ?? {})) {
      if (!session.sessionId || this.sessions.has(session.sessionId)) {
        continue;
      }
      // 事件文件可能因删除会话或历史裁剪而消失，账本仍保留这部分长期用量。
      const meta = sanitizeLedgerSessionMeta(session.meta);
      this.sessions.set(session.sessionId, {
        ...session,
        totalTokens: Math.max(0, Math.trunc(session.totalTokens || 0)),
        lastTokens: Math.max(0, Math.trunc(session.lastTokens || 0)),
        rawTotalTokens: Math.max(0, Math.trunc(session.rawTotalTokens || 0)),
        rawLastTokens: Math.max(0, Math.trunc(session.rawLastTokens || 0)),
        ...(meta ? { meta } : {}),
      });
    }

    for (const [hour, tokens] of Object.entries(existing.hourlyBuckets ?? {})) {
      if (this.hourlyBuckets.has(hour)) {
        continue;
      }
      this.hourlyBuckets.set(hour, Math.max(0, Math.trunc(tokens || 0)));
    }

    for (const [hour, tokens] of Object.entries(existing.rawHourlyBuckets ?? {})) {
      if (this.rawHourlyBuckets.has(hour)) {
        continue;
      }
      this.rawHourlyBuckets.set(hour, Math.max(0, Math.trunc(tokens || 0)));
    }
    for (const [hour, sessions] of Object.entries(existing.detailedHourlyBuckets ?? {})) {
      if (this.detailedHourlyBuckets.has(hour)) {
        continue;
      }
      this.detailedHourlyBuckets.set(
        hour,
        new Map(
          Object.entries(sessions).map(([sessionId, breakdown]) => [
            sessionId,
            normalizeBreakdown(breakdown),
          ]),
        ),
      );
    }
    for (const [hour, bucket] of Object.entries(existing.hourlyCacheBuckets ?? {})) {
      if (this.hourlyCacheBuckets.has(hour)) {
        continue;
      }
      const normalized = normalizeCacheBucket(bucket);
      if (normalized.inputTokens > 0) {
        this.hourlyCacheBuckets.set(hour, normalized);
      }
    }
  }
}

export function parseTokenUsage(message: ServerMessage): ParsedTokenUsage | undefined {
  if (message.type !== "session-output" || !message.sessionId) {
    return undefined;
  }

  const payload = message.payload as SessionOutputPayload;
  if (payload.eventType !== "thread/tokenUsage/updated") {
    return undefined;
  }

  const tokenUsage = payload.jsonPayload?.tokenUsage;
  if (!isRecord(tokenUsage)) {
    return undefined;
  }

  const total = isRecord(tokenUsage.total) ? tokenUsage.total : {};
  // 整轮计账优先读取 turnUsage，避免把 last 中仅用于上下文展示的快照当成整轮消耗。
  const last = isRecord(tokenUsage.turnUsage)
    ? tokenUsage.turnUsage
    : isRecord(tokenUsage.last)
      ? tokenUsage.last
      : {};
  return {
    sessionId: message.sessionId,
    totalTokens: effectiveTokens(total),
    lastTokens: effectiveTokens(last),
    rawTotalTokens: rawTokens(total),
    rawLastTokens: rawTokens(last),
    lastBreakdown: tokenBreakdown(last),
    updatedAt: message.timestamp,
    mode: tokenUsage.mode === "delta" ? "delta" : "absolute",
  };
}

export function tokenBreakdown(usage: Record<string, unknown>): UsageLedgerTokenBreakdown {
  return {
    totalTokens: rawTokens(usage),
    inputTokens: Math.max(0, readInt(usage.inputTokens)),
    cachedInputTokens: Math.max(0, readInt(usage.cachedInputTokens)),
    outputTokens: Math.max(0, readInt(usage.outputTokens)),
    reasoningOutputTokens: Math.max(0, readInt(usage.reasoningOutputTokens)),
  };
}

function normalizeBreakdown(value: Partial<UsageLedgerHourlyBreakdown> | undefined): UsageLedgerHourlyBreakdown {
  return {
    turnCount: Math.max(0, Math.trunc(value?.turnCount ?? (value?.totalTokens ? 1 : 0))),
    totalTokens: Math.max(0, Math.trunc(value?.totalTokens ?? 0)),
    inputTokens: Math.max(0, Math.trunc(value?.inputTokens ?? 0)),
    cachedInputTokens: Math.max(0, Math.trunc(value?.cachedInputTokens ?? 0)),
    outputTokens: Math.max(0, Math.trunc(value?.outputTokens ?? 0)),
    reasoningOutputTokens: Math.max(0, Math.trunc(value?.reasoningOutputTokens ?? 0)),
  };
}

function normalizeCacheBucket(
  value: Partial<UsageLedgerCacheBucket> | undefined,
): UsageLedgerCacheBucket {
  const inputTokens = Math.max(0, Math.trunc(value?.inputTokens ?? 0));
  const cachedInputTokens = Math.min(
    inputTokens,
    Math.max(0, Math.trunc(value?.cachedInputTokens ?? 0)),
  );
  return { inputTokens, cachedInputTokens };
}

function addCacheBucket(
  left: UsageLedgerCacheBucket | undefined,
  right: Partial<UsageLedgerCacheBucket>,
): UsageLedgerCacheBucket {
  const base = normalizeCacheBucket(left);
  const delta = normalizeCacheBucket(right);
  return {
    inputTokens: base.inputTokens + delta.inputTokens,
    cachedInputTokens: base.cachedInputTokens + delta.cachedInputTokens,
  };
}

function addBreakdowns(
  left: UsageLedgerHourlyBreakdown | undefined,
  right: UsageLedgerHourlyBreakdown,
): UsageLedgerHourlyBreakdown {
  const base = normalizeBreakdown(left);
  return {
    turnCount: (base.turnCount ?? 0) + (right.turnCount ?? (right.totalTokens > 0 ? 1 : 0)),
    totalTokens: base.totalTokens + right.totalTokens,
    inputTokens: base.inputTokens + right.inputTokens,
    cachedInputTokens: base.cachedInputTokens + right.cachedInputTokens,
    outputTokens: base.outputTokens + right.outputTokens,
    reasoningOutputTokens: base.reasoningOutputTokens + right.reasoningOutputTokens,
  };
}

function localDayStart(date: Date): Date {
  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  return day;
}

/** 早于 cutoff 的桶返回所在本地自然日零点的 key；无需合并时返回 undefined。 */
function compactedBucketKey(hour: string, cutoffMs: number): string | undefined {
  const time = Date.parse(hour);
  if (!Number.isFinite(time) || time >= cutoffMs) {
    return undefined;
  }
  return localDayStart(new Date(time)).toISOString();
}

function compactNumberBuckets(buckets: Map<string, number>, cutoffMs: number, changes?: LedgerChanges): void {
  for (const [hour, tokens] of [...buckets.entries()]) {
    const target = compactedBucketKey(hour, cutoffMs);
    if (!target || target === hour) {
      continue;
    }
    changes?.merge(hour, target);
    buckets.delete(hour);
    buckets.set(target, (buckets.get(target) ?? 0) + tokens);
  }
}

function floorToHour(date: Date): Date {
  const copy = new Date(date);
  copy.setMinutes(0, 0, 0);
  return copy;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  return Number.parseInt(value?.toString() ?? "", 10) || 0;
}

function effectiveTokens(usage: Record<string, unknown>): number {
  const explicitTotal = readInt(usage.totalTokens);
  const inputTokens = readInt(usage.inputTokens);
  const cachedInputTokens = readInt(usage.cachedInputTokens);
  const outputTokens = readInt(usage.outputTokens);

  if (inputTokens === 0 && outputTokens === 0) {
    return explicitTotal;
  }

  return Math.max(0, inputTokens - cachedInputTokens) + outputTokens;
}

function rawTokens(usage: Record<string, unknown>): number {
  const explicitTotal = readInt(usage.totalTokens);
  if (explicitTotal > 0) {
    return explicitTotal;
  }

  return Math.max(0, readInt(usage.inputTokens)) + Math.max(0, readInt(usage.outputTokens));
}

function sanitizeLedgerSessionMeta(
  raw: unknown,
): UsageLedgerSessionMeta | undefined {
  if (!isRecord(raw) || raw.kind !== "lightweight") return undefined;
  const channel =
    raw.channel === "botgroup-router"
    || raw.channel === "botgroup-handoff"
    || raw.channel === "memory-distill"
    || raw.channel === "ai-draft"
      ? raw.channel
      : undefined;
  if (!channel) return undefined;
  return {
    kind: "lightweight",
    usageSource: raw.usageSource === "memory" ? "memory" : "botgroup",
    channel,
    ...(typeof raw.provider === "string" && raw.provider ? { provider: raw.provider } : {}),
    ...(typeof raw.providerConfigId === "string" && raw.providerConfigId
      ? { providerConfigId: raw.providerConfigId }
      : {}),
    ...(typeof raw.providerDisplayName === "string" && raw.providerDisplayName
      ? { providerDisplayName: raw.providerDisplayName }
      : {}),
    ...(typeof raw.model === "string" && raw.model ? { model: raw.model } : {}),
    ...(typeof raw.title === "string" && raw.title ? { title: raw.title } : {}),
  };
}

function sessionFromTokenUsageSnapshot(
  sessionId: string,
  snapshot: SessionTokenUsageSnapshot,
): UsageLedgerSession {
  const total = {
    totalTokens: snapshot.totalTokens,
    inputTokens: snapshot.totalInputTokens,
    cachedInputTokens: snapshot.totalCachedInputTokens,
    outputTokens: snapshot.totalOutputTokens,
  };
  const last = {
    totalTokens: snapshot.lastTokens,
    inputTokens: snapshot.lastInputTokens,
    cachedInputTokens: snapshot.lastCachedInputTokens,
    outputTokens: snapshot.lastOutputTokens,
  };
  return {
    sessionId,
    totalTokens: effectiveTokens(total),
    lastTokens: effectiveTokens(last),
    rawTotalTokens: rawTokens(total),
    rawLastTokens: rawTokens(last),
    updatedAt: snapshot.updatedAt,
  };
}
