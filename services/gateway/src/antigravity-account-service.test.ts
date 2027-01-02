import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { AntigravityAccountService, extractAntigravityLoginUrl } from "./antigravity-account-service.js";
import { AntigravityRuntimeClient } from "./antigravity-runtime-client.js";
import { AntigravityRuntimeInstaller } from "./antigravity-runtime-installer.js";
import type { PlatformSpawn } from "./platform-command.js";

function createFakeChild() {
  const child = new EventEmitter() as ChildProcess & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    killedSignals: string[];
    written: string;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killedSignals = [];
  child.written = "";
  child.stdin.on("data", (chunk: Buffer | string) => {
    child.written += chunk.toString("utf8");
  });
  Object.defineProperty(child, "exitCode", { value: null, writable: true });
  Object.defineProperty(child, "signalCode", { value: null, writable: true });
  child.kill = ((signal?: NodeJS.Signals | number) => {
    child.killedSignals.push(String(signal ?? "SIGTERM"));
    Object.defineProperty(child, "signalCode", { value: "SIGKILL", writable: true });
    child.emit("exit", null, "SIGKILL");
    return true;
  }) as ChildProcess["kill"];
  return child;
}

test("extractAntigravityLoginUrl 仅接受 https://accounts.google.com 链接", () => {
  assert.equal(
    extractAntigravityLoginUrl("Open:\n  https://accounts.google.com/o/oauth2/auth?client_id=abc&state=123\nPaste:"),
    "https://accounts.google.com/o/oauth2/auth?client_id=abc&state=123",
  );
  assert.equal(extractAntigravityLoginUrl("Open https://evil.example.com/auth"), undefined);
  assert.equal(extractAntigravityLoginUrl("Open http://accounts.google.com/auth"), undefined);
});

test("AntigravityAccountService 支持拉起登录、提交授权码、重置缓存以及登出", async () => {
  let activeTurn = false;
  let loggedIn = false;
  let probeCount = 0;
  let resetCount = 0;
  let quotaClearCount = 0;
  const authEvents: string[] = [];
  const children: ReturnType<typeof createFakeChild>[] = [];

  const spawn: PlatformSpawn = () => {
    const child = createFakeChild();
    children.push(child);
    queueMicrotask(() => {
      child.stdout.write(
        "Open this link in a browser to log in with Google:\n\n"
        + "  https://accounts.google.com/o/oauth2/auth?client_id=test&state=xyz\n\n"
        + "Then paste the authorization code:\n",
      );
    });
    child.stdin.on("end", () => {
      const code = child.written.trim();
      if (code === "valid-auth-code") {
        loggedIn = true;
        Object.defineProperty(child, "exitCode", { value: 0, writable: true });
        child.emit("exit", 0, null);
      } else {
        child.stderr.write("oauth token exchange failed: invalid_grant\n");
        Object.defineProperty(child, "exitCode", { value: 1, writable: true });
        child.emit("exit", 1, null);
      }
    });
    return child;
  };

  let nowMs = 1_000_000;
  const service = new AntigravityAccountService({
    installer: {
      getStatus: async () => ({ installed: true, executable: "/usr/local/bin/agy", version: "1.5.20" }),
      clearQuotaCache: () => { quotaClearCount += 1; },
    },
    runtimeClient: {
      hasActiveTurn: () => activeTurn,
      probeAuthStatus: async () => {
        probeCount += 1;
        return { loggedIn, version: "1.5.20" };
      },
      logout: async () => {
        loggedIn = false;
      },
      resetAuthState: () => { resetCount += 1; },
    },
    spawn,
    now: () => nowMs,
    onAuthChanged: (event) => { authEvents.push(event); },
  });

  // 状态探测走缓存，forceRefresh 可绕过。
  const initial = await service.getStatus();
  assert.deepEqual(initial, {
    installed: true,
    loggedIn: false,
    version: "1.5.20",
    activeAccountId: "default",
    autoFailoverEnabled: false,
    accounts: [{ id: "default", isDefault: true, isActive: true, hasCredentials: false, loggedIn: false }],
  });
  await service.getStatus();
  assert.equal(probeCount, 1);
  await service.getStatus(true);
  assert.equal(probeCount, 2);

  // 任务进行中禁止发起登录或登出。
  activeTurn = true;
  await assert.rejects(() => service.startLogin(), /antigravity_runtime_busy/);
  await assert.rejects(() => service.logout(), /antigravity_runtime_busy/);
  activeTurn = false;

  // 发起登录并在状态接口中暴露 pendingLogin。
  const login = await service.startLogin();
  assert.equal(login.verificationUrl, "https://accounts.google.com/o/oauth2/auth?client_id=test&state=xyz");
  const withPending = await service.getStatus();
  assert.equal(withPending.pendingLogin?.loginId, login.loginId);

  // 错误授权码返回明确错误并清理登录会话。
  await assert.rejects(() => service.submitLoginCode(login.loginId, "bad-code"), /antigravity_login_code_invalid/);
  assert.equal((await service.getStatus()).pendingLogin, undefined);

  // 重新发起登录并提交有效授权码，触发状态与额度缓存重置。
  const second = await service.startLogin();
  const submitted = await service.submitLoginCode(second.loginId, "valid-auth-code");
  assert.deepEqual(submitted, { ok: true, loggedIn: true });
  assert.equal(resetCount, 1);
  assert.equal(quotaClearCount, 1);
  assert.deepEqual(authEvents, ["login"]);

  const afterLogin = await service.getStatus();
  assert.equal(afterLogin.loggedIn, true);
  assert.equal(afterLogin.pendingLogin, undefined);

  // 登出后清理缓存并触发 logout 回调。
  await service.logout();
  assert.equal(quotaClearCount, 2);
  assert.deepEqual(authEvents, ["login", "logout"]);
  assert.equal((await service.getStatus()).loggedIn, false);

  // 取消登录和优雅关停都会安全清理子进程。
  const third = await service.startLogin();
  await service.cancelLogin(third.loginId);
  assert.equal((await service.getStatus()).pendingLogin, undefined);
  assert.ok(children[2].killedSignals.length > 0);

  nowMs += 60_000;
  service.shutdown();
});

test("AntigravityAccountService 拒绝多行注入输入与未安装状态", async () => {
  let installed = false;
  const service = new AntigravityAccountService({
    installer: {
      getStatus: async () => ({ installed }),
      clearQuotaCache: () => {},
    },
    runtimeClient: {
      hasActiveTurn: () => false,
      probeAuthStatus: async () => ({ loggedIn: false }),
      logout: async () => {},
      resetAuthState: () => {},
    },
  });

  const status = await service.getStatus();
  assert.deepEqual(status, {
    installed: false,
    loggedIn: false,
    activeAccountId: "default",
    autoFailoverEnabled: false,
    accounts: [{ id: "default", isDefault: true, isActive: true, hasCredentials: false, loggedIn: false }],
  });
  await assert.rejects(() => service.startLogin(), /antigravity_not_installed/);

  installed = true;
  await assert.rejects(() => service.submitLoginCode("missing-id", "code\nextra"), /antigravity_login_session_expired/);
  service.shutdown();
});

