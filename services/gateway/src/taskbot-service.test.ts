import { waitForTestState } from "./test-support/wait.test.js";
import { AccountFailoverCoordinator } from "./account-failover-coordinator.js";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ApprovalDecision, ApprovalRequest } from "./approval.js";
import type { StartSessionRequest } from "./codex-session-manager.js";
import type { ServerMessage } from "./protocol.js";
import type { RemoteSession, SessionInternalOrigin } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import { TaskBotRateLimiter } from "./taskbot-auth.js";
import { handleTaskBotAdminRoute, handleTaskBotHookRoute } from "./taskbot-route.js";
import { TaskBotService, type TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";
import {
  normalizeTaskBotTagsLenient,
  parseTaskBotTagsStrict,
  TASKBOT_MAX_TAGS,
  TASKBOT_TAG_MAX_CHARS,
  type TaskBotTaskSummary,
  TaskBotValidationError,
} from "./taskbot-types.js";
import { TaskBotWebhookDispatcher } from "./taskbot-webhook.js";

class FakeSessionManager implements TaskBotSessionManager {
  readonly started: Array<StartSessionRequest & { memoryMode?: "enabled" | "disabled" }> = [];
  readonly continued: Array<{ sessionId: string; prompt: string }> = [];
  private readonly sessions = new Map<string, RemoteSession>();
  private readonly eventsBySession = new Map<string, SessionTimelineEntry[]>();
  private readonly listeners = new Set<(msg: ServerMessage) => void>();
  private readonly terminalWaiters = new Map<string, Array<(session: RemoteSession) => void>>();
  private seq = 0;

  onStart?: (
    session: RemoteSession,
    input: StartSessionRequest & { memoryMode?: "enabled" | "disabled" },
    helpers: {
      complete: (answer: string) => void;
      requestApproval: (approvalId: string, summary: string) => void;
    },
  ) => void;

  async startSession(input: StartSessionRequest & { memoryMode?: "enabled" | "disabled" }): Promise<RemoteSession> {
    this.seq += 1;
    const id = `sess_${this.seq}`;
    const now = new Date().toISOString();
    const session: RemoteSession = {
      id,
      title: input.title ?? "session",
      sessionType: input.sessionType ?? "development",
      workspacePath: input.workspacePath ?? "",
      provider: input.provider ?? "codex",
      providerConfigId: input.providerConfigId,
      ...(input.runtimeConfig?.model ? { modelOverride: input.runtimeConfig.model } : {}),
      ...(input.runtimeConfig?.reasoningEffort !== undefined
        ? { reasoningEffort: input.runtimeConfig.reasoningEffort }
        : {}),
      status: "running",
      createdAt: now,
      updatedAt: now,
      memoryMode: input.memoryMode,
    } as RemoteSession;
    this.sessions.set(id, session);
    this.started.push(input);

    const complete = (answer: string) => {
      this.eventsBySession.set(id, [
        {
          sequence: 1,
          message: {
            type: "session-output",
            sessionId: id,
            timestamp: new Date().toISOString(),
            payload: {
              sessionId: id,
              eventType: "item/completed",
              text: answer,
              jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: answer } },
            },
          },
        } as unknown as SessionTimelineEntry,
      ]);
      session.status = "completed";
      this.notifyTerminal(session);
      this.emit({ type: "session-finished", sessionId: id, timestamp: new Date().toISOString(), payload: { sessionId: id, status: "completed" } } as unknown as ServerMessage);
    };

    const requestApproval = (approvalId: string, summary: string) => {
      session.status = "waiting-approval";
      const approval: ApprovalRequest = {
        id: approvalId,
        sessionId: id,
        kind: "command",
        status: "pending",
        summary,
        command: "npm test",
        createdAt: new Date().toISOString(),
      } as ApprovalRequest;
      this.emit({
        type: "approval-requested",
        sessionId: id,
        timestamp: new Date().toISOString(),
        payload: { approval },
      } as unknown as ServerMessage);
      this.notifyTerminal(session);
    };

    setTimeout(() => {
      if (this.onStart) {
        this.onStart(session, input, { complete, requestApproval });
      } else {
        complete("默认完成答复");
      }
    }, 5);
    return session;
  }

  async continueSession(input: { sessionId: string; prompt: string }): Promise<RemoteSession | undefined> {
    const current = this.sessions.get(input.sessionId);
    if (!current) return undefined;
    this.continued.push({ sessionId: input.sessionId, prompt: input.prompt });
    current.status = "running";
    setTimeout(() => {
      const answer = `续聊回复: ${input.prompt}`;
      this.eventsBySession.set(current.id, [
        {
          sequence: 9,
          message: {
            type: "session-output",
            sessionId: current.id,
            timestamp: new Date().toISOString(),
            payload: {
              sessionId: current.id,
              eventType: "item/completed",
              text: answer,
              jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: answer } },
            },
          },
        } as unknown as SessionTimelineEntry,
      ]);
      current.status = "completed";
      this.notifyTerminal(current);
    }, 5);
    return current;
  }

  getSessionById(sessionId: string): RemoteSession | undefined {
    return this.sessions.get(sessionId);
  }

  async waitForSessionTerminal(sessionId: string): Promise<RemoteSession> {
    const current = this.sessions.get(sessionId);
    if (!current) throw new Error("session_not_found");
    if (current.status !== "starting" && current.status !== "running") {
      return current;
    }
    return await new Promise<RemoteSession>((resolve) => {
      const list = this.terminalWaiters.get(sessionId) ?? [];
      list.push(resolve);
      this.terminalWaiters.set(sessionId, list);
    });
  }

  listRecentSessionEvents(sessionId: string, maxEntries = 500): SessionTimelineEntry[] {
    return (this.eventsBySession.get(sessionId) ?? []).slice(-maxEntries);
  }

  append(entry: SessionTimelineEntry) {
    const id = entry.message.sessionId!;
    const list = this.eventsBySession.get(id) ?? [];
    list.push(entry);
    this.eventsBySession.set(id, list);
    this.emit(entry.message);
  }

  finish(id: string, text?: string) {
    const session = this.sessions.get(id)!;
    if (text) this.append({ message: {
      type: "session-output", sessionId: id, timestamp: new Date().toISOString(),
      payload: { sessionId: id, stream: "event", eventType: "item/completed",
        jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text } } },
    } });
    session.status = "completed";
    session.activeTurnId = undefined;
    this.notifyTerminal(session);
  }

  async interruptSession(sessionId: string): Promise<RemoteSession | undefined> {
    const current = this.sessions.get(sessionId);
    if (!current) return undefined;
    current.status = "cancelled";
    this.notifyTerminal(current);
    return current;
  }

  async resolveApproval(
    sessionId: string,
    approvalId: string,
    decision: ApprovalDecision,
  ): Promise<ApprovalRequest | undefined> {
    const current = this.sessions.get(sessionId);
    if (!current) return undefined;
    current.status = "running";
    const approval: ApprovalRequest = {
      id: approvalId,
      sessionId,
      kind: "command",
      status: decision,
      summary: "resolved",
      createdAt: new Date().toISOString(),
    } as ApprovalRequest;
    this.emit({
      type: "approval-resolved",
      sessionId,
      timestamp: new Date().toISOString(),
      payload: { approval },
    } as unknown as ServerMessage);
    // 审批通过后模拟完成执行
    queueMicrotask(() => {
      this.eventsBySession.set(sessionId, [
        {
          sequence: 2,
          message: {
            type: "session-output",
            sessionId,
            timestamp: new Date().toISOString(),
            payload: {
              sessionId,
              eventType: "item/completed",
              text: "## 交付摘要\n已完成 P0 修复并跑通单元测试。",
              jsonPayload: {
                item: {
                  type: "agentMessage",
                  phase: "final_answer",
                  text: "## 交付摘要\n已完成 P0 修复并跑通单元测试。",
                },
              },
            },
          },
        } as unknown as SessionTimelineEntry,
      ]);
      current.status = "completed";
      this.notifyTerminal(current);
    });
    return approval;
  }

  onSessionEvent(listener: (message: ServerMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(message: ServerMessage): void {
    for (const listener of this.listeners) listener(message);
  }

  private notifyTerminal(session: RemoteSession): void {
    const waiters = this.terminalWaiters.get(session.id);
    if (!waiters) return;
    this.terminalWaiters.delete(session.id);
    for (const resolve of waiters) resolve(session);
  }
}

test("TaskBot full two-stage Fulcrum Hook lifecycle: analyze -> revise -> confirm -> approval -> completed", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-e2e-"));
  const store = new TaskBotStore(tempDir);
  const sessions = new FakeSessionManager();
  const webhookEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
  const webhooks = new TaskBotWebhookDispatcher({
    store,
    sleepImpl: async () => undefined,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { event: string; data: Record<string, unknown> };
      webhookEvents.push(body);
      return new Response("ok", { status: 200 });
    },
  });

  const service = new TaskBotService({
    store,
    sessions,
    webhookDispatcher: webhooks,
    prepareWorktree: async ({ botId, taskId, worktreesRoot }) => ({
      usedWorktree: true,
      workspacePath: path.join(worktreesRoot, `${botId}-${taskId}`),
      gitBranch: `taskbot/${botId}/${taskId}`,
    }),
    inspectChanges: async () => ["services/gateway/src/auth.ts"],
  });

  try {
    // 1. 通过管理接口创建研发小助手
    const createResp = await handleTaskBotAdminRoute(
      {
        method: "POST",
        pathname: "/taskbots",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({
          id: "rcodex-dev",
          name: "rCodex 研发小助手",
          template: "dev-assistant",
          executionMode: "plan-then-execute",
          workspacePath: "/repo/rcodex",
          worktreeMode: "isolated",
          webhook: { enabled: true, url: "https://fulcrum.local/hooks/rcodex" },
          webhookSecret: "sec_fulcrum",
        }),
      },
      { service },
    );
    assert.equal(createResp?.status, 201);
    const { hookToken } = createResp!.body as { hookToken: string };

    // 模拟 3 次底层会话：首次分析、重析、以及触发审批的执行阶段
    let stageCall = 0;
    sessions.onStart = (_session, _input, { complete, requestApproval }) => {
      stageCall += 1;
      if (stageCall === 1) {
        complete("## 方案 v1\n- P0: 修复刷新掉登录");
      } else if (stageCall === 2) {
        complete("## 方案 v2\n- P0: 修复刷新掉登录（补充兼容旧 Token）");
      } else {
        requestApproval("apr_1001", "执行 npm test 验证改动");
      }
    };

    // 2. Fulcrum 通过开放 Hook 提交群需求汇总
    const submitResp = await handleTaskBotHookRoute(
      {
        method: "POST",
        pathname: "/hooks/taskbots/rcodex-dev/tasks",
        headers: { authorization: `Bearer ${hookToken}`, "idempotency-key": "grp-msg-999" },
        readBody: async () => ({
          prompt: "汇总今天研发群里的 bug 和需求，给出优先级与技术方案",
          context: "用户A: 刷新页面偶尔退出登录\n用户B: 希望支持导出 CSV",
          source: { platform: "fulcrum", conversationId: "wx_group_01", senderName: "管理员" },
        }),
      },
      { service },
    );
    assert.equal(submitResp?.status, 202);
    const taskId = (submitResp!.body as { task: { id: string } }).task.id;

    // 幂等重复请求不新建任务
    const dupResp = await handleTaskBotHookRoute(
      {
        method: "POST",
        pathname: "/hooks/taskbots/rcodex-dev/tasks",
        headers: { authorization: `Bearer ${hookToken}`, "idempotency-key": "grp-msg-999" },
        readBody: async () => ({ prompt: "重复提交" }),
      },
      { service },
    );
    assert.equal(dupResp?.status, 200);
    assert.equal((dupResp!.body as { idempotent: boolean; task: { id: string } }).idempotent, true);
    assert.equal((dupResp!.body as { task: { id: string } }).task.id, taskId);

    await service.waitForIdle();
    // 校验 Stage 1 强制 ask 权限 + 屏蔽个人全局记忆
    assert.equal(sessions.started[0]?.runtimeConfig?.permissionMode, "ask");
    assert.equal(sessions.started[0]?.memoryMode, "disabled");

    const afterAnalyze = await store.getTaskDetail("rcodex-dev", taskId);
    assert.equal(afterAnalyze?.status, "awaiting_confirmation");
    assert.match(afterAnalyze?.planMarkdown ?? "", /方案 v1/);
    assert.equal(webhookEvents.some((evt) => evt.event === "task.plan_ready"), true);
    assert.equal(
      (webhookEvents[0]?.data.source as { conversationId?: string })?.conversationId,
      "wx_group_01",
    );

    // 3. 管理员要求补充重析
    const reviseResp = await handleTaskBotHookRoute(
      {
        method: "POST",
        pathname: `/hooks/taskbots/rcodex-dev/tasks/${taskId}/revise`,
        headers: { "x-taskbot-token": hookToken },
        readBody: async () => ({ note: "需要兼容旧版 Token", operator: "管理员" }),
      },
      { service },
    );
    assert.equal(reviseResp?.status, 202);
    await service.waitForIdle();
    const afterRevise = await store.getTaskDetail("rcodex-dev", taskId);
    assert.equal(afterRevise?.revisionCount, 1);
    assert.match(afterRevise?.planMarkdown ?? "", /方案 v2/);

    // 4. 管理员确认执行，触发 worktree 与 waiting_approval，随后通过 Hook 放行审批
    const confirmResp = await handleTaskBotHookRoute(
      {
        method: "POST",
        pathname: `/hooks/taskbots/rcodex-dev/tasks/${taskId}/confirm`,
        headers: { authorization: `Bearer ${hookToken}` },
        readBody: async () => ({ note: "先只执行 P0", operator: "管理员" }),
      },
      { service },
    );
    assert.equal(confirmResp?.status, 202);

    // 等待进入 waiting_approval
    for (let i = 0; i < 40; i += 1) {
      const current = await store.getTask("rcodex-dev", taskId);
      if (current?.status === "waiting_approval") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const waiting = await store.getTask("rcodex-dev", taskId);
    assert.equal(waiting?.status, "waiting_approval");
    assert.equal(waiting?.pendingApproval?.approvalId, "apr_1001");

    const approveResp = await handleTaskBotHookRoute(
      {
        method: "POST",
        pathname: `/hooks/taskbots/rcodex-dev/tasks/${taskId}/approvals/apr_1001`,
        headers: { authorization: `Bearer ${hookToken}` },
        readBody: async () => ({ decision: "approved", note: "群管理员批准" }),
      },
      { service },
    );
    assert.equal(approveResp?.status, 200);

    await service.waitForIdle();
    const finalTask = await store.getTaskDetail("rcodex-dev", taskId);
    assert.equal(finalTask?.status, "completed");
    assert.equal(finalTask?.gitBranch, `taskbot/rcodex-dev/${taskId}`);
    assert.deepEqual(finalTask?.changedFiles, ["services/gateway/src/auth.ts"]);
    assert.match(finalTask?.resultMarkdown ?? "", /已完成 P0 修复/);
    assert.equal(webhookEvents.some((evt) => evt.event === "task.completed"), true);

    // 校验所有群任务流转节点均已自动镜像到统一主会话中
    const chatViewResp = await handleTaskBotAdminRoute(
      {
        method: "GET",
        pathname: "/taskbots/rcodex-dev/chat",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      { service },
    );
    assert.equal(chatViewResp?.status, 200);
    const chatView = chatViewResp!.body as {
      thread: { messages: Array<{ taskId?: string; taskEvent?: string; sourceLabel?: string; gitBranch?: string; changedFiles?: string[] }> };
      activeTasks: unknown[];
    };
    const events = chatView.thread.messages.filter((m) => m.taskId === taskId).map((m) => m.taskEvent);
    assert.deepEqual(events, ["submitted", "plan_ready", "revised", "plan_ready", "confirmed", "completed"]);
    assert.match(chatView.thread.messages[0]?.sourceLabel ?? "", /Fulcrum/);
    const completedMsg = chatView.thread.messages[chatView.thread.messages.length - 1];
    assert.equal(completedMsg?.gitBranch, `taskbot/rcodex-dev/${taskId}`);
    assert.deepEqual(completedMsg?.changedFiles, ["services/gateway/src/auth.ts"]);
    assert.equal(chatView.activeTasks.length, 0);
  } finally {
    service.close();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  }
});

test("TaskBot unified chat view: backfills legacy awaiting_confirmation task and exposes liveActivity preview", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-backfill-"));
  const store = new TaskBotStore(tempDir);
  const sessions = new FakeSessionManager();
  const service = new TaskBotService({ store, sessions });

  try {
    await store.createBot({
      id: "fulcrum-dev",
      name: "fulcrum研发小助手",
      provider: "codex",
      model: "gpt-5.4",
    });

    // 1. 模拟升级前已落盘、尚未写入 primary 会话的待确认群任务
    const legacy = await store.createTask(
      "fulcrum-dev",
      {
        title: "引用消息需求分析",
        status: "awaiting_confirmation",
        executionMode: "plan-then-execute",
        stage: "analyze",
        trigger: "hook",
        source: { platform: "fulcrum", conversationTitle: "BOT-测试", senderName: "Jyunere" },
        changedFiles: [],
        confirmations: [],
        revisionCount: 0,
      },
      "帮忙看一下微信群聊接口的幂等去重逻辑",
    );
    await store.writeTaskArtifact("fulcrum-dev", legacy.id, "plan", "## 方案汇总\n- P0：补充 dedupe_key 唯一索引");

    // 首次读取统一会话视图时应自动回填 submitted + plan_ready，且重复读取不产生重复消息
    const view1 = await service.getPrimaryChatView("fulcrum-dev");
    assert.equal(view1.activeTasks.length, 1);
    assert.equal(view1.activeTasks[0]?.id, legacy.id);
    assert.deepEqual(
      view1.thread.messages.map((m) => m.taskEvent),
      ["submitted", "plan_ready"],
    );
    assert.equal(view1.thread.messages[0]?.sourceLabel, "Fulcrum · BOT-测试 · Jyunere");
    assert.match(view1.thread.messages[1]?.content ?? "", /补充 dedupe_key 唯一索引/);

    const view2 = await service.getPrimaryChatView("fulcrum-dev");
    assert.equal(view2.thread.messages.length, 2);

    // 2. 模拟分析中的实时流式事件（保持会话运行态），验证 liveActivity 提取工具步骤与流式预览
    sessions.onStart = () => undefined;
    const runningSession = await sessions.startSession({
      sessionType: "development",
      workspacePath: tempDir,
      prompt: "分析中",
    });
    // 覆盖事件流为 Antigravity 风格的工具调用 + 命令 title + 推理思考 + agentMessage delta
    (sessions as unknown as { eventsBySession: Map<string, SessionTimelineEntry[]> }).eventsBySession.set(
      runningSession.id,
      [
        {
          message: {
            type: "session-output",
            sessionId: runningSession.id,
            timestamp: new Date().toISOString(),
            payload: {
              sessionId: runningSession.id,
              eventType: "item/completed",
              jsonPayload: {
                item: {
                  type: "dynamicToolCall",
                  title: "File ../../data/fulcrum/tests/test_webridge_message_echo.py",
                  status: "completed",
                },
              },
            },
          },
        } as unknown as SessionTimelineEntry,
        {
          message: {
            type: "session-output",
            sessionId: runningSession.id,
            timestamp: new Date().toISOString(),
            payload: {
              sessionId: runningSession.id,
              eventType: "item/reasoning/textDelta",
              chunk: "正在核对引用消息与服务端消息 ID 映射差异",
              jsonPayload: {},
            },
          },
        } as unknown as SessionTimelineEntry,
        {
          message: {
            type: "session-output",
            sessionId: runningSession.id,
            timestamp: new Date().toISOString(),
            payload: {
              sessionId: runningSession.id,
              eventType: "item/started",
              jsonPayload: {
                item: {
                  type: "commandExecution",
                  title: "rg -n plugin_webhooks app/",
                  status: "inProgress",
                },
              },
            },
          },
        } as unknown as SessionTimelineEntry,
        {
          message: {
            type: "session-output",
            sessionId: runningSession.id,
            timestamp: new Date().toISOString(),
            payload: {
              sessionId: runningSession.id,
              eventType: "item/agentMessage/delta",
              jsonPayload: { delta: "已定位到 plugin_webhooks.py 的签名校验入口，" },
            },
          },
        } as unknown as SessionTimelineEntry,
        {
          message: {
            type: "session-output",
            sessionId: runningSession.id,
            timestamp: new Date().toISOString(),
            payload: {
              sessionId: runningSession.id,
              eventType: "item/agentMessage/delta",
              jsonPayload: { delta: "正在整理优先级列表。" },
            },
          },
        } as unknown as SessionTimelineEntry,
      ],
    );
    const analyzingTask = await store.createTask(
      "fulcrum-dev",
      {
        title: "实时分析任务",
        status: "analyzing",
        executionMode: "plan-then-execute",
        stage: "analyze",
        trigger: "hook",
        activeSessionId: runningSession.id,
        changedFiles: [],
        confirmations: [],
        revisionCount: 0,
      },
      "检查 webhook 路由",
    );

    const view3 = await service.getPrimaryChatView("fulcrum-dev");
    assert.equal(view3.liveActivity?.kind, "task");
    assert.equal(view3.liveActivity?.taskId, analyzingTask.id);
    assert.match(view3.liveActivity?.label ?? "", /rg -n plugin_webhooks/);
    assert.equal(view3.liveActivity?.steps?.length, 2);
    assert.match(view3.liveActivity?.steps?.[0]?.title ?? "", /File data\/fulcrum\/tests\/test_webridge_message_echo\.py/);
    assert.equal(view3.liveActivity?.steps?.[0]?.status, "completed");
    assert.equal(view3.liveActivity?.steps?.[1]?.kind, "command");
    assert.equal(view3.liveActivity?.steps?.[1]?.status, "running");
    assert.match(view3.liveActivity?.reasoning ?? "", /核对引用消息与服务端消息/);
    assert.match(view3.liveActivity?.preview ?? "", /正在整理优先级列表/);
  } finally {
    service.close();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  }
});

