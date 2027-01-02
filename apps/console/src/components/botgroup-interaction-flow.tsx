import * as React from "react"
import { createPortal } from "react-dom"
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CrosshairIcon,
  LayersIcon,
  Loader2Icon,
  Maximize2Icon,
  Minimize2Icon,
  PanelTopCloseIcon,
  SkipForwardIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { AccountUserAvatar } from "@/components/account-user-avatar"
import { BotAvatar } from "@/components/bot-avatar"
import { useLiveTickNow } from "@/components/live-elapsed-text"
import { useAccountProfile } from "@/lib/account-profile-state"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { TrailSegmented } from "@/components/ui/trail-segmented"
import {
  buildInteractionFlowRounds,
  collectInteractionFlowRelatedPath,
  computeInteractionFlowLayout,
  FLOW_LAYOUT_METRICS,
  type InteractionFlowNode,
  type InteractionFlowNodeStatus,
  type InteractionFlowRound,
} from "@/lib/botgroup-interaction-flow"
import type {
  BotGroupLiveActivity,
  BotGroupMember,
  BotGroupMessage,
} from "@/lib/gateway-api"

const STATUS_STYLES = {
  queued: {
    label: "排队",
    marker: "bg-muted-foreground/65",
    pill: "bg-[var(--surface-well)]",
    text: "text-muted-foreground",
  },
  running: {
    label: "进行中",
    marker: "bg-info",
    pill: "border-info-border bg-info-soft",
    text: "text-info-foreground",
  },
  completed: {
    label: "已完成",
    marker: "bg-success",
    pill: "border-success/30 bg-success/10",
    text: "text-success",
  },
  waiting: {
    label: "待拍板",
    marker: "border border-warning bg-warning/20",
    pill: "bg-[var(--warning-soft)]",
    text: "text-warning-foreground",
  },
  skipped: { label: "跳过", marker: "bg-muted-foreground", pill: "bg-[var(--surface-well)]", text: "text-muted-foreground" },
} satisfies Record<InteractionFlowNodeStatus, { label: string; marker: string; pill: string; text: string }>

function getRoundStatus(round: InteractionFlowRound): InteractionFlowNodeStatus {
  return round.badgeState === "done" ? "completed" : round.badgeState
}

function getRoundSummary(round: InteractionFlowRound): string {
  const { totalSteps, runningCount, queuedCount, badgeState } = round
  switch (badgeState) {
    case "running":
      return `共 ${totalSteps} 步 · ${runningCount} 进行中`
    case "queued":
      return `共 ${totalSteps} 步 · ${queuedCount} 排队`
    case "waiting":
      return `共 ${totalSteps} 步 · 待拍板`
    case "done":
      return `共 ${totalSteps} 步 · 已完成`
  }
}

function StatusIcon({ status }: { status: InteractionFlowNodeStatus }) {
  switch (status) {
    case "running":
      return <Loader2Icon className="size-3 shrink-0 animate-spin" />
    case "completed":
      return <CheckCircle2Icon className="size-3 shrink-0" />
    case "waiting":
      return <AlertCircleIcon className="size-3 shrink-0" />
    case "skipped":
      return <SkipForwardIcon className="size-3 shrink-0" />
    default:
      return <ClockIcon className="size-3 shrink-0" />
  }
}

function getStatusPillClasses(status: InteractionFlowNodeStatus): string {
  const { pill, text } = STATUS_STYLES[status]
  return `${pill} ${text}`
}

function getCardStatusClasses(
  status: InteractionFlowNodeStatus,
  kind: InteractionFlowNode["kind"]
): string {
  if (kind === "root") {
    return "bg-[var(--surface-l2)] shadow-[var(--rc-elev-l2)] hover:shadow-[var(--rc-elev-l2-hover)]"
  }
  if (kind === "decision") {
    return "bg-[var(--surface-l3)] shadow-[var(--rc-elev-l3)]"
  }
  if (kind === "folded" && status === "completed") {
    return "bg-[var(--surface-well)] shadow-[var(--rc-elev-well)] opacity-85"
  }
  switch (status) {
    case "running":
      return "bg-[color-mix(in_srgb,var(--info)_7%,var(--surface-l2))] shadow-[var(--rc-elev-l3)]"
    case "queued":
      return "bg-[var(--surface-well)] text-muted-foreground shadow-[var(--rc-elev-well)] opacity-80"
    case "waiting":
      return "bg-[var(--warning-soft)] shadow-[var(--rc-elev-l2)]"
    case "skipped":
      return "bg-[var(--surface-well)] shadow-[var(--rc-elev-well)] opacity-75"
    default:
      return "bg-[var(--surface-l2)] shadow-[var(--rc-elev-l2)] hover:shadow-[var(--rc-elev-l2-hover)]"
  }
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  })

  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    const onChange = () => setReduced(mq.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])

  return reduced
}

