import { isDeepStrictEqual } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import { JsonMigration } from "./sqlite-json-migration.js";

type Row = { id: string };
type Spec<T> = {
  table: "sessions" | "schedule_runs" | "notification_outbox";
  key: "session_id" | "run_id" | "entry_id";
  fields: Record<string, keyof T>;
  time: string;
};

function validate<T extends Row>(rows: unknown): T[] {
  if (!Array.isArray(rows) || rows.some(r => typeof r?.id !== "string" || !r.id))
    throw new Error("invalid_rows");
  return rows;
}

// 下游依赖数组顺序。删除保留序号空隙，重排仅更新必要的排序键。
export class SqliteOrderedRows<T extends Row> {
  private rows = new Map<string, { value: T; position: number }>();
  private sql: string;
  private duplicateSource?: T[];
  constructor(private migration: JsonMigration<T[]>, private spec: Spec<T>) {
    const { table, key, fields, time } = spec;
    const columns = Object.keys(fields);
    const schema = `CREATE TABLE IF NOT EXISTS ${table}(
      ${key} TEXT PRIMARY KEY, position INTEGER NOT NULL, payload_json TEXT NOT NULL,
      ${columns.map(c => c+" TEXT").join(",")});
      CREATE INDEX IF NOT EXISTS idx_${table}_updated_at ON ${table}(${time});`;
    this.sql = `INSERT INTO ${table}(${key},position,payload_json,${columns.join(",")})
      VALUES(?,?,?,${columns.map(() => "?").join(",")})
      ON CONFLICT(${key}) DO UPDATE SET position=excluded.position,payload_json=excluded.payload_json,
      ${columns.map(c => c+"=excluded."+c).join(",")}`;
    const positions = new Map<string, number>();
    const initial = migration.load(schema, [], validate<T>, (db, rows) => {
      this.put(db, rows.map((value, position) => ({ value, position })));
      if (db.prepare(`SELECT count(*) n FROM ${table}`).get()?.n !== rows.length) throw new Error("row_count_mismatch");
    }, db => validate<T>(db.prepare(`SELECT position,payload_json FROM ${table} ORDER BY position`).all()
      .map(row => {
        const item = JSON.parse(String(row.payload_json));
        positions.set(item.id, Number(row.position));
        return item;
      })));
    initial.forEach((value, position) => this.rows.set(value.id, { value, position: positions.get(value.id) ?? position }));
    if (initial.length !== this.rows.size) this.duplicateSource = initial;
  }

  private put(db: DatabaseSync, changes: {value: T; position: number}[]) {
    const stmt = db.prepare(this.sql);
    const fields = Object.values(this.spec.fields);
    for (const { value, position } of changes) {
      stmt.run(value.id, position, JSON.stringify(value), ...fields.map(k => value[k] == null ? null : String(value[k])));
    }
  }

  load() { return structuredClone(this.duplicateSource ?? Array.from(this.rows.values(), r => r.value)); }

  save(values: T[]) {
    validate<T>(values);
    const next = new Map<string, {value: T; position: number}>();
    const changed: {value: T; position: number}[] = [];
    const moved: [string, number][] = [];
    let position = -1;
    for (const value of values) {
      if (next.has(value.id)) throw new Error("duplicate_snapshot_id");
      const old = this.rows.get(value.id);
      position = Math.max(position + 1, old?.position ?? 0);
      if (old && isDeepStrictEqual(old.value, value)) {
        if (old.position !== position) moved.push([value.id, position]);
        next.set(value.id, { value: old.value, position });
      } else {
        const row = { value: structuredClone(value), position };
        changed.push(row);
        next.set(value.id, row);
      }
    }
    const removed = [...this.rows.keys()].filter(id => !next.has(id));
    if (!this.duplicateSource && !changed.length && !removed.length && !moved.length) return;
    const { table, key } = this.spec;
    this.migration.write(db => {
      const del = db.prepare(`DELETE FROM ${table} WHERE ${key}=?`);
      for (const id of removed) del.run(id);
      const move = db.prepare(`UPDATE ${table} SET position=? WHERE ${key}=?`);
      for (const [id, pos] of moved) move.run(pos, id);
      this.put(db, changed);
    }, () => values);
    this.duplicateSource = undefined;
    this.rows = next;
  }
}
