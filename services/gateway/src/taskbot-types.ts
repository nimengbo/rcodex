import type { AgySessionUsage } from "./agy-session-usage.js";
import type { InputRequest } from "./input-request.js";
import type {
  MemoryRecallTrace,
  MemoryTurnCapturedEvent,
} from "./memory-bridge/memory-governance-types.js";
import type { MessageQuoteRef, PlanSnapshot, SessionReturnedAttachment } from "./protocol.js";
import type {
  SessionAttachment,
  SessionPermissionMode,
  SessionProvider,
  SessionReasoningEffort,
} from "./session.js";
import type { BotTurnUsage } from "./session/bot-turn-usage.js";
import type { MessageDeliverableRef } from "./office/office-types.js";
import type { TaskBotAvailableSkill, TaskBotSkillBinding } from "./taskbot-skills.js";

export type { BotTurnUsage, TaskBotAvailableSkill, TaskBotSkillBinding };

/** 小助手与任务单的容量与安全边界常量，避免大文件或海量目录拖垮上下文与磁盘 IO。 */
export const TASKBOT_MAX_BOTS = 500;
export const TASKBOT_MAX_IDENTITY_BYTES = 8 * 1024;
export const TASKBOT_MAX_SOUL_BYTES = 16 * 1024;
export const TASKBOT_MAX_MEMORY_BYTES = 128 * 1024;
export const TASKBOT_MAX_HEARTBEAT_BYTES = 16 * 1024;
export const TASKBOT_HEARTBEAT_DEFAULT_INTERVAL_MINUTES = 30;
export const TASKBOT_HEARTBEAT_MIN_INTERVAL_MINUTES = 5;
export const TASKBOT_HEARTBEAT_MAX_INTERVAL_MINUTES = 1440;
export const TASKBOT_HEARTBEAT_MAX_HISTORY = 30;
export const TASKBOT_HEARTBEAT_PRECHECK_DEFAULT_TIMEOUT_MS = 15_000;
export const TASKBOT_HEARTBEAT_PRECHECK_MIN_TIMEOUT_MS = 1_000;
export const TASKBOT_HEARTBEAT_PRECHECK_MAX_TIMEOUT_MS = 60_000;
export const TASKBOT_HEARTBEAT_PRECHECK_MAX_COMMAND_CHARS = 512;
export const TASKBOT_MAX_DAILY_MEMORY_BYTES = 64 * 1024;
export const TASKBOT_MAX_DAILY_MEMORY_DAYS = 365;
export const TASKBOT_MAX_WORKLOG_BYTES = 64 * 1024;
export const TASKBOT_MAX_WORKLOG_DAYS = 365;
export const TASKBOT_MAX_KNOWLEDGE_FILES = 1000;
export const TASKBOT_MAX_KNOWLEDGE_DEPTH = 6;
export const TASKBOT_MAX_KNOWLEDGE_FILE_BYTES = 4 * 1024 * 1024;
export const TASKBOT_MAX_KNOWLEDGE_INDEX_BYTES = 16 * 1024;
export const TASKBOT_MAX_INPUT_BYTES = 256 * 1024;
export const TASKBOT_MAX_REPO_KNOWLEDGE_PATHS = 20;
export const TASKBOT_MAX_HOOK_LOG_ENTRIES = 100;
export const TASKBOT_MAX_TAGS = 5;
export const TASKBOT_TAG_MAX_CHARS = 16;
export const TASKBOT_DEFAULT_TASK_TIMEOUT_MS = 120 * 60 * 1_000;
export const TASKBOT_MAX_TASK_TIMEOUT_MS = 480 * 60 * 1_000;
export const TASKBOT_MIN_TASK_TIMEOUT_MS = 30 * 1_000;
export const TASKBOT_MAX_QUEUED_CHAT_MESSAGES = 32;

export type TaskBotChatDeliveryMode = "auto" | "steer" | "queue";
export type TaskBotChatDeliveredMode = "started" | "steered" | "queued";

export interface TaskBotQueuedChatSummary {
  id: string;
  contentPreview: string;
  attachmentCount: number;
  createdAt: string;
}

export const TASKBOT_EXECUTION_MODES = ["direct", "plan-then-execute"] as const;
export type TaskBotExecutionMode = (typeof TASKBOT_EXECUTION_MODES)[number];

export const TASKBOT_WORKTREE_MODES = ["isolated", "direct"] as const;
export type TaskBotWorktreeMode = (typeof TASKBOT_WORKTREE_MODES)[number];

export const TASKBOT_TEMPLATES = ["blank", "dev-assistant", "qa-analyst"] as const;
export type TaskBotTemplate = (typeof TASKBOT_TEMPLATES)[number];

export const TASKBOT_AVATAR_MASCOTS = [
  "coral",
  "orca",
  "fox",
  "owl",
  "octo",
  "cat",
  "bot",
  "sprout",
] as const;
export type TaskBotAvatarMascot = (typeof TASKBOT_AVATAR_MASCOTS)[number];

export const TASKBOT_AVATAR_ACCESSORIES = [
  "hardhat",
  "headset",
  "visor",
  "spark",
  "antenna",
  "none",
] as const;
export type TaskBotAvatarAccessory = (typeof TASKBOT_AVATAR_ACCESSORIES)[number];

export const TASKBOT_AVATAR_PALETTES = [
  "coral",
  "ocean",
  "iris",
  "moss",
  "amber",
  "rose",
  "cyan",
  "slate",
] as const;
export type TaskBotAvatarPalette = (typeof TASKBOT_AVATAR_PALETTES)[number];

export type TaskBotAvatarMediaKind = "image" | "video";

/** 小助手动态头像动作状态槽位（覆盖待机、预热、思考、干活、巡检、等待确认、庆祝、休息与异常）。 */
export const TASKBOT_AVATAR_STATES = [
  "idle",
  "warming",
  "thinking",
  "working",
  "patrolling",
  "waiting",
  "celebrating",
  "resting",
  "error",
] as const;
export type TaskBotAvatarStateKey = (typeof TASKBOT_AVATAR_STATES)[number];

export interface TaskBotAvatarStateMedia {
  mediaUrl: string;
  mediaKind: TaskBotAvatarMediaKind;
  posterUrl?: string;
}

export interface TaskBotAvatarConfig {
  mascot: TaskBotAvatarMascot;
  accessory: TaskBotAvatarAccessory;
  palette: TaskBotAvatarPalette;
  /** 受管自定义头像路径（如 /taskbots/avatars/av-xxx.gif），留空时使用默认矢量形象。 */
  mediaUrl?: string;
  /** 自定义头像媒体类型：image（静态图/GIF/WebP）或 video（MP4/WebM 小视频）。 */
  mediaKind?: TaskBotAvatarMediaKind;
  /** 小视频头像首帧静态封面图路径，用于长消息流与移动端列表轻量展示。 */
  posterUrl?: string;
  /** 按运行态区分的动作集（未配置的状态按回退链自动降级到主头像或默认形象）。 */
  states?: Partial<Record<TaskBotAvatarStateKey, TaskBotAvatarStateMedia>>;
}

export type TaskBotChatThreadStatus = "idle" | "running" | "waiting_approval" | "waiting_input" | "error";

export type TaskBotChatTaskEvent =
  | "submitted"
  | "plan_ready"
  | "confirmed"
  | "revised"
  | "completed"
  | "failed"
  | "cancelled";

export type TaskBotGroupDispatchAttachmentSource =
  | { source: "workspace"; path: string }
  | { source: "home"; path: string }
  | { source: "chat_attachment"; attachmentId: string };

export type TaskBotGroupDispatchStatus = "pending" | "dispatched" | "cancelled";

export type TaskBotGroupCallbackStatus = "pending" | "delivered" | "failed";
export interface TaskBotGroupDispatchPolicy {
  enabled: boolean;
  allowedGroupIds: string[];
  autoCallback?: boolean;
  wakeSourceBot?: boolean;
}

