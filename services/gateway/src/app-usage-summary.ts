import { buildAppDailyActivity, localDayKey, type AppUsageDailyActivity } from "./app-usage-daily-activity.js";
export type { AppUsageDailyActivity, AppUsageDailyActivityDay } from "./app-usage-daily-activity.js";
import type { BuildConsoleUsageAnalyticsInput } from "./console-usage-analytics.js";
import { eligibleLocalHistory, type LocalOrigin } from "./local-telemetry/local-history-analytics.js";
import { inUsagePeriodRange, usageDateRange, usagePeriodRange, type UsagePeriodRange } from "./console-usage-period.js";
import {
  calculateTokenCost,
  createModelPricingLookup,
  type ModelPricingCatalogSnapshot,
  type ModelPricingEntry,
} from "./model-pricing-catalog.js";
import { TASKBOT_SESSION_TITLE_PREFIX, type RemoteSession } from "./session.js";
import {
  isLightweightLedgerSession,
  type UsageLedgerSessionMeta,
  type UsageLedgerSnapshot,
  type UsageLedgerTokenBreakdown,
} from "./usage-ledger.js";
import { isWeakUsageProviderLabel, resolveUsageProviderDisplay, UNRECORDED_USAGE_MODEL,
  type UsageProviderCatalogEntry } from "./usage-provider-display.js";

const APP_PERIODS = ["today", "yesterday", "this_week", "this_month", "7d", "30d", "all", "date"] as const;
export type AppUsagePeriod = typeof APP_PERIODS[number];
export type AppUsageSourceId = "session" | "botgroup" | "taskbot" | "memory" | "archived" | "local";

const APP_SOURCE_LABELS: Record<AppUsageSourceId, string> = {
  session: "普通会话",
  botgroup: "群协作",
  taskbot: "智能体",
  memory: "记忆蒸馏",
  archived: "已删除历史会话",
  local: "本机",
};

const DEFAULT_FALLBACK_COST_PER_MILLION = 5;

export interface AppUsageSourceBreakdownRow {
  id: AppUsageSourceId;
  label: string;
  sessionCount: number;
  tokens: number;
  sharePercent: number;
}

export interface AppUsageHourlyBucket {
  /** 本地小时 0..23 */
  hour: number;
  tokens: number;
  /** 占当前周期 24 桶总量的百分比（保留 1 位小数） */
  sharePercent: number;
}

export interface AppUsageHourlyRhythm {
  /** 固定 24 桶（hour 0..23 升序），归属当前选中 period 窗口 */
  buckets: AppUsageHourlyBucket[];
  /** 峰值小时（全为 0 时 null；同值取较小小时） */
  peakHour: AppUsageHourlyBucket | null;
}

export interface AppUsageProviderBreakdownRow {
  id: string;
  label: string;
  sessionCount: number;
  tokens: number;
  sharePercent: number;
  /** 仅当 pricingCatalog 可用时输出，保留 2 位小数 USD */
  estimatedCostUsd?: number;
}

export interface AppUsageEstimatedCost {
  currency: "USD";
  amount: number;
  cacheSavedAmount: number;
  pricingSource: "models.dev" | "fallback";
  pricingUpdatedAt?: string;
  matchedTokenPercent: number;
}

export interface AppUsageModelUnitPricing {
  canonicalId: string;
  input: number;
  output: number;
  cacheRead?: number;
}

export interface AppUsageSummary {
  period: AppUsagePeriod;
  selectedDate?: string;
  generatedAt: string;
  totalTokens: number;
  comparisonPercent: number | null;
  breakdownAvailable: boolean;
  breakdown: UsageLedgerTokenBreakdown;
  metrics: {
    activeSessions: number;
    averageTokensPerSession: number;
    medianTokensPerSession: number;
    peakLabel: string;
    peakTokens: number;
    effectiveTokens: number;
    cacheHitRate?: number;
    outputRate: number;
    topThreeRate: number;
  };
  trend: Array<{
    key: string;
    label: string;
    tokens: number;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    reasoningOutputTokens: number;
  }>;
  topSessions: Array<{
    sessionId: string;
    title: string;
    workspacePath: string;
    tokens: number;
  }>;
  rankings: {
    sessions: AppUsageRankingRow[];
    workspaces: AppUsageRankingRow[];
    models: AppUsageRankingRow[];
  };
  estimatedCost?: AppUsageEstimatedCost;
  sourceBreakdown?: AppUsageSourceBreakdownRow[];
  dailyActivity?: AppUsageDailyActivity;
  hourlyRhythm?: AppUsageHourlyRhythm;
  providerBreakdown?: AppUsageProviderBreakdownRow[];
}

