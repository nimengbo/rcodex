import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { writeJsonFileAtomic } from "./atomic-json-file.js";

export function openGatewaySqlite(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw new Error("unsafe_ledger_file");
    fs.fchmodSync(fd, 0o600);
  } finally { fs.closeSync(fd); }
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY;");
    if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "wal") throw new Error("sqlite_wal_unavailable");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function runSqliteTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = run();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function readOptional(file: string) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isFile()) throw new Error("unsafe_ledger_source");
  return fs.readFileSync(file);
}

export function backupJsonBeforeMigration(file: string, bytes: Buffer | undefined = readOptional(file)) {
  if (!bytes) return "";
  const dest = file + ".pre-sqlite-backup";
  if (!fs.existsSync(dest)) {
    const tmp = dest + "." + randomUUID();
    try {
      fs.writeFileSync(tmp, bytes, { mode: 0o600, flag: "wx", flush: true });
      fs.linkSync(tmp, dest);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  if (!fs.lstatSync(dest).isFile() || !fs.readFileSync(dest).equals(bytes))
    throw new Error("ledger_backup_mismatch");
  return createHash("sha256").update(bytes).digest("hex");
}

export function closeGatewaySqlite(db: DatabaseSync) {
  try {
    const result = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    if (result?.busy) console.warn("[sqlite] 仍有活动读者，保留 WAL");
  } finally { db.close(); }
}

export function tryOpenGatewaySqlite(file: string) {
  try { return openGatewaySqlite(file); }
  catch (error) {
    console.warn("[sqlite] 无法打开", path.basename(file), (error as NodeJS.ErrnoException).code);
    return undefined;
  }
}

// 一个源文件对应一份标记和乐观版本，即使共享同一库也相互独立。
export class JsonMigration<T> {
  private revision = 0;
  private fallback?: string;
  private readonly marker: string;
  constructor(private db: DatabaseSync | undefined, private file: string,
    private meta: "usage_meta" | "sessions_meta" | "schedules_meta", private name: string) {
    this.marker = name + "_migrated_at";
  }

  private get(db: DatabaseSync, key: string) {
    return db.prepare(`SELECT value FROM ${this.meta} WHERE key=?`).get(key)?.value;
  }

  private set(db: DatabaseSync, key: string, value: string) {
    db.prepare(`INSERT OR REPLACE INTO ${this.meta} VALUES(?,?)`).run(key, value);
  }

  load(schema: string, empty: T, decode: (value: unknown) => T,
    seed: (db: DatabaseSync, data: T) => void, read: (db: DatabaseSync) => T): T {
    const db = this.db;
    let migrated = false;
    const source = (backup: boolean) => {
      const bytes = readOptional(this.file);
      const hash = bytes ? createHash("sha256").update(bytes).digest("hex") : "";
      this.fallback = this.file + "." + (hash || "empty") + ".recovery.json";
      if (backup) backupJsonBeforeMigration(this.file, bytes);
      const recovery = readOptional(this.fallback);
      const parse = (data: Buffer) => decode(JSON.parse(data.toString("utf8")));
      return { hash, initial: bytes && (backup || !recovery) ? parse(bytes) : empty,
        resumed: recovery ? parse(recovery) : undefined };
    };
    try {
      if (!db) throw new Error("database_unavailable");
      db.exec(`CREATE TABLE IF NOT EXISTS ${this.meta}(key TEXT PRIMARY KEY,value TEXT NOT NULL)`);
      return runSqliteTransaction(db, () => {
        migrated = !!this.get(db, this.marker);
        if (migrated) {
          this.revision = Number(this.get(db, this.name + "_revision") ?? 0);
          return read(db);
        }
        db.exec(schema);
        const { hash, initial, resumed } = source(true);
        if (resumed !== undefined) db.exec("SAVEPOINT verify_original");
        seed(db, initial);
        if (resumed !== undefined) {
          db.exec("ROLLBACK TO verify_original; RELEASE verify_original");
          seed(db, resumed);
        }
        this.set(db, this.name + "_json_sha256", hash);
        this.set(db, this.marker, new Date().toISOString());
        return resumed ?? initial;
      });
    } catch (error) {
      // 已切库后不能重放旧运行日志和待发通知。
      if (migrated) throw error;
      this.db = undefined;
      console.warn("[sqlite] 迁移失败，保留原件并使用隔离恢复文件", this.name,
        (error as NodeJS.ErrnoException).code ?? "invalid_snapshot");
      try {
        const { initial, resumed } = source(false);
        return resumed ?? initial;
      } catch {
        if (!this.fallback || fs.existsSync(this.fallback)) this.fallback = this.file + "." + randomUUID() + ".recovery.json";
        return empty;
      }
    }
  }

  write(save: (db: DatabaseSync) => void, fallback: () => T) {
    const db = this.db;
    if (!db) {
      writeJsonFileAtomic(this.fallback!, fallback(), { compact: true,
        writeFileSync: (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: "wx" }) });
      return;
    }
    const key = this.name + "_revision";
    runSqliteTransaction(db, () => {
      if (Number(this.get(db, key) ?? 0) !== this.revision) throw new Error("sqlite_writer_conflict");
      save(db);
      this.set(db, key, String(this.revision + 1));
    });
    this.revision++;
  }
}

// 单线程同步事务，写失败保留最新 getter，显式 flush 向关闭流程报告错误。
export class DeferredSqliteWrite<T> {
  private timer?: NodeJS.Timeout;
  private pending?: () => T;
  constructor(private interval: number, private write: (value: T) => void) {}
  markDirty(get: () => T) {
    this.pending = get;
    this.timer ??= setTimeout(() => {
      try { this.flush(); }
      catch (error) {
        console.warn("[sqlite] 延迟写入失败，等待重试", (error as NodeJS.ErrnoException).code);
        if (this.pending) this.timer = setTimeout(() => this.markDirtyAfterFailure(), 2000).unref();
      }
    }, this.interval).unref();
  }
  private markDirtyAfterFailure() {
    this.timer = undefined;
    if (this.pending) this.markDirty(this.pending);
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.pending) return;
    this.write(this.pending());
    this.pending = undefined;
  }
}