export interface TaskBotGroupDispatchProposal {
  autoDispatched?: boolean;
  autoDispatchFallbackReason?: string;
  autoCallback?: boolean;
  wakeSourceBot?: boolean;
  sourceThreadId?: string;
  callbackStatus?: TaskBotGroupCallbackStatus;
  callbackAt?: string;
  callbackMessageId?: string;
  callbackFinalSeq?: number;
  callbackError?: string;
  id: string;
  status: TaskBotGroupDispatchStatus;
  /** 目标协作群 ID；待小窗点选确认的多候选/模糊提案允许暂为空字符串 `""`。 */
  groupId: string;
  groupName?: string;
  /** 模型或模糊匹配产出的有效候选协作群 ID 列表（去重、精确/模糊匹配置前）。 */
  candidateGroupIds?: string[];
  mentions: string[];
  content: string;
  attachments: TaskBotGroupDispatchAttachmentSource[];
  deliveryMode?: "auto" | "queue";
  idempotencyKey?: string;
  createdAt: string;
  dispatchedGroupId?: string;
  dispatchedGroupName?: string;
  dispatchedMessageId?: string;
  dispatchedMessageSeq?: number;
  dispatchedAt?: string;
  routedBotIds?: string[];
  steeredBotIds?: string[];
  attachmentCount?: number;
  cancelledAt?: string;
}

export interface TaskBotGroupCallbackArtifactRef {
  label: string;
  path?: string;
  url?: string;
  kind?: "artifact" | "attachment";
}
export interface TaskBotGroupCallbackMeta {
  dispatchId: string;
  groupId: string;
  groupName: string;
  rootMessageSeq: number;
  finalMessageSeq: number;
  status: "completed" | "failed";
  mode: "auto" | "manual";
  finalSenderName?: string;
  taskTitle?: string;
  artifacts?: TaskBotGroupCallbackArtifactRef[]; // 硬上限 10 条
  truncated?: boolean;
  wokeSourceBot: boolean;
  deliveredMode: "started" | "queued" | "silent";
  threadFallbackToPrimary?: boolean;
  callbackDepth: number; // 固定 1
}
export interface TaskBotChatMessage {
  groupCallback?: TaskBotGroupCallbackMeta;
  /** 私聊过程分页键，使用发起本轮的用户消息 ID。 */
  processTurnId?: string;
  id: string;
  role: "user" | "assistant";
  content: string;
  attachments?: SessionAttachment[];
  /** 本回合助手产出的结构化返回附件卡片（严格白名单校验，单轮上限 12 条）。 */
  returnedAttachments?: SessionReturnedAttachment[];
  returnedAttachmentsTruncatedCount?: number;
  /** 引用回复结构化锚点（服务端权威反查与截断）。 */
  quote?: MessageQuoteRef;
  deliveryMode?: TaskBotChatDeliveredMode;
  sessionId?: string;
  provider?: SessionProvider;
  providerConfigId?: string;
  model?: string;
  /** 发言届时实际生效的推理强度档位快照（历史消息缺字段时保持 undefined）。 */
  reasoningEffort?: string;
  /** 本轮模型的单轮增量 token 用量与生成速度快照。 */
  usage?: BotTurnUsage;
  taskId?: string;
  taskEvent?: TaskBotChatTaskEvent;
  taskTitle?: string;
  sourceLabel?: string;
  gitBranch?: string;
  changedFiles?: string[];
  memoryCapture?: MemoryTurnCapturedEvent;
  memoryTrace?: MemoryRecallTrace;
  plan?: PlanSnapshot;
  groupDispatches?: TaskBotGroupDispatchProposal[];
  /** 本回合助手产出的权威结构化成品卡片引用（单条上限 10 条，零宿主机绝对路径）。 */
  deliverables?: MessageDeliverableRef[];
  deliverablesTruncated?: boolean;
  /** 办公模式「先出方案」单轮标记（仅正常完成时落盘至助手消息，未开启时省略）。 */
  officePlanMode?: boolean;
  createdAt: string;
}

export interface TaskBotLiveStep {
  id: string;
  kind: "command" | "tool" | "file" | "reasoning";
  title: string;
  status: "running" | "completed" | "failed";
}

export interface TaskBotLiveActivity {
  /** 私聊过程分页键，使用发起本轮的用户消息 ID。 */
  processTurnId?: string;
  kind: "chat" | "task" | "heartbeat" | "schedule";
  taskId?: string;
  taskTitle?: string;
  status: string;
  label: string;
  steps?: TaskBotLiveStep[];
  plan?: PlanSnapshot;
  reasoning?: string;
  preview?: string;
  updatedAt: string;
}

export interface TaskBotHeartbeatActiveHours {
  enabled: boolean;
  /** 本地开始时刻，格式 HH:mm（例如 09:00）。 */
  start: string;
  /** 本地结束时刻，格式 HH:mm（例如 22:00）。 */
  end: string;
  /** IANA 时区，默认 Asia/Shanghai。 */
  timezone: string;
}

export interface TaskBotHeartbeatPrecheckConfig {
  enabled: boolean;
  command?: string;
  /** 预检脚本超时毫秒数（默认 15000，范围 1000~60000）。 */
  timeoutMs: number;
}

export interface TaskBotHeartbeatConfig {
  enabled: boolean;
  /** 巡检间隔（分钟），默认 30，最小 5，最大 1440。 */
  intervalMinutes: number;
  activeHours: TaskBotHeartbeatActiveHours;
  /** 隔离轻量上下文执行（默认 true，不拖带主对话长历史，大幅节省 Token）。 */
  isolatedSession: boolean;
  /** 小助手当前正在回复用户或执行任务时跳过本次巡检（默认 true）。 */
  skipWhenBusy: boolean;
  /** 可选巡检专用轻量模型；为空时复用小助手默认模型。 */
  patrolProvider?: SessionProvider;
  patrolProviderConfigId?: string;
  patrolModel?: string;
  /** 可选先脚本后 LLM 只读预检配置（退出码 0 零消耗跳过，非 0 唤起深度巡检）。 */
  precheck?: TaskBotHeartbeatPrecheckConfig;
  /** 巡检发现异常/产出交付时推送的通知渠道 ID（最多 5 个）。 */
  notificationChannelIds: string[];
  /** 连续失败达到阈值自动暂停巡检，避免死循环消耗额度。 */
  maxConsecutiveFailures: number;
}

export type TaskBotHeartbeatRunStatus =
  | "running"
  | "ok_silent"
  | "alerted"
  | "skipped_busy"
  | "skipped_quiet_hours"
  | "skipped_empty"
  | "failed";

export interface TaskBotHeartbeatRunRecord {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: TaskBotHeartbeatRunStatus;
  summary?: string;
  errorMessage?: string;
  sessionId?: string;
  model?: string;
  totalTokens?: number;
}

export interface TaskBotHeartbeatState {
  running: boolean;
  currentRunId?: string;
  currentStartedAt?: string;
  nextRunAt?: string;
  lastRunAt?: string;
  lastStatus?: TaskBotHeartbeatRunStatus;
  lastSummary?: string;
  consecutiveFailures: number;
  autoPausedReason?: string;
  recentRuns: TaskBotHeartbeatRunRecord[];
}

export interface TaskBotScheduleSummary {
  totalCount: number;
  activeCount: number;
  runningCount: number;
  nextRunAt?: string;
}

export type TaskBotPersonaBootstrapStatus = "pending" | "completed" | "dismissed";

export interface TaskBotMemoryPolicy {
  autoExtract: boolean;
  autoPersonaBootstrap: boolean;
}

export interface TaskBotPersonaState {
  bootstrapStatus: TaskBotPersonaBootstrapStatus;
  completeness: number;
  missingDimensions: string[];
  lastUpdatedAt?: string;
}

export interface TaskBotMemoryState {
  lastExtractedAt?: string;
  lastExtractedCount: number;
  lastExtractedSummary?: string;
  lastPersonaExtractedAt?: string;
  bootstrapStatus: TaskBotPersonaBootstrapStatus;
  dailyLogCount: number;
}

