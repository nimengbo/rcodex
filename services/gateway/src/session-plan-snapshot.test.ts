import { waitForTestState } from "./test-support/wait.test.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import { AcpSessionLifecycle } from "./acp/acp-session-lifecycle.js";
import { ANTIGRAVITY_ACP_PROFILE } from "./acp/profiles/antigravity-profile.js";
import type { AntigravityRuntimeClient, AntigravityRuntimeEvent } from "./antigravity-runtime-client.js";
import { ApprovalStore } from "./approval-store.js";
import { applyServerMessageToLiveActivity } from "./botgroup/botgroup-live.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import type { BotGroupLiveMemberActivity } from "./botgroup/botgroup-types.js";
import { ClaudeCodeRuntimeClient } from "./claude-code-runtime-client.js";
import { CodexSessionManager } from "./codex-session-manager.js";
import { loadGatewayConfig } from "./config.js";
import { InputRequestStore } from "./input-request-store.js";
import type { PlanSnapshot, ServerMessage } from "./protocol.js";
import type { RemoteSession } from "./session.js";
import { SessionHistoryStore } from "./session-history.js";
import { SessionInputService } from "./session-input-service.js";
import { SessionStore } from "./session-store.js";
import { SessionEventPublisher } from "./session/session-event-publisher.js";
import {
  extractLatestPlanFromSessionEvents,
  finalizePlanSnapshot,
  isPlanToolName,
  MAX_PLAN_EXPLANATION_CHARS,
  MAX_PLAN_STEP_CHARS,
  MAX_PLAN_STEPS,
  normalizeSessionPlanPayload,
  toPlanSnapshot,
} from "./session/session-plan-snapshot.js";
import type { ContinueSessionRequest, StartSessionRequest, SteerSessionRequest } from "./codex-session-manager.js";
import type { SessionTimelineEntry } from "./session-history.js";
import { TaskBotService, type TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

// ── 1. session-plan-snapshot 纯函数与 SessionEventPublisher 统一裁剪 ──────────

test("session-plan-snapshot 支持 24 条截断、120/200 码点裁剪、空数组清空与终态收口", () => {
  const longExplanation = `  ${"🚀".repeat(205)}  `;
  const longStep = `  第一行   第二行\n${"字".repeat(130)}  `;
  const rawSteps = [
    { step: "   ", status: "pending" as const },
    { step: longStep, status: "in_progress" as unknown as "inProgress" },
    ...Array.from({ length: 28 }, (_, idx) => ({
      step: `步骤 ${idx + 2}`,
      status: (idx % 2 === 0 ? "completed" : "pending") as "completed" | "pending",
    })),
  ];

  const normalized = normalizeSessionPlanPayload({
    sessionId: "sess-1",
    threadId: "thr-1",
    turnId: "turn-1",
    explanation: longExplanation,
    steps: rawSteps,
  });

  assert.equal(normalized.steps.length, MAX_PLAN_STEPS);
  assert.equal([...(normalized.explanation ?? "")].length, MAX_PLAN_EXPLANATION_CHARS);
  assert.ok(normalized.explanation?.endsWith("…"));
  assert.equal(normalized.steps[0]?.status, "inProgress");
  assert.equal([...(normalized.steps[0]?.step ?? "")].length, MAX_PLAN_STEP_CHARS);
  assert.match(normalized.steps[0]?.step ?? "", /^第一行 第二行 /);
  assert.ok(normalized.steps[0]?.step.endsWith("…"));

  // 空步骤数组返回 undefined（隐藏托盘）
  assert.equal(toPlanSnapshot({ explanation: "ok", steps: [{ step: "  ", status: "pending" }] }, "2026-12-13T00:00:00.000Z"), undefined);

  const snapshot = toPlanSnapshot(normalized, "2026-12-13T00:00:00.000Z");
  assert.ok(snapshot);
  assert.equal(snapshot.interrupted, undefined);

  // 正常收口全绿且省略 interrupted
  const completed = finalizePlanSnapshot(snapshot, "completed");
  assert.ok(completed);
  assert.equal(completed.interrupted, undefined);
  assert.ok(completed.steps.every((s) => s.status === "completed"));

  // 中断收口保留各步骤真实状态并设 interrupted: true
  const interrupted = finalizePlanSnapshot(snapshot, "interrupted");
  assert.ok(interrupted);
  assert.equal(interrupted.interrupted, true);
  assert.equal(interrupted.steps[0]?.status, "inProgress");
  assert.equal(interrupted.steps[2]?.status, "pending");

  // SessionEventPublisher 入口强制执行裁剪
  const published: ServerMessage[] = [];
  const publisher = new SessionEventPublisher({
    historyStore: new SessionHistoryStore(),
    sessionInputs: { setPendingTurn: () => {}, closeInactive: () => {} } as unknown as SessionInputService,
    getSessionById: () => undefined,
    onSessionFinishedBeforeEmit: () => {},
    onSessionFinishedAfterEmit: () => {},
  });
  publisher.onSessionEvent((msg) => published.push(msg));
  publisher.emitSessionPlanUpdated({
    sessionId: "sess-pub",
    threadId: "thr-pub",
    turnId: "turn-pub",
    explanation: longExplanation,
    steps: rawSteps,
  });
  const planMsg = published.find((m) => m.type === "session-plan-updated");
  assert.ok(planMsg && planMsg.type === "session-plan-updated");
  assert.equal(planMsg.payload.steps.length, MAX_PLAN_STEPS);
  assert.equal([...(planMsg.payload.explanation ?? "")].length, MAX_PLAN_EXPLANATION_CHARS);
});

// ── 2. Claude Code TodoWrite 归一化、子代理隔离与完成/失败收口 ───────────────

test("Claude TodoWrite 归一化过滤 deleted 与子代理隔离，正常完成自动收口、失败不误标完成", async (t) => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-claude-plan-"));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));

  const createManager = (
    messageFactory: () => AsyncGenerator<Record<string, unknown>, void, void>,
  ) => {
    const claudeClient = new ClaudeCodeRuntimeClient(
      loadGatewayConfig({
        GATEWAY_ENABLE_CLAUDE_CODE: "true",
        GATEWAY_DATA_DIR: workspace,
        GATEWAY_ALLOWED_PATHS: workspace,
      }),
      (() => Object.assign(messageFactory(), { interrupt: async () => {} }) as never) as typeof query,
    );
    const fakeCodexAppServer = {
      onNotification: () => {},
      onServerRequest: () => {},
      request: async () => ({}),
    } as never;
    const manager = new CodexSessionManager(
      loadGatewayConfig({
        GATEWAY_ENABLE_CLAUDE_CODE: "true",
        GATEWAY_DATA_DIR: workspace,
        GATEWAY_ALLOWED_PATHS: workspace,
      }),
      new SessionStore([]),
      new ApprovalStore(),
      new InputRequestStore(),
      new SessionHistoryStore(),
      fakeCodexAppServer,
      claudeClient,
    );
    const events: ServerMessage[] = [];
    manager.onSessionEvent((e) => events.push(e));
    return { manager, events };
  };

  // 场景 A：主会话 TodoWrite + deleted 过滤 + 重复去重 + 子代理隔离 + 正常完成收口
  {
    const { manager, events } = createManager(async function* () {
      yield { type: "system", subtype: "init", session_id: "claude-p-1" };
      // 子代理 TodoWrite 必须被严格隔离
      yield {
        type: "assistant",
        session_id: "claude-p-1",
        parent_tool_use_id: "subagent-tool-1",
        message: {
          role: "assistant",
          content: [{
            type: "tool_use",
            id: "tu-child",
            name: "TodoWrite",
            input: { todos: [{ content: "子代理任务不能污染父会话", status: "in_progress" }] },
          }],
        },
      };
      // 主会话 TodoWrite（含 deleted 过滤与 content/activeForm 优先级）
      const mainTodoMsg = {
        type: "assistant",
        session_id: "claude-p-1",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          content: [{
            type: "tool_use",
            id: "tu-main-1",
            name: "TodoWrite",
            input: {
              todos: [
                { content: "已废弃步骤", status: "deleted" },
                { content: "读取代码", activeForm: "正在读取代码", status: "completed" },
                { content: "实现核心逻辑", activeForm: "正在实现", status: "in_progress" },
                { activeForm: "补充自动化单测", status: "pending" },
              ],
            },
          }],
        },
      };
      yield mainTodoMsg;
      // 同一 turn 内重复完全相同的 assistant 帧应被去重
      yield mainTodoMsg;
      yield { type: "result", subtype: "success", session_id: "claude-p-1", result: "完成" };
    });

    const finished = new Promise<void>((resolve) => {
      manager.onSessionEvent((e) => {
        if (e.type === "session-finished") resolve();
      });
    });
    await manager.startSession({
      provider: "claude-code",
      workspacePath: workspace,
      prompt: "run plan",
    });
    await finished;

    const planEvents = events.filter((e) => e.type === "session-plan-updated");
    // 1 次实时 TodoWrite + 1 次 completed 自动收口（重复帧和子代理均被过滤）
    assert.equal(planEvents.length, 2);
    assert.deepEqual(planEvents[0]?.payload.steps, [
      { step: "读取代码", status: "completed" },
      { step: "实现核心逻辑", status: "inProgress" },
      { step: "补充自动化单测", status: "pending" },
    ]);
    assert.ok(planEvents[1]?.payload.steps.every((s) => s.status === "completed"));
    const finishedIdx = events.findIndex((e) => e.type === "session-finished");
    const lastPlanIdx = events.map((e) => e.type).lastIndexOf("session-plan-updated");
    assert.ok(lastPlanIdx >= 0 && lastPlanIdx < finishedIdx);
  }

  // 场景 B：失败轮次绝不把未完成步骤误标为 completed
  {
    const { manager, events } = createManager(async function* () {
      yield { type: "system", subtype: "init", session_id: "claude-p-2" };
      yield {
        type: "assistant",
        session_id: "claude-p-2",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          content: [{
            type: "tool_use",
            id: "tu-main-2",
            name: "TodoWrite",
            input: {
              todos: [
                { content: "步骤一", status: "completed" },
                { content: "步骤二", status: "in_progress" },
              ],
            },
          }],
        },
      };
      yield { type: "result", subtype: "error_during_execution", is_error: true, session_id: "claude-p-2", result: "boom" };
    });

    const finished = new Promise<void>((resolve) => {
      manager.onSessionEvent((e) => {
        if (e.type === "session-finished") resolve();
      });
    });
    await manager.startSession({
      provider: "claude-code",
      workspacePath: workspace,
      prompt: "fail plan",
    });
    await finished;

    const planEvents = events.filter((e) => e.type === "session-plan-updated");
    assert.equal(planEvents.length, 1);
    assert.equal(planEvents[0]?.payload.steps[1]?.status, "inProgress");
  }

  // 场景 C：TodoWrite({ todos: [] }) 允许发射空数组清空托盘
  {
    const { manager, events } = createManager(async function* () {
      yield { type: "system", subtype: "init", session_id: "claude-p-3" };
      yield {
        type: "assistant",
        session_id: "claude-p-3",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          content: [{
            type: "tool_use",
            id: "tu-main-3",
            name: "TodoWrite",
            input: { todos: [{ content: "临时步骤", status: "in_progress" }] },
          }],
        },
      };
      yield {
        type: "assistant",
        session_id: "claude-p-3",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          content: [{
            type: "tool_use",
            id: "tu-main-4",
            name: "TodoWrite",
            input: { todos: [] },
          }],
        },
      };
      yield { type: "result", subtype: "success", session_id: "claude-p-3", result: "cleared" };
    });

    const finished = new Promise<void>((resolve) => {
      manager.onSessionEvent((e) => {
        if (e.type === "session-finished") resolve();
      });
    });
    await manager.startSession({
      provider: "claude-code",
      workspacePath: workspace,
      prompt: "clear plan",
    });
    await finished;

    const planEvents = events.filter((e) => e.type === "session-plan-updated");
    assert.equal(planEvents.length, 2);
    assert.deepEqual(planEvents[1]?.payload.steps, []);
  }
});

