import test from "node:test";
import assert from "node:assert/strict";
import { buildAppUsageSummary, parseAppUsagePeriod } from "./app-usage-summary.js";
import type { UsageLedgerSnapshot } from "./usage-ledger.js";

const snapshot: UsageLedgerSnapshot = {
  version: 3,
  sessions: {},
  hourlyBuckets: {},
  rawHourlyBuckets: {
    "2026-07-11T10:00:00.000Z": 100,
    "2026-07-12T08:00:00.000Z": 300,
  },
  detailedHourlyBuckets: {
    "2026-07-12T08:00:00.000Z": {
      "session-a": { totalTokens: 300, inputTokens: 220, cachedInputTokens: 50, outputTokens: 70, reasoningOutputTokens: 10 },
    },
  },
};

test("App 用量汇总将新旧智能体标题归入同一来源", () => {
  for (const title of ["[小助手] 开发", "[智能体] 开发"]) {
    const summary = buildAppUsageSummary({
      now: new Date("2026-07-12T09:00:00.000Z"),
      period: "today",
      snapshot,
      sessions: [{ id: "session-a", title, workspacePath: "/repo" } as never],
    });
    assert.deepEqual(summary.sourceBreakdown, [
      { id: "taskbot", label: "智能体", sessionCount: 1, tokens: 300, sharePercent: 100 },
    ]);
  }
});

test("App 用量汇总按周期返回一致的总量、构成和排行", () => {
  const summary = buildAppUsageSummary({
    now: new Date("2026-07-12T09:00:00.000Z"),
    period: "today",
    snapshot,
    sessions: [{ id: "session-a", title: "测试会话", workspacePath: "/repo" } as never],
  });
  assert.equal(summary.totalTokens, 300);
  assert.equal(summary.breakdown.inputTokens, 220);
  assert.equal(summary.topSessions[0]?.tokens, 300);
  assert.equal(summary.comparisonPercent, 200);
  assert.equal(summary.metrics.activeSessions, 1);
  assert.equal(summary.metrics.averageTokensPerSession, 300);
  assert.equal(summary.metrics.medianTokensPerSession, 300);
  assert.equal(summary.metrics.cacheHitRate, 22.7);
  assert.equal(summary.metrics.outputRate, 23.3);
  assert.equal(summary.metrics.topThreeRate, 100);
  assert.equal(summary.rankings.workspaces[0]?.label, "/repo");
  assert.equal(summary.rankings.models[0]?.label, "未记录模型");
  assert.equal(summary.trend.at(-2)?.inputTokens, 220);
});

test("旧账本不伪造构成和排行", () => {
  const summary = buildAppUsageSummary({
    now: new Date("2026-07-12T09:00:00.000Z"),
    period: "today",
    snapshot: { ...snapshot, detailedHourlyBuckets: undefined },
    sessions: [],
  });
  assert.equal(summary.totalTokens, 300);
  assert.equal(summary.breakdownAvailable, false);
  assert.deepEqual(summary.topSessions, []);
});

