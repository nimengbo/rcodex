import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import {
  BOTGROUP_MAX_MENTIONS_PER_TURN, BOTGROUP_MAX_DELEGATES_PER_TURN, parseGlobalSettings,
  BOTGROUP_MAX_MESSAGE_BYTES,
  BotGroupValidationError,
} from "./botgroup/botgroup-types.js";

async function createTempStore(options?: { maxSegmentLines?: number; maxSegmentBytes?: number }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-store-"));
  const store = new BotGroupStore(dir, options);
  await store.ensureRoot();
  return {
    dir,
    store,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

test("BotGroupStore CRUD、成员角色/Lead 强约束校验及旧配置向后兼容", async () => {
  const { store, cleanup } = await createTempStore();
  try {
    await assert.rejects(
      () => store.createGroup({
        name: "缺 Lead 群",
        members: [{ botId: "dev1", role: "dev" }],
      }),
      (err: unknown) => err instanceof BotGroupValidationError && err.code === "botgroup_lead_required",
    );

    const created = await store.createGroup({
      name: "核心研发群",
      description: "后端与移动端协作",
      workspacePath: "/tmp/demo-repo",
      members: [
        { botId: "lead-bot", role: "lead", handle: "lead", focus: "架构与审计" },
        { botId: "dev-bot", role: "dev", handle: "dev", focus: "后端实现" },
        { botId: "ops-bot", role: "ops", handle: "ops", focus: "上线与回滚" },
      ],
    });

    assert.equal(created.members.length, 3);
    assert.equal(created.orchestration.autonomousEnabled, true);
    assert.equal(created.orchestration.maxAutonomousHops, 50);
    assert.equal(created.orchestration.maxPingPongRounds, 10);

    // 模拟历史上含 deployProfile 与旧编排字段的 group.json（缺 maxPingPongRounds 应平滑回落至默认 10）
    const legacyPath = path.join(store.groupDir(created.id), "group.json");
    const rawLegacy = JSON.parse(await fs.readFile(legacyPath, "utf8")) as Record<string, unknown>;
    rawLegacy.deployProfile = { targetBranch: "main", requireApprovalBeforeDeploy: true };
    (rawLegacy.orchestration as Record<string, unknown>).blindReviewEnabled = true;
    delete (rawLegacy.orchestration as Record<string, unknown>).maxPingPongRounds;
    await fs.writeFile(legacyPath, JSON.stringify(rawLegacy, null, 2), "utf8");

    const fetched = await store.getGroup(created.id);
    assert.ok(fetched);
    assert.equal(fetched.name, "核心研发群");
    assert.equal("deployProfile" in fetched, false);
    assert.equal(fetched.orchestration.maxPingPongRounds, 10);

    const updated = await store.updateGroup(created.id, {
      name: "核心研发一组",
      orchestration: { maxAutonomousHops: 8, maxPingPongRounds: 10, guidelines: "直接给结论" },
    });
    assert.equal(updated.name, "核心研发一组");
    assert.equal(updated.orchestration.maxAutonomousHops, 8);
    assert.equal(updated.orchestration.maxPingPongRounds, 10);
    assert.equal(updated.orchestration.guidelines, "直接给结论");

    const clampedHigh = await store.updateGroup(created.id, {
      orchestration: { maxPingPongRounds: 99 },
    });
    assert.equal(clampedHigh.orchestration.maxPingPongRounds, 50);

    const clampedLow = await store.updateGroup(created.id, {
      orchestration: { maxPingPongRounds: 0 },
    });
    assert.equal(clampedLow.orchestration.maxPingPongRounds, 1);

    assert.equal(await store.deleteGroup(created.id), true);
    assert.equal(await store.getGroup(created.id), undefined);
  } finally {
    await cleanup();
  }
});

test("BotGroupStore 消息分段归档、beforeSeq/afterSeq 游标分页与超长截断", async () => {
  const { store, cleanup } = await createTempStore({ maxSegmentLines: 10 });
  try {
    const group = await store.createGroup({
      name: "分页测试群",
      members: [{ botId: "lead", role: "lead" }],
    });

    for (let i = 1; i <= 25; i += 1) {
      await store.appendMessage(group.id, {
        senderType: i % 2 === 0 ? "bot" : "user",
        senderName: i % 2 === 0 ? "Lead" : "Admin",
        kind: "chat",
        content: `第 ${i} 条消息`,
      });
    }

    // 超大消息应按字节截断并标记 truncated
    const huge = await store.appendMessage(group.id, {
      senderType: "bot",
      senderName: "Lead",
      kind: "chat",
      content: "中文内容测试".repeat(9_000),
    });
    assert.equal(huge.seq, 26);
    assert.equal(huge.truncated, true);
    assert.ok(Buffer.byteLength(huge.content, "utf8") <= BOTGROUP_MAX_MESSAGE_BYTES + 200);

    const index = await store.getMessageIndex(group.id);
    assert.equal(index.latestSeq, 26);
    assert.ok(index.segments.length >= 2, `期望至少归档 2 段，实际 ${index.segments.length}`);

    // 默认最新一页（limit=8）
    const page1 = await store.queryMessages(group.id, { limit: 8 });
    assert.equal(page1.messages.length, 8);
    assert.equal(page1.messages[0]!.seq, 19);
    assert.equal(page1.messages[7]!.seq, 26);
    assert.equal(page1.hasMore, true);

    // beforeSeq 向上翻页跨越归档分段
    const page2 = await store.queryMessages(group.id, { beforeSeq: 19, limit: 12 });
    assert.equal(page2.messages.length, 12);
    assert.equal(page2.messages[0]!.seq, 7);
    assert.equal(page2.messages[11]!.seq, 18);
    assert.equal(page2.hasMore, true);

    // afterSeq 增量拉取
    const delta = await store.queryMessages(group.id, { afterSeq: 22, limit: 20 });
    assert.deepEqual(
      delta.messages.map((m) => m.seq),
      [23, 24, 25, 26],
    );
    assert.equal(delta.hasMore, false);
  } finally {
    await cleanup();
  }
});

test("BotGroupStore.patchMessageMeta 原子合并更新 meta、保留已有字段并兼容归档分段", async () => {
  const { store, cleanup } = await createTempStore({ maxSegmentLines: 3, maxSegmentBytes: 64 * 1024 });
  try {
    const group = await store.createGroup({
      id: "patch-meta-group",
      name: "Meta 增量补丁测试群",
      members: [{ botId: "lead-bot", role: "lead", handle: "lead", focus: "架构" }],
    });

    const msg1 = await store.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "lead-bot",
      senderName: "Lead",
      kind: "chat",
      content: "第一条回复",
      meta: {
        memoryTrace: {
          mode: "fallback",
          repoMapIncluded: true,
          estimatedTokens: 120,
          latencyMs: 5,
          recalledEntries: [],
        },
        customKeep: "stay",
      },
    });
    // 再追加 3 条消息触发分段归档，使 msg1 落入归档分段
    await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "msg2" });
    await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "msg3" });
    const msg4 = await store.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "lead-bot",
      senderName: "Lead",
      kind: "chat",
      content: "第四条活跃段回复",
      meta: { existingFlag: true },
    });

    // 活跃段消息并发补丁 & 保留已有字段
    const [okActiveA, okActiveB, okArchive] = await Promise.all([
      store.patchMessageMeta(group.id, msg4.id, { memoryCapture: { turnId: msg4.id, capturedEntries: [{ id: "m1" }] } }),
      store.patchMessageMeta(group.id, msg4.id, { usage: { totalTokens: 42 } }),
      store.patchMessageMeta(group.id, msg1.id, { memoryCapture: { turnId: msg1.id, pendingProposals: [{ id: "p1" }] } }),
    ]);
    assert.equal(okActiveA, true);
    assert.equal(okActiveB, true);
    assert.equal(okArchive, true);

    // 不存在的群 / 消息 / 空补丁均静默返回 false
    assert.equal(await store.patchMessageMeta("missing-group", msg1.id, { a: 1 }), false);
    assert.equal(await store.patchMessageMeta(group.id, "gm-nonexistent", { a: 1 }), false);
    assert.equal(await store.patchMessageMeta(group.id, msg1.id, {}), false);

    const queried = await store.queryMessages(group.id, { limit: 10 });
    const reloaded1 = queried.messages.find((m) => m.id === msg1.id);
    const reloaded4 = queried.messages.find((m) => m.id === msg4.id);

    assert.equal(reloaded1?.meta?.customKeep, "stay");
    assert.ok(reloaded1?.meta?.memoryTrace, "必须保留已有 meta.memoryTrace");
    assert.deepEqual(reloaded1?.meta?.memoryCapture, { turnId: msg1.id, pendingProposals: [{ id: "p1" }] });

    assert.equal(reloaded4?.meta?.existingFlag, true);
    assert.deepEqual(reloaded4?.meta?.usage, { totalTokens: 42 });
    assert.deepEqual(reloaded4?.meta?.memoryCapture, { turnId: msg4.id, capturedEntries: [{ id: "m1" }] });
  } finally {
    await cleanup();
  }
});