test("AntigravityRuntimeClient.probeAuthStatus/logout 与 AntigravityRuntimeInstaller.clearQuotaCache 协同工作", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rcodex-agy-auth-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, "state.json");
  writeFileSync(stateFile, JSON.stringify({ loggedIn: true, logouts: 0 }), "utf8");
  const scriptPath = path.join(dir, "fake-agy.mjs");
  writeFileSync(
    scriptPath,
    `
import { readFileSync, writeFileSync } from "node:fs";
import readline from "node:readline";
const stateFile = ${JSON.stringify(stateFile)};
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Fake Agy", version: "1.5.20" },
        agentCapabilities: { sessionCapabilities: { close: {} }, auth: { logout: {} } },
      },
    }) + "\\n");
  } else if (req.method === "session/new") {
    if (!state.loggedIn) {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32000, message: "Authentication required" },
      }) + "\\n");
    } else {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          sessionId: "sess-1",
          configOptions: [],
          _meta: { antigravity: { tier: { name: "Google AI Pro", id: "g1-pro-tier" } } },
        },
      }) + "\\n");
    }
  } else if (req.method === "session/close") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} }) + "\\n");
  } else if (req.method === "logout") {
    state.loggedIn = false;
    state.logouts += 1;
    writeFileSync(stateFile, JSON.stringify(state), "utf8");
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} }) + "\\n");
  }
});
`,
    "utf8",
  );

  const runtime = new AntigravityRuntimeClient({
    cwd: dir,
    command: "agy",
    spawn: (_cmd, _args, options) => nodeSpawn(process.execPath, [scriptPath], options),
  });
  t.after(() => runtime.shutdown());

  const first = await runtime.probeAuthStatus();
  assert.deepEqual(first, { loggedIn: true, version: "1.5.20", tierName: "Google AI Pro" });
  assert.deepEqual(runtime.getCachedAccountTier(), { name: "Google AI Pro", id: "g1-pro-tier" });

  // 账号备注支持持久化并在登出后清空，同时在额度汇总中零阻塞读取。
  const metadataFilePath = path.join(dir, "account-meta.json");
  const installer = new AntigravityRuntimeInstaller({
    env: { RCODEX_ANTIGRAVITY_COMMAND: process.execPath },
    probeQuota: async () => {
      quotaCalls += 1;
      return { groups: [], fetchedAt: "2026-11-30T08:00:00.000Z" };
    },
  });
  let quotaCalls = 0;
  const accountService = new AntigravityAccountService({
    installer,
    runtimeClient: runtime,
    metadataFilePath,
  });
  assert.equal(accountService.setAccountLabel("  个人 Pro 号  "), "个人 Pro 号");
  assert.throws(() => accountService.setAccountLabel("line1\nline2"), /antigravity_account_label_invalid/);
  assert.deepEqual(accountService.getCachedAccountInfo(), {
    tierName: "Google AI Pro",
    accountLabel: "个人 Pro 号",
  });

  // 重建服务可从磁盘恢复备注。
  const reloadedService = new AntigravityAccountService({
    installer,
    runtimeClient: runtime,
    metadataFilePath,
  });
  assert.equal(reloadedService.getCachedAccountInfo().accountLabel, "个人 Pro 号");

  await reloadedService.logout();
  assert.deepEqual(reloadedService.getCachedAccountInfo(), {});
  assert.equal(runtime.getCachedAccountTier(), undefined);

  const second = await runtime.probeAuthStatus();
  assert.deepEqual(second, { loggedIn: false, version: "1.5.20" });

  await installer.getQuota(false);
  await installer.getQuota(false);
  assert.equal(quotaCalls, 1);
  installer.clearQuotaCache();
  await installer.getQuota(false);
  assert.equal(quotaCalls, 2);
});

test("AntigravityAccountService 在 CLI 容量全满（busy）时降级返回已缓存账号信息", async () => {
  const { AcpError } = await import("./acp/acp-profile.js");
  let busy = false;
  const service = new AntigravityAccountService({
    installer: {
      getStatus: async () => ({ installed: true, executable: "/usr/local/bin/agy", version: "1.5.20" }),
      clearQuotaCache: () => {},
    },
    runtimeClient: {
      hasActiveTurn: () => busy,
      probeAuthStatus: async () => {
        if (busy) throw new AcpError("busy", "Antigravity 当前会话或 CLI 容量已满，请稍后再试。", "antigravity");
        return { loggedIn: true, version: "1.5.20", tierName: "Google AI Pro" };
      },
      getCachedAccountTier: () => ({ name: "Google AI Pro" }),
      logout: async () => {},
      resetAuthState: () => {},
    },
  });
  service.setAccountLabel("主力号");

  const live = await service.getStatus(true);
  assert.deepEqual(live, {
    installed: true,
    loggedIn: true,
    version: "1.5.20",
    tierName: "Google AI Pro",
    accountLabel: "主力号",
    activeAccountId: "default",
    autoFailoverEnabled: false,
    accounts: [
      {
        id: "default",
        label: "主力号",
        tierName: "Google AI Pro",
        isDefault: true,
        isActive: true,
        hasCredentials: true,
        loggedIn: true,
      },
    ],
  });

  // 容量满时即使强制刷新也不丢失用户已登录信息。
  busy = true;
  const fallback = await service.getStatus(true);
  assert.deepEqual(fallback, {
    installed: true,
    loggedIn: true,
    version: "1.5.20",
    tierName: "Google AI Pro",
    accountLabel: "主力号",
    activeAccountId: "default",
    autoFailoverEnabled: false,
    accounts: [
      {
        id: "default",
        label: "主力号",
        tierName: "Google AI Pro",
        isDefault: true,
        isActive: true,
        hasCredentials: true,
        loggedIn: true,
      },
    ],
  });
});

