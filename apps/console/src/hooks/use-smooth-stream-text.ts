import * as React from "react"
import {
  advanceStreamCharIndex,
  shouldBypassStreamPacer,
} from "@/lib/stream-pacing"

function readPrefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function readWindowInactive(): boolean {
  if (typeof document === "undefined") return false
  return document.hidden || document.documentElement.dataset.windowInactive === "1"
}

/**
 * 自适应 rAF 流式吐字节拍器：
 * - 正常活跃期以 68 chars/s 基线 + 0.22s 弹性追赶 + 单帧封顶 18 字平滑推进；
 * - `!active` / 并发降载 / 减弱动效 / 窗口失焦不可见 / 积压 > 600 字 / 非纯追加时 0ms 旁路瞬平；
 * - 追平后立即停止 rAF（空闲 0 CPU）。
 */
export function useSmoothStreamText({
  text,
  active = true,
  bypass = false,
}: {
  text: string
  active?: boolean
  bypass?: boolean
}): string {
  const [reducedMotion, setReducedMotion] = React.useState(readPrefersReducedMotion)
  const [windowInactive, setWindowInactive] = React.useState(readWindowInactive)
  const effectiveBypass = bypass || reducedMotion || windowInactive

  const [displayedLen, setDisplayedLen] = React.useState(() =>
    effectiveBypass || !active ? text.length : 0
  )
  const displayedLenRef = React.useRef(displayedLen)
  React.useLayoutEffect(() => { displayedLenRef.current = displayedLen })
  const prevTextRef = React.useRef(text)
  const targetTextRef = React.useRef(text)
  React.useLayoutEffect(() => { targetTextRef.current = text })

  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    const onChange = () => setReducedMotion(mq.matches)
    onChange()
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])

  React.useEffect(() => {
    if (typeof document === "undefined") return
    const sync = () => {
      const inactive = readWindowInactive()
      setWindowInactive(inactive)
      // 后台返场时同帧瞬平残余缓冲，避免慢慢补播旧字
      if (!inactive && displayedLenRef.current < targetTextRef.current.length) {
        const snapLen = targetTextRef.current.length
        displayedLenRef.current = snapLen
        setDisplayedLen(snapLen)
      }
    }
    document.addEventListener("visibilitychange", sync)
    const mo =
      typeof MutationObserver === "function"
        ? new MutationObserver(sync)
        : null
    mo?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-window-inactive"],
    })
    return () => {
      document.removeEventListener("visibilitychange", sync)
      mo?.disconnect()
    }
  }, [])

  React.useEffect(() => {
    const prevText = prevTextRef.current
    prevTextRef.current = text

    if (
      shouldBypassStreamPacer({
        active,
        bypass: effectiveBypass,
        prevText,
        nextText: text,
        currentLen: displayedLenRef.current,
      })
    ) {
      if (displayedLenRef.current !== text.length) {
        displayedLenRef.current = text.length
        setDisplayedLen(text.length)
      }
      return
    }

    if (displayedLenRef.current >= text.length) return

    let rafId = 0
    let lastTs = 0
    const tick = (ts: number) => {
      const target = targetTextRef.current
      const current = displayedLenRef.current
      if (current >= target.length) {
        rafId = 0
        return
      }
      const dtMs = lastTs === 0 ? 16.67 : ts - lastTs
      lastTs = ts
      const nextLen = advanceStreamCharIndex(target, current, dtMs)
      if (nextLen !== current) {
        displayedLenRef.current = nextLen
        setDisplayedLen(nextLen)
      }
      if (nextLen < target.length) {
        rafId = window.requestAnimationFrame(tick)
      } else {
        rafId = 0
      }
    }

    rafId = window.requestAnimationFrame(tick)
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [text, active, effectiveBypass])

  if (effectiveBypass || !active || displayedLen >= text.length) {
    return text
  }
  return text.slice(0, displayedLen)
}
