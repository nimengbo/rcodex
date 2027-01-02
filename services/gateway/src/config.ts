import { readComputerUseConfig, type ComputerUseConfig } from "./computer-use/computer-use-config.js";
import { normalizeWorkspacePath } from "./workspace-path.js";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveRealHostHome } from "./antigravity-env-builder.js";
import { resolveCodexCommand, type CodexRuntimeSource } from "./codex-command.js";
import { parseAcpMaxProcessesEnv } from "./acp-runtime-settings-store.js";
import type { OpenVikingConfig } from "./memory-bridge/memory-bridge-types.js";
import type { LegacyMemoryMode } from "./memory-bridge/memory-governance-types.js";
import {
  pathApiForPlatform,
  resolveUserHomeDirectory,
  resolveUserScopedPath,
  type UserPathOptions,
} from "./user-paths.js";

export interface GatewayConfig {
  computerUse?: ComputerUseConfig;
  host: string;
  port: number;
  gatewayName: string;
  gatewayVersion: string;
  dataDir: string;
  assistantSessionDataDir: string;
  piAgentRuntimeDir: string;
  codexRuntimeDir?: string;
  claudeRuntimeDir?: string;
  updateManifestFilePath: string;
  appReleaseDirectory: string;
  allowedFilesystemRoots: string[];
  allowLocalAppOpen: boolean;
  codexCommand: string;
  codexCommandArgs: string[];
  codexCommandDisplay: string;
  codexRuntimeAvailable?: boolean;
  codexRuntimeSource?: CodexRuntimeSource;
  codexDefaultArgs: string[];
  codexAvailableModels: string[];
  codexConfigPath: string;
  codexAppServerPort: number;
  codexAppServerStartupTimeoutMs: number;
  codexAppServerRequestTimeoutMs?: number;
  enableClaudeCode: boolean;
  claudeCommand: string;
  claudeHomePath: string;
  antigravityHomePath?: string;
  claudeDefaultModel: string;
  claudeAvailableModels: string[];
  claudePermissionMode: "default" | "acceptEdits" | "bypassPermissions" | "plan" | "dontAsk" | "auto";
  claudeAutoApprove: boolean;
  /** 轮次结束后最多保留多少个空闲 Claude 进程供下一轮直接复用；0 表示关闭常驻。 */
  claudeWarmSessionMax?: number;
  /** 空闲 Claude 进程的保留时长（毫秒），超时后关闭输入让进程退出。 */
  claudeWarmSessionIdleMs?: number;
  /** ACP CLI（Antigravity / DevEco Code）最大并发进程数环境变量兜底（4~64）。 */
  acpMaxProcesses?: number;
  authUsername: string;
  authPassword: string;
  authPasswordGenerated: boolean;
  authToken: string;
  authTokenGenerated: boolean;
  updateManifestUrl: string;
  scheduleInternalUrl: string;
  memoryInternalUrl: string;
  botGroupActionInternalUrl: string;
  botGroupActionToolsEnabled: boolean;
  botGroupActionRepairEnabled: boolean;
  computerUseInternalUrl?: string;
  openViking: OpenVikingConfig;
  legacyMemoryMode: LegacyMemoryMode;
  relayServiceUrl?: string;
  marketRelayUrl?: string;
  relay?: GatewayRelayConfig;
  voucherRelayBaseUrl?: string;
  /** GATEWAY_USAGE_REPORT=off/false/0 时强制关闭匿名使用统计。 */
  usageReportDisabled?: boolean;
  /** 仅在明确位于受信任本机反代后时，允许校验私网 X-Real-IP 开放局域网扫码登录。 */
  consoleQrTrustLocalProxy: boolean;
  eventHistoryRetention: {
    retentionDays: number;
    maxBackupBytes: number;
    maxBackupBytesPerSession: number;
    scanIntervalMs: number;
    dryRun: boolean;
  };
}

