import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  PLUGIN_LOGO_MAX_BYTES,
  PLUGIN_PLACEMENT_IDS,
  USER_PLUGIN_MANIFEST_FILENAME,
  loadPluginManifestFromDir,
} from "./user-plugins/manifest.js";
import {
  computeDirectoryIntegritySha256,
  probeGitPluginRemoteUpdate,
} from "./user-plugins/git-installer.js";
import { UserPluginManager } from "./user-plugins/manager.js";
import { UserPluginRouteService } from "./user-plugins/route.js";
import {
  RPC_NETWORK_MAX_BODY_BYTES,
  RPC_STORAGE_MAX_KEYS,
  UserPluginRpcService,
  selectActiveWorkspacePath,
} from "./user-plugins/rpc-service.js";
import {
  HOST_BRIDGE_BOOTSTRAP_JS,
  SANDBOX_BUNDLE_CACHE_MAX_BYTES,
  SANDBOX_BUNDLE_CACHE_MAX_ENTRIES,
  SandboxBundleService,
} from "./user-plugins/sandbox-bundle.js";
import { SERVER_MESSAGE_TYPES } from "./protocol.js";
import type { RemoteSession } from "./session.js";
import { SessionTokenUsageStore } from "./session-token-usage.js";
import {
  BotAttributionService,
  buildSanitizedBotRoster,
} from "./user-plugins/bot-roster-attribution.js";
import { groupTelemetryId, PluginLiveTpsTracker, PluginTelemetryService } from "./user-plugins/telemetry-service.js";

async function withTempEnv(
  fn: (dirs: { root: string; pluginsDir: string; stateDir: string; skillsDir: string; workspaceDir: string }) => Promise<void>,
): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-plugin-phase2-"));
  const pluginsDir = path.join(root, "plugins");
  const stateDir = path.join(root, "state");
  const skillsDir = path.join(root, "skills");
  const workspaceDir = path.join(root, "workspace");
  await Promise.all([
    fs.mkdir(pluginsDir, { recursive: true }),
    fs.mkdir(stateDir, { recursive: true }),
    fs.mkdir(skillsDir, { recursive: true }),
    fs.mkdir(workspaceDir, { recursive: true }),
  ]);
  try {
    await fn({ root, pluginsDir, stateDir, skillsDir, workspaceDir });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("官方 V2 预置插件与面板 Bundle 打包、Host Bridge Bootstrap 注入、SDK 类型及 ETag 304", async () => {
  await withTempEnv(async ({ pluginsDir, stateDir, skillsDir }) => {
    const repoPluginsDir = path.resolve(process.cwd(), "../../plugins");
    const manager = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsTargetDir: skillsDir,
      bundledPluginsDir: repoPluginsDir,
      gatewayVersion: "2.0.7",
    });
    const route = new UserPluginRouteService(manager);
    await manager.initialize();

    const inspectorId = "rcodex.llm-telemetry-inspector";
    const inspector = manager.getPlugin(inspectorId);
    assert.ok(inspector, "应发现官方 LLM 观测插件");
    if (!inspector.enabled) await manager.enablePlugin(inspectorId, { confirmPermissions: true });
    assert.ok(manager.getPlugin(inspectorId)?.enabled);
    const inspectorBundle = await route.handle({ method: "GET", pathname: "/user-plugins/" + inspectorId + "/panels/inspector/bundle" });
    assert.equal(inspectorBundle?.statusCode, 200);
    assert.match(String(inspectorBundle?.rawBody?.data), /telemetry\.getRecentRequests/);
    assert.match(HOST_BRIDGE_BOOTSTRAP_JS, /telemetry\.getRecentRequests/);

    // 1. Draw.io 预置插件保持 V2，默认离线只读、开箱即用。
    const drawio = manager.getPlugin("drawio-viewer");
    assert.ok(drawio);
    assert.equal(drawio?.schemaVersion, 2);
    assert.equal(drawio?.enabled, true);
    assert.equal(drawio?.capabilities.fileViewers[0]?.effectiveMode, "offline");
    assert.notEqual(drawio?.capabilities.fileViewers[0]?.editable, true);

    // 2. rcodex.workspace-pulse 标杆 V2 面板插件物化并暴露 panels/commands/messageActions
    const pulse = manager.getPlugin("rcodex.workspace-pulse");
    assert.ok(pulse, "应自动物化官方 V2 示范插件 rcodex.workspace-pulse");
    assert.equal(pulse?.schemaVersion, 2);
    assert.equal(pulse?.enabled, false);
    await manager.enablePlugin("rcodex.workspace-pulse", { confirmPermissions: true });
    await manager.rescan();
    assert.equal(manager.getPlugin("rcodex.workspace-pulse")?.enabled, true);
    assert.equal(pulse?.capabilities.panels[0]?.id, "pulse");
    assert.equal(pulse?.capabilities.commands[0]?.handler, "panel:pulse");
    assert.equal(pulse?.capabilities.messageActions[0]?.handler, "panel:pulse");

    // 3. 拉取 panel bundle，验证 CSP 与 Host Bridge Bootstrap 注入及 304 ETag
    const panelRes = await route.handle({
      method: "GET",
      pathname: "/user-plugins/rcodex.workspace-pulse/panels/pulse/bundle",
    });
    assert.equal(panelRes?.statusCode, 200);
    const html = String(panelRes?.rawBody?.data);
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /data-rcodex-bridge="v1"/);
    assert.match(html, /rcodex-host-bridge\/v1/);
    assert.match(html, /bridge:hello/);
    assert.ok(Buffer.byteLength(HOST_BRIDGE_BOOTSTRAP_JS, "utf8") <= 6 * 1024);
    const cspIdx = html.indexOf('<meta http-equiv="Content-Security-Policy"');
    const bridgeIdx = html.indexOf('data-rcodex-bridge="v1"');
    const userScriptIdx = html.lastIndexOf("<script>");
    assert.ok(cspIdx > 0 && cspIdx < bridgeIdx && bridgeIdx < userScriptIdx, "Bootstrap 必须位于 CSP 之后、插件脚本之前");

    const etag = panelRes?.rawBody?.headers?.ETag;
    assert.ok(etag);
    const notMod = await route.handle({
      method: "GET",
      pathname: "/user-plugins/rcodex.workspace-pulse/panels/pulse/bundle",
      ifNoneMatch: etag,
    });
    assert.equal(notMod?.statusCode, 304);

    // 4. GET /user-plugins/sdk/api.d.ts 可访问并返回完整 RcodesPluginApiV1 声明
    const dtsRes = await route.handle({
      method: "GET",
      pathname: "/user-plugins/sdk/api.d.ts",
    });
    assert.equal(dtsRes?.statusCode, 200);
    assert.match(String(dtsRes?.rawBody?.data), /interface RcodesPluginApiV1/);
    assert.match(String(dtsRes?.rawBody?.data), /readonly workspace:/);
  });
});

test("SandboxBundleService 有界 LRU 缓存上限（16 项 / 32MB）与 mtime ETag 失效", async () => {
  await withTempEnv(async ({ pluginsDir }) => {
    const bundleService = new SandboxBundleService(SANDBOX_BUNDLE_CACHE_MAX_ENTRIES, SANDBOX_BUNDLE_CACHE_MAX_BYTES);
    const pDir = path.join(pluginsDir, "alice.cache-demo");
    await fs.mkdir(pDir, { recursive: true });

    // 生成 20 个不同 panel 入口，验证条数严格不超过 16
    for (let i = 0; i < 20; i += 1) {
      const f = path.join(pDir, `panel-${i}.html`);
      await fs.writeFile(f, `<html><body><h1>Panel ${i}</h1></body></html>`, "utf8");
      await bundleService.getSlotBundle({
        pluginId: "alice.cache-demo",
        slotType: "panel",
        slotId: `p-${i}`,
        pluginRealRoot: pDir,
        entryPath: f,
      });
    }
    assert.equal(bundleService.cacheStats.entries, SANDBOX_BUNDLE_CACHE_MAX_ENTRIES);

    // 校验 mtime 变化触发新 ETag 替换旧槽位（条目数不增长）
    const p19 = path.join(pDir, "panel-19.html");
    const first = await bundleService.getSlotBundle({
      pluginId: "alice.cache-demo",
      slotType: "panel",
      slotId: "p-19",
      pluginRealRoot: pDir,
      entryPath: p19,
    });
    await new Promise((r) => setTimeout(r, 15));
    await fs.writeFile(p19, "<html><body><h1>Panel 19 Updated</h1></body></html>", "utf8");
    const second = await bundleService.getSlotBundle({
      pluginId: "alice.cache-demo",
      slotType: "panel",
      slotId: "p-19",
      pluginRealRoot: pDir,
      entryPath: p19,
    });
    assert.notEqual(second.etag, first.etag);
    assert.match(second.html, /Panel 19 Updated/);
    assert.equal(bundleService.cacheStats.entries, SANDBOX_BUNDLE_CACHE_MAX_ENTRIES);

    // 验证 32MB 字节容量上限淘汰（每次 5MB，连放 8 份仅保留 <= 32MB）
    const byteService = new SandboxBundleService(16, SANDBOX_BUNDLE_CACHE_MAX_BYTES);
    const bigPayload = "X".repeat(5 * 1024 * 1024);
    for (let i = 0; i < 8; i += 1) {
      const f = path.join(pDir, `big-${i}.html`);
      await fs.writeFile(f, `<html><body><!-- ${bigPayload} ${i} --></body></html>`, "utf8");
      await byteService.getSlotBundle({
        pluginId: "alice.cache-demo",
        slotType: "panel",
        slotId: `big-${i}`,
        pluginRealRoot: pDir,
        entryPath: f,
      });
    }
    assert.ok(byteService.cacheStats.totalBytes <= SANDBOX_BUNDLE_CACHE_MAX_BYTES);
    assert.ok(byteService.cacheStats.entries <= 6);
  });
});

test("POST /user-plugins/:id/rpc 权限门控、工作区 CAS/防越界、KV 配额、network.fetch 代发脱敏与 agents.invoke 护栏", async () => {
  await withTempEnv(async ({ root, pluginsDir, stateDir, skillsDir, workspaceDir }) => {
    const pDir = path.join(pluginsDir, "alice.full-rpc");
    await fs.mkdir(pDir, { recursive: true });
    await fs.writeFile(path.join(pDir, "panel.html"), "<html><body>RPC</body></html>", "utf8");
    await fs.writeFile(
      path.join(pDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "alice.full-rpc",
        name: "全能力测试插件",
        version: "1.0.0",
        description: "测试 RPC 全栈门控",
        engines: { gateway: ">=2.0.0" },
        profile: "sandboxed-ui",
        capabilities: [
          "workspace:read",
          "workspace:write",
          "storage:plugin",
          "network:egress",
          "agent:read",
          "agent:invoke",
        ],
        networkEgressAllowlist: ["https://api.allowed.test"],
        contributes: {
          panels: [{ id: "main", title: "主面板", location: "workspace-drawer", entry: "panel.html" }],
        },
        settingsSchema: [
          { key: "apiToken", label: "API Key", type: "password", required: true },
          { key: "envName", label: "环境", type: "string", default: "prod" },
        ],
      }),
    );

    await fs.mkdir(path.join(workspaceDir, ".git"), { recursive: true });
    await fs.writeFile(path.join(workspaceDir, ".git", "config"), "secret-git-config", "utf8");
    await fs.writeFile(path.join(workspaceDir, "hello.txt"), "v1", "utf8");
    const outsideFile = path.join(root, "outside.txt");
    await fs.writeFile(outsideFile, "outside", "utf8");
    await fs.symlink(outsideFile, path.join(workspaceDir, "escape-link.txt"));

    let lastFetchHeaders: Record<string, string> = {};
    let lastFetchUrl = "";
    let agentCallCount = 0;

    const manager = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsTargetDir: skillsDir,
      gatewayVersion: "2.0.7",
    });
    let rpcRef!: UserPluginRpcService;
    const rpcService = new UserPluginRpcService({
      manager,
      dailyAgentLimit: 2,
      dnsLookup: async (host) => {
        if (host === "rebind.allowed.test") {
          return [{ address: "10.0.0.5", family: 4 }];
        }
        return [{ address: "93.184.216.34", family: 4 }];
      },
      fetchImpl: async (url, init) => {
        lastFetchUrl = String(url);
        lastFetchHeaders = (init?.headers ?? {}) as Record<string, string>;
        if (lastFetchUrl.includes("huge-stream")) {
          const big = Buffer.alloc(RPC_NETWORK_MAX_BODY_BYTES + 1024, 65);
          return new Response(big, { status: 200 });
        }
        if (lastFetchUrl.includes("redirect-302")) {
          return new Response("", { status: 302, headers: { Location: "https://evil.example/" } });
        }
        return new Response("resp body contains tok_super_secret_888", {
          status: 200,
          headers: {
            "content-type": "text/plain",
            "set-cookie": "sid=secret_cookie; HttpOnly",
            "x-request-id": "req-1",
          },
        });
      },
      workspace: {
        getAllowedRoots: () => [workspaceDir],
        getActiveWorkspacePath: () => workspaceDir,
      },
      agents: {
        listModels: async () => [{ id: "gpt-test", label: "Test / gpt-test", provider: "openai" }],
        invokeModel: async (input) => {
          agentCallCount += 1;
          // 检验 maxTokens 已被钳制在 64~4096
          assert.ok(input.maxTokens >= 64 && input.maxTokens <= 4096);
          if (input.prompt.includes("TRIGGER_RECURSION")) {
            const nested = await rpcRef.handleRpc("alice.full-rpc", {
              method: "agents.invoke",
              params: { prompt: "nested" },
            });
            assert.equal(nested.statusCode, 403);
            assert.equal(nested.body.error, "PERMISSION_DENIED");
          }
          return { text: "ok:" + input.maxTokens, modelId: input.modelId ?? "gpt-test" };
        },
      },
    });
    rpcRef = rpcService;

    const route = new UserPluginRouteService(manager, rpcService);
    await manager.initialize();

    await manager.updateSettings("alice.full-rpc", { values: { apiToken: "tok_super_secret_888" } });

    // 1. 停用状态必须拦截 403 PLUGIN_DISABLED
    const disabledCall = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "workspace.readFile", params: { relPath: "hello.txt" } },
    });
    assert.equal(disabledCall?.statusCode, 403);
    assert.equal(disabledCall?.body.error, "PLUGIN_DISABLED");

    await manager.enablePlugin("alice.full-rpc", { confirmPermissions: true });

    // 2. 未声明能力的调用（botgroups.postMessage 需要 botgroup:write）拒绝并记入审计
    const deniedCap = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "botgroups.postMessage", params: { groupId: "g1", text: "hi" } },
    });
    assert.equal(deniedCap?.statusCode, 403);
    assert.equal(deniedCap?.body.error, "PERMISSION_DENIED");

    // 3. 工作区读/写 CAS 乐观锁与 .git/symlink 防越界
    const readGit = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "workspace.readFile", params: { relPath: ".git/config" } },
    });
    assert.equal(readGit?.statusCode, 403);

    const readSymlink = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "workspace.readFile", params: { relPath: "escape-link.txt" } },
    });
    assert.equal(readSymlink?.statusCode, 403);

    const readOk = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "workspace.readFile", params: { relPath: "hello.txt" } },
    });
    assert.equal(readOk?.statusCode, 200);
    const mtimeMs = (readOk?.body.data as { mtimeMs: number }).mtimeMs;

    const writeConflict = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: {
        method: "workspace.writeFile",
        params: { relPath: "hello.txt", content: "v2", expectedMtimeMs: mtimeMs - 5000 },
      },
    });
    assert.equal(writeConflict?.statusCode, 409);

    const writeOk = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: {
        method: "workspace.writeFile",
        params: { relPath: "hello.txt", content: "v2", expectedMtimeMs: mtimeMs },
      },
    });
    assert.equal(writeOk?.statusCode, 200);
    assert.equal(await fs.readFile(path.join(workspaceDir, "hello.txt"), "utf8"), "v2");

    // 4. KV 存储读写与 200 键上限
    await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "storage.set", params: { key: "k1", value: { ok: true } } },
    });
    const getKv = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "storage.get", params: { key: "k1" } },
    });
    assert.deepEqual(getKv?.body.data, { ok: true });

    const pubSettings = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "storage.getPublicSettings", params: {} },
    });
    assert.deepEqual(pubSettings?.body.data, { envName: "prod" });

    for (let i = 0; i < RPC_STORAGE_MAX_KEYS - 1; i += 1) {
      const r = await route.handle({
        method: "POST",
        pathname: "/user-plugins/alice.full-rpc/rpc",
        body: { method: "storage.set", params: { key: `bulk-${i}`, value: i } },
      });
      assert.equal(r?.statusCode, 200);
    }
    const overflowKv = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "storage.set", params: { key: "overflow", value: 1 } },
    });
    assert.equal(overflowKv?.statusCode, 413);
    assert.equal(overflowKv?.body.error, "PAYLOAD_TOO_LARGE");

    // 5. network.fetch：allowlist、密钥仅头/query 替换、剥离 Set-Cookie、脱敏与 2MB 截断
    const notAllowed = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "network.fetch", params: { url: "https://other.evil.test/v1" } },
    });
    assert.equal(notAllowed?.statusCode, 403);
    assert.equal(notAllowed?.body.error, "PERMISSION_DENIED");

    const secretInPath = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "network.fetch", params: { url: "https://api.allowed.test/${secrets.apiToken}" } },
    });
    assert.equal(secretInPath?.statusCode, 403);

    const fetchOk = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: {
        method: "network.fetch",
        params: {
          url: "https://api.allowed.test/data?token=${secrets.apiToken}&env=${settings.envName}",
          headers: { Authorization: "Bearer ${secrets.apiToken}" },
        },
      },
    });
    assert.equal(fetchOk?.statusCode, 200);
    assert.equal(lastFetchHeaders.Authorization, "Bearer tok_super_secret_888");
    assert.match(lastFetchUrl, /token=tok_super_secret_888&env=prod/);
    const fetchData = fetchOk?.body.data as {
      status: number;
      headers: Record<string, string>;
      body: string;
      truncated: boolean;
    };
    assert.equal(fetchData.headers["set-cookie"], undefined);
    assert.equal(fetchData.body.includes("tok_super_secret_888"), false, "响应体中的密钥必须脱敏");
    assert.match(fetchData.body, /\*\*\*/);

    const redirectRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "network.fetch", params: { url: "https://api.allowed.test/redirect-302" } },
    });
    assert.equal((redirectRes?.body.data as { status: number }).status, 302);

    const truncRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "network.fetch", params: { url: "https://api.allowed.test/huge-stream" } },
    });
    assert.equal((truncRes?.body.data as { truncated: boolean }).truncated, true);

    // 6. agents.invoke：maxTokens 钳制、防递归与日配额限制
    const ag1 = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: {
        method: "agents.invoke",
        params: { prompt: "TRIGGER_RECURSION please", maxTokens: 999999 },
      },
    });
    assert.equal(ag1?.statusCode, 200);
    assert.deepEqual(ag1?.body.data, { text: "ok:4096", modelId: "gpt-test" });

    const ag2 = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "agents.invoke", params: { prompt: "hello", maxTokens: 5 } },
    });
    assert.deepEqual(ag2?.body.data, { text: "ok:64", modelId: "gpt-test" });

    const agQuotaHit = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.full-rpc/rpc",
      body: { method: "agents.invoke", params: { prompt: "third time" } },
    });
    assert.equal(agQuotaHit?.statusCode, 429);
    assert.equal(agQuotaHit?.body.error, "RATE_LIMITED");
    assert.equal(agentCallCount, 2);

    // 7. 卸载带 deleteFiles=true 同步清除 KV 存储目录
    await route.handle({
      method: "DELETE",
      pathname: "/user-plugins/alice.full-rpc",
      searchParams: new URLSearchParams("deleteFiles=true"),
    });
    await assert.rejects(() => fs.stat(path.join(stateDir, "data", "alice.full-rpc")));
  });
});

