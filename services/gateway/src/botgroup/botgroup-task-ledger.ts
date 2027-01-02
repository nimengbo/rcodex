import type { QualityCheckContext } from "./botgroup-quality-check.js";
import type {WorkReview} from "./botgroup-work-review.js";
import { bindReceipt, closeReceipts, type HandoffReceipt } from "./botgroup-handoff-receipt.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { assertValidGroupId, BOTGROUP_MAX_PAUSE_EXTENSIONS, BotGroupValidationError, type BotGroupTaskId, type BotGroupTaskIdentity } from "./botgroup-types.js";
import type { BranchEvidence, SynthesisEvidence } from "./botgroup-action-arbiter.js";
import type { BotGroupWaveAutoForwardSpec } from "./botgroup-scheduling-coalesce.js";
export interface BotGroupTaskLedgerOptions {
  onCommitted?: (file: BotGroupTaskLedgerFile) => void;
  /** 整任务成功滚动归档并完成热台账原子落盘后回调（供附属存储清理终态记录）。 */
  onTasksArchived?: (taskIds: string[]) => void;
  /** 热台账触发滚动归档的软水位（默认 4 MiB）。 */
  softThresholdBytes?: number;
  /** 单个冷归档卷滚动分卷上限（默认 16 MiB）。 */
  archiveRollBytes?: number;
  /** 不可迁出的全活跃热台账告警水位（默认 8 MiB，仅告警不拒单）。 */
  warnBytes?: number;
  /** 过期无人续跑的 interrupted_by_restart 与外部终态任务安全淘汰窗口（默认 7 天）。 */
  staleTaskArchiveAgeMs?: number;
  /** 可选时钟注入（供测试验证 7 天边界）。 */
  nowMs?: () => number;
}

export interface BotGroupTaskLedgerArchiveTaskEntry {
  archivedAt: string;
  groupId: string;
  kind: "task";
  taskId: BotGroupTaskId;
  task: PersistedTaskRecord;
}

export interface BotGroupTaskLedgerArchiveWavesEntry {
  archivedAt: string;
  groupId: string;
  kind: "waves";
  taskId: BotGroupTaskId;
  waves: Record<string, PersistedWaveRecord>;
  intents: PersistedDispatchIntent[];
  prunedResultSeqs: number[];
}

export type BotGroupTaskLedgerArchiveEntry =
  | BotGroupTaskLedgerArchiveTaskEntry
  | BotGroupTaskLedgerArchiveWavesEntry;

export interface BotGroupTaskLedgerFile {
  schemaVersion: 1;
  groupId: string;
  updatedAt: string;
  revision: number;
  /** 热活跃任务台账；超软水位（默认 4 MiB）时自动滚动归档至 NDJSON 冷卷，零硬拒单 */
  tasks: Record<BotGroupTaskId, PersistedTaskRecord>;
  /** 独立持久化去重凭据，不依赖看板 300 条/30 天裁剪（保留最近 2000 条，超限静默滑动轮换） */
  deliveredCallbacks: Array<{
    key: string; // `${dispatchId}:${finalMessageSeq}`
    taskId: BotGroupTaskId;
    deliveredAt: string;
    callbackMessageId?: string;
  }>;
  /** 已归档外部来源任务的最小幂等键（滑动保留最近 2000 条），防归档后外部重放 */
  archivedExternalIds?: string[];
}

export type PersistedTaskStatus =
  | "running"
  | "waiting_user"
  | "completed"
  | "failed"
  | "cancelled"
  | "needs_attention"
  | "interrupted_by_restart";