export interface GatewayRelayConfig {
  url: string;
  gatewayId: string;
  gatewayToken: string;
  publicBaseUrl: string;
}

function parseListEnv(value: string | undefined, fallback: string[]): string[] {
  if (!value) {
    return fallback;
  }

  return value
    .split(/\s+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parsePositiveIntegerEnv(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
}

function parseNonNegativeIntegerEnv(
  value: string | undefined,
  fallback: number,
): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

const defaultClaudeAvailableModels = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-fable-5-1",
  "claude-fable-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-opus-4-6",
  "claude-sonnet-4-6",
];

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let cachedPackageVersion: string | undefined;

function defaultGatewayDataDirectory(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  existsSync: (candidate: string) => boolean,
): string {
  // 仓库脚本长期使用 services/gateway/data，优先沿用可避免升级后看不到旧会话。
  const repositoryDataDirectory = repositoryPath("services", "gateway", "data");
  if (existsSync(repositoryDataDirectory)) {
    return repositoryDataDirectory;
  }

  if (platform === "win32") {
    return path.join(env.ProgramData ?? "C:\\ProgramData", "rCodex", "Gateway", "data");
  }

  return path.join(
    resolveUserHomeDirectory(env, { platform }),
    ".rcodex",
    "gateway",
    "data",
  );
}

function repositoryPath(...segments: string[]): string {
  return path.resolve(packageRoot, "..", "..", ...segments);
}

function defaultUpdateManifestFilePath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  existsSync: (candidate: string) => boolean,
): string {
  const repositoryManifestPath = repositoryPath("deploy", "version", "version.json");
  if (existsSync(repositoryManifestPath)) {
    return repositoryManifestPath;
  }

  return path.join(
    defaultGatewayDataDirectory(env, platform, existsSync),
    "version.json",
  );
}

function defaultAppReleaseDirectory(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  existsSync: (candidate: string) => boolean,
): string {
  const repositoryReleaseDirectory = repositoryPath(
    "apps",
    "mobile",
    "build",
    "app",
    "outputs",
    "flutter-apk",
  );
  if (existsSync(repositoryReleaseDirectory)) {
    return repositoryReleaseDirectory;
  }

  return path.join(
    defaultGatewayDataDirectory(env, platform, existsSync),
    "releases",
  );
}

function readGatewayPackageVersion(): string {
  if (cachedPackageVersion) {
    return cachedPackageVersion;
  }

  try {
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    ) as { version?: unknown };
    if (typeof packageJson.version === "string" && packageJson.version.trim()) {
      cachedPackageVersion = packageJson.version.trim();
      return cachedPackageVersion;
    }
  } catch {
    // 版本展示不能影响 Gateway 主链路；极端情况下退回当前源码版本。
  }

  cachedPackageVersion = "2.2.13";
  return cachedPackageVersion;
}

function mergeUniqueLists(...lists: string[][]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const list of lists) {
    for (const item of list) {
      if (seen.has(item)) {
        continue;
      }
      seen.add(item);
      merged.push(item);
    }
  }
  return merged;
}

// 这里先不引入复杂配置中心，直接从环境变量读取。
// 这样首版更容易在家用 Ubuntu 机器上落地，也方便后续迁移到 systemd 服务。
export interface GatewayConfigLoadOptions extends UserPathOptions {
  existsSync?: (candidate: string) => boolean;
  randomUsername?: () => string;
  randomCredential?: () => string;
}

export function createRandomAdminUsername(): string {
  return `rcodex-${randomBytes(5).toString("hex")}`;
}