test("TaskBot 管理端任务列表按 limit=8 分页，列表任务可重放 Webhook", async (context) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-tasks-route-"));
  const store = new TaskBotStore(tempDir);
  const webhookUrl = "https://example.com/taskbot-events";
  const deliveries: Array<{ url: string; method?: string; event: string | null }> = [];
  const service = new TaskBotService({
    store,
    sessions: new FakeSessionManager(),
    webhookDispatcher: new TaskBotWebhookDispatcher({
      store,
      fetchImpl: async (url, init) => {
        deliveries.push({ url: String(url), method: init?.method, event: new Headers(init?.headers).get("X-TaskBot-Event") });
        return new Response(null, { status: 204 });
      },
    }),
  });
  context.after(async () => {
    service.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const { bot } = await store.createBot({
    id: "recent-tasks",
    name: "最近任务助手",
    webhook: { enabled: true, url: webhookUrl },
  });
  const newestFirst: string[] = [];
  for (let index = 0; index < 10; index += 1) {
    const task = await store.createTask(bot.id, {
      title: `任务 ${index + 1}`,
      status: "completed",
      executionMode: "direct",
      stage: "direct",
      trigger: "console",
      changedFiles: [],
      confirmations: [],
      revisionCount: 0,
    }, "测试任务内容");
    newestFirst.unshift(task.id);
  }

  const tasksPath = `/taskbots/${bot.id}/tasks`;
  for (const offset of [0, 8]) {
    const page = await handleTaskBotAdminRoute({
      method: "GET",
      pathname: tasksPath,
      searchParams: new URLSearchParams(offset === 0 ? "limit=8" : "limit=8&offset=8"),
      authorized: true,
      readBody: async () => ({}),
    }, { service });
    assert.equal(page?.status, 200);
    const { items, ...pagination } = page.body as { items: TaskBotTaskSummary[] };
    assert.deepEqual(pagination, { ok: true, total: 10, offset, limit: 8 });
    assert.deepEqual(items.map((item) => item.id), newestFirst.slice(offset, offset + 8));

    if (offset === 8) {
      const taskId = items[0]!.id;
      const replay = await handleTaskBotAdminRoute({
        method: "POST",
        pathname: `${tasksPath}/${taskId}/webhook/replay`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      }, { service });
      const [delivery] = await store.readHookDeliveries(bot.id, taskId);
      assert.ok(delivery);
      assert.deepEqual(replay, { status: 200, body: { ok: true, delivery } });
      assert.deepEqual(deliveries, [{ url: webhookUrl, method: "POST", event: "task.completed" }]);
    }
  }
});

test("TaskBot route security: scoped token cannot cross bot boundary, admin requires auth, rate limit works", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-sec-"));
  const store = new TaskBotStore(tempDir);
  const sessions = new FakeSessionManager();
  const service = new TaskBotService({ store, sessions });
  const rateLimiter = new TaskBotRateLimiter(1, 60_000);

  try {
    const botA = await store.createBot({ id: "bot-a", name: "小助手A", executionMode: "direct" });
    await store.createBot({ id: "bot-b", name: "小助手B", executionMode: "direct" });

    // 未登录管理路由返回 401
    const unauthAdmin = await handleTaskBotAdminRoute(
      { method: "GET", pathname: "/taskbots", searchParams: new URLSearchParams(), authorized: false, readBody: async () => ({}) },
      { service },
    );
    assert.equal(unauthAdmin?.status, 401);

    // bot-a 的 token 不能访问 bot-b 的 Hook
    const crossBot = await handleTaskBotHookRoute(
      {
        method: "POST",
        pathname: "/hooks/taskbots/bot-b/tasks",
        headers: { authorization: `Bearer ${botA.hookToken}` },
        readBody: async () => ({ prompt: "跨 bot 越权测试" }),
      },
      { service, rateLimiter },
    );
    assert.equal(crossBot?.status, 401);

    // 正常调用成功，第二次触发 429 限流
    const first = await handleTaskBotHookRoute(
      {
        method: "POST",
        pathname: "/hooks/taskbots/bot-a/tasks",
        headers: { authorization: `Bearer ${botA.hookToken}` },
        readBody: async () => ({ prompt: "第一个任务" }),
      },
      { service, rateLimiter },
    );
    assert.equal(first?.status, 202);

    const limited = await handleTaskBotHookRoute(
      {
        method: "POST",
        pathname: "/hooks/taskbots/bot-a/tasks",
        headers: { authorization: `Bearer ${botA.hookToken}` },
        readBody: async () => ({ prompt: "第二个任务应被限流" }),
      },
      { service, rateLimiter },
    );
    assert.equal(limited?.status, 429);
    await service.waitForIdle();
  } finally {
    service.close();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  }
});