test("App 用量汇总在千会话和两年小时桶下保持固定响应规模", () => {
  const now = new Date("2026-07-12T09:00:00.000Z");
  const rawHourlyBuckets: Record<string, number> = {};
  for (let offset = 0; offset < 24 * 365 * 2; offset += 1) {
    rawHourlyBuckets[new Date(now.getTime() - offset * 3_600_000).toISOString()] = 10;
  }
  const detailedHourlyBuckets: NonNullable<UsageLedgerSnapshot["detailedHourlyBuckets"]> = {};
  const currentHour = new Date("2026-07-12T09:00:00.000Z").toISOString();
  detailedHourlyBuckets[currentHour] = Object.fromEntries(
    Array.from({ length: 1000 }, (_, index) => [
      `session-${index}`,
      { totalTokens: index + 1, inputTokens: index + 1, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
    ]),
  );
  const startedAt = performance.now();
  const summary = buildAppUsageSummary({
    now,
    period: "all",
    snapshot: { version: 3, sessions: {}, hourlyBuckets: {}, rawHourlyBuckets, detailedHourlyBuckets },
    sessions: Array.from({ length: 1000 }, (_, index) => ({
      id: `session-${index}`,
      title: `会话 ${index}`,
      workspacePath: "/repo",
    })) as never,
  });
  const elapsedMs = performance.now() - startedAt;

  assert.equal(summary.topSessions.length, 20);
  assert.ok(summary.trend.length <= 25);
  assert.ok(elapsedMs < 500, `聚合耗时 ${elapsedMs.toFixed(1)}ms`);
});

test("App 用量汇总纳入轻量调度与记忆蒸馏记录且不污染普通会话", async () => {
  const { UsageLedgerStore } = await import("./usage-ledger.js");
  const ledger = new UsageLedgerStore();
  ledger.recordLightweightUsage({
    channel: "botgroup-router",
    providerId: "prov-ds",
    providerName: "DeepSeek",
    providerType: "openai-compatible",
    model: "deepseek-v4-1-flash-1017",
    usage: { inputTokens: 600, cachedInputTokens: 100, outputTokens: 80, totalTokens: 680 },
    timestamp: "2026-12-04T06:10:00.000Z",
  });
  ledger.recordLightweightUsage({
    channel: "memory-distill",
    providerId: "prov-ds",
    providerName: "DeepSeek",
    providerType: "openai-compatible",
    model: "deepseek-v4-1-flash-1017",
    usage: { inputTokens: 400, cachedInputTokens: 0, outputTokens: 50, totalTokens: 450 },
    timestamp: "2026-12-04T06:20:00.000Z",
  });

  const summary = buildAppUsageSummary({
    now: new Date("2026-12-04T06:30:00.000Z"),
    period: "7d",
    snapshot: ledger.toSnapshot(),
    sessions: [],
  });

  assert.equal(summary.totalTokens, 1_130);
  assert.deepEqual(
    summary.rankings.models.map((m) => [m.label, m.tokens]),
    [["deepseek-v4-1-flash-1017", 1_130]],
  );
  assert.deepEqual(
    summary.sourceBreakdown?.map((s) => [s.id, s.tokens]),
    [
      ["botgroup", 680],
      ["memory", 450],
    ],
  );
  // 纯轻量调用不计入缓存命中率
  assert.equal(summary.metrics.cacheHitRate, undefined);
});

test("App 用量汇总剔除无状态 HTTP 轻量调用出缓存命中率，但完整保留总量与占比", () => {
  const mixedSnapshot: UsageLedgerSnapshot = {
    version: 3,
    sessions: {
      "session-main": {
        sessionId: "session-main",
        totalTokens: 300,
        lastTokens: 300,
        rawTotalTokens: 1_100,
        rawLastTokens: 1_100,
        updatedAt: "2026-12-06T08:00:00.000Z",
      },
      "lw:botgroup-router:prov-ds:deepseek-v4-1-flash-1017": {
        sessionId: "lw:botgroup-router:prov-ds:deepseek-v4-1-flash-1017",
        totalTokens: 4_500,
        lastTokens: 4_500,
        rawTotalTokens: 4_500,
        rawLastTokens: 4_500,
        updatedAt: "2026-12-06T08:10:00.000Z",
        meta: {
          kind: "lightweight",
          usageSource: "botgroup",
          channel: "botgroup-router",
          provider: "openai-compatible",
          providerConfigId: "prov-ds",
          providerDisplayName: "DeepSeek",
          model: "deepseek-v4-1-flash-1017",
          title: "群聊智能调度 · deepseek-v4-1-flash-1017",
        },
      },
    },
    hourlyBuckets: { "2026-12-06T08:00:00.000Z": 4_800 },
    rawHourlyBuckets: { "2026-12-06T08:00:00.000Z": 5_600 },
    detailedHourlyBuckets: {
      "2026-12-06T08:00:00.000Z": {
        "session-main": { totalTokens: 1_100, inputTokens: 1_000, cachedInputTokens: 800, outputTokens: 100, reasoningOutputTokens: 0 },
        "lw:botgroup-router:prov-ds:deepseek-v4-1-flash-1017": { totalTokens: 4_500, inputTokens: 4_000, cachedInputTokens: 0, outputTokens: 500, reasoningOutputTokens: 0 },
      },
    },
  };

  const summary = buildAppUsageSummary({
    now: new Date("2026-12-06T09:00:00.000Z"),
    period: "today",
    snapshot: mixedSnapshot,
    sessions: [{ id: "session-main", title: "主会话", workspacePath: "/repo" } as never],
  });

  // 总量、模型排行、来源占比完整保留轻量调用
  assert.equal(summary.totalTokens, 5_600);
  assert.equal(summary.rankings.models.find((m) => m.label === "deepseek-v4-1-flash-1017")?.tokens, 4_500);
  assert.equal(summary.sourceBreakdown?.find((s) => s.id === "botgroup")?.tokens, 4_500);
  // 缓存命中率仅统计常规会话（800 / 1000 = 80%），不被 4000 轻量输入拉低
  assert.equal(summary.metrics.cacheHitRate, 80);
});

test("群用量保留真实汇总，普通排行不返回群会话", () => {
  const summary = buildAppUsageSummary({
    now: new Date("2026-07-12T09:00:00.000Z"),
    period: "today",
    snapshot,
    sessions: [{ id: "session-a", title: "群内部任务", internalOrigin: "botgroup", workspacePath: "/repo" } as never],
  });
  assert.equal(summary.sourceBreakdown?.find(row => row.id === "botgroup")?.tokens, 300);
  assert.deepEqual(summary.topSessions, []);
  assert.deepEqual(summary.rankings.sessions, []);
});

test("30d 周期窗口、30 天自然日趋势、前 30 天环比及非法 period 400 校验", async () => {
  const { handleConsoleApiRoutes } = await import("./routes/console-api-routes.js");
  const now = new Date("2026-07-30T15:20:00.000Z");
  const isoDayHour = (dayOffsetFromNow: number, hourOffset = 0) => {
    const d = new Date(now);
    d.setHours(10 + hourOffset, 0, 0, 0);
    d.setDate(d.getDate() - dayOffsetFromNow);
    return d.toISOString();
  };

  const rangeSnapshot: UsageLedgerSnapshot = {
    version: 3,
    sessions: {},
    hourlyBuckets: {},
    rawHourlyBuckets: {
      // 当前 30d 窗口内（第 29 天前与今天）：200 + 400 = 600
      [isoDayHour(29)]: 200,
      [isoDayHour(0)]: 400,
      // 前 30d 对比窗口内（第 30 天前）：300，环比应为 +100%
      [isoDayHour(30)]: 300,
      // 超过前 30d 窗口之外（第 61 天前）：不应计入
      [isoDayHour(61)]: 999,
    },
    detailedHourlyBuckets: {
      [isoDayHour(29)]: {
        "s-1": { totalTokens: 200, inputTokens: 150, cachedInputTokens: 0, outputTokens: 50, reasoningOutputTokens: 0 },
      },
      [isoDayHour(0)]: {
        "s-1": { totalTokens: 400, inputTokens: 300, cachedInputTokens: 100, outputTokens: 100, reasoningOutputTokens: 0 },
      },
    },
  };

  assert.equal(parseAppUsagePeriod("30d"), "30d");
  assert.equal(parseAppUsagePeriod("90d"), undefined);

  const summary = buildAppUsageSummary({
    now,
    period: "30d",
    snapshot: rangeSnapshot,
    sessions: [{ id: "s-1", title: "30天测试", workspacePath: "/repo" } as never],
  });
  assert.equal(summary.period, "30d");
  assert.equal(summary.totalTokens, 600);
  assert.equal(summary.comparisonPercent, 100);
  assert.equal(summary.trend.length, 30);
  assert.equal(summary.trend[0]?.tokens, 200);
  assert.equal(summary.trend.at(-1)?.tokens, 400);

  // 验证 /api/usage/summary 路由放行 period=30d 并对非法值返回新 400 提示
  const routeResult = (periodQuery: string) =>
    new Promise<{ status: number; body: Record<string, unknown> }>(async (resolve) => {
      let status = 200;
      const res = {
        statusCode: 200,
        setHeader() {},
        writeHead(code: number) {
          status = code;
          this.statusCode = code;
        },
        end(payload?: string | Buffer) {
          resolve({ status, body: JSON.parse(String(payload ?? "{}")) });
        },
      };
      await handleConsoleApiRoutes(
        {
          req: { method: "GET", headers: {} } as never,
          res: res as never,
          method: "GET",
          pathname: "/api/usage/summary",
          url: `/api/usage/summary?period=${periodQuery}`,
          requestUrl: new URL(`http://127.0.0.1/api/usage/summary?period=${periodQuery}`),
          authorizedAsUser: true,
        } as never,
        {
          config: {} as never,
          usageLedgerStore: { toSnapshot: () => rangeSnapshot },
          sessionManager: { listSessions: () => [] },
          unifiedProviderService: { getAllProviders: () => [] },
          consoleDashboard: {
            appUsageCacheFor: () => ({ get: (_now: Date, compute: () => Promise<unknown>) => compute() }),
          },
        } as never,
      );
    });

  const invalidRes = await routeResult("invalid");
  assert.equal(invalidRes.status, 400);
  assert.equal(invalidRes.body.error, "invalid_usage_period");
  assert.equal(invalidRes.body.message, "period 仅支持 today、yesterday、this_week、this_month、7d、30d、all 或 date。");

  for (const bad of ["", "2026-02-31", "2025-02-29", "2026-1-01", "9999-12-31", "2024-02-29%20"]) {
    const res = await routeResult("date" + (bad ? "&date=" + bad : ""));
    assert.equal(res.status, 400);
    assert.equal(res.body.error, "invalid_usage_date");
  }
  const leap = await routeResult("date&date=2024-02-29");
  assert.equal(leap.body.selectedDate, "2024-02-29");
  for (const p of ["yesterday", "this_week", "this_month"]) {
    const res = await routeResult(p + "&date=invalid");
    assert.equal(res.body.period, p);
    assert.equal(res.body.selectedDate, undefined);
  }
  const okRes = await routeResult("30d");
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.period, "30d");
  assert.equal((okRes.body.trend as unknown[]).length, 30);
});

