import { handleBotGroupRoute } from "./botgroup/botgroup-route.js";
import { AccountFailoverCoordinator } from "./account-failover-coordinator.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  GroupWorkspaceWriteLock,
  WorkspaceWriteLockAbortedError,
} from "./botgroup/botgroup-concurrency-lock.js";
import {
  BotGroupService,
  extractBotTurnUsage,
  resolveBotEffectiveReasoningEffort,
} from "./botgroup/botgroup-service.js";
import {
  applyServerMessageToLiveActivity,
  buildInitialLiveLabel,
  extractApprovalEventFromServerMessage,
} from "./botgroup/botgroup-live.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import { BotGroupValidationError, type BotGroupLiveMemberActivity } from "./botgroup/botgroup-types.js";
import type { StartSessionRequest } from "./codex-session-manager.js";
import type { ServerMessage } from "./protocol.js";
import type { RemoteSession } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

class MockGroupSessionManager implements TaskBotSessionManager {
  private seq = 0;
  private readonly sessions = new Map<string, RemoteSession>();
  private readonly events = new Map<string, SessionTimelineEntry[]>();
  private readonly listeners = new Set<(msg: ServerMessage) => void>();
  readonly calls: Array<StartSessionRequest & { sessionId: string }> = [];

  constructor(
    private readonly handler: (
      input: StartSessionRequest,
      sessionId: string,
    ) => Promise<string> | string,
  ) {}

  async startSession(input: StartSessionRequest): Promise<RemoteSession> {
    this.seq += 1;
    const id = `mock-sess-${this.seq}`;
    const now = new Date().toISOString();
    const session: RemoteSession = {
      id,
      sessionType: "development",
      title: input.title || "mock",
      provider: input.provider || "codex",
      workspacePath: input.workspacePath,
      status: "running",
      createdAt: now,
      updatedAt: now,
      events: [],
      approvals: [],
    };
    this.sessions.set(id, session);
    this.calls.push({ ...input, sessionId: id });

    const reply = await this.handler(input, id);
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
                text: reply,
              },
            },
          },
        },
      } as unknown as SessionTimelineEntry,
    ]);
    session.status = "completed";
    session.updatedAt = new Date().toISOString();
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

async function setupEnv(
  handler: (input: StartSessionRequest, sessionId: string) => Promise<string> | string,
  coordinator?: AccountFailoverCoordinator,
) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-data-"));
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-repo-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  const botGroupStore = new BotGroupStore(dataDir);
  await botGroupStore.ensureRoot();

  await taskBotStore.createBot({
    id: "lead-claude",
    name: "架构师",
    provider: coordinator ? "codex" : "claude-code",
    model: "claude-sonnet",
    workspacePath: repoDir,
  });
  await taskBotStore.createBot({
    id: "qa-gemini",
    name: "挑刺测试",
    provider: "deepseek-harness",
    model: "deepseek-reasoner",
    workspacePath: repoDir,
  });

  const sessions = new MockGroupSessionManager(handler);
  const pushes: string[] = [];
  const details: unknown[] = [];
  const service = new BotGroupService({
    onPushStatus: (id, status, detail) => { pushes.push(id + ":" + status); details.push(detail); },
    store: botGroupStore,
    taskBotStore,
    sessions,
    accountFailover: coordinator ? { coordinator } : undefined,
    maxGlobalConcurrency: 4,
  });

  return {
    pushes, details,
    dataDir,
    repoDir,
    taskBotStore,
    botGroupStore,
    sessions,
    service,
    cleanup: async () => {
      service.dispose();
      await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
      await fs.rm(repoDir, { recursive: true, force: true });
    },
  };
}

test("自由群聊 @mention 路由与 [PASS] 静默跳过", async () => {
  let readTurn: () => Promise<string | undefined>;
  let liveTurnId: string | undefined;
  const env = await setupEnv(async (input) => {
    if (input.title?.includes("挑刺测试")) {
      liveTurnId = await readTurn();
      return "这里需要注意幂等键和重放攻击。";
    }
    return "[PASS]";
  });
  try {
    const group = await env.service.createGroup({
      name: "自由讨论群",
      workspacePath: env.repoDir,
      members: [
        { botId: "lead-claude", role: "lead", handle: "lead" },
        { botId: "qa-gemini", role: "reviewer", handle: "qa" },
      ],
    });

    readTurn = async () => (await env.service.getTimeline(group.id)).liveActivities
      .find(activity => activity.botId === "qa-gemini")?.turnId;
    const sent = await env.service.sendGroupMessage(group.id, {
      content: "@lead @qa 帮我评估一下 webhook 接口安全",
    });
    assert.equal(sent.routeReason, "mention");
    assert.deepEqual(sent.routedBotIds, ["lead-claude", "qa-gemini"]);
    await env.service.waitForIdle();

    assert.ok(env.pushes.includes(group.id + ":running"));
    for (let i = 0; i < 40 && !env.pushes.includes(group.id + ":completed"); i++)
      await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(env.pushes.includes(group.id + ":completed"));
    const timeline = await env.service.getTimeline(group.id);
    // Lead 返回了 [PASS] 应被静默跳过，只保留用户消息 + qa 回复
    assert.equal(timeline.messages.length, 2);
    assert.equal(timeline.messages[1]?.senderBotId, "qa-gemini");
    assert.ok(liveTurnId);
    assert.equal(timeline.messages[1]?.meta?.liveTurnId, liveTurnId);
    assert.ok(env.sessions.calls.length >= 2);
    for (const call of env.sessions.calls) {
      assert.equal(call.internalOrigin, "botgroup");
      assert.equal(call.hiddenAt, undefined);
    }
  } finally {
    await env.cleanup();
  }
});

test("BotGroupService 群聊跨群与全局并发设置支持持久化、热更新和边界校验", async () => {
  const env = await setupEnv(() => "配置已生效");
  try {
    const initial = await env.service.getGlobalSettings();
    assert.equal(initial.maxPerBotConcurrency, 3);
    assert.equal(initial.maxGlobalConcurrency, 8);

    const updated = await env.service.updateGlobalSettings({
      maxPerBotConcurrency: 6,
      maxGlobalConcurrency: 12,
    });
    assert.equal(updated.maxPerBotConcurrency, 6);
    assert.equal(updated.maxGlobalConcurrency, 12);
    assert.deepEqual(await env.botGroupStore.getGlobalSettings(), updated);

    await assert.rejects(
      env.service.updateGlobalSettings({ maxPerBotConcurrency: 0 }),
      (error: unknown) => (error as { code?: string }).code === "botgroup_invalid_concurrency",
    );
    await assert.rejects(
      env.service.updateGlobalSettings({ maxGlobalConcurrency: 65 }),
      (error: unknown) => (error as { code?: string }).code === "botgroup_invalid_concurrency",
    );
    await assert.rejects(
      env.service.updateGlobalSettings({ maxGlobalConcurrency: 2.5 }),
      (error: unknown) => (error as { code?: string }).code === "botgroup_invalid_concurrency",
    );
  } finally {
    await env.cleanup();
  }
});

for (const restarted of [false, true]) {
  test(`群回合失败无正文：${restarted ? "优先显示重启中断" : "展示本轮真实错误"}`, async (context) => {
    const env = await setupEnv(() => "");
    context.after(env.cleanup);
    context.mock.method(env.sessions, "waitForSessionTerminal", async (sessionId: string): Promise<RemoteSession> => {
      const session = env.sessions.getSessionById(sessionId);
      assert.ok(session);
      return { ...session, status: "failed", ...(restarted ? { interruptionReason: "gateway_restart" } : {}) };
    });
    context.mock.method(env.sessions, "listRecentSessionEvents", (sessionId: string): SessionTimelineEntry[] => [{
      message: {
        type: "session-output", sessionId, timestamp: new Date().toISOString(),
        payload: { sessionId, stream: "stderr", eventType: "error/antigravity", chunk: "CLI\n连接已中断" },
      },
    }]);
    const group = await env.service.createGroup({
      name: "失败原因测试", workspacePath: env.repoDir,
      members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
    });
    await env.service.sendGroupMessage(group.id, { content: "@lead 执行测试" });
    await env.service.waitForIdle();
    const timeline = await env.service.getTimeline(group.id);
    const reply = timeline.messages.at(-1)?.content ?? "";
    assert.match(reply, restarted ? /回复失败：网关重启中断了本轮执行/ : /回复失败：CLI 连接已中断/);
    assert.doesNotMatch(reply, /status=failed/);
  });
}

test("实时事件投影：兼容标准 session-output、session-timeline 与 approval-requested/resolved 协议", () => {
  const nowIso = "2026-12-01T12:20:00.000Z";
  const activity: BotGroupLiveMemberActivity = {
    groupId: "g1",
    botId: "rd-lead",
    botName: "架构师 Lead",
    status: "running",
    label: buildInitialLiveLabel("chat"),
    startedAt: nowIso,
    updatedAt: nowIso,
  };
  assert.equal(activity.label, "正在思考回复…");

  // 1. Codex session-output 命令步骤与流式正文
  const changedCmd = applyServerMessageToLiveActivity(
    activity,
    {
      type: "session-output",
      sessionId: "s-1",
      timestamp: nowIso,
      payload: {
        sessionId: "s-1",
        stream: "event",
        eventType: "item/started",
        jsonPayload: {
          item: {
            id: "cmd-1",
            type: "commandExecution",
            command: "/bin/bash -lc 'rg -n \"quota\" services/gateway/src'",
          },
        },
      },
    } as ServerMessage,
    "2026-12-01T12:20:05.000Z",
  );
  assert.equal(changedCmd, true);
  assert.ok(activity.label.startsWith("执行命令：rg -n"));
  assert.equal(activity.steps?.length, 1);
  assert.equal(activity.steps?.[0]?.status, "running");

  // 2. session-timeline 读文件工具项
  const changedRead = applyServerMessageToLiveActivity(
    activity,
    {
      type: "session-timeline",
      sessionId: "s-1",
      timestamp: nowIso,
      payload: {
        sessionId: "s-1",
        sequence: 2,
        items: [
          {
            itemId: "tc-read-1",
            sessionId: "s-1",
            turnId: "t-1",
            createdAt: nowIso,
            updatedAt: nowIso,
            kind: "tool-call",
            callId: "call-read-1",
            name: "read_file",
            status: "completed",
            detail: {
              type: "read",
              path: "/data/remote_vibecoding_app/services/gateway/src/console-assets/console-botgroups.js",
            },
          },
        ],
      },
    } as ServerMessage,
    "2026-12-01T12:20:08.000Z",
  );
  assert.equal(changedRead, true);
  assert.ok(activity.label.includes("read_file"));
  assert.ok(activity.label.includes("console-botgroups.js"));
  assert.equal(activity.steps?.length, 2);
  assert.equal(activity.steps?.[1]?.title, "read_file …/src/console-assets/console-botgroups.js");
  assert.equal(activity.steps?.[1]?.status, "completed");

  // 2b. item 工具调用事件与缺省语义名不再汉化为 查阅/修改/写入
  const changedItemTool = applyServerMessageToLiveActivity(
    activity,
    {
      type: "session-output",
      sessionId: "s-1",
      timestamp: nowIso,
      payload: {
        sessionId: "s-1",
        stream: "event",
        eventType: "item/completed",
        jsonPayload: {
          item: {
            id: "tool-2",
            type: "dynamicToolCall",
            name: "edit_file",
            title: "File ../../services/gateway/src/taskbot-chat-process.ts",
            status: "completed",
          },
        },
      },
    } as ServerMessage,
    "2026-12-01T12:20:09.000Z",
  );
  assert.equal(changedItemTool, true);
  assert.equal(activity.steps?.at(-1)?.title, "edit_file …/gateway/src/taskbot-chat-process.ts");
  assert.doesNotMatch(activity.label, /^(?:查阅|写入|修改|检索|访问|委派)/);

  // 3. 标准短横线 approval-requested / approval-resolved 事件提取
  const reqEv = extractApprovalEventFromServerMessage({
    type: "approval-requested",
    sessionId: "s-1",
    timestamp: nowIso,
    payload: {
      sessionId: "s-1",
      approval: {
        id: "appr-1",
        sessionId: "s-1",
        summary: "执行部署脚本",
        command: "./scripts/deploy.sh",
        createdAt: nowIso,
      },
    },
  } as unknown as ServerMessage);
  assert.equal(reqEv?.kind, "requested");
  if (reqEv?.kind === "requested") {
    assert.equal(reqEv.approval.id, "appr-1");
  }

  const resEv = extractApprovalEventFromServerMessage({
    type: "approval-resolved",
    sessionId: "s-1",
    timestamp: nowIso,
    payload: {
      sessionId: "s-1",
      approval: { id: "appr-1" },
      decision: "approved",
    },
  } as unknown as ServerMessage);
  assert.equal(resEv?.kind, "resolved");
});

test("BotGroupService.listGroups 按最新有效消息、更新与创建时间降序置顶", async () => {
  const env = await setupEnv(async () => "[PASS]");
  try {
    const groupA = await env.service.createGroup({
      name: "群A",
      workspacePath: env.repoDir,
      members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
    });
    await new Promise((r) => setTimeout(r, 15));
    const groupB = await env.service.createGroup({
      name: "群B",
      workspacePath: env.repoDir,
      members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
    });

    let list = await env.service.listGroups();
    assert.deepEqual(
      list.map((g) => g.id),
      [groupB.id, groupA.id],
      "刚新建的空群 B 应排在更早的群 A 前面",
    );

    await new Promise((r) => setTimeout(r, 15));
    await env.service.sendGroupMessage(groupA.id, { content: "群A新消息" });
    await env.service.waitForIdle();

    list = await env.service.listGroups();
    assert.deepEqual(
      list.map((g) => g.id),
      [groupA.id, groupB.id],
      "刚发过消息的群 A 应依据 lastMessageAt 置顶",
    );

    await new Promise((r) => setTimeout(r, 15));
    const groupC = await env.service.createGroup({
      name: "群C",
      workspacePath: env.repoDir,
      members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
    });
    list = await env.service.listGroups();
    assert.deepEqual(
      list.map((g) => g.id),
      [groupC.id, groupA.id, groupB.id],
      "最新新建的空群 C 应排到最前",
    );

    await new Promise((r) => setTimeout(r, 15));
    await env.service.updateGroup(groupB.id, { description: "更新群介绍" });
    list = await env.service.listGroups();
    assert.deepEqual(
      list.map((g) => g.id),
      [groupB.id, groupC.id, groupA.id],
      "更新配置后 updatedAt 最新的群 B 应置顶",
    );
  } finally {
    await env.cleanup();
  }
});

function makeTokenUsageEntry(
  seq: number,
  tokenUsage: Record<string, unknown>,
): SessionTimelineEntry {
  return {
    seq,
    message: {
      type: "session-output",
      sessionId: "mock-sess",
      payload: {
        sessionId: "mock-sess",
        eventType: "thread/tokenUsage/updated",
        jsonPayload: { tokenUsage },
      },
    } as ServerMessage,
  };
}

