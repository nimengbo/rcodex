import type { AgySessionUsage } from "../agy-session-usage.js";
import type { InputRequest } from "../input-request.js";
import type { MessageDeliverableRef } from "../office/office-types.js";
import type { TaskBotAvatarConfig, TaskBotLiveStep, TaskBotSkillBinding } from "../taskbot-types.js";
import type { PlanSnapshot } from "../protocol.js";
import type { SessionAttachment, SessionProvider } from "../session.js";
import type { BotTurnUsage } from "../session/bot-turn-usage.js";

export type { BotTurnUsage };

/** 研发群的容量、并发与性能边界常量，防止大消息流或过度并发拖垮 Gateway。 */
export const BOTGROUP_MAX_GROUPS = 200;
export const BOTGROUP_MAX_MEMBERS = 32;
export const BOTGROUP_MAX_MESSAGE_BYTES = 128 * 1024;
export const BOTGROUP_MAX_SEGMENT_LINES = 2_000;
export const BOTGROUP_MAX_SEGMENT_BYTES = 8 * 1024 * 1024;
export const BOTGROUP_MAX_INPUT_BYTES = 256 * 1024;
export const BOTGROUP_MAX_SUMMARY_BYTES = 8 * 1024;
export const BOTGROUP_MAX_MENTIONS_PER_TURN = 6;
export const BOTGROUP_DEFAULT_AUTONOMOUS_HOPS = 50;
export const BOTGROUP_MAX_AUTONOMOUS_HOPS = 200;
export const BOTGROUP_MAX_DELEGATES_PER_TURN = 5;
export const BOTGROUP_COALESCE_MAX_ITEMS = 4;
export const BOTGROUP_COALESCE_MAX_TASK_CHARS = 6_000;
export const BOTGROUP_COALESCE_WINDOW_MS = 1_000;
export const BOTGROUP_COALESCE_MAX_WINDOW_MS = 3_000;
export const BOTGROUP_MAX_GUIDELINES_CHARS = 6_000;
export const BOTGROUP_MAX_DELIVERY_BATCH = 8;
export const BOTGROUP_PINGPONG_LIMIT = 10;
export const BOTGROUP_DEFAULT_PINGPONG_LIMIT = BOTGROUP_PINGPONG_LIMIT;
export const BOTGROUP_MAX_PINGPONG_LIMIT = 50;
export const BOTGROUP_DEFAULT_PER_BOT_CONCURRENCY = 3;
export const BOTGROUP_DEFAULT_GLOBAL_CONCURRENCY = 8;
export const BOTGROUP_MIN_PER_BOT_CONCURRENCY = 1;
export const BOTGROUP_MAX_PER_BOT_CONCURRENCY = 32;
export const BOTGROUP_MIN_GLOBAL_CONCURRENCY = 1;
export const BOTGROUP_MAX_GLOBAL_CONCURRENCY = 64;
export const BOTGROUP_MEMBER_SESSION_MAX_TURNS = 200;
export const BOTGROUP_MEMBER_SESSION_HISTORY_MAX = 200;
export const BOTGROUP_SESSION_LIST_DEFAULT_LIMIT = 50;
export const BOTGROUP_SESSION_LIST_MAX_LIMIT = 200;
export const BOTGROUP_SESSION_EVENT_DEFAULT_LIMIT = 200;
export const BOTGROUP_SESSION_EVENT_MAX_LIMIT = 500;
export const BOTGROUP_SESSION_EVENT_MAX_BYTES = 120 * 1024;
export const BOTGROUP_INITIAL_MESSAGES_CHAR_BUDGET = 4_000;
export const BOTGROUP_INITIAL_RECENT_COUNT = 4;
export const BOTGROUP_INITIAL_RECENT_MSG_MAX_CHARS = 600;
export const BOTGROUP_INITIAL_OLDER_MSG_MAX_CHARS = 150;
export const BOTGROUP_INITIAL_ROLLING_SUMMARY_MAX_CHARS = 1_200;
export const BOTGROUP_HANDOVER_CAPSULE_MAX_CHARS = 600;
export const BOTGROUP_REBUILD_DETAIL_MAX_CHARS = 120;
export const BOTGROUP_DEFAULT_PAGE_LIMIT = 50;
export const BOTGROUP_MAX_PAGE_LIMIT = 200;
export const BOTGROUP_MAX_PENDING_ASKS = 100;

export type BotGroupAskUserStatus = "pending" | "resolved" | "dismissed";

export function parseBotGroupAskUserStatus(raw: unknown): BotGroupAskUserStatus | undefined {
  if (raw === "pending" || raw === "resolved" || raw === "dismissed") {
    return raw;
  }
  return undefined;
}

export interface BotGroupPendingAskItem {
  review?:BotGroupMessageMeta["review"];
  messageId: string;
  seq: number;
  botId: string;
  senderName: string;
  question: string;
  options?: string[];
  createdAt: string;
}

export interface BotGroupAskChangeItem {
  messageId: string;
  seq: number;
  askUserStatus: BotGroupAskUserStatus;
  askResolvedBySeq?: number;
  askResolvedReply?: string;
  askResolvedAt?: string;
}

export interface BotGroupAskUpdatedPayload {
  changes: BotGroupAskChangeItem[];
  pendingAsk: boolean;
  pendingAskCount: number;
  pendingAskQuestion?: string;
  pendingAsks: BotGroupPendingAskItem[];
}

/** 仅用于输入/老配置只读迁移适配的旧版 5 枚举角色定义（新数据模型已彻底退役）。 */
export const LEGACY_BOTGROUP_ROLES = ["lead", "dev", "ops", "reviewer", "specialist"] as const;
export type LegacyBotGroupRole = (typeof LEGACY_BOTGROUP_ROLES)[number];

/** 协作群成员细粒度权限能力键（唯一权限真源，显式 [] 代表零授权）。 */
export const BOTGROUP_CAPABILITIES = [
  "code.write",
  "code.review",
  "test.execute",
  "artifact.write",
  "git.commit_local",
  "git.push_feature",
  "pr.create",
  "deploy.verify",
  "deploy.production",
  "orchestrate.delegate",
  "approval.request",
] as const;
export type BotGroupCapability = (typeof BOTGROUP_CAPABILITIES)[number];

/** 标准能力预设（均不含高危远端/生产权限）。 */
export const DEFAULT_LEAD_CAPABILITIES: readonly BotGroupCapability[] = [
  "code.review",
  "artifact.write",
  "deploy.verify",
  "orchestrate.delegate",
  "approval.request",
];

export const DEFAULT_COLLABORATOR_CAPABILITIES: readonly BotGroupCapability[] = [
  "artifact.write",
  "orchestrate.delegate",
  "approval.request",
];

export const DEFAULT_WRITABLE_CAPABILITIES: readonly BotGroupCapability[] = [
  "code.write",
  "code.review",
  "test.execute",
  "artifact.write",
  "git.commit_local",
  "orchestrate.delegate",
  "approval.request",
];

