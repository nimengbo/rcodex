import { waitForTestState } from "./test-support/wait.test.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { ACTIVE_INPUT_MAX_TEXT_BYTES } from "./botgroup/botgroup-active-inputs.js";
import { BotGroupActiveInputBridge } from "./botgroup/botgroup-active-input-bridge.js";
import { recordSession } from "./botgroup/botgroup-handoff-receipt.js";
import { routeGroupMessage } from "./botgroup/botgroup-router.js";
import { BotGroupTaskLedger } from "./botgroup/botgroup-task-ledger.js";
import type {
  BotGroupLiveMemberActivity,
  BotGroupStreamEvent,
} from "./botgroup/botgroup-types.js";
import { handleBotGroupActiveInputRoute } from "./routes/botgroup-active-input-routes.js";
import { handlePlatformRoutes } from "./routes/platform-routes.js";

function makeReq(method: string, rawPath: string, body?: unknown): http.IncomingMessage {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const req = Readable.from(payload ? [Buffer.from(payload, "utf8")] : []) as unknown as http.IncomingMessage;
  req.method = method;
  req.url = rawPath;
  req.headers = {
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(payload, "utf8")),
  };
  return req;
}

function makeRes() {
  let statusCode = 0;
  let headers: Record<string, string | number | readonly string[]> = {};
  const chunks: Buffer[] = [];
  const res = {
    writableEnded: false,
    destroyed: false,
    setHeader(name: string, value: string | number | readonly string[]) {
      headers[name.toLowerCase()] = value;
    },
    writeHead(code: number, h?: Record<string, string | number | readonly string[]>) {
      statusCode = code;
      if (h) {
        for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
      }
      return res;
    },
    end(chunk?: string | Buffer) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      res.writableEnded = true;
      return res;
    },
  } as unknown as http.ServerResponse;
  return {
    res,
    read() {
      const text = Buffer.concat(chunks).toString("utf8");
      return {
        statusCode,
        headers,
        text,
        json: text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
      };
    },
  };
}

async function seedRunningLedger(groupDir: string, groupId: string, opts?: {
  taskId?: string;
  intentId?: string;
  botId?: string;
  sessionId?: string;
  turnId?: string;
  pendingAsk?: boolean;
}) {
  const taskId = (opts?.taskId ?? `${groupId}:1`) as `${string}:${number}`;
  const intentId = opts?.intentId ?? "intent-1";
  const botId = opts?.botId ?? "bot-agy";
  const sessionId = opts?.sessionId ?? "sess-1";
  const turnId = opts?.turnId ?? "turn-1";
  const waveKey = `${taskId}:w:1`;
  const ledger = new BotGroupTaskLedger(groupDir, groupId);
  await ledger.write((f) => {
    f.tasks[taskId] = {
      identity: {
        taskId,
        groupId,
        rootSeq: 1,
        origin: "human",
      },
      mode: "enforced",
      title: "测试任务",
      status: "running",
      revision: 1,
      nextWaveOrdinal: 2,
      resultMessageSeqs: opts?.pendingAsk ? [2] : [],
      pendingAskSeqs: opts?.pendingAsk ? [2] : [],
      waves: {
        [waveKey]: {
          waveKey,
          participantBotIds: [botId],
          revision: 1,
          synthesisState: "waiting",
          branchResults: {},
        },
      },
      intents: [
        {
          intentId,
          waveKey,
          sourceTurnId: "src-turn-1",
          targetBotId: botId,
          status: "dispatched",
          sourceSeq: 1,
          createdAt: "2027-01-01T00:00:00.000Z",
          accepted: {
            sessionId,
            turnId,
            acceptedAt: "2027-01-01T00:00:01.000Z",
          },
        } as any,
      ],
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
    } as any;
  }, true);
  return { ledger, taskId, intentId, botId, sessionId, turnId };
}

