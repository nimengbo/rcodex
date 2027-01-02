import { ComputerUseBackend } from "../computer-use/computer-use-backend.js";
import { readComputerUseConfig } from "../computer-use/computer-use-config.js";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { AgentContentStore } from "../agent-content-store.js";
import { AccountFailoverCoordinator } from "../account-failover-coordinator.js";
import { AcpRuntimeSettingsStore } from "../acp-runtime-settings-store.js";
import { AntigravityAccountService } from "../antigravity-account-service.js";
import { AntigravityRuntimeClient } from "../antigravity-runtime-client.js";
import { AntigravityRuntimeInstaller } from "../antigravity-runtime-installer.js";
import { ClaudeAccountService, resolveClaudeAccountExecutable } from "../claude-account-service.js";
import { ClaudeCodeConfigService, testClaudeCodeConfig } from "../claude-code-config-service.js";
import { ClaudeCodeRuntimeClient } from "../claude-code-runtime-client.js";
import { ClaudeCodeUnifiedConfig } from "../claude-code-unified-config.js";
import { ClaudeRuntimeInstaller, setDefaultClaudeRuntimeInstaller } from "../claude-runtime-installer.js";
import { CliAutoProvisionService } from "../cli-auto-provision.js";
import { testVoiceServiceProviderConfig } from "../office/voice-provider.js";
import { discoverAllLocalClis } from "../cli-discovery.js";
import { CodexAccountService } from "../codex-account-service.js";
import { CodexExtensionService } from "../codex-extension-service.js";
import { clearCodexMcpOauthCallbackOverrides } from "../codex-mcp-oauth-migration.js";
import { CodexMemoryService } from "../codex-memory-service.js";
import { CodexOfficialAccountService } from "../codex-official-account-service.js";
import { CodexProviderArchiveTransfer } from "../codex-provider-archive-transfer.js";
import { inheritInitialCodexProvider } from "../codex-provider-import.js";
import { CodexProviderRuntimeClient } from "../codex-provider-runtime-client.js";
import { CodexProviderRuntimeConfig, formatCodexRuntimeKey } from "../codex-provider-runtime-config.js";
import { CodexProviderServices } from "../codex-provider-services.js";
import { invalidateCodexCommandDiscoveryCache } from "../codex-command.js";
import { CodexRuntimeInstaller } from "../codex-runtime-installer.js";
import { resolveCurrentCodexRuntime } from "../codex-runtime-route.js";
import { CodexSessionImportService } from "../codex-session-import.js";
import type { GatewayConfig } from "../config.js";
import { DeepSeekHarnessRuntimeClient } from "../deepseek-harness-runtime-client.js";
import { DevecoCodeRuntimeClient } from "../deveco-code-runtime-client.js";
import { DevecoCodeRuntimeInstaller } from "../deveco-code-runtime-installer.js";
import { DevecoAccountService } from "../deveco-account-service.js";
import { McpOauthCallbackProxy } from "../mcp-oauth-callback-proxy.js";
import { NewApiProviderUsageService } from "../newapi-provider-usage.js";
import type { GatewayPersistence } from "../persistence.js";
import { PiModelCatalogService } from "../pi-agent-model-catalog.js";
import { PiAgentRuntimeClient } from "../pi-agent-runtime-client.js";
import { PiAgentSdkInstaller } from "../pi-agent-sdk-installer.js";
import { resolveCodexArchiveProviderId, type StoredProviderConfig } from "../provider-config.js";
import {
  discoverCodexModelOptions,
  discoverHttpModelOptions,
} from "../provider-model-discovery-adapters.js";
import { ProviderModelDiscoveryService } from "../provider-model-discovery-service.js";
import { ProviderUsageService } from "../provider-usage.js";
import type { SessionStore } from "../session-store.js";
import { UnifiedProviderConfigService } from "../unified-provider-config-service.js";

export interface GatewayRuntimesBootstrapDeps {
  config: GatewayConfig;
  dataDirectoryPath: string;
  persistence: GatewayPersistence;
  sessionStore: SessionStore;
  agentContentStore: AgentContentStore;
  invalidateConsoleDerivedCaches: () => void;
}

/**
 * 装配全部 Provider 配置、各引擎 Runtime 客户端、安装器、账号服务与统一模型发现服务。
 */
