import { gatewayProxyService } from "./network-proxy-service.js";
import { MarketService } from "./templates/market-service.js";
import { MarketTransport } from "./templates/market-transport.js";
import { artifactHomeResolver } from "./taskbot-session-artifacts.js";
import { createWorktreeReclaimer } from "./storage-worktree-reclaim.js";
import { PushDeviceStore } from "./push-device-store.js";
import { ApnsPushService } from "./apns-push-service.js";
import { setCallObserver } from "./llm-call-observer.js";
import { StorageGovernanceService } from "./storage-governance-service.js";
import { blockedGroupSession, isGroupEvent, groupSessionRoute } from "./botgroup/session-isolation.js";
import { createHash } from "node:crypto";
import { createGatewayComputerUse } from "./bootstrap/gateway-computer-use.js";
import http from "node:http";
import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AccountProfileStore } from "./account-profile-store.js";
import { AppUsageRegistry } from "./app-usage-registry.js";
import { AssistantApiTools } from "./assistant-api-tools.js";
import { AssistantSessionPolicyService } from "./assistant-session-policy.js";
import { AssistantSessionRuntime } from "./assistant-session-runtime.js";
import {
  extractTokenFromRequest,
  getWeakAuthTokenWarning,
  isAuthorizedRequest,
} from "./auth.js";
import {
  AuthRateLimiter,
  checkProtectedHttpAuth,
} from "./auth-rate-limiter.js";
import {
  ConsoleQrLoginStore,
  loadOrCreateGatewayInstanceId,
} from "./console-qr-login.js";
import { handleConsoleQrProtectedRoutes } from "./routes/console-qr-login-routes.js";
import { createGatewayChannelsAndSchedules } from "./bootstrap/gateway-channels-bootstrap.js";
import { createGatewayConsoleDashboard } from "./bootstrap/gateway-console-dashboard.js";
import { createGatewayRuntimes } from "./bootstrap/gateway-runtimes-bootstrap.js";
import { createGatewayStores } from "./bootstrap/gateway-stores-bootstrap.js";
import { createDesktopWorkerLifecycle } from "./desktop-worker-lifecycle.js";
import { acquireGatewayDataLease, GatewayDataInUseError, GATEWAY_DATA_IN_USE_EXIT_CODE } from "./gateway-data-lease.js";
import { ClaudeCodeExtensionCatalog } from "./claude-code-extension-catalog.js";
import type {
  CodexConfigReadResponse,
  CodexSkillsListResponse,
} from "./codex-app-server-client.js";
import {
  CodexRuntimeCapabilityService,
  createGatewayProtocolCapabilities,
} from "./codex-runtime-capabilities.js";
import { CodexSessionManager } from "./codex-session-manager.js";
import { loadGatewayConfig } from "./config.js";
import { VOUCHER_PROVIDER_ID } from "./provider-config.js";
import { VoucherService } from "./voucher-service.js";
import { NeedsInputAggregator } from "./needs-input-aggregator.js";
import { attachConsoleWebSocketServer } from "./console-websocket-server.js";
import { DeepSeekHarnessExtensionCatalog } from "./deepseek-harness-extension-catalog.js";
import { ExtensionCenterService } from "./extension-center-service.js";
import {
  FilesystemRootsError,
  FilesystemRootsStore,
  publishAllowedFilesystemRootToServices,
} from "./filesystem-roots-store.js";
import { ManagedWorkspaceRootStore } from "./managed-workspace-root-store.js";
import { describeGatewayDevice } from "./gateway-device-info.js";
import { createRemoteNodeRoutes, isRemoteNodeRoute } from "./remote-nodes/remote-node-proxy-route.js";
import { RemoteNodeStore } from "./remote-nodes/remote-node-store.js";
import { RemoteNodeManager } from "./remote-nodes/remote-node-tunnel.js";
import { attachRemoteNodeWebSocketProxy } from "./remote-nodes/remote-node-websocket.js";
import {
  consumeDeployPendingOnStartup,
  loadRuntimeBuildStamp,
  verifyRuntimeBuildStamp,
} from "./deploy-handoff.js";
import { GatewayMemoryService } from "./gateway-memory-service.js";
import { GatewayMemoryStore } from "./gateway-memory-store.js";
import {
  assertExactGatewayVersion,
  installGatewayVersion,
  resolveGatewayNpmPrefix,
} from "./gateway-self-update.js";
import {
  createGatewayShutdownTask,
  createGracefulSignalForwarder,
} from "./gateway-shutdown.js";
import { collectProtectedSessionIds } from "./persistence.js";
import { resolveGatewayStartupEnvPath } from "./gateway-startup-context.js";
import { GatewayUpdateCoordinator } from "./gateway-update-coordinator.js";
import { scheduleGatewayRestartHandoff } from "./gateway-update-handoff.js";
import { HttpReadBudget } from "./http-read-budget.js";
import { isolateHttpRequest } from "./http-request-isolation.js";
import {
  activateModelReasoningPolicy,
  getBuiltinModelReasoningPolicy,
} from "./model-reasoning-policy.js";
import { ModelReasoningPolicyStore } from "./model-reasoning-policy-store.js";
import { defaultP2pProbeCoordinator } from "./p2p-probe.js";
import { defaultP2pTunnelManager } from "./p2p-tunnel-manager.js";
import { PiAgentExtensionCatalog } from "./pi-agent-extension-catalog.js";
import { GatewayRelayClient } from "./relay-client.js";
import { GatewayRelayController } from "./relay-controller.js";
import { GatewayRelayEnrollmentClient } from "./relay-enrollment-client.js";
import {
  GatewayRelayIdentityStore,
  getRelayIdentityE2eeKeyPair,
} from "./relay-identity-store.js";
import { GatewayRelayPreferenceStore } from "./relay-preference-store.js";
import { handleBoardRoutes } from "./routes/board-routes.js";
import { handleConsoleApiRoutes } from "./routes/console-api-routes.js";
import { handleFilesystemRoutes } from "./routes/filesystem-routes.js";
import {
  bindHttpRequestContext,
  PROTECTED_PREFIXES,
  writeJson,
} from "./routes/gateway-http-utils.js";
import type {
  GatewayHttpRequestContext,
  GatewayRouteDeps,
} from "./routes/gateway-route-context.js";
import { AgentResourceMonitor } from "./agent-resource-monitor.js";
import { handlePlatformRoutes } from "./routes/platform-routes.js";
import { UiStylePacksStore } from "./ui-style-packs-store.js";
import { resolveAntigravityScopeFromModel } from "./account-quota-wait-parser.js";
import { findAntigravityExecutable } from "./antigravity-runtime-installer.js";
import { SideChatService } from "./side-chat/side-chat-service.js";
import { createSideChatRealAdapters } from "./side-chat/side-chat-real-adapters.js";
import {
  readPrimaryThreadMetaReadOnly,
  resolveCanonicalTaskBotProjectKey,
} from "./side-chat/side-chat-file-reader.js";
import {
  doesCachedAntigravityQuotaAllowCall,
  mapSideChatDriverKind,
  SideChatError,
  type SideChatDriverKind,
} from "./side-chat/side-chat-types.js";
import { OfficeBootstrapStore } from "./office/office-bootstrap.js";
import { OfficePackService } from "./office/office-pack-service.js";
import { DeliverablesIndex } from "./office/deliverables-index.js";
import {
  collectSessionOfficeDeliverables,
  OFFICE_AUTO_INGEST_EXTS,
} from "./office/office-taskbot-collect.js";
import { sharedOfficeCollectDedupe } from "./office/office-deliverable-collect-service.js";
import { OfficeAuditLog } from "./office/office-audit-log.js";
import { OfficeDeliverablesZipService } from "./office/office-deliverables-zip-service.js";
import { OfficeLocalFoldersService } from "./office/office-local-folders-service.js";
import { OfficeLocalFoldersStore } from "./office/office-local-folders-store.js";
import { PreviewRenderEngine } from "./office/preview-render-engine.js";
import { OfficeRevisionsService } from "./office/revisions-service.js";
import { assertSafeVoiceEndpoint, OfficeVoiceProvider } from "./office/voice-provider.js";
import { polishTranscriptViaProvider } from "./office/voice-protocol-adapters.js";
import { OfficeVoiceOrchestrator } from "./office/voice-orchestrator.js";
import { handleProviderRoutes } from "./routes/provider-routes.js";
import {
  handleProtocolRoute,
  handlePublicAndAuthRoutes,
} from "./routes/public-and-auth-routes.js";
import { handleSessionActionRoutes } from "./routes/session-action-routes.js";
import { createAssistantWorkspaceCleanupScheduler } from "./routes/session-attachment-helpers.js";
import { handleSessionContentRoutes } from "./routes/session-content-routes.js";
import { handleSessionControlRoutes } from "./routes/session-control-routes.js";
import { handleSessionInspectionRoutes } from "./routes/session-inspection-routes.js";
import { ScheduleInternalClient } from "./schedule-mcp-server.js";
import { SessionImportJobService } from "./session-import-job.js";
import { SessionProviderResolver } from "./session-provider-resolver.js";
import { SessionTokenUsageRecovery } from "./session-token-usage-recovery.js";
import { resolveTaskIsolationMode } from "./botgroup/botgroup-types.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import { MemoryBridgeService } from "./memory-bridge/memory-bridge-service.js";
import { MemoryGovernanceService } from "./memory-bridge/memory-governance-service.js";
import { MemoryRouteService } from "./memory-bridge/memory-route.js";
import { MemoryToolPolicy, MemoryToolTokenRegistry } from "./memory-bridge/memory-tool-policy.js";
import { createActionSampler } from "./botgroup/botgroup-action-repair.js";
import { BotGroupActionToolPolicy } from "./botgroup/botgroup-action-tool-policy.js";
import { BotGroupActionToolRouteService } from "./botgroup/botgroup-action-tool-route.js";
import { BrowserToolPolicy, BrowserToolTokenRegistry } from "./computer-use/browser-tool-policy.js";
import { TaskBotRateLimiter } from "./taskbot-auth.js";
import { TaskBotService } from "./taskbot-service.js";
import { registerGatewayTaskBotSkillsProvider } from "./taskbot-skills.js";
import { TaskBotStore } from "./taskbot-store.js";
import { TaskBotModelGroupService } from "./taskbot-model-group-service.js";
import { TemplateApplyService } from "./templates/template-apply-service.js";
import { TemplateStore } from "./templates/template-store.js";
import { UpdateCheckError } from "./update-network.js";
import { UpdateManifestService } from "./update-manifest.js";
import { deriveUsageReportUrl, postUsageReport } from "./usage-report-client.js";
import { TokenTelemetryScheduler } from "./token-telemetry-scheduler.js";
import { tokenDays } from "./token-telemetry.js";
import { UsageReportScheduler } from "./usage-report-scheduler.js";
import { RuntimeCapabilityAggregator } from "./skill-center/aggregator.js";
import { SkillCenterManager } from "./skill-center/manager.js";
import { SkillMarketplaceService } from "./skill-center/marketplace-service.js";
import { SkillCenterRouteService } from "./skill-center/route.js";
import { callLightweightProvider, setLightweightTelemetryObserver } from "./lightweight-llm-client.js";
import {
  UserPluginRpcService,
  PluginRpcError,
  selectActiveWorkspacePath,
} from "./user-plugins/rpc-service.js";
import {
  BotGroupTemplateBridge,
  type BotGroupImportTemplateInput,
  type BotGroupPreviewImportInput,
} from "./user-plugins/botgroup-template-bridge.js";
import { UserPluginManager } from "./user-plugins/manager.js";
import { BotAttributionService } from "./user-plugins/bot-roster-attribution.js";
import { groupTelemetryId, PluginTelemetryService } from "./user-plugins/telemetry-service.js";
import { UserPluginRouteService } from "./user-plugins/route.js";
import { CustomPetStore } from "./custom-pets/store.js";
import { CUSTOM_PET_PLUGIN_ID } from "./custom-pets/types.js";
import { attachGatewayWebSocketServer } from "./websocket-server.js";
import { WorkspaceGitBrowserService } from "./workspace-git-browser.js";
import { WorkspaceGitHistoryService } from "./workspace-git-history.js";
import { WorkspaceGitStatusService } from "./workspace-git-status.js";
import {
  isPathWithinAllowedRoots,
  normalizeAllowedFilesystemRoots,
} from "./workspace-path.js";

