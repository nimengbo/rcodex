import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { UsageLedgerSqlite } from "./usage-ledger-sqlite.js";
import { UsageLedgerStore, type UsageLedgerSnapshot } from "./usage-ledger.js";
import { GatewayPersistence } from "./persistence.js";

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.resolve(".test-usage-db-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "usage-ledger.json");
  const db = path.join(dir, "usage-ledger.sqlite");
  const query = (sql: string) => {
    const conn = new DatabaseSync(db);
    try { return conn.prepare(sql).all().map(row => ({ ...row })); }
    finally { conn.close(); }
  };
  return { dir, file, db, query, backup: file + ".pre-sqlite-backup" };
}

const hour = (day: number, h = 12) => new Date(2026, 0, day, h).toISOString();
function add(store: UsageLedgerStore, day: number, h = 12, model = "mock") {
  store.recordLightweightUsage({ channel: "ai-draft", model, timestamp: hour(day,h),
    usage: { inputTokens: 10, cachedInputTokens: 3, outputTokens: 4, reasoningOutputTokens: 1 } });
}

test("迁移保留旧桶、缓存、明细与轻量元数据，备份逐字节一致且二次启动不读原件", t => {
  const { dir, file, backup, db, query } = fixture(t);
  const seed = new UsageLedgerStore();
  add(seed, 1); add(seed, 52);
  const snap = seed.toSnapshot();
  snap.hourlyBuckets[hour(51)] = 0;
  snap.rawHourlyBuckets![hour(50)] = 123;
  snap.hourlyCacheBuckets = { [hour(49)]: { inputTokens: 16, cachedInputTokens: 7 } };
  const bytes = JSON.stringify(snap, null, 2);
  fs.writeFileSync(file, bytes);
  const first = new UsageLedgerSqlite(dir);
  assert.ok(first.active);
  assert.deepEqual(first.store.toSnapshot(), snap);
  first.close();
  assert.equal(fs.readFileSync(backup, "utf8"), bytes);
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
  assert.equal(fs.statSync(db).mode & 0o777, 0o600);
  assert.equal(query("PRAGMA journal_mode")[0].journal_mode, "wal");
  assert.equal(query("SELECT value FROM usage_meta WHERE key='migrated_json_sha256'")[0].value,
    createHash("sha256").update(bytes).digest("hex"));
  fs.writeFileSync(file, "unreadable");
  const next = new UsageLedgerSqlite(dir);
  assert.ok(next.active);
  assert.deepEqual(next.store.toSnapshot(), snap);
  next.close();
  assert.equal(fs.readFileSync(backup, "utf8"), bytes);
});

test("损坏 JSON 和校验不守恒都回滚，不写入迁移标记或覆盖原件", t => {
  for (const bytes of ["{broken", JSON.stringify({ version: 1, sessions: {}, hourlyBuckets: { [hour(1)]: -1 } })]) {
    const { dir, file, backup, query } = fixture(t);
    fs.writeFileSync(file, bytes);
    const ledger = new UsageLedgerSqlite(dir);
    assert.equal(ledger.active, false);
    add(ledger.store, 2);
    ledger.close();
    for (const name of ["usage_meta","usage_sessions","usage_buckets","usage_bucket_sessions","usage_daily_archive"])
      assert.deepEqual(query("SELECT * FROM " + name), []);
    for (const name of [file, backup]) assert.equal(fs.readFileSync(name, "utf8"), bytes);
  }
});

test("热路径只写脏行，失败重试、跨日压缩和关停刷盘全部守恒", async t => {
  const { dir, file, db, query } = fixture(t);
  const persistence = new GatewayPersistence(dir);
  const ledger = persistence.openUsageLedger();
  add(ledger.store, 1); add(ledger.store, 1, 13);
  add(ledger.store, 1, 13, "other");
  ledger.schedule();
  await persistence.flushUsageSnapshots();
  const conn = new DatabaseSync(db);
  conn.exec(`CREATE TRIGGER forbid_old BEFORE INSERT ON usage_sessions WHEN NEW.session_id LIKE '%other'
    BEGIN SELECT RAISE(ABORT,'unchanged'); END;
    CREATE TRIGGER fail_once BEFORE INSERT ON usage_buckets BEGIN SELECT RAISE(ABORT,'injected'); END;`);
  add(ledger.store, 1);
  assert.throws(() => ledger.flush(), /injected/);
  assert.equal(query("SELECT raw_tokens FROM usage_daily_archive")[0].raw_tokens, 42);
  conn.exec("DROP TRIGGER fail_once");
  ledger.flush();
  conn.close();
  add(ledger.store, 1, 14);
  add(ledger.store, 45);
  const before = ledger.store.toSnapshot();
  persistence.closeUsageLedger();
  assert.equal(fs.existsSync(file), false);
  const next = new UsageLedgerSqlite(dir);
  assert.deepEqual(next.store.toSnapshot(), before);
  assert.equal(Object.keys(before.hourlyBuckets).length, 2);
  assert.deepEqual(query("SELECT effective_tokens,raw_tokens,session_count,turn_count FROM usage_daily_archive ORDER BY day_key"),
    [{ effective_tokens: 55, raw_tokens: 70, session_count: 2, turn_count: 5 },
      { effective_tokens: 11, raw_tokens: 14, session_count: 1, turn_count: 1 }]);
  assert.equal(query("SELECT SUM(raw_tokens) n FROM usage_buckets")[0].n, 84);
  next.close();
});

