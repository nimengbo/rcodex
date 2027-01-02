import * as React from "react"
import {
  AlertCircleIcon,
  CheckIcon,
  Clock3Icon,
  RefreshCwIcon,
  SmartphoneIcon,
  XCircleIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { setGlobalAccountProfile } from "@/lib/account-profile-state"
import {
  GatewayApiError,
  gatewayApi,
  isAbortError,
  safeSvgToDataUrl,
  saveStoredToken,
  type ConsoleQrChallenge,
} from "@/lib/gateway-api"
import { cn } from "@/lib/utils"

type QrPanelState =
  | "loading"
  | "waiting"
  | "scanned"
  | "approved"
  | "expired"
  | "rejected"
  | "rate_limited"
  | "network_error"

const DEFAULT_POLL_INTERVAL_MS = 1500
const DEFAULT_TTL_SECONDS = 120
const MAX_TRANSIENT_POLL_ERRORS = 2
const LOW_TTL_THRESHOLD_SEC = 20

function resolveExpiryMs(raw: number | string | undefined, fallbackSec = DEFAULT_TTL_SECONDS): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw > 1_000_000_000_000 ? raw : raw * 1000
  }
  if (typeof raw === "string" && raw.trim()) {
    const numeric = Number(raw)
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric > 1_000_000_000_000 ? numeric : numeric * 1000
    }
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed
    }
  }
  return Date.now() + fallbackSec * 1000
}

function readQrRetryAfterSec(err: unknown): number {
  if (!(err instanceof GatewayApiError) || err.status !== 429) return 0
  const raw = err.details?.retryAfterSec
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.ceil(raw)
  }
  return 60
}

