import type { BotGroupTaskId, BotGroupTaskOrigin, BotGroupMessage } from "./botgroup-types.js";

type SynthesisRetry = Pick<BotGroupDeliveryItem, "completedBotIds" | "failedBotIds" | "passedBotIds" | "deferredAskUserBotIds" | "hop">;

export interface DeliveryScope {
  workId?:string;
  initialHop?:number;
  approvalId?:string;
  taskId: BotGroupTaskId;
  waveKey: string;
  origin: BotGroupTaskOrigin;
  replyToAskSeq?: number;
  sourceThreadId?: string;
  dispatchId?: string;
  scheduleRunId?: string;
  deployHandoffId?: string;
  intents: Record<string,string>;
}

export function batchKey(i: BotGroupDeliveryItem) {
  const s = i.scope;
  if (!s?.taskId || !s.waveKey || i.isSynthesis || i.generation == null) return;
  return JSON.stringify([i.groupId,i.targetBotId,s.taskId,i.generation,s.waveKey,s.replyToAskSeq,
    s.dispatchId,s.sourceThreadId,s.scheduleRunId,s.deployHandoffId]);
}

export async function readContinuous(previous: number, read: (afterSeq:number) =>
  Promise<{messages:BotGroupMessage[];latestSeq:number}>) {
  const messages: BotGroupMessage[] = [];
  let upper: number | undefined;
  let cursor = previous;
  for (let page=0;page<4;page++) {
    const result = await read(cursor);
    upper ??= result.latestSeq;
    if (!result.messages.length) break;
    for (const m of result.messages.slice(0,24)) {
      if (m.seq !== cursor + 1 || m.seq > upper) return messages;
      messages.push(m);
      cursor = m.seq;
    }
    if (cursor >= upper) break;
  }
  return messages;
}

import { randomUUID } from "node:crypto";
import {
  BOTGROUP_COALESCE_MAX_ITEMS,
  BOTGROUP_COALESCE_WINDOW_MS,
  BOTGROUP_DEFAULT_AUTONOMOUS_HOPS,
  BOTGROUP_MAX_DELIVERY_BATCH,
  BOTGROUP_MAX_PINGPONG_LIMIT,
  BOTGROUP_PINGPONG_LIMIT,
} from "./botgroup-types.js";
import {
  canCoalesceDeliveryItems,
  clampCoalesceWindowMs,
  CoalesceWindowManager,
  createBotGroupSchedulingMetrics,
  type BotGroupSchedulingMetrics,
  type BotGroupWaveAutoForwardSpec,
} from "./botgroup-scheduling-coalesce.js";

const MAX_RETAINED_IDLE_CHAINS = 8;

export interface BotGroupSequentialFollowUp {
  botId: string;
  handle: string;
  name: string;
  subTask: string;
}

export interface BotGroupAutoForwardWaveEvent {
  groupId: string;
  generation: number;
  parallelWaveId: string;
  synthesizerBotId: string;
  spec: BotGroupWaveAutoForwardSpec;
  completedBotIds: string[];
  hop: number;
  scope?: DeliveryScope;
}

export type BotGroupAutoForwardWaveResult =
  | {
      ok: true;
      task: string;
      fromName?: string;
      fromHandle?: string;
      scope?: DeliveryScope;
      sourceMessageSeq?: number;
    }
  | { ok: false; reason: string };

export interface BotGroupDeliveryCoordinatorOptions {
  /** Bot 交棒短合并窗口时长（ms，默认 1000，上限 3000，传 0 关闭延迟窗口供单测直跑）。 */
  coalesceWindowMs?: number;
  /** 可选外部共享的调度提效指标计数器。 */
  metrics?: BotGroupSchedulingMetrics;
  /** WP2：当带 onAllSettled 的并行波次满足同步直推条件时，回调服务层做 Ledger 校验、创建下跳波次并广播 stage_event。 */
  onAutoForwardWave?: (event: BotGroupAutoForwardWaveEvent) => Promise<BotGroupAutoForwardWaveResult>;
}

export interface BotGroupAllPassedEvent {
  groupId: string;
  generation: number;
  passedBotIds: string[];
  originPrompt: string;
  parallelWaveId?: string;
}

export interface BotGroupDeliveryGuardEvent {
  groupId: string;
  generation: number;
  reason: "max_hops";
  detail: string;
  parallelWaveId?: string;
  taskId?: BotGroupTaskId;
}

export interface BotGroupDeliveryItem {
  todo?: TodoDelivery;
  scope?: DeliveryScope;
  waitForLeadOnPass?: boolean;
  supplement?: boolean;
  shadow?: boolean;
  id: string;
  groupId: string;
  generation: number;
  fromType: "user" | "bot" | "system";
  fromBotId?: string;
  fromName: string;
  fromHandle?: string;
  targetBotId: string;
  task: string;
  hop: number;
  /** 触发本次投递的用户或成员派发消息 seq，供实时状态与回复归属精确绑定到对应派发卡片。 */
  sourceMessageSeq?: number;
  /** 是否为 Fan-in 并行汇合屏障自动触发的专家组总收口轮次。 */
  isSynthesis?: boolean;
  recoveryOnly?: boolean;
  /** 是否为全员 [PASS] 无实质回应时自动触发的 Lead 兜底接管轮次。 */
  isAllPassedFallback?: boolean;
  /** 本轮已完成专项输出的并行分支成员 botId 列表（供收口提示词点明专家昵称）。 */
  completedBotIds?: string[];
  /** 与当前任务同批并行作业的其他队友 botId（供动态注入 COLLABORATION_STATE 防重复派发）。 */
  peerBotIds?: string[];
  /** 所属并行波次 ID（用于拦截同波上游并行汇聚到同一下游造成的重复执行）。 */
  parallelWaveId?: string;
  /** 本批并行完成后将负责 Fan-in 汇总收口的成员 botId。 */
  synthesizerBotId?: string;
  /** 并行首轮中曾发出 ask_user、已延后交由本次汇总收口统一合并拍板的成员 botId 列表。 */
  deferredAskUserBotIds?: string[];
  /** 本轮并行中执行失败未能产出的成员 botId 列表（供 Fan-in 提示词如实标注）。 */
  failedBotIds?: string[];
  /** 本轮并行中选择 [PASS] 跳过未发言的成员 botId 列表（供 Fan-in 收口人核对是否遗漏分工）。 */
  passedBotIds?: string[];
  /** 当预设 onAllSettled 自动直推因不满足安全条件而回退标准汇总时，透传给收口人的简短回退原因。 */
  autoForwardFallbackReason?: string;
  /** WP3：多 @ 轻量语义分拆判定为顺序接力时，透传给首位成员的下游接棒链提示。 */
  sequentialFollowUps?: BotGroupSequentialFollowUp[];
  createdAt: string;
}

export interface BotGroupQueuedSummary {
  count: number;
  latestTask?: string;
  sourceMessageSeqs: number[];
  updatedAt: string;
}

export interface TurnOutcomeInput {
  responded?: boolean;
  failed?: boolean;
  passed?: boolean;
  askedUser?: boolean;
  delegatedTargets?: string[];
  hop?: number;
  parallelWaveIds?: string[];
}

export interface HandoffSourceItemContext {
  hop: number;
  parallelWaveId?: string;
  isSynthesis?: boolean;
  waveKey?: string;
}

export interface EnqueueHandoffInput {
  fromBotId: string;
  fromName: string;
  fromHandle?: string;
  targetBotId: string;
  task: string;
  parentHop: number;
  /** 本次委派来源批次的各条目上下文，用于合并批处理时全量检查同波/同跳防重。 */
  sourceItems?: HandoffSourceItemContext[];
}

export interface EnqueueHandoffResult {
  accepted: BotGroupDeliveryItem[];
  /** 同代并行/兄弟节点幂等去重拦截掉的目标 botId（不触发报错，静默避免重复作业）。 */
  skippedDuplicateTargets?: string[];
  blockedReason?: "stale_generation" | "max_hops" | "ping_pong";
  blockedDetail?: string;
}

export interface PreparedHandoffsReservation {
  groupId: string;
  generation: number;
  accepted: BotGroupDeliveryItem[];
  skippedDuplicateTargets: string[];
  blockedReason?: "stale_generation" | "max_hops" | "ping_pong";
  blockedDetail?: string;
  /** 内部状态标记：是否已提交或释放，避免重复提交/重复释放预留名额。 */
  settled: boolean;
  reservedHopCount: number;
  reservedPairKeys: string[];
  reservedWaveTargets: Array<{ waveId: string; targetBotId: string }>;
  /** 可选波次收尾自动直推声明（仅当 accepted.length >= 2 时生效）。 */
  onAllSettled?: BotGroupWaveAutoForwardSpec;
}

interface TodoDelivery {
  planOnly: boolean;
  started: () => void;
  finished: (success: boolean) => void;
}

