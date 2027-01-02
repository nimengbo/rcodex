import { Readable } from "node:stream";
import { handleStorageRoute } from "./storage-governance-route.js";
import type { GatewayHttpRequestContext } from "./routes/gateway-route-context.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { StorageGovernanceService } from "./storage-governance-service.js";
import { CodexRuntimeInstaller } from "./codex-runtime-installer.js";
import { GatewayPersistence } from "./persistence.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import { buildIsolatedSlotEnv } from "./antigravity-env-builder.js";
import type { ScheduleRun } from "./schedule.js";
import type { NotificationOutboxEntry } from "./notification.js";

async function fixture(t: import("node:test").TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "storage-governance-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  await fs.mkdir(dataDir);
  const runtime = new CodexRuntimeInstaller(path.join(root, "plugins", "codex"));
  const service = new StorageGovernanceService({
    dataDir,
    runtimes: [runtime],
    active: (_, key) => key.endsWith("active"),
  });
  return { root, dataDir, service, runtime };
}

test("存储扫描复用、策略持久化、清理互斥及路径保护", async (t) => {
  const { root, dataDir, service } = await fixture(t);
  const outside = path.join(root, ".codex");
  const profiles = path.join(dataDir, "antigravity-profiles");
  await fs.mkdir(outside);
  const backup = path.join(dataDir, "events-backup", "old", "legacy.jsonl");
  await fs.mkdir(path.dirname(backup), { recursive: true });
  await fs.writeFile(backup, "old");
  await fs.utimes(backup, 1, 1);
  await fs.writeFile(path.join(path.dirname(backup), "000000000001.jsonl"), "recent");
  for (const slot of ["acct-active", "acct-idle"]) {
    const dir = path.join(profiles, slot, ".npm", "_cacache");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "x"), "data");
    await fs.symlink(outside, path.join(profiles, slot, ".cache"));
  }
  const scan = service.summary();
  assert.equal(service.summary(true), scan);
  const summary = await scan;
  assert.equal(await service.summary(), summary);
  assert.equal(summary.categories.length, 6);
  assert.equal(summary.reclaimableBytes, 7);
  await assert.rejects(service.patch({ keepPluginVersions: 6 }));
  await service.patch({ keepPluginVersions: 1, compressColdArchives: false });
  assert.equal((await service.summary()).policy.keepPluginVersions, 1);
  const targets = [{ categoryId: "profile_cache" }, { categoryId: "history_backups" }];
  const job = service.cleanup({ mode: "dry_run", targets });
  await assert.rejects(service.cleanup({ mode: "execute", targets }), { status: 409 });
  assert.equal((await job).estimatedBytes, 7);
  assert.equal(await fs.readFile(backup, "utf8"), "old");
  await assert.rejects(
    service.cleanup({ mode: "execute", targets: [{ categoryId: "plugins", itemIds: ["../.codex"] }] }),
  );
  await assert.rejects(service.cleanup({ mode: "execute", targets: [{ categoryId: "botgroup_worktrees" }] }));
  const done = await service.cleanup({ mode: "execute", targets });
  assert.equal(done.deletedCount, 2);
  assert.equal(done.reclaimedBytes, 7);
  await fs.access(outside);
  await fs.access(path.join(profiles, "acct-active", ".npm", "_cacache", "x"));
  assert.equal((await service.summary()).reclaimableBytes, 0);
  assert.equal(
    buildIsolatedSlotEnv(path.join(profiles, "acct-active")).npm_config_cache,
    path.join(dataDir, "shared-caches", "npm"),
  );
});

test("插件切换后保留 current 与最近回滚版，跳过软链和暂存目录", async (t) => {
  const { root, runtime, service } = await fixture(t);
  const versions = path.join(runtime.runtimeDir, "versions");
  for (const version of ["1.0.0", "2.0.0", "3.0.0", ".staging"]) {
    const dir = path.join(versions, version);
    await fs.mkdir(dir, { recursive: true });
    await fs.utimes(dir, Number(version[0]) || 1, Number(version[0]) || 1);
  }
  await fs.symlink(root, path.join(versions, "0.9.0"));
  await runtime["writeCurrentVersion"]("1.0.0");
  assert.deepEqual((await fs.readdir(versions)).sort(), [".staging", "0.9.0", "1.0.0", "3.0.0"]);
  await service.patch({ keepPluginVersions: 1 });
  await runtime["writeCurrentVersion"]("3.0.0");
  assert.deepEqual((await fs.readdir(versions)).sort(), [".staging", "0.9.0", "3.0.0"]);
});