test("telemetry:read 权限门控、PluginLiveTpsTracker O(1) LRU/环形桶与路径/邮箱严格脱敏", async () => {
  await withTempEnv(async ({ pluginsDir, stateDir, skillsDir }) => {
    // 1. 验证 SERVER_MESSAGE_TYPES 与 HOST_BRIDGE_BOOTSTRAP_JS 已包含遥测协议与事件
    assert.equal(SERVER_MESSAGE_TYPES.includes("session.usage.updated"), true);
    assert.match(HOST_BRIDGE_BOOTSTRAP_JS, /telemetry\.getLive/);
    assert.match(HOST_BRIDGE_BOOTSTRAP_JS, /telemetry\.getSummary/);
    assert.match(HOST_BRIDGE_BOOTSTRAP_JS, /telemetry\.getQuotas/);

    let nowMs = Date.parse("2026-12-09T12:00:00.000Z");
    const tokenStore = new SessionTokenUsageStore();
    tokenStore.upsertSession("s-active", {
      totalTokens: 1500,
      totalInputTokens: 1000,
      totalCachedInputTokens: 400,
      totalOutputTokens: 500,
      totalReasoningOutputTokens: 50,
      lastTokens: 1500,
      lastInputTokens: 1000,
      lastCachedInputTokens: 400,
      lastOutputTokens: 500,
      lastReasoningOutputTokens: 50,
      lastEventTokens: 1500,
      modelContextWindow: 200_000,
      updatedAt: new Date(nowMs).toISOString(),
      isDeltaMode: false,
    });

    const mockSessions: RemoteSession[] = [
      {
        id: "s-active",
        title: "重构遥测服务",
        provider: "codex",
        providerConfigId: "p-codex",
        modelOverride: "gpt-5",
        workspacePath: "/home/secret-user/private-project",
        status: "running",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs - 60_000).toISOString(),
        lastUpdatedAt: new Date(nowMs).toISOString(),
      } as unknown as RemoteSession,
    ];

    const telemetry = new PluginTelemetryService({
      now: () => nowMs,
      listSessions: () => mockSessions,
      getTokenUsage: (sid) => tokenStore.getSession(sid),
      getTokenUsageSnapshot: () => tokenStore.toSnapshot(),
      getProviders: () => [
        {
          id: "p-codex",
          type: "codex",
          displayName: "Codex 主力源",
          enabled: true,
          models: ["gpt-5"],
          order: 1,
          updatedAt: new Date(nowMs).toISOString(),
        } as never,
      ],
      getUsageLedgerSnapshot: () => ({ version: 1, sessions: {}, lightweight: [] } as never),
      getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
      usageService: {
        getCodexAccountSnapshots: async () => [
          {
            kind: "rate-limits",
            providerId: "p-codex",
            providerName: "Codex 主力源",
            source: "codex-account",
            accountId: "acc-1",
            accountLabel: "secret.user@example.com",
            email: "secret.user@example.com",
            isActive: true,
            windows: [{ id: "5h", period: "primary", usedPercent: 32, resetsAt: nowMs + 3600_000 }],
            fetchedAt: new Date(nowMs).toISOString(),
          },
        ],
      } as never,
      antigravityInstaller: {
        getStatus: async () => ({ installed: false }),
      } as never,
    });

    // 2. 检验 O(1) tracker：发送 220 次输出事件，recentEvents 仅保留 200 条，50 会话 LRU
    const streamedEvents: Array<{ sessionId: string; currentTps: number }> = [];
    telemetry.tracker.onUsageUpdated((ev) => {
      streamedEvents.push({ sessionId: ev.sessionId, currentTps: ev.currentTps });
    });

    for (let i = 1; i <= 55; i += 1) {
      telemetry.tracker.observeServerMessage(
        {
          type: "session-output",
          sessionId: `extra-${i}`,
          timestamp: new Date(nowMs).toISOString(),
          payload: {
            sessionId: `extra-${i}`,
            stream: "stdout",
            eventType: "turn/completed",
            rawText: "",
            jsonPayload: {
              tokenUsage: {
                mode: "delta",
                turnUsage: { totalTokens: 10, inputTokens: 0, cachedInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 0 },
                turnSpeed: { tokensPerSecond: 25 },
              },
            },
          },
        } as never,
        undefined,
        nowMs,
      );
    }
    // extra-1..5 已被 50 上限 LRU 淘汰
    assert.equal(telemetry.tracker.computeSessionMetrics("extra-1", nowMs).currentTps, 0);
    assert.ok(telemetry.tracker.computeSessionMetrics("extra-55", nowMs).currentTps > 0);

    for (let i = 0; i < 170; i += 1) {
      telemetry.tracker.observeServerMessage(
        {
          type: "session-output",
          sessionId: "s-active",
          timestamp: new Date(nowMs).toISOString(),
          payload: {
            sessionId: "s-active",
            stream: "stdout",
            eventType: "item/agentMessage/delta",
            rawText: "",
            jsonPayload: {
              tokenUsage: {
                mode: "delta",
                last: { totalTokens: 6, inputTokens: 0, cachedInputTokens: 0, outputTokens: 6, reasoningOutputTokens: 0 },
              },
            },
          },
        } as never,
        () => ({ model: "gpt-5", provider: "codex" }),
        nowMs,
      );
    }
    assert.equal(telemetry.tracker.getRecentEvents(500).length, 200);
    assert.ok(streamedEvents.some((e) => e.sessionId === "s-active"));

    // 3. 挂载两个插件：一个未声明 telemetry:read，另一个声明 telemetry:read
    const noCapDir = path.join(pluginsDir, "alice.no-telemetry");
    await fs.mkdir(noCapDir, { recursive: true });
    await fs.writeFile(
      path.join(noCapDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "alice.no-telemetry",
        name: "No Telemetry",
        version: "1.0.0",
        description: "无遥测权限",
        engines: { gateway: ">=2.0.0" },
        profile: "data-only",
        capabilities: ["session:read"],
        contributes: {},
      }),
    );

    const hasCapDir = path.join(pluginsDir, "alice.has-telemetry");
    await fs.mkdir(hasCapDir, { recursive: true });
    await fs.writeFile(
      path.join(hasCapDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "alice.has-telemetry",
        name: "Has Telemetry",
        version: "1.0.0",
        description: "具备遥测权限",
        engines: { gateway: ">=2.0.0" },
        profile: "data-only",
        capabilities: ["telemetry:read", "session:read"],
        contributes: {},
      }),
    );

    const manager = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsTargetDir: skillsDir,
      gatewayVersion: "2.0.7",
    });
    const rpc = new UserPluginRpcService({
      manager,
      telemetry,
      sessions: {
        listSessions: async () => ({
          items: mockSessions.filter(s => s.internalOrigin !== "botgroup").map((s) => telemetry.buildSanitizedSessionInfo(s)),
        }),
        getMessages: async () => [],
        createSession: async () => ({ sessionId: "s" }),
        sendMessage: async () => ({ messageId: "m" }),
      },
    });
    const route = new UserPluginRouteService(manager, rpc);
    await manager.initialize();
    await manager.enablePlugin("alice.no-telemetry", { confirmPermissions: true });
    await manager.enablePlugin("alice.has-telemetry", { confirmPermissions: true });

    for (const [plugin, status] of [["alice.no-telemetry",403],["alice.has-telemetry",200]] as const) {
      const recent = await route.handle({ method: "POST", pathname: "/user-plugins/" + plugin + "/rpc",
        body: { method: "telemetry.getRecentRequests", params: { sourceType: "memory", onlyFailover: true } } });
      assert.equal(recent?.statusCode, status);
      if (status === 200) assert.deepEqual((recent?.body.data as { items: unknown[] }).items, []);
    }

    // 未授权调用 telemetry.getLive 必须 403 PERMISSION_DENIED
    const denied = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.no-telemetry/rpc",
      body: { method: "telemetry.getLive", params: {} },
    });
    assert.equal(denied?.statusCode, 403);
    assert.equal(denied?.body.error, "PERMISSION_DENIED");

    // 4. 授权调用 telemetry.getLive / getSummary / getQuotas 并严格核对零敏感路径与零邮箱泄露
    const liveRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.has-telemetry/rpc",
      body: { method: "telemetry.getLive", params: { limit: 99 } },
    });
    assert.equal(liveRes?.statusCode, 200);
    const liveRaw = JSON.stringify(liveRes?.body.data);
    assert.equal(liveRaw.includes("/home/secret-user"), false, "telemetry.getLive 不得暴露绝对路径");
    assert.equal(liveRaw.includes("secret.user@example.com"), false);
    const liveData = liveRes?.body.data as {
      liveTps: number;
      peakTps: number;
      activeCostUsd: number;
      sessions: Array<{ workspaceName: string; providerName: string; model?: string; sparkline: number[]; usage: { total: number } }>;
    };
    assert.ok(liveData.liveTps > 0);
    assert.ok(liveData.peakTps > 0);
    assert.equal(liveData.sessions[0]?.workspaceName, "private-project");
    assert.equal(liveData.sessions[0]?.providerName, "Codex 主力源");
    assert.equal(liveData.sessions[0]?.model, "gpt-5");
    assert.equal(liveData.sessions[0]?.sparkline.length, 30);
    assert.equal(liveData.sessions[0]?.usage.total, 1500);

    const summaryRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.has-telemetry/rpc",
      body: { method: "telemetry.getSummary", params: { period: "7d" } },
    });
    assert.equal(summaryRes?.statusCode, 200);
    assert.equal(JSON.stringify(summaryRes?.body.data).includes("/home/secret-user"), false);

    const quotasRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.has-telemetry/rpc",
      body: { method: "telemetry.getQuotas", params: {} },
    });
    assert.equal(quotasRes?.statusCode, 200);
    const quotasRaw = JSON.stringify(quotasRes?.body.data);
    assert.equal(quotasRaw.includes("secret.user@example.com"), false, "telemetry.getQuotas 严禁暴露完整邮箱");
    const quotaItems = (quotasRes?.body.data as { items: Array<{ accountLabel?: string; windows?: Array<{ usedPercent: number }> }> }).items;
    assert.equal(quotaItems[0]?.windows?.[0]?.usedPercent, 32);
    assert.equal(quotaItems[0]?.accountLabel, "se***");
  });
});

test("6 大插件插入点、location 兼容映射、安全本地 Logo 转码与 uiOverrides 持久化/越界拦截", async () => {
  await withTempEnv(async ({ root, pluginsDir, stateDir, skillsDir }) => {
    // 1. 准备合规插件目录：包含 6 种面板插入点、legacy location、allowPlacements 及有效 PNG/SVG Logo
    const validId = "alice.placement-demo";
    const validDir = path.join(pluginsDir, validId);
    await fs.mkdir(path.join(validDir, "panels"), { recursive: true });
    await fs.mkdir(path.join(validDir, "assets"), { recursive: true });
    await fs.writeFile(path.join(validDir, "panels", "main.html"), "<div>ok</div>", "utf8");
    const validSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';
    await fs.writeFile(path.join(validDir, "assets", "icon.svg"), validSvg, "utf8");
    // 最小合法 PNG 文件头 (89 50 4E 47 0D 0A 1A 0A) + 占位内容
    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    await fs.writeFile(path.join(validDir, "assets", "badge.png"), validPng);

    // 外部逃逸文件（供 symlink 逃逸测试）
    const outsideSecret = path.join(root, "secret.svg");
    await fs.writeFile(outsideSecret, validSvg, "utf8");

    await fs.writeFile(
      path.join(validDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: validId,
        name: "插入点测试插件",
        version: "1.0.0",
        description: "覆盖 6 大插槽、安全 Logo 与展示覆盖配置",
        engines: { gateway: ">=2.0.0" },
        profile: "sandboxed-ui",
        capabilities: [],
        contributes: {
          panels: [
            {
              id: "main",
              title: "主面板",
              entry: "panels/main.html",
              placement: "status.bar",
              allowedPlacements: ["status.bar", "sidebar.footer", "workspace.header"],
              openMode: "popover",
              displayMode: "icon-only",
              logo: "assets/icon.svg",
            },
            {
              id: "legacy-modal",
              title: "旧版弹窗",
              entry: "panels/main.html",
              location: "modal",
            },
            {
              id: "legacy-page",
              title: "旧版页面",
              entry: "panels/main.html",
              location: "page",
            },
            {
              id: "composer-slot",
              title: "输入栏工具",
              entry: "panels/main.html",
              placement: "composer.toolbar",
              openMode: "drawer",
            },
          ],
          messageActions: [
            {
              id: "msg-btn",
              title: "引用摘要",
              appliesTo: ["assistant"],
              handler: "panel:main",
              placement: "message.actions",
              displayMode: "icon-only",
              logo: "assets/badge.png",
            },
          ],
        },
      }),
      "utf8",
    );

    // 2. 准备带各种违规 Logo 的插件（超限 / 外链 / 伪造 MIME / symlink 越界）：必须平滑降级，绝不整包判 invalid_manifest
    const degradeId = "alice.logo-degrade";
    const degradeDir = path.join(pluginsDir, degradeId);
    await fs.mkdir(path.join(degradeDir, "panels"), { recursive: true });
    await fs.mkdir(path.join(degradeDir, "assets"), { recursive: true });
    await fs.writeFile(path.join(degradeDir, "panels", "p.html"), "<div>p</div>", "utf8");
    await fs.writeFile(path.join(degradeDir, "assets", "oversize.png"), Buffer.concat([validPng, Buffer.alloc(PLUGIN_LOGO_MAX_BYTES + 16)]));
    await fs.writeFile(path.join(degradeDir, "assets", "forged.png"), "<html>not-a-png</html>", "utf8");
    await fs.symlink(outsideSecret, path.join(degradeDir, "assets", "escape.svg"));

    await fs.writeFile(
      path.join(degradeDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: degradeId,
        name: "Logo 降级测试",
        version: "1.0.0",
        description: "覆盖非法/超限/越界 Logo 平滑降级",
        engines: { gateway: ">=2.0.0" },
        profile: "sandboxed-ui",
        capabilities: [],
        contributes: {
          panels: [
            { id: "p-url", title: "外链", entry: "panels/p.html", placement: "workspace.header", logo: "https://evil.example.com/a.png" },
            { id: "p-big", title: "超大", entry: "panels/p.html", placement: "sidebar.nav", logo: "assets/oversize.png" },
            { id: "p-fake", title: "伪造", entry: "panels/p.html", placement: "sidebar.footer", logo: "assets/forged.png" },
            { id: "p-sym", title: "逃逸", entry: "panels/p.html", placement: "status.bar", logo: "assets/escape.svg" },
          ],
        },
      }),
      "utf8",
    );

    // 校验清单解析与兼容映射
    assert.deepEqual([...PLUGIN_PLACEMENT_IDS], [
      "workspace.header",
      "sidebar.nav",
      "sidebar.footer",
      "composer.toolbar",
      "message.actions",
      "status.bar",
    ]);
    const degradedParsed = await loadPluginManifestFromDir(degradeDir);
    assert.equal(
      degradedParsed.ok,
      true,
      `违规 Logo 必须降级省略，不能整包判 invalid_manifest: ${!degradedParsed.ok ? degradedParsed.error : ""}`,
    );
    if (!degradedParsed.ok) throw new Error(degradedParsed.error);
    assert.equal(degradedParsed.manifest.panels.length, 4);
    for (const panel of degradedParsed.manifest.panels) {
      assert.equal(panel.logoDataUri, undefined, `违规 logo (${panel.id}) 应被降级省略`);
    }

    const manager = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsTargetDir: skillsDir,
      gatewayVersion: "2.0.7",
    });
    await manager.initialize();
    await manager.enablePlugin(validId, { confirmPermissions: true });
    await manager.enablePlugin(degradeId, { confirmPermissions: true });
    const route = new UserPluginRouteService(manager);

    const demoPlugin = manager.getPlugin(validId);
    assert.ok(demoPlugin, "合规插件应成功加载");
    assert.equal(demoPlugin.status, "ok", demoPlugin.lastError ?? demoPlugin.error ?? "");
    assert.equal(demoPlugin.enabled, true);
    assert.equal(demoPlugin.needsPermissionConfirm, false);

    // 验证 panels 映射与 logoDataUri 编码
    const mainPanel = demoPlugin.capabilities.panels.find((p) => p.id === "main");
    assert.equal(mainPanel?.placement, "status.bar");
    assert.equal(mainPanel?.openMode, "popover");
    assert.equal(mainPanel?.displayMode, "icon-only");
    assert.deepEqual(mainPanel?.allowedPlacements, ["status.bar", "sidebar.footer", "workspace.header"]);
    assert.ok(mainPanel?.logoDataUri?.startsWith("data:image/svg+xml;base64,"));

    const modalPanel = demoPlugin.capabilities.panels.find((p) => p.id === "legacy-modal");
    assert.equal(modalPanel?.placement, "workspace.header");
    assert.equal(modalPanel?.openMode, "modal");

    const pagePanel = demoPlugin.capabilities.panels.find((p) => p.id === "legacy-page");
    assert.equal(pagePanel?.placement, "sidebar.nav");
    assert.equal(pagePanel?.openMode, "page");

    const msgAction = demoPlugin.capabilities.messageActions[0];
    assert.equal(msgAction?.placement, "message.actions");
    assert.equal(msgAction?.displayMode, "icon-only");
    assert.ok(msgAction?.logoDataUri?.startsWith("data:image/png;base64,"));

    // 验证降级插件未被判 invalid_manifest
    const degradedPlugin = manager.getPlugin(degradeId);
    assert.ok(degradedPlugin);
    assert.equal(degradedPlugin.status, "ok");
    assert.equal(degradedPlugin.capabilities.panels.every((p) => p.logoDataUri === undefined), true);

    // 3. 验证 uiOverrides 更新、allowedPlacements 越界 400 拦截、不触发二次授权、重启与 rescan 持久化保留
    const badRes = await route.handle({
      method: "PUT",
      pathname: `/user-plugins/${encodeURIComponent(validId)}/settings`,
      body: {
        values: {},
        uiOverrides: {
          main: { placement: "composer.toolbar" }, // 不在 allowedPlacements 中
        },
      },
    });
    assert.equal(badRes?.statusCode, 400);
    assert.equal(badRes?.body.error, "plugin_ui_override_invalid");

    const okRes = await route.handle({
      method: "PUT",
      pathname: `/user-plugins/${encodeURIComponent(validId)}/settings`,
      body: {
        values: {},
        uiOverrides: {
          main: {
            placement: "sidebar.footer",
            openMode: "drawer",
            displayMode: "icon-label",
          },
          "composer-slot": {
            placement: "hidden",
          },
          "action:msg-btn": {
            placement: "hidden",
          },
        },
      },
    });
    assert.equal(okRes?.statusCode, 200);
    const updated = manager.getPlugin(validId);
    assert.equal(updated?.needsPermissionConfirm, false, "调整展示位置不得触发权限重确认");
    assert.deepEqual(updated?.uiOverrides, {
      main: {
        placement: "sidebar.footer",
        openMode: "drawer",
        displayMode: "icon-label",
      },
      "composer-slot": {
        placement: "hidden",
      },
      "action:msg-btn": {
        placement: "hidden",
      },
    });

    // 重启 Manager 实例后 uiOverrides 仍然完整保留
    const manager2 = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsTargetDir: skillsDir,
      gatewayVersion: "2.0.7",
    });
    await manager2.initialize();
    await manager2.rescan();
    const reloaded = manager2.getPlugin(validId);
    assert.deepEqual(reloaded?.uiOverrides, updated?.uiOverrides);

    // 传空对象可清空 uiOverrides
    const route2 = new UserPluginRouteService(manager2);
    const clearRes = await route2.handle({
      method: "PUT",
      pathname: `/user-plugins/${encodeURIComponent(validId)}/settings`,
      body: { values: {}, uiOverrides: {} },
    });
    assert.equal(clearRes?.statusCode, 200);
    assert.equal(manager2.getPlugin(validId)?.uiOverrides, undefined);
  });
});

