import { waitForTestState } from "./test-support/wait.test.js";
import { canAutoCallback } from "./botgroup/botgroup-task-callback.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { handleBotGroupRoute } from "./botgroup/botgroup-route.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import {
  BOARD_LEDGER_STALE_RUNNING_MS,
  buildLedgerSnapshotsSignature,
  cleanBoardTaskTitle,
  extractLedgerTaskBoardSnapshots,
  formatBoardFailureSummary,
  overlayTaskBoardRuntimeState,
  projectGroupTaskBoardIncremental,
  reconcileBoardTaskWithLedger,
  resolveTaskLedgerSnapshot,
  type LedgerTaskBoardSnapshot,
} from "./botgroup/botgroup-task-board-projector.js";
import { BotGroupTaskLedger, type BotGroupTaskLedgerFile } from "./botgroup/botgroup-task-ledger.js";
import { BotGroupTaskBoardStore } from "./botgroup/botgroup-task-board-store.js";
import type { BoardMemberProfile } from "./botgroup/botgroup-task-board-types.js";
import type {
  BotGroupLiveMemberActivity,
  BotGroupMessage,
  BotGroupStreamEvent,
} from "./botgroup/botgroup-types.js";
import type { StartSessionRequest } from "./codex-session-manager.js";
import type { ServerMessage } from "./protocol.js";
import type { RemoteSession } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

class MinimalSessionManager implements TaskBotSessionManager {
  private seq = 0;
  private readonly sessions = new Map<string, RemoteSession>();
  private readonly events = new Map<string, SessionTimelineEntry[]>();
  private readonly listeners = new Set<(msg: ServerMessage) => void>();

  async startSession(input: StartSessionRequest): Promise<RemoteSession> {
    this.seq += 1;
    const id = `tb-sess-${this.seq}`;
    const now = new Date().toISOString();
    const session: RemoteSession = {
      id,
      sessionType: "development",
      title: input.title || "mock",
      provider: input.provider || "codex",
      workspacePath: input.workspacePath,
      status: "completed",
      createdAt: now,
      updatedAt: now,
      events: [],
      approvals: [],
    };
    this.sessions.set(id, session);
    this.events.set(id, [
      {
        sequence: 1,
        message: {
          type: "session-output",
          sessionId: id,
          payload: {
            eventType: "item/completed",
            jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: "已完成处理" } },
          },
        },
      } as unknown as SessionTimelineEntry,
    ]);
    return session;
  }

  getSessionById(sessionId: string): RemoteSession | undefined {
    return this.sessions.get(sessionId);
  }

  async waitForSessionTerminal(sessionId: string): Promise<RemoteSession> {
    return this.sessions.get(sessionId)!;
  }

  async interruptSession(): Promise<RemoteSession | undefined> {
    return undefined;
  }

  async getSessionEvents(sessionId: string): Promise<SessionTimelineEntry[]> {
    return this.events.get(sessionId) ?? [];
  }

  listRecentSessionEvents(sessionId: string): SessionTimelineEntry[] {
    return this.events.get(sessionId) ?? [];
  }

  onSessionEvent(listener: (message: ServerMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

function makeMsg(partial: Partial<BotGroupMessage> & { seq: number; createdAt: string }): BotGroupMessage {
  return {
    id: `gm-${partial.seq}`,
    groupId: "g-dev",
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    mentions: [],
    content: "",
    ...partial,
  };
}

test("projector: 零 LLM 标题清洗、30分钟拍板/短确认归并、并行分叉与 120s unclaimed/live 叠加", () => {
  const cleaned = cleanBoardTaskTitle(
    "@pm @backend 你好，请帮我 **修复** [任务看板](https://example.com) 的 `aroundSeq` 跨分段定位逻辑并返回清晰状态",
  );
  assert.equal([...cleaned.title].length <= 24, true);
  assert.equal(cleaned.title.includes("@"), false);
  assert.equal(cleaned.title.includes("**"), false);
  assert.equal(cleaned.fullTitle.startsWith("修复 任务看板 的 aroundSeq"), true);

  const memberMap = new Map<string, BoardMemberProfile>([
    ["bot-pm", { botId: "bot-pm", name: "产品经理", role: "lead", handle: "pm" }],
    ["bot-ux", { botId: "bot-ux", name: "UX 专家", role: "specialist", handle: "ux" }],
    ["bot-be", { botId: "bot-be", name: "后端开发", role: "dev", handle: "backend" }],
  ]);

  const baseMs = Date.parse("2026-12-15T10:00:00.000Z");
  const iso = (offsetSec: number) => new Date(baseMs + offsetSec * 1000).toISOString();

  const messages: BotGroupMessage[] = [
    // 需求 1：用户提问 -> PM 提问 ask_user -> 用户选择方案 1（自动归并！）-> UX/后端并行接力 -> 收口 done
    makeMsg({ seq: 1, content: "@pm 请设计平台任务看板方案", mentions: ["pm"], createdAt: iso(0) }),
    makeMsg({
      seq: 2,
      kind: "bot_progress",
      senderType: "bot",
      senderBotId: "bot-pm",
      senderName: "产品经理",
      content: "正在分析…",
      createdAt: iso(5),
    }),
    makeMsg({
      seq: 3,
      senderType: "bot",
      senderBotId: "bot-pm",
      senderName: "产品经理",
      senderRole: "lead",
      content: "请确认是否按方案 1 推进？",
      meta: { sourceMessageSeqs: [1], askUser: true, askUserQuestion: "选择哪种看板方案？" },
      createdAt: iso(10),
    }),
    makeMsg({ seq: 4, content: "选择方案 1：双视图看板", createdAt: iso(30) }),
    makeMsg({
      seq: 5,
      senderType: "bot",
      senderBotId: "bot-ux",
      senderName: "UX 专家",
      senderRole: "specialist",
      content: "已完成交互稿 [ux-board.md](file:///tmp/ux-board.md)",
      meta: { sourceMessageSeqs: [3, 4] },
      createdAt: iso(60),
    }),
    makeMsg({
      seq: 6,
      senderType: "bot",
      senderBotId: "bot-be",
      senderName: "后端开发",
      senderRole: "dev",
      content: "已完成投影接口与单测，提交号 abc1234",
      meta: {
        sourceMessageSeqs: [3, 4],
        gitChanges: { commits: [{ hash: "abc123456789", shortHash: "abc1234", subject: "board" }], files: [], totalFiles: 1, additions: 10, deletions: 0 },
      },
      createdAt: iso(70),
    }),
    // 短确认语（<=12字，无新主题）也归并到当前活跃需求或最近需求；此处 seq 3 已由 4->5/6 完成，测试一条活跃任务内的短确认归并
    makeMsg({
      seq: 7,
      content: "@backend 修复登录 401 报错",
      meta: { dispatchedFrom: { sourceBotId: "solo", sourceBotName: "单聊助手", sourceThreadId: "primary", dispatchId: "dsp_1" } },
      createdAt: iso(120),
    }),
    makeMsg({ seq: 8, content: "好的，继续", createdAt: iso(130) }),
    // 需求 3：无人认领消息（用于测试 120s unclaimed 超时）
    makeMsg({ seq: 9, content: "顺便检查下磁盘告警", createdAt: iso(200) }),
  ];

  const projected = projectGroupTaskBoardIncremental({
    group: { id: "g-dev", name: "研发群" },
    messages,
    memberByBotId: memberMap,
  });

  for (const meta of [{ replyToAskSeq: 3 }, { resolvedAskSeqs: [3] }]) {
    const directed = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" }, memberByBotId: memberMap,
      messages: [...messages.slice(0, 3),
        makeMsg({ seq: 4, createdAt: iso(4000), content: "保留双视图，默认打开列表页", meta })],
    });
    assert.equal(directed.tasks.length, 1);
    assert.deepEqual(directed.tasks[0]!.mergedMessageSeqs, [4]);
    assert.equal(directed.tasks[0]!.steps[0]!.state, "done");
    assert.equal(directed.tasks[0]!.attentionReason, undefined);
  }
  for (const askUserStatus of ["dismissed", "resolved"]) {
    const replay = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" }, memberByBotId: memberMap,
      messages: [messages[0]!, { ...messages[2]!, meta: { ...messages[2]!.meta, askUserStatus } }],
    });
    assert.equal(replay.tasks[0]!.autoStatus, "done");
    const parallel = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" }, memberByBotId: memberMap,
      messages: [messages[0]!, messages[2]!,
        { ...messages[2]!, seq: 4, meta: { ...messages[2]!.meta, askUserStatus } },
        makeMsg({ seq: 5, createdAt: iso(50), content: "采用双视图", meta: { replyToAskSeq: 4 } })],
    });
    assert.equal(parallel.tasks[0]!.attentionReason, "waiting_user");
    assert.equal(parallel.tasks[0]!.steps.find((step) => step.seq === 3)?.state, "waiting");
  }

  // 应只产生 3 条原子需求（seq 1 / seq 7 / seq 9），seq 4 与 seq 8 自动归并，seq 2 progress 忽略
  assert.equal(projected.tasks.length, 3);
  const t1 = projected.tasks.find((t) => t.rootSeq === 1)!;
  assert.deepEqual(t1.mergedMessageSeqs, [4]);
  assert.equal(t1.autoStatus, "done");
  assert.equal(t1.artifact, "abc1234");
  assert.equal(t1.steps.length, 3);
  // UX 与 后端同源 seq 3，应落在同一并行列 col=1
  const uxStep = t1.steps.find((s) => s.botId === "bot-ux")!;
  const beStep = t1.steps.find((s) => s.botId === "bot-be")!;
  assert.equal(uxStep.col, beStep.col);
  assert.equal(uxStep.col, 1);

  const t2 = projected.tasks.find((t) => t.rootSeq === 7)!;
  assert.deepEqual(t2.mergedMessageSeqs, [8]);
  assert.equal(t2.dispatchedFrom?.sourceBotName, "单聊助手");

  // 叠加实时 liveActivity（bot-be 正在执行 seq 7）+ 120s unclaimed（seq 9 已过去 150s）
  const liveActivities: BotGroupLiveMemberActivity[] = [
    {
      groupId: "g-dev",
      botId: "bot-be",
      botName: "后端开发",
      role: "dev",
      status: "running",
      label: "正在排查 401 鉴权逻辑",
      sourceMessageSeqs: [7],
      startedAt: iso(135),
      updatedAt: iso(340),
    },
  ];
  const overlaid = overlayTaskBoardRuntimeState({
    group: { id: "g-dev", name: "研发群" },
    tasks: projected.tasks,
    liveActivities,
    memberByBotId: memberMap,
    nowMs: baseMs + 350 * 1000,
  });
  const o2 = overlaid.find((t) => t.rootSeq === 7)!;
  const dispatchedFrom = { sourceBotName: "来源", dispatchId: "d1", autoCallback: true };
  const ready = { ...t1, dispatchedFrom };
  assert.equal(canAutoCallback(t1, new Set()), false);
  assert.equal(canAutoCallback(ready, new Set()), true);
  assert.equal(canAutoCallback({ ...ready, dispatchedFrom: { ...dispatchedFrom, autoCallback: false } }, new Set()), false);
  assert.equal(canAutoCallback(ready, new Set([uxStep.seq!])), false);
  assert.equal(canAutoCallback({ ...ready, steps: [{ ...uxStep, state: "waiting" }] }, new Set()), false);
  assert.equal(canAutoCallback({ ...ready, autoStatus: "attention", attentionReason: "error_interrupted" }, new Set()), true);
  assert.equal(canAutoCallback({ ...o2, dispatchedFrom }, new Set()), false);
  assert.equal(o2.effectiveStatus, "running");
  assert.equal(o2.steps.some((s) => s.state === "running" && s.botId === "bot-be"), true);

  const o3 = overlaid.find((t) => t.rootSeq === 9)!;
  assert.equal(o3.effectiveStatus, "attention");
  assert.equal(o3.attentionReason, "unclaimed");
  assert.equal(o3.steps[0]?.state, "unclaimed");

  // 若设置了 manualOverride={status:"done"}，动态叠加与增量投影严禁覆盖
  const t3WithOverride = {
    ...projected.tasks.find((t) => t.rootSeq === 9)!,
    manualOverride: { status: "done" as const, at: iso(210) },
    effectiveStatus: "done" as const,
  };
  const overlaidOverride = overlayTaskBoardRuntimeState({
    group: { id: "g-dev", name: "研发群" },
    tasks: [t3WithOverride],
    liveActivities: [],
    memberByBotId: memberMap,
    nowMs: baseMs + 350 * 1000,
  });
  assert.equal(overlaidOverride[0]?.effectiveStatus, "done");
});