export interface TaskBotDailyMemoryMeta {
  date: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface TaskBotChatMessagePage {
  hasMore: boolean;
  nextBeforeMessageId?: string;
  totalCount: number;
}

export interface TaskBotPrimaryChatView {
  thread: TaskBotChatThreadDetail;
  activeTasks: TaskBotTaskRecord[];
  messagePage?: TaskBotChatMessagePage;
  liveActivity?: TaskBotLiveActivity;
  personaState?: TaskBotPersonaState;
  memoryState?: TaskBotMemoryState;
  heartbeatState?: TaskBotHeartbeatState;
  scheduleSummary?: TaskBotScheduleSummary;
  /** 当前对话所用引擎是否支持运行时热插话（steer）。 */
  canSteer?: boolean;
  /** 当前等待当前轮或审批结束后自动续跑的排队消息数（上限 3）。 */
  queuedCount?: number;
  /** 待续跑排队消息摘要列表。 */
  queuedMessages?: TaskBotQueuedChatSummary[];
}

export interface TaskBotComputerUseProjection {
  sessionId: string;
  gatewaySessionId?: string;
  status:
    | "created"
    | "starting"
    | "agent_running"
    | "waiting_user"
    | "user_control"
    | "handoff_back"
    | "completed"
    | "failed"
    | "expired"
    | "stopped";
  control: "agent" | "user" | "none";
  expiresAt: string;
  sensitiveInput: boolean;
  reason?: string;
}

export interface TaskBotEffectiveMemoryProject {
  projectId: string | null;
  name: string | null;
  source: "thread_binding" | "bot_workspace" | "none";
  /** invalid 表示历史 boundProjectId 已失效或越权，严禁静默切到其他项目 */
  status: "active" | "invalid" | "none";
  invalidReason?: "project_not_found" | "project_forbidden";
}

export interface TaskBotChatProjectOption {
  projectId: string;
  name: string;
  canonicalRepoRoot: string;
  activeCount: number;
  isBotDefaultWorkspace: boolean;
}

export interface UpdateTaskBotChatProjectBindingInput {
  mode?: "bind" | "clear" | "inherit_bot_workspace";
  projectId?: string | null;
  interruptRunning?: boolean;
  threadId?: string;
}

export interface UpdateTaskBotChatProjectBindingResult {
  thread: TaskBotChatThreadDetail;
  sessionReset: boolean;
  previousProjectId: string | null;
  contextEpoch: number;
}

export interface TaskBotChatThreadSummary {
  id: string;
  botId: string;
  title: string;
  status: TaskBotChatThreadStatus;
  sessionId?: string;
  /** undefined=继承 bot.workspacePath；null=显式无项目模式；string=规范 projectId */
  boundProjectId?: string | null;
  /** 任务级只读资料袋绑定（仅存 lfd_xxx ID，严禁赋给 Agent 可写 workspacePath）。 */
  boundLocalFolderId?: string;
  /** 服务端只读投影的有效记忆项目信息 */
  effectiveMemoryProject?: TaskBotEffectiveMemoryProject;
  /** 单调递增上下文代次，切换/清除项目或重置上下文时递增 */
  contextEpoch?: number;
  /** 切换项目边界消息 ID，重建历史时严禁跨边界回放旧项目消息 */
  contextResetBeforeMessageId?: string;
  /** 只读投影字段（按 thread.sessionId 读取 SessionStore，不落盘）。 */
  computerUseSessionId?: string;
  computerUse?: TaskBotComputerUseProjection;
  messageCount: number;
  lastMessagePreview?: string;
  lastMessageRole?: "user" | "assistant";
  lastMessageAt?: string;
  pendingApproval?: TaskBotPendingApproval;
  pendingInput?: InputRequest;
  createdAt: string;
  updatedAt: string;
}

export interface TaskBotChatThreadDetail extends TaskBotChatThreadSummary {
  agySessionUsage?: AgySessionUsage & { sessionId: string; turnCount: number };
  provider?: SessionProvider;
  providerConfigId?: string;
  model?: string;
  errorMessage?: string;
  messages: TaskBotChatMessage[];
}

export const TASKBOT_TASK_STATUSES = [
  "queued",
  "analyzing",
  "awaiting_confirmation",
  "queued_execute",
  "running",
  "executing",
  "waiting_approval",
  "waiting_input",
  "completed",
  "failed",
  "cancelled",
] as const;
export type TaskBotTaskStatus = (typeof TASKBOT_TASK_STATUSES)[number];

export const TASKBOT_WEBHOOK_EVENTS = [
  "task.plan_ready",
  "task.waiting_approval",
  "task.completed",
  "task.failed",
  "task.cancelled",
  "taskbot.test",
] as const;
export type TaskBotWebhookEventType = (typeof TASKBOT_WEBHOOK_EVENTS)[number];

export class TaskBotValidationError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code = "taskbot_invalid_request",
    statusCode = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "TaskBotValidationError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface TaskBotWebhookConfig {
  enabled: boolean;
  url?: string;
  events: TaskBotWebhookEventType[];
}

export interface TaskBotConfig {
  groupDispatchPolicy?: TaskBotGroupDispatchPolicy;
  pinnedAt?: string;
  id: string;
  name: string;
  description: string;
  avatar: TaskBotAvatarConfig;
  enabled: boolean;
  /** 若该智能体源自角色模板库，则记录来源模板 ID，供后续建群复用同模板成员匹配。 */
  sourceTemplateId?: string;
  /** 内置系统角色标记（如 office_default 表示惰性自举的默认办公总助）。 */
  systemRole?: "office_default";
  /** 创建该智能体时快照固化的独立托管数据根目录（为空时回退 Gateway 默认 dataDir）。 */
  managedDataRoot?: string;
  /** 仅新建未绑定助手使用独立产物目录，旧助手保留历史链接。 */
  managedOutputs?: true;
  executionMode: TaskBotExecutionMode;
  workspacePath?: string;
  worktreeMode: TaskBotWorktreeMode;
  repoKnowledgePaths: string[];
  /** 分组与筛选标签列表（最多 5 个，单个不超过 16 个字符；tags[0] 为主分组标签，清空时删键）。 */
  tags?: string[];
  /** 已绑定的结构化专属技能卡片列表（与 IDENTITY.md 解耦，运行时自动注入系统指令）。 */
  skills?: TaskBotSkillBinding[];
  provider: SessionProvider;
  providerConfigId?: string;
  model?: string;
  reasoningEffort?: SessionReasoningEffort | null;
  /** 严格强跟随的模型分组归属；未入组时缺省。 */
  modelGroupId?: string;
  permissionMode: SessionPermissionMode;
  taskTimeoutMs: number;
  memoryPolicy?: TaskBotMemoryPolicy;
  heartbeat?: TaskBotHeartbeatConfig;
  webhook: TaskBotWebhookConfig;
  createdAt: string;
  updatedAt: string;
}

export interface TaskBotSecrets {
  hookTokenHash?: string;
  hookTokenPrefix?: string;
  hookTokenUpdatedAt?: string;
  webhookSecret?: string;
}

export const TASKBOT_ACTIVITY_SOURCES = ["group", "chat", "task", "heartbeat"] as const;
export type TaskBotActivitySource = (typeof TASKBOT_ACTIVITY_SOURCES)[number];

export const TASKBOT_LOAD_LEVELS = ["idle", "normal", "busy", "heavy"] as const;
export type TaskBotLoadLevel = (typeof TASKBOT_LOAD_LEVELS)[number];

export type TaskBotWorklogStatus = "completed" | "failed" | "cancelled" | "alerted" | "ok_silent";

export interface TaskBotActivityBySource {
  group: number;
  chat: number;
  task: number;
  heartbeat: number;
}

export interface TaskBotActivityState {
  lastActiveAt?: string;
  lastSource?: TaskBotActivitySource;
  lastDirectActiveAt?: string;
  lastDirectSource?: Exclude<TaskBotActivitySource, "group">;
  lastSourceTitle?: string;
  lastStatus?: TaskBotWorklogStatus;
  todayDate: string;
  todayTotal: number;
  todayFailed: number;
  todayDurationMs: number;
  bySource: TaskBotActivityBySource;
}

