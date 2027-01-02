import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { detectStandaloneUpstreamErrorText, extractUpstreamErrorEnvelope } from "../session/session-upstream-error.js";
import type { RemoteSession } from "../session.js";
import type { SessionTimelineEntry } from "../session-history.js";
import type { TaskBotSessionManager } from "../taskbot-service.js";
import { TaskBotStore } from "../taskbot-store.js";
import { agyRotationDetail } from "../agy-session-usage.js";
import { BotGroupService } from "./botgroup-service.js";
import { BotGroupStore } from "./botgroup-store.js";
import {
  BOTGROUP_MEMBER_SESSION_MAX_TURNS,
  BOTGROUP_SESSION_REBUILD_REASONS,
} from "./botgroup-types.js";
import {
  detectSessionTurnLimitExceeded,
  evaluateSessionTurnLimitRecovery,
  extractRawFailureDetail,
  formatBotGroupUserFacingFailure,
  resolveMemberSessionMaxTurns,
} from "./botgroup-session-turn-limit.js";

function makeErrorEvent(eventType: string, payload: Record<string, unknown>, chunk?: string): SessionTimelineEntry {
  return {
    message: {
      type: "session-output",
      sessionId: "s-err",
      timestamp: new Date().toISOString(),
      payload: {
        sessionId: "s-err",
        stream: eventType === "stderr" ? "stderr" : "event",
        eventType,
        ...(chunk !== undefined ? { chunk } : {}),
        jsonPayload: payload,
      },
    },
  } as SessionTimelineEntry;
}

function makeCommandEvent(command: string): SessionTimelineEntry {
  return {
    message: {
      type: "session-output",
      sessionId: "s-cmd",
      timestamp: new Date().toISOString(),
      payload: {
        sessionId: "s-cmd",
        stream: "event",
        eventType: "item/completed",
        jsonPayload: {
          item: {
            id: "cmd-1",
            type: "commandExecution",
            command,
          },
        },
      },
    },
  } as SessionTimelineEntry;
}

function makeAgentMessageEvent(sessionId: string, text: string): SessionTimelineEntry {
  return {
    message: {
      type: "session-output",
      sessionId,
      timestamp: new Date().toISOString(),
      payload: {
        sessionId,
        stream: "event",
        eventType: "item/completed",
        jsonPayload: {
          item: {
            id: `ans-${sessionId}`,
            type: "agentMessage",
            phase: "final_answer",
            text,
          },
        },
      },
    },
  } as SessionTimelineEntry;
}