test("extractBotTurnUsage 精确提取首轮、复用会话增量及滑窗截断兜底用量", () => {
  // 1. 新会话首轮：直接提取 total + turnSpeed
  const firstTurn = extractBotTurnUsage({
    sessionId: "mock-sess",
    reusedSession: false,
    priorEvents: [],
    turnEvents: [
      makeTokenUsageEntry(1, {
        total: {
          inputTokens: 1200,
          cachedInputTokens: 300,
          outputTokens: 240,
          totalTokens: 1440,
        },
        turnSpeed: {
          outputTokens: 240,
          generationMs: 4000,
          tokensPerSecond: 60,
        },
      }),
    ],
    turnDurationMs: 5000,
  });
  assert.deepEqual(firstTurn, {
    inputTokens: 1200,
    cachedInputTokens: 300,
    outputTokens: 240,
    totalTokens: 1440,
    durationMs: 4000,
    tokensPerSecond: 60,
  });

  // 2. 复用会话次轮：扣除 before 基线并按耗时兜底 tok/s，绝不泄露累计值
  const reusedTurn = extractBotTurnUsage({
    sessionId: "mock-sess",
    reusedSession: true,
    priorEvents: [
      makeTokenUsageEntry(1, {
        total: {
          inputTokens: 1200,
          cachedInputTokens: 300,
          outputTokens: 240,
          totalTokens: 1440,
        },
      }),
    ],
    turnEvents: [
      makeTokenUsageEntry(2, {
        total: {
          inputTokens: 2000,
          cachedInputTokens: 500,
          outputTokens: 360,
          totalTokens: 2360,
        },
        last: {
          inputTokens: 800,
          cachedInputTokens: 200,
          outputTokens: 120,
          totalTokens: 920,
        },
      }),
    ],
    turnDurationMs: 3000,
  });
  assert.deepEqual(reusedTurn, {
    inputTokens: 800,
    cachedInputTokens: 200,
    outputTokens: 120,
    totalTokens: 920,
    durationMs: 3000,
    tokensPerSecond: 40,
  });

  // 3. 复用会话且 >500 事件截断丢失 before 基线：优先采用单轮 last，无 last 时返回 undefined
  const truncatedWithLast = extractBotTurnUsage({
    sessionId: "mock-sess",
    reusedSession: true,
    priorEvents: [],
    turnEvents: [
      makeTokenUsageEntry(600, {
        total: {
          inputTokens: 9000,
          outputTokens: 1000,
          totalTokens: 10000,
        },
        last: {
          inputTokens: 500,
          cachedInputTokens: 100,
          outputTokens: 150,
          totalTokens: 650,
        },
      }),
    ],
    turnDurationMs: 1500,
  });
  assert.deepEqual(truncatedWithLast, {
    inputTokens: 500,
    cachedInputTokens: 100,
    outputTokens: 150,
    totalTokens: 650,
    durationMs: 1500,
    tokensPerSecond: 100,
  });

  const truncatedWithoutLast = extractBotTurnUsage({
    sessionId: "mock-sess",
    reusedSession: true,
    priorEvents: [],
    turnEvents: [
      makeTokenUsageEntry(601, {
        total: {
          inputTokens: 9000,
          outputTokens: 1000,
          totalTokens: 10000,
        },
      }),
    ],
    turnDurationMs: 1500,
  });
  assert.equal(truncatedWithoutLast, undefined);
});

test("resolveBotEffectiveReasoningEffort 按会话终态 -> 成员显式 -> 模型 defaultEffort 优先级解析且拒绝模糊 default", () => {
  // 1. 会话终态生效值优先
  assert.equal(
    resolveBotEffectiveReasoningEffort({
      sessionEffort: "xhigh",
      botEffort: "low",
      provider: "codex",
      model: "gpt-6-sol",
    }),
    "xhigh",
  );
  // 2. 忽略模糊 "default"，回退成员显式或模型 defaultEffort
  assert.equal(
    resolveBotEffectiveReasoningEffort({
      sessionEffort: "default",
      botEffort: "high",
      provider: "codex",
      model: "gpt-6-sol",
    }),
    "high",
  );
  assert.equal(
    resolveBotEffectiveReasoningEffort({
      sessionEffort: "default",
      botEffort: "default",
      provider: "claude-code",
      model: "claude-opus-4-6",
    }),
    "high",
  );
  // 3. 无推理档位模型（efforts 为空）返回 undefined
  assert.equal(
    resolveBotEffectiveReasoningEffort({
      provider: "claude-code",
      model: "claude-haiku-4-5",
    }),
    undefined,
  );
});