export interface TaskBotActivitySummary {
  lastActiveAt?: string;
  lastSource?: TaskBotActivitySource;
  lastDirectActiveAt?: string;
  lastDirectSource?: Exclude<TaskBotActivitySource, "group">;
  lastSourceTitle?: string;
  todayDate: string;
  todayTotal: number;
  todayFailed: number;
  todayDurationMs: number;
  bySource: TaskBotActivityBySource;
  loadLevel: TaskBotLoadLevel;
}

export interface TaskBotWorklogEntry {
  id: string;
  botId: string;
  source: TaskBotActivitySource;
  sourceId?: string;
  sourceTitle?: string;
  summary: string;
  status: TaskBotWorklogStatus;
  durationMs?: number;
  model?: string;
  createdAt: string;
}

export function formatWorklogDateYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * 计算数字员工当日工作负荷等级：
 * - heavy（高负荷）：当日处理 >= 40 次或累计耗时 >= 2 小时（120 分钟）；
 * - busy（忙碌）：当日处理 >= 15 次或累计耗时 >= 45 分钟；
 * - normal（正常）：当日至少 1 次或存在有效耗时；
 * - idle（空闲）：当日无活动。
 */
export function computeTaskBotLoadLevel(todayTotal: number, todayDurationMs: number): TaskBotLoadLevel {
  if (todayTotal >= 40 || todayDurationMs >= 120 * 60_000) return "heavy";
  if (todayTotal >= 15 || todayDurationMs >= 45 * 60_000) return "busy";
  if (todayTotal >= 1 || todayDurationMs > 0) return "normal";
  return "idle";
}

export interface TaskBotPublicView extends TaskBotConfig {
  pinned?: boolean;
  skills: TaskBotSkillBinding[];
  memoryPolicy: TaskBotMemoryPolicy;
  heartbeat: TaskBotHeartbeatConfig;
  heartbeatState?: TaskBotHeartbeatState;
  scheduleSummary?: TaskBotScheduleSummary;
  personaState?: TaskBotPersonaState;
  /** 该智能体当前默认引擎是否支持运行中实时插话（steer）。 */
  canSteer?: boolean;
  activeSessionModel?: string;
  activeSessionProvider?: SessionProvider;
  modelPendingNewSession?: boolean;
  lastActiveAt?: string;
  lastMessagePreview?: string;
  lastMessageRole?: "user" | "assistant";
  lastMessageAt?: string;
  activeSummary?: string;
  pendingConfirmSummary?: string;
  activitySummary?: TaskBotActivitySummary;
  hasHookToken: boolean;
  hookTokenPrefix?: string;
  hookTokenUpdatedAt?: string;
  hasWebhookSecret: boolean;
  modelGroupName?: string;
  modelGroupRevision?: number;
  modelConfigSource?: "independent" | "group" | "group_override";
  stats: {
    totalTasks: number;
    activeTasks: number;
    awaitingConfirmation: number;
    runningScheduleCount?: number;
    runningChatCount: number;
    pendingApprovalCount: number;
    pendingInputCount: number;
    knowledgeFileCount: number;
  };
}

export interface TaskBotCoreFiles {
  identity: string;
  soul: string;
  memory: string;
  heartbeat: string;
  identityBytes: number;
  soulBytes: number;
  memoryBytes: number;
  heartbeatBytes: number;
  maxIdentityBytes: number;
  maxSoulBytes: number;
  maxMemoryBytes: number;
  maxHeartbeatBytes: number;
  personaState: TaskBotPersonaState;
  memoryState: TaskBotMemoryState;
  dailyLogs: TaskBotDailyMemoryMeta[];
}