/** canWriteFiles 从 false 切到 true 时增量补齐的能力（严禁自动授予 push/pr/deploy.production）。 */
export const WRITABLE_TOGGLE_ADD_CAPS: readonly BotGroupCapability[] = [
  "code.write",
  "git.commit_local",
  "test.execute",
];

/** canWriteFiles 从 true 切到 false 时精确回收的能力。 */
export const WRITABLE_TOGGLE_REMOVE_CAPS: readonly BotGroupCapability[] = [
  "code.write",
  "git.commit_local",
];

export const BOTGROUP_CAPABILITY_POLICY_MODES = ["shadow", "enforced"] as const;
export type BotGroupCapabilityPolicyMode = (typeof BOTGROUP_CAPABILITY_POLICY_MODES)[number];

const VALID_CAPABILITY_SET = new Set<string>(BOTGROUP_CAPABILITIES);
const LEGACY_ROLE_SET = new Set<string>(LEGACY_BOTGROUP_ROLES);
const MAX_MEMBER_SPECIALTIES = 16;
const MAX_MEMBER_RESOURCE_SCOPES = 32;

export function hasWriteFilesCapability(
  capabilities: readonly BotGroupCapability[] | undefined,
): boolean {
  return Boolean(capabilities?.includes("code.write"));
}

export function defaultCapabilitiesForMember(
  isLead: boolean,
  canWriteFiles: boolean,
): BotGroupCapability[] {
  if (canWriteFiles) return [...DEFAULT_WRITABLE_CAPABILITIES];
  return isLead ? [...DEFAULT_LEAD_CAPABILITIES] : [...DEFAULT_COLLABORATOR_CAPABILITIES];
}

export function applyCanWriteFilesToggle(
  baseCapabilities: readonly BotGroupCapability[],
  canWriteFiles: boolean,
): BotGroupCapability[] {
  if (canWriteFiles) {
    const merged = new Set<BotGroupCapability>(baseCapabilities);
    for (const cap of WRITABLE_TOGGLE_ADD_CAPS) {
      merged.add(cap);
    }
    return Array.from(merged);
  }
  const removeSet = new Set<BotGroupCapability>(WRITABLE_TOGGLE_REMOVE_CAPS);
  return baseCapabilities.filter((cap) => !removeSet.has(cap));
}

/** 仅用于输入/老文件只读迁移适配：解析旧版 5 枚举角色。 */
export function parseLegacyBotGroupRole(
  value: unknown,
  strict = false,
): LegacyBotGroupRole | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (LEGACY_ROLE_SET.has(normalized)) {
      return normalized as LegacyBotGroupRole;
    }
  }
  if (strict) {
    throw new BotGroupValidationError(
      `不支持的群成员角色: ${String(value)}`,
      "botgroup_invalid_role",
      400,
    );
  }
  return undefined;
}

/** 旧版 5 枚举角色一次性无损迁移表（仅当 capabilities === undefined 时生效）。 */
export function migrateLegacyRoleToCapabilities(role: LegacyBotGroupRole): BotGroupCapability[] {
  switch (role) {
    case "lead":
      return [...DEFAULT_LEAD_CAPABILITIES];
    case "dev":
      return [...DEFAULT_WRITABLE_CAPABILITIES];
    case "ops":
      return [...DEFAULT_WRITABLE_CAPABILITIES, "deploy.verify"];
    case "reviewer":
      return ["code.review", "artifact.write", "orchestrate.delegate", "approval.request"];
    case "specialist":
      return [...DEFAULT_COLLABORATOR_CAPABILITIES];
  }
}

export function parseBotGroupCapabilityPolicyMode(
  value: unknown,
  fallback: BotGroupCapabilityPolicyMode = "enforced",
): BotGroupCapabilityPolicyMode {
  if (value === undefined) return fallback;
  if (typeof value !== "string") {
    throw new BotGroupValidationError(
      "capabilityPolicyMode 仅支持 shadow 或 enforced",
      "botgroup_invalid_capability_policy_mode",
      400,
    );
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === "shadow" || normalized === "enforced") {
    return normalized;
  }
  throw new BotGroupValidationError(
    "capabilityPolicyMode 仅支持 shadow 或 enforced",
    "botgroup_invalid_capability_policy_mode",
    400,
  );
}

/** 归一化成员能力清单：保留 undefined（老配置缺省推导）与 []（显式零授权）语义差异。 */
export function normalizeBotGroupCapabilities(
  raw: unknown,
  strict = false,
): BotGroupCapability[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    if (strict) {
      throw new BotGroupValidationError(
        "成员 capabilities 必须是字符串数组",
        "botgroup_invalid_capabilities",
        400,
      );
    }
    return undefined;
  }
  const seen = new Set<BotGroupCapability>();
  for (const item of raw) {
    if (typeof item !== "string") {
      if (strict) {
        throw new BotGroupValidationError(
          `不支持的能力键: ${String(item)}`,
          "botgroup_invalid_capabilities",
          400,
        );
      }
      continue;
    }
    const trimmed = item.trim();
    if (!VALID_CAPABILITY_SET.has(trimmed)) {
      if (strict) {
        throw new BotGroupValidationError(
          `不支持的能力键: ${trimmed}`,
          "botgroup_invalid_capabilities",
          400,
        );
      }
      continue;
    }
    seen.add(trimmed as BotGroupCapability);
  }
  return Array.from(seen);
}

export function normalizeBotGroupStringList(
  raw: unknown,
  maxItems: number,
  maxLen: number,
): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (!trimmed) continue;
    seen.add(trimmed);
    if (seen.size >= maxItems) break;
  }
  return seen.size > 0 ? Array.from(seen) : undefined;
}

export function parseBotGroupPolicyVersion(
  value: unknown,
  strict = false,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isInteger(value) && value >= 1) {
    return value;
  }
  if (strict) {
    throw new BotGroupValidationError(
      "成员 policyVersion 必须是大于等于 1 的整数",
      "botgroup_invalid_policy_version",
      400,
    );
  }
  return undefined;
}

export function normalizeBotGroupSpecialties(
  raw: unknown,
  strict = false,
): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    if (strict) {
      throw new BotGroupValidationError(
        "成员 specialties 必须是字符串数组",
        "botgroup_invalid_specialties",
        400,
      );
    }
    return undefined;
  }
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      if (strict) {
        throw new BotGroupValidationError(
          "成员 specialties 必须仅包含字符串",
          "botgroup_invalid_specialties",
          400,
        );
      }
      continue;
    }
    const trimmed = item.trim().slice(0, 64);
    if (!trimmed) continue;
    seen.add(trimmed);
    if (seen.size >= MAX_MEMBER_SPECIALTIES) break;
  }
  return seen.size > 0 ? Array.from(seen) : undefined;
}

/**
 * 归一化受限资源作用域：
 * - 保留 undefined（未配置作用域）与 []（显式空作用域，拒绝所有范围操作）的语义差异；
 * - strict 模式下超过数量上限（32 条）或单条超长（200 字符）必须直接抛校验错，禁止静默截断丢失限制维度。
 */
