import { groupPetActivity } from "./botgroup/botgroup-pet-activity.js";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  beginDelivery,
  BotGroupTaskLedger,
  canManualSettleInterruptedTask,
  MAX_SETTLE_INTERRUPTED_BATCH,
  summarizeTask,
  type BotGroupTaskLedgerArchiveEntry,
  type BotGroupTaskLedgerOptions,
} from "./botgroup/botgroup-task-ledger.js";
import type { BotGroupTaskIdentity } from "./botgroup/botgroup-types.js";

async function setup(t: TestContext, options?: BotGroupTaskLedgerOptions) {
  const root = await fs.mkdtemp(".test-ledger-");
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "group"));
  const ledger = new BotGroupTaskLedger(path.join(root, "group"), "group", options);
  await ledger.recoverGroup();
  return ledger;
}

const identity = (n: number): BotGroupTaskIdentity => ({ groupId: "group", rootSeq: n, taskId: `group:${n}`, origin: "human" });

async function readArchiveEntries(dir: string): Promise<{ files: string[]; entries: BotGroupTaskLedgerArchiveEntry[] }> {
  const volNum = (name: string) => {
    const match = /^task-ledger-archive-\d{6}-(\d{3,})\.ndjson$/.exec(name);
    return match ? Number(match[1]) : 0;
  };
  const files = (await fs.readdir(dir))
    .filter((name) => /^task-ledger-archive-\d{6}(?:-\d{3,})?\.ndjson$/.test(name))
    .sort((a, b) => volNum(a) - volNum(b));
  const entries: BotGroupTaskLedgerArchiveEntry[] = [];
  for (const name of files) {
    const content = await fs.readFile(path.join(dir, name), "utf8");
    for (const line of content.split("\n")) {
      if (line.trim()) entries.push(JSON.parse(line) as BotGroupTaskLedgerArchiveEntry);
    }
  }
  return { files, entries };
}

test("超过 64 个并发根均正常串行写入不拒单", async (t) => {
  const l = await setup(t);
  const start = performance.now();
  await Promise.all(Array.from({ length: 70 }, (_, i) => l.createTask(identity(i + 1), ["dev"], "root")));
  const ms = performance.now() - start;
  console.log("台账写入观测", JSON.stringify(l.metrics));
  console.log("70 tasks bytes/ms", (await fs.stat(l.dir + "/task-ledger.json")).size, ms);
  assert.equal(Object.keys((await l.read()).tasks).length, 70);
});

test("未来版本、损坏和启用后丢失均拒绝恢复", async (t) => {
  const l = await setup(t);
  const file = l.dir + "/task-ledger.json";
  for (const data of ["{", JSON.stringify({ ...await l.read(), schemaVersion: 2 })]) {
    await fs.writeFile(file, data);
    await assert.rejects(l.recoverGroup());
    assert.equal(await fs.readFile(file, "utf8"), data);
  }
  await fs.unlink(file);
  await assert.rejects(l.recoverGroup());
});

test("R1/R2 不重放；R3 只认终结回传，单飞确认", async (t) => {
  const l = await setup(t);
  await l.createTask(identity(1), ["a", "b"], "root");
  await l.update("group:1", 1, (t) => { t.intents[1]!.status = "dispatched"; });
  const r = await l.createTask({ ...identity(2), origin: "dispatch", dispatchId: "d" }, ["b"], "r", undefined,
    { dispatchId: "d", sourceBotId: "src", sourceThreadId: "th", wakeSourceBot: true, autoCallback: true, status: "tracking", attempts: 0 });
  await l.recordOutcome("group:2", 1, { botId: "b", intentId: r.intents[0]!.intentId, status: "completed", resultSeq: 3 });
  assert.deepEqual(await l.recoverGroup(), ["group:2"]);
  assert.ok((await l.getTask("group:1")).intents.every((i) => i.status === "interrupted_by_restart"));
  const c = await l.claimCallback("group:2", 3, false);
  assert.ok(c);
  assert.equal(await l.claimCallback("group:2", 3, false), undefined);
  await l.ackCallback("group:2", c.claimId!, "receipt");
  assert.deepEqual(await l.recoverGroup(), []);
});