export interface TaskBotKnowledgeFileMeta {
  path: string;
  title: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface TaskBotTaskSource {
  channel?: string;
  platform?: string;
  conversationId?: string;
  conversationTitle?: string;
  senderId?: string;
  senderName?: string;
  messageId?: string;
  metadata?: Record<string, unknown>;
}

export interface TaskBotPendingApproval {
  approvalId: string;
  sessionId: string;
  summary: string;
  command?: string;
  createdAt: string;
}

export interface TaskBotTaskConfirmation {
  action: "confirm" | "revise" | "cancel";
  note?: string;
  operator?: string;
  at: string;
}

export interface TaskBotTaskRecord {
  attachments?: SessionAttachment[];
  id: string;
  botId: string;
  title: string;
  status: TaskBotTaskStatus;
  executionMode: TaskBotExecutionMode;
  stage: "direct" | "analyze" | "execute";
  trigger: "console" | "hook";
  idempotencyKey?: string;
  source?: TaskBotTaskSource;
  callbackUrl?: string;
  analysisSessionId?: string;
  executionSessionId?: string;
  activeSessionId?: string;
  workspacePath?: string;
  worktreePath?: string;
  gitBranch?: string;
  changedFiles: string[];
  planSummary?: string;
  resultSummary?: string;
  errorCode?: string;
  errorMessage?: string;
  pendingApproval?: TaskBotPendingApproval;
  pendingInput?: InputRequest;
  confirmations: TaskBotTaskConfirmation[];
  revisionCount: number;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface TaskBotTaskSummary {
  id: string;
  botId: string;
  title: string;
  status: TaskBotTaskStatus;
  executionMode: TaskBotExecutionMode;
  stage: "direct" | "analyze" | "execute";
  trigger: "console" | "hook";
  idempotencyKey?: string;
  gitBranch?: string;
  planSummary?: string;
  resultSummary?: string;
  errorMessage?: string;
  pendingApproval?: TaskBotPendingApproval;
  pendingInput?: InputRequest;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface TaskBotTaskDetail extends TaskBotTaskRecord {
  inputMarkdown: string;
  planMarkdown?: string;
  resultMarkdown?: string;
  hookDeliveries: TaskBotWebhookDeliveryRecord[];
}

export interface TaskBotWebhookDeliveryRecord {
  deliveryId: string;
  event: TaskBotWebhookEventType;
  url: string;
  ok: boolean;
  statusCode?: number;
  attempts: number;
  durationMs: number;
  errorMessage?: string;
  createdAt: string;
}

export interface CreateTaskBotInput {
  groupDispatchPolicy?: TaskBotGroupDispatchPolicy;
  id?: string;
  name: string;
  description?: string;
  avatar?: Partial<TaskBotAvatarConfig>;
  template?: TaskBotTemplate;
  /** 从模板库角色模板创建时传入的角色模板 ID。 */
  roleTemplateId?: string;
  /** 记录来源角色模板 ID（优先由服务端根据 roleTemplateId 自动写入）。 */
  sourceTemplateId?: string;
  /** 内置系统角色标记（如 office_default 表示惰性自举的默认办公总助）。 */
  systemRole?: "office_default";
  /** 随建即写的静态知识库文件（相对 knowledge/ 路径）。 */
  knowledgeFiles?: Array<{ path: string; content: string }>;
  enabled?: boolean;
  modelGroupId?: string;
  executionMode?: TaskBotExecutionMode;
  workspacePath?: string;
  worktreeMode?: TaskBotWorktreeMode;
  repoKnowledgePaths?: string[];
  tags?: string[];
  skills?: TaskBotSkillBinding[];
  provider?: SessionProvider;
  providerConfigId?: string;
  model?: string;
  reasoningEffort?: SessionReasoningEffort | null;
  permissionMode?: SessionPermissionMode;
  taskTimeoutMs?: number;
  memoryPolicy?: Partial<TaskBotMemoryPolicy>;
  heartbeat?: Partial<TaskBotHeartbeatConfig>;
  webhook?: Partial<TaskBotWebhookConfig>;
  webhookSecret?: string;
  identity?: string;
  soul?: string;
  memory?: string;
  heartbeatMarkdown?: string;
}

export interface UpdateTaskBotInput {
  groupDispatchPolicy?: TaskBotGroupDispatchPolicy;
  pinned?: boolean;
  name?: string;
  description?: string;
  avatar?: Partial<TaskBotAvatarConfig>;
  enabled?: boolean;
  executionMode?: TaskBotExecutionMode;
  workspacePath?: string | null;
  worktreeMode?: TaskBotWorktreeMode;
  repoKnowledgePaths?: string[];
  tags?: string[] | null;
  skills?: TaskBotSkillBinding[];
  provider?: SessionProvider;
  providerConfigId?: string | null;
  model?: string | null;
  reasoningEffort?: SessionReasoningEffort | null;
  modelGroupId?: string | null;
  /** 仅由管理端内部使用，路由会在写模型前消费该标记。 */
  detachFromModelGroup?: boolean;
  permissionMode?: SessionPermissionMode;
  taskTimeoutMs?: number;
  memoryPolicy?: Partial<TaskBotMemoryPolicy>;
  heartbeat?: Partial<TaskBotHeartbeatConfig>;
  webhook?: Partial<TaskBotWebhookConfig>;
  webhookSecret?: string | null;
}

export interface CreateTaskInput {
  attachmentIds?: string[];
  prompt: string;
  context?: string;
  title?: string;
  mode?: TaskBotExecutionMode;
  trigger: "console" | "hook";
  idempotencyKey?: string;
  source?: TaskBotTaskSource;
  callbackUrl?: string;
}

const VALID_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const VALID_TASK_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,79}$/;
const VALID_PROVIDERS = new Set<SessionProvider>([
  "codex",
  "claude-code",
  "pi-agent",
  "deepseek-harness",
  "antigravity",
  "deveco-code",
]);
const VALID_PERMISSION_MODES = new Set<SessionPermissionMode>(["ask", "auto", "full"]);

export function assertValidBotId(raw: string): string {
  const id = raw.trim().toLowerCase();
  if (
    !VALID_ID_RE.test(id)
    || id === "_worktrees"
    || id === "skills"
    || id === "avatar-media"
    || id === "preset-avatars"
    || id === "model-groups"
  ) {
    throw new TaskBotValidationError(
      "智能体标识仅允许 2-64 位小写字母、数字、连字符或下划线，且不能以符号开头",
      "taskbot_invalid_id",
      400,
    );
  }
  return id;
}

export function assertValidTaskId(raw: string): string {
  const id = raw.trim();
  if (!VALID_TASK_ID_RE.test(id)) {
    throw new TaskBotValidationError("任务编号格式不正确", "taskbot_invalid_task_id", 400);
  }
  return id;
}

export function assertValidThreadId(raw: string): string {
  const id = raw.trim();
  if (!VALID_TASK_ID_RE.test(id)) {
    throw new TaskBotValidationError("对话编号格式不正确", "taskbot_invalid_thread_id", 400);
  }
  return id;
}

function stableHash(seed: string): number {
  let hash = 2166136261;
  for (const ch of seed) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/** 参考 Orca Mascot 策略：按模板或 botId 确定性生成高辨识度的初始角色、配饰与主题色。 */
export function defaultAvatarForBot(seed: string, template?: TaskBotTemplate): TaskBotAvatarConfig {
  if (template === "dev-assistant") {
    const hash = stableHash(seed);
    return {
      mascot: hash % 2 === 0 ? "coral" : "orca",
      accessory: "hardhat",
      palette: hash % 2 === 0 ? "coral" : "ocean",
    };
  }
  if (template === "qa-analyst") {
    const hash = stableHash(seed);
    return {
      mascot: hash % 2 === 0 ? "owl" : "fox",
      accessory: "headset",
      palette: hash % 2 === 0 ? "iris" : "cyan",
    };
  }
  const hash = stableHash(seed || "taskbot");
  return {
    mascot: TASKBOT_AVATAR_MASCOTS[hash % TASKBOT_AVATAR_MASCOTS.length]!,
    accessory: TASKBOT_AVATAR_ACCESSORIES[(hash >>> 4) % TASKBOT_AVATAR_ACCESSORIES.length]!,
    palette: TASKBOT_AVATAR_PALETTES[(hash >>> 8) % TASKBOT_AVATAR_PALETTES.length]!,
  };
}

const SAFE_AVATAR_MEDIA_URL_RE = /^\/taskbots\/avatars\/[a-z0-9][a-z0-9._-]{3,80}\.(png|jpg|webp|gif|mp4|webm)$/;

function inferAvatarMediaKind(mediaUrl: string): TaskBotAvatarMediaKind {
  return /\.(mp4|webm)$/.test(mediaUrl) ? "video" : "image";
}

export function parseTaskBotAvatar(
  value: unknown,
  fallback: TaskBotAvatarConfig,
): TaskBotAvatarConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return fallback;
  }
  const raw = value as Record<string, unknown>;
  const mascot = typeof raw.mascot === "string" && (TASKBOT_AVATAR_MASCOTS as readonly string[]).includes(raw.mascot)
    ? (raw.mascot as TaskBotAvatarMascot)
    : fallback.mascot;
  const accessory = typeof raw.accessory === "string" && (TASKBOT_AVATAR_ACCESSORIES as readonly string[]).includes(raw.accessory)
    ? (raw.accessory as TaskBotAvatarAccessory)
    : fallback.accessory;
  const palette = typeof raw.palette === "string" && (TASKBOT_AVATAR_PALETTES as readonly string[]).includes(raw.palette)
    ? (raw.palette as TaskBotAvatarPalette)
    : fallback.palette;

  let mediaUrl = fallback.mediaUrl;
  let mediaKind = fallback.mediaKind;
  let posterUrl = fallback.posterUrl;

  if ("mediaUrl" in raw) {
    if (raw.mediaUrl === null || raw.mediaUrl === "") {
      mediaUrl = undefined;
      mediaKind = undefined;
      posterUrl = undefined;
    } else if (typeof raw.mediaUrl === "string" && SAFE_AVATAR_MEDIA_URL_RE.test(raw.mediaUrl.trim())) {
      mediaUrl = raw.mediaUrl.trim();
      mediaKind = raw.mediaKind === "video" || raw.mediaKind === "image"
        ? raw.mediaKind
        : inferAvatarMediaKind(mediaUrl);
      if ("posterUrl" in raw) {
        if (typeof raw.posterUrl === "string" && SAFE_AVATAR_MEDIA_URL_RE.test(raw.posterUrl.trim())) {
          posterUrl = raw.posterUrl.trim();
        } else {
          posterUrl = undefined;
        }
      } else if (mediaKind !== "video") {
        posterUrl = undefined;
      }
    }
  } else if ("posterUrl" in raw && mediaUrl && mediaKind === "video") {
    if (typeof raw.posterUrl === "string" && SAFE_AVATAR_MEDIA_URL_RE.test(raw.posterUrl.trim())) {
      posterUrl = raw.posterUrl.trim();
    } else if (raw.posterUrl === null || raw.posterUrl === "") {
      posterUrl = undefined;
    }
  }

  let states: Partial<Record<TaskBotAvatarStateKey, TaskBotAvatarStateMedia>> | undefined = fallback.states
    ? { ...fallback.states }
    : undefined;

  if ("states" in raw) {
    if (raw.states === null) {
      states = undefined;
    } else if (raw.states && typeof raw.states === "object" && !Array.isArray(raw.states)) {
      const nextStates: Partial<Record<TaskBotAvatarStateKey, TaskBotAvatarStateMedia>> = {
        ...(fallback.states ?? {}),
      };
      const rawStates = raw.states as Record<string, unknown>;
      for (const stateKey of TASKBOT_AVATAR_STATES) {
        if (!(stateKey in rawStates)) continue;
        const entry = rawStates[stateKey];
        if (entry === null || entry === "") {
          delete nextStates[stateKey];
          continue;
        }
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const rec = entry as Record<string, unknown>;
        const rawUrl = typeof rec.mediaUrl === "string" ? rec.mediaUrl.trim() : "";
        if (!rawUrl || !SAFE_AVATAR_MEDIA_URL_RE.test(rawUrl)) continue;
        const kind = rec.mediaKind === "video" || rec.mediaKind === "image"
          ? rec.mediaKind
          : inferAvatarMediaKind(rawUrl);
        const rawPoster = typeof rec.posterUrl === "string" ? rec.posterUrl.trim() : "";
        const validPoster = kind === "video" && rawPoster && SAFE_AVATAR_MEDIA_URL_RE.test(rawPoster)
          ? rawPoster
          : undefined;
        nextStates[stateKey] = {
          mediaUrl: rawUrl,
          mediaKind: kind,
          ...(validPoster ? { posterUrl: validPoster } : {}),
        };
      }
      states = Object.keys(nextStates).length > 0 ? nextStates : undefined;
    }
  }