test("telemetry.getLive 聚合会话/智能体/协作群/定时任务、过滤 heartbeat 与 sourceTypes 筛选及路径脱敏", async () => {
  await withTempEnv(async ({ pluginsDir, stateDir, skillsDir }) => {
    const nowMs = Date.UTC(2026, 11, 9, 5, 10, 0);
    const tokenStore = new SessionTokenUsageStore();

    const makeSession = (
      id: string,
      overrides: Partial<RemoteSession> = {},
    ): RemoteSession =>
      ({
        id,
        title: `会话 ${id}`,
        provider: "codex",
        providerConfigId: "p-codex",
        modelOverride: "gpt-5",
        workspacePath: "/home/secret-user/workspaces/demo-repo",
        status: "running",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs - 60_000).toISOString(),
        lastUpdatedAt: new Date(nowMs).toISOString(),
        ...overrides,
      }) as unknown as RemoteSession;

    const mockSessions: RemoteSession[] = [
      makeSession("s-user", {
        title: "检查 /home/secret-user/workspaces/demo-repo/src/app.ts 问题 secret.user@example.com",
      }),
      makeSession("s-taskbot", {
        internalOrigin: "taskbot",
        title: "[智能体] 巡检小助理 · 分析日志",
        lastUpdatedAt: new Date(nowMs - 1000).toISOString(),
      }),
      makeSession("s-botgroup", {
        internalOrigin: "botgroup",
        title: "[群协作] 产品设计专家群 · 讨论Token监控",
        lastUpdatedAt: new Date(nowMs - 2000).toISOString(),
      }),
      makeSession("s-schedule", {
        internalOrigin: "schedule",
        title: "每日构建巡检任务",
        lastUpdatedAt: new Date(nowMs - 3000).toISOString(),
      }),
      makeSession("s-heartbeat", {
        internalOrigin: "heartbeat",
        title: "[主动巡检] 后台心跳",
      }),
      makeSession("s-legacy-patrol", {
        title: "[主动巡检] 旧版巡检",
      }),
      makeSession("s-hidden", {
        hiddenAt: new Date(nowMs - 5000).toISOString(),
        title: "已隐藏的普通会话",
      }),
    ];

    // 追加 60 个普通会话，总有效数 = 4 + 60 = 64，用于验证 default=30 / max=60 上限
    for (let i = 1; i <= 60; i += 1) {
      mockSessions.push(
        makeSession(`s-extra-${i}`, {
          status: "stopped",
          lastUpdatedAt: new Date(nowMs - (i + 10) * 1000).toISOString(),
        }),
      );
    }

    for (const sid of ["s-user", "s-taskbot", "s-botgroup", "s-schedule", "s-heartbeat"]) {
      tokenStore.upsertSession(sid, {
        totalTokens: 1000,
        totalInputTokens: 700,
        totalCachedInputTokens: 200,
        totalOutputTokens: 300,
        totalReasoningOutputTokens: 0,
        lastTokens: 1000,
        lastInputTokens: 700,
        lastCachedInputTokens: 200,
        lastOutputTokens: 300,
        lastReasoningOutputTokens: 0,
        lastEventTokens: 1000,
        modelContextWindow: 200_000,
        updatedAt: new Date(nowMs).toISOString(),
        isDeltaMode: false,
      });
    }

    const telemetry = new PluginTelemetryService({
      now: () => nowMs,
      listSessions: () => mockSessions,
      getSessionSubagents: id => id === "s-botgroup" ? [{
        id: "private-child", name: "助手", status: "running", updatedAt: new Date(nowMs).toISOString(),
      }] : [],
      getTokenUsage: (sid) => tokenStore.getSession(sid),
      getTokenUsageSnapshot: () => tokenStore.toSnapshot(),
      getProviders: () => [
        {
          id: "p-codex",
          type: "codex",
          displayName: "Codex 主力源",
          enabled: true,
          models: ["gpt-5"],
          order: 1,
          updatedAt: new Date(nowMs).toISOString(),
        } as never,
      ],
      getUsageLedgerSnapshot: () => ({ version: 1, sessions: {}, lightweight: [] } as never),
      getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
    });

    const groupId = groupTelemetryId("s-botgroup");
    const resolveMeta = (id: string) => ({ publicSessionId: id === "s-botgroup" ? groupId : id });
    // 注入实时事件以验证 sourceTypes 过滤时 recentEvents 也联动筛选
    for (const sid of ["s-user", "s-taskbot", "s-botgroup"]) {
      telemetry.tracker.observeServerMessage(
        {
          type: "session-output",
          sessionId: sid,
          timestamp: new Date(nowMs).toISOString(),
          payload: {
            sessionId: sid,
            stream: "stdout",
            eventType: "turn/completed",
            rawText: "",
            jsonPayload: {
              tokenUsage: {
                mode: "delta",
                turnUsage: { totalTokens: 50, inputTokens: 0, cachedInputTokens: 0, outputTokens: 50, reasoningOutputTokens: 0 },
              },
            },
          },
        } as never,
        resolveMeta,
        nowMs,
      );
    }

    // 1. 默认聚合：default limit = 30，排除隐藏和 heartbeat 会话
    const defaultLive = telemetry.getLive();
    assert.equal(defaultLive.sessions.length, 30, "LIVE_DEFAULT_LIMIT 应为 30");
    assert.equal(defaultLive.sessions.some((s) => s.id === "s-heartbeat"), false);
    assert.equal(defaultLive.sessions.some((s) => s.id === "s-legacy-patrol"), false);
    assert.equal(defaultLive.sessions.some((s) => s.id === "s-hidden"), false);

    const userRow = defaultLive.sessions.find((s) => s.id === "s-user");
    const taskbotRow = defaultLive.sessions.find((s) => s.id === "s-taskbot");
    const botgroupRow = defaultLive.sessions.find((s) => s.id === groupId);
    const scheduleRow = defaultLive.sessions.find((s) => s.id === "s-schedule");

    assert.equal(userRow?.sourceType, "session");
    assert.equal(userRow?.sourceLabel, "会话");
    assert.equal(userRow?.title.includes("/home/secret-user"), false, "标题严禁泄露宿主机绝对路径");
    assert.equal(userRow?.title.includes("app.ts"), true);
    assert.equal(userRow?.title.includes("secret.user@example.com"), false, "标题严禁泄露完整邮箱");
    assert.equal(userRow?.title.includes("se***"), true);
    assert.equal(userRow?.workspaceName, "demo-repo");

    assert.equal(taskbotRow?.sourceType, "taskbot");
    assert.equal(taskbotRow?.sourceLabel, "巡检小助理");
    assert.match(botgroupRow?.subagents?.[0]?.id ?? "", /^botgroup-sub:[a-f0-9]{16}$/);
    assert.doesNotMatch(JSON.stringify(defaultLive), /private-child|s-botgroup/);
    assert.equal(botgroupRow?.title, "[群协作] 产品设计专家群 · 讨论Token监控");
    assert.equal(defaultLive.recentEvents.some(e => e.sessionId === "s-botgroup"), false);
    assert.equal(scheduleRow?.sourceType, "schedule");
    assert.equal(scheduleRow?.sourceLabel, "定时任务");

    // buildSanitizedSessionInfo 与 getLive 字段保持一致
    const builtBotgroup = telemetry.buildSanitizedSessionInfo(mockSessions[2]!, nowMs);
    assert.equal(builtBotgroup.sourceType, "botgroup");
    assert.equal(builtBotgroup.sourceLabel, "协作群");

    assert.match(groupId, /^botgroup:[a-f0-9]{16}$/);
    for (const title of ["群原文秘密", "[群聊] 研发群\n群原文秘密", "[群协作] 群原文秘密"]) {
      const row = telemetry.buildSanitizedSessionInfo({ ...mockSessions[2]!, title, prompt: title + " 更多" });
      assert.equal(row.title, "协作群会话");
      assert.doesNotMatch(JSON.stringify(row), /群原文秘密|s-botgroup/);
    }
    for (const frame of [
      { type: "session-output", payload: { eventType: "item/agentMessage/delta", chunk: "群原文秘密".repeat(20) } },
      { type: "session-status", payload: { status: "completed" } },
    ]) {
      const push = telemetry.tracker.observeServerMessage({
        ...frame, sessionId: "s-botgroup", timestamp: new Date(nowMs + 1000).toISOString(),
      } as never, resolveMeta);
      assert.equal(push?.sessionId, groupId);
      assert.doesNotMatch(JSON.stringify(push), /群原文秘密|s-botgroup/);
    }

    // 2. limit 最大钳位至 60
    const maxLive = telemetry.getLive({ limit: 999 });
    assert.equal(maxLive.sessions.length, 60, "LIVE_MAX_LIMIT 应为 60");

    // 3. 通过 RPC 参数透传 sourceTypes: ["taskbot", "botgroup"] 筛选
    const pluginDir = path.join(pluginsDir, "alice.token-pulse-test");
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(
      path.join(pluginDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "alice.token-pulse-test",
        name: "Token Pulse Test",
        version: "1.0.0",
        description: "测试 sourceTypes 透传",
        engines: { gateway: ">=2.0.0" },
        profile: "data-only",
        capabilities: ["telemetry:read"],
        contributes: {},
      }),
    );

    const manager = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsTargetDir: skillsDir,
      gatewayVersion: "2.0.7",
    });
    const rpc = new UserPluginRpcService({ manager, telemetry });
    const route = new UserPluginRouteService(manager, rpc);
    await manager.initialize();
    await manager.enablePlugin("alice.token-pulse-test", { confirmPermissions: true });

    const filteredRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.token-pulse-test/rpc",
      body: {
        method: "telemetry.getLive",
        params: {
          limit: 50,
          sourceTypes: ["taskbot", "botgroup", "unknown_ignored"],
        },
      },
    });
    assert.equal(filteredRes?.statusCode, 200);
    const filteredRaw = JSON.stringify(filteredRes?.body.data);
    assert.equal(filteredRaw.includes("/home/secret-user"), false);
    assert.equal(filteredRaw.includes("secret.user@example.com"), false);
    const filteredData = filteredRes?.body.data as {
      sessions: Array<{ id: string; sourceType: string }>;
      recentEvents: Array<{ sessionId: string }>;
      activeTokens: { total: number };
    };
    assert.deepEqual(
      filteredData.sessions.map((s) => s.id),
      ["s-taskbot", groupId],
    );
    assert.equal(filteredData.activeTokens.total, 2000, "筛选来源后 activeTokens 应仅统计命中集合");
    assert.deepEqual(
      filteredData.recentEvents.map((e) => e.sessionId),
      ["s-taskbot", groupId],
    );
  });
});

test("重启或历史会话无内存速率样本时，telemetry.getLive 与 buildSanitizedSessionInfo 使用持久化 lastTurnSpeedTps 静态兜底", async () => {
  const nowMs = Date.UTC(2026, 11, 9, 5, 35, 0);
  const tokenStore = new SessionTokenUsageStore();
  tokenStore.upsertSession("s-history-tps", {
    totalTokens: 2000,
    totalInputTokens: 1500,
    totalCachedInputTokens: 0,
    totalOutputTokens: 500,
    totalReasoningOutputTokens: 0,
    lastTokens: 2000,
    lastInputTokens: 1500,
    lastCachedInputTokens: 0,
    lastOutputTokens: 500,
    lastReasoningOutputTokens: 0,
    lastEventTokens: 2000,
    modelContextWindow: 200_000,
    updatedAt: new Date(nowMs - 300_000).toISOString(),
    isDeltaMode: false,
    lastTurnSpeedTps: 48.6,
  });
  tokenStore.upsertSession("s-running-restarted", {
    totalTokens: 1200,
    totalInputTokens: 900,
    totalCachedInputTokens: 0,
    totalOutputTokens: 300,
    totalReasoningOutputTokens: 0,
    lastTokens: 1200,
    lastInputTokens: 900,
    lastCachedInputTokens: 0,
    lastOutputTokens: 300,
    lastReasoningOutputTokens: 0,
    lastEventTokens: 1200,
    modelContextWindow: 200_000,
    updatedAt: new Date(nowMs - 120_000).toISOString(),
    isDeltaMode: false,
    lastTurnSpeedTps: 55.2,
  });

  const sessions: RemoteSession[] = [
    {
      id: "s-running-restarted",
      title: "重启恢复的运行中会话",
      provider: "codex",
      providerConfigId: "p-codex",
      workspacePath: "/home/dev/proj-a",
      status: "running",
      permissionMode: "ask",
      pid: null,
      createdAt: new Date(nowMs - 180_000).toISOString(),
      lastUpdatedAt: new Date(nowMs - 120_000).toISOString(),
    } as unknown as RemoteSession,
    {
      id: "s-history-tps",
      title: "历史已完成会话",
      provider: "codex",
      providerConfigId: "p-codex",
      workspacePath: "/home/dev/proj-b",
      status: "stopped",
      permissionMode: "ask",
      pid: null,
      createdAt: new Date(nowMs - 600_000).toISOString(),
      lastUpdatedAt: new Date(nowMs - 300_000).toISOString(),
    } as unknown as RemoteSession,
  ];

  const telemetry = new PluginTelemetryService({
    now: () => nowMs,
    listSessions: () => sessions,
    getTokenUsage: (sid) => tokenStore.getSession(sid),
    getTokenUsageSnapshot: () => tokenStore.toSnapshot(),
    getProviders: () => [
      {
        id: "p-codex",
        type: "codex",
        displayName: "Codex 主力源",
        enabled: true,
        models: ["gpt-5"],
        order: 1,
        updatedAt: new Date(nowMs).toISOString(),
      } as never,
    ],
    getUsageLedgerSnapshot: () => ({ version: 1, sessions: {}, lightweight: [] } as never),
    getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
  });

  // 1. sessions.list 共用 buildSanitizedSessionInfo：即使内存 tracker 完全为空也返回静态兜底 avgTps 与 lastTurnSpeedTps
  const listRow = telemetry.buildSanitizedSessionInfo(sessions[1]!, nowMs);
  assert.equal(listRow.currentTps, 0);
  assert.equal(listRow.avgTps, 48.6);
  assert.equal(listRow.lastTurnSpeedTps, 48.6);

  // 2. telemetry.getLive：历史已停止会话保留单行静态速率兜底，运行中恢复会话参与全局 avgTps 且不虚报 liveTps
  const live = telemetry.getLive();
  assert.equal(live.liveTps, 0);
  assert.equal(live.avgTps, 55.2);
  const runningRow = live.sessions.find((s) => s.id === "s-running-restarted");
  const historyRow = live.sessions.find((s) => s.id === "s-history-tps");
  assert.equal(runningRow?.avgTps, 55.2);
  assert.equal(runningRow?.lastTurnSpeedTps, 55.2);
  assert.equal(historyRow?.avgTps, 48.6);
  assert.equal(historyRow?.lastTurnSpeedTps, 48.6);
});

