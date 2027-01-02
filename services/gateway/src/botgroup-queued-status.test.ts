import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BotGroupDeliveryCoordinator } from "./botgroup/botgroup-delivery.js";
import { buildEffectiveLiveActivities, summarizeGroupLiveActivities } from "./botgroup/botgroup-queue-view.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import { BOTGROUP_MAX_DELIVERY_BATCH, type BotGroupLiveMemberActivity } from "./botgroup/botgroup-types.js";
import type { RemoteSession } from "./session.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

test("待办入队、合批出队及中断都会通知，且快照只引用最近一个批次的消息", async () => {
  const blocked = Promise.withResolvers<void>();
  const counts: number[] = [];
  const groupId = "queue-test";
  const targetBotId = "queue-review";
  const executed: number[] = [];
  const coordinator = new BotGroupDeliveryCoordinator(
    async ({ batch }) => {
      executed.push(...batch.map((entry) => entry.sourceMessageSeq!));
      await blocked.promise;
    },
    undefined,
    undefined,
    undefined,
    (changedId) => counts.push(coordinator.getQueuedSummary(changedId).get(targetBotId)?.count ?? 0),
  );
  const start = (sourceMessageSeq: number, fresh = false) => {
    const input = { groupId, senderName: "管理员", content: "检查任务", targetBotIds: [targetBotId], sourceMessageSeq };
    return fresh ? coordinator.startFreshChain(input) : coordinator.startChain(input);
  };
  try {
    const { generation } = start(1);
    const handoff = coordinator.prepareHandoffs(groupId, generation, [{
      fromBotId: "queue-lead", fromName: "协调员", targetBotId, task: "接力核对", parentHop: 1,
    }]);
    assert.equal(coordinator.commitPreparedHandoffs(handoff, 2).length, 1);
    assert.deepEqual(counts, [1, 0, 1]);

    const lastSeq = BOTGROUP_MAX_DELIVERY_BATCH + 4;
    for (let seq = 3; seq <= lastSeq; seq += 1) start(seq);
    const queue = coordinator.getQueuedSummary(groupId).get(targetBotId)!;
    assert.equal(queue.count, lastSeq - 1);
    assert.equal(queue.sourceMessageSeqs.length, BOTGROUP_MAX_DELIVERY_BATCH);
    assert.equal(queue.sourceMessageSeqs.at(-1), lastSeq);
    const [activity] = buildEffectiveLiveActivities(groupId, [], new Map([[targetBotId, queue]]));
    assert.equal(activity?.status, "queued");
    const stats = summarizeGroupLiveActivities([activity!]);
    assert.equal(stats.runningWorkerCount, 0);
    assert.equal(stats.queuedWorkerCount, queue.count);

    assert.equal(coordinator.interruptBot(groupId, targetBotId), true);
    assert.equal(counts.at(-1), 0);
    start(lastSeq + 1);
    start(lastSeq + 2, true);
    assert.deepEqual(coordinator.getQueuedSummary(groupId).get(targetBotId)?.sourceMessageSeqs, [lastSeq + 2]);
    coordinator.interruptGroup(groupId);
    assert.equal(counts.at(-1), 0);
    start(lastSeq + 3);
    blocked.resolve();
    await coordinator.waitIdle(groupId);
    assert.deepEqual(executed, [1, lastSeq + 3]);
    assert.deepEqual(counts.slice(-2), [1, 0]);
  } finally {
    blocked.resolve();
    await coordinator.waitIdle(groupId);
  }
});