function resolveConfiguredPath(configuredPath: string): string {
  return path.isAbsolute(configuredPath)
    ? configuredPath
    : path.resolve(process.cwd(), configuredPath);
}

function networkBaseUrls(host: string, port: number): string[] {
  const urls = new Set<string>();
  const listensOnAllInterfaces = host === "0.0.0.0" || host === "::";
  urls.add(`http://${listensOnAllInterfaces ? "127.0.0.1" : host}:${port}`);

  if (listensOnAllInterfaces) {
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.family === "IPv4" && !entry.internal) {
          urls.add(`http://${entry.address}:${port}`);
        }
      }
    }
  }

  return [...urls];
}

function printStartupBanner(input: {
  envPath: string;
  dataDirectoryPath: string;
  appReleaseDirectoryPath: string;
  updateManifestFilePath: string;
}): void {
  const urls = networkBaseUrls(config.host, config.port);
  const localUrl = urls[0] ?? `http://127.0.0.1:${config.port}`;
  const lanUrls = urls.slice(1);
  const lines = [
    "========================================",
    " rCodex Gateway",
    "========================================",
    ` Version : ${config.gatewayVersion}`,
    " Status  : running",
    ` Listen  : http://${config.host}:${config.port}`,
    ` Console : ${localUrl}/console`,
    ` App URL : ${lanUrls[0] ?? localUrl}`,
    ` Config  : ${input.envPath}`,
    ` Data    : ${input.dataDirectoryPath}`,
    ` Releases: ${input.appReleaseDirectoryPath}`,
    ` Manifest: ${input.updateManifestFilePath}`,
    "----------------------------------------",
    " App connection:",
    "  1. Open the rCodex app.",
    "  2. Use the App URL above as the Gateway address.",
    "  3. Find the username, password, and token in the config file.",
    "----------------------------------------",
    " Service commands:",
    "  rcodex-gateway service status",
    "  rcodex-gateway service restart",
    "  rcodex-gateway service stop",
    "========================================",
  ];
  console.log(lines.join("\n"));
}

// ── 1. 基础配置、目录边界与 Relay ──────────────────────────────────────────

const config = loadGatewayConfig();
const managedWorker = createDesktopWorkerLifecycle(config);
const dataDirectoryPath = resolveConfiguredPath(config.dataDir);
if (managedWorker || process.platform === "darwin" || process.platform === "win32") {
  try {
    // 桌面接管与本机 CLI 共用写锁，必须在任何 Store 打开之前获得所有权。
    const lease = await acquireGatewayDataLease(dataDirectoryPath);
    process.once("exit", () => lease.close());
  } catch (error) {
    if (!(error instanceof GatewayDataInUseError)) throw error;
    console.error("[gateway] 数据目录已由另一个 Gateway 使用。");
    process.exit(GATEWAY_DATA_IN_USE_EXIT_CODE);
  }
}
gatewayProxyService({ dataDir: dataDirectoryPath, port: config.port }).start();
const codexRuntimeCapabilityService = new CodexRuntimeCapabilityService(config);
const assistantSessionCapability =
  await codexRuntimeCapabilityService.getAssistantSessionCapability();
const gatewayProtocolCapabilities = createGatewayProtocolCapabilities(
  assistantSessionCapability,
);
const gatewayPackageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const runtimeDistDir = path.join(gatewayPackageRoot, "dist");
const runtimeBuildStamp = loadRuntimeBuildStamp(runtimeDistDir);
const runtimeBuildCommit = runtimeBuildStamp?.shortCommit ?? runtimeBuildStamp?.gitCommit?.slice(0, 8);
const runtimeBuildVerification = verifyRuntimeBuildStamp(runtimeDistDir, runtimeBuildStamp);
const processStartedAt = new Date().toISOString();
const modelReasoningPolicyStore = await ModelReasoningPolicyStore.open({
  filePath: path.join(dataDirectoryPath, "model-reasoning-policy.json"),
  builtin: getBuiltinModelReasoningPolicy(),
});
activateModelReasoningPolicy(modelReasoningPolicyStore);

const relayIdentityStore = new GatewayRelayIdentityStore(
  path.join(dataDirectoryPath, "relay-identity.json"),
);
const relayController = new GatewayRelayController({
  relayServiceUrl: config.relayServiceUrl,
  legacyConfig: config.relay,
  gatewayVersion: config.gatewayVersion,
  preferenceStore: new GatewayRelayPreferenceStore(
    path.join(dataDirectoryPath, "relay-preference.json"),
  ),
  identityStore: relayIdentityStore,
  enrollmentClient: new GatewayRelayEnrollmentClient(),
  clientFactory: (identity) => new GatewayRelayClient({
    relayUrl: identity.gatewayUrl,
    gatewayId: identity.gatewayId,
    gatewayToken: identity.gatewayToken,
    gatewayVersion: config.gatewayVersion,
    gatewayPort: config.port,
    e2eeIdentity: getRelayIdentityE2eeKeyPair(identity),
    requireE2ee: true,
  }),
});
try {
  await relayController.loadPreference();
} catch (error) {
  // 偏好损坏时必须安全回退为关闭，且不能阻止 Gateway 局域网功能启动。
  console.warn(
    "[gateway-relay] 远程访问偏好读取失败，已保持关闭:",
    error instanceof Error ? error.message : String(error),
  );
}

const allowedFilesystemRoots = normalizeAllowedFilesystemRoots(
  config.allowedFilesystemRoots,
);
const filesystemRootsStore = new FilesystemRootsStore(
  path.join(dataDirectoryPath, "filesystem-roots.json"),
  allowedFilesystemRoots,
  { dataDir: dataDirectoryPath },
);
try {
  await filesystemRootsStore.load();
} catch (error) {
  if (error instanceof FilesystemRootsError && error.code === "filesystem_roots_storage_failed") {
    // 持久化根目录文件损坏、被替换为符号链接或异常不可读时仅保留配置根降级启动；
    // loaded 维持 false，避免运行期 add() 覆写现场损坏文件。
    console.warn(
      "[filesystem-roots] 加载持久化授权根目录失败，已仅保留配置根目录降级启动（运行期新增暂不可用）:",
      error.code,
    );
  } else {
    throw error;
  }
}
const managedWorkspaceRootStore = new ManagedWorkspaceRootStore(
  path.join(dataDirectoryPath, "managed-workspace-root.json"),
  {
    defaultDataDir: dataDirectoryPath,
    allowedFilesystemRoots,
  },
);
await managedWorkspaceRootStore.load();
// config、SessionManager 的浅拷贝、目录浏览和 Undo 共用此引用；添加时仅原地追加。
config.allowedFilesystemRoots = allowedFilesystemRoots;

let assistantSessionStoreRef: { getSessionById(id: string): { assistantWorkspacePath?: string } | undefined } | undefined;
const assistantSessionRuntime = new AssistantSessionRuntime(
  config.assistantSessionDataDir,
  {
    getActiveRootPath: () => {
      const root = managedWorkspaceRootStore.getActiveRoot();
      return root ? path.join(root, "assistant-sessions") : config.assistantSessionDataDir;
    },
    getAllowedRootPaths: () => [
      config.assistantSessionDataDir,
      ...managedWorkspaceRootStore.getKnownRoots().map((root) => path.join(root, "assistant-sessions")),
    ],
    getPersistedWorkspacePath: (sessionId) => assistantSessionStoreRef?.getSessionById(sessionId)?.assistantWorkspacePath,
  },
);

const appReleaseDirectoryPath = resolveConfiguredPath(config.appReleaseDirectory);
const updateManifestFilePath = config.updateManifestFilePath
  ? resolveConfiguredPath(config.updateManifestFilePath)
  : "";
const versionDirectoryPath = updateManifestFilePath
  ? path.dirname(updateManifestFilePath)
  : path.join(dataDirectoryPath, "version");

const workspaceGitStatusService = new WorkspaceGitStatusService(allowedFilesystemRoots);
const workspaceGitHistoryService = new WorkspaceGitHistoryService(allowedFilesystemRoots);
const workspaceGitBrowserService = new WorkspaceGitBrowserService(
  allowedFilesystemRoots,
  () => workspaceGitStatusService.invalidate(),
);

// ── 2. 存储仓库与各引擎 Runtime 装配 ───────────────────────────────────────

let invalidateConsoleDerivedCaches = (): void => undefined;
const stores = createGatewayStores({
  config,
  dataDirectoryPath,
  allowedFilesystemRoots,
  invalidateConsoleDerivedCaches: () => invalidateConsoleDerivedCaches(),
});
assistantSessionStoreRef = stores.sessionStore;
const runtimes = await createGatewayRuntimes({
  config,
  dataDirectoryPath,
  persistence: stores.persistence,
  sessionStore: stores.sessionStore,
  agentContentStore: stores.agentContentStore,
  invalidateConsoleDerivedCaches: () => invalidateConsoleDerivedCaches(),
});

// ── 3. 自升级、统一记忆、会话管理器、小助手与渠道装配 ──────────────────────

const updateManifestService = new UpdateManifestService({
  manifestUrl: config.updateManifestUrl,
  currentGatewayVersion: config.gatewayVersion,
  manifestFilePath: updateManifestFilePath,
});
const gatewayUpdateCoordinator = new GatewayUpdateCoordinator({
  currentVersion: config.gatewayVersion,
  supported: (() => {
    try {
      resolveGatewayNpmPrefix(gatewayPackageRoot, process.platform);
      return true;
    } catch {
      return false;
    }
  })(),
  getTargetVersion: async () => {
    const snapshot = await updateManifestService.getSnapshot();
    const update = snapshot.gatewayUpdate;
    if (update?.errorMessage) throw new UpdateCheckError(update.errorCode ?? "check_failed", update.errorMessage, update.sourceUrl ?? "", update.hint ?? "");
    if (!update?.hasUpdate || !update.latestVersion) throw new Error("gateway_update_not_available");
    return assertExactGatewayVersion(update.latestVersion);
  },
  installVersion: (targetVersion, onStage) => installGatewayVersion({
    packageRoot: gatewayPackageRoot,
    nodePath: process.execPath,
    platform: process.platform,
    targetVersion,
  }, { onStage }),
  scheduleRestart: async () => {
    await scheduleGatewayRestartHandoff({
      packageRoot: gatewayPackageRoot,
      nodePath: process.execPath,
      platform: process.platform,
      homeDirectory: os.homedir(),
      handoffDirectory: dataDirectoryPath,
    });
  },
});

// 统一记忆独立于各运行时；数据库不可用时普通会话仍可启动。
const gatewayMemory = new GatewayMemoryService(
  new GatewayMemoryStore(path.join(dataDirectoryPath, "gateway-memory", "memory.sqlite"), {
    mode: config.legacyMemoryMode,
  }),
  {
    list: () => runtimes.unifiedProviderService.getAllProviders(),
    get: (id) => runtimes.unifiedProviderService.getStoredSnapshot(id),
  },
  {
    legacyMode: config.legacyMemoryMode,
    projectEvidence: {
      session: (id) => stores.sessionStore.getSessionById(id),
      workspaceAllowed: (cwd) => isPathWithinAllowedRoots(cwd, allowedFilesystemRoots),
    },
  },
);
await gatewayMemory.initialize();

const taskBotStore = new TaskBotStore(dataDirectoryPath, {
  getManagedWorkspaceRoot: () => managedWorkspaceRootStore.getActiveRoot(),
});
await taskBotStore.ensureRoot();
const taskBotModelGroupService = new TaskBotModelGroupService({
  taskBotStore,
  providers: {
    getStored: (id) => runtimes.unifiedProviderService.getStoredSnapshot(id),
  },
  supportsReasoningEffort: (provider, model, reasoningEffort, providerConfigId) =>
    runtimes.modelDiscovery.supports(provider, model, reasoningEffort, providerConfigId),
});
if (!isPathWithinAllowedRoots(taskBotStore.rootDir, allowedFilesystemRoots)) {
  allowedFilesystemRoots.push(taskBotStore.rootDir);
}
const aiDraftFallbackWorkspacePath = isPathWithinAllowedRoots(os.tmpdir(), allowedFilesystemRoots)
  ? os.tmpdir()
  : path.join(taskBotStore.rootDir, "_ai-draft-scratch");

