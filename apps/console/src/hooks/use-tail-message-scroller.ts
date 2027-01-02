import * as React from "react"
import {
  computeAboveViewportDriftCompensation,
  computeDampedFollowStep,
  isScrollViewportLaidOut,
  isViewportNearBottom,
  resolveActivationScrollAction,
  resolveNearBottomOnScroll,
  resolveScrollAnchorModeOnScroll,
  shouldAnchorLongStreamReply,
  STREAM_DETACH_BOTTOM_PX,
  STREAM_RELOCK_BOTTOM_PX,
  TOUCH_DETACH_DELTA_PX,
  type ScrollAnchorMode,
} from "@/lib/tail-message-scroll"
import { canAutoFillViewportHistory } from "@/lib/virtual-message-window"

const OLDER_PRELOAD_ROOT_MARGIN_PX = 280
const NEAR_BOTTOM_THRESHOLD_PX = 140

interface PendingPrependAnchor {
  anchorMessageId: string | null
  anchorOffsetTop: number
  prevHeight: number
  prevTop: number
}

interface ReadingAnchor {
  messageId: string
  offsetTop: number
}

function readReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function readWindowInactive(): boolean {
  if (typeof document === "undefined") return false
  return document.hidden || document.documentElement.dataset.windowInactive === "1"
}

