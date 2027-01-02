import * as React from "react"
import { AnimatePresence, m, useReducedMotion } from "motion/react"
import { ArrowDownIcon } from "lucide-react"
import { cn } from "@/lib/utils"

export interface ScrollMaskAreaProps extends React.ComponentProps<"div"> {
  /** 开启「回到最新 ↓」悬浮胶囊（距离底部超过 threshold 时浮现） */
  showJumpToLatest?: boolean
  jumpLabel?: string
  jumpThresholdPx?: number
  fadePx?: number
  viewportClassName?: string
  /** 可选外部滚动视口 ref 透传（兼容自定义滚动钩子） */
  viewportRef?: React.Ref<HTMLDivElement>
  /** 可选外部滚动视口 onScroll 透传 */
  onViewportScroll?: React.UIEventHandler<HTMLDivElement>
  onScrollChange?: (state: { atTop: boolean; atBottom: boolean }) => void
}

/**
 * 滚动边缘渐隐容器 + 弹性「回到最新 ↓」胶囊：
 * 顶/底未溢出时不施加 mask，避免裁切首尾卡片阴影。
 */
export function ScrollMaskArea({
  showJumpToLatest = false,
  jumpLabel = "回到最新",
  jumpThresholdPx = 140,
  fadePx = 22,
  className,
  viewportClassName,
  viewportRef: externalViewportRef,
  onViewportScroll,
  onScrollChange,
  children,
  ...props
}: ScrollMaskAreaProps) {
  const shouldReduceMotion = useReducedMotion()
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  React.useImperativeHandle(externalViewportRef, () => viewportRef.current!, [])
  const [edges, setEdges] = React.useState({
    canUp: false,
    canDown: false,
    farFromBottom: false,
  })

  const measure = React.useCallback(() => {
    const el = viewportRef.current
    if (!el) return
    const canUp = el.scrollTop > 4
    const remain = el.scrollHeight - el.clientHeight - el.scrollTop
    const canDown = remain > 4
    const farFromBottom = remain > jumpThresholdPx
    setEdges((prev) =>
      prev.canUp === canUp &&
      prev.canDown === canDown &&
      prev.farFromBottom === farFromBottom
        ? prev
        : { canUp, canDown, farFromBottom }
    )
    onScrollChange?.({ atTop: !canUp, atBottom: !canDown })
  }, [jumpThresholdPx, onScrollChange])

  React.useEffect(() => {
    measure()
    const el = viewportRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    let observedContent: Element | null = el.firstElementChild
    if (observedContent) ro.observe(observedContent)
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            const nextContent = el.firstElementChild
            if (nextContent !== observedContent) {
              if (observedContent) ro.unobserve(observedContent)
              observedContent = nextContent
              if (observedContent) ro.observe(observedContent)
            }
            measure()
          })
        : null
    mo?.observe(el, { childList: true })
    return () => {
      mo?.disconnect()
      ro.disconnect()
    }
  }, [measure])

  const maskImage = React.useMemo(() => {
    if (!edges.canUp && !edges.canDown) return undefined
    const top = edges.canUp ? `transparent 0px, black ${fadePx}px` : "black 0px"
    const bottom = edges.canDown
      ? `black calc(100% - ${fadePx}px), transparent 100%`
      : "black 100%"
    return `linear-gradient(to bottom, ${top}, ${bottom})`
  }, [edges.canUp, edges.canDown, fadePx])

  const jumpToBottom = React.useCallback(() => {
    const el = viewportRef.current
    if (!el) return
    el.scrollTo({
      top: el.scrollHeight,
      behavior: shouldReduceMotion ? "auto" : "smooth",
    })
  }, [shouldReduceMotion])

  return (
    <div
      data-slot="scroll-mask-area"
      className={cn("relative flex min-h-0 flex-1 flex-col", className)}
      {...props}
    >
      <div
        ref={viewportRef}
        onScroll={(e) => {
          measure()
          onViewportScroll?.(e)
        }}
        style={
          maskImage
            ? { maskImage, WebkitMaskImage: maskImage }
            : undefined
        }
        className={cn("min-h-0 flex-1 overflow-y-auto", viewportClassName)}
      >
        {children}
      </div>

      {showJumpToLatest && (
        <AnimatePresence>
          {edges.farFromBottom && (
            <m.button
              type="button"
              onClick={jumpToBottom}
              initial={
                shouldReduceMotion
                  ? { opacity: 1 }
                  : { opacity: 0, y: 8, scale: 0.94 }
              }
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                shouldReduceMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 6, scale: 0.94 }
              }
              transition={
                shouldReduceMotion
                  ? { duration: 0 }
                  : { duration: 0.18, ease: [0.22, 1, 0.36, 1] }
              }
              className="absolute bottom-3 left-1/2 z-10 inline-flex h-8 -translate-x-1/2 cursor-pointer items-center gap-1 rounded-full bg-[var(--surface-l4)] px-3 text-xs font-medium text-foreground shadow-[var(--rc-elev-l4)] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span>{jumpLabel}</span>
              <ArrowDownIcon className="size-3.5" />
            </m.button>
          )}
        </AnimatePresence>
      )}
    </div>
  )
}