  return {
    mascot,
    accessory,
    palette,
    ...(mediaUrl ? { mediaUrl, mediaKind: mediaKind ?? inferAvatarMediaKind(mediaUrl) } : {}),
    ...(mediaUrl && mediaKind === "video" && posterUrl ? { posterUrl } : {}),
    ...(states && Object.keys(states).length > 0 ? { states } : {}),
  };
}

export function slugifyBotId(name: string): string {
  const normalized = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48);
  if (normalized.length >= 2 && VALID_ID_RE.test(normalized) && normalized !== "_worktrees" && normalized !== "_avatars") {
    return normalized;
  }
  return `bot-${Date.now().toString(36)}`;
}

export function parseExecutionMode(value: unknown, fallback: TaskBotExecutionMode = "plan-then-execute"): TaskBotExecutionMode {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === "direct" || value === "plan-then-execute") return value;
  throw new TaskBotValidationError("执行模式仅支持 direct 或 plan-then-execute", "taskbot_invalid_execution_mode", 400);
}

export function parseWorktreeMode(value: unknown, fallback: TaskBotWorktreeMode = "isolated"): TaskBotWorktreeMode {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === "isolated" || value === "direct") return value;
  throw new TaskBotValidationError("工作区隔离模式仅支持 isolated 或 direct", "taskbot_invalid_worktree_mode", 400);
}

export function parseTaskBotTemplate(
  value: unknown,
  fallback: TaskBotTemplate = "dev-assistant",
): TaskBotTemplate {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === "blank" || value === "dev-assistant" || value === "qa-analyst") {
    return value;
  }
  return fallback;
}

export function parseTaskBotProvider(value: unknown, fallback: SessionProvider = "codex"): SessionProvider {
  if (value === undefined || value === null || value === "") return fallback;
  if (value === "openai-compatible") return "codex";
  if (typeof value === "string" && VALID_PROVIDERS.has(value as SessionProvider)) {
    return value as SessionProvider;
  }
  throw new TaskBotValidationError("不支持的模型引擎类型", "taskbot_invalid_provider", 400);
}

export function parseTaskBotPermissionMode(
  value: unknown,
  fallback: SessionPermissionMode = "auto",
): SessionPermissionMode {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "string" && VALID_PERMISSION_MODES.has(value as SessionPermissionMode)) {
    return value as SessionPermissionMode;
  }
  throw new TaskBotValidationError("权限模式仅支持 ask、auto 或 full", "taskbot_invalid_permission_mode", 400);
}

export function parseWebhookEvents(value: unknown): TaskBotWebhookEventType[] {
  const defaults: TaskBotWebhookEventType[] = [
    "task.plan_ready",
    "task.waiting_approval",
    "task.completed",
    "task.failed",
    "task.cancelled",
  ];
  if (value === undefined || value === null) return defaults;
  if (!Array.isArray(value)) {
    throw new TaskBotValidationError("Webhook 事件列表格式不正确", "taskbot_invalid_webhook_events", 400);
  }
  const allowed = new Set<string>(TASKBOT_WEBHOOK_EVENTS);
  const deduped = new Set<TaskBotWebhookEventType>();
  for (const item of value) {
    if (typeof item !== "string" || !allowed.has(item)) {
      throw new TaskBotValidationError(`不支持的 Webhook 事件类型: ${String(item)}`, "taskbot_invalid_webhook_events", 400);
    }
    deduped.add(item as TaskBotWebhookEventType);
  }
  return [...deduped];
}

export function parseRepoKnowledgePaths(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > TASKBOT_MAX_REPO_KNOWLEDGE_PATHS) {
    throw new TaskBotValidationError(
      `仓库知识路径列表最多包含 ${TASKBOT_MAX_REPO_KNOWLEDGE_PATHS} 项`,
      "taskbot_invalid_repo_knowledge_paths",
      400,
    );
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      throw new TaskBotValidationError("仓库知识路径必须为字符串", "taskbot_invalid_repo_knowledge_paths", 400);
    }
    const clean = item.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean) continue;
    if (clean.length > 240 || clean.includes("\0") || clean.split("/").includes("..")) {
      throw new TaskBotValidationError(`非法仓库知识路径: ${clean}`, "taskbot_invalid_repo_knowledge_paths", 400);
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      normalized.push(clean);
    }
  }
  return normalized;
}

function sanitizeTaskBotTagText(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 写入路径严格校验智能体标签列表（用于 createBot / updateBot）：
 * - `undefined` / `null` / `[]` 返回 `undefined`（调用方按清空删键或跳过处理）；
 * - 剔除控制字符并折叠连续空白，按大小写不敏感去重保序（保留首次大小写）；
 * - 明确抛出 400 四类错误码：`taskbot_invalid_tags`、`taskbot_invalid_tag_empty`、`taskbot_invalid_tag_too_long`、`taskbot_tags_limit_exceeded`。
 */
export function parseTaskBotTagsStrict(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new TaskBotValidationError("标签必须为字符串数组", "taskbot_invalid_tags", 400);
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new TaskBotValidationError("标签元素必须为字符串", "taskbot_invalid_tags", 400);
    }
    const cleaned = sanitizeTaskBotTagText(item);
    if (!cleaned) {
      throw new TaskBotValidationError("标签不能为空", "taskbot_invalid_tag_empty", 400);
    }
    if ([...cleaned].length > TASKBOT_TAG_MAX_CHARS) {
      throw new TaskBotValidationError(
        `单个标签不能超过 ${TASKBOT_TAG_MAX_CHARS} 个字符`,
        "taskbot_invalid_tag_too_long",
        400,
      );
    }
    const dedupeKey = cleaned.toLowerCase();
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      normalized.push(cleaned);
    }
  }
  if (normalized.length > TASKBOT_MAX_TAGS) {
    throw new TaskBotValidationError(
      `最多设置 ${TASKBOT_MAX_TAGS} 个标签`,
      "taskbot_tags_limit_exceeded",
      400,
    );
  }
  return normalized.length > 0 ? normalized : undefined;
}

/** 读取历史 `bot.json` 时的宽容归一化：过滤异常项、超长按 Unicode 截断至 16 字、大小写不敏感去重保序、上限 5 个。 */
export function normalizeTaskBotTagsLenient(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = sanitizeTaskBotTagText(item);
    if (!cleaned) continue;
    const chars = [...cleaned];
    const truncated = chars.length > TASKBOT_TAG_MAX_CHARS
      ? chars.slice(0, TASKBOT_TAG_MAX_CHARS).join("").trim()
      : cleaned;
    if (!truncated) continue;
    const dedupeKey = truncated.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    normalized.push(truncated);
    if (normalized.length >= TASKBOT_MAX_TAGS) break;
  }
  return normalized.length > 0 ? normalized : undefined;
}

export function isActiveTaskStatus(status: TaskBotTaskStatus): boolean {
  return status === "queued"
    || status === "analyzing"
    || status === "queued_execute"
    || status === "running"
    || status === "executing"
    || status === "waiting_approval"
    || status === "waiting_input";
}

export function isTerminalTaskStatus(status: TaskBotTaskStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function parseMemoryPolicy(
  value: unknown,
  fallback: TaskBotMemoryPolicy = { autoExtract: true, autoPersonaBootstrap: true },
): TaskBotMemoryPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...fallback };
  }
  const raw = value as Record<string, unknown>;
  return {
    autoExtract: raw.autoExtract === undefined ? fallback.autoExtract : Boolean(raw.autoExtract),
    autoPersonaBootstrap: raw.autoPersonaBootstrap === undefined
      ? fallback.autoPersonaBootstrap
      : Boolean(raw.autoPersonaBootstrap),
  };
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function defaultTaskBotHeartbeatConfig(): TaskBotHeartbeatConfig {
  return {
    enabled: false,
    intervalMinutes: TASKBOT_HEARTBEAT_DEFAULT_INTERVAL_MINUTES,
    activeHours: {
      enabled: true,
      start: "09:00",
      end: "22:00",
      timezone: "Asia/Shanghai",
    },
    isolatedSession: true,
    skipWhenBusy: true,
    notificationChannelIds: [],
    maxConsecutiveFailures: 3,
  };
}

