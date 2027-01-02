import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";
import type { CodexAppServerClient } from "./codex-app-server-client.js";
import { AccountFailoverCoordinator } from "./account-failover-coordinator.js";
import { preflightBotAccount } from "./session/bot-turn-failover.js";
import { CodexAccountService } from "./codex-account-service.js";
import { handleOfficialCodexAccountRoute } from "./codex-official-account-route.js";
import { CodexOfficialAccountService } from "./codex-official-account-service.js";
import { CodexProviderRuntimeClient } from "./codex-provider-runtime-client.js";
import {
  CodexProviderRuntimeConfig,
  formatCodexRuntimeKey,
  parseCodexRuntimeKey,
} from "./codex-provider-runtime-config.js";
import type { GatewayConfig } from "./config.js";
import { loadGatewayConfig } from "./config.js";
import type { StoredProviderConfig } from "./provider-config.js";
import { ProviderUsageService } from "./provider-usage.js";
import type { RemoteSession } from "./session.js";
import { CodexSessionManager } from "./codex-session-manager.js";
import { SessionStore } from "./session-store.js";
import { ApprovalStore } from "./approval-store.js";
import { InputRequestStore } from "./input-request-store.js";
import { SessionHistoryStore } from "./session-history.js";
import { CodexSessionImportService } from "./codex-session-import.js";
import { SessionProviderResolver } from "./session-provider-resolver.js";
import { UnifiedProviderConfigService } from "./unified-provider-config-service.js";
import { GatewayPersistence } from "./persistence.js";

const officialProvider: StoredProviderConfig = {
  id: "official",
  type: "codex",
  displayName: "Codex 官方",
  enabled: true,
  providerName: "openai",
  baseUrl: "https://api.openai.com/v1",
  models: ["gpt-5.4"],
  modelsSource: "remote",
  updatedAt: "2026-12-06T00:00:00.000Z",
  order: 0,
};

test("CodexProviderRuntimeConfig 隔离 default 与追加官方账号槽位目录", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-codex-cfg-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const cfg = new CodexProviderRuntimeConfig(
    { dataDir } as GatewayConfig,
    { loadBundledCatalog: async () => ({ models: [{ slug: "gpt-5.4", visibility: "list" }] }) },
  );

  assert.deepEqual(parseCodexRuntimeKey("official"), { providerId: "official" });
  assert.deepEqual(parseCodexRuntimeKey("official::default"), { providerId: "official" });
  assert.deepEqual(parseCodexRuntimeKey("official::acct-1234"), { providerId: "official", accountId: "acct-1234" });
  assert.equal(formatCodexRuntimeKey("official", "default"), "official");
  assert.equal(formatCodexRuntimeKey("official", "acct-1234"), "official::acct-1234");

  const defaultPrepared = await cfg.prepare(officialProvider, "official");
  const slotPrepared = await cfg.prepare(officialProvider, "official::acct-1234");
  assert.equal(defaultPrepared.homePath, path.join(dataDir, "codex-providers", "official"));
  assert.equal(slotPrepared.homePath, path.join(dataDir, "codex-providers", "official__acct-1234"));
  assert.equal(slotPrepared.environment.CODEX_HOME, slotPrepared.homePath);
  assert.match(fs.readFileSync(slotPrepared.configPath, "utf8"), /official__acct-1234/);
});