test("任务智能体续聊失败时不展示上一轮正文或错误", async (context) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-chat-"));
  const store = new TaskBotStore(tempDir);
  const sessions = new FakeSessionManager();
  const service = new TaskBotService({ store, sessions });
  context.after(async () => {
    service.close();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });
  const { bot } = await store.createBot({ id: "chat-failure", name: "测试智能体", provider: "codex" });
  const previous = await sessions.startSession({ provider: "codex", prompt: "上一轮" });
  await sessions.waitForSessionTerminal(previous.id);
  const thread = await service.getPrimaryChat(bot.id);
  await store.updateChatThread(bot.id, thread.id, (current) => ({ ...current, sessionId: previous.id }));

  const sessionId = previous.id;
  const events = [...sessions.listRecentSessionEvents(sessionId), {
    message: {
      type: "session-output", sessionId, timestamp: new Date().toISOString(),
      payload: { sessionId, stream: "event", eventType: "error/old", chunk: "上一轮错误" },
    },
  }] satisfies SessionTimelineEntry[];
  context.mock.method(sessions, "listRecentSessionEvents", () => events);
  context.mock.method(sessions, "continueSession", async () => {
    events.push({ message: {
      type: "session-output", sessionId, timestamp: new Date().toISOString(),
      payload: { sessionId, stream: "stderr", chunk: "本轮\n连接失败" },
    } });
    previous.status = "failed";
    return previous;
  });

  await service.sendChatMessage(bot.id, { content: "继续" });
  let failed = await store.getChatThread(bot.id, thread.id);
  for (let attempt = 0; attempt < 50 && failed?.status !== "error"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    failed = await store.getChatThread(bot.id, thread.id);
  }
  assert.equal(failed?.status, "error");
  assert.equal(failed?.errorMessage, "本轮 连接失败");
  assert.equal(failed?.messages.at(-1)?.content, "本轮 连接失败");
  assert.equal(sessions.started.length, 1);
});

test("TaskBot multi-turn chat: preserves session context across turns and saves custom avatar", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-chat-"));
  const store = new TaskBotStore(tempDir);
  const sessions = new FakeSessionManager();
  const service = new TaskBotService({ store, sessions });

  try {
    const created = await store.createBot({
      id: "chat-bot",
      name: "架构小助手",
      avatar: { mascot: "orca", accessory: "visor", palette: "ocean" },
      provider: "codex",
      providerConfigId: "prov-openclaw",
      model: "gpt-5.4",
    });
    assert.deepEqual(created.bot.avatar, { mascot: "orca", accessory: "visor", palette: "ocean" });

    // 校验单小助手唯一会话（重复 POST /chats 或 GET /chat 始终复用同一 primary 会话）
    const threadResp = await handleTaskBotAdminRoute(
      { method: "GET", pathname: "/taskbots/chat-bot/chat", searchParams: new URLSearchParams(), authorized: true, readBody: async () => ({}) },
      { service },
    );
    assert.equal(threadResp?.status, 200);
    const threadId = (threadResp!.body as { thread: { id: string } }).thread.id;
    assert.equal(threadId, "primary");

    const dupCreateResp = await handleTaskBotAdminRoute(
      { method: "POST", pathname: "/taskbots/chat-bot/chats", searchParams: new URLSearchParams(), authorized: true, readBody: async () => ({}) },
      { service },
    );
    assert.equal((dupCreateResp!.body as { thread: { id: string } }).thread.id, "primary");
    assert.equal((await store.listChatThreads("chat-bot")).length, 1);

    // 第一轮对话启动隐藏会话（不进主会话列表、内置提示词走 hiddenInstructions 不进可见 prompt）
    const turn1 = await handleTaskBotAdminRoute(
      {
        method: "POST",
        pathname: "/taskbots/chat-bot/chat/messages",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ content: "第一轮你好", provider: "codex", providerConfigId: "prov-openclaw", model: "gpt-5.4" }),
      },
      { service },
    );
    assert.equal(turn1?.status, 202);
    for (let i = 0; i < 40; i += 1) {
      const th = await store.getChatThread("chat-bot", threadId);
      if (th?.status === "idle" && th.messages.length === 2) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const afterTurn1 = await store.getChatThread("chat-bot", threadId);
    assert.equal(afterTurn1?.messages.length, 2);
    assert.equal(sessions.started[0]?.providerConfigId, "prov-openclaw");
    assert.equal(sessions.started[0]?.memoryMode, "disabled");
    assert.equal(sessions.started[0]?.scheduleToolsEnabled, false);
    assert.equal(sessions.started[0]?.internalOrigin, "taskbot");
    assert.equal(sessions.started[0]?.hiddenAt, undefined);
    assert.equal(sessions.started[0]?.prompt, "第一轮你好");
    assert.match(sessions.started[0]?.hiddenInstructions ?? "", /SOUL\.md/);
    assert.doesNotMatch(sessions.started[0]?.hiddenInstructions ?? "", /MediaResolution/);
    assert.equal(afterTurn1?.agySessionUsage, undefined);
    assert.doesNotMatch(sessions.started[0]?.prompt ?? "", /SOUL\.md/);

    // 第二轮对话直接 continueSession 保持多轮上下文
    const turn2 = await handleTaskBotAdminRoute(
      {
        method: "POST",
        pathname: "/taskbots/chat-bot/chat/messages",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ content: "继续展开说说", provider: "codex", providerConfigId: "prov-openclaw", model: "gpt-5.4" }),
      },
      { service },
    );
    assert.equal(turn2?.status, 202);
    for (let i = 0; i < 40; i += 1) {
      const th = await store.getChatThread("chat-bot", threadId);
      if (th?.status === "idle" && th.messages.length === 4) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const afterTurn2 = await store.getChatThread("chat-bot", threadId);
    assert.equal(afterTurn2?.messages.length, 4);
    assert.equal(sessions.continued.length, 1);
    assert.match(afterTurn2?.messages[3]?.content ?? "", /续聊回复: 继续展开说说/);

    // 校验尾部优先分页与 beforeMessageId / afterMessageId 游标翻页
    const tailPage = await service.getPrimaryChatView("chat-bot", { limit: 2 });
    assert.equal(tailPage.thread.messages.length, 2);
    assert.equal(tailPage.thread.messages[0]?.id, afterTurn2?.messages[2]?.id);
    assert.equal(tailPage.thread.messages[1]?.id, afterTurn2?.messages[3]?.id);
    assert.equal(tailPage.messagePage?.hasMore, true);
    assert.equal(tailPage.messagePage?.totalCount, 4);
    assert.equal(tailPage.messagePage?.nextBeforeMessageId, afterTurn2?.messages[2]?.id);

    const olderPage = await service.getPrimaryChatView("chat-bot", {
      limit: 2,
      beforeMessageId: tailPage.messagePage?.nextBeforeMessageId,
    });
    assert.equal(olderPage.thread.messages.length, 2);
    assert.equal(olderPage.thread.messages[0]?.id, afterTurn2?.messages[0]?.id);
    assert.equal(olderPage.thread.messages[1]?.id, afterTurn2?.messages[1]?.id);
    assert.equal(olderPage.messagePage?.hasMore, false);

    const afterPage = await service.getPrimaryChatView("chat-bot", {
      afterMessageId: afterTurn2?.messages[2]?.id,
    });
    assert.equal(afterPage.thread.messages.length, 1);
    assert.equal(afterPage.thread.messages[0]?.id, afterTurn2?.messages[3]?.id);

    // 不传分页参数时保持全量向后兼容
    const legacyFull = await service.getPrimaryChatView("chat-bot");
    assert.equal(legacyFull.thread.messages.length, 4);
    assert.equal(legacyFull.messagePage?.hasMore, false);

    // 启动存量迁移：为历史小助手会话回填 internalOrigin 并清除借用的 hiddenAt
    const marked: Array<{ sessionId: string; origin: SessionInternalOrigin }> = [];
    const legacySessionId = afterTurn2!.sessionId!;
    const stored = sessions.getSessionById(legacySessionId)!;
    stored.hiddenAt = "2026-12-01T00:00:00.000Z";
    sessions.markSessionInternalOrigin = (sessionId, origin) => {
      marked.push({ sessionId, origin });
      const target = sessions.getSessionById(sessionId);
      if (target) {
        target.internalOrigin = origin;
        target.hiddenAt = undefined;
      }
      return target;
    };
    const migratedCount = await service.hideLegacyBotSessions();
    assert.equal(migratedCount, 1);
    assert.deepEqual(marked, [{ sessionId: legacySessionId, origin: "taskbot" }]);
    assert.equal(stored.internalOrigin, "taskbot");
    assert.equal(stored.hiddenAt, undefined);
  } finally {
    service.close();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  }
});

