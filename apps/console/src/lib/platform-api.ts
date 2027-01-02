import { requestFormData, requestJson, type AccountProfile } from "./gateway-api.ts"
import type { FilesystemRootItem, FilesystemRootsSnapshotLike } from "./local-files.ts"
import { invalidateProviderCatalog } from "./provider-catalog-store.ts"
import { DEFAULT_USAGE_PERIOD } from "./usage-periods.ts"

export type { FilesystemRootItem }

/**
 * 仅提取工作区授权根目录（configured / added），过滤 builtin_* 内置只读目录；
 * 兼容旧版 Gateway 未返回 items 时回退字符串数组并默认不可删，避免误调 403。
 */
export function resolveAuthorizedWorkspaceRoots(
  snapshot: FilesystemRootsSnapshotLike | null | undefined
): FilesystemRootItem[] {
  if (!snapshot) return []
  const seen = new Set<string>()
  const result: FilesystemRootItem[] = []
  if (Array.isArray(snapshot.items)) {
    for (const item of snapshot.items) {
      if (!item || typeof item.path !== "string") continue
      if (item.kind !== "configured" && item.kind !== "added") continue
      const normalizedPath = item.path.trim()
      if (!normalizedPath || seen.has(normalizedPath)) continue
      seen.add(normalizedPath)
      result.push({
        path: normalizedPath,
        label: item.label?.trim() || normalizedPath,
        kind: item.kind,
        removable: Boolean(item.removable),
        writable: Boolean(item.writable),
      })
    }
    return result
  }

  const fallback = snapshot.roots || snapshot.allowedRoots || snapshot.configuredRoots || []
  if (!Array.isArray(fallback)) return []
  for (const raw of fallback) {
    if (typeof raw !== "string") continue
    const normalizedPath = raw.trim()
    if (!normalizedPath || seen.has(normalizedPath)) continue
    seen.add(normalizedPath)
    result.push({
      path: normalizedPath,
      label: normalizedPath,
      kind: "configured",
      removable: false,
      writable: true,
    })
  }
  return result
}

/** 在 Provider / 上游配置写操作成功后触发目录与列表全局失效同步。 */
function invalidateCatalogAfterMutation<T>(promise: Promise<T>): Promise<T> {
  return promise.then((result) => {
    invalidateProviderCatalog()
    return result
  })
}

export interface VoucherPortal {
  topupUrl?: string
  tokenUrl?: string
}

export interface VoucherStatus {
  configured: boolean
  mode?: "unactivated" | "trial_encrypted" | "personal_key"
  trial?: { label?: string; expiresAt?: string; expired?: boolean }
  providerId?: string
  baseUrl?: string
  modelCount?: number
  defaultModel?: string
  portal?: VoucherPortal
}

export interface VoucherUpgradeResult extends VoucherStatus {
  ok: true
  configured: true
  providerId: string
}

export interface PiModelDefinition {
  id: string
  name?: string
  api?: string
  reasoning?: boolean
  input?: string[]
  contextWindow?: number
  maxTokens?: number
  cost?: {
    input?: number
    output?: number
    cacheRead?: number
    cacheWrite?: number
  }
  thinkingLevelMap?: Record<string, string | null>
  compat?: Record<string, unknown>
}

export type ProviderServiceCategory = "llm" | "voice"
export type VoiceServiceProtocol = "volcengine" | "bailian" | "openai-compatible"

export interface VoiceServiceExtraConfig {
  appId?: string
  ttsResourceId?: string
  asrResourceId?: string
  cluster?: string
  defaultAsrModel?: string
  defaultTtsModel?: string
  defaultVoiceId?: string
}

export interface VoiceServiceTemplateField {
  key:
    | "apiKey"
    | "baseUrl"
    | "appId"
    | "ttsResourceId"
    | "asrResourceId"
    | "defaultAsrModel"
    | "defaultTtsModel"
    | "defaultVoiceId"
  label: string
  required: boolean
  secret?: boolean
  placeholder?: string
  hint?: string
}

export interface VoiceServiceTemplate {
  id: string
  label: string
  voiceProtocol: VoiceServiceProtocol
  defaultBaseUrl: string
  fields: readonly VoiceServiceTemplateField[]
  defaults: VoiceServiceExtraConfig
  docHint: string
}

export interface VoiceProbeItemResult {
  ok: boolean
  latencyMs?: number
  message?: string
  userMessage?: string
}

export interface ProviderConfigItem {
  voucherMeta?: { mode: "trial_encrypted" | "personal_key" }
  id: string
  type: string
  serviceCategory?: ProviderServiceCategory
  voiceProtocol?: VoiceServiceProtocol
  voiceConfig?: VoiceServiceExtraConfig
  hasVoiceSecret?: boolean
  sessionProvider?: string
  providerName?: string
  displayName: string
  enabled: boolean
  baseUrl?: string
  requiresApiKey?: boolean
  hasApiKey?: boolean
  hasAuthToken?: boolean
  defaultModel?: string
  models?: string[]
  modelsSource?: string
  notes?: string
  updatedAt?: string
  // Claude Code / DeepSeek Harness
  command?: string
  homePath?: string
  permissionMode?: string
  plugins?: string[]
  // PI Agent
  modelProvider?: string
  modelApi?: string
  modelCompat?: Record<string, unknown>
  modelDefinitions?: PiModelDefinition[]
  thinkingLevel?: string
  trustMode?: string
  sessionDir?: string
  approvedTools?: string[]
}

export interface RuntimeStatusInfo {
  id: string
  label: string
  installed: boolean
  installing?: boolean
  version?: string
  latestVersion?: string
  source?: string
  displayCommand?: string
  runtimeDir?: string
  recommendedVersion?: string
  canInstall?: boolean
  canUpdate?: boolean
  canRemove?: boolean
  note?: string
  readiness?: "ready_managed" | "ready_local" | "needs_sdk" | "not_found"
  detectedCliPath?: string
  detectedCliSource?: "env" | "managed" | "bundled" | "system" | "none"
  sdkInstalled?: boolean
  installJob?: {
    phase: "idle" | "installing" | "succeeded" | "failed"
    startedAt?: string
    finishedAt?: string
    errorCode?: string
    errorMessage?: string
  }
  linkedProviderId?: string
  autoProvisionStatus?: "provisioned" | "dismissed" | "pending" | "not_applicable"
  canProvisionProvider?: boolean
}

export interface CodexImportCandidate {
  key: string
  target?: string
  displayName: string
  baseUrl?: string
  model?: string
  active?: boolean
  hasKey?: boolean
  reason?: string
  revision?: string
}

export interface ProviderTestResult {
  ok: boolean
  message?: string
  models?: string[]
  details?: {
    asr?: VoiceProbeItemResult
    tts?: VoiceProbeItemResult
  }
}

export type DshUpstreamApiProtocol =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai"

export interface DshUpstreamProviderItem {
  id: string
  displayName: string
  settingsNs: string
  api?: string
  baseUrl?: string
  models: string[]
  hasApiKey: boolean
  apiKeyMasked?: string
  active: boolean
  configured: boolean
  editable: boolean
  removable: boolean
  builtin: boolean
  error?: string
}

export interface DshUpstreamProvidersListResponse {
  writable: boolean
  revision?: number
  supportedApis: DshUpstreamApiProtocol[]
  providers: DshUpstreamProviderItem[]
}

export interface DshUpstreamProviderCreateInput {
  id: string
  displayName?: string
  api: DshUpstreamApiProtocol | string
  baseUrl: string
  apiKey?: string
  models: string[]
  expectedRevision?: number
}

export interface DshUpstreamProviderUpdateInput {
  displayName?: string
  api?: DshUpstreamApiProtocol | string
  baseUrl?: string
  models?: string[]
  apiKey?: string
  clearApiKey?: boolean
  expectedRevision?: number
}

