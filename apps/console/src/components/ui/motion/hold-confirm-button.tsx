import * as React from "react"
import { m, useReducedMotion } from "motion/react"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

/** 默认长按充能时长（ms） */
export const HOLD_CONFIRM_DEFAULT_MS = 1200

/** 计算归一化充能进度 `[0, 1]` */
export function computeHoldProgress(elapsedMs: number, durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return elapsedMs > 0 ? 1 : 0
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0
  return Math.min(1, elapsedMs / durationMs)
}

/** 判定键盘事件是否可触发长按充能（忽略长按产生的 repeat 重复事件） */
export function shouldTriggerHoldKeyboard(key: string, repeat: boolean): boolean {
  if (repeat) return false
  return key === "Enter" || key === " " || key === "Spacebar"
}

export interface HoldConfirmButtonProps {
  children: React.ReactNode
  /** 未满额提示文案（如不传则沿用 children） */
  holdLabel?: React.ReactNode
  /** 满额已确认瞬间提示文案 */
  confirmedLabel?: React.ReactNode
  /** 长按时长，默认 1200ms */
  holdDurationMs?: number
  /** 外部异步执行态 */
  pending?: boolean
  disabled?: boolean
  /** `md` 为 32px 适配弹窗 Footer；`lg` 为 40px 独立高危卡 */
  size?: "md" | "lg"
  className?: string
  "aria-label"?: string
  title?: string
  onConfirm: () => void | Promise<void>
}

/**
 * 高危不可逆操作长按确认按钮（1.2s 阻尼充能 + 280ms SVG 勾号描边）：
 * - 仅驱动 `transform: scaleX` 合成层充能与 `clip-path` 双层高对比度文字，亮暗双主题绝不撞色；
 * - 指针按下（主按键）或键盘按住 `Enter`/`Space` 充能，中途松手/取消/失焦立即阻尼回退；
 * - 满额触发一次 `onConfirm` 并播放 280ms 勾号描边，卸载时彻底清理 RAF 与定时器；
 * - `prefers-reduced-motion: reduce` 下去除弹性过渡并保留清晰进度提示与键盘可达。
 */