test("CodexOfficialAccountService 支持 64 槽位、登录提交、备注、无阻塞切号、移除清理与权限 0600", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-codex-multi-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const metadataFilePath = path.join(dir, "codex-official-accounts.json");

  const events = new EventEmitter();
  const loggedInBySlot = new Map<string, { email: string; planType: string }>([
    ["default", { email: "default@example.com", planType: "plus" }],
  ]);
  const disposedSlots: string[] = [];
  const busySlots = new Set<string>();
  let loginSeq = 0;

  const makeService = () => new CodexOfficialAccountService({
    metadataFilePath,
    runtime: {
      assertCanManageOfficialAccount: (_pid, _action, accountId = "default") => {
        if (busySlots.has(accountId)) throw new Error("codex_provider_runtime_busy");
      },
      disposeAccountRuntime: async (_pid, accountId = "default") => {
        disposedSlots.push(accountId);
      },
      getProviderHomePath: (pid, accountId = "default") =>
        accountId === "default"
          ? path.join(dir, "codex-providers", pid)
          : path.join(dir, "codex-providers", `${pid}__${accountId}`),
      onNotification: (listener) => {
        events.on("notification", listener);
        return () => { events.off("notification", listener); };
      },
      request: async (method, params) => {
        const slotId = typeof params.codexAccountId === "string" ? params.codexAccountId : "default";
        if (method === "account/read") {
          const acc = loggedInBySlot.get(slotId);
          return { account: acc ? { type: "chatgpt", ...acc } : null };
        }
        if (method === "account/login/start") {
          const id = `login-${++loginSeq}`;
          return {
            type: "chatgptDeviceCode",
            loginId: id,
            verificationUrl: "https://auth.openai.com/codex/device",
            userCode: `CODE-${loginSeq}`,
          };
        }
        if (method === "account/logout") {
          loggedInBySlot.delete(slotId);
          return {};
        }
        return {};
      },
    },
  });

  const service = makeService();
  t.after(() => service.shutdown());

  // 1. 初始只有 default 槽位
  const initState = await service.getStatus("official");
  assert.equal(initState.loggedIn, true);
  assert.equal(initState.activeAccountId, "default");
  assert.equal(initState.accounts.length, 1);
  assert.equal(initState.accounts[0]?.email, "default@example.com");

  // 2. 新增第二个官方账号并模拟扫码完成
  const pending = await service.startLogin("official", { mode: "new", accountLabel: "团队 Pro" });
  assert.equal(pending.mode, "new");
  assert.ok(pending.accountId.startsWith("acct-"));
  const slot2Dir = path.join(dir, "codex-providers", `official__${pending.accountId}`);
  fs.mkdirSync(slot2Dir, { recursive: true });
  fs.writeFileSync(path.join(slot2Dir, "auth.json"), "{}", "utf8");

  loggedInBySlot.set(pending.accountId, { email: "pro@example.com", planType: "pro" });
  events.emit("notification", {
    method: "account/login/completed",
    params: { providerConfigId: "official", codexAccountId: pending.accountId, loginId: pending.loginId },
  });

  const afterAdd = await service.getStatus("official");
  assert.equal(afterAdd.activeAccountId, pending.accountId);
  assert.equal(afterAdd.email, "pro@example.com");
  assert.equal(afterAdd.accountLabel, "团队 Pro");
  assert.equal(afterAdd.accounts.length, 2);

  if (process.platform !== "win32") {
    const mode = fs.statSync(metadataFilePath).mode & 0o777;
    assert.equal(mode, 0o600);
  }

  // 3. default 有运行中会话时，切号与登出闲置槽位不被阻塞，但对 default 登出被拦截
  busySlots.add("default");
  const switched = await service.switchAccount("official", "default");
  assert.equal(switched.activeAccountId, "default");
  await assert.rejects(() => service.logout("official", "default"), /codex_provider_runtime_busy/);

  const afterLogoutSecond = await service.logout("official", pending.accountId);
  assert.equal(afterLogoutSecond.accounts.find((a) => a.id === pending.accountId)?.loggedIn, false);
  assert.equal(disposedSlots.includes(pending.accountId), true);

  // 4. 禁止移除 default；移除非默认槽位时清理目录
  await assert.rejects(() => service.removeAccount("official", "default"), /codex_default_account_cannot_remove/);
  const afterRemove = await service.removeAccount("official", pending.accountId);
  assert.equal(afterRemove.accounts.length, 1);
  assert.equal(fs.existsSync(slot2Dir), false);

  // 5. 重启从磁盘恢复元数据，并验证 64 槽位上限
  const serviceReloaded = makeService();
  t.after(() => serviceReloaded.shutdown());
  const seeded = JSON.parse(fs.readFileSync(metadataFilePath, "utf8")) as {
    version: number; activeAccountId: string; accounts: Array<Record<string, unknown>>; updatedAt: string;
  };
  for (let i = 1; i < 64; i++) {
    seeded.accounts.push({
      id: `acct-slot${i}`,
      isDefault: false,
      hasCredentials: true,
      createdAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-12-06T00:00:00.000Z",
    });
  }
  fs.writeFileSync(metadataFilePath, JSON.stringify(seeded), "utf8");
  const cappedService = makeService();
  t.after(() => cappedService.shutdown());
  await assert.rejects(() => cappedService.startLogin("official", { mode: "new" }), /codex_account_limit_reached/);
});

