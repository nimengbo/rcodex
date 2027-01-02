import path from "node:path";
import type { RemoteSession } from "./session.js";
import { closeGatewaySqlite, JsonMigration, tryOpenGatewaySqlite } from "./sqlite-json-migration.js";
import { SqliteOrderedRows } from "./sqlite-ordered-rows.js";

export class SessionsSqlite {
  private readonly db;
  readonly rows: SqliteOrderedRows<RemoteSession>;
  constructor(directory: string) {
    this.db = tryOpenGatewaySqlite(path.join(directory, "sessions.sqlite"));
    try {
      this.rows = new SqliteOrderedRows<RemoteSession>(
        new JsonMigration(this.db, path.join(directory, "sessions.json"), "sessions_meta", "sessions"),
        { table: "sessions", key: "session_id", time: "last_updated_at", fields: {
          status: "status", provider: "provider", workspace_path: "workspacePath",
          created_at: "createdAt", last_updated_at: "lastUpdatedAt",
        } });
    } catch (error) {
      this.db?.close();
      throw error;
    }
  }
  close() { if (this.db) closeGatewaySqlite(this.db); }
}