test("单任务超过 32 条连续在途意图、超过 64 条结果序号及超过 8MB 均不抛 409 硬拒单，仅告警放行", async (t) => {
  const l = await setup(t);
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
  t.after(() => { console.warn = origWarn; });

  await l.createTask(identity(1), ["a"], "root");
  for (let i = 1; i <= 40; i++) {
    const cur = (await l.getTask("group:1"))!;
    await l.recordDispatchIntents("group:1", cur.revision, ["a"], `in-flight-${i}`, i + 1, "a");
  }
  await l.update("group:1", undefined, (task, file) => {
    task.resultMessageSeqs = Array.from({ length: 80 }, (_, n) => n + 1);
    file.deliveredCallbacks = Array.from({ length: 2005 }, (_, n) => ({
      key: `d:${n}`,
      taskId: "group:1",
      deliveredAt: task.createdAt,
    }));
  });
  const okTask = (await l.getTask("group:1"))!;
  assert.equal(okTask.intents.length, 41);
  assert.equal(okTask.resultMessageSeqs.length, 80);

  // 全活跃不可迁出且超过 8MB 告警水位时：仅告警，绝不抛 409 阻断写入。
  await l.update("group:1", undefined, (task) => {
    task.attentionReason = "a".repeat(8 * 1024 * 1024 + 4096);
  });
  const afterHuge = (await l.getTask("group:1"))!;
  assert.equal(afterHuge.status, "running");
  assert.ok(warnings.some((w) => w.includes("超过告警水位")), "应输出 8MB 告警日志");
  await l.ensureCapacity();
  assert.equal((await l.getTask("group:1"))?.status, "running");
});

test("ackCallback 超过 2000 条静默滑动轮换不报错", async (t) => {
  const l = await setup(t);
  const r = await l.createTask({ ...identity(1), origin: "dispatch", dispatchId: "d" }, ["a"], "r", undefined,
    { dispatchId: "d", sourceBotId: "src", sourceThreadId: "th", wakeSourceBot: true, autoCallback: true, status: "tracking", attempts: 0 });
  await l.update("group:1", 1, (_task, file) => {
    file.deliveredCallbacks = Array.from({ length: 2000 }, (_, n) => ({
      key: `old:${n}`,
      taskId: "group:1",
      deliveredAt: r.createdAt,
    }));
  });
  await l.recordOutcome("group:1", undefined, { botId: "a", intentId: r.intents[0]!.intentId, status: "completed", resultSeq: 2 });
  const c = await l.claimCallback("group:1", 2, false);
  assert.ok(c?.claimId);
  await l.ackCallback("group:1", c.claimId, "receipt-new");
  const ledger = await l.read();
  assert.equal(ledger.deliveredCallbacks.length, 2000);
  assert.equal(ledger.deliveredCallbacks[0]?.key, "old:1");
  assert.equal(ledger.deliveredCallbacks.at(-1)?.key, "d:2");
});

test("手动独立领取不继承自动回传的保护标识，重启仅核对", async (t) => {
  const l = await setup(t);
  const r = await l.createTask({ ...identity(1), origin: "dispatch", dispatchId: "d" }, ["a"], "r", undefined,
    { dispatchId: "d", sourceBotId: "bot", sourceThreadId: "primary", wakeSourceBot: false, autoCallback: false, status: "tracking", attempts: 0 });
  await l.recordOutcome("group:1", 1, { botId: "a", intentId: r.intents[0]!.intentId, status: "completed", resultSeq: 2 });
  const c = await l.claimCallback("group:1", 2, false, true);
  assert.ok(c?.manual);
  assert.deepEqual(await l.recoverGroup(), ["group:1"]);
  assert.equal((await l.getTask("group:1")).callback?.status, "tracking");
});