export function normalizeBotGroupResourceScopes(
  raw: unknown,
  strict = false,
): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    if (strict) {
      throw new BotGroupValidationError(
        "成员 resourceScopes 必须是字符串数组",
        "botgroup_invalid_resource_scopes",
        400,
      );
    }
    return undefined;
  }
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      if (strict) {
        throw new BotGroupValidationError(
          "成员 resourceScopes 必须仅包含非空字符串",
          "botgroup_invalid_resource_scopes",
          400,
        );
      }
      continue;
    }
    const rawTrimmed = item.trim();
    if (!rawTrimmed) {
      if (strict) {
        throw new BotGroupValidationError(
          "成员 resourceScopes 不允许包含空字符串",
          "botgroup_invalid_resource_scopes",
          400,
        );
      }
      continue;
    }
    if (rawTrimmed.length > 200) {
      if (strict) {
        throw new BotGroupValidationError(
          "成员 resourceScopes 单条规则长度不能超过 200 字符",
          "botgroup_invalid_resource_scopes",
          400,
        );
      }
    }
    const normalized = rawTrimmed.slice(0, 200);
    if (!seen.has(normalized) && seen.size >= MAX_MEMBER_RESOURCE_SCOPES) {
      if (strict) {
        throw new BotGroupValidationError(
          `成员 resourceScopes 规则数量不能超过 ${MAX_MEMBER_RESOURCE_SCOPES} 条`,
          "botgroup_invalid_resource_scopes",
          400,
        );
      }
      break;
    }
    seen.add(normalized);
  }
  return Array.from(seen);
}

export const BOTGROUP_WORKTREE_MODES = ["isolated", "direct"] as const;
export type BotGroupWorktreeMode = (typeof BOTGROUP_WORKTREE_MODES)[number];

/** 协作群工作区模式：git_repo（默认，按代码仓运行）或 office_doc_only（无 Git 仓、免 worktree 办公产物模式）。 */
export const BOTGROUP_WORKSPACE_MODES = ["git_repo", "office_doc_only"] as const;
export type BotGroupWorkspaceMode = (typeof BOTGROUP_WORKSPACE_MODES)[number];

export function parseBotGroupWorkspaceMode(
  value: unknown,
  fallback: BotGroupWorkspaceMode = "git_repo",
): BotGroupWorkspaceMode {
  if (value === undefined || value === null || value === "") return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === "git_repo" || normalized === "office_doc_only") {
    return normalized;
  }
  throw new BotGroupValidationError(
    "workspaceMode 仅支持 git_repo 或 office_doc_only",
    "botgroup_invalid_workspace_mode",
    400,
  );
}

export function parseBotGroupWorktreeMode(
  value: unknown,
  fallback: BotGroupWorktreeMode = "isolated",
): BotGroupWorktreeMode {
  if (value === undefined || value === null || value === "") return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === "isolated" || normalized === "direct") {
    return normalized;
  }
  throw new BotGroupValidationError(
    "worktreeMode 仅支持 isolated 或 direct",
    "botgroup_invalid_worktree_mode",
    400,
  );
}

export const BOTGROUP_MESSAGE_KINDS = [
  "chat",
  "stage_event",
  "bot_progress",
] as const;
export type BotGroupMessageKind = (typeof BOTGROUP_MESSAGE_KINDS)[number];

/** 判断群消息是否属于过程性播报（实时上屏但不入模型上下文、不触发路由或覆盖群摘要）。 */
export function isBotGroupProgressMessage(
  msg: Pick<BotGroupMessage, "kind" | "meta">,
): boolean {
  return msg.kind === "bot_progress" || (msg.kind === "stage_event" && msg.meta?.progress === true);
}

export class BotGroupValidationError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(
    message: string, code = "botgroup_invalid_request", statusCode = 400,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "BotGroupValidationError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface BotGroupMemberBinding {
  botId: string;
  /** 是否为唯一群负责人（全群有且仅有 1 名成员为 true）。 */
  isLead: boolean;
  handle: string;
  focus: string;
  /** 职能专长标签（展示/路由参考，不可用于扩权）。 */
  specialties?: string[];
  /**
   * 显式权限能力集（唯一权限真源，[] 表示显式零授权）。
   * 注意：全量更新成员时未传 capabilities 与 canWriteFiles 会保留既有授权（兼容旧客户端防扩权）。
   */
  capabilities: BotGroupCapability[];
  /** 受限资源作用域（如分支前缀或目录范围）。 */
  resourceScopes?: string[];
  /** 策略版本号（大于等于 1 的整数）。 */
  policyVersion?: number;
}

export interface BotGroupMemberPublicView extends BotGroupMemberBinding {
  /** 只读派生字段：等价于 capabilities.includes("code.write")。 */
  canWriteFiles: boolean;
  name: string;
  description: string;
  avatar?: TaskBotAvatarConfig;
  skills?: TaskBotSkillBinding[];
  provider?: SessionProvider;
  providerConfigId?: string;
  model?: string;
  /** 当前绑定会话正在使用的实际模型（仅当成员存在有效绑定会话时返回）。 */
  activeSessionModel?: string;
  /** 当前绑定会话正在使用的实际 Provider。 */
  activeSessionProvider?: SessionProvider;
  /** 智能体当前已配置的模型。 */
  configuredModel?: string;
  /** 智能体当前已配置的 Provider。 */
  configuredProvider?: SessionProvider;
  /** 当前绑定会话的实际模型/Provider 与智能体当前配置是否不一致。 */
  modelMismatch?: boolean;
  /** 当前成员实时生效的推理强度档位（已按显式配置或模型默认档位解析，无档位概念时不返回）。 */
  reasoningEffort?: string;
  canSteer?: boolean;
  /** 仅当灰度开关与白名单命中且成员为 antigravity 时返回 true（默认缺省）。 */
  agyNativeAppend?: boolean;
  available: boolean;
  unavailableReason?: string;
}

/** 跨重启稳定的持久化任务主键为 `${groupId}:${rootSeq}` */
export type BotGroupTaskId = `${string}:${number}`;

export type BotGroupTaskOrigin = "human" | "schedule" | "dispatch" | "deploy_verify";

export interface BotGroupTaskIdentity {
  /** 持久主键 `${groupId}:${rootSeq}` */
  taskId: BotGroupTaskId;
  groupId: string;
  /** 发起本任务的根消息序号（用户消息 / 定时触发消息 / 投放首条消息 / 部署回执消息） */
  rootSeq: number;
  origin: BotGroupTaskOrigin;
  /** 定时任务单次执行 ID（仅 origin === "schedule"） */
  scheduleRunId?: string;
  /** 单聊/跨群投放 ID（仅 origin === "dispatch"） */
  dispatchId?: string;
  /** 部署交接 ID（仅 origin === "deploy_verify"） */
  deployHandoffId?: string;
}

