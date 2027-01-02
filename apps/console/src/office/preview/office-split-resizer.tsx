import * as React from "react"
import { toast } from "@/components/ui/toast"
import {
  clampOfficeSplitRatio,
  OFFICE_SPLIT_DEFAULT_RATIO,
  OFFICE_SPLIT_MAX_RATIO,
  OFFICE_SPLIT_MIN_RATIO,
  OFFICE_SPLIT_RESIZER_PX,
  OFFICE_SPLIT_STORAGE_KEY,
} from "@/office/preview/office-split-helpers"
import { cn } from "@/lib/utils"

export {
  clampOfficeSplitRatio,
  OFFICE_SPLIT_DEFAULT_RATIO,
  OFFICE_SPLIT_MAX_RATIO,
  OFFICE_SPLIT_MIN_RATIO,
  OFFICE_SPLIT_RESIZER_PX,
  OFFICE_SPLIT_STORAGE_KEY,
}

function readPersistedRatio(): number {
  try {
    if (typeof window === "undefined") return OFFICE_SPLIT_DEFAULT_RATIO
    const raw = window.localStorage.getItem(OFFICE_SPLIT_STORAGE_KEY)
    if (!raw) return OFFICE_SPLIT_DEFAULT_RATIO
    const parsed = Number(raw)
    return clampOfficeSplitRatio(parsed)
  } catch {
    return OFFICE_SPLIT_DEFAULT_RATIO
  }
}

function persistRatio(ratio: number): void {
  try {
    if (typeof window === "undefined") return
    window.localStorage.setItem(OFFICE_SPLIT_STORAGE_KEY, String(Number(ratio.toFixed(2))))
  } catch {
    // 隐私模式忽略本地存储异常
  }
}

/**
 * 「对话」与「协作群」共享的可调左右分栏状态 Hook（本地记忆 + 双击/Enter 复位 + lg+ 桌面启用）。
 */
export function useOfficeSplitRatio() {
  const [ratio, setRatioState] = React.useState<number>(() => readPersistedRatio())
  const [dragging, setDragging] = React.useState(false)
  const [isDesktop, setIsDesktop] = React.useState(() =>
    typeof window !== "undefined" && window.matchMedia
      ? window.matchMedia("(min-width: 1024px)").matches
      : true
  )

  React.useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return
    const mq = window.matchMedia("(min-width: 1024px)")
    const sync = () => setIsDesktop(mq.matches)
    sync()
    mq.addEventListener?.("change", sync)
    return () => mq.removeEventListener?.("change", sync)
  }, [])

  const setRatio = React.useCallback((next: number, persist = true) => {
    const clamped = clampOfficeSplitRatio(next)
    setRatioState(clamped)
    if (persist) persistRatio(clamped)
  }, [])

  const resetRatio = React.useCallback(() => {
    setRatioState(OFFICE_SPLIT_DEFAULT_RATIO)
    persistRatio(OFFICE_SPLIT_DEFAULT_RATIO)
    toast.add({ title: "已恢复默认分栏比例", type: "info" })
  }, [])

  return { ratio, setRatio, resetRatio, dragging, setDragging, isDesktop }
}

/**
 * 极克制可调左右分割条（12px 隐形热区，悬停现 3px 柔和抓手，拖拽点亮朱砂，零毛玻璃）。
 */
export function OfficeSplitResizer({
  containerRef,
  ratio,
  dragging,
  onRatioChange,
  onDraggingChange,
  onReset,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>
  ratio: number
  dragging: boolean
  onRatioChange: (nextRatio: number, persist?: boolean) => void
  onDraggingChange: (dragging: boolean) => void
  onReset: () => void
}) {
  const latestRatioRef = React.useRef(ratio)
  React.useLayoutEffect(() => { latestRatioRef.current = ratio })

  const computeFromClientX = (clientX: number): number | null => {
    const container = containerRef.current
    if (!container) return null
    const rect = container.getBoundingClientRect()
    if (rect.width <= OFFICE_SPLIT_RESIZER_PX) return null
    const usable = rect.width - OFFICE_SPLIT_RESIZER_PX
    const rawPct = ((clientX - rect.left - OFFICE_SPLIT_RESIZER_PX / 2) / usable) * 100
    return clampOfficeSplitRatio(rawPct, rect.width)
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const target = e.currentTarget
    target.setPointerCapture?.(e.pointerId)
    onDraggingChange(true)
    const prevUserSelect = document.body.style.userSelect
    const prevCursor = document.body.style.cursor
    document.body.style.userSelect = "none"
    document.body.style.cursor = "col-resize"

    const onMove = (ev: PointerEvent) => {
      const next = computeFromClientX(ev.clientX)
      if (next !== null) {
        latestRatioRef.current = next
        onRatioChange(next, false)
      }
    }

    const cleanup = () => {
      document.body.style.userSelect = prevUserSelect
      document.body.style.cursor = prevCursor
      target.removeEventListener("pointermove", onMove)
      target.removeEventListener("pointerup", onUp)
      target.removeEventListener("pointercancel", onUp)
      onDraggingChange(false)
    }

    const onUp = () => {
      cleanup()
      onRatioChange(latestRatioRef.current, true)
    }

    target.addEventListener("pointermove", onMove)
    target.addEventListener("pointerup", onUp)
    target.addEventListener("pointercancel", onUp)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const width = containerRef.current?.getBoundingClientRect().width ?? 0
    if (e.key === "ArrowLeft") {
      e.preventDefault()
      const next = clampOfficeSplitRatio(latestRatioRef.current - 2, width)
      latestRatioRef.current = next
      onRatioChange(next, true)
    } else if (e.key === "ArrowRight") {
      e.preventDefault()
      const next = clampOfficeSplitRatio(latestRatioRef.current + 2, width)
      latestRatioRef.current = next
      onRatioChange(next, true)
    } else if (e.key === "Enter") {
      e.preventDefault()
      latestRatioRef.current = OFFICE_SPLIT_DEFAULT_RATIO
      onReset()
    }
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="调整对话与预览宽度"
      aria-valuenow={Math.round(ratio)}
      aria-valuemin={OFFICE_SPLIT_MIN_RATIO}
      aria-valuemax={OFFICE_SPLIT_MAX_RATIO}
      tabIndex={0}
      title="拖动调整宽度，双击恢复默认"
      onPointerDown={handlePointerDown}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
      className="group/resizer relative hidden w-3 shrink-0 cursor-col-resize items-center justify-center outline-none select-none focus-visible:outline-none lg:flex"
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-3 bottom-3 w-px transition-colors duration-150",
          dragging ? "bg-[var(--office-vermilion)]/25" : "bg-transparent"
        )}
      />
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none relative w-[3px] rounded-full transition-[height,background-color,box-shadow] duration-150 motion-reduce:transition-none",
          dragging
            ? "h-12 bg-[var(--office-vermilion)]"
            : "h-8 bg-transparent group-hover/resizer:bg-[var(--office-hairline-strong)] group-focus-visible/resizer:bg-[var(--office-hairline-strong)] group-focus-visible/resizer:ring-2 group-focus-visible/resizer:ring-[var(--office-vermilion)]/40"
        )}
      />
    </div>
  )
}