test("重启首包历史累计不倒灌：total 模式首次观测已有会话仅校准基线不写入 1 秒速率桶", () => {
  const nowMs = Date.UTC(2026, 11, 9, 6, 0, 0);
  const tokenStore = new SessionTokenUsageStore();
  tokenStore.upsertSession("s-restarted-cum", {
    totalTokens: 120_000,
    totalInputTokens: 72_511,
    totalCachedInputTokens: 50_000,
    totalOutputTokens: 42_000,
    totalReasoningOutputTokens: 5_489,
    lastTokens: 120_000,
    lastInputTokens: 72_511,
    lastCachedInputTokens: 50_000,
    lastOutputTokens: 42_000,
    lastReasoningOutputTokens: 5_489,
    lastEventTokens: 120_000,
    modelContextWindow: 200_000,
    updatedAt: new Date(nowMs - 30_000).toISOString(),
    isDeltaMode: false,
    lastTurnSpeedTps: 68.5,
  });

  const sessions: RemoteSession[] = [
    {
      id: "s-restarted-cum",
      title: "重启恢复的累计会话",
      provider: "codex",
      providerConfigId: "p-codex",
      workspacePath: "/home/dev/proj-cum",
      status: "running",
      permissionMode: "ask",
      pid: null,
      createdAt: new Date(nowMs - 300_000).toISOString(),
      lastUpdatedAt: new Date(nowMs).toISOString(),
    } as unknown as RemoteSession,
    {
      id: "s-unseeded-cum",
      title: "无持久化基线的已有会话",
      provider: "codex",
      providerConfigId: "p-codex",
      workspacePath: "/home/dev/proj-unseeded",
      status: "running",
      permissionMode: "ask",
      pid: null,
      createdAt: new Date(nowMs - 300_000).toISOString(),
      lastUpdatedAt: new Date(nowMs).toISOString(),
    } as unknown as RemoteSession,
  ];

  const telemetry = new PluginTelemetryService({
    now: () => nowMs + 1_000,
    listSessions: () => sessions,
    getTokenUsage: (sid) => tokenStore.getSession(sid),
    getTokenUsageSnapshot: () => tokenStore.toSnapshot(),
    getProviders: () => [
      {
        id: "p-codex",
        type: "codex",
        displayName: "Codex 主力源",
        enabled: true,
        models: ["gpt-5"],
        order: 1,
        updatedAt: new Date(nowMs).toISOString(),
      } as never,
    ],
    getUsageLedgerSnapshot: () => ({ version: 1, sessions: {}, lightweight: [] } as never),
    getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
  });

  // 1. 有持久化基线：首包携带历史累计 47,489 tokens，deltaOut 应为 0（不倒灌进 1 秒桶）
  const firstSeeded = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-restarted-cum",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-restarted-cum",
        stream: "stdout",
        eventType: "thread/tokenUsage/updated",
        rawText: "",
        jsonPayload: {
          tokenUsage: {
            total: { totalTokens: 120_000, inputTokens: 72_511, cachedInputTokens: 50_000, outputTokens: 42_000, reasoningOutputTokens: 5_489 },
          },
        },
      },
    } as never,
    undefined,
    nowMs,
  );
  assert.equal(firstSeeded?.deltaOutputTokens ?? 0, 0);
  assert.equal(telemetry.tracker.computeSessionMetrics("s-restarted-cum", nowMs).peakTps, 0);

  // 后续真实新增 +90 tokens，仅计算新增的 90
  const secondSeeded = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-restarted-cum",
      timestamp: new Date(nowMs + 1_000).toISOString(),
      payload: {
        sessionId: "s-restarted-cum",
        stream: "stdout",
        eventType: "thread/tokenUsage/updated",
        rawText: "",
        jsonPayload: {
          tokenUsage: {
            total: { totalTokens: 120_090, inputTokens: 72_511, cachedInputTokens: 50_000, outputTokens: 42_090, reasoningOutputTokens: 5_489 },
          },
        },
      },
    } as never,
    undefined,
    nowMs + 1_000,
  );
  assert.equal(secondSeeded?.deltaOutputTokens, 90);
  assert.equal(telemetry.tracker.computeSessionMetrics("s-restarted-cum", nowMs + 1_000).peakTps, 90);

  // 2. 无持久化基线且未经历 session-started：首包 30,000 tokens 仅校准基线（返回 undefined，不入桶）
  const firstUnseeded = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-unseeded-cum",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-unseeded-cum",
        stream: "stdout",
        eventType: "thread/tokenUsage/updated",
        rawText: "",
        jsonPayload: {
          tokenUsage: {
            total: { totalTokens: 80_000, inputTokens: 50_000, cachedInputTokens: 0, outputTokens: 30_000, reasoningOutputTokens: 0 },
          },
        },
      },
    } as never,
    undefined,
    nowMs,
  );
  assert.equal(firstUnseeded, undefined);
  assert.equal(telemetry.tracker.computeSessionMetrics("s-unseeded-cum", nowMs).peakTps, 0);

  const secondUnseeded = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-unseeded-cum",
      timestamp: new Date(nowMs + 1_000).toISOString(),
      payload: {
        sessionId: "s-unseeded-cum",
        stream: "stdout",
        eventType: "thread/tokenUsage/updated",
        rawText: "",
        jsonPayload: {
          tokenUsage: {
            total: { totalTokens: 80_075, inputTokens: 50_000, cachedInputTokens: 0, outputTokens: 30_075, reasoningOutputTokens: 0 },
          },
        },
      },
    } as never,
    undefined,
    nowMs + 1_000,
  );
  assert.equal(secondUnseeded?.deltaOutputTokens, 75);

  const live = telemetry.getLive();
  assert.ok(live.peakTps <= 90, `peakTps 不得倒灌虚高，实际: ${live.peakTps}`);
  assert.ok(live.avgTps <= 90, `avgTps 不得倒灌虚高，实际: ${live.avgTps}`);
});

test("整轮结算不虚高：携带 turnSpeed 整轮大增量按真实耗时分摊，无耗时超大脉冲不污染 1 秒桶", () => {
  const nowMs = Date.UTC(2026, 11, 9, 6, 5, 0);
  const tokenStore = new SessionTokenUsageStore();
  const sessions: RemoteSession[] = [
    {
      id: "s-acp-turn",
      title: "[群协作] 产品设计 · 资深前端",
      provider: "antigravity",
      providerConfigId: "p-ag",
      workspacePath: "/home/dev/proj-acp",
      status: "running",
      permissionMode: "ask",
      pid: null,
      createdAt: new Date(nowMs - 520_000).toISOString(),
      lastUpdatedAt: new Date(nowMs).toISOString(),
    } as unknown as RemoteSession,
    {
      id: "s-pulse-no-timing",
      title: "无耗时大脉冲会话",
      provider: "codex",
      providerConfigId: "p-ag",
      workspacePath: "/home/dev/proj-pulse",
      status: "running",
      permissionMode: "ask",
      pid: null,
      createdAt: new Date(nowMs - 60_000).toISOString(),
      lastUpdatedAt: new Date(nowMs).toISOString(),
    } as unknown as RemoteSession,
  ];

  const telemetry = new PluginTelemetryService({
    now: () => nowMs,
    listSessions: () => sessions,
    getTokenUsage: (sid) => tokenStore.getSession(sid),
    getTokenUsageSnapshot: () => tokenStore.toSnapshot(),
    getProviders: () => [
      {
        id: "p-ag",
        type: "antigravity",
        displayName: "Antigravity",
        enabled: true,
        models: ["claude-sonnet-4.6"],
        order: 1,
        updatedAt: new Date(nowMs).toISOString(),
      } as never,
    ],
    getUsageLedgerSnapshot: () => ({ version: 1, sessions: {}, lightweight: [] } as never),
    getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
  });

  // 1. ACP/Claude Code 整轮结束一次性上报 47,489 tokens，真实耗时 500s、速率 95.0 t/s
  const acpEvent = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-acp-turn",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-acp-turn",
        stream: "stdout",
        eventType: "thread/tokenUsage/updated",
        rawText: "",
        jsonPayload: {
          sourceProtocol: "acp",
          sourceProvider: "antigravity",
          tokenUsage: {
            mode: "delta",
            turnUsage: {
              totalTokens: 3_490_000,
              inputTokens: 3_442_511,
              cachedInputTokens: 3_100_000,
              outputTokens: 42_000,
              reasoningOutputTokens: 5_489,
            },
            turnSpeed: {
              tokensPerSecond: 95,
              outputTokens: 42_000,
              generationMs: 500_000,
            },
          },
        },
      },
    } as never,
    undefined,
    nowMs,
  );
  assert.equal(acpEvent?.peakTps, 95);
  assert.equal(acpEvent?.avgTps, 95);
  assert.equal(acpEvent?.currentTps, 95);

  // 2. 缺失 turnSpeed 且无耗时跨度的单条 47,489 tokens 脉冲不得写入 1 秒桶
  const pulseEvent = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-pulse-no-timing",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-pulse-no-timing",
        stream: "stdout",
        eventType: "thread/tokenUsage/updated",
        rawText: "",
        jsonPayload: {
          tokenUsage: {
            mode: "delta",
            turnUsage: {
              totalTokens: 60_000,
              inputTokens: 12_511,
              cachedInputTokens: 0,
              outputTokens: 47_489,
              reasoningOutputTokens: 0,
            },
          },
        },
      },
    } as never,
    undefined,
    nowMs,
  );
  assert.equal(pulseEvent?.peakTps, 0);
  assert.equal(pulseEvent?.avgTps, 0);
  assert.equal(pulseEvent?.currentTps, 0);

  const live = telemetry.getLive();
  assert.equal(live.peakTps, 95);
  assert.equal(live.avgTps, 95);
  assert.equal(live.liveTps, 95);
  const acpRow = live.sessions.find((s) => s.id === "s-acp-turn");
  assert.equal(acpRow?.avgTps, 95);
  assert.equal(acpRow?.peakTps, 95);
});

test("流式增量实时估算波动、>=500ms 节流推送、10s 静默归零、回合末真实校准与 60s 峰值滑窗衰减", () => {
  let nowMs = Date.UTC(2026, 11, 9, 8, 10, 0);
  const tokenStore = new SessionTokenUsageStore();
  tokenStore.upsertSession("s-stream", {
    totalTokens: 2000,
    totalInputTokens: 1000,
    totalCachedInputTokens: 0,
    totalOutputTokens: 900,
    totalReasoningOutputTokens: 100,
    lastTokens: 2000,
    lastInputTokens: 1000,
    lastCachedInputTokens: 0,
    lastOutputTokens: 900,
    lastReasoningOutputTokens: 100,
    lastEventTokens: 2000,
    modelContextWindow: 200_000,
    updatedAt: new Date(nowMs - 5_000).toISOString(),
    isDeltaMode: false,
    lastTurnSpeedTps: 40,
  });

  const sessions: RemoteSession[] = [
    {
      id: "s-stream",
      title: "流式遥测测试会话",
      provider: "codex",
      providerConfigId: "p-codex",
      modelOverride: "gpt-5",
      workspacePath: "/home/dev/proj-stream",
      status: "running",
      permissionMode: "ask",
      pid: null,
      createdAt: new Date(nowMs - 30_000).toISOString(),
      lastUpdatedAt: new Date(nowMs).toISOString(),
    } as unknown as RemoteSession,
  ];

  const telemetry = new PluginTelemetryService({
    now: () => nowMs,
    listSessions: () => sessions,
    getTokenUsage: (sid) => tokenStore.getSession(sid),
    getTokenUsageSnapshot: () => tokenStore.toSnapshot(),
    getProviders: () => [
      {
        id: "p-codex",
        type: "codex",
        displayName: "Codex 主力源",
        enabled: true,
        models: ["gpt-5"],
        order: 1,
        updatedAt: new Date(nowMs).toISOString(),
      } as never,
    ],
    getUsageLedgerSnapshot: () => ({ version: 1, sessions: {}, lightweight: [] } as never),
    getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
  });

  const pushedEvents: Array<{ deltaOutputTokens: number; currentTps: number; peakTps: number }> = [];
  telemetry.tracker.onUsageUpdated((ev) => {
    pushedEvents.push({
      deltaOutputTokens: ev.deltaOutputTokens,
      currentTps: ev.currentTps,
      peakTps: ev.peakTps,
    });
  });

  const sendDelta = (
    tsMs: number,
    eventType: "item/agentMessage/delta" | "item/reasoning/textDelta",
    opts: { chunk?: string; delta?: string; text?: string },
  ) =>
    telemetry.tracker.observeServerMessage(
      {
        type: "session-output",
        sessionId: "s-stream",
        timestamp: new Date(tsMs).toISOString(),
        payload: {
          sessionId: "s-stream",
          stream: "stdout",
          eventType,
          chunk: opts.chunk ?? "",
          rawText: "",
          jsonPayload: {
            ...(opts.delta !== undefined ? { delta: opts.delta } : {}),
            ...(opts.text !== undefined ? { text: opts.text } : {}),
          },
        },
      } as never,
      () => ({ model: "gpt-5", provider: "codex" }),
      tsMs,
    );

  // 1. 短英文单字累加器（0.25 * 3 = 0.75 未满 1 不推送；第 4 个凑满 1 推送，且不写 recentEvents）
  assert.equal(sendDelta(nowMs, "item/agentMessage/delta", { chunk: "a" }), undefined);
  assert.equal(sendDelta(nowMs + 50, "item/agentMessage/delta", { chunk: "b" }), undefined);
  assert.equal(sendDelta(nowMs + 100, "item/agentMessage/delta", { chunk: "c" }), undefined);
  const firstPush = sendDelta(nowMs + 150, "item/agentMessage/delta", { chunk: "d" });
  assert.equal(firstPush?.deltaOutputTokens, 1);
  assert.equal(telemetry.tracker.getRecentEvents(10).length, 0, "流式估算不得污染真实账本 recentEvents");

  // 2. <500ms 节流合并；支持 item/reasoning/textDelta 与 jsonPayload.delta/text 兜底；>=500ms 合并推送
  const throttled = sendDelta(nowMs + 300, "item/reasoning/textDelta", {
    delta: "思考中正在分析结构", // 9 中文 * 0.65 = 5.85 -> 5 tok + 余数 0.85
  });
  assert.equal(throttled, undefined, "500ms 节流窗口内不得重复推送");

  const flushed = sendDelta(nowMs + 700, "item/agentMessage/delta", {
    text: "继续输出二十个汉字用于验证实时波动速率效果。", // 22 中文 * 0.65 = 14.3 -> 累加后 15 tok
  });
  assert.ok(flushed && flushed.deltaOutputTokens >= 19, `应合并节流窗口内累计估算增量，实际 ${flushed?.deltaOutputTokens}`);
  assert.ok(flushed.currentTps > 0, "流式过程中 currentTps 必须实时非零波动");

  // 继续在第 2 秒（距离 +700ms 上次推送 >= 500ms）与第 3 秒注入流式内容，验证 currentTps 随速率变化
  nowMs += 1_300;
  const sec2Push = sendDelta(nowMs, "item/agentMessage/delta", {
    chunk: "abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz0123456789", // 72 ASCII -> 18 tok
  });
  assert.ok(sec2Push && sec2Push.currentTps > firstPush!.currentTps, "流式增量增大后 currentTps 应实时抬升");

  // 单条超大异常 chunk 应被封顶（<= 400 tokens），且不导致爆表峰值
  nowMs += 1_000;
  const giantPush = sendDelta(nowMs, "item/agentMessage/delta", {
    chunk: "测".repeat(2000),
  });
  assert.ok(giantPush && giantPush.deltaOutputTokens <= 400, `单条异常 chunk 估算应封顶 <= 400，实际 ${giantPush?.deltaOutputTokens}`);
  assert.equal(telemetry.tracker.computeSessionMetrics("s-stream", nowMs).peakTps <= 401, true);

  // 3. 回合末收到真实 thread/tokenUsage/updated 时校准覆盖并清空估算累加器（严禁双重计数、不改写 prevCumulativeOut 基线）
  nowMs += 1_000;
  const calibrated = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-stream",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-stream",
        stream: "stdout",
        eventType: "thread/tokenUsage/updated",
        rawText: "",
        jsonPayload: {
          tokenUsage: {
            total: {
              totalTokens: 2180,
              inputTokens: 1000,
              cachedInputTokens: 0,
              outputTokens: 1080,
              reasoningOutputTokens: 100,
            },
            turnSpeed: {
              tokensPerSecond: 60,
              outputTokens: 180,
              generationMs: 3000,
            },
          },
        },
      },
    } as never,
    () => ({ model: "gpt-5", provider: "codex" }),
    nowMs,
  );
  // 持久化基线为 900+100=1000，本轮总输出 1080+100=1180 -> 真实 delta 必须精确为 180
  assert.equal(calibrated?.deltaOutputTokens, 180);
  assert.equal(calibrated?.currentTps, 60);
  assert.equal(calibrated?.avgTps, 60);
  assert.equal(calibrated?.peakTps, 60, "回合末校准后估算桶必须清零，peakTps 应准确反映真实 60 t/s 而非叠加估算值");

  // 清空余数累加器后，新回合单个 ASCII 字符（0.25 tok）不应因旧余数凑满 1 而误触发
  assert.equal(sendDelta(nowMs + 600, "item/agentMessage/delta", { chunk: "x" }), undefined);

  // 4. 10s 静默归零
  const afterSilenceMs = nowMs + 11_000;
  const silentMetrics = telemetry.tracker.computeSessionMetrics("s-stream", afterSilenceMs);
  assert.equal(silentMetrics.currentTps, 0, "静默超过 10s 后 currentTps 必须归零");
  assert.equal(silentMetrics.peakTps, 60, "60s 滑窗内仍保留 60s 内的峰值");

  // 5. 60s 峰值滑窗衰减：离开 60s 窗口后旧峰值不再永久驻留
  const after60sMs = nowMs + 61_000;
  const decayedMetrics = telemetry.tracker.computeSessionMetrics("s-stream", after60sMs);
  assert.equal(decayedMetrics.peakTps, 0, "超过 60s 滑窗后旧峰值应衰减归零");

  // 再发生一轮较低峰值（30 t/s），peakTps 应反映新滑窗峰值而非历史 60
  const lowTurn = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-stream",
      timestamp: new Date(after60sMs).toISOString(),
      payload: {
        sessionId: "s-stream",
        stream: "stdout",
        eventType: "thread/tokenUsage/updated",
        rawText: "",
        jsonPayload: {
          tokenUsage: {
            total: {
              totalTokens: 2240,
              inputTokens: 1000,
              cachedInputTokens: 0,
              outputTokens: 1140,
              reasoningOutputTokens: 100,
            },
            turnSpeed: {
              tokensPerSecond: 30,
              outputTokens: 60,
              generationMs: 2000,
            },
          },
        },
      },
    } as never,
    undefined,
    after60sMs,
  );
  assert.equal(lowTurn?.deltaOutputTokens, 60);
  assert.equal(lowTurn?.peakTps, 30, "滑窗衰减后新回合 peakTps 应仅统计最近 60s 峰值");
  assert.ok(pushedEvents.length >= 4);
});