test("三年日账本和 2000 会话的迁移、重启与增量事务基准", t => {
  const { dir, file, query } = fixture(t);
  const seed: UsageLedgerSnapshot = { version: 3, sessions: {}, hourlyBuckets: {}, rawHourlyBuckets: {}, detailedHourlyBuckets: {} };
  for (let i=0; i<2000; i++) {
    const id = "s-" + i;
    const key = hour(1 + i % 1095, 0);
    seed.sessions[id] = { sessionId: id, totalTokens: 1, lastTokens: 1, rawTotalTokens: 1, rawLastTokens: 1, updatedAt: key };
    seed.hourlyBuckets[key] = seed.rawHourlyBuckets![key] = (seed.hourlyBuckets[key] ?? 0) + 1;
    (seed.detailedHourlyBuckets![key] ??= {})[id] = {
      totalTokens: 1, inputTokens: 1, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, turnCount: 1 };
  }
  fs.writeFileSync(file, JSON.stringify(seed));
  const start = performance.now();
  const initial = new UsageLedgerSqlite(dir);
  assert.ok(initial.active);
  const migrated = performance.now() - start;
  initial.close();
  const restart = performance.now();
  const current = new UsageLedgerSqlite(dir);
  assert.ok(current.active);
  const loaded = performance.now() - restart;
  const costs: number[] = [];
  for (let i=0; i<101; i++) {
    add(current.store, 1095);
    const begin = performance.now();
    current.flush();
    costs.push(performance.now() - begin);
  }
  current.close();
  costs.sort((a,b) => a-b);
  t.diagnostic(JSON.stringify({ migrated, loaded, p50: costs[50], p95: costs[95] }));
  assert.equal(query("SELECT count(*) n FROM usage_daily_archive")[0].n, 1095);
  assert.equal(query("SELECT sum(raw_tokens) n FROM usage_daily_archive")[0].n, 2000 + 14*101);
});

test("备份冲突不覆盖，使用同源恢复文件接续降级期间新增用量", t => {
  const { dir, file, backup, query } = fixture(t);
  const source = new UsageLedgerStore();
  add(source, 1);
  const bytes = JSON.stringify(source.toSnapshot());
  fs.writeFileSync(file, bytes);
  fs.writeFileSync(backup, "previous");
  const degraded = new UsageLedgerSqlite(dir);
  assert.equal(degraded.active, false);
  assert.deepEqual(degraded.store.toSnapshot(), source.toSnapshot());
  add(degraded.store, 2);
  degraded.close();
  assert.equal(fs.readFileSync(backup,"utf8"), "previous");
  fs.renameSync(backup, backup + ".saved");
  const resumed = new UsageLedgerSqlite(dir);
  assert.ok(resumed.active);
  assert.deepEqual(resumed.store.toSnapshot(), degraded.store.toSnapshot());
  resumed.close();
  assert.equal(query("SELECT sum(raw_tokens) n FROM usage_daily_archive")[0].n, 28);
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
});

test("并发旧写入者不得覆盖最新已提交的桶", t => {
  const { dir, query } = fixture(t);
  const first = new UsageLedgerSqlite(dir);
  const stale = new UsageLedgerSqlite(dir);
  add(first.store, 1);
  first.flush();
  add(stale.store, 2);
  assert.throws(() => stale.close(), /ledger_writer_conflict/);
  first.close();
  assert.equal(query("SELECT sum(raw_tokens) n FROM usage_daily_archive")[0].n, 14);
});

test("真实会话及跨小时缓存、同日去重、定时节流和仅恢复会话均可重载", async t => {
  const { dir, query } = fixture(t);
  const ledger = new UsageLedgerSqlite(dir, 5);
  for (const h of [10, 11]) {
    const last = { inputTokens: 30, cachedInputTokens: 20, outputTokens: 10, totalTokens: 40 };
    ledger.store.recordTimelineEntry({ message: { type: "session-output", timestamp: hour(2,h), sessionId: "chat",
      payload: { sessionId: "chat", stream: "event", eventType: "thread/tokenUsage/updated",
        jsonPayload: { tokenUsage: { mode: "delta", last, total: last } } } } });
    ledger.schedule();
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.deepEqual(query("SELECT raw_tokens,effective_tokens,session_count,cached_input_tokens FROM usage_daily_archive"),
    [{ raw_tokens: 80, effective_tokens: 40, session_count: 1, cached_input_tokens: 40 }]);
  ledger.store.recoverFromSessionTokenUsage({ version: 1, sessions: { extra: {
    updatedAt: hour(4), totalTokens: 10, totalInputTokens: 10, totalOutputTokens: 0, totalCachedInputTokens: 0,
    totalReasoningOutputTokens: 0, lastTokens: 10, lastInputTokens: 10, lastCachedInputTokens: 0,
    lastOutputTokens: 0, lastReasoningOutputTokens: 0, lastEventTokens: 10, modelContextWindow: 100, isDeltaMode: true,
  } } });
  ledger.close();
  const next = new UsageLedgerSqlite(dir);
  assert.deepEqual(next.store.toSnapshot(), ledger.store.toSnapshot());
  next.close();
});