/** 缺省值只在运行时解析，避免保存群配置时固化应急降级。 */
export function resolveTaskIsolationMode(group: Pick<BotGroupConfig, "orchestration">) {
  const explicit = group.orchestration.taskIsolationMode;
  if (explicit) return explicit;
  const mode = process.env.GATEWAY_BOTGROUP_TASK_ISOLATION_MODE;
  return mode === "legacy" || mode === "shadow" ? mode : "enforced";
}

export interface BotGroupOrchestrationConfig {
  taskIsolationMode?: "legacy" | "shadow" | "enforced";
  /** 是否启用按职能自主找人协作（默认 true，成员可通过显式交棒原语唤醒其他职能成员）。 */
  autonomousEnabled?: boolean;
  /** 单次用户消息触发的自主协作最大接力跳数（默认 12，防止异常死循环空转）。 */
  maxAutonomousHops?: number;
  /** 单链内同一对成员允许连续往复交接的最大轮数（默认 5，合法范围 1~20，用于防乒乓空转）。 */
  maxPingPongRounds?: number;
  /** 可选的自然语言团队协作约定，注入所有成员上下文指导自主分工。 */
  guidelines?: string;
  autoRouteProviderConfigId?: string;
  autoRouteModel?: string;
  autoRouteReasoningEffort?: string;
}

export interface BotGroupHandoffRecord {
  botId: string;
  handle: string;
  name: string;
  task: string;
}

/** 管理员不带 @ 发消息后，群成员按职能主动认领该消息的拟人化记录。 */
export interface BotGroupClaimRecord {
  botId: string;
  handle: string;
  name: string;
  /** 面向管理员的第一人称自然接单语（视觉上作弱化副文案展示）。 */
  note: string;
}

/** 全局群聊编排设置（由系统设置页维护，所有群默认继承，单群可选覆盖）。 */
export interface BotGroupGlobalSettings {
  autoRouteProviderConfigId?: string;
  autoRouteModel?: string;
  autoRouteReasoningEffort?: string;
  /** 同一 botId 跨不同群聊允许同时执行的回合数。 */
  maxPerBotConcurrency?: number;
  /** 所有群聊与成员合计允许同时执行的回合数。 */
  maxGlobalConcurrency?: number;
  updatedAt?: string;
}

export interface UpdateBotGroupGlobalSettingsInput {
  autoRouteProviderConfigId?: string | null;
  autoRouteModel?: string | null;
  autoRouteReasoningEffort?: string | null;
  maxPerBotConcurrency?: number | null;
  maxGlobalConcurrency?: number | null;
}

export const BOTGROUP_SESSION_REBUILD_REASONS = [
  "initial",
  "continue_failed",
  "max_turns",
  "turn_limit_exceeded",
  "bootstrap_changed",
  "provider_changed",
  "workspace_changed",
  "session_missing",
  "manual_reset",
] as const;
export type BotGroupSessionRebuildReason = (typeof BOTGROUP_SESSION_REBUILD_REASONS)[number];

/** 零成本规则提取的成员工作现场胶囊，仅在非手动重置重建时注入新会话首轮。 */
export interface BotGroupHandoverCapsule {
  updatedAt: string;
  workspaceBranch?: string;
  headCommit?: string;
  recentFiles: string[];
  lastReplySummary: string;
}

/**
 * 持久化记录群内每位成员绑定的原生会话，用于多轮协作时通过 continueSession 复用 Prompt Cache 与代码上下文。
 */
export interface BotGroupMemberSessionBinding extends AgySessionUsage {
  botId: string;
  sessionId: string;
  provider: SessionProvider;
  providerConfigId?: string;
  model?: string;
  workspacePath?: string;
  /** 硬引导上下文摘要（仅包含影响权限/模型/工作区/核心人设/工具能力的字段），变化时才重建会话。 */
  bootstrapHash: string;
  /** 软配置摘要（群名/简介/名录/协作约定/个人记忆/知识库索引），变化时不重建会话，仅追加精简增量提示。 */
  softConfigHash?: string;
  /** 该成员上次回合结束时已消费到的群消息最大 seq，下轮仅投递增量消息。 */
  lastSeenSeq: number;
  /** 当轮已被实时 steer 引导消化掉的消息 seq 列表，防止下轮 delta 续聊重复投递。 */
  steeredSeqs?: number[];
  /** 本会话最近一次已注入的 L0 Repo Map 提交锚点，续聊且提交未变时跳过重复注入。 */
  lastInjectedRepoMapCommit?: string;
  /** 已在该底层会话上连续执行的回合数，用于防超长会话上下文膨胀。 */
  turnCount: number;
  rebuildReason?: BotGroupSessionRebuildReason;
  rebuildDetail?: string;
  handoverCapsule?: BotGroupHandoverCapsule;
  handoverCapsuleChars?: number;
  updatedAt: string;
}

/**
 * 持久化在群目录 member-session-history.json 的成员会话历史索引条目，
 * 按 sessionId 去重并限制上限，供群内「会话集合」审计接口 O(1) 读取。
 */
export interface BotGroupTurnMetrics {
  firstRequestInputTokens?: number;
  firstRequestCachedTokens?: number;
  firstRequestCacheHitRate?: number;
}

export interface BotGroupSessionHistoryRecord extends BotGroupTurnMetrics {
  sessionId: string;
  botId: string;
  botName?: string;
  botHandle?: string;
  botIsLead?: boolean;
  provider: SessionProvider;
  providerConfigId?: string;
  model?: string;
  workspacePath?: string;
  turnCount: number;
  promptChars?: number;
  estimatedPromptTokens?: number;
  usage?: BotGroupMessageUsage;
  rebuildReason?: BotGroupSessionRebuildReason;
  rebuildDetail?: string;
  handoverCapsuleChars?: number;
  startedAt?: string;
  updatedAt: string;
}

export type BotGroupMemberSessionHistoryEntry = BotGroupSessionHistoryRecord;

export type BotGroupSessionStatus =
  | "queued"
  | "starting"
  | "running"
  | "waiting_approval"
  | "waiting_input"
  | "completed"
  | "failed"
  | "cancelled"
  | "unknown";

export interface BotGroupTurnCachePoint {
  turn: number;
  inputTokens: number;
  cachedInputTokens: number;
  hitRate: number;
  at?: string;
}

export interface BotGroupSessionSummary extends BotGroupTurnMetrics {
  sessionId: string;
  botId: string;
  botName: string;
  botHandle: string;
  botIsLead?: boolean;
  provider?: SessionProvider;
  model?: string;
  activeSessionModel?: string;
  activeSessionProvider?: SessionProvider;
  configuredModel?: string;
  configuredProvider?: SessionProvider;
  modelMismatch?: boolean;
  status: BotGroupSessionStatus;
  isCurrentBinding: boolean;
  isPendingSession?: boolean;
  turnCount: number;
  queuedTaskCount?: number;
  eventCount?: number;
  promptChars?: number;
  estimatedPromptTokens?: number;
  usage?: BotGroupMessageUsage;
  cacheHitRate?: number;
  rebuildReason?: BotGroupSessionRebuildReason;
  rebuildDetail?: string;
  handoverCapsuleChars?: number;
  startedAt?: string;
  updatedAt: string;
}