// ── 3. Antigravity / ACP 正常结束自动收口 ────────────────────────────────────

test("Antigravity / ACP 仅在 status === completed 时触发 completePlan 收口", () => {
  const listeners = new Set<(event: AntigravityRuntimeEvent) => void>();
  const fakeRuntime = {
    onEvent(listener: (event: AntigravityRuntimeEvent) => void) {
      listeners.add(listener);
    },
    resolvePermission: () => true,
  } as unknown as AntigravityRuntimeClient;

  const sessions = new SessionStore([
    {
      id: "sess-acp-1",
      title: "ACP Plan",
      provider: "antigravity",
      providerConfigId: "prov-agy",
      providerSessionId: "native-acp-1",
      workspacePath: "/tmp",
      prompt: "test",
      status: "running",
      activeTurnId: "turn-acp-1",
      createdAt: "2026-12-13T00:00:00.000Z",
      lastUpdatedAt: "2026-12-13T00:00:00.000Z",
    },
    {
      id: "sess-acp-2",
      title: "ACP Failed Plan",
      provider: "antigravity",
      providerConfigId: "prov-agy",
      providerSessionId: "native-acp-2",
      workspacePath: "/tmp",
      prompt: "test",
      status: "running",
      activeTurnId: "turn-acp-2",
      createdAt: "2026-12-13T00:00:00.000Z",
      lastUpdatedAt: "2026-12-13T00:00:00.000Z",
    },
  ]);

  const published: ServerMessage[] = [];
  const publisher = new SessionEventPublisher({
    historyStore: new SessionHistoryStore(),
    sessionInputs: { setPendingTurn: () => {}, closeInactive: () => {} } as unknown as SessionInputService,
    getSessionById: (id) => sessions.getSessionById(id),
    onSessionFinishedBeforeEmit: () => {},
    onSessionFinishedAfterEmit: () => {},
  });
  publisher.onSessionEvent((msg) => published.push(msg));

  new AcpSessionLifecycle(
    ANTIGRAVITY_ACP_PROFILE,
    fakeRuntime,
    sessions,
    new ApprovalStore(),
    {
      started: (s) => publisher.emitSessionStarted(s),
      status: (s) => publisher.emitSessionStatus(s),
      finished: (s) => publisher.emitSessionFinished(s, null),
      input: () => {},
      output: (o) => publisher.emitSessionOutput(o),
      plan: (p) => publisher.emitSessionPlanUpdated(p),
      completePlan: (sid, tid) => publisher.emitCompletedSessionPlanIfNeeded(sid, tid),
      approval: () => {},
      resolved: () => {},
    },
  );

  const emit = (ev: AntigravityRuntimeEvent) => {
    for (const l of listeners) l(ev);
  };

  // 会话 1：发射未完成计划 -> finished(completed) -> 应补发全 completed 计划
  emit({
    type: "output",
    sessionId: "sess-acp-1",
    providerSessionId: "native-acp-1",
    turnId: "turn-acp-1",
    output: {
      eventType: "turn/plan/updated",
      chunk: "",
      jsonPayload: {
        plan: [
          { step: "检查配置", status: "completed" },
          { step: "输出分析", status: "inProgress" },
        ],
      },
    },
  });
  emit({
    type: "finished",
    sessionId: "sess-acp-1",
    providerSessionId: "native-acp-1",
    turnId: "turn-acp-1",
    status: "completed",
  });

  const s1Plans = published.filter((m) => m.type === "session-plan-updated" && m.sessionId === "sess-acp-1");
  assert.equal(s1Plans.length, 2);
  assert.deepEqual(s1Plans[1]?.payload.steps, [
    { step: "检查配置", status: "completed" },
    { step: "输出分析", status: "completed" },
  ]);

  // 会话 2：发射未完成计划 -> finished(failed) -> 不得对齐完成
  emit({
    type: "output",
    sessionId: "sess-acp-2",
    providerSessionId: "native-acp-2",
    turnId: "turn-acp-2",
    output: {
      eventType: "turn/plan/updated",
      chunk: "",
      jsonPayload: {
        plan: [{ step: "失败步骤", status: "inProgress" }],
      },
    },
  });
  emit({
    type: "finished",
    sessionId: "sess-acp-2",
    providerSessionId: "native-acp-2",
    turnId: "turn-acp-2",
    status: "failed",
    error: "err",
  });

  const s2Plans = published.filter((m) => m.type === "session-plan-updated" && m.sessionId === "sess-acp-2");
  assert.equal(s2Plans.length, 1);
  assert.equal(s2Plans[0]?.payload.steps[0]?.status, "inProgress");
});