/** 单条用户消息发起的独立协作链状态（支持同群多条协作链并行互不打断）。 */
interface DeliveryChainState {
  todo?: TodoDelivery;
  scope?: DeliveryScope;
  shadow?: boolean;
  generation: number;
  cancelled: boolean;
  hopsConsumed: number;
  maxHops: number;
  maxPingPongRounds: number;
  handoffInstruction?: string;
  /** 本链用户原始消息内容，供 Fan-in 汇合轮明确收口目标。 */
  originPrompt: string;
  /** 本链初始被路由启动的成员列表（用于判断是否属于多角色并行认领）。 */
  initialTargets: string[];
  /** 本链初始并发成员集合（O(1) 判定同链首轮同伴互踢）。 */
  initialTargetSet: Set<string>;
  /** 按 `${botId}@${hop}` 记录同一次 Fan-out 并行派发出的兄弟成员关系，仅限同波防重，不阻断后续轮次自由跨职能联调。 */
  fanOutSiblingGroups: Map<string, Set<string>>;
  /** 按并行波次 ID 记录该波次已向下游派发过的目标集合，防止不同并行上游汇聚重复触发同一下游。 */
  dispatchedTargetsByWave: Map<string, Set<string>>;
  /** 记录并行首轮中延后至 Fan-in 统一拍板的成员集合。 */
  deferredAskUserBotIds: Set<string>;
  /** 是否允许在所有并行分支完成后自动触发 Fan-in 汇合收口。 */
  fanInEnabled: boolean;
  /** 群内默认负责专家组收口的成员（通常为 Lead）。 */
  defaultSynthesizerBotId?: string;
  /** 最近一次发出委派的发起人（例如 PM 并行派发 UX+UI 后，完成后自动回流给 PM 汇总）。 */
  delegationOwnerBotId?: string;
  /** 当前仍未消费完成、已预留但尚未入队的委派跳数（用于先预留再落盘的两阶段原子入队）。 */
  reservedHops: number;
  /** 本链已完成实质回复的成员集合。 */
  completedParticipants: Set<string>;
  /** 本链执行失败的成员集合（供 Fan-in 判断部分失败并如实提示收口人）。 */
  failedParticipants: Set<string>;
  /** 本链主动输出 [PASS] 退出的成员集合（供多认领部分跳过场景仍触发收口核查，防漏做）。 */
  passedParticipants: Set<string>;
  /** 本链最后一位完成实质回复的成员。 */
  lastSpeakerBotId?: string;
  /** 本链已达到的最大 hop 深度，供自动汇合轮递增 hop。 */
  maxHopReached: number;
  /** 若已有成员使用 ask_user 请管理员拍板，则暂停自动汇合把决策权交给管理员。 */
  askedUser: boolean;
  /** 按并行波次独立维护 Fan-in 状态，避免同一长链的后续波次被首轮收口状态吞掉。 */
  parallelWaves: Map<string, DeliveryWaveState>;
  /** 被实时 steer 消化的成员在本链尚未结算的新波次 ID，避免成员原有旧 waveId 时丢波次。 */
  steeredWaveIdsByBot: Map<string, Set<string>>;
  /** 无并行波次的单分支链全员 [PASS] 提示只发一次。 */
  allPassedNotified: boolean;
  /** 无并行波次的单分支链 Lead 兜底只触发一次。 */
  allPassedFallbackTriggered: boolean;
  /** 已播报过的护栏阻断波次，避免同一链反复刷屏。 */
  guardBlockedWaves: Set<string>;
  /** 记录本链协作中任意两名成员之间的交接次数，用于识别无意义乒乓互踢。 */
  pairCounts: Map<string, number>;
}

interface DeliveryWaveState {
  participantBotIds: Set<string>;
  synthesizerBotId?: string;
  completedBotIds: Set<string>;
  failedBotIds: Set<string>;
  passedBotIds: Set<string>;
  deferredAskUserBotIds: Set<string>;
  synthesized: boolean;
  allPassedNotified: boolean;
  onAllSettled?: BotGroupWaveAutoForwardSpec;
}

/** 群级投递宿主：管理各成员独立队列、活跃 worker 以及可并行共存的多条协作链。 */
interface GroupDeliveryHost {
  nextGeneration: number;
  chains: Map<number, DeliveryChainState>;
  queuesByBot: Map<string, BotGroupDeliveryItem[]>;
  activeWorkers: Set<string>;
  /** 记录当前活跃 worker 正在执行的在途任务摘要（<= 120 字），供路由器联合判别 steer / queue。 */
  activeWorkerTasks: Map<string, string>;
  /** 记录当前活跃 worker 承载的所有链 generation（支持跨链合批与跨链中途追加），便于单链 Fan-in 精准收敛与单成员精确打断。 */
  activeWorkerGenerations: Map<string, Set<number>>;
  /** 单成员定向打断标记（`${botId}@${generation}`），不影响群内其他正在运行的成员。 */
  cancelledWorkerRuns: Set<string>;
  /** 等待短合并窗口到期或提前 flush 的 waiter 清理回调（保证 waitIdle 精确等待且零悬挂）。 */
  coalesceWaitResolvers: Map<string, () => void>;
  activePromises: Set<Promise<void>>;
}

export type DeliveryBatchExecutor = (ctx: {
  groupId: string;
  targetBotId: string;
  generation: number;
  batch: BotGroupDeliveryItem[];
  /** 返回当前执行窗口承载的全部活跃协作链代次（含合批与运行中跨链实时追加）。 */
  getActiveGenerations: () => number[];
  isCancelled: (expectedGeneration?: number) => boolean;
}) => Promise<void>;

/**
 * Delivery-first 自主协作异步调度器：
 * - 按 (groupId, targetBotId) 维护待办队列：不同队友可并行启动，同一队友忙碌期间收到的多条唤醒自动排队并批量合并消费；
 * - 支持同群多条协作链并行共存（`startChain` 默认不打断正在进行中的成员，空闲成员可立即接单处理新需求）；
 * - 支持管理员显式整群打断（`interruptGroup` / `startFreshChain`）与单成员精确打断（`interruptBot`）；
 * - 静默内置三道防失控护栏：禁止 self-send、单链最大跳数上限、同对成员乒乓死循环检测。
 */
export class BotGroupDeliveryCoordinator {
  private readonly hosts = new Map<string, GroupDeliveryHost>();
  private readonly coalesceWindows = new CoalesceWindowManager();
  private readonly coalesceWindowMs: number;
  readonly metrics: BotGroupSchedulingMetrics;
  private readonly onAutoForwardWave?: (event: BotGroupAutoForwardWaveEvent) => Promise<BotGroupAutoForwardWaveResult>;

  constructor(
    private readonly executor: DeliveryBatchExecutor,
    private readonly now: () => Date = () => new Date(),
    private readonly onGroupIdle?: (groupId: string) => void,
    private readonly onAllPassed?: (event: BotGroupAllPassedEvent) => Promise<void> | void,
    private readonly onQueueChanged?: (groupId: string) => void,
    private readonly onGuardBlocked?: (event: BotGroupDeliveryGuardEvent) => Promise<void> | void,
    options?: BotGroupDeliveryCoordinatorOptions,
  ) {
    this.coalesceWindowMs = clampCoalesceWindowMs(options?.coalesceWindowMs ?? BOTGROUP_COALESCE_WINDOW_MS);
    this.metrics = options?.metrics ?? createBotGroupSchedulingMetrics();
    this.onAutoForwardWave = options?.onAutoForwardWave;
  }

  /** 释放全部短合并窗口定时器，供服务销毁或测试收尾调用，避免定时器泄漏。 */
  dispose(): void {
    this.coalesceWindows.dispose();
    for (const host of this.hosts.values()) {
      for (const resolve of host.coalesceWaitResolvers.values()) {
        resolve();
      }
      host.coalesceWaitResolvers.clear();
    }
  }

  private ensureHost(groupId: string): GroupDeliveryHost {
    let host = this.hosts.get(groupId);
    if (!host) {
      host = {
        nextGeneration: 0,
        chains: new Map(),
        queuesByBot: new Map(),
        activeWorkers: new Set(),
        activeWorkerTasks: new Map(),
        activeWorkerGenerations: new Map(),
        cancelledWorkerRuns: new Set(),
        coalesceWaitResolvers: new Map(),
        activePromises: new Set(),
      };
      this.hosts.set(groupId, host);
    }
    return host;
  }

  private getActiveChain(groupId: string, generation: number): {
    host: GroupDeliveryHost;
    chain: DeliveryChainState;
  } | undefined {
    const host = this.hosts.get(groupId);
    if (!host) return undefined;
    const chain = host.chains.get(generation);
    if (!chain || chain.cancelled) return undefined;
    return { host, chain };
  }

  /** 自动路由和委派预留共享建链时的快照，不受后续配置修改影响。 */
  getChainMaxHops(groupId: string, generation: number): number | undefined {
    return this.getActiveChain(groupId, generation)?.chain.maxHops;
  }

  /** 统计指定链当前已在队列中等待（含合并窗口期）的唯一目标跳数，防止窗口期内突破 maxHops。 */
  private countQueuedHopsForChain(host: GroupDeliveryHost, generation: number): number {
    let count = 0;
    for (const queue of host.queuesByBot.values()) {
      if (queue.some((item) => item.generation === generation)) {
        count += 1;
      }
    }
    return count;
  }

  /** 返回扣除已消耗、队列待执行与在途预留后的真实剩余跳数，供工具层、仲裁器与预留器统一口径。 */
  getRemainingHops(groupId: string, generation: number): number | undefined {
    const found = this.getActiveChain(groupId, generation);
    if (!found) return undefined;
    const { host, chain } = found;
    return Math.max(0, chain.maxHops - chain.hopsConsumed - this.countQueuedHopsForChain(host, generation) - chain.reservedHops);
  }

  private pairKey(botA: string, botB: string): string {
    return botA < botB ? `${botA}<->${botB}` : `${botB}<->${botA}`;
  }

