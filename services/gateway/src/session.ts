import type { ComputerUseSnapshot } from "./computer-use/computer-use-session.js";
import { isNativeReasoningEffort } from "./model-reasoning-capabilities.js";

export type SessionStatus =
  | "idle"
  | "starting"
  | "running"
  | "waiting-approval"
  | "completed"
  | "failed"
  | "cancelled";

export type SessionProvider = "codex" | "claude-code" | "pi-agent" | "deepseek-harness" | "antigravity" | "deveco-code";

export const SESSION_TYPES = ["development", "assistant"] as const;

export type SessionType = (typeof SESSION_TYPES)[number];

export function parseSessionType(value: unknown): SessionType {
  if (value === undefined || value === null || value === "") {
    return "development";
  }
  if (value === "development" || value === "assistant") {
    return value;
  }
  throw new Error("unsupported_session_type");
}

export function sessionTypeOf(
  session: Pick<RemoteSession, "sessionType">,
): SessionType {
  return parseSessionType(session.sessionType);
}

export const SESSION_PERMISSION_MODES = ["ask", "auto", "full"] as const;

export type SessionPermissionMode =
  (typeof SESSION_PERMISSION_MODES)[number];

/**
 * Gateway 侧 Bot 托管审批策略：
 * - `bot-delegated`：日常非敏感操作自动托管放行，仅敏感操作暂停并提醒审批；
 * - `patrol-readonly`：主动巡检/只读分析阶段自动放行非敏感读取与只读命令，写入或敏感操作直接按安全策略拦截。
 */
export type SessionApprovalDelegationPolicy =
  | "bot-delegated"
  | "patrol-readonly";

/**
 * 系统内部托管会话来源标记：
 * - 专用于 BOT 群、TaskBot、主动巡检与定时任务产生的底层运行会话；
 * - 与用户手动归档字段 `hiddenAt` 语义解耦，统一不进入任何端会话侧栏（含“已归档”）。
 */
export type SessionInternalOrigin =
  | "botgroup"
  | "taskbot"
  | "heartbeat"
  | "schedule"
  | "ai-draft";

const SESSION_PERMISSION_MODE_SET = new Set<string>(SESSION_PERMISSION_MODES);

export const SESSION_PERMISSION_MODE_MESSAGE =
  "permissionMode 仅支持 ask、auto、full";

export function isSessionPermissionMode(
  value: unknown,
): value is SessionPermissionMode {
  return typeof value === "string" && SESSION_PERMISSION_MODE_SET.has(value);
}

export function parseSessionPermissionMode(
  value: unknown,
): SessionPermissionMode | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (isSessionPermissionMode(value)) {
    return value;
  }
  throw new Error("unsupported_permission_mode");
}

export const SESSION_SERVICE_TIERS = ["fast"] as const;

export type SessionServiceTier = (typeof SESSION_SERVICE_TIERS)[number];

export const SESSION_SERVICE_TIER_MESSAGE = "速度仅支持标准或快速";

const SESSION_SERVICE_TIER_SET = new Set<string>(SESSION_SERVICE_TIERS);

export function isSessionServiceTier(
  value: unknown,
): value is SessionServiceTier {
  return typeof value === "string" && SESSION_SERVICE_TIER_SET.has(value);
}

export function parseSessionServiceTier(
  value: unknown,
): SessionServiceTier | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }

  if (isSessionServiceTier(value)) {
    return value;
  }

  throw new Error("unsupported_service_tier");
}

export const SESSION_MEMORY_MODES = ["enabled", "disabled"] as const;

export type SessionMemoryMode = (typeof SESSION_MEMORY_MODES)[number];

const SESSION_MEMORY_MODE_SET = new Set<string>(SESSION_MEMORY_MODES);

export function isSessionMemoryMode(value: unknown): value is SessionMemoryMode {
  return typeof value === "string" && SESSION_MEMORY_MODE_SET.has(value);
}

export function parseSessionMemoryMode(value: unknown): SessionMemoryMode {
  if (isSessionMemoryMode(value)) {
    return value;
  }

  throw new Error("memoryMode 仅支持 enabled、disabled");
}

export const SESSION_REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "ultra",
  "max",
] as const;

// 原生档位是协议数据；支持性由具体 Provider 能力目录验证，而不是全局型号表。
export type SessionReasoningEffort = string;

export const SESSION_REASONING_EFFORT_MESSAGE =
  "reasoningEffort 必须是模型声明的推理档位";

export function isSessionReasoningEffort(
  value: unknown,
): value is SessionReasoningEffort {
  return isNativeReasoningEffort(value);
}

export function parseSessionReasoningEffort(
  value: unknown,
): SessionReasoningEffort | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }

  if (isSessionReasoningEffort(value)) {
    return value;
  }

  throw new Error("unsupported_reasoning_effort");
}