test("AntigravityAccountService 兼容迁移 v1 元数据并支持多槽位隔离、切号、移除与 64 槽位上限", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rcodex-agy-multi-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const metadataFilePath = path.join(dir, "antigravity-account-meta.json");
  const profilesDir = path.join(dir, "antigravity-profiles");
  writeFileSync(
    metadataFilePath,
    JSON.stringify({ accountLabel: "宿主机主力", updatedAt: "2026-12-01T00:00:00.000Z" }),
    "utf8",
  );

  const spawnEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
  const clearedIds: Array<string | undefined> = [];
  const authEvents: string[] = [];
  let activeTurn = false;
  let resetCount = 0;

  const spawn: PlatformSpawn = (_cmd, _args, options) => {
    spawnEnvs.push(options?.env);
    const child = createFakeChild();
    queueMicrotask(() => {
      child.stdout.write("Open: https://accounts.google.com/o/oauth2/auth?state=slot\n");
    });
    child.stdin.on("end", () => {
      Object.defineProperty(child, "exitCode", { value: 0, writable: true });
      child.emit("exit", 0, null);
    });
    return child;
  };

  const service = new AntigravityAccountService({
    metadataFilePath,
    profilesDir,
    env: {
      PATH: process.env.PATH ?? "/usr/bin",
      HOME: "/host/home",
      XDG_RUNTIME_DIR: "/run/user/1000",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      GNOME_KEYRING_CONTROL: "/run/user/1000/keyring",
      DISPLAY: ":0",
      GATEWAY_SECRET: "should-not-leak",
    },
    installer: {
      getStatus: async () => ({ installed: true, executable: "/usr/local/bin/agy", version: "1.5.22" }),
      clearQuotaCache: (accountId?: string) => { clearedIds.push(accountId); },
    },
    runtimeClient: {
      hasActiveTurn: () => activeTurn,
      probeAuthStatus: async () => ({ loggedIn: true, version: "1.5.22", tierName: "Google AI Pro" }),
      logout: async () => {},
      resetAuthState: () => { resetCount += 1; },
    },
    spawn,
    onAuthChanged: (event) => { authEvents.push(event); },
  });
  t.after(() => service.shutdown());

  // v1 元数据自动迁移到 default 槽位，且 default 使用确定性宿主机 Clean Env。
  const migrated = await service.getStatus();
  assert.equal(migrated.activeAccountId, "default");
  assert.equal(migrated.accountLabel, "宿主机主力");
  assert.equal(migrated.accounts.length, 1);
  assert.equal(migrated.accounts[0]?.isDefault, true);
  assert.deepEqual(service.getActiveAccountContext().envOverrides, {
    HOME: "/host/home",
    USERPROFILE: "/host/home",
    XDG_CONFIG_HOME: "/host/home/.config",
    XDG_DATA_HOME: "/host/home/.local/share",
    XDG_CACHE_HOME: "/host/home/.cache",
    XDG_STATE_HOME: "/host/home/.local/state",
    XDG_RUNTIME_DIR: "/run/user/1000",
  });

  const persistedV2 = JSON.parse(readFileSync(metadataFilePath, "utf8")) as { version: number; accounts: unknown[] };
  assert.equal(persistedV2.version, 2);
  assert.equal(persistedV2.accounts.length, 1);

  // mode=new 取消登录时自动清理临时隔离目录且不入库。
  const aborted = await service.startLogin({ mode: "new", accountLabel: "未完成" });
  assert.equal(aborted.mode, "new");
  assert.ok(aborted.accountId);
  const abortedDir = path.join(profilesDir, aborted.accountId!);
  assert.equal(existsSync(abortedDir), true);
  if (process.platform !== "win32") {
    assert.equal(statSync(abortedDir).mode & 0o777, 0o700);
    assert.equal(statSync(path.join(abortedDir, "run")).mode & 0o777, 0o700);
  }
  // 校验登录进程已隔离 HOME/XDG/XDG_RUNTIME_DIR 且过滤 D-Bus、Keyring、DISPLAY 与 Gateway 密钥。
  assert.equal(spawnEnvs[0]?.HOME, abortedDir);
  assert.equal(spawnEnvs[0]?.XDG_CONFIG_HOME, path.join(abortedDir, ".config"));
  assert.equal(spawnEnvs[0]?.XDG_RUNTIME_DIR, path.join(abortedDir, "run"));
  assert.equal(spawnEnvs[0]?.DBUS_SESSION_BUS_ADDRESS, undefined);
  assert.equal(spawnEnvs[0]?.GNOME_KEYRING_CONTROL, undefined);
  assert.equal(spawnEnvs[0]?.DISPLAY, undefined);
  assert.equal(spawnEnvs[0]?.GATEWAY_SECRET, undefined);

  await service.cancelLogin(aborted.loginId);
  assert.equal(existsSync(abortedDir), false);
  assert.equal((await service.getStatus()).accounts.length, 1);

  // mode=new 提交成功后入库并自动切换为激活槽位。
  const added = await service.startLogin({ mode: "new", accountLabel: "工作号" });
  await service.submitLoginCode(added.loginId, "ok-code");
  const afterAdd = await service.getStatus();
  assert.equal(afterAdd.activeAccountId, added.accountId);
  assert.equal(afterAdd.accountLabel, "工作号");
  assert.equal(afterAdd.accounts.length, 2);
  assert.equal(service.getActiveAccountContext().accountId, added.accountId);
  assert.equal(service.getActiveAccountContext().envOverrides?.HOME, path.join(profilesDir, added.accountId!));
  assert.equal(
    service.getActiveAccountContext().envOverrides?.XDG_RUNTIME_DIR,
    path.join(profilesDir, added.accountId!, "run"),
  );

  // 分槽位改备注。
  assert.equal(service.setAccountLabel("备用工作号", added.accountId), "备用工作号");
  assert.equal(service.setAccountLabel("主力号改名", "default"), "主力号改名");

  // 运行中支持无阻塞一键切回 default，不中断在途任务；但移除正在执行任务的槽位仍受保护。
  activeTurn = true;
  const switchedWhileBusy = await service.switchAccount("default");
  assert.equal(switchedWhileBusy.activeAccountId, "default");
  assert.equal(switchedWhileBusy.accountLabel, "主力号改名");
  assert.equal(authEvents.at(-1), "switch");
  assert.ok(clearedIds.includes("default"));
  await assert.rejects(() => service.removeAccount(added.accountId!), /antigravity_runtime_busy/);
  activeTurn = false;

  // default 槽位不允许移除；非 default 移除后清理隔离目录。
  await assert.rejects(() => service.removeAccount("default"), /antigravity_default_account_cannot_remove/);
  await service.switchAccount(added.accountId!);
  const afterRemoveActive = await service.removeAccount(added.accountId!);
  assert.equal(afterRemoveActive.activeAccountId, "default");
  assert.equal(afterRemoveActive.accounts.length, 1);
  assert.equal(existsSync(path.join(profilesDir, added.accountId!)), false);

  // 再新增 63 个槽位达到 64 上限，第 65 个被明确拒绝。
  for (let i = 0; i < 63; i++) {
    const login = await service.startLogin({ mode: "new", accountLabel: `槽位-${i}` });
    await service.submitLoginCode(login.loginId, "ok-code");
  }
  assert.equal(readdirSync(profilesDir).length, 63);
  await assert.rejects(() => service.startLogin({ mode: "new" }), /antigravity_account_limit_reached/);
});

