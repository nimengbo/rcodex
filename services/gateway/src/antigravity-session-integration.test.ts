import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { AccountFailoverCoordinator } from "./account-failover-coordinator.js";
import { AgentContentStore } from "./agent-content-store.js";
import { AntigravityRuntimeClient } from "./antigravity-runtime-client.js";
import { ApprovalStore } from "./approval-store.js";
import { CodexSessionManager } from "./codex-session-manager.js";
import { loadGatewayConfig } from "./config.js";
import { filterServerMessageForClient } from "./event-payload-filter.js";
import { InputRequestStore } from "./input-request-store.js";
import { GatewayPersistence } from "./persistence.js";
import type { ServerMessage } from "./protocol.js";
import { buildClientSessionEventPageAsync } from "./session-event-page.js";
import { SessionHistoryStore } from "./session-history.js";
import { SessionProviderResolver } from "./session-provider-resolver.js";
import { SessionStore } from "./session-store.js";
import { UnifiedProviderConfigService } from "./unified-provider-config-service.js";

import { sessionMessageViews } from "./console-assets/console-utils.js";
import { extractSessionChangeUpdates } from "./session-changes.js";

const fixture = fileURLToPath(new URL("../test-fixtures/antigravity-acp.mjs", import.meta.url));

async function harness(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-antigravity-"));
  const cwd = await fs.realpath(await fs.mkdtemp(path.join(root, "workspace-")));
  const dataDir = path.join(root, "data");
  const config = { ...loadGatewayConfig({}), dataDir, allowedFilesystemRoots: [path.dirname(cwd)] };
  const closers: Array<() => Promise<void>> = [];
  t.after(async () => {
    for (const close of closers) await close();
    await fs.rm(root, { recursive: true, force: true });
  });
  function boot(mode = "resume", accountFailover?: {
    coordinator: AccountFailoverCoordinator;
    resolveActiveAntigravityAccountId: () => string;
  }) {
    const boundModes: Array<string | undefined> = [];
    const disk = new GatewayPersistence(dataDir);
    const sessions = new SessionStore(disk.loadSessions(), (list) => disk.saveSessions(list));
    const approvals = new ApprovalStore(disk.loadApprovals(), disk.loadApprovalRules(),
      (id, requests) => disk.saveApprovalsBySession(id, requests));
    const history = new SessionHistoryStore({
      loadSessionHistorySnapshot: (id, limit, cursor) => disk.loadSessionHistorySnapshot(id, limit, cursor),
      flushSessionHistory: (id) => disk.flushSessionHistory(id),
      deleteSessionHistory: (id) => disk.deleteSessionHistory(id),
    }, (id, entry) => disk.appendSessionHistory(id, entry));
    const providers = new UnifiedProviderConfigService(disk);
    const children: ChildProcess[] = [];
    const runtime = new AntigravityRuntimeClient({
      resolveAccountEnvOverrides: accountFailover ? id => ({ HOME: path.join(root, id) }) : undefined,
      spawn: (_command, args, options) => {
        const backup = accountFailover && options.env?.HOME === path.join(root, "backup");
        const child = spawn(process.execPath, [fixture, ...args, backup ? "permissions-default" : mode], options);
        children.push(child);
        return child;
      },
    });
    providers.registerRuntimeTester("antigravity", () => runtime.testConfig());
    const manager = new CodexSessionManager(config, sessions, approvals, new InputRequestStore(), history, {
      onNotification() {}, onServerRequest() {},
      listThreads: async () => assert.fail("Antigravity 不得回退到 Codex"),
    } as never,
    undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    {
      antigravityClient: runtime,
      accountFailover,
      providerResolver: new SessionProviderResolver(providers),
      contentStore: new AgentContentStore(path.join(dataDir, "agent-content")),
      flushAntigravityBinding: async () => {
        await disk.flushSessions();
        const saved = new GatewayPersistence(dataDir).loadSessions();
        assert.ok(saved.every((session) => session.providerSessionId));
        if (accountFailover) boundModes.push(saved[0]?.permissionMode);
      },
    });
    const flush = async () => { await Promise.all([manager.flushAgentPersistence(), disk.flushSessions(), disk.flushSessionHistory()]); };
    const close = async () => {
      const exits = children.map((child) => waitForExit(child));
      await runtime.shutdown();
      await Promise.all(exits);
      await flush();
    };
    closers.push(close);
    return { manager, disk, providers, children, flush, close, boundModes };
  }
  return {
    boot, cwd,
    trace: async () => (await fs.readFile(path.join(cwd, "acp-trace.jsonl"), "utf8")).trim().split("\n").map(JSON.parse),
  };
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once("exit", () => resolve()));
}