export function HoldConfirmButton({
  children,
  holdLabel,
  confirmedLabel,
  holdDurationMs = HOLD_CONFIRM_DEFAULT_MS,
  pending = false,
  disabled = false,
  size = "md",
  className,
  "aria-label": ariaLabel,
  title,
  onConfirm,
}: HoldConfirmButtonProps) {
  const shouldReduceMotion = useReducedMotion()
  const [progress, setProgress] = React.useState(0)
  const [holding, setHolding] = React.useState(false)
  const [confirmed, setConfirmed] = React.useState(false)

  const rafRef = React.useRef<number | null>(null)
  const startAtRef = React.useRef<number | null>(null)
  const triggeredRef = React.useRef(false)
  const resetTimerRef = React.useRef<number | null>(null)
  const pendingRef = React.useRef(pending)
  const mountedRef = React.useRef(true)
  const onConfirmRef = React.useRef(onConfirm)
  React.useLayoutEffect(() => { onConfirmRef.current = onConfirm })
  React.useLayoutEffect(() => { pendingRef.current = pending })

  const clearRaf = React.useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const clearResetTimer = React.useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = null
    }
  }, [])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearRaf()
      clearResetTimer()
    }
  }, [clearRaf, clearResetTimer])

  const cancelHold = React.useCallback(() => {
    clearRaf()
    startAtRef.current = null
    setHolding(false)
    if (!triggeredRef.current) {
      setProgress(0)
    }
  }, [clearRaf])

  React.useEffect(() => {
    if (typeof document === "undefined") return
    const handleVisibilityChange = () => {
      if (document.hidden) cancelHold()
    }
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [cancelHold])

  const completeHold = React.useCallback(() => {
    clearRaf()
    startAtRef.current = null
    triggeredRef.current = true
    setHolding(false)
    setProgress(1)
    setConfirmed(true)
    void onConfirmRef.current()
    clearResetTimer()
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null
      if (!mountedRef.current || pendingRef.current) return
      triggeredRef.current = false
      setConfirmed(false)
      setProgress(0)
    }, 1200)
  }, [clearRaf, clearResetTimer])

  const startHold = React.useCallback(() => {
    if (disabled || pending || triggeredRef.current) return
    clearRaf()
    clearResetTimer()
    setConfirmed(false)
    setHolding(true)
    startAtRef.current = performance.now()

    const tick = (now: number) => {
      if (!mountedRef.current || startAtRef.current === null) return
      const next = computeHoldProgress(now - startAtRef.current, holdDurationMs)
      if (next >= 1) {
        completeHold()
        return
      }
      setProgress(next)
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [clearRaf, clearResetTimer, completeHold, disabled, holdDurationMs, pending])

  React.useEffect(() => {
    if (disabled || pending) {
      clearRaf()
      startAtRef.current = null
      setHolding(false)
      if (!confirmed) setProgress(0)
    } else if (triggeredRef.current && resetTimerRef.current === null) {
      triggeredRef.current = false
      setConfirmed(false)
      setProgress(0)
    }
  }, [clearRaf, confirmed, disabled, pending])

  const isDisabled = disabled || pending
  const labelContent = pending
    ? children
    : confirmed && confirmedLabel
      ? confirmedLabel
      : holding && holdLabel
        ? holdLabel
        : children

  const innerContent = (
    <span className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
      {pending ? (
        <Spinner className="size-3.5 shrink-0" />
      ) : confirmed ? (
        <m.svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="size-3.5 shrink-0"
        >
          <m.path
            d="M5 13l4 4L19 7"
            initial={shouldReduceMotion ? { pathLength: 1 } : { pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={
              shouldReduceMotion
                ? { duration: 0 }
                : { duration: 0.28, ease: [0.22, 1, 0.36, 1] }
            }
          />
        </m.svg>
      ) : null}
      <span>{labelContent}</span>
    </span>
  )

  const clipRightPct = ((1 - progress) * 100).toFixed(2)

  return (
    <button
      type="button"
      data-slot="hold-confirm-button"
      data-holding={holding || undefined}
      data-confirmed={confirmed || undefined}
      disabled={isDisabled}
      aria-label={ariaLabel}
      title={title ?? `长按 ${(holdDurationMs / 1000).toFixed(1)} 秒确认`}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          // 忽略合成事件或不支持 pointer capture 的环境
        }
        startHold()
      }}
      onPointerUp={(e) => {
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId)
          }
        } catch {
          // 忽略释放异常
        }
        cancelHold()
      }}
      onPointerLeave={cancelHold}
      onPointerCancel={(e) => {
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId)
          }
        } catch {
          // 忽略释放异常
        }
        cancelHold()
      }}
      onBlur={cancelHold}
      onKeyDown={(e) => {
        if (!shouldTriggerHoldKeyboard(e.key, e.repeat)) return
        e.preventDefault()
        startHold()
      }}
      onKeyUp={(e) => {
        if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
          cancelHold()
        }
      }}
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[var(--radius-lg)] bg-destructive-soft px-3.5 text-[13px] font-medium text-destructive-foreground shadow-[var(--rc-elev-well)] outline-hidden select-none touch-none transition-opacity focus-visible:ring-2 focus-visible:ring-destructive disabled:pointer-events-none disabled:opacity-55",
        size === "lg" ? "h-10" : "h-8",
        className
      )}
    >
      {/* 合成层充能条（仅驱动 transform: scaleX，零布局重排） */}
      <m.span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 origin-left bg-[var(--danger-solid)]"
        initial={false}
        animate={{ scaleX: progress }}
        transition={
          holding || shouldReduceMotion
            ? { duration: 0 }
            : { type: "spring", stiffness: 420, damping: 32, mass: 0.7 }
        }
      />
      {/* 底层软红对比文字 */}
      <span className="relative z-10 inline-flex items-center justify-center">
        {innerContent}
      </span>
      {/* 顶层实红高对比白字，严格随充能进度同步裁切与阻尼回退 */}
      <m.span
        aria-hidden="true"
        initial={false}
        animate={{ clipPath: `inset(0 ${clipRightPct}% 0 0)` }}
        transition={
          holding || shouldReduceMotion
            ? { duration: 0 }
            : { type: "spring", stiffness: 420, damping: 32, mass: 0.7 }
        }
        className="pointer-events-none absolute inset-0 z-20 inline-flex items-center justify-center px-3.5 text-[var(--danger-solid-fg)]"
      >
        {innerContent}
      </m.span>
    </button>
  )
}