export interface DshUpstreamProviderMutationResponse {
  provider: DshUpstreamProviderItem
  revision?: number
  config?: ProviderConfigItem
  modelRefreshWarning?: string
}

export interface DshUpstreamProviderDeleteResponse {
  deleted: boolean
  revision?: number
  config?: ProviderConfigItem
  modelRefreshWarning?: string
}

export interface DshUpstreamProviderSyncInput {
  sourceProviderId: string
  routeId?: string
  api?: DshUpstreamApiProtocol | string
  overwrite?: boolean
}

export interface DshUpstreamProviderSyncResponse {
  provider: DshUpstreamProviderItem
  action: "created" | "updated"
  revision?: number
  config?: ProviderConfigItem
  modelRefreshWarning?: string
}

export interface AccountCooldownView {
  active: boolean
  scopeKey: string
  scopeLabel?: string
  windowType?: "weekly" | "5h"
  cooldownUntil: string
  remainingSeconds: number
  reason?: string
}

export interface OfficialCodexAccountSlot {
  id: string
  priority?: number
  label?: string
  accountLabel?: string
  email?: string
  planType?: string
  accountType?: string
  subscriptionActiveUntil?: string
  isDefault?: boolean
  isActive?: boolean
  loggedIn?: boolean
  hasCredentials?: boolean
  cooldown?: AccountCooldownView
  createdAt?: string
  updatedAt?: string
  lastUsedAt?: string
}

export interface OfficialCodexAccountState {
  loggedIn?: boolean
  accountType?: string
  email?: string
  planType?: string
  accountLabel?: string
  subscriptionActiveUntil?: string
  activeAccountId?: string
  autoFailoverEnabled?: boolean
  accounts?: OfficialCodexAccountSlot[]
  pendingLogin?: {
    loginId: string
    verificationUrl: string
    userCode: string
    accountId?: string
    mode?: "active" | "new"
  } | null
}

export interface AntigravityQuotaBucket {
  id?: string
  name?: string
  window?: string
  remainingPercent?: number
  usedPercent?: number
  resetTime?: string
  description?: string
}

export interface AntigravityQuotaGroup {
  name?: string
  description?: string
  buckets?: AntigravityQuotaBucket[]
}

export interface AntigravityQuotaSnapshot {
  groups?: AntigravityQuotaGroup[]
  fetchedAt?: string
  checkedAt?: string
  stale?: boolean
  refreshing?: boolean
  note?: string
}

export interface AntigravityAccountItem {
  id: string
  label?: string
  accountLabel?: string
  tierName?: string
  version?: string
  isDefault?: boolean
  loggedIn?: boolean
  hasCredentials?: boolean
  quota?: AntigravityQuotaSnapshot
  quotaCheckedAt?: string
  stale?: boolean
  refreshing?: boolean
  cooldown?: AccountCooldownView
  cooldowns?: AccountCooldownView[]
  createdAt?: string
  updatedAt?: string
  lastUsedAt?: string
}

export interface AntigravityAccountState {
  installed?: boolean
  loggedIn?: boolean
  tierName?: string
  version?: string
  accountLabel?: string
  activeAccountId?: string
  autoFailoverEnabled?: boolean
  checkedAt?: string
  stale?: boolean
  refreshing?: boolean
  accounts?: AntigravityAccountItem[]
  pendingLogin?: {
    loginId: string
    verificationUrl: string
    accountId?: string
    mode?: "active" | "new"
  } | null
}

export interface DevecoAccountState {
  installed?: boolean
  version?: string
  loggedIn?: boolean
  userId?: string
  userName?: string
  realName?: boolean
  accessExpiresAt?: string
  sessionExpiresAt?: string
  checkedAt?: string
  pendingLogin?: {
    loginId: string
    verificationUrl: string
    port?: number
    expiresAt?: string
  } | null
}

export interface ClaudeAccountState {
  installed?: boolean
  loggedIn?: boolean
  email?: string
  organization?: string
  subscriptionType?: string
  apiKeyConfigured?: boolean
  pendingLogin?: ClaudePendingLogin | null
}

export interface ClaudePendingLogin {
  loginId: string
  verificationUrl: string
  expiresAt?: string
}

export interface QuotaSummaryWindow {
  period?: string
  windowDurationMins?: number
  usedPercent?: number
  resetsAt?: string | number
}

export interface QuotaSummaryBucket {
  name?: string
  window?: string
  remainingPercent?: number
  usedPercent?: number
  resetTime?: string | number
}

export interface QuotaTarget {
  providerId: string
  accountId: string
}

export interface QuotaSummaryCursor {
  batchId: string
  revision: number
}

export interface QuotaSummaryResponse extends Partial<QuotaSummaryCursor> {
  supportsAccountRefresh?: boolean
  retryAfterMs?: number
  items?: QuotaSummaryItem[]
  fetchedAt?: string
  pending?: boolean
}

export interface QuotaSummaryItem {
  supportsAccountRefresh?: boolean
  retryAfterMs?: number
  providerId: string
  providerName?: string
  providerType?: string
  kind: "balance" | "rate-limits" | "antigravity" | "unsupported" | string
  accountId?: string
  accountLabel?: string
  isActive?: boolean
  loggedIn?: boolean
  checkedAt?: string
  stale?: boolean
  refreshing?: boolean
  resetCreditsAvailable?: number
  error?: string
  cooldown?: AccountCooldownView
  cooldowns?: AccountCooldownView[]
  snapshot?: {
    planType?: string
    subscriptionActiveUntil?: string
    error?: string
    email?: string
    accountId?: string
    accountLabel?: string
    isActive?: boolean
    fetchedAt?: string
    checkedAt?: string
    stale?: boolean
    refreshing?: boolean
    cooldown?: AccountCooldownView
    cooldowns?: AccountCooldownView[]
    unlimited?: boolean
    remaining?: number
    limit?: number
    used?: number
    unit?: string
    unitSymbol?: string
    resetCreditsAvailable?: number
    windows?: QuotaSummaryWindow[]
  }
  antigravity?: {
    installed?: boolean
    loggedIn?: boolean
    tierName?: string
    version?: string
    accountId?: string
    accountLabel?: string
    isActive?: boolean
    checkedAt?: string
    stale?: boolean
    refreshing?: boolean
    cooldown?: AccountCooldownView
    cooldowns?: AccountCooldownView[]
    note?: string
    groups?: Array<{ name?: string; buckets?: QuotaSummaryBucket[] }>
  }
}

export interface ExtensionSource {
  sourceId: string
  providerId?: string
  providerType?: string
  runtimeType: string
  displayName: string
  enabled: boolean
  availability?: string
  statusMessage?: string
  categories: Array<{
    id: string
    label: string
    mode?: string
    requiresWorkspace?: boolean
    reason?: string
  }>
}

export interface ExtensionItem {
  id: string
  name: string
  description?: string
  enabled?: boolean
  version?: string
  scope?: string
  status?: string
  command?: string
}

export interface ScheduleItem {
  id: string
  version: number
  name: string
  description?: string
  status: "active" | "paused" | "expired" | "disabled" | string
  executionMode?: "assistant" | "development" | "heartbeat" | "taskbot" | "botgroup" | string
  deliveryMode?: "source_session" | "isolated" | string
  workspacePath?: string
  targetBotId?: string
  targetBotName?: string
  targetGroupId?: string
  targetGroupName?: string
  targetMentions?: string[]
  provider?: string
  providerConfigId?: string
  providerDisplayName?: string
  model?: string
  prompt: string
  trigger?: {
    type?: "cron" | "once" | "interval" | string
    expression?: string
    runAt?: string
    intervalSeconds?: number
    startsAt?: string
    timezone?: string
  }
  notificationChannelIds?: string[]
  nextRunAt?: string
  lastRunAt?: string
  lastRunStatus?: string
  consecutiveFailures?: number
  activeRun?: ScheduleRunItem
}