export function loadGatewayConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: GatewayConfigLoadOptions = {},
): GatewayConfig {
  const platform = options.platform ?? process.platform;
  const existsSync = options.existsSync ?? fs.existsSync;
  const homeDirectory = resolveUserHomeDirectory(env, options);
  const platformPath = pathApiForPlatform(platform);
  const codexHomePath = resolveUserScopedPath(
    env.CODEX_HOME ?? ".codex",
    homeDirectory,
    platform,
  );
  const codexRuntimeDir = env.GATEWAY_CODEX_RUNTIME_DIR?.trim()
    ? resolveUserScopedPath(
        env.GATEWAY_CODEX_RUNTIME_DIR,
        homeDirectory,
        platform,
      )
    : platformPath.join(
        homeDirectory,
        ".rcodex",
        "gateway",
        "plugins",
        "codex",
      );
  const claudeRuntimeDir = env.GATEWAY_CLAUDE_RUNTIME_DIR?.trim()
    ? resolveUserScopedPath(
        env.GATEWAY_CLAUDE_RUNTIME_DIR,
        homeDirectory,
        platform,
      )
    : platformPath.join(
        homeDirectory,
        ".rcodex",
        "gateway",
        "plugins",
        "claude-code",
      );
  // Codex 为可选按需运行时：优先显式 CODEX_COMMAND，其次托管目录、兼容内置、系统 PATH；未安装时不阻断启动。
  const codexCommand = resolveCodexCommand(env.CODEX_COMMAND, {
    codexRuntimeDir,
    env,
    platform,
  });
  const createRandomCredential =
    options.randomCredential ??
    (() => randomBytes(24).toString("base64url"));
  const createRandomUsername =
    options.randomUsername ?? createRandomAdminUsername;
  const configuredAuthUsername = env.GATEWAY_AUTH_USERNAME?.trim();
  const configuredAuthPassword =
    env.GATEWAY_AUTH_PASSWORD?.trim();
  const configuredAuthToken = env.GATEWAY_AUTH_TOKEN?.trim();
  const configuredClaudeModels = parseListEnv(env.CLAUDE_AVAILABLE_MODELS, []);
  const assistantSessionDataDir = env.GATEWAY_ASSISTANT_DATA_DIR?.trim()
    ? resolveUserScopedPath(
        env.GATEWAY_ASSISTANT_DATA_DIR,
        homeDirectory,
        platform,
      )
    : platformPath.join(
        homeDirectory,
        ".rcodex",
        "gateway",
        "assistant-sessions",
      );
  const piAgentRuntimeDir = env.GATEWAY_PI_AGENT_RUNTIME_DIR?.trim()
    ? resolveUserScopedPath(
        env.GATEWAY_PI_AGENT_RUNTIME_DIR,
        homeDirectory,
        platform,
      )
    : platformPath.join(
        homeDirectory,
        ".rcodex",
        "gateway",
        "plugins",
        "pi-agent",
      );
  const gatewayPort = Number(env.GATEWAY_PORT ?? "8787");
  const parsedScheduleInternalUrl = new URL(
    env.GATEWAY_SCHEDULE_INTERNAL_URL?.trim()
      || `http://127.0.0.1:${gatewayPort}/internal/schedule-tools`,
  );
  if (
    parsedScheduleInternalUrl.protocol !== "http:"
    || !["127.0.0.1", "localhost", "::1"].includes(
      parsedScheduleInternalUrl.hostname.toLowerCase(),
    )
  ) {
    throw new Error("schedule_internal_url_must_be_loopback");
  }
  const parsedMemoryInternalUrl = new URL(
    env.RCODEX_MEMORY_INTERNAL_URL?.trim()
      || `http://127.0.0.1:${gatewayPort}/internal/memory-tools`,
  );
  if (
    parsedMemoryInternalUrl.protocol !== "http:"
    || !["127.0.0.1", "localhost", "::1"].includes(
      parsedMemoryInternalUrl.hostname.toLowerCase(),
    )
  ) {
    throw new Error("memory_internal_url_must_be_loopback");
  }
  const parsedBotGroupActionInternalUrl = new URL(
    env.GATEWAY_BOTGROUP_ACTION_INTERNAL_URL?.trim()
      || `http://127.0.0.1:${gatewayPort}/internal/botgroup-action-tools`,
  );
  if (parsedBotGroupActionInternalUrl.protocol !== "http:"
    || !["127.0.0.1", "localhost", "[::1]"].includes(parsedBotGroupActionInternalUrl.hostname.toLowerCase())) {
    throw new Error("botgroup_action_internal_url_must_be_loopback");
  }
  const parsedComputerUseInternalUrl = new URL(
    env.RCODEX_BROWSER_INTERNAL_URL?.trim()
      || `http://127.0.0.1:${gatewayPort}/internal/computer-use/mcp`,
  );
  if (
    parsedComputerUseInternalUrl.protocol !== "http:"
    || !["127.0.0.1", "localhost", "::1"].includes(
      parsedComputerUseInternalUrl.hostname.toLowerCase(),
    )
  ) {
    throw new Error("computer_use_internal_url_must_be_loopback");
  }
  const openVikingBaseUrl = env.RCODEX_OPENVIKING_URL?.trim() || undefined;
  const openVikingEnabled = env.RCODEX_OPENVIKING_ENABLED !== undefined
    ? env.RCODEX_OPENVIKING_ENABLED === "true" && Boolean(openVikingBaseUrl)
    : Boolean(openVikingBaseUrl);
  const openViking: OpenVikingConfig = {
    enabled: openVikingEnabled,
    ...(openVikingBaseUrl ? { baseUrl: openVikingBaseUrl } : {}),
    ...(env.RCODEX_OPENVIKING_ROOT_API_KEY?.trim()
      ? { rootApiKey: env.RCODEX_OPENVIKING_ROOT_API_KEY.trim() }
      : {}),
    ...(env.RCODEX_OPENVIKING_API_KEY?.trim()
      ? { apiKey: env.RCODEX_OPENVIKING_API_KEY.trim() }
      : {}),
    requestTimeoutMs: Math.min(
      3_000,
      parsePositiveIntegerEnv(env.RCODEX_OPENVIKING_TIMEOUT_MS, 1_500),
    ),
    circuitFailureThreshold: parsePositiveIntegerEnv(
      env.RCODEX_OPENVIKING_FAILURE_THRESHOLD,
      3,
    ),
    circuitCooldownMs: parsePositiveIntegerEnv(
      env.RCODEX_OPENVIKING_COOLDOWN_MS,
      30_000,
    ),
  };
  const relayServiceUrl = parseGatewayRelayServiceUrl(env.GATEWAY_RELAY_URL);
  const relay = parseGatewayRelayConfig(env, relayServiceUrl);
  return {
    computerUse: readComputerUseConfig(env),
    host: env.GATEWAY_HOST ?? "0.0.0.0",
    port: gatewayPort,
    gatewayName: env.GATEWAY_NAME ?? "remote-vibecoding-gateway",
    gatewayVersion: readGatewayPackageVersion(),
    dataDir:
      env.GATEWAY_DATA_DIR ??
      defaultGatewayDataDirectory(env, platform, existsSync),
    assistantSessionDataDir,
    piAgentRuntimeDir,
    codexRuntimeDir,
    claudeRuntimeDir,
    updateManifestFilePath:
      env.GATEWAY_UPDATE_MANIFEST_FILE ??
      defaultUpdateManifestFilePath(env, platform, existsSync),
    appReleaseDirectory:
      env.GATEWAY_APP_RELEASE_DIR ??
      defaultAppReleaseDirectory(env, platform, existsSync),
    allowedFilesystemRoots: parseListEnv(env.GATEWAY_ALLOWED_PATHS, [homeDirectory]).filter((item) => {
      // 主目录可能被配置成根目录或指向根目录的软链，禁止扩大到整盘。
      const resolved = platform === process.platform ? normalizeWorkspacePath(item) : platformPath.resolve(item);
      return resolved !== platformPath.parse(resolved).root;
    }),
    allowLocalAppOpen: !/^(false|0|off)$/i.test(env.GATEWAY_ALLOW_LOCAL_APP_OPEN?.trim() ?? ""),
    codexCommand: codexCommand.executable,
    codexCommandArgs: codexCommand.argumentPrefix,
    codexCommandDisplay: codexCommand.displayCommand,
    codexRuntimeAvailable: codexCommand.available,
    codexRuntimeSource: codexCommand.source,
    codexDefaultArgs: parseListEnv(
      env.CODEX_DEFAULT_ARGS,
      ["exec", "--json", "--skip-git-repo-check", "--ignore-rules", "--ephemeral"],
    ),
    codexAvailableModels: parseListEnv(env.CODEX_AVAILABLE_MODELS, ["gpt-5.5", "gpt-5.4-mini"]),
    codexConfigPath:
      env.CODEX_CONFIG_FILE
        ? resolveUserScopedPath(
            env.CODEX_CONFIG_FILE,
            homeDirectory,
            platform,
          )
        : platformPath.join(codexHomePath, "config.toml"),
    codexAppServerPort: Number(env.CODEX_APP_SERVER_PORT ?? "8899"),
    codexAppServerStartupTimeoutMs: parsePositiveIntegerEnv(
      env.CODEX_APP_SERVER_STARTUP_TIMEOUT_MS,
      60_000,
    ),
    codexAppServerRequestTimeoutMs: parsePositiveIntegerEnv(
      env.CODEX_APP_SERVER_REQUEST_TIMEOUT_MS,
      60_000,
    ),
    enableClaudeCode: env.GATEWAY_ENABLE_CLAUDE_CODE?.trim().toLowerCase() !== "false",
    claudeCommand: env.CLAUDE_COMMAND ?? "claude",
    claudeHomePath: resolveUserScopedPath(
      env.CLAUDE_HOME ?? ".claude",
      homeDirectory,
      platform,
    ),
    antigravityHomePath: env.ANTIGRAVITY_CLI_HOME?.trim()
      ? resolveUserScopedPath(
          env.ANTIGRAVITY_CLI_HOME,
          homeDirectory,
          platform,
        )
      : platformPath.join(
          resolveRealHostHome({
            baseEnv: env,
            explicitEnvProvided: Boolean(env.HOME?.trim() || env.USERPROFILE?.trim()),
            systemHomeOverride: options.homedir ? homeDirectory : undefined,
          }),
          ".gemini",
          "antigravity-cli",
        ),
    claudeDefaultModel: env.CLAUDE_DEFAULT_MODEL ?? "",
    claudeAvailableModels: mergeUniqueLists(configuredClaudeModels, defaultClaudeAvailableModels),
    claudePermissionMode: parseClaudePermissionMode(env.CLAUDE_PERMISSION_MODE),
    claudeAutoApprove: env.CLAUDE_AUTO_APPROVE === "true",
    // 每个空闲进程约 300MB RSS，默认最多保留 3 个、空闲 10 分钟回收。
    claudeWarmSessionMax: parseNonNegativeIntegerEnv(env.CLAUDE_WARM_SESSION_MAX, 3),
    claudeWarmSessionIdleMs: parsePositiveIntegerEnv(env.CLAUDE_WARM_SESSION_IDLE_MS, 10 * 60 * 1000),
    acpMaxProcesses: parseAcpMaxProcessesEnv(env.RCODEX_ACP_MAX_PROCESSES),
    authUsername: configuredAuthUsername || createRandomUsername(),
    authPassword:
      configuredAuthPassword || createRandomCredential(),
    authPasswordGenerated: !configuredAuthPassword,
    authToken: configuredAuthToken || createRandomCredential(),
    authTokenGenerated: !configuredAuthToken,
    updateManifestUrl:
      env.GATEWAY_UPDATE_MANIFEST_URL ?? "https://dl.rcodex.org/rcodex/version.json",
    scheduleInternalUrl: parsedScheduleInternalUrl.toString(),
    memoryInternalUrl: parsedMemoryInternalUrl.toString(),
    botGroupActionInternalUrl: parsedBotGroupActionInternalUrl.toString(),
    botGroupActionToolsEnabled: env.GATEWAY_BOTGROUP_ACTION_TOOLS !== "false",
    botGroupActionRepairEnabled: env.GATEWAY_BOTGROUP_ACTION_REPAIR !== "false",
    computerUseInternalUrl: parsedComputerUseInternalUrl.toString(),
    openViking,
    legacyMemoryMode: parseLegacyMemoryMode(env.RCODEX_LEGACY_MEMORY_MODE),
    relayServiceUrl,
    marketRelayUrl: deriveMarketRelayUrl(env, relayServiceUrl),
    relay,
    voucherRelayBaseUrl: env.GATEWAY_VOUCHER_RELAY_BASE_URL?.trim() || undefined,
    usageReportDisabled: /^(off|false|0|no|disabled)$/i.test(env.GATEWAY_USAGE_REPORT?.trim() ?? ""),
    consoleQrTrustLocalProxy: parseStrictBooleanEnv(env.RCODEX_CONSOLE_QR_TRUST_LOCAL_PROXY),
    eventHistoryRetention: {
      retentionDays: parseNonNegativeIntegerEnv(
        env.GATEWAY_EVENT_HISTORY_RETENTION_DAYS,
        90,
      ),
      maxBackupBytes: parseNonNegativeIntegerEnv(
        env.GATEWAY_EVENT_HISTORY_BACKUP_MAX_BYTES,
        8 * 1_024 * 1_024 * 1_024,
      ),
      maxBackupBytesPerSession: parseNonNegativeIntegerEnv(
        env.GATEWAY_EVENT_HISTORY_BACKUP_MAX_BYTES_PER_SESSION,
        1 * 1_024 * 1_024 * 1_024,
      ),
      scanIntervalMs: parseNonNegativeIntegerEnv(
        env.GATEWAY_EVENT_HISTORY_RETENTION_SCAN_INTERVAL_MS,
        6 * 60 * 60 * 1_000,
      ),
      // 默认执行归档清理，显式开启演练时只报告候选。
      dryRun: env.GATEWAY_EVENT_HISTORY_RETENTION_DRY_RUN?.trim().toLowerCase() === "true",
    },
  };
}