test("handleOfficialCodexAccountRoute 暴露 label/switch/remove/login 多账号路由与错误映射", async () => {
  let activeId = "default";
  const accountService = {
    getStatus: async () => ({
      loggedIn: true,
      activeAccountId: activeId,
      accounts: [{
        id: "default", isDefault: true, isActive: true, loggedIn: true, hasCredentials: true,
        createdAt: "2026-12-06T00:00:00.000Z", updatedAt: "2026-12-06T00:00:00.000Z",
      }],
      pendingLogin: null,
    }),
    startLogin: async (_id: string, opts?: { mode?: string }) => {
      if (opts?.mode === "new") throw new Error("codex_account_limit_reached");
      return {
        loginId: "l1",
        verificationUrl: "https://auth.openai.com/codex/device",
        userCode: "WXYZ-1234",
        accountId: "default",
        mode: "active" as const,
      };
    },
    cancelLogin: async () => {},
    setAccountLabel: (label: string, accountId?: string) => ({ accountId: accountId ?? "default", accountLabel: label }),
    switchAccount: async (_id: string, accountId: string) => {
      if (accountId === "acct-missing") throw new Error("codex_account_not_found");
      activeId = accountId;
      return accountService.getStatus("official");
    },
    removeAccount: async (_id: string, accountId: string) => {
      if (accountId === "default") throw new Error("codex_default_account_cannot_remove");
      return accountService.getStatus("official");
    },
    logout: async () => accountService.getStatus("official"),
  };

  const deps = {
    getProvider: () => ({ type: "codex", enabled: true }),
    accountService,
  };

  const labeled = await handleOfficialCodexAccountRoute(
    { method: "POST", pathname: "/providers/official/codex-account/label", readBody: async () => ({ accountLabel: "测试号", accountId: "default" }) },
    deps,
  );
  assert.equal(labeled?.statusCode, 200);
  assert.equal(labeled?.body.accountLabel, "测试号");

  const limitRes = await handleOfficialCodexAccountRoute(
    { method: "POST", pathname: "/providers/official/codex-account/login", readBody: async () => ({ mode: "new" }) },
    deps,
  );
  assert.equal(limitRes?.statusCode, 409);
  assert.equal(limitRes?.body.error, "codex_account_limit_reached");

  const missingSwitch = await handleOfficialCodexAccountRoute(
    { method: "POST", pathname: "/providers/official/codex-account/switch", readBody: async () => ({ accountId: "acct-missing" }) },
    deps,
  );
  assert.equal(missingSwitch?.statusCode, 404);
  assert.equal(missingSwitch?.body.error, "codex_account_not_found");

  const removeDefault = await handleOfficialCodexAccountRoute(
    { method: "POST", pathname: "/providers/official/codex-account/remove", readBody: async () => ({ accountId: "default" }) },
    deps,
  );
  assert.equal(removeDefault?.statusCode, 400);
  assert.equal(removeDefault?.body.error, "codex_default_account_cannot_remove");
});

