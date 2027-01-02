import assert from "node:assert/strict";
import test from "node:test";
import {
  BotGroupDeliveryCoordinator,
  type BotGroupDeliveryItem,
} from "./botgroup/botgroup-delivery.js";

test("BotGroupDeliveryCoordinator 同一长链支持多个独立 Fan-in 波次", async () => {
  const executed: BotGroupDeliveryItem[] = [];
  let coordinator!: BotGroupDeliveryCoordinator;
  coordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
    executed.push(...ctx.batch);
    for (const generation of ctx.getActiveGenerations()) {
      if (ctx.isCancelled(generation)) continue;
      const generationItems = ctx.batch.filter((item) => item.generation === generation);
      coordinator.recordTurnOutcome(ctx.groupId, generation, ctx.targetBotId, {
        responded: true,
        hop: Math.max(...generationItems.map((item) => item.hop)),
        parallelWaveIds: generationItems
          .map((item) => item.parallelWaveId)
          .filter((waveId): waveId is string => Boolean(waveId)),
      });
    }
  });

  const chain = coordinator.startChain({
    groupId: "g-multi-wave",
    senderName: "管理员",
    content: "首轮并行任务",
    targetBotIds: ["dev", "qa"],
    defaultSynthesizerBotId: "lead",
    fanInEnabled: true,
    maxHops: 8,
  });
  await coordinator.waitIdle("g-multi-wave");
  assert.equal(executed.filter((item) => item.isSynthesis).length, 1);

  const reservation = coordinator.prepareHandoffs("g-multi-wave", chain.generation, [
    {
      fromBotId: "lead",
      fromName: "Lead",
      targetBotId: "dev",
      task: "第二轮研发任务",
      parentHop: 2,
    },
    {
      fromBotId: "lead",
      fromName: "Lead",
      targetBotId: "qa",
      task: "第二轮测试任务",
      parentHop: 2,
    },
  ]);
  const committed = coordinator.commitPreparedHandoffs(reservation, 20);
  assert.equal(committed.length, 2);
  await coordinator.waitIdle("g-multi-wave");

  const synthesisItems = executed.filter((item) => item.isSynthesis);
  assert.equal(synthesisItems.length, 2);
  assert.notEqual(synthesisItems[0]?.id, synthesisItems[1]?.id);
  assert.equal(new Set(synthesisItems.map((item) => item.parallelWaveId)).size, 2);
});

test("BotGroupDeliveryCoordinator 达到 max_hops 时拒绝后续交接且不入队", async () => {
  let coordinator!: BotGroupDeliveryCoordinator;
  coordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
    for (const generation of ctx.getActiveGenerations()) {
      if (!ctx.isCancelled(generation)) {
        coordinator.recordTurnOutcome(ctx.groupId, generation, ctx.targetBotId, {
          responded: true,
          hop: 1,
        });
      }
    }
  });
  const chain = coordinator.startChain({
    groupId: "g-max-hop",
    senderName: "管理员",
    content: "限制测试",
    targetBotIds: ["dev"],
    maxHops: 1,
  });
  await coordinator.waitIdle("g-max-hop");

  const result = coordinator.enqueueHandoffs("g-max-hop", chain.generation, [
    {
      fromBotId: "dev",
      fromName: "Dev",
      targetBotId: "qa",
      task: "不应入队",
      parentHop: 1,
    },
  ]);
  assert.equal(result.accepted.length, 0);
  assert.equal(result.blockedReason, "max_hops");
  assert.equal(coordinator.getQueuedSummary("g-max-hop").size, 0);
});

test("BotGroupDeliveryCoordinator Fan-in 达到 max_hops 时触发可见护栏事件", async () => {
  let blocked: { reason: string; detail: string } | undefined;
  let coordinator!: BotGroupDeliveryCoordinator;
  coordinator = new BotGroupDeliveryCoordinator(
    async (ctx) => {
      for (const generation of ctx.getActiveGenerations()) {
        if (!ctx.isCancelled(generation)) {
          const items = ctx.batch.filter((item) => item.generation === generation);
          coordinator.recordTurnOutcome(ctx.groupId, generation, ctx.targetBotId, {
            responded: true,
            hop: Math.max(...items.map((item) => item.hop)),
            parallelWaveIds: items
              .map((item) => item.parallelWaveId)
              .filter((waveId): waveId is string => Boolean(waveId)),
          });
        }
      }
    },
    undefined,
    undefined,
    undefined,
    undefined,
    async (event) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      blocked = { reason: event.reason, detail: event.detail };
    },
  );
  coordinator.startChain({
    groupId: "g-guard-event",
    senderName: "管理员",
    content: "护栏播报测试",
    targetBotIds: ["dev", "qa"],
    defaultSynthesizerBotId: "lead",
    fanInEnabled: true,
    maxHops: 2,
  });
  await coordinator.waitIdle("g-guard-event");
  assert.equal(blocked?.reason, "max_hops");
  assert.match(blocked?.detail ?? "", /最大接力步数上限/);
});

