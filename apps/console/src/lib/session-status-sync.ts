import type { RawSessionEventEntry, SessionSummaryItem } from "./sessions-api.ts"

export const SESSION_METADATA_REFRESH_EVENT_TYPES = new Set([
  "approval-requested",
  "approval-resolved",
  "input-requested",
  "input-resolved",
  "input-request-created",
  "input-request-resolved",
  "session-finished",
  "session-status",
])

export function shouldSuggestAgyNewSession(provider: string, contextTokens: number): boolean {
  return provider === "antigravity" && contextTokens >= 200_000
}

export function isActiveConsoleSessionStatus(status?: string): boolean {
  return status === "running" || status === "starting" || status === "waiting-approval"
}

export function isInterruptedSessionStatus(status?: string): boolean {
  const normalized = (status ?? "").trim().toLowerCase()
  return (
    normalized === "interrupted" ||
    normalized === "cancelled" ||
    normalized === "canceled" ||
    normalized === "stopped" ||
    normalized === "aborted"
  )
}

export function isFailedSessionStatus(status?: string): boolean {
  const normalized = (status ?? "").trim().toLowerCase()
  return normalized === "failed" || normalized === "error"
}

/** 严格区分四态，严禁将中断或失败轮次归类为已完成。 */
export function normalizeConsoleTaskFourState(
  status?: string
): "running" | "interrupted" | "failed" | "completed" {
  if (isActiveConsoleSessionStatus(status)) return "running"
  if (isInterruptedSessionStatus(status)) return "interrupted"
  if (isFailedSessionStatus(status)) return "failed"
  return "completed"
}

/**
 * 解析 WebSocket `console-snapshot` 负载中的会话列表（兼容数组与 `{ items }` 两种形态）。
 */
export function extractConsoleSnapshotSessions(raw: unknown): SessionSummaryItem[] {
  const candidates = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : null
  if (!candidates) return []
  const result: SessionSummaryItem[] = []
  for (const item of candidates) {
    if (
      item &&
      typeof item === "object" &&
      typeof (item as { id?: unknown }).id === "string" &&
      (item as { id: string }).id.trim().length > 0
    ) {
      result.push(item as SessionSummaryItem)
    }
  }
  return result
}

export interface ReconciledSessionStateUpdate {
  /** 从增量事件流（session-status / session-finished / session-started）中提取出的最新会话补丁。 */
  sessionPatch: Partial<SessionSummaryItem> | null
  /** 是否需要同步刷新 /workbench 元信息（例如状态终态、审批、提问卡或轮次结束）。 */
  needsMetaRefresh: boolean
}

/**
 * 从 `/sessions/:id/events?after=...` 增量拉回的事件中提取会话状态变化与元信息刷新信号。
 *
 * 解决 `/console-ws` 闪断丢帧后，定时对账只把最终消息拼进时间线、却未把
 * `detail.status` / `sessions[].status` 从 `running` 收口为 `completed` 的问题。
 */
export function extractSessionStateFromReconciledEvents(
  sessionId: string,
  events: readonly RawSessionEventEntry[]
): ReconciledSessionStateUpdate {
  const mergedPatch: Partial<SessionSummaryItem> = {}
  let hasSessionPatch = false
  let needsMetaRefresh = false

  for (const entry of events) {
    const msg = entry?.message
    if (!msg) continue
    const msgType = typeof msg.type === "string" ? msg.type.trim() : ""
    const payload =
      msg.payload && typeof msg.payload === "object"
        ? (msg.payload as Record<string, unknown>)
        : null
    const eventSessionId =
      (typeof msg.sessionId === "string" && msg.sessionId.trim()) ||
      (typeof payload?.sessionId === "string" && payload.sessionId.trim()) ||
      ""
    if (eventSessionId && eventSessionId !== sessionId) continue

    if (SESSION_METADATA_REFRESH_EVENT_TYPES.has(msgType)) {
      needsMetaRefresh = true
    }

    if (
      msgType === "session-status" ||
      msgType === "session-finished" ||
      msgType === "session-started"
    ) {
      const nextPatch: Partial<SessionSummaryItem> = {}
      const rawSession = payload?.session
      if (rawSession && typeof rawSession === "object") {
        const sessionObj = rawSession as Partial<SessionSummaryItem>
        if (!sessionObj.id || sessionObj.id === sessionId) {
          Object.assign(nextPatch, sessionObj)
        }
      }
      const explicitStatus = typeof payload?.status === "string" ? payload.status.trim() : ""
      const explicitReason = typeof payload?.reason === "string" ? payload.reason.trim().toLowerCase() : ""
      if (explicitStatus) {
        nextPatch.status = explicitStatus
      } else if (msgType === "session-finished" && !nextPatch.status) {
        // 严禁把携带中断/失败原因的 session-finished 误判为 completed
        if (isInterruptedSessionStatus(explicitReason)) {
          nextPatch.status = "interrupted"
        } else if (isFailedSessionStatus(explicitReason) || payload?.error) {
          nextPatch.status = "failed"
        }
      }
      const ts = typeof msg.timestamp === "string" ? msg.timestamp.trim() : ""
      if (ts && !nextPatch.lastUpdatedAt) {
        nextPatch.lastUpdatedAt = ts
      }
      if (Object.keys(nextPatch).length > 0) {
        Object.assign(mergedPatch, nextPatch)
        hasSessionPatch = true
      }
      continue
    }

    if (msgType === "session-output") {
      const eventType = typeof payload?.eventType === "string" ? payload.eventType.trim() : ""
      if (eventType === "turn/completed") {
        needsMetaRefresh = true
      }
    }
  }

  return { sessionPatch: hasSessionPatch ? mergedPatch : null, needsMetaRefresh }
}