function nextEvent<K extends ServerMessage["type"]>(manager: CodexSessionManager, type: K) {
  return new Promise<Extract<ServerMessage, { type: K }>>((resolve) => {
    const unsubscribe = manager.onSessionEvent((event) => {
      if (event.type !== type) return;
      unsubscribe();
      resolve(event as Extract<ServerMessage, { type: K }>);
    });
  });
}

async function compactHistory(manager: CodexSessionManager, sessionId: string) {
  const page = await buildClientSessionEventPageAsync({
    limit: 100, direction: "latest", includeRaw: false,
    loadSnapshot: (limit) => manager.listSessionEventSnapshot(sessionId, limit, {}),
  });
  return page.events.map((entry) => entry.message);
}

test("额度耗尽自动切号后，备号仅支持 default 时绑定和运行记录均回退 ask", { timeout: 10000 }, async (t) => {
  const h = await harness(t);
  const coordinator = new AccountFailoverCoordinator();
  let active = "primary";
  coordinator.registerRuntime("antigravity", "antigravity", {
    getActiveAccountId: () => active,
    getCandidates: () => ["primary", "backup"].map(id => ({ id, label: id, hasCredentials: true, loggedIn: true })),
    switchToAccount: id => { active = id; },
  });
  const gateway = h.boot("permissions-quota", { coordinator, resolveActiveAntigravityAccountId: () => active });
  const provider = gateway.providers.create({ type: "antigravity" });
  const runningModes: Array<string | undefined> = [];
  const unsubscribe = gateway.manager.onSessionEvent(event => {
    if (event.type === "session-status" && event.payload.status === "running") {
      runningModes.push(event.payload.session.permissionMode);
    }
  });
  t.after(unsubscribe);
  const done = nextEvent(gateway.manager, "session-finished");
  const session = await gateway.manager.startSession({
    provider: "antigravity", providerConfigId: provider.id, workspacePath: h.cwd,
    prompt: "hello", runtimeConfig: { permissionMode: "auto" },
  });
  await done;
  await gateway.flush();
  const saved = gateway.disk.loadSessions()[0];
  assert.equal(saved.id, session.id);
  assert.equal(saved.status, "completed");
  assert.equal(saved.antigravityAccountId, "backup");
  assert.deepEqual(saved.pastProviderSessionIds, [session.providerSessionId]);
  assert.deepEqual(gateway.boundModes, ["auto", "ask"]);
  assert.deepEqual(runningModes, ["auto", "ask"]);
  assert.equal(saved.permissionMode, "ask");
  const trace = await h.trace();
  assert.equal(trace.filter(e => e.method === "session/new").length, 2);
  assert.equal(trace.filter(e => e.method === "session/prompt").length, 2);
  assert.ok(trace.every(e => !e.full));
});

test("自动推进仅有 default 时按 ask 落盘，恢复后按新能力重新选择", { timeout: 10000 }, async (t) => {
  const h = await harness(t);
  const original = h.boot("permissions-default");
  const provider = original.providers.create({ type: "antigravity", displayName: "反重力" });
  const done = nextEvent(original.manager, "session-finished");
  const session = await original.manager.startSession({
    provider: "antigravity", providerConfigId: provider.id, workspacePath: h.cwd,
    prompt: "first", runtimeConfig: { permissionMode: "auto" },
  });
  assert.equal(session.permissionMode, "ask");
  await done;
  await original.close();
  assert.equal(original.disk.loadSessions()[0]?.permissionMode, "ask");

  const next = h.boot("permissions-1.5.30");
  await next.manager.restorePersistedSessions();
  for (const permissionMode of [undefined, "auto", "ask"] as const) {
    const finished = nextEvent(next.manager, "session-finished");
    const resumed = await next.manager.continueSession({
      sessionId: session.id, prompt: "next", runtimeConfig: permissionMode ? { permissionMode } : undefined,
    });
    assert.equal(resumed?.permissionMode, permissionMode ?? "ask");
    assert.equal(resumed?.providerSessionId, session.providerSessionId);
    await finished;
  }
  const trace = await h.trace();
  assert.equal(trace.filter(e => e.method === "session/new").length, 1);
  assert.deepEqual(trace.filter(e => e.params.configId === "mode").map(e => e.params.value), ["accept-edits", "default"]);
});

