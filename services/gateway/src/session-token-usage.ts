import { isAcpSessionProvider } from "./acp/acp-provider-catalog.js";
import type { ServerMessage, SessionOutputPayload } from "./protocol.js";
import type { SessionTimelineEntry } from "./session-history.js";

export interface SessionTokenUsageSnapshot {
  turnId?: string;
  totalTokens: number;
  totalInputTokens: number;
  totalCachedInputTokens: number;
  totalOutputTokens: number;
  totalReasoningOutputTokens: number;
  lastTokens: number;
  lastInputTokens: number;
  lastCachedInputTokens: number;
  lastOutputTokens: number;
  lastReasoningOutputTokens: number;
  lastEventTokens: number;
  modelContextWindow: number;
  updatedAt: string;
  isDeltaMode: boolean;
  /** Claude 上下文已按独立快照读取；旧快照升级时只清除不可靠占用，不清除账本。 */
  contextUsageVersion?: 1;
  /** Antigravity / DevEco Code 上下文快照已与整轮累计分离。 */
  acpContextVersion?: 1;
  /** 最近一轮完成时的模型输出速度（tokens/sec），供重启后与历史会话静态展示兜底。 */
  lastTurnSpeedTps?: number;
}

export interface SessionTokenUsageStoreSnapshot {
  version: 1;
  sessions: Record<string, SessionTokenUsageSnapshot>;
  updatedAt?: string;
}

interface ParsedUsage {
  sessionId: string;
  turnId?: string;
  total: TokenBlock;
  last: TokenBlock;
  lastEventTokens: number;
  contextOnly: boolean;
  preserveLastEventTokens?: boolean;
  contextUsageVersion?: 1;
  acpContextVersion?: 1;
  modelContextWindow: number;
  updatedAt: string;
  isDeltaMode: boolean;
  lastTurnSpeedTps?: number;
}

interface TokenBlock {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export function buildSessionTokenUsageSnapshot(
  entries: SessionTimelineEntry[],
): SessionTokenUsageSnapshot | undefined {
  const store = new SessionTokenUsageStore();
  for (const entry of entries) {
    store.recordTimelineEntry(entry);
  }

  const latestSessionId = [...entries]
    .map((entry) => entry.message.sessionId)
    .filter(
      (sessionId): sessionId is string =>
        typeof sessionId === "string" && sessionId.length > 0,
    )
    .at(-1);
  return latestSessionId ? store.getSession(latestSessionId) : undefined;
}

export class SessionTokenUsageStore {
  private readonly sessions = new Map<string, SessionTokenUsageSnapshot>();
  private updatedAt: string | undefined;

  constructor(seed?: SessionTokenUsageStoreSnapshot,
    private readonly onChange?: (id: string, snapshot: SessionTokenUsageSnapshot | undefined, updatedAt?: string) => void) {
    for (const [sessionId, session] of Object.entries(seed?.sessions ?? {})) {
      if (!session || typeof session !== "object") {
        continue;
      }
      this.sessions.set(sessionId, normalizeSnapshot(session));
    }
    this.updatedAt = seed?.updatedAt;
  }

  recordTimelineEntry(entry: SessionTimelineEntry): boolean {
    const usage = parseTokenUsage(entry.message);
    if (!usage) {
      return false;
    }

    this.sessions.set(usage.sessionId, this.nextSnapshot(usage));
    this.updatedAt = usage.updatedAt;
    this.onChange?.(usage.sessionId, this.sessions.get(usage.sessionId), this.updatedAt);
    return true;
  }

  getSession(sessionId: string): SessionTokenUsageSnapshot | undefined {
    return this.sessions.get(sessionId);
  }

  upsertSession(sessionId: string, snapshot: SessionTokenUsageSnapshot): void {
    this.sessions.set(sessionId, normalizeSnapshot(snapshot));
    this.updatedAt = snapshot.updatedAt;
    this.onChange?.(sessionId, this.sessions.get(sessionId), this.updatedAt);
  }

  clearLegacyClaudeContext(sessions: Iterable<{ id: string; provider?: string }>): number {
    let cleared = 0;
    for (const session of sessions) {
      const snapshot = this.sessions.get(session.id);
      if (session.provider !== "claude-code" || !snapshot || snapshot.contextUsageVersion === 1) continue;
      this.sessions.set(session.id, { ...snapshot, lastEventTokens: 0,
        modelContextWindow: 0, contextUsageVersion: 1 });
      this.onChange?.(session.id, this.sessions.get(session.id), this.updatedAt);
      cleared++;
    }
    return cleared;
  }