  private createAndEnqueueChain(
    host: GroupDeliveryHost,
    input: {
      groupId: string;
      synthesisRetry?: SynthesisRetry; scope?: DeliveryScope; shadow?: boolean; supplement?: boolean;
    senderName: string;
      content: string;
      targetBotIds: string[];
      maxHops?: number;
      maxPingPongRounds?: number;
      handoffInstruction?: string;
      fanInEnabled?: boolean;
      defaultSynthesizerBotId?: string;
      sourceMessageSeq?: number;
      todo?: TodoDelivery;
      taskByBotId?: ReadonlyMap<string, string>;
      sequentialFollowUps?: BotGroupSequentialFollowUp[];
    },
  ): { generation: number; items: BotGroupDeliveryItem[] } {
    host.nextGeneration += 1;
    const gen = host.nextGeneration;
    const rawPingPong = input.maxPingPongRounds ?? BOTGROUP_PINGPONG_LIMIT;
    const maxPingPongRounds = Number.isFinite(rawPingPong)
      ? Math.max(1, Math.min(BOTGROUP_MAX_PINGPONG_LIMIT, Math.round(rawPingPong)))
      : BOTGROUP_PINGPONG_LIMIT;
    const chain: DeliveryChainState = {
      todo: input.todo, generation: gen, scope: input.scope, shadow: input.shadow,
      cancelled: false,
      hopsConsumed: (input.scope?.initialHop??1)-1,
      maxHops: Math.max(1, input.maxHops ?? BOTGROUP_DEFAULT_AUTONOMOUS_HOPS),
      maxPingPongRounds,
      originPrompt: input.content,
      handoffInstruction: input.handoffInstruction,
      initialTargets: [...input.targetBotIds],
      initialTargetSet: new Set(input.targetBotIds),
      fanOutSiblingGroups: new Map(),
      dispatchedTargetsByWave: new Map(),
      deferredAskUserBotIds: new Set(),
      fanInEnabled: Boolean(input.fanInEnabled),
      defaultSynthesizerBotId: input.defaultSynthesizerBotId,
      delegationOwnerBotId: undefined,
      reservedHops: 0,
      completedParticipants: new Set(),
      failedParticipants: new Set(),
      passedParticipants: new Set(),
      lastSpeakerBotId: undefined,
      maxHopReached: 1,
      askedUser: false,
      parallelWaves: new Map(),
      steeredWaveIdsByBot: new Map(),
      allPassedNotified: false,
      allPassedFallbackTriggered: false,
    guardBlockedWaves: new Set(),
      pairCounts: new Map(),
    };
    host.chains.set(gen, chain);

    const nowIso = this.now().toISOString();
    const items: BotGroupDeliveryItem[] = [];
    const isParallelStart = input.targetBotIds.length >= 2;
    const parallelWaveId = isParallelStart ? input.scope?.waveKey ?? `wave_init_${gen}` : undefined;
    const synthesizerBotId = input.defaultSynthesizerBotId || input.targetBotIds[0];
    if (parallelWaveId) {
      chain.parallelWaves.set(parallelWaveId, this.createWaveState(
        input.targetBotIds,
        synthesizerBotId,
      ));
    }

    for (const targetBotId of input.targetBotIds) {
      const peerBotIds = isParallelStart
        ? input.targetBotIds.filter((id) => id !== targetBotId)
        : undefined;
      const item: BotGroupDeliveryItem = {
        id: `dlv_${randomUUID().slice(0, 10)}`,
        groupId: input.groupId,
        todo: input.todo, generation: gen, scope: input.scope, shadow: input.shadow,
        // 单成员 PASS 同样要在原波次内等 Lead 接管，不能先结算再裸投递。
        waitForLeadOnPass: !!input.scope && !isParallelStart && chain.fanInEnabled && chain.maxHops > 1
          && !!chain.defaultSynthesizerBotId && chain.defaultSynthesizerBotId !== targetBotId,
        ...(input.supplement ? { supplement: true } : {}),
        fromType: "user",
        fromName: input.senderName,
        targetBotId,
        task: input.taskByBotId?.get(targetBotId) ?? input.content,
        hop: input.scope?.initialHop??1,
        ...(input.synthesisRetry ? { ...input.synthesisRetry, recoveryOnly:true, isSynthesis:true, fromType:"system" as const,
          parallelWaveId:input.scope?.waveKey, waitForLeadOnPass:false } : {}),
        ...(typeof input.sourceMessageSeq === "number" && Number.isFinite(input.sourceMessageSeq)
          ? { sourceMessageSeq: input.sourceMessageSeq }
          : {}),
        ...(parallelWaveId ? { parallelWaveId } : {}),
        ...(peerBotIds && peerBotIds.length > 0 ? { peerBotIds, synthesizerBotId } : {}),
        ...(input.sequentialFollowUps && input.sequentialFollowUps.length > 0 && targetBotId === input.targetBotIds[0]
          ? { sequentialFollowUps: input.sequentialFollowUps }
          : {}),
        createdAt: nowIso,
      };
      items.push(item);
      this.pushToBotQueue(host, item);
    }

    if (items.length > 0) this.onQueueChanged?.(input.groupId);
    for (const item of items) {
      // 人类消息与系统恢复消息绝不进入合并延迟窗口；若目标正等待 Bot 窗口则立即提前 flush。
      this.flushOrStartWorkerImmediate(input.groupId, item.targetBotId);
    }

    this.pruneIdleChains(host);
    return { generation: gen, items };
  }

  private createWaveState(
    participantBotIds: readonly string[],
    synthesizerBotId?: string,
    onAllSettled?: BotGroupWaveAutoForwardSpec,
  ): DeliveryWaveState {
    return {
      participantBotIds: new Set(participantBotIds),
      ...(synthesizerBotId ? { synthesizerBotId } : {}),
      completedBotIds: new Set(),
      failedBotIds: new Set(),
      passedBotIds: new Set(),
      deferredAskUserBotIds: new Set(),
      synthesized: false,
      allPassedNotified: false,
      ...(onAllSettled ? { onAllSettled } : {}),
    };
  }

  /**
   * 并发追加一条新的协作链（默认不打断正在进行中的成员和旧链）：
   * 空闲目标成员会立即开始处理新需求，已在忙的目标成员会在完成当前任务后按顺序消费新需求。
   */
  startChain(input: {
    todo?: TodoDelivery;
    handoffInstruction?: string;
    groupId: string;
    synthesisRetry?: SynthesisRetry; scope?: DeliveryScope; shadow?: boolean; supplement?: boolean;
    senderName: string;
    content: string;
    targetBotIds: string[];
    maxHops?: number;
    maxPingPongRounds?: number;
    fanInEnabled?: boolean;
    defaultSynthesizerBotId?: string;
    sourceMessageSeq?: number;
    taskByBotId?: ReadonlyMap<string, string>;
    sequentialFollowUps?: BotGroupSequentialFollowUp[];
  }): { generation: number; items: BotGroupDeliveryItem[] } {
    const host = this.ensureHost(input.groupId);
    return this.createAndEnqueueChain(host, input);
  }

  /**
   * 强制打断旧链并开启全新协作链：
   * 取消之前尚未完成的旧链、清空全部待消费队列，并立即以最新人类指令开启新一轮协作。
   */
  startFreshChain(input: {
    groupId: string;
    scope?: DeliveryScope; shadow?: boolean;
    senderName: string;
    content: string;
    targetBotIds: string[];
    maxHops?: number;
    maxPingPongRounds?: number;
    handoffInstruction?: string;
    fanInEnabled?: boolean;
    defaultSynthesizerBotId?: string;
    sourceMessageSeq?: number;
    taskByBotId?: ReadonlyMap<string, string>;
    sequentialFollowUps?: BotGroupSequentialFollowUp[];
  }): { generation: number; items: BotGroupDeliveryItem[] } {
    const host = this.ensureHost(input.groupId);
    this.cancelGroupCoalesceWindows(input.groupId, host);
    for (const chain of host.chains.values()) {
      this.finishTodo(chain, false);
      chain.cancelled = true;
      chain.reservedHops = 0;
    }
    this.clearGroupQueues(input.groupId, host);
    return this.createAndEnqueueChain(host, input);
  }

  /**
   * 判定一条 handoff 是否属于同链并发幂等冗余投递（借鉴 rovai-ai Dispatch Pump 幂等契约）：
   * - 同批 `hop=1` 并行认领的同伴互踢；
   * - 同一次 Fan-out 并行派发出的兄弟分支互踢；
   * - 同一并行波次（如 UI + UX 并行）中已有其他上游对同一目标派发过，防止扇入重跑；
   * - 同一发送者对同一目标在当前链已有待消费队列项。
   * 支持传入合并批处理的全部 `sourceItems`，避免跨 hop 合批时只看最后一条而漏判。
   */
  isRedundantHandoff(
    groupId: string,
    expectedGeneration: number,
    fromBotId: string,
    targetBotId: string,
    parentHop: number,
    sourceItems?: HandoffSourceItemContext[],
  ): boolean {
    if (fromBotId === targetBotId) return true;
    const found = this.getActiveChain(groupId, expectedGeneration);
    if (!found) return false;
    const { host, chain } = found;
    const contexts: HandoffSourceItemContext[] = sourceItems && sourceItems.length > 0
      ? sourceItems
      : [{ hop: parentHop }];

    for (const ctx of contexts) {
      if (ctx.isSynthesis) continue;
      if (
        chain.initialTargetSet.size >= 2
        && ctx.hop === 1
        && chain.initialTargetSet.has(fromBotId)
        && chain.initialTargetSet.has(targetBotId)
      ) {
        return true;
      }
      if (chain.fanOutSiblingGroups.get(`${fromBotId}@${ctx.hop}`)?.has(targetBotId)) {
        return true;
      }
      if (ctx.parallelWaveId && chain.dispatchedTargetsByWave.get(ctx.parallelWaveId)?.has(targetBotId)) {
        return true;
      }
    }

    const existingQueue = host.queuesByBot.get(targetBotId);
    const sourceWaveKey = contexts.find((ctx) => ctx.waveKey)?.waveKey;
    const isSynthesisSource = contexts.some((ctx) => ctx.isSynthesis);
    if (existingQueue?.some((item) => {
      if (item.generation !== expectedGeneration || item.fromBotId !== fromBotId) return false;
      if (chain.scope) {
        // enforced 模式下旧波次队列项不得拦截显式汇总轮开启的新波次或跨波次派单。
        if (isSynthesisSource) return false;
        if (item.scope?.waveKey && sourceWaveKey && item.scope.waveKey !== sourceWaveKey) return false;
      }
      return true;
    })) {
      return true;
    }
    return false;
  }