test("ACP 主动停机与 CLI 意外退出分别归因，重启标记仅保留到下一轮", { timeout: 10_000 }, async (context) => {
  const fixture = await harness(context);
  const gateway = fixture.boot("load");
  const provider = gateway.providers.create({ type: "antigravity", displayName: "反重力" });
  const sessionInput = { provider: "antigravity", providerConfigId: provider.id, workspacePath: fixture.cwd } as const;

  const disconnectedDone = nextEvent(gateway.manager, "session-finished");
  const disconnected = await gateway.manager.startSession({ ...sessionInput, prompt: "disconnect" });
  await disconnectedDone;
  assert.equal(gateway.manager.getSessionById(disconnected.id)?.status, "failed");
  assert.equal(gateway.manager.getSessionById(disconnected.id)?.interruptionReason, undefined);

  const interruptedDone = nextEvent(gateway.manager, "session-finished");
  const running = await gateway.manager.startSession({ ...sessionInput, prompt: "hang" });
  assert.equal(running.status, "running");
  await gateway.close();
  await interruptedDone;
  const saved = gateway.disk.loadSessions().find((session) => session.id === running.id);
  assert.equal(saved?.status, "failed");
  assert.equal(saved?.interruptionReason, "gateway_restart");
  assert.ok(gateway.manager.listRecentSessionEvents(running.id, 50).some(({ message }) => (
    message.type === "session-output" && message.payload.eventType === "error/antigravity"
      && message.payload.chunk?.includes("Gateway 已重启")
  )));

  const restarted = fixture.boot("load");
  await restarted.manager.restorePersistedSessions();
  const resumedDone = nextEvent(restarted.manager, "session-finished");
  const resumed = await restarted.manager.continueSession({ sessionId: running.id, prompt: "下一轮" });
  assert.equal(resumed?.interruptionReason, undefined);
  await resumedDone;
  assert.equal(restarted.manager.getSessionById(running.id)?.status, "completed");
  assert.equal(restarted.manager.getSessionById(running.id)?.interruptionReason, undefined);
});

test("配置及原生绑定落盘，重启后同 ID 续聊，长回复能分页回读且不重放", { timeout: 10_000 }, async (t) => {
  const h = await harness(t);
  const original = h.boot("load");
  const provider = original.providers.create({ type: "antigravity", displayName: "反重力" });
  assert.throws(() => original.providers.save(provider.id, { apiKey: "not-allowed" }), /antigravity_config_field_unsupported/);
  const done = nextEvent(original.manager, "session-finished");
  const session = await original.manager.startSession({ provider: "antigravity", providerConfigId: provider.id,
    workspacePath: h.cwd, prompt: "long-reply" });
  assert.ok(session.providerSessionId);
  await done;
  await original.close();

  const next = h.boot("load");
  assert.deepEqual(next.providers.get(provider.id), provider);
  await next.manager.restorePersistedSessions();
  const secondDone = nextEvent(next.manager, "session-finished");
  await next.manager.continueSession({ sessionId: session.id, prompt: "second" });
  await secondDone;
  await next.flush();

  const messages = await compactHistory(next.manager, session.id);
  assert.deepEqual(messages.flatMap((m) => m.type === "session-user-input" ? [m.payload.prompt] : []), ["long-reply", "second"]);
  const replies = messages.flatMap((m) => {
    if (m.type !== "session-output" || m.payload.eventType !== "item/completed") return [];
    const item = m.payload.jsonPayload?.item as { text: string; textTruncated?: boolean; textContent?: { contentRef: string } };
    return [item];
  });
  assert.equal(replies.length, 2);
  assert.equal(replies[1]?.text, "reply second");
  const full = "中文😀".repeat(30_000);
  assert.ok(replies[0]?.text && full.startsWith(replies[0].text));
  assert.ok(replies[0].textTruncated && replies[0].textContent);
  const ref = replies[0].textContent.contentRef;
  const first = await next.manager.readAgentContent(session.id, ref);
  assert.ok(first.nextOffset);
  const last = await next.manager.readAgentContent(session.id, ref, first.nextOffset);
  assert.equal(first.text + last.text, full);
  assert.equal(last.nextOffset, undefined);
  assert.ok(!JSON.stringify(messages).includes("old replay must not escape"));
  const trace = await h.trace();
  assert.deepEqual(trace.map((e) => e.method), ["session/new", "session/prompt", "session/load", "session/prompt"]);
  assert.notEqual(trace[0].pid, trace[2].pid);
  assert.deepEqual(trace[2].params, { sessionId: session.providerSessionId, cwd: h.cwd, mcpServers: [] });
});

