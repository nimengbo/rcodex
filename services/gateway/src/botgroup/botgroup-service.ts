import { GroupSendDedupe, replayMessage, type GroupSendInput, type SendAttempt, type SendResult, type SentMessage } from "./botgroup-send-dedupe.js";
import { ensureImageWorkspaceIgnore } from "../image-workspace-ignore.js";
import type { DemandQuery } from "./botgroup-demand-anchors.js";
import {buildMemoryQueryHint, needsDecisionContextForMemoryQuery} from "./botgroup-memory-query.js";
export {buildMemoryQueryHint, needsDecisionContextForMemoryQuery};
import {canStartApprovedWork, projectReviewMessages, restoreReviewQueue, policyStamp, submitReview, verifyTarget} from "./botgroup-review-decision.js";
import { qualityCheckContext, stageQualityCheck } from "./botgroup-quality-check.js";
import {retainOwnerReply, stageWork, reviewContext, checkReview, currentWork} from "./botgroup-work-review.js";
import { reserveReceipt, recordSession, closeReceipts } from "./botgroup-handoff-receipt.js";
import { countStage } from "./botgroup-routing-trace.js";
import { prepareSynthesis, synthesisProgress } from "./botgroup-synthesis.js";
import { BotGroupRecentWorkMemory } from "./botgroup-recent-work-memory.js";
import {
  ATTACHMENT_ONLY_QUOTE_EXCERPT,
  DELETED_QUOTE_EXCERPT,
  formatQuoteExcerpt,
  MessageQuoteError,
  normalizeQuoteSenderName,
  parseRawQuoteInput,
  prependQuoteContextToPrompt,
  type MessageQuoteRef,
} from "../message-quote.js";
import { AntigravityTranscriptTailer } from "../antigravity-transcript-tailer.js";
import {
  advanceAgySessionUsage, agyRotationDetail, AgyTurnMeter, collectAgyTurnUsage,
  type AgySessionUsage, type AgyTurnUsage,
} from "../agy-session-usage.js";
import type { AntigravityRuntimeClient } from "../antigravity-runtime-client.js";
import { BotGroupActiveInputBridge } from "./botgroup-active-input-bridge.js";
import { BotGroupTodoService } from "./botgroup-todo-service.js";
import { BotGroupInterruptCoordinator } from "./botgroup-interrupt-coordinator.js";
import { groupPetActivity } from "./botgroup-pet-activity.js";
import {
  BARE_CONTINUE, BOARD_LEDGER_STALE_RUNNING_MS, CONTINUE_WINDOW_MS, NEW_TASK,
  buildLedgerSnapshotsSignature,
  extractLedgerTaskBoardSnapshots,
  type LedgerTaskBoardSnapshot,
} from "./botgroup-task-board-projector.js";
import {
  BotGroupTaskLedger,
  canContinue,
  beginResumeEpoch, canResumeLedgerTask, isLimitAttention, resumableWaveBots,
  summarizeTask,
  addWave,
  beginDelivery,
  cancelRecord,
  deliveryScope,
  settle,
  inFlight,
  type PersistedTaskRecord,
  type SettleInterruptedTasksResult,
} from "./botgroup-task-ledger.js";
import {
  BotGroupActionArbiter,
  computeAllowedDelegateTargetBotIds,
  type ActionSourceKind,
  type SynthesisEvidence,
} from "./botgroup-action-arbiter.js";
import { readContinuous, type DeliveryScope } from "./botgroup-delivery.js";
import type { BotGroupTaskId } from "./botgroup-types.js";
import type { PushDetail } from "../push-text-sanitizer.js";
import {
  BotGroupTaskCallbacks,
  type CallbackReceipt,
  type CrossGroupCallbackInput,
} from "./botgroup-task-callback.js";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import {
  applyBotScheduleActions,
  buildBotSchedulePromptDirective,
} from "../bot-schedule-actions.js";
import {
  cleanupCopiedBotAttachmentPaths,
  copyLocalFileAsBotAttachment,
} from "../bot-attachment-shared.js";
import type { InputRequest } from "../input-request.js";
import type { SubmitInputOptions } from "../session-input-service.js";
import { sanitizePendingInputRequest } from "../structured-input.js";
import type { PlanSnapshot, ServerMessage } from "../protocol.js";
import {
  extractLatestPlanFromSessionEvents,
  finalizePlanSnapshot,
  toPlanSnapshot,
} from "../session/session-plan-snapshot.js";
import { DEFAULT_DEPLOY_VERIFICATION_MAX_HOPS, readDeployPending, type DeployPendingRecord } from "../deploy-handoff.js";
import {
  providerCapabilitiesForSessionProvider,
  resolveSupportedPermissionMode,
} from "../provider-capabilities.js";
import type { ScheduleDefinition, ScheduleRun } from "../schedule.js";
import type { ScheduleExternalTargetResult } from "../schedule-executor.js";
import type { ScheduleStore } from "../schedule-store.js";
import { isExplicitRuleCommandText } from "../memory-bridge/memory-batch-distiller.js";
import {
  resolveCanonicalProjectId,
  type MemoryBridge,
  type MemoryPromptAssembleOptions,
  type MemoryScopeContext,
} from "../memory-bridge/memory-bridge-types.js";
import type { MemoryRecallTrace, MemoryToolCallTrace } from "../memory-bridge/memory-governance-types.js";
import type { DeliverablePublicView } from "../office/deliverables-index.js";
import { collectDeliverablesBounded } from "../office/office-deliverable-collect-service.js";
import { MEMORY_TOKEN_ESTIMATOR_ID } from "../memory-bridge/memory-context-assembler.js";
import { supportsMemoryMcpForProvider } from "../memory-bridge/memory-tool-policy.js";
import type { SessionAttachment, SessionPermissionMode, SessionProvider } from "../session.js";
import type { SessionTimelineEntry } from "../session-history.js";
import { MAX_FAILOVER_RETRIES_PER_TURN } from "../account-failover-coordinator.js";
import {
  finalAnswerFromSessionEvents,
  GATEWAY_RESTART_FAILURE_REASON,
  resolveSessionFailureReason,
} from "../session-final-answer.js";
import {
  evaluateBotTurnRateLimitFailover,
  preflightBotAccount,
  type BotTurnFailoverBridge,
  type BotTurnFailoverDecision,
} from "../session/bot-turn-failover.js";
import {
  extractBotTurnUsage,
  isTokenUsageTimelineEntry,
  resolveBotEffectiveReasoningEffort,
  type BotTurnUsage,
} from "../session/bot-turn-usage.js";
import { sliceReusedTurnEvents } from "../session/session-turn-events.js";
import {
  formatSessionWaitTimeoutError,
  waitForSessionUntilSettled,
  waitForSessionWithPolicy,
} from "../session/session-wait-policy.js";
import type { TaskBotCuratorProviderAccess } from "../taskbot-memory-curator.js";
import type { TaskBotSessionManager } from "../taskbot-service.js";
import { enrichTaskBotSkills, listAvailableTaskBotSkills, type TaskBotAvailableSkill } from "../taskbot-skills.js";
import type { TaskBotStore } from "../taskbot-store.js";
import type {
  TaskBotAvatarConfig,
  TaskBotConfig,
  TaskBotCoreFiles,
  TaskBotKnowledgeFileMeta,
} from "../taskbot-types.js";
import type { AiDraftModelSelection } from "../ai-draft-generator.js";
import type { TaskBotWorklogService } from "../taskbot-worklog.js";
import type { LightweightLlmUsageRecord } from "../usage-ledger.js";
import {
  BotGroupAiCommitCoordinator,
  generateBotGroupAiDraft,
  type BotGroupAiCommitResponse,
  type BotGroupAiDraftResponse,
  type CommitBotGroupAiInput,
} from "./botgroup-ai-draft.js";
import {
  BOTGROUP_MAX_ATTACHMENTS_PER_MESSAGE,
  assertValidAttachmentId,
  readBotGroupAttachmentMeta,
  readBotGroupAttachmentMultipart,
} from "./botgroup-attachment.js";
import { repairBotGroupAction, type ActionSampler } from "./botgroup-action-repair.js";
import { detectMissedBotGroupActionIntent, parseAutonomousBotOutput } from "./botgroup-autonomous.js";
import type { BotGroupAction, BotGroupActionContext, BotGroupActionToolPolicy, BotGroupActionToolRejection } from "./botgroup-action-tool-policy.js";
import {
  BotGroupConcurrencyGate,
  GroupWorkspaceWriteLock,
  WorkspaceWriteLockAbortedError,
} from "./botgroup-concurrency-lock.js";
import {
  type BotGroupAllPassedEvent,
  type BotGroupAutoForwardWaveEvent,
  type BotGroupAutoForwardWaveResult,
  type BotGroupDeliveryGuardEvent,
  BotGroupDeliveryCoordinator,
  type BotGroupDeliveryItem,
} from "./botgroup-delivery.js";
import {
  buildAutoForwardTaskSummary,
  createBotGroupSchedulingMetrics,
  type BotGroupSchedulingMetrics,
} from "./botgroup-scheduling-coalesce.js";
import { detectStandaloneUpstreamErrorText } from "../session/session-upstream-error.js";
import {
  detectSessionTurnLimitExceeded,
  evaluateSessionTurnLimitRecovery,
  extractRawFailureDetail,
  formatBotGroupUserFacingFailure,
  resolveMemberSessionMaxTurns,
  type SessionTurnLimitRecoveryDecision,
} from "./botgroup-session-turn-limit.js";
import { BotGroupLiveStreamStore } from "./botgroup-live-stream.js";
import {
  applyServerMessageToLiveActivity,
  buildInitialLiveLabel,
  extractApprovalEventFromServerMessage,
  extractInputEventFromServerMessage,
} from "./botgroup-live.js";
import {
  BOTGROUP_DELTA_GENERAL_CHAR_BUDGET, BOTGROUP_DELTA_HANDOFF_CHAR_BUDGET,
  appendGroupAttachmentsToPrompt,
  buildActionReminder,
  buildBotGroupSoftConfigSnapshot,
  buildBotGroupSoftConfigUpdateNotice,
  buildGroupChatStaticInstructions,
  buildGroupChatTurnPrompt,
  computeBotGroupSoftConfigHash,
  formatBotGroupSkillsSignature,
  formatHandoverCapsuleForPrompt,
  formatInitialGroupMessagesWithBudget,
} from "./botgroup-prompt.js";
import {
  buildEffectiveLiveActivities,
  projectQueuedGroupSessions,
  summarizeGroupLiveActivities,
} from "./botgroup-queue-view.js";
import {
  evaluateAutonomousNextTurn,
  routeGroupMessage,
  type BusyBotSummary,
} from "./botgroup-router.js";
import { summarizePendingAskQuestion, type BotGroupStore } from "./botgroup-store.js";
import { BotGroupTaskBoardStore } from "./botgroup-task-board-store.js";
import type {
  BotGroupBoardQueryRange, BotGroupBoardTask, ResumeTaskBoardTaskResponse,
  BotGroupTaskBoardBadgeResponse,
  BotGroupTaskBoardResponse,
} from "./botgroup-task-board-types.js";
import {
  ensureGroupWorktree,
  inspectExistingGroupWorktree,
  refreshGroupWorktreeIfClean,
  removeGroupWorktree,
  type RefreshGroupWorktreeResult,
} from "./botgroup-worktree.js";
import {
  canMemberVerifyDeploy,
  canMemberWriteCode,
  captureGitWriteSnapshot,
  collectImplementerGitChanges,
  evaluateMemberCapabilityGate,
  evaluateMemberResourceScope,
  inspectAndGuardResourceScopeWrites,
  inspectAndGuardUnauthorizedWrites,
  resolveMemberCapabilities,
  type GitWriteSnapshot,
} from "./botgroup-write-guard.js";
import {
  buildProgressTextFingerprint,
  computeCacheHitRate,
  estimatePromptMetrics,
  extractHandoverCapsuleFromTurn,
  mergeTurnMetrics,
  readWorkspaceGitAnchor,
  redactAndBoundAuditEvent,
  sanitizeProgressText,
  summarizeSessionEventsAudit,
} from "./botgroup-session-audit.js";
import {
  assertValidGroupId,
  resolveTaskIsolationMode,
  BOTGROUP_INITIAL_MESSAGES_CHAR_BUDGET,
  BOTGROUP_DEFAULT_AUTONOMOUS_HOPS,
  BOTGROUP_DEFAULT_PINGPONG_LIMIT,
  BOTGROUP_MAX_DELEGATES_PER_TURN,
  BOTGROUP_MAX_PAUSE_EXTENSIONS,
  BOTGROUP_PAUSE_EXTENSION_MAX_HOPS,
  BOTGROUP_PAUSE_EXTENSION_MAX_PINGPONG,
  BOTGROUP_MAX_INPUT_BYTES,
  BOTGROUP_REBUILD_DETAIL_MAX_CHARS,
  BOTGROUP_SESSION_EVENT_DEFAULT_LIMIT,
  BOTGROUP_SESSION_EVENT_MAX_LIMIT,
  BOTGROUP_SESSION_LIST_DEFAULT_LIMIT,
  BOTGROUP_SESSION_LIST_MAX_LIMIT,
  BOTGROUP_DEFAULT_GLOBAL_CONCURRENCY,
  BOTGROUP_DEFAULT_PER_BOT_CONCURRENCY,
  BotGroupValidationError,
  clampInteger,
  hasWriteFilesCapability,
  isBotGroupProgressMessage,
  mapWithConcurrency,
  parseBotGroupAskUserStatus,
  type BotGroupAskChangeItem,
  type BotGroupAskUpdatedPayload,
  type BotGroupAskUserStatus,
  MAX_TODO_ATTACHMENTS,
  type BotGroupCapability,
  type BotGroupConfig,
  type BotGroupDispatchedFromMeta,
  type BotGroupPendingAsksInboxItem,
  type BotGroupPendingAsksInboxResponse,
  type BotGroupTransferRequest,
  type BotGroupTransferResponse,
  type BotGroupGitChangesMeta,
  type BotGroupGlobalSettings,
  type BotGroupHandoverCapsule,
  type BotGroupLiveMemberActivity,
  type BotGroupMemberBinding,
  type BotGroupMemberPublicView,
  type BotGroupMessage,
  type BotGroupPauseReason,
  type BotGroupPauseState,
  type BotGroupPendingAskItem,
  type BotGroupPublicView,
  type BotGroupSessionAuditSummary,
  type BotGroupSessionRebuildReason,
  type BotGroupSessionStatus,
  type BotGroupSessionSummary,
  type BotGroupStreamEvent,
  type BotGroupTimelineResponse,
  type BotGroupTurnMetrics,
  type CreateBotGroupInput,
  type UpdateBotGroupGlobalSettingsInput,
  type UpdateBotGroupInput,
} from "./botgroup-types.js";

const LIVE_THROTTLE_MS = 250;
const MAX_PROGRESS_MESSAGES_PER_TURN = 12;
const BOTGROUP_MAX_SELF_CONTINUE_ATTEMPTS = 2;
const SELF_CONTINUE_PREAMBLE_MAX_CHARS = 420;
const SELF_CONTINUE_DONE_RE = /完成|已搞定|已通过|全部通过|已交付|已提交|已收口|验收通过|无需继续|完毕/iu;
const SELF_CONTINUE_ASK_RE = /是否需要|要不要|请确认|请拍板|请审批|要继续吗|还有其他需要/iu;
const SELF_CONTINUE_PREAMBLE_RE = /现在(?:先)?(?:去)?(?:看|查|读|跑|执行|测|验)|先(?:去)?(?:看|查|读|跑|执行|测|验)|接下来(?:我)?(?:先|会|去|继续)?(?:看|查|读|跑|执行|测|验)|开始(?:执行|实现|编码|测试|验证)|马上(?:处理|执行|验证)/iu;
const PROGRESS_TOOL_ITEM_TYPES = new Set([
  "commandExecution",
  "fileChange",
  "dynamicToolCall",
  "mcpToolCall",
  "toolCall",
]);


function normalizeGroupSessionStatus(input: {
  liveStatus?: BotGroupLiveMemberActivity["status"];
  nativeStatus?: string;
  hasHistoryRecord?: boolean;
}): BotGroupSessionStatus {
  if (input.liveStatus === "queued") return "queued";
  if (input.liveStatus === "waiting_approval") return "waiting_approval";
  if (input.liveStatus === "waiting_input") return "waiting_input";
  if (input.liveStatus === "running") return "running";
  if (input.nativeStatus === "waiting-approval" || input.nativeStatus === "waiting_approval") {
    return "waiting_approval";
  }
  if (input.nativeStatus === "interrupted") return "cancelled";
  if (
    input.nativeStatus === "starting"
    || input.nativeStatus === "running"
    || input.nativeStatus === "completed"
    || input.nativeStatus === "failed"
    || input.nativeStatus === "cancelled"
  ) {
    return input.nativeStatus;
  }
  return input.hasHistoryRecord ? "completed" : "unknown";
}

function isActiveGroupSessionStatus(status: BotGroupSessionStatus): boolean {
  return (
    status === "waiting_approval"
    || status === "waiting_input"
    || status === "running"
    || status === "starting"
    || status === "queued"
  );
}

function clampRebuildDetailText(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  const chars = [...cleaned];
  if (chars.length <= BOTGROUP_REBUILD_DETAIL_MAX_CHARS) return cleaned;
  return `${chars.slice(0, BOTGROUP_REBUILD_DETAIL_MAX_CHARS - 1).join("")}…`;
}

export {
  extractBotTurnUsage,
  isTokenUsageTimelineEntry,
  resolveBotEffectiveReasoningEffort,
  type BotTurnUsage,
};

function formatActionDropReasonZh(reason: string): string {
  const labels: Record<string, string> = {
    hop_limit: "已达最大接力步数上限",
    max_hops: "已达最大接力步数上限",
    ping_pong: "检测到连续往复交接已暂停",
    duplicate_wave_target: "本轮已派发过该成员",
    duplicate_target: "同一批委派重复目标",
    parallel_branch_active: "并行分支阶段暂不允许互派",
    scheduled_or_verify: "当前任务类型限制目标成员",
    invalid_target: "目标成员当前不可用",
    self_target: "不能委派给自己",
    empty_task: "缺少交接任务说明",
    invalid_input: "交接参数不完整",
    invalid_handoffs: "交接参数无效",
    capability_denied: "缺少执行该操作或交接的权限",
    review_target_is_author: "最终确认不能直接退回提交人，请改用普通委派",
    quality_check_review_conflict: "qualityCheck 与 review 严格互斥",
    invalid_quality_check: "qualityCheck 参数无效或包含自报来源字段",
    quality_check_disabled: "当前运行模式不支持 qualityCheck 协议",
    quality_check_verdict_required: "存在未核销的 qualityCheck 待审意图，请补齐结论",
    delegate_not_allowed: "当前回合不允许派单",
    ask_user_not_allowed: "当前回合不允许发起拍板",
    invalid_scope: "请求作用域不合法",
    recovery_only: "恢复汇总轮禁止再次派单",
    plan_only: "只读规划轮禁止派单",
    uncovered: "汇总证据覆盖不完整",
    stale_wave: "波次状态已变更",
    stale_generation: "协作链已失效",
    interrupted: "本轮执行已中断",
    autonomous_disabled: "自主协作未启用",
  };
  return labels[reason] ?? "当前策略未放行";
}

export interface BotGroupServiceOptions {
  onPushStatus?: (groupId: string, status: "waiting_decision" | "waiting_approval" | "running" | "completed" | "failed",
    detail?: PushDetail) => void;
  getDeployVerificationMaxHops?: () => number;
  store: BotGroupStore;
  taskBotStore: TaskBotStore;
  worklog?: Pick<TaskBotWorklogService, "record">;
  sessions: TaskBotSessionManager;
  flushSessions?: () => Promise<void>;
  providers?: TaskBotCuratorProviderAccess;
  fetchImpl?: typeof fetch;
  validateWorkspacePath?: (workspacePath: string) => void;
  ensureWorktree?: typeof ensureGroupWorktree;
  inspectWorktree?: typeof inspectExistingGroupWorktree;
  refreshWorktreeIfClean?: typeof refreshGroupWorktreeIfClean;
  removeWorktree?: typeof removeGroupWorktree;
  maxPerBotConcurrency?: number;
  maxGlobalConcurrency?: number;
  /** 仅用于自动化测试或宿主策略覆盖；未传入时协作群单轮执行不设默认墙钟/空闲硬顶，仅响应显式中断或取消。 */
  maxTurnWallClockMs?: number;
  /** 可选中断单会话超时上限（毫秒），默认 7000ms。 */
  interruptSessionTimeoutMs?: number;
  /** 可选 Antigravity 运行时客户端（仅用于灰度开关命中的 AG-04 原生运行中追加，默认关闭）。 */
  antigravityClient?: AntigravityRuntimeClient;
  resolveAntigravityHomeDir?: (accountId?: string) => string | undefined;
  /** 可选环境变量覆盖（仅供运行中追加灰度开关与测试注入）。 */
  activeInputEnv?: NodeJS.ProcessEnv;
  memoryBridge?: MemoryBridge;
  claimMemoryToolCalls?: (input: {
    groupId: string;
    botId: string;
    sinceMs: number;
    untilMs?: number;
  }) => MemoryToolCallTrace[];
  onRouterUsage?: (record: LightweightLlmUsageRecord) => void;
  /** 群成员回合完成后的异步回调（供办公成果库自动扫描新产出文件，异常绝不影响主群聊流）。 */
  onBotTurnCompleted?: (info: {
    groupId: string;
    botName: string;
    workspaceDir: string;
    startedAtMs: number;
  }) => void;
  /** 可选办公成果 1500ms 有界同步采集器（返回入库列表以绑定至 BotGroupMessage.meta.deliverables）。 */
  collectTurnDeliverables?: (info: {
    groupId: string;
    botId: string;
    botName: string;
    workspaceDir: string;
    startedAtMs: number;
    turnKey: string;
  }) => Promise<DeliverablePublicView[]>;
  aiDraftFallbackWorkspacePath?: string;
  /** 未显式传入 senderName 时，解析当前登录账号资料中的显示昵称作为群消息发送者兜底。 */
  resolveDefaultSenderName?: () => string | undefined;
  accountFailover?: BotTurnFailoverBridge;
  botGroupActionToolPolicy?: BotGroupActionToolPolicy;
  botGroupActionToolsEnabled?: boolean;
  botGroupActionRepairEnabled?: boolean;
  actionSampler?: ActionSampler;
  now?: () => Date;
}

interface ResolvedGroupBot {
  member: BotGroupMemberBinding;
  bot: TaskBotConfig;
  botHomeDir: string;
  coreFiles: TaskBotCoreFiles;
  knowledgeFiles: TaskBotKnowledgeFileMeta[];
}

interface ActiveTurnTaskScope {
  taskId: BotGroupTaskId;
  rootSeq: number;
  waveKey: string;
  intentId: string;
}

interface RunBotTurnInput {
  imageTask?: string;
  synthesisProgressLabel?: string;
  actionContext?: BotGroupActionContext;
  actionToolsEnabled?: boolean;
  /** 为 true 时由调用方在 message 广播后原子收口 live/live_delta，避免先清流再发消息。 */
  deferLiveCleanup?: boolean;
  onActivityKey?: (activityKey: string) => void;
  group: BotGroupConfig;
  resolved: ResolvedGroupBot;
  stage: "chat";
  workspacePath: string;
  deliverablesDir?: string;
  sandboxWritableRoots?: string[];
  sandboxEnforceWorkspaceWrite?: boolean;
  isCodeRepo?: boolean;
  workspaceBranch?: string;
  planOnly?: boolean;
  permissionMode: SessionPermissionMode;
  prompt: string;
  hiddenInstructions?: string;
  title: string;
  turnCountHint?: number;
  reuseSessionId?: string;
  buildFallbackPrompt?: () => Promise<string>;
  rebuildReason?: BotGroupSessionRebuildReason;
  rebuildDetail?: string;
  handoverCapsuleChars?: number;
  fallbackCapsuleChars?: number;
  isCancelled?: () => boolean;
  abortSignal?: AbortSignal;
  sourceMessageSeqs?: number[];
  taskScope?: ActiveTurnTaskScope;
  memoryToolsEnabled?: boolean;
  memoryContext?: MemoryScopeContext;
  onSessionAccepted?: (info: {
    turnId:string;
    sessionId: string;
    reusedSession: boolean;
    attempt: number;
    usedFallbackPrompt: boolean;
  }) => Promise<void> | void;
}

const MAX_CAPTURED_AGENT_MESSAGES_PER_TURN = 32;

export { sliceReusedTurnEvents } from "../session/session-turn-events.js";

function resolveGroupActivityTimestampMs(group: Pick<BotGroupPublicView, "stats" | "updatedAt" | "createdAt">): number {
  const candidates = [group.stats?.lastMessageAt, group.updatedAt, group.createdAt];
  let maxMs = 0;
  for (const raw of candidates) {
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > maxMs) {
      maxMs = ms;
    }
  }
  return maxMs;
}

function isCandidateSelfContinuePreamble(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0
    && trimmed.length <= SELF_CONTINUE_PREAMBLE_MAX_CHARS
    && !SELF_CONTINUE_DONE_RE.test(trimmed)
    && !SELF_CONTINUE_ASK_RE.test(trimmed)
    && SELF_CONTINUE_PREAMBLE_RE.test(trimmed);
}

function normalizeSelfContinueFingerprint(text: string): string {
  return buildProgressTextFingerprint(
    text
      .replace(/\s+/gu, " ")
      .replace(/[。，,.！!？?;；]/gu, "")
      .toLowerCase(),
  );
}

interface ActiveSessionBinding {
  groupId: string;
  botId: string;
  botName: string;
  botIsLead?: boolean;
  botAvatar?: TaskBotAvatarConfig;
  botModel?: string;
  botReasoningEffort?: string;
  sourceMessageSeqs?: number[];
  taskScope?: ActiveTurnTaskScope;
  isCancelled?: () => boolean;
  activityKey: string;
  steeredSeqs?: number[];
  /** 本轮实时捕获到的 agentMessage 终态事件（有界最多保留 32 条），防止超长会话 500 条滑动窗口丢回复。 */
  capturedAgentMessages?: SessionTimelineEntry[];
  /** 本轮实时捕获到的 tokenUsage 事件（有界最多保留 32 条），防止超长会话丢失单轮用量。 */
  capturedTokenUsageEvents?: SessionTimelineEntry[];
  agyMeter?: AgyTurnMeter;
  /** 工具调用间隙暂存的非 final_answer 阶段性正文，待后续工具执行启动时再上屏为 bot_progress。 */
  pendingProgressText?: string;
  pendingProgressItemId?: string;
  publishedProgressHashes?: Set<string>;
  progressCount?: number;
  progressPublishQueue?: Promise<void>;
  toolCallCount?: number;
  /** 本轮实时捕获的最新 PlanSnapshot，用于并发安全的终态收口与留档。 */
  latestPlan?: PlanSnapshot;
}

class GroupFailoverAbort extends Error {
  constructor(readonly decision: Extract<BotTurnFailoverDecision, { matched: true }>) {
    super(decision.message);
  }
}

class GroupTurnLimitAbort extends Error {
  constructor(
    readonly decision: Extract<SessionTurnLimitRecoveryDecision, { action: "abort" }>,
    readonly rawFailureDetail?: string,
  ) {
    super(decision.message);
    this.name = "GroupTurnLimitAbort";
  }
}

/** 判断群配置变更是否涉及实质调度字段（启用态、成员列表、工作区、隔离模式、worktreeMode）；元信息微调不触发 409。 */
export function hasSubstantiveGroupSchedulingChange(
  before: BotGroupConfig,
  after: BotGroupConfig,
): boolean {
  if (before.enabled !== after.enabled) return true;
  if ((before.workspacePath ?? "") !== (after.workspacePath ?? "")) return true;
  if (resolveTaskIsolationMode(before) !== resolveTaskIsolationMode(after)) return true;
  if ((before.worktreeMode ?? "isolated") !== (after.worktreeMode ?? "isolated")) return true;
  if (before.members.length !== after.members.length) return true;
  for (let i = 0; i < before.members.length; i += 1) {
    const prev = before.members[i]!;
    const next = after.members[i]!;
    if (
      prev.botId !== next.botId
      || prev.isLead !== next.isLead
      || prev.handle !== next.handle
      || JSON.stringify(prev.capabilities) !== JSON.stringify(next.capabilities)
      || JSON.stringify(prev.resourceScopes ?? null) !== JSON.stringify(next.resourceScopes ?? null)
    ) {
      return true;
    }
  }
  return false;
}

function taskHasUncertainIntent(task: PersistedTaskRecord | undefined): boolean {
  return Boolean(task?.intents.some((intent) => intent.status === "uncertain"));
}

/**
 * 协作群对外业务服务门面：
 * - 群 CRUD 与成员视图拼接（校验引用自已有 TaskBot，处理已删/禁用 Bot 容错）；
 * - 自由群聊三层路由（显式 @ -> 轻量路由 -> Lead 兜底）与成员自主接力调度；
 * - 群附件上传下载、成员实时执行状态流广播、新话题重置与全局并发限流。
 */
export interface RestartReminderTaskItem {
  taskId: string;
  rootSeq: number;
  status: string;
  waitingSynthesis?: boolean;
  stateVersion: string;
  label: string;
}

/**
 * 按 (taskId, stateVersion) 去重生成重启回执提醒（B04-B）：
 * - 新增或状态变化的待核对任务逐条显式提醒；
 * - 未变化的历史项折叠为单条汇总计数（含超过 20 项的总数提示）；
 * - 已结案任务不再出现在 nextWatermark 中，重新打开后因 stateVersion 变更再次提醒。
 */
export function formatDeduplicatedRestartReminder(input: {
  tasks: readonly RestartReminderTaskItem[];
  totalCount: number;
  previousWatermark: ReadonlyMap<string, string>;
}): {
  text: string;
  nextWatermark: Map<string, string>;
  changedCount: number;
  unchangedCount: number;
  omittedCount: number;
} {
  const nextWatermark = new Map<string, string>();
  const changed: RestartReminderTaskItem[] = [];
  let unchangedCount = 0;
  for (const t of input.tasks) {
    nextWatermark.set(t.taskId, t.stateVersion);
    if (input.previousWatermark.get(t.taskId) === t.stateVersion) {
      unchangedCount += 1;
    } else {
      changed.push(t);
    }
  }
  const omittedCount = Math.max(0, input.totalCount - input.tasks.length);
  const parts: string[] = [];
  if (changed.length > 0) {
    parts.push("新增或变更未完成任务：" + changed.map((t) => `#${t.rootSeq} ${t.label}`).join("、"));
  }
  if (unchangedCount > 0 || omittedCount > 0) {
    parts.push(
      `另有未变化历史待核对项 ${unchangedCount} 项`
        + (omittedCount > 0 ? `（总计 ${input.totalCount} 项，超出 20 项已折叠）` : "（已折叠汇总）"),
    );
  }
  return {
    text: parts.length > 0 ? `\n⚠ ${parts.join("；")}` : "",
    nextWatermark,
    changedCount: changed.length,
    unchangedCount,
    omittedCount,
  };
}

export class BotGroupService {
  readonly store: BotGroupStore;
  private readonly taskBotStore: TaskBotStore;
  private readonly worklog?: Pick<TaskBotWorklogService, "record">;
  private readonly sessions: TaskBotSessionManager;
  private readonly resolveAntigravityHomeDir?: BotGroupServiceOptions["resolveAntigravityHomeDir"];
  private readonly agyTailer = new AntigravityTranscriptTailer();
  private readonly flushSessions?: () => Promise<void>;
  private readonly providers?: TaskBotCuratorProviderAccess;
  private readonly fetchImpl?: typeof fetch;
  private readonly validateWorkspacePath?: (workspacePath: string) => void;
  private readonly memoryBridge?: MemoryBridge;
  private readonly accountFailover?: BotTurnFailoverBridge;
  private readonly botGroupActionToolPolicy?: BotGroupActionToolPolicy;
  private readonly actionSampler?: ActionSampler;
  private readonly botGroupActionToolsEnabled: boolean;
  private readonly getDeployVerificationMaxHops: () => number;
  private readonly claimMemoryToolCalls?: BotGroupServiceOptions["claimMemoryToolCalls"];
  private readonly onPushStatus?: BotGroupServiceOptions["onPushStatus"];
  private readonly notifyPushRaw?: BotGroupServiceOptions["onPushStatus"];
  private readonly onRouterUsage?: (record: LightweightLlmUsageRecord) => void;
  private readonly onBotTurnCompleted?: BotGroupServiceOptions["onBotTurnCompleted"];
  private readonly collectTurnDeliverables?: BotGroupServiceOptions["collectTurnDeliverables"];
  private readonly aiDraftFallbackWorkspacePath?: string;
  private readonly resolveDefaultSenderName?: () => string | undefined;
  private readonly ensureWorktreeImpl: typeof ensureGroupWorktree;
  private readonly inspectWorktreeImpl: typeof inspectExistingGroupWorktree;
  private readonly refreshWorktreeIfCleanImpl: typeof refreshGroupWorktreeIfClean;
  private readonly removeWorktreeImpl: typeof removeGroupWorktree;
  private readonly now: () => Date;
  private readonly concurrencyGate: BotGroupConcurrencyGate;
  private readonly maxTurnWallClockMs?: number;
  private readonly deliveryCoordinator: BotGroupDeliveryCoordinator;
  private readonly aiCommitCoordinator: BotGroupAiCommitCoordinator;
  readonly taskCallbacks: BotGroupTaskCallbacks;
  private readonly transferIdempotencyCache = new Map<string, { at: number; response: BotGroupTransferResponse }>();
  private readonly inFlightTransfers = new Map<string, Promise<BotGroupTransferResponse>>();
  private readonly taskBoardStore: BotGroupTaskBoardStore;
  private readonly inFlightTaskResumes = new Map<string, {
    clientRequestId?: string; promise: Promise<ResumeTaskBoardTaskResponse>;
  }>();
  private readonly resumeTaskIdempotencyCache = new Map<string, {
    key: string; expires: number; response: ResumeTaskBoardTaskResponse;
  }>();

  private readonly activeBindingsBySessionId = new Map<string, ActiveSessionBinding>();
  private readonly recentWorkMemory = new BotGroupRecentWorkMemory(() => this.now().getTime());
  private readonly liveActivitiesByGroup = new Map<string, Map<string, BotGroupLiveMemberActivity>>();
  private readonly restartReminderWatermarkByGroup = new Map<string, Map<string, string>>();
  private readonly liveThrottleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly interrupts: BotGroupInterruptCoordinator;
  readonly activeInputs: BotGroupActiveInputBridge;
  private readonly streamListeners = new Map<string, Set<(event: BotGroupStreamEvent) => void>>();
  private readonly liveStreamStore = new BotGroupLiveStreamStore({
    hasListeners: (groupId) => (this.streamListeners.get(groupId)?.size ?? 0) > 0,
    emit: (groupId, event) => this.broadcast(groupId, event),
    nowIso: () => this.nowIso(),
  });
  private readonly groupUpdateListeners = new Set<(notice: {
    groupId: string;
    latestSeq: number;
    updatedAt: string;
    reason: string;
    boardVersion?: number;
    serverBootId?: string;
  }) => void>();
  private readonly latestSeqByGroup = new Map<string, number>();
  private readonly interruptedChatGroups = new Set<string>();
  /** 正在执行一键恢复（resumePausedGroup）的群互斥锁，防止并发双击穿透重复派单与重复扣配额。 */
  private readonly resumingGroupIds = new Set<string>();
  /** 记录每群连续一键顺延次数（用户手动发新消息/重置/打断时清零，硬限 BOTGROUP_MAX_PAUSE_EXTENSIONS 防真死循环）。 */
  private readonly pauseExtensionCountByGroup = new Map<string, number>();
  /** 按 `${groupId}:${botId}` 独立维护成员级取消信号，支持单成员强制打断而不影响同群其他在途成员。 */
  private readonly memberAbortControllers = new Map<string, AbortController>();
  private readonly messageDedupe = new GroupSendDedupe();
  private readonly humanRoutes = new Map<string,Promise<unknown>>();
  private readonly sendGroupQueues = new Map<string, Promise<unknown>>();
  private readonly arbiter = new BotGroupActionArbiter();
  private readonly initialized = new Map<string,Promise<BotGroupTaskId[]>>();
  private readonly owners = new Map<string,{ scope:DeliveryScope; signal:AbortSignal }>();
  readonly synthesisMetrics = { synthesisExpandedCount:0, synthesisSegmentedCount:0, synthesisRetryCount:0 };
  readonly shadowMetrics = { cursorDifferences:0, actionDifferences:0 };
  readonly schedulingMetrics: BotGroupSchedulingMetrics = createBotGroupSchedulingMetrics();

  private readonly petResults = new Map<string, ReturnType<typeof groupPetActivity>>();
  private readonly ledgerBoardSnapshotsByGroup = new Map<string, Map<number, LedgerTaskBoardSnapshot>>();
  private readonly ledgerBoardSignaturesByGroup = new Map<string, string>();

  ledger(id: string) {
    return new BotGroupTaskLedger(this.store.groupDir(id), id, {
      onTasksArchived: (taskIds) => {
        void this.activeInputs.cleanupArchivedTasks(id, taskIds);
      },
      onCommitted: (file) => {
        const nextSnapshots = extractLedgerTaskBoardSnapshots(file);
        const nextSig = buildLedgerSnapshotsSignature(nextSnapshots);
        const prevSig = this.ledgerBoardSignaturesByGroup.get(id);
        this.ledgerBoardSnapshotsByGroup.set(id, nextSnapshots);
        if (prevSig !== nextSig) {
          this.ledgerBoardSignaturesByGroup.set(id, nextSig);
          this.taskBoardStore.scheduleGroupSync(id);
        }

        const next = groupPetActivity(file);
        const prev = this.petResults.get(id);
        if (prev?.status === next.status && prev.at === next.at) return;
        this.petResults.set(id, next);
        this.emitGroupUpdate({ groupId: id, latestSeq: this.latestSeqByGroup.get(id) ?? 0,
          updatedAt: file.updatedAt, reason: "task-status" });
      },
    });
  }
  initializeLedger(id:string) {
    let ready = this.initialized.get(id);
    if (!ready) {
      ready = this.restoreLedger(id);
      this.initialized.set(id,ready);
    }
    return ready;
  }

  private async restoreLedger(id: string) {
    await this.activeInputs.recoverGroupOnStartup(id);
    const ledger = this.ledger(id);
    // 先读取消息索引触发待拍板自愈，再以权威活跃 pendingAsks 对账清理台账悬空 pendingAskSeqs。
    const index = await this.store.getStoredMessageIndex(id);
    const activePendingAskSeqs = new Set((index.pendingAsks ?? []).map((item) => item.seq));
    const group=await this.store.getGroup(id);
    const resume=!!group?.enabled && resolveTaskIsolationMode(group)==="enforced";
    const { pendingCallbacks, interrupted } = await ledger.recoverWithSummary(activePendingAskSeqs,resume);
    if(resume) await restoreReviewQueue({ledger,group,store:this.store,delivery:this.deliveryCoordinator,
      append:msg=>this.appendAndBroadcastMessage(id,msg),
      enabled:async botId=>!!(await this.taskBotStore.getBot(botId))?.enabled});
    if (!interrupted.length) return pendingCallbacks;
    // 消息和台账分开落盘。若消息刚写完即退出，按任务版本核对最近通知。
    const {tasks} = await ledger.read();
    const recoveryKey = interrupted.map(t => t.rootSeq + ":" + tasks[t.taskId]!.revision).join(",");
    const recent = await this.store.queryMessages(id, {limit: 20});
    if (!recent.messages.some(m => m.senderType === "system" && m.meta?.recoveryKey === recoveryKey)) {
      const stages = interrupted.map(t => "#" + t.rootSeq + (t.unfinishedBotIds.length ? " 未完成成员 " + t.unfinishedBotIds.join("、") : t.waitingSynthesis ? " 分支已齐待汇总" : " 执行中断"));
      const recoveryMsg = await this.appendAndBroadcastMessage(id, {
        senderType: "system", senderName: "群聊调度", kind: "stage_event",
        content: "重启后有未完成任务：" + stages.join("、") + "。请核对后回复“继续推进 #任务编号”，系统不会自动重跑。",
        meta: { recoveryKey, interruptedTasks: interrupted, sourceMessageSeqs: interrupted.map(t => t.rootSeq) },
      });
      const latestInterrupted = [...interrupted].sort((a, b) => b.rootSeq - a.rootSeq)[0];
      if (latestInterrupted) {
        await this.setGroupPauseState(id, {
          reason: "interrupted_recovery",
          summary: `服务重启后任务 #${latestInterrupted.rootSeq} 已暂停，可点击继续推进`,
          taskRootSeq: latestInterrupted.rootSeq,
          taskId: latestInterrupted.taskId,
          sourceSeq: recoveryMsg.seq,
          canContinue: true,
        }).catch(() => undefined);
      }
    }
    await ledger.write(f => {
      for (const {taskId} of interrupted) {
        const t = f.tasks[taskId];
        if (t?.status === "interrupted_by_restart" && t.revision === tasks[taskId]!.revision) {
          t.recoveryNotifiedAt = this.nowIso();
          t.revision++;
        }
      }
    });
    return pendingCallbacks;
  }

  async retrySynthesis(groupId:string, taskId:string, waveKey?:string, boardTaskId?: string) {
    const route = (this.humanRoutes.get(groupId) ?? Promise.resolve()).then(() => this.enqueueGroupSend(groupId, async () => {
      const group = await this.store.getGroup(assertValidGroupId(groupId));
      if (!group || !taskId.startsWith(groupId+":") || !/^[1-9]\d*$/.test(taskId.slice(groupId.length+1)))
        throw new BotGroupValidationError("找不到任务","synthesis_task_missing",404);
      if (!group.enabled || resolveTaskIsolationMode(group)!=="enforced")
        throw new BotGroupValidationError("当前群不支持继续汇总","synthesis_superseded",409);
      await this.initializeLedger(groupId);
      const available = new Set<string>();
      for (const m of group.members) if ((await this.taskBotStore.getBot(m.botId))?.enabled) available.add(m.botId);
      const rootSeq = Number(taskId.slice(groupId.length+1));
      const root = (await this.store.getMessagesBySeqs(groupId,[rootSeq])).get(rootSeq);
      if (boardTaskId) {
        const { task, snapshot } = await this.requireResumableTask(group, boardTaskId);
        if (task.resumeStrategy !== "retry_synthesis" || snapshot?.taskId !== taskId || snapshot.retryWaveKey !== waveKey)
          throw new BotGroupValidationError("任务状态已变化，请刷新看板", "botgroup_task_not_resumable", 400);
      }
      const retry = await this.ledger(groupId).retrySynthesis(taskId as BotGroupTaskId, waveKey, available);
      const ids = (status:string) => retry.branches.filter(b => b.status===status).map(b => b.botId);
      this.deliveryCoordinator.startChain({
        groupId, scope:retry.scope, senderName:"专家组汇合", content:root?.content || "请根据分支结果汇总",
        targetBotIds:[retry.botId], maxHops:group.orchestration.maxAutonomousHops,
        maxPingPongRounds:group.orchestration.maxPingPongRounds,
        synthesisRetry:{ hop:retry.hop, completedBotIds:ids("completed"), failedBotIds:ids("failed"),
          passedBotIds:ids("passed"), deferredAskUserBotIds:retry.deferredAskUserBotIds },
      });
      return {ok:true,taskId,waveKey:retry.scope.waveKey,synthesizerBotId:retry.botId};
    }));
    const barrier = route.then(()=>undefined,()=>undefined);
    this.humanRoutes.set(groupId,barrier);
    try { return await route; }
    finally { if (this.humanRoutes.get(groupId)===barrier) this.humanRoutes.delete(groupId); }
  }

  private restartReminderWatermarkPath(groupId: string): string {
    return path.join(this.store.groupDir(groupId), "restart-reminder-watermark.json");
  }

  /** 启动/重启时从磁盘按群读取 (taskId -> stateVersion) 去重水印，防跨进程重启丢失。 */
  private async loadRestartReminderWatermark(groupId: string): Promise<Map<string, string>> {
    const cached = this.restartReminderWatermarkByGroup.get(groupId);
    if (cached) return cached;
    const loaded = new Map<string, string>();
    try {
      const raw = await fs.readFile(this.restartReminderWatermarkPath(groupId), "utf8");
      const parsed = JSON.parse(raw) as { version?: unknown; entries?: unknown };
      if (parsed?.version === 1 && parsed.entries && typeof parsed.entries === "object" && !Array.isArray(parsed.entries)) {
        for (const [key, value] of Object.entries(parsed.entries as Record<string, unknown>)) {
          if (loaded.size >= 200) break;
          if (typeof key === "string" && typeof value === "string") {
            loaded.set(key, value);
          }
        }
      }
    } catch {
      // 文件不存在或损坏时安全回退为空水印。
    }
    this.restartReminderWatermarkByGroup.set(groupId, loaded);
    return loaded;
  }

  /** 原子持久化重启提醒去重水印（有界 ≤200 条，先写 .tmp 再 rename）。 */
  private async saveRestartReminderWatermark(groupId: string, watermark: Map<string, string>): Promise<void> {
    const bounded = new Map<string, string>([...watermark.entries()].slice(-200));
    this.restartReminderWatermarkByGroup.set(groupId, bounded);
    const filePath = this.restartReminderWatermarkPath(groupId);
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
      await fs.writeFile(
        tmpPath,
        `${JSON.stringify({ version: 1, updatedAt: this.nowIso(), entries: Object.fromEntries(bounded) }, null, 2)}\n`,
        { encoding: "utf8", mode: 0o600 },
      );
      await fs.rename(tmpPath, filePath);
    } catch {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    }
  }

  async getUnsettledTasksSummary(groupId: string, excludeHandoff?: string) {
    const group = await this.store.getGroup(assertValidGroupId(groupId));
    if (!group) throw new BotGroupValidationError("群不存在", "botgroup_not_found", 404);
    const taskIsolationMode = resolveTaskIsolationMode(group);
    const ledger = this.ledger(groupId);
    const records = await ledger.exists() ? Object.values((await ledger.read()).tasks) : [];
    const matched = records.filter(t => ["running", "waiting_user", "interrupted_by_restart", "needs_attention"].includes(t.status) &&
      (!excludeHandoff || t.identity.deployHandoffId !== excludeHandoff))
      .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt) || b.identity.rootSeq - a.identity.rootSeq);
    const tasks = matched.slice(0,20).map(summarizeTask);
    return {ok:true, groupId, taskIsolationMode, totalCount: matched.length, tasks};
  }

  /** 管理员手动清理/结案历史重启中断任务（单条/批量上限 50），落盘后立即同步任务看板防回弹。 */
  async settleInterruptedTasks(
    groupId: string,
    input: {
      mode?: "selected" | "all_safe";
      taskIds?: string[];
      expectedRevisions?: Record<string, number>;
      reason?: string;
    },
  ): Promise<{ conflict: false; body: { ok: true; groupId: string } & SettleInterruptedTasksResult } | {
    conflict: true;
    body: {
      ok: false;
      error: "botgroup_task_settle_conflict";
      message: string;
      conflicts: SettleInterruptedTasksResult["skipped"];
    };
  }> {
    const id = assertValidGroupId(groupId);
    const group = await this.store.getGroup(id);
    if (!group) throw new BotGroupValidationError("群不存在", "botgroup_not_found", 404);
    const mode = input.mode ?? "selected";
    const result = await this.ledger(id).settleInterruptedTasks(input);
    if (result.settled.length > 0) {
      await this.taskBoardStore.syncGroupNow(id, true).catch(() => undefined);
      this.emitGroupUpdate({
        groupId: id,
        latestSeq: this.latestSeqByGroup.get(id) ?? 0,
        updatedAt: this.nowIso(),
        reason: "task-status",
      });
    }
    if (mode === "selected" && result.settled.length === 0 && result.skipped.length > 0) {
      return {
        conflict: true,
        body: {
          ok: false,
          error: "botgroup_task_settle_conflict",
          message: result.skipped.length === 1
            ? "该任务状态已变更或存在活跃持有，无法结案"
            : "所选任务均无法结案，请刷新后重试",
          conflicts: result.skipped,
        },
      };
    }
    return {
      conflict: false,
      body: {
        ok: true,
        groupId: id,
        settled: result.settled,
        skipped: result.skipped,
      },
    };
  }

  private async admission(group:BotGroupConfig, forceInterrupt = false) {
    if (resolveTaskIsolationMode(group) !== "enforced") return;
    if (!this.initialized.has(group.id) && this.deliveryCoordinator.isGroupBusy(group.id))
      throw new BotGroupValidationError("旧回合尚未排空","botgroup_busy",503);
    await this.initializeLedger(group.id);
    const l = this.ledger(group.id);
    // uncertain 改为任务级隔离：普通新消息不再因历史 uncertain 锁死全群；
    // forceInterrupt 仍可一键清除全部 uncertain 任务，针对含 uncertain 目标任务的续跑/汇总在任务级拦截。
    if (forceInterrupt) {
      const f = await l.read();
      if (Object.values(f.tasks).some(taskHasUncertainIntent)) {
        await l.write(current => {
          for (const t of Object.values(current.tasks)) {
            if (taskHasUncertainIntent(t) && cancelRecord(t)) t.revision++;
          }
        });
      }
    }
    await l.ensureCapacity();
    return l;
  }

  private async admitNonPreemptiveTask<T>(group:BotGroupConfig, fn:(l?:BotGroupTaskLedger)=>Promise<T>) {
    if (this.sendGroupQueues.has(group.id) || this.humanRoutes.has(group.id)) return;
    return this.enqueueGroupSend(group.id,async()=>{
      const current = await this.store.getGroup(group.id);
      if (
        this.humanRoutes.has(group.id)
        || !current?.enabled
        || hasSubstantiveGroupSchedulingChange(group, current)
        || this.deliveryCoordinator.isGroupBusy(group.id)
      ) return;
      return fn(await this.admission(current));
    });
  }

  private async cancelTask(groupId:string,id:BotGroupTaskId) {
    if (!await this.ledger(groupId).update(id,undefined,cancelRecord)) return false;
    this.deliveryCoordinator.cancelTask(groupId,id);
    for (const [key,owner] of this.owners) {
      const c=this.memberAbortControllers.get(key);
      if (owner.scope.taskId===id && c?.signal===owner.signal) c.abort("schedule_timeout");
    }
    return true;
  }

  private readonly scheduledGenerationsByGroup = new Map<string, number>();
  private readonly botTurnQueues = new Map<string, Promise<unknown>>();
  private readonly workspaceWriteLock = new GroupWorkspaceWriteLock();
  /** 按群追踪研发/运维并发活跃状态与单调 epoch，供非研发越权写守卫判断是否安全自动回退。 */
  private readonly activeImplementerCountByGroup = new Map<string, number>();
  private readonly implementerEpochByGroup = new Map<string, number>();
  private readonly unsubscribeSessionEvents: () => void;
  private scheduleContext?: {
    store: ScheduleStore;
    refreshEngine: () => void;
  };

  private todoBusy(id: string) {
    return this.humanRoutes.has(id) || this.deliveryCoordinator.isGroupBusy(id)
      || this.getEffectiveLiveActivities(id).length > 0;
  }

  private async resolveTodoAttachments(groupId: string, refs: unknown, dispatch: boolean) {
    if (!Array.isArray(refs))
      throw new BotGroupValidationError("附件必须为数组", "botgroup_todo_invalid", 400);
    const ids = new Map<string, string>();
    for (const ref of refs) {
      const id = assertValidAttachmentId(typeof ref?.id === "string" ? ref.id : "");
      if (!ids.has(id)) ids.set(id, dispatch ? ref.originalName : id);
      if (ids.size > MAX_TODO_ATTACHMENTS)
        throw new BotGroupValidationError(`每条待办最多添加 ${MAX_TODO_ATTACHMENTS} 个附件`, "botgroup_todo_too_many_attachments", 400);
    }
    const live: SessionAttachment[] = [];
    const missing: string[] = [];
    if (!ids.size) return { live, missing };
    const dir = this.store.attachmentsDir(groupId);
    const readable = async (file: string) => {
      try {
        if (!(await fs.lstat(file)).isFile()) return false;
        await fs.access(file, fs.constants.R_OK);
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") console.warn("[群待办] 附件不可读", groupId, code);
        return false;
      }
    };
    for (const [id, name] of ids) {
      try {
        const meta = await readBotGroupAttachmentMeta(dir, groupId, id);
        if (!meta || (dispatch && !(await readable(meta.absolutePath)))) {
          if (!dispatch) throw new BotGroupValidationError("找不到该群附件", "botgroup_attachment_not_found", 400);
          missing.push(name);
          continue;
        }
        // 抽取文本属于可选副本，副本失效时仍保留可读的 Office 原件。
        if (dispatch && meta.extractedTextAbsolutePath && !(await readable(meta.extractedTextAbsolutePath))) {
          delete meta.extractedTextAbsolutePath;
          delete meta.extractedTextRelativePath;
          missing.push(name + "（抽取文本）");
        }
        live.push(meta);
      } catch (error) {
        if (!dispatch) throw error;
        console.warn("[群待办] 附件复检失败", groupId, id);
        missing.push(name);
      }
    }
    return { live, missing };
  }

  readonly todos = new BotGroupTodoService({
    resolveAttachments: (id, refs, dispatch) => this.resolveTodoAttachments(id, refs, dispatch),
    store: () => this.store,
    now: () => this.now(),
    busy: id => this.todoBusy(id),
    runtime: async group => {
      const member = group.members.find(m => m.isLead);
      const [index, bot] = await Promise.all([
        this.store.getMessageIndex(group.id),
        member && this.taskBotStore.getBot(member.botId),
      ]);
      return {
        enabled: group.enabled,
        lead: member && bot?.enabled ? { id: bot.id, name: bot.name, handle: member.handle } : undefined,
        pending: !!(index.pendingAsk || index.pendingAsks?.length)
          || this.getEffectiveLiveActivities(group.id).some(a => a.status === "waiting_approval"),
        busy: this.todoBusy(group.id),
      };
    },
    tree: g => g.workspaceMode === "office_doc_only" ? Promise.resolve(undefined) : (g.worktreeMode === "direct" ? Promise.resolve(g.workspacePath) : this.getActiveGroupWorktreePath(g)),
    broadcast: (id,event) => this.broadcast(id,event),
    append: (id,input) => this.appendAndBroadcastMessage(id,input),
    start: input => {
      this.interruptedChatGroups.delete(input.groupId);
      this.deliveryCoordinator.startChain(input);
    },
    manual: (id,job) => this.enqueueGroupSend(id,job),
    auto: (g,job) => this.admitNonPreemptiveTask(g,job),
    admission: g => this.admission(g),
    ledger: id => this.ledger(id),
  });

  constructor(options: BotGroupServiceOptions) {
    this.store = options.store;
    this.getDeployVerificationMaxHops = options.getDeployVerificationMaxHops ?? (() => DEFAULT_DEPLOY_VERIFICATION_MAX_HOPS);
    this.taskBotStore = options.taskBotStore;
    this.worklog = options.worklog;
    this.sessions = options.sessions;
    this.resolveAntigravityHomeDir = options.resolveAntigravityHomeDir;
    this.flushSessions = options.flushSessions;
    this.providers = options.providers;
    this.fetchImpl = options.fetchImpl;
    this.validateWorkspacePath = options.validateWorkspacePath;
    this.memoryBridge = options.memoryBridge;
    this.accountFailover = options.accountFailover;
    this.botGroupActionToolPolicy = options.botGroupActionToolPolicy;
    this.actionSampler = options.botGroupActionRepairEnabled === false ? undefined : options.actionSampler;
    this.botGroupActionToolsEnabled = options.botGroupActionToolsEnabled !== false;
    this.claimMemoryToolCalls = options.claimMemoryToolCalls;
    this.notifyPushRaw = options.onPushStatus;
    const notify = options.onPushStatus;
    if (notify) {
      this.onPushStatus = (id, status, detail) => {
        // 失败是本轮终态，其他成员的节流广播不能将它改回运行中或完成。
        if (this.lastPush.get(id) === "failed") {
          if (status === "waiting_decision" || status === "waiting_approval") {
            notify(id, status, detail);
          }
          return;
        }
        if (status === "completed") {
          // 延迟广播可能重复到达，只结束已通知过的轮次。
          if (this.deferredFailedPush.has(id) || !this.lastPush.delete(id)) return;
        } else {
          this.lastPush.set(id, status);
        }
        // 待拍板/待审批期间发生失败时记下补发标记，避免覆盖仍需用户处理的卡片。
        if (status === "failed" && (this.pendingPushAsks.has(id) || this.hasPendingPushApproval(id))) {
          this.deferredFailedPush.add(id);
          return;
        }
        notify(id, status, detail);
      };
    }
    this.onRouterUsage = options.onRouterUsage;
    this.onBotTurnCompleted = options.onBotTurnCompleted;
    this.collectTurnDeliverables = options.collectTurnDeliverables;
    this.aiDraftFallbackWorkspacePath = options.aiDraftFallbackWorkspacePath;
    this.resolveDefaultSenderName = options.resolveDefaultSenderName;
    this.ensureWorktreeImpl = options.ensureWorktree ?? ensureGroupWorktree;
    this.inspectWorktreeImpl = options.inspectWorktree ?? inspectExistingGroupWorktree;
    this.refreshWorktreeIfCleanImpl = options.refreshWorktreeIfClean ?? refreshGroupWorktreeIfClean;
    this.removeWorktreeImpl = options.removeWorktree ?? removeGroupWorktree;
    this.now = options.now ?? (() => new Date());
    this.aiCommitCoordinator = new BotGroupAiCommitCoordinator(this.now);
    this.concurrencyGate = new BotGroupConcurrencyGate({
      maxPerBotConcurrency: Math.max(1, options.maxPerBotConcurrency ?? BOTGROUP_DEFAULT_PER_BOT_CONCURRENCY),
      maxGlobalConcurrency: Math.max(1, options.maxGlobalConcurrency ?? BOTGROUP_DEFAULT_GLOBAL_CONCURRENCY),
    });
    // 默认不设协作群单轮墙钟硬顶，仅在显式传入正整数时启用超时策略。
    this.maxTurnWallClockMs =
      typeof options.maxTurnWallClockMs === "number" &&
      Number.isInteger(options.maxTurnWallClockMs) &&
      options.maxTurnWallClockMs > 0
        ? options.maxTurnWallClockMs
        : undefined;

    this.deliveryCoordinator = new BotGroupDeliveryCoordinator(
      (ctx) => this.executeDeliveryBatch(ctx),
      this.now,
      (groupId) => {
        this.todos.scheduler.activity(groupId);
        // 成员先退场、投递稍后结束时，首个节流窗口仍忙；空闲后补发待决失败或唯一完成通知。
        const last = this.lastPush.get(groupId);
        if (this.deferredFailedPush.has(groupId)) {
          if (!this.pendingPushAsks.has(groupId) && !this.hasPendingPushApproval(groupId)) {
            this.deferredFailedPush.delete(groupId);
            this.lastPush.delete(groupId);
            this.notifyPushRaw?.(groupId, "failed");
          }
        } else if (last === "failed") {
          this.lastPush.delete(groupId);
        } else if (last && !this.pendingPushAsks.has(groupId)) {
          this.scheduleLiveBroadcast(groupId);
        }
        this.taskCallbacks.schedule(groupId);
        void this.memoryBridge?.flushBatchGroup?.(groupId);
      },
      (event) => this.handleAllPassedChain(event),
      (groupId) => this.scheduleLiveBroadcast(groupId),
      (event) => this.handleDeliveryGuardBlocked(event),
      {
        metrics: this.schedulingMetrics,
        onAutoForwardWave: (event) => this.handleAutoForwardWave(event),
      },
    );

    this.unsubscribeSessionEvents = this.sessions.onSessionEvent((msg) => {
      this.handleSessionEvent(msg);
    });

    this.interrupts = new BotGroupInterruptCoordinator({
      bindings: this.activeBindingsBySessionId,
      controllers: this.memberAbortControllers,
      live: this.liveActivitiesByGroup,
      delivery: this.deliveryCoordinator,
      interruptSession: (sessionId) => this.sessions.interruptSession(sessionId),
      clearLiveStreams: (groupId, botId) => {
        if (botId) {
          this.liveStreamStore.clearBotTurns(groupId, botId, this.nowIso());
        } else {
          this.liveStreamStore.clearGroup(groupId, this.nowIso());
        }
      },
      flushNow: (groupId) => this.broadcastLiveSnapshotNow(groupId),
      timeoutMs: options.interruptSessionTimeoutMs,
    });

    this.activeInputs = new BotGroupActiveInputBridge({
      groupStore: this.store,
      taskBotStore: this.taskBotStore,
      getLedger: (gid) => this.ledger(gid),
      getLiveActivities: (gid) => this.getEffectiveLiveActivities(gid),
      broadcast: (gid, event) => this.broadcast(gid, event),
      antigravityClient: options.antigravityClient,
      env: options.activeInputEnv,
    });

    this.taskBoardStore = new BotGroupTaskBoardStore({
      groupStore: this.store,
      taskBotStore: this.taskBotStore,
      getLiveActivities: (gid, members) => this.getEffectiveLiveActivities(gid, members),
      getLedgerTaskSnapshots: (gid) => this.ledgerBoardSnapshotsByGroup.get(gid),
      onLedgerSnapshotsLoaded: (gid, snapshots) => {
        if (!this.ledgerBoardSnapshotsByGroup.has(gid)) {
          this.ledgerBoardSnapshotsByGroup.set(gid, snapshots);
          this.ledgerBoardSignaturesByGroup.set(gid, buildLedgerSnapshotsSignature(snapshots));
        }
      },
      onBoardChanged: (gid, boardVersion) => {
        this.taskCallbacks.schedule(gid);
        this.broadcast(gid, {
          type: "task_board_changed",
          groupId: gid,
          payload: { groupId: gid, boardVersion, serverBootId: this.taskBoardStore.serverBootId },
          at: this.nowIso(),
        });
      },
      now: this.now,
    });
    this.taskCallbacks = new BotGroupTaskCallbacks(this.taskBoardStore, this.store,
      id => this.deliveryCoordinator.isGroupBusy(id) || this.getEffectiveLiveActivities(id).length > 0);
    this.taskCallbacks.receiveCrossGroup = (input) => this.receiveCrossGroupCallback(input);
  }

  /** 当本链全部被唤醒成员均输出 [PASS] 且无法继续由 Lead 兜底时，向群公屏补发清晰提示避免静默停摆。 */
  private async handleAllPassedChain(event: BotGroupAllPassedEvent): Promise<void> {
    const group = await this.store.getGroup(event.groupId).catch(() => undefined);
    if (!group) return;
    const names: string[] = [];
    for (const botId of event.passedBotIds) {
      const bot = await this.taskBotStore.getBot(botId).catch(() => undefined);
      names.push(bot?.name?.trim() || botId);
    }
    const namesText = names.length > 0 ? names.join("、") : "相关成员";
    const allPassedMsg = await this.appendAndBroadcastMessage(group.id, {
      senderType: "system",
      senderName: "群聊调度",
      kind: "stage_event",
      content: `本轮接单成员（${namesText}）均已跳过（[PASS]），当前暂无成员直接回应。如需指定人选继续处理，请直接 @对应成员 或补充具体需求。`,
      meta: {
        allPassedFallback: true,
        passedBotIds: event.passedBotIds,
        ...(event.parallelWaveId ? { parallelWaveId: event.parallelWaveId } : {}),
      },
    }).catch(() => undefined);
    await this.setGroupPauseState(group.id, {
      reason: "all_passed",
      summary: "当前成员均已跳过本轮，请 @指定成员 或补充具体说明后继续",
      ...(allPassedMsg ? { sourceSeq: allPassedMsg.seq } : {}),
      canContinue: false,
    }).catch(() => undefined);
  }

  private async handleDeliveryGuardBlocked(event: BotGroupDeliveryGuardEvent): Promise<void> {
    let extCount = this.pauseExtensionCountByGroup.get(event.groupId) ?? 0;
    if (event.reason === "max_hops" && event.taskId) {
      await this.ledger(event.groupId).update(event.taskId, undefined, (t) => {
        extCount = t.pauseExtensionCount ?? 0;
        const wave = event.parallelWaveId ? t.waves[event.parallelWaveId] : undefined;
        if (wave && wave.synthesisState !== "settled") {
          wave.synthesisState = "attention";
        }
        if (t.status === "running" || t.status === "waiting_user") {
          t.status = "needs_attention";
          t.attentionReason = "max_hops";
        }
      }).catch(() => undefined);
    }
    const guardMsg = await this.appendAndBroadcastMessage(event.groupId, {
      senderType: "system",
      senderName: "群聊调度",
      kind: "stage_event",
      content: `${event.detail} 如需继续，可直接回复你的指示。`,
      meta: {
        autonomousGuard: event.reason,
        generation: event.generation,
        ...(event.taskId ? { taskId: event.taskId } : {}),
        ...(event.parallelWaveId ? { parallelWaveId: event.parallelWaveId } : {}),
      },
    }).catch(() => undefined);
    const canContinue = extCount < BOTGROUP_MAX_PAUSE_EXTENSIONS;
    const taskRootSeq = event.taskId ? Number(event.taskId.split(":").at(-1)) : undefined;
    await this.setGroupPauseState(event.groupId, {
      reason: "hop_limit",
      summary: canContinue
        ? "本轮协作已达自动推进上限，确认无误后可点击继续"
        : "已达连续顺延上限，请补充具体指令或 @指定成员 后继续",
      ...(Number.isSafeInteger(taskRootSeq) && (taskRootSeq ?? 0) > 0 ? { taskRootSeq } : {}),
      ...(event.taskId ? { taskId: event.taskId } : {}),
      ...(event.parallelWaveId ? { waveKey: event.parallelWaveId } : {}),
      ...(guardMsg ? { sourceSeq: guardMsg.seq } : {}),
      extensionCount: extCount,
      canContinue,
    }).catch(() => undefined);
  }

  /** O(1) 持久化并广播群停摆状态（用于三通道权威同步）。 */
  private async setGroupPauseState(
    groupId: string,
    input: Omit<BotGroupPauseState, "id" | "pausedAt">,
  ): Promise<BotGroupPauseState | null> {
    const nowIso = this.nowIso();
    const seqPart = input.sourceSeq ?? Date.now();
    const state: BotGroupPauseState = {
      ...input,
      id: `pause_${seqPart}_${input.reason}`,
      summary: input.summary.trim().slice(0, 80),
      pausedAt: nowIso,
    };
    const saved = await this.store.setPauseState(groupId, state, nowIso);
    this.broadcast(groupId, {
      type: "pause_updated",
      groupId,
      payload: { pauseState: saved },
      at: nowIso,
    });
    return saved;
  }

  /** 原子清空群停摆状态并广播 pause_updated: null。 */
  private async clearGroupPauseState(groupId: string, onlyRoot?: number): Promise<void> {
    const idx = await this.store.getMessageIndex(groupId).catch(() => undefined);
    if (!idx?.pauseState || (onlyRoot !== undefined && idx.pauseState.taskRootSeq !== onlyRoot)) return;
    const nowIso = this.nowIso();
    await this.store.setPauseState(groupId, null, nowIso).catch(() => undefined);
    this.broadcast(groupId, {
      type: "pause_updated",
      groupId,
      payload: { pauseState: null },
      at: nowIso,
    });
  }

  /**
   * WP2：并行波次全部成功且声明了 onAllSettled 时的确定性直推处理器。
   * 严格校验目标成员、台账状态、无 pending ask、无 suggestions 后原子结案原波次并创建下一跳波次；
   * 任一条件不满足立即返回 { ok: false }，由调度器 100% 无缝回退标准 Fan-in 给原收口人。
   */
  private async handleAutoForwardWave(
    event: BotGroupAutoForwardWaveEvent,
  ): Promise<BotGroupAutoForwardWaveResult> {
    const group = await this.store.getGroup(event.groupId).catch(() => undefined);
    if (!group || !group.enabled) {
      return { ok: false, reason: "协作群不可用" };
    }
    const targetMember = group.members.find((m) => m.botId === event.spec.toBotId);
    const targetBot = targetMember ? await this.taskBotStore.getBot(targetMember.botId).catch(() => undefined) : undefined;
    if (!targetMember || !targetBot || !targetBot.enabled) {
      return { ok: false, reason: "直推目标成员不可用" };
    }
    const senderMember = group.members.find((m) => m.botId === event.synthesizerBotId);
    const senderBot = await this.taskBotStore.getBot(event.synthesizerBotId).catch(() => undefined);
    const senderName = senderBot?.name?.trim() || senderMember?.handle || "专家组直推";

    const ledger = event.scope ? this.ledger(event.groupId) : undefined;
    let branchSeqByBotId = new Map<string, number>();
    let branchSeqs: number[] = [];
    if (ledger && event.scope) {
      try {
        const task = await ledger.getTask(event.scope.taskId);
        const wave = task.waves[event.scope.waveKey];
        if (task.status !== "running") return { ok: false, reason: "任务状态非 running" };
        if (task.pendingAskSeqs.length > 0) return { ok: false, reason: "存在未决拍板" };
        if (!wave || wave.synthesisState !== "waiting") return { ok: false, reason: "波次状态不可直推" };
        if (wave.suggestions.length > 0) return { ok: false, reason: "存在待汇总建议" };
        for (const botId of wave.participantBotIds) {
          const outcome = wave.branchResults[botId];
          if (!outcome || outcome.status !== "completed" || typeof outcome.resultSeq !== "number") {
            return { ok: false, reason: "存在未完成分支证据" };
          }
          branchSeqByBotId.set(botId, outcome.resultSeq);
          branchSeqs.push(outcome.resultSeq);
        }
      } catch {
        return { ok: false, reason: "台账读取失败" };
      }
    }

    const branchSummaries: Array<{ botId: string; botName: string; resultSeq?: number; content?: string }> = [];
    for (const botId of event.completedBotIds) {
      const bot = await this.taskBotStore.getBot(botId).catch(() => undefined);
      const botName = bot?.name?.trim() || botId;
      const resultSeq = branchSeqByBotId.get(botId);
      let content: string | undefined;
      if (typeof resultSeq === "number") {
        const page = await this.store.queryMessages(event.groupId, { aroundSeq: resultSeq, limit: 1 }).catch(() => undefined);
        const msg = page?.messages.find((m) => m.seq === resultSeq);
        content = msg?.content;
      }
      branchSummaries.push({ botId, botName, resultSeq, content });
    }

    const forwardTask = buildAutoForwardTaskSummary({
      task: event.spec.task,
      branches: branchSummaries,
    });

    // 先完成台账原子校验与下跳波次创建，确认提交成功后再广播公屏 stage_event，彻底杜绝回退时留下「幽灵直推消息」。
    let nextScope: DeliveryScope | undefined;
    let createdIntentIds: string[] = [];
    if (ledger && event.scope) {
      try {
        const committed = await ledger.update(event.scope.taskId, undefined, (t) => {
          const w = t.waves[event.scope!.waveKey];
          if (
            t.status !== "running"
            || t.pendingAskSeqs.length > 0
            || !w
            || w.synthesisState !== "waiting"
            || w.suggestions.length > 0
          ) {
            throw new Error("auto_forward_state_changed");
          }
          w.synthesisState = "settled";
          if (!w.dispatchedTargets.includes(targetBot.id)) {
            w.dispatchedTargets.push(targetBot.id);
          }
          const nextIntents = addWave(
            t,
            [targetBot.id],
            `autofwd:${event.parallelWaveId}:${this.now().getTime()}`,
            "queue",
            event.hop,
            event.synthesizerBotId,
          );
          return {
            scope: deliveryScope(t, nextIntents),
            intentIds: nextIntents.map((i) => i.intentId),
          };
        }, true);
        nextScope = committed.scope;
        createdIntentIds = committed.intentIds;
      } catch {
        return { ok: false, reason: "台账原子推进冲突" };
      }
    }

    const stageMsg = await this.appendAndBroadcastMessage(event.groupId, {
      senderType: "system",
      senderName: "群聊调度",
      kind: "stage_event",
      content: `上游 ${event.completedBotIds.length} 路并行任务已全部完成，已按预设自动直推给「${targetBot.name}」。`,
      meta: {
        autoForwarded: true,
        waveKey: event.parallelWaveId,
        targetBotId: targetBot.id,
        branchSeqs,
        ...(event.scope ? { taskId: event.scope.taskId } : {}),
      },
    });

    if (ledger && event.scope) {
      const createdSet = new Set(createdIntentIds);
      await ledger.update(event.scope.taskId, undefined, (t) => {
        const w = t.waves[event.scope!.waveKey];
        if (w) w.synthesisResultSeq = stageMsg.seq;
        for (const intent of t.intents) {
          if (createdSet.has(intent.intentId) && intent.sourceMessageSeq === undefined) {
            intent.sourceMessageSeq = stageMsg.seq;
          }
        }
      }).catch(() => undefined);
    }

    return {
      ok: true,
      task: forwardTask,
      fromName: senderName,
      fromHandle: senderMember?.handle,
      ...(nextScope ? { scope: nextScope } : {}),
      sourceMessageSeq: stageMsg.seq,
    };
  }

  /**
   * 停机前置通知：在底层 runtime shutdown 之前先行中止在途成员等待，
   * 避免 SIGTERM 停机顺序竞态让计划内重启误落 failed 或误弹重启中断红字。
   */
  beginShutdown(): void {
    for (const controller of this.memberAbortControllers.values()) {
      controller.abort("service_destroy");
    }
    this.memberAbortControllers.clear();
  }

  dispose(): Promise<void> {
    this.deliveryCoordinator.dispose();
    this.todos.scheduler.dispose();
    this.unsubscribeSessionEvents();
    const pendingBoardWrites = this.taskBoardStore.dispose();
    this.interrupts.dispose();
    this.beginShutdown();
    for (const timer of this.liveThrottleTimers.values()) {
      clearTimeout(timer);
    }
    this.liveThrottleTimers.clear();
    this.lastPush.clear();
    this.deferredFailedPush.clear();
    this.pendingPushAsks.clear();
    this.liveStreamStore.dispose();
    return pendingBoardWrites;
  }

  /** 判断当前底层 gateway_restart 中断是否精确属于尚未过期的计划内自重启任务。 */
  private async isPlannedRestartInterruption(input: {
    groupId: string;
    botId: string;
    taskScope?: ActiveTurnTaskScope;
    sourceMessageSeqs?: readonly number[];
    steeredSeqs?: readonly number[];
  }): Promise<boolean> {
    if (!input.taskScope) return false;
    const record = await readDeployPending(path.dirname(this.store.rootDir)).catch(() => null);
    if (!record || record.phase !== "restarting") return false;
    const expiresMs = Date.parse(record.expiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs <= this.now().getTime()) return false;
    if (!record.groupId || record.groupId !== input.groupId) return false;
    if (typeof record.sourceSeq !== "number" || !Number.isSafeInteger(record.sourceSeq) || record.sourceSeq <= 0) {
      return false;
    }
    const opsBotId = record.opsBotId?.trim();
    if (!opsBotId || opsBotId !== input.botId) return false;
    const sourceSeq = record.sourceSeq;
    return (
      input.taskScope.rootSeq === sourceSeq
      || Boolean(input.sourceMessageSeqs?.includes(sourceSeq))
      || Boolean(input.steeredSeqs?.includes(sourceSeq))
    );
  }

  /**
   * 快路径只读核查：仅当候选任务处于 failed 且含 opsBotId 失败意图时（正常路径 0 次额外磁盘读），
   * 回查对应消息元数据，仅放行确证为 gateway_restart 中断而非业务失败的 resultMessageSeq（最多 16 条）。
   */
  private async collectRestartInterruptedResultSeqs(
    groupId: string,
    sourceSeq: number,
    opsBotId?: string,
  ): Promise<ReadonlySet<number> | undefined> {
    const normalizedOpsBotId = opsBotId?.trim();
    if (!normalizedOpsBotId) return undefined;
    const ledger = this.ledger(groupId);
    if (!(await ledger.exists())) return undefined;
    const file = await ledger.read().catch(() => undefined);
    if (!file) return undefined;
    const candidateSeqs = new Set<number>();
    for (const t of Object.values(file.tasks)) {
      if (t.identity.origin !== "human") continue;
      if (t.status !== "failed" || t.pendingAskSeqs.length > 0 || t.callback) continue;
      const linked = t.identity.rootSeq === sourceSeq
        || t.intents.some((i) => i.sourceMessageSeq === sourceSeq || i.steeredMessageSeqs?.includes(sourceSeq));
      if (!linked) continue;
      for (const intent of t.intents) {
        if (intent.status === "failed" && intent.targetBotId === normalizedOpsBotId && intent.resultMessageSeq) {
          candidateSeqs.add(intent.resultMessageSeq);
          if (candidateSeqs.size >= 16) break;
        }
      }
      if (candidateSeqs.size >= 16) break;
    }
    if (candidateSeqs.size === 0) return undefined;
    const verified = new Set<number>();
    for (const seq of candidateSeqs) {
      const page = await this.store.queryMessages(groupId, { aroundSeq: seq, limit: 1 }).catch(() => undefined);
      const msg = page?.messages.find((item) => item.seq === seq);
      if (!msg) continue;
      const isOpsMessage = msg.senderType === "system"
        ? msg.meta?.botId === normalizedOpsBotId
        : msg.senderBotId === normalizedOpsBotId;
      if (!isOpsMessage) continue;
      const failureReason = typeof msg.meta?.failureReason === "string" ? msg.meta.failureReason.trim() : "";
      const isRestartReason = failureReason === GATEWAY_RESTART_FAILURE_REASON
        || msg.meta?.interruptionReason === "gateway_restart";
      if (isRestartReason) {
        verified.add(seq);
      }
    }
    return verified.size > 0 ? verified : undefined;
  }

  /** 绑定全局调度引擎，使协作群能够承载定时任务并支持群聊内自然语言自调度。 */
  attachScheduleContext(context: {
    store: ScheduleStore;
    refreshEngine: () => void;
  }): void {
    this.scheduleContext = context;
  }

  /** 等待群内全部异步自主协作任务空闲。 */
  async waitForIdle(): Promise<void> {
    while (this.deliveryCoordinator.isAnyBusy()) {
      await this.deliveryCoordinator.waitIdle();
    }
  }

  /**
   * 计划内自重启交接完成回调：
   * 1. 推进 opsBotId 的 lastSeenSeq >= sourceSeq，切断重启后重放旧拍板指令；
   * 2. 向群内投递 1 条结构化重启完成回执；
   * 3. 仅当校验一致、群当前空闲且存在有效运维成员时，派发 1 次带只读护栏的验收回合。
   */
  async handleDeployPendingCompleted(
    record: DeployPendingRecord,
    runtimeInfo: {
      commitMatched: boolean;
      runningCommit?: string;
      newPid: number;
      buildVerification?: "verified" | "mismatch" | "missing";
    },
    options?: { autoVerifyTurn?: boolean },
  ): Promise<void> {
    if (!record.groupId) return;
    const group = await this.store.getGroup(record.groupId).catch(() => undefined);
    if (!group) return;

    if (resolveTaskIsolationMode(group) !== "enforced" && record.opsBotId && typeof record.sourceSeq === "number" && record.sourceSeq > 0) {
      const memberSessions = await this.store.getMemberSessions(group.id).catch(() => undefined);
      const prev = memberSessions?.[record.opsBotId];
      if (prev) {
        await this.store.saveMemberSession(group.id, {
          ...prev,
          lastSeenSeq: Math.max(prev.lastSeenSeq, record.sourceSeq),
          updatedAt: this.nowIso(),
        }).catch(() => undefined);
      } else {
        await this.store.saveMemberSession(group.id, {
          botId: record.opsBotId,
          sessionId: "",
          provider: "codex",
          bootstrapHash: "",
          lastSeenSeq: record.sourceSeq,
          turnCount: 0,
          updatedAt: this.nowIso(),
        }).catch(() => undefined);
      }
    }

    const expectedShort = record.targetCommit.slice(0, 8);
    const actualShort = runtimeInfo.runningCommit ? runtimeInfo.runningCommit.slice(0, 8) : "unknown";
    const verifyTag = runtimeInfo.buildVerification ? `，buildVerification=${runtimeInfo.buildVerification}` : "";
    const notice = runtimeInfo.commitMatched
      ? `计划内重启完成：目标提交 ${expectedShort} 已在新进程 PID ${runtimeInfo.newPid} 运行（runningCommit=${actualShort}${verifyTag}）。`
      : `重启已完成但运行版本核验未通过（期望 ${expectedShort}，读取 ${actualShort}${verifyTag}，PID ${runtimeInfo.newPid}），已终止自动重试，请运维只读诊断。`;

    let reminder = "";
    if (resolveTaskIsolationMode(group) === "enforced") {
      // 计划内重启且新进程提交一致时，先自动结案由本次重启触发的原发布任务，避免每次发布遗留 1 条“重启中断”。
      // 并发无关任务与其他队友未完成分支不受影响，继续由 initializeLedger 标为 interrupted_by_restart 提醒核对。
      if (runtimeInfo.commitMatched && typeof record.sourceSeq === "number" && record.sourceSeq > 0) {
        const restartInterruptedResultSeqs = await this.collectRestartInterruptedResultSeqs(
          group.id,
          record.sourceSeq,
          record.opsBotId,
        );
        const settled = await this.ledger(group.id).settlePlannedRestartTask({
          sourceSeq: record.sourceSeq,
          ...(record.opsBotId ? { opsBotId: record.opsBotId } : {}),
          ...(restartInterruptedResultSeqs ? { restartInterruptedResultSeqs } : {}),
        });
        if (settled.length > 0) {
          const idx = await this.store.getMessageIndex(group.id).catch(() => undefined);
          if (
            idx?.pauseState?.reason === "interrupted_recovery"
            && idx.pauseState.taskId
            && settled.some((item) => item.taskId === idx.pauseState?.taskId)
          ) {
            await this.clearGroupPauseState(group.id);
          }
        }
      }
      await this.initializeLedger(group.id);
      const { tasks, totalCount } = await this.getUnsettledTasksSummary(group.id, record.handoffId);
      const labels: Record<string,string> = {running:"执行中", waiting_user:"待拍板",
        interrupted_by_restart:"重启中断", needs_attention:"待核对"};
      const prevWatermark = await this.loadRestartReminderWatermark(group.id);
      const deduped = formatDeduplicatedRestartReminder({
        tasks: tasks.map((t) => ({
          taskId: t.taskId,
          rootSeq: t.rootSeq,
          status: t.status,
          waitingSynthesis: t.waitingSynthesis,
          stateVersion: `${t.status}:${t.revision ?? 0}`,
          label: t.waitingSynthesis ? "待汇总" : (labels[t.status] ?? t.status),
        })),
        totalCount,
        previousWatermark: prevWatermark,
      });
      await this.saveRestartReminderWatermark(group.id, deduped.nextWatermark);
      reminder = deduped.text;
    }
    const noticeMsg = await this.appendAndBroadcastMessage(group.id, {
      senderType: "system",
      senderName: "群聊调度",
      kind: "stage_event",
      content: notice + reminder,
      meta: {
        deployHandoff: {
          handoffId: record.handoffId,
          targetCommit: expectedShort,
          ...(runtimeInfo.runningCommit ? { runningCommit: runtimeInfo.runningCommit } : {}),
          newPid: runtimeInfo.newPid,
          commitMatched: runtimeInfo.commitMatched,
          ...(runtimeInfo.buildVerification ? { buildVerification: runtimeInfo.buildVerification } : {}),
        },
      },
    });

    if (
      runtimeInfo.commitMatched
      && options?.autoVerifyTurn !== false
      && record.opsBotId
      && group.enabled !== false
      && group.members.some((m) => m.botId === record.opsBotId)
      && !this.deliveryCoordinator.isGroupBusy(group.id)
    ) {
      const opsBot = await this.taskBotStore.getBot(record.opsBotId).catch(() => undefined);
      if (opsBot && opsBot.enabled !== false) {
        const verifyGuard = `[SYSTEM: DEPLOY_HANDOFF_VERIFIED] 目标提交 ${expectedShort} 已完成计划内重启并运行于 PID ${runtimeInfo.newPid}（runningCommit=${actualShort}）。本轮严禁再次执行 git merge / git push / build / restart，仅做只读运行态与接口验收。`;
        await this.admitNonPreemptiveTask(group,async l=>{
          if (l && Object.values((await l.read()).tasks).some(t=>t.identity.deployHandoffId===record.handoffId)) return;
          const task = await l?.createTask({groupId:group.id,rootSeq:noticeMsg.seq,taskId:`${group.id}:${noticeMsg.seq}`,
            origin:"deploy_verify",deployHandoffId:record.handoffId},[opsBot.id],noticeMsg.id);
          this.deliveryCoordinator.startChain({
          scope:task && deliveryScope(task),
          groupId: group.id,
          senderName: "群聊调度",
          content: `${verifyGuard}验收通过后收口或交棒 Lead。`,
          targetBotIds: [opsBot.id],
          maxHops: this.getDeployVerificationMaxHops(),
          maxPingPongRounds: group.orchestration.maxPingPongRounds ?? BOTGROUP_DEFAULT_PINGPONG_LIMIT,
          handoffInstruction: verifyGuard,
          fanInEnabled: false,
          sourceMessageSeq: noticeMsg.seq,
        });
        });
      }
    }
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  subscribe(groupId: string, listener: (event: BotGroupStreamEvent) => void): () => void {
    const id = assertValidGroupId(groupId);
    let set = this.streamListeners.get(id);
    if (!set) {
      set = new Set();
      this.streamListeners.set(id, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.streamListeners.delete(id);
      }
    };
  }

  /** 订阅全局轻量群变更通知，供 /ws 与 /console-ws 替代客户端高频全量轮询。 */
  onGroupUpdate(listener: (notice: {
    groupId: string;
    latestSeq: number;
    updatedAt: string;
    reason: string;
    boardVersion?: number;
    serverBootId?: string;
  }) => void): () => void {
    this.groupUpdateListeners.add(listener);
    return () => {
      this.groupUpdateListeners.delete(listener);
    };
  }

  private emitGroupUpdate(notice: {
    boardVersion?: number;
    serverBootId?: string;
    groupId: string;
    latestSeq: number;
    updatedAt: string;
    reason: string;
  }): void {
    for (const listener of this.groupUpdateListeners) {
      try {
        listener(notice);
      } catch {
        // 单个订阅者异常不影响其他监听者或群主流程。
      }
    }
  }

  private broadcast(groupId: string, event: BotGroupStreamEvent): void {
    if (["message", "live", "ask_updated", "group"].includes(event.type)) this.todos.scheduler.activity(groupId);
    if (event.type === "message" && typeof event.seq === "number") {
      this.latestSeqByGroup.set(groupId, event.seq);
    } else if (event.type === "group" && event.payload && typeof event.payload === "object") {
      const stats = (event.payload as { stats?: { latestSeq?: unknown } }).stats;
      if (typeof stats?.latestSeq === "number") {
        this.latestSeqByGroup.set(groupId, stats.latestSeq);
      }
    }
    const listeners = this.streamListeners.get(groupId);
    if (listeners && listeners.size > 0) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch {
          // 单个客户端断开不影响其他订阅者。
        }
      }
    }
    if (event.type !== "ping" && event.type !== "live_delta") {
      const latestSeq = typeof event.seq === "number"
        ? event.seq
        : (this.latestSeqByGroup.get(groupId) ?? 0);
      this.emitGroupUpdate({
        groupId,
        latestSeq,
        updatedAt: event.at,
        reason: event.type,
        ...(event.type === "task_board_changed" ? this.taskBoardStore.version : {}),
      });
    }
  }

  /** SSE 建连/重连补发当前活跃流式气泡的首帧 replace 快照。 */
  getLiveStreamSnapshots(groupId: string): BotGroupStreamEvent[] {
    return this.liveStreamStore.getSnapshotEvents(groupId, this.nowIso());
  }

  /** 正式 message 广播后原子收口：先取消挂起 live_delta 定时器并清流，再清理 live。 */
  private finishLiveTurnAfterMessage(groupId: string, turnId: string): void {
    this.liveStreamStore.settleAfterMessage(groupId, turnId);
    this.setLiveActivity(groupId, turnId, undefined);
  }

  /** 无消息落盘路径（失败 / 取消 / 纯 [PASS]）先广播 clear，再清理 live。 */
  private clearLiveTurn(groupId: string, turnId: string): void {
    this.liveStreamStore.clearTurn(groupId, turnId, this.nowIso());
    this.setLiveActivity(groupId, turnId, undefined);
  }

  private readonly worktreeCleanups = new Map<string, Promise<void>>();

  async withIdleWorktree(id: string, work: () => Promise<void>): Promise<void> {
    if (this.worktreeCleanups.has(id) || this.humanRoutes.has(id) || this.sendGroupQueues.has(id) || this.getEffectiveLiveActivities(id).length
      || this.activeImplementerCountByGroup.has(id) || [...this.botTurnQueues.keys()].some(key => key.startsWith(id + ":"))) return;
    const job = Promise.resolve().then(work);
    this.worktreeCleanups.set(id, job);
    try { await job; } finally { this.worktreeCleanups.delete(id); }
  }

  private getEffectiveLiveActivities(groupId: string, members?: readonly BotGroupMemberPublicView[]) {
    return buildEffectiveLiveActivities(
      groupId,
      this.liveActivitiesByGroup.get(groupId)?.values() ?? [],
      this.deliveryCoordinator.getQueuedSummary(groupId),
      members,
    );
  }

  private pushGroupDetail(activities: readonly BotGroupLiveMemberActivity[], groupName?: string): PushDetail {
    const active = activities.filter(a => a.status !== "queued");
    const waiting = active.filter(a => a.status === "waiting_approval");
    const activity = waiting[0] ?? active.find(a => a.status === "running") ?? active[0] ?? activities[0];
    const steps = activity?.plan?.steps ?? [];
    const current = steps.find(step => step.status === "inProgress") ?? steps.find(step => step.status === "pending");
    const done = steps.filter(step => step.status === "completed").length;
    return {
      groupName,
      activeWorkers: active.length,
      pendingCount: waiting.length,
      memberName: activity?.botName,
      ...(steps.length && steps.length <= 512 ? { stepCurrent: done, stepTotal: steps.length } : {}),
      stepSummary: current ? done + "/" + steps.length + " · " + current.step : activity?.label,
    };
  }

  private readonly lastPush = new Map<string, "running" | "waiting_approval" | "waiting_decision" | "failed">();
  private readonly deferredFailedPush = new Set<string>();

  private hasPendingPushApproval(groupId: string): boolean {
    return this.getEffectiveLiveActivities(groupId).some((activity) => activity.status === "waiting_approval");
  }

  /** 在待拍板/待审批全部解除且无活跃运行成员时补发 1 次失败通知；有并行成员时延至 onGroupIdle。 */
  private flushDeferredFailedPush(groupId: string, clearLastPushWhenIdle: boolean): boolean {
    if (!this.deferredFailedPush.has(groupId)) return false;
    if (this.pendingPushAsks.has(groupId) || this.hasPendingPushApproval(groupId)) return false;
    if (this.getEffectiveLiveActivities(groupId).length > 0) return false;
    this.deferredFailedPush.delete(groupId);
    if (clearLastPushWhenIdle) {
      this.lastPush.delete(groupId);
    }
    this.notifyPushRaw?.(groupId, "failed");
    return true;
  }

  /** 取消挂起节流定时器并立即广播当前群 live 快照（用于中断即时收敛）。 */
  private broadcastLiveSnapshotNow(groupId: string): void {
    const timer = this.liveThrottleTimers.get(groupId);
    if (timer) {
      clearTimeout(timer);
      this.liveThrottleTimers.delete(groupId);
    }
    const activities = this.getEffectiveLiveActivities(groupId);
    if (!this.pendingPushAsks.has(groupId)) {
      const waiting = activities.some((a) => a.status === "waiting_approval");
      if (activities.length || !this.deliveryCoordinator.isGroupBusy(groupId)) {
        this.onPushStatus?.(
          groupId,
          waiting ? "waiting_approval" : activities.length ? "running" : "completed",
          this.pushGroupDetail(activities),
        );
      }
    }
    this.broadcast(groupId, {
      type: "live",
      groupId,
      payload: { liveActivities: activities },
      at: this.nowIso(),
    });
  }

  private scheduleLiveBroadcast(groupId: string): void {
    if (this.liveThrottleTimers.has(groupId)) return;
    const timer = setTimeout(() => {
      this.liveThrottleTimers.delete(groupId);
      const activities = this.getEffectiveLiveActivities(groupId);
      // 拍板未解决前不能用成员退场的空快照结束锁屏卡片。
      if (!this.pendingPushAsks.has(groupId)) {
        const waiting = activities.some(a => a.status === "waiting_approval");
        if (activities.length || !this.deliveryCoordinator.isGroupBusy(groupId)) {
          this.onPushStatus?.(groupId, waiting ? "waiting_approval" : activities.length ? "running" : "completed",
            this.pushGroupDetail(activities));
        }
      }
      this.broadcast(groupId, {
        type: "live",
        groupId,
        payload: { liveActivities: activities },
        at: this.nowIso(),
      });
    }, LIVE_THROTTLE_MS);
    timer.unref?.();
    this.liveThrottleTimers.set(groupId, timer);
  }

  private setLiveActivity(groupId: string, key: string, activity: BotGroupLiveMemberActivity | undefined, groupName?: string): void {
    let map = this.liveActivitiesByGroup.get(groupId);
    if (!activity) {
      map?.delete(key);
      if (map && map.size === 0) this.liveActivitiesByGroup.delete(groupId);
      this.flushDeferredFailedPush(groupId, !this.deliveryCoordinator.isGroupBusy(groupId));
      this.scheduleLiveBroadcast(groupId);
      return;
    }
    if (!map) {
      map = new Map();
      this.liveActivitiesByGroup.set(groupId, map);
    }
    const previousStatus = map.get(key)?.status;
    const starting = activity.status === "running" && previousStatus !== "running";
    map.set(key, activity);
    if (previousStatus === "waiting_approval" && activity.status !== "waiting_approval") {
      this.flushDeferredFailedPush(groupId, !this.deliveryCoordinator.isGroupBusy(groupId));
    }
    if (starting && !this.pendingPushAsks.has(groupId)) {
      // 短任务可能在首次节流广播前已结束，开始事件立即通知。
      const detail = this.pushGroupDetail(this.getEffectiveLiveActivities(groupId), groupName);
      this.onPushStatus?.(groupId, detail.pendingCount ? "waiting_approval" : "running", detail);
    }
    this.scheduleLiveBroadcast(groupId);
  }

  private handleSessionEvent(message: ServerMessage): void {
    const rec = message as unknown as Record<string, unknown>;
    const payload = rec.payload && typeof rec.payload === "object"
      ? (rec.payload as Record<string, unknown>)
      : undefined;
    const sessionId = typeof rec.sessionId === "string"
      ? rec.sessionId
      : typeof payload?.sessionId === "string"
        ? payload.sessionId
        : (rec.session && typeof (rec.session as Record<string, unknown>).id === "string"
          ? String((rec.session as Record<string, unknown>).id)
          : undefined);
    if (!sessionId) return;

    const binding = this.activeBindingsBySessionId.get(sessionId);
    if (!binding) return;

    const stagePendingProgress = (rawText: string, itemId?: string): void => {
      if (binding.isCancelled?.() || this.interruptedChatGroups.has(binding.groupId)) return;
      const cleaned = sanitizeProgressText(rawText);
      if (!cleaned) return;
      const fp = buildProgressTextFingerprint(cleaned);
      if (binding.publishedProgressHashes?.has(fp)) return;
      binding.pendingProgressText = cleaned;
      binding.pendingProgressItemId = itemId;
    };

    const flushPendingProgress = (): void => {
      const content = binding.pendingProgressText;
      if (!content) return;
      binding.pendingProgressText = undefined;
      binding.pendingProgressItemId = undefined;
      if (binding.isCancelled?.() || this.interruptedChatGroups.has(binding.groupId)) return;
      const count = binding.progressCount ?? 0;
      if (count >= MAX_PROGRESS_MESSAGES_PER_TURN) return;
      const fp = buildProgressTextFingerprint(content);
      const hashes = binding.publishedProgressHashes ?? (binding.publishedProgressHashes = new Set<string>());
      if (hashes.has(fp)) return;
      hashes.add(fp);
      binding.progressCount = count + 1;

      // 在异步落盘入队前同步捕获当前流式缓冲边界，防止 await 窗口内新到达的增量/final_answer 被误清。
      const progressBoundary = this.liveStreamStore.captureProgressBoundary(binding.groupId, binding.activityKey);

      // 通过每会话串行 Promise 链保证异步 NDJSON 落盘严格有序，并在回合结束发送最终答复前排空。
      const prevQueue = binding.progressPublishQueue ?? Promise.resolve();
      binding.progressPublishQueue = prevQueue
        .catch(() => undefined)
        .then(async () => {
          if (binding.isCancelled?.() || this.interruptedChatGroups.has(binding.groupId)) return;
          await this.appendAndBroadcastMessage(binding.groupId, {
            senderType: "bot",
            senderBotId: binding.botId,
            senderName: binding.botName || binding.botId,
            ...(binding.botIsLead ? { senderIsLead: true } : {}),
            ...(binding.botModel ? { senderModel: binding.botModel } : {}),
            ...(binding.botReasoningEffort ? { senderReasoningEffort: binding.botReasoningEffort } : {}),
            ...(binding.botAvatar ? { senderAvatar: binding.botAvatar } : {}),
            kind: "bot_progress",
            mentions: [],
            content,
            meta: {
              progress: true,
              sessionId,
              ...(binding.sourceMessageSeqs && binding.sourceMessageSeqs.length > 0
                ? { sourceMessageSeqs: binding.sourceMessageSeqs }
                : {}),
            },
          });
          // 广播 bot_progress 后按入队边界精准重置/剥离旧前缀，保留 await 期间的新增量并保持 turnId 与递增 seq。
          if (!binding.isCancelled?.() && !this.interruptedChatGroups.has(binding.groupId)) {
            this.liveStreamStore.resetAfterProgress(
              binding.groupId,
              binding.activityKey,
              this.nowIso(),
              progressBoundary,
            );
          }
        })
        .catch(() => undefined);
    };

    // 实时捕获本轮产出的 agentMessage 终态事件，作为长会话续聊提取回答的第一数据源。
    if (
      message.type === "session-output"
      && message.payload.eventType === "item/completed"
      && message.payload.jsonPayload?.item
      && typeof message.payload.jsonPayload.item === "object"
      && !Array.isArray(message.payload.jsonPayload.item)
      && (message.payload.jsonPayload.item as Record<string, unknown>).type === "agentMessage"
    ) {
      const itemRecord = message.payload.jsonPayload.item as Record<string, unknown>;
      const captured = binding.capturedAgentMessages ?? (binding.capturedAgentMessages = []);
      captured.push({
        sequence: captured.length + 1,
        timestamp: message.timestamp ?? this.nowIso(),
        message,
      } as SessionTimelineEntry);
      if (captured.length > MAX_CAPTURED_AGENT_MESSAGES_PER_TURN) {
        captured.shift();
      }
      if (itemRecord.phase === "final_answer") {
        binding.pendingProgressText = undefined;
        binding.pendingProgressItemId = undefined;
      } else if (typeof itemRecord.text === "string") {
        stagePendingProgress(
          itemRecord.text,
          typeof itemRecord.id === "string" ? itemRecord.id : undefined,
        );
      }
    }

    if (message.type === "session-output") binding.agyMeter?.observeOutput(message.payload);
    if (
      message.type === "session-output"
      && (message.payload.eventType === "item/started"
        || message.payload.eventType === "item/updated"
        || message.payload.eventType === "item/completed")
      && (message.payload.jsonPayload?.item
        ?? message.payload.jsonPayload)
    ) {
      const itemRecord = message.payload.jsonPayload?.item as Record<string, unknown> | undefined;
      const itemType = String(
        itemRecord?.type
          ?? (message.payload.jsonPayload as Record<string, unknown> | undefined)?.itemType
          ?? "",
      );
      if (PROGRESS_TOOL_ITEM_TYPES.has(itemType)) {
        binding.toolCallCount = (binding.toolCallCount ?? 0) + 1;
        flushPendingProgress();
      }
    }

    if (message.type === "session-timeline" && Array.isArray(message.payload?.items)) {
      for (const tlItem of message.payload.items) {
        if (tlItem.kind === "assistant-message" && tlItem.status === "completed" && tlItem.text) {
          stagePendingProgress(tlItem.text, tlItem.itemId);
        } else if (tlItem.kind === "tool-call") {
          flushPendingProgress();
        }
      }
    }

    if (
      message.type === "session-output"
      && message.payload.eventType === "thread/tokenUsage/updated"
    ) {
      const capturedUsage = binding.capturedTokenUsageEvents ?? (binding.capturedTokenUsageEvents = []);
      capturedUsage.push({
        sequence: capturedUsage.length + 1,
        timestamp: message.timestamp ?? this.nowIso(),
        message,
      } as SessionTimelineEntry);
      if (capturedUsage.length > MAX_CAPTURED_AGENT_MESSAGES_PER_TURN) {
        capturedUsage.shift();
      }
    }

    if (message.type === "session-plan-updated") {
      const snapshot = toPlanSnapshot(message.payload, message.timestamp || this.nowIso());
      if (snapshot) {
        binding.latestPlan = snapshot;
      } else {
        delete binding.latestPlan;
      }
    }

    const current = this.liveActivitiesByGroup.get(binding.groupId)?.get(binding.activityKey);
    if (!current) return;

    const approvalEvent = extractApprovalEventFromServerMessage(message);
    if (approvalEvent?.kind === "requested") {
      const approval = approvalEvent.approval;
      const summary = approval.summary || approval.reason || approval.command || "需要人工审批的敏感操作";
      current.status = "waiting_approval";
      current.label = `等待人工审批：${summary}`;
      current.pendingApproval = {
        id: approval.id,
        sessionId: approval.sessionId || sessionId,
        summary,
        ...(approval.reason ? { reason: approval.reason } : {}),
        ...(Array.isArray(approval.permissionMetadata?.allowedDecisions)
          ? { allowedDecisions: approval.permissionMetadata.allowedDecisions.map(String) }
          : {}),
        ...(approval.createdAt ? { createdAt: approval.createdAt } : {}),
      };
      current.updatedAt = this.nowIso();
      this.scheduleLiveBroadcast(binding.groupId);
      return;
    }

    if (approvalEvent?.kind === "resolved") {
      delete current.pendingApproval;
      if (current.pendingInput) {
        current.status = "waiting_input";
        current.label = `等待你回答：${current.pendingInput.summary}`;
      } else {
        current.status = "running";
        current.label = "审批已处理，继续执行中…";
      }
      current.updatedAt = this.nowIso();
      this.scheduleLiveBroadcast(binding.groupId);
      return;
    }

    const inputEvent = extractInputEventFromServerMessage(message);
    if (inputEvent?.kind === "requested") {
      if (inputEvent.request.status === "pending") {
        const sanitized = sanitizePendingInputRequest(inputEvent.request);
        current.status = "waiting_input";
        current.label = `等待你回答：${sanitized.summary || "请补充确认信息"}`;
        current.pendingInput = sanitized;
        current.updatedAt = this.nowIso();
        this.scheduleLiveBroadcast(binding.groupId);
      }
      return;
    }

    if (inputEvent?.kind === "resolved") {
      if (current.pendingInput?.id === inputEvent.request.id) {
        delete current.pendingInput;
        if (current.pendingApproval) {
          current.status = "waiting_approval";
          current.label = `等待人工审批：${current.pendingApproval.summary}`;
        } else if (current.status === "waiting_input") {
          current.status = "running";
          current.label = "问题已回答，继续执行中…";
        }
        current.updatedAt = this.nowIso();
        this.scheduleLiveBroadcast(binding.groupId);
      }
      return;
    }

    if (applyServerMessageToLiveActivity(current, message, this.nowIso())) {
      this.scheduleLiveBroadcast(binding.groupId);
    }
    this.liveStreamStore.applyServerMessage(binding.groupId, binding.activityKey, message, this.nowIso());
  }

  private async resolveMemberBot(group: BotGroupConfig, botId: string): Promise<ResolvedGroupBot | undefined> {
    const member = group.members.find((m) => m.botId === botId);
    if (!member) return undefined;
    const bot = await this.taskBotStore.getBot(botId);
    if (!bot || !bot.enabled) return undefined;
    const coreFiles = await this.taskBotStore.readCoreFiles(botId);
    const knowledgeFiles = await this.taskBotStore.listKnowledgeFiles(botId);
    return {
      member,
      bot,
      botHomeDir: this.taskBotStore.botDir(botId),
      coreFiles,
      knowledgeFiles,
    };
  }

  private async buildPublicView(
    group: BotGroupConfig,
    context?: {
      skillCatalog?: TaskBotAvailableSkill[];
      botsById?: ReadonlyMap<string, TaskBotConfig | undefined>;
    },
  ): Promise<BotGroupPublicView> {
    const missingBotIds: string[] = [];
    const seenMissingBotIds = new Set<string>();
    for (const member of group.members) {
      if (context?.botsById?.has(member.botId) || seenMissingBotIds.has(member.botId)) continue;
      seenMissingBotIds.add(member.botId);
      missingBotIds.push(member.botId);
    }

    const isOfficeDocOnly = group.workspaceMode === "office_doc_only";
    const boundWorkspace = isOfficeDocOnly ? undefined : group.workspacePath?.trim();
    const worktreeMode = group.worktreeMode ?? "isolated";

    const [skillCatalog, fetchedBots, index, inspectedWorktree, memberSessions] = await Promise.all([
      context?.skillCatalog !== undefined
        ? Promise.resolve(context.skillCatalog)
        : listAvailableTaskBotSkills().catch(() => [] as TaskBotAvailableSkill[]),
      missingBotIds.length > 0
        ? mapWithConcurrency(missingBotIds, 12, async (botId) => [
            botId,
            await this.taskBotStore.getBot(botId),
          ] as const)
        : Promise.resolve([] as ReadonlyArray<readonly [string, TaskBotConfig | undefined]>),
      this.store.getMessageIndex(group.id),
      boundWorkspace && worktreeMode === "isolated"
        ? this.inspectWorktreeImpl({
            groupId: group.id,
            repoWorkspacePath: boundWorkspace,
            worktreesRoot: this.store.worktreesDirForGroup(group.id),
          }).catch(() => ({ active: false as const }))
        : Promise.resolve(undefined),
      this.store.getMemberSessions(group.id).catch(() => ({} as Awaited<ReturnType<BotGroupStore["getMemberSessions"]>>)),
    ]);

    const fetchedBotsMap = fetchedBots.length > 0 ? new Map(fetchedBots) : undefined;
    const members: BotGroupMemberPublicView[] = [];
    for (const member of group.members) {
      const bot = context?.botsById?.has(member.botId)
        ? context.botsById.get(member.botId)
        : fetchedBotsMap?.get(member.botId);
      if (!bot) {
        members.push({
          ...member,
          canWriteFiles: hasWriteFilesCapability(member.capabilities),
          name: member.handle,
          description: "",
          skills: [],
          available: false,
          unavailableReason: "关联的智能体已被删除",
        });
        continue;
      }
      const effectiveReasoningEffort = resolveBotEffectiveReasoningEffort({
        botEffort: bot.reasoningEffort,
        provider: bot.provider,
        model: bot.model,
        providerConfigId: bot.providerConfigId,
      });
      const binding = memberSessions[member.botId];
      let sessionModelFields: Partial<BotGroupMemberPublicView> = {};
      if (binding?.sessionId?.trim()) {
        const native = this.sessions.getSessionById(binding.sessionId);
        const effectiveProvider = native?.provider ?? binding.provider;
        const effectiveActiveModel = native?.modelOverride?.trim()
          || native?.modelLabel?.trim()
          || binding.model?.trim()
          || undefined;
        const configuredProvider = bot.provider;
        const configuredModel = bot.model?.trim() || undefined;
        const providerMismatch = Boolean(effectiveProvider && effectiveProvider !== bot.provider);
        const configIdMismatch = Boolean(
          native
            ? (native.providerConfigId ?? undefined) !== (bot.providerConfigId ?? undefined)
            : binding.providerConfigId !== undefined && binding.providerConfigId !== bot.providerConfigId,
        );
        const modelNameMismatch = Boolean(
          configuredModel && effectiveActiveModel && effectiveActiveModel !== configuredModel,
        );
        const modelMismatch = Boolean(providerMismatch || configIdMismatch || modelNameMismatch);
        sessionModelFields = {
          ...(effectiveActiveModel ? { activeSessionModel: effectiveActiveModel } : {}),
          ...(effectiveProvider ? { activeSessionProvider: effectiveProvider } : {}),
          ...(configuredModel ? { configuredModel } : {}),
          ...(configuredProvider ? { configuredProvider } : {}),
          ...(modelMismatch ? { modelMismatch: true } : {}),
        };
      }
      members.push({
        ...member,
        canWriteFiles: hasWriteFilesCapability(member.capabilities),
        name: bot.name,
        description: bot.description,
        avatar: bot.avatar,
        skills: enrichTaskBotSkills(bot.skills, skillCatalog),
        provider: bot.provider,
        providerConfigId: bot.providerConfigId,
        model: bot.model,
        ...sessionModelFields,
        ...(effectiveReasoningEffort ? { reasoningEffort: effectiveReasoningEffort } : {}),
        canSteer: this.canBotSteerInGroup(group.id, bot),
        ...(this.activeInputs.isMemberNativeAppendEnabled(group.id, bot.id, bot.provider)
          ? { agyNativeAppend: true }
          : {}),
        available: bot.enabled,
        ...(bot.enabled ? {} : { unavailableReason: "关联的智能体已停用" }),
      });
    }

    // 当群负责人与所有可用可改文件成员使用完全相同 provider+model 时给出友好建议。
    const leadView = members.find((m) => m.isLead && m.available);
    const writableViews = members.filter((m) => !m.isLead && m.canWriteFiles && m.available);
    let diversityHint: string | undefined;
    if (leadView && writableViews.length > 0) {
      const leadSig = `${leadView.provider ?? ""}:${leadView.model ?? ""}`;
      if (writableViews.every((d) => `${d.provider ?? ""}:${d.model ?? ""}` === leadSig)) {
        diversityHint = "当前群负责人与可改文件成员使用同一模型，建议为执行与评审选用不同模型以提升盲区覆盖面。";
      }
    }

    const scheduleSummary = this.scheduleContext
      ? this.scheduleContext.store.summarizeTargetSchedules({ groupId: group.id })
      : undefined;

    const liveStats = summarizeGroupLiveActivities(this.getEffectiveLiveActivities(group.id, members));

    let worktreeView: BotGroupPublicView["worktree"];
    if (boundWorkspace) {
      if (worktreeMode === "isolated") {
        const inspected = inspectedWorktree ?? ({ active: false as const });
        worktreeView = {
          mode: "isolated",
          active: inspected.active,
          ...(inspected.active && inspected.workspacePath ? { path: inspected.workspacePath } : {}),
          ...(inspected.active && inspected.gitBranch ? { branch: inspected.gitBranch } : {}),
        };
      } else {
        worktreeView = { mode: "direct", active: false };
      }
    }

    const pendingAsks = index.pendingAsks ?? [];
    const pendingAsk = pendingAsks.length > 0 || Boolean(index.pendingAsk);
    const pendingAskQuestion = pendingAsk
      ? (pendingAsks.at(-1)?.question ?? index.pendingAskQuestion)
      : undefined;
    // 服务端三级互斥兜底：运行中（activeWorkerCount > 0）或存在待拍板（pendingAskCount > 0）时绝不透出 pauseState
    const activeWorkerCount = liveStats.activeWorkerCount ?? 0;
    const exposedPauseState = activeWorkerCount > 0 || pendingAsks.length > 0
      ? null
      : (index.pauseState ?? null);

    return {
      ...group,
      ...(boundWorkspace ? { worktreeMode } : {}),
      members,
      stats: {
        messageCount: index.totalCount,
        latestSeq: index.latestSeq,
        ...(index.lastMessagePreview ? { lastMessagePreview: index.lastMessagePreview } : {}),
        ...(index.lastMessageSenderName ? { lastMessageSenderName: index.lastMessageSenderName } : {}),
        ...(index.lastMessageAt ? { lastMessageAt: index.lastMessageAt } : {}),
        ...liveStats,
        taskStatus: this.groupTaskStatus(group),
        pendingAsk,
        ...(pendingAskQuestion ? { pendingAskQuestion } : {}),
        pendingAskCount: pendingAsks.length,
        pendingAsks,
        pauseState: exposedPauseState,
      },
      ...(scheduleSummary ? { scheduleSummary } : {}),
      ...(worktreeView ? { worktree: worktreeView } : {}),
      ...(diversityHint ? { diversityHint } : {}),
    };
  }

  /** 启动时按持久化绑定补标旧会话，每次只读取一个群，避免高频事件扫描磁盘。 */
  async restoreGroupOrigins(): Promise<void> {
    for (const group of await this.store.listGroups()) {
      const bindings = await this.store.getMemberSessions(group.id);
      const history = await this.store.getMemberSessionHistory(group.id);
      for (const item of [...Object.values(bindings), ...history]) {
        const session = item?.sessionId && this.sessions.getSessionById(item.sessionId);
        if (session && !session.internalOrigin) this.sessions.markSessionInternalOrigin?.(session.id, "botgroup");
      }
    }
  }

  async ownsGroupSession(groupId: string, sessionId: string): Promise<boolean> {
    if (this.sessions.getSessionById(sessionId)?.internalOrigin !== "botgroup") return false;
    const group = await this.store.getGroup(assertValidGroupId(groupId));
    if (!group) return false;
    const binding = this.activeBindingsBySessionId.get(sessionId);
    if (binding) return binding.groupId === groupId;
    const current = await this.store.getMemberSessions(groupId);
    if (Object.values(current).some(item => item?.sessionId === sessionId)) return true;
    return (await this.store.getMemberSessionHistory(groupId)).some(item => item.sessionId === sessionId);
  }

  async listGroups(): Promise<BotGroupPublicView[]> {
    const groups = await this.store.listGroups();
    if (groups.length === 0) return [];

    // 单次请求内去重预加载全部成员小助手配置与技能目录，消除跨群/跨成员的 N+1 磁盘读取。
    const uniqueBotIds: string[] = [];
    const seenBotIds = new Set<string>();
    for (const group of groups) {
      for (const member of group.members) {
        if (seenBotIds.has(member.botId)) continue;
        seenBotIds.add(member.botId);
        uniqueBotIds.push(member.botId);
      }
    }

    const botsById = new Map<string, TaskBotConfig | undefined>();
    const [skillCatalog] = await Promise.all([
      listAvailableTaskBotSkills().catch(() => [] as TaskBotAvailableSkill[]),
      mapWithConcurrency(uniqueBotIds, 16, async (botId) => {
        const bot = await this.taskBotStore.getBot(botId);
        botsById.set(botId, bot);
      }),
    ]);

    const views = await mapWithConcurrency(groups, 16, (g) =>
      this.buildPublicView(g, { skillCatalog, botsById }),
    );
    views.sort((a, b) => {
      const diff = resolveGroupActivityTimestampMs(b) - resolveGroupActivityTimestampMs(a);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
    return views;
  }

  async getGroup(groupId: string): Promise<BotGroupPublicView | undefined> {
    const group = await this.store.getGroup(groupId);
    if (!group) return undefined;
    return this.buildPublicView(group);
  }

  runningGroupCount() {
    let count = 0;
    for (const activities of this.liveActivitiesByGroup.values()) {
      if (summarizeGroupLiveActivities([...activities.values()]).runningWorkerCount > 0) count++;
    }
    return count;
  }

  /** 只读提取指定群成员当前内存中的主线实时活动摘要（O(1) 零磁盘 I/O，供旁聊上下文注入）。 */
  getMemberLiveSummaryReadOnly(groupId: string, botId: string): string | undefined {
    const map = this.liveActivitiesByGroup.get(groupId);
    if (!map) return undefined;
    for (const activity of map.values()) {
      if (activity.botId !== botId) continue;
      const statusText = activity.status === "waiting_approval"
        ? "等待审批"
        : activity.status === "waiting_input"
          ? "等待输入"
          : activity.status === "queued"
            ? "排队中"
            : "执行中";
      const detail = (activity.preview || activity.label || "").replace(/\s+/g, " ").trim().slice(0, 240);
      return detail ? `${statusText}：${detail}` : statusText;
    }
    return undefined;
  }

  /** 返回当前内存中活跃群成员会话的只读归属快照（O(1) 无磁盘 I/O，供插件遥测关联使用）。 */
  getActiveSessionAttributions(): Array<{
    sessionId: string;
    groupId: string;
    botId: string;
    botName: string;
    botIsLead?: boolean;
  }> {
    const list: Array<{
      sessionId: string;
      groupId: string;
      botId: string;
      botName: string;
      botIsLead?: boolean;
    }> = [];
    for (const [sessionId, binding] of this.activeBindingsBySessionId.entries()) {
      list.push({
        sessionId,
        groupId: binding.groupId,
        botId: binding.botId,
        botName: binding.botName,
        ...(binding.botIsLead ? { botIsLead: true } : {}),
      });
    }
    return list;
  }

  private groupTaskStatus(group: BotGroupConfig) {
    const id = group.id;
    if (this.humanRoutes.has(id) || this.sendGroupQueues.has(id)) return "running" as const;
    return resolveTaskIsolationMode(group) === "enforced" ? this.petResults.get(id)?.status : undefined;
  }

  /**
   * 供桌面小组件与 ESP32 看板使用的轻量只读群摘要快照：
   * 仅读取内存态实时活动与消息索引（跳过 skills 目录与 git worktree 子进程），避免高频轮询带来额外开销。
   */
  async getWidgetGroupSnapshots(): Promise<Array<{
    id: string;
    name: string;
    enabled: boolean;
    activeWorkerCount: number;
    runningWorkerCount: number;
    queuedWorkerCount: number;
    resultAt?: string;
    taskStatus?: BotGroupPublicView["stats"]["taskStatus"];
    activeWorkerSummary?: string;
    waitingApprovalCount: number;
    waitingApprovalSummary?: string;
    pendingAsk: boolean;
    pendingAskQuestion?: string;
    lastMessagePreview?: string;
    lastMessageSenderName?: string;
    lastActivityAt?: string;
    activeBotIds: string[];
  }>> {
    const groups = await this.store.listGroups();
    return Promise.all(groups.map(async (group) => {
      const liveActivities = this.getEffectiveLiveActivities(group.id);
      const stats = summarizeGroupLiveActivities(liveActivities);
      const waitingApprovalCount = stats.pendingApprovalCount + stats.pendingInputCount;
      const activeBotIds = liveActivities.map((a) => a.botId);
      const { activeWorkerCount, activeWorkerSummary, runningWorkerCount, queuedWorkerCount } = stats;
      const waitingApprovalSummary = waitingApprovalCount ? activeWorkerSummary : undefined;

      const index = await this.store.getMessageIndex(group.id).catch(() => ({
        totalCount: 0,
        latestSeq: 0,
        lastMessagePreview: undefined,
        lastMessageSenderName: undefined,
        lastMessageAt: undefined,
        pendingAsk: false,
        pendingAskQuestion: undefined,
        pendingAsks: [] as BotGroupPendingAskItem[],
      }));

      const pendingAsks = index.pendingAsks ?? [];
      const taskStatus = this.groupTaskStatus(group);
      const pendingAsk = pendingAsks.length > 0 || Boolean(index.pendingAsk) || taskStatus === "waiting";
      const pendingAskQuestion = pendingAsk
        ? (pendingAsks.at(-1)?.question ?? index.pendingAskQuestion)
        : undefined;

      const liveLatestMs = liveActivities.reduce((max, item) => {
        const ms = Date.parse(item.updatedAt);
        return Number.isFinite(ms) ? Math.max(max, ms) : max;
      }, 0);
      const indexLatestMs = index.lastMessageAt ? Date.parse(index.lastMessageAt) : 0;
      const updatedMs = Date.parse(group.updatedAt);
      const bestMs = Math.max(
        liveLatestMs,
        Number.isFinite(indexLatestMs) ? indexLatestMs : 0,
        Number.isFinite(updatedMs) ? updatedMs : 0,
      );

      return {
        id: group.id,
        name: group.name,
        enabled: group.enabled,
        activeWorkerCount, runningWorkerCount, queuedWorkerCount,
        taskStatus,
        resultAt: taskStatus ? this.petResults.get(group.id)?.at ?? "" : index.lastMessageAt ?? "",
        ...(activeWorkerSummary ? { activeWorkerSummary } : {}),
        waitingApprovalCount,
        ...(waitingApprovalSummary ? { waitingApprovalSummary } : {}),
        pendingAsk,
        ...(pendingAskQuestion ? { pendingAskQuestion } : {}),
        ...(index.lastMessagePreview ? { lastMessagePreview: index.lastMessagePreview } : {}),
        ...(index.lastMessageSenderName ? { lastMessageSenderName: index.lastMessageSenderName } : {}),
        ...(bestMs > 0 ? { lastActivityAt: new Date(bestMs).toISOString() } : {}),
        activeBotIds,
      };
    }));
  }

  private async validateMemberBotsExist(members: CreateBotGroupInput["members"]): Promise<void> {
    for (const item of members) {
      const botId = String(item?.botId ?? "").trim().toLowerCase();
      if (!botId) continue;
      const bot = await this.taskBotStore.getBot(botId);
      if (!bot) {
        throw new BotGroupValidationError(`成员智能体 ${botId} 不存在`, "botgroup_member_bot_not_found", 404);
      }
    }
  }

  async createGroup(input: CreateBotGroupInput): Promise<BotGroupPublicView> {
    if (input.workspaceMode !== "office_doc_only" && input.workspacePath?.trim()) {
      this.validateWorkspacePath?.(input.workspacePath.trim());
    }
    await this.validateMemberBotsExist(input.members);
    const created = await this.store.createGroup(input, this.nowIso());
    // 无 Git 仓办公协作群在创建时即初始化独立办公产物目录，免除仓库与 worktree 校验。
    if (created.workspaceMode === "office_doc_only") {
      await this.store.ensureGroupWorkspace(created.id);
    }
    this.latestSeqByGroup.set(created.id, 0);
    const view = await this.buildPublicView(created);
    this.emitGroupUpdate({
      groupId: created.id,
      latestSeq: 0,
      updatedAt: created.updatedAt,
      reason: "group",
    });
    return view;
  }

  async generateAiDraft(input: {
    prompt: string;
    workspacePath?: string;
    preferReuseExisting?: boolean;
    maxNewBots?: number;
    selection?: AiDraftModelSelection;
    signal?: AbortSignal;
    fastTimeoutMs?: number;
    fallbackTimeoutMs?: number;
  }): Promise<BotGroupAiDraftResponse> {
    if (input.workspacePath?.trim()) {
      this.validateWorkspacePath?.(path.normalize(input.workspacePath.trim()));
    }
    return await generateBotGroupAiDraft({
      prompt: input.prompt,
      workspacePath: input.workspacePath,
      preferReuseExisting: input.preferReuseExisting,
      maxNewBots: input.maxNewBots,
      selection: input.selection,
      providers: this.providers ?? { list: () => [], get: () => undefined },
      sessions: this.sessions,
      taskBotStore: this.taskBotStore,
      signal: input.signal,
      fetchImpl: this.fetchImpl,
      onUsage: this.onRouterUsage,
      fallbackWorkspacePath: this.aiDraftFallbackWorkspacePath,
      fastTimeoutMs: input.fastTimeoutMs,
      fallbackTimeoutMs: input.fallbackTimeoutMs,
    });
  }

  async commitAiGroup(input: CommitBotGroupAiInput): Promise<BotGroupAiCommitResponse> {
    return await this.aiCommitCoordinator.commit(input, {
      taskBotStore: this.taskBotStore,
      listGroupsCount: async () => (await this.store.listGroups()).length,
      createGroup: (groupInput) => this.createGroup(groupInput),
      validateWorkspacePath: this.validateWorkspacePath,
    });
  }

  async updateGroup(groupId: string, input: UpdateBotGroupInput): Promise<BotGroupPublicView> {
    if (input.workspaceMode !== "office_doc_only" && typeof input.workspacePath === "string" && input.workspacePath.trim()) {
      this.validateWorkspacePath?.(input.workspacePath.trim());
    }
    if (input.members) {
      await this.validateMemberBotsExist(input.members);
    }
    const previous = await this.store.getGroup(groupId);
    if (previous && input.orchestration?.taskIsolationMode && input.orchestration.taskIsolationMode !== resolveTaskIsolationMode(previous)) {
      if (this.humanRoutes.has(groupId) || this.sendGroupQueues.has(groupId) || this.deliveryCoordinator.isGroupBusy(groupId))
        throw new BotGroupValidationError("切换模式前请等待任务排空","botgroup_busy",409);
      if (resolveTaskIsolationMode(previous)==="enforced") {
        await this.initializeLedger(groupId);
        if (Object.values((await this.ledger(groupId).read()).tasks).some(t=>
          t.pendingAskSeqs.length || t.intents.some(inFlight) || t.callback?.status==="pending_delivery" ||
          ["running","interrupted_by_restart","needs_attention"].includes(t.status)))
          throw new BotGroupValidationError("存在待核对任务","botgroup_busy",409);
      }
      if (input.orchestration.taskIsolationMode==="enforced") await this.initializeLedger(groupId);
    }
    const updated = await this.store.updateGroup(groupId, input, this.nowIso());
    if (previous && previous.workspacePath !== updated.workspacePath) {
      this.memoryBridge?.notifyAuthScopeChanged?.();
    }
    const view = await this.buildPublicView(updated);
    await this.todos.refreshGroup(updated).catch(() => console.warn("待办调度更新失败", updated.id));
    this.broadcast(updated.id, { type: "group", groupId: updated.id, payload: view, at: this.nowIso() });
    return view;
  }

  async getGlobalSettings(): Promise<BotGroupGlobalSettings> {
    return this.store.getGlobalSettings();
  }

  async updateGlobalSettings(
    input: UpdateBotGroupGlobalSettingsInput,
  ): Promise<BotGroupGlobalSettings> {
    const providerId = input.autoRouteProviderConfigId?.trim();
    if (providerId && this.providers) {
      const provider = this.providers.get(providerId);
      if (!provider) {
        throw new BotGroupValidationError(
          `找不到指定的模型源配置（${providerId}）`,
          "botgroup_invalid_auto_route_provider",
          400,
        );
      }
      if (!provider.enabled) {
        throw new BotGroupValidationError(
          `所选模型源「${provider.displayName || provider.id}」未启用`,
          "botgroup_disabled_auto_route_provider",
          400,
        );
      }
    }
    const settings = await this.store.saveGlobalSettings(input, this.nowIso());
    this.concurrencyGate.setLimits({
      maxPerBotConcurrency: settings.maxPerBotConcurrency,
      maxGlobalConcurrency: settings.maxGlobalConcurrency,
    });
    return settings;
  }

  async deleteGroup(groupId: string): Promise<boolean> {
    const id = assertValidGroupId(groupId);
    const existing = await this.store.getGroup(id);
    if (!existing) return false;
    // 中断会解除内存绑定，先记录尚未来得及写入历史索引的成员与汇总会话。
    const owned = new Set<string>();
    for (const [sid, binding] of this.activeBindingsBySessionId) {
      if (binding.groupId === id) owned.add(sid);
    }
    await this.interruptGroup(id, { reason: "delete_group" });
    const sessionIds = async (groupId: string) => {
      const [current, history] = await Promise.all([
        this.store.getMemberSessions(groupId), this.store.getMemberSessionHistory(groupId),
      ]);
      return [...Object.values(current), ...history].map(item => item?.sessionId).filter(Boolean);
    };
    for (const sid of await sessionIds(id)) owned.add(sid);
    // 只在删群低频路径核对归属，异常重复绑定的会话保留。
    if (owned.size) {
      for (const other of await this.store.listGroups()) {
        if (other.id !== id) for (const sid of await sessionIds(other.id)) owned.delete(sid);
      }
    }
    await Promise.all([`group:${id}`, ...existing.members.map(m => `${id}:${m.botId}`)]
      .map(key => this.memoryBridge?.flushNativeSession?.(key)));
    if (existing?.workspacePath && existing.workspaceMode !== "office_doc_only") {
      await this.removeWorktreeImpl({
        groupId: id,
        repoWorkspacePath: existing.workspacePath,
        worktreesRoot: this.store.worktreesDirForGroup(id),
      }).catch(() => undefined);
    }
    const deleted = await this.store.deleteGroup(id);
    if (deleted) {
      this.todos.scheduler.stop(id);
      for (const sid of owned) {
        const active = this.activeBindingsBySessionId.get(sid);
        if (active && active.groupId !== id) continue;
        if (this.sessions.getSessionById(sid)?.internalOrigin === "botgroup") {
          this.sessions.deleteSession?.(sid);
        }
      }
      if (owned.size) await this.flushSessions?.();
      this.initialized.delete(id);
      this.activeInputs.forgetGroup(id);
      this.petResults.delete(id);
      clearTimeout(this.liveThrottleTimers.get(id));
      this.liveThrottleTimers.delete(id);
      this.lastPush.delete(id);
      this.deferredFailedPush.delete(id);
      this.pendingPushAsks.delete(id);
      this.ledgerBoardSnapshotsByGroup.delete(id);
      this.ledgerBoardSignaturesByGroup.delete(id);
      this.taskBoardStore.evictGroupCache(id);
      this.latestSeqByGroup.delete(id);
      this.restartReminderWatermarkByGroup.delete(id);
      await fs.rm(this.restartReminderWatermarkPath(id), { force: true }).catch(() => undefined);
      this.liveStreamStore.clearGroup(id, this.nowIso());
      this.emitGroupUpdate({
        groupId: id,
        latestSeq: 0,
        updatedAt: this.nowIso(),
        reason: "deleted",
      });
    }
    return deleted;
  }

  /** 纯只读获取群当前已激活的共享隔离工作树目录（未启用或未创建时返回 undefined），供群文件浏览与链接解析复用。 */
  async getActiveGroupWorktreePath(group: BotGroupConfig): Promise<string | undefined> {
    if (group.workspaceMode === "office_doc_only") {
      return undefined;
    }
    const bound = group.workspacePath?.trim();
    if (!bound || (group.worktreeMode ?? "isolated") !== "isolated") {
      return undefined;
    }
    const inspected = await this.inspectWorktreeImpl({
      groupId: group.id,
      repoWorkspacePath: bound,
      worktreesRoot: this.store.worktreesDirForGroup(group.id),
    }).catch(() => ({ active: false as const }));
    return inspected.active ? inspected.workspacePath : undefined;
  }

  async listDemandAnchors(groupId: string, query: DemandQuery = {}) {
    const group = await this.store.getGroup(groupId);
    if (!group) throw new BotGroupValidationError("研发群不存在", "botgroup_not_found", 404);
    return this.store.queryDemandAnchors(group.id, query);
  }

  async getTimeline(
    groupId: string,
    query: { beforeSeq?: number; afterSeq?: number; aroundSeq?: number; limit?: number } = {},
  ): Promise<BotGroupTimelineResponse> {
    const group = await this.store.getGroup(groupId);
    if (!group) {
      throw new BotGroupValidationError(`研发群 ${groupId} 不存在`, "botgroup_not_found", 404);
    }
    const [view, page] = await Promise.all([
      this.buildPublicView(group),
      this.store.queryMessages(group.id, query),
    ]);
    this.latestSeqByGroup.set(group.id, page.latestSeq);
    return {
      ...page,
      group: view,
      messages: await projectReviewMessages(this.ledger(group.id),page.messages),
      liveActivities: this.getEffectiveLiveActivities(group.id, view.members),
    };
  }

  async getTaskBoard(query: {
    groupId?: string;
    range?: BotGroupBoardQueryRange;
    includeIgnored?: boolean;
    limitPerColumn?: number;
  } = {}): Promise<BotGroupTaskBoardResponse> {
    return this.taskBoardStore.getTaskBoard(query);
  }

  private taskAlreadyRunning(task?: BotGroupBoardTask) {
    return new BotGroupValidationError("该任务已在进行中", "botgroup_task_already_running", 409,
      { alreadyRunning: true, task, ...this.taskBoardStore.version });
  }

  private async requireResumableTask(group: BotGroupConfig, taskId: string) {
    const runtime = await this.taskBoardStore.runtimeTask(group, taskId);
    if (!runtime) throw new BotGroupValidationError("找不到任务", "botgroup_task_not_found", 404);
    const { task } = runtime;
    if (task.canResume && task.resumeStrategy) return runtime;
    const reason = task.resumeBlockReason;
    switch (reason) {
      case "already_running": throw this.taskAlreadyRunning(task);
      case "waiting_user": throw new BotGroupValidationError("请先在会话中确认待拍板事项", "botgroup_task_waiting_user", 400, { reason });
      case "permission_denied": throw new BotGroupValidationError("请核对权限和工作目录", "botgroup_task_resume_forbidden", 403, { reason });
      case "group_disabled":
      case "no_available_member": throw new BotGroupValidationError("群内暂无可用成员", "botgroup_task_resume_unavailable", 409, { reason });
      default: throw new BotGroupValidationError("当前任务不可继续", "botgroup_task_not_resumable", 400, { reason });
    }
  }

  async resumeTaskBoardTask(groupId: string, taskId: string, input: {
    clientRequestId?: unknown; expectedUpdatedAt?: unknown;
  } = {}): Promise<ResumeTaskBoardTaskResponse> {
    const id = assertValidGroupId(groupId);
    if (!taskId.trim() || taskId.length > 160) throw new BotGroupValidationError("任务编号无效", "botgroup_invalid_task_id");
    const { clientRequestId } = input;
    if (clientRequestId !== undefined && (typeof clientRequestId !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(clientRequestId)))
      throw new BotGroupValidationError("客户端请求编号无效", "botgroup_invalid_client_request_id");

    const key = id + ":" + taskId;
    const conflict = () => new BotGroupValidationError("该请求编号已用于其他任务", "botgroup_resume_id_conflict", 409);
    const cache = this.resumeTaskIdempotencyCache;
    const running = this.inFlightTaskResumes;
    if (clientRequestId) {
      const hit = cache.get(clientRequestId);
      if (hit && hit.expires > this.now().getTime()) {
        if (hit.key !== key) throw conflict();
        return { ...hit.response, deduped: true };
      }
      for (const [other, entry] of running) {
        if (entry.clientRequestId === clientRequestId && other !== key) throw conflict();
      }
    }
    const active = running.get(key);
    if (active) {
      if (clientRequestId && active.clientRequestId === clientRequestId) return { ...await active.promise, deduped: true };
      const group = await this.store.getGroup(id);
      throw this.taskAlreadyRunning(group && (await this.taskBoardStore.runtimeTask(group, taskId))?.task);
    }
    if (running.size >= 256) throw new BotGroupValidationError("当前服务繁忙，请稍后重试", "botgroup_busy", 503);
    const promise = this.executeBoardResume(id, taskId, clientRequestId);
    running.set(key, { clientRequestId, promise });
    try {
      const response = await promise;
      if (clientRequestId) {
        cache.delete(clientRequestId);
        if (cache.size >= 512) cache.delete(cache.keys().next().value!);
        cache.set(clientRequestId, { key, expires: this.now().getTime() + 15 * 60_000, response });
      }
      return response;
    } finally {
      running.delete(key);
    }
  }

  private pauseExtensionLimits(group: BotGroupConfig) {
    return {
      isPauseExtension: true,
      overrideMaxHops: Math.min(group.orchestration.maxAutonomousHops ?? BOTGROUP_DEFAULT_AUTONOMOUS_HOPS, BOTGROUP_PAUSE_EXTENSION_MAX_HOPS),
      overrideMaxPingPongRounds: Math.min(group.orchestration.maxPingPongRounds ?? BOTGROUP_DEFAULT_PINGPONG_LIMIT, BOTGROUP_PAUSE_EXTENSION_MAX_PINGPONG),
    };
  }

  private async executeBoardResume(groupId: string, taskId: string, clientRequestId?: string): Promise<ResumeTaskBoardTaskResponse> {
    const group = await this.store.getGroup(groupId);
    if (!group) throw new BotGroupValidationError("找不到原会话", "botgroup_not_found", 404);
    if (!group.enabled) throw new BotGroupValidationError("协作群已停用", "botgroup_group_disabled", 403);
    if (resolveTaskIsolationMode(group) === "enforced") await this.initializeLedger(groupId);
    const { task, snapshot } = await this.requireResumableTask(group, taskId);
    const { rootSeq } = task;
    const strategy = task.resumeStrategy!;
    let messageSeq = task.latestSeq;
    if (strategy === "retry_synthesis" && snapshot) {
      await this.retrySynthesis(groupId, snapshot.taskId, snapshot.retryWaveKey, taskId);
      await this.clearGroupPauseState(groupId, rootSeq);
    } else {
      const sent = await this.sendGroupMessage(groupId, {
        ...(isLimitAttention(snapshot?.attentionReason) ? this.pauseExtensionLimits(group) : {}),
        clientMessageId: clientRequestId && "resume:" + createHash("sha256").update(clientRequestId).digest("hex"),
        content: `继续推进 #${rootSeq}`, deliveryMode: "queue",
        explicitContinueTaskRootSeq: rootSeq, resumeBoardTaskId: taskId, skipImplicitAskMatch: true,
      });
      messageSeq = sent.userMessage.seq;
    }
    const latest = await this.taskBoardStore.runtimeTask(group, taskId, true);
    if (!latest) throw new BotGroupValidationError("找不到任务", "botgroup_task_not_found", 404);
    return { ok: true, resumed: true, strategy, groupId, taskId, rootSeq, messageSeq,
      task: latest.task, ...this.taskBoardStore.version };
  }

  async getTaskBoardBadge(): Promise<BotGroupTaskBoardBadgeResponse> {
    return this.taskBoardStore.getBadge();
  }

  /**
   * 聚合当前空间所有协作群的未决待拍板 ask_user（仅读轻量 messageIndex，上限 200 条）。
   */
  async listPendingAsks(sort: "oldest" | "newest" = "oldest"): Promise<BotGroupPendingAsksInboxResponse> {
    const nowMs = this.now().getTime();
    const groups = await this.store.listGroups();
    const collected: BotGroupPendingAsksInboxItem[] = [];
    const groupIdsWithPending = new Set<string>();

    await Promise.all(
      groups.map(async (group) => {
        const index = await this.store.getMessageIndex(group.id).catch(() => undefined);
        const pendingAsks = index?.pendingAsks ?? [];
        if (pendingAsks.length === 0) return;
        groupIdsWithPending.add(group.id);
        for (const ask of pendingAsks) {
          const createdMs = Date.parse(ask.createdAt);
          const waitingMs = Number.isFinite(createdMs) ? Math.max(0, nowMs - createdMs) : 0;
          collected.push({
            groupId: group.id,
            groupName: group.name,
            askId: ask.messageId,
            seq: ask.seq,
            botId: ask.botId,
            senderName: ask.senderName,
            question: ask.question,
            options: Array.isArray(ask.options) ? ask.options : [],
            createdAt: ask.createdAt,
            ...(ask.review ? {review:ask.review} : {}),
            waitingMs,
          });
        }
      }),
    );

    collected.sort((a, b) => {
      const aMs = Date.parse(a.createdAt) || 0;
      const bMs = Date.parse(b.createdAt) || 0;
      if (aMs !== bMs) {
        return sort === "newest" ? bMs - aMs : aMs - bMs;
      }
      if (a.seq !== b.seq) {
        return sort === "newest" ? b.seq - a.seq : a.seq - b.seq;
      }
      return a.groupId.localeCompare(b.groupId);
    });

    return {
      ok: true,
      totalCount: collected.length,
      groupCount: groupIdsWithPending.size,
      fetchedAt: new Date(nowMs).toISOString(),
      items: collected.slice(0, 200),
    };
  }

  /**
   * 跨协作群回传终态摘要：仅写一条 system stage_event，严禁自动唤醒源群 Bot 且强制 callbackDepth <= 1。
   */
  private async receiveCrossGroupCallback(input: CrossGroupCallbackInput): Promise<CallbackReceipt> {
    const { source, summary, meta } = input;
    const sourceGroupId = source.sourceGroupId?.trim();
    if (!sourceGroupId || sourceGroupId === meta.targetGroupId) {
      throw new BotGroupValidationError("跨群回传被防自转保护拦截", "botgroup_callback_loop_blocked", 400);
    }
    if (meta.callbackDepth > 1 || (source.callbackDepth ?? 0) >= 1) {
      throw new BotGroupValidationError("跨群回传深度超出上限（<=1）", "botgroup_callback_depth_exceeded", 400);
    }
    const sourceGroup = await this.store.getGroup(sourceGroupId);
    if (!sourceGroup) {
      throw new BotGroupValidationError(`源协作群 ${sourceGroupId} 不存在`, "botgroup_not_found", 404);
    }
    const statusLabel = meta.status === "failed" ? "失败" : "已完成";
    const header = `来自协作群「${meta.targetGroupName}」的转单任务${statusLabel}（#${meta.finalMessageSeq} · ${meta.finalSenderName}）：`;
    const body = summary.trim() || "请跳转目标协作群查看完整结果。";
    const sysMsg = await this.appendAndBroadcastMessage(sourceGroupId, {
      senderType: "system",
      senderName: "跨群回传",
      kind: "stage_event",
      content: `${header}\n${body}`,
      meta: {
        crossGroupCallback: {
          dispatchId: meta.dispatchId,
          targetGroupId: meta.targetGroupId,
          targetGroupName: meta.targetGroupName,
          rootMessageSeq: meta.rootMessageSeq,
          finalMessageSeq: meta.finalMessageSeq,
          finalSenderName: meta.finalSenderName,
          status: meta.status,
          callbackDepth: 1,
          ...(meta.artifacts.length > 0 ? { artifacts: meta.artifacts } : {}),
          ...(meta.truncated ? { truncated: true } : {}),
          ...(source.sourceMessageSeq !== undefined ? { sourceMessageSeq: source.sourceMessageSeq } : {}),
        },
      },
    });
    return {
      dispatchId: meta.dispatchId,
      status: meta.status,
      mode: meta.mode,
      finalMessageSeq: meta.finalMessageSeq,
      wokeSourceBot: false,
      deliveredMode: "silent",
      threadFallbackToPrimary: false,
      sourceBotId: sourceGroupId,
      sourceBotName: sourceGroup.name,
      sourceThreadId: source.sourceThreadId ?? "root",
      resolvedThreadId: source.sourceThreadId ?? "root",
      callbackMessageId: sysMsg.id,
      deliveredAt: sysMsg.createdAt,
    };
  }

  /**
   * 跨群一键转单/同步结论（支持 clientTransferId 60s 幂等、防自转、可选带出交付物与终态单向回传）。
   */
  async transferGroupMessage(
    sourceGroupId: string,
    input: BotGroupTransferRequest,
  ): Promise<{ response: BotGroupTransferResponse; idempotent: boolean }> {
    const validSourceId = assertValidGroupId(sourceGroupId);
    const validTargetId = assertValidGroupId(input.targetGroupId);
    if (validSourceId === validTargetId) {
      throw new BotGroupValidationError("不能转交到当前源协作群自身", "botgroup_transfer_same_group", 400);
    }

    const content = input.content.trim();
    const contentLen = [...content].length;
    if (contentLen === 0 || contentLen > 16_000) {
      throw new BotGroupValidationError("转交内容长度必须在 1~16000 字之间", "botgroup_transfer_invalid_content", 400);
    }

    const clientTransferId = typeof input.clientTransferId === "string" && input.clientTransferId.trim()
      ? input.clientTransferId.trim().slice(0, 128)
      : undefined;
    const cacheKey = clientTransferId ? `${validSourceId}:${validTargetId}:${clientTransferId}` : undefined;
    const nowMs = this.now().getTime();

    if (cacheKey) {
      // 清理过期幂等记录（60s TTL，硬上限 500 条防止内存膨胀）
      for (const [key, item] of this.transferIdempotencyCache) {
        if (nowMs - item.at > 60_000) {
          this.transferIdempotencyCache.delete(key);
        }
      }
      const cached = this.transferIdempotencyCache.get(cacheKey);
      if (cached) {
        return { response: { ...cached.response, idempotent: true }, idempotent: true };
      }
      const inFlight = this.inFlightTransfers.get(cacheKey);
      if (inFlight) {
        return { response: { ...(await inFlight), idempotent: true }, idempotent: true };
      }
    }

    const run = async (): Promise<BotGroupTransferResponse> => {
      const [sourceGroup, targetGroup] = await Promise.all([
        this.store.getGroup(validSourceId),
        this.store.getGroup(validTargetId),
      ]);
      if (!sourceGroup) {
        throw new BotGroupValidationError(`源协作群 ${validSourceId} 不存在`, "botgroup_not_found", 404);
      }
      if (!targetGroup) {
        throw new BotGroupValidationError(`目标协作群 ${validTargetId} 不存在`, "botgroup_not_found", 404);
      }
      if (!targetGroup.enabled) {
        throw new BotGroupValidationError("目标协作群已停用", "botgroup_disabled", 409);
      }

      let sourceMessage: BotGroupMessage | undefined;
      if (input.sourceSeq !== undefined) {
        if (!Number.isSafeInteger(input.sourceSeq) || input.sourceSeq <= 0) {
          throw new BotGroupValidationError("sourceSeq 必须为正整数", "botgroup_invalid_request", 400);
        }
        const page = await this.store.queryMessages(validSourceId, { aroundSeq: input.sourceSeq, limit: 1 });
        sourceMessage = page.messages.find((m) => m.seq === input.sourceSeq);
        if (!sourceMessage) {
          throw new BotGroupValidationError(`源消息 #${input.sourceSeq} 不存在`, "botgroup_source_message_not_found", 404);
        }
      }

      // 提取关联交付物路径/附件名（includeArtifacts 默认 true）
      const includeArtifacts = input.includeArtifacts !== false;
      const artifactPaths: string[] = [];
      if (includeArtifacts && sourceMessage) {
        const seen = new Set<string>();
        const pushPath = (p: string) => {
          const clean = p.trim();
          if (!clean || seen.has(clean) || artifactPaths.length >= 10) return;
          seen.add(clean);
          artifactPaths.push(clean);
        };
        for (const match of sourceMessage.content.matchAll(/\[[^\]\n]{1,160}\]\(file:\/\/([^)\s]{1,1024})\)/gi)) {
          if (match[1]) pushPath(match[1]);
        }
        for (const match of sourceMessage.content.matchAll(/\bworkspace\/[a-zA-Z0-9._/-]{1,240}/g)) {
          pushPath(match[0]);
        }
        for (const att of sourceMessage.attachments ?? []) {
          if (att.originalName) pushPath(att.originalName);
        }
      }

      // 支持目标群成员 handle 或 botId 指定唤醒
      const normalizedMentions: string[] = [];
      if (Array.isArray(input.mentions)) {
        const seenHandles = new Set<string>();
        for (const raw of input.mentions) {
          const token = String(raw ?? "").trim().replace(/^@/, "");
          if (!token) continue;
          const byBotId = targetGroup.members.find((m) => m.botId === token);
          const byHandle = targetGroup.members.find(
            (m) => m.handle.toLowerCase() === token.toLowerCase(),
          );
          const resolved = (byBotId ?? byHandle)?.handle;
          if (resolved && !seenHandles.has(resolved)) {
            seenHandles.add(resolved);
            normalizedMentions.push(resolved);
          }
        }
      }

      // 若源消息本身已是跨群回传摘要（callbackDepth >= 1），强行关闭 autoCallback 防链式乒乓
      const sourceCallbackMeta = sourceMessage?.meta?.crossGroupCallback;
      const sourceIsCallback = (sourceCallbackMeta?.callbackDepth ?? 0) >= 1;
      const effectiveAutoCallback = sourceIsCallback ? false : input.autoCallback === true;

      const dispatchId = clientTransferId
        ? `tr_${createHash("sha256").update(cacheKey!).digest("hex").slice(0, 12)}`
        : `tr_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

      const sourceMeta: BotGroupDispatchedFromMeta = {
        sourceKind: "botgroup",
        sourceGroupId: sourceGroup.id,
        sourceGroupName: sourceGroup.name,
        ...(sourceMessage ? { sourceMessageSeq: sourceMessage.seq, sourceMessageId: sourceMessage.id } : {}),
        ...(artifactPaths.length > 0 ? { artifactPaths } : {}),
        sourceBotId: sourceGroup.id,
        sourceBotName: sourceGroup.name,
        sourceThreadId: sourceMessage ? String(sourceMessage.seq) : "root",
        dispatchId,
        autoCallback: effectiveAutoCallback,
        wakeSourceBot: false,
        callbackDepth: sourceIsCallback ? 1 : 0,
      };

      const sent = await this.sendGroupMessage(validTargetId, {
        content,
        ...(normalizedMentions.length > 0 ? { mentions: normalizedMentions } : {}),
        sourceMeta,
      });

      const response: BotGroupTransferResponse = {
        ok: true,
        dispatchId,
        targetGroupId: targetGroup.id,
        targetGroupName: targetGroup.name,
        targetMessageSeq: sent.userMessage.seq,
        routedBotIds: sent.routedBotIds,
        autoCallback: effectiveAutoCallback,
      };
      if (cacheKey) {
        if (this.transferIdempotencyCache.size >= 500) {
          const oldestKey = this.transferIdempotencyCache.keys().next().value;
          if (oldestKey) this.transferIdempotencyCache.delete(oldestKey);
        }
        this.transferIdempotencyCache.set(cacheKey, { at: this.now().getTime(), response });
      }
      return response;
    };

    const promise = run();
    if (cacheKey) {
      this.inFlightTransfers.set(cacheKey, promise);
    }
    try {
      const response = await promise;
      return { response, idempotent: false };
    } finally {
      if (cacheKey) {
        this.inFlightTransfers.delete(cacheKey);
      }
    }
  }

  async patchTaskBoardTask(
    groupId: string,
    taskId: string,
    input: { action?: unknown; applyToMergeGroup?: boolean },
  ) {
    return this.taskBoardStore.patchTaskOverride(groupId, taskId, input);
  }

  async createTaskBoardMerge(
    groupId: string,
    input: { primaryTaskId?: unknown; secondaryTaskId?: unknown; label?: unknown; summary?: unknown },
  ) {
    return this.taskBoardStore.createMerge(groupId, input);
  }

  async deleteTaskBoardMerge(groupId: string, mergeId: string, taskId?: string) {
    return this.taskBoardStore.deleteMerge(groupId, mergeId, taskId);
  }

  private async collectGroupSessionMap(
    group: BotGroupConfig,
  ): Promise<Map<string, BotGroupSessionSummary>> {
    const [memberSessions, history] = await Promise.all([
      this.store.getMemberSessions(group.id),
      this.store.getMemberSessionHistory(group.id),
    ]);
    const liveActivities = this.getEffectiveLiveActivities(group.id);
    const memberByBotId = new Map(group.members.map((m) => [m.botId, m]));

    const botIds = new Set<string>(group.members.map((m) => m.botId));
    for (const rec of history) {
      if (rec.botId) botIds.add(rec.botId);
    }
    for (const binding of Object.values(memberSessions)) {
      if (binding?.botId) botIds.add(binding.botId);
    }
    for (const live of liveActivities) {
      if (live.botId) botIds.add(live.botId);
    }
    const botsById = new Map<string, TaskBotConfig>();
    await Promise.all(
      [...botIds].map(async (botId) => {
        const bot = await this.taskBotStore.getBot(botId).catch(() => undefined);
        if (bot) botsById.set(botId, bot);
      }),
    );

    const currentBindingSessionIds = new Set(
      Object.values(memberSessions)
        .map((b) => b?.sessionId?.trim())
        .filter((sid): sid is string => Boolean(sid)),
    );
    const liveBySessionId = new Map<string, BotGroupLiveMemberActivity>();
    for (const live of liveActivities) {
      const sid = live.sessionId?.trim();
      if (sid) liveBySessionId.set(sid, live);
    }

    const entries = new Map<string, BotGroupSessionSummary>();
    const pickNewerIso = (a?: string, b?: string): string | undefined => {
      if (!a) return b;
      if (!b) return a;
      const msA = Date.parse(a);
      const msB = Date.parse(b);
      if (Number.isFinite(msA) && Number.isFinite(msB)) {
        return msB > msA ? b : a;
      }
      return b || a;
    };

    const upsert = (seed: {
      sessionId: string;
      botId: string;
      botName?: string;
      botHandle?: string;
      botIsLead?: boolean;
      provider?: SessionProvider;
      model?: string;
      turnCount?: number;
      promptChars?: number;
      estimatedPromptTokens?: number;
      usage?: BotGroupSessionSummary["usage"];
      turnMetrics?: BotGroupTurnMetrics;
      rebuildReason?: BotGroupSessionRebuildReason;
      rebuildDetail?: string;
      handoverCapsuleChars?: number;
      startedAt?: string;
      updatedAt?: string;
      hasHistory?: boolean;
    }): void => {
      const sid = seed.sessionId.trim();
      if (!sid) return;
      const prev = entries.get(sid);
      const botId = seed.botId || prev?.botId || "";
      const member = memberByBotId.get(botId);
      const bot = botsById.get(botId);
      const live = liveBySessionId.get(sid);
      const native = this.sessions.getSessionById(sid) as
        | (ReturnType<TaskBotSessionManager["getSessionById"]> & { lastUpdatedAt?: string; updatedAt?: string })
        | undefined;
      const nativeUpdatedAt = native?.lastUpdatedAt ?? native?.updatedAt;
      const nativeModel = native?.modelOverride?.trim() || native?.modelLabel?.trim();
      const status = normalizeGroupSessionStatus({
        liveStatus: live?.status,
        nativeStatus: native?.status,
        hasHistoryRecord: Boolean(seed.hasHistory || prev),
      });
      const updatedAt = pickNewerIso(
        prev?.updatedAt,
        pickNewerIso(seed.updatedAt, pickNewerIso(live?.updatedAt, nativeUpdatedAt)),
      ) ?? this.nowIso();
      const startedAt = prev?.startedAt ?? seed.startedAt ?? live?.startedAt ?? native?.startedAt ?? native?.createdAt;

      const effectiveProvider = native?.provider ?? seed.provider ?? prev?.provider ?? bot?.provider;
      const effectiveActiveModel = nativeModel ?? seed.model ?? prev?.model ?? live?.model;
      const configuredProvider = bot?.provider;
      const configuredModel = bot?.model?.trim() || undefined;
      const isCurrentBinding = currentBindingSessionIds.has(sid);
      const isLiveOrResumable = Boolean(
        isCurrentBinding
        && (status === "running" || status === "queued" || status === "completed" || status === "waiting_approval" || status === "waiting_input"),
      );
      const providerMismatch = Boolean(
        bot
        && effectiveProvider
        && effectiveProvider !== bot.provider,
      );
      const configIdMismatch = Boolean(
        bot
        && native
        && (native.providerConfigId ?? undefined) !== (bot.providerConfigId ?? undefined),
      );
      const modelNameMismatch = Boolean(
        configuredModel
        && effectiveActiveModel
        && effectiveActiveModel.trim() !== configuredModel,
      );
      const modelMismatch = Boolean(
        isLiveOrResumable && (providerMismatch || configIdMismatch || modelNameMismatch),
      );

      entries.set(sid, {
        ...mergeTurnMetrics(seed.turnMetrics ?? prev),
        sessionId: sid,
        botId,
        botName: seed.botName || prev?.botName || bot?.name || member?.handle || botId || "未知成员",
        botHandle: seed.botHandle || prev?.botHandle || member?.handle || botId || "bot",
        ...((seed.botIsLead ?? prev?.botIsLead ?? member?.isLead)
          ? { botIsLead: true }
          : {}),
        ...(effectiveProvider ? { provider: effectiveProvider } : {}),
        ...((effectiveActiveModel ?? configuredModel)
          ? { model: effectiveActiveModel ?? configuredModel }
          : {}),
        ...(effectiveActiveModel ? { activeSessionModel: effectiveActiveModel } : {}),
        ...(effectiveProvider ? { activeSessionProvider: effectiveProvider } : {}),
        ...(configuredModel ? { configuredModel } : {}),
        ...(configuredProvider ? { configuredProvider } : {}),
        ...(modelMismatch ? { modelMismatch: true } : {}),
        status,
        isCurrentBinding,
        turnCount: Math.max(prev?.turnCount ?? 0, seed.turnCount ?? 0),
        ...((seed.promptChars ?? prev?.promptChars) !== undefined
          ? { promptChars: seed.promptChars ?? prev?.promptChars }
          : {}),
        ...((seed.estimatedPromptTokens ?? prev?.estimatedPromptTokens) !== undefined
          ? { estimatedPromptTokens: seed.estimatedPromptTokens ?? prev?.estimatedPromptTokens }
          : {}),
        ...((seed.usage ?? prev?.usage) ? { usage: seed.usage ?? prev?.usage } : {}),
        ...(() => {
          const effectiveUsage = seed.usage ?? prev?.usage;
          const rate = effectiveUsage && effectiveUsage.inputTokens > 0
            ? computeCacheHitRate(effectiveUsage.cachedInputTokens ?? 0, effectiveUsage.inputTokens)
            : undefined;
          return rate !== undefined ? { cacheHitRate: rate } : {};
        })(),
        ...((seed.rebuildReason ?? prev?.rebuildReason)
          ? { rebuildReason: seed.rebuildReason ?? prev?.rebuildReason }
          : {}),
        ...((seed.rebuildDetail ?? prev?.rebuildDetail)
          ? { rebuildDetail: seed.rebuildDetail ?? prev?.rebuildDetail }
          : {}),
        ...((seed.handoverCapsuleChars ?? prev?.handoverCapsuleChars) !== undefined
          ? { handoverCapsuleChars: seed.handoverCapsuleChars ?? prev?.handoverCapsuleChars }
          : {}),
        ...(startedAt ? { startedAt } : {}),
        updatedAt,
      });
    };

    for (const rec of history) {
      upsert({
        sessionId: rec.sessionId,
        botId: rec.botId,
        botName: rec.botName,
        botHandle: rec.botHandle,
        botIsLead: rec.botIsLead,
        provider: rec.provider,
        model: rec.model,
        turnCount: rec.turnCount,
        promptChars: rec.promptChars,
        estimatedPromptTokens: rec.estimatedPromptTokens,
        usage: rec.usage,
        turnMetrics: mergeTurnMetrics(rec),
        rebuildReason: rec.rebuildReason,
        rebuildDetail: rec.rebuildDetail,
        handoverCapsuleChars: rec.handoverCapsuleChars,
        startedAt: rec.startedAt,
        updatedAt: rec.updatedAt,
        hasHistory: true,
      });
    }
    for (const binding of Object.values(memberSessions)) {
      if (!binding?.sessionId) continue;
      upsert({
        sessionId: binding.sessionId,
        botId: binding.botId,
        provider: binding.provider,
        model: binding.model,
        turnCount: binding.turnCount,
        rebuildReason: binding.rebuildReason,
        rebuildDetail: binding.rebuildDetail,
        handoverCapsuleChars: binding.handoverCapsuleChars,
        updatedAt: binding.updatedAt,
        hasHistory: true,
      });
    }
    for (const live of liveActivities) {
      if (!live.sessionId) continue;
      upsert({
        sessionId: live.sessionId,
        botId: live.botId,
        botName: live.botName,
        botIsLead: live.isLead,
        model: live.model,
        turnCount: 1,
        startedAt: live.startedAt,
        updatedAt: live.updatedAt,
      });
    }
    projectQueuedGroupSessions(entries, liveActivities, memberSessions, memberByBotId, botsById);
    return entries;
  }

  /** 列出本群关联的底层成员会话集合（运行中优先 + updatedAt 倒序），供群审计面板展示。 */
  async listGroupSessions(
    groupId: string,
    options?: { limit?: number },
  ): Promise<{ sessions: BotGroupSessionSummary[]; totalCount: number }> {
    const id = assertValidGroupId(groupId);
    const group = await this.store.getGroup(id);
    if (!group) {
      throw new BotGroupValidationError(`研发群 ${id} 不存在`, "botgroup_not_found", 404);
    }
    const limit = clampInteger(
      options?.limit,
      BOTGROUP_SESSION_LIST_DEFAULT_LIMIT,
      1,
      BOTGROUP_SESSION_LIST_MAX_LIMIT,
    );
    const entryMap = await this.collectGroupSessionMap(group);
    const sorted = [...entryMap.values()].sort((a, b) => {
      const activeA = isActiveGroupSessionStatus(a.status) ? 1 : 0;
      const activeB = isActiveGroupSessionStatus(b.status) ? 1 : 0;
      if (activeA !== activeB) return activeB - activeA;
      const msA = Date.parse(a.updatedAt || a.startedAt || "") || 0;
      const msB = Date.parse(b.updatedAt || b.startedAt || "") || 0;
      return msB - msA;
    });

    const page = sorted.slice(0, limit).map((item) => {
      if (item.isPendingSession) return item;
      // 仅对本页返回的有限条目轻量补充事件计数与 Prompt 估算，避免全历史索引无界扫盘。
      const recentEvents = this.sessions.listRecentSessionEvents(item.sessionId, 200);
      if (recentEvents.length === 0) return item;
      const audit = summarizeSessionEventsAudit(recentEvents, { fallbackTurnCount: item.turnCount });
      const resolvedCacheHitRate = (item.usage && item.usage.inputTokens > 0
        ? computeCacheHitRate(item.usage.cachedInputTokens ?? 0, item.usage.inputTokens)
        : undefined) ?? audit.cacheHitRate;
      return {
        ...item,
        turnCount: Math.max(item.turnCount, audit.turnCount),
        eventCount: audit.eventCount,
        ...(resolvedCacheHitRate !== undefined ? { cacheHitRate: resolvedCacheHitRate } : {}),
        ...(audit.totalPromptChars > 0
          ? {
              promptChars: Math.max(item.promptChars ?? 0, audit.totalPromptChars),
              estimatedPromptTokens: Math.max(item.estimatedPromptTokens ?? 0, audit.estimatedPromptTokens),
            }
          : {}),
      };
    });

    return {
      sessions: page,
      totalCount: sorted.length,
    };
  }

  /**
   * 查询本群指定底层会话的审计事件流与汇总指标：
   * - 强校验 sessionId 归属当前 groupId，非本群会话一律 404 防越权；
   * - 对单事件执行明文凭据脱敏与 120KB 防 OOM 截断。
   */
  async getGroupSessionEvents(
    groupId: string,
    sessionId: string,
    options?: { limit?: number },
  ): Promise<{
    session: BotGroupSessionSummary;
    events: SessionTimelineEntry[];
    auditSummary: BotGroupSessionAuditSummary;
  }> {
    const id = assertValidGroupId(groupId);
    const group = await this.store.getGroup(id);
    if (!group) {
      throw new BotGroupValidationError(`研发群 ${id} 不存在`, "botgroup_not_found", 404);
    }
    const targetSessionId = String(sessionId ?? "").trim();
    if (!targetSessionId) {
      throw new BotGroupValidationError("缺少有效的会话 ID", "botgroup_session_not_found", 404);
    }
    const entryMap = await this.collectGroupSessionMap(group);
    const baseSummary = entryMap.get(targetSessionId);
    if (!baseSummary || baseSummary.isPendingSession) {
      throw new BotGroupValidationError("找不到属于该研发群的会话记录", "botgroup_session_not_found", 404);
    }

    const limit = clampInteger(
      options?.limit,
      BOTGROUP_SESSION_EVENT_DEFAULT_LIMIT,
      1,
      BOTGROUP_SESSION_EVENT_MAX_LIMIT,
    );
    const rawEvents = this.sessions.listRecentSessionEvents(targetSessionId, limit + 1);
    const rawExceeded = rawEvents.length > limit;
    const windowEvents = rawExceeded ? rawEvents.slice(-limit) : rawEvents;

    let anyClipped = false;
    const sanitizedEvents: SessionTimelineEntry[] = [];
    for (const rawEntry of windowEvents) {
      const { entry, clipped } = redactAndBoundAuditEvent(rawEntry);
      if (clipped) anyClipped = true;
      sanitizedEvents.push(entry);
    }

    const auditSummaryFull = summarizeSessionEventsAudit(sanitizedEvents, {
      truncated: rawExceeded || anyClipped,
      fallbackTurnCount: baseSummary.turnCount,
    });
    const { eventCount, ...rawAuditSummary } = auditSummaryFull;
    const resolvedSessionCacheHitRate = (baseSummary.usage && baseSummary.usage.inputTokens > 0
      ? computeCacheHitRate(baseSummary.usage.cachedInputTokens ?? 0, baseSummary.usage.inputTokens)
      : undefined) ?? rawAuditSummary.cacheHitRate;
    const auditSummary: BotGroupSessionAuditSummary = {
      ...rawAuditSummary,
      ...mergeTurnMetrics(baseSummary),
      ...(rawAuditSummary.cacheHitRate === undefined && resolvedSessionCacheHitRate !== undefined
        ? { cacheHitRate: resolvedSessionCacheHitRate }
        : {}),
    };

    const session: BotGroupSessionSummary = {
      ...baseSummary,
      turnCount: Math.max(baseSummary.turnCount, auditSummary.turnCount),
      eventCount,
      ...(resolvedSessionCacheHitRate !== undefined ? { cacheHitRate: resolvedSessionCacheHitRate } : {}),
      ...(auditSummary.totalPromptChars > 0
        ? {
            promptChars: Math.max(baseSummary.promptChars ?? 0, auditSummary.totalPromptChars),
            estimatedPromptTokens: Math.max(
              baseSummary.estimatedPromptTokens ?? 0,
              auditSummary.estimatedPromptTokens,
            ),
          }
        : {}),
    };

    return {
      session,
      events: sanitizedEvents,
      auditSummary,
    };
  }

  private readonly pendingPushAsks = new Set<string>();

  private broadcastAskUpdated(
    groupId: string,
    changes: BotGroupAskChangeItem[],
    pendingAsks: BotGroupPendingAskItem[],
    seq?: number,
  ): void {
    if (changes.some(change => change.askUserStatus === "pending")) {
      this.pendingPushAsks.add(groupId);
      if (this.pendingPushAsks.size > 256) this.pendingPushAsks.delete(this.pendingPushAsks.values().next().value!);
      const ask = pendingAsks.find(item => changes.some(change =>
        change.askUserStatus === "pending" && change.messageId === item.messageId));
      this.onPushStatus?.(groupId, "waiting_decision", {
        memberName: ask?.senderName, question: ask?.question,
        pendingCount: ask?.options?.length, optionCount: ask?.options?.length,
      });
    } else if (!pendingAsks.length && this.pendingPushAsks.delete(groupId)) {
      if (!this.flushDeferredFailedPush(groupId, !this.deliveryCoordinator.isGroupBusy(groupId))) {
        this.scheduleLiveBroadcast(groupId);
      }
    }
    const pendingAskQuestion = pendingAsks.at(-1)?.question;
    const payload: BotGroupAskUpdatedPayload = {
      changes,
      pendingAsk: pendingAsks.length > 0,
      pendingAskCount: pendingAsks.length,
      ...(pendingAskQuestion ? { pendingAskQuestion } : {}),
      pendingAsks,
    };
    this.broadcast(groupId, {
      type: "ask_updated",
      groupId,
      ...(seq !== undefined ? { seq } : {}),
      payload,
      at: this.nowIso(),
    });
  }

  async appendAndBroadcastMessage(
    groupId: string,
    input: Parameters<BotGroupStore["appendMessage"]>[1],
  ): Promise<BotGroupMessage> {
    const msg = await this.store.appendMessage(groupId, input, this.nowIso());
    this.broadcast(groupId, {
      type: "message",
      groupId,
      seq: msg.seq,
      payload: msg,
      at: msg.createdAt,
    });
    if (
      msg.senderType === "bot"
      && msg.meta?.askUser === true
      && msg.meta?.interrupted !== true
      && parseBotGroupAskUserStatus(msg.meta.askUserStatus) === "pending"
    ) {
      const index = await this.store.getMessageIndex(groupId).catch(() => undefined);
      this.broadcastAskUpdated(
        groupId,
        [{ messageId: msg.id, seq: msg.seq, askUserStatus: "pending" }],
        index?.pendingAsks ?? [],
        msg.seq,
      );
    }
    // 有正文的失败回合以成员消息落盘，和无正文的调度失败共用本轮终态。
    if (
      (msg.senderType === "system" && msg.meta?.handoffTerminal === "failed")
      || (msg.senderType === "bot" && msg.meta?.interrupted === true && msg.meta.failureReason)
    ) {
      this.onPushStatus?.(groupId, "failed");
    }
    if (!isBotGroupProgressMessage(msg)) {
      this.taskBoardStore.scheduleGroupSync(groupId);
    }
    return msg;
  }

  private async appendHandoffTerminalEvent(input: {
    groupId: string;
    botId: string;
    botName: string;
    terminal: "failed" | "skipped" | "interrupted";
    content: string;
    sourceMessageSeqs?: number[];
    parallelWaveIds?: string[];
    failureReason?: string;
  }): Promise<void> {
    await this.appendAndBroadcastMessage(input.groupId, {
      senderType: "system",
      senderName: "群聊调度",
      kind: "stage_event",
      content: input.content,
      meta: {
        botId: input.botId,
        handoffTerminal: input.terminal,
        ...(input.failureReason ? { failureReason: input.failureReason } : {}),
        ...(input.sourceMessageSeqs && input.sourceMessageSeqs.length > 0
          ? { sourceMessageSeqs: input.sourceMessageSeqs }
          : {}),
        ...(input.parallelWaveIds && input.parallelWaveIds.length > 0
          ? { parallelWaveIds: input.parallelWaveIds }
          : {}),
      },
    });
  }

  /** 流式上传群附件并落盘到群专属目录，返回权威元数据列表。 */
  async uploadAttachments(
    groupId: string,
    req: http.IncomingMessage,
  ): Promise<SessionAttachment[]> {
    const group = await this.store.getGroup(groupId);
    if (!group) {
      throw new BotGroupValidationError(`研发群 ${groupId} 不存在`, "botgroup_not_found", 404);
    }
    if (!group.enabled) {
      throw new BotGroupValidationError("该研发群已停用", "botgroup_disabled", 409);
    }
    const attachmentsDir = this.store.attachmentsDir(group.id);
    await fs.mkdir(attachmentsDir, { recursive: true });
    return readBotGroupAttachmentMultipart(req, group.id, attachmentsDir);
  }

  /** 校验群成员运行时阻塞提问归属并透传回答/跳过/取消至底层会话引擎。 */
  async resolveInputRequest(
    groupId: string,
    requestId: string,
    answers: Record<string, string[]>,
    options: SubmitInputOptions = {},
  ): Promise<InputRequest> {
    const group = await this.store.getGroup(groupId);
    if (!group) {
      throw new BotGroupValidationError(`研发群 ${groupId} 不存在`, "botgroup_not_found", 404);
    }
    const liveMap = this.liveActivitiesByGroup.get(groupId);
    let targetActivity: BotGroupLiveMemberActivity | undefined;
    if (liveMap) {
      for (const act of liveMap.values()) {
        if (act.pendingInput?.id === requestId) {
          targetActivity = act;
          break;
        }
      }
    }
    const sessionId = targetActivity?.pendingInput?.sessionId || targetActivity?.sessionId;
    if (!targetActivity || !sessionId) {
      throw new BotGroupValidationError("找不到对应的待回答提问或无权限跨群操作", "botgroup_input_request_not_found", 404);
    }
    if (typeof this.sessions.resolveInputRequest !== "function") {
      throw new BotGroupValidationError("当前会话引擎暂不支持运行时提问回调", "botgroup_input_unavailable", 503);
    }
    const resolved = await this.sessions.resolveInputRequest(sessionId, requestId, answers, options);
    if (!resolved) {
      throw new BotGroupValidationError("找不到对应的待回答提问或已处理", "botgroup_input_request_not_found", 404);
    }
    if (targetActivity.pendingInput?.id === requestId && resolved.status !== "pending") {
      delete targetActivity.pendingInput;
      if (targetActivity.pendingApproval) {
        targetActivity.status = "waiting_approval";
        targetActivity.label = `等待人工审批：${targetActivity.pendingApproval.summary}`;
      } else if (targetActivity.status === "waiting_input") {
        targetActivity.status = "running";
        targetActivity.label = "问题已回答，继续执行中…";
      }
      targetActivity.updatedAt = this.nowIso();
      this.scheduleLiveBroadcast(groupId);
    }
    return resolved;
  }

  /** 校验群归属并解析可供下载/预览的附件元数据。 */
  async resolveAttachmentForDownload(
    groupId: string,
    attachmentId: string,
  ): Promise<SessionAttachment | undefined> {
    const group = await this.store.getGroup(groupId);
    if (!group) {
      throw new BotGroupValidationError(`研发群 ${groupId} 不存在`, "botgroup_not_found", 404);
    }
    const attachmentsDir = this.store.attachmentsDir(group.id);
    return readBotGroupAttachmentMeta(attachmentsDir, group.id, attachmentId);
  }

  /** 将已通过安全校验的本地文件原子复制为指定协作群的专属附件，任一步失败回滚本批产物。 */
  async ingestLocalFilesAsAttachments(
    groupId: string,
    sourceFiles: ReadonlyArray<{
      absolutePath: string;
      originalName: string;
      mimeType?: string;
    }>,
  ): Promise<{ attachments: SessionAttachment[]; cleanup: () => Promise<void> }> {
    const group = await this.store.getGroup(groupId);
    if (!group) {
      throw new BotGroupValidationError(`研发群 ${groupId} 不存在`, "botgroup_not_found", 404);
    }
    if (!group.enabled) {
      throw new BotGroupValidationError("该研发群已停用", "botgroup_disabled", 409);
    }
    if (sourceFiles.length === 0) {
      return { attachments: [], cleanup: async () => undefined };
    }
    if (sourceFiles.length > BOTGROUP_MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new BotGroupValidationError(
        `单条消息最多附带 ${BOTGROUP_MAX_ATTACHMENTS_PER_MESSAGE} 个附件`,
        "too_many_attachments",
        413,
      );
    }

    const attachmentsDir = this.store.attachmentsDir(group.id);
    const createdPaths: string[] = [];
    const attachments: SessionAttachment[] = [];
    try {
      for (const sourceFile of sourceFiles) {
        const copied = await copyLocalFileAsBotAttachment({
          sourceAbsolutePath: sourceFile.absolutePath,
          originalName: sourceFile.originalName,
          mimeType: sourceFile.mimeType,
          ownerField: "groupId",
          ownerId: group.id,
          attachmentsDir,
          relativePathSegments: [".rcodex", "attachments", group.id],
          errorPrefix: "botgroup",
          createError: (message, code, statusCode) =>
            new BotGroupValidationError(message, code, statusCode),
        });
        createdPaths.push(...copied.createdPaths);
        attachments.push(copied.attachment);
      }
      return {
        attachments,
        cleanup: () => cleanupCopiedBotAttachmentPaths(createdPaths),
      };
    } catch (error) {
      await cleanupCopiedBotAttachmentPaths(createdPaths);
      throw error;
    }
  }

  /** 按服务端已落盘元数据校验并解析消息附件，防止客户端伪造路径越权读取文件。 */
  private async resolveMessageAttachments(
    groupId: string,
    rawAttachments: unknown,
  ): Promise<SessionAttachment[]> {
    if (rawAttachments === undefined || rawAttachments === null) return [];
    if (!Array.isArray(rawAttachments)) {
      throw new BotGroupValidationError("attachments 必须为数组", "botgroup_invalid_attachments", 400);
    }
    if (rawAttachments.length > BOTGROUP_MAX_ATTACHMENTS_PER_MESSAGE) {
      throw new BotGroupValidationError(
        `单条消息最多附带 ${BOTGROUP_MAX_ATTACHMENTS_PER_MESSAGE} 个附件`,
        "too_many_attachments",
        400,
      );
    }
    const attachmentsDir = this.store.attachmentsDir(groupId);
    const resolved: SessionAttachment[] = [];
    const seen = new Set<string>();
    for (const item of rawAttachments) {
      if (!item || typeof item !== "object") {
        throw new BotGroupValidationError("附件格式不合法", "botgroup_invalid_attachment", 400);
      }
      const id = typeof (item as Record<string, unknown>).id === "string"
        ? String((item as Record<string, unknown>).id).trim()
        : "";
      if (!id) {
        throw new BotGroupValidationError("附件缺少有效 id", "botgroup_invalid_attachment", 400);
      }
      if (seen.has(id)) continue;
      const meta = await readBotGroupAttachmentMeta(attachmentsDir, groupId, id);
      if (!meta) {
        throw new BotGroupValidationError(`找不到群附件 ${id}`, "botgroup_attachment_not_found", 400);
      }
      seen.add(id);
      resolved.push(meta);
    }
    return resolved;
  }

  /**
   * 供全局 ScheduleExecutor 调用：定时唤醒协作群执行任务并等待本轮自主协作链完成，汇总回复产出。
   * 定时触发轮次自动禁用自调度指令，防止无人值守死循环派生新任务。
   */
  async executeScheduledPrompt(input: {
    groupId: string;
    schedule: ScheduleDefinition;
    run: ScheduleRun;
    timeoutMs: number;
  }): Promise<ScheduleExternalTargetResult> {
    const group = await this.store.getGroup(input.groupId);
    if (!group) {
      return { status: "needs_attention", errorCode: "schedule_target_group_not_found" };
    }
    if (!group.enabled) {
      return { status: "needs_attention", errorCode: "schedule_target_group_disabled" };
    }
    if (this.deliveryCoordinator.isGroupBusy(group.id)) {
      return { status: "skipped_busy", errorCode: "botgroup_busy" };
    }

    const availableMembers = [];
    const memberNamesByBotId = new Map<string, string>();
    const memberDescriptionsByBotId = new Map<string, string>();
    for (const member of group.members) {
      const bot = await this.taskBotStore.getBot(member.botId);
      if (bot && bot.enabled) {
        availableMembers.push(member);
        memberNamesByBotId.set(member.botId, bot.name);
        if (bot.description) memberDescriptionsByBotId.set(member.botId, bot.description);
      }
    }
    if (availableMembers.length === 0) {
      return { status: "needs_attention", errorCode: "botgroup_no_available_member" };
    }

    const beforeIndex = await this.store.getMessageIndex(group.id);
    const beforeSeq = beforeIndex.latestSeq;
    const [recent, globalSettings] = await Promise.all([
      this.store.queryMessages(group.id, { limit: 16 }),
      this.store.getGlobalSettings(),
    ]);
    const decision = await routeGroupMessage({
      group,
      availableMembers,
      memberNamesByBotId,
      memberDescriptionsByBotId,
      globalSettings,
      content: input.schedule.prompt,
      explicitMentions: input.schedule.targetMentions,
      recentMessages: recent.messages,
      pendingAsks: beforeIndex.pendingAsks ?? [],
      providers: this.providers,
      fetchImpl: this.fetchImpl,
      onUsage: this.onRouterUsage,
    });

    for (const stage of decision.routingTrace?.stages ?? []) countStage(this.schedulingMetrics, stage);
    const senderName = `定时任务 · ${input.schedule.name}`;
    const leadMember = availableMembers.find((m) => m.isLead) ?? availableMembers[0];
    const admitted = await this.admitNonPreemptiveTask(group,async ledger=>{
    if (ledger && Object.values((await ledger.read()).tasks).some(t=>t.identity.scheduleRunId===input.run.id)) return;
    const scheduleUserMessage = await this.appendAndBroadcastMessage(group.id, {
      senderType: "user",
      senderName,
      kind: "chat",
      mentions: decision.matchedHandles,
      content: input.schedule.prompt,
      meta: {
        scheduleId: input.schedule.id,
        scheduleRunId: input.run.id,
        routeReason: decision.reason, targetSource: decision.targetSource, routingTrace: decision.routingTrace,
        ...(decision.claims.length > 0 ? { claims: decision.claims } : {}),
      },
    });

    this.interruptedChatGroups.delete(group.id);
    const task = await ledger?.createTask({groupId:group.id,taskId:`${group.id}:${scheduleUserMessage.seq}`,
      rootSeq:scheduleUserMessage.seq,origin:"schedule",scheduleRunId:input.run.id},decision.targetBotIds,scheduleUserMessage.id,leadMember?.botId);
    const started = this.deliveryCoordinator.startChain({
      scope:task && deliveryScope(task),
      groupId: group.id,
      senderName,
      content: input.schedule.prompt,
      targetBotIds: decision.targetBotIds,
      maxHops: group.orchestration.maxAutonomousHops ?? BOTGROUP_DEFAULT_AUTONOMOUS_HOPS,
      maxPingPongRounds: group.orchestration.maxPingPongRounds ?? BOTGROUP_DEFAULT_PINGPONG_LIMIT,
      fanInEnabled: group.orchestration.autonomousEnabled !== false,
      defaultSynthesizerBotId: leadMember?.botId,
      sourceMessageSeq: scheduleUserMessage.seq,
    });
    this.scheduledGenerationsByGroup.set(group.id, started.generation);

    return {started,task,ledger};
    });
    if (!admitted) return {status:"skipped_busy",errorCode:"botgroup_busy"};
    const {started,task,ledger} = admitted;
    if (ledger && task) {
      const id=task.identity.taskId;
      const deadline=Date.now()+Math.max(30000,input.timeoutMs);
      try {
        for (;;) {
          const current=await ledger.getTask(id);
          if (current.status!=="running") {
            if (current.status==="cancelled") return {status:"cancelled",errorCode:"schedule_cancelled"};
            const replies:string[]=[];
            for (const seq of current.resultMessageSeqs) {
              const page=await this.store.queryMessages(group.id,{aroundSeq:seq,limit:1});
              const m=page.messages.find(m=>m.seq===seq && m.meta?.taskId===id && m.senderType==="bot");
              if (!m) return {status:"needs_attention",errorCode:"schedule_no_bot_reply"};
              replies.push("【"+m.senderName+"】\n"+m.content);
            }
            await ledger.update(id,undefined,t=>{t.scheduleResultReadAt=this.nowIso()});
            if (!replies.length || current.status!=="completed") return {status:"needs_attention",errorCode:"schedule_no_bot_reply"};
            return {status:"succeeded",answer:replies.join("\n\n")};
          }
          if (Date.now()>=deadline && await this.cancelTask(group.id,id)) {
            await ledger.update(id,undefined,t=>{ t.scheduleResultReadAt=this.nowIso(); });
            return {status:"failed",errorCode:"schedule_runtime_timeout"};
          }
          await new Promise(resolve=>setTimeout(resolve,100));
        }
      } finally {this.scheduledGenerationsByGroup.delete(group.id);}
    }
    let timedOut = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.deliveryCoordinator.waitIdle(group.id),
        new Promise<void>((resolve) => {
          timeoutHandle = setTimeout(() => {
            timedOut = true;
            resolve();
          }, Math.max(30_000, input.timeoutMs));
          timeoutHandle.unref?.();
        }),
      ]);
      if (timedOut) {
        await this.interruptGroup(group.id).catch(() => undefined);
        return {
          status: "failed",
          errorCode: "schedule_runtime_timeout",
        };
      }
      const delta = await this.store.queryMessages(group.id, { afterSeq: beforeSeq, limit: 50 });
      const botReplies = delta.messages
        .filter((msg) => msg.senderType === "bot" && msg.content.trim().length > 0)
        .map((msg) => `【${msg.senderName}】\n${msg.content.trim()}`);
      return {
        status: "succeeded",
        answer: botReplies.length > 0 ? botReplies.join("\n\n") : "协作群已完成本次定时任务。",
      };
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (this.scheduledGenerationsByGroup.get(group.id) === started.generation) {
        this.scheduledGenerationsByGroup.delete(group.id);
      }
    }
  }

  /** 发送群聊消息并触发三层路由回复（显式 @ -> 轻量路由 -> Lead 兜底）。支持 replyToAskSeq/replyToAskId 定向拍板与重复点击幂等短路。 */
  async sendGroupMessage(groupId: string, input: GroupSendInput & {
    replyToAskSeq?: undefined; replyToAskId?: undefined; click?: undefined;
  }): Promise<SentMessage>;
  async sendGroupMessage(groupId: string, input: GroupSendInput): Promise<SendResult>;
  async sendGroupMessage(groupId: string, input: GroupSendInput): Promise<SendResult> {
    if (input.clientMessageId === undefined) return this.executeGroupSend(groupId, input);
    const senderName = (!input.click && input.senderName?.trim()) || this.resolveDefaultSenderName?.()?.trim() || "管理员";
    return this.messageDedupe.run(groupId, senderName, input, attempt => this.executeGroupSend(groupId, input, attempt));
  }

  private async executeGroupSend(groupId: string, input: GroupSendInput, attempt?: SendAttempt): Promise<SendResult> {
    const prevRoute=this.humanRoutes.get(groupId) ?? Promise.resolve();
    const route=prevRoute.then(async()=>{
    const group = await this.store.getGroup(groupId);
    if (!group) {
      throw new BotGroupValidationError(`研发群 ${groupId} 不存在`, "botgroup_not_found", 404);
    }
    if (!group.enabled) {
      throw new BotGroupValidationError("该研发群已停用", "botgroup_disabled", 409);
    }

    const prior = await attempt?.lookup(this.store);
    // 仅当旧续跑消息已落盘、但登记失败未建波次时，允许同请求复用原消息补登记。
    const retryRegistration = prior && input.resumeBoardTaskId && resolveTaskIsolationMode(group) === "enforced"
      && prior.meta?.continueTaskRootSeq === input.explicitContinueTaskRootSeq
      && !Object.values((await this.ledger(groupId).read()).tasks).some(t =>
        t.intents.some(i => i.sourceTurnId === prior.id));
    if (prior && !retryRegistration) {
      const message = prior.meta?.decisionId ? (await projectReviewMessages(this.ledger(group.id), [prior]))[0]! : prior;
      return replayMessage(message, (await this.store.getMessageIndex(group.id)).pendingAsks ?? []);
    }

    let replyToAskSeq: number | undefined;
    if (input.replyToAskSeq !== undefined) {
      if (
        typeof input.replyToAskSeq !== "number"
        || !Number.isInteger(input.replyToAskSeq)
        || input.replyToAskSeq <= 0
      ) {
        throw new BotGroupValidationError("replyToAskSeq 必须为正整数", "botgroup_invalid_ask_ref", 400);
      }
      replyToAskSeq = input.replyToAskSeq;
    }
    let replyToAskId: string | undefined;
    if (input.replyToAskId !== undefined) {
      if (typeof input.replyToAskId !== "string" || !input.replyToAskId.trim()) {
        throw new BotGroupValidationError("replyToAskId 必须为非空字符串", "botgroup_invalid_ask_ref", 400);
      }
      replyToAskId = input.replyToAskId.trim();
    }
    const hasExplicitAskTarget = replyToAskSeq !== undefined || Boolean(replyToAskId);

    // 解析并权威反查引用目标（优先 replyToSeq，兼容 quote.seq / 数字 messageId，严禁跨群 IDOR 或信任客户端摘录）
    let targetQuoteSeq: number | undefined;
    if (input.replyToSeq !== undefined) {
      if (
        typeof input.replyToSeq !== "number"
        || !Number.isInteger(input.replyToSeq)
        || input.replyToSeq <= 0
      ) {
        throw new BotGroupValidationError("replyToSeq 必须为正整数", "invalid_quote_ref", 400);
      }
      targetQuoteSeq = input.replyToSeq;
    } else if (input.quote !== undefined && input.quote !== null) {
      try {
        const parsedQuote = parseRawQuoteInput(input.quote);
        if (parsedQuote) {
          const parsedSeq = parsedQuote.seq ?? (/^\d+$/.test(parsedQuote.messageId) ? Number(parsedQuote.messageId) : NaN);
          if (!Number.isInteger(parsedSeq) || parsedSeq <= 0) {
            throw new BotGroupValidationError("协作群引用必须提供有效的本群消息序号", "invalid_quote_ref", 400);
          }
          targetQuoteSeq = parsedSeq;
        }
      } catch (error) {
        if (error instanceof MessageQuoteError) {
          throw new BotGroupValidationError(error.message, error.code, error.statusCode);
        }
        throw error;
      }
    }
    let resolvedQuote: MessageQuoteRef | undefined;
    if (targetQuoteSeq !== undefined) {
      const page = await this.store.queryMessages(group.id, { aroundSeq: targetQuoteSeq, limit: 1 });
      const quotedMsg = page.messages.find((m) => m.seq === targetQuoteSeq);
      if (!quotedMsg) {
        throw new BotGroupValidationError(
          "引用的群消息不存在或不属于当前协作群",
          "quote_target_not_found",
          404,
        );
      }
      const isDeleted = Boolean(quotedMsg.meta && (quotedMsg.meta as Record<string, unknown>).deleted === true);
      const hasRawContent = Boolean(quotedMsg.content?.trim());
      const hasQuotedAttachments = (quotedMsg.attachments?.length ?? 0) > 0;
      const excerpt = isDeleted
        ? DELETED_QUOTE_EXCERPT
        : hasRawContent
          ? formatQuoteExcerpt(quotedMsg.content)
          : hasQuotedAttachments
            ? ATTACHMENT_ONLY_QUOTE_EXCERPT
            : DELETED_QUOTE_EXCERPT;
      resolvedQuote = {
        messageId: String(quotedMsg.seq),
        seq: quotedMsg.seq,
        senderRole: quotedMsg.senderType === "user" ? "user" : "bot",
        ...(normalizeQuoteSenderName(quotedMsg.senderName)
          ? { senderName: normalizeQuoteSenderName(quotedMsg.senderName) }
          : {}),
        excerpt,
      };
    }

    const content = String(input.content ?? "").trim();
    const attachments = await this.resolveMessageAttachments(group.id, input.attachments);
    if (!content && attachments.length === 0) {
      throw new BotGroupValidationError("消息内容不能为空", "botgroup_empty_message", 400);
    }
    if (Buffer.byteLength(content, "utf8") > BOTGROUP_MAX_INPUT_BYTES) {
      throw new BotGroupValidationError("消息内容超出大小上限", "botgroup_message_too_large", 413);
    }


      const availableMembers: BotGroupMemberBinding[] = [];
      const memberBotsById = new Map<string, TaskBotConfig>();
      const memberNamesByBotId = new Map<string, string>();
      const memberDescriptionsByBotId = new Map<string, string>();
      for (const member of group.members) {
        const bot = await this.taskBotStore.getBot(member.botId);
        if (bot && bot.enabled) {
          availableMembers.push(member);
          memberBotsById.set(member.botId, bot);
          memberNamesByBotId.set(member.botId, bot.name);
          if (bot.description) memberDescriptionsByBotId.set(member.botId, bot.description);
        }
      }
      if (availableMembers.length === 0) {
        throw new BotGroupValidationError("群内暂无可用的智能体成员", "botgroup_no_available_member", 409);
      }

      const currentIndex = await this.store.getMessageIndex(group.id);
      let targetAskItem: BotGroupPendingAskItem | undefined;
      if (hasExplicitAskTarget) {
        const inspected = await this.store.inspectAskMessage(group.id, {
          seq: replyToAskSeq,
          messageId: replyToAskId,
        });
        if (!inspected.found || !inspected.ask || !inspected.status) {
          throw new BotGroupValidationError("找不到指定的待拍板卡片", "botgroup_ask_not_found", 404);
        }
        if(input.click){
          const ask=inspected.ask,click=input.click;
          const clickedOption=ask.meta?.review?.options?.find(o=>o.optionId===click.optionId);
          const rawOption=clickedOption && Array.isArray(ask.meta?.askUserOptions)
            ? ask.meta.askUserOptions[clickedOption.optionIndex]
            : undefined;
          const contentMatchesOption=input.content===content || (typeof rawOption==="string" && input.content===rawOption);
          checkReview(ask.id===replyToAskId && ask.seq===replyToAskSeq && contentMatchesOption &&
            !input.sourceMeta && !attachments.length && !resolvedQuote && !input.interrupt && !input.forceInterrupt,"invalid_click_payload",400,undefined,{groupId:group.id,askSeq:ask.seq});
          return this.enqueueGroupSend(group.id,async()=>{
            const current=await this.store.getGroup(group.id);
            checkReview(current?.enabled,"member_disabled",409,undefined,{groupId:group.id,askSeq:ask.seq});
            checkReview(!hasSubstantiveGroupSchedulingChange(group,current),"policy_changed",409,undefined,{groupId:group.id,askSeq:ask.seq});
            const ledger=await this.admission(current);
            checkReview(ledger,"task_uncertain",409,undefined,{groupId:group.id,askSeq:ask.seq});
            let clickedMessage: BotGroupMessage | undefined;
            const result = await submitReview({group:current,ledger,store:this.store,click,ask,content,
              senderName:attempt?.senderName || this.resolveDefaultSenderName?.()?.trim()||"管理员",
              enabled:new Set(availableMembers.map(m=>m.botId)),delivery:this.deliveryCoordinator,
              append:async msg => clickedMessage = await this.appendAndBroadcastMessage(group.id, attempt
                ? { ...msg, onAppended: attempt.onAppended, meta: { ...msg.meta, ...attempt.meta } } : msg),
              settled:async(seq,reply)=>{
                const result=await this.store.settlePendingAsk(group.id,{seq},{status:"resolved",resolvedBySeq:reply,
                  resolvedReply:content,resolvedAt:this.nowIso()});
                this.broadcastAskUpdated(group.id,[{messageId:ask.id,seq,askUserStatus:"resolved",askResolvedBySeq:reply}],result.pendingAsks,seq);
                this.taskBoardStore.scheduleGroupSync(group.id);
              }});
            return attempt && clickedMessage ? { ...result, userMessage: clickedMessage } : result;
          });
        }
        if (inspected.ask.meta?.review) {
          checkReview(inspected.status!=="dismissed","ask_not_pending",409,undefined,{groupId:group.id,askSeq:inspected.ask.seq});
          if(inspected.status==="pending") checkReview(availableMembers.some(m=>m.botId===inspected.ask!.senderBotId),"member_disabled",409,undefined,{groupId:group.id,askSeq:inspected.ask.seq});
        }
        if (inspected.status !== "pending") {
          let latestPendingAsks = currentIndex.pendingAsks ?? [];
          if (latestPendingAsks.some((item) => item.seq === inspected.ask!.seq)) {
            const healed = await this.store.settlePendingAsk(
              group.id,
              { seq: inspected.ask.seq },
              { status: "dismissed" },
            );
            latestPendingAsks = healed.pendingAsks;
            if (healed.ask) {
              this.taskBoardStore.scheduleGroupSync(group.id);
              this.broadcastAskUpdated(
                group.id,
                [
                  {
                    messageId: healed.ask.id,
                    seq: healed.ask.seq,
                    askUserStatus: healed.currentStatus ?? inspected.status,
                    ...(healed.resolvedBySeq !== undefined ? { askResolvedBySeq: healed.resolvedBySeq } : {}),
                    ...(typeof healed.ask.meta?.askResolvedReply === "string"
                      ? { askResolvedReply: healed.ask.meta.askResolvedReply }
                      : {}),
                    ...(typeof healed.ask.meta?.askResolvedAt === "string"
                      ? { askResolvedAt: healed.ask.meta.askResolvedAt }
                      : {}),
                  },
                ],
                healed.pendingAsks,
                healed.ask.seq,
              );
            }
          }
          const lastQuestion = latestPendingAsks.at(-1)?.question;
          return {
            alreadyResolved: true as const,
            askStatus: inspected.status,
            ...(inspected.resolvedBySeq !== undefined ? { resolvedBySeq: inspected.resolvedBySeq } : {}),
            pendingAsk: latestPendingAsks.length > 0,
            pendingAskCount: latestPendingAsks.length,
            ...(lastQuestion ? { pendingAskQuestion: lastQuestion } : {}),
            pendingAsks: latestPendingAsks,
          };
        }
        const askOptions = Array.isArray(inspected.ask.meta?.askUserOptions)
          ? inspected.ask.meta.askUserOptions
              .map((opt) => (typeof opt === "string" ? opt.trim() : ""))
              .filter(Boolean)
              .slice(0, 6)
          : undefined;
        targetAskItem = {
          messageId: inspected.ask.id,
          seq: inspected.ask.seq,
          botId: inspected.ask.senderBotId ?? "",
          senderName: inspected.ask.senderName || "群成员",
          question:
            summarizePendingAskQuestion(inspected.ask.meta?.askUserQuestion, inspected.ask.content)
            || "等待管理员拍板",
          ...(askOptions && askOptions.length > 0 ? { options: askOptions } : {}),
          createdAt: inspected.ask.createdAt,
        };
      }

      const forceInterrupt = !hasExplicitAskTarget && !input.sourceMeta && (input.interrupt === true || input.forceInterrupt === true);
      // 同成员连续拍板并发保护：定向拍板强制走 queue 排队，严禁 steer 插话混入在途作业上下文
      const deliveryMode = hasExplicitAskTarget
        ? "queue"
        : input.deliveryMode === "queue"
          ? "queue"
          : "auto";
      const busyBotIds = this.collectActiveGroupBotIds(group.id);
      const busyBotSummaries = !forceInterrupt && busyBotIds.size > 0
        ? this.collectBusyBotSummaries(group.id, busyBotIds, memberBotsById)
        : undefined;
      const [recent, globalSettings, recentTasks] = await Promise.all([
        this.store.queryMessages(group.id, { limit: 16 }),
        this.store.getGlobalSettings(),
        forceInterrupt || input.sourceMeta || hasExplicitAskTarget || input.skipImplicitAskMatch || !this.providers || availableMembers.length < 2
          ? [] : this.taskBoardStore.recentRoutingTasks(group.id),
      ]);
      const currentPendingAsks = currentIndex.pendingAsks ?? [];
      const routingContent = content || `附带附件：${attachments.map((a) => a.originalName).join("、")}`;
      const decision = await routeGroupMessage({
        group,
        availableMembers,
        memberNamesByBotId,
        memberDescriptionsByBotId,
        ...(!forceInterrupt && busyBotIds.size > 0 ? { busyBotIds, busyBotSummaries } : {}),
        forceInterrupt,
        deliveryMode,
        globalSettings,
        content: routingContent,
        explicitMentions: hasExplicitAskTarget ? undefined : input.mentions,
        recentMessages: recent.messages,
        recentTasks,
        pendingAsks: input.skipImplicitAskMatch ? [] : currentPendingAsks,
        ...(targetAskItem ? { replyToAskSeq: targetAskItem.seq, replyToAskId: targetAskItem.messageId, targetAsk: targetAskItem } : {}),
        providers: input.resumeBoardTaskId ? undefined : this.providers,
        fetchImpl: this.fetchImpl,
        onUsage: this.onRouterUsage,
      });
      for (const stage of decision.routingTrace?.stages ?? []) countStage(this.schedulingMetrics, stage);
      if (decision.mentionSplitMode) {
        this.schedulingMetrics.multiMentionSplitCount += 1;
      } else if (decision.mentionSplitFallback) {
        this.schedulingMetrics.multiMentionFallbackCount += 1;
      }

      return this.enqueueGroupSend(group.id,async()=>{
      const latestGroup = await this.store.getGroup(group.id);
      if (!latestGroup?.enabled || hasSubstantiveGroupSchedulingChange(group, latestGroup))
        throw new BotGroupValidationError("群配置已变更，请重新确认","botgroup_busy",409);
      const ledger = await this.admission(group, forceInterrupt);
      // 路由与入队之间可能已有会话续跑或管理员操作，写入前重读权威状态。
      const boardResume = input.resumeBoardTaskId
        ? await this.requireResumableTask(latestGroup, input.resumeBoardTaskId) : undefined;
      if (boardResume && (boardResume.task.rootSeq !== input.explicitContinueTaskRootSeq ||
          boardResume.task.resumeStrategy !== "continue_task")) {
        throw new BotGroupValidationError("任务状态已变化，请刷新看板", "botgroup_task_not_resumable", 400);
      }
      if (ledger && targetAskItem) {
        const current=await this.store.inspectAskMessage(group.id,{seq:targetAskItem.seq});
        if (current.status!=="pending") throw new BotGroupValidationError("拍板状态已变化","botgroup_busy",409);
      }
      // 先完成台账读取、跨群重复幂等、待拍板核销复核与任务归属解析，再判定是否允许同任务热注入，避免先 steer 后冲突。
      const records = ledger ? Object.values((await ledger.read()).tasks) : [];
      const duplicate = input.sourceMeta && records.find(t=>t.identity.dispatchId===input.sourceMeta!.dispatchId);
      if (duplicate) {
        const seq = duplicate.identity.rootSeq;
        const old = (await this.store.queryMessages(group.id,{aroundSeq:seq,limit:1})).messages.find(m=>m.seq===seq);
        if (!old) throw new BotGroupValidationError("原投放记录缺失","botgroup_ledger_unavailable",503);
        return {userMessage:old,routedBotIds:[],routeReason:"dispatch",steeredBotIds:[],pendingAsk:!!currentPendingAsks.length,
          pendingAskCount:currentPendingAsks.length,pendingAsks:currentPendingAsks};
      }
      // 允许 enforced 模式下由路由器唯一消歧出的 matchedAskSeq（如「补充说明」回填文本发送未带 replyToAskSeq）核销对应待拍板；
      // 跨群投放（sourceMeta）与强制打断绝不触发隐式核销；锁内必须实时复核 ask 状态防并发竞态。
      let resolvedTargetSeq = hasExplicitAskTarget
        ? targetAskItem!.seq
        : (!forceInterrupt && !input.sourceMeta && !input.skipImplicitAskMatch ? decision.matchedAskSeq : undefined);
      let matchedPendingItem = hasExplicitAskTarget
        ? targetAskItem
        : (resolvedTargetSeq !== undefined
          ? currentPendingAsks.find((a) => a.seq === resolvedTargetSeq)
          : undefined);
      if (!hasExplicitAskTarget && resolvedTargetSeq !== undefined) {
        if (!matchedPendingItem) {
          resolvedTargetSeq = undefined;
        } else {
          const liveAsk = await this.store.inspectAskMessage(group.id, { seq: resolvedTargetSeq });
          if (liveAsk.status !== "pending") {
            resolvedTargetSeq = undefined;
            matchedPendingItem = undefined;
          }
        }
      }
      const matchedParent = resolvedTargetSeq !== undefined
        ? records.find(t => t.pendingAskSeqs.includes(resolvedTargetSeq!))
        : undefined;
      // 其他分支仍在途时，台账保持 running；已登记的待拍板可独立回复。
      const canReply = (status: string) => status === "waiting_user" || status === "running";
      if (matchedParent && !canReply(matchedParent.status)) {
        if (hasExplicitAskTarget) {
          throw new BotGroupValidationError("请核对原任务状态");
        }
        resolvedTargetSeq = undefined;
        matchedPendingItem = undefined;
      }
      const parent = resolvedTargetSeq !== undefined ? matchedParent : undefined;
      if (resolvedTargetSeq && matchedPendingItem && !parent &&
          (await this.store.inspectAskMessage(group.id,{seq:resolvedTargetSeq})).ask?.meta?.review) {
        checkReview(false,"ask_not_pending",409,undefined,{groupId:group.id,askSeq:resolvedTargetSeq});
      }
      if (!forceInterrupt && taskHasUncertainIntent(parent)) {
        throw new BotGroupValidationError(
          "该任务存在待核对交付，请核对后强制打断或发起新任务",
          "botgroup_ledger_unavailable",
          503,
        );
      }
      // 明确的续跑指令不依赖路由模型或近期看板窗口，单成员群也能恢复。
      const trimmedContent = content.trim();
      const explicitRootMatch = /^(?:@\S+\s+)?继续(?:推进)?\s*#([1-9]\d*)[。！!]?$/u.exec(trimmedContent);
      const bareContinueMatch = BARE_CONTINUE.test(trimmedContent) && !attachments.length;
      const isPureContinueCommand = Boolean(explicitRootMatch || bareContinueMatch);
      const allowAnchor = !forceInterrupt && !input.sourceMeta && !hasExplicitAskTarget && !parent
        && !NEW_TASK.test(trimmedContent);
      let root = allowAnchor ? input.explicitContinueTaskRootSeq ?? (explicitRootMatch ? Number(explicitRootMatch[1]) : undefined) : undefined;
      if (allowAnchor && root === undefined && resolvedQuote?.seq) {
        root = await this.taskBoardStore.resolveTaskRootSeqByMessageSeq(group.id, resolvedQuote.seq);
      }
      if (allowAnchor && root === undefined && bareContinueMatch && !resolvedQuote) {
        const cutoff = this.now().getTime() - CONTINUE_WINDOW_MS;
        const recentRecords = records.filter(t => Date.parse(t.updatedAt) >= cutoff)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.identity.rootSeq - a.identity.rootSeq);
        const recoverable = recentRecords.find(t => t.status === "interrupted_by_restart" && canResumeLedgerTask(t))
          ?? recentRecords.find(canResumeLedgerTask)
          ?? recentRecords.find(t => t.status === "running" && t.intents.some(inFlight));
        root = recoverable?.identity.rootSeq;
      }
      if (allowAnchor && !resolvedQuote && !bareContinueMatch) root ??= decision.continueTaskRootSeq;
      const ledgerRoot = boardResume?.snapshot?.rootSeq ?? root;
      const matchedRootRecord = ledger && ledgerRoot !== undefined
        ? records.find(t => t.identity.rootSeq === ledgerRoot) : undefined;
      const continued = matchedRootRecord && canContinue(matchedRootRecord) ? matchedRootRecord : undefined;
      if (boardResume && matchedRootRecord?.status === "running" &&
          matchedRootRecord.updatedAt !== boardResume.snapshot?.updatedAt) {
        throw this.taskAlreadyRunning((await this.taskBoardStore.runtimeTask(group, boardResume.task.id))?.task);
      }
      if (boardResume && matchedRootRecord && !continued)
        throw new BotGroupValidationError("当前任务不可继续", "botgroup_task_not_resumable", 400);
      const staleRunning = continued?.status === "running"
        && this.now().getTime() - Date.parse(continued.updatedAt) >= BOARD_LEDGER_STALE_RUNNING_MS
        && (boardResume ?? await this.taskBoardStore.runtimeTask(group, `bt_${group.id}_${root}`))?.task.canResume === true;
      const extend = isPureContinueCommand && isLimitAttention(continued?.attentionReason);
      const extensionLimit = () => new BotGroupValidationError("已达连续顺延上限，请补充具体指令",
        "botgroup_task_not_resumable", 400, { reason: "extension_limit_reached" });
      if (extend && (continued?.pauseExtensionCount ?? 0) >= BOTGROUP_MAX_PAUSE_EXTENSIONS) throw extensionLimit();
      const supersededContinueNotice = Boolean(
        explicitRootMatch
        && ledger
        && !forceInterrupt
        && !input.sourceMeta
        && !hasExplicitAskTarget
        && !parent
        && !continued && !boardResume,
      );
      if (!forceInterrupt && taskHasUncertainIntent(matchedRootRecord)) {
        throw new BotGroupValidationError(
          "该任务存在待核对交付，请核对后强制打断或发起新任务",
          "botgroup_ledger_unavailable",
          503,
        );
      }

      // 幂等保护：纯「继续」/「继续推进 #N」命中已在执行中（running 且有 inFlight 意图）的任务时，
      // 严禁重复建波次或重复派单导致波次冲突与死锁，直接幂等返回。
      const idempotentContinueActive = Boolean(
        isPureContinueCommand
        && continued
        && continued.status === "running" && !staleRunning
        && continued.intents.some(inFlight),
      );
      if (idempotentContinueActive && continued) {
        if (boardResume) throw this.taskAlreadyRunning(boardResume.task);
        const currentPending = (await this.store.getMessageIndex(group.id)).pendingAsks ?? [];
        const latestMsgs = await this.store.queryMessages(group.id, { limit: 1 });
        const lastMsg = latestMsgs.messages.at(-1);
        if (lastMsg) {
          const lastPendingQuestion = currentPending.at(-1)?.question;
          return {
            userMessage: lastMsg,
            routedBotIds: [],
            routeReason: "continue_idempotent" as typeof decision.reason,
            steeredBotIds: [],
            pendingAsk: currentPending.length > 0,
            pendingAskCount: currentPending.length,
            ...(lastPendingQuestion ? { pendingAskQuestion: lastPendingQuestion } : {}),
            pendingAsks: currentPending,
          };
        }
      }

      // 若是重启中断/异常停摆后恢复续跑，先清理该群残留的内存脏状态（如中断标记与失效的会话绑定占槽）
      const resumingInterruptedTask = Boolean(
        continued && (canResumeLedgerTask(continued) || staleRunning),
      );
      // 只在用户明确续跑且缺失成员均可用时补派，保留原任务锚点。
      const missing = continued && resumingInterruptedTask && isPureContinueCommand
        ? resumableWaveBots(continued) : [];
      const resumeMissing = missing.length > 0 && missing.every(id => availableMembers.some(m => m.botId === id));
      if (resumeMissing) {
        decision.targetBotIds = missing;
        delete decision.sequentialFollowUps;
        delete decision.taskByBotId;
      } else if (boardResume && !decision.targetBotIds.length) {
        decision.targetBotIds = [(availableMembers.find(m => m.isLead) ?? availableMembers[0]!).botId];
      }
      if (resumingInterruptedTask) {
        this.interruptedChatGroups.delete(group.id);
        for (const [sid, binding] of [...this.activeBindingsBySessionId.entries()]) {
          if (binding.groupId !== group.id) continue;
          const native = this.sessions.getSessionById(sid);
          if (!native || ["completed", "failed", "cancelled", "interrupted"].includes(native.status)) {
            this.activeBindingsBySessionId.delete(sid);
          }
        }
      }

      const senderName = attempt?.senderName
        || input.senderName?.trim()
        || this.resolveDefaultSenderName?.()?.trim()
        || "管理员";
      const steerPromptText = `[群内 ${senderName} 中途追加要求]\n${prependQuoteContextToPrompt(content || "请查看本条消息附带的附件并一并处理。", resolvedQuote)}`;

      const steeredBotIds: string[] = [];
      const steeredTargets: Array<{ botId: string; sessionId: string; taskScope?: ActiveTurnTaskScope }> = [];
      const steeredActiveTasks: PersistedTaskRecord[] = [];
      const queuedBusyBotIds: string[] = [];
      const steerFallbackBotIds: string[] = [];
      const queueTargetBotIds: string[] = [];

      if (forceInterrupt) {
        queueTargetBotIds.push(...decision.targetBotIds);
      } else {
        for (const targetBotId of decision.targetBotIds) {
          if (!busyBotIds.has(targetBotId)) {
            queueTargetBotIds.push(targetBotId);
            continue;
          }
          const intent = deliveryMode === "queue"
            ? "queue"
            : (decision.deliveryIntents?.[targetBotId]
              ?? (decision.reason === "mention" ? "steer" : "queue"));
          if (intent !== "steer") {
            queuedBusyBotIds.push(targetBotId);
            queueTargetBotIds.push(targetBotId);
            continue;
          }

          let activeTaskScope: ActiveTurnTaskScope | undefined;
          let activeTask: PersistedTaskRecord | undefined;
          if (ledger) {
            // 定向拍板、隐式拍板核销与跨群投放属于策略性隔离，必须走队列（不计为竞态降级）。
            if (input.sourceMeta || hasExplicitAskTarget || resolvedTargetSeq !== undefined) {
              queuedBusyBotIds.push(targetBotId);
              queueTargetBotIds.push(targetBotId);
              continue;
            }
            const activeBinding = this.findActiveSessionBinding(group.id, targetBotId);
            activeTaskScope = activeBinding?.taskScope;
            if (!activeTaskScope) {
              queuedBusyBotIds.push(targetBotId);
              queueTargetBotIds.push(targetBotId);
              continue;
            }
            activeTask = records.find((t) => t.identity.taskId === activeTaskScope!.taskId);
            if (!activeTask || (root !== undefined && root !== activeTask.identity.rootSeq)) {
              queuedBusyBotIds.push(targetBotId);
              queueTargetBotIds.push(targetBotId);
              continue;
            }
            const activeIntent = activeTask.intents.find((i) => i.intentId === activeTaskScope!.intentId);
            if (activeTask.status !== "running" || activeIntent?.status !== "dispatched") {
              // 满足同任务条件但原回合恰逢校验瞬间结算/结束，归为竞态降级排队。
              queuedBusyBotIds.push(targetBotId);
              steerFallbackBotIds.push(targetBotId);
              queueTargetBotIds.push(targetBotId);
              continue;
            }
          }

          const steerRes = await this.trySteerActiveBot({
            groupId: group.id,
            targetBotId,
            bot: memberBotsById.get(targetBotId),
            prompt: steerPromptText,
            attachments,
            activeTaskScope,
          });
          if (steerRes.status === "steered") {
            steeredBotIds.push(targetBotId);
            steeredTargets.push({
              botId: targetBotId,
              sessionId: steerRes.sessionId,
              ...(activeTaskScope ? { taskScope: activeTaskScope } : {}),
            });
            if (activeTask) steeredActiveTasks.push(activeTask);
          } else if (steerRes.status === "unsupported") {
            queuedBusyBotIds.push(targetBotId);
            queueTargetBotIds.push(targetBotId);
          } else {
            // 恰逢任务刚结束、处于审批/队列或底层不可插话时，无感降级排队下一轮，绝不丢失指令。
            queuedBusyBotIds.push(targetBotId);
            steerFallbackBotIds.push(targetBotId);
            queueTargetBotIds.push(targetBotId);
          }
        }
      }

      if (forceInterrupt) {
        const cleared = await this.store.clearPendingAsks(group.id, "forced_interrupt", this.nowIso());
        if (cleared.changes.length > 0) {
          this.broadcastAskUpdated(group.id, cleared.changes, cleared.pendingAsks);
        }
      }

      const userMeta: Record<string, unknown> = {
        ...(attempt ? { ...attempt.meta, routedBotIds: decision.targetBotIds } : {}),
        routeReason: decision.reason, targetSource: decision.targetSource, routingTrace: decision.routingTrace,
        ...(decision.claims.length > 0 ? { claims: decision.claims } : {}),
        ...(decision.deliveryIntents && Object.keys(decision.deliveryIntents).length > 0
          ? { deliveryIntents: decision.deliveryIntents }
          : {}),
        ...(decision.deliveryDecisionSource
          ? { deliveryDecisionSource: decision.deliveryDecisionSource }
          : {}),
        ...(forceInterrupt ? { forcedInterrupt: true } : {}),
        ...(root !== undefined && (!matchedRootRecord || continued) ? { continueTaskRootSeq: root } : {}),
        ...(steeredBotIds.length > 0 ? { steeredBotIds } : {}),
        ...(queuedBusyBotIds.length > 0 ? { busyDeferredBotIds: queuedBusyBotIds } : {}),
        ...(steerFallbackBotIds.length > 0 ? { steerFallbackBotIds } : {}),
        ...(deliveryMode === "queue" && decision.reason === "mention" ? { steerDeliveryMode: "queue" } : {}),
        ...(input.sourceMeta ? { dispatchedFrom: input.sourceMeta } : {}),
        ...(resolvedQuote ? { quote: resolvedQuote } : {}),
        ...(resolvedTargetSeq !== undefined && matchedPendingItem
          ? { replyToAskSeq: matchedPendingItem.seq, replyToAskId: matchedPendingItem.messageId }
          : (targetAskItem ? { replyToAskSeq: targetAskItem.seq, replyToAskId: targetAskItem.messageId } : {})),
        ...(resolvedTargetSeq !== undefined ? { resolvedAskSeqs: [resolvedTargetSeq] } : {}),
      };
      if (ledger) {
        // 同任务热注入命中单一活跃任务且无冲突 continued 时，回填任务根序号便于看板归组。
        const uniqueSteeredTaskRootSeqs = [
          ...new Set(steeredActiveTasks.map((t) => t.identity.rootSeq)),
        ];
        if (!forceInterrupt && !input.sourceMeta && !continued && uniqueSteeredTaskRootSeqs.length === 1) {
          userMeta.continueTaskRootSeq = uniqueSteeredTaskRootSeqs[0];
        }
      }
      const userMessage = prior ?? await this.appendAndBroadcastMessage(group.id, {
        senderType: "user",
        senderName,
        kind: "chat",
        mentions: decision.reason === "mention" ? decision.matchedHandles : [],
        content,
        ...(attachments.length > 0 ? { attachments } : {}),
        meta: userMeta,
        onAppended: attempt?.onAppended,
      });

      // userMessage 已携带 resolvedAskSeqs 落盘并广播，必须先原子核销待拍板卡片与消息索引，
      // 防止后续台账登记抛出 409/异常时跳过 settlePendingAsk 留下僵尸待拍板。
      let latestPendingAsks: BotGroupPendingAskItem[] | undefined;
      if (resolvedTargetSeq !== undefined) {
        const settled = await this.store.settlePendingAsk(
          group.id,
          { seq: resolvedTargetSeq },
          {
            status: "resolved",
            resolvedBySeq: userMessage.seq,
            resolvedReply: content || routingContent,
            resolvedAt: this.nowIso(),
          },
        );
        latestPendingAsks = settled.pendingAsks;
        if (settled.settled && settled.ask) {
          this.taskBoardStore.scheduleGroupSync(group.id);
          this.broadcastAskUpdated(
            group.id,
            [
              {
                messageId: settled.ask.id,
                seq: settled.ask.seq,
                askUserStatus: "resolved",
                askResolvedBySeq: userMessage.seq,
                ...(typeof settled.ask.meta?.askResolvedReply === "string"
                  ? { askResolvedReply: settled.ask.meta.askResolvedReply }
                  : {}),
                ...(typeof settled.ask.meta?.askResolvedAt === "string"
                  ? { askResolvedAt: settled.ask.meta.askResolvedAt }
                  : {}),
              },
            ],
            settled.pendingAsks,
            settled.ask.seq,
          );
        }
      }

      let scope: DeliveryScope | undefined;
      let idempotentSkippedInLock = false;
      if (supersededContinueNotice && root !== undefined) {
        const statusDesc = matchedRootRecord
          ? (matchedRootRecord.status === "completed" ? "已完成"
            : matchedRootRecord.status === "cancelled" ? "已取消"
              : "已结束")
          : "已失效或不存在";
        await this.appendAndBroadcastMessage(group.id, {
          senderType: "system",
          senderName: "群聊调度",
          kind: "stage_event",
          content: `原任务 #${root}${statusDesc}，已为您开启新波次继续推进。`,
          meta: { sourceMessageSeqs: [userMessage.seq], supersededRootSeq: root },
        });
      }
      if (ledger && queueTargetBotIds.length) {
        try {
        const lead=availableMembers.find(m=>m.isLead)?.botId ?? availableMembers[0]?.botId;
        if (forceInterrupt) await ledger.write(f=>{for(const t of Object.values(f.tasks)) if(cancelRecord(t)) t.revision++});
        if (parent) {
          // 写入用户消息期间，其他分支可能完成并推进版本。锁内复核目标，避免误拒无关更新。
          scope=await ledger.update(parent.identity.taskId,undefined,t=>{
            if (!canReply(t.status) || !t.pendingAskSeqs.includes(resolvedTargetSeq!)) {
              throw new BotGroupValidationError("拍板状态已变化","botgroup_busy",409);
            }
            const oldReview=t.reviews?.find(w=>w.ask?.seq===resolvedTargetSeq);
            if(oldReview) delete oldReview.ask;
            t.pendingAskSeqs=t.pendingAskSeqs.filter(seq=>seq!==resolvedTargetSeq);
            t.status="running";
            return {...deliveryScope(t,addWave(t,queueTargetBotIds,userMessage.id,"queue",1,lead,userMessage.seq)),replyToAskSeq:resolvedTargetSeq};
          },true);
        } else if (continued) {
          // 锁内按最新状态幂等复核，不依赖锁外快照 revision 避免连点触发 503 登记中断
          scope = await ledger.update(continued.identity.taskId, undefined, t => {
            if (boardResume && (t.revision !== continued.revision || t.pendingAskSeqs.length || taskHasUncertainIntent(t))) {
              throw new BotGroupValidationError("任务状态已变化，请刷新看板", "botgroup_busy", 409);
            }
            if (isPureContinueCommand && t.status === "running" && t.intents.some(inFlight)
                && !(staleRunning && t.revision === continued.revision)) {
              idempotentSkippedInLock = true;
              return undefined;
            }
            if (!canContinue(t)) return undefined;
            if (extend) {
              if ((t.pauseExtensionCount ?? 0) >= BOTGROUP_MAX_PAUSE_EXTENSIONS) throw extensionLimit();
              t.pauseExtensionCount = (t.pauseExtensionCount ?? 0) + 1;
            } else if (!isPureContinueCommand) {
              delete t.pauseExtensionCount;
            }
            if (canResumeLedgerTask(t) || staleRunning) beginResumeEpoch(t);
            t.status = "running";
            return deliveryScope(t, addWave(t, queueTargetBotIds, userMessage.id, "queue", 1, lead, userMessage.seq));
          }, true);
          if (!scope && !idempotentSkippedInLock) {
            // 原波次已终态失效，安全开新任务波次接续
            const src = input.sourceMeta;
            const task = await ledger.createTask({
              groupId: group.id,
              rootSeq: userMessage.seq,
              taskId: `${group.id}:${userMessage.seq}`,
              origin: src ? "dispatch" : "human",
              dispatchId: src?.dispatchId,
            }, queueTargetBotIds, userMessage.id, lead, src && {
              dispatchId: src.dispatchId,
              sourceBotId: src.sourceBotId,
              sourceThreadId: src.sourceThreadId,
              sourceMessageId: src.sourceMessageId,
              autoCallback: src.autoCallback === true,
              wakeSourceBot: src.wakeSourceBot !== false,
              status: "tracking",
              attempts: 0,
            });
            scope = deliveryScope(task);
          }
        } else {
          const src=input.sourceMeta;
          const task=await ledger.createTask({groupId:group.id,rootSeq:userMessage.seq,taskId:`${group.id}:${userMessage.seq}`,
            origin:src?"dispatch":"human",dispatchId:src?.dispatchId},queueTargetBotIds,userMessage.id,lead,src && {
              dispatchId:src.dispatchId,sourceBotId:src.sourceBotId,sourceThreadId:src.sourceThreadId,sourceMessageId:src.sourceMessageId,
              autoCallback:src.autoCallback===true,wakeSourceBot:src.wakeSourceBot!==false,status:"tracking",attempts:0});
          scope=deliveryScope(task);
        }
        } catch(error) {
          // 若主事务（含 addWave）失败，尽力同步清理原任务中已核销的悬空 pendingAskSeqs，不掩盖原始异常。
          if (parent && resolvedTargetSeq !== undefined) {
            await ledger.write((f) => {
              const t = f.tasks[parent.identity.taskId];
              if (!t || !t.pendingAskSeqs.includes(resolvedTargetSeq!)) return;
              t.pendingAskSeqs = t.pendingAskSeqs.filter((seq) => seq !== resolvedTargetSeq);
              if (t.status === "waiting_user" && t.pendingAskSeqs.length === 0 && !t.intents.some(inFlight)) {
                t.status = "needs_attention";
                t.attentionReason = "拍板登记中断，未启动后续执行";
              }
              t.revision++;
              t.updatedAt = this.nowIso();
            }).catch(() => undefined);
          }
          await this.appendAndBroadcastMessage(group.id,{senderType:"system",senderName:"群聊调度",kind:"stage_event",
            content:"本次任务登记中断，未启动执行，请核对原消息。",meta:{sourceMessageSeqs:[userMessage.seq]}});
          if (boardResume && error instanceof BotGroupValidationError && error.code === "botgroup_busy") {
            const latest = await this.taskBoardStore.runtimeTask(group, boardResume.task.id);
            if (latest?.task.resumeBlockReason === "already_running") throw this.taskAlreadyRunning(latest.task);
          }
          throw error;
        }
      }
      if (latestPendingAsks === undefined) {
        latestPendingAsks = (await this.store.getMessageIndex(group.id)).pendingAsks ?? [];
      }

      if (
        this.memoryBridge?.enqueueBatchTurn
        && (this.memoryBridge as { turnCaptureMode?: string }).turnCaptureMode === "batch_distill"
        && content.trim()
      ) {
        const projectInfo = group.workspacePath
          ? await resolveCanonicalProjectId(group.workspacePath).catch(() => undefined)
          : undefined;
        this.memoryBridge.enqueueBatchTurn({
          key: `group:${group.id}`,
          channel: "botgroup",
          ctx: {
            groupId: group.id,
            ...(projectInfo ? { projectId: projectInfo.projectId, canonicalRepoRoot: projectInfo.canonicalRepoRoot } : {}),
          },
          ...(isExplicitRuleCommandText(content) ? { flushImmediately: true } : {}),
          turn: {
            speakerType: "user",
            speakerName: senderName,
            content,
            sourceRef: `botgroup:${group.id}#${userMessage.seq}`,
            createdAt: userMessage.createdAt,
          },
        });
      }

      // 记录已被本轮实时引导消化的消息 seq，避免下轮续聊 delta 重复喂入同一条指令。
      if (steeredTargets.length > 0) {
        await this.recordSteeredSeq(group.id, steeredTargets, userMessage.seq);
        if (ledger) {
          for (const target of steeredTargets) {
            if (!target.taskScope) continue;
            // 原回合可能刚在消息落盘前完成结算；best-effort 回填锚点不阻断返回。
            await ledger
              .recordSteeredMessage(target.taskScope.taskId, target.taskScope.intentId, userMessage.seq)
              .catch((error) => {
                console.warn("[botgroup-steer] 写入账本热注入锚点失败:", error);
              });
          }
        }
      }

      const leadMember = availableMembers.find((m) => m.isLead) ?? availableMembers[0];
      this.interruptedChatGroups.delete(group.id);
      await this.clearGroupPauseState(group.id, boardResume?.task.rootSeq);
      if (extend && continued) {
        this.pauseExtensionCountByGroup.set(group.id, (continued.pauseExtensionCount ?? 0) + 1);
      } else if (!input.isPauseExtension && !boardResume) {
        this.pauseExtensionCountByGroup.delete(group.id);
      }
      const matchedAskContext = targetAskItem
        ?? (resolvedTargetSeq !== undefined
          ? currentPendingAsks.find((item) => item.seq === resolvedTargetSeq)
          : undefined);
      const askContextPrefix = matchedAskContext
        ? `[针对待拍板问询 #${matchedAskContext.seq}「${matchedAskContext.question}」${
            matchedAskContext.options?.length ? `（选项：${matchedAskContext.options.join(" / ")}）` : ""
          }的管理员拍板]\n`
        : "";
      const deliveryContent = `${resumeMissing ? "请接续原任务中自己未完成的分支，完成后报告结果。\n" : ""}${askContextPrefix}${prependQuoteContextToPrompt(appendGroupAttachmentsToPrompt(content, attachments), resolvedQuote)}`;
      const splitTaskByBotId = decision.taskByBotId
        ? new Map<string, string>(
            Object.entries(decision.taskByBotId).map(([botId, subTask]) => [
              botId,
              `${askContextPrefix}${appendGroupAttachmentsToPrompt(subTask, attachments)}`,
            ]),
          )
        : undefined;

      if (forceInterrupt) {
        // 管理员显式要求强制打断：中止当前在途会话、清理续聊绑定以开启全新会话，再启动新一轮协作链。
        const interruptedBots = await this.abortActiveGroupSessionsWithBots(group.id, "forced_interrupt");
        const botsToReset = new Set<string>([...interruptedBots, ...decision.targetBotIds]);
        await Promise.all(
          [...botsToReset].map((botId) => this.store.clearMemberSessions(group.id, botId).catch(() => undefined)),
        );
        this.deliveryCoordinator.startFreshChain({
          groupId: group.id,
          scope, shadow:resolveTaskIsolationMode(group)==="shadow",
          senderName: userMessage.senderName,
          content: deliveryContent,
          targetBotIds: decision.targetBotIds,
          maxHops: group.orchestration.maxAutonomousHops ?? BOTGROUP_DEFAULT_AUTONOMOUS_HOPS,
          maxPingPongRounds: group.orchestration.maxPingPongRounds ?? BOTGROUP_DEFAULT_PINGPONG_LIMIT,
          fanInEnabled: group.orchestration.autonomousEnabled !== false,
          defaultSynthesizerBotId: leadMember?.botId,
          sourceMessageSeq: userMessage.seq,
          ...(splitTaskByBotId ? { taskByBotId: splitTaskByBotId } : {}),
          ...(decision.sequentialFollowUps?.length ? { sequentialFollowUps: decision.sequentialFollowUps } : {}),
        });
      } else if (queueTargetBotIds.length > 0 && !idempotentSkippedInLock) {
        // 仅对未走实时 steer 消化的目标启动/排队协作链（已实时 steer 或幂等去重的成员不重复派单）。
        const limits = extend ? this.pauseExtensionLimits(group) : input;
        const effectiveMaxHops = limits.overrideMaxHops
          ?? group.orchestration.maxAutonomousHops
          ?? BOTGROUP_DEFAULT_AUTONOMOUS_HOPS;
        const effectiveMaxPingPong = limits.overrideMaxPingPongRounds
          ?? group.orchestration.maxPingPongRounds
          ?? BOTGROUP_DEFAULT_PINGPONG_LIMIT;
        this.deliveryCoordinator.startChain({
          groupId: group.id, supplement: !!continued,
          scope, shadow:resolveTaskIsolationMode(group)==="shadow",
          senderName: userMessage.senderName,
          content: deliveryContent,
          targetBotIds: queueTargetBotIds,
          maxHops: effectiveMaxHops,
          maxPingPongRounds: effectiveMaxPingPong,
          fanInEnabled: group.orchestration.autonomousEnabled !== false,
          defaultSynthesizerBotId: leadMember?.botId,
          sourceMessageSeq: userMessage.seq,
          ...(splitTaskByBotId ? { taskByBotId: splitTaskByBotId } : {}),
          ...(decision.sequentialFollowUps?.length ? { sequentialFollowUps: decision.sequentialFollowUps } : {}),
        });
      }

      const lastPendingQuestion = latestPendingAsks.at(-1)?.question;
      return {
        userMessage,
        routedBotIds: decision.targetBotIds,
        routeReason: decision.reason, targetSource: decision.targetSource, routingTrace: decision.routingTrace,
        steeredBotIds,
        pendingAsk: latestPendingAsks.length > 0,
        pendingAskCount: latestPendingAsks.length,
        ...(lastPendingQuestion ? { pendingAskQuestion: lastPendingQuestion } : {}),
        pendingAsks: latestPendingAsks,
      };
    });
      });
    const barrier=route.then(()=>undefined,()=>undefined);
    this.humanRoutes.set(groupId,barrier);
    try { return await route; }
    finally { if (this.humanRoutes.get(groupId)===barrier) this.humanRoutes.delete(groupId); }
  }

  /**
   * PATROL-41「一键继续推进」薄壳接口：
   * - 100% 委托 sendGroupMessage 复用 PATROL-68 续跑主链，严禁另起第二套状态机；
   * - 运行中返回 409 botgroup_already_running，已核销 pauseId 幂等返回 200 alreadyResumed；
   * - hop_limit / pingpong_limit 单次受控顺延（maxHops<=20, pingPong<=5），累计硬限 3 次防真死循环。
   */
  async resumePausedGroup(
    groupId: string,
    input: { pauseId?: string; taskRootSeq?: number } = {},
  ): Promise<{
    resumed?: boolean;
    alreadyResumed?: boolean;
    routeReason?: string;
    userMessage?: BotGroupMessage;
    pauseState: BotGroupPauseState | null;
  }> {
    const id = assertValidGroupId(groupId);
    // 0. 按 groupId 同步互斥锁，彻底阻断双击/多端并发穿透
    if (this.resumingGroupIds.has(id)) {
      throw new BotGroupValidationError("协作已在推进中", "botgroup_already_running", 409);
    }
    this.resumingGroupIds.add(id);
    try {
      const group = await this.store.getGroup(id);
      if (!group) {
        throw new BotGroupValidationError(`研发群 ${id} 不存在`, "botgroup_not_found", 404);
      }

      // 1. 运行态互斥校验
      if (this.deliveryCoordinator.isGroupBusy(id) || this.getEffectiveLiveActivities(id).length > 0) {
        throw new BotGroupValidationError("协作已在推进中", "botgroup_already_running", 409);
      }
      const ledger = resolveTaskIsolationMode(group) === "enforced" ? this.ledger(id) : undefined;
      if (ledger) {
        await this.initializeLedger(id);
        const tasks = Object.values((await ledger.read()).tasks);
        if (tasks.some((t) => t.status === "running" && t.intents.some(inFlight))) {
          throw new BotGroupValidationError("协作已在推进中", "botgroup_already_running", 409);
        }
      }

      // 2. 读取并校验 pauseState（存在待拍板卡则拒绝绕过三级互斥；pauseId 不匹配或已清空 -> 幂等返回 alreadyResumed）
      const index = await this.store.getMessageIndex(id);
      if ((index.pendingAsks?.length ?? 0) > 0) {
        throw new BotGroupValidationError(
          "当前存在待拍板问询，请先回复待拍板卡片",
          "botgroup_resume_not_allowed",
          400,
        );
      }
      const currentPause = index.pauseState ?? null;
      if (!currentPause) {
        return { alreadyResumed: true, pauseState: null };
      }
      if (input.pauseId && currentPause.id !== input.pauseId) {
        return { alreadyResumed: true, pauseState: currentPause };
      }

      // 3. 可继续校验（all_passed 或已达顺延上限返回 400）
      if (!currentPause.canContinue || currentPause.reason === "all_passed") {
        throw new BotGroupValidationError(
          "当前暂停需补充指令或 @指定成员 后继续",
          "botgroup_resume_not_allowed",
          400,
        );
      }

      const effectiveRootSeq = input.taskRootSeq ?? currentPause.taskRootSeq;
      const isLimitPause = currentPause.reason === "hop_limit" || currentPause.reason === "pingpong_limit";
      const prevExtCount = this.pauseExtensionCountByGroup.get(id);
      let nextExtCount: number | undefined;
      if (isLimitPause) {
        const used = currentPause.taskId && resolveTaskIsolationMode(group) === "enforced"
          ? currentPause.extensionCount ?? 0 : Math.max(prevExtCount ?? 0, currentPause.extensionCount ?? 0);
        if (used >= BOTGROUP_MAX_PAUSE_EXTENSIONS) {
          throw new BotGroupValidationError(
            "已达最大顺延次数，请补充具体指令或 @指定成员 后继续",
            "botgroup_resume_not_allowed",
            400,
          );
        }
        nextExtCount = used + 1;
      }

      // 4. 委托 sendGroupMessage 复用 PATROL-68 续跑主链；仅成功后才提交顺延计数，失败时回滚原 pauseState 保证可重试
      const resumeContent = currentPause.reason === "awaiting_confirmation"
        ? "确认方案，请继续推进"
        : effectiveRootSeq
          ? `继续推进 #${effectiveRootSeq}`
          : "继续推进";

      let sent: Awaited<ReturnType<BotGroupService["sendGroupMessage"]>>;
      try {
        sent = await this.sendGroupMessage(id, {
          content: resumeContent,
          ...(isLimitPause ? this.pauseExtensionLimits(group) : {}),
        });
      } catch (err) {
        if (prevExtCount === undefined) this.pauseExtensionCountByGroup.delete(id);
        else this.pauseExtensionCountByGroup.set(id, prevExtCount);
        const latestIndex = await this.store.getMessageIndex(id).catch(() => undefined);
        if (!latestIndex?.pauseState) {
          const restored = await this.store.setPauseState(id, currentPause, this.nowIso()).catch(() => null);
          if (restored) {
            this.broadcast(id, {
              type: "pause_updated",
              groupId: id,
              payload: { pauseState: restored },
              at: this.nowIso(),
            });
          }
        }
        throw err;
      }

      if (nextExtCount !== undefined) {
        this.pauseExtensionCountByGroup.set(id, nextExtCount);
      }
      await this.clearGroupPauseState(id);

      if ("userMessage" in sent) {
        return {
          resumed: true,
          routeReason: sent.routeReason,
          userMessage: sent.userMessage,
          pauseState: null,
        };
      }
      return { resumed: true, pauseState: null };
    } finally {
      this.resumingGroupIds.delete(id);
    }
  }

  /** 单卡忽略接口：仅变更单张 ask_user 卡片状态为 dismissed 并广播 ask_updated，不写入聊天消息、不唤醒 bot。 */
  async dismissAskUser(
    groupId: string,
    askRef: string | number,
    reason?: string,
  ): Promise<{
    alreadySettled: boolean;
    ask: {
      messageId: string;
      seq: number;
      askUserStatus: BotGroupAskUserStatus;
      askResolvedBySeq?: number;
      askResolvedAt?: string;
    };
    pendingAsk: boolean;
    pendingAskCount: number;
    pendingAskQuestion?: string;
    pendingAsks: BotGroupPendingAskItem[];
  }> {
    const id = assertValidGroupId(groupId);
    const group = await this.store.getGroup(id);
    if (!group) {
      throw new BotGroupValidationError(`研发群 ${id} 不存在`, "botgroup_not_found", 404);
    }

    let target: { seq?: number; messageId?: string };
    if (typeof askRef === "number") {
      if (!Number.isInteger(askRef) || askRef <= 0) {
        throw new BotGroupValidationError("askRef 必须为正整数 seq 或消息 ID", "botgroup_invalid_ask_ref", 400);
      }
      target = { seq: askRef };
    } else {
      const trimmed = String(askRef ?? "").trim();
      if (!trimmed) {
        throw new BotGroupValidationError("askRef 不能为空", "botgroup_invalid_ask_ref", 400);
      }
      if (/^\d+$/.test(trimmed)) {
        const parsedSeq = Number(trimmed);
        if (!Number.isSafeInteger(parsedSeq) || parsedSeq <= 0) {
          throw new BotGroupValidationError("askRef seq 无效", "botgroup_invalid_ask_ref", 400);
        }
        target = { seq: parsedSeq };
      } else {
        target = { messageId: trimmed };
      }
    }

    const normalizedReason = typeof reason === "string" && reason.trim()
      ? reason.trim().slice(0, 64)
      : "user_dismissed";
    const settled = await this.store.settlePendingAsk(id, target, {
      status: "dismissed",
      reason: normalizedReason,
      resolvedAt: this.nowIso(),
    });
    if (!settled.found || !settled.ask || !settled.currentStatus) {
      throw new BotGroupValidationError("找不到指定的待拍板卡片", "botgroup_ask_not_found", 404);
    }

    if (settled.settled) {
      if (settled.ask.meta?.taskId) await this.ledger(id).update(settled.ask.meta.taskId,undefined,t=>{
        t.pendingAskSeqs=t.pendingAskSeqs.filter(seq=>seq!==settled.ask!.seq);
        settle(t);
      });
      if (settled.ask.meta?.taskId) void this.taskCallbacks.notifyTask(id,settled.ask.meta.taskId)
        .catch(()=>console.warn("[群回传] 卡片处理后待核对",id));
      this.taskBoardStore.scheduleGroupSync(id);
      this.broadcastAskUpdated(
        id,
        [
          {
            messageId: settled.ask.id,
            seq: settled.ask.seq,
            askUserStatus: "dismissed",
            ...(typeof settled.ask.meta?.askResolvedAt === "string"
              ? { askResolvedAt: settled.ask.meta.askResolvedAt }
              : {}),
          },
        ],
        settled.pendingAsks,
        settled.ask.seq,
      );
    }

    const lastPendingQuestion = settled.pendingAsks.at(-1)?.question;
    return {
      alreadySettled: settled.alreadySettled,
      ask: {
        messageId: settled.ask.id,
        seq: settled.ask.seq,
        askUserStatus: settled.currentStatus,
        ...(settled.resolvedBySeq !== undefined ? { askResolvedBySeq: settled.resolvedBySeq } : {}),
        ...(typeof settled.ask.meta?.askResolvedAt === "string"
          ? { askResolvedAt: settled.ask.meta.askResolvedAt }
          : {}),
      },
      pendingAsk: settled.pendingAsks.length > 0,
      pendingAskCount: settled.pendingAsks.length,
      ...(lastPendingQuestion ? { pendingAskQuestion: lastPendingQuestion } : {}),
      pendingAsks: settled.pendingAsks,
    };
  }

  private computeBootstrapHash(input: {
    provider: string;
    providerConfigId?: string;
    model?: string;
    workspacePath?: string;
    permissionMode: string;
    memberIsLead: boolean;
    capabilitiesSignature?: string;
    identity: string;
    soul: string;
    skillsSignature: string;
    worktreeWorkspacePath?: string;
    deliverablesDir?: string;
    botGroupActionToolsEnabled: boolean;
  }): string {
    return createHash("sha256")
      .update(
        JSON.stringify([
          input.provider,
          input.providerConfigId ?? "",
          input.model ?? "",
          input.workspacePath ?? "",
          input.permissionMode,
          input.memberIsLead,
          ...(input.capabilitiesSignature ? [input.capabilitiesSignature] : []),
          input.identity,
          input.soul,
          input.skillsSignature,
          input.worktreeWorkspacePath ?? "",
          input.deliverablesDir ?? "",
          input.botGroupActionToolsEnabled,
        ]),
      )
      .digest("hex")
      .slice(0, 16);
  }

  private async executeDeliveryBatch(ctx: {
    groupId: string;
    targetBotId: string;
    generation: number;
    batch: BotGroupDeliveryItem[];
    getActiveGenerations: () => number[];
    isCancelled: (expectedGeneration?: number) => boolean;
  }): Promise<void> {
    if (ctx.isCancelled() || this.interruptedChatGroups.has(ctx.groupId)) return;

    const group = await this.store.getGroup(ctx.groupId);
    if (!group || !group.enabled) return;

    const resolved = await this.resolveMemberBot(group, ctx.targetBotId);
    if (!resolved) {
      const seenTasks = new Set<BotGroupTaskId>();
      for (const batchItem of ctx.batch) {
        const s = batchItem.scope;
        if (!s || seenTasks.has(s.taskId)) continue;
        seenTasks.add(s.taskId);
        await this.ledger(ctx.groupId).update(s.taskId, undefined, (t) => {
          if (t.status === "running") {
            t.status = "needs_attention";
            t.attentionReason = "member_unavailable";
          }
        });
      }
      return;
    }
    const botsById = new Map<string, TaskBotConfig>();
    const nameByBotId = new Map<string, string>();
    const memberFocusByBotId = new Map<string, string>();
    const memberDescriptionsByBotId = new Map<string, string>();
    const availableMembers: BotGroupMemberBinding[] = [];
    const availableMemberIds = new Set<string>();
    for (const m of group.members) {
      if (m.focus) memberFocusByBotId.set(m.botId, m.focus);
      const bot = await this.taskBotStore.getBot(m.botId);
      if (bot) {
        botsById.set(m.botId, bot);
        nameByBotId.set(m.botId, bot.name);
        if (bot.description) memberDescriptionsByBotId.set(m.botId, bot.description);
        if (bot.enabled) {
          availableMembers.push(m);
          availableMemberIds.add(m.botId);
        }
      }
    }

    const primaryGeneration = ctx.getActiveGenerations().find((g) => !ctx.isCancelled(g)) ?? ctx.generation;
    const primaryBatchItems = ctx.batch.filter((item) => item.generation === primaryGeneration);
    const primarySourceItems = (primaryBatchItems.length > 0 ? primaryBatchItems : ctx.batch).map((item) => ({
      hop: item.hop,
      // 显式汇总轮开启的是新波次，不携带旧波次 parallelWaveId 参与同波防重。
      ...(item.isSynthesis ? { isSynthesis: true } : { parallelWaveId: item.parallelWaveId }),
      ...(item.scope?.waveKey ? { waveKey: item.scope.waveKey } : {}),
    }));
    const sourceMessageSeqs = [
      ...new Set(
        ctx.batch
          .map((item) => item.sourceMessageSeq)
          .filter((seq): seq is number => typeof seq === "number" && Number.isFinite(seq)),
      ),
    ];
    const parallelWaveIds = [
      ...new Set(
        ctx.batch
          .map((item) => item.parallelWaveId)
          .filter((waveId): waveId is string => Boolean(waveId)),
      ),
    ];
    const isAutonomousBatch = ctx.batch.some((item) => item.fromType === "bot");
    const effectiveHop = Math.max(...ctx.batch.map((item) => item.hop));
    const primaryEffectiveHop = primaryBatchItems.length > 0
      ? Math.max(...primaryBatchItems.map((item) => item.hop))
      : effectiveHop;
    const abortSignal = this.resetMemberAbortSignal(group.id, resolved.bot.id);
    const item = ctx.batch[0]!;
    const scope = item.scope;
    const ledger = scope && this.ledger(group.id);
    if (scope && resolveTaskIsolationMode(group)!=="enforced") return;
    const ownerKey = this.memberAbortKey(group.id,resolved.bot.id);
    // WP1 合并批全量 intent 结案：逐条按 waveKey+intentId 去重占位，确保所有被合并的 intent 在正常/失败/越权/取消路径均 0 泄漏。
    const activeDeliveries: Array<{
      item: BotGroupDeliveryItem;
      scope: DeliveryScope;
      delivery: Awaited<ReturnType<typeof beginDelivery>>;
    }> = [];
    if (ledger && scope) {
      const seenIntentKeys = new Set<string>();
      for (const batchItem of ctx.batch) {
        const bScope = batchItem.scope;
        if (!bScope) continue;
        const intentId = bScope.intents[ctx.targetBotId];
        const dedupeKey = `${bScope.waveKey}:${intentId ?? (batchItem.isSynthesis ? "syn" : batchItem.id)}`;
        if (seenIntentKeys.has(dedupeKey)) continue;
        seenIntentKeys.add(dedupeKey);
        if(bScope.approvalId && !await canStartApprovedWork(ledger,group,bScope,ctx.targetBotId,
          async id=>!!(await this.taskBotStore.getBot(id))?.enabled)) return;
        const started = await beginDelivery(
          ledger,
          bScope.taskId,
          bScope.waveKey,
          ctx.targetBotId,
          intentId,
          !!batchItem.isSynthesis,
          batchItem.hop,
        );
        activeDeliveries.push({ item: batchItem, scope: bScope, delivery: started });
      }
    }
    const delivery = activeDeliveries[0]?.delivery;
    if (scope) this.owners.set(ownerKey,{scope,signal:abortSignal});
    const outcome = async (status:"failed"|"completed"|"passed",resultSeq?:number,ask=false)=>{
      if (!ledger || activeDeliveries.length === 0) return;
      for (const entry of activeDeliveries) {
        await ledger.recordOutcome(
          entry.scope.taskId,
          undefined,
          { botId: ctx.targetBotId, intentId: entry.delivery.intentId, status, resultSeq },
          ask,
          entry.item.waitForLeadOnPass,
        );
      }
    };
    const isTurnCancelled = () => abortSignal.aborted || ctx.isCancelled() || this.interruptedChatGroups.has(group.id);
    const shouldEmitInterruptedTerminal = (): boolean => {
      if (!isAutonomousBatch) return false;
      const reason = abortSignal.aborted ? abortSignal.reason : undefined;
      return (
        reason !== "reset_context"
        && reason !== "delete_group"
        && reason !== "forced_interrupt"
        && reason !== "service_destroy"
      );
    };

    let currentTurnId: string | undefined;
    let activeLiveTurnId: string | undefined;
    let liveTurnSettled = false;
    const turnStartedAtMs = this.now().getTime();
    const recentWorkRunId = `${resolved.bot.id}:${turnStartedAtMs}:${item.id}`;
    const recentWorkTaskSummary = ctx.batch.map((b) => b.task).join(" / ");
    this.recentWorkMemory.beginRun({
      runId: recentWorkRunId,
      groupId: group.id,
      botId: resolved.bot.id,
      botName: resolved.bot.name,
      taskSummary: recentWorkTaskSummary,
      ...(sourceMessageSeqs[0] !== undefined ? { sourceSeq: sourceMessageSeqs[0] } : {}),
      startedAtMs: turnStartedAtMs,
    });
    try {
      const isOfficeDocOnly = group.workspaceMode === "office_doc_only";
      const boundWorkspace = isOfficeDocOnly ? undefined : (group.workspacePath?.trim() || undefined);
      const worktreeMode = group.worktreeMode ?? "isolated";
      const deliverablesDir = await this.store.ensureGroupWorkspace(group.id);
      let effectiveWorkspace: string;
      let worktreeInfo: { workspacePath: string; branch?: string; sourceRepoPath: string } | undefined;

      if (boundWorkspace) {
        if (worktreeMode === "isolated") {
          // 绑定代码仓的群默认按群共享 1 个隔离 Git worktree，同群成员互通改动且零污染主仓库工作区。
          const prepared = await this.ensureWorktreeImpl({
            groupId: group.id,
            repoWorkspacePath: boundWorkspace,
            worktreesRoot: this.store.worktreesDirForGroup(group.id),
          });
          effectiveWorkspace = prepared.workspacePath;
          if (prepared.usedWorktree) {
            worktreeInfo = {
              workspacePath: prepared.workspacePath,
              branch: prepared.gitBranch,
              sourceRepoPath: boundWorkspace,
            };
          }
        } else {
          effectiveWorkspace = boundWorkspace;
        }
      } else {
        // 未绑定代码仓库的咨询/分析型群自动使用该群独立交付目录，避免底层 Provider 因空目录报错或误绑代码仓。
        effectiveWorkspace = deliverablesDir;
      }

      if (resolved.bot.provider === "antigravity") ensureImageWorkspaceIgnore(effectiveWorkspace);
      const projectInfo = boundWorkspace && this.memoryBridge
        ? await resolveCanonicalProjectId(effectiveWorkspace).catch(() => undefined)
        : undefined;
      if (projectInfo && this.memoryBridge) {
        this.memoryBridge.syncRepoMapAsync(projectInfo.canonicalRepoRoot, "startup");
      }
      const memoryScopeCtx: MemoryScopeContext = {
        botId: resolved.bot.id,
        groupId: group.id,
        botHomeDir: resolved.botHomeDir,
        ...(projectInfo
          ? { projectId: projectInfo.projectId, canonicalRepoRoot: projectInfo.canonicalRepoRoot }
          : {}),
      };
      const supportsMemoryMcp = supportsMemoryMcpForProvider(resolved.bot.provider);
      const autonomousEnabled = group.orchestration.autonomousEnabled !== false;
      const isSynthesisTurn = ctx.batch.some((item) => item.isSynthesis);
      const recentWorkParallelPeerIds = new Set<string>();
      for (const batchItem of ctx.batch) {
        if (batchItem.peerBotIds) {
          for (const peerId of batchItem.peerBotIds) {
            if (peerId && peerId !== resolved.bot.id) recentWorkParallelPeerIds.add(peerId);
          }
        }
      }
      const recentWorkHintBlock = this.recentWorkMemory.formatHintBlock({
        groupId: group.id,
        currentBotId: resolved.bot.id,
        currentRunId: recentWorkRunId,
        parallelPeerIds: recentWorkParallelPeerIds,
        isSynthesisTurn,
      });
      const maxAutonomousHops = this.deliveryCoordinator.getChainMaxHops(group.id, primaryGeneration) ?? 0;

      const isScheduledGeneration = scope ? scope.origin === "schedule" : this.scheduledGenerationsByGroup.get(group.id) === primaryGeneration;
      const collaborationEnabled = !!item.todo?.planOnly || (autonomousEnabled && !isScheduledGeneration && availableMembers.length > 1);
      const toolsEnabled = collaborationEnabled && supportsMemoryMcp && this.botGroupActionToolsEnabled && !!this.botGroupActionToolPolicy;
      const parallel = (!!delivery && !isSynthesisTurn && delivery.w.participantBotIds.length>1) || this.deliveryCoordinator.hasOtherActiveBranches(group.id, primaryGeneration, resolved.bot.id);
      const remainingHopsAtStart = this.deliveryCoordinator.getRemainingHops(group.id, primaryGeneration)
        ?? Math.max(0, maxAutonomousHops - primaryEffectiveHop);
      const allowedVerifyTargets = new Set(
        availableMembers
          .filter((m) => canMemberVerifyDeploy(m, group.capabilityPolicyMode))
          .map((m) => m.botId),
      );
      const waveEligibility = delivery && scope ? {
        participantBotIds: delivery.w.participantBotIds,
        isExplicitSynthesisTurn: isSynthesisTurn,
        alreadyDispatchedTargets: new Set(delivery.w.dispatchedTargets),
      } : undefined;
      const allowedTargetBotIds = computeAllowedDelegateTargetBotIds({
        senderBotId: resolved.bot.id,
        availableMemberIds,
        origin: scope?.origin ?? (isScheduledGeneration ? "schedule" : "human"),
        allowedVerifyTargets,
        wave: waveEligibility,
      });
      const delegateCapGate = evaluateMemberCapabilityGate(
        resolved.member,
        "orchestrate.delegate",
        group.capabilityPolicyMode,
      );
      const askUserCapGate = evaluateMemberCapabilityGate(
        resolved.member,
        "approval.request",
        group.capabilityPolicyMode,
      );
      const controlled = ledger && scope && delivery && group.enabled;
      const taskForContext = controlled ? await ledger.getTask(scope.taskId) : undefined;
      const activeIntentIds = activeDeliveries.map(e=>e.delivery.intentId);
      const review = taskForContext ? reviewContext(taskForContext, activeIntentIds, resolved.bot.id) : undefined;
      const qcReminder = taskForContext ? qualityCheckContext(taskForContext, activeIntentIds, availableMembers) : "";
      const actionContext: BotGroupActionContext = {
        allowDirect: !!controlled && delegateCapGate.allowed && !item.recoveryOnly &&
          !item.todo?.planOnly && !parallel && remainingHopsAtStart>0 && group.orchestration.autonomousEnabled!==false,
        reviewReminder: (review?.reminder ?? "") + qcReminder,
        reviewInput: review?.work && {
          workId: review.work.workId,
          revision: review.work.revision,
          author: review.work.author,
          owner: review.work.owner,
        },
        capabilityPolicyMode: group.capabilityPolicyMode,
        reserve: controlled ? (turnId,targets,args) => ledger.update(scope.taskId,undefined,
          t=>{
            // 先校验结构化质检互斥与授权，严禁在冲突场景提前创建 workId。
            const qcChange=stageQualityCheck(t,delivery.intentId,resolved.bot.id,targets,availableMembers,args);
            const workChange=stageWork(t,resolved.bot.id,targets,args);
            return reserveReceipt(t,delivery.intentId,turnId,targets,workChange,qcChange);
          },true) : undefined,
        groupId: group.id,
        botId: resolved.bot.id,
        members: availableMembers,
        nameByBotId,
        allowDelegate: !review?.latest && delegateCapGate.allowed && !item.recoveryOnly && !item.todo?.planOnly && !parallel && remainingHopsAtStart > 0 && allowedTargetBotIds.size > 0,
        allowAskUser: askUserCapGate.allowed && !parallel && !this.deliveryCoordinator.shouldDeferAskUserToFanIn(
          group.id, primaryGeneration, resolved.bot.id, primaryEffectiveHop, primarySourceItems,
        ),
        ...(!delegateCapGate.allowed ? { delegateCapabilityDenied: true } : {}),
        ...(!askUserCapGate.allowed ? { askUserCapabilityDenied: true } : {}),
        allowedTargetBotIds,
        maxDelegateCount: Math.min(BOTGROUP_MAX_DELEGATES_PER_TURN, Math.max(0, remainingHopsAtStart)),
        origin: scope?.origin ?? (isScheduledGeneration ? "schedule" : "human"),
        allowedVerifyTargets,
        ...(waveEligibility ? { wave: waveEligibility } : {}),
      };
      const resolvedMemberCapsForBootstrap = resolveMemberCapabilities(
        resolved.member,
        group.capabilityPolicyMode,
      );
      const capabilitiesSignature = JSON.stringify({
        caps: Array.from(resolvedMemberCapsForBootstrap.effectiveCapabilities).sort(),
        scopes: resolved.member.resourceScopes ?? null,
      });
      const staticInstructions = (item.todo?.planOnly ? "[TODO_AUTO_PLAN_ONLY] 只读分析并提请拍板，禁止写入、派发、推送或重启。\n" : "") + buildGroupChatStaticInstructions({
        group,
        member: resolved.member,
        bot: resolved.bot,
        botHomeDir: resolved.botHomeDir,
        coreFiles: resolved.coreFiles,
        knowledgeFiles: resolved.knowledgeFiles,
        nameByBotId,
        deliverablesDir,
        ...(worktreeInfo ? { worktreeInfo } : {}),
        ...(this.memoryBridge ? { compactMemory: true, supportsMemoryTools: supportsMemoryMcp } : {}),
        botGroupActionToolsEnabled: toolsEnabled,
      });
      const bootstrapHash = this.computeBootstrapHash({
        provider: resolved.bot.provider,
        providerConfigId: resolved.bot.providerConfigId,
        model: resolved.bot.model,
        workspacePath: effectiveWorkspace,
        permissionMode: item.todo?.planOnly ? "ask" : resolved.bot.permissionMode,
        memberIsLead: resolved.member.isLead,
        capabilitiesSignature,
        identity: resolved.coreFiles.identity.trim(),
        soul: resolved.coreFiles.soul.trim(),
        skillsSignature: formatBotGroupSkillsSignature(resolved.bot.skills),
        worktreeWorkspacePath: worktreeInfo?.workspacePath,
        deliverablesDir,
        botGroupActionToolsEnabled: toolsEnabled,
      });
      const softConfigSnapshot = buildBotGroupSoftConfigSnapshot({
        group,
        member: resolved.member,
        bot: resolved.bot,
        botHomeDir: resolved.botHomeDir,
        coreFiles: resolved.coreFiles,
        knowledgeFiles: resolved.knowledgeFiles,
        nameByBotId,
      });
      const softConfigHash = computeBotGroupSoftConfigHash(softConfigSnapshot);
      // 定时触发轮与 planOnly 只读规划轮作为临时隔离轮次运行，不复用也不覆盖主会话绑定以保护长缓存。
      const ephemeralTurn = Boolean(isScheduledGeneration || item.todo?.planOnly);

      const memberSessions = ephemeralTurn ? {} : await this.store.getMemberSessions(group.id);
      const prevBinding = ephemeralTurn ? undefined : memberSessions[resolved.bot.id];
      let expectedSession = prevBinding?.sessionId;
      let expectedVersion = prevBinding?.updatedAt;
      const existingNative = prevBinding?.sessionId
        ? this.sessions.getSessionById(prevBinding.sessionId)
        : undefined;
      const isNativeResumable = Boolean(
        existingNative
        && (
          existingNative.status === "completed"
          || (
            (existingNative.status === "failed" || existingNative.status === "cancelled")
            && existingNative.canResume !== false
            && Boolean(existingNative.providerSessionId?.trim())
          )
        ),
      );
      const resolvedModelTrimmed = resolved.bot.model?.trim() || "";
      const nativeModelTrimmed = existingNative?.modelOverride?.trim() || existingNative?.modelLabel?.trim() || "";
      const nativeModelCompatible = !resolvedModelTrimmed || !nativeModelTrimmed || nativeModelTrimmed === resolvedModelTrimmed;
      // 重启/断连后恢复续跑时，若底层原生会话不是干净 completed 状态（如断连失败/僵尸 running），强制走 startSession 重建句柄
      const existingNativeCleanForResume = !(item.supplement && existingNative && existingNative.status !== "completed");
      const memberProviderType = resolved.bot.providerConfigId
        ? this.providers?.get?.(resolved.bot.providerConfigId)?.type
        : undefined;
      const taskScope = scope && delivery ? {
        taskId: scope.taskId,
        rootSeq: taskForContext?.identity.rootSeq ?? Number(scope.taskId.slice(scope.taskId.lastIndexOf(":") + 1)),
        waveKey: delivery.w.waveKey,
        intentId: delivery.intentId,
      } : undefined;
      const memberSessionMaxTurns = resolveMemberSessionMaxTurns({
        provider: resolved.bot.provider,
        providerType: memberProviderType,
        model: resolved.bot.model,
      });
      const rotationDetail = !prevBinding ? undefined
        : resolved.bot.provider === "antigravity"
          ? agyRotationDetail(prevBinding, taskScope?.rootSeq, memberSessionMaxTurns)
          : prevBinding.turnCount >= memberSessionMaxTurns
            ? `已达连续 ${memberSessionMaxTurns} 轮上限，开启轻量新会话`
            : undefined;
      const canContinue = Boolean(
        !ephemeralTurn
        && prevBinding
        && this.sessions.continueSession
        && existingNativeCleanForResume
        && prevBinding.bootstrapHash === bootstrapHash
        && prevBinding.provider === resolved.bot.provider
        && (prevBinding.providerConfigId ?? undefined) === (resolved.bot.providerConfigId ?? undefined)
        && (prevBinding.workspacePath ?? undefined) === effectiveWorkspace
        && !rotationDetail
        && existingNative
        && existingNative.provider === resolved.bot.provider
        && (existingNative.providerConfigId ?? undefined) === (resolved.bot.providerConfigId ?? undefined)
        && nativeModelCompatible
        && isNativeResumable,
      );
      const softConfigUpdateNotice = canContinue && prevBinding
        ? buildBotGroupSoftConfigUpdateNotice(prevBinding.softConfigHash, softConfigHash, softConfigSnapshot)
        : "";

      let plannedRebuildReason: BotGroupSessionRebuildReason | undefined;
      let plannedRebuildDetail: string | undefined;
      if (!canContinue) {
        if (ephemeralTurn) {
          plannedRebuildReason = "initial";
          plannedRebuildDetail = item.todo?.planOnly
            ? "只读规划临时隔离会话"
            : "定时任务临时隔离会话";
        } else if (!prevBinding || !prevBinding.sessionId) {
          const wasManualReset = await this.store
            .consumeManualReset(group.id, resolved.bot.id)
            .catch(() => false);
          if (wasManualReset) {
            plannedRebuildReason = "manual_reset";
            plannedRebuildDetail = "管理员手动开启新话题重置上下文";
          } else if (prevBinding && !prevBinding.sessionId) {
            plannedRebuildReason = "session_missing";
            plannedRebuildDetail = "历史绑定会话 ID 缺失，已重建会话";
          } else {
            plannedRebuildReason = "initial";
            plannedRebuildDetail = "成员首次创建协作会话";
          }
        } else if (
          prevBinding.provider !== resolved.bot.provider
          || (prevBinding.providerConfigId ?? undefined) !== (resolved.bot.providerConfigId ?? undefined)
        ) {
          plannedRebuildReason = "provider_changed";
          plannedRebuildDetail = `模型源变更为 ${resolved.bot.provider}`;
        } else if ((prevBinding.workspacePath ?? undefined) !== effectiveWorkspace) {
          plannedRebuildReason = "workspace_changed";
          plannedRebuildDetail = "群工作区路径变更";
        } else if (prevBinding.bootstrapHash !== bootstrapHash) {
          plannedRebuildReason = "bootstrap_changed";
          plannedRebuildDetail = "人设、群配置或模型参数变更";
        } else if (rotationDetail) {
          plannedRebuildReason = "max_turns";
          plannedRebuildDetail = rotationDetail;
        } else if (!existingNative) {
          plannedRebuildReason = "session_missing";
          plannedRebuildDetail = "底层原生会话已不在运行或已清理";
        } else if (
          existingNative.provider !== resolved.bot.provider
          || (existingNative.providerConfigId ?? undefined) !== (resolved.bot.providerConfigId ?? undefined)
        ) {
          plannedRebuildReason = "provider_changed";
          plannedRebuildDetail = `底层会话模型源不一致（${existingNative.provider}）`;
        } else if (!this.sessions.continueSession) {
          plannedRebuildReason = "continue_failed";
          plannedRebuildDetail = "当前运行时不支持续聊，已新建会话";
        } else {
          plannedRebuildReason = "continue_failed";
          plannedRebuildDetail = `原底层会话状态为 ${existingNative.status}，无法续聊`;
        }
      }

      const fallbackHandoverCapsule = prevBinding?.handoverCapsule;
      const fallbackCapsuleChars = fallbackHandoverCapsule
        ? (formatHandoverCapsuleForPrompt(fallbackHandoverCapsule).length || undefined)
        : undefined;
      const plannedHandoverCapsule = !canContinue && plannedRebuildReason !== "manual_reset"
        ? prevBinding?.handoverCapsule
        : undefined;
      const plannedCapsuleChars = plannedHandoverCapsule
        ? (formatHandoverCapsuleForPrompt(plannedHandoverCapsule).length || undefined)
        : undefined;

      const baseMemoryQueryHint = buildMemoryQueryHint(ctx.batch);
      const decisionContextMessages = needsDecisionContextForMemoryQuery(baseMemoryQueryHint)
        ? (await this.store.queryMessages(group.id, { limit: 12 }).catch(() => undefined))?.messages
        : undefined;
      const hasActiveDecisionContext =
        Boolean(decisionContextMessages && decisionContextMessages.length > 0)
        || needsDecisionContextForMemoryQuery(baseMemoryQueryHint);
      const memoryQueryHint = decisionContextMessages
        ? buildMemoryQueryHint(ctx.batch, decisionContextMessages)
        : baseMemoryQueryHint;
      const assembleMemory = async (includeRepoMapForce?: boolean) => {
        if (!this.memoryBridge) return undefined;
        const isRebuildOrReset = includeRepoMapForce === true || !canContinue || !prevBinding?.sessionId;
        const compacted = canContinue && prevBinding?.agyContextCompacted === true;
        const assembleOpts: MemoryPromptAssembleOptions = {
          hardMaxChars: 4_800,
          includeRepoMap: true,
          ...(!isRebuildOrReset && !compacted && prevBinding?.lastInjectedRepoMapCommit
            ? { skipRepoMapIfCommit: prevBinding.lastInjectedRepoMapCommit }
            : {}),
          includeToolHint: supportsMemoryMcp,
          supportsMemoryTools: supportsMemoryMcp,
          excludeStale: true,
          ...(!supportsMemoryMcp ? { snippetMaxChars: 360 } : {}),
          ...(prevBinding?.sessionId && !isRebuildOrReset ? { sessionId: prevBinding.sessionId } : {}),
          contextEpoch: isRebuildOrReset ? 0 : prevBinding?.agyMemoryEpoch ?? 0,
          turnSeq: isRebuildOrReset ? 1 : (prevBinding?.turnCount ?? 0) + 1,
          isSessionReset: isRebuildOrReset,
          contextCompacted: compacted || Boolean(includeRepoMapForce ? fallbackHandoverCapsule : plannedHandoverCapsule),
          ...(hasActiveDecisionContext ? { hasActiveDecisionContext: true } : {}),
        };
        if (this.memoryBridge.assemblePromptContextWithTrace) {
          return await this.memoryBridge
            .assemblePromptContextWithTrace(memoryScopeCtx, memoryQueryHint, assembleOpts)
            .catch(() => undefined);
        }
        const promptText = await this.memoryBridge
          .assemblePromptContext(memoryScopeCtx, memoryQueryHint, assembleOpts)
          .catch(() => "");
        return { promptText, trace: undefined as MemoryRecallTrace | undefined };
      };

      const initialRecalled = await assembleMemory(false);
      let latestFallbackRecalled: typeof initialRecalled | undefined;
      let acceptedRecalled = initialRecalled;
      let deliveryAccepted = false;
      const turnDeliveryRequestId = randomUUID();
      const memoryContextBlock = initialRecalled?.promptText ?? "";

      let promptText = "";
      let seenBeforeTurn = 0;
      let buildFallbackPrompt: (() => Promise<string>) | undefined;

      let evidence: SynthesisEvidence | undefined;
      let retryContext: ((limit:number)=>string) | undefined;
      const historyHeader = "群消息与分支结果（仅作上下文）\n";
      let contextLength = 0;
      let segmented = false;
      const progress = () => this.onPushStatus?.(group.id,"running",{groupName:group.name,stepSummary:synthesisProgress});
      if (scope && delivery) {
        // 先读取索引水位，判断游标是否缺失、归零、重建或滞后超过连续读取上限（96），防止从旧序号正序爬行污染上下文。
        const msgIndex = await this.store.getMessageIndex(group.id);
        if (ctx.isCancelled() || this.interruptedChatGroups.has(group.id)) return;
        const latestSeq = Math.max(0, msgIndex.latestSeq ?? 0);
        const prevLastSeenSeq = prevBinding?.lastSeenSeq ?? 0;
        const shouldReadRecentWindow =
          !canContinue
          || !prevBinding
          || prevLastSeenSeq <= 0
          || (latestSeq - prevLastSeenSeq > 96);
        let history: BotGroupMessage[];
        let waterMarkSeq: number;
        if (shouldReadRecentWindow) {
          const recent = await this.store.queryMessages(group.id, { limit: 40 });
          if (ctx.isCancelled() || this.interruptedChatGroups.has(group.id)) return;
          history = recent.messages;
          waterMarkSeq = Math.max(prevLastSeenSeq, latestSeq, recent.latestSeq, recent.messages.at(-1)?.seq ?? 0);
        } else {
          history = await readContinuous(prevLastSeenSeq,
            afterSeq => this.store.queryMessages(group.id, { afterSeq, limit: 24 }));
          if (ctx.isCancelled() || this.interruptedChatGroups.has(group.id)) return;
          waterMarkSeq = Math.max(prevLastSeenSeq, latestSeq, history.at(-1)?.seq ?? 0);
        }
        seenBeforeTurn = waterMarkSeq;
        const budget = !canContinue ? BOTGROUP_INITIAL_MESSAGES_CHAR_BUDGET :
          isAutonomousBatch ? BOTGROUP_DELTA_HANDOFF_CHAR_BUDGET : BOTGROUP_DELTA_GENERAL_CHAR_BUDGET;
        let context = "";
        const w = delivery.w;
        if (isSynthesisTurn) {
          const prepared = await prepareSynthesis(scope.taskId, w, delivery.anchors, history,
            seqs => this.store.getMessagesBySeqs(group.id, seqs));
          const { included } = prepared;
          if (prepared.size > 8000) this.synthesisMetrics.synthesisExpandedCount++;
          if (prepared.size > 16000) { segmented = true; this.synthesisMetrics.synthesisSegmentedCount++; progress(); }
          context = prepared.render(16000);
          contextLength = context.length;
          retryContext = prepared.render;
          evidence = {
            taskId: scope.taskId, waveKey: w.waveKey, revision: w.revision, turnId: delivery.intentId,
            senderBotId: ctx.targetBotId, consumedThroughSeq: seenBeforeTurn, included,
            handledSuggestionIds: w.suggestions.map(s => s.id),
          };
        } else {
          // 倒序按字符预算保留最新消息，避免超预算时卡死在老消息上并确保游标推进至最新水位。
          const steeredSet = new Set(prevBinding?.steeredSeqs ?? []);
          if (!canContinue) {
            // 首轮背景过滤自身、steered、源用户原话、bot_progress 与 stage_event，
            // 并折叠超长 file:// 链接后按 4000 字梯度衰减填充（最近 4 条 ≤600 字头尾保留，更早 ≤150 字单行）。
            const filtered = history.filter((m) => {
              if (m.senderBotId === ctx.targetBotId || steeredSet.has(m.seq)) return false;
              if (m.senderType !== "bot" && sourceMessageSeqs.includes(m.seq)) return false;
              if (m.kind === "bot_progress" || m.kind === "stage_event") return false;
              return true;
            });
            const formatted = formatInitialGroupMessagesWithBudget(filtered, budget);
            context = formatted ? `${formatted}\n` : "";
          } else {
            const keptLines: string[] = [];
            let usedChars = 0;
            const maxLineChars = 320;
            const maxItems = budget === BOTGROUP_DELTA_HANDOFF_CHAR_BUDGET ? 3 : Number.POSITIVE_INFINITY;
            for (let i = history.length - 1; i >= 0; i -= 1) {
              const m = history[i]!;
              if (m.senderBotId === ctx.targetBotId || steeredSet.has(m.seq)) continue;
              if (m.senderType !== "bot" && sourceMessageSeqs.includes(m.seq)) continue;
              if (m.kind === "bot_progress" || m.kind === "stage_event") continue;
              if (keptLines.length >= maxItems) break;
              const line = "#" + m.seq + " " + m.senderName + " " + m.content.slice(0, maxLineChars) + "\n";
              if (usedChars + line.length > budget) {
                // 若单条最新消息超出预算且尚未保留任何消息，截断到预算内保留最新一条。
                if (keptLines.length === 0 && budget > 0) {
                  keptLines.push(budget > 1 ? line.slice(0, budget - 1) + "\n" : line.slice(0, budget));
                }
                break;
              }
              keptLines.push(line);
              usedChars += line.length;
            }
            keptLines.reverse();
            context = keptLines.join("");
          }
        }
        if (evidence) evidence.consumedThroughSeq = seenBeforeTurn;
        // 历史证据置于任务之前，重建时同步带回现场摘要，避免任务正文被上下文淹没。
        const build = (mode: "initial" | "delta") => (context ? historyHeader + context + "\n" : "")
          + buildGroupChatTurnPrompt({
            mode,
            currentBotId: resolved.bot.id,
            deliveries: ctx.batch,
            messages: [],
            nameByBotId,
            memberFocusByBotId,
            memoryContextBlock,
            handoverCapsule: mode === "initial" ? (canContinue ? fallbackHandoverCapsule : plannedHandoverCapsule) : undefined,
            ...(recentWorkHintBlock ? { recentWorkHintBlock } : {}),
          });
        promptText = build(canContinue ? "delta" : "initial");
        buildFallbackPrompt = async () => {
          // 续聊失败重建新会话时恢复 L0 Repo Map 注入，并拉取最新 40 条消息组装完整 initial 上下文。
          let draftRecalled = latestFallbackRecalled ?? initialRecalled;
          if (this.memoryBridge && draftRecalled?.trace && !draftRecalled.trace.repoMapIncluded) {
            const restored = await assembleMemory(true);
            if (restored) draftRecalled = restored;
          }
          latestFallbackRecalled = draftRecalled;
          const fallbackMemoryBlock = draftRecalled?.promptText ?? "";
          const [index, recent] = await Promise.all([
            this.store.getMessageIndex(group.id),
            this.store.queryMessages(group.id, { limit: 40 }),
          ]);
          seenBeforeTurn = Math.max(seenBeforeTurn, index.latestSeq ?? 0, recent.latestSeq, recent.messages.at(-1)?.seq ?? 0);
          if (evidence) evidence.consumedThroughSeq = seenBeforeTurn;
          const basePrompt = buildGroupChatTurnPrompt({
            mode: "initial",
            currentBotId: resolved.bot.id,
            deliveries: ctx.batch,
            messages: recent.messages,
            rollingSummary: index.rollingSummary,
            nameByBotId,
            memberFocusByBotId,
            ...(fallbackMemoryBlock ? { memoryContextBlock: fallbackMemoryBlock } : {}),
            ...(fallbackHandoverCapsule ? { handoverCapsule: fallbackHandoverCapsule } : {}),
            ...(recentWorkHintBlock ? { recentWorkHintBlock } : {}),
          });
          return isSynthesisTurn && context ? `${historyHeader}${context}\n${basePrompt}` : basePrompt;
        };
      } else if (canContinue && prevBinding) {
        const delta = await this.store.queryMessages(group.id, {
          afterSeq: prevBinding.lastSeenSeq,
          limit: 24,
        });
        if (ctx.isCancelled() || this.interruptedChatGroups.has(group.id)) return;
        seenBeforeTurn = Math.max(
          prevBinding.lastSeenSeq,
          delta.latestSeq,
          delta.messages.at(-1)?.seq ?? 0,
        );
        if (item.shadow && seenBeforeTurn > (delta.messages.at(-1)?.seq ?? prevBinding.lastSeenSeq)) this.shadowMetrics.cursorDifferences++;
        const steeredSet = new Set(prevBinding.steeredSeqs ?? []);
        const deltaMessages = steeredSet.size > 0
          ? delta.messages.filter((m) => !steeredSet.has(m.seq))
          : delta.messages;
        promptText = buildGroupChatTurnPrompt({
          mode: "delta",
          currentBotId: resolved.bot.id,
          deliveries: ctx.batch,
          messages: deltaMessages,
          nameByBotId,
          memberFocusByBotId,
          ...(memoryContextBlock ? { memoryContextBlock } : {}),
          ...(recentWorkHintBlock ? { recentWorkHintBlock } : {}),
        });
        buildFallbackPrompt = async () => {
          // 续聊失败重建新会话时恢复 L0 Repo Map 注入；仅保存重建草稿，待下游接受后再确认归属与记账。
          let draftRecalled = latestFallbackRecalled ?? initialRecalled;
          if (this.memoryBridge && draftRecalled?.trace && !draftRecalled.trace.repoMapIncluded) {
            const restored = await assembleMemory(true);
            if (restored) draftRecalled = restored;
          }
          latestFallbackRecalled = draftRecalled;
          const fallbackMemoryBlock = draftRecalled?.promptText ?? "";
          const [index, recent] = await Promise.all([
            this.store.getMessageIndex(group.id),
            this.store.queryMessages(group.id, { limit: 40 }),
          ]);
          seenBeforeTurn = Math.max(seenBeforeTurn, recent.latestSeq, recent.messages.at(-1)?.seq ?? 0);
          return buildGroupChatTurnPrompt({
            mode: "initial",
            currentBotId: resolved.bot.id,
            deliveries: ctx.batch,
            messages: recent.messages,
            rollingSummary: index.rollingSummary,
            nameByBotId,
            memberFocusByBotId,
            ...(fallbackMemoryBlock ? { memoryContextBlock: fallbackMemoryBlock } : {}),
            ...(fallbackHandoverCapsule ? { handoverCapsule: fallbackHandoverCapsule } : {}),
            ...(recentWorkHintBlock ? { recentWorkHintBlock } : {}),
          });
        };
      } else {
        const [index, recent] = await Promise.all([
          this.store.getMessageIndex(group.id),
          this.store.queryMessages(group.id, { limit: 40 }),
        ]);
        if (ctx.isCancelled() || this.interruptedChatGroups.has(group.id)) return;
        seenBeforeTurn = Math.max(recent.latestSeq, recent.messages.at(-1)?.seq ?? 0);
        promptText = buildGroupChatTurnPrompt({
          mode: "initial",
          currentBotId: resolved.bot.id,
          deliveries: ctx.batch,
          messages: recent.messages,
          rollingSummary: index.rollingSummary,
          nameByBotId,
          memberFocusByBotId,
          ...(memoryContextBlock ? { memoryContextBlock } : {}),
          ...(plannedHandoverCapsule ? { handoverCapsule: plannedHandoverCapsule } : {}),
          ...(recentWorkHintBlock ? { recentWorkHintBlock } : {}),
        });
      }

      if (canContinue && softConfigUpdateNotice) {
        promptText = `${softConfigUpdateNotice}\n\n${promptText}`;
      }
      if (item.recoveryOnly) promptText += "\n本轮仅根据已有分支结果汇总，禁止重新执行任务、修改文件或再次派单。";
      const batchText = ctx.batch.map((item) => item.task).join("\n");
      const mentionsScheduleIntent = !item.recoveryOnly && scope?.origin !== "deploy_verify" && !isScheduledGeneration
        && Boolean(this.scheduleContext)
        && /定时|提醒|计划任务|巡检|周期|每天|每周|每月|小时后|分钟后|点帮我|schedule|cron|remind/iu.test(batchText);

      if (mentionsScheduleIntent && this.scheduleContext) {
        const scheduleDirective = buildBotSchedulePromptDirective({
          scope: {
            kind: "botgroup",
            groupId: group.id,
            groupName: group.name,
            memberBotIds: group.members.map((m) => m.botId),
          },
          existingSchedules: this.scheduleContext.store.listSchedules({
            executionMode: "botgroup",
            targetGroupId: group.id,
            limit: 20,
          }).items,
          now: this.now(),
        });
        promptText = `${promptText}\n\n${scheduleDirective}`;
      }

      let claimedToolCalls: MemoryToolCallTrace[] = [];
      const hasCodeWriteCap = resolvedMemberCapsForBootstrap.effectiveCapabilities.has("code.write");
      const hasArtifactWriteCap = resolvedMemberCapsForBootstrap.effectiveCapabilities.has("artifact.write");
      const sandboxWritableRoots = (() => {
        if (!deliverablesDir) return undefined;
        if (!hasCodeWriteCap && hasArtifactWriteCap) return [deliverablesDir];
        if (hasCodeWriteCap) {
          return Array.from(new Set([effectiveWorkspace, deliverablesDir]));
        }
        return undefined;
      })();
      const sandboxEnforceWorkspaceWrite = !hasCodeWriteCap && hasArtifactWriteCap && Boolean(deliverablesDir);
      let turn: Awaited<ReturnType<BotGroupService["runBotTurn"]>>;
      try {
        const invoke = (attempt:number) => this.runBotTurn({
          imageTask: recentWorkTaskSummary,
          synthesisProgressLabel: segmented || attempt ? synthesisProgress : undefined,
          deferLiveCleanup: true,
          onActivityKey: (key: string) => {
            if (activeLiveTurnId && activeLiveTurnId !== key) {
              this.clearLiveTurn(group.id, activeLiveTurnId);
            }
            activeLiveTurnId = key;
          },
          group,
          resolved,
          stage: "chat",
          workspacePath: effectiveWorkspace,
          ...(sandboxWritableRoots ? { sandboxWritableRoots } : {}),
          ...(sandboxEnforceWorkspaceWrite ? { sandboxEnforceWorkspaceWrite: true } : {}),
          isCodeRepo: Boolean(boundWorkspace),
          ...(worktreeInfo?.branch ? { workspaceBranch: worktreeInfo.branch } : {}),
          planOnly: item.todo?.planOnly,
          permissionMode: item.todo?.planOnly ? "ask" : resolved.bot.permissionMode,
          prompt: promptText,
          hiddenInstructions: staticInstructions,
          title: `[群协作] ${group.name} · ${resolved.bot.name}`,
          isCancelled: isTurnCancelled,
          abortSignal,
          sourceMessageSeqs,
          taskScope,
          turnCountHint: canContinue && prevBinding ? prevBinding.turnCount + 1 : 1,
          ...(plannedRebuildReason ? { rebuildReason: plannedRebuildReason } : {}),
          ...(plannedRebuildDetail ? { rebuildDetail: plannedRebuildDetail } : {}),
          ...(plannedCapsuleChars !== undefined ? { handoverCapsuleChars: plannedCapsuleChars } : {}),
          ...(fallbackCapsuleChars !== undefined ? { fallbackCapsuleChars } : {}),
          ...(this.memoryBridge && supportsMemoryMcp ? { memoryToolsEnabled: true, memoryContext: memoryScopeCtx } : {}),
          ...(collaborationEnabled ? { actionContext, actionToolsEnabled: toolsEnabled } : {}),
          ...(!attempt && canContinue && prevBinding ? { reuseSessionId: prevBinding.sessionId, buildFallbackPrompt } : {}),
          onSessionAccepted: async ({ turnId,sessionId: acceptedSessionId, reusedSession, attempt, usedFallbackPrompt }) => {
            if (controlled) for (const entry of activeDeliveries) {
              await ledger.update(entry.scope.taskId,undefined,t=>recordSession(t,entry.delivery.intentId,acceptedSessionId,turnId));
            }
            const chosen = usedFallbackPrompt && latestFallbackRecalled
              ? latestFallbackRecalled
              : initialRecalled;
            deliveryAccepted = true;
            if (chosen?.trace) {
              acceptedRecalled = {
                ...chosen,
                trace: {
                  ...chosen.trace,
                  delivery: "accepted",
                },
              };
              if (this.memoryBridge?.confirmMemoryDelivery && chosen.trace.recalledEntries.length > 0) {
                await this.memoryBridge
                  .confirmMemoryDelivery({
                    requestId: turnDeliveryRequestId,
                    contextGeneration: `${primaryGeneration}:${acceptedSessionId}:${reusedSession ? "continue" : "start"}:${attempt}`,
                    ctx: memoryScopeCtx,
                    sessionId: acceptedSessionId,
                    contextEpoch: reusedSession ? prevBinding?.agyMemoryEpoch ?? 0 : 0,
                    turnSeq: usedFallbackPrompt || !reusedSession ? 1 : (prevBinding?.turnCount ?? 0) + 1,
                    entries: chosen.trace.recalledEntries.map((entry) => ({
                      ...(entry.id ? { id: entry.id } : {}),
                      uri: entry.uri,
                      ...(entry.version !== undefined ? { version: entry.version } : {}),
                      ...(entry.representation ? { representation: entry.representation } : {}),
                      sentAbstract: entry.abstract,
                      ...(entry.category ? { category: entry.category } : {}),
                      ...(entry.mandatory !== undefined ? { mandatory: entry.mandatory } : {}),
                    })),
                    accepted: true,
                    channel: "botgroup",
                  })
                  .catch(() => undefined);
              }
            } else {
              acceptedRecalled = chosen;
            }
          },
        });
        let limit = 16000;
        for (let attempt=0; ; attempt++) {
          try {
            turn = await invoke(attempt);
            if (retryContext && turn.failureReason) {
              if (turn.terminalStatus === "cancelled") throw new BotGroupValidationError("汇总已中断","synthesis_interrupted",409);
              throw new Error(turn.failureReason);
            }
            break;
          } catch (error) {
            if (!retryContext || isTurnCancelled() || attempt>=2 || error instanceof BotGroupValidationError || error instanceof GroupFailoverAbort || error instanceof GroupTurnLimitAbort) throw error;
            progress();
            this.synthesisMetrics.synthesisRetryCount++;
            await new Promise(resolve => setTimeout(resolve, 250 * 2 ** attempt));
            if (isTurnCancelled()) throw error;
            // 只替换证据段，保留原始任务、调度约束和工具协议。重试使用新会话。
            limit = Math.floor(limit/2);
            const reduced = retryContext(limit);
            const headerIdx = promptText.indexOf(historyHeader);
            const offset = headerIdx >= 0 ? headerIdx + historyHeader.length : historyHeader.length;
            promptText = promptText.slice(0,offset)+reduced+promptText.slice(offset+contextLength);
            contextLength = reduced.length;
          }
        }
      } finally {
        // 在回合结束/取消/异常路径统一消费本窗口内的记忆工具轨迹，防止取消轮次泄漏到下一轮。
        claimedToolCalls =
          this.claimMemoryToolCalls?.({
            groupId: group.id,
            botId: resolved.bot.id,
            sinceMs: turnStartedAtMs,
            untilMs: this.now().getTime(),
          }) ?? [];
      }

      if (turn.cancelled || isTurnCancelled()) {
        if (turn.plannedRestart) {
          // 计划内自重启接管本轮：不写中断/失败红字，也不把台账或分支误标 failed，待新进程启动后按 commitMatched 精确收敛。
          return;
        }
        for (const gen of ctx.getActiveGenerations()) {
          if (ctx.isCancelled(gen)) continue;
          const genItems = ctx.batch.filter((item) => item.generation === gen);
          this.deliveryCoordinator.recordTurnOutcome(group.id, gen, resolved.bot.id, {
            failed: true,
            hop: genItems.length > 0 ? Math.max(...genItems.map((item) => item.hop)) : effectiveHop,
            parallelWaveIds: genItems
              .map((item) => item.parallelWaveId)
              .filter((waveId): waveId is string => Boolean(waveId)),
          });
        }
        if (shouldEmitInterruptedTerminal()) {
          await this.appendHandoffTerminalEvent({
            groupId: group.id,
            botId: resolved.bot.id,
            botName: resolved.bot.name,
            terminal: "interrupted",
            content: `${resolved.bot.name} 本轮交接已中断，未产出回复。`,
            sourceMessageSeqs,
            parallelWaveIds,
          }).catch(() => undefined);
        }
        return;
      }

      const retainedSteeredSeqs = [
        ...new Set([
          ...(prevBinding?.steeredSeqs ?? []).filter((seq) => seq > seenBeforeTurn),
          ...(turn.steeredSeqs ?? []),
        ]),
      ].slice(-24);

      const nextRepoMapCommit = turn.reusedSession
        ? (acceptedRecalled?.trace?.repoMapIncluded && acceptedRecalled.trace.repoMapCommit
            ? acceptedRecalled.trace.repoMapCommit
            : prevBinding?.lastInjectedRepoMapCommit)
        : (acceptedRecalled?.trace?.repoMapIncluded ? acceptedRecalled.trace.repoMapCommit : undefined);

      // 自我续跑可能只在最后一次落盘，每次已执行的模型回合都要单独累计。
      let agyUsage: AgySessionUsage | undefined;
      const recordAgyTurn = (result: typeof turn, priorId?: string) => {
        if (!result.agyTurnUsage) return;
        const previous = result.reusedSession && result.sessionId === priorId ? agyUsage ?? prevBinding : undefined;
        agyUsage = advanceAgySessionUsage(previous, result.agyTurnUsage, taskScope?.rootSeq);
      };
      recordAgyTurn(turn, prevBinding?.sessionId);
      const persistTurnSession = async (
        targetTurn: typeof turn,
        turnCount: number,
      ): Promise<void> => {
        if (ephemeralTurn) return;
        const parsedForCapsule = parseAutonomousBotOutput({
          rawText: targetTurn.text,
          toolAction: targetTurn.toolAction,
          members: group.members,
          senderBotId: resolved.bot.id,
          nameByBotId,
        });
        const bindingRebuildReason = targetTurn.reusedSession
          ? prevBinding?.rebuildReason
          : (targetTurn.rebuildReason ?? plannedRebuildReason);
        const bindingRebuildDetail = targetTurn.reusedSession
          ? prevBinding?.rebuildDetail
          : (targetTurn.rebuildDetail ?? plannedRebuildDetail);
        const bindingCapsuleChars = targetTurn.reusedSession
          ? prevBinding?.handoverCapsuleChars
          : (targetTurn.handoverCapsuleChars ?? plannedCapsuleChars);
        let nextHandoverCapsule: BotGroupHandoverCapsule | undefined;
        if (parsedForCapsule.passed && targetTurn.reusedSession && prevBinding?.handoverCapsule) {
          nextHandoverCapsule = prevBinding.handoverCapsule;
        } else if (targetTurn.handoverCapsule) {
          const mergedFiles =
            targetTurn.handoverCapsule.recentFiles.length > 0
              ? targetTurn.handoverCapsule.recentFiles
              : (targetTurn.reusedSession ? (prevBinding?.handoverCapsule?.recentFiles ?? []) : []);
          nextHandoverCapsule = {
            ...targetTurn.handoverCapsule,
            recentFiles: mergedFiles,
          };
        }

        // 仅在新建会话（已内置最新 staticInstructions）或续聊完整成功时推进 softConfigHash，避免中断回合永久漏推软变更提示。
        const turnCompleted = !targetTurn.cancelled
          && !targetTurn.failureReason
          && (!targetTurn.terminalStatus || targetTurn.terminalStatus === "completed");
        const nextSoftConfigHash = (!targetTurn.reusedSession || turnCompleted)
          ? softConfigHash
          : prevBinding?.softConfigHash;

        // 仅将 lastSeenSeq 推进到本轮开始前已读到的序号，防止并发期间其他队友刚发的消息在下一轮被跳过。
        if (scope && (isTurnCancelled() || targetTurn.cancelled)) return;
        const bindingVersion=this.nowIso();
        await this.store.saveMemberSession(group.id, {
          botId: resolved.bot.id,
          sessionId: targetTurn.sessionId,
          provider: resolved.bot.provider,
          ...(resolved.bot.providerConfigId ? { providerConfigId: resolved.bot.providerConfigId } : {}),
          ...(resolved.bot.model ? { model: resolved.bot.model } : {}),
          workspacePath: effectiveWorkspace,
          bootstrapHash,
          ...(nextSoftConfigHash ? { softConfigHash: nextSoftConfigHash } : {}),
          lastSeenSeq: Math.max(prevBinding?.lastSeenSeq ?? 0, seenBeforeTurn),
          ...(retainedSteeredSeqs.length > 0 ? { steeredSeqs: retainedSteeredSeqs } : {}),
          ...(nextRepoMapCommit ? { lastInjectedRepoMapCommit: nextRepoMapCommit } : {}),
          turnCount,
          ...(targetTurn.agyTurnUsage ? agyUsage : undefined),
          ...(bindingRebuildReason ? { rebuildReason: bindingRebuildReason } : {}),
          ...(bindingRebuildDetail ? { rebuildDetail: bindingRebuildDetail } : {}),
          ...(nextHandoverCapsule ? { handoverCapsule: nextHandoverCapsule } : {}),
          ...(bindingCapsuleChars !== undefined ? { handoverCapsuleChars: bindingCapsuleChars } : {}),
          updatedAt: bindingVersion,
        }, scope ? stored => !isTurnCancelled() && stored?.sessionId===expectedSession &&
          stored?.updatedAt===expectedVersion : undefined);
        expectedSession=targetTurn.sessionId;
        expectedVersion=bindingVersion;
      };

      const resolveTurnOutcome = async (targetTurn: typeof turn) => {
        const nextParsed = parseAutonomousBotOutput({
          rawText: targetTurn.text,
          toolAction: targetTurn.toolAction,
          members: group.members,
          senderBotId: resolved.bot.id,
          nameByBotId,
        });
        const interrupted = Boolean(targetTurn.failureReason);
        if (interrupted) {
          const displayFailure = formatBotGroupUserFacingFailure(targetTurn.failureReason, resolved.bot.name);
          const interruptNotice = `\n\n> ⚠️ 本轮底层执行已中断（status=${targetTurn.terminalStatus}）：${displayFailure}。请管理员确认状态后重试。`;
          nextParsed.cleanContent = `${nextParsed.cleanContent}${interruptNotice}`;
        }
        // 普通人工群聊中允许群成员创建/管理属于本群的定时任务，定时触发轮次或中断轮次仅剥离不执行以防递归或半截副作用。
        const appliedSchedule = await applyBotScheduleActions(
          nextParsed.cleanContent,
          {
            kind: "botgroup",
            groupId: group.id,
            groupName: group.name,
            memberBotIds: group.members.map((m) => m.botId),
          },
          !item.recoveryOnly && !item.todo?.planOnly && !interrupted && !isScheduledGeneration && scope?.origin !== "deploy_verify" && this.scheduleContext
            ? {
                scheduleStore: this.scheduleContext.store,
                refreshEngine: this.scheduleContext.refreshEngine,
                now: this.now,
              }
            : undefined,
        );
        if (!interrupted && nextParsed.actionParseError) {
          console.warn("[botgroup-autonomous] 解析 botgroup-action 异常:", {
            groupId: group.id,
            botId: resolved.bot.id,
            botName: resolved.bot.name,
            reason: nextParsed.actionParseError.reason,
            rawLength: nextParsed.actionParseError.rawLength,
            ...(nextParsed.actionParseError.unresolvedTargets
              ? { unresolvedTargets: nextParsed.actionParseError.unresolvedTargets }
              : {}),
          });
        }
        return {
          passed: nextParsed.passed && !interrupted,
          turnInterrupted: interrupted,
          finalContent: appliedSchedule.cleanContent || "（无回复内容）",
          candidateHandoffs:
            !interrupted && autonomousEnabled && nextParsed.action === "delegate"
              ? nextParsed.handoffs.filter((h) => availableMemberIds.has(h.botId))
              : [],
          effectiveAction: interrupted ? ("reply" as const) : nextParsed.action,
          effectiveQuestion: interrupted ? undefined : nextParsed.question,
          effectiveAskUserOptions: interrupted ? undefined : nextParsed.askUserOptions,
          actionParseError: interrupted ? undefined : nextParsed.actionParseError,
        };
      };

      let turnCountCurrent = turn.reusedSession && prevBinding ? prevBinding.turnCount + 1 : 1;
      currentTurnId = turn.turnId;
      await persistTurnSession(turn, turnCountCurrent);

      const initialOutcome = await resolveTurnOutcome(turn);
      let resourceScopeDenied = turn.resourceScopeDenied;
      if (initialOutcome.passed && !resourceScopeDenied) {
        await outcome("passed");
        for (const gen of ctx.getActiveGenerations()) {
          if (ctx.isCancelled(gen)) continue;
          const genItems = ctx.batch.filter((item) => item.generation === gen);
          this.deliveryCoordinator.recordTurnOutcome(group.id, gen, resolved.bot.id, {
            passed: true,
            hop: genItems.length > 0 ? Math.max(...genItems.map((item) => item.hop)) : effectiveHop,
            parallelWaveIds: genItems
              .map((item) => item.parallelWaveId)
              .filter((waveId): waveId is string => Boolean(waveId)),
          });
        }
        if (isAutonomousBatch) {
          await this.appendHandoffTerminalEvent({
            groupId: group.id,
            botId: resolved.bot.id,
            botName: resolved.bot.name,
            terminal: "skipped",
            content: `${resolved.bot.name} 已跳过本轮交接（[PASS]）。`,
            sourceMessageSeqs,
            parallelWaveIds,
          }).catch(() => undefined);
        }
        return;
      }

      let turnInterrupted = initialOutcome.turnInterrupted;
      let finalContent = initialOutcome.finalContent;
      let candidateHandoffs = initialOutcome.candidateHandoffs;
      let effectiveAction = initialOutcome.effectiveAction;
      let effectiveQuestion = initialOutcome.effectiveQuestion;
      let effectiveAskUserOptions = initialOutcome.effectiveAskUserOptions;
      let actionParseError = initialOutcome.actionParseError;
      let autoOrchestrated = false;
      let autoAskUserRecovered = false;
      const repairableToolRejection = turn.toolRejection === "invalid_handoffs" || turn.toolRejection === "invalid_ask_user";
      if (turn.toolRejected) {
        // 工具调用已经明确失败时，正文中的动作块不能成为旁路；只有后面的受限 actionRepair 成功才可恢复动作。
        candidateHandoffs = [];
        effectiveAction = "reply";
        effectiveQuestion = undefined;
        effectiveAskUserOptions = undefined;
        if (!repairableToolRejection) actionParseError = undefined;
      }
      let selfContinueCount = 0;
      let selfContinueBreaker: "max_attempts" | "duplicate_output" | undefined;
      const selfContinueFingerprints = new Set<string>([normalizeSelfContinueFingerprint(turn.text)]);
      const selfContinueToolCallCounts = [turn.toolCallCount ?? 0];

      const isHardToolRejected = Boolean(
        turn.toolRejected
        && !turn.toolAction
        && !repairableToolRejection,
      );
      if (isHardToolRejected || resourceScopeDenied) {
        // 无论是否 enforced 模式，工具层硬拒绝或 resourceScopes 越权（403）一律禁止正文块回落与继续交棒。
        candidateHandoffs = [];
        effectiveAction = "reply";
        effectiveQuestion = undefined;
        effectiveAskUserOptions = undefined;
      }

      const canSelfContinue =
        autonomousEnabled
        && !resourceScopeDenied
        && !isScheduledGeneration
        && !isSynthesisTurn
        && !turn.toolRejected
        && !turnInterrupted
        && effectiveAction === "reply"
        && candidateHandoffs.length === 0
        && isCandidateSelfContinuePreamble(finalContent);

      // 当成员未显式输出 botgroup-action 块、非定时轮次且同链无其他活跃并行分支时，
      // 由轻量编排裁判判断是否需要自然接力下一棒，或补充漏写的管理员拍板 ask_user 兜底（含汇总收口轮次）。
      const hasOtherActiveBranches =
        candidateHandoffs.length === 0
        && autonomousEnabled
        && effectiveAction === "reply"
        && !isScheduledGeneration
        && this.deliveryCoordinator.hasOtherActiveBranches(group.id, primaryGeneration, resolved.bot.id);
      const wouldDeferToFanIn =
        candidateHandoffs.length === 0
        && autonomousEnabled
        && effectiveAction === "reply"
        && !isScheduledGeneration
        && this.deliveryCoordinator.shouldDeferAskUserToFanIn(
          group.id,
          primaryGeneration,
          resolved.bot.id,
          primaryEffectiveHop,
          primarySourceItems,
        );
      const remainingHopsBeforeDecision = this.deliveryCoordinator.getRemainingHops(group.id, primaryGeneration)
        ?? Math.max(0, maxAutonomousHops - primaryEffectiveHop);
      const allowAutoHandoffs =
        !resourceScopeDenied
        && delegateCapGate.allowed
        && !item.recoveryOnly && !item.todo?.planOnly && !isSynthesisTurn
        && availableMembers.length > 1
        && remainingHopsBeforeDecision > 0
        && !hasOtherActiveBranches;
      const allowAutoAskUserFallback =
        !resourceScopeDenied
        && askUserCapGate.allowed
        && availableMembers.length > 1
        && !hasOtherActiveBranches
        && !wouldDeferToFanIn
        && finalContent !== "（无回复内容）";
      // 汇总轮继续禁用 auto_infer，但对显式工具参数错误 invalid_handoffs 允许按 allowDelegate 执行一次安全参数补偿。
      const allowSynthesisInvalidHandoffsRepair =
        isSynthesisTurn
        && !item.recoveryOnly
        && !item.todo?.planOnly
        && actionContext.allowDelegate
        && turn.toolRejection === "invalid_handoffs";

      let repairAudit: { kind: string; attempts: number; recovered: boolean } | undefined;
      const repairAllowDelegate = allowSynthesisInvalidHandoffsRepair
        ? true
        : turn.toolRejection === "invalid_ask_user"
          ? false
          : allowAutoHandoffs;
      const repairAllowAskUser = allowSynthesisInvalidHandoffsRepair
        ? false
        : turn.toolRejection === "invalid_handoffs"
          ? false
          : allowAutoAskUserFallback;
      const canAttemptActionRepair = allowSynthesisInvalidHandoffsRepair || !turn.toolRejected || repairableToolRejection;
      if (
        !isHardToolRejected
        && canAttemptActionRepair
        && (allowSynthesisInvalidHandoffsRepair || !scope || (!actionParseError && !turn.text.includes("botgroup-action")))
        && (!turn.toolRejected || !turn.text.includes("botgroup-action"))
        && this.actionSampler && collaborationEnabled && !turnInterrupted && !turn.toolAction
        && effectiveAction === "reply" && !hasOtherActiveBranches && !isTurnCancelled()
        && turn.sessionId && (repairAllowDelegate || repairAllowAskUser)
      ) {
        const intent = allowSynthesisInvalidHandoffsRepair
          ? { kind: "parse_error" as const, reason: "botgroup_delegate 参数无效，请按当前可用成员与要求修正", mentionedHandles: [] }
          : detectMissedBotGroupActionIntent({
              cleanContent: finalContent, members: availableMembers, senderBotId: resolved.bot.id,
              nameByBotId, actionParseError, allowHandoffs: repairAllowDelegate, allowAskUser: repairAllowAskUser,
            });
        const source = intent && this.sessions.getSessionById(turn.sessionId);
        if (intent && source) {
          const repairContext = {
            ...actionContext,
            allowDelegate: repairAllowDelegate,
            allowAskUser: repairAllowAskUser,
          };
          const repaired = await repairBotGroupAction(this.actionSampler, source, turn.text, intent, repairContext, abortSignal);
          if (isTurnCancelled()) return;
          if (repaired !== null) repairAudit = { kind: intent.kind, attempts: 1, recovered: !!repaired };
          if (repaired) {
            effectiveAction = repaired.action;
            candidateHandoffs = repaired.handoffs;
            effectiveQuestion = repaired.question;
            effectiveAskUserOptions = repaired.askUserOptions;
            actionParseError = undefined;
          }
        }
      }

      if (
        candidateHandoffs.length === 0
        && autonomousEnabled
        && effectiveAction === "reply"
        && !isScheduledGeneration
        && this.providers
        && !turn.toolRejected
        && (!scope || (!actionParseError && !turn.toolAction && !turn.text.includes("botgroup-action")))
        && !turnInterrupted
        && (allowAutoHandoffs || allowAutoAskUserFallback || canSelfContinue)
      ) {
        const [recentForAuto, globalSettings] = await Promise.all([
          this.store.queryMessages(group.id, { limit: 6 }),
          this.store.getGlobalSettings(),
        ]);
        if (isTurnCancelled()) return;
        const autoDecision = await evaluateAutonomousNextTurn({
          onStage: stage => countStage(this.schedulingMetrics, stage),
          group,
          speakerBotId: resolved.bot.id,
          speakerName: resolved.bot.name,
          speakerIsLead: resolved.member.isLead,
          speakerContent: finalContent,
          availableMembers,
          memberNamesByBotId: nameByBotId,
          memberDescriptionsByBotId,
          busyBotIds: this.collectActiveGroupBotIds(group.id),
          globalSettings,
          recentMessages: recentForAuto.messages,
          currentHop: primaryEffectiveHop,
          maxHops: maxAutonomousHops,
          providers: this.providers,
          fetchImpl: this.fetchImpl,
          onUsage: this.onRouterUsage,
          allowHandoffs: allowAutoHandoffs,
          allowAskUserFallback: allowAutoAskUserFallback,
          allowSelfContinue: canSelfContinue,
        });
        if (isTurnCancelled()) return;
        const filteredAuto = allowAutoHandoffs
          ? autoDecision.handoffs.filter(
              (h) => h.botId !== resolved.bot.id && availableMemberIds.has(h.botId),
            )
          : [];
        if (filteredAuto.length > 0) {
          candidateHandoffs = filteredAuto;
          autoOrchestrated = true;
        } else if (allowAutoAskUserFallback && autoDecision.askUser) {
          effectiveAction = "ask_user";
          effectiveQuestion = autoDecision.askUser.question;
          effectiveAskUserOptions = autoDecision.askUser.options;
          autoAskUserRecovered = true;
        } else if (canSelfContinue && autoDecision.selfContinue?.needed) {
          const initialTurnRef = turn;
          while (selfContinueCount < BOTGROUP_MAX_SELF_CONTINUE_ATTEMPTS) {
            const followUpPrompt = [
              "你上一条回复只是“预告将要执行动作”但尚未执行，未满足同回合工具执行铁律。",
              "请立即在当前会话中直接调用所需工具完成读取/修改/测试/验证，并基于真实结果输出最终汇报；不要再输出过渡旁白。",
            ].join("\n");
            const selfContinueTurn = await this.runBotTurn({
              group,
              resolved,
              stage: "chat",
              workspacePath: effectiveWorkspace,
              ...(sandboxWritableRoots ? { sandboxWritableRoots } : {}),
              ...(sandboxEnforceWorkspaceWrite ? { sandboxEnforceWorkspaceWrite: true } : {}),
              isCodeRepo: Boolean(boundWorkspace),
              ...(worktreeInfo?.branch ? { workspaceBranch: worktreeInfo.branch } : {}),
              planOnly: item.todo?.planOnly,
              permissionMode: item.todo?.planOnly ? "ask" : resolved.bot.permissionMode,
              prompt: followUpPrompt,
              ...(collaborationEnabled ? { actionContext, actionToolsEnabled: toolsEnabled } : {}),
              hiddenInstructions: staticInstructions,
              title: `[群协作] ${group.name} · ${resolved.bot.name}`,
              isCancelled: isTurnCancelled,
              abortSignal,
              sourceMessageSeqs,
              taskScope,
              turnCountHint: turnCountCurrent + 1,
              ...(turn.sessionId ? { reuseSessionId: turn.sessionId } : {}),
            });
            if (selfContinueTurn.cancelled || isTurnCancelled()) return;
            recordAgyTurn(selfContinueTurn, turn.sessionId);
            selfContinueCount += 1;
            const nextOutcome = await resolveTurnOutcome(selfContinueTurn);
            if (selfContinueTurn.resourceScopeDenied) {
              // 自我续跑触发 resourceScopes 越权（403）时，必须在去重/PASS/再次续跑前立即锁定拒绝态并转失败落账
              turn = selfContinueTurn;
              resourceScopeDenied = selfContinueTurn.resourceScopeDenied;
              turnCountCurrent = selfContinueTurn.reusedSession ? turnCountCurrent + 1 : 1;
              finalContent = nextOutcome.finalContent;
              candidateHandoffs = [];
              effectiveAction = "reply";
              effectiveQuestion = undefined;
              effectiveAskUserOptions = undefined;
              actionParseError = undefined;
              autoOrchestrated = false;
              autoAskUserRecovered = false;
              break;
            }
            if (selfContinueTurn.failureReason) {
              turn = selfContinueTurn;
              turnCountCurrent = selfContinueTurn.reusedSession ? turnCountCurrent + 1 : 1;
              turnInterrupted = true;
              finalContent = nextOutcome.finalContent;
              candidateHandoffs = [];
              effectiveAction = "reply";
              effectiveQuestion = undefined;
              effectiveAskUserOptions = undefined;
              actionParseError = undefined;
              autoOrchestrated = false;
              autoAskUserRecovered = false;
              selfContinueBreaker = "max_attempts";
              break;
            }
            const nextFingerprint = normalizeSelfContinueFingerprint(selfContinueTurn.text);
            const nextToolCalls = selfContinueTurn.toolCallCount ?? 0;
            const nextIsPreamble =
              !nextOutcome.passed
              && nextOutcome.effectiveAction === "reply"
              && nextOutcome.candidateHandoffs.length === 0
              && isCandidateSelfContinuePreamble(nextOutcome.finalContent);
            if (
              selfContinueFingerprints.has(nextFingerprint)
              || (nextIsPreamble && nextToolCalls === 0 && selfContinueToolCallCounts.includes(nextToolCalls))
            ) {
              selfContinueBreaker = "duplicate_output";
              break;
            }
            selfContinueFingerprints.add(nextFingerprint);
            selfContinueToolCallCounts.push(nextToolCalls);
            turn = selfContinueTurn;
            turnCountCurrent = selfContinueTurn.reusedSession ? turnCountCurrent + 1 : 1;
            if (nextOutcome.passed) {
              await outcome("passed");
              await persistTurnSession(turn, turnCountCurrent);
              for (const gen of ctx.getActiveGenerations()) {
                if (ctx.isCancelled(gen)) continue;
                const genItems = ctx.batch.filter((item) => item.generation === gen);
                this.deliveryCoordinator.recordTurnOutcome(group.id, gen, resolved.bot.id, {
                  passed: true,
                  hop: genItems.length > 0 ? Math.max(...genItems.map((item) => item.hop)) : effectiveHop,
                  parallelWaveIds: genItems
                    .map((item) => item.parallelWaveId)
                    .filter((waveId): waveId is string => Boolean(waveId)),
                });
              }
              if (isAutonomousBatch) {
                await this.appendHandoffTerminalEvent({
                  groupId: group.id,
                  botId: resolved.bot.id,
                  botName: resolved.bot.name,
                  terminal: "skipped",
                  content: `${resolved.bot.name} 已跳过本轮交接（[PASS]）。`,
                  sourceMessageSeqs,
                  parallelWaveIds,
                }).catch(() => undefined);
              }
              return;
            }
            finalContent = nextOutcome.finalContent;
            candidateHandoffs = nextOutcome.candidateHandoffs;
            effectiveAction = nextOutcome.effectiveAction;
            effectiveQuestion = nextOutcome.effectiveQuestion;
            effectiveAskUserOptions = nextOutcome.effectiveAskUserOptions;
            actionParseError = nextOutcome.actionParseError;
            autoOrchestrated = false;
            autoAskUserRecovered = false;
            if (!nextIsPreamble) break;
            if (selfContinueCount >= BOTGROUP_MAX_SELF_CONTINUE_ATTEMPTS) {
              selfContinueBreaker = "max_attempts";
              break;
            }
          }
          if (turn !== initialTurnRef) {
            await persistTurnSession(turn, turnCountCurrent);
          }
        }
      }

      let deferred: "ask_user"|"delegate"|undefined;
      const actionSource: ActionSourceKind = turn.toolAction
        ? "mcp_tool"
        : repairAudit
          ? "action_repair"
          : autoOrchestrated || autoAskUserRecovered
            ? "auto_infer"
            : "text_block";
      const droppedTargets: Array<{ botId: string; reason: string }> = [];
      let downgradedReason: string | undefined;
      let parallelFollowupState: "forwarded_to_synthesis" | "no_successor" | "synthesis_failed" | undefined;
      const hadToolDelegateAction = turn.toolAction?.action === "delegate";
      const hadRejectedToolDelegate = Boolean(
        turn.toolRejected
        && !turn.toolAction
        && !repairAudit?.recovered
        && turn.toolRejectedOperation === "botgroup_delegate",
      );
      const initialAction = autoOrchestrated && candidateHandoffs.length ? "delegate" : effectiveAction;
      const hadDelegateIntent =
        (initialAction === "delegate" && candidateHandoffs.length > 0)
        || hadToolDelegateAction
        || hadRejectedToolDelegate;
      if (hadRejectedToolDelegate) {
        downgradedReason ??= turn.toolRejection ?? "delegate_not_allowed";
        for (const target of turn.toolRejectedTargets ?? []) {
          if (!droppedTargets.some((d) => d.botId === target.botId && d.reason === target.reason)) {
            droppedTargets.push(target);
          }
        }
      }
      const remainingHopsForArbiter = this.deliveryCoordinator.getRemainingHops(group.id, primaryGeneration)
        ?? Math.max(0, maxAutonomousHops - primaryEffectiveHop);
      if (scope || item.shadow) {
        const w = delivery?.w;
        const rejectByTool = Boolean(turn.toolRejected && !repairAudit?.recovered);
        const decision = this.arbiter.arbitrate({
          source: actionSource,
          action: actionParseError || rejectByTool ? "reply" : initialAction,
          handoffs: candidateHandoffs,
          question: effectiveQuestion,
          options: effectiveAskUserOptions,
        }, {
          taskId: scope?.taskId ?? `${group.id}:0`,
          origin: scope?.origin ?? (isScheduledGeneration ? "schedule" : "human"),
          senderBotId: ctx.targetBotId,
          autonomousEnabled,
          availableMemberIds,
          currentHop: primaryEffectiveHop,
          maxHops: maxAutonomousHops,
          remainingHops: remainingHopsForArbiter,
          turnInterrupted: turnInterrupted || isTurnCancelled(),
          recoveryOnly: Boolean(item.recoveryOnly),
          planOnly: Boolean(item.todo?.planOnly),
          allowedVerifyTargets,
          senderConsumedThroughSeq: seenBeforeTurn,
          synthesis: evidence,
          wave: w && scope ? {
            taskId: scope.taskId,
            waveKey: w.waveKey,
            revision: w.revision,
            participantBotIds: w.participantBotIds,
            synthesizerBotId: w.synthesizerBotId,
            isExplicitSynthesisTurn: isSynthesisTurn,
            fanInEnabled: autonomousEnabled,
            pendingSuggestionIds: w.suggestions.map((s) => s.id),
            alreadyDispatchedTargets: new Set(w.dispatchedTargets),
            otherActiveBranchBotIds: w.participantBotIds.filter((b) => b !== ctx.targetBotId && !w.branchResults[b]),
            branchOutcomes: new Map(Object.entries(w.branchResults)),
          } : undefined,
        });
        if (scope) {
          if (decision.audit.downgradedReason) downgradedReason = decision.audit.downgradedReason;
          if (decision.audit.parallelFollowupState) {
            parallelFollowupState = delivery?.w.synthesisState === "attention"
              ? "synthesis_failed"
              : decision.audit.parallelFollowupState;
          }
          if (decision.audit.droppedTargets.length > 0) droppedTargets.push(...decision.audit.droppedTargets);
          if (isSynthesisTurn && ["uncovered", "stale_wave"].includes(decision.audit.downgradedReason ?? "")) {
            throw new Error("汇总证据不完整，请核对");
          }
          if (decision.deferAskUserToFanIn || decision.deferredHandoffSuggestions.length) {
            deferred = decision.deferAskUserToFanIn ? "ask_user" : "delegate";
            finalContent += decision.deferAskUserToFanIn
              ? "\n待收口汇总确认：" + effectiveQuestion
              : "\n待汇总建议：" + decision.deferredHandoffSuggestions.map((h) => h.botId + " " + h.task).join("；");
          }
          effectiveAction = decision.effectiveAction;
          candidateHandoffs = candidateHandoffs.filter((h) => decision.approvedHandoffs.some((a) => a.botId === h.botId));
        } else if (decision.effectiveAction !== initialAction) {
          this.shadowMetrics.actionDifferences++;
        }
      }
      let capabilityDeniedAction = false;
      if (!delegateCapGate.allowed && (candidateHandoffs.length > 0 || effectiveAction === "delegate")) {
        capabilityDeniedAction = true;
        downgradedReason = "capability_denied";
        for (const h of candidateHandoffs) {
          droppedTargets.push({ botId: h.botId, reason: "capability_denied" });
        }
        candidateHandoffs = [];
        if (effectiveAction === "delegate") effectiveAction = "reply";
        console.warn("[botgroup-capability-denied]", JSON.stringify({
          groupId: group.id,
          botId: resolved.bot.id,
          isLead: resolved.member.isLead,
          canWriteFiles: hasWriteFilesCapability(resolved.member.capabilities),
          capabilities: resolved.member.capabilities,
          capability: "orchestrate.delegate",
          statusCode: delegateCapGate.statusCode,
          source: actionSource,
        }));
      }
      if (!askUserCapGate.allowed && effectiveAction === "ask_user") {
        capabilityDeniedAction = true;
        downgradedReason = "capability_denied";
        effectiveAction = "reply";
        effectiveQuestion = undefined;
        effectiveAskUserOptions = undefined;
        console.warn("[botgroup-capability-denied]", JSON.stringify({
          groupId: group.id,
          botId: resolved.bot.id,
          isLead: resolved.member.isLead,
          canWriteFiles: hasWriteFilesCapability(resolved.member.capabilities),
          capabilities: resolved.member.capabilities,
          capability: "approval.request",
          statusCode: askUserCapGate.statusCode,
          source: actionSource,
        }));
      }
      if (turn.toolRejected && turn.toolRejection === "capability_denied") {
        capabilityDeniedAction = true;
        downgradedReason = "capability_denied";
      }
      if (turn.resourceScopeDenied) {
        // 越权写入（403）必须阻断交付状态机，严禁继续向下游交棒或发起拍板
        capabilityDeniedAction = true;
        downgradedReason = "capability_denied";
        for (const h of initialOutcome.candidateHandoffs) {
          if (!droppedTargets.some((d) => d.botId === h.botId && d.reason === "capability_denied")) {
            droppedTargets.push({ botId: h.botId, reason: "capability_denied" });
          }
        }
        for (const h of candidateHandoffs) {
          if (!droppedTargets.some((d) => d.botId === h.botId && d.reason === "capability_denied")) {
            droppedTargets.push({ botId: h.botId, reason: "capability_denied" });
          }
        }
        candidateHandoffs = [];
        effectiveAction = "reply";
        effectiveQuestion = undefined;
        effectiveAskUserOptions = undefined;
      }
      if (item.recoveryOnly || item.todo?.planOnly) {
        if (candidateHandoffs.length > 0) {
          const reason = item.recoveryOnly ? "recovery_only" : "plan_only";
          downgradedReason ??= reason;
          for (const h of candidateHandoffs) droppedTargets.push({ botId: h.botId, reason });
        }
        candidateHandoffs = [];
        if (effectiveAction === "delegate") effectiveAction = "reply";
      }
      const sealed = turn.toolAction?.action==="ask_user" ? turn.toolAction.sealed : undefined;
      const finalReview = turn.toolAction?.action==="ask_user" ? turn.toolAction.review : undefined;
      if (review?.latest || scope?.workId) {
        candidateHandoffs=[];
        if (!finalReview || !review?.work || !controlled ||
          !currentWork((await ledger.getTask(scope.taskId))!,review.latest!)) {
          effectiveAction="reply";
          effectiveQuestion=undefined;
          effectiveAskUserOptions=undefined;
        }
      }
      const validOnAllSettled =
        turn.toolAction?.action === "delegate"
        && turn.toolAction.onAllSettled
        && candidateHandoffs.length >= 2
        && !turnInterrupted
        && !deferred
        && !capabilityDeniedAction
        && !turn.resourceScopeDenied
          ? turn.toolAction.onAllSettled
          : undefined;
      // 先同步预留名额与校验 max_hops/ping_pong/波次防重，再落盘广播，彻底杜绝幽灵委派卡。
      let handoffReservation = candidateHandoffs.length > 0
        ? this.deliveryCoordinator.prepareHandoffs(
            group.id,
            primaryGeneration,
            candidateHandoffs.map((h) => ({
              fromBotId: resolved.bot.id,
              fromName: resolved.bot.name,
              fromHandle: resolved.member.handle,
              targetBotId: h.botId,
              task: h.task,
              parentHop: primaryEffectiveHop,
              sourceItems: primarySourceItems,
            })),
            validOnAllSettled,
          )
        : undefined;
      const acceptedTargets = new Set(
        (handoffReservation?.accepted ?? []).map((item) => item.targetBotId),
      );
      if (handoffReservation) {
        const skippedSet = new Set(handoffReservation.skippedDuplicateTargets);
        for (const botId of handoffReservation.skippedDuplicateTargets) {
          droppedTargets.push({ botId, reason: "duplicate_wave_target" });
        }
        if (handoffReservation.blockedReason) {
          downgradedReason ??= handoffReservation.blockedReason;
          for (const h of candidateHandoffs) {
            if (!acceptedTargets.has(h.botId) && !skippedSet.has(h.botId)) {
              droppedTargets.push({ botId: h.botId, reason: handoffReservation.blockedReason });
            }
          }
        } else if (handoffReservation.skippedDuplicateTargets.length > 0 && acceptedTargets.size === 0) {
          downgradedReason ??= "duplicate_wave_target";
        }
      }
      let validHandoffs = candidateHandoffs.filter((h) => acceptedTargets.has(h.botId));

      if (isTurnCancelled()) {
        if (handoffReservation) {
          this.deliveryCoordinator.rollbackPreparedHandoffs(handoffReservation);
        }
        return;
      }

      let createdDispatchIntentIds: string[] = [];
      let dispatchCommittedToLedger = false;
      const cancelPreparedDispatchIntents = async (recordCurrentOutcome: boolean) => {
        if (!dispatchCommittedToLedger || !ledger || !scope || createdDispatchIntentIds.length === 0) return;
        const createdSet = new Set(createdDispatchIntentIds);
        await ledger.update(scope.taskId, undefined, (t) => {
          const affectedWaveKeys = new Set<string>();
          for (const i of t.intents) {
            if (createdSet.has(i.intentId) && i.status === "prepared") {
              i.status = "cancelled";
              i.updatedAt = new Date().toISOString();
              affectedWaveKeys.add(i.waveKey);
            }
          }
          // 新波次的全部意图已取消且无任何分支结果时，同步置 settled，避免永久停留在 waiting 僵尸 running。
          for (const waveKey of affectedWaveKeys) {
            const wave = t.waves[waveKey];
            if (!wave || wave.synthesisState === "settled") continue;
            const waveIntents = t.intents.filter((i) => i.waveKey === waveKey);
            if (
              waveIntents.length > 0
              && waveIntents.every((i) => i.status === "cancelled")
              && Object.keys(wave.branchResults).length === 0
            ) {
              wave.synthesisState = "settled";
            }
          }
          settle(t);
        }).catch(() => undefined);
        if (recordCurrentOutcome) {
          await outcome("failed").catch(() => undefined);
        }
      };

      let ledgerFullDispatchPaused = false;
      let ledgerFullReason: string | undefined;
      if (ledger && scope && delivery && handoffReservation?.accepted.length) {
        try {
          if (isTurnCancelled() || !turn.turnId) {
            throw new Error("派单回合已失效");
          }
          const created = await ledger.recordDispatchIntentsAtomic(
            scope.taskId,
            turn.turnId,
            handoffReservation.accepted.map((h) => h.targetBotId),
            primaryEffectiveHop + 1,
            ctx.targetBotId,
            { waveKey: scope.waveKey, revision: delivery.w.revision },
            handoffReservation.onAllSettled,
            turn.toolAction?.action==="delegate" ? turn.toolAction.receiptId : undefined,
          );
          if (created.staleAsk) await this.dismissAskUser(group.id,created.staleAsk,"superseded").catch(()=>console.warn("[botgroup] 旧卡投影待核对"));
          createdDispatchIntentIds = created.intents.map((i) => i.intentId);
          dispatchCommittedToLedger = true;
          for (const h of handoffReservation.accepted) h.scope = created.scope;
        } catch (error) {
          this.deliveryCoordinator.rollbackPreparedHandoffs(handoffReservation);
          if (error instanceof BotGroupValidationError && error.code === "botgroup_ledger_full") {
            // 台账容量已满时严禁吞掉成员已生成的正式回复（如汇总终审报告）：
            // 回滚未落盘的下一跳派单，保留正文发出并在文末附带明确暂停提示。
            ledgerFullDispatchPaused = true;
            ledgerFullReason = error.message;
            handoffReservation = undefined;
            validHandoffs = [];
          } else {
            throw error;
          }
        }
      }

      const synthesisDelegateUnapproved =
        Boolean(scope && delivery && isSynthesisTurn && !item.recoveryOnly)
        && hadDelegateIntent
        && !turnInterrupted
        && validHandoffs.length === 0
        && !ledgerFullDispatchPaused;
      const shouldRecordActionArbitration =
        capabilityDeniedAction
        || (turnInterrupted && Boolean(turn.toolAction))
        || (!deferred && (droppedTargets.length > 0 || (Boolean(downgradedReason) && hadDelegateIntent)));
      const actionArbitrationMeta = shouldRecordActionArbitration
        ? {
            source: actionSource,
            ...(turnInterrupted && turn.toolAction
              ? { downgradedReason: "interrupted" }
              : downgradedReason
                ? { downgradedReason }
                : {}),
            ...(parallelFollowupState ? { parallelFollowupState } : {}),
            ...(droppedTargets.length > 0 ? { droppedTargets } : {}),
            ...(validHandoffs.length > 0 ? { approvedBotIds: validHandoffs.map((h) => h.botId) } : {}),
          }
        : undefined;
      // 对忙碌且支持 steer 的交棒目标在消息落盘前尝试实时追加，以便将实际投递态原生写入 meta。
      const handoffSteeredBotIds: string[] = [];
      const handoffSteeredTargets: Array<{ botId: string; sessionId: string }> = [];
      const handoffBusyDeferredBotIds: string[] = [];
      const handoffSteerFallbackBotIds: string[] = [];
      const steeredBotIdSet = new Set<string>();
      if (handoffReservation && handoffReservation.accepted.length > 0) {
        const busyBotIds = this.collectActiveGroupBotIds(group.id);
        for (const item of handoffReservation.accepted) {
          if (!busyBotIds.has(item.targetBotId)) continue;
          // 新波次是独立执行，不能把它注入另一波次正在运行的会话。
          if (scope) { handoffBusyDeferredBotIds.push(item.targetBotId); continue; }
          const steerPromptText = `[群内 ${resolved.bot.name} 中途追加协作任务]\n${item.task || "请查看群内最新协作消息并一并处理。"}`;
          const steerRes = await this.trySteerActiveBot({
            groupId: group.id,
            targetBotId: item.targetBotId,
            bot: botsById.get(item.targetBotId),
            prompt: steerPromptText,
          });
          if (steerRes.status === "steered") {
            handoffSteeredBotIds.push(item.targetBotId);
            handoffSteeredTargets.push({ botId: item.targetBotId, sessionId: steerRes.sessionId });
            steeredBotIdSet.add(item.targetBotId);
          } else if (steerRes.status === "unsupported") {
            handoffBusyDeferredBotIds.push(item.targetBotId);
          } else {
            handoffBusyDeferredBotIds.push(item.targetBotId);
            handoffSteerFallbackBotIds.push(item.targetBotId);
          }
        }
      }

      const deferAskUserToFanIn =
        effectiveAction === "ask_user"
        && this.deliveryCoordinator.shouldDeferAskUserToFanIn(
          group.id,
          primaryGeneration,
          resolved.bot.id,
          primaryEffectiveHop,
          primarySourceItems,
        );
      let messageContent = finalContent;
      if (
        deferAskUserToFanIn
        && effectiveQuestion
        && !messageContent.includes(effectiveQuestion.slice(0, 24))
      ) {
        // 并行专家的待拍板点保留进正文供 Fan-in Lead 统一汇总，避免丢失信息也避免公屏弹出多张冲突拍板卡。
        messageContent = `${messageContent}\n\n> 待收口汇总确认：${effectiveQuestion}`;
      }
      if (ledgerFullDispatchPaused) {
        const pauseHint = ledgerFullReason || "任务台账容量已满，请新起一条消息继续";
        messageContent = `${messageContent}\n\n> ⚠️ ${pauseHint}（本轮回复已保留，后续自动交棒已暂停）。`;
      }

      const responseSourceMessageSeqs = [
        ...new Set([
          ...sourceMessageSeqs,
          ...(turn.sourceMessageSeqs ?? []),
        ]),
      ];
      const meta: Record<string, unknown> = {
        liveTurnId: turn.turnId,
        ...(scope ? {taskId:scope.taskId,waveKey:scope.waveKey}:{}),
        autonomousHop: effectiveHop,
        ...(repairAudit ? { actionRepair: repairAudit } : {}),
        ...(actionArbitrationMeta ? { actionArbitration: actionArbitrationMeta } : {}),
        ...(turn.turnMetrics ? turn.turnMetrics : {}),
        reusedSession: Boolean(turn.reusedSession),
      };
      if (responseSourceMessageSeqs.length > 0) {
        meta.sourceMessageSeqs = responseSourceMessageSeqs;
      }
      if (isSynthesisTurn) {
        meta.synthesis = true;
      }
      if (ledgerFullDispatchPaused) {
        meta.dispatchPausedReason = "botgroup_ledger_full";
        if (ledgerFullReason) meta.dispatchPausedDetail = ledgerFullReason;
      }
      if (turnInterrupted) {
        meta.interrupted = true;
        if (turn.terminalStatus) meta.terminalStatus = turn.terminalStatus;
        if (turn.failureReason) meta.failureReason = turn.failureReason;
      }
      if (turn.turnLimitRecovered) {
        meta.turnLimitRecovered = true;
      }
      if (selfContinueCount > 0) {
        meta.selfContinueCount = selfContinueCount;
      }
      if (selfContinueBreaker) {
        meta.selfContinueBreaker = selfContinueBreaker;
      }
      if (actionParseError) {
        meta.actionParseError = actionParseError;
      }
      if (turn.toolRejected) {
        meta.toolRejected = true;
        if (turn.toolRejection) meta.toolRejection = turn.toolRejection;
      }
      if (validHandoffs.length > 0) {
        meta.handoffs = validHandoffs;
        if (autoOrchestrated) {
          meta.autoOrchestrated = true;
        }
      }
      if (handoffSteeredBotIds.length > 0) {
        meta.steeredBotIds = handoffSteeredBotIds;
      }
      if (handoffBusyDeferredBotIds.length > 0) {
        meta.busyDeferredBotIds = handoffBusyDeferredBotIds;
      }
      if (handoffSteerFallbackBotIds.length > 0) {
        meta.steerFallbackBotIds = handoffSteerFallbackBotIds;
      }
      if (effectiveAction === "ask_user" && !deferAskUserToFanIn) {
        if (finalReview) meta.review={...finalReview,purpose:"final",enabled:!!sealed?.some(o=>o.to),options:sealed??[]};
        meta.askUser = true;
        meta.askUserStatus = "pending";
        if (effectiveQuestion) meta.askUserQuestion = effectiveQuestion;
        if (effectiveAskUserOptions && effectiveAskUserOptions.length > 0) {
          meta.askUserOptions = effectiveAskUserOptions;
        }
        if (autoAskUserRecovered) {
          meta.autoOrchestrated = true;
        }
      }
      const limitedToolCalls = claimedToolCalls.slice(0, 20);
      const baseTrace = acceptedRecalled?.trace;
      if (
        (baseTrace &&
          (baseTrace.recalledEntries.length > 0 ||
            baseTrace.repoMapIncluded ||
            baseTrace.pauseRequired ||
            limitedToolCalls.length > 0)) ||
        limitedToolCalls.length > 0
      ) {
        meta.memoryTrace = baseTrace
          ? {
              ...baseTrace,
              delivery: deliveryAccepted ? "accepted" : (baseTrace.delivery ?? "failed"),
              ...(limitedToolCalls.length > 0 ? { toolCalls: limitedToolCalls } : {}),
            }
          : {
              schemaVersion: 2,
              mode: this.memoryBridge?.mode() ?? "fallback",
              repoMapIncluded: false,
              estimatedTokens: 0,
              estimator: MEMORY_TOKEN_ESTIMATOR_ID,
              budgetUsed: 0,
              budgetUnit: "chars",
              candidateCount: 0,
              omittedCounts: {
                budget: 0,
                duplicate: 0,
                stale: 0,
                superseded: 0,
                inapplicable: 0,
              },
              delivery: deliveryAccepted ? "accepted" : "unknown",
              latencyMs: 0,
              recalledEntries: [],
              toolCalls: limitedToolCalls,
            };
      }
      if (turn.usage) {
        meta.usage = turn.usage;
      }

      if (isTurnCancelled()) {
        if (handoffReservation) {
          this.deliveryCoordinator.rollbackPreparedHandoffs(handoffReservation);
        }
        await cancelPreparedDispatchIntents(true);
        return;
      }

      if (turn.gitChanges) {
        meta.gitChanges = turn.gitChanges;
      }
      if (turn.resourceScopeDenied) {
        meta.resourceScopeDenied = turn.resourceScopeDenied;
      }
      if (turn.plan) {
        meta.plan = turn.plan;
      }

      const resolvedSenderModel = turn.effectiveModel || resolved.bot.model || resolved.bot.provider;
      const resolvedSenderReasoningEffort =
        turn.effectiveReasoningEffort
        ?? resolveBotEffectiveReasoningEffort({
          botEffort: resolved.bot.reasoningEffort,
          provider: resolved.bot.provider,
          model: resolvedSenderModel,
          providerConfigId: resolved.bot.providerConfigId,
        });

      // 协作群办公成品 1500ms 有界同步采集（热路径仅 stat + SHA-256 + 索引登记，严禁同步转图）。
      const shouldCollectGroupDeliverables =
        !turnInterrupted
        && !turn.resourceScopeDenied
        && Boolean(this.collectTurnDeliverables);
      const boundedGroupDeliverables = shouldCollectGroupDeliverables
        ? await collectDeliverablesBounded({
            collector: () =>
              this.collectTurnDeliverables!({
                groupId: group.id,
                botId: resolved.bot.id,
                botName: resolved.bot.name,
                workspaceDir: effectiveWorkspace,
                startedAtMs: turnStartedAtMs,
                turnKey: `group:${group.id}:${turn.turnId || turnStartedAtMs}`,
              }),
          })
        : undefined;
      if (boundedGroupDeliverables && boundedGroupDeliverables.deliverables.length > 0) {
        meta.deliverables = boundedGroupDeliverables.deliverables;
        if (boundedGroupDeliverables.truncated) {
          meta.deliverablesTruncated = true;
        }
      }

      let botMessage: BotGroupMessage;
      let reviewCardConflict: { reason: string; message: string } | undefined;
      try {
        botMessage = await this.appendAndBroadcastMessage(group.id, {
          beforeAppend: finalReview && meta.askUser && controlled ? async msg=>{
            // 发卡前重读最新群配置，防止预检到落盘之间发生撤权、停用成员或关闭自主协作。
            const freshGroup = await this.store.getGroup(group.id);
            checkReview(freshGroup && freshGroup.enabled, "policy_changed", 409, undefined, { groupId: group.id, askSeq: msg.seq });
            await ledger.update(scope.taskId,undefined,t=>{
              const work=currentWork(t,review!.latest!);
              checkReview(work && t.status==="running","revision_mismatch",409,undefined,{groupId:group.id,askSeq:msg.seq});
              retainOwnerReply(work);
              checkReview(!work.ask,"ask_superseded",409,undefined,{groupId:group.id,askSeq:msg.seq});
              const directTarget=sealed?.find(o=>o.to)?.to;
              work.ask={id:msg.id,seq:msg.seq,stamp:policyStamp(freshGroup,work.owner,directTarget),options:sealed??[]};
              for(const option of sealed??[]) if(option.to) {
                checkReview(!msg.meta?.deliverables?.length,"deliverables_conflict",409,undefined,{groupId:group.id,askSeq:msg.seq});
                verifyTarget(t,work,freshGroup,option);
              }
              t.resultMessageSeqs.push(msg.seq);
              t.pendingAskSeqs.push(msg.seq);
            },true);
          } : undefined,
          senderType: "bot",
          senderBotId: resolved.bot.id,
          senderName: resolved.bot.name,
          ...(resolved.member.isLead ? { senderIsLead: true } : {}),
          senderModel: resolvedSenderModel,
          ...(resolvedSenderReasoningEffort ? { senderReasoningEffort: resolvedSenderReasoningEffort } : {}),
          senderAvatar: resolved.bot.avatar,
          kind: "chat",
          mentions: validHandoffs.map((h) => h.handle),
          content: messageContent,
          meta,
        });
      } catch (appendError) {
        if (
          finalReview
          && appendError instanceof BotGroupValidationError
          && appendError.code === "botgroup_review_conflict"
          && appendError.statusCode < 500
        ) {
          // 动态复验冲突（如撤权、停用、版本变化或原作者限制）时，保留本轮审查结论正文与恢复入口，禁止落盘为 waiting_user 或丢正文。
          // 防御性清理可能遗留的 handoffReservation 与 handoffs 元数据，杜绝后续误提交。
          if (handoffReservation) {
            this.deliveryCoordinator.rollbackPreparedHandoffs(handoffReservation);
            handoffReservation = undefined;
          }
          validHandoffs.length = 0;
          const reason = typeof appendError.details?.reason === "string"
            ? appendError.details.reason
            : "policy_changed";
          reviewCardConflict = { reason, message: appendError.message };
          delete meta.askUser;
          delete meta.askUserStatus;
          delete meta.askUserQuestion;
          delete meta.askUserOptions;
          delete meta.review;
          delete meta.handoffs;
          meta.reviewConflict = reviewCardConflict;
          effectiveAction = "reply";
          messageContent = `${messageContent}\n\n> 终审卡片未能发出：${reviewCardConflict.message}。本轮结论已保留，请核对权限或使用普通 botgroup_delegate（省略 handoffs[].review）继续流转。`;
          botMessage = await this.appendAndBroadcastMessage(group.id, {
            senderType: "bot",
            senderBotId: resolved.bot.id,
            senderName: resolved.bot.name,
            ...(resolved.member.isLead ? { senderIsLead: true } : {}),
            senderModel: resolvedSenderModel,
            ...(resolvedSenderReasoningEffort ? { senderReasoningEffort: resolvedSenderReasoningEffort } : {}),
            senderAvatar: resolved.bot.avatar,
            kind: "chat",
            mentions: [],
            content: messageContent,
            meta,
          });
        } else {
          if (handoffReservation) {
            this.deliveryCoordinator.rollbackPreparedHandoffs(handoffReservation);
          }
          await cancelPreparedDispatchIntents(false);
          throw appendError;
        }
      }

      // 严格原子时序：正式 message 已广播后，再取消挂起 live_delta timer、清流并清 live。
      if (turn.turnId) {
        this.finishLiveTurnAfterMessage(group.id, turn.turnId);
        liveTurnSettled = true;
      }

      // 含直达交棒选项的拍板卡跳过异步 deliverables 回填，防止超时回填触发点击 409。
      const hasDirectReviewOption = Boolean(finalReview && sealed?.some((o) => o.to));
      if (!hasDirectReviewOption && boundedGroupDeliverables?.timedOut && boundedGroupDeliverables.pendingPromise) {
        void boundedGroupDeliverables.pendingPromise
          .then(async (asyncResult) => {
            if (asyncResult.deliverables.length === 0) return;
            const patch: Record<string, unknown> = {
              deliverables: asyncResult.deliverables,
              ...(asyncResult.truncated ? { deliverablesTruncated: true } : {}),
            };
            const patched = await this.store.patchMessageMeta(group.id, botMessage.id, patch);
            if (patched) {
              this.broadcast(group.id, {
                type: "message",
                groupId: group.id,
                seq: botMessage.seq,
                payload: {
                  ...botMessage,
                  meta: { ...(botMessage.meta ?? {}), ...patch },
                },
                at: this.now().toISOString(),
              });
            }
          })
          .catch(() => undefined);
      }

      if (!turnInterrupted && !turn.resourceScopeDenied) {
        this.recentWorkMemory.recordCompleted({
          groupId: group.id,
          botId: resolved.bot.id,
          botName: resolved.bot.name,
          resultSeq: botMessage.seq,
          taskSummary: recentWorkTaskSummary,
          replyText: messageContent,
        });
      }

      if (this.onBotTurnCompleted && !shouldCollectGroupDeliverables) {
        try {
          this.onBotTurnCompleted({
            groupId: group.id,
            botName: resolved.bot.name,
            workspaceDir: effectiveWorkspace,
            startedAtMs: turnStartedAtMs,
          });
        } catch {
          // 产物扫描回调异常不影响群消息主流程。
        }
      }

      if (ledger && scope && delivery) {
        try {
          await ledger.update(scope.taskId, undefined, (t) => {
            const w = t.waves[scope.waveKey]!;
            // 公屏消息已落盘广播，此处不再因晚到取消信号中止绑定与入队，防止制造幽灵委派卡。
            if (t.status !== "running" || (evidence && w.revision !== evidence.revision)) {
              throw new Error("任务状态已变化");
            }
            if (!turnInterrupted && !deferred && !validHandoffs.length) {
              const reason = handoffReservation?.blockedReason ?? downgradedReason;
              if (isLimitAttention(reason)) t.attentionReason = reason === "ping_pong" ? "pingpong_limit" : "max_hops";
            }
            if (deferred) w.suggestions.push({ id: delivery.intentId, kind: deferred, sourceSeq: botMessage.seq });
            if (evidence && !turnInterrupted && !synthesisDelegateUnapproved && !turn.resourceScopeDenied) {
              w.evidence = { ...evidence, turnId: turn.turnId!, completedAtSeq: botMessage.seq };
              for (const suggestion of w.suggestions) suggestion.handledAtSeq = botMessage.seq;
            }
            for (const i of t.intents) {
              if (i.sourceTurnId === turn.turnId && i.status === "prepared") {
                i.sourceMessageSeq = botMessage.seq;
                if (!w.dispatchedTargets.includes(i.targetBotId)) {
                  w.dispatchedTargets.push(i.targetBotId);
                }
              }
            }
            if (turn.resourceScopeDenied) {
              // 同步原子结案当前批次全部意图为 failed 并置任务 needs_attention，防止合并批出现孤儿 dispatched
              for (const entry of activeDeliveries) {
                const deniedIntent = t.intents.find((i) => i.intentId === entry.delivery.intentId);
                if (!deniedIntent || !inFlight(deniedIntent)) continue;
                deniedIntent.status = "failed";
                deniedIntent.resultMessageSeq = botMessage.seq;
                deniedIntent.updatedAt = new Date().toISOString();
                const entryWave = t.waves[entry.scope.waveKey];
                if (deniedIntent.delivery === "synthesis") {
                  if (entryWave) {
                    entryWave.synthesisResultSeq = botMessage.seq;
                    entryWave.synthesisState = "attention";
                  }
                } else if (entryWave) {
                  entryWave.branchResults[ctx.targetBotId] = {
                    botId: ctx.targetBotId,
                    intentId: entry.delivery.intentId,
                    status: "failed",
                    resultSeq: botMessage.seq,
                  };
                  entryWave.revision++;
                }
              }
              t.status = "needs_attention";
              t.attentionReason = "capability_denied";
              if (!t.resultMessageSeqs.includes(botMessage.seq)) t.resultMessageSeqs.push(botMessage.seq);
            }
            if (synthesisDelegateUnapproved) {
              // 同步结案本轮汇总意图，杜绝永久停留在 dispatched（inFlight）孤儿态。
              const synthesisIntent = t.intents.find((i) => i.intentId === delivery.intentId);
              if (synthesisIntent && inFlight(synthesisIntent)) {
                synthesisIntent.status = "failed";
                synthesisIntent.resultMessageSeq = botMessage.seq;
                synthesisIntent.updatedAt = new Date().toISOString();
              }
              w.synthesisResultSeq = botMessage.seq;
              w.synthesisState = "attention";
              t.status = "needs_attention";
              t.attentionReason = downgradedReason ?? "delegate_dropped";
              if (!t.resultMessageSeqs.includes(botMessage.seq)) t.resultMessageSeqs.push(botMessage.seq);
            }
            if (reviewCardConflict) {
              // 保留本轮已完成的审查意图与正文结果，显式置 needs_attention（禁止标为 waiting_user）。
              const finishedIntent = t.intents.find((i) => i.intentId === delivery.intentId);
              if (finishedIntent && inFlight(finishedIntent)) {
                finishedIntent.status = "completed";
                finishedIntent.resultMessageSeq = botMessage.seq;
                finishedIntent.updatedAt = new Date().toISOString();
                if (finishedIntent.delivery === "synthesis") {
                  w.synthesisResultSeq = botMessage.seq;
                  w.synthesisState = "attention";
                } else {
                  w.branchResults[ctx.targetBotId] = {
                    botId: ctx.targetBotId,
                    intentId: delivery.intentId,
                    status: "completed",
                    resultSeq: botMessage.seq,
                  };
                  w.revision++;
                }
              }
              t.status = "needs_attention";
              t.attentionReason = reviewCardConflict.message;
              if (!t.resultMessageSeqs.includes(botMessage.seq)) t.resultMessageSeqs.push(botMessage.seq);
            }
            if (ledgerFullDispatchPaused && !turn.resourceScopeDenied && !synthesisDelegateUnapproved && !reviewCardConflict) {
              // 公屏正文已广播，但下一跳自动派单因台账容量已满暂停：
              // 显式结案当前意图为 completed、汇总波次为 settled（保留正文结果不重跑汇总），
              // 并置任务 needs_attention（attentionReason="botgroup_ledger_full"），
              // 防止无其他在途意图时被 settle(t) 误标为 completed 或误发 autoCallback 成功回传。
              const pausedIntent = t.intents.find((i) => i.intentId === delivery.intentId);
              if (pausedIntent && inFlight(pausedIntent)) {
                pausedIntent.status = "completed";
                pausedIntent.resultMessageSeq = botMessage.seq;
                pausedIntent.updatedAt = new Date().toISOString();
                if (pausedIntent.delivery === "synthesis") {
                  w.synthesisResultSeq = botMessage.seq;
                  w.synthesisState = "settled";
                } else {
                  w.branchResults[ctx.targetBotId] = {
                    botId: ctx.targetBotId,
                    intentId: delivery.intentId,
                    status: "completed",
                    resultSeq: botMessage.seq,
                  };
                  w.revision++;
                }
              }
              t.status = "needs_attention";
              t.attentionReason = "botgroup_ledger_full";
              if (!t.resultMessageSeqs.includes(botMessage.seq)) t.resultMessageSeqs.push(botMessage.seq);
            }
          });
          if (!synthesisDelegateUnapproved && !turn.resourceScopeDenied && !ledgerFullDispatchPaused && !reviewCardConflict) {
            await outcome(
              turnInterrupted ? "failed" : "completed",
              botMessage.seq,
              meta.askUser === true,
            );
          }
        } catch (error) {
          if (handoffReservation) this.deliveryCoordinator.rollbackPreparedHandoffs(handoffReservation);
          if (
            ledgerFullDispatchPaused
            && error instanceof BotGroupValidationError
            && error.code === "botgroup_ledger_full"
          ) {
            // 公屏正文已成功广播；若 post-append 落账本身因台账逼近字节上限再遇 botgroup_ledger_full，
            // 仅告警并安全收口，严禁落入外层 catch 追加矛盾的幽灵 synthesis_failed 卡片。
            console.warn("[botgroup-ledger] 正文已发出，台账满容量结案写入跳过:", error.message);
          } else {
            throw error;
          }
        }
      }
      if (handoffReservation) {
        // 公屏消息已经成功落盘后，无论当前取消信号是否随后到达，都必须提交对应队列，避免出现“有交接卡但永远不执行”。
        this.deliveryCoordinator.commitPreparedHandoffs(
          handoffReservation,
          botMessage.seq,
          steeredBotIdSet.size > 0 ? steeredBotIdSet : undefined,
        );
      }
      if (handoffSteeredTargets.length > 0) {
        void this.recordSteeredSeq(group.id, handoffSteeredTargets, botMessage.seq).catch((error) => {
          console.warn(
            "[botgroup-steer] 记录实时交接序号失败:",
            error instanceof Error ? error.message : String(error),
          );
        });
      }

      // 汇报本轮发言结果给协作调度器（含同批合并及运行中跨链追加的全部未取消代次），用于并行分支收敛后触发 Fan-in 收口。
      for (const gen of ctx.getActiveGenerations()) {
        if (ctx.isCancelled(gen)) continue;
        const genItems = ctx.batch.filter((item) => item.generation === gen);
        const genHop = genItems.length > 0
          ? Math.max(...genItems.map((item) => item.hop))
          : 1;
        const genWaveIds = genItems
          .map((item) => item.parallelWaveId)
          .filter((w): w is string => Boolean(w));
        this.deliveryCoordinator.recordTurnOutcome(group.id, gen, resolved.bot.id, {
          responded: !turnInterrupted,
          failed: turnInterrupted,
          askedUser: effectiveAction === "ask_user" || deferred === "ask_user",
          delegatedTargets: gen === primaryGeneration ? validHandoffs.map((h) => h.botId) : [],
          hop: genHop,
          parallelWaveIds: genWaveIds,
        });
      }

      if (this.worklog) {
        const handoffHint = validHandoffs.length > 0
          ? `（交棒 ${validHandoffs.map((h) => h.name).join("、")}）`
          : "";
        void this.worklog.record(resolved.bot.id, {
          source: "group",
          sourceId: group.id,
          sourceTitle: group.name,
          summary: `${messageContent}${handoffHint}`,
          status: turnInterrupted ? "failed" : "completed",
          durationMs: Math.max(0, this.now().getTime() - turnStartedAtMs),
          model: resolved.bot.model || resolved.bot.provider,
        }).catch(() => undefined);
      }

      if (this.memoryBridge) {
        const turnPayload = {
          sourceType: "botgroup_turn" as const,
          botName: resolved.bot.name,
          userPrompt: ctx.batch.map((item) => item.task).join("\n"),
          summary: messageContent,
          sourceRef: `botgroup:${group.id}#${botMessage.seq}`,
          sessionKey: `${group.id}:${resolved.bot.id}`,
        };
        if (this.memoryBridge.recordTurnWithResult) {
          void this.memoryBridge
            .recordTurnWithResult(memoryScopeCtx, turnPayload, {
              turnId: botMessage.id,
              channel: "botgroup",
              groupId: group.id,
            })
            .then(async (captured) => {
              if (!captured) return;
              if (captured.capturedEntries.length > 0 || captured.pendingProposals.length > 0) {
                await this.store
                  .patchMessageMeta(group.id, botMessage.id, { memoryCapture: captured })
                  .catch((error) => {
                    console.warn(
                      "[botgroup-memory] 持久化消息 meta.memoryCapture 失败:",
                      error instanceof Error ? error.message : String(error),
                    );
                  });
              }
              this.broadcast(group.id, {
                type: "memory",
                groupId: group.id,
                payload: captured,
                at: this.now().toISOString(),
              });
            })
            .catch(() => undefined);
        } else {
          this.memoryBridge.recordTurnAsync(memoryScopeCtx, turnPayload);
        }
        if (canMemberWriteCode(resolved.member, group.capabilityPolicyMode) && projectInfo) {
          this.memoryBridge.syncRepoMapAsync(projectInfo.canonicalRepoRoot, "git_change");
        }
      }

      const hasVisibleDropNotice =
        !turnInterrupted
        && !deferred
        && (droppedTargets.length > 0 || (Boolean(downgradedReason) && hadDelegateIntent));
      const arbiterMaxHopsBlocked = Boolean(
        !turnInterrupted
        && !deferred
        && !handoffReservation?.blockedReason
        && downgradedReason === "hop_limit",
      );
      const arbiterMaxHopsLimit = arbiterMaxHopsBlocked
        ? (this.deliveryCoordinator.getChainMaxHops(group.id, primaryGeneration) ?? maxAutonomousHops)
        : undefined;
      const hasGuardBlockedNotice = Boolean(
        (handoffReservation?.blockedReason
          && handoffReservation.blockedReason !== "stale_generation"
          && handoffReservation.blockedDetail)
        || arbiterMaxHopsBlocked,
      );
      if (hasVisibleDropNotice || hasGuardBlockedNotice) {
        const droppedSummary = droppedTargets
          .map((item) => `${nameByBotId.get(item.botId) ?? item.botId}（${formatActionDropReasonZh(item.reason)}）`)
          .join("、");
        const guardBlockedReason = handoffReservation?.blockedReason && handoffReservation.blockedReason !== "stale_generation"
          ? handoffReservation.blockedReason
          : arbiterMaxHopsBlocked
            ? "max_hops"
            : undefined;
        const guardBlockedDetail = handoffReservation?.blockedDetail
          ?? (arbiterMaxHopsBlocked
            ? `本轮自主协作已达最大接力步数上限（${arbiterMaxHopsLimit} 步），已自动收敛暂停。`
            : undefined);
        let noticeText: string;
        if (hasGuardBlockedNotice && guardBlockedDetail) {
          noticeText = droppedSummary
            ? `${guardBlockedDetail} 未能投递：${droppedSummary}。如需继续，可直接回复你的指示。`
            : `${guardBlockedDetail} 如需继续，可直接回复你的指示。`;
        } else if (droppedSummary) {
          noticeText = validHandoffs.length > 0
            ? `本轮部分委派未能投递：${droppedSummary}。`
            : `本轮委派未能投递：${droppedSummary}。`;
        } else {
          noticeText = `本轮委派未能投递：${formatActionDropReasonZh(downgradedReason ?? "delegate_not_allowed")}。`;
        }
        const guardEventMsg = await this.appendAndBroadcastMessage(group.id, {
          senderType: "system",
          senderName: "群聊调度",
          kind: "stage_event",
          content: noticeText,
          meta: {
            ...(scope ? { taskId: scope.taskId, waveKey: scope.waveKey } : {}),
            turnId: turn.turnId,
            reason: downgradedReason ?? handoffReservation?.blockedReason ?? droppedTargets[0]?.reason ?? "delegate_dropped",
            ...(hasGuardBlockedNotice && guardBlockedReason ? { autonomousGuard: guardBlockedReason } : {}),
            ...(droppedTargets.length > 0 ? { rejectedTargets: droppedTargets } : {}),
            ...(validHandoffs.length > 0 ? { approvedBotIds: validHandoffs.map((h) => h.botId) } : {}),
          },
        });
        if (hasGuardBlockedNotice && (guardBlockedReason === "max_hops" || guardBlockedReason === "ping_pong")) {
          const pauseReason: BotGroupPauseReason = guardBlockedReason === "ping_pong" ? "pingpong_limit" : "hop_limit";
          const extCount = scope && ledger
            ? (await ledger.getTask(scope.taskId))?.pauseExtensionCount ?? 0
            : this.pauseExtensionCountByGroup.get(group.id) ?? 0;
          const canContinue = extCount < BOTGROUP_MAX_PAUSE_EXTENSIONS;
          const taskRootSeq = scope?.taskId ? Number(scope.taskId.split(":").at(-1)) : undefined;
          await this.setGroupPauseState(group.id, {
            reason: pauseReason,
            summary: canContinue
              ? (pauseReason === "pingpong_limit"
                ? "成员多轮讨论已达上限，确认方向后可点击继续"
                : "本轮协作已达自动推进上限，确认无误后可点击继续")
              : "已达连续顺延上限，请补充具体指令或 @指定成员 后继续",
            ...(Number.isSafeInteger(taskRootSeq) && (taskRootSeq ?? 0) > 0 ? { taskRootSeq } : {}),
            ...(scope?.taskId ? { taskId: scope.taskId } : {}),
            ...(scope?.waveKey ? { waveKey: scope.waveKey } : {}),
            sourceSeq: guardEventMsg.seq,
            extensionCount: extCount,
            canContinue,
          }).catch(() => undefined);
        }
      }
      // 规划/方案确认轮（plan_only）正常回复且无 ask_user、且群内无其他活跃成员时，写入 awaiting_confirmation 停摆态
      const isPlanOnlyConfirmation = !turnInterrupted
        && (item.todo?.planOnly || downgradedReason === "plan_only")
        && effectiveAction !== "ask_user"
        && validHandoffs.length === 0
        && !this.deliveryCoordinator.isGroupBusy(group.id);
      if (isPlanOnlyConfirmation) {
        const taskRootSeq = scope?.taskId ? Number(scope.taskId.split(":").at(-1)) : undefined;
        await this.setGroupPauseState(group.id, {
          reason: "awaiting_confirmation",
          summary: "方案已输出，确认后可点击继续推进",
          ...(Number.isSafeInteger(taskRootSeq) && (taskRootSeq ?? 0) > 0 ? { taskRootSeq } : {}),
          ...(scope?.taskId ? { taskId: scope.taskId } : {}),
          ...(scope?.waveKey ? { waveKey: scope.waveKey } : {}),
          sourceSeq: botMessage.seq,
          canContinue: true,
        }).catch(() => undefined);
      }
    } catch (error) {
      const failure = formatSessionWaitTimeoutError(error)
        || (error instanceof Error ? error.message : String(error));
      // 显式登记失败分支，避免 Fan-in 仍误以为“全部专家已齐备”。
      for (const gen of ctx.getActiveGenerations()) {
        if (ctx.isCancelled(gen)) continue;
        const genItems = ctx.batch.filter((item) => item.generation === gen);
        const genHop = genItems.length > 0
          ? Math.max(...genItems.map((item) => item.hop))
          : effectiveHop;
        this.deliveryCoordinator.recordTurnOutcome(group.id, gen, resolved.bot.id, {
          failed: true,
          hop: genHop,
          parallelWaveIds: genItems
            .map((item) => item.parallelWaveId)
            .filter((waveId): waveId is string => Boolean(waveId)),
        });
      }
      if (isTurnCancelled()) {
        if (shouldEmitInterruptedTerminal()) {
          await this.appendHandoffTerminalEvent({
            groupId: group.id,
            botId: resolved.bot.id,
            botName: resolved.bot.name,
            terminal: "interrupted",
            content: `${resolved.bot.name} 本轮交接已中断，未产出回复。`,
            sourceMessageSeqs,
            parallelWaveIds,
            failureReason: failure,
          }).catch(() => undefined);
        }
        return;
      }
      const isTurnLimitAbort = error instanceof GroupTurnLimitAbort;
      const isPreformattedAbort = error instanceof GroupFailoverAbort || isTurnLimitAbort;
      const formattedFailure = isPreformattedAbort
        ? failure
        : formatBotGroupUserFacingFailure(failure, resolved.bot.name);
      const rawFailureDetail = isTurnLimitAbort
        ? error.rawFailureDetail
        : (formattedFailure !== failure ? extractRawFailureDetail(failure) : undefined);
      if (this.worklog) {
        void this.worklog.record(resolved.bot.id, {
          source: "group",
          sourceId: group.id,
          sourceTitle: group.name,
          summary: `群内处理失败：${formattedFailure}`,
          status: "failed",
          durationMs: Math.max(0, this.now().getTime() - turnStartedAtMs),
          model: resolved.bot.model || resolved.bot.provider,
        }).catch(() => undefined);
      }
      const branches = item.isSynthesis && scope && delivery
        ? Object.values(delivery.w.branchResults).filter(b=>b.status==="completed") : undefined;
      const recovery = branches && scope ? {taskId:scope.taskId,waveKey:scope.waveKey,
        branchSeqs:branches.flatMap(b=>b.resultSeq ? [b.resultSeq] : [])} : undefined;
      const failureReason = recovery && failure !== "synthesis_branch_missing" ? "synthesis_failed" : failure;
      const normalizedFailure = formattedFailure.replace(/\s+/g, " ").trim();
      const failureDetail = failureReason === "synthesis_failed" && normalizedFailure && normalizedFailure !== "synthesis_failed"
        ? normalizedFailure.slice(0, 240)
        : undefined;
      const effectiveMetaFailureReason = isTurnLimitAbort
        ? "turn_limit_exceeded"
        : (failureReason === "synthesis_failed" ? "synthesis_failed" : (rawFailureDetail ? formattedFailure : failureReason));
      const failureMessage=await this.appendAndBroadcastMessage(group.id, {
        senderType: "system",
        senderName: "群聊调度",
        kind: "stage_event",
        content: branches
          ? (failureDetail
              ? `${branches.length} 位专家已完成任务，汇总暂未完成（${failureDetail}），执行结果已保留。`
              : `${branches.length} 位专家已完成任务，汇总暂未完成，执行结果已保留。`)
          : isPreformattedAbort
            ? formattedFailure
            : formattedFailure.startsWith(resolved.bot.name)
              ? formattedFailure
              : `${resolved.bot.name} 回复失败：${formattedFailure}`,
        meta: {
          botId: resolved.bot.id,
          ...(scope?{taskId:scope.taskId,waveKey:scope.waveKey}:{}),
          ...(recovery ? {synthesisRecovery:recovery} : {}),
          handoffTerminal: "failed",
          ...(error instanceof GroupFailoverAbort ? { failover: error.decision.failoverPayload } : {}),
          ...(isTurnLimitAbort
            ? {
                turnLimitAbort: error.decision.reason,
                ...(error.decision.irreversibleReasons?.length
                  ? { irreversibleReasons: error.decision.irreversibleReasons }
                  : {}),
              }
            : {}),
          ...(sourceMessageSeqs.length > 0 ? { sourceMessageSeqs } : {}),
          ...(parallelWaveIds.length > 0 ? { parallelWaveIds } : {}),
          failureReason: effectiveMetaFailureReason,
          ...(failureDetail ? { failureDetail } : {}),
          ...(rawFailureDetail ? { rawFailureDetail } : {}),
        },
      });
      if (scope && ledger && currentTurnId) await ledger.update(scope.taskId, undefined, (t) => {
        // 仅将当前失败回合自己创建的 prepared 意图标记为 uncertain，严禁连坐并发分支的合法意图。
        let marked = false;
        for (const i of t.intents) {
          if (i.sourceTurnId === currentTurnId && i.status === "prepared" && !i.sourceMessageSeq && i.delivery === "queue") {
            i.status = "uncertain";
            marked = true;
          }
        }
        if (marked) t.status = "needs_attention";
      });
      await outcome("failed",failureMessage.seq);
    } finally {
      if (!liveTurnSettled && activeLiveTurnId) {
        this.clearLiveTurn(group.id, activeLiveTurnId);
      }
      this.recentWorkMemory.endRun(group.id, recentWorkRunId);
      if (this.owners.get(ownerKey)?.signal===abortSignal) this.owners.delete(ownerKey);
      if (scope?.origin==="dispatch") void this.taskCallbacks.notifyTask(group.id,scope.taskId)
        .catch(()=>console.warn("[群回传] 待核对",group.id));
    }
  }

  private beginImplementerWindow(groupId: string): void {
    this.activeImplementerCountByGroup.set(
      groupId,
      (this.activeImplementerCountByGroup.get(groupId) ?? 0) + 1,
    );
    this.implementerEpochByGroup.set(groupId, (this.implementerEpochByGroup.get(groupId) ?? 0) + 1);
  }

  private endImplementerWindow(groupId: string): void {
    const next = Math.max(0, (this.activeImplementerCountByGroup.get(groupId) ?? 1) - 1);
    if (next === 0) this.activeImplementerCountByGroup.delete(groupId);
    else this.activeImplementerCountByGroup.set(groupId, next);
    this.implementerEpochByGroup.set(groupId, (this.implementerEpochByGroup.get(groupId) ?? 0) + 1);
  }

  private async runNonDevWriteGuard(input: {
    groupId: string;
    botId: string;
    botName: string;
    isLead: boolean;
    canWriteFiles: boolean;
    capabilities: readonly BotGroupCapability[];
    workspacePath: string;
    before: GitWriteSnapshot;
    hadDevAtStart: boolean;
    devEpochAtStart: number;
  }): Promise<void> {
    const hadConcurrentImplementer =
      input.hadDevAtStart
      || (this.activeImplementerCountByGroup.get(input.groupId) ?? 0) > 0
      || (this.implementerEpochByGroup.get(input.groupId) ?? 0) !== input.devEpochAtStart;

    const result = await inspectAndGuardUnauthorizedWrites({
      workspacePath: input.workspacePath,
      before: input.before,
      allowRevert: !hadConcurrentImplementer,
    });
    if (!result.detected) return;

    // 并发存在可改文件作业时，共享工作树的改动与 HEAD 推进无法归责给只读协作成员；仅记内部审计日志，不刷公屏误报。
    if (hadConcurrentImplementer) {
      console.warn(
        "[botgroup-write-guard]",
        JSON.stringify({
          groupId: input.groupId,
          botId: input.botId,
          isLead: input.isLead,
          canWriteFiles: input.canWriteFiles,
          capabilities: input.capabilities,
          hadConcurrentImplementer: true,
          reverted: result.reverted,
          unrevertedPaths: result.unrevertedPaths.slice(0, 20),
          headChanged: result.headChanged,
        }),
      );
      return;
    }

    const formatFiles = (paths: string[]) => {
      const shown = paths.slice(0, 6).map((p) => `\`${p}\``).join("、");
      return paths.length > 6 ? `${shown} 等 ${paths.length} 个文件` : shown;
    };

    const noticeParts: string[] = [];
    if (result.reverted && result.revertedPaths.length > 0) {
      noticeParts.push(
        `已拦截并自动回退只读协作成员「${input.botName}」对代码仓工作树的越权修改（${formatFiles(result.revertedPaths)}）。请给出修改要点并交由群内可改文件成员在工作树落地，交互稿或原型请写入独立交付目录。`,
      );
    }
    if (result.unrevertedPaths.length > 0) {
      noticeParts.push(
        `检测到只读协作成员「${input.botName}」回合期间对已有未提交文件进行了修改或未完全回退（${formatFiles(result.unrevertedPaths)}），请核对确认。`,
      );
    }
    if (result.headChanged) {
      noticeParts.push(`检测到代码仓提交指针（HEAD）在只读协作成员回合期间发生变化，请及时核查。`);
    }

    if (noticeParts.length === 0) return;
    await this.appendAndBroadcastMessage(input.groupId, {
      senderType: "system",
      senderName: "群聊调度",
      kind: "stage_event",
      content: noticeParts.join(" "),
      meta: {
        writeGuard: {
          botId: input.botId,
          isLead: input.isLead,
          canWriteFiles: input.canWriteFiles,
          capabilities: input.capabilities,
          reverted: result.reverted,
          hadConcurrentImplementer: false,
          revertedPaths: result.revertedPaths.slice(0, 20),
          unrevertedPaths: result.unrevertedPaths.slice(0, 20),
          headChanged: result.headChanged,
        },
      },
    });
  }

  private memberAbortKey(groupId: string, botId: string): string {
    return `${groupId}:${botId}`;
  }

  /** 提供模型分组预览使用的只读运行态，不改变协作群调度状态。 */
  isBotRunningForModelGroup(botId: string): boolean {
    const suffix = `:${botId}`;
    for (const binding of this.activeBindingsBySessionId.values()) {
      if (binding.botId === botId) return true;
    }
    for (const key of this.botTurnQueues.keys()) {
      if (key.endsWith(suffix)) return true;
    }
    for (const key of this.memberAbortControllers.keys()) {
      if (key.endsWith(suffix)) return true;
    }
    return false;
  }

  private findActiveSessionBinding(
    groupId: string,
    botId: string,
  ): (ActiveSessionBinding & { sessionId: string }) | undefined {
    for (const [sessionId, binding] of this.activeBindingsBySessionId.entries()) {
      if (binding.groupId === groupId && binding.botId === botId) {
        return { sessionId, ...binding };
      }
    }
    return undefined;
  }

  private collectActiveGroupBotIds(groupId: string): Set<string> {
    const active = this.deliveryCoordinator.getActiveBotIds(groupId);
    for (const binding of this.activeBindingsBySessionId.values()) {
      if (binding.groupId === groupId) {
        active.add(binding.botId);
      }
    }
    return active;
  }

  private canBotSteer(bot: TaskBotConfig | undefined): boolean {
    if (!bot || !this.sessions.steerSession) return false;
    const actions = providerCapabilitiesForSessionProvider(bot.provider).actions;
    return actions.steer && actions.midTurnInputMode !== "queue_default";
  }

  /** 群维度统一 steer 能力：既有原生 steer（如 Codex）或白名单 AGY 运行中原生追加。 */
  private canBotSteerInGroup(groupId: string, bot: TaskBotConfig | undefined): boolean {
    return this.canBotSteer(bot)
      || Boolean(bot && this.activeInputs.isMemberNativeAppendEnabled(groupId, bot.id, bot.provider));
  }

  private collectBusyBotSummaries(
    groupId: string,
    busyBotIds: ReadonlySet<string>,
    memberBotsById: ReadonlyMap<string, TaskBotConfig>,
  ): Map<string, BusyBotSummary> {
    const taskSummaries = this.deliveryCoordinator.getActiveBotTaskSummaries(groupId);
    const liveMap = this.liveActivitiesByGroup.get(groupId);
    const liveByBotId = new Map<string, BotGroupLiveMemberActivity>();
    if (liveMap) {
      for (const activity of liveMap.values()) {
        liveByBotId.set(activity.botId, activity);
      }
    }
    const result = new Map<string, BusyBotSummary>();
    for (const botId of busyBotIds) {
      const live = liveByBotId.get(botId);
      const rawSummary =
        taskSummaries.get(botId)
        || live?.preview
        || live?.label
        || "正在执行当前任务";
      const taskSummary = rawSummary.replace(/\s+/g, " ").trim().slice(0, 120) || "正在执行当前任务";
      result.set(botId, {
        taskSummary,
        canSteer: this.canBotSteerInGroup(groupId, memberBotsById.get(botId)),
      });
    }
    return result;
  }

  /** 对正在运行且支持 steer（或白名单 AGY 原生追加）的群成员会话尝试中途实时注入指令，失败或未运行则降级排队。 */
  private async trySteerActiveBot(input: {
    groupId: string;
    targetBotId: string;
    bot?: TaskBotConfig;
    prompt: string;
    attachments?: SessionAttachment[];
    activeTaskScope?: ActiveTurnTaskScope;
  }): Promise<{ status: "steered"; sessionId: string } | { status: "unsupported" | "fallback" }> {
    const bot = input.bot ?? (await this.taskBotStore.getBot(input.targetBotId));
    const supportsNativeSteer = this.canBotSteer(bot);
    const supportsAgyNativeAppend = Boolean(
      !supportsNativeSteer
      && bot
      && this.activeInputs.isMemberNativeAppendEnabled(input.groupId, bot.id, bot.provider),
    );
    if (!supportsNativeSteer && !supportsAgyNativeAppend) {
      return { status: "unsupported" };
    }

    const activeBinding = this.findActiveSessionBinding(input.groupId, input.targetBotId);
    const liveSession = activeBinding
      ? this.sessions.getSessionById(activeBinding.sessionId)
      : undefined;
    if (supportsAgyNativeAppend) {
      if (
        !activeBinding
        || !liveSession
        || liveSession.status !== "running"
        || !liveSession.activeTurnId?.trim()
      ) {
        return { status: "fallback" };
      }
      return this.activeInputs.steerViaActiveInput({
        groupId: input.groupId,
        targetBotId: input.targetBotId,
        sessionId: activeBinding.sessionId,
        expectedTurnId: liveSession.activeTurnId.trim(),
        taskScope: input.activeTaskScope,
        prompt: input.prompt,
        hasAttachments: Boolean(input.attachments && input.attachments.length > 0),
      });
    }

    if (
      activeBinding
      && liveSession
      && liveSession.status === "running"
      && Boolean(liveSession.activeTurnId)
      && this.sessions.steerSession
    ) {
      try {
        const result = await this.sessions.steerSession({
          sessionId: activeBinding.sessionId,
          prompt: input.prompt,
          ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
          deliveryMode: "steer",
        });
        if (result) {
          return { status: "steered", sessionId: activeBinding.sessionId };
        }
      } catch {
        // 恰逢任务刚结束或底层暂不可插话时，返回 fallback 交由调用方无感降级排队。
      }
    }
    return { status: "fallback" };
  }

  /** 记录已被实时 steer 消化的消息 seq，防止下轮 delta 续聊重复喂入同一条通知。 */
  private async recordSteeredSeq(
    groupId: string,
    steeredTargets: Array<{ botId: string; sessionId: string }>,
    seq: number,
  ): Promise<void> {
    for (const target of steeredTargets) {
      const binding = this.activeBindingsBySessionId.get(target.sessionId);
      if (binding && binding.groupId === groupId && binding.botId === target.botId) {
        binding.steeredSeqs = [...(binding.steeredSeqs ?? []), seq];
        binding.sourceMessageSeqs = [...new Set([...(binding.sourceMessageSeqs ?? []), seq])].slice(-24);
        const live = this.liveActivitiesByGroup.get(groupId)?.get(binding.activityKey);
        if (live) {
          live.sourceMessageSeqs = [...new Set([...(live.sourceMessageSeqs ?? []), seq])].slice(-24);
          live.updatedAt = this.nowIso();
          this.scheduleLiveBroadcast(groupId);
        }
      } else {
        const memberSessions = await this.store.getMemberSessions(groupId).catch(() => undefined);
        const saved = memberSessions?.[target.botId];
        if (saved && saved.sessionId === target.sessionId) {
          const merged = [...new Set([...(saved.steeredSeqs ?? []), seq])].slice(-24);
          await this.store.saveMemberSession(groupId, {
            ...saved,
            steeredSeqs: merged,
          }).catch(() => undefined);
        }
      }
    }
  }

  private resetMemberAbortSignal(groupId: string, botId: string): AbortSignal {
    const key = this.memberAbortKey(groupId, botId);
    const prev = this.memberAbortControllers.get(key);
    if (prev && !prev.signal.aborted) {
      prev.abort();
    }
    const next = new AbortController();
    this.memberAbortControllers.set(key, next);
    return next.signal;
  }

  private async abortActiveGroupSessionsWithBots(
    groupId: string,
    reason: "interrupt" | "reset_context" | "delete_group" | "forced_interrupt" | "service_destroy" = "interrupt",
  ): Promise<Set<string>> {
    const result = await this.interrupts.interrupt(groupId, { reason });
    return result.bots;
  }

  private async abortActiveGroupSessions(
    groupId: string,
    reason: "interrupt" | "reset_context" | "delete_group" | "forced_interrupt" | "service_destroy" = "interrupt",
  ): Promise<number> {
    const result = await this.interrupts.interrupt(groupId, { reason });
    return result.interrupted;
  }

  /**
   * 强制打断群协作并返回完整统计（向后兼容 interruptGroup 的数字返回值）：
   * - `ok` 严格等于 `timedOutCount === 0`；
   * - 超时会话不计入 `interrupted`，并在 `timedOutBotIds` 中显式列出。
   */
  async interruptGroupWithStats(
    groupId: string,
    options?: {
      botId?: string;
      resetSession?: boolean;
      reason?: "interrupt" | "reset_context" | "delete_group" | "forced_interrupt" | "service_destroy";
    },
  ): Promise<{ ok: boolean; interrupted: number; timedOutCount: number; timedOutBotIds: string[] }> {
    const id = assertValidGroupId(groupId);
    const targetBotId = options?.botId?.trim();
    if (!targetBotId) {
      this.interruptedChatGroups.add(id);
      this.pauseExtensionCountByGroup.delete(id);
    }
    // 立即同步标记停止代次并异步落盘撤销 recorded 追加，确保停止优先且不阻塞快速中断路径。
    const revokeActiveInputsPromise = this.activeInputs.revokeForStop(id, targetBotId);
    // 立即同步断开绑定、清理 liveStreams/live 并启动有界会话中断，不被磁盘台账/pauseState I/O 阻塞。
    const interruptPromise = this.interrupts.interrupt(id, {
      botId: targetBotId,
      reason: options?.reason ?? "interrupt",
    });
    if (this.initialized.has(id) && options?.reason !== "service_destroy") {
      await this.ledger(id).write((f) => {
        for (const t of Object.values(f.tasks)) {
          if (!targetBotId) {
            if (cancelRecord(t)) t.revision++;
          } else if (t.intents.some((i) => i.targetBotId === targetBotId && inFlight(i))) {
            t.status = "needs_attention";
            t.revision++;
            for (const i of t.intents) {
              if (i.targetBotId === targetBotId && inFlight(i)) {
                closeReceipts(t, "cancelled", i.intentId);
                i.status = "cancelled";
              }
            }
          }
        }
      });
    }
    if (!targetBotId) {
      await this.clearGroupPauseState(id).catch(() => undefined);
    }
    const result = await interruptPromise;
    await revokeActiveInputsPromise;
    if (targetBotId) {
      if (options?.resetSession !== false) {
        await this.store.clearMemberSessions(id, targetBotId).catch(() => undefined);
      }
    } else if (options?.resetSession) {
      // 即使成员当前处于空闲可续聊态，resetSession=true 也一并解绑全部成员会话，确保新模型立即生效。
      const boundMemberSessions = await this.store.getMemberSessions(id).catch(() => ({}));
      const allToReset = new Set<string>([
        ...result.bots,
        ...Object.keys(boundMemberSessions),
      ]);
      await Promise.all(
        [...allToReset].map((botId) => this.store.clearMemberSessions(id, botId).catch(() => undefined)),
      );
    }
    return {
      ok: result.ok,
      interrupted: result.interrupted,
      timedOutCount: result.timedOutCount,
      timedOutBotIds: result.timedOutBotIds,
    };
  }

  /**
   * 强制打断群协作：
   * - 传入 `options.botId` 时仅精确打断该成员（默认清理其续聊绑定以便下次开启新会话），不影响群内其他正在执行的队友；
   * - 不传 `botId` 时打断整群全部在途协作（`resetSession` 为 true 时一并清理被中止成员的续聊绑定）。
   */
  async interruptGroup(
    groupId: string,
    options?: {
      botId?: string;
      resetSession?: boolean;
      reason?: "interrupt" | "reset_context" | "delete_group" | "forced_interrupt" | "service_destroy";
    },
  ): Promise<number> {
    const stats = await this.interruptGroupWithStats(groupId, options);
    return stats.interrupted;
  }

  /** 同一个群的消息路由与发车按到达顺序串行化，防止并发发消息导致旧路由覆盖新代次。 */
  private async enqueueGroupSend<T>(groupId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.sendGroupQueues.get(groupId) ?? this.worktreeCleanups.get(groupId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.sendGroupQueues.set(groupId, next);
    try {
      return await next;
    } finally {
      if (this.sendGroupQueues.get(groupId) === next) {
        this.sendGroupQueues.delete(groupId);
      }
    }
  }

  /** 按 `${groupId}:${botId}` 串行执行同一成员在同群内的回合，保障原生会话续聊安全且不阻塞跨群并行。 */
  private async enqueueBotTurn<T>(sessionQueueKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.botTurnQueues.get(sessionQueueKey) ?? this.worktreeCleanups.get(sessionQueueKey.split(":")[0]) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.botTurnQueues.set(sessionQueueKey, next);
    try {
      return await next;
    } finally {
      if (this.botTurnQueues.get(sessionQueueKey) === next) {
        this.botTurnQueues.delete(sessionQueueKey);
      }
    }
  }

  /** 开启新话题：清空群内全部成员的持久化原生会话绑定，保留群聊历史，后续回复从轻装新会话开始。 */
  async resetGroupContext(groupId: string): Promise<{ ok: true }> {
    const id = assertValidGroupId(groupId);
    const group = await this.store.getGroup(id);
    if (!group) {
      throw new BotGroupValidationError(`研发群 ${id} 不存在`, "botgroup_not_found", 404);
    }
    if (resolveTaskIsolationMode(group)==="enforced") {
      await this.initializeLedger(id);
      await this.ledger(id).write(f=>{
        for(const t of Object.values(f.tasks)) if(cancelRecord(t)) { t.revision++; t.pendingAskSeqs=[]; }
      });
    }
    await this.abortActiveGroupSessions(id, "reset_context");
    await this.store.clearMemberSessions(id);
    this.pauseExtensionCountByGroup.delete(id);
    await this.clearGroupPauseState(id).catch(() => undefined);
    const clearedAsks = await this.store.clearPendingAsks(id, "context_reset", this.nowIso());
    if (clearedAsks.changes.length > 0) {
      this.broadcastAskUpdated(id, clearedAsks.changes, clearedAsks.pendingAsks);
    }
    await this.store.markManualReset(id, this.nowIso());
    let worktreeNote = "";
    if (group.workspaceMode !== "office_doc_only" && group.workspacePath?.trim() && (group.worktreeMode ?? "isolated") === "isolated") {
      const refreshed = await this.refreshWorktreeIfCleanImpl({
        groupId: id,
        repoWorkspacePath: group.workspacePath,
        worktreesRoot: this.store.worktreesDirForGroup(id),
      }).catch((): RefreshGroupWorktreeResult => ({ refreshed: false, reason: "reset_failed" }));
      if (refreshed.refreshed) {
        worktreeNote = refreshed.gitBranch
          ? ` 群隔离工作树（${refreshed.gitBranch}）已同步至主仓最新提交。`
          : " 群隔离工作树已同步至主仓最新提交。";
      } else if (refreshed.reason === "dirty_worktree" || refreshed.reason === "unmerged_commits") {
        worktreeNote = ` 群隔离工作树（${refreshed.gitBranch ?? `botgroup/${id}`}）仍有未合入改动，已保留现场。`;
      }
    }
    await this.appendAndBroadcastMessage(id, {
      senderType: "system",
      senderName: "群聊调度",
      kind: "stage_event",
      content: `已开启新话题，群成员上下文已重置。${worktreeNote}`,
      meta: { action: "reset_context" },
    });
    return { ok: true };
  }

  /**
   * 按严格三层防死锁顺序执行一次 Bot 回合：
   * 1. `${groupId}:${botId}` 会话锁（同群同成员串行续聊，跨群彻底并行）；
   * 2. 按规范物理目录的群归属写互斥锁（仅对研发/运维成员生效；同 groupId 共享放行，不同 groupId 按 FIFO 互斥）；
   * 3. 抓取 `captureGitWriteSnapshot`（写锁内、全局信号量前）-> 全局 `semaphore.acquire()`（默认 4）。
   */
  private async runBotTurn(
    input: RunBotTurnInput,
  ): Promise<{
    turnId?: string;
    sessionId: string;
    text: string;
    toolAction?: BotGroupAction;
    toolRejected?: boolean;
    toolRejection?: BotGroupActionToolRejection;
    toolRejectedOperation?: string;
    toolRejectedTargets?: Array<{ botId: string; reason: string }>;
    reusedSession?: boolean;
    cancelled?: boolean;
    plannedRestart?: boolean;
    sourceMessageSeqs?: number[];
    steeredSeqs?: number[];
    usage?: import("./botgroup-types.js").BotGroupMessageUsage;
    turnMetrics?: BotGroupTurnMetrics;
    effectiveModel?: string;
    effectiveReasoningEffort?: string;
    rebuildReason?: BotGroupSessionRebuildReason;
    rebuildDetail?: string;
    handoverCapsuleChars?: number;
    handoverCapsule?: BotGroupHandoverCapsule;
    gitChanges?: BotGroupGitChangesMeta;
    resourceScopeDenied?: {
      code: "capability_denied";
      statusCode: 403;
      violatedPaths: string[];
      committedViolatedPaths: string[];
      revertedPaths: string[];
      unrevertedPaths: string[];
      headChanged: boolean;
      reason: string | null;
    };
    terminalStatus?: string;
    failureReason?: string;
    turnLimitRecovered?: boolean;
    agyTurnUsage?: AgyTurnUsage;
    toolCallCount?: number;
    plan?: PlanSnapshot;
  }> {
    const isCancelled = () => Boolean(input.isCancelled?.() || input.abortSignal?.aborted);
    if (isCancelled()) {
      return { sessionId: "", text: "", cancelled: true };
    }
    const { group, resolved, stage } = input;
    const activityKey = `chat:${resolved.bot.id}:${randomUUID()}`;
    input.onActivityKey?.(activityKey);

    const queuedAt = this.nowIso();
    this.setLiveActivity(group.id, activityKey, {
      turnId: activityKey,
      groupId: group.id,
      botId: resolved.bot.id,
      botName: resolved.bot.name,
      ...(resolved.bot.avatar ? { botAvatar: resolved.bot.avatar } : {}),
      ...(resolved.member.isLead ? { isLead: true } : {}),
      model: resolved.bot.model || resolved.bot.provider,
      stage,
      status: "queued",
      label: "排队等待执行…",
      ...(input.sourceMessageSeqs ? { sourceMessageSeqs: input.sourceMessageSeqs } : {}),
      startedAt: queuedAt,
      updatedAt: queuedAt,
    });
    try {
      const sessionQueueKey = this.memberAbortKey(group.id, resolved.bot.id);
      return await this.enqueueBotTurn(sessionQueueKey, async () => {
        if (isCancelled()) {
          return { sessionId: "", text: "", cancelled: true };
        }

        const resolvedCaps = resolveMemberCapabilities(
          resolved.member,
          group.capabilityPolicyMode,
        );
        const scopeRepo = group.workspacePath ? path.basename(group.workspacePath) : path.basename(input.workspacePath);
        const scopeBranch = input.isCodeRepo && resolved.member.resourceScopes !== undefined
          ? (input.workspaceBranch ?? (await readWorkspaceGitAnchor(input.workspacePath)).workspaceBranch)
          : input.workspaceBranch;
        const preTurnScopeCheck = input.isCodeRepo && resolved.member.resourceScopes !== undefined
          ? evaluateMemberResourceScope(
              resolved.member.resourceScopes,
              { repo: scopeRepo, ...(scopeBranch ? { branch: scopeBranch } : {}) },
              { checkPathsOnlyWhenProvided: true },
            )
          : null;
        if (preTurnScopeCheck && !preTurnScopeCheck.allowed) {
          console.warn("[botgroup-resource-scope-denied]", JSON.stringify({
            groupId: group.id,
            botId: resolved.bot.id,
            isLead: resolved.member.isLead,
            canWriteFiles: hasWriteFilesCapability(resolved.member.capabilities),
            capabilities: resolved.member.capabilities,
            code: preTurnScopeCheck.code,
            statusCode: preTurnScopeCheck.statusCode,
            violatedTargets: preTurnScopeCheck.violatedTargets,
          }));
        }
        const scopeBlockedBeforeTurn = Boolean(
          preTurnScopeCheck && !preTurnScopeCheck.allowed,
        );
        const isImplementer =
          resolvedCaps.effectiveCapabilities.has("code.write") && !scopeBlockedBeforeTurn;
        let releaseWorkspaceLock: (() => void) | undefined;
        if (isImplementer) {
          try {
            releaseWorkspaceLock = await this.workspaceWriteLock.acquire({
              workspacePath: input.workspacePath,
              groupId: group.id,
              abortSignal: input.abortSignal,
            });
          } catch (error) {
            if (error instanceof WorkspaceWriteLockAbortedError || isCancelled()) {
              return { sessionId: "", text: "", cancelled: true };
            }
            throw error;
          }
        }

        try {
          if (isCancelled()) {
            return { sessionId: "", text: "", cancelled: true };
          }

          const shouldGuardWrites = Boolean(input.isCodeRepo && !isImplementer);
          let implementerSnapshotBefore: GitWriteSnapshot | null = null;
          let writeSnapshotBefore: GitWriteSnapshot | null = null;
          let devEpochAtStart = 0;
          let hadDevAtStart = false;
          let hadOtherImplementerAtStart = false;
          let implementerEpochAtStart = 0;

          if (isImplementer) {
            this.beginImplementerWindow(group.id);
            hadOtherImplementerAtStart = (this.activeImplementerCountByGroup.get(group.id) ?? 0) > 1;
            implementerEpochAtStart = this.implementerEpochByGroup.get(group.id) ?? 0;
            if (input.isCodeRepo) {
              implementerSnapshotBefore = await captureGitWriteSnapshot(input.workspacePath);
            }
          } else if (shouldGuardWrites) {
            devEpochAtStart = this.implementerEpochByGroup.get(group.id) ?? 0;
            hadDevAtStart = (this.activeImplementerCountByGroup.get(group.id) ?? 0) > 0;
            writeSnapshotBefore = await captureGitWriteSnapshot(input.workspacePath);
          }

          try {
            const { actionContext, buildFallbackPrompt } = input;
            const execute = (turnId?: string) => {
              const reminder = actionContext ? buildActionReminder({ ...actionContext, isParallelBranch: !!actionContext.wave && !actionContext.wave.isExplicitSynthesisTurn && actionContext.wave.participantBotIds.length > 1 }, turnId) + (actionContext.reviewReminder ?? "") : "";
              if (!reminder) return this.executeBotTurn(input, activityKey);
              return this.executeBotTurn({
                ...input, prompt: input.prompt + reminder,
                ...(buildFallbackPrompt ? { buildFallbackPrompt: async () => (await buildFallbackPrompt()) + reminder } : {}),
              }, activityKey);
            };
            // 并行回合仍允许创建可复用的 MCP 进程，本轮权限由策略校验。
            const turn = actionContext && input.actionToolsEnabled && this.botGroupActionToolPolicy
              ? await this.botGroupActionToolPolicy.run(actionContext, input.reuseSessionId, execute, input.abortSignal)
              : await execute();
            let gitChanges: BotGroupGitChangesMeta | undefined;
            let resourceScopeDenied: {
              code: "capability_denied";
              statusCode: 403;
              violatedPaths: string[];
              committedViolatedPaths: string[];
              revertedPaths: string[];
              unrevertedPaths: string[];
              headChanged: boolean;
              reason: string | null;
            } | undefined;
            if (isImplementer && input.isCodeRepo && !turn.cancelled && !isCancelled()) {
              if (resolved.member.resourceScopes !== undefined) {
                // 共享工作树存在其他并发研发时严禁自动回退，防止误删并行队友的合法改动。
                const hadConcurrentImplementerPeer =
                  hadOtherImplementerAtStart
                  || (this.activeImplementerCountByGroup.get(group.id) ?? 0) > 1
                  || (this.implementerEpochByGroup.get(group.id) ?? 0) !== implementerEpochAtStart;
                let scopeGuard: Awaited<ReturnType<typeof inspectAndGuardResourceScopeWrites>> | null = null;
                try {
                  scopeGuard = await inspectAndGuardResourceScopeWrites({
                    workspacePath: input.workspacePath,
                    before: implementerSnapshotBefore,
                    resourceScopes: resolved.member.resourceScopes,
                    repo: scopeRepo,
                    allowRevert: !hadConcurrentImplementerPeer,
                  });
                } catch (error) {
                  // 核验异常不得静默放行，按 fail-closed 记录审计告警并阻断交付
                  scopeGuard = {
                    detected: true,
                    code: "capability_denied",
                    statusCode: 403,
                    violatedPaths: [],
                    committedViolatedPaths: [],
                    revertedPaths: [],
                    unrevertedPaths: [],
                    headChanged: false,
                    reason: `resourceScopes 核验异常（${error instanceof Error ? error.message : String(error)}），拒绝静默放行。`,
                  };
                }
                if (scopeGuard?.detected) {
                  resourceScopeDenied = {
                    code: "capability_denied",
                    statusCode: 403,
                    violatedPaths: scopeGuard.violatedPaths.slice(0, 20),
                    committedViolatedPaths: scopeGuard.committedViolatedPaths.slice(0, 20),
                    revertedPaths: scopeGuard.revertedPaths.slice(0, 20),
                    unrevertedPaths: scopeGuard.unrevertedPaths.slice(0, 20),
                    headChanged: scopeGuard.headChanged,
                    reason: scopeGuard.reason,
                  };
                  console.warn("[botgroup-resource-scope-denied]", JSON.stringify({
                    groupId: group.id,
                    botId: resolved.bot.id,
                    isLead: resolved.member.isLead,
                    canWriteFiles: hasWriteFilesCapability(resolved.member.capabilities),
                    capabilities: resolved.member.capabilities,
                    code: scopeGuard.code,
                    statusCode: scopeGuard.statusCode,
                    hadConcurrentImplementerPeer,
                    headChanged: scopeGuard.headChanged,
                    violatedPaths: scopeGuard.violatedPaths.slice(0, 20),
                    committedViolatedPaths: scopeGuard.committedViolatedPaths.slice(0, 20),
                    revertedPaths: scopeGuard.revertedPaths.slice(0, 20),
                    unrevertedPaths: scopeGuard.unrevertedPaths.slice(0, 20),
                    reason: scopeGuard.reason,
                  }));
                  const detailText = scopeGuard.violatedPaths.length > 0
                    ? `（${scopeGuard.violatedPaths.slice(0, 6).map((p) => `\`${p}\``).join("、")}）`
                    : scopeGuard.reason
                      ? `（${scopeGuard.reason}）`
                      : "";
                  const peerNote = hadConcurrentImplementerPeer
                    ? " 因期间存在同群并发研发作业未自动回退（防误伤），请人工核对确认。"
                    : scopeGuard.committedViolatedPaths.length > 0
                      ? " 其中部分越界改动已本地提交未自动回退，请人工核查提交历史。"
                      : "";
                  await this.appendAndBroadcastMessage(group.id, {
                    senderType: "system",
                    senderName: "群聊调度",
                    kind: "stage_event",
                    content: `已拦截成员「${resolved.bot.name}」越出 resourceScopes 范围的代码改动${detailText}。${peerNote}`.trim(),
                    meta: {
                      resourceScopeGuard: {
                        botId: resolved.bot.id,
                        isLead: resolved.member.isLead,
                        canWriteFiles: hasWriteFilesCapability(resolved.member.capabilities),
                        capabilities: resolved.member.capabilities,
                        code: scopeGuard.code,
                        statusCode: scopeGuard.statusCode,
                        hadConcurrentImplementerPeer,
                        headChanged: scopeGuard.headChanged,
                        violatedPaths: scopeGuard.violatedPaths.slice(0, 20),
                        committedViolatedPaths: scopeGuard.committedViolatedPaths.slice(0, 20),
                        revertedPaths: scopeGuard.revertedPaths.slice(0, 20),
                        unrevertedPaths: scopeGuard.unrevertedPaths.slice(0, 20),
                      },
                    },
                  }).catch(() => undefined);
                }
              }
              if (implementerSnapshotBefore) {
                const concurrentWriters =
                  hadOtherImplementerAtStart
                  || (this.activeImplementerCountByGroup.get(group.id) ?? 0) > 1
                  || (this.implementerEpochByGroup.get(group.id) ?? 0) !== implementerEpochAtStart;
                const readOnlyOrInterrupted = Boolean(
                  turn.cancelled || ("terminalStatus" in turn && turn.terminalStatus && turn.terminalStatus !== "completed"),
                );
                const expectedRoot = group.workspacePath?.trim();
                const normalizedWorkspace = path.resolve(input.workspacePath);
                const isGroupIsolatedWorktree = normalizedWorkspace.startsWith(
                  `${path.resolve(this.store.worktreesDirForGroup(group.id))}${path.sep}`,
                );
                const crossWorktree = Boolean(
                  expectedRoot
                    && normalizedWorkspace !== path.resolve(expectedRoot)
                    && !isGroupIsolatedWorktree,
                );
                gitChanges = (await collectImplementerGitChanges({
                  workspacePath: input.workspacePath,
                  before: implementerSnapshotBefore,
                  concurrentWriters,
                  crossWorktree,
                  worktreeLabel: path.basename(input.workspacePath),
                  readOnlyOrInterrupted,
                }).catch(() => null)) ?? undefined;
              }
            }
            if (
              scopeBlockedBeforeTurn
              && !turn.cancelled
              && !isCancelled()
              && preTurnScopeCheck
              && !preTurnScopeCheck.allowed
            ) {
              // 回合前已判定仓库/分支/空作用域越界时，将 403 阻断状态透传至交付状态机，禁止继续交棒
              resourceScopeDenied = {
                code: "capability_denied",
                statusCode: 403,
                violatedPaths: [],
                committedViolatedPaths: [],
                revertedPaths: [],
                unrevertedPaths: [],
                headChanged: false,
                reason: preTurnScopeCheck.reason,
              };
            }
            return {
              ...turn,
              turnId: activityKey,
              ...(gitChanges ? { gitChanges } : {}),
              ...(resourceScopeDenied ? { resourceScopeDenied } : {}),
            };
          } finally {
            if (isImplementer) {
              this.endImplementerWindow(group.id);
            } else if (shouldGuardWrites && writeSnapshotBefore) {
              await this.runNonDevWriteGuard({
                groupId: group.id,
                botId: resolved.bot.id,
                botName: resolved.bot.name,
                isLead: resolved.member.isLead,
                canWriteFiles: hasWriteFilesCapability(resolved.member.capabilities),
                capabilities: resolved.member.capabilities,
                workspacePath: input.workspacePath,
                before: writeSnapshotBefore,
                hadDevAtStart,
                devEpochAtStart,
              }).catch(() => undefined);
            }
          }
        } finally {
          releaseWorkspaceLock?.();
        }
      });
    } finally {
      if (!input.deferLiveCleanup) {
        this.liveStreamStore.clearTurn(group.id, activityKey, this.nowIso());
        this.setLiveActivity(group.id, activityKey, undefined);
      }
    }
  }

  private async executeBotTurn(input: RunBotTurnInput, activityKey: string) {
    const isCancelled = () => Boolean(input.isCancelled?.() || input.abortSignal?.aborted);
    if (isCancelled()) {
      return { sessionId: "", text: "", cancelled: true };
    }
    const { group, resolved, stage } = input;
    const acquired = await this.concurrencyGate.acquire(resolved.bot.id, input.abortSignal);
    if (!acquired) {
      return { sessionId: "", text: "", cancelled: true };
    }
    let sessionId: string | undefined;
    try {
      if (isCancelled()) {
        return { sessionId: "", text: "", cancelled: true };
      }

      const startedAt = this.nowIso();
      this.liveStreamStore.begin(group.id, {
        turnId: activityKey,
        botId: resolved.bot.id,
        botName: resolved.bot.name,
        ...(resolved.bot.avatar ? { botAvatar: resolved.bot.avatar } : {}),
        ...(resolved.member.isLead ? { isLead: true } : {}),
        model: resolved.bot.model || resolved.bot.provider,
        startedAt,
      });
      this.setLiveActivity(group.id, activityKey, {
        turnId: activityKey,
        groupId: group.id,
        botId: resolved.bot.id,
        botName: resolved.bot.name,
        ...(resolved.bot.avatar ? { botAvatar: resolved.bot.avatar } : {}),
        ...(resolved.member.isLead ? { isLead: true } : {}),
        model: resolved.bot.model || resolved.bot.provider,
        stage,
        status: "running",
        label: input.synthesisProgressLabel ?? buildInitialLiveLabel(stage, input.title),
        ...(input.sourceMessageSeqs ? { sourceMessageSeqs: input.sourceMessageSeqs } : {}),
        startedAt,
        updatedAt: startedAt,
      }, group.name);

      let session: Awaited<ReturnType<TaskBotSessionManager["startSession"]>> | undefined;
      let reusedSession = false;
      let actualPromptUsed = input.prompt;
      let continueFailDetail: string | undefined;
      let priorEventsSnapshot: SessionTimelineEntry[] = [];
      let priorTailEntry: ReturnType<TaskBotSessionManager["listRecentSessionEvents"]>[number] | undefined;
      let priorEventCount = 0;
      const turnStartedAtMs = Date.parse(startedAt);
      const initialEffectiveEffort = resolveBotEffectiveReasoningEffort({
        botEffort: resolved.bot.reasoningEffort,
        provider: resolved.bot.provider,
        model: resolved.bot.model,
        providerConfigId: resolved.bot.providerConfigId,
      });
      const baseBinding: ActiveSessionBinding = {
        groupId: group.id,
        botId: resolved.bot.id,
        botName: resolved.bot.name,
        ...(resolved.member.isLead ? { botIsLead: true } : {}),
        ...(resolved.bot.avatar ? { botAvatar: resolved.bot.avatar } : {}),
        botModel: resolved.bot.model || resolved.bot.provider,
        ...(initialEffectiveEffort ? { botReasoningEffort: initialEffectiveEffort } : {}),
        ...(input.sourceMessageSeqs ? { sourceMessageSeqs: input.sourceMessageSeqs } : {}),
        ...(input.taskScope ? { taskScope: input.taskScope } : {}),
        isCancelled,
        activityKey,
      };

      let forceFreshSession = false;
      let checkpoint = "";
      let turnLimitRecovered = false;
      let forcedRebuildReason: BotGroupSessionRebuildReason | undefined;
      let maxAttempts = MAX_FAILOVER_RETRIES_PER_TURN;
      const applyTurnLimitRecovery = async (
        decision: SessionTurnLimitRecoveryDecision,
        rawDetailSource: string,
        unbindSessionId?: string,
      ): Promise<boolean> => {
        if (unbindSessionId) {
          this.interrupts.unbind(unbindSessionId, activityKey);
          sessionId = undefined;
        }
        if (decision.action === "abort") {
          await this.store.clearMemberSessions(group.id, resolved.bot.id).catch(() => undefined);
          throw new GroupTurnLimitAbort(decision, extractRawFailureDetail(rawDetailSource));
        }
        turnLimitRecovered = true;
        maxAttempts = Math.max(maxAttempts, Math.min(MAX_FAILOVER_RETRIES_PER_TURN + 1, maxAttempts + 1));
        forceFreshSession = true;
        forcedRebuildReason = "turn_limit_exceeded";
        continueFailDetail = decision.liveStepSummary;
        checkpoint = decision.checkpoint;
        const liveForRecovery = this.liveActivitiesByGroup.get(group.id)?.get(activityKey);
        if (liveForRecovery) {
          liveForRecovery.label = decision.liveStepSummary;
          liveForRecovery.updatedAt = this.nowIso();
          this.scheduleLiveBroadcast(group.id);
        }
        return true;
      };
      for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
        if (isCancelled()) {
          return { sessionId: "", text: "", cancelled: true };
        }
        let session: Awaited<ReturnType<TaskBotSessionManager["startSession"]>> | undefined;
        let reusedSession = false;
        let actualPromptUsed = input.prompt;
        let priorEventsSnapshot: SessionTimelineEntry[] = [];
        let priorTailEntry: ReturnType<TaskBotSessionManager["listRecentSessionEvents"]>[number] | undefined;
        let priorEventCount = 0;
        let attemptUsedFallbackPrompt = false;

        if (attempt === 0 && this.accountFailover) {
          const target = await preflightBotAccount(this.accountFailover, resolved.bot.provider,
            resolved.bot.providerConfigId ? this.providers?.get?.(resolved.bot.providerConfigId)?.type : undefined,
            resolved.bot.providerConfigId, resolved.bot.model, input.reuseSessionId ? this.sessions.getSessionById(input.reuseSessionId) : undefined);
          if (target) {
            forceFreshSession = true;
            continueFailDetail = "账号额度受限，已自动切号新建会话";
          }
          if (isCancelled()) return { sessionId: "", text: "", cancelled: true };
        }
        const startGuard = this.interrupts.beginStart(group.id, resolved.bot.id);
        const isAttemptCancelled = () => isCancelled() || startGuard.signal.aborted;
        try {
        if (!forceFreshSession && input.reuseSessionId && this.sessions.continueSession) {
          const priorEvents = this.sessions.listRecentSessionEvents(input.reuseSessionId, 500);
          priorEventsSnapshot = priorEvents;
          priorTailEntry = priorEvents.at(-1);
          priorEventCount = priorEvents.length;
          // 先绑定事件路由，确保 continueSession 刚启动的流式事件也能实时同步进群面板。
          this.activeBindingsBySessionId.set(input.reuseSessionId, {
            ...baseBinding,
            ...(resolved.bot.provider === "antigravity" ? { agyMeter: new AgyTurnMeter() } : {}),
          });
          try {
            session = await this.sessions.continueSession({
              sessionId: input.reuseSessionId,
              prompt: input.prompt,
              internalOrigin: "botgroup",
              approvalDelegationPolicy: input.planOnly ? "patrol-readonly" : "bot-delegated",
              ...(input.sandboxWritableRoots?.length ? { sandboxWritableRoots: input.sandboxWritableRoots } : {}),
              ...(input.sandboxEnforceWorkspaceWrite ? { sandboxEnforceWorkspaceWrite: true } : {}),
              ...(input.memoryToolsEnabled !== undefined ? { memoryToolsEnabled: input.memoryToolsEnabled } : {}),
              ...(input.memoryContext ? { memoryContext: input.memoryContext } : {}),
              runtimeConfig: {
                ...(resolved.bot.model ? { model: resolved.bot.model } : {}),
                ...(resolved.bot.reasoningEffort !== undefined
                  ? { reasoningEffort: resolved.bot.reasoningEffort }
                  : {}),
                ...(() => {
                  const mode = resolveSupportedPermissionMode(resolved.bot.provider, input.permissionMode);
                  return mode ? { permissionMode: mode } : {};
                })(),
              },
            });
            if (session) {
              reusedSession = true;
            } else {
              continueFailDetail = "原底层会话续聊返回空（可能已过期），回落重建";
              this.interrupts.unbind(input.reuseSessionId, activityKey);
              priorTailEntry = undefined;
              priorEventCount = 0;
            }
          } catch (err) {
            this.interrupts.unbind(input.reuseSessionId, activityKey);
            const failoverDecision = await evaluateBotTurnRateLimitFailover({
              bridge: this.accountFailover,
              provider: resolved.bot.provider,
              providerType: resolved.bot.providerConfigId
                ? this.providers?.get?.(resolved.bot.providerConfigId)?.type
                : undefined,
              providerConfigId: resolved.bot.providerConfigId,
              model: resolved.bot.model,
              session: this.sessions.getSessionById(input.reuseSessionId),
              turnEvents: [],
              errorText: err instanceof Error ? err.message : String(err ?? ""),
              attempt,
            });
            if (failoverDecision.matched) {
              if (failoverDecision.action === "abort") throw new GroupFailoverAbort(failoverDecision);
              forceFreshSession = true;
              continueFailDetail = "账号额度受限自动切号重建";
              continue;
            }
            const errText = err instanceof Error ? err.message : String(err ?? "");
            if (detectSessionTurnLimitExceeded({ errorText: errText })) {
              const recovery = evaluateSessionTurnLimitRecovery({
                botName: resolved.bot.name,
                turnEvents: [],
                alreadyRecovered: turnLimitRecovered,
              });
              await applyTurnLimitRecovery(recovery, errText);
              priorTailEntry = undefined;
              priorEventCount = 0;
              continue;
            }
            // 原底层会话失效或不可续聊时，无缝回落到带完整近期背景的 startSession。
            continueFailDetail = err instanceof Error && err.message.trim()
              ? `续聊失败回落：${err.message.trim()}`
              : "原底层会话续聊异常，回落重建";
            session = undefined;
            priorTailEntry = undefined;
            priorEventCount = 0;
          }
        }

        if (!session) {
          if (input.actionToolsEnabled) this.botGroupActionToolPolicy?.prepareFreshSession();
          let startPrompt: string;
          if (input.reuseSessionId && input.buildFallbackPrompt) {
            attemptUsedFallbackPrompt = true;
            startPrompt = await input.buildFallbackPrompt();
          } else {
            startPrompt = input.prompt;
          }
          if (checkpoint) startPrompt += "\n\n" + checkpoint;
          actualPromptUsed = startPrompt;
          if (isAttemptCancelled()) {
            return { sessionId: "", text: "", cancelled: true };
          }
          try {
            session = await this.sessions.startSession({
              sessionType: "development",
              workspacePath: input.workspacePath,
              prompt: startPrompt,
              title: input.title,
              provider: resolved.bot.provider,
              providerConfigId: resolved.bot.providerConfigId,
              runtimeConfig: {
                model: resolved.bot.model,
                reasoningEffort: resolved.bot.reasoningEffort,
                ...(() => {
                  const mode = resolveSupportedPermissionMode(resolved.bot.provider, input.permissionMode);
                  return mode ? { permissionMode: mode } : {};
                })(),
              },
              memoryMode: "disabled",
              scheduleToolsEnabled: false,
              ...(input.memoryToolsEnabled ? { memoryToolsEnabled: true } : {}),
              ...(input.memoryContext ? { memoryContext: input.memoryContext } : {}),
              skillContext: {
                botId: resolved.bot.id,
                groupId: group.id,
                ...(resolved.bot.skills?.length
                  ? { excludeSkillIds: resolved.bot.skills.map((s) => s.id) }
                  : {}),
              },
              approvalDelegationPolicy: input.planOnly ? "patrol-readonly" : "bot-delegated",
              internalOrigin: "botgroup",
              hiddenInstructions: input.hiddenInstructions,
              ...(input.sandboxWritableRoots?.length ? { sandboxWritableRoots: input.sandboxWritableRoots } : {}),
              ...(input.sandboxEnforceWorkspaceWrite ? { sandboxEnforceWorkspaceWrite: true } : {}),
            });
          } catch (startErr) {
            const failoverDecision = await evaluateBotTurnRateLimitFailover({
              bridge: this.accountFailover,
              provider: resolved.bot.provider,
              providerType: resolved.bot.providerConfigId
                ? this.providers?.get?.(resolved.bot.providerConfigId)?.type
                : undefined,
              providerConfigId: resolved.bot.providerConfigId,
              model: resolved.bot.model,
              turnEvents: [],
              errorText: startErr instanceof Error ? startErr.message : String(startErr ?? ""),
              attempt,
            });
            if (failoverDecision.matched) {
              if (failoverDecision.action === "abort") throw new GroupFailoverAbort(failoverDecision);
              forceFreshSession = true;
              continueFailDetail = "账号额度受限自动切号重建";
              continue;
            }
            const startErrText = startErr instanceof Error ? startErr.message : String(startErr ?? "");
            if (detectSessionTurnLimitExceeded({ errorText: startErrText })) {
              const recovery = evaluateSessionTurnLimitRecovery({
                botName: resolved.bot.name,
                turnEvents: [],
                alreadyRecovered: turnLimitRecovered,
              });
              await applyTurnLimitRecovery(recovery, startErrText);
              continue;
            }
            if (forcedRebuildReason === "turn_limit_exceeded") {
              await this.store.clearMemberSessions(group.id, resolved.bot.id).catch(() => undefined);
            }
            throw startErr;
          }
        }
        } finally {
          startGuard.end();
        }
        if (isAttemptCancelled()) {
          // 建连期被中断后迟到返回：走有界超时回收且不重新绑定 activeBindingsBySessionId。
          await this.interrupts.interruptSession(session.id, {
            groupId: group.id,
            botId: resolved.bot.id,
            activityKey,
          });
          return { sessionId: session.id, text: "", cancelled: true };
        }
        sessionId = session.id;
        // 若为 continueSession 且已在异步建连期间捕获到早期事件，合并保留已捕获状态，防止覆盖丢失。
        const existingActiveBinding = this.activeBindingsBySessionId.get(session.id);
        this.activeBindingsBySessionId.set(session.id, {
          ...baseBinding,
          ...(resolved.bot.provider === "antigravity"
            ? { agyMeter: existingActiveBinding?.agyMeter ?? new AgyTurnMeter() } : {}),
          ...(existingActiveBinding?.steeredSeqs ? { steeredSeqs: existingActiveBinding.steeredSeqs } : {}),
          ...(existingActiveBinding?.sourceMessageSeqs
            ? { sourceMessageSeqs: [...new Set([
                ...(baseBinding.sourceMessageSeqs ?? []),
                ...existingActiveBinding.sourceMessageSeqs,
              ])].slice(-24) }
            : {}),
          ...(existingActiveBinding?.capturedAgentMessages
            ? { capturedAgentMessages: existingActiveBinding.capturedAgentMessages }
            : {}),
          ...(existingActiveBinding?.capturedTokenUsageEvents
            ? { capturedTokenUsageEvents: existingActiveBinding.capturedTokenUsageEvents }
            : {}),
          ...(existingActiveBinding?.pendingProgressText
            ? { pendingProgressText: existingActiveBinding.pendingProgressText }
            : {}),
          ...(existingActiveBinding?.pendingProgressItemId
            ? { pendingProgressItemId: existingActiveBinding.pendingProgressItemId }
            : {}),
          ...(existingActiveBinding?.publishedProgressHashes
            ? { publishedProgressHashes: existingActiveBinding.publishedProgressHashes }
            : {}),
          ...(existingActiveBinding?.progressCount !== undefined
            ? { progressCount: existingActiveBinding.progressCount }
            : {}),
          ...(existingActiveBinding?.progressPublishQueue
            ? { progressPublishQueue: existingActiveBinding.progressPublishQueue }
            : {}),
          ...(existingActiveBinding?.toolCallCount !== undefined
            ? { toolCallCount: existingActiveBinding.toolCallCount }
            : {}),
          ...(existingActiveBinding?.latestPlan
            ? { latestPlan: existingActiveBinding.latestPlan }
            : {}),
        });

        // 已运行的会话先绑定，避免等待受理台账写入时漏接同任务追加消息；
        // 台账 intent.accepted.turnId 须使用底层运行时真实回合 ID（如 ACP active.id），保留 activityKey 专作群活动主键。
        const runtimeTurnId =
          session.activeTurnId?.trim()
          || this.sessions.getSessionById(session.id)?.activeTurnId?.trim()
          || undefined;
        await input.onSessionAccepted?.({
          turnId: runtimeTurnId || activityKey,
          sessionId: session.id,
          reusedSession,
          attempt,
          usedFallbackPrompt: attemptUsedFallbackPrompt,
        });

        const currentTurnCount = reusedSession ? (input.turnCountHint ?? 1) : 1;
        const effectiveRebuildReason: BotGroupSessionRebuildReason | undefined = reusedSession
          ? undefined
          : forcedRebuildReason ?? (input.reuseSessionId ? "continue_failed" : input.rebuildReason);
        const effectiveRebuildDetail = reusedSession
          ? undefined
          : clampRebuildDetailText(
              forcedRebuildReason
                ? (continueFailDetail || "原会话已达到使用上限，已自动开启新会话接续")
                : input.reuseSessionId
                  ? (continueFailDetail || "原底层会话续聊失败，回落重建")
                  : input.rebuildDetail,
            );
        const effectiveCapsuleChars = reusedSession
          ? undefined
          : input.reuseSessionId
            ? input.fallbackCapsuleChars
            : input.handoverCapsuleChars;
        const promptMetrics = estimatePromptMetrics(actualPromptUsed);
        await this.store.recordMemberSessionHistory(group.id, {
          sessionId: session.id,
          botId: resolved.bot.id,
          botName: resolved.bot.name,
          botHandle: resolved.member.handle,
          ...(resolved.member.isLead ? { botIsLead: true } : {}),
          provider: resolved.bot.provider,
          ...(resolved.bot.providerConfigId ? { providerConfigId: resolved.bot.providerConfigId } : {}),
          ...(resolved.bot.model ? { model: resolved.bot.model } : {}),
          workspacePath: input.workspacePath,
          turnCount: currentTurnCount,
          deltaPromptChars: promptMetrics.promptChars,
          deltaEstimatedPromptTokens: promptMetrics.estimatedPromptTokens,
          ...(effectiveRebuildReason ? { rebuildReason: effectiveRebuildReason } : {}),
          ...(effectiveRebuildDetail ? { rebuildDetail: effectiveRebuildDetail } : {}),
          ...(effectiveCapsuleChars !== undefined ? { handoverCapsuleChars: effectiveCapsuleChars } : {}),
          startedAt,
          updatedAt: startedAt,
        }).catch(() => undefined);

        const live = this.liveActivitiesByGroup.get(group.id)?.get(activityKey);
        if (live) {
          live.sessionId = session.id;
          if (runtimeTurnId) live.runtimeTurnId = runtimeTurnId;
          if (input.taskScope?.taskId) live.taskId = input.taskScope.taskId;
          if (input.taskScope?.intentId) live.intentId = input.taskScope.intentId;
          live.updatedAt = this.nowIso();
          this.scheduleLiveBroadcast(group.id);
        }

        const terminal = this.maxTurnWallClockMs !== undefined
          ? await waitForSessionWithPolicy(this.sessions, session.id, this.maxTurnWallClockMs, {
              abortSignal: input.abortSignal,
            })
          : await waitForSessionUntilSettled(this.sessions, session.id, {
              abortSignal: input.abortSignal,
            });
        const bindingSnapshot = sessionId ? this.activeBindingsBySessionId.get(sessionId) : undefined;
        if (bindingSnapshot) {
          // 回合结束时丢弃未被工具调用触发的尾部暂存正文，并等待已触发过程消息落盘完成，防止与最终回复乱序。
          bindingSnapshot.pendingProgressText = undefined;
          bindingSnapshot.pendingProgressItemId = undefined;
          await bindingSnapshot.progressPublishQueue;
        }
        if (isCancelled()) {
          // 仅对定时任务外层超时（cancelTask 未提前调 interruptSession）补发中断，避免与管理员停止重复中断。
          if (input.abortSignal?.aborted && input.abortSignal.reason === "schedule_timeout") {
            await this.sessions.interruptSession(session.id).catch(() => undefined);
          }
          return { sessionId: session.id, text: "", cancelled: true };
        }
        const events = this.sessions.listRecentSessionEvents(session.id, 500);
        // 优先使用实时流中捕获到的本轮 agentMessage 终态事件；未捕获到（如纯离线历史回放或测试桩）时走值锚点+边界切片。
        const capturedEvents = bindingSnapshot?.capturedAgentMessages ?? [];
        const capturedUsageEvents = bindingSnapshot?.capturedTokenUsageEvents ?? [];
        const turnEvents = reusedSession && priorEventCount > 0
          ? sliceReusedTurnEvents({
              events,
              priorTailEntry,
              priorEventCount,
              turnStartedAtMs,
            })
          : events;
        const text =
          finalAnswerFromSessionEvents(capturedEvents, { allowLegacyFallback: true })
          || finalAnswerFromSessionEvents(turnEvents, { allowLegacyFallback: true })
          || "";

        const standaloneUpstreamErr = terminal.status === "completed"
          ? detectStandaloneUpstreamErrorText(text)
          : { matched: false as const };
        const terminalStatus = standaloneUpstreamErr.matched ? "failed" : terminal.status;
        if (
          terminal.interruptionReason === "gateway_restart"
          && (terminal.status === "failed" || terminal.status === "cancelled")
          && await this.isPlannedRestartInterruption({
            groupId: group.id,
            botId: resolved.bot.id,
            taskScope: input.taskScope,
            sourceMessageSeqs: bindingSnapshot?.sourceMessageSeqs ?? input.sourceMessageSeqs,
            steeredSeqs: bindingSnapshot?.steeredSeqs,
          })
        ) {
          return { sessionId: session.id, text: "", cancelled: true, plannedRestart: true };
        }
        const failureReason = standaloneUpstreamErr.matched
          ? (standaloneUpstreamErr.summary || `${resolved.bot.name} 上游模型返回错误，本轮未正常完成`)
          : (terminal.status === "failed" || terminal.status === "cancelled")
            ? (resolveSessionFailureReason(terminal, turnEvents)
              || (terminal.status === "cancelled"
                ? `${resolved.bot.name} 本轮执行被中断且未产出回复`
                : `${resolved.bot.name} 执行失败（status=${terminal.status}）`))
            : undefined;
        if (terminal.status === "failed") {
          const failoverDecision = await evaluateBotTurnRateLimitFailover({
            bridge: this.accountFailover,
            provider: resolved.bot.provider,
            providerType: resolved.bot.providerConfigId
              ? this.providers?.get?.(resolved.bot.providerConfigId)?.type
              : undefined,
            providerConfigId: resolved.bot.providerConfigId,
            model: resolved.bot.model,
            session: terminal,
            turnEvents,
            partialText: text,
            errorText: terminal.resumeFailureReason,
            attempt,
          });
          if (failoverDecision.matched) {
            this.sessions.publishSessionEvent?.({
              type: "session-output", sessionId: session.id, timestamp: this.now().toISOString(),
              payload: { sessionId: session.id, stream: "event", eventType: "account/failover",
                chunk: failoverDecision.message, format: "jsonl", jsonPayload: { ...failoverDecision.failoverPayload } },
            });
            if (failoverDecision.action === "abort") throw new GroupFailoverAbort(failoverDecision);
            checkpoint = failoverDecision.checkpoint ?? checkpoint;
            this.interrupts.unbind(session.id, activityKey);
            sessionId = undefined;
            forceFreshSession = true;
            continueFailDetail = "账号额度受限，已自动切号新建会话";
            continue;
          }
        }
        if (terminal.status === "failed" || standaloneUpstreamErr.code === "session_turn_limit_exceeded") {
          const rawTurnErrorText = standaloneUpstreamErr.matched
            ? text
            : (terminal.resumeFailureReason || failureReason || "");
          const isTurnLimit =
            standaloneUpstreamErr.code === "session_turn_limit_exceeded"
            || detectSessionTurnLimitExceeded({
              errorText: rawTurnErrorText,
              turnEvents,
              partialText: text,
              standaloneError: standaloneUpstreamErr,
            });
          if (isTurnLimit) {
            const recovery = evaluateSessionTurnLimitRecovery({
              botName: resolved.bot.name,
              turnEvents,
              partialText: text,
              alreadyRecovered: turnLimitRecovered,
            });
            await applyTurnLimitRecovery(recovery, rawTurnErrorText || text, session.id);
            continue;
          }
        }
        if (failureReason && !text) {
          if (forcedRebuildReason === "turn_limit_exceeded") {
            await this.store.clearMemberSessions(group.id, resolved.bot.id).catch(() => undefined);
          }
          throw new Error(failureReason);
        }

        const activeSteeredSeqs = sessionId
          ? [...(bindingSnapshot?.steeredSeqs ?? [])]
          : [];
        const activeSourceMessageSeqs = sessionId
          ? [...(bindingSnapshot?.sourceMessageSeqs ?? input.sourceMessageSeqs ?? [])]
          : [...(input.sourceMessageSeqs ?? [])];
        const usage = extractBotTurnUsage({
          sessionId: session.id,
          reusedSession,
          priorEvents: priorEventsSnapshot,
          turnEvents,
          capturedUsageEvents,
          turnDurationMs: Math.max(0, this.now().getTime() - turnStartedAtMs),
        });
        // Claude Code 仅在回合末尾发射整轮聚合用量（无单步首请求事件），避免伪造首请求缓存命中率。
        const firstUsageEvent = resolved.bot.provider === "claude-code"
          ? undefined
          : (capturedUsageEvents.find(isTokenUsageTimelineEntry)
            ?? turnEvents.find(isTokenUsageTimelineEntry));
        const firstRequestUsage = firstUsageEvent
          ? extractBotTurnUsage({
              sessionId: session.id,
              reusedSession,
              priorEvents: priorEventsSnapshot,
              turnEvents: [firstUsageEvent],
              turnDurationMs: 0,
            })
          : undefined;
        const turnMetrics = firstRequestUsage && firstRequestUsage.inputTokens > 0
          ? mergeTurnMetrics({
              firstRequestInputTokens: firstRequestUsage.inputTokens,
              firstRequestCachedTokens: firstRequestUsage.cachedInputTokens ?? 0,
            })
          : undefined;
        const effectiveModel =
          terminal.modelOverride?.trim()
          || terminal.modelLabel?.trim()
          || resolved.bot.model
          || resolved.bot.provider;
        const effectiveReasoningEffort = resolveBotEffectiveReasoningEffort({
          sessionEffort: terminal.reasoningEffort,
          botEffort: resolved.bot.reasoningEffort,
          provider: terminal.provider ?? resolved.bot.provider,
          model: terminal.modelOverride?.trim() || terminal.modelLabel?.trim() || resolved.bot.model,
          providerConfigId: terminal.providerConfigId ?? resolved.bot.providerConfigId,
        });
        const finishIso = this.nowIso();
        const rawPlan =
          bindingSnapshot?.latestPlan
          ?? extractLatestPlanFromSessionEvents(turnEvents, finishIso);
        const finalizedPlan = finalizePlanSnapshot(
          rawPlan,
          terminalStatus === "completed" ? "completed" : "interrupted",
        );
        const gitAnchor = input.isCodeRepo
          ? await readWorkspaceGitAnchor(input.workspacePath)
          : {};
        const handoverCapsule = extractHandoverCapsuleFromTurn({
          turnEvents: turnEvents.length > 0 ? turnEvents : events.slice(-40),
          finalReplyText: text,
          workspacePath: input.workspacePath,
          workspaceBranch: input.workspaceBranch ?? gitAnchor.workspaceBranch,
          headCommit: gitAnchor.headCommit,
          updatedAt: finishIso,
        });

        const finalRebuildDetail = reusedSession
          ? undefined
          : forcedRebuildReason === "turn_limit_exceeded" && terminalStatus === "completed"
            ? clampRebuildDetailText("原会话已达到使用上限，已自动开启新会话接续")
            : effectiveRebuildDetail;
        await this.store.recordMemberSessionHistory(group.id, {
          sessionId: session.id,
          botId: resolved.bot.id,
          botName: resolved.bot.name,
          botHandle: resolved.member.handle,
          ...(resolved.member.isLead ? { botIsLead: true } : {}),
          provider: resolved.bot.provider,
          ...(resolved.bot.providerConfigId ? { providerConfigId: resolved.bot.providerConfigId } : {}),
          ...(effectiveModel ? { model: effectiveModel } : {}),
          workspacePath: input.workspacePath,
          turnCount: currentTurnCount,
          ...(turnMetrics ? turnMetrics : {}),
          ...(usage ? { deltaUsage: usage } : {}),
          ...(effectiveRebuildReason ? { rebuildReason: effectiveRebuildReason } : {}),
          ...(finalRebuildDetail ? { rebuildDetail: finalRebuildDetail } : {}),
          ...(effectiveCapsuleChars !== undefined ? { handoverCapsuleChars: effectiveCapsuleChars } : {}),
          updatedAt: finishIso,
        }).catch(() => undefined);
        let agyTurnUsage: AgyTurnUsage | undefined;
        if (resolved.bot.provider === "antigravity" && stage === "chat") {
          agyTurnUsage = await collectAgyTurnUsage({
            meter: bindingSnapshot?.agyMeter ?? new AgyTurnMeter(),
            events: turnEvents, task: input.imageTask ?? "", reply: text,
            tailer: this.agyTailer, home: this.resolveAntigravityHomeDir?.(terminal.antigravityAccountId),
            providerSessionId: terminal.providerSessionId, startedAt: turnStartedAtMs, finishedAt: Date.parse(finishIso),
            toolCallCount: bindingSnapshot?.toolCallCount, firstRequestInputTokens: turnMetrics?.firstRequestInputTokens,
          });
        }
        return {
          sessionId: session.id,
          text,
          reusedSession,
          effectiveModel,
          ...(effectiveReasoningEffort ? { effectiveReasoningEffort } : {}),
          ...(activeSourceMessageSeqs.length > 0 ? { sourceMessageSeqs: activeSourceMessageSeqs } : {}),
          ...(activeSteeredSeqs.length > 0 ? { steeredSeqs: activeSteeredSeqs } : {}),
          ...(usage ? { usage } : {}),
          ...(turnMetrics ? { turnMetrics } : {}),
          ...(effectiveRebuildReason ? { rebuildReason: effectiveRebuildReason } : {}),
          ...(finalRebuildDetail ? { rebuildDetail: finalRebuildDetail } : {}),
          ...(effectiveCapsuleChars !== undefined ? { handoverCapsuleChars: effectiveCapsuleChars } : {}),
          handoverCapsule,
          terminalStatus,
          ...(failureReason ? { failureReason } : {}),
          ...(turnLimitRecovered && terminalStatus === "completed" ? { turnLimitRecovered: true } : {}),
          ...(agyTurnUsage ? { agyTurnUsage } : {}),
          toolCallCount: bindingSnapshot?.toolCallCount ?? 0,
          ...(finalizedPlan ? { plan: finalizedPlan } : {}),
        };
      }
      throw new Error(`${resolved.bot.name} 自动切号重试次数已达上限`);
    } finally {
      if (sessionId) {
        const finalBinding = this.activeBindingsBySessionId.get(sessionId);
        if (finalBinding && finalBinding.activityKey === activityKey) {
          finalBinding.pendingProgressText = undefined;
          finalBinding.pendingProgressItemId = undefined;
          await finalBinding.progressPublishQueue?.catch(() => undefined);
        }
        this.interrupts.unbind(sessionId, activityKey);
      }
      this.concurrencyGate.release(resolved.bot.id);
    }
  }

}