  /** 判断某成员在当前轮次发出的 ask_user 是否应延后交由 Fan-in 收口统一合并拍板，避免多头抢跑打断汇合。 */
  shouldDeferAskUserToFanIn(
    groupId: string,
    expectedGeneration: number,
    botId: string,
    hop?: number,
    sourceItems?: HandoffSourceItemContext[],
  ): boolean {
    const found = this.getActiveChain(groupId, expectedGeneration);
    if (!found) return false;
    const { chain } = found;
    if (!chain.fanInEnabled) return false;
    const contexts: HandoffSourceItemContext[] = sourceItems && sourceItems.length > 0
      ? sourceItems
      : typeof hop === "number"
        ? [{ hop }]
        : [];
    const inParallel = contexts.some((ctx) => {
      const inInitialParallel = chain.initialTargetSet.size >= 2 && ctx.hop === 1 && chain.initialTargetSet.has(botId);
      const inFanOutParallel = chain.fanOutSiblingGroups.has(`${botId}@${ctx.hop}`);
      return inInitialParallel || inFanOutParallel;
    });
    if (!inParallel) return false;
    const expectedSynthesizer = chain.delegationOwnerBotId || chain.defaultSynthesizerBotId || chain.initialTargets[0];
    return Boolean(expectedSynthesizer && expectedSynthesizer !== botId);
  }

  /**
   * 第一阶段（同步原子预留）：在消息落盘广播前完成防重、跳数上限与乒乓拦截并锁定波次/配额，
   * 确保写入公屏的 `meta.handoffs` 与实际调度 100% 一致，彻底消除“有委派卡却永不执行”的幽灵卡片。
   */
  prepareHandoffs(
    groupId: string,
    expectedGeneration: number,
    handoffs: EnqueueHandoffInput[],
    onAllSettled?: BotGroupWaveAutoForwardSpec,
  ): PreparedHandoffsReservation {
    const found = this.getActiveChain(groupId, expectedGeneration);
    if (!found) {
      return {
        groupId,
        generation: expectedGeneration,
        accepted: [],
        skippedDuplicateTargets: [],
        blockedReason: "stale_generation",
        settled: true,
        reservedHopCount: 0,
        reservedPairKeys: [],
        reservedWaveTargets: [],
      };
    }
    const { host, chain } = found;

    const accepted: BotGroupDeliveryItem[] = [];
    const skippedDuplicateTargets: string[] = [];
    const seenBatchPairs = new Set<string>();
    const reservedPairKeys: string[] = [];
    const reservedWaveTargets: Array<{ waveId: string; targetBotId: string }> = [];
    let blockedReason: EnqueueHandoffResult["blockedReason"];
    let blockedDetail: string | undefined;
    const nowIso = this.now().toISOString();
    const queuedHops = this.countQueuedHopsForChain(host, expectedGeneration);

    for (const h of handoffs) {
      if (h.fromBotId === h.targetBotId) continue;

      const batchPair = `${h.fromBotId}->${h.targetBotId}`;
      if (
        seenBatchPairs.has(batchPair)
        || this.isRedundantHandoff(
          groupId,
          expectedGeneration,
          h.fromBotId,
          h.targetBotId,
          h.parentHop,
          h.sourceItems,
        )
      ) {
        skippedDuplicateTargets.push(h.targetBotId);
        continue;
      }
      seenBatchPairs.add(batchPair);

      if (chain.hopsConsumed + queuedHops + chain.reservedHops + accepted.length >= chain.maxHops) {
        blockedReason = "max_hops";
        blockedDetail = `本轮自主协作已达最大接力步数上限（${chain.maxHops} 步），已自动收敛暂停。`;
        break;
      }

      const pKey = this.pairKey(h.fromBotId, h.targetBotId);
      const nextPairCount = (chain.pairCounts.get(pKey) ?? 0) + 1;
      // 双向来回超过 chain.maxPingPongRounds 轮（2 * limit 次交接）视为乒乓死循环，触发自动刹车。
      if (nextPairCount > chain.maxPingPongRounds * 2) {
        blockedReason = "ping_pong";
        blockedDetail = `检测到成员间连续往复交接超过 ${chain.maxPingPongRounds} 轮，已自动暂停以避免空转循环。`;
        break;
      }
      chain.pairCounts.set(pKey, nextPairCount);
      reservedPairKeys.push(pKey);

      const effectiveParentHop = h.sourceItems && h.sourceItems.length > 0
        ? Math.max(h.parentHop, ...h.sourceItems.map((s) => s.hop))
        : h.parentHop;

      const item: BotGroupDeliveryItem = {
        id: `dlv_${randomUUID().slice(0, 10)}`,
        groupId,
        generation: expectedGeneration,
        fromType: "bot",
        fromBotId: h.fromBotId,
        fromName: h.fromName,
        fromHandle: h.fromHandle,
        targetBotId: h.targetBotId,
        // 只向接棒任务传递链级约束，同时覆盖排队、自动路由及实时插话。
        task: chain.handoffInstruction ? `${chain.handoffInstruction}\n${h.task}` : h.task,
        hop: effectiveParentHop + 1,
        createdAt: nowIso,
      };
      accepted.push(item);

      // 立即在所属并行波次中登记已派发目标，阻断同波另一并行上游并发窗口期再次派发同一目标。
      // 显式汇总轮开启的是新波次，不回写旧波次的同波去重集合。
      const waveIds = new Set(
        (h.sourceItems ?? [])
          .filter((s) => !s.isSynthesis)
          .map((s) => s.parallelWaveId)
          .filter((w): w is string => Boolean(w)),
      );
      for (const waveId of waveIds) {
        let dispatched = chain.dispatchedTargetsByWave.get(waveId);
        if (!dispatched) {
          dispatched = new Set();
          chain.dispatchedTargetsByWave.set(waveId, dispatched);
        }
        if (!dispatched.has(h.targetBotId)) {
          dispatched.add(h.targetBotId);
          reservedWaveTargets.push({ waveId, targetBotId: h.targetBotId });
        }
      }
    }

    chain.reservedHops += accepted.length;

    return {
      groupId,
      generation: expectedGeneration,
      accepted,
      skippedDuplicateTargets,
      blockedReason,
      blockedDetail,
      settled: accepted.length === 0,
      reservedHopCount: accepted.length,
      reservedPairKeys,
      reservedWaveTargets,
      ...(onAllSettled && accepted.length >= 2 ? { onAllSettled } : {}),
    };
  }

  /** 第二阶段（提交入队）：在消息完成持久化与广播后正式入队并唤醒目标成员（已中途 steer 的目标跳过排队并绑定当前执行代次）。 */
  commitPreparedHandoffs(
    reservation: PreparedHandoffsReservation,
    sourceMessageSeq?: number,
    steeredBotIds?: ReadonlySet<string>,
  ): BotGroupDeliveryItem[] {
    if (reservation.settled) return [];
    reservation.settled = true;

    const found = this.getActiveChain(reservation.groupId, reservation.generation);
    if (!found) {
      const host = this.hosts.get(reservation.groupId);
      const staleChain = host?.chains.get(reservation.generation);
      if (staleChain) {
        staleChain.reservedHops = Math.max(0, staleChain.reservedHops - reservation.reservedHopCount);
      }
      return [];
    }
    const { host, chain } = found;

    chain.reservedHops = Math.max(0, chain.reservedHops - reservation.reservedHopCount);
    const { accepted } = reservation;
    const queuedItems: BotGroupDeliveryItem[] = [];
    const steeredWaveTargets = new Set<string>();
    for (const item of accepted) {
      if (typeof sourceMessageSeq === "number" && Number.isFinite(sourceMessageSeq)) {
        item.sourceMessageSeq = sourceMessageSeq;
      }
      chain.maxHopReached = Math.max(chain.maxHopReached, item.hop);
      if (steeredBotIds?.has(item.targetBotId) && host.activeWorkers.has(item.targetBotId)) {
        // 已被运行中会话实时 steer 消化的交棒不再二次排队，直接记入本链跳数与在途代次，防止漏记完成态或抢跑 Fan-in。
        chain.hopsConsumed += 1;
        steeredWaveTargets.add(item.targetBotId);
        let activeGens = host.activeWorkerGenerations.get(item.targetBotId);
        if (!activeGens) {
          activeGens = new Set();
          host.activeWorkerGenerations.set(item.targetBotId, activeGens);
        }
        activeGens.add(reservation.generation);
      } else {
        this.pushToBotQueue(host, item);
        queuedItems.push(item);
      }
    }

    // 同一发送者一次 Fan-out 派发 >=2 路并行任务时，注入同批同伴上下文、登记兄弟防重关系并分配同波 ID。
    if (accepted.length >= 2) {
      const uniqueSenders = new Set(accepted.map((item) => item.fromBotId).filter(Boolean));
      if (uniqueSenders.size === 1) {
        const senderId = accepted[0]!.fromBotId;
        const siblingIds = accepted.map((item) => item.targetBotId);
        const waveId = accepted[0]?.scope?.waveKey ?? `wave_${randomUUID().slice(0, 8)}`;
        chain.parallelWaves.set(waveId, this.createWaveState(siblingIds, senderId, reservation.onAllSettled));
        for (const item of accepted) {
          const peers = siblingIds.filter((id) => id !== item.targetBotId);
          item.peerBotIds = peers;
          item.parallelWaveId = waveId;
          if (steeredWaveTargets.has(item.targetBotId)) {
            let steeredWaves = chain.steeredWaveIdsByBot.get(item.targetBotId);
            if (!steeredWaves) {
              steeredWaves = new Set();
              chain.steeredWaveIdsByBot.set(item.targetBotId, steeredWaves);
            }
            steeredWaves.add(waveId);
          }
          if (senderId) item.synthesizerBotId = senderId;
          const siblingKey = `${item.targetBotId}@${item.hop}`;
          let siblingSet = chain.fanOutSiblingGroups.get(siblingKey);
          if (!siblingSet) {
            siblingSet = new Set();
            chain.fanOutSiblingGroups.set(siblingKey, siblingSet);
          }
          for (const peerId of peers) {
            siblingSet.add(peerId);
          }
        }
      }
    }

    if (queuedItems.length > 0) this.onQueueChanged?.(reservation.groupId);
    for (const item of queuedItems) {
      this.scheduleOrStartBotWorker(reservation.groupId, host, item);
    }
    return accepted;
  }

