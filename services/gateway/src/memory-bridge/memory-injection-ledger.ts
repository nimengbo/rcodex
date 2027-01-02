import { createHash } from "node:crypto";
import type { MemoryScopeContext } from "./memory-bridge-types.js";
import type {
  MemoryPromptItemCategory,
  MemoryPromptRepresentation,
} from "./memory-governance-types.js";

const MAX_LEDGER_SESSIONS = 500;
const MAX_LEDGER_ENTRIES_PER_SESSION = 32;
const MAX_CONFIRMED_REQUESTS = 2_000;
export const DEFAULT_DEDUPE_REFRESH_TURNS = 12;
const DEFAULT_DEDUPE_WINDOW_MS = 120 * 60_000;
export const DEFAULT_MANDATORY_ANCHOR_TURNS = 6;
const DEFAULT_MANDATORY_ANCHOR_WINDOW_MS = 60 * 60_000;

/** 四维隔离键：`${scopeKey}\u0000${sessionId}\u0000${contextEpoch}` */
export type InjectionLedgerKey = `${string}\u0000${string}\u0000${number}`;

export interface InjectionLedgerRecord {
  uri: string;
  version: number;
  contentDigest: string;
  representation: MemoryPromptRepresentation;
  category: MemoryPromptItemCategory;
  mandatory: boolean;
  lastTurnSeq: number;
  lastInjectedAtMs: number;
  /** 最近一次完整注入（full_abstract）时的轮次与时间，用于判断强制规则是否可降级为锚点。 */
  lastFullTurnSeq?: number;
  lastFullInjectedAtMs?: number;
  lastFullContentDigest?: string;
}

export type InjectionEvaluationDecision = "inject" | "skip_duplicate" | "downgrade_anchor" | "uri_anchor";

export interface EvaluateInjectionDecisionInput {
  scopeKey: string;
  sessionId?: string;
  contextEpoch: number;
  turnSeq: number;
  nowMs?: number;
  isSessionReset?: boolean;
  contextCompacted?: boolean;
  dedupeRefreshTurns?: number;
  mandatoryAnchorTurns?: number;
  uri: string;
  version?: number;
  category: MemoryPromptItemCategory;
  mandatory: boolean;
  representation: MemoryPromptRepresentation;
  sentAbstract: string;
}

export interface RecordConfirmedDeliveryToLedgerInput {
  requestId?: string;
  contextGeneration?: string;
  scopeKey: string;
  sessionId?: string;
  contextEpoch: number;
  turnSeq: number;
  nowMs?: number;
  shadowReplay?: boolean;
  accepted: boolean;
  entries: Array<{
    uri: string;
    version?: number;
    representation: MemoryPromptRepresentation;
    sentAbstract: string;
    category: MemoryPromptItemCategory;
    mandatory: boolean;
  }>;
}

export function buildInjectionScopeKey(ctx: MemoryScopeContext, userNamespace?: string): string {
  return `${ctx.projectId ?? ""}|${ctx.groupId ?? ""}|${ctx.botId ?? ""}|${userNamespace ?? ""}`;
}

export function buildInjectionLedgerKey(
  scopeKey: string,
  sessionId: string,
  contextEpoch: number,
): InjectionLedgerKey {
  return `${scopeKey}\u0000${sessionId}\u0000${contextEpoch}`;
}

export function computeEntryContentDigest(
  version: number | undefined,
  representation: MemoryPromptRepresentation,
  sentAbstract: string,
): string {
  const normalizedAbstract = sentAbstract.replace(/\s+/g, " ").trim();
  return createHash("sha1")
    .update(`${version ?? 0}|${representation}|${normalizedAbstract}`)
    .digest("hex")
    .slice(0, 8);
}

/**
 * 同会话增量注入账本（P1-A）：
 * - 按 (scopeKey, sessionId, contextEpoch) 四维严格隔离，绝不跨项目/跨群/跨代次共享去重状态；
 * - 组装阶段只读查询，仅在下游确认接收且非影子回放后幂等写入；
 * - 强制有界 LRU（最多 500 会话槽 × 每会话 32 条），淘汰后自动回退为安全重发。
 */
export class MemoryInjectionLedgerStore {
  private readonly sessions = new Map<InjectionLedgerKey, Map<string, InjectionLedgerRecord>>();
  private readonly epochWatermarks = new Map<string, number>();
  private readonly confirmedRequests = new Set<string>();
  private readonly confirmedRequestQueue: string[] = [];

  private touchSession(key: InjectionLedgerKey): Map<string, InjectionLedgerRecord> | undefined {
    const existing = this.sessions.get(key);
    if (!existing) return undefined;
    this.sessions.delete(key);
    this.sessions.set(key, existing);
    return existing;
  }