export interface AppUsageRankingRow {
  id: string;
  label: string;
  sublabel: string;
  count: number;
  tokens: number;
  sessionId?: string;
  estimatedCostUsd?: number;
  unitPricing?: AppUsageModelUnitPricing;
}

export function parseAppUsagePeriod(value: string | null): AppUsagePeriod | undefined {
  return APP_PERIODS.find(period => period === value);
}

export function buildAppUsageSummary(input: Pick<BuildConsoleUsageAnalyticsInput,
  "localHistory" | "usageHistorySupplement" | "tokenUsageSnapshot"> & {
  now?: Date;
  period: AppUsagePeriod;
  selectedDate?: string;
  snapshot: UsageLedgerSnapshot;
  sessions: RemoteSession[];
  pricingCatalog?: ModelPricingCatalogSnapshot;
  providers?: readonly UsageProviderCatalogEntry[];
}): AppUsageSummary {
  const now = input.now ?? new Date();
  const selectedDate = input.period === "date" ? input.selectedDate : undefined;
  if (input.period === "date" && !selectedDate) throw new RangeError("invalid_usage_date");
  const range = input.period === "date"
    ? usageDateRange(selectedDate!, now)
    : usagePeriodRange(input.period, now);
  const previous = previousRange(input.period, range);
  const rawBuckets = Object.entries(input.snapshot.rawHourlyBuckets ?? input.snapshot.hourlyBuckets ?? {});
  const detailed = input.snapshot.detailedHourlyBuckets ?? {};
  const sessionTotals = new Map<string, number>();
  const sessionBreakdowns = new Map<string, UsageLedgerTokenBreakdown>();
  const detailedTrend = new Map<string, UsageLedgerTokenBreakdown>();
  const ledgerSessions = input.snapshot.sessions ?? {};
  let breakdown = emptyBreakdown();
  let detailedTotal = 0;
  let cacheEligibleInputTokens = 0;
  let cacheEligibleCachedInputTokens = 0;

  function addDetail(hour: string, sessionId: string, value: UsageLedgerTokenBreakdown) {
    const normalized = normalizeBreakdown(value);
    breakdown = addBreakdown(breakdown, normalized);
    detailedTotal += normalized.totalTokens;
    // 无状态 HTTP 轻量调用保留在 Token 总量与构成中，但剔除出缓存命中率分母/分子。
    if (!isLightweightLedgerSession(sessionId, ledgerSessions[sessionId]?.meta)) {
      cacheEligibleInputTokens += normalized.inputTokens;
      cacheEligibleCachedInputTokens += Math.min(normalized.inputTokens, normalized.cachedInputTokens);
    }
    sessionTotals.set(sessionId, (sessionTotals.get(sessionId) ?? 0) + normalized.totalTokens);
    sessionBreakdowns.set(
      sessionId,
      addBreakdown(sessionBreakdowns.get(sessionId) ?? emptyBreakdown(), normalized),
    );
    const trendKey = usageTrendKey(new Date(hour), input.period);
    detailedTrend.set(
      trendKey,
      addBreakdown(detailedTrend.get(trendKey) ?? emptyBreakdown(), normalized),
    );
  }

  const detailIds = input.localHistory?.length ? new Set<string>() : undefined;
  for (const [hour, sessions] of Object.entries(detailed)) {
    const included = inUsagePeriodRange(Date.parse(hour), range);
    if (!included && !detailIds) continue;
    for (const [id, value] of Object.entries(sessions)) {
      detailIds?.add(id);
      if (included) addDetail(hour, id, value);
    }
  }
  const localOrigins = new Map<string, LocalOrigin>();
  const localDays = new Map<string, { tokens: number; sessions: Set<string> }>();
  if (detailIds) {
    for (const bucket of eligibleLocalHistory({ ...input, period: undefined, usageLedgerSnapshot: input.snapshot }, now, detailIds)) {
      const { session, model, hour, totalTokens } = bucket;
      const date = new Date(hour);
      rawBuckets.push([hour, totalTokens]);
      const key = localDayKey(date);
      const day = localDays.get(key) ?? { tokens: 0, sessions: new Set<string>() };
      day.tokens += totalTokens;
      day.sessions.add(session);
      localDays.set(key, day);
      if (!inUsagePeriodRange(date.getTime(), range)) continue;
      const id = session + ":" + model;
      localOrigins.set(id, { session, engine: session.split(":")[1]!, model });
      addDetail(hour, id, bucket);
    }
  }
  // 单趟统计当前周期总量与 24 小时节律分布，保证 totalTokens 与 hourlyRhythm 严格同源
  const { totalTokens, hourlyRhythm, previousTokens, points } =
    aggregatePeriodRawBuckets(rawBuckets, range, previous, input.period);

  // 隐藏仅用于折叠普通会话列表，App 用量排行应包含小助手和群协作在内的全部会话。
  const sessionById = new Map(
    input.sessions.map((session) => [session.id, session]),
  );
  const pricingLookup = input.pricingCatalog
    ? createModelPricingLookup(input.pricingCatalog)
    : undefined;
  const providerById = new Map(input.providers?.map((provider) => [provider.id, provider]));

  let totalCostUsd = 0;
  let totalCacheSavedUsd = 0;
  let matchedRawTokens = 0;
  let eligibleRawTokens = 0;
  const sourceMap = new Map<AppUsageSourceId, { sessionCount: number; tokens: number }>();

  const sessionCostMap = new Map<string, { costUsd?: number; pricing?: ModelPricingEntry }>();
  for (const [sessionId, tokens] of sessionTotals.entries()) {
    if (tokens <= 0) continue;
    const session = sessionById.get(sessionId);
    const ledgerMeta = ledgerSessions[sessionId]?.meta;
    const local = localOrigins.get(sessionId);
    const sourceId = local ? "local" : classifyAppSource(session, ledgerMeta);
    const srcCur = sourceMap.get(sourceId) ?? { sessionCount: 0, tokens: 0 };
    if (!local) srcCur.sessionCount += 1;
    srcCur.tokens += tokens;
    sourceMap.set(sourceId, srcCur);

    if (pricingLookup) {
      const bd = sessionBreakdowns.get(sessionId) ?? emptyBreakdown();
      const eff = Math.max(0, bd.inputTokens - bd.cachedInputTokens) + bd.outputTokens;
      const modelName = local?.model || session?.modelLabel?.trim() || session?.modelOverride?.trim() || ledgerMeta?.model?.trim();
      const eligible = Boolean(modelName && modelName !== UNRECORDED_USAGE_MODEL);
      const pricing = eligible ? pricingLookup(session?.modelOverride) ?? pricingLookup(modelName) : undefined;
      const cost = calculateTokenCost(
        {
          rawTokens: tokens,
          effectiveTokens: eff > 0 ? eff : tokens,
          inputTokens: bd.inputTokens,
          cachedInputTokens: bd.cachedInputTokens,
          outputTokens: bd.outputTokens,
        },
        pricing,
        DEFAULT_FALLBACK_COST_PER_MILLION,
      );
      totalCostUsd += cost.costUsd;
      totalCacheSavedUsd += cost.cacheSavedUsd;
      if (cost.matched) matchedRawTokens += tokens;
      if (eligible) eligibleRawTokens += tokens;
      sessionCostMap.set(sessionId, { costUsd: cost.costUsd, pricing });
    }
  }

  const localSource = sourceMap.get("local");
  if (localSource) localSource.sessionCount = new Set([...localOrigins.values()].map(row => row.session)).size;
  const sessionRows = [...sessionTotals.entries()]
    .map(([sessionId, tokens]) => {
      const session = sessionById.get(sessionId);
      const ledgerMeta = ledgerSessions[sessionId]?.meta;
      const local = localOrigins.get(sessionId);
      if (!local && !session && ledgerMeta?.kind !== "lightweight") return undefined;
      const costInfo = sessionCostMap.get(sessionId);
      const providerConfigId = session ? session.providerConfigId : ledgerMeta?.providerConfigId;
      const providerType = session ? session.provider || session.modelProvider : local?.engine ?? ledgerMeta?.provider;
      const provider = resolveUsageProviderDisplay({ providerConfigId, providerType,
        storedDisplayName: session ? session.providerDisplayName : ledgerMeta?.providerDisplayName, providerById });
      const providerId = providerConfigId?.trim() || providerType || "unknown";
      if (session) {
        const modelLabel = session.modelLabel?.trim() || session.modelOverride?.trim() || UNRECORDED_USAGE_MODEL;
        return {
          sessionId: session.id,
          title: session.title || "未命名会话",
          workspacePath: session.workspacePath,
          modelId: session.modelOverride?.trim() || modelLabel,
          modelLabel,
          providerId,
          provider,
          tokens,
          estimatedCostUsd: costInfo?.costUsd,
          unitPricing: costInfo?.pricing
            ? {
                canonicalId: costInfo.pricing.canonicalId,
                input: costInfo.pricing.input,
                output: costInfo.pricing.output,
                ...(costInfo.pricing.cacheRead !== undefined ? { cacheRead: costInfo.pricing.cacheRead } : {}),
              }
            : undefined,
        };
      }
      const modelLabel = local?.model || ledgerMeta?.model?.trim() || UNRECORDED_USAGE_MODEL;
      return {
        sessionId,
        title: local ? "本机会话" : ledgerMeta?.title || sessionId,
        workspacePath: local ? "本机" : "调度与记忆",
        modelId: modelLabel,
        modelLabel,
        providerId,
        provider,
        tokens,
        estimatedCostUsd: costInfo?.costUsd,
        unitPricing: costInfo?.pricing
          ? {
              canonicalId: costInfo.pricing.canonicalId,
              input: costInfo.pricing.input,
              output: costInfo.pricing.output,
              ...(costInfo.pricing.cacheRead !== undefined ? { cacheRead: costInfo.pricing.cacheRead } : {}),
            }
          : undefined,
      };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
    .sort((left, right) => right.tokens - left.tokens);
  const visibleRows = sessionRows.filter(row => sessionById.get(row.sessionId)?.internalOrigin !== "botgroup");
  const topSessions = visibleRows.slice(0, 20).map(({
    modelId: _modelId,
    modelLabel: _modelLabel,
    providerId: _providerId,
    provider: _provider,
    estimatedCostUsd: _cost,
    unitPricing: _pricing,
    ...row
  }) => row);
  const activeValues = [...sessionTotals.values()].filter((value) => value > 0).sort((left, right) => left - right);
  const trend = points.map((point) => ({
    ...point,
    ...(detailedTrend.get(point.key) ?? emptyBreakdown()),
    tokens: point.tokens,
  }));
  const peak = trend.reduce(
    (current, point) => point.tokens > current.tokens ? point : current,
    trend[0] ?? { label: "--", tokens: 0 },
  );
  const effectiveTokens = Math.max(0, breakdown.inputTokens - breakdown.cachedInputTokens) + breakdown.outputTokens;
  const sessionRankings: AppUsageRankingRow[] = visibleRows.slice(0, 20).map((row) => ({
    id: row.sessionId,
    sessionId: row.sessionId,
    label: row.title,
    sublabel: row.workspacePath,
    count: 1,
    tokens: row.tokens,
    ...(row.estimatedCostUsd !== undefined ? { estimatedCostUsd: roundUsd(row.estimatedCostUsd) } : {}),
  }));

  const sourceTotal = [...sourceMap.values()].reduce((acc, s) => acc + s.tokens, 0);
  const sourceBreakdown: AppUsageSourceBreakdownRow[] = [...sourceMap.entries()]
    .map(([id, item]) => ({
      id,
      label: APP_SOURCE_LABELS[id],
      sessionCount: item.sessionCount,
      tokens: item.tokens,
      sharePercent: percent(item.tokens, sourceTotal),
    }))
    .sort((a, b) => b.tokens - a.tokens);

  const providerBreakdown = buildProviderBreakdown(sessionRows);
  const dailyActivity = buildAppDailyActivity(input.snapshot, rawBuckets, now, localDays, input.usageHistorySupplement);

  const estimatedCost: AppUsageEstimatedCost | undefined = input.pricingCatalog
    ? {
        currency: "USD",
        amount: roundUsd(
          detailedTotal > 0
            ? totalCostUsd
            : (effectiveTokens / 1_000_000) * DEFAULT_FALLBACK_COST_PER_MILLION,
        ),
        cacheSavedAmount: roundUsd(totalCacheSavedUsd),
        pricingSource: input.pricingCatalog.source,
        ...(input.pricingCatalog.fetchedAt ? { pricingUpdatedAt: input.pricingCatalog.fetchedAt } : {}),
        matchedTokenPercent: percent(matchedRawTokens, eligibleRawTokens),
      }
    : undefined;

  return {
    period: input.period,
    ...(selectedDate ? { selectedDate } : {}),
    generatedAt: now.toISOString(),
    totalTokens,
    comparisonPercent: previous ? percentChange(totalTokens, previousTokens) : null,
    breakdownAvailable: totalTokens === 0 || detailedTotal === totalTokens,
    breakdown,
    metrics: {
      activeSessions: activeValues.length,
      averageTokensPerSession: activeValues.length === 0 ? 0 : Math.round(detailedTotal / activeValues.length),
      medianTokensPerSession: median(activeValues),
      peakLabel: peak.label,
      peakTokens: peak.tokens,
      effectiveTokens,
      cacheHitRate: cacheEligibleInputTokens > 0 && detailedTotal === totalTokens
        ? percent(cacheEligibleCachedInputTokens, cacheEligibleInputTokens)
        : undefined,
      outputRate: percent(breakdown.outputTokens, detailedTotal),
      topThreeRate: percent(
        [...activeValues].sort((left, right) => right - left).slice(0, 3).reduce((sum, value) => sum + value, 0),
        detailedTotal,
      ),
    },
    trend,
    topSessions,
    rankings: {
      sessions: sessionRankings,
      workspaces: aggregateRankings(
        sessionRows,
        (row) => row.workspacePath || "未设置工作区",
        (row) => row.workspacePath || "未设置工作区",
        (row) => `${row.provider} · ${row.modelLabel}`,
      ),
      models: aggregateRankings(
        sessionRows,
        (row) => `${row.providerId}:${row.modelId}`,
        (row) => row.modelLabel,
        (row) => row.provider,
        true,
        (row, existing) => ({
          label: row.modelLabel === row.modelId && existing ? existing.label : row.modelLabel,
          sublabel: existing && isWeakUsageProviderLabel(row.provider, row.providerId) ? existing.sublabel : row.provider,
        }),
      ),
    },
    ...(estimatedCost ? { estimatedCost } : {}),
    ...(sourceBreakdown.length > 0 ? { sourceBreakdown } : {}),
    dailyActivity,
    hourlyRhythm,
    ...(providerBreakdown.length > 0 ? { providerBreakdown } : {}),
  };
}

function previousRange(period: AppUsagePeriod, range: UsagePeriodRange): UsagePeriodRange | undefined {
  if (period === "all") return undefined;
  const start = new Date(range.startMs);
  if (period === "this_month") {
    start.setMonth(start.getMonth() - 1);
    // 以已过毫秒对齐，短月最多算到本月零点之前。
    const end = start.getTime() + (range.endMs - range.startMs);
    return { startMs: start.getTime(), endMs: Math.min(end, range.startMs), endExclusive: end >= range.startMs };
  }
  const days = period === "this_week" || period === "7d" ? 7 : period === "30d" ? 30 : 1;
  start.setDate(start.getDate() - days);
  if (period === "this_week") {
    const end = new Date(range.endMs);
    end.setDate(end.getDate() - 7);
    return { startMs: start.getTime(), endMs: end.getTime(), endExclusive: false };
  }
  return { startMs: start.getTime(), endMs: range.startMs, endExclusive: true };
}

function hourlyPeriod(period: AppUsagePeriod): boolean {
  return period === "today" || period === "yesterday" || period === "date";
}

function usageTrendKey(date: Date, period: AppUsagePeriod): string {
  if (hourlyPeriod(period)) return floorHour(date).toISOString();
  return period === "all" ? localMonthKey(date) : localDayKey(date);
}

function trendAxis(period: AppUsagePeriod, range: UsagePeriodRange) {
  const points = new Map<string, { key: string; label: string; tokens: number }>();
  if (hourlyPeriod(period)) {
    const last = range.endExclusive ? 23 : new Date(range.endMs).getHours();
    for (let hour = 0; hour <= last; hour++) {
      const date = new Date(range.startMs);
      date.setHours(hour);
      // 夏令时跳过的本地小时保留空桶，避免覆盖下一小时。
      if (date.getHours() !== hour) date.setTime(date.getTime() - 1);
      const key = date.toISOString();
      points.set(key, { key, label: `${hour}:00`, tokens: 0 });
    }
  } else if (period !== "all") {
    const date = new Date(range.startMs);
    while (date.getTime() <= range.endMs) {
      const key = localDayKey(date);
      points.set(key, { key, label: `${date.getMonth() + 1}/${date.getDate()}`, tokens: 0 });
      date.setDate(date.getDate() + 1);
    }
  }
  return points;
}

function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return current <= 0 ? 0 : null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function floorHour(date: Date): Date {
  const value = new Date(date);
  value.setMinutes(0, 0, 0);
  return value;
}

function localMonthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function emptyBreakdown(): UsageLedgerTokenBreakdown {
  return { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };
}

function normalizeBreakdown(value: Partial<UsageLedgerTokenBreakdown>): UsageLedgerTokenBreakdown {
  return {
    totalTokens: Math.max(0, Math.trunc(value.totalTokens ?? 0)),
    inputTokens: Math.max(0, Math.trunc(value.inputTokens ?? 0)),
    cachedInputTokens: Math.max(0, Math.trunc(value.cachedInputTokens ?? 0)),
    outputTokens: Math.max(0, Math.trunc(value.outputTokens ?? 0)),
    reasoningOutputTokens: Math.max(0, Math.trunc(value.reasoningOutputTokens ?? 0)),
  };
}

function addBreakdown(left: UsageLedgerTokenBreakdown, right: UsageLedgerTokenBreakdown): UsageLedgerTokenBreakdown {
  return {
    totalTokens: left.totalTokens + right.totalTokens,
    inputTokens: left.inputTokens + right.inputTokens,
    cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    reasoningOutputTokens: left.reasoningOutputTokens + right.reasoningOutputTokens,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const middle = Math.floor(values.length / 2);
  return values.length % 2 === 0
    ? Math.round((values[middle - 1] + values[middle]) / 2)
    : values[middle];
}

function percent(value: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((value / total) * 1000) / 10;
}

function roundUsd(value: number): number {
  return Math.round(Math.max(0, value) * 100) / 100;
}

function classifyAppSource(
  session: RemoteSession | undefined,
  ledgerMeta?: UsageLedgerSessionMeta,
): AppUsageSourceId {
  if (!session) {
    if (ledgerMeta?.kind === "lightweight") {
      return ledgerMeta.usageSource === "memory" ? "memory" : "botgroup";
    }
    return "archived";
  }
  if (session.internalOrigin === "botgroup") return "botgroup";
  if (
    session.internalOrigin === "taskbot"
    || session.internalOrigin === "heartbeat"
    || session.internalOrigin === "schedule"
  ) {
    return "taskbot";
  }
  const title = (session.title ?? "").trim();
  if (title.startsWith("[群协作]") || title.startsWith("群协作")) return "botgroup";
  if (
    title.startsWith("[小助手")
    || title.startsWith(TASKBOT_SESSION_TITLE_PREFIX)
    || title.startsWith("[巡检]")
    || title.startsWith("[主动巡检]")
    || Boolean(session.hiddenAt)
  ) {
    return "taskbot";
  }
  return "session";
}

function aggregateRankings<
  T extends { tokens: number; estimatedCostUsd?: number; unitPricing?: AppUsageModelUnitPricing },
>(
  rows: T[],
  idOf: (row: T) => string,
  labelOf: (row: T) => string,
  sublabelOf: (row: T) => string,
  includeUnitPricing = false,
  resolveLabels?: (row: T, existing: AppUsageRankingRow | undefined) => Pick<AppUsageRankingRow, "label" | "sublabel">,
): AppUsageRankingRow[] {
  const groups = new Map<string, AppUsageRankingRow>();
  for (const row of rows) {
    const id = idOf(row);
    const existing = groups.get(id);
    const nextCost =
      row.estimatedCostUsd !== undefined
        ? (existing?.estimatedCostUsd ?? 0) + row.estimatedCostUsd
        : existing?.estimatedCostUsd;
    groups.set(id, {
      id,
      ...(resolveLabels?.(row, existing) ?? { label: labelOf(row), sublabel: sublabelOf(row) }),
      count: (existing?.count ?? 0) + 1,
      tokens: (existing?.tokens ?? 0) + row.tokens,
      ...(nextCost !== undefined ? { estimatedCostUsd: nextCost } : {}),
      ...(includeUnitPricing && (existing?.unitPricing || row.unitPricing)
        ? { unitPricing: existing?.unitPricing ?? row.unitPricing }
        : {}),
    });
  }
  return [...groups.values()]
    .sort((left, right) => right.tokens - left.tokens)
    .slice(0, 20)
    .map((row) => ({
      ...row,
      ...(row.estimatedCostUsd !== undefined
        ? { estimatedCostUsd: roundUsd(row.estimatedCostUsd) }
        : {}),
    }));
}

/** 单趟聚合周期内原始 Token 总量与 24 小时节律分布 */
function aggregatePeriodRawBuckets(
  buckets: Array<[string, number]>,
  range: UsagePeriodRange,
  previous: UsagePeriodRange | undefined,
  period: AppUsagePeriod,
) {
  const axis = trendAxis(period, range);
  let previousTokens = 0;
  const hourTotals = new Array<number>(24).fill(0);
  let totalTokens = 0;

  for (const [hour, tokens] of buckets) {
    const time = Date.parse(hour);
    if (previous && inUsagePeriodRange(time, previous)) previousTokens += Math.max(0, Math.trunc(tokens));
    if (!inUsagePeriodRange(time, range)) continue;
    const count = Math.max(0, Math.trunc(tokens));
    const date = new Date(time);
    const key = usageTrendKey(date, period);
    const point = axis.get(key);
    if (point) point.tokens += count;
    else axis.set(key, { key, label: `${date.getFullYear()}/${date.getMonth() + 1}`, tokens: count });
    totalTokens += count;
    const localHour = date.getHours();
    hourTotals[localHour]! += count;
  }

  const rhythmBuckets: AppUsageHourlyBucket[] = [];
  let peakHour: AppUsageHourlyBucket | null = null;
  for (let hour = 0; hour < 24; hour += 1) {
    const tokens = hourTotals[hour]!;
    const bucket: AppUsageHourlyBucket = {
      hour,
      tokens,
      sharePercent: percent(tokens, totalTokens),
    };
    rhythmBuckets.push(bucket);
    // 同值保持较小小时（严格 > 判断）
    if (tokens > 0 && (!peakHour || tokens > peakHour.tokens)) {
      peakHour = bucket;
    }
  }

  return {
    totalTokens,
    previousTokens,
    points: [...axis.values()].sort((a, b) => a.key.localeCompare(b.key)),
    hourlyRhythm: {
      buckets: rhythmBuckets,
      peakHour,
    },
  };
}

/** 复用 sessionRows 按模型源聚合构成与估算费用，保持与 Console 相同弱标签升级规则 */
function buildProviderBreakdown(
  sessionRows: ReadonlyArray<{
    providerId: string;
    provider: string;
    tokens: number;
    estimatedCostUsd?: number;
  }>,
): AppUsageProviderBreakdownRow[] {
  const rows = new Map<
    string,
    {
      id: string;
      label: string;
      sessionCount: number;
      tokens: number;
      estimatedCostUsd?: number;
    }
  >();

  for (const row of sessionRows) {
    if (row.tokens <= 0) continue;
    let acc = rows.get(row.providerId);
    if (!acc) {
      acc = {
        id: row.providerId,
        label: row.provider,
        sessionCount: 0,
        tokens: 0,
      };
      rows.set(row.providerId, acc);
    }
    if (isWeakUsageProviderLabel(acc.label, acc.id) && !isWeakUsageProviderLabel(row.provider, acc.id)) {
      acc.label = row.provider;
    }
    acc.sessionCount += 1;
    acc.tokens += row.tokens;
    if (row.estimatedCostUsd !== undefined) {
      acc.estimatedCostUsd = (acc.estimatedCostUsd ?? 0) + row.estimatedCostUsd;
    }
  }

  const totalTokens = [...rows.values()].reduce((sum, item) => sum + item.tokens, 0);
  return [...rows.values()]
    .map((item) => ({
      id: item.id,
      label: item.label,
      sessionCount: item.sessionCount,
      tokens: item.tokens,
      sharePercent: percent(item.tokens, totalTokens),
      ...(item.estimatedCostUsd !== undefined ? { estimatedCostUsd: roundUsd(item.estimatedCostUsd) } : {}),
    }))
    .sort((left, right) => right.tokens - left.tokens || left.label.localeCompare(right.label));
}