test("流式估算防 JSONL 外壳污染、summaryTextDelta 监听、真实累计 usage 回填与 turn/completed 清零残留", () => {
  let nowMs = Date.UTC(2026, 11, 9, 8, 20, 0);
  const tokenStore = new SessionTokenUsageStore();
  tokenStore.upsertSession("s-codex-jsonl", {
    totalTokens: 5200,
    totalInputTokens: 3000,
    totalCachedInputTokens: 500,
    totalOutputTokens: 1500,
    totalReasoningOutputTokens: 200,
    lastTokens: 5200,
    lastInputTokens: 3000,
    lastCachedInputTokens: 500,
    lastOutputTokens: 1500,
    lastReasoningOutputTokens: 200,
    lastEventTokens: 5200,
    modelContextWindow: 200_000,
    updatedAt: new Date(nowMs - 5_000).toISOString(),
    isDeltaMode: false,
    lastTurnSpeedTps: 42,
  });

  const telemetry = new PluginTelemetryService({
    now: () => nowMs,
    listSessions: () => [],
    getTokenUsage: (sid) => tokenStore.getSession(sid),
    getTokenUsageSnapshot: () => tokenStore.toSnapshot(),
    getProviders: () => [],
    getUsageLedgerSnapshot: () => ({ version: 1, sessions: {}, lightweight: [] } as never),
    getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
  });

  // 1. Codex format=jsonl 时即使 chunk 带有 stringifyPayload 序列化外壳（含长 UUID/threadId），也只按 jsonPayload.delta="abcd" (1 tok) 估算
  const envelopePayload = {
    threadId: "thr_0123456789abcdef0123456789abcdef",
    turnId: "turn_0123456789abcdef0123456789abcdef",
    itemId: "msg_0123456789abcdef0123456789abcdef",
    delta: "abcd",
  };
  const codexDeltaPush = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-codex-jsonl",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-codex-jsonl",
        stream: "event",
        format: "jsonl",
        eventType: "item/agentMessage/delta",
        chunk: JSON.stringify(envelopePayload),
        jsonPayload: envelopePayload,
      },
    } as never,
    () => ({ model: "gpt-5", provider: "codex" }),
    nowMs,
  );
  assert.equal(
    codexDeltaPush?.deltaOutputTokens,
    1,
    "必须优先提取 jsonPayload.delta，严禁把 Codex JSONL 包装外壳当成正文估算",
  );
  // 2. 流式推送必须回填当前真实累计 usage 快照，防止前端累计统计归零闪烁
  assert.deepEqual(codexDeltaPush?.usage, {
    total: 5200,
    input: 3000,
    cachedInput: 500,
    output: 1500,
    reasoning: 200,
  });

  // 3. format=jsonl 且无 delta/text 的空包装事件不得回退 payload.chunk
  nowMs += 600;
  const emptyEnvelopePush = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-codex-jsonl",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-codex-jsonl",
        stream: "event",
        format: "jsonl",
        eventType: "item/agentMessage/delta",
        chunk: JSON.stringify({
          threadId: "thr_long_metadata_only",
          turnId: "turn_long_metadata_only",
          itemId: "msg_long_metadata_only",
        }),
        jsonPayload: {
          threadId: "thr_long_metadata_only",
          turnId: "turn_long_metadata_only",
          itemId: "msg_long_metadata_only",
        },
      },
    } as never,
    undefined,
    nowMs,
  );
  assert.equal(emptyEnvelopePush, undefined, "JSONL 元数据包装无 delta/text 时不得回退 payload.chunk");

  // 4. item/reasoning/summaryTextDelta 必须纳入流式 TPS 估算与推送
  const summaryEnvelope = {
    threadId: "thr_1",
    turnId: "turn_1",
    itemId: "rs_1",
    delta: "摘要思考内容用于验证增量估算", // 14 中文 * 0.65 = 9.1 -> 9 tok
  };
  const summaryPush = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-codex-jsonl",
      timestamp: new Date(nowMs + 100).toISOString(),
      payload: {
        sessionId: "s-codex-jsonl",
        stream: "event",
        format: "jsonl",
        eventType: "item/reasoning/summaryTextDelta",
        chunk: JSON.stringify(summaryEnvelope),
        jsonPayload: summaryEnvelope,
      },
    } as never,
    undefined,
    nowMs + 100,
  );
  assert.equal(summaryPush?.deltaOutputTokens, 9);
  assert.ok(summaryPush && summaryPush.currentTps > 0);

  // 5. 节流窗内产生的未推送增量（streamingUnsentTokens）与小数余数（streamingTokenRemainder），在 turn/completed 时必须清零
  telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-codex-jsonl",
      timestamp: new Date(nowMs + 200).toISOString(),
      payload: {
        sessionId: "s-codex-jsonl",
        stream: "event",
        format: "jsonl",
        eventType: "item/reasoning/summaryTextDelta",
        chunk: JSON.stringify({ delta: "节流窗内未推送的十个汉字内容" }), // 13*0.65 = 8.45 -> 8 unsent + 0.45 remainder
        jsonPayload: { delta: "节流窗内未推送的十个汉字内容" },
      },
    } as never,
    undefined,
    nowMs + 200,
  );
  telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-codex-jsonl",
      timestamp: new Date(nowMs + 300).toISOString(),
      payload: {
        sessionId: "s-codex-jsonl",
        stream: "event",
        eventType: "turn/completed",
        jsonPayload: {},
      },
    } as never,
    undefined,
    nowMs + 300,
  );

  // 下一回合超过节流窗发送 3 个 ASCII 字符（0.75 tok）：若上回合未清零 unsent/remainder，此处必被误推送
  nowMs += 1_000;
  const nextTurnTiny = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-codex-jsonl",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-codex-jsonl",
        stream: "event",
        format: "jsonl",
        eventType: "item/agentMessage/delta",
        chunk: JSON.stringify({ delta: "xyz" }),
        jsonPayload: { delta: "xyz" },
      },
    } as never,
    undefined,
    nowMs,
  );
  assert.equal(nextTurnTiny, undefined, "turn/completed 必须清零上一回合残留的 streamingTokenRemainder 与 streamingUnsentTokens");

  // 6. 无快照的新会话流式推送时，usage 兜底全 0
  const freshPush = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-fresh-no-snap",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-fresh-no-snap",
        stream: "event",
        eventType: "item/agentMessage/delta",
        chunk: "hello world!", // 非 JSONL 包装：12 * 0.25 = 3 tok
      },
    } as never,
    undefined,
    nowMs,
  );
  assert.equal(freshPush?.deltaOutputTokens, 3);
  assert.deepEqual(freshPush?.usage, {
    total: 0,
    input: 0,
    cachedInput: 0,
    output: 0,
    reasoning: 0,
  });

  // 7. ACP (Antigravity) / Pi-Agent 纯文本 chunk + 元数据 jsonPayload（不含 delta/text）必须正常计入流式 TPS
  const acpPlainPush = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-acp-stream",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-acp-stream",
        stream: "stdout",
        format: "jsonl",
        eventType: "item/agentMessage/delta",
        chunk: "正在检查模块依赖关系", // 10 中文 * 0.65 = 6.5 -> 6 tok
        jsonPayload: {
          sourceProvider: "antigravity",
          itemId: "msg_acp_1",
          turnId: "turn_acp_1",
        },
      },
    } as never,
    () => ({ model: "claude-sonnet-4.6", provider: "antigravity" }),
    nowMs,
  );
  assert.equal(acpPlainPush?.deltaOutputTokens, 6, "ACP/Pi-Agent 纯文本 chunk + 元数据 jsonPayload 必须正常估算");
  assert.ok(acpPlainPush && acpPlainPush.currentTps > 0);

  // 8. 元数据 jsonPayload 下流式正文若包含未闭合花括号代码片段，也不得被误判为 JSONL 外壳跳过
  nowMs += 600;
  const braceFragmentPush = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-acp-stream",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-acp-stream",
        stream: "stdout",
        eventType: "item/reasoning/textDelta",
        chunk: "{ const ok = true; return ok;", // 29 ASCII * 0.25 = 7.25 -> + 0.5 余数 = 7 tok
        jsonPayload: {
          sourceProvider: "pi-agent",
          itemId: "rs_pi_1",
          turnId: "turn_pi_1",
        },
      },
    } as never,
    () => ({ model: "claude-sonnet-4.6", provider: "pi-agent" }),
    nowMs,
  );
  assert.equal(braceFragmentPush?.deltaOutputTokens, 7);

  // 9. 老会话重启带 50k/200k 历史累计 + turn/started（无 session-started）时，严禁将历史累计减 0 倒灌为单轮增量
  nowMs += 1000;
  telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-resumed-50k",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-resumed-50k",
        stream: "event",
        eventType: "turn/started",
        chunk: "",
        jsonPayload: { turnId: "t-resumed-50k-1" },
      },
    } as never,
    undefined,
    nowMs,
  );
  // 9a. 首包仅带 totalBlock（50k 历史累计）+ 短轮 turnSpeed（generationMs < 1500 且 turnSpeed.outputTokens > 0）：校准基线并写入准确实时速率
  const resumedShortTurn = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-resumed-50k",
      timestamp: new Date(nowMs + 1000).toISOString(),
      payload: {
        sessionId: "s-resumed-50k",
        stream: "event",
        eventType: "thread/tokenUsage/updated",
        chunk: "",
        jsonPayload: {
          tokenUsage: {
            total: { totalTokens: 250_000, inputTokens: 200_000, cachedInputTokens: 120_000, outputTokens: 50_000, reasoningOutputTokens: 0 },
            turnSpeed: { tokensPerSecond: 60, outputTokens: 48, generationMs: 800 },
          },
        },
      },
    } as never,
    undefined,
    nowMs + 1000,
  );
  assert.equal(resumedShortTurn?.deltaOutputTokens, 0, "首包历史累计不得倒灌为 deltaOutputTokens");
  assert.ok(resumedShortTurn && resumedShortTurn.currentTps > 0 && resumedShortTurn.peakTps <= 60);

  // 9b. 后续增量 +120 tokens 时仅计入真实新增 120
  const resumedFollowTurn = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-resumed-50k",
      timestamp: new Date(nowMs + 2000).toISOString(),
      payload: {
        sessionId: "s-resumed-50k",
        stream: "event",
        eventType: "thread/tokenUsage/updated",
        chunk: "",
        jsonPayload: {
          tokenUsage: {
            total: { totalTokens: 250_120, inputTokens: 200_000, cachedInputTokens: 120_000, outputTokens: 50_120, reasoningOutputTokens: 0 },
            turnSpeed: { tokensPerSecond: 60, outputTokens: 120, generationMs: 2000 },
          },
        },
      },
    } as never,
    undefined,
    nowMs + 2000,
  );
  assert.equal(resumedFollowTurn?.deltaOutputTokens, 120);
  assert.equal(resumedFollowTurn?.peakTps, 60);

  // 9c. 老会话首包带 200k 历史累计 + turn/started 且同包携带单轮 turnUsage：仅取单轮增量 120，绝不倒灌 200k
  telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-resumed-200k",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-resumed-200k",
        stream: "event",
        eventType: "turn/started",
        chunk: "",
        jsonPayload: { turnId: "t-resumed-200k-1" },
      },
    } as never,
    undefined,
    nowMs,
  );
  const resumedWithTurnUsage = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-resumed-200k",
      timestamp: new Date(nowMs + 1000).toISOString(),
      payload: {
        sessionId: "s-resumed-200k",
        stream: "event",
        eventType: "thread/tokenUsage/updated",
        chunk: "",
        jsonPayload: {
          tokenUsage: {
            total: { totalTokens: 700_000, inputTokens: 500_000, cachedInputTokens: 300_000, outputTokens: 200_000, reasoningOutputTokens: 0 },
            turnUsage: { totalTokens: 600, inputTokens: 480, cachedInputTokens: 200, outputTokens: 120, reasoningOutputTokens: 0 },
            turnSpeed: { tokensPerSecond: 60, outputTokens: 120, generationMs: 2000 },
          },
        },
      },
    } as never,
    undefined,
    nowMs + 1000,
  );
  assert.equal(resumedWithTurnUsage?.deltaOutputTokens, 120);
  assert.equal(resumedWithTurnUsage?.peakTps, 60);

  // 10. Claude Code 思考阶段 item/agentMessage/thinking（thinkingTokensDelta）应计入实时流式 TPS 并于静默后回落为 0
  const thinkStartMs = nowMs + 2000;
  const thinkPush = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-claude-thinking",
      timestamp: new Date(thinkStartMs).toISOString(),
      payload: {
        sessionId: "s-claude-thinking",
        stream: "event",
        eventType: "item/agentMessage/thinking",
        chunk: "",
        jsonPayload: {
          turnId: "t-claude-1",
          thinkingTokens: 45,
          thinkingTokensDelta: 45,
        },
      },
    } as never,
    () => ({ model: "claude-sonnet-4-5", provider: "claude-code" }),
    thinkStartMs,
  );
  assert.equal(thinkPush?.deltaOutputTokens, 45);
  assert.ok(thinkPush && thinkPush.currentTps > 0);
  assert.equal(telemetry.tracker.computeSessionMetrics("s-claude-thinking", thinkStartMs + 10_500).currentTps, 0);

  // 11. 会话结束（session-finished / 非运行态 session-status）立即归零实时速率并推送终态事件，且 getLive 保留峰值但不再计入 liveTps
  const finStartMs = thinkStartMs + 12_000;
  const liveBeforeFinish = telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-acp-stream",
      timestamp: new Date(finStartMs).toISOString(),
      payload: {
        sessionId: "s-acp-stream",
        stream: "stdout",
        eventType: "item/agentMessage/delta",
        chunk: "正在执行最终部署验证检查命令并返回结果",
        jsonPayload: { turnId: "turn_fin_1" },
      },
    } as never,
    () => ({ model: "claude-sonnet-4.6", provider: "antigravity" }),
    finStartMs,
  );
  assert.ok(liveBeforeFinish && liveBeforeFinish.currentTps > 0);
  const zeroOnStatus = telemetry.tracker.observeServerMessage(
    {
      type: "session-status",
      sessionId: "s-acp-stream",
      timestamp: new Date(finStartMs + 200).toISOString(),
      payload: {
        sessionId: "s-acp-stream",
        status: "completed",
        session: { id: "s-acp-stream", status: "completed" },
      },
    } as never,
    () => ({ model: "claude-sonnet-4.6", provider: "antigravity" }),
    finStartMs + 200,
  );
  assert.equal(zeroOnStatus?.currentTps, 0, "终态 session-status 必须立即推送 currentTps=0");
  assert.equal(zeroOnStatus?.status, "completed");
  assert.ok((zeroOnStatus?.peakTps ?? 0) > 0, "归零事件应保留 60s 峰值统计");
  assert.equal(telemetry.tracker.computeSessionMetrics("s-acp-stream", finStartMs + 200).currentTps, 0);
  // 重复 session-finished 不再重复广播
  const dupFinish = telemetry.tracker.observeServerMessage(
    {
      type: "session-finished",
      sessionId: "s-acp-stream",
      timestamp: new Date(finStartMs + 300).toISOString(),
      payload: { session: { id: "s-acp-stream", status: "completed" }, exitCode: 0 },
    } as never,
    undefined,
    finStartMs + 300,
  );
  assert.equal(dupFinish, undefined);

  // 非运行态会话即使桶内有 3s 内数据，telemetry.getLive() 也不再计入 liveTps 或展示非零 currentTps
  const finLive = telemetry.getLive({ limit: 10 });
  assert.equal(finLive.sessions.find((s) => s.id === "s-acp-stream")?.currentTps ?? 0, 0);
});

test("Token Pulse v0.5.0 遥测增量：60 槽 outSeries/inSeries、liveInTps 防首包倒灌与活跃 subagents 截断脱敏", () => {
  let nowMs = Date.UTC(2026, 11, 9, 9, 0, 0);
  const tokenStore = new SessionTokenUsageStore();
  // 已有历史快照：inputTokens=1000（已含 cachedInputTokens=500）-> 输入基线 1000；output=200 + reasoning=50 -> 输出基线 250
  tokenStore.upsertSession("s-v05-live", {
    totalTokens: 1250,
    totalInputTokens: 1000,
    totalCachedInputTokens: 500,
    totalOutputTokens: 200,
    totalReasoningOutputTokens: 50,
    lastTokens: 1250,
    lastInputTokens: 1000,
    lastCachedInputTokens: 500,
    lastOutputTokens: 200,
    lastReasoningOutputTokens: 50,
    lastEventTokens: 1250,
    modelContextWindow: 200_000,
    updatedAt: new Date(nowMs - 5_000).toISOString(),
    isDeltaMode: false,
    lastTurnSpeedTps: 38,
  });

  const mockSubagentsBySession = new Map<string, Array<{
    id: string;
    name: string;
    role?: string;
    status: string;
    model?: string;
    updatedAt: string;
  }>>([
    [
      "s-v05-live",
      [
        {
          id: "sub-done",
          name: "已结束子智能体",
          role: "reviewer",
          status: "completed",
          updatedAt: new Date(nowMs - 2_000).toISOString(),
        },
        ...Array.from({ length: 10 }, (_, idx) => ({
          id: `sub-run-${idx + 1}`,
          name: idx === 0
            ? "代码检索 /Users/abner/secret/repo/src/a.ts lead@corp.com"
            : `子智能体-${idx + 1}`,
          role: idx === 0 ? "research /home/secret/dir" : "worker",
          status: idx % 2 === 0 ? "running" : "pending",
          model: "gpt-5",
          updatedAt: new Date(nowMs).toISOString(),
        })),
      ],
    ],
    [
      "s-v05-restart",
      [
        {
          id: "sub-finished-only",
          name: "仅完成态",
          status: "completed",
          updatedAt: new Date(nowMs).toISOString(),
        },
      ],
    ],
  ]);

  const sessions: RemoteSession[] = [
    {
      id: "s-v05-live",
      title: "v0.5 遥测测试",
      provider: "codex",
      providerConfigId: "p-codex",
      modelOverride: "gpt-5",
      workspacePath: "/Users/abner/workspaces/rcodex",
      status: "running",
      permissionMode: "ask",
      pid: null,
      createdAt: new Date(nowMs - 30_000).toISOString(),
      lastUpdatedAt: new Date(nowMs).toISOString(),
    } as unknown as RemoteSession,
    {
      id: "s-v05-restart",
      title: "重启首包防倒灌会话",
      provider: "codex",
      providerConfigId: "p-codex",
      modelOverride: "gpt-5",
      workspacePath: "/Users/abner/workspaces/rcodex",
      status: "running",
      permissionMode: "ask",
      pid: null,
      createdAt: new Date(nowMs - 60_000).toISOString(),
      lastUpdatedAt: new Date(nowMs - 1_000).toISOString(),
    } as unknown as RemoteSession,
  ];

  const telemetry = new PluginTelemetryService({
    now: () => nowMs,
    listSessions: () => sessions,
    getTokenUsage: (sid) => tokenStore.getSession(sid),
    getTokenUsageSnapshot: () => tokenStore.toSnapshot(),
    getProviders: () => [],
    getUsageLedgerSnapshot: () => ({ version: 1, sessions: {}, lightweight: [] } as never),
    getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
    getSessionSubagents: (sid) => mockSubagentsBySession.get(sid),
  });

  // 1. 重启恢复且未观测到 session-started 的累计包：仅校准 input+cachedInput 与 output 基线，不倒灌 1 秒桶
  telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-v05-restart",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-v05-restart",
        stream: "event",
        eventType: "thread/tokenUsage/updated",
        jsonPayload: {
          tokenUsage: {
            total: {
              totalTokens: 9000,
              inputTokens: 6000,
              cachedInputTokens: 2000,
              outputTokens: 900,
              reasoningOutputTokens: 100,
            },
          },
        },
      },
    } as never,
    undefined,
    nowMs,
  );
  const restartMetrics = telemetry.tracker.computeSessionMetrics("s-v05-restart", nowMs);
  assert.equal(restartMetrics.liveInTps, 0, "重启首包历史 input+cachedInput 不得倒灌到 liveInTps");
  assert.equal(restartMetrics.inSeries.length, 60);
  assert.equal(restartMetrics.inSeries.every((v) => v === 0), true);

  // 2. 已有持久化基线的 s-v05-live 收到新一轮累计增长：input 1000->1300 (+300), cachedInput 500->590 (+90 已包含在 input 内) => deltaIn=300（严禁双计为 390）
  telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-v05-live",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-v05-live",
        stream: "event",
        eventType: "thread/tokenUsage/updated",
        jsonPayload: {
          tokenUsage: {
            total: {
              totalTokens: 1610,
              inputTokens: 1300,
              cachedInputTokens: 590,
              outputTokens: 250,
              reasoningOutputTokens: 60,
            },
            turnSpeed: {
              tokensPerSecond: 60,
              outputTokens: 60,
              generationMs: 1000,
            },
          },
        },
      },
    } as never,
    undefined,
    nowMs,
  );

  const live = telemetry.getLive({ limit: 10 });
  const liveRow = live.sessions.find((s) => s.id === "s-v05-live");
  assert.ok(liveRow);
  assert.equal(liveRow.sparkline.length, 30, "必须保留原 30 槽 sparkline 兼容旧插件");
  assert.equal(liveRow.outSeries?.length, 60);
  assert.equal(liveRow.inSeries?.length, 60);
  assert.equal(liveRow.outSeries?.[59], 60);
  assert.equal(liveRow.inSeries?.[59], 300, "deltaIn 必须仅计 inputTokens 增量 300，不得叠加 cachedInputTokens 造成双计");
  assert.equal(liveRow.liveInTps, 134.5, "单秒 300 输入按三秒基座的指数权重折算");

  // 2b. delta 模式与 turnUsage 兜底模式同样不得叠加 cachedInputTokens
  telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-v05-delta",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-v05-delta",
        stream: "event",
        eventType: "thread/tokenUsage/updated",
        jsonPayload: {
          tokenUsage: {
            mode: "delta",
            turnUsage: {
              totalTokens: 660,
              inputTokens: 600,
              cachedInputTokens: 450,
              outputTokens: 60,
              reasoningOutputTokens: 0,
            },
          },
        },
      },
    } as never,
    undefined,
    nowMs,
  );
  const deltaMetrics = telemetry.tracker.computeSessionMetrics("s-v05-delta", nowMs);
  assert.equal(deltaMetrics.inSeries[59], 600, "delta 模式不得双计 cachedInputTokens");
  assert.equal(deltaMetrics.liveInTps, 269.1);

  telemetry.tracker.observeServerMessage(
    {
      type: "session-output",
      sessionId: "s-v05-turn-fallback",
      timestamp: new Date(nowMs).toISOString(),
      payload: {
        sessionId: "s-v05-turn-fallback",
        stream: "event",
        eventType: "thread/tokenUsage/updated",
        jsonPayload: {
          tokenUsage: {
            turnUsage: {
              totalTokens: 330,
              inputTokens: 300,
              cachedInputTokens: 200,
              outputTokens: 30,
              reasoningOutputTokens: 0,
            },
          },
        },
      },
    } as never,
    undefined,
    nowMs,
  );
  const fallbackMetrics = telemetry.tracker.computeSessionMetrics("s-v05-turn-fallback", nowMs);
  assert.equal(fallbackMetrics.inSeries[59], 300, "turnUsage 兜底模式不得双计 cachedInputTokens");
  assert.equal(fallbackMetrics.liveInTps, 134.5);

  // 3. 验证活跃子智能体：过滤 completed、最多 8 条、严格脱敏不含宿主机路径与完整邮箱
  assert.ok(liveRow.subagents);
  assert.equal(liveRow.subagents.length, 8, "活跃子智能体最多保留 8 条");
  assert.equal(liveRow.subagents.some((a) => a.id === "sub-done"), false, "已结束子智能体不应出现在活跃列表中");
  const serializedSubagents = JSON.stringify(liveRow.subagents);
  assert.equal(serializedSubagents.includes("/Users/abner"), false, "subagents 不得透出宿主机绝对路径");
  assert.equal(serializedSubagents.includes("/home/secret"), false, "subagents role 不得透出宿主机绝对路径");
  assert.equal(serializedSubagents.includes("lead@corp.com"), false, "subagents 不得透出完整邮箱");

  const restartRow = live.sessions.find((s) => s.id === "s-v05-restart");
  assert.equal(restartRow?.subagents, undefined, "无活跃子智能体时不附带 subagents 字段");

  // 4. 超过 10s 静默后 liveInTps 归零
  nowMs += 11_000;
  const silentMetrics = telemetry.tracker.computeSessionMetrics("s-v05-live", nowMs);
  assert.equal(silentMetrics.liveInTps, 0);
  assert.equal(silentMetrics.inSeries.length, 60);
});