test("TaskBotService.listBotsWithRuntime 与 getBotPublicViewWithRuntime 补齐 runningScheduleCount 与实时 activeSummary", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-runtime-"));
  const store = new TaskBotStore(tempDir);
  const sessions = new FakeSessionManager();
  const service = new TaskBotService({ store, sessions });

  try {
    await store.createBot({ id: "sched-bot", name: "定时助手" });
    const { ScheduleStore } = await import("./schedule-store.js");
    const nowIso = new Date().toISOString();
    const scheduleStore = new ScheduleStore();
    scheduleStore.createSchedule({
      id: "sched-1",
      version: 1,
      name: "每日早报",
      description: "",
      executionMode: "taskbot",
      targetBotId: "sched-bot",
      trigger: { type: "cron", expression: "0 9 * * *", timezone: "Asia/Shanghai" },
      prompt: "整理昨日工作日志",
      notificationChannelIds: [],
      notifyOnFailure: true,
      notificationSummaryMaxChars: 800,
      maxRuntimeSeconds: 900,
      maxHeartbeatWaitSeconds: 600,
      maxConsecutiveFailures: 3,
      status: "active",
      consecutiveFailures: 0,
      nextRunAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    scheduleStore.createRun({ scheduleId: "sched-1", plannedAt: nowIso, now: nowIso });

    service.attachScheduleContext({
      store: scheduleStore,
      refreshEngine: () => undefined,
    });

    const listViews = await service.listBotsWithRuntime();
    const singleView = await service.getBotPublicViewWithRuntime("sched-bot");
    assert.equal(listViews[0]?.stats.runningScheduleCount, 1);
    assert.equal(singleView?.stats.runningScheduleCount, 1);
    assert.equal(singleView?.activeSummary, "正在执行定时任务…");
  } finally {
    service.close();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  }
});

test("TaskBotService.ensureThreadSession 按需懒创建并投影只读 computerUse 状态", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-cu-"));
  const store = new TaskBotStore(tempDir);
  const sessions = new FakeSessionManager() as FakeSessionManager & {
    createIdleTaskBotSession: NonNullable<TaskBotSessionManager["createIdleTaskBotSession"]>;
    setSessionComputerUse: (sessionId: string, cuId: string | undefined, status: "agent_running" | "stopped") => void;
  };
  let idleSeq = 0;
  sessions.createIdleTaskBotSession = (input) => {
    idleSeq += 1;
    const id = `idle_tb_${idleSeq}`;
    const now = new Date().toISOString();
    const created: RemoteSession = {
      id,
      title: input.title,
      sessionType: "development",
      workspacePath: input.workspacePath,
      provider: input.provider,
      providerConfigId: input.providerConfigId,
      modelOverride: input.model,
      status: "completed",
      canResume: false,
      resumeStatus: "history-only",
      command: "taskbot-session",
      args: [],
      prompt: "",
      internalOrigin: "taskbot",
      approvalDelegationPolicy: "bot-delegated",
      createdAt: now,
      lastUpdatedAt: now,
    };
    (sessions as unknown as { sessions: Map<string, RemoteSession> }).sessions.set(id, created);
    return created;
  };
  sessions.setSessionComputerUse = (sessionId, cuId, status) => {
    const map = (sessions as unknown as { sessions: Map<string, RemoteSession> }).sessions;
    const existing = map.get(sessionId);
    if (!existing) return;
    map.set(sessionId, {
      ...existing,
      computerUseSessionId: cuId,
      computerUse: {
        sessionId: cuId ?? "cu-ended",
        gatewaySessionId: sessionId,
        status,
        control: status === "agent_running" ? "agent" : "none",
        expiresAt: "2099-01-01T00:00:00.000Z",
        sensitiveInput: false,
      },
    });
  };

  const service = new TaskBotService({ store, sessions });
  try {
    await store.createBot({ id: "cu-bot", name: "浏览器助手", workspacePath: tempDir });

    // 未打开浏览器前 getThreadComputerUseSessionId 为只读且不创建宿主会话
    const before = await service.getThreadComputerUseSessionId("cu-bot", "primary");
    assert.equal(before.sessionId, undefined);
    assert.equal(idleSeq, 0);

    // 首次 ensureThreadSession 懒创建 internalOrigin=taskbot 会话并回写 thread.sessionId，二次复用同一 ID
    const ensured1 = await service.ensureThreadSession("cu-bot", "primary");
    const ensured2 = await service.ensureThreadSession("cu-bot");
    assert.equal(ensured1.sessionId, ensured2.sessionId);
    assert.equal(idleSeq, 1);
    assert.equal(sessions.getSessionById(ensured1.sessionId)?.internalOrigin, "taskbot");

    // 注入运行中浏览器快照后，摘要/详情/路由均只读投影 computerUseSessionId 与 computerUse
    sessions.setSessionComputerUse(ensured1.sessionId, "cu-run-1", "agent_running");
    const threads = await service.listChatThreads("cu-bot");
    assert.equal(threads[0]?.computerUseSessionId, "cu-run-1");
    assert.equal(threads[0]?.computerUse?.status, "agent_running");

    const view = await service.getPrimaryChatView("cu-bot");
    assert.equal(view.thread.computerUseSessionId, "cu-run-1");
    assert.equal(view.thread.computerUse?.status, "agent_running");

    const routeRes = await handleTaskBotAdminRoute(
      {
        method: "GET",
        pathname: "/taskbots/cu-bot/chats",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      { service },
    );
    assert.ok(routeRes);
    assert.equal(routeRes.status, 200);
    assert.equal((routeRes.body as { threads: Array<{ computerUseSessionId?: string }> }).threads[0]?.computerUseSessionId, "cu-run-1");

    // 验证磁盘 thread.json 不落盘 computerUse 字段
    const rawDiskThread = await store.getChatThread("cu-bot", "primary");
    assert.equal((rawDiskThread as unknown as { computerUseSessionId?: string })?.computerUseSessionId, undefined);
    assert.equal((rawDiskThread as unknown as { computerUse?: unknown })?.computerUse, undefined);
  } finally {
    service.close();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  }
});

test("TaskBotService 私聊首轮与续聊次轮精确落盘单轮增量 usage、tokensPerSecond 与 reasoningEffort 并支持重启重载", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-usage-"));
  const store = new TaskBotStore(tempDir);
  const sessions = new FakeSessionManager();
  const eventsMap = (sessions as unknown as { eventsBySession: Map<string, SessionTimelineEntry[]> }).eventsBySession;
  const sessionMap = (sessions as unknown as { sessions: Map<string, RemoteSession> }).sessions;
  const emitFn = (sessions as unknown as { emit: (msg: ServerMessage) => void }).emit.bind(sessions);
  const notifyFn = (sessions as unknown as { notifyTerminal: (s: RemoteSession) => void }).notifyTerminal.bind(sessions);

  const makeUsageEntry = (
    seq: number,
    sessionId: string,
    opts: {
      total: { inputTokens: number; cachedInputTokens?: number; outputTokens: number; totalTokens: number };
      last?: { inputTokens: number; cachedInputTokens?: number; outputTokens: number; totalTokens: number };
      turnSpeed?: { outputTokens: number; generationMs: number; tokensPerSecond: number };
    },
  ): SessionTimelineEntry => ({
    sequence: seq,
    timestamp: "2026-12-13T12:00:00.000Z",
    message: {
      type: "session-output",
      sessionId,
      timestamp: "2026-12-13T12:00:00.000Z",
      payload: {
        sessionId,
        eventType: "thread/tokenUsage/updated",
        stream: "system",
        text: "",
        jsonPayload: {
          threadId: "thr_1",
          turnId: `turn_${seq}`,
          tokenUsage: {
            total: opts.total,
            ...(opts.last ? { last: opts.last } : {}),
            ...(opts.turnSpeed ? { turnSpeed: opts.turnSpeed } : {}),
          },
        },
      },
    } as unknown as ServerMessage,
  });

  const makeAnswerEntry = (seq: number, sessionId: string, text: string): SessionTimelineEntry => ({
    sequence: seq,
    timestamp: "2026-12-13T12:00:05.000Z",
    message: {
      type: "session-output",
      sessionId,
      timestamp: "2026-12-13T12:00:05.000Z",
      payload: {
        sessionId,
        eventType: "item/completed",
        text,
        jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text } },
      },
    } as unknown as ServerMessage,
  });

  sessions.onStart = (session, _input, _helpers) => {
    const turn1Usage = makeUsageEntry(1, session.id, {
      total: { inputTokens: 1200, cachedInputTokens: 300, outputTokens: 240, totalTokens: 1440 },
      turnSpeed: { outputTokens: 240, generationMs: 4000, tokensPerSecond: 60 },
    });
    const turn1Answer = makeAnswerEntry(2, session.id, "首轮已定位根因。");
    eventsMap.set(session.id, [turn1Usage, turn1Answer]);
    emitFn(turn1Usage.message);
    session.status = "completed";
    notifyFn(session);
  };

  sessions.continueSession = async (input) => {
    const current = sessionMap.get(input.sessionId);
    if (!current) return undefined;
    sessions.continued.push({ sessionId: input.sessionId, prompt: input.prompt });
    current.status = "running";
    setTimeout(() => {
      const prior = eventsMap.get(current.id) ?? [];
      const turn2Usage = makeUsageEntry(3, current.id, {
        total: { inputTokens: 2000, cachedInputTokens: 500, outputTokens: 360, totalTokens: 2360 },
        last: { inputTokens: 800, cachedInputTokens: 200, outputTokens: 120, totalTokens: 920 },
        turnSpeed: { outputTokens: 120, generationMs: 2400, tokensPerSecond: 50 },
      });
      const turn2Answer = makeAnswerEntry(4, current.id, "次轮已补充单测。");
      eventsMap.set(current.id, [...prior, turn2Usage, turn2Answer]);
      emitFn(turn2Usage.message);
      current.reasoningEffort = "xhigh";
      current.status = "completed";
      notifyFn(current);
    }, 5);
    return current;
  };

  const service = new TaskBotService({ store, sessions });
  try {
    await store.createBot({
      id: "usage-bot",
      name: "用量助手",
      provider: "codex",
      model: "gpt-6-sol",
      reasoningEffort: "high",
      workspacePath: tempDir,
    });

    await service.sendChatMessage("usage-bot", { content: "先分析" });
    for (let i = 0; i < 40; i += 1) {
      const th = await store.getChatThread("usage-bot", "primary");
      if (th?.status === "idle" && th.messages.length === 2) break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const afterTurn1 = await store.getChatThread("usage-bot", "primary");
    assert.equal(afterTurn1?.messages[1]?.model, "gpt-6-sol");
    assert.equal(afterTurn1?.messages[1]?.reasoningEffort, "high");
    assert.deepEqual(afterTurn1?.messages[1]?.usage, {
      inputTokens: 1200,
      cachedInputTokens: 300,
      outputTokens: 240,
      totalTokens: 1440,
      durationMs: 4000,
      tokensPerSecond: 60,
    });

    await service.sendChatMessage("usage-bot", { content: "继续写单测" });
    for (let i = 0; i < 40; i += 1) {
      const th = await store.getChatThread("usage-bot", "primary");
      if (th?.status === "idle" && th.messages.length === 4) break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const afterTurn2 = await store.getChatThread("usage-bot", "primary");
    assert.equal(afterTurn2?.messages[3]?.reasoningEffort, "xhigh");
    assert.deepEqual(afterTurn2?.messages[3]?.usage, {
      inputTokens: 800,
      cachedInputTokens: 200,
      outputTokens: 120,
      totalTokens: 920,
      durationMs: 2400,
      tokensPerSecond: 50,
    });

    // 模拟重启后新建 store/service 重载并分页查询，确认字段完整透传
    const reloadedStore = new TaskBotStore(tempDir);
    const reloadedService = new TaskBotService({ store: reloadedStore, sessions });
    try {
      const page = await reloadedService.getPrimaryChatView("usage-bot", { limit: 2 });
      assert.equal(page.thread.messages.length, 2);
      assert.equal(page.thread.messages[1]?.reasoningEffort, "xhigh");
      assert.deepEqual(page.thread.messages[1]?.usage, {
        inputTokens: 800,
        cachedInputTokens: 200,
        outputTokens: 120,
        totalTokens: 920,
        durationMs: 2400,
        tokensPerSecond: 50,
      });
    } finally {
      reloadedService.close();
    }
  } finally {
    service.close();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  }
});

test("TaskBotService 实时缓冲 tokenUsage 事件上限 128 条并在回合结束清理，无用量事件不写 0 tok", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-usage-cap-"));
  const store = new TaskBotStore(tempDir);
  const sessions = new FakeSessionManager();
  const eventsMap = (sessions as unknown as { eventsBySession: Map<string, SessionTimelineEntry[]> }).eventsBySession;
  const sessionMap = (sessions as unknown as { sessions: Map<string, RemoteSession> }).sessions;
  const emitFn = (sessions as unknown as { emit: (msg: ServerMessage) => void }).emit.bind(sessions);
  const notifyFn = (sessions as unknown as { notifyTerminal: (s: RemoteSession) => void }).notifyTerminal.bind(sessions);

  sessions.onStart = (session, _input, helpers) => {
    // 首轮无任何 tokenUsage 事件，应省略 usage（不写 0 tok），并回退模型 defaultEffort
    helpers.complete("首轮无用量信息");
  };

  sessions.continueSession = async (input) => {
    const current = sessionMap.get(input.sessionId);
    if (!current) return undefined;
    current.status = "running";
    setTimeout(() => {
      // 实时流推送 150 条 tokenUsage 事件（超过 128 上限），且 listRecentSessionEvents 不包含 usage（模拟滑窗截断）
      for (let i = 1; i <= 150; i += 1) {
        emitFn({
          type: "session-output",
          sessionId: current.id,
          timestamp: "2026-12-13T12:01:00.000Z",
          payload: {
            sessionId: current.id,
            eventType: "thread/tokenUsage/updated",
            stream: "system",
            text: "",
            jsonPayload: {
              threadId: "thr_cap",
              turnId: "turn_cap",
              tokenUsage: {
                total: { inputTokens: 9000 + i, outputTokens: 300 + i, totalTokens: 9300 + i * 2 },
                last: { inputTokens: 400 + i, outputTokens: 100 + i, totalTokens: 500 + i * 2 },
              },
            },
          },
        } as unknown as ServerMessage);
      }
      eventsMap.set(current.id, [
        {
          sequence: 999,
          timestamp: "2026-12-13T12:01:05.000Z",
          message: {
            type: "session-output",
            sessionId: current.id,
            timestamp: "2026-12-13T12:01:05.000Z",
            payload: {
              sessionId: current.id,
              eventType: "item/completed",
              text: "长会话截断后仍保留最新用量",
              jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: "长会话截断后仍保留最新用量" } },
            },
          },
        } as unknown as SessionTimelineEntry,
      ]);
      current.status = "completed";
      notifyFn(current);
    }, 5);
    return current;
  };

  const service = new TaskBotService({ store, sessions });
  try {
    await store.createBot({
      id: "cap-bot",
      name: "截断测试助手",
      provider: "claude-code",
      model: "claude-opus-4-6",
      reasoningEffort: "default",
      workspacePath: tempDir,
    });

    await service.sendChatMessage("cap-bot", { content: "第一轮" });
    for (let i = 0; i < 40; i += 1) {
      const th = await store.getChatThread("cap-bot", "primary");
      if (th?.status === "idle" && th.messages.length === 2) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const turn1 = await store.getChatThread("cap-bot", "primary");
    assert.equal(turn1?.messages[1]?.usage, undefined);
    assert.equal(turn1?.messages[1]?.reasoningEffort, "high");

    await service.sendChatMessage("cap-bot", { content: "第二轮长会话" });
    for (let i = 0; i < 40; i += 1) {
      const th = await store.getChatThread("cap-bot", "primary");
      if (th?.status === "idle" && th.messages.length === 4) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const turn2 = await store.getChatThread("cap-bot", "primary");
    assert.equal(turn2?.messages[3]?.usage?.inputTokens, 550);
    assert.equal(turn2?.messages[3]?.usage?.outputTokens, 250);
    assert.equal(turn2?.messages[3]?.usage?.totalTokens, 800);

    const bufferMap = (service as unknown as { capturedChatTokenUsageBySessionId: Map<string, SessionTimelineEntry[]> }).capturedChatTokenUsageBySessionId;
    // 线程状态先落盘，绑定及用量缓冲在回合 finally 内释放。
    await waitForTestState(() => service["runningChatTurns"].size === 0);
    assert.equal(bufferMap.size, 0);
  } finally {
    service.close();
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  }
});