async function createHarness(options: {
  resolveAntigravityHomeDir?: (accountId?: string) => string | undefined;
  provider?: "codex" | "claude-code" | "antigravity";
  onContinue: (sessionId: string) => Promise<RemoteSession | undefined>;
  onStart: (input: { prompt: string; seq: number }) => Promise<{
    session: RemoteSession;
    events: SessionTimelineEntry[];
  }>;
}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-turn-limit-"));
  const workspaceDir = path.join(dir, "workspace");
  await fs.mkdir(workspaceDir, { recursive: true });
  const store = new BotGroupStore(path.join(dir, "groups"));
  const taskBotStore = new TaskBotStore(path.join(dir, "bots"));
  await store.ensureRoot();
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({
    id: "backend-1",
    name: "资深后端",
    provider: options.provider ?? "codex",
    model: "gpt-5",
    workspacePath: workspaceDir,
    permissionMode: "auto",
  });
  const group = await store.createGroup({
    name: "TurnLimit 测试群",
    workspacePath: workspaceDir,
    members: [{ botId: "backend-1", handle: "backend", isLead: true }],
    orchestration: { autonomousEnabled: false },
  });

  const nativeSessions = new Map<string, RemoteSession>();
  const eventsBySession = new Map<string, SessionTimelineEntry[]>();
  const startPrompts: string[] = [];
  const instructions: string[] = [];
  let startSeq = 0;

  const sessionsManager: TaskBotSessionManager = {
    async startSession(input) {
      startSeq += 1;
      startPrompts.push(input.prompt);
      instructions.push(input.hiddenInstructions ?? "");
      const { session, events } = await options.onStart({ prompt: input.prompt, seq: startSeq });
      nativeSessions.set(session.id, session);
      eventsBySession.set(session.id, events);
      return session;
    },
    async continueSession(input) {
      return options.onContinue(input.sessionId);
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
    resolveAntigravityHomeDir: options.resolveAntigravityHomeDir,
  });

  return {
    dir,
    store,
    group,
    service,
    nativeSessions,
    eventsBySession,
    startPrompts,
    instructions,
    async cleanup() {
      service.dispose();
      await new Promise((resolve) => setTimeout(resolve, 60));
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

function makeRemoteSession(id: string, status: RemoteSession["status"], extra: Partial<RemoteSession> = {}): RemoteSession {
  const now = new Date().toISOString();
  return {
    id,
    title: id,
    workspacePath: "/tmp",
    provider: "codex",
    status,
    canResume: true,
    providerSessionId: `ps-${id}`,
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

test("resolveMemberSessionMaxTurns 支持差异化默认阈值与环境变量覆盖", () => {
  assert.ok(BOTGROUP_SESSION_REBUILD_REASONS.includes("turn_limit_exceeded"));
  assert.equal(resolveMemberSessionMaxTurns({ provider: "antigravity", env: {} }), 16);
  assert.equal(resolveMemberSessionMaxTurns({ provider: "claude-code", env: {} }), 60);
  assert.equal(resolveMemberSessionMaxTurns({ provider: "codex", env: {} }), 120);
  assert.equal(resolveMemberSessionMaxTurns({ provider: "deepseek-harness", env: {} }), 40);
  assert.equal(resolveMemberSessionMaxTurns({ model: "gemini-2.5-pro", env: {} }), 40);
  assert.equal(resolveMemberSessionMaxTurns({ env: {} }), 80);
  assert.ok(resolveMemberSessionMaxTurns({ provider: "codex", env: {} }) <= BOTGROUP_MEMBER_SESSION_MAX_TURNS);

  assert.equal(
    resolveMemberSessionMaxTurns({ provider: "codex", env: { RCODEX_BOTGROUP_MEMBER_SESSION_MAX_TURNS: "25" } }),
    25,
  );
  assert.equal(
    resolveMemberSessionMaxTurns({ provider: "codex", env: { RCODEX_BOTGROUP_MEMBER_SESSION_MAX_TURNS: "99999" } }),
    1_000,
  );
  assert.equal(
    resolveMemberSessionMaxTurns({ provider: "codex", env: { RCODEX_BOTGROUP_MEMBER_SESSION_MAX_TURNS: "invalid" } }),
    120,
  );
});

test("detectStandaloneUpstreamErrorText 与 detectSessionTurnLimitExceeded 精准识别且不误伤正常技术回复", () => {
  const nestedJson = JSON.stringify({
    error: {
      code: 400,
      status: "INVALID_ARGUMENT",
      message: JSON.stringify({
        error: {
          code: "session_turn_limit_exceeded",
          message: "This session has exceeded 100 model turns. Please compact or start a new session.",
        },
      }),
    },
  });

  const standalone = detectStandaloneUpstreamErrorText(nestedJson);
  assert.equal(standalone.matched, true);
  assert.equal(standalone.code, "session_turn_limit_exceeded");
  assert.equal(detectSessionTurnLimitExceeded({ standaloneError: standalone }), true);
  assert.equal(detectSessionTurnLimitExceeded({ errorText: `API Error: 400 ${nestedJson}` }), true);
  assert.equal(detectSessionTurnLimitExceeded({ partialText: nestedJson }), true);
  assert.equal(detectSessionTurnLimitExceeded({ errorText: "Error: session_turn_limit_exceeded" }), true);

  assert.equal(
    detectSessionTurnLimitExceeded({
      turnEvents: [makeErrorEvent("error", { error: { code: "session_turn_limit_exceeded", message: "100 turns" } })],
    }),
    true,
  );
  assert.equal(
    detectSessionTurnLimitExceeded({
      turnEvents: [makeErrorEvent("turn/completed", { turn: { error: { message: "会话轮次已达上限，请开启新会话" } } })],
    }),
    true,
  );
  assert.equal(
    detectSessionTurnLimitExceeded({
      turnEvents: [makeErrorEvent("stderr", {}, "upstream error: session_turn_limit_exceeded")],
    }),
    true,
  );

  // 正常技术讨论与代码围栏绝不误伤
  const normalReply = "截图里的关键错误码是 session_turn_limit_exceeded，表示底层模型已回复 100 轮，建议新增自动恢复机制。";
  assert.equal(detectStandaloneUpstreamErrorText(normalReply).matched, false);
  assert.equal(detectSessionTurnLimitExceeded({ partialText: normalReply, errorText: normalReply }), false);

  const codeFenceReply = '```json\n{"error":{"code":"session_turn_limit_exceeded"}}\n```';
  assert.equal(detectStandaloneUpstreamErrorText(codeFenceReply).matched, false);
  assert.equal(detectSessionTurnLimitExceeded({ partialText: codeFenceReply, errorText: codeFenceReply }), false);

  const multiLineReply = [
    "根因分析：",
    "1. 上游返回 session_turn_limit_exceeded",
    "2. 建议执行期单次自动重建",
    "3. 兼容老版本配置",
    "4. 补充单测覆盖",
  ].join("\n");
  assert.equal(detectSessionTurnLimitExceeded({ partialText: multiLineReply, errorText: multiLineReply }), false);
});

test("evaluateSessionTurnLimitRecovery：可恢复重试、防死循环与不可逆副作用中止", () => {
  const retryDecision = evaluateSessionTurnLimitRecovery({
    botName: "资深后端",
    turnEvents: [makeCommandEvent("ls -la")],
    partialText: "已完成初查",
    alreadyRecovered: false,
  });
  assert.equal(retryDecision.action, "retry");
  assert.equal(retryDecision.reason, "turn_limit_exceeded");
  assert.match(retryDecision.checkpoint, /已自动开启新会话接续/);
  assert.match(retryDecision.checkpoint, /严禁重复已完成的文件修改、git commit 或派单/);
  assert.equal(retryDecision.liveStepSummary, "资深后端 的会话已达到使用上限，正在自动接续任务");

  const alreadyRecoveredDecision = evaluateSessionTurnLimitRecovery({
    botName: "资深后端",
    turnEvents: [],
    alreadyRecovered: true,
  });
  assert.equal(alreadyRecoveredDecision.action, "abort");
  assert.equal(alreadyRecoveredDecision.reason, "already_recovered");

  const irreversibleDecision = evaluateSessionTurnLimitRecovery({
    botName: "资深后端",
    turnEvents: [makeCommandEvent("git push origin main")],
    alreadyRecovered: false,
  });
  assert.equal(irreversibleDecision.action, "abort");
  assert.equal(irreversibleDecision.reason, "irreversible_external");
  assert.ok(irreversibleDecision.irreversibleReasons?.includes("git push"));
});

test("formatBotGroupUserFacingFailure 与 extractRawFailureDetail：脱敏并避免原始 JSON 裸露公屏", () => {
  const fakeKey = `${"sk"}-supersecret1234567890`;
  const nestedJson = JSON.stringify({
    error: {
      code: 400,
      message: JSON.stringify({
        error: {
          code: "session_turn_limit_exceeded",
          message: `api_key=${fakeKey} limit 100 turns`,
        },
      }),
    },
  });
  const friendly = formatBotGroupUserFacingFailure(nestedJson, "资深后端");
  assert.match(friendly, /资深后端 的会话已达到使用上限/);
  assert.doesNotMatch(friendly, /[{}]/);
  assert.doesNotMatch(friendly, /sk-supersecret/);

  // 已格式化文案不重复包装
  assert.equal(formatBotGroupUserFacingFailure(friendly, "资深后端"), friendly);

  const rawDetail = extractRawFailureDetail(nestedJson);
  assert.ok(rawDetail);
  assert.doesNotMatch(rawDetail, new RegExp(fakeKey));

  const badArg = JSON.stringify({ error: { code: 400, status: "INVALID_ARGUMENT", message: "bad tool schema" } });
  const badArgFriendly = formatBotGroupUserFacingFailure(badArg, "资深后端");
  assert.match(badArgFriendly, /模型请求参数异常/);
  assert.doesNotMatch(badArgFriendly, /[{}]/);

  const unavailable = JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "upstream down" } });
  assert.equal(formatBotGroupUserFacingFailure(unavailable), "模型服务暂时不可用或超时，请稍后重试。");
});

test("BotGroupService：continueSession 抛 session_turn_limit_exceeded 后单次自动重建接续成功并记录 turn_limit_exceeded", async () => {
  let throwTurnLimitOnContinue = false;
  const harness = await createHarness({
    onContinue: async (sessionId) => {
      if (throwTurnLimitOnContinue) {
        throw new Error('API Error: 400 {"error":{"code":"session_turn_limit_exceeded","message":"100 turns"}}');
      }
      return harness.nativeSessions.get(sessionId);
    },
    onStart: async ({ seq }) => {
      const id = `sess-${seq}`;
      const text = seq === 1 ? "首轮完成" : "已在新会话接续完成任务";
      return {
        session: makeRemoteSession(id, "completed"),
        events: [makeAgentMessageEvent(id, text)],
      };
    },
  });

  try {
    await harness.service.sendGroupMessage(harness.group.id, { content: "@backend 开始", mentions: ["backend"] });
    await harness.service.waitForIdle();
    assert.equal(harness.startPrompts.length, 1);

    throwTurnLimitOnContinue = true;
    await harness.service.sendGroupMessage(harness.group.id, { content: "@backend 继续", mentions: ["backend"] });
    await harness.service.waitForIdle();

    assert.equal(harness.startPrompts.length, 2);
    assert.match(harness.startPrompts[1]!, /已自动开启新会话接续/);
    const bindings = await harness.store.getMemberSessions(harness.group.id);
    assert.equal(bindings["backend-1"]?.sessionId, "sess-2");
    assert.equal(bindings["backend-1"]?.rebuildReason, "turn_limit_exceeded");

    const { messages } = await harness.store.queryMessages(harness.group.id, { limit: 20 });
    const botReply = messages.filter((m) => m.senderType === "bot").at(-1);
    assert.ok(botReply);
    assert.match(botReply.content, /已在新会话接续完成任务/);
    assert.equal(botReply.meta?.turnLimitRecovered, true);
  } finally {
    await harness.cleanup();
  }
});

test("BotGroupService：执行期返回 session_turn_limit_exceeded 时最多重试 1 次，再次失败则解绑旧会话且不裸露 JSON", async () => {
  const nestedTurnLimit = JSON.stringify({
    error: {
      code: "session_turn_limit_exceeded",
      message: "Maximum number of turns reached (100).",
    },
  });
  let continueCount = 0;
  const harness = await createHarness({
    onContinue: async (sessionId) => {
      continueCount += 1;
      const sess = makeRemoteSession(sessionId, "completed");
      const prev = harness.eventsBySession.get(sessionId) ?? [];
      harness.eventsBySession.set(sessionId, [
        ...prev,
        {
          message: {
            type: "session-user-input",
            sessionId,
            timestamp: new Date().toISOString(),
            payload: { sessionId, prompt: "第二轮" },
          },
        } as SessionTimelineEntry,
        makeAgentMessageEvent(sessionId, nestedTurnLimit),
      ]);
      harness.nativeSessions.set(sessionId, sess);
      return sess;
    },
    onStart: async ({ seq }) => {
      const id = `sess-${seq}`;
      if (seq === 1) {
        return {
          session: makeRemoteSession(id, "completed"),
          events: [makeAgentMessageEvent(id, "首轮正常结束")],
        };
      }
      // 重建后的新会话也触发 session_turn_limit_exceeded -> 必须中止且不得继续死循环
      return {
        session: makeRemoteSession(id, "failed", { resumeFailureReason: nestedTurnLimit }),
        events: [makeErrorEvent("error", { error: { code: "session_turn_limit_exceeded", message: "limit again" } })],
      };
    },
  });

  try {
    await harness.service.sendGroupMessage(harness.group.id, { content: "@backend 第一轮", mentions: ["backend"] });
    await harness.service.waitForIdle();
    assert.equal(harness.startPrompts.length, 1);

    await harness.service.sendGroupMessage(harness.group.id, { content: "@backend 第二轮", mentions: ["backend"] });
    await harness.service.waitForIdle();

    // 仅允许 1 次自动重建（seq=2），绝不继续重试出 seq=3
    assert.equal(continueCount, 1);
    assert.equal(harness.startPrompts.length, 2);
    // 旧会话已解绑
    const bindings = await harness.store.getMemberSessions(harness.group.id);
    assert.equal(bindings["backend-1"], undefined);

    const { messages } = await harness.store.queryMessages(harness.group.id, { limit: 20 });
    const failEvent = messages.filter((m) => m.kind === "stage_event").at(-1);
    assert.ok(failEvent);
    assert.match(failEvent.content, /的会话已达到使用上限，自动接续后仍未完成，已解绑旧会话/);
    assert.doesNotMatch(failEvent.content, /[{}]/);
    assert.equal(failEvent.meta?.failureReason, "turn_limit_exceeded");
    assert.ok(typeof failEvent.meta?.rawFailureDetail === "string" && failEvent.meta.rawFailureDetail.includes("session_turn_limit_exceeded"));
  } finally {
    await harness.cleanup();
  }
});

test("BotGroupService：命中不可逆外部副作用时拒绝自动重跑并解绑旧会话", async () => {
  let continueCount = 0;
  const harness = await createHarness({
    onContinue: async (sessionId) => {
      continueCount += 1;
      const sess = makeRemoteSession(sessionId, "failed", {
        resumeFailureReason: '{"error":{"code":"session_turn_limit_exceeded","message":"100 turns"}}',
      });
      const prev = harness.eventsBySession.get(sessionId) ?? [];
      harness.eventsBySession.set(sessionId, [
        ...prev,
        {
          message: {
            type: "session-user-input",
            sessionId,
            timestamp: new Date().toISOString(),
            payload: { sessionId, prompt: "继续推送" },
          },
        } as SessionTimelineEntry,
        makeCommandEvent("git push origin main"),
        makeErrorEvent("error", { error: { code: "session_turn_limit_exceeded", message: "100 turns" } }),
      ]);
      harness.nativeSessions.set(sessionId, sess);
      return sess;
    },
    onStart: async ({ seq }) => {
      const id = `sess-${seq}`;
      return {
        session: makeRemoteSession(id, "completed"),
        events: [makeAgentMessageEvent(id, "首轮正常结束")],
      };
    },
  });

  try {
    await harness.service.sendGroupMessage(harness.group.id, { content: "@backend 第一轮", mentions: ["backend"] });
    await harness.service.waitForIdle();
    assert.equal(harness.startPrompts.length, 1);

    await harness.service.sendGroupMessage(harness.group.id, { content: "@backend 推送", mentions: ["backend"] });
    await harness.service.waitForIdle();

    // 不可逆副作用不得触发重建 startSession
    assert.equal(continueCount, 1);
    assert.equal(harness.startPrompts.length, 1);
    const bindings = await harness.store.getMemberSessions(harness.group.id);
    assert.equal(bindings["backend-1"], undefined);

    const { messages } = await harness.store.queryMessages(harness.group.id, { limit: 20 });
    const failEvent = messages.filter((m) => m.kind === "stage_event").at(-1);
    assert.ok(failEvent);
    assert.match(failEvent.content, /git push/);
    assert.match(failEvent.content, /已安全暂停并解绑旧会话/);
    assert.equal(failEvent.meta?.turnLimitAbort, "irreversible_external");
  } finally {
    await harness.cleanup();
  }
});

test("防 ReDoS：50k 空白前缀输入在 detectStandaloneUpstreamErrorText 与 extractUpstreamErrorEnvelope 下均线性 <20ms", () => {
  const samples = [
    `error:${" ".repeat(50_000)}x`,
    `error:${" ".repeat(50_000)}{"error":{"code":"session_turn_limit_exceeded"}}`,
    `error:${" ".repeat(7_000)}{"error":{"code":"session_turn_limit_exceeded"}}`,
  ];
  const startedAt = performance.now();
  for (const sample of samples) {
    assert.equal(detectStandaloneUpstreamErrorText(sample).matched, false);
    assert.equal(extractUpstreamErrorEnvelope(sample), undefined);
  }
  const elapsedMs = performance.now() - startedAt;
  assert.ok(elapsedMs < 20, `50k 空白前缀匹配耗时过长：${elapsedMs.toFixed(2)}ms`);

  // 常规前缀 JSON 仍须精准识别
  const validPrefixed = 'API Error: 400 {"error":{"code":"session_turn_limit_exceeded","message":"100 turns"}}';
  assert.equal(detectStandaloneUpstreamErrorText(validPrefixed).code, "session_turn_limit_exceeded");
});

test("AGY 四图后下一轮重建，携带现场胶囊并清空计数", async () => {
  const harness = await createHarness({
    provider: "antigravity",
    onContinue: async () => { throw new Error("不应续用重图会话"); },
    onStart: async ({ seq }) => {
      const id = "agy-" + seq;
      const text = seq === 1 ? "已交付四图 " + [1,2,3,4].map(n => ".rcodex/generated-images/" + n + ".png").join(" ") : "复核完成";
      return { session: makeRemoteSession(id, "completed", { provider: "antigravity" }),
        events: [makeAgentMessageEvent(id, text)] };
    },
  });
  try {
    const send = async (content: string) => {
      await harness.service.sendGroupMessage(harness.group.id, { content, mentions: ["backend"] });
      await harness.service.waitForIdle();
      return (await harness.store.getMemberSessions(harness.group.id))["backend-1"];
    };
    assert.deepEqual((await send("@backend 生图"))?.agyImageUsage, { images: 4, turns: 1 });
    const next = await send("@backend 复核");
    assert.equal(next?.sessionId, "agy-2");
    assert.equal(next?.rebuildReason, "max_turns");
    assert.equal(next?.agyImageUsage, undefined);
    assert.match(harness.startPrompts[1], /已交付四图/);
  } finally { await harness.cleanup(); }
});

test("AGY 轮换矩阵保护同任务，硬顶、重图和第 18 轮仍在下一触发切换", () => {
  const base = { turnCount: 15, lastTaskRootSeq: 8, lastContextUsedTokens: 179999, cumulativePlannerSteps: 44 };
  const rotate = (patch: Partial<typeof base>, seq = 9, env = {}) =>
    agyRotationDetail({ ...base, ...patch }, seq, 16, env);
  assert.equal(rotate({}), undefined);
  assert.match(rotate({ lastContextUsedTokens: 180000 })!, /180000/);
  assert.match(rotate({ cumulativePlannerSteps: 45 })!, /45 步/);
  assert.match(rotate({ turnCount: 16 })!, /16 轮/);
  assert.equal(rotate({ turnCount: 17, cumulativePlannerSteps: 90, lastContextUsedTokens: 299999 }, 8), undefined);
  assert.match(rotate({ turnCount: 18 }, 8)!, /18 轮/);
  assert.match(rotate({ lastContextUsedTokens: 300000 }, 8)!, /300000/);
  assert.match(agyRotationDetail({ ...base, agyImageUsage: { images: 4, turns: 1 } }, 8, 16, {})!, /图片/);
  assert.match(agyRotationDetail({ turnCount: 1, cumulativePlannerSteps: 45 }, undefined, 16, {})!, /45 步/);
  assert.match(rotate({}, 8, { RCODEX_AGY_HARD_CONTEXT_TOKENS: "170000" })!, /170000/);
  assert.match(rotate({}, 9, { RCODEX_AGY_MAX_CONTEXT_TOKENS: "150000" })!, /150000/);
  assert.match(rotate({}, 9, { RCODEX_AGY_MAX_PLANNER_STEPS: "30" })!, /30/);
});

test("AGY 绑定优先使用 ACP 水位，按真实推理步累加，跨任务轮换携带胶囊并重置", async () => {
  let home: string;
  const harness = await createHarness({
    provider: "antigravity",
    resolveAntigravityHomeDir: account => account === "test" ? home : undefined,
    onStart: async ({ seq }) => {
      const id = "agy-meter-" + seq;
      const session = makeRemoteSession(id, "completed", { provider: "antigravity", antigravityAccountId: "test" });
      const events = [makeAgentMessageEvent(id, "完成第一阶段")];
      if (seq === 1) {
        const dir = path.join(home, "brain", session.providerSessionId!, ".system_generated", "logs");
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, "transcript.jsonl"), [1, 2].map(step_index => JSON.stringify({
          step_index, type: "PLANNER_RESPONSE", created_at: new Date().toISOString(),
          model: "gemini-4-neon-high", input_tokens: 200000, cache_read_tokens: 50000,
        }) + "\n").join(""));
        events.unshift(
          makeErrorEvent("thread/contextUsage/updated", { contextUsage: { usedTokens: 160000 } }),
          makeErrorEvent("item/completed", { item: { type: "contextCompaction", id: "compact", status: "completed" } }),
        );
      }
      return { session, events };
    },
    onContinue: async id => {
      const events = harness.eventsBySession.get(id)!;
      events.push(makeCommandEvent("ls"), makeCommandEvent("ls"),
        makeErrorEvent("thread/contextUsage/updated", { contextUsage: { usedTokens: 300000 } }),
        makeAgentMessageEvent(id, "完成第二阶段"));
      return harness.nativeSessions.get(id)!;
    },
  });
  try {
    home = await fs.realpath(harness.dir);
    const send = async (content: string) => {
      await harness.service.sendGroupMessage(harness.group.id, { content, mentions: ["backend"] });
      await harness.service.waitForIdle();
      return (await harness.store.getMemberSessions(harness.group.id))["backend-1"]!;
    };
    const first = await send("@backend 执行第一阶段");
    assert.ok(first.lastTaskRootSeq);
    assert.match(harness.instructions[0]!, /1x WebP.*MediaResolution: "low"/);
    assert.equal(first.agyContextCompacted, true);
    assert.equal(first.agyMemoryEpoch, 1);
    assert.equal(first.lastContextUsedTokens, 160000);
    assert.equal(first.cumulativePlannerSteps, 2);
    const second = await send("@backend 执行第二阶段");
    assert.equal(second.sessionId, first.sessionId);
    assert.equal(second.cumulativePlannerSteps, 4);
    assert.equal(second.lastContextUsedTokens, 300000);
    assert.equal(second.agyContextCompacted, undefined);
    assert.equal(second.agyMemoryEpoch, 1);
    const third = await send("@backend 执行第三阶段");
    assert.equal(third.sessionId, "agy-meter-2");
    assert.equal(third.turnCount, 1);
    assert.equal(third.cumulativePlannerSteps, 1);
    assert.equal(third.lastContextUsedTokens, undefined);
    assert.equal(third.agyMemoryEpoch, undefined);
    assert.equal(third.rebuildReason, "max_turns");
    assert.match(third.rebuildDetail!, /300000/);
    assert.match(harness.startPrompts[1], /完成第二阶段/);
  } finally { await harness.cleanup(); }
});
