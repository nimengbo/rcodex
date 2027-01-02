import path from "node:path";
import type { SessionAttachment } from "../session.js";
import {
  BOARD_AUTO_MERGE_WINDOW_MS,
  BOARD_DONE_FOLLOWUP_MS,
  BOARD_MAX_STEPS_PER_TASK,
  BOARD_UNCLAIMED_TIMEOUT_MS,
  type BoardMemberProfile,
  type BoardTaskResumeBlockReason,
  type BoardStepState,
  type BoardTaskAttentionReason,
  type BoardTaskEdge,
  type BoardTaskStep,
  type BotGroupBoardTask,
} from "./botgroup-task-board-types.js";
import { currentWaveIntents, isPermissionDenied, isLimitAttention, type BotGroupTaskLedgerFile, type PersistedTaskStatus } from "./botgroup-task-ledger.js";
import {
  BOTGROUP_MAX_PAUSE_EXTENSIONS,
  isBotGroupProgressMessage,
  type BotGroupConfig,
  type BotGroupLiveMemberActivity,
  type BotGroupMessage,
  type BotGroupTaskId,
} from "./botgroup-types.js";

/** 无 live 活动时，台账仍处于 running 的僵死超时降级阈值（10 分钟）。 */
export const BOARD_LEDGER_STALE_RUNNING_MS = 10 * 60_000;

/**
 * 轻量台账任务摘要快照（零大对象驻留，供看板持久化收口与零 I/O 运行时叠加共用）。
 */
export interface LedgerTaskBoardSnapshot {
  taskId: BotGroupTaskId;
  rootSeq: number;
  status: PersistedTaskStatus;
  attentionReason?: string;
  hasUncertainIntent?: boolean;
  isManuallySettled?: boolean;
  isPermissionDenied?: boolean;
  pauseExtensionCount?: number;
  retryWaveKey?: string;
  synthesizerBotId?: string;
  canRetrySynthesis?: boolean;
  /** intents.some(i => inFlight(i))，即 prepared / dispatched / steered / uncertain */
  hasInFlightIntent: boolean;
  /** handoffReceipts?.some(r => r.state === "accepted") */
  hasPendingReceipt: boolean;
  /** Object.values(waves).some(w => w.synthesisState === "waiting" || w.synthesisState === "reserved" || w.synthesisState === "running") */
  hasWaitingSynthesis: boolean;
  /** pendingAskSeqs.length > 0 */
  hasPendingAsk: boolean;
  wholeTaskCancelled: boolean;
  expectedParticipants: number;
  unwaivedCancelledCount: number;
  updatedAt: string;
}

export interface ReconcileBoardTaskOptions {
  hasLiveActivity: boolean;
  hasWaitingLiveActivity?: boolean;
  hasUnresolvedAskUser?: boolean;
  nowMs: number;
  staleRunningMs?: number;
}

const IN_FLIGHT_INTENT_STATUSES = new Set(["prepared", "dispatched", "steered", "uncertain"]);
const WAITING_SYNTHESIS_STATES = new Set(["waiting", "reserved", "running"]);

/** 判定台账摘要是否仍存在活跃在途工作（交棒空窗、已受理回执或待汇总波次）。 */
export function hasActiveLedgerWork(snapshot: LedgerTaskBoardSnapshot): boolean {
  return (
    snapshot.status === "running"
    && (snapshot.hasInFlightIntent || snapshot.hasPendingReceipt || snapshot.hasWaitingSynthesis)
  );
}

/** 从完整台账文件中 O(activeTasks) 提取按 rootSeq 索引的轻量摘要快照。 */
export function extractLedgerTaskBoardSnapshots(
  file: BotGroupTaskLedgerFile,
): Map<number, LedgerTaskBoardSnapshot> {
  const snapshots = new Map<number, LedgerTaskBoardSnapshot>();
  for (const record of Object.values(file.tasks ?? {})) {
    const intents = currentWaveIntents(record);
    const wave = record.waves?.[record.identity.taskId + ":w:" + (record.nextWaveOrdinal - 1)];
    const canRetrySynthesis = record.status === "needs_attention" && wave?.synthesisState === "attention"
      && !!wave.synthesizerBotId && !intents.some(i => IN_FLIGHT_INTENT_STATUSES.has(i.status))
      && wave.participantBotIds.length > 0 && wave.participantBotIds.every(id =>
        wave.branchResults[id]?.botId === id && ["completed", "passed", "failed"].includes(wave.branchResults[id]!.status));
    const participants = new Set(intents.map((i) => i.targetBotId));
    const resolvedBots = new Set(
      intents
        .filter((i) => i.status === "completed" || i.status === "passed")
        .map((i) => i.targetBotId),
    );
    const unwaivedCancelledBots = new Set(
      intents
        .filter((i) => i.status === "cancelled" && !resolvedBots.has(i.targetBotId))
        .map((i) => i.targetBotId),
    );
    const snapshot: LedgerTaskBoardSnapshot = {
      taskId: record.identity.taskId,
      rootSeq: record.identity.rootSeq,
      status: record.status,
      ...(record.attentionReason ? { attentionReason: record.attentionReason } : {}),
      hasUncertainIntent: intents.some(i => i.status === "uncertain"),
      isManuallySettled: record.manuallySettled === true,
      isPermissionDenied: isPermissionDenied(record.attentionReason),
      pauseExtensionCount: record.pauseExtensionCount ?? 0,
      ...(canRetrySynthesis ? { canRetrySynthesis, retryWaveKey: wave.waveKey, synthesizerBotId: wave.synthesizerBotId } : {}),
      hasInFlightIntent: intents.some((i) => IN_FLIGHT_INTENT_STATUSES.has(i.status)),
      hasPendingReceipt: Boolean(record.handoffReceipts?.some((r) => r.state === "accepted")),
      hasWaitingSynthesis: Object.values(record.waves ?? {}).some((w) =>
        WAITING_SYNTHESIS_STATES.has(w.synthesisState),
      ),
      hasPendingAsk: (record.pendingAskSeqs?.length ?? 0) > 0,
      wholeTaskCancelled: record.status === "cancelled",
      expectedParticipants: participants.size,
      unwaivedCancelledCount: unwaivedCancelledBots.size,
      updatedAt: record.updatedAt,
    };
    const existing = snapshots.get(snapshot.rootSeq);
    if (!existing) {
      snapshots.set(snapshot.rootSeq, snapshot);
      continue;
    }
    const existingActive = hasActiveLedgerWork(existing);
    const nextActive = hasActiveLedgerWork(snapshot);
    if (nextActive && !existingActive) {
      snapshots.set(snapshot.rootSeq, snapshot);
    } else if (nextActive === existingActive) {
      const existingMs = Date.parse(existing.updatedAt);
      const nextMs = Date.parse(snapshot.updatedAt);
      if (Number.isFinite(nextMs) && (!Number.isFinite(existingMs) || nextMs >= existingMs)) {
        snapshots.set(snapshot.rootSeq, snapshot);
      }
    }
  }
  return snapshots;
}

/** 计算台账摘要的关键状态签名，仅在状态跃迁时触发看板增量同步。 */
export function buildLedgerSnapshotsSignature(
  snapshots: ReadonlyMap<number, LedgerTaskBoardSnapshot>,
): string {
  if (snapshots.size === 0) return "";
  return [...snapshots.values()]
    .sort((a, b) => a.rootSeq - b.rootSeq)
    .map((s) =>
      `${s.taskId}:${s.status}:${s.attentionReason ?? ""}:${s.hasInFlightIntent ? 1 : 0}:${s.hasPendingReceipt ? 1 : 0}:${s.hasWaitingSynthesis ? 1 : 0}:${s.hasPendingAsk ? 1 : 0}:${s.wholeTaskCancelled ? 1 : 0}:${s.expectedParticipants}:${s.unwaivedCancelledCount}:${s.hasUncertainIntent}:${s.isManuallySettled}:${s.pauseExtensionCount}:${s.retryWaveKey ?? ""}`,
    )
    .join("|");
}