test("CodexProviderRuntimeClient 按 providerId::accountId 池化并隔离切号后的会话绑定与闲置槽位回收", async (t) => {
  let activeAccountId = "default";
  const sessions: RemoteSession[] = [];
  const children = new Map<string, { port: number; homePath: string; requests: Array<{ method: string; params: Record<string, unknown> }>; stopped: boolean }>();
  let portSeed = 9100;

  const router = new CodexProviderRuntimeClient({ codexAppServerPort: 8899, codexCommandArgs: [] } as unknown as GatewayConfig, {
    getProviders: () => [officialProvider],
    getSessions: () => sessions as never,
    resolveActiveAccountId: () => activeAccountId,
    allocatePort: async () => ++portSeed,
    runtimeConfig: {
      homePath: (key) => `/tmp/codex-test/${key}`,
      prepare: async (_p, key = "official") => ({
        homePath: `/tmp/codex-test/${key}`,
        configPath: `/tmp/codex-test/${key}/config.toml`,
        environment: { CODEX_HOME: `/tmp/codex-test/${key}` },
        commandOverrides: [],
      }),
    },
    createClient: (cfg, env) => {
      const home = env.CODEX_HOME!;
      const record = { port: cfg.codexAppServerPort, homePath: home, requests: [] as Array<{ method: string; params: Record<string, unknown> }>, stopped: false };
      children.set(home, record);
      const emitter = new EventEmitter();
      return {
        onNotification: (fn: (m: unknown) => void) => { emitter.on("notification", fn); return () => emitter.off("notification", fn); },
        onServerRequest: () => () => {},
        onConnectionReady: () => () => {},
        getRequestDiagnostics: () => ({ connected: !record.stopped, pendingCount: 0, requests: [] }),
        start: async () => { record.stopped = false; },
        stop: async () => { record.stopped = true; },
        listThreads: async () => [],
        resumeThread: async (threadId: string) => { record.requests.push({ method: "thread/resume", params: { threadId } }); return { thread: { id: threadId } }; },
        request: async (method: string, params: Record<string, unknown>) => {
          record.requests.push({ method, params });
          if (method === "thread/start") {
            const tid = home.includes("acct-2") ? "thread-acct-2" : "thread-default";
            return { thread: { id: tid } };
          }
          return {};
        },
      } as unknown as CodexAppServerClient;
    },
  });
  t.after(() => router.stop());

  // 1. default 槽位启动线程并运行中
  const started1 = await router.request<{ thread: { id: string } }>("thread/start", { providerConfigId: "official" });
  assert.equal(started1.thread.id, "thread-default");
  sessions.push({
    id: "sess-1",
    provider: "codex",
    providerConfigId: "official",
    codexAccountId: "default",
    providerSessionId: "thread-default",
    status: "running",
    workspacePath: "/tmp/ws",
    title: "s1",
    command: "codex",
    args: [],
    prompt: "hi",
    createdAt: "2026-12-06T00:00:00.000Z",
    lastUpdatedAt: "2026-12-06T00:00:00.000Z",
  });

  // 2. 切号到 acct-2 后新请求走 official::acct-2（独立 HOME 与独立端口），但 sess-1 仍精准回路由 default
  activeAccountId = "acct-2";
  const started2 = await router.request<{ thread: { id: string } }>("thread/start", { providerConfigId: "official" });
  assert.equal(started2.thread.id, "thread-acct-2");

  const defaultChild = children.get("/tmp/codex-test/official")!;
  const acct2Child = children.get("/tmp/codex-test/official::acct-2")!;
  assert.equal(defaultChild.port, 8899);
  assert.notEqual(acct2Child.port, defaultChild.port);

  await router.request("turn/start", { threadId: "thread-default", input: [] });
  assert.equal(defaultChild.requests.at(-1)?.method, "turn/start");
  assert.equal(acct2Child.requests.some((r) => r.params.threadId === "thread-default"), false);

  // 3. 闲置非激活槽位可被回收，运行中槽位不被回收
  await router.disposeAccountRuntime("official", "default");
  assert.equal(defaultChild.stopped, false);
  await router.disposeAccountRuntime("official", "acct-2");
  assert.equal(acct2Child.stopped, true);
});

