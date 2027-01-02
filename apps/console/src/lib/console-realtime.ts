import { decodePluginFrame } from "./plugin-telemetry-sync"
import {
  getStoredToken,
  notifyUnauthorized,
  resolveGatewayUrl,
} from "@/lib/gateway-api"
import {
  clearRelayE2eeUpgraded,
  createRelayAwareWebSocket,
  extractRelayBasePrefix,
  isRelayE2eeActiveForCurrentLocation,
  markRelayE2eeUpgraded,
  shouldDefaultE2eeForHost,
  type RelayE2eeWebSocketLike,
} from "@/lib/relay-e2ee"
import { getActiveRemoteNode, LOCAL_NODE_ID, subscribeRemoteNodeSelection } from "@/lib/remote-node-selection"
import {
  isComputerUseStatus,
  type ComputerUseControl,
  type ComputerUseSession,
} from "@/lib/computer-use-protocol"
import type { SessionSummaryItem } from "@/lib/sessions-api"

export interface ConsoleSessionEventNotice {
  key: string
  type: string
  sessionId: string
  timestamp: string
  visibleInSessionList?: boolean
}

export interface ConsoleSessionsUpdatePayload {
  revision: number
  sessions: SessionSummaryItem[]
  events: ConsoleSessionEventNotice[]
  requiresReconcile: boolean
}

export interface ComputerUseUpdatedPayload {
  gatewaySessionId: string
  taskBotId?: string
  threadId?: string
  snapshot: ComputerUseSession
}

export type ConsoleRealtimeMessage =
  | { type: "needs-input-updated"; timestamp:string; payload:import("./needs-input").Counts }
  | {
      type: "console-ready"
      timestamp: string
      payload: {
        gatewayName?: string
        snapshotDebounceMs?: number
        connectionId?: string
      }
    }
  | {
      type: "console-snapshot"
      timestamp: string
      payload: {
        generatedAt?: string
        revision?: number
        summary?: unknown
        serverHealth?: unknown
        clients?: unknown
        sessions?: unknown
      }
    }
  | {
      type: "console-sessions-update"
      timestamp: string
      payload: ConsoleSessionsUpdatePayload
    }
  | {
      type: "console-clients-update"
      timestamp: string
      payload: unknown
    }
  | {
      type: "botgroup-update"
      timestamp: string
      payload: {
        boardVersion?: number
        serverBootId?: string
        groupId?: string
        latestSeq?: number
        updatedAt?: string
        reason?: string
      }
    }
  | {
      type: "taskbot-update"
      timestamp: string
      payload: {
        botId?: string
        updatedAt?: string
        reason?: string
      }
    }
  | {
      type: "plugins.changed"
      timestamp: string
      payload: {
        reason?: string
        pluginId?: string
        updatedAt?: string
      }
    }
  | {
      type: "session.usage.updated"
      timestamp: string
      payload: {
        [key: string]: unknown
        status?: string
        sourceType?: string
        sourceLabel?: string
        sessionId: string
        updatedAt?: string
        currentTps?: number
        peakTps?: number
        avgTps?: number
        deltaOutputTokens?: number
        model?: string
        provider?: string
        usage?: {
          total?: number
          input?: number
          cachedInput?: number
          output?: number
          reasoning?: number
        }
      }
    }
  | {
      type: "computer-use-updated"
      timestamp: string
      payload: ComputerUseUpdatedPayload
    }
  | {
      type: "console-error"
      timestamp: string
      payload: {
        message?: string
      }
    }

export type ConsoleRealtimeStatus = "disconnected" | "connecting" | "connected" | "reconnecting"

type MessageListener = (msg: ConsoleRealtimeMessage) => void
type StatusListener = (status: ConsoleRealtimeStatus) => void

const COALESCE_WINDOW_MS = 250
const BASE_BACKOFF_MS = 1_000
const MAX_BACKOFF_MS = 30_000
const MAX_COALESCED_NOTICES = 300