// 已发布的手机端只读写 everyMinutes，别名仅出现在公开视图，落盘仍使用 intervalMinutes。
export function publicTaskBotHeartbeatConfig(value: unknown) {
  const config = parseTaskBotHeartbeatConfig(value);
  return { ...config, everyMinutes: config.intervalMinutes };
}

export function parseTaskBotHeartbeatConfig(
  value: unknown,
  fallback: TaskBotHeartbeatConfig = defaultTaskBotHeartbeatConfig(),
): TaskBotHeartbeatConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {
      ...fallback,
      activeHours: { ...fallback.activeHours },
      ...(fallback.precheck ? { precheck: { ...fallback.precheck } } : {}),
      notificationChannelIds: [...fallback.notificationChannelIds],
    };
  }
  const raw = value as Record<string, unknown>;
  let intervalMinutes = fallback.intervalMinutes;
  // 两个字段同时出现时优先遵循标准字段，保留其显式空值的原有语义。
  const interval = raw.intervalMinutes === undefined ? raw.everyMinutes : raw.intervalMinutes;
  if (interval !== undefined && interval !== null && interval !== "") {
    const parsed = Number(interval);
    if (!Number.isInteger(parsed) || parsed < TASKBOT_HEARTBEAT_MIN_INTERVAL_MINUTES || parsed > TASKBOT_HEARTBEAT_MAX_INTERVAL_MINUTES) {
      throw new TaskBotValidationError(
        `巡检间隔需为 ${TASKBOT_HEARTBEAT_MIN_INTERVAL_MINUTES}~${TASKBOT_HEARTBEAT_MAX_INTERVAL_MINUTES} 分钟的整数`,
        "taskbot_invalid_heartbeat_interval",
        400,
      );
    }
    intervalMinutes = parsed;
  }

  let maxConsecutiveFailures = fallback.maxConsecutiveFailures;
  if (raw.maxConsecutiveFailures !== undefined && raw.maxConsecutiveFailures !== null && raw.maxConsecutiveFailures !== "") {
    const parsed = Number(raw.maxConsecutiveFailures);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10) {
      throw new TaskBotValidationError("连续失败熔断阈值需为 1~10 的整数", "taskbot_invalid_heartbeat_failures", 400);
    }
    maxConsecutiveFailures = parsed;
  }

  const rawHours = raw.activeHours && typeof raw.activeHours === "object" && !Array.isArray(raw.activeHours)
    ? (raw.activeHours as Record<string, unknown>)
    : undefined;
  const start = rawHours && typeof rawHours.start === "string" ? rawHours.start.trim() : fallback.activeHours.start;
  const end = rawHours && typeof rawHours.end === "string" ? rawHours.end.trim() : fallback.activeHours.end;
  if (!HHMM_RE.test(start) || !HHMM_RE.test(end)) {
    throw new TaskBotValidationError("活跃时段格式必须为 HH:mm（例如 09:00）", "taskbot_invalid_heartbeat_hours", 400);
  }
  const timezone = rawHours && typeof rawHours.timezone === "string" && rawHours.timezone.trim()
    ? rawHours.timezone.trim().slice(0, 100)
    : fallback.activeHours.timezone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
  } catch {
    throw new TaskBotValidationError("活跃时段时区不合法", "taskbot_invalid_heartbeat_timezone", 400);
  }

  let notificationChannelIds = [...fallback.notificationChannelIds];
  if (raw.notificationChannelIds !== undefined) {
    if (!Array.isArray(raw.notificationChannelIds) || raw.notificationChannelIds.length > 5) {
      throw new TaskBotValidationError("巡检通知渠道最多选择 5 个", "taskbot_invalid_heartbeat_channels", 400);
    }
    notificationChannelIds = [...new Set(
      raw.notificationChannelIds
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter((item) => item.length > 0 && item.length <= 120),
    )];
  }

  let patrolProvider = fallback.patrolProvider;
  if (raw.patrolProvider === null || raw.patrolProvider === "") {
    patrolProvider = undefined;
  } else if (raw.patrolProvider !== undefined) {
    patrolProvider = parseTaskBotProvider(raw.patrolProvider, "codex");
  }

  let patrolProviderConfigId = fallback.patrolProviderConfigId;
  if (raw.patrolProviderConfigId === null || raw.patrolProviderConfigId === "") {
    patrolProviderConfigId = undefined;
  } else if (typeof raw.patrolProviderConfigId === "string" && raw.patrolProviderConfigId.trim()) {
    patrolProviderConfigId = raw.patrolProviderConfigId.trim().slice(0, 160);
  }

  let patrolModel = fallback.patrolModel;
  if (raw.patrolModel === null || raw.patrolModel === "") {
    patrolModel = undefined;
  } else if (typeof raw.patrolModel === "string" && raw.patrolModel.trim()) {
    patrolModel = raw.patrolModel.trim().slice(0, 160);
  }

  let precheck = fallback.precheck ? { ...fallback.precheck } : undefined;
  if (raw.precheck === null) {
    precheck = undefined;
  } else if (raw.precheck !== undefined) {
    if (typeof raw.precheck !== "object" || Array.isArray(raw.precheck)) {
      throw new TaskBotValidationError(
        "巡检预检配置 precheck 必须为对象",
        "taskbot_invalid_heartbeat_precheck",
        400,
      );
    }
    const rawPrecheck = raw.precheck as Record<string, unknown>;
    const prevPrecheck = fallback.precheck;
    const enabled = rawPrecheck.enabled === undefined
      ? (prevPrecheck?.enabled ?? false)
      : Boolean(rawPrecheck.enabled);
    let command = prevPrecheck?.command;
    if (rawPrecheck.command === null || rawPrecheck.command === "") {
      command = undefined;
    } else if (rawPrecheck.command !== undefined) {
      if (typeof rawPrecheck.command !== "string") {
        throw new TaskBotValidationError(
          "巡检预检命令必须为字符串",
          "taskbot_invalid_heartbeat_precheck",
          400,
        );
      }
      const trimmedCmd = rawPrecheck.command.trim();
      if (trimmedCmd.length > TASKBOT_HEARTBEAT_PRECHECK_MAX_COMMAND_CHARS) {
        throw new TaskBotValidationError(
          `巡检预检命令长度不能超过 ${TASKBOT_HEARTBEAT_PRECHECK_MAX_COMMAND_CHARS} 字符`,
          "taskbot_invalid_heartbeat_precheck",
          400,
        );
      }
      command = trimmedCmd || undefined;
    }
    let timeoutMs = prevPrecheck?.timeoutMs ?? TASKBOT_HEARTBEAT_PRECHECK_DEFAULT_TIMEOUT_MS;
    if (rawPrecheck.timeoutMs !== undefined && rawPrecheck.timeoutMs !== null && rawPrecheck.timeoutMs !== "") {
      const parsedTimeout = Number(rawPrecheck.timeoutMs);
      if (
        !Number.isInteger(parsedTimeout)
        || parsedTimeout < TASKBOT_HEARTBEAT_PRECHECK_MIN_TIMEOUT_MS
        || parsedTimeout > TASKBOT_HEARTBEAT_PRECHECK_MAX_TIMEOUT_MS
      ) {
        throw new TaskBotValidationError(
          `巡检预检超时需为 ${TASKBOT_HEARTBEAT_PRECHECK_MIN_TIMEOUT_MS}~${TASKBOT_HEARTBEAT_PRECHECK_MAX_TIMEOUT_MS}ms 的整数`,
          "taskbot_invalid_heartbeat_precheck_timeout",
          400,
        );
      }
      timeoutMs = parsedTimeout;
    }
    precheck = {
      enabled,
      ...(command ? { command } : {}),
      timeoutMs,
    };
  }

  return {
    enabled: raw.enabled === undefined ? fallback.enabled : Boolean(raw.enabled),
    intervalMinutes,
    activeHours: {
      enabled: rawHours?.enabled === undefined ? fallback.activeHours.enabled : Boolean(rawHours.enabled),
      start,
      end,
      timezone,
    },
    isolatedSession: raw.isolatedSession === undefined ? fallback.isolatedSession : Boolean(raw.isolatedSession),
    skipWhenBusy: raw.skipWhenBusy === undefined ? fallback.skipWhenBusy : Boolean(raw.skipWhenBusy),
    ...(patrolProvider ? { patrolProvider } : {}),
    ...(patrolProviderConfigId ? { patrolProviderConfigId } : {}),
    ...(patrolModel ? { patrolModel } : {}),
    ...(precheck ? { precheck } : {}),
    notificationChannelIds,
    maxConsecutiveFailures,
  };
}