  private getOrCreateSession(key: InjectionLedgerKey): Map<string, InjectionLedgerRecord> {
    const existing = this.touchSession(key);
    if (existing) return existing;
    while (this.sessions.size >= MAX_LEDGER_SESSIONS) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessions.delete(oldestKey);
    }
    const created = new Map<string, InjectionLedgerRecord>();
    this.sessions.set(key, created);
    return created;
  }

  /** 记录代次水位（如单聊切换 boundProjectId 递增 contextEpoch），防止迟到旧代次回执污染账本。 */
  advanceEpochWatermark(scopeKey: string, sessionId: string | undefined, newEpoch: number): void {
    const cleanScope = scopeKey.trim();
    if (!cleanScope) return;
    const prevScopeMark = this.epochWatermarks.get(cleanScope) ?? 0;
    if (newEpoch > prevScopeMark) {
      this.epochWatermarks.set(cleanScope, newEpoch);
    }
    if (sessionId) {
      const pairKey = `${cleanScope}\u0000${sessionId}`;
      const prevPairMark = this.epochWatermarks.get(pairKey) ?? 0;
      if (newEpoch > prevPairMark) {
        this.epochWatermarks.set(pairKey, newEpoch);
      }
    }
    // 清理低于新代次的旧会话槽，保持内存紧凑
    for (const key of this.sessions.keys()) {
      const lastSep = key.lastIndexOf("\u0000");
      if (lastSep < 0) continue;
      const keyScope = key.slice(0, key.indexOf("\u0000"));
      const keyEpoch = Number.parseInt(key.slice(lastSep + 1), 10);
      if (keyScope === cleanScope && Number.isFinite(keyEpoch) && keyEpoch < newEpoch) {
        this.sessions.delete(key);
      }
    }
  }

  private isEpochStale(scopeKey: string, sessionId: string, contextEpoch: number): boolean {
    const scopeMark = this.epochWatermarks.get(scopeKey) ?? 0;
    if (contextEpoch < scopeMark) return true;
    const pairMark = this.epochWatermarks.get(`${scopeKey}\u0000${sessionId}`) ?? 0;
    return contextEpoch < pairMark;
  }

  /** 判断单条候选在当前会话轮次是否可跳过、降级单行锚点或必须完整注入（纯只读，不写状态）。 */
  evaluateEntry(input: EvaluateInjectionDecisionInput): InjectionEvaluationDecision {
    const sessionId = input.sessionId?.trim();
    if (!sessionId || input.isSessionReset || input.contextCompacted) {
      return "inject";
    }
    if (this.isEpochStale(input.scopeKey, sessionId, input.contextEpoch)) {
      return "inject";
    }

    const ledgerKey = buildInjectionLedgerKey(input.scopeKey, sessionId, input.contextEpoch);
    const sessionMap = this.sessions.get(ledgerKey);
    const prev = sessionMap?.get(input.uri);
    if (!prev) {
      return "inject";
    }

    const nowMs = input.nowMs ?? Date.now();
    const version = input.version ?? 0;
    const currentDigest = computeEntryContentDigest(version, input.representation, input.sentAbstract);

    // 同代次已确认过全文的强规则每轮保留锚点。版本、摘要或代次变化必须恢复全文。
    if (input.category === "mandatory_rule" && input.mandatory) {
      if (prev.lastFullTurnSeq === undefined || prev.lastFullInjectedAtMs === undefined) {
        // 上次仅注入 pointer_only（例如未确定规则），本轮跃迁为必须完整正文 -> 必须全量恢复
        return "inject";
      }
      if (prev.version !== version || prev.lastFullContentDigest !== currentDigest) {
        return "inject";
      }
      const anchorTurns = Math.max(0, input.mandatoryAnchorTurns ?? DEFAULT_MANDATORY_ANCHOR_TURNS);
      const deltaTurn = input.turnSeq - prev.lastFullTurnSeq;
      const elapsedMs = nowMs - prev.lastFullInjectedAtMs;
      if (
        anchorTurns > 0
        && deltaTurn >= 0
        && deltaTurn <= anchorTurns
        && elapsedMs >= 0
        && elapsedMs <= DEFAULT_MANDATORY_ANCHOR_WINDOW_MS
      ) {
        return "downgrade_anchor";
      }
      // 默认窗口到期只保留 URI。非默认的自定义周期（含 0）仍遵守原有全文刷新策略。
      return anchorTurns === DEFAULT_MANDATORY_ANCHOR_TURNS && deltaTurn >= 0 && elapsedMs >= 0
        ? "uri_anchor" : "inject";
    }

    // 非强制规则且上次也是同内容 pointer_only（如不明确规则继续保持单行指针或常规条目比较摘要）
    if (prev.version !== version || prev.contentDigest !== currentDigest) {
      return "inject";
    }

    const refreshTurns = Math.max(1, input.dedupeRefreshTurns ?? DEFAULT_DEDUPE_REFRESH_TURNS);
    const deltaTurn = input.turnSeq - prev.lastTurnSeq;
    const elapsedMs = nowMs - prev.lastInjectedAtMs;
    if (deltaTurn >= 0 && deltaTurn < refreshTurns && elapsedMs >= 0 && elapsedMs < DEFAULT_DEDUPE_WINDOW_MS) {
      return "skip_duplicate";
    }
    return "inject";
  }

  /** 检查当前会话账本中是否已记录过指定 URI（用于纯短确认查询避免重复塞常规记忆）。 */
  hasSessionInjectedUri(scopeKey: string, sessionId: string | undefined, contextEpoch: number, uri: string): boolean {
    if (!sessionId?.trim()) return false;
    const key = buildInjectionLedgerKey(scopeKey, sessionId.trim(), contextEpoch);
    return this.sessions.get(key)?.has(uri) ?? false;
  }

  /** 仅在下游确认接收且非影子回放、代次未过期时幂等写入本次实际注入条目。 */
  recordConfirmedDelivery(input: RecordConfirmedDeliveryToLedgerInput): { recorded: number; ignored: boolean } {
    const sessionId = input.sessionId?.trim();
    if (!input.accepted || input.shadowReplay === true || !sessionId || input.entries.length === 0) {
      return { recorded: 0, ignored: true };
    }
    if (this.isEpochStale(input.scopeKey, sessionId, input.contextEpoch)) {
      return { recorded: 0, ignored: true };
    }

    if (input.requestId && input.contextGeneration) {
      const reqKey = `${input.requestId}\u0000${input.contextGeneration}\u0000${input.scopeKey}\u0000${sessionId}\u0000${input.contextEpoch}`;
      if (this.confirmedRequests.has(reqKey)) {
        return { recorded: 0, ignored: false };
      }
      if (this.confirmedRequestQueue.length >= MAX_CONFIRMED_REQUESTS) {
        const evicted = this.confirmedRequestQueue.shift();
        if (evicted) this.confirmedRequests.delete(evicted);
      }
      this.confirmedRequests.add(reqKey);
      this.confirmedRequestQueue.push(reqKey);
    }

    const ledgerKey = buildInjectionLedgerKey(input.scopeKey, sessionId, input.contextEpoch);
    const sessionMap = this.getOrCreateSession(ledgerKey);
    const nowMs = input.nowMs ?? Date.now();
    let recorded = 0;

    for (const item of input.entries) {
      const version = item.version ?? 0;
      const digest = computeEntryContentDigest(version, item.representation, item.sentAbstract);
      const prev = sessionMap.get(item.uri);
      const isFullMandatoryOrFull = item.representation === "full_abstract";
      const nextRecord: InjectionLedgerRecord = {
        uri: item.uri,
        version,
        contentDigest: digest,
        representation: item.representation,
        category: item.category,
        mandatory: item.mandatory,
        lastTurnSeq: input.turnSeq,
        lastInjectedAtMs: nowMs,
        ...(isFullMandatoryOrFull
          ? {
              lastFullTurnSeq: input.turnSeq,
              lastFullInjectedAtMs: nowMs,
              lastFullContentDigest: digest,
            }
          : prev?.lastFullTurnSeq !== undefined && prev.version === version
            ? {
                lastFullTurnSeq: prev.lastFullTurnSeq,
                lastFullInjectedAtMs: prev.lastFullInjectedAtMs,
                lastFullContentDigest: prev.lastFullContentDigest,
              }
            : {}),
      };

      if (sessionMap.has(item.uri)) {
        sessionMap.delete(item.uri);
      } else if (sessionMap.size >= MAX_LEDGER_ENTRIES_PER_SESSION) {
        const oldestUri = sessionMap.keys().next().value;
        if (oldestUri !== undefined) sessionMap.delete(oldestUri);
      }
      sessionMap.set(item.uri, nextRecord);
      recorded += 1;
    }

    return { recorded, ignored: false };
  }

  /** 按项目前缀或全量清理账本（供一键回滚/清缓存使用）。 */
  clear(projectId?: string): void {
    const cleanProject = projectId?.trim();
    if (!cleanProject) {
      this.sessions.clear();
      this.epochWatermarks.clear();
      this.confirmedRequests.clear();
      this.confirmedRequestQueue.length = 0;
      return;
    }
    const projectPrefix = `${cleanProject}|`;
    for (const key of this.sessions.keys()) {
      if (key.startsWith(projectPrefix)) {
        this.sessions.delete(key);
      }
    }
    for (const key of this.epochWatermarks.keys()) {
      if (key.startsWith(projectPrefix)) {
        this.epochWatermarks.delete(key);
      }
    }
  }

  sessionCount(): number {
    return this.sessions.size;
  }

  getSessionSnapshot(
    scopeKey: string,
    sessionId: string,
    contextEpoch: number,
  ): Record<string, InjectionLedgerRecord> | undefined {
    const key = buildInjectionLedgerKey(scopeKey, sessionId, contextEpoch);
    const map = this.sessions.get(key);
    if (!map) return undefined;
    return Object.fromEntries(map.entries());
  }
}
