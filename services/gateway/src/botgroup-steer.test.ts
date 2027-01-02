import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ContinueSessionRequest, StartSessionRequest } from "./codex-session-manager.js";
import type { ServerMessage } from "./protocol.js";
import type { RemoteSession } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import type { SteerSessionRequest } from "./session/session-manager-types.js";
import { handleBotGroupRoute } from "./botgroup/botgroup-route.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

class ControllableSteerSessionManager implements TaskBotSessionManager {
  private seq = 0;
  readonly sessions = new Map<string, RemoteSession>();
  readonly events = new Map<string, SessionTimelineEntry[]>();
  readonly startCalls: Array<StartSessionRequest & { sessionId: string }> = [];
  readonly continueCalls: ContinueSessionRequest[] = [];
  readonly steerCalls: SteerSessionRequest[] = [];
  private readonly waiters = new Map<string, Array<(sess: RemoteSession) => void>>();
  private readonly listeners = new Set<(msg: ServerMessage) => void>();
  failNextSteer = false;

  async startSession(input: StartSessionRequest): Promise<RemoteSession> {
    this.seq += 1;
    const id = `steer-sess-${this.seq}`;
    const now = new Date().toISOString();
    const session: RemoteSession = {
      id,
      sessionType: "development",
      title: input.title || "mock",
      provider: input.provider || "codex",
      workspacePath: input.workspacePath,
      status: "running",
      activeTurnId: `turn-${this.seq}`,
      createdAt: now,
      updatedAt: now,
      events: [],
      approvals: [],
    };
    this.sessions.set(id, session);
    this.events.set(id, []);
    this.startCalls.push({ ...input, sessionId: id });
    return session;
  }

  async continueSession(input: ContinueSessionRequest): Promise<RemoteSession | undefined> {
    const sess = this.sessions.get(input.sessionId);
    if (!sess) return undefined;
    this.seq += 1;
    sess.status = "running";
    sess.activeTurnId = `turn-${this.seq}`;
    sess.updatedAt = new Date().toISOString();
    this.continueCalls.push(input);
    return sess;
  }

  async steerSession(input: SteerSessionRequest): Promise<RemoteSession | undefined> {
    this.steerCalls.push(input);
    if (this.failNextSteer) {
      this.failNextSteer = false;
      throw new Error("session_steer_unavailable");
    }
    const sess = this.sessions.get(input.sessionId);
    if (!sess || sess.status !== "running") return undefined;
    return sess;
  }

  finishTurn(sessionId: string, replyText: string): void {
    const sess = this.sessions.get(sessionId);
    if (!sess) throw new Error(`missing session ${sessionId}`);
    const list = this.events.get(sessionId) ?? [];
    list.push({
      seq: list.length + 1,
      message: {
        type: "session-output",
        sessionId,
        payload: {
          eventType: "item/completed",
          jsonPayload: {
            item: {
              type: "agentMessage",
              phase: "final_answer",
              text: replyText,
            },
          },
        },
      },
    } as unknown as SessionTimelineEntry);
    this.events.set(sessionId, list);
    sess.status = "completed";
    sess.activeTurnId = undefined;
    sess.updatedAt = new Date().toISOString();
    const pending = this.waiters.get(sessionId) ?? [];
    this.waiters.delete(sessionId);
    for (const resolve of pending) resolve(sess);
  }

  getSessionById(sessionId: string): RemoteSession | undefined {
    return this.sessions.get(sessionId);
  }

  async waitForSessionTerminal(sessionId: string): Promise<RemoteSession> {
    const sess = this.sessions.get(sessionId);
    if (!sess) throw new Error(`missing session ${sessionId}`);
    if (sess.status !== "running") return sess;
    return await new Promise<RemoteSession>((resolve) => {
      const list = this.waiters.get(sessionId) ?? [];
      list.push(resolve);
      this.waiters.set(sessionId, list);
    });
  }

  listRecentSessionEvents(sessionId: string): SessionTimelineEntry[] {
    return this.events.get(sessionId) ?? [];
  }