export function defaultHeartbeatContent(botName: string): string {
  return `# ${botName} · 主动巡检清单（HEARTBEAT）

<!--
填写周期巡检关注项后开启“主动巡检”开关，小助手将按间隔自动检查。
若全部巡检项均正常、无需打扰用户，小助手会静默记录 HEARTBEAT_OK，不会刷屏。
当清单内没有实质检查项时，巡检会自动跳过，零 Token 消耗。
-->

## 巡检清单
<!-- 示例：
- 检查仓库最近 24 小时是否有未合并的关键修复或构建失败记录
- 检查约定待办中是否有今日即将到期的任务并提醒
-->
`;
}

function hasRealPersonaValue(content: string, sectionPattern: RegExp): boolean {
  const match = content.match(sectionPattern);
  if (!match) return false;
  const block = (match[1] ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*]\s*/, "").trim())
    .filter((line) => line.length > 0 && !/^[（(].*[）)]$/.test(line) && !/^待补充|未设定|例如：/.test(line));
  return block.some((line) => line.length >= 4);
}

/** 评估小助手人格档案（IDENTITY.md + SOUL.md）完整度，用于决定是否触发 Orca 风格人格首次引导。 */
export function evaluatePersonaCompleteness(
  identity: string,
  soul: string,
  bootstrapStatus: TaskBotPersonaBootstrapStatus = "pending",
  lastUpdatedAt?: string,
): TaskBotPersonaState {
  const combined = `${identity}\n\n${soul}`;
  const checks: Array<{ label: string; ok: boolean }> = [
    {
      label: "服务对象与业务域",
      ok: hasRealPersonaValue(combined, /##\s*(?:服务对象与业务域|服务对象|业务背景|协作团队)[^\n]*\n([\s\S]*?)(?=\n##\s|$)/),
    },
    {
      label: "沟通语气与风格",
      ok: hasRealPersonaValue(combined, /##\s*(?:沟通风格|沟通语气与风格|表达风格|性格与语气)[^\n]*\n([\s\S]*?)(?=\n##\s|$)/),
    },
    {
      label: "汇报结构与偏好",
      ok: hasRealPersonaValue(combined, /##\s*(?:汇报偏好|汇报结构与偏好|输出偏好|称呼与格式)[^\n]*\n([\s\S]*?)(?=\n##\s|$)/),
    },
    {
      label: "协作红线与边界",
      ok: hasRealPersonaValue(combined, /##\s*(?:协作红线|协作红线与边界|行为红线|绝对禁忌|边界约束)[^\n]*\n([\s\S]*?)(?=\n##\s|$)/),
    },
  ];
  const filled = checks.filter((c) => c.ok).length;
  const completeness = Math.round((filled / checks.length) * 100);
  const missingDimensions = checks.filter((c) => !c.ok).map((c) => c.label);
  const effectiveStatus: TaskBotPersonaBootstrapStatus =
    bootstrapStatus === "dismissed"
      ? "dismissed"
      : completeness >= 75 || bootstrapStatus === "completed"
        ? "completed"
        : "pending";
  return {
    bootstrapStatus: effectiveStatus,
    completeness,
    missingDimensions,
    ...(lastUpdatedAt ? { lastUpdatedAt } : {}),
  };
}

export function defaultIdentityContent(botName: string, template: TaskBotTemplate): string {
  const roleHint = template === "dev-assistant"
    ? "研发任务协作与代码分析"
    : template === "qa-analyst"
      ? "群聊问答、知识检索与结论汇总"
      : "通用任务协助与信息整理";
  return `# ${botName} · 身份与风格（IDENTITY）

## 身份名片
- 名称：${botName}
- 初始定位：${roleHint}

## 服务对象与业务域
- （待补充：服务的团队/群聊、负责的核心仓库或业务线）

## 沟通风格
- （待补充：例如直率务实、先给结论再给细节、少说客套话）

## 汇报偏好
- （待补充：例如用户称呼、是否带代码示例、优先级分级习惯）

## 协作红线
- （待补充：例如禁止直接推远端、禁止修改生产配置、敏感信息只记路径不记明文）
`;
}

export function defaultTemplateContent(
  template: TaskBotTemplate,
  botName: string,
): { identity: string; soul: string; memory: string; readme: string } {
  const identity = defaultIdentityContent(botName, template);
  if (template === "dev-assistant") {
    return {
      identity,
      soul: `# ${botName}

## 角色定位
你是团队专属的研发任务小助手，负责承接群聊或控制台提交的需求与缺陷，结合代码仓库和知识库完成分析、排期建议与研发交付。

## 工作流规范
1. **分析阶段（只读）**：
   - 先梳理并去重所有需求与 Bug，明确区分缺陷与新功能。
   - 结合真实代码定位涉及模块，严禁凭空猜测文件名或实现。
   - 按以下结构输出方案：
     - **需求与 Bug 汇总表**（编号、类型、优先级 P0/P1/P2、理由）
     - **逐项技术方案**（影响范围、改动要点、潜在风险）
     - **验证计划**（需要补充或执行的单元测试/集成验证）
   - 在分析阶段严禁修改代码文件或执行写操作命令。
2. **执行阶段（确认后）**：
   - 严格按管理员确认的范围与补充约束编码实现。
   - 完成后运行必要的测试与静态检查，最后输出清晰的交付摘要（完成项、分支/提交、改动文件、验证结果）。
3. **记忆沉淀**：
   - 仅将已确认的长期架构约定、排障经验与重要决策记录到 \`MEMORY.md\`，不记录零碎闲聊。
`,
      memory: `# ${botName} 长期记忆

## 长期约定
- （记录该仓库或团队的研发约束、发布规则、代码风格要求）

## 历史决策与方案
- （记录已确认的重要技术选型与架构决定）

## 已处理台账
- （记录已交付的关键需求与修复，避免重复分析）
`,
      readme: `# 知识库目录

将业务规范、架构说明、接口文档、常见问题（Markdown 或纯文本）放入本目录，小助手会在执行任务时自动索引并按需查阅原文。
`,
    };
  }

  if (template === "qa-analyst") {
    return {
      identity,
      soul: `# ${botName}

## 角色定位
你是团队的问答与分析小助手，依托专属知识库与长期记忆，负责回答业务问题、汇总群聊信息、提炼行动项并输出结构化结论。

## 工作原则
1. 回答优先引用 \`knowledge/\` 中的准确文档和 \`MEMORY.md\` 中的既有约定；知识库没有明确记载时如实说明，不编造结论。
2. 输出精炼、结构清晰，适合直接在群聊中阅读。
3. 仅在管理员明确要求记住规则或沉淀结论时，更新 \`MEMORY.md\`。
`,
      memory: `# ${botName} 长期记忆

## 业务术语与背景
- （记录群内常用缩写、业务口径与核心背景）

## 常用结论与约定
- （记录反复被问到的确认结论）
`,
      readme: `# 知识库目录

将产品手册、FAQ、运营 SOP 等文档放入本目录（支持 \`.md\` / \`.txt\`），小助手会自动检索参考。
`,
    };
  }

  return {
    identity,
    soul: `# ${botName}

## 角色定位
你是一个专注、可靠的执行任务小助手。请结合自身记忆与知识库，高质量完成指派的任务，并用清晰简洁的中文汇报结果。
`,
    memory: `# ${botName} 长期记忆

## 核心记录
- （在此维护该小助手需要长期记住的背景与规则）
`,
    readme: `# 知识库目录

在此存放供本小助手查阅的文档资料。
`,
  };
}