export interface BotGroupSessionAuditSummary extends BotGroupTurnMetrics {
  turnCount: number;
  totalPromptChars: number;
  estimatedPromptTokens: number;
  memoryBlocksCount: number;
  memoryChars: number;
  toolCallCount: number;
  truncated: boolean;
  cacheHitRate?: number;
  turnCacheTrend?: BotGroupTurnCachePoint[];
}

export interface BotGroupConfig {
  id: string;
  name: string;
  description: string;
  workspacePath?: string;
  /** 协作群工作区模式：git_repo（默认）或 office_doc_only（跳过 Git 与 worktree 校验，仅使用办公产物目录）。 */
  workspaceMode?: BotGroupWorkspaceMode;
  /** 代码仓工作区隔离策略：isolated（默认，按群共享独立 Git worktree）或 direct（直接操作绑定目录）。 */
  worktreeMode?: BotGroupWorktreeMode;
  enabled: boolean;
  /** 若该协作群源自组织蓝图模板库，则记录来源蓝图 ID。 */
  sourceBlueprintId?: string;
  /** 协作群只读资料袋绑定（仅存 lfd_xxx ID，严禁赋给 Agent 可写 workspacePath）。 */
  boundLocalFolderId?: string;
  /** 创建该群时快照固化的独立托管数据根目录（为空时回退 Gateway 默认 dataDir）。 */
  managedDataRoot?: string;
  /** 群成员权限策略模式：运行时统一以显式 capabilities 生效（兼容读历史 shadow，新落盘仅存 enforced 或省略）。 */
  capabilityPolicyMode?: BotGroupCapabilityPolicyMode;
  members: BotGroupMemberBinding[];
  orchestration: BotGroupOrchestrationConfig;
  createdAt: string;
  updatedAt: string;
}

export interface BotGroupWorktreePublicView {
  mode: BotGroupWorktreeMode;
  active: boolean;
  path?: string;
  branch?: string;
}

export interface BotGroupScheduleSummary {
  totalCount: number;
  activeCount: number;
  runningCount: number;
  nextRunAt?: string;
}

export const BOTGROUP_MAX_PAUSE_EXTENSIONS = 3;
export const BOTGROUP_PAUSE_EXTENSION_MAX_HOPS = 20;
export const BOTGROUP_PAUSE_EXTENSION_MAX_PINGPONG = 5;

export type BotGroupPauseReason =
  | "hop_limit"
  | "pingpong_limit"
  | "awaiting_confirmation"
  | "interrupted_recovery"
  | "all_passed";

export interface BotGroupPauseState {
  /** 唯一暂停实例 ID（如 `pause_<seq>_<reason>`），用于一键继续幂等核销与前端本地收起绑定。 */
  id: string;
  reason: BotGroupPauseReason;
  /** 面向用户的人话摘要（≤80 字，严禁研发调度词）。 */
  summary: string;
  taskRootSeq?: number;
  taskId?: string;
  waveKey?: string;
  /** 触发停摆的关联群消息 seq。 */
  sourceSeq?: number;
  /** 本连续任务已触发的一键顺延次数（仅 hop_limit / pingpong_limit 递增）。 */
  extensionCount?: number;
  /** 是否允许一键继续推进（all_passed 或超过最大顺延次数时为 false）。 */
  canContinue: boolean;
  /** ISO 时间戳。 */
  pausedAt: string;
}

export interface BotGroupPublicView extends Omit<BotGroupConfig, "members"> {
  members: BotGroupMemberPublicView[];
  stats: {
    messageCount: number;
    latestSeq: number;
    /** 最新一条有效群消息的单行缩略文案（≤120 字，剥离 Markdown 标记）。 */
    lastMessagePreview?: string;
    lastMessageSenderName?: string;
    lastMessageAt?: string;
    /** 当前活跃成员数（兼容旧客户端），含执行、审批与排队。 */
    activeWorkerCount?: number;
    activeWorkerSummary?: string;
    taskStatus?: "running" | "waiting" | "completed" | "failed" | "idle";
    runningWorkerCount?: number;
    queuedWorkerCount?: number;
    /** 当前群内处于等待人工审批的高危操作数量。 */
    pendingApprovalCount?: number;
    /** 当前群内处于等待运行时提问回答的数量（独立于回合后 ask_user）。 */
    pendingInputCount?: number;
    /** 当前是否存在尚未被管理员回复的待拍板 askUser 问询。 */
    pendingAsk: boolean;
    /** 最近一条待拍板 askUser 的精简问题文案（单行、去换行并截断）。 */
    pendingAskQuestion?: string;
    /** 当前群内未决待拍板 askUser 数量（与 pendingAsks.length 严格一致）。 */
    pendingAskCount: number;
    /** 当前群内按 seq 升序排列的未决待拍板条目列表（有界上限 BOTGROUP_MAX_PENDING_ASKS）。 */
    pendingAsks: BotGroupPendingAskItem[];
    /** 当前群停摆/等待人工确认状态（与运行中/待拍板卡互斥；无停摆时为 undefined）。 */
    pauseState?: BotGroupPauseState | null;
  };
  /** 关联到本群的定时任务运行与调度摘要。 */
  scheduleSummary?: BotGroupScheduleSummary;
  /** 绑定代码仓时的群共享隔离 worktree 当前状态。 */
  worktree?: BotGroupWorktreePublicView;
  /** 当 Lead 与 Dev 使用同一模型时给出友好提示，便于用户优化模型异构性。 */
  diversityHint?: string;
}

export type BotGroupMessageUsage = BotTurnUsage;

export interface BotGroupDispatchedFromMeta {
  autoCallback?: boolean;
  wakeSourceBot?: boolean;
  sourceBotId: string;
  sourceBotName: string;
  sourceThreadId: string;
  sourceMessageId?: string;
  dispatchId: string;
  /** 投递来源类型（默认 taskbot，兼容历史单聊投群）。 */
  sourceKind?: "taskbot" | "botgroup";
  /** 跨群转单时的源协作群 ID。 */
  sourceGroupId?: string;
  /** 跨群转单时的源协作群名称快照。 */
  sourceGroupName?: string;
  /** 跨群转单时的源消息序号。 */
  sourceMessageSeq?: number;
  /** 跨群转单提取的关联文件路径/交付物引用。 */
  artifactPaths?: string[];
  /** 跨群回传深度（硬上限 1，严禁链式回传死循环）。 */
  callbackDepth?: number;
}