/** 匹配看板任务关联的台账快照：覆盖 rootSeq 与 mergedMessageSeqs，优先仍在途或最新 rootSeq。 */
export function resolveTaskLedgerSnapshot(
  task: Pick<BotGroupBoardTask, "rootSeq" | "mergedMessageSeqs">,
  snapshots: ReadonlyMap<number, LedgerTaskBoardSnapshot>,
): LedgerTaskBoardSnapshot | undefined {
  let picked: LedgerTaskBoardSnapshot | undefined;
  const check = (seq: number) => {
    const candidate = snapshots.get(seq);
    if (!candidate) return;
    if (!picked) {
      picked = candidate;
      return;
    }
    const pickedActive = hasActiveLedgerWork(picked);
    const candidateActive = hasActiveLedgerWork(candidate);
    if (candidateActive && !pickedActive) {
      picked = candidate;
    } else if (candidateActive === pickedActive && candidate.rootSeq > picked.rootSeq) {
      picked = candidate;
    }
  };
  check(task.rootSeq);
  for (const seq of task.mergedMessageSeqs) {
    check(seq);
  }
  return picked;
}

const ASK_USER_REPLY_RE = /^(?:我?选(?:择)?方案|方案|Option)\s*[A-Za-z0-9一二三四五六_.-]+/i;
const CONFIRM_TOKEN_RE =
  /^(?:好的?|好呀|好滴|行|行的|可以|同意|确认|收到|继续|继续推进|推进|跟进|接着做|继续做|核对一下|可以上线|安排上线|补个测试|开始|执行|批准|通过|没问题|就这样|按这个来|就这么办|上线吧?|发布吧?|重启吧?|合并吧?|ok|okay|yes|sure|go|lgtm|done|approve|approved|confirm|confirmed|continue)$/iu;
const FILLER_PREFIX_RE =
  /^(?:你好[,，!！\s]*|hi[,，!！\s]*|hello[,，!！\s]*|请(?:帮我|帮忙|各位|大家)?|麻烦(?:帮我|帮忙)?|辛苦(?:各位|大家)?|帮忙|请教一下|问一下)+/iu;
const COMMIT_HASH_RE = /(?:提交|commit|[`「\s])([0-9a-f]{7,10})(?:[`」\s,，。.;；)]|$)/i;
const FILE_LINK_RE = /\[([^\]]+)\]\(file:\/\/[^)]+\)/;

function truncateChars(text: string, maxChars: number): string {
  const chars = [...text];
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…`;
}

/** 仅群负责人展示「负责人」，普通成员返回空串（不再映射旧 5 枚举角色标签）。 */
export function formatBoardRoleLabel(isLead?: boolean): string {
  return isLead ? "负责人" : "";
}

/** 剥离 @mention、代码块、Markdown 语法与前缀客套词，生成低噪标题。 */
export function cleanBoardTaskTitle(
  rawContent: string,
  attachments?: readonly SessionAttachment[],
): { title: string; fullTitle: string } {
  let cleaned = (rawContent ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/@[^\s@]+/gu, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[>*+-]\s+/gm, "")
    .replace(/^\d+\.\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  // 循环去除开头叠词（如“你好，请帮我”），避免残留客套词占据前 24 字。
  for (let i = 0; i < 3; i += 1) {
    const stripped = cleaned.replace(FILLER_PREFIX_RE, "").replace(/^[,，:：!！\s]+/, "").trim();
    if (stripped === cleaned) break;
    cleaned = stripped;
  }

  if (!cleaned) {
    const firstFile = attachments?.[0]?.originalName?.trim();
    cleaned = firstFile ? `附件：${firstFile}` : "群内协同需求";
  }

  return {
    title: truncateChars(cleaned, 24),
    fullTitle: truncateChars(cleaned, 120),
  };
}

function summarizeReplyContent(rawContent: string): string {
  let cleaned = (rawContent ?? "")
    .replace(/```(?:botgroup-action|rcodex-schedule-action|rcodex-group-dispatch-action)[\s\S]*?```/gi, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[>*+-]\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "已回应本轮协作";
  return truncateChars(cleaned, 120);
}

const KNOWN_FAILURE_REASON_LABELS: Record<string, string> = {
  synthesis_failed: "汇总暂未完成，可点击重试汇总",
  synthesis_branch_missing: "部分并行分支结果缺失，无法自动汇总",
  botgroup_ledger_full: "任务台账容量已满，请新起一条消息继续",
  botgroup_ledger_unavailable: "任务台账暂不可用，请核对后重试",
  botgroup_dispatch_stale_task: "任务状态已变更，当前派单已失效",
  botgroup_dispatch_stale_wave: "波次状态已变更，当前派单已失效",
  capability_denied: "当前成员缺少对应操作权限，已拦截",
};

/**
 * 格式化看板错误节点摘要：优先透出结构化失败明细与中文映射，
 * 避免将下划线错误码交给 Markdown 去符号正则而产生 `synthesisfailed` 之类的乱码文案。
 */
export function formatBoardFailureSummary(
  failureReason: unknown,
  failureDetail: unknown,
  fallbackContent?: string,
): string {
  const reason = typeof failureReason === "string" ? failureReason.replace(/\s+/g, " ").trim() : "";
  const detail = typeof failureDetail === "string" ? failureDetail.replace(/\s+/g, " ").trim() : "";
  if (reason === "synthesis_failed") {
    return truncateChars(detail ? `汇总中断：${detail}` : KNOWN_FAILURE_REASON_LABELS.synthesis_failed!, 120);
  }
  if (detail) {
    return truncateChars(detail, 120);
  }
  if (reason) {
    return truncateChars(KNOWN_FAILURE_REASON_LABELS[reason] ?? reason, 120);
  }
  return summarizeReplyContent(fallbackContent ?? "");
}

function extractDeliverableArtifact(msg: BotGroupMessage): string | undefined {
  const gitChanges = msg.meta?.gitChanges as
    | { commits?: Array<{ shortHash?: string }>; files?: Array<{ path?: string }> }
    | undefined;
  const commitShort = gitChanges?.commits?.[0]?.shortHash?.trim();
  if (commitShort) return truncateChars(commitShort, 48);
  const firstFile = gitChanges?.files?.[0]?.path?.trim();
  if (firstFile) return truncateChars(path.posix.basename(firstFile.replace(/\\/g, "/")), 48);

  const linkMatch = msg.content.match(FILE_LINK_RE);
  if (linkMatch?.[1]) return truncateChars(path.posix.basename(linkMatch[1].trim()), 48);

  const hashMatch = msg.content.match(COMMIT_HASH_RE);
  if (hashMatch?.[1]) return truncateChars(hashMatch[1], 48);

  const attName = msg.attachments?.[0]?.originalName?.trim();
  if (attName) return truncateChars(attName, 48);
  return undefined;
}

function decisionAskSeq(msg: BotGroupMessage): number | undefined {
  const valid = (seq: unknown): seq is number => typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0;
  if (valid(msg.meta?.replyToAskSeq)) return msg.meta.replyToAskSeq;
  const resolved = msg.meta?.resolvedAskSeqs;
  return Array.isArray(resolved) ? resolved.find(valid) : undefined;
}

function isAskUserDecisionMessage(msg: BotGroupMessage): boolean {
  if (decisionAskSeq(msg) !== undefined) return true;
  if (typeof msg.meta?.inputRequestId === "string" && msg.meta.inputRequestId.trim().length > 0) {
    return true;
  }
  const cleaned = msg.content.replace(/@[^\s@]+/gu, "").trim();
  return ASK_USER_REPLY_RE.test(cleaned);
}

function isShortConfirmationMessage(msg: BotGroupMessage): boolean {
  if ((msg.attachments?.length ?? 0) > 0) return false;
  const trimmed = msg.content.replace(/(?<![a-zA-Z0-9._%+@-])@[\p{L}\p{N}_.-]{1,32}(?=$|[\s,，、。!！?？])/gu, " ").trim();
  if (!trimmed) return msg.content.includes("@");
  if ([...trimmed].length > 16) return false;
  const tokens = trimmed
    .split(/[,，、。!！?？~～\s]+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  if (tokens.length === 0 || tokens.length > 2) return false;
  return tokens.every((token) => CONFIRM_TOKEN_RE.test(token));
}

function resolveMemberProfile(
  botId: string | undefined,
  fallbackName: string,
  fallbackIsLead: boolean | undefined,
  memberByBotId: ReadonlyMap<string, BoardMemberProfile>,
): { botId?: string; name: string; roleLabel: string; avatar?: BoardMemberProfile["avatar"] } {
  const profile = botId ? memberByBotId.get(botId) : undefined;
  return {
    ...(botId ? { botId } : {}),
    name: profile?.name?.trim() || fallbackName.trim() || botId || "成员",
    roleLabel: formatBoardRoleLabel(profile?.isLead ?? fallbackIsLead),
    ...(profile?.avatar ? { avatar: profile.avatar } : {}),
  };
}

function resolveInitialOwner(
  msg: BotGroupMessage,
  memberByBotId: ReadonlyMap<string, BoardMemberProfile>,
): BotGroupBoardTask["owner"] {
  const claims = Array.isArray(msg.meta?.claims)
    ? (msg.meta.claims as Array<{ botId?: string; name?: string }>)
    : [];
  const firstClaim = claims[0];
  if (firstClaim?.botId || firstClaim?.name) {
    const resolved = resolveMemberProfile(firstClaim.botId, firstClaim.name ?? "", undefined, memberByBotId);
    return {
      ...(resolved.botId ? { botId: resolved.botId } : {}),
      name: resolved.name,
      ...(resolved.avatar ? { avatar: resolved.avatar } : {}),
    };
  }
  if (msg.mentions.length > 0) {
    const firstHandle = msg.mentions[0]!.trim().toLowerCase();
    for (const profile of memberByBotId.values()) {
      if (profile.handle.toLowerCase() === firstHandle || profile.botId.toLowerCase() === firstHandle) {
        return {
          botId: profile.botId,
          name: profile.name,
          ...(profile.avatar ? { avatar: profile.avatar } : {}),
        };
      }
    }
  }
  return undefined;
}

function stepToneForState(state: BoardStepState): BoardTaskEdge["tone"] {
  switch (state) {
    case "done":
      return "done";
    case "running":
      return "running";
    case "waiting":
    case "unclaimed":
      return "waiting";
    case "error":
      return "error";
    default:
      return "pending";
  }
}

/** 单调取较晚的 ISO 时间戳，防止乱序事件或旧状态覆盖导致最后执行时间回退 */
export function maxIsoTime(current: string, candidate: string | undefined): string {
  if (!candidate) return current;
  const curMs = Date.parse(current);
  const candMs = Date.parse(candidate);
  if (!Number.isFinite(curMs)) return Number.isFinite(candMs) ? candidate : current;
  if (!Number.isFinite(candMs)) return current;
  return candMs > curMs ? candidate : current;
}

/** 计算任务「最后一步真实执行时间」毫秒值（无步骤时回退 task.updatedAt / task.createdAt） */
export function resolveTaskLastStepMs(
  task: Pick<BotGroupBoardTask, "updatedAt" | "createdAt" | "steps">,
): number {
  let latestMs = Date.parse(task.updatedAt);
  if (!Number.isFinite(latestMs)) {
    const createdMs = Date.parse(task.createdAt);
    latestMs = Number.isFinite(createdMs) ? createdMs : 0;
  }
  for (const step of task.steps) {
    const stepMs = Date.parse(step.at ?? step.startedAt ?? "");
    if (Number.isFinite(stepMs) && stepMs > latestMs) {
      latestMs = stepMs;
    }
  }
  return latestMs;
}

function normalizeStepColumnsAndEdges(
  steps: BoardTaskStep[],
  parentIdsByStepId: ReadonlyMap<string, string[]>,
  autoStatus: BotGroupBoardTask["autoStatus"],
): { steps: BoardTaskStep[]; edges: BoardTaskEdge[] } {
  const bounded = steps.length > BOARD_MAX_STEPS_PER_TASK
    ? [steps[0]!, ...steps.slice(-(BOARD_MAX_STEPS_PER_TASK - 1))]
    : [...steps];
  const keptSet = new Set(bounded.map((s) => s.id));

  // 压缩列号，确保即使裁剪历史步骤后仍从 0 连续单调递增。
  const distinctCols = [...new Set(bounded.map((s) => s.col))].sort((a, b) => a - b);
  const colIndexMap = new Map(distinctCols.map((c, idx) => [c, idx]));
  const normalizedSteps = bounded.map((step) => ({
    ...step,
    col: colIndexMap.get(step.col) ?? 0,
  }));

  const edges: BoardTaskEdge[] = [];
  const edgeKeys = new Set<string>();
  const hasOutgoing = new Set<string>();
  const pushEdge = (from: string, to: string, tone: BoardTaskEdge["tone"]) => {
    const key = `${from}->${to}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ from, to, tone });
    if (from !== "origin") hasOutgoing.add(from);
  };

  for (const step of normalizedSteps) {
    const rawParents = (parentIdsByStepId.get(step.id) ?? []).filter((pid) => keptSet.has(pid));
    const tone = stepToneForState(step.state);
    if (rawParents.length === 0) {
      pushEdge("origin", step.id, tone);
    } else {
      for (const pid of rawParents) {
        pushEdge(pid, step.id, tone);
      }
    }
  }

  if (autoStatus === "done") {
    for (const step of normalizedSteps) {
      if (!hasOutgoing.has(step.id) && step.state === "done") {
        pushEdge(step.id, "terminal", "done");
      }
    }
  }

  return { steps: normalizedSteps, edges };
}