  /** 回滚未提交的预留名额（如消息落盘失败时避免跳数与乒乓计数泄露）。 */
  rollbackPreparedHandoffs(reservation: PreparedHandoffsReservation): void {
    if (reservation.settled) return;
    reservation.settled = true;
    const found = this.getActiveChain(reservation.groupId, reservation.generation);
    if (!found) return;
    const { chain } = found;
    chain.reservedHops = Math.max(0, chain.reservedHops - reservation.reservedHopCount);
    for (const pKey of reservation.reservedPairKeys) {
      const curr = chain.pairCounts.get(pKey) ?? 0;
      if (curr <= 1) {
        chain.pairCounts.delete(pKey);
      } else {
        chain.pairCounts.set(pKey, curr - 1);
      }
    }
    for (const { waveId, targetBotId } of reservation.reservedWaveTargets) {
      chain.dispatchedTargetsByWave.get(waveId)?.delete(targetBotId);
    }
  }

  /** Bot 完成一轮思考后，显式向其他职能成员投递后续任务（单步快捷入口，等价于预留+提交）。 */
  enqueueHandoffs(
    groupId: string,
    expectedGeneration: number,
    handoffs: EnqueueHandoffInput[],
    onAllSettled?: BotGroupWaveAutoForwardSpec,
  ): EnqueueHandoffResult {
    const reservation = this.prepareHandoffs(groupId, expectedGeneration, handoffs, onAllSettled);
    const committed = this.commitPreparedHandoffs(reservation);
    return {
      accepted: committed,
      ...(reservation.skippedDuplicateTargets.length > 0
        ? { skippedDuplicateTargets: reservation.skippedDuplicateTargets }
        : {}),
      blockedReason: reservation.blockedReason,
      blockedDetail: reservation.blockedDetail,
    };
  }

  /** 记录单次成员发言或失败结果，供并行分支全部收敛后决定是否自动触发 Fan-in 汇总收口。 */
  recordTurnOutcome(
    groupId: string,
    expectedGeneration: number,
    botId: string,
    outcome: TurnOutcomeInput,
  ): void {
    const found = this.getActiveChain(groupId, expectedGeneration);
    if (!found) return;
    const { chain } = found;
    const waveIds = new Set(outcome.parallelWaveIds ?? []);
    const steeredWaves = chain.steeredWaveIdsByBot.get(botId);
    if (steeredWaves) {
      for (const waveId of steeredWaves) {
        waveIds.add(waveId);
      }
      chain.steeredWaveIdsByBot.delete(botId);
    }
    if (waveIds.size === 0) {
      // 兼容旧的轻量执行器：未回传 waveId 时按成员唯一归属补齐，避免 Fan-in 回归。
      for (const [waveId, wave] of chain.parallelWaves) {
        if (wave.participantBotIds.has(botId) && !wave.synthesized) waveIds.add(waveId);
      }
    }
    for (const waveId of waveIds) {
      const wave = chain.parallelWaves.get(waveId);
      if (!wave || !wave.participantBotIds.has(botId)) continue;
      if (outcome.failed) {
        wave.failedBotIds.add(botId);
      } else if (outcome.passed) {
        wave.passedBotIds.add(botId);
      } else if (outcome.responded) {
        wave.completedBotIds.add(botId);
      }
    }
    if (outcome.failed) {
      chain.failedParticipants.add(botId);
      return;
    }
    if (outcome.passed) {
      chain.passedParticipants.add(botId);
      return;
    }
    if (outcome.askedUser) {
      const sourceItems = outcome.parallelWaveIds?.map((waveId) => ({
        hop: outcome.hop ?? 1,
        parallelWaveId: waveId,
      }));
      if (this.shouldDeferAskUserToFanIn(groupId, expectedGeneration, botId, outcome.hop, sourceItems)) {
        let recordedInWave = false;
        for (const waveId of waveIds) {
          const wave = chain.parallelWaves.get(waveId);
          if (wave && wave.participantBotIds.has(botId) && !wave.synthesized) {
            wave.deferredAskUserBotIds.add(botId);
            recordedInWave = true;
          }
        }
        if (!recordedInWave) {
          chain.deferredAskUserBotIds.add(botId);
        }
      } else {
        chain.askedUser = true;
      }
    }
    if (outcome.responded) {
      chain.completedParticipants.add(botId);
      chain.lastSpeakerBotId = botId;
    }
    // 仅在顶层非多认领场景首次发出 >=2 路并行委派（Fan-out）时记录汇合发起人，防止下层子委派顶替原本的收口人。
    if (
      !chain.delegationOwnerBotId
      && chain.initialTargets.length < 2
      && outcome.delegatedTargets
      && outcome.delegatedTargets.length >= 2
    ) {
      chain.delegationOwnerBotId = botId;
    }
  }

  private finishTodo(chain: DeliveryChainState, success: boolean) {
    const todo = chain.todo;
    delete chain.todo;
    todo?.finished(success);
  }

  /** 中断指定群的全部活跃协作链、排队与后续接力。 */
  interruptGroup(groupId: string): void {
    const host = this.hosts.get(groupId);
    if (!host) return;
    this.cancelGroupCoalesceWindows(groupId, host);
    for (const chain of host.chains.values()) {
      this.finishTodo(chain, false);
      chain.cancelled = true;
      chain.reservedHops = 0;
      chain.pairCounts.clear();
    }
    for (const [botId, gens] of host.activeWorkerGenerations.entries()) {
      for (const gen of gens) {
        host.cancelledWorkerRuns.add(`${botId}@${gen}`);
      }
    }
    this.clearGroupQueues(groupId, host);
  }

  /** 精准中断指定成员的当前执行回合与待办队列，不影响群内其他正在运行的成员。 */
  interruptBot(groupId: string, botId: string): boolean {
    const host = this.hosts.get(groupId);
    if (!host) return false;
    this.cancelBotCoalesceWindow(groupId, host, botId);
    let touched = false;
    for (const gen of [...(host.activeWorkerGenerations.get(botId) ?? []), ...(host.queuesByBot.get(botId) ?? []).map(i => i.generation)]) {
      const chain = host.chains.get(gen);
      if (chain?.todo) this.finishTodo(chain, false);
    }
    const removedQueue = host.queuesByBot.delete(botId);
    const activeGens = host.activeWorkerGenerations.get(botId);
    if (activeGens && activeGens.size > 0) {
      for (const gen of activeGens) {
        host.cancelledWorkerRuns.add(`${botId}@${gen}`);
      }
      touched = true;
    }
    if (removedQueue) this.onQueueChanged?.(groupId);
    return touched || removedQueue;
  }

  getQueuedSummary(groupId: string): Map<string, BotGroupQueuedSummary> {
    const summary = new Map<string, BotGroupQueuedSummary>();
    const host = this.hosts.get(groupId);
    if (!host) return summary;
    for (const [botId, queue] of host.queuesByBot) {
      const seqs = new Set<number>();
      let count = 0;
      let latest: BotGroupDeliveryItem | undefined;
      for (let index = queue.length - 1; index >= 0; index -= 1) {
        const item = queue[index]!;
        const chain = host.chains.get(item.generation);
        if (!chain || chain.cancelled) continue;
        count += 1;
        latest ??= item;
        // 完整计数，但实时快照最多携带最近一个批次的来源引用。
        if (item.sourceMessageSeq !== undefined && seqs.size < BOTGROUP_MAX_DELIVERY_BATCH) {
          seqs.add(item.sourceMessageSeq);
        }
      }
      if (latest) {
        summary.set(botId, {
          count,
          latestTask: latest.task,
          sourceMessageSeqs: [...seqs].reverse(),
          updatedAt: latest.createdAt,
        });
      }
    }
    return summary;
  }

  /** 返回当前群正在忙碌执行中的成员 botId 集合（O(N) 极小集合，供路由器感知在途成员）。 */
  getActiveBotIds(groupId: string): Set<string> {
    const host = this.hosts.get(groupId);
    if (!host) return new Set();
    return new Set(host.activeWorkers);
  }

  /** 返回当前群正在执行中的成员在途任务摘要映射（每项 <= 120 字）。 */
  getActiveBotTaskSummaries(groupId: string): Map<string, string> {
    const host = this.hosts.get(groupId);
    if (!host) return new Map();
    return new Map(host.activeWorkerTasks);
  }