// ── 4. TaskBot 实时态、复用会话跨轮隔离、正常留档与手动停止留档 ─────────────

class PlanMockSessionManager implements TaskBotSessionManager {
  private seq = 0;
  private readonly sessions = new Map<string, RemoteSession>();
  private readonly events = new Map<string, SessionTimelineEntry[]>();
  private readonly listeners = new Set<(msg: ServerMessage) => void>();
  private readonly terminalResolvers = new Map<string, Array<(sess: RemoteSession) => void>>();

  async startSession(input: StartSessionRequest): Promise<RemoteSession> {
    this.seq += 1;
    const id = `tb-sess-${this.seq}`;
    const now = new Date().toISOString();
    const sess: RemoteSession = {
      id,
      sessionType: "development",
      title: input.title ?? "tb",
      workspacePath: input.workspacePath,
      provider: input.provider ?? "codex",
      providerConfigId: input.providerConfigId,
      status: "running",
      activeTurnId: `turn-${this.seq}`,
      createdAt: now,
      updatedAt: now,
      events: [],
      approvals: [],
    };
    this.sessions.set(id, sess);
    this.events.set(id, []);
    return sess;
  }

  async continueSession(input: ContinueSessionRequest): Promise<RemoteSession | undefined> {
    const sess = this.sessions.get(input.sessionId);
    if (!sess) return undefined;
    sess.status = "running";
    sess.activeTurnId = `turn-cont-${Date.now()}`;
    return sess;
  }