test("workspace.gitLog 只读 RPC：正常解析、24h/sinceHours=0 降级、超上限截断、脱敏、空态与权限拒绝", async () => {
  const execFileAsync = promisify(execFile);
  const runGit = async (cwd: string, args: string[], extraEnv?: Record<string, string>) => {
    await execFileAsync("git", ["-C", cwd, ...args], {
      env: { ...process.env, ...extraEnv },
    });
  };

  await withTempEnv(async ({ pluginsDir, stateDir, skillsDir, workspaceDir }) => {
    // 1. 挂载两个插件：有 workspace:read 的 alice.bot-world 与无 workspace:read 的 alice.no-ws-read
    const worldDir = path.join(pluginsDir, "alice.bot-world");
    await fs.mkdir(worldDir, { recursive: true });
    await fs.writeFile(
      path.join(worldDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "alice.bot-world",
        name: "Bot World",
        version: "1.0.0",
        description: "Bot World",
        engines: { gateway: ">=2.0.0" },
        profile: "sandboxed-ui",
        capabilities: ["workspace:read"],
      }),
    );

    const noReadDir = path.join(pluginsDir, "alice.no-ws-read");
    await fs.mkdir(noReadDir, { recursive: true });
    await fs.writeFile(
      path.join(noReadDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "alice.no-ws-read",
        name: "No Workspace Read",
        version: "1.0.0",
        description: "No Workspace Read",
        engines: { gateway: ">=2.0.0" },
        profile: "data-only",
        capabilities: ["telemetry:read"],
      }),
    );

    let activeWorkspace = workspaceDir;
    const manager = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsDir,
      gatewayVersion: "2.0.7",
    });
    await manager.initialize();
    await manager.enablePlugin("alice.bot-world", { confirmPermissions: true });
    await manager.enablePlugin("alice.no-ws-read", { confirmPermissions: true });

    const fixedNowMs = Date.UTC(2026, 11, 9, 12, 0, 0);
    const rpcService = new UserPluginRpcService({
      manager,
      now: () => fixedNowMs,
      workspace: {
        getAllowedRoots: () => [workspaceDir],
        getActiveWorkspacePath: () => activeWorkspace,
      },
    });
    const route = new UserPluginRouteService(manager, rpcService);

    // 验证 Bootstrap 与 SDK d.ts 均包含 workspace.gitLog 且两份 d.ts 逐字一致
    assert.ok(HOST_BRIDGE_BOOTSTRAP_JS.includes("gitLog:function(o){return ca(\"workspace.gitLog\",o);}"));
    const sdkRes = await route.handle({ method: "GET", pathname: "/user-plugins/sdk/api.d.ts" });
    assert.equal(sdkRes?.statusCode, 200);
    const dtsText = String(sdkRes?.rawBody?.data ?? "");
    assert.ok(dtsText.includes("gitLog(opts?: { sinceHours?: number; limit?: number; includeFiles?: boolean })"));
    const assetDts = await fs.readFile(
      path.resolve("src/user-plugins/assets/rcodex-plugin-api.d.ts"),
      "utf8",
    );
    assert.equal(dtsText, assetDts, "plugin-sdk-dts.ts 与 assets/rcodex-plugin-api.d.ts 必须逐字一致");

    // 场景 1：非 Git 目录空态（严禁抛 500）
    const nonGitRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "workspace.gitLog", params: {} },
    });
    assert.equal(nonGitRes?.statusCode, 200);
    assert.deepEqual(nonGitRes?.body.data, {
      isGitRepo: false,
      branch: "",
      truncated: false,
      commits: [],
    });

    // 场景 2：无 workspace:read 权限拒绝
    const deniedRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.no-ws-read/rpc",
      body: { method: "workspace.gitLog", params: {} },
    });
    assert.equal(deniedRes?.statusCode, 403);
    assert.equal(deniedRes?.body.error, "PERMISSION_DENIED");

    // 场景 3：空 Git 仓库（尚未有 commit）结构化空态
    const emptyRepoDir = path.join(workspaceDir, "empty-repo");
    await fs.mkdir(emptyRepoDir, { recursive: true });
    await runGit(emptyRepoDir, ["init", "-b", "main"]);
    activeWorkspace = emptyRepoDir;
    const emptyRepoRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "workspace.gitLog", params: {} },
    });
    assert.equal(emptyRepoRes?.statusCode, 200);
    assert.deepEqual(emptyRepoRes?.body.data, {
      isGitRepo: true,
      branch: "main",
      truncated: false,
      commits: [],
    });

    // 场景 4：48h 前老提交 -> 默认 24h 返回空；sinceHours: 0 降级拉取最近提交并验证脱敏/截断
    const repoDir = path.join(workspaceDir, "active-repo");
    await fs.mkdir(repoDir, { recursive: true });
    await runGit(repoDir, ["init", "-b", "main"]);
    await runGit(repoDir, ["config", "user.name", "Alice <alice@secret.corp>"]);
    await runGit(repoDir, ["config", "user.email", "alice@secret.corp"]);

    const oldDate = new Date(fixedNowMs - 48 * 3600_000).toISOString();
    await fs.writeFile(path.join(repoDir, "alpha.ts"), "export const a = 1;\nexport const b = 2;\n");
    await runGit(repoDir, ["add", "alpha.ts"]);
    await runGit(
      repoDir,
      ["commit", "-m", `chore: init ${repoDir}/alpha.ts and /Users/alice/secret/token.txt ${"x".repeat(180)}`],
      { GIT_AUTHOR_DATE: oldDate, GIT_COMMITTER_DATE: oldDate },
    );

    activeWorkspace = repoDir;
    const default24hRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "workspace.gitLog", params: {} },
    });
    assert.equal(default24hRes?.statusCode, 200);
    const default24hData = default24hRes?.body.data as {
      isGitRepo: boolean;
      branch: string;
      truncated: boolean;
      commits: unknown[];
    };
    assert.equal(default24hData.isGitRepo, true);
    assert.equal(default24hData.branch, "main");
    assert.equal(default24hData.commits.length, 0);

    // sinceHours: 0 拉出 48h 前提交并验证 author 剥离邮箱、subject 脱敏绝对路径与 160 截断
    const fallbackRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "workspace.gitLog", params: { sinceHours: 0, limit: 10 } },
    });
    assert.equal(fallbackRes?.statusCode, 200);
    const fallbackData = fallbackRes?.body.data as {
      isGitRepo: boolean;
      branch: string;
      truncated: boolean;
      commits: Array<{
        hash: string;
        authorName: string;
        committedAt: string;
        subject: string;
        filesChanged: number;
        insertions: number;
        deletions: number;
        files: Array<{ path: string; insertions: number; deletions: number }>;
      }>;
    };
    assert.equal(fallbackData.commits.length, 1);
    const oldCommit = fallbackData.commits[0]!;
    assert.equal(oldCommit.authorName, "Alice");
    assert.equal(oldCommit.authorName.includes("@"), false);
    assert.equal(oldCommit.subject.includes(repoDir), false);
    assert.equal(oldCommit.subject.includes("/Users/alice/secret"), false);
    assert.ok(oldCommit.subject.length <= 160);
    assert.equal(oldCommit.filesChanged, 1);
    assert.equal(oldCommit.insertions, 2);
    assert.equal(oldCommit.files[0]?.path, "alpha.ts");

    // 场景 5：24h 内新增 25 文件提交（测 files>20 截断但 filesChanged=25）+ 102 条提交（测 limit>100 截断与 truncated=true）
    const recentDate = new Date(fixedNowMs - 2 * 3600_000).toISOString();
    await fs.mkdir(path.join(repoDir, "many"), { recursive: true });
    for (let i = 1; i <= 25; i += 1) {
      await fs.writeFile(path.join(repoDir, "many", `f${i}.ts`), `export const n${i} = ${i};\n`);
    }
    await runGit(repoDir, ["add", "many"]);
    await runGit(
      repoDir,
      ["commit", "-m", "feat: add 25 module files"],
      { GIT_AUTHOR_DATE: recentDate, GIT_COMMITTER_DATE: recentDate },
    );

    const manyFilesRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "workspace.gitLog", params: { sinceHours: 24, limit: 10 } },
    });
    const manyFilesData = manyFilesRes?.body.data as typeof fallbackData;
    assert.equal(manyFilesData.commits.length, 1);
    assert.equal(manyFilesData.commits[0]?.filesChanged, 25);
    assert.equal(manyFilesData.commits[0]?.files.length, 20, "单条 files 最多返回前 20 项");
    assert.equal(manyFilesData.commits[0]?.insertions, 25);

    // includeFiles=false 时 files 为 []
    const noFilesRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "workspace.gitLog", params: { sinceHours: 24, includeFiles: false } },
    });
    const noFilesData = noFilesRes?.body.data as typeof fallbackData;
    assert.deepEqual(noFilesData.commits[0]?.files, []);

    // 再追加 101 条空提交，测试 limit=999 钳位至 100 且 truncated=true
    for (let i = 1; i <= 101; i += 1) {
      const ts = new Date(fixedNowMs - (600 - i) * 1000).toISOString();
      await runGit(
        repoDir,
        ["commit", "--allow-empty", "-m", `chore: tick ${i}`],
        { GIT_AUTHOR_DATE: ts, GIT_COMMITTER_DATE: ts },
      );
    }
    const clampedRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "workspace.gitLog", params: { sinceHours: 24, limit: 999 } },
    });
    assert.equal(clampedRes?.statusCode, 200);
    const clampedData = clampedRes?.body.data as typeof fallbackData;
    assert.equal(clampedData.commits.length, 100, "limit 超过 100 必须钳位至 100");
    assert.equal(clampedData.truncated, true);
  });
});

test("插件主动版本检测：ls-remote 秒判、新版本/同版本新提交、并发/去重、零破坏性及升级后清除更新态", async () => {
  await withTempEnv(async ({ pluginsDir, stateDir, skillsDir }) => {
    const shaA1 = "1111111111111111111111111111111111111111";
    const shaA2 = "2222222222222222222222222222222222222222";
    const shaB1 = "3333333333333333333333333333333333333333";
    const shaB2 = "4444444444444444444444444444444444444444";
    const shaC1 = "5555555555555555555555555555555555555555";

    // 模拟远端仓库当前状态
    const remoteState: Record<string, { sha: string; version: string; code: string; failProbe?: boolean }> = {
      "https://github.com/alice/ver-plugin.git": { sha: shaA1, version: "1.0.0", code: "v1" },
      "https://github.com/alice/commit-plugin.git": { sha: shaB1, version: "1.0.0", code: "c1" },
      "https://github.com/alice/same-plugin.git": { sha: shaC1, version: "1.0.0", code: "s1" },
      "https://github.com/alice/broken-plugin.git": { sha: shaC1, version: "1.0.0", code: "b1", failProbe: false },
    };

    let lsRemoteCalls = 0;
    let cloneCalls = 0;
    let inFlightProbes = 0;
    let maxInFlightProbes = 0;

    // 再额外创建本地插件验证 skipped
    const localDir = path.join(pluginsDir, "local-helper");
    await fs.mkdir(localDir, { recursive: true });
    await fs.writeFile(
      path.join(localDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "local-helper",
        name: "Local Helper",
        version: "1.0.0",
        description: "local",
        engines: { gateway: ">=2.0.0" },
        profile: "data-only",
        capabilities: [],
      }),
    );

    const manager = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsDir,
      gatewayVersion: "2.0.7",
      gitLsRemoteExecutor: async (args) => {
        lsRemoteCalls += 1;
        inFlightProbes += 1;
        maxInFlightProbes = Math.max(maxInFlightProbes, inFlightProbes);
        try {
          await new Promise((r) => setTimeout(r, 15));
          const repoUrl = args[2] ?? "";
          const entry = remoteState[repoUrl];
          if (!entry || entry.failProbe) {
            throw new Error(`network timeout https://tok123@github.com/secret`);
          }
          return `${entry.sha}\tHEAD\n`;
        } finally {
          inFlightProbes -= 1;
        }
      },
      gitCloneExecutor: async (args) => {
        cloneCalls += 1;
        const repoUrl = args[args.length - 2] ?? "";
        const targetDir = args[args.length - 1] ?? "";
        const entry = remoteState[repoUrl];
        if (!entry) throw new Error("unknown repo");
        const idMap: Record<string, string> = {
          "https://github.com/alice/ver-plugin.git": "alice.ver-plugin",
          "https://github.com/alice/commit-plugin.git": "alice.commit-plugin",
          "https://github.com/alice/same-plugin.git": "alice.same-plugin",
          "https://github.com/alice/broken-plugin.git": "alice.broken-plugin",
        };
        await fs.mkdir(targetDir, { recursive: true });
        await fs.writeFile(
          path.join(targetDir, USER_PLUGIN_MANIFEST_FILENAME),
          JSON.stringify({
            schemaVersion: 2,
            pluginApi: 1,
            id: idMap[repoUrl],
            name: idMap[repoUrl],
            version: entry.version,
            description: entry.code,
            engines: { gateway: ">=2.0.0" },
            profile: "data-only",
            capabilities: [],
          }),
        );
        await fs.writeFile(path.join(targetDir, "payload.txt"), entry.code);
      },
    });
    await manager.initialize();

    for (const repoUrl of Object.keys(remoteState)) {
      await manager.installFromGit({ repoUrl });
    }
    // 注：mock gitCloneExecutor 未生成 .git，手工把 initial sourceCommitSha 写入测试环境或用真 SHA 对齐
    const regInternal = (manager as unknown as {
      registry: Record<string, { sourceCommitSha?: string }>;
    }).registry;
    regInternal["alice.ver-plugin"]!.sourceCommitSha = shaA1;
    regInternal["alice.commit-plugin"]!.sourceCommitSha = shaB1;
    regInternal["alice.same-plugin"]!.sourceCommitSha = shaC1;
    regInternal["alice.broken-plugin"]!.sourceCommitSha = shaC1;

    const route = new UserPluginRouteService(manager);

    // 1. 远端均未变更：ls-remote SHA 一致秒返 up_to_date，绝不触发 git clone
    lsRemoteCalls = 0;
    cloneCalls = 0;
    const upToDateRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.same-plugin/check-update",
    });
    assert.equal(upToDateRes?.statusCode, 200);
    assert.equal((upToDateRes?.body.result as Record<string, unknown>).status, "up_to_date");
    assert.equal((upToDateRes?.body.result as Record<string, unknown>).hasUpdate, false);
    assert.equal(lsRemoteCalls, 1);
    assert.equal(cloneCalls, 0, "SHA 一致时不得触发临时 clone");

    // 2. 模拟远端变化：ver-plugin 升版本 1.1.0、commit-plugin 同版本新 commit、broken-plugin 探测异常
    remoteState["https://github.com/alice/ver-plugin.git"] = { sha: shaA2, version: "1.1.0", code: "v2" };
    remoteState["https://github.com/alice/commit-plugin.git"] = { sha: shaB2, version: "1.0.0", code: "c2" };
    remoteState["https://github.com/alice/broken-plugin.git"] = { sha: shaC1, version: "1.0.0", code: "b1", failProbe: true };

    const verIntegrityBefore = await computeDirectoryIntegritySha256(path.join(pluginsDir, "alice.ver-plugin"));
    const commitIntegrityBefore = await computeDirectoryIntegritySha256(path.join(pluginsDir, "alice.commit-plugin"));

    // 连续并发调用批量检测验证 single-flight 去重与并发上限 <= 4
    maxInFlightProbes = 0;
    const [batchRes1, batchRes2] = await Promise.all([
      route.handle({ method: "POST", pathname: "/user-plugins/check-updates" }),
      route.handle({ method: "POST", pathname: "/user-plugins/check-updates" }),
    ]);
    assert.equal(batchRes1?.statusCode, 200);
    assert.equal(batchRes2?.statusCode, 200);
    assert.ok(maxInFlightProbes <= 4, `批量检测并发上限必须 <= 4，实际 ${maxInFlightProbes}`);

    const summary = batchRes1?.body.summary as Record<string, number>;
    assert.deepEqual(summary, {
      total: 5,
      checked: 4,
      updatable: 2,
      upToDate: 1,
      skipped: 1,
      failed: 1,
    });

    const results = batchRes1?.body.results as Array<Record<string, unknown>>;
    const verItem = results.find((r) => r.pluginId === "alice.ver-plugin")!;
    const commitItem = results.find((r) => r.pluginId === "alice.commit-plugin")!;
    const localItem = results.find((r) => r.pluginId === "local-helper")!;
    const brokenItem = results.find((r) => r.pluginId === "alice.broken-plugin")!;

    assert.equal(verItem.status, "update_available");
    assert.equal(verItem.updateKind, "version");
    assert.equal(verItem.latestVersion, "1.1.0");
    assert.equal(verItem.latestCommitSha, shaA2);

    assert.equal(commitItem.status, "update_available");
    assert.equal(commitItem.updateKind, "commit");
    assert.equal(commitItem.latestVersion, "1.0.0");
    assert.equal(commitItem.latestCommitSha, shaB2);

    assert.equal(localItem.status, "skipped");
    assert.equal(localItem.hasUpdate, false);

    assert.equal(brokenItem.status, "error");
    assert.equal(brokenItem.hasUpdate, false);
    assert.equal(String(brokenItem.error).includes("tok123"), false, "错误摘要必须脱敏 URL 凭据");

    // 确认只读检测未改动本地目录与快照
    const verIntegrityAfterProbe = await computeDirectoryIntegritySha256(path.join(pluginsDir, "alice.ver-plugin"));
    const commitIntegrityAfterProbe = await computeDirectoryIntegritySha256(path.join(pluginsDir, "alice.commit-plugin"));
    assert.equal(verIntegrityAfterProbe, verIntegrityBefore);
    assert.equal(commitIntegrityAfterProbe, commitIntegrityBefore);
    assert.equal(manager.getPlugin("alice.ver-plugin")?.hasRollbackSnapshot, false);

    // 验证重启持久化恢复仍保留 updateCheck 字段
    const reloadedManager = new UserPluginManager({ pluginsDir, stateDir, skillsDir, gatewayVersion: "2.0.7" });
    await reloadedManager.initialize();
    assert.equal(reloadedManager.getPlugin("alice.ver-plugin")?.hasUpdate, true);
    assert.equal(reloadedManager.getPlugin("alice.ver-plugin")?.latestVersion, "1.1.0");
    assert.equal(reloadedManager.getPlugin("alice.commit-plugin")?.updateKind, "commit");

    // 3. 执行升级：updateGitPlugin 成功后自动清除 hasUpdate 并返回 changed: true
    const upgradeRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.ver-plugin/update",
    });
    assert.equal(upgradeRes?.statusCode, 200);
    assert.equal(upgradeRes?.body.changed, true);
    const upgradedPlugin = upgradeRes?.body.plugin as Record<string, unknown>;
    assert.equal(upgradedPlugin.version, "1.1.0");
    assert.equal(upgradedPlugin.hasUpdate, false);
    assert.equal(upgradedPlugin.hasRollbackSnapshot, true);

    // 再次无变更更新返回 changed: false
    const repeatRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.ver-plugin/update",
    });
    assert.equal(repeatRes?.statusCode, 200);
    assert.equal(repeatRes?.body.changed, false);

    // 4. SSRF 与非法协议拦截验证
    await assert.rejects(
      () => probeGitPluginRemoteUpdate({
        repoUrl: "http://169.254.169.254/latest/meta-data.git",
        currentVersion: "1.0.0",
      }),
      /禁止使用云元数据或链路本地地址/,
    );
    await assert.rejects(
      () => probeGitPluginRemoteUpdate({
        repoUrl: "file:///etc/passwd",
        currentVersion: "1.0.0",
      }),
      /禁止 file:\/\/ 与 ext::/,
    );
  });
});

