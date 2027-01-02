import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { extractPendingAskUsersFromMessages } from "./botgroup/botgroup-router.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore, resolvePendingAsksFromTail } from "./botgroup/botgroup-store.js";
import { BotGroupTaskLedger } from "./botgroup/botgroup-task-ledger.js";
import {
  BotGroupValidationError,
  type BotGroupAskUpdatedPayload,
  type BotGroupMessage,
} from "./botgroup/botgroup-types.js";
import type { StartSessionRequest } from "./codex-session-manager.js";
import type { ServerMessage } from "./protocol.js";
import type { RemoteSession } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

class MockSessionManager implements TaskBotSessionManager {
  private seq = 0;
  private readonly sessions = new Map<string, RemoteSession>();
  private readonly events = new Map<string, SessionTimelineEntry[]>();
  private readonly listeners = new Set<(msg: ServerMessage) => void>();
  readonly calls: Array<StartSessionRequest & { sessionId: string }> = [];

  constructor(private readonly replyText = "已收到") {}

  async startSession(input: StartSessionRequest): Promise<RemoteSession> {
    this.seq += 1;
    const id = `mock-reconcile-sess-${this.seq}`;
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
    this.calls.push({ ...input, sessionId: id });
    this.events.set(id, [
      {
        seq: this.seq,
        message: {
          type: "session-output",
          sessionId: id,
          payload: {
            eventType: "item/completed",
            jsonPayload: {
              item: {
                type: "agentMessage",
                phase: "final_answer",
                text: this.replyText,
              },
            },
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
    const sess = this.sessions.get(sessionId);
    if (!sess) throw new Error(`missing session ${sessionId}`);
    return sess;
  }

  listRecentSessionEvents(sessionId: string): SessionTimelineEntry[] {
    return this.events.get(sessionId) ?? [];
  }

  async interruptSession(sessionId: string): Promise<RemoteSession | undefined> {
    const sess = this.sessions.get(sessionId);
    if (sess) sess.status = "interrupted";
    return sess;
  }

  async resolveApproval() {
    return undefined;
  }

  onSessionEvent(listener: (message: ServerMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

async function createServiceEnv() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-ask-reconcile-data-"));
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-ask-reconcile-repo-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();

  await taskBotStore.createBot({
    id: "lead-bot",
    name: "负责人",
    provider: "claude-code",
    model: "claude-sonnet",
    workspacePath: repoDir,
  });
  await taskBotStore.createBot({
    id: "dev-bot",
    name: "研发",
    provider: "claude-code",
    model: "claude-sonnet",
    workspacePath: repoDir,
  });

  const sessions = new MockSessionManager();
  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions,
    maxGlobalConcurrency: 4,
  });

  return {
    dataDir,
    repoDir,
    taskBotStore,
    store,
    sessions,
    service,
    cleanup: async () => {
      await service.dispose();
      await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
      await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
    },
  };
}

test("启动自愈对账：跨归档分段识别显式 resolvedAskSeqs 核销，自动补写 overlay 并清理僵尸 pendingAsks", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-ask-heal-"));
  try {
    // 使用极小分段上限，迫使 ask 卡片滚入归档段而用户核销回复落在后续段
    const writer = new BotGroupStore(dataDir, { maxSegmentLines: 2 });
    await writer.ensureRoot();
    const group = await writer.createGroup({
      name: "跨段自愈测试群",
      members: [{ botId: "lead-bot", role: "lead", handle: "lead" }],
    });

    const ask = await writer.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "lead-bot",
      senderName: "负责人",
      kind: "chat",
      content: "请确认方案",
      meta: {
        askUser: true,
        askUserStatus: "pending",
        askUserQuestion: "请选择上线策略？",
        askUserOptions: ["方案 A", "方案 B"],
      },
    });
    // 追加干扰消息使 ask 滚入归档段
    await writer.appendMessage(group.id, {
      senderType: "system",
      senderName: "系统",
      kind: "stage_event",
      content: "中间事件",
    });
    // 模拟写入了带 resolvedAskSeqs 的用户回复，但未执行 settlePendingAsk（复现台账异常中断遗留态）
    const reply = await writer.appendMessage(group.id, {
      senderType: "user",
      senderName: "管理员",
      kind: "chat",
      content: "选择方案 1：方案 A",
      meta: {
        replyToAskSeq: ask.seq,
        replyToAskId: ask.id,
        resolvedAskSeqs: [ask.seq],
      },
    });
    await writer.flush();

    // 确认落盘时确实处于脏状态（messages.index.json 仍残留 pendingAsks）
    const indexPath = path.join(writer.groupDir(group.id), "messages.index.json");
    const dirtyIndex = JSON.parse(await fs.readFile(indexPath, "utf8")) as {
      pendingAsk?: boolean;
      pendingAsks?: Array<{ seq: number }>;
    };
    assert.equal(dirtyIndex.pendingAsk, true);
    assert.deepEqual(dirtyIndex.pendingAsks?.map((a) => a.seq), [ask.seq]);

    // 冷启动新 store 读取索引：一次性自动对账、补写 overlay 并持久化清理后的索引
    const coldStore = new BotGroupStore(dataDir, { maxSegmentLines: 2 });
    const healedIndex = await coldStore.getMessageIndex(group.id);
    assert.equal(healedIndex.pendingAsk, false);
    assert.equal(healedIndex.pendingAskQuestion, undefined);
    assert.deepEqual(healedIndex.pendingAsks, []);

    const persistedIndex = JSON.parse(await fs.readFile(indexPath, "utf8")) as {
      pendingAsk?: boolean;
      pendingAsks?: Array<{ seq: number }>;
    };
    assert.equal(persistedIndex.pendingAsk, false);
    assert.deepEqual(persistedIndex.pendingAsks, []);

    // 查询消息与 inspectAskMessage 均返回已解决及正确的 askResolvedBySeq
    const queried = await coldStore.queryMessages(group.id, { limit: 10 });
    const healedAsk = queried.messages.find((m) => m.seq === ask.seq);
    assert.equal(healedAsk?.meta?.askUserStatus, "resolved");
    assert.equal(healedAsk?.meta?.askResolvedBySeq, reply.seq);
    assert.equal(healedAsk?.meta?.askResolvedReply, "选择方案 1：方案 A");

    const inspected = await coldStore.inspectAskMessage(group.id, { seq: ask.seq });
    assert.equal(inspected.found, true);
    assert.equal(inspected.status, "resolved");
    assert.equal(inspected.resolvedBySeq, reply.seq);

    // 重复调用 settlePendingAsk 保持幂等不覆写
    const repeat = await coldStore.settlePendingAsk(
      group.id,
      { seq: ask.seq },
      { status: "dismissed", reason: "should_not_override" },
    );
    assert.equal(repeat.alreadySettled, true);
    assert.equal(repeat.settled, false);
    assert.equal(repeat.currentStatus, "resolved");
    assert.equal(repeat.resolvedBySeq, reply.seq);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("多卡保护与纯函数一致性：普通聊天绝不误清显式 pending，仅显式后续 resolvedAskSeqs 生效", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-ask-multi-"));
  try {
    const writer = new BotGroupStore(dataDir);
    await writer.ensureRoot();
    const group = await writer.createGroup({
      name: "多卡独立测试群",
      members: [
        { botId: "lead-bot", role: "lead", handle: "lead" },
        { botId: "dev-bot", role: "dev", handle: "dev" },
      ],
    });

    const ask1 = await writer.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "lead-bot",
      senderName: "负责人",
      kind: "chat",
      content: "待拍板 1",
      meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "问题 1？" },
    });
    const ask2 = await writer.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "dev-bot",
      senderName: "研发",
      kind: "chat",
      content: "待拍板 2",
      meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "问题 2？" },
    });
    // 仅显式核销 ask1
    await writer.appendMessage(group.id, {
      senderType: "user",
      senderName: "管理员",
      kind: "chat",
      content: "回答问题 1",
      meta: { resolvedAskSeqs: [ask1.seq] },
    });
    // 普通闲聊（不带 resolvedAskSeqs）绝不能误清 ask2
    await writer.appendMessage(group.id, {
      senderType: "user",
      senderName: "管理员",
      kind: "chat",
      content: "顺便看下日志",
    });
    await writer.flush();