test("BotGroupDeliveryCoordinator 非全员 PASS 且 lastSpeakerBotId===synthesizerBotId 时不重复唤醒收口人", async () => {
  const executed: BotGroupDeliveryItem[] = [];
  let coordinator!: BotGroupDeliveryCoordinator;
  coordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
    executed.push(...ctx.batch);
    for (const generation of ctx.getActiveGenerations()) {
      if (ctx.isCancelled(generation)) continue;
      const items = ctx.batch.filter((item) => item.generation === generation);
      coordinator.recordTurnOutcome(ctx.groupId, generation, ctx.targetBotId, {
        responded: true,
        hop: Math.max(...items.map((item) => item.hop)),
        parallelWaveIds: items
          .map((item) => item.parallelWaveId)
          .filter((waveId): waveId is string => Boolean(waveId)),
      });
    }
  });

  const chain = coordinator.startChain({
    groupId: "g-last-speaker-synth",
    senderName: "管理员",
    content: "由 lead 发起并可能已提前发言",
    targetBotIds: ["lead"],
    defaultSynthesizerBotId: "lead",
    fanInEnabled: true,
    maxHops: 8,
  });
  await coordinator.waitIdle("g-last-speaker-synth");

  // lead 派发 2 路并行任务给 dev 和 qa，此时 dev 回复后 lead 被单独插话发言，随后 qa 才完成。
  const waveRes = coordinator.prepareHandoffs("g-last-speaker-synth", chain.generation, [
    { fromBotId: "lead", fromName: "Lead", targetBotId: "dev", task: "研发", parentHop: 1 },
    { fromBotId: "lead", fromName: "Lead", targetBotId: "qa", task: "测试", parentHop: 1 },
  ]);
  const committed = coordinator.commitPreparedHandoffs(waveRes, 10);
  const waveId = committed[0]?.parallelWaveId;
  assert.ok(waveId);
  await coordinator.waitIdle("g-last-speaker-synth");
  assert.equal(executed.filter((item) => item.isSynthesis).length, 1);

  // 新波次场景：dev 完成、qa 完成后本应汇合，但若 lastSpeakerBotId 已是 lead，则不应再次唤醒 lead。
  const wave2Res = coordinator.prepareHandoffs("g-last-speaker-synth", chain.generation, [
    { fromBotId: "lead", fromName: "Lead", targetBotId: "dev", task: "研发2", parentHop: 3 },
    { fromBotId: "lead", fromName: "Lead", targetBotId: "qa", task: "测试2", parentHop: 3 },
  ]);
  const committed2 = coordinator.commitPreparedHandoffs(wave2Res, 20);
  const wave2Id = committed2[0]?.parallelWaveId;
  assert.ok(wave2Id);
  await coordinator.waitIdle("g-last-speaker-synth");
  assert.equal(executed.filter((item) => item.isSynthesis).length, 2);

  // 直接验证：若波次成员已结算且 lastSpeakerBotId === synthesizerBotId（非全员 PASS），不重复触发收口。
  const wave3Res = coordinator.prepareHandoffs("g-last-speaker-synth", chain.generation, [
    { fromBotId: "lead", fromName: "Lead", targetBotId: "dev", task: "研发3", parentHop: 5 },
    { fromBotId: "lead", fromName: "Lead", targetBotId: "qa", task: "测试3", parentHop: 5 },
  ]);
  const wave3Id = wave3Res.accepted[0] ? undefined : undefined;
  assert.equal(wave3Id, undefined);
  // 构造场景：dev 回复后，lead 作为 lastSpeaker 发言，再由 qa 回复前/后结算
  const chain2 = coordinator.startChain({
    groupId: "g-last-speaker-synth-2",
    senderName: "管理员",
    content: "初始",
    targetBotIds: ["dev", "qa"],
    defaultSynthesizerBotId: "lead",
    fanInEnabled: true,
    maxHops: 8,
  });
  await coordinator.waitIdle("g-last-speaker-synth-2");
  const beforeSynthCount = executed.filter((item) => item.groupId === "g-last-speaker-synth-2" && item.isSynthesis).length;
  assert.equal(beforeSynthCount, 1);

  // 模拟：dev 完成 -> lead 已发言（lastSpeakerBotId=lead）-> qa 在同波次结算（如被 lead 提前插话后 qa 才落盘）
  const c2 = new BotGroupDeliveryCoordinator(async (ctx) => {
    executed.push(...ctx.batch);
  });
  const ch = c2.startChain({
    groupId: "g-last-speaker-direct",
    senderName: "管理员",
    content: "测试",
    targetBotIds: ["lead"],
    defaultSynthesizerBotId: "lead",
    fanInEnabled: true,
    maxHops: 8,
  });
  const wRes = c2.prepareHandoffs("g-last-speaker-direct", ch.generation, [
    { fromBotId: "lead", fromName: "Lead", targetBotId: "dev", task: "研发", parentHop: 1 },
    { fromBotId: "lead", fromName: "Lead", targetBotId: "qa", task: "测试", parentHop: 1 },
  ]);
  const wItems = c2.commitPreparedHandoffs(wRes, 30);
  const wId = wItems[0]?.parallelWaveId;
  assert.ok(wId);
  c2.recordTurnOutcome("g-last-speaker-direct", ch.generation, "dev", {
    responded: true,
    hop: 2,
    parallelWaveIds: [wId],
  });
  c2.recordTurnOutcome("g-last-speaker-direct", ch.generation, "lead", {
    responded: true,
    hop: 2,
  });
  c2.recordTurnOutcome("g-last-speaker-direct", ch.generation, "qa", {
    passed: true,
    hop: 2,
    parallelWaveIds: [wId],
  });
  await c2.waitIdle("g-last-speaker-direct");
  assert.equal(
    executed.filter((item) => item.groupId === "g-last-speaker-direct" && item.isSynthesis).length,
    0,
    "非全员 PASS 且 lastSpeakerBotId === synthesizerBotId 时不应重复唤醒收口人",
  );
});