export interface ScheduleRunItem {
  id: string
  scheduleId: string
  plannedAt?: string
  startedAt?: string
  finishedAt?: string
  createdAt?: string
  updatedAt?: string
  status: string
  provider?: string
  model?: string
  resultSummary?: string
  summary?: string
  errorCode?: string
  error?: string
}

export interface ScheduleOptionsResponse {
  ok?: boolean
  providers?: Array<{ providerConfigId: string; label: string; defaultModel?: string; models?: Array<{ id: string }> }>
  channels?: Array<{ id: string; name: string; type: string; enabled: boolean; status: string; recipientConfigured: boolean }>
  taskbots?: Array<{ id: string; name: string; enabled: boolean; provider?: string; model?: string }>
  botgroups?: Array<{ id: string; name: string; enabled: boolean; memberCount: number }>
}

export interface ScheduleMutationInput {
  name: string
  description?: string
  prompt: string
  triggerType?: "cron" | "once" | "interval"
  expression?: string
  runAt?: string
  intervalSeconds?: number
  timezone?: string
  executionMode?: "assistant" | "development" | "taskbot" | "botgroup"
  deliveryMode?: "source_session" | "isolated"
  workspacePath?: string
  targetBotId?: string
  targetGroupId?: string
  targetMentions?: string[]
  provider?: string
  providerConfigId?: string
  model?: string
  notificationChannelIds?: string[]
}

export interface NotificationChannelItem {
  id: string
  type: string
  name: string
  enabled: boolean
  status?: string
  recipientConfigured?: boolean
  feishu?: {
    appIdMasked?: string
    botName?: string
    domain?: string
    adminCount?: number
  }
}

export interface ChannelPluginItem {
  id: string
  name: string
  packageName?: string
  installed?: boolean
  installedVersion?: string
  recommendedVersion?: string
  enabled?: boolean
  workerStatus?: string
}

export interface MemoryStats {
  activeEntries: number
  totalUses: number
  usedEntries: number
  lastUsedAt?: string | null
  month?: string
  monthlyTokenBudget?: number
  jobs?: {
    pending: number
    running: number
    completed: number
    failed: number
  }
}

export interface MemoryProject {
  id: string
  name: string
  workspacePaths?: string[]
  updatedAt?: string
}

export interface MemoryEntry {
  id: string
  version: number
  kind: "preference" | "resource" | "decision" | "experience" | "temporary" | string
  scope: "personal" | "project" | string
  projectId?: string | null
  subject?: string
  text: string
  useCount?: number
  createdAt?: string
  updatedAt?: string
}

export interface ConsoleOverview {
  generatedAt?: string
  counts?: {
    sessions: number
    running: number
    pending: number
    completed: number
    failed: number
    resumable?: number
  }
  health?: {
    status: string
    label: string
    riskCount?: number
  }
  usageLite?: {
    totalTokens?: number
    sevenDayTokens?: number
  }
}

export interface ServerHealthRiskItem {
  id?: string
  label?: string
  tone?: string
  detail?: string
  code?: string
  level?: string
  message?: string
}

export interface ServerHealthSnapshot {
  sampledAt?: string
  status?: string
  degraded?: boolean
  cpu?: {
    model?: string
    coreCount?: number
    usagePercent?: number
    loadAverage?: { oneMinute: number; fiveMinutes: number; fifteenMinutes: number }
  }
  memory?: {
    totalBytes: number
    usedBytes: number
    freeBytes: number
    usedPercent: number
    process?: { rssBytes: number; heapUsedBytes: number }
  }
  disks?: Array<{
    path: string
    label?: string
    totalBytes: number
    usedBytes: number
    freeBytes: number
    usedPercent: number
  }>
  runtime?: {
    pid: number
    nodeVersion: string
    platform: string
    arch: string
    processUptimeSeconds: number
    systemUptimeSeconds: number
  }
  risks?: ServerHealthRiskItem[]
}

export interface ConnectionSnapshot {
  gateway?: { name: string; version: string; host: string; port: number }
  urls?: {
    primary?: string
    local?: string
    lan?: string[]
    all?: string[]
  }
  downloads?: {
    androidApkUrl?: string
    iosIpaUrl?: string
  }
  qr?: {
    gatewayConnectUri?: string
    gatewayConnectSvg?: string
    expiresAt?: string
    androidApkSvg?: string
    iosIpaSvg?: string
  }
  relayE2ee?: {
    enabled?: boolean
    safetyNumber?: string
  }
}

export interface RelaySnapshot {
  configured: boolean
  enabled: boolean
  connectionState?: string
  gatewayId?: string
  publicBaseUrl?: string
  e2eeEnabled?: boolean
  e2eeSafetyNumber?: string
}

export interface SystemRuntimeSettings {
  // 旧版 Gateway 不返回部署验收配置。
  deployVerificationMaxHops?: number
  minDeployVerificationMaxHops?: number
  maxDeployVerificationMaxHops?: number
  defaultDeployVerificationMaxHops?: number
  acpMaxProcesses: number
  defaultAcpMaxProcesses: number
  minAcpMaxProcesses: number
  maxAcpMaxProcesses: number
  source?: "persisted" | "env" | "default"
}

export interface ManagedWorkspaceDiskInfo {
  freeBytes: number
  totalBytes: number
}

export interface ManagedWorkspaceRootSnapshot {
  ok?: boolean
  managedWorkspaceRoot: string | null
  defaultDataDir: string
  effectiveRoot: string
  isDefault: boolean
  writable: boolean
  disk?: ManagedWorkspaceDiskInfo
  historicalRoots: string[]
  updatedAt: string | null
  addedToAllowedRoots?: boolean
}

export type UsagePeriod = "today" | "yesterday" | "this_week" | "this_month" | "7d" | "14d" | "30d" | "all"

export interface UsageTrendPoint {
  key: string
  label: string
  rawTokens: number
  effectiveTokens: number
  inputTokens?: number
  cachedInputTokens?: number
  cacheHitRate?: number
}

export interface UsageDailyActivityPoint {
  date: string
  rawTokens: number
  effectiveTokens: number
  sessionCount: number
}

export interface UsageProviderBreakdownRow {
  id: string
  label: string
  sessionCount: number
  rawTokens: number
  effectiveTokens: number
  sharePercent: number
}

export type UsageSourceId = "session" | "botgroup" | "taskbot" | "memory" | "archived" | "local"

export interface UsageSourceBreakdownRow {
  id: UsageSourceId
  label: string
  sessionCount: number
  rawTokens: number
  effectiveTokens: number
  sharePercent: number
}

export interface UsageModelUnitPricing {
  canonicalId: string
  input: number
  output: number
  cacheRead?: number
}

export interface UsageRankingRow {
  id: string
  label: string
  sublabel: string
  count: number
  rawTokens: number
  effectiveTokens: number
  inputTokens?: number
  cachedInputTokens?: number
  cacheHitRate?: number
  estimatedCostUsd?: number
  unitPricing?: UsageModelUnitPricing
}

export interface UsageContextPressureRow {
  sessionId: string
  title: string
  workspacePath: string
  modelLabel: string
  totalTokens: number
  modelContextWindow: number
  usedPercent: number
  tone: "ok" | "attention" | "risk"
}