function escapeAttrValue(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/["\\]/g, "\\$&")
}

function captureFirstVisibleAnchor(viewport: HTMLElement): ReadingAnchor | null {
  const viewportRect = viewport.getBoundingClientRect()
  const nodes = viewport.querySelectorAll<HTMLElement>("[data-message-id]")
  for (const el of nodes) {
    const rect = el.getBoundingClientRect()
    if (rect.bottom > viewportRect.top + 4) {
      const messageId = el.getAttribute("data-message-id")
      if (messageId) {
        return { messageId, offsetTop: rect.top - viewportRect.top }
      }
    }
  }
  return null
}

function measureAnchorDrift(viewport: HTMLElement, anchor: ReadingAnchor): number {
  const el = viewport.querySelector<HTMLElement>(
    `[data-message-id="${escapeAttrValue(anchor.messageId)}"]`
  )
  if (!el) return 0
  const nextOffsetTop = el.getBoundingClientRect().top - viewport.getBoundingClientRect().top
  return computeAboveViewportDriftCompensation(anchor.offsetTop, nextOffsetTop)
}

export interface UseTailMessageScrollerOptions {
  /** 当前会话/群唯一标识；变化时自动重置为“首屏直达底部最新消息”状态。 */
  scopeKey: string
  /** 视图当前是否可见；从保活隐藏态（display: none）切回时自动恢复贴底或原阅读位置。 */
  active?: boolean
  /** 当前已渲染消息数量。 */
  itemCount: number
  /** 首条与末条消息稳定键，用于精准区分“向上前插”与“尾部新增”。 */
  firstItemKey: string
  lastItemKey: string
  /** 尾部内容变化签名（如流式预览或实时执行卡片），仅在已贴底时平滑跟随底部。 */
  nearBottomThreshold?: number
  tailSignature?: string
  /** 是否正在首次加载当前会话/群。 */
  loadingInitial: boolean
  suppressInitialBottom?: boolean
  /** 是否处于历史分片隔离态（DETACHED_HISTORY）。 */
  detachedHistory?: boolean
  /** 当前活跃且按首现序排列的流式 turnId 列表（用于长回复首屏稳锚与防复锁）。 */
  activeStreamTurnIds?: readonly string[]
  /** 是否启用协作群流式四态阅读优先稳锚与 rAF 轻量阻尼追随。 */
  smoothStreamFollow?: boolean
  /** 是否还有更早历史可向上加载。 */
  hasMore: boolean
  /** 是否正在向上加载更早历史。 */
  loadingOlder: boolean
  /** 向上加载失败时暂停自动触发，改由顶部按钮手动重试。 */
  olderError: boolean
  /** 触发加载更早一页的回调。 */
  onLoadOlder: () => void
}

/**
 * 统一的“尾部优先 + 顶部 280px 哨兵无感翻页 + 前插阅读锚点保持”滚动 Hook。
 * 开启 `smoothStreamFollow` 时升级为阅读优先四态状态机（FOLLOWING / ANCHORED_LONG_REPLY / USER_READING / DETACHED_HISTORY），
 * 支持 rAF 阻尼追随、长回复首屏稳锚、触摸/键盘瞬时脱锁与非贴底态上方高度补偿。
 */
export function useTailMessageScroller(options: UseTailMessageScrollerOptions) {
  const {
    scopeKey,
    active = true,
    itemCount,
    firstItemKey,
    lastItemKey,
    tailSignature = "",
    nearBottomThreshold = NEAR_BOTTOM_THRESHOLD_PX,
    loadingInitial,
    suppressInitialBottom = false,
    detachedHistory = false,
    activeStreamTurnIds = [],
    smoothStreamFollow = false,
    hasMore,
    loadingOlder,
    olderError,
    onLoadOlder,
  } = options

  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const [viewportNode, setViewportNode] = React.useState<HTMLDivElement | null>(null)
  const setViewportRef = React.useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node
    setViewportNode((prev) => (prev === node ? prev : node))
  }, [])
  const olderSentinelRef = React.useRef<HTMLDivElement | null>(null)
  const loadOlderRef = React.useRef(onLoadOlder)
  const pendingInitialBottomRef = React.useRef(true)
  const pendingForceBottomRef = React.useRef(false)
  const pendingPrependAnchorRef = React.useRef<PendingPrependAnchor | null>(null)
  const autoLoadReadyAtRef = React.useRef(0)
  const autoFillCountRef = React.useRef(0)
  const nearBottomRef = React.useRef(true)
  const anchorModeRef = React.useRef<ScrollAnchorMode>(
    detachedHistory ? "DETACHED_HISTORY" : "FOLLOWING"
  )
  const [scrollAnchorMode, setScrollAnchorMode] = React.useState<ScrollAnchorMode>(
    detachedHistory ? "DETACHED_HISTORY" : "FOLLOWING"
  )
  const dismissedAnchorTurnIdsRef = React.useRef<Set<string>>(new Set())
  const readingAnchorRef = React.useRef<ReadingAnchor | null>(null)
  const followRafRef = React.useRef(0)
  const programmaticScrollUntilRef = React.useRef(0)
  const isTouchingRef = React.useRef(false)
  const touchStartYRef = React.useRef<number | null>(null)
  const activeRef = React.useRef(active)
  React.useLayoutEffect(() => { activeRef.current = active })
  const detachedHistoryRef = React.useRef(detachedHistory)
  React.useLayoutEffect(() => { detachedHistoryRef.current = detachedHistory })
  const activeStreamTurnIdsRef = React.useRef<readonly string[]>(activeStreamTurnIds)
  React.useLayoutEffect(() => { activeStreamTurnIdsRef.current = activeStreamTurnIds })
  const smoothStreamFollowRef = React.useRef(smoothStreamFollow)
  React.useLayoutEffect(() => { smoothStreamFollowRef.current = smoothStreamFollow })
  const prevActiveRef = React.useRef(active)
  const savedScrollTopRef = React.useRef<number | null>(null)
  const prevScrollHeightRef = React.useRef<number | null>(null)
  const pendingRestoreOnActivateRef = React.useRef(false)
  const prevScopeKeyRef = React.useRef(scopeKey)
  const prevLastItemKeyRef = React.useRef(lastItemKey)
  const prevTailSignatureRef = React.useRef(tailSignature)

  const setAnchorMode = React.useCallback((next: ScrollAnchorMode) => {
    anchorModeRef.current = next
    nearBottomRef.current = next === "FOLLOWING"
    setScrollAnchorMode((prev) => (prev === next ? prev : next))
  }, [])

  const cancelFollowRaf = React.useCallback(() => {
    if (followRafRef.current) {
      window.cancelAnimationFrame(followRafRef.current)
      followRafRef.current = 0
    }
  }, [])

  const writeProgrammaticScrollTop = React.useCallback((viewport: HTMLElement, nextTop: number) => {
    // 标记程序写入保护锁，避免阻尼追随或锚点补偿中间帧误触发脱锁
    programmaticScrollUntilRef.current = performance.now() + 80
    viewport.scrollTop = nextTop
    savedScrollTopRef.current = viewport.scrollTop
    prevScrollHeightRef.current = viewport.scrollHeight
  }, [])

  const checkLongReplyAnchor = React.useCallback(
    (viewport: HTMLElement): boolean => {
      if (!smoothStreamFollowRef.current || detachedHistoryRef.current) return false
      if (anchorModeRef.current !== "FOLLOWING") return false
      const ids = activeStreamTurnIdsRef.current
      if (ids.length === 0) return false
      const primaryTurnId = ids.find((id) => !dismissedAnchorTurnIdsRef.current.has(id)) ?? null
      if (!primaryTurnId) return false
      const primaryEl = viewport.querySelector<HTMLElement>(
        `[data-bg-stream-turn="${escapeAttrValue(primaryTurnId)}"]`
      )
      if (!primaryEl) return false
      const viewportRect = viewport.getBoundingClientRect()
      const primaryRect = primaryEl.getBoundingClientRect()
      const streamGroupEl = viewport.querySelector<HTMLElement>('[data-stream-group="true"]')
      const groupBottom = streamGroupEl
        ? Math.max(primaryRect.bottom, streamGroupEl.getBoundingClientRect().bottom)
        : primaryRect.bottom
      const shouldAnchor = shouldAnchorLongStreamReply({
        mode: anchorModeRef.current,
        hasActiveStream: true,
        primaryTurnId,
        dismissedTurnIds: dismissedAnchorTurnIdsRef.current,
        streamTopRelViewport: primaryRect.top - viewportRect.top,
        streamBlockHeight: groupBottom - primaryRect.top,
        clientHeight: viewport.clientHeight,
      })
      if (shouldAnchor) {
        cancelFollowRaf()
        pendingForceBottomRef.current = false
        setAnchorMode("ANCHORED_LONG_REPLY")
        readingAnchorRef.current = captureFirstVisibleAnchor(viewport)
        savedScrollTopRef.current = viewport.scrollTop
        prevScrollHeightRef.current = viewport.scrollHeight
        return true
      }
      return false
    },
    [cancelFollowRaf, setAnchorMode]
  )

  const scheduleFollowToBottom = React.useCallback(
    (viewport: HTMLElement, instant = false) => {
      if (!activeRef.current || !isScrollViewportLaidOut(viewport)) return
      if (isTouchingRef.current || detachedHistoryRef.current) return
      if (checkLongReplyAnchor(viewport)) return

      const useInstant =
        instant ||
        !smoothStreamFollowRef.current ||
        readReducedMotion() ||
        readWindowInactive()

      const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
      const gap = maxTop - viewport.scrollTop
      if (gap <= 0.5) {
        cancelFollowRaf()
        prevScrollHeightRef.current = viewport.scrollHeight
        savedScrollTopRef.current = viewport.scrollTop
        return
      }

      if (useInstant) {
        cancelFollowRaf()
        writeProgrammaticScrollTop(viewport, viewport.scrollHeight)
        return
      }

      if (followRafRef.current) return
      const stepFrame = () => {
        followRafRef.current = 0
        const el = viewportRef.current
        if (
          !el ||
          !activeRef.current ||
          !isScrollViewportLaidOut(el) ||
          isTouchingRef.current ||
          anchorModeRef.current !== "FOLLOWING" ||
          detachedHistoryRef.current
        ) {
          return
        }
        if (checkLongReplyAnchor(el)) return
        const targetMax = Math.max(0, el.scrollHeight - el.clientHeight)
        const currentGap = targetMax - el.scrollTop
        if (currentGap <= 0.5) {
          savedScrollTopRef.current = el.scrollTop
          prevScrollHeightRef.current = el.scrollHeight
          return
        }
        const step = computeDampedFollowStep(
          currentGap,
          readReducedMotion() || readWindowInactive()
        )
        writeProgrammaticScrollTop(el, el.scrollTop + step)
        if (Math.max(0, el.scrollHeight - el.clientHeight) - el.scrollTop > 0.5) {
          followRafRef.current = window.requestAnimationFrame(stepFrame)
        }
      }
      followRafRef.current = window.requestAnimationFrame(stepFrame)
    },
    [cancelFollowRaf, checkLongReplyAnchor, writeProgrammaticScrollTop]
  )

  const compensateAboveViewportDrift = React.useCallback(
    (viewport: HTMLElement) => {
      if (!smoothStreamFollowRef.current || isTouchingRef.current) return
      const mode = anchorModeRef.current
      if (mode !== "USER_READING" && mode !== "ANCHORED_LONG_REPLY") return
      const anchor = readingAnchorRef.current
      if (!anchor) {
        readingAnchorRef.current = captureFirstVisibleAnchor(viewport)
        return
      }
      const drift = measureAnchorDrift(viewport, anchor)
      if (drift !== 0) {
        writeProgrammaticScrollTop(viewport, viewport.scrollTop + drift)
      }
      readingAnchorRef.current = captureFirstVisibleAnchor(viewport)
    },
    [writeProgrammaticScrollTop]
  )

  // 随 activeStreamTurnIds 清理已结束的 dismissedTurnId，防无界增长
  React.useEffect(() => {
    const activeSet = new Set(activeStreamTurnIds)
    for (const id of dismissedAnchorTurnIdsRef.current) {
      if (!activeSet.has(id)) dismissedAnchorTurnIdsRef.current.delete(id)
    }
  }, [activeStreamTurnIds])

  // 同步外部 detachedHistory 状态进入/退出 DETACHED_HISTORY
  React.useLayoutEffect(() => {
    if (!smoothStreamFollow) return
    if (detachedHistory) {
      cancelFollowRaf()
      setAnchorMode("DETACHED_HISTORY")
    } else if (anchorModeRef.current === "DETACHED_HISTORY") {
      for (const id of activeStreamTurnIdsRef.current) {
        dismissedAnchorTurnIdsRef.current.add(id)
      }
      readingAnchorRef.current = null
      setAnchorMode("FOLLOWING")
    }
  }, [detachedHistory, smoothStreamFollow, cancelFollowRaf, setAnchorMode])

  React.useEffect(() => {
    loadOlderRef.current = onLoadOlder
  }, [onLoadOlder])

  // 切换小助手或群时，重置初始滚底标记、防复锁集合与顶部哨兵防误触冷却期。
  React.useLayoutEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return
    cancelFollowRaf()
    prevScopeKeyRef.current = scopeKey
    prevLastItemKeyRef.current = ""
    prevTailSignatureRef.current = ""
    pendingInitialBottomRef.current = true
    pendingForceBottomRef.current = false
    pendingPrependAnchorRef.current = null
    dismissedAnchorTurnIdsRef.current.clear()
    readingAnchorRef.current = null
    setAnchorMode(detachedHistoryRef.current ? "DETACHED_HISTORY" : "FOLLOWING")
    savedScrollTopRef.current = null
    prevScrollHeightRef.current = null
    pendingRestoreOnActivateRef.current = false
    autoFillCountRef.current = 0
    autoLoadReadyAtRef.current = Date.now() + 400
  }, [scopeKey, cancelFollowRaf, setAnchorMode])

  // 记录切走隐藏态（display: none）前的真实滚动状态，并在切回时触发一次恢复校准。
  React.useLayoutEffect(() => {
    const wasActive = prevActiveRef.current
    prevActiveRef.current = active
    if (wasActive && !active) {
      cancelFollowRaf()
      const viewport = viewportRef.current
      if (viewport && isScrollViewportLaidOut(viewport)) {
        savedScrollTopRef.current = viewport.scrollTop
        prevScrollHeightRef.current = viewport.scrollHeight
        if (smoothStreamFollowRef.current) {
          if (anchorModeRef.current === "FOLLOWING") {
            nearBottomRef.current = isViewportNearBottom(viewport, STREAM_RELOCK_BOTTOM_PX)
          }
        } else {
          nearBottomRef.current = isViewportNearBottom(viewport, nearBottomThreshold)
        }
      }
      pendingRestoreOnActivateRef.current = true
    }
  }, [active, nearBottomThreshold, cancelFollowRaf])

  // 页面从后台切回前台时：FOLLOWING 态 0ms 瞬平到底，非贴底态保持阅读位
  React.useEffect(() => {
    if (!smoothStreamFollow || typeof document === "undefined") return
    const handleVisibility = () => {
      if (document.hidden || !activeRef.current) return
      const viewport = viewportRef.current
      if (!viewport || !isScrollViewportLaidOut(viewport)) return
      if (anchorModeRef.current === "FOLLOWING" && !detachedHistoryRef.current) {
        scheduleFollowToBottom(viewport, true)
      }
    }
    document.addEventListener("visibilitychange", handleVisibility)
    return () => document.removeEventListener("visibilitychange", handleVisibility)
  }, [smoothStreamFollow, scheduleFollowToBottom])

  // 监听用户滚动、触控、键盘手势与异步内容撑高
  React.useEffect(() => {
    const viewport = viewportNode ?? viewportRef.current
    if (!viewport) return

    const handleScroll = () => {
      if (!activeRef.current || !isScrollViewportLaidOut(viewport)) return
      if (pendingInitialBottomRef.current) return

      const isProgrammatic = performance.now() <= programmaticScrollUntilRef.current
      if (smoothStreamFollowRef.current) {
        if (isProgrammatic) {
          savedScrollTopRef.current = viewport.scrollTop
          prevScrollHeightRef.current = viewport.scrollHeight
          return
        }
        const nextMode = resolveScrollAnchorModeOnScroll({
          previousMode: anchorModeRef.current,
          detachedHistory: detachedHistoryRef.current,
          previousScrollTop: savedScrollTopRef.current,
          previousScrollHeight: prevScrollHeightRef.current,
          current: viewport,
          relockPx: STREAM_RELOCK_BOTTOM_PX,
          detachPx: STREAM_DETACH_BOTTOM_PX,
          userScrollGesture: isTouchingRef.current,
        })
        savedScrollTopRef.current = viewport.scrollTop
        prevScrollHeightRef.current = viewport.scrollHeight
        if (nextMode === "FOLLOWING" && anchorModeRef.current !== "FOLLOWING") {
          for (const id of activeStreamTurnIdsRef.current) {
            dismissedAnchorTurnIdsRef.current.add(id)
          }
        }
        if (nextMode !== anchorModeRef.current) {
          if (nextMode !== "FOLLOWING") cancelFollowRaf()
          setAnchorMode(nextMode)
        }
        if (nextMode === "USER_READING" || nextMode === "ANCHORED_LONG_REPLY") {
          readingAnchorRef.current = captureFirstVisibleAnchor(viewport)
        } else {
          readingAnchorRef.current = null
        }
        if (nextMode !== "FOLLOWING") pendingForceBottomRef.current = false
        return
      }

      const nextNearBottom = resolveNearBottomOnScroll({
        previousNearBottom: nearBottomRef.current,
        previousScrollTop: savedScrollTopRef.current,
        previousScrollHeight: prevScrollHeightRef.current,
        current: viewport,
        thresholdPx: nearBottomThreshold,
      })
      savedScrollTopRef.current = viewport.scrollTop
      prevScrollHeightRef.current = viewport.scrollHeight
      nearBottomRef.current = nextNearBottom
      if (!nextNearBottom) pendingForceBottomRef.current = false
    }

    const detachToUserReading = () => {
      cancelFollowRaf()
      pendingForceBottomRef.current = false
      if (smoothStreamFollowRef.current) {
        if (!detachedHistoryRef.current) {
          setAnchorMode("USER_READING")
          readingAnchorRef.current = captureFirstVisibleAnchor(viewport)
        }
      } else {
        nearBottomRef.current = false
      }
    }

    const handleWheel = (e: WheelEvent) => {
      if (!activeRef.current || pendingInitialBottomRef.current) return
      if (e.deltaY < 0 && viewport.scrollHeight > viewport.clientHeight + 1) {
        detachToUserReading()
      }
    }

    const handleTouchStart = (e: TouchEvent) => {
      if (!activeRef.current || pendingInitialBottomRef.current) return
      isTouchingRef.current = true
      touchStartYRef.current = e.touches[0]?.clientY ?? null
      cancelFollowRaf()
    }

    const handleTouchMove = (e: TouchEvent) => {
      if (!activeRef.current || pendingInitialBottomRef.current) return
      const startY = touchStartYRef.current
      const curY = e.touches[0]?.clientY
      if (startY !== null && typeof curY === "number") {
        // 手指向下滑动（clientY 增大）表示翻看上文历史
        if (curY - startY > TOUCH_DETACH_DELTA_PX) {
          detachToUserReading()
        }
      }
    }

    const handleTouchEnd = () => {
      isTouchingRef.current = false
      touchStartYRef.current = null
      if (smoothStreamFollowRef.current && anchorModeRef.current === "USER_READING") {
        readingAnchorRef.current = captureFirstVisibleAnchor(viewport)
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!activeRef.current || pendingInitialBottomRef.current) return
      if (e.key === "PageUp" || e.key === "ArrowUp" || e.key === "Home") {
        if (viewport.scrollHeight > viewport.clientHeight + 1) {
          detachToUserReading()
        }
      }
    }

    handleScroll()
    viewport.addEventListener("scroll", handleScroll, { passive: true })
    viewport.addEventListener("wheel", handleWheel, { passive: true })
    viewport.addEventListener("touchstart", handleTouchStart, { passive: true })
    viewport.addEventListener("touchmove", handleTouchMove, { passive: true })
    viewport.addEventListener("touchend", handleTouchEnd, { passive: true })
    viewport.addEventListener("touchcancel", handleTouchEnd, { passive: true })
    viewport.addEventListener("keydown", handleKeyDown)

    const resizeObserver =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            if (!activeRef.current || !isScrollViewportLaidOut(viewport)) return
            if (
              pendingInitialBottomRef.current ||
              pendingRestoreOnActivateRef.current ||
              pendingPrependAnchorRef.current ||
              suppressInitialBottom
            ) {
              return
            }
            if (smoothStreamFollowRef.current) {
              if (anchorModeRef.current === "FOLLOWING") {
                scheduleFollowToBottom(viewport, false)
              } else if (
                anchorModeRef.current === "USER_READING" ||
                anchorModeRef.current === "ANCHORED_LONG_REPLY"
              ) {
                compensateAboveViewportDrift(viewport)
              }
              return
            }
            if (nearBottomRef.current) {
              if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 1) {
                writeProgrammaticScrollTop(viewport, viewport.scrollHeight)
              } else {
                prevScrollHeightRef.current = viewport.scrollHeight
                savedScrollTopRef.current = viewport.scrollTop
              }
            } else {
              prevScrollHeightRef.current = viewport.scrollHeight
            }
          })
        : null
    resizeObserver?.observe(viewport)
    const contentEl = viewport.firstElementChild
    if (contentEl) {
      resizeObserver?.observe(contentEl)
    }

    return () => {
      cancelFollowRaf()
      viewport.removeEventListener("scroll", handleScroll)
      viewport.removeEventListener("wheel", handleWheel)
      viewport.removeEventListener("touchstart", handleTouchStart)
      viewport.removeEventListener("touchmove", handleTouchMove)
      viewport.removeEventListener("touchend", handleTouchEnd)
      viewport.removeEventListener("touchcancel", handleTouchEnd)
      viewport.removeEventListener("keydown", handleKeyDown)
      resizeObserver?.disconnect()
    }
  }, [
    scopeKey,
    active,
    viewportNode,
    nearBottomThreshold,
    suppressInitialBottom,
    cancelFollowRaf,
    setAnchorMode,
    scheduleFollowToBottom,
    compensateAboveViewportDrift,
    writeProgrammaticScrollTop,
  ])

  /** 在向列表头部前插更早历史前调用，记录当前视口第一条可见消息的精确偏移。 */
  const capturePrependAnchor = React.useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const first = captureFirstVisibleAnchor(viewport)
    pendingPrependAnchorRef.current = {
      anchorMessageId: first?.messageId ?? null,
      anchorOffsetTop: first?.offsetTop ?? 0,
      prevHeight: viewport.scrollHeight,
      prevTop: viewport.scrollTop,
    }
  }, [])

  /** 主动要求在下一次消息渲染后滚至底部（记录当前活跃流 turnId 防止长回复稳锚下一帧复锁）。 */
  const requestScrollToBottom = React.useCallback(() => {
    cancelFollowRaf()
    for (const id of activeStreamTurnIdsRef.current) {
      dismissedAnchorTurnIdsRef.current.add(id)
    }
    pendingForceBottomRef.current = true
    readingAnchorRef.current = null
    setAnchorMode("FOLLOWING")
    const viewport = viewportRef.current
    if (viewport && activeRef.current && isScrollViewportLaidOut(viewport)) {
      writeProgrammaticScrollTop(viewport, viewport.scrollHeight)
    }
  }, [cancelFollowRaf, setAnchorMode, writeProgrammaticScrollTop])

  const suspendAutoScrollForJump = React.useCallback(
    (cooldownMs = 800) => {
      cancelFollowRaf()
      pendingInitialBottomRef.current = false
      pendingForceBottomRef.current = false
      pendingRestoreOnActivateRef.current = false
      pendingPrependAnchorRef.current = null
      setAnchorMode(detachedHistoryRef.current ? "DETACHED_HISTORY" : "USER_READING")
      autoLoadReadyAtRef.current = Math.max(autoLoadReadyAtRef.current, Date.now() + cooldownMs)
    },
    [cancelFollowRaf, setAnchorMode]
  )

  // 首屏定位到底部、前插后还原阅读锚点、切回显隐恢复、以及贴底时跟随最新消息。
  React.useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return

    if (suppressInitialBottom) {
      suspendAutoScrollForJump()
      prevLastItemKeyRef.current = lastItemKey
      prevTailSignatureRef.current = tailSignature
      return
    }

    if (!active || !isScrollViewportLaidOut(viewport)) {
      return
    }

    // 1) 向上前插历史后优先还原锚点位置
    const pendingAnchor = pendingPrependAnchorRef.current
    if (pendingAnchor) {
      pendingPrependAnchorRef.current = null
      const alignAnchor = () => {
        const el = viewportRef.current
        if (!el) return false
        if (pendingAnchor.anchorMessageId) {
          const drift = measureAnchorDrift(el, {
            messageId: pendingAnchor.anchorMessageId,
            offsetTop: pendingAnchor.anchorOffsetTop,
          })
          if (drift !== 0) {
            writeProgrammaticScrollTop(el, el.scrollTop + drift)
          }
          return Boolean(
            el.querySelector(
              `[data-message-id="${escapeAttrValue(pendingAnchor.anchorMessageId)}"]`
            )
          )
        }
        return false
      }
      if (alignAnchor()) {
        const rafId = window.requestAnimationFrame(() => {
          alignAnchor()
        })
        prevLastItemKeyRef.current = lastItemKey
        return () => window.cancelAnimationFrame(rafId)
      }
      const delta = viewport.scrollHeight - pendingAnchor.prevHeight
      if (delta > 0) {
        writeProgrammaticScrollTop(viewport, pendingAnchor.prevTop + delta)
      }
      prevLastItemKeyRef.current = lastItemKey
      return
    }

    // 2) 首屏数据到达后立即直达最底部
    if (pendingInitialBottomRef.current) {
      if (loadingInitial || itemCount === 0) return
      pendingInitialBottomRef.current = false
      pendingRestoreOnActivateRef.current = false
      setAnchorMode(detachedHistoryRef.current ? "DETACHED_HISTORY" : "FOLLOWING")
      autoLoadReadyAtRef.current = Date.now() + 320
      writeProgrammaticScrollTop(viewport, viewport.scrollHeight)
      prevLastItemKeyRef.current = lastItemKey
      prevTailSignatureRef.current = tailSignature
      let raf2 = 0
      const raf1 = window.requestAnimationFrame(() => {
        if (activeRef.current && viewportRef.current && nearBottomRef.current && isScrollViewportLaidOut(viewportRef.current)) {
          writeProgrammaticScrollTop(viewportRef.current, viewportRef.current.scrollHeight)
        }
        raf2 = window.requestAnimationFrame(() => {
          if (activeRef.current && viewportRef.current && nearBottomRef.current && isScrollViewportLaidOut(viewportRef.current)) {
            writeProgrammaticScrollTop(viewportRef.current, viewportRef.current.scrollHeight)
          }
        })
      })
      return () => {
        window.cancelAnimationFrame(raf1)
        if (raf2) window.cancelAnimationFrame(raf2)
      }
    }

    // 2.5) 从保活隐藏态切回可见态时恢复贴底或原阅读位置
    if (pendingRestoreOnActivateRef.current && !loadingInitial && itemCount > 0) {
      pendingRestoreOnActivateRef.current = false
      const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight)
      const action = resolveActivationScrollAction({
        suppressInitialBottom,
        pendingInitialBottom: pendingInitialBottomRef.current,
        pendingForceBottom: pendingForceBottomRef.current,
        wasNearBottom: nearBottomRef.current,
        savedScrollTop: savedScrollTopRef.current,
        currentScrollTop: viewport.scrollTop,
        maxScrollTop,
      })
      prevLastItemKeyRef.current = lastItemKey
      prevTailSignatureRef.current = tailSignature
      if (action.type === "scroll-to-bottom") {
        pendingForceBottomRef.current = false
        if (anchorModeRef.current !== "FOLLOWING") {
          for (const id of activeStreamTurnIdsRef.current) {
            dismissedAnchorTurnIdsRef.current.add(id)
          }
        }
        readingAnchorRef.current = null
        setAnchorMode("FOLLOWING")
        writeProgrammaticScrollTop(viewport, viewport.scrollHeight)
        let raf2 = 0
        const raf1 = window.requestAnimationFrame(() => {
          if (activeRef.current && viewportRef.current && nearBottomRef.current && isScrollViewportLaidOut(viewportRef.current)) {
            writeProgrammaticScrollTop(viewportRef.current, viewportRef.current.scrollHeight)
          }
          raf2 = window.requestAnimationFrame(() => {
            if (activeRef.current && viewportRef.current && nearBottomRef.current && isScrollViewportLaidOut(viewportRef.current)) {
              writeProgrammaticScrollTop(viewportRef.current, viewportRef.current.scrollHeight)
            }
          })
        })
        return () => {
          window.cancelAnimationFrame(raf1)
          if (raf2) window.cancelAnimationFrame(raf2)
        }
      }
      if (action.type === "restore-position") {
        writeProgrammaticScrollTop(viewport, action.scrollTop)
        const appliedTop = viewport.scrollTop
        const rafId = window.requestAnimationFrame(() => {
          const el = viewportRef.current
          if (!el || !activeRef.current || !isScrollViewportLaidOut(el)) return
          if (Math.abs(el.scrollTop - appliedTop) <= 1 && Math.abs(el.scrollTop - action.scrollTop) > 1) {
            writeProgrammaticScrollTop(
              el,
              Math.max(0, Math.min(Math.max(0, el.scrollHeight - el.clientHeight), action.scrollTop))
            )
          }
          readingAnchorRef.current = captureFirstVisibleAnchor(el)
        })
        return () => window.cancelAnimationFrame(rafId)
      }
      return
    }

    // 3) 尾部变更或流式更新：FOLLOWING 阻尼追随 / 长回复稳锚；非贴底态补偿上方高度漂移
    const tailChanged =
      (Boolean(lastItemKey) && lastItemKey !== prevLastItemKeyRef.current) ||
      (Boolean(tailSignature) && tailSignature !== prevTailSignatureRef.current)
    prevLastItemKeyRef.current = lastItemKey
    prevTailSignatureRef.current = tailSignature
    if (pendingForceBottomRef.current) {
      pendingForceBottomRef.current = false
      scheduleFollowToBottom(viewport, true)
      return
    }
    if (tailChanged) {
      if (smoothStreamFollowRef.current) {
        if (anchorModeRef.current === "FOLLOWING") {
          scheduleFollowToBottom(viewport, false)
        } else if (
          anchorModeRef.current === "USER_READING" ||
          anchorModeRef.current === "ANCHORED_LONG_REPLY"
        ) {
          compensateAboveViewportDrift(viewport)
        }
        return
      }
      if (nearBottomRef.current) {
        writeProgrammaticScrollTop(viewport, viewport.scrollHeight)
        const rafId = window.requestAnimationFrame(() => {
          if (activeRef.current && viewportRef.current && nearBottomRef.current && isScrollViewportLaidOut(viewportRef.current)) {
            writeProgrammaticScrollTop(viewportRef.current, viewportRef.current.scrollHeight)
          }
        })
        return () => window.cancelAnimationFrame(rafId)
      }
    }
  }, [
    scopeKey,
    active,
    viewportNode,
    itemCount,
    firstItemKey,
    lastItemKey,
    tailSignature,
    loadingInitial,
    suppressInitialBottom,
    suspendAutoScrollForJump,
    setAnchorMode,
    scheduleFollowToBottom,
    compensateAboveViewportDrift,
    writeProgrammaticScrollTop,
  ])

  // 顶部 280px 哨兵无感预加载更早历史；超高屏首屏未满时按上限自动补拉直到填满视口。
  React.useEffect(() => {
    const viewport = viewportNode ?? viewportRef.current
    const sentinel = olderSentinelRef.current
    if (
      !active ||
      !viewport ||
      !sentinel ||
      suppressInitialBottom ||
      !scopeKey ||
      !hasMore ||
      loadingInitial ||
      loadingOlder ||
      olderError ||
      itemCount === 0
    ) {
      return
    }

    let deferredTimer: number | null = null
    const maybeTrigger = () => {
      if (pendingInitialBottomRef.current) return
      const remaining = autoLoadReadyAtRef.current - Date.now()
      if (remaining > 0) {
        if (deferredTimer === null) {
          deferredTimer = window.setTimeout(() => {
            deferredTimer = null
            maybeTrigger()
          }, remaining + 16)
        }
        return
      }
      if (
        canAutoFillViewportHistory({
          hasMore,
          loadingInitial,
          loadingOlder,
          olderError,
          itemCount,
          scrollHeight: viewport.scrollHeight,
          clientHeight: viewport.clientHeight,
          autoFilledPages: autoFillCountRef.current,
        })
      ) {
        autoFillCountRef.current += 1
        loadOlderRef.current()
        return
      }
      if (viewport.scrollHeight <= viewport.clientHeight + 48) return
      if (viewport.scrollTop > OLDER_PRELOAD_ROOT_MARGIN_PX + 80) return
      loadOlderRef.current()
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          maybeTrigger()
        }
      },
      {
        root: viewport,
        rootMargin: `${OLDER_PRELOAD_ROOT_MARGIN_PX}px 0px 0px 0px`,
        threshold: 0,
      }
    )
    observer.observe(sentinel)
    maybeTrigger()
    return () => {
      observer.disconnect()
      if (deferredTimer !== null) window.clearTimeout(deferredTimer)
    }
  }, [scopeKey, active, viewportNode, hasMore, loadingInitial, loadingOlder, olderError, itemCount, suppressInitialBottom])

  return {
    viewportRef,
    setViewportRef,
    viewportNode,
    olderSentinelRef,
    scrollAnchorMode,
    capturePrependAnchor,
    requestScrollToBottom,
    suspendAutoScrollForJump,
  }
}