/**
 * 判定多人协作任务是否存在“部分完成、部分未豁免取消”的待核对态（B04-A）。
 * 整单取消或已显式豁免单分支时返回 false；不覆盖用户 manualOverride 视图偏好。
 */
export function isPartialCancelledTask(input: {
  wholeTaskCancelled: boolean;
  expectedParticipants: number;
  doneCount: number;
  unwaivedCancelledCount: number;
}): boolean {
  return (
    !input.wholeTaskCancelled
    && input.expectedParticipants >= 2
    && input.doneCount >= 1
    && input.unwaivedCancelledCount >= 1
  );
}

/**
 * 将台账分支取消态投影到任务看板：存在未豁免 cancelled 分支且未整单取消时，
 * 禁止自动投影为 done，必须标为 attention / partial_cancelled（尊重 manualOverride）。
 * 已被 {@link reconcileBoardTaskWithLedger} 收编，保留导出以兼容既有调用与单测。
 */
export function applyPartialCancelledProjection(
  task: BotGroupBoardTask,
  ledgerInfo: {
    wholeTaskCancelled: boolean;
    expectedParticipants: number;
    unwaivedCancelledCount: number;
  },
): void {
  const doneCount = task.steps.filter((s) => s.state === "done").length;
  if (
    task.autoStatus === "done"
    && isPartialCancelledTask({
      wholeTaskCancelled: ledgerInfo.wholeTaskCancelled,
      expectedParticipants: ledgerInfo.expectedParticipants,
      doneCount,
      unwaivedCancelledCount: ledgerInfo.unwaivedCancelledCount,
    })
  ) {
    task.autoStatus = "attention";
    task.attentionReason = "partial_cancelled";
    delete task.completedAt;
    task.effectiveStatus = task.manualOverride ? task.manualOverride.status : task.autoStatus;
  }
}

function stripTerminalEdges(task: BotGroupBoardTask): boolean {
  const nextEdges = task.edges.filter((e) => e.to !== "terminal");
  if (nextEdges.length === task.edges.length) return false;
  task.edges = nextEdges;
  return true;
}

function ensureTerminalDoneEdges(task: BotGroupBoardTask): boolean {
  if (task.steps.length === 0) return false;
  const hasOutgoing = new Set<string>();
  const existingTerminal = new Set<string>();
  for (const edge of task.edges) {
    if (edge.to === "terminal") {
      existingTerminal.add(edge.from);
    } else if (edge.from !== "origin") {
      hasOutgoing.add(edge.from);
    }
  }
  let added = false;
  for (const step of task.steps) {
    if (!hasOutgoing.has(step.id) && step.state === "done" && !existingTerminal.has(step.id)) {
      task.edges.push({ from: step.id, to: "terminal", tone: "done" });
      added = true;
    }
  }
  return added;
}

function pickLaterIso(a?: string, b?: string): string | undefined {
  const aMs = a ? Date.parse(a) : NaN;
  const bMs = b ? Date.parse(b) : NaN;
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) return bMs > aMs ? b : a;
  if (Number.isFinite(aMs)) return a;
  if (Number.isFinite(bMs)) return b;
  return a ?? b;
}

/**
 * 统一台账联动状态机（供 `syncGroupNow` 持久化收口与 `overlayTaskBoardRuntimeState` 运行时叠加共用）：
 * 1. 待人工拍板 / 等待输入（`attention / waiting_user`）
 * 2. 活跃执行 / 交棒空窗 / 并行待汇总（稳留 `running`，清除 `completedAt` 与 `terminal` 边）
 * 3. 异常终态 / 僵死超时 / 未豁免部分取消（`attention`）
 * 4. 合法终结（`done`，同步 `completedAt = max(task.updatedAt, snapshot.updatedAt)`）
 * 5. `manualOverride` 始终绝对优先。
 */