    // 验证纯函数 resolvePendingAsksFromTail 与 extractPendingAskUsersFromMessages 一致
    const allMsgs: BotGroupMessage[] = (await writer.queryMessages(group.id, { limit: 20 })).messages;
    assert.deepEqual(
      resolvePendingAsksFromTail(allMsgs).map((a) => a.seq),
      [ask2.seq],
    );
    assert.deepEqual(
      extractPendingAskUsersFromMessages(allMsgs, group.members).map((a) => a.messageSeq),
      [ask2.seq],
    );

    // 验证冷启自愈后：ask1 已核销，ask2 完好保留为 pending
    const coldStore = new BotGroupStore(dataDir);
    const idx = await coldStore.getMessageIndex(group.id);
    assert.equal(idx.pendingAsk, true);
    assert.deepEqual(idx.pendingAsks?.map((a) => a.seq), [ask2.seq]);
    assert.equal((await coldStore.inspectAskMessage(group.id, { seq: ask1.seq })).status, "resolved");
    assert.equal((await coldStore.inspectAskMessage(group.id, { seq: ask2.seq })).status, "pending");
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("sendGroupMessage 台账登记失败（409 容量满）时：仍完成待拍板核销并清理台账悬空 pendingAskSeqs", async (t) => {
  const env = await createServiceEnv();
  t.after(env.cleanup);
  const { service, store } = env;

  const group = await service.createGroup({
    name: "台账异常核销不丢失",
    workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [{ botId: "lead-bot", role: "lead", handle: "lead" }],
  });
  await service.initializeLedger(group.id);
  const ledger = service.ledger(group.id);

  const root = await store.appendMessage(group.id, {
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    content: "启动长任务",
  });
  const task = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${root.seq}`, rootSeq: root.seq },
    ["lead-bot"],
    root.id,
    "lead-bot",
  );
  const ask = await service.appendAndBroadcastMessage(group.id, {
    senderType: "bot",
    senderBotId: "lead-bot",
    senderName: "负责人",
    kind: "chat",
    content: "请确认是否继续？",
    meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "是否继续？" },
  });
  await ledger.recordOutcome(
    task.identity.taskId,
    undefined,
    { botId: "lead-bot", intentId: task.intents[0]!.intentId, status: "completed", resultSeq: ask.seq },
    true,
  );

  assert.equal((await ledger.getTask(task.identity.taskId))?.status, "waiting_user");

  // 注入一次台账登记异常（409 botgroup_ledger_full），验证 sendGroupMessage 仍先核销待拍板并清理悬空 pendingAskSeqs
  const origUpdate = BotGroupTaskLedger.prototype.update;
  let injected = false;
  BotGroupTaskLedger.prototype.update = async function (...args) {
    if (!injected) {
      injected = true;
      throw new BotGroupValidationError("任务台账容量已满，请新起一条消息继续", "botgroup_ledger_full", 409);
    }
    return origUpdate.apply(this, args);
  };

  const replyPayload = {
    content: "选择方案 1：继续",
    replyToAskSeq: ask.seq,
    replyToAskId: ask.id,
  };
  try {
    await assert.rejects(
      () => service.sendGroupMessage(group.id, replyPayload),
      (err: unknown) => err instanceof BotGroupValidationError && err.statusCode === 409 && err.code === "botgroup_ledger_full",
    );
  } finally {
    BotGroupTaskLedger.prototype.update = origUpdate;
  }

  // 1. 系统已记录登记中断提示，但待拍板必须已被原子核销，绝不残留僵尸 pendingAsk
  const indexAfter = await store.getMessageIndex(group.id);
  assert.equal(indexAfter.pendingAsk, false);
  assert.deepEqual(indexAfter.pendingAsks, []);
  const inspected = await store.inspectAskMessage(group.id, { seq: ask.seq });
  assert.equal(inspected.status, "resolved");

  const msgs = (await store.queryMessages(group.id, { limit: 10 })).messages;
  assert.ok(msgs.some((m) => m.senderType === "system" && m.content.includes("本次任务登记中断")));

  // 2. 台账中悬空 pendingAskSeqs 已被同步清理，且任务由 waiting_user 转为 needs_attention（不误判 completed）
  const taskAfter = (await ledger.getTask(task.identity.taskId))!;
  assert.deepEqual(taskAfter.pendingAskSeqs, []);
  assert.equal(taskAfter.status, "needs_attention");
  assert.ok(taskAfter.attentionReason);

  // 3. 再次重放同一拍板请求直接命中 alreadyResolved 幂等返回，不再重复报错
  const replay = await service.sendGroupMessage(group.id, replyPayload);
  assert.ok("alreadyResolved" in replay && replay.alreadyResolved === true);
  assert.equal(replay.askStatus, "resolved");
  assert.equal(replay.pendingAsk, false);
});

test("重启恢复对账：initializeLedger 自动同步清理悬空 pendingAskSeqs 并保留真实未决拍板", async (t) => {
  const env = await createServiceEnv();
  t.after(env.cleanup);
  const { dataDir, taskBotStore, sessions } = env;

  const group = await env.service.createGroup({
    name: "重启对账测试群",
    workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [
      { botId: "lead-bot", role: "lead", handle: "lead" },
      { botId: "dev-bot", role: "dev", handle: "dev" },
    ],
  });
  const store = env.store;
  const ledger = env.service.ledger(group.id);
  await ledger.recoverGroup();

  // 任务 1（running + 悬空待拍板 #ask1，模拟运行中长任务包含悬空待拍板的状态）
  const root1 = await store.appendMessage(group.id, {
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    content: "任务 1",
  });
  const ask1 = await store.appendMessage(group.id, {
    senderType: "bot",
    senderBotId: "lead-bot",
    senderName: "负责人",
    kind: "chat",
    content: "任务 1 拍板",
    meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "任务 1 怎么选？" },
  });
  const task1 = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${root1.seq}`, rootSeq: root1.seq },
    ["lead-bot", "dev-bot"],
    root1.id,
    "lead-bot",
  );
  await ledger.recordOutcome(
    task1.identity.taskId,
    undefined,
    { botId: "lead-bot", intentId: task1.intents[0]!.intentId, status: "completed", resultSeq: ask1.seq },
    true,
  );
  // 模拟 #ask1 已有显式 resolvedAskSeqs 回复但未写 overlay
  await store.appendMessage(group.id, {
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    content: "任务 1 选方案 1",
    meta: { replyToAskSeq: ask1.seq, resolvedAskSeqs: [ask1.seq] },
  });