test("Bot World 花名册 botgroups.listBots 脱敏/500条上限、三层归属解析与权限门控", async () => {
  await withTempEnv(async ({ pluginsDir, stateDir, skillsDir, workspaceDir }) => {
    const nowMs = Date.UTC(2026, 11, 9, 8, 0, 0);

    // 1. 挂载有 botgroup:read + telemetry:read + session:read 的插件与无 botgroup:read 插件
    const worldDir = path.join(pluginsDir, "alice.bot-world");
    await fs.mkdir(worldDir, { recursive: true });
    await fs.writeFile(
      path.join(worldDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "alice.bot-world",
        name: "Bot World",
        version: "1.2.0",
        description: "Bot World",
        engines: { gateway: ">=2.0.0" },
        profile: "sandboxed-ui",
        capabilities: ["botgroup:read", "telemetry:read", "session:read"],
      }),
    );

    const noGroupDir = path.join(pluginsDir, "alice.no-botgroup");
    await fs.mkdir(noGroupDir, { recursive: true });
    await fs.writeFile(
      path.join(noGroupDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "alice.no-botgroup",
        name: "No BotGroup",
        version: "1.0.0",
        description: "No BotGroup",
        engines: { gateway: ">=2.0.0" },
        profile: "data-only",
        capabilities: ["telemetry:read"],
      }),
    );

    const manager = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsDir,
      gatewayVersion: "2.0.7",
    });
    await manager.initialize();
    await manager.enablePlugin("alice.bot-world", { confirmPermissions: true });
    await manager.enablePlugin("alice.no-botgroup", { confirmPermissions: true });

    // 2. 构造 505 个 Bot（含禁用 Bot、含敏感路径/邮箱/webhook/知识库路径字段）与 35 个群
    const mockBots = Array.from({ length: 505 }, (_, idx) => ({
      id: `bot-${String(idx + 1).padStart(3, "0")}`,
      name:
        idx === 0
          ? "架构师 /Users/secret/alice@corp.com Lead"
          : idx === 1
            ? "资深前端"
            : idx === 2
              ? "资深后端"
              : `助手-${String(idx + 1).padStart(3, "0")}`,
      description: idx === 0 ? "负责架构 /home/demo-user/secret/doc.md 规划与把关" : `职能说明-${idx + 1}`,
      avatar: { mascot: "orca", accessory: "visor", palette: "ocean" },
      enabled: idx !== 104,
      executionMode: "direct",
      workspacePath: "/home/demo-user/secret-workspace",
      worktreeMode: "isolated",
      repoKnowledgePaths: ["/home/demo-user/secret-knowledge.md"],
      provider: idx === 0 ? "antigravity" : "codex",
      model: "claude-sonnet-4.6",
      permissionMode: "ask",
      taskTimeoutMs: 600_000,
      webhook: { enabled: true, url: "https://hook.internal.example/tok_secret" },
      hasHookToken: true,
      hookTokenPrefix: "tok_99",
      hasWebhookSecret: true,
      stats: { totalTasks: 0, activeTasks: 0, awaitingConfirmation: 0, knowledgeFileCount: 0 },
      skills: [],
      memoryPolicy: {},
      heartbeat: {},
      createdAt: new Date(nowMs).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
    }));

    // 为 bot-001 挂 35 个群（验证单智能体 groups 最多保留 32 个）
    const mockGroups = Array.from({ length: 35 }, (_, idx) => ({
      id: `grp-${String(idx + 1).padStart(2, "0")}`,
      name: idx === 0 ? "研发协作群 /data/secret/repo" : `协作群-${idx + 1}`,
      description: "",
      workspacePath: "/data/secret/repo",
      enabled: true,
      members:
        idx === 0
          ? [
              { botId: "bot-001", role: "lead" as const, handle: "rd-lead", focus: "架构" },
              { botId: "bot-002", role: "dev" as const, handle: "claude", focus: "前端" },
              { botId: "bot-003", role: "dev" as const, handle: "backend", focus: "后端" },
            ]
          : [{ botId: "bot-001", role: "specialist" as const, handle: `h-${idx + 1}`, focus: "测试" }],
      orchestration: {},
      createdAt: new Date(nowMs).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
    }));

    // 校验 buildSanitizedBotRoster 上限与严格脱敏
    const rosterDefault = buildSanitizedBotRoster(mockBots as never, mockGroups as never);
    assert.equal(rosterDefault.length, 500, "花名册硬上限必须为 500 条");
    assert.equal(rosterDefault.some((b) => b.id === "bot-105"), false, "默认应过滤已禁用 Bot");
    const serializedRoster = JSON.stringify(rosterDefault);
    assert.equal(serializedRoster.includes("/home/demo-user"), false, "严禁透出本机绝对路径");
    assert.equal(serializedRoster.includes("/Users/secret"), false, "严禁透出绝对路径");
    assert.equal(serializedRoster.includes("alice@corp.com"), false, "严禁透出完整邮箱");
    assert.equal(serializedRoster.includes("tok_secret"), false, "严禁透出 webhook 密钥");
    assert.equal(serializedRoster.includes("secret-knowledge"), false, "严禁透出知识库路径");

    const bot001Item = rosterDefault.find((b) => b.id === "bot-001")!;
    assert.equal(bot001Item.groups.length, 32, "单只智能体 groups 最多保留 32 个群");
    assert.equal(bot001Item.role, "负责架构 doc.md 规划与把关");
    assert.equal(bot001Item.groups[0]?.handle, "rd-lead");

    // 3. 验证三层归属解析优先级（内存实时绑定 > 持久化索引 > 标题反查）与 5s TTL 缓存
    let listBotsDiskCalls = 0;
    let fakeNowMs = nowMs;
    const attributionService = new BotAttributionService({
      now: () => fakeNowMs,
      cacheTtlMs: 5_000,
      taskBotStore: {
        listBots: async () => {
          listBotsDiskCalls += 1;
          return mockBots.slice(0, 3) as never;
        },
        listChatThreads: async (botId) =>
          botId === "bot-002"
            ? [{ id: "t-1", botId, title: "单聊", status: "idle", sessionId: "s-persisted-chat", messageCount: 1, createdAt: "", updatedAt: "" }]
            : [],
        listTasks: async () => ({ items: [], total: 0, offset: 0, limit: 10 }),
        getTask: async () => undefined,
      },
      taskBotService: {
        getActiveSessionAttributions: () => [
          { sessionId: "s-mem-taskbot", botId: "bot-003" },
        ],
      },
      botGroupService: {
        getActiveSessionAttributions: () => [
          { sessionId: "s-mem-group", groupId: "grp-01", botId: "bot-001", botName: "架构师", botRole: "lead" },
        ],
        store: {
          listGroups: async () => mockGroups.slice(0, 1) as never,
          getMemberSessions: async () => ({
            "bot-002": {
              botId: "bot-002",
              sessionId: "s-persisted-group",
              provider: "codex",
              bootstrapHash: "h",
              lastSeenSeq: 1,
              turnCount: 1,
              updatedAt: "",
            },
          }),
          getMemberSessionHistory: async () => [],
        },
      },
    });

    const tokenStore = new SessionTokenUsageStore();
    const mockSessions: RemoteSession[] = [
      // 1) 内存活跃群绑定（标题故意不同，验证优先级 1 压过标题反查）
      {
        id: "s-mem-group",
        title: "[群协作] 错误群名 · 资深前端",
        internalOrigin: "botgroup",
        provider: "antigravity",
        status: "running",
        workspacePath: "/home/demo-user/ws",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs).toISOString(),
        lastUpdatedAt: new Date(nowMs).toISOString(),
      } as unknown as RemoteSession,
      // 2) 内存活跃 TaskBot 绑定
      {
        id: "s-mem-taskbot",
        title: "[智能体] 随便标题",
        internalOrigin: "taskbot",
        provider: "codex",
        status: "running",
        workspacePath: "/home/demo-user/ws",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs).toISOString(),
        lastUpdatedAt: new Date(nowMs).toISOString(),
      } as unknown as RemoteSession,
      // 3) 持久化群成员绑定（重启后内存已空）
      {
        id: "s-persisted-group",
        title: "[群协作] 历史群名 · 任意名",
        internalOrigin: "botgroup",
        provider: "codex",
        status: "stopped",
        workspacePath: "/home/demo-user/ws",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs).toISOString(),
        lastUpdatedAt: new Date(nowMs).toISOString(),
      } as unknown as RemoteSession,
      // 4) 持久化 TaskBot 单聊绑定
      {
        id: "s-persisted-chat",
        title: "[智能体] 历史单聊",
        internalOrigin: "taskbot",
        provider: "codex",
        status: "stopped",
        workspacePath: "/home/demo-user/ws",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs).toISOString(),
        lastUpdatedAt: new Date(nowMs).toISOString(),
      } as unknown as RemoteSession,
      // 5) 标题反查兜底（群聊）
      {
        id: "s-title-group",
        title: "[群协作] 研发协作群 repo · 资深后端",
        internalOrigin: "botgroup",
        provider: "codex",
        status: "stopped",
        workspacePath: "/home/demo-user/ws",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs).toISOString(),
        lastUpdatedAt: new Date(nowMs).toISOString(),
      } as unknown as RemoteSession,
      {
        id: "s-secret-group", internalOrigin: "botgroup", status: "stopped", provider: "codex",
        title: "[群协作] 研发协作群 repo · 群原文秘密",
        prompt: "[群协作] 研发协作群 repo · 群原文秘密 后续内容",
        workspacePath: "/home/demo-user/ws", createdAt: new Date(nowMs).toISOString(),
      } as RemoteSession,
      // 6) 标题反查兜底（TaskBot）
      {
        id: "s-title-taskbot",
        title: "[智能体] 资深前端",
        internalOrigin: "taskbot",
        provider: "codex",
        status: "stopped",
        workspacePath: "/home/demo-user/ws",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs).toISOString(),
        lastUpdatedAt: new Date(nowMs).toISOString(),
      } as unknown as RemoteSession,
    ];

    const telemetry = new PluginTelemetryService({
      now: () => fakeNowMs,
      listSessions: () => mockSessions,
      getTokenUsage: (sid) => tokenStore.getSession(sid),
      getTokenUsageSnapshot: () => tokenStore.toSnapshot(),
      getProviders: () => [],
      getUsageLedgerSnapshot: () => ({ version: 1, sessions: {}, lightweight: [] } as never),
      getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
      resolveSessionAttributions: (list) => attributionService.resolveSessionAttributions(list),
      prepareAttributions: () => attributionService.ensureCacheWarm(),
    });

    const rpcService = new UserPluginRpcService({
      manager,
      telemetry,
      sessions: {
        listSessions: async () => ({
          items: mockSessions.filter(s => s.internalOrigin !== "botgroup").map((s) => telemetry.buildSanitizedSessionInfo(s)),
        }),
        getMessages: async () => [],
        createSession: async () => ({ sessionId: "x" }),
        sendMessage: async () => ({ messageId: "m" }),
      },
      botgroups: {
        listGroups: async () => [{ id: "grp-01", name: "研发协作群", memberCount: 3 }],
        listBots: (opts) => attributionService.listBots(opts),
        getMessages: async () => [
          { id: "m1", sender: "架构师", senderBotId: "bot-001", text: "ok", createdAt: new Date(nowMs).toISOString() },
        ],
        postMessage: async () => ({ messageId: "m2" }),
        listDeliverables: async () => [],
      },
    });
    const route = new UserPluginRouteService(manager, rpcService);

    // 验证 Bootstrap v4 与两份 .d.ts 同步
    assert.ok(HOST_BRIDGE_BOOTSTRAP_JS.includes("listBots:function(o){return ca(\"botgroups.listBots\",o);}"));
    const sdkRes = await route.handle({ method: "GET", pathname: "/user-plugins/sdk/api.d.ts" });
    const dtsText = String(sdkRes?.rawBody?.data ?? "");
    assert.ok(dtsText.includes("listBots(opts?: { includeDisabled?: boolean })"));
    assert.ok(dtsText.includes("senderBotId?: string"));
    assert.ok(dtsText.includes("botHandle?: string"));
    const assetDts = await fs.readFile(path.resolve("src/user-plugins/assets/rcodex-plugin-api.d.ts"), "utf8");
    assert.equal(dtsText, assetDts);

    // 权限拒绝校验：无 botgroup:read 不可调用 botgroups.listBots
    const deniedBotsRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.no-botgroup/rpc",
      body: { method: "botgroups.listBots", params: {} },
    });
    assert.equal(deniedBotsRes?.statusCode, 403);
    assert.equal(deniedBotsRes?.body.error, "PERMISSION_DENIED");

    // 正常调用 botgroups.listBots 与 botgroups.getMessages（含 senderBotId）
    const listBotsRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "botgroups.listBots", params: {} },
    });
    assert.equal(listBotsRes?.statusCode, 200);
    const rpcBots = listBotsRes?.body.data as Array<Record<string, unknown>>;
    assert.equal(rpcBots.length, 3);

    const msgsRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "botgroups.getMessages", params: { groupId: "grp-01" } },
    });
    assert.equal(msgsRes?.statusCode, 200);
    const msgs = msgsRes?.body.data as Array<Record<string, unknown>>;
    assert.equal(msgs[0]?.senderBotId, "bot-001");

    // 验证 telemetry.getLive 触发预热并在 5s TTL 内命中缓存（第 2 次调用不再扫盘）
    listBotsDiskCalls = 0;
    const liveRes1 = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "telemetry.getLive", params: { limit: 20 } },
    });
    assert.equal(liveRes1?.statusCode, 200);
    const callsAfterFirst = listBotsDiskCalls;
    assert.equal(callsAfterFirst, 1);

    fakeNowMs += 2_000;
    await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "telemetry.getLive", params: { limit: 20 } },
    });
    assert.equal(listBotsDiskCalls, 1, "5s TTL 缓存有效期内不得重复扫盘");

    const liveSessions = ((liveRes1?.body.data as Record<string, unknown>).sessions) as Array<Record<string, unknown>>;
    const byId = new Map(liveSessions.map((s) => [String(s.id), s]));

    assert.doesNotMatch(JSON.stringify(liveSessions), /群原文秘密|s-secret-group/);
    assert.equal(byId.get(groupTelemetryId("s-secret-group"))?.title, "协作群会话");
    assert.equal(byId.has("s-mem-group"), false);
    const group = byId.get(groupTelemetryId("s-mem-group"));
    assert.ok(group?.groupName && group.botName);
    assert.equal(group.title, `[群协作] ${group.groupName} · ${group.botName}`);

    assert.equal(byId.get("s-mem-taskbot")?.botId, "bot-003");
    assert.equal(byId.has("s-persisted-group"), false);

    assert.equal(byId.get("s-persisted-chat")?.botId, "bot-002");

    assert.equal(byId.has("s-title-group"), false);

    assert.equal(byId.get("s-title-taskbot")?.botId, "bot-002");

    // 验证 sessions.list 共用归属字段
    const sessListRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "sessions.list", params: { limit: 20 } },
    });
    assert.equal(sessListRes?.statusCode, 200);
    const sessItems = ((sessListRes?.body.data as Record<string, unknown>).items) as Array<Record<string, unknown>>;
    assert.equal(sessItems.some(s => s.sourceType === "botgroup"), false);
  });
});