test("ProviderUsageService 展开 Codex 已登录多槽位额度并在查询后回收闲置非激活槽位进程", async () => {
  const disposed: string[] = [];
  const client = {
    onNotification: () => () => {},
    readAccount: async (opts?: { providerConfigId?: string; codexAccountId?: string }) => ({
      account: {
        type: "chatgpt",
        email: opts?.codexAccountId === "acct-2" ? "two@example.com" : "one@example.com",
        planType: opts?.codexAccountId === "acct-2" ? "pro" : "plus",
      },
      requiresOpenaiAuth: true,
    }),
    readAccountRateLimits: async (opts?: { providerConfigId?: string; codexAccountId?: string }) => ({
      rateLimitsByLimitId: {
        codex: {
          limitId: "codex",
          primary: { usedPercent: opts?.codexAccountId === "acct-2" ? 15 : 85, windowDurationMins: 300 },
        },
      },
    }),
    readAccountUsage: async () => ({ summary: {}, dailyUsageBuckets: [] }),
  };

  const codexAccountService = new CodexAccountService(client);
  const officialAccount = {
    getActiveAccountId: () => "acct-2",
    listSlotsActiveFirst: () => [
      { id: "acct-2", label: "工作 Pro", isDefault: false, hasCredentials: true, createdAt: "", updatedAt: "" },
      { id: "default", label: "个人 Plus", isDefault: true, hasCredentials: true, createdAt: "", updatedAt: "" },
      { id: "acct-empty", label: "未登录", isDefault: false, hasCredentials: false, createdAt: "", updatedAt: "" },
    ],
  };

  const usageService = new ProviderUsageService(
    { getStoredSnapshot: (id) => (id === "official" ? officialProvider : undefined) },
    codexAccountService,
    {
      codexOfficialAccount: officialAccount,
      disposeCodexAccountRuntime: async (_pid, accountId) => {
        disposed.push(accountId);
      },
    },
  );

  const snapshots = await usageService.getCodexAccountSnapshots("official", true);
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0]?.kind === "rate-limits" ? snapshots[0].accountId : undefined, "acct-2");
  assert.equal(snapshots[0]?.kind === "rate-limits" ? snapshots[0].isActive : undefined, true);
  assert.equal(snapshots[0]?.kind === "rate-limits" ? snapshots[0].email : undefined, "two@example.com");
  assert.equal(snapshots[0]?.kind === "rate-limits" ? snapshots[0].windows[0]?.usedPercent : undefined, 15);
  assert.equal(snapshots[1]?.kind === "rate-limits" ? snapshots[1].accountId : undefined, "default");
  assert.equal(snapshots[1]?.kind === "rate-limits" ? snapshots[1].isActive : undefined, false);
  assert.equal(snapshots[1]?.kind === "rate-limits" ? snapshots[1].windows[0]?.usedPercent : undefined, 85);

  // 仅回收非激活槽位 default，不回收当前激活槽位 acct-2。
  assert.deepEqual(disposed, ["default"]);
  codexAccountService.dispose();
});

function mockSlots(dir: string) {
  const metadataFilePath = path.join(dir, "accounts.json");
  fs.writeFileSync(metadataFilePath, JSON.stringify({
    version: 1, activeAccountId: "default",
    accounts: [
      { id: "default", planType: "pro", hasCredentials: true },
      { id: "plus", planType: "plus", hasCredentials: true, priority: -3 },
    ],
  }));
  return () => new CodexOfficialAccountService({
    metadataFilePath,
    runtime: { request: async () => ({ account: { type: "chatgpt" } }) },
  });
}

