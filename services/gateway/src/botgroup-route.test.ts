import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { handleBotGroupRoute } from "./botgroup/botgroup-route.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

function createNoopSessionManager(): TaskBotSessionManager {
  let seq = 0;
  return {
    async startSession(input) {
      seq += 1;
      const now = new Date().toISOString();
      return {
        id: `s-${seq}`,
        sessionType: "development",
        title: input.title || "noop",
        provider: input.provider || "codex",
        status: "completed",
        createdAt: now,
        updatedAt: now,
        events: [],
        approvals: [],
      };
    },
    getSessionById: () => undefined,
    async waitForSessionTerminal(sessionId) {
      const now = new Date().toISOString();
      return {
        id: sessionId,
        sessionType: "development",
        title: "noop",
        provider: "codex",
        status: "completed",
        createdAt: now,
        updatedAt: now,
        events: [],
        approvals: [],
      };
    },
    listRecentSessionEvents: () => [
      {
        seq: 1,
        message: {
          type: "session-output",
          sessionId: "s-1",
          payload: {
            eventType: "item/completed",
            jsonPayload: {
              item: { type: "agentMessage", phase: "final_answer", text: "方案已整理完成。" },
            },
          },
        },
      } as never,
    ],
    interruptSession: async () => undefined,
    resolveApproval: async () => undefined,
    onSessionEvent: () => () => undefined,
  };
}