function createTabInstanceId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `console-${crypto.randomUUID()}`
    }
  } catch {
    // 忽略 crypto 不可用环境
  }
  return `console-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 标签页级唯一 /console-ws 实时连接管理器：
 * - 单标签页仅维护一条 WebSocket，统一向 App 与各视图分发强类型信封消息；
 * - 使用服务端 revision 丢弃乱序/旧版本更新，并在 ~250ms 窗口内合并高频 sessions-update 通知；
 * - 断网或页面隐藏时暂停空转重连，恢复联网或回到前台后立即重连；
 * - 登出、401 或无订阅者时立即关闭连接并重置状态。
 */
class ConsoleRealtimeClient {
  private readonly instanceId = createTabInstanceId()
  private readonly messageListeners = new Set<MessageListener>()
  private readonly statusListeners = new Set<StatusListener>()
  private ws: RelayE2eeWebSocketLike | null = null
  private status: ConsoleRealtimeStatus = "disconnected"
  private reconnectTimer: number | null = null
  private reconnectAttempts = 0
  private lastRevision = -1
  private lifecycleBound = false
  private intentionalClose = false

  // ~250ms 通知合并缓冲区
  private coalesceTimer: number | null = null
  private pendingSessions = new Map<string, SessionSummaryItem>()
  private pendingNotices = new Map<string, ConsoleSessionEventNotice>()
  private pendingRevision = -1
  private pendingRequiresReconcile = false
  private pendingTimestamp = ""

  getStatus(): ConsoleRealtimeStatus {
    return this.status
  }

  private telemetryPanels = 0

  private syncTelemetrySubscription() {
    if (this.ws?.readyState === 1) this.ws.send(this.telemetryPanels ? "local-telemetry:on" : "local-telemetry:off")
  }

  subscribeTelemetry(listener: MessageListener) {
    const unsubscribe = this.subscribe(listener)
    if (++this.telemetryPanels === 1) this.syncTelemetrySubscription()
    return () => {
      if (--this.telemetryPanels === 0) this.syncTelemetrySubscription()
      unsubscribe()
    }
  }

  subscribe(listener: MessageListener): () => void {
    this.messageListeners.add(listener)
    this.bindLifecycleEvents()
    this.ensureConnected()
    return () => {
      this.messageListeners.delete(listener)
      if (this.messageListeners.size === 0) {
        this.disconnect()
      }
    }
  }

  subscribeStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener)
    listener(this.status)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  /** 切换远程节点/工作空间时断开旧连接；若仍有活跃订阅者则立即重建新节点实时订阅。 */
  reconnectForNodeSwitch(): void {
    this.disconnect()
    if (this.messageListeners.size > 0) {
      this.ensureConnected()
    }
  }

  /** 登出、401 或令牌变更时强制断开连接并清空待分发状态。 */
  disconnect(): void {
    this.intentionalClose = true
    this.clearReconnectTimer()
    this.clearCoalesceBuffer()
    this.reconnectAttempts = 0
    this.lastRevision = -1
    if (this.ws) {
      const socket = this.ws
      this.ws = null
      try {
        socket.onopen = null
        socket.onmessage = null
        socket.onerror = null
        socket.onclose = null
        socket.close()
      } catch {
        // 忽略关闭异常
      }
    }
    this.setStatus("disconnected")
  }

  /** 登录后或恢复联网时主动唤醒连接。 */
  ensureConnected(): void {
    if (this.messageListeners.size === 0) return
    if (this.ws && (this.ws.readyState === 1 || this.ws.readyState === 0)) {
      return
    }
    if (!this.canConnectNow()) {
      this.setStatus("disconnected")
      return
    }
    this.openSocket()
  }

  private canConnectNow(): boolean {
    if (typeof window === "undefined") return false
    if (!getStoredToken()) return false
    if (typeof navigator !== "undefined" && navigator.onLine === false) return false
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return false
    return true
  }

  private setStatus(next: ConsoleRealtimeStatus): void {
    if (this.status === next) return
    this.status = next
    for (const listener of this.statusListeners) {
      try {
        listener(next)
      } catch {
        // 隔离单个监听者异常
      }
    }
  }

  private emit(message: ConsoleRealtimeMessage): void {
    for (const listener of this.messageListeners) {
      try {
        listener(message)
      } catch {
        // 隔离单个监听者异常
      }
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private clearCoalesceBuffer(): void {
    if (this.coalesceTimer !== null) {
      window.clearTimeout(this.coalesceTimer)
      this.coalesceTimer = null
    }
    this.pendingSessions.clear()
    this.pendingNotices.clear()
    this.pendingRevision = -1
    this.pendingRequiresReconcile = false
    this.pendingTimestamp = ""
  }

  private flushCoalescedUpdate(): void {
    this.coalesceTimer = null
    if (
      this.pendingRevision < 0 &&
      this.pendingSessions.size === 0 &&
      this.pendingNotices.size === 0 &&
      !this.pendingRequiresReconcile
    ) {
      return
    }
    const payload: ConsoleSessionsUpdatePayload = {
      revision: Math.max(0, this.pendingRevision),
      sessions: Array.from(this.pendingSessions.values()),
      events: Array.from(this.pendingNotices.values()),
      requiresReconcile: this.pendingRequiresReconcile,
    }
    const timestamp = this.pendingTimestamp || new Date().toISOString()
    this.pendingSessions.clear()
    this.pendingNotices.clear()
    this.pendingRevision = -1
    this.pendingRequiresReconcile = false
    this.pendingTimestamp = ""

    this.emit({
      type: "console-sessions-update",
      timestamp,
      payload,
    })
  }

  private enqueueSessionsUpdate(
    timestamp: string,
    payload: Partial<ConsoleSessionsUpdatePayload>
  ): void {
    const rev = typeof payload.revision === "number" && Number.isFinite(payload.revision)
      ? payload.revision
      : -1
    if (rev >= 0 && rev < this.lastRevision) {
      // 忽略乱序或落后于当前 revision 的旧更新
      return
    }
    if (rev >= 0) {
      this.lastRevision = Math.max(this.lastRevision, rev)
      this.pendingRevision = Math.max(this.pendingRevision, rev)
    }
    if (payload.requiresReconcile) {
      this.pendingRequiresReconcile = true
    }
    this.pendingTimestamp = timestamp || this.pendingTimestamp
    if (Array.isArray(payload.sessions)) {
      for (const item of payload.sessions) {
        if (item && typeof item === "object" && typeof item.id === "string" && item.id) {
          this.pendingSessions.set(item.id, item)
        }
      }
    }
    if (Array.isArray(payload.events)) {
      for (const notice of payload.events) {
        if (!notice || typeof notice !== "object") continue
        const sessionId = typeof notice.sessionId === "string" ? notice.sessionId : ""
        const type = typeof notice.type === "string" ? notice.type : ""
        if (!sessionId || !type) continue
        const key =
          typeof notice.key === "string" && notice.key
            ? notice.key
            : `${sessionId}:${type}:${notice.timestamp || ""}`
        this.pendingNotices.set(key, {
          key,
          type,
          sessionId,
          timestamp: typeof notice.timestamp === "string" ? notice.timestamp : "",
          ...(typeof notice.visibleInSessionList === "boolean"
            ? { visibleInSessionList: notice.visibleInSessionList }
            : {}),
        })
        if (this.pendingNotices.size > MAX_COALESCED_NOTICES) {
          this.pendingRequiresReconcile = true
          const oldest = this.pendingNotices.keys().next().value
          if (oldest) this.pendingNotices.delete(oldest)
        }
      }
    }
    if (this.coalesceTimer === null) {
      this.coalesceTimer = window.setTimeout(() => this.flushCoalescedUpdate(), COALESCE_WINDOW_MS)
    }
  }

  private openSocket(): void {
    this.clearReconnectTimer()
    const token = getStoredToken()
    const isLocal = getActiveRemoteNode().id === LOCAL_NODE_ID
    if (!token) {
      this.setStatus("disconnected")
      return
    }
    this.intentionalClose = false
    this.setStatus(this.reconnectAttempts > 0 ? "reconnecting" : "connecting")

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:"
    const qs = new URLSearchParams({
      token,
      clientType: "console",
      clientInstanceId: this.instanceId,
      sessionListMode: "paginated",
      view: "console",
    })
    const wsPath = resolveGatewayUrl(`/console-ws?${qs.toString()}`)
    const url = `${proto}//${window.location.host}${wsPath}`
    const usingE2ee = isRelayE2eeActiveForCurrentLocation()
    const basePath = extractRelayBasePrefix(window.location?.pathname || "")
    const defaultDirectE2ee = shouldDefaultE2eeForHost(window.location?.hostname)
    let didOpen = false

    try {
      const socket = createRelayAwareWebSocket(url)
      this.ws = socket

      socket.onopen = () => {
        if (this.ws !== socket) return
        if (this.telemetryPanels) this.syncTelemetrySubscription()
        didOpen = true
        this.reconnectAttempts = 0
        this.setStatus("connected")
      }

      socket.onmessage = (ev) => {
        if (this.ws !== socket) return
        try {
          const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>
          if (!parsed || typeof parsed !== "object" || typeof parsed.type !== "string") return
          const timestamp = typeof parsed.timestamp === "string" ? parsed.timestamp : ""
          const payload = (parsed.payload && typeof parsed.payload === "object"
            ? parsed.payload
            : {}) as Record<string, unknown>

          switch (parsed.type) {
            case "needs-input-updated":
              this.emit({type:"needs-input-updated",timestamp,payload:payload as unknown as import("./needs-input").Counts})
              break
            case "plugins.changed":
            case "session.usage.updated": {
              const frame = decodePluginFrame(parsed.type, timestamp, payload)
              if (frame) this.emit(frame)
              break
            }
            case "console-ready":
              this.emit({
                type: "console-ready",
                timestamp,
                payload: {
                  gatewayName: typeof payload.gatewayName === "string" ? payload.gatewayName : undefined,
                  snapshotDebounceMs:
                    typeof payload.snapshotDebounceMs === "number"
                      ? payload.snapshotDebounceMs
                      : undefined,
                  connectionId:
                    typeof payload.connectionId === "string" ? payload.connectionId : undefined,
                },
              })
              break
            case "console-snapshot": {
              const rev = typeof payload.revision === "number" && Number.isFinite(payload.revision)
                ? payload.revision
                : 0
              this.lastRevision = Math.max(this.lastRevision, rev)
              this.emit({
                type: "console-snapshot",
                timestamp,
                payload: {
                  generatedAt: typeof payload.generatedAt === "string" ? payload.generatedAt : undefined,
                  revision: rev,
                  summary: payload.summary,
                  serverHealth: payload.serverHealth,
                  clients: payload.clients,
                  sessions: payload.sessions,
                },
              })
              break
            }
            case "console-sessions-update":
              this.enqueueSessionsUpdate(timestamp, payload as Partial<ConsoleSessionsUpdatePayload>)
              break
            case "console-clients-update":
              this.emit({
                type: "console-clients-update",
                timestamp,
                payload,
              })
              break
            case "botgroup-update":
              this.emit({
                type: "botgroup-update",
                timestamp,
                payload: {
                  boardVersion: typeof payload.boardVersion === "number" ? payload.boardVersion : undefined,
                  serverBootId: typeof payload.serverBootId === "string" ? payload.serverBootId : undefined,
                  groupId: typeof payload.groupId === "string" ? payload.groupId : undefined,
                  latestSeq:
                    typeof payload.latestSeq === "number" && Number.isFinite(payload.latestSeq)
                      ? payload.latestSeq
                      : undefined,
                  updatedAt: typeof payload.updatedAt === "string" ? payload.updatedAt : undefined,
                  reason: typeof payload.reason === "string" ? payload.reason : undefined,
                },
              })
              break
            case "taskbot-update":
              this.emit({
                type: "taskbot-update",
                timestamp,
                payload: {
                  botId: typeof payload.botId === "string" ? payload.botId : undefined,
                  updatedAt: typeof payload.updatedAt === "string" ? payload.updatedAt : undefined,
                  reason: typeof payload.reason === "string" ? payload.reason : undefined,
                },
              })
              break
            case "computer-use-updated": {
              const parsedCu = parseComputerUseUpdatedPayload(payload)
              if (parsedCu) {
                this.emit({
                  type: "computer-use-updated",
                  timestamp,
                  payload: parsedCu,
                })
              }
              break
            }
            case "console-error":
              this.emit({
                type: "console-error",
                timestamp,
                payload: {
                  message: typeof payload.message === "string" ? payload.message : undefined,
                },
              })
              break
            default:
              break
          }
        } catch {
          // 忽略无法解析的非 JSON 帧
        }
      }

      socket.onerror = () => {
        if (this.ws !== socket) return
        try {
          socket.close()
        } catch {
          // 忽略关闭异常
        }
      }

      socket.onclose = (event) => {
        if (this.ws !== socket) return
        this.ws = null
        if (this.intentionalClose || this.messageListeners.size === 0) {
          this.setStatus("disconnected")
          return
        }
        // Desktop 本地代理明文探测遇到 Relay 4426：立即升级 E2EE 重连
        if (!usingE2ee && (event.code === 4426 || event.reason === "relay_e2ee_required")) {
          markRelayE2eeUpgraded(basePath)
          this.reconnectAttempts = 0
          this.ensureConnected()
          return
        }
        // P2P 隧道恢复导致 /e2ee/* 在直连 Gateway 上不可用时：回退明文直连
        if (
          usingE2ee &&
          !defaultDirectE2ee &&
          !didOpen &&
          (event.reason === "e2ee_outer_not_found" || event.code === 1006)
        ) {
          clearRelayE2eeUpgraded(basePath)
          this.reconnectAttempts = 0
          this.ensureConnected()
          return
        }
        if (event.reason === "e2ee_handshake_failed") {
          this.setStatus("disconnected")
          return
        }
        // Gateway 鉴权失败关闭码 1008 -> 立即停止重连并统一触发 401 回登录流程
        if (isLocal && (event.code === 1008 || event.reason === "unauthorized")) {
          this.disconnect()
          notifyUnauthorized()
          return
        }
        this.scheduleReconnect()
      }
    } catch {
      this.ws = null
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect(): void {
    if (this.messageListeners.size === 0 || !getStoredToken()) {
      this.setStatus("disconnected")
      return
    }
    if (
      (typeof navigator !== "undefined" && navigator.onLine === false) ||
      (typeof document !== "undefined" && document.visibilityState === "hidden")
    ) {
      // 离线或后台标签页时停止空转，等待 online / visibilitychange 唤醒
      this.setStatus("disconnected")
      return
    }
    this.clearReconnectTimer()
    const baseDelay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, this.reconnectAttempts))
    const jitter = Math.round(baseDelay * 0.15 * Math.random())
    const delay = Math.min(MAX_BACKOFF_MS, baseDelay + jitter)
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 8)
    this.setStatus("reconnecting")
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null
      this.ensureConnected()
    }, delay)
  }

  private bindLifecycleEvents(): void {
    if (this.lifecycleBound || typeof window === "undefined") return
    this.lifecycleBound = true

    window.addEventListener("online", () => {
      if (this.messageListeners.size > 0 && getStoredToken()) {
        this.reconnectAttempts = 0
        this.ensureConnected()
      }
    })

    window.addEventListener("offline", () => {
      this.clearReconnectTimer()
      if (this.ws) {
        this.intentionalClose = true
        try {
          this.ws.close()
        } catch {
          // 忽略关闭异常
        }
        this.ws = null
      }
      this.setStatus("disconnected")
    })

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        // 切至后台时暂停尚未执行的重连定时器，避免后台标签页空转
        this.clearReconnectTimer()
        return
      }
      if (this.messageListeners.size > 0 && getStoredToken()) {
        this.reconnectAttempts = 0
        this.ensureConnected()
      }
    })
  }
}