  // 任务 2（waiting_user + 悬空待拍板 #ask2）
  const root2 = await store.appendMessage(group.id, {
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    content: "任务 2",
  });
  const ask2 = await store.appendMessage(group.id, {
    senderType: "bot",
    senderBotId: "lead-bot",
    senderName: "负责人",
    kind: "chat",
    content: "任务 2 拍板",
    meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "任务 2 怎么选？" },
  });
  const task2 = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${root2.seq}`, rootSeq: root2.seq },
    ["lead-bot"],
    root2.id,
    "lead-bot",
  );
  await ledger.recordOutcome(
    task2.identity.taskId,
    undefined,
    { botId: "lead-bot", intentId: task2.intents[0]!.intentId, status: "completed", resultSeq: ask2.seq },
    true,
  );
  await store.appendMessage(group.id, {
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    content: "任务 2 选方案 1",
    meta: { replyToAskSeq: ask2.seq, resolvedAskSeqs: [ask2.seq] },
  });

  // 任务 3（waiting_user + 真实未决待拍板 #ask3，必须完整保留）
  const root3 = await store.appendMessage(group.id, {
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    content: "任务 3",
  });
  const ask3 = await store.appendMessage(group.id, {
    senderType: "bot",
    senderBotId: "dev-bot",
    senderName: "研发",
    kind: "chat",
    content: "任务 3 拍板",
    meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "任务 3 怎么选？" },
  });
  const task3 = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${root3.seq}`, rootSeq: root3.seq },
    ["dev-bot"],
    root3.id,
    "lead-bot",
  );
  await ledger.recordOutcome(
    task3.identity.taskId,
    undefined,
    { botId: "dev-bot", intentId: task3.intents[0]!.intentId, status: "completed", resultSeq: ask3.seq },
    true,
  );
  await store.flush();

  // 模拟进程重启：新建 Store + BotGroupService 并执行 initializeLedger
  const restartedStore = new BotGroupStore(dataDir);
  const restartedService = new BotGroupService({
    store: restartedStore,
    taskBotStore,
    sessions,
    maxGlobalConcurrency: 4,
  });
  t.after(() => restartedService.dispose());

  await restartedService.initializeLedger(group.id);

  // 消息索引仅保留真实未决的 ask3
  const idx = await restartedStore.getMessageIndex(group.id);
  assert.equal(idx.pendingAsk, true);
  assert.deepEqual(idx.pendingAsks?.map((a) => a.seq), [ask3.seq]);

  const restartedLedger = new BotGroupTaskLedger(restartedStore.groupDir(group.id), group.id);
  const t1 = (await restartedLedger.getTask(task1.identity.taskId))!;
  const t2 = (await restartedLedger.getTask(task2.identity.taskId))!;
  const t3 = (await restartedLedger.getTask(task3.identity.taskId))!;

  assert.equal(t1.status, "interrupted_by_restart");
  assert.deepEqual(t1.pendingAskSeqs, []);

  assert.equal(t2.status, "needs_attention");
  assert.deepEqual(t2.pendingAskSeqs, []);
  assert.ok(t2.attentionReason);

  assert.equal(t3.status, "waiting_user");
  assert.deepEqual(t3.pendingAskSeqs, [ask3.seq]);

  // 向后兼容：不传 activePendingAskSeqs 调用 recoverWithSummary 时，不误删 waiting_user 的 pendingAskSeqs
  await restartedLedger.recoverWithSummary();
  const t3AfterNoArg = (await restartedLedger.getTask(task3.identity.taskId))!;
  assert.equal(t3AfterNoArg.status, "waiting_user");
  assert.deepEqual(t3AfterNoArg.pendingAskSeqs, [ask3.seq]);
});