test("workspace.gitLog 支持 merge commit (-m --first-parent) 变更文件提取且 selectActiveWorkspacePath 优先运行中/最近活跃工作区", async () => {
  const execFileAsync = promisify(execFile);
  const runGit = async (cwd: string, args: string[], extraEnv?: Record<string, string>) => {
    await execFileAsync("git", ["-C", cwd, ...args], {
      env: { ...process.env, ...extraEnv },
    });
  };

  await withTempEnv(async ({ pluginsDir, stateDir, skillsDir, workspaceDir }) => {
    const worldDir = path.join(pluginsDir, "alice.bot-world");
    await fs.mkdir(worldDir, { recursive: true });
    await fs.writeFile(
      path.join(worldDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "alice.bot-world",
        name: "Bot World",
        version: "1.2.1",
        description: "Bot World",
        engines: { gateway: ">=2.0.0" },
        profile: "sandboxed-ui",
        capabilities: ["workspace:read"],
      }),
    );

    const manager = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsDir,
      gatewayVersion: "2.0.7",
    });
    await manager.initialize();
    await manager.enablePlugin("alice.bot-world", { confirmPermissions: true });

    const repoDir = path.join(workspaceDir, "merge-repo");
    const earlyMainDir = path.join(workspaceDir, "early-main");
    const activeWorktreeDir = path.join(workspaceDir, "active-worktree");
    await Promise.all([
      fs.mkdir(repoDir, { recursive: true }),
      fs.mkdir(earlyMainDir, { recursive: true }),
      fs.mkdir(activeWorktreeDir, { recursive: true }),
    ]);

    const nowMs = Date.UTC(2026, 11, 9, 9, 0, 0);
    const t1 = new Date(nowMs - 3600_000).toISOString();
    const t2 = new Date(nowMs - 1800_000).toISOString();
    const t3 = new Date(nowMs - 600_000).toISOString();

    await runGit(repoDir, ["init", "-b", "main"]);
    await runGit(repoDir, ["config", "user.name", "Dev"]);
    await runGit(repoDir, ["config", "user.email", "dev@example.com"]);
    await fs.writeFile(path.join(repoDir, "README.md"), "# base\n");
    await runGit(repoDir, ["add", "README.md"]);
    await runGit(repoDir, ["commit", "-m", "chore: init"], { GIT_AUTHOR_DATE: t1, GIT_COMMITTER_DATE: t1 });

    // 分支提交并 --no-ff 合入 main，验证 merge commit 在 -m --first-parent 下不丢文件明细
    await runGit(repoDir, ["checkout", "-b", "feat/theater"]);
    await fs.writeFile(path.join(repoDir, "theater.ts"), "export const x = 1;\nexport const y = 2;\n");
    await fs.writeFile(path.join(repoDir, "panel.css"), ".stage { color: #fff; }\n");
    await runGit(repoDir, ["add", "theater.ts", "panel.css"]);
    await runGit(repoDir, ["commit", "-m", "feat: add theater"], { GIT_AUTHOR_DATE: t2, GIT_COMMITTER_DATE: t2 });

    await runGit(repoDir, ["checkout", "main"]);
    await runGit(
      repoDir,
      ["merge", "--no-ff", "feat/theater", "-m", "Merge branch 'feat/theater' into main"],
      { GIT_AUTHOR_DATE: t3, GIT_COMMITTER_DATE: t3 },
    );

    // 1. 验证 selectActiveWorkspacePath 跳过早期主仓与隐藏会话，优先选运行中或最新活跃目录
    const pickedRunning = selectActiveWorkspacePath(
      [
        {
          workspacePath: earlyMainDir,
          status: "stopped",
          lastUpdatedAt: new Date(nowMs - 86_400_000).toISOString(),
        },
        {
          workspacePath: "/outside/not-allowed",
          status: "running",
          lastUpdatedAt: new Date(nowMs).toISOString(),
        },
        {
          workspacePath: activeWorktreeDir,
          status: "running",
          lastUpdatedAt: new Date(nowMs - 10_000).toISOString(),
        },
      ],
      [workspaceDir],
    );
    assert.equal(pickedRunning, activeWorktreeDir);

    const pickedRecentStopped = selectActiveWorkspacePath(
      [
        {
          workspacePath: earlyMainDir,
          status: "stopped",
          lastUpdatedAt: new Date(nowMs - 86_400_000).toISOString(),
        },
        {
          workspacePath: activeWorktreeDir,
          status: "stopped",
          hiddenAt: new Date(nowMs).toISOString(),
          lastUpdatedAt: new Date(nowMs).toISOString(),
        },
        {
          workspacePath: repoDir,
          status: "stopped",
          lastUpdatedAt: new Date(nowMs - 5_000).toISOString(),
        },
      ],
      [workspaceDir],
    );
    assert.equal(pickedRecentStopped, repoDir);

    // 2. 验证 workspace.gitLog 对 merge commit 正确提取变更文件与行数
    const rpcService = new UserPluginRpcService({
      manager,
      now: () => nowMs,
      workspace: {
        getAllowedRoots: () => [workspaceDir],
        getActiveWorkspacePath: () => repoDir,
      },
    });
    const route = new UserPluginRouteService(manager, rpcService);

    const logRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.bot-world/rpc",
      body: { method: "workspace.gitLog", params: { sinceHours: 24, limit: 10, includeFiles: true } },
    });
    assert.equal(logRes?.statusCode, 200);
    const logData = logRes?.body.data as {
      isGitRepo: boolean;
      branch: string;
      commits: Array<{
        subject: string;
        filesChanged: number;
        insertions: number;
        files: Array<{ path: string; insertions: number; deletions: number }>;
      }>;
    };
    assert.equal(logData.isGitRepo, true);
    assert.equal(logData.branch, "main");
    const mergeCommit = logData.commits[0]!;
    assert.match(mergeCommit.subject, /Merge branch 'feat\/theater'/);
    assert.equal(mergeCommit.filesChanged, 2, "merge commit 必须返回合并变更文件数 2");
    assert.equal(mergeCommit.insertions, 3);
    assert.deepEqual(
      mergeCommit.files.map((f) => f.path).sort(),
      ["panel.css", "theater.ts"],
    );
  });
});

test("telemetry.getSummary 补齐 rankings.bots（渐进空态、多会话聚合、手动会话、脱敏与预热）且 SDK .d.ts 同步一致", async () => {
  await withTempEnv(async ({ pluginsDir, stateDir, skillsDir }) => {
    const nowMs = Date.UTC(2026, 11, 9, 10, 0, 0);
    const hourKey = new Date(nowMs).toISOString().slice(0, 13) + ":00:00.000Z";

    const pluginDir = path.join(pluginsDir, "alice.token-pulse");
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(
      path.join(pluginDir, USER_PLUGIN_MANIFEST_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        pluginApi: 1,
        id: "alice.token-pulse",
        name: "Token Pulse",
        version: "0.5.0",
        description: "Token Pulse",
        engines: { gateway: ">=2.0.0" },
        profile: "sandboxed-ui",
        capabilities: ["telemetry:read", "session:read"],
      }),
    );

    const manager = new UserPluginManager({
      pluginsDir,
      stateDir,
      skillsTargetDir: skillsDir,
      gatewayVersion: "2.0.7",
    });
    await manager.initialize();
    await manager.enablePlugin("alice.token-pulse", { confirmPermissions: true });

    const baseSessions: RemoteSession[] = [
      {
        id: "s-bot-1a",
        title: "[群协作] 研发群 · 铁血战马",
        internalOrigin: "botgroup",
        provider: "codex",
        modelOverride: "gpt-5",
        workspacePath: "/Users/abner/work/rcodex",
        status: "running",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs - 60_000).toISOString(),
        lastUpdatedAt: new Date(nowMs).toISOString(),
      } as unknown as RemoteSession,
      {
        id: "s-bot-1b",
        title: "[智能体] 铁血战马",
        internalOrigin: "taskbot",
        provider: "codex",
        modelOverride: "gpt-5",
        workspacePath: "/Users/abner/work/rcodex",
        status: "stopped",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs - 50_000).toISOString(),
        lastUpdatedAt: new Date(nowMs - 10_000).toISOString(),
      } as unknown as RemoteSession,
      {
        id: "s-manual-1",
        title: "手动修复样式",
        provider: "codex",
        modelOverride: "gpt-5",
        workspacePath: "/Users/abner/work/rcodex",
        status: "stopped",
        permissionMode: "ask",
        pid: null,
        createdAt: new Date(nowMs - 40_000).toISOString(),
        lastUpdatedAt: new Date(nowMs - 5_000).toISOString(),
      } as unknown as RemoteSession,
    ];

    const ledgerSnapshot = {
      version: 3 as const,
      sessions: {
        "s-bot-1a": { sessionId: "s-bot-1a", totalTokens: 600, lastTokens: 600, rawTotalTokens: 1000, updatedAt: new Date(nowMs).toISOString() },
        "s-bot-1b": { sessionId: "s-bot-1b", totalTokens: 300, lastTokens: 300, rawTotalTokens: 500, updatedAt: new Date(nowMs).toISOString() },
        "s-manual-1": { sessionId: "s-manual-1", totalTokens: 400, lastTokens: 400, rawTotalTokens: 400, updatedAt: new Date(nowMs).toISOString() },
        "lw:botgroup-router:p1:gpt-5": {
          sessionId: "lw:botgroup-router:p1:gpt-5",
          totalTokens: 200,
          lastTokens: 200,
          rawTotalTokens: 200,
          updatedAt: new Date(nowMs).toISOString(),
          meta: { kind: "lightweight" as const, usageSource: "botgroup" as const, channel: "botgroup-router" as const, model: "gpt-5", title: "路由调度" },
        },
        "s-archived-unknown": { sessionId: "s-archived-unknown", totalTokens: 150, lastTokens: 150, rawTotalTokens: 150, updatedAt: new Date(nowMs).toISOString() },
      },
      hourlyBuckets: { [hourKey]: 1650 },
      rawHourlyBuckets: { [hourKey]: 2250 },
      detailedHourlyBuckets: {
        [hourKey]: {
          "s-bot-1a": { totalTokens: 1000, inputTokens: 800, cachedInputTokens: 400, outputTokens: 200, reasoningOutputTokens: 0 },
          "s-bot-1b": { totalTokens: 500, inputTokens: 400, cachedInputTokens: 200, outputTokens: 100, reasoningOutputTokens: 0 },
          "s-manual-1": { totalTokens: 400, inputTokens: 300, cachedInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 0 },
          "lw:botgroup-router:p1:gpt-5": { totalTokens: 200, inputTokens: 180, cachedInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 0 },
          "s-archived-unknown": { totalTokens: 150, inputTokens: 100, cachedInputTokens: 0, outputTokens: 50, reasoningOutputTokens: 0 },
        },
      },
    };

    const pricingCatalog = {
      version: 1 as const,
      source: "fallback" as const,
      fetchedAt: new Date(nowMs).toISOString(),
      modelCount: 1,
      entries: {
        "gpt-5": {
          canonicalId: "gpt-5",
          providerId: "openai",
          modelId: "gpt-5",
          input: 1.25,
          output: 10,
          cacheRead: 0.125,
        },
      },
    };

    // 场景 1：无任何 Bot 归属时，rankings.bots 必须返回 [] 实现渐进隐藏
    const noBotTelemetry = new PluginTelemetryService({
      now: () => nowMs,
      listSessions: () => baseSessions,
      getTokenUsage: () => undefined,
      getTokenUsageSnapshot: () => ({ version: 1, sessions: {} }),
      getProviders: () => [],
      getUsageLedgerSnapshot: () => ledgerSnapshot,
      getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
      getPricingCatalog: () => pricingCatalog,
      resolveSessionAttributions: () => new Map(),
    });
    const noBotSummary = noBotTelemetry.getSummary({ period: "today" });
    assert.deepEqual(noBotSummary.rankings.bots, [], "无 Bot 归属会话时 rankings.bots 必须为空数组");

    // 场景 2：存在 Bot 归属时，验证多会话合并、手动会话归类、轻量化与未归属历史隔离、脱敏及 RPC 预热
    let preparedCount = 0;
    const withBotTelemetry = new PluginTelemetryService({
      now: () => nowMs,
      listSessions: () => baseSessions,
      getTokenUsage: () => undefined,
      getTokenUsageSnapshot: () => ({ version: 1, sessions: {} }),
      getProviders: () => [],
      getUsageLedgerSnapshot: () => ledgerSnapshot,
      getUsageHistorySupplement: () => ({ version: 1, entries: [] } as never),
      getPricingCatalog: () => pricingCatalog,
      prepareAttributions: async () => {
        preparedCount += 1;
      },
      resolveSessionAttributions: () => new Map([
        [
          "s-bot-1a",
          {
            botId: "bot-001",
            botName: "铁血战马 /Users/abner/secret.ts",
            groupId: "grp-01",
            groupName: "研发群 lead@corp.com",
            botHandle: "bot-mxcncpes",
          },
        ],
        [
          "s-bot-1b",
          {
            botId: "bot-001",
            botName: "铁血战马",
          },
        ],
      ]),
    });

    const rpcService = new UserPluginRpcService({
      manager,
      telemetry: withBotTelemetry,
    });
    const route = new UserPluginRouteService(manager, rpcService);

    const summaryRes = await route.handle({
      method: "POST",
      pathname: "/user-plugins/alice.token-pulse/rpc",
      body: { method: "telemetry.getSummary", params: { period: "today" } },
    });
    assert.equal(summaryRes?.statusCode, 200);
    assert.equal(preparedCount, 1, "telemetry.getSummary RPC 必须先预热归属缓存");

    const summaryRaw = JSON.stringify(summaryRes?.body.data);
    assert.equal(summaryRaw.includes("/Users/abner"), false, "rankings.bots 不得泄露宿主机路径");
    assert.equal(summaryRaw.includes("lead@corp.com"), false, "rankings.bots 不得泄露完整邮箱");

    const summaryData = summaryRes?.body.data as {
      rankings: {
        bots: Array<{
          id: string;
          label: string;
          sublabel: string;
          count: number;
          rawTokens: number;
          effectiveTokens: number;
          outputTokens: number;
          cacheHitRate?: number;
          estimatedCostUsd?: number;
          botId?: string;
          botHandle?: string;
          isManual?: boolean;
        }>;
      };
    };

    assert.equal(summaryData.rankings.bots.length, 2);
    const botRow = summaryData.rankings.bots[0]!;
    assert.equal(botRow.id, "bot-001");
    assert.equal(botRow.botId, "bot-001");
    assert.equal(botRow.botHandle, "bot-mxcncpes");
    assert.equal(botRow.sublabel, "@bot-mxcncpes");
    assert.equal(botRow.count, 2, "同一 Bot 的协作群与智能体会话应合并计数");
    assert.equal(botRow.rawTokens, 1500);
    assert.equal(botRow.outputTokens, 300);
    assert.equal(botRow.cacheHitRate, 50);
    assert.ok(typeof botRow.estimatedCostUsd === "number" && botRow.estimatedCostUsd > 0);

    const manualRow = summaryData.rankings.bots[1]!;
    assert.equal(manualRow.id, "__manual__");
    assert.equal(manualRow.label, "手动会话");
    assert.equal(manualRow.isManual, true);
    assert.equal(manualRow.count, 1, "轻量化调用与未知已删除会话不得混入手工会话");
    assert.equal(manualRow.rawTokens, 400);
    assert.equal(manualRow.outputTokens, 100);

    // 场景 3：SDK .d.ts 同步校验
    const sdkRes = await route.handle({ method: "GET", pathname: "/user-plugins/sdk/api.d.ts" });
    assert.equal(sdkRes?.statusCode, 200);
    const dtsText = String(sdkRes?.rawBody?.data ?? "");
    const assetDts = await fs.readFile(path.resolve("src/user-plugins/assets/rcodex-plugin-api.d.ts"), "utf8");
    assert.equal(dtsText, assetDts, "plugin-sdk-dts.ts 与 assets/rcodex-plugin-api.d.ts 必须逐字一致");
    assert.ok(dtsText.includes("liveInTps?: number;"));
    assert.ok(dtsText.includes("outSeries?: number[];"));
    assert.ok(dtsText.includes("inSeries?: number[];"));
    assert.ok(dtsText.includes("subagents?: Array<{"));
    assert.ok(dtsText.includes("bots: Array<{"));
    assert.ok(dtsText.includes("outputTokens: number;"));
  });
});

test("实时输入输出按八秒指数窗缓降，校准、原始秒桶和终态不受影响", () => {
  const tracker = new PluginLiveTpsTracker();
  const now = 1_800_000_000_000;
  const sessionId = "weighted-rate";
  const timestamp = new Date(now).toISOString();
  tracker.observeServerMessage({
    type: "session-output", sessionId, timestamp,
    payload: {
      sessionId, stream: "event", eventType: "thread/tokenUsage/updated",
      jsonPayload: { tokenUsage: {
        mode: "delta",
        turnUsage: { inputTokens: 300, outputTokens: 180, totalTokens: 480 },
        turnSpeed: { tokensPerSecond: 60, outputTokens: 180, generationMs: 3000 },
      } },
    },
  } as never, undefined, now);
  const metrics = (age: number) => tracker.computeSessionMetrics(sessionId, now + age * 1000);
  let prev = metrics(0);
  assert.equal(prev.currentTps, 60);
  assert.equal(prev.liveInTps, 134.5);
  for (let age = 1; age <= 7; age++) {
    const row = metrics(age);
    assert.ok(row.currentTps > 0 && row.currentTps < prev.currentTps);
    assert.ok(row.liveInTps > 0 && row.liveInTps < prev.liveInTps);
    assert.equal(row.avgTps, 60);
    assert.equal(row.peakTps, 60);
    assert.deepEqual(row.outSeries.slice(-3 - age), [60, 60, 60, ...Array(age).fill(0)]);
    assert.deepEqual(row.inSeries.slice(-1 - age), [300, ...Array(age).fill(0)]);
    assert.deepEqual(row.sparkline, row.outSeries.slice(-30));
    prev = row;
  }
  for (const age of [8, 11]) {
    assert.equal(metrics(age).currentTps, 0);
    assert.equal(metrics(age).liveInTps, 0);
  }
  tracker.observeServerMessage({
    type: "session-status", sessionId, timestamp,
    payload: { sessionId, status: "completed", session: { id: sessionId, status: "completed" } },
  } as never, undefined, now);
  assert.equal(metrics(0).currentTps, 0);
  assert.equal(metrics(0).liveInTps, 0);
});
