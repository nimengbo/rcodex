import * as React from "react"
import { consoleRealtime } from "@/lib/console-realtime"
import type { BoardVersion } from "@/lib/gateway-api"

/** 复用 Console 的连接。合并同一轮 WS/SSE，后台不启动定时器。 */
export function useBoardSignals(
  active: boolean,
  refresh: (realtime: boolean) => void,
  groupId?: string,
  noteVersion?: (version: BoardVersion) => void,
  signal = 0
) {
  const schedule = React.useRef<(() => void) | null>(null)
  React.useEffect(() => {
    if (!active) return
    let poll: number | undefined
    let debounce: number | undefined
    let online = false
    const stop = () => {
      window.clearInterval(poll)
      window.clearTimeout(debounce)
      debounce = undefined
    }
    const start = () => {
      window.clearInterval(poll)
      if (!document.hidden)
        poll = window.setInterval(
          () => refresh(false),
          online ? 30_000 : 10_000
        )
    }
    const enqueue = () => {
      if (document.hidden || debounce !== undefined) return
      debounce = window.setTimeout(() => {
        debounce = undefined
        refresh(true)
      }, 250)
    }
    schedule.current = enqueue
    const fromGroupStream = (event: Event) => {
      const detail = (event as CustomEvent<BoardVersion & { groupId?: string }>)
        .detail
      if (groupId && groupId !== detail.groupId) return
      noteVersion?.(detail)
      enqueue()
    }
    window.addEventListener("rcodex:task-board-changed", fromGroupStream)
    const unsubscribe = consoleRealtime.subscribe((msg) => {
      if (msg.type !== "botgroup-update") return
      const evt = msg.payload
      if (groupId && evt.groupId && evt.groupId !== groupId) return
      if (
        evt.reason &&
        !["task_board_changed", "task-status", "live", "ask_updated"].includes(
          evt.reason
        )
      )
        return
      noteVersion?.(evt)
      enqueue()
    })
    const off = consoleRealtime.subscribeStatus((status) => {
      online = status === "connected"
      start()
    })
    const focus = () => {
      if (!document.hidden) refresh(false)
    }
    const visibility = () => {
      stop()
      start()
      if (!document.hidden) refresh(true)
    }
    window.addEventListener("focus", focus)
    document.addEventListener("visibilitychange", visibility)
    return () => {
      schedule.current = null
      stop()
      off()
      unsubscribe()
      window.removeEventListener("rcodex:task-board-changed", fromGroupStream)
      window.removeEventListener("focus", focus)
      document.removeEventListener("visibilitychange", visibility)
    }
  }, [active, groupId, noteVersion, refresh])

  React.useEffect(() => {
    if (signal) schedule.current?.()
  }, [signal])
}