test("正常拍板回复（含纯附件回复）实时广播 ask_updated SSE、保留 routingContent 摘要且不误判 alreadySettled", async (t) => {
  const env = await createServiceEnv();
  t.after(env.cleanup);
  const { service, store } = env;

  const group = await service.createGroup({
    name: "拍板广播回归群",
    workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [{ botId: "lead-bot", role: "lead", handle: "lead" }],
  });
  await service.initializeLedger(group.id);
  const ledger = service.ledger(group.id);

  const askPayloads: BotGroupAskUpdatedPayload[] = [];
  const unsubscribe = service.subscribe(group.id, (event) => {
    if (event.type === "ask_updated") {
      askPayloads.push(event.payload as BotGroupAskUpdatedPayload);
    }
  });
  t.after(unsubscribe);

  // 1. 常规文本拍板：必须触发 ask_updated SSE 且 askResolvedReply 匹配正文
  const root1 = await store.appendMessage(group.id, {
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    content: "启动发布流程",
  });
  const task1 = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${root1.seq}`, rootSeq: root1.seq },
    ["lead-bot"],
    root1.id,
    "lead-bot",
  );
  const ask1 = await service.appendAndBroadcastMessage(group.id, {
    senderType: "bot",
    senderBotId: "lead-bot",
    senderName: "负责人",
    kind: "chat",
    content: "确认发布窗口？",
    meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "确认发布窗口？" },
  });
  await ledger.recordOutcome(
    task1.identity.taskId,
    undefined,
    { botId: "lead-bot", intentId: task1.intents[0]!.intentId, status: "completed", resultSeq: ask1.seq },
    true,
  );

  const res1 = await service.sendGroupMessage(group.id, {
    content: "选择方案 1：立即发布",
    replyToAskSeq: ask1.seq,
    replyToAskId: ask1.id,
  });
  assert.ok("userMessage" in res1);
  assert.equal(res1.pendingAsk, false);
  assert.deepEqual(res1.pendingAsks, []);
  await service.waitForIdle();

  const resolvedEvents1 = askPayloads.filter((p) => p.changes.some((c) => c.askUserStatus === "resolved"));
  assert.equal(resolvedEvents1.length, 1);
  assert.equal(resolvedEvents1[0]!.pendingAsk, false);
  assert.deepEqual(resolvedEvents1[0]!.pendingAsks, []);
  assert.equal(resolvedEvents1[0]!.changes[0]?.seq, ask1.seq);
  assert.equal(resolvedEvents1[0]!.changes[0]?.askUserStatus, "resolved");
  assert.equal(resolvedEvents1[0]!.changes[0]?.askResolvedBySeq, res1.userMessage.seq);
  assert.equal(resolvedEvents1[0]!.changes[0]?.askResolvedReply, "选择方案 1：立即发布");

  // 2. 纯附件拍板（空正文）：必须触发 ask_updated SSE 且保留 routingContent 附件摘要
  const root2 = await store.appendMessage(group.id, {
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    content: "请按附件配置执行",
  });
  const task2 = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${root2.seq}`, rootSeq: root2.seq },
    ["lead-bot"],
    root2.id,
    "lead-bot",
  );
  const ask2 = await service.appendAndBroadcastMessage(group.id, {
    senderType: "bot",
    senderBotId: "lead-bot",
    senderName: "负责人",
    kind: "chat",
    content: "请上传最终配置文件",
    meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "请上传最终配置文件" },
  });
  await ledger.recordOutcome(
    task2.identity.taskId,
    undefined,
    { botId: "lead-bot", intentId: task2.intents[0]!.intentId, status: "completed", resultSeq: ask2.seq },
    true,
  );

  const sampleFile = path.join(env.repoDir, "release-plan.txt");
  await fs.writeFile(sampleFile, "approved", "utf8");
  const staged = await service.ingestLocalFilesAsAttachments(group.id, [
    { absolutePath: sampleFile, originalName: "release-plan.txt", mimeType: "text/plain" },
  ]);

  const res2 = await service.sendGroupMessage(group.id, {
    content: "",
    attachments: staged.attachments,
    replyToAskSeq: ask2.seq,
    replyToAskId: ask2.id,
  });
  assert.ok("userMessage" in res2);
  assert.equal(res2.pendingAsk, false);
  assert.deepEqual(res2.pendingAsks, []);
  await service.waitForIdle();

  const resolvedEvents2 = askPayloads.filter((p) => p.changes.some((c) => c.askUserStatus === "resolved"));
  assert.equal(resolvedEvents2.length, 2);
  assert.equal(resolvedEvents2[1]!.pendingAsk, false);
  assert.deepEqual(resolvedEvents2[1]!.pendingAsks, []);
  assert.equal(resolvedEvents2[1]!.changes[0]?.seq, ask2.seq);
  assert.equal(resolvedEvents2[1]!.changes[0]?.askUserStatus, "resolved");
  assert.equal(resolvedEvents2[1]!.changes[0]?.askResolvedBySeq, res2.userMessage.seq);
  assert.equal(resolvedEvents2[1]!.changes[0]?.askResolvedReply, "附带附件：release-plan.txt");
});

