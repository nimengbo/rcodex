import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { handleBotGroupRoute } from "./botgroup/botgroup-route.js";
import {
  BOTGROUP_DELTA_GENERAL_CHAR_BUDGET,
  BOTGROUP_DELTA_HANDOFF_CHAR_BUDGET,
  BOTGROUP_DELTA_HANDOFF_MAX_MESSAGES,
  BOTGROUP_SOFT_CONFIG_NOTICE_MAX_CHARS,
  buildBotGroupSoftConfigUpdateNotice,
  buildGroupChatTurnPrompt,
  compactGroupMessagePathsForPrompt,
  computeBotGroupSoftConfigHash,
  formatDeltaGroupMessagesWithBudget,
  formatHandoverCapsuleForPrompt,
  formatInitialGroupMessagesWithBudget,
} from "./botgroup/botgroup-prompt.js";
import { extractHandoverCapsuleFromTurn } from "./botgroup/botgroup-session-audit.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import {
  BOTGROUP_HANDOVER_CAPSULE_MAX_CHARS,
  BOTGROUP_INITIAL_MESSAGES_CHAR_BUDGET,
  BOTGROUP_INITIAL_ROLLING_SUMMARY_MAX_CHARS,
  BOTGROUP_MEMBER_SESSION_MAX_TURNS,
  type BotGroupMessage,
} from "./botgroup/botgroup-types.js";
import type { RemoteSession } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