export function BotGroupInteractionFlowTrigger({
  open,
  receiving,
  liveActivities,
  onToggle,
  buttonRef,
}: {
  open: boolean
  receiving: boolean
  liveActivities: BotGroupLiveActivity[]
  onToggle: () => void
  buttonRef?: React.RefObject<HTMLButtonElement | null>
}) {
  const liveCount = liveActivities.length
  const hasWaitingApproval = liveActivities.some((act) => act.status === "waiting_approval")

  return (
    <Button
      ref={buttonRef}
      type="button"
      variant={open ? "secondary" : "ghost"}
      size="sm"
      aria-expanded={open}
      aria-controls="rc-botgroup-interaction-flow-panel"
      onClick={onToggle}
      title={open ? "收起交互流看板" : "查看最近协作交互流"}
      className={cn(
        "h-8 gap-1.5 rounded-full transition-[color,background-color,box-shadow,transform] duration-[var(--rc-motion-micro)] motion-reduce:transition-none",
        open && "ring-1 ring-primary/30",
        receiving && "rc-flow-pill-receiving"
      )}
    >
      <WorkflowIcon className="size-3.5" />
      <span>{liveCount > 0 && !open ? `交互流 · ${liveCount}` : "交互流"}</span>
      {liveCount > 0 && (
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 rounded-full",
            hasWaitingApproval ? "animate-pulse bg-warning" : "animate-pulse bg-info"
          )}
        />
      )}
    </Button>
  )
}

interface FloatingCardState {
  node: InteractionFlowNode
  rect: DOMRect
  locked: boolean
}

function clampPopoverPosition(rect: DOMRect, width: number, height: number) {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280
  const vh = typeof window !== "undefined" ? window.innerHeight : 800
  let left = rect.left + rect.width / 2 - width / 2
  left = Math.max(12, Math.min(vw - width - 12, left))
  let top = rect.bottom + 8
  if (top + height > vh - 12) {
    top = Math.max(12, rect.top - height - 8)
  }
  return { left, top }
}

