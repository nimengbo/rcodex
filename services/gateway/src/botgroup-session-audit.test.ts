import { GatewayPersistence } from "./persistence.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { handleBotGroupRoute } from "./botgroup/botgroup-route.js";
import {
  computeCacheHitRate,
  extractTurnCacheTrend,
  mergeTurnMetrics,
  redactAndBoundAuditEvent,
  sanitizeProgressText,
  summarizeSessionEventsAudit,
} from "./botgroup/botgroup-session-audit.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import {
  BOTGROUP_MEMBER_SESSION_HISTORY_MAX,
  BOTGROUP_SESSION_EVENT_MAX_BYTES,
  type BotGroupStreamEvent,
} from "./botgroup/botgroup-types.js";
import type { ServerMessage } from "./protocol.js";
import type { RemoteSession } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

test("BotGroupStore.recordMemberSessionHistory 去重合并与 200 条上限裁剪", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-hist-"));
  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const group = await store.createGroup({
    name: "会话索引测试群",
    members: [{ botId: "lead", role: "lead", handle: "lead" }],
  });

  try {
    // 插入 205 条不同 sessionId，验证按 updatedAt 倒序裁剪至 200 条
    for (let i = 1; i <= 205; i += 1) {
      const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
      await store.recordMemberSessionHistory(group.id, {
        sessionId: `sess-${i}`,
        botId: "lead",
        botName: "Lead",
        botHandle: "lead",
        botRole: "lead",
        provider: "codex",
        model: "gpt-5",
        turnCount: 1,
        deltaPromptChars: 100,
        deltaEstimatedPromptTokens: 34,
        startedAt: ts,
        updatedAt: ts,
      });
    }

    // 复用更新 sess-205，验证去重、保留最早 startedAt、累计 promptChars 与 usage
    const laterTs = new Date(Date.UTC(2026, 0, 2, 0, 0, 0)).toISOString();
    await store.recordMemberSessionHistory(group.id, {
      sessionId: "sess-205",
      botId: "lead",
      provider: "codex",
      model: "gpt-5.1",
      turnCount: 2,
      deltaPromptChars: 50,
      deltaEstimatedPromptTokens: 17,
      deltaUsage: { inputTokens: 120, outputTokens: 80, totalTokens: 200, durationMs: 1000 },
      startedAt: laterTs,
      updatedAt: laterTs,
    });

    const history = await store.getMemberSessionHistory(group.id);
    assert.equal(history.length, BOTGROUP_MEMBER_SESSION_HISTORY_MAX);
    assert.equal(history[0]?.sessionId, "sess-205");
    assert.equal(history[0]?.turnCount, 2);
    assert.equal(history[0]?.promptChars, 150);
    assert.equal(history[0]?.estimatedPromptTokens, 51);
    assert.equal(history[0]?.usage?.totalTokens, 200);
    assert.equal(history[0]?.model, "gpt-5.1");
    assert.equal(history[0]?.startedAt, new Date(Date.UTC(2026, 0, 1, 0, 0, 205)).toISOString());
    // 最老的 sess-1 ~ sess-5 已被裁剪
    assert.equal(history.some((item) => item.sessionId === "sess-1"), false);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("群会话集合与事件审计接口：防越权 404、审计摘要统计、凭据脱敏与 120KB 防 OOM 截断", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-audit-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "lead-1", name: "架构师", provider: "codex", model: "gpt-5" });
  await taskBotStore.createBot({ id: "ops-1", name: "运维", provider: "claude-code", model: "claude-sonnet" });

  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const groupA = await store.createGroup({
    name: "审计群 A",
    members: [
      { botId: "lead-1", role: "lead", handle: "lead" },
      { botId: "ops-1", role: "ops", handle: "ops" },
    ],
  });
  const groupB = await store.createGroup({
    name: "隔离群 B",
    members: [{ botId: "lead-1", role: "lead", handle: "lead" }],
  });

  const sessionsMap = new Map<string, RemoteSession>();
  const eventsBySession = new Map<string, SessionTimelineEntry[]>();
  const hugeOutput = "x".repeat(150 * 1024);

  const now = new Date().toISOString();
  sessionsMap.set("sess-a-live", {
    id: "sess-a-live",
    sessionType: "development",
    title: "live",
    provider: "claude-code",
    modelOverride: "claude-sonnet",
    status: "waiting-approval",
    createdAt: now,
    lastUpdatedAt: now,
    events: [],
    approvals: [],
  } as unknown as RemoteSession);
  sessionsMap.set("sess-a-old", {
    id: "sess-a-old",
    sessionType: "development",
    title: "old",
    provider: "codex",
    status: "completed",
    createdAt: "2026-01-01T00:00:00.000Z",
    lastUpdatedAt: "2026-01-01T00:05:00.000Z",
    events: [],
    approvals: [],
  } as unknown as RemoteSession);
  sessionsMap.set("sess-b-other", {
    id: "sess-b-other",
    sessionType: "development",
    title: "other",
    provider: "codex",
    status: "completed",
    createdAt: now,
    lastUpdatedAt: now,
    events: [],
    approvals: [],
  } as unknown as RemoteSession);

  const promptWithMemory = [
    "## 记忆与项目索引（L0/L1 按需指针）",
    "### 项目结构索引（L0 Repo Map）",
    "- services/gateway/src/botgroup",
    "### 关联记忆指针（L0/L1）",
    "- [置顶] [project] **接口约定** (`viking://project/api`)",
    "",
    "## 本轮需要你处理的任务",
    "请携带 token=sk-" + "secret1234567890abcdef 排查问题。",
  ].join("\n");

  eventsBySession.set("sess-a-old", [
    {
      message: {
        type: "session-user-input",
        sessionId: "sess-a-old",
        timestamp: "2026-01-01T00:00:01.000Z",
        payload: {
          sessionId: "sess-a-old",
          prompt: promptWithMemory,
        },
      },
    } as SessionTimelineEntry,
    {
      message: {
        type: "session-output",
        sessionId: "sess-a-old",
        timestamp: "2026-01-01T00:00:02.000Z",
        payload: {
          sessionId: "sess-a-old",
          stream: "event",
          eventType: "item/started",
          jsonPayload: {
            item: { id: "cmd-1", type: "commandExecution", command: "npm test", apiKey: "sk-key-inside-object-12345" },
          },
        },
      },
    } as SessionTimelineEntry,
    {
      message: {
        type: "session-output",
        sessionId: "sess-a-old",
        timestamp: "2026-01-01T00:00:03.000Z",
        payload: {
          sessionId: "sess-a-old",
          stream: "event",
          eventType: "item/completed",
          jsonPayload: {
            item: { id: "cmd-1", type: "commandExecution", stdout: hugeOutput },
          },
        },
      },
    } as SessionTimelineEntry,
    {
      message: {
        type: "session-timeline",
        sessionId: "sess-a-old",
        timestamp: "2026-01-01T00:00:04.000Z",
        payload: {
          sessionId: "sess-a-old",
          sequence: 4,
          items: [
            {
              kind: "tool-call",
              itemId: "cmd-1",
              callId: "cmd-1",
              name: "bash",
              status: "completed",
              detail: { type: "shell", command: "npm test" },
            },
            {
              kind: "tool-call",
              itemId: "read-2",
              callId: "read-2",
              name: "read_file",
              status: "completed",
              detail: { type: "read", path: "README.md" },
            },
          ],
        },
      },
    } as SessionTimelineEntry,
  ]);

  await store.recordMemberSessionHistory(groupA.id, {
    sessionId: "sess-a-old",
    botId: "lead-1",
    provider: "codex",
    model: "gpt-5",
    turnCount: 1,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:05:00.000Z",
  });
  await store.recordMemberSessionHistory(groupA.id, {
    sessionId: "sess-a-live",
    botId: "ops-1",
    provider: "claude-code",
    model: "claude-sonnet",
    turnCount: 1,
    startedAt: now,
    updatedAt: now,
  });
  await store.saveMemberSession(groupA.id, {
    botId: "ops-1",
    sessionId: "sess-a-live",
    provider: "claude-code",
    model: "claude-sonnet",
    bootstrapHash: "hash-1",
    lastSeenSeq: 1,
    turnCount: 1,
    updatedAt: now,
  });
  await store.recordMemberSessionHistory(groupB.id, {
    sessionId: "sess-b-other",
    botId: "lead-1",
    provider: "codex",
    turnCount: 1,
    updatedAt: now,
  });

  const disk = new GatewayPersistence(dataDir);
  const sessionsManager: TaskBotSessionManager = {
    deleteSession(id) {
      const deleted = sessionsMap.delete(id);
      disk.saveSessions([...sessionsMap.values()]);
      return deleted;
    },
    startSession: async () => { throw new Error("unused"); },
    markSessionInternalOrigin: (id, internalOrigin) => Object.assign(sessionsMap.get(id)!, { internalOrigin }),
    getSessionById: (id) => sessionsMap.get(id),
    waitForSessionTerminal: async (id) => sessionsMap.get(id)!,
    listRecentSessionEvents: (id, maxEntries) => (eventsBySession.get(id) ?? []).slice(-maxEntries),
    interruptSession: async () => undefined,
    resolveApproval: async () => undefined,
    onSessionEvent: () => () => undefined,
  };

  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: sessionsManager,
    flushSessions: () => disk.flushSessions(),
  });

  try {
    await service.restoreGroupOrigins();
    assert.equal(await service.ownsGroupSession(groupA.id, "sess-a-live"), true);
    assert.equal(await service.ownsGroupSession(groupA.id, "sess-a-old"), true);
    assert.equal(await service.ownsGroupSession(groupA.id, "sess-b-other"), false);
    // 1. 列表接口（/api/botgroups 兼容前缀）
    const listResp = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: `/api/botgroups/${groupA.id}/sessions`,
        searchParams: new URLSearchParams("limit=50"),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(listResp?.status, 200);
    const listBody = listResp?.body as {
      ok: boolean;
      sessions: Array<Record<string, unknown>>;
      totalCount: number;
    };
    assert.equal(listBody.ok, true);
    assert.equal(listBody.totalCount, 2);
    assert.equal(listBody.sessions[0]?.sessionId, "sess-a-live");
    assert.equal(listBody.sessions[0]?.status, "waiting_approval");
    assert.equal(listBody.sessions[0]?.isCurrentBinding, true);
    assert.equal(listBody.sessions[1]?.sessionId, "sess-a-old");
    assert.equal(listBody.sessions[1]?.status, "completed");
    assert.equal(listBody.sessions[1]?.isCurrentBinding, false);

    // 2. 开启新话题后清除绑定，但历史索引保留
    await service.resetGroupContext(groupA.id);
    const afterReset = await service.listGroupSessions(groupA.id);
    assert.equal(afterReset.totalCount, 2);
    assert.equal(afterReset.sessions.every((s) => s.isCurrentBinding === false), true);

    // 3. 跨群越权访问拦截（sess-b-other 属于 groupB，groupA 访问返回 404）
    const crossResp = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: `/botgroups/${groupA.id}/sessions/sess-b-other/events`,
        searchParams: new URLSearchParams("limit=200"),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(crossResp?.status, 404);

    // 4. 事件审计详情：凭据脱敏、120KB 钳制、审计统计去重
    const eventsResp = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: `/botgroups/${groupA.id}/sessions/sess-a-old/events`,
        searchParams: new URLSearchParams("limit=200"),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(eventsResp?.status, 200);
    const evBody = eventsResp?.body as {
      ok: boolean;
      session: Record<string, unknown>;
      events: SessionTimelineEntry[];
      auditSummary: {
        turnCount: number;
        totalPromptChars: number;
        estimatedPromptTokens: number;
        memoryBlocksCount: number;
        memoryChars: number;
        toolCallCount: number;
        truncated: boolean;
      };
    };
    assert.equal(evBody.ok, true);
    assert.equal(evBody.events.length, 4);
    assert.equal(evBody.auditSummary.turnCount, 1);
    assert.equal(evBody.auditSummary.memoryBlocksCount, 1);
    assert.ok(evBody.auditSummary.memoryChars > 40);
    assert.equal(evBody.auditSummary.toolCallCount, 2); // cmd-1 去重后 + read-2 = 2
    assert.equal(evBody.auditSummary.truncated, true); // hugeOutput 超 120KB 触发单事件截断

    const serializedAll = JSON.stringify(evBody.events);
    assert.doesNotMatch(serializedAll, new RegExp("sk-" + "secret1234567890abcdef"));
    assert.doesNotMatch(serializedAll, /sk-key-inside-object-12345/);
    for (const ev of evBody.events) {
      assert.ok(Buffer.byteLength(JSON.stringify(ev), "utf8") <= BOTGROUP_SESSION_EVENT_MAX_BYTES);
    }
    // 验证未污染原始底层缓存对象
    const rawCached = JSON.stringify(eventsBySession.get("sess-a-old")?.[0]);
    assert.match(rawCached, new RegExp("sk-" + "secret1234567890abcdef"));

    // 普通会话即使被误写入群索引也必须保留，跨群重复绑定同理。
    sessionsMap.set("ordinary", { ...sessionsMap.get("sess-a-old")!, id: "ordinary", internalOrigin: undefined });
    for (const sid of ["ordinary","sess-b-other"]) {
      await store.recordMemberSessionHistory(groupA.id, {sessionId:sid,botId:"lead-1",provider:"codex",turnCount:1,updatedAt:now});
    }
    assert.equal(await service.deleteGroup(groupA.id), true);
    const remaining = disk.loadSessions() as RemoteSession[];
    assert.deepEqual(remaining.map(row=>row.id).sort(), ["ordinary","sess-b-other"]);
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("mergeTurnMetrics 按首请求输入量加权累计并透出至会话列表与详情审计，且首轮冷启动不被后续工具步缓存掩盖", async () => {
  // 1. 纯函数边界校验
  assert.deepEqual(mergeTurnMetrics(undefined, undefined), {});
  assert.deepEqual(mergeTurnMetrics({ firstRequestInputTokens: 1000 }), {});
  assert.deepEqual(
    mergeTurnMetrics(
      { firstRequestInputTokens: 1000, firstRequestCachedTokens: 0 },
      { firstRequestInputTokens: 3000, firstRequestCachedTokens: 2700 },
    ),
    {
      firstRequestInputTokens: 4000,
      firstRequestCachedTokens: 2700,
      firstRequestCacheHitRate: 67.5,
    },
  );
  // cached > input 时钳制
  assert.deepEqual(
    mergeTurnMetrics({ firstRequestInputTokens: 500, firstRequestCachedTokens: 900 }),
    {
      firstRequestInputTokens: 500,
      firstRequestCachedTokens: 500,
      firstRequestCacheHitRate: 100,
    },
  );

  // 2. 存储与接口透出校验
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-first-req-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "codex-1", name: "后端", provider: "codex", model: "gpt-5.4" });
  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const group = await store.createGroup({
    name: "首请求缓存测试群",
    members: [{ botId: "codex-1", role: "lead", handle: "backend" }],
  });

  const makeUsageEvent = (seq: number, turnId: string, totalIn: number, totalCached: number): SessionTimelineEntry => ({
    message: {
      type: "session-output",
      sessionId: "sess-cold-turn",
      timestamp: `2026-12-24T12:00:0${seq}.000Z`,
      payload: {
        sessionId: "sess-cold-turn",
        stream: "event",
        chunk: "",
        eventType: "thread/tokenUsage/updated",
        jsonPayload: {
          turnId,
          tokenUsage: {
            total: { inputTokens: totalIn, cachedInputTokens: totalCached, outputTokens: 100, totalTokens: totalIn + 100 },
            last: { inputTokens: totalIn, cachedInputTokens: totalCached, outputTokens: 100, totalTokens: totalIn + 100 },
          },
        },
      },
    } as unknown as ServerMessage,
  });

  const events: SessionTimelineEntry[] = [
    makeUsageEvent(1, "t-1", 10000, 0),
    makeUsageEvent(2, "t-1", 30000, 18000),
    {
      message: {
        type: "session-output",
        sessionId: "sess-cold-turn",
        timestamp: "2026-12-24T12:00:03.000Z",
        payload: {
          sessionId: "sess-cold-turn",
          stream: "event",
          chunk: "",
          eventType: "item/completed",
          jsonPayload: {
            item: { type: "agentMessage", phase: "final_answer", text: "冷启动首轮完成" },
          },
        },
      } as unknown as ServerMessage,
    },
  ];

  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: {
      startSession: async () => ({
        id: "sess-cold-turn",
        sessionType: "development",
        title: "cold",
        provider: "codex",
        workspacePath: dataDir,
        status: "running",
        createdAt: "2026-12-24T12:00:00.000Z",
        updatedAt: "2026-12-24T12:00:00.000Z",
        events: [],
        approvals: [],
      }),
      waitForSessionTerminal: async () => ({
        id: "sess-cold-turn",
        sessionType: "development",
        title: "cold",
        provider: "codex",
        workspacePath: dataDir,
        status: "completed",
        createdAt: "2026-12-24T12:00:00.000Z",
        updatedAt: "2026-12-24T12:00:03.000Z",
        events: [],
        approvals: [],
      }),
      interruptSession: async () => undefined,
      onSessionEvent: () => () => {},
      getSessionById: () => undefined,
      listRecentSessionEvents: () => events,
    } as unknown as TaskBotSessionManager,
  });

  try {
    const sent = await service.sendGroupMessage(group.id, { content: "@backend 执行冷启动首轮" });
    await service.waitForIdle();
    const msgs = (await store.queryMessages(group.id, { limit: 10 })).messages;
    const botMsg = msgs.find((m) => m.senderType === "bot" && m.seq > sent.userMessage.seq);
    assert.ok(botMsg, "应产出机器人回复");
    assert.equal(botMsg.meta?.firstRequestInputTokens, 10000);
    assert.equal(botMsg.meta?.firstRequestCachedTokens, 0);
    assert.equal(botMsg.meta?.firstRequestCacheHitRate, 0);

    const listed = await service.listGroupSessions(group.id);
    const cold = listed.sessions.find((s) => s.sessionId === "sess-cold-turn");
    assert.equal(cold?.cacheHitRate, 60);
    assert.equal(cold?.firstRequestInputTokens, 10000);
    assert.equal(cold?.firstRequestCachedTokens, 0);
    assert.equal(cold?.firstRequestCacheHitRate, 0);

    const detail = await service.getGroupSessionEvents(group.id, "sess-cold-turn");
    assert.equal(detail.auditSummary.firstRequestInputTokens, 10000);
    assert.equal(detail.auditSummary.firstRequestCachedTokens, 0);
    assert.equal(detail.auditSummary.firstRequestCacheHitRate, 0);
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("过程播报（bot_progress）：工具调用间隙实时上屏、不触发 @ 交棒、末尾最终答复不重复且序号严格有序", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-progress-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "ops-1", name: "运维发布", provider: "codex", model: "gpt-5" });
  await taskBotStore.createBot({ id: "dev-1", name: "后端开发", provider: "codex", model: "gpt-5" });

  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const group = await store.createGroup({
    name: "过程播报测试群",
    members: [
      { botId: "ops-1", role: "lead", handle: "ops" },
      { botId: "dev-1", role: "dev", handle: "backend" },
    ],
    orchestration: { autonomousEnabled: true, maxAutonomousHops: 4 },
  });

  const listeners = new Set<(message: ServerMessage) => void>();
  const emit = (message: ServerMessage) => {
    for (const listener of listeners) listener(message);
  };

  let devStartCount = 0;
  const eventsBySession = new Map<string, SessionTimelineEntry[]>();

  const sessionsManager: TaskBotSessionManager = {
    async startSession(input) {
      const sid = "sess-ops-progress-1";
      if (input.title?.includes("后端")) {
        devStartCount += 1;
      }
      const now = new Date().toISOString();
      return {
        id: sid,
        sessionType: "development",
        title: input.title || "ops",
        provider: input.provider || "codex",
        status: "running",
        createdAt: now,
        lastUpdatedAt: now,
        events: [],
        approvals: [],
      } as unknown as RemoteSession;
    },
    getSessionById: () => undefined,
    async waitForSessionTerminal(sessionId) {
      // 等待 activeBinding 绑定完毕后发送流式事件
      await new Promise((r) => setTimeout(r, 25));
      const ts1 = new Date().toISOString();

      // 1. 阶段性过程文本 + 控制块误带 @backend（应当被剥离且绝不触发 dev-1）
      emit({
        type: "session-output",
        sessionId,
        timestamp: ts1,
        payload: {
          sessionId,
          stream: "event",
          eventType: "item/completed",
          jsonPayload: {
            item: {
              id: "msg-p1",
              type: "agentMessage",
              text: "已合入 main，正在构建 APK 安装包。\n\n```botgroup-action\n{\"action\":\"delegate\",\"handoffs\":[{\"to\":\"backend\",\"task\":\"不应触发\"}]}\n```",
            },
          },
        },
      });
      // 紧接着触发工具执行，将 msg-p1 刷出为 bot_progress
      emit({
        type: "session-output",
        sessionId,
        timestamp: new Date().toISOString(),
        payload: {
          sessionId,
          stream: "event",
          eventType: "item/started",
          jsonPayload: {
            item: { id: "cmd-build", type: "commandExecution", command: "scripts/build_android_apk.sh" },
          },
        },
      });

      // 同段内容若通过 session-timeline 重复到达，应被指纹防重拦截
      emit({
        type: "session-timeline",
        sessionId,
        timestamp: new Date().toISOString(),
        payload: {
          sessionId,
          sequence: 2,
          items: [
            {
              kind: "assistant-message",
              itemId: "msg-p1",
              status: "completed",
              text: "已合入 main，正在构建 APK 安装包。",
            },
            {
              kind: "tool-call",
              itemId: "cmd-build",
              callId: "cmd-build",
              name: "bash",
              status: "running",
              detail: { type: "shell", command: "scripts/build_android_apk.sh" },
            },
          ],
        },
      });

      // 2. 极短碎片之后进入下一工具，应被过滤不刷屏
      emit({
        type: "session-output",
        sessionId,
        timestamp: new Date().toISOString(),
        payload: {
          sessionId,
          stream: "event",
          eventType: "item/completed",
          jsonPayload: { item: { id: "msg-short", type: "agentMessage", text: "好的。" } },
        },
      });
      emit({
        type: "session-output",
        sessionId,
        timestamp: new Date().toISOString(),
        payload: {
          sessionId,
          stream: "event",
          eventType: "item/started",
          jsonPayload: { item: { id: "cmd-check", type: "commandExecution", command: "curl -I 127.0.0.1" } },
        },
      });

      // 3. 最终交付正文（之后无新工具执行），应只发为常规 chat，不额外发 bot_progress
      const finalMsg: ServerMessage = {
        type: "session-output",
        sessionId,
        timestamp: new Date().toISOString(),
        payload: {
          sessionId,
          stream: "event",
          eventType: "item/completed",
          jsonPayload: {
            item: {
              id: "msg-final",
              type: "agentMessage",
              phase: "final_answer",
              text: "APK 已构建完成并通过局域网下载校验。",
            },
          },
        },
      };
      emit(finalMsg);
      eventsBySession.set(sessionId, [{ message: finalMsg } as SessionTimelineEntry]);

      return {
        id: sessionId,
        sessionType: "development",
        title: "ops",
        provider: "codex",
        status: "completed",
        createdAt: ts1,
        lastUpdatedAt: new Date().toISOString(),
        events: [],
        approvals: [],
      } as unknown as RemoteSession;
    },
    listRecentSessionEvents: (id) => eventsBySession.get(id) ?? [],
    interruptSession: async () => undefined,
    resolveApproval: async () => undefined,
    onSessionEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: sessionsManager,
  });

  const streamed: BotGroupStreamEvent[] = [];
  const unsubscribe = service.subscribe(group.id, (ev) => streamed.push(ev));

  try {
    await service.sendGroupMessage(group.id, {
      content: "@ops 开始合入并构建 APK",
      mentions: ["ops"],
    });
    await service.waitForIdle();

    const timeline = await service.getTimeline(group.id, { limit: 20 });
    assert.equal(timeline.messages.length, 3); // 1 用户消息 + 1 bot_progress + 1 chat 最终答复

    const progressMsg = timeline.messages[1]!;
    const finalChatMsg = timeline.messages[2]!;
    assert.equal(progressMsg.kind, "bot_progress");
    assert.equal(progressMsg.senderType, "bot");
    assert.deepEqual(progressMsg.mentions, []);
    assert.equal(progressMsg.content, "已合入 main，正在构建 APK 安装包。");
    assert.equal(progressMsg.meta?.progress, true);
    assert.equal(progressMsg.meta?.sessionId, "sess-ops-progress-1");
    assert.ok(progressMsg.seq < finalChatMsg.seq);

    assert.equal(finalChatMsg.kind, "chat");
    assert.equal(finalChatMsg.content, "APK 已构建完成并通过局域网下载校验。");
    // 过程播报中剥离的 botgroup-action 绝不能触发 dev-1
    assert.equal(devStartCount, 0);
    // 过程播报不覆盖群列表最新有效动态摘要（保留用户或最终答复摘要）
    assert.equal(timeline.group.stats.lastMessagePreview, "APK 已构建完成并通过局域网下载校验。");

    // SSE 流式事件也应实时推送过该 bot_progress
    const streamedProgress = streamed.filter(
      (ev) => ev.type === "message" && (ev.payload as { kind?: string }).kind === "bot_progress",
    );
    assert.equal(streamedProgress.length, 1);

    // 校验会话集合索引中已记录该会话
    const sessionsList = await service.listGroupSessions(group.id);
    assert.equal(sessionsList.totalCount, 1);
    assert.equal(sessionsList.sessions[0]?.sessionId, "sess-ops-progress-1");
  } finally {
    unsubscribe();
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("辅助函数校验：sanitizeProgressText 与 redactAndBoundAuditEvent 边界", () => {
  assert.equal(sanitizeProgressText("[PASS]"), undefined);
  assert.equal(sanitizeProgressText("好的"), undefined);
  assert.equal(sanitizeProgressText("......"), undefined);
  assert.equal(
    sanitizeProgressText("```botgroup-action\n{\"action\":\"reply\"}\n```\n正在执行单测并核对结果。"),
    "正在执行单测并核对结果。",
  );

  const oversized = {
    message: {
      type: "session-output",
      timestamp: new Date().toISOString(),
      payload: {
        sessionId: "s-1",
        stream: "event",
        eventType: "item/completed",
        jsonPayload: {
          hugeList: Array.from({ length: 1200 }, (_, i) => `item-${i}-${"a".repeat(120)}`),
        },
      },
    },
  } as unknown as SessionTimelineEntry;
  const bounded = redactAndBoundAuditEvent(oversized, BOTGROUP_SESSION_EVENT_MAX_BYTES);
  assert.equal(bounded.clipped, true);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded.entry), "utf8") <= BOTGROUP_SESSION_EVENT_MAX_BYTES);
});