// 多 Bot 独立记忆与项目共享上下文薄适配层（OpenViking 优先 + 熔断降级本地 Markdown）。
let resolveDistillSettingsFn: (() => Promise<{ autoRouteProviderConfigId?: string; autoRouteModel?: string; autoRouteReasoningEffort?: string } | undefined>) | undefined;
const memoryBridge = new MemoryBridgeService({
  dataDir: dataDirectoryPath,
  openViking: config.openViking,
  taskBotStore,
  providers: {
    list: () => runtimes.unifiedProviderService.getAllProviders(),
    get: (id) => runtimes.unifiedProviderService.getStoredSnapshot(id),
  },
  getDistillSettings: () => resolveDistillSettingsFn?.() ?? Promise.resolve(undefined),
  onDistillUsage: stores.recordLightweightUsage,
  onLog: (message) => console.warn(message),
});
await memoryBridge.initialize();
void memoryBridge.purgeExpiredTrashAndSync().catch(() => undefined);
setInterval(() => {
  void memoryBridge.purgeExpiredTrashAndSync().catch(() => undefined);
}, 24 * 60 * 60 * 1_000).unref();
const runSessionsColdArchive = async (): Promise<void> => {
  try {
    const protectedSessionIds = collectProtectedSessionIds(dataDirectoryPath);
    const result = await stores.persistence.archiveStaleSessions({
      maxAgeDays: 30,
      compactAgeDays: 7,
      protectedSessionIds,
      getCurrentSessions: () => stores.sessionStore.listSessions(),
      onPruned: (archivedIds, isStillEligible) =>
        stores.sessionStore.removeArchivedSessions(archivedIds, isStillEligible),
      onCompacted: (compactor) =>
        stores.sessionStore.updateSessions(compactor).length,
    });
    if (result.archivedCount > 0 || result.compactedCount > 0) {
      console.info(
        `[gateway] 会话库维护完成：冷归档 ${result.archivedCount} 条、热摘要瘦身 ${result.compactedCount} 条，热列表剩余 ${result.remainingCount} 条`,
      );
    }
  } catch (error) {
    console.warn(
      "[gateway] 会话库冷归档跳过:",
      error instanceof Error ? error.message : String(error),
    );
  }
};
void runSessionsColdArchive();
setInterval(() => {
  void runSessionsColdArchive();
}, 24 * 60 * 60 * 1_000).unref();
const memoryToolTokenRegistry = new MemoryToolTokenRegistry();
const memoryToolPolicy = new MemoryToolPolicy({
  internalUrl: config.memoryInternalUrl,
  tokenRegistry: memoryToolTokenRegistry,
});
const memoryRouteService = new MemoryRouteService({
  bridge: memoryBridge,
  tokenRegistry: memoryToolTokenRegistry,
});
const botGroupActionToolPolicy = new BotGroupActionToolPolicy({ internalUrl: config.botGroupActionInternalUrl });
const botGroupActionToolRouteService = new BotGroupActionToolRouteService(botGroupActionToolPolicy);
const computerUseOwnerId = createHash("sha256").update(config.authUsername).digest("hex");
const browserToolTokenRegistry = new BrowserToolTokenRegistry({ defaultOwnerId: computerUseOwnerId });
let browserMcpAvailableCheckFn: (() => Promise<boolean>) | undefined;
let browserTaskBotMetaFn: ((sessionId: string) => { taskBotId: string; threadId: string } | undefined) | undefined;
let browserInterruptFn: ((sessionId: string) => void) | undefined;
const browserToolPolicy = new BrowserToolPolicy({
  internalUrl: config.computerUseInternalUrl ?? `http://127.0.0.1:${config.port}/internal/computer-use/mcp`,
  tokenRegistry: browserToolTokenRegistry,
  defaultOwnerId: computerUseOwnerId,
  isAvailable: () => (browserMcpAvailableCheckFn ? browserMcpAvailableCheckFn() : false),
  resolveTaskBotMeta: (sessionId) => browserTaskBotMetaFn?.(sessionId),
});

const pluginChangeListeners = new Set<
  (notice: { reason: string; pluginId?: string; updatedAt: string }) => void
>();
function subscribePluginsChanged(
  listener: (notice: { reason: string; pluginId?: string; updatedAt: string }) => void,
): () => void {
  pluginChangeListeners.add(listener);
  return () => {
    pluginChangeListeners.delete(listener);
  };
}

const customPetStore = new CustomPetStore(dataDirectoryPath, {
  onChanged: () => {
    const notice = {
      reason: "settings",
      pluginId: CUSTOM_PET_PLUGIN_ID,
      updatedAt: new Date().toISOString(),
    };
    for (const listener of pluginChangeListeners) {
      try {
        listener(notice);
      } catch {
        // 忽略监听器异常
      }
    }
  },
});
await customPetStore.initialize().catch((error) => {
  console.warn(
    "[custom-pets] 初始化失败:",
    error instanceof Error ? error.message : String(error),
  );
});

const userPluginManager = new UserPluginManager({
  gatewayVersion: config.gatewayVersion,
  customPetStore,
  onPluginsChanged: (event) => {
    const notice = { ...event, updatedAt: new Date().toISOString() };
    for (const listener of pluginChangeListeners) {
      try {
        listener(notice);
      } catch {
        // 忽略监听器异常
      }
    }
  },
});
await userPluginManager.initialize().catch((error) => {
  console.warn(
    "[user-plugins] 初始化失败:",
    error instanceof Error ? error.message : String(error),
  );
});
let userPluginRouteService = new UserPluginRouteService(userPluginManager);
let extensionCenterServiceRef: ExtensionCenterService | undefined;
const antigravityProfilesDir = path.join(dataDirectoryPath, "antigravity-profiles");
const skillCenterManager = new SkillCenterManager({
  gatewayPort: config.port,
  userPluginManager,
  antigravityProfilesDir,
  isRuntimeEnabled: (runtime) => {
    const providers = runtimes.unifiedProviderService.getAllProviders();
    if (runtime === "claude-code") {
      return providers.some((p) => p.type === "claude-code" && p.enabled);
    }
    if (runtime === "pi-agent") {
      return providers.some((p) => p.type === "pi-agent" && p.enabled);
    }
    if (runtime === "antigravity") {
      return providers.some((p) => p.type === "antigravity" && p.enabled);
    }
    if (runtime === "deepseek-harness") {
      return providers.some((p) => p.type === "deepseek-harness" && p.enabled);
    }
    if (runtime === "deveco-code") {
      return providers.some((p) => p.type === "deveco-code" && p.enabled);
    }
    return true;
  },
  onAfterProjectionSync: () => {
    extensionCenterServiceRef?.invalidateCategoryCache("skills");
  },
});
await skillCenterManager.initialize().catch((error) => {
  console.warn(
    "[skill-center] 初始化失败:",
    error instanceof Error ? error.message : String(error),
  );
});
registerGatewayTaskBotSkillsProvider(() => skillCenterManager.listManagedTaskBotSkills());
runtimes.antigravityAccountService.setOnSlotInitialized(() => {
  void skillCenterManager.syncProjections({ runtime: "antigravity" }).catch((error) => {
    console.warn(
      "[skill-center] Antigravity 槽位同步失败:",
      error instanceof Error ? error.message : String(error),
    );
  });
});
const skillMarketplaceService = new SkillMarketplaceService({
  manager: skillCenterManager,
  taskBotAccess: {
    getBot: (botId) => taskBotStore.getBot(botId),
    updateBotSkills: async (botId, skills) => {
      await taskBotStore.updateBot(botId, { skills });
    },
  },
});

const runtimeCapabilityAggregator = new RuntimeCapabilityAggregator({
  skillCenterManager,
  userPluginManager,
});

const accountFailoverBridge = {
  coordinator: runtimes.accountFailoverCoordinator,
  getCodexRateLimits: (providerId: string, accountId: string) =>
    runtimes.codexAccountService.getCachedSnapshotForAccount(providerId, accountId)?.rateLimits,
  getAntigravityCachedQuota: (accountId: string) =>
    runtimes.antigravityAccountService.getCachedQuotaForAccount(accountId),
  resolveActiveCodexAccountId: () => runtimes.codexOfficialAccountService.getActiveAccountId(),
  resolveActiveAntigravityAccountId: () => runtimes.antigravityAccountService.getActiveAccountContext().accountId,
};

const sessionManager = new CodexSessionManager(
  { ...config, codexConfigPath: runtimes.officialCodexConfigPath },
  stores.sessionStore,
  stores.approvalStore,
  stores.inputRequestStore,
  stores.historyStore,
  runtimes.appServerClient,
  runtimes.claudeCodeClient,
  runtimes.piAgentClient,
  runtimes.deepseekHarnessClient,
  runtimes.codexImportService,
  undefined,
  undefined,
  undefined,
  stores.codexImportSyncCursorStore,
  {
    resolveEnabledSkill: (cwd: string, name: string, id?: string) =>
      (id
        ? runtimes.codexProviderServices.get(id).extensions
        : runtimes.codexExtensionService
      ).resolveEnabledSkill(cwd, name),
  },
  {
    getSettings: (id?: string) =>
      (id
        ? runtimes.codexProviderServices.get(id).memory
        : runtimes.codexMemoryService
      ).getSettings(),
  },
  stores.subagentHistoryStore,
  {
    getReasoningCapabilities: (provider, model, providerConfigId) =>
      runtimes.modelDiscovery.getReasoningCapabilities(provider, model, providerConfigId),
    supportsReasoningEffort: (provider, model, reasoningEffort, providerConfigId) =>
      runtimes.modelDiscovery.supports(provider, model, reasoningEffort, providerConfigId),
    getDefaultReasoningEffort: (provider, model, providerConfigId) =>
      runtimes.modelDiscovery.getDefaultReasoningEffort(provider, model, providerConfigId),
    supportsServiceTier: (provider, model, serviceTier, providerConfigId) =>
      runtimes.modelDiscovery.supportsServiceTier(provider, model, serviceTier, providerConfigId),
  },
  {
    capability: assistantSessionCapability,
    gatewayMemory,
    assistantApiTools: new AssistantApiTools({
      memoryRoot: path.join(config.assistantSessionDataDir, "memories"),
      callSchedule: (sessionId, operation, args) => new ScheduleInternalClient({
        internalUrl: config.scheduleInternalUrl,
        token: stores.scheduleToolTokenRegistry.issue(sessionId),
        sourceSessionId: sessionId,
      }).call(operation, args),
    }),
    turnFileUndo: stores.turnFileUndo,
    scheduleToolPolicy: stores.scheduleToolPolicy,
    memoryToolPolicy,
    browserToolPolicy,
    onSessionInterrupted: (sessionId) => browserInterruptFn?.(sessionId),
    userPluginManager,
    runtimeCapabilityAggregator,
    timelineStore: stores.agentTimelineStore,
    contentStore: stores.agentContentStore,
    providerResolver: new SessionProviderResolver(runtimes.unifiedProviderService),
    resolveActiveCodexAccountId: () => runtimes.codexOfficialAccountService.getActiveAccountId(),
    resolveActiveAntigravityAccountId: () => runtimes.antigravityAccountService.getActiveAccountContext().accountId,
    accountFailover: accountFailoverBridge,
    antigravityClient: runtimes.antigravityClient,
    flushAntigravityBinding: () => stores.persistence.flushSessions(),
    devecoCodeClient: runtimes.devecoCodeClient,
    flushDevecoCodeBinding: () => stores.persistence.flushSessions(),
    authorizeWorkspacePath: async (workspacePath) => {
      const added = await filesystemRootsStore.add(workspacePath);
      if (added.roots.includes(added.path)) {
        publishAllowedFilesystemRootToServices(added.path, [
          workspaceGitStatusService,
          workspaceGitBrowserService,
          workspaceGitHistoryService,
        ]);
      }
    },
    providerPolicyService: (providerId) => new AssistantSessionPolicyService({
      readConfig: () => runtimes.appServerClient.request<CodexConfigReadResponse>("config/read", {
        includeLayers: false,
        providerConfigId: providerId,
      }),
      listSkills: (cwd, forceReload) => runtimes.appServerClient.request<CodexSkillsListResponse>("skills/list", {
        cwds: [cwd],
        forceReload,
        providerConfigId: providerId,
      }),
    }, {
      memoryRootPath: path.join(runtimes.codexRuntimeConfig.homePath(providerId), "memories"),
      allowedMcpServerNames: ["rcodex_schedule"],
    }),
  },
);
await sessionManager.restorePersistedSessions();