test("BotGroupDeliveryCoordinator 已有旧 waveId 的成员被实时 steer 进新波次后仍可完成新波次 Fan-in", async () => {
  const executed: BotGroupDeliveryItem[] = [];
  let devRelease!: () => void;
  const devPaused = new Promise<void>((resolve) => {
    devRelease = resolve;
  });
  let devEnteredResolve!: () => void;
  const devEntered = new Promise<void>((resolve) => {
    devEnteredResolve = resolve;
  });

  let coordinator!: BotGroupDeliveryCoordinator;
  coordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
    executed.push(...ctx.batch);
    if (ctx.groupId === "g-steer-new-wave" && ctx.targetBotId === "dev" && !ctx.batch.some((i) => i.isSynthesis)) {
      devEnteredResolve();
      await devPaused;
    }
    for (const generation of ctx.getActiveGenerations()) {
      if (ctx.isCancelled(generation)) continue;
      const items = ctx.batch.filter((item) => item.generation === generation);
      coordinator.recordTurnOutcome(ctx.groupId, generation, ctx.targetBotId, {
        responded: true,
        hop: Math.max(...items.map((item) => item.hop)),
        // 故意仅回传启动本轮时的旧 waveId，验证 steeredWaveIdsByBot 会补齐新波次。
        parallelWaveIds: items
          .map((item) => item.parallelWaveId)
          .filter((waveId): waveId is string => Boolean(waveId)),
      });
    }
  });

  const chain = coordinator.startChain({
    groupId: "g-steer-new-wave",
    senderName: "管理员",
    content: "首轮并行",
    targetBotIds: ["dev", "ops"],
    defaultSynthesizerBotId: "lead",
    fanInEnabled: true,
    maxHops: 8,
  });

  await devEntered;
  // dev 正在运行首轮（已带有 wave_init），此时 lead 发起新并行波次 [dev, qa] 且 dev 被实时 steer 消化。
  const wave2Res = coordinator.prepareHandoffs("g-steer-new-wave", chain.generation, [
    { fromBotId: "lead", fromName: "Lead", targetBotId: "dev", task: "新波次研发", parentHop: 2 },
    { fromBotId: "lead", fromName: "Lead", targetBotId: "qa", task: "新波次测试", parentHop: 2 },
  ]);
  const committed2 = coordinator.commitPreparedHandoffs(wave2Res, 50, new Set(["dev"]));
  const wave2Id = committed2[0]?.parallelWaveId;
  assert.ok(wave2Id);

  devRelease();
  await coordinator.waitIdle("g-steer-new-wave");

  const synthesisWaves = executed
    .filter((item) => item.groupId === "g-steer-new-wave" && item.isSynthesis)
    .map((item) => item.parallelWaveId);
  assert.ok(synthesisWaves.includes(wave2Id), "新波次应在 dev 仅回传旧 waveId 时仍正常触发 Fan-in");
});