test("BotGroupStore 增量维护与回溯补齐 pendingAsk 状态（抗中间消息干扰、管理员回复即清、旧索引兼容）", async () => {
  const { dir, store, cleanup } = await createTempStore({ maxSegmentLines: 3 });
  try {
    const group = await store.createGroup({
      name: "待拍板索引测试群",
      members: [
        { botId: "lead-bot", role: "lead", handle: "pm" },
        { botId: "dev-bot", role: "dev", handle: "dev" },
      ],
    });

    const emptyIdx = await store.getMessageIndex(group.id);
    assert.equal(emptyIdx.pendingAsk, false);
    assert.equal(emptyIdx.pendingAskQuestion, undefined);

    // 1. Bot 发起多行超长 askUser -> pendingAsk=true，去换行并截断
    const longQuestion = `请确认上线窗口：\n1. 方案 A（立即发布）\n2. 方案 B（今晚发布）\n${"补充说明".repeat(40)}`;
    const askMsg = await store.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "lead-bot",
      senderName: "产品经理",
      kind: "chat",
      content: "请管理员拍板",
      meta: {
        askUser: true,
        askUserQuestion: longQuestion,
        askUserOptions: ["方案 A", "方案 B"],
      },
    });

    let idx = await store.getMessageIndex(group.id);
    assert.equal(idx.pendingAsk, true);
    assert.ok(idx.pendingAskQuestion);
    assert.equal(idx.pendingAskQuestion.includes("\n"), false);
    assert.ok(idx.pendingAskQuestion.endsWith("…"));
    assert.ok([...idx.pendingAskQuestion].length <= 121);

    // 2. 中间夹杂系统消息、过程进度与另一成员补充发言（甚至触发分段归档） -> 仍保持 pendingAsk=true
    await store.appendMessage(group.id, {
      senderType: "system",
      senderName: "系统",
      kind: "system_notice",
      content: "成员状态同步完成",
    });
    await store.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "dev-bot",
      senderName: "研发",
      kind: "bot_progress",
      content: "正在检查单测结果…",
    });
    await store.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "dev-bot",
      senderName: "研发",
      kind: "chat",
      content: "补充：后端单测已全绿，随时可发。",
    });

    idx = await store.getMessageIndex(group.id);
    assert.equal(idx.pendingAsk, true);
    assert.ok(idx.pendingAskQuestion?.startsWith("请确认上线窗口： 1. 方案 A"));

    // 3. 模拟旧版 messages.index.json 缺 pendingAsk 字段 -> 新实例首次读取可跨最近分段回溯补齐
    const indexPath = path.join(dir, "botgroups", group.id, "messages.index.json");
    const rawIndex = JSON.parse(await fs.readFile(indexPath, "utf8")) as Record<string, unknown>;
    delete rawIndex.pendingAsk;
    delete rawIndex.pendingAskQuestion;
    await fs.writeFile(indexPath, JSON.stringify(rawIndex, null, 2), "utf8");

    const coldStore = new BotGroupStore(dir, { maxSegmentLines: 3 });
    const backfilledIdx = await coldStore.getMessageIndex(group.id);
    assert.equal(backfilledIdx.pendingAsk, true);
    assert.ok(backfilledIdx.pendingAskQuestion?.startsWith("请确认上线窗口： 1. 方案 A"));

    // 4. 普通管理员消息（无定向核销）不再误清 pendingAsks；通过 settlePendingAsk 原子核销后才清除
    await store.appendMessage(group.id, {
      senderType: "user",
      senderName: "管理员",
      kind: "chat",
      content: "顺便看下发布日志",
    });
    idx = await store.getMessageIndex(group.id);
    assert.equal(idx.pendingAsk, true);
    assert.equal(idx.pendingAsks?.length, 1);

    const settled = await store.settlePendingAsk(
      group.id,
      { seq: askMsg.seq },
      { status: "resolved", resolvedBySeq: idx.latestSeq, resolvedReply: "选择方案 1：立即发布" },
    );
    assert.equal(settled.settled, true);
    assert.equal(settled.alreadySettled, false);
    idx = await store.getMessageIndex(group.id);
    assert.equal(idx.pendingAsk, false);
    assert.equal(idx.pendingAskQuestion, undefined);
    assert.deepEqual(idx.pendingAsks, []);

    // 5. 若通过 patchMessageMeta 撤销 askUser 状态，索引同步刷新
    const askMsg2 = await store.appendMessage(group.id, {
      senderType: "bot",
      senderBotId: "lead-bot",
      senderName: "产品经理",
      kind: "chat",
      content: "二次确认",
      meta: { askUser: true, askUserQuestion: "是否跳过灰阶？" },
    });
    assert.equal((await store.getMessageIndex(group.id)).pendingAsk, true);
    await store.patchMessageMeta(group.id, askMsg2.id, { askUser: false });
    const afterPatchIdx = await store.getMessageIndex(group.id);
    assert.equal(afterPatchIdx.pendingAsk, false);
    assert.equal(afterPatchIdx.pendingAskQuestion, undefined);
    assert.ok(askMsg.id !== askMsg2.id);
  } finally {
    await cleanup();
  }
});

