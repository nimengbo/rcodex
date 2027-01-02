import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import type { BotGroupStreamEvent } from "./botgroup/botgroup-types.js";
import { loadGatewayConfig } from "./config.js";
import { handleGatewayMemoryRoute } from "./gateway-memory-route.js";
import { GatewayMemoryService } from "./gateway-memory-service.js";
import { GatewayMemoryStore } from "./gateway-memory-store.js";
import { MemoryBridgeService } from "./memory-bridge/memory-bridge-service.js";
import { resolveCanonicalProjectId } from "./memory-bridge/memory-bridge-types.js";
import { RejectionFingerprintMatcher } from "./memory-bridge/memory-fingerprint.js";
import { handleMemoryGovernanceRoute } from "./memory-bridge/memory-governance-route.js";
import { MemoryGovernanceService } from "./memory-bridge/memory-governance-service.js";
import type { ServerMessage } from "./protocol.js";
import type { StoredProviderConfig } from "./provider-config.js";
import type { RemoteSession } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import { TaskBotStore } from "./taskbot-store.js";

const execFileAsync = promisify(execFile);

async function createTempGitRepo(): Promise<{ dir: string; repoDir: string; projectId: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-gov-repo-"));
  const repoDir = path.join(dir, "demo-repo");
  await fs.mkdir(path.join(repoDir, "src", "auth"), { recursive: true });
  await execFileAsync("git", ["init"], { cwd: repoDir });
  await execFileAsync("git", ["config", "user.name", "Test"], { cwd: repoDir });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
  await fs.writeFile(path.join(repoDir, "src", "auth", "token.ts"), "export const v = 1;\n", "utf8");
  await execFileAsync("git", ["add", "."], { cwd: repoDir });
  await execFileAsync("git", ["commit", "-m", "init"], { cwd: repoDir });
  const resolved = await resolveCanonicalProjectId(repoDir);
  return { dir, repoDir, projectId: resolved.projectId };
}