test("AntigravityRuntimeInstaller.getQuotaForEnv 与 AntigravityAccountService.refreshQuotas 支持并发限流 4 与单槽位失败隔离", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rcodex-agy-quota-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fakeBin = path.join(dir, "agy");
  writeFileSync(fakeBin, "#!/bin/sh\necho ok\n", "utf8");
  if (process.platform !== "win32") chmodSync(fakeBin, 0o755);

  let nowMs = 1_000_000;
  const probeCalls: Array<{ accountId: string; home?: string; xdgRuntimeDir?: string }> = [];
  const installer = new AntigravityRuntimeInstaller({
    now: () => nowMs,
    env: {
      RCODEX_ANTIGRAVITY_COMMAND: fakeBin,
      HOME: "/host/home",
      XDG_RUNTIME_DIR: "/run/user/1000",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/bus",
      GNOME_KEYRING_CONTROL: "/run/user/1000/keyring",
      DISPLAY: ":0",
    },
    probeVersion: async () => "1.5.22",
    probeQuota: async (_exe, env, accountId = "default") => {
      probeCalls.push({ accountId, home: env?.HOME, xdgRuntimeDir: env?.XDG_RUNTIME_DIR });
      // 验证隔离环境已屏蔽 D-Bus/Keyring/DISPLAY 并覆写 XDG_RUNTIME_DIR。
      if (accountId !== "default") {
        assert.equal(env?.DBUS_SESSION_BUS_ADDRESS, undefined);
        assert.equal(env?.GNOME_KEYRING_CONTROL, undefined);
        assert.equal(env?.DISPLAY, undefined);
      }
      return {
        fetchedAt: "2026-12-05T02:00:00.000Z",
        groups: [
          {
            name: "Gemini Models",
            buckets: [{ id: `b-${accountId}`, name: "5h", window: "5h", remainingPercent: 80, usedPercent: 20 }],
          },
        ],
      };
    },
  });

  // 按 accountId 隔离缓存与 clearQuotaCache(accountId)。
  await installer.getQuotaForEnv("default", undefined, false);
  await installer.getQuotaForEnv("acct-a", { HOME: "/tmp/a", XDG_RUNTIME_DIR: "/tmp/a/run" }, false);
  await installer.getQuotaForEnv("default", undefined, false);
  await installer.getQuotaForEnv("acct-a", { HOME: "/tmp/a", XDG_RUNTIME_DIR: "/tmp/a/run" }, false);
  assert.equal(probeCalls.length, 2);
  installer.clearQuotaCache("acct-a");
  await installer.getQuotaForEnv("default", undefined, false);
  await installer.getQuotaForEnv("acct-a", { HOME: "/tmp/a", XDG_RUNTIME_DIR: "/tmp/a/run" }, false);
  assert.equal(probeCalls.length, 3);
  assert.equal(probeCalls[2]?.accountId, "acct-a");
  assert.equal(probeCalls[2]?.home, "/tmp/a");
  assert.equal(probeCalls[2]?.xdgRuntimeDir, "/tmp/a/run");

  // 构造 4 个槽位的 metadata，测试 refreshQuotas 并发上限 2、不改 activeAccountId、不受 hasActiveTurn 阻塞、单槽位失败隔离。
  const metadataFilePath = path.join(dir, "meta.json");
  const profilesDir = path.join(dir, "profiles");
  writeFileSync(
    metadataFilePath,
    JSON.stringify({
      version: 2,
      activeAccountId: "acct-2",
      accounts: [
        { id: "default", isDefault: true, hasCredentials: true, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
        { id: "acct-1", isDefault: false, hasCredentials: true, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
        { id: "acct-2", isDefault: false, hasCredentials: true, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
        { id: "acct-3", isDefault: false, hasCredentials: true, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
      ],
      updatedAt: "2026-12-01T00:00:00.000Z",
    }),
    "utf8",
  );

  let inFlight = 0;
  let maxConcurrent = 0;
  const service = new AntigravityAccountService({
    metadataFilePath,
    profilesDir,
    installer: {
      getStatus: async () => ({ installed: true, executable: fakeBin, version: "1.5.22" }),
      clearQuotaCache: (id) => installer.clearQuotaCache(id),
      getCachedQuota: (id) => installer.getCachedQuota(id),
      getQuotaForEnv: async (accountId, envOverrides, forceRefresh) => {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        try {
          await new Promise((r) => setTimeout(r, 25));
          if (accountId === "acct-1") {
            throw new Error("quota_probe_boom");
          }
          return await installer.getQuotaForEnv(accountId, envOverrides, forceRefresh);
        } finally {
          inFlight -= 1;
        }
      },
    },
    runtimeClient: {
      // 验证即使有活动轮次，refreshQuotas 也不被 hasActiveTurn 阻塞。
      hasActiveTurn: () => true,
      probeAuthStatus: async (envOverrides) => {
        if (envOverrides?.HOME?.endsWith("acct-3")) {
          return { loggedIn: false, version: "1.5.22" };
        }
        return { loggedIn: true, version: "1.5.22", tierName: "Google AI Pro" };
      },
      logout: async () => {},
      resetAuthState: () => {},
    },
  });
  t.after(() => service.shutdown());

  const refreshed = await service.refreshQuotas();
  assert.equal(maxConcurrent <= 4, true);
  assert.equal(maxConcurrent, 3);
  assert.equal(refreshed.activeAccountId, "acct-2");

  const byId = new Map(refreshed.accounts.map((item) => [item.id, item]));
  assert.equal(byId.get("default")?.loggedIn, true);
  assert.equal(byId.get("default")?.quota?.groups[0]?.buckets[0]?.id, "b-default");
  assert.ok(byId.get("default")?.quotaCheckedAt);

  // acct-1 额度探测抛出异常，被隔离，不影响 default / acct-2 / acct-3。
  assert.equal(byId.get("acct-1")?.loggedIn, true);
  assert.equal(byId.get("acct-1")?.quota, undefined);

  assert.equal(byId.get("acct-2")?.loggedIn, true);
  assert.equal(byId.get("acct-2")?.quota?.groups[0]?.buckets[0]?.id, "b-acct-2");

  // acct-3 登录态失效，清空旧额度并保留 checkedAt。
  assert.equal(byId.get("acct-3")?.loggedIn, false);
  assert.equal(byId.get("acct-3")?.quota, undefined);
  assert.ok(byId.get("acct-3")?.quotaCheckedAt);

  // GET 不阻塞、直接读缓存，且不再次触发探测。
  const probeCallsBeforeGet = probeCalls.length;
  const cachedStatus = await service.getStatus(false);
  assert.equal(probeCalls.length, probeCallsBeforeGet);
  assert.equal(cachedStatus.accounts.find((item) => item.id === "acct-2")?.quota?.groups[0]?.buckets[0]?.id, "b-acct-2");

  // ensureQuotasFresh(false) 复用 120s 缓存，不重复探测；越过 20s 防重放冷却后 ensureQuotasFresh(true) 允许强制刷新。
  const probeCallsBeforeEnsureFalse = probeCalls.length;
  await service.ensureQuotasFresh(false);
  assert.equal(probeCalls.length, probeCallsBeforeEnsureFalse);
  nowMs += 20_000;
  await service.ensureQuotasFresh(true);
  assert.equal(probeCalls.length > probeCallsBeforeEnsureFalse, true);
});

test("AntigravityRuntimeClient 注入激活槽位环境且隔离探针不污染热待机与套餐缓存", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rcodex-agy-isolated-probe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scriptPath = path.join(dir, "fake-agy.mjs");
  const seenHomes: string[] = [];
  writeFileSync(
    scriptPath,
    `
import readline from "node:readline";
const home = process.env.HOME || "";
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Fake Agy", version: "1.5.22" },
        agentCapabilities: { sessionCapabilities: { close: {} } },
      },
    }) + "\\n");
  } else if (req.method === "session/new") {
    const tierName = home.endsWith("slot-b") ? "Free Tier" : "Google AI Ultra";
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        sessionId: "sess-iso",
        configOptions: [],
        _meta: { antigravity: { tier: { name: tierName, id: "tier-id" } } },
      },
    }) + "\\n");
  } else if (req.method === "session/close") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} }) + "\\n");
  }
});
`,
    "utf8",
  );

  let activeSlot: { accountId: string; envOverrides?: NodeJS.ProcessEnv } = {
    accountId: "slot-a",
    envOverrides: { HOME: path.join(dir, "slot-a") },
  };
  const runtime = new AntigravityRuntimeClient({
    cwd: dir,
    command: "agy",
    resolveEnvOverrides: () => activeSlot.envOverrides,
    spawn: (_cmd, _args, options) => {
      seenHomes.push(String(options?.env?.HOME ?? ""));
      return nodeSpawn(process.execPath, [scriptPath], options);
    },
  });
  t.after(() => runtime.shutdown());

  // 激活槽位 probeAuthStatus 写入缓存并保留热待机。
  const activeAuth = await runtime.probeAuthStatus();
  assert.equal(activeAuth.tierName, "Google AI Ultra");
  assert.equal(runtime.getCachedAccountTier()?.name, "Google AI Ultra");
  assert.equal(seenHomes[0], path.join(dir, "slot-a"));

  // 独立槽位探针不覆写 active accountTier。
  const otherAuth = await runtime.probeAuthStatus({ HOME: path.join(dir, "slot-b") });
  assert.equal(otherAuth.tierName, "Free Tier");
  assert.equal(runtime.getCachedAccountTier()?.name, "Google AI Ultra");
  assert.equal(seenHomes[1], path.join(dir, "slot-b"));

  // installer.getQuota() 通过 resolveActiveAccount 自动跟随当前激活槽位环境。
  const quotaCalls: Array<{ accountId?: string; home?: string }> = [];
  const fakeBin = path.join(dir, "agy");
  writeFileSync(fakeBin, "#!/bin/sh\necho ok\n", "utf8");
  if (process.platform !== "win32") chmodSync(fakeBin, 0o755);
  const installer = new AntigravityRuntimeInstaller({
    env: { RCODEX_ANTIGRAVITY_COMMAND: fakeBin },
    resolveActiveAccount: () => activeSlot,
    probeQuota: async (_exe, env, accountId) => {
      quotaCalls.push({ accountId, home: env?.HOME });
      return { fetchedAt: "2026-12-05T02:00:00.000Z", groups: [] };
    },
  });

  await installer.getQuota(false);
  activeSlot = { accountId: "slot-b", envOverrides: { HOME: path.join(dir, "slot-b") } };
  await installer.getQuota(false);
  assert.deepEqual(quotaCalls, [
    { accountId: "slot-a", home: path.join(dir, "slot-a") },
    { accountId: "slot-b", home: path.join(dir, "slot-b") },
  ]);
});

test("AntigravityAccountService 重启兜底、getStatus(true) 并发全槽位探测与临时异常防误杀", async (t) => {
  const { AcpError } = await import("./acp/acp-profile.js");
  const dir = mkdtempSync(path.join(tmpdir(), "rcodex-agy-resilience-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const metadataFilePath = path.join(dir, "meta.json");
  const profilesDir = path.join(dir, "profiles");

  writeFileSync(
    metadataFilePath,
    JSON.stringify({
      version: 2,
      activeAccountId: "acct-2",
      accounts: [
        {
          id: "default",
          label: "宿主机号",
          tierName: "Google AI Pro",
          isDefault: true,
          hasCredentials: true,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        {
          id: "acct-1",
          label: "水牛黑五 Pro",
          tierName: "Google AI Pro",
          isDefault: false,
          hasCredentials: true,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        {
          id: "acct-2",
          label: "小白Ultra",
          tierName: "Google AI Ultra",
          isDefault: false,
          hasCredentials: true,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        {
          id: "acct-3",
          label: "待失效号",
          tierName: "Free Tier",
          isDefault: false,
          hasCredentials: true,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      updatedAt: "2026-12-01T00:00:00.000Z",
    }),
    "utf8",
  );

  let inFlight = 0;
  let maxConcurrent = 0;
  const probedTargets: string[] = [];
  let transientMode = false;

  const service = new AntigravityAccountService({
    metadataFilePath,
    profilesDir,
    installer: {
      getStatus: async () => ({ installed: true, executable: "/usr/local/bin/agy", version: "1.5.22" }),
      clearQuotaCache: () => {},
      getQuotaForEnv: async () => {
        if (transientMode) {
          throw new Error("quota_network_timeout");
        }
        return undefined;
      },
    },
    runtimeClient: {
      hasActiveTurn: () => false,
      probeAuthStatus: async (envOverrides) => {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        try {
          await new Promise((r) => setTimeout(r, 20));
          const slotId = envOverrides?.HOME
            ? path.basename(envOverrides.HOME)
            : (envOverrides === undefined ? "acct-2" : "default");
          probedTargets.push(slotId);

          if (transientMode) {
            if (slotId === "acct-2") {
              throw new AcpError("timeout", "CLI 探测超时", "antigravity");
            }
            if (slotId === "acct-1") {
              throw new AcpError("busy", "CLI 忙碌中", "antigravity");
            }
            if (slotId === "acct-3") {
              return { loggedIn: false, version: "1.5.22" };
            }
          }
          const tier = slotId === "acct-2" ? "Google AI Ultra" : "Google AI Pro";
          return { loggedIn: true, version: "1.5.22", tierName: tier };
        } finally {
          inFlight -= 1;
        }
      },
      logout: async () => {},
      resetAuthState: () => {},
    },
  });
  t.after(() => service.shutdown());

  // 1. 模拟 Gateway 刚重启（slotAuthCache 为空）：非激活槽位用 hasCredentials 兜底 loggedIn，不误报未登录。
  const afterRestart = await service.getStatus(false);
  const restartById = new Map(afterRestart.accounts.map((a) => [a.id, a]));
  assert.equal(restartById.get("default")?.loggedIn, true);
  assert.equal(restartById.get("acct-1")?.loggedIn, true);
  assert.equal(restartById.get("acct-1")?.tierName, "Google AI Pro");
  assert.equal(restartById.get("acct-2")?.loggedIn, true);
  assert.equal(restartById.get("acct-3")?.loggedIn, true);

  // 2. getStatus(true) 触发全槽位并发探测（并发上限 <= 2），且临时异常（timeout/busy）不误杀既有账号，
  //    仅明确返回 loggedIn: false 时才标记失效并清空 tierName。
  probedTargets.length = 0;
  maxConcurrent = 0;
  transientMode = true;
  const refreshed = await service.getStatus(true);
  assert.equal(maxConcurrent <= 4, true);
  assert.equal(new Set(probedTargets).size, 4);

  const refreshedById = new Map(refreshed.accounts.map((a) => [a.id, a]));
  assert.equal(refreshedById.get("default")?.loggedIn, true);
  assert.equal(refreshedById.get("acct-1")?.loggedIn, true);
  assert.equal(refreshedById.get("acct-1")?.hasCredentials, true);
  assert.equal(refreshedById.get("acct-1")?.tierName, "Google AI Pro");
  assert.equal(refreshedById.get("acct-2")?.loggedIn, true);
  assert.equal(refreshedById.get("acct-2")?.hasCredentials, true);
  assert.equal(refreshedById.get("acct-2")?.tierName, "Google AI Ultra");
  assert.equal(refreshedById.get("acct-3")?.loggedIn, false);
  assert.equal(refreshedById.get("acct-3")?.hasCredentials, false);
  assert.equal(refreshedById.get("acct-3")?.tierName, undefined);

  // 3. refreshQuotas 下若 probeAuthStatus 抛 timeout/busy，也不覆写既有 hasCredentials / tierName。
  await service.refreshQuotas("acct-1");
  const afterQuotaFail = await service.getStatus(false);
  const acct1AfterQuota = afterQuotaFail.accounts.find((a) => a.id === "acct-1");
  assert.equal(acct1AfterQuota?.hasCredentials, true);
  assert.equal(acct1AfterQuota?.loggedIn, true);
  assert.equal(acct1AfterQuota?.tierName, "Google AI Pro");
});

test("AntigravityAccountService default 槽位重新授权时隔离 XDG_RUNTIME_DIR 并兼容既有宿主机凭据", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rcodex-agy-default-run-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const metadataFilePath = path.join(dir, "meta.json");
  const profilesDir = path.join(dir, "profiles");

  writeFileSync(
    metadataFilePath,
    JSON.stringify({
      version: 2,
      activeAccountId: "default",
      accounts: [
        {
          id: "default",
          isDefault: true,
          hasCredentials: true,
          tierName: "Google AI Pro",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      updatedAt: "2026-12-01T00:00:00.000Z",
    }),
    "utf8",
  );

  const spawnEnvs: Array<NodeJS.ProcessEnv | undefined> = [];
  const spawn: PlatformSpawn = (_cmd, _args, options) => {
    spawnEnvs.push(options?.env);
    const child = createFakeChild();
    queueMicrotask(() => {
      child.stdout.write("Open: https://accounts.google.com/o/oauth2/auth?state=default-reauth\n");
    });
    child.stdin.on("end", () => {
      Object.defineProperty(child, "exitCode", { value: 0, writable: true });
      child.emit("exit", 0, null);
    });
    return child;
  };

  const makeService = () => new AntigravityAccountService({
    metadataFilePath,
    profilesDir,
    env: {
      PATH: process.env.PATH ?? "/usr/bin",
      HOME: "/host/home",
      XDG_RUNTIME_DIR: "/run/user/1000",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      GNOME_KEYRING_CONTROL: "/run/user/1000/keyring",
      DISPLAY: ":0",
    },
    installer: {
      getStatus: async () => ({ installed: true, executable: "/usr/local/bin/agy", version: "1.5.22" }),
      clearQuotaCache: () => {},
    },
    runtimeClient: {
      hasActiveTurn: () => false,
      probeAuthStatus: async () => ({ loggedIn: true, version: "1.5.22", tierName: "Google AI Pro" }),
      logout: async () => {},
      resetAuthState: () => {},
    },
    spawn,
  });

  const legacyService = makeService();
  t.after(() => legacyService.shutdown());

  // 既有宿主机凭据（无 isolatedRuntimeDir 标记）同样构造完整宿主机 Clean Env，并沿用宿主机 XDG_RUNTIME_DIR。
  assert.deepEqual(legacyService.getActiveAccountContext().envOverrides, {
    HOME: "/host/home",
    USERPROFILE: "/host/home",
    XDG_CONFIG_HOME: "/host/home/.config",
    XDG_DATA_HOME: "/host/home/.local/share",
    XDG_CACHE_HOME: "/host/home/.cache",
    XDG_STATE_HOME: "/host/home/.local/state",
    XDG_RUNTIME_DIR: "/run/user/1000",
  });

  // 对 default 槽位发起重新授权登录时，XDG_RUNTIME_DIR 必须指向独立 run 目录且保留宿主机 HOME 与全部 XDG_*。
  const login = await legacyService.startLogin({ mode: "current", accountId: "default" });
  const expectedDefaultRunDir = path.join(profilesDir, "default", "run");
  assert.equal(existsSync(expectedDefaultRunDir), true);
  if (process.platform !== "win32") {
    assert.equal(statSync(expectedDefaultRunDir).mode & 0o777, 0o700);
  }
  assert.equal(spawnEnvs[0]?.XDG_RUNTIME_DIR, expectedDefaultRunDir);
  assert.equal(spawnEnvs[0]?.HOME, "/host/home");
  assert.equal(spawnEnvs[0]?.XDG_CONFIG_HOME, "/host/home/.config");
  assert.equal(spawnEnvs[0]?.DBUS_SESSION_BUS_ADDRESS, undefined);
  assert.equal(spawnEnvs[0]?.GNOME_KEYRING_CONTROL, undefined);

  await legacyService.submitLoginCode(login.loginId, "reauth-ok-code");
  assert.deepEqual(legacyService.getActiveAccountContext().envOverrides, {
    HOME: "/host/home",
    USERPROFILE: "/host/home",
    XDG_CONFIG_HOME: "/host/home/.config",
    XDG_DATA_HOME: "/host/home/.local/share",
    XDG_CACHE_HOME: "/host/home/.cache",
    XDG_STATE_HOME: "/host/home/.local/state",
    XDG_RUNTIME_DIR: expectedDefaultRunDir,
  });

  // 重启服务加载持久化元数据后，default 仍沿用同一隔离 XDG_RUNTIME_DIR，不丢失凭据。
  const reloaded = makeService();
  t.after(() => reloaded.shutdown());
  assert.deepEqual(reloaded.getActiveAccountContext().envOverrides, {
    HOME: "/host/home",
    USERPROFILE: "/host/home",
    XDG_CONFIG_HOME: "/host/home/.config",
    XDG_DATA_HOME: "/host/home/.local/share",
    XDG_CACHE_HOME: "/host/home/.cache",
    XDG_STATE_HOME: "/host/home/.local/state",
    XDG_RUNTIME_DIR: expectedDefaultRunDir,
  });
});

test("Clean Env Builder 免疫父进程隔离 HOME/XDG 污染，并隔离探测 auth_required 与 probe_error", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rcodex-agy-clean-env-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const metadataFilePath = path.join(dir, "meta.json");
  const profilesDir = path.join(dir, "antigravity-profiles");
  const driftedDir = path.join(profilesDir, "acct-6596c510");

  // 1. 模拟父进程在隔离 HOME/XDG_* 下启动（即使 Gateway env 本身被污染），default 槽位仍确定性解析真实宿主机目录。
  let cachedQuota = {
    fetchedAt: "2026-12-06T01:00:00.000Z",
    groups: [{ id: "g-pro", label: "Pro", remainingFraction: 0.9 }],
  };
  let probeStatusMode: "ok" | "probe_error" | "auth_required" = "ok";
  let authProbeMode: "ok" | "transient_error" | "logged_out" = "ok";
  const service = new AntigravityAccountService({
    metadataFilePath,
    profilesDir,
    systemHomeOverride: "/real/host-home",
    env: {
      PATH: process.env.PATH ?? "/usr/bin",
      HOME: "/real/host-home",
      USERPROFILE: driftedDir,
      XDG_CONFIG_HOME: path.join(driftedDir, ".config"),
      XDG_DATA_HOME: path.join(driftedDir, ".local", "share"),
      XDG_CACHE_HOME: path.join(driftedDir, ".cache"),
      XDG_STATE_HOME: path.join(driftedDir, ".local", "state"),
      XDG_RUNTIME_DIR: path.join(driftedDir, "run"),
    },
    installer: {
      getStatus: async () => ({ installed: true, executable: "/usr/local/bin/agy", version: "1.5.22" }),
      getQuotaStatusForEnv: async () => {
        if (probeStatusMode === "probe_error") {
          return {
            status: "probe_error",
            checkedAt: "2026-12-06T01:05:00.000Z",
          };
        }
        if (probeStatusMode === "auth_required") {
          return { status: "auth_required", checkedAt: "2026-12-06T01:06:00.000Z" };
        }
        return {
          status: "ok",
          snapshot: cachedQuota,
          checkedAt: cachedQuota.fetchedAt,
        };
      },
      getCachedQuota: () => ({ snapshot: cachedQuota, checkedAt: cachedQuota.fetchedAt }),
      clearQuotaCache: () => {},
    },
    runtimeClient: {
      hasActiveTurn: () => false,
      probeAuthStatus: async () => {
        if (authProbeMode === "transient_error") {
          throw new Error("probe timed out");
        }
        return {
          loggedIn: authProbeMode === "ok",
          version: "1.5.22",
          tierName: authProbeMode === "ok" ? "Google AI Pro" : undefined,
          message: authProbeMode === "ok" ? undefined : "login required",
        };
      },
      logout: async () => {},
      resetAuthState: () => {},
    },
    spawn: () => createFakeChild(),
  });
  t.after(() => service.shutdown());

  const defaultCtx = service.getActiveAccountContext();
  assert.equal(defaultCtx.accountId, "default");
  assert.equal(defaultCtx.envOverrides?.HOME, "/real/host-home");
  assert.equal(defaultCtx.envOverrides?.XDG_CONFIG_HOME, "/real/host-home/.config");
  assert.equal(defaultCtx.envOverrides?.XDG_DATA_HOME, "/real/host-home/.local/share");
  assert.equal(defaultCtx.envOverrides?.XDG_RUNTIME_DIR?.includes("antigravity-profiles") ?? false, false);

  // 2. 初次正常探测命中凭据、tier 与额度快照。
  const okStatus = await service.refreshQuotas("default");
  assert.equal(okStatus.accounts[0]?.hasCredentials, true);
  assert.equal(okStatus.accounts[0]?.tierName, "Google AI Pro");
  assert.equal(okStatus.accounts[0]?.quota?.groups.length, 1);

  // 3. 瞬时超时/probe_error（auth 与 quota 同时瞬态报错）也绝不把 hasCredentials 翻转成 false，并保留上次额度快照。
  probeStatusMode = "probe_error";
  authProbeMode = "transient_error";
  const degraded = await service.refreshQuotas("default");
  assert.equal(degraded.accounts[0]?.hasCredentials, true);
  assert.equal(degraded.accounts[0]?.tierName, "Google AI Pro");
  assert.equal(degraded.accounts[0]?.quota?.groups[0]?.remainingFraction, 0.9);

  // 4. 明确鉴权失效（auth_required）才清理凭据标记。
  probeStatusMode = "auth_required";
  authProbeMode = "logged_out";
  const expired = await service.refreshQuotas("default");
  assert.equal(expired.accounts[0]?.hasCredentials, false);
  assert.equal(expired.accounts[0]?.tierName, undefined);
});

test("阶段二 AntigravityRuntimeClient 按 accountId 池化，支持任务运行中无阻塞切号且互不中断", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rcodex-agy-pool-switch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const scriptPath = path.join(dir, "pool-acp.mjs");
  const eventsLog: Array<{ pid: number; method: string; home: string; sessionId?: string }> = [];

  writeFileSync(
    scriptPath,
    `
import readline from "node:readline";
const home = process.env.HOME || "";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let activePrompt = null;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "agy", version: "1.5.22" } },
    }) + "\\n");
  } else if (req.method === "session/new") {
    const slotTag = home.endsWith("slot-b") ? "B" : "A";
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        sessionId: "sess-" + slotTag + "-" + process.pid,
        configOptions: [],
        _meta: { antigravity: { tier: { name: slotTag === "B" ? "Free Tier" : "Google AI Ultra", id: slotTag } } },
      },
    }) + "\\n");
  } else if (req.method === "session/prompt") {
    const sid = req.params?.sessionId || "sess";
    const text = req.params?.prompt?.[0]?.text || "";
    if (text === "hold") {
      activePrompt = { id: req.id, sid };
    } else if (text === "release") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "steered-" + home.split("/").pop() } } },
      }) + "\\n");
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { stopReason: "end_turn" } }) + "\\n");
      if (activePrompt) {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: activePrompt.id, result: { stopReason: "end_turn" } }) + "\\n");
        activePrompt = null;
      }
    } else {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "from-" + home.split("/").pop() } } },
      }) + "\\n");
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { stopReason: "end_turn" } }) + "\\n");
    }
  } else if (req.method === "session/cancel") {
    if (activePrompt) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: activePrompt.id, result: { stopReason: "cancelled" } }) + "\\n");
      activePrompt = null;
    }
  } else if (req.method === "session/close") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: {} }) + "\\n");
  }
});
`,
    "utf8",
  );

  let activeAccountId = "slot-a";
  const slotHomes: Record<string, string> = {
    "slot-a": path.join(dir, "slot-a"),
    "slot-b": path.join(dir, "slot-b"),
  };
  const runtime = new AntigravityRuntimeClient({
    cwd: dir,
    command: "agy",
    resolveActiveAccountId: () => activeAccountId,
    resolveAccountEnvOverrides: (accountId) => ({ HOME: slotHomes[accountId] ?? slotHomes["slot-a"]! }),
    spawn: (_cmd, _args, options) => {
      const child = nodeSpawn(process.execPath, [scriptPath], options);
      eventsLog.push({ pid: child.pid ?? 0, method: "spawn", home: String(options?.env?.HOME ?? "") });
      return child;
    },
  });
  t.after(() => runtime.shutdown());

  const turnEvents: Array<{ sessionId: string; type: string; chunk?: string; status?: string }> = [];
  let providerSessionIdA = "";
  let onASessionReady!: () => void;
  const aReadyPromise = new Promise<void>((resolve) => { onASessionReady = resolve; });
  let onAFinished!: () => void;
  const aFinishedPromise = new Promise<void>((resolve) => { onAFinished = resolve; });
  let onBFinished!: () => void;
  const bFinishedPromise = new Promise<void>((resolve) => { onBFinished = resolve; });

  runtime.onEvent((event) => {
    if (event.type === "output") {
      turnEvents.push({ sessionId: event.sessionId, type: "output", chunk: event.output.chunk });
    } else if (event.type === "finished") {
      turnEvents.push({ sessionId: event.sessionId, type: "finished", status: event.status });
      if (event.sessionId === "sess-run-a") onAFinished();
      if (event.sessionId === "sess-run-b") onBFinished();
    }
  });

  // 1. slot-a 启动长回合，尚未结束。
  await runtime.startTurn({
    cwd: dir,
    prompt: "hold",
    sessionId: "sess-run-a",
    providerConfigId: "provider",
    onReady: (info) => {
      providerSessionIdA = info.providerSessionId;
      onASessionReady();
    },
  });
  await aReadyPromise;
  assert.equal(runtime.hasActiveTurn("slot-a"), true);
  assert.equal(runtime.hasActiveTurn("slot-b"), false);

  // 2. 在 slot-a 执行期间切到 slot-b；slot-a 仍在运行，而 slot-b 独立开启新会话且读取自己的 HOME/tier。
  activeAccountId = "slot-b";
  await runtime.startTurn({
    cwd: dir,
    prompt: "hello-b",
    sessionId: "sess-run-b",
    providerConfigId: "provider",
    onReady: () => {},
  });
  await bFinishedPromise;

  assert.equal(runtime.hasActiveTurn("slot-a"), true);
  assert.equal(runtime.getCachedAccountTier()?.name, "Free Tier");
  assert.equal(
    turnEvents.some((e) => e.sessionId === "sess-run-b" && e.type === "output" && e.chunk === "from-slot-b"),
    true,
  );

  // 3. 向仍在运行但已非 activeAccountId 的 sess-run-a 追问/steer，仍精确路由回 slot-a 进程并完成。
  await runtime.steerTurn({
    cwd: dir,
    prompt: "release",
    sessionId: "sess-run-a",
    providerConfigId: "provider",
    providerSessionId: providerSessionIdA,
    onReady: () => {},
  });
  await aFinishedPromise;
  assert.equal(
    turnEvents.some((e) => e.sessionId === "sess-run-a" && e.type === "output" && e.chunk === "steered-slot-a"),
    true,
  );
  assert.equal(runtime.hasActiveTurn("slot-a"), false);

  // 4. 校验两次 spawn 各自使用了独立 HOME 且分属两个子进程，互未串台。
  const spawnedHomes = eventsLog.filter((item) => item.method === "spawn").map((item) => path.basename(item.home));
  assert.equal(spawnedHomes.includes("slot-a"), true);
  assert.equal(spawnedHomes.includes("slot-b"), true);

  // 5. 移除空闲槽位时可精准释放其独立池而不影响另一账号。
  await runtime.disposeAccount("slot-a");
  assert.equal(runtime.hasActiveTurn("slot-b"), false);
});

test("Antigravity 超过 10 分钟的持久化额度仍直出，并单飞刷新或手动强刷", { timeout: 5_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "rcodex-agy-swr-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const metadataFilePath = path.join(dir, "antigravity-account-meta.json");
  const profilesDir = path.join(dir, "antigravity-profiles");

  let nowMs = Date.parse("2026-12-06T12:00:00.000Z");
  let authProbeCalls = 0;
  let runtimeStatusCalls = 0;
  let forceProbeCalls = 0;
  const quotaProbeOrder: string[] = [];
  let inFlight = 0;
  let maxConcurrent = 0;
  let releaseSlowProbe!: () => void;
  let slowProbeGate = Promise.resolve();
  let runtimeStatusGate = Promise.resolve();

  writeFileSync(
    metadataFilePath,
    JSON.stringify({
      version: 2,
      activeAccountId: "acct-2",
      accounts: [
        { id: "default", isDefault: true, hasCredentials: true, tierName: "Google AI Pro", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
        { id: "acct-1", isDefault: false, hasCredentials: true, tierName: "Google AI Pro", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
        { id: "acct-2", isDefault: false, hasCredentials: true, tierName: "Google AI Ultra", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
        { id: "acct-3", isDefault: false, hasCredentials: true, tierName: "Google AI Pro", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
      ],
      updatedAt: "2026-12-01T00:00:00.000Z",
    }),
    "utf8",
  );

  const makeService = () => new AntigravityAccountService({
    metadataFilePath,
    profilesDir,
    now: () => nowMs,
    installer: {
      getStatus: async () => {
        runtimeStatusCalls += 1;
        await runtimeStatusGate;
        return { installed: true, executable: "/usr/local/bin/agy", version: "1.5.25" };
      },
      clearQuotaCache: () => {},
      getQuotaStatusForEnv: async (accountId, _env, forceRefresh) => {
        if (forceRefresh) forceProbeCalls += 1;
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        quotaProbeOrder.push(accountId);
        try {
          await slowProbeGate;
          const fetchedAt = new Date(nowMs).toISOString();
          return {
            status: "ok",
            checkedAt: fetchedAt,
            snapshot: {
              fetchedAt,
              groups: [{
                name: "Gemini Models",
                buckets: [{
                  id: `b-${accountId}`,
                  name: "5h",
                  window: "5h",
                  remainingPercent: accountId === "acct-2" ? 88 : 77,
                  usedPercent: accountId === "acct-2" ? 12 : 23,
                }],
              }],
            },
          };
        } finally {
          inFlight -= 1;
        }
      },
    },
    runtimeClient: {
      hasActiveTurn: () => false,
      probeAuthStatus: async () => {
        authProbeCalls += 1;
        return { loggedIn: true, version: "1.5.25", tierName: "Google AI Ultra" };
      },
      logout: async () => {},
      resetAuthState: () => {},
    },
  });

  const service1 = makeService();
  t.after(() => service1.shutdown());

  // 1. 冷启动无持久化快照时并发刷新（最大并发 4 且激活槽位 acct-2 优先），且全程不触发 probeAuthStatus（合并为单次探测）。
  const initial = await service1.ensureQuotasFresh(false);
  assert.equal(authProbeCalls, 0);
  assert.equal(quotaProbeOrder[0], "acct-2");
  assert.equal(quotaProbeOrder.length, 4);
  assert.equal(maxConcurrent, 4);
  assert.equal(initial.stale, false);
  assert.equal(Boolean(initial.refreshing), false);

  // 2. 120s TTL 内零探测直接命中缓存。
  nowMs += 60_000;
  quotaProbeOrder.length = 0;
  const withinTtl = await service1.ensureQuotasFresh(false);
  assert.equal(quotaProbeOrder.length, 0);
  assert.equal(withinTtl.stale, false);
  assert.equal(Boolean(withinTtl.refreshing), false);

  // 3. 模拟 Gateway 重启（新建服务实例从 antigravity-account-meta.json 恢复持久化快照），
  //    即便配额快照超过旧 10 分钟窗口，且安装器版本探测未返回，也应直出。
  nowMs += 10 * 60_000;
  const runtimeStatusProbe = Promise.withResolvers<void>();
  runtimeStatusGate = runtimeStatusProbe.promise;
  slowProbeGate = new Promise<void>((resolve) => { releaseSlowProbe = resolve; });
  t.after(() => { runtimeStatusProbe.resolve(); releaseSlowProbe(); });
  const service2 = makeService();
  t.after(() => service2.shutdown());

  const t0 = Date.now();
  const [swrA, swrB] = await Promise.all([
    service2.ensureQuotasFresh(false),
    service2.ensureQuotasFresh(false),
  ]);
  const elapsedMs = Date.now() - t0;
  assert.equal(elapsedMs < 300, true, `SWR 直出耗时超限: ${elapsedMs}ms`);
  assert.equal(authProbeCalls, 0);
  assert.equal(swrA.stale, true);
  assert.equal(swrA.refreshing, true);
  assert.equal(swrB.refreshing, true);
  assert.equal(swrA.accounts.find((a) => a.id === "acct-2")?.quota?.groups[0]?.buckets[0]?.remainingPercent, 88);
  assert.equal(swrA.accounts.find((a) => a.id === "acct-2")?.stale, true);
  assert.equal(swrA.accounts.find((a) => a.id === "acct-2")?.refreshing, true);
  assert.equal(runtimeStatusCalls, 2, "冷启动与重启后的两路请求各自只做一次版本探测");
  assert.deepEqual(quotaProbeOrder, []);

  // single-flight 保证两路并发只启动 1 轮后台探测（共 4 个槽位）且激活槽位优先。
  runtimeStatusProbe.resolve();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(quotaProbeOrder.length, 4);
  assert.equal(quotaProbeOrder[0], "acct-2");

  releaseSlowProbe();
  await new Promise((r) => setTimeout(r, 25));
  const settled = await service2.ensureQuotasFresh(false);
  assert.equal(settled.stale, false);
  assert.equal(Boolean(settled.refreshing), false);
  assert.equal(quotaProbeOrder.length, 4);
  await service2.ensureQuotasFresh(true);
  assert.equal(forceProbeCalls, 4);
});
