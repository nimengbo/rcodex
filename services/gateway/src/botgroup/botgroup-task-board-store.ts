import type { BotGroupTaskCallbackState } from "./botgroup-task-board-types.js";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { formatWorklogDateYmd } from "../taskbot-types.js";
import type { TaskBotStore } from "../taskbot-store.js";
import type { BotGroupStore } from "./botgroup-store.js";
import {
  closeSettledBoardSteps,
  extractLedgerTaskBoardSnapshots,
  isInterruptedTask,
  overlayTaskBoardRuntimeState,
  projectGroupTaskBoardIncremental,
  reconcileBoardTaskWithLedger,
  resolveTaskLastStepMs,
  resolveTaskLedgerSnapshot,
  type LedgerTaskBoardSnapshot,
} from "./botgroup-task-board-projector.js";
import { BotGroupTaskLedger } from "./botgroup-task-ledger.js";
import {
  BOARD_AUTO_MERGE_WINDOW_MS,
  BOARD_DONE_FOLLOWUP_MS,
  BOARD_COLD_BACKFILL_DAYS,
  BOARD_COLD_BACKFILL_MAX_MESSAGES,
  BOARD_DEFAULT_LIMIT_PER_COLUMN,
  BOARD_MAX_LIMIT_PER_COLUMN,
  BOARD_MAX_MERGE_SECONDARIES,
  BOARD_MAX_TASKS_PER_GROUP,
  BOARD_PROJECTOR_VERSION,
  BOARD_RETENTION_DAYS,
  BOARD_SYNC_DEBOUNCE_MS,
  type BoardMemberProfile,
  type BoardTaskColumnStatus,
  type BotGroupBoardMergeGroup,
  type BotGroupBoardQueryRange,
  type BotGroupBoardTask,
  type BotGroupTaskBoardActiveMember,
  type BotGroupTaskBoardBadgeResponse,
  type BotGroupTaskBoardFile,
  type BotGroupTaskBoardGroupOption,
  type BotGroupTaskBoardResponse,
  type BotGroupTaskBoardSummary,
  type BotGroupBoardTaskOverrideAction,
} from "./botgroup-task-board-types.js";
import {
  assertValidGroupId,
  mapWithConcurrency,
  BotGroupValidationError,
  type BotGroupConfig,
  type BotGroupLiveMemberActivity,
  type BotGroupMemberPublicView,
  type BotGroupMessage,
} from "./botgroup-types.js";

const TASK_BOARD_FILE = "task-board.json";
const VALID_OVERRIDE_ACTIONS = new Set<string>(["mark_done", "reopen", "ignore", "restore"]);

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await fs.rename(tmpPath, filePath);
}

async function readJsonFile<T>(filePath: string): Promise<T | undefined> {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    return undefined;
  }
}