function parseStrictBooleanEnv(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

function parseLegacyMemoryMode(raw: string | undefined): LegacyMemoryMode {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "disabled") return "disabled";
  if (normalized === "legacy") return "legacy";
  // Step 2 退场默认只读模式：停旧后台抓取/蒸馏与旧注入，保留 memory.sqlite 只读兼容
  return "readonly";
}

function parseGatewayRelayConfig(
  env: NodeJS.ProcessEnv,
  relayServiceUrl: string | undefined,
): GatewayRelayConfig | undefined {
  const gatewayId = env.GATEWAY_RELAY_GATEWAY_ID?.trim() ?? "";
  const gatewayToken = env.GATEWAY_RELAY_GATEWAY_TOKEN?.trim() ?? "";
  const publicBaseUrl = env.GATEWAY_RELAY_PUBLIC_BASE_URL?.trim() ?? "";
  const values = [gatewayId, gatewayToken, publicBaseUrl];
  if (values.every((value) => !value)) {
    return undefined;
  }
  if (!relayServiceUrl || values.some((value) => !value)) {
    throw new Error("gateway_relay_config_incomplete");
  }
  if (!/^gw-[a-f0-9]{16}$/.test(gatewayId)) {
    throw new Error("gateway_relay_gateway_id_invalid");
  }
  if (gatewayToken.length < 16) {
    throw new Error("gateway_relay_gateway_token_invalid");
  }
  const normalizedPublicBaseUrl = normalizeGatewayRelayPublicBaseUrl(
    publicBaseUrl,
    gatewayId,
  );
  return {
    url: relayServiceUrl,
    gatewayId,
    gatewayToken,
    publicBaseUrl: normalizedPublicBaseUrl,
  };
}

