import { internalTree } from "./test-support/distribution.test.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { AcpRuntimeSettingsStore } from "./acp-runtime-settings-store.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { handleBotGroupRoute } from "./botgroup/botgroup-route.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import {
  consumeDeployPendingOnStartup,
  loadRuntimeBuildStamp,
  readDeployPending,
  writeDeployPending,
} from "./deploy-handoff.js";
import type { ServerMessage } from "./protocol.js";
import type { RemoteSession } from "./session.js";
import { GATEWAY_RESTART_FAILURE_REASON } from "./session-final-answer.js";
import type { SessionTimelineEntry } from "./session-history.js";
import { TaskBotStore } from "./taskbot-store.js";

const execFileAsync = promisify(execFile);

test("构建印章解析与启动期内存冻结（改写磁盘不影响已加载印章）", async () => {
  const distDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-stamp-"));
  try {
    assert.equal(loadRuntimeBuildStamp(distDir), undefined);

    await fs.writeFile(
      path.join(distDir, ".build-stamp.json"),
      JSON.stringify({
        gitCommit: "18ae4411aaabbbcccdddeeefff00011122233344",
        shortCommit: "18ae4411",
        consoleV2Hash: "hash123",
        builtAt: "2026-12-04T12:11:05.000Z",
        gatewayVersion: "1.5.52",
      }),
      "utf8",
    );

    const frozen = loadRuntimeBuildStamp(distDir);
    assert.ok(frozen);
    assert.equal(frozen.shortCommit, "18ae4411");
    assert.equal(frozen.consoleV2Hash, "hash123");
    assert.equal(Object.isFrozen(frozen), true);

    // 模拟重编译覆盖磁盘 .build-stamp.json，内存冻结值应保持不变
    await fs.writeFile(
      path.join(distDir, ".build-stamp.json"),
      JSON.stringify({ gitCommit: "99999999000", shortCommit: "99999999", builtAt: "later" }),
      "utf8",
    );
    assert.equal(frozen.shortCommit, "18ae4411");
  } finally {
    await fs.rm(distDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("deploy-pending.json 消费、推进 Ops lastSeenSeq、防重放单次只读核验与原子清理", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-handoff-"));
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-handoff-repo-"));
  try {
    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const { bot: leadBot } = await taskBotStore.createBot({
      name: "产品经理 · PM",
      provider: "codex",
      workspacePath: repoDir,
    });
    const { bot: opsBot } = await taskBotStore.createBot({
      name: "运维发布 · Ops",
      provider: "codex",
      workspacePath: repoDir,
    });

    const groupStore = new BotGroupStore(dataDir);
    await groupStore.ensureRoot();
    const group = await groupStore.createGroup({
      name: "设计研发群",
      workspacePath: repoDir,
      worktreeMode: "direct",
      members: [
        { botId: leadBot.id, role: "lead", handle: "lead" },
        { botId: opsBot.id, role: "ops", handle: "ops" },
      ],
      orchestration: { taskIsolationMode: "legacy" },
    });

    // 模拟管理员第 240 条批准消息，且旧 Ops 会话停留在 lastSeenSeq=238
    await groupStore.saveMemberSession(group.id, {
      botId: opsBot.id,
      sessionId: "old-ops-sess",
      provider: "codex",
      bootstrapHash: "old-hash",
      lastSeenSeq: 238,
      turnCount: 3,
      updatedAt: new Date().toISOString(),
    });

    const promptsSeen: string[] = [];
    const fakeSessions = {
      startSession: async (input: { prompt: string; title?: string; workspacePath: string }) => {
        promptsSeen.push(input.prompt);
        const id = `verify_sess_${promptsSeen.length}`;
        const session = {
          id,
          sessionType: "development",
          title: input.title ?? id,
          status: "completed",
          provider: "codex",
          workspacePath: input.workspacePath,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          events: [],
          approvals: [],
        } as unknown as RemoteSession;
        return session;
      },
      getSessionById: () => undefined,
      waitForSessionTerminal: async (id: string) => ({ id, status: "completed" } as unknown as RemoteSession),
      listRecentSessionEvents: (id: string) => [
        {
          seq: 1,
          message: {
            type: "session-output",
            sessionId: id,
            payload: {
              eventType: "item/completed",
              jsonPayload: {
                item: { type: "agentMessage", phase: "final_answer", text: "只读核验通过，PID 运行正常。" },
              },
            },
          },
        } as unknown as SessionTimelineEntry,
      ],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: (_l: (m: ServerMessage) => void) => () => {},
    };

    const bgService = new BotGroupService({
      store: groupStore,
      taskBotStore,
      sessions: fakeSessions,
    });

    const nowMs = Date.parse("2026-12-04T12:11:00.000Z");
    await writeDeployPending(dataDir, {
      version: 1,
      handoffId: "dp_test_1",
      targetCommit: "18ae4411aaabbb",
      groupId: group.id,
      sourceSeq: 240,
      opsBotId: opsBot.id,
      phase: "restarting",
      requestedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 300_000).toISOString(),
    });

    const first = await consumeDeployPendingOnStartup({
      dataDirectoryPath: dataDir,
      runningCommit: "18ae4411",
      currentPid: 998877,
      now: () => new Date(nowMs + 5_000),
      onVerified: async (rec, meta) => {
        await bgService.handleDeployPendingCompleted(rec, meta);
      },
    });
    assert.equal(first.consumed, true);
    assert.equal(first.reason, "completed");

    await bgService.waitForIdle();

    // 验证 deploy-pending.json 已原子清理，且二次消费零副作用
    assert.equal(await readDeployPending(dataDir), null);
    const second = await consumeDeployPendingOnStartup({
      dataDirectoryPath: dataDir,
      runningCommit: "18ae4411",
      now: () => new Date(nowMs + 10_000),
      onVerified: async () => {
        throw new Error("should not be called twice");
      },
    });
    assert.equal(second.consumed, false);
    assert.equal(second.reason, "none");

    // 验证 Ops lastSeenSeq 已推进 >= 240，公屏有重启回执且验收回合含只读硬护栏
    const updatedSessions = await groupStore.getMemberSessions(group.id);
    assert.ok((updatedSessions[opsBot.id]?.lastSeenSeq ?? 0) >= 240);
    const feed = await groupStore.queryMessages(group.id, { limit: 20 });
    assert.equal(
      feed.messages.some((m) => m.kind === "stage_event" && m.content.includes("计划内重启完成")),
      true,
    );
    assert.equal(promptsSeen.length, 1);
    assert.match(promptsSeen[0]!, /\[SYSTEM: DEPLOY_HANDOFF_VERIFIED\]/);
    assert.match(promptsSeen[0]!, /严禁再次执行 git merge \/ git push \/ build \/ restart/);

    // 验证超过 5 分钟 TTL 的过期记录自动清理且不发送消息
    await writeDeployPending(dataDir, {
      version: 1,
      handoffId: "dp_expired_1",
      targetCommit: "18ae4411",
      groupId: group.id,
      phase: "restarting",
      requestedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 10_000).toISOString(),
    });
    const expiredRes = await consumeDeployPendingOnStartup({
      dataDirectoryPath: dataDir,
      runningCommit: "18ae4411",
      now: () => new Date(nowMs + 400_000),
      onVerified: async () => {
        throw new Error("expired handoff must not trigger onVerified");
      },
    });
    assert.equal(expiredRes.consumed, false);
    assert.equal(expiredRes.reason, "expired");
    assert.equal(await readDeployPending(dataDir), null);

    await bgService.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
    await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

if (internalTree) {
test("gateway_service.sh check-idempotent 与 restart --async 同 Commit 快速幂等短路", async () => {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-sh-repo-"));
  const dataDir = path.join(repoDir, "services", "gateway", "data");
  await fs.mkdir(dataDir, { recursive: true });
  await execFileAsync("git", ["init"], { cwd: repoDir });
  await execFileAsync("git", ["config", "user.name", "Test"], { cwd: repoDir });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
  await fs.writeFile(path.join(repoDir, "README.md"), "hello\n", "utf8");
  await execFileAsync("git", ["add", "README.md"], { cwd: repoDir });
  await execFileAsync("git", ["commit", "-m", "init"], { cwd: repoDir });
  const { stdout: headOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoDir });
  const headCommit = headOut.trim();
  const shortCommit = headCommit.slice(0, 8);

  const mockServer = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        gatewayName: "Test",
        gatewayVersion: "1.5.52",
        runningCommit: shortCommit,
        startedAt: new Date().toISOString(),
      }),
    );
  });
  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));

  try {
    const addr = mockServer.address();
    assert.ok(addr && typeof addr === "object");
    const healthUrl = `http://127.0.0.1:${addr.port}/healthz`;
    const scriptPath = path.resolve(process.cwd(), "../../scripts/gateway_service.sh");
    // 兼容从仓库根或 services/gateway 执行测试时的路径解析
    const resolvedScript = await fs
      .stat(scriptPath)
      .then(() => scriptPath)
      .catch(() => path.resolve(process.cwd(), "scripts/gateway_service.sh"));

    const commonEnv = {
      ...process.env,
      RCODEX_ROOT_DIR: repoDir,
      GATEWAY_DATA_DIR: dataDir,
      RCODEX_HEALTH_URL: healthUrl,
      RCODEX_SKIP_BUILD: "true",
    };

    // 1. /healthz runningCommit 与 targetCommit 一致时 <2s 返回 ALREADY_DEPLOYED
    const startMs = Date.now();
    const checkRes = await execFileAsync(
      "bash",
      [resolvedScript, "check-idempotent", headCommit],
      { env: commonEnv, timeout: 5000 },
    );
    assert.match(checkRes.stdout, /ALREADY_DEPLOYED/);
    assert.ok(Date.now() - startMs < 2000);

    // 2. restart --async --target-commit 同 commit 直接幂等短路返回 ALREADY_DEPLOYED（0 构建、0 重启）
    const restartShort = await execFileAsync(
      "bash",
      [resolvedScript, "restart", "--async", "--target-commit", shortCommit],
      { env: commonEnv, timeout: 5000 },
    );
    assert.match(restartShort.stdout, /ALREADY_DEPLOYED/);

    // 3. 即使无健康端口，未过期 deploy-pending.json restarting 锁也会在 <2s 内短路返回 DEPLOY_IN_PROGRESS
    await writeDeployPending(dataDir, {
      version: 1,
      handoffId: "dp_lock_test",
      targetCommit: headCommit,
      phase: "restarting",
      requestedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 180_000).toISOString(),
    });
    const lockShort = await execFileAsync(
      "bash",
      [resolvedScript, "check-idempotent", headCommit],
      { env: { ...commonEnv, RCODEX_HEALTH_URL: "http://127.0.0.1:9/healthz" }, timeout: 5000 },
    );
    assert.match(lockShort.stdout, /DEPLOY_IN_PROGRESS/);
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    await fs.rm(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("gateway_service.sh 在隔离 HOME 下回退 getent passwd 宿主目录定位 gateway.env 并透传给 restart worker", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-sh-home-"));
  const isolatedHome = path.join(tmpDir, "antigravity-profiles", "acct-test");
  const realHome = path.join(tmpDir, "real-home");
  const customHome = path.join(tmpDir, "custom-home");
  const fakeBin = path.join(tmpDir, "bin");
  const workerArgsFile = path.join(tmpDir, "worker-args.txt");

  try {
    await fs.mkdir(isolatedHome, { recursive: true });
    await fs.mkdir(path.join(realHome, ".rcodex", "gateway"), { recursive: true });
    await fs.mkdir(path.join(realHome, ".claude"), { recursive: true });
    await fs.mkdir(path.join(customHome, ".rcodex", "gateway"), { recursive: true });
    await fs.mkdir(path.join(customHome, ".claude"), { recursive: true });
    await fs.mkdir(fakeBin, { recursive: true });

    await fs.writeFile(
      path.join(realHome, ".rcodex", "gateway", "gateway.env"),
      "GATEWAY_PORT=19787\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(realHome, ".claude", "rcodex-provider.env"),
      "TEST_PROVIDER_TAG=real_home_loaded\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(customHome, ".rcodex", "gateway", "gateway.env"),
      "GATEWAY_PORT=19888\n",
      "utf8",
    );

    const writeExe = async (name: string, body: string) => {
      const p = path.join(fakeBin, name);
      await fs.writeFile(p, body, "utf8");
      await fs.chmod(p, 0o755);
    };
    await writeExe(
      "getent",
      `#!/usr/bin/env bash\necho "tester:x:$(id -u):$(id -g)::${realHome}:/bin/bash"\n`,
    );
    await writeExe("systemctl", "#!/usr/bin/env bash\nexit 1\n");
    await writeExe(
      "setsid",
      `#!/usr/bin/env bash\nshift\nprintf '%s\\n' "$@" > "${workerArgsFile}"\n`,
    );

    const scriptPath = path.resolve(process.cwd(), "../../scripts/gateway_service.sh");
    const resolvedScript = await fs
      .stat(scriptPath)
      .then(() => scriptPath)
      .catch(() => path.resolve(process.cwd(), "scripts/gateway_service.sh"));

    const cleanBaseEnv: NodeJS.ProcessEnv = {
      PATH: `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      RCODEX_GATEWAY_SERVICE_LIBRARY_ONLY: "true",
      GATEWAY_RESTART_LOG_FILE: path.join(tmpDir, "restart.log"),
    };

    // 1. 隔离 HOME 无 gateway.env -> 自动回退到 getent passwd 返回的 realHome，清理漂移 XDG_* 并向 worker 透传干净环境
    const driftedProfileDir = path.join(tmpDir, "antigravity-profiles", "acct-drifted");
    const resIsolated = await execFileAsync(
      "bash",
      [
        "-c",
        `source "${resolvedScript}"; launch_restart_worker "${tmpDir}/ack" "${tmpDir}/status"; printf '%s|%s|%s|%s|%s|%s|%s|%s|%s' "$USER_HOME" "$HOME" "$GATEWAY_ENV_FILE" "$PORT" "$CLAUDE_HOME" "\${TEST_PROVIDER_TAG:-}" "\${XDG_CONFIG_HOME:-}" "\${XDG_DATA_HOME:-}" "\${XDG_RUNTIME_DIR:-}"`,
      ],
      {
        env: {
          ...cleanBaseEnv,
          HOME: isolatedHome,
          USERPROFILE: driftedProfileDir,
          XDG_CONFIG_HOME: path.join(driftedProfileDir, ".config"),
          XDG_DATA_HOME: path.join(driftedProfileDir, ".local", "share"),
          XDG_CACHE_HOME: path.join(driftedProfileDir, ".cache"),
          XDG_STATE_HOME: path.join(driftedProfileDir, ".local", "state"),
          XDG_RUNTIME_DIR: path.join(driftedProfileDir, "run"),
        },
        timeout: 5000,
      },
    );
    const [outUserHome, outHome, outEnvFile, outPort, outClaudeHome, outTag, outXdgConfig, outXdgData, outXdgRuntime] =
      resIsolated.stdout.split("|");
    assert.equal(outUserHome, realHome);
    assert.equal(outHome, realHome);
    assert.equal(outEnvFile, `${realHome}/.rcodex/gateway/gateway.env`);
    assert.equal(outPort, "19787");
    assert.equal(outClaudeHome, `${realHome}/.claude`);
    assert.equal(outTag, "real_home_loaded");
    assert.equal(outXdgConfig, "");
    assert.equal(outXdgData, "");
    assert.equal(outXdgRuntime?.includes("antigravity-profiles"), false);
    const workerArgs = await fs.readFile(workerArgsFile, "utf8");
    assert.match(workerArgs, new RegExp(`^HOME=${realHome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
    assert.match(workerArgs, /^XDG_CONFIG_HOME$/m);
    assert.doesNotMatch(workerArgs, /antigravity-profiles/);

    // 1b. 即便 HOME 已是 realHome，只要继承了 antigravity-profiles 的 XDG_* 也必须一并清理
    const resDriftedXdgOnly = await execFileAsync(
      "bash",
      [
        "-c",
        `source "${resolvedScript}"; printf '%s|%s|%s|%s' "\${XDG_CONFIG_HOME:-}" "\${XDG_DATA_HOME:-}" "\${USERPROFILE:-}" "\${XDG_RUNTIME_DIR:-}"`,
      ],
      {
        env: {
          ...cleanBaseEnv,
          HOME: realHome,
          USERPROFILE: driftedProfileDir,
          XDG_CONFIG_HOME: path.join(driftedProfileDir, ".config"),
          XDG_DATA_HOME: path.join(driftedProfileDir, ".local", "share"),
          XDG_RUNTIME_DIR: path.join(driftedProfileDir, "run"),
        },
        timeout: 5000,
      },
    );
    const [dxConfig, dxData, dxUserProfile, dxRuntime] = resDriftedXdgOnly.stdout.split("|");
    assert.equal(dxConfig, "");
    assert.equal(dxData, "");
    assert.equal(dxUserProfile, "");
    assert.equal(dxRuntime?.includes("antigravity-profiles"), false);

    // 2. HOME 下自带 gateway.env -> 保留该 HOME 不误覆盖
    const resCustom = await execFileAsync(
      "bash",
      [
        "-c",
        `source "${resolvedScript}"; printf '%s|%s|%s|%s' "$USER_HOME" "$HOME" "$GATEWAY_ENV_FILE" "$PORT"`,
      ],
      { env: { ...cleanBaseEnv, HOME: customHome }, timeout: 5000 },
    );
    assert.equal(
      resCustom.stdout,
      `${customHome}|${customHome}|${customHome}/.rcodex/gateway/gateway.env|19888`,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

}
test("验收链按创建时上限接力，自动路由与显式委派一致，普通群聊独立", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-verify-hops-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }));
  const settings = new AcpRuntimeSettingsStore(path.join(dir, "runtime.json"));
  const taskBotStore = new TaskBotStore(dir);
  const store = new BotGroupStore(dir);
  await taskBotStore.ensureRoot();
  await store.ensureRoot();
  const { bot: ops } = await taskBotStore.createBot({ name: "Ops", provider: "codex" });
  const { bot: lead } = await taskBotStore.createBot({ name: "Lead", provider: "codex" });
  const group = await store.createGroup({
    name: "验收测试群",
    members: [{ botId: ops.id, role: "ops", handle: "ops" }, { botId: lead.id, role: "lead", handle: "lead" }],
    orchestration: {
      taskIsolationMode: "legacy",
      autonomousEnabled: true, maxAutonomousHops: 1, autoRouteProviderConfigId: "fake", autoRouteModel: "router",
    },
  });
  const prompts: string[] = [];
  const decisions: string[] = [];
  const answers = new Map<string, string>();
  let auto = false;
  const service = new BotGroupService({
    store, taskBotStore,
    getDeployVerificationMaxHops: () => settings.snapshot().deployVerificationMaxHops,
    providers: {
      list: () => [],
      get: () => ({ id: "fake", type: "openai-compatible", enabled: true, displayName: "Fake",
        baseUrl: "https://example.invalid/v1", apiKey: "fixture", defaultModel: "router" } as never),
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      decisions.push(body.messages.find((m: { role: string }) => m.role === "user").content);
      const content = JSON.stringify({ handoffs: [{ botId: ops.id, task: "复查健康状态" }] });
      return Response.json({ choices: [{ message: { content } }] });
    },
    sessions: {
      startSession: async input => {
        prompts.push(input.prompt);
        const id = "verify_" + answers.size;
        if (auto && prompts.length === 1) settings.update({ deployVerificationMaxHops: 1 });
        const to = input.title?.includes("Ops") ? "lead" : "ops";
        const action = JSON.stringify({ action: "delegate", handoffs: [{ to, task: "复核本次运行状态" }] });
        answers.set(id, auto && prompts.length === 2 ? "初验已完成，需要运维复查健康状态。"
          : "状态已核对。\n```botgroup-action\n" + action + "\n```");
        return { id, status: "completed", provider: "codex" } as RemoteSession;
      },
      getSessionById: () => undefined,
      waitForSessionTerminal: async id => ({ id, status: "completed" }) as RemoteSession,
      listRecentSessionEvents: id => [{
        message: {
          type: "session-output", sessionId: id, timestamp: new Date().toISOString(),
          payload: {
            sessionId: id, stream: "event", eventType: "item/completed",
            jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: answers.get(id) } },
          },
        },
      }],
      interruptSession: async () => undefined, resolveApproval: async () => undefined, onSessionEvent: () => () => {},
    },
  });
  t.after(() => service.dispose());
  const verify = async (limit: number) => {
    prompts.length = 0;
    await service.handleDeployPendingCompleted({
      version: 1, handoffId: "dp_" + limit, targetCommit: "18ae4411", groupId: group.id, opsBotId: ops.id,
      phase: "verifying", requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(),
    }, { commitMatched: true, runningCommit: "18ae4411", newPid: 101 });
    await service.waitForIdle();
    assert.equal(prompts.length, limit);
    for (const prompt of prompts) assert.match(prompt, /严禁再次执行 git merge \/ git push \/ build \/ restart/);
    const feed = await store.queryMessages(group.id, { limit: 50 });
    const guard = feed.messages.filter(m => m.meta?.autonomousGuard === "max_hops").at(-1);
    assert.ok(guard?.content.includes(`（${limit} 步）`));
  };
  await verify(2);
  settings.update({ deployVerificationMaxHops: 6 });
  auto = true;
  await verify(6);
  assert.ok(decisions.some(text => text.includes("当前接力步数：2/6")));
  auto = false;
  await verify(1);
  settings.update({ deployVerificationMaxHops: 6 });
  prompts.length = 0;
  await service.sendGroupMessage(group.id, { content: "@ops 核对普通任务" });
  await service.waitForIdle();
  assert.equal(prompts.length, 1);
});