export async function createGatewayRuntimes(deps: GatewayRuntimesBootstrapDeps) {
  const {
    config,
    dataDirectoryPath,
    persistence,
    sessionStore,
    agentContentStore,
    invalidateConsoleDerivedCaches,
  } = deps;

  const firstProviderInstall = !persistence.hasProviderConfigs()
    && !persistence.loadCodexProviderConfig()
    && !persistence.loadClaudeCodeConfig();
  const claudeCodeConfigService = new ClaudeCodeConfigService(config, persistence);
  const unifiedProviderService = new UnifiedProviderConfigService(persistence);
  const cliAutoProvisionService = new CliAutoProvisionService({
    stateFilePath: path.join(dataDirectoryPath, "cli-auto-provision.json"),
    unifiedProviderService,
  });
  cliAutoProvisionService.attachProviderLifecycleHooks();
  const inheritedCodex = await inheritInitialCodexProvider(
    firstProviderInstall,
    config.codexConfigPath,
    unifiedProviderService,
  ).catch(() => console.warn("[codex-import] 未能继承本机配置；可在 Provider 管理中手动导入。"));
  const codexDismissed = cliAutoProvisionService.isDismissed("codex");
  const officialCodexProvider = codexDismissed
    ? (unifiedProviderService.findFirstByType("codex")
        ? unifiedProviderService.get(unifiedProviderService.findFirstByType("codex")!.id)
        : undefined)
    : unifiedProviderService.ensureOfficialCodexProvider(
        firstProviderInstall && !inheritedCodex,
      );
  const codexRuntimeConfig = new CodexProviderRuntimeConfig(config);
  const legacyCodexSessionsRoot = path.join(path.dirname(config.codexConfigPath), "sessions");
  let resolveActiveCodexAccountId: (() => string) | undefined;
  let codexOfficialAccountService: CodexOfficialAccountService | undefined;
  const codexImportService = new CodexSessionImportService(() => {
    const dirs: string[] = [];
    const slotIds = codexOfficialAccountService?.listSlotsActiveFirst().map((slot) => slot.id) ?? ["default"];
    for (const provider of unifiedProviderService.getAllProviders()) {
      if (provider.type === "codex") {
        for (const slotId of slotIds) {
          dirs.push(path.join(codexRuntimeConfig.homePath(formatCodexRuntimeKey(provider.id, slotId)), "sessions"));
        }
      } else if (provider.type === "openai-compatible") {
        dirs.push(path.join(codexRuntimeConfig.homePath(provider.id), "sessions"));
      }
    }
    dirs.push(legacyCodexSessionsRoot);
    return dirs;
  });
  const codexArchiveTransfer = new CodexProviderArchiveTransfer(
    legacyCodexSessionsRoot,
    (threadId) => codexImportService.findArchivePathByThreadId(threadId),
  );
  const mcpOauthCallbackProxy = new McpOauthCallbackProxy();
  const claudeCodeUnifiedConfig = new ClaudeCodeUnifiedConfig(
    unifiedProviderService,
    claudeCodeConfigService,
  );

  const appServerClient = new CodexProviderRuntimeClient(config, {
    getProviders: () => unifiedProviderService.getAllProviders(),
    getProvider: (id) => unifiedProviderService.getStoredSnapshot(id),
    getSessions: () => sessionStore.listSessions(),
    resolveActiveAccountId: () => resolveActiveCodexAccountId?.(),
    runtimeConfig: codexRuntimeConfig,
    refreshRuntimeConfig: () => refreshCodexRuntimeConfig(),
    hasArchive: async (threadId) => Boolean(await codexImportService.findArchivePathByThreadId(threadId)),
    recoverArchive: async (threadId, providerId, homePath) => {
      await codexArchiveTransfer.recover(threadId, providerId, homePath);
      codexImportService.invalidateArchiveIndex();
    },
    resolveUnboundThread: async (threadId) => {
      const archive = await codexImportService.findArchivePathByThreadId(threadId);
      if (!archive) return undefined;
      const providers = unifiedProviderService.getAllProviders()
        .filter((p) => p.type === "codex" || p.type === "openai-compatible");
      const slotIds = codexOfficialAccountService?.listSlotsActiveFirst().map((slot) => slot.id) ?? ["default"];
      for (const provider of providers) {
        if (provider.type === "codex") {
          for (const slotId of slotIds) {
            const key = formatCodexRuntimeKey(provider.id, slotId);
            if (archive.startsWith(`${codexRuntimeConfig.homePath(key)}${path.sep}`)) {
              return key;
            }
          }
        } else if (archive.startsWith(`${codexRuntimeConfig.homePath(provider.id)}${path.sep}`)) {
          return provider.id;
        }
      }
      const metadata = await codexImportService.loadMetadataByThreadId(threadId);
      // 未绑定的历史仅能根据明确的归档归属恢复，不能猜测为当前默认服务。
      return resolveCodexArchiveProviderId(providers, metadata?.modelProvider);
    },
  });

  const codexRuntimeInstaller = new CodexRuntimeInstaller(
    config.codexRuntimeDir ?? path.join(path.dirname(config.piAgentRuntimeDir), "codex"),
  );
  const claudeRuntimeInstaller = new ClaudeRuntimeInstaller(
    config.claudeRuntimeDir ?? path.join(path.dirname(config.piAgentRuntimeDir), "claude-code"),
  );
  setDefaultClaudeRuntimeInstaller(claudeRuntimeInstaller);
  let resolveActiveAntigravityAccount:
    | (() => { accountId: string; envOverrides?: NodeJS.ProcessEnv })
    | undefined;
  let resolveAntigravityAccountEnv:
    | ((accountId: string) => NodeJS.ProcessEnv | undefined)
    | undefined;
  const antigravityRuntimeInstaller = new AntigravityRuntimeInstaller({
    resolveActiveAccount: () => resolveActiveAntigravityAccount?.(),
  });
  const devecoCodeRuntimeInstaller = new DevecoCodeRuntimeInstaller();
  // DevEco Code 的登录态由 CLI 自己的本地凭据文件承载，服务只负责授权与落盘；
  // installer 仅用于状态页展示"是否已安装 DevEco Code CLI"。
  const devecoAccountService = new DevecoAccountService({
    installer: devecoCodeRuntimeInstaller,
  });
  // 保活：每 60 秒检查一次登录态，按 5 分钟窗口提前续期。
  // CLI 只在 access token 过期时才自刷新，网关提前续上可避免双方轮换 refresh token 互相踢掉。
  // 测试实例可用 RCODEX_DEVECO_KEEPALIVE=off 关掉保活：它续期会轮换 refresh token，
  // 与正在使用的生产实例共用同一份凭据时可能把对方的登录态踢掉。
  if (process.env.RCODEX_DEVECO_KEEPALIVE !== "off") {
    const devecoKeepAliveTimer = setInterval(() => {
      void devecoAccountService.getStatus().catch(() => undefined);
    }, 60_000);
    devecoKeepAliveTimer.unref?.();
  }
  function refreshCodexRuntimeConfig() {
    invalidateCodexCommandDiscoveryCache();
    const resolved = resolveCurrentCodexRuntime(codexRuntimeInstaller.runtimeDir);
    config.codexCommand = resolved.executable;
    config.codexCommandArgs = resolved.argumentPrefix;
    config.codexCommandDisplay = resolved.displayCommand;
    config.codexRuntimeAvailable = resolved.available;
    config.codexRuntimeSource = resolved.source;
    codexRuntimeConfig.invalidateBundledCatalog();
    invalidateConsoleDerivedCaches();
    return resolved;
  }

  // Codex 改为真正按需懒启动：启动期不再强制拉起 app-server，未安装 Codex 时也不影响 Gateway 启动。
  const resolveCodexProviderId = (): string | undefined =>
    officialCodexProvider?.id ?? unifiedProviderService.findFirstByType("codex")?.id;
  const officialCodexConfigPath = officialCodexProvider
    ? path.join(codexRuntimeConfig.homePath(officialCodexProvider.id), "config.toml")
    : "";
  if (officialCodexConfigPath) {
    await clearCodexMcpOauthCallbackOverrides(officialCodexConfigPath);
  }
  const codexProviderServices = new CodexProviderServices(
    config,
    appServerClient,
    () => unifiedProviderService.getAllProviders(),
  );
  const codexMemoryService = new CodexMemoryService(appServerClient);
  const legacyCodexExtensionService = new CodexExtensionService(appServerClient);
  const codexExtensionService = legacyCodexExtensionService;
  const accountFailoverCoordinator = new AccountFailoverCoordinator({
    stateFilePath: path.join(dataDirectoryPath, "account-failover-state.json"),
  });
  const codexAccountService = new CodexAccountService(appServerClient, {
    onSnapshotUpdated: ({ providerConfigId, accountId, usage, nowMs }) => {
      if (!usage.supported || usage.rateLimits.length === 0) return;
      const resolvedAccountId = providerConfigId
        ? accountId
        : (codexOfficialAccountService?.getActiveAccountId() ?? accountId);
      const targetProviderId = providerConfigId ?? resolveCodexProviderId();
      if (!targetProviderId) return;
      accountFailoverCoordinator.reconcileCodexQuotaCooldown({
        providerConfigId: targetProviderId,
        accountId: resolvedAccountId,
        rateLimits: usage.rateLimits,
        nowMs,
      });
    },
  });
  codexOfficialAccountService = new CodexOfficialAccountService({
    metadataFilePath: path.join(dataDirectoryPath, "codex-official-accounts.json"),
    runtime: appServerClient,
    failoverCoordinator: accountFailoverCoordinator,
    onAuthChanged: (event, cacheOnly) => {
      invalidateConsoleDerivedCaches();
      if (event === "switch") {
        // 切号只清理缺省路由键，保留各槽位隔离缓存（展示时动态覆写 isActive），避免非激活槽位反复冷启动。
        codexAccountService.clearDefaultRouteCache();
        providerUsageService.clearDefaultCodexRouteCache();
      } else {
        codexAccountService.clearCache();
        providerUsageService.clearCodexCache();
      }
      lastCodexDiscovered = undefined;
      if (!cacheOnly && (event === "login" || event === "switch")) {
        for (const provider of unifiedProviderService.getAllProviders()) {
          if (provider.type === "codex" && provider.enabled) {
            void modelDiscovery.getModels(provider, true).catch(() => undefined);
          }
        }
      }
    },
  });
  resolveActiveCodexAccountId = () => codexOfficialAccountService!.getActiveAccountId();
  const legacyProviderUsageService = new NewApiProviderUsageService(() =>
    unifiedProviderService.findFirstByType("openai-compatible"),
  );
  const providerUsageService = new ProviderUsageService(
    unifiedProviderService,
    codexAccountService,
    {
      codexOfficialAccount: codexOfficialAccountService,
      disposeCodexAccountRuntime: (providerId, accountId) =>
        appServerClient.disposeAccountRuntime(providerId, accountId),
    },
  );
  codexOfficialAccountService.setFailoverSupport({
    coordinator: accountFailoverCoordinator,
    getCachedSlotRateLimits: (providerId, accountId) =>
      codexAccountService.getCachedSnapshotForAccount(providerId, accountId)?.rateLimits,
    refreshFailedSlotRateLimits: (providerId, accountId) => {
      void codexAccountService.getSnapshotForAccount(providerId, accountId, true, "auto").catch(() => undefined);
    },
  });
  accountFailoverCoordinator.registerRuntime("codex", "default", {
    getActiveAccountId: () => codexOfficialAccountService!.getActiveAccountId(),
    getManualSwitchRevision: () => codexOfficialAccountService!.getManualSwitchRevision(),
    getCandidates: (_scopeKey, providerId) => {
      const targetId = providerId ?? resolveCodexProviderId();
      return targetId ? codexOfficialAccountService!.getFailoverCandidates(targetId) : [];
    },
    switchToAccount: (targetAccountId, failedAccountId, providerId) => {
      const targetId = providerId ?? resolveCodexProviderId();
      if (!targetId) return;
      codexOfficialAccountService!.switchAccountForFailover(
        targetId,
        targetAccountId,
        failedAccountId,
      );
    },
  });
  const claudeCodeClient = new ClaudeCodeRuntimeClient(config, undefined, () =>
    claudeCodeUnifiedConfig.getRuntimeConfig(),
  );
  const claudeAccountService = new ClaudeAccountService({
    resolveExecutable: ({ command }) =>
      resolveClaudeAccountExecutable(command, claudeRuntimeInstaller.findInstalledSync()?.entryPath),
    onCredentialsChanged: () => {
      claudeCodeClient.closeWarmSessions();
      rediscoverClaudeModels();
    },
  });
  const piAgentSdkInstaller = new PiAgentSdkInstaller(config.piAgentRuntimeDir);
  const piModelCatalogService = new PiModelCatalogService();
  const piAgentClient = new PiAgentRuntimeClient(
    config,
    () => unifiedProviderService.findFirstByType("pi-agent"),
    { sdkInstaller: piAgentSdkInstaller, contentStore: agentContentStore },
  );
  const deepseekHarnessClient = new DeepSeekHarnessRuntimeClient(config, () =>
    unifiedProviderService.findFirstByType("deepseek-harness"),
  );
  const acpRuntimeSettingsStore = new AcpRuntimeSettingsStore(
    path.join(dataDirectoryPath, "acp-runtime-settings.json"),
    config.acpMaxProcesses,
  );
  const initialAcpMaxProcesses = acpRuntimeSettingsStore.loadSync().acpMaxProcesses;
  const antigravityClient = new AntigravityRuntimeClient({
    autoReplenishWarmStandby: true,
    maxProcesses: initialAcpMaxProcesses,
    resolveActiveAccountId: () => resolveActiveAntigravityAccount?.().accountId ?? "default",
    resolveAccountEnvOverrides: (accountId) => resolveAntigravityAccountEnv?.(accountId),
    resolveEnvOverrides: () => resolveActiveAntigravityAccount?.().envOverrides,
  });
  const antigravityAccountService = new AntigravityAccountService({
    installer: antigravityRuntimeInstaller,
    runtimeClient: antigravityClient,
    metadataFilePath: path.join(dataDirectoryPath, "antigravity-account-meta.json"),
    profilesDir: path.join(dataDirectoryPath, "antigravity-profiles"),
    failoverCoordinator: accountFailoverCoordinator,
    onAuthChanged: (event, cacheOnly) => {
      invalidateConsoleDerivedCaches();
      if (!cacheOnly && (event === "login" || event === "switch")) {
        for (const provider of unifiedProviderService.getAllProviders()) {
          if (provider.type === "antigravity" && provider.enabled) {
            void modelDiscovery.getModels(provider, true).catch(() => undefined);
          }
        }
      }
    },
  });
  resolveActiveAntigravityAccount = () => antigravityAccountService.getActiveAccountContext();
  resolveAntigravityAccountEnv = (accountId) =>
    antigravityAccountService.getEnvOverridesForAccount(accountId);
  accountFailoverCoordinator.registerRuntime("antigravity", "antigravity", {
    getActiveAccountId: () => antigravityAccountService.getActiveAccountContext().accountId,
    getCandidates: (scopeKey) => antigravityAccountService.getFailoverCandidates(scopeKey),
    switchToAccount: (targetAccountId, failedAccountId) => {
      antigravityAccountService.switchAccountForFailover(targetAccountId, failedAccountId);
    },
  });
  // deveco CLI 在 HOME 目录下只返回降级模型目录（deveco/glm-5），探测必须使用非 HOME 的独立空目录。
  const devecoCodeProbeCwd = path.join(dataDirectoryPath, "deveco-code-probe");
  mkdirSync(devecoCodeProbeCwd, { recursive: true });
  const devecoCodeClient = new DevecoCodeRuntimeClient({
    autoReplenishWarmStandby: true,
    cwd: devecoCodeProbeCwd,
    maxProcesses: initialAcpMaxProcesses,
  });
  acpRuntimeSettingsStore.bindApplier((nextMaxProcesses) => {
    antigravityClient.setMaxProcesses(nextMaxProcesses);
    devecoCodeClient.setMaxProcesses(nextMaxProcesses);
  });

  function modelDiscoveryProviders(): StoredProviderConfig[] {
    return unifiedProviderService.getAllProviders();
  }
  const modelDiscovery: ProviderModelDiscoveryService = new ProviderModelDiscoveryService({
    getProviders: modelDiscoveryProviders,
    runtimeVersion: `${config.gatewayVersion}/codex-0.169.0/pi-0.85.1`,
    onRefresh: (providerId, models) => {
      console.info("[model-discovery]", JSON.stringify({
        providerId,
        modelCount: models.length,
        reasoningModels: models.filter((model) => model.reasoning?.status === "supported").length,
      }));
      const provider = unifiedProviderService.getStoredSnapshot(providerId);
      if (provider?.type === "openai-compatible") {
        codexRuntimeConfig.setDiscoveredModels(providerId, models);
      }
    },
  });
  let lastCodexDiscovered:
    | { providerId: string; accountId: string; at: number; models: import("../runtime-models.js").RuntimeModelOption[] }
    | undefined;
  modelDiscovery.register("codex", (provider, signal) => {
    const accountId = resolveActiveCodexAccountId?.() ?? "default";
    const cached = lastCodexDiscovered;
    if (cached && cached.providerId === provider.id && cached.accountId === accountId && Date.now() - cached.at < 5_000) {
      lastCodexDiscovered = undefined;
      return Promise.resolve(cached.models);
    }
    return discoverCodexModelOptions(appServerClient, signal, provider.id);
  });
  modelDiscovery.register("openai-compatible", discoverHttpModelOptions);
  modelDiscovery.register("claude-code", (provider, signal) => {
    if (provider.type !== "claude-code") throw new Error("invalid_provider_type");
    if (provider.baseUrl?.trim()) return discoverHttpModelOptions(provider, signal);
    return claudeCodeClient.discoverModels(provider, signal);
  });
  modelDiscovery.register("pi-agent", (provider, signal) => {
    if (provider.type !== "pi-agent") throw new Error("invalid_provider_type");
    return piAgentClient.discoverModels(provider, signal);
  });
  modelDiscovery.register("deepseek-harness", (provider, signal) => {
    if (provider.type !== "deepseek-harness") throw new Error("invalid_provider_type");
    return deepseekHarnessClient.discoverModels(provider, signal);
  });
  // Antigravity 模型刷新：仅按当前激活账号探测一次并复用 warmStandby，严禁多账号轮询。
  let lastAntigravityDiscovered:
    | { at: number; models: import("../runtime-models.js").RuntimeModelOption[] }
    | undefined;
  // Provider 刷新接口仍走统一发现服务；若刚经由 refreshModels 探测成功则直接复用当次结果，避免二次冷启。
  modelDiscovery.register("antigravity", (_provider, signal) => {
    const cached = lastAntigravityDiscovered;
    if (cached && Date.now() - cached.at < 5_000) {
      lastAntigravityDiscovered = undefined;
      return Promise.resolve(cached.models);
    }
    return antigravityClient.discoverModels(signal);
  });
  modelDiscovery.register("deveco-code", (_provider, signal) => devecoCodeClient.discoverModels(signal));

  unifiedProviderService.registerModelRefresher("antigravity", async (provider) => {
    if (!provider.enabled) {
      throw new Error("antigravity_provider_disabled");
    }
    const status = await antigravityAccountService!.getStatus(false);
    if (!status.installed) {
      throw new Error("antigravity_not_installed");
    }
    if (!status.loggedIn) {
      throw new Error("antigravity_not_logged_in");
    }
    const models = await antigravityClient.discoverModels(AbortSignal.timeout(15_000));
    if (models.length === 0) {
      throw new Error("antigravity_models_discovery_empty");
    }
    lastAntigravityDiscovered = { at: Date.now(), models };
    return models.map((model) => model.id);
  });

  unifiedProviderService.registerModelRefresher("claude-code", async (provider) => {
    if (!provider.enabled) throw new Error("claude_provider_disabled");
    const models = await claudeCodeClient.discoverModels(provider, AbortSignal.timeout(15_000));
    if (models.length === 0) throw new Error("claude_models_discovery_empty");
    return models.map((model) => model.id);
  });
  /** 登录态或 SDK 变化后重新获取模型，否则此前失败的结果会按退避时间继续生效。 */
  function rediscoverClaudeModels(): void {
    for (const provider of unifiedProviderService.getAllProviders()) {
      if (provider.type === "claude-code" && provider.enabled && !provider.baseUrl?.trim()) {
        void modelDiscovery.getModels(provider, true).catch(() => console.warn("[claude-account] 刷新模型失败"));
      }
    }
  }

  unifiedProviderService.registerRuntimeTester("claude-code", (provider) =>
    testClaudeCodeConfig(provider),
  );
  unifiedProviderService.registerRuntimeTester("pi-agent", (provider) =>
    piAgentClient.testConfig(provider),
  );
  unifiedProviderService.registerRuntimeTester("antigravity", () => antigravityClient.testConfig());
  unifiedProviderService.registerRuntimeTester("deveco-code", () => devecoCodeClient.testConfig());
  unifiedProviderService.registerRuntimeTester("voice-service", (provider) =>
    testVoiceServiceProviderConfig(provider),
  );
  unifiedProviderService.registerRuntimeTester("deepseek-harness", async (provider) => {
    if (!provider.enabled) return { ok: false, message: "deepseek_harness_disabled" };
    return deepseekHarnessClient.testConfig(provider);
  });
  unifiedProviderService.registerModelRefresher("deepseek-harness", async (provider) => {
    if (!provider.enabled || !provider.baseUrl?.trim()) return [];
    return deepseekHarnessClient.refreshModels(provider);
  });
  unifiedProviderService.registerRuntimeTester("codex", async (provider) => {
    if (!provider.enabled) return { ok: false, message: "session_provider_config_disabled" };
    const account = await appServerClient.request<{ account?: unknown }>("account/read", {
      providerConfigId: provider.id,
      refreshToken: false,
    });
    return { ok: Boolean(account.account), message: account.account ? "官方账号已登录" : "请先登录官方 Codex 账号" };
  });
  unifiedProviderService.registerModelRefresher("codex", async (provider) => {
    const accountId = resolveActiveCodexAccountId?.() ?? "default";
    const models = await discoverCodexModelOptions(
      appServerClient,
      AbortSignal.timeout(15_000),
      provider.id,
    );
    if (models.length === 0) return [];
    lastCodexDiscovered = { providerId: provider.id, accountId, at: Date.now(), models };
    return models.map((model) => model.id);
  });
  // DevEco 的模型目录由 CLI 的 ACP 会话提供，走与 codex 相同的 modelDiscovery 通道：
  // 刷新结果写回 provider.models，Console 用统一的模型编辑器展示。
  unifiedProviderService.registerModelRefresher("deveco-code", async (provider) =>
    (await modelDiscovery.getModels(provider, true)).map((model) => model.id),
  );

  // 启动期纯本地只读扫描 + 首启幂等自动装配（无网络阻塞，不触发 /quota，尊重删禁墓碑）。
  const discoveryStartedAt = Date.now();
  const discoveredClis = discoverAllLocalClis();
  const codexResolvedAtStart = resolveCurrentCodexRuntime(codexRuntimeInstaller.runtimeDir);
  const claudeSdkAtStart = claudeRuntimeInstaller.findInstalledSync();
  const claudeReadyAtStart = Boolean(claudeSdkAtStart);
  const startupProvisioned = cliAutoProvisionService.provisionAvailableClis({
    codex: codexResolvedAtStart.available,
    "claude-code": claudeReadyAtStart,
    antigravity: Boolean(discoveredClis.antigravity.executable),
  });
  const discoveryDurationMs = Date.now() - discoveryStartedAt;
  const claudeSummary = claudeSdkAtStart
    ? `ready(${claudeSdkAtStart.source})`
    : discoveredClis["claude-code"].executable
      ? `needs_sdk(${discoveredClis["claude-code"].source})`
      : "not_found";
  console.info(
    `[cli-discovery] 启动扫描完成 (${discoveryDurationMs}ms): codex=${codexResolvedAtStart.available ? codexResolvedAtStart.source : "none"}, claude-code=${claudeSummary}, antigravity=${discoveredClis.antigravity.source}${startupProvisioned.length > 0 ? `, autoProvisioned=[${startupProvisioned.map((item) => item.runtimeId).join(",")}]` : ""}`,
  );

  return {
    computerUse: new ComputerUseBackend(config.computerUse ?? readComputerUseConfig({}), dataDirectoryPath),
    unifiedProviderService,
    cliAutoProvisionService,
    officialCodexProvider,
    officialCodexConfigPath,
    codexRuntimeConfig,
    codexImportService,
    mcpOauthCallbackProxy,
    claudeCodeUnifiedConfig,
    appServerClient,
    codexRuntimeInstaller,
    claudeRuntimeInstaller,
    antigravityRuntimeInstaller,
    devecoCodeRuntimeInstaller,
    refreshCodexRuntimeConfig,
    codexProviderServices,
    codexMemoryService,
    legacyCodexExtensionService,
    codexExtensionService,
    codexAccountService,
    codexOfficialAccountService,
    accountFailoverCoordinator,
    legacyProviderUsageService,
    providerUsageService,
    claudeCodeClient,
    piAgentSdkInstaller,
    piModelCatalogService,
    piAgentClient,
    deepseekHarnessClient,
    antigravityClient,
    antigravityAccountService,
    devecoAccountService,
    claudeAccountService,
    rediscoverClaudeModels,
    devecoCodeClient,
    acpRuntimeSettingsStore,
    modelDiscovery,
  };
}