export function reconcileBoardTaskWithLedger(
  task: BotGroupBoardTask,
  snapshot: LedgerTaskBoardSnapshot | undefined,
  options: ReconcileBoardTaskOptions,
): boolean {
  const prevAuto = task.autoStatus;
  const prevReason = task.attentionReason;
  const prevCompletedAt = task.completedAt;
  const prevEffective = task.effectiveStatus;
  let edgeChanged = false;

  if (!snapshot) {
    task.effectiveStatus = task.manualOverride ? task.manualOverride.status : task.autoStatus;
    return task.effectiveStatus !== prevEffective;
  }

  const staleRunningMs = options.staleRunningMs ?? BOARD_LEDGER_STALE_RUNNING_MS;
  const activeWork = hasActiveLedgerWork(snapshot);
  const snapshotUpdatedMs = Date.parse(snapshot.updatedAt);
  const isSnapshotTimestampStale =
    !Number.isFinite(snapshotUpdatedMs)
    || options.nowMs - snapshotUpdatedMs >= staleRunningMs;
  const isStaleRunning =
    !options.hasLiveActivity
    && activeWork
    && isSnapshotTimestampStale;

  const hasWaitingStep = task.steps.some((s) => s.state === "waiting");
  const hasWaiting =
    Boolean(options.hasWaitingLiveActivity)
    || Boolean(options.hasUnresolvedAskUser)
    || hasWaitingStep
    || snapshot.hasPendingAsk
    || snapshot.status === "waiting_user";

  const doneCount = task.steps.filter((s) => s.state === "done").length;
  const hasDoneStep = doneCount > 0;
  const hasErrorLeaf = findLeafSteps(task.steps, task.edges).some((s) => s.state === "error");
  const isWholeTaskCancelled = snapshot.wholeTaskCancelled || snapshot.status === "cancelled";
  const isExplicitError =
    snapshot.status === "failed" || snapshot.status === "interrupted_by_restart";
  const isErrorOrInterrupted = isExplicitError || snapshot.status === "needs_attention";
  const isPartialCancelled = isPartialCancelledTask({
    wholeTaskCancelled: isWholeTaskCancelled,
    expectedParticipants: snapshot.expectedParticipants,
    doneCount,
    unwaivedCancelledCount: snapshot.unwaivedCancelledCount,
  });

  if (hasWaiting) {
    task.autoStatus = "attention";
    task.attentionReason = "waiting_user";
    delete task.completedAt;
    edgeChanged = stripTerminalEdges(task);
  } else if ((options.hasLiveActivity && !options.hasWaitingLiveActivity) || (activeWork && !isStaleRunning)) {
    task.autoStatus = "running";
    delete task.attentionReason;
    delete task.completedAt;
    edgeChanged = stripTerminalEdges(task);
  } else if (isWholeTaskCancelled) {
    // 已登记的整单停止优先于运行时按时长推断的“无人认领”占位。
    task.autoStatus = "attention";
    task.attentionReason = "error_interrupted";
    delete task.completedAt;
    edgeChanged = stripTerminalEdges(task);
  } else if (isPartialCancelled && !isExplicitError && !isStaleRunning) {
    task.autoStatus = "attention";
    task.attentionReason = "partial_cancelled";
    delete task.completedAt;
    edgeChanged = stripTerminalEdges(task);
  } else if (isErrorOrInterrupted || isStaleRunning || (hasErrorLeaf && snapshot.status !== "completed")) {
    task.autoStatus = "attention";
    task.attentionReason = "error_interrupted";
    delete task.completedAt;
    edgeChanged = stripTerminalEdges(task);
  } else if (snapshot.status === "running") {
    // 暂处无在途意图/回执/待汇总的短暂空窗：未超时前禁止仅凭历史 hasDoneStep 抢先跳 done；超时或时间戳非法降级 attention。
    if (isSnapshotTimestampStale) {
      task.autoStatus = "attention";
      task.attentionReason = "error_interrupted";
      delete task.completedAt;
      edgeChanged = stripTerminalEdges(task);
    } else if (!(task.autoStatus === "attention" && task.attentionReason === "unclaimed" && !hasDoneStep)) {
      task.autoStatus = "running";
      delete task.attentionReason;
      delete task.completedAt;
      edgeChanged = stripTerminalEdges(task);
    }
  } else if (snapshot.status === "completed") {
    task.autoStatus = "done";
    delete task.attentionReason;
    const nextCompletedAt = pickLaterIso(task.updatedAt, snapshot.updatedAt);
    if (nextCompletedAt) task.completedAt = nextCompletedAt;
    edgeChanged = ensureTerminalDoneEdges(task);
  }

  task.effectiveStatus = task.manualOverride ? task.manualOverride.status : task.autoStatus;
  return (
    edgeChanged
    || task.autoStatus !== prevAuto
    || task.attentionReason !== prevReason
    || task.completedAt !== prevCompletedAt
    || task.effectiveStatus !== prevEffective
  );
}

function recomputePersistedTaskState(task: BotGroupBoardTask, hasUnresolvedAskUser: boolean): void {
  const leafSteps = findLeafSteps(task.steps, task.edges);
  const hasErrorLeaf = leafSteps.some((s) => s.state === "error");
  const hasWaitingLeaf = hasUnresolvedAskUser || leafSteps.some((s) => s.state === "waiting");
  const hasUnclaimedLeaf = leafSteps.some((s) => s.state === "unclaimed");
  const hasDoneStep = task.steps.some((s) => s.state === "done");

  if (hasErrorLeaf) {
    task.autoStatus = "attention";
    task.attentionReason = "error_interrupted";
    delete task.completedAt;
  } else if (hasWaitingLeaf) {
    task.autoStatus = "attention";
    task.attentionReason = "waiting_user";
    delete task.completedAt;
  } else if (hasUnclaimedLeaf && !hasDoneStep) {
    task.autoStatus = "attention";
    task.attentionReason = "unclaimed";
    delete task.completedAt;
  } else if (hasDoneStep) {
    task.autoStatus = "done";
    delete task.attentionReason;
    // 多轮推进后完成，始终同步到最后一步真实完成时间（task.updatedAt），不保留早先第一波的旧 completedAt
    task.completedAt = task.updatedAt;
  } else {
    task.autoStatus = "running";
    delete task.attentionReason;
    delete task.completedAt;
  }

  task.effectiveStatus = task.manualOverride ? task.manualOverride.status : task.autoStatus;
}

export function findLeafSteps(steps: readonly BoardTaskStep[], edges: readonly BoardTaskEdge[]): BoardTaskStep[] {
  if (steps.length === 0) return [];
  const hasStepChild = new Set<string>();
  for (const e of edges) {
    if (e.from !== "origin" && e.to !== "terminal") {
      hasStepChild.add(e.from);
    }
  }
  const leaves = steps.filter((s) => !hasStepChild.has(s.id));
  return leaves.length > 0 ? leaves : [steps[steps.length - 1]!];
}

function buildParentMapFromEdges(edges: readonly BoardTaskEdge[]): Map<string, string[]> {
  const parents = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.from === "origin" || edge.to === "terminal") continue;
    const list = parents.get(edge.to) ?? [];
    list.push(edge.from);
    parents.set(edge.to, list);
  }
  return parents;
}

/**
 * 计算新步骤的父节点与列号（覆盖 bot 发言、stage_event 与实时 liveActivity 叠加）：
 * - 命中 stepMap 时直接挂在触发步骤之后（`max(parent.col) + 1`）；
 * - 未命中且已有非 unclaimed 步骤时，仅在「现有全在 col=0、仅由 rootSeq 触发且该成员尚未在 col=0 出现」时保持 col=0 并行；
 *   其余场景（fan-in 汇总、同成员续发、拍板/追问后新一波推进）一律接在当前活跃叶子之后并递增列号。
 */