test("防复燃指纹双层匹配（L1 SHA-256 + L2 SimHash/Jaccard）与 8s Undo 摘除闭环", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-fp-"));
  try {
    const matcher = new RejectionFingerprintMatcher();
    matcher.createAndAdd({
      scope: "bot_global",
      botId: "bot-a",
      sourceEntryId: "mem_1",
      title: "部署前端必须清理 CDN 缓存",
      content: "每次发布 Console 静态文件后必须刷新 CDN 缓存，否则用户加载旧 bundle",
    });

    // bot_global 指纹跨项目约束同 Bot 的 bot_project 自动沉淀
    const start = performance.now();
    const hit = matcher.match({
      scope: "bot_project",
      botId: "bot-a",
      projectId: "proj-1",
      title: "部署前端必须清理 CDN 缓存",
      content: "每次发布 Console 静态文件后需要刷新 CDN 缓存，防止用户加载旧 bundle",
    });
    const elapsedMs = performance.now() - start;
    assert.ok(hit, "SimHash + Jaccard 应命中近似表述");
    assert.ok(elapsedMs < 20, `匹配耗时过高: ${elapsedMs}ms`);

    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
    });
    await bridge.initialize();
    const gov = new MemoryGovernanceService({ bridge });

    const created = await gov.createEntry({
      title: "禁用旧版接口",
      content: "所有新前端页面禁止再调用旧版同步接口，统一改走异步任务流。",
      scope: "project",
      projectId: "proj-1",
    });
    assert.ok(created.entry);
    const entryId = created.entry.id;

    // 遗忘后写入防复燃指纹，自动沉淀被静默拦截
    await gov.forgetEntry(entryId, { version: created.entry.version, reason: "不再适用" });
    const suppressed = await bridge.proposeInternal(
      { projectId: "proj-1" },
      {
        kind: "decision",
        title: "禁用旧版接口",
        content: "所有新前端页面禁止再调用旧版同步接口，统一改走异步任务流。",
      },
    );
    assert.equal(suppressed.outcome, "suppressed");

    // 模拟 8s Undo 恢复：摘除关联指纹，后续可重新生效
    const restored = await gov.restoreEntry(entryId);
    assert.equal(restored.entry.status, "active");
    assert.equal(bridge.governanceStore.fingerprintMatcher.listAll().length, 0);

    bridge.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("规则冲突隔离（严禁入 active Prompt）与三选一裁决 + 改域原子迁移 + 永久删除门禁", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-conf-"));
  try {
    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
    });
    await bridge.initialize();
    const gov = new MemoryGovernanceService({ bridge });

    const base = await gov.createEntry({
      title: "会话事件窗口规范",
      content: "复用会话时必须使用增量指纹切片，禁止直接按数组下标硬切历史事件。",
      scope: "project",
      kind: "decision",
      projectId: "proj-x",
      pinned: true,
      relatedPaths: ["services/gateway/src/botgroup/botgroup-service.ts"],
    });
    assert.ok(base.entry);

    // 冲突新规入队 conflicts.json，不得污染 active 列表或 Prompt 召回
    const conflicting = await bridge.proposeInternal(
      { projectId: "proj-x" },
      {
        kind: "decision",
        title: "会话事件窗口规范调整",
        content: "复用会话时改为直接按固定 500 条下标切片，不再使用指纹切片。",
        relatedPaths: ["services/gateway/src/botgroup/botgroup-service.ts"],
      },
    );
    assert.equal(conflicting.outcome, "conflict_detected");
    assert.ok(conflicting.conflictId);

    const openConflicts = await gov.listConflicts({ status: "open" });
    assert.equal(openConflicts.total, 1);

    const activeList = await gov.listEntries({ scope: "project", projectId: "proj-x", status: "active" });
    assert.equal(activeList.items.length, 1);
    assert.equal(activeList.items[0]!.id, base.entry.id);

    // keep_new 替换置顶铁律需 confirmOverridePinned
    await assert.rejects(
      () =>
        gov.resolveConflict(conflicting.conflictId!, {
          strategy: "keep_new",
          expectedExistingVersion: base.entry!.version,
        }),
      (err: unknown) => (err as { code?: string }).code === "memory_pinned_confirm_required",
    );

    const resolved = await gov.resolveConflict(conflicting.conflictId!, {
      strategy: "keep_new",
      expectedExistingVersion: base.entry.version,
      confirmOverridePinned: true,
    });
    assert.equal(resolved.conflict.status, "resolved");
    assert.ok(resolved.entry);
    assert.equal(resolved.entry.pinned, true);

    // 旧条目已进入回收站（superseded），此时才允许永久删除
    await assert.rejects(
      () => gov.permanentDeleteEntry(resolved.entry!.id, { confirmed: true }),
      (err: unknown) => (err as { code?: string }).code === "memory_must_forget_first",
    );
    await gov.permanentDeleteEntry(base.entry.id, { confirmed: true });

    // 改域迁移：project -> bot_project（保持 ID 不变、先写新路径再删旧路径）
    const oldUri = resolved.entry.uri;
    const migrated = await gov.patchEntry(resolved.entry.id, {
      version: resolved.entry.version,
      targetScope: "bot_project",
      targetBotId: "rd-dev-claude",
      targetProjectId: "proj-x",
      confirmPinned: true,
    });
    assert.equal(migrated.entry.id, resolved.entry.id);
    assert.equal(migrated.entry.scope, "bot_project");
    assert.equal(migrated.migratedFromUri, oldUri);
    await assert.rejects(() => fs.stat(bridge.governanceStore.entryDiskPath(oldUri)));
    await fs.stat(bridge.governanceStore.entryDiskPath(migrated.entry.uri));

    bridge.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("L3 宪法提案并发锁、beforeHash 防漂移、10 分钟回滚及越界路径拦截", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-l3-"));
  try {
    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const { bot } = await taskBotStore.createBot({
      name: "Dev Bot",
      provider: "codex",
      soul: "初始人设铁律：严禁越权。",
    });

    const bridge = new MemoryBridgeService({
      dataDir,
      taskBotStore,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
    });
    await bridge.initialize();

    // 1. bot_skill 路径穿越校验
    await assert.rejects(
      () =>
        bridge.constitutionApplier.createProposal({
          targetType: "bot_skill",
          title: "越界测试",
          content: "非法路径尝试写入外部目录",
          scopeContext: { botId: bot.id },
          targetFilePath: "../../etc/passwd.md",
        }),
      (err: unknown) => (err as { code?: string }).code === "memory_uri_forbidden",
    );

    // 2. bot_soul 提案审批 -> 并发双击保护 -> 10 分钟内校验哈希回滚
    const proposal = await bridge.constitutionApplier.createProposal({
      targetType: "bot_soul",
      title: "补充代码质量铁律",
      content: "初始人设铁律：严禁越权。\n新增：所有 API 返回前必须做敏感凭据脱敏。",
      scopeContext: { botId: bot.id },
      rationale: "近 7 天命中 4 次",
    });

    const [first, second] = await Promise.allSettled([
      bridge.constitutionApplier.decideProposal(proposal.id, { decision: "approve" }),
      bridge.constitutionApplier.decideProposal(proposal.id, { decision: "approve" }),
    ]);
    assert.equal(first.status, "fulfilled");
    assert.equal(second.status, "rejected");
    assert.equal((second.reason as { code?: string }).code, "proposal_already_decided");

    const updatedCore = await taskBotStore.readCoreFiles(bot.id);
    assert.match(updatedCore.soul, /敏感凭据脱敏/);
    const rollbackToken = first.value.proposal.rollbackToken!;
    assert.ok(rollbackToken);

    // 若批准后人工手工改了 SOUL.md，回滚必须拒绝防覆盖
    await taskBotStore.writeCoreFiles(bot.id, { soul: "管理员手工改写内容" });
    await assert.rejects(
      () => bridge.constitutionApplier.revertProposal(proposal.id, rollbackToken),
      (err: unknown) => (err as { code?: string }).code === "proposal_target_drifted",
    );

    // 恢复为批准后内容再测试正常回滚
    await taskBotStore.writeCoreFiles(bot.id, { soul: updatedCore.soul });
    const reverted = await bridge.constitutionApplier.revertProposal(proposal.id, rollbackToken);
    assert.equal(reverted.proposal.status, "reverted");
    const afterRevertCore = await taskBotStore.readCoreFiles(bot.id);
    assert.equal(afterRevertCore.soul, "初始人设铁律：严禁越权。");

    bridge.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("Stale 批处理防误触、Repo Map 10s 手动冷却、聊天轻交互与 Step 2 旧库退场迁移", async () => {
  const { dir, repoDir, projectId } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-p2a-"));
  let gatewayMemory: GatewayMemoryService | undefined;
  try {
    // 准备旧 memory.sqlite 数据，验证 Step 2 只读保留 + 幂等迁移
    const legacyDbPath = path.join(dataDir, "gateway-memory", "memory.sqlite");
    const legacyStore = new GatewayMemoryStore(legacyDbPath);
    await legacyStore.ready();
    await legacyStore.saveEntry({
      kind: "preference",
      scope: "personal",
      projectId: null,
      subject: "输出语言偏好",
      text: "回复全程使用中文并带 token=sk-" + "legacysecret1234567890 示例脱敏",
      aliases: [],
      source: { eventId: "ev_1", role: "user", excerpt: "回复使用中文", observedAt: new Date().toISOString() },
    });

    gatewayMemory = new GatewayMemoryService(
      legacyStore,
      { list: () => [], get: () => undefined },
      { legacyMode: "readonly" },
    );
    await gatewayMemory.initialize();

    // Step 2 readonly：prepare 返回空；旧 REST 写接口返回 410，GET 正常
    const prep = await gatewayMemory.prepare({
      sessionId: "s1",
      providerId: "default",
      sourceId: "src1",
      prompt: "任何输入",
      runtime: "codex",
    });
    assert.equal(prep.available, false);
    assert.equal(prep.referenceText, "");

    const legacyWriteRes = await handleGatewayMemoryRoute(
      {
        method: "POST",
        pathname: "/memory/entries",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      gatewayMemory,
      { legacyMode: "readonly" },
    );
    assert.equal(legacyWriteRes?.status, 410);
    assert.equal((legacyWriteRes?.body as { error: string }).error, "legacy_memory_retired");

    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const { bot } = await taskBotStore.createBot({
      name: "Dev",
      provider: "codex",
      workspacePath: repoDir,
      memory: "历史 BOT 规则：重要变更前跑 typecheck。",
    });
    const groupStore = new BotGroupStore(dataDir);
    await groupStore.ensureRoot();
    const group = await groupStore.createGroup({
      name: "研发群",
      workspacePath: repoDir,
      worktreeMode: "direct",
      members: [{ botId: bot.id, role: "lead", handle: "dev" }],
    });

    const bridge = new MemoryBridgeService({
      dataDir,
      taskBotStore,
      turnCaptureMode: "legacy_turn",
      repoMapDebounceMs: 0,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
    });
    await bridge.initialize();
    await bridge.repoMapSync.syncNow(repoDir, "manual");
    const gov = new MemoryGovernanceService({ bridge, taskBotStore, botGroupStore: groupStore });

    // 1. 旧库幂等只读迁移（重复执行不产生重复条目且脱敏生效）
    const preview = await gov.previewLegacyMigration();
    assert.equal(preview.sqliteEntryCount, 1);
    assert.equal(preview.botMemoryFilesCount, 1);
    assert.equal(preview.pendingCount, 2);

    const mig1 = await gov.runLegacyMigration();
    assert.equal(mig1.importedCount, 2);
    assert.ok(mig1.redactedSecretCount >= 1);
    const mig2 = await gov.runLegacyMigration();
    assert.equal(mig2.importedCount, 0);
    assert.equal(mig2.skippedDuplicateCount, 2);

    // 校验原 sqlite 文件未被删除且条目保留
    const verifyDb = new DatabaseSync(legacyDbPath, { readOnly: true });
    const countRow = verifyDb.prepare("SELECT count(*) AS c FROM entries").get() as { c: number };
    assert.equal(countRow.c, 1);
    verifyDb.close();

    // 2. /memory/v2/* 路由端到端：chatRemember 纯凭据 422 拦截 + 正常写入 + forget-candidates
    const secretRemember = await handleMemoryGovernanceRoute(
      {
        method: "POST",
        pathname: "/memory/v2/chat/remember",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({
          channel: "botgroup",
          groupId: group.id,
          projectId,
          rawText: "api_key=sk-" + "1234567890abcdef123456",
        }),
      },
      gov,
      bridge,
    );
    assert.equal(secretRemember?.statusCode, 422);

    const okRemember = await handleMemoryGovernanceRoute(
      {
        method: "POST",
        pathname: "/memory/v2/chat/remember",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({
          channel: "botgroup",
          groupId: group.id,
          projectId,
          rawText: "所有异步任务必须使用可取消信号并避免轮询。",
          pinned: true,
        }),
      },
      gov,
      bridge,
    );
    assert.equal(okRemember?.statusCode, 201);
    const rememberedId = (okRemember?.body as { entry: { id: string } }).entry.id;

    // 3. Stale 标脏 + stale/batch Pinned 保护
    await gov.markStale({ id: rememberedId, reason: "测试标脏" });
    const batchRejected = await handleMemoryGovernanceRoute(
      {
        method: "POST",
        pathname: "/memory/v2/stale/batch",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ action: "forget", entryIds: [rememberedId] }),
      },
      gov,
      bridge,
    );
    assert.equal(batchRejected?.statusCode, 409);

    // 4. Repo Map 10s 冷却保护
    const firstSync = await handleMemoryGovernanceRoute(
      {
        method: "POST",
        pathname: `/memory/v2/repo-map/${projectId}/sync`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      gov,
      bridge,
    );
    assert.ok(firstSync?.statusCode === 200 || firstSync?.statusCode === 202);
    const cooldownSync = await handleMemoryGovernanceRoute(
      {
        method: "POST",
        pathname: `/memory/v2/repo-map/${projectId}/sync`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      gov,
      bridge,
    );
    assert.equal(cooldownSync?.statusCode, 429);

    // 5. BOT 群对话流推送 "memory" 事件（低信号静默，实质产出推送）
    const sessionsById = new Map<string, RemoteSession>();
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    let seqId = 0;
    const fakeSessions = {
      startSession: async (input: { title?: string; provider?: string; workspacePath: string }) => {
        const id = `sess_${++seqId}`;
        const now = new Date().toISOString();
        const session = {
          id,
          sessionType: "development",
          title: input.title ?? id,
          status: "completed",
          provider: input.provider ?? "codex",
          workspacePath: input.workspacePath,
          createdAt: now,
          updatedAt: now,
          events: [],
          approvals: [],
        } as unknown as RemoteSession;
        sessionsById.set(id, session);
        eventsBySession.set(id, [
          {
            seq: 1,
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: {
                    type: "agentMessage",
                    phase: "final_answer",
                    text: "已完成 src/auth/token.ts 校验加固：对空串与畸形 Bearer 头统一返回 false。",
                  },
                },
              },
            },
          } as unknown as SessionTimelineEntry,
        ]);
        return session;
      },
      getSessionById: (id: string) => sessionsById.get(id),
      waitForSessionTerminal: async (id: string) => sessionsById.get(id)!,
      listRecentSessionEvents: (id: string) => eventsBySession.get(id) ?? [],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: (_l: (m: ServerMessage) => void) => () => {},
    };
    const streamEvents: BotGroupStreamEvent[] = [];
    const bgService = new BotGroupService({
      store: groupStore,
      taskBotStore,
      sessions: fakeSessions,
      memoryBridge: bridge,
    });
    const unsub = bgService.subscribe(group.id, (ev) => streamEvents.push(ev));
    await bgService.sendGroupMessage(group.id, { content: "@dev 请加固 token.ts 校验" });
    await bgService.waitForIdle();
    await new Promise((r) => setTimeout(r, 40));
    unsub();

    const memEvent = streamEvents.find((e) => e.type === "memory");
    assert.ok(memEvent, "实质回合应广播 memory.turn_captured 事件");
    assert.equal((memEvent.payload as { eventType: string }).eventType, "memory.turn_captured");

    // 验证 config 默认 legacyMemoryMode === "readonly"
    const cfg = loadGatewayConfig({} as NodeJS.ProcessEnv);
    assert.equal(cfg.legacyMemoryMode, "readonly");

    bgService.dispose();
    bridge.dispose();
  } finally {
    await gatewayMemory?.close().catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("P1 架构走查缺陷回归：OpenViking 防复活、显式 scope、Trace 持久化、旧库零写及 L3 目标门禁", async () => {
  const { dir, repoDir, projectId } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-p1-data-"));
  let disabledStore: GatewayMemoryStore | undefined;
  let readonlyNoFileStore: GatewayMemoryStore | undefined;
  let readonlyWithFileStore: GatewayMemoryStore | undefined;
  let readonlyLegacySvc: GatewayMemoryService | undefined;

  try {
    // 1. disabled 与 无文件 readonly 绝不初始化写库；readonly 下写方法 410 拦截
    const missingDisabledPath = path.join(dataDir, "disabled-dir", "memory.sqlite");
    disabledStore = new GatewayMemoryStore(missingDisabledPath, { mode: "disabled" });
    await disabledStore.ready();
    await assert.rejects(() => disabledStore!.listEntries(), /legacy_memory_disabled/);
    const disabledExists = await fs.stat(path.dirname(missingDisabledPath)).then(() => true).catch(() => false);
    assert.equal(disabledExists, false, "disabled 模式不应创建旧库目录");

    const missingRoPath = path.join(dataDir, "ro-missing", "memory.sqlite");
    readonlyNoFileStore = new GatewayMemoryStore(missingRoPath, { mode: "readonly" });
    await readonlyNoFileStore.ready();
    const emptyPage = await readonlyNoFileStore.listEntries();
    assert.equal(emptyPage.total, 0);
    const roDirExists = await fs.stat(path.dirname(missingRoPath)).then(() => true).catch(() => false);
    assert.equal(roDirExists, false, "readonly 无历史库文件时不应写盘建库");

    const seedPath = path.join(dataDir, "ro-existing", "memory.sqlite");
    const seedStore = new GatewayMemoryStore(seedPath, { mode: "legacy" });
    await seedStore.ready();
    await seedStore.saveEntry({
      kind: "decision",
      scope: "personal",
      projectId: null,
      subject: "历史只读校验",
      text: "只读挂载时不允许修改 schema 或写入",
      aliases: [],
      source: { eventId: "ev_ro_1", role: "user", excerpt: "只读测试", observedAt: new Date().toISOString() },
    });
    await seedStore.close();

    readonlyWithFileStore = new GatewayMemoryStore(seedPath, { mode: "readonly" });
    await readonlyWithFileStore.ready();
    const roEntries = await readonlyWithFileStore.listEntries();
    assert.equal(roEntries.total, 1);

    readonlyLegacySvc = new GatewayMemoryService(
      readonlyWithFileStore,
      { list: () => [], get: () => undefined },
      { legacyMode: "readonly" },
    );
    await readonlyLegacySvc.initialize();
    await assert.rejects(() => readonlyLegacySvc!.configure({ mode: "automatic", revision: 1 }), /旧版记忆写入已下线/);
    await assert.rejects(() => readonlyLegacySvc!.importText({ text: "禁止导入" }), /旧版记忆写入已下线/);
    await assert.rejects(() => readonlyLegacySvc!.save({}), /旧版记忆写入已下线/);
    await assert.rejects(() => readonlyLegacySvc!.remove("x", 1), /旧版记忆写入已下线/);

    // 2. 构建带 Mock OpenViking 服务的 Bridge & Governance
    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const { bot } = await taskBotStore.createBot({
      name: "Reviewer",
      provider: "codex",
      workspacePath: repoDir,
    });

    const deletedUris: string[] = [];
    const replacedTagCalls: Array<{ uri: string; tags: string[] }> = [];
    let mockSearchHits: Array<{ uri: string; score: number; tags: string[]; abstract: string }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "ok", version: "1.9.0" }), { status: 200 });
      }
      if (url.includes("/api/v1/search/find")) {
        return new Response(JSON.stringify({ status: "ok", result: { memories: mockSearchHits, resources: [], skills: [] } }), { status: 200 });
      }
      if (url.includes("/api/v1/fs?") && init?.method === "DELETE") {
        const u = new URL(url);
        deletedUris.push(u.searchParams.get("uri") ?? "");
        return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
      }
      if (url.includes("/api/v1/content/set_tags")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { uri: string; tags: string[] };
        replacedTagCalls.push(body);
        return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: "ok", result: {} }), { status: 200 });
    };

    const bridge = new MemoryBridgeService({
      dataDir,
      taskBotStore,
      repoMapDebounceMs: 0,
      fetchImpl: mockFetch,
      openViking: {
        enabled: false,
        baseUrl: "http://127.0.0.1:19999",
        requestTimeoutMs: 2000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 10_000,
      },
    });
    await bridge.initialize();
    const gov = new MemoryGovernanceService({ bridge });

    // 单独模拟旧治理流程的远程传输层，启用原生引擎会关闭冲突和回收站治理。
    bridge.client.isConfigured = () => true;
    bridge.canAccessRemoteUri = () => true;
    // 2a. 手动建条显式 scope（带 projectId + botId 时选 bot_global 与 user 不错域）
    const globalCreated = await gov.createEntry({
      title: "跨项目 Bot 全局规范",
      content: "所有项目都必须优先输出可复现的验证命令与结果。",
      scope: "bot_global",
      projectId,
      botId: bot.id,
    });
    assert.equal(globalCreated.entry?.scope, "bot_global");
    assert.match(globalCreated.entry?.uri ?? "", new RegExp(`viking://agent/bots/${bot.id}/global/`));

    const userCreated = await gov.createEntry({
      title: "用户全局回复习惯",
      content: "所有回答保持简洁并附带可点击路径链接。",
      scope: "user",
      projectId,
      botId: bot.id,
    });
    assert.equal(userCreated.entry?.scope, "user");
    assert.match(userCreated.entry?.uri ?? "", /^viking:\/\/user\//);

    // 2b. mapOpenVikingHit 过滤 forgotten / superseded；purgeTrash 同步 deleteFs；keep_new 同步 setTags
    mockSearchHits = [
      { uri: `viking://resources/projects/${projectId}/decisions/deleted.md`, score: 0.9, tags: ["status=forgotten", "scope=project"], abstract: "已删除条目" },
      { uri: `viking://resources/projects/${projectId}/decisions/old.md`, score: 0.85, tags: ["status=superseded", "scope=project"], abstract: "已替代条目" },
      { uri: globalCreated.entry!.uri, score: 0.8, tags: ["status=active", "scope=bot_global"], abstract: "正常条目" },
    ];
    const searchRes = await bridge.search({ projectId, botId: bot.id }, "规范", { limit: 10 });
    assert.equal(searchRes.some((h) => h.uri.includes("deleted.md")), false);
    assert.equal(searchRes.some((h) => h.uri.includes("old.md")), false);
    assert.equal(searchRes.some((h) => h.uri === globalCreated.entry!.uri), true);

    const forgotten = await gov.forgetEntry(userCreated.entry!.id, { version: userCreated.entry!.version });
    const purged = await gov.purgeTrash({ mode: "all", confirmed: true });
    assert.ok(purged.purgedIds.includes(forgotten.entry.id));
    assert.ok(deletedUris.includes(userCreated.entry!.uri), "purgeTrash 应同步删除 OpenViking 远端文件");

    const oldEntry = await gov.createEntry({
      title: "接口鉴权保护规范",
      content: "在 gateway-http-utils 中必须统一鉴权保护全部接口，禁止绕过。",
      scope: "project",
      kind: "decision",
      projectId,
      pinned: true,
      relatedPaths: ["services/gateway/src/routes/gateway-http-utils.ts"],
    });
    const conflictCreated = await gov.createEntry({
      title: "接口鉴权保护规范调整",
      content: "在 gateway-http-utils 中改为对静态白名单路径不再使用统一鉴权，改为旁路处理。",
      scope: "project",
      kind: "decision",
      projectId,
      relatedPaths: ["services/gateway/src/routes/gateway-http-utils.ts"],
    });
    assert.ok(conflictCreated.conflictId);
    replacedTagCalls.length = 0;
    await gov.resolveConflict(conflictCreated.conflictId!, {
      strategy: "keep_new",
      expectedExistingVersion: oldEntry.entry!.version,
      confirmOverridePinned: true,
    });
    assert.ok(
      replacedTagCalls.some((c) => c.uri === oldEntry.entry!.uri && c.tags.includes("status=superseded")),
      "keep_new 应把旧条目 status=superseded 标签同步给 OpenViking",
    );

    // 3. L3 提案目标校验：未知 botId 返 404；repo-map 与跨作用域 targetUri 拦截
    await assert.rejects(
      () =>
        bridge.constitutionApplier.createProposal({
          targetType: "bot_soul",
          title: "越权改不存在 Bot",
          content: "尝试写入不存在 Bot 的人设内容。",
          scopeContext: { botId: "non-existent-bot" },
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 404,
    );
    await assert.rejects(
      () =>
        bridge.constitutionApplier.createProposal({
          targetType: "project_constitution",
          title: "污染结构地图",
          content: "禁止写入 repo-map 路径的正文内容。",
          scopeContext: { projectId },
          targetUri: `viking://resources/projects/${projectId}/repo-map/index.md`,
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 400,
    );
    await assert.rejects(
      () =>
        bridge.constitutionApplier.createProposal({
          targetType: "project_constitution",
          title: "跨项目越权",
          content: "禁止写到其他项目的 URI 正文内容。",
          scopeContext: { projectId },
          targetUri: "viking://resources/projects/other-project/decisions/hijack.md",
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 403,
    );

    // 4. BotGroupService 持久化 recalled.trace 到回复消息 meta.memoryTrace
    const groupStore = new BotGroupStore(dataDir);
    await groupStore.ensureRoot();
    const group = await groupStore.createGroup({
      name: "回归群",
      workspacePath: repoDir,
      worktreeMode: "direct",
      members: [{ botId: bot.id, role: "lead", handle: "reviewer" }],
    });
    const fakeSession = {
      id: "sess_trace_1",
      sessionType: "development",
      title: "trace-check",
      status: "completed",
      provider: "codex",
      workspacePath: repoDir,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      events: [],
      approvals: [],
    } as unknown as RemoteSession;
    const bgService = new BotGroupService({
      store: groupStore,
      taskBotStore,
      sessions: {
        startSession: async () => fakeSession,
        getSessionById: () => fakeSession,
        waitForSessionTerminal: async () => fakeSession,
        listRecentSessionEvents: () => [
          {
            seq: 1,
            message: {
              type: "session-output",
              sessionId: fakeSession.id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: { type: "agentMessage", phase: "final_answer", text: "收到，已按规范完成校验。" },
                },
              },
            },
          } as unknown as SessionTimelineEntry,
        ],
        interruptSession: async () => undefined,
        resolveApproval: async () => undefined,
        onSessionEvent: () => () => {},
      },
      memoryBridge: bridge,
    });
    await bgService.sendGroupMessage(group.id, { content: "@reviewer 请按全局规范核验" });
    await bgService.waitForIdle();
    const groupMsgs = await groupStore.queryMessages(group.id, { limit: 20 });
    const botReply = groupMsgs.messages.find((m) => m.senderType === "bot");
    assert.ok(botReply?.meta?.memoryTrace, "回复消息 meta.memoryTrace 应持久化召回 Trace");
    const tracePayload = botReply!.meta!.memoryTrace as { recalledEntries: Array<{ uri: string }> };
    assert.ok(tracePayload.recalledEntries.length > 0);

    bgService.dispose();
    bridge.dispose();
  } finally {
    await disabledStore?.close().catch(() => undefined);
    await readonlyNoFileStore?.close().catch(() => undefined);
    await readonlyLegacySvc?.close().catch(() => undefined);
    await readonlyWithFileStore?.close().catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("P2-1 曝光 vs 采纳双指标：仅 memory_read 记采纳、Console 预览隔离、reads_desc 排序分页与状态汇总", async () => {
  const { dir, repoDir, projectId } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-p2-"));
  try {
    const { canonicalRepoRoot } = await resolveCanonicalProjectId(repoDir);

    // 1. 模拟旧版无 readCount 字段的 governance-index.json，确认启动零破坏兼容默认 0
    const cacheDir = path.join(dataDir, "memory-cache");
    await fs.mkdir(path.join(cacheDir, "entries", "resources", "projects", projectId, "decisions"), {
      recursive: true,
    });
    const legacyUri = `viking://resources/projects/${projectId}/decisions/legacy-entry.md`;
    await fs.writeFile(
      path.join(cacheDir, "entries", "resources", "projects", projectId, "decisions", "legacy-entry.md"),
      `---\nid: mem_legacy_1\nversion: 1\nkind: decision\nscope: project\ntier: L2_EXPERIENCE\nstatus: active\nprojectId: ${projectId}\nhitCount: 2\nupdatedAt: "2026-12-01T00:00:00.000Z"\n---\n\n# 旧版索引兼容样本\n\n这是旧版索引记录正文。\n`,
      "utf8",
    );
    await fs.writeFile(
      path.join(cacheDir, "governance-index.json"),
      JSON.stringify({
        version: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
        entries: [
          {
            id: "mem_legacy_1",
            uri: legacyUri,
            version: 1,
            title: "旧版索引兼容样本",
            scope: "project",
            kind: "decision",
            tier: "L2_EXPERIENCE",
            status: "active",
            pinned: false,
            abstract: "这是旧版索引记录正文。",
            relatedPaths: [],
            projectId,
            hitCount: 2,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      }),
      "utf8",
    );

    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      repoMapDebounceMs: 0,
    });
    await bridge.initialize();
    const gov = new MemoryGovernanceService({ bridge });
    await bridge.repoMapSync.syncNow(repoDir, "startup");

    // 0 采纳时旧数据 readCount 默认 0，adoptionRate 为 0%（因 totalHits=2）
    const initStatus = await gov.getStatus();
    assert.equal(initStatus.counts.totalHits, 2);
    assert.equal(initStatus.counts.totalReads, 0);
    assert.equal(initStatus.counts.adoptionRate, 0);

    // 新建另外 2 条记忆用于验证曝光、采纳隔离与排序分页
    const ctx = { projectId, canonicalRepoRoot, botId: "rd-dev-claude", groupId: "grp-p2" };
    const e2 = await gov.createEntry({
      title: "采纳优先条目 B",
      content: "Gateway Token 白名单验签细节 B，禁止跳过签名检查。",
      scope: "project",
      kind: "decision",
      projectId,
    });
    const e3 = await gov.createEntry({
      title: "高频采纳条目 C",
      content: "BotGroup Redis 锁超时重试策略 C，默认 30 秒续租。",
      scope: "project",
      kind: "pitfall",
      projectId,
    });

    // 2. 组装提示词仅累加 hitCount（曝光），不累加 readCount；Console 预览（getEntryContent）绝不计入 readCount
    await bridge.assemblePromptContextWithTrace(ctx, "Gateway Token 白名单验签");
    await gov.getEntryContent(e2.entry!.id, "full");
    await gov.getEntryContent(e3.entry!.id, "overview");
    const e2AfterPreview = await bridge.governanceStore.getEntryById(e2.entry!.id);
    const e3AfterPreview = await bridge.governanceStore.getEntryById(e3.entry!.id);
    assert.equal(e2AfterPreview?.readCount, 0);
    assert.equal(e3AfterPreview?.readCount, 0);

    // 3. 仅 MemoryBridgeService.read()（且 recordRead !== false、非 /repo-map/）累加 readCount 与 lastReadAt
    await bridge.repoMap(ctx);
    await bridge.read(ctx, e2.entry!.uri, "full", { recordRead: false });
    assert.equal((await bridge.governanceStore.getEntryById(e2.entry!.id))?.readCount, 0);

    await bridge.read(ctx, e2.entry!.uri, "full");
    await bridge.read(ctx, e3.entry!.uri, "full");
    await bridge.read(ctx, e3.entry!.uri, "overview");
    await bridge.read(ctx, e3.entry!.uri, "abstract");

    const e2AfterRead = await bridge.governanceStore.getEntryById(e2.entry!.id);
    const e3AfterRead = await bridge.governanceStore.getEntryById(e3.entry!.id);
    assert.equal(e2AfterRead?.readCount, 1);
    assert.ok(e2AfterRead?.lastReadAt);
    assert.equal(e3AfterRead?.readCount, 3);
    assert.ok(e3AfterRead?.lastReadAt);

    // 4. 状态汇总 totalHits / totalReads / adoptionRate（上限 100%）
    const afterStatus = await gov.getStatus();
    assert.equal(afterStatus.counts.totalReads, 4);
    assert.ok(afterStatus.counts.totalHits >= 2);
    assert.equal(
      afterStatus.counts.adoptionRate,
      Math.min(100, Math.round((4 / afterStatus.counts.totalHits) * 100)),
    );

    // 5. /memory/v2/entries?sort=reads_desc 排序与游标分页校验
    const page1Res = await handleMemoryGovernanceRoute(
      {
        method: "GET",
        pathname: "/memory/v2/entries",
        searchParams: new URLSearchParams({ scope: "project", projectId, sort: "reads_desc", limit: "2" }),
        authorized: true,
        readBody: async () => ({}),
      },
      gov,
      bridge,
    );
    assert.equal(page1Res?.statusCode, 200);
    const page1 = page1Res!.body as { items: Array<{ id: string; readCount: number }>; nextCursor: string | null };
    assert.equal(page1.items.length, 2);
    assert.equal(page1.items[0]!.id, e3.entry!.id);
    assert.equal(page1.items[0]!.readCount, 3);
    assert.equal(page1.items[1]!.id, e2.entry!.id);
    assert.equal(page1.items[1]!.readCount, 1);
    assert.ok(page1.nextCursor);

    const page2Res = await handleMemoryGovernanceRoute(
      {
        method: "GET",
        pathname: "/memory/v2/entries",
        searchParams: new URLSearchParams({
          scope: "project",
          projectId,
          sort: "reads_desc",
          limit: "2",
          cursor: page1.nextCursor!,
        }),
        authorized: true,
        readBody: async () => ({}),
      },
      gov,
      bridge,
    );
    assert.equal(page2Res?.statusCode, 200);
    const page2 = page2Res!.body as { items: Array<{ id: string; readCount: number }> };
    assert.equal(page2.items.length, 1);
    assert.equal(page2.items[0]!.id, "mem_legacy_1");
    assert.equal(page2.items[0]!.readCount, 0);

    bridge.dispose();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("冲突列表实时同步原条目版本且原条目过期或已清理时采用新版覆盖不卡死", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-conflict-hydrate-"));
  try {
    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
    });
    await bridge.initialize();
    const gov = new MemoryGovernanceService({ bridge });

    const base = await gov.createEntry({
      title: "群列表排序根因",
      content: "禁止仅按 updatedAt 排序，必须使用 lastMessageAt。",
      scope: "project",
      kind: "decision",
      projectId: "proj-hydrate",
      pinned: true,
      relatedPaths: ["apps/console/src/views/botgroups-view.tsx"],
    });
    assert.ok(base.entry);

    const c1 = await bridge.proposeInternal(
      { projectId: "proj-hydrate" },
      {
        kind: "decision",
        title: "群聊体验优化定稿",
        content: "改为按 max(lastMessageAt, updatedAt, createdAt) 降序排序。",
        relatedPaths: ["apps/console/src/views/botgroups-view.tsx"],
      },
    );
    assert.equal(c1.outcome, "conflict_detected");
    assert.ok(c1.conflictId);

    // 模拟原条目因代码提交被标记为 stale（version 从 1 升至 2）
    await bridge.governanceStore.markProjectEntriesStale(
      "proj-hydrate",
      ["apps/console/src/views/botgroups-view.tsx"],
      "abcdef123456",
    );

    const openList = await gov.listConflicts({ status: "open", projectId: "proj-hydrate" });
    assert.equal(openList.items.length, 1);
    assert.equal(openList.items[0]!.existingSnapshot.version, 2);

    const resolved1 = await gov.resolveConflict(c1.conflictId!, {
      strategy: "keep_new",
      expectedExistingVersion: openList.items[0]!.existingSnapshot.version,
      confirmOverridePinned: true,
    });
    assert.equal(resolved1.conflict.status, "resolved");
    assert.ok(resolved1.entry);
    assert.equal(resolved1.entry.title, "群聊体验优化定稿");

    const openAfter1 = await gov.listConflicts({ status: "open", projectId: "proj-hydrate" });
    assert.equal(openAfter1.items.length, 0);

    // 原条目已被遗忘后，keep_new 仍能顺利创建新条并关闭冲突
    const c2 = await bridge.proposeInternal(
      { projectId: "proj-hydrate" },
      {
        kind: "decision",
        title: "群聊排序补充约定",
        content: "禁止重写入库时间字段，改为索引排序。",
        relatedPaths: ["apps/console/src/views/botgroups-view.tsx"],
      },
    );
    assert.equal(c2.outcome, "conflict_detected");
    assert.ok(c2.conflictId);

    await gov.forgetEntry(resolved1.entry.id, { version: resolved1.entry.version, confirmPinned: true });
    const resolved2 = await gov.resolveConflict(c2.conflictId!, {
      strategy: "keep_new",
      expectedExistingVersion: 999,
    });
    assert.equal(resolved2.conflict.status, "resolved");
    assert.ok(resolved2.entry);
    assert.equal(resolved2.entry.status, "active");

    bridge.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("项目级/群级提案批准与撤销不再报 403、默认全自动生效仅 SOUL/Skill 需人工、且启动幂等消化存量积压", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-auto-gov-"));
  try {
    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const { bot } = await taskBotStore.createBot({
      id: "auto-gov-bot",
      name: "规范审查机器人",
      provider: "codex",
      permissionMode: "auto",
    });
    await taskBotStore.writeCoreFiles(bot.id, { soul: "基础 SOUL 内容。" });

    const bridge = new MemoryBridgeService({
      dataDir,
      taskBotStore,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
    });
    await bridge.initialize();
    const gov = new MemoryGovernanceService({ bridge });
    const projectId = "proj-auto-gov";
    const groupId = "grp-auto-gov";

    // 1. 复现并验证修复：带 projectId / groupId 的历史待审提案，手动 decideProposal 与 revertProposal 不得误报 403
    const manualProjectProp = await bridge.constitutionApplier.createProposal({
      targetType: "project_constitution",
      title: "待手动核验项目铁律",
      content: "所有数据库迁移脚本必须附带回滚 SQL。",
      scopeContext: { projectId, groupId },
      targetUri: `viking://resources/projects/${projectId}/decisions/migration-rule.md`,
      autoApply: false,
    });
    assert.equal(manualProjectProp.status, "pending_approval");
    const decidedManual = await bridge.constitutionApplier.decideProposal(manualProjectProp.id, {
      decision: "approve",
    });
    assert.equal(decidedManual.proposal.status, "approved");
    assert.ok(decidedManual.appliedEntry);
    assert.ok(decidedManual.proposal.rollbackToken);

    const revertedManual = await bridge.constitutionApplier.revertProposal(
      manualProjectProp.id,
      decidedManual.proposal.rollbackToken!,
    );
    assert.equal(revertedManual.proposal.status, "reverted");
    assert.equal(await bridge.governanceStore.getEntryById(decidedManual.appliedEntry!.id), undefined);

    // 2. 默认自动生效：project_constitution / bot_global_promotion / pinned_override 无需人工审批即刻写入，保留 diff 与 10 分钟撤销令牌
    const autoProjectRes = await bridge.proposeInternal(
      { projectId, groupId, botId: bot.id },
      {
        kind: "rule",
        title: "默认自动生效项目规范",
        content: "接口新增字段必须向后兼容旧版客户端。",
        promoteToConstitution: true,
        relatedPaths: ["services/gateway/src/index.ts"],
      },
    );
    assert.equal(autoProjectRes.status, "written");
    assert.equal(autoProjectRes.outcome, "written");
    assert.equal(autoProjectRes.proposal?.status, "approved");
    assert.match(autoProjectRes.proposal?.decisionNote ?? "", /自动生效（仅智能体核心 SOUL\/Skill 需人工审批）/);
    assert.ok(autoProjectRes.proposal?.diff.beforeHash);
    assert.ok(autoProjectRes.proposal?.rollbackToken);
    assert.equal(autoProjectRes.entry?.pinned, false);

    const autoPinnedRes = await bridge.constitutionApplier.createProposalWithResult({
      targetType: "pinned_override",
      title: "默认自动生效项目规范（修订）",
      content: "接口新增字段必须向后兼容旧版客户端，并在响应头保留版本标记。",
      scopeContext: { projectId, groupId },
      targetUri: autoProjectRes.entry!.uri,
    });
    assert.equal(autoPinnedRes.proposal.status, "approved");
    assert.match(autoPinnedRes.proposal.diff.beforeText, /向后兼容旧版客户端/);
    assert.match(autoPinnedRes.proposal.diff.afterText, /版本标记/);

    // 被管理员遗忘加入防复燃指纹后，同语义 promoteToConstitution 提案仍会被自动安全拦截
    await gov.forgetEntry(autoPinnedRes.appliedEntry!.id, {
      version: autoPinnedRes.appliedEntry!.version,
      confirmPinned: true,
    });
    const suppressedRes = await bridge.proposeInternal(
      { projectId, groupId, botId: bot.id },
      {
        kind: "rule",
        title: "默认自动生效项目规范（修订）",
        content: "接口新增字段必须向后兼容旧版客户端，并在响应头保留版本标记。",
        promoteToConstitution: true,
      },
    );
    assert.equal(suppressedRes.outcome, "suppressed");

    // 3. 仅 bot_soul / bot_skill 保留人工审批（status === "pending_approval"）
    const soulProp = await bridge.constitutionApplier.createProposal({
      targetType: "bot_soul",
      title: "更新 Bot SOUL",
      content: "基础 SOUL 内容。\n新增：保持严谨表达。",
      scopeContext: { botId: bot.id },
    });
    const skillProp = await bridge.constitutionApplier.createProposal({
      targetType: "bot_skill",
      title: "新增 Bot Skill",
      content: "# Deploy Skill\n先跑 typecheck 再打包。",
      scopeContext: { botId: bot.id },
      targetFilePath: "deploy-check.md",
    });
    assert.equal(soulProp.status, "pending_approval");
    assert.equal(skillProp.status, "pending_approval");

    // 4. 启动加载自动消化存量积压：非 bot_soul/bot_skill 全部自动消化（漂移不卡死），幂等零残留
    const backlogProject = await bridge.constitutionApplier.createProposal({
      targetType: "project_constitution",
      title: "历史积压项目规则",
      content: "发布前必须核对版本号一致性。",
      scopeContext: { projectId, groupId },
      autoApply: false,
    });
    const backlogGlobal = await bridge.constitutionApplier.createProposal({
      targetType: "bot_global_promotion",
      title: "历史积压全局规则",
      content: "所有脚本需处理非零退出码。",
      scopeContext: { botId: bot.id },
      autoApply: false,
    });
    const backlogDrifted = await bridge.constitutionApplier.createProposal({
      targetType: "project_constitution",
      title: "历史漂移积压提案",
      content: "将被模拟为 beforeHash 漂移的积压提案。",
      scopeContext: { projectId, groupId },
      autoApply: false,
    });
    await bridge.governanceStore.updateProposal(backlogDrifted.id, (cur) => ({
      ...cur,
      diff: { ...cur.diff, beforeHash: "0000000000000000" },
    }));
    bridge.dispose();

    // 模拟重启重新 initialize()
    const bridgeReboot = new MemoryBridgeService({
      dataDir,
      taskBotStore,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
    });
    await bridgeReboot.initialize();

    const pendingAfterBoot = await bridgeReboot.listPendingProposals();
    assert.deepEqual(
      pendingAfterBoot.map((p) => p.id).sort(),
      [skillProp.id, soulProp.id].sort(),
      "重启消化后仅 bot_soul 与 bot_skill 保留 pending_approval",
    );
    const pBacklogProj = await bridgeReboot.governanceStore.getProposal(backlogProject.id);
    const pBacklogGlob = await bridgeReboot.governanceStore.getProposal(backlogGlobal.id);
    const pBacklogDrift = await bridgeReboot.governanceStore.getProposal(backlogDrifted.id);
    assert.equal(pBacklogProj?.status, "approved");
    assert.equal(pBacklogGlob?.status, "approved");
    assert.equal(pBacklogDrift?.status, "rejected");

    // 幂等性校验：再次执行 autoApproveBacklogProposals 不应报错或重复修改
    const secondDrain = await bridgeReboot.autoApproveBacklogProposals();
    assert.equal(secondDrain.approved, 0);
    assert.equal(secondDrain.skipped, 0);

    bridgeReboot.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("一体化记忆静默自治：源头降噪、两级冲突事实裁决、stale 自动保鲜及 POST /memory/v2/auto-govern 存量清零", async () => {
  const { dir, repoDir, projectId } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-auto-governor-"));
  const provider: StoredProviderConfig = {
    id: "gov-flash",
    name: "DeepSeek Flash",
    type: "openai-compatible",
    enabled: true,
    baseUrl: "http://127.0.0.1:18899/v1",
    apiKey: "test-key",
    models: ["deepseek-v4-1-flash-1017"],
    defaultModel: "deepseek-v4-1-flash-1017",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as StoredProviderConfig;

  let llmMode: "keep_both" | "still_valid" | "outdated" | "low_conf_replace" = "keep_both";
  let llmCalls = 0;
  const mockFetch: typeof fetch = async (_input, init) => {
    llmCalls += 1;
    const rawBody = String(init?.body ?? "");
    let payload: Record<string, unknown>;
    if (rawBody.includes("记忆保鲜核验器")) {
      payload =
        llmMode === "outdated"
          ? { verdict: "outdated", confidence: 0.91, reason: "旧函数签名已重命名移除" }
          : { verdict: "still_valid", confidence: 0.88, reason: "仅重构注释，约束依然成立" };
    } else if (llmMode === "low_conf_replace") {
      payload = { verdict: "replace", confidence: 0.45, reason: "上下文不足，置信度偏低" };
    } else {
      payload = { verdict: "keep_both", confidence: 0.89, reason: "二者面向同文件不同子场景，并行不互斥" };
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  let fakeNowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  try {
    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      providers: {
        list: () => [provider],
        get: (id) => (id === provider.id ? provider : undefined),
      },
      getDistillSettings: async () => ({
        autoRouteProviderConfigId: provider.id,
        autoRouteModel: "deepseek-v4-1-flash-1017",
      }),
      fetchImpl: mockFetch,
      repoMapDebounceMs: 0,
      autoGovernOnStartup: false,
    });
    // 让 governor 使用可控时钟测试 30 天 TTL 淘汰
    (bridge.autoGovernor as unknown as { now: () => number }).now = () => fakeNowMs;
    await bridge.initialize();
    const gov = new MemoryGovernanceService({ bridge });

    await fs.mkdir(path.join(repoDir, "services", "gateway", "src", "botgroup"), { recursive: true });
    await fs.mkdir(path.join(repoDir, "src", "auth"), { recursive: true });
    await fs.writeFile(
      path.join(repoDir, "services", "gateway", "src", "botgroup", "botgroup-service.ts"),
      "export function sendGroupMessage() { return true; }\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(repoDir, "src", "auth", "legacy-auth.ts"),
      "export function legacyVerify() { return true; }\n",
      "utf8",
    );
    await execFileAsync("git", ["add", "."], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-m", "add service files"], { cwd: repoDir });
    const syncInit = await bridge.repoMapSync.syncNow(repoDir, "startup");

    // 1. 冲突源头降噪（0 LLM）：同大文件但主题不重合的互补经验不触发冲突
    const callsBefore = llmCalls;
    const comp1 = await gov.createEntry({
      title: "群聊发送附件配额检查",
      content: "上传附件前必须检查单消息附件数量与文件体积上限。",
      scope: "project",
      kind: "decision",
      projectId,
      relatedPaths: ["services/gateway/src/botgroup/botgroup-service.ts"],
    });
    const comp2 = await gov.createEntry({
      title: "成员空闲窗口触发蒸馏策略",
      content: "协作链彻底空闲后必须按 groupId 聚合会话回合再调用轻量模型。",
      scope: "project",
      kind: "decision",
      projectId,
      relatedPaths: ["services/gateway/src/botgroup/botgroup-service.ts"],
    });
    assert.ok(comp2.entry);
    assert.equal(comp2.conflictId, undefined);
    assert.equal(llmCalls, callsBefore, "低重合互补规则应由源头直接放行，零 LLM 开销");

    // 2. L1 冲突确定性规则裁决（0 LLM）：带明确推翻词且旧条非 pinned -> 自动以新替旧（旧条进 superseded 回收站）
    const revBase = await gov.createEntry({
      title: "群聊路由缓存方案",
      content: "群聊消息路由时必须启用 30 秒静态成员缓存。",
      scope: "project",
      kind: "decision",
      projectId,
      relatedPaths: ["services/gateway/src/botgroup/botgroup-service.ts"],
    });
    const revNew = await gov.createEntry({
      title: "群聊路由缓存方案撤销",
      content: "群聊消息路由改为实时读取成员列表，不再使用 30 秒静态成员缓存。",
      scope: "project",
      kind: "decision",
      projectId,
      relatedPaths: ["services/gateway/src/botgroup/botgroup-service.ts"],
    });
    assert.ok(revNew.entry);
    assert.equal(revNew.conflictId, undefined);
    const revOldAfter = await bridge.governanceStore.getEntryById(revBase.entry!.id);
    assert.equal(revOldAfter?.status, "superseded");

    // 3. L2 轻量 LLM 裁决：同极性高重合误碰撞 -> keep_both 共存且记 resolved 审计；置顶或低置信度仍留 open
    llmMode = "keep_both";
    const subBase = await gov.createEntry({
      title: "成员并发队列限制规则",
      content: "调度并发派发时必须限制单群并发数防止阻塞主线程。",
      scope: "project",
      kind: "decision",
      projectId,
      relatedPaths: ["services/gateway/src/botgroup/botgroup-service.ts"],
    });
    const subComp = await gov.createEntry({
      title: "成员派发排队信号量限制规则",
      content: "调度派发成员执行时严禁同一成员并发跑两路会话，必须顺序排队执行。",
      scope: "project",
      kind: "decision",
      projectId,
      relatedPaths: ["services/gateway/src/botgroup/botgroup-service.ts"],
    });
    assert.ok(subComp.entry);
    assert.equal(subComp.conflictId, undefined);
    assert.ok((await bridge.governanceStore.getEntryById(subBase.entry!.id))?.status === "active");
    const allConflicts = await bridge.governanceStore.listConflicts();
    assert.ok(allConflicts.some((c) => c.autoResolved && c.resolution === "keep_both"));

    llmMode = "low_conf_replace";
    const lowBase = await gov.createEntry({
      title: "鉴权会话签名校验规则",
      content: "网关鉴权会话签名时必须强制校验签发时间戳与有效载荷。",
      scope: "project",
      kind: "decision",
      projectId,
      relatedPaths: ["src/auth/token.ts"],
    });
    const lowIncoming = await gov.createEntry({
      title: "鉴权会话签名过期宽限校验规则",
      content: "网关鉴权会话签名时禁止拒绝 5 秒内时钟偏移签名。",
      scope: "project",
      kind: "decision",
      projectId,
      relatedPaths: ["src/auth/token.ts"],
    });
    assert.ok(lowIncoming.conflictId, "低置信度 LLM 不得越权自动落盘");
    assert.equal(lowIncoming.entry, undefined);
    assert.ok(lowBase.entry);

    // 4. Stale 0-LLM 降噪 + 纯测试文件免疫 + convention/preference 免误标
    const convRule = await gov.createEntry({
      title: "前端排版规范",
      content: "UI 禁止出现调试版本号描述。",
      scope: "project",
      kind: "convention",
      projectId,
      relatedPaths: ["src/auth/token.ts"],
    });
    const prodDigest = await gov.createEntry({
      title: "Token 实现摘要",
      content: "token.ts 负责签发与校验会话令牌。",
      scope: "project",
      kind: "digest",
      projectId,
      relatedPaths: ["src/auth/token.ts"],
    });
    await fs.writeFile(
      path.join(repoDir, "src", "auth", "token.test.ts"),
      Array.from({ length: 20 }, (_, i) => `const TEST_${i} = ${i};`).join("\n") + "\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(repoDir, "src", "auth", "token.ts"),
      [
        "export const v = 2;",
        ...Array.from({ length: 18 }, (_, i) => `export const TOKEN_CONST_${i} = ${i};`),
      ].join("\n") + "\n",
      "utf8",
    );
    await execFileAsync("git", ["add", "."], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-m", "refactor token and test"], { cwd: repoDir });
    llmMode = "still_valid";
    await bridge.repoMapSync.syncNow(repoDir, "git_change");
    // 等待 onStaleEntriesMarked 异步轻量核验完成
    await new Promise((r) => setTimeout(r, 80));

    assert.equal((await bridge.governanceStore.getEntryById(convRule.entry!.id))?.status, "active", "convention 不得因代码改动标 stale");
    assert.equal((await bridge.governanceStore.getEntryById(prodDigest.entry!.id))?.status, "active", "still_valid 核验后应自动恢复 active");

    // 纯测试文件单改 20 行不得波及非测试记忆
    await fs.writeFile(
      path.join(repoDir, "src", "auth", "token.test.ts"),
      Array.from({ length: 25 }, (_, i) => `const TEST_V2_${i} = ${i};`).join("\n") + "\n",
      "utf8",
    );
    await execFileAsync("git", ["add", "."], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-m", "test-only update"], { cwd: repoDir });
    const syncTestOnly = await bridge.repoMapSync.syncNow(repoDir, "git_change");
    assert.equal(syncTestOnly.staleUris.length, 0);

    // 5. 存量积压一键消化（POST /memory/v2/auto-govern）：清空伪冲突、已删文件归档、超30天未命中 stale 淘汰、LLM outdated 归档
    // 5a. 造一条“同路径伪冲突”存量 open 记录
    await bridge.governanceStore.appendConflict({
      id: "conf_legacy_false_pos",
      scope: "project",
      projectId,
      existingEntryId: comp1.entry!.id,
      existingSnapshot: {
        id: comp1.entry!.id,
        uri: comp1.entry!.uri,
        version: comp1.entry!.version,
        title: comp1.entry!.title,
        content: comp1.entry!.abstract,
        pinned: false,
        hitCount: 0,
        updatedAt: comp1.entry!.updatedAt,
      },
      incomingDraft: {
        title: "文件预览面板流式加载限制",
        kind: "decision",
        content: "文件预览超过 128KB 时必须截断分页显示，禁止一次加载整文件。",
        relatedPaths: ["services/gateway/src/botgroup/botgroup-service.ts"],
        createdAt: new Date(fakeNowMs).toISOString(),
      },
      conflictReason: "旧版detector误报",
      overlapPaths: ["services/gateway/src/botgroup/botgroup-service.ts"],
      status: "open",
      createdAt: new Date(fakeNowMs).toISOString(),
    });

    // 5b. 造一条关联文件已被删除的 stale 记录
    const deletedDoc = await gov.createEntry({
      title: "废弃模块 legacyVerify 说明",
      content: "legacy-auth.ts 负责旧版校验。",
      scope: "project",
      kind: "digest",
      projectId,
      relatedPaths: ["src/auth/legacy-auth.ts"],
    });
    await fs.rm(path.join(repoDir, "src", "auth", "legacy-auth.ts"));
    await execFileAsync("git", ["add", "-A"], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-m", "delete legacy auth"], { cwd: repoDir });
    await bridge.governanceStore.markProjectEntriesStale(projectId, ["src/auth/legacy-auth.ts"], syncInit.headCommit);

    // 5c. 造一条超过 30 天未命中的老 stale 记录
    const oldStale = await gov.createEntry({
      title: "35天前未命中旧记录",
      content: "旧模块缓存超时设定为 60 秒。",
      scope: "project",
      kind: "pitfall",
      projectId,
      relatedPaths: ["src/auth/token.ts"],
    });
    await bridge.governanceStore.writeEntry(
      {
        ...oldStale.entry!,
        status: "stale",
        staleReason: "历史遗留",
        createdAt: new Date(fakeNowMs - 40 * 24 * 60 * 60 * 1_000).toISOString(),
        updatedAt: new Date(fakeNowMs - 35 * 24 * 60 * 60 * 1_000).toISOString(),
      },
      "旧模块缓存超时设定为 60 秒。",
    );

    llmMode = "keep_both";
    const autoGovRes = await handleMemoryGovernanceRoute(
      {
        method: "POST",
        pathname: "/memory/v2/auto-govern",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ projectId }),
      },
      gov,
      bridge,
    );
    assert.equal(autoGovRes?.statusCode, 200);
    const report = autoGovRes?.body as {
      conflicts: { processed: number; keepBoth: number };
      stale: { processed: number; archived: number };
    };
    assert.ok(report.conflicts.keepBoth >= 1, "历史伪冲突应自动放行 keep_both");
    assert.ok(report.stale.archived >= 2, "已删文件条目与超 30 天未命中旧 stale 应自动归档进回收站");
    assert.equal((await bridge.governanceStore.getConflict("conf_legacy_false_pos"))?.status, "resolved");
    assert.equal((await bridge.governanceStore.getEntryById(deletedDoc.entry!.id))?.status, "superseded");
    assert.equal((await bridge.governanceStore.getEntryById(oldStale.entry!.id))?.status, "superseded");

    bridge.dispose();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("BotGroupService 持久化记忆工具调用轨迹：纯工具调用、召回+工具合并、与取消轮次不泄漏", async () => {
  const { dir, repoDir, projectId } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-tooltrace-"));
  let fakeNowMs = Date.UTC(2026, 11, 6, 15, 0, 0);
  try {
    const { MemoryRouteService } = await import("./memory-bridge/memory-route.js");
    const { MemoryToolTokenRegistry } = await import("./memory-bridge/memory-tool-policy.js");

    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const { bot } = await taskBotStore.createBot({
      id: "backend-bot",
      name: "Backend",
      provider: "codex",
      permissionMode: "auto",
    });

    const groupStore = new BotGroupStore(dataDir);
    await groupStore.ensureRoot();
    const pureGroup = await groupStore.createGroup({
      id: "grp-tool-trace-pure",
      name: "纯工具轨迹验证群",
      members: [{ botId: bot.id, role: "lead", handle: "backend", focus: "后端" }],
    });
    const group = await groupStore.createGroup({
      id: "grp-tool-trace",
      name: "工具轨迹验证群",
      workspacePath: repoDir,
      worktreeMode: "direct",
      members: [{ botId: bot.id, role: "lead", handle: "backend", focus: "后端" }],
    });

    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      repoMapDebounceMs: 60_000,
    });
    await bridge.initialize();

    const tokenRegistry = new MemoryToolTokenRegistry();
    const memoryRouteService = new MemoryRouteService({
      bridge,
      tokenRegistry,
      now: () => fakeNowMs,
    });

    const groupEntryRes = await bridge.propose(
      { botId: bot.id, groupId: pureGroup.id },
      {
        kind: "convention",
        title: "BotGroup 工具轨迹持久化约定",
        content: "meta.memoryTrace.toolCalls 仅保存工具名、摘要参数、命中数与耗时，不落盘正文。",
      },
    );

    let turnMode: "pure_tools" | "cancel_with_tool" | "recall_plus_tools" = "pure_tools";
    let sessionSeq = 0;
    const eventsBySession = new Map<string, Array<Record<string, unknown>>>();
    const sessionsById = new Map<string, Record<string, unknown>>();
    let bgServiceRef: BotGroupService | undefined;

    const fakeSessions = {
      async startSession(input: {
        title?: string;
        provider?: string;
        workspacePath: string;
        memoryContext?: { projectId?: string; canonicalRepoRoot?: string; groupId?: string; botId?: string };
      }) {
        const id = `trace_sess_${++sessionSeq}`;
        const token = tokenRegistry.issue(id, {
          projectId: input.memoryContext?.projectId,
          canonicalRepoRoot: input.memoryContext?.canonicalRepoRoot,
          groupId: input.memoryContext?.groupId,
          botId: input.memoryContext?.botId,
        });

        fakeNowMs += 15;
        if (turnMode === "pure_tools") {
          await memoryRouteService.handleInternal({
            remoteAddress: "127.0.0.1",
            authorization: `Bearer ${token}`,
            body: {
              operation: "memory_search",
              sourceSessionId: id,
              arguments: { query: "工具轨迹持久化" },
            },
          });
          fakeNowMs += 10;
          await memoryRouteService.handleInternal({
            remoteAddress: "127.0.0.1",
            authorization: `Bearer ${token}`,
            body: {
              operation: "memory_read",
              sourceSessionId: id,
              arguments: { uri: groupEntryRes.uri, level: "full" },
            },
          });
        } else if (turnMode === "cancel_with_tool") {
          await memoryRouteService.handleInternal({
            remoteAddress: "127.0.0.1",
            authorization: `Bearer ${token}`,
            body: {
              operation: "memory_search",
              sourceSessionId: id,
              arguments: { query: "SHOULD_NOT_LEAK_AFTER_CANCEL" },
            },
          });
          await bgServiceRef!.interruptGroup(group.id);
        } else {
          await memoryRouteService.handleInternal({
            remoteAddress: "127.0.0.1",
            authorization: `Bearer ${token}`,
            body: {
              operation: "memory_propose",
              sourceSessionId: id,
              arguments: {
                kind: "pitfall",
                title: "合并场景新增经验",
                content: "取消轮次的工具调用必须被丢弃。",
              },
            },
          });
        }

        const nowIso = new Date(fakeNowMs).toISOString();
        const session = {
          id,
          sessionType: "development",
          title: input.title ?? id,
          status: "completed",
          provider: input.provider ?? "codex",
          workspacePath: input.workspacePath,
          createdAt: nowIso,
          updatedAt: nowIso,
          events: [],
          approvals: [],
        };
        sessionsById.set(id, session);
        eventsBySession.set(id, [
          {
            seq: 1,
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: {
                    type: "agentMessage",
                    phase: "final_answer",
                    text: `turn-${sessionSeq} 完成`,
                  },
                },
              },
            },
          },
        ]);
        return session;
      },
      getSessionById: (id: string) => sessionsById.get(id),
      waitForSessionTerminal: async (id: string) => sessionsById.get(id),
      listRecentSessionEvents: (id: string) => eventsBySession.get(id) ?? [],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: () => () => {},
    } as unknown as ConstructorParameters<typeof BotGroupService>[0]["sessions"];

    const bgService = new BotGroupService({
      store: groupStore,
      taskBotStore,
      sessions: fakeSessions,
      memoryBridge: bridge,
      claimMemoryToolCalls: (input) => memoryRouteService.claimToolCalls(input),
      now: () => new Date(fakeNowMs),
    });
    bgServiceRef = bgService;

    // 1. 纯 toolCalls（0 recalledEntries + !repoMapIncluded）仍必须落盘 meta.memoryTrace
    turnMode = "pure_tools";
    await bgService.sendGroupMessage(pureGroup.id, { content: "@backend 请核查状态" });
    await bgService.waitForIdle();
    const msgsAfterTurn1 = (await groupStore.queryMessages(pureGroup.id, { limit: 20 })).messages;
    const botReply1 = msgsAfterTurn1.find((m) => m.senderBotId === bot.id && m.content.includes("turn-1"));
    assert.ok(botReply1?.meta?.memoryTrace, "仅有工具调用时也必须写入 meta.memoryTrace");
    assert.equal(botReply1!.meta!.memoryTrace!.repoMapIncluded, false);
    assert.deepEqual(botReply1!.meta!.memoryTrace!.recalledEntries, []);
    assert.equal(botReply1!.meta!.memoryTrace!.toolCalls?.length, 2);
    assert.equal(botReply1!.meta!.memoryTrace!.toolCalls?.[0]?.tool, "memory_search");
    assert.equal(botReply1!.meta!.memoryTrace!.toolCalls?.[0]?.hitCount, 1);
    assert.equal(botReply1!.meta!.memoryTrace!.toolCalls?.[1]?.tool, "memory_read");
    assert.equal(botReply1!.meta!.memoryTrace!.toolCalls?.[1]?.title, "BotGroup 工具轨迹持久化约定");

    // 2. 取消轮次中产生工具调用，不得残留/泄漏到下一回合
    fakeNowMs += 100;
    turnMode = "cancel_with_tool";
    await bgService.sendGroupMessage(group.id, { content: "@backend 这轮会被取消" });
    await bgService.waitForIdle();

    // 3. 召回条目 + Repo Map + 工具调用合并落盘
    await bridge.repoMapSync.syncNow(repoDir, "startup");
    const gov = new MemoryGovernanceService({ bridge });
    const pinnedRes = await gov.createEntry({
      title: "合并测试置顶铁律",
      content: "测试召回与 toolCalls 合并落盘，严格校验 trace 合并完整性。",
      scope: "project",
      kind: "rule",
      projectId,
      pinned: true,
    });
    assert.equal(pinnedRes.entry?.pinned, true);

    fakeNowMs += 100;
    turnMode = "recall_plus_tools";
    await bgService.sendGroupMessage(group.id, { content: "@backend 请核对合并测试置顶铁律" });
    await bgService.waitForIdle();

    const msgsAfterTurn3 = (await groupStore.queryMessages(group.id, { limit: 30 })).messages;
    const botReply3 = msgsAfterTurn3.find((m) => m.senderBotId === bot.id && m.content.includes("turn-3"));
    assert.ok(botReply3?.meta?.memoryTrace, "合并场景必须落盘 meta.memoryTrace");
    assert.equal(botReply3!.meta!.memoryTrace!.repoMapIncluded, true);
    assert.ok(botReply3!.meta!.memoryTrace!.recalledEntries.length >= 1);
    assert.equal(botReply3!.meta!.memoryTrace!.toolCalls?.length, 1);
    assert.equal(botReply3!.meta!.memoryTrace!.toolCalls?.[0]?.tool, "memory_propose");
    assert.equal(
      botReply3!.meta!.memoryTrace!.toolCalls?.some((c) => c.query === "SHOULD_NOT_LEAK_AFTER_CANCEL"),
      false,
      "被取消轮次的记忆工具调用绝不能泄漏到后续回合",
    );

    bridge.dispose();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("BotGroupService 在 recordTurnWithResult 完成后按需持久化 meta.memoryCapture，空沉淀不写入且写盘失败不阻断广播", async () => {
  const { dir, repoDir, projectId } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-capture-meta-"));
  try {
    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const { bot } = await taskBotStore.createBot({
      id: "capture-bot",
      name: "Backend",
      provider: "codex",
      permissionMode: "auto",
    });

    const groupStore = new BotGroupStore(dataDir);
    await groupStore.ensureRoot();
    const group = await groupStore.createGroup({
      id: "grp-capture-persist",
      name: "memoryCapture 持久化验证群",
      workspacePath: repoDir,
      worktreeMode: "direct",
      members: [{ botId: bot.id, role: "lead", handle: "backend", focus: "后端" }],
    });

    let captureCase: "non_empty" | "empty" | "patch_error" = "non_empty";
    let sessionSeq = 0;
    const eventsBySession = new Map<string, Array<Record<string, unknown>>>();
    const sessionsById = new Map<string, Record<string, unknown>>();

    const fakeSessions = {
      async startSession(input: { title?: string; provider?: string; workspacePath: string }) {
        const id = `cap_sess_${++sessionSeq}`;
        const nowIso = new Date().toISOString();
        const session = {
          id,
          sessionType: "development",
          title: input.title ?? id,
          status: "completed",
          provider: input.provider ?? "codex",
          workspacePath: input.workspacePath,
          createdAt: nowIso,
          updatedAt: nowIso,
          events: [],
          approvals: [],
        };
        sessionsById.set(id, session);
        eventsBySession.set(id, [
          {
            seq: 1,
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: {
                    type: "agentMessage",
                    phase: "final_answer",
                    text: `capture-turn-${sessionSeq} 完成`,
                  },
                },
              },
            },
          },
        ]);
        return session;
      },
      getSessionById: (id: string) => sessionsById.get(id),
      waitForSessionTerminal: async (id: string) => sessionsById.get(id),
      listRecentSessionEvents: (id: string) => eventsBySession.get(id) ?? [],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: () => () => {},
    } as unknown as ConstructorParameters<typeof BotGroupService>[0]["sessions"];

    const fakeBridge = {
      mode: () => "fallback" as const,
      search: async () => [],
      read: async () => "",
      repoMap: async () => "",
      propose: async () => ({ id: "p0", status: "written" as const }),
      recordTurnAsync: () => undefined,
      syncRepoMapAsync: () => undefined,
      assemblePromptContext: async () => "",
      assemblePromptContextWithTrace: async () => ({
        promptText: "## Repo Map\n- services/gateway",
        trace: {
          mode: "fallback" as const,
          repoMapIncluded: true,
          estimatedTokens: 32,
          latencyMs: 2,
          recalledEntries: [],
        },
      }),
      recordTurnWithResult: async (
        _ctx: unknown,
        _payload: unknown,
        meta?: { turnId?: string },
      ) => ({
        eventType: "memory.turn_captured" as const,
        turnId: meta?.turnId ?? "turn-x",
        channel: "botgroup" as const,
        groupId: group.id,
        botId: bot.id,
        capturedEntries:
          captureCase === "empty"
            ? []
            : [
                {
                  id: `mem_cap_${sessionSeq}`,
                  uri: `viking://projects/${projectId}/decisions/cap-${sessionSeq}.md`,
                  version: 1,
                  title: `沉淀条目 ${sessionSeq}`,
                  scope: "project" as const,
                  abstract: "摘要内容",
                  relatedPathsCount: 1,
                  pinned: false,
                },
              ],
        pendingProposals: [],
        redactedSecretCount: 0,
        undoWindowSec: 8 as const,
        at: new Date().toISOString(),
      }),
      dispose: () => undefined,
    } as unknown as MemoryBridgeService;

    const bgService = new BotGroupService({
      store: groupStore,
      taskBotStore,
      sessions: fakeSessions,
      memoryBridge: fakeBridge,
    });

    const memoryBroadcasts: Array<Record<string, unknown>> = [];
    const waitForNextMemoryBroadcast = (expectedCount: number) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout_waiting_memory_broadcast")), 3_000);
        const check = () => {
          if (memoryBroadcasts.length >= expectedCount) {
            clearTimeout(timer);
            resolve();
            return true;
          }
          return false;
        };
        if (check()) return;
        const unsub = bgService.subscribe(group.id, (event) => {
          if (event.type === "memory" && check()) {
            unsub();
          }
        });
      });

    const unsubCollector = bgService.subscribe(group.id, (event) => {
      if (event.type === "memory") {
        memoryBroadcasts.push(event.payload as Record<string, unknown>);
      }
    });

    try {
      // 1. 有沉淀结果 -> meta.memoryCapture 持久化到历史消息，且原有 meta.memoryTrace 保持完整
      captureCase = "non_empty";
      await bgService.sendGroupMessage(group.id, { content: "@backend 第一轮沉淀" });
      await bgService.waitForIdle();
      await waitForNextMemoryBroadcast(1);

      const msgs1 = (await groupStore.queryMessages(group.id, { limit: 20 })).messages;
      const reply1 = msgs1.find((m) => m.senderBotId === bot.id && m.content.includes("capture-turn-1"));
      assert.ok(reply1?.meta?.memoryTrace, "原有 meta.memoryTrace 应保留");
      const cap1 = reply1?.meta?.memoryCapture as { turnId: string; capturedEntries: Array<{ id: string }> } | undefined;
      assert.ok(cap1, "recordTurnWithResult 完成后历史消息必须持久化 meta.memoryCapture");
      assert.equal(cap1.turnId, reply1!.id);
      assert.equal(cap1.capturedEntries.length, 1);
      assert.equal(cap1.capturedEntries[0]!.id, "mem_cap_1");

      // 2. 空沉淀结果 -> 不得写入 meta.memoryCapture，但仍正常发出 memory 广播
      captureCase = "empty";
      await bgService.sendGroupMessage(group.id, { content: "@backend 第二轮空沉淀" });
      await bgService.waitForIdle();
      await waitForNextMemoryBroadcast(2);

      const msgs2 = (await groupStore.queryMessages(group.id, { limit: 20 })).messages;
      const reply2 = msgs2.find((m) => m.senderBotId === bot.id && m.content.includes("capture-turn-2"));
      assert.ok(reply2);
      assert.equal("memoryCapture" in (reply2!.meta ?? {}), false, "空沉淀不得写入 meta.memoryCapture");

      // 3. patchMessageMeta 失败时捕获异常不影响 broadcast 广播
      captureCase = "patch_error";
      const origPatch = groupStore.patchMessageMeta.bind(groupStore);
      groupStore.patchMessageMeta = async () => {
        throw new Error("simulated_patch_io_failure");
      };
      try {
        await bgService.sendGroupMessage(group.id, { content: "@backend 第三轮写盘异常" });
        await bgService.waitForIdle();
        await waitForNextMemoryBroadcast(3);
        assert.equal(memoryBroadcasts.length, 3, "patchMessageMeta 失败时仍应发出 memory 广播");
      } finally {
        groupStore.patchMessageMeta = origPatch;
      }
    } finally {
      unsubCollector();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