test("bridge: 能力声明默认关闭、DevEco 物理隔离，命中白名单才开启", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bridge-cap-"));
  const groupId = "grp-cap";
  const groupDir = path.join(root, groupId);
  await fs.mkdir(groupDir, { recursive: true });
  try {
    const bridgeOff = new BotGroupActiveInputBridge({
      groupStore: { groupDir: () => groupDir, getGroup: async () => undefined } as any,
      taskBotStore: { getBot: async () => undefined } as any,
      getLedger: () => new BotGroupTaskLedger(groupDir, groupId),
      getLiveActivities: () => [],
      broadcast: () => {},
      env: {},
    });
    assert.equal(bridgeOff.isMemberNativeAppendEnabled(groupId, "bot-agy", "antigravity"), false);

    const bridgeOn = new BotGroupActiveInputBridge({
      groupStore: { groupDir: () => groupDir, getGroup: async () => undefined } as any,
      taskBotStore: { getBot: async () => undefined } as any,
      getLedger: () => new BotGroupTaskLedger(groupDir, groupId),
      getLiveActivities: () => [],
      broadcast: () => {},
      env: {
        RCODEX_AGY_NATIVE_APPEND_ENABLED: "true",
        RCODEX_AGY_NATIVE_APPEND_ALLOWLIST: `${groupId}:bot-agy,${groupId}:bot-deveco`,
      },
    });
    assert.equal(bridgeOn.isMemberNativeAppendEnabled(groupId, "bot-agy", "antigravity"), true);
    assert.equal(bridgeOn.isMemberNativeAppendEnabled(groupId, "bot-other", "antigravity"), false);
    assert.equal(bridgeOn.isMemberNativeAppendEnabled(groupId, "bot-deveco", "deveco-code"), false);

    const bridgeGlobal = new BotGroupActiveInputBridge({
      groupStore: { groupDir: () => groupDir, getGroup: async () => undefined } as any,
      taskBotStore: { getBot: async () => undefined } as any,
      getLedger: () => new BotGroupTaskLedger(groupDir, groupId),
      getLiveActivities: () => [],
      broadcast: () => {},
      env: {
        RCODEX_AGY_NATIVE_APPEND_ENABLED: "true",
        RCODEX_AGY_NATIVE_APPEND_ALLOWLIST: "*",
      },
    });
    assert.equal(bridgeGlobal.isMemberNativeAppendEnabled("any-group", "any-agy", "antigravity"), true);
    assert.equal(bridgeGlobal.isMemberNativeAppendEnabled("any-group", "any-deveco", "deveco-code"), false);
    assert.equal(bridgeGlobal.isMemberNativeAppendEnabled("any-group", "any-codex", "codex"), false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("bridge: 路由前置门禁、异步派发、WS 零正文广播与停止优先撤销闭环", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bridge-flow-"));
  const groupId = "grp-flow";
  const groupDir = path.join(root, groupId);
  await fs.mkdir(groupDir, { recursive: true });
  try {
    const { taskId, intentId, botId, sessionId, turnId } = await seedRunningLedger(groupDir, groupId);
    const events: BotGroupStreamEvent[] = [];
    const appendCalls: Array<{ sessionId: string; inputId: string; text: string }> = [];
    let liveActivities: BotGroupLiveMemberActivity[] = [];
    let env: NodeJS.ProcessEnv = {};

    const bridge = new BotGroupActiveInputBridge({
      groupStore: {
        groupDir: () => groupDir,
        getGroup: async (id: string) => (id === groupId ? { id, enabled: true } : undefined),
      } as any,
      taskBotStore: {
        getBot: async (id: string) => ({
          id,
          enabled: true,
          provider: id === "bot-deveco" ? "deveco-code" : "antigravity",
        }),
      } as any,
      getLedger: (id) => new BotGroupTaskLedger(groupDir, id),
      getLiveActivities: () => liveActivities,
      broadcast: (_gid, ev) => events.push(ev),
      antigravityClient: {
        getBoundAccountIdReadOnly: (sid: string) => (sid === sessionId ? "acct-1" : undefined),
        findActiveBoundSlot: (sid: string, acct: string, expectedTurnId: string) =>
          sid === sessionId && acct === "acct-1" && expectedTurnId === turnId
            ? { matched: true }
            : { matched: false, reasonCode: "turn_changed" },
        appendActivePrompt: async (input: any) => {
          appendCalls.push({ sessionId: input.sessionId, inputId: input.inputId, text: input.text });
          input.onAcceptedEvidence?.("early_yield");
          return { outcome: "accepted" };
        },
      } as any,
      env,
    });
    const deps = bridge.createRouteDeps();

    // 默认关：返回 409 append_not_enabled + fallbackSuggested=queue
    const rOff = await deps.precheckTarget({ groupId, taskId, intentId, expectedTurnId: turnId });
    assert.equal(rOff.ok, false);
    if (!rOff.ok) {
      assert.equal(rOff.statusCode, 409);
      assert.equal(rOff.reasonCode, "append_not_enabled");
      assert.equal(rOff.fallbackSuggested, "queue");
    }

    // 开启灰度白名单
    env.RCODEX_AGY_NATIVE_APPEND_ENABLED = "true";
    env.RCODEX_AGY_NATIVE_APPEND_ALLOWLIST = `${groupId}:${botId}`;

    // 等待审批/提问时拦截返回 409 waiting_interaction
    liveActivities = [{ groupId, botId, botName: "agy", status: "waiting_approval", label: "等待审批", updatedAt: "" } as any];
    const rWait = await deps.precheckTarget({ groupId, taskId, intentId, expectedTurnId: turnId });
    assert.equal(rWait.ok, false);
    if (!rWait.ok) assert.equal(rWait.reasonCode, "waiting_interaction");
    liveActivities = [];

    // 正常 POST 202 + 异步派发 + WS task_input_status 零正文事件
    const req = makeReq("POST", `/botgroups/${groupId}/tasks/${taskId}/inputs`, {
      clientInputId: "c-1",
      intentId,
      expectedTurnId: turnId,
      mode: "append_current",
      text: "补充要求",
    });
    const res = makeRes();
    const handled = await handleBotGroupActiveInputRoute({
      req,
      res: res.res,
      method: "POST",
      pathname: `/botgroups/${groupId}/tasks/${taskId}/inputs`,
      searchParams: new URLSearchParams(),
      principalId: "owner",
      readBody: async () => ({
        clientInputId: "c-1",
        intentId,
        expectedTurnId: turnId,
        mode: "append_current",
        text: "补充要求",
      }),
      deps,
    });
    assert.equal(handled, true);
    const out = res.read();
    assert.equal(out.statusCode, 202);
    assert.equal(out.headers["cache-control"], "no-store");

    await waitForTestState(() => events.some(e => (e.payload as { status: string }).status === "accepted"));
    assert.equal(appendCalls.length, 1);
    assert.equal(appendCalls[0]?.text, "补充要求");
    assert.ok(events.length >= 2);
    assert.ok(events.every((e) => e.type === "task_input_status"));
    assert.ok(events.every((e) => !("text" in (e.payload as Record<string, unknown>))));
    const statuses = events.map((e) => (e.payload as { status: string }).status);
    assert.ok(statuses.includes("recorded"));
    assert.ok(statuses.includes("sending"));
    assert.ok(statuses.includes("accepted"));

    // 停止优先：先 revokeForStop，再 dispatchAppend 不得调用底层 appendActivePrompt
    const store = await bridge.getStoreIfGroupExists(groupId);
    assert.ok(store);
    const { record: rPending } = await store.recordInput({
      principalId: "owner",
      taskId,
      body: { clientInputId: "c-2", intentId, expectedTurnId: turnId, mode: "append_current", text: "不应发送" },
    });
    assert.equal(await bridge.revokeForStop(groupId, "bot-other"), 0);
    assert.equal(await bridge.revokeForStop(groupId, botId), 1);
    await bridge.dispatchAppend({ groupId, taskId, record: rPending, text: "不应发送" });
    assert.equal(appendCalls.length, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("bridge: 损坏 active-inputs.json 启动恢复不抛错不覆写，归档清理保留未决项", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bridge-recover-"));
  const groupId = "grp-rec";
  const groupDir = path.join(root, groupId);
  await fs.mkdir(groupDir, { recursive: true });
  const filePath = path.join(groupDir, "active-inputs.json");
  try {
    const rawCorrupt = "{broken-json";
    await fs.writeFile(filePath, rawCorrupt, { encoding: "utf8", mode: 0o600 });
    const bridge = new BotGroupActiveInputBridge({
      groupStore: {
        groupDir: () => groupDir,
        getGroup: async () => ({ id: groupId, enabled: true }),
      } as any,
      taskBotStore: { getBot: async () => undefined } as any,
      getLedger: (id) => new BotGroupTaskLedger(groupDir, id),
      getLiveActivities: () => [],
      broadcast: () => {},
      env: {},
    });
    const rec = await bridge.recoverGroupOnStartup(groupId);
    assert.deepEqual(rec, { revokedCount: 0, uncertainCount: 0 });
    assert.equal(await fs.readFile(filePath, "utf8"), rawCorrupt);

    // 写入一条 revoked + 一条 uncertain，归档清理仅移除终态 revoked
    await fs.unlink(filePath);
    bridge.forgetGroup(groupId);
    const store = await bridge.getStoreIfGroupExists(groupId);
    assert.ok(store);
    const { record: rRevoked } = await store.recordInput({
      principalId: "owner", taskId: `${groupId}:1`,
      body: { clientInputId: "k1", intentId: "i1", expectedTurnId: "t1", mode: "append_current", text: "一" },
    });
    await store.transitionStatus(rRevoked.inputId, "revoked", "stopped_by_user");
    const { record: rUncertain } = await store.recordInput({
      principalId: "owner", taskId: `${groupId}:1`,
      body: { clientInputId: "k2", intentId: "i1", expectedTurnId: "t1", mode: "append_current", text: "二" },
    });
    await store.transitionStatus(rUncertain.inputId, "sending");
    await store.transitionStatus(rUncertain.inputId, "uncertain", "gateway_restart");

    const removed = await bridge.cleanupArchivedTasks(groupId, [`${groupId}:1`]);
    assert.equal(removed, 1);
    const left = await store.listInputs({ taskId: `${groupId}:1`, principalId: "owner" });
    assert.equal(left.items.length, 1);
    assert.equal(left.items[0]?.status, "uncertain");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("platform-routes: /api/botgroups/:groupId/tasks/:taskId/inputs 未认证返回 401 no-store", async () => {
  const req = makeReq("GET", "/api/botgroups/grp-1/tasks/t1/inputs");
  const res = makeRes();
  const handled = await handlePlatformRoutes(
    {
      req,
      res: res.res,
      url: new URL("http://127.0.0.1/api/botgroups/grp-1/tasks/t1/inputs"),
      requestUrl: new URL("http://127.0.0.1/api/botgroups/grp-1/tasks/t1/inputs"),
      pathname: "/api/botgroups/grp-1/tasks/t1/inputs",
      method: "GET",
      authorizedAsUser: false,
    } as any,
    {
      config: {},
      taskBotService: { store: { avatarsDir: "/tmp" } },
      botGroupService: { activeInputs: { createRouteDeps: () => ({}) } },
    } as any,
  );
  assert.equal(handled, true);
  const out = res.read();
  assert.equal(out.statusCode, 401);
  assert.equal(out.headers["cache-control"], "no-store");
});

test("regression: activityKey 与 runtimeTurnId 严格分离，重试切号后刷新 intent.accepted 且拒绝旧 turnId/activityKey", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bridge-turn-id-"));
  const groupId = "grp-turn";
  const groupDir = path.join(root, groupId);
  await fs.mkdir(groupDir, { recursive: true });
  try {
    const activityKey = "chat:bot-agy:activity-uuid-1";
    let activeSessionId = "sess-1";
    let activeRuntimeTurnId = "acp-turn-uuid-1";
    const { ledger, taskId, intentId, botId } = await seedRunningLedger(groupDir, groupId, {
      sessionId: activeSessionId,
      turnId: "placeholder-old",
    });

    // 模拟 onSessionAccepted -> recordSession 写入真实 runtimeTurnId（严禁与 activityKey 相同）
    await ledger.update(taskId, undefined, (t) => recordSession(t, intentId, activeSessionId, activeRuntimeTurnId));
    assert.notEqual(activityKey, activeRuntimeTurnId);

    const dispatched: Array<{ sessionId: string; expectedTurnId: string; text: string }> = [];
    const bridge = new BotGroupActiveInputBridge({
      groupStore: {
        groupDir: () => groupDir,
        getGroup: async (id: string) => (id === groupId ? { id, enabled: true } : undefined),
      } as any,
      taskBotStore: {
        getBot: async (id: string) => ({ id, enabled: true, provider: "antigravity" }),
      } as any,
      getLedger: (id) => new BotGroupTaskLedger(groupDir, id),
      getLiveActivities: () => [],
      broadcast: () => {},
      antigravityClient: {
        getBoundAccountIdReadOnly: (sid: string) => (sid === activeSessionId ? "acct-1" : undefined),
        findActiveBoundSlot: (sid: string, acct: string, expectedTurnId: string) =>
          sid === activeSessionId && acct === "acct-1" && expectedTurnId === activeRuntimeTurnId
            ? { matched: true }
            : { matched: false, reasonCode: "turn_changed" },
        appendActivePrompt: async (input: any) => {
          dispatched.push({ sessionId: input.sessionId, expectedTurnId: input.expectedTurnId, text: input.text });
          return { outcome: "accepted" };
        },
      } as any,
      env: {
        RCODEX_AGY_NATIVE_APPEND_ENABLED: "true",
        RCODEX_AGY_NATIVE_APPEND_ALLOWLIST: `${groupId}:${botId}`,
      },
    });
    const deps = bridge.createRouteDeps();

    // 1) 传 activityKey 必须被拒 409 turn_changed
    const badAct = await deps.precheckTarget({ groupId, taskId, intentId, expectedTurnId: activityKey });
    assert.equal(badAct.ok, false);
    if (!badAct.ok) {
      assert.equal(badAct.statusCode, 409);
      assert.equal(badAct.reasonCode, "turn_changed");
    }

    // 2) 传真实 runtimeTurnId 通过并完成异步派发
    const good1 = await deps.precheckTarget({ groupId, taskId, intentId, expectedTurnId: activeRuntimeTurnId });
    assert.equal(good1.ok, true);
    const store = await bridge.getStoreIfGroupExists(groupId);
    assert.ok(store);
    const { record: r1 } = await store.recordInput({
      principalId: "owner",
      taskId,
      body: {
        clientInputId: "c-rt-1",
        intentId,
        expectedTurnId: activeRuntimeTurnId,
        mode: "append_current",
        text: "走真实 turnId",
      },
    });
    await bridge.dispatchAppend({ groupId, taskId, record: r1, text: "走真实 turnId" });
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0]?.sessionId, "sess-1");
    assert.equal(dispatched[0]?.expectedTurnId, "acp-turn-uuid-1");

    // 3) 模拟重试/切号重建切换 sessionId 与 activeTurnId：刷新 intent.accepted 后旧 turnId 必拒、新 turnId 通过
    const oldTurnId = activeRuntimeTurnId;
    activeSessionId = "sess-2";
    activeRuntimeTurnId = "acp-turn-uuid-2";
    await ledger.update(taskId, undefined, (t) => recordSession(t, intentId, activeSessionId, activeRuntimeTurnId));

    const stale = await deps.precheckTarget({ groupId, taskId, intentId, expectedTurnId: oldTurnId });
    assert.equal(stale.ok, false);
    if (!stale.ok) {
      assert.equal(stale.statusCode, 409);
      assert.equal(stale.reasonCode, "turn_changed");
    }
    const good2 = await deps.precheckTarget({ groupId, taskId, intentId, expectedTurnId: activeRuntimeTurnId });
    assert.equal(good2.ok, true);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("bridge steerViaActiveInput: 异步不阻塞返回 steered，并覆盖附件/超长/缺 scope/审批/配额/同步拒收 fallback", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bridge-steer-"));
  const groupId = "grp-steer";
  const groupDir = path.join(root, groupId);
  await fs.mkdir(groupDir, { recursive: true });
  try {
    const { taskId, intentId, botId, sessionId, turnId } = await seedRunningLedger(groupDir, groupId);
    const events: BotGroupStreamEvent[] = [];
    let liveActivities: BotGroupLiveMemberActivity[] = [];
    let trackerState = { activePromptCount: 1, latestPromptSeq: 1, inFlightInputId: undefined as string | undefined, finalSettled: false };
    let resolveSlowAppend!: (v: any) => void;
    let appendMode: "slow" | "reject_sync" = "slow";
    let appendCalls = 0;

    const bridge = new BotGroupActiveInputBridge({
      groupStore: {
        groupDir: () => groupDir,
        getGroup: async (id: string) => (id === groupId ? { id, enabled: true } : undefined),
      } as any,
      taskBotStore: {
        getBot: async (id: string) => ({ id, enabled: true, provider: "antigravity" }),
      } as any,
      getLedger: (id) => new BotGroupTaskLedger(groupDir, id),
      getLiveActivities: () => liveActivities,
      broadcast: (_gid, ev) => events.push(ev),
      antigravityClient: {
        getBoundAccountIdReadOnly: (sid: string) => (sid === sessionId ? "acct-1" : undefined),
        findActiveBoundSlot: (sid: string, acct: string, expectedTurnId: string) =>
          sid === sessionId && acct === "acct-1" && expectedTurnId === turnId
            ? {
                matched: true,
                slot: {
                  model: "gemini-4-neon",
                  active: { approvals: new Map(), elicitations: new Map() },
                  appendTracker: trackerState,
                },
              }
            : { matched: false, reasonCode: "turn_changed" },
        appendActivePrompt: async (input: any) => {
          appendCalls += 1;
          if (appendMode === "reject_sync") {
            return { outcome: "rejected_not_applied", reasonCode: "append_turn_quota_reached" };
          }
          return new Promise((resolve) => {
            resolveSlowAppend = (v) => {
              input.onAcceptedEvidence?.("direct_reply");
              resolve(v);
            };
          });
        },
      } as any,
      env: {
        RCODEX_AGY_NATIVE_APPEND_ENABLED: "true",
        RCODEX_AGY_NATIVE_APPEND_ALLOWLIST: `${groupId}:${botId}`,
      },
    });

    // 1) 带附件 / 超 8KiB / 缺 taskScope / 审批等待均同步降级 fallback 且零外发
    assert.deepEqual(
      await bridge.steerViaActiveInput({
        groupId, targetBotId: botId, sessionId, expectedTurnId: turnId,
        taskScope: { taskId, intentId }, prompt: "带附件", hasAttachments: true,
      }),
      { status: "fallback" },
    );
    assert.deepEqual(
      await bridge.steerViaActiveInput({
        groupId, targetBotId: botId, sessionId, expectedTurnId: turnId,
        taskScope: { taskId, intentId }, prompt: "x".repeat(ACTIVE_INPUT_MAX_TEXT_BYTES + 1),
      }),
      { status: "fallback" },
    );
    assert.deepEqual(
      await bridge.steerViaActiveInput({
        groupId, targetBotId: botId, sessionId, expectedTurnId: turnId, prompt: "无 scope",
      }),
      { status: "fallback" },
    );
    liveActivities = [{ groupId, botId, botName: "agy", status: "waiting_approval", label: "等审批", updatedAt: "" } as any];
    assert.deepEqual(
      await bridge.steerViaActiveInput({
        groupId, targetBotId: botId, sessionId, expectedTurnId: turnId,
        taskScope: { taskId, intentId }, prompt: "审批中",
      }),
      { status: "fallback" },
    );
    liveActivities = [];
    assert.equal(appendCalls, 0);

    // 2) 正常走 AGY 原生追加：底层 Promise 未决时立即返回 steered（不阻塞 POST /messages）
    const startedAt = Date.now();
    const res = await bridge.steerViaActiveInput({
      groupId, targetBotId: botId, sessionId, expectedTurnId: turnId,
      taskScope: { taskId, intentId }, prompt: "把字号改大一点",
    });
    const elapsedMs = Date.now() - startedAt;
    assert.deepEqual(res, { status: "steered", sessionId });
    assert.ok(elapsedMs < 500, `expected non-blocking steered, got ${elapsedMs}ms`);
    assert.equal(appendCalls, 1);

    const store = await bridge.getStoreIfGroupExists(groupId);
    assert.ok(store);
    const listedBefore = await store.listInputs({ taskId, principalId: "owner" });
    assert.equal(listedBefore.items.length, 1);
    assert.equal(listedBefore.items[0]?.status, "sending");

    resolveSlowAppend({ outcome: "accepted" });
    await waitForTestState(() => events.some(e => (e.payload as { status: string }).status === "accepted"));
    const listedAfter = await store.listInputs({ taskId, principalId: "owner" });
    assert.equal(listedAfter.items[0]?.status, "accepted");
    assert.ok(events.every((e) => e.type === "task_input_status" && !("text" in (e.payload as Record<string, unknown>))));

    // 3) 同回合配额已满（latestPromptSeq >= 2）在 precheck 拦截返 fallback
    trackerState = { activePromptCount: 1, latestPromptSeq: 2, inFlightInputId: undefined, finalSettled: false };
    assert.deepEqual(
      await bridge.steerViaActiveInput({
        groupId, targetBotId: botId, sessionId, expectedTurnId: turnId,
        taskScope: { taskId, intentId }, prompt: "第二条追加",
      }),
      { status: "fallback" },
    );
    assert.equal(appendCalls, 1);

    // 4) 即使通过 precheck，底层同步拒收也必须返 fallback
    trackerState = { activePromptCount: 1, latestPromptSeq: 1, inFlightInputId: undefined, finalSettled: false };
    appendMode = "reject_sync";
    assert.deepEqual(
      await bridge.steerViaActiveInput({
        groupId, targetBotId: botId, sessionId, expectedTurnId: turnId,
        taskScope: { taskId, intentId }, prompt: "同步拒收测试",
      }),
      { status: "fallback" },
    );
    assert.equal(appendCalls, 2);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("router 1.8: 单成员忙碌群支持 AGY canSteer 判 steer，显式 queue/待拍板/不支持steer 仍走 queue", async () => {
  const group = {
    id: "grp-single",
    name: "单人群",
    enabled: true,
    members: [{ botId: "bot-agy", handle: "agy", isLead: true, role: "developer" }],
    orchestration: { mode: "autonomous", guidelines: "" },
  } as any;
  const globalSettings = { maxPerBotConcurrency: 1, maxGlobalConcurrency: 2 } as any;
  const busyBotIds = new Set(["bot-agy"]);

  const availableMembers = group.members;
  const steerRes = await routeGroupMessage({
    group,
    availableMembers,
    globalSettings,
    content: "补充一下改成深色模式",
    recentMessages: [],
    pendingAsks: [],
    busyBotIds,
    busyBotSummaries: new Map([["bot-agy", { taskSummary: "开发中", canSteer: true }]]),
    memberEnabledByBotId: new Map([["bot-agy", true]]),
  });
  assert.deepEqual(steerRes.targetBotIds, ["bot-agy"]);
  assert.equal(steerRes.deliveryIntents?.["bot-agy"], "steer");

  const queueOverride = await routeGroupMessage({
    group,
    availableMembers,
    globalSettings,
    content: "排队等下一轮",
    recentMessages: [],
    pendingAsks: [],
    busyBotIds,
    busyBotSummaries: new Map([["bot-agy", { taskSummary: "开发中", canSteer: true }]]),
    deliveryMode: "queue",
    memberEnabledByBotId: new Map([["bot-agy", true]]),
  });
  assert.equal(queueOverride.deliveryIntents?.["bot-agy"], "queue");
  assert.equal(queueOverride.deliveryDecisionSource, "override");

  const withPendingAsk = await routeGroupMessage({
    group,
    availableMembers,
    globalSettings,
    content: "选方案 1",
    recentMessages: [],
    pendingAsks: [{ messageSeq: 10, messageId: "m10", botId: "bot-agy", senderName: "agy", question: "选哪个？" } as any],
    busyBotIds,
    busyBotSummaries: new Map([["bot-agy", { taskSummary: "开发中", canSteer: true }]]),
    memberEnabledByBotId: new Map([["bot-agy", true]]),
  });
  assert.equal(withPendingAsk.deliveryIntents?.["bot-agy"], "queue");

  const cannotSteer = await routeGroupMessage({
    group,
    availableMembers,
    globalSettings,
    content: "补充一下",
    recentMessages: [],
    pendingAsks: [],
    busyBotIds,
    busyBotSummaries: new Map([["bot-agy", { taskSummary: "开发中", canSteer: false }]]),
    memberEnabledByBotId: new Map([["bot-agy", true]]),
  });
  assert.equal(cannotSteer.deliveryIntents?.["bot-agy"], "queue");
});