runtimes.piAgentClient.onEvent((event) => {
  if (event.type !== "started") return;
  const session = sessionManager.getSessionById(event.sessionId);
  const provider = session?.providerConfigId
    ? runtimes.unifiedProviderService.getStoredSnapshot(session.providerConfigId)
    : undefined;
  if (provider) {
    void runtimes.modelDiscovery.getModels(provider, true)
      .catch(() => console.warn("[model-discovery] PI 模型能力刷新失败"));
  }
});

const extensionCenterService = new ExtensionCenterService(
  runtimes.unifiedProviderService,
  sessionManager,
  runtimes.codexExtensionService,
  {
    codexCatalogForProvider: (id) => runtimes.codexProviderServices.get(id).extensions,
    claudeCodeCatalog: new ClaudeCodeExtensionCatalog(runtimes.claudeCodeClient),
    isPiAgentInstalled: () => runtimes.piAgentSdkInstaller.isInstalled(),
    deepSeekHarnessCatalog: new DeepSeekHarnessExtensionCatalog(runtimes.deepseekHarnessClient),
    piAgentCatalog: new PiAgentExtensionCatalog(runtimes.piAgentSdkInstaller),
    skillCenterManager,
  },
);
extensionCenterServiceRef = extensionCenterService;
const sessionImportJobService = new SessionImportJobService((input) =>
  sessionManager.importSession({
    threadId: input.threadId,
    title: input.title,
    provider: input.provider,
    accountId: input.accountId,
    authorizeWorkspace: input.authorizeWorkspace,
    onProgress: input.onProgress,
  }),
);

const taskBotRateLimiter = new TaskBotRateLimiter(30, 60_000);
const officeDeliverablesIndex = new DeliverablesIndex(dataDirectoryPath);
/** 与 TaskBotService / BotGroupService 共享去重实例，避免 session-finished / status 与回合收口重复扫盘。 */
const shouldTriggerOfficeCollect = (sessionId: string, turnKey: string): boolean =>
  sharedOfficeCollectDedupe.claim(`${sessionId}:${turnKey}`);

let sideChatServiceRef: SideChatService | undefined;
const taskBotService = new TaskBotService({
  resolveAntigravityHomeDir: artifactHomeResolver(config),
  store: taskBotStore,
  sessions: sessionManager,
  memoryBridge,
  onRevokeMemorySession: (sessionId) => memoryToolTokenRegistry.revokeSession(sessionId),
  onContextEpochChanged: (botId) => {
    sideChatServiceRef?.invalidateContext({ nodeId: "local", scopeType: "taskbot", scopeId: botId, threadId: "primary" });
  },
  accountFailover: accountFailoverBridge,
  officeDeliverablesIndex,
  claimOfficeCollectTurn: (turnKey) => sharedOfficeCollectDedupe.claim(turnKey),
  providers: {
    list: () => runtimes.unifiedProviderService.getAllProviders(),
    get: (id) => runtimes.unifiedProviderService.getStoredSnapshot(id),
  },
  onAiDraftUsage: stores.recordLightweightUsage,
  aiDraftFallbackWorkspacePath,
  allowedFilesystemRoots,
  validateWorkspacePath: (workspacePath) => {
    if (!isPathWithinAllowedRoots(workspacePath, allowedFilesystemRoots)) {
      throw new Error("workspace_not_allowed");
    }
  },
});
void taskBotStore.recoverInterruptedTasks().then(async (count) => {
  if (count > 0) {
    console.info(`[taskbot] 已回收 ${count} 个因重启中断的任务单`);
  }
  const hiddenCount = await taskBotService.hideLegacyBotSessions().catch(() => 0);
  if (hiddenCount > 0) {
    console.info(`[taskbot] 已从主会话列表隐藏 ${hiddenCount} 个历史小助手底层会话`);
  }
}).catch((error) => {
  console.warn("[taskbot] 重启任务恢复失败:", error instanceof Error ? error.message : String(error));
});

const accountProfileStore = new AccountProfileStore(dataDirectoryPath);
await accountProfileStore.initialize();

const botGroupStore = new BotGroupStore(dataDirectoryPath, {
  getKnownWorkspaceRoots: () => managedWorkspaceRootStore.getKnownRoots(),
  getManagedWorkspaceRoot: () => managedWorkspaceRootStore.getActiveRoot(),
});
await botGroupStore.ensureRoot();
const botGroupGlobalSettings = await botGroupStore.getGlobalSettings();
resolveDistillSettingsFn = () => botGroupStore.getGlobalSettings();
if (!isPathWithinAllowedRoots(botGroupStore.rootDir, allowedFilesystemRoots)) {
  allowedFilesystemRoots.push(botGroupStore.rootDir);
}
const pushService = (() => {
  try {
    return new ApnsPushService(new PushDeviceStore(dataDirectoryPath),
      config.relayServiceUrl ? deriveUsageReportUrl(config.relayServiceUrl) : undefined,
      () => relayIdentityStore.loadOrCreate(config.relay), fetch, Date.now,
      async id => (await taskBotStore.getBot(id))?.name,
      async id => (await botGroupStore.getGroup(id))?.name,
      id => taskBotService.runningChatCount(id));
  } catch {
    console.warn("[push] 设备存储不可用，已停用推送");
    return undefined;
  }
})();
const triggerOfficeDeliverablesScan = (input: {
  dirPath: string;
  sourceSessionId: string;
  sourceGroupId?: string;
  sourceBotName: string;
  sinceMs?: number;
  excludeSideChatSubtree?: boolean;
}): void => {
  void officeDeliverablesIndex.scanAndIngestDirectory({
    ...input,
    allowedExts: OFFICE_AUTO_INGEST_EXTS,
    maxFiles: 10,
  }).catch(() => undefined);
};

const botGroupService = new BotGroupService({
  onPushStatus: (id, status, detail) => pushService?.notify("botgroup", id, status, true, undefined, detail),
  getDeployVerificationMaxHops: () => runtimes.acpRuntimeSettingsStore.snapshot().deployVerificationMaxHops,
  store: botGroupStore,
  flushSessions: () => stores.persistence.flushSessions(),
  taskBotStore,
  worklog: taskBotService.worklog,
  sessions: sessionManager,
  resolveAntigravityHomeDir: artifactHomeResolver(config),
  antigravityClient: runtimes.antigravityClient,
  memoryBridge,
  accountFailover: accountFailoverBridge,
  botGroupActionToolPolicy,
  botGroupActionToolsEnabled: config.botGroupActionToolsEnabled,
  botGroupActionRepairEnabled: config.botGroupActionRepairEnabled,
  actionSampler: createActionSampler(runtimes.appServerClient, id => runtimes.unifiedProviderService.getStoredSnapshot(id)),
  claimMemoryToolCalls: (input) => memoryRouteService.claimToolCalls(input),
  providers: {
    list: () => runtimes.unifiedProviderService.getAllProviders(),
    get: (id) => runtimes.unifiedProviderService.getStoredSnapshot(id),
  },
  onRouterUsage: stores.recordLightweightUsage,
  collectTurnDeliverables: async ({ groupId, botName, workspaceDir, startedAtMs, turnKey }) => {
    if (!sharedOfficeCollectDedupe.claim(turnKey)) return [];
    const managedGroupWorkspace = path.resolve(botGroupStore.workspaceDir(groupId));
    return officeDeliverablesIndex.scanAndIngestDirectory({
      dirPath: workspaceDir,
      sourceSessionId: `group:${groupId}`,
      sourceGroupId: groupId,
      sourceBotName: botName,
      sinceMs: startedAtMs,
      allowedExts: OFFICE_AUTO_INGEST_EXTS,
      maxFiles: 10,
      excludeSideChatSubtree: path.resolve(workspaceDir) === managedGroupWorkspace,
    }).catch(() => []);
  },
  onBotTurnCompleted: ({ groupId, botName, workspaceDir, startedAtMs }) => {
    const managedGroupWorkspace = path.resolve(botGroupStore.workspaceDir(groupId));
    triggerOfficeDeliverablesScan({
      dirPath: workspaceDir,
      sourceSessionId: `group:${groupId}`,
      sourceGroupId: groupId,
      sourceBotName: botName,
      sinceMs: startedAtMs,
      excludeSideChatSubtree: path.resolve(workspaceDir) === managedGroupWorkspace,
    });
  },
  aiDraftFallbackWorkspacePath,
  resolveDefaultSenderName: () => accountProfileStore.getDisplayName(config.authUsername),
  maxPerBotConcurrency: botGroupGlobalSettings.maxPerBotConcurrency,
  maxGlobalConcurrency: botGroupGlobalSettings.maxGlobalConcurrency,
  validateWorkspacePath: (workspacePath) => {
    if (!isPathWithinAllowedRoots(workspacePath, allowedFilesystemRoots)) {
      throw new Error("workspace_not_allowed");
    }
  },
});

taskBotModelGroupService.setPrimaryChatModelSync((botId) => taskBotService.syncPrimaryChatModelConfig(botId));
taskBotModelGroupService.setRuntimeAccess({
  isBotRunning: (botId) => taskBotService.isBotRunningForModelGroup(botId),
  isBotGroupRunning: (botId) => botGroupService.isBotRunningForModelGroup(botId),
});

await botGroupService.restoreGroupOrigins();

const botAttributionService = new BotAttributionService({
  taskBotStore,
  taskBotService,
  botGroupService,
});

const templateStore = new TemplateStore(dataDirectoryPath);
const templateApplyService = new TemplateApplyService({
  templateStore,
  taskBotStore,
  botGroupStore,
  createGroup: (groupInput) => botGroupService.createGroup(groupInput),
  providers: {
    list: () => runtimes.unifiedProviderService.getAllProviders(),
    get: (id) => runtimes.unifiedProviderService.getStoredSnapshot(id),
  },
  refreshBotHeartbeat: (botId) => taskBotService.refreshBotHeartbeat(botId),
  validateWorkspacePath: (workspacePath) => {
    if (!isPathWithinAllowedRoots(workspacePath, allowedFilesystemRoots)) {
      throw new Error("workspace_not_allowed");
    }
  },
});
taskBotStore.onChange(() => {
  botAttributionService.invalidateCache();
});
void botAttributionService.ensureCacheWarm().catch(() => undefined);

const pluginTelemetryService = new PluginTelemetryService({
  localHistoryDirectory: dataDirectoryPath,
  onLocalHistoryChanged: () => consoleDashboard.clearConsoleUsageCaches(),
  resolveAntigravityHomeDir: accountId => {
    // 仅读取运行时的槽位路径，避免调用会创建目录的环境初始化方法。
    if (!accountId || accountId === "default") return config.antigravityHomePath;
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(accountId)) return undefined;
    return path.join(antigravityProfilesDir, accountId, ".gemini", "antigravity-cli");
  },
  resolveScheduleName: id => stores.scheduleStore.getSchedule(id)?.name,
  resolveAccountLabel: session => {
    if (session.provider === "antigravity") {
      return runtimes.antigravityAccountService.getSlotLabel(session.antigravityAccountId);
    }
    if (session.provider && session.provider !== "codex") return undefined;
    const service = runtimes.codexOfficialAccountService;
    const id = session.codexAccountId ?? service.getActiveAccountId();
    const slots = service.listSlotsActiveFirst();
    const index = slots.findIndex(slot => slot.id === id);
    const slot = slots[index];
    return slot?.label || (slot && !slot.isDefault ? "Codex 账号 " + (index + 1) : undefined);
  },
  listSessions: () => sessionManager.listSessions(),
  getTokenUsage: (sessionId) => stores.sessionTokenUsageStore.getSession(sessionId),
  getTokenUsageSnapshot: () => stores.sessionTokenUsageStore.toSnapshot(),
  getProviders: () => runtimes.unifiedProviderService.getAllProviders(),
  getUsageLedgerSnapshot: () => stores.usageLedgerStore.toSnapshot(),
  getUsageHistorySupplement: () => stores.usageHistorySupplement,
  getPricingCatalog: () => stores.modelPricingCatalog?.getSnapshot(),
  usageService: runtimes.providerUsageService,
  antigravityInstaller: runtimes.antigravityRuntimeInstaller,
  antigravityAccountService: runtimes.antigravityAccountService,
  getAntigravityAccountInfo: () => runtimes.antigravityAccountService.getCachedAccountInfo(),
  resolveSessionAttributions: (sessions) => botAttributionService.resolveSessionAttributions(sessions),
  prepareAttributions: () => botAttributionService.ensureCacheWarm(),
  getSessionSubagents: (sessionId) => sessionManager.getLatestSessionSubagents(sessionId),
});