export interface UsageAnalytics {
  generatedAt?: string
  period: UsagePeriod | string
  lifetimeRawTotalTokens?: number
  tokenBreakdown?: {
    rawTotalTokens?: number
    effectiveTotalTokens?: number
    inputTokens?: number
    cachedInputTokens?: number
    outputTokens?: number
    reasoningOutputTokens?: number
    lastRawTokens?: number
    lastEffectiveTokens?: number
    cacheHitRate?: number
    recent24hCacheHitRate?: number
    recent24hInputTokens?: number
    recent24hCachedInputTokens?: number
    primaryInputTokens?: number
    primaryCachedInputTokens?: number
    primaryCacheHitRate?: number
    systemInputTokens?: number
    systemCachedInputTokens?: number
    systemCacheHitRate?: number
  }
  trend?: UsageTrendPoint[]
  dailyActivity?: UsageDailyActivityPoint[]
  providerBreakdown?: UsageProviderBreakdownRow[]
  sourceBreakdown?: UsageSourceBreakdownRow[]
  rankings?: {
    sessions?: UsageRankingRow[]
    workspaces?: UsageRankingRow[]
    providers?: UsageRankingRow[]
    models?: UsageRankingRow[]
  }
  contextPressure?: UsageContextPressureRow[]
  estimatedCost?: {
    estimated?: boolean
    currency?: string
    amount?: number
    unitPricePerMillionTokens?: number
    tokenBasis?: string
    pricingSource?: "models.dev" | "fallback" | "flat"
    pricingUpdatedAt?: string
    pricingModelCount?: number
    cacheSavedAmount?: number
    matchedTokenPercent?: number
    matchedModelCount?: number
    unmatchedModelCount?: number
  }
}

export interface BoardDeviceItem {
  boardId: string
  name?: string
  boardUrl?: string
  pairedAt?: string
  lastSeenAt?: string
  online?: boolean
}

export interface BoardPairingResponse {
  boardId: string
  name?: string
  boardUrl?: string
  pairingCode?: string
  token?: string
  expiresAt?: string
}

export interface GatewayUpdateStatus {
  supported?: boolean
  unsupportedReason?: string
  phase?: string
  stage?: string
  currentVersion?: string
  targetVersion?: string
  installedVersion?: string
  latestVersion?: string
  hasUpdate?: boolean
  progressPercent?: number
  errorCode?: string
  errorMessage?: string
  startedAt?: string
  updatedAt?: string
}

export interface DiagnosticsGatewayUpdate {
  sourceUrl?: string
  hint?: string
  errorCode?: string
  latestVersion: string
  hasUpdate: boolean
  image?: string
  upgradeDocUrl?: string
  releaseNotesUrl?: string
  publishedAt?: string
  releaseHighlights?: string[]
  lastCheckedAt?: string
  errorMessage?: string
}

export interface DiagnosticsSnapshot {
  gatewayName?: string
  gatewayVersion?: string
  timestamp?: string
  updateSourceUrl?: string
  gatewayUpdate?: DiagnosticsGatewayUpdate | null
}

export interface MemoryConfig {
  enabled?: boolean
  monthlyTokenBudget?: number
  autoExtract?: boolean
  providerConfigId?: string | null
  model?: string | null
}

export type OpenVikingConfigSource = "ui" | "env" | "default"
export type OpenVikingRuntimeStatus = "healthy" | "degraded" | "disabled"

export interface OpenVikingComponentSnapshot {
  config: {
    enabled: boolean
    baseUrl: string
    hasApiKey: boolean
    apiKeyMasked: string | null
    requestTimeoutMs: number
    circuitFailureThreshold: number
    circuitCooldownMs: number
    source: OpenVikingConfigSource
    updatedAt: string | null
  }
  runtime: {
    status: OpenVikingRuntimeStatus
    circuitState: "closed" | "open" | "half_open"
    consecutiveFailures: number
    circuitOpenUntil: string | null
    version: string | null
    lastError: string | null
    lastCheckedAt: string | null
    studioUrl: string | null
  }
}

export interface SystemComponentsResponse {
  ok: boolean
  components: {
    openViking: OpenVikingComponentSnapshot
    localVoice?: import("./local-voice-component").VoiceSnapshot
  }
}

export interface OpenVikingInstallModelPreset {
  providerId: string
  name: string
  type: string
  baseUrl: string
  defaultModel?: string
  models: string[]
}

export interface OpenVikingInstallPresetsResponse {
  ok: true
  defaults: {
    port: number
    image: string
    llmModelPlaceholder: string
    embeddingModelPlaceholder: string
    apiKeyPlaceholder: string
  }
  providers: OpenVikingInstallModelPreset[]
}

export interface UpdateOpenVikingComponentInput {
  rootApiKey?: string | null
  enabled?: boolean
  baseUrl?: string
  apiKey?: string | null
  clearApiKey?: boolean
  requestTimeoutMs?: number
  circuitFailureThreshold?: number
  circuitCooldownMs?: number
}

export interface OpenVikingConnectionTestResult {
  ok: boolean
  healthy: boolean
  latencyMs: number
  version?: string
  code?: "auth_failed" | "timeout" | "unreachable" | "incompatible" | "invalid_url" | "unknown"
  message: string
}

export interface ApprovalRuleItem {
  id: string
  workspacePath: string
  workspaceName: string
  requestMethod: string
  commandPreview: string
  createdAt: string
  riskLevel: "ok" | "attention" | "risk" | "normal" | "warn"
  riskLabel: string
}

