import path from "node:path";
import type { ScheduleRun } from "./schedule.js";
import type { NotificationOutboxEntry } from "./notification.js";
import { closeGatewaySqlite, JsonMigration, tryOpenGatewaySqlite } from "./sqlite-json-migration.js";
import { SqliteOrderedRows } from "./sqlite-ordered-rows.js";

export class SchedulesSqlite {
  private readonly db;
  readonly runs: SqliteOrderedRows<ScheduleRun>;
  readonly outbox: SqliteOrderedRows<NotificationOutboxEntry>;

  constructor(directory: string) {
    this.db = tryOpenGatewaySqlite(path.join(directory, "schedules.sqlite"));
    const fields = { status: "status", created_at: "createdAt", updated_at: "updatedAt" } as const;
    try {
      this.runs = new SqliteOrderedRows<ScheduleRun>(
        new JsonMigration(this.db, path.join(directory, "schedule-runs.json"), "schedules_meta", "schedule_runs"),
        { table: "schedule_runs", key: "run_id", time: "updated_at", fields: { ...fields, schedule_id: "scheduleId" } });
      this.outbox = new SqliteOrderedRows<NotificationOutboxEntry>(
        new JsonMigration(this.db, path.join(directory, "notification-outbox.json"), "schedules_meta", "notification_outbox"),
        { table: "notification_outbox", key: "entry_id", time: "updated_at", fields });
    } catch (error) {
      this.db?.close();
      throw error;
    }
  }
  close() { if (this.db) closeGatewaySqlite(this.db); }
}