test("aroundSeq 跨归档分段精准命中与缺失返回 targetFound:false", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-board-around-"));
  try {
    // 将 maxSegmentLines 设为 5，强制产生多个归档分段
    const store = new BotGroupStore(root, { maxSegmentLines: 5 });
    await store.createGroup({
      id: "seg-group",
      name: "分段测试群",
      members: [{ botId: "b1", role: "lead", handle: "dev" }],
    });
    for (let i = 1; i <= 14; i += 1) {
      await store.appendMessage(
        "seg-group",
        { senderType: "user", senderName: "管理员", kind: "chat", content: `消息 ${i}` },
        new Date(Date.parse("2026-12-15T08:00:00.000Z") + i * 1000).toISOString(),
      );
    }

    // 命中第 1 段与第 2 段交界附近的 seq=5（跨段向上取前段，向下取后段）
    const hit5 = await store.queryMessages("seg-group", { aroundSeq: 5, limit: 7 });
    assert.equal(hit5.targetFound, true);
    assert.deepEqual(hit5.messages.map((m) => m.seq), [2, 3, 4, 5, 6, 7, 8]);
    assert.equal(hit5.hasMore, true);

    // 命中首条 seq=1
    const hit1 = await store.queryMessages("seg-group", { aroundSeq: 1, limit: 5 });
    assert.equal(hit1.targetFound, true);
    assert.equal(hit1.messages[0]?.seq, 1);
    assert.equal(hit1.hasMore, false);

    // 缺失 seq=999
    const miss = await store.queryMessages("seg-group", { aroundSeq: 999 });
    assert.equal(miss.targetFound, false);
    assert.deepEqual(miss.messages, []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("TaskBoardStore & REST 路由：冷启动回填、manualOverride/Undo、可逆 merge/unmerge 409 拦截、badge 聚合与 150ms SSE 防抖", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-board-e2e-"));
  let currentNowMs = Date.parse("2026-12-15T10:00:00.000Z");
  const nowFn = () => new Date(currentNowMs);

  const taskBotStore = new TaskBotStore(root, nowFn);
  const groupStore = new BotGroupStore(root);
  const sessions = new MinimalSessionManager();
  const service = new BotGroupService({
    store: groupStore,
    taskBotStore,
    sessions,
    now: nowFn,
  });

  try {
    await taskBotStore.createBot({ id: "pm-bot", name: "产品经理" });
    await taskBotStore.createBot({ id: "dev-bot", name: "后端开发" });
    await groupStore.createGroup({
      id: "alpha",
      name: "研发主群",
      members: [
        { botId: "pm-bot", role: "lead", handle: "pm" },
        { botId: "dev-bot", role: "dev", handle: "dev" },
      ],
    });
    await groupStore.createGroup({
      id: "beta",
      name: "测试群",
      members: [{ botId: "dev-bot", role: "lead", handle: "dev" }],
    });

    // 1. 直接写入历史消息（无 task-board.json）验证冷启动回填（近 7 天，超过 7 天排除）
    const old8d = new Date(currentNowMs - 8 * 86_400_000).toISOString();
    const yesterday = new Date(currentNowMs - 24 * 3600_000).toISOString();
    const today0 = new Date(currentNowMs - 300_000).toISOString();
    const today1 = new Date(currentNowMs - 60_000).toISOString();

    await groupStore.appendMessage(
      "alpha",
      { senderType: "user", senderName: "管理员", kind: "chat", content: "8天前的旧消息" },
      old8d,
    );
    await groupStore.appendMessage(
      "alpha",
      { senderType: "user", senderName: "管理员", kind: "chat", content: "昨天的未闭环需求" },
      yesterday,
    );
    await groupStore.appendMessage(
      "alpha",
      { senderType: "user", senderName: "管理员", kind: "chat", content: "今日需求 A：重构看板" },
      today0,
    );
    await groupStore.appendMessage(
      "alpha",
      {
        senderType: "bot",
        senderBotId: "dev-bot",
        senderName: "后端开发",
        senderRole: "dev",
        kind: "chat",
        content: "需求 A 已完成",
        meta: { sourceMessageSeqs: [3] },
      },
      today0,
    );
    await groupStore.appendMessage(
      "alpha",
      { senderType: "user", senderName: "管理员", kind: "chat", content: "今日需求 B：补充单测" },
      today1,
    );

    // 2. GET /botgroups/task-board (range=today 与 range=7d 与 range=open)
    const todayRes = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: "/botgroups/task-board",
        searchParams: new URLSearchParams("range=today"),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(todayRes?.status, 200);
    const todayBody = todayRes!.body as {
      summary: { todayTotal: number; todayDone: number; doneCount: number; runningCount: number };
      tasks: Array<{ id: string; effectiveStatus: string; steps: unknown[] }>;
      groups: Array<{ groupId: string }>;
    };
    assert.equal(todayBody.summary.todayTotal, 2);
    assert.equal(todayBody.summary.todayDone, 1);
    assert.equal(todayBody.tasks.length, 2);
    assert.equal(todayBody.groups.length, 2);

    // 确认 task-board.json 已原子持久化到群目录
    const boardJsonRaw = await fs.readFile(path.join(groupStore.groupDir("alpha"), "task-board.json"), "utf8");
    const boardJson = JSON.parse(boardJsonRaw) as { tasks: unknown[] };
    assert.equal(boardJson.tasks.length, 3); // 昨天 + 今日 A + 今日 B（8天前被冷回填过滤）

    // GET /botgroups/task-board/badge（跨全群含昨天 unclaimed）
    const badgeRes = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: "/botgroups/task-board/badge",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(badgeRes?.status, 200);
    const badgeBody = badgeRes!.body as {
      attentionCount: number;
      runningCount: number;
      todayDone: number;
      todayTotal: number;
    };
    assert.equal(badgeBody.attentionCount, 1); // 昨天那条 >120s unclaimed
    assert.equal(badgeBody.runningCount, 1); // 今日 B 仅 60s
    assert.equal(badgeBody.todayDone, 1);
    assert.equal(badgeBody.todayTotal, 2);

    // 3. 人工校准 PATCH + previousOverrides Undo + 400 错误码
    const taskBId = "bt_alpha_5";
    const invalidActionRes = await handleBotGroupRoute(
      {
        method: "PATCH",
        pathname: `/botgroups/alpha/task-board/tasks/${taskBId}`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ action: "bad_action" }),
      },
      service,
    );
    assert.equal(invalidActionRes?.status, 400);
    assert.equal((invalidActionRes!.body as { error: string }).error, "botgroup_task_board_invalid_action");

    const markDoneRes = await handleBotGroupRoute(
      {
        method: "PATCH",
        pathname: `/botgroups/alpha/task-board/tasks/${taskBId}`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ action: "mark_done" }),
      },
      service,
    );
    assert.equal(markDoneRes?.status, 200);
    const markDoneBody = markDoneRes!.body as {
      task: { effectiveStatus: string; manualOverride?: { status: string } };
      affectedTaskIds: string[];
      previousOverrides: Record<string, unknown>;
    };
    assert.equal(markDoneBody.task.effectiveStatus, "done");
    assert.equal(markDoneBody.task.manualOverride?.status, "done");
    assert.deepEqual(markDoneBody.previousOverrides, { [taskBId]: null });

    // 时间推进 > 120s 再查，manualOverride 绝不被 unclaimed 覆盖
    currentNowMs += 200_000;
    const afterWaitBoard = await service.getTaskBoard({ groupId: "alpha", range: "today" });
    assert.equal(afterWaitBoard.tasks.find((t) => t.id === taskBId)?.effectiveStatus, "done");

    // 撤销 reopen 恢复自动判定（此时 >120s 变成 unclaimed attention）
    const reopenRes = await handleBotGroupRoute(
      {
        method: "PATCH",
        pathname: `/botgroups/alpha/task-board/tasks/${taskBId}`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ action: "reopen" }),
      },
      service,
    );
    assert.equal(reopenRes?.status, 200);
    assert.equal((reopenRes!.body as { task: { effectiveStatus: string } }).task.effectiveStatus, "attention");

    // 4. 非破坏可逆合并分支 & 409 冲突拦截
    const taskAId = "bt_alpha_3";
    const taskYId = "bt_alpha_2";
    await groupStore.appendMessage(
      "beta",
      { senderType: "user", senderName: "管理员", kind: "chat", content: "测试群需求" },
      today1,
    );
    await service.getTaskBoard({ groupId: "beta", range: "today" });

    // 跨群合并 -> 409
    const crossMerge = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: "/botgroups/alpha/task-board/merges",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ primaryTaskId: taskAId, secondaryTaskId: "bt_beta_1" }),
      },
      service,
    );
    assert.equal(crossMerge?.status, 409);
    assert.equal((crossMerge!.body as { error: string }).error, "botgroup_task_merge_conflict");

    // 自合并 -> 400
    const selfMerge = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: "/botgroups/alpha/task-board/merges",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ primaryTaskId: taskAId, secondaryTaskId: taskAId }),
      },
      service,
    );
    assert.equal(selfMerge?.status, 400);
    assert.equal((selfMerge!.body as { error: string }).error, "botgroup_task_merge_invalid");

    // 合法合并 alpha 需求 A <- 需求 B
    const mergeOk = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: "/botgroups/alpha/task-board/merges",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ primaryTaskId: taskAId, secondaryTaskId: taskBId, label: "协同交付" }),
      },
      service,
    );
    assert.equal(mergeOk?.status, 201);
    const mergeGroup = (mergeOk!.body as { mergeGroup: { id: string; secondaryTaskIds: string[] } }).mergeGroup;
    assert.deepEqual(mergeGroup.secondaryTaskIds, [taskBId]);

    // 原原子需求步骤完全未受破坏，且已关联 mergeGroupId
    const mergedBoard = await service.getTaskBoard({ groupId: "alpha", range: "today" });
    assert.equal(mergedBoard.tasks.find((t) => t.id === taskAId)?.steps.length, 1);
    assert.equal(mergedBoard.tasks.find((t) => t.id === taskAId)?.mergeGroupId, mergeGroup.id);

    // 嵌套合并：把已在合并组中的 secondary 当成新 primary -> 409
    const nestedMerge = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: "/botgroups/alpha/task-board/merges",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ primaryTaskId: taskBId, secondaryTaskId: taskYId }),
      },
      service,
    );
    assert.equal(nestedMerge?.status, 409);
    assert.equal((nestedMerge!.body as { error: string }).error, "botgroup_task_merge_conflict");

    // 拆回整组 DELETE /merges/:mergeId
    const unmergeRes = await handleBotGroupRoute(
      {
        method: "DELETE",
        pathname: `/botgroups/alpha/task-board/merges/${mergeGroup.id}`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(unmergeRes?.status, 200);
    const unmergedIds = (unmergeRes!.body as { unmergedTaskIds: string[] }).unmergedTaskIds;
    assert.deepEqual(unmergedIds.sort(), [taskAId, taskBId].sort());

    // 5. appendAndBroadcastMessage 150ms 防抖推送 SSE task_board_changed
    const receivedEvents: BotGroupStreamEvent[] = [];
    const unsub = service.subscribe("alpha", (ev) => receivedEvents.push(ev));
    await service.appendAndBroadcastMessage("alpha", {
      senderType: "user",
      senderName: "管理员",
      kind: "chat",
      content: "触发防抖增量同步的新需求",
    });
    await waitForTestState(() => receivedEvents.some(e => e.type === "task_board_changed"));
    unsub();
    assert.equal(receivedEvents.some((e) => e.type === "task_board_changed"), true);

    // 6. GET /botgroups/alpha/timeline?aroundSeq=3
    const timelineRes = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: "/botgroups/alpha/timeline",
        searchParams: new URLSearchParams("aroundSeq=3&limit=3"),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(timelineRes?.status, 200);
    const tlBody = timelineRes!.body as { targetFound?: boolean; messages: BotGroupMessage[] };
    assert.equal(tlBody.targetFound, true);
    assert.equal(tlBody.messages.some((m) => m.seq === 3), true);
  } finally {
    await service.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("BotGroupTaskBoardStore: 300 条热索引容量上限淘汰最旧已完成项", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-board-limit-"));
  const nowMs = Date.parse("2026-12-15T12:00:00.000Z");
  const taskBotStore = new TaskBotStore(root, () => new Date(nowMs));
  const groupStore = new BotGroupStore(root);
  const boardStore = new BotGroupTaskBoardStore({
    groupStore,
    taskBotStore,
    getLiveActivities: () => [],
    now: () => new Date(nowMs),
  });

  try {
    await taskBotStore.createBot({ id: "dev-1", name: "研发" });
    await groupStore.createGroup({
      id: "cap-group",
      name: "容量群",
      members: [{ botId: "dev-1", role: "lead", handle: "dev" }],
    });

    // 写入 310 条独立任务并完成前 305 条
    for (let i = 1; i <= 310; i += 1) {
      const tIso = new Date(nowMs - (320 - i) * 60_000).toISOString();
      const userMsg = await groupStore.appendMessage(
        "cap-group",
        { senderType: "user", senderName: "管理员", kind: "chat", content: `批量任务 #${i}` },
        tIso,
      );
      if (i <= 305) {
        await groupStore.appendMessage(
          "cap-group",
          {
            senderType: "bot",
            senderBotId: "dev-1",
            senderName: "研发",
            senderRole: "dev",
            kind: "chat",
            content: `完成 #${i}`,
            meta: { sourceMessageSeqs: [userMsg.seq] },
          },
          tIso,
        );
      }
      // 第 300 条后触发一次同步，验证跨批增量也能稳定淘汰至 300 条
      if (i === 200) {
        await boardStore.syncGroupNow("cap-group", false);
      }
    }

    const finalBoard = await boardStore.syncGroupNow("cap-group", false);
    assert.ok(finalBoard);
    assert.equal(finalBoard.tasks.length, 300);
    // 后 5 条未闭环（running/attention）必须保留
    for (let i = 306; i <= 310; i += 1) {
      assert.equal(
        finalBoard.tasks.some((t) => t.fullTitle.includes(`#${i}`)),
        true,
        `活跃任务 #${i} 不应被淘汰`,
      );
    }
  } finally {
    boardStore.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("projector 回归：5+层多轮接力/fan-in不塌缩、孤儿waiting自动闭环、v1旧索引无损重投影", async () => {
  const memberMap = new Map<string, BoardMemberProfile>([
    ["bot-pm", { botId: "bot-pm", name: "产品经理", role: "lead", handle: "pm" }],
    ["bot-ux", { botId: "bot-ux", name: "UX 专家", role: "specialist", handle: "ux" }],
    ["bot-ui", { botId: "bot-ui", name: "UI 专家", role: "specialist", handle: "ui" }],
    ["bot-be", { botId: "bot-be", name: "后端开发", role: "dev", handle: "backend" }],
    ["bot-qa", { botId: "bot-qa", name: "测试", role: "reviewer", handle: "qa" }],
  ]);

  const baseMs = Date.parse("2026-12-15T14:00:00.000Z");
  const iso = (s: number) => new Date(baseMs + s * 1000).toISOString();

  // 场景 A：首轮 1 呼多 col=0 并行 -> 同成员续发推进 col=1 -> 派发并行 col=2 -> 拍板后 sourceSeq 仅指向合并消息推进 col=3 -> 空 sourceSeq fan-in 推进 col=4
  const deepMessages: BotGroupMessage[] = [
    makeMsg({ seq: 1, content: "@pm @ux 启动多轮需求", mentions: ["pm", "ux"], createdAt: iso(0) }),
    makeMsg({
      seq: 2,
      senderType: "bot",
      senderBotId: "bot-pm",
      senderName: "产品经理",
      senderRole: "lead",
      content: "PM 首轮拆解",
      meta: { sourceMessageSeqs: [1] },
      createdAt: iso(10),
    }),
    makeMsg({
      seq: 3,
      senderType: "bot",
      senderBotId: "bot-ux",
      senderName: "UX 专家",
      senderRole: "specialist",
      content: "UX 首轮并行评估",
      meta: { sourceMessageSeqs: [1] },
      createdAt: iso(12),
    }),
    // 同成员 PM 再次发言，sourceMessageSeqs 仍为 [1] -> 不可退回 col=0，必须推进到 col=1
    makeMsg({
      seq: 4,
      senderType: "bot",
      senderBotId: "bot-pm",
      senderName: "产品经理",
      senderRole: "lead",
      content: "收敛后交棒 UX 与 UI 并行出稿",
      meta: { sourceMessageSeqs: [1] },
      createdAt: iso(20),
    }),
    // 命中 stepMap(4) -> col=2 并行（视觉稿先完成，UX 随后抛出待拍板 askUser）
    makeMsg({
      seq: 5,
      senderType: "bot",
      senderBotId: "bot-ui",
      senderName: "UI 专家",
      senderRole: "specialist",
      content: "视觉稿完成",
      meta: { sourceMessageSeqs: [4] },
      createdAt: iso(30),
    }),
    makeMsg({
      seq: 6,
      senderType: "bot",
      senderBotId: "bot-ux",
      senderName: "UX 专家",
      senderRole: "specialist",
      content: "交互方案出炉，请确认细节",
      meta: { sourceMessageSeqs: [4], askUser: true, askUserQuestion: "是否按极简小窗推进？" },
      createdAt: iso(32),
    }),
    makeMsg({ seq: 7, content: "选择方案 1：极简小窗", createdAt: iso(40) }),
    // 拍板后后端从 merged seq 7 出发（未命中 stepMap）-> 必须接在叶子 [5,6] 之后 col=3
    makeMsg({
      seq: 8,
      senderType: "bot",
      senderBotId: "bot-be",
      senderName: "后端开发",
      senderRole: "dev",
      content: "接口开发完成",
      meta: { sourceMessageSeqs: [7] },
      createdAt: iso(50),
    }),
    // Fan-in 汇总不带 sourceMessageSeqs -> 必须接在叶子 [8] 之后 col=4
    makeMsg({
      seq: 9,
      senderType: "bot",
      senderBotId: "bot-pm",
      senderName: "产品经理",
      senderRole: "lead",
      content: "全链收口完成",
      meta: { synthesis: true },
      createdAt: iso(60),
    }),
  ];

  const deepProjected = projectGroupTaskBoardIncremental({
    group: { id: "g-dev", name: "研发群" },
    messages: deepMessages,
    memberByBotId: memberMap,
  });
  assert.equal(deepProjected.tasks.length, 1);
  const deepTask = deepProjected.tasks[0]!;
  assert.equal(deepTask.autoStatus, "done");
  assert.equal(deepTask.steps.find((s) => s.seq === 2)?.col, 0);
  assert.equal(deepTask.steps.find((s) => s.seq === 3)?.col, 0);
  assert.equal(deepTask.steps.find((s) => s.seq === 4)?.col, 1);
  assert.equal(deepTask.steps.find((s) => s.seq === 5)?.col, 2);
  assert.equal(deepTask.steps.find((s) => s.seq === 6)?.col, 2);
  assert.equal(deepTask.steps.find((s) => s.seq === 8)?.col, 3);
  assert.equal(deepTask.steps.find((s) => s.seq === 9)?.col, 4);
  assert.equal(deepTask.steps.some((s) => s.state === "waiting"), false);
  assert.equal(
    deepTask.edges.some((e) => e.from === "g-dev:1:9:bot-pm" && e.to === "terminal" && e.tone === "done"),
    true,
  );

  // 实时 liveActivity 叠加（sourceSeqs 指向合并消息 7）-> 必须推进到 col=5 且连在叶子 9 之后
  const overlaidLive = overlayTaskBoardRuntimeState({
    group: { id: "g-dev", name: "研发群" },
    tasks: deepProjected.tasks,
    liveActivities: [
      {
        groupId: "g-dev",
        botId: "bot-qa",
        botName: "测试",
        role: "reviewer",
        status: "running",
        label: "正在回归验收",
        sourceMessageSeqs: [7],
        updatedAt: iso(70),
      },
    ],
    memberByBotId: memberMap,
    nowMs: baseMs + 75_000,
  });
  const liveStep = overlaidLive[0]!.steps.find((s) => s.botId === "bot-qa");
  assert.equal(liveStep?.col, 5);
  assert.equal(
    overlaidLive[0]!.edges.some((e) => e.from === "g-dev:1:9:bot-pm" && e.to === liveStep?.id),
    true,
  );

  // 场景 B：无用户中间回复时，早先 bot askUser 产生孤儿 waiting 节点，后续非 waiting bot 正式发言必须把旧 waiting 置为 done
  const orphanWaitingMsgs: BotGroupMessage[] = [
    makeMsg({ seq: 101, content: "@pm 检查发布状态", mentions: ["pm"], createdAt: iso(100) }),
    makeMsg({
      seq: 102,
      senderType: "bot",
      senderBotId: "bot-pm",
      senderName: "产品经理",
      senderRole: "lead",
      content: "是否继续发布？",
      meta: { sourceMessageSeqs: [101], askUser: true, askUserQuestion: "是否继续？" },
      createdAt: iso(105),
    }),
    makeMsg({
      seq: 103,
      senderType: "bot",
      senderBotId: "bot-be",
      senderName: "后端开发",
      senderRole: "dev",
      content: "已完成核对并收口",
      meta: { sourceMessageSeqs: [101] },
      createdAt: iso(110),
    }),
  ];
  const orphanProjected = projectGroupTaskBoardIncremental({
    group: { id: "g-dev", name: "研发群" },
    messages: orphanWaitingMsgs,
    memberByBotId: memberMap,
  });
  assert.equal(orphanProjected.tasks.length, 1);
  assert.equal(orphanProjected.tasks[0]?.autoStatus, "done");
  assert.equal(orphanProjected.tasks[0]?.attentionReason, undefined);
  assert.equal(orphanProjected.tasks[0]?.steps.every((s) => s.state === "done"), true);

  // 场景 C：磁盘已有旧版 task-board.json（无 projectorVersion=2）时自动无损重投影并保留 manualOverride 与 mergeGroups
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-board-v2-"));
  const taskBotStore = new TaskBotStore(root, () => new Date(baseMs + 200_000));
  const groupStore = new BotGroupStore(root);
  const boardStore = new BotGroupTaskBoardStore({
    groupStore,
    taskBotStore,
    getLiveActivities: () => [],
    now: () => new Date(baseMs + 200_000),
  });
  try {
    await taskBotStore.createBot({ id: "bot-pm", name: "产品经理" });
    await taskBotStore.createBot({ id: "bot-be", name: "后端开发" });
    await groupStore.createGroup({
      id: "mig-group",
      name: "迁移群",
      members: [
        { botId: "bot-pm", role: "lead", handle: "pm" },
        { botId: "bot-be", role: "dev", handle: "backend" },
      ],
    });
    const u1 = await groupStore.appendMessage("mig-group", { senderType: "user", senderName: "管理员", kind: "chat", content: "需求 1" }, iso(0));
    await groupStore.appendMessage(
      "mig-group",
      { senderType: "bot", senderBotId: "bot-pm", senderName: "产品经理", senderRole: "lead", kind: "chat", content: "先确认", meta: { sourceMessageSeqs: [u1.seq], askUser: true } },
      iso(5),
    );
    await groupStore.appendMessage(
      "mig-group",
      { senderType: "bot", senderBotId: "bot-be", senderName: "后端开发", senderRole: "dev", kind: "chat", content: "已完成", meta: { sourceMessageSeqs: [u1.seq] } },
      iso(10),
    );
    const u2 = await groupStore.appendMessage("mig-group", { senderType: "user", senderName: "管理员", kind: "chat", content: "需求 2" }, iso(20));

    // 手工写入老旧 v1 错误索引（无 projectorVersion，且 bt_mig-group_1 误卡在 waiting_user，bt_mig-group_4 带 manualOverride）
    await fs.writeFile(
      path.join(groupStore.groupDir("mig-group"), "task-board.json"),
      JSON.stringify({
        version: 1,
        groupId: "mig-group",
        lastProjectedSeq: u2.seq,
        tasks: [
          {
            id: "bt_mig-group_1",
            groupId: "mig-group",
            groupName: "迁移群",
            rootSeq: u1.seq,
            latestSeq: 3,
            mergedMessageSeqs: [],
            title: "需求 1",
            fullTitle: "需求 1",
            autoStatus: "attention",
            attentionReason: "waiting_user",
            effectiveStatus: "attention",
            callbackState: { status: "delivered", deliveredKeys: ["d:3"] },
            mergeGroupId: "mg_keep",
            steps: [],
            edges: [],
            createdAt: iso(0),
            updatedAt: iso(10),
          },
          {
            id: "bt_mig-group_4",
            groupId: "mig-group",
            groupName: "迁移群",
            rootSeq: u2.seq,
            latestSeq: u2.seq,
            mergedMessageSeqs: [],
            title: "需求 2",
            fullTitle: "需求 2",
            autoStatus: "running",
            manualOverride: { status: "ignored", at: iso(25) },
            effectiveStatus: "ignored",
            mergeGroupId: "mg_keep",
            steps: [],
            edges: [],
            createdAt: iso(20),
            updatedAt: iso(20),
          },
        ],
        mergeGroups: [
          {
            id: "mg_keep",
            groupId: "mig-group",
            primaryTaskId: "bt_mig-group_1",
            secondaryTaskIds: ["bt_mig-group_4"],
            label: "合并推进",
            mergedAt: iso(25),
            createdAt: iso(25),
          },
        ],
        updatedAt: iso(25),
      }),
      "utf8",
    );

    const migrated = await boardStore.syncGroupNow("mig-group", false);
    assert.equal(migrated?.projectorVersion, 4);
    const t1 = migrated?.tasks.find((t) => t.id === "bt_mig-group_1");
    const t2 = migrated?.tasks.find((t) => t.id === "bt_mig-group_4");
    assert.equal(t1?.effectiveStatus, "done");
    assert.deepEqual(t1?.callbackState?.deliveredKeys, ["d:3"]);
    assert.equal(t1?.mergeGroupId, "mg_keep");
    assert.equal(t2?.effectiveStatus, "ignored");
    assert.equal(t2?.manualOverride?.status, "ignored");
    assert.equal(migrated?.mergeGroups.length, 1);
    assert.equal(t1?.steps.length, 2);
    assert.equal(t1?.steps[0]?.at, iso(5));
    assert.equal(t1?.steps[1]?.at, iso(10));
    assert.equal(t1?.updatedAt, iso(10));
    assert.equal(t1?.completedAt, iso(10));
  } finally {
    boardStore.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("projector & store: 按最后一步执行时间排序、多波次完成对齐 completedAt、live 实时态置顶与 v3 重建回填", async () => {
  const baseMs = Date.UTC(2026, 11, 15, 10, 0, 0);
  const iso = (sec: number) => new Date(baseMs + sec * 1000).toISOString();
  const memberMap = new Map<string, BoardMemberProfile>([
    ["bot-pm", { botId: "bot-pm", handle: "pm", name: "产品经理", role: "lead", roleLabel: "Lead" }],
    ["bot-be", { botId: "bot-be", handle: "backend", name: "后端开发", role: "dev", roleLabel: "Dev" }],
    ["bot-qa", { botId: "bot-qa", handle: "qa", name: "测试", role: "qa", roleLabel: "QA" }],
  ]);

  let seq = 0;
  const makeMsg = (partial: Partial<BotGroupMessage> & { content: string }): BotGroupMessage => {
    seq += 1;
    return {
      seq: partial.seq ?? seq,
      groupId: "g-sort",
      senderType: partial.senderType ?? "user",
      senderBotId: partial.senderBotId,
      senderName: partial.senderName ?? "管理员",
      senderRole: partial.senderRole,
      kind: partial.kind ?? "chat",
      content: partial.content,
      mentions: partial.mentions ?? [],
      meta: partial.meta,
      createdAt: partial.createdAt ?? iso(seq * 10),
    };
  };

  // 1) 多波次任务：第一波在 t=20s 完成，t=90s 用户重新拍板推进，t=120s 第二波完成，completedAt 必须更新为 t=120s
  const multiWaveMsgs: BotGroupMessage[] = [
    makeMsg({ seq: 1, content: "@backend 任务A：旧需求但有新推进", mentions: ["backend"], createdAt: iso(10) }),
    makeMsg({
      seq: 2,
      senderType: "bot",
      senderBotId: "bot-be",
      senderName: "后端开发",
      senderRole: "dev",
      content: "第一波已完成",
      meta: { sourceMessageSeqs: [1] },
      createdAt: iso(20),
    }),
    // 任务B 创建晚于任务A（t=40s），在 t=60s 完成
    makeMsg({ seq: 3, content: "@pm 任务B：中间完成任务", mentions: ["pm"], createdAt: iso(40) }),
    makeMsg({
      seq: 4,
      senderType: "bot",
      senderBotId: "bot-pm",
      senderName: "产品经理",
      senderRole: "lead",
      content: "任务B收口",
      meta: { sourceMessageSeqs: [3] },
      createdAt: iso(60),
    }),
    // 第一波完成后，管理员通过阶段门控/直接引用任务A继续追问，t=120s 由 QA 收口完成
    makeMsg({
      seq: 5,
      senderType: "bot",
      senderBotId: "bot-qa",
      senderName: "测试",
      senderRole: "qa",
      content: "第二波回归验证通过并收口",
      meta: { sourceMessageSeqs: [2] },
      createdAt: iso(120),
    }),
  ];
  const projected = projectGroupTaskBoardIncremental({
    group: { id: "g-sort", name: "排序测试群" },
    messages: multiWaveMsgs,
    memberByBotId: memberMap,
  });
  const taskA = projected.tasks.find((t) => t.rootSeq === 1)!;
  const taskB = projected.tasks.find((t) => t.rootSeq === 3)!;
  assert.equal(taskA.steps[0]?.at, iso(20));
  assert.equal(taskA.steps[1]?.at, iso(120));
  assert.equal(taskA.updatedAt, iso(120));
  assert.equal(taskA.completedAt, iso(120));
  assert.equal(taskB.updatedAt, iso(60));
  assert.equal(taskB.completedAt, iso(60));

  // 2) overlayTaskBoardRuntimeState 叠加 liveList：老任务正在跑 live 步骤时，updatedAt 必须单调推高到 max(existingUpdatedAt, latestLiveMs, nowMs)
  const overlaid = overlayTaskBoardRuntimeState({
    group: { id: "g-sort", name: "排序测试群" },
    tasks: [taskA, taskB],
    liveActivities: [
      {
        groupId: "g-sort",
        botId: "bot-be",
        botName: "后端开发",
        role: "dev",
        status: "running",
        sourceMessageSeqs: [3],
        startedAt: iso(150),
        updatedAt: iso(150),
        label: "正在执行热修",
      },
      {
        groupId: "g-sort",
        botId: "bot-qa",
        botName: "测试",
        role: "qa",
        status: "queued",
        sourceMessageSeqs: [1],
        updatedAt: iso(200),
        label: "排队复检",
      },
    ],
    memberByBotId: memberMap,
    nowMs: baseMs + 200_000,
  });
  const liveB = overlaid.find((t) => t.rootSeq === 3)!;
  const liveA = overlaid.find((t) => t.rootSeq === 1)!;
  assert.equal(liveB.steps.at(-1)?.at, iso(150));
  assert.equal(liveB.updatedAt, iso(200));
  // 未提供 startedAt 的 queued live 步默认使用 nowIso
  assert.equal(liveA.steps.at(-1)?.at, iso(200));
  assert.equal(liveA.updatedAt, iso(200));

  // 3) Store 级排序验证与 v2 -> v3 自动回填
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-board-sort-"));
  let currentNowMs = baseMs + 300_000;
  const liveList: BotGroupLiveMemberActivity[] = [];
  const taskBotStore = new TaskBotStore(root, () => new Date(currentNowMs));
  const groupStore = new BotGroupStore(root);
  const boardStore = new BotGroupTaskBoardStore({
    groupStore,
    taskBotStore,
    getLiveActivities: () => liveList,
    now: () => new Date(currentNowMs),
  });
  try {
    await taskBotStore.createBot({ id: "bot-pm", name: "产品经理" });
    await taskBotStore.createBot({ id: "bot-be", name: "后端开发" });
    await groupStore.createGroup({
      id: "sort-group",
      name: "排序群",
      members: [
        { botId: "bot-pm", role: "lead", handle: "pm" },
        { botId: "bot-be", role: "dev", handle: "backend" },
      ],
    });

    // 任务1（早建晚收口）：t=10s 建，t=200s 才出第2步收口
    const m1 = await groupStore.appendMessage("sort-group", { senderType: "user", senderName: "管理员", kind: "chat", content: "老发起后完成" }, iso(10));
    const m2 = await groupStore.appendMessage(
      "sort-group",
      { senderType: "bot", senderBotId: "bot-pm", senderName: "产品经理", senderRole: "lead", kind: "chat", content: "需求评审", meta: { sourceMessageSeqs: [m1.seq] } },
      iso(20),
    );
    // 任务2（晚建早收口）：t=50s 建，t=80s 完成
    const m3 = await groupStore.appendMessage("sort-group", { senderType: "user", senderName: "管理员", kind: "chat", content: "新发起先完成" }, iso(50));
    await groupStore.appendMessage(
      "sort-group",
      { senderType: "bot", senderBotId: "bot-be", senderName: "后端开发", senderRole: "dev", kind: "chat", content: "快速做完", meta: { sourceMessageSeqs: [m3.seq] } },
      iso(80),
    );
    // 任务1 第二波在 t=200s 才完成
    await groupStore.appendMessage(
      "sort-group",
      { senderType: "bot", senderBotId: "bot-be", senderName: "后端开发", senderRole: "dev", kind: "chat", content: "最终收口完成", meta: { sourceMessageSeqs: [m2.seq] } },
      iso(200),
    );

    // 写入旧版 v2（缺少 steps[].at 且 completedAt 停留在第一波）验证升级 v3 自动回填
    const preSync = await boardStore.syncGroupNow("sort-group", true);
    assert.equal(preSync?.projectorVersion, 4);
    await fs.writeFile(
      path.join(groupStore.groupDir("sort-group"), "task-board.json"),
      JSON.stringify({
        ...preSync,
        projectorVersion: 2,
        tasks: preSync!.tasks.map((t) => ({
          ...t,
          completedAt: t.rootSeq === m1.seq ? iso(20) : t.completedAt,
          steps: t.steps.map(({ at: _omit, ...rest }) => rest),
        })),
      }),
      "utf8",
    );

    const resDoneSort = await boardStore.getTaskBoard({ range: "7d" });
    const doneTasks = resDoneSort.tasks.filter((t) => t.effectiveStatus === "done");
    assert.equal(doneTasks.length, 2);
    // 任务1 最后一步在 t=200s，必须排在 t=80s 的任务2 前面，且 completedAt 已修正为 t=200s
    assert.equal(doneTasks[0]?.rootSeq, m1.seq);
    assert.equal(doneTasks[0]?.completedAt, iso(200));
    assert.equal(doneTasks[0]?.steps.at(-1)?.at, iso(200));
    assert.equal(doneTasks[1]?.rootSeq, m3.seq);

    // 新建两个 running 任务，其中较早的任务刚有 live 活动正在执行，应排在 running 列最前
    const rOld = await groupStore.appendMessage("sort-group", { senderType: "user", senderName: "管理员", kind: "chat", content: "正在跑的老任务" }, iso(210));
    await groupStore.appendMessage("sort-group", { senderType: "user", senderName: "管理员", kind: "chat", content: "刚建但未启动的新任务" }, iso(250));
    currentNowMs = baseMs + 400_000;
    liveList.push({
      groupId: "sort-group",
      botId: "bot-be",
      botName: "后端开发",
      role: "dev",
      status: "running",
      sourceMessageSeqs: [rOld.seq],
      startedAt: iso(380),
      updatedAt: iso(400),
      label: "执行中",
    });

    const resRunningSort = await boardStore.getTaskBoard({ range: "7d" });
    const runningTasks = resRunningSort.tasks.filter((t) => t.effectiveStatus === "running");
    assert.equal(runningTasks[0]?.rootSeq, rOld.seq);
    assert.equal(runningTasks[0]?.updatedAt, iso(400));
    assert.equal(runningTasks[0]?.steps.at(-1)?.at, iso(380));
  } finally {
    boardStore.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("连续引导按成员、定向根和完成窗口归并，强打断与转发隔离", () => {
  const iso = (minutes: number) => new Date(Date.UTC(2026, 11, 16, 0, minutes)).toISOString();
  const project = (messages: BotGroupMessage[]) => projectGroupTaskBoardIncremental({
    group: { id: "g-dev", name: "研发群" }, memberByBotId: new Map(), messages,
  }).tasks;
  const first = makeMsg({ seq: 1, createdAt: iso(0), content: "修入口", meta: { claims: [{ botId: "dev" }] } });
  const second = makeMsg({ seq: 2, createdAt: iso(1), content: "查日志", meta: { claims: [{ botId: "ops" }] } });
  const reply = makeMsg({ seq: 2, createdAt: iso(1), senderType: "bot", senderBotId: "dev", content: "已修复",
    meta: { sourceMessageSeqs: [1] } });
  const follow = (content: string, meta = {}, minutes = 2) => makeMsg({ seq: 3, createdAt: iso(minutes), content, meta });
  for (const meta of [{ steeredBotIds: ["dev"] }, { steerFallbackBotIds: ["dev"] },
    { steerFallbackBotIds: ["dev"], busyDeferredBotIds: ["dev", "ops"] },
    { continueTaskRootSeq: 1, steeredBotIds: ["ops"] }]) {
    const tasks = project([first, second, follow("请按刚才的说法调整入口", meta)]);
    assert.deepEqual(tasks.find(t => t.rootSeq === 1)?.mergedMessageSeqs, [3]);
  }
  for (const content of ["@dev", "继续推进", "核对一下", "安排上线", "补个测试"]) {
    const tasks = project([first, reply, follow(content, {}, 16)]);
    assert.equal(tasks.length, 1, content);
    assert.equal(tasks[0].autoStatus, "running");
    assert.equal(tasks[0].completedAt, undefined);
  }
  const continued = follow("刚才的入口为什么要这样改？", { continueTaskRootSeq: 1 }, 61);
  const reopened = project([first, reply, continued, { ...reply, seq: 4, createdAt: iso(62), meta: { sourceMessageSeqs: [3] } }]);
  assert.equal(reopened.length, 1);
  assert.deepEqual(reopened[0].steps.map(s => s.col), [0, 1]);
  for (const msg of [
    follow("继续推进", {}, 17), follow("追问", { continueTaskRootSeq: 1 }, 62),
    follow("@dev，新增登录页"), follow("请修复独立故障"), follow("继续", { continueTaskRootSeq: 2 }),
    follow("继续", { forcedInterrupt: true, replyToAskSeq: 2 }), follow("继续", { dispatchedFrom: {}, continueTaskRootSeq: 1 }),
    { ...follow("@dev"), attachments: [{}] as BotGroupMessage["attachments"] },
  ]) assert.equal(project([first, reply, msg]).length, 2, msg.content);
  const waiting = { ...reply, meta: { sourceMessageSeqs: [1], askUser: true } };
  assert.equal(project([first, waiting, follow("@dev")])[0].attentionReason, "waiting_user");
  for (const deliveryDecisionSource of ["override", "fallback", "llm"]) {
    const queue = { busyDeferredBotIds: ["dev"], deliveryDecisionSource, deliveryIntents: { dev: "queue" } };
    for (const content of ["设计一张海报", "@dev 核对一下库存系统的独立故障"]) {
      assert.equal(project([first, follow(content, queue)]).length, 2, deliveryDecisionSource);
      assert.equal(project([first, follow(content, { ...queue, steeredBotIds: [], steerFallbackBotIds: [] })]).length, 2);
    }
    for (const content of ["继续推进", "@dev", "选择方案 1"]) {
      assert.equal(project([first, follow(content, queue)]).length, 1);
    }
    assert.equal(project([first, follow("请解释修改原因", { ...queue, continueTaskRootSeq: 1 })]).length, 1);
    assert.equal(project([first, waiting, follow("按原计划处理", { ...queue, replyToAskSeq: 2 })]).length, 1);
  }
  assert.equal(project([first, follow("继续推进", {}, 31)]).length, 2);
  assert.equal(project([first, follow("新需求：做登录页", { busyDeferredBotIds: ["dev"] })]).length, 2);
});

test("冷启动路由只读快照，遵守时窗并将关联序号写入真实群消息", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "board-route-"));
  const now = () => new Date("2026-12-16T09:00:00Z");
  const taskBotStore = new TaskBotStore(root, now);
  const groupStore = new BotGroupStore(root);
  const board = new BotGroupTaskBoardStore({ groupStore, taskBotStore, now, getLiveActivities: () => [] });
  const groupId = "route-group";
  let request = "";
  const service = new BotGroupService({
    taskBotStore, store: groupStore, sessions: new MinimalSessionManager(), now,
    providers: { list: () => [], get: id => ({ id, type: "openai-compatible", enabled: true,
      baseUrl: "http://127.0.0.1:9999/v1", apiKey: "sk-test" } as never) },
    fetchImpl: async (_, init) => {
      request = String(init?.body);
      const content = JSON.stringify({ claims: [{ botId: "dev", note: "我会核对" }], continueTaskRootSeq: 5 });
      return Response.json({ choices: [{ message: { content } }] });
    },
  });
  t.after(async () => {
    await service.waitForIdle();
    service.dispose();
    board.dispose();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await taskBotStore.createBot({ id: "dev", name: "研发", workspacePath: root });
  await taskBotStore.createBot({ id: "qa", name: "测试", workspacePath: root });
  await groupStore.createGroup({ id: groupId, name: "关联群", members: [{ botId: "dev", handle: "dev", role: "lead" }, { botId: "qa", handle: "qa", role: "reviewer" }],
    orchestration: { autoRouteProviderConfigId: "fast", autoRouteModel: "mini", autonomousEnabled: false } });
  for (const age of [31, 30, 16, 15]) {
    const at = new Date(now().getTime() - age * 60000).toISOString();
    const user = await groupStore.appendMessage(groupId, {
      senderType: "user", senderName: "管理员", kind: "chat", content: "检查入口" + age,
    }, at);
    if (age <= 16) await groupStore.appendMessage(groupId, {
      senderType: "bot", senderBotId: "dev", senderName: "研发", kind: "chat", content: "完成",
      meta: { sourceMessageSeqs: [user.seq] },
    }, at);
  }
  assert.deepEqual(await board.recentRoutingTasks(groupId), []);
  await board.syncGroupNow(groupId);
  assert.deepEqual((await board.recentRoutingTasks(groupId)).map(t => t.rootSeq), [5, 2]);
  board.evictGroupCache(groupId);
  const result = await service.sendGroupMessage(groupId, { content: "上次的入口修复还需要核对一遍" });
  assert.match(request, /近期任务 recentTasks/);
  assert.equal(result.userMessage.meta?.continueTaskRootSeq, 5);
  await service.waitForIdle();
  const after = await board.syncGroupNow(groupId);
  assert.equal(after?.tasks.length, 4);
  assert.deepEqual(after?.tasks.find(t => t.rootSeq === 5)?.mergedMessageSeqs, [result.userMessage.seq]);
});

test("看板错误节点摘要保留可读中文原因与下划线错误码，不再输出 synthesisfailed", () => {
  assert.equal(
    formatBoardFailureSummary("synthesis_failed", "任务台账容量已满（单任务派单意图最多 96 条），请新起一条消息继续"),
    "汇总中断：任务台账容量已满（单任务派单意图最多 96 条），请新起一条消息继续",
  );
  assert.equal(
    formatBoardFailureSummary("synthesis_failed", undefined, "2 位专家已完成任务，汇总暂未完成，执行结果已保留。"),
    "汇总暂未完成，可点击重试汇总",
  );
  assert.equal(
    formatBoardFailureSummary("botgroup_ledger_full", undefined),
    "任务台账容量已满，请新起一条消息继续",
  );
  assert.equal(
    formatBoardFailureSummary("custom_upstream_timeout", undefined),
    "custom_upstream_timeout",
  );

  const projected = projectGroupTaskBoardIncremental({
    group: { id: "grp-demo", name: "研发协作群" },
    memberByBotId: new Map([
      ["reviewer", { botId: "reviewer", name: "架构评审", roleLabel: "专家" }],
    ]),
    messages: [
      {
        seq: 1,
        id: "m1",
        groupId: "grp-demo",
        senderType: "user",
        senderName: "管理员",
        kind: "chat",
        mentions: [],
        content: "启动评审任务",
        createdAt: "2026-12-25T13:00:00.000Z",
      },
      {
        seq: 2,
        id: "m2",
        groupId: "grp-demo",
        senderType: "system",
        senderName: "群聊调度",
        kind: "stage_event",
        mentions: [],
        content: "2 位专家已完成任务，汇总暂未完成，执行结果已保留。",
        createdAt: "2026-12-25T13:19:09.553Z",
        meta: {
          botId: "reviewer",
          handoffTerminal: "failed",
          sourceMessageSeqs: [1],
          failureReason: "synthesis_failed",
          failureDetail: "任务台账容量已满（单任务派单意图最多 96 条），请新起一条消息继续",
        },
      },
    ],
  });

  const step = projected.tasks[0]?.steps.find((s) => s.seq === 2);
  assert.ok(step);
  assert.equal(step.state, "error");
  assert.match(step.summary, /^汇总中断：任务台账容量已满/);
  assert.equal(step.summary.includes("synthesisfailed"), false);
});

test("台账联动状态机：交棒空窗与并行待汇总稳留 running，终结/异常/部分取消/僵尸超时/manualOverride/零读盘全覆盖", async () => {
  const baseMs = Date.parse("2026-12-30T08:00:00.000Z");
  const iso = (sec: number) => new Date(baseMs + sec * 1000).toISOString();
  const memberMap = new Map<string, BoardMemberProfile>([
    ["bot-a", { botId: "bot-a", name: "成员A", role: "dev", handle: "a" }],
    ["bot-b", { botId: "bot-b", name: "成员B", role: "reviewer", handle: "b" }],
  ]);

  const baseMessages: BotGroupMessage[] = [
    makeMsg({ seq: 1, content: "@a 请处理并交棒 b 复审", mentions: ["a"], createdAt: iso(0) }),
    makeMsg({
      seq: 2,
      senderType: "bot",
      senderBotId: "bot-a",
      senderName: "成员A",
      senderRole: "dev",
      content: "已完成开发，交棒成员B",
      meta: { sourceMessageSeqs: [1] },
      createdAt: iso(10),
    }),
  ];

  const makeLedgerFile = (
    tasks: BotGroupTaskLedgerFile["tasks"],
    updatedAt = iso(12),
  ): BotGroupTaskLedgerFile => ({
    schemaVersion: 1,
    groupId: "g-dev",
    updatedAt,
    revision: 1,
    tasks,
    deliveredCallbacks: [],
  });

  const makeBaseTaskRecord = (overrides: Partial<BotGroupTaskLedgerFile["tasks"][string]> = {}) => ({
    identity: { taskId: "g-dev:1" as const, groupId: "g-dev", rootSeq: 1, origin: "human" as const },
    revision: 1,
    nextWaveOrdinal: 2,
    mode: "enforced" as const,
    status: "running" as const,
    resultMessageSeqs: [2],
    pendingAskSeqs: [],
    waves: {},
    intents: [
      {
        intentId: "i-1",
        waveKey: "w1",
        sourceTurnId: "t1",
        targetBotId: "bot-a",
        hop: 0,
        delivery: "initial" as const,
        status: "completed" as const,
        createdAt: iso(0),
        updatedAt: iso(10),
      },
      {
        intentId: "i-2",
        waveKey: "w2",
        sourceTurnId: "t2",
        targetBotId: "bot-b",
        hop: 1,
        delivery: "queue" as const,
        status: "dispatched" as const,
        createdAt: iso(11),
        updatedAt: iso(12),
      },
    ],
    createdAt: iso(0),
    updatedAt: iso(12),
    ...overrides,
  });

  // 1) 交棒空窗（liveActivities 为空，成员B intent=dispatched / prepared / receipt=accepted）：稳留 running，无 completedAt 与 terminal 边
  for (const variant of ["dispatched", "prepared", "accepted_receipt"] as const) {
    const projected = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" },
      messages: baseMessages,
      memberByBotId: memberMap,
    });
    assert.equal(projected.tasks[0]?.autoStatus, "done");
    assert.equal(projected.tasks[0]?.edges.some((e) => e.to === "terminal"), true);

    const record = makeBaseTaskRecord(
      variant === "prepared"
        ? {
            intents: [
              { ...makeBaseTaskRecord().intents[0]! },
              { ...makeBaseTaskRecord().intents[1]!, status: "prepared" },
            ],
          }
        : variant === "accepted_receipt"
          ? {
              intents: [{ ...makeBaseTaskRecord().intents[0]! }],
              handoffReceipts: [
                {
                  id: "rcp-1",
                  sourceIntent: "i-1",
                  turnId: "t1",
                  targets: ["bot-b"],
                  acceptedAt: iso(11),
                  state: "accepted",
                },
              ],
            }
          : {},
    );
    const snapshots = extractLedgerTaskBoardSnapshots(makeLedgerFile({ "g-dev:1": record }));
    const overlaid = overlayTaskBoardRuntimeState({
      group: { id: "g-dev", name: "研发群" },
      tasks: projected.tasks,
      liveActivities: [],
      memberByBotId: memberMap,
      nowMs: baseMs + 20_000,
      ledgerSnapshots: snapshots,
    });
    assert.equal(overlaid[0]?.autoStatus, "running", variant);
    assert.equal(overlaid[0]?.effectiveStatus, "running", variant);
    assert.equal(overlaid[0]?.completedAt, undefined, variant);
    assert.equal(overlaid[0]?.attentionReason, undefined, variant);
    assert.equal(overlaid[0]?.edges.some((e) => e.to === "terminal"), false, variant);
  }

  // 2) 并行待汇总（2 分支均已完成，但 synthesisState=waiting）：稳留 running
  {
    const projected = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" },
      messages: baseMessages,
      memberByBotId: memberMap,
    });
    const record = makeBaseTaskRecord({
      intents: [
        { ...makeBaseTaskRecord().intents[0]! },
        { ...makeBaseTaskRecord().intents[1]!, status: "completed" },
      ],
      waves: {
        w1: {
          waveKey: "w1",
          participantBotIds: ["bot-a", "bot-b"],
          branchResults: {},
          revision: 1,
          synthesisState: "waiting",
          dispatchedTargets: ["bot-a", "bot-b"],
          deferredAskUserBotIds: [],
          suggestions: [],
        },
      },
    });
    const snapshots = extractLedgerTaskBoardSnapshots(makeLedgerFile({ "g-dev:1": record }));
    const overlaid = overlayTaskBoardRuntimeState({
      group: { id: "g-dev", name: "研发群" },
      tasks: projected.tasks,
      liveActivities: [],
      memberByBotId: memberMap,
      nowMs: baseMs + 20_000,
      ledgerSnapshots: snapshots,
    });
    assert.equal(overlaid[0]?.autoStatus, "running");
    assert.equal(overlaid[0]?.completedAt, undefined);
    assert.equal(overlaid[0]?.edges.some((e) => e.to === "terminal"), false);
  }

  // 3) 正常全链路终结：status=completed、无在途/待汇总 → done + completedAt = max(task.updatedAt, snapshot.updatedAt)
  {
    const projected = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" },
      messages: baseMessages,
      memberByBotId: memberMap,
    });
    const task = { ...projected.tasks[0]!, autoStatus: "running" as const, completedAt: undefined, edges: projected.tasks[0]!.edges.filter((e) => e.to !== "terminal") };
    const record = makeBaseTaskRecord({
      status: "completed",
      intents: [
        { ...makeBaseTaskRecord().intents[0]! },
        { ...makeBaseTaskRecord().intents[1]!, status: "passed" },
      ],
      waves: {
        w1: {
          waveKey: "w1",
          participantBotIds: ["bot-a", "bot-b"],
          branchResults: {},
          revision: 2,
          synthesisState: "settled",
          dispatchedTargets: ["bot-a", "bot-b"],
          deferredAskUserBotIds: [],
          suggestions: [],
        },
      },
      updatedAt: iso(45),
    });
    const snapshots = extractLedgerTaskBoardSnapshots(makeLedgerFile({ "g-dev:1": record }, iso(45)));
    const changed = reconcileBoardTaskWithLedger(task, resolveTaskLedgerSnapshot(task, snapshots), {
      hasLiveActivity: false,
      nowMs: baseMs + 60_000,
    });
    assert.equal(changed, true);
    assert.equal(task.autoStatus, "done");
    assert.equal(task.completedAt, iso(45));
    assert.equal(task.edges.some((e) => e.to === "terminal" && e.tone === "done"), true);
  }

  // 4) failed / interrupted_by_restart / 未豁免 cancelled(B04-A) / 僵死 running 超时 → attention
  for (const caseItem of [
    { name: "failed", status: "failed" as const, expectedReason: "error_interrupted", ageMs: 20_000 },
    { name: "interrupted_by_restart", status: "interrupted_by_restart" as const, expectedReason: "error_interrupted", ageMs: 20_000 },
    { name: "stale_zombie_running", status: "running" as const, expectedReason: "error_interrupted", ageMs: BOARD_LEDGER_STALE_RUNNING_MS + 1_000 },
  ]) {
    const projected = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" },
      messages: baseMessages,
      memberByBotId: memberMap,
    });
    const record = makeBaseTaskRecord({ status: caseItem.status });
    const snapshots = extractLedgerTaskBoardSnapshots(makeLedgerFile({ "g-dev:1": record }));
    const overlaid = overlayTaskBoardRuntimeState({
      group: { id: "g-dev", name: "研发群" },
      tasks: projected.tasks,
      liveActivities: [],
      memberByBotId: memberMap,
      nowMs: baseMs + 12_000 + caseItem.ageMs,
      ledgerSnapshots: snapshots,
    });
    assert.equal(overlaid[0]?.autoStatus, "attention", caseItem.name);
    assert.equal(overlaid[0]?.attentionReason, caseItem.expectedReason, caseItem.name);
    assert.equal(overlaid[0]?.completedAt, undefined, caseItem.name);
  }

  // B04-A 未豁免 cancelled 分支
  {
    const projected = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" },
      messages: baseMessages,
      memberByBotId: memberMap,
    });
    const record = makeBaseTaskRecord({
      status: "completed",
      intents: [
        { ...makeBaseTaskRecord().intents[0]! },
        { ...makeBaseTaskRecord().intents[1]!, status: "cancelled" },
      ],
    });
    const snapshots = extractLedgerTaskBoardSnapshots(makeLedgerFile({ "g-dev:1": record }));
    const overlaid = overlayTaskBoardRuntimeState({
      group: { id: "g-dev", name: "研发群" },
      tasks: projected.tasks,
      liveActivities: [],
      memberByBotId: memberMap,
      nowMs: baseMs + 20_000,
      ledgerSnapshots: snapshots,
    });
    assert.equal(overlaid[0]?.autoStatus, "attention");
    assert.equal(overlaid[0]?.attentionReason, "partial_cancelled");
    assert.equal(overlaid[0]?.completedAt, undefined);
  }

  // 4b) 回归（P1）：1 步 done + 整单取消（cancelled）不得误投为 done 或补画 terminal 边，且尊重 manualOverride
  {
    const projected = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" },
      messages: baseMessages,
      memberByBotId: memberMap,
    });
    assert.equal(projected.tasks[0]?.autoStatus, "done");
    const cancelledRecord = makeBaseTaskRecord({
      status: "cancelled",
      intents: [
        { ...makeBaseTaskRecord().intents[0]!, status: "completed" },
        { ...makeBaseTaskRecord().intents[1]!, status: "cancelled" },
      ],
    });
    const snapshots = extractLedgerTaskBoardSnapshots(makeLedgerFile({ "g-dev:1": cancelledRecord }));
    const overlaid = overlayTaskBoardRuntimeState({
      group: { id: "g-dev", name: "研发群" },
      tasks: projected.tasks,
      liveActivities: [],
      memberByBotId: memberMap,
      nowMs: baseMs + 20_000,
      ledgerSnapshots: snapshots,
    });
    assert.notEqual(overlaid[0]?.autoStatus, "done");
    assert.equal(overlaid[0]?.autoStatus, "attention");
    assert.equal(overlaid[0]?.attentionReason, "error_interrupted");
    assert.equal(overlaid[0]?.effectiveStatus, "attention");
    assert.equal(overlaid[0]?.completedAt, undefined);
    assert.equal(overlaid[0]?.edges.some((e) => e.to === "terminal"), false);

    // 若用户手动 mark_done，manualOverride 依然优先
    const overridden = overlayTaskBoardRuntimeState({
      group: { id: "g-dev", name: "研发群" },
      tasks: [{ ...projected.tasks[0]!, manualOverride: { status: "done" as const, at: iso(15) }, effectiveStatus: "done" as const }],
      liveActivities: [],
      memberByBotId: memberMap,
      nowMs: baseMs + 20_000,
      ledgerSnapshots: snapshots,
    });
    assert.equal(overridden[0]?.autoStatus, "attention");
    assert.equal(overridden[0]?.effectiveStatus, "done");
  }

  // 4c) 回归（P1 + P2）：running 短暂空窗（无在途意图/回执/待汇总）含旧 done 步不误跳 done；时间戳非法或超期降级 attention
  {
    const projected = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" },
      messages: baseMessages,
      memberByBotId: memberMap,
    });
    const gapRecord = makeBaseTaskRecord({
      status: "running",
      intents: [{ ...makeBaseTaskRecord().intents[0]!, status: "completed" }],
      waves: {},
      handoffReceipts: [],
      updatedAt: iso(12),
    });
    const freshSnapshots = extractLedgerTaskBoardSnapshots(makeLedgerFile({ "g-dev:1": gapRecord }));
    const freshOverlaid = overlayTaskBoardRuntimeState({
      group: { id: "g-dev", name: "研发群" },
      tasks: projected.tasks,
      liveActivities: [],
      memberByBotId: memberMap,
      nowMs: baseMs + 20_000,
      ledgerSnapshots: freshSnapshots,
    });
    assert.equal(freshOverlaid[0]?.autoStatus, "running");
    assert.equal(freshOverlaid[0]?.completedAt, undefined);
    assert.equal(freshOverlaid[0]?.edges.some((e) => e.to === "terminal"), false);

    // 空窗超时 → attention / error_interrupted，防止永久卡死
    const staleOverlaid = overlayTaskBoardRuntimeState({
      group: { id: "g-dev", name: "研发群" },
      tasks: projected.tasks,
      liveActivities: [],
      memberByBotId: memberMap,
      nowMs: baseMs + 12_000 + BOARD_LEDGER_STALE_RUNNING_MS + 1_000,
      ledgerSnapshots: freshSnapshots,
    });
    assert.equal(staleOverlaid[0]?.autoStatus, "attention");
    assert.equal(staleOverlaid[0]?.attentionReason, "error_interrupted");
    assert.equal(staleOverlaid[0]?.completedAt, undefined);

    // 非法/空 updatedAt（P2 兜底）→ attention / error_interrupted，不永久卡死
    const badTsSnapshots = extractLedgerTaskBoardSnapshots(
      makeLedgerFile({ "g-dev:1": makeBaseTaskRecord({ status: "running", updatedAt: "" }) }),
    );
    const badTsOverlaid = overlayTaskBoardRuntimeState({
      group: { id: "g-dev", name: "研发群" },
      tasks: projected.tasks,
      liveActivities: [],
      memberByBotId: memberMap,
      nowMs: baseMs + 20_000,
      ledgerSnapshots: badTsSnapshots,
    });
    assert.equal(badTsOverlaid[0]?.autoStatus, "attention");
    assert.equal(badTsOverlaid[0]?.attentionReason, "error_interrupted");
    assert.equal(badTsOverlaid[0]?.completedAt, undefined);
  }

  // 5) mergedMessageSeqs 关联在途追问子任务优先于主根旧终态 + manualOverride 绝对优先
  {
    const projected = projectGroupTaskBoardIncremental({
      group: { id: "g-dev", name: "研发群" },
      messages: baseMessages,
      memberByBotId: memberMap,
    });
    const mergedTask = { ...projected.tasks[0]!, mergedMessageSeqs: [5] };
    const snapshots = extractLedgerTaskBoardSnapshots(
      makeLedgerFile({
        "g-dev:1": makeBaseTaskRecord({ status: "completed", intents: [{ ...makeBaseTaskRecord().intents[0]! }] }),
        "g-dev:5": makeBaseTaskRecord({
          identity: { taskId: "g-dev:5" as const, groupId: "g-dev", rootSeq: 5, origin: "human" as const },
          status: "running",
        }),
      }),
    );
    const picked = resolveTaskLedgerSnapshot(mergedTask, snapshots);
    assert.equal(picked?.rootSeq, 5);

    const overriddenTask = {
      ...mergedTask,
      manualOverride: { status: "done" as const, at: iso(15) },
      effectiveStatus: "done" as const,
    };
    const overlaid = overlayTaskBoardRuntimeState({
      group: { id: "g-dev", name: "研发群" },
      tasks: [overriddenTask],
      liveActivities: [],
      memberByBotId: memberMap,
      nowMs: baseMs + 20_000,
      ledgerSnapshots: snapshots,
    });
    assert.equal(overlaid[0]?.autoStatus, "running");
    assert.equal(overlaid[0]?.effectiveStatus, "done");
  }

  // 6) Store 级联验证：交棒空窗持久化/getBadge/getTaskBoard 全稳留 running，热路径命中内存缓存零读盘，onCommitted 仅在跃迁时触发同步
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-board-ledger-"));
  let currentNowMs = baseMs + 30_000;
  const taskBotStore = new TaskBotStore(root, () => new Date(currentNowMs));
  const groupStore = new BotGroupStore(root);
  const service = new BotGroupService({
    taskBotStore,
    store: groupStore,
    sessions: new MinimalSessionManager(),
    now: () => new Date(currentNowMs),
  });
  try {
    await taskBotStore.createBot({ id: "bot-a", name: "成员A" });
    await taskBotStore.createBot({ id: "bot-b", name: "成员B" });
    await groupStore.createGroup({
      id: "ledger-grp",
      name: "台账群",
      members: [
        { botId: "bot-a", role: "lead", handle: "a" },
        { botId: "bot-b", role: "reviewer", handle: "b" },
      ],
    });
    const u1 = await groupStore.appendMessage(
      "ledger-grp",
      { senderType: "user", senderName: "管理员", kind: "chat", content: "处理并交棒" },
      iso(0),
    );
    await groupStore.appendMessage(
      "ledger-grp",
      {
        senderType: "bot",
        senderBotId: "bot-a",
        senderName: "成员A",
        senderRole: "lead",
        kind: "chat",
        content: "已完成开发，交棒成员B",
        meta: { sourceMessageSeqs: [u1.seq] },
      },
      iso(10),
    );

    const ledger = service.ledger("ledger-grp");
    await ledger.write(() => undefined, true);
    await ledger.createTask(
      { taskId: `ledger-grp:${u1.seq}`, groupId: "ledger-grp", rootSeq: u1.seq, origin: "human" },
      ["bot-a", "bot-b"],
      "message",
    );
    const sig1 = buildLedgerSnapshotsSignature(extractLedgerTaskBoardSnapshots(await ledger.read()));
    assert.ok(sig1.includes(":running::1:"));

    // 等待防抖同步落地后，验证持久化 / getBadge / getTaskBoard 均稳留 running
    await new Promise((r) => setTimeout(r, 250));
    const badge1 = await service.getTaskBoardBadge();
    assert.equal(badge1.byGroup["ledger-grp"]?.runningCount, 1);
    const board1 = await service.getTaskBoard({ groupId: "ledger-grp", range: "7d" });
    assert.equal(board1.tasks[0]?.autoStatus, "running");
    assert.equal(board1.tasks[0]?.completedAt, undefined);
    assert.equal(board1.tasks[0]?.edges.some((e) => e.to === "terminal"), false);

    // 验证热路径 getBadge 与 getTaskBoard 命中内存快照时零 task-ledger.json 磁盘读取
    let ledgerReadCount = 0;
    const origReadFile = fs.readFile;
    (fs as { readFile: typeof fs.readFile }).readFile = (async (...args: Parameters<typeof fs.readFile>) => {
      if (String(args[0]).includes("task-ledger.json")) ledgerReadCount += 1;
      return origReadFile.apply(fs, args);
    }) as typeof fs.readFile;
    try {
      await service.getTaskBoardBadge();
      await service.getTaskBoard({ groupId: "ledger-grp", range: "7d" });
      assert.equal(ledgerReadCount, 0, "命中内存摘要缓存时热路径不得读取 task-ledger.json");
    } finally {
      (fs as { readFile: typeof fs.readFile }).readFile = origReadFile;
    }

    // 所有 intent 完结并标 completed，等待 onCommitted 触发增量同步后转 done
    const beforeComplete = await ledger.read();
    const rec = beforeComplete.tasks[`ledger-grp:${u1.seq}`]!;
    await ledger.update(`ledger-grp:${u1.seq}`, rec.revision, (t) => {
      for (const intent of t.intents) intent.status = "completed";
      t.status = "completed";
    });
    const afterComplete = await ledger.read();
    const expectedCompletedAt = afterComplete.tasks[`ledger-grp:${u1.seq}`]!.updatedAt;
    await new Promise((r) => setTimeout(r, 250));
    const badge2 = await service.getTaskBoardBadge();
    assert.equal(badge2.byGroup["ledger-grp"]?.runningCount, 0);
    const board2 = await service.getTaskBoard({ groupId: "ledger-grp", range: "7d" });
    assert.equal(board2.tasks[0]?.autoStatus, "done");
    assert.equal(board2.tasks[0]?.completedAt, expectedCompletedAt);

    // 单独验证独立 BotGroupTaskBoardStore 懒加载读盘（未注入 getLedgerTaskSnapshots）同样支持僵死超时降级
    const sLedger = new BotGroupTaskLedger(groupStore.groupDir("ledger-grp"), "ledger-grp");
    const sFile = await sLedger.read();
    await sLedger.update(`ledger-grp:${u1.seq}`, sFile.tasks[`ledger-grp:${u1.seq}`]!.revision, (t) => {
      t.status = "running";
      t.intents[0]!.status = "dispatched";
    });
    const sUpdatedAt = (await sLedger.read()).tasks[`ledger-grp:${u1.seq}`]!.updatedAt;
    const standalone = new BotGroupTaskBoardStore({
      groupStore,
      taskBotStore,
      getLiveActivities: () => [],
      staleRunningMs: 1_000,
      now: () => new Date(Date.parse(sUpdatedAt) + 5_000),
    });
    try {
      const sBoard = await standalone.syncGroupNow("ledger-grp", false);
      assert.equal(sBoard?.tasks[0]?.autoStatus, "attention");
      assert.equal(sBoard?.tasks[0]?.attentionReason, "error_interrupted");
    } finally {
      standalone.dispose();
    }

    // 删群后应无泄漏并正常返回
    assert.equal(await service.deleteGroup("ledger-grp"), true);
    const snapTypeCheck: LedgerTaskBoardSnapshot | undefined = undefined;
    assert.equal(snapTypeCheck, undefined);
  } finally {
    await service.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("继续资格：各类中断、部分取消、无台账错误可恢复，阻断原因由运行时统一计算", () => {
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const group = { id: "g-dev", name: "研发群", enabled: true };
  const memberByBotId = new Map([["dev", { botId: "dev", name: "开发", handle: "dev", isLead: true }]]);
  const tasks = projectGroupTaskBoardIncremental({ group, memberByBotId, messages: [
    makeMsg({ seq: 1, createdAt, content: "修复问题" }),
    makeMsg({ seq: 2, createdAt, senderType: "bot", senderBotId: "dev", content: "失败",
      meta: { sourceMessageSeqs: [1], interrupted: true } }),
  ] }).tasks;
  const base: LedgerTaskBoardSnapshot = {
    taskId: "g-dev:1", rootSeq: 1, status: "failed", updatedAt: createdAt, hasPendingAsk: false,
    hasInFlightIntent: false, hasPendingReceipt: false, hasWaitingSynthesis: false, wholeTaskCancelled: false,
    expectedParticipants: 1, unwaivedCancelledCount: 0,
  };
  const overlay = (changes?: Partial<LedgerTaskBoardSnapshot>, more = {}) => overlayTaskBoardRuntimeState({
    group, memberByBotId, tasks, nowMs, liveActivities: [],
    ledgerSnapshots: changes && new Map([[1, { ...base, ...changes }]]), ...more,
  })[0]!;
  for (const change of [undefined, { status: "interrupted_by_restart" }, { status: "failed" },
    { status: "cancelled" }, { status: "needs_attention" }, { status: "running", hasInFlightIntent: true,
      updatedAt: new Date(nowMs - BOARD_LEDGER_STALE_RUNNING_MS - 1).toISOString() }] as const) {
    const task = overlay(change);
    assert.equal(task.canResume, true);
    assert.equal(task.resumeStrategy, "continue_task");
  }
  const partial = overlay({ status: "completed", expectedParticipants: 2, unwaivedCancelledCount: 1 },
    { tasks: [{ ...tasks[0], steps: [{ ...tasks[0]!.steps[0], state: "done" }] }] });
  assert.equal(partial.attentionReason, "partial_cancelled");
  assert.equal(partial.canResume, true);
  const cases = {
    ignored: overlay({}, { tasks: [{ ...tasks[0], manualOverride: { status: "ignored", at: createdAt } }] }),
    already_done: overlay({ status: "completed" }),
    already_running: overlay({ status: "running", hasInFlightIntent: true }),
    waiting_user: overlay({ hasPendingAsk: true }),
    unclaimed: overlay(undefined, { tasks: [{ ...tasks[0], steps: [], createdAt: new Date(nowMs - 180000).toISOString() }] }),
    group_disabled: overlay({}, { group: { ...group, enabled: false } }),
    no_available_member: overlay({}, { memberByBotId: new Map() }),
    uncertain_handoff: overlay({ hasUncertainIntent: true }),
    manually_settled: overlay({ status: "cancelled", isManuallySettled: true }),
    permission_denied: overlay({ attentionReason: "capability_denied" }),
    extension_limit_reached: overlay({ attentionReason: "pingpong_limit", pauseExtensionCount: 3 }),
  };
  for (const [reason, task] of Object.entries(cases)) {
    assert.equal(task.resumeBlockReason, reason);
    assert.equal(task.canResume, false);
    assert.equal(task.resumeStrategy, undefined);
  }
  assert.equal(tasks[0]!.canResume, undefined);
});

test("旧群中断：七天内裸重试或引用错误消息归并，首列错误由新成员结果覆盖", () => {
  const iso = (days: number) => new Date(Date.UTC(2026, 10, 1 + days)).toISOString();
  const project = (content: string, days: number, meta = {}, finish = false) => projectGroupTaskBoardIncremental({
    group: { id: "g-dev", name: "研发群" }, memberByBotId: new Map(),
    messages: [
      makeMsg({ seq: 1, createdAt: iso(0), content: "检查故障" }),
      makeMsg({ seq: 2, createdAt: iso(0), senderType: "bot", senderBotId: "dev", content: "失败",
        meta: { sourceMessageSeqs: [1], interrupted: true } }),
      makeMsg({ seq: 3, createdAt: iso(days), content, meta }),
      ...(finish ? [makeMsg({ seq: 4, createdAt: iso(days), senderType: "bot", senderBotId: "qa",
        content: "已完成", meta: { sourceMessageSeqs: [1] } })] : []),
    ],
  }).tasks;
  assert.equal(project("重试", 8).length, 2);
  assert.equal(project("新需求：做别的", 1, { quote: { seq: 2 } }).length, 2);
  for (const tasks of [project("重试", 6), project("核查失败原因", 8, { quote: { seq: 2 } })]) {
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.effectiveStatus, "running");
  }
  assert.equal(project("重新跑", 1, {}, true)[0]!.effectiveStatus, "done");
});