test("群热段索引合批、覆盖日志压实、gzip 与明文混读及冷启动恢复", async (t) => {
  const { dataDir, service } = await fixture(t);
  const store = new BotGroupStore(dataDir, { maxSegmentLines: 2 });
  const group = await store.createGroup({
    name: "归档",
    members: [{ botId: "one", role: "lead", handle: "one" }],
  });
  const dir = store.groupDir(group.id);
  const send = (content: string) =>
    store.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "one",
      senderName: "甲",
      kind: "chat",
      content,
    });
  const first = await send("第一条");
  const file = path.join(dir, "messages.ndjson");
  const original = await fs.readFile(file);
  await store.patchMessageMeta(group.id, first.id, { color: "red" });
  assert.deepEqual(await fs.readFile(file), original);
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, "messages.index.json"), "utf8")).latestSeq, 0);
  await send("第二条");
  const archive = (await store.getMessageIndex(group.id)).segments[0]!.fileName;
  assert.match(archive, /\.gz$/);
  const bytes = await fs.readFile(path.join(dir, archive));
  assert.equal(
    (await store.queryMessages(group.id, { limit: 1, aroundSeq: 1 })).messages[0]!.meta?.color,
    "red",
  );
  await store.patchMessageMeta(group.id, first.id, { color: "blue" });
  assert.deepEqual(await fs.readFile(path.join(dir, archive)), bytes);
  await service.patch({ compressColdArchives: false });
  await send("第三条");
  await send("第四条");
  await send("第五条");
  const restarted = new BotGroupStore(dataDir);
  const index = await restarted.getMessageIndex(group.id);
  assert.equal(index.latestSeq, 5);
  assert.match(index.segments[1]!.fileName, /\.ndjson$/);
  const page = await restarted.queryMessages(group.id, { afterSeq: 0, limit: 10 });
  assert.equal(page.messages[0]!.meta?.color, "blue");
  assert.equal(page.messages.length, 5);
  await store.flush();
  await restarted.flush();
});

test("持久化合批读回、删除顺序、终态上限与未完成保护", async (t) => {
  const { dataDir } = await fixture(t);
  const db = new GatewayPersistence(dataDir);
  const records = Array.from({ length: 510 }, (_, i) => ({
    id: String(i),
    createdAt: new Date(i * 1000).toISOString(),
  }));
  db.saveScheduleRuns([]);
  db.saveScheduleRuns(
    records.map((r) => ({ ...r, status: r.id === "0" ? "running" : "succeeded" })) as ScheduleRun[],
  );
  db.saveNotificationOutbox(
    records.map((r) => ({
      ...r,
      status: r.id === "0" ? "queued" : "delivered",
    })) as NotificationOutboxEntry[],
  );
  assert.equal(db.loadScheduleRuns().length, 501);
  db.saveApprovalsBySession("x", []);
  db.deleteApprovalsBySession("x");
  await db.flushPendingWrites();
  const reloaded = new GatewayPersistence(dataDir);
  assert.equal(reloaded.loadScheduleRuns()[0]?.id, "0");
  assert.equal(reloaded.loadNotificationOutbox().length, 501);
  assert.equal(reloaded.loadNotificationOutbox()[1]?.id, "10");
  assert.deepEqual(await fs.readdir(path.join(dataDir, "approvals")), []);
  await assert.rejects(fs.access(path.join(dataDir, "schedule-runs.json")));
  await reloaded.close();
  await db.close();
});