function resolveNextStepParentsAndCol(input: {
  rootSeq: number;
  sourceSeqs: readonly number[];
  senderBotId?: string;
  steps: readonly BoardTaskStep[];
  edges: readonly BoardTaskEdge[];
  stepBySeq: ReadonlyMap<number, BoardTaskStep>;
}): { parentSteps: BoardTaskStep[]; col: number } {
  const directParents = input.sourceSeqs
    .map((seq) => input.stepBySeq.get(seq))
    .filter((step): step is BoardTaskStep => Boolean(step));
  if (directParents.length > 0) {
    return {
      parentSteps: directParents,
      col: Math.max(...directParents.map((s) => s.col)) + 1,
    };
  }

  const nonUnclaimed = input.steps.filter((s) => s.state !== "unclaimed");
  if (nonUnclaimed.length === 0) {
    return { parentSteps: [], col: 0 };
  }

  const allAtColZero = nonUnclaimed.every((s) => s.col === 0);
  const onlyRootTrigger =
    input.sourceSeqs.length > 0
    && input.sourceSeqs.every((seq) => seq === input.rootSeq);
  const notYetInColZero =
    Boolean(input.senderBotId)
    && !nonUnclaimed.some((s) => s.col === 0 && s.botId === input.senderBotId);

  if (allAtColZero && onlyRootTrigger && notYetInColZero && !nonUnclaimed.some(s => s.state === "error")) {
    return { parentSteps: [], col: 0 };
  }

  const leafSteps = findLeafSteps(nonUnclaimed, input.edges);
  return {
    parentSteps: leafSteps,
    col: Math.max(...leafSteps.map((s) => s.col)) + 1,
  };
}

/** 先基于最新 parentMap 生成步骤与连线，再按真实叶子推导任务态并补齐终态边，防止旧边缓存误锁状态。 */
function syncTaskGraphAndStatus(
  task: BotGroupBoardTask,
  parentMap: ReadonlyMap<string, string[]>,
  hasUnresolvedAskUser: boolean,
): void {
  const preNormalized = normalizeStepColumnsAndEdges(task.steps, parentMap, "running");
  task.steps = preNormalized.steps;
  task.edges = preNormalized.edges;
  recomputePersistedTaskState(task, hasUnresolvedAskUser);
  if (task.autoStatus === "done") {
    const withTerminal = normalizeStepColumnsAndEdges(task.steps, parentMap, "done");
    task.steps = withTerminal.steps;
    task.edges = withTerminal.edges;
  }
}

export function closeSettledBoardSteps(task: BotGroupBoardTask, settled: ReadonlySet<number>): void {
  for (const step of task.steps) {
    if (step.state === "waiting" && step.seq !== undefined && settled.has(step.seq)) step.state = "done";
  }
  syncTaskGraphAndStatus(task, buildParentMapFromEdges(task.edges), task.steps.some((s) => s.state === "waiting"));
}

function resolveTargetTaskForTrigger(
  triggerSeqs: readonly number[],
  seqToTaskId: ReadonlyMap<number, string>,
  tasksById: ReadonlyMap<string, BotGroupBoardTask>,
  eventCreatedAtMs: number,
): BotGroupBoardTask | undefined {
  let matchedTask: BotGroupBoardTask | undefined;
  for (const seq of triggerSeqs) {
    const taskId = seqToTaskId.get(seq);
    if (!taskId) continue;
    const candidate = tasksById.get(taskId);
    if (!candidate) continue;
    if (!matchedTask || candidate.rootSeq >= matchedTask.rootSeq) {
      matchedTask = candidate;
    }
  }
  if (matchedTask) return matchedTask;

  // 兼容缺少 sourceMessageSeqs 的早期消息：回溯 30 分钟内最近一条未归档需求。
  let fallback: BotGroupBoardTask | undefined;
  for (const task of tasksById.values()) {
    if (task.effectiveStatus === "ignored") continue;
    const updatedMs = Date.parse(task.updatedAt);
    if (Number.isFinite(updatedMs) && eventCreatedAtMs - updatedMs > BOARD_AUTO_MERGE_WINDOW_MS) {
      continue;
    }
    if (!fallback || task.latestSeq > fallback.latestSeq) {
      fallback = task;
    }
  }
  return fallback;
}

export const BARE_CONTINUE = /^(?:@\S+\s+)?(?:继续|继续推进|接着做|继续做|重新跑|重试)[。！!]?$/u;
export const NEW_TASK = /^(?:@\S+\s+)*(?:新需求|新功能|新问题|新\s*bug|另一个|另外|另开|独立任务)/iu;
export const CONTINUE_WINDOW_MS = 7 * 24 * 60 * 60_000;

export function isInterruptedTask(task: BotGroupBoardTask) {
  return task.effectiveStatus === "attention"
    && (task.attentionReason === "error_interrupted" || task.attentionReason === "partial_cancelled");
}

function findMergeTargetTask(
  msg: BotGroupMessage,
  tasksById: ReadonlyMap<string, BotGroupBoardTask>,
  seqToTaskId: ReadonlyMap<number, string>,
  memberByBotId: ReadonlyMap<string, BoardMemberProfile>,
): BotGroupBoardTask | undefined {
  if (msg.meta?.forcedInterrupt === true || msg.meta?.dispatchedFrom != null) return undefined;
  // 定向拍板不受时间窗限制；找不到明确指定的目标时不能退到另一条需求。
  const askSeq = decisionAskSeq(msg);
  if (askSeq !== undefined) return tasksById.get(seqToTaskId.get(askSeq) ?? "");
  const msgMs = Date.parse(msg.createdAt);
  if (!Number.isFinite(msgMs)) return undefined;
  const root = msg.meta?.continueTaskRootSeq;
  if (root !== undefined) {
    if (typeof root !== "number" || !Number.isSafeInteger(root) || root <= 0) return undefined;
    const target = tasksById.get(seqToTaskId.get(root) ?? "");
    if (!target || target.rootSeq !== root || target.effectiveStatus === "ignored") return undefined;
    const age = msgMs - Date.parse(target.updatedAt);
    return age >= 0 && (target.effectiveStatus !== "done" || age <= 60 * 60_000) ? target : undefined;
  }

  if (NEW_TASK.test(msg.content.trim())) return undefined;
  const quoteSeq = (msg.meta?.quote as { seq?: number } | undefined)?.seq;
  if (quoteSeq !== undefined) {
    const quoted = tasksById.get(seqToTaskId.get(quoteSeq) ?? "");
    return quoted && (quoted.effectiveStatus === "running" || isInterruptedTask(quoted)) ? quoted : undefined;
  }
  const bare = BARE_CONTINUE.test(msg.content.trim()) && !msg.attachments?.length;
  const ids = new Set<string>();
  // busyDeferredBotIds 仅说明成员忙碌，只有真实插话或插话降级才携带续接意图。
  for (const list of [msg.meta?.steeredBotIds, msg.meta?.steerFallbackBotIds]) {
    if (Array.isArray(list)) for (const id of list) if (typeof id === "string" && id.trim()) ids.add(id.trim());
  }
  const directed = ids.size > 0;
  const decision = isAskUserDecisionMessage(msg);
  const short = isShortConfirmationMessage(msg);
  if (!directed && !decision && !short && !bare) return undefined;
  // 忙碌队列也承载独立新任务，明确另起的话题不能仅凭同一接收人归并。
  if (!directed) {
    const owner = resolveInitialOwner(msg, memberByBotId);
    if (owner?.botId) ids.add(owner.botId);
  }

  let best: BotGroupBoardTask | undefined;
  let bestRank = -1;
  let bestTime = -Infinity;
  for (const task of tasksById.values()) {
    const done = task.effectiveStatus === "done";
    if (task.effectiveStatus === "ignored" || (done && directed && !short && !decision)) continue;
    const updated = Date.parse(task.updatedAt);
    const age = msgMs - updated;
    const resume = bare && isInterruptedTask(task);
    if (!(age >= 0 && age <= (done ? BOARD_DONE_FOLLOWUP_MS : resume ? CONTINUE_WINDOW_MS : BOARD_AUTO_MERGE_WINDOW_MS))) continue;
    const matches = ids.size > 0 && ((task.owner?.botId && ids.has(task.owner.botId))
      || task.steps.some(step => step.botId && ids.has(step.botId)));
    const rank = resume ? 4 : done ? 0 : decision && !directed && task.attentionReason === "waiting_user" ? 3 : matches ? 2 : 1;
    if (rank > bestRank || (rank === bestRank && (updated > bestTime
      || (updated === bestTime && task.latestSeq > (best?.latestSeq ?? 0))))) {
      best = task;
      bestRank = rank;
      bestTime = updated;
    }
  }
  return best;
}

/**
 * 零 LLM Token 增量投影引擎：
 * - 将新增群消息增量折叠入持久化任务列表，保留既有 `manualOverride` 与 `mergeGroupId`；
 * - 30 分钟内自动归并 `ask_user` 拍板回复与 ≤12 字纯确认语，不产生噪音假需求。
 */