async function chatFixture(t: import("node:test").TestContext, coordinator?: AccountFailoverCoordinator) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "taskbot-turn-"));
  const store = new TaskBotStore(root);
  const sessions = new FakeSessionManager();
  const service = new TaskBotService({ store, sessions, accountFailover: coordinator ? { coordinator } : undefined });
  t.after(async () => {
    service.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });
  const { bot } = await store.createBot({ id: "chat-turn", name: "测试助手", provider: "codex", workspacePath: root });
  const send = (content: string, queue = false) => service.sendChatMessage(bot.id, {
    content, ...(queue ? { deliveryMode: "queue" as const } : {}),
  });
  const wait = async (ready: () => boolean) => {
    for (let i = 0; i < 200; i++) {
      if (ready()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail("未进入预期会话状态");
  };
  const idle = async () => {
    await wait(() => !service.isBotBusy(bot.id));
    return service.getPrimaryChat(bot.id);
  };
  const sid = "sess_1";
  let seq = 0;
  const append = (eventType: string, jsonPayload: Record<string, unknown>) => {
    const message: ServerMessage = {
      type: "session-output", sessionId: sid, timestamp: new Date().toISOString(),
      payload: { sessionId: sid, stream: "event", eventType, jsonPayload },
    };
    sessions.append({ message, sequence: ++seq } as SessionTimelineEntry);
  };
  const answer = (text: string, turnId?: string) =>
    append("item/completed", { turnId, item: { type: "agentMessage", phase: "final_answer", text } });
  sessions.onStart = () => {};
  sessions.continueSession = async input => {
    sessions.continued.push(input);
    const current = sessions.getSessionById(input.sessionId)!;
    current.status = "running";
    current.activeTurnId = "turn-" + (sessions.continued.length + 1);
    return current;
  };
  return { store, service, sessions, bot, sid, send, wait, idle, append, answer };
}

test("单聊轮次隔离：三个无关需求，首字前无旧预览，迟到事件和无终答不污染历史分页", async t => {
  const { service, sessions, bot, sid, send, wait, idle, append, answer } = await chatFixture(t);
  await send("分析数据库");
  await wait(() => Boolean(sessions.getSessionById(sid)));
  const old = "数据库正文".repeat(500);
  append("item/reasoning/textDelta", { turnId: "turn-1", delta: "旧推理" });
  append("item/started", { turnId: "turn-1", item: { type: "commandExecution", command: "旧命令" } });
  append("turn/plan/updated", { turnId: "turn-1", plan: [{ step: "旧计划", status: "pending" }] });
  append("thread/tokenUsage/updated", { turnId: "turn-1", tokenUsage: {
    total: { inputTokens: 100, cachedInputTokens: 30, outputTokens: 50, totalTokens: 150 },
  } });
  answer(old, "turn-1");
  sessions.finish(sid);
  const first = await idle();
  assert.equal(first.messages.at(-1)?.usage?.totalTokens, 150);
  const second = await send("写一首诗");
  await wait(() => sessions.continued.length === 1);
  const view = await service.getPrimaryChatView(bot.id, {
    limit: 1, beforeMessageId: second.thread.messages.at(-1)!.id,
  });
  assert.equal(view.thread.sessionId, sid);
  assert.deepEqual(view.thread.messages, first.messages.slice(-1));
  assert.equal(view.thread.messages[0].content, old);
  assert.equal(view.messagePage?.hasMore, true);
  assert.equal(view.liveActivity?.status, "running");
  for (const field of ["preview", "reasoning", "steps", "plan"] as const) {
    assert.equal(view.liveActivity?.[field] === undefined, true, field);
  }
  assert.equal((await service.getBotPublicViewWithRuntime(bot.id))?.activeSummary, "正在思考与回复…");
  append("item/agentMessage/delta", { turnId: "turn-2", delta: "新诗" });
  append("item/reasoning/textDelta", { turnId: "turn-2", delta: "新推理" });
  append("item/started", { turnId: "turn-2", item: { type: "toolCall", name: "新工具" } });
  append("thread/tokenUsage/updated", { turnId: "turn-2", tokenUsage: {
    total: { inputTokens: 180, cachedInputTokens: 50, outputTokens: 65, totalTokens: 245 },
  } });
  sessions.append({ message: {
    type: "session-plan-updated", sessionId: sid, timestamp: new Date().toISOString(),
    payload: { sessionId: sid, threadId: "thread", turnId: "turn-1", explanation: null,
      steps: [{ step: "迟到的计划", status: "pending" }] },
  } });
  append("thread/tokenUsage/updated", { turnId: "turn-1", tokenUsage: {
    total: { inputTokens: 910, cachedInputTokens: 870, outputTokens: 425, totalTokens: 1335 },
  } });
  answer("迟到的旧答案", "turn-1");
  const live = (await service.getPrimaryChatView(bot.id)).liveActivity;
  assert.equal(live?.preview, "新诗");
  assert.equal(live?.reasoning, "新推理");
  assert.deepEqual(live?.steps?.map(s => s.title), ["新工具"]);
  assert.equal(live?.plan, undefined);
  answer("诗歌正文", "turn-2");
  sessions.finish(sid);
  const reply = (await idle()).messages.at(-1)!;
  assert.equal(reply.content, "诗歌正文");
  assert.deepEqual([reply.usage?.inputTokens, reply.usage?.cachedInputTokens, reply.usage?.outputTokens], [80, 20, 15]);
  await send("整理日程");
  await wait(() => sessions.continued.length === 2);
  append("item/completed", { turnId: "turn-3", item: { type: "agentMessage", phase: "commentary", text: "过程说明" } });
  sessions.finish(sid);
  const last = await idle();
  assert.equal(last.messages.at(-1)?.content, "已完成处理。");
  assert.equal(last.messages.at(-1)?.plan, undefined);
  assert.equal(last.messages.at(-1)?.usage, undefined);
  assert.deepEqual(last.messages[1], first.messages[1]);
  assert.equal(sessions.started.length, 1);
  assert.deepEqual(sessions.continued.map(c => c.prompt), ["写一首诗", "整理日程"]);
});

test("单聊轮次隔离：排队重建排除当前和未执行消息，保留最新回复且每项仅启动一次", async t => {
  const { sessions, sid, send, wait, idle, answer } = await chatFixture(t);
  sessions.continueSession = async input => {
    sessions.continued.push(input);
    return undefined;
  };
  await send("初始问题");
  await wait(() => sessions.started.length === 1);
  await send("队列甲", true);
  await send("队列乙", true);
  answer("首轮最新答复");
  sessions.finish(sid);
  await wait(() => sessions.started.length === 2);
  const first = sessions.started[1];
  assert.equal(first.prompt, "队列甲");
  assert.doesNotMatch(first.hiddenInstructions!, /队列甲|队列乙/);
  assert.match(first.hiddenInstructions!, /首轮最新答复/);
  sessions.finish("sess_2", "甲的最新答复");
  await wait(() => sessions.started.length === 3);
  const second = sessions.started[2];
  assert.equal(second.prompt, "队列乙");
  assert.doesNotMatch(second.hiddenInstructions!, /队列乙/);
  assert.equal(second.hiddenInstructions!.match(/队列甲/g)?.length, 1);
  assert.match(second.hiddenInstructions!, /甲的最新答复/);
  sessions.finish("sess_3", "乙的答复");
  await idle();
  assert.equal(sessions.started.length, 3);
  assert.deepEqual(sessions.continued.map(c => c.prompt), ["队列甲", "队列乙"]);
});

test("单聊轮次隔离：长窗口挤出锚点，无 turnId 的正文和换轮插话各自归属", async t => {
  const { sessions, sid, service, bot, send, wait, idle, answer, append } = await chatFixture(t);
  await send("第一轮");
  await wait(() => sessions.started.length === 1);
  for (let i = 0; i < 500; i++) append("item/updated", {});
  answer("旧答案");
  sessions.finish(sid);
  await idle();
  await send("第二轮");
  await wait(() => sessions.continued.length === 1);
  for (let i = 0; i < 510; i++) append("item/updated", {});
  answer("新答案");
  assert.equal((await service.getPrimaryChatView(bot.id)).liveActivity?.preview, "新答案");
  sessions.finish(sid);
  assert.equal((await idle()).messages.at(-1)?.content, "新答案");
  await send("第三轮");
  await wait(() => sessions.continued.length === 2);
  answer("插话前结果", "turn-3");
  const step = { id: "shared", type: "toolCall", name: "检查" };
  append("item/completed", { turnId: "turn-3", item: step });
  Object.assign(sessions, { steerSession: async () => {
    const session = sessions.getSessionById(sid)!;
    session.activeTurnId = "steered";
    append("item/started", { turnId: "steered", item: step });
    return session;
  } });
  assert.equal((await send("改为只分析")).deliveredMode, "steered");
  assert.equal((await service.getPrimaryChatView(bot.id)).liveActivity?.preview, undefined);
  append("item/completed", { turnId: "steered", item: step });
  const turn = (await service.getPrimaryChatView(bot.id)).liveActivity!.processTurnId!;
  const steps = (await service.getChatProcess(bot.id, turn, 0, 20)).events.filter(e => e.kind === "tool");
  assert.equal(steps.length, 3);
  assert.notEqual(steps[0].itemId, steps[1].itemId);
  assert.equal(steps[1].itemId, steps[2].itemId);
  answer("插话后结果", "steered");
  answer("原轮次迟到", "turn-3");
  sessions.finish(sid);
  assert.equal((await idle()).messages.at(-1)?.content, "插话后结果");
  assert.equal(sessions.started.length, 1);
  assert.equal(sessions.continued.length, 2);
});

test("单聊轮次隔离：续聊握手未返回只显示运行态，旧轮迟到计划不得写入中断记录", async t => {
  const { service, sessions, bot, sid, send, wait, idle, answer } = await chatFixture(t);
  await send("查询天气");
  await wait(() => sessions.started.length === 1);
  answer("昨天的天气", "weather");
  sessions.finish(sid);
  await idle();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = sessions.continueSession.bind(sessions);
  sessions.continueSession = async input => {
    const next = await original(input);
    await gate;
    return next;
  };
  await send("分析预算");
  await wait(() => sessions.continued.length === 1);
  try {
    sessions.append({ message: {
      type: "session-plan-updated", sessionId: sid, timestamp: new Date().toISOString(),
      payload: { sessionId: sid, threadId: "thread", turnId: "weather", explanation: null,
        steps: [{ step: "迟到的天气计划", status: "pending" }] },
    } });
    const { liveActivity } = await service.getPrimaryChatView(bot.id);
    assert.equal(liveActivity?.label, "正在思考与回复…");
    assert.equal(liveActivity?.preview, undefined);
    assert.equal(liveActivity?.plan, undefined);
  } finally {
    release();
  }
  const stopped = await service.interruptChatThread(bot.id);
  assert.equal(stopped.thread.messages.at(-1)?.plan, undefined);
  assert.equal(stopped.thread.messages.at(-1)?.content, "已停止本轮回复。");
  assert.equal(stopped.thread.messages[1].content, "昨天的天气");
  assert.equal(sessions.started.length, 1);
});

test("单聊轮次隔离：停止后立即再发，迟到的握手不能中断新一轮", async t => {
  const { service, sessions, bot, sid, send, wait, idle, answer } = await chatFixture(t);
  await send("第一轮");
  await wait(() => sessions.started.length === 1);
  answer("首轮结果");
  sessions.finish(sid);
  await idle();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = sessions.continueSession.bind(sessions);
  sessions.continueSession = async input => {
    const session = await original(input);
    if (input.prompt === "停止我") await gate;
    return session;
  };
  await send("停止我");
  await wait(() => sessions.continued.length === 1);
  await service.interruptChatThread(bot.id);
  await send("正常运行");
  await wait(() => sessions.continued.length === 2);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sessions.getSessionById(sid)?.status, "running");
  answer("新轮结果", "turn-3");
  sessions.finish(sid);
  assert.equal((await idle()).messages.at(-1)?.content, "新轮结果");
});

test("单聊过程分页：长正文、工具更新、重连、终态与清空", async t => {
  const { service, sessions, bot, sid, send, wait, idle, append, answer } = await chatFixture(t);
  const turnId = (await send("跟踪进度")).thread.messages.at(-1)!.id;
  await wait(() => Boolean(sessions.getSessionById(sid)));
  const read = (after = 0, authorized = true) => handleTaskBotAdminRoute({
    method: "GET", pathname: `/taskbots/${bot.id}/chat/process`, authorized,
    searchParams: new URLSearchParams({ turnId, after: String(after), limit: "13" }),
    readBody: async () => ({}),
  }, { service });
  assert.equal((await read(0, false))?.status, 401);
  assert.equal((await read(-1))?.status, 400);
  const chunk = "一段公开说明 🙂\n".repeat(3);
  for (let i = 0; i < 110; i++) append("item/agentMessage/delta", { itemId: "a", delta: chunk });
  append("item/reasoning/textDelta", { delta: "不公开" });
  append("item/completed", { item: { id: "a", type: "agentMessage", phase: "commentary", text: chunk.repeat(110) } });
  for (let i = 0; i < 16; i++) {
    const item = { type: "commandExecution", id: "c" + i, title: "步骤" + i, aggregatedOutput: "不公开", output: "不公开" };
    append("item/started", { item });
    append("item/completed", { item: { ...item, status: i === 3 ? "failed" : "completed" } });
  }
  append("item/completed", { item: { type: "agentMessage", id: "b", text: "第二段", phase: "commentary" } });
  const live = (await service.getPrimaryChatView(bot.id)).liveActivity;
  assert.equal(live?.processTurnId, turnId);
  assert.equal((await read())?.status, 200);
  const first = (await read())!.body as { nextCursor: number; hasMore: boolean };
  assert.equal(first.nextCursor, 13);
  assert.ok(first.hasMore);
  const reconnect = await read(first.nextCursor);
  answer("终答");
  sessions.finish(sid);
  const thread = await idle();
  assert.equal(thread.messages.at(-1)?.processTurnId, turnId);
  assert.deepEqual(await read(first.nextCursor), reconnect);
  const items = new Map<string, string>();
  let cursor = 0;
  for (;;) {
    const page = (await read(cursor))!.body as { nextCursor: number; hasMore: boolean; events: {
      seq: number; kind: string; itemId: string; text: string; op: string; status: string;
    }[] };
    assert.doesNotMatch(JSON.stringify(page), /不公开/);
    for (const e of page.events) {
      assert.equal(e.seq, ++cursor);
      items.set(e.itemId, e.kind === "text"
        ? (e.op === "append" ? items.get(e.itemId) ?? "" : "") + e.text : e.status);
    }
    assert.equal(page.nextCursor, cursor);
    if (!page.hasMore) break;
  }
  assert.equal(items.get("a"), chunk.repeat(110));
  assert.equal(items.get("b"), "第二段");
  assert.equal(items.get("c3"), "failed");
  assert.equal(items.size, 19);
  assert.deepEqual(((await read(cursor))!.body as { events: unknown[] }).events, []);
  await service.clearPrimaryChat(bot.id);
  assert.deepEqual(((await read())!.body as { events: unknown[] }).events, []);
});

