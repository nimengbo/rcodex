import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { appendOverlay } from "./botgroup/botgroup-message-segments.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import { BotGroupTaskBoardStore } from "./botgroup/botgroup-task-board-store.js";
import { TaskBotStore } from "./taskbot-store.js";

test("看板批读同段一次、单卡不读邻段、保留覆盖日志", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "batch-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new BotGroupStore(root, { maxSegmentLines: 5 });
  const id = "batch";
  await store.createGroup({ id, name: "批读", members: [{ botId: "b1", role: "lead", handle: "dev" }] });
  for (let i = 0; i < 14; i++) {
    await store.appendMessage(id, { senderType: "user", senderName: "管理员", kind: "chat", content: String(i) });
  }
  const seg = (await store.getMessageIndex(id)).segments[1]!;
  const seq = seg.minSeq;
  const msg = (await store.queryMessages(id, { aroundSeq: seq, limit: 1 })).messages[0]!;
  await appendOverlay(path.join(store.groupDir(id), seg.fileName), [{ ...msg, meta: { askUserStatus: "resolved" } }]);
  const reads: string[] = [];
  const read = fs.readFile;
  t.mock.method(fs, "readFile", (file: string, ...args: []) => {
    const name = path.basename(file);
    if (/^messages(-archive-.*)?\.ndjson(\.gz)?$/.test(name) && !name.includes(".meta.")) reads.push(name);
    return read(file, ...args);
  });
  const single = await store.queryMessages(id, { aroundSeq: seq, limit: 1 });
  assert.equal(single.hasMore, true);
  assert.deepEqual(reads.splice(0), [seg.fileName]);
  const batch = await store.getMessagesBySeqs(id, [seq + 1, seq, seq, 999, -1]);
  assert.equal(batch.size, 2);
  assert.equal(batch.get(seq)?.meta?.askUserStatus, "resolved");
  assert.deepEqual(reads, [seg.fileName]);
});

test("截断索引中旧卡缺状态保持等待，热轮询跳过复核，索引变化重新检查", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "batch-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const groupStore = new BotGroupStore(root);
  const id = "legacy";
  await groupStore.createGroup({ id, name: "旧卡", members: [{ botId: "b1", role: "lead", handle: "dev" }] });
  await groupStore.appendMessage(id, { senderType: "user", senderName: "管理员", kind: "chat", content: "设计看板" });
  const ask = await groupStore.appendMessage(id, { senderType: "bot", senderBotId: "b1", senderName: "开发", kind: "chat", content: "继续吗？",
    meta: { askUser: true, askUserQuestion: "继续吗？", sourceMessageSeqs: [1] } });
  const board = new BotGroupTaskBoardStore({ groupStore, taskBotStore: new TaskBotStore(root, () => new Date()), getLiveActivities: () => [] });
  t.after(() => board.dispose());
  const index = await groupStore.getMessageIndex(id);
  index.pendingAsks = [];
  t.mock.method(groupStore, "getMessageIndex", async () => index);
  const batch = t.mock.method(groupStore, "getMessagesBySeqs");
  const task = async () => (await board.syncGroupNow(id))!.tasks[0]!;
  assert.equal((await task()).attentionReason, "waiting_user");
  assert.equal((await task()).attentionReason, "waiting_user");
  assert.equal(batch.mock.callCount(), 1);
  await appendOverlay(path.join(groupStore.groupDir(id), "messages.ndjson"), [{ ...ask, meta: { ...ask.meta, askUserStatus: "dismissed" } }]);
  index.updatedAt = new Date(Date.parse(index.updatedAt) + 1).toISOString();
  assert.equal((await task()).autoStatus, "done");
  assert.equal(batch.mock.callCount(), 2);
});

test("销毁看板等待已入队的最后一次投影完成", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "board-drain-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const groupStore = new BotGroupStore(root);
  const board = new BotGroupTaskBoardStore({
    groupStore, taskBotStore: new TaskBotStore(root), getLiveActivities: () => [],
  });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(groupStore, "getGroup", async () => { await blocked; return undefined; });
  const projection = board.syncGroupNow("drain");
  let closed = false;
  const closing = board.dispose().then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal(closed, false);
  } finally {
    release();
  }
  await closing;
  assert.equal(closed, true);
  assert.equal(await projection, undefined);
});

test("同群连续投影请求在最后一次触发后 150ms 合并执行一次", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "board-debounce-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const board = new BotGroupTaskBoardStore({
    groupStore: new BotGroupStore(root), taskBotStore: new TaskBotStore(root), getLiveActivities: () => [],
  });
  const sync = t.mock.method(board, "syncGroupNow", async () => undefined);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  board.scheduleGroupSync("alpha");
  t.mock.timers.tick(100);
  board.scheduleGroupSync("alpha");
  t.mock.timers.tick(149);
  assert.equal(sync.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(sync.mock.callCount(), 1);
  assert.deepEqual(sync.mock.calls[0]?.arguments, ["alpha", true]);
  await board.dispose();
});