test("enforced 模式计划内重启自动结案原发布任务，同时保留并发无关任务与多分支中断保护", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-deploy-settle-"));
  t.after(async () => { await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); });
  const store = new BotGroupStore(path.join(tmpDir, "botgroups"));
  const taskBotStore = new TaskBotStore(path.join(tmpDir, "taskbots"));
  await taskBotStore.ensureRoot();
  await store.ensureRoot();
  const { bot: ops } = await taskBotStore.createBot({ name: "Ops", provider: "codex" });
  const { bot: dev } = await taskBotStore.createBot({ name: "Dev", provider: "codex" });
  const group = await store.createGroup({
    name: "发布结案测试群",
    workspacePath: tmpDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [
      { botId: ops.id, role: "ops", handle: "ops" },
      { botId: dev.id, role: "lead", handle: "dev" },
    ],
  });
  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: {
      startSession: async () => ({ id: "s", status: "completed", provider: "codex" }) as RemoteSession,
      sendTurn: async () => ({ id: "s", status: "completed", provider: "codex" }) as RemoteSession,
      getSessionById: () => undefined,
      waitForSessionTerminal: async () => ({ id: "s", status: "completed" }) as RemoteSession,
      listRecentSessionEvents: () => [],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: () => () => {},
    },
  });
  t.after(() => service.dispose());

  const ledger = service.ledger(group.id);
  await ledger.recoverGroup();
  // 1) 原发布任务（仅 ops 在途）+ 2) 同群并发无关业务任务（dev 在途）+ 3) 含 ops 与 dev 双分支的复合任务
  const deployRoot = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "批准重启发布" });
  const deployTask = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${deployRoot.seq}`, rootSeq: deployRoot.seq },
    [ops.id],
    deployRoot.id,
  );
  const otherRoot = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "同步排查另一个接口" });
  const otherTask = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${otherRoot.seq}`, rootSeq: otherRoot.seq },
    [dev.id],
    otherRoot.id,
  );
  const sharedRoot = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "双人并行任务" });
  const sharedTask = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${sharedRoot.seq}`, rootSeq: sharedRoot.seq },
    [ops.id, dev.id],
    sharedRoot.id,
  );

  // 先验证 commitMatched=false 时绝不误结案
  await service.handleDeployPendingCompleted(
    {
      version: 1, handoffId: "dp_mismatch", targetCommit: "aaaaaaaa", groupId: group.id,
      sourceSeq: deployRoot.seq, opsBotId: ops.id, phase: "verifying",
      requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(),
    },
    { commitMatched: false, runningCommit: "bbbbbbbb", newPid: 201 },
    { autoVerifyTurn: false },
  );
  assert.equal((await ledger.getTask(deployTask.identity.taskId))?.status, "interrupted_by_restart");

  // 随后 commitMatched=true：仅自动结案 deployTask，otherTask 与 sharedTask 必须继续保留 interrupted_by_restart
  await service.handleDeployPendingCompleted(
    {
      version: 1, handoffId: "dp_ok", targetCommit: "aaaaaaaa", groupId: group.id,
      sourceSeq: deployRoot.seq, opsBotId: ops.id, phase: "verifying",
      requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300000).toISOString(),
    },
    { commitMatched: true, runningCommit: "aaaaaaaa", newPid: 202 },
    { autoVerifyTurn: false },
  );
  const settledDeploy = await ledger.getTask(deployTask.identity.taskId);
  assert.equal(settledDeploy?.status, "completed");
  assert.ok(settledDeploy?.settledAt, "自动结案任务必须写入 settledAt");
  assert.ok(Object.values(settledDeploy?.waves ?? {}).every((w) => w.synthesisState === "settled"), "自动结案后所有波次必须为 settled");
  assert.equal((await ledger.getTask(otherTask.identity.taskId))?.status, "interrupted_by_restart");
  assert.equal((await ledger.getTask(sharedTask.identity.taskId))?.status, "interrupted_by_restart");

  // 针对 sharedTask（含 dev 未完成分支）即使 sourceSeq 命中也不得自动结案
  const settledShared = await ledger.settlePlannedRestartTask({ sourceSeq: sharedRoot.seq, opsBotId: ops.id });
  assert.deepEqual(settledShared, []);
  assert.equal((await ledger.getTask(sharedTask.identity.taskId))?.status, "interrupted_by_restart");

  // 4) 含 failed 历史分支的任务、5) 含 attention 挂起波次的任务、6) 无 activeIntents 但 waiting 待汇总波次的任务：一律拦截不误结案
  const failedRoot = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "含失败分支任务" });
  const failedTask = await ledger.createTask({ groupId: group.id, origin: "human", taskId: `${group.id}:${failedRoot.seq}`, rootSeq: failedRoot.seq }, [ops.id, dev.id], failedRoot.id);
  const devFailedIntent = failedTask.intents.find((i) => i.targetBotId === dev.id)!;
  await ledger.recordOutcome(failedTask.identity.taskId, undefined, { botId: dev.id, intentId: devFailedIntent.intentId, status: "failed" });
  assert.deepEqual(await ledger.settlePlannedRestartTask({ sourceSeq: failedRoot.seq, opsBotId: ops.id }), []);
  assert.notEqual((await ledger.getTask(failedTask.identity.taskId))?.status, "completed");

  const attentionRoot = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "含 attention 波次任务" });
  const attentionTask = await ledger.createTask({ groupId: group.id, origin: "human", taskId: `${group.id}:${attentionRoot.seq}`, rootSeq: attentionRoot.seq }, [ops.id], attentionRoot.id);
  await ledger.write((f) => {
    const rec = f.tasks[attentionTask.identity.taskId]!;
    for (const w of Object.values(rec.waves)) w.synthesisState = "attention";
    rec.revision += 1;
  });
  assert.deepEqual(await ledger.settlePlannedRestartTask({ sourceSeq: attentionRoot.seq, opsBotId: ops.id }), []);
  assert.notEqual((await ledger.getTask(attentionTask.identity.taskId))?.status, "completed");

  const waitingRoot = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "分支已齐待汇总任务" });
  const waitingTask = await ledger.createTask({ groupId: group.id, origin: "human", taskId: `${group.id}:${waitingRoot.seq}`, rootSeq: waitingRoot.seq }, [ops.id, dev.id], waitingRoot.id, ops.id);
  for (const intent of waitingTask.intents) {
    await ledger.recordOutcome(waitingTask.identity.taskId, undefined, { botId: intent.targetBotId, intentId: intent.intentId, status: "completed" });
  }
  assert.deepEqual(await ledger.settlePlannedRestartTask({ sourceSeq: waitingRoot.seq, opsBotId: ops.id }), []);
  assert.notEqual((await ledger.getTask(waitingTask.identity.taskId))?.status, "completed");

  // 仅剩并发/多分支未完成任务在 unsettled 列表，不再包含 deployTask
  const unsettled = await service.getUnsettledTasksSummary(group.id, "dp_ok");
  assert.equal(unsettled.tasks.some((item) => item.taskId === deployTask.identity.taskId), false);
  assert.equal(unsettled.tasks.some((item) => item.taskId === otherTask.identity.taskId), true);
  assert.equal(unsettled.tasks.some((item) => item.taskId === sharedTask.identity.taskId), true);
});

test("计划内自重启 SIGTERM 竞态：停机不弹红字不落 failed，极端已落 failed 仅按重启中断元数据安全收敛", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-sigterm-race-"));
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  });
  const store = new BotGroupStore(tmpDir);
  const taskBotStore = new TaskBotStore(tmpDir);
  await store.ensureRoot();
  const { bot: ops } = await taskBotStore.createBot({ name: "Ops", provider: "codex" });
  const { bot: dev } = await taskBotStore.createBot({ name: "Dev", provider: "codex" });
  const group = await store.createGroup({
    name: "SIGTERM竞态回归群",
    workspacePath: tmpDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [
      { botId: ops.id, role: "ops", handle: "ops" },
      { botId: dev.id, role: "lead", handle: "dev" },
    ],
  });

  const sessionsMap = new Map<string, RemoteSession>();
  let sessionSeq = 0;
  let onTerminalHook: ((session: RemoteSession) => Promise<RemoteSession>) | undefined;
  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: {
      startSession: async (input) => {
        sessionSeq += 1;
        const s: RemoteSession = {
          id: `sess-${sessionSeq}`,
          status: "running",
          provider: input.provider ?? "codex",
          workspacePath: input.workspacePath,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as RemoteSession;
        sessionsMap.set(s.id, s);
        return s;
      },
      sendTurn: async (id) => sessionsMap.get(id)!,
      getSessionById: (id) => sessionsMap.get(id),
      waitForSessionTerminal: async (id) => {
        const s = sessionsMap.get(id)!;
        if (onTerminalHook) return onTerminalHook(s);
        return { ...s, status: "completed" } as RemoteSession;
      },
      listRecentSessionEvents: () => [],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: () => () => {},
    },
  });
  t.after(() => service.dispose());
  const ledger = service.ledger(group.id);

  // 场景 1：旧进程收到 SIGTERM，先于 dispose 返回 gateway_restart，但有效 deploy-pending.json 已登记
  let deploySeq1 = 0;
  onTerminalHook = async (s) => {
    const latestUser = (await store.queryMessages(group.id, { limit: 5 })).messages.find((m) => m.senderType === "user");
    assert.ok(latestUser);
    deploySeq1 = latestUser.seq;
    await writeDeployPending(tmpDir, {
      version: 1,
      handoffId: "dp_race_1",
      targetCommit: "11223344",
      groupId: group.id,
      sourceSeq: deploySeq1,
      opsBotId: ops.id,
      phase: "restarting",
      requestedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    return { ...s, status: "failed", interruptionReason: "gateway_restart" } as RemoteSession;
  };
  const sendRes1 = await service.sendGroupMessage(group.id, { content: "@ops 提交重启，打包 apk" });
  deploySeq1 = sendRes1.userMessage.seq;
  await service.waitForIdle();

  const task1 = await ledger.getTask(`${group.id}:${deploySeq1}`);
  assert.ok(task1);
  assert.notEqual(task1.status, "failed", "计划内重启 SIGTERM 不得先把原发布任务误写成 failed");
  const msgs1 = (await store.queryMessages(group.id, { limit: 50 })).messages;
  assert.equal(
    msgs1.some((m) => m.content.includes("网关重启中断了本轮执行") || m.content.includes("本轮交接已中断")),
    false,
    "计划内重启 SIGTERM 不得向公屏输出误报中断/失败红字",
  );

  await service.handleDeployPendingCompleted(
    {
      version: 1, handoffId: "dp_race_1", targetCommit: "11223344", groupId: group.id,
      sourceSeq: deploySeq1, opsBotId: ops.id, phase: "verifying",
      requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
    },
    { commitMatched: true, runningCommit: "11223344", newPid: 301 },
    { autoVerifyTurn: false },
  );
  const settled1 = await ledger.getTask(`${group.id}:${deploySeq1}`);
  assert.equal(settled1?.status, "completed");
  assert.ok(settled1?.settledAt);
  assert.ok(Object.values(settled1?.waves ?? {}).every((w) => w.synthesisState === "settled"));

  // 场景 2：即使 deploy-pending.json 仍在磁盘上，非 sourceSeq 匹配的并发无关任务遇到 gateway_restart 仍必须报错并落 failed
  onTerminalHook = async (s) => ({ ...s, status: "failed", interruptionReason: "gateway_restart" } as RemoteSession);
  const sendResOther = await service.sendGroupMessage(group.id, { content: "@dev 处理无关需求" });
  await service.waitForIdle();
  const taskOther = await ledger.getTask(`${group.id}:${sendResOther.userMessage.seq}`);
  assert.equal(taskOther?.status, "failed");
  const msgsAfterOther = (await store.queryMessages(group.id, { limit: 50 })).messages;
  assert.equal(
    msgsAfterOther.some((m) => m.content.includes("网关重启中断了本轮执行") && m.meta?.botId === dev.id),
    true,
    "非计划内重启命中的无关任务仍应保留重启中断红字提示",
  );

  // 场景 3：极端竞态兜底 — 模拟旧进程（或旧版本）已先将原发布任务写成 failed 且落盘了 gateway_restart 红字消息
  const legacyRoot = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "旧版发布重启" });
  const legacyTask = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${legacyRoot.seq}`, rootSeq: legacyRoot.seq },
    [ops.id],
    legacyRoot.id,
  );
  const legacyFailMsg = await store.appendMessage(group.id, {
    senderType: "system",
    senderName: "群聊调度",
    kind: "stage_event",
    content: `Ops 回复失败：${GATEWAY_RESTART_FAILURE_REASON}`,
    meta: { botId: ops.id, taskId: legacyTask.identity.taskId, handoffTerminal: "failed", failureReason: GATEWAY_RESTART_FAILURE_REASON },
  });
  await ledger.recordOutcome(legacyTask.identity.taskId, undefined, {
    botId: ops.id,
    intentId: legacyTask.intents[0]!.intentId,
    status: "failed",
    resultSeq: legacyFailMsg.seq,
  });
  assert.equal((await ledger.getTask(legacyTask.identity.taskId))?.status, "failed");

  // 3a) commitMatched=false 绝不收敛
  await service.handleDeployPendingCompleted(
    {
      version: 1, handoffId: "dp_legacy_mismatch", targetCommit: "55667788", groupId: group.id,
      sourceSeq: legacyRoot.seq, opsBotId: ops.id, phase: "verifying",
      requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
    },
    { commitMatched: false, runningCommit: "99999999", newPid: 302 },
    { autoVerifyTurn: false },
  );
  assert.equal((await ledger.getTask(legacyTask.identity.taskId))?.status, "failed");

  // 3b) commitMatched=true 精准收敛为 completed，清理假失败 finalResultSeq 并修正分支状态
  await service.handleDeployPendingCompleted(
    {
      version: 1, handoffId: "dp_legacy_ok", targetCommit: "55667788", groupId: group.id,
      sourceSeq: legacyRoot.seq, opsBotId: ops.id, phase: "verifying",
      requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
    },
    { commitMatched: true, runningCommit: "55667788", newPid: 303 },
    { autoVerifyTurn: false },
  );
  const settledLegacy = await ledger.getTask(legacyTask.identity.taskId);
  assert.equal(settledLegacy?.status, "completed");
  assert.ok(settledLegacy?.settledAt);
  assert.equal(settledLegacy?.finalResultSeq, undefined);
  assert.equal(Object.values(settledLegacy?.waves ?? {})[0]?.branchResults[ops.id]?.status, "completed");
  assert.equal(Object.values(settledLegacy?.waves ?? {})[0]?.synthesisState, "settled");

  // 场景 4：严禁吞掉真实业务失败（即使属于 opsBotId，只要 failureReason 不是 gateway_restart）
  const realFailRoot = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "真实业务失败" });
  const realFailTask = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${realFailRoot.seq}`, rootSeq: realFailRoot.seq },
    [ops.id],
    realFailRoot.id,
  );
  const realFailMsg = await store.appendMessage(group.id, {
    senderType: "system",
    senderName: "群聊调度",
    kind: "stage_event",
    content: "Ops 回复失败：CLI 连接已中断",
    meta: { botId: ops.id, taskId: realFailTask.identity.taskId, handoffTerminal: "failed", failureReason: "CLI 连接已中断" },
  });
  await ledger.recordOutcome(realFailTask.identity.taskId, undefined, {
    botId: ops.id,
    intentId: realFailTask.intents[0]!.intentId,
    status: "failed",
    resultSeq: realFailMsg.seq,
  });
  await service.handleDeployPendingCompleted(
    {
      version: 1, handoffId: "dp_real_fail", targetCommit: "55667788", groupId: group.id,
      sourceSeq: realFailRoot.seq, opsBotId: ops.id, phase: "verifying",
      requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
    },
    { commitMatched: true, runningCommit: "55667788", newPid: 304 },
    { autoVerifyTurn: false },
  );
  assert.equal((await ledger.getTask(realFailTask.identity.taskId))?.status, "failed");

  // 场景 5：双人任务中 ops 为重启中断、dev 为真实失败 -> 坚决不收敛
  const mixedRoot = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "双人混合失败" });
  const mixedTask = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${mixedRoot.seq}`, rootSeq: mixedRoot.seq },
    [ops.id, dev.id],
    mixedRoot.id,
  );
  const opsRestartMsg = await store.appendMessage(group.id, {
    senderType: "system",
    senderName: "群聊调度",
    kind: "stage_event",
    content: `Ops 回复失败：${GATEWAY_RESTART_FAILURE_REASON}`,
    meta: { botId: ops.id, taskId: mixedTask.identity.taskId, handoffTerminal: "failed", failureReason: GATEWAY_RESTART_FAILURE_REASON },
  });
  const devFailMsg = await store.appendMessage(group.id, {
    senderType: "system",
    senderName: "群聊调度",
    kind: "stage_event",
    content: "Dev 回复失败：测试未通过",
    meta: { botId: dev.id, taskId: mixedTask.identity.taskId, handoffTerminal: "failed", failureReason: "测试未通过" },
  });
  await ledger.recordOutcome(mixedTask.identity.taskId, undefined, {
    botId: ops.id,
    intentId: mixedTask.intents.find((i) => i.targetBotId === ops.id)!.intentId,
    status: "failed",
    resultSeq: opsRestartMsg.seq,
  });
  await ledger.recordOutcome(mixedTask.identity.taskId, undefined, {
    botId: dev.id,
    intentId: mixedTask.intents.find((i) => i.targetBotId === dev.id)!.intentId,
    status: "failed",
    resultSeq: devFailMsg.seq,
  });
  await service.handleDeployPendingCompleted(
    {
      version: 1, handoffId: "dp_mixed", targetCommit: "55667788", groupId: group.id,
      sourceSeq: mixedRoot.seq, opsBotId: ops.id, phase: "verifying",
      requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
    },
    { commitMatched: true, runningCommit: "55667788", newPid: 305 },
    { autoVerifyTurn: false },
  );
  const mixedAfter = await ledger.getTask(mixedTask.identity.taskId);
  assert.notEqual(mixedAfter?.status, "completed", "双人混合失败任务绝不得自动收敛为 completed");
  assert.equal(mixedAfter?.intents.every((i) => i.status === "failed"), true, "混合失败的两条意图均必须保持 failed");

  // 场景 6：含未决 pendingAskSeqs 的任务 -> 坚决不收敛
  const askRoot = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "待拍板任务" });
  const askTask = await ledger.createTask(
    { groupId: group.id, origin: "human", taskId: `${group.id}:${askRoot.seq}`, rootSeq: askRoot.seq },
    [ops.id],
    askRoot.id,
  );
  const askRestartMsg = await store.appendMessage(group.id, {
    senderType: "system",
    senderName: "群聊调度",
    kind: "stage_event",
    content: `Ops 回复失败：${GATEWAY_RESTART_FAILURE_REASON}`,
    meta: { botId: ops.id, taskId: askTask.identity.taskId, handoffTerminal: "failed", failureReason: GATEWAY_RESTART_FAILURE_REASON },
  });
  await ledger.recordOutcome(askTask.identity.taskId, undefined, {
    botId: ops.id,
    intentId: askTask.intents[0]!.intentId,
    status: "failed",
    resultSeq: askRestartMsg.seq,
  }, true);
  assert.equal(await service.handleDeployPendingCompleted(
    {
      version: 1, handoffId: "dp_ask", targetCommit: "55667788", groupId: group.id,
      sourceSeq: askRoot.seq, opsBotId: ops.id, phase: "verifying",
      requestedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 300_000).toISOString(),
    },
    { commitMatched: true, runningCommit: "55667788", newPid: 306 },
    { autoVerifyTurn: false },
  ), undefined);
  assert.notEqual((await ledger.getTask(askTask.identity.taskId))?.status, "completed");

  // 场景 7：A1 P2 — deploy-pending.json 缺省 opsBotId 时严禁放宽拦截（必须报错并落 failed）
  onTerminalHook = async (s) => {
    const latestUser = (await store.queryMessages(group.id, { limit: 5 })).messages.find((m) => m.senderType === "user");
    assert.ok(latestUser);
    await writeDeployPending(tmpDir, {
      version: 1,
      handoffId: "dp_no_ops_bot",
      targetCommit: "aabbccdd",
      groupId: group.id,
      sourceSeq: latestUser.seq,
      phase: "restarting",
      requestedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    return { ...s, status: "failed", interruptionReason: "gateway_restart" } as RemoteSession;
  };
  const noOpsRes = await service.sendGroupMessage(group.id, { content: "@dev 缺省 opsBotId 测试" });
  await service.waitForIdle();
  assert.equal((await ledger.getTask(`${group.id}:${noOpsRes.userMessage.seq}`))?.status, "failed");

  await fs.rm(path.join(tmpDir, "deploy-pending.json"), { force: true });
});