export interface BotGroupCrossGroupCallbackMeta {
  dispatchId: string;
  targetGroupId: string;
  targetGroupName: string;
  rootMessageSeq: number;
  finalMessageSeq: number;
  finalSenderName: string;
  status: "completed" | "failed";
  callbackDepth: 1;
  artifacts?: Array<{ label: string; kind: "artifact" | "attachment"; path?: string; url?: string }>;
  truncated?: boolean;
  sourceMessageSeq?: number;
}

export interface BotGroupTransferRequest {
  targetGroupId: string;
  sourceSeq?: number;
  content: string;
  mentions?: string[];
  autoCallback?: boolean;
  includeArtifacts?: boolean;
  clientTransferId?: string;
}

export interface BotGroupTransferResponse {
  ok: true;
  dispatchId: string;
  targetGroupId: string;
  targetGroupName: string;
  targetMessageSeq: number;
  routedBotIds: string[];
  autoCallback: boolean;
  idempotent?: boolean;
}

export interface BotGroupPendingAsksInboxItem {
  review?:BotGroupMessageMeta["review"];
  groupId: string;
  groupName: string;
  askId: string;
  seq: number;
  botId: string;
  senderName: string;
  question: string;
  options: string[];
  createdAt: string;
  waitingMs: number;
}

export interface BotGroupPendingAsksInboxResponse {
  ok: true;
  totalCount: number;
  groupCount: number;
  fetchedAt: string;
  items: BotGroupPendingAsksInboxItem[];
}

export interface BotGroupMessageMeta extends Record<string, unknown>, BotGroupTurnMetrics {
  /** 客户端发送编号随 HTTP、实时消息和历史透传，指纹由服务端生成。 */
  clientMessageId?: string;
  clientMessageFingerprint?: string;
  review?:{workId:string;revision:number;purpose:"final";enabled:boolean;options:import("./botgroup-work-review.js").ReviewOption[]};
  synthesisRecovery?: { taskId: BotGroupTaskId; waveKey: string; branchSeqs: number[] };
  /** 跨群转单回传摘要元信息（只写 system 摘要，不唤醒源群 Bot）。 */
  crossGroupCallback?: BotGroupCrossGroupCallbackMeta;
  /** 汇总或调度失败时保留的结构化原因明细（与 failureReason 错误码分离，便于看板与消息可读展示）。 */
  failureDetail?: string;
  /** 原始脱敏后的上游报错详情（公屏正文仅展示友好中文摘要）。 */
  rawFailureDetail?: string;
  /** 本轮是否在触发 session_turn_limit_exceeded 后经自动重建接续完成。 */
  turnLimitRecovered?: boolean;
  /** 本轮正文已正常发出但自动交棒被降级暂停时的原因码（如 botgroup_ledger_full）。 */
  dispatchPausedReason?: string;
  dispatchPausedDetail?: string;
  todoId?: string;
  todoMode?: BotGroupTodoAutoMode;
  todoDispatchSource?: "manual" | "auto";
  /** 本轮助手产出的权威结构化成品卡片引用（单条上限 10 条，零宿主机绝对路径）。 */
  deliverables?: MessageDeliverableRef[];
  deliverablesTruncated?: boolean;
  /** 与本轮实时预览配对，旧消息无此字段。 */
  liveTurnId?: string;
  taskId?: BotGroupTaskId;
  waveKey?: string;
}

export interface BotGroupMessage {
  seq: number;
  id: string;
  groupId: string;
  senderType: "user" | "bot" | "system";
  senderBotId?: string;
  senderName: string;
  senderIsLead?: boolean;
  senderModel?: string;
  /** 发言届时实际生效的推理强度档位快照（历史消息缺字段时保持 undefined）。 */
  senderReasoningEffort?: string;
  senderAvatar?: TaskBotAvatarConfig;
  kind: BotGroupMessageKind | string;
  mentions: string[];
  content: string;
  attachments?: SessionAttachment[];
  truncated?: boolean;
  /** 可选扩展元信息字典（正式回复可附带 `plan?: PlanSnapshot` 等结构化摘要）。 */
  meta?: BotGroupMessageMeta;
  createdAt: string;
}

export interface BotGroupPendingApproval {
  id: string;
  sessionId: string;
  summary: string;
  reason?: string;
  allowedDecisions?: string[];
  createdAt?: string;
}

export interface BotGroupLiveMemberActivity {
  turnId?: string;
  groupId: string;
  botId: string;
  botName: string;
  botAvatar?: TaskBotAvatarConfig;
  isLead?: boolean;
  model?: string;
  stage?: "chat";
  status: "queued" | "running" | "waiting_approval" | "waiting_input";
  /** 此条活动之外的待办数；活动本身排队时单独计为一项。 */
  queuedCount?: number;
  label: string;
  pendingApproval?: BotGroupPendingApproval;
  pendingInput?: InputRequest;
  steps?: TaskBotLiveStep[];
  plan?: PlanSnapshot;
  reasoning?: string;
  preview?: string;
  sessionId?: string;
  /** 底层运行时真实回合 ID（如 ACP active.id / session.activeTurnId）；与群活动键 turnId（activityKey）独立保留。 */
  runtimeTurnId?: string;
  /** 当前活动关联的持久化任务主键（供运行中追加等能力直接关联，可选增量字段）。 */
  taskId?: string;
  /** 当前活动关联的派发意图 ID（可选增量字段）。 */
  intentId?: string;
  /** 触发本轮执行的消息 seq 列表，用于前端将实时活动精确绑定到对应阶段的派发卡片。 */
  sourceMessageSeqs?: number[];
  startedAt?: string;
  updatedAt: string;
}

export interface BotGroupMessageSegmentMeta {
  fileName: string;
  minSeq: number;
  maxSeq: number;
  count: number;
}

export interface BotGroupMessageIndex {
  latestSeq: number;
  totalCount: number;
  rollingSummary: string;
  segments: BotGroupMessageSegmentMeta[];
  lastMessagePreview?: string;
  lastMessageSenderName?: string;
  lastMessageAt?: string;
  /** 当前尚未被管理员回复的待拍板状态与精简问题摘要（O(1) 增量维护）。 */
  pendingAsk?: boolean;
  pendingAskQuestion?: string;
  pendingAsks?: BotGroupPendingAskItem[];
  /** 当前群停摆/等待人工确认状态（O(1) 增量维护，重启不丢）。 */
  pauseState?: BotGroupPauseState | null;
  updatedAt: string;
}

export interface BotGroupTimelineResponse {
  group: BotGroupPublicView;
  messages: BotGroupMessage[];
  latestSeq: number;
  hasMore: boolean;
  hasMoreOlder: boolean;
  hasMoreNewer: boolean;
  targetFound?: boolean;
  liveActivities: BotGroupLiveMemberActivity[];
}

export interface BotGroupMemberInput {
  botId: string;
  isLead?: boolean;
  canWriteFiles?: boolean;
  /** 仅输入兼容旧客户端，归一化后不再落盘。 */
  role?: LegacyBotGroupRole | string;
  handle?: string;
  focus?: string;
  specialties?: string[];
  capabilities?: BotGroupCapability[];
  resourceScopes?: string[];
  policyVersion?: number;
}