export function projectGroupTaskBoardIncremental(input: {
  group: Pick<BotGroupConfig, "id" | "name">;
  messages: readonly BotGroupMessage[];
  memberByBotId: ReadonlyMap<string, BoardMemberProfile>;
  existingTasks?: readonly BotGroupBoardTask[];
}): { tasks: BotGroupBoardTask[]; lastProjectedSeq: number; changed: boolean } {
  const tasksById = new Map<string, BotGroupBoardTask>();
  const seqToTaskId = new Map<number, string>();
  const stepParentsByTaskId = new Map<string, Map<string, string[]>>();
  const stepBySeqByTaskId = new Map<string, Map<number, BoardTaskStep>>();
  const unresolvedAskByTaskId = new Map<string, boolean>();
  let lastProjectedSeq = 0;

  for (const existing of input.existingTasks ?? []) {
    const cloned: BotGroupBoardTask = {
      ...existing,
      groupName: input.group.name,
      mergedMessageSeqs: [...existing.mergedMessageSeqs],
      steps: existing.steps.map((s) => ({ ...s })),
      edges: existing.edges.map((e) => ({ ...e })),
    };
    tasksById.set(cloned.id, cloned);
    seqToTaskId.set(cloned.rootSeq, cloned.id);
    for (const mSeq of cloned.mergedMessageSeqs) seqToTaskId.set(mSeq, cloned.id);
    const stepMap = new Map<number, BoardTaskStep>();
    for (const step of cloned.steps) {
      if (step.seq !== undefined) {
        seqToTaskId.set(step.seq, cloned.id);
        stepMap.set(step.seq, step);
      }
    }
    stepBySeqByTaskId.set(cloned.id, stepMap);
    stepParentsByTaskId.set(cloned.id, buildParentMapFromEdges(cloned.edges));
    unresolvedAskByTaskId.set(
      cloned.id,
      cloned.autoStatus === "attention" && cloned.attentionReason === "waiting_user",
    );
    if (cloned.latestSeq > lastProjectedSeq) lastProjectedSeq = cloned.latestSeq;
  }

  let changed = false;
  const sorted = [...input.messages].sort((a, b) => a.seq - b.seq);

  for (const msg of sorted) {
    if (msg.seq > lastProjectedSeq) {
      lastProjectedSeq = msg.seq;
      changed = true;
    }
    if (isBotGroupProgressMessage(msg)) continue;

    if (msg.senderType === "user" && msg.kind === "chat") {
      const mergeTarget = findMergeTargetTask(msg, tasksById, seqToTaskId, input.memberByBotId);
      if (mergeTarget) {
        const askSeq = decisionAskSeq(msg);
        if (!mergeTarget.mergedMessageSeqs.includes(msg.seq)) {
          mergeTarget.mergedMessageSeqs.push(msg.seq);
        }
        mergeTarget.latestSeq = Math.max(mergeTarget.latestSeq, msg.seq);
        mergeTarget.updatedAt = maxIsoTime(mergeTarget.updatedAt, msg.createdAt);
        seqToTaskId.set(msg.seq, mergeTarget.id);
        unresolvedAskByTaskId.set(mergeTarget.id, false);
        // 续接只关联需求，单纯插话或催办不能替管理员核销待拍板卡片。
        const confirms = isAskUserDecisionMessage(msg)
          || (isShortConfirmationMessage(msg) && !/^\s*@[^\s]+\s*$/u.test(msg.content));
        if (confirms) {
          for (const step of mergeTarget.steps) {
            if (step.state === "waiting" && (askSeq === undefined || step.seq === askSeq)) step.state = "done";
          }
        }
        const parentMap = stepParentsByTaskId.get(mergeTarget.id) ?? new Map<string, string[]>();
        if (mergeTarget.steps.some((step) => step.state === "waiting")) {
          unresolvedAskByTaskId.set(mergeTarget.id, true);
          syncTaskGraphAndStatus(mergeTarget, parentMap, true);
          changed = true;
          continue;
        }
        const normalized = normalizeStepColumnsAndEdges(mergeTarget.steps, parentMap, "running");
        mergeTarget.steps = normalized.steps;
        mergeTarget.edges = normalized.edges;
        mergeTarget.autoStatus = "running";
        delete mergeTarget.attentionReason;
        delete mergeTarget.completedAt;
        mergeTarget.effectiveStatus = mergeTarget.manualOverride
          ? mergeTarget.manualOverride.status
          : mergeTarget.autoStatus;
        changed = true;
        continue;
      }

      const taskId = `bt_${input.group.id}_${msg.seq}`;
      if (tasksById.has(taskId)) continue;
      const { title, fullTitle } = cleanBoardTaskTitle(msg.content, msg.attachments);
      const dispatchedFromRaw = msg.meta?.dispatchedFrom as
        | BotGroupBoardTask["dispatchedFrom"]
        | undefined;
      const dispatchedFrom =
        dispatchedFromRaw?.sourceBotName && dispatchedFromRaw?.dispatchId
          ? {
              ...dispatchedFromRaw,
              sourceBotName: dispatchedFromRaw.sourceBotName,
              dispatchId: dispatchedFromRaw.dispatchId,
            }
          : undefined;
      const owner = resolveInitialOwner(msg, input.memberByBotId);

      const created: BotGroupBoardTask = {
        id: taskId,
        groupId: input.group.id,
        groupName: input.group.name,
        rootSeq: msg.seq,
        latestSeq: msg.seq,
        mergedMessageSeqs: [],
        title,
        fullTitle,
        ...(dispatchedFrom ? { dispatchedFrom } : {}),
        autoStatus: "running",
        effectiveStatus: "running",
        ...(owner ? { owner } : {}),
        steps: [],
        edges: [],
        createdAt: msg.createdAt,
        updatedAt: msg.createdAt,
      };
      tasksById.set(taskId, created);
      seqToTaskId.set(msg.seq, taskId);
      stepParentsByTaskId.set(taskId, new Map());
      stepBySeqByTaskId.set(taskId, new Map());
      unresolvedAskByTaskId.set(taskId, false);
      changed = true;
      continue;
    }

    if (msg.senderType === "bot" && msg.kind === "chat") {
      const sourceSeqs = Array.isArray(msg.meta?.sourceMessageSeqs)
        ? (msg.meta.sourceMessageSeqs as unknown[]).filter(
            (n): n is number => typeof n === "number" && Number.isFinite(n),
          )
        : [];
      const targetTask = resolveTargetTaskForTrigger(
        sourceSeqs,
        seqToTaskId,
        tasksById,
        Date.parse(msg.createdAt) || Date.now(),
      );
      if (!targetTask) continue;

      seqToTaskId.set(msg.seq, targetTask.id);
      const stepMap = stepBySeqByTaskId.get(targetTask.id)!;
      const parentMap = stepParentsByTaskId.get(targetTask.id)!;
      const stepId = `${input.group.id}:${targetTask.rootSeq}:${msg.seq}:${msg.senderBotId ?? "bot"}`;
      if (targetTask.steps.some((s) => s.id === stepId)) continue;

      const { parentSteps, col } = resolveNextStepParentsAndCol({
        rootSeq: targetTask.rootSeq,
        sourceSeqs,
        senderBotId: msg.senderBotId,
        steps: targetTask.steps,
        edges: targetTask.edges,
        stepBySeq: stepMap,
      });
      const member = resolveMemberProfile(
        msg.senderBotId,
        msg.senderName,
        msg.senderIsLead,
        input.memberByBotId,
      );
      const isInterrupted = msg.meta?.interrupted === true;
      const isAskUser = msg.meta?.askUser === true && !isInterrupted
        && msg.meta.askUserStatus !== "resolved" && msg.meta.askUserStatus !== "dismissed";
      const state: BoardStepState = isInterrupted
        ? "error"
        : isAskUser
          ? "waiting"
          : "done";
      const usageDuration = typeof (msg.meta?.usage as { durationMs?: unknown } | undefined)?.durationMs === "number"
        ? Math.max(0, Math.round((msg.meta!.usage as { durationMs: number }).durationMs))
        : undefined;
      const artifact = extractDeliverableArtifact(msg);
      const summary = summarizeReplyContent(msg.content);

      const nextStep: BoardTaskStep = {
        id: stepId,
        col,
        ...(member.botId ? { botId: member.botId } : {}),
        name: member.name,
        roleLabel: member.roleLabel,
        ...(member.avatar ? { avatar: member.avatar } : {}),
        state,
        ...(isPermissionDenied(msg.meta?.failureReason) ? { permissionDenied: true } : {}),
        seq: msg.seq,
        at: msg.createdAt,
        ...(usageDuration !== undefined ? { durationMs: usageDuration } : {}),
        summary,
        ...(artifact ? { artifact } : {}),
      };

      // 移除虚拟未认领占位节点；非 waiting 的正式发言到来时，自动将任务内早先过期 waiting 步骤闭环为 done。
      targetTask.steps = targetTask.steps.filter((s) => s.state !== "unclaimed");
      if (state === "done" && msg.meta?.askUser !== true) {
        for (const prevStep of targetTask.steps) {
          if (prevStep.state === "waiting") {
            prevStep.state = "done";
          }
        }
      }
      targetTask.steps.push(nextStep);
      stepMap.set(msg.seq, nextStep);
      parentMap.set(stepId, parentSteps.map((p) => p.id));

      targetTask.latestSeq = Math.max(targetTask.latestSeq, msg.seq);
      targetTask.updatedAt = maxIsoTime(targetTask.updatedAt, msg.createdAt);
      targetTask.owner = {
        ...(member.botId ? { botId: member.botId } : {}),
        name: member.name,
        ...(member.avatar ? { avatar: member.avatar } : {}),
      };
      if (state !== "error") {
        targetTask.summary = summary;
      }
      if (artifact) {
        targetTask.artifact = artifact;
      }
      // 重放已核销卡片时，同任务的其他待拍板仍然有效。
      const stillWaiting = isAskUser || targetTask.steps.some((step) => step.state === "waiting");
      unresolvedAskByTaskId.set(targetTask.id, stillWaiting);
      syncTaskGraphAndStatus(targetTask, parentMap, stillWaiting);
      changed = true;
      continue;
    }

    if (msg.senderType === "system" && msg.kind === "stage_event") {
      const terminal = msg.meta?.handoffTerminal;
      const isErrorTerminal = terminal === "failed" || terminal === "interrupted";
      const isAllPassed = msg.meta?.allPassedFallback === true;
      if (!isErrorTerminal && !isAllPassed) continue;

      const sourceSeqs = Array.isArray(msg.meta?.sourceMessageSeqs)
        ? (msg.meta.sourceMessageSeqs as unknown[]).filter(
            (n): n is number => typeof n === "number" && Number.isFinite(n),
          )
        : [];
      const targetTask = resolveTargetTaskForTrigger(
        sourceSeqs,
        seqToTaskId,
        tasksById,
        Date.parse(msg.createdAt) || Date.now(),
      );
      if (!targetTask) continue;

      const stepMap = stepBySeqByTaskId.get(targetTask.id)!;
      const parentMap = stepParentsByTaskId.get(targetTask.id)!;
      const botId = typeof msg.meta?.botId === "string" ? msg.meta.botId : undefined;
      const stepId = `${input.group.id}:${targetTask.rootSeq}:${msg.seq}:${botId ?? "system"}`;
      if (targetTask.steps.some((s) => s.id === stepId)) continue;

      if (isErrorTerminal) {
        const { parentSteps, col } = resolveNextStepParentsAndCol({
          rootSeq: targetTask.rootSeq,
          sourceSeqs,
          senderBotId: botId,
          steps: targetTask.steps,
          edges: targetTask.edges,
          stepBySeq: stepMap,
        });
        const member = resolveMemberProfile(botId, msg.senderName, undefined, input.memberByBotId);
        const errStep: BoardTaskStep = {
          id: stepId,
          col,
          ...(member.botId ? { botId: member.botId } : {}),
          name: member.name,
          roleLabel: member.roleLabel,
          ...(member.avatar ? { avatar: member.avatar } : {}),
          state: "error",
          ...(isPermissionDenied(msg.meta?.failureReason) ? { permissionDenied: true } : {}),
          seq: msg.seq,
          at: msg.createdAt,
          summary: formatBoardFailureSummary(
            msg.meta?.failureReason,
            msg.meta?.failureDetail,
            msg.content,
          ),
        };
        targetTask.steps.push(errStep);
        parentMap.set(stepId, parentSteps.map((p) => p.id));
        targetTask.latestSeq = Math.max(targetTask.latestSeq, msg.seq);
        targetTask.updatedAt = maxIsoTime(targetTask.updatedAt, msg.createdAt);
        syncTaskGraphAndStatus(targetTask, parentMap, unresolvedAskByTaskId.get(targetTask.id) === true);
        changed = true;
      } else if (isAllPassed && targetTask.steps.length === 0) {
        const unclaimedStep: BoardTaskStep = {
          id: stepId,
          col: 0,
          name: "待认领",
          roleLabel: "待接单",
          state: "unclaimed",
          seq: msg.seq,
          at: msg.createdAt,
          summary: summarizeReplyContent(msg.content),
        };
        targetTask.steps.push(unclaimedStep);
        parentMap.set(stepId, []);
        targetTask.latestSeq = Math.max(targetTask.latestSeq, msg.seq);
        targetTask.updatedAt = maxIsoTime(targetTask.updatedAt, msg.createdAt);
        syncTaskGraphAndStatus(targetTask, parentMap, false);
        changed = true;
      }
    }
  }

  return {
    tasks: [...tasksById.values()],
    lastProjectedSeq,
    changed,
  };
}