test("存储接口要求用户鉴权，校验方法、请求体、策略及刷新参数", async (t) => {
  const { service } = await fixture(t);
  async function request(method: string, action: string, body?: unknown, authorizedAsUser = true) {
    const requestUrl = new URL("http://localhost/console-api/system/storage/" + action);
    let status = 0;
    let data: Record<string, unknown> = {};
    const res = {
      writeHead(code: number) {
        status = code;
      },
      end(payload: Buffer) {
        data = JSON.parse(payload.toString());
      },
    };
    const req = Readable.from([Buffer.from(JSON.stringify(body ?? {}))]);
    const ctx = {
      requestUrl,
      method,
      pathname: requestUrl.pathname,
      authorizedAsUser,
      req,
      res,
    } as unknown as GatewayHttpRequestContext;
    assert.equal(await handleStorageRoute(ctx, service), true);
    return { status, data };
  }
  assert.equal((await request("GET", "summary", undefined, false)).status, 401);
  assert.equal((await request("GET", "disk", undefined, false)).status, 401);
  assert.equal((await request("GET", "disk")).data.ok, true);
  assert.equal((await request("PATCH", "policy", { autoReclaimWorktrees: "false" })).status, 400);
  assert.equal((await request("PATCH", "policy", { worktreeIdleDays: 0 })).status, 400);
  assert.equal((await request("GET", "summary?refresh=2")).status, 400);
  assert.equal((await request("GET", "summary?refresh=1")).data.ok, true);
  assert.equal((await request("PATCH", "policy", { keepPluginVersions: 0 })).status, 400);
  assert.equal((await request("PATCH", "policy", { compressColdArchives: false })).status, 200);
  assert.equal((await request("POST", "cleanup", { mode: "execute", targets: [] })).status, 400);
  assert.equal(
    (await request("POST", "cleanup", { mode: "dry_run", targets: [{ categoryId: "plugins" }] })).data
      .totalPlannedCount,
    0,
  );
});

test("群内并发切段保持唯一序号，覆盖日志中断后能继续更新和恢复卡片状态", async (t) => {
  const { dataDir } = await fixture(t);
  const store = new BotGroupStore(dataDir, { maxSegmentLines: 4 });
  const { id } = await store.createGroup({
    name: "并发",
    members: [{ botId: "one", role: "lead", handle: "one" }],
  });
  const inputs = Array.from({ length: 16 }, (_, i) =>
    store.appendMessage(id, {
      senderType: "bot",
      senderBotId: "one",
      senderName: "甲",
      kind: "chat",
      content: String(i),
      ...(i === 0 ? { meta: { askUser: true, askUserQuestion: "确认吗？" } } : {}),
    }),
  );
  const messages = await Promise.all(inputs);
  assert.deepEqual(
    messages.map((m) => m.seq),
    Array.from({ length: 16 }, (_, i) => i + 1),
  );
  const index = await store.getMessageIndex(id);
  const dir = store.groupDir(id);
  const firstFile = path.join(dir, index.segments[0]!.fileName);
  await fs.appendFile(firstFile + ".meta.ndjson", '{"id":"incomplete');
  await store.settlePendingAsk(id, { seq: 1 }, { status: "dismissed", reason: "test" });
  await fs.writeFile(path.join(dir, "messages.index.json"), JSON.stringify(index));
  const cold = new BotGroupStore(dataDir);
  const [recovered, append] = await Promise.all([
    cold.getMessageIndex(id),
    cold.appendMessage(id, { senderType: "user", senderName: "甲", kind: "chat", content: "下一条" }),
  ]);
  assert.equal(recovered.pendingAsk, false);
  assert.equal(append.seq, 17);
  assert.equal((await cold.inspectAskMessage(id, { seq: 1 })).status, "dismissed");
  await cold.flush();
});

test("数据盘低水位单飞缓存，刷新统计不重复探测", async t => {
  const { service } = await fixture(t);
  const probe = t.mock.method(fs, "statfs", async () => ({ blocks: 100, bavail: 10, bfree: 15, bsize: 1024 }));
  assert.equal(service.diskStatus(), service.diskStatus());
  assert.equal((await service.summary(true)).disk.lowSpace, true);
  assert.equal(probe.mock.callCount(), 1);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 301000);
  await service.diskStatus();
  assert.equal(probe.mock.callCount(), 2);
});

test("自动回收默认关闭，策略持久化且并发触发只执行一次", async t => {
  const { dataDir, service } = await fixture(t);
  const run = t.mock.fn(async (days: number) => days);
  const worker = new StorageGovernanceService({ dataDir, runtimes: [], reclaimWorktrees: run });
  assert.equal(await worker.reclaim(), 0);
  assert.equal(run.mock.callCount(), 0);
  await service.patch({ autoReclaimWorktrees: true });
  assert.deepEqual(await Promise.all([worker.reclaim(), worker.reclaim()]), [7, 7]);
  assert.equal(run.mock.callCount(), 1);
});