function clampText(raw: unknown, maxChars: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  const chars = [...cleaned];
  if (chars.length <= maxChars) return cleaned;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…`;
}

function isSameLocalYmd(iso: string | undefined, targetYmd: string): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return false;
  return formatWorklogDateYmd(new Date(ms)) === targetYmd;
}

export interface BotGroupTaskBoardStoreDeps {
  groupStore: BotGroupStore;
  taskBotStore: TaskBotStore;
  getLiveActivities: (
    groupId: string,
    members?: readonly BotGroupMemberPublicView[],
  ) => BotGroupLiveMemberActivity[];
  /** 可选注入群台账轻量内存摘要缓存（命中后零磁盘 I/O）。 */
  getLedgerTaskSnapshots?: (
    groupId: string,
  ) => ReadonlyMap<number, LedgerTaskBoardSnapshot> | undefined;
  /** 缓存未命中并懒加载读取一次台账后的回填回调。 */
  onLedgerSnapshotsLoaded?: (
    groupId: string,
    snapshots: Map<number, LedgerTaskBoardSnapshot>,
  ) => void;
  /** 僵死 running 台账超时降级阈值（默认 10 分钟，供单测注入覆盖）。 */
  staleRunningMs?: number;
  onBoardChanged?: (groupId: string, boardVersion: number) => void;
  now?: () => Date;
}

/**
 * 协作群任务看板持久化与实时投影存储：
 * - 每群独立原子持久化 `task-board.json`，冷启动回填近 7 天最多 400 条消息，热索引上限 30 天 / 300 条；
 * - 150ms 防抖合并增量投影；查询与徽标聚合零 LLM Token 并动态叠加内存 `liveActivity` 与 120s 未认领超时。
 */
export class BotGroupTaskBoardStore {
  private readonly verifiedIndexes = new WeakMap<BotGroupTaskBoardFile, string>();
  private readonly boardsByGroup = new Map<string, BotGroupTaskBoardFile>();
  private readonly fallbackLedgerSnapshotsByGroup = new Map<string, ReadonlyMap<number, LedgerTaskBoardSnapshot>>();
  private readonly writeQueues = new Map<string, Promise<unknown>>();
  private readonly pendingEmitGroups = new Set<string>();
  private boardVersion = 0;
  readonly serverBootId = randomUUID();

  get version() {
    return { boardVersion: this.boardVersion, serverBootId: this.serverBootId };
  }

  private boardChanged(id: string, emit = true) {
    this.boardVersion++;
    if (emit) this.deps.onBoardChanged?.(id, this.boardVersion);
  }

  private readonly syncTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly now: () => Date;

  constructor(private readonly deps: BotGroupTaskBoardStoreDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async dispose(): Promise<void> {
    for (const timer of this.syncTimers.values()) {
      clearTimeout(timer);
    }
    this.syncTimers.clear();
    this.pendingEmitGroups.clear();
    // 每群队尾已串联此前的写入。等待在途投影结束，避免目录回收与原子改名并发。
    // 各写入的异常仍由原调用方处理，关闭时需等所有群都结束。
    await Promise.allSettled(this.writeQueues.values());
  }

  /** 路由只读有界快照，冷启动也不触发消息回填或抢占投影写队列。 */
  async recentRoutingTasks(groupId: string) {
    const id = assertValidGroupId(groupId);
    const board = this.boardsByGroup.get(id) ?? await readJsonFile<BotGroupTaskBoardFile>(this.boardFilePath(id));
    if (board?.groupId !== id || !Array.isArray(board.tasks)) return [];
    const now = this.now().getTime();
    return board.tasks.slice(-BOARD_MAX_TASKS_PER_GROUP).filter(task => {
      if (!task || typeof task.title !== "string" || typeof task.updatedAt !== "string") return false;
      const age = now - Date.parse(task.updatedAt);
      const status = task.effectiveStatus;
      return age >= 0 && (status === "done" ? age <= BOARD_DONE_FOLLOWUP_MS
        : isInterruptedTask(task) ? age <= 24 * 60 * 60_000
        : (status === "running" || status === "attention") && age <= BOARD_AUTO_MERGE_WINDOW_MS);
    }).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.latestSeq - a.latestSeq)
      .slice(0, 5).map(task => ({
        rootSeq: task.rootSeq, title: task.title.slice(0, 64), status: task.effectiveStatus, attentionReason: task.attentionReason,
        ownerName: typeof task.owner?.name === "string" ? task.owner.name : undefined, updatedAt: task.updatedAt,
      }));
  }

  evictGroupCache(groupId: string): void {
    const id = assertValidGroupId(groupId);
    const timer = this.syncTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.syncTimers.delete(id);
    }
    this.pendingEmitGroups.delete(id);
    this.boardsByGroup.delete(id);
    this.fallbackLedgerSnapshotsByGroup.delete(id);
  }

  private getCachedLedgerSnapshots(groupId: string): ReadonlyMap<number, LedgerTaskBoardSnapshot> | undefined {
    return this.deps.getLedgerTaskSnapshots?.(groupId) ?? this.fallbackLedgerSnapshotsByGroup.get(groupId);
  }

  /** 150ms 防抖触发单群增量投影，合并同一轮密集落盘消息。 */
  scheduleGroupSync(groupId: string): void {
    let id: string;
    try {
      id = assertValidGroupId(groupId);
    } catch {
      return;
    }
    this.pendingEmitGroups.add(id);
    const existing = this.syncTimers.get(id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.syncTimers.delete(id);
      void this.syncGroupNow(id, true).catch(() => undefined);
    }, BOARD_SYNC_DEBOUNCE_MS);
    timer.unref?.();
    this.syncTimers.set(id, timer);
  }

  private boardFilePath(groupId: string): string {
    return path.join(this.deps.groupStore.groupDir(groupId), TASK_BOARD_FILE);
  }

  private async enqueueWrite<T>(groupId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.writeQueues.get(groupId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.writeQueues.set(groupId, next);
    try {
      return await next;
    } finally {
      if (this.writeQueues.get(groupId) === next) {
        this.writeQueues.delete(groupId);
      }
    }
  }

  private async buildMemberProfiles(group: BotGroupConfig): Promise<Map<string, BoardMemberProfile>> {
    const map = new Map<string, BoardMemberProfile>();
    await Promise.all(
      group.members.map(async (member) => {
        const bot = await this.deps.taskBotStore.getBot(member.botId).catch(() => undefined);
        map.set(member.botId, {
          botId: member.botId,
          enabled: bot?.enabled === true,
          name: bot?.name?.trim() || member.handle || member.botId,
          isLead: member.isLead,
          handle: member.handle,
          ...(bot?.avatar ? { avatar: bot.avatar } : {}),
        });
      }),
    );
    return map;
  }

  private async fetchColdBackfillMessages(groupId: string, nowMs: number): Promise<BotGroupMessage[]> {
    const cutoffMs = nowMs - BOARD_COLD_BACKFILL_DAYS * 86_400_000;
    const collected: BotGroupMessage[] = [];
    let beforeSeq: number | undefined;

    for (let pageIdx = 0; pageIdx < 2; pageIdx += 1) {
      const remaining = BOARD_COLD_BACKFILL_MAX_MESSAGES - collected.length;
      if (remaining <= 0) break;
      const page = await this.deps.groupStore.queryMessages(groupId, {
        ...(beforeSeq !== undefined ? { beforeSeq } : {}),
        limit: Math.min(200, remaining),
      });
      if (page.messages.length === 0) break;

      let hitOld = false;
      const keptPage: BotGroupMessage[] = [];
      for (const msg of page.messages) {
        const ts = Date.parse(msg.createdAt);
        if (Number.isFinite(ts) && ts < cutoffMs) {
          hitOld = true;
          continue;
        }
        keptPage.push(msg);
      }
      collected.unshift(...keptPage);
      if (hitOld || !page.hasMore) break;
      beforeSeq = page.messages[0]!.seq;
    }
    return collected;
  }

  private async fetchMessagesAfter(groupId: string, afterSeq: number): Promise<BotGroupMessage[]> {
    const collected: BotGroupMessage[] = [];
    let cursor = afterSeq;
    for (let guard = 0; guard < 20; guard += 1) {
      const page = await this.deps.groupStore.queryMessages(groupId, {
        afterSeq: cursor,
        limit: 200,
      });
      if (page.messages.length === 0) break;
      collected.push(...page.messages);
      cursor = page.messages[page.messages.length - 1]!.seq;
      if (!page.hasMore) break;
    }
    return collected;
  }

  private trimBoardRetention(board: BotGroupTaskBoardFile, nowMs: number): boolean {
    const cutoffMs = nowMs - BOARD_RETENTION_DAYS * 86_400_000;
    let mutated = false;

    const kept = board.tasks.filter((task) => {
      const updatedMs = Date.parse(task.updatedAt);
      if (
        Number.isFinite(updatedMs)
        && updatedMs < cutoffMs
        && (task.effectiveStatus === "done" || task.effectiveStatus === "ignored")
      ) {
        mutated = true;
        return false;
      }
      return true;
    });

    if (kept.length > BOARD_MAX_TASKS_PER_GROUP) {
      // 超出 300 条上限时，优先淘汰最旧的已完成/已忽略项，其次淘汰最旧项。
      const sortedForEvict = [...kept].sort((a, b) => {
        const aClosed = a.effectiveStatus === "done" || a.effectiveStatus === "ignored" ? 0 : 1;
        const bClosed = b.effectiveStatus === "done" || b.effectiveStatus === "ignored" ? 0 : 1;
        if (aClosed !== bClosed) return aClosed - bClosed;
        return (Date.parse(a.updatedAt) || 0) - (Date.parse(b.updatedAt) || 0);
      });
      const dropIds = new Set(
        sortedForEvict.slice(0, kept.length - BOARD_MAX_TASKS_PER_GROUP).map((t) => t.id),
      );
      board.tasks = kept.filter((t) => !dropIds.has(t.id));
      mutated = true;
    } else {
      board.tasks = kept;
    }

    const validIds = new Set(board.tasks.map((t) => t.id));
    const nextMerges: BotGroupBoardMergeGroup[] = [];
    const validMergeIds = new Set<string>();
    for (const mg of board.mergeGroups) {
      if (!validIds.has(mg.primaryTaskId)) {
        mutated = true;
        continue;
      }
      const nextSecondaries = mg.secondaryTaskIds.filter((id) => validIds.has(id));
      if (nextSecondaries.length !== mg.secondaryTaskIds.length) mutated = true;
      if (nextSecondaries.length === 0) {
        mutated = true;
        continue;
      }
      nextMerges.push({ ...mg, secondaryTaskIds: nextSecondaries });
      validMergeIds.add(mg.id);
    }
    board.mergeGroups = nextMerges;

    for (const task of board.tasks) {
      if (task.mergeGroupId && !validMergeIds.has(task.mergeGroupId)) {
        delete task.mergeGroupId;
        mutated = true;
      }
    }
    return mutated;
  }

  private normalizeLoadedBoard(
    groupId: string,
    raw: Partial<BotGroupTaskBoardFile> | undefined,
    nowIso: string,
  ): BotGroupTaskBoardFile | undefined {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.tasks)) return undefined;
    return {
      version: 1,
      projectorVersion: typeof raw.projectorVersion === "number" && Number.isFinite(raw.projectorVersion)
        ? Math.floor(raw.projectorVersion)
        : 1,
      groupId,
      lastProjectedSeq: typeof raw.lastProjectedSeq === "number" && Number.isFinite(raw.lastProjectedSeq)
        ? Math.max(0, Math.floor(raw.lastProjectedSeq))
        : 0,
      tasks: raw.tasks,
      mergeGroups: Array.isArray(raw.mergeGroups) ? raw.mergeGroups : [],
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : nowIso,
    };
  }

  /** 将旧投影版本 task-board.json 无损重投影至最新投影版本，保留既有 manualOverride 与 mergeGroups。 */
  private async rebuildBoardPreservingManualState(
    group: BotGroupConfig,
    prevBoard: BotGroupTaskBoardFile,
    latestSeq: number,
    nowMs: number,
    nowIso: string,
  ): Promise<BotGroupTaskBoardFile> {
    const memberByBotId = await this.buildMemberProfiles(group);
    const earliestRootSeq = prevBoard.tasks.length > 0
      ? Math.min(...prevBoard.tasks.map((t) => t.rootSeq))
      : undefined;
    const messages = earliestRootSeq !== undefined && earliestRootSeq > 0
      ? await this.fetchMessagesAfter(group.id, Math.max(0, earliestRootSeq - 1))
      : await this.fetchColdBackfillMessages(group.id, nowMs);
    const projected = projectGroupTaskBoardIncremental({
      group,
      messages,
      memberByBotId,
    });

    const callbacks = new Map(prevBoard.tasks.map(t => [t.id, t.callbackState]));
    const overrideById = new Map(
      prevBoard.tasks
        .filter((t) => t.manualOverride)
        .map((t) => [t.id, t.manualOverride!]),
    );
    const mergeIdByTaskId = new Map(
      prevBoard.tasks
        .filter((t) => t.mergeGroupId)
        .map((t) => [t.id, t.mergeGroupId!]),
    );

    const reconciledTasks = projected.tasks.map((task) => {
      const override = overrideById.get(task.id);
      const mergeGroupId = mergeIdByTaskId.get(task.id);
      const nextTask = {
        ...task,
        ...(callbacks.has(task.id) ? { callbackState: callbacks.get(task.id) } : {}),
        ...(override ? { manualOverride: override, effectiveStatus: override.status } : {}),
        ...(mergeGroupId ? { mergeGroupId } : {}),
      };
      if (override?.status === "done") {
        nextTask.completedAt = nextTask.completedAt ?? override.at;
      }
      return nextTask;
    });

    return {
      version: 1,
      projectorVersion: BOARD_PROJECTOR_VERSION,
      groupId: group.id,
      lastProjectedSeq: Math.max(latestSeq, prevBoard.lastProjectedSeq, projected.lastProjectedSeq),
      tasks: reconciledTasks,
      mergeGroups: prevBoard.mergeGroups,
      updatedAt: nowIso,
    };
  }

  /** 将指定协作群同步至最新消息序号（冷启动回填或增量投影），返回最新持久化快照。 */
  // 随看板快照回收，避免在每次手动补发时查找历史群消息。
  private readonly callbackIndexes = new WeakMap<BotGroupTaskBoardFile, Map<string | number, BotGroupBoardTask>>();

  async lookupCallbackTask(groupId: string, taskId?: string, seq?: number) {
    const board = await this.syncGroupNow(groupId, true);
    if (!board) throw new BotGroupValidationError("协作群不存在", "botgroup_not_found", 404);
    let index = this.callbackIndexes.get(board);
    if (!index) {
      index = new Map();
      for (const task of board.tasks) {
        index.set(task.id, task);
        for (const step of task.steps) if (step.seq) index.set(step.seq, task);
      }
      this.callbackIndexes.set(board, index);
    }
    return index.get(taskId ?? seq!);
  }

  async patchTaskCallbackState(groupId: string, taskId: string,
    update: (state?: BotGroupTaskCallbackState) => BotGroupTaskCallbackState) {
    return this.enqueueWrite(groupId, async () => {
      const board = this.boardsByGroup.get(groupId);
      const task = board?.tasks.find(t => t.id === taskId);
      if (!board || !task) throw new BotGroupValidationError("派单任务不存在", "botgroup_callback_task_not_found", 404);
      const callbackState = update(task.callbackState);
      const updatedAt = this.now().toISOString();
      await atomicWriteJson(this.boardFilePath(groupId), { ...board, updatedAt,
        tasks: board.tasks.map(t => t === task ? { ...t, callbackState } : t) });
      task.callbackState = callbackState;
      board.updatedAt = updatedAt;
      this.boardChanged(groupId);
      return callbackState;
    });
  }

  async syncGroupNow(groupId: string, emitEvent = false): Promise<BotGroupTaskBoardFile | undefined> {
    const id = assertValidGroupId(groupId);
    const pendingTimer = this.syncTimers.get(id);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      this.syncTimers.delete(id);
    }
    return this.enqueueWrite(id, async () => {
      // 在写队列内领取广播责任，避免较早入队的只读同步抢先落盘。
      const shouldEmit = this.pendingEmitGroups.delete(id) || emitEvent;
      const group = await this.deps.groupStore.getGroup(id);
      if (!group) {
        this.boardsByGroup.delete(id);
        return undefined;
      }

      const nowMs = this.now().getTime();
      const nowIso = new Date(nowMs).toISOString();
      const msgIndex = await this.deps.groupStore.getMessageIndex(id);
      let board = this.boardsByGroup.get(id);
      let loadedFromDisk = Boolean(board);

      if (!board) {
        const disk = await readJsonFile<Partial<BotGroupTaskBoardFile>>(this.boardFilePath(id));
        board = this.normalizeLoadedBoard(id, disk, nowIso);
        loadedFromDisk = Boolean(board);
      }

      let dirty = false;
      if (!board) {
        const memberByBotId = await this.buildMemberProfiles(group);
        const backfillMessages = await this.fetchColdBackfillMessages(id, nowMs);
        const projected = projectGroupTaskBoardIncremental({
          group,
          messages: backfillMessages,
          memberByBotId,
        });
        board = {
          version: 1,
          projectorVersion: BOARD_PROJECTOR_VERSION,
          groupId: id,
          lastProjectedSeq: Math.max(msgIndex.latestSeq, projected.lastProjectedSeq),
          tasks: projected.tasks,
          mergeGroups: [],
          updatedAt: nowIso,
        };
        dirty = true;
      } else if (board.projectorVersion !== BOARD_PROJECTOR_VERSION) {
        board = await this.rebuildBoardPreservingManualState(
          group,
          board,
          msgIndex.latestSeq,
          nowMs,
          nowIso,
        );
        dirty = true;
      } else if (msgIndex.latestSeq > board.lastProjectedSeq) {
        const delta = await this.fetchMessagesAfter(id, board.lastProjectedSeq);
        const memberByBotId = await this.buildMemberProfiles(group);
        const projected = projectGroupTaskBoardIncremental({
          group,
          messages: delta,
          memberByBotId,
          existingTasks: board.tasks,
        });
        board = {
          ...board,
          lastProjectedSeq: Math.max(msgIndex.latestSeq, projected.lastProjectedSeq),
          tasks: projected.tasks,
          updatedAt: nowIso,
        };
        dirty = dirty || projected.changed || msgIndex.latestSeq > 0;
      }

      // 忽略只更新旧消息，不推进游标。仅对缺席未决索引的等待步骤复核原卡，避免索引截断误清。
      const pending = new Set(msgIndex.pendingAsks?.map(ask => ask.seq));
      const stamp = JSON.stringify([msgIndex.latestSeq, msgIndex.updatedAt, ...pending]);
      // 投影替换对象时自动失效。忽略卡片不推进序号，因此还要比较更新时间及未决集合。
      const verified = msgIndex.latestSeq <= board.lastProjectedSeq && this.verifiedIndexes.get(board) === stamp;
      if (!verified) {
        const candidates = new Set<number>();
        const waiting = board.tasks.filter(task => task.attentionReason === "waiting_user");
        for (const task of waiting) {
          for (const step of task.steps) {
            if (step.state === "waiting" && step.seq !== undefined && !pending.has(step.seq)) candidates.add(step.seq);
          }
        }
        const settled = new Set<number>();
        if (candidates.size) {
          const messages = await this.deps.groupStore.getMessagesBySeqs(id, candidates);
          for (const [seq, msg] of messages) {
            const status = msg.meta?.askUserStatus;
            if (status === "resolved" || status === "dismissed") settled.add(seq);
          }
          // 归档切换时可能暂时缺行，下一次轮询重试。
          if (messages.size === candidates.size) this.verifiedIndexes.set(board, stamp);
        } else {
          this.verifiedIndexes.set(board, stamp);
        }
        if (settled.size) {
          for (const task of waiting) {
            if (task.steps.some(step => step.state === "waiting" && step.seq !== undefined && settled.has(step.seq))) {
              closeSettledBoardSteps(task, settled);
            }
          }
          board.updatedAt = nowIso;
          dirty = true;
        }
      }

      // 权威台账联动投影：优先消费内存快照，仅缓存未命中且磁盘存在台账时懒加载读盘一次（含 B04-A 规则与防卡死兜底）。
      let ledgerSnapshots = this.getCachedLedgerSnapshots(id);
      if (ledgerSnapshots === undefined) {
        const ledger = new BotGroupTaskLedger(this.deps.groupStore.groupDir(id), id);
        if (await ledger.exists()) {
          const ledgerFile = await ledger.read().catch(() => undefined);
          if (ledgerFile) {
            const extracted = extractLedgerTaskBoardSnapshots(ledgerFile);
            this.fallbackLedgerSnapshotsByGroup.set(id, extracted);
            this.deps.onLedgerSnapshotsLoaded?.(id, extracted);
            ledgerSnapshots = extracted;
          }
        } else if (this.deps.getLedgerTaskSnapshots) {
          // 注入了提交驱动缓存时写入空 Map 占位，避免无台账历史群每次 syncGroupNow 重复 stat。
          const empty = new Map<number, LedgerTaskBoardSnapshot>();
          this.fallbackLedgerSnapshotsByGroup.set(id, empty);
          ledgerSnapshots = empty;
        }
      }
      if (ledgerSnapshots && ledgerSnapshots.size > 0) {
        const liveActivities = this.deps.getLiveActivities(id);
        let ledgerChanged = false;
        for (const task of board.tasks) {
          const snapshot = resolveTaskLedgerSnapshot(task, ledgerSnapshots);
          if (!snapshot) continue;
          const matchingLives = liveActivities.filter((live) => {
            const seqs = live.sourceMessageSeqs ?? [];
            if (seqs.length === 0) return false;
            return (
              seqs.includes(task.rootSeq)
              || task.mergedMessageSeqs.some((mSeq) => seqs.includes(mSeq))
              || task.steps.some((s) => s.seq !== undefined && seqs.includes(s.seq))
            );
          });
          const hasWaitingLiveActivity = matchingLives.some(
            (live) => live.status === "waiting_approval" || live.status === "waiting_input",
          );
          if (
            reconcileBoardTaskWithLedger(task, snapshot, {
              hasLiveActivity: matchingLives.length > 0,
              hasWaitingLiveActivity,
              nowMs,
              staleRunningMs: this.deps.staleRunningMs,
            })
          ) {
            ledgerChanged = true;
          }
        }
        if (ledgerChanged) {
          board.updatedAt = nowIso;
          dirty = true;
        }
      }

      if (this.trimBoardRetention(board, nowMs)) {
        this.callbackIndexes.delete(board);
        board.updatedAt = nowIso;
        dirty = true;
      }

      this.boardsByGroup.set(id, board);
      if (dirty || !loadedFromDisk) {
        await atomicWriteJson(this.boardFilePath(id), board);
        // 同步期间也可能收到刚落盘的消息；保留新标记供下一轮处理后续增量。
        if (dirty) this.boardChanged(id, shouldEmit || this.pendingEmitGroups.has(id));
      }
      return board;
    });
  }

  async runtimeTask(group: BotGroupConfig, taskId: string, emit = false) {
    const board = await this.syncGroupNow(group.id, emit);
    if (!board) return;
    const tasks = await this.projectRuntimeTasksForGroup(group, board, this.now().getTime());
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;
    const snapshots = this.getCachedLedgerSnapshots(group.id);
    return { task, snapshot: snapshots && resolveTaskLedgerSnapshot(task, snapshots) };
  }

  async resolveTaskRootSeqByMessageSeq(groupId: string, seq: number) {
    const board = await this.syncGroupNow(groupId);
    const task = board?.tasks.find(t => t.rootSeq === seq || t.mergedMessageSeqs.includes(seq)
      || t.steps.some(step => step.seq === seq));
    if (task && (task.effectiveStatus === "running" || isInterruptedTask(task))) return task.rootSeq;
    return undefined;
  }

  private async ensureGroupBoardForBadge(group: BotGroupConfig): Promise<BotGroupTaskBoardFile> {
    const cached = this.boardsByGroup.get(group.id);
    if (cached) return cached;
    return (await this.syncGroupNow(group.id, false)) ?? {
      version: 1,
      groupId: group.id,
      lastProjectedSeq: 0,
      tasks: [],
      mergeGroups: [],
      updatedAt: this.now().toISOString(),
    };
  }

  private async projectRuntimeTasksForGroup(
    group: BotGroupConfig,
    board: BotGroupTaskBoardFile,
    nowMs: number,
  ): Promise<BotGroupBoardTask[]> {
    const memberByBotId = await this.buildMemberProfiles(group);
    const liveActivities = this.deps.getLiveActivities(group.id);
    return overlayTaskBoardRuntimeState({
      group,
      tasks: board.tasks,
      liveActivities,
      memberByBotId,
      nowMs,
      ledgerSnapshots: this.getCachedLedgerSnapshots(group.id),
      staleRunningMs: this.deps.staleRunningMs,
    });
  }

  /** 轻量聚合全平台未闭环与今日进度徽标（命中热缓存时零磁盘 I/O）。 */
  async getBadge(): Promise<BotGroupTaskBoardBadgeResponse> {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const todayYmd = formatWorklogDateYmd(nowDate);
    const groups = await this.deps.groupStore.listGroups();

    let attentionCount = 0;
    let runningCount = 0;
    let todayDone = 0;
    let todayTotal = 0;
    const byGroup: Record<string, { attentionCount: number; runningCount: number }> = {};

    for (const group of groups) {
      const board = await this.ensureGroupBoardForBadge(group);
      const tasks = overlayTaskBoardRuntimeState({
        group,
        tasks: board.tasks,
        liveActivities: this.deps.getLiveActivities(group.id),
        memberByBotId: new Map(),
        nowMs,
        ledgerSnapshots: this.getCachedLedgerSnapshots(group.id),
        staleRunningMs: this.deps.staleRunningMs,
      });

      let gAttention = 0;
      let gRunning = 0;
      for (const task of tasks) {
        if (task.effectiveStatus === "ignored") continue;
        if (task.effectiveStatus === "attention") gAttention += 1;
        else if (task.effectiveStatus === "running") gRunning += 1;
        if (isSameLocalYmd(task.createdAt, todayYmd) || isSameLocalYmd(task.updatedAt, todayYmd)) {
          todayTotal += 1;
          if (task.effectiveStatus === "done") todayDone += 1;
        }
      }
      attentionCount += gAttention;
      runningCount += gRunning;
      byGroup[group.id] = { attentionCount: gAttention, runningCount: gRunning };
    }

    return {
      ok: true,
      attentionCount,
      runningCount,
      todayDone,
      todayTotal,
      byGroup,
    };
  }

  /** 查询全平台或单群的任务看板（含摘要、群分组计数、活跃成员、任务与可逆合并组）。 */
  async getTaskBoard(query: {
    groupId?: string;
    range?: BotGroupBoardQueryRange;
    includeIgnored?: boolean;
    limitPerColumn?: number;
  } = {}): Promise<BotGroupTaskBoardResponse> {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const todayYmd = formatWorklogDateYmd(nowDate);
    const range: BotGroupBoardQueryRange =
      query.range === "7d" || query.range === "open" ? query.range : "today";
    const includeIgnored = query.includeIgnored === true;
    const limitPerColumn = Math.max(
      1,
      Math.min(BOARD_MAX_LIMIT_PER_COLUMN, Math.floor(query.limitPerColumn ?? BOARD_DEFAULT_LIMIT_PER_COLUMN)),
    );

    const filterGroupId = query.groupId?.trim() ? assertValidGroupId(query.groupId) : undefined;
    const allGroups = await this.deps.groupStore.listGroups();
    if (filterGroupId && !allGroups.some((g) => g.id === filterGroupId)) {
      throw new BotGroupValidationError(`研发群 ${filterGroupId} 不存在`, "botgroup_not_found", 404);
    }

    const groupOptions: BotGroupTaskBoardGroupOption[] = [];
    const scopedTasks: BotGroupBoardTask[] = [];
    const scopedMerges: BotGroupBoardMergeGroup[] = [];

    // 限制同时展开的归档数，并按原群顺序汇总。
    const snapshots = await mapWithConcurrency(allGroups, 4, async group => {
      const board = await this.syncGroupNow(group.id, false);
      const tasks = board ? await this.projectRuntimeTasksForGroup(group, board, nowMs) : [];

      return { group, board, tasks };
    });
    for (const { group, board, tasks } of snapshots) {
      let gAttention = 0;
      let gRunning = 0;
      let gTodayTotal = 0;
      let gTodayDone = 0;
      for (const task of tasks) {
        if (task.effectiveStatus === "ignored") continue;
        if (task.effectiveStatus === "attention") gAttention += 1;
        else if (task.effectiveStatus === "running") gRunning += 1;
        if (isSameLocalYmd(task.createdAt, todayYmd) || isSameLocalYmd(task.updatedAt, todayYmd)) {
          gTodayTotal += 1;
          if (task.effectiveStatus === "done") gTodayDone += 1;
        }
      }
      groupOptions.push({
        groupId: group.id,
        name: group.name,
        attentionCount: gAttention,
        runningCount: gRunning,
        todayDone: gTodayDone,
        todayTotal: gTodayTotal,
      });

      if (!filterGroupId || group.id === filterGroupId) {
        scopedTasks.push(...tasks);
        if (board) scopedMerges.push(...board.mergeGroups);
      }
    }

    let todayTotal = 0;
    let todayDone = 0;
    for (const task of scopedTasks) {
      if (task.effectiveStatus === "ignored") continue;
      if (isSameLocalYmd(task.createdAt, todayYmd) || isSameLocalYmd(task.updatedAt, todayYmd)) {
        todayTotal += 1;
        if (task.effectiveStatus === "done") todayDone += 1;
      }
    }

    const cutoff7dMs = nowMs - 7 * 86_400_000;
    const inRange = scopedTasks.filter((task) => {
      if (range === "open") {
        return task.effectiveStatus === "attention" || task.effectiveStatus === "running";
      }
      if (range === "7d") {
        const latestMs = Math.max(Date.parse(task.createdAt) || 0, Date.parse(task.updatedAt) || 0);
        return latestMs >= cutoff7dMs;
      }
      return isSameLocalYmd(task.createdAt, todayYmd) || isSameLocalYmd(task.updatedAt, todayYmd);
    });

    const buckets: Record<BoardTaskColumnStatus, BotGroupBoardTask[]> = {
      attention: [],
      running: [],
      done: [],
      ignored: [],
    };
    for (const task of inRange) {
      buckets[task.effectiveStatus].push(task);
    }

    const sortNewest = (a: BotGroupBoardTask, b: BotGroupBoardTask) => {
      // 严格按任务最后一步真实执行时间倒序排列，同毫秒时按最新消息序号降序兜底
      const msDiff = resolveTaskLastStepMs(b) - resolveTaskLastStepMs(a);
      return msDiff !== 0 ? msDiff : b.latestSeq - a.latestSeq || b.rootSeq - a.rootSeq;
    };
    for (const key of ["attention", "running", "done", "ignored"] as const) {
      buckets[key].sort(sortNewest);
    }

    const summary: BotGroupTaskBoardSummary = {
      todayTotal,
      todayDone,
      attentionCount: buckets.attention.length,
      runningCount: buckets.running.length,
      doneCount: buckets.done.length,
      ignoredCount: buckets.ignored.length,
    };

    const hasMoreByColumn: Record<BoardTaskColumnStatus, boolean> = {
      attention: buckets.attention.length > limitPerColumn,
      running: buckets.running.length > limitPerColumn,
      done: buckets.done.length > limitPerColumn,
      ignored: includeIgnored ? buckets.ignored.length > limitPerColumn : false,
    };

    const selectedTasks: BotGroupBoardTask[] = [
      ...buckets.attention.slice(0, limitPerColumn),
      ...buckets.running.slice(0, limitPerColumn),
      ...buckets.done.slice(0, limitPerColumn),
      ...(includeIgnored ? buckets.ignored.slice(0, limitPerColumn) : []),
    ];

    // 确保返回列表中包含的合并组能够对齐所有已关联的成员分支任务。
    const selectedIdSet = new Set(selectedTasks.map((t) => t.id));
    const scopedTaskById = new Map(scopedTasks.map((t) => [t.id, t]));
    const visibleMerges: BotGroupBoardMergeGroup[] = [];
    for (const mg of scopedMerges) {
      const touches = selectedIdSet.has(mg.primaryTaskId)
        || mg.secondaryTaskIds.some((id) => selectedIdSet.has(id));
      if (!touches) continue;
      visibleMerges.push(mg);
      for (const relId of [mg.primaryTaskId, ...mg.secondaryTaskIds]) {
        if (selectedIdSet.has(relId)) continue;
        const relTask = scopedTaskById.get(relId);
        if (!relTask) continue;
        if (!includeIgnored && relTask.effectiveStatus === "ignored") continue;
        selectedTasks.push(relTask);
        selectedIdSet.add(relId);
      }
    }

    const activeMemberMap = new Map<string, BotGroupTaskBoardActiveMember>();
    for (const task of inRange) {
      if (task.effectiveStatus === "ignored") continue;
      const seenInTask = new Set<string>();
      for (const step of task.steps) {
        if (!step.botId || seenInTask.has(step.botId)) continue;
        seenInTask.add(step.botId);
        const cur = activeMemberMap.get(step.botId);
        if (cur) {
          cur.taskCount += 1;
        } else {
          activeMemberMap.set(step.botId, {
            botId: step.botId,
            name: step.name,
            ...(step.avatar ? { avatar: step.avatar } : {}),
            taskCount: 1,
          });
        }
      }
      if (task.owner?.botId && !seenInTask.has(task.owner.botId)) {
        const cur = activeMemberMap.get(task.owner.botId);
        if (cur) {
          cur.taskCount += 1;
        } else {
          activeMemberMap.set(task.owner.botId, {
            botId: task.owner.botId,
            name: task.owner.name,
            ...(task.owner.avatar ? { avatar: task.owner.avatar } : {}),
            taskCount: 1,
          });
        }
      }
    }
    const activeMembers = [...activeMemberMap.values()].sort(
      (a, b) => b.taskCount - a.taskCount || a.name.localeCompare(b.name),
    );

    return {
      ok: true,
      generatedAt: nowDate.toISOString(),
      ...this.version,
      summary,
      groups: groupOptions,
      activeMembers,
      tasks: selectedTasks,
      mergeGroups: visibleMerges,
      hasMoreByColumn,
    };
  }

  /** 人工状态校准（mark_done / reopen / ignore / restore），返回受影响 ID 与 previousOverrides 供 Undo。 */
  async patchTaskOverride(
    groupId: string,
    taskId: string,
    input: { action?: unknown; applyToMergeGroup?: boolean },
  ): Promise<{
    task: BotGroupBoardTask;
    affectedTaskIds: string[];
    previousOverrides: Record<string, { status: "done" | "ignored"; at: string } | null>;
  }> {
    const id = assertValidGroupId(groupId);
    const cleanTaskId = taskId.trim();
    const action = typeof input.action === "string" ? input.action.trim() : "";
    if (!VALID_OVERRIDE_ACTIONS.has(action)) {
      throw new BotGroupValidationError(
        "action 仅支持 mark_done、reopen、ignore 或 restore",
        "botgroup_task_board_invalid_action",
        400,
      );
    }

    await this.syncGroupNow(id, false);
    return this.enqueueWrite(id, async () => {
      const group = await this.deps.groupStore.getGroup(id);
      if (!group) {
        throw new BotGroupValidationError(`研发群 ${id} 不存在`, "botgroup_not_found", 404);
      }
      const board = this.boardsByGroup.get(id);
      const target = board?.tasks.find((t) => t.id === cleanTaskId);
      if (!board || !target) {
        throw new BotGroupValidationError(`找不到需求 ${cleanTaskId}`, "botgroup_task_not_found", 404);
      }

      const applyToMerge = input.applyToMergeGroup !== false;
      const mergeGroup = applyToMerge && target.mergeGroupId
        ? board.mergeGroups.find((mg) => mg.id === target.mergeGroupId)
        : undefined;
      const candidateIds = mergeGroup
        ? [...new Set([mergeGroup.primaryTaskId, ...mergeGroup.secondaryTaskIds])]
        : [target.id];

      const nowMs = this.now().getTime();
      const nowIso = new Date(nowMs).toISOString();
      const previousOverrides: Record<string, { status: "done" | "ignored"; at: string } | null> = {};
      const affectedTaskIds: string[] = [];

      for (const relId of candidateIds) {
        const rel = board.tasks.find((t) => t.id === relId);
        if (!rel) continue;
        affectedTaskIds.push(rel.id);
        previousOverrides[rel.id] = rel.manualOverride ? { ...rel.manualOverride } : null;

        const typedAction = action as BotGroupBoardTaskOverrideAction;
        if (typedAction === "mark_done") {
          rel.manualOverride = { status: "done", at: nowIso };
          rel.effectiveStatus = "done";
          rel.completedAt = rel.completedAt ?? nowIso;
        } else if (typedAction === "ignore") {
          rel.manualOverride = { status: "ignored", at: nowIso };
          rel.effectiveStatus = "ignored";
        } else {
          delete rel.manualOverride;
          rel.effectiveStatus = rel.autoStatus;
        }
      }

      board.updatedAt = nowIso;
      this.boardsByGroup.set(id, board);
      await atomicWriteJson(this.boardFilePath(id), board);
      this.boardChanged(id);

      const runtimeTasks = await this.projectRuntimeTasksForGroup(group, board, nowMs);
      const runtimeTarget = runtimeTasks.find((t) => t.id === target.id) ?? target;
      return {
        task: runtimeTarget,
        affectedTaskIds,
        previousOverrides,
      };
    });
  }

  /** 建立同群内非破坏、可逆的「合并分支」关系，严禁篡改原原子需求步骤与边。 */
  async createMerge(
    groupId: string,
    input: { primaryTaskId?: unknown; secondaryTaskId?: unknown; label?: unknown; summary?: unknown },
  ): Promise<BotGroupBoardMergeGroup> {
    const id = assertValidGroupId(groupId);
    const primaryTaskId = typeof input.primaryTaskId === "string" ? input.primaryTaskId.trim() : "";
    const secondaryTaskId = typeof input.secondaryTaskId === "string" ? input.secondaryTaskId.trim() : "";
    if (!primaryTaskId || !secondaryTaskId || primaryTaskId === secondaryTaskId) {
      throw new BotGroupValidationError(
        "必须指定不同的主线需求与并入分支需求 ID",
        "botgroup_task_merge_invalid",
        400,
      );
    }

    const extractEmbeddedGroup = (taskId: string): string | undefined => {
      if (!taskId.startsWith("bt_")) return undefined;
      const lastUnderscore = taskId.lastIndexOf("_");
      if (lastUnderscore <= 3) return undefined;
      return taskId.slice(3, lastUnderscore);
    };
    const primaryEmbeddedGroup = extractEmbeddedGroup(primaryTaskId);
    const secondaryEmbeddedGroup = extractEmbeddedGroup(secondaryTaskId);
    if (
      (primaryEmbeddedGroup && primaryEmbeddedGroup !== id)
      || (secondaryEmbeddedGroup && secondaryEmbeddedGroup !== id)
    ) {
      throw new BotGroupValidationError(
        "禁止跨协作群合并需求",
        "botgroup_task_merge_conflict",
        409,
      );
    }

    await this.syncGroupNow(id, false);
    return this.enqueueWrite(id, async () => {
      const group = await this.deps.groupStore.getGroup(id);
      if (!group) {
        throw new BotGroupValidationError(`研发群 ${id} 不存在`, "botgroup_not_found", 404);
      }
      const board = this.boardsByGroup.get(id);
      if (!board) {
        throw new BotGroupValidationError("找不到目标需求", "botgroup_task_not_found", 404);
      }

      const primaryTask = board.tasks.find((t) => t.id === primaryTaskId);
      const secondaryTask = board.tasks.find((t) => t.id === secondaryTaskId);
      if (!primaryTask || !secondaryTask) {
        throw new BotGroupValidationError("找不到指定的合并需求", "botgroup_task_not_found", 404);
      }
      if (primaryTask.effectiveStatus === "ignored" || secondaryTask.effectiveStatus === "ignored") {
        throw new BotGroupValidationError(
          "已忽略的需求不能参与合并",
          "botgroup_task_merge_conflict",
          409,
        );
      }
      if (secondaryTask.mergeGroupId) {
        throw new BotGroupValidationError(
          "分支需求已在其他合并组内，禁止嵌套二次合并，请先拆回",
          "botgroup_task_merge_conflict",
          409,
        );
      }

      const nowIso = this.now().toISOString();
      const label = clampText(input.label, 12);
      const summary = clampText(input.summary, 120);

      let mergeGroup: BotGroupBoardMergeGroup;
      if (primaryTask.mergeGroupId) {
        const existingMg = board.mergeGroups.find((mg) => mg.id === primaryTask.mergeGroupId);
        if (!existingMg || existingMg.primaryTaskId !== primaryTask.id) {
          throw new BotGroupValidationError(
            "主线需求当前作为分支存在于其他合并组中，禁止嵌套合并，请先拆回",
            "botgroup_task_merge_conflict",
            409,
          );
        }
        if (existingMg.secondaryTaskIds.length >= BOARD_MAX_MERGE_SECONDARIES) {
          throw new BotGroupValidationError(
            `单个合并组最多并入 ${BOARD_MAX_MERGE_SECONDARIES} 条分支需求`,
            "botgroup_task_merge_conflict",
            409,
          );
        }
        existingMg.secondaryTaskIds.push(secondaryTask.id);
        if (label) existingMg.label = label;
        if (summary) existingMg.summary = summary;
        secondaryTask.mergeGroupId = existingMg.id;
        mergeGroup = existingMg;
      } else {
        mergeGroup = {
          id: `mg_${randomUUID().slice(0, 8)}`,
          groupId: id,
          primaryTaskId: primaryTask.id,
          secondaryTaskIds: [secondaryTask.id],
          label: label ?? "合并推进",
          ...(summary ? { summary } : {}),
          mergedAt: nowIso,
          createdAt: nowIso,
        };
        board.mergeGroups.push(mergeGroup);
        primaryTask.mergeGroupId = mergeGroup.id;
        secondaryTask.mergeGroupId = mergeGroup.id;
      }

      board.updatedAt = nowIso;
      this.boardsByGroup.set(id, board);
      await atomicWriteJson(this.boardFilePath(id), board);
      this.boardChanged(id);
      return mergeGroup;
    });
  }

  /** 无损拆回整组或单条分支需求。 */
  async deleteMerge(groupId: string, mergeId: string, taskId?: string): Promise<string[]> {
    const id = assertValidGroupId(groupId);
    const cleanMergeId = mergeId.trim();
    const cleanTaskId = taskId?.trim() || undefined;

    await this.syncGroupNow(id, false);
    return this.enqueueWrite(id, async () => {
      const group = await this.deps.groupStore.getGroup(id);
      if (!group) {
        throw new BotGroupValidationError(`研发群 ${id} 不存在`, "botgroup_not_found", 404);
      }
      const board = this.boardsByGroup.get(id);
      const mgIdx = board ? board.mergeGroups.findIndex((mg) => mg.id === cleanMergeId) : -1;
      if (!board || mgIdx < 0) {
        throw new BotGroupValidationError(
          `找不到合并分支 ${cleanMergeId}`,
          "botgroup_task_merge_not_found",
          404,
        );
      }

      const mg = board.mergeGroups[mgIdx]!;
      const unmergedTaskIds: string[] = [];

      if (cleanTaskId && cleanTaskId !== mg.primaryTaskId) {
        if (!mg.secondaryTaskIds.includes(cleanTaskId)) {
          throw new BotGroupValidationError(
            `合并组中不存在需求 ${cleanTaskId}`,
            "botgroup_task_not_found",
            404,
          );
        }
        mg.secondaryTaskIds = mg.secondaryTaskIds.filter((tid) => tid !== cleanTaskId);
        unmergedTaskIds.push(cleanTaskId);
        if (mg.secondaryTaskIds.length === 0) {
          board.mergeGroups.splice(mgIdx, 1);
          unmergedTaskIds.push(mg.primaryTaskId);
        }
      } else {
        board.mergeGroups.splice(mgIdx, 1);
        unmergedTaskIds.push(mg.primaryTaskId, ...mg.secondaryTaskIds);
      }

      const unmergedSet = new Set(unmergedTaskIds);
      for (const task of board.tasks) {
        if (unmergedSet.has(task.id)) {
          delete task.mergeGroupId;
        }
      }

      board.updatedAt = this.now().toISOString();
      this.boardsByGroup.set(id, board);
      await atomicWriteJson(this.boardFilePath(id), board);
      this.boardChanged(id);
      return unmergedTaskIds;
    });
  }
}