/**
 * 动态叠加内存 `liveActivity`（running/queued/waiting）与 120s `unclaimed` 超时判定（纯只读、零刷盘）：
 * - 始终保持 `manualOverride` 高于自动规则（不覆写用户已校准的 `done`/`ignored`）。
 */
export function overlayTaskBoardRuntimeState(input: {
  group: Pick<BotGroupConfig, "id" | "name"> & Partial<Pick<BotGroupConfig, "enabled">>;
  tasks: readonly BotGroupBoardTask[];
  liveActivities: readonly BotGroupLiveMemberActivity[];
  memberByBotId: ReadonlyMap<string, BoardMemberProfile>;
  nowMs: number;
  ledgerSnapshots?: ReadonlyMap<number, LedgerTaskBoardSnapshot>;
  staleRunningMs?: number;
}): BotGroupBoardTask[] {
  const cloned = input.tasks.map((task) => ({
    ...task,
    groupName: input.group.name,
    mergedMessageSeqs: [...task.mergedMessageSeqs],
    steps: task.steps.map((s) => ({ ...s })),
    edges: task.edges.map((e) => ({ ...e })),
  }));

  const seqToTask = new Map<number, BotGroupBoardTask>();
  for (const task of cloned) {
    seqToTask.set(task.rootSeq, task);
    for (const seq of task.mergedMessageSeqs) seqToTask.set(seq, task);
    for (const step of task.steps) {
      if (step.seq !== undefined) seqToTask.set(step.seq, task);
    }
  }

  const liveMatchedTaskIds = new Set<string>();
  const activitiesByTaskId = new Map<string, BotGroupLiveMemberActivity[]>();
  for (const live of input.liveActivities) {
    const seqs = live.sourceMessageSeqs ?? [];
    let targetTask: BotGroupBoardTask | undefined;
    for (const seq of seqs) {
      const candidate = seqToTask.get(seq);
      if (candidate && (!targetTask || candidate.rootSeq >= targetTask.rootSeq)) {
        targetTask = candidate;
      }
    }
    if (!targetTask) {
      // 若实时活动未携带 sourceMessageSeqs，回落匹配最近一条未归档需求。
      for (const task of cloned) {
        if (task.effectiveStatus === "ignored") continue;
        if (!targetTask || task.latestSeq > targetTask.latestSeq) {
          targetTask = task;
        }
      }
    }
    if (!targetTask) continue;
    liveMatchedTaskIds.add(targetTask.id);
    const list = activitiesByTaskId.get(targetTask.id) ?? [];
    list.push(live);
    activitiesByTaskId.set(targetTask.id, list);
  }

  const enabled = new Set([...input.memberByBotId.values()].filter(m => m.enabled !== false).map(m => m.botId));
  for (const task of cloned) {
    const liveList = activitiesByTaskId.get(task.id) ?? [];
    if (liveList.length > 0) {
      const parentMap = buildParentMapFromEdges(task.edges);
      const stepBySeq = new Map<number, BoardTaskStep>();
      for (const step of task.steps) {
        if (step.seq !== undefined) stepBySeq.set(step.seq, step);
      }
      // 清除未认领占位节点并基于既有步骤快照叠加本轮实时活动（保留同波并行同列）。
      const hasWaiting = liveList.some(
        (l) => l.status === "waiting_approval" || l.status === "waiting_input",
      );
      const baseStepsBeforeLive = task.steps.filter((s) => s.state !== "unclaimed");
      if (!hasWaiting) {
        for (const prevStep of baseStepsBeforeLive) {
          if (prevStep.state === "waiting") prevStep.state = "done";
        }
      }
      const nextSteps = [...baseStepsBeforeLive];

      for (const live of liveList) {
        const { parentSteps, col } = resolveNextStepParentsAndCol({
          rootSeq: task.rootSeq,
          sourceSeqs: live.sourceMessageSeqs ?? [],
          senderBotId: live.botId,
          steps: baseStepsBeforeLive,
          edges: task.edges,
          stepBySeq,
        });
        const state: BoardStepState =
          live.status === "waiting_approval" || live.status === "waiting_input"
            ? "waiting"
            : live.status === "queued"
              ? "queued"
              : "running";
        const member = resolveMemberProfile(live.botId, live.botName, live.isLead, input.memberByBotId);
        const nowIso = Number.isFinite(input.nowMs) ? new Date(input.nowMs).toISOString() : new Date().toISOString();
        const liveAt = live.startedAt || nowIso;
        const startedMs = live.startedAt ? Date.parse(live.startedAt) : NaN;
        const durationMs = Number.isFinite(startedMs) ? Math.max(0, input.nowMs - startedMs) : undefined;
        const summaryText = live.pendingApproval?.summary
          || live.pendingInput?.questions?.[0]?.question
          || live.label
          || (state === "queued" ? "排队等待执行…" : "正在处理…");
        const stepId = `${input.group.id}:${task.rootSeq}:live:${live.botId}`;
        nextSteps.push({
          id: stepId,
          col,
          botId: live.botId,
          name: member.name,
          roleLabel: member.roleLabel,
          ...(member.avatar || live.botAvatar ? { avatar: member.avatar ?? live.botAvatar } : {}),
          state,
          at: liveAt,
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(live.startedAt ? { startedAt: live.startedAt } : {}),
          summary: truncateChars(summaryText.replace(/\s+/g, " ").trim(), 120),
        });
        parentMap.set(stepId, parentSteps.map((p) => p.id));
      }

      // 将正在执行的任务 updatedAt 单调推进至 max(existingUpdatedAt, latestLiveMs, nowMs)，保证按最后一步时间稳居最前
      const latestLiveMs = nextSteps.reduce((maxMs, step) => {
        const stepMs = Date.parse(step.at ?? "");
        return Number.isFinite(stepMs) && stepMs > maxMs ? stepMs : maxMs;
      }, 0);
      const existingUpdatedMs = Date.parse(task.updatedAt);
      const effectiveUpdatedMs = Math.max(
        Number.isFinite(existingUpdatedMs) ? existingUpdatedMs : 0,
        latestLiveMs,
        Number.isFinite(input.nowMs) ? input.nowMs : 0,
      );
      if (effectiveUpdatedMs > 0) {
        task.updatedAt = new Date(effectiveUpdatedMs).toISOString();
      }

      task.autoStatus = hasWaiting ? "attention" : "running";
      if (hasWaiting) {
        task.attentionReason = "waiting_user";
      } else {
        delete task.attentionReason;
      }
      delete task.completedAt;
      const firstLive = liveList.find((l) => l.status !== "queued") ?? liveList[0]!;
      const ownerMember = resolveMemberProfile(firstLive.botId, firstLive.botName, firstLive.isLead, input.memberByBotId);
      task.owner = {
        botId: firstLive.botId,
        name: ownerMember.name,
        ...(ownerMember.avatar || firstLive.botAvatar ? { avatar: ownerMember.avatar ?? firstLive.botAvatar } : {}),
      };
      const normalized = normalizeStepColumnsAndEdges(nextSteps, parentMap, task.autoStatus);
      task.steps = normalized.steps;
      task.edges = normalized.edges;
    } else if (task.steps.length === 0 && !liveMatchedTaskIds.has(task.id)) {
      const createdMs = Date.parse(task.createdAt);
      const elapsedMs = Number.isFinite(createdMs) ? input.nowMs - createdMs : 0;
      if (elapsedMs >= BOARD_UNCLAIMED_TIMEOUT_MS) {
        task.autoStatus = "attention";
        task.attentionReason = "unclaimed";
        delete task.completedAt;
        const unclaimedAt = Number.isFinite(createdMs)
          ? new Date(createdMs + BOARD_UNCLAIMED_TIMEOUT_MS).toISOString()
          : task.updatedAt;
        const unclaimedStep: BoardTaskStep = {
          id: `${input.group.id}:${task.rootSeq}:live:unclaimed`,
          col: 0,
          name: "待认领",
          roleLabel: "待接单",
          state: "unclaimed",
          at: unclaimedAt,
          summary: "发送超过 2 分钟尚无成员认领或回应",
        };
        task.steps = [unclaimedStep];
        task.edges = [{ from: "origin", to: unclaimedStep.id, tone: "waiting" }];
      } else {
        task.autoStatus = "running";
        delete task.attentionReason;
      }
    }

    // 若已传入台账内存摘要，按统一状态机阻断交棒空窗/待汇总误跳 done，并处理僵死/异常/部分取消防卡死。
    const snapshot = input.ledgerSnapshots && resolveTaskLedgerSnapshot(task, input.ledgerSnapshots);
    if (snapshot) {
      const hasWaitingLiveActivity = liveList.some(
        (l) => l.status === "waiting_approval" || l.status === "waiting_input",
      );
      reconcileBoardTaskWithLedger(task, snapshot, {
        hasLiveActivity: liveList.length > 0,
        hasWaitingLiveActivity,
        nowMs: input.nowMs,
        staleRunningMs: input.staleRunningMs,
      });
    }

    // manualOverride 始终优先于自动规则。
    task.effectiveStatus = task.manualOverride ? task.manualOverride.status : task.autoStatus;
    Object.assign(task, evaluateTaskResumeEligibility(task, {
      snapshot, groupEnabled: input.group.enabled !== false, enabledMemberCount: enabled.size,
      hasLiveActivity: liveList.length > 0, nowMs: input.nowMs, staleRunningMs: input.staleRunningMs,
      synthesizerEnabled: !!snapshot?.synthesizerBotId && enabled.has(snapshot.synthesizerBotId),
    }));
  }

  return cloned;
}