  async interruptSession(sessionId: string): Promise<RemoteSession | undefined> {
    const sess = this.sessions.get(sessionId);
    if (!sess) return undefined;
    sess.status = "cancelled";
    sess.activeTurnId = undefined;
    const pending = this.waiters.get(sessionId) ?? [];
    this.waiters.delete(sessionId);
    for (const resolve of pending) resolve(sess);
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

async function waitUntil(pred: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await pred())) {
    if (Date.now() > deadline) throw new Error("waitUntil timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function setupSteerEnv(options?: {
  autonomousEnabled?: boolean;
  taskIsolationMode?: "legacy" | "shadow" | "enforced";
  providers?: ConstructorParameters<typeof BotGroupService>[0]["providers"];
  fetchImpl?: typeof fetch;
  onRouterUsage?: ConstructorParameters<typeof BotGroupService>[0]["onRouterUsage"];
  autoRouteProviderConfigId?: string;
  autoRouteModel?: string;
}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-steer-data-"));
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-steer-repo-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  const botGroupStore = new BotGroupStore(dataDir);
  await botGroupStore.ensureRoot();

  await taskBotStore.createBot({
    id: "dev-codex",
    name: "主程",
    provider: "codex",
    model: "gpt-5.4",
    workspacePath: repoDir,
  });
  await taskBotStore.createBot({
    id: "qa-deepseek",
    name: "测试",
    provider: "deepseek-harness",
    model: "deepseek-reasoner",
    workspacePath: repoDir,
  });
  await taskBotStore.createBot({
    id: "ui-claude",
    name: "视觉",
    provider: "claude-code",
    model: "claude-sonnet",
    workspacePath: repoDir,
  });

  const sessions = new ControllableSteerSessionManager();
  const service = new BotGroupService({
    store: botGroupStore,
    taskBotStore,
    sessions,
    providers: options?.providers,
    fetchImpl: options?.fetchImpl,
    onRouterUsage: options?.onRouterUsage,
    maxGlobalConcurrency: 4,
  });

  const group = await service.createGroup({
    name: "实时引导测试群",
    workspacePath: repoDir,
    orchestration: {
      taskIsolationMode: options?.taskIsolationMode ?? "legacy",
      autonomousEnabled: options?.autonomousEnabled ?? false,
      ...(options?.autoRouteProviderConfigId ? { autoRouteProviderConfigId: options.autoRouteProviderConfigId } : {}),
      ...(options?.autoRouteModel ? { autoRouteModel: options.autoRouteModel } : {}),
    },
    members: [
      { botId: "dev-codex", role: "lead", handle: "dev" },
      { botId: "qa-deepseek", role: "reviewer", handle: "qa" },
      { botId: "ui-claude", role: "specialist", handle: "ui" },
    ],
  });

  return {
    group,
    store: botGroupStore,
    sessions,
    service,
    cleanup: async () => {
      await service.dispose();
      await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
      await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
    },
  };
}

test("BotGroup Steer: exposes canSteer capability, steers busy member in-turn, handles mixed @, and skips consumed seq in delta follow-up", async () => {
  const env = await setupSteerEnv();
  try {
    // 1. 验证 canSteer 能力通过成员公共视图下发
    const devMember = env.group.members.find((m) => m.botId === "dev-codex");
    const qaMember = env.group.members.find((m) => m.botId === "qa-deepseek");
    assert.equal(devMember?.canSteer, true);
    assert.equal(qaMember?.canSteer, false);

    // 2. 分别启动 dev-codex 与 qa-deepseek 并保持运行中
    await env.service.sendGroupMessage(env.group.id, {
      content: "@dev 先开始排查主流程问题",
    });
    await env.service.sendGroupMessage(env.group.id, {
      content: "@qa 同时帮我检查测试覆盖",
    });
    await waitUntil(() => env.sessions.startCalls.length >= 2);
    const devSessId = env.sessions.startCalls.find((c) => c.title?.endsWith(" · 主程"))!.sessionId;
    const qaSessId = env.sessions.startCalls.find((c) => c.title?.endsWith(" · 测试"))!.sessionId;

    // 3. 混合 @：dev-codex（运行中+支持steer）、qa-deepseek（运行中+不支持steer）、ui-claude（空闲）
    const mixed = await env.service.sendGroupMessage(env.group.id, {
      content: "@dev @qa @ui 补充核查暗黑模式",
    });
    assert.deepEqual(mixed.steeredBotIds, ["dev-codex"]);
    assert.deepEqual(mixed.userMessage.meta?.steeredBotIds, ["dev-codex"]);
    assert.deepEqual(mixed.userMessage.meta?.busyDeferredBotIds, ["qa-deepseek"]);
    assert.equal(mixed.userMessage.meta?.steerFallbackBotIds, undefined);

    // 验证 steerSession 确实被调到 dev-codex 的在途会话，且未生成多余路径拼接
    assert.equal(env.sessions.steerCalls.length, 1);
    assert.equal(env.sessions.steerCalls[0]?.sessionId, devSessId);
    assert.match(env.sessions.steerCalls[0]?.prompt ?? "", /中途追加要求/);
    assert.match(env.sessions.steerCalls[0]?.prompt ?? "", /补充核查暗黑模式/);

    // 空闲的 ui-claude 应立即开始执行
    await waitUntil(() => env.sessions.startCalls.length >= 3);
    const uiSessId = env.sessions.startCalls[2]!.sessionId;

    // 完成各自首轮：dev-codex 当轮收尾后不应再重复触发新轮；qa-deepseek 应消费其排队任务进入续聊
    env.sessions.finishTurn(uiSessId, "视觉已按暗黑模式核对完成。");
    env.sessions.finishTurn(devSessId, "主程已结合追加要求一并修完。");
    env.sessions.finishTurn(qaSessId, "测试首轮完成。");

    await waitUntil(() => env.sessions.continueCalls.some((c) => c.sessionId === qaSessId));
    env.sessions.finishTurn(qaSessId, "测试排队第二轮完成。");
    await env.service.waitForIdle();

    // 验证 dev-codex 没被重复触发第二轮
    assert.equal(
      env.sessions.continueCalls.filter((c) => c.sessionId === devSessId).length,
      0,
    );

    // 4. 再开启新一轮 @dev 续聊：验证先前已被 steer 消费的 mixed.userMessage.seq 不会再出现在增量背景里
    await env.service.sendGroupMessage(env.group.id, {
      content: "@dev 顺便看下构建结果",
    });
    await waitUntil(() => env.sessions.continueCalls.some((c) => c.sessionId === devSessId));
    const devContinueCall = env.sessions.continueCalls.find((c) => c.sessionId === devSessId)!;
    assert.equal(devContinueCall.sessionId, devSessId);
    assert.doesNotMatch(devContinueCall.prompt, /补充核查暗黑模式/);
    assert.match(devContinueCall.prompt, /顺便看下构建结果/);

    env.sessions.finishTurn(devSessId, "构建结果已确认无误。");
    await env.service.waitForIdle();
  } finally {
    await env.cleanup();
  }
});

test("BotGroup Steer: supports deliveryMode=queue override and gracefully falls back to queue on steer error", async () => {
  const env = await setupSteerEnv();
  try {
    await env.service.sendGroupMessage(env.group.id, { content: "@dev 开始主任务" });
    await waitUntil(() => env.sessions.startCalls.length === 1);
    const devSessId = env.sessions.startCalls[0]!.sessionId;

    // 1. 用户手动切换「改为本轮后排队」（经 HTTP 路由校验 deliveryMode 透传）
    const routeRes = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: `/botgroups/${env.group.id}/messages`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({
          content: "@dev 这条等本轮做完再处理",
          mentions: ["dev"],
          deliveryMode: "queue",
        }),
      },
      env.service,
    );
    assert.equal(routeRes?.status, 201);
    const queuedRes = routeRes!.body as {
      steeredBotIds: string[];
      userMessage: { meta?: Record<string, unknown> };
    };
    assert.deepEqual(queuedRes.steeredBotIds, []);
    assert.deepEqual(queuedRes.userMessage.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.equal(queuedRes.userMessage.meta?.steerFallbackBotIds, undefined);
    assert.equal(queuedRes.userMessage.meta?.steerDeliveryMode, "queue");
    assert.equal(env.sessions.steerCalls.length, 0);

    // 2. 模拟 steer 瞬间底层抛出异常：自动记录 steerFallbackBotIds 并兜底排队执行
    env.sessions.failNextSteer = true;
    const fallbackRes = await env.service.sendGroupMessage(env.group.id, {
      content: "@dev 竞态兜底测试指令",
    });
    assert.deepEqual(fallbackRes.steeredBotIds, []);
    assert.deepEqual(fallbackRes.userMessage.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.deepEqual(fallbackRes.userMessage.meta?.steerFallbackBotIds, ["dev-codex"]);
    assert.equal(env.sessions.steerCalls.length, 1);

    // 结束第一轮后，dev-codex 跨协作链合并批消费两条常规排队任务（generation 2 手动排队 + generation 3 竞态降级排队）
    env.sessions.finishTurn(devSessId, "主任务完成。");
    await waitUntil(() => env.sessions.continueCalls.length >= 1);
    assert.equal(env.sessions.continueCalls.length, 1);
    assert.match(env.sessions.continueCalls[0]!.prompt, /这条等本轮做完再处理/);
    assert.match(env.sessions.continueCalls[0]!.prompt, /竞态兜底测试指令/);

    env.sessions.finishTurn(devSessId, "合并后的排队任务已全部完成。");
    await env.service.waitForIdle();
    assert.equal(env.sessions.continueCalls.length, 1);
  } finally {
    await env.cleanup();
  }
});

test("BotGroup Steer: bot handoff steers busy target mid-turn, preserves Fan-in barrier across chains, skips steered seq, and falls back on error", async () => {
  const env = await setupSteerEnv({ autonomousEnabled: true });
  try {
    // 1. 启动 dev-codex 与 qa-deepseek 并保持忙碌（链 1、链 2）
    await env.service.sendGroupMessage(env.group.id, { content: "@dev 先执行链1主任务" });
    await env.service.sendGroupMessage(env.group.id, { content: "@qa 先执行链2测试检查" });
    await waitUntil(() => env.sessions.startCalls.length >= 2);
    const devSessId = env.sessions.startCalls.find((c) => c.title?.endsWith(" · 主程"))!.sessionId;
    const qaSessId = env.sessions.startCalls.find((c) => c.title?.endsWith(" · 测试"))!.sessionId;

    // 2. 启动链 3：ui-claude 完成后同时交棒忙碌的 dev（支持 steer）与 qa（不支持 steer）
    await env.service.sendGroupMessage(env.group.id, { content: "@ui 出稿后直接交棒研发与测试" });
    await waitUntil(() => env.sessions.startCalls.length >= 3);
    const uiSessId = env.sessions.startCalls.find((c) => c.title?.endsWith(" · 视觉"))!.sessionId;

    env.sessions.finishTurn(
      uiSessId,
      [
        "视觉稿已完成，交棒两位同步处理。",
        "",
        "```botgroup-action",
        JSON.stringify({
          action: "delegate",
          handoffs: [
            { to: "dev", task: "按新视觉稿补充前端样式" },
            { to: "qa", task: "核对新视觉稿用例覆盖" },
          ],
        }),
        "```",
      ].join("\n"),
    );

    // 等待 ui-claude 发言落盘并向 dev-codex 发起实时 steer
    await waitUntil(async () => env.sessions.steerCalls.length === 1 &&
      (await env.service.getTimeline(env.group.id, { limit: 20 })).messages.some(m =>
        m.senderBotId === "ui-claude" && m.meta?.steeredBotIds?.includes("dev-codex")));
    const uiMsgs = await env.service.getTimeline(env.group.id, { limit: 20 });
    const uiReply = uiMsgs.messages.find((m) => m.senderBotId === "ui-claude")!;
    assert.deepEqual(uiReply.meta?.steeredBotIds, ["dev-codex"]);
    assert.deepEqual(uiReply.meta?.busyDeferredBotIds, ["qa-deepseek"]);
    assert.equal(uiReply.meta?.steerFallbackBotIds, undefined);
    assert.equal(env.sessions.steerCalls[0]?.sessionId, devSessId);
    assert.match(env.sessions.steerCalls[0]?.prompt ?? "", /视觉/);
    assert.match(env.sessions.steerCalls[0]?.prompt ?? "", /按新视觉稿补充前端样式/);

    // 3. qa-deepseek 先跑完链 2 和链 3 的排队任务；此时 dev-codex 仍在运行，链 3 不得提前触发 Fan-in
    env.sessions.finishTurn(qaSessId, "链2原测试完成。");
    await waitUntil(() => env.sessions.continueCalls.some((c) => c.sessionId === qaSessId));
    env.sessions.finishTurn(qaSessId, "链3核对新视觉稿用例完成。");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      env.sessions.continueCalls.filter((c) => c.sessionId === uiSessId).length,
      0,
      "dev-codex 尚未结束时，链 3 不得抢跑触发 Fan-in 收口",
    );

    // 4. dev-codex 完成本轮（已消化 steer）：不额外触发排队重跑，且链 3 立即汇聚唤醒 ui-claude 做 Fan-in 收口
    env.sessions.finishTurn(devSessId, "主程已一并完成链1主任务与新视觉稿样式。");
    await waitUntil(() => env.sessions.continueCalls.some((c) => c.sessionId === uiSessId));
    assert.equal(
      env.sessions.continueCalls.filter((c) => c.sessionId === devSessId).length,
      0,
    );
    const uiSynCall = env.sessions.continueCalls.find((c) => c.sessionId === uiSessId)!;
    assert.match(uiSynCall.prompt, /汇总收口/);
    env.sessions.finishTurn(uiSessId, "全组已完成收口。");
    await env.service.waitForIdle();

    // 5. 再次 @dev 续聊：验证已被 steer 消化的 uiReply.seq 不会重复出现在 delta 背景中
    await env.service.sendGroupMessage(env.group.id, { content: "@dev 顺便看下构建状态" });
    await waitUntil(() => env.sessions.continueCalls.some((c) => c.sessionId === devSessId));
    const devDeltaCall = env.sessions.continueCalls.find((c) => c.sessionId === devSessId)!;
    assert.doesNotMatch(devDeltaCall.prompt.split("## 同群实时工作态势")[0]!, /视觉稿已完成，交棒两位同步处理/);
    assert.match(devDeltaCall.prompt, /顺便看下构建状态/);
    env.sessions.finishTurn(devSessId, "构建正常。");
    await env.service.waitForIdle();

    // 6. Bot handoff steer 抛错时无感降级排队，并写入 steerFallbackBotIds
    await env.service.sendGroupMessage(env.group.id, { content: "@dev 启动新一轮主任务" });
    await waitUntil(() => env.sessions.continueCalls.filter((c) => c.sessionId === devSessId).length >= 2);
    await env.service.sendGroupMessage(env.group.id, { content: "@ui 再派发一次开发核对" });
    await waitUntil(() => env.sessions.continueCalls.filter((c) => c.sessionId === uiSessId).length >= 2);

    env.sessions.failNextSteer = true;
    env.sessions.finishTurn(
      uiSessId,
      [
        "请主程补充检查边界。",
        "",
        "```botgroup-action",
        JSON.stringify({
          action: "delegate",
          handoffs: [{ to: "dev", task: "补充边界异常兜底" }],
        }),
        "```",
      ].join("\n"),
    );

    await waitUntil(async () => env.sessions.steerCalls.length >= 2 &&
      (await env.service.getTimeline(env.group.id, { limit: 10 })).messages.some(m =>
        m.senderBotId === "ui-claude" && m.meta?.steerFallbackBotIds?.includes("dev-codex")));
    const afterMsgs = await env.service.getTimeline(env.group.id, { limit: 10 });
    const latestUiMsg = [...afterMsgs.messages].reverse().find((m) => m.senderBotId === "ui-claude")!;
    assert.deepEqual(latestUiMsg.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.deepEqual(latestUiMsg.meta?.steerFallbackBotIds, ["dev-codex"]);
    assert.equal(latestUiMsg.meta?.steeredBotIds, undefined);

    // 结束 dev-codex 当前轮后，降级排队的“补充边界异常兜底”应立即续聊执行
    env.sessions.finishTurn(devSessId, "新一轮主任务完成。");
    await waitUntil(() => env.sessions.continueCalls.filter((c) => c.sessionId === devSessId).length >= 3);
    const devFallbackCall = env.sessions.continueCalls.filter((c) => c.sessionId === devSessId)[2]!;
    assert.match(devFallbackCall.prompt, /补充边界异常兜底/);
    env.sessions.finishTurn(devSessId, "边界兜底已补齐。");
    await env.service.waitForIdle();
    assert.equal(env.sessions.continueCalls.filter((c) => c.sessionId === uiSessId).length, 2);
  } finally {
    await env.cleanup();
  }
});

test("BotGroup Steer: LLM 联合判别显式 @ 转 queue 与无 @ 自动认领热注入 steer（含 taskSummary 透传与异常兜底）", async () => {
  const usageRecords: Array<{ channel: string; model: string }> = [];
  let llmMode: "explicit_queue" | "claim_steer" | "error" = "explicit_queue";
  let capturedPrompt = "";

  const env = await setupSteerEnv({
    autoRouteProviderConfigId: "fast-router",
    autoRouteModel: "fast-mini",
    onRouterUsage: (rec) => usageRecords.push({ channel: rec.channel, model: rec.model }),
    providers: {
      list: () => [],
      get: (id) =>
        id === "fast-router"
          ? ({
              id: "fast-router",
              name: "Fast Router",
              type: "openai-compatible",
              enabled: true,
              baseUrl: "https://mock-router.local/v1",
              apiKey: "mock-key",
              models: ["fast-mini"],
              defaultModel: "fast-mini",
              createdAt: "2026-12-06T00:00:00.000Z",
              updatedAt: "2026-12-06T00:00:00.000Z",
            } as never)
          : undefined,
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
      };
      capturedPrompt = body.messages?.find((m) => m.role === "user")?.content ?? "";
      if (llmMode === "error") {
        return new Response("upstream error", { status: 500 });
      }
      const content =
        llmMode === "explicit_queue"
          ? JSON.stringify({ intents: { "dev-codex": "queue" } })
          : JSON.stringify({
              claims: [{ botId: "dev-codex", note: "把空字符串校验一并补进当前鉴权改动", delivery: "steer" }],
            });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 64, completion_tokens: 18, total_tokens: 82 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  try {
    // 1. 启动 dev-codex（空闲 @dev，零 LLM 调用）
    await env.service.sendGroupMessage(env.group.id, { content: "@dev 开始重构登录鉴权接口" });
    await waitUntil(() => env.sessions.startCalls.length === 1);
    const devSessId = env.sessions.startCalls[0]!.sessionId;
    assert.equal(usageRecords.length, 0, "全空闲显式 @ 不应调用决策模型");

    // 2. 忙碌中显式 @dev，LLM 判为无关新任务 -> 转 queue（不触发 steer）
    llmMode = "explicit_queue";
    const queuedExplicit = await env.service.sendGroupMessage(env.group.id, {
      content: "@dev 等这轮重构做完，帮我部署一下测试环境",
    });
    assert.deepEqual(queuedExplicit.steeredBotIds, []);
    assert.deepEqual(queuedExplicit.userMessage.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.equal(queuedExplicit.userMessage.meta?.steerFallbackBotIds, undefined);
    assert.equal(queuedExplicit.userMessage.meta?.deliveryDecisionSource, "llm");
    assert.deepEqual(queuedExplicit.userMessage.meta?.deliveryIntents, { "dev-codex": "queue" });
    assert.equal(env.sessions.steerCalls.length, 0);
    assert.equal(usageRecords.length, 1);
    assert.match(capturedPrompt, /开始重构登录鉴权接口/);

    // 3. 忙碌中发无 @ 消息，LLM 一步认领 dev-codex 并判 delivery=steer -> 实时热注入
    llmMode = "claim_steer";
    const steeredClaim = await env.service.sendGroupMessage(env.group.id, {
      content: "顺便把空字符串 token 也在同一处拦掉",
    });
    assert.equal(steeredClaim.routeReason, "claim");
    assert.deepEqual(steeredClaim.steeredBotIds, ["dev-codex"]);
    assert.deepEqual(steeredClaim.userMessage.meta?.steeredBotIds, ["dev-codex"]);
    assert.equal(steeredClaim.userMessage.meta?.deliveryDecisionSource, "llm");
    assert.deepEqual(steeredClaim.userMessage.meta?.deliveryIntents, { "dev-codex": "steer" });
    assert.equal(env.sessions.steerCalls.length, 1);
    assert.match(env.sessions.steerCalls[0]?.prompt ?? "", /空字符串 token/);

    // 4. 忙碌中无 @ 且 LLM 异常 -> 兜底交 Lead(dev-codex) 并强制兜底 queue（不误触发 steer）
    llmMode = "error";
    const fallbackClaim = await env.service.sendGroupMessage(env.group.id, {
      content: "另外看下限流策略要不要调整",
    });
    assert.equal(fallbackClaim.routeReason, "lead_fallback");
    assert.deepEqual(fallbackClaim.steeredBotIds, []);
    assert.deepEqual(fallbackClaim.userMessage.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.equal(fallbackClaim.userMessage.meta?.deliveryDecisionSource, "fallback");
    assert.deepEqual(fallbackClaim.userMessage.meta?.deliveryIntents, { "dev-codex": "queue" });
    assert.equal(env.sessions.steerCalls.length, 1);

    // 5. 结束首轮 -> 排队中的两轮（显式 queue + 兜底 queue）合并续聊消费；被 steer 的消息不再重复出现在增量背景中
    env.sessions.finishTurn(devSessId, "鉴权接口重构及空串校验已一并完成。");
    await waitUntil(() => env.sessions.continueCalls.length >= 1);
    const followUpPrompt = env.sessions.continueCalls[0]!.prompt;
    assert.match(followUpPrompt, /部署一下测试环境/);
    assert.match(followUpPrompt, /限流策略要不要调整/);
    assert.doesNotMatch(followUpPrompt, /顺便把空字符串 token/);

    env.sessions.finishTurn(devSessId, "部署与限流检查已完成。");
    await env.service.waitForIdle();
  } finally {
    await env.cleanup();
  }
});

test("enforced 模式下同任务管理员热注入成功，不建新波次并持久化 anchors 且正常结算", async () => {
  const env = await setupSteerEnv({ taskIsolationMode: "enforced", autonomousEnabled: true });
  try {
    // 1. 启动任务 1
    const first = await env.service.sendGroupMessage(env.group.id, { content: "@dev 开始重构登录鉴权" });
    await waitUntil(() => env.sessions.startCalls.length === 1);
    const devSessId = env.sessions.startCalls[0]!.sessionId;
    const task1Id = `${env.group.id}:${first.userMessage.seq}` as const;

    // 2. 忙碌中显式 @dev 追加要求 -> enforced 同任务热注入成功
    const steered = await env.service.sendGroupMessage(env.group.id, { content: "@dev 补充空字符串校验" });
    assert.deepEqual(steered.steeredBotIds, ["dev-codex"]);
    assert.deepEqual(steered.userMessage.meta?.steeredBotIds, ["dev-codex"]);
    assert.equal(steered.userMessage.meta?.busyDeferredBotIds, undefined);
    assert.equal(steered.userMessage.meta?.steerFallbackBotIds, undefined);
    assert.equal(steered.userMessage.meta?.continueTaskRootSeq, first.userMessage.seq);
    assert.equal(env.sessions.steerCalls.length, 1);

    // 台账不新建任务/波次/intent，且原 dispatched intent 写入 steeredMessageSeqs
    const ledgerFile = await env.service.ledger(env.group.id).read();
    assert.deepEqual(Object.keys(ledgerFile.tasks), [task1Id]);
    const t1 = ledgerFile.tasks[task1Id]!;
    assert.equal(Object.keys(t1.waves).length, 1);
    assert.equal(t1.intents.length, 1);
    assert.equal(t1.intents[0]!.status, "dispatched");
    assert.deepEqual(t1.intents[0]!.steeredMessageSeqs, [steered.userMessage.seq]);

    // 3. 回合完成后正常结算为 completed，重启恢复不误报 interrupted_by_restart
    env.sessions.finishTurn(devSessId, "重构与空字符串校验已完成。");
    await env.service.waitForIdle();
    const settled = await env.service.ledger(env.group.id).getTask(task1Id);
    assert.equal(settled?.status, "completed");
    assert.equal((await env.service.ledger(env.group.id).recoverWithSummary()).interrupted.length, 0);
  } finally {
    await env.cleanup();
  }
});

test("enforced 模式下跨任务/无 taskScope/拍板核销/成员交棒均策略性排队，竞态失败才记 steerFallbackBotIds", async () => {
  let routerMode: "matched_ask" | "normal" = "normal";
  let pendingAskSeq = 0;
  const env = await setupSteerEnv({
    taskIsolationMode: "enforced",
    autonomousEnabled: true,
    autoRouteProviderConfigId: "router-cfg",
    autoRouteModel: "fast-mini",
    providers: {
      list: () => [],
      get: (id: string) =>
        id === "router-cfg"
          ? ({
              id: "router-cfg",
              name: "Mock Router",
              type: "openai-compatible",
              enabled: true,
              baseUrl: "https://mock-router.local/v1",
              apiKey: "mock-key",
              models: ["fast-mini"],
              defaultModel: "fast-mini",
              createdAt: "2026-12-24T00:00:00.000Z",
              updatedAt: "2026-12-24T00:00:00.000Z",
            } as never)
          : undefined,
    },
    fetchImpl: async () => {
      const content =
        routerMode === "matched_ask"
          ? JSON.stringify({
              matchedAskSeq: pendingAskSeq,
              claims: [{ botId: "dev-codex", note: "继续处理拍板", delivery: "steer" }],
            })
          : JSON.stringify({ intents: { "dev-codex": "steer" } });
      return new Response(
        JSON.stringify({ choices: [{ message: { content } }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  try {
    // 1. 先创建并完成两个由 dev-codex 发起的待拍板历史任务（制造不同 rootSeq 与两个 pending ask）
    const t0Msg = await env.service.sendGroupMessage(env.group.id, { content: "@dev 历史任务" });
    await waitUntil(() => env.sessions.startCalls.length === 1);
    const activeSessId = env.sessions.startCalls[0]!.sessionId;
    env.sessions.finishTurn(
      activeSessId,
      '请确认方案1：\n```botgroup-action\n{"action":"ask_user","question":"选择方案1？","options":["A","B"]}\n```',
    );
    const waitPendingAskCount = async (expectedCount: number) => {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const state = await env.store.queryMessages(env.group.id, { limit: 40 });
        const pending = state.messages.filter((m) => m.meta?.askUserStatus === "pending");
        if (pending.length >= expectedCount) return pending;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`waitPendingAskCount(${expectedCount}) timeout`);
    };
    await waitPendingAskCount(1);
    await env.service.waitForIdle();

    await env.service.sendGroupMessage(env.group.id, { content: "@dev 历史任务2" });
    await waitUntil(() => env.sessions.continueCalls.length === 1);
    env.sessions.finishTurn(
      activeSessId,
      '请确认方案2：\n```botgroup-action\n{"action":"ask_user","question":"选择方案2？","options":["X","Y"]}\n```',
    );
    const pendingAsks = await waitPendingAskCount(2);
    const devAskSeq1 = pendingAsks[0]!.seq;
    const devAskSeq2 = pendingAsks[1]!.seq;
    await env.service.waitForIdle();

    // 2. 创建并保持在途任务 T1（dev-codex 运行中）
    const t1Msg = await env.service.sendGroupMessage(env.group.id, { content: "@dev 执行当前主任务" });
    await waitUntil(() => env.sessions.continueCalls.length === 2);

    // 2a. 显式指向另一任务 T0 的 rootSeq -> 跨任务策略性排队，无 steerFallbackBotIds
    const crossTask = await env.service.sendGroupMessage(env.group.id, {
      content: `@dev 继续推进 #${t0Msg.userMessage.seq}`,
    });
    assert.deepEqual(crossTask.steeredBotIds, []);
    assert.deepEqual(crossTask.userMessage.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.equal(crossTask.userMessage.meta?.steerFallbackBotIds, undefined);
    assert.equal(env.sessions.steerCalls.length, 0);

    // 2b. 定向拍板（replyToAskSeq 指向忙碌 dev-codex 的待拍板）-> 强排队，无 steerFallbackBotIds
    const explicitAskReply = await env.service.sendGroupMessage(env.group.id, {
      content: "@dev 选择 A",
      replyToAskSeq: devAskSeq1,
    });
    assert.deepEqual(explicitAskReply.steeredBotIds, []);
    assert.deepEqual(explicitAskReply.userMessage.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.equal(explicitAskReply.userMessage.meta?.steerFallbackBotIds, undefined);
    assert.equal(env.sessions.steerCalls.length, 0);

    // 2c. 隐式拍板核销（路由器返回 matchedAskSeq 指向忙碌 dev-codex 的待拍板）-> 强排队，无 steerFallbackBotIds
    pendingAskSeq = devAskSeq2;
    routerMode = "matched_ask";
    const implicitAskReply = await env.service.sendGroupMessage(env.group.id, {
      content: "选 X 吧",
    });
    assert.deepEqual(implicitAskReply.steeredBotIds, []);
    assert.deepEqual(implicitAskReply.userMessage.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.equal(implicitAskReply.userMessage.meta?.steerFallbackBotIds, undefined);
    assert.equal(env.sessions.steerCalls.length, 0);

    // 2d. 成员间交棒（L4969）在 enforced 模式下遇到忙碌 dev-codex 仍强制排队，不触发 steer
    routerMode = "normal";
    await env.service.sendGroupMessage(env.group.id, { content: "@ui 交棒主程" });
    await waitUntil(() => env.sessions.startCalls.length === 2);
    const uiSessId = env.sessions.startCalls[1]!.sessionId;
    env.sessions.finishTurn(
      uiSessId,
      '交棒处理：\n```botgroup-action\n{"action":"delegate","handoffs":[{"to":"dev","task":"请接手检查"}]}\n```',
    );
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(env.sessions.steerCalls.length, 0, "enforced 成员间交棒不应热注入活跃波次");

    // 2e. 无 taskScope 的活跃绑定 -> 策略性排队，不记 steerFallbackBotIds
    const bindings = (env.service as unknown as {
      activeBindingsBySessionId: Map<string, { taskScope?: unknown }>;
    }).activeBindingsBySessionId;
    const savedScope = bindings.get(activeSessId)?.taskScope;
    assert.ok(savedScope, "enforced 回合活跃绑定必须带有 taskScope");
    delete bindings.get(activeSessId)!.taskScope;
    const noScope = await env.service.sendGroupMessage(env.group.id, { content: "@dev 无绑定补充" });
    assert.deepEqual(noScope.steeredBotIds, []);
    assert.deepEqual(noScope.userMessage.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.equal(noScope.userMessage.meta?.steerFallbackBotIds, undefined);
    assert.equal(env.sessions.steerCalls.length, 0);
    bindings.get(activeSessId)!.taskScope = savedScope;

    // 3a. 竞态降级：trySteerActiveBot 抛错返回 fallback -> 同时记 busyDeferredBotIds 与 steerFallbackBotIds
    env.sessions.failNextSteer = true;
    const raceFallback = await env.service.sendGroupMessage(env.group.id, { content: "@dev 竞态追加" });
    assert.deepEqual(raceFallback.steeredBotIds, []);
    assert.deepEqual(raceFallback.userMessage.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.deepEqual(raceFallback.userMessage.meta?.steerFallbackBotIds, ["dev-codex"]);
    assert.equal(env.sessions.steerCalls.length, 1);

    // 3b. 竞态降级：校验瞬间原 intent 已非 dispatched -> 同时记 busyDeferredBotIds 与 steerFallbackBotIds
    const task1Id = `${env.group.id}:${t1Msg.userMessage.seq}` as const;
    await env.service.ledger(env.group.id).update(task1Id, undefined, (task) => {
      const intent = task.intents.find((i) => i.intentId === (savedScope as { intentId: string }).intentId);
      if (intent) intent.status = "completed";
    });
    const staleIntent = await env.service.sendGroupMessage(env.group.id, { content: "@dev 结算瞬间追加" });
    assert.deepEqual(staleIntent.steeredBotIds, []);
    assert.deepEqual(staleIntent.userMessage.meta?.busyDeferredBotIds, ["dev-codex"]);
    assert.deepEqual(staleIntent.userMessage.meta?.steerFallbackBotIds, ["dev-codex"]);
    assert.equal(env.sessions.steerCalls.length, 1);

    // 清理：中止本测试刻意堆积的多条排队 mock 回合，避免退出挂起
    await env.service.interruptGroup(env.group.id, { reason: "forced_interrupt" });
    await env.service.waitForIdle().catch(() => undefined);
  } finally {
    await env.cleanup();
  }
});
