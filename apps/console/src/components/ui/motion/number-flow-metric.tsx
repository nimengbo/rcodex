import * as React from "react"
import { AnimatePresence, m, useReducedMotion } from "motion/react"
import { cn } from "@/lib/utils"

const DIGIT_SPRING = {
  type: "spring" as const,
  stiffness: 420,
  damping: 36,
  mass: 0.72,
}

const DIGIT_VARIANTS = {
  initial: (dir: number) => ({
    y: dir >= 0 ? "0.55em" : "-0.55em",
    opacity: 0,
    filter: "blur(1.5px)",
  }),
  animate: { y: "0em", opacity: 1, filter: "blur(0px)" },
  exit: (dir: number) => ({
    y: dir >= 0 ? "-0.55em" : "0.55em",
    opacity: 0,
    filter: "blur(1.5px)",
  }),
}

function parseComparableNumber(raw: string | number): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null
  const cleaned = raw.trim().replace(/,/g, "")
  const match = /^([+-]?\d+(?:\.\d+)?)\s*([kKmMbBtT])?/.exec(cleaned)
  if (!match) return null
  const base = Number.parseFloat(match[1]!)
  if (!Number.isFinite(base)) return null
  const unit = match[2]?.toLowerCase()
  const mul =
    unit === "k"
      ? 1e3
      : unit === "m"
        ? 1e6
        : unit === "b"
          ? 1e9
          : unit === "t"
            ? 1e12
            : 1
  return base * mul
}

export interface NumberFlowMetricProps {
  value: string | number
  className?: string
  /** 仅按字符级纵向滚轮过渡（数字变化平滑翻牌，符号与单位保持静止） */
  title?: string
}

/**
 * 零依赖轻量机械数字滚轮（SSOT）：
 * - 全程 `tabular-nums` + `leading-none items-baseline` 防宽度与基线抖动；
 * - 感知增减方向（增大自下而上滚入，减小自上而下滚入）；
 * - `prefers-reduced-motion: reduce` 自动降级为瞬时切换。
 */
export function NumberFlowMetric({
  value,
  className,
  title,
}: NumberFlowMetricProps) {
  const shouldReduceMotion = useReducedMotion()
  const text = String(value)
  const numericValue = parseComparableNumber(value)
  const [previous, setPrevious] = React.useState({ value: numericValue, direction: 1 })
  const direction = numericValue !== null && previous.value !== null && numericValue !== previous.value
    ? numericValue > previous.value ? 1 : -1
    : previous.direction
  if (!Object.is(previous.value, numericValue)) {
    setPrevious({ value: numericValue, direction })
  }

  if (shouldReduceMotion) {
    return (
      <span
        data-slot="number-flow-metric"
        title={title}
        className={cn("inline-flex items-baseline leading-none tabular-nums", className)}
      >
        {text}
      </span>
    )
  }

  const chars = Array.from(text)
  return (
    <span
      data-slot="number-flow-metric"
      aria-label={text}
      title={title}
      className={cn("inline-flex items-baseline leading-none tabular-nums", className)}
    >
      {chars.map((char, idx) => {
        const keyPos = chars.length - idx
        const isDigit = /\d/.test(char)
        if (!isDigit) {
          return (
            <span key={`s-${keyPos}-${char}`} aria-hidden="true" className="leading-none">
              {char}
            </span>
          )
        }
        return (
          <span
            key={`d-${keyPos}`}
            aria-hidden="true"
            className="relative inline-flex h-[1.2em] items-baseline justify-center overflow-hidden leading-[1.2]"
          >
            <AnimatePresence mode="popLayout" initial={false} custom={direction}>
              <m.span
                key={char}
                custom={direction}
                variants={DIGIT_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
                transition={DIGIT_SPRING}
                className="inline-block leading-none"
              >
                {char}
              </m.span>
            </AnimatePresence>
          </span>
        )
      })}
    </span>
  )
}