test("recordSteeredMessage 仅记录在途 dispatched 意图锚点，不改状态且支持 beginDelivery 汇总纳入与正常结算", async (t) => {
  const states: string[] = [];
  const l = await setup(t, { onCommitted: file => states.push(groupPetActivity(file).status) });
  const task = await l.createTask(identity(1), ["a", "b"], "root", "a");
  const intentA = task.intents.find((i) => i.targetBotId === "a")!;
  const intentB = task.intents.find((i) => i.targetBotId === "b")!;
  assert.equal(await l.recordSteeredMessage("group:1", intentA.intentId, 2), false);

  await beginDelivery(l, "group:1", intentA.waveKey, "a", intentA.intentId, false, 1);
  assert.equal(await l.recordSteeredMessage("group:1", intentA.intentId, 2), true);
  assert.equal(await l.recordSteeredMessage("group:1", intentA.intentId, 2), false);
  for (let seq = 10; seq < 40; seq += 1) {
    assert.equal(await l.recordSteeredMessage("group:1", intentA.intentId, seq), true);
  }

  const afterSteer = await l.getTask("group:1");
  assert.ok(afterSteer);
  assert.equal(Object.keys(afterSteer.waves).length, 1);
  assert.equal(afterSteer.intents.length, 2);
  const updatedA = afterSteer.intents.find((i) => i.intentId === intentA.intentId)!;
  assert.equal(updatedA.status, "dispatched");
  assert.equal(updatedA.steeredMessageSeqs?.length, 24);
  assert.equal(updatedA.steeredMessageSeqs?.[0], 16);
  assert.equal(updatedA.steeredMessageSeqs?.at(-1), 39);

  const dB = await beginDelivery(l, "group:1", intentB.waveKey, "b", intentB.intentId, false, 1);
  assert.ok(dB.anchors.includes(1));
  assert.ok(dB.anchors.includes(16));
  assert.ok(dB.anchors.includes(39));

  await l.recordOutcome("group:1", undefined, { botId: "a", intentId: intentA.intentId, status: "completed", resultSeq: 50 });
  await l.recordOutcome("group:1", undefined, { botId: "b", intentId: intentB.intentId, status: "completed", resultSeq: 51 });
  assert.equal(states.at(-1), "running");
  assert.equal(states.includes("completed"), false);
  const syn = await beginDelivery(l, "group:1", intentA.waveKey, "a", undefined, true, 2);
  assert.ok(syn.anchors.includes(39));
  await l.recordOutcome("group:1", undefined, { botId: "a", intentId: syn.intentId, status: "completed", resultSeq: 52 });
  assert.equal(states.at(-1), "completed");
  assert.equal((await l.getTask("group:1"))?.status, "completed");
  assert.equal((await l.recordSteeredMessage("group:1", intentA.intentId, 60)), false);

  const recovery = await l.recoverWithSummary();
  assert.deepEqual(recovery.interrupted, []);
  assert.equal((await l.getTask("group:1"))?.status, "completed");
});

test("整任务滚动归档与 NDJSON 还原、16MB 语义分卷递增及外部来源防重放", async (t) => {
  // 缩小水位与分卷阈值以高速验证真实滚动与 -001/-002 分卷命名
  const l = await setup(t, {
    softThresholdBytes: 1000,
    archiveRollBytes: 500,
    warnBytes: 2400,
  });

  // 创建 3 个不同外部来源任务并全部终结，触发整任务迁出与多分卷滚动
  const extTasks: Array<{ identity: BotGroupTaskIdentity; seq: number }> = [
    { identity: { groupId: "group", rootSeq: 1, taskId: "group:1", origin: "dispatch", dispatchId: "disp-1" }, seq: 11 },
    { identity: { groupId: "group", rootSeq: 2, taskId: "group:2", origin: "schedule", scheduleRunId: "sched-2" }, seq: 22 },
    { identity: { groupId: "group", rootSeq: 3, taskId: "group:3", origin: "deploy_verify", deployHandoffId: "dep-3" }, seq: 33 },
    { identity: { groupId: "group", rootSeq: 4, taskId: "group:4", origin: "dispatch", dispatchId: "disp-4" }, seq: 44 },
  ];
  for (const item of extTasks) {
    const created = await l.createTask(item.identity, ["dev"], `src-${item.seq}`);
    await l.recordOutcome(item.identity.taskId, undefined, {
      botId: "dev",
      intentId: created.intents[0]!.intentId,
      status: "completed",
      resultSeq: item.seq,
    });
  }
  await l.ensureCapacity();

  const hot = await l.read();
  assert.ok(Object.keys(hot.tasks).length < 4, "最旧终态任务应已迁出热台账");
  const { files, entries } = await readArchiveEntries(l.dir);
  assert.ok(files.length >= 2, `期望分卷递增生成多卷，实际: ${files.join(",")}`);
  assert.match(files[0]!, /^task-ledger-archive-\d{6}\.ndjson$/);
  assert.match(files[1]!, /^task-ledger-archive-\d{6}-001\.ndjson$/);

  const archivedTaskEntries = entries.filter((e) => e.kind === "task");
  assert.ok(archivedTaskEntries.length >= 1);
  assert.equal(archivedTaskEntries[0]!.groupId, "group");
  assert.equal(archivedTaskEntries[0]!.task.identity.taskId, archivedTaskEntries[0]!.taskId);

  // 已归档外部任务须写入 archivedExternalIds 并拦截重复创建
  assert.ok(hot.archivedExternalIds?.includes("dispatch:disp-1"));
  await assert.rejects(
    l.createTask(
      { groupId: "group", rootSeq: 99, taskId: "group:99", origin: "dispatch", dispatchId: "disp-1" },
      ["dev"],
      "replay-src",
    ),
    (error: unknown) =>
      error instanceof Error
      && "code" in error
      && (error as { code: string }).code === "botgroup_ledger_unavailable",
  );
});