  /** 判断指定协作链中除 excludeBotId 外，是否仍有其他并行成员在运行或排队中（用于避让并行中途，避免抢跑自动续棒）。 */
  hasOtherActiveBranches(groupId: string, generation: number, excludeBotId: string): boolean {
    const host = this.hosts.get(groupId);
    if (!host) return false;
    for (const [botId, activeGens] of host.activeWorkerGenerations.entries()) {
      if (botId !== excludeBotId && activeGens.has(generation)) return true;
    }
    for (const [botId, queue] of host.queuesByBot.entries()) {
      if (botId === excludeBotId) continue;
      if (queue.some((item) => item.generation === generation)) return true;
    }
    return false;
  }

  /** 获取当前群是否仍有活跃或排队中的自主协作任务。 */
  shadowSplits = 0;

  cancelTask(groupId:string, taskId:BotGroupTaskId) {
    const host = this.hosts.get(groupId);
    if (!host) return;
    for (const chain of host.chains.values()) if (chain.scope?.taskId === taskId) { this.finishTodo(chain, false); chain.cancelled = true; }
    for (const [bot, queue] of host.queuesByBot) {
      for (let i=queue.length-1;i>=0;i--) if (queue[i]?.scope?.taskId === taskId) queue.splice(i,1);
      if (!queue.length) {
        host.queuesByBot.delete(bot);
        this.cancelBotCoalesceWindow(groupId, host, bot);
      }
    }
    this.onQueueChanged?.(groupId);
  }

  isGroupBusy(groupId: string): boolean {
    const host = this.hosts.get(groupId);
    if (!host) return false;
    if (host.activeWorkers.size > 0) return true;
    if (this.coalesceWindows.hasPendingForGroup(groupId)) return true;
    for (const q of host.queuesByBot.values()) {
      if (q.length > 0) return true;
    }
    return false;
  }

  /** 获取当前是否存在任意群仍有活跃或排队中的自主协作任务。 */
  isAnyBusy(): boolean {
    for (const gid of this.hosts.keys()) {
      if (this.isGroupBusy(gid)) return true;
    }
    return false;
  }

  /** 等待指定群（或全部群）当前已调度的协作链路执行完毕，主要用于单测与优雅停机。 */
  async waitIdle(groupId?: string): Promise<void> {
    const targets = groupId ? [groupId] : [...this.hosts.keys()];
    for (const gid of targets) {
      const host = this.hosts.get(gid);
      if (!host) continue;
      while (host.activePromises.size > 0) {
        await Promise.allSettled([...host.activePromises]);
      }
    }
  }

  private pushToBotQueue(host: GroupDeliveryHost, item: BotGroupDeliveryItem): void {
    let queue = host.queuesByBot.get(item.targetBotId);
    if (!queue) {
      queue = [];
      host.queuesByBot.set(item.targetBotId, queue);
    }
    queue.push(item);
  }

  private clearGroupQueues(groupId: string, host: GroupDeliveryHost): void {
    if (host.queuesByBot.size === 0) return;
    host.queuesByBot.clear();
    this.onQueueChanged?.(groupId);
  }

  private cancelBotCoalesceWindow(groupId: string, host: GroupDeliveryHost, botId: string): void {
    this.coalesceWindows.cancelBot(groupId, botId);
    const resolver = host.coalesceWaitResolvers.get(botId);
    if (resolver) {
      host.coalesceWaitResolvers.delete(botId);
      resolver();
    }
  }

  private cancelGroupCoalesceWindows(groupId: string, host: GroupDeliveryHost): void {
    this.coalesceWindows.cancelGroup(groupId);
    for (const resolve of host.coalesceWaitResolvers.values()) {
      resolve();
    }
    host.coalesceWaitResolvers.clear();
  }

  private flushOrStartWorkerImmediate(groupId: string, targetBotId: string): void {
    const host = this.hosts.get(groupId);
    if (!host) return;
    if (this.coalesceWindows.hasPending(groupId, targetBotId)) {
      this.coalesceWindows.flushNow(groupId, targetBotId);
      return;
    }
    this.ensureWorkerRunning(groupId, targetBotId);
  }

  /**
   * 仅对空闲目标的 Bot 交棒启用短合并窗口（默认 1000ms）：
   * - 目标已在运行：新项已入队，本轮结束自动被 drainBotQueue 吸收；
   * - 队列已满（>= BOTGROUP_COALESCE_MAX_ITEMS）或同链无其他活跃同伴：立即 flush 启动；
   * - 同链尚有其他并行同伴在途：挂起单次短窗口（不顺延）吸收即将到达的兄弟交棒。
   */
  private scheduleOrStartBotWorker(
    groupId: string,
    host: GroupDeliveryHost,
    triggerItem: BotGroupDeliveryItem,
  ): void {
    const targetBotId = triggerItem.targetBotId;
    if (host.activeWorkers.has(targetBotId)) return;
    const queue = host.queuesByBot.get(targetBotId);
    const queueLen = queue?.length ?? 0;
    const shouldDelay =
      this.coalesceWindowMs > 0
      && triggerItem.fromType === "bot"
      && !triggerItem.isSynthesis
      && !triggerItem.todo
      && !triggerItem.recoveryOnly
      && queueLen < BOTGROUP_COALESCE_MAX_ITEMS
      && this.hasOtherActiveWorkersForChain(host, triggerItem.generation, targetBotId);

    if (!shouldDelay) {
      this.flushOrStartWorkerImmediate(groupId, targetBotId);
      return;
    }
    if (this.coalesceWindows.hasPending(groupId, targetBotId)) return;
    let resolveWait!: () => void;
    const waitPromise = new Promise<void>((resolve) => {
      resolveWait = resolve;
    });
    const tracked = waitPromise.finally(() => {
      host.activePromises.delete(tracked);
    });
    host.activePromises.add(tracked);
    host.coalesceWaitResolvers.set(targetBotId, resolveWait);
    const scheduled = this.coalesceWindows.schedule(groupId, targetBotId, this.coalesceWindowMs, () => {
      const done = host.coalesceWaitResolvers.get(targetBotId);
      if (done) {
        host.coalesceWaitResolvers.delete(targetBotId);
        done();
      }
      this.ensureWorkerRunning(groupId, targetBotId);
    });
    if (!scheduled) {
      host.coalesceWaitResolvers.delete(targetBotId);
      resolveWait();
      this.ensureWorkerRunning(groupId, targetBotId);
    }
  }

  private hasOtherActiveWorkersForChain(
    host: GroupDeliveryHost,
    generation: number,
    excludeBotId: string,
  ): boolean {
    for (const [botId, activeGens] of host.activeWorkerGenerations.entries()) {
      if (botId !== excludeBotId && activeGens.has(generation)) return true;
    }
    return false;
  }

  private flushCoalesceWindowsForSettledPeers(groupId: string, host: GroupDeliveryHost): void {
    if (!this.coalesceWindows.hasPendingForGroup(groupId)) return;
    for (const [botId, queue] of host.queuesByBot.entries()) {
      if (!this.coalesceWindows.hasPending(groupId, botId)) continue;
      if (queue.length === 0) {
        this.cancelBotCoalesceWindow(groupId, host, botId);
        continue;
      }
      const hasPeerStillRunning = queue.some((item) =>
        this.hasOtherActiveWorkersForChain(host, item.generation, botId),
      );
      if (!hasPeerStillRunning || queue.length >= BOTGROUP_COALESCE_MAX_ITEMS) {
        this.coalesceWindows.flushNow(groupId, botId);
      }
    }
  }

  private ensureWorkerRunning(groupId: string, targetBotId: string): void {
    const host = this.hosts.get(groupId);
    if (!host) return;
    if (host.activeWorkers.has(targetBotId)) return;

    host.activeWorkers.add(targetBotId);
    const workerPromise = this.drainBotQueue(groupId, targetBotId)
      .catch(() => undefined)
      .finally(() => {
        host.activeWorkers.delete(targetBotId);
        host.activePromises.delete(workerPromise);
        // 若同链其他并行同伴已全部结束，立即提前 flush 等待窗口中的下游 worker，不空等剩余毫秒。
        this.flushCoalesceWindowsForSettledPeers(groupId, host);
        // 若收尾瞬间恰好有新项入队，立刻续跑避免漏消费。
        const q = host.queuesByBot.get(targetBotId);
        if (q && q.length > 0 && !this.coalesceWindows.hasPending(groupId, targetBotId)) {
          this.ensureWorkerRunning(groupId, targetBotId);
          return;
        }
        // 检查所有尚未收敛的活跃链，仅当某条链自身的全部并发分支与排队项都清空时触发该链的 Fan-in 收口或全员 PASS 兜底。
        for (const chain of host.chains.values()) {
          if (!chain.cancelled) {
            let convergePromise!: Promise<void>;
            convergePromise = this.settleChainConvergence(groupId, host, chain)
              .catch(() => undefined)
              .finally(() => {
                host.activePromises.delete(convergePromise);
                this.pruneIdleChains(host);
                if (!this.isGroupBusy(groupId)) {
                  this.onGroupIdle?.(groupId);
                }
              });
            host.activePromises.add(convergePromise);
          }
        }
        this.pruneIdleChains(host);
        if (!this.isGroupBusy(groupId)) {
          this.onGroupIdle?.(groupId);
        }
      });
    host.activePromises.add(workerPromise);
  }

  private isChainBusy(host: GroupDeliveryHost, generation: number): boolean {
    for (const activeGens of host.activeWorkerGenerations.values()) {
      if (activeGens.has(generation)) return true;
    }
    for (const q of host.queuesByBot.values()) {
      if (q.some((item) => item.generation === generation)) return true;
    }
    return false;
  }

  private pruneIdleChains(host: GroupDeliveryHost): void {
    if (host.chains.size <= MAX_RETAINED_IDLE_CHAINS) return;
    const generations = [...host.chains.keys()].sort((a, b) => a - b);
    for (const gen of generations) {
      if (host.chains.size <= MAX_RETAINED_IDLE_CHAINS) break;
      if (gen === host.nextGeneration) continue;
      if (!this.isChainBusy(host, gen)) {
        host.chains.delete(gen);
      }
    }
  }

