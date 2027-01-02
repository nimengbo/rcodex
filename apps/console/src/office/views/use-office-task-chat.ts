import * as React from "react"
import { consoleRealtime } from "@/lib/console-realtime"
import {
  gatewayApi,
  type TaskBot,
  type TaskBotChatMessage,
  type TaskBotChatResponse,
  type TaskBotLiveActivity,
} from "@/lib/gateway-api"
import { subscribeRemoteNodeSelection } from "@/lib/remote-node-selection"
import {
  resolveDefaultOfficeBotId,
  saveLastOfficeBotId,
} from "@/office/office-quick-hire"

export function isTaskBotThreadRunning(status?: string): boolean {
  const s = String(status ?? "").toLowerCase()
  return s === "running" || s === "starting" || s === "queued"
}

/**
 * 1v1 数字员工列表、消息加载、实时订阅与可见性兜底轮询 Hook。
 */
export function useOfficeTaskChat(opts: {
  initialBotId?: string
  onBotChange?: (botId: string) => void
  onResetForBotSwitch: () => void
  onLoadDeliverables: (botId: string, loadOpts?: { silent?: boolean; signal?: AbortSignal }) => Promise<unknown>
  onLedgerDirty?: () => void
}) {
  const { initialBotId, onBotChange, onResetForBotSwitch, onLoadDeliverables, onLedgerDirty } = opts
  const [bots, setBots] = React.useState<TaskBot[]>([])
  const [botsLoaded, setBotsLoaded] = React.useState(false)
  const [activeBotId, setActiveBotId] = React.useState("")
  const [thread, setThread] = React.useState<TaskBotChatResponse["thread"] | null>(null)
  const [liveActivity, setLiveActivity] = React.useState<TaskBotLiveActivity | null>(null)
  const [chatLoading, setChatLoading] = React.useState(false)
  const [messages, setMessages] = React.useState<TaskBotChatMessage[]>([])

  const activeBotIdRef = React.useRef("")
  React.useLayoutEffect(() => { activeBotIdRef.current = activeBotId })
  const chatReqSeqRef = React.useRef(0)
  const chatAbortRef = React.useRef<AbortController | null>(null)
  const prevRunningRef = React.useRef(false)
  const lastDeliverablePollAtRef = React.useRef(0)
  const deliverablePollTimerRef = React.useRef<number | null>(null)

  const running = isTaskBotThreadRunning(thread?.status)

  const loadChat = React.useCallback(
    async (botId: string, loadOpts?: { silent?: boolean; signal?: AbortSignal }) => {
      if (!botId) {
        setThread(null)
        setMessages([])
        setLiveActivity(null)
        return
      }
      if (!loadOpts?.silent) setChatLoading(true)
      try {
        const resp = await gatewayApi.getTaskBotChat(botId, {
          limit: 60,
          signal: loadOpts?.signal,
        })
        if (loadOpts?.signal?.aborted || activeBotIdRef.current !== botId) return
        setThread(resp.thread ?? null)
        setMessages(Array.isArray(resp.thread?.messages) ? resp.thread.messages : [])
        setLiveActivity(resp.liveActivity ?? null)
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return
        if (!loadOpts?.silent && activeBotIdRef.current === botId) {
          setThread(null)
          setMessages([])
        }
      } finally {
        if (!loadOpts?.silent && !loadOpts?.signal?.aborted && activeBotIdRef.current === botId) {
          setChatLoading(false)
        }
      }
    },
    []
  )

  const loadBots = React.useCallback(
    async (preferredId?: string) => {
      try {
        const resp = await gatewayApi.listTaskBots()
        const enabled = Array.isArray(resp.bots)
          ? resp.bots.filter((b) => b.enabled !== false)
          : []
        setBots(enabled)
        const current = activeBotIdRef.current
        const nextId =
          preferredId && enabled.some((b) => b.id === preferredId)
            ? preferredId
            : current && enabled.some((b) => b.id === current)
              ? current
              : resolveDefaultOfficeBotId(enabled)
        if (nextId !== current) {
          setActiveBotId(nextId)
          if (nextId) {
            saveLastOfficeBotId(nextId)
            onBotChange?.(nextId)
          }
        }
      } catch {
        // 保留既有列表
      } finally {
        setBotsLoaded(true)
      }
    },
    [onBotChange]
  )

  React.useEffect(() => {
    void loadBots(initialBotId)
  }, [initialBotId, loadBots])

  React.useEffect(() => {
    chatAbortRef.current?.abort()
    const ac = new AbortController()
    chatAbortRef.current = ac
    const seq = ++chatReqSeqRef.current
    onResetForBotSwitch()
    if (!activeBotId) {
      setThread(null)
      setMessages([])
      setLiveActivity(null)
      return () => ac.abort()
    }
    void Promise.all([
      loadChat(activeBotId, { signal: ac.signal }),
      onLoadDeliverables(activeBotId, { signal: ac.signal }),
    ]).then(() => {
      if (seq !== chatReqSeqRef.current) return
    })
    return () => {
      ac.abort()
      if (deliverablePollTimerRef.current !== null) {
        window.clearTimeout(deliverablePollTimerRef.current)
        deliverablePollTimerRef.current = null
      }
      lastDeliverablePollAtRef.current = 0
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBotId, loadChat])

  React.useEffect(() => {
    const THROTTLE_MS = 3500
    const scheduleRefresh = (botId: string) => {
      const elapsed = Date.now() - lastDeliverablePollAtRef.current
      if (elapsed >= THROTTLE_MS) {
        lastDeliverablePollAtRef.current = Date.now()
        void onLoadDeliverables(botId, { silent: true })
        return
      }
      if (deliverablePollTimerRef.current !== null) return
      deliverablePollTimerRef.current = window.setTimeout(() => {
        deliverablePollTimerRef.current = null
        if (activeBotIdRef.current !== botId) return
        lastDeliverablePollAtRef.current = Date.now()
        void onLoadDeliverables(botId, { silent: true })
      }, THROTTLE_MS - elapsed)
    }
    const unsub = consoleRealtime.subscribe((msg) => {
      if (msg.type === "taskbot-update") {
        void loadBots()
        const targetId = activeBotIdRef.current
        if (!targetId) return
        if (msg.payload.botId && msg.payload.botId !== targetId) return
        void loadChat(targetId, { silent: true })
        scheduleRefresh(targetId)
      }
    })
    const unsubNode = subscribeRemoteNodeSelection(() => {
      chatAbortRef.current?.abort()
      void loadBots()
      if (activeBotIdRef.current) void loadChat(activeBotIdRef.current, { silent: true })
    })
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void loadBots()
        if (activeBotIdRef.current) void loadChat(activeBotIdRef.current, { silent: true })
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      unsub()
      unsubNode()
      document.removeEventListener("visibilitychange", onVisibility)
      if (deliverablePollTimerRef.current !== null) {
        window.clearTimeout(deliverablePollTimerRef.current)
        deliverablePollTimerRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadBots, loadChat])

  React.useEffect(() => {
    const wasRunning = prevRunningRef.current
    prevRunningRef.current = running
    if (wasRunning && !running && activeBotId) {
      void onLoadDeliverables(activeBotId, { silent: true })
      onLedgerDirty?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, activeBotId])

  React.useEffect(() => {
    if (!running || !activeBotId) return
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return
      void loadChat(activeBotId, { silent: true })
    }, 2500)
    return () => window.clearInterval(timer)
  }, [running, activeBotId, loadChat])

  return {
    bots,
    setBots,
    botsLoaded,
    activeBotId,
    setActiveBotId,
    activeBotIdRef,
    thread,
    setThread,
    liveActivity,
    setLiveActivity,
    chatLoading,
    messages,
    setMessages,
    running,
    loadChat,
  }
}