test("BotGroupStore 多卡 pendingAsks 有界上限(100)、原子结算幂等、clearPendingAsks 与老卡防复活回填", async () => {
  const { dir, store, cleanup } = await createTempStore({ maxSegmentLines: 6 });
  try {
    const group = await store.createGroup({
      name: "多卡存储测试群",
      members: [
        { botId: "pm-bot", role: "lead", handle: "pm" },
        { botId: "dev-bot", role: "dev", handle: "dev" },
      ],
    });

    // 1. 连续写入 102 张 ask_user 卡，验证 pendingAsks 上限 100（淘汰最早 2 张）且每张默认 askUserStatus=pending
    const asks = [];
    for (let i = 1; i <= 102; i += 1) {
      const msg = await store.appendMessage(group.id, {
        senderType: "bot",
        senderBotId: i % 2 === 0 ? "dev-bot" : "pm-bot",
        senderName: i % 2 === 0 ? "研发" : "PM",
        kind: "chat",
        content: `提问 ${i}`,
        meta: {
          askUser: true,
          askUserQuestion: `待拍板问题 ${i}`,
          askUserOptions: [`方案 ${i}A`, `方案 ${i}B`],
        },
      });
      assert.equal(msg.meta?.askUserStatus, "pending");
      asks.push(msg);
    }

    let idx = await store.getMessageIndex(group.id);
    assert.equal(idx.pendingAsk, true);
    assert.equal(idx.pendingAsks?.length, 100);
    assert.equal(idx.pendingAsks?.[0]?.seq, asks[2]!.seq);
    assert.equal(idx.pendingAsks?.at(-1)?.seq, asks[101]!.seq);

    // 2. 写入普通 user 消息不清空任何待拍板卡
    await store.appendMessage(group.id, {
      senderType: "user",
      senderName: "管理员",
      kind: "chat",
      content: "先看下你们的进度",
    });
    idx = await store.getMessageIndex(group.id);
    assert.equal(idx.pendingAsks?.length, 100);

    // 3. 归档段中的卡片（asks[2]）可通过 settlePendingAsk 定向核销，且重复核销保持幂等不覆写
    const settleFirst = await store.settlePendingAsk(
      group.id,
      { seq: asks[2]!.seq },
      { status: "resolved", resolvedBySeq: idx.latestSeq, resolvedReply: "按方案 3A 推进" },
    );
    assert.equal(settleFirst.found, true);
    assert.equal(settleFirst.settled, true);
    assert.equal(settleFirst.alreadySettled, false);
    assert.equal(settleFirst.currentStatus, "resolved");
    assert.equal(settleFirst.pendingAsks.length, 99);

    const settleRepeat = await store.settlePendingAsk(
      group.id,
      { messageId: asks[2]!.id },
      { status: "dismissed", reason: "should_not_overwrite" },
    );
    assert.equal(settleRepeat.found, true);
    assert.equal(settleRepeat.settled, false);
    assert.equal(settleRepeat.alreadySettled, true);
    assert.equal(settleRepeat.currentStatus, "resolved");
    assert.equal(settleRepeat.resolvedBySeq, idx.latestSeq);

    // 4. clearPendingAsks 一次性忽略清空剩余全部待拍板卡
    const cleared = await store.clearPendingAsks(group.id, "context_reset");
    assert.equal(cleared.changes.length, 99);
    assert.equal(cleared.pendingAsks.length, 0);
    idx = await store.getMessageIndex(group.id);
    assert.equal(idx.pendingAsk, false);
    assert.equal(idx.pendingAsks?.length, 0);

    // 5. 模拟历史老群迁移：存在无 askUserStatus 的老 ask_user，其后已有 user 消息 -> 清理 index 后冷启回填绝不复活
    const legacyGroup = await store.createGroup({
      name: "老卡防复活测试群",
      members: [{ botId: "pm-bot", role: "lead", handle: "pm" }],
    });
    const legacyDir = store.groupDir(legacyGroup.id);
    const legacyMessages = [
      {
        seq: 1,
        id: "gm-legacy-1",
        groupId: legacyGroup.id,
        senderType: "bot",
        senderBotId: "pm-bot",
        senderName: "PM",
        kind: "chat",
        mentions: [],
        content: "历史待确认",
        meta: { askUser: true, askUserQuestion: "旧版本问题" }, // 故意缺少 askUserStatus
        createdAt: "2026-11-01T00:00:00.000Z",
      },
      {
        seq: 2,
        id: "gm-legacy-2",
        groupId: legacyGroup.id,
        senderType: "user",
        senderName: "管理员",
        kind: "chat",
        mentions: [],
        content: "选择方案 1",
        createdAt: "2026-11-01T00:01:00.000Z",
      },
    ];
    await fs.writeFile(
      path.join(legacyDir, "messages.ndjson"),
      `${legacyMessages.map((m) => JSON.stringify(m)).join("\n")}\n`,
      "utf8",
    );
    await fs.writeFile(
      path.join(legacyDir, "messages.index.json"),
      JSON.stringify({
        latestSeq: 2,
        totalCount: 2,
        rollingSummary: "",
        segments: [],
        updatedAt: "2026-11-01T00:01:00.000Z",
      }),
      "utf8",
    );

    const coldStore = new BotGroupStore(dir);
    const legacyIdx = await coldStore.getMessageIndex(legacyGroup.id);
    assert.equal(legacyIdx.pendingAsk, false);
    assert.deepEqual(legacyIdx.pendingAsks, []);
    const legacyInspect = await coldStore.inspectAskMessage(legacyGroup.id, { seq: 1 });
    assert.equal(legacyInspect.found, true);
    assert.equal(legacyInspect.status, "resolved");
  } finally {
    await cleanup();
  }
});

test("协作群默认全局并发 8，提及限 6 人、委派限 5 人，保留手动并发上限", () => {
  assert.equal(parseGlobalSettings(undefined).maxGlobalConcurrency, 8);
  assert.equal(parseGlobalSettings({ maxGlobalConcurrency: 4 }).maxGlobalConcurrency, 4);
  assert.equal(BOTGROUP_MAX_MENTIONS_PER_TURN, 6);
  assert.equal(BOTGROUP_MAX_DELEGATES_PER_TURN, 5);
});