  async steerSession(input: SteerSessionRequest): Promise<RemoteSession | undefined> {
    return this.sessions.get(input.sessionId);
  }

  emitPlan(sessionId: string, steps: Array<{ step: string; status: "pending" | "inProgress" | "completed" }>, explanation: string | null = null): void {
    const sess = this.sessions.get(sessionId);
    const msg: ServerMessage = {
      type: "session-plan-updated",
      sessionId,
      timestamp: new Date().toISOString(),
      payload: {
        sessionId,
        threadId: "thr",
        turnId: sess?.activeTurnId ?? "turn-1",
        explanation,
        steps,
      },
    };
    const list = this.events.get(sessionId) ?? [];
    list.push({ sequence: list.length + 1, message: msg } as unknown as SessionTimelineEntry);
    this.events.set(sessionId, list);
    for (const listener of this.listeners) listener(msg);
  }

  emitToolCall(sessionId: string, toolName: string): void {
    const msg: ServerMessage = {
      type: "session-output",
      sessionId,
      timestamp: new Date().toISOString(),
      payload: {
        eventType: "item/completed",
        chunk: "",
        jsonPayload: {
          item: { id: `tool-${Date.now()}`, type: "toolCall", name: toolName, status: "completed" },
        },
      },
    };
    const list = this.events.get(sessionId) ?? [];
    list.push({ sequence: list.length + 1, message: msg } as unknown as SessionTimelineEntry);
    this.events.set(sessionId, list);
    for (const listener of this.listeners) listener(msg);
  }