test("单聊工具稀疏完成事件保留并行工具摘要、详情和实时标题，历史跨页按轮次隔离", async (t) => {
  const { service, store, sessions, bot, sid, send, wait, append } = await chatFixture(t);
  const turn = (await send("查询记忆")).thread.messages.at(-1)!.id;
  await wait(() => Boolean(sessions.getSessionById(sid)));
  const item = { type: "mcpToolCall", id: "a" };
  append("item/started", { item: { ...item, tool: "memory_read", arguments: { uri: "a.md\nextra" } } });
  append("item/started", { item: { ...item, id: "b", tool: "lookup", arguments: { query: "b" } } });
  append("item/updated", { item });
  append("item/completed", { item: { ...item, id: "b", status: "failed" } });
  append("item/completed", { item });
  const page = await service.getChatProcess(bot.id, turn, 2, 10);
  assert.deepEqual(page.events.map(e => e.kind === "tool" && [e.title, e.status, e.detail]), [
    ["memory_read a.md", "running", "a.md\nextra"], ["lookup b", "failed", undefined],
    ["memory_read a.md", "completed", "a.md\nextra"],
  ]);
  const live = (await service.getPrimaryChatView(bot.id)).liveActivity;
  assert.deepEqual(live?.steps?.map(s => [s.title, s.status]), [["memory_read", "completed"], ["lookup", "failed"]]);
  assert.equal(live?.label, "memory_read");

  const { DatabaseSync } = await import("node:sqlite");
  const { chatProcessFile } = await import("./taskbot-chat-process.js");
  const db = new DatabaseSync(chatProcessFile(store.chatDir(bot.id)));
  try {
    const saved = db.prepare("SELECT body FROM events WHERE turn=? ORDER BY seq DESC LIMIT 1").get(turn);
    assert.equal(JSON.parse(String(saved?.body)).title, "memory_read a.md");
    const insert = db.prepare("INSERT INTO events(turn,seq,body) VALUES(?,?,?)");
    const row = { kind: "tool", itemId: "a", title: "Tool", status: "completed" };
    insert.run("msg_old", 1, JSON.stringify({ ...row, title: "lookup old", status: "running" }));
    insert.run("msg_old", 2, JSON.stringify(row));
    insert.run("msg_old", 3, JSON.stringify({ ...row, itemId: "attempt-1:a" }));
    insert.run("msg_other", 1, JSON.stringify(row));
  } finally { db.close(); }
  const old = await service.getChatProcess(bot.id, "msg_old", 1, 10);
  assert.deepEqual(old.events.map(e => e.kind === "tool" && e.title), ["lookup old", "Tool"]);
  const other = await service.getChatProcess(bot.id, "msg_other", 0, 10);
  assert.equal(other.events[0]?.kind === "tool" && other.events[0].title, "Tool");
});

test("单聊过程与执行步骤：保留真实工具名与首次出现时间戳 at，并兼容历史无 at 记录读取", async (t) => {
  const { service, store, sessions, bot, sid, send, wait, append } = await chatFixture(t);
  const turnId = (await send("分析过程文件")).thread.messages.at(-1)!.id;
  await wait(() => Boolean(sessions.getSessionById(sid)));

  // 1. 先插入一条历史旧格式 process.sqlite 行（不含 at），验证向后兼容读取
  const { TaskBotChatProcess, chatProcessFile, readChatProcess } = await import("./taskbot-chat-process.js");
  const { DatabaseSync } = await import("node:sqlite");
  const legacyProc = new TaskBotChatProcess(store.chatDir(bot.id), turnId);
  legacyProc.close();
  const rawDb = new DatabaseSync(chatProcessFile(store.chatDir(bot.id)));
  rawDb.prepare("INSERT INTO events(turn,seq,body) VALUES(?,?,?)").run(
    "msg_legacy",
    1,
    JSON.stringify({ itemId: "old-1", kind: "tool", title: "read_file old.ts", status: "completed" }),
  );
  rawDb.close();
  const legacyPage = readChatProcess(store.chatDir(bot.id), "msg_legacy", 0, 10);
  assert.equal(legacyPage.events.length, 1);
  assert.equal(legacyPage.events[0]?.at, undefined);

  // 2. 同一 itemId 多次 append / updated / completed，应保留首次出现时间戳并展示真实工具名
  const t1 = "2026-12-15T04:09:00.000Z";
  const t2 = "2026-12-15T04:09:05.000Z";
  const t3 = "2026-12-15T04:09:12.000Z";
  sessions.append({
    message: {
      type: "session-output",
      sessionId: sid,
      timestamp: t1,
      payload: {
        sessionId: sid,
        eventType: "item/agentMessage/delta",
        jsonPayload: { itemId: "txt-1", delta: "第一句 " },
      },
    },
  });
  sessions.append({
    message: {
      type: "session-output",
      sessionId: sid,
      timestamp: t2,
      payload: {
        sessionId: sid,
        eventType: "item/agentMessage/delta",
        jsonPayload: { itemId: "txt-1", delta: "第二句" },
      },
    },
  });
  sessions.append({
    message: {
      type: "session-output",
      sessionId: sid,
      timestamp: t1,
      payload: {
        sessionId: sid,
        eventType: "item/started",
        jsonPayload: {
          item: {
            id: "tool-read-1",
            type: "toolCall",
            name: "read_file",
            title: "services/gateway/src/taskbot-chat-process.ts",
            status: "running",
          },
        },
      },
    },
  });
  sessions.append({
    message: {
      type: "session-output",
      sessionId: sid,
      timestamp: t2,
      payload: {
        sessionId: sid,
        eventType: "item/updated",
        jsonPayload: {
          item: {
            id: "tool-read-1",
            type: "toolCall",
            name: "read_file",
            title: "read_file services/gateway/src/taskbot-chat-process.ts",
            status: "running",
          },
        },
      },
    },
  });
  sessions.append({
    message: {
      type: "session-output",
      sessionId: sid,
      timestamp: t3,
      payload: {
        sessionId: sid,
        eventType: "item/completed",
        jsonPayload: {
          item: {
            id: "tool-read-1",
            type: "toolCall",
            name: "read_file",
            title: "services/gateway/src/taskbot-chat-process.ts",
            status: "completed",
          },
        },
      },
    },
  });

  // 缺失上游时间戳时回退合法 ISO 8601
  append("item/completed", {
    item: {
      id: "tool-edit-no-ts",
      type: "fileChange",
      toolName: "edit_file",
      title: "src/app.ts",
      status: "completed",
    },
  });

  const page = await service.getChatProcess(bot.id, turnId, 0, 20);
  const txtEvents = page.events.filter((e) => e.itemId === "txt-1");
  assert.equal(txtEvents.length, 2);
  assert.equal(txtEvents[0]?.at, t1);
  assert.equal(txtEvents[1]?.at, t1, "同一文本 itemId 多次 delta 应保留首次出现时间");

  const toolEvents = page.events.filter((e) => e.itemId === "tool-read-1");
  assert.equal(toolEvents.length, 3);
  for (const ev of toolEvents) {
    assert.equal(ev.at, t1, "同一工具 itemId started/updated/completed 应保留首次出现时间");
    assert.equal(ev.kind === "tool" && ev.title, "read_file services/gateway/src/taskbot-chat-process.ts");
  }

  const editEvent = page.events.find((e) => e.itemId === "tool-edit-no-ts");
  assert.ok(editEvent && editEvent.kind === "file");
  assert.equal(editEvent.title, "edit_file src/app.ts");
  assert.ok(editEvent.at && Number.isFinite(Date.parse(editEvent.at)), "缺失上游时间应回退合法 ISO 8601");

  // 3. 验证 commandExecution / fileChange / mcpToolCall / claudeTool / webSearch 参数与多行保留及脱敏
  append("item/completed", {
    item: {
      id: "cmd-shell-str",
      type: "commandExecution",
      command: "/bin/bash -lc 'rg -n foo services/\necho done'",
      status: "completed",
    },
  });
  append("item/completed", {
    item: {
      id: "cmd-shell-arr",
      type: "commandExecution",
      command: ["/bin/zsh", "-c", "git status --short\ngit log -1 --oneline"],
      status: "completed",
    },
  });
  append("item/completed", {
    item: {
      id: "file-multi",
      type: "fileChange",
      changes: [
        { path: "/data/remote_vibecoding_app/services/gateway/src/a.ts", status: "modified" },
        { path: "/data/remote_vibecoding_app/services/gateway/src/b.ts", status: "modified" },
      ],
      status: "completed",
    },
  });
  append("item/completed", {
    item: {
      id: "mcp-read",
      type: "mcpToolCall",
      server: "filesystem",
      tool: "read_file",
      arguments: { file_path: "/data/remote_vibecoding_app/services/gateway/src/taskbot-chat-process.ts", content: "不应该复制进detail" },
      status: "completed",
    },
  });
  append("item/completed", {
    item: {
      id: "claude-read",
      type: "claudeTool",
      toolName: "Read",
      input: { file_path: "/data/remote_vibecoding_app/services/gateway/src/taskbot-service.ts" },
      status: "completed",
    },
  });
  append("item/completed", {
    item: {
      id: "web-search",
      type: "webSearch",
      queries: ["rcodex taskbot process", "sqlite wal"],
      status: "completed",
    },
  });

  const extraPage = await service.getChatProcess(bot.id, turnId, page.nextCursor, 20);
  const cmdStr = extraPage.events.find((e) => e.itemId === "cmd-shell-str");
  assert.ok(cmdStr && cmdStr.kind === "command");
  assert.equal(cmdStr.title, "Shell rg -n foo services/\necho done");

  const cmdArr = extraPage.events.find((e) => e.itemId === "cmd-shell-arr");
  assert.ok(cmdArr && cmdArr.kind === "command");
  assert.equal(cmdArr.title, "Shell git status --short\ngit log -1 --oneline");

  const fileMulti = extraPage.events.find((e) => e.itemId === "file-multi");
  assert.ok(fileMulti && fileMulti.kind === "file");
  assert.equal(fileMulti.title, "Edit …/gateway/src/a.ts 等 2 处");
  assert.ok(fileMulti.detail?.includes("services/gateway/src/b.ts"));

  const mcpRead = extraPage.events.find((e) => e.itemId === "mcp-read");
  assert.ok(mcpRead && mcpRead.kind === "tool");
  assert.equal(mcpRead.title, "read_file …/gateway/src/taskbot-chat-process.ts");
  assert.equal(mcpRead.detail, "/data/remote_vibecoding_app/services/gateway/src/taskbot-chat-process.ts");
  assert.doesNotMatch(JSON.stringify(mcpRead), /不应该复制进detail/);

  const claudeRead = extraPage.events.find((e) => e.itemId === "claude-read");
  assert.ok(claudeRead && claudeRead.kind === "tool");
  assert.equal(claudeRead.title, "Read …/gateway/src/taskbot-service.ts");

  const webSearch = extraPage.events.find((e) => e.itemId === "web-search");
  assert.ok(webSearch && webSearch.kind === "tool");
  assert.equal(webSearch.title, "Search rcodex taskbot process");
  assert.equal(webSearch.detail, "rcodex taskbot process\nsqlite wal");
});

test("单聊过程：首轮启动返回前超出终态窗口，停止后重启回看不串轮", async t => {
  const { service, store, sessions, bot, sid, send, wait, append } = await chatFixture(t);
  const originalStart = sessions.startSession.bind(sessions);
  let ready = false;
  sessions.startSession = async input => {
    const session = await originalStart(input);
    sessions.append({ message: {
      type: "session-started", sessionId: sid, timestamp: session.createdAt, payload: { session },
    } });
    for (let i = 0; i < 520; i++) append("item/agentMessage/delta", { itemId: "early", delta: String(i) });
    ready = true;
    return session;
  };
  const id = (await send("开始")).thread.messages[0].id;
  await wait(() => ready);
  // startSession 返回后才绑定首轮并异步写入，等待首屏可读再核验分页。
  let page = await service.getChatProcess(bot.id, id, 0, 500);
  for (let i = 0; i < 100 && page.events.length < 200; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    page = await service.getChatProcess(bot.id, id, 0, 500);
  }
  assert.equal(page.events.length, 200);
  assert.equal(page.hasMore, true);
  assert.equal(page.events[0].kind === "text" && page.events[0].text, "0");
  const stopped = await service.interruptChatThread(bot.id);
  assert.equal(stopped.thread.messages.at(-1)?.processTurnId, id);
  service.close();
  const restarted = new TaskBotService({ store, sessions });
  t.after(() => restarted.close());
  const tail = await restarted.getChatProcess(bot.id, id, 400, 200);
  assert.equal(tail.nextCursor, 520);
  assert.equal(tail.hasMore, false);
  assert.equal((await restarted.getChatProcess(bot.id, "msg_other", 0, 100)).events.length, 0);
});

test("单聊过程：续聊握手只接收最终绑定的原生轮次，长单条跨页无裁剪", async t => {
  const { service, sessions, bot, sid, send, wait, idle, answer, append } = await chatFixture(t);
  await send("开始");
  await wait(() => Boolean(sessions.getSessionById(sid)));
  answer("首轮", "turn-1");
  sessions.finish(sid);
  await idle();
  const original = sessions.continueSession.bind(sessions);
  const text = "正文🙂".repeat(30000);
  sessions.continueSession = async input => {
    append("item/agentMessage/delta", { turnId: "unrelated", itemId: "x", delta: "其他轮" });
    append("item/agentMessage/delta", { turnId: "turn-2", itemId: "a", delta: text });
    append("item/agentMessage/delta", { turnId: "turn-2", itemId: "a", delta: "末尾" });
    return original(input);
  };
  const id = (await send("继续")).thread.messages.at(-1)!.id;
  await wait(() => sessions.continued.length === 1);
  const page = await service.getChatProcess(bot.id, id, 0, 100);
  assert.equal(page.events.length, 1);
  assert.ok(page.events[0].kind === "text" && page.events[0].text === text);
  assert.ok(page.hasMore);
  const tail = await service.getChatProcess(bot.id, id, page.nextCursor, 100);
  assert.equal(tail.nextCursor, 2);
  assert.equal(tail.events[0].kind === "text" && tail.events[0].text, "末尾");
  sessions.finish(sid);
  await idle();
});