pluginTelemetryService.requests.enablePersistence(dataDirectoryPath);
setCallObserver(request => {
  const session = request.jumpTarget?.kind === "session" ? sessionManager.getSessionById(request.jumpTarget.id) : undefined;
  if (session && request.operation === "assistant_api") {
    Object.assign(request, pluginTelemetryService.requestLocation(session));
  } else if (session && request.operation === "memory_curate") {
    const location = pluginTelemetryService.requestLocation(session);
    request.locationDetail = location.sourceLabel + " · 会话记忆提炼";
    request.workspaceName = location.workspaceName;
  }
  pluginTelemetryService.requests.record(request);
});
setLightweightTelemetryObserver(request => pluginTelemetryService.requests.record(request));
const inbox = new NeedsInputAggregator({
  approvals: stores.approvalStore, sessions: stores.sessionStore, manager: sessionManager,
  groups: botGroupStore, workers: botGroupService, bots: taskBotService,
}, payload => sessionManager.publishSessionEvent({
  type: "needs-input-updated", timestamp: payload.updatedAt, payload,
}));
// 流式正文不重置尾缘计时器，只有运行数量变化才触发汇总。
let lastRunningGroups = botGroupService.runningGroupCount();
let lastRunningThreads = taskBotService.runningThreadCount();
botGroupService.onGroupUpdate(({ reason }) => {
  const count = botGroupService.runningGroupCount();
  if (reason !== "live" || count !== lastRunningGroups) inbox.notify();
  lastRunningGroups = count;
});
taskBotService.onBotUpdate(({ reason }) => {
  const count = taskBotService.runningThreadCount();
  if (reason !== "live" || count !== lastRunningThreads) inbox.notify();
  lastRunningThreads = count;
});
sessionManager.onSessionEvent(message => {
  switch (message.type) {
    case "approval-requested": case "approval-resolved":
      return inbox.notify("approval:" + message.payload.approval.id);
    case "input-requested": case "input-resolved":
      return inbox.notify("input:" + message.payload.sessionId + ":" + message.payload.request.id);
    case "session-started": case "session-status": case "session-finished":
      inbox.notify();
  }
});

sessionManager.onSessionEvent((message) => {
  pushService?.session(message, id => sessionManager.getSessionById(id), id => taskBotService.pushOwner(id));
  // 群消息继续隔离，仅向遥测汇入白名单数值字段。
  try { pluginTelemetryService.turns.observe(message, id => sessionManager.getSessionById(id)); }
  catch { console.warn("[telemetry] 会话请求指标记录失败"); }
  pluginTelemetryService.tracker.observeServerMessage(message, (sessionId) => {
    const s = sessionManager.getSessionById(sessionId);
    return {
      model: s?.modelOverride || s?.modelLabel,
      provider: s?.provider,
      publicSessionId: isGroupEvent(sessionManager, message) ? groupTelemetryId(sessionId) : sessionId,
    };
  });
  // 会话回合完成时异步扫描工作区新产出的办公四大件（排除群内部镜像会话，避免重复登记）。
  if (
    message.sessionId
    && !isGroupEvent(sessionManager, message)
    && (
      message.type === "session-finished"
      || (
        message.type === "session-status"
        && !["starting", "running", "waiting-approval", "waiting-input"].includes(message.payload.status)
      )
    )
  ) {
    const session = sessionManager.getSessionById(message.sessionId);
    if (session) {
      const turnKey = session.lastCompletedTurnId || session.lastTurnStartedAt || session.lastTurnFinishedAt || "default";
      if (!shouldTriggerOfficeCollect(session.id, turnKey)) {
        return;
      }
      const recentEvents = sessionManager.listRecentSessionEvents(session.id, 30);
      const changedPaths: string[] = [];
      const activeTurnKey = session.lastCompletedTurnId;
      for (let i = recentEvents.length - 1; i >= 0; i -= 1) {
        const msg = recentEvents[i]?.message;
        if (!msg || msg.type !== "session-output") continue;
        const map = msg.payload.jsonPayload?.turnFileChanges as
          | Record<string, { files?: Array<{ path?: string; status?: string }> }>
          | undefined;
        if (!map || typeof map !== "object") continue;
        const bucket = (activeTurnKey && map[activeTurnKey]) || Object.values(map)[Object.values(map).length - 1];
        for (const f of bucket?.files ?? []) {
          if (f.path && f.status !== "deleted") changedPaths.push(f.path);
        }
        if (changedPaths.length > 0) break;
      }
      void collectSessionOfficeDeliverables({
        session,
        changedPaths,
        deliverablesIndex: officeDeliverablesIndex,
        taskBotService,
      }).catch(() => undefined);
    }
  }
});

const botGroupTemplateBridge = new BotGroupTemplateBridge({
  botGroupStore,
  taskBotStore,
  createGroup: (groupInput) => botGroupService.createGroup(groupInput),
  providers: {
    list: () => runtimes.unifiedProviderService.getAllProviders(),
    get: (id) => runtimes.unifiedProviderService.getStoredSnapshot(id),
  },
  modelDiscovery: runtimes.modelDiscovery,
  refreshBotHeartbeat: (botId) => taskBotService.refreshBotHeartbeat(botId),
});

const userPluginRpcService = new UserPluginRpcService({
  manager: userPluginManager,
  telemetry: pluginTelemetryService,
  workspace: {
    getAllowedRoots: () => allowedFilesystemRoots,
    getActiveWorkspacePath: () =>
      selectActiveWorkspacePath(sessionManager.listSessions().filter(s => s.internalOrigin !== "botgroup"), allowedFilesystemRoots),
    gitStatus: async (workspacePath) => {
      const page = await workspaceGitStatusService.load({ workspacePath, limit: 100 });
      return {
        branch: page.branch ?? "",
        dirty: page.counts.staged + page.counts.unstaged + page.counts.untracked > 0,
        changed: page.entries.map((entry) => ({
          path: entry.path,
          status: `${entry.indexStatus}${entry.worktreeStatus}`.trim() || "M",
        })),
      };
    },
  },
  sessions: {
    listSessions: async (opts) => {
      const limit = Math.max(1, Math.min(100, opts?.limit ?? 20));
      const all = sessionManager.listSessions().filter((s) => !s.internalOrigin && !s.hiddenAt);
      return {
        items: all.slice(0, limit).map((s) => pluginTelemetryService.buildSanitizedSessionInfo(s)),
      };
    },
    getMessages: async (sessionId, opts) => {
      if (isGroupEvent(sessionManager, { sessionId })) throw new PluginRpcError(404, "NOT_FOUND", "会话不存在");
      const limit = Math.max(1, Math.min(200, opts?.limit ?? 50));
      const events = await sessionManager.listSessionEventsAsync(sessionId, limit);
      const out: Array<{ id: string; role: string; text: string; createdAt: string }> = [];
      for (const item of events.slice(-limit)) {
        const rec = item as unknown as Record<string, unknown>;
        const text = typeof rec.text === "string"
          ? rec.text
          : typeof rec.content === "string"
            ? rec.content
            : "";
        if (!text) continue;
        out.push({
          id: String(rec.id ?? rec.eventId ?? ""),
          role: String(rec.role ?? rec.type ?? "assistant"),
          text,
          createdAt: String(rec.createdAt ?? rec.timestamp ?? new Date().toISOString()),
        });
      }
      return out;
    },
    createSession: async (input) => {
      const ws = allowedFilesystemRoots[0];
      if (!ws) throw new Error("workspace_not_configured");
      const created = await sessionManager.startSession({
        workspacePath: ws,
        title: input.title,
        prompt: input.prompt,
      });
      return { sessionId: created.id };
    },
    sendMessage: async (sessionId, input) => {
      if (isGroupEvent(sessionManager, { sessionId })) throw new PluginRpcError(404, "NOT_FOUND", "会话不存在");
      const updated = await sessionManager.continueSession({
        sessionId,
        prompt: input.text,
      });
      return { messageId: updated?.id ?? sessionId };
    },
  },
  botgroups: {
    listGroups: async () => {
      const groups = await botGroupService.listGroups();
      return groups.map((g) => ({
        id: g.id,
        name: g.name,
        memberCount: g.members.length,
      }));
    },
    listBots: (opts) => botAttributionService.listBots(opts),
    getMessages: async (groupId, opts) => {
      const tl = await botGroupService.getTimeline(groupId, { limit: opts?.limit ?? 50 });
      return tl.messages.map((m) => ({
        id: m.id,
        sender: m.senderName || m.senderType,
        ...(m.senderBotId ? { senderBotId: m.senderBotId } : {}),
        text: m.content,
        createdAt: m.createdAt,
      }));
    },
    postMessage: async (groupId, input) => {
      const res = await botGroupService.sendGroupMessage(groupId, {
        content: input.text,
      });
      return { messageId: res.userMessage.id };
    },
    listDeliverables: async (groupId) => {
      const dir = botGroupStore.workspaceDir(groupId);
      const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
      const out: Array<{ name: string; sizeBytes: number; updatedAt: string }> = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const st = await fsp.stat(path.join(dir, entry.name)).catch(() => undefined);
        if (!st) continue;
        out.push({
          name: entry.name,
          sizeBytes: st.size,
          updatedAt: new Date(st.mtimeMs).toISOString(),
        });
      }
      return out;
    },
    exportTemplate: (groupId) => botGroupTemplateBridge.exportTemplate(groupId),
    getCloneResources: () => botGroupTemplateBridge.getCloneResources(),
    previewImport: (input) =>
      botGroupTemplateBridge.previewImport(input as unknown as BotGroupPreviewImportInput),
    importTemplate: (pluginId, input) =>
      botGroupTemplateBridge.importTemplate(
        pluginId,
        input as unknown as BotGroupImportTemplateInput,
      ),
  },
  agents: {
    listModels: async () => {
      const providers = runtimes.unifiedProviderService.list();
      const out: Array<{ id: string; label: string; provider: string }> = [];
      for (const p of providers) {
        if (!p.enabled) continue;
        const modelNames = p.models.length > 0 ? p.models : p.defaultModel ? [p.defaultModel] : [];
        for (const m of modelNames) {
          out.push({ id: m, label: `${p.displayName} / ${m}`, provider: p.type });
        }
      }
      return out;
    },
    invokeModel: async (input) => {
      const all = runtimes.unifiedProviderService.getAllProviders().filter((p) => p.enabled);
      const picked = (input.modelId
        ? all.find((p) => p.defaultModel === input.modelId || p.models.includes(input.modelId!))
        : undefined) ?? all[0];
      if (!picked) {
        throw new Error("no_enabled_provider");
      }
      const model = input.modelId || picked.defaultModel || picked.models[0] || "gpt-4o-mini";
      const res = await callLightweightProvider({
        telemetry: { sourceType: "draft", operation: "plugin_llm", sourceLabel: "插件调用", locationDetail: "插件 · " + input.invokedByPluginId },
        provider: picked,
        model,
        instructions: input.system ?? "You are a helpful assistant.",
        userPrompt: input.prompt,
        signal: input.signal,
        maxTokens: input.maxTokens,
        temperature: input.temperature,
      });
      return {
        text: res.text,
        modelId: res.meta.model,
        ...(res.usage
          ? { usage: { inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens } }
          : {}),
      };
    },
  },
});
const marketService = new MarketService(new MarketTransport(config.marketRelayUrl, () => relayIdentityStore.loadOrCreate(config.relay)), templateStore, templateApplyService);
userPluginRouteService = new UserPluginRouteService(userPluginManager, userPluginRpcService, marketService);

const memoryGovernanceService = new MemoryGovernanceService({
  bridge: memoryBridge,
  taskBotStore,
  botGroupStore,
});

const channels = createGatewayChannelsAndSchedules({
  config,
  dataDirectoryPath,
  allowedFilesystemRoots,
  persistence: stores.persistence,
  scheduleStore: stores.scheduleStore,
  scheduleRunOutputStore: stores.scheduleRunOutputStore,
  scheduleToolTokenRegistry: stores.scheduleToolTokenRegistry,
  approvalStore: stores.approvalStore,
  sessionTokenUsageStore: stores.sessionTokenUsageStore,
  unifiedProviderService: runtimes.unifiedProviderService,
  modelDiscovery: runtimes.modelDiscovery,
  codexExtensionService: runtimes.codexExtensionService,
  sessionManager,
  gatewayMemory,
  taskBotService,
  botGroupService,
  userPluginManager,
});