export const platformApi = {
  // 模型与扩展
  listProviders: () => requestJson<{ providers: ProviderConfigItem[] }>("/providers"),
  getVoucherStatus: (signal?: AbortSignal) =>
    requestJson<VoucherStatus>("/providers/voucher/status", { signal }),
  upgradeVoucherToPersonalKey: (body: { apiKey: string; refreshModels: boolean }, signal?: AbortSignal) =>
    invalidateCatalogAfterMutation(
      requestJson<VoucherUpgradeResult>("/providers/voucher/upgrade-key", {
        method: "POST",
        body: JSON.stringify(body),
        signal,
      })
    ),
  createProvider: (body: Record<string, unknown>) =>
    invalidateCatalogAfterMutation(
      requestJson<{ config: ProviderConfigItem }>("/providers", {
        method: "POST",
        body: JSON.stringify(body),
      })
    ),
  updateProvider: (id: string, patch: Record<string, unknown>) =>
    invalidateCatalogAfterMutation(
      requestJson<{ config?: ProviderConfigItem; provider?: ProviderConfigItem }>(
        `/providers/${encodeURIComponent(id)}`,
        {
          method: "PUT",
          body: JSON.stringify(patch),
        }
      )
    ),
  deleteProvider: (id: string, force = false) =>
    invalidateCatalogAfterMutation(
      requestJson<{ ok: boolean; forced?: boolean; referenceCount?: number }>(
        `/providers/${encodeURIComponent(id)}${force ? "?force=1" : ""}`,
        { method: "DELETE" }
      )
    ),
  testProvider: (id: string, draft: Record<string, unknown>) =>
    requestJson<ProviderTestResult>(`/providers/${encodeURIComponent(id)}/test`, {
      method: "POST",
      body: JSON.stringify(draft),
    }),
  testProviderDraft: (draft: Record<string, unknown>) =>
    requestJson<ProviderTestResult>("/providers/test", {
      method: "POST",
      body: JSON.stringify(draft),
    }),
  refreshProviderModels: (id: string) =>
    invalidateCatalogAfterMutation(
      requestJson<{ config?: ProviderConfigItem }>(
        `/providers/${encodeURIComponent(id)}/refresh-models`,
        { method: "POST" }
      )
    ),
  listDshUpstreamProviders: (
    id: string,
    options?: { includeUnconfigured?: boolean; signal?: AbortSignal }
  ) =>
    requestJson<DshUpstreamProvidersListResponse>(
      `/providers/${encodeURIComponent(id)}/dsh-providers${
        options?.includeUnconfigured ? "?includeUnconfigured=1" : ""
      }`,
      { signal: options?.signal }
    ),
  createDshUpstreamProvider: (id: string, input: DshUpstreamProviderCreateInput) =>
    invalidateCatalogAfterMutation(
      requestJson<DshUpstreamProviderMutationResponse>(
        `/providers/${encodeURIComponent(id)}/dsh-providers`,
        {
          method: "POST",
          body: JSON.stringify(input),
        }
      )
    ),
  updateDshUpstreamProvider: (
    id: string,
    routeId: string,
    input: DshUpstreamProviderUpdateInput
  ) =>
    invalidateCatalogAfterMutation(
      requestJson<DshUpstreamProviderMutationResponse>(
        `/providers/${encodeURIComponent(id)}/dsh-providers/${encodeURIComponent(routeId)}`,
        {
          method: "PUT",
          body: JSON.stringify(input),
        }
      )
    ),
  deleteDshUpstreamProvider: (id: string, routeId: string) =>
    invalidateCatalogAfterMutation(
      requestJson<DshUpstreamProviderDeleteResponse>(
        `/providers/${encodeURIComponent(id)}/dsh-providers/${encodeURIComponent(routeId)}`,
        { method: "DELETE" }
      )
    ),
  syncDshUpstreamProvider: (id: string, input: DshUpstreamProviderSyncInput) =>
    invalidateCatalogAfterMutation(
      requestJson<DshUpstreamProviderSyncResponse>(
        `/providers/${encodeURIComponent(id)}/dsh-providers/sync`,
        {
          method: "POST",
          body: JSON.stringify(input),
        }
      )
    ),
  previewCodexImport: (body: { toml?: string }) =>
    requestJson<{ candidates: CodexImportCandidate[] }>("/providers/codex-import/preview", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  confirmCodexImport: (body: { toml?: string; key: string; revision?: string }) =>
    invalidateCatalogAfterMutation(
      requestJson<{ config: ProviderConfigItem }>("/providers/codex-import/confirm", {
        method: "POST",
        body: JSON.stringify(body),
      })
    ),
  lookupPiModelMetadata: (query: Record<string, unknown>) =>
    requestJson<{ found?: boolean; model?: Partial<PiModelDefinition>; source?: string; message?: string }>(
      "/providers/pi-agent/model-metadata",
      { method: "POST", body: JSON.stringify(query) }
    ),
  getProviderUsage: (id: string, refresh = false) =>
    requestJson<Record<string, unknown>>(
      `/providers/${encodeURIComponent(id)}/usage${refresh ? "?refresh=1" : ""}`
    ),
  getProviderUsageSummary: (refresh = false, signal?: AbortSignal, cursor?: QuotaSummaryCursor, target?: QuotaTarget) => {
    const query = new URLSearchParams({ partial: "1" })
    if (target) {
      query.set("providerId", target.providerId)
      query.set("accountId", target.accountId)
    }
    if (cursor) {
      query.set("batchId", cursor.batchId)
      query.set("after", String(cursor.revision))
    } else if (refresh) query.set("refresh", "1")
    return requestJson<QuotaSummaryResponse>(`/providers/usage-summary?${query}`, { signal })
  },
  // 运行时安装、自动发现重扫与显式接入
  listRuntimes: (checkUpdate = false, signal?: AbortSignal) =>
    requestJson<{ runtimes: RuntimeStatusInfo[] }>(
      `/runtimes${checkUpdate ? "?checkUpdate=1" : ""}`,
      { signal }
    ),
  getRuntime: (runtimeId: string, checkUpdate = false, signal?: AbortSignal) =>
    requestJson<{ runtime?: RuntimeStatusInfo }>(
      `/runtimes/${encodeURIComponent(runtimeId)}${checkUpdate ? "?checkUpdate=1" : ""}`,
      { signal }
    ),
  installRuntime: (
    runtimeId: string,
    options?: { async?: boolean; version?: string },
    signal?: AbortSignal
  ) =>
    requestJson<{ ok?: boolean; accepted?: boolean; runtime?: RuntimeStatusInfo }>(
      `/runtimes/${encodeURIComponent(runtimeId)}/install`,
      {
        method: "POST",
        body: JSON.stringify(options ? options : {}),
        signal,
      }
    ),
  updateRuntime: (runtimeId: string, signal?: AbortSignal) =>
    requestJson<{ runtime?: RuntimeStatusInfo }>(
      `/runtimes/${encodeURIComponent(runtimeId)}/update`,
      { method: "POST", body: "{}", signal }
    ),
  rescanRuntimes: (signal?: AbortSignal) =>
    requestJson<{
      ok: boolean
      scannedAt: string
      durationMs: number
      runtimes: RuntimeStatusInfo[]
      newlyProvisioned: Array<{ runtimeId: string; providerId: string; displayName: string }>
    }>("/runtimes/rescan", { method: "POST", body: "{}", signal }),
  provisionRuntimeProvider: (runtimeId: string, signal?: AbortSignal) =>
    requestJson<{
      ok: boolean
      created: boolean
      provider?: { id: string; displayName: string }
      runtime?: RuntimeStatusInfo
    }>(`/runtimes/${encodeURIComponent(runtimeId)}/provision`, {
      method: "POST",
      body: "{}",
      signal,
    }),
  // 官方 Codex 账号（含多账号槽位切换与备注）
  getCodexAccount: (id: string) =>
    requestJson<OfficialCodexAccountState>(`/providers/${encodeURIComponent(id)}/codex-account`),
  startCodexLogin: (
    id: string,
    options?: { mode?: "active" | "new"; accountId?: string; accountLabel?: string }
  ) =>
    requestJson<{
      loginId: string
      verificationUrl: string
      userCode: string
      accountId?: string
      mode?: "active" | "new"
    }>(`/providers/${encodeURIComponent(id)}/codex-account/login`, {
      method: "POST",
      body: JSON.stringify(options ?? {}),
    }),
  cancelCodexLogin: (id: string, loginId: string) =>
    requestJson<Record<string, unknown>>(
      `/providers/${encodeURIComponent(id)}/codex-account/cancel`,
      { method: "POST", body: JSON.stringify({ loginId }) }
    ),
  logoutCodexAccount: (id: string, accountId?: string) =>
    requestJson<OfficialCodexAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/codex-account/logout`,
      { method: "POST", body: JSON.stringify(accountId ? { accountId } : {}) }
    ),
  setCodexAccountLabel: (id: string, accountLabel: string, accountId?: string) =>
    requestJson<{ ok?: boolean; accountLabel?: string; accountId?: string }>(
      `/providers/${encodeURIComponent(id)}/codex-account/label`,
      {
        method: "POST",
        body: JSON.stringify({
          accountLabel,
          ...(accountId ? { accountId } : {}),
        }),
      }
    ),
  setCodexAccountPriority: (id: string, accountId: string, priority: number | null) =>
    requestJson<{ ok: true; accountId: string; priority: number | null }>(
      `/providers/${encodeURIComponent(id)}/codex-account/priority`,
      { method: "POST", body: JSON.stringify({ accountId, priority }) }
    ),
  switchCodexAccount: (id: string, accountId: string) =>
    requestJson<OfficialCodexAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/codex-account/switch`,
      { method: "POST", body: JSON.stringify({ accountId }) }
    ),
  removeCodexAccount: (id: string, accountId: string) =>
    requestJson<OfficialCodexAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/codex-account/remove`,
      { method: "POST", body: JSON.stringify({ accountId }) }
    ),
  setCodexAutoFailover: (id: string, enabled: boolean) =>
    requestJson<OfficialCodexAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/codex-account/auto-failover`,
      { method: "POST", body: JSON.stringify({ enabled }) }
    ),
  clearCodexCooldown: (id: string, accountId: string, scopeKey?: string) =>
    requestJson<OfficialCodexAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/codex-account/clear-cooldown`,
      {
        method: "POST",
        body: JSON.stringify({
          accountId,
          ...(scopeKey ? { scopeKey } : {}),
        }),
      }
    ),
  // Antigravity Google 账号（含多账号切换与同屏额度快照）
  getAntigravityAccount: (id: string, refresh = false) =>
    requestJson<AntigravityAccountState>(
      `/providers/${encodeURIComponent(id)}/antigravity-account${refresh ? "?refresh=1" : ""}`
    ),
  startAntigravityLogin: (
    id: string,
    options?: { mode?: "active" | "new"; accountLabel?: string }
  ) =>
    requestJson<{
      loginId: string
      verificationUrl: string
      accountId?: string
      mode?: "active" | "new"
    }>(`/providers/${encodeURIComponent(id)}/antigravity-account/login`, {
      method: "POST",
      body: JSON.stringify(options ?? {}),
    }),
  submitAntigravityLogin: (
    id: string,
    loginId: string,
    code: string,
    accountLabel?: string
  ) =>
    requestJson<Record<string, unknown>>(
      `/providers/${encodeURIComponent(id)}/antigravity-account/submit`,
      {
        method: "POST",
        body: JSON.stringify({
          loginId,
          code,
          ...(accountLabel !== undefined ? { accountLabel } : {}),
        }),
      }
    ),
  cancelAntigravityLogin: (id: string, loginId?: string) =>
    requestJson<Record<string, unknown>>(
      `/providers/${encodeURIComponent(id)}/antigravity-account/cancel`,
      { method: "POST", body: JSON.stringify(loginId ? { loginId } : {}) }
    ),
  logoutAntigravityAccount: (id: string, accountId?: string) =>
    requestJson<Record<string, unknown>>(
      `/providers/${encodeURIComponent(id)}/antigravity-account/logout`,
      { method: "POST", body: JSON.stringify(accountId ? { accountId } : {}) }
    ),
  setAntigravityAccountLabel: (id: string, accountLabel: string, accountId?: string) =>
    requestJson<{ ok?: boolean; accountLabel?: string }>(
      `/providers/${encodeURIComponent(id)}/antigravity-account/label`,
      {
        method: "POST",
        body: JSON.stringify({
          accountLabel,
          ...(accountId ? { accountId } : {}),
        }),
      }
    ),
  saveAntigravityLabel: (id: string, accountLabel: string, accountId?: string) =>
    requestJson<{ ok?: boolean; accountLabel?: string }>(
      `/providers/${encodeURIComponent(id)}/antigravity-account/label`,
      {
        method: "POST",
        body: JSON.stringify({
          accountLabel,
          ...(accountId ? { accountId } : {}),
        }),
      }
    ),
  switchAntigravityAccount: (id: string, accountId: string) =>
    requestJson<AntigravityAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/antigravity-account/switch`,
      { method: "POST", body: JSON.stringify({ accountId }) }
    ),
  removeAntigravityAccount: (id: string, accountId: string) =>
    requestJson<AntigravityAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/antigravity-account/remove`,
      { method: "POST", body: JSON.stringify({ accountId }) }
    ),
  refreshAntigravityQuotas: (id: string, accountId?: string) =>
    requestJson<AntigravityAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/antigravity-account/refresh-quotas`,
      { method: "POST", body: JSON.stringify(accountId ? { accountId } : {}) }
    ),
  // DevEco Code 华为账号（CLI 本地凭据，登录后 deveco acp 直接可用）
  getDevecoAccount: (id: string, refresh = false) =>
    requestJson<DevecoAccountState>(
      `/providers/${encodeURIComponent(id)}/deveco-account${refresh ? "?refresh=1" : ""}`
    ),
  startDevecoLogin: (id: string) =>
    requestJson<{
      loginId: string
      verificationUrl: string
      port?: number
      expiresAt?: string
    }>(`/providers/${encodeURIComponent(id)}/deveco-account/login`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  submitDevecoLogin: (id: string, loginId: string, code: string) =>
    requestJson<DevecoAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/deveco-account/submit`,
      { method: "POST", body: JSON.stringify({ loginId, code }) }
    ),
  cancelDevecoLogin: (id: string, loginId?: string) =>
    requestJson<Record<string, unknown>>(
      `/providers/${encodeURIComponent(id)}/deveco-account/cancel`,
      { method: "POST", body: JSON.stringify(loginId ? { loginId } : {}) }
    ),
  logoutDevecoAccount: (id: string) =>
    requestJson<Record<string, unknown>>(
      `/providers/${encodeURIComponent(id)}/deveco-account/logout`,
      { method: "POST", body: "{}" }
    ),
  refreshDevecoAccount: (id: string) =>
    requestJson<DevecoAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/deveco-account/refresh`,
      { method: "POST", body: "{}" }
    ),
  // Claude Code 账号（登录态由 Gateway 所在机器上的 Claude Code 自行保存）
  getClaudeAccount: (id: string, refresh = false) =>
    requestJson<ClaudeAccountState>(
      `/providers/${encodeURIComponent(id)}/claude-account${refresh ? "?refresh=1" : ""}`
    ),
  startClaudeLogin: (id: string) =>
    requestJson<ClaudePendingLogin>(`/providers/${encodeURIComponent(id)}/claude-account/login`, {
      method: "POST",
      body: "{}",
    }),
  submitClaudeLogin: (id: string, loginId: string, code: string) =>
    requestJson<ClaudeAccountState>(`/providers/${encodeURIComponent(id)}/claude-account/submit`, {
      method: "POST",
      body: JSON.stringify({ loginId, code }),
    }),
  cancelClaudeLogin: (id: string, loginId?: string) =>
    requestJson<Record<string, unknown>>(
      `/providers/${encodeURIComponent(id)}/claude-account/cancel`,
      { method: "POST", body: JSON.stringify(loginId ? { loginId } : {}) }
    ),
  logoutClaudeAccount: (id: string) =>
    requestJson<ClaudeAccountState>(`/providers/${encodeURIComponent(id)}/claude-account/logout`, {
      method: "POST",
      body: "{}",
    }),
  setAntigravityAutoFailover: (id: string, enabled: boolean) =>
    requestJson<AntigravityAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/antigravity-account/auto-failover`,
      { method: "POST", body: JSON.stringify({ enabled }) }
    ),
  clearAntigravityCooldown: (id: string, accountId: string, scopeKey?: string) =>
    requestJson<AntigravityAccountState & { ok?: boolean }>(
      `/providers/${encodeURIComponent(id)}/antigravity-account/clear-cooldown`,
      {
        method: "POST",
        body: JSON.stringify({
          accountId,
          ...(scopeKey ? { scopeKey } : {}),
        }),
      }
    ),
  listExtensionSources: () => requestJson<{ sources: ExtensionSource[] }>("/extensions/sources"),
  listExtensionItems: (sourceId: string, category: string, cwd?: string) => {
    const qs = new URLSearchParams()
    if (cwd) qs.set("cwd", cwd)
    const suffix = qs.toString() ? `?${qs.toString()}` : ""
    return requestJson<{ items?: ExtensionItem[]; warning?: string }>(
      `/extensions/sources/${encodeURIComponent(sourceId)}/${encodeURIComponent(category)}${suffix}`
    )
  },

  // 自动化：定时任务与通知渠道
  listSchedules: (query?: {
    targetBotId?: string
    targetGroupId?: string
    executionMode?: string
    status?: string
    limit?: number
  }) => {
    const qs = new URLSearchParams({ limit: String(query?.limit ?? 100) })
    if (query?.targetBotId) qs.set("targetBotId", query.targetBotId)
    if (query?.targetGroupId) qs.set("targetGroupId", query.targetGroupId)
    if (query?.executionMode) qs.set("executionMode", query.executionMode)
    if (query?.status) qs.set("status", query.status)
    return requestJson<{
      ok: boolean
      items: ScheduleItem[]
      total: number
      activeRuns?: ScheduleRunItem[]
    }>(`/schedules?${qs.toString()}`)
  },
  getScheduleOptions: () => requestJson<ScheduleOptionsResponse>("/schedule-options"),
  scheduleAction: (
    scheduleId: string,
    action: "pause" | "resume" | "run-once",
    expectedVersion: number
  ) =>
    requestJson<{ ok: boolean; schedule?: ScheduleItem; run?: ScheduleRunItem }>(
      `/schedules/${encodeURIComponent(scheduleId)}/${action}`,
      {
        method: "POST",
        body: JSON.stringify({ expectedVersion }),
      }
    ),
  createSchedule: (input: ScheduleMutationInput) => {
    const mode = input.executionMode || "assistant"
    const timezone = input.timezone || "Asia/Shanghai"
    const triggerType = input.triggerType || "cron"
    const trigger =
      triggerType === "once"
        ? { type: "once", runAt: input.runAt, timezone }
        : triggerType === "interval"
          ? { type: "interval", intervalSeconds: input.intervalSeconds || 1800, timezone }
          : { type: "cron", expression: input.expression || "0 9 * * *", timezone }
    const channels = input.notificationChannelIds?.filter(Boolean) || []
    return requestJson<{ ok: boolean; schedule: ScheduleItem }>("/schedules", {
      method: "POST",
      body: JSON.stringify({
        input: {
          name: input.name,
          ...(input.description ? { description: input.description } : {}),
          prompt: input.prompt,
          executionMode: mode,
          ...(mode === "taskbot" && input.deliveryMode ? { deliveryMode: input.deliveryMode } : {}),
          ...(mode === "development" && input.workspacePath ? { workspacePath: input.workspacePath } : {}),
          ...(mode === "taskbot" && input.targetBotId ? { targetBotId: input.targetBotId } : {}),
          ...(mode === "botgroup" && input.targetGroupId ? { targetGroupId: input.targetGroupId } : {}),
          ...(mode === "botgroup" && input.targetMentions?.length
            ? { targetMentions: input.targetMentions }
            : {}),
          ...(mode !== "taskbot" && mode !== "botgroup" && input.provider ? { provider: input.provider } : {}),
          ...(mode !== "taskbot" && mode !== "botgroup" && input.providerConfigId
            ? { providerConfigId: input.providerConfigId }
            : {}),
          ...(mode !== "taskbot" && mode !== "botgroup" && input.model ? { model: input.model } : {}),
          notificationMode: channels.length > 0 ? "channels" : "none",
          notificationChannelIds: channels,
          trigger,
        },
      }),
    })
  },
  updateSchedule: (
    scheduleId: string,
    expectedVersion: number,
    input: ScheduleMutationInput
  ) => {
    const mode = input.executionMode || "assistant"
    const timezone = input.timezone || "Asia/Shanghai"
    const triggerType = input.triggerType || "cron"
    const trigger =
      triggerType === "once"
        ? { type: "once", runAt: input.runAt, timezone }
        : triggerType === "interval"
          ? { type: "interval", intervalSeconds: input.intervalSeconds || 1800, timezone }
          : { type: "cron", expression: input.expression || "0 9 * * *", timezone }
    const channels = input.notificationChannelIds?.filter(Boolean) || []
    return requestJson<{ ok: boolean; schedule: ScheduleItem }>(
      `/schedules/${encodeURIComponent(scheduleId)}`,
      {
        method: "PUT",
        body: JSON.stringify({
          expectedVersion,
          input: {
            name: input.name,
            ...(input.description ? { description: input.description } : {}),
            prompt: input.prompt,
            executionMode: mode,
            ...(mode === "taskbot" && input.deliveryMode ? { deliveryMode: input.deliveryMode } : {}),
            ...(mode === "development" && input.workspacePath ? { workspacePath: input.workspacePath } : {}),
            ...(mode === "taskbot" && input.targetBotId ? { targetBotId: input.targetBotId } : {}),
            ...(mode === "botgroup" && input.targetGroupId ? { targetGroupId: input.targetGroupId } : {}),
            ...(mode === "botgroup" && input.targetMentions?.length
              ? { targetMentions: input.targetMentions }
              : {}),
            ...(mode !== "taskbot" && mode !== "botgroup" && input.provider ? { provider: input.provider } : {}),
            ...(mode !== "taskbot" && mode !== "botgroup" && input.providerConfigId
              ? { providerConfigId: input.providerConfigId }
              : {}),
            ...(mode !== "taskbot" && mode !== "botgroup" && input.model ? { model: input.model } : {}),
            notificationMode: channels.length > 0 ? "channels" : "none",
            notificationChannelIds: channels,
            trigger,
          },
        }),
      }
    )
  },
  getScheduleRunDetails: (runId: string) =>
    requestJson<{
      ok?: boolean
      run?: ScheduleRunItem
      output?: string
      summary?: string
      error?: string
      events?: unknown[]
    }>(`/schedule-runs/${encodeURIComponent(runId)}/details`),
  deleteSchedule: (scheduleId: string, expectedVersion: number) =>
    requestJson<{ ok: boolean }>(`/schedules/${encodeURIComponent(scheduleId)}`, {
      method: "DELETE",
      body: JSON.stringify({ expectedVersion }),
    }),
  listScheduleRuns: (scheduleId?: string) => {
    const qs = new URLSearchParams({ limit: "30" })
    if (scheduleId) qs.set("scheduleId", scheduleId)
    return requestJson<{ ok: boolean; items: ScheduleRunItem[]; total: number }>(
      `/schedule-runs?${qs.toString()}`
    )
  },
  listNotificationChannels: () =>
    requestJson<{ ok: boolean; channels: NotificationChannelItem[] }>("/notification-channels"),
  channelAction: (channelId: string, action: "test" | "enable" | "disable") =>
    requestJson<{ ok: boolean; channel?: NotificationChannelItem; error?: string }>(
      `/notification-channels/${encodeURIComponent(channelId)}/${action}`,
      { method: "POST", body: "{}" }
    ),
  deleteNotificationChannel: (channelId: string) =>
    requestJson<{ ok: boolean }>(`/notification-channels/${encodeURIComponent(channelId)}`, {
      method: "DELETE",
    }),
  listChannelPlugins: () =>
    requestJson<{ ok: boolean; plugins: ChannelPluginItem[] }>("/channel-plugins"),
  channelPluginAction: (
    pluginId: string,
    action: "install" | "update" | "enable" | "disable" | "start" | "stop" | "restart"
  ) =>
    requestJson<{ ok: boolean; plugin?: ChannelPluginItem }>(
      `/channel-plugins/${encodeURIComponent(pluginId)}/${action}`,
      { method: "POST", body: "{}" }
    ),

  // 记忆系统
  getMemoryStats: (signal?: AbortSignal) => requestJson<MemoryStats>("/memory/stats", { signal }),
  getMemoryConfig: (signal?: AbortSignal) =>
    requestJson<MemoryConfig>("/memory/config", { signal }),
  updateMemoryConfig: (patch: Record<string, unknown>) =>
    requestJson<MemoryConfig>("/memory/config", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  importMemoryText: (input: { text: string; scope?: "personal" | "project"; projectId?: string }) =>
    requestJson<{ ok?: boolean; jobId?: string; message?: string }>("/memory/import", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  distillMemory: () =>
    requestJson<{ ok?: boolean; report?: Record<string, unknown> }>("/memory/distill", {
      method: "POST",
      body: "{}",
    }),
  listMemoryProjects: (signal?: AbortSignal) =>
    requestJson<{ projects: MemoryProject[] }>("/memory/projects", { signal }),
  listMemoryEntries: (params: {
    query?: string
    kind?: string
    scope?: string
    projectId?: string
    limit?: number
    offset?: number
    signal?: AbortSignal
  } = {}) => {
    const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 80)))
    const offset = Math.min(50_000, Math.max(0, Math.floor(params.offset ?? 0)))
    const qs = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    })
    if (params.query?.trim()) qs.set("query", params.query.trim())
    if (params.kind && params.kind !== "all") qs.set("kind", params.kind)
    if (params.scope && params.scope !== "all") qs.set("scope", params.scope)
    if (params.projectId && params.projectId !== "all") qs.set("projectId", params.projectId)
    return requestJson<{ items: MemoryEntry[]; total: number }>(
      `/memory/entries?${qs.toString()}`,
      { signal: params.signal }
    )
  },
  createMemoryEntry: (input: {
    kind: string
    scope: "personal" | "project"
    subject?: string
    text: string
    projectId?: string
  }) =>
    requestJson<{ entry: MemoryEntry }>("/memory/entries", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateMemoryEntry: (
    id: string,
    input: {
      version: number
      kind: string
      scope: "personal" | "project"
      subject?: string
      text: string
      projectId?: string
    }
  ) =>
    requestJson<{ entry: MemoryEntry }>(`/memory/entries/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  deleteMemoryEntry: (id: string, version: number) =>
    requestJson<{ ok: boolean }>(`/memory/entries/${encodeURIComponent(id)}`, {
      method: "DELETE",
      body: JSON.stringify({ version }),
    }),

  // ESP32 小看板、工作区授权根目录、全局审批规则、Gateway 在线更新
  listBoards: () => requestJson<{ devices: BoardDeviceItem[] }>("/boards"),
  createBoardPairing: (input: { boardId: string; name?: string; boardUrl?: string }) =>
    requestJson<BoardPairingResponse>("/boards/pairings", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  revokeBoard: (boardId: string) =>
    requestJson<{ ok: boolean }>(`/boards/${encodeURIComponent(boardId)}`, {
      method: "DELETE",
    }),
  getFilesystemRoots: () =>
    requestJson<{
      roots?: string[]
      defaultRoot?: string
      allowedRoots?: string[]
      configuredRoots?: string[]
      items?: FilesystemRootItem[]
      maxRoots?: number
    }>("/filesystem/roots"),
  addFilesystemRoot: (rootPath: string) =>
    requestJson<{
      path: string
      roots?: string[]
      defaultRoot?: string
      items?: FilesystemRootItem[]
    }>("/filesystem/roots", {
      method: "POST",
      body: JSON.stringify({ path: rootPath }),
    }),
  removeFilesystemRoot: (rootPath: string) =>
    requestJson<{
      path: string
      roots?: string[]
      defaultRoot?: string
      items?: FilesystemRootItem[]
    }>("/filesystem/roots", {
      method: "DELETE",
      body: JSON.stringify({ path: rootPath }),
    }),
  getGlobalApprovals: () =>
    requestJson<{ pending?: unknown[]; rules?: ApprovalRuleItem[] }>("/console-api/approvals"),
  deleteApprovalRule: (ruleId: string) =>
    requestJson<{ ok?: boolean }>(`/approval-rules/${encodeURIComponent(ruleId)}`, {
      method: "DELETE",
    }),
  getDiagnostics: (signal?: AbortSignal) =>
    requestJson<DiagnosticsSnapshot>("/diagnostics", { signal }),
  getGatewayUpdateStatus: () =>
    requestJson<{ status?: GatewayUpdateStatus }>("/console-api/gateway-update"),
  downloadGatewayUpdate: () =>
    requestJson<{ status?: GatewayUpdateStatus }>("/console-api/gateway-update/download", {
      method: "POST",
      body: "{}",
    }),
  restartGatewayUpdate: () =>
    requestJson<{ status?: GatewayUpdateStatus }>("/console-api/gateway-update/restart", {
      method: "POST",
      body: "{}",
    }),

  // 系统与监控
  getOverview: () => requestJson<ConsoleOverview>("/console-api/overview"),
  getServerHealth: () => requestJson<ServerHealthSnapshot>("/console-api/server-health"),
  getConnection: () => requestJson<ConnectionSnapshot>("/console-api/connection"),
  getRelay: () => requestJson<RelaySnapshot>("/console-api/relay"),
  updateRelay: (enabled: boolean) =>
    requestJson<RelaySnapshot>("/console-api/relay", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  getOpenVikingInstallPresets: (signal?: AbortSignal) =>
    requestJson<OpenVikingInstallPresetsResponse>(
      "/console-api/system/components/openviking/install-presets", { signal }
    ),
  getSystemComponents: (probe = true) =>
    requestJson<SystemComponentsResponse>(
      `/console-api/system/components${probe ? "" : "?probe=0"}`
    ),
  getSystemRuntimeSettings: () =>
    requestJson<SystemRuntimeSettings>("/console-api/system/runtime-settings"),
  getLocalAppOpenSettings: () =>
    requestJson<{ allowLocalAppOpen: boolean }>("/console-api/system/local-app-open"),
  updateLocalAppOpenSettings: (allowLocalAppOpen: boolean) =>
    requestJson<{ ok: boolean; allowLocalAppOpen: boolean }>("/console-api/system/local-app-open", {
      method: "PUT",
      body: JSON.stringify({ allowLocalAppOpen }),
    }),
  updateSystemRuntimeSettings: (
    input: { acpMaxProcesses: number } | { deployVerificationMaxHops: number }
  ) =>
    requestJson<{ ok: boolean } & SystemRuntimeSettings>(
      "/console-api/system/runtime-settings",
      {
        method: "PUT",
        body: JSON.stringify(input),
      }
    ),
  getManagedWorkspaceRoot: () =>
    requestJson<ManagedWorkspaceRootSnapshot>(
      "/console-api/system/managed-workspace-root"
    ),
  updateManagedWorkspaceRoot: (managedWorkspaceRoot: string | null) =>
    requestJson<ManagedWorkspaceRootSnapshot>(
      "/console-api/system/managed-workspace-root",
      {
        method: "PUT",
        body: JSON.stringify({ managedWorkspaceRoot }),
      }
    ),
  updateOpenVikingComponent: (input: UpdateOpenVikingComponentInput) =>
    requestJson<{ ok: boolean; component: OpenVikingComponentSnapshot }>(
      "/console-api/system/components/openviking",
      {
        method: "PUT",
        body: JSON.stringify(input),
      }
    ),
  testOpenVikingComponent: (input?: {
    baseUrl?: string
    apiKey?: string | null
    clearApiKey?: boolean
    requestTimeoutMs?: number
  }) =>
    requestJson<OpenVikingConnectionTestResult>(
      "/console-api/system/components/openviking/test",
      {
        method: "POST",
        body: JSON.stringify(input ?? {}),
      }
    ),
  getUsageAnalytics: (period: UsagePeriod = DEFAULT_USAGE_PERIOD, signal?: AbortSignal) =>
    requestJson<UsageAnalytics>(`/console-api/usage-analytics?period=${encodeURIComponent(period)}`, {
      signal,
    }),
  refreshUsagePricing: () =>
    requestJson<{ ok: boolean; source: string; fetchedAt?: string; modelCount: number }>(
      "/console-api/usage-pricing/refresh",
      { method: "POST", body: "{}" }
    ),
  getSummary: () => requestJson<Record<string, unknown>>("/console-api/summary"),

  // 当前登录账号个人资料（昵称与头像）
  getAccountProfile: (signal?: AbortSignal) =>
    requestJson<{ ok?: boolean; profile: AccountProfile }>("/account/profile", { signal }),
  updateAccountProfile: (patch: {
    displayName?: string
    avatarMode?: "preset"
    avatarPresetId?: string
  }) =>
    requestJson<{ ok?: boolean; profile: AccountProfile }>("/account/profile", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  uploadAccountAvatar: (file: Blob, filename = "avatar.png") => {
    const form = new FormData()
    form.set("file", file, filename)
    return requestFormData<{ ok?: boolean; profile: AccountProfile }>("/account/avatar", form)
  },
}
