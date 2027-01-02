import * as React from "react"
import { toast } from "@/components/ui/toast"
import {
  useRequestEpoch,
  type RequestEpochController,
} from "./use-request-epoch"
import { gatewayApi, type BotGroupMessage } from "@/lib/gateway-api"
import { joinedWindows } from "@/lib/botgroup-demand"
import { resolveHasMoreAfterAroundSeq } from "@/lib/botgroup-message-jump"

type Options = {
  groupId: string
  latest: React.MutableRefObject<number>
  rows: React.RefObject<BotGroupMessage[]>
  older: RequestEpochController
  silent: RequestEpochController
  resetOlder: () => void
  setRows: React.Dispatch<React.SetStateAction<BotGroupMessage[]>>
  setMore: React.Dispatch<React.SetStateAction<boolean>>
  merge: (a: BotGroupMessage[], b: BotGroupMessage[]) => BotGroupMessage[]
  sync: () => void
  suspend: () => void
}

export function useBotGroupHistory(options: Options) {
  const { groupId, latest: latestRef, rows, older, silent, setRows, setMore, merge } =
    options
  const newer = useRequestEpoch()
  const mode = React.useRef<"live" | "detached">("live")
  const [detached, setDetached] = React.useState(false)
  const [unread, setUnread] = React.useState(0)
  const [loading, setLoading] = React.useState(false)
  const reset = React.useCallback(() => {
    newer.cancel()
    mode.current = "live"
    setDetached(false)
    setUnread(0)
    setLoading(false)
  }, [newer])
  React.useLayoutEffect(reset, [groupId, reset])

  function cancelPages() {
    older.cancel()
    newer.cancel()
    silent.cancel()
    options.resetOlder()
    setLoading(false)
  }

  function mergePage(
    page: BotGroupMessage[],
    more?: boolean,
    hasNewer?: boolean,
    tip = 0
  ) {
    cancelPages()
    options.suspend()
    const current = rows.current
    const joined = joinedWindows(current, page)
    const tail = page[page.length - 1]!.seq
    const wasLive = mode.current === "live"
    const keepLive = joined && wasLive
    const history =
      !keepLive && (tail < Math.max(latestRef.current, tip) || hasNewer === true)
    setRows((prev) => (joined ? merge(prev, page) : page))
    setMore((prev) =>
      joined
        ? resolveHasMoreAfterAroundSeq(current[0]?.seq, page, more, prev)
        : !!more
    )
    if (history) {
      mode.current = "detached"
      latestRef.current = Math.max(latestRef.current, tip)
      setDetached(true)
      if (wasLive) setUnread(0)
    } else {
      reset()
      latestRef.current = joined ? Math.max(latestRef.current, tail) : tail
      // 被取消的增量可能恰好包含新消息，按实际窗口尾部补拉。
      options.sync()
    }
  }

  async function loadNewer() {
    const afterSeq = rows.current.at(-1)?.seq
    if (!afterSeq || loading || mode.current !== "detached") return
    const req = newer.begin()
    setLoading(true)
    try {
      const page = await gatewayApi.getBotGroupTimeline(groupId, {
        afterSeq,
        limit: 50,
        signal: req.signal,
      })
      if (!req.isCurrent() || (page.group && page.group.id !== groupId)) return
      const tail = page.messages.at(-1)?.seq ?? afterSeq
      const tip = Math.max(latestRef.current, page.latestSeq ?? 0)
      if (tail <= afterSeq && (page.hasMoreNewer || tail < tip))
        throw new Error()
      options.suspend()
      setRows((prev) => merge(prev, page.messages))
      if (!page.hasMoreNewer && tail >= tip) {
        silent.cancel()
        latestRef.current = tail
        reset()
        options.sync()
      }
    } catch {
      if (req.isCurrent())
        toast.add({ type: "warning", title: "未能加载后续消息" })
    } finally {
      if (req.isCurrent()) setLoading(false)
    }
  }

  return {
    mode,
    detached,
    unread,
    setUnread,
    loading,
    reset,
    cancelPages,
    mergePage,
    loadNewer,
  }
}