test("只读查询抢先投影不吞待发广播，版本递增，近期中断仅保留 24h 内最新五条", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "board-version-"));
  const now = () => new Date("2026-12-16T09:00:00Z");
  const groupStore = new BotGroupStore(root);
  const taskBotStore = new TaskBotStore(root, now);
  const versions: number[] = [];
  const store = new BotGroupTaskBoardStore({ groupStore, taskBotStore, now, getLiveActivities: () => [],
    onBoardChanged: (_, version) => versions.push(version) });
  t.after(async () => { await store.dispose(); await fs.rm(root, { recursive: true, force: true }); });
  await taskBotStore.createBot({ id: "dev", name: "开发", workspacePath: root });
  const g = await groupStore.createGroup({ id: "test-sync", name: "测试群",
    members: [{ botId: "dev", handle: "dev", role: "lead" }] });
  for (const hours of [25, 24, 20, 12, 10, 9, 8]) {
    const at = new Date(now().getTime() - hours * 3600000).toISOString();
    const m = await groupStore.appendMessage(g.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "检查" + hours }, at);
    await groupStore.appendMessage(g.id, { senderType: "bot", senderName: "开发", senderBotId: "dev", kind: "chat",
      content: "失败", meta: { sourceMessageSeqs: [m.seq], interrupted: true } }, at);
    store.scheduleGroupSync(g.id);
    await store.syncGroupNow(g.id, false);
    await store.syncGroupNow(g.id, false);
  }
  assert.deepEqual(versions, [1,2,3,4,5,6,7]);
  const recent = await store.recentRoutingTasks(g.id);
  assert.deepEqual(recent.map(r => r.rootSeq), [13,11,9,7,5]);
  assert.ok(recent.every(r => r.attentionReason === "error_interrupted"));
  const board = await store.getTaskBoard({ groupId: g.id, range: "7d" });
  assert.equal(board.boardVersion, 7);
  assert.equal(board.serverBootId, store.serverBootId);
});