  completeSession(sessionId: string, answer: string): void {
    const sess = this.sessions.get(sessionId);
    if (!sess) return;
    sess.status = "completed";
    sess.activeTurnId = undefined;
    const msg: ServerMessage = {
      type: "session-output",
      sessionId,
      timestamp: new Date().toISOString(),
      payload: {
        eventType: "item/completed",
        chunk: "",
        jsonPayload: {
          item: { type: "agentMessage", phase: "final_answer", text: answer },
        },
      },
    };
    const list = this.events.get(sessionId) ?? [];
    list.push({ sequence: list.length + 1, message: msg } as unknown as SessionTimelineEntry);
    this.events.set(sessionId, list);
    for (const resolve of this.terminalResolvers.get(sessionId) ?? []) resolve(sess);
    this.terminalResolvers.delete(sessionId);
  }

  getSessionById(sessionId: string): RemoteSession | undefined {
    return this.sessions.get(sessionId);
  }

  listRecentSessionEvents(sessionId: string, limit = 100): SessionTimelineEntry[] {
    return (this.events.get(sessionId) ?? []).slice(-limit);
  }

  async waitForSessionTerminal(sessionId: string): Promise<RemoteSession | undefined> {
    const sess = this.sessions.get(sessionId);
    if (!sess) return undefined;
    if (sess.status === "completed" || sess.status === "failed" || sess.status === "cancelled") {
      return sess;
    }
    return await new Promise<RemoteSession>((resolve) => {
      const list = this.terminalResolvers.get(sessionId) ?? [];
      list.push(resolve);
      this.terminalResolvers.set(sessionId, list);
    });
  }