test("支持单次与工作区自动审批，停止使旧请求失效，删除时进程退出", { timeout: 10_000 }, async (t) => {
  const h = await harness(t);
  const { manager, providers, children } = h.boot();
  const provider = providers.create({ type: "antigravity", displayName: "反重力" });
  const started = nextEvent(manager, "approval-requested");
  const session = await manager.startSession({ providerConfigId: provider.id, workspacePath: h.cwd, prompt: "approval-allow" });
  const message = filterServerMessageForClient(await started, { includeRaw: false });
  assert.equal(message.type, "approval-requested");
  const { approval } = message.payload;
  assert.deepEqual(approval.permissionMetadata?.allowedDecisions, ["approved", "always", "rejected"]);
  const finished = nextEvent(manager, "session-finished");
  assert.equal((await manager.resolveApproval(session.id, approval.id, "approved"))?.status, "approved");
  await finished;

  const nextPrompt = nextEvent(manager, "approval-requested");
  await manager.continueSession({ sessionId: session.id, prompt: "approval-hold" });
  const nextApproval = (await nextPrompt).payload.approval;
  await manager.interruptSession(session.id);
  assert.equal(manager.getSessionById(session.id)?.status, "cancelled");
  assert.equal(await manager.resolveApproval(session.id, nextApproval.id, "approved"), undefined);
  const decisions = (await h.trace()).filter((e) => e.method === "permission-result");
  assert.equal(decisions.length, 2);
  assert.equal(decisions[0].params.outcome.optionId, "local-allow");
  assert.equal(decisions[1].params.outcome.outcome, "cancelled");
  const exited = waitForExit(children[0]!);
  assert.equal(manager.deleteSession(session.id), true);
  await exited;
});

test("未登录和原生恢复失败均不创建替代会话或重发指令", { timeout: 10_000 }, async (t) => {
  const h = await harness(t);
  const auth = h.boot("auth");
  const provider = auth.providers.create({ type: "antigravity", displayName: "反重力" });
  const input = { provider: "antigravity" as const, providerConfigId: provider.id, workspacePath: h.cwd, prompt: "first" };
  await assert.rejects(auth.manager.startSession(input), { code: "auth" });
  assert.equal(auth.disk.loadSessions().length, 0);
  await auth.close();

  const original = h.boot();
  const finished = nextEvent(original.manager, "session-finished");
  const session = await original.manager.startSession(input);
  await finished;
  await original.close();
  const next = h.boot("resume-fail");
  await next.manager.restorePersistedSessions();
  assert.equal(next.manager.getSessionById(session.id)?.status, "completed");
  await assert.rejects(next.manager.continueSession({ sessionId: session.id, prompt: "second" }), { code: "resume" });
  assert.equal(next.manager.getSessionById(session.id)?.providerSessionId, session.providerSessionId);
  // 续聊进入 starting 后恢复失败，须收敛为失败且不追加用户输入。
  assert.equal(next.manager.getSessionById(session.id)?.status, "failed");
  await next.flush();
  assert.equal(next.disk.loadSessions().find(s => s.id === session.id)?.status, "failed");
  const messages = await compactHistory(next.manager, session.id);
  assert.deepEqual(messages.flatMap((m) => m.type === "session-user-input" ? [m.payload.prompt] : []), ["first"]);
  assert.deepEqual((await h.trace()).map((e) => e.method), ["session/new", "session/prompt", "session/resume"]);
});


