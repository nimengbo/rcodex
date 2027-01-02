import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { buildGroupChatStaticInstructions } from "./botgroup/botgroup-prompt.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import type { BotGroupGitChangesMeta } from "./botgroup/botgroup-types.js";
import { captureGitWriteSnapshot, collectImplementerGitChanges } from "./botgroup/botgroup-write-guard.js";
import type { StartSessionRequest } from "./codex-session-manager.js";
import type { ServerMessage } from "./protocol.js";
import type { RemoteSession } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

const execFileAsync = promisify(execFile);

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

class ControllableGuardSessionManager implements TaskBotSessionManager {
  private seq = 0;
  readonly sessions = new Map<string, RemoteSession>();
  readonly events = new Map<string, SessionTimelineEntry[]>();
  readonly startCalls: Array<StartSessionRequest & { sessionId: string }> = [];
  private readonly waiters = new Map<string, Array<(sess: RemoteSession) => void>>();

  constructor(
    private readonly onStart: (input: StartSessionRequest, sessionId: string) => Promise<string | null>,
  ) {}

  async startSession(input: StartSessionRequest): Promise<RemoteSession> {
    this.seq += 1;
    const id = `guard-sess-${this.seq}`;
    const now = new Date().toISOString();
    const session: RemoteSession = {
      id,
      sessionType: "development",
      title: input.title || "mock",
      provider: input.provider || "codex",
      workspacePath: input.workspacePath,
      status: "running",
      activeTurnId: `turn-${this.seq}`,
      createdAt: now,
      updatedAt: now,
      events: [],
      approvals: [],
    };
    this.sessions.set(id, session);
    this.events.set(id, []);
    this.startCalls.push({ ...input, sessionId: id });

    const autoReply = await this.onStart(input, id);
    if (autoReply !== null) {
      this.finishTurn(id, autoReply);
    }
    return session;
  }

  finishTurn(sessionId: string, replyText: string): void {
    const sess = this.sessions.get(sessionId);
    if (!sess) throw new Error(`missing session ${sessionId}`);
    this.events.set(sessionId, [
      {
        seq: 1,
        message: {
          type: "session-output",
          sessionId,
          payload: {
            eventType: "item/completed",
            jsonPayload: {
              item: {
                type: "agentMessage",
                phase: "final_answer",
                text: replyText,
              },
            },
          },
        },
      } as unknown as SessionTimelineEntry,
    ]);
    sess.status = "completed";
    sess.activeTurnId = undefined;
    const list = this.waiters.get(sessionId) ?? [];
    this.waiters.delete(sessionId);
    for (const resolve of list) resolve(sess);
  }

  getSessionById(sessionId: string): RemoteSession | undefined {
    return this.sessions.get(sessionId);
  }

  async waitForSessionTerminal(sessionId: string): Promise<RemoteSession> {
    const sess = this.sessions.get(sessionId);
    if (!sess) throw new Error(`missing session ${sessionId}`);
    if (sess.status !== "running") return sess;
    return await new Promise<RemoteSession>((resolve) => {
      const list = this.waiters.get(sessionId) ?? [];
      list.push(resolve);
      this.waiters.set(sessionId, list);
    });
  }

  listRecentSessionEvents(sessionId: string): SessionTimelineEntry[] {
    return this.events.get(sessionId) ?? [];
  }

  async interruptSession(sessionId: string): Promise<RemoteSession | undefined> {
    return this.sessions.get(sessionId);
  }

  async resolveApproval() {
    return undefined;
  }

  onSessionEvent(_listener: (message: ServerMessage) => void): () => void {
    return () => {};
  }
}

async function createGitRepo(repoDir: string): Promise<void> {
  await git(["init"], repoDir);
  await git(["config", "user.email", "test@rcodex.local"], repoDir);
  await git(["config", "user.name", "Test"], repoDir);
  await fs.writeFile(path.join(repoDir, "tracked.ts"), "export const v = 1;\n", "utf8");
  await fs.writeFile(path.join(repoDir, "preexisting.ts"), "export const pre = 1;\n", "utf8");
  await git(["add", "."], repoDir);
  await git(["commit", "-m", "init"], repoDir);
}