test("官方槽位优先级：校验、旧数据兼容、持久化、恢复默认与候选排序", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-priority-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const load = mockSlots(dir);
  const service = load();
  const request = (body: unknown, type = "codex", method = "POST") =>
    handleOfficialCodexAccountRoute({
      pathname: "/providers/official/codex-account/priority", method, readBody: async () => body,
    }, { getProvider: () => ({ type, enabled: true }), accountService: service });
  const payload = { accountId: "default", priority: 1000 };
  assert.equal((await request(payload, "codex", "GET"))?.statusCode, 405);
  assert.equal((await request(payload, "openai-compatible"))?.statusCode, 400);
  for (const priority of [undefined, -1, 1001, 0.5, "1", false, {}, []]) {
    assert.equal((await request({ ...payload, priority }))?.statusCode, 400);
  }
  assert.equal((await request({ ...payload, accountId: "../" }))?.statusCode, 400);
  assert.equal((await request({ ...payload, accountId: "missing" }))?.statusCode, 404);
  assert.deepEqual(service.getFailoverCandidates("official").map(c => c.priority), [undefined, undefined]);
  assert.deepEqual((await request(payload))?.body, { ok: true, ...payload });
  const reloaded = load();
  assert.equal((await reloaded.getStatus("official")).accounts.find(c => c.id === "default")?.priority, 1000);
  const coordinator = new AccountFailoverCoordinator();
  const pick = (slots: CodexOfficialAccountService) => coordinator.selectBestCandidate({
    runtime: "codex", excludeAccountId: "failed",
    candidates: slots.getFailoverCandidates("official").map(c => ({
      ...c, cachedRemainingPercent: c.id === "default" ? 98 : 10,
    })),
  })?.id;
  assert.equal(pick(reloaded), "plus");
  assert.equal((await request({ ...payload, priority: null }))?.statusCode, 200);
  assert.equal(pick(load()), "default");
  assert.equal((await request({ accountId: "plus", priority: 0 }))?.statusCode, 200);
  assert.equal(pick(load()), "plus");
  assert.equal(service.getActiveAccountId(), "default");

  // 模拟原子替换失败，避免内存状态与磁盘不一致。
  const file = path.join(dir, "accounts.json");
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.equal((await request(payload))?.statusCode, 500);
  assert.equal(service.getFailoverCandidates("official").find(c => c.id === "default")?.priority, undefined);
  await assert.rejects(service.switchAccount("official", "plus"), /codex_account_persist_failed/);
  assert.equal(service.getActiveAccountId(), "default");
  assert.equal(service.getManualSwitchRevision(), undefined);
});