test("store.settlePendingAsk：同一 resolvedAskSeqs 回复首次核销返回 settled=true，二次或他方覆写返回 alreadySettled=true", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-ask-settle-self-"));
  try {
    const store = new BotGroupStore(dataDir);
    await store.ensureRoot();
    const group = await store.createGroup({
      name: "同回复首次核销测试群",
      members: [{ botId: "lead-bot", role: "lead", handle: "lead" }],
    });

    // 场景 A：已落盘带 resolvedAskSeqs 的回复后调用 settlePendingAsk
    const ask1 = await store.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "lead-bot",
      senderName: "负责人",
      kind: "chat",
      content: "请确认方案 1",
      meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "方案 1？" },
    });
    const reply1 = await store.appendMessage(group.id, {
      senderType: "user",
      senderName: "管理员",
      kind: "chat",
      content: "",
      meta: { replyToAskSeq: ask1.seq, resolvedAskSeqs: [ask1.seq] },
    });

    // 首次针对自身 reply1.seq 核销 -> settled=true, alreadySettled=false，并采用调用方传入的 resolvedReply
    const first = await store.settlePendingAsk(
      group.id,
      { seq: ask1.seq },
      {
        status: "resolved",
        resolvedBySeq: reply1.seq,
        resolvedReply: "附带附件：spec.pdf",
        resolvedAt: "2026-12-26T06:00:00.000Z",
      },
    );
    assert.equal(first.found, true);
    assert.equal(first.settled, true);
    assert.equal(first.alreadySettled, false);
    assert.equal(first.currentStatus, "resolved");
    assert.equal(first.resolvedBySeq, reply1.seq);
    assert.equal(first.ask?.meta?.askResolvedReply, "附带附件：spec.pdf");
    assert.deepEqual(first.pendingAsks, []);

    // 二次重复调用同 reply1.seq -> alreadySettled=true, settled=false
    const second = await store.settlePendingAsk(
      group.id,
      { seq: ask1.seq },
      {
        status: "resolved",
        resolvedBySeq: reply1.seq,
        resolvedReply: "不应覆盖",
      },
    );
    assert.equal(second.found, true);
    assert.equal(second.settled, false);
    assert.equal(second.alreadySettled, true);
    assert.equal(second.currentStatus, "resolved");
    assert.equal(second.resolvedBySeq, reply1.seq);
    assert.equal(second.ask?.meta?.askResolvedReply, "附带附件：spec.pdf");

    // 场景 B：ask2 已有历史回复 reply2（尚未写 overlay），此时另一回复或 dismiss 调用不得覆盖 reply2
    const ask2 = await store.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "lead-bot",
      senderName: "负责人",
      kind: "chat",
      content: "请确认方案 2",
      meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "方案 2？" },
    });
    const reply2 = await store.appendMessage(group.id, {
      senderType: "user",
      senderName: "管理员",
      kind: "chat",
      content: "按方案 2 执行",
      meta: { replyToAskSeq: ask2.seq, resolvedAskSeqs: [ask2.seq] },
    });

    const otherAttempt = await store.settlePendingAsk(
      group.id,
      { seq: ask2.seq },
      { status: "dismissed", reason: "late_dismiss" },
    );
    assert.equal(otherAttempt.found, true);
    assert.equal(otherAttempt.settled, false);
    assert.equal(otherAttempt.alreadySettled, true);
    assert.equal(otherAttempt.currentStatus, "resolved");
    assert.equal(otherAttempt.resolvedBySeq, reply2.seq);
    assert.equal(otherAttempt.ask?.meta?.askResolvedReply, "按方案 2 执行");
    assert.deepEqual(otherAttempt.pendingAsks, []);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});