test("切换智能体模型或提供商后：主会话线程即时同步，下一条请求严禁沿用旧 thread 模型或续跑旧模型会话", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-switch-model-"));
  const store = new TaskBotStore(root);
  const sessions = new FakeSessionManager();
  const service = new TaskBotService({ store, sessions });
  try {
    await store.createBot({
      id: "switch-bot",
      name: "切模助手",
      provider: "codex",
      providerConfigId: "prov-1",
      model: "gpt-5.4",
      reasoningEffort: "medium",
      workspacePath: root,
    });

    // 1. 首轮请求使用 gpt-5.4
    const r1 = await handleTaskBotAdminRoute(
      {
        method: "POST",
        pathname: "/taskbots/switch-bot/chat/messages",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ content: "第一轮分析" }),
      },
      { service },
    );
    assert.equal(r1?.status, 202);
    for (let i = 0; i < 40; i += 1) {
      const th = await store.getChatThread("switch-bot", "primary");
      if (th?.status === "idle" && th.messages.length === 2) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(sessions.started.length, 1);
    assert.equal(sessions.started[0]?.runtimeConfig?.model, "gpt-5.4");

    // 2. 通过 PUT /taskbots/:botId 同提供商切换模型到 gpt-6.1-sol
    const putRes = await handleTaskBotAdminRoute(
      {
        method: "PUT",
        pathname: "/taskbots/switch-bot",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({
          provider: "codex",
          providerConfigId: "prov-1",
          model: "gpt-6.1-sol",
          reasoningEffort: "high",
        }),
      },
      { service },
    );
    assert.equal(putRes?.status, 200);
    const afterPutThread = await store.getChatThread("switch-bot", "primary");
    assert.equal(afterPutThread?.model, "gpt-6.1-sol");

    // 不传 model/provider 发送次轮消息：不能 continueSession 旧 gpt-5.4，必须新建会话并使用 gpt-6.1-sol
    const r2 = await handleTaskBotAdminRoute(
      {
        method: "POST",
        pathname: "/taskbots/switch-bot/chat/messages",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ content: "第二轮用新模型" }),
      },
      { service },
    );
    assert.equal(r2?.status, 202);
    for (let i = 0; i < 40; i += 1) {
      const th = await store.getChatThread("switch-bot", "primary");
      if (th?.status === "idle" && th.messages.length === 4) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(sessions.continued.length, 0);
    assert.equal(sessions.started.length, 2);
    assert.equal(sessions.started[1]?.runtimeConfig?.model, "gpt-6.1-sol");
    assert.equal(sessions.started[1]?.runtimeConfig?.reasoningEffort, "high");
    assert.match(sessions.started[1]?.hiddenInstructions ?? "", /第一轮分析/);

    // 3. 通过 PATCH /taskbots/:botId 清空自定义 model（回落默认），下一轮也必须切新会话且不残留 gpt-6.1-sol
    const patchRes = await handleTaskBotAdminRoute(
      {
        method: "PATCH",
        pathname: "/taskbots/switch-bot",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ model: null, reasoningEffort: null }),
      },
      { service },
    );
    assert.equal(patchRes?.status, 200);
    const afterPatchThread = await store.getChatThread("switch-bot", "primary");
    assert.equal(afterPatchThread?.model, undefined);

    // 人为写入陈旧 thread 缓存以验证 sendChatMessage 绝不被历史 thread.model/provider 覆盖
    await store.updateChatThread("switch-bot", "primary", (cur) => ({
      ...cur,
      provider: "claude-code",
      providerConfigId: "stale-prov",
      model: "stale-legacy-model",
    }));

    const r3 = await handleTaskBotAdminRoute(
      {
        method: "POST",
        pathname: "/taskbots/switch-bot/chat/messages",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ content: "第三轮回落默认模型" }),
      },
      { service },
    );
    assert.equal(r3?.status, 202);
    for (let i = 0; i < 40; i += 1) {
      const th = await store.getChatThread("switch-bot", "primary");
      if (th?.status === "idle" && th.messages.length === 6) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(sessions.continued.length, 0);
    assert.equal(sessions.started.length, 3);
    assert.equal(sessions.started[2]?.provider, "codex");
    assert.equal(sessions.started[2]?.providerConfigId, "prov-1");
    assert.equal(sessions.started[2]?.runtimeConfig?.model, undefined);
  } finally {
    service.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  }
});

test("TaskBot 标签归一化、严格四类错误码、旧 bot.json 兼容及局部更新性能优化", async () => {
  assert.equal(TASKBOT_MAX_TAGS, 5);
  assert.equal(TASKBOT_TAG_MAX_CHARS, 16);

  // 1. parseTaskBotTagsStrict：去控制符/折叠空白/trim/大小写不敏感去重保序 & Unicode 16 字边界
  assert.equal(parseTaskBotTagsStrict(undefined), undefined);
  assert.equal(parseTaskBotTagsStrict(null), undefined);
  assert.equal(parseTaskBotTagsStrict([]), undefined);
  assert.deepEqual(
    parseTaskBotTagsStrict(["  Dev\u0007Ops  ", "dev\nops", "产品  设计", "🚀".repeat(16)]),
    ["DevOps", "dev ops", "产品 设计", "🚀".repeat(16)],
  );
  assert.deepEqual(
    parseTaskBotTagsStrict(["Dev", "dev", "Ops", "PM", "QA", "UI"]),
    ["Dev", "Ops", "PM", "QA", "UI"],
  );

  const assertTagErr = (raw: unknown, code: string) => {
    assert.throws(
      () => parseTaskBotTagsStrict(raw),
      (err: unknown) => err instanceof TaskBotValidationError && err.statusCode === 400 && err.code === code,
    );
  };
  assertTagErr("not-array", "taskbot_invalid_tags");
  assertTagErr(123, "taskbot_invalid_tags");
  assertTagErr(["ok", 42], "taskbot_invalid_tags");
  assertTagErr(["   \u0000\t  "], "taskbot_invalid_tag_empty");
  assertTagErr(["12345678901234567"], "taskbot_invalid_tag_too_long");
  assertTagErr(["🚀".repeat(17)], "taskbot_invalid_tag_too_long");
  assertTagErr(["a", "b", "c", "d", "e", "f"], "taskbot_tags_limit_exceeded");

  // 2. normalizeTaskBotTagsLenient：手改历史文件宽容兜底，绝不抛错
  assert.equal(normalizeTaskBotTagsLenient("bad"), undefined);
  assert.equal(normalizeTaskBotTagsLenient([]), undefined);
  assert.deepEqual(
    normalizeTaskBotTagsLenient([
      123,
      "   ",
      "  Frontend\nDev ",
      "frontend dev",
      "超长十六字符以上标签截断测试啊哈哈哈",
      "Tag3",
      "Tag4",
      "Tag5",
      "Tag6Ignored",
    ]),
    ["Frontend Dev", "超长十六字符以上标签截断测试啊哈", "Tag3", "Tag4", "Tag5"],
  );

  // 3. 路由与存储集成：创建、局部更新（不触发冗余模型同步/巡检刷新、不覆盖其他字段）、清空删键、旧 bot.json 兼容
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-tags-"));
  const store = new TaskBotStore(root);
  const sessions = new FakeSessionManager();
  const service = new TaskBotService({ store, sessions });
  try {
    // 模拟历史未含 tags 的 bot.json
    await store.createBot({ id: "legacy-bot", name: "历史助手", description: "保留字段", model: "gpt-5.4" });
    const legacyBot = await store.getBot("legacy-bot");
    assert.equal(legacyBot?.tags, undefined);

    // 模拟手改写入畸形 tags 到历史 bot.json，读取不报错且自动归一化
    const legacyJsonPath = path.join(store.botDir("legacy-bot"), "bot.json");
    const rawLegacy = JSON.parse(await fs.readFile(legacyJsonPath, "utf8")) as Record<string, unknown>;
    rawLegacy.tags = ["  Alpha ", "alpha", 99, "12345678901234567890"];
    await fs.writeFile(legacyJsonPath, JSON.stringify(rawLegacy, null, 2), "utf8");
    const healedLegacy = await store.getBot("legacy-bot");
    assert.deepEqual(healedLegacy?.tags, ["Alpha", "1234567890123456"]);

    // POST /taskbots 带 tags 创建
    const createRes = await handleTaskBotAdminRoute(
      {
        method: "POST",
        pathname: "/taskbots",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({
          id: "tagged-bot",
          name: "研发助手",
          description: "负责后端架构与交付",
          model: "gpt-5.4",
          tags: ["  研发 ", "后端", "研发"],
        }),
      },
      { service },
    );
    assert.equal(createRes?.status, 201);
    const createdBot = (createRes!.body as { bot: { tags?: string[]; description: string } }).bot;
    assert.deepEqual(createdBot.tags, ["研发", "后端"]);

    // 监听路由是否在纯 { tags } 更新时跳过了冗余同步
    let syncModelCalls = 0;
    let refreshHeartbeatCalls = 0;
    const origSync = service.syncPrimaryChatModelConfig.bind(service);
    const origHeartbeat = service.refreshBotHeartbeat.bind(service);
    service.syncPrimaryChatModelConfig = async (id: string) => {
      syncModelCalls += 1;
      await origSync(id);
    };
    service.refreshBotHeartbeat = async (id: string) => {
      refreshHeartbeatCalls += 1;
      await origHeartbeat(id);
    };

    // PATCH /taskbots/:botId 纯更新 tags（保留其他字段且不触发 syncPrimaryChatModelConfig / refreshBotHeartbeat）
    const patchTagsRes = await handleTaskBotAdminRoute(
      {
        method: "PATCH",
        pathname: "/taskbots/tagged-bot",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ tags: ["后端", "架构", "研发"] }),
      },
      { service },
    );
    assert.equal(patchTagsRes?.status, 200);
    const patchedBot = (patchTagsRes!.body as { bot: { tags?: string[]; name: string; description: string; model?: string } }).bot;
    assert.deepEqual(patchedBot.tags, ["后端", "架构", "研发"]);
    assert.equal(patchedBot.name, "研发助手");
    assert.equal(patchedBot.description, "负责后端架构与交付");
    assert.equal(patchedBot.model, "gpt-5.4");
    assert.equal(syncModelCalls, 0);
    assert.equal(refreshHeartbeatCalls, 0);

    // PATCH 不传 tags 时保持原有 tags 不变
    const patchNameRes = await handleTaskBotAdminRoute(
      {
        method: "PATCH",
        pathname: "/taskbots/tagged-bot",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ description: "更新简介不影响标签" }),
      },
      { service },
    );
    assert.equal(patchNameRes?.status, 200);
    assert.deepEqual((patchNameRes!.body as { bot: { tags?: string[] } }).bot.tags, ["后端", "架构", "研发"]);
    assert.equal(syncModelCalls, 0);
    assert.equal(refreshHeartbeatCalls, 0);

    // 400 非法 tags 拦截，且不破坏已有持久化标签
    const badRes = await handleTaskBotAdminRoute(
      {
        method: "PATCH",
        pathname: "/taskbots/tagged-bot",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ tags: ["1", "2", "3", "4", "5", "6"] }),
      },
      { service },
    );
    assert.equal(badRes?.status, 400);
    assert.equal((badRes!.body as { error: string }).error, "taskbot_tags_limit_exceeded");
    assert.deepEqual((await store.getBot("tagged-bot"))?.tags, ["后端", "架构", "研发"]);

    // GET /taskbots 列表透出 tags
    const listRes = await handleTaskBotAdminRoute(
      {
        method: "GET",
        pathname: "/taskbots",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      { service },
    );
    assert.equal(listRes?.status, 200);
    const listed = (listRes!.body as { bots: Array<{ id: string; tags?: string[] }> }).bots.find((b) => b.id === "tagged-bot");
    assert.deepEqual(listed?.tags, ["后端", "架构", "研发"]);

    // PATCH { tags: [] } 与 { tags: null } 清空并删除 bot.json 的 tags 键
    const clearEmptyRes = await handleTaskBotAdminRoute(
      {
        method: "PATCH",
        pathname: "/taskbots/tagged-bot",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ tags: [] }),
      },
      { service },
    );
    assert.equal(clearEmptyRes?.status, 200);
    assert.equal((clearEmptyRes!.body as { bot: { tags?: string[] } }).bot.tags, undefined);
    const rawAfterClear = JSON.parse(
      await fs.readFile(path.join(store.botDir("tagged-bot"), "bot.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal("tags" in rawAfterClear, false);

    await store.updateBot("tagged-bot", { tags: ["临时"] });
    const clearNullRes = await handleTaskBotAdminRoute(
      {
        method: "PUT",
        pathname: "/taskbots/tagged-bot",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ tags: null }),
      },
      { service },
    );
    assert.equal(clearNullRes?.status, 200);
    assert.equal((clearNullRes!.body as { bot: { tags?: string[] } }).bot.tags, undefined);
    const rawAfterNull = JSON.parse(
      await fs.readFile(path.join(store.botDir("tagged-bot"), "bot.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal("tags" in rawAfterNull, false);

    // 触及模型/巡检字段时按需触发对应刷新
    await handleTaskBotAdminRoute(
      {
        method: "PATCH",
        pathname: "/taskbots/tagged-bot",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ model: "gpt-6.0", enabled: true }),
      },
      { service },
    );
    assert.equal(syncModelCalls, 1);
    assert.equal(refreshHeartbeatCalls, 1);
  } finally {
    service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("单聊限流切号时新会话收到原指令和本地修改断点", async t => {
  const coordinator = new AccountFailoverCoordinator({});
  let active = "a";
  coordinator.registerRuntime("codex", undefined, {
    getActiveAccountId: () => active,
    getCandidates: () => ["a", "b"].map(id => ({ id, label: id, loggedIn: true, hasCredentials: true })),
    switchToAccount: id => { active = id; },
  });
  const { sessions, send, append, idle } = await chatFixture(t, coordinator);
  t.mock.method(sessions, "waitForSessionTerminal", async (id: string) => {
    const session = sessions.getSessionById(id)!;
    if (id !== "sess_1") {
      sessions.finish(id, "继续成功");
      return session;
    }
    append("item/completed", { item: { type: "fileChange", changes: [{ path: "a.ts" }] } });
    return { ...session, status: "failed", codexAccountId: active, resumeFailureReason: "usage limit exceeded, try again in 15m" };
  });
  await send("修改入口");
  await idle();
  assert.equal(active, "b");
  assert.match(sessions.started[1].prompt, /修改入口[\s\S]*a\.ts[\s\S]*严禁重复/);
});

test("任务变更按执行轮次独立采集，任务详情和单聊完成消息保持一致", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "taskbot-changes-"));
  const workspacePath = path.join(root, "repo");
  const store = new TaskBotStore(path.join(root, "data"));
  const sessions = new FakeSessionManager();
  const service = new TaskBotService({ store, sessions });
  t.after(async () => {
    service.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await fs.mkdir(workspacePath);
  await promisify(execFile)("git", ["init", "-q"], { cwd: workspacePath });
  await fs.writeFile(path.join(workspacePath, "prior.txt"), "历史草稿");
  const { bot } = await store.createBot({ id: "delta", name: "巡检", executionMode: "direct", workspacePath });
  for (const change of [false, true, false]) {
    sessions.onStart = (_session, input, { complete }) => {
      if (change) writeFileSync(path.join(input.workspacePath!, "new.txt"), "本轮新增");
      complete("完成");
    };
    const { task } = await service.submitTask(bot.id, { trigger: "console", prompt: change ? "写文件" : "只读巡检" });
    await service.waitForIdle();
    const expected = change ? ["new.txt"] : [];
    const detail = await store.getTaskDetail(bot.id, task.id);
    assert.equal(detail?.status, "completed");
    assert.deepEqual(detail?.changedFiles, expected);
    const chat = await store.getOrCreatePrimaryChatThread(bot.id);
    const message = chat.messages.find(m => m.taskId === task.id && m.taskEvent === "completed");
    assert.deepEqual(message?.changedFiles, expected);
  }
});

test("置顶管理路由校验权限、类型和不存在的智能体，轻量广播严格幂等", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "taskbot-pin-"));
  let now = Date.parse("2026-12-17T02:00:00Z");
  const store = new TaskBotStore(root, () => new Date(now));
  const service = new TaskBotService({ store, sessions: new FakeSessionManager() });
  t.after(async () => {
    service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const { bot } = await store.createBot({ id: "demo", name: "置顶测试" });
  const notifications: unknown[] = [];
  const unsubscribe = service.onBotUpdate(notice => notifications.push(notice));
  const call = async (suffix: string, body?: unknown, authorized = true) => {
    const response = await handleTaskBotAdminRoute({
      method: body === undefined ? "POST" : "PATCH",
      pathname: "/taskbots/" + suffix, authorized, searchParams: new URLSearchParams(),
      readBody: async () => body,
    }, { service });
    assert.ok(response);
    return { status: response.status, ...response.body as { ok: boolean; error?: string; bot: typeof bot } };
  };
  assert.equal((await call("demo/pin", undefined, false)).status, 401);
  for (const suffix of ["missing/pin", "missing/unpin", "missing"]) {
    const result = await call(suffix, suffix.includes("/") ? undefined : { pinned: true });
    assert.equal(result.status, 404);
    assert.equal(result.error, "taskbot_not_found");
  }
  for (const pinned of [1, "false", null, {}]) {
    const result = await call("demo", { pinned, name: "非法更新" });
    assert.equal(result.status, 400);
    assert.equal(result.error, "taskbot_invalid_pinned");
  }
  now += 1000;
  const pinnedAt = new Date(now).toISOString();
  const pin = await call("demo/pin");
  assert.equal(pin.status, 200);
  assert.equal(pin.ok, true);
  assert.equal(pin.bot.name, bot.name);
  assert.equal(pin.bot.pinned, true);
  assert.equal(pin.bot.pinnedAt, pinnedAt);
  assert.equal(pin.bot.updatedAt, bot.updatedAt);
  now += 1000;
  assert.equal((await call("demo", { pinned: true })).bot.pinnedAt, pinnedAt);
  assert.equal((await call("demo/pin")).bot.pinnedAt, pinnedAt);
  assert.equal((await call("demo/unpin")).bot.pinned, false);
  assert.equal((await call("demo/unpin")).bot.updatedAt, bot.updatedAt);
  assert.deepEqual(notifications, [
    { botId: "demo", updatedAt: pinnedAt, reason: "pin" },
    { botId: "demo", updatedAt: new Date(now).toISOString(), reason: "pin" },
  ]);
  unsubscribe();
  const mixed = await call("demo", { enabled: false, pinned: true });
  assert.equal(mixed.bot.enabled, false);
  assert.equal(mixed.bot.pinned, true);
  assert.equal((await call("demo", { pinned: false })).bot.pinned, false);
  assert.equal(notifications.length, 2);
});