test("mode=initial 群消息字符硬预算与 rollingSummary 截断（过滤 bot_progress/stage_event）", () => {
  const longText = (prefix: string, len: number) => `${prefix} ${"测".repeat(len)}`;
  const messages: BotGroupMessage[] = [];
  for (let i = 1; i <= 14; i += 1) {
    if (i === 10 || i === 12) {
      messages.push({
        seq: i,
        id: `m-${i}`,
        groupId: "g1",
        senderType: "bot",
        senderBotId: "dev",
        senderName: "后端",
        kind: i === 10 ? "bot_progress" : "stage_event",
        mentions: [],
        content: `过程消息 ${i} 不应出现在重建背景`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      });
      continue;
    }
    messages.push({
      seq: i,
      id: `m-${i}`,
      groupId: "g1",
      senderType: i % 2 === 1 ? "user" : "bot",
      senderName: i % 2 === 1 ? "管理员" : "架构师",
      kind: "chat",
      mentions: [],
      content: longText(`MSG-${i}`, 800),
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    });
  }

  const formatted = formatInitialGroupMessagesWithBudget(messages);
  assert.equal(BOTGROUP_INITIAL_MESSAGES_CHAR_BUDGET, 4_000);
  assert.ok(formatted.length <= BOTGROUP_INITIAL_MESSAGES_CHAR_BUDGET);
  assert.doesNotMatch(formatted, /过程消息/);
  // 最近 4 条有效消息保留 ≤600 字（头尾保留），更早消息被压成 ≤150 字单行摘要
  const blocks = formatted.split("\n\n");
  assert.ok(blocks.length >= 6);
  const olderBlock = blocks[0]!;
  const recentBlock = blocks[blocks.length - 1]!;
  assert.ok(olderBlock.length <= 180);
  assert.ok(recentBlock.length > 500 && recentBlock.length <= 630);

  const prompt = buildGroupChatTurnPrompt({
    mode: "initial",
    currentBotId: "dev",
    deliveries: [
      {
        generation: 1,
        hop: 1,
        fromType: "user",
        fromName: "管理员",
        task: "请继续排查",
        sourceMessageSeq: 99,
      },
    ],
    messages,
    rollingSummary: "摘要".repeat(900),
    handoverCapsule: {
      updatedAt: new Date().toISOString(),
      workspaceBranch: "botgroup/demo",
      headCommit: "ad84815a",
      recentFiles: ["services/gateway/src/botgroup/botgroup-service.ts"],
      lastReplySummary: "已完成接口契约核对。",
    },
  });

  const summarySection = prompt.match(/## 群聊历史摘要\n([\s\S]*?)\n\n## /)?.[1] ?? "";
  assert.ok(summarySection.length <= BOTGROUP_INITIAL_ROLLING_SUMMARY_MAX_CHARS);
  assert.match(prompt, /## 上轮工作现场交接/);
  assert.match(prompt, /botgroup-service\.ts/);
});

test("extractHandoverCapsuleFromTurn 与 formatHandoverCapsuleForPrompt：纯规则提取 Top 8 文件与 200 字摘要", () => {
  const events: SessionTimelineEntry[] = [];
  for (let i = 1; i <= 10; i += 1) {
    events.push({
      message: {
        type: "session-timeline",
        sessionId: "s-1",
        timestamp: new Date().toISOString(),
        payload: {
          sessionId: "s-1",
          sequence: i,
          items: [
            {
              kind: "tool-call",
              itemId: `t-${i}`,
              callId: `t-${i}`,
              name: "read_file",
              status: "completed",
              detail: { type: "read", path: `src/module-${i}.ts` },
            },
          ],
        },
      },
    } as SessionTimelineEntry);
  }
  events.push({
    message: {
      type: "session-output",
      sessionId: "s-1",
      timestamp: new Date().toISOString(),
      payload: {
        sessionId: "s-1",
        stream: "event",
        eventType: "item/completed",
        jsonPayload: {
          item: {
            id: "fc-1",
            type: "fileChange",
            changes: [{ path: "src/module-3.ts" }, { path: "src/final-edit.ts" }],
          },
        },
      },
    },
  } as SessionTimelineEntry);

  const capsule = extractHandoverCapsuleFromTurn({
    turnEvents: events,
    finalReplyText: `${"方案已验证通过，".repeat(30)}\n\n\`\`\`botgroup-action\n{"action":"reply"}\n\`\`\``,
    workspaceBranch: "botgroup/product-design-studio",
    headCommit: "ad84815a",
    updatedAt: "2026-12-06T01:30:00.000Z",
  });

  assert.equal(capsule.recentFiles.length, 8);
  assert.equal(capsule.recentFiles[0], "src/final-edit.ts");
  assert.equal(capsule.recentFiles[1], "src/module-3.ts");
  assert.doesNotMatch(capsule.lastReplySummary, /botgroup-action/);
  assert.ok([...capsule.lastReplySummary].length <= 201);

  const formatted = formatHandoverCapsuleForPrompt({
    ...capsule,
    recentFiles: Array.from({ length: 8 }, (_, i) => `very/long/path/${"seg/".repeat(15)}file-${i}.ts`),
    lastReplySummary: "总结".repeat(180),
  });
  assert.equal(BOTGROUP_HANDOVER_CAPSULE_MAX_CHARS, 600);
  assert.ok(formatted.length <= BOTGROUP_HANDOVER_CAPSULE_MAX_CHARS);
  assert.equal(
    formatHandoverCapsuleForPrompt({
      updatedAt: "2026-12-06T01:30:00.000Z",
      recentFiles: [],
      lastReplySummary: "",
    }),
    "",
  );
});

test("首轮背景 file:// 折叠、梯度衰减（4×600 + 150）与旧交接胶囊兜底清洗（Top 6 ≤600字）", () => {
  const sampleLink = "[botgroup-service.ts](file:///data/remote_vibecoding_app/services/gateway/data/botgroups/_worktrees/product-design-studio/services/gateway/src/botgroup/botgroup-service.ts#L10-L20)";
  const sampleWsLink = "[plan.md](file:///data/remote_vibecoding_app/services/gateway/data/botgroups/product-design-studio/workspace/plan.md)";
  const folded = compactGroupMessagePathsForPrompt(`修改 ${sampleLink} 与 ${sampleWsLink}`);
  assert.equal(folded, "修改 services/gateway/src/botgroup/botgroup-service.ts#L10-L20 与 workspace/plan.md");

  const mkMsg = (seq: number, content: string, kind = "chat"): BotGroupMessage => ({
    seq,
    id: `fm-${seq}`,
    groupId: "g1",
    senderType: "bot",
    senderBotId: "lead",
    senderName: "架构师",
    kind,
    mentions: [],
    content,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(),
  });
  const msgs: BotGroupMessage[] = [
    mkMsg(1, `早先讨论 ${sampleLink} ${"早".repeat(300)}`),
    mkMsg(2, `更早结论 ${"旧".repeat(300)}TAIL-OLD-2`),
    mkMsg(3, "调度噪音", "stage_event"),
    mkMsg(4, "进度噪音", "bot_progress"),
    mkMsg(5, `近期A ${sampleLink} ${"甲".repeat(700)} TAIL-5`),
    mkMsg(6, `近期B ${"乙".repeat(700)} TAIL-6`),
    mkMsg(7, `近期C ${"丙".repeat(700)} TAIL-7`),
    mkMsg(8, `近期D ${"丁".repeat(700)} TAIL-8`),
  ];
  const initial = formatInitialGroupMessagesWithBudget(msgs);
  assert.ok(initial.length <= 4_000);
  assert.doesNotMatch(initial, /调度噪音|进度噪音|file:\/\/\//);
  assert.match(initial, /services\/gateway\/src\/botgroup\/botgroup-service\.ts#L10-L20/);
  assert.match(initial, /TAIL-5/);
  assert.match(initial, /TAIL-8/);
  assert.doesNotMatch(initial, /TAIL-OLD-2/);

  const cleanedCapsule = formatHandoverCapsuleForPrompt({
    updatedAt: "2026-12-23T09:00:00.000Z",
    workspaceBranch: "feat/computer-use-vm",
    headCommit: "e004bc854",
    recentFiles: [
      "/data/antigravity-profiles/acct-1/.gemini/antigravity-cli/mcp/rcodex_botgroup/botgroup_delegate.json",
      "/data/remote_vibecoding_app/services/gateway/data/botgroups/_worktrees/product-design-studio/services/gateway/src/botgroup/botgroup-prompt.ts",
      "./services/gateway/src/botgroup/botgroup-prompt.ts",
      "../../services/gateway/src/botgroup/botgroup-prompt.ts",
      "services/gateway/src/botgroup/botgroup-types.ts",
      "services/gateway/src/botgroup/botgroup-service.ts",
      "services/gateway/src/botgroup/file-4.ts",
      "services/gateway/src/botgroup/file-5.ts",
      "services/gateway/src/botgroup/file-6.ts",
      "services/gateway/src/botgroup/file-7.ts",
    ],
    lastReplySummary: "已完成首轮瘦身改造与单测验证。",
  });
  assert.ok(cleanedCapsule.length <= 600);
  assert.doesNotMatch(cleanedCapsule, /antigravity-profiles|botgroup_delegate\.json|_worktrees|\.\/|\.\.\//);
  assert.match(cleanedCapsule, /最近操作文件（Top 6）/);
  assert.equal((cleanedCapsule.match(/botgroup-prompt\.ts/g) ?? []).length, 1);
  assert.doesNotMatch(cleanedCapsule, /file-7\.ts/);
});

test("BotGroupService 低消耗重建全链路：rebuildReason 判定、胶囊继承与 manual_reset 清空", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-rebuild-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "lead-1", name: "架构师", provider: "codex", model: "gpt-5" });

  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const group = await store.createGroup({
    name: "重建审计测试群",
    members: [{ botId: "lead-1", role: "lead", handle: "lead" }],
    orchestration: { autonomousEnabled: false },
  });

  let seq = 0;
  let shouldThrowOnContinue = false;
  const nativeSessions = new Map<string, RemoteSession>();
  const eventsBySession = new Map<string, SessionTimelineEntry[]>();
  const startPrompts: string[] = [];

  const sessionsManager: TaskBotSessionManager = {
    async startSession(input) {
      seq += 1;
      const id = `sess-${seq}`;
      startPrompts.push(input.prompt);
      const now = new Date().toISOString();
      const sess: RemoteSession = {
        id,
        sessionType: "development",
        title: input.title || "lead",
        provider: input.provider || "codex",
        status: "completed",
        createdAt: now,
        lastUpdatedAt: now,
        events: [],
        approvals: [],
      } as unknown as RemoteSession;
      nativeSessions.set(id, sess);
      eventsBySession.set(id, [
        {
          message: {
            type: "session-timeline",
            sessionId: id,
            timestamp: now,
            payload: {
              sessionId: id,
              sequence: 1,
              items: [
                {
                  kind: "tool-call",
                  itemId: `read-${seq}`,
                  callId: `read-${seq}`,
                  name: "read_file",
                  status: "completed",
                  detail: { type: "read", path: `services/gateway/src/turn-${seq}.ts` },
                },
              ],
            },
          },
        } as SessionTimelineEntry,
        {
          message: {
            type: "session-output",
            sessionId: id,
            timestamp: now,
            payload: {
              sessionId: id,
              stream: "event",
              eventType: "item/completed",
              jsonPayload: {
                item: {
                  id: `ans-${seq}`,
                  type: "agentMessage",
                  phase: "final_answer",
                  text: `第 ${seq} 轮结论：已定位 turn-${seq}.ts。`,
                },
              },
            },
          },
        } as SessionTimelineEntry,
      ]);
      return sess;
    },
    async continueSession(input) {
      if (shouldThrowOnContinue) {
        throw new Error("expired native thread");
      }
      return nativeSessions.get(input.sessionId);
    },
    getSessionById: (id) => nativeSessions.get(id),
    waitForSessionTerminal: async (id) => nativeSessions.get(id)!,
    listRecentSessionEvents: (id, maxEntries) => (eventsBySession.get(id) ?? []).slice(-maxEntries),
    interruptSession: async () => undefined,
    resolveApproval: async () => undefined,
    onSessionEvent: () => () => undefined,
  };

  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: sessionsManager,
  });

  try {
    // 1. 首轮新建 -> rebuildReason = "initial"，无胶囊
    await service.sendGroupMessage(group.id, { content: "@lead 排查 turn-1", mentions: ["lead"] });
    await service.waitForIdle();
    assert.doesNotMatch(startPrompts[0]!, /## 上轮工作现场交接/);
    let bindings = await store.getMemberSessions(group.id);
    assert.equal(bindings["lead-1"]?.rebuildReason, "initial");
    assert.deepEqual(bindings["lead-1"]?.handoverCapsule?.recentFiles, ["services/gateway/src/turn-1.ts"]);

    // 2. continueSession 抛错降级 -> rebuildReason = "continue_failed" 且注入上轮胶囊
    shouldThrowOnContinue = true;
    await service.sendGroupMessage(group.id, { content: "@lead 继续排查", mentions: ["lead"] });
    await service.waitForIdle();
    shouldThrowOnContinue = false;
    assert.match(startPrompts[1]!, /## 上轮工作现场交接/);
    assert.match(startPrompts[1]!, /services\/gateway\/src\/turn-1\.ts/);
    bindings = await store.getMemberSessions(group.id);
    assert.equal(bindings["lead-1"]?.rebuildReason, "continue_failed");
    assert.ok((bindings["lead-1"]?.handoverCapsuleChars ?? 0) > 0);

    // 3. 底层会话缺失 -> rebuildReason = "session_missing"
    nativeSessions.delete(bindings["lead-1"]!.sessionId);
    await service.sendGroupMessage(group.id, { content: "@lead 再查一下", mentions: ["lead"] });
    await service.waitForIdle();
    assert.match(startPrompts[2]!, /## 上轮工作现场交接/);
    assert.match(startPrompts[2]!, /services\/gateway\/src\/turn-2\.ts/);
    bindings = await store.getMemberSessions(group.id);
    assert.equal(bindings["lead-1"]?.rebuildReason, "session_missing");

    // 4. 超过 40 轮上限 -> rebuildReason = "max_turns"
    await store.saveMemberSession(group.id, {
      ...bindings["lead-1"]!,
      turnCount: BOTGROUP_MEMBER_SESSION_MAX_TURNS,
    });
    await service.sendGroupMessage(group.id, { content: "@lead 第41轮", mentions: ["lead"] });
    await service.waitForIdle();
    assert.match(startPrompts[3]!, /## 上轮工作现场交接/);
    bindings = await store.getMemberSessions(group.id);
    assert.equal(bindings["lead-1"]?.rebuildReason, "max_turns");

    // 5. 硬配置（SOUL.md / model / permissionMode）变更 -> rebuildReason = "bootstrap_changed"
    await taskBotStore.updateBot("lead-1", { model: "gpt-5.1" });
    await service.sendGroupMessage(group.id, { content: "@lead 按新模型复核", mentions: ["lead"] });
    await service.waitForIdle();
    assert.match(startPrompts[4]!, /## 上轮工作现场交接/);
    bindings = await store.getMemberSessions(group.id);
    assert.equal(bindings["lead-1"]?.rebuildReason, "bootstrap_changed");

    // 6. 手动开启新话题 resetGroupContext -> rebuildReason = "manual_reset" 且清空胶囊不继承
    await service.resetGroupContext(group.id);
    await service.sendGroupMessage(group.id, { content: "@lead 全新话题开始", mentions: ["lead"] });
    await service.waitForIdle();
    assert.doesNotMatch(startPrompts[5]!, /## 上轮工作现场交接/);
    bindings = await store.getMemberSessions(group.id);
    assert.equal(bindings["lead-1"]?.rebuildReason, "manual_reset");
    assert.equal(bindings["lead-1"]?.handoverCapsuleChars, undefined);

    // 7. 校验 GET /botgroups/:groupId/sessions 透出完整重建原因，且 history 文件不存 handoverCapsule 原文
    const routeResp = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: `/botgroups/${group.id}/sessions`,
        searchParams: new URLSearchParams("limit=20"),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(routeResp?.status, 200);
    const sessions = (routeResp?.body as { sessions: Array<Record<string, unknown>> }).sessions;
    const reasons = sessions.map((s) => s.rebuildReason);
    assert.deepEqual(reasons, [
      "manual_reset",
      "bootstrap_changed",
      "max_turns",
      "session_missing",
      "continue_failed",
      "initial",
    ]);
    assert.ok((sessions[1]?.handoverCapsuleChars as number) > 0);
    assert.equal(sessions[0]?.handoverCapsuleChars, undefined);

    const historyFile = await store.getMemberSessionHistory(group.id);
    assert.equal(historyFile.length, 6);
    assert.equal("handoverCapsule" in (historyFile[0] as unknown as Record<string, unknown>), false);
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("mode=delta 续聊增量分级硬预算：delegate 精准交棒（≤1000字/3条+源头去重）与常规/汇总（≤2500字衰减）", () => {
  const mkMsg = (seq: number, senderBotId: string, senderName: string, content: string, kind = "chat"): BotGroupMessage => ({
    seq,
    id: `dm-${seq}`,
    groupId: "g1",
    senderType: senderBotId === "user" ? "user" : "bot",
    ...(senderBotId === "user" ? {} : { senderBotId }),
    senderName,
    kind,
    mentions: [],
    content,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(),
  });

  // 1. 队友精准 delegate 交棒：过滤 stage_event/bot_progress，只留最近 3 条单行摘要且 ≤ 1000 字，并对重合源消息去重
  const handoffReport = "已完成增量预算模块改造，重点修改了 formatDeltaGroupMessagesWithBudget 与 overlap 检测逻辑，单测全部通过。";
  const handoffMessages: BotGroupMessage[] = [
    mkMsg(1, "pm", "PM", "早期背景一：".repeat(30)),
    mkMsg(2, "ux", "UX", "早期背景二：".repeat(30)),
    mkMsg(3, "ui", "UI", "早期背景三：".repeat(30)),
    mkMsg(4, "fe", "前端", `${"前端改稿详情，".repeat(40)}TAIL-FE-END`),
    mkMsg(5, "ops", "运维", "过程进度消息不应进入增量", "bot_progress"),
    mkMsg(6, "ops", "运维", "系统 stage 消息不应进入增量", "stage_event"),
    mkMsg(7, "lead", "架构师", handoffReport),
  ];
  const handoffDeliveries = [
    {
      id: "d-1",
      groupId: "g1",
      generation: 1,
      fromType: "bot" as const,
      fromBotId: "lead",
      fromName: "架构师",
      targetBotId: "backend",
      task: `${handoffReport} 请后端复核单测。`,
      hop: 2,
      sourceMessageSeq: 7,
      createdAt: new Date().toISOString(),
    },
  ];
  const deltaHandoff = formatDeltaGroupMessagesWithBudget(handoffMessages, handoffDeliveries);
  assert.ok(deltaHandoff.length <= BOTGROUP_DELTA_HANDOFF_CHAR_BUDGET);
  assert.doesNotMatch(deltaHandoff, /过程进度消息|系统 stage 消息/);
  // 最多保留最近 3 条有效增量（#2, #4, #7），#1 被截出窗口
  assert.doesNotMatch(deltaHandoff, /#1 PM/);
  const handoffBlocks = deltaHandoff.split("\n\n");
  assert.equal(handoffBlocks.length, BOTGROUP_DELTA_HANDOFF_MAX_MESSAGES);
  // #7 与交棒 task 高度重合，已被去重为 1 行索引提示
  assert.match(handoffBlocks[2]!, /正文与本轮交棒指令高度重合/);

  // 2. 管理员追问 / Lead 汇总模式：总预算 ≤ 2500 字，最近 3 条单条 ≤ 400 字（头尾保留），更早消息 ≤ 120 字摘要
  const generalMessages: BotGroupMessage[] = [];
  for (let i = 1; i <= 10; i += 1) {
    generalMessages.push(
      mkMsg(i, "fe", "前端", `第${i}轮长报告：${"细节描述，".repeat(110)}关键尾结论-${i}`),
    );
  }
  const synthesisPrompt = buildGroupChatTurnPrompt({
    mode: "delta",
    currentBotId: "pm",
    deliveries: [
      {
        id: "d-syn",
        groupId: "g1",
        generation: 1,
        fromType: "system",
        fromName: "群聊调度",
        targetBotId: "pm",
        task: "汇总收口",
        hop: 3,
        isSynthesis: true,
        completedBotIds: ["fe"],
        createdAt: new Date().toISOString(),
      },
    ],
    messages: generalMessages,
  });
  const deltaSection = synthesisPrompt.match(/## 群内新增动态（增量）\n([\s\S]*?)\n\n## /)?.[1] ?? "";
  assert.ok(deltaSection.length > 0 && deltaSection.length <= BOTGROUP_DELTA_GENERAL_CHAR_BUDGET);
  // 最近 3 条采用头尾保留，尾部关键结论不丢失
  assert.match(deltaSection, /关键尾结论-10/);
  assert.match(deltaSection, /关键尾结论-9/);
  assert.match(deltaSection, /关键尾结论-8/);
  // 第 7 条及更早属于衰减摘要（单行 ≤ 120 字），不会把整篇尾结论灌入
  assert.doesNotMatch(deltaSection, /关键尾结论-7/);
});

test("extractHandoverCapsuleFromTurn：过滤内部 MCP schema、归一相对/绝对路径去重并兼容 Codex 命令事件", () => {
  const workspacePath = "/data/remote_vibecoding_app/services/gateway/data/botgroups/_worktrees/product-design-studio";
  const now = new Date().toISOString();
  const events: SessionTimelineEntry[] = [
    {
      message: {
        type: "session-timeline",
        sessionId: "s-ag",
        timestamp: now,
        payload: {
          sessionId: "s-ag",
          sequence: 1,
          items: [
            {
              kind: "tool-call",
              itemId: "mcp-1",
              callId: "mcp-1",
              name: "read_file",
              status: "completed",
              detail: {
                type: "read",
                path: "/data/remote_vibecoding_app/services/gateway/data/antigravity-profiles/acct-1/.gemini/antigravity-cli/mcp/rcodex_botgroup/botgroup_ask_user.json",
              },
            },
            {
              kind: "tool-call",
              itemId: "rel-1",
              callId: "rel-1",
              name: "read_file",
              status: "completed",
              detail: {
                type: "read",
                path: "../../data/remote_vibecoding_app/services/gateway/data/botgroups/_worktrees/product-design-studio/services/gateway/src/botgroup/botgroup-service.ts",
              },
            },
            {
              kind: "tool-call",
              itemId: "abs-1",
              callId: "abs-1",
              name: "edit_file",
              status: "completed",
              detail: {
                type: "edit",
                path: `${workspacePath}/services/gateway/src/botgroup/botgroup-service.ts`,
              },
            },
          ],
        },
      },
    } as SessionTimelineEntry,
    {
      message: {
        type: "session-output",
        sessionId: "s-codex",
        timestamp: now,
        payload: {
          sessionId: "s-codex",
          stream: "event",
          eventType: "item/completed",
          jsonPayload: {
            item: {
              id: "cmd-1",
              type: "commandExecution",
              command: "sed -n '1,40p' apps/console/src/app.tsx && git diff -- origin/main",
              commandActions: [
                { type: "read", path: `${workspacePath}/services/gateway/src/botgroup/botgroup-session-audit.ts` },
              ],
            },
          },
        },
      },
    } as SessionTimelineEntry,
    {
      message: {
        type: "session-output",
        sessionId: "s-codex-patch",
        timestamp: now,
        payload: {
          sessionId: "s-codex-patch",
          stream: "event",
          eventType: "item/completed",
          jsonPayload: {
            item: {
              id: "fc-patch",
              type: "fileChange",
              patch: "*** Update File: services/gateway/src/botgroup/botgroup-delivery.ts\n",
            },
          },
        },
      },
    } as SessionTimelineEntry,
  ];

  const capsule = extractHandoverCapsuleFromTurn({
    turnEvents: events,
    finalReplyText: "已完成排查。",
    workspacePath,
    updatedAt: now,
  });

  assert.deepEqual(capsule.recentFiles, [
    "services/gateway/src/botgroup/botgroup-delivery.ts",
    "apps/console/src/app.tsx",
    "services/gateway/src/botgroup/botgroup-session-audit.ts",
    "services/gateway/src/botgroup/botgroup-service.ts",
  ]);
});

test("scope && delivery 模式：脏游标归零、落后 500 条及超预算续聊仅取最新窗口并推进游标", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-scope-cursor-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "lead-1", name: "架构师", provider: "codex", model: "gpt-5" });

  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const group = await store.createGroup({
    name: "任务隔离游标回归群",
    members: [{ botId: "lead-1", role: "lead", handle: "lead" }],
    orchestration: { autonomousEnabled: false, taskIsolationMode: "enforced" },
  });

  const startPrompts: string[] = [];
  const continuePrompts: string[] = [];
  const nativeSessions = new Map<string, RemoteSession>();
  let seq = 0;

  const sessionsManager: TaskBotSessionManager = {
    async startSession(input) {
      seq += 1;
      const id = `sess-scope-${seq}`;
      startPrompts.push(input.prompt);
      const now = new Date().toISOString();
      const sess = {
        id,
        sessionType: "development",
        title: input.title || "lead",
        provider: input.provider || "codex",
        status: "completed",
        createdAt: now,
        lastUpdatedAt: now,
        events: [],
        approvals: [],
      } as unknown as RemoteSession;
      nativeSessions.set(id, sess);
      return sess;
    },
    async continueSession(input) {
      continuePrompts.push(input.prompt);
      return nativeSessions.get(input.sessionId);
    },
    getSessionById: (id) => nativeSessions.get(id),
    waitForSessionTerminal: async (id) => nativeSessions.get(id)!,
    listRecentSessionEvents: (id) => [
      {
        message: {
          type: "session-output",
          sessionId: id,
          timestamp: new Date().toISOString(),
          payload: {
            sessionId: id,
            stream: "event",
            eventType: "item/completed",
            jsonPayload: {
              item: { id: `ans-${id}`, type: "agentMessage", phase: "final_answer", text: "收到，已处理。" },
            },
          },
        },
      } as SessionTimelineEntry,
    ],
    interruptSession: async () => undefined,
    resolveApproval: async () => undefined,
    onSessionEvent: () => () => undefined,
  };

  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: sessionsManager,
  });

  try {
    // 1. 先写入 60 条历史消息，并通过首轮建立真实 binding（含匹配 bootstrapHash）
    for (let i = 1; i <= 60; i += 1) {
      await store.appendMessage(group.id, {
        senderType: "bot",
        senderBotId: "other-bot",
        senderName: "其他成员",
        kind: "chat",
        mentions: [],
        content: `历史消息-${i}-内容`,
      });
    }
    await service.sendGroupMessage(group.id, { content: "@lead 首轮建立会话", mentions: ["lead"] });
    await service.waitForIdle();
    let bindings = await store.getMemberSessions(group.id);
    const baseBinding = bindings["lead-1"]!;
    assert.ok(baseBinding.lastSeenSeq >= 61);

    // 2. 模拟回滚残留 lastSeenSeq = 0（canContinue 仍为 true）
    await store.saveMemberSession(group.id, { ...baseBinding, lastSeenSeq: 0 });
    await service.sendGroupMessage(group.id, { content: "@lead 脏游标归零恢复", mentions: ["lead"] });
    await service.waitForIdle();
    const zeroCursorPrompt = continuePrompts.at(-1)!;
    assert.match(zeroCursorPrompt, /历史消息-60-内容/);
    assert.doesNotMatch(zeroCursorPrompt, /#1 其他成员 历史消息-1-内容/);
    bindings = await store.getMemberSessions(group.id);
    assert.ok(bindings["lead-1"]!.lastSeenSeq >= 63);

    // 3. 追加 500 条新消息，模拟成员游标落后 500 条（> 96）
    const beforeLagSeq = bindings["lead-1"]!.lastSeenSeq;
    for (let i = 1; i <= 500; i += 1) {
      await store.appendMessage(group.id, {
        senderType: "bot",
        senderBotId: "other-bot",
        senderName: "其他成员",
        kind: "chat",
        mentions: [],
        content: `新增消息-${i}-TAIL`,
      });
    }
    await service.sendGroupMessage(group.id, { content: "@lead 落后500条恢复", mentions: ["lead"] });
    await service.waitForIdle();
    const laggedPrompt = continuePrompts.at(-1)!;
    assert.match(laggedPrompt, /新增消息-500-TAIL/);
    assert.doesNotMatch(laggedPrompt, /新增消息-1-TAIL/);
    bindings = await store.getMemberSessions(group.id);
    assert.ok(bindings["lead-1"]!.lastSeenSeq >= beforeLagSeq + 500);

    // 4. 正常续聊窗口（<= 96）但增量正文超预算 -> 优先保留尾部最新消息并推进游标
    const beforeBudgetSeq = bindings["lead-1"]!.lastSeenSeq;
    for (let i = 1; i <= 30; i += 1) {
      await store.appendMessage(group.id, {
        senderType: "bot",
        senderBotId: "other-bot",
        senderName: "其他成员",
        kind: "chat",
        mentions: [],
        content: `预算消息-${i}-${"长文本".repeat(120)}`,
      });
    }
    await service.sendGroupMessage(group.id, { content: "@lead 超预算增量验证", mentions: ["lead"] });
    await service.waitForIdle();
    const budgetPrompt = continuePrompts.at(-1)!;
    assert.match(budgetPrompt, /预算消息-30-/);
    assert.doesNotMatch(budgetPrompt, /预算消息-1-/);
    bindings = await store.getMemberSessions(group.id);
    assert.ok(bindings["lead-1"]!.lastSeenSeq >= beforeBudgetSeq + 30);
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("scope && delivery 回落重建恢复 L0 Repo Map 与最新 40 条，预检切号归因准确", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-fallback-preflight-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "lead-1", name: "架构师", provider: "codex", model: "gpt-5" });

  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const group = await store.createGroup({
    name: "回落与预检切号测试群",
    members: [{ botId: "lead-1", role: "lead", handle: "lead" }],
    orchestration: { autonomousEnabled: false, taskIsolationMode: "enforced" },
  });

  const startPrompts: string[] = [];
  const assembleCalls: boolean[] = [];
  const nativeSessions = new Map<string, RemoteSession>();
  let seq = 0;
  let throwContinue = false;
  let preflightSwitchTarget: string | undefined;

  const sessionsManager: TaskBotSessionManager = {
    async startSession(input) {
      seq += 1;
      const id = `sess-fb-${seq}`;
      startPrompts.push(input.prompt);
      const now = new Date().toISOString();
      const sess = {
        id,
        sessionType: "development",
        title: input.title || "lead",
        provider: input.provider || "codex",
        status: "completed",
        createdAt: now,
        lastUpdatedAt: now,
        events: [],
        approvals: [],
      } as unknown as RemoteSession;
      nativeSessions.set(id, sess);
      return sess;
    },
    async continueSession(input) {
      if (throwContinue) throw new Error("native session closed");
      return nativeSessions.get(input.sessionId);
    },
    getSessionById: (id) => nativeSessions.get(id),
    waitForSessionTerminal: async (id) => nativeSessions.get(id)!,
    listRecentSessionEvents: (id) => [
      {
        message: {
          type: "session-timeline",
          sessionId: id,
          timestamp: new Date().toISOString(),
          payload: {
            sessionId: id,
            sequence: 1,
            items: [
              {
                kind: "tool-call",
                itemId: `t-${id}`,
                callId: `t-${id}`,
                name: "read_file",
                status: "completed",
                detail: { type: "read", path: `services/gateway/src/fb-${seq}.ts` },
              },
            ],
          },
        },
      } as SessionTimelineEntry,
      {
        message: {
          type: "session-output",
          sessionId: id,
          timestamp: new Date().toISOString(),
          payload: {
            sessionId: id,
            stream: "event",
            eventType: "item/completed",
            jsonPayload: {
              item: { id: `ans-${id}`, type: "agentMessage", phase: "final_answer", text: `第${seq}轮完成` },
            },
          },
        },
      } as SessionTimelineEntry,
    ],
    interruptSession: async () => undefined,
    resolveApproval: async () => undefined,
    onSessionEvent: () => () => undefined,
  };

  const memoryBridge = {
    async assemblePromptContext() {
      return "L0_REPO_MAP_MARKER";
    },
    async assemblePromptContextWithTrace(_ctx: unknown, _hint: string, opts?: { skipRepoMapIfCommit?: string }) {
      const skipped = Boolean(opts?.skipRepoMapIfCommit);
      assembleCalls.push(!skipped);
      return {
        promptText: skipped ? "记忆索引（跳过 Repo Map）" : "## L0 Repo Map\nREPO_MAP_RESTORED_SENTINEL",
        trace: {
          recalledEntries: [],
          repoMapIncluded: !skipped,
          repoMapCommit: "abc1234",
          delivery: "injected" as const,
        },
      };
    },
  };

  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: sessionsManager,
    memoryBridge: memoryBridge as unknown as NonNullable<ConstructorParameters<typeof BotGroupService>[0]["memoryBridge"]>,
    accountFailover: {
      coordinator: {
        async ensureHealthyActiveAccount() {
          return preflightSwitchTarget;
        },
      } as unknown as NonNullable<ConstructorParameters<typeof BotGroupService>[0]["accountFailover"]>["coordinator"],
    },
  });

  try {
    // 1. 首轮建立会话并记录 lastInjectedRepoMapCommit = abc1234
    await service.sendGroupMessage(group.id, { content: "@lead 首轮建档", mentions: ["lead"] });
    await service.waitForIdle();
    assert.match(startPrompts[0]!, /REPO_MAP_RESTORED_SENTINEL/);

    // 2. 续聊失败回落 buildFallbackPrompt -> 应重调 assembleMemory(true) 补回 L0 Repo Map、拉取最新 40 条并注入胶囊
    await store.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "other-bot",
      senderName: "其他成员",
      kind: "chat",
      mentions: [],
      content: "回落前最新讨论-MARKER",
    });
    throwContinue = true;
    await service.sendGroupMessage(group.id, { content: "@lead 触发回落重建", mentions: ["lead"] });
    await service.waitForIdle();
    throwContinue = false;
    assert.match(startPrompts[1]!, /REPO_MAP_RESTORED_SENTINEL/);
    assert.match(startPrompts[1]!, /回落前最新讨论-MARKER/);
    assert.match(startPrompts[1]!, /## 上轮工作现场交接/);

    // 3. preflightBotAccount 触发切号新建 -> rebuildDetail 应为精确切号文案，不能误报为续聊失败
    preflightSwitchTarget = "acct-backup";
    await service.sendGroupMessage(group.id, { content: "@lead 触发预检切号", mentions: ["lead"] });
    await service.waitForIdle();
    preflightSwitchTarget = undefined;
    const bindings = await store.getMemberSessions(group.id);
    assert.equal(bindings["lead-1"]?.rebuildDetail, "账号额度受限，已自动切号新建会话");
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("硬/软配置分离：软变更不重建且追加 ≤1200 字增量提示，硬变更仍触发 bootstrap_changed", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-soft-config-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "lead-1", name: "架构师", provider: "codex", model: "gpt-5" });
  await taskBotStore.createBot({ id: "extra-1", name: "顾问", provider: "codex", model: "gpt-5" });

  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const group = await store.createGroup({
    name: "软配置缓存保护群",
    description: "初始简介",
    members: [{ botId: "lead-1", role: "lead", handle: "lead" }],
    orchestration: { autonomousEnabled: false, guidelines: "初始协作规则" },
  });

  const startPrompts: string[] = [];
  const continuePrompts: string[] = [];
  const nativeSessions = new Map<string, RemoteSession>();
  let seq = 0;

  const sessionsManager: TaskBotSessionManager = {
    async startSession(input) {
      seq += 1;
      const id = `sess-sc-${seq}`;
      startPrompts.push(input.prompt);
      const now = new Date().toISOString();
      const sess = {
        id,
        sessionType: "development",
        title: input.title || "lead",
        provider: input.provider || "codex",
        status: "completed",
        createdAt: now,
        lastUpdatedAt: now,
        events: [],
        approvals: [],
      } as unknown as RemoteSession;
      nativeSessions.set(id, sess);
      return sess;
    },
    async continueSession(input) {
      continuePrompts.push(input.prompt);
      return nativeSessions.get(input.sessionId);
    },
    getSessionById: (id) => nativeSessions.get(id),
    waitForSessionTerminal: async (id) => nativeSessions.get(id)!,
    listRecentSessionEvents: (id) => [
      {
        message: {
          type: "session-output",
          sessionId: id,
          timestamp: new Date().toISOString(),
          payload: {
            sessionId: id,
            stream: "event",
            eventType: "item/completed",
            jsonPayload: {
              item: { id: `ans-${id}`, type: "agentMessage", phase: "final_answer", text: "收到。" },
            },
          },
        },
      } as SessionTimelineEntry,
    ],
    interruptSession: async () => undefined,
    resolveApproval: async () => undefined,
    onSessionEvent: () => () => undefined,
  };

  const service = new BotGroupService({ store, taskBotStore, sessions: sessionsManager });

  try {
    // 1. 首轮建立主会话
    await service.sendGroupMessage(group.id, { content: "@lead 首轮建立长缓存", mentions: ["lead"] });
    await service.waitForIdle();
    assert.equal(startPrompts.length, 1);
    const origSessionId = (await store.getMemberSessions(group.id))["lead-1"]!.sessionId;
    const origSoftHash = (await store.getMemberSessions(group.id))["lead-1"]!.softConfigHash;
    assert.ok(origSoftHash);

    // 2. 软变更：新增无关成员 + 修改 guidelines（含超长文本验证 1200 字硬上限）+ 追加 MEMORY.md
    await store.updateGroup(group.id, {
      members: [
        { botId: "lead-1", role: "lead", handle: "lead" },
        { botId: "extra-1", role: "specialist", handle: "extra" },
      ],
      orchestration: { guidelines: `新规则：${"约束条款，".repeat(300)}末尾规则锚点` },
    });
    await taskBotStore.writeCoreFiles("lead-1", {
      memory: `${"历史记忆，".repeat(150)}最新追加记忆锚点`,
    });
    await service.sendGroupMessage(group.id, { content: "@lead 软变更后继续", mentions: ["lead"] });
    await service.waitForIdle();

    // 必须继续复用原会话，绝不重建
    assert.equal(startPrompts.length, 1);
    assert.equal(continuePrompts.length, 1);
    const softPrompt = continuePrompts[0]!;
    assert.match(softPrompt, /^## 本群配置\/成员或个人记忆已更新/);
    assert.match(softPrompt, /群成员名录/);
    assert.match(softPrompt, /本群协作约定/);
    assert.match(softPrompt, /末尾规则锚点/);
    assert.match(softPrompt, /最新追加记忆锚点/);
    assert.doesNotMatch(softPrompt, /- 群名称：/);
    const noticeBlock = softPrompt.split("\n\n## ")[0]!;
    assert.ok([...noticeBlock].length <= BOTGROUP_SOFT_CONFIG_NOTICE_MAX_CHARS);
    const afterSoft = (await store.getMemberSessions(group.id))["lead-1"]!;
    assert.equal(afterSoft.sessionId, origSessionId);
    assert.notEqual(afterSoft.softConfigHash, origSoftHash);

    // 3. 再次发消息无软变更 -> 不再重复附加更新提示
    await service.sendGroupMessage(group.id, { content: "@lead 无变更续聊", mentions: ["lead"] });
    await service.waitForIdle();
    assert.equal(startPrompts.length, 1);
    assert.doesNotMatch(continuePrompts[1]!, /本群配置\/成员或个人记忆已更新/);

    // 4. 硬变更验证：修改 SOUL.md -> 必须触发 bootstrap_changed 重建
    await taskBotStore.writeCoreFiles("lead-1", { soul: "新的核心行为准则：严格先查证后回答。" });
    await service.sendGroupMessage(group.id, { content: "@lead SOUL 变更", mentions: ["lead"] });
    await service.waitForIdle();
    assert.equal(startPrompts.length, 2);
    assert.equal((await store.getMemberSessions(group.id))["lead-1"]?.rebuildReason, "bootstrap_changed");

    // 5. 硬变更验证：修改 permissionMode -> 必须触发 bootstrap_changed 重建
    await taskBotStore.updateBot("lead-1", { permissionMode: "ask" });
    await service.sendGroupMessage(group.id, { content: "@lead 权限模式变更", mentions: ["lead"] });
    await service.waitForIdle();
    assert.equal(startPrompts.length, 3);
    assert.equal((await store.getMemberSessions(group.id))["lead-1"]?.rebuildReason, "bootstrap_changed");

    // 6. 单测软配置增量提示函数：升级旧 binding（prevHash=undefined）不误报
    const snap = {
      groupName: "群A",
      groupDescription: "简介",
      roster: "- @lead",
      guidelines: "规则",
      memory: "记忆",
      knowledgeIndex: "知识",
    };
    const nextHash = computeBotGroupSoftConfigHash(snap);
    assert.equal(buildBotGroupSoftConfigUpdateNotice(undefined, nextHash, snap), "");
    assert.equal(buildBotGroupSoftConfigUpdateNotice(nextHash, nextHash, snap), "");
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("特殊轮次隔离（定时/planOnly）不覆盖主会话，可恢复 cancelled 会话优先续聊且失败兜底重建", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-ephemeral-resume-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "lead-1", name: "架构师", provider: "codex", model: "gpt-5" });

  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const group = await store.createGroup({
    name: "隔离与恢复测试群",
    members: [{ botId: "lead-1", role: "lead", handle: "lead" }],
    orchestration: { autonomousEnabled: false },
  });

  const startIds: string[] = [];
  const continueIds: string[] = [];
  const nativeSessions = new Map<string, RemoteSession>();
  let seq = 0;
  let throwOnContinue = false;

  const sessionsManager: TaskBotSessionManager = {
    async startSession(input) {
      seq += 1;
      const id = `sess-er-${seq}`;
      startIds.push(id);
      const now = new Date().toISOString();
      const sess = {
        id,
        sessionType: "development",
        title: input.title || "lead",
        provider: input.provider || "codex",
        providerSessionId: `provider-${id}`,
        canResume: true,
        status: "completed",
        createdAt: now,
        lastUpdatedAt: now,
        events: [],
        approvals: [],
      } as unknown as RemoteSession;
      nativeSessions.set(id, sess);
      return sess;
    },
    async continueSession(input) {
      continueIds.push(input.sessionId);
      if (throwOnContinue) throw new Error("provider thread unavailable");
      return nativeSessions.get(input.sessionId);
    },
    getSessionById: (id) => nativeSessions.get(id),
    waitForSessionTerminal: async (id) => nativeSessions.get(id)!,
    listRecentSessionEvents: (id) => [
      {
        message: {
          type: "session-output",
          sessionId: id,
          timestamp: new Date().toISOString(),
          payload: {
            sessionId: id,
            stream: "event",
            eventType: "item/completed",
            jsonPayload: {
              item: { id: `ans-${id}`, type: "agentMessage", phase: "final_answer", text: `完成-${id}` },
            },
          },
        },
      } as SessionTimelineEntry,
    ],
    interruptSession: async () => undefined,
    resolveApproval: async () => undefined,
    onSessionEvent: () => () => undefined,
  };

  const service = new BotGroupService({ store, taskBotStore, sessions: sessionsManager });

  try {
    // 1. 建立主会话
    await service.sendGroupMessage(group.id, { content: "@lead 建立主会话", mentions: ["lead"] });
    await service.waitForIdle();
    const mainSessionId = (await store.getMemberSessions(group.id))["lead-1"]!.sessionId;
    assert.equal(mainSessionId, "sess-er-1");

    // 2. 插入定时触发轮 -> 必须新建隔离会话，且不得覆盖主会话绑定
    await service.executeScheduledPrompt({
      groupId: group.id,
      schedule: {
        id: "sched-1",
        name: "巡检",
        prompt: "@lead 定时巡检",
        enabled: true,
        status: "active",
        executionMode: "botgroup",
        targetGroupId: group.id,
        trigger: { type: "once", runAt: new Date().toISOString() },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as Parameters<BotGroupService["executeScheduledPrompt"]>[0]["schedule"],
      run: {
        id: "run-1",
        scheduleId: "sched-1",
        status: "running",
        scheduledAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
      } as Parameters<BotGroupService["executeScheduledPrompt"]>[0]["run"],
      timeoutMs: 10_000,
    });
    assert.equal(startIds.length, 2);
    assert.equal((await store.getMemberSessions(group.id))["lead-1"]!.sessionId, mainSessionId);

    // 3. 下一轮普通对话 -> 继续复用原主会话 sess-er-1
    await service.sendGroupMessage(group.id, { content: "@lead 回到主线", mentions: ["lead"] });
    await service.waitForIdle();
    assert.deepEqual(continueIds, [mainSessionId]);

    // 4. 插入 planOnly 只读规划轮（经内部投递入口）-> 不复用且不覆盖主会话绑定
    await (service as unknown as {
      executeDeliveryBatch: (ctx: unknown) => Promise<void>;
    }).executeDeliveryBatch({
      groupId: group.id,
      targetBotId: "lead-1",
      generation: 99,
      batch: [
        {
          id: "plan-1",
          groupId: group.id,
          generation: 99,
          fromType: "user",
          fromName: "管理员",
          targetBotId: "lead-1",
          task: "只读规划",
          hop: 1,
          createdAt: new Date().toISOString(),
          todo: { id: "td-1", title: "规划", planOnly: true },
        },
      ],
      getActiveGenerations: () => [99],
      isCancelled: () => false,
    });
    assert.equal(startIds.length, 3);
    assert.equal((await store.getMemberSessions(group.id))["lead-1"]!.sessionId, mainSessionId);

    // 5. 模拟 Gateway 重启导致会话 cancelled，但 canResume !== false 且有 providerSessionId -> 优先 continueSession 复用
    const origSess = nativeSessions.get(mainSessionId)!;
    nativeSessions.set(mainSessionId, {
      ...origSess,
      status: "cancelled",
      canResume: true,
      providerSessionId: "provider-sess-er-1",
    } as RemoteSession);
    await service.sendGroupMessage(group.id, { content: "@lead 重启后恢复", mentions: ["lead"] });
    await service.waitForIdle();
    assert.equal(startIds.length, 3);
    assert.deepEqual(continueIds, [mainSessionId, mainSessionId]);

    // 6. cancelled + canResume=true 但底层续聊抛错 -> 无缝回落 startSession 重建
    throwOnContinue = true;
    await service.sendGroupMessage(group.id, { content: "@lead 续聊失败回落", mentions: ["lead"] });
    await service.waitForIdle();
    throwOnContinue = false;
    assert.equal(startIds.length, 4);
    assert.equal((await store.getMemberSessions(group.id))["lead-1"]!.rebuildReason, "continue_failed");

    // 7. cancelled 且 canResume=false -> 不再尝试 continueSession，直接新建重建
    const newMainId = (await store.getMemberSessions(group.id))["lead-1"]!.sessionId;
    nativeSessions.set(newMainId, {
      ...nativeSessions.get(newMainId)!,
      status: "cancelled",
      canResume: false,
      providerSessionId: "provider-blocked",
    } as RemoteSession);
    const continueCountBefore = continueIds.length;
    await service.sendGroupMessage(group.id, { content: "@lead 不可恢复直接重建", mentions: ["lead"] });
    await service.waitForIdle();
    assert.equal(continueIds.length, continueCountBefore);
    assert.equal(startIds.length, 5);
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("软配置更新遇续聊中断（带半截正文/failureReason）不提前推进 softConfigHash，下轮仍补推增量提示", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-soft-interrupted-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "lead-1", name: "架构师", provider: "codex", model: "gpt-5" });

  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const group = await store.createGroup({
    name: "软变更中断回归群",
    members: [{ botId: "lead-1", role: "lead", handle: "lead" }],
    orchestration: { autonomousEnabled: false, guidelines: "规则 v1" },
  });

  const continuePrompts: string[] = [];
  const nativeSessions = new Map<string, RemoteSession>();
  let failNextTerminal = false;
  let seq = 0;

  const sessionsManager: TaskBotSessionManager = {
    async startSession(input) {
      seq += 1;
      const id = `sess-si-${seq}`;
      const now = new Date().toISOString();
      const sess = {
        id,
        sessionType: "development",
        title: input.title || "lead",
        provider: input.provider || "codex",
        providerSessionId: `provider-${id}`,
        canResume: true,
        status: "completed",
        createdAt: now,
        lastUpdatedAt: now,
        events: [],
        approvals: [],
      } as unknown as RemoteSession;
      nativeSessions.set(id, sess);
      return sess;
    },
    async continueSession(input) {
      continuePrompts.push(input.prompt);
      const existing = nativeSessions.get(input.sessionId);
      if (!existing) return undefined;
      const next = {
        ...existing,
        status: failNextTerminal ? "cancelled" : "completed",
        canResume: true,
        providerSessionId: existing.providerSessionId,
      } as RemoteSession;
      nativeSessions.set(input.sessionId, next);
      return next;
    },
    getSessionById: (id) => nativeSessions.get(id),
    waitForSessionTerminal: async (id) => nativeSessions.get(id)!,
    listRecentSessionEvents: (id) => [
      {
        message: {
          type: "session-output",
          sessionId: id,
          timestamp: new Date().toISOString(),
          payload: {
            sessionId: id,
            stream: "event",
            eventType: "item/completed",
            jsonPayload: {
              item: { id: `ans-${id}`, type: "agentMessage", phase: "final_answer", text: "半截或完整回复。" },
            },
          },
        },
      } as SessionTimelineEntry,
    ],
    interruptSession: async () => undefined,
    resolveApproval: async () => undefined,
    onSessionEvent: () => () => undefined,
  };

  const service = new BotGroupService({ store, taskBotStore, sessions: sessionsManager });

  try {
    // 1. 首轮建立主会话并落盘初始 softConfigHash
    await service.sendGroupMessage(group.id, { content: "@lead 首轮建档", mentions: ["lead"] });
    await service.waitForIdle();
    const initialBinding = (await store.getMemberSessions(group.id))["lead-1"]!;
    const initialSoftHash = initialBinding.softConfigHash;
    assert.ok(initialSoftHash);

    // 2. 更新软配置 guidelines，但本轮续聊以 cancelled 终态结束（带半截正文，触发 persistTurnSession）
    await store.updateGroup(group.id, {
      orchestration: { guidelines: "规则 v2：必查中断回合" },
    });
    failNextTerminal = true;
    await service.sendGroupMessage(group.id, { content: "@lead 中断回合", mentions: ["lead"] });
    await service.waitForIdle();
    failNextTerminal = false;

    assert.equal(continuePrompts.length, 1);
    assert.match(continuePrompts[0]!, /规则 v2：必查中断回合/);
    const afterInterrupted = (await store.getMemberSessions(group.id))["lead-1"]!;
    assert.equal(afterInterrupted.sessionId, initialBinding.sessionId);
    // 关键断言：中断回合不得提前推进 softConfigHash
    assert.equal(afterInterrupted.softConfigHash, initialSoftHash);

    // 3. 下轮恢复续聊成功后，仍必须补推同一软配置变更提示并推进 softConfigHash
    await service.sendGroupMessage(group.id, { content: "@lead 恢复续聊", mentions: ["lead"] });
    await service.waitForIdle();
    assert.equal(continuePrompts.length, 2);
    assert.match(continuePrompts[1]!, /## 本群配置\/成员或个人记忆已更新/);
    assert.match(continuePrompts[1]!, /规则 v2：必查中断回合/);
    const afterRecovered = (await store.getMemberSessions(group.id))["lead-1"]!;
    assert.notEqual(afterRecovered.softConfigHash, initialSoftHash);

    // 4. 再次续聊无变更 -> 不再重复推送
    await service.sendGroupMessage(group.id, { content: "@lead 再次续聊", mentions: ["lead"] });
    await service.waitForIdle();
    assert.equal(continuePrompts.length, 3);
    assert.doesNotMatch(continuePrompts[2]!, /本群配置\/成员或个人记忆已更新/);
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