test("A2 路由：POST /botgroups/:id/tasks/settle-interrupted 鉴权、参数校验、409 冲突、200 结案不删消息", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-a2-route-"));
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  });
  const store = new BotGroupStore(tmpDir);
  const taskBotStore = new TaskBotStore(tmpDir);
  await store.ensureRoot();
  const { bot: ops } = await taskBotStore.createBot({ name: "Ops", provider: "codex" });
  const group = await store.createGroup({
    name: "A2路由测试群",
    workspacePath: tmpDir,
    orchestration: { taskIsolationMode: "enforced" },
    members: [{ botId: ops.id, role: "lead", handle: "ops" }],
  });
  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: {
      startSession: async () => ({ id: "s", status: "completed", provider: "codex" }) as RemoteSession,
      sendTurn: async () => ({ id: "s", status: "completed", provider: "codex" }) as RemoteSession,
      getSessionById: () => undefined,
      waitForSessionTerminal: async () => ({ id: "s", status: "completed" }) as RemoteSession,
      listRecentSessionEvents: () => [],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: () => () => {},
    },
  });
  t.after(() => service.dispose());
  const ledger = service.ledger(group.id);
  await ledger.recoverGroup();
  const msg = await store.appendMessage(group.id, { senderType: "user", senderName: "管理员", kind: "chat", content: "历史任务" });
  const task = await ledger.createTask({ groupId: group.id, origin: "human", taskId: `${group.id}:${msg.seq}`, rootSeq: msg.seq }, [ops.id], msg.id);
  await ledger.write((f) => {
    const rec = f.tasks[task.identity.taskId]!;
    rec.status = "interrupted_by_restart";
    rec.intents[0]!.status = "interrupted_by_restart";
  });
  const initialRev = (await ledger.getTask(task.identity.taskId))!.revision;

  const callRoute = (authorized: boolean, body: unknown, prefix = "/api") =>
    handleBotGroupRoute({
      method: "POST",
      pathname: `${prefix}/botgroups/${group.id}/tasks/settle-interrupted`,
      authorized,
      searchParams: new URLSearchParams(),
      readBody: async () => body,
    }, service);

  // 未鉴权 401
  assert.equal((await callRoute(false, { taskIds: [task.identity.taskId] }))?.status, 401);
  // 参数非法 400（selected 缺 taskIds / reason 超长）
  assert.equal((await callRoute(true, { mode: "selected", taskIds: [] }))?.status, 400);
  assert.equal((await callRoute(true, { mode: "selected", taskIds: [task.identity.taskId], reason: "x".repeat(121) }))?.status, 400);
  // 乐观锁冲突 409
  const conflictRes = await callRoute(true, {
    mode: "selected",
    taskIds: [task.identity.taskId],
    expectedRevisions: { [task.identity.taskId]: initialRev + 10 },
  });
  assert.equal(conflictRes?.status, 409);
  assert.equal((conflictRes?.body as { error?: string }).error, "botgroup_task_settle_conflict");

  // 正常结案 200，active-tasks 刷新不回弹，历史消息保留不删改
  const okRes = await callRoute(true, {
    mode: "selected",
    taskIds: [task.identity.taskId],
    expectedRevisions: { [task.identity.taskId]: initialRev },
  }, "");
  assert.equal(okRes?.status, 200);
  assert.equal((okRes?.body as { settled?: Array<{ taskId: string }> }).settled?.[0]?.taskId, task.identity.taskId);
  const activeAfter = await service.getUnsettledTasksSummary(group.id);
  assert.equal(activeAfter.tasks.length, 0);
  const msgsAfter = (await store.queryMessages(group.id, { limit: 10 })).messages;
  assert.equal(msgsAfter.some((m) => m.seq === msg.seq), true, "历史聊天消息绝不得被删除");

  // 重复点击同一任务 -> 409 status_changed
  const dupRes = await callRoute(true, { mode: "selected", taskIds: [task.identity.taskId] });
  assert.equal(dupRes?.status, 409);
  assert.equal((dupRes?.body as { conflicts?: Array<{ code: string }> }).conflicts?.[0]?.code, "status_changed");
});
