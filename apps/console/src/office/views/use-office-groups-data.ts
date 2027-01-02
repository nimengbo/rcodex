import * as React from "react"
import { consoleRealtime } from "@/lib/console-realtime"
import { mergeBotGroupMessagesBySeq } from "@/lib/botgroup-live-stream"
import {
  gatewayApi,
  type BotGroupMessage,
  type TaskBot,
} from "@/lib/gateway-api"
import {
  OFFICE_LAPTOP_MIN_VIEWPORT,
  readOfficePreviewPreference,
  writeOfficePreviewPreference,
} from "@/office/lib/office-layout-state"
import {
  fetchOfficeBotGroups,
  type OfficeBotGroupPublicItem,
  type OfficeTagCount,
} from "@/office/office-api"
import { isSameDeliverableSnapshot } from "@/office/office-handoff-types"
import {
  fetchOfficeDeliverables,
  type OfficeDeliverableItem,
} from "@/office/office-sprint2-api"

/**
 * 员工群列表、时间线、交付物与按需预览状态 Hook（PRD-34 Phase 1）。
 */
export function useOfficeGroupsData(opts: {
  initialGroupId?: string
  onPreviewOpenChange?: (open: boolean) => void
  onGroupSwitch?: () => void
}) {
  const { initialGroupId, onPreviewOpenChange, onGroupSwitch } = opts
  const [groups, setGroups] = React.useState<OfficeBotGroupPublicItem[]>([])
  const [bots, setBots] = React.useState<TaskBot[]>([])
  const [activeGroupId, setActiveGroupId] = React.useState(initialGroupId ?? "")
  const [messages, setMessages] = React.useState<BotGroupMessage[]>([])
  const [timelineLoading, setTimelineLoading] = React.useState(false)
  const [loading, setLoading] = React.useState(true)

  const [previewExpanded, setPreviewExpanded] = React.useState<boolean>(() =>
    typeof window !== "undefined" &&
    window.innerWidth >= OFFICE_LAPTOP_MIN_VIEWPORT &&
    readOfficePreviewPreference() === "expanded"
  )
  const [mobilePreviewOpen, setMobilePreviewOpen] = React.useState(false)

  const [activeDocId, setActiveDocId] = React.useState("")
  const [groupDeliverables, setGroupDeliverables] = React.useState<OfficeDeliverableItem[]>([])
  const [unreadDocIds, setUnreadDocIds] = React.useState<Set<string>>(() => new Set())
  const [newCollectedCount, setNewCollectedCount] = React.useState(0)
  const [availableTags, setAvailableTags] = React.useState<OfficeTagCount[]>([])
  const [deliverablesLoading, setDeliverablesLoading] = React.useState(false)

  const seenGroupDocsRef = React.useRef<Map<string, Set<string>>>(new Map())
  const groupAbortRef = React.useRef<AbortController | null>(null)
  const groupReqSeqRef = React.useRef(0)
  const latestMsgSeqRef = React.useRef(0)

  const activeGroup = React.useMemo(
    () => groups.find((g) => g.id === activeGroupId) ?? groups[0] ?? null,
    [groups, activeGroupId]
  )
  const activeGroupIdRef = React.useRef("")
  React.useLayoutEffect(() => { activeGroupIdRef.current = activeGroup?.id ?? "" })

  React.useEffect(() => {
    onPreviewOpenChange?.(previewExpanded)
  }, [previewExpanded, onPreviewOpenChange])

  React.useEffect(() => {
    if (initialGroupId) setActiveGroupId(initialGroupId)
  }, [initialGroupId])

  const expandPreview = React.useCallback((persist = false) => {
    setPreviewExpanded(true)
    if (persist) writeOfficePreviewPreference("expanded")
  }, [])

  const collapsePreview = React.useCallback((persist = false) => {
    setPreviewExpanded(false)
    setMobilePreviewOpen(false)
    if (persist) writeOfficePreviewPreference("collapsed")
  }, [])

  const loadDirectory = React.useCallback(async () => {
    setLoading(true)
    try {
      const [officeGroups, bRes] = await Promise.all([
        fetchOfficeBotGroups(),
        gatewayApi.listTaskBots().catch(() => ({ bots: [] as TaskBot[] })),
      ])
      const nextGroups = officeGroups ?? []
      setGroups(nextGroups)
      setBots(Array.isArray(bRes.bots) ? bRes.bots : [])
      setActiveGroupId((prev) =>
        prev && nextGroups.some((g) => g.id === prev) ? prev : (nextGroups[0]?.id ?? "")
      )
    } finally {
      setLoading(false)
    }
  }, [])

  const loadTimeline = React.useCallback(
    async (groupId: string, loadOpts?: { seq?: number; silent?: boolean }) => {
      if (!groupId) {
        latestMsgSeqRef.current = 0
        setMessages([])
        setTimelineLoading(false)
        return
      }
      const useIncremental = Boolean(loadOpts?.silent && latestMsgSeqRef.current > 0)
      if (!loadOpts?.silent) setTimelineLoading(true)
      try {
        const res = await gatewayApi.getBotGroupTimeline(
          groupId,
          useIncremental
            ? { afterSeq: latestMsgSeqRef.current, limit: 40 }
            : { limit: 40 }
        )
        if (activeGroupIdRef.current !== groupId) return
        if (loadOpts?.seq !== undefined && loadOpts.seq !== groupReqSeqRef.current) return
        const incomingChat = (res.messages ?? []).filter((m) => m.kind === "chat")
        const rawMessages = res.messages ?? []
        const tailSeq = rawMessages[rawMessages.length - 1]?.seq ?? 0
        const nextLatest = Math.max(res.latestSeq ?? 0, tailSeq)
        if (useIncremental) {
          if (tailSeq > latestMsgSeqRef.current) {
            latestMsgSeqRef.current = tailSeq
          }
          if (incomingChat.length > 0) {
            setMessages((prev) => mergeBotGroupMessagesBySeq(prev, incomingChat))
          }
        } else {
          latestMsgSeqRef.current = nextLatest
          setMessages(incomingChat)
        }
      } catch {
        if (activeGroupIdRef.current !== groupId) return
        if (loadOpts?.seq !== undefined && loadOpts.seq !== groupReqSeqRef.current) return
        if (!useIncremental) {
          latestMsgSeqRef.current = 0
          setMessages([])
        }
      } finally {
        if (
          !loadOpts?.silent &&
          activeGroupIdRef.current === groupId &&
          (loadOpts?.seq === undefined || loadOpts.seq === groupReqSeqRef.current)
        ) {
          setTimelineLoading(false)
        }
      }
    },
    []
  )

  const loadGroupDeliverables = React.useCallback(
    async (groupId: string, loadOpts?: { silent?: boolean; signal?: AbortSignal; seq?: number }) => {
      if (!groupId) {
        setGroupDeliverables([])
        return
      }
      if (!loadOpts?.silent) setDeliverablesLoading(true)
      try {
        const page = await fetchOfficeDeliverables({
          groupId,
          page: 1,
          pageSize: 20,
          signal: loadOpts?.signal,
        })
        if (loadOpts?.signal?.aborted || activeGroupIdRef.current !== groupId) return
        if (loadOpts?.seq !== undefined && loadOpts.seq !== groupReqSeqRef.current) return
        const items = page?.items ?? []
        setGroupDeliverables((prev) => (isSameDeliverableSnapshot(prev, items) ? prev : items))
        if (page?.availableTags) setAvailableTags(page.availableTags)

        const prevSeen = seenGroupDocsRef.current.get(groupId)
        const nextSeen = new Set(items.map((i) => i.artifactId))
        seenGroupDocsRef.current.set(groupId, nextSeen)

        if (!prevSeen || prevSeen.size === 0) {
          setActiveDocId(items[0]?.artifactId ?? "")
          setUnreadDocIds(new Set())
          setNewCollectedCount(0)
        } else {
          const newlyAdded = items.filter((i) => !prevSeen.has(i.artifactId))
          if (newlyAdded.length > 0) {
            // Click-to-Open 平静防抢屏：一律不自动弹开右侧预览，仅标「新」与顶栏 +N 微点
            setUnreadDocIds((prev) => {
              const next = new Set(prev)
              for (const n of newlyAdded) next.add(n.artifactId)
              return next
            })
            setNewCollectedCount((c) => c + newlyAdded.length)
          }
          setActiveDocId((prev) =>
            prev && items.some((i) => i.artifactId === prev) ? prev : (items[0]?.artifactId ?? "")
          )
        }
      } finally {
        if (
          !loadOpts?.silent &&
          !loadOpts?.signal?.aborted &&
          activeGroupIdRef.current === groupId &&
          (loadOpts?.seq === undefined || loadOpts.seq === groupReqSeqRef.current)
        ) {
          setDeliverablesLoading(false)
        }
      }
    },
    []
  )

  React.useEffect(() => {
    void loadDirectory()
  }, [loadDirectory])

  React.useEffect(() => {
    groupAbortRef.current?.abort()
    const ac = new AbortController()
    groupAbortRef.current = ac
    const seq = ++groupReqSeqRef.current
    const keepExpanded =
      typeof window !== "undefined" &&
      window.innerWidth >= OFFICE_LAPTOP_MIN_VIEWPORT &&
      readOfficePreviewPreference() === "expanded"
    setPreviewExpanded(keepExpanded)
    setMobilePreviewOpen(false)
    onGroupSwitch?.()
    latestMsgSeqRef.current = 0
    if (!activeGroup?.id) {
      setMessages([])
      setGroupDeliverables([])
      return () => ac.abort()
    }
    void loadTimeline(activeGroup.id, { seq })
    void loadGroupDeliverables(activeGroup.id, { signal: ac.signal, seq })
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroup?.id, loadTimeline, loadGroupDeliverables])

  React.useEffect(() => {
    if (!activeGroup?.id) return
    const targetId = activeGroup.id
    return consoleRealtime.subscribe((msg) => {
      if (msg.type !== "botgroup-update") return
      const updatedId = typeof msg.payload.groupId === "string" ? msg.payload.groupId : ""
      if (!updatedId || updatedId === targetId) {
        void loadTimeline(targetId, { silent: true })
        void loadGroupDeliverables(targetId, { silent: true })
      }
    })
  }, [activeGroup?.id, loadTimeline, loadGroupDeliverables])

  return {
    groups,
    setGroups,
    bots,
    activeGroupId,
    setActiveGroupId,
    activeGroup,
    messages,
    setMessages,
    timelineLoading,
    loading,
    previewExpanded,
    mobilePreviewOpen,
    setMobilePreviewOpen,
    expandPreview,
    collapsePreview,
    activeDocId,
    setActiveDocId,
    groupDeliverables,
    setGroupDeliverables,
    unreadDocIds,
    setUnreadDocIds,
    newCollectedCount,
    setNewCollectedCount,
    availableTags,
    setAvailableTags,
    deliverablesLoading,
    loadDirectory,
    loadGroupDeliverables,
  }
}