test("群会话缓存命中率与逐轮趋势：支持 delta/cumulative 去重、40 轮尾裁剪与零输入留空", async () => {
  assert.equal(computeCacheHitRate(0, 0), undefined);
  assert.equal(computeCacheHitRate(950, 1000), 95);
  assert.equal(computeCacheHitRate(1200, 1000), 100);

  // 1. delta 模式（含同 turnId 重复推送去重 + 45 轮裁剪至尾部 40 轮）
  const deltaEntries: SessionTimelineEntry[] = [];
  for (let i = 1; i <= 45; i += 1) {
    const ts = new Date(Date.UTC(2026, 11, 6, 1, 0, i)).toISOString();
    deltaEntries.push({
      message: {
        type: "session-output",
        sessionId: "s-delta",
        timestamp: ts,
        payload: {
          sessionId: "s-delta",
          stream: "event",
          chunk: "",
          eventType: "thread/tokenUsage/updated",
          jsonPayload: {
            turnId: `t-${i}`,
            tokenUsage: {
              mode: "delta",
              turnUsage: { inputTokens: 1000, cachedInputTokens: i <= 5 ? 0 : 900, outputTokens: 50 },
              last: { inputTokens: 200, cachedInputTokens: 0 },
            },
          },
        },
      } as unknown as ServerMessage,
    });
    if (i === 10) {
      // 同 turnId 更新一次覆盖，不应重复计算轮次
      deltaEntries.push({
        message: {
          type: "session-output",
          sessionId: "s-delta",
          timestamp: ts,
          payload: {
            sessionId: "s-delta",
            stream: "event",
            chunk: "",
            eventType: "thread/tokenUsage/updated",
            jsonPayload: {
              turnId: "t-10",
              tokenUsage: {
                mode: "delta",
                turnUsage: { inputTokens: 1000, cachedInputTokens: 950, outputTokens: 50 },
              },
            },
          },
        } as unknown as ServerMessage,
      });
    }
  }
  const deltaAudit = summarizeSessionEventsAudit(deltaEntries);
  assert.equal(deltaAudit.turnCacheTrend?.length, 40);
  assert.equal(deltaAudit.turnCacheTrend?.[0]?.turn, 6);
  assert.equal(deltaAudit.turnCacheTrend?.[4]?.hitRate, 95);
  assert.equal(deltaAudit.turnCacheTrend?.at(-1)?.turn, 45);
  // 总 input = 45 * 1000 = 45000，前5轮0 + 39轮*900 + 第10轮950 = 36050 -> 80.1%
  assert.equal(deltaAudit.cacheHitRate, 80.1);

  // 2. cumulative 模式：同轮中间推送聚合 + 跨轮差分 + 重置归零
  const cumEntries: SessionTimelineEntry[] = [
    {
      message: {
        type: "session-output",
        sessionId: "s-cum",
        timestamp: "2026-12-06T02:00:01.000Z",
        payload: {
          sessionId: "s-cum",
          stream: "event",
          chunk: "",
          eventType: "thread/tokenUsage/updated",
          jsonPayload: {
            turnId: "c-1",
            tokenUsage: { total: { inputTokens: 500, cachedInputTokens: 200 } },
          },
        },
      } as unknown as ServerMessage,
    },
    {
      message: {
        type: "session-output",
        sessionId: "s-cum",
        timestamp: "2026-12-06T02:00:02.000Z",
        payload: {
          sessionId: "s-cum",
          stream: "event",
          chunk: "",
          eventType: "thread/tokenUsage/updated",
          jsonPayload: {
            turnId: "c-1",
            tokenUsage: { total: { inputTokens: 1000, cachedInputTokens: 500 } },
          },
        },
      } as unknown as ServerMessage,
    },
    {
      message: {
        type: "session-output",
        sessionId: "s-cum",
        timestamp: "2026-12-06T02:01:00.000Z",
        payload: {
          sessionId: "s-cum",
          stream: "event",
          chunk: "",
          eventType: "thread/tokenUsage/updated",
          jsonPayload: {
            turnId: "c-2",
            tokenUsage: { total: { inputTokens: 3000, cachedInputTokens: 2400 } },
          },
        },
      } as unknown as ServerMessage,
    },
  ];
  const cumRes = extractTurnCacheTrend(cumEntries);
  assert.deepEqual(cumRes.turnCacheTrend, [
    { turn: 1, inputTokens: 1000, cachedInputTokens: 500, hitRate: 50, at: "2026-12-06T02:00:02.000Z" },
    { turn: 2, inputTokens: 2000, cachedInputTokens: 1900, hitRate: 95, at: "2026-12-06T02:01:00.000Z" },
  ]);
  assert.equal(cumRes.cacheHitRate, 80);

  // 3. 通过 BotGroupService 验证 listGroupSessions 与 getGroupSessionEvents 透出 cacheHitRate
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-cache-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "dev-1", name: "后端", provider: "antigravity", model: "gemini" });
  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const group = await store.createGroup({
    name: "缓存观测测试群",
    members: [{ botId: "dev-1", role: "lead", handle: "backend" }],
  });
  await store.recordMemberSessionHistory(group.id, {
    sessionId: "sess-with-cache",
    botId: "dev-1",
    provider: "antigravity",
    model: "gemini",
    turnCount: 2,
    usage: { inputTokens: 2000, cachedInputTokens: 1850, outputTokens: 100, totalTokens: 2100 },
    updatedAt: "2026-12-06T03:00:00.000Z",
  });
  await store.recordMemberSessionHistory(group.id, {
    sessionId: "sess-no-input",
    botId: "dev-1",
    provider: "antigravity",
    model: "gemini",
    turnCount: 1,
    usage: { inputTokens: 0, outputTokens: 10, totalTokens: 10 },
    updatedAt: "2026-12-06T02:59:00.000Z",
  });
  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: {
      startSession: async () => { throw new Error("unused"); },
      interruptSession: async () => {},
      onSessionEvent: () => () => {},
      getSessionById: () => undefined,
      listRecentSessionEvents: (sid: string) => (sid === "sess-with-cache" ? cumEntries : []),
    } as unknown as TaskBotSessionManager,
  });
  try {
    const listed = await service.listGroupSessions(group.id);
    const withCache = listed.sessions.find((s) => s.sessionId === "sess-with-cache");
    const noInput = listed.sessions.find((s) => s.sessionId === "sess-no-input");
    assert.equal(withCache?.cacheHitRate, 92.5);
    assert.equal(noInput?.cacheHitRate, undefined);

    const detail = await service.getGroupSessionEvents(group.id, "sess-with-cache");
    assert.equal(detail.session.cacheHitRate, 92.5);
    assert.equal(detail.auditSummary.cacheHitRate, 80);
    assert.equal(detail.auditSummary.turnCacheTrend?.length, 2);

    const detailNoInput = await service.getGroupSessionEvents(group.id, "sess-no-input");
    assert.equal(detailNoInput.session.cacheHitRate, undefined);
    assert.equal(detailNoInput.auditSummary.cacheHitRate, undefined);
    assert.equal(detailNoInput.auditSummary.turnCacheTrend, undefined);
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});