test("超长活跃任务历史波次滚动归档不破引用不变量，并保留最新波次与待拍板", async (t) => {
  const l = await setup(t, {
    softThresholdBytes: 4096,
    archiveRollBytes: 1024 * 1024,
    warnBytes: 16384,
  });

  const task = await l.createTask(identity(1), ["a"], "root", "a");
  let activeWave = task.intents[0]!.waveKey;
  let activeIntent = task.intents[0]!.intentId;
  let seq = 10;
  for (let wave = 1; wave <= 18; wave++) {
    const waveRev = (await l.getTask("group:1"))!.waves[activeWave]!.revision;
    const next = await l.recordDispatchIntentsAtomic(
      "group:1",
      `turn-${wave}`,
      ["b"],
      wave + 1,
      "lead",
      { waveKey: activeWave, revision: waveRev },
    );
    await l.recordOutcome(
      "group:1",
      undefined,
      {
        botId: wave === 1 ? "a" : "b",
        intentId: activeIntent,
        status: "completed",
        resultSeq: seq++,
      },
      wave === 1, // 保留首波待拍板 seq=10 受保护不被归档
    );
    activeWave = next.scope.waveKey;
    activeIntent = next.intents[0]!.intentId;
  }

  const hot = (await l.getTask("group:1"))!;
  assert.ok(hot.waves[activeWave], "最新活跃波次必须保留在热台账");
  assert.ok(hot.intents.some((i) => i.intentId === activeIntent), "当前在途意图必须保留在热台账");
  assert.ok(hot.resultMessageSeqs.includes(10), "pendingAskSeqs 引用的结果必须保留");
  assert.ok(hot.intents.some((i) => i.resultMessageSeq === 10), "待拍板所在波次必须保留");

  const { entries } = await readArchiveEntries(l.dir);
  const waveEntries = entries.filter((e) => e.kind === "waves");
  assert.ok(waveEntries.length >= 1, "应已将已 settled 无引用历史波次滚动至冷归档");
  assert.ok(waveEntries.every((e) => Object.keys(e.waves).length === e.intents.length));
  assert.ok(waveEntries.every((e) => !e.prunedResultSeqs.includes(10)));
});

test("归档卷写入失败时保留热数据零丢失，并继续放行热台账写入", async (t) => {
  const l = await setup(t, {
    softThresholdBytes: 500,
    archiveRollBytes: 1024,
    warnBytes: 2000,
  });
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
  t.after(() => { console.warn = origWarn; });

  // 把当月归档卷路径占成目录，模拟归档写入失败（EISDIR）
  const ym = new Date().toISOString().slice(0, 7).replace("-", "");
  await fs.mkdir(path.join(l.dir, `task-ledger-archive-${ym}.ndjson`));

  const t1 = await l.createTask(identity(1), ["dev"], "src-1");
  await l.recordOutcome("group:1", undefined, {
    botId: "dev",
    intentId: t1.intents[0]!.intentId,
    status: "completed",
    resultSeq: 11,
  });
  const t2 = await l.createTask(identity(2), ["dev"], "src-2");
  await l.recordOutcome("group:2", undefined, {
    botId: "dev",
    intentId: t2.intents[0]!.intentId,
    status: "completed",
    resultSeq: 22,
  });

  // 虽触发归档且失败，但热数据必须完整保留，写入照常成功不拒单
  const hot = await l.read();
  assert.ok(hot.tasks["group:1"], "归档失败时不得删除热任务 group:1");
  assert.ok(hot.tasks["group:2"], "归档失败时不得删除热任务 group:2");
  assert.ok(warnings.some((w) => w.includes("冷归档写入失败")), "应记录冷归档失败告警");
});