export interface CreateBotGroupInput {
  id?: string;
  name: string;
  description?: string;
  workspacePath?: string;
  workspaceMode?: BotGroupWorkspaceMode;
  worktreeMode?: BotGroupWorktreeMode;
  boundLocalFolderId?: string | null;
  enabled?: boolean;
  /** 若从组织蓝图创建协作群，记录来源蓝图 ID。 */
  sourceBlueprintId?: string;
  capabilityPolicyMode?: BotGroupCapabilityPolicyMode;
  members: BotGroupMemberInput[];
  orchestration?: Partial<BotGroupOrchestrationConfig>;
}

export interface UpdateBotGroupInput {
  name?: string;
  description?: string;
  workspacePath?: string | null;
  workspaceMode?: BotGroupWorkspaceMode;
  worktreeMode?: BotGroupWorktreeMode;
  boundLocalFolderId?: string | null;
  enabled?: boolean;
  capabilityPolicyMode?: BotGroupCapabilityPolicyMode;
  members?: BotGroupMemberInput[];
  orchestration?: Partial<BotGroupOrchestrationConfig>;
}

export interface BotGroupLiveDeltaPayload {
  /** 权威配对键 = activityKey（与 live.turnId、message.meta.liveTurnId 一致） */
  turnId: string;
  botId: string;
  botName: string;
  botAvatar?: TaskBotAvatarConfig;
  isLead?: boolean;
  model?: string;
  /** 单 turnId 内单调递增序号（1, 2, 3...），前端用于防乱序/去重 */
  seq: number;
  mode: "append" | "replace" | "clear";
  delta?: string;
  text?: string;
  /** 超单轮缓冲上限 64KB 时置 true */
  truncated?: boolean;
  startedAt?: string;
  updatedAt: string;
}

export interface BotGroupStreamEvent {
  type: "message" | "live" | "live_delta" | "group" | "memory" | "task_board_changed" | "todos_changed" | "ask_updated" | "pause_updated" | "task_input_status" | "ping";
  groupId: string;
  seq?: number;
  payload: unknown;
  at: string;
}

const VALID_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function parseGlobalSettings(
  input: UpdateBotGroupGlobalSettingsInput | BotGroupGlobalSettings | undefined,
  base?: BotGroupGlobalSettings,
  nowIso?: string,
): BotGroupGlobalSettings {
  const defaults = base ?? {
    maxPerBotConcurrency: BOTGROUP_DEFAULT_PER_BOT_CONCURRENCY,
    maxGlobalConcurrency: BOTGROUP_DEFAULT_GLOBAL_CONCURRENCY,
  };
  const inputUpdatedAtValue = (input as { updatedAt?: unknown } | undefined)?.updatedAt;
  const inputUpdatedAt = typeof inputUpdatedAtValue === "string"
    ? inputUpdatedAtValue.trim() || undefined
    : undefined;
  const autoRouteProviderConfigId = input?.autoRouteProviderConfigId !== undefined
    ? (String(input.autoRouteProviderConfigId ?? "").trim() || undefined)
    : defaults.autoRouteProviderConfigId;
  const autoRouteModel = input?.autoRouteModel !== undefined
    ? (String(input.autoRouteModel ?? "").trim() || undefined)
    : (autoRouteProviderConfigId ? defaults.autoRouteModel : undefined);
  const autoRouteReasoningEffort = input?.autoRouteReasoningEffort !== undefined
    ? (String(input.autoRouteReasoningEffort ?? '').trim() || undefined)
    : (autoRouteProviderConfigId ? defaults.autoRouteReasoningEffort : undefined);
  const maxPerBotConcurrency = parseConcurrencyLimit(
    input?.maxPerBotConcurrency,
    defaults.maxPerBotConcurrency ?? BOTGROUP_DEFAULT_PER_BOT_CONCURRENCY,
    "maxPerBotConcurrency",
    BOTGROUP_MIN_PER_BOT_CONCURRENCY,
    BOTGROUP_MAX_PER_BOT_CONCURRENCY,
  );
  const maxGlobalConcurrency = parseConcurrencyLimit(
    input?.maxGlobalConcurrency,
    defaults.maxGlobalConcurrency ?? BOTGROUP_DEFAULT_GLOBAL_CONCURRENCY,
    "maxGlobalConcurrency",
    BOTGROUP_MIN_GLOBAL_CONCURRENCY,
    BOTGROUP_MAX_GLOBAL_CONCURRENCY,
  );
  return {
    ...(autoRouteProviderConfigId ? { autoRouteProviderConfigId } : {}),
    ...(autoRouteProviderConfigId && autoRouteModel ? { autoRouteModel } : {}),
    ...(autoRouteProviderConfigId && autoRouteReasoningEffort ? { autoRouteReasoningEffort } : {}),
    maxPerBotConcurrency,
    maxGlobalConcurrency,
    ...(nowIso
      ? { updatedAt: nowIso }
      : defaults.updatedAt
        ? { updatedAt: defaults.updatedAt }
        : inputUpdatedAt
          ? { updatedAt: inputUpdatedAt }
          : {}),
  };
}

function parseConcurrencyLimit(
  value: unknown,
  fallback: number,
  field: string,
  min: number,
  max: number,
): number {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new BotGroupValidationError(
      `${field} 必须是 ${min}~${max} 之间的整数`,
      "botgroup_invalid_concurrency",
      400,
    );
  }
  return value;
}

export function assertValidGroupId(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!VALID_ID_RE.test(normalized) || normalized === "settings") {
    throw new BotGroupValidationError(
      "研发群 ID 仅支持小写字母、数字、连字符和下划线（1~64 位，且不能使用保留名 settings）",
      "botgroup_invalid_id",
      400,
    );
  }
  return normalized;
}

export function slugifyGroupId(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return ascii || "group";
}

export function normalizeMemberHandle(raw: string | undefined, fallback: string): string {
  const candidate = (raw || fallback || "bot")
    .trim()
    .replace(/^@+/, "")
    .replace(/\s+/g, "-")
    .slice(0, 32);
  return candidate || "bot";
}

export function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