/** 仅在运行时投影，客户端与写入前的资格复核共用同一判定。 */
export function evaluateTaskResumeEligibility(task: BotGroupBoardTask, ctx: {
  snapshot?: LedgerTaskBoardSnapshot;
  groupEnabled: boolean;
  enabledMemberCount: number;
  hasLiveActivity: boolean;
  nowMs: number;
  staleRunningMs?: number;
  synthesizerEnabled?: boolean;
}): Pick<BotGroupBoardTask, "canResume" | "resumeBlockReason" | "resumeStrategy"> {
  const block = (resumeBlockReason: BoardTaskResumeBlockReason) => ({ canResume: false, resumeBlockReason });
  const s = ctx.snapshot;
  if (task.effectiveStatus === "ignored" || task.manualOverride?.status === "ignored") return block("ignored");
  if (task.effectiveStatus === "done" || task.manualOverride?.status === "done") return block("already_done");
  if (task.effectiveStatus === "running") return block("already_running");
  if (task.attentionReason === "waiting_user" || s?.hasPendingAsk || s?.status === "waiting_user"
      || task.steps.some(step => step.state === "waiting")) return block("waiting_user");
  if (ctx.hasLiveActivity || (s?.status === "running"
      && ctx.nowMs - Date.parse(s.updatedAt) < (ctx.staleRunningMs ?? BOARD_LEDGER_STALE_RUNNING_MS))) return block("already_running");
  if (task.attentionReason === "unclaimed") return block("unclaimed");
  if (!ctx.groupEnabled) return block("group_disabled");
  if (!ctx.enabledMemberCount) return block("no_available_member");
  if (s?.hasUncertainIntent) return block("uncertain_handoff");
  if (s?.isManuallySettled) return block("manually_settled");
  const error = [...task.steps].reverse().find(step => step.state === "error");
  if (s?.isPermissionDenied || isPermissionDenied(s?.attentionReason) || error?.permissionDenied
      || /\b(?:capability_denied|workspace_not_allowed)\b/.test(error?.summary ?? "")) return block("permission_denied");
  if (isLimitAttention(s?.attentionReason) && (s?.pauseExtensionCount ?? 0) >= BOTGROUP_MAX_PAUSE_EXTENSIONS)
    return block("extension_limit_reached");
  if (!isInterruptedTask(task)) return { canResume: false };
  const retry = task.attentionReason === "error_interrupted" && s?.canRetrySynthesis && ctx.synthesizerEnabled !== false;
  return { canResume: true, resumeStrategy: retry ? "retry_synthesis" : "continue_task" };
}