  /**
   * Fan-in 并行汇合收口 & 全员 [PASS] 兜底检查（按单条协作链独立收敛，不与同群其他并行链互相阻塞）：
   * 1. 并行委派回流：某成员（如 PM）委派队友并行干活后，所有被委派分支均已完成且无人再向下派发或 ask_user，自动唤醒原发起人汇总收口；
   * 2. 多角色并行认领汇合：管理员消息由 >=2 位成员同时认领并均已完成分析时，自动唤醒群 Lead（或首位认领者）综合全组意见给出总思路；
   * 3. 全员 [PASS] 兜底：若本链全部被唤醒成员均 [PASS] 跳过且 0 人给出实质回应，优先兜底唤醒未参与跳过的 Lead 接管处理。
   */
  private async tryEnqueueFanInSynthesis(
    groupId: string,
    host: GroupDeliveryHost,
    chain: DeliveryChainState,
  ): Promise<boolean> {
    if (chain.cancelled || !chain.fanInEnabled || chain.askedUser) return false;
    if (this.isChainBusy(host, chain.generation)) return false;
    if (chain.hopsConsumed >= chain.maxHops) {
      const pendingWaveId = [...chain.parallelWaves.entries()]
        .find(([, wave]) => !wave.synthesized)?.[0];
      const guardKey = pendingWaveId ?? "chain";
      if (!chain.guardBlockedWaves.has(guardKey)) {
        chain.guardBlockedWaves.add(guardKey);
        const event: BotGroupDeliveryGuardEvent = {
          groupId,
          generation: chain.generation,
          reason: "max_hops",
          detail: `本轮自主协作已达最大接力步数上限（${chain.maxHops} 步），已自动收敛暂停。`,
          ...(pendingWaveId ? { parallelWaveId: pendingWaveId } : {}),
          ...(chain.scope?.taskId ? { taskId: chain.scope.taskId } : {}),
        };
        this.notifyGuardBlocked(host, event);
      }
      return false;
    }

    // 单成员认领没有 parallelWave，仍需沿用 Lead 兜底接管，不能直接落入全员 PASS 警告。
    if (
      chain.parallelWaves.size === 0
      && chain.completedParticipants.size === 0
      && chain.passedParticipants.size > 0
      && !chain.allPassedFallbackTriggered
    ) {
      const fallbackBotId = chain.delegationOwnerBotId || chain.defaultSynthesizerBotId;
      if (
        fallbackBotId
        && !chain.passedParticipants.has(fallbackBotId)
        && !chain.failedParticipants.has(fallbackBotId)
      ) {
        chain.allPassedFallbackTriggered = true;
        this.pushToBotQueue(host, {
          id: `dlv_syn_${randomUUID().slice(0, 8)}`,
          groupId,
          generation: chain.generation,
          fromType: "system",
          fromName: "调度兜底",
          scope: chain.scope,
          targetBotId: fallbackBotId,
          task: chain.originPrompt,
          hop: chain.maxHopReached + 1,
          isSynthesis: true,
          isAllPassedFallback: true,
          passedBotIds: [...chain.passedParticipants],
          createdAt: this.now().toISOString(),
        });
        this.onQueueChanged?.(groupId);
        this.ensureWorkerRunning(groupId, fallbackBotId);
        return true;
      }
    }

    let triggered = false;
    const synthesizersToWake = new Set<string>();
    for (const [parallelWaveId, wave] of chain.parallelWaves) {
      if (
        wave.synthesized
        && !wave.allPassedNotified
        && wave.completedBotIds.size === 0
        && wave.failedBotIds.size === 0
        && wave.synthesizerBotId
        && chain.passedParticipants.has(wave.synthesizerBotId)
      ) {
        wave.allPassedNotified = true;
        this.notifyAllPassed(host, {
            groupId,
            generation: chain.generation,
            passedBotIds: [...new Set([
              ...wave.passedBotIds,
              wave.synthesizerBotId,
            ])],
            originPrompt: chain.originPrompt,
            parallelWaveId,
          });
        continue;
      }
      if (wave.synthesized || wave.participantBotIds.size === 0) continue;
      const synthesizerBotId = wave.synthesizerBotId
        || chain.delegationOwnerBotId
        || chain.defaultSynthesizerBotId
        || chain.initialTargets[0];
      if (!synthesizerBotId) continue;

      const otherParticipants = [...wave.participantBotIds].filter((id) => id !== synthesizerBotId);
      const settledOthers = otherParticipants.filter((id) =>
        wave.completedBotIds.has(id) || wave.failedBotIds.has(id) || wave.passedBotIds.has(id),
      );
      if (settledOthers.length === 0 || settledOthers.length < otherParticipants.length) continue;

      const completedOthers = [...wave.completedBotIds].filter((id) => id !== synthesizerBotId);
      const failedOthers = [...wave.failedBotIds].filter((id) => id !== synthesizerBotId);
      const passedOthers = [...wave.passedBotIds].filter((id) => id !== synthesizerBotId);
      const isAllPassedFallback = completedOthers.length === 0 && failedOthers.length === 0;
      if (!chain.scope && !isAllPassedFallback && !wave.onAllSettled && chain.lastSpeakerBotId === synthesizerBotId) {
        wave.synthesized = true;
        continue;
      }
      if (!chain.scope && isAllPassedFallback && (chain.failedParticipants.has(synthesizerBotId) || chain.passedParticipants.has(synthesizerBotId))) {
        if (!wave.allPassedNotified) {
          wave.allPassedNotified = true;
          this.notifyAllPassed(host, {
              groupId,
              generation: chain.generation,
              passedBotIds: passedOthers,
              originPrompt: chain.originPrompt,
              parallelWaveId,
            });
        }
        continue;
      }

      const deferredAskUserBotIds = [...new Set([
        ...wave.deferredAskUserBotIds,
        ...[...chain.deferredAskUserBotIds].filter((id) => wave.participantBotIds.has(id)),
      ])].filter((id) => id !== synthesizerBotId);
      wave.deferredAskUserBotIds.clear();
      for (const id of deferredAskUserBotIds) {
        chain.deferredAskUserBotIds.delete(id);
      }

      // WP2：当并行派发声明了 onAllSettled 时，严格校验 6 项确定性直推条件；任一不满足 100% 无缝回退标准 Fan-in 收口。
      let autoForwardFallbackReason: string | undefined;
      if (wave.onAllSettled) {
        const spec = wave.onAllSettled;
        const pKey = this.pairKey(synthesizerBotId, spec.toBotId);
        const nextPairCount = (chain.pairCounts.get(pKey) ?? 0) + 1;
        if (failedOthers.length > 0) {
          autoForwardFallbackReason = "部分并行分支执行失败";
        } else if (passedOthers.length > 0 || completedOthers.length < otherParticipants.length) {
          autoForwardFallbackReason = "部分并行分支跳过未产出";
        } else if (deferredAskUserBotIds.length > 0 || chain.askedUser) {
          autoForwardFallbackReason = "存在待收口合并的拍板建议";
        } else if (
          spec.toBotId === synthesizerBotId
          || wave.participantBotIds.has(spec.toBotId)
          || chain.hopsConsumed + this.countQueuedHopsForChain(host, chain.generation) + chain.reservedHops >= chain.maxHops
          || nextPairCount > chain.maxPingPongRounds * 2
        ) {
          autoForwardFallbackReason = "触发目标或防失控护栏限制";
        } else {
          // 同步先锁 synthesized 并预占 1 个 reservedHops，防止 await 回调或同轮多波次并发穿透 maxHops；
          // 成功后先 pushToBotQueue 再释放 reservedHops（无缝交接给 countQueuedHopsForChain 与 drainBotQueue.hopsConsumed）。
          wave.synthesized = true;
          chain.reservedHops += 1;
          const nextHop = chain.maxHopReached + 1;
          let forwardResult: BotGroupAutoForwardWaveResult;
          try {
            if (this.onAutoForwardWave) {
              try {
                forwardResult = await this.onAutoForwardWave({
                  groupId,
                  generation: chain.generation,
                  parallelWaveId,
                  synthesizerBotId,
                  spec,
                  completedBotIds: completedOthers,
                  hop: nextHop,
                  scope: chain.scope && { ...chain.scope, waveKey: parallelWaveId },
                });
              } catch {
                forwardResult = { ok: false, reason: "直推回调异常" };
              }
            } else {
              forwardResult = {
                ok: true,
                task: spec.task,
                fromName: "专家组直推",
                scope: chain.scope && { ...chain.scope, waveKey: parallelWaveId },
              };
            }

            if (forwardResult.ok && !chain.cancelled) {
              chain.pairCounts.set(pKey, nextPairCount);
              chain.maxHopReached = Math.max(chain.maxHopReached, nextHop);
              this.metrics.autoForwardedWaveCount += 1;
              const directItem: BotGroupDeliveryItem = {
                id: `dlv_fwd_${randomUUID().slice(0, 8)}`,
                groupId,
                generation: chain.generation,
                scope: forwardResult.scope,
                fromType: "bot",
                fromBotId: synthesizerBotId,
                fromName: forwardResult.fromName ?? "专家组直推",
                ...(forwardResult.fromHandle ? { fromHandle: forwardResult.fromHandle } : {}),
                targetBotId: spec.toBotId,
                task: forwardResult.task,
                hop: nextHop,
                ...(typeof forwardResult.sourceMessageSeq === "number"
                  ? { sourceMessageSeq: forwardResult.sourceMessageSeq }
                  : {}),
                createdAt: this.now().toISOString(),
              };
              this.pushToBotQueue(host, directItem);
              synthesizersToWake.add(spec.toBotId);
              triggered = true;
              continue;
            }
          } finally {
            chain.reservedHops = Math.max(0, chain.reservedHops - 1);
          }
          if (chain.cancelled) return triggered;
          autoForwardFallbackReason = forwardResult.ok ? "任务已取消" : forwardResult.reason;
        }
        this.metrics.autoForwardFallbackCount += 1;
      }

      wave.synthesized = true;
      const item: BotGroupDeliveryItem = {
        id: `dlv_syn_${randomUUID().slice(0, 8)}`,
        groupId,
        scope: chain.scope && { ...chain.scope, waveKey: parallelWaveId },
        generation: chain.generation,
        fromType: "system",
        fromName: isAllPassedFallback ? "调度兜底" : "专家组汇合",
        targetBotId: synthesizerBotId,
        task: chain.originPrompt,
        hop: chain.maxHopReached + 1,
        isSynthesis: true,
        ...(isAllPassedFallback ? { isAllPassedFallback: true } : {}),
        completedBotIds: completedOthers,
        ...(deferredAskUserBotIds.length > 0 ? { deferredAskUserBotIds } : {}),
        ...(failedOthers.length > 0 ? { failedBotIds: failedOthers } : {}),
        ...(passedOthers.length > 0 ? { passedBotIds: passedOthers } : {}),
        ...(autoForwardFallbackReason ? { autoForwardFallbackReason } : {}),
        parallelWaveId,
        createdAt: this.now().toISOString(),
      };
      this.pushToBotQueue(host, item);
      synthesizersToWake.add(synthesizerBotId);
      triggered = true;
    }
    if (triggered) {
      this.onQueueChanged?.(groupId);
      for (const targetBotId of synthesizersToWake) {
        this.flushOrStartWorkerImmediate(groupId, targetBotId);
      }
    }
    return triggered;
  }

