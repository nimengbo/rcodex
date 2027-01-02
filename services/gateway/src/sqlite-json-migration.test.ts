import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { GatewayPersistence } from "./persistence.js";
import { SessionTokenUsageStore, type SessionTokenUsageSnapshot } from "./session-token-usage.js";
import type { RemoteSession } from "./session.js";
import type { ScheduleRun } from "./schedule.js";
import type { NotificationOutboxEntry } from "./notification.js";

const now = "2026-12-31T00:00:00.000Z";
function session(id: string): RemoteSession {
  return { id, title: "会话" + id, workspacePath: "/workspace", status: "completed", provider: "codex",
    prompt: "任务", command: "codex", args: [], createdAt: now, lastUpdatedAt: now };
}
function token(i: number): SessionTokenUsageSnapshot {
  return { totalTokens: i, totalInputTokens: i, totalCachedInputTokens: 0, totalOutputTokens: 0,
    totalReasoningOutputTokens: 0, lastTokens: i, lastInputTokens: i, lastCachedInputTokens: 0,
    lastOutputTokens: 0, lastReasoningOutputTokens: 0, lastEventTokens: i, modelContextWindow: 100,
    updatedAt: now, isDeltaMode: true };
}
function run(id: string): ScheduleRun {
  return { id, status: "queued", scheduleId: "s1", createdAt: now, updatedAt: now, plannedAt: now };
}
function entry(id: string): NotificationOutboxEntry {
  return { id, status: "queued", createdAt: now, updatedAt: now, scheduleId: "s1", scheduleRunId: "r1",
    channelId: "c1", title: "通知", summary: "消息", attemptCount: 0, nextAttemptAt: now };
}
const files = ["sessions","session-token-usage","schedule-runs","notification-outbox"] as const;
const databases = ["sessions", "usage-ledger", "schedules"];
function fixture(t: TestContext, count = 3) {
  const directory = fs.mkdtempSync(path.resolve(".test-sqlite-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = (key: string) => path.join(directory, key + ".json");
  const db = (name: string) => path.join(directory, name + ".sqlite");
  const ids = Array.from({length: count}, (_,i) => String(i));
  const data = {
    sessions: ids.map(session),
    "session-token-usage": { version: 1 as const, updatedAt: now, sessions: Object.fromEntries(ids.map(id => [id, token(+id)])) },
    "schedule-runs": ids.slice(0, 1000).map(run),
    "notification-outbox": [entry("a"), entry("b")],
  };
  for (const key of files) fs.writeFileSync(file(key), JSON.stringify(data[key], null, 2));
  return { directory, file, db, data };
}

function load(p: GatewayPersistence) {
  return { sessions: p.loadSessions(), "session-token-usage": p.loadSessionTokenUsage(),
    "schedule-runs": p.loadScheduleRuns(), "notification-outbox": p.loadNotificationOutbox() };
}

test("四份 JSON 逐字节留存并记录摘要，迁移后重启只读数据库，关闭清空 WAL", async t => {
  const { directory, file, db, data } = fixture(t);
  const p = new GatewayPersistence(directory);
  assert.deepEqual(load(p), data);
  await p.close();
  await p.close();
  for (const name of databases) {
    assert.equal(fs.statSync(db(name)).mode & 0o777, 0o600);
    assert.equal(fs.statSync(db(name) + "-wal", { throwIfNoEntry: false })?.size ?? 0, 0);
  }
  for (const [i,key] of files.entries()) {
    const bytes = JSON.stringify(data[key], null, 2);
    assert.equal(fs.readFileSync(file(key),"utf8"), bytes);
    assert.equal(fs.readFileSync(file(key)+".pre-sqlite-backup","utf8"), bytes);
    const conn = new DatabaseSync(db(databases[Math.min(i,2)]));
    const table = ["sessions_meta","usage_meta","schedules_meta","schedules_meta"][i];
    assert.ok(conn.prepare(`SELECT 1 FROM ${table} WHERE value=?`).get(createHash("sha256").update(bytes).digest("hex")));
    conn.close();
    fs.writeFileSync(file(key), "{invalid");
  }
  const reloaded = new GatewayPersistence(directory);
  assert.deepEqual(load(reloaded), data);
  await reloaded.close();
});

test("增删改、同时间戳修改、排序空隙及关停前未到期的脏 Token 跨重启恢复", async t => {
  const { directory, db, data } = fixture(t);
  const p = new GatewayPersistence(directory);
  const input = load(p);
  const snapshots = p.openUsageLedger().tokens();
  const tokens = new SessionTokenUsageStore(input["session-token-usage"], (id, row, time) => snapshots.change(id, row, time));
  for (const [name,table,key] of [["sessions","sessions","session_id"],["schedules","schedule_runs","run_id"],
    ["usage-ledger","session_token_snapshots","session_id"]]) {
    const conn = new DatabaseSync(db(name));
    conn.exec(`CREATE TRIGGER untouched BEFORE INSERT ON ${table} WHEN NEW.${key}='2'
      BEGIN SELECT RAISE(ABORT,'unexpected rewrite'); END;`);
    conn.close();
  }
  tokens.upsertSession("0", token(21));
  tokens.upsertSession("3", token(3));
  tokens.deleteSession("1");
  const sessions = [{ ...session("0"), title: "改名" },session("2"),session("3")];
  const runs = [{ ...run("0"), resultSummary: "完成" },run("2"),run("3")];
  const outbox = [entry("c"), { ...entry("a"), attemptCount: 1 }];
  p.saveSessions(sessions);
  p.saveScheduleRuns(runs);
  p.saveNotificationOutbox(outbox);
  await p.close();
  const next = new GatewayPersistence(directory);
  const loaded = load(next);
  assert.deepEqual(loaded.sessions, sessions);
  assert.deepEqual(loaded["schedule-runs"], runs);
  assert.deepEqual(loaded["notification-outbox"], outbox);
  assert.deepEqual(loaded["session-token-usage"]?.sessions, {"0":token(21), "2":token(2), "3":token(3)});
  next.saveSessions([...sessions, session("4")]);
  next.scheduleSessionTokenUsageSave(() => ({ ...data["session-token-usage"], sessions: {} }));
  await next.close();
  const last = new GatewayPersistence(directory);
  assert.deepEqual(last.loadSessions(), [...sessions,session("4")]);
  assert.deepEqual(last.loadSessionTokenUsage()?.sessions,{});
  await last.close();
});

test("损坏文件单独降级，运行日志和通知独立迁移，同源恢复快照可重读", async t => {
  const {directory, file, data} = fixture(t);
  for (const key of files.slice(0,3)) fs.writeFileSync(file(key), "{broken");
  const p = new GatewayPersistence(directory);
  assert.deepEqual(load(p), { sessions: [], "session-token-usage": undefined, "schedule-runs": [],
    "notification-outbox": data["notification-outbox"] });
  p.saveSessions([session("new")]);
  p.saveSessionTokenUsage(data["session-token-usage"]);
  p.saveScheduleRuns([run("new")]);
  p.saveNotificationOutbox([]);
  await p.close();
  const next = new GatewayPersistence(directory);
  assert.deepEqual(load(next), { sessions: [session("new")], "session-token-usage": data["session-token-usage"],
    "schedule-runs": [run("new")], "notification-outbox": [] });
  for (const key of files.slice(0,3)) {
    assert.equal(fs.readFileSync(file(key),"utf8"),"{broken");
    assert.equal(fs.readFileSync(file(key)+".pre-sqlite-backup","utf8"),"{broken");
  }
  await next.close();
});

test("触发器注入总量不守恒与重复 ID，回滚数据和标记，原文件不变", async t => {
  const {directory,file,db,data} = fixture(t);
  const conn = new DatabaseSync(db("usage-ledger"));
  conn.exec(`CREATE TABLE session_token_snapshots(session_id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);
    CREATE TRIGGER mismatch AFTER INSERT ON session_token_snapshots BEGIN
    UPDATE session_token_snapshots SET payload_json=json_set(payload_json,'$.totalTokens',99); END;`);
  conn.close();
  for (const key of ["sessions","schedule-runs","notification-outbox"] as const)
    fs.writeFileSync(file(key),JSON.stringify([data[key][0],data[key][0]]));
  const p = new GatewayPersistence(directory);
  assert.deepEqual(p.loadSessionTokenUsage(),data["session-token-usage"]);
  p.loadSessions(); p.loadScheduleRuns(); p.loadNotificationOutbox();
  await p.close();
  for (const [name,table] of [["sessions","sessions_meta"],["schedules","schedules_meta"],["usage-ledger","usage_meta"]]) {
    const check = new DatabaseSync(db(name));
    assert.equal(check.prepare(`SELECT count(*) n FROM ${table} WHERE key LIKE '%_migrated_at'`).get()?.n,0);
    if (name==="usage-ledger") assert.equal(check.prepare("SELECT count(*) n FROM session_token_snapshots").get()?.n,0);
    check.close();
  }
});

test("2000 会话、2000 Token 快照、1000 调度日志增量基准", async t => {
  const {directory} = fixture(t,2000);
  const start = performance.now();
  const p = new GatewayPersistence(directory);
  load(p);
  const migration = performance.now()-start;
  await p.close();
  const reopen = performance.now();
  const next = new GatewayPersistence(directory);
  const data = load(next);
  const reload = performance.now()-reopen;
  assert.equal(data.sessions.length,2000);
  assert.equal(data["schedule-runs"].length,1000);
  assert.equal(Object.keys(data["session-token-usage"]!.sessions).length,2000);
  const durations: number[][] = [[],[],[],[]];
  for (let i=0; i<101; i++) {
    const begin = performance.now();
    data.sessions[0].title = String(i);
    next.saveSessions(data.sessions);
    await next.flushSessions();
    const a = performance.now();
    const snapshots = next.openUsageLedger().tokens();
    snapshots.change("0",token(i),now);
    snapshots.flush();
    const b = performance.now();
    data["schedule-runs"][0].resultSummary = String(i);
    next.saveScheduleRuns(data["schedule-runs"]);
    const c = performance.now();
    [a-begin,b-a,c-b,c-begin].forEach((ms,j) => durations[j].push(ms));
  }
  await next.close();
  t.diagnostic(JSON.stringify({migration,reload,p95:durations.map(costs=>costs.sort((a,b)=>a-b)[95])}));
});

test("同库用量账本损坏不影响 Token 表独立迁移，关停异常仍刷盘", async t => {
  const { createGatewayShutdownTask } = await import("./gateway-shutdown.js");
  const { directory, file, data } = fixture(t);
  fs.writeFileSync(file("usage-ledger"), "{broken");
  const p = new GatewayPersistence(directory);
  assert.deepEqual(p.loadSessionTokenUsage(), data["session-token-usage"]);
  p.openUsageLedger().tokens().change("0", token(88), now);
  p.saveSessions([session("new")]);
  await assert.rejects(createGatewayShutdownTask({
    stopRelay: async () => {}, stopBackgroundWorkers: () => {}, stopChannelPlugins: async () => {},
    flushSessions: async () => { throw new Error("shutdown_failure"); },
    closePersistence: () => p.close(),
  })(), /shutdown_failure/);
  assert.ok(fs.existsSync(file("session-token-usage")+".pre-sqlite-backup"));
  const next = new GatewayPersistence(directory);
  assert.equal(next.loadSessionTokenUsage()?.sessions["0"].totalTokens, 88);
  assert.deepEqual(next.loadSessions(), [session("new")]);
  await next.close();
});
