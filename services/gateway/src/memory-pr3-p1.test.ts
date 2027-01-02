import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  formatCompactRepoMap,
} from "./memory-bridge/fallback-markdown-provider.js";
import {
  hasCodeLocationIntent,
} from "./gateway-memory-capture-policy.js";
import {
  distillConversationBatch,
  filterBatchDistillTurns,
  selectRelevantExistingSummaries,
} from "./memory-bridge/memory-batch-distiller.js";
import {
  MemoryBridgeService,
  searchLocalScopedEntries,
} from "./memory-bridge/memory-bridge-service.js";
import {
  MemoryInjectionLedgerStore,
  buildInjectionScopeKey,
} from "./memory-bridge/memory-injection-ledger.js";
import { DEFAULT_MEMORY_P1_POLICY, MemoryPolicyFlagsStore } from "./memory-bridge/memory-policy-flags.js";
import type { MemoryEntryIndexRecord } from "./memory-bridge/memory-governance-types.js";
import { compactTaskBotMemorySummary } from "./taskbot-prompt.js";
import type { StoredProviderConfig } from "./provider-config.js";

function makeProvider(): StoredProviderConfig {
  return {
    id: "distill-flash",
    name: "Flash",
    type: "openai-compatible",
    enabled: true,
    baseUrl: "http://127.0.0.1:19999/v1",
    apiKey: "test-key",
    models: ["deepseek-v4-1-flash"],
    defaultModel: "deepseek-v4-1-flash",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as StoredProviderConfig;
}

function makeService(dataDir: string, extra?: Partial<ConstructorParameters<typeof MemoryBridgeService>[0]>) {
  return new MemoryBridgeService({
    dataDir,
    openViking: {
      enabled: false,
      requestTimeoutMs: 1_500,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 30_000,
    },
    autoGovernOnStartup: false,
    repoMapDebounceMs: 0,
    ...extra,
  });
}

test("P1-A T05: 同会话增量去重、刷新窗口(6/2轮)、pointer->mandatory跃迁、重建压缩恢复及确认后幂等写入", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-p1-t05-"));
  try {
    const bridge = makeService(dataDir, {
      p1Policy: {
        version: 1,
        global: {
          mode: "active",
          dedupeRefreshTurns: 6,
          mandatoryAnchorTurns: 2,
        },
      },
    });
    await bridge.initialize();

    const projectId = "proj-t05";
    const ctx = { projectId, botId: "backend", canonicalRepoRoot: "/tmp/proj-t05" };

    // 1. 写入一条条件性强制规则 + 一条常驻相关结论
    const ruleRes = await bridge.proposeInternal(
      ctx,
      {
        kind: "rule",
        title: "Android 打包签名环境变量约束",
        content: "构建 Android APK 时必须同时透传 ANDROID_USER_HOME 与 XDG_CONFIG_HOME，严禁使用错误证书指纹。",
        relatedPaths: ["scripts/build_android_apk.sh"],
        promoteToConstitution: true,
      },
      { skipFingerprint: true, pinned: true },
    );
    assert.ok(ruleRes.entry);
    await bridge.governanceStore.writeEntry(
      {
        ...ruleRes.entry!,
        pinned: true,
        applicability: {
          mode: "conditional",
          taskTypes: ["android_build"],
          keywords: ["android", "apk"],
        },
      },
      "构建 Android APK 时必须同时透传 ANDROID_USER_HOME 与 XDG_CONFIG_HOME，严禁使用错误证书指纹。",
    );

    const decisionRes = await bridge.proposeInternal(
      ctx,
      {
        kind: "decision",
        title: "Android APK 首选调试接口说明",
        content: "Android 联调测试脚本默认连接 local_device 调试接口并校验 release 签名。",
        relatedPaths: ["scripts/android_local_device.ps1"],
      },
      { skipFingerprint: true },
    );
    assert.ok(decisionRes.entry);

    // 组装前即使调用两次，Ledger 与 injectedCount 都不得提前写入
    const t1 = await bridge.assemblePromptContextStructured(ctx, "排查 Android APK 签名 scripts/build_android_apk.sh", {
      sessionId: "sess-1",
      contextEpoch: 0,
      turnSeq: 1,
    });
    assert.equal(t1.trace.recalledEntries.length >= 2, true);
    assert.equal(bridge.injectionLedger.sessionCount(), 0);

    // 取消或未采用草稿（accepted=false）：不写 Ledger 不计数
    await bridge.confirmMemoryDelivery({
      requestId: "req-cancel",
      contextGeneration: "gen-cancel",
      ctx,
      sessionId: "sess-1",
      contextEpoch: 0,
      turnSeq: 1,
      accepted: false,
      entries: t1.included.map((i) => ({
        id: i.id,
        uri: i.uri,
        version: i.version,
        representation: i.representation,
        sentAbstract: i.sentAbstract,
        category: i.category,
        mandatory: i.category === "mandatory_rule",
      })),
    });
    assert.equal(bridge.injectionLedger.sessionCount(), 0);

    // 下游确认接受两次相同请求：幂等只计 1 次，并写入 Ledger
    const confirmPayload = {
      requestId: "req-1",
      contextGeneration: "gen-1",
      ctx,
      sessionId: "sess-1",
      contextEpoch: 0,
      turnSeq: 1,
      accepted: true,
      entries: t1.included.map((i) => ({
        id: i.id,
        uri: i.uri,
        version: i.version,
        representation: i.representation,
        sentAbstract: i.sentAbstract,
        category: i.category,
        mandatory: i.category === "mandatory_rule",
      })),
    };
    const c1 = await bridge.confirmMemoryDelivery(confirmPayload);
    const c2 = await bridge.confirmMemoryDelivery(confirmPayload);
    assert.equal(c1.counted, t1.included.length);
    assert.equal(c2.deduplicated, t1.included.length);
    assert.equal(bridge.injectionLedger.sessionCount(), 1);

    // Turn 2: 同主题续聊 -> 普通相关结论跳过并计入 duplicate，强制规则降级单行锚点（pointer）
    const t2 = await bridge.assemblePromptContextStructured(ctx, "继续看 Android APK 签名 scripts/build_android_apk.sh", {
      sessionId: "sess-1",
      contextEpoch: 0,
      turnSeq: 2,
    });
    assert.ok((t2.trace.omittedCounts?.duplicate ?? 0) >= 1, "同会话第2轮应跳过重复常规结论");
    const t2Rule = t2.included.find((i) => i.uri === ruleRes.entry!.uri);
    assert.ok(t2Rule, "强制规则在 2 轮内应保留单行锚点，不得静默消失");
    assert.equal(t2Rule.representation, "pointer");

    // Turn 4 (delta = 3 > mandatoryAnchorTurns=2): 强制规则必须自动恢复 full_abstract
    const t4 = await bridge.assemblePromptContextStructured(ctx, "继续看 Android APK 签名 scripts/build_android_apk.sh", {
      sessionId: "sess-1",
      contextEpoch: 0,
      turnSeq: 4,
    });
    const t4Rule = t4.included.find((i) => i.uri === ruleRes.entry!.uri);
    assert.equal(t4Rule?.representation, "full_abstract");

    // Turn 8 (delta = 7 >= dedupeRefreshTurns=6): 普通结论超过 6 轮刷新窗口后允许重发
    const t8 = await bridge.assemblePromptContextStructured(ctx, "继续看 Android APK 签名 scripts/build_android_apk.sh", {
      sessionId: "sess-1",
      contextEpoch: 0,
      turnSeq: 8,
    });
    const t8Decision = t8.included.find((i) => i.uri === decisionRes.entry!.uri);
    assert.ok(t8Decision, "超过 6 轮刷新窗口应自动允许重发");

    // 重建 / 压缩 / 切项目 (contextEpoch 变更) 必须强制全量恢复
    const tReset = await bridge.assemblePromptContextStructured(ctx, "排查 Android APK 签名 scripts/build_android_apk.sh", {
      sessionId: "sess-1",
      contextEpoch: 0,
      turnSeq: 2,
      isSessionReset: true,
    });
    assert.equal(tReset.included.find((i) => i.uri === ruleRes.entry!.uri)?.representation, "full_abstract");
    assert.ok(tReset.included.some((i) => i.uri === decisionRes.entry!.uri));

    const tCompact = await bridge.assemblePromptContextStructured(ctx, "排查 Android APK 签名 scripts/build_android_apk.sh", {
      sessionId: "sess-1",
      contextEpoch: 0,
      turnSeq: 2,
      contextCompacted: true,
    });
    assert.equal(tCompact.included.find((i) => i.uri === ruleRes.entry!.uri)?.representation, "full_abstract");

    const tEpoch = await bridge.assemblePromptContextStructured(ctx, "排查 Android APK 签名 scripts/build_android_apk.sh", {
      sessionId: "sess-1",
      contextEpoch: 1,
      turnSeq: 2,
    });
    assert.equal(tEpoch.included.find((i) => i.uri === ruleRes.entry!.uri)?.representation, "full_abstract");

    // pointer_only -> mandatory_rule 跃迁测试：第1轮不确定指针，第2轮命中条件必须完整恢复
    const ledger = new MemoryInjectionLedgerStore();
    const sk = buildInjectionScopeKey(ctx);
    ledger.recordConfirmedDelivery({
      requestId: "r-ptr",
      contextGeneration: "g-ptr",
      scopeKey: sk,
      sessionId: "sess-ptr",
      contextEpoch: 0,
      turnSeq: 1,
      accepted: true,
      entries: [
        {
          uri: "viking://resources/projects/proj-t05/rules/cond.md",
          version: 1,
          representation: "pointer",
          sentAbstract: "",
          category: "mandatory_rule",
          mandatory: false,
        },
      ],
    });
    const upgradeDecision = ledger.evaluateEntry({
      scopeKey: sk,
      sessionId: "sess-ptr",
      contextEpoch: 0,
      turnSeq: 2,
      uri: "viking://resources/projects/proj-t05/rules/cond.md",
      version: 1,
      category: "mandatory_rule",
      mandatory: true,
      representation: "full_abstract",
      sentAbstract: "必须完整执行签名校验。",
    });
    assert.equal(upgradeDecision, "inject", "从 pointer_only 跃迁为强制规则必须全量恢复");

    // 容量有界 LRU：超过 500 会话槽与单会话 32 条上限
    for (let s = 0; s < 520; s += 1) {
      ledger.recordConfirmedDelivery({
        requestId: `req-${s}`,
        contextGeneration: `gen-${s}`,
        scopeKey: sk,
        sessionId: `sess-cap-${s}`,
        contextEpoch: 0,
        turnSeq: 1,
        accepted: true,
        entries: [
          {
            uri: `viking://resources/projects/proj-t05/decisions/d-${s}.md`,
            version: 1,
            representation: "full_abstract",
            sentAbstract: "结论内容",
            category: "relevant_conclusion",
            mandatory: false,
          },
        ],
      });
    }
    assert.equal(ledger.sessionCount(), 500);
    for (let e = 0; e < 70; e += 1) {
      ledger.recordConfirmedDelivery({
        requestId: `req-entry-${e}`,
        contextGeneration: `gen-entry-${e}`,
        scopeKey: sk,
        sessionId: "sess-entry-cap",
        contextEpoch: 0,
        turnSeq: e + 1,
        accepted: true,
        entries: [
          {
            uri: `viking://resources/projects/proj-t05/decisions/item-${e}.md`,
            version: 1,
            representation: "full_abstract",
            sentAbstract: `内容-${e}`,
            category: "relevant_conclusion",
            mandatory: false,
          },
        ],
      });
    }
    const snap = ledger.getSessionSnapshot(sk, "sess-entry-cap", 0);
    assert.equal(Object.keys(snap ?? {}).length, 32);

    bridge.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("P1-A/B/C T09: 纯短确认跳过远端且 <=80 tokens；带决策上下文短确认跳过远端但保留关键约束", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-p1-t09-"));
  let remoteFindCalls = 0;
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/api/v1/search/find")) {
      remoteFindCalls += 1;
      return new Response(JSON.stringify({ memories: [], resources: [], skills: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ status: "ok", version: "1.0.0" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const bridge = makeService(dataDir, {
      openViking: {
        enabled: true,
        baseUrl: "http://127.0.0.1:18080",
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      fetchImpl: mockFetch,
      p1Policy: {
        version: 1,
        global: { mode: "active" },
      },
    });
    await bridge.initialize();
    const ctx = { projectId: "proj-t09", canonicalRepoRoot: "/tmp/proj-t09" };

    await bridge.updateOpenVikingConfig({ enabled: false });
    const pinned = await bridge.proposeInternal(
      ctx,
      {
        kind: "rule",
        title: "分支发布与主干合并硬红线",
        content: "禁止跳过隔离分支测试直接合入 origin/main，发布前必须核对构建号与提交摘要。",
        relatedPaths: ["scripts/release_android_app.sh"],
      },
      { skipFingerprint: true, pinned: true },
    );
    await bridge.governanceStore.writeEntry(
      {
        ...pinned.entry!,
        pinned: true,
        applicability: { mode: "always" },
      },
      "禁止跳过隔离分支测试直接合入 origin/main，发布前必须核对构建号与提交摘要。",
    );

    await bridge.proposeInternal(
      ctx,
      {
        kind: "decision",
        title: "方案 1 分阶段合并策略",
        content: "选择方案 1 后禁止并发修改同一构建目录，必须待整合复验通过后再一次性重启 8787。",
        relatedPaths: ["services/gateway/src/index.ts"],
      },
      { skipFingerprint: true },
    );

    await bridge.updateOpenVikingConfig({ enabled: true });
    // 1. 纯短确认（无审批/决策上下文）：跳过远端，控制输出 0~80 tokens
    const pureAck = await bridge.assemblePromptContextStructured(ctx, "继续", {
      hasActiveDecisionContext: false,
    });
    assert.equal(remoteFindCalls, 0);
    assert.equal(pureAck.trace.searchRoute, "skipped");
    assert.ok(pureAck.estimatedTokens <= 80, `期望纯短确认 <= 80 tokens，实际 ${pureAck.estimatedTokens}`);

    // 2. 带审批/决策上下文短确认：同样跳过远端检索，但保留强制规则与原议题关键约束
    const decisionAck = await bridge.assemblePromptContextStructured(
      ctx,
      "选择方案 1 相关议题：方案 1 分阶段合并策略与 8787 重启",
      {
        hasActiveDecisionContext: true,
      },
    );
    assert.equal(remoteFindCalls, 0, "带决策短确认仍应跳过冗余远端向量搜索");
    assert.ok(decisionAck.promptText.includes("分支发布与主干合并硬红线"));
    assert.ok(decisionAck.promptText.includes("方案 1 分阶段合并策略"));

    bridge.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("P1-D T08: 批前低信号/重复过滤、近似 Top<=5、即时纠错、极性/版本/数值反转冲突及模型异常零污染", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-p1-t08-"));
  const provider = makeProvider();
  let llmCalls = 0;
  let mockMode: "normal" | "conflict_numeric" | "timeout" = "normal";
  let lastPrompt = "";

  const mockFetch: typeof fetch = async (_input, init) => {
    llmCalls += 1;
    const parsedBody = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role?: string; content?: string }> };
    const userMsg = parsedBody.messages?.find((m) => m.role === "user")?.content ?? "";
    lastPrompt = userMsg;
    if (mockMode === "timeout") {
      throw new Error("request timeout");
    }
    if (mockMode === "conflict_numeric") {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  items: [
                    {
                      kind: "decision",
                      title: "记忆软超时与预算阈值配置",
                      content: "远程检索软超时必须设为 1500ms，版本号 v1.3.0，禁止降级本地检索。",
                      relatedPaths: ["services/gateway/src/memory-bridge/memory-bridge-service.ts"],
                      confidence: 0.92,
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                items: [
                  {
                    kind: "decision",
                    title: "记忆软超时与预算阈值配置",
                    content: "远程检索软超时必须设为 700ms，版本号 v1.2.0，允许降级本地检索。",
                    relatedPaths: ["services/gateway/src/memory-bridge/memory-bridge-service.ts"],
                    confidence: 0.92,
                  },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    // 1. 批前过滤单元验证：低信号/重复直接 skipped，零 LLM 消耗
    const filteredOnlyNoise = await distillConversationBatch({
      turns: [
        { speakerType: "user", speakerName: "U", content: "好的" },
        { speakerType: "user", speakerName: "U", content: "继续吧" },
        { speakerType: "user", speakerName: "U", content: "收到" },
      ],
      modelTarget: { provider, model: "deepseek-v4-1-flash" },
      fetchImpl: mockFetch,
    });
    assert.equal(filteredOnlyNoise.usedLlm, false);
    assert.equal(filteredOnlyNoise.reason, "filtered_low_signal");
    assert.equal(llmCalls, 0);

    const dedupedBatch = filterBatchDistillTurns([
      { speakerType: "user", speakerName: "U", content: "好的" },
      { speakerType: "bot", speakerName: "B", content: "结论：软超时固定设为 700ms，不阻塞主链路。" },
      { speakerType: "bot", speakerName: "B", content: "  结论：软超时固定设为 700ms，不阻塞主链路。 " },
    ]);
    assert.equal(dedupedBatch.length, 1);

    // 2. 端到端 Service：先写入 8 条已有记忆，验证传给 LLM 的 existingSummaries <= 5
    const bridge = makeService(dataDir, {
      providers: {
        list: () => [provider],
        get: (id) => (id === provider.id ? provider : undefined),
      },
      getDistillSettings: async () => ({
        autoRouteProviderConfigId: provider.id,
        autoRouteModel: "deepseek-v4-1-flash",
      }),
      fetchImpl: mockFetch,
      p1Policy: { version: 1, global: { mode: "active" } },
    });
    await bridge.initialize();
    const ctx = { projectId: "proj-t08", canonicalRepoRoot: "/tmp/proj-t08" };

    for (let i = 0; i < 8; i += 1) {
      await bridge.proposeInternal(
        ctx,
        {
          kind: "digest",
          title: `已有背景事实条目 ${i}`,
          content: `第 ${i} 条独立背景说明，记录非相关的配置详情 ${i * 100}。`,
        },
        { skipFingerprint: true, forceCreate: true },
      );
    }

    const activeScoped = await bridge.governanceStore.listScopedActiveEntries(
      ctx,
      ["viking://resources/projects/proj-t08/"],
    );
    const selected = selectRelevantExistingSummaries(
      activeScoped,
      [
        {
          speakerType: "bot",
          speakerName: "Backend",
          content: "第 3 条独立背景说明与检索策略更新",
        },
      ],
      5,
    );
    assert.ok(selected.length <= 5 && selected.length >= 3);
    assert.ok(selected.every((s) => [...s].length <= 140));

    // user_correction 即时落库不进聚批队列
    const immediateEvent = await bridge.recordTurnWithResult(ctx, {
      sourceType: "user_correction",
      userPrompt: "以后禁止在生产环境启用调试端口",
      summary: "已确认禁止在生产环境开启调试端口，统一改为受控白名单。",
    });
    assert.ok(immediateEvent && immediateEvent.capturedEntries.length === 1);

    // 第一次蒸馏：落库 v1.2.0 + 700ms
    bridge.enqueueBatchTurn({
      key: "session:s-t08",
      channel: "session",
      ctx,
      flushImmediately: true,
      turn: {
        speakerType: "bot",
        speakerName: "Backend",
        content: "定调：远程检索软超时必须设为 700ms，版本号 v1.2.0，允许降级本地检索。",
        relatedPaths: ["services/gateway/src/memory-bridge/memory-bridge-service.ts"],
      },
    });
    await bridge.flushBatchBuffers();
    const matchCountInPrompt = (lastPrompt.match(/^- /gm) ?? []).length;
    assert.ok(matchCountInPrompt <= 5, `传给蒸馏 LLM 的 existingSummaries 不应超过 5 条，实际 ${matchCountInPrompt}`);

    // 第二次蒸馏：数值/版本/极性反转变化 -> 必须生成 conflict_detected 交治理审核，不得静默合并或替换
    mockMode = "conflict_numeric";
    bridge.enqueueBatchTurn({
      key: "session:s-t08-2",
      channel: "session",
      ctx,
      flushImmediately: true,
      turn: {
        speakerType: "bot",
        speakerName: "Backend",
        content: "变更：远程检索软超时必须设为 1500ms，版本号 v1.3.0，禁止降级本地检索。",
        relatedPaths: ["services/gateway/src/memory-bridge/memory-bridge-service.ts"],
      },
    });
    await bridge.flushBatchBuffers();
    const conflicts = await bridge.governanceStore.listConflicts();
    assert.ok(
      conflicts.some((c) => c.status === "open" && c.incomingDraft.content.includes("1500ms")),
      "含极性/版本/数值变化的近似结论必须生成 open conflict_detected 交人工治理",
    );

    // 第三次蒸馏：模型报错/超时 -> items=[] 且绝不原文直灌污染长期记忆
    const entriesCountBeforeErr = (await bridge.governanceStore.listEntries()).length;
    mockMode = "timeout";
    const errRes = await distillConversationBatch({
      turns: [
        {
          speakerType: "bot",
          speakerName: "Backend",
          content: "一条绝对不能在蒸馏异常时被原文直灌进长期记忆的对话记录。",
        },
      ],
      modelTarget: { provider, model: "deepseek-v4-1-flash" },
      fetchImpl: mockFetch,
    });
    assert.equal(errRes.ok, false);
    assert.deepEqual(errRes.items, []);
    bridge.enqueueBatchTurn({
      key: "session:s-t08-err",
      channel: "session",
      ctx,
      flushImmediately: true,
      turn: {
        speakerType: "bot",
        speakerName: "Backend",
        content: "另一条在异常降级场景下绝不直灌落库的流水内容。",
      },
    });
    await bridge.flushBatchBuffers();
    const entriesCountAfterErr = (await bridge.governanceStore.listEntries()).length;
    assert.equal(entriesCountAfterErr, entriesCountBeforeErr);

    bridge.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("P1-Perf: 6,000 条规模本地高置信短路 < 15ms，低置信 700ms 软超时降级本地且迟到结果不改写已发请求", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-p1-perf-"));
  let findCallCount = 0;
  const delayedRemoteFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/api/v1/search/find")) {
      findCallCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      return new Response(
        JSON.stringify({
          memories: [
            {
              uri: "viking://resources/projects/proj-perf/decisions/remote-late.md",
              score: 0.91,
              abstract: "远端迟到的高分记忆结果。",
              tags: ["scope=project", "tier=L2_EXPERIENCE", "status=active"],
            },
          ],
          resources: [],
          skills: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ status: "ok", version: "1.0.0" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const bridge = makeService(dataDir, {
      openViking: {
        enabled: true,
        baseUrl: "http://127.0.0.1:18080",
        requestTimeoutMs: 3_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      fetchImpl: delayedRemoteFetch,
      p1Policy: {
        version: 1,
        global: {
          mode: "active",
          remoteSoftTimeoutMs: 300, // 在单测用更紧凑软超时验证同样机制，同时检查默认 700ms
        },
      },
    });
    // 验证默认策略值确实为 700ms
    const defaultFlags = new MemoryPolicyFlagsStore(path.join(os.tmpdir(), "unused-policy-check"));
    assert.equal(defaultFlags.resolvePolicySync().remoteSoftTimeoutMs, 700);

    await bridge.initialize();
    const ctx = { projectId: "proj-perf", canonicalRepoRoot: "/tmp/proj-perf" };

    // 构建 6,000 条合成索引条目验证 Stage 1 性能与授权隔离
    const syntheticEntries: MemoryEntryIndexRecord[] = [];
    for (let i = 0; i < 5_998; i += 1) {
      syntheticEntries.push({
        id: `mem_syn_${i}`,
        uri: `viking://resources/projects/proj-perf/digests/syn-${i}.md`,
        version: 1,
        title: `合成基准条目 ${i}`,
        scope: "project",
        kind: "digest",
        tier: "L1_CACHE",
        status: "active",
        pinned: false,
        abstract: `第 ${i} 号常规合成摘要，用于测试六千条索引扫描延迟上限。`,
        relatedPaths: [`packages/mod-${i % 40}/file-${i}.ts`],
        projectId: "proj-perf",
        hitCount: 0,
        readCount: 0,
        createdAt: "2026-12-15T00:00:00.000Z",
        updatedAt: "2026-12-15T00:00:00.000Z",
      });
    }
    syntheticEntries.push({
      id: "mem_target_path",
      uri: "viking://resources/projects/proj-perf/decisions/target-path.md",
      version: 1,
      title: "TaskBot 单聊项目隔离契约",
      scope: "project",
      kind: "decision",
      tier: "L2_EXPERIENCE",
      status: "active",
      pinned: false,
      abstract: "切换 boundProjectId 必须递增 contextEpoch 并吊销旧会话 MCP 令牌。",
      relatedPaths: ["services/gateway/src/taskbot-service.ts"],
      projectId: "proj-perf",
      hitCount: 0,
      readCount: 0,
      createdAt: "2026-12-15T01:00:00.000Z",
      updatedAt: "2026-12-15T01:00:00.000Z",
    });
    // 跨项目条目（严禁泄露到 proj-perf 检索中）
    syntheticEntries.push({
      id: "mem_other_proj",
      uri: "viking://resources/projects/proj-other/decisions/secret.md",
      version: 1,
      title: "跨项目机密条目",
      scope: "project",
      kind: "decision",
      tier: "L2_EXPERIENCE",
      status: "active",
      pinned: false,
      abstract: "services/gateway/src/taskbot-service.ts 不得跨越项目授权边界返回。",
      relatedPaths: ["services/gateway/src/taskbot-service.ts"],
      projectId: "proj-other",
      hitCount: 0,
      readCount: 0,
      createdAt: "2026-12-15T01:00:00.000Z",
      updatedAt: "2026-12-15T01:00:00.000Z",
    });

    // 直接注入内存索引验证真实 6,000 条查询速度与授权桶过滤
    const storeAny = bridge.governanceStore as unknown as {
      byId: Map<string, MemoryEntryIndexRecord>;
      byUri: Map<string, MemoryEntryIndexRecord>;
      bucketsDirty: boolean;
    };
    for (const rec of syntheticEntries) {
      storeAny.byId.set(rec.id, rec);
      storeAny.byUri.set(rec.uri, rec);
    }
    storeAny.bucketsDirty = true;

    const scoped6k = await bridge.governanceStore.listScopedActiveEntries(
      ctx,
      ["viking://resources/projects/proj-perf/"],
    );
    assert.ok(scoped6k.length >= 5_999);
    assert.equal(scoped6k.some((e) => e.projectId === "proj-other"), false);

    // 验证纯 Stage 1 扫描延迟 (< 15ms)
    const tLocalStart = performance.now();
    const localOnlyRes = searchLocalScopedEntries(scoped6k, "services/gateway/src/taskbot-service.ts", {
      limit: 5,
    });
    const localElapsedMs = performance.now() - tLocalStart;
    assert.ok(localElapsedMs < 15, `6,000 条本地检索耗时应 < 15ms，实际 ${localElapsedMs.toFixed(2)}ms`);
    assert.equal(localOnlyRes.exactPathHit, true);

    // 混合路径归一化不能丢掉已规范的前缀，也不能把空路径或同名前缀当作父目录。
    const mixed = { ...scoped6k[0]!, relatedPaths: ["src/keep", " ", " /Lib\\Core ", "test/last"] };
    const match = (target: string) =>
      searchLocalScopedEntries([mixed], "", { targetPaths: [target] }).exactPathHit;
    assert.equal(match("src/keep/file.ts"), true);
    assert.equal(match("lib/core/file.ts"), true);
    assert.equal(match("test"), true);
    assert.equal(match("lib/core2"), false);
    assert.deepEqual(mixed.relatedPaths, ["src/keep", " ", " /Lib\\Core ", "test/last"]);

    // 1. 高置信本地短路：跳过 1500ms 远端调用，< 15ms 完成
    // 验证热路径真实延迟（首次执行预热 Policy stat 缓存后再测高置信短路）
    const shortRes = await bridge.searchWithRoute(ctx, "排查 services/gateway/src/taskbot-service.ts 隔离", {
      limit: 5,
    });
    assert.equal(shortRes.searchRoute, "local_short_circuit");
    assert.equal(findCallCount, 0);
    assert.equal(bridge.getUsageStats().findLocalShortCircuit, 1);

    const tShortStart = performance.now();
    const shortRes2 = await bridge.searchWithRoute(ctx, "排查 services/gateway/src/taskbot-service.ts 缓存", {
      limit: 5,
    });
    const shortElapsedMs = performance.now() - tShortStart;
    assert.equal(shortRes2.searchRoute, "local_short_circuit");
    assert.equal(findCallCount, 0);
    assert.ok(shortElapsedMs < 15, `高置信短路应 < 15ms，实际 ${shortElapsedMs.toFixed(2)}ms`);

    // 2. 低置信触发远端，并在 softTimeoutMs 后及时降级本地，迟到结果不得修改已返回数组
    await bridge.testOpenVikingConnection();
    await bridge.updateP1Policy({ patch: { mode: "active", remoteSoftTimeoutMs: 250 }, persist: false });
    const tSoftStart = performance.now();
    const softRes = await bridge.searchWithRoute(ctx, "为什么跨模块架构选型需要演进对比", {
      limit: 5,
    });
    const softElapsedMs = performance.now() - tSoftStart;
    assert.ok(softElapsedMs < 900, `软超时应快速降级本地，实际 ${softElapsedMs.toFixed(2)}ms`);
    const snapshotBeforeLate = JSON.stringify(softRes.hits);
    assert.equal(findCallCount, 1);
    assert.equal(softRes.searchRoute, "remote_timeout_fallback");
    assert.equal(bridge.getUsageStats().findRemoteSoftTimeout, 1);
    assert.equal(bridge.getUsageStats().findRemoteEmpty, 0);

    await new Promise((resolve) => setTimeout(resolve, 1_650));
    assert.equal(JSON.stringify(softRes.hits), snapshotBeforeLate, "迟到远端结果绝不能改写已发送请求结果");

    // 3. 远端正常返回 0 条：findRemoteEmpty 独立 +1，不混入 findRemoteSoftTimeout
    const bridgeEmpty = makeService(path.join(dataDir, "empty-check"), {
      openViking: {
        enabled: true,
        baseUrl: "http://127.0.0.1:18080",
        requestTimeoutMs: 3_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      fetchImpl: async (input) => {
        if (String(input).includes("/api/v1/search/find")) {
          return new Response(JSON.stringify({ memories: [], resources: [], skills: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ status: "ok", version: "1.0.0" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
      p1Policy: { version: 1, global: { mode: "active", remoteSoftTimeoutMs: 700 } },
    });
    await bridgeEmpty.initialize();
    await bridgeEmpty.testOpenVikingConnection();
    const emptyRes = await bridgeEmpty.searchWithRoute(ctx, "一个完全没有匹配结果的跨模块查询", { limit: 5 });
    assert.equal(emptyRes.searchRoute, "remote_merged");
    assert.deepEqual(emptyRes.hits, []);
    assert.equal(bridgeEmpty.getUsageStats().findRemoteEmpty, 1);
    assert.equal(bridgeEmpty.getUsageStats().findRemoteSoftTimeout, 0);
    bridgeEmpty.dispose();

    bridge.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("P1-B & P1-Rollback: L0 RepoMap 按需省略/精简、MEMORY.md 整行<=350摘要、影子模式零副作用及一键回滚", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-p1-rollback-"));
  try {
    // 1. MEMORY.md 整行安全短摘要（<= 350 chars，优先常驻章节，不切半句）
    const longMemory = [
      "## 临时记录",
      "- 昨天调试了一段临时日志，后来已经删除并归档记录到调试文件夹。",
      `- 这是一条故意超过三百五十字符的单行超长约束条目，用于验证单行超限时跳过整行而不是切碎成半句：${"禁止未确认直接覆盖关键生产配置以免引发服务中断并留存审计轨迹，".repeat(8)}甚至服务中断。`,
      "- 另一条普通临时记录用于测试整体超长触发截取边界，保持只读不修改源文件。",
      "## 长期约定",
      "- 发布前必须在隔离分支跑完 typecheck 与单测再合入。",
      "- 所有敏感凭据严禁写入被 Git 跟踪的文件中。",
      "- 仅在明确确认上线后才能触发异步重启。",
    ].join("\n");
    const compactMem = compactTaskBotMemorySummary(longMemory, 350);
    assert.ok([...compactMem].length <= 350, `MEMORY 摘要超长: ${[...compactMem].length}`);
    assert.ok(compactMem.includes("长期约定"));
    assert.ok(compactMem.includes("发布前必须在隔离分支跑完 typecheck"));
    assert.ok(compactMem.includes("（完整记录见 MEMORY.md，可按需读取）"));
    assert.equal(compactMem.includes("甚至服务"), false, "严禁将超长约束切碎成半句");

    // 2. L0 RepoMap 信号判定与精简格式化
    assert.equal(hasCodeLocationIntent("继续吧"), false);
    assert.equal(hasCodeLocationIntent("请介绍一下我们的发版纪律和目标"), false);
    assert.equal(hasCodeLocationIntent("排查 services/gateway/src/taskbot-service.ts 的问题"), true);

    const sampleIndex = [
      "# 项目结构地图（L0 Repo Map）",
      "- projectId: `proj-rb`",
      "- canonicalRepoRoot: `/tmp/proj-rb`",
      "- headCommit: `abcdef12`",
      "- 模块总数: 12",
      "",
      "## 核心模块索引",
      "- `services/gateway/src`（420 文件）：taskbot-service.ts、memory-bridge-service.ts",
      "- `apps/console/src`（180 文件）：memory-view.tsx、gateway-api.ts",
    ].join("\n");
    const matchedMap = formatCompactRepoMap({
      projectId: "proj-rb",
      indexMarkdown: sampleIndex,
      query: "修改 taskbot-service.ts 路由",
    });
    assert.ok(matchedMap.text.includes("services/gateway/src(420文件)"));
    assert.ok([...matchedMap.text].length <= 200);

    const unmatchedMap = formatCompactRepoMap({
      projectId: "proj-rb",
      indexMarkdown: sampleIndex,
      query: "排查后端路由报错堆栈",
    });
    assert.ok([...unmatchedMap.text].length <= 90);
    assert.ok(unmatchedMap.text.includes("共 12 模块"));

    // 3. policy-flags.json 热重载与 Shadow / Active / Off 一键回滚验证
    const bridge = makeService(dataDir);
    await bridge.initialize();
    const ctx = { projectId: "proj-rb", canonicalRepoRoot: "/tmp/proj-rb" };
    await fs.mkdir(path.join(dataDir, "memory-cache", "repo-map", "proj-rb"), { recursive: true });
    await fs.writeFile(
      path.join(dataDir, "memory-cache", "repo-map", "proj-rb", "_index.md"),
      sampleIndex,
      "utf8",
    );
    await bridge.proposeInternal(
      ctx,
      {
        kind: "decision",
        title: "网关接口统一鉴权约定",
        content: "所有受保护接口必须校验作用域令牌，禁止跳过权属检查。",
        relatedPaths: ["services/gateway/src/taskbot-service.ts"],
      },
      { skipFingerprint: true },
    );

    // 基线（off）：普通非代码问题仍带完整 RepoMap（基线行为）
    const baseOut = await bridge.assemblePromptContextStructured(ctx, "解释一下鉴权约定的背景", {
      sessionId: "sess-rb",
      turnSeq: 1,
    });
    assert.equal(baseOut.trace.p1Shadow, undefined);
    assert.equal(baseOut.repoMapIncluded, true);

    // 写入 policy-flags.json 切换为 shadow（热加载无需重启）
    await bridge.policyFlagsStore.setPolicy({
      projectId: "proj-rb",
      patch: { mode: "shadow" },
    });
    const shadowOut = await bridge.assemblePromptContextStructured(ctx, "解释一下鉴权约定的背景", {
      sessionId: "sess-rb",
      turnSeq: 1,
    });
    assert.equal(shadowOut.promptText, baseOut.promptText, "shadow 模式严禁改写实际 Prompt");
    assert.ok(shadowOut.trace.p1Shadow, "shadow 模式应产出脱敏旁路对照指标");
    assert.equal(bridge.injectionLedger.sessionCount(), 0, "shadow 模式严禁写 InjectionLedger");

    // 确认一次回执：shadow 下也不写 InjectionLedger
    await bridge.confirmMemoryDelivery({
      requestId: "req-shadow",
      contextGeneration: "gen-shadow",
      ctx,
      sessionId: "sess-rb",
      contextEpoch: 0,
      turnSeq: 1,
      accepted: true,
      entries: shadowOut.included.map((i) => ({
        id: i.id,
        uri: i.uri,
        version: i.version,
        representation: i.representation,
        sentAbstract: i.sentAbstract,
        category: i.category,
        mandatory: i.category === "mandatory_rule",
      })),
    });
    assert.equal(bridge.injectionLedger.sessionCount(), 0);

    // 切为 active：纯业务非代码问答省去 RepoMap，代码定位请求输出紧凑 RepoMap
    await bridge.policyFlagsStore.setPolicy({
      projectId: "proj-rb",
      patch: { mode: "active" },
    });
    const activeNonCode = await bridge.assemblePromptContextStructured(ctx, "解释一下鉴权约定的背景", {
      sessionId: "sess-rb",
      turnSeq: 1,
    });
    assert.equal(activeNonCode.repoMapIncluded, false);

    const activeCode = await bridge.assemblePromptContextStructured(
      ctx,
      "排查 services/gateway/src/taskbot-service.ts",
      { sessionId: "sess-rb", turnSeq: 2 },
    );
    assert.equal(activeCode.repoMapIncluded, true);
    assert.ok(activeCode.promptText.includes("相关入口: services/gateway/src(420文件)"));

    // 一键回滚 off + resetP1RuntimeState：立即恢复 PR1+PR2 基线且旧版解析无损
    const authBeforeRollback = bridge.getAuthRevision();
    await bridge.policyFlagsStore.setPolicy({
      projectId: "proj-rb",
      patch: { mode: "off" },
    });
    bridge.resetP1RuntimeState("proj-rb");
    assert.notEqual(bridge.getAuthRevision(), authBeforeRollback);
    assert.equal(bridge.injectionLedger.sessionCount(), 0);

    const rollbackOut = await bridge.assemblePromptContextStructured(ctx, "解释一下鉴权约定的背景", {
      sessionId: "sess-rb",
      turnSeq: 3,
    });
    assert.equal(rollbackOut.trace.schemaVersion, 2);
    assert.equal(rollbackOut.repoMapIncluded, true);
    assert.equal(rollbackOut.trace.p1Shadow, undefined);

    bridge.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("增量记忆默认窗按轮次和时间先到为准，压缩、重置和内容更新立即恢复正文", () => {
  const ledger = new MemoryInjectionLedgerStore();
  const base = { scopeKey: "scope", sessionId: "session", contextEpoch: 0, turnSeq: 1, nowMs: 0 };
  const rule = { uri: "rule", version: 1, representation: "full_abstract", sentAbstract: "规则正文",
    category: "mandatory_rule", mandatory: true } as const;
  const normal = { ...rule, uri: "normal", category: "relevant_conclusion", mandatory: false } as const;
  const decide = (entry: typeof rule | typeof normal, delta: number, minutes: number) =>
    ledger.evaluateEntry({ ...base, ...entry, ...DEFAULT_MEMORY_P1_POLICY, turnSeq: 1 + delta, nowMs: minutes * 60000 });
  ledger.recordConfirmedDelivery({ ...base, accepted: true, entries: [rule, normal] });
  assert.equal(decide(normal, 11, 119), "skip_duplicate");
  assert.equal(decide(normal, 12, 0), "inject");
  assert.equal(decide(normal, 1, 120), "inject");
  assert.equal(decide(rule, 6, 60), "downgrade_anchor");
  ledger.recordConfirmedDelivery({ ...base, turnSeq: 7, accepted: true,
    entries: [{ ...rule, representation: "pointer", sentAbstract: "" }] });
  assert.equal(decide(rule, 7, 1), "uri_anchor");
  assert.equal(decide(rule, 6, 61), "uri_anchor");
  for (const item of [rule, normal]) {
    for (const change of [{ version: 2 }, { sentAbstract: "新正文" }, { isSessionReset: true },
      { contextCompacted: true }, { contextEpoch: 1 }, { sessionId: "other" }]) {
      assert.equal(ledger.evaluateEntry({ ...base, ...item, turnSeq: 8, ...change }), "inject");
    }
  }
});