export function LoginQrPanel({
  cooldownSec,
  onCooldown,
  onUnavailable,
  onSuccess,
  onError,
}: {
  cooldownSec: number
  onCooldown: (seconds: number) => void
  onUnavailable: () => void
  onSuccess: () => void
  onError: (message: string) => void
}) {
  const [state, setState] = React.useState<QrPanelState>("loading")
  const [challenge, setChallenge] = React.useState<ConsoleQrChallenge | null>(null)
  const [remainingSec, setRemainingSec] = React.useState<number>(DEFAULT_TTL_SECONDS)

  const activeChallengeRef = React.useRef<ConsoleQrChallenge | null>(null)
  const expiresAtRef = React.useRef<number>(0)
  const abortRef = React.useRef<AbortController | null>(null)
  const pollTimerRef = React.useRef<number | null>(null)
  const successTimerRef = React.useRef<number | null>(null)
  const pollInFlightRef = React.useRef(false)
  const pollFailuresRef = React.useRef(0)
  const stateRef = React.useRef<QrPanelState>("loading")
  const refreshBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const mountedRef = React.useRef(true)
  const generationRef = React.useRef(0)

  const setPanelState = React.useCallback((next: QrPanelState) => {
    stateRef.current = next
    setState(next)
  }, [])

  const clearPollTimer = React.useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const cleanupInFlight = React.useCallback(() => {
    clearPollTimer()
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
    pollInFlightRef.current = false
  }, [clearPollTimer])

  const stopAll = React.useCallback(() => {
    generationRef.current += 1
    cleanupInFlight()
    if (successTimerRef.current !== null) {
      window.clearTimeout(successTimerRef.current)
      successTimerRef.current = null
    }
  }, [cleanupInFlight])

  const handleUnavailable = React.useCallback(() => {
    stopAll()
    onUnavailable()
  }, [onUnavailable, stopAll])

  const handleRateLimited = React.useCallback(
    (seconds: number) => {
      cleanupInFlight()
      setPanelState("rate_limited")
      onCooldown(seconds)
    },
    [cleanupInFlight, onCooldown, setPanelState]
  )

  const scheduleNextPoll = React.useCallback(
    (generation: number, pollFn: () => void) => {
      clearPollTimer()
      if (!mountedRef.current || generationRef.current !== generation) return
      if (document.visibilityState === "hidden") return
      const current = stateRef.current
      if (current !== "waiting" && current !== "scanned") return
      const interval =
        activeChallengeRef.current?.pollIntervalMs &&
        activeChallengeRef.current.pollIntervalMs >= 500
          ? activeChallengeRef.current.pollIntervalMs
          : DEFAULT_POLL_INTERVAL_MS
      pollTimerRef.current = window.setTimeout(pollFn, interval)
    },
    [clearPollTimer]
  )

  const pollOnce = React.useCallback(
    async function pollOnce(generation: number) {
      if (!mountedRef.current || generationRef.current !== generation) return
      if (pollInFlightRef.current) return
      if (document.visibilityState === "hidden") return
      const active = activeChallengeRef.current
      if (!active) return
      if (Date.now() >= expiresAtRef.current) {
        cleanupInFlight()
        setPanelState("expired")
        return
      }

      const controller = new AbortController()
      abortRef.current = controller
      pollInFlightRef.current = true
      try {
        const res = await gatewayApi.pollConsoleQrChallenge(
          active.challengeId,
          active.pollSecret,
          controller.signal
        )
        if (!mountedRef.current || generationRef.current !== generation) return
        pollFailuresRef.current = 0
        if (res.expiresAt !== undefined) {
          expiresAtRef.current = resolveExpiryMs(res.expiresAt)
        }
        switch (res.status) {
          case "pending":
            setPanelState("waiting")
            scheduleNextPoll(generation, () => void pollOnce(generation))
            return
          case "scanned":
            setPanelState("scanned")
            scheduleNextPoll(generation, () => void pollOnce(generation))
            return
          case "approved":
            if (!res.auth?.token) {
              cleanupInFlight()
              setPanelState("network_error")
              return
            }
            cleanupInFlight()
            setPanelState("approved")
            saveStoredToken(res.auth.token)
            if (res.auth.profile) {
              setGlobalAccountProfile(res.auth.profile)
            }
            successTimerRef.current = window.setTimeout(() => {
              if (mountedRef.current && generationRef.current === generation) {
                onSuccess()
              }
            }, 220)
            return
          case "rejected":
            cleanupInFlight()
            setPanelState("rejected")
            return
          case "expired":
          case "consumed":
            cleanupInFlight()
            setPanelState("expired")
            return
        }
      } catch (err) {
        if (isAbortError(err) || !mountedRef.current || generationRef.current !== generation) {
          return
        }
        if (err instanceof GatewayApiError) {
          if (err.status === 403 && err.code === "lan_direct_required") {
            handleUnavailable()
            return
          }
          if (err.status === 404) {
            cleanupInFlight()
            setPanelState("expired")
            return
          }
          const retryAfter = readQrRetryAfterSec(err)
          if (retryAfter > 0) {
            handleRateLimited(retryAfter)
            return
          }
        }
        pollFailuresRef.current += 1
        if (pollFailuresRef.current <= MAX_TRANSIENT_POLL_ERRORS) {
          scheduleNextPoll(generation, () => void pollOnce(generation))
          return
        }
        cleanupInFlight()
        setPanelState("network_error")
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null
        }
        if (generationRef.current === generation) {
          pollInFlightRef.current = false
        }
      }
    },
    [
      cleanupInFlight,
      handleRateLimited,
      handleUnavailable,
      onSuccess,
      scheduleNextPoll,
      setPanelState,
    ]
  )

  const issueChallenge = React.useCallback(async () => {
    stopAll()
    const generation = generationRef.current
    onError("")
    pollFailuresRef.current = 0
    setPanelState("loading")
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const next = await gatewayApi.createConsoleQrChallenge(controller.signal)
      if (!mountedRef.current || generationRef.current !== generation) return
      activeChallengeRef.current = next
      const expiryMs = resolveExpiryMs(next.expiresAt, next.expiresInSeconds || DEFAULT_TTL_SECONDS)
      expiresAtRef.current = expiryMs
      setChallenge(next)
      setRemainingSec(Math.max(1, Math.ceil((expiryMs - Date.now()) / 1000)))
      setPanelState("waiting")
      scheduleNextPoll(generation, () => void pollOnce(generation))
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current || generationRef.current !== generation) {
        return
      }
      if (err instanceof GatewayApiError) {
        if (err.status === 403 && err.code === "lan_direct_required") {
          handleUnavailable()
          return
        }
        const retryAfter = readQrRetryAfterSec(err)
        if (retryAfter > 0) {
          handleRateLimited(retryAfter)
          return
        }
      }
      setPanelState("network_error")
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
      }
    }
  }, [
    handleRateLimited,
    handleUnavailable,
    onError,
    pollOnce,
    scheduleNextPoll,
    setPanelState,
    stopAll,
  ])

  // 挂载即惰性签发一次；切离/卸载立即 abort 并清理全部定时器。
  React.useEffect(() => {
    mountedRef.current = true
    if (cooldownSec > 0) {
      setPanelState("rate_limited")
    } else {
      void issueChallenge()
    }
    return () => {
      mountedRef.current = false
      stopAll()
    }
    // 仅在首次挂载触发签发，cooldown 恢复由下方 effect 接管。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 限流冷却期间停止轮询并禁用刷新；归零后由用户手动点击重新生成，避免自动重签发再次触发 429。
  React.useEffect(() => {
    if (cooldownSec > 0 && stateRef.current !== "rate_limited") {
      cleanupInFlight()
      setPanelState("rate_limited")
    }
  }, [cleanupInFlight, cooldownSec, setPanelState])

  // 倒计时每秒同步剩余有效期，归零时锁定为过期态防误扫旧码。
  React.useEffect(() => {
    if (state !== "waiting" && state !== "scanned") return
    const timer = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((expiresAtRef.current - Date.now()) / 1000))
      setRemainingSec(left)
      if (left <= 0) {
        cleanupInFlight()
        setPanelState("expired")
      }
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cleanupInFlight, setPanelState, state])

  // 页面隐藏暂停轮询，回前台立即补查一次状态。
  React.useEffect(() => {
    function handleVisibilityChange() {
      const current = stateRef.current
      if (current !== "waiting" && current !== "scanned") return
      if (document.visibilityState === "hidden") {
        clearPollTimer()
        if (abortRef.current) {
          abortRef.current.abort()
          abortRef.current = null
        }
        pollInFlightRef.current = false
        return
      }
      if (Date.now() >= expiresAtRef.current) {
        cleanupInFlight()
        setPanelState("expired")
        return
      }
      void pollOnce(generationRef.current)
    }
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange)
  }, [cleanupInFlight, clearPollTimer, pollOnce, setPanelState])

  // 过期态自动聚焦刷新按钮，方便键盘直接回车重试。
  React.useEffect(() => {
    if (state === "expired") {
      window.requestAnimationFrame(() => {
        refreshBtnRef.current?.focus()
      })
    }
  }, [state])

  const qrImageUrl = React.useMemo(
    () => safeSvgToDataUrl(challenge?.qrSvg),
    [challenge?.qrSvg]
  )

  const hasOldQr = Boolean(qrImageUrl)
  const lowTtl = state === "waiting" && remainingSec <= LOW_TTL_THRESHOLD_SEC
  const showDimmedOldQr =
    hasOldQr &&
    (state === "expired" ||
      state === "rejected" ||
      state === "rate_limited" ||
      state === "network_error")

  return (
    <div className="mx-auto flex w-full flex-col items-center rounded-2xl bg-muted/70 px-5 pt-5 pb-4 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200">
      {/* 固定 200×200 二维码物理画布，亮暗双主题锁定纯白静区确保可扫 */}
      <div
        className={cn(
          "relative grid size-[200px] place-items-center overflow-hidden rounded-xl transition-colors duration-200",
          state === "loading" || (state === "network_error" && !hasOldQr)
            ? "bg-muted"
            : state === "approved"
              ? "bg-success-soft ring-1 ring-success-border"
              : "bg-white p-3 shadow-xs ring-1 ring-black/[0.06] dark:shadow-[0_10px_28px_-10px_rgba(0,0,0,0.55)] dark:ring-white/12"
        )}
      >
        {state === "loading" ? (
          <Spinner className="size-5 text-muted-foreground" />
        ) : state === "approved" ? (
          <div className="grid size-12 place-items-center rounded-full bg-success-soft text-success-foreground ring-1 ring-success-border motion-safe:animate-in motion-safe:zoom-in-95 motion-safe:duration-200">
            <CheckIcon className="size-6" />
          </div>
        ) : hasOldQr ? (
          <img
            src={qrImageUrl}
            alt="控制台扫码登录二维码"
            draggable={false}
            className={cn(
              "size-[176px] select-none transition-opacity duration-200 [image-rendering:pixelated]",
              state === "scanned" && "opacity-25",
              showDimmedOldQr && "pointer-events-none opacity-15 blur-[3px]"
            )}
          />
        ) : null}

        {state === "scanned" && (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="grid size-11 place-items-center rounded-full bg-info-soft text-info-foreground ring-1 ring-info-border motion-safe:animate-in motion-safe:zoom-in-95 motion-safe:duration-200">
              <SmartphoneIcon className="size-5" />
            </div>
          </div>
        )}

        {state === "expired" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-card/88 p-4 text-center backdrop-blur-[2px]">
            <Clock3Icon className="size-5 text-muted-foreground" />
            <span className="text-[13px] font-medium text-foreground">二维码已过期</span>
            <Button
              ref={refreshBtnRef}
              type="button"
              size="sm"
              onClick={() => void issueChallenge()}
              className="h-9 rounded-lg px-3.5 text-xs"
            >
              <RefreshCwIcon data-icon="inline-start" className="size-3.5" />
              <span>刷新二维码</span>
            </Button>
          </div>
        )}

        {state === "rejected" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-card/88 p-4 text-center backdrop-blur-[2px]">
            <XCircleIcon className="size-5 text-destructive-foreground" />
            <span className="text-[13px] font-medium text-foreground">已在手机端拒绝</span>
            <Button
              type="button"
              size="sm"
              onClick={() => void issueChallenge()}
              className="h-9 rounded-lg px-3.5 text-xs"
            >
              <span>重新生成</span>
            </Button>
          </div>
        )}

        {state === "rate_limited" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-card/88 p-4 text-center backdrop-blur-[2px]">
            <Clock3Icon className="size-5 text-warning-foreground" />
            <Button
              type="button"
              size="sm"
              disabled={cooldownSec > 0}
              onClick={() => void issueChallenge()}
              className="h-9 rounded-lg px-3.5 text-xs tabular-nums"
            >
              <span>{cooldownSec > 0 ? `请 ${cooldownSec}s 后重试` : "刷新二维码"}</span>
            </Button>
          </div>
        )}

        {state === "network_error" && (
          <div
            className={cn(
              "flex flex-col items-center justify-center gap-2.5 p-4 text-center",
              hasOldQr && "absolute inset-0 bg-card/88 backdrop-blur-[2px]"
            )}
          >
            <AlertCircleIcon className="size-5 text-destructive-foreground" />
            <span className="text-[13px] font-medium text-foreground">无法连接网关</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => void issueChallenge()}
              className="h-9 rounded-lg px-3.5 text-xs"
            >
              <span>重试</span>
            </Button>
          </div>
        )}
      </div>

      {/* 唯一无框状态行（6px 语义圆点 + 12px 明文 + 等宽倒计时） */}
      <div
        aria-live="polite"
        className="mt-3.5 flex min-h-5 flex-wrap items-center justify-center gap-1.5 text-center text-xs font-medium"
      >
        {state === "loading" && (
          <span className="text-muted-foreground">正在生成二维码…</span>
        )}
        {state === "waiting" && (
          <>
            <span
              aria-hidden="true"
              className={cn("size-1.5 shrink-0 rounded-full", lowTtl ? "bg-warning" : "bg-success")}
            />
            <span className={lowTtl ? "text-warning-foreground" : "text-muted-foreground"}>
              打开 rCodex App 扫码
            </span>
            <span
              aria-hidden="true"
              className={lowTtl ? "text-warning-foreground" : "text-muted-foreground"}
            >
              ·
            </span>
            <span
              className={cn(
                "tabular-nums",
                lowTtl ? "text-warning-foreground" : "text-foreground"
              )}
            >
              {`${remainingSec}s`}
            </span>
          </>
        )}
        {state === "scanned" && (
          <>
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-[var(--brand-dot)]"
            />
            <span className="text-foreground">已扫码，请在手机上确认</span>
          </>
        )}
        {state === "approved" && (
          <>
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
            <span className="text-success-foreground">已授权，正在进入…</span>
          </>
        )}
      </div>
    </div>
  )
}
