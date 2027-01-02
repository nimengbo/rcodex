import { SessionTokenSqlite } from "./session-token-sqlite.js";
import fs from "node:fs";
import { openGatewaySqlite, closeGatewaySqlite, runSqliteTransaction, readOptional, backupJsonBeforeMigration, tryOpenGatewaySqlite } from "./sqlite-json-migration.js";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { LedgerChanges, ledgerDay, type LedgerMaps } from "./usage-ledger-changes.js";
import { USAGE_LEDGER_HOURLY_RETENTION_DAYS, UsageLedgerStore, type UsageLedgerSnapshot } from "./usage-ledger.js";
import { writeJsonFileAtomic } from "./atomic-json-file.js";

const schema = `
CREATE TABLE IF NOT EXISTS usage_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_sessions (
  session_id TEXT PRIMARY KEY,
  total_tokens INTEGER NOT NULL,
  last_tokens INTEGER NOT NULL,
  raw_total_tokens INTEGER NOT NULL,
  raw_last_tokens INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  meta_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_usage_sessions_updated_at ON usage_sessions(updated_at);

CREATE TABLE IF NOT EXISTS usage_buckets (
  bucket_key TEXT PRIMARY KEY,
  presence INTEGER NOT NULL,
  day_key TEXT NOT NULL,
  granularity TEXT NOT NULL CHECK (granularity IN ('hour', 'day')),
  effective_tokens INTEGER NOT NULL,
  raw_tokens INTEGER NOT NULL,
  cache_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_cached_input_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_usage_buckets_granularity ON usage_buckets(granularity, bucket_key);

CREATE TABLE IF NOT EXISTS usage_bucket_sessions (
  bucket_key TEXT NOT NULL,
  day_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  total_tokens INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  cached_input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  reasoning_output_tokens INTEGER NOT NULL,
  turn_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_key, session_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_usage_day_session ON usage_bucket_sessions(day_key,session_id);
CREATE TABLE IF NOT EXISTS usage_daily_archive (
  day_key TEXT PRIMARY KEY,
  effective_tokens INTEGER NOT NULL,
  raw_tokens INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_output_tokens INTEGER NOT NULL DEFAULT 0,
  session_count INTEGER NOT NULL DEFAULT 0,
  turn_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
`;

// 区分缺失桶与显式零值，保证旧账本的回退逻辑和稀疏快照不变。
const EFFECTIVE = 1, RAW = 2, CACHE = 4, DETAILS = 8;
function meta(db: DatabaseSync, key: string) {
  return db.prepare("SELECT value FROM usage_meta WHERE key=?").get(key)?.value as string | undefined;
}

function putMeta(db: DatabaseSync, key: string, value: string) {
  db.prepare("INSERT OR REPLACE INTO usage_meta VALUES (?,?)").run(key, value);
}