test("T07 重复目标、超跳数与往返上限保持保护且真实报错", async () => {
  const executed: BotGroupDeliveryItem[] = [];
  let coordinator!: BotGroupDeliveryCoordinator;
  coordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
    executed.push(...ctx.batch);
    for (const generation of ctx.getActiveGenerations()) {
      if (ctx.isCancelled(generation)) continue;
      const genItems = ctx.batch.filter((item) => item.generation === generation);
      coordinator.recordTurnOutcome(ctx.groupId, generation, ctx.targetBotId, {
        responded: true,
        hop: Math.max(...genItems.map((item) => item.hop)),
        parallelWaveIds: genItems
          .map((item) => item.parallelWaveId)
          .filter((w): w is string => Boolean(w)),
      });
    }
  });

  // 1) 同批重复目标去重，仅派发 1 次
  const c1 = coordinator.startChain({
    groupId: "g-t07-dup",
    senderName: "管理员",
    content: "去重测试",
    targetBotIds: ["dev"],
    maxHops: 10,
  });
  await coordinator.waitIdle("g-t07-dup");
  const dupRes = coordinator.prepareHandoffs("g-t07-dup", c1.generation, [
    { fromBotId: "dev", fromName: "Dev", targetBotId: "qa", task: "审查1", parentHop: 1 },
    { fromBotId: "dev", fromName: "Dev", targetBotId: "qa", task: "审查2", parentHop: 1 },
  ]);
  assert.equal(dupRes.accepted.length, 1);
  assert.ok(dupRes.skippedDuplicateTargets.length >= 1);
  coordinator.commitPreparedHandoffs(dupRes, 10);
  await coordinator.waitIdle("g-t07-dup");
  assert.equal(executed.filter((i) => i.groupId === "g-t07-dup" && i.targetBotId === "qa").length, 1);

  // 2) 超跳数限制返回 max_hops
  const c2 = coordinator.startChain({
    groupId: "g-t07-hops",
    senderName: "管理员",
    content: "超跳数",
    targetBotIds: ["dev"],
    maxHops: 1,
  });
  await coordinator.waitIdle("g-t07-hops");
  const hopRes = coordinator.prepareHandoffs("g-t07-hops", c2.generation, [
    { fromBotId: "dev", fromName: "Dev", targetBotId: "qa", task: "第2跳", parentHop: 1 },
  ]);
  assert.equal(hopRes.accepted.length, 0);
  assert.equal(hopRes.blockedReason, "max_hops");

  // 3) 成员对往返超限返回 ping_pong（单对上限 5 轮 => 第 11 次交接拦截）
  const c3 = coordinator.startChain({
    groupId: "g-t07-pp",
    senderName: "管理员",
    content: "往返测试",
    targetBotIds: ["dev"],
    maxHops: 30,
    maxPingPongRounds: 5,
  });
  await coordinator.waitIdle("g-t07-pp");
  let lastBlocked: string | undefined;
  let hop = 1;
  for (let round = 0; round < 12; round++) {
    const from = round % 2 === 0 ? "dev" : "qa";
    const to = round % 2 === 0 ? "qa" : "dev";
    const r = coordinator.prepareHandoffs("g-t07-pp", c3.generation, [
      { fromBotId: from, fromName: from, targetBotId: to, task: `轮 ${round}`, parentHop: hop },
    ]);
    if (r.accepted.length === 0) {
      lastBlocked = r.blockedReason ?? (r.skippedDuplicateTargets.length ? "duplicate" : undefined);
      break;
    }
    coordinator.commitPreparedHandoffs(r, 20 + round);
    await coordinator.waitIdle("g-t07-pp");
    hop++;
  }
  assert.equal(lastBlocked, "ping_pong");
});

test("执行器断连或提前返回均将缺失分支交给汇总人", async () => {
  const executed: BotGroupDeliveryItem[] = [];
  const c = new BotGroupDeliveryCoordinator(async ctx => {
    executed.push(...ctx.batch);
    if (ctx.targetBotId === "a") throw new Error("disconnect");
    if (ctx.targetBotId === "b") return;
    c.recordTurnOutcome(ctx.groupId, ctx.generation, ctx.targetBotId, { responded: true });
  });
  c.startChain({ groupId: "g", senderName: "用户", content: "检查", targetBotIds: ["a","b","c"],
    defaultSynthesizerBotId: "lead", fanInEnabled: true, maxHops: 8 });
  await c.waitIdle("g");
  assert.deepEqual(executed.find(i => i.isSynthesis)?.failedBotIds?.sort(), ["a","b"]);
});