test("dailyActivity 固定 84 天含昨日不断连 streak、同值取新 peakDay 与老账本回退", () => {
  const now = new Date("2026-07-12T08:30:00.000");
  const dayIso = (daysAgo: number, hour = 9) => {
    const d = new Date(now);
    d.setHours(hour, 0, 0, 0);
    d.setDate(d.getDate() - daysAgo);
    return d.toISOString();
  };
  const localYmd = (daysAgo: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() - daysAgo);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  // 今日(0)为 0，昨日(1)与前日(2)活跃 -> currentStreak=2；更早期(10,11,12)连续3天 -> longestStreak=3；
  // 第11天与第1天同为峰值 500 -> peakDay 应取较新日期(第1天)；第90天超出84天窗口应忽略；未来时间应忽略
  const snap: UsageLedgerSnapshot = {
    version: 3,
    sessions: {},
    hourlyBuckets: {},
    rawHourlyBuckets: {
      [dayIso(1)]: 500,
      [dayIso(2)]: 200,
      [dayIso(10)]: 100,
      [dayIso(11)]: 500,
      [dayIso(12)]: 100,
      [dayIso(90)]: 9_999,
      [dayIso(-1)]: 8_888,
    },
    detailedHourlyBuckets: {
      [dayIso(1)]: {
        "s-a": { totalTokens: 300, inputTokens: 300, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
        "s-b": { totalTokens: 200, inputTokens: 200, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
      },
      [dayIso(2)]: {
        "s-a": { totalTokens: 200, inputTokens: 200, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
      },
      [dayIso(10)]: {
        "s-a": { totalTokens: 100, inputTokens: 100, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
      },
      [dayIso(11)]: {
        "s-a": { totalTokens: 500, inputTokens: 500, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
      },
      [dayIso(12)]: {
        "s-a": { totalTokens: 100, inputTokens: 100, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
      },
      [dayIso(90)]: {
        "s-a": { totalTokens: 9_999, inputTokens: 9_999, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
      },
      [dayIso(-1)]: {
        "s-a": { totalTokens: 8_888, inputTokens: 8_888, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
      },
    },
  };

  // 即使请求 period="today"，dailyActivity 仍固定返回 84 天窗口
  const summary = buildAppUsageSummary({ now, period: "today", snapshot: snap, sessions: [] });
  assert.equal(summary.dailyActivity?.windowDays, 84);
  assert.equal(summary.dailyActivity?.days.length, 84);
  assert.equal(summary.dailyActivity?.days.at(-1)?.date, localYmd(0));
  assert.equal(summary.dailyActivity?.days.at(-2)?.sessionCount, 2);
  assert.equal(summary.dailyActivity?.currentStreak, 2);
  assert.equal(summary.dailyActivity?.longestStreak, 3);
  assert.equal(summary.dailyActivity?.activeDays, 5);
  assert.deepEqual(summary.dailyActivity?.peakDay, { date: localYmd(1), tokens: 500 });

  // 老账本无 detailedHourlyBuckets 时回退 rawHourlyBuckets，sessionCount 为 0
  const legacy = buildAppUsageSummary({
    now,
    period: "today",
    snapshot: { ...snap, detailedHourlyBuckets: undefined },
    sessions: [],
  });
  assert.equal(legacy.dailyActivity?.days.length, 84);
  assert.equal(legacy.dailyActivity?.days.at(-2)?.tokens, 500);
  assert.equal(legacy.dailyActivity?.days.at(-2)?.sessionCount, 0);
  assert.equal(legacy.dailyActivity?.currentStreak, 2);

  // 空账本返回全 0 结构
  const empty = buildAppUsageSummary({
    now,
    period: "today",
    snapshot: { version: 3, sessions: {}, hourlyBuckets: {} },
    sessions: [],
  });
  assert.equal(empty.dailyActivity?.days.length, 84);
  assert.equal(empty.dailyActivity?.currentStreak, 0);
  assert.equal(empty.dailyActivity?.longestStreak, 0);
  assert.equal(empty.dailyActivity?.activeDays, 0);
  assert.equal(empty.dailyActivity?.peakDay, null);
  assert.equal(empty.hourlyRhythm?.buckets.length, 24);
  assert.equal(empty.hourlyRhythm?.peakHour, null);
  assert.equal(empty.providerBreakdown, undefined);
});

test("hourlyRhythm 24 桶同源汇总与 providerBreakdown 弱标签升级及费用口径一致性", async () => {
  const { parseModelsDevApiPayload } = await import("./model-pricing-catalog.js");
  const { buildConsoleUsageAnalytics } = await import("./console-usage-analytics.js");
  const now = new Date("2026-12-07T23:30:00.000");
  const atHour = (hour: number) => {
    const d = new Date(now);
    d.setHours(hour, 0, 0, 0);
    return d.toISOString();
  };

  const snap: UsageLedgerSnapshot = {
    version: 3,
    sessions: {},
    hourlyBuckets: {},
    rawHourlyBuckets: {
      [atHour(2)]: 600,
      [atHour(9)]: 600,
      [atHour(14)]: 400,
    },
    detailedHourlyBuckets: {
      [atHour(2)]: {
        "s-prov1": { totalTokens: 600, inputTokens: 400, cachedInputTokens: 0, outputTokens: 200, reasoningOutputTokens: 0 },
      },
      [atHour(9)]: {
        "s-prov1": { totalTokens: 600, inputTokens: 400, cachedInputTokens: 0, outputTokens: 200, reasoningOutputTokens: 0 },
      },
      [atHour(14)]: {
        "s-prov2": { totalTokens: 400, inputTokens: 300, cachedInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 0 },
      },
    },
  };

  const sessions = [
    {
      id: "s-prov1",
      title: "主开发",
      workspacePath: "/repo",
      providerConfigId: "p-custom",
      provider: "openai-compatible",
      providerDisplayName: "改名前",
      modelOverride: "gpt-test",
      modelLabel: "GPT Test",
    },
    {
      id: "s-prov2",
      title: "官方测试",
      workspacePath: "/repo",
      providerConfigId: "p-codex",
      provider: "codex",
      providerDisplayName: "Codex 官方",
      modelOverride: "gpt-test",
      modelLabel: "GPT Test",
    },
  ] as never;
  const providers = [{ id: "p-custom", displayName: "当前中转源", type: "openai-compatible" }];
  const pricingCatalog = parseModelsDevApiPayload({
    openai: { models: { "gpt-test": { id: "gpt-test", cost: { input: 1, output: 2 } } } },
  });

  const summary = buildAppUsageSummary({ now, period: "today", snapshot: snap, sessions, providers, pricingCatalog });
  const consoleView = buildConsoleUsageAnalytics({
    now,
    period: "today",
    usageLedgerSnapshot: snap,
    sessions,
    providers,
    pricingCatalog,
  });

  // hourlyRhythm 24 桶求和必须严格等于 totalTokens，同值峰值(600)取较小小时(2)
  assert.equal(summary.hourlyRhythm?.buckets.length, 24);
  assert.equal(summary.hourlyRhythm?.buckets.reduce((s, b) => s + b.tokens, 0), summary.totalTokens);
  assert.equal(summary.hourlyRhythm?.buckets[2]?.sharePercent, 37.5);
  assert.equal(summary.hourlyRhythm?.buckets[14]?.sharePercent, 25);
  assert.deepEqual(summary.hourlyRhythm?.peakHour, { hour: 2, tokens: 600, sharePercent: 37.5 });

  // providerBreakdown 与 Console 口径一致（排序、label、sharePercent 与 2 位小数 USD）
  assert.deepEqual(
    summary.providerBreakdown?.map((p) => [p.id, p.label, p.tokens]),
    consoleView.providerBreakdown.map((p) => [p.id, p.label, p.rawTokens]),
  );
  assert.deepEqual(summary.providerBreakdown, [
    {
      id: "p-custom",
      label: "当前中转源",
      sessionCount: 1,
      tokens: 1200,
      sharePercent: 75,
      estimatedCostUsd: 0,
    },
    {
      id: "p-codex",
      label: "Codex 官方",
      sessionCount: 1,
      tokens: 400,
      sharePercent: 25,
      estimatedCostUsd: 0,
    },
  ]);

  // 高单价检验 estimatedCostUsd 保留 2 位小数
  const highCostCatalog = parseModelsDevApiPayload({
    openai: { models: { "gpt-test": { id: "gpt-test", cost: { input: 1000, output: 2000 } } } },
  });
  const costSummary = buildAppUsageSummary({
    now,
    period: "today",
    snapshot: snap,
    sessions,
    providers,
    pricingCatalog: highCostCatalog,
  });
  // s-prov1: 800*1000/1e6 + 400*2000/1e6 = 0.8 + 0.8 = 1.6 USD
  // s-prov2: 300*1000/1e6 + 100*2000/1e6 = 0.3 + 0.2 = 0.5 USD
  assert.equal(costSummary.providerBreakdown?.[0]?.estimatedCostUsd, 1.6);
  assert.equal(costSummary.providerBreakdown?.[1]?.estimatedCostUsd, 0.5);
});

test("本机与托管混合账本对齐 Console，历史日排除次日零点", async () => {
  const { buildConsoleUsageAnalytics } = await import("./console-usage-analytics.js");
  const now = new Date(2026, 11, 1, 12);
  const hours = [new Date(2026, 10, 30), new Date(2026, 10, 30, 23), new Date(2026, 11, 1)]
    .map(d => d.toISOString());
  const tokens = { totalTokens: 10, inputTokens: 10, cachedInputTokens: 2, outputTokens: 0, reasoningOutputTokens: 0 };
  const ledger = { ...snapshot,
    rawHourlyBuckets: Object.fromEntries(hours.map(hour => [hour, 10])),
    detailedHourlyBuckets: Object.fromEntries(hours.map(hour => [hour, { managed: tokens }])),
  };
  const input = { now, sessions: [], snapshot: ledger,
    localHistory: hours.map(hour => ({ hour, session: "local:codex:one", model: "test", ...tokens })) };
  for (const [period, length, expected] of [["yesterday", 24, 40], ["this_week", 2, 60], ["this_month", 1, 20], ["today", 13, 20]] as const) {
    const app = buildAppUsageSummary({ ...input, period });
    const web = buildConsoleUsageAnalytics({ ...input, period, usageLedgerSnapshot: ledger });
    assert.equal(app.totalTokens, expected);
    assert.equal(app.totalTokens, web.tokenBreakdown.rawTotalTokens);
    assert.equal(app.trend.length, length);
    assert.equal(app.trend.reduce((n,p) => n + p.tokens, 0), expected);
    assert.equal(app.metrics.cacheHitRate, 20);
    if (period === "today" || period === "yesterday") {
      const selectedDate = period === "today" ? "2026-12-01" : "2026-11-30";
      assert.deepEqual(buildAppUsageSummary({ ...input, period: "date", selectedDate }),
        { ...app, period: "date", selectedDate });
    }
  }
  const empty = buildAppUsageSummary({ ...input, period: "date", selectedDate: "2026-11-29" });
  assert.equal(empty.metrics.cacheHitRate, undefined);
  assert.equal(empty.trend.length, 24);
  assert.ok(empty.trend.every(p => !p.tokens));
});

test("App 用量缓存按日重置，32 条 LRU 保留近期命中", async () => {
  const { createGatewayConsoleDashboard } = await import("./bootstrap/gateway-console-dashboard.js");
  const { appUsageCacheFor: cache } = createGatewayConsoleDashboard({} as never);
  const now = new Date(2026, 10, 30, 23, 59, 59);
  const first = cache("today", now);
  const second = cache("yesterday", now);
  for (let i = 1; i <= 30; i++) cache("date:2026-11-" + i, now);
  assert.equal(cache("today", now), first);
  cache("all", now);
  assert.notEqual(cache("yesterday", now), second);
  assert.equal(cache("today", now), first);
  assert.notEqual(cache("today", new Date(2026, 11, 1)), first);
});

test("连续活跃跨越 84 天、跨年和夏令时，按本地日回溯，热图指标仍限 84 天", async () => {
  const { UsageLedgerStore } = await import("./usage-ledger.js");
  const now = new Date(2026, 3, 10, 14);
  const hour = (ago: number) => new Date(2026, 3, 10 - ago, 12).toISOString();
  const buckets = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [hour(i), i < 84 ? 1 : 999]));
  const store = new UsageLedgerStore({ version: 1, sessions: {}, hourlyBuckets: buckets });
  store.compactOldBuckets(now);
  const activity = (ledger: UsageLedgerSnapshot) =>
    buildAppUsageSummary({ now, period: "today", sessions: [], snapshot: ledger }).dailyActivity!;
  const result = activity(store.toSnapshot());
  assert.equal(result.currentStreak, 150);
  const raw: Record<string, number> = { ...buckets, [hour(-1)]: 50, invalid: 1 };
  const legacy: UsageLedgerSnapshot = { version: 2, sessions: {}, hourlyBuckets: {}, rawHourlyBuckets: raw };
  const chart = activity(legacy);
  assert.equal(chart.currentStreak, 150);
  assert.equal(chart.days.length, 84);
  assert.equal(chart.windowDays, 84);
  assert.equal(chart.activeDays, 84);
  assert.equal(chart.longestStreak, 84);
  assert.deepEqual(chart.peakDay, { date: "2026-04-10", tokens: 1 });
  raw[hour(0)] = 0;
  assert.equal(activity(legacy).currentStreak, 149);
  raw[hour(100)] = 0;
  assert.equal(activity(legacy).currentStreak, 99);
  raw[hour(1)] = 0;
  assert.equal(activity(legacy).currentStreak, 0);
});

test("明细、本机、原始桶、旧桶与按日补录只按日期并集续接，不从会话总数猜测缺日", () => {
  const now = new Date(2026, 3, 10, 14);
  const hour = (ago: number) => new Date(2026, 3, 10 - ago, 12).toISOString();
  const tokens = { totalTokens: 1, inputTokens: 1, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };
  const detailedHourlyBuckets = Object.fromEntries(Array.from({ length: 86 }, (_, i) => [hour(i), { managed: tokens }]));
  const ledger: UsageLedgerSnapshot = { version: 3, sessions: {}, detailedHourlyBuckets,
    rawHourlyBuckets: { [hour(0)]: 1, [hour(87)]: 5 }, hourlyBuckets: { [hour(88)]: 2, [hour(91)]: 2 } };
  const activity = buildAppUsageSummary({
    now, period: "today", sessions: [], snapshot: ledger,
    localHistory: [86, 90].map(i => ({ hour: hour(i), session: "local:codex:one", model: "test", ...tokens })),
    usageHistorySupplement: { version: 1, generatedAt: now.toISOString(), sourceDatabaseSha256: "0".repeat(64),
      sessions: { old: { rawTokens: 300 } }, daily: {
        "2026-01-11": { rawTokens: 2, effectiveTokens: 1, sessionCount: 1 },
        "2026-04-10": { rawTokens: 50, effectiveTokens: 1, sessionCount: 1 },
      } },
  }).dailyActivity!;
  assert.equal(activity.currentStreak, 90);
  assert.equal(activity.days.at(-1)?.tokens, 1);
  assert.equal(activity.longestStreak, 84);
});