test("丰富流水经紧凑历史和重启保留分类、计划、用量及分页全文，Console 不回退终态", { timeout: 10_000 }, async (t) => {
  const h = await harness(t);
  const original = h.boot();
  const provider = original.providers.create({ type: "antigravity", displayName: "反重力" });
  const live: ServerMessage[] = [];
  original.manager.onSessionEvent((event) => live.push(event));
  const done = nextEvent(original.manager, "session-finished");
  const session = await original.manager.startSession({ providerConfigId: provider.id, workspacePath: h.cwd, prompt: "rich-reply" });
  await done;
  assert.equal(original.manager.getSessionById(session.id)?.status, "completed");
  assert.ok(live.some((event) => event.type === "session-plan-updated" && event.payload.steps[0]?.status === "inProgress"));
  await original.close();
  const restored = h.boot();
  await restored.manager.restorePersistedSessions();
  const messages = await compactHistory(restored.manager, session.id);
  assert.ok(!JSON.stringify(messages).includes("NEVER_EXPOSE"));
  const outputs = messages.filter((m) => m.type === "session-output");
  const tool = (kind: string) => outputs.find((m) => m.payload.eventType === "item/completed"
    && (m.payload.jsonPayload?.item as any)?.kind === kind)?.payload.jsonPayload?.item as any;
  const shell = tool("execute"), edit = tool("edit");
  assert.equal(shell.exitCode, 7);
  assert.equal(shell.toolType, "shell");
  assert.equal(edit.toolType, "edit");
  const thought = outputs.find((m) => m.payload.eventType === "item/reasoning/completed")?.payload.jsonPayload as any;
  const compaction = outputs.find((m) => m.payload.eventType === "item/completed"
    && (m.payload.jsonPayload?.item as any)?.type === "contextCompaction")?.payload.jsonPayload?.item as any;
  const refs = [
    [shell.details.find((d: any) => d.key === "raw-output").content?.contentRef, "OUTPUT_TAIL"],
    [edit.details.find((d: any) => d.format === "diff").content?.contentRef, "DIFF_TAIL"],
    [thought.textContent?.contentRef, "THOUGHT_TAIL"],
    [compaction.summaryContent?.contentRef, "SUMMARY_TAIL"],
  ];
  let pages = 0;
  for (const [ref, tail] of refs) {
    assert.ok(ref, tail);
    let offset: number | undefined, body = "";
    do {
      const page = await restored.manager.readAgentContent(session.id, ref, offset);
      body += page.text; offset = page.nextOffset; pages++;
    } while (offset !== undefined);
    assert.ok(body.includes(tail), tail);
    assert.ok(!body.includes("�"));
  }
  assert.ok(pages > refs.length, "长工具输出必须经过分页");
  assert.equal(edit.changes[0].diffContentRef, refs[1][0]);
  const editEvent = outputs.find((m) => m.payload.eventType === "item/completed" && (m.payload.jsonPayload?.item as any)?.kind === "edit")!;
  const changes = extractSessionChangeUpdates({ message: editEvent, timestamp: editEvent.timestamp } as any);
  assert.equal(changes[0]?.path, "example.txt");
  assert.equal(changes[0]?.insertions, 1501);
  assert.equal(changes[0]?.deletions, 1);
  assert.equal(changes[0]?.diffContentRef, refs[1][0]);
  assert.deepEqual(outputs.find((m) => m.payload.eventType === "thread/contextUsage/updated")?.payload.jsonPayload?.contextUsage,
    { usedTokens: 1234, modelContextWindow: 10000 });
  const late = { ...editEvent, payload: { ...editEvent.payload, eventType: "item/updated",
    jsonPayload: { ...editEvent.payload.jsonPayload, item: { ...edit, status: "inProgress" } } } };
  const views = sessionMessageViews([...messages, late]) as any[];
  const editView = views.find((v) => v.itemId === edit.id);
  assert.equal(editView.eventStatus, "completed");
  assert.equal(editView.toolType, "edit");
  assert.ok(editView.details.some((d: any) => d.format === "diff" && d.agentContent?.contentRef === refs[1][0]));
  assert.ok(views.some((v) => v.text.includes("检查完成")));
  assert.ok(views.some((v) => v.reasoningComplete));
  assert.ok(views.some((v) => v.compactionStatus === "completed"));
});