test("A2 settleInterruptedTasks：单条/批量/乐观锁/活跃持有/all_safe 与 50 条上限保护", async (t) => {
  const l = await setup(t);
  // 构造 6 条任务：
  // 1: 安全 interrupted_by_restart
  // 2: 安全 interrupted_by_restart（测 revision_mismatch）
  // 3: interrupted_by_restart 但含 pendingAskSeqs（active_hold）
  // 4: interrupted_by_restart 但含 tracking callback（active_hold）
  // 5: running（status_changed）
  // 6: interrupted_by_restart 但含 inFlight intent（active_hold）
  await l.createTask(identity(1), ["dev"], "src-1");
  await l.createTask(identity(2), ["dev"], "src-2");
  await l.createTask(identity(3), ["dev"], "src-3");
  await l.createTask({ groupId: "group", rootSeq: 4, taskId: "group:4", origin: "dispatch", dispatchId: "d-4" }, ["dev"], "src-4", undefined, {
    dispatchId: "d-4", sourceBotId: "bot-a", sourceThreadId: "th-1", wakeSourceBot: false, autoCallback: true, status: "tracking", attempts: 0,
  });
  await l.createTask(identity(6), ["dev"], "src-6");
  await l.write((f) => {
    for (const key of ["group:1", "group:2", "group:3", "group:4", "group:6"] as const) {
      const task = f.tasks[key]!;
      task.status = "interrupted_by_restart";
      for (const i of task.intents) i.status = "interrupted_by_restart";
    }
    const t3 = f.tasks["group:3"]!;
    t3.resultMessageSeqs = [33];
    t3.pendingAskSeqs = [33];
    f.tasks["group:6"]!.intents[0]!.status = "dispatched";
  });
  await l.createTask(identity(5), ["dev"], "src-5");

  const snap = await l.read();
  assert.equal(canManualSettleInterruptedTask(snap.tasks["group:1"]!), true);
  assert.equal(summarizeTask(snap.tasks["group:1"]!).canManualSettle, true);
  assert.equal(summarizeTask(snap.tasks["group:1"]!).revision, snap.tasks["group:1"]!.revision);
  assert.equal(canManualSettleInterruptedTask(snap.tasks["group:3"]!), false);
  assert.equal(canManualSettleInterruptedTask(snap.tasks["group:4"]!), false);
  assert.equal(canManualSettleInterruptedTask(snap.tasks["group:5"]!), false);
  assert.equal(canManualSettleInterruptedTask(snap.tasks["group:6"]!), false);

  // 单批超过 50 条硬拦截 400
  const overLimit = Array.from({ length: MAX_SETTLE_INTERRUPTED_BATCH + 1 }, (_, i) => `group:${i + 100}`);
  await assert.rejects(
    l.settleInterruptedTasks({ mode: "selected", taskIds: overLimit }),
    { code: "botgroup_invalid_request", statusCode: 400 },
  );

  // 批量 selected：1 成功，2 revision_mismatch，3/4/6 active_hold，5 status_changed，999 not_found
  const res = await l.settleInterruptedTasks({
    mode: "selected",
    taskIds: ["group:1", "group:2", "group:3", "group:4", "group:5", "group:6", "group:999"],
    expectedRevisions: { "group:2": snap.tasks["group:2"]!.revision + 99 },
    reason: "批量清理旧中断任务",
  });
  assert.deepEqual(res.settled.map((s) => s.taskId), ["group:1"]);
  assert.ok(res.settled[0]!.settledAt);
  const skipById = Object.fromEntries(res.skipped.map((s) => [s.taskId, s.code]));
  assert.equal(skipById["group:2"], "revision_mismatch");
  assert.equal(skipById["group:3"], "active_hold");
  assert.equal(skipById["group:4"], "active_hold");
  assert.equal(skipById["group:5"], "status_changed");
  assert.equal(skipById["group:6"], "active_hold");
  assert.equal(skipById["group:999"], "not_found");

  const after1 = await l.getTask("group:1");
  assert.equal(after1?.status, "cancelled");
  assert.equal(after1?.attentionReason, "批量清理旧中断任务");
  assert.ok(after1?.settledAt);
  assert.equal(after1?.intents[0]?.status, "cancelled");
  assert.ok(Object.values(after1?.waves ?? {}).every((w) => w.synthesisState === "settled"));

  // all_safe：仅清理剩余安全的 group:2，保护 3/4/5/6
  const safeRes = await l.settleInterruptedTasks({ mode: "all_safe" });
  assert.deepEqual(safeRes.settled.map((s) => s.taskId), ["group:2"]);
  assert.equal((await l.getTask("group:2"))?.status, "cancelled");
  assert.equal((await l.getTask("group:3"))?.status, "interrupted_by_restart");
  assert.equal((await l.getTask("group:4"))?.status, "interrupted_by_restart");
  assert.equal((await l.getTask("group:5"))?.status, "running");
  assert.equal((await l.getTask("group:6"))?.status, "interrupted_by_restart");
});

test("四路重启只提示缺失的一路", async t => {
  const ledger = await setup(t);
  const task = await ledger.createTask(identity(1), ["a","b","c","d"], "root", "a");
  for (const i of task.intents.slice(0,3)) {
    await beginDelivery(ledger, "group:1", i.waveKey, i.targetBotId, i.intentId, false, 1);
    await ledger.recordOutcome("group:1", undefined, { botId: i.targetBotId, intentId: i.intentId, status: "completed" });
  }
  assert.deepEqual((await ledger.recoverWithSummary()).interrupted[0]?.unfinishedBotIds, ["d"]);
});