test("群摘要、实时通知及审计列表共享槽位和待办队列，启动后换成真实会话", { timeout: 15_000 }, async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-queue-"));
  const store = new BotGroupStore(root);
  const bots = new TaskBotStore(root);
  const activeSessions = new Map<string, RemoteSession>();
  const eventReads: string[] = [];
  const firstTurn = Promise.withResolvers<void>();
  const sessions: TaskBotSessionManager = {
    startSession: async (input) => {
      const session: RemoteSession = {
        id: `session-${activeSessions.size + 1}`,
        sessionType: "development",
        title: input.title || "测试会话",
        provider: "claude-code",
        workspacePath: input.workspacePath,
        status: "running",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        events: [],
        approvals: [],
      };
      activeSessions.set(session.id, session);
      return session;
    },
    getSessionById: (id) => activeSessions.get(id),
    waitForSessionTerminal: async (id) => {
      if (id === "session-1") await firstTurn.promise;
      const session = activeSessions.get(id)!;
      session.status = "completed";
      return session;
    },
    listRecentSessionEvents: (id) => {
      eventReads.push(id);
      return [];
    },
    interruptSession: async () => undefined,
    resolveApproval: async () => undefined,
    onSessionEvent: () => () => undefined,
  };
  const service = new BotGroupService({ store, taskBotStore: bots, sessions, maxGlobalConcurrency: 1 });
  context.after(async () => {
    firstTurn.resolve();
    await service.waitForIdle();
    await service.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  await bots.createBot({ id: "queue-lead", name: "协调员", provider: "claude-code", workspacePath: root });
  await bots.createBot({ id: "queue-review", name: "审核员", provider: "claude-code", workspacePath: root });
  const group = await service.createGroup({
    name: "排队状态测试",
    workspacePath: root,
    orchestration: { autonomousEnabled: false },
    members: [
      { botId: "queue-lead", role: "lead", handle: "lead" },
      { botId: "queue-review", role: "reviewer", handle: "review" },
    ],
  });
  let live: BotGroupLiveMemberActivity[] = [];
  const unsubscribe = service.subscribe(group.id, (event) => {
    if (event.type === "live") live = (event.payload as { liveActivities: BotGroupLiveMemberActivity[] }).liveActivities;
  });
  context.after(unsubscribe);
  const expectLive = async (predicate: () => boolean) => {
    for (let attempt = 0; attempt < 200 && !predicate(); attempt += 1) await delay(20);
    assert.ok(predicate(), "未收到符合预期的实时活动快照");
  };
  const first = await service.sendGroupMessage(group.id, { content: "@lead 执行检查" });
  await expectLive(() => live.some((item) => item.sessionId === "session-1"));
  await service.sendGroupMessage(group.id, { content: "@lead 后续检查", preferQueueInsteadOfSteer: true });
  const review = await service.sendGroupMessage(group.id, { content: "@review 执行核对" });
  await expectLive(() => live.some((item) => item.status === "queued") && live.some((item) => item.queuedCount === 1));

  const timeline = await service.getTimeline(group.id);
  assert.equal(timeline.group.stats.activeWorkerCount, 2);
  assert.equal(timeline.group.stats.runningWorkerCount, 1);
  assert.equal(timeline.group.stats.queuedWorkerCount, 2);
  assert.deepEqual(timeline.liveActivities, live);
  assert.deepEqual(live.find((item) => item.botId === "queue-lead")?.sourceMessageSeqs, [first.userMessage.seq]);
  assert.deepEqual(live.find((item) => item.botId === "queue-review")?.sourceMessageSeqs, [review.userMessage.seq]);
  let { sessions: audit } = await service.listGroupSessions(group.id);
  assert.equal(audit.find((item) => item.sessionId === "session-1")?.queuedTaskCount, 1);
  const pending = audit.find((item) => item.botId === "queue-review")!;
  assert.equal(pending.status, "queued");
  assert.equal(pending.isPendingSession, true);
  assert.equal(pending.queuedTaskCount, 1);
  await assert.rejects(service.getGroupSessionEvents(group.id, pending.sessionId), { code: "botgroup_session_not_found" });
  assert.ok(!eventReads.includes(pending.sessionId));

  await store.saveMemberSession(group.id, {
    botId: "queue-review", sessionId: "previous-review", provider: "claude-code", bootstrapHash: "previous",
    lastSeenSeq: 0, turnCount: 4, updatedAt: new Date().toISOString(),
  });
  ({ sessions: audit } = await service.listGroupSessions(group.id));
  assert.equal(audit.find((item) => item.sessionId === "previous-review")?.queuedTaskCount, 1);
  assert.equal(audit.find((item) => item.sessionId === "previous-review")?.status, "queued");
  assert.ok(!audit.some((item) => item.isPendingSession));

  firstTurn.resolve();
  await service.waitForIdle();
  assert.equal((await service.getGroup(group.id))?.stats.queuedWorkerCount, 0);
  ({ sessions: audit } = await service.listGroupSessions(group.id));
  assert.ok(audit.some((item) => item.botId === "queue-review" && activeSessions.has(item.sessionId)));
  assert.ok(!audit.some((item) => item.isPendingSession || item.queuedTaskCount));
});