test("CodexSessionManager 自动切号保持健康绑定，手动切号后单聊和群成员只换一次线程", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-codex-sess-bind-"));
  const wsDir = path.join(dir, "ws");
  fs.mkdirSync(wsDir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const gatewayConfig = {
    ...loadGatewayConfig(),
    dataDir: dir,
    allowedFilesystemRoots: [dir],
    codexCommand: "codex",
    codexCommandArgs: [],
    codexCommandDisplay: "codex",
    codexConfigPath: path.join(dir, "config.toml"),
    codexAppServerPort: 0,
    codexAppServerRequestTimeoutMs: 5_000,
    assistantSessionEnabled: false,
    assistantSessionDataDir: path.join(dir, "assistant"),
    piAgentRuntimeDir: path.join(dir, "pi"),
  } as unknown as GatewayConfig;

  const persistence = new GatewayPersistence(dir);
  const unifiedProviderService = new UnifiedProviderConfigService(persistence);
  const official = unifiedProviderService.ensureOfficialCodexProvider(true);

  const load = mockSlots(dir);
  let service = load();
  const coordinator = new AccountFailoverCoordinator();
  coordinator.registerRuntime("codex", "default", {
    getActiveAccountId: () => service.getActiveAccountId(),
    getManualSwitchRevision: () => service.getManualSwitchRevision(),
    getCandidates: () => service.getFailoverCandidates(official.id),
    switchToAccount: (id) => service.switchAccountForFailover(official.id, id),
  });
  const rpcCalls: Array<{ method: string; codexAccountId?: string; threadId?: string }> = [];
  let threadCounter = 0;

  const appServerClient = {
    onNotification: () => () => {},
    onServerRequest: () => () => {},
    onConnectionReady: () => () => {},
    startThread: async (opts?: { codexAccountId?: string }) => {
      const id = `thread-${++threadCounter}`;
      rpcCalls.push({ method: "thread/start", codexAccountId: opts?.codexAccountId, threadId: id });
      return { thread: { id }, model: "gpt-5.4", modelProvider: "openai" };
    },
    resumeThread: async (threadId: string, opts?: { codexAccountId?: string }) => {
      rpcCalls.push({ method: "thread/resume", codexAccountId: opts?.codexAccountId, threadId });
      return { thread: { id: threadId }, model: "gpt-5.4", modelProvider: "openai" };
    },
    startTurn: async (input: { threadId: string }) => {
      rpcCalls.push({ method: "turn/start", threadId: input.threadId });
      return `turn-${threadCounter}`;
    },
    request: async (method: string, params: Record<string, unknown>) => {
      rpcCalls.push({ method, codexAccountId: params.codexAccountId as string | undefined, threadId: params.threadId as string | undefined });
      return {};
    },
  } as unknown as CodexAppServerClient;

  const sessionStore = new SessionStore([]);
  const manager = new CodexSessionManager(
    gatewayConfig,
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(path.join(dir, "events")),
    appServerClient,
    undefined,
    undefined,
    undefined,
    new CodexSessionImportService(() => []),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      providerResolver: new SessionProviderResolver(unifiedProviderService),
      resolveActiveCodexAccountId: () => service.getActiveAccountId(),
      accountFailover: { coordinator },
    },
  );
  t.after(() => manager.stopSessionReconciliation());

  const s1 = await manager.startSession({
    workspacePath: wsDir,
    prompt: "first task",
    provider: "codex",
    providerConfigId: official.id,
    runtimeConfig: { model: "gpt-5.4" },
  });
  assert.equal(s1.codexAccountId, "default");
  assert.equal(rpcCalls.find((c) => c.method === "thread/start")?.codexAccountId, "default");

  const member = await manager.startSession({
    workspacePath: wsDir, prompt: "group", provider: "codex", providerConfigId: official.id,
    internalOrigin: "botgroup", runtimeConfig: { model: "gpt-5.4" },
  });
  service.switchAccountForFailover(official.id, "plus");
  const s2 = await manager.startSession({
    workspacePath: wsDir,
    prompt: "second task",
    provider: "codex",
    providerConfigId: official.id,
    runtimeConfig: { model: "gpt-5.4" },
  });
  assert.equal(s2.codexAccountId, "plus");

  // 自动切换不会迁移健康的旧线程。
  sessionStore.updateSession(s1.id, (cur) => ({ ...cur, status: "completed", activeTurnId: undefined }));
  await manager.continueSession({ sessionId: s1.id, prompt: "follow up" });
  const resumeCall = rpcCalls.find((c) => c.method === "thread/resume" && c.threadId === s1.providerSessionId);
  assert.equal(resumeCall?.codexAccountId, "default");

  service.switchAccountForFailover(official.id, "default");
  coordinator.setAutoFailoverEnabled(`codex:${official.id}`, false);
  await service.switchAccount(official.id, "plus");
  const revision = service.getManualSwitchRevision();
  assert.ok(revision);
  service = load();
  assert.equal(service.getManualSwitchRevision(), revision);
  assert.equal(coordinator.getCodexManualSwitch(official.id, {}), undefined);
  assert.equal(coordinator.getCodexManualSwitch(official.id, s2), undefined);
  const pinned = await manager.startSession({
    workspacePath: wsDir, prompt: "explicit slot", provider: "codex", providerConfigId: official.id,
    codexAccountId: "default", runtimeConfig: { model: "gpt-5.4" },
  });
  assert.equal(pinned.codexAccountSwitchRev, revision);
  assert.equal(coordinator.getCodexManualSwitch(official.id, pinned), undefined);
  assert.equal(await preflightBotAccount({ coordinator }, "codex", "codex", official.id, undefined, member), undefined);
  for (const session of [s1, member]) {
    const follow = async () => {
      sessionStore.updateSession(session.id, cur => ({ ...cur, status: "completed", activeTurnId: undefined }));
      await manager.continueSession({ sessionId: session.id, prompt: "continue", internalOrigin: session.internalOrigin });
      return manager.getSessionById(session.id)!;
    };
    const migrated = await follow();
    assert.equal(migrated.codexAccountId, "plus");
    assert.equal(migrated.codexAccountSwitchRev, revision);
    assert.notEqual(migrated.providerSessionId, session.providerSessionId);
    assert.ok(migrated.pastProviderSessionIds?.includes(session.providerSessionId!));
    assert.equal(rpcCalls.find(c => c.method === "thread/start" && c.threadId === migrated.providerSessionId)?.codexAccountId, "plus");
    assert.equal((await follow()).providerSessionId, migrated.providerSessionId);
    assert.equal(rpcCalls.find(c => c.method === "thread/resume" && c.threadId === migrated.providerSessionId)?.codexAccountId, "plus");
  }
  service.switchAccountForFailover(official.id, "default");
  assert.equal(load().getManualSwitchRevision(), undefined);
  assert.equal(coordinator.getCodexManualSwitch(official.id, s2), undefined);
});