test("模型选择通过管理器落盘，无效模型续聊被拒并保留旧值，恢复续聊仍应用已选模型", { timeout: 10000 }, async (t) => {
  const h = await harness(t); const original = h.boot("models");
  const provider = original.providers.create({ type: "antigravity" });
  let done = nextEvent(original.manager, "session-finished");
  const session = await original.manager.startSession({ provider: "antigravity", providerConfigId: provider.id,
    workspacePath: h.cwd, prompt: "first", runtimeConfig: { model: "model-b" } });
  await done;
  assert.equal(original.manager.getSessionById(session.id)?.modelOverride, "model-b");
  const changed = await original.manager.updateSessionRuntimeConfig(session.id, { model: "model-a" });
  assert.equal(changed?.modelOverride, "model-a");
  assert.equal(changed?.modelLabel, "Model A");
  await assert.rejects(original.manager.continueSession({ sessionId: session.id, prompt: "bad", runtimeConfig: { model: "unknown" } }));
  assert.equal(original.manager.getSessionById(session.id)?.modelOverride, "model-a");
  await original.close();
  const next = h.boot("models"); await next.manager.restorePersistedSessions();
  done = nextEvent(next.manager, "session-finished");
  await next.manager.continueSession({ sessionId: session.id, prompt: "second", runtimeConfig: { model: "model-b" } });
  await done; await next.flush();
  assert.equal(next.manager.getSessionById(session.id)?.modelLabel, "Model B");
  assert.equal(next.disk.loadSessions().find(s => s.id === session.id)?.modelOverride, "model-b");
  await next.close();
  const restarted = h.boot("models"); await restarted.manager.restorePersistedSessions();
  done = nextEvent(restarted.manager, "session-finished");
  await restarted.manager.continueSession({ sessionId: session.id, prompt: "third" });
  await done;
  const trace = await h.trace();
  assert.equal(trace.at(-2)?.method, "session/set_config_option");
  assert.equal(trace.at(-2)?.params.value, "model-b");
  assert.equal(trace.filter(e => e.method === "session/new").length, 1);
});

test("活动会话预置模型配置在下一轮生效，CLI 模型通知同步到持久化状态", { timeout: 10000 }, async (t) => {
  const h = await harness(t); const { manager, providers } = h.boot("models");
  const provider = providers.create({ type: "antigravity" });
  let done = nextEvent(manager, "session-finished");
  const session = await manager.startSession({ provider: "antigravity", providerConfigId: provider.id,
    workspacePath: h.cwd, prompt: "hang" });
  const updated = await manager.updateSessionRuntimeConfig(session.id, { model: "model-a" });
  assert.equal(updated?.modelOverride, "model-a");
  assert.equal(updated?.modelLabel, "Model A");
  await manager.interruptSession(session.id); await done;
  done = nextEvent(manager, "session-finished");
  await manager.continueSession({ sessionId: session.id, prompt: "model-update" });
  await done;
  assert.equal(manager.getSessionById(session.id)?.modelOverride, "model-b");
  assert.equal(manager.getSessionById(session.id)?.modelLabel, "Model B");
});

test("Antigravity 运行中插话：取消旧轮次不提前结束会话，复用原生会话完成新指令", { timeout: 10_000 }, async (t) => {
  const h = await harness(t);
  const { manager, providers, flush } = h.boot("resume");
  const provider = providers.create({ type: "antigravity", displayName: "反重力" });
  const finishedEvents: ServerMessage[] = [];
  manager.onSessionEvent((event) => {
    if (event.type === "session-finished") finishedEvents.push(event);
  });

  const session = await manager.startSession({
    provider: "antigravity",
    providerConfigId: provider.id,
    workspacePath: h.cwd,
    prompt: "hang",
  });
  const firstTurnId = session.activeTurnId;
  assert.ok(firstTurnId);
  assert.equal(manager.getSessionById(session.id)?.status, "running");

  const done = nextEvent(manager, "session-finished");
  const steered = await manager.steerSession({ deliveryMode: "interrupt_and_send",
    sessionId: session.id,
    prompt: "follow-up steer",
  });
  assert.equal(finishedEvents.length, 0, "旧轮次被插话取消时不得提前发出 session-finished");
  assert.equal(steered?.status, "running");
  assert.ok(steered?.activeTurnId && steered.activeTurnId !== firstTurnId);
  assert.equal(steered?.providerSessionId, session.providerSessionId);

  await done;
  await flush();
  assert.equal(finishedEvents.length, 1);
  assert.equal(manager.getSessionById(session.id)?.status, "completed");

  const messages = await compactHistory(manager, session.id);
  assert.deepEqual(
    messages.flatMap((m) => (m.type === "session-user-input" ? [m.payload.prompt] : [])),
    ["hang", "follow-up steer"],
  );
  const completedReplies = messages.flatMap((m) => {
    if (m.type !== "session-output" || m.payload.eventType !== "item/completed") return [];
    const item = m.payload.jsonPayload?.item as { text?: string } | undefined;
    return item?.text ? [item.text] : [];
  });
  assert.ok(completedReplies.some((text) => text === "reply follow-up steer"));

  const trace = await h.trace();
  assert.deepEqual(
    trace.filter((e) => e.method !== "session/set_config_option").map((e) => e.method),
    ["session/new", "session/prompt", "session/cancel", "session/prompt"],
  );
  assert.equal(new Set(trace.map((e) => e.pid)).size, 1, "正常插话应直接复用存活 ACP 进程");

  // 会话结束后再插话必须拒绝。
  await assert.rejects(
    manager.steerSession({ deliveryMode: "interrupt_and_send", sessionId: session.id, prompt: "too late" }),
    /没有可插话的活动轮次|不在执行中/,
  );
});