export function parseOrchestrationConfig(
  input: Partial<BotGroupOrchestrationConfig> | undefined,
  base?: BotGroupOrchestrationConfig,
): BotGroupOrchestrationConfig {
  const defaults: BotGroupOrchestrationConfig = base ?? {
    autonomousEnabled: true,
    maxAutonomousHops: BOTGROUP_DEFAULT_AUTONOMOUS_HOPS,
    maxPingPongRounds: BOTGROUP_DEFAULT_PINGPONG_LIMIT,
  };
  const autonomousEnabled = input?.autonomousEnabled !== undefined
    ? Boolean(input.autonomousEnabled)
    : (defaults.autonomousEnabled ?? true);
  const maxAutonomousHops = clampInteger(
    input?.maxAutonomousHops,
    defaults.maxAutonomousHops ?? BOTGROUP_DEFAULT_AUTONOMOUS_HOPS,
    1,
    BOTGROUP_MAX_AUTONOMOUS_HOPS,
  );
  const maxPingPongRounds = clampInteger(
    input?.maxPingPongRounds,
    defaults.maxPingPongRounds ?? BOTGROUP_DEFAULT_PINGPONG_LIMIT,
    1,
    BOTGROUP_MAX_PINGPONG_LIMIT,
  );
  const guidelines = input?.guidelines !== undefined
    ? (String(input.guidelines ?? "").trim().slice(0, BOTGROUP_MAX_GUIDELINES_CHARS) || undefined)
    : defaults.guidelines;
  const autoRouteProviderConfigId = input?.autoRouteProviderConfigId !== undefined
    ? (input.autoRouteProviderConfigId?.trim() || undefined)
    : defaults.autoRouteProviderConfigId;
  const autoRouteModel = input?.autoRouteModel !== undefined
    ? (input.autoRouteModel?.trim() || undefined)
    : (autoRouteProviderConfigId ? defaults.autoRouteModel : undefined);
  const autoRouteReasoningEffort = input?.autoRouteReasoningEffort !== undefined
    ? (input.autoRouteReasoningEffort?.trim() || undefined)
    : (autoRouteProviderConfigId ? defaults.autoRouteReasoningEffort : undefined);
  const mode = input?.taskIsolationMode ?? defaults.taskIsolationMode;
  if (mode !== undefined && !["legacy", "shadow", "enforced"].includes(mode)) {
    throw new BotGroupValidationError("无效任务隔离模式");
  }
  return {
    ...(mode ? { taskIsolationMode: mode } : {}),
    autonomousEnabled,
    maxAutonomousHops,
    maxPingPongRounds,
    ...(guidelines ? { guidelines } : {}),
    ...(autoRouteProviderConfigId ? { autoRouteProviderConfigId } : {}),
    ...(autoRouteProviderConfigId && autoRouteModel ? { autoRouteModel } : {}),
    ...(autoRouteProviderConfigId && autoRouteReasoningEffort ? { autoRouteReasoningEffort } : {}),
  };
}

export interface BotGroupGitChangeFile {
  path: string;
  originalPath?: string;
  status: "A" | "M" | "D" | "R";
  additions: number;
  deletions: number;
  committed?: boolean;
}

export interface BotGroupGitChangeCommit {
  hash: string;
  shortHash: string;
  subject: string;
}

export type BotGroupGitCommitState = "committed" | "uncommitted" | "partial";

/** 研发类成员单轮产出关联的精简 Git 变更摘要（仅含路径/状态/增删行/关联 Commit，不落盘 Diff 正文）。 */
export interface BotGroupGitChangesMeta {
  branch?: string;
  baseSha?: string;
  headSha?: string;
  commits: BotGroupGitChangeCommit[];
  files: BotGroupGitChangeFile[];
  totalFiles: number;
  additions: number;
  deletions: number;
  truncated?: boolean;
  /** 本轮研发改动提交状态：全部已提交(committed)、全部未提交(uncommitted)、部分已提交部分未提交(partial)。 */
  commitState?: BotGroupGitCommitState;
  /** 本轮改动中仍处于未提交状态的文件数（不受 files 截断上限影响）。 */
  uncommittedCount?: number;
  /** 变更归属置信度：verified=单写者且同工作树可证明；unverified=并发写者或跨工作树待核对。 */
  attribution?: "verified" | "unverified";
  attributionReason?: "concurrent_writers" | "cross_worktree" | "unknown";
  /** 脱敏后的工作树标识名（仅 basename，不泄漏宿主机敏感绝对路径）。 */
  worktreePath?: string;
  baseHeadSha?: string;
}

export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) {
    return { text, truncated: false };
  }
  // 按字符边界安全截断，避免多字节中文被劈成乱码。
  let end = Math.max(0, maxBytes - 48);
  let slice = buf.subarray(0, end).toString("utf8");
  while (slice.endsWith("\uFFFD") && end > 0) {
    end -= 1;
    slice = buf.subarray(0, end).toString("utf8");
  }
  return {
    text: `${slice.trimEnd()}\n\n…（正文超出单条消息上限，已截断）`,
    truncated: true,
  };
}

/** 限制并发上限的异步映射工具，避免列表聚合时同时打开过多文件句柄。 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrencyLimit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.max(1, Math.min(Math.floor(concurrencyLimit) || 1, items.length));
  let cursor = 0;
  const runWorker = async (): Promise<void> => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]!, idx);
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
export type BotGroupTodoCategory = "idea" | "bug";
export type BotGroupTodoPriority = "P0" | "P1" | "P2";
export type BotGroupTodoStatus = "note" | "ready" | "in_progress" | "interrupted" | "done";
export type BotGroupTodoAutoMode = "plan_only" | "standard_flow";

export const MAX_TODO_ATTACHMENTS = 20;

export interface BotGroupTodoItem {
  attachments?: SessionAttachment[];
  id: string;                        // `todo_${randomUUID().slice(0, 12)}`
  groupId: string;
  title: string;                     // trim 后 1..120 字符
  description?: string;              // 选填，≤1000 字符
  category: BotGroupTodoCategory;    // "idea" | "bug"，默认 "idea"
  priority: BotGroupTodoPriority;    // "P0" | "P1" | "P2"，默认 "P1"
  status: BotGroupTodoStatus;        // 默认 "note"（仅记录防误领）
  /** 交办/自动领取后绑定的群消息与持久任务键，防重且支持点击直达现场 */
  linkedMessageSeq?: number;
  linkedTaskId?: BotGroupTaskId;
  /** 本次交办的稳定幂等键，防并发双击/重入重复派发 */
  dispatchToken?: string;
  /** 手动群忙排队时标记 true，成员开跑后清 false（不新增第 6 种 UI 主状态） */
  queuedForDispatch?: boolean;
  dispatchSource?: "manual" | "auto";
  /** 终态/中断简短回执（≤160 字符） */
  lastRunSummary?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
  dispatchedAt?: string;
  completedAt?: string;
}

export interface BotGroupTodoAutoConfig {
  enabled: boolean;                  // 默认 false
  idleThresholdMinutes: 5 | 10 | 30; // 默认 10
  dailyLimit: number;                // 1..10，默认 3
  mode: BotGroupTodoAutoMode;        // 默认 "plan_only"（只读出方案拍板）
}

export interface BotGroupTodoDailyQuota {
  dateKey: string;                   // 宿主机本地自然日 YYYY-MM-DD
  usedCount: number;                 // 仅计自动推进消耗；手动交办不扣自动配额
}

export interface BotGroupTodoFile {
  schemaVersion: 1;
  groupId: string;
  revision: number;
  autoConfig: BotGroupTodoAutoConfig;
  dailyQuota: BotGroupTodoDailyQuota;
  items: BotGroupTodoItem[];         // 硬上限 200 条
  updatedAt: string;
}