botGroupService.taskCallbacks.protect = (...args) => taskBotService.protectGroupCallback(...args);
// 按群顺序核对，不遍历历史聊天，不启动旧业务回合。
for (const group of await botGroupStore.listGroups()) {
  await botGroupStore.warmPendingAsks(group.id).catch(() => console.warn("[群待拍板] 索引恢复失败", group.id));
  await botGroupService.todos.restore(group).catch(() => console.warn("[群待办] 恢复失败", group.id));
  if (resolveTaskIsolationMode(group) !== "enforced") continue;
  try {
    const pending = await botGroupService.initializeLedger(group.id);
    for (const id of pending) await botGroupService.taskCallbacks.notifyTask(group.id,id,true)
      .catch(()=>console.warn("[群回传] 重启核对失败",group.id));
  } catch { console.warn("[群台账] 本群暂停新接纳",group.id); }
}

const consoleDashboard = createGatewayConsoleDashboard({
  config,
  dataDirectoryPath,
  allowedFilesystemRoots,
  officialCodexProvider: runtimes.officialCodexProvider,
  getSessionManager: () => sessionManager,
  usageLedgerStore: stores.usageLedgerStore,
  updateManifestService,
  unifiedProviderService: runtimes.unifiedProviderService,
  claudeCodeUnifiedConfig: runtimes.claudeCodeUnifiedConfig,
  claudeCodeClient: runtimes.claudeCodeClient,
  antigravityClient: runtimes.antigravityClient,
  devecoCodeClient: runtimes.devecoCodeClient,
  modelDiscovery: runtimes.modelDiscovery,
});
invalidateConsoleDerivedCaches = () => consoleDashboard.invalidateDerivedCaches();

const scheduleAssistantWorkspaceCleanup = createAssistantWorkspaceCleanupScheduler(
  assistantSessionRuntime,
);
const timelineReadBudget = new HttpReadBudget(16);
const eventHistoryReadBudget = new HttpReadBudget(16);
const sessionTokenUsageRecovery = new SessionTokenUsageRecovery({
  store: stores.sessionTokenUsageStore,
  load: (sessionId) => sessionManager.listSessionEventsAsync(sessionId, 2),
  isSessionPresent: (sessionId) => sessionManager.getSessionById(sessionId) !== undefined,
  onRecovered: () => stores.persistence.scheduleSessionTokenUsageSave(
    () => stores.sessionTokenUsageStore.toSnapshot(),
  ),
});
const reasoningPolicyReadBudget = new HttpReadBudget(4);
const appUsageRegistry = new AppUsageRegistry(
  path.join(dataDirectoryPath, "usage-report-apps.json"),
);
const usageReportScheduler = new UsageReportScheduler({
  disabledByEnv: config.usageReportDisabled === true,
  reportUrl: config.relayServiceUrl ? deriveUsageReportUrl(config.relayServiceUrl) : undefined,
  gatewayVersion: config.gatewayVersion,
  preferenceFilePath: path.join(dataDirectoryPath, "usage-report.json"),
  loadIdentity: () => relayIdentityStore.loadOrCreate(config.relay),
  describeDevice: () => describeGatewayDevice(),
  listApps: () => appUsageRegistry.list(),
  isRelayEnabled: () => relayController.getStatus().enabled,
  // 只看会话最近更新时间，会话数量有限，每天一次的 O(n) 扫描可忽略。
  wasUsedRecently: () => {
    const since = Date.now() - 24 * 60 * 60 * 1_000;
    return sessionManager.listSessions().some((session) =>
      Date.parse(session.lastUpdatedAt) >= since);
  },
  send: postUsageReport,
  log: (message) => console.warn(message),
});
await usageReportScheduler.loadPreference();
const tokenTelemetry = new TokenTelemetryScheduler({
  account: { store: accountProfileStore, username: config.authUsername, dir: dataDirectoryPath },
  reportUrl: config.relayServiceUrl ? deriveUsageReportUrl(config.relayServiceUrl) : undefined,
  identity: () => relayIdentityStore.loadOrCreate(config.relay),
  preference: usageReportScheduler,
  statePath: path.join(dataDirectoryPath, "token-telemetry.json"),
  collect: now => tokenDays({
    sessions: sessionManager.listSessions(),
    usageLedgerSnapshot: stores.usageLedgerStore.telemetrySnapshot(now - 48 * 3600000),
    usageHistorySupplement: stores.usageHistorySupplement,
    tokenUsageSnapshot: stores.sessionTokenUsageStore.toSnapshot(),
    localHistory: userPluginRouteService.localTelemetry?.history?.snapshot,
  }, now),
});

// ── 4. HTTP 路由装配与服务器监听 ───────────────────────────────────────────

const voucherService = new VoucherService({
  relayBaseUrl: config.voucherRelayBaseUrl,
  providers: runtimes.unifiedProviderService,
  withProviderMutation: (operation) => runtimes.appServerClient.withProviderMutation(VOUCHER_PROVIDER_ID, operation),
  applyProvider: async (provider) => {
    consoleDashboard.clearConsoleUsageCaches();
    await runtimes.codexRuntimeConfig.prepare(provider);
  },
});

const computerUseGateway = createGatewayComputerUse(
  config,
  runtimes.computerUse,
  stores.sessionStore,
  stores.approvalStore,
  sessionManager,
  runtimes.unifiedProviderService,
  taskBotService,
  browserToolTokenRegistry,
  dataDirectoryPath,
);
browserMcpAvailableCheckFn = async () => (await computerUseGateway.service.capabilities()).available === true;
browserTaskBotMetaFn = (sessionId) => taskBotService.findThreadBySessionId(sessionId);
browserInterruptFn = (sessionId) => computerUseGateway.browserMcpRouteService.abortGatewaySessionRuns(sessionId);

const skillCenterRouteService = new SkillCenterRouteService(skillCenterManager, skillMarketplaceService,marketService);
const storageGovernance = new StorageGovernanceService({
  reclaimWorktrees: createWorktreeReclaimer({
    store: botGroupStore, groups: botGroupService, undo: stores.turnFileUndo,
    sessionBusy: (id, cutoff) => {
      const session = sessionManager.getSessionById(id);
      return !!sessionManager.getLatestSessionSubagents(id)?.some(a =>
        ["running", "pending", "waitingApproval"].includes(a.status))
        || stores.inputRequestStore.listBySession(id).some(r => ["pending", "sending", "uncertain"].includes(r.status))
        || (!!session && (["running", "starting", "waiting-approval"].includes(session.status)
          || !(Date.parse(session.lastUpdatedAt) <= cutoff)));
    },
  }),
  dataDir: dataDirectoryPath,
  runtimes: [runtimes.codexRuntimeInstaller, runtimes.claudeRuntimeInstaller],
  readOnlyPlugins: [config.piAgentRuntimeDir],
  retentionDays: config.eventHistoryRetention.retentionDays,
  active: (category, key) => {
    if (category === "history_backups") {
      try {
        const session = sessionManager.getSessionById(decodeURIComponent(key));
        return !!session && ["running", "starting", "waiting-approval"].includes(session.status);
      } catch { return true; }
    }
    return sessionManager.listSessions().some(s => {
      if (!["running", "starting", "waiting-approval"].includes(s.status)) return false;
      if (category === "profile_cache") return s.provider === "antigravity" && (!s.antigravityAccountId || s.antigravityAccountId === path.basename(key));
      return key === path.resolve(runtimes.codexRuntimeInstaller.runtimeDir) ? !s.provider || s.provider === "codex" : s.provider === "claude-code";
    });
  },
});
storageGovernance.start();

const uiStylePacksStore = new UiStylePacksStore(dataDirectoryPath);
const sideChatService = new SideChatService({
  adapters: createSideChatRealAdapters({
    getProvider: (id) => runtimes.unifiedProviderService.getStoredSnapshot(id),
    claudeRuntimeInstaller: runtimes.claudeRuntimeInstaller,
    piAgentSdkInstaller: runtimes.piAgentSdkInstaller,
    appServerClient: runtimes.appServerClient,
    resolveAntigravityExecutable: () => findAntigravityExecutable()?.executable,
    resolveAntigravityEnv: (accountId) => runtimes.antigravityAccountService.getEnvOverridesForAccount(accountId),
  }),
  resolveTarget: async (scope, _principalId, override) => {
    const resolveAntigravityAuthMeta = (driver: SideChatDriverKind, model?: string) => {
      if (driver !== "antigravity") return {};
      const accountId = runtimes.antigravityAccountService.getActiveAccountContext().accountId;
      if (!accountId) {
        return {
          // 未绑定活跃槽位时 Fail-Closed，禁止跳过配额校验。
          cachedQuotaAllowsCall: () => false,
        };
      }
      return {
        accountId,
        // 仅读未过期缓存配额桶并按当前模型组判定，避免其他模型组 0% 误杀可用模型（热路径 0 次 /quota 探测）。
        cachedQuotaAllowsCall: () => {
          const snap = runtimes.antigravityAccountService.getCachedQuotaForAccount(accountId);
          const { scopeKey } = resolveAntigravityScopeFromModel(model, snap);
          return doesCachedAntigravityQuotaAllowCall(snap, Date.now(), scopeKey);
        },
      };
    };
    const resolveEffectiveRuntime = (bot: { providerConfigId?: string; provider?: string; model?: string }) => {
      const overrideProviderId = override?.providerConfigId?.trim();
      const overrideModel = override?.model?.trim();
      const reasoningEffort = override?.reasoningEffort?.trim() || undefined;
      if (overrideProviderId) {
        const overrideProvider = runtimes.unifiedProviderService.getStoredSnapshot(overrideProviderId);
        if (!overrideProvider || overrideProvider.enabled === false) {
          throw new SideChatError({
            statusCode: 400,
            errorCode: "side_chat_provider_unavailable",
            userMessage: "所选旁聊模型服务不存在或已停用。",
          });
        }
        const driver = mapSideChatDriverKind(overrideProvider.type);
        if (!driver) {
          throw new SideChatError({
            statusCode: 503,
            errorCode: "side_chat_driver_unavailable",
            userMessage: "所选旁聊模型服务暂不支持只读旁聊。",
          });
        }
        const model = overrideModel || overrideProvider.defaultModel?.trim() || overrideProvider.models?.[0];
        return {
          driver,
          providerConfigId: overrideProviderId,
          model,
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ...resolveAntigravityAuthMeta(driver, model),
        };
      }
      const provider = bot.providerConfigId ? runtimes.unifiedProviderService.getStoredSnapshot(bot.providerConfigId) : undefined;
      const driver = mapSideChatDriverKind(provider?.type ?? bot.provider);
      if (!driver) return null;
      const model = overrideModel || bot.model;
      return {
        driver,
        providerConfigId: bot.providerConfigId,
        model,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...resolveAntigravityAuthMeta(driver, model),
      };
    };
    if (scope.scopeType === "taskbot") {
      const bot = await taskBotStore.getBot(scope.scopeId).catch(() => undefined);
      if (!bot || bot.enabled === false) return null;
      const botDir = path.resolve(taskBotStore.botDir(bot.id));
      const threadMeta = await readPrimaryThreadMetaReadOnly(botDir);
      const canonicalProject = resolveCanonicalTaskBotProjectKey({
        boundProjectId: threadMeta.boundProjectId,
        workspacePath: bot.workspacePath,
      });
      const runtimeMeta = resolveEffectiveRuntime(bot);
      if (!runtimeMeta) return null;
      return {
        authorized: true,
        ...runtimeMeta,
        botName: bot.name,
        personaSummary: bot.description || bot.name,
        botDir,
        managedBaseDir: botDir,
        contextEpoch: threadMeta.contextEpoch,
        boundProjectId: canonicalProject,
        boundProjectName: bot.workspacePath?.trim() ? path.basename(path.resolve(bot.workspacePath.trim())) : (canonicalProject ? path.basename(canonicalProject) : undefined),
        taskBotBoundProjectDir: bot.workspacePath?.trim() ? path.resolve(bot.workspacePath.trim()) : undefined,
      };
    }
    const group = await botGroupStore.getGroup(scope.scopeId).catch(() => undefined);
    if (!group || group.enabled === false || !scope.targetBotId) return null;
    const member = group.members.find((m) => m.botId === scope.targetBotId);
    if (!member) return null;
    const bot = await taskBotStore.getBot(member.botId).catch(() => undefined);
    if (!bot || bot.enabled === false) return null;
    const runtimeMeta = resolveEffectiveRuntime(bot);
    if (!runtimeMeta) return null;
    const groupWorkspace = path.resolve(botGroupStore.workspaceDir(group.id));
    const activeWorktree = group.workspacePath ? await botGroupService.getActiveGroupWorktreePath(group).catch(() => undefined) : undefined;
    const liveSummary = botGroupService.getMemberLiveSummaryReadOnly(group.id, member.botId);
    const committedLatestSeq = botGroupStore.getLatestSeqReadOnly(group.id);
    return {
      authorized: true,
      ...runtimeMeta,
      botName: bot.name,
      personaSummary: bot.description || bot.name,
      groupName: group.name,
      groupDescription: group.description,
      ...(liveSummary ? { liveSummary } : {}),
      ...(committedLatestSeq !== undefined ? { committedLatestSeq } : {}),
      groupDir: path.resolve(botGroupStore.groupDir(group.id)),
      managedBaseDir: groupWorkspace,
      groupMode: group.worktreeMode === "direct" ? "direct" : (group.workspacePath ? "isolated" : "office_doc_only"),
      groupActiveWorktreeDir: activeWorktree,
      groupBoundDir: group.workspacePath ? path.resolve(group.workspacePath) : undefined,
    };
  },
});
sideChatServiceRef = sideChatService;
const officeBootstrapStore = new OfficeBootstrapStore(dataDirectoryPath);
const officePackService = new OfficePackService(officeBootstrapStore);
const officeAuditLog = new OfficeAuditLog(dataDirectoryPath);
const officePreviewEngine = new PreviewRenderEngine(dataDirectoryPath, {
  checkLibreOffice: async () => (await officeBootstrapStore.probeHostCapabilities()).libreOfficeAvailable,
  checkPoppler: async () => (await officeBootstrapStore.probeHostCapabilities()).popplerAvailable,
});
const officeLocalFoldersStore = new OfficeLocalFoldersStore(dataDirectoryPath, {
  filesystemRootsStore,
  allowedFilesystemRoots,
  onRootPublished: (canonicalRoot) => {
    workspaceGitStatusService.addAllowedFilesystemRoot(canonicalRoot);
    workspaceGitBrowserService.addAllowedFilesystemRoot(canonicalRoot);
    workspaceGitHistoryService.addAllowedFilesystemRoot(canonicalRoot);
  },
});
const officeLocalFoldersService = new OfficeLocalFoldersService(officeLocalFoldersStore);
const officeDeliverablesZipService = new OfficeDeliverablesZipService(dataDirectoryPath);
void officeDeliverablesZipService.purgeAllOnStartup();
const officeRevisionsService = new OfficeRevisionsService(dataDirectoryPath, officeDeliverablesIndex, officeAuditLog);
void officeRevisionsService.purgeStaleUploadsOnStartup();
const officeVoiceProvider = new OfficeVoiceProvider(dataDirectoryPath, officeBootstrapStore, {
  getProvider: (id) => runtimes.unifiedProviderService.getStored(id),
});
const officeVoiceOrchestrator = new OfficeVoiceOrchestrator(dataDirectoryPath, officeVoiceProvider, {
  polishTranscript: async ({ rawTranscript, signal }) => {
    const preset = await officeBootstrapStore.readPreset();
    if (!preset.voiceSettings.autoPolish) return rawTranscript;
    const preferredIds = [
      preset.voiceSettings.asrProviderConfigId,
      preset.voiceSettings.ttsProviderConfigId,
      ...runtimes.unifiedProviderService.list().map((p) => p.id),
    ].filter((id): id is string => Boolean(id));
    for (const id of preferredIds) {
      const stored = runtimes.unifiedProviderService.getStored(id);
      if (!stored || stored.enabled === false || !stored.apiKey?.trim() || stored.type === "claude-code") continue;
      const polished = await polishTranscriptViaProvider({
        rawTranscript,
        hotwords: preset.hotwords,
        provider: stored,
        signal,
        assertSafeEndpoint: assertSafeVoiceEndpoint,
      });
      if (polished) return polished;
      break;
    }
    return rawTranscript;
  },
});
void officeVoiceOrchestrator.purgeStaleUploadsOnStartup();