test("sendChatMessage 拦截组内成员异值模型覆盖并返回 409", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-mg-chat-"));
  const store = new TaskBotStore(dir);
  const sessions = new FakeSessionManager();
  sessions.onStart = (_session, _input, helpers) => helpers.complete("ok");
  const service = new TaskBotService({ store, sessions });
  t.after(async () => {
    await waitForTestState(() => service["runningChatTurns"].size === 0);
    await service.waitForIdle();
    service.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  });
  await store.createBot({
    id: "grouped",
    name: "分组助手",
    provider: "codex",
    providerConfigId: "provider-a",
    model: "m1",
    reasoningEffort: "high",
  });
  await store.updateBot("grouped", {
    modelGroupId: "mg_12345678",
    provider: "codex",
    providerConfigId: "provider-a",
    model: "m1",
    reasoningEffort: "high",
  });

  const overrides = [
    { provider: "antigravity" as const },
    { providerConfigId: "provider-b" },
    { providerConfigId: null },
    { model: "m2" },
    { model: null },
    { reasoningEffort: "low" as const },
    { reasoningEffort: null },
  ];
  for (const override of overrides) {
    await assert.rejects(
      () => service.sendChatMessage("grouped", { content: "你好", ...override }),
      (error: unknown) => error instanceof TaskBotValidationError
        && error.code === "taskbot_managed_by_model_group"
        && error.statusCode === 409,
    );
  }
  assert.equal(sessions.started.length, 0);

  // 同值透传与缺省参数均允许正常发送
  const sameValue = await service.sendChatMessage("grouped", {
    content: "同值允许",
    provider: "codex",
    providerConfigId: "provider-a",
    model: "m1",
    reasoningEffort: "high",
  });
  assert.equal(sameValue.deliveredMode, "started");
  for (let i = 0; i < 40 && sessions.started.length === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(sessions.started.length, 1);
  assert.equal(sessions.started[0]?.providerConfigId, "provider-a");
  assert.equal(sessions.started[0]?.runtimeConfig?.model, "m1");
  assert.equal(sessions.started[0]?.runtimeConfig?.reasoningEffort, "high");
  for (let i = 0; i < 40; i++) {
    const primary = await service.getPrimaryChat("grouped");
    if (primary.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});

test("claude-code 启动对话跳过 permissionMode，deepseek-harness 跳过 auto，不影响 codex", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-tb-perm-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new TaskBotStore(dir);
  const sessions = new FakeSessionManager();
  sessions.onStart = (_session, _input, helpers) => helpers.complete("ok");
  const service = new TaskBotService({ store, sessions });
  t.after(() => service.close());

  await store.createBot({
    id: "claude-bot",
    name: "Claude 助手",
    provider: "claude-code",
    permissionMode: "auto",
    workspacePath: dir,
  });
  await store.createBot({
    id: "harness-bot",
    name: "Harness 助手",
    provider: "deepseek-harness",
    permissionMode: "auto",
    workspacePath: dir,
  });
  await store.createBot({
    id: "codex-bot",
    name: "Codex 助手",
    provider: "codex",
    permissionMode: "auto",
    workspacePath: dir,
  });

  await service.sendChatMessage("claude-bot", { content: "检查日志" });
  for (let i = 0; i < 40 && sessions.started.length < 1; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(sessions.started[0]?.provider, "claude-code");
  assert.equal(sessions.started[0]?.runtimeConfig?.permissionMode, undefined);
  assert.equal(Object.hasOwn(sessions.started[0]?.runtimeConfig ?? {}, "permissionMode"), false);

  await service.sendChatMessage("harness-bot", { content: "检查日志" });
  for (let i = 0; i < 40 && sessions.started.length < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(sessions.started[1]?.provider, "deepseek-harness");
  assert.equal(sessions.started[1]?.runtimeConfig?.permissionMode, undefined);
  assert.equal(Object.hasOwn(sessions.started[1]?.runtimeConfig ?? {}, "permissionMode"), false);

  await service.sendChatMessage("codex-bot", { content: "检查日志" });
  for (let i = 0; i < 40 && sessions.started.length < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(sessions.started[2]?.provider, "codex");
  assert.equal(sessions.started[2]?.runtimeConfig?.permissionMode, "auto");

  for (const botId of ["claude-bot", "harness-bot", "codex-bot"]) {
    for (let i = 0; i < 40; i++) {
      const primary = await service.getPrimaryChat(botId);
      if (primary.status !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
});

test("Antigravity 私聊累积真实水位，下一轮携带历史轮换，支持按智能体关闭", async context => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-agy-chat-"));
  const store = new TaskBotStore(dir);
  const sessions = new FakeSessionManager();
  const service = new TaskBotService({ store, sessions });
  const key = "RCODEX_AGY_TASKBOT_ROTATION_DISABLED_BOT_IDS";
  const saved = process.env[key];
  context.after(async () => {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
    service.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  });
  delete process.env[key];
  const { bot } = await store.createBot({ id: "agy-chat", name: "测试", provider: "antigravity" });
  const thread = await service.getPrimaryChat(bot.id);
  const send = async (content: string) => {
    await service.sendChatMessage(bot.id, { content });
    for (let n = 0; n < 100; n++) {
      const next = await store.getChatThread(bot.id, thread.id);
      if (next?.status === "idle" && next.messages.at(-1)?.role === "assistant") return next;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("等待智能体回复超时");
  };
  sessions.onStart = (session, _, { complete }) => {
    if (sessions.started.length === 1) {
      sessions.append({ message: {
        type: "session-output", sessionId: session.id, timestamp: new Date().toISOString(),
        payload: { sessionId: session.id, stream: "event", chunk: "", eventType: "thread/contextUsage/updated",
          jsonPayload: { contextUsage: { usedTokens: 180000 } } },
      } });
    }
    if (sessions.started.length === 3) {
      for (let n = 0; n < 4; n++) {
        sessions.append({ message: {
          type: "session-output", sessionId: session.id, timestamp: new Date().toISOString(),
          payload: { sessionId: session.id, stream: "event", chunk: "", eventType: "item/completed",
            jsonPayload: { item: { type: "dynamicToolCall", id: "pic-" + n, kind: "read",
              status: "completed", rawInput: { Path: "fixture-" + n + ".webp" } } } },
        } });
      }
    }
    complete("已核验阶段一");
  };
  const first = await send("核验阶段一");
  assert.equal(first.agySessionUsage?.lastContextUsedTokens, 180000);
  assert.match(sessions.started[0]!.hiddenInstructions!, /1x WebP.*MediaResolution: "low".*high/);
  const second = await send("继续阶段二");
  assert.notEqual(second.sessionId, first.sessionId);
  assert.equal(sessions.started[1]?.prompt, "继续阶段二");
  assert.match(sessions.started[1]!.hiddenInstructions!, /会话交接.*180000[\s\S]*已核验阶段一/);
  assert.equal(second.agySessionUsage?.turnCount, 1);
  assert.equal(second.agySessionUsage?.lastContextUsedTokens, undefined);
  const third = await send("同一会话");
  assert.equal(third.sessionId, second.sessionId);
  assert.equal(third.agySessionUsage?.turnCount, 2);
  assert.equal(third.agySessionUsage?.cumulativePlannerSteps, 2);
  await store.updateChatThread(bot.id, thread.id, current => ({
    ...current, agySessionUsage: { ...third.agySessionUsage!, cumulativePlannerSteps: 45 },
  }));
  const fourth = await send("下一步");
  assert.notEqual(fourth.sessionId, third.sessionId);
  assert.match(sessions.started[2]!.hiddenInstructions!, /45 步/);
  assert.equal(fourth.agySessionUsage?.agyImageUsage?.images, 4);
  const rotated = await send("复核读图结果");
  assert.notEqual(rotated.sessionId, fourth.sessionId);
  assert.match(sessions.started[3]!.hiddenInstructions!, /图片上下文/);
  assert.equal(rotated.agySessionUsage?.agyImageUsage, undefined);
  await store.updateChatThread(bot.id, thread.id, current => ({
    ...current, agySessionUsage: { ...rotated.agySessionUsage!, turnCount: 16 },
  }));
  process.env[key] = "other, agy-chat";
  const fifth = await send("关闭自动轮换");
  assert.equal(fifth.sessionId, rotated.sessionId);
  assert.equal(fifth.agySessionUsage, undefined);
});