test("Antigravity 插话遇 cancel 超时时自动恢复原生会话继续执行，且拒绝并发插话", { timeout: 10_000 }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-antigravity-steer-"));
  const cwd = await fs.realpath(await fs.mkdtemp(path.join(root, "workspace-")));
  const dataDir = path.join(root, "data");
  const config = { ...loadGatewayConfig({}), dataDir, allowedFilesystemRoots: [path.dirname(cwd)] };
  const disk = new GatewayPersistence(dataDir);
  const sessions = new SessionStore(disk.loadSessions(), (list) => disk.saveSessions(list));
  const approvals = new ApprovalStore(disk.loadApprovals(), disk.loadApprovalRules(),
    (id, requests) => disk.saveApprovalsBySession(id, requests));
  const history = new SessionHistoryStore({
    loadSessionHistorySnapshot: (id, limit, cursor) => disk.loadSessionHistorySnapshot(id, limit, cursor),
    flushSessionHistory: (id) => disk.flushSessionHistory(id),
    deleteSessionHistory: (id) => disk.deleteSessionHistory(id),
  }, (id, entry) => disk.appendSessionHistory(id, entry));
  const providers = new UnifiedProviderConfigService(disk);
  const children: ChildProcess[] = [];
  let spawnIndex = 0;
  // 首次进程忽略 cancel（触发超时重启），第二个进程正常响应。
  const runtime = new AntigravityRuntimeClient({
    interruptMs: 120,
    spawn: (_command, args, options) => {
      const mode = spawnIndex++ === 0 ? "ignore-cancel" : "resume";
      const child = spawn(process.execPath, [fixture, ...args, mode], options);
      children.push(child);
      return child;
    },
  });
  const manager = new CodexSessionManager(config, sessions, approvals, new InputRequestStore(), history, {
    onNotification() {}, onServerRequest() {},
    listThreads: async () => assert.fail("Antigravity 不得回退到 Codex"),
  } as never,
  undefined, undefined, undefined,
  undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
  {
    antigravityClient: runtime,
    providerResolver: new SessionProviderResolver(providers),
    contentStore: new AgentContentStore(path.join(dataDir, "agent-content")),
  });
  t.after(async () => {
    const exits = children.map((child) => waitForExit(child));
    await runtime.shutdown();
    await Promise.all(exits);
    await fs.rm(root, { recursive: true, force: true });
  });

  const provider = providers.create({ type: "antigravity", displayName: "反重力" });
  const session = await manager.startSession({
    provider: "antigravity",
    providerConfigId: provider.id,
    workspacePath: cwd,
    prompt: "hang",
  });

  const done = nextEvent(manager, "session-finished");
  const firstSteer = manager.steerSession({ deliveryMode: "interrupt_and_send", sessionId: session.id, prompt: "recover-after-timeout" });
  // 单飞插话锁应立即拒绝并发插话，避免互相覆盖。
  await assert.rejects(
    manager.steerSession({ deliveryMode: "interrupt_and_send", sessionId: session.id, prompt: "concurrent-steer" }),
    /正在处理上一条插话|session_steer_unavailable/,
  );
  const steered = await firstSteer;
  assert.equal(steered?.providerSessionId, session.providerSessionId);
  await done;
  assert.equal(manager.getSessionById(session.id)?.status, "completed");

  const trace = (await fs.readFile(path.join(cwd, "acp-trace.jsonl"), "utf8"))
    .trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(
    trace.filter((e) => e.method !== "session/set_config_option").map((e) => e.method),
    ["session/new", "session/prompt", "session/cancel", "session/resume", "session/prompt"],
  );
  assert.equal(new Set(trace.map((e) => e.pid)).size, 2, "cancel 超时后应重建进程并原生 resume 同一会话");
});