const gatewayInstanceId = loadOrCreateGatewayInstanceId(dataDirectoryPath);
const consoleQrLoginStore = new ConsoleQrLoginStore();

const routeDeps: GatewayRouteDeps = {
  agentResources: new AgentResourceMonitor({
    instances: () => [
      ...runtimes.appServerClient.resourceInstances(), ...runtimes.claudeCodeClient.resourceInstances(),
      ...runtimes.antigravityClient.resourceInstances(), ...runtimes.devecoCodeClient.resourceInstances(),
      ...runtimes.piAgentClient.resourceInstances(),
    ],
    sessions: () => sessionManager.listSessions(),
    approvals: () => stores.approvalStore.pendingSessionIds(),
    hasBackground: id => !!sessionManager.getLatestSessionSubagents(id)?.some(a =>
      a.status === "running" || a.status === "pending" || a.status === "waitingApproval"),
    hasInput: id => stores.inputRequestStore.listBySession(id).some(r => ["pending", "sending", "uncertain"].includes(r.status)),
    attribution: sessions => botAttributionService.resolveSessionAttributions(sessions),
    patterns: () => skillCenterManager.mcpCommandPatterns(),
  }),
  storageGovernance,
  config,
  gatewayInstanceId,
  consoleQrLoginStore,
  ...(runtimeBuildCommit ? { runtimeBuildCommit } : {}),
  buildVerification: runtimeBuildVerification.status,
  processStartedAt,
  gatewayProtocolCapabilities,
  appReleaseDirectoryPath,
  versionDirectoryPath,
  allowedFilesystemRoots,
  relayController,
  updateManifestService,
  gatewayUpdateCoordinator,
  scheduleRouteService: channels.scheduleRouteService,
  memoryBridge,
  memoryGovernanceService,
  memoryRouteService,
  botGroupActionToolRouteService,
  browserMcpRouteService: computerUseGateway.browserMcpRouteService,
  scheduleEngine: channels.scheduleEngine,
  scheduleStore: stores.scheduleStore,
  channelPluginRouteService: channels.channelPluginRouteService,
  userPluginRouteService,
  customPetStore,
  customPetCharacterBridge: userPluginManager,
  skillCenterRouteService,
  uiStylePacksStore,
  sideChatService,
  officeBootstrapStore,
  officePackService,
  officeDeliverablesIndex,
  officeDeliverablesZipService,
  officePreviewEngine,
  officeLocalFoldersStore,
  officeLocalFoldersService,
  officeRevisionsService,
  officeApprovalStore: stores.approvalStore,
  officeAuditLog,
  officeVoiceProvider,
  officeVoiceOrchestrator,
  readOfficeScheduleRunOutput: (run) => stores.scheduleRunOutputStore.resolve(run, (id, limit, before) => before
    ? sessionManager.listRecentSessionEventsBefore(id, limit, before)
    : sessionManager.listRecentSessionEvents(id, limit)),
  notificationRegistry: channels.notificationChannelRegistry,
  ilinkBindingService: channels.ilinkBindingService,
  ilinkWorker: channels.ilinkManagedWorker,
  isFeishuPluginInstalled: channels.isFeishuPluginInstalled,
  feishuWorker: channels.feishuWorker,
  getOfficePendingL3Count: () => stores.approvalStore.listPendingApprovals({ riskLevel: "L3" }).length,
  isOfficeImageEditConfigured: () =>
    skillCenterManager.mcpCommandPatterns().some((cmd) => /openai-image|image[_-]?edit|inpaint/i.test(cmd)),
  taskBotService,
  modelGroupService: taskBotModelGroupService,
  taskBotRateLimiter,
  authRateLimiter: new AuthRateLimiter(),
  templateStore,
  templateApplyService,
  marketService,
  accountProfileStore,
  botGroupService,
  gatewayMemory,
  sessionManager,
  sessionInsightService: stores.sessionInsightService,
  sessionImportJobService,
  sessionTokenUsageStore: stores.sessionTokenUsageStore,
  sessionTokenUsageRecovery,
  usageLedgerStore: stores.usageLedgerStore,
  modelPricingCatalog: stores.modelPricingCatalog,
  usageHistorySupplement: stores.usageHistorySupplement,
  persistence: stores.persistence,
  turnFileUndo: stores.turnFileUndo,
  chunkedAttachmentUploadStore: stores.chunkedAttachmentUploadStore,
  assistantSessionRuntime,
  feishuConversationStore: channels.feishuConversationStore,
  appUsageRegistry,
  usageReportScheduler,
  pushService,
  tokenTelemetry,
  modelReasoningPolicyStore,
  piModelCatalogService: runtimes.piModelCatalogService,
  antigravityClient: runtimes.antigravityClient,
  devecoCodeClient: runtimes.devecoCodeClient,
  extensionCenterService,
  codexProviderServices: runtimes.codexProviderServices,
  legacyCodexExtensionService: runtimes.legacyCodexExtensionService,
  codexMemoryService: runtimes.codexMemoryService,
  mcpOauthCallbackProxy: runtimes.mcpOauthCallbackProxy,
  boardDeviceStore: stores.boardDeviceStore,
  unifiedProviderService: runtimes.unifiedProviderService,
  voucherService,
  providerUsageService: runtimes.providerUsageService,
  legacyProviderUsageService: runtimes.legacyProviderUsageService,
  deepseekHarnessClient: runtimes.deepseekHarnessClient,
  appServerClient: runtimes.appServerClient,
  codexRuntimeConfig: runtimes.codexRuntimeConfig,
  codexAccountService: runtimes.codexAccountService,
  codexOfficialAccountService: runtimes.codexOfficialAccountService,
  antigravityAccountService: runtimes.antigravityAccountService,
  devecoAccountService: runtimes.devecoAccountService,
  claudeAccountService: runtimes.claudeAccountService,
  rediscoverClaudeModels: runtimes.rediscoverClaudeModels,
  accountFailoverCoordinator: runtimes.accountFailoverCoordinator,
  acpRuntimeSettingsStore: runtimes.acpRuntimeSettingsStore,
  antigravityRuntimeInstaller: runtimes.antigravityRuntimeInstaller,
  codexRuntimeInstaller: runtimes.codexRuntimeInstaller,
  claudeRuntimeInstaller: runtimes.claudeRuntimeInstaller,
  cliAutoProvisionService: runtimes.cliAutoProvisionService,
  piAgentSdkInstaller: runtimes.piAgentSdkInstaller,
  devecoCodeRuntimeInstaller: runtimes.devecoCodeRuntimeInstaller,
  claudeCodeUnifiedConfig: runtimes.claudeCodeUnifiedConfig,
  modelDiscovery: runtimes.modelDiscovery,
  filesystemRootsStore,
  getBuiltinReadonlyRoots: () => filesystemRootsStore.getBuiltinReadonlyRoots(),
  managedWorkspaceRootStore,
  workspaceGitStatusService,
  workspaceGitHistoryService,
  workspaceGitBrowserService,
  timelineReadBudget,
  eventHistoryReadBudget,
  reasoningPolicyReadBudget,
  consoleDashboard,
  refreshCodexRuntimeConfig: runtimes.refreshCodexRuntimeConfig,
  scheduleAssistantWorkspaceCleanup,
};

const remoteNodeManager = new RemoteNodeManager();
const handleRemoteNodeRoutes = createRemoteNodeRoutes({
  store: new RemoteNodeStore(dataDirectoryPath), manager: remoteNodeManager, gatewayVersion: config.gatewayVersion,
});