export interface SessionAttachment {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  relativePath: string;
  absolutePath: string;
  extractedTextRelativePath?: string;
  extractedTextAbsolutePath?: string;
}

export interface RemoteSession {
  pendingFirstTurn?: boolean;
  draftRequestId?: string;
  draftExpiresAt?: string;
  draftSkillName?: string;
  /** 仅脱敏状态快照；重启时不得据此自动恢复控制权。 */
  computerUse?: ComputerUseSnapshot;
  computerUseSessionId?: string;
  id: string;
  // 直连对话没有 Codex 线程，恢复与后台对账需显式区分。
  runtime?: "assistant-api";
  /** 只保留最近一轮的小型诊断；检索正文存放在私有会话目录。 */
  assistantTurnResult?: AssistantTurnResult;
  /** 仅系统恢复写入；用户主动停止不能据此自动重放任务。 */
  interruptionReason?: "gateway_restart";
  /** 失败态轻量诊断错误码（不含敏感正文）。 */
  errorCode?: string;
  /** 失败态脱敏错误摘要（≤160 字符）。 */
  errorSummary?: string;
  // 旧会话未持久化该字段时按研发会话处理，不能依据 workspacePath 是否为空推断。
  sessionType?: SessionType;
  provider?: SessionProvider;
  // 新会话绑定具体 Provider 配置；旧会话缺失时在下一次执行前懒绑定。
  providerConfigId?: string;
  // 官方 Codex 原生线程绑定槽位。手动切号后续聊换线程，自动切号仍按额度策略处理。
  codexAccountId?: string;
  codexAccountSwitchRev?: string;
  // Antigravity CLI 账号槽位绑定（如导入宿主机 CLI 会话锁定 "default" 槽位，切号后续聊不串号）。
  antigravityAccountId?: string;
  // 保留创建时名称快照，配置改名后历史会话仍可识别原运行来源。
  providerDisplayName?: string;
  providerSessionId?: string;
  // DeepSeek Harness 原生 Agent Preset，仅在创建远端会话时应用。
  agentPreset?: string;
  agentPresetName?: string;
  pastProviderSessionIds?: string[];
  title: string;
  // 用户自定义显示名，只影响列表和标题展示，不覆盖原始 title/latestPrompt。
  displayName?: string;
  // 最近一轮用户需求，用于首页、通知和小组件展示当前正在处理的上下文。
  // prompt 保留首次创建会话时的任务描述，避免历史任务入口丢失原始背景。
  latestPrompt?: string;
  workspacePath: string;
  /** 日常助手会话创建时快照固化的私有目录绝对路径（对外 workspacePath 仍保持空串）。 */
  assistantWorkspacePath?: string;
  status: SessionStatus;
  /** 运行中发消息的默认语义：原生热插话（steer）或默认排队追问（queue_default）。 */
  midTurnInputMode?: "steer" | "queue_default";
  // 当前正在执行的 turn。
  // 中断与运行中插话都依赖它，若为空则说明当前没有活动轮次，
  // 或者网关重启后尚未重新从实时事件里补齐。
  activeTurnId?: string;
  // 终态清除活动 ID 后仍保留最近完成轮次，防止迟到事件重新激活旧任务。
  lastCompletedTurnId?: string;
  // 只收到线程 idle 时保留待核对轮次，跨重启继续补齐漏收的输出和终态。
  pendingReconciliationTurnId?: string;
  canResume?: boolean;
  resumeStatus?: "resumable" | "history-only" | "missing-thread" | "resume-failed";
  resumeFailureReason?: string;
  command: string;
  args: string[];
  prompt: string;
  modelLabel?: string;
  modelProvider?: string;
  // 用户在 App 中选择的后续运行配置。modelLabel/modelProvider 记录实际观测到的 provider 元数据，
  // modelOverride/reasoningEffort/serviceTier 则记录下一次新建、继续或重建时希望传给 provider 的配置。
  modelOverride?: string;
  reasoningEffort?: SessionReasoningEffort;
  serviceTier?: SessionServiceTier;
  // 会话权限由 Gateway 持久化并在下一次 Codex turn/start 时覆盖全局默认值。
  permissionMode?: SessionPermissionMode;
  // Bot 群、TaskBot 或主动巡检会话使用的 Gateway 托管分级审批策略。
  approvalDelegationPolicy?: SessionApprovalDelegationPolicy;
  // 无人值守调度会话禁用定时任务管理工具，避免任务执行内容递归创建新任务。
  scheduleToolsEnabled?: boolean;
  // 内部 Bot / 协作群会话是否挂载 rcodex_memory MCP 工具。
  memoryToolsEnabled?: boolean;
  // 仅内部调度隔离执行会话写入，用于结果追踪和有界清理。
  scheduleId?: string;
  scheduleRunId?: string;
  // 会话级记忆模式由 Codex 原生 thread 控制，缺省值仅用于兼容旧版本会话数据。
  memoryMode?: SessionMemoryMode;
  forkedFromSessionId?: string;
  forkedFromTurnId?: string;
  forkedFromTitle?: string;
  branchCutoffAt?: string;
  // 仅用于请求重试对账；undefined 表示从当时最新已结束轮次创建。
  branchRequestedTurnId?: string;
  branchTargetKey?: string;
  /** 正文在分支私有文件中，不随会话列表、状态事件或记忆采集分发。 */
  handoffKind?: "model" | "excerpt";
  handoffPending?: boolean;
  createdAt: string;
  lastUpdatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  lastTurnStartedAt?: string;
  lastTurnFinishedAt?: string;
  /** 系统内部托管会话来源（BOT 群 / 小助手 / 主动巡检 / 定时任务）；存在时永不进侧栏。 */
  internalOrigin?: SessionInternalOrigin;
  hiddenAt?: string;
  pinnedAt?: string;
  pid?: number;
  exitCode?: number | null;
}