export function BotGroupInteractionFlowPanel({
  open,
  groupId,
  messages,
  members,
  liveActivities,
  nowMs: externalNowMs,
  loadingInitial,
  triggerRef,
  onClose,
  onCollapseFinished,
  onJumpToMessage,
  onSelectLiveDetail,
}: {
  open: boolean
  groupId: string
  messages: BotGroupMessage[]
  members: BotGroupMember[]
  liveActivities: BotGroupLiveActivity[]
  nowMs?: number
  loadingInitial: boolean
  triggerRef?: React.RefObject<HTMLButtonElement | null>
  onClose: () => void
  onCollapseFinished?: () => void
  onJumpToMessage: (seq: number) => void
  onSelectLiveDetail: (botId: string) => void
}) {
  const internalNowMs = useLiveTickNow(
    open && liveActivities.length > 0 && externalNowMs === undefined
  )
  const nowMs = externalNowMs ?? internalNowMs
  const reducedMotion = usePrefersReducedMotion()
  const { displayName: accountDisplayName } = useAccountProfile()
  const panelRef = React.useRef<HTMLDivElement | null>(null)
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const popoverRef = React.useRef<HTMLDivElement | null>(null)
  const hoverTimerRef = React.useRef<number | null>(null)
  const collapseTimerRef = React.useRef<number | null>(null)
  const closingSpeedRef = React.useRef<"normal" | "fast">("normal")
  const nodeButtonRefs = React.useRef(new Map<string, HTMLButtonElement>())

  // 渲染生命周期：支持开启生长与从右至左收尾折叠后卸载
  const [rendered, setRendered] = React.useState(open)
  const renderedRef = React.useRef(rendered)
  React.useLayoutEffect(() => {
    renderedRef.current = rendered
  })
  const [phase, setPhase] = React.useState<"idle" | "open" | "closing">(open ? "open" : "idle")
  const [collapsing, setCollapsing] = React.useState(false)

  const rounds = React.useMemo(
    () =>
      buildInteractionFlowRounds({
        messages,
        members,
        liveActivities,
        nowMs,
        adminDisplayName: accountDisplayName,
      }),
    [messages, members, liveActivities, nowMs, accountDisplayName]
  )

  const [selectedRoundId, setSelectedRoundId] = React.useState<string>("")
  const [hoveredNodeId, setHoveredNodeId] = React.useState<string | null>(null)
  const [floatingCard, setFloatingCard] = React.useState<FloatingCardState | null>(null)
  const [fitZoom, setFitZoom] = React.useState(false)
  const [zoomScale, setZoomScale] = React.useState(1)
  const [scrollState, setScrollState] = React.useState({
    canLeft: false,
    canRight: false,
    overflows: false,
  })
  const [hasUnreadLatest, setHasUnreadLatest] = React.useState(false)
  const prevLatestSignatureRef = React.useRef<string>("")
  const dragPanRef = React.useRef<{
    active: boolean
    startX: number
    startY: number
    scrollLeft: number
    scrollTop: number
    moved: boolean
  } | null>(null)

  // 增量入场追踪：同一轮次内新增节点/连线只播放单步进入，禁止整树重播
  // 切换群时重置面板局部状态
  React.useEffect(() => {
    setSelectedRoundId("")
    setHoveredNodeId(null)
    setFloatingCard(null)
    setFitZoom(false)
    setZoomScale(1)
    setHasUnreadLatest(false)
  }, [groupId])

  const activeRound: InteractionFlowRound | undefined = React.useMemo(() => {
    if (rounds.length === 0) return undefined
    return rounds.find((r) => r.id === selectedRoundId) ?? rounds[0]
  }, [rounds, selectedRoundId])

  const layout = React.useMemo(
    () =>
      activeRound
        ? computeInteractionFlowLayout(activeRound)
        : computeInteractionFlowLayout({
            id: "empty",
            rootSeq: 0,
            isLatest: true,
            tabLabel: "",
            title: "",
            badgeState: "done",
            runningCount: 0,
            queuedCount: 0,
            waitingCount: 0,
            completedCount: 0,
            totalSteps: 0,
            rawNodeCount: 0,
            foldedCount: 0,
            durationLabel: "",
            nodes: [],
            edges: [],
            colTitles: [],
          }),
    [activeRound]
  )

  // 检测用户在浏览历史轮次时，最新一轮是否有新进展
  const latestRound = rounds[0]
  const latestSignature = latestRound
    ? `${latestRound.id}:${latestRound.nodes.map((n) => `${n.id}-${n.status}-${n.seq ?? ""}`).join(",")}`
    : ""
  React.useEffect(() => {
    if (!latestSignature) return
    if (
      prevLatestSignatureRef.current &&
      prevLatestSignatureRef.current !== latestSignature &&
      activeRound &&
      !activeRound.isLatest
    ) {
      setHasUnreadLatest(true)
    }
    prevLatestSignatureRef.current = latestSignature
  }, [latestSignature, activeRound])

  React.useEffect(() => {
    if (activeRound?.isLatest) {
      setHasUnreadLatest(false)
    }
  }, [activeRound?.isLatest])

  // 同步 open prop 与展开/收尾动画生命周期
  React.useEffect(() => {
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current)
      collapseTimerRef.current = null
    }
    if (open) {
      setRendered(true)
      setCollapsing(false)
      setPhase("idle")
      const raf = window.requestAnimationFrame(() => {
        setPhase("open")
      })
      return () => window.cancelAnimationFrame(raf)
    }
    if (renderedRef.current) {
      setHoveredNodeId(null)
      setFloatingCard(null)
      setCollapsing(true)
      setPhase("closing")
      const waitMs = reducedMotion
        ? 80
        : closingSpeedRef.current === "fast"
          ? 180
          : 240
      closingSpeedRef.current = "normal"
      collapseTimerRef.current = window.setTimeout(() => {
        setRendered(false)
        setCollapsing(false)
        setPhase("idle")
        onCollapseFinished?.()
      }, waitMs)
    }
    return undefined
  }, [open, reducedMotion, onCollapseFinished])

  React.useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current)
      if (collapseTimerRef.current !== null) window.clearTimeout(collapseTimerRef.current)
    }
  }, [])

  const startClosing = React.useCallback(
    (fast = false, afterClose?: () => void) => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current)
        hoverTimerRef.current = null
      }
      setHoveredNodeId(null)
      setFloatingCard(null)
      closingSpeedRef.current = fast ? "fast" : "normal"
      onClose()
      if (afterClose) {
        afterClose()
      }
    },
    [onClose, setFloatingCard]
  )

  // 更新横向滚动溢出态与自动缩放比例
  const syncViewportOverflow = React.useCallback(() => {
    const vp = viewportRef.current
    if (!vp) return
    const scaledWidth = layout.width * zoomScale
    const overflows = scaledWidth > vp.clientWidth + 4
    const canLeft = vp.scrollLeft > 8
    const canRight = vp.scrollLeft + vp.clientWidth < scaledWidth - 8
    setScrollState({ canLeft, canRight, overflows })
  }, [layout.width, zoomScale])

  React.useEffect(() => {
    const vp = viewportRef.current
    if (!vp || !rendered) return
    if (fitZoom && layout.width > vp.clientWidth) {
      const ratio = Math.max(0.55, Math.min(1, (vp.clientWidth - 16) / layout.width))
      setZoomScale(ratio)
    } else if (!fitZoom && zoomScale !== 1) {
      setZoomScale(1)
    }
  }, [fitZoom, layout.width, rendered, zoomScale])

  React.useEffect(() => {
    if (!rendered) return
    const raf = window.requestAnimationFrame(() => {
      syncViewportOverflow()
    })
    return () => window.cancelAnimationFrame(raf)
  }, [rendered, layout.width, zoomScale, syncViewportOverflow, activeRound?.id])

  // 打开最新轮且树宽溢出时，默认自动滚动对齐最右侧活跃/收口列
  const autoAlignedRoundKeyRef = React.useRef<string>("")
  React.useEffect(() => {
    if (!open || !rendered || !activeRound || fitZoom) return
    const alignKey = `${groupId}:${activeRound.id}`
    if (autoAlignedRoundKeyRef.current === alignKey) return
    autoAlignedRoundKeyRef.current = alignKey

    const raf = window.requestAnimationFrame(() => {
      const vp = viewportRef.current
      if (!vp) return
      if (layout.width > vp.clientWidth + 8) {
        vp.scrollTo({
          left: Math.max(0, layout.width - vp.clientWidth + 12),
          behavior: "auto",
        })
      } else {
        vp.scrollLeft = 0
      }
      syncViewportOverflow()
    })
    return () => window.cancelAnimationFrame(raf)
  }, [open, rendered, groupId, activeRound, fitZoom, layout.width, syncViewportOverflow])

  React.useEffect(() => {
    if (!open) {
      autoAlignedRoundKeyRef.current = ""
    }
  }, [open])

  // Esc 分级关闭 + 外部点击自动收尾
  React.useEffect(() => {
    if (!open) return
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault()
        if (floatingCard?.locked) {
          setFloatingCard(null)
          return
        }
        startClosing(false)
        window.requestAnimationFrame(() => {
          triggerRef?.current?.focus()
        })
      }
    }
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null
      if (!target) return
      if (panelRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      if (triggerRef?.current?.contains(target)) return
      if (floatingCard?.locked) {
        setFloatingCard(null)
        return
      }
      startClosing(false)
    }
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("pointerdown", onPointerDown)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("pointerdown", onPointerDown)
    }
  }, [open, floatingCard?.locked, startClosing, triggerRef])

  // 当轮次切换或面板重新打开时重置已见过集合，仅同一轮实时追加走增量入场
  const graphScopeKey = `${groupId}:${activeRound?.id ?? ""}:${open ? "1" : "0"}`
  // 在图结构变化时保存增量，避免普通重绘中断正在播放的入场动画。
  const [seen, setSeen] = React.useState(() => ({
    scope: "", nodes: new Set<string>(), edges: new Set<string>(),
    freshNodes: new Set<string>(), freshEdges: new Set<string>(),
  }))
  const graph = React.useMemo(() => ({
    nodes: new Set(activeRound?.nodes.map(n => n.id)),
    edges: new Set(activeRound?.edges.map(e => e.id)),
  }), [activeRound])
  if (seen.scope !== graphScopeKey ||
      graph.nodes.size !== seen.nodes.size || graph.edges.size !== seen.edges.size ||
      Array.from(graph.nodes).some(id => !seen.nodes.has(id)) ||
      Array.from(graph.edges).some(id => !seen.edges.has(id))) {
    const changed = seen.scope !== graphScopeKey
    setSeen({
      scope: graphScopeKey, ...graph,
      freshNodes: new Set(Array.from(graph.nodes).filter(id => changed || !seen.nodes.has(id))),
      freshEdges: new Set(Array.from(graph.edges).filter(id => changed || !seen.edges.has(id))),
    })
  }
  const { freshNodes: freshNodeSet, freshEdges: freshEdgeSet } = seen

  const focusNodeId = floatingCard?.locked ? floatingCard.node.id : hoveredNodeId
  const focusBotId = React.useMemo(() => {
    if (!focusNodeId || !activeRound) return undefined
    return activeRound.nodes.find((n) => n.id === focusNodeId)?.botId
  }, [focusNodeId, activeRound])

  const relatedPath = React.useMemo(() => {
    if (!focusNodeId || !activeRound) return null
    return collectInteractionFlowRelatedPath(activeRound.edges, focusNodeId)
  }, [focusNodeId, activeRound])

  const handleNodeMouseEnter = (node: InteractionFlowNode, el: HTMLButtonElement) => {
    setHoveredNodeId(node.id)
    if (floatingCard?.locked) return
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
    }
    const rect = el.getBoundingClientRect()
    hoverTimerRef.current = window.setTimeout(() => {
      setFloatingCard({ node, rect, locked: false })
    }, 180)
  }

  const handleNodeMouseLeave = () => {
    setHoveredNodeId(null)
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    setFloatingCard((prev) => (prev && !prev.locked ? null : prev))
  }

  const handleNodeClick = (node: InteractionFlowNode, el: HTMLButtonElement) => {
    if (dragPanRef.current?.moved) return
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    const rect = el.getBoundingClientRect()
    setFloatingCard((prev) =>
      prev?.locked && prev.node.id === node.id ? null : { node, rect, locked: true }
    )
  }

  const handleFastLocate = (node: InteractionFlowNode) => {
    if (node.seq != null) {
      const targetSeq = node.seq
      startClosing(true, () => onJumpToMessage(targetSeq))
      return
    }
    if (node.isVirtual && node.botId) {
      onSelectLiveDetail(node.botId)
      return
    }
    if (node.dispatchSeq != null) {
      const targetSeq = node.dispatchSeq
      startClosing(true, () => onJumpToMessage(targetSeq))
    }
  }

  const handleNodeKeyDown = (
    ev: React.KeyboardEvent<HTMLButtonElement>,
    node: InteractionFlowNode
  ) => {
    if (!activeRound) return
    if (ev.key === " ") {
      ev.preventDefault()
      handleFastLocate(node)
      return
    }
    if (ev.key === "Enter") {
      ev.preventDefault()
      handleNodeClick(node, ev.currentTarget)
      return
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(ev.key)) return
    ev.preventDefault()

    const sameColNodes = activeRound.nodes.filter((n) => n.col === node.col)
    if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
      const idx = sameColNodes.findIndex((n) => n.id === node.id)
      const nextIdx =
        ev.key === "ArrowDown"
          ? Math.min(sameColNodes.length - 1, idx + 1)
          : Math.max(0, idx - 1)
      const nextNode = sameColNodes[nextIdx]
      if (nextNode) nodeButtonRefs.current.get(nextNode.id)?.focus()
      return
    }

    const targetCol = ev.key === "ArrowRight" ? node.col + 1 : node.col - 1
    const candidates = activeRound.nodes.filter((n) => n.col === targetCol)
    if (candidates.length === 0) return
    const curPos = layout.positions.get(node.id)
    let best = candidates[0]!
    if (curPos) {
      let bestDist = Number.POSITIVE_INFINITY
      for (const cand of candidates) {
        const candPos = layout.positions.get(cand.id)
        const dist = candPos ? Math.abs(candPos.y - curPos.y) : 0
        if (dist < bestDist) {
          bestDist = dist
          best = cand
        }
      }
    }
    nodeButtonRefs.current.get(best.id)?.focus()
  }

  const handleViewportWheel = (ev: React.WheelEvent<HTMLDivElement>) => {
    const vp = viewportRef.current
    if (!vp) return
    if (ev.shiftKey && Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
      ev.preventDefault()
      vp.scrollLeft += ev.deltaY
    }
  }

  const handleViewportPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (ev.button !== 0) return
    const target = ev.target as HTMLElement | null
    if (target?.closest("button")) return
    const vp = viewportRef.current
    if (!vp) return
    dragPanRef.current = {
      active: true,
      startX: ev.clientX,
      startY: ev.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
      moved: false,
    }
  }

  const handleViewportPointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragPanRef.current
    const vp = viewportRef.current
    if (!drag || !drag.active || !vp) return
    const dx = ev.clientX - drag.startX
    const dy = ev.clientY - drag.startY
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      drag.moved = true
    }
    vp.scrollLeft = drag.scrollLeft - dx
    vp.scrollTop = drag.scrollTop - dy
  }

  const handleViewportPointerUp = () => {
    if (dragPanRef.current) {
      const moved = dragPanRef.current.moved
      dragPanRef.current.active = false
      if (moved) {
        window.setTimeout(() => {
          if (dragPanRef.current) dragPanRef.current.moved = false
        }, 50)
      }
    }
  }

  if (!rendered) return null

  const canvasHeightPx = loadingInitial
    ? 176
    : !activeRound || activeRound.nodes.length === 0
      ? 160
      : Math.min(344, Math.max(182, Math.round(layout.height * zoomScale)))

  const popoverPos = floatingCard
    ? clampPopoverPosition(floatingCard.rect, 296, floatingCard.locked ? 236 : 168)
    : null

  return (
    <>
      <div
        id="rc-botgroup-interaction-flow-panel"
        ref={panelRef}
        role="region"
        aria-label="协作群成员交互流看板"
        data-open={open ? "true" : "false"}
        data-collapsing={collapsing ? "true" : "false"}
        className="rc-flow-overlay pointer-events-none absolute inset-x-3 top-2 z-20"
      >
        <div className="min-h-0 overflow-hidden">
          <div className="pointer-events-auto flex max-h-[58vh] flex-col overflow-hidden rounded-[var(--radius-xl)] bg-[var(--surface-l4)] shadow-[var(--rc-elev-l4)]">
            {/* 顶部控制栏：最近 5 轮切换 + 概览 + 视口控制 + 收尾 */}
            <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 bg-[var(--surface-l1)]/80 px-3 py-1.5">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                {rounds.length > 0 ? (
                  <TrailSegmented<string>
                    aria-label="最近协作轮次"
                    layoutId="botgroup-interaction-round"
                    size="xs"
                    className="flex-wrap"
                    value={activeRound?.id ?? ""}
                    onValueChange={(nextId) => {
                      setFloatingCard(null)
                      setHoveredNodeId(null)
                      setSelectedRoundId(nextId)
                    }}
                    options={rounds.map((round) => {
                      const active = round.id === activeRound?.id
                      const showUnreadPulse = round.isLatest && !active && hasUnreadLatest
                      return {
                        value: round.id,
                        label: (
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                STATUS_STYLES[getRoundStatus(round)].marker,
                                showUnreadPulse && "animate-ping motion-reduce:animate-none"
                              )}
                            />
                            <span className="max-w-[118px] truncate">{round.tabLabel}</span>
                          </span>
                        ),
                      }
                    })}
                  />
                ) : (
                  <span className="text-xs font-medium text-muted-foreground">交互流</span>
                )}

                {activeRound && (
                  <span className={cn(
                    "hidden truncate text-xs tabular-nums md:inline",
                    STATUS_STYLES[getRoundStatus(activeRound)].text
                  )}>
                    {getRoundSummary(activeRound)}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {activeRound && (scrollState.overflows || fitZoom) && (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant={fitZoom ? "secondary" : "ghost"}
                      onClick={() => setFitZoom((prev) => !prev)}
                      title={fitZoom ? "还原比例" : "适应画布"}
                      className="gap-1 text-xs"
                    >
                      {fitZoom ? (
                        <Maximize2Icon className="size-3" />
                      ) : (
                        <Minimize2Icon className="size-3" />
                      )}
                      <span>{fitZoom ? "还原比例" : "适应画布"}</span>
                    </Button>
                    {!fitZoom && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          const vp = viewportRef.current
                          if (!vp) return
                          vp.scrollTo({
                            left: Math.max(0, layout.width - vp.clientWidth + 12),
                            behavior: reducedMotion ? "auto" : "smooth",
                          })
                        }}
                        className="gap-1 text-xs"
                      >
                        <CrosshairIcon className="size-3" />
                        <span>定位最新</span>
                      </Button>
                    )}
                  </>
                )}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => startClosing(false)}
                  title="收起交互流 (Esc)"
                  className="gap-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  <PanelTopCloseIcon className="size-3.5" />
                  <span>收尾</span>
                </Button>
              </div>
            </div>

            {/* 画布视口 */}
            <div className="relative min-h-0 flex-1">
              <div
                ref={viewportRef}
                onScroll={syncViewportOverflow}
                onWheel={handleViewportWheel}
                onPointerDown={handleViewportPointerDown}
                onPointerMove={handleViewportPointerMove}
                onPointerUp={handleViewportPointerUp}
                onPointerLeave={handleViewportPointerUp}
                onClick={(ev) => {
                  if (ev.target === ev.currentTarget && floatingCard?.locked) {
                    setFloatingCard(null)
                  }
                }}
                style={{ height: `${canvasHeightPx}px` }}
                className="rc-flow-viewport relative w-full cursor-grab overflow-auto select-none active:cursor-grabbing"
              >
                {loadingInitial && messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center gap-6 px-6">
                    <Skeleton className="h-24 w-48 rounded-xl" />
                    <ArrowRightIcon className="size-4 text-muted-foreground/40" />
                    <Skeleton className="h-24 w-48 rounded-xl" />
                    <ArrowRightIcon className="size-4 text-muted-foreground/40" />
                    <Skeleton className="h-24 w-48 rounded-xl" />
                  </div>
                ) : !activeRound || activeRound.nodes.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
                    <div className="flex size-10 items-center justify-center rounded-[var(--radius-xl)] bg-[var(--surface-l2)] text-muted-foreground shadow-[var(--rc-elev-l2)]">
                      <WorkflowIcon className="size-5" />
                    </div>
                    <p className="text-xs font-medium text-foreground">暂无成员协作流</p>
                    <p className="max-w-xs text-[11px] text-muted-foreground">
                      发送一条群需求后，这里将实时呈现成员协作脉络
                    </p>
                  </div>
                ) : (
                  <div
                    data-phase={phase}
                    data-has-focus={focusNodeId ? "true" : "false"}
                    style={{
                      width: `${layout.width}px`,
                      height: `${layout.height}px`,
                      transform: zoomScale !== 1 ? `scale(${zoomScale})` : undefined,
                      transformOrigin: "0 0",
                      ["--max-col" as string]: String(layout.maxCol),
                    }}
                    className="rc-flow-stage relative transition-transform duration-[var(--rc-motion-spatial)] ease-[var(--rc-ease-out)] motion-reduce:transition-none"
                  >
                    {/* 阶段列标题 */}
                    {activeRound.colTitles.map((title, colIdx) => {
                      const x = layout.colXs[colIdx]
                      if (x === undefined) return null
                      return (
                        <div
                          key={`${activeRound.id}-col-${colIdx}`}
                          style={{
                            left: `${x}px`,
                            ["--col-idx" as string]: String(colIdx),
                          }}
                          className="rc-flow-col-label pointer-events-none absolute top-3.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground"
                        >
                          <span className="rounded-full bg-foreground/6 px-1.5 py-0.5 font-mono text-[10px]">
                            {String(colIdx + 1).padStart(2, "0")}
                          </span>
                          <span>{title}</span>
                        </div>
                      )
                    })}

                    {/* SVG 贝塞尔连线层 */}
                    <svg
                      width={layout.width}
                      height={layout.height}
                      viewBox={`0 0 ${layout.width} ${layout.height}`}
                      className="pointer-events-none absolute inset-0 overflow-visible"
                      aria-hidden="true"
                    >
                      {activeRound.edges.map((edge) => {
                        const srcPos = layout.positions.get(edge.from)
                        const dstPos = layout.positions.get(edge.to)
                        const srcNode = activeRound.nodes.find((n) => n.id === edge.from)
                        if (!srcPos || !dstPos || !srcNode) return null

                        const x1 = srcPos.x + FLOW_LAYOUT_METRICS.nodeW
                        const y1 = srcPos.y + FLOW_LAYOUT_METRICS.nodeH / 2
                        const x2 = dstPos.x
                        const y2 = dstPos.y + FLOW_LAYOUT_METRICS.nodeH / 2
                        const dx = Math.max(28, (x2 - x1) * 0.52)
                        const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
                        const isFresh = freshEdgeSet.has(edge.id)
                        const isPathActive = relatedPath ? relatedPath.edgeIds.has(edge.id) : false

                        return (
                          <g
                            key={edge.id}
                            data-path-active={isPathActive ? "true" : "false"}
                            style={{
                              ["--edge-col" as string]: String(srcNode.col),
                              ["--edge-branch" as string]: String(dstPos.branchIndex),
                            }}
                            className="rc-flow-edge-group"
                          >
                            <path
                              d={d}
                              pathLength={1}
                              data-state={edge.state}
                              data-fresh={isFresh ? "true" : "false"}
                              data-orphan={edge.isOrphan ? "true" : "false"}
                              className="rc-flow-edge-track"
                            />
                            {edge.state === "running" && (
                              <path
                                d={d}
                                pathLength={1}
                                data-active="true"
                                className="rc-flow-edge-beam"
                              />
                            )}
                            <circle
                              cx={x2}
                              cy={y2}
                              r={3}
                              data-state={edge.state}
                              data-fresh={isFresh ? "true" : "false"}
                              className="rc-flow-edge-dot"
                            />
                          </g>
                        )
                      })}
                    </svg>

                    {/* 节点卡片层 */}
                    <div className="absolute inset-0">
                      {activeRound.nodes.map((node) => {
                        const pos = layout.positions.get(node.id)
                        if (!pos) return null
                        const isRunning = node.status === "running"
                        const isFresh = freshNodeSet.has(node.id)
                        const isSelected = floatingCard?.locked && floatingCard.node.id === node.id
                        const isPathActive = relatedPath ? relatedPath.nodeIds.has(node.id) : false
                        const isSameMemberPeer =
                          Boolean(focusBotId && node.botId === focusBotId && node.id !== focusNodeId)

                        return (
                          <React.Fragment key={node.id}>
                            {node.kind === "root" && (
                              <div
                                aria-hidden="true"
                                style={{
                                  left: `${pos.x}px`,
                                  top: `${pos.y}px`,
                                  width: `${FLOW_LAYOUT_METRICS.nodeW}px`,
                                  height: `${FLOW_LAYOUT_METRICS.nodeH}px`,
                                }}
                                className="rc-flow-origin-ripple absolute rounded-xl border border-primary/40"
                              />
                            )}
                            <button
                              ref={(el) => {
                                if (el) {
                                  nodeButtonRefs.current.set(node.id, el)
                                } else {
                                  nodeButtonRefs.current.delete(node.id)
                                }
                              }}
                              type="button"
                              data-status={node.status}
                              data-fresh={isFresh ? "true" : "false"}
                              data-path-active={isPathActive ? "true" : "false"}
                              style={{
                                left: `${pos.x}px`,
                                top: `${pos.y}px`,
                                width: `${FLOW_LAYOUT_METRICS.nodeW}px`,
                                height: `${FLOW_LAYOUT_METRICS.nodeH}px`,
                                ["--node-col" as string]: String(node.col),
                                ["--node-branch" as string]: String(pos.branchIndex),
                              }}
                              onMouseEnter={(ev) => handleNodeMouseEnter(node, ev.currentTarget)}
                              onMouseLeave={handleNodeMouseLeave}
                              onClick={(ev) => {
                                ev.stopPropagation()
                                handleNodeClick(node, ev.currentTarget)
                              }}
                              onDoubleClick={(ev) => {
                                ev.stopPropagation()
                                handleFastLocate(node)
                              }}
                              onKeyDown={(ev) => handleNodeKeyDown(ev, node)}
                              className={cn(
                                "rc-flow-node-card absolute flex flex-col justify-between rounded-[var(--radius-xl)] px-3 py-2.5 text-left transition-[background-color,box-shadow,opacity] hover:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                                getCardStatusClasses(node.status, node.kind),
                                isSelected && "z-10 ring-2 ring-[var(--brand-dot)]/55 shadow-[var(--rc-elev-l3)]",
                                isSameMemberPeer && "ring-1 ring-[var(--brand-dot)]/45"
                              )}
                            >
                              {/* 顶行：头像 + 昵称 + 状态微标 */}
                              <div className="flex items-center justify-between gap-1.5">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <div className="relative inline-flex size-5 shrink-0 items-center justify-center">
                                    {isRunning && (
                                      <span
                                        aria-hidden="true"
                                        className="rc-bg-avatar-ring pointer-events-none absolute -inset-0.5 rounded-full bg-primary/20"
                                      />
                                    )}
                                    {node.kind === "root" || node.kind === "decision" ? (
                                      <AccountUserAvatar size="xs" title={node.name} />
                                    ) : node.kind === "folded" ? (
                                      <span className="flex size-5 items-center justify-center rounded-full bg-muted text-muted-foreground">
                                        <LayersIcon className="size-3" />
                                      </span>
                                    ) : (
                                      <BotAvatar
                                        avatar={node.avatar}
                                        seed={node.botId || node.name}
                                        size="xs"
                                        preferStatic
                                      />
                                    )}
                                  </div>
                                  <span
                                    className={cn(
                                      "truncate text-xs font-semibold text-foreground",
                                      isRunning && "rc-bg-shimmer"
                                    )}
                                  >
                                    {node.name}
                                  </span>
                                </div>
                                <span
                                  className={cn(
                                    "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                                    getStatusPillClasses(node.status)
                                  )}
                                >
                                  <StatusIcon status={node.status} />
                                  <span>{STATUS_STYLES[node.status].label}</span>
                                </span>
                              </div>

                              {/* 中行：1 行核心摘要 */}
                              <div className="line-clamp-1 text-[11.5px] leading-snug text-foreground/85">
                                {node.summary}
                              </div>

                              {/* 底行：#seq 胶囊 + 角色/复用次序/耗时 */}
                              <div className="flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                                <div className="flex min-w-0 items-center gap-1">
                                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
                                    {node.kind === "folded"
                                      ? `+${node.foldedItems?.length ?? 0}`
                                      : node.seq != null
                                        ? `#${node.seq}`
                                        : STATUS_STYLES[node.status].label}
                                  </span>
                                  {node.kind === "decision" ? (
                                    <Badge
                                      variant="default"
                                      className="h-4.5 bg-primary/12 px-1.5 py-0 text-[11px] leading-none font-medium text-primary"
                                    >
                                      {node.isFollowUp ? "跟进" : "拍板"}
                                    </Badge>
                                  ) : node.isSynthesis ? (
                                    <Badge
                                      variant="default"
                                      className="h-4.5 px-1.5 py-0 text-[11px] leading-none font-medium"
                                    >
                                      汇总
                                    </Badge>
                                  ) : node.occurrenceIndex > 1 ? (
                                    <Badge
                                      variant="default"
                                      className="h-4.5 px-1.5 py-0 text-[11px] leading-none font-medium"
                                    >
                                      {`第 ${node.occurrenceIndex} 次`}
                                    </Badge>
                                  ) : null}
                                </div>
                                <span className="truncate">
                                  {node.elapsedLabel || node.timeLabel || node.role || ""}
                                </span>
                              </div>
                            </button>
                          </React.Fragment>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* 左右溢出渐隐提示与快捷推进按钮 */}
              {scrollState.canLeft && !fitZoom && (
                <button
                  type="button"
                  aria-label="向左滚动查看上游"
                  onClick={() => {
                    viewportRef.current?.scrollBy({
                      left: -260,
                      behavior: reducedMotion ? "auto" : "smooth",
                    })
                  }}
                  className="absolute inset-y-2 left-2 z-10 flex w-7 items-center justify-center rounded-[var(--radius-lg)] bg-[var(--surface-l4)] text-muted-foreground shadow-[var(--rc-elev-l4)] transition-colors hover:text-foreground"
                >
                  <ChevronLeftIcon className="size-4" />
                </button>
              )}
              {scrollState.canRight && !fitZoom && (
                <button
                  type="button"
                  aria-label="向右滚动查看下游"
                  onClick={() => {
                    viewportRef.current?.scrollBy({
                      left: 260,
                      behavior: reducedMotion ? "auto" : "smooth",
                    })
                  }}
                  className="absolute inset-y-2 right-2 z-10 flex w-7 items-center justify-center rounded-[var(--radius-lg)] bg-[var(--surface-l4)] text-muted-foreground shadow-[var(--rc-elev-l4)] transition-colors hover:text-foreground"
                >
                  <ChevronRightIcon className="size-4" />
                </button>
              )}
            </div>

            {/* 底栏图例与快捷提示 */}
            <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--surface-l1)]/80 px-3 py-1.5 text-[11px] text-muted-foreground">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <span className={cn("h-0.5 w-3.5 rounded-full", STATUS_STYLES.running.marker)} />
                  <span>进行中</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className={cn("h-0.5 w-3.5 rounded-full", STATUS_STYLES.queued.marker)} />
                  <span>排队</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className={cn("h-0.5 w-3.5 rounded-full", STATUS_STYLES.completed.marker)} />
                  <span>已完成接力</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 border-t-2 border-dashed border-warning" />
                  <span>待管理员拍板</span>
                </span>
              </div>
              <span className="hidden sm:inline">悬浮预览 · 点击锁卡 · 双击直达消息</span>
            </div>
          </div>
        </div>
      </div>

      {/* 悬浮预览卡（轻量非交互）或单击锁定的可操作详情 Popover */}
      {floatingCard &&
        popoverPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popoverRef}
            role={floatingCard.locked ? "dialog" : "tooltip"}
            aria-label={floatingCard.node.name}
            style={{
              left: `${popoverPos.left}px`,
              top: `${popoverPos.top}px`,
            }}
            className={cn(
              "fixed z-50 w-74 rounded-[var(--radius-xl)] bg-[var(--surface-l4)] p-3 text-popover-foreground shadow-[var(--rc-elev-l4)]",
              floatingCard.locked ? "pointer-events-auto select-text" : "pointer-events-none"
            )}
          >
            <div className="mb-2 flex items-center justify-between gap-2 pb-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-xs font-semibold">{floatingCard.node.name}</span>
                {floatingCard.node.seq != null && (
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {`#${floatingCard.node.seq}`}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                    getStatusPillClasses(floatingCard.node.status)
                  )}
                >
                  <StatusIcon status={floatingCard.node.status} />
                  <span>{STATUS_STYLES[floatingCard.node.status].label}</span>
                </span>
                {floatingCard.locked && (
                  <button
                    type="button"
                    aria-label="关闭详情"
                    onClick={() => setFloatingCard(null)}
                    className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                )}
              </div>
            </div>

            {floatingCard.node.kind === "folded" && floatingCard.node.foldedItems ? (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-muted-foreground">折叠步骤</div>
                <div className="max-h-36 space-y-1 overflow-y-auto pr-1">
                  {floatingCard.node.foldedItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] bg-[var(--surface-well)] px-2 py-1 text-[11px]"
                    >
                      <span className="truncate font-medium">{item.name}</span>
                      {item.seq != null && floatingCard.locked && (
                        <button
                          type="button"
                          onClick={() => {
                            const seq = item.seq!
                            startClosing(true, () => onJumpToMessage(seq))
                          }}
                          className="shrink-0 font-mono text-[10px] text-primary hover:underline"
                        >
                          {`#${item.seq}`}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div>
                  <div className="mb-0.5 text-[11px] font-semibold text-muted-foreground">
                    接手任务
                  </div>
                  <p className="line-clamp-2 text-xs leading-relaxed text-foreground">
                    {floatingCard.node.task}
                  </p>
                </div>
                <div>
                  <div className="mb-0.5 text-[11px] font-semibold text-muted-foreground">
                    {floatingCard.node.status === "running" ? "当前进度" : "产出要点"}
                  </div>
                  <p className="line-clamp-2 text-xs leading-relaxed text-foreground/90">
                    {floatingCard.node.output}
                  </p>
                </div>
              </div>
            )}

            {floatingCard.locked && floatingCard.node.kind !== "folded" && (
              <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 pt-2">
                {floatingCard.node.isVirtual ? (
                  <>
                    {floatingCard.node.dispatchSeq != null && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          const seq = floatingCard.node.dispatchSeq!
                          startClosing(true, () => onJumpToMessage(seq))
                        }}
                      >
                        {`定位派发消息 #${floatingCard.node.dispatchSeq}`}
                      </Button>
                    )}
                    {floatingCard.node.botId && (
                      <Button
                        type="button"
                        size="xs"
                        variant="default"
                        onClick={() => {
                          const botId = floatingCard.node.botId!
                          setFloatingCard(null)
                          onSelectLiveDetail(botId)
                        }}
                      >
                        查看实时进度
                      </Button>
                    )}
                  </>
                ) : floatingCard.node.seq != null ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    onClick={() => {
                      const seq = floatingCard.node.seq!
                      startClosing(true, () => onJumpToMessage(seq))
                    }}
                  >
                    {floatingCard.node.status === "waiting"
                      ? `前往拍板 #${floatingCard.node.seq}`
                      : `定位到消息 #${floatingCard.node.seq}`}
                  </Button>
                ) : null}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  )
}
