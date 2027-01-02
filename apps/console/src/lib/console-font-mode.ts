import * as React from "react"

export const CONSOLE_FONT_MODE_STORAGE_KEY = "rcodexConsoleFontMode"
export const CONSOLE_FONT_MODE_CHANGE_EVENT = "rcodex:font-mode-change"

export type ConsoleFontMode = "enhanced" | "system"
export type ConsoleDetectedPlatform = "mac" | "win" | "other"

/** 读取界面字体模式（已固化为 enhanced，忽略历史 system 缓存）。 */
export function readConsoleFontMode(): ConsoleFontMode {
  return "enhanced"
}

/** 识别当前桌面平台（排除报告 MacIntel 的触控 iPad）。 */
export function detectConsolePlatform(): ConsoleDetectedPlatform {
  if (typeof document !== "undefined") {
    const preset = document.documentElement.dataset.platform
    if (preset === "mac" || preset === "win") return preset
  }
  if (typeof navigator === "undefined") return "other"
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const platform = nav.userAgentData?.platform || nav.platform || ""
  if (
    /^Mac/i.test(platform) &&
    !(nav.maxTouchPoints > 1) &&
    !/iPhone|iPad|iPod|Android/i.test(nav.userAgent)
  ) {
    return "mac"
  }
  if (/^Win/i.test(platform) || /Windows/i.test(nav.userAgent)) {
    return "win"
  }
  return "other"
}

/** 将界面字体模式固化同步到根元素 data-font-mode="enhanced"。 */
export function applyConsoleFontMode(_mode: ConsoleFontMode = "enhanced"): void {
  void _mode
  if (typeof document === "undefined") return
  document.documentElement.dataset.fontMode = "enhanced"
}

/** 固化写入 enhanced（将历史 system 缓存归位）并广播变更。 */
export function writeConsoleFontMode(_mode: ConsoleFontMode = "enhanced"): void {
  applyConsoleFontMode(_mode)
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(CONSOLE_FONT_MODE_STORAGE_KEY, "enhanced")
  } catch {
    // 隐私模式或存储受限时仍保留当前会话生效态
  }
  window.dispatchEvent(
    new CustomEvent<ConsoleFontMode>(CONSOLE_FONT_MODE_CHANGE_EVENT, {
      detail: "enhanced",
    })
  )
}

/** 响应式订阅界面字体模式（已固化为 enhanced）。 */
export function useConsoleFontMode(): [ConsoleFontMode, (mode: ConsoleFontMode) => void] {
  const [mode, setModeState] = React.useState<ConsoleFontMode>("enhanced")

  React.useEffect(() => {
    applyConsoleFontMode("enhanced")
    const sync = () => setModeState("enhanced")
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === CONSOLE_FONT_MODE_STORAGE_KEY) sync()
    }
    window.addEventListener(CONSOLE_FONT_MODE_CHANGE_EVENT, sync)
    window.addEventListener("storage", onStorage)
    return () => {
      window.removeEventListener(CONSOLE_FONT_MODE_CHANGE_EVENT, sync)
      window.removeEventListener("storage", onStorage)
    }
  }, [])

  const setMode = React.useCallback((_next: ConsoleFontMode) => {
    setModeState("enhanced")
    writeConsoleFontMode(_next)
  }, [])

  return [mode, setMode]
}
