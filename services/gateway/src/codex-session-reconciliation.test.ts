import assert from "node:assert/strict";
import test from "node:test";
import { SessionHistoryStore } from "./session-history.js";
import { SessionStore } from "./session-store.js";
import { SessionTurnLock } from "./session-turn-lock.js";
import type { RemoteSession } from "./session.js";
import type { ServerMessage } from "./protocol.js";
import { reconcileCodexSession, reconciliationTarget, matchesReconciliationTarget } from "./codex-session-reconciliation.js";

const completedAt = 1_791_950_000;
const nativeTurn = { id: "turn", status: "completed", startedAt: completedAt - 30, completedAt };
const output = (id: string): ServerMessage => ({ type: "session-output", sessionId: "session",
  timestamp: new Date(completedAt * 1000).toISOString(), payload: {
    sessionId: "session", stream: "event", eventType: "item/completed",
    jsonPayload: { threadId: "thread", turnId: "turn", item: { id, type: "agentMessage", text: id } },
  } });

function harness() {
  const initial: RemoteSession = {
    id: "session", provider: "codex", providerConfigId: "provider", providerSessionId: "thread",
    title: "测试", prompt: "原提问", workspacePath: "/tmp", command: "fake", args: [],
    midTurnInputMode: "steer", status: "running", activeTurnId: "turn", lastCompletedTurnId: "previous",
    createdAt: "2026-10-14T00:00:00.000Z", lastUpdatedAt: "2026-10-14T00:00:00.000Z",
    lastTurnStartedAt: "2026-10-14T00:00:00.000Z", canResume: true,
  };
  const store = new SessionStore([initial, { ...initial, id: "other", providerSessionId: "other-thread" }]);
  const history = new SessionHistoryStore();
  history.append("session", output("existing"));
  const lock = new SessionTurnLock();
  const calls: Array<{ method: string; params: Record<string, unknown>; timeoutMs?: number }> = [];
  const listeners = new Set<(message: any) => void>();
  const replayed: string[] = [];
  const applied: ServerMessage[] = [];
  const client = {
    onNotification: (listener: (message: any) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    request: async <T>(method: string, params: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<T> => {
      calls.push({ method, params, timeoutMs: options?.timeoutMs });
      if (method === "thread/turns/list") return { data: [nativeTurn] } as T;
      assert.equal(method, "thread/items/list");
      return { data: ["existing", "missing"].map((id) => ({ turnId: "turn",
        item: { id, type: "agentMessage", text: id }, completedAtMs: completedAt * 1000 })) } as T;
    },
  };
  const host = {
    client, history, getSession: (id: string) => store.getSessionById(id),
    tryAcquire: (id: string) => lock.tryAcquire(id),
    applyEvent: (event: ServerMessage, skipOutput: boolean) => {
      applied.push(event);
      if (!skipOutput) history.append("session", event);
      if (event.type === "session-output" && event.payload.eventType === "turn/completed") {
        store.updateSession("session", (s) => ({ ...s, status: "completed", activeTurnId: undefined,
          lastCompletedTurnId: "turn", lastTurnFinishedAt: event.timestamp }));
      }
    },
    restoreActive: () => { store.updateSession("session", (s) => ({ ...s, status: "running", activeTurnId: "turn" })); },
    recordReplayed: (event: ServerMessage) => { replayed.push(event.type); },
  };
  const target = reconciliationTarget(initial)!;
  const run = (limits = {}) => reconcileCodexSession(host, target, new AbortController().signal, limits);
  return { initial, store, history, lock, calls, listeners, replayed, applied, client, host, target, run };
}

test("原生已结束时只补缺失输出并保存真实完成时间，不发模型请求", async () => {
  const h = harness();
  const other = h.store.getSessionById("other");
  const result = await h.run();
  assert.equal(result.kind, "recovered");
  assert.equal(result.recoveredItems, 1);
  assert.equal(h.store.getSessionById("session")?.status, "completed");
  assert.equal(h.store.getSessionById("session")?.lastTurnFinishedAt, new Date(completedAt * 1000).toISOString());
  assert.equal(h.history.listRecentEntries("session", 100).length, 3);
  assert.equal(h.store.getSessionById("other"), other);
  assert.ok(h.calls.every((c) => ["thread/turns/list", "thread/items/list"].includes(c.method) && c.timeoutMs! <= 10_000));
  assert.equal(h.listeners.size, 0);
  assert.equal(h.lock.isLocked("session"), false);
  const again = await h.run();
  assert.equal(again.recoveredItems, 0);
  assert.equal(h.history.listRecentEntries("session", 100).length, 3);
});

test("原生仍在运行时不读历史且可纠正同轮次的提前 idle", async () => {
  const h = harness();
  h.client.request = async <T>() => ({ data: [{ ...nativeTurn, status: "inProgress" }] }) as T;
  h.history.streamEntries = () => { throw new Error("不应扫描历史"); };
  h.store.updateSession("session", (s) => ({ ...s, status: "completed", activeTurnId: undefined, lastCompletedTurnId: "turn" }));
  assert.equal((await h.run()).kind, "active");
  assert.equal(h.store.getSessionById("session")?.status, "running");
  assert.equal(h.store.getSessionById("session")?.activeTurnId, "turn");
});

test("网络失败和未知原生状态不伪造终态", async () => {
  const h = harness();
  h.client.request = async () => { throw new Error("offline"); };
  await assert.rejects(h.run(), /offline/);
  assert.equal(h.store.getSessionById("session"), h.initial);
  assert.equal(h.listeners.size, 0);
  h.client.request = async <T>() => ({ data: [{ ...nativeTurn, status: "unknown" }] }) as T;
  await assert.rejects(h.run(), /unavailable/);
  assert.equal(h.applied.length, 0);
});

test("原生失败和中断保留真实终态供现有处理器映射", async () => {
  for (const status of ["failed", "interrupted"]) {
    const h = harness(); const request = h.client.request;
    h.client.request = async <T>(method: string, params: Record<string, unknown>, options?: { timeoutMs?: number }) =>
      method === "thread/turns/list" ? { data: [{ ...nativeTurn, status }] } as T : request<T>(method, params, options);
    await h.run();
    const last = h.applied.at(-1)!;
    assert.equal((last.payload as any).jsonPayload.turn.status, status);
  }
});

test("没有输出的原生失败轮次也可解除假运行，分支仍使用原有严格策略", async () => {
  const h = harness();
  h.client.request = async <T>(method: string) => ({ data: method === "thread/turns/list"
    ? [{ ...nativeTurn, status: "failed" }] : [] }) as T;
  const result = await h.run();
  assert.equal(result.kind, "recovered");
  assert.equal(result.recoveredItems, 0);
  assert.equal((h.applied[0]!.payload as any).jsonPayload.turn.status, "failed");
});

test("读取期间新轮次到来时不提交旧轮次结果", async () => {
  const h = harness(); const request = h.client.request;
  h.client.request = async <T>(method: string, params: Record<string, unknown>, options?: { timeoutMs?: number }) => {
    const result = await request<T>(method, params, options);
    if (method === "thread/items/list") h.store.updateSession("session", (s) => ({ ...s, activeTurnId: "new-turn" }));
    return result;
  };
  assert.equal((await h.run()).kind, "obsolete");
  assert.equal(h.applied.length, 0);
  assert.equal(h.store.getSessionById("session")?.activeTurnId, "new-turn");
});

test("实时完成在扫描期间到达时按 item/turn 去重", async () => {
  const h = harness(); const request = h.client.request;
  h.client.request = async <T>(method: string, params: Record<string, unknown>, options?: { timeoutMs?: number }) => {
    const result = await request<T>(method, params, options);
    if (method === "thread/items/list") {
      h.history.append("session", output("missing"));
      for (const listener of h.listeners) listener({ method: "item/completed", params: {
        threadId: "thread", turnId: "turn", item: { id: "missing" } } });
    }
    return result;
  };
  assert.equal((await h.run()).recoveredItems, 0);
  assert.equal(h.history.listRecentEntries("session", 100).length, 3);
});

test("会话锁竞争不写入，输出落盘失败不发布完成状态", async () => {
  const h = harness(); const release = h.lock.tryAcquire("session")!;
  assert.equal((await h.run()).kind, "busy");
  assert.equal(h.applied.length, 0);
  release();
  let flushes = 0;
  h.history.flush = async () => { if (++flushes > 1) throw new Error("disk-failed"); };
  await assert.rejects(h.run(), /disk-failed/);
  assert.equal(h.store.getSessionById("session")?.status, "running");
  assert.equal(h.lock.isLocked("session"), false);
});

test("容量限制和取消不能部分完成会话", async () => {
  const h = harness();
  await assert.rejects(h.run({ maxHistoryBytes: 1 }), /limit/);
  await assert.rejects(h.run({ maxHistoryEntries: 0 }), /limit/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(reconcileCodexSession(h.host, h.target, controller.signal), /abort|cancel/i);
  assert.equal(h.applied.length, 0);
});

test("挂起的只读请求和历史读取可取消，迟到响应不能恢复状态", async () => {
  for (const stalled of ["rpc", "history"]) {
    const h = harness(); const controller = new AbortController();
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    if (stalled === "rpc") h.client.request = async <T>() => { await waiting; return { data: [nativeTurn] } as T; };
    else h.history.streamEntries = async function* () { await waiting; yield { message: output("existing") }; };
    const recovery = reconcileCodexSession(h.host, h.target, controller.signal);
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort();
    await assert.rejects(recovery, /abort/i);
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(h.applied.length, 0);
    assert.equal(h.listeners.size, 0);
  }
});

test("历史读取阻塞受总预算限制且不会锁住会话", async () => {
  const h = harness();
  h.history.streamEntries = async function* () { await new Promise(() => {}); };
  await assert.rejects(h.run({ timeoutMs: 20 }), /limit/);
  assert.equal(h.lock.isLocked("session"), false);
  assert.equal(h.applied.length, 0);
});

test("状态快照防止跨 Provider、线程、开始时间与准备中的新任务覆盖", () => {
  const h = harness();
  for (const change of [{ providerConfigId: "changed" }, { providerSessionId: "changed" },
    { lastTurnStartedAt: "changed" }, { status: "starting" as const, activeTurnId: undefined }]) {
    assert.equal(matchesReconciliationTarget({ ...h.initial, ...change }, h.target), false);
  }
  assert.equal(reconciliationTarget({ ...h.initial, provider: "pi-agent" }), undefined);
  assert.equal(reconciliationTarget({ ...h.initial, activeTurnId: undefined }), undefined);
});
