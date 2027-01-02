import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { SessionTokenUsageSnapshot as Token, SessionTokenUsageStoreSnapshot as Snapshot } from "./session-token-usage.js";
import { DeferredSqliteWrite, JsonMigration } from "./sqlite-json-migration.js";

const schema = `CREATE TABLE IF NOT EXISTS session_token_snapshots(
  session_id TEXT PRIMARY KEY, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL)`;
const upsert = `INSERT INTO session_token_snapshots VALUES(?,?,?)
  ON CONFLICT(session_id) DO UPDATE SET updated_at=excluded.updated_at,payload_json=excluded.payload_json`;

function decode(value: unknown): Snapshot {
  const snapshot = value as Snapshot;
  if (snapshot?.version !== 1 || !snapshot.sessions || typeof snapshot.sessions !== "object" ||
      Array.isArray(snapshot.sessions)) throw new Error("invalid_token_snapshot");
  for (const [id, token] of Object.entries(snapshot.sessions)) {
    if (!id || !Number.isSafeInteger(token?.totalTokens) || token.totalTokens < 0) throw new Error("invalid_token_count");
  }
  return snapshot;
}

function saveTime(db: DatabaseSync, time?: string) {
  db.prepare("INSERT OR REPLACE INTO usage_meta VALUES('session_token_updated_at',?)").run(time ?? "");
}

function seed(db: DatabaseSync, snapshot?: Snapshot) {
  const insert = db.prepare(upsert);
  const rows = Object.entries(snapshot?.sessions ?? {});
  let expected = 0;
  for (const [id, token] of rows) {
    expected += token.totalTokens;
    insert.run(id, token.updatedAt ?? "", JSON.stringify(token));
  }
  const stats = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(json_extract(payload_json,'$.totalTokens')),0) total
    FROM session_token_snapshots`).get();
  if (stats?.n !== rows.length || stats.total !== expected) throw new Error("token_migration_mismatch");
  if (snapshot) saveTime(db, snapshot.updatedAt);
}

function read(db: DatabaseSync): Snapshot | undefined {
  const time = db.prepare("SELECT value FROM usage_meta WHERE key='session_token_updated_at'").get()?.value;
  if (time === undefined) return;
  const rows = db.prepare("SELECT session_id,payload_json FROM session_token_snapshots").iterate();
  return { version: 1, ...(time ? { updatedAt: String(time) } : {}),
    sessions: Object.fromEntries(Array.from(rows, r => [String(r.session_id), JSON.parse(String(r.payload_json))])) };
}

export class SessionTokenSqlite {
  private migration: JsonMigration<Snapshot | undefined>;
  private current?: Snapshot;
  private dirty = new Map<string, Token | undefined>();
  private latest?: string;
  private full?: () => Snapshot;
  private writer: DeferredSqliteWrite<void>;

  constructor(directory: string, db: DatabaseSync | undefined, interval: number) {
    this.migration = new JsonMigration(db, path.join(directory, "session-token-usage.json"), "usage_meta", "session_token");
    this.current = this.migration.load(schema, undefined, decode, seed, read);
    this.latest = this.current?.updatedAt;
    this.writer = new DeferredSqliteWrite(interval, () => this.commit());
  }

  load() { return structuredClone(this.current); }
  flush() { this.writer.flush(); }

  schedule(get: () => Snapshot) {
    this.full = get;
    this.dirty.clear();
    this.writer.markDirty(() => undefined);
  }

  change(id: string, token: Token | undefined, time?: string) {
    this.dirty.set(id, token);
    this.latest = time;
    this.writer.markDirty(() => undefined);
  }

  private commit() {
    const complete = this.full?.();
    const changes = new Map<string, Token | undefined>();
    const previous = this.current?.sessions ?? {};
    if (complete) {
      for (const [id, token] of Object.entries(complete.sessions)) {
        if (!Object.hasOwn(previous,id) || !isDeepStrictEqual(previous[id], token)) changes.set(id, token);
      }
      for (const id of Object.keys(previous)) if (!Object.hasOwn(complete.sessions,id)) changes.set(id, undefined);
    }
    for (const [id, token] of this.dirty) changes.set(id, token);
    const updatedAt = complete && !this.dirty.size ? complete.updatedAt : this.latest;
    const apply = (sessions: Snapshot["sessions"]): Snapshot => {
      for (const [id, token] of changes) {
        if (token) Object.defineProperty(sessions, id, { value: structuredClone(token), writable: true, configurable: true, enumerable: true });
        else delete sessions[id];
      }
      return { version: 1, sessions, ...(updatedAt !== undefined ? { updatedAt } : {}) };
    };
    if (changes.size || !this.current || updatedAt !== this.current.updatedAt) {
      this.migration.write(db => {
        const put = db.prepare(upsert);
        const del = db.prepare("DELETE FROM session_token_snapshots WHERE session_id=?");
        for (const [id, token] of changes) {
          if (token) put.run(id, token.updatedAt ?? "", JSON.stringify(token));
          else del.run(id);
        }
        saveTime(db, updatedAt);
      }, () => apply({ ...previous }));
      this.current = apply(previous);
    }
    this.full = undefined;
    this.dirty.clear();
  }
}