export interface PersistedDispatchIntent {
  workId?:string;
  inputRevision?:number;
  approvalId?:string;
  qualityCheck?: QualityCheckContext;
  accepted?: {sessionId:string;turnId:string;at:string};
  intentId: string; // 一次分配，跨重试不变
  waveKey: string;
  sourceTurnId: string; // 初始投递用根消息 ID，后续投递用来源回合 ID
  fromBotId?: string;
  targetBotId: string;
  replyToAskSeq?: number;
  hop: number;
  delivery: "initial" | "queue" | "steer" | "synthesis";
  /** 关联触发本委派的群消息 seq（正式消息落盘后回填） */
  sourceMessageSeq?: number;
  /** 已热注入到本条在途派单意图的人类追加消息 seq 列表（最多保留最近 24 条）。 */
  steeredMessageSeqs?: number[];
  status: "prepared" | "uncertain" | "passed" | "steered" | "dispatched" | "completed" | "failed" | "cancelled" | "interrupted_by_restart";
  resultMessageSeq?: number;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedWaveRecord {
  waveKey: string;
  participantBotIds: string[];
  synthesizerBotId?: string;
  /** 各分支终态结果引用 */
  branchResults: Record<string, BranchEvidence>;
  revision: number;
  synthesisState: "waiting" | "reserved" | "running" | "settled" | "attention";
  synthesisIntentId?: string;
  dispatchedTargets: string[]; // 即使已压缩旧意图也保留本波去重依据
  deferredAskUserBotIds: string[];
  suggestions: Array<{ id: string; kind: "ask_user" | "delegate"; sourceSeq: number; handledAtSeq?: number }>;
  evidence?: SynthesisEvidence;
  synthesisResultSeq?: number;
  /** 可选波次收尾自动直推声明（向后兼容旧台账文件，仅用于持久化审计与重放检查）。 */
  onAllSettled?: BotGroupWaveAutoForwardSpec;
}

export interface PersistedCallbackRecord {
  dispatchId: string;
  sourceBotId: string;
  sourceThreadId: string;
  sourceMessageId?: string;
  resolvedThreadId?: string;
  receiverEpoch?: string; // 接收端凭据保护期标识，线程重建或保护丢失时失效
  // 来源名称和展示信息从根消息的 dispatchedFrom 引用读取
  wakeSourceBot: boolean;
  autoCallback: boolean;
  /** 当任务终态且满足回传条件时锁定 finalMessageSeq */
  status: "tracking" | "pending_delivery" | "delivered" | "failed";
  manual?: boolean;
  claimId?: string; // 同键单飞，进程重启后只允许对账
  recoveryAttempted?: boolean; // 补发前持久化，防止重复重启反复发送
  finalMessageSeq?: number;
  finalStatus?: "completed" | "failed";
  attempts: number;
  lastErrorCode?: string;
  deliveredAt?: string;
  callbackMessageId?: string;
}

export interface PersistedTaskRecord {
  reviews?:WorkReview[];
  handoffReceipts?: HandoffReceipt[];
  identity: BotGroupTaskIdentity;
  revision: number; // 任务级比较并交换
  nextWaveOrdinal: number;
  manuallySettled?: boolean;
  /** 历史波次保留审计，不能参与本次续跑结算。 */
  resumedFromWaveOrdinal?: number;
  pauseExtensionCount?: number;
  mode: "enforced";
  finalResultSeq?: number;
  scheduleResultReadAt?: string;
  attentionReason?: string;
  status: PersistedTaskStatus;
  /** 归属于本任务的正式结果引用，过程消息不计入 */
  resultMessageSeqs: number[];
  /** 本任务尚未解决的拍板消息 seq 列表 */
  pendingAskSeqs: number[];
  waves: Record<string, PersistedWaveRecord>;
  /** 派单意图记录；不再设硬条数上限，仅在文件超软水位时自动滚动归档已终结、无引用的旧波次 */
  intents: PersistedDispatchIntent[];
  callback?: PersistedCallbackRecord; // 自动回传
  manualClaims?: Record<string, PersistedCallbackRecord>; // 手动使用独立键，不覆盖自动回传的最终序号
  createdAt: string;
  updatedAt: string;
  recoveryNotifiedAt?: string;
  settledAt?: string;
}

export const hasActiveCallbackHold = (t: PersistedTaskRecord) =>
  t.callback?.status === "pending_delivery"
  || t.callback?.status === "tracking"
  || Object.values(t.manualClaims ?? {}).some((c) => c.status === "pending_delivery" || c.status === "tracking");

export function canManualSettleInterruptedTask(t: PersistedTaskRecord): boolean {
  return t.status === "interrupted_by_restart"
    && !t.intents.some(inFlight)
    && t.pendingAskSeqs.length === 0
    && !hasActiveCallbackHold(t);
}

export interface SettleInterruptedTaskSkipItem {
  taskId: BotGroupTaskId;
  code: "not_found" | "status_changed" | "active_hold" | "revision_mismatch";
  currentStatus?: PersistedTaskStatus;
  currentRevision?: number;
}

export interface SettleInterruptedTasksResult {
  settled: Array<{ taskId: BotGroupTaskId; rootSeq: number; settledAt: string; revision: number }>;
  skipped: SettleInterruptedTaskSkipItem[];
}

export const MAX_SETTLE_INTERRUPTED_BATCH = 50;

export function unfinishedWaveBots(t: PersistedTaskRecord) {
  return [...new Set(Object.values(t.waves).filter(w => w.synthesisState !== "settled")
    .flatMap(w => w.participantBotIds.filter(id => !Object.hasOwn(w.branchResults, id))))];
}

export function summarizeTask(t: PersistedTaskRecord) {
  const {taskId, rootSeq, origin} = t.identity;
  const waves = Object.values(t.waves);
  const total = waves.reduce((n,w) => n + w.participantBotIds.length, 0);
  const completedBranches = waves.reduce((n,w) =>
    n + w.participantBotIds.filter(id => Object.hasOwn(w.branchResults,id)).length, 0);
  return { taskId, rootSeq, origin, status: t.status, completedBranches,
    unfinishedBranches: total - completedBranches,
    waitingSynthesis: waves.some(w => w.synthesisState === "waiting" &&
      w.participantBotIds.every(id => Object.hasOwn(w.branchResults,id))),
    revision: t.revision,
    canManualSettle: canManualSettleInterruptedTask(t) };
}

export function currentWaveIntents(t: PersistedTaskRecord) {
  const intents = t.intents ?? [];
  const epoch = t.resumedFromWaveOrdinal;
  return epoch
    ? intents.filter(i => waveOrdinal(i.waveKey) >= epoch)
    : intents;
}

export function isPermissionDenied(reason: unknown) {
  return reason === "capability_denied" || reason === "workspace_not_allowed";
}

export function isLimitAttention(reason: unknown) {
  return reason === "max_hops" || reason === "pingpong_limit" || reason === "ping_pong" || reason === "hop_limit";
}

export function resumableWaveBots(t: PersistedTaskRecord) {
  const latest = t.waves[t.identity.taskId + ":w:" + (t.nextWaveOrdinal - 1)];
  if (!latest) return [];
  const missing = new Set(unfinishedWaveBots(t));
  for (const i of t.intents) {
    if (i.waveKey === latest.waveKey && i.delivery !== "synthesis" &&
        (inFlight(i) || ["failed", "cancelled", "interrupted_by_restart"].includes(i.status))) {
      missing.add(i.targetBotId);
    }
  }
  return [...missing];
}

export function canResumeLedgerTask(t: PersistedTaskRecord) {
  if (t.manuallySettled || t.pendingAskSeqs.length || isPermissionDenied(t.attentionReason)
      || t.intents.some(i => i.status === "uncertain")) return false;
  if (t.status === "completed") {
    // 旧台账会将部分分支取消的任务记为 completed。
    const intents = currentWaveIntents(t);
    const done = new Set(intents.filter(i => i.status === "completed" || i.status === "passed").map(i => i.targetBotId));
    return done.size > 0 && intents.some(i => i.status === "cancelled" && !done.has(i.targetBotId));
  }
  return ["interrupted_by_restart", "needs_attention", "failed", "cancelled"].includes(t.status);
}

export function canContinue(t: PersistedTaskRecord) {
  return t.status === "running" || t.status === "waiting_user" || canResumeLedgerTask(t);
}

export function beginResumeEpoch(t: PersistedTaskRecord) {
  closeReceipts(t, "interrupted");
  for (const i of t.intents) if (inFlight(i)) i.status = "interrupted_by_restart";
  // 回传仍绑定原 dispatchId。旧结果的回执不能占用新结果的幂等键。
  if (t.callback?.autoCallback) {
    const c = t.callback;
    c.status = "tracking";
    c.attempts = 0;
    delete c.finalMessageSeq;
    delete c.finalStatus;
    delete c.claimId;
    delete c.recoveryAttempted;
    delete c.deliveredAt;
    delete c.callbackMessageId;
    delete c.lastErrorCode;
  }
  for (const wave of Object.values(t.waves)) wave.synthesisState = "settled";
  t.resumedFromWaveOrdinal = t.nextWaveOrdinal;
  delete t.settledAt;
  delete t.finalResultSeq;
  delete t.recoveryNotifiedAt;
  delete t.attentionReason;
}

const DEFAULT_SOFT_THRESHOLD_BYTES = 4 * 1024 * 1024;
const DEFAULT_ARCHIVE_ROLL_BYTES = 16 * 1024 * 1024;
const DEFAULT_WARN_BYTES = 8 * 1024 * 1024;
const DEFAULT_STALE_TASK_ARCHIVE_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
const MAX_DELIVERED_CALLBACKS = 2000;
const MAX_ARCHIVED_EXTERNAL_IDS = 2000;
const queues = new Map<string, Promise<unknown>>();
const now = () => new Date().toISOString();
const normalizePositiveBytes = (value: number | undefined, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
export const inFlight = (i: PersistedDispatchIntent) => ["prepared","dispatched","steered","uncertain"].includes(i.status);
const isTerminalTaskStatus = (status: PersistedTaskStatus) => ["completed", "failed", "cancelled"].includes(status);
const hasPendingCallback = (t: PersistedTaskRecord) =>
  t.callback?.status === "pending_delivery"
  || Object.values(t.manualClaims ?? {}).some((c) => c.status === "pending_delivery");
function extractExternalIds(identity: BotGroupTaskIdentity): string[] {
  const keys: string[] = [];
  if (identity.dispatchId) keys.push(`dispatch:${identity.dispatchId}`);
  if (identity.deployHandoffId) keys.push(`deploy:${identity.deployHandoffId}`);
  if (identity.scheduleRunId) keys.push(`schedule:${identity.scheduleRunId}`);
  return keys;
}
function appendArchivedExternalIds(file: BotGroupTaskLedgerFile, keys: string[]): boolean {
  if (keys.length === 0) return false;
  const existing = file.archivedExternalIds ?? [];
  const merged = [...existing];
  const seen = new Set(existing);
  let changed = false;
  for (const key of keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(key);
    changed = true;
  }
  if (!changed) return false;
  if (merged.length > MAX_ARCHIVED_EXTERNAL_IDS) {
    merged.splice(0, merged.length - MAX_ARCHIVED_EXTERNAL_IDS);
  }
  file.archivedExternalIds = merged;
  return true;
}
function collectProtectedResultSeqs(t: PersistedTaskRecord): Set<number> {
  const protectedSeqs = new Set<number>(t.pendingAskSeqs);
  if (t.finalResultSeq) protectedSeqs.add(t.finalResultSeq);
  if (t.callback?.finalMessageSeq) protectedSeqs.add(t.callback.finalMessageSeq);
  for (const c of Object.values(t.manualClaims ?? {})) {
    if (c.finalMessageSeq) protectedSeqs.add(c.finalMessageSeq);
  }
  return protectedSeqs;
}
function waveOrdinal(waveKey: string): number {
  const idx = waveKey.lastIndexOf(":w:");
  if (idx < 0) return Number.MAX_SAFE_INTEGER;
  const num = Number(waveKey.slice(idx + 3));
  return Number.isSafeInteger(num) ? num : Number.MAX_SAFE_INTEGER;
}
interface WavePruneSelection {
  waveKeys: string[];
  intents: PersistedDispatchIntent[];
  prunedResultSeqs: number[];
}
/** 计算可安全迁出/淘汰的旧波次与不再被引用的冗余结果序号，不直接修改原对象。 */
function selectPrunableWaves(
  t: PersistedTaskRecord,
  maxIntents: number,
  options?: {
    protectedWaveKeys?: Set<string>;
    protectedSourceTurnIds?: Set<string>;
  },
): WavePruneSelection | undefined {
  if (t.intents.length <= maxIntents) return undefined;
  const protectedSeqs = collectProtectedResultSeqs(t);
  const protectedWaveKeys = options?.protectedWaveKeys;
  const protectedSourceTurnIds = options?.protectedSourceTurnIds;
  const latestWaveKey = t.identity.taskId + ":w:" + (t.nextWaveOrdinal - 1);
  const intentsByWave = new Map<string, PersistedDispatchIntent[]>();
  for (const intent of t.intents) {
    const bucket = intentsByWave.get(intent.waveKey);
    if (bucket) bucket.push(intent);
    else intentsByWave.set(intent.waveKey, [intent]);
  }
  const waveKeys = Object.keys(t.waves).sort((a, b) => waveOrdinal(a) - waveOrdinal(b));
  const eligible = waveKeys.filter((waveKey) => {
    if (waveKey === latestWaveKey || protectedWaveKeys?.has(waveKey)) return false;
    const wave = t.waves[waveKey];
    if (!wave || wave.synthesisState !== "settled") return false;
    const waveIntents = intentsByWave.get(waveKey) ?? [];
    if (waveIntents.some(i=>i.approvalId || i.workId)) return false;
    if (waveIntents.some(inFlight)) return false;
    if (waveIntents.some((i) => i.resultMessageSeq !== undefined && protectedSeqs.has(i.resultMessageSeq))) return false;
    if (protectedSourceTurnIds && waveIntents.some((i) => protectedSourceTurnIds.has(i.sourceTurnId))) return false;
    return true;
  });

  // 优先迁出非 initial 且不含 failed 的旧波次，再放开 initial，最后在安全前提下才迁出含 failed 的旧波次。
  const isInitialWave = (waveKey: string) => (intentsByWave.get(waveKey) ?? []).some((i) => i.delivery === "initial");
  const hasFailedIntent = (waveKey: string) => (intentsByWave.get(waveKey) ?? []).some((i) => i.status === "failed");
  const totalFailed = t.intents.filter((i) => i.status === "failed").length;
  const ordered = [
    ...eligible.filter((k) => !isInitialWave(k) && !hasFailedIntent(k)),
    ...eligible.filter((k) => isInitialWave(k) && !hasFailedIntent(k)),
    ...eligible.filter((k) => !isInitialWave(k) && hasFailedIntent(k)),
    ...eligible.filter((k) => isInitialWave(k) && hasFailedIntent(k)),
  ];
  const preserveOneFailed = t.status === "running" || t.status === "waiting_user";
  let remainingFailed = totalFailed;
  let removed = 0;
  const removedWaveKeys: string[] = [];
  const removedWaveSet = new Set<string>();
  const removedIntents: PersistedDispatchIntent[] = [];
  for (const waveKey of ordered) {
    if (t.intents.length - removed <= maxIntents) break;
    const waveIntents = intentsByWave.get(waveKey) ?? [];
    const failedInWave = waveIntents.filter((i) => i.status === "failed").length;
    if (preserveOneFailed && failedInWave > 0 && remainingFailed - failedInWave <= 0) continue;
    removedWaveKeys.push(waveKey);
    removedWaveSet.add(waveKey);
    removedIntents.push(...waveIntents);
    removed += waveIntents.length;
    remainingFailed -= failedInWave;
  }
  if (removedWaveKeys.length === 0) return undefined;

  const keptReferencedSeqs = new Set<number>(protectedSeqs);
  for (const intent of t.intents) {
    if (removedWaveSet.has(intent.waveKey)) continue;
    if (intent.resultMessageSeq !== undefined) keptReferencedSeqs.add(intent.resultMessageSeq);
  }
  const prunedResultSeqs = t.resultMessageSeqs.filter((seq) => !keptReferencedSeqs.has(seq));
  return { waveKeys: removedWaveKeys, intents: removedIntents, prunedResultSeqs };
}
/** 仅淘汰已终结、无在途、无拍板/回调引用的旧波次及其全部意图，保持 branchResults 与 intents 引用一致。 */
export function pruneTaskIntents(
  t: PersistedTaskRecord,
  maxIntents: number,
  options?: {
    protectedWaveKeys?: Set<string>;
    protectedSourceTurnIds?: Set<string>;
  },
): number {
  const selection = selectPrunableWaves(t, maxIntents, options);
  if (!selection) return 0;
  const removedSet = new Set(selection.waveKeys);
  for (const waveKey of selection.waveKeys) delete t.waves[waveKey];
  t.intents = t.intents.filter((i) => !removedSet.has(i.waveKey));
  return selection.intents.length;
}
/** 仅清理不被待拍板、最终结果、回调或留存意图引用的最旧结果序号。 */
export function pruneTaskResults(t: PersistedTaskRecord, maxResults: number): number {
  if (t.resultMessageSeqs.length <= maxResults) return 0;
  const protectedSeqs = collectProtectedResultSeqs(t);
  for (const intent of t.intents) {
    if (intent.resultMessageSeq !== undefined) protectedSeqs.add(intent.resultMessageSeq);
  }
  let toRemove = t.resultMessageSeqs.length - maxResults;
  const kept: number[] = [];
  let removed = 0;
  for (const seq of t.resultMessageSeqs) {
    if (toRemove > 0 && !protectedSeqs.has(seq)) {
      toRemove--;
      removed++;
      continue;
    }
    kept.push(seq);
  }
  t.resultMessageSeqs = kept;
  return removed;
}
interface ArchivePlan {
  lines: string[];
  archivedTaskIds: string[];
  apply: () => boolean;
}
/**
 * 规划分级滚动归档（纯规划不改动内存，待归档卷 append+fsync 成功后才调用 apply 提交）。
 * 1) 先迁出最旧已终结完整任务（外部来源同步记录 archivedExternalIds）；
 * 2) 仍超软水位时，迁出终态/非终态任务中已 settled 且无引用的历史波次与冗余结果序号。
 */
function planLedgerArchive(
  f: BotGroupTaskLedgerFile,
  softThresholdBytes: number,
  archivedAt: string,
  staleTaskArchiveAgeMs = DEFAULT_STALE_TASK_ARCHIVE_AGE_MS,
): ArchivePlan {
  let estimatedBytes = Buffer.byteLength(JSON.stringify(f));
  const shouldTrimCallbacks = f.deliveredCallbacks.length > MAX_DELIVERED_CALLBACKS;
  if (estimatedBytes <= softThresholdBytes && !shouldTrimCallbacks) {
    return { lines: [], archivedTaskIds: [], apply: () => false };
  }

  const lines: string[] = [];
  const taskIdsToRemove: BotGroupTaskId[] = [];
  const removedTaskSet = new Set<BotGroupTaskId>();
  const externalKeysToArchive: string[] = [];
  const wavePlans: Array<{
    task: PersistedTaskRecord;
    waveKeys: string[];
    prunedResultSeqs: number[];
  }> = [];

  if (estimatedBytes > softThresholdBytes) {
    const nowEpochMs = Date.parse(archivedAt);
    const isOlderThanStaleAge = (t: PersistedTaskRecord) => {
      const updatedMs = Date.parse(t.updatedAt || t.createdAt || "");
      return Number.isFinite(nowEpochMs) && Number.isFinite(updatedMs) && (nowEpochMs - updatedMs) >= staleTaskArchiveAgeMs;
    };
    const hasNoActiveHold = (t: PersistedTaskRecord) =>
      !t.pendingAskSeqs.length
      && !hasPendingCallback(t)
      && !t.intents.some(inFlight);
    const canArchiveWholeTask = (t: PersistedTaskRecord) =>
      isTerminalTaskStatus(t.status) && hasNoActiveHold(t);
    // 安全淘汰分级（均按 updatedAt 从老到新）：
    // 1) 无外部回调的 human 终态；
    // 2) 超 7 天无人续跑且无 inFlight/待拍板/待回调的 interrupted_by_restart；
    // 3) callback.status === "delivered"（已落 deliveredCallbacks 去重表）的旧 dispatch 终态；
    // 4) 超 7 天终态的 schedule / deploy_verify；
    // 5) 其余满足终态且无活跃持有的任务。
    const canArchiveStaleInterrupted = (t: PersistedTaskRecord) =>
      t.status === "interrupted_by_restart" && hasNoActiveHold(t) && isOlderThanStaleAge(t);
    const isDeliveredDispatchTerminal = (t: PersistedTaskRecord) =>
      t.identity.origin === "dispatch" && t.callback?.status === "delivered" && canArchiveWholeTask(t);
    const isStaleScheduledOrDeployTerminal = (t: PersistedTaskRecord) =>
      (t.identity.origin === "schedule" || t.identity.origin === "deploy_verify")
      && canArchiveWholeTask(t)
      && isOlderThanStaleAge(t);
    const taskBytes = (t: PersistedTaskRecord) =>
      Buffer.byteLength(JSON.stringify(t)) + Buffer.byteLength(t.identity.taskId) + 4;
    const sorted = Object.values(f.tasks).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const orderedCandidates: PersistedTaskRecord[] = [];
    const seenCandidate = new Set<BotGroupTaskId>();
    const pushBucket = (predicate: (t: PersistedTaskRecord) => boolean) => {
      for (const t of sorted) {
        if (seenCandidate.has(t.identity.taskId)) continue;
        if (!predicate(t)) continue;
        seenCandidate.add(t.identity.taskId);
        orderedCandidates.push(t);
      }
    };
    pushBucket((t) => t.identity.origin === "human" && !t.callback && canArchiveWholeTask(t));
    pushBucket(canArchiveStaleInterrupted);
    pushBucket(isDeliveredDispatchTerminal);
    pushBucket(isStaleScheduledOrDeployTerminal);
    pushBucket(canArchiveWholeTask);

    // 一级：整任务迁出归档卷（外部来源任务同步写入 archivedExternalIds 防重放）。
    for (const t of orderedCandidates) {
      if (estimatedBytes <= softThresholdBytes) break;
      const entry: BotGroupTaskLedgerArchiveTaskEntry = {
        archivedAt,
        groupId: f.groupId,
        kind: "task",
        taskId: t.identity.taskId,
        task: t,
      };
      lines.push(JSON.stringify(entry));
      taskIdsToRemove.push(t.identity.taskId);
      removedTaskSet.add(t.identity.taskId);
      externalKeysToArchive.push(...extractExternalIds(t.identity));
      estimatedBytes -= taskBytes(t);
    }

    // 二级：仍超软水位时，迁出剩余任务中已 settled 且无引用的历史波次与冗余结果序号。
    if (estimatedBytes > softThresholdBytes) {
      const remaining = Object.values(f.tasks)
        .filter((t) => !removedTaskSet.has(t.identity.taskId))
        .sort((a, b) => b.intents.length - a.intents.length);
      const buildWavePass = (activeTarget: number) => {
        let passBytes = estimatedBytes;
        const passLines: string[] = [];
        const passPlans: Array<{
          task: PersistedTaskRecord;
          waveKeys: string[];
          prunedResultSeqs: number[];
        }> = [];
        for (const t of remaining) {
          if (passBytes <= softThresholdBytes) break;
          const targetIntents = isTerminalTaskStatus(t.status) ? 1 : activeTarget;
          const selection = selectPrunableWaves(t, targetIntents);
          if (!selection) continue;
          const wavesToArchive: Record<string, PersistedWaveRecord> = {};
          for (const waveKey of selection.waveKeys) {
            wavesToArchive[waveKey] = t.waves[waveKey]!;
          }
          const entry: BotGroupTaskLedgerArchiveWavesEntry = {
            archivedAt,
            groupId: f.groupId,
            kind: "waves",
            taskId: t.identity.taskId,
            waves: wavesToArchive,
            intents: selection.intents,
            prunedResultSeqs: selection.prunedResultSeqs,
          };
          passLines.push(JSON.stringify(entry));
          passPlans.push({
            task: t,
            waveKeys: selection.waveKeys,
            prunedResultSeqs: selection.prunedResultSeqs,
          });
          // 粗略扣减已迁出波次与意图体积，避免循环内反复全量 stringify 导致 O(N^2)。
          const savedBytes =
            Buffer.byteLength(JSON.stringify(wavesToArchive))
            + Buffer.byteLength(JSON.stringify(selection.intents))
            + selection.prunedResultSeqs.length * 4;
          passBytes -= savedBytes;
        }
        return { passBytes, passLines, passPlans };
      };
      const firstPass = buildWavePass(8);
      const chosen = firstPass.passBytes > softThresholdBytes ? buildWavePass(1) : firstPass;
      lines.push(...chosen.passLines);
      wavePlans.push(...chosen.passPlans);
      estimatedBytes = chosen.passBytes;
    }
  }

  return {
    lines,
    archivedTaskIds: [...taskIdsToRemove],
    apply: () => {
      let changed = false;
      if (shouldTrimCallbacks) {
        f.deliveredCallbacks.splice(0, f.deliveredCallbacks.length - MAX_DELIVERED_CALLBACKS);
        changed = true;
      }
      if (taskIdsToRemove.length > 0) {
        for (const taskId of taskIdsToRemove) delete f.tasks[taskId];
        appendArchivedExternalIds(f, externalKeysToArchive);
        changed = true;
      }
      for (const plan of wavePlans) {
        const removedWaveSet = new Set(plan.waveKeys);
        for (const waveKey of plan.waveKeys) delete plan.task.waves[waveKey];
        plan.task.intents = plan.task.intents.filter((i) => !removedWaveSet.has(i.waveKey));
        if (plan.prunedResultSeqs.length > 0) {
          const prunedSet = new Set(plan.prunedResultSeqs);
          plan.task.resultMessageSeqs = plan.task.resultMessageSeqs.filter((seq) => !prunedSet.has(seq));
        }
        plan.task.revision++;
        changed = true;
      }
      return changed;
    },
  };
}
function check(ok: unknown): asserts ok {
  if (!ok) throw new BotGroupValidationError(
    "任务台账不可用，请核对",
    "botgroup_ledger_unavailable",
    503,
  );
}
function validate(file: BotGroupTaskLedgerFile, group: string) {
  check(file.schemaVersion === 1 && file.groupId === group && Number.isSafeInteger(file.revision) &&
    file.tasks && !Array.isArray(file.tasks) && Array.isArray(file.deliveredCallbacks));
  if (file.archivedExternalIds !== undefined) {
    check(Array.isArray(file.archivedExternalIds) && file.archivedExternalIds.every((k) => typeof k === "string" && k.length > 0));
  }
  for (const t of Object.values(file.tasks)) {
    const id = t.identity;
    check(id.groupId === group && id.taskId === group + ":" + id.rootSeq && file.tasks[id.taskId] === t &&
      Number.isSafeInteger(id.rootSeq) && id.rootSeq > 0 && t.mode === "enforced" && Number.isSafeInteger(t.revision));
    check(id.origin === "human" || id.origin === "dispatch" && id.dispatchId ||
      id.origin === "schedule" && id.scheduleRunId || id.origin === "deploy_verify" && id.deployHandoffId);
    check(["running","waiting_user","completed","failed","cancelled","needs_attention","interrupted_by_restart"].includes(t.status));
    check(Array.isArray(t.intents) && Array.isArray(t.pendingAskSeqs) && Array.isArray(t.resultMessageSeqs));
    if (t.reviews!==undefined) check(Array.isArray(t.reviews) && t.reviews.length<=24 &&
      t.reviews.every(w=>w.workId && w.owner && w.author && Array.isArray(w.sources) && w.sources.length===w.revision &&
        w.revision>0 && w.revision<=24 && (!w.ask || w.ask.id && w.ask.seq && Array.isArray(w.ask.options))));
    if (t.handoffReceipts !== undefined) check(Array.isArray(t.handoffReceipts) && t.handoffReceipts.length<=128 &&
      t.handoffReceipts.every(r=>r.id && r.sourceIntent && r.turnId && Array.isArray(r.targets) &&
        ["accepted","committed","cancelled","interrupted","rejected"].includes(r.state)));
    check(new Set(t.intents.map(i => i.intentId)).size === t.intents.length);
    check(t.resultMessageSeqs.every(n=>Number.isSafeInteger(n)&&n>0) &&
      t.pendingAskSeqs.every(n=>t.resultMessageSeqs.includes(n)));
    check(Number.isSafeInteger(t.nextWaveOrdinal) && t.nextWaveOrdinal>0);
    check(t.manuallySettled === undefined || typeof t.manuallySettled === "boolean");
    check(t.resumedFromWaveOrdinal === undefined || (Number.isSafeInteger(t.resumedFromWaveOrdinal)
      && t.resumedFromWaveOrdinal > 0 && t.resumedFromWaveOrdinal < t.nextWaveOrdinal));
    check(t.pauseExtensionCount === undefined || (Number.isSafeInteger(t.pauseExtensionCount) && t.pauseExtensionCount >= 0));
    for (const i of t.intents) {
      check(i.intentId && i.sourceTurnId && i.targetBotId && i.waveKey.startsWith(id.taskId + ":w:") &&
        t.waves[i.waveKey]?.waveKey === i.waveKey && ["prepared","uncertain","passed","steered","dispatched",
          "completed","failed","cancelled","interrupted_by_restart"].includes(i.status));
      if (i.steeredMessageSeqs !== undefined) {
        check(
          Array.isArray(i.steeredMessageSeqs)
          && i.steeredMessageSeqs.length <= 24
          && i.steeredMessageSeqs.every((seq) => Number.isSafeInteger(seq) && seq > 0),
        );
      }
    }
    for (const w of Object.values(t.waves)) {
      check(w.waveKey.startsWith(id.taskId + ":w:") && w.participantBotIds.length <= 32 &&
        t.waves[w.waveKey]===w && Number.isSafeInteger(w.revision) &&
        ["waiting","reserved","running","settled","attention"].includes(w.synthesisState));
      for (const b of Object.values(w.branchResults)) check(t.intents.some(i => i.intentId === b.intentId && i.waveKey === w.waveKey));
    }
    if (t.callback?.status==="pending_delivery") {
      check(t.callback.finalMessageSeq===t.finalResultSeq && !!t.finalResultSeq && !t.pendingAskSeqs.length &&
        !t.intents.some(inFlight) && ["completed","failed"].includes(t.status) &&
        t.intents.some(i=>i.resultMessageSeq===t.finalResultSeq) &&
        !!t.callback.receiverEpoch===!!t.callback.resolvedThreadId);
    }
    if (t.callback) check(t.callback.dispatchId === id.dispatchId && t.callback.sourceBotId && t.callback.sourceThreadId &&
      (!t.callback.finalMessageSeq || t.resultMessageSeqs.includes(t.callback.finalMessageSeq)));
  }
}

export function addWave(
  t: PersistedTaskRecord,
  targets: string[],
  source: string,
  delivery: PersistedDispatchIntent["delivery"],
  hop: number,
  synthesizerBotId?: string,
  seq?: number,
) {
  const waveKey = t.identity.taskId + ":w:" + t.nextWaveOrdinal++;
  const stamp = now();
  check(new Set(targets).size === targets.length);
  t.waves[waveKey] = { waveKey, participantBotIds: targets, synthesizerBotId, branchResults: {}, revision: 0,
    synthesisState: targets.length > 1 ? "waiting" : "settled", dispatchedTargets: [], deferredAskUserBotIds: [], suggestions: [] };
  const intents = targets.map(targetBotId => ({ intentId: randomUUID(), waveKey, sourceTurnId: source,
    targetBotId, hop, delivery, sourceMessageSeq: seq, status: "prepared" as const, createdAt: stamp, updatedAt: stamp }));
  t.intents.push(...intents);
  return intents;
}

export function settle(t: PersistedTaskRecord) {
  if (!["running","waiting_user"].includes(t.status) || t.intents.some(inFlight)) return;
  if (t.pendingAskSeqs.length) { t.status = "waiting_user"; return; }
  if (isLimitAttention(t.attentionReason)) { t.status = "needs_attention"; return; }
  if (Object.values(t.waves).some(w => w.synthesisState !== "settled")) return;
  const current = currentWaveIntents(t);
  t.finalResultSeq = [...t.resultMessageSeqs].reverse().find(seq=>
    current.some(i=>i.resultMessageSeq===seq && (i.status==="completed" || i.status==="failed")));
  if (t.callback?.autoCallback && !t.finalResultSeq) {t.status="needs_attention";return;}
  t.status = current.some(i => i.status === "failed") ? "failed" : "completed";
  t.settledAt = now();
  if (t.callback?.autoCallback && t.finalResultSeq) Object.assign(t.callback, {
    status: "pending_delivery", finalMessageSeq: t.finalResultSeq, finalStatus: t.status,
  });
}

export class BotGroupTaskLedger {
  private readonly file: string;
  private readonly softThresholdBytes: number;
  private readonly archiveRollBytes: number;
  private readonly onCommitted?: BotGroupTaskLedgerOptions["onCommitted"];
  private readonly onTasksArchived?: BotGroupTaskLedgerOptions["onTasksArchived"];
  private readonly warnBytes: number;
  private readonly staleTaskArchiveAgeMs: number;
  private readonly nowMs: () => number;
  readonly metrics = {writes:0, maxBytes:0, queueMs:0, replaceMs:0, readMs:0, archives:0, archiveBytes:0};
  constructor(readonly dir: string, readonly groupId: string, options?: BotGroupTaskLedgerOptions) {
    check(path.basename(dir) === assertValidGroupId(groupId));
    this.file = path.join(dir, "task-ledger.json");
    this.onCommitted = options?.onCommitted;
    this.onTasksArchived = options?.onTasksArchived;
    this.softThresholdBytes = normalizePositiveBytes(options?.softThresholdBytes, DEFAULT_SOFT_THRESHOLD_BYTES);
    this.archiveRollBytes = normalizePositiveBytes(options?.archiveRollBytes, DEFAULT_ARCHIVE_ROLL_BYTES);
    this.warnBytes = normalizePositiveBytes(options?.warnBytes, DEFAULT_WARN_BYTES);
    this.staleTaskArchiveAgeMs = normalizePositiveBytes(options?.staleTaskArchiveAgeMs, DEFAULT_STALE_TASK_ARCHIVE_AGE_MS);
    this.nowMs = options?.nowMs ?? Date.now;
  }

  async exists() {
    for (const file of [this.file,this.file+".enabled"]) {
      try { await fs.lstat(file); return true; }
      catch(e) { if ((e as NodeJS.ErrnoException).code!=="ENOENT") throw e; }
    }
    return false;
  }

  async read(initialize = false): Promise<BotGroupTaskLedgerFile> {
    try {
      check((await fs.lstat(this.dir)).isDirectory());
      const stat = await fs.lstat(this.file).catch(e => {
        if (e.code === "ENOENT" && initialize) return undefined;
        throw e;
      });
      if (!stat) {
        const marker = await fs.lstat(this.file + ".enabled").catch(e => {
          if (e.code === "ENOENT") return undefined;
          throw e;
        });
        check(!marker);
        return { schemaVersion: 1, revision: 0, groupId: this.groupId, tasks: {}, deliveredCallbacks: [], updatedAt: now() };
      }
      check(stat.isFile());
      const f = JSON.parse(await fs.readFile(this.file,"utf8"));
      validate(f, this.groupId);
      return f;
    } catch (e) {
      if (e instanceof BotGroupValidationError) throw e;
      throw new BotGroupValidationError("任务台账读取失败", "botgroup_ledger_unavailable", 503);
    }
  }

  private archiveFileName(yearMonth: string, volumeIndex: number): string {
    return volumeIndex === 0
      ? `task-ledger-archive-${yearMonth}.ndjson`
      : `task-ledger-archive-${yearMonth}-${String(volumeIndex).padStart(3, "0")}.ndjson`;
  }

  /** 先 append + fsync 写入归档卷（新建卷同步目录 fsync），失败时返回 false 由调用方保留热数据降级放行。 */
  private async appendArchiveLines(lines: string[]): Promise<boolean> {
    if (lines.length === 0) return true;
    const yearMonth = now().slice(0, 7).replace("-", "");
    const volumePattern = new RegExp(`^task-ledger-archive-${yearMonth}(?:-(\\d{3,}))?\\.ndjson$`);
    try {
      const entries = await fs.readdir(this.dir);
      let volumeIndex = 0;
      let hasCurrent = false;
      for (const name of entries) {
        const match = volumePattern.exec(name);
        if (!match) continue;
        const idx = match[1] ? Number(match[1]) : 0;
        if (!Number.isSafeInteger(idx)) continue;
        if (!hasCurrent || idx > volumeIndex) {
          volumeIndex = idx;
          hasCurrent = true;
        }
      }
      let currentPath = path.join(this.dir, this.archiveFileName(yearMonth, volumeIndex));
      let currentSize = 0;
      let currentExists = false;
      if (hasCurrent) {
        const stat = await fs.lstat(currentPath).catch((e: NodeJS.ErrnoException) => {
          if (e.code === "ENOENT") return undefined;
          throw e;
        });
        if (stat) {
          if (!stat.isFile()) throw new Error("归档卷路径不是普通文件");
          currentSize = stat.size;
          currentExists = true;
        }
      }

      const batches: Array<{ filePath: string; isNew: boolean; payload: string; bytes: number }> = [];
      let pendingPayload = "";
      let pendingBytes = 0;
      const flushBatch = () => {
        if (!pendingPayload) return;
        batches.push({ filePath: currentPath, isNew: !currentExists, payload: pendingPayload, bytes: pendingBytes });
        currentSize += pendingBytes;
        currentExists = true;
        pendingPayload = "";
        pendingBytes = 0;
      };

      for (const line of lines) {
        const chunk = `${line}\n`;
        const chunkBytes = Buffer.byteLength(chunk);
        if (currentSize + pendingBytes >= this.archiveRollBytes && (currentExists || pendingBytes > 0)) {
          flushBatch();
          volumeIndex++;
          currentPath = path.join(this.dir, this.archiveFileName(yearMonth, volumeIndex));
          currentSize = 0;
          currentExists = false;
        }
        pendingPayload += chunk;
        pendingBytes += chunkBytes;
      }
      flushBatch();

      let createdAnyVolume = false;
      let writtenBytes = 0;
      for (const batch of batches) {
        const handle = await fs.open(batch.filePath, "a", 0o600);
        try {
          await handle.writeFile(batch.payload);
          await handle.sync();
        } finally {
          await handle.close();
        }
        if (batch.isNew) createdAnyVolume = true;
        writtenBytes += batch.bytes;
      }
      if (createdAnyVolume && process.platform !== "win32") {
        const dirHandle = await fs.open(this.dir, "r");
        try {
          await dirHandle.sync();
        } finally {
          await dirHandle.close();
        }
      }
      this.metrics.archives++;
      this.metrics.archiveBytes += writtenBytes;
      return true;
    } catch (error) {
      console.warn(
        `[botgroup-task-ledger] 冷归档写入失败，保留热数据并继续放行 groupId=${this.groupId}:`,
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
  }

  /** 按软水位尝试滚动归档：先 fsync 归档卷，确认成功后才应用内存变更。 */
  private async rollArchiveIfNeeded(file: BotGroupTaskLedgerFile): Promise<{ changed: boolean; archivedTaskIds: string[] }> {
    const plan = planLedgerArchive(
      file,
      this.softThresholdBytes,
      new Date(this.nowMs()).toISOString(),
      this.staleTaskArchiveAgeMs,
    );
    if (plan.lines.length > 0) {
      const archived = await this.appendArchiveLines(plan.lines);
      if (!archived) return { changed: false, archivedTaskIds: [] };
    }
    return plan.apply()
      ? { changed: true, archivedTaskIds: plan.archivedTaskIds }
      : { changed: false, archivedTaskIds: [] };
  }

  // 群目录单写者。始终重读磁盘版本，替换后的不确定错误不会回滚或重放。
  write<T>(fn: (f: BotGroupTaskLedgerFile) => T, initialize = false, _reserve = false): Promise<T> {
    return this.writeInternal(fn, initialize, false);
  }

  private writeInternal<T>(
    fn: (f: BotGroupTaskLedgerFile) => T,
    initialize: boolean,
    skipWriteIfUnchanged: boolean,
  ): Promise<T> {
    const queuedAt=performance.now();
    const job = async () => {
      const started=performance.now();
      this.metrics.queueMs+=started-queuedAt;
      const file = await this.read(initialize);
      this.metrics.readMs+=performance.now()-started;
      const result = fn(file);
      let data = JSON.stringify(file);
      let byteLength = Buffer.byteLength(data);
      let archiveChanged = false;
      let archivedTaskIds: string[] = [];
      if (byteLength > this.softThresholdBytes || file.deliveredCallbacks.length > MAX_DELIVERED_CALLBACKS) {
        const archiveOutcome = await this.rollArchiveIfNeeded(file);
        archiveChanged = archiveOutcome.changed;
        archivedTaskIds = archiveOutcome.archivedTaskIds;
      }
      if (skipWriteIfUnchanged && !archiveChanged) {
        return result;
      }
      file.revision++;
      file.updatedAt = now();
      validate(file, this.groupId);
      data = JSON.stringify(file);
      byteLength = Buffer.byteLength(data);
      if (byteLength > this.warnBytes) {
        console.warn(
          `[botgroup-task-ledger] 热台账体积超过告警水位 groupId=${this.groupId} bytes=${byteLength} warnBytes=${this.warnBytes} tasks=${Object.keys(file.tasks).length}`,
        );
      }
      const tmp = this.file + "." + randomUUID();
      const writing=performance.now();
      try {
        const h = await fs.open(tmp, "wx", 0o600);
        try { await h.writeFile(data); await h.sync(); } finally { await h.close(); }
        await fs.rename(tmp, this.file);
        if (initialize) await fs.writeFile(this.file + ".enabled", "1", {flag:"wx"}).catch(e => {
          if (e.code !== "EEXIST") throw e;
        });
        if (process.platform !== "win32") {
          const d = await fs.open(this.dir, "r");
          try { await d.sync(); } finally { await d.close(); }
        }
      } catch {
        await fs.rm(tmp, { force: true });
        check(false);
      }
      // 提交后的只读投影异常不能令已经持久化的任务回执失败。
      try { this.onCommitted?.(file); } catch (error) { console.warn("群任务状态同步失败", error); }
      if (archivedTaskIds.length > 0) {
        try { this.onTasksArchived?.(archivedTaskIds); } catch (error) { console.warn("群任务归档清理回调失败", error); }
      }
      this.metrics.writes++;
      this.metrics.maxBytes=Math.max(this.metrics.maxBytes,byteLength);
      this.metrics.replaceMs+=performance.now()-writing;
      return result;
    };
    const next = (queues.get(this.file) ?? Promise.resolve()).then(job,job);
    queues.set(this.file,next);
    return next.finally(() => { if (queues.get(this.file) === next) queues.delete(this.file); });
  }

  // 快路径仅一次 lstat；<= 软水位零解析开销，超软水位自动滚动归档，零硬拒单。
  async ensureCapacity() {
    const stat = await fs.lstat(this.file).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return undefined;
      throw e;
    });
    if (!stat) return;
    check(stat.isFile());
    if (stat.size <= this.softThresholdBytes) return;
    await this.writeInternal(() => undefined, false, true);
  }

  async getTask(id: BotGroupTaskId) { return (await this.read()).tasks[id]; }
  async listResultSeqs(id: BotGroupTaskId) { return (await this.getTask(id))?.resultMessageSeqs ?? []; }

  createTask(identity: BotGroupTaskIdentity, targets: string[], source: string, lead?: string, callback?: PersistedCallbackRecord) {
    return this.write(f => {
      const old = f.tasks[identity.taskId];
      if (old) {
        check(JSON.stringify(old.identity) === JSON.stringify(identity) &&
          JSON.stringify(old.intents.filter(i => i.delivery === "initial").map(i => i.targetBotId)) === JSON.stringify(targets));
        return old;
      }
      const archivedKeys = new Set(f.archivedExternalIds ?? []);
      const incomingKeys = extractExternalIds(identity);
      check(!incomingKeys.some((key) => archivedKeys.has(key)));
      check(!Object.values(f.tasks).some(t=>
        (identity.dispatchId && identity.dispatchId===t.identity.dispatchId) ||
        (identity.deployHandoffId && identity.deployHandoffId===t.identity.deployHandoffId) ||
        (identity.scheduleRunId && identity.scheduleRunId===t.identity.scheduleRunId)));
      const t: PersistedTaskRecord = { identity, mode: "enforced", status:"running", revision:1, nextWaveOrdinal:1,
        resultMessageSeqs:[], pendingAskSeqs:[], waves:{}, intents:[], createdAt:now(), updatedAt:now(), callback };
      addWave(t,targets,source,"initial",1,lead,identity.rootSeq);
      f.tasks[identity.taskId] = t;
      return t;
    },false,true);
  }

  update<T>(id: BotGroupTaskId, rev: number | undefined, fn: (t: PersistedTaskRecord, f: BotGroupTaskLedgerFile) => T, reserve = false) {
    return this.write(f => {
      const t = f.tasks[id];
      check(t && (rev === undefined || rev === t.revision));
      const result = fn(t,f);
      t.revision++;
      t.updatedAt = now();
      return result;
    },false,reserve);
  }

  retrySynthesis(id: BotGroupTaskId, key: string | undefined, available: Set<string>) {
    return this.write(f => {
      const t = f.tasks[id];
      if (!t) throw new BotGroupValidationError("找不到任务", "synthesis_task_missing", 404);
      const waves = Object.values(t.waves);
      const w = key === undefined ? waves.reverse().find(v => v.synthesisState === "attention")
        : waves.find(v => v.waveKey === key);
      if (["completed","failed","cancelled"].includes(t.status))
        throw new BotGroupValidationError("任务已结束", "synthesis_already_settled", 409);
      if (t.pendingAskSeqs.length || t.intents.some(inFlight) || (w && w.waveKey !== id+":w:"+(t.nextWaveOrdinal-1)))
        throw new BotGroupValidationError("已有后续进展接管", "synthesis_superseded", 409);
      if (t.status !== "needs_attention" || !w || w.synthesisState !== "attention" ||
          !w.synthesizerBotId || !available.has(w.synthesizerBotId) || !w.participantBotIds.length ||
          !w.participantBotIds.every(bot => w.branchResults[bot]?.botId === bot &&
            ["completed","passed","failed"].includes(w.branchResults[bot]!.status)))
        throw new BotGroupValidationError("当前无法继续汇总", "synthesis_already_settled", 409);
      const old = t.intents.find(i => i.intentId === w.synthesisIntentId && i.delivery === "synthesis");
      // 仅替换失败汇总的槽位，保留公屏失败历史和所有分支，避免旧失败污染最终结算。
      if (old?.status === "failed") {
        t.intents = t.intents.filter(i => i !== old);
        t.resultMessageSeqs = t.resultMessageSeqs.filter(seq => seq !== old.resultMessageSeq);
      }
      delete w.synthesisIntentId;
      delete w.synthesisResultSeq;
      w.synthesisState = "waiting";
      if (isLimitAttention(t.attentionReason)) {
        if ((t.pauseExtensionCount ?? 0) >= BOTGROUP_MAX_PAUSE_EXTENSIONS)
          throw new BotGroupValidationError("已达连续顺延上限，请补充具体指令", "botgroup_task_not_resumable", 400,
            { reason: "extension_limit_reached" });
        t.pauseExtensionCount = (t.pauseExtensionCount ?? 0) + 1;
      }
      delete t.attentionReason;
      t.status = "running";
      t.revision++;
      t.updatedAt = now();
      return { scope: { ...t.identity, sourceThreadId:t.callback?.sourceThreadId, waveKey:w.waveKey, intents:{} },
        botId:w.synthesizerBotId, branches:Object.values(w.branchResults), hop:old?.hop ?? 2,
        deferredAskUserBotIds:w.deferredAskUserBotIds };
    },false,true);
  }

  recordDispatchIntents(id: BotGroupTaskId, rev: number, targets: string[], source: string, hop: number, lead: string) {
    return this.update(id,rev,t => {
      check(t.status === "running" && !t.intents.some(i => i.sourceTurnId === source && targets.includes(i.targetBotId)));
      return addWave(t,targets,source,"queue",hop,lead);
    },true);
  }

  /** 单次事务内原子校验任务运行态与波次 revision 后创建新波次，避免无关字段推进 t.revision 误丢汇总。 */
  recordDispatchIntentsAtomic(
    id: BotGroupTaskId,
    source: string,
    targets: string[],
    hop: number,
    lead: string,
    expectedWave: { waveKey: string; revision: number },
    onAllSettled?: BotGroupWaveAutoForwardSpec,
    receiptId?: string,
  ) {
    return this.update(id, undefined, (t) => {
      if (t.status !== "running") {
        throw new BotGroupValidationError("任务已结束或状态已变化，无法继续派单", "botgroup_dispatch_stale_task", 409);
      }
      if (t.waves[expectedWave.waveKey]?.revision !== expectedWave.revision) {
        throw new BotGroupValidationError("派单回合已失效，波次状态已变更", "botgroup_dispatch_stale_wave", 409);
      }
      check(!t.intents.some((i) => i.sourceTurnId === source && targets.includes(i.targetBotId)));
      const intents = addWave(t, targets, source, "queue", hop, lead);
      const staleAsk = receiptId ? bindReceipt(t,receiptId,intents) : undefined;
      const newWaveKey = intents[0]?.waveKey;
      if (onAllSettled && targets.length >= 2 && newWaveKey && t.waves[newWaveKey]) {
        t.waves[newWaveKey]!.onAllSettled = onAllSettled;
      }
      return { intents, staleAsk, scope: deliveryScope(t, intents) };
    }, true);
  }

  recordOutcome(id: BotGroupTaskId, rev: number | undefined, b: BranchEvidence, ask = false, waitForLeadOnPass = false) {
    return this.update(id,rev,t => {
      const i = t.intents.find(i => i.intentId === b.intentId);
      check(i && i.targetBotId === b.botId);
      if (!inFlight(i) || t.status !== "running" || i.status==="uncertain") return;
      closeReceipts(t,"rejected",i.intentId);
      i.status = b.status;
      i.resultMessageSeq = b.resultSeq;
      const w = t.waves[i.waveKey]!;
      if (i.delivery === "synthesis") {
        w.synthesisResultSeq = b.resultSeq;
        w.synthesisState = b.status === "failed" ? "attention" : "settled";
        if (w.synthesisState === "attention") t.status = "needs_attention";
      } else {
        if (waitForLeadOnPass && b.status === "passed") w.synthesisState = "waiting";
        w.branchResults[b.botId] = b;
        w.revision++;
      }
      if (b.resultSeq) {
        if (!t.resultMessageSeqs.includes(b.resultSeq)) t.resultMessageSeqs.push(b.resultSeq);
        if (ask && !i.workId && !t.pendingAskSeqs.includes(b.resultSeq)) t.pendingAskSeqs.push(b.resultSeq);
      }
      settle(t);
    });
  }

  settleTask(id: BotGroupTaskId, rev: number) { return this.update(id,rev,settle); }

  /** 记录已热注入到当前在途 dispatched 意图的人类追加消息 seq（不改状态、不建波次）。 */
  recordSteeredMessage(id: BotGroupTaskId, intentId: string, seq: number): Promise<boolean> {
    check(Number.isSafeInteger(seq) && seq > 0);
    return this.write((f) => {
      const t = f.tasks[id];
      if (!t || t.status !== "running") return false;
      const i = t.intents.find((item) => item.intentId === intentId);
      if (!i || i.status !== "dispatched") return false;
      const prev = i.steeredMessageSeqs ?? [];
      const merged = [...new Set([...prev, seq])].slice(-24);
      if (merged.length === prev.length && merged.every((v, idx) => v === prev[idx])) {
        return false;
      }
      i.steeredMessageSeqs = merged;
      i.updatedAt = now();
      t.revision++;
      t.updatedAt = now();
      return true;
    });
  }

  async recoverGroup() {
    return (await this.recoverWithSummary()).pendingCallbacks;
  }

  recoverWithSummary(activePendingAskSeqs?: ReadonlySet<number>, resumeApproved=false) {
    return this.write(f => {
      const pending: BotGroupTaskId[] = [];
      const interrupted: (ReturnType<typeof summarizeTask> & { unfinishedBotIds: string[] })[] = [];
      for (const t of Object.values(f.tasks)) {
        let mutated = !!t.handoffReceipts?.some(r=>r.state==="accepted");
        closeReceipts(t,"interrupted");
        // 与消息索引权威 pendingAsks 对账：剔除已被核销/自愈但台账中悬空的待拍板序号。
        // 发卡前已登记但消息未写入时释放卡位。已决定的卡仍需保留用于幂等重放。
        if (activePendingAskSeqs) {
          for (const w of t.reviews ?? []) {
            if (w.ask && !w.decision && !activePendingAskSeqs.has(w.ask.seq)) {
              delete w.ask;
              mutated = true;
            }
          }
        }
        if (activePendingAskSeqs && t.pendingAskSeqs.length > 0) {
          const nextPending = t.pendingAskSeqs.filter((seq) => activePendingAskSeqs.has(seq));
          if (nextPending.length !== t.pendingAskSeqs.length) {
            t.pendingAskSeqs = nextPending;
            mutated = true;
          }
        }
        if (["completed","failed","cancelled"].includes(t.status)) {
          if (mutated) {
            t.revision++;
            t.updatedAt = now();
          }
          if (t.status !== "cancelled" && (t.callback?.status === "pending_delivery" ||
            Object.values(t.manualClaims ?? {}).some(c=>c.status==="pending_delivery"))) pending.push(t.identity.taskId);
          continue;
        }
        const live=t.intents.filter(inFlight);
        if (resumeApproved && t.status==="running" && live.length===1 && live[0]!.approvalId && live[0]!.status==="prepared" &&
          t.reviews?.some(w=>w.decision?.intentId===live[0]!.intentId)) {
          for(const w of t.reviews) if(w.decision?.intentId===live[0]!.intentId) w.decision.queued=false;
          t.revision++;
          continue;
        }
        if (t.status === "running" || live.length) {
          for (const i of live) i.status = i.approvalId ? "uncertain" : "interrupted_by_restart";
          t.status = "interrupted_by_restart";
          mutated = true;
        } else if (mutated && t.status === "waiting_user" && t.pendingAskSeqs.length === 0) {
          // 所有悬空待拍板已被核销且无在途意图时解除 waiting_user 卡死，转入 needs_attention 待核对（不误判 completed）。
          t.status = "needs_attention";
          t.attentionReason = "历史待拍板已核销但未启动后续执行，请核对后继续推进";
        }
        if (mutated) {
          t.revision++;
          t.updatedAt = now();
        }
        if (t.status === "interrupted_by_restart" && !t.recoveryNotifiedAt) interrupted.push({ ...summarizeTask(t), unfinishedBotIds: unfinishedWaveBots(t) });
      }
      return {pendingCallbacks:pending, interrupted};
    },true);
  }

  /** 计划内重启交接成功（commitMatched=true）后自动结案由本次重启触发的原发布任务；异常/失败/未完多分支及待汇总任务一律保留。 */
  async settlePlannedRestartTask(input: {
    sourceSeq: number;
    opsBotId?: string;
    /** 经消息元数据确证为 opsBotId 网关重启中断（非真实业务失败）的结果消息 seq 集合，用于修复旧进程 SIGTERM 先落 failed 的时序竞态。 */
    restartInterruptedResultSeqs?: ReadonlySet<number>;
  }): Promise<Array<{ taskId: BotGroupTaskId; rootSeq: number }>> {
    const sourceSeq = Math.floor(input.sourceSeq);
    if (!Number.isSafeInteger(sourceSeq) || sourceSeq <= 0 || !(await this.exists())) return [];
    const opsBotId = input.opsBotId?.trim() || undefined;
    const restartInterruptedResultSeqs = input.restartInterruptedResultSeqs;
    const allowRestartFailedRecovery = Boolean(opsBotId && restartInterruptedResultSeqs && restartInterruptedResultSeqs.size > 0);
    const isRestartInterruptedFailedIntent = (intent: PersistedDispatchIntent) =>
      allowRestartFailedRecovery
      && intent.status === "failed"
      && intent.targetBotId === opsBotId
      && intent.resultMessageSeq !== undefined
      && restartInterruptedResultSeqs!.has(intent.resultMessageSeq);
    const isPendingSynthesis = (state: PersistedWaveRecord["synthesisState"]) =>
      state === "waiting" || state === "reserved" || state === "running";
    return this.write((f) => {
      const stamp = now();
      const settled: Array<{ taskId: BotGroupTaskId; rootSeq: number }> = [];
      for (const t of Object.values(f.tasks)) {
        if (t.identity.origin !== "human") continue;
        const canConsiderStatus =
          t.status === "running"
          || t.status === "interrupted_by_restart"
          || (t.status === "failed" && allowRestartFailedRecovery);
        if (!canConsiderStatus || t.pendingAskSeqs.length > 0 || t.callback) continue;
        const linked = t.identity.rootSeq === sourceSeq
          || t.intents.some((i) => i.sourceMessageSeq === sourceSeq || i.steeredMessageSeqs?.includes(sourceSeq));
        if (!linked) continue;

        const waves = Object.values(t.waves);
        const restartInterruptedIntentIds = new Set(
          t.intents.filter(isRestartInterruptedFailedIntent).map((i) => i.intentId),
        );
        // 拦截真实失败意图/分支与 attention 挂起波次；仅放行经消息元数据核实为 opsBotId 网关重启中断的意图。
        if (
          t.intents.some((i) => i.status === "failed" && !restartInterruptedIntentIds.has(i.intentId))
          || waves.some((w) =>
            w.synthesisState === "attention"
            || Object.values(w.branchResults).some((b) => b.status === "failed" && !restartInterruptedIntentIds.has(b.intentId)),
          )
        ) {
          continue;
        }

        const activeIntents = t.intents.filter(
          (i) => inFlight(i) || i.status === "interrupted_by_restart" || restartInterruptedIntentIds.has(i.intentId),
        );
        if (activeIntents.length === 0) continue;
        if (t.status === "failed" && !activeIntents.some((i) => restartInterruptedIntentIds.has(i.intentId))) continue;

        const activeWaveKeys = new Set(activeIntents.map((i) => i.waveKey));
        if (opsBotId) {
          if (activeIntents.some((i) => i.targetBotId !== opsBotId)) continue;
          if (waves.some((w) => w.participantBotIds.some((pid) => pid !== opsBotId && !Object.hasOwn(w.branchResults, pid)))) continue;
          if (waves.some((w) => isPendingSynthesis(w.synthesisState) && (!activeWaveKeys.has(w.waveKey) || (!!w.synthesizerBotId && w.synthesizerBotId !== opsBotId)))) continue;
        } else {
          if (activeIntents.length > 1) continue;
          const activeBotId = activeIntents[0]!.targetBotId;
          if (waves.some((w) => w.participantBotIds.some((pid) => pid !== activeBotId && !Object.hasOwn(w.branchResults, pid)))) continue;
          if (waves.some((w) => isPendingSynthesis(w.synthesisState))) continue;
        }

        // 写盘前强校验所有波次均可合法收敛至 settled，杜绝 completed + 非 settled 脏态
        const canAllSettle = waves.every((w) => {
          if (w.synthesisState === "settled") return true;
          if (!activeWaveKeys.has(w.waveKey)) return false;
          const covered = new Set(Object.keys(w.branchResults));
          for (const intent of activeIntents) {
            if (intent.waveKey === w.waveKey) covered.add(intent.targetBotId);
          }
          return w.participantBotIds.every((pid) => covered.has(pid));
        });
        if (!canAllSettle) continue;

        for (const intent of activeIntents) {
          const recoveredFromRestartFailed = restartInterruptedIntentIds.has(intent.intentId);
          intent.status = "completed";
          intent.updatedAt = stamp;
          const wave = t.waves[intent.waveKey];
          if (!wave) continue;
          const prevBranch = wave.branchResults[intent.targetBotId];
          if (!prevBranch || (recoveredFromRestartFailed && prevBranch.status === "failed" && prevBranch.intentId === intent.intentId)) {
            wave.branchResults[intent.targetBotId] = { botId: intent.targetBotId, intentId: intent.intentId, status: "completed" };
          }
          wave.synthesisState = "settled";
          wave.revision += 1;
        }
        if (t.finalResultSeq !== undefined && restartInterruptedResultSeqs?.has(t.finalResultSeq)) {
          delete t.finalResultSeq;
        }
        t.status = "completed";
        t.settledAt = stamp;
        t.updatedAt = stamp;
        t.revision += 1;
        settled.push({ taskId: t.identity.taskId, rootSeq: t.identity.rootSeq });
      }
      return settled;
    }, true);
  }

  /**
   * 管理员手动结案历史重启中断任务（单条/批量上限 50）。
   * 单次原子事务内强校验状态、活跃持有与乐观锁，仅将无在途/待拍板/待回调的 interrupted_by_restart 收敛为 cancelled。
   */
  async settleInterruptedTasks(input: {
    mode?: "selected" | "all_safe";
    taskIds?: string[];
    expectedRevisions?: Record<string, number>;
    reason?: string;
  }): Promise<SettleInterruptedTasksResult> {
    const mode = input.mode ?? "selected";
    const expectedRevisions = input.expectedRevisions;
    const reasonText = input.reason?.trim().slice(0, 120) || "管理员手动结案历史重启中断任务";
    const selectedIds = mode === "selected"
      ? [...new Set((input.taskIds ?? []).map((id) => id.trim()).filter(Boolean))]
      : [];
    if (mode === "selected") {
      if (selectedIds.length === 0) {
        throw new BotGroupValidationError("请选择要清理的历史中断任务", "botgroup_invalid_request", 400);
      }
      if (selectedIds.length > MAX_SETTLE_INTERRUPTED_BATCH) {
        throw new BotGroupValidationError(
          `单批最多清理 ${MAX_SETTLE_INTERRUPTED_BATCH} 条任务`,
          "botgroup_invalid_request",
          400,
        );
      }
    }
    if (!(await this.exists())) {
      return {
        settled: [],
        skipped: selectedIds.map((taskId) => ({ taskId: taskId as BotGroupTaskId, code: "not_found" })),
      };
    }

    return this.write((f) => {
      const stamp = now();
      const settled: SettleInterruptedTasksResult["settled"] = [];
      const skipped: SettleInterruptedTaskSkipItem[] = [];
      const targetIds: string[] = mode === "all_safe"
        ? Object.values(f.tasks)
            .filter((t) => t.status === "interrupted_by_restart")
            .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.identity.rootSeq - b.identity.rootSeq)
            .map((t) => t.identity.taskId)
        : selectedIds;

      for (const rawId of targetIds) {
        if (mode === "all_safe" && settled.length >= MAX_SETTLE_INTERRUPTED_BATCH) break;
        const taskId = rawId as BotGroupTaskId;
        const t = f.tasks[taskId];
        if (!t) {
          skipped.push({ taskId, code: "not_found" });
          continue;
        }
        if (t.status !== "interrupted_by_restart") {
          skipped.push({ taskId, code: "status_changed", currentStatus: t.status, currentRevision: t.revision });
          continue;
        }
        if (t.intents.some(inFlight) || t.pendingAskSeqs.length > 0 || hasActiveCallbackHold(t)) {
          skipped.push({ taskId, code: "active_hold", currentStatus: t.status, currentRevision: t.revision });
          continue;
        }
        const expected = expectedRevisions?.[taskId];
        if (expected !== undefined && t.revision !== expected) {
          skipped.push({ taskId, code: "revision_mismatch", currentStatus: t.status, currentRevision: t.revision });
          continue;
        }

        t.status = "cancelled";
        t.manuallySettled = true;
        t.settledAt = stamp;
        t.updatedAt = stamp;
        t.attentionReason = reasonText;
        t.revision += 1;
        for (const intent of t.intents) {
          if (intent.status === "interrupted_by_restart") {
            intent.status = "cancelled";
            intent.updatedAt = stamp;
          }
        }
        for (const wave of Object.values(t.waves)) {
          if (wave.synthesisState !== "settled") {
            wave.synthesisState = "settled";
            wave.revision += 1;
          }
        }
        settled.push({
          taskId,
          rootSeq: t.identity.rootSeq,
          settledAt: stamp,
          revision: t.revision,
        });
      }

      return { settled, skipped };
    }, false);
  }

  claimCallback(id: BotGroupTaskId, seq: number, recovery: boolean, manual = false) {
    return this.update(id,undefined,(t,f) => {
      check(t.callback && ["completed","failed"].includes(t.status) && t.resultMessageSeqs.includes(seq));
      const key = t.callback.dispatchId + ":" + seq;
      if (f.deliveredCallbacks.some(r => r.key === key)) return;
      const c = t.callback.finalMessageSeq === seq ? t.callback : manual ?
        ((t.manualClaims ??= {})[key] ??= { ...t.callback, claimId: undefined, finalMessageSeq: seq, status: "pending_delivery",
          deliveredAt:undefined,callbackMessageId:undefined,receiverEpoch:undefined,resolvedThreadId:undefined,attempts:0 }) : undefined;
      check(c);
      if (c.status === "delivered" || (c.claimId && !recovery) || (!manual && c.status !== "pending_delivery")) return;
      if (!recovery) c.manual = manual;
      c.claimId = randomUUID();
      c.attempts++;
      return c;
    });
  }

  ackCallback(id: BotGroupTaskId, claim: string, messageId: string) {
    return this.update(id,undefined,(t,f) => {
      const c = [t.callback,...Object.values(t.manualClaims ?? {})].find(v => v?.claimId === claim);
      check(c && c.finalMessageSeq);
      const key = c.dispatchId + ":" + c.finalMessageSeq;
      if (c.status === "delivered") return;
      c.status = "delivered";
      c.deliveredAt = now();
      c.callbackMessageId = messageId;
      f.deliveredCallbacks.push({ key, taskId:id, deliveredAt:c.deliveredAt, callbackMessageId:messageId });
      if (f.deliveredCallbacks.length > MAX_DELIVERED_CALLBACKS) {
        f.deliveredCallbacks.splice(0, f.deliveredCallbacks.length - MAX_DELIVERED_CALLBACKS);
      }
    });
  }
}

export function deliveryScope(t: PersistedTaskRecord, intents = t.intents) {
  return { ...t.identity, ...(intents[0]?.workId ? {workId:intents[0].workId} : {}), waveKey:intents[0]!.waveKey, sourceThreadId:t.callback?.sourceThreadId,
    intents:Object.fromEntries(intents.map(i=>[i.targetBotId,i.intentId])) as Record<string,string> };
}
export function cancelRecord(t: PersistedTaskRecord) {
  // 交棒结果不确定时任务通常已转为 needs_attention，管理员仍需能解除阻塞。
  if (!["running","waiting_user"].includes(t.status) && !t.intents.some(i=>i.status==="uncertain")) return false;
  closeReceipts(t,"cancelled");
  t.status="cancelled";
  t.settledAt = t.updatedAt = now();
  for (const i of t.intents) if (inFlight(i)) i.status="cancelled";
  return true;
}

/** 汇总启动前持久占位，普通成员不能自行升级为收口人。 */
export async function beginDelivery(l: BotGroupTaskLedger, id: BotGroupTaskId, key: string,
  bot:string, intentId:string | undefined, synthesis:boolean, hop:number) {
  return l.update(id,undefined,t=>{
    const w=t.waves[key];
    check(w && t.status==="running");
    if (synthesis) {
      check(w.synthesisState==="waiting" && w.synthesizerBotId===bot &&
        w.participantBotIds.every(b=>Object.hasOwn(w.branchResults,b)));
      w.synthesisIntentId=randomUUID();
      w.synthesisState="running";
      t.intents.push({intentId:w.synthesisIntentId,delivery:"synthesis",sourceTurnId:key+":"+w.revision,
        waveKey:key,targetBotId:bot,hop,status:"prepared",createdAt:now(),updatedAt:now()});
      intentId=w.synthesisIntentId;
    }
    const i=t.intents.find(i=>i.intentId===intentId && i.waveKey===key && i.targetBotId===bot);
    check(i && i.status==="prepared");
    i.status="dispatched";
    const anchors = [...new Set([
      t.identity.rootSeq,
      ...t.intents.flatMap((intent) => [
        ...(!intent.fromBotId && intent.sourceMessageSeq ? [intent.sourceMessageSeq] : []),
        ...(intent.steeredMessageSeqs ?? []),
      ]),
    ])].sort((a,b)=>a-b);
    return {intentId:i.intentId,w,anchors};
  },true);
}