function writeRows(db: DatabaseSync, maps: LedgerMaps, changes?: LedgerChanges) {
  const session = db.prepare("INSERT OR REPLACE INTO usage_sessions VALUES (?,?,?,?,?,?,?)");
  const bucket = db.prepare("INSERT OR REPLACE INTO usage_buckets VALUES (?,?,?,?,?,?,?,?)");
  const detail = db.prepare("INSERT OR REPLACE INTO usage_bucket_sessions VALUES (?,?,?,?,?,?,?,?,?)");
  const remove = db.prepare("DELETE FROM usage_buckets WHERE bucket_key=?");
  const removeDetails = db.prepare("DELETE FROM usage_bucket_sessions WHERE bucket_key=?");
  for (const id of changes?.dirtySessionIds ?? maps.sessions.keys()) {
    const s = maps.sessions.get(id)!;
    session.run(id, s.totalTokens, s.lastTokens, s.rawTotalTokens ?? 0, s.rawLastTokens ?? 0,
      s.updatedAt, s.meta ? JSON.stringify(s.meta) : null);
  }
  const keys = changes?.dirtyBucketKeys ?? new Set([...maps.hourlyBuckets.keys(), ...maps.rawHourlyBuckets.keys(),
    ...maps.hourlyCacheBuckets.keys(), ...maps.detailedHourlyBuckets.keys()]);
  // 与内存账本保持一致，迁移时已有的日桶也要带上正确粒度。
  const cutoff = new Date(maps.updatedAt ?? "");
  if (!changes) {
    for (const hour of maps.rawHourlyBuckets.keys()) {
      const time = Date.parse(hour);
      if (!(time <= cutoff.getTime())) cutoff.setTime(time);
    }
  }
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - USAGE_LEDGER_HOURLY_RETENTION_DAYS);
  for (const hour of keys) {
    const day = ledgerDay(hour);
    const cache = maps.hourlyCacheBuckets.get(hour);
    const details = maps.detailedHourlyBuckets.get(hour);
    const presence = (maps.hourlyBuckets.has(hour) ? EFFECTIVE : 0) | (maps.rawHourlyBuckets.has(hour) ? RAW : 0)
      | (cache ? CACHE : 0) | (details ? DETAILS : 0);
    const replaced = changes?.replaced.has(hour);
    if (replaced) removeDetails.run(hour);
    if (!presence) {
      remove.run(hour);
      continue;
    }
    const daily = replaced || (!changes && Date.parse(hour) < cutoff.getTime());
    bucket.run(hour, presence, day, daily ? "day" : "hour", maps.hourlyBuckets.get(hour) ?? 0,
      maps.rawHourlyBuckets.get(hour) ?? 0, cache?.inputTokens ?? 0, cache?.cachedInputTokens ?? 0);
    if (!details) continue;
    for (const id of (!changes || replaced) ? details.keys() : changes.dirtyDetailedPairs.get(hour) ?? []) {
      const d = details.get(id)!;
      detail.run(hour, day, id, d.totalTokens, d.inputTokens, d.cachedInputTokens, d.outputTokens,
        d.reasoningOutputTokens, d.turnCount ?? 0);
    }
  }
  if (maps.updatedAt) putMeta(db, "updated_at", maps.updatedAt);
}

function rebuildDays(db: DatabaseSync) {
  db.exec(`INSERT INTO usage_daily_archive
    WITH totals AS (SELECT day_key, SUM(effective_tokens) effective, SUM(raw_tokens) raw
      FROM usage_buckets GROUP BY day_key),
    details AS (SELECT day_key, SUM(input_tokens) inputs, SUM(cached_input_tokens) cached,
      SUM(output_tokens) outputs, SUM(reasoning_output_tokens) reasoning,
      COUNT(DISTINCT session_id) sessions, SUM(turn_count) turns FROM usage_bucket_sessions GROUP BY day_key)
    SELECT day_key, effective, raw, IFNULL(inputs,0), IFNULL(cached,0), IFNULL(outputs,0),
      IFNULL(reasoning,0), IFNULL(sessions,0), IFNULL(turns,0), datetime('now')
      FROM totals LEFT JOIN details USING(day_key)`);
}

// 在写入本批明细前查询之前的日内会话归属，避免每次刷盘重新聚合整日。
function incrementDays(db: DatabaseSync, changes: LedgerChanges) {
  const exists = db.prepare("SELECT 1 FROM usage_bucket_sessions WHERE day_key=? AND session_id=? LIMIT 1");
  const add = db.prepare(`INSERT INTO usage_daily_archive VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(day_key) DO UPDATE SET effective_tokens=effective_tokens+excluded.effective_tokens,
      raw_tokens=raw_tokens+excluded.raw_tokens, input_tokens=input_tokens+excluded.input_tokens,
      cached_input_tokens=cached_input_tokens+excluded.cached_input_tokens,
      output_tokens=output_tokens+excluded.output_tokens,
      reasoning_output_tokens=reasoning_output_tokens+excluded.reasoning_output_tokens,
      session_count=session_count+excluded.session_count, turn_count=turn_count+excluded.turn_count,
      updated_at=excluded.updated_at`);
  for (const [day, delta] of changes.dirtyDailyKeys) {
    let count = 0;
    for (const id of delta.ids) if (!exists.get(day, id)) count++;
    add.run(day, delta.effective, delta.totalTokens, delta.inputTokens, delta.cachedInputTokens,
      delta.outputTokens, delta.reasoningOutputTokens, count, delta.turns, new Date().toISOString());
  }
}