  /** 清理旧版 ACP（Antigravity / DevEco Code）把整轮累计当成上下文占用的历史快照，保留累计用量。 */
  clearLegacyAcpContext(sessions: Iterable<{ id: string; provider?: string }>): number {
    let cleared = 0;
    for (const session of sessions) {
      const snapshot = this.sessions.get(session.id);
      if (!isAcpSessionProvider(session.provider)
        || !snapshot || snapshot.acpContextVersion === 1) {
        continue;
      }
      this.sessions.set(session.id, {
        ...snapshot,
        lastEventTokens: 0,
        modelContextWindow: 0,
        acpContextVersion: 1,
      });
      this.onChange?.(session.id, this.sessions.get(session.id), this.updatedAt);
      cleared++;
    }
    return cleared;
  }

  deleteSession(sessionId: string): void {
    if (this.sessions.delete(sessionId)) this.onChange?.(sessionId, undefined, this.updatedAt);
  }

  toSnapshot(): SessionTokenUsageStoreSnapshot {
    return {
      version: 1,
      sessions: Object.fromEntries(
        [...this.sessions.entries()].sort(([left], [right]) =>
          left.localeCompare(right),
        ),
      ),
      updatedAt: this.updatedAt,
    };
  }

  private nextSnapshot(usage: ParsedUsage): SessionTokenUsageSnapshot {
    const existing = this.sessions.get(usage.sessionId);
    const mergedTurnSpeedTps = usage.lastTurnSpeedTps ?? existing?.lastTurnSpeedTps;
    if (usage.contextOnly) {
      // 上下文事件不改计账轮次、累计值和本轮消耗，压缩后的下降应直接替换占用量。
      return { ...(existing ?? toSnapshot(usage, usage.total, usage.last)),
        lastEventTokens: usage.lastEventTokens, modelContextWindow: usage.modelContextWindow,
        updatedAt: usage.updatedAt, contextUsageVersion: 1,
        ...(usage.acpContextVersion === 1 || existing?.acpContextVersion === 1
          ? { acpContextVersion: 1 as const }
          : {}),
        ...(mergedTurnSpeedTps !== undefined ? { lastTurnSpeedTps: mergedTurnSpeedTps } : {}) };
    }
    const usageWithTurnSpeed: ParsedUsage =
      mergedTurnSpeedTps !== undefined && usage.lastTurnSpeedTps === undefined
        ? { ...usage, lastTurnSpeedTps: mergedTurnSpeedTps }
        : usage;
    if (usageWithTurnSpeed.isDeltaMode) {
      const total = sumTokenBlocks([snapshotTotalBlock(existing), usageWithTurnSpeed.total]);
      const last =
        existing?.isDeltaMode && existing.turnId === usageWithTurnSpeed.turnId
          ? sumTokenBlocks([snapshotLastBlock(existing), usageWithTurnSpeed.last])
          : usageWithTurnSpeed.last;
      const effectiveUsage = usageWithTurnSpeed.preserveLastEventTokens
        ? {
            ...usageWithTurnSpeed,
            lastEventTokens: existing?.lastEventTokens ?? 0,
            modelContextWindow: usageWithTurnSpeed.modelContextWindow || existing?.modelContextWindow || 0,
            ...(existing?.acpContextVersion === 1 ? { acpContextVersion: 1 as const } : {}),
          }
        : usageWithTurnSpeed;
      return toSnapshot(effectiveUsage, total, last);
    }

    if (!existing) {
      return toSnapshot(usageWithTurnSpeed, usageWithTurnSpeed.total, usageWithTurnSpeed.last);
    }

    // absolute 模式下若上游因续聊重开线程或压缩导致 total 回落，保留既有累计并按本步增量单调累加，
    // 同时 lastEventTokens 仍取本次事件值以准确反映最新单轮上下文占用。
    if (usageWithTurnSpeed.total.totalTokens < existing.totalTokens) {
      const increment = usageWithTurnSpeed.last.totalTokens > 0 ? usageWithTurnSpeed.last : usageWithTurnSpeed.total;
      const total = sumTokenBlocks([snapshotTotalBlock(existing), increment]);
      const last =
        usageWithTurnSpeed.turnId && existing.turnId === usageWithTurnSpeed.turnId
          ? sumTokenBlocks([snapshotLastBlock(existing), increment])
          : increment;
      return toSnapshot(usageWithTurnSpeed, total, last);
    }

    if (!usageWithTurnSpeed.turnId) {
      return toSnapshot(usageWithTurnSpeed, usageWithTurnSpeed.total, usageWithTurnSpeed.last);
    }

    if (existing.turnId === usageWithTurnSpeed.turnId) {
      const baseline = subtractTokenBlocks(
        snapshotTotalBlock(existing),
        snapshotLastBlock(existing),
      );
      return toSnapshot(
        usageWithTurnSpeed,
        usageWithTurnSpeed.total,
        subtractTokenBlocks(usageWithTurnSpeed.total, baseline),
      );
    }

    const last = subtractTokenBlocks(usageWithTurnSpeed.total, snapshotTotalBlock(existing));
    const hasLast = Object.values(last).some((value) => value > 0);
    return toSnapshot(usageWithTurnSpeed, usageWithTurnSpeed.total, hasLast ? last : usageWithTurnSpeed.last);
  }
}

function parseTokenUsage(message: ServerMessage): ParsedUsage | undefined {
  if (message.type !== "session-output" || !message.sessionId) {
    return undefined;
  }

  const payload = message.payload as SessionOutputPayload;
  const contextOnly = payload.eventType === "thread/contextUsage/updated";
  if (!contextOnly && payload.eventType !== "thread/tokenUsage/updated") {
    return undefined;
  }

  const jsonPayload = payload.jsonPayload ?? {};
  const context = isRecord(jsonPayload.contextUsage) ? jsonPayload.contextUsage : {};
  if (contextOnly && (!isRecord(jsonPayload.contextUsage)
    || !Number.isFinite(context.usedTokens) || !Number.isFinite(context.modelContextWindow))) return undefined;
  const tokenUsage = contextOnly ? {} : jsonPayload.tokenUsage;
  if (!isRecord(tokenUsage)) {
    return undefined;
  }

  const sourceProvider = typeof jsonPayload.sourceProvider === "string"
    ? jsonPayload.sourceProvider
    : undefined;
  const isAcpProvider =
    jsonPayload.sourceProtocol === "acp" || isAcpSessionProvider(sourceProvider);
  const hasTurnUsage = isRecord(tokenUsage.turnUsage);
  const total = readTokenBlock(
    isRecord(tokenUsage.total) ? tokenUsage.total : {},
  );
  const eventLast = readTokenBlock(isRecord(tokenUsage.last) ? tokenUsage.last : {});
  const last = hasTurnUsage ? readTokenBlock(tokenUsage.turnUsage as Record<string, unknown>) : eventLast;
  const modelContextWindow = readInt(contextOnly ? context.modelContextWindow : tokenUsage.modelContextWindow);
  // 旧版 ACP 事件把整轮累计直接复制到了 last，回放历史时不能覆盖先前 thread/contextUsage/updated 的占用值。
  const legacyAcpLast = !contextOnly
    && isAcpProvider
    && hasTurnUsage
    && eventLast.totalTokens === last.totalTokens
    && eventLast.inputTokens === last.inputTokens
    && (
      eventLast.outputTokens > 0
      || eventLast.cachedInputTokens > 0
      || eventLast.reasoningOutputTokens > 0
      || (modelContextWindow > 0 && eventLast.totalTokens > modelContextWindow)
    );
  const lastTurnSpeedTps = !contextOnly && isRecord(tokenUsage.turnSpeed)
    ? readPositiveTps(tokenUsage.turnSpeed.tokensPerSecond)
    : undefined;
  return {
    sessionId: message.sessionId,
    turnId:
      typeof jsonPayload.turnId === "string" ? jsonPayload.turnId : undefined,
    total,
    last,
    lastEventTokens: contextOnly
      ? readInt(context.usedTokens)
      : legacyAcpLast
        ? 0
        : eventLast.totalTokens,
    contextOnly,
    ...(legacyAcpLast ? { preserveLastEventTokens: true } : {}),
    ...(contextOnly || hasTurnUsage ? { contextUsageVersion: 1 as const } : {}),
    ...(isAcpProvider && !legacyAcpLast ? { acpContextVersion: 1 as const } : {}),
    modelContextWindow,
    updatedAt: message.timestamp,
    isDeltaMode: tokenUsage.mode === "delta",
    ...(lastTurnSpeedTps !== undefined ? { lastTurnSpeedTps } : {}),
  };
}

function toSnapshot(
  latest: ParsedUsage,
  total: TokenBlock,
  last: TokenBlock,
): SessionTokenUsageSnapshot {
  return {
    turnId: latest.turnId,
    totalTokens: total.totalTokens,
    totalInputTokens: total.inputTokens,
    totalCachedInputTokens: total.cachedInputTokens,
    totalOutputTokens: total.outputTokens,
    totalReasoningOutputTokens: total.reasoningOutputTokens,
    lastTokens: last.totalTokens,
    lastInputTokens: last.inputTokens,
    lastCachedInputTokens: last.cachedInputTokens,
    lastOutputTokens: last.outputTokens,
    lastReasoningOutputTokens: last.reasoningOutputTokens,
    lastEventTokens: latest.lastEventTokens,
    modelContextWindow: latest.modelContextWindow,
    updatedAt: latest.updatedAt,
    isDeltaMode: latest.isDeltaMode,
    ...(latest.contextUsageVersion ? { contextUsageVersion: latest.contextUsageVersion } : {}),
    ...(latest.acpContextVersion ? { acpContextVersion: latest.acpContextVersion } : {}),
    ...(latest.lastTurnSpeedTps !== undefined ? { lastTurnSpeedTps: latest.lastTurnSpeedTps } : {}),
  };
}

function readTokenBlock(value: Record<string, unknown>): TokenBlock {
  return {
    totalTokens: readInt(value.totalTokens),
    inputTokens: readInt(value.inputTokens),
    cachedInputTokens: readInt(value.cachedInputTokens),
    outputTokens: readInt(value.outputTokens),
    reasoningOutputTokens: readInt(value.reasoningOutputTokens),
  };
}

function snapshotTotalBlock(
  snapshot: SessionTokenUsageSnapshot | undefined,
): TokenBlock {
  if (!snapshot) {
    return emptyTokenBlock();
  }
  return {
    totalTokens: snapshot.totalTokens,
    inputTokens: snapshot.totalInputTokens,
    cachedInputTokens: snapshot.totalCachedInputTokens,
    outputTokens: snapshot.totalOutputTokens,
    reasoningOutputTokens: snapshot.totalReasoningOutputTokens,
  };
}

function snapshotLastBlock(
  snapshot: SessionTokenUsageSnapshot | undefined,
): TokenBlock {
  if (!snapshot) {
    return emptyTokenBlock();
  }
  return {
    totalTokens: snapshot.lastTokens,
    inputTokens: snapshot.lastInputTokens,
    cachedInputTokens: snapshot.lastCachedInputTokens,
    outputTokens: snapshot.lastOutputTokens,
    reasoningOutputTokens: snapshot.lastReasoningOutputTokens,
  };
}

function emptyTokenBlock(): TokenBlock {
  return {
    totalTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

function sumTokenBlocks(blocks: TokenBlock[]): TokenBlock {
  return blocks.reduce<TokenBlock>(
    (total, block) => ({
      totalTokens: total.totalTokens + block.totalTokens,
      inputTokens: total.inputTokens + block.inputTokens,
      cachedInputTokens: total.cachedInputTokens + block.cachedInputTokens,
      outputTokens: total.outputTokens + block.outputTokens,
      reasoningOutputTokens:
        total.reasoningOutputTokens + block.reasoningOutputTokens,
    }),
    {
      totalTokens: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
    },
  );
}

function subtractTokenBlocks(left: TokenBlock, right: TokenBlock): TokenBlock {
  return {
    totalTokens: Math.max(0, left.totalTokens - right.totalTokens),
    inputTokens: Math.max(0, left.inputTokens - right.inputTokens),
    cachedInputTokens: Math.max(
      0,
      left.cachedInputTokens - right.cachedInputTokens,
    ),
    outputTokens: Math.max(0, left.outputTokens - right.outputTokens),
    reasoningOutputTokens: Math.max(
      0,
      left.reasoningOutputTokens - right.reasoningOutputTokens,
    ),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value));
  }
  return Math.max(0, Number.parseInt(value?.toString() ?? "", 10) || 0);
}

function readPositiveTps(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  const rounded = Math.round(value * 10) / 10;
  return rounded > 0 ? rounded : undefined;
}

function normalizeSnapshot(
  snapshot: SessionTokenUsageSnapshot,
): SessionTokenUsageSnapshot {
  const lastTurnSpeedTps = readPositiveTps(snapshot.lastTurnSpeedTps);
  return {
    turnId: snapshot.turnId,
    totalTokens: readInt(snapshot.totalTokens),
    totalInputTokens: readInt(snapshot.totalInputTokens),
    totalCachedInputTokens: readInt(snapshot.totalCachedInputTokens),
    totalOutputTokens: readInt(snapshot.totalOutputTokens),
    totalReasoningOutputTokens: readInt(snapshot.totalReasoningOutputTokens),
    lastTokens: readInt(snapshot.lastTokens),
    lastInputTokens: readInt(snapshot.lastInputTokens),
    lastCachedInputTokens: readInt(snapshot.lastCachedInputTokens),
    lastOutputTokens: readInt(snapshot.lastOutputTokens),
    lastReasoningOutputTokens: readInt(snapshot.lastReasoningOutputTokens),
    lastEventTokens: readInt(snapshot.lastEventTokens),
    modelContextWindow: readInt(snapshot.modelContextWindow),
    updatedAt: snapshot.updatedAt ?? "",
    isDeltaMode: snapshot.isDeltaMode === true,
    ...(snapshot.contextUsageVersion === 1 ? { contextUsageVersion: 1 as const } : {}),
    ...(snapshot.acpContextVersion === 1 ? { acpContextVersion: 1 as const } : {}),
    ...(lastTurnSpeedTps !== undefined ? { lastTurnSpeedTps } : {}),
  };
}