function parseComputerUseUpdatedPayload(
  payload: Record<string, unknown>
): ComputerUseUpdatedPayload | null {
  const gatewaySessionId =
    typeof payload.gatewaySessionId === "string" ? payload.gatewaySessionId : ""
  const rawSnap =
    payload.snapshot && typeof payload.snapshot === "object"
      ? (payload.snapshot as Record<string, unknown>)
      : null
  if (!gatewaySessionId || !rawSnap) return null
  if (
    typeof rawSnap.sessionId !== "string" ||
    !rawSnap.sessionId ||
    typeof rawSnap.gatewaySessionId !== "string" ||
    rawSnap.gatewaySessionId !== gatewaySessionId ||
    !isComputerUseStatus(rawSnap.status) ||
    typeof rawSnap.expiresAt !== "string" ||
    typeof rawSnap.sensitiveInput !== "boolean"
  ) {
    return null
  }
  const control: ComputerUseControl =
    rawSnap.status === "agent_running"
      ? "agent"
      : rawSnap.status === "user_control"
        ? "user"
        : "none"
  if (rawSnap.control !== control) return null
  // 严禁透传 leaseId、截屏或多余字段，仅投影白名单快照字段。
  const snapshot: ComputerUseSession = {
    sessionId: rawSnap.sessionId,
    gatewaySessionId,
    status: rawSnap.status,
    control,
    expiresAt: rawSnap.expiresAt,
    sensitiveInput: rawSnap.sensitiveInput,
    ...(typeof rawSnap.reason === "string" ? { reason: rawSnap.reason.slice(0, 500) } : {}),
  }
  return {
    gatewaySessionId,
    ...(typeof payload.taskBotId === "string" && payload.taskBotId
      ? { taskBotId: payload.taskBotId }
      : {}),
    ...(typeof payload.threadId === "string" && payload.threadId
      ? { threadId: payload.threadId }
      : {}),
    snapshot,
  }
}

export const consoleRealtime = new ConsoleRealtimeClient()
subscribeRemoteNodeSelection(() => consoleRealtime.reconnectForNodeSwitch())