function readRows(db: DatabaseSync): UsageLedgerSnapshot {
  const snapshot: UsageLedgerSnapshot = { version: 3, sessions: Object.create(null),
    hourlyBuckets: Object.create(null), rawHourlyBuckets: Object.create(null),
    detailedHourlyBuckets: Object.create(null), hourlyCacheBuckets: Object.create(null),
    updatedAt: meta(db, "updated_at") };
  for (const r of db.prepare("SELECT * FROM usage_sessions").iterate()) {
    const id = String(r.session_id);
    snapshot.sessions[id] = { sessionId: id, updatedAt: String(r.updated_at), totalTokens: Number(r.total_tokens),
      lastTokens: Number(r.last_tokens), rawTotalTokens: Number(r.raw_total_tokens), rawLastTokens: Number(r.raw_last_tokens),
      ...(r.meta_json ? { meta: JSON.parse(String(r.meta_json)) } : {}) };
  }
  for (const r of db.prepare("SELECT * FROM usage_buckets").iterate()) {
    const hour = String(r.bucket_key);
    const flags = Number(r.presence);
    if (flags & EFFECTIVE) snapshot.hourlyBuckets[hour] = Number(r.effective_tokens);
    if (flags & RAW) snapshot.rawHourlyBuckets![hour] = Number(r.raw_tokens);
    if (flags & DETAILS) snapshot.detailedHourlyBuckets![hour] = Object.create(null);
    if (flags & CACHE) snapshot.hourlyCacheBuckets![hour] = {
      inputTokens: Number(r.cache_input_tokens), cachedInputTokens: Number(r.cache_cached_input_tokens) };
  }
  for (const r of db.prepare("SELECT * FROM usage_bucket_sessions").iterate()) {
    snapshot.detailedHourlyBuckets![String(r.bucket_key)]![String(r.session_id)] = {
      totalTokens: Number(r.total_tokens), inputTokens: Number(r.input_tokens), cachedInputTokens: Number(r.cached_input_tokens),
      outputTokens: Number(r.output_tokens), reasoningOutputTokens: Number(r.reasoning_output_tokens), turnCount: Number(r.turn_count) };
  }
  return snapshot;
}

function checkImport(db: DatabaseSync, seed: UsageLedgerSnapshot) {
  const sum = (buckets: Record<string, number> = {}) =>
    Object.values(buckets).reduce((n, v) => n + v, 0);
  const effective = sum(seed.hourlyBuckets);
  const raw = sum(seed.rawHourlyBuckets);
  if (db.prepare("SELECT COUNT(*) n FROM usage_sessions").get()?.n !== Object.keys(seed.sessions).length)
    throw new Error("ledger_session_mismatch");
  for (const table of ["usage_buckets", "usage_daily_archive"]) {
    const row = db.prepare(`SELECT COALESCE(SUM(effective_tokens),0) e, COALESCE(SUM(raw_tokens),0) r FROM ${table}`).get();
    if (row?.e !== effective || row.r !== raw) throw new Error("ledger_token_mismatch");
  }
}

function parseLegacy(bytes: Buffer): UsageLedgerSnapshot {
  const value = JSON.parse(bytes.toString("utf8"));
  if (![1,2,3].includes(value?.version) || !value.sessions || !value.hourlyBuckets)
    throw new Error("invalid_ledger_snapshot");
  for (const rows of [value.sessions, value.hourlyBuckets, value.rawHourlyBuckets, value.detailedHourlyBuckets, value.hourlyCacheBuckets]) {
    if (rows !== undefined && (!rows || typeof rows !== "object" || Array.isArray(rows)))
      throw new Error("invalid_ledger_rows");
  }
  return value;
}

export class UsageLedgerSqlite {
  readonly store: UsageLedgerStore;
  private db?: DatabaseSync;
  private readonly changes = new LedgerChanges();
  private timer?: NodeJS.Timeout;
  private revision = 0;
  private fallback: string;
  private closed = false;

  private tokenRows?: SessionTokenSqlite;
  private tokenDb?: DatabaseSync;
  tokens() {
    if (this.closed) throw new Error("usage_ledger_closed");
    if (this.tokenRows) return this.tokenRows;
    // 账本 JSON 校验失败时，独立的 Token 快照仍可正常使用同一库。
    this.tokenDb = this.db ?? tryOpenGatewaySqlite(path.join(this.directory, "usage-ledger.sqlite"));
    return this.tokenRows = new SessionTokenSqlite(this.directory, this.tokenDb, this.interval);
  }