/** 官方 Relay 服务地址；未配置 GATEWAY_RELAY_URL 时自动使用。 */
const DEFAULT_RELAY_SERVICE_URL = "wss://relay.rcodex.org/relay/gateway";

function parseGatewayRelayServiceUrl(value: string | undefined): string | undefined {
  const url = value?.trim();
  return normalizeGatewayRelayUrl(url || DEFAULT_RELAY_SERVICE_URL);
}

export function normalizeGatewayRelayUrl(value: string): string {
  let parsedRelayUrl: URL;
  try {
    parsedRelayUrl = new URL(value);
  } catch {
    throw new Error("gateway_relay_url_invalid");
  }
  const relayIsLoopback = isLoopbackHostname(parsedRelayUrl.hostname);
  if (
    !["ws:", "wss:"].includes(parsedRelayUrl.protocol)
    || (!relayIsLoopback && parsedRelayUrl.protocol !== "wss:")
    || parsedRelayUrl.username
    || parsedRelayUrl.password
    || parsedRelayUrl.search
    || parsedRelayUrl.hash
    || parsedRelayUrl.pathname !== "/relay/gateway"
  ) {
    throw new Error("gateway_relay_url_invalid");
  }
  return parsedRelayUrl.toString();
}

export function normalizeGatewayRelayPublicBaseUrl(
  value: string,
  expectedGatewayId?: string,
): string {
  let parsedPublicBaseUrl: URL;
  try {
    parsedPublicBaseUrl = new URL(value);
  } catch {
    throw new Error("gateway_relay_public_base_url_invalid");
  }
  const publicIsLoopback = isLoopbackHostname(parsedPublicBaseUrl.hostname);
  const gatewayPathMatch = parsedPublicBaseUrl.pathname.match(
    /^\/(gw-[a-f0-9]{16})\/?$/,
  );
  if (
    !["http:", "https:"].includes(parsedPublicBaseUrl.protocol)
    || (!publicIsLoopback && parsedPublicBaseUrl.protocol !== "https:")
    || parsedPublicBaseUrl.username
    || parsedPublicBaseUrl.password
    || parsedPublicBaseUrl.search
    || parsedPublicBaseUrl.hash
    || !gatewayPathMatch
    || (expectedGatewayId && gatewayPathMatch[1] !== expectedGatewayId)
  ) {
    throw new Error("gateway_relay_public_base_url_invalid");
  }
  parsedPublicBaseUrl.pathname = `/${gatewayPathMatch[1]}`;
  return parsedPublicBaseUrl.toString();
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "localhost"
    || normalized === "::1"
    || normalized === "127.0.0.1";
}

function parseClaudePermissionMode(
  value: string | undefined,
): GatewayConfig["claudePermissionMode"] {
  if (
    value === "default" ||
    value === "acceptEdits" ||
    value === "bypassPermissions" ||
    value === "plan" ||
    value === "dontAsk" ||
    value === "auto"
  ) {
    return value;
  }

  return "default";
}

// 市场独立于遥测开关。配置不可用时只关闭市场，避免影响本地模板。
export function deriveMarketRelayUrl(env: NodeJS.ProcessEnv, relayServiceUrl?: string): string | undefined {
  if (/^(false|off|0)$/i.test(env.GATEWAY_MARKET_ENABLED?.trim() ?? "")) return undefined;
  const raw = env.GATEWAY_MARKET_RELAY_URL?.trim() || relayServiceUrl;
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash) return undefined;
    if (url.protocol === "wss:") url.protocol = "https:";
    if (url.protocol === "ws:") url.protocol = "http:";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHostname(url.hostname))) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}