test("buildGroupChatStaticInstructions: injects role-specific rules and deliverablesDir for code-repo groups", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-prompt-"));
  try {
    const store = new TaskBotStore(tempDir);
    await store.ensureRoot();
    const uiBot = (await store.createBot({ id: "ui-bot", name: "UI 专家" })).bot;
    const devBot = (await store.createBot({ id: "dev-bot", name: "前端研发" })).bot;
    const coreFiles = await store.readCoreFiles("ui-bot");
    const group = {
      id: "studio",
      name: "体验设计群",
      description: "",
      workspacePath: "/tmp/demo-repo",
      enabled: true,
      members: [
        { botId: "ui-bot", role: "specialist" as const, handle: "ui", focus: "视觉规范" },
        { botId: "dev-bot", canWriteFiles: true, capabilities: ["code.write", "git.commit_local"], role: "dev" as const, handle: "dev", focus: "前端落地" },
      ],
      orchestration: { autonomousEnabled: true },
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    };
    const names = new Map([["ui-bot", "UI 专家"], ["dev-bot", "前端研发"]]);

    const uiPrompt = buildGroupChatStaticInstructions({
      group,
      member: group.members[0]!,
      bot: uiBot,
      botHomeDir: store.botDir("ui-bot"),
      coreFiles,
      knowledgeFiles: [],
      nameByBotId: names,
      deliverablesDir: "/tmp/deliverables/studio",
    });
    assert.match(uiPrompt, /只读协作成员代码红线/);
    assert.match(uiPrompt, /\/tmp\/deliverables\/studio/);
    assert.match(uiPrompt, /严禁修改、创建、删除工作树内的任何生产源码/);
    assert.match(uiPrompt, /牵头派单精简与提交置顶纪律/);
    assert.match(uiPrompt, /避免并发争锁/);
    assert.match(uiPrompt, /置顶/);

    const devPrompt = buildGroupChatStaticInstructions({
      group,
      member: group.members[1]!,
      bot: devBot,
      botHomeDir: store.botDir("dev-bot"),
      coreFiles,
      knowledgeFiles: [],
      nameByBotId: names,
      deliverablesDir: "/tmp/deliverables/studio",
    });
    assert.match(devPrompt, /禁止研发越位定交互/);
    assert.match(devPrompt, /研发本地提交铁律/);
    assert.match(devPrompt, /未完成本地 `git commit` 前\*\*严禁\*\*宣称/);
    assert.match(devPrompt, /真实提交号/);
    assert.match(devPrompt, /严禁\*\*擅自 `git push`/);
    assert.match(devPrompt, /botgroup-action/);
    assert.doesNotMatch(devPrompt, /只读协作成员代码红线/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("BotGroup Write Guard: reverts unauthorized non-dev source edits while preserving preexisting dirty files, allows deliverablesDir, and skips revert during concurrent dev", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-guard-data-"));
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-guard-repo-"));

  try {
    await createGitRepo(repoDir);
    // 预先存在一个未提交改动的文件，守卫绝对不能误回退它
    await fs.writeFile(path.join(repoDir, "preexisting.ts"), "export const pre = 2;\n", "utf8");

    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const botGroupStore = new BotGroupStore(dataDir);
    await botGroupStore.ensureRoot();

    await taskBotStore.createBot({ id: "pm-bot", name: "产品经理", provider: "codex", workspacePath: repoDir });
    await taskBotStore.createBot({ id: "ui-bot", name: "视觉专家", provider: "codex", workspacePath: repoDir });
    await taskBotStore.createBot({ id: "dev-bot", name: "前端研发", provider: "codex", workspacePath: repoDir });

    let mode: "revert_test" | "deliverable_test" | "concurrent_dev_test" = "revert_test";
    let devSessionId = "";

    const sessions = new ControllableGuardSessionManager(async (input, sessionId) => {
      if (input.title?.includes("前端研发")) {
        devSessionId = sessionId;
        return null; // 手动控制结束时机，制造并发窗口
      }
      if (input.title?.includes("视觉专家")) {
        if (mode === "revert_test") {
          await fs.writeFile(path.join(repoDir, "tracked.ts"), "export const v = 999;\n", "utf8");
          await fs.writeFile(path.join(repoDir, "sneaky.tsx"), "export default () => null;\n", "utf8");
          return "我顺手把源码也改了。";
        }
        if (mode === "deliverable_test") {
          const delivDir = await botGroupStore.ensureGroupWorkspace("guard-group");
          await fs.writeFile(path.join(delivDir, "design.html"), "<div>视觉稿</div>", "utf8");
          return "已在交付目录输出 design.html。";
        }
        if (mode === "concurrent_dev_test") {
          await fs.writeFile(path.join(repoDir, "concurrent.ts"), "export const c = 1;\n", "utf8");
          return "视觉专家回复完成。";
        }
      }
      return "收到。";
    });

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions,
      maxGlobalConcurrency: 4,
    });

    try {
      await service.createGroup({
        id: "guard-group",
        name: "守卫测试群",
        workspacePath: repoDir,
        worktreeMode: "direct", // 直接测试 repoDir 的真实 Git 状态比对
        orchestration: { autonomousEnabled: false },
        members: [
          { botId: "pm-bot", role: "lead", handle: "pm" },
          { botId: "ui-bot", role: "specialist", handle: "ui" },
          { botId: "dev-bot", role: "dev", handle: "dev" },
        ],
      });

      // 1. 无并发 dev：UI 越权修改 tracked.ts 与新建 sneaky.tsx -> 自动回退且保留 preexisting.ts
      mode = "revert_test";
      await service.sendGroupMessage("guard-group", { content: "@ui 修复滚动条样式" });
      await service.waitForIdle();

      assert.equal(await fs.readFile(path.join(repoDir, "tracked.ts"), "utf8"), "export const v = 1;\n");
      await assert.rejects(fs.stat(path.join(repoDir, "sneaky.tsx")));
      assert.equal(await fs.readFile(path.join(repoDir, "preexisting.ts"), "utf8"), "export const pre = 2;\n");

      const tl1 = await service.getTimeline("guard-group");
      const guardMsg1 = tl1.messages.find((m) => m.meta?.writeGuard);
      assert.ok(guardMsg1);
      assert.equal((guardMsg1!.meta!.writeGuard as { reverted: boolean }).reverted, true);
      assert.match(guardMsg1!.content, /已拦截并自动回退/);

      // 2. 非研发写独立交付目录 deliverablesDir -> 零告警、文件保留
      mode = "deliverable_test";
      await service.sendGroupMessage("guard-group", { content: "@ui 输出交互视觉稿" });
      await service.waitForIdle();

      const tl2 = await service.getTimeline("guard-group");
      assert.equal(tl2.messages.filter((m) => m.meta?.writeGuard).length, 1);
      const delivDir = await botGroupStore.ensureGroupWorkspace("guard-group");
      assert.equal(await fs.readFile(path.join(delivDir, "design.html"), "utf8"), "<div>视觉稿</div>");

      // 3. 并发存在活跃 dev：非研发回合期间出现工作树修改 -> 绝不回退，只发告警防误伤
      mode = "concurrent_dev_test";
      await service.sendGroupMessage("guard-group", { content: "@dev 开始改代码" });
      for (let i = 0; i < 50 && !devSessionId; i += 1) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(devSessionId);

      await service.sendGroupMessage("guard-group", { content: "@ui 同步给设计意见" });
      for (let i = 0; i < 100; i += 1) {
        const tl = await service.getTimeline("guard-group");
        if (tl.messages.some((m) => m.content.includes("视觉专家回复完成"))) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      sessions.finishTurn(devSessionId, "研发完成。");
      await service.waitForIdle();

      // concurrent.ts 应被完整保留未回退，且并发研发/运维期间不再向群公屏刷 writeGuard 误报 stage_event
      assert.equal(await fs.readFile(path.join(repoDir, "concurrent.ts"), "utf8"), "export const c = 1;\n");
      const tl3 = await service.getTimeline("guard-group");
      const guardAlerts = tl3.messages.filter((m) => m.meta?.writeGuard);
      assert.equal(guardAlerts.length, 1);
      const firstGuard = guardAlerts[0]!.meta!.writeGuard as {
        reverted: boolean;
        hadConcurrentImplementer: boolean;
      };
      assert.equal(firstGuard.reverted, true);
      assert.equal(firstGuard.hadConcurrentImplementer, false);
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});

test("BotGroupService 为研发类成员自动采集 meta.gitChanges（未提交修改 + 本地 commit，含增删行与不误计无关文件）", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-gitchanges-data-"));
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-gitchanges-repo-"));
  try {
    await git(["init"], repoDir);
    await git(["config", "user.email", "dev-bot@example.com"], repoDir);
    await git(["config", "user.name", "DevBot"], repoDir);
    await fs.writeFile(path.join(repoDir, "tracked.ts"), "export const a = 1;\nexport const b = 2;\n", "utf8");
    await fs.writeFile(path.join(repoDir, "preexisting.ts"), "export const pre = 1;\n", "utf8");
    await git(["add", "."], repoDir);
    await git(["commit", "-m", "chore: init"], repoDir);

    // 制造回合前已存在的脏文件（本轮未修改时绝不能算入 dev 产出）
    await fs.writeFile(path.join(repoDir, "preexisting.ts"), "export const pre = 99;\n", "utf8");

    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    await taskBotStore.createBot({ id: "pm-bot", name: "PM", provider: "codex" });
    await taskBotStore.createBot({ id: "dev-bot", name: "Dev", provider: "codex" });

    const botGroupStore = new BotGroupStore(dataDir);
    await botGroupStore.ensureRoot();

    let scenario: "uncommitted" | "committed" | "partial" | "noop" | "pm_noop" = "uncommitted";
    const sessions = new ControllableGuardSessionManager(async (input) => {
      if (scenario === "uncommitted") {
        // 修改 tracked.ts (+2 -1) 并新增 untracked feature.ts (3 行)
        await fs.writeFile(
          path.join(input.workspacePath, "tracked.ts"),
          "export const a = 10;\nexport const b = 2;\nexport const c = 3;\n",
          "utf8",
        );
        await fs.writeFile(
          path.join(input.workspacePath, "feature.ts"),
          "export const f1 = 1;\nexport const f2 = 2;\nexport const f3 = 3;\n",
          "utf8",
        );
        return "dev-turn-1 未提交改动已完成。";
      }
      if (scenario === "committed") {
        await fs.writeFile(
          path.join(input.workspacePath, "committed.ts"),
          "export const x = 1;\nexport const y = 2;\nexport const z = 3;\nexport const w = 4;\n",
          "utf8",
        );
        await git(["add", "committed.ts"], input.workspacePath);
        await git(["commit", "-m", "feat: add committed module"], input.workspacePath);
        return "dev-turn-2 已本地提交。";
      }
      if (scenario === "partial") {
        await fs.writeFile(path.join(input.workspacePath, "partial-ok.ts"), "export const ok = 1;\n", "utf8");
        await git(["add", "partial-ok.ts"], input.workspacePath);
        await git(["commit", "-m", "feat: partial commit"], input.workspacePath);
        await fs.writeFile(path.join(input.workspacePath, "partial-leftover.ts"), "export const todo = 2;\n", "utf8");
        return "dev-turn-partial 部分提交。";
      }
      if (scenario === "noop") {
        return "dev-turn-3 纯只读核查无修改。";
      }
      return "pm-turn-4 决策收口。";
    });

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions,
      maxGlobalConcurrency: 2,
    });

    try {
      await service.createGroup({
        id: "git-changes-group",
        name: "Git 变更采集测试群",
        workspacePath: repoDir,
        worktreeMode: "direct",
        orchestration: { autonomousEnabled: false },
        members: [
          { botId: "pm-bot", role: "lead", handle: "pm" },
          { botId: "dev-bot", role: "dev", handle: "dev" },
        ],
      });

      // 1. 未提交修改（新增 + 修改，忽略 preexisting.ts）
      scenario = "uncommitted";
      await service.sendGroupMessage("git-changes-group", { content: "@dev 实现功能并修改 tracked" });
      await service.waitForIdle();

      const tl1 = await service.getTimeline("git-changes-group", { limit: 20 });
      const devMsg1 = tl1.messages.find((m) => m.senderBotId === "dev-bot" && m.content.includes("dev-turn-1"));
      const gc1 = devMsg1?.meta?.gitChanges as BotGroupGitChangesMeta | undefined;
      assert.ok(gc1, "研发未提交修改必须采集 meta.gitChanges");
      assert.equal(gc1.commits.length, 0);
      assert.equal(gc1.totalFiles, 2);
      assert.equal(gc1.additions, 5);
      assert.equal(gc1.deletions, 1);
      assert.equal(gc1.commitState, "uncommitted");
      assert.equal(gc1.uncommittedCount, 2);
      assert.equal(gc1.files.some((f) => f.path === "preexisting.ts"), false, "回合前未变动的脏文件不得误计");
      assert.deepEqual(
        gc1.files.find((f) => f.path === "feature.ts"),
        { path: "feature.ts", status: "A", additions: 3, deletions: 0, committed: false },
      );
      assert.deepEqual(
        gc1.files.find((f) => f.path === "tracked.ts"),
        { path: "tracked.ts", status: "M", additions: 2, deletions: 1, committed: false },
      );
      assert.equal(JSON.stringify(gc1).includes("@@"), false, "meta.gitChanges 绝不能保存 Diff 正文");

      // 2. 本地 git commit 推进 HEAD
      scenario = "committed";
      await service.sendGroupMessage("git-changes-group", { content: "@dev 新增并提交 committed 模块" });
      await service.waitForIdle();

      const tl2 = await service.getTimeline("git-changes-group", { limit: 20 });
      const devMsg2 = tl2.messages.find((m) => m.senderBotId === "dev-bot" && m.content.includes("dev-turn-2"));
      const gc2 = devMsg2?.meta?.gitChanges as BotGroupGitChangesMeta | undefined;
      assert.ok(gc2, "研发本地 commit 必须采集 meta.gitChanges");
      assert.ok(gc2.baseSha && gc2.headSha && gc2.baseSha !== gc2.headSha);
      assert.equal(gc2.commits.length, 1);
      assert.equal(gc2.commits[0]!.subject, "feat: add committed module");
      assert.equal(gc2.commitState, "committed");
      assert.equal(gc2.uncommittedCount, 0);
      assert.deepEqual(
        gc2.files,
        [{ path: "committed.ts", status: "A", additions: 4, deletions: 0, committed: true }],
      );

      // 2.5 部分提交部分未提交 -> commitState="partial" 且准确记录 uncommittedCount
      scenario = "partial";
      await service.sendGroupMessage("git-changes-group", { content: "@dev 提交一部分留一部分" });
      await service.waitForIdle();

      const tlPartial = await service.getTimeline("git-changes-group", { limit: 20 });
      const devMsgPartial = tlPartial.messages.find((m) => m.senderBotId === "dev-bot" && m.content.includes("dev-turn-partial"));
      const gcPartial = devMsgPartial?.meta?.gitChanges as BotGroupGitChangesMeta | undefined;
      assert.ok(gcPartial);
      assert.equal(gcPartial.commits.length, 1);
      assert.equal(gcPartial.commitState, "partial");
      assert.equal(gcPartial.uncommittedCount, 1);
      assert.equal(gcPartial.totalFiles, 2);

      // 3. 研发无任何文件改动 -> 不写入 meta.gitChanges
      scenario = "noop";
      await service.sendGroupMessage("git-changes-group", { content: "@dev 只读看下代码" });
      await service.waitForIdle();
      const tl3 = await service.getTimeline("git-changes-group", { limit: 20 });
      const devMsg3 = tl3.messages.find((m) => m.senderBotId === "dev-bot" && m.content.includes("dev-turn-3"));
      assert.equal(devMsg3?.meta?.gitChanges, undefined);

      // 4. 非研发（PM）回复 -> 不采集 meta.gitChanges
      scenario = "pm_noop";
      await service.sendGroupMessage("git-changes-group", { content: "@pm 请给出方案结论" });
      await service.waitForIdle();
      const tl4 = await service.getTimeline("git-changes-group", { limit: 20 });
      const pmMsg = tl4.messages.find((m) => m.senderBotId === "pm-bot");
      assert.equal(pmMsg?.meta?.gitChanges, undefined);
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});

test("collectImplementerGitChanges 超出 50 文件截断上限时仍准确统计 uncommittedCount 与 commitState", async () => {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-gitchanges-trunc-"));
  try {
    await createGitRepo(repoDir);
    const before = await captureGitWriteSnapshot(repoDir);
    assert.ok(before);

    // 1. 提交 1 个文件
    await fs.writeFile(path.join(repoDir, "committed-one.ts"), "export const ok = 1;\n", "utf8");
    await git(["add", "committed-one.ts"], repoDir);
    await git(["commit", "-m", "feat: commit one"], repoDir);

    // 2. 再创建 52 个未提交新文件（超过 MAX_GIT_CHANGE_FILES=50）
    for (let i = 0; i < 52; i += 1) {
      await fs.writeFile(path.join(repoDir, `extra-${String(i).padStart(2, "0")}.ts`), "export const x = 1;\n", "utf8");
    }

    const changes = await collectImplementerGitChanges({ workspacePath: repoDir, before });
    assert.ok(changes);
    assert.equal(changes.truncated, true);
    assert.equal(changes.files.length, 50);
    assert.equal(changes.totalFiles, 53);
    assert.equal(changes.commitState, "partial");
    assert.equal(changes.uncommittedCount, 52);

    // 3. 把上面全部未提交文件也补齐提交后重新对比 before -> committed
    await git(["add", "."], repoDir);
    await git(["commit", "-m", "feat: commit remaining"], repoDir);
    const allCommitted = await collectImplementerGitChanges({ workspacePath: repoDir, before });
    assert.ok(allCommitted);
    assert.equal(allCommitted.commitState, "committed");
    assert.equal(allCommitted.uncommittedCount, 0);
    assert.equal(allCommitted.totalFiles, 53);
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});