  private notifyAllPassed(host: GroupDeliveryHost, event: BotGroupAllPassedEvent): void {
    if (!this.onAllPassed) return;
    let callbackResult: Promise<void> | void;
    try {
      callbackResult = this.onAllPassed(event);
    } catch {
      return;
    }
    if (!callbackResult || typeof callbackResult.then !== "function") return;
    let tracked: Promise<void>;
    tracked = Promise.resolve(callbackResult)
      .catch(() => undefined)
      .finally(() => host.activePromises.delete(tracked));
    host.activePromises.add(tracked);
  }

  private notifyGuardBlocked(host: GroupDeliveryHost, event: BotGroupDeliveryGuardEvent): void {
    if (!this.onGuardBlocked) return;
    let callbackResult: Promise<void> | void;
    try {
      callbackResult = this.onGuardBlocked(event);
    } catch {
      return;
    }
    if (!callbackResult || typeof callbackResult.then !== "function") return;
    let tracked: Promise<void>;
    tracked = Promise.resolve(callbackResult)
      .catch(() => undefined)
      .finally(() => host.activePromises.delete(tracked));
    host.activePromises.add(tracked);
  }

  /** 在协作链空转收敛时先尝试 Fan-in/Lead 兜底；若已无接盘人且全员 [PASS]，异步发出群提示防静默卡死。 */
  private async settleChainConvergence(
    groupId: string,
    host: GroupDeliveryHost,
    chain: DeliveryChainState,
  ): Promise<void> {
    if (chain.cancelled) return;
    if (await this.tryEnqueueFanInSynthesis(groupId, host, chain)) return;
    if (
      !chain.askedUser
      && !this.isChainBusy(host, chain.generation)
      && chain.completedParticipants.size === 0
      && chain.failedParticipants.size === 0
      && chain.passedParticipants.size > 0
      && chain.parallelWaves.size === 0
      && !chain.allPassedNotified
    ) {
      chain.allPassedNotified = true;
      if (this.onAllPassed) {
        await Promise.resolve(
          this.onAllPassed({
            groupId,
            generation: chain.generation,
            passedBotIds: [...chain.passedParticipants],
            originPrompt: chain.originPrompt,
          }),
        ).catch(() => undefined);
      }
    }
  }

  private async drainBotQueue(groupId: string, targetBotId: string): Promise<void> {
    while (true) {
      const host = this.hosts.get(groupId);
      if (!host) return;
      const queue = host.queuesByBot.get(targetBotId);
      if (!queue || queue.length === 0) {
        host.queuesByBot.delete(targetBotId);
        return;
      }

      const batch: BotGroupDeliveryItem[] = [];
      let currentTaskChars = 0;
      while (queue.length > 0 && batch.length < BOTGROUP_COALESCE_MAX_ITEMS) {
        const head = queue[0]!;
        const headChain = host.chains.get(head.generation);
        if (!headChain || headChain.cancelled) {
          queue.shift();
          continue;
        }
        if (batch.length === 0) {
          batch.push(queue.shift()!);
          currentTaskChars += head.task.length;
          continue;
        }
        // WP1 智能队列合并：在严格边界（同任务 scope、非特殊独占轮、批上限 4、总字数 6000、来源边界）内合并多条 Bot 交棒或显式追问。
        const first = batch[0]!;
        const firstChain = host.chains.get(first.generation);
        const compatible =
          !headChain.todo
          && !firstChain?.todo
          && canCoalesceDeliveryItems(first, head, batch.length, currentTaskChars);
        if ((first.shadow || head.shadow) && !compatible) this.shadowSplits++;
        if (!compatible) {
          break;
        }
        batch.push(queue.shift()!);
        currentTaskChars += head.task.length;
      }
      if (batch.length > 1) {
        this.metrics.coalescedDeliveryCount += batch.length - 1;
      }
      if (queue.length === 0) host.queuesByBot.delete(targetBotId);
      this.onQueueChanged?.(groupId);
      if (batch.length === 0) return;

      const batchGenerations = [...new Set(batch.map((item) => item.generation))];
      const primaryGeneration = batch[0]!.generation;
      let activeGens = host.activeWorkerGenerations.get(targetBotId);
      if (!activeGens) {
        activeGens = new Set();
        host.activeWorkerGenerations.set(targetBotId, activeGens);
      }
      for (const gen of batchGenerations) {
        const genChain = host.chains.get(gen);
        if (genChain && !genChain.cancelled) {
          genChain.hopsConsumed += 1;
        }
        host.cancelledWorkerRuns.delete(`${targetBotId}@${gen}`);
        activeGens.add(gen);
      }

      const isGenCancelled = (gen: number): boolean => {
        const c = host.chains.get(gen);
        return !c || c.cancelled || host.cancelledWorkerRuns.has(`${targetBotId}@${gen}`);
      };

      const batchTaskSummary = batch
        .map((item) => item.task.replace(/\s+/g, " ").trim())
        .filter(Boolean)
        .join("；")
        .slice(0, 120);
      if (batchTaskSummary) {
        host.activeWorkerTasks.set(targetBotId, batchTaskSummary);
      }

      const watchdog = batch.some(i => i.parallelWaveId && !i.isSynthesis)
        ? setTimeout(() => console.warn("[群波次] 分支运行超过30分钟", { groupId, targetBotId, batchGenerations }), 30 * 60_000).unref()
        : undefined;
      try {
        batch[0]?.todo?.started();
        await this.executor({
          groupId,
          targetBotId,
          generation: primaryGeneration,
          batch,
          getActiveGenerations: () => [...(host.activeWorkerGenerations.get(targetBotId) ?? batchGenerations)],
          isCancelled: (expectedGeneration?: number) => {
            if (typeof expectedGeneration === "number") {
              return isGenCancelled(expectedGeneration);
            }
            const currentGens = host.activeWorkerGenerations.get(targetBotId);
            const checkGens = currentGens && currentGens.size > 0 ? [...currentGens] : batchGenerations;
            return checkGens.every((gen) => isGenCancelled(gen));
          },
        });
      } finally {
        clearTimeout(watchdog);
        // 执行器初始化异常或提前退出时兜底，已上报和已取消的波次不重复结算。
        for (const item of batch) {
          const id = item.parallelWaveId;
          if (!id || item.isSynthesis || isGenCancelled(item.generation)) continue;
          const wave = host.chains.get(item.generation)?.parallelWaves.get(id);
          if (!wave || wave.synthesized || wave.completedBotIds.has(targetBotId) ||
              wave.failedBotIds.has(targetBotId) || wave.passedBotIds.has(targetBotId)) continue;
          console.warn("[群波次] 分支退出未上报", { groupId, targetBotId, waveId: id });
          this.recordTurnOutcome(groupId, item.generation, targetBotId, {
            failed: true, hop: item.hop, parallelWaveIds: [id],
          });
        }
        host.activeWorkerTasks.delete(targetBotId);
        const finishedGens = [...(host.activeWorkerGenerations.get(targetBotId) ?? batchGenerations)];
        host.activeWorkerGenerations.delete(targetBotId);
        for (const gen of finishedGens) {
          host.cancelledWorkerRuns.delete(`${targetBotId}@${gen}`);
        }
        // 各承载协作链在当前 worker 结束时若已无剩余分支，立即检查其 Fan-in 收口或全员 PASS 兜底（无需等其他成员队列清空）。
        for (const gen of finishedGens) {
          const finishedChain = host.chains.get(gen);
          if (finishedChain && !finishedChain.cancelled) {
            await this.settleChainConvergence(groupId, host, finishedChain);
            if (finishedChain.todo && !this.isChainBusy(host, gen)) {
              this.finishTodo(finishedChain, !finishedChain.failedParticipants.size &&
                (finishedChain.completedParticipants.size > 0 || finishedChain.askedUser));
            }
          }
        }
      }
    }
  }
}