// 大文件流式上传不按总传输时长截断；请求头仍受独立超时约束。
const server = http.createServer({ requestTimeout: 0, headersTimeout: 60_000 }, isolateHttpRequest(async (req, res) => {
  bindHttpRequestContext(req, res);
  const url = req.url ?? "/";
  const requestUrl = new URL(url, `http://${req.headers.host ?? "127.0.0.1"}`);
  const pathname = requestUrl.pathname;
  if (managedWorker?.handleShutdownRoute(req, res, pathname)) return;
  const method = req.method ?? "GET";
  const isProtectedRequest = PROTECTED_PREFIXES.some((prefix) =>
    pathname.startsWith(prefix),
  );
  const isWidgetRequest = pathname.startsWith("/widget");
  const authorizedAsUser = isAuthorizedRequest(req, config);
  const authorizedAsBoard = isWidgetRequest || (!authorizedAsUser && isRemoteNodeRoute(pathname))
    ? stores.boardDeviceStore.validateWidgetToken(extractTokenFromRequest(req))
    : false;

  const ctx: GatewayHttpRequestContext = {
    req,
    res,
    url,
    requestUrl,
    pathname,
    method,
    authorizedAsUser,
    authorizedAsBoard,
  };

  if (await handleRemoteNodeRoutes(ctx)) return;
  if (await handlePublicAndAuthRoutes(ctx, routeDeps)) return;

  if (
    isProtectedRequest
    && !checkProtectedHttpAuth(
      req,
      res,
      routeDeps.authRateLimiter,
      authorizedAsUser || authorizedAsBoard,
    )
  ) {
    return;
  }

  if (method === "GET" && pathname === "/needs-input") {
    res.setHeader("Cache-Control", "no-store");
    const result = await inbox.query(requestUrl.searchParams);
    writeJson(res, result ? 200 : 400, result ?? { error: "invalid_domain" });
    return;
  }

  // 群接口仅复用明确列出的处理器，绝不向普通会话开放群内操作。
  const scoped = groupSessionRoute(method, pathname);
  if (scoped) {
    if (!checkProtectedHttpAuth(req, res, routeDeps.authRateLimiter, authorizedAsUser)) return;
    if (!await botGroupService.ownsGroupSession(scoped.group, scoped.id)) {
      writeJson(res, 404, { error: "botgroup_session_not_found" });
      return;
    }
    const scopedCtx = { ...ctx, pathname: scoped.path, url: scoped.path + requestUrl.search };
    if (await handleSessionContentRoutes(scopedCtx, routeDeps)) return;
    if (await handleSessionInspectionRoutes(scopedCtx, routeDeps)) return;
    if (await handleSessionControlRoutes(scopedCtx, routeDeps)) return;
    writeJson(res, 404, { error: "not_found" });
    return;
  }
  const blockedId = blockedGroupSession(sessionManager, pathname, url);
  if (blockedId) {
    writeJson(res, 404, { error: "session_not_found", sessionId: blockedId });
    return;
  }

  if (await computerUseGateway.handle(ctx)) return;
  if (await handleConsoleQrProtectedRoutes(ctx, routeDeps)) return;
  if (await handlePlatformRoutes(ctx, routeDeps)) return;
  if (await handleBoardRoutes(ctx, routeDeps)) return;
  if (await handleProviderRoutes(ctx, routeDeps)) return;
  if (await handleConsoleApiRoutes(ctx, routeDeps)) return;
  if (await handleSessionContentRoutes(ctx, routeDeps)) return;
  if (await handleSessionInspectionRoutes(ctx, routeDeps)) return;
  if (await handleFilesystemRoutes(ctx, routeDeps)) return;
  if (await handleSessionActionRoutes(ctx, routeDeps)) return;
  if (await handleSessionControlRoutes(ctx, routeDeps)) return;
  if (handleProtocolRoute(ctx, routeDeps)) return;

  writeJson(res, 404, { error: "not_found" });
}, (error, req) => {
  // 只记录路径，不输出查询参数、认证信息或请求正文。
  console.error(
    "[http-request] 请求处理异常",
    req.method,
    req.url?.split("?")[0],
    error instanceof Error ? error.name : "UnknownError",
  );
}));

attachGatewayWebSocketServer(server, config, sessionManager, {
  onPushPresence: (connection,id) => pushService?.presence(connection,id),
  botGroupService,
  taskBotService,
  onPluginsChanged: subscribePluginsChanged,
  onSessionUsageUpdated: (listener) => pluginTelemetryService.tracker.onUsageUpdated(listener),
  authRateLimiter: routeDeps.authRateLimiter,
});
computerUseGateway.attach(server);
attachRemoteNodeWebSocketProxy(
  server,
  remoteNodeManager,
  (request) => isAuthorizedRequest(request, config),
  routeDeps.authRateLimiter,
);
attachConsoleWebSocketServer(
  server,
  config,
  sessionManager,
  (request) => consoleDashboard.buildConsoleDashboardSnapshot(
    `http://127.0.0.1:${config.port}`,
    request,
  ),
  {
    botGroupService,
    taskBotService,
    onPluginsChanged: subscribePluginsChanged,
    onSessionUsageUpdated: (listener) => pluginTelemetryService.tracker.onUsageUpdated(listener),
    onComputerUseUpdated: computerUseGateway.onUpdated,
    authRateLimiter: routeDeps.authRateLimiter,
  },
);

function stopScheduleBackgroundWorkers(): void {
  usageReportScheduler.stop();
  tokenTelemetry.stop();
  channels.scheduleEngine.stop();
  channels.taskBotHeartbeatScheduler?.stop();
  channels.notificationOutboxWorker.stop();
  channels.ilinkManagedWorker.stop();
}

function detachTerminationSignalHandlers(): void {
  process.removeListener("SIGINT", handleSigint);
  process.removeListener("SIGTERM", handleSigterm);
}

const gracefulShutdown = {
  detach: detachTerminationSignalHandlers,
  beforeForward: createGatewayShutdownTask({
    stopRelay: async () => {
      await Promise.all([remoteNodeManager.shutdown(), relayController.shutdown()]);
    },
    stopBackgroundWorkers: stopScheduleBackgroundWorkers,
    stopChannelPlugins: () => channels.channelPluginManager.stop(),
    flushSessions: async () => {
      // 先中止协作群在途等待，避免底层 runtime 停机早于 dispose 触发 gateway_restart 假失败与红字。
      botGroupService.beginShutdown();
      // 空闲待命的 claude 进程不会自行退出，先关掉，避免 Gateway 退出后遗留孤儿进程。
      runtimes.claudeCodeClient.closeWarmSessions();
      runtimes.codexOfficialAccountService.shutdown();
      runtimes.antigravityAccountService.shutdown();
      runtimes.devecoAccountService.shutdown();
      runtimes.claudeAccountService.shutdown();
      // 退出时立即并行通知各 runtime 停机，并为 Codex app-server 启用超时 SIGKILL 兜底防遗留孤儿进程。
      const appServerStopPromise = runtimes.appServerClient.stop({ forceKillOnTimeout: true });
      await Promise.allSettled([
        runtimes.antigravityClient.shutdown(),
        runtimes.devecoCodeClient.shutdown(),
        appServerStopPromise,
      ]);
      await sessionManager.stopSessionReconciliation();
      await Promise.all([
        runtimes.computerUse.shutdown(),
        stores.persistence.flushSessions(),
        botGroupStore.flush(),
        stores.persistence.flushUsageSnapshots(),
        sessionManager.flushAgentPersistence(),
        stores.sessionInsightService.flush(),
      ]);
      await storageGovernance.stop();
      taskBotService.close();
      botGroupService.dispose();
      await Promise.all([botGroupStore.flush(), stores.persistence.flushPendingWrites()]);
      defaultP2pProbeCoordinator.disposeAll();
      defaultP2pTunnelManager.disposeAll();
      // 停机/自重启前冲刷聚批记忆蒸馏缓冲，防止未到静默窗口的规则写入丢失（最多等待 3s）。
      let flushMemoryTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled([memoryBridge.flushBatchBuffers(), pluginTelemetryService.turns.drain()]),
        new Promise<void>((resolve) => {
          flushMemoryTimer = setTimeout(resolve, 3_000);
          flushMemoryTimer.unref?.();
        }),
      ]);
      if (flushMemoryTimer) clearTimeout(flushMemoryTimer);
      pluginTelemetryService.local.setEnabled(false);
      pluginTelemetryService.requests.flush();
      memoryBridge.dispose();
      await gatewayMemory.close();
      await stores.chunkedAttachmentUploadStore.dispose();
      await stores.turnFileUndo.flush();
      await Promise.race([
        userPluginManager.drainHooks(),
        new Promise((resolve) => setTimeout(resolve, 2_000)),
      ]);
    },
    closePersistence: () => stores.persistence.close(),
  }),
  onError: (error) => {
    console.error(
      "[gateway] 退出前会话持久化失败:",
      error instanceof Error ? error.message : String(error),
    );
  },
  forward: (signal) => process.kill(process.pid, signal),
} satisfies Parameters<typeof createGracefulSignalForwarder>[0];
const forwardTerminationSignal = createGracefulSignalForwarder(gracefulShutdown);
managedWorker?.setShutdownTask(gracefulShutdown.beforeForward);

function handleSigint(): void {
  if (managedWorker) managedWorker.requestShutdown();
  else forwardTerminationSignal("SIGINT");
}

function handleSigterm(): void {
  if (managedWorker) managedWorker.requestShutdown();
  else forwardTerminationSignal("SIGTERM");
}

process.once("SIGINT", handleSigint);
process.once("SIGTERM", handleSigterm);

server.listen(config.port, config.host, () => {
  managedWorker?.announceReady(server.address());
  sessionManager.startSessionReconciliation();
  // Relay 只能在本地 HTTP 服务已监听后接入，避免公网请求转发到尚未就绪的 Gateway。
  void relayController.activateAfterGatewayListen();
  // 计划内自重启交接单次消费：推进运维 Bot 游标、发回执并原子清理 deploy-pending.json，杜绝重放旧指令。
  void consumeDeployPendingOnStartup({
    dataDirectoryPath,
    ...(runtimeBuildCommit ? { runningCommit: runtimeBuildCommit } : {}),
    buildVerification: runtimeBuildVerification.status,
    currentPid: process.pid,
    onVerified: async (record, meta) => {
      await botGroupService.handleDeployPendingCompleted(record, meta);
    },
  }).then((res) => {
    if (res.consumed) {
      console.info(
        `[deploy-handoff] 已完成计划内重启交接 handoffId=${res.record?.handoffId ?? ""} target=${res.record?.targetCommit ?? ""} running=${runtimeBuildCommit ?? "unknown"}`,
      );
    } else if (res.reason === "expired") {
      console.warn(
        `[deploy-handoff] 已清理过期部署交接记录 handoffId=${res.record?.handoffId ?? ""}`,
      );
    }
  }).catch((error) => {
    console.warn(
      "[deploy-handoff] 启动交接消费失败:",
      error instanceof Error ? error.message : String(error),
    );
  });
  usageReportScheduler.start();
  tokenTelemetry.start();
  channels.scheduleEngine.start();
  channels.taskBotHeartbeatScheduler?.start();
  channels.notificationOutboxWorker.start();
  channels.ilinkManagedWorker.start();
  void channels.channelPluginManager.startInstalled().catch((error) => {
    console.warn(
      "[gateway] 渠道插件启动失败:",
      error instanceof Error ? error.message : String(error),
    );
  });
  printStartupBanner({
    envPath: resolveGatewayStartupEnvPath(process.env, { existsSync }),
    dataDirectoryPath,
    appReleaseDirectoryPath,
    updateManifestFilePath,
  });
  const weakTokenWarning = getWeakAuthTokenWarning(config.authToken);
  if (weakTokenWarning) {
    console.warn(weakTokenWarning);
  }
  void runtimes.modelDiscovery.modelOptions()
    .catch(() => console.warn("[model-discovery] 启动模型能力刷新失败"));
  // 只刷新过期元数据，不创建推理请求；定时器不阻止正常进程退出。
  const modelDiscoveryTimer = setInterval(() => {
    void runtimes.modelDiscovery.modelOptions()
      .catch(() => console.warn("[model-discovery] 定时模型能力刷新失败"));
  }, 60_000);
  modelDiscoveryTimer.unref();
  // 旧历史迁移在端口监听后启动，避免大文件处理拖慢 Gateway 可用时间。
  stores.persistence.startSessionHistoryMigration();
  void stores.persistence.runEventHistoryRetentionMaintenance().then((result) => {
    if (!result) return;
    console.info(
      `[event-history] 已扫描 ${result.fileCount} 个归档段，`
      + `共 ${result.totalBytes} 字节，候选 ${result.candidates.length} 个/`
      + `${result.candidateBytes} 字节，`
      + (result.executed
        ? `已删除 ${result.deletedFileCount} 个/${result.deletedBytes} 字节`
        : "当前为 dry-run，未删除文件"),
    );
  }).catch((error: unknown) => {
    console.warn(
      "[event-history] 归档保留审计失败:",
      error instanceof Error ? error.message : String(error),
    );
  });
});
