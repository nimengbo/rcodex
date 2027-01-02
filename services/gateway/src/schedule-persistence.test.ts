import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { NotificationChannel } from "./notification.js";
import { GatewayPersistence } from "./persistence.js";
import type {
  ScheduleDefinition,
  ScheduleDraft,
  ScheduleRun,
} from "./schedule.js";

const NOW = "2026-08-23T00:00:00.000Z";

async function withTemporaryDirectory(
  callback: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-schedule-"));
  try {
    await callback(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("GatewayPersistence 分文件保存调度数据", async () => {
  await withTemporaryDirectory(async (directory) => {
    const persistence = new GatewayPersistence(directory);
    const schedule: ScheduleDefinition = {
      id: "schedule-1",
      version: 1,
      name: "新闻",
      description: "",
      executionMode: "assistant",
      trigger: {
        type: "cron",
        expression: "0 8 * * *",
        timezone: "Asia/Shanghai",
      },
      prompt: "搜索新闻",
      notificationChannelIds: ["channel-1"],
      notifyOnFailure: true,
      notificationSummaryMaxChars: 800,
      status: "active",
      maxRuntimeSeconds: 900,
      maxHeartbeatWaitSeconds: 600,
      maxConsecutiveFailures: 3,
      consecutiveFailures: 0,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const draft: ScheduleDraft = {
      id: "draft-1",
      operation: "create",
      sourceSessionId: "session-1",
      status: "pending",
      confirmationTokenHash: "hash",
      createdAt: NOW,
      expiresAt: "2026-08-23T00:30:00.000Z",
    };
    const run: ScheduleRun = {
      id: "run-1",
      scheduleId: "schedule-1",
      plannedAt: NOW,
      status: "queued",
      createdAt: NOW,
      updatedAt: NOW,
    };

    persistence.saveSchedules([schedule]);
    persistence.saveScheduleDrafts([draft]);
    persistence.saveScheduleRuns([run]);
    persistence.saveNotificationOutbox([]);

    assert.deepEqual(persistence.loadSchedules(), [schedule]);
    assert.deepEqual(persistence.loadScheduleDrafts(), [draft]);
    assert.deepEqual(persistence.loadScheduleRuns(), [run]);
    assert.deepEqual(persistence.loadNotificationOutbox(), []);
    await persistence.flushPendingWrites();
    assert.ok(fs.existsSync(path.join(directory, "schedules.json")));
    await persistence.close();
    assert.ok(fs.existsSync(path.join(directory, "schedules.sqlite")));
    assert.ok(!fs.existsSync(path.join(directory, "schedule-runs.json")));
  });
});

test("通知渠道文件使用 0600 且损坏时降级为空", async () => {
  await withTemporaryDirectory(async (directory) => {
    const persistence = new GatewayPersistence(directory);
    const channel: NotificationChannel = {
      id: "channel-1",
      type: "ilink",
      name: "微信通知",
      enabled: true,
      status: "connected",
      accountId: "account-1",
      token: "secret-token",
      createdAt: NOW,
      updatedAt: NOW,
    };

    persistence.saveNotificationChannels([channel]);
    await persistence.flushPendingWrites();
    const filePath = path.join(directory, "notification-channels.json");
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    assert.deepEqual(persistence.loadNotificationChannels(), [channel]);

    fs.writeFileSync(filePath, "{broken", "utf-8");
    assert.deepEqual(persistence.loadNotificationChannels(), []);
  });
});