// 新会话写入与回退识别共用前缀，已持久化的旧标题不做迁移。
export const TASKBOT_SESSION_TITLE_PREFIX = "[智能体]";

const LEGACY_INTERNAL_TITLE_PREFIXES = [
  "[群协作]",
  "[群聊]",
  "[动作集生成]",
  "[小助手",
  TASKBOT_SESSION_TITLE_PREFIX,
  "[巡检]",
  "[主动巡检]",
] as const;

const LEGACY_INTERNAL_TITLE_PATTERNS = [
  /^\[#W\d+\]/i,
  /^\[[^\]]*小助手\]/,
  /^\[[^\]]+\]\s*(?:分析|执行|任务)\s*·/,
] as const;

function hasNonEmptyTimestamp(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * 判断会话是否为系统内部托管会话（BOT 群 / 小助手 / 主动巡检 / 定时任务）：
 * 1. 新会话通过显式 `internalOrigin` 识别；
 * 2. 存量会话若带 `scheduleId`/`scheduleRunId`/`approvalDelegationPolicy`（普通用户会话永不写入）也识别为内部会话；
 * 3. 更早未写上述字段的历史内部会话，仅当已隐藏（`hiddenAt` 非空）且标题带系统前缀时兜底归类，避免误伤普通归档。
 */
export function isInternalManagedSession(
  session: Pick<
    RemoteSession,
    "internalOrigin" | "scheduleId" | "scheduleRunId" | "approvalDelegationPolicy" | "hiddenAt" | "title"
  >,
): boolean {
  if (session.internalOrigin) {
    return true;
  }
  if (session.scheduleId || session.scheduleRunId || session.approvalDelegationPolicy) {
    return true;
  }
  if (!hasNonEmptyTimestamp(session.hiddenAt)) {
    return false;
  }
  const title = (session.title ?? "").trim();
  return (
    LEGACY_INTERNAL_TITLE_PREFIXES.some((prefix) => title.startsWith(prefix))
    || LEGACY_INTERNAL_TITLE_PATTERNS.some((pattern) => pattern.test(title))
  );
}

/** 判断会话是否为用户手动归档（排除系统内部托管会话）。 */
export function isUserArchivedSession(
  session: Pick<
    RemoteSession,
    "pendingFirstTurn" | "internalOrigin" | "scheduleId" | "scheduleRunId" | "approvalDelegationPolicy" | "hiddenAt" | "title"
  >,
): boolean {
  return !session.pendingFirstTurn && !isInternalManagedSession(session) && hasNonEmptyTimestamp(session.hiddenAt);
}

/** 判断会话是否应展示在默认活动会话侧栏与可见总览中（非内部托管且未手动归档）。 */
export function isVisibleUserSession(
  session: Pick<
    RemoteSession,
    "pendingFirstTurn" | "internalOrigin" | "scheduleId" | "scheduleRunId" | "approvalDelegationPolicy" | "hiddenAt" | "title"
  >,
): boolean {
  return !session.pendingFirstTurn && !isInternalManagedSession(session) && !hasNonEmptyTimestamp(session.hiddenAt);
}

export interface AssistantTurnResult {
  turnId: string;
  error?: { code: string; message: string };
  searchRequired: boolean;
  webAllowed: boolean;
  searchCount: number;
  searchSuccessCount: number;
  reusedSearchCount: number;
  modelRequests: number;
  emptyRetries: number;
  searchCorrections: number;
  evidenceSaveFailed?: boolean;
  response?: { deltaEvents: number; textChars: number; outputTypes: string[] };
}

export interface StartSessionInput {
  workspacePath: string;
  prompt: string;
  title?: string;
  args?: string[];
}

export function createInitialSessions(): RemoteSession[] {
  // 新方向下，MVP 会话以真实运行态为主，不再保留硬编码演示会话。
  return [];
}