  async interruptSession(sessionId: string): Promise<RemoteSession | undefined> {
    const sess = this.sessions.get(sessionId);
    if (!sess) return undefined;
    sess.status = "cancelled";
    for (const resolve of this.terminalResolvers.get(sessionId) ?? []) resolve(sess);
    this.terminalResolvers.delete(sessionId);
    return sess;
  }

  async resolveApproval() { return undefined; }

  onSessionEvent(listener: (message: ServerMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

test("TaskBot 实时 liveActivity.plan、复用会话跨轮隔离、正常留档与 interruptChatThread 中断留档", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-tb-plan-"));
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-tb-ws-"));
  t.after(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
    await fs.rm(workspace, { recursive: true, force: true });
  });

  const store = new TaskBotStore(dataDir);
  const sessions = new PlanMockSessionManager();
  const service = new TaskBotService({ store, sessions });
  const { bot } = await store.createBot({
    name: "Plan助手",
    workspacePath: workspace,
    provider: "claude-code",
  });

  // 第 1 轮：产生 Plan（同时夹带 TodoWrite 与真实 Read 工具，验证工具轨迹解耦）并正常完成
  await service.sendChatMessage(bot.id, { content: "帮我拆解重构步骤" });
  const activeSessionId = "tb-sess-1";
  // 等 session 启动进入 running
  await new Promise((r) => setTimeout(r, 20));
  sessions.emitToolCall(activeSessionId, "TodoWrite");
  sessions.emitToolCall(activeSessionId, "update_steps");
  sessions.emitToolCall(activeSessionId, "Read");
  sessions.emitPlan(
    activeSessionId,
    [
      { step: "排查接口", status: "completed" },
      { step: "修改逻辑", status: "inProgress" },
    ],
    "重构计划",
  );

  const liveDuringTurn1 = await service.getPrimaryChatView(bot.id);
  assert.ok(liveDuringTurn1.liveActivity?.plan);
  assert.equal(liveDuringTurn1.liveActivity.plan.explanation, "重构计划");
  assert.equal(liveDuringTurn1.liveActivity.plan.steps[1]?.status, "inProgress");
  assert.deepEqual(
    liveDuringTurn1.liveActivity.steps?.map((s) => s.title),
    ["Read"],
  );

  sessions.completeSession(activeSessionId, "已完成重构。");
  await new Promise((r) => setTimeout(r, 30));

  const afterTurn1 = await service.getPrimaryChatView(bot.id);
  const msg1 = afterTurn1.thread.messages.at(-1);
  assert.equal(msg1?.role, "assistant");
  assert.equal(msg1?.plan?.interrupted, undefined);
  assert.ok(msg1?.plan?.steps.every((s) => s.status === "completed"));

  // 第 2 轮：同一会话续聊简单问答，不产生新 Plan，不得串入第 1 轮旧 Plan
  await service.sendChatMessage(bot.id, { content: "谢谢，简单确认一下端口是多少" });
  await new Promise((r) => setTimeout(r, 20));

  const liveDuringTurn2 = await service.getPrimaryChatView(bot.id);
  assert.equal(liveDuringTurn2.liveActivity?.plan, undefined);

  sessions.completeSession(activeSessionId, "8787 端口。");
  await new Promise((r) => setTimeout(r, 30));

  const afterTurn2 = await service.getPrimaryChatView(bot.id);
  const msg2 = afterTurn2.thread.messages.at(-1);
  assert.equal(msg2?.content, "8787 端口。");
  assert.equal(msg2?.plan, undefined);

  // 第 3 轮：中途手动点停止（interruptChatThread）保留中断态 + interrupted: true
  await service.sendChatMessage(bot.id, { content: "再做一次完整巡检" });
  await new Promise((r) => setTimeout(r, 20));
  sessions.emitPlan(activeSessionId, [
    { step: "步骤 A", status: "completed" },
    { step: "步骤 B", status: "inProgress" },
    { step: "步骤 C", status: "pending" },
  ]);

  const stopRes = await service.interruptChatThread(bot.id);
  const stopMsg = stopRes.thread.messages.at(-1);
  assert.equal(stopMsg?.role, "assistant");
  assert.equal(stopMsg?.content, "已停止本轮回复。");
  assert.equal(stopMsg?.plan?.interrupted, true);
  assert.deepEqual(
    stopMsg?.plan?.steps.map((s) => s.status),
    ["completed", "inProgress", "pending"],
  );
});

// ── 5. BotGroup 实时 O(1) 投影、多成员隔离、chat 留档与 bot_progress/[PASS] 排除 ──

test("BotGroup liveActivities[].plan 独立更新与清空，正式回复挂载 meta.plan，bot_progress 与 [PASS] 不挂载", async (t) => {
  // 5a. 纯函数层验证：O(1) 更新/清空与工具轨迹过滤
  const activity: BotGroupLiveMemberActivity = {
    groupId: "g1",
    botId: "b1",
    botName: "Dev",
    status: "running",
    label: "执行中",
    updatedAt: "2026-12-13T00:00:00.000Z",
  };
  assert.equal(isPlanToolName("TodoWrite"), true);
  assert.equal(isPlanToolName("update_steps"), true);
  assert.equal(isPlanToolName("update_plan"), true);
  assert.equal(isPlanToolName("Read"), false);

  const changedTool = applyServerMessageToLiveActivity(
    activity,
    {
      type: "session-timeline",
      sessionId: "s1",
      timestamp: "2026-12-13T00:00:01.000Z",
      payload: {
        sessionId: "s1",
        turnId: "t1",
        revision: 1,
        items: [
          {
            kind: "tool-call",
            itemId: "tc-todo",
            callId: "tc-todo",
            name: "TodoWrite",
            status: "completed",
            detail: { type: "plain-text", text: "待办清单" },
          } as never,
        ],
      },
    },
    "2026-12-13T00:00:01.000Z",
  );
  assert.equal(changedTool, false);
  assert.equal(activity.steps, undefined);

  const changedPlan = applyServerMessageToLiveActivity(
    activity,
    {
      type: "session-plan-updated",
      sessionId: "s1",
      timestamp: "2026-12-13T00:00:02.000Z",
      payload: {
        sessionId: "s1",
        threadId: "thr",
        turnId: "t1",
        explanation: "修复中",
        steps: [{ step: "修 Bug", status: "inProgress" }],
      },
    },
    "2026-12-13T00:00:02.000Z",
  );
  assert.equal(changedPlan, true);
  assert.equal(activity.plan?.steps[0]?.step, "修 Bug");

  const clearedPlan = applyServerMessageToLiveActivity(
    activity,
    {
      type: "session-plan-updated",
      sessionId: "s1",
      timestamp: "2026-12-13T00:00:03.000Z",
      payload: {
        sessionId: "s1",
        threadId: "thr",
        turnId: "t1",
        explanation: null,
        steps: [],
      },
    },
    "2026-12-13T00:00:03.000Z",
  );
  assert.equal(clearedPlan, true);
  assert.equal(activity.plan, undefined);

  // 5b. 端到端 BotGroupService：多成员并行不串味、chat 挂载 meta.plan、bot_progress 与 [PASS] 不挂载
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-plan-"));
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-ws-"));
  t.after(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
    await fs.rm(workspace, { recursive: true, force: true });
  });

  const tbStore = new TaskBotStore(dataDir);
  const bgStore = new BotGroupStore(path.join(dataDir, "botgroups"));
  const { bot: devBot } = await tbStore.createBot({ name: "后端", provider: "claude-code", workspacePath: workspace });
  const { bot: qaBot } = await tbStore.createBot({ name: "测试", provider: "codex", workspacePath: workspace });
  const { bot: leadBot } = await tbStore.createBot({ name: "Lead", provider: "codex", workspacePath: workspace });

  const sessions = new PlanMockSessionManager();
  // 让 BotGroupService 能在 startSession 时由测试控制并发完成
  const startedQueue: Array<{ sessionId: string; prompt: string }> = [];
  const origStart = sessions.startSession.bind(sessions);
  sessions.startSession = async (input) => {
    const sess = await origStart(input);
    startedQueue.push({ sessionId: sess.id, prompt: input.prompt });
    return sess;
  };

  const bgService = new BotGroupService({
    store: bgStore,
    taskBotStore: tbStore,
    sessions,
  });

  t.after(() => bgService.dispose());
  const group = await bgService.createGroup({
    name: "Plan验证群",
    members: [
      { botId: leadBot.id, role: "lead", handle: "lead" },
      { botId: devBot.id, role: "dev", handle: "backend" },
      { botId: qaBot.id, role: "reviewer", handle: "qa" },
    ],
    orchestration: { autonomousEnabled: false },
  });

  // 同时触发 @backend 和 @qa
  await bgService.sendGroupMessage(group.id, {
    content: "@backend @qa 并行处理各自任务",
  });
  await waitForTestState(() => startedQueue.length === 2 && sessions["terminalResolvers"].size === 2);
  assert.equal(startedQueue.length, 2);

  const s1 = startedQueue[0]!.sessionId;
  const s2 = startedQueue[1]!.sessionId;

  // 给成员 1 触发阶段性正文 + 工具调用（会产生 bot_progress）以及成员 1 的 Plan
  const emitRaw = (msg: ServerMessage) => {
    for (const listener of (sessions as unknown as { listeners: Set<(m: ServerMessage) => void> }).listeners) {
      listener(msg);
    }
  };
  emitRaw({
    type: "session-output",
    sessionId: s1,
    timestamp: new Date().toISOString(),
    payload: {
      eventType: "item/completed",
      chunk: "",
      jsonPayload: { item: { id: "prog-1", type: "agentMessage", text: "正在先检查接口日志..." } },
    },
  });
  emitRaw({
    type: "session-output",
    sessionId: s1,
    timestamp: new Date().toISOString(),
    payload: {
      eventType: "item/started",
      chunk: "",
      jsonPayload: { item: { id: "cmd-1", type: "commandExecution", command: "ls" } },
    },
  });
  sessions.emitPlan(s1, [
    { step: "成员一任务 A", status: "completed" },
    { step: "成员一任务 B", status: "inProgress" },
  ]);
  sessions.emitPlan(s2, [
    { step: "成员二任务 X", status: "inProgress" },
  ]);

  const timelineLive = await bgService.getTimeline(group.id);
  assert.equal(timelineLive.liveActivities.length, 2);
  const live1 = timelineLive.liveActivities.find((a) => a.sessionId === s1);
  const live2 = timelineLive.liveActivities.find((a) => a.sessionId === s2);
  assert.equal(live1?.plan?.steps.length, 2);
  assert.equal(live2?.plan?.steps.length, 1);
  assert.equal(live2?.plan?.steps[0]?.step, "成员二任务 X");

  // 成员 1 正式答复，成员 2 输出 [PASS]
  sessions.completeSession(s1, "成员一已完成全部改动。");
  sessions.completeSession(s2, "[PASS]");
  await bgService.waitForIdle();

  const timelineFinal = await bgService.getTimeline(group.id);
  const progressMsgs = timelineFinal.messages.filter((m) => m.kind === "bot_progress");
  assert.ok(progressMsgs.length >= 1);
  for (const pm of progressMsgs) {
    assert.equal(pm.meta?.plan, undefined);
  }

  const passMsgs = timelineFinal.messages.filter((m) => m.kind !== "chat" && m.senderType === "bot");
  for (const pm of passMsgs) {
    assert.equal(pm.meta?.plan, undefined);
  }

  const chatReplies = timelineFinal.messages.filter((m) => m.senderType === "bot" && m.kind === "chat");
  assert.equal(chatReplies.length, 1);
  const replyPlan = chatReplies[0]?.meta?.plan as PlanSnapshot | undefined;
  assert.ok(replyPlan);
  assert.equal(replyPlan.interrupted, undefined);
  assert.deepEqual(replyPlan.steps, [
    { step: "成员一任务 A", status: "completed" },
    { step: "成员一任务 B", status: "completed" },
  ]);

  // 额外验证 extractLatestPlanFromSessionEvents 尾部清空行为
  assert.equal(
    extractLatestPlanFromSessionEvents([
      {
        sequence: 1,
        message: {
          type: "session-plan-updated",
          sessionId: "x",
          timestamp: "2026-12-13T00:00:00.000Z",
          payload: { sessionId: "x", threadId: "t", turnId: "1", explanation: null, steps: [{ step: "a", status: "pending" }] },
        },
      } as unknown as SessionTimelineEntry,
      {
        sequence: 2,
        message: {
          type: "session-plan-updated",
          sessionId: "x",
          timestamp: "2026-12-13T00:00:01.000Z",
          payload: { sessionId: "x", threadId: "t", turnId: "1", explanation: null, steps: [] },
        },
      } as unknown as SessionTimelineEntry,
    ]),
    undefined,
  );
});