  constructor(private readonly directory: string, private readonly interval = 2000) {
    const file = path.join(directory, "usage-ledger.json");
    const sqlite = path.join(directory, "usage-ledger.sqlite");
    // 降级快照只与同一份原件配对。原件改变后不静默覆盖或合并不同基线。
    const recoveryPath = (bytes?: Buffer) => sqlite + "." +
      (bytes ? createHash("sha256").update(bytes).digest("hex") : "empty") + ".recovery.json";
    this.fallback = recoveryPath();
    let bytes: Buffer | undefined;
    try {
      const db = this.db = openGatewaySqlite(sqlite);
      db.exec(schema);
      this.store = runSqliteTransaction(db, () => {
        if (meta(db, "migrated_from_json_at")) {
          if (meta(db, "schema_version") !== "1") throw new Error("unsupported_ledger_version");
          this.revision = Number(meta(db, "revision") ?? 0);
          return new UsageLedgerStore(readRows(db), this.changes);
        }
        bytes = readOptional(file);
        this.fallback = recoveryPath(bytes);
        const hash = bytes ? backupJsonBeforeMigration(file, bytes) : "";
        const seed = bytes ? parseLegacy(bytes) : new UsageLedgerStore().toSnapshot();
        const recovery = readOptional(this.fallback);
        if (recovery) db.exec("SAVEPOINT verify_source");
        let store = new UsageLedgerStore(seed, this.changes);
        writeRows(db, store.persistenceView());
        rebuildDays(db);
        checkImport(db, seed);
        if (recovery) {
          // 先独立校验原件，再用含降级期间新增记录的完整快照建库，不能重复累加。
          db.exec("ROLLBACK TO verify_source; RELEASE verify_source");
          const resumed = parseLegacy(recovery);
          store = new UsageLedgerStore(resumed, this.changes);
          writeRows(db, store.persistenceView());
          rebuildDays(db);
          checkImport(db, resumed);
          putMeta(db, "recovered_at", new Date().toISOString());
        }
        putMeta(db, "schema_version", "1");
        putMeta(db, "migrated_from_json_at", new Date().toISOString());
        putMeta(db, "migrated_json_sha256", hash);
        this.changes.clear();
        return store;
      });
    } catch (error) {
      this.db?.close();
      this.db = undefined;
      this.changes.clear();
      console.warn("[usage-ledger] SQLite 初始化失败，保留原件并降级读取 JSON", diagnostic(error));
      let seed: UsageLedgerSnapshot | undefined;
      try {
        bytes ??= readOptional(file);
        this.fallback = recoveryPath(bytes);
        const source = readOptional(this.fallback) ?? bytes;
        if (source) seed = parseLegacy(source);
        this.store = new UsageLedgerStore(seed, this.changes);
      } catch {
        console.warn("[usage-ledger] 原账本或恢复文件损坏，等待人工恢复");
        if (fs.existsSync(this.fallback)) this.fallback += "." + randomUUID();
        this.store = new UsageLedgerStore(undefined, this.changes);
      }
    }
  }

  get active() { return !!this.db; }

  schedule() {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      try { this.flush(); }
      catch (error) {
        console.warn("[usage-ledger] 刷盘失败，保留待写记录", diagnostic(error));
        this.schedule();
      }
    }, this.interval).unref();
  }

  flush() {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.changes.dirtySessionIds.size && !this.changes.dirtyBucketKeys.size) return;
    const db = this.db;
    if (db) {
      runSqliteTransaction(db, () => {
        // 防止两个进程用不同版本的热索引覆盖同一批桶。
        if (Number(meta(db, "revision") ?? 0) !== this.revision) throw new Error("ledger_writer_conflict");
        incrementDays(db, this.changes);
        writeRows(db, this.store.persistenceView(), this.changes);
        putMeta(db, "revision", String(this.revision + 1));
      });
      this.revision++;
    } else {
      writeJsonFileAtomic(this.fallback, this.store.toSnapshot(), {
        compact: true, writeFileSync: (name, data) => fs.writeFileSync(name, data, { mode: 0o600, flag: "wx" }),
      });
    }
    this.changes.clear();
  }

  close() {
    if (this.closed) return;
    try {
      try { this.tokenRows?.flush(); } finally { this.flush(); }
    } finally {
      this.closed = true;
      const db = this.db ?? this.tokenDb;
      if (db) closeGatewaySqlite(db);
      this.db = undefined;
    }
  }
}

function diagnostic(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code;
  return code ?? (error instanceof Error && /^\w+$/.test(error.message) ? error.message : "invalid_data");
}