test("BotGroupService buildPublicView 与发言落盘保留真实模型及推理强度快照且不受后续改配污染", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-effort-"));
  try {
    const taskBotStore = new TaskBotStore(dataDir);
    const groupStore = new BotGroupStore(dataDir);
    await taskBotStore.ensureRoot();
    await groupStore.ensureRoot();

    const { bot: leadBot } = await taskBotStore.createBot({
      name: "Lead",
      provider: "claude-code",
      model: "claude-opus-4-6",
      // 未显式配置 reasoningEffort，应按内置策略解析为 defaultEffort="high"
    });
    const { bot: haikuBot } = await taskBotStore.createBot({
      name: "FastDev",
      provider: "claude-code",
      model: "claude-haiku-4-5",
      // efforts 为空，不应返回或落盘推理档位
    });

    const sessions = new MockGroupSessionManager((input, sessionId) => {
      const sess = sessions.getSessionById(sessionId);
      if (sess) {
        const rc = (input as { runtimeConfig?: { model?: string; reasoningEffort?: string } }).runtimeConfig;
        if (rc?.model) sess.modelOverride = rc.model;
        if (rc?.reasoningEffort) sess.reasoningEffort = rc.reasoningEffort as RemoteSession["reasoningEffort"];
      }
      return "收到，已完成分析。";
    });

    const service = new BotGroupService({
      store: groupStore,
      taskBotStore,
      sessions,
    });
    const group = await service.createGroup({
      name: "快照测试群",
      members: [
        { botId: leadBot.id, role: "lead", handle: "pm", focus: "规划" },
        { botId: haikuBot.id, role: "dev", handle: "dev", focus: "实现" },
      ],
    });

    // 1. 公开视图实时透出解析后的成员推理强度
    const view1 = await service.getGroup(group.id);
    const pmView1 = view1.members.find((m) => m.botId === leadBot.id);
    const devView1 = view1.members.find((m) => m.botId === haikuBot.id);
    assert.equal(pmView1?.reasoningEffort, "high");
    assert.equal(devView1?.reasoningEffort, undefined);

    // 2. 发起首轮对话并等待落盘
    await service.sendGroupMessage(group.id, { content: "@pm 请评估" });
    await service.waitForIdle();

    const timeline1 = await service.getTimeline(group.id, { limit: 20 });
    const firstBotMsg = timeline1.messages.find((m) => m.senderBotId === leadBot.id);
    assert.ok(firstBotMsg);
    assert.equal(firstBotMsg.senderModel, "claude-opus-4-6");
    assert.equal(firstBotMsg.senderReasoningEffort, "high");

    // 3. 修改成员模型与推理强度后，再发第二轮消息；旧消息保持届时快照不漂移
    await taskBotStore.updateBot(leadBot.id, {
      model: "claude-opus-4-7",
      reasoningEffort: "max",
    });
    const view2 = await service.getGroup(group.id);
    assert.equal(view2.members.find((m) => m.botId === leadBot.id)?.reasoningEffort, "max");

    await service.sendGroupMessage(group.id, { content: "@pm 再次确认" });
    await service.waitForIdle();

    const timeline2 = await service.getTimeline(group.id, { limit: 20 });
    const leadMsgs = timeline2.messages.filter((m) => m.senderBotId === leadBot.id);
    assert.equal(leadMsgs.length, 2);
    assert.equal(leadMsgs[0]!.senderModel, "claude-opus-4-6");
    assert.equal(leadMsgs[0]!.senderReasoningEffort, "high");
    assert.equal(leadMsgs[1]!.senderModel, "claude-opus-4-7");
    assert.equal(leadMsgs[1]!.senderReasoningEffort, "max");

    // 4. 无推理档位模型发言时不落盘 senderReasoningEffort
    await service.sendGroupMessage(group.id, { content: "@dev 请执行" });
    await service.waitForIdle();
    const timeline3 = await service.getTimeline(group.id, { limit: 20 });
    const devMsg = timeline3.messages.find((m) => m.senderBotId === haikuBot.id);
    assert.ok(devMsg);
    assert.equal(devMsg.senderModel, "claude-haiku-4-5");
    assert.equal(devMsg.senderReasoningEffort, undefined);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("BotGroupService 群列表与群摘要接口稳定返回 pendingAsk 与单行截断 pendingAskQuestion，且抗中间消息干扰", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-pending-ask-"));
  let service: BotGroupService | undefined;
  try {
    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const { bot: pmBot } = await taskBotStore.createBot({
      name: "产品经理",
      provider: "claude-code",
      model: "claude-sonnet-4-6",
    });
    const { bot: devBot } = await taskBotStore.createBot({
      name: "后端研发",
      provider: "codex",
      model: "gpt-5.3-codex",
    });

    const groupStore = new BotGroupStore(dataDir);
    await groupStore.ensureRoot();
    const sessions = new MockGroupSessionManager(async () => "[PASS]");
    service = new BotGroupService({ store: groupStore, taskBotStore, sessions });

    const group = await service.createGroup({
      name: "拍板状态透出测试群",
      members: [
        { botId: pmBot.id, role: "lead", handle: "pm" },
        { botId: devBot.id, role: "dev", handle: "backend" },
      ],
    });

    // 1. 初始无待拍板：listGroups / getGroup / getWidgetGroupSnapshots 均明确返回 pendingAsk=false
    const initList = await service.listGroups();
    assert.equal(initList[0]?.stats.pendingAsk, false);
    assert.equal(initList[0]?.stats.pendingAskQuestion, undefined);
    const initSnapshots = await service.getWidgetGroupSnapshots();
    assert.equal(initSnapshots[0]?.pendingAsk, false);
    assert.equal(initSnapshots[0]?.pendingAskQuestion, undefined);

    // 2. Bot 发出带换行与超长文本的 askUser 后，再夹杂系统消息、过程播报和补充说明
    const askMsg = await groupStore.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: pmBot.id,
      senderName: pmBot.name,
      senderRole: "lead",
      kind: "chat",
      content: "已整理三套方案，请确认。",
      meta: {
        askUser: true,
        askUserQuestion: `请管理员拍板选型：\n方案一：立即上线\n方案二：灰度验证\n${"细节说明".repeat(35)}`,
        askUserOptions: ["方案一：立即上线", "方案二：灰度验证"],
      },
    });
    await groupStore.appendMessage(group.id, {
      senderType: "system",
      senderName: "系统",
      kind: "system_notice",
      content: "Gateway 已完成热更新",
    });
    await groupStore.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: devBot.id,
      senderName: devBot.name,
      senderRole: "dev",
      kind: "bot_progress",
      content: "正在等待管理员确认…",
    });
    await groupStore.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: devBot.id,
      senderName: devBot.name,
      senderRole: "dev",
      kind: "chat",
      content: "补充：两套方案后端接口均已兼容。",
    });

    const pendingList = await service.listGroups();
    const pendingView = await service.getGroup(group.id);
    const pendingSnapshots = await service.getWidgetGroupSnapshots();

    for (const stats of [pendingList[0]?.stats, pendingView?.stats]) {
      assert.equal(stats?.pendingAsk, true);
      assert.equal(stats?.pendingAskCount, 1);
      assert.equal(stats?.pendingAsks.length, 1);
      assert.ok(stats?.pendingAskQuestion);
      assert.equal(stats.pendingAskQuestion.includes("\n"), false);
      assert.ok(stats.pendingAskQuestion.startsWith("请管理员拍板选型： 方案一：立即上线"));
      assert.ok(stats.pendingAskQuestion.endsWith("…"));
      assert.ok([...stats.pendingAskQuestion].length <= 121);
    }
    assert.equal(pendingSnapshots[0]?.pendingAsk, true);
    assert.equal(pendingSnapshots[0]?.pendingAskQuestion, pendingView?.stats.pendingAskQuestion);

    // 3. 发送无关普通消息不清空 pendingAsk；定向拍板 replyToAskSeq 后精确清除
    await service.sendGroupMessage(group.id, {
      content: "顺便问下你们的日志路径在哪？",
    });
    await service.waitForIdle();
    assert.equal((await service.getGroup(group.id))?.stats.pendingAsk, true);

    await service.sendGroupMessage(group.id, {
      content: "先按方案二灰度验证两天",
      replyToAskSeq: askMsg.seq,
    });
    await service.waitForIdle();

    const clearedList = await service.listGroups();
    const clearedView = await service.getGroup(group.id);
    const clearedSnapshots = await service.getWidgetGroupSnapshots();
    assert.equal(clearedList[0]?.stats.pendingAsk, false);
    assert.equal(clearedList[0]?.stats.pendingAskCount, 0);
    assert.deepEqual(clearedList[0]?.stats.pendingAsks, []);
    assert.equal(clearedList[0]?.stats.pendingAskQuestion, undefined);
    assert.equal(clearedView?.stats.pendingAsk, false);
    assert.equal(clearedView?.stats.pendingAskQuestion, undefined);
    assert.equal(clearedSnapshots[0]?.pendingAsk, false);
    assert.equal(clearedSnapshots[0]?.pendingAskQuestion, undefined);
  } finally {
    service?.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("BotGroupService 发送群消息未传 senderName 时自动读取账号昵称兜底", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-sender-"));
  const workspaceDir = path.join(dataDir, "workspace");
  await fs.mkdir(workspaceDir, { recursive: true });

  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  const groupStore = new BotGroupStore(dataDir);
  await groupStore.ensureRoot();
  const sessions = new MockGroupSessionManager(() => "收到");

  let activeDisplayName = " 产品大总管 ";
  const service = new BotGroupService({
    store: groupStore,
    taskBotStore,
    sessions,
    resolveDefaultSenderName: () => activeDisplayName,
    validateWorkspacePath: () => undefined,
  });

  try {
    await taskBotStore.createBot({
      id: "lead-sender-test",
      name: "Lead",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: workspaceDir,
    });
    const group = await service.createGroup({
      name: "昵称联动群",
      workspacePath: workspaceDir,
      members: [{ botId: "lead-sender-test", role: "lead", handle: "lead" }],
    });

    const first = await service.sendGroupMessage(group.id, {
      content: "@lead 看下接口",
      mentions: ["lead-sender-test"],
    });
    assert.equal(first.userMessage.senderName, "产品大总管");

    activeDisplayName = "   ";
    const second = await service.sendGroupMessage(group.id, {
      content: "再确认一遍",
      mentions: ["lead-sender-test"],
    });
    assert.equal(second.userMessage.senderName, "管理员");

    const explicit = await service.sendGroupMessage(group.id, {
      content: "外部指定发送者",
      senderName: "外聘评审",
      mentions: ["lead-sender-test"],
    });
    assert.equal(explicit.userMessage.senderName, "外聘评审");
    await service.waitForIdle();
  } finally {
    service?.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("BotGroupService.listGroups 消除跨群与跨成员 N+1 读取并保持成员视图与排序一致", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-nplus1-"));
  const workspaceDir = path.join(dataDir, "workspace");
  await fs.mkdir(workspaceDir, { recursive: true });

  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  const groupStore = new BotGroupStore(dataDir);
  await groupStore.ensureRoot();
  const sessions = new MockGroupSessionManager(() => "收到");

  const service = new BotGroupService({
    store: groupStore,
    taskBotStore,
    sessions,
    validateWorkspacePath: () => undefined,
  });

  try {
    await taskBotStore.createBot({
      id: "lead-shared",
      name: "Shared Lead",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: workspaceDir,
    });
    await taskBotStore.createBot({
      id: "dev-shared",
      name: "Shared Dev",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: workspaceDir,
    });
    await taskBotStore.createBot({
      id: "ops-shared",
      name: "Shared Ops",
      provider: "codex",
      model: "gpt-5.4-mini",
      workspacePath: workspaceDir,
    });
    await taskBotStore.createBot({
      id: "ghost-bot",
      name: "Ghost",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: workspaceDir,
    });

    const g1 = await service.createGroup({
      name: "群一",
      workspacePath: workspaceDir,
      members: [
        { botId: "lead-shared", role: "lead", handle: "lead" },
        { botId: "dev-shared", role: "dev", handle: "dev" },
        { botId: "ops-shared", role: "ops", handle: "ops" },
      ],
    });
    const g2 = await service.createGroup({
      name: "群二",
      workspacePath: workspaceDir,
      members: [
        { botId: "lead-shared", role: "lead", handle: "lead" },
        { botId: "dev-shared", role: "dev", handle: "dev" },
        { botId: "ghost-bot", role: "reviewer", handle: "ghost" },
      ],
    });
    const g3 = await service.createGroup({
      name: "群三",
      workspacePath: workspaceDir,
      members: [
        { botId: "lead-shared", role: "lead", handle: "lead" },
        { botId: "ops-shared", role: "ops", handle: "ops" },
      ],
    });

    // 删除 ghost-bot 验证缺失成员降级展示且不影响共享读取去重
    await taskBotStore.deleteBot("ghost-bot");

    const getBotCalls = new Map<string, number>();
    const origGetBot = taskBotStore.getBot.bind(taskBotStore);
    taskBotStore.getBot = async (botId: string) => {
      getBotCalls.set(botId, (getBotCalls.get(botId) ?? 0) + 1);
      return origGetBot(botId);
    };

    const views = await service.listGroups();
    assert.equal(views.length, 3);

    // 3 个群共 8 个成员引用，去重后仅 4 个唯一 botId，每个 botId 只读 1 次
    assert.equal(getBotCalls.get("lead-shared"), 1);
    assert.equal(getBotCalls.get("dev-shared"), 1);
    assert.equal(getBotCalls.get("ops-shared"), 1);
    assert.equal(getBotCalls.get("ghost-bot"), 1);

    const view1 = views.find((v) => v.id === g1.id);
    const view2 = views.find((v) => v.id === g2.id);
    const view3 = views.find((v) => v.id === g3.id);
    assert.ok(view1 && view2 && view3);
    assert.deepEqual(view1.members.map((m) => m.botId), ["lead-shared", "dev-shared", "ops-shared"]);
    assert.equal(view1.diversityHint, undefined, "含异构模型可改文件成员时不应误报 diversityHint");
    assert.ok(view2.diversityHint, "群负责人与全部可用可改文件成员同模型时应保留 diversityHint");
    assert.equal(view2.members[2]?.available, false);
    assert.equal(view2.members[2]?.unavailableReason, "关联的智能体已被删除");
    assert.equal(view3.members.length, 2);

    // 单群 getGroup 同样正确保持成员顺序
    getBotCalls.clear();
    const single = await service.getGroup(g1.id);
    assert.deepEqual(single?.members.map((m) => m.botId), ["lead-shared", "dev-shared", "ops-shared"]);
    assert.equal(getBotCalls.get("lead-shared"), 1);
    assert.equal(getBotCalls.get("dev-shared"), 1);
    assert.equal(getBotCalls.get("ops-shared"), 1);
  } finally {
    service?.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("GroupWorkspaceWriteLock 同群共享、跨群 FIFO 互斥且支持 AbortSignal 取消不泄漏计数", async () => {
  const lock = new GroupWorkspaceWriteLock();
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-wlock-"));
  try {
    const dirA = baseDir;
    const dirASlash = path.join(baseDir, ".", "sub", "..");

    // 1. 同群并发写共享放行（含路径规范化一致）
    const relA1 = await lock.acquire({ workspacePath: dirA, groupId: "grp-a" });
    const relA2 = await lock.acquire({ workspacePath: dirASlash, groupId: "grp-a" });
    assert.deepEqual(lock.inspect(dirA), { ownerGroupId: "grp-a", holders: 2, queueLength: 0 });

    // 2. 不同群互斥排队 + AbortSignal 取消不泄漏计数
    const order: string[] = [];
    const abortB = new AbortController();
    const waitB = lock.acquire({ workspacePath: dirA, groupId: "grp-b", abortSignal: abortB.signal });
    const waitC1 = lock.acquire({ workspacePath: dirA, groupId: "grp-c" }).then((rel) => {
      order.push("c1");
      return rel;
    });
    const waitC2 = lock.acquire({ workspacePath: dirA, groupId: "grp-c" }).then((rel) => {
      order.push("c2");
      return rel;
    });
    assert.deepEqual(lock.inspect(dirA), { ownerGroupId: "grp-a", holders: 2, queueLength: 3 });

    abortB.abort();
    await assert.rejects(waitB, (err: unknown) => err instanceof WorkspaceWriteLockAbortedError);
    assert.deepEqual(lock.inspect(dirA), { ownerGroupId: "grp-a", holders: 2, queueLength: 2 });

    // 已中止信号直接拒收且不入队
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      lock.acquire({ workspacePath: dirA, groupId: "grp-d", abortSignal: preAborted.signal }),
      (err: unknown) => err instanceof WorkspaceWriteLockAbortedError,
    );
    assert.deepEqual(lock.inspect(dirA), { ownerGroupId: "grp-a", holders: 2, queueLength: 2 });

    // 3. 群 A 全部释放后，按 FIFO 同时放行队列首位群 C 的两个并发成员
    relA1();
    relA1(); // 幂等重复释放不破坏计数
    assert.deepEqual(lock.inspect(dirA), { ownerGroupId: "grp-a", holders: 1, queueLength: 2 });
    relA2();

    const [relC1, relC2] = await Promise.all([waitC1, waitC2]);
    assert.deepEqual(order, ["c1", "c2"]);
    assert.deepEqual(lock.inspect(dirA), { ownerGroupId: "grp-c", holders: 2, queueLength: 0 });

    relC1();
    relC2();
    assert.equal(lock.inspect(dirA), undefined);
    assert.equal(lock.activeDirectoryCount, 0);
  } finally {
    await fs.rm(baseDir, { recursive: true, force: true });
  }
});

test("BotGroupService 放开同 Bot 跨群并行并同时受单 Bot 3 与全局 4 并发上限兜底", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-crossgroup-"));
  const repoDir = path.join(dataDir, "repo");
  await fs.mkdir(repoDir, { recursive: true });

  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  const groupStore = new BotGroupStore(dataDir);
  await groupStore.ensureRoot();

  let activeSessions = 0;
  let maxConcurrentSessions = 0;
  const startedWorkspaces = new Set<string>();
  const releaseCallbacks: Array<() => void> = [];
  let twoReachedResolve!: () => void;
  const twoReached = new Promise<void>((resolve) => {
    twoReachedResolve = resolve;
  });

  const sessions = new MockGroupSessionManager(async (input) => {
    activeSessions += 1;
    maxConcurrentSessions = Math.max(maxConcurrentSessions, activeSessions);
    startedWorkspaces.add(input.workspacePath);
    if (activeSessions >= 2) {
      twoReachedResolve();
    }
    await new Promise<void>((resolve) => {
      releaseCallbacks.push(resolve);
    });
    activeSessions -= 1;
    return "并行完成";
  });

  const service = new BotGroupService({
    store: groupStore,
    taskBotStore,
    sessions,
    validateWorkspacePath: () => undefined,
    ensureWorktree: async ({ groupId }) => {
      const wtDir = path.join(dataDir, "worktrees", groupId);
      await fs.mkdir(wtDir, { recursive: true });
      return { workspacePath: wtDir, usedWorktree: true, gitBranch: `botgroup/${groupId}` };
    },
  });

  try {
    await taskBotStore.createBot({
      id: "lead-bot",
      name: "Lead",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: repoDir,
    });
    await taskBotStore.createBot({
      id: "shared-dev",
      name: "Shared Dev",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: repoDir,
    });

    // 创建 6 个隔离群共用同一个 shared-dev
    const groups = [];
    for (let i = 1; i <= 6; i += 1) {
      groups.push(
        await service.createGroup({
          id: `iso-grp-${i}`,
          name: `隔离群${i}`,
          workspacePath: repoDir,
          worktreeMode: "isolated",
          orchestration: { autonomousEnabled: false },
          members: [
            { botId: "lead-bot", role: "lead", handle: "lead" },
            { botId: "shared-dev", role: "dev", handle: "dev" },
          ],
        }),
      );
    }

    await Promise.all(
      groups.map((g) =>
        service.sendGroupMessage(g.id, {
          content: "@dev 执行任务",
          mentions: ["shared-dev"],
        }),
      ),
    );

    await twoReached;
    // 放轮询微任务让并发稳态达到单 Bot 默认上限 3（全局默认上限为 8）。
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(maxConcurrentSessions >= 2, "同一 Bot 在不同隔离群应可真正并行");
    assert.equal(maxConcurrentSessions, 3, "同一 Bot 跨群并发应严格受默认 3 上限控制");

    // 释放所有在途与排队任务（共 6 个回合，同一成员最多 3 个在途）
    let releasedCount = 0;
    while (releasedCount < 6) {
      const cb = releaseCallbacks.shift();
      if (cb) {
        cb();
        releasedCount += 1;
      } else {
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    await service.waitForIdle();
    assert.equal(startedWorkspaces.size, 6);
  } finally {
    while (releaseCallbacks.length > 0) {
      releaseCallbacks.shift()?.();
    }
    service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("BotGroupService 同群双研发共享同目录并行、跨 direct 群同目录互斥且支持中断退队", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-directlock-"));
  const sharedDirectRepo = path.join(dataDir, "shared-direct-repo");
  await fs.mkdir(sharedDirectRepo, { recursive: true });

  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  const groupStore = new BotGroupStore(dataDir);
  await groupStore.ensureRoot();

  const events: string[] = [];
  let activeInGroupA = 0;
  let maxActiveInGroupA = 0;
  const gateByTitle = new Map<string, () => void>();
  let groupABothActiveResolve!: () => void;
  const groupABothActive = new Promise<void>((resolve) => {
    groupABothActiveResolve = resolve;
  });

  const sessions = new MockGroupSessionManager(async (input) => {
    events.push(`start:${input.title}`);
    if (input.title.includes("直连群A")) {
      activeInGroupA += 1;
      maxActiveInGroupA = Math.max(maxActiveInGroupA, activeInGroupA);
      if (activeInGroupA === 2) {
        groupABothActiveResolve();
      }
    }
    await new Promise<void>((resolve) => {
      gateByTitle.set(input.title, resolve);
    });
    if (input.title.includes("直连群A")) {
      activeInGroupA -= 1;
    }
    events.push(`end:${input.title}`);
    return "完成";
  });

  const service = new BotGroupService({
    store: groupStore,
    taskBotStore,
    sessions,
    validateWorkspacePath: () => undefined,
  });

  try {
    await taskBotStore.createBot({
      id: "lead-bot",
      name: "PM",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: sharedDirectRepo,
    });
    await taskBotStore.createBot({
      id: "fe-dev",
      name: "Frontend",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: sharedDirectRepo,
    });
    await taskBotStore.createBot({
      id: "be-dev",
      name: "Backend",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: sharedDirectRepo,
    });

    const grpA = await service.createGroup({
      id: "direct-a",
      name: "直连群A",
      workspacePath: sharedDirectRepo,
      worktreeMode: "direct",
      orchestration: { autonomousEnabled: false },
      members: [
        { botId: "lead-bot", role: "lead", handle: "pm" },
        { botId: "fe-dev", role: "dev", handle: "fe" },
        { botId: "be-dev", role: "dev", handle: "be" },
      ],
    });
    const grpB = await service.createGroup({
      id: "direct-b",
      name: "直连群B",
      workspacePath: sharedDirectRepo,
      worktreeMode: "direct",
      orchestration: { autonomousEnabled: false },
      members: [
        { botId: "lead-bot", role: "lead", handle: "pm" },
        { botId: "be-dev", role: "dev", handle: "be" },
      ],
    });
    const grpC = await service.createGroup({
      id: "direct-c",
      name: "直连群C",
      workspacePath: sharedDirectRepo,
      worktreeMode: "direct",
      orchestration: { autonomousEnabled: false },
      members: [
        { botId: "lead-bot", role: "lead", handle: "pm" },
        { botId: "fe-dev", role: "dev", handle: "fe" },
      ],
    });

    // 1. 群 A 同时触发两位 dev（Frontend & Backend）：同群写共享放行并行
    await service.sendGroupMessage(grpA.id, {
      content: "@fe @be 并行开发",
      mentions: ["fe-dev", "be-dev"],
    });
    await groupABothActive;
    assert.equal(maxActiveInGroupA, 2, "同群两位研发成员必须在同一目录共享并行");

    // 2. 群 B 与群 C 的研发先后请求同一物理目录：必须互斥排队
    await service.sendGroupMessage(grpB.id, {
      content: "@be 修改同目录",
      mentions: ["be-dev"],
    });
    await service.sendGroupMessage(grpC.id, {
      content: "@fe 修改同目录",
      mentions: ["fe-dev"],
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      events.some((e) => e.includes("直连群B") || e.includes("直连群C")),
      false,
      "群 A 持有目录写锁期间，群 B / 群 C 研发不得提前启动",
    );

    // 3. 中断排队中的群 B：群 B 不启动会话且不阻塞群 C 后续接管
    await service.interruptGroup(grpB.id);

    // 释放群 A 两个并发研发
    gateByTitle.get("[群协作] 直连群A · Frontend")?.();
    gateByTitle.get("[群协作] 直连群A · Backend")?.();

    // 等待群 C 启动并放行
    while (!gateByTitle.has("[群协作] 直连群C · Frontend")) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(events.some((e) => e.includes("直连群B")), false, "已中断的群 B 不应启动会话");
    gateByTitle.get("[群协作] 直连群C · Frontend")?.();

    await service.waitForIdle();
  } finally {
    for (const release of gateByTitle.values()) release();
    service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("BotGroupService 严格在跨群物理目录写锁内部抓取 captureGitWriteSnapshot 防止跨群 gitChanges 串账", async () => {
  const execFileAsync = promisify(execFile);
  const runGit = async (args: string[], cwd: string) => {
    await execFileAsync("git", args, { cwd });
  };

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-snapshot-order-"));
  const repoDir = path.join(dataDir, "repo");
  await fs.mkdir(repoDir, { recursive: true });

  await runGit(["init"], repoDir);
  await runGit(["config", "user.name", "Test"], repoDir);
  await runGit(["config", "user.email", "test@example.com"], repoDir);
  await fs.writeFile(path.join(repoDir, "README.md"), "init\n", "utf8");
  await runGit(["add", "README.md"], repoDir);
  await runGit(["commit", "-m", "init"], repoDir);

  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  const groupStore = new BotGroupStore(dataDir);
  await groupStore.ensureRoot();

  let releaseGroupA!: () => void;
  let groupAEnteredResolve!: () => void;
  const groupAEntered = new Promise<void>((resolve) => {
    groupAEnteredResolve = resolve;
  });

  const sessions = new MockGroupSessionManager(async (input) => {
    if (input.title.includes("快照群A")) {
      groupAEnteredResolve();
      await new Promise<void>((resolve) => {
        releaseGroupA = resolve;
      });
      await fs.writeFile(path.join(repoDir, "group-a.txt"), "from group A\n", "utf8");
      await runGit(["add", "group-a.txt"], repoDir);
      await runGit(["commit", "-m", "group A commit"], repoDir);
      return "群A改动完成";
    }
    await fs.writeFile(path.join(repoDir, "group-b.txt"), "from group B\n", "utf8");
    return "群B改动完成";
  });

  const service = new BotGroupService({
    store: groupStore,
    taskBotStore,
    sessions,
    validateWorkspacePath: () => undefined,
  });

  try {
    await taskBotStore.createBot({
      id: "lead-bot",
      name: "Lead",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: repoDir,
    });
    await taskBotStore.createBot({
      id: "dev-a",
      name: "DevA",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: repoDir,
    });
    await taskBotStore.createBot({
      id: "dev-b",
      name: "DevB",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: repoDir,
    });

    const grpA = await service.createGroup({
      id: "snap-a",
      name: "快照群A",
      workspacePath: repoDir,
      worktreeMode: "direct",
      orchestration: { autonomousEnabled: false },
      members: [
        { botId: "lead-bot", role: "lead", handle: "lead" },
        { botId: "dev-a", role: "dev", handle: "dev" },
      ],
    });
    const grpB = await service.createGroup({
      id: "snap-b",
      name: "快照群B",
      workspacePath: repoDir,
      worktreeMode: "direct",
      orchestration: { autonomousEnabled: false },
      members: [
        { botId: "lead-bot", role: "lead", handle: "lead" },
        { botId: "dev-b", role: "dev", handle: "dev" },
      ],
    });

    await service.sendGroupMessage(grpA.id, { content: "@dev 写 A", mentions: ["dev-a"] });
    await groupAEntered;
    // 群 B 在群 A 持有写锁期间排队等待，且随后群 A 会提交 group-a.txt
    await service.sendGroupMessage(grpB.id, { content: "@dev 写 B", mentions: ["dev-b"] });
    await new Promise((r) => setTimeout(r, 30));

    releaseGroupA();
    await service.waitForIdle();

    const tlA = await service.getTimeline(grpA.id, { limit: 10 });
    const tlB = await service.getTimeline(grpB.id, { limit: 10 });
    const msgA = tlA.messages.find((m) => m.senderType === "bot");
    const msgB = tlB.messages.find((m) => m.senderType === "bot");
    assert.deepEqual(msgA?.meta?.gitChanges?.files.map((f) => f.path), ["group-a.txt"]);
    // 群 B 的快照在获取目录写锁后才抓取，因此不会误把群 A 的提交记入群 B
    assert.deepEqual(msgB?.meta?.gitChanges?.files.map((f) => f.path), ["group-b.txt"]);
  } finally {
    releaseGroupA?.();
    service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("群回合仅产出 commentary 且以 failed/cancelled 终态结束时按失败处理而不误把旁白当终答", async (context) => {
  for (const terminalStatus of ["failed", "cancelled"] as const) {
    const env = await setupEnv(() => "");
    context.after(env.cleanup);
    context.mock.method(env.sessions, "waitForSessionTerminal", async (sessionId: string): Promise<RemoteSession> => {
      const session = env.sessions.getSessionById(sessionId);
      assert.ok(session);
      return { ...session, status: terminalStatus };
    });
    context.mock.method(env.sessions, "listRecentSessionEvents", (sessionId: string): SessionTimelineEntry[] => [{
      seq: 1,
      message: {
        type: "session-output",
        sessionId,
        timestamp: new Date().toISOString(),
        payload: {
          sessionId,
          eventType: "item/completed",
          jsonPayload: {
            item: { type: "agentMessage", phase: "commentary", text: "先查看配置文件…" },
          },
        },
      },
    } as unknown as SessionTimelineEntry]);

    const group = await env.service.createGroup({
      name: `commentary-${terminalStatus}`,
      workspacePath: env.repoDir,
      members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
    });
    await env.service.sendGroupMessage(group.id, { content: "@lead 检查配置" });
    await env.service.waitForIdle();

    const timeline = await env.service.getTimeline(group.id);
    const last = timeline.messages.at(-1);
    assert.equal(last?.senderType, "system");
    assert.equal(last?.kind, "stage_event");
    assert.match(last?.content ?? "", terminalStatus === "failed" ? /执行失败（status=failed）/ : /本轮执行被中断且未产出回复/);
    assert.doesNotMatch(last?.content ?? "", /先查看配置文件/);
  }
});

test("群回合携带 final_answer 但以 failed/cancelled 终态结束时显式落盘中断标记与失败状态", async (context) => {
  for (const terminalStatus of ["failed", "cancelled"] as const) {
    const env = await setupEnv(() => "");
    context.after(env.cleanup);
    context.mock.method(env.sessions, "waitForSessionTerminal", async (sessionId: string): Promise<RemoteSession> => {
      const session = env.sessions.getSessionById(sessionId);
      assert.ok(session);
      return { ...session, status: terminalStatus };
    });
    context.mock.method(env.sessions, "listRecentSessionEvents", (sessionId: string): SessionTimelineEntry[] => [
      {
        seq: 1,
        message: {
          type: "session-output",
          sessionId,
          timestamp: new Date().toISOString(),
          payload: {
            sessionId,
            eventType: "item/completed",
            jsonPayload: {
              item: { type: "agentMessage", phase: "final_answer", text: "已完成前半段分析。" },
            },
          },
        },
      } as unknown as SessionTimelineEntry,
      {
        seq: 2,
        message: {
          type: "session-output",
          sessionId,
          timestamp: new Date().toISOString(),
          payload: {
            sessionId,
            stream: "stderr",
            eventType: "error/antigravity",
            chunk: "上游连接超时",
          },
        },
      } as unknown as SessionTimelineEntry,
    ]);

    const group = await env.service.createGroup({
      name: `interrupted-${terminalStatus}`,
      workspacePath: env.repoDir,
      members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
    });
    await env.service.sendGroupMessage(group.id, { content: "@lead 执行分析" });
    await env.service.waitForIdle();

    const timeline = await env.service.getTimeline(group.id);
    const botMsg = timeline.messages.find((m) => m.senderBotId === "lead-claude");
    assert.ok(botMsg);
    assert.equal(botMsg.meta?.interrupted, true);
    assert.equal(botMsg.meta?.terminalStatus, terminalStatus);
    assert.equal(botMsg.meta?.failureReason, "上游连接超时");
    assert.match(botMsg.content, /已完成前半段分析。/);
    assert.match(botMsg.content, /本轮底层执行已中断/);
    assert.ok(env.pushes.includes(group.id + ":failed"));
    assert.ok(!env.pushes.includes(group.id + ":completed"));
  }
});

test("成员退场先于投递空闲时补发一次完成，续跑、待拍板和失败时不补发", async (t) => {
  const env = await setupEnv(() => "[PASS]");
  const service = env.service;
  const delivery = service["deliveryCoordinator"];
  const id = "push-window";
  let busy = true;
  t.mock.method(delivery, "isGroupBusy", () => busy);
  t.mock.method(service["taskCallbacks"], "schedule", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const idle = () => delivery["onGroupIdle"]!(id);
  const tick = () => t.mock.timers.tick(250);
  const push = service["onPushStatus"]!;
  t.after(async () => {
    t.mock.timers.reset();
    await env.cleanup();
  });

  push(id, "running");
  service["scheduleLiveBroadcast"](id);
  tick();
  assert.deepEqual(env.pushes, [id + ":running"]);
  busy = false;
  idle();
  busy = true;
  tick();
  assert.equal(env.pushes.length, 1);
  busy = false;
  idle();
  tick();
  idle();
  tick();
  assert.deepEqual(env.pushes, [id + ":running", id + ":completed"]);

  push(id, "waiting_approval");
  idle();
  service["pendingPushAsks"].add(id);
  tick();
  assert.equal(env.pushes.length, 3);
  service["pendingPushAsks"].delete(id);
  idle();
  tick();
  assert.equal(env.pushes[3], id + ":completed");

  push(id, "running");
  idle();
  push(id, "failed");
  tick();
  idle();
  tick();
  assert.deepEqual(env.pushes.slice(4), [id + ":running", id + ":failed"]);

  // 上一轮空闲时排入的广播尚未执行，下一轮已经启动。
  push(id, "running");
  idle();
  busy = true;
  push(id, "running");
  tick();
  assert.deepEqual(env.pushes.slice(6), [id + ":running", id + ":running"]);
  busy = false;
  idle();
  tick();
  assert.deepEqual(env.pushes.slice(8), [id + ":completed"]);
});

for (const scenario of [
  "并行成员失败后仍有运行广播",
  "失败空闲后新一轮正常完成",
  "失败不覆盖待拍板",
  "失败不覆盖待审批",
  "最后一张拍板解除后延迟空闲",
] as const) {
  test(scenario, async (t) => {
    const env = await setupEnv(() => "[PASS]");
    const service = env.service;
    const { id } = await service.createGroup({
      name: "parallel",
      workspacePath: env.repoDir,
      members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
    });
    const delivery = service["deliveryCoordinator"];
    let busy = true;
    t.mock.method(delivery, "isGroupBusy", () => busy);
    t.mock.method(service["taskCallbacks"], "schedule", () => {});
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const tick = () => t.mock.timers.tick(250);
    const idle = () => {
      busy = false;
      delivery["onGroupIdle"]!(id);
      tick();
    };
    const completed = () => env.pushes.filter((p) => p === id + ":completed").length;
    const failed = () => env.pushes.filter((p) => p === id + ":failed").length;
    t.after(async () => {
      t.mock.timers.reset();
      await env.cleanup();
    });

    if (scenario === "最后一张拍板解除后延迟空闲") {
      service["broadcastAskUpdated"](id, [{ messageId: "m", seq: 1, askUserStatus: "pending" }], []);
      service["broadcastAskUpdated"](id, [{ messageId: "m", seq: 1, askUserStatus: "resolved" }], []);
      tick();
      assert.equal(completed(), 0);
      idle();
      idle();
      assert.equal(completed(), 1);
      return;
    }

    const live = { status: "running", botName: "开发", botId: "dev" } as BotGroupLiveMemberActivity;
    service["setLiveActivity"](id, "dev", live);
    service["setLiveActivity"](id, "qa", { ...live, botId: "qa", botName: "测试" });
    const decision = scenario === "失败不覆盖待拍板";
    const approval = scenario === "失败不覆盖待审批";
    if (decision) service["broadcastAskUpdated"](id, [{ messageId: "m", seq: 1, askUserStatus: "pending" }], []);
    if (approval) service["setLiveActivity"](id, "dev", { ...live, status: "waiting_approval" });
    tick();
    assert.equal(service["getEffectiveLiveActivities"](id).length, 2);
    await service["appendHandoffTerminalEvent"]({
      groupId: id,
      botId: "lead-claude",
      botName: "负责人",
      terminal: "failed",
      content: "执行失败",
    });
    tick();

    if (decision || approval) {
      // 待拍板/待审批期间暂不覆盖当前卡片。
      assert.equal(env.pushes.at(-1), id + (decision ? ":waiting_decision" : ":waiting_approval"));
      assert.equal(failed(), 0);
    }
    if (decision) service["broadcastAskUpdated"](id, [{ messageId: "m", seq: 1, askUserStatus: "resolved" }], []);
    service["setLiveActivity"](id, "qa", undefined);
    tick();
    // 仍有活跃成员时未提前补发；全部退场或空闲后准确补发 1 次 failed，绝不发 completed。
    if (decision || approval) {
      assert.equal(failed(), 0);
    }
    service["setLiveActivity"](id, "dev", undefined);
    tick();
    idle();
    assert.equal(failed(), 1);
    assert.equal(completed(), 0);

    if (scenario === "失败空闲后新一轮正常完成") {
      busy = true;
      service["setLiveActivity"](id, "dev", live);
      service["setLiveActivity"](id, "dev", undefined);
      idle();
      assert.equal(completed(), 1);
    }
  });
}

test("待拍板解除时已无活跃成员立即补发 1 次 failed，且删群/dispose 清空通知状态", async (t) => {
  const env = await setupEnv(() => "[PASS]");
  const service = env.service;
  const { id } = await service.createGroup({
    name: "deferred-fail-immediate",
    workspacePath: env.repoDir,
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
  });
  t.mock.method(service["taskCallbacks"], "schedule", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(async () => {
    t.mock.timers.reset();
    await env.cleanup();
  });

  service["broadcastAskUpdated"](id, [{ messageId: "ask-1", seq: 1, askUserStatus: "pending" }], []);
  await service["appendHandoffTerminalEvent"]({
    groupId: id,
    botId: "lead-claude",
    botName: "负责人",
    terminal: "failed",
    content: "执行失败",
  });
  assert.equal(env.pushes.filter((p) => p === id + ":failed").length, 0);
  assert.equal(service["deferredFailedPush"].has(id), true);

  service["broadcastAskUpdated"](id, [{ messageId: "ask-1", seq: 1, askUserStatus: "resolved" }], []);
  t.mock.timers.tick(250);
  assert.equal(env.pushes.filter((p) => p === id + ":failed").length, 1);
  assert.equal(env.pushes.filter((p) => p === id + ":completed").length, 0);
  assert.equal(service["deferredFailedPush"].has(id), false);
  assert.equal(service["lastPush"].has(id), false);

  // 模拟时钟触发的看板同步仍在异步写盘，等同群写队列完成再验证通知清理。
  await service["taskBoardStore"].syncGroupNow(id);
  // 删群后不残留待补发状态与定时器。
  service["broadcastAskUpdated"](id, [{ messageId: "ask-2", seq: 2, askUserStatus: "pending" }], []);
  service["onPushStatus"]?.(id, "failed");
  service["scheduleLiveBroadcast"](id);
  await service.deleteGroup(id);
  assert.equal(service["lastPush"].has(id), false);
  assert.equal(service["deferredFailedPush"].has(id), false);
  assert.equal(service["pendingPushAsks"].has(id), false);
  assert.equal(service["liveThrottleTimers"].has(id), false);

  // dispose() 全量清理。
  service["lastPush"].set("g-dispose", "failed");
  service["deferredFailedPush"].add("g-dispose");
  service["pendingPushAsks"].add("g-dispose");
  service.dispose();
  assert.equal(service["lastPush"].size, 0);
  assert.equal(service["deferredFailedPush"].size, 0);
  assert.equal(service["pendingPushAsks"].size, 0);
});

test("不输出 phase 字段的运行时（ACP/Claude/Pi-Agent）正常回复不会被误吞成 [PASS]", async (context) => {
  const env = await setupEnv(() => "");
  context.after(env.cleanup);
  context.mock.method(env.sessions, "listRecentSessionEvents", (sessionId: string): SessionTimelineEntry[] => [
    {
      seq: 1,
      message: {
        type: "session-output",
        sessionId,
        timestamp: new Date().toISOString(),
        payload: {
          sessionId,
          eventType: "item/completed",
          jsonPayload: {
            item: { id: "acp-msg-1", type: "agentMessage", text: "DS 优化已合入，当前排查到这一处回归。" },
          },
        },
      },
    } as unknown as SessionTimelineEntry,
  ]);

  const group = await env.service.createGroup({
    name: "no-phase-runtime",
    workspacePath: env.repoDir,
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
  });
  await env.service.sendGroupMessage(group.id, { content: "@lead 核查调度优化状态" });
  await env.service.waitForIdle();

  const timeline = await env.service.getTimeline(group.id);
  const botMsg = timeline.messages.find((m) => m.senderBotId === "lead-claude");
  assert.ok(botMsg, "无 phase 的运行时回复必须正常落盘到群聊时间线");
  assert.equal(botMsg.content, "DS 优化已合入，当前排查到这一处回归。");
  assert.equal(timeline.messages.some((m) => m.meta?.allPassedFallback === true), false);
});

test("autonomousGuard 阻断 stage_event 仅保留 autonomousGuard 元数据", async (context) => {
  const env = await setupEnv((input) => {
    if (input.title.includes("Lead")) {
      return `已处理完成。\n\n\`\`\`botgroup-action\n{"action":"delegate","handoffs":[{"to":"@qa","task":"继续处理"}]}\n\`\`\``;
    }
    return "测试已收到。";
  });
  context.after(env.cleanup);

  const group = await env.service.createGroup({
    name: "guard-meta-clean",
    workspacePath: env.repoDir,
    members: [
      { botId: "lead-claude", role: "lead", handle: "lead" },
      { botId: "qa-gemini", role: "reviewer", handle: "qa" },
    ],
    orchestration: { maxAutonomousHops: 1 },
  });
  await env.service.sendGroupMessage(group.id, { content: "@lead 触发护栏" });
  await env.service.waitForIdle();

  const timeline = await env.service.getTimeline(group.id);
  const guardEvent = timeline.messages.find(
    (m) => m.kind === "stage_event" && m.meta?.autonomousGuard === "max_hops",
  );
  assert.ok(guardEvent, "应发出 autonomousGuard=max_hops 护栏事件");
  assert.equal(guardEvent.meta?.handoffTerminal, undefined);
  assert.equal(guardEvent.meta?.botId, undefined);
  assert.equal(guardEvent.meta?.sourceMessageSeqs, undefined);
});

test("resetGroupContext 与 forcedInterrupt 取消旧回合时不再异步追加 interrupted 终态事件", async (context) => {
  let activeEnteredResolve: (() => void) | undefined;
  let activeRelease: (() => void) | undefined;
  let shouldPauseNext = true;

  const env = await setupEnv(async () => {
    if (shouldPauseNext) {
      shouldPauseNext = false;
      activeEnteredResolve?.();
      await new Promise<void>((resolve) => {
        activeRelease = resolve;
      });
      return "";
    }
    return "新回合已完成。";
  });
  context.after(() => {
    activeRelease?.();
    return env.cleanup();
  });

  const group = await env.service.createGroup({
    name: "cancel-reason-test",
    workspacePath: env.repoDir,
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
  });

  // 1. resetGroupContext 取消在途回合
  const firstEntered = new Promise<void>((resolve) => {
    activeEnteredResolve = resolve;
  });
  await env.service.sendGroupMessage(group.id, { content: "@lead 先跑一轮" });
  await firstEntered;
  await env.service.resetGroupContext(group.id);
  activeRelease?.();
  await env.service.waitForIdle();

  let timeline = await env.service.getTimeline(group.id);
  assert.equal(
    timeline.messages.some((m) => m.kind === "stage_event" && m.meta?.handoffTerminal === "interrupted"),
    false,
    "resetGroupContext 取消旧回合后不应异步追加 interrupted 终态事件",
  );

  // 2. forcedInterrupt 取消在途回合
  shouldPauseNext = true;
  const secondEntered = new Promise<void>((resolve) => {
    activeEnteredResolve = resolve;
  });
  await env.service.sendGroupMessage(group.id, { content: "@lead 第二轮开始" });
  await secondEntered;
  await env.service.sendGroupMessage(group.id, {
    content: "@lead 强制打断换新需求",
    forceInterrupt: true,
  });
  activeRelease?.();
  await env.service.waitForIdle();

  timeline = await env.service.getTimeline(group.id);
  assert.equal(
    timeline.messages.some((m) => m.kind === "stage_event" && m.meta?.handoffTerminal === "interrupted"),
    false,
    "forcedInterrupt 取消旧回合后不应异步追加 interrupted 终态事件",
  );
});

test("BotGroupService 检测到 actionParseError 时输出结构化 console.warn 并记录 meta.actionParseError", async (context) => {
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  context.after(() => {
    console.warn = originalWarn;
  });

  const rawActionJson = '{"action":"delegate","handoffs":[{"to":"@missing-member","task":"继续排查"}]}';
  const env = await setupEnv(() => [
    "已排查完成，准备交接。",
    "```botgroup-action",
    rawActionJson,
    "```",
  ].join("\n"));
  context.after(env.cleanup);

  const group = await env.service.createGroup({
    name: "action-parse-error-warn",
    workspacePath: env.repoDir,
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
  });
  await env.service.sendGroupMessage(group.id, { content: "@lead 触发无效交接目标" });
  await env.service.waitForIdle();

  const timeline = await env.service.getTimeline(group.id);
  const botMsg = timeline.messages.find((m) => m.senderBotId === "lead-claude");
  assert.ok(botMsg);
  assert.deepEqual(botMsg.meta?.actionParseError, {
    reason: "unresolved_handoff_targets",
    rawLength: rawActionJson.length,
    unresolvedTargets: ["@missing-member"],
  });

  const matchedWarn = warnings.find(
    (args) => typeof args[0] === "string" && args[0].includes("[botgroup-autonomous] 解析 botgroup-action 异常:"),
  );
  assert.ok(matchedWarn, "检测到 actionParseError 时应输出结构化 console.warn");
  assert.deepEqual(matchedWarn[1], {
    groupId: group.id,
    botId: "lead-claude",
    botName: "架构师",
    reason: "unresolved_handoff_targets",
    rawLength: rawActionJson.length,
    unresolvedTargets: ["@missing-member"],
  });
});

test("BotGroupService 多并行 ask_user 一卡一态：定向拍板隔离、重复幂等、同成员 queue 排队与 dismiss/reset", async (context) => {
  let activePromptResolver: (() => void) | undefined;
  let holdFirstReply = false;
  const env = await setupEnv(async (input) => {
    if (holdFirstReply && !activePromptResolver) {
      await new Promise<void>((resolve) => {
        activePromptResolver = resolve;
      });
    }
    if (input.prompt.includes("任务 A 卡片")) return "[PASS]";
    return "[PASS]";
  });
  context.after(env.cleanup);

  const group = await env.service.createGroup({
    name: "多卡并行协作群",
    workspacePath: env.repoDir,
    members: [
      { botId: "lead-claude", role: "lead", handle: "lead" },
      { botId: "qa-gemini", role: "reviewer", handle: "qa" },
    ],
  });

  const askEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const unsub = env.service.subscribe(group.id, (ev) => {
    if (ev.type === "ask_updated") {
      askEvents.push({ type: ev.type, payload: ev.payload as Record<string, unknown> });
    }
  });
  context.after(unsub);

  // 1. 群内并行出现两张待拍板卡 A（lead）与 B（qa）
  const askA = await env.service.appendAndBroadcastMessage(group.id, {
    senderType: "bot",
    senderBotId: "lead-claude",
    senderName: "架构师",
    senderRole: "lead",
    kind: "chat",
    content: "任务 A 请确认接口风格",
    meta: {
      askUser: true,
      askUserStatus: "pending",
      askUserQuestion: "任务 A：接口返回是否统一包装？",
      askUserOptions: ["方案 1：统一包装", "方案 2：直出数组"],
    },
  });
  assert.ok(env.pushes.includes(group.id + ":waiting_decision"));
  assert.deepEqual(env.details.at(-1), { memberName: "架构师", question: "任务 A：接口返回是否统一包装？",
    optionCount: 2, pendingCount: 2 });
  const askB = await env.service.appendAndBroadcastMessage(group.id, {
    senderType: "bot",
    senderBotId: "qa-gemini",
    senderName: "挑刺测试",
    senderRole: "reviewer",
    kind: "chat",
    content: "任务 B 请确认回归范围",
    meta: {
      askUser: true,
      askUserStatus: "pending",
      askUserQuestion: "任务 B：是否需要跑全量回归？",
      askUserOptions: ["方案 X：全量回归", "方案 Y：仅冒烟"],
    },
  });

  let view = await env.service.getGroup(group.id);
  assert.equal(view?.stats.pendingAsk, true);
  assert.equal(view?.stats.pendingAskCount, 2);
  assert.deepEqual(view?.stats.pendingAsks.map((a) => a.seq), [askA.seq, askB.seq]);

  // 2. 发送无关普通聊天及模糊「同意」（无 replyToAskSeq）均不得清空 A 或 B
  await env.service.sendGroupMessage(group.id, { content: "先问下今天测试环境地址是什么？" });
  await env.service.waitForIdle();
  await env.service.sendGroupMessage(group.id, { content: "同意" });
  await env.service.waitForIdle();
  view = await env.service.getGroup(group.id);
  assert.equal(view?.stats.pendingAskCount, 2);

  // 3. 定向拍板 A（replyToAskSeq: askA.seq）-> 仅 A 变 resolved 并精确唤醒 lead-claude，B 仍保持 pending
  const callsBeforeA = env.sessions.calls.length;
  const replyA = await env.service.sendGroupMessage(group.id, {
    content: "方案 1：统一包装",
    replyToAskSeq: askA.seq,
    replyToAskId: askA.id,
  });
  assert.equal("alreadyResolved" in replyA && replyA.alreadyResolved, false);
  if ("userMessage" in replyA) {
    assert.deepEqual(replyA.routedBotIds, ["lead-claude"]);
    assert.deepEqual(replyA.userMessage.meta?.resolvedAskSeqs, [askA.seq]);
    assert.equal(replyA.pendingAskCount, 1);
    assert.equal(replyA.pendingAsks[0]?.seq, askB.seq);
  }
  await env.service.waitForIdle();
  assert.equal(env.sessions.calls.length, callsBeforeA + 1);
  assert.match(env.sessions.calls.at(-1)!.prompt, /任务 A：接口返回是否统一包装/);

  // 4. 重复双击同一张已拍板卡 A -> 幂等短路不写新消息、不唤醒任何 bot
  const tlBeforeDup = (await env.service.getTimeline(group.id, { limit: 50 })).messages.length;
  const callsBeforeDup = env.sessions.calls.length;
  const dupRes = await env.service.sendGroupMessage(group.id, {
    content: "方案 1：统一包装",
    replyToAskSeq: askA.seq,
    replyToAskId: askA.id,
  });
  assert.equal("alreadyResolved" in dupRes && dupRes.alreadyResolved, true);
  if ("alreadyResolved" in dupRes) {
    assert.equal(dupRes.askStatus, "resolved");
    assert.equal(dupRes.pendingAskCount, 1);
    assert.equal(dupRes.pendingAsks[0]?.seq, askB.seq);
  }
  assert.equal((await env.service.getTimeline(group.id, { limit: 50 })).messages.length, tlBeforeDup);
  assert.equal(env.sessions.calls.length, callsBeforeDup);

  // 5. 对 B 调用 dismissAskUser -> 仅更新 B 为 dismissed 并广播 ask_updated，不发群消息、不唤醒 bot
  const tlBeforeDismiss = (await env.service.getTimeline(group.id, { limit: 50 })).messages.length;
  const callsBeforeDismiss = env.sessions.calls.length;
  const dismissed = await env.service.dismissAskUser(group.id, askB.seq);
  assert.equal(dismissed.alreadySettled, false);
  assert.equal(dismissed.ask.askUserStatus, "dismissed");
  assert.equal(dismissed.pendingAsk, false);
  assert.equal(dismissed.pendingAskCount, 0);
  assert.equal((await env.service.getTimeline(group.id, { limit: 50 })).messages.length, tlBeforeDismiss);
  assert.equal(env.sessions.calls.length, callsBeforeDismiss);
  assert.ok(askEvents.some((e) => {
    const changes = (e.payload.changes as Array<{ seq: number; askUserStatus: string }>) ?? [];
    return changes.some((c) => c.seq === askB.seq && c.askUserStatus === "dismissed");
  }));

  // 6. 同一成员连续发出 2 张卡 C1/C2 并连续定向拍板 -> 第二张强制走 queue 排队不 steer 串台
  const askC1 = await env.service.appendAndBroadcastMessage(group.id, {
    senderType: "bot",
    senderBotId: "lead-claude",
    senderName: "架构师",
    senderRole: "lead",
    kind: "chat",
    content: "任务 C1 提问",
    meta: { askUser: true, askUserQuestion: "C1 确认？" },
  });
  const askC2 = await env.service.appendAndBroadcastMessage(group.id, {
    senderType: "bot",
    senderBotId: "lead-claude",
    senderName: "架构师",
    senderRole: "lead",
    kind: "chat",
    content: "任务 C2 提问",
    meta: { askUser: true, askUserQuestion: "C2 确认？" },
  });

  holdFirstReply = true;
  const callsBeforeSameBot = env.sessions.calls.length;
  const sendC1 = await env.service.sendGroupMessage(group.id, {
    content: "确认 C1",
    replyToAskSeq: askC1.seq,
  });
  // 等待 C1 进入执行中（activePromptResolver 被设置）
  while (!activePromptResolver) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const sendC2 = await env.service.sendGroupMessage(group.id, {
    content: "确认 C2",
    replyToAskSeq: askC2.seq,
  });
  if ("userMessage" in sendC1 && "userMessage" in sendC2) {
    assert.deepEqual(sendC2.steeredBotIds, []);
    assert.deepEqual(sendC2.userMessage.meta?.busyDeferredBotIds, ["lead-claude"]);
  }
  holdFirstReply = false;
  (activePromptResolver as () => void)();
  await env.service.waitForIdle();
  assert.equal(env.sessions.calls.length, callsBeforeSameBot + 2);
  assert.match(env.sessions.calls[callsBeforeSameBot]!.prompt, /C1 确认/);
  assert.match(env.sessions.calls[callsBeforeSameBot + 1]!.prompt, /C2 确认/);

  // 7. resetGroupContext 清空残留 pendingAsks 并广播 ask_updated
  await env.service.appendAndBroadcastMessage(group.id, {
    senderType: "bot",
    senderBotId: "qa-gemini",
    senderName: "挑刺测试",
    senderRole: "reviewer",
    kind: "chat",
    content: "新卡片 D",
    meta: { askUser: true, askUserQuestion: "卡片 D 待重置" },
  });
  assert.equal((await env.service.getGroup(group.id))?.stats.pendingAskCount, 1);
  await env.service.resetGroupContext(group.id);
  const afterReset = await env.service.getGroup(group.id);
  assert.equal(afterReset?.stats.pendingAsk, false);
  assert.equal(afterReset?.stats.pendingAskCount, 0);
});

test("dismissAskUser 无新增消息也清除已缓存看板的待拍板", async (context) => {
  const env = await setupEnv(async () => "[PASS]");
  context.after(env.cleanup);
  const group = await env.service.createGroup({
    name: "忽略拍板", workspacePath: env.repoDir,
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
  });
  const root = await env.service.appendAndBroadcastMessage(group.id, {
    senderType: "user", senderName: "管理员", kind: "chat", content: "设计看板",
  });
  const ask = await env.service.appendAndBroadcastMessage(group.id, {
    senderType: "bot", senderBotId: "lead-claude", senderName: "架构师", kind: "chat", content: "继续吗？",
    meta: { askUser: true, askUserQuestion: "继续吗？", askUserStatus: "pending", sourceMessageSeqs: [root.seq] },
  });
  const read = async () => (await env.service.getTaskBoard({ groupId: group.id, range: "today" })).tasks[0]!;
  assert.equal((await read()).attentionReason, "waiting_user");
  await env.service.dismissAskUser(group.id, ask.seq);
  assert.equal((await read()).autoStatus, "done");
});

for (const dangerous of [false, true]) {
  test("群聊片段后限流：" + (dangerous ? "外部写入只发一条确认" : "保留进展重试"), async t => {
    const coordinator = new AccountFailoverCoordinator({});
    let active = "one";
    coordinator.registerRuntime("codex", undefined, {
      getActiveAccountId: () => active,
      getCandidates: () => ["one", "two"].map(id => ({ id, label: id, loggedIn: true, hasCredentials: true })),
      switchToAccount: id => { active = id; },
    });
    const env = await setupEnv((_, id) => id === "mock-sess-1" ? "已处理一半" : "续接成功", coordinator);
    t.after(env.cleanup);
    t.mock.method(env.sessions, "waitForSessionTerminal", async (id: string) => {
      const session = env.sessions.getSessionById(id)!;
      if (id !== "mock-sess-1") return session;
      env.sessions.listRecentSessionEvents(id).unshift({ message: {
        type: "session-output", sessionId: id, payload: { eventType: "item/completed",
          jsonPayload: { item: { type: "commandExecution", command: dangerous ? "git push" : "npm test" } } },
      } } as SessionTimelineEntry);
      return { ...session, status: "failed", codexAccountId: active, resumeFailureReason: "usage limit exceeded, try again in 15m" };
    });
    const group = await env.service.createGroup({ name: "切号", workspacePath: env.repoDir,
      members: [{ botId: "lead-claude", role: "lead", handle: "lead" }] });
    await env.service.sendGroupMessage(group.id, { content: "@lead 请执行测试" });
    await env.service.waitForIdle();
    const { messages } = await env.service.getTimeline(group.id);
    assert.equal(active, "two");
    assert.equal(env.sessions.calls.length, dangerous ? 1 : 2);
    if (dangerous) {
      const notices = messages.filter(m => m.senderType === "system" && m.content.includes("git push"));
      assert.equal(notices.length, 1);
      assert.doesNotMatch(notices[0].content, /回复失败/);
    } else {
      assert.match(env.sessions.calls[1].prompt, /请执行测试[\s\S]*npm test[\s\S]*已处理一半/);
      assert.ok(messages.some(m => m.content.includes("续接成功")));
    }
  });
}

test("群实时推送汇总并行成员，排除排队并优先展示审批人的计划", async t => {
  const env = await setupEnv(async () => "[PASS]");
  t.after(() => env.cleanup());
  const detail = env.service["pushGroupDetail"]([
    { status: "running", botName: "研发" }, { status: "queued", botName: "排队" },
    { status: "waiting_approval", botName: "测试", plan: { steps: [
      { step: "编译", status: "completed" }, { step: "验证", status: "inProgress" },
    ] } },
  ] as unknown as Parameters<BotGroupService["pushGroupDetail"]>[0], "研发群");
  assert.deepEqual(detail, { groupName: "研发群", activeWorkers: 2, pendingCount: 1,
    memberName: "测试", stepCurrent: 1, stepTotal: 2, stepSummary: "1/2 · 验证" });
});

test("T3 隔离同成员多根，T4 并行收口必须读到同行结论",async t=>{
  const prompts:string[]=[];
  const env=await setupEnv(async input=>{
    prompts.push(input.prompt);
    return input.title?.includes("挑刺测试")?"同行实质结论":"架构结论";
  });
  t.after(env.cleanup);
  const group=await env.service.createGroup({name:"任务隔离",workspacePath:env.repoDir,
    orchestration:{taskIsolationMode:"enforced"},members:[
      {botId:"lead-claude",role:"lead",handle:"lead"},{botId:"qa-gemini",role:"reviewer",handle:"qa"}]});
  await env.service.sendGroupMessage(group.id,{content:"@lead @qa 并行核对"});
  await env.service.waitForIdle();
  const l=env.service.ledger(group.id);
  const first=Object.values((await l.read()).tasks)[0]!;
  assert.equal(first.status,"completed");
  assert.equal(first.intents.filter(i=>i.delivery==="synthesis").length,1);
  assert.ok(prompts.at(-1)?.includes("同行实质结论"));
  const before=prompts.length;
  const start=performance.now();
  await Promise.all(["甲","乙","丙"].map(content=>env.service.sendGroupMessage(group.id,{content:"@lead "+content})));
  await env.service.waitForIdle();
  console.log("T3 enforced calls/ms",prompts.length-before,performance.now()-start);
  assert.equal(prompts.length-before,3);
  assert.equal(Object.values((await l.read()).tasks).filter(t=>t.status==="completed").length,4);
});

test("T1 定时只收本任务，T6 重复验收不再执行",async t=>{
  const env=await setupEnv(()=>"定时结果");
  t.after(env.cleanup);
  const group=await env.service.createGroup({name:"定时验证",workspacePath:env.repoDir,
    orchestration:{taskIsolationMode:"enforced"},members:[{botId:"lead-claude",role:"lead",handle:"lead"}]});
  const result=await env.service.executeScheduledPrompt({groupId:group.id,timeoutMs:30000,
    schedule:{id:"s",name:"检查",prompt:"@lead 检查"},run:{id:"run"}} as any);
  assert.equal(result.status,"succeeded");
  const rec={groupId:group.id,handoffId:"h",opsBotId:"lead-claude",targetCommit:"abcdef12345",sourceSeq:1};
  for(let n=0;n<2;n++){
    await env.service.handleDeployPendingCompleted(rec as any,{commitMatched:true,newPid:123});
    await env.service.waitForIdle();
  }
  assert.equal(env.sessions.calls.length,2);
});

for (const mode of ["legacy","enforced"] as const) test("T3 忙成员排队对照 "+mode,async t=>{
  let release!:()=>void;
  let entered!:()=>void;
  const held=new Promise<void>(r=>{release=r});
  const started=new Promise<void>(r=>{entered=r});
  let calls=0;
  const env=await setupEnv(async()=>{
    if(++calls===1){entered();await held;}
    return "已核对";
  });
  t.after(env.cleanup);
  const group=await env.service.createGroup({name:"顺序核对",workspacePath:env.repoDir,
    orchestration:{taskIsolationMode:mode},members:[{botId:"lead-claude",role:"lead",handle:"lead"}]});
  const send=(content:string)=>env.service.sendGroupMessage(group.id,{content:"@lead "+content,deliveryMode:"queue"});
  await send("在途");
  await started;
  const start=performance.now();
  try {for(const text of ["甲","乙","丙"]) await send(text)} finally {release()}
  await env.service.waitForIdle();
  console.log("T3",mode,"queued calls/ms",calls-1,performance.now()-start);
  assert.equal(calls-1,mode==="legacy"?1:3);
});

test("T1/T6 人工先占位时后台任务不得抢占，定时取消不影响后续人工同成员",async t=>{
  let started!:()=>void;
  let release!:()=>void;
  const gate=new Promise<void>(r=>{release=r});
  const entered=new Promise<void>(r=>{started=r});
  let calls=0;
  const env=await setupEnv(async()=>{
    if(++calls===1){started();await gate}
    return "业务答复";
  });
  t.after(env.cleanup);
  const group=await env.service.createGroup({name:"边界",workspacePath:env.repoDir,
    orchestration:{taskIsolationMode:"enforced"},members:[{botId:"lead-claude",role:"lead",handle:"lead"}]});
  const schedule=(id:string)=>env.service.executeScheduledPrompt({groupId:group.id,timeoutMs:30000,
    schedule:{id:"s",name:"检查",prompt:"@lead 检查"},run:{id}} as any);
  const active=schedule("a");
  await entered;
  const l=env.service.ledger(group.id);
  const id=Object.values((await l.read()).tasks)[0]!.identity.taskId;
  try {
    await env.service.sendGroupMessage(group.id,{content:"@lead 人工"});
    assert.equal((await schedule("b")).status,"skipped_busy");
    await env.service.handleDeployPendingCompleted({groupId:group.id,handoffId:"busy",opsBotId:"lead-claude",
      targetCommit:"12345678",sourceSeq:1} as any,{commitMatched:true,newPid:123});
    assert.equal(await env.service["cancelTask"](group.id,id),true);
    assert.equal(await env.service["cancelTask"](group.id,id),false);
  } finally {release()}
  await active;
  await env.service.waitForIdle();
  assert.equal(calls,2);
  assert.deepEqual(Object.values((await l.read()).tasks).map(t=>t.status),["cancelled","completed"]);
});

test("shadow 不生成台账，登记失败时下游零调用",async t=>{
  const env=await setupEnv(()=>"处理完毕");
  t.after(env.cleanup);
  const group=await env.service.createGroup({name:"灰度",workspacePath:env.repoDir,
    orchestration:{taskIsolationMode:"shadow"},members:[{botId:"lead-claude",role:"lead",handle:"lead"}]});
  await env.service.sendGroupMessage(group.id,{content:"@lead 影子验证"});
  await env.service.waitForIdle();
  const l=env.service.ledger(group.id);
  assert.equal(await l.exists(),false);
  await env.service.updateGroup(group.id,{orchestration:{taskIsolationMode:"enforced"}});
  await fs.writeFile(path.join(l.dir,"task-ledger.json"),"{");
  await assert.rejects(env.service.sendGroupMessage(group.id,{content:"@lead 不启动"}),{code:"botgroup_ledger_unavailable"});
  assert.equal(env.sessions.calls.length,1);
});

test("enforced 自由文字归并原任务，各波次独立结算，终态不可复活", async t => {
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const ready = new Promise<void>(r => { entered = r; });
  let calls = 0;
  const env = await setupEnv(async () => {
    if (++calls === 1) { entered(); await gate; }
    return "已核对";
  });
  t.after(env.cleanup);
  let root = 0;
  const service = new BotGroupService({
    store: env.botGroupStore, taskBotStore: env.taskBotStore, sessions: env.sessions,
    providers: {list: () => [], get: id => ({id, type:"openai-compatible", enabled:true,
      baseUrl:"http://127.0.0.1:9999/v1", apiKey:"test"} as never)},
    fetchImpl: async () => Response.json({choices:[{message:{content:JSON.stringify({
      claims:[{botId:"lead-claude", note:"我会核对"}], continueTaskRootSeq:root,
    })}}]}),
  });
  t.after(() => service.dispose());
  const g = await service.createGroup({name:"追加", workspacePath:env.repoDir,
    orchestration:{taskIsolationMode:"enforced",autoRouteProviderConfigId:"fast",autoRouteModel:"mini"},
    members:[{botId:"lead-claude",role:"lead",handle:"lead"},{botId:"qa-gemini",role:"reviewer",handle:"qa"}]});
  const send = (content:string) => service.sendGroupMessage(g.id,{content});
  const records = async () => Object.values((await service.ledger(g.id).read()).tasks);
  root = (await send("@lead 核对入口")).userMessage.seq;
  await ready;
  try {
    await service["taskBoardStore"].syncGroupNow(g.id);
    const next = await send("上次的入口还要核对移动端");
    assert.equal(next.userMessage.meta?.continueTaskRootSeq, root);
    assert.equal((await records()).length,1);
  } finally { release(); await service.waitForIdle(); }
  const first = (await records())[0]!;
  assert.equal(first.status,"completed");
  assert.deepEqual(first.intents.map(i=>i.status),["completed","completed"]);
  assert.equal(Object.keys(first.waves).length,2);
  await send("继续推进 #" + root);
  await service.waitForIdle();
  assert.equal((await records()).length,2);
  assert.deepEqual((await records())[0],first);
});

test("enforced 并发独立需求同成员不合批", async t => {
  const env = await setupEnv(() => "已核对");
  t.after(env.cleanup);
  const g = await env.service.createGroup({name:"隔离", workspacePath:env.repoDir,
    orchestration:{taskIsolationMode:"enforced"},members:[{botId:"lead-claude",role:"lead",handle:"lead"}]});
  await Promise.all(["需求甲","需求乙"].map(content=>env.service.sendGroupMessage(g.id,{content:"@lead "+content})));
  await env.service.waitForIdle();
  const tasks = Object.values((await env.service.ledger(g.id).read()).tasks);
  assert.equal(tasks.length,2);
  assert.equal(env.sessions.calls.length,2);
  assert.ok(tasks.every(t=>t.status==="completed" && t.intents.length===1));
});

test("enforced 重启只提醒一次、在途接口只读鉴权、重启回执附提醒、人工续跑收口", async t => {
  const env = await setupEnv(() => "汇总完成");
  t.after(env.cleanup);
  const {service,botGroupStore:store} = env;
  const g = await service.createGroup({name:"续跑",workspacePath:env.repoDir,
    orchestration:{taskIsolationMode:"enforced"},members:[{botId:"lead-claude",role:"lead",handle:"lead"}]});
  const ledger = service.ledger(g.id);
  const query = (authorized:boolean,prefix="") => handleBotGroupRoute({
    method:"GET",pathname:prefix+"/botgroups/"+g.id+"/active-tasks",authorized,
    searchParams:new URLSearchParams(),readBody:async()=>({}),
  },service);
  assert.equal((await query(false))?.status,401);
  assert.equal((await query(true))?.status,200);
  assert.equal(await ledger.exists(),false);
  await ledger.recoverGroup();
  const root = await store.appendMessage(g.id,{senderType:"user",senderName:"管理员",kind:"chat",content:"整理设计"});
  const task = await ledger.createTask({groupId:g.id,origin:"human",taskId:`${g.id}:${root.seq}`,rootSeq:root.seq},
    ["lead-claude","qa-gemini"],root.id,"lead-claude");
  for(const i of task.intents) await ledger.recordOutcome(task.identity.taskId,undefined,
    {botId:i.targetBotId,intentId:i.intentId,status:"completed"});
  await Promise.all([service.initializeLedger(g.id),service.initializeLedger(g.id)]);
  const snapshot = await ledger.read();
  assert.ok(snapshot.tasks[task.identity.taskId]?.recoveryNotifiedAt);
  const response = await query(true,"/api");
  assert.deepEqual(response?.body,{ok:true,groupId:g.id,taskIsolationMode:"enforced",totalCount:1,tasks:[{
    taskId:task.identity.taskId,rootSeq:root.seq,origin:"human",status:"interrupted_by_restart",completedBranches:2,unfinishedBranches:0,waitingSynthesis:true,
    revision:snapshot.tasks[task.identity.taskId]!.revision,canManualSettle:true,
  }]});
  assert.deepEqual(await ledger.read(),snapshot);
  const restarted = new BotGroupService({store,taskBotStore:env.taskBotStore,sessions:env.sessions});
  try { await restarted.initializeLedger(g.id); } finally { restarted.dispose(); }
  await service.handleDeployPendingCompleted({groupId:g.id,handoffId:"h",targetCommit:"123456789"} as any,
    {commitMatched:true,newPid:42},{autoVerifyTurn:false});
  const messages = (await store.queryMessages(g.id)).messages;
  assert.equal(messages.filter(m=>m.meta?.interruptedTasks).length,1);
  assert.ok(messages.some(m=>m.meta?.deployHandoff && m.content.includes("#"+root.seq+" 待汇总")));
  assert.equal(env.sessions.calls.length,0);
  await service.sendGroupMessage(g.id,{content:"继续推进 #"+root.seq});
  await service.waitForIdle();
  assert.equal(env.sessions.calls.length,1);
  const items = Object.values((await ledger.read()).tasks);
  assert.equal(items.length,1);
  assert.equal(items[0]?.status,"completed");
});

test("任务隔离缺省启用、环境应急降级、显式群设置优先且不固化缺省值", async t => {
  const env = await setupEnv(() => "完成");
  t.after(env.cleanup);
  const key = "GATEWAY_BOTGROUP_TASK_ISOLATION_MODE";
  const before = process.env[key];
  try {
    delete process.env[key];
    const {service} = env;
    const members = [{botId:"lead-claude", role:"lead" as const, handle:"lead"}];
    const g = await service.createGroup({name:"标准群", workspacePath:env.repoDir, members});
    const mode = async () => (await service.getUnsettledTasksSummary(g.id)).taskIsolationMode;
    assert.equal(await mode(),"enforced");
    process.env[key] = "invalid";
    assert.equal(await mode(),"enforced");
    process.env[key] = "shadow";
    assert.equal(await mode(),"shadow");
    process.env[key] = "legacy";
    assert.equal(await mode(),"legacy");
    await service.sendGroupMessage(g.id,{content:"@lead 查看旧路径"});
    await service.waitForIdle();
    assert.equal(await service.ledger(g.id).exists(),false);
    assert.equal((await env.botGroupStore.getGroup(g.id))?.orchestration.taskIsolationMode,undefined);
    await service.updateGroup(g.id,{orchestration:{taskIsolationMode:"enforced"}});
    assert.equal(await mode(),"enforced");
    await service.sendGroupMessage(g.id,{content:"@lead 核对"});
    await service.waitForIdle();
    assert.equal(Object.values((await service.ledger(g.id).read()).tasks)[0]?.status,"completed");
  } finally {
    if (before === undefined) delete process.env[key];
    else process.env[key] = before;
  }
});

for (const reset of [false,true]) test("默认隔离仅冻结不确定任务，允许管理员" + (reset ? "重置" : "强打断"), async t => {
  const env = await setupEnv(() => "已处理");
  t.after(env.cleanup);
  const {service} = env;
  const g = await service.createGroup({name:"安全恢复",workspacePath:env.repoDir,
    members:[{botId:"lead-claude",role:"lead",handle:"lead"}]});
  await service.sendGroupMessage(g.id,{content:"@lead 首轮"});
  await service.waitForIdle();
  const ledger = service.ledger(g.id);
  const first = Object.values((await ledger.read()).tasks)[0]!;
  const id = first.identity.taskId;
  await ledger.update(id,first.revision,task=>{
    task.status = "needs_attention";
    task.intents[0]!.status = "uncertain";
    delete task.settledAt;
  });
  const content = "@lead 开始下一项";
  await service.sendGroupMessage(g.id,{content});
  await service.waitForIdle();
  assert.equal(env.sessions.calls.length,2);
  assert.equal((await ledger.getTask(id))?.intents[0]?.status,"uncertain");
  if (reset) await service.resetGroupContext(g.id);
  await service.sendGroupMessage(g.id,{content,forceInterrupt:!reset});
  await service.waitForIdle();
  const old = await ledger.getTask(id);
  assert.equal(old?.status,"cancelled");
  assert.equal(old?.revision,first.revision+2);
  assert.ok(old?.settledAt);
  assert.equal(old?.intents[0]?.status,"cancelled");
  await service.sendGroupMessage(g.id,{content:"@lead 常规消息恢复"});
  await service.waitForIdle();
  assert.equal(env.sessions.calls.length,4);
});

test("长分支汇总两次退避后保留证据，授权重试只执行汇总且防重复", async t => {
  const prompts:string[]=[];
  const env=await setupEnv(input=>{
    prompts.push(input.prompt);
    if (prompts.length <= 2) return "分支报告"+"A".repeat(5000)+" 风险：待验证 src/main.ts abcdef123 "+"B".repeat(5000)+"最终结论";
    if (prompts.length <= 5) throw new Error("context_length_exceeded");
    return "汇总成功";
  });
  t.after(env.cleanup);
  const { service }=env;
  const g=await service.createGroup({name:"汇总恢复",workspacePath:env.repoDir,
    orchestration:{taskIsolationMode:"enforced"},members:[
      {botId:"lead-claude",role:"lead",handle:"lead"},{botId:"qa-gemini",role:"reviewer",handle:"qa"}]});
  await service.sendGroupMessage(g.id,{content:"@lead @qa 核实原始需求"});
  await service.waitForIdle();
  const ledger=service.ledger(g.id);
  const task=Object.values((await ledger.read()).tasks)[0]!;
  const w=Object.values(task.waves)[0]!;
  assert.equal(prompts.length,5);
  assert.equal(task.status,"needs_attention");
  assert.equal(w.synthesisState,"attention");
  assert.equal(service.synthesisMetrics.synthesisRetryCount,2);
  assert.ok(prompts[2]!.length>prompts[3]!.length && prompts[3]!.length>prompts[4]!.length);
  for (const prompt of prompts.slice(2)) {
    assert.match(prompt,/核实原始需求/);
    assert.match(prompt,/最终结论/);
    for (const b of Object.values(w.branchResults)) assert.ok(prompt.includes("#"+b.resultSeq));
  }
  const {messages}=await service.getTimeline(g.id);
  const card=messages.find(m=>m.meta?.synthesisRecovery);
  assert.match(card?.content ?? "",/2 位专家已完成任务/);
  assert.equal(card?.meta?.failureReason, "synthesis_failed");
  assert.match(String(card?.meta?.failureDetail ?? ""), /context_length_exceeded/);
  assert.match(card?.content ?? "", /context_length_exceeded/);
  const id=task.identity.taskId;
  const retry=(authorized=true,key?:string)=>handleBotGroupRoute({method:"POST",authorized,
    pathname:"/api/botgroups/"+g.id+"/tasks/"+encodeURIComponent(id)+"/retry-synthesis",
    searchParams:new URLSearchParams(),readBody:async()=>({waveKey:key})},service);
  assert.equal((await retry(false))?.status,401);
  const results=await Promise.all([retry(),retry(true,w.waveKey)]);
  assert.deepEqual(results.map(r=>r?.status),[200,409]);
  await service.waitForIdle();
  const settled=await ledger.getTask(id);
  assert.equal(settled?.status,"completed");
  assert.equal(prompts.length,6);
  assert.deepEqual(settled?.waves[w.waveKey]?.branchResults,w.branchResults);
  assert.equal(settled?.waves[w.waveKey]?.evidence?.included.length,2);
  assert.equal((await retry())?.status,409);
});

test("新波次接管后禁止重新汇总旧波次",async t=>{
  const env=await setupEnv(()=>"禁止调用");
  t.after(env.cleanup);
  const g=await env.service.createGroup({name:"接管",workspacePath:env.repoDir,
    members:[{botId:"lead-claude",role:"lead",handle:"lead"}]});
  const ledger=env.service.ledger(g.id);
  await env.service.initializeLedger(g.id);
  const task=await ledger.createTask({groupId:g.id,origin:"human",taskId:`${g.id}:1`,rootSeq:1},
    ["lead-claude"],"root","lead-claude");
  const id=task.identity.taskId;
  const key=task.intents[0]!.waveKey;
  await ledger.recordDispatchIntents(id,task.revision,["lead-claude"],"next",2,"lead-claude");
  await ledger.update(id,undefined,t=>{
    t.status="needs_attention";
    for(const i of t.intents) {
      i.status="passed";
      t.waves[i.waveKey]!.branchResults[i.targetBotId]={botId:i.targetBotId,status:"passed",intentId:i.intentId};
    }
    t.waves[key]!.synthesisState="attention";
  });
  const before=await ledger.read();
  const response=await handleBotGroupRoute({method:"POST",authorized:true,
    pathname:"/botgroups/"+g.id+"/tasks/"+id+"/retry-synthesis",searchParams:new URLSearchParams(),
    readBody:async()=>({waveKey:key})},env.service);
  assert.equal(response?.status,409);
  assert.equal((response?.body as {error:string}).error,"synthesis_superseded");
  assert.deepEqual(await ledger.read(),before);
  assert.equal(env.sessions.calls.length,0);
});

test("同一任务另有分支在途时，定向拍板只恢复提问成员且不重复投递", async t => {
  const env = await setupEnv(() => "已按拍板处理");
  t.after(env.cleanup);
  const {service,botGroupStore:store} = env;
  const g = await service.createGroup({name:"并行拍板",workspacePath:env.repoDir,
    orchestration:{taskIsolationMode:"enforced"},members:[
      {botId:"lead-claude",role:"lead",handle:"lead"},{botId:"qa-gemini",role:"reviewer",handle:"qa"}]});
  await service.initializeLedger(g.id);
  const ledger = service.ledger(g.id);
  const root = await store.appendMessage(g.id,{senderType:"user",senderName:"管理员",kind:"chat",content:"并行检查"});
  const task = await ledger.createTask({groupId:g.id,origin:"human",taskId:`${g.id}:${root.seq}`,rootSeq:root.seq},
    ["lead-claude","qa-gemini"],root.id,"lead-claude");
  const ask = await service.appendAndBroadcastMessage(g.id,{
    senderType:"bot",senderBotId:"qa-gemini",senderName:"测试",kind:"chat",content:"确认范围？",
    meta:{askUser:true,askUserStatus:"pending",askUserQuestion:"确认范围？"}});
  const id = task.identity.taskId;
  await ledger.recordOutcome(id,undefined,{botId:"qa-gemini",intentId:task.intents[1]!.intentId,
    status:"completed",resultSeq:ask.seq},true);
  assert.equal((await ledger.getTask(id))?.status,"running");
  const reply = {content:"仅冒烟",replyToAskSeq:ask.seq,replyToAskId:ask.id};
  const result = await service.sendGroupMessage(g.id,reply);
  assert.ok("userMessage" in result);
  assert.deepEqual(result.routedBotIds,["qa-gemini"]);
  await service.waitForIdle();
  const replay = await service.sendGroupMessage(g.id,reply);
  assert.ok("alreadyResolved" in replay && replay.alreadyResolved);
  const updated = (await ledger.getTask(id))!;
  assert.deepEqual(updated.pendingAskSeqs,[]);
  assert.equal(updated.intents[0]?.status,task.intents[0]?.status);
  assert.equal(updated.intents.length,3);
  assert.equal(env.sessions.calls.length,1);
});

test("enforced 模式：补充说明未显式携带 replyToAskSeq 时也能通过 matchedAskSeq 核销待拍板并清理台账", async (t) => {
  const env = await setupEnv(() => "已收到补充说明并推进");
  t.after(env.cleanup);
  const { service, botGroupStore: store } = env;
  const g = await service.createGroup({
    name: "补充说明拍板",
    workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
  });
  await service.initializeLedger(g.id);
  const ledger = service.ledger(g.id);
  const root = await store.appendMessage(g.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "确认修复方案" });
  const task = await ledger.createTask(
    { groupId: g.id, origin: "human", taskId: `${g.id}:${root.seq}`, rootSeq: root.seq },
    ["lead-claude"],
    root.id,
    "lead-claude",
  );
  const ask = await service.appendAndBroadcastMessage(g.id, {
    senderType: "bot",
    senderBotId: "lead-claude",
    senderName: "负责人",
    kind: "chat",
    content: "请选择修复方案？",
    meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "请选择修复方案？" },
  });
  await ledger.recordOutcome(task.identity.taskId, undefined, {
    botId: "lead-claude",
    intentId: task.intents[0]!.intentId,
    status: "completed",
    resultSeq: ask.seq,
  }, true);

  const replyText = "选择方案 1：保留外置盘记录\n补充说明：悬空 symlink 和权限异常仍保持拒绝启动";
  const result = await service.sendGroupMessage(g.id, { content: replyText });
  assert.ok("userMessage" in result);
  assert.equal(result.userMessage.meta?.replyToAskSeq, ask.seq);
  assert.deepEqual(result.userMessage.meta?.resolvedAskSeqs, [ask.seq]);
  assert.equal(result.pendingAsk, false);
  assert.equal(result.pendingAskCount, 0);
  await service.waitForIdle();
  const updated = (await ledger.getTask(task.identity.taskId))!;
  assert.deepEqual(updated.pendingAskSeqs, []);
});

test("enforced 模式并发竞态：隐式 matchedAskSeq 进锁前已被核销时降级为普通消息，不伪造 replyToAskSeq", async (t) => {
  const env = await setupEnv(() => "已收到");
  t.after(env.cleanup);
  const { service, botGroupStore: store } = env;
  const g = await service.createGroup({
    name: "并发隐式拍板竞态",
    workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
  });
  await service.initializeLedger(g.id);
  const ledger = service.ledger(g.id);
  const root = await store.appendMessage(g.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "确认并发" });
  const task = await ledger.createTask(
    { groupId: g.id, origin: "human", taskId: `${g.id}:${root.seq}`, rootSeq: root.seq },
    ["lead-claude"],
    root.id,
    "lead-claude",
  );
  const ask = await service.appendAndBroadcastMessage(g.id, {
    senderType: "bot",
    senderBotId: "lead-claude",
    senderName: "负责人",
    kind: "chat",
    content: "请选择方案？",
    meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "请选择方案？" },
  });
  await ledger.recordOutcome(task.identity.taskId, undefined, {
    botId: "lead-claude",
    intentId: task.intents[0]!.intentId,
    status: "completed",
    resultSeq: ask.seq,
  }, true);

  // 通过并发拦截点模拟：消息 A 在拿到旧 pendingAsks 完成路由后、进 enqueueGroupSend 锁前，消息 B 先核销了 ask。
  const origAppend = store.appendMessage.bind(store);
  let settledOnce = false;
  const pA = service.sendGroupMessage(g.id, {
    content: "选择方案 1：补充说明并发第一条",
  });
  const pB = (async () => {
    if (!settledOnce) {
      settledOnce = true;
      await store.settlePendingAsk(g.id, { seq: ask.seq }, {
        status: "resolved",
        resolvedBySeq: ask.seq,
        resolvedReply: "抢先核销",
        resolvedAt: new Date().toISOString(),
      });
    }
  })();
  // 直接在两消息串行并发下验证：即使先被外部核销，也不抛 409 或伪造 replyToAskSeq。
  await pB;
  const resA = await pA;
  assert.ok("userMessage" in resA);
  // 若 pA 进锁前已完成核销，resA 不应伪造 resolvedAskSeqs；若 pA 先入锁完成核销，则合法只核销一次且不报错。
  if (resA.userMessage.meta?.replyToAskSeq !== undefined) {
    assert.equal(resA.userMessage.meta.replyToAskSeq, ask.seq);
  } else {
    assert.equal(resA.userMessage.meta?.resolvedAskSeqs, undefined);
  }
  await service.waitForIdle();
  // 再验证明确已核销 + 锁前已读旧快照（模拟 routeGroupMessage 后被抢先核销）：通过临时替换 inspectAskMessage 验证降级分支。
  const ask2 = await service.appendAndBroadcastMessage(g.id, {
    senderType: "bot",
    senderBotId: "lead-claude",
    senderName: "负责人",
    kind: "chat",
    content: "请选择方案二？",
    meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "请选择方案二？" },
  });
  const origInspect = store.inspectAskMessage.bind(store);
  store.inspectAskMessage = async (groupId, target) => {
    const live = await origInspect(groupId, target);
    if (target.seq === ask2.seq) {
      return { ...live, status: "resolved" as const };
    }
    return live;
  };
  try {
    const staleRes = await service.sendGroupMessage(g.id, {
      content: "选择方案 1：补充说明过期路由命中",
    });
    assert.ok("userMessage" in staleRes);
    assert.equal(staleRes.userMessage.meta?.replyToAskSeq, undefined);
    assert.equal(staleRes.userMessage.meta?.resolvedAskSeqs, undefined);
  } finally {
    store.inspectAskMessage = origInspect;
    void origAppend;
  }
  await service.waitForIdle();
});

test("PATROL-68：断连/重启中断后输入「继续」自动接续、连点幂等不重复派单，失效编号安全开新波次", async (t) => {
  let releaseTurn = () => {};
  let notifyTurnStarted = () => {};
  const turnStarted = new Promise<void>((resolve) => {
    notifyTurnStarted = resolve;
  });
  let holdTurn = false;
  const env = await setupEnv(async () => {
    if (holdTurn) {
      notifyTurnStarted();
      await new Promise<void>((resolve) => {
        releaseTurn = resolve;
      });
    }
    return "续跑完成";
  });
  t.after(env.cleanup);
  const { service, botGroupStore: store } = env;
  const g = await service.createGroup({
    name: "断连恢复续跑群",
    workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
  });
  const ledger = service.ledger(g.id);
  await ledger.recoverGroup();

  // 1. 构造网关重启后被标记为 interrupted_by_restart 的未完成任务
  const root = await store.appendMessage(g.id, {
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    content: "排查后端缺陷",
  });
  const task = await ledger.createTask(
    { groupId: g.id, origin: "human", taskId: `${g.id}:${root.seq}`, rootSeq: root.seq },
    ["lead-claude"],
    root.id,
    "lead-claude",
  );
  await service.initializeLedger(g.id);
  const afterRecover = await ledger.getTask(task.identity.taskId);
  assert.equal(afterRecover?.status, "interrupted_by_restart");

  // 2. 仅回复「继续」（不带 #编号），应自动锁定被中断任务并开始续跑；
  //    在途执行期间连点两次「继续」，应触发幂等保护不重复派单也不抛 503
  holdTurn = true;
  const firstContinue = await service.sendGroupMessage(g.id, { content: "继续" });
  assert.equal(firstContinue.routedBotIds.length, 1);
  await turnStarted;

  const dup1 = await service.sendGroupMessage(g.id, { content: "继续" });
  const dup2 = await service.sendGroupMessage(g.id, { content: `继续推进 #${root.seq}` });
  assert.deepEqual(dup1.routedBotIds, []);
  assert.deepEqual(dup2.routedBotIds, []);
  assert.equal(dup1.routeReason, "continue_idempotent");
  assert.equal(dup2.routeReason, "continue_idempotent");

  // 放行执行直至闭环完成，验证全程仅派发 1 次，无重复波次
  holdTurn = false;
  releaseTurn();
  await service.waitForIdle();
  assert.equal(env.sessions.calls.length, 1);
  const settled = await ledger.getTask(task.identity.taskId);
  assert.equal(settled?.status, "completed");

  // 3. 对已终态任务再发「继续推进 #旧编号」，应给清晰中文提示并安全开启新波次完成闭环
  await service.sendGroupMessage(g.id, { content: `继续推进 #${root.seq}` });
  await service.waitForIdle();
  assert.equal(env.sessions.calls.length, 2);
  const msgs = (await store.queryMessages(g.id, { limit: 30 })).messages;
  assert.ok(
    msgs.some((m) => m.senderType === "system" && m.content.includes(`原任务 #${root.seq}已完成`) && m.content.includes("开启新波次")),
    "应提示原任务已完成并开启新波次",
  );
  const allTasks = Object.values((await ledger.read()).tasks);
  assert.equal(allTasks.length, 2);
  assert.ok(allTasks.every((item) => item.status === "completed"));
});

test("PATROL-41：停摆态三通道同步、三级互斥、POST /resume 幂等/409/400 与顺延硬上限防死循环", async (t) => {
  let holdTurn = false;
  let releaseTurn = () => {};
  let notifyTurnStarted = () => {};
  let turnStarted = new Promise<void>((r) => { notifyTurnStarted = r; });

  const env = await setupEnv(async () => {
    if (holdTurn) {
      notifyTurnStarted();
      await new Promise<void>((resolve) => {
        releaseTurn = resolve;
      });
    }
    return "已继续完成";
  });
  t.after(env.cleanup);
  const { service, botGroupStore: store } = env;

  const g = await service.createGroup({
    name: "停摆状态卡测试群",
    workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }],
  });

  const pauseEvents: Array<unknown> = [];
  const unsub = service.subscribe(g.id, (ev) => {
    if (ev.type === "pause_updated") pauseEvents.push(ev.payload);
  });
  t.after(unsub);

  const postResume = (body: Record<string, unknown> = {}) => handleBotGroupRoute({
    method: "POST",
    pathname: `/botgroups/${g.id}/resume`,
    authorized: true,
    searchParams: new URLSearchParams(),
    readBody: async () => body,
  }, service);

  // 1. 重启恢复自动写入 interrupted_recovery 停摆态并广播 pause_updated
  const ledger = service.ledger(g.id);
  await ledger.recoverGroup();
  const root = await store.appendMessage(g.id, {
    senderType: "user",
    senderName: "管理员",
    kind: "chat",
    content: "执行多步排查",
  });
  await ledger.createTask(
    { groupId: g.id, origin: "human", taskId: `${g.id}:${root.seq}`, rootSeq: root.seq },
    ["lead-claude"],
    root.id,
    "lead-claude",
  );
  await service.initializeLedger(g.id);

  const viewAfterRecover = await service.getGroup(g.id);
  const initialPause = viewAfterRecover?.stats.pauseState;
  assert.ok(initialPause, "重启恢复后 stats.pauseState 必须存在");
  assert.equal(initialPause?.reason, "interrupted_recovery");
  assert.equal(initialPause?.taskRootSeq, root.seq);
  assert.equal(initialPause?.canContinue, true);
  assert.ok(pauseEvents.some((p) => (p as { pauseState?: { reason?: string } }).pauseState?.reason === "interrupted_recovery"));

  // 2. 三级互斥：存在 pendingAsk 时，服务端 buildPublicView 不得透出 pauseState
  const askMsg = await store.appendMessage(g.id, {
    senderType: "bot",
    senderBotId: "lead-claude",
    senderName: "Lead",
    kind: "chat",
    content: "请选择方案",
    meta: { askUser: true, askUserStatus: "pending", askUserQuestion: "请选择方案" },
  });
  const viewWithAsk = await service.getGroup(g.id);
  assert.equal(viewWithAsk?.stats.pendingAskCount, 1);
  assert.equal(Object.hasOwn(viewWithAsk!.stats, "pauseState"), true, "stats 必须始终显式携带 pauseState 键");
  assert.equal(viewWithAsk?.stats.pauseState, null, "存在 pendingAsk 时三级互斥输出 pauseState: null");
  const resumeBlockedByAsk = await postResume({ pauseId: initialPause!.id });
  assert.equal(resumeBlockedByAsk?.status, 400);
  assert.equal((resumeBlockedByAsk?.body as { error?: string }).error, "botgroup_resume_not_allowed");
  await service.dismissAskUser(g.id, askMsg.seq);
  const viewAfterDismiss = await service.getGroup(g.id);
  assert.equal(viewAfterDismiss?.stats.pauseState?.id, initialPause?.id, "待拍板消除后应恢复展示停摆态");

  // 3. 并发双击 POST /resume：只有 1 个成功返回 200，另一个立即被 resumingGroupIds 互斥锁拦截返 409
  holdTurn = true;
  turnStarted = new Promise<void>((r) => { notifyTurnStarted = r; });
  const [r1, r2] = await Promise.all([
    postResume({ pauseId: initialPause!.id }),
    postResume({ pauseId: initialPause!.id }),
  ]);
  const statuses = [r1?.status, r2?.status].sort();
  assert.deepEqual(statuses, [200, 409], "并发双击 /resume 必须 1 成功 1 拦截 409");
  const okRes = r1?.status === 200 ? r1 : r2;
  const conflictRes = r1?.status === 409 ? r1 : r2;
  assert.equal((okRes?.body as { resumed?: boolean; pauseState?: unknown }).resumed, true);
  assert.equal((okRes?.body as { pauseState?: unknown }).pauseState, null);
  assert.equal((conflictRes?.body as { error?: string }).error, "botgroup_already_running");
  await turnStarted;

  const busyResume = await postResume({ pauseId: initialPause!.id });
  assert.equal(busyResume?.status, 409);
  assert.equal((busyResume?.body as { error?: string }).error, "botgroup_already_running");

  holdTurn = false;
  releaseTurn();
  await service.waitForIdle();

  // 4. 已核销的 pauseId 再次调用 /resume 幂等返回 200 alreadyResumed
  const idempotentResume = await postResume({ pauseId: initialPause!.id });
  assert.equal(idempotentResume?.status, 200);
  assert.equal((idempotentResume?.body as { alreadyResumed?: boolean }).alreadyResumed, true);

  // 5. all_passed 停摆态返回 400 botgroup_resume_not_allowed
  await store.setPauseState(g.id, {
    id: "pause_999_all_passed",
    reason: "all_passed",
    summary: "当前成员均已跳过本轮，请 @指定成员 或补充具体说明后继续",
    canContinue: false,
    pausedAt: new Date().toISOString(),
  });
  const blockedAllPassed = await postResume({ pauseId: "pause_999_all_passed" });
  assert.equal(blockedAllPassed?.status, 400);
  assert.equal((blockedAllPassed?.body as { error?: string }).error, "botgroup_resume_not_allowed");

  // 6. hop_limit 达最大顺延次数（3 次）时返回 400 防真死循环
  await store.setPauseState(g.id, {
    id: "pause_1000_hop_limit",
    reason: "hop_limit",
    summary: "已达连续顺延上限",
    extensionCount: 3,
    canContinue: true,
    pausedAt: new Date().toISOString(),
  });
  const blockedLimit = await postResume({ pauseId: "pause_1000_hop_limit" });
  assert.equal(blockedLimit?.status, 400);
  assert.equal((blockedLimit?.body as { error?: string }).error, "botgroup_resume_not_allowed");

  // 7. sendGroupMessage 抛错时必须保留原 pauseState 且不消耗顺延配额，允许用户重试恢复
  await store.setPauseState(g.id, {
    id: "pause_1001_hop_limit",
    reason: "hop_limit",
    summary: "本轮协作已达自动推进上限",
    extensionCount: 2,
    canContinue: true,
    pausedAt: new Date().toISOString(),
  });
  const origSend = service.sendGroupMessage.bind(service);
  let failOnce = true;
  (service as unknown as { sendGroupMessage: typeof service.sendGroupMessage }).sendGroupMessage = (async (...args: Parameters<typeof service.sendGroupMessage>) => {
    if (failOnce) {
      failOnce = false;
      throw new BotGroupValidationError("模拟短暂异常", "botgroup_ledger_unavailable", 503);
    }
    return origSend(...args);
  }) as typeof service.sendGroupMessage;
  try {
    const failedResume = await postResume({ pauseId: "pause_1001_hop_limit" });
    assert.equal(failedResume?.status, 503);
    const afterFailView = await service.getGroup(g.id);
    assert.equal(afterFailView?.stats.pauseState?.id, "pause_1001_hop_limit", "失败时必须保留原 pauseState 供重试");

    const retryResume = await postResume({ pauseId: "pause_1001_hop_limit" });
    assert.equal(retryResume?.status, 200);
    assert.equal((retryResume?.body as { resumed?: boolean }).resumed, true);
    await service.waitForIdle();
  } finally {
    (service as unknown as { sendGroupMessage: typeof service.sendGroupMessage }).sendGroupMessage = origSend;
  }

  // 8. resetGroupContext 自动清空 pauseState，stats 显式输出 pauseState: null
  await service.resetGroupContext(g.id);
  const viewAfterReset = await service.getGroup(g.id);
  assert.equal(Object.hasOwn(viewAfterReset!.stats, "pauseState"), true);
  assert.equal(viewAfterReset?.stats.pauseState, null);
});

test("任务看板继续：双端并发、幂等键、待拍板隔离、版本广播和失败波次结算", async t => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const env = await setupEnv(async () => { await hold; return "已修复"; });
  const { service, botGroupStore: store } = env;
  t.after(async () => { release(); await service.waitForIdle(); await env.cleanup(); });
  const g = await service.createGroup({ name: "看板重试", workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }] });
  await service.initializeLedger(g.id);
  const ledger = service.ledger(g.id);
  const root = await store.appendMessage(g.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "排查异常" });
  const record = await ledger.createTask({ groupId: g.id, origin: "human", taskId: `${g.id}:${root.seq}`, rootSeq: root.seq },
    ["lead-claude"], root.id, "lead-claude");
  const error = await store.appendMessage(g.id, { senderType: "bot", senderName: "研发", senderBotId: "lead-claude",
    kind: "chat", content: "失败", meta: { interrupted: true, sourceMessageSeqs: [root.seq] } });
  await ledger.recordOutcome(record.identity.taskId, undefined, { botId: "lead-claude", intentId: record.intents[0]!.intentId,
    status: "failed", resultSeq: error.seq });
  const other = await store.appendMessage(g.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "另一项工作" });
  const ask = await store.appendMessage(g.id, { senderType: "bot", senderBotId: "lead-claude", senderName: "研发", kind: "chat",
    content: "请确认", meta: { askUser: true, askUserQuestion: "是否继续？", sourceMessageSeqs: [other.seq] } });
  const board = await service.getTaskBoard({ groupId: g.id });
  const card = board.tasks.find(task => task.rootSeq === root.seq)!;
  assert.equal(card.canResume, true);
  const events: unknown[] = [];
  const notices: number[] = [];
  service.subscribe(g.id, event => { if (event.type === "task_board_changed") events.push(event.payload); });
  service.onGroupUpdate(event => { if (event.reason === "task_board_changed") notices.push(event.boardVersion!); });
  const post = async (clientRequestId: string, taskId = card.id, api = "", authorized = true) => {
    const res = await handleBotGroupRoute({ method: "POST", authorized,
      pathname: api + "/botgroups/" + g.id + "/task-board/tasks/" + taskId + "/resume",
      searchParams: new URLSearchParams(), readBody: async limit => {
        assert.equal(limit, 8192);
        return { clientRequestId, expectedUpdatedAt: "old" };
      } }, service);
    assert.ok(res);
    return { status: res.status, body: res.body as Record<string, any> };
  };
  const key = "request-one";
  assert.equal((await post(key, card.id, "", false)).status, 401);
  assert.equal((await post("bad")).body.error, "botgroup_invalid_client_request_id");
  const waitingId = board.tasks.find(task => task.rootSeq === other.seq)!.id;
  assert.equal((await post("waiting-key", waitingId)).body.error, "botgroup_task_waiting_user");
  const [first, duplicate, collision, conflict] = await Promise.all([
    post(key, card.id, "/api"), post(key), post("request-two"), post(key, waitingId),
  ]);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.strategy, "continue_task");
  assert.equal(first.body.task.effectiveStatus, "running");
  assert.equal(first.body.task.canResume, false);
  assert.ok(first.body.boardVersion > board.boardVersion!);
  assert.equal(first.body.serverBootId, board.serverBootId);
  assert.ok(notices.includes(first.body.boardVersion));
  assert.ok(events.some(e => (e as { boardVersion: number }).boardVersion === first.body.boardVersion));
  assert.equal(duplicate.body.deduped, true);
  assert.equal(collision.status, 409);
  assert.equal(collision.body.error, "botgroup_task_already_running");
  assert.equal(collision.body.task.id, card.id);
  assert.equal(conflict.body.error, "botgroup_resume_id_conflict");
  assert.equal((await post(key, waitingId)).status, 409);
  assert.equal((await post("request-three")).body.alreadyRunning, true);
  assert.equal((await post(key)).body.deduped, true);
  assert.deepEqual((await store.getMessageIndex(g.id)).pendingAsks?.map(a => a.seq), [ask.seq]);
  release();
  await service.waitForIdle();
  assert.equal(env.sessions.calls.length, 1);
  const settled = await ledger.getTask(record.identity.taskId);
  assert.equal(settled?.status, "completed");
  assert.equal(settled?.resumedFromWaveOrdinal, 2);
  assert.deepEqual(settled?.intents.map(i => i.status), ["failed", "completed"]);
  const after = await service.getTaskBoard({ groupId: g.id });
  assert.equal(after.tasks.length, 2);
  assert.equal(after.tasks.find(task => task.id === card.id)?.effectiveStatus, "done");
});

test("任务看板继续：原波次分支齐备时仅重试汇总，无新增管理员消息", async t => {
  let count = 0;
  const env = await setupEnv(() => {
    count++;
    if (count > 2 && count <= 5) throw new Error("context_length_exceeded");
    return count <= 2 ? "分支完成" : "汇总完成";
  });
  const { service } = env;
  t.after(async () => { await service.waitForIdle(); await env.cleanup(); });
  const g = await service.createGroup({ name: "看板继续汇总", workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" }, members: [
      { botId: "lead-claude", role: "lead", handle: "lead" }, { botId: "qa-gemini", role: "reviewer", handle: "qa" }] });
  await service.sendGroupMessage(g.id, { content: "@lead @qa 核实需求" });
  await service.waitForIdle();
  const [card] = (await service.getTaskBoard({ groupId: g.id })).tasks;
  assert.equal(card?.resumeStrategy, "retry_synthesis");
  const result = await service.resumeTaskBoardTask(g.id, card!.id);
  assert.equal(result.strategy, "retry_synthesis");
  assert.equal(result.messageSeq, card!.latestSeq);
  await service.waitForIdle();
  assert.equal(count, 6);
  assert.equal((await service.getTimeline(g.id)).messages.filter(m => m.senderType === "user").length, 1);
  assert.equal((await service.getTaskBoard({ groupId: g.id })).tasks[0]?.effectiveStatus, "done");
});

test("任务看板继续：单成员群显式、裸继续和引用错误均复用中断原卡", async t => {
  const env = await setupEnv(() => "续跑成功");
  const { service, botGroupStore: store } = env;
  t.after(async () => { await service.waitForIdle(); await env.cleanup(); });
  const g = await service.createGroup({ name: "群内继续", workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [{ botId: "lead-claude", role: "lead", handle: "lead" }] });
  await service.initializeLedger(g.id);
  const ledger = service.ledger(g.id);
  for (const status of ["failed", "cancelled", "needs_attention"] as const) {
    const at = new Date(Date.now() - 2 * 3600000).toISOString();
    const root = await store.appendMessage(g.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "新需求 " + status }, at);
    const record = await ledger.createTask({ groupId: g.id, origin: "human", taskId: `${g.id}:${root.seq}`, rootSeq: root.seq },
      ["lead-claude"], root.id, "lead-claude");
    const error = await store.appendMessage(g.id, { senderType: "bot", senderName: "研发", senderBotId: "lead-claude",
      kind: "chat", content: "失败", meta: { interrupted: true, sourceMessageSeqs: [root.seq] } }, at);
    await ledger.write(file => {
      const task = file.tasks[record.identity.taskId]!;
      task.status = status;
      task.intents[0]!.status = status === "cancelled" ? "cancelled" : "failed";
      task.updatedAt = at;
    });
    const send = await service.sendGroupMessage(g.id, status === "needs_attention" ?
      { content: "排查一下原因", replyToSeq: error.seq } :
      { content: status === "failed" ? "接着做" : "继续推进 #" + root.seq });
    assert.equal(send.userMessage.meta?.continueTaskRootSeq, root.seq);
    await service.waitForIdle();
    assert.equal((await ledger.getTask(record.identity.taskId))?.status, "completed");
    const board = await service.getTaskBoard({ groupId: g.id, range: "7d" });
    assert.equal(board.tasks.find(task => task.rootSeq === root.seq)?.effectiveStatus, "done");
  }
  assert.equal(Object.keys((await ledger.read()).tasks).length, 3);
});

test("任务看板继续：部分取消只补派缺失成员，僵死波次隔离，顺延失败复用已落盘消息", async t => {
  const env = await setupEnv(() => "完成");
  const { service, botGroupStore: store } = env;
  t.after(async () => { await service.waitForIdle(); await env.cleanup(); });
  const g = await service.createGroup({ name: "继续补派", workspacePath: env.repoDir,
    orchestration: { taskIsolationMode: "enforced" }, members: [
      { botId: "lead-claude", role: "lead", handle: "lead" }, { botId: "qa-gemini", role: "reviewer", handle: "qa" }] });
  await service.initializeLedger(g.id);
  const ledger = service.ledger(g.id);
  const read = async (seq: number) => (await service.getTaskBoard({ groupId: g.id })).tasks.find(card => card.rootSeq === seq)!;
  for (const mode of ["partial", "stale", "limit"] as const) {
    const msg = await store.appendMessage(g.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "新需求 " + mode });
    const record = await ledger.createTask({ groupId: g.id, origin: "human", taskId: `${g.id}:${msg.seq}`, rootSeq: msg.seq },
      mode === "partial" ? ["lead-claude", "qa-gemini"] : ["lead-claude"], msg.id, "lead-claude");
    if (mode === "partial") await store.appendMessage(g.id, { senderType: "bot", senderName: "研发", senderBotId: "lead-claude",
      kind: "chat", content: "已完成分支", meta: { sourceMessageSeqs: [msg.seq] } });
    await ledger.write(file => {
      const task = file.tasks[record.identity.taskId]!;
      if (mode === "stale") {
        task.updatedAt = new Date(Date.now() - 11 * 60000).toISOString();
      } else if (mode === "partial") {
        task.status = "completed";
        task.intents[0]!.status = "completed";
        task.intents[1]!.status = "cancelled";
        Object.values(task.waves)[0]!.synthesisState = "settled";
      } else {
        task.status = "needs_attention";
        task.attentionReason = "max_hops";
        task.intents[0]!.status = "completed";
        task.pauseExtensionCount = 2;
      }
    });
    const card = await read(msg.seq);
    assert.equal(card.canResume, true, mode);
    const resume = () => service.resumeTaskBoardTask(g.id, card.id, { clientRequestId: "request-" + mode });
    if (mode === "limit") {
      await store.setPauseState(g.id, { id: "pause-test", reason: "hop_limit", taskRootSeq: msg.seq, summary: "顺延",
        canContinue: true, extensionCount: 2, pausedAt: new Date().toISOString() });
      const original = service.ledger.bind(service);
      const fail = t.mock.method(service, "ledger", (id: string) => {
        const l = original(id);
        l.update = async () => { throw new BotGroupValidationError("登记失败", "botgroup_ledger_unavailable", 503); };
        return l;
      });
      await assert.rejects(resume, { code: "botgroup_ledger_unavailable" });
      fail.mock.restore();
      assert.equal((await ledger.getTask(record.identity.taskId))?.pauseExtensionCount, 2);
      assert.equal((await store.getMessageIndex(g.id)).pauseState?.id, "pause-test");
    }
    const result = await resume();
    assert.equal(result.task.id, card.id);
    await service.waitForIdle();
    const final = await ledger.getTask(record.identity.taskId);
    assert.equal(final?.status, "completed", mode);
    assert.equal((await read(msg.seq)).effectiveStatus, "done");
    assert.equal(final?.resumedFromWaveOrdinal, 2);
    assert.deepEqual(final?.intents.filter(i => i.waveKey.endsWith(":2")).map(i => i.targetBotId),
      [mode === "partial" ? "qa-gemini" : "lead-claude"]);
    if (mode === "limit") {
      assert.equal(final?.pauseExtensionCount, 3);
      assert.ok(!(await store.getMessageIndex(g.id)).pauseState);
      const messages = (await service.getTimeline(g.id)).messages.filter(m => m.meta?.continueTaskRootSeq === msg.seq);
      assert.equal(messages.length, 1);
      await ledger.update(record.identity.taskId, undefined, task => {
        task.status = "needs_attention";
        task.attentionReason = "pingpong_limit";
      });
      assert.equal((await read(msg.seq)).resumeBlockReason, "extension_limit_reached");
      await assert.rejects(service.resumeTaskBoardTask(g.id, card.id), { code: "botgroup_task_not_resumable" });
    }
  }
});