test("handleBotGroupRoute 认证保护、/botgroups 与 /api/botgroups 路由兼容及群聊消息流", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-route-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "lead-1", name: "Lead", provider: "codex" });
  await taskBotStore.createBot({ id: "dev-1", name: "Dev", provider: "claude-code" });

  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: createNoopSessionManager(),
  });

  try {
    const unauth = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: "/botgroups",
        searchParams: new URLSearchParams(),
        authorized: false,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(unauth?.status, 401);

    const created = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: "/api/botgroups",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({
          name: "API测试群",
          members: [
            { botId: "lead-1", role: "lead", handle: "lead" },
            { botId: "dev-1", role: "dev", handle: "dev" },
          ],
          orchestration: { autonomousEnabled: true, maxAutonomousHops: 8 },
        }),
      },
      service,
    );
    assert.equal(created?.status, 201);
    const groupId = ((created?.body as Record<string, unknown>).group as Record<string, unknown>).id as string;

    const defaultSettings = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: "/botgroups/settings",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(defaultSettings?.status, 200);
    assert.deepEqual((defaultSettings?.body as Record<string, unknown>).settings, {
      maxPerBotConcurrency: 3,
      maxGlobalConcurrency: 8,
    });

    const updatedSettings = await handleBotGroupRoute(
      {
        method: "PUT",
        pathname: "/api/botgroups/settings",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ maxPerBotConcurrency: 6, maxGlobalConcurrency: 12 }),
      },
      service,
    );
    assert.equal(updatedSettings?.status, 200);
    const updatedSettingsBody = (updatedSettings?.body as Record<string, unknown>).settings as Record<string, unknown>;
    assert.equal(updatedSettingsBody.maxPerBotConcurrency, 6);
    assert.equal(updatedSettingsBody.maxGlobalConcurrency, 12);
    assert.equal(typeof updatedSettingsBody.updatedAt, "string");

    const invalidSettings = await handleBotGroupRoute(
      {
        method: "PUT",
        pathname: "/botgroups/settings",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ maxGlobalConcurrency: 65 }),
      },
      service,
    );
    assert.equal(invalidSettings?.status, 400);
    assert.equal(
      (invalidSettings?.body as Record<string, unknown>).error,
      "botgroup_invalid_concurrency",
    );

    const msgResp = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: `/botgroups/${groupId}/messages`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ content: "@lead 请帮我总结下方案" }),
      },
      service,
    );
    assert.equal(msgResp?.status, 201);
    await service.waitForIdle();

    // 旧需求流水线接口已移除，应返回 404
    const legacyWfResp = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: `/botgroups/${groupId}/workflows`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(legacyWfResp?.status, 404);

    const timelineResp = await handleBotGroupRoute(
      {
        method: "GET",
        pathname: `/botgroups/${groupId}/timeline`,
        searchParams: new URLSearchParams("limit=20"),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(timelineResp?.status, 200);
    const body = timelineResp?.body as Record<string, unknown>;
    assert.ok(Array.isArray(body.messages) && body.messages.length >= 2);
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("handleBotGroupGitRoute 暴露 6 个只读 Git 端点并绑定隔离 worktree，拒绝写方法及未授权工作区，无仓库优雅降级", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { ensureGroupWorktree } = await import("./botgroup/botgroup-worktree.js");
  const execFileAsync = promisify(execFile);
  const git = async (args: string[], cwd: string) => {
    const { stdout } = await execFileAsync("git", args, { cwd });
    return stdout.trim();
  };

  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-git-route-data-"));
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-git-route-repo-"));
  try {
    await git(["init"], repoDir);
    await git(["config", "user.email", "git-route@example.com"], repoDir);
    await git(["config", "user.name", "GitRouteTester"], repoDir);
    await fs.writeFile(path.join(repoDir, "README.md"), "# Init\nline2\n", "utf8");
    await git(["add", "README.md"], repoDir);
    await git(["commit", "-m", "chore: initial commit"], repoDir);

    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    await taskBotStore.createBot({ id: "lead-1", name: "Lead", provider: "codex" });
    await taskBotStore.createBot({ id: "dev-1", name: "Dev", provider: "codex" });

    const groupStore = new BotGroupStore(dataDir);
    await groupStore.ensureRoot();

    const service = new BotGroupService({
      store: groupStore,
      taskBotStore,
      sessions: createNoopSessionManager(),
    });

    try {
      // 1. 未绑定仓库 -> 优雅返回 200 { available: false, reason: "no_git_repo" }
      const unbound = await service.createGroup({
        id: "unbound-git-grp",
        name: "无仓库群",
        members: [{ botId: "lead-1", role: "lead", handle: "lead" }],
      });
      const unboundStatus = await handleBotGroupRoute(
        {
          method: "GET",
          pathname: `/botgroups/${unbound.id}/git/status`,
          searchParams: new URLSearchParams(),
          authorized: true,
          readBody: async () => ({}),
        },
        service,
      );
      assert.equal(unboundStatus?.status, 200);
      assert.equal((unboundStatus?.body as Record<string, unknown>).available, false);
      assert.equal((unboundStatus?.body as Record<string, unknown>).reason, "no_git_repo");

      // 2. 绑定 Git 仓库且激活隔离 linked worktree
      const repoGroup = await service.createGroup({
        id: "linked-git-grp",
        name: "Worktree Git 测试群",
        workspacePath: repoDir,
        worktreeMode: "isolated",
        members: [
          { botId: "lead-1", role: "lead", handle: "lead" },
          { botId: "dev-1", role: "dev", handle: "dev" },
        ],
      });
      const prepared = await ensureGroupWorktree({
        groupId: repoGroup.id,
        repoWorkspacePath: repoDir,
        worktreesRoot: groupStore.worktreesDir,
      });
      assert.equal(prepared.usedWorktree, true);
      const wtPath = prepared.workspacePath;

      await git(["config", "user.email", "wt@example.com"], wtPath);
      await git(["config", "user.name", "WtBot"], wtPath);
      await fs.writeFile(path.join(wtPath, "committed.ts"), "export const a = 1;\n", "utf8");
      await git(["add", "committed.ts"], wtPath);
      await git(["commit", "-m", "feat: worktree commit"], wtPath);
      const wtCommitSha = await git(["rev-parse", "HEAD"], wtPath);

      await fs.writeFile(path.join(wtPath, "README.md"), "# Init\nline2\nworktree-edit\n", "utf8");
      await fs.writeFile(path.join(wtPath, "untracked.txt"), "hello\n", "utf8");

      // 注意：故意只将 repoDir 作为 allowedFilesystemRoots（不含 worktreesDir），验证 linked worktree 仍安全放行
      const routeOpts = { allowedFilesystemRoots: [repoDir] };

      const statusRes = await handleBotGroupRoute(
        {
          method: "GET",
          pathname: `/api/botgroups/${repoGroup.id}/git/status`,
          searchParams: new URLSearchParams(),
          authorized: true,
          readBody: async () => ({}),
        },
        service,
        routeOpts,
      );
      assert.equal(statusRes?.status, 200);
      const statusBody = statusRes!.body as {
        state: string;
        entries: Array<{ path: string }>;
        snapshotId?: string;
      };
      assert.equal(statusBody.state, "repository");
      assert.ok(statusBody.entries.some((e) => e.path === "README.md"));
      assert.ok(statusBody.entries.some((e) => e.path === "untracked.txt"));

      const diffRes = await handleBotGroupRoute(
        {
          method: "GET",
          pathname: `/botgroups/${repoGroup.id}/git/diff`,
          searchParams: new URLSearchParams({
            path: "README.md",
            group: "unstaged",
          }),
          authorized: true,
          readBody: async () => ({}),
        },
        service,
        routeOpts,
      );
      assert.equal(diffRes?.status, 200);
      assert.match((diffRes!.body as { diff: string }).diff, /worktree-edit/);

      const branchesRes = await handleBotGroupRoute(
        {
          method: "GET",
          pathname: `/botgroups/${repoGroup.id}/git/branches`,
          searchParams: new URLSearchParams(),
          authorized: true,
          readBody: async () => ({}),
        },
        service,
        routeOpts,
      );
      assert.equal(branchesRes?.status, 200);
      const branchEntries = (branchesRes!.body as { entries: Array<{ name: string; current: boolean }> }).entries;
      assert.ok(branchEntries.some((b) => b.name.includes("botgroup/linked-git-grp") && b.current));

      const historyRes = await handleBotGroupRoute(
        {
          method: "GET",
          pathname: `/botgroups/${repoGroup.id}/git/history`,
          searchParams: new URLSearchParams({ limit: "1" }),
          authorized: true,
          readBody: async () => ({}),
        },
        service,
        routeOpts,
      );
      assert.equal(historyRes?.status, 200);
      const historyBody = historyRes!.body as {
        entries: Array<{ hash: string; subject: string }>;
        hasMore: boolean;
        nextCursor: string | null;
      };
      assert.equal(historyBody.entries.length, 1);
      assert.equal(historyBody.entries[0]!.hash, wtCommitSha);
      assert.equal(historyBody.hasMore, true);
      assert.ok(historyBody.nextCursor);

      // 分页游标连续性（跨请求仍保留 HMAC 密钥）
      const historyPage2 = await handleBotGroupRoute(
        {
          method: "GET",
          pathname: `/botgroups/${repoGroup.id}/git/history`,
          searchParams: new URLSearchParams({ limit: "5", cursor: historyBody.nextCursor! }),
          authorized: true,
          readBody: async () => ({}),
        },
        service,
        routeOpts,
      );
      assert.equal(historyPage2?.status, 200);
      assert.equal((historyPage2!.body as { entries: Array<{ subject: string }> }).entries[0]!.subject, "chore: initial commit");

      const commitFilesRes = await handleBotGroupRoute(
        {
          method: "GET",
          pathname: `/botgroups/${repoGroup.id}/git/commit-files`,
          searchParams: new URLSearchParams({ commit: wtCommitSha }),
          authorized: true,
          readBody: async () => ({}),
        },
        service,
        routeOpts,
      );
      assert.equal(commitFilesRes?.status, 200);
      assert.ok((commitFilesRes!.body as { entries: Array<{ path: string }> }).entries.some((e) => e.path === "committed.ts"));

      const commitDiffRes = await handleBotGroupRoute(
        {
          method: "GET",
          pathname: `/botgroups/${repoGroup.id}/git/commit-diff`,
          searchParams: new URLSearchParams({ commit: wtCommitSha, path: "committed.ts" }),
          authorized: true,
          readBody: async () => ({}),
        },
        service,
        routeOpts,
      );
      assert.equal(commitDiffRes?.status, 200);
      assert.match((commitDiffRes!.body as { diff: string }).diff, /export const a = 1;/);

      // 3. 写方法与 switch 端点必须拦截
      const postSwitchRes = await handleBotGroupRoute(
        {
          method: "POST",
          pathname: `/botgroups/${repoGroup.id}/git/switch`,
          searchParams: new URLSearchParams(),
          authorized: true,
          readBody: async () => ({ ref: "main" }),
        },
        service,
        routeOpts,
      );
      assert.equal(postSwitchRes?.status, 405);

      const getSwitchRes = await handleBotGroupRoute(
        {
          method: "GET",
          pathname: `/botgroups/${repoGroup.id}/git/switch`,
          searchParams: new URLSearchParams(),
          authorized: true,
          readBody: async () => ({}),
        },
        service,
        routeOpts,
      );
      assert.equal(getSwitchRes?.status, 404);

      // 4. 越权工作区必须 403 拦截
      const forbiddenRes = await handleBotGroupRoute(
        {
          method: "GET",
          pathname: `/botgroups/${repoGroup.id}/git/status`,
          searchParams: new URLSearchParams(),
          authorized: true,
          readBody: async () => ({}),
        },
        service,
        { allowedFilesystemRoots: [dataDir] },
      );
      assert.equal(forbiddenRes?.status, 403);
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});

test("handleBotGroupRoute 定向拍板 replyToAskSeq 幂等短路与 POST /asks/:askRef/dismiss", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-ask-route-"));
  const taskBotStore = new TaskBotStore(dataDir);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "lead-1", name: "Lead", provider: "codex" });
  await taskBotStore.createBot({ id: "dev-1", name: "Dev", provider: "claude-code" });

  const store = new BotGroupStore(dataDir);
  await store.ensureRoot();
  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: createNoopSessionManager(),
  });

  try {
    const group = await service.createGroup({
      name: "定向拍板路由测试群",
      members: [
        { botId: "lead-1", role: "lead", handle: "lead" },
        { botId: "dev-1", role: "dev", handle: "dev" },
      ],
    });

    const askA = await service.appendAndBroadcastMessage(group.id, {
      senderType: "bot",
      senderBotId: "lead-1",
      senderName: "Lead",
      senderRole: "lead",
      kind: "chat",
      content: "请确认方案 A",
      meta: { askUser: true, askUserQuestion: "是否推进 A？" },
    });
    const askB = await service.appendAndBroadcastMessage(group.id, {
      senderType: "bot",
      senderBotId: "dev-1",
      senderName: "Dev",
      senderRole: "dev",
      kind: "chat",
      content: "请确认方案 B",
      meta: { askUser: true, askUserQuestion: "是否推进 B？" },
    });

    // 非法 replyToAskSeq 返回 400；不存在的 askSeq 返回 404
    const badSeq = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: `/botgroups/${group.id}/messages`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ content: "同意", replyToAskSeq: -1 }),
      },
      service,
    );
    assert.equal(badSeq?.status, 400);

    const missingAsk = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: `/botgroups/${group.id}/messages`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ content: "同意", replyToAskSeq: 9999 }),
      },
      service,
    );
    assert.equal(missingAsk?.status, 404);

    // 首次定向拍板 A 返回 201，并保留 B
    const firstReply = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: `/api/botgroups/${group.id}/messages`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({
          content: "同意 A",
          replyToAskSeq: askA.seq,
          replyToAskId: askA.id,
        }),
      },
      service,
    );
    assert.equal(firstReply?.status, 201);
    const firstBody = firstReply!.body as Record<string, unknown>;
    assert.equal(firstBody.pendingAskCount, 1);
    await service.waitForIdle();

    // 重复拍板 A 返回 200 alreadyResolved: true
    const dupReply = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: `/botgroups/${group.id}/messages`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({
          content: "同意 A",
          replyToAskSeq: askA.seq,
        }),
      },
      service,
    );
    assert.equal(dupReply?.status, 200);
    const dupBody = dupReply!.body as Record<string, unknown>;
    assert.equal(dupBody.alreadyResolved, true);
    assert.equal(dupBody.askStatus, "resolved");

    // POST /asks/:askRef/dismiss 支持按 messageId（或 seq）忽略，且空体调用不报错
    const dismissRes = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: `/api/botgroups/${group.id}/asks/${askB.id}/dismiss`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => {
          throw new Error("invalid_json_body");
        },
      },
      service,
    );
    assert.equal(dismissRes?.status, 200);
    const dismissBody = dismissRes!.body as {
      ok: boolean;
      alreadySettled: boolean;
      ask: { seq: number; askUserStatus: string };
      pendingAsk: boolean;
      pendingAskCount: number;
    };
    assert.equal(dismissBody.ok, true);
    assert.equal(dismissBody.alreadySettled, false);
    assert.equal(dismissBody.ask.seq, askB.seq);
    assert.equal(dismissBody.ask.askUserStatus, "dismissed");
    assert.equal(dismissBody.pendingAsk, false);
    assert.equal(dismissBody.pendingAskCount, 0);

    // 再次 dismiss 同一卡片保持幂等
    const repeatDismiss = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: `/botgroups/${group.id}/asks/${askB.seq}/dismiss`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ reason: "duplicate_click" }),
      },
      service,
    );
    assert.equal(repeatDismiss?.status, 200);
    assert.equal((repeatDismiss!.body as { alreadySettled: boolean }).alreadySettled, true);

    // 不存在的 askRef dismiss 返回 404
    const missingDismiss = await handleBotGroupRoute(
      {
        method: "POST",
        pathname: `/botgroups/${group.id}/asks/gm-missing/dismiss`,
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({}),
      },
      service,
    );
    assert.equal(missingDismiss?.status, 404);
  } finally {
    await service.dispose();
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("群消息幂等：慢路由并发合并、回执丢失、跨进程重放、旧端和真实失败重试", { timeout: 15000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-dedupe-"));
  const taskBotStore = new TaskBotStore(dir);
  const store = new BotGroupStore(dir);
  await taskBotStore.ensureRoot();
  await store.ensureRoot();
  for (const id of ["lead","dev"]) await taskBotStore.createBot({ id, name: id, provider: "codex" });
  const sessions = createNoopSessionManager();
  let starts = 0, routes = 0;
  const start = sessions.startSession.bind(sessions);
  sessions.startSession = async input => { starts++; return start(input); };
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const create = () => new BotGroupService({
    store, taskBotStore, sessions,
    providers: { list: () => [], get: id => ({ id, type: "openai-compatible", enabled: true,
      baseUrl: "http://127.0.0.1:9999/v1", apiKey: "test" } as never) },
    fetchImpl: async () => {
      routes++; entered(); await gate;
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        claims: [{ botId: "lead", note: "核对" }],
      }) } }] });
    },
  });
  let service = create();
  t.after(async () => {
    release();
    await service.waitForIdle();
    await service.dispose();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const group = await service.createGroup({ name: "发送幂等",
    orchestration: { autonomousEnabled: false, autoRouteProviderConfigId: "fast", autoRouteModel: "mini" },
    members: [{ botId: "lead", role: "lead", handle: "lead" }, { botId: "dev", role: "dev", handle: "dev" }] });
  const received: unknown[] = [];
  service.subscribe(group.id, event => {
    if (event.type === "message") received.push(event.payload);
  });
  const post = async (clientMessageId: unknown, patch = {}) => {
    const res = await handleBotGroupRoute({ method: "POST", pathname: "/api/botgroups/" + group.id + "/messages",
      searchParams: new URLSearchParams(), authorized: true,
      readBody: async () => ({ content: "检查新功能", clientMessageId, ...patch }) }, service);
    return { status: res?.status, body: res?.body as { error?: string; deduped?: boolean;
      userMessage: { id: string; meta: { clientMessageId?: string } } } };
  };
  for (const invalid of [null, 42, "abc", "a".repeat(129), "bad value"]) {
    const response = await post(invalid);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, "botgroup_invalid_client_message_id");
  }
  const id = "msg-1.a:b_c";
  const first = post(id);
  await ready;
  const retry = post(id);
  const conflict = await post(id, {content: "不同内容"});
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, "botgroup_client_message_id_conflict");
  release();
  const [a,b] = await Promise.all([first,retry]);
  assert.equal(a.status,201);
  assert.deepEqual(a,b);
  assert.equal(a.body.userMessage.meta.clientMessageId,id);
  await service.waitForIdle();
  assert.ok(received.some(m => (m as typeof a.body.userMessage).meta?.clientMessageId === id));
  const replay = async () => {
    const res = await post(id);
    assert.equal(res.status,200);
    assert.equal(res.body.deduped,true);
    assert.equal(res.body.userMessage.id,a.body.userMessage.id);
    assert.equal(routes,1);
    assert.equal(starts,1);
  };
  await replay();
  await service.dispose();
  service = create();
  await replay();
  for (const patch of [{mentions:["dev"]},{deliveryMode:"queue"},{attachments:[{id:"a"}]},{replyToSeq:1},{interrupt:true}])
    assert.equal((await post(id,patch)).status,409);
  const timeline = await service.getTimeline(group.id);
  assert.deepEqual(timeline.messages.filter(m => m.senderType === "user").map(m => m.meta?.clientMessageId), [id]);
  for (const [key, patch] of [["different-id",{}],[id,{senderName:"另一位"}],[undefined,{}]] as const) {
    const next = await post(key,patch);
    assert.equal(next.status,201);
    assert.notEqual(next.body.userMessage.id,a.body.userMessage.id);
    await service.waitForIdle();
  }
  assert.equal((await post("failed-id",{content:""})).status,400);
  assert.equal((await post("failed-id")).status,201);
  await service.waitForIdle();
  assert.equal(starts,5);

  // 模拟原始消息已写入、后续步骤抛错。即使超过最近一页也不可重投。
  const append = store.appendMessage.bind(store);
  store.appendMessage = async (...args) => {
    const msg = await append(...args);
    if (msg.meta?.clientMessageId === "lost-receipt") throw new Error("after append");
    return msg;
  };
  assert.equal((await post("lost-receipt")).status, 500);
  store.appendMessage = append;
  for (let i=0; i<51; i++) {
    await append(group.id, { senderType: "system", senderName: "群聊调度", kind: "stage_event", content: String(i) });
  }
  const replayed = await post("lost-receipt");
  assert.equal(replayed.status, 200);
  assert.equal(replayed.body.deduped, true);
  assert.equal(replayed.body.userMessage.meta.clientMessageId, "lost-receipt");
  assert.equal(starts, 5);
});
