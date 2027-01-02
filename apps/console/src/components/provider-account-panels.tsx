import * as React from "react"
import { AccountTierBadge } from "@/components/account-tier-badge"
import { SubscriptionExpiryLabel } from "@/components/subscription-expiry-label"
import { resolveAccountTier } from "@/lib/account-tier"
import { formatVersionLabel } from "@/lib/version-label"
import { QuotaAccountRefresh } from "@/components/quota-account-refresh"
import { useQuotaSummary } from "@/lib/use-quota-summary"
import {
  DownloadIcon,
  ExternalLinkIcon,
  LogInIcon,
  LogOutIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react"
import {
  AccountCooldownBadges,
  AutoFailoverToggleRow,
} from "@/components/account-cooldown-controls"
import { ConfirmAlertDialog } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { GatewayApiError } from "@/lib/gateway-api"
import { useI18n } from "@/lib/i18n"
import {
  platformApi,
  type AntigravityAccountItem,
  type AntigravityAccountState,
  type AntigravityQuotaSnapshot,
  type OfficialCodexAccountSlot,
  type OfficialCodexAccountState,
  type ProviderConfigItem,
  type QuotaSummaryItem,
  type RuntimeStatusInfo,
} from "@/lib/platform-api"
import {
  clampQuotaPercent,
  getRemainingQuotaBarClass,
} from "@/lib/quota-meter"
import {
  quotaItemError,
  getQuotaCacheState,
  matchCodexQuotaSummaryItem,
  resolveAccountCooldowns,
  resolveCodexResetCreditsAvailable,
  resolveRateLimitWindowLabel,
} from "@/lib/quota-summary"
import { cn } from "@/lib/utils"

const RUNTIME_SOURCE_LABELS: Record<string, string> = {
  managed: "Gateway 托管",
  bundled: "内置",
  system: "本机已装",
  env: "自定义路径",
  none: "未安装",
}

export function runtimeIdForProviderType(providerType: string): string {
  if (providerType === "codex" || providerType === "openai-compatible") return "codex"
  if (providerType === "claude-code") return "claude-code"
  if (providerType === "pi-agent") return "pi-agent"
  if (providerType === "antigravity") return "antigravity"
  if (providerType === "deveco-code") return "deveco-code"
  return ""
}

/**
 * 统一运行时状态横幅：显示 CLI/SDK 版本与来源，支持按需一键安装、检查更新与免重启更新。
 */
export function ProviderRuntimeBanner({
  providerType,
  runtime: externalRuntime,
  onReady,
  onManageCenter,
}: {
  providerType: string
  runtime?: RuntimeStatusInfo | null
  onReady?: (runtime: RuntimeStatusInfo) => void
  onManageCenter?: () => void
}) {
  const runtimeId = runtimeIdForProviderType(providerType)
  const [fetchedRuntime, setFetchedRuntime] = React.useState<RuntimeStatusInfo | null>(null)
  const [checking, setChecking] = React.useState(false)
  const [installing, setInstalling] = React.useState(false)
  const [statusNote, setStatusNote] = React.useState("")

  const loadRuntime = React.useCallback(
    async (checkUpdate = false) => {
      if (!runtimeId) return
      if (checkUpdate) setChecking(true)
      try {
        const resp = await platformApi.getRuntime(runtimeId, checkUpdate)
        setFetchedRuntime(resp.runtime ?? null)
        setStatusNote("")
      } catch {
        setFetchedRuntime(null)
      } finally {
        if (checkUpdate) setChecking(false)
      }
    },
    [runtimeId]
  )

  React.useEffect(() => {
    setFetchedRuntime(null)
    setStatusNote("")
    if (runtimeId && externalRuntime === undefined) {
      void loadRuntime(false)
    }
  }, [runtimeId, externalRuntime, loadRuntime])

  const runtime = fetchedRuntime ?? externalRuntime ?? null
  if (!runtimeId || !runtime) return null

  const sourceLabel = RUNTIME_SOURCE_LABELS[runtime.source || ""] || runtime.source || ""
  const versionText = formatVersionLabel(runtime.version) || "已安装"
  const hasUpdate = Boolean(
    runtime.installed &&
      runtime.canUpdate &&
      runtime.latestVersion &&
      runtime.version &&
      runtime.latestVersion !== runtime.version
  )
  const busy = installing || checking || Boolean(runtime.installing)

  async function handleAction() {
    if (!runtime || busy) return
    const action = runtime.installed ? "update" : "install"
    setInstalling(true)
    setStatusNote(
      action === "update"
        ? "正在后台更新，完成后自动生效…"
        : "正在下载并启用，完成后自动生效…"
    )
    try {
      const resp =
        action === "update"
          ? await platformApi.updateRuntime(runtimeId)
          : await platformApi.installRuntime(runtimeId)
      const next = resp.runtime ?? runtime
      setFetchedRuntime(next)
      setStatusNote("")
      if (next.installed) {
        const nextVer = formatVersionLabel(next.version)
        toast.add({
          title: `${next.label}${nextVer ? ` ${nextVer}` : ""} 已就绪`,
          type: "success",
        })
        onReady?.(next)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "操作失败，请检查网络连接后重试"
      setStatusNote(msg)
      toast.add({ title: "运行时操作失败", description: msg, type: "error" })
    } finally {
      setInstalling(false)
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl tonal-surface px-4 py-2.5 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={
              !runtime.installed
                ? "size-1.5 shrink-0 rounded-full bg-warning"
                : hasUpdate
                  ? "size-1.5 shrink-0 rounded-full bg-info"
                  : "size-1.5 shrink-0 rounded-full bg-success"
            }
          />
          <span className="font-medium text-foreground">{runtime.label}</span>
          <span className="font-mono text-muted-foreground tabular-nums">
            {runtime.installed ? versionText : "未安装"}
            {hasUpdate ? ` → ${formatVersionLabel(runtime.latestVersion)}` : ""}
          </span>
          {runtime.installed && sourceLabel && (
            <span className="text-muted-foreground">· {sourceLabel}</span>
          )}
        </div>
        {(statusNote || (!runtime.installed && runtime.note)) && (
          <span className="text-[11px] text-muted-foreground">
            {statusNote || runtime.note}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {!onManageCenter && runtime.id !== "deveco-code" && (
          <>
            {runtime.installed && !hasUpdate && runtime.canUpdate && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => loadRuntime(true)}
              >
                {checking ? <Spinner className="size-3" /> : <RefreshCwIcon className="size-3" />}
                检查更新
              </Button>
            )}
            {(!runtime.installed || hasUpdate) && (
              <Button
                type="button"
                size="xs"
                variant={runtime.installed ? "secondary" : "default"}
                disabled={busy}
                onClick={handleAction}
              >
                {installing ? <Spinner className="size-3" /> : <DownloadIcon className="size-3" />}
                {installing
                  ? runtime.installed
                    ? "正在更新…"
                    : "正在安装…"
                  : !runtime.installed
                    ? "一键安装"
                    : `更新到 ${formatVersionLabel(runtime.latestVersion)}`}
              </Button>
            )}
          </>
        )}
        {onManageCenter && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={onManageCenter}
            className="text-muted-foreground hover:text-foreground"
          >
            管理 CLI →
          </Button>
        )}
      </div>
    </div>
  )
}

function isCodexBusyError(err: unknown): boolean {
  if (err instanceof GatewayApiError) {
    if (err.code === "codex_provider_runtime_busy") return true
    if (err.status === 409 && /busy|正在使用|正在执行/i.test(err.message)) return true
  }
  const text = err instanceof Error ? err.message : String(err ?? "")
  return /codex_provider_runtime_busy|runtime_busy/i.test(text)
}

/**
 * 官方 Codex（ChatGPT 多账号槽位）设备码授权、切号、备注维护与退出面板。
 */
export function OfficialCodexAccountPanel({ provider }: { provider: ProviderConfigItem }) {
  const { isEnglish } = useI18n()
  const [account, setAccount] = React.useState<OfficialCodexAccountState | null>(null)
  const [statusText, setStatusText] = React.useState(
    "使用 ChatGPT 账号登录官方 Codex，无需填写 API Key。"
  )
  const [busyWarning, setBusyWarning] = React.useState("")
  const [pending, setPending] = React.useState<{
    loginId: string
    verificationUrl: string
    userCode: string
    accountId?: string
    mode?: "active" | "new"
  } | null>(null)
  const [newAccountLabel, setNewAccountLabel] = React.useState("")
  const newAccountLabelRef = React.useRef("")
  const pendingRef = React.useRef(pending)
  React.useLayoutEffect(() => {
    newAccountLabelRef.current = newAccountLabel
    pendingRef.current = pending
  }, [newAccountLabel, pending])

  const [editingLabelId, setEditingLabelId] = React.useState<string | null>(null)
  const [editingLabelValue, setEditingLabelValue] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [switchingAccountId, setSwitchingAccountId] = React.useState<string | null>(null)
  const [togglingAutoFailover, setTogglingAutoFailover] = React.useState(false)
  const [clearingCooldownKey, setClearingCooldownKey] = React.useState<string | null>(null)
  const [logoutConfirmOpen, setLogoutConfirmOpen] = React.useState(false)
  const [removeTarget, setRemoveTarget] = React.useState<OfficialCodexAccountSlot | null>(null)

  const pollRef = React.useRef<number | null>(null)
  const disabled = !provider.enabled

  const quota = useQuotaSummary(!disabled, provider.id)
  const { starting, items, loading: quotaLoading, error: quotaError, load: loadQuotaSummary } = quota
  const quotaItems = items ?? []

  const stopPolling = React.useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current)
      pollRef.current = null
    }
  }, [])

  const applyPending = React.useCallback(
    (raw?: {
      loginId?: string
      verificationUrl?: string
      userCode?: string
      accountId?: string
      mode?: "active" | "new"
    } | null) => {
      if (!raw?.loginId || !raw?.verificationUrl || !raw?.userCode) {
        return false
      }
      try {
        const parsed = new URL(raw.verificationUrl)
        if (parsed.protocol !== "https:" || parsed.hostname !== "auth.openai.com") {
          return false
        }
        setPending({
          loginId: raw.loginId,
          verificationUrl: parsed.href,
          userCode: raw.userCode,
          accountId: raw.accountId,
          mode: raw.mode,
        })
        return true
      } catch {
        return false
      }
    },
    []
  )

  const applyAccountSnapshot = React.useCallback(
    (next: OfficialCodexAccountState) => {
      setAccount(next)
      if (next.loggedIn) {
        const parts = [
          `官方账号已登录${next.email ? ` · ${next.email}` : ""}`,
          next.planType?.trim() || "",
        ].filter(Boolean)
        setStatusText(parts.join(" · "))
      } else {
        setStatusText("尚未登录官方账号")
      }
      if (next.pendingLogin) {
        applyPending(next.pendingLogin)
      }
    },
    [applyPending]
  )

  const readAccount = React.useCallback(async () => {
    try {
      const next = await platformApi.getCodexAccount(provider.id)
      setBusyWarning("")

      const activePending = pendingRef.current
      const pendingGone = activePending && !next.pendingLogin
      const targetSlotLoggedIn = activePending?.accountId
        ? next.accounts?.some((s) => s.id === activePending.accountId && s.loggedIn === true)
        : next.loggedIn === true

      if (activePending && (pendingGone || (activePending.mode !== "new" && targetSlotLoggedIn))) {
        const pendingLabel = newAccountLabelRef.current.trim()
        const targetId = activePending.accountId || next.activeAccountId
        setPending(null)
        setNewAccountLabel("")
        stopPolling()
        if (pendingLabel && targetId) {
          try {
            await platformApi.setCodexAccountLabel(provider.id, pendingLabel, targetId)
            const refreshed = await platformApi.getCodexAccount(provider.id)
            applyAccountSnapshot(refreshed)
            return
          } catch {
            // 备注保存失败不阻断已完成的登录态展示
          }
        }
      }

      applyAccountSnapshot(next)
    } catch (err) {
      setStatusText(
        disabled
          ? "官方 Codex 未启用，请先开启上方开关后再登录。"
          : err instanceof Error
            ? err.message
            : "暂时无法读取账号状态，请重试。"
      )
    }
  }, [provider.id, disabled, stopPolling, applyAccountSnapshot])

  React.useEffect(() => {
    setPending(null)
    setNewAccountLabel("")
    setEditingLabelId(null)
    setBusyWarning("")
    stopPolling()
    void readAccount()
    return stopPolling
  }, [readAccount, stopPolling])

  async function handleStartLogin(mode: "active" | "new" = "active", accountId?: string) {
    if (busy || disabled || pending) return
    setBusy(true)
    setBusyWarning("")
    try {
      const res = await platformApi.startCodexLogin(provider.id, {
        mode,
        ...(accountId ? { accountId } : {}),
      })
      if (!applyPending({ ...res, mode: res.mode ?? mode })) {
        throw new Error("授权地址校验失败")
      }
      setNewAccountLabel("")
      setStatusText(
        mode === "new"
          ? "已生成新增账号授权码，请在浏览器打开授权页面并输入授权码。"
          : "打开授权页面并输入授权码，完成后此处会自动更新。"
      )
      const deadline = Date.now() + 10 * 60 * 1000
      stopPolling()
      pollRef.current = window.setInterval(() => {
        if (Date.now() > deadline) {
          stopPolling()
          setPending(null)
          setStatusText("授权已超时，请重新登录。")
          return
        }
        void readAccount()
      }, 3000)
    } catch (err) {
      if (isCodexBusyError(err)) {
        const msg = "官方 Codex 正在执行任务，请先等待或中止当前任务后再修改登录状态。"
        setBusyWarning(msg)
        toast.add({ title: "官方 Codex 正在运行中", description: msg, type: "warning" })
      } else {
        setStatusText(
          err instanceof Error ? err.message : "无法发起官方登录，请确认没有正在执行的任务后重试。"
        )
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleCancel() {
    if (!pending || busy) return
    setBusy(true)
    try {
      await platformApi.cancelCodexLogin(provider.id, pending.loginId)
      stopPolling()
      setPending(null)
      setNewAccountLabel("")
      setStatusText(account?.loggedIn ? "已取消新增授权。" : "已取消授权。")
    } catch (err) {
      setStatusText(err instanceof Error ? err.message : "取消授权失败")
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveRowLabel(accountId: string) {
    if (busy || disabled) return
    const nextLabel = editingLabelValue.trim()
    setBusy(true)
    try {
      await platformApi.setCodexAccountLabel(provider.id, nextLabel, accountId)
      setAccount((prev) => {
        if (!prev?.accounts) return prev
        return {
          ...prev,
          accounts: prev.accounts.map((acc) =>
            acc.id === accountId ? { ...acc, label: nextLabel, accountLabel: nextLabel } : acc
          ),
        }
      })
      setEditingLabelId(null)
      toast.add({ title: "账号备注已保存", type: "success" })
    } catch (err) {
      toast.add({
        title: "保存账号备注失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setBusy(false)
    }
  }

  async function handlePriority(accountId: string, value: string) {
    if (anyBusy || disabled) return
    setBusy(true)
    try {
      const { priority } = await platformApi.setCodexAccountPriority(
        provider.id, accountId, value === "" ? null : Number(value)
      )
      setAccount((prev) => prev?.accounts ? {
        ...prev,
        accounts: prev.accounts.map((slot) =>
          slot.id === accountId ? { ...slot, priority: priority ?? undefined } : slot
        ),
      } : prev)
    } catch (err) {
      toast.add({
        title: isEnglish ? "Could not save failover priority" : "保存切号优先级失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      })
    } finally {
      setBusy(false)
    }
  }

  async function handleSwitchAccount(accountId: string) {
    if (busy || disabled || switchingAccountId) return
    setSwitchingAccountId(accountId)
    setBusyWarning("")
    try {
      const next = await platformApi.switchCodexAccount(provider.id, accountId)
      if (Array.isArray(next.accounts) || next.activeAccountId !== undefined) {
        applyAccountSnapshot(next)
      } else {
        await readAccount()
      }
      toast.add({ title: "已切换当前官方 Codex 账号", type: "success" })
    } catch (err) {
      if (isCodexBusyError(err)) {
        const msg = "官方 Codex 正在执行任务，已保留当前生效账号，请等待任务结束后再切换。"
        setBusyWarning(msg)
        toast.add({ title: "暂时无法切换账号", description: msg, type: "warning" })
      } else {
        const msg = err instanceof Error ? err.message : "切换账号失败，请稍后重试"
        toast.add({ title: "切换账号失败", description: msg, type: "error" })
      }
    } finally {
      setSwitchingAccountId(null)
    }
  }

  async function handleConfirmRemoveAccount() {
    if (!removeTarget || busy) return
    const target = removeTarget
    setBusy(true)
    setBusyWarning("")
    try {
      const next = await platformApi.removeCodexAccount(provider.id, target.id)
      setRemoveTarget(null)
      if (Array.isArray(next.accounts) || next.activeAccountId !== undefined) {
        applyAccountSnapshot(next)
      } else {
        await readAccount()
      }
      toast.add({ title: "已移除该 Codex 账号槽位", type: "info" })
    } catch (err) {
      if (isCodexBusyError(err)) {
        const msg = "官方 Codex 正在执行任务，请结束当前任务后再移除账号。"
        setBusyWarning(msg)
        setRemoveTarget(null)
        toast.add({ title: "无法移除账号", description: msg, type: "warning" })
      } else {
        toast.add({
          title: "移除账号失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          type: "error",
        })
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleAutoFailover(enabled: boolean) {
    if (busy || disabled || togglingAutoFailover) return
    setTogglingAutoFailover(true)
    try {
      const next = await platformApi.setCodexAutoFailover(provider.id, enabled)
      applyAccountSnapshot(next)
      toast.add({
        title: enabled ? "已开启额度受限自动切号" : "已关闭额度受限自动切号",
        type: "success",
      })
    } catch (err) {
      toast.add({
        title: "更新自动切号开关失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setTogglingAutoFailover(false)
    }
  }

  async function handleClearCooldown(accountId: string, scopeKey: string) {
    const token = `${accountId}:${scopeKey}`
    if (busy || disabled || clearingCooldownKey) return
    setClearingCooldownKey(token)
    try {
      const next = await platformApi.clearCodexCooldown(provider.id, accountId, scopeKey)
      if (Array.isArray(next.accounts) || next.activeAccountId !== undefined) {
        applyAccountSnapshot(next)
      } else {
        await readAccount()
      }
      toast.add({ title: "已解除该账号冷却状态", type: "success" })
    } catch (err) {
      toast.add({
        title: "解除冷却失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setClearingCooldownKey(null)
    }
  }

  async function handleLogout() {
    if (busy || !account?.loggedIn) return
    setBusy(true)
    setBusyWarning("")
    try {
      const next = await platformApi.logoutCodexAccount(
        provider.id,
        account.activeAccountId || undefined
      )
      setLogoutConfirmOpen(false)
      if (next && (Array.isArray(next.accounts) || next.loggedIn !== undefined)) {
        applyAccountSnapshot(next)
      } else {
        await readAccount()
      }
      toast.add({ title: "已退出官方 Codex 账号", type: "info" })
    } catch (err) {
      if (isCodexBusyError(err)) {
        const msg = "官方 Codex 正在执行任务，请结束当前任务后再退出登录。"
        setBusyWarning(msg)
        setLogoutConfirmOpen(false)
        toast.add({ title: "暂时无法退出", description: msg, type: "warning" })
      } else {
        const msg = err instanceof Error ? err.message : "退出失败，请结束当前任务后重试。"
        setStatusText(msg)
        toast.add({ title: "退出账号失败", description: msg, type: "error" })
      }
    } finally {
      setBusy(false)
    }
  }

  const loggedIn = account?.loggedIn === true
  const activeQuota = matchCodexQuotaSummaryItem(quotaItems, provider.id, {
    id: account?.activeAccountId || "default",
    isDefault: true,
  })
  const accounts = Array.isArray(account?.accounts) ? account.accounts : []
  const loggedInCount = accounts.filter(
    (acc) => acc.loggedIn ?? (acc.id === account?.activeAccountId ? loggedIn : Boolean(acc.hasCredentials))
  ).length
  const anyBusy =
    busy ||
    switchingAccountId !== null ||
    togglingAutoFailover ||
    clearingCooldownKey !== null

  return (
    <div className="flex flex-col gap-3 rounded-xl tonal-surface p-4">
      {quotaError && <p role="alert" className="text-xs text-destructive">{quotaError}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold">ChatGPT 官方账号</span>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                loggedIn ? "bg-success" : "bg-muted-foreground/35"
              )}
            />
            {accounts.length > 0 ? (
              isEnglish ? (
                <span data-i18n-ignore="true">
                  {loggedInCount}/{accounts.length} active
                </span>
              ) : (
                <span>
                  {loggedInCount}/{accounts.length} 已登录
                </span>
              )
            ) : (
              <span>{loggedIn ? account?.planType || "已登录" : "未登录"}</span>
            )}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {!pending && (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={anyBusy || disabled}
              onClick={() => void handleStartLogin("new")}
              className="h-6.5 bg-secondary px-2 text-[11.5px]"
            >
              <PlusIcon className="size-3" />
              <span>新增账号</span>
            </Button>
          )}
          {(accounts.length > 0 || loggedIn) && !pending && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={anyBusy || disabled || starting}
              onClick={() => {
                void readAccount()
                void loadQuotaSummary(true)
              }}
              className="h-6.5 px-2 text-[11.5px] text-muted-foreground hover:text-foreground"
            >
              <RefreshCwIcon className={cn("size-3", quotaLoading && "animate-spin")} />
              <span>刷新额度</span>
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={anyBusy || disabled}
            onClick={() => void readAccount()}
            className="h-6.5 px-2 text-[11.5px] text-muted-foreground hover:text-foreground"
          >
            <RefreshCwIcon className="size-3" />
            <span>刷新状态</span>
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">{statusText}</p>

      {loggedInCount >= 2 && (
        <AutoFailoverToggleRow
          enabled={account?.autoFailoverEnabled ?? true}
          busy={togglingAutoFailover}
          disabled={busy || disabled || switchingAccountId !== null}
          onToggle={(nextEnabled) => void handleToggleAutoFailover(nextEnabled)}
        />
      )}

      {busyWarning && (
        <div className="rounded-lg bg-warning-soft px-3 py-2 text-[11.5px] text-warning-foreground">
          {busyWarning}
        </div>
      )}

      {pending && (
        <div className="flex flex-col gap-2.5 rounded-lg bg-muted p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-foreground">
              {pending.mode === "new" ? "正在授权新增账号" : "正在授权登录当前账号"}
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => void handleCancel()}
              className="h-6 px-2 text-[11px] text-muted-foreground"
            >
              <XIcon className="size-3" />
              <span>取消授权</span>
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-[11px] text-muted-foreground">一次性授权码</span>
              <code className="font-mono text-sm font-semibold tracking-wider">
                {pending.userCode}
              </code>
            </div>
            <a
              href={pending.verificationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <span>打开授权页面</span>
              <ExternalLinkIcon className="size-3" />
            </a>
          </div>
          <Input
            value={newAccountLabel}
            onChange={(e) => setNewAccountLabel(e.target.value)}
            maxLength={64}
            placeholder="可选：为该账号设置备注（如个人号 / 工作号）"
            disabled={busy || disabled}
            className="h-8 text-xs"
          />
        </div>
      )}

      {accounts.length > 0 ? (
        <div className="flex flex-col rounded-lg bg-muted">
          {accounts.map((acc) => {
            const isActive = account?.activeAccountId
              ? acc.id === account.activeAccountId
              : acc.isActive === true
            const accLoggedIn =
              acc.loggedIn ?? (isActive ? loggedIn : Boolean(acc.hasCredentials))
            const rawSlotLabel = acc.label?.trim() || acc.accountLabel?.trim() || ""
            const displayLabel =
              rawSlotLabel ||
              acc.email?.trim() ||
              (acc.isDefault ? (isEnglish ? "Default Account" : "默认账号") : acc.id)
            const isEditingThis = editingLabelId === acc.id
            const isSwitchingThis = switchingAccountId === acc.id
            const cooldowns = resolveAccountCooldowns(acc)
            const clearingScopeForRow =
              clearingCooldownKey?.startsWith(`${acc.id}:`) === true
                ? clearingCooldownKey.slice(acc.id.length + 1)
                : null
            const quotaItem = matchCodexQuotaSummaryItem(quotaItems, provider.id, acc)
            const quotaCache = quotaItem ? getQuotaCacheState(quotaItem) : undefined
            const checkedAgo = formatRelativeCheckedAt(quotaCache?.checkedAt, isEnglish)

            const tier = resolveAccountTier(acc.planType)
            const current = isActive && accLoggedIn
            const subscriptionUntil = accLoggedIn
              ? (acc.subscriptionActiveUntil || quotaItem?.snapshot?.subscriptionActiveUntil)
              : undefined
            return (
              <div key={acc.id} className={cn("min-w-0 p-3", current && tier?.level === "ultra" && "account-tier-active")}>
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full",
                      cooldowns.length ? "bg-warning" : current ? "bg-success" : "bg-muted-foreground/45")} />
                    {isEditingThis ? (
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                        <Input
                          value={editingLabelValue}
                          onChange={(e) => setEditingLabelValue(e.target.value)}
                          maxLength={64}
                          disabled={anyBusy || disabled}
                          placeholder="输入账号备注"
                          className="h-6.5 w-40 max-w-full px-2 text-xs"
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="secondary"
                          disabled={anyBusy || disabled}
                          onClick={() => void handleSaveRowLabel(acc.id)}
                          className="h-6.5 px-2 text-[11px]"
                        >
                          保存
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={anyBusy}
                          onClick={() => setEditingLabelId(null)}
                          className="h-6.5 px-1.5 text-[11px]"
                        >
                          取消
                        </Button>
                      </div>
                    ) : (
                      <>
                        <span title={displayLabel} className="truncate text-sm font-semibold text-foreground">
                          {displayLabel}
                        </span>
                        <button
                          type="button"
                          disabled={anyBusy || disabled}
                          onClick={() => {
                            setEditingLabelId(acc.id)
                            setEditingLabelValue(rawSlotLabel)
                          }}
                          aria-label={`编辑 ${displayLabel} 备注`}
                          title="编辑账号备注"
                          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                        >
                          <PencilIcon className="size-3" />
                        </button>
                      </>
                    )}
                  </div>
                  {!isEditingThis && <AccountTierBadge tier={tier} accountId={acc.id} />}
                </div>
                <div className="mt-1 flex min-h-8 flex-wrap items-center justify-between gap-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {!accLoggedIn ? <span>未登录</span> : current ?
                      <span className="font-semibold text-success-foreground">当前生效</span> :
                      acc.isDefault && <span>默认</span>}
                    {subscriptionUntil && (
                      <SubscriptionExpiryLabel
                        iso={subscriptionUntil}
                        isEnglish={isEnglish}
                        className="text-xs"
                      />
                    )}
                    {checkedAgo && <span data-i18n-ignore="true">{checkedAgo}</span>}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
                    <label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      {isEnglish ? "Failover" : "切号优先级"}
                      <select
                        aria-label={isEnglish ? `${displayLabel} failover priority` : `${displayLabel} 切号优先级`}
                        className="h-7 cursor-pointer rounded-md bg-background px-1.5 text-foreground disabled:opacity-50"
                        disabled={anyBusy || disabled}
                        value={acc.priority ?? ""}
                        onChange={(event) => void handlePriority(acc.id, event.target.value)}
                      >
                        <option value="0">{isEnglish ? "First" : "优先"}</option>
                        <option value="">{isEnglish ? "Normal" : "默认"}</option>
                        {acc.priority !== undefined && acc.priority !== 0 && acc.priority !== 1000 && (
                          <option value={acc.priority}>{acc.priority}</option>
                        )}
                        <option value="1000">{isEnglish ? "Last" : "置底"}</option>
                      </select>
                    </label>
                    {accLoggedIn && <QuotaAccountRefresh item={quotaItem} {...quota} />}
                    {!isActive && accLoggedIn && (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        disabled={anyBusy || disabled}
                        onClick={() => void handleSwitchAccount(acc.id)}
                        className="order-last h-7.5 rounded-full px-3 text-xs font-semibold"
                      >
                        {isSwitchingThis && <Spinner className="size-3" />}
                        <span>设为当前</span>
                      </Button>
                    )}
                    {!accLoggedIn && !pending && (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        disabled={anyBusy || disabled}
                        onClick={() => void handleStartLogin("active", acc.id)}
                        className="h-6.5 px-2 text-[11px]"
                      >
                        <LogInIcon className="size-3" />
                        <span>登录账号</span>
                      </Button>
                    )}
                    {!acc.isDefault && (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={anyBusy || disabled}
                        onClick={() => setRemoveTarget(acc)}
                        aria-label="删除账号槽位"
                        title="删除账号槽位"
                        className="size-6.5 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2Icon className="size-3" />
                      </Button>
                    )}
                  </div>
                </div>
                <AccountCooldownBadges
                  cooldowns={cooldowns}
                  clearingScopeKey={clearingScopeForRow}
                  disabled={anyBusy || disabled}
                  onClearCooldown={(scopeKey) => void handleClearCooldown(acc.id, scopeKey)}
                />
                <CodexQuotaRowGrid
                  item={quotaItem}
                  loading={quotaLoading}
                  loggedIn={accLoggedIn}
                />
              </div>
            )
          })}
        </div>
      ) : loggedIn ? (
        <div className="rounded-lg bg-muted p-3">
          <QuotaAccountRefresh item={activeQuota} {...quota} />
          <CodexQuotaRowGrid
            item={activeQuota}
            loading={quotaLoading}
            loggedIn={loggedIn}
          />
        </div>
      ) : (
        !pending && (
          <div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={anyBusy || disabled}
              onClick={() => void handleStartLogin("active")}
            >
              <LogInIcon data-icon="inline-start" />
              <span>登录官方账号</span>
            </Button>
          </div>
        )
      )}

      {loggedIn && !pending && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={anyBusy || disabled}
            onClick={() => void handleStartLogin("active", account?.activeAccountId)}
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <LogInIcon className="size-3.5" />
            <span>重新授权当前账号</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={anyBusy || disabled}
            onClick={() => setLogoutConfirmOpen(true)}
            className="h-7 px-2 text-xs text-destructive hover:text-destructive"
          >
            <LogOutIcon className="size-3.5" />
            <span>退出当前账号</span>
          </Button>
        </div>
      )}

      <ConfirmAlertDialog
        open={logoutConfirmOpen}
        onOpenChange={setLogoutConfirmOpen}
        title="退出官方 Codex 账号"
        description="确定退出当前官方 Codex 账号吗？退出后需重新完成 OAuth 授权才能使用该账号。"
        confirmLabel="确认退出"
        pending={busy}
        onConfirm={() => void handleLogout()}
      />

      <ConfirmAlertDialog
        open={Boolean(removeTarget)}
        onOpenChange={(open) => {
          if (!open && !busy) setRemoveTarget(null)
        }}
        title="删除官方 Codex 账号槽位"
        description={`确定移除 Codex 账号「${
          removeTarget?.label || removeTarget?.accountLabel || removeTarget?.email || removeTarget?.id || ""
        }」吗？其本地凭据将被清理，默认账号槽位不受影响。`}
        confirmLabel="确认删除"
        pending={busy}
        onConfirm={() => void handleConfirmRemoveAccount()}
      />
    </div>
  )
}

/** 官方 Codex 多账号同屏 5h / 周窗口额度与可重置次数展示（对齐 Antigravity 进度条样式）。 */
function CodexQuotaRowGrid({
  item,
  loading,
  loggedIn,
}: {
  item?: QuotaSummaryItem
  loading: boolean
  loggedIn: boolean
}) {
  const { isEnglish } = useI18n()

  if (!loggedIn) {
    return (
      <p className="mt-1.5 text-[11px] text-muted-foreground">
        尚未完成 ChatGPT 授权登录，无法读取额度。
      </p>
    )
  }

  const refreshing = item ? getQuotaCacheState(item).refreshing : loading
  if (refreshing && !item?.snapshot?.windows?.length) {
    return (
      <p className="mt-1.5 text-[11px] text-muted-foreground">
        正在读取账号额度…
      </p>
    )
  }

  const rowError = item ? quotaItemError(item) : ""
  if (rowError && (!item?.snapshot?.windows || item.snapshot.windows.length === 0)) {
    return (
      <p className="mt-1.5 text-[11px] text-destructive">
        {rowError}
      </p>
    )
  }

  const windows = Array.isArray(item?.snapshot?.windows) ? item.snapshot.windows : []
  const resetCredits = resolveCodexResetCreditsAvailable(item)

  if (windows.length === 0) {
    return (
      <p className="mt-1.5 text-[11px] text-muted-foreground">
        暂未返回 5h / 周额度数据，可点击上方刷新额度。
      </p>
    )
  }

  return (
    <div className="mt-2 flex flex-col gap-1.5">
      {refreshing && <span className="text-[11px] text-muted-foreground">刷新中</span>}
      {rowError && <span className="text-[11px] text-destructive">{rowError}</span>}
      <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
        {windows.map((win, wi) => {
          const used = clampQuotaPercent(win.usedPercent)
          const rem = 100 - used
          const winLabel = resolveRateLimitWindowLabel(win, isEnglish)
          const resetText =
            win.resetsAt !== undefined && win.resetsAt !== null
              ? formatQuotaResetCountdown(
                  typeof win.resetsAt === "number"
                    ? new Date(win.resetsAt > 1e12 ? win.resetsAt : win.resetsAt * 1000).toISOString()
                    : win.resetsAt,
                  isEnglish
                )
              : ""
          const barColor = getRemainingQuotaBarClass(rem)

          return (
            <div key={`${win.period || "win"}-${win.windowDurationMins || wi}-${wi}`} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
                <span className="truncate">
                  {isEnglish ? (
                    <span data-i18n-ignore="true">
                      {winLabel} · {rem}% left ({used}% used)
                    </span>
                  ) : (
                    <span>{`${winLabel} · 剩余 ${rem}% · 已用 ${used}%`}</span>
                  )}
                </span>
                {resetText ? (
                  <span className="shrink-0">
                    {isEnglish ? (
                      <span data-i18n-ignore="true">Resets {resetText}</span>
                    ) : (
                      <span>重置 {resetText}</span>
                    )}
                  </span>
                ) : rem >= 100 ? (
                  <span className="shrink-0">满额</span>
                ) : null}
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn("h-full rounded-full transition-[width,background-color] duration-[var(--rc-motion-fast)] motion-reduce:transition-none", barColor)}
                  style={{ width: `${rem}%` }}
                />
              </div>
            </div>
          )
        })}
      </div>
      {resetCredits !== undefined && (
        <span className="text-[11px] text-muted-foreground tabular-nums">
          {isEnglish ? (
            <span data-i18n-ignore="true">Reset credits: {resetCredits}</span>
          ) : (
            <span>{`可用重置次数：${resetCredits}`}</span>
          )}
        </span>
      )}
    </div>
  )
}

function isAntigravityBusyError(err: unknown): boolean {
  if (err instanceof GatewayApiError) {
    if (err.code === "antigravity_runtime_busy") return true
    if (err.status === 409 && /busy|正在执行任务/i.test(err.message)) return true
  }
  const text = err instanceof Error ? err.message : String(err ?? "")
  return /antigravity_runtime_busy/i.test(text)
}

function formatQuotaResetCountdown(resetTime?: string, isEnglish = false): string {
  if (!resetTime || !resetTime.trim()) return ""
  const ms = Date.parse(resetTime)
  if (!Number.isFinite(ms) || ms <= 86_400_000) return ""
  const diffMin = Math.max(0, Math.round((ms - Date.now()) / 60_000))
  if (diffMin < 60) return isEnglish ? `${diffMin}m` : `${diffMin}分`
  const hours = Math.floor(diffMin / 60)
  const mins = diffMin % 60
  if (hours < 24) {
    return mins > 0
      ? isEnglish
        ? `${hours}h ${mins}m`
        : `${hours}时${mins}分`
      : isEnglish
        ? `${hours}h`
        : `${hours}时`
  }
  const days = Math.floor(hours / 24)
  return isEnglish ? `${days}d ${hours % 24}h` : `${days}天${hours % 24}时`
}

function formatRelativeCheckedAt(iso?: string, isEnglish = false): string {
  if (!iso) return ""
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ""
  const diffMin = Math.max(0, Math.round((Date.now() - ms) / 60_000))
  if (diffMin < 1) return isEnglish ? "just now" : "刚刚"
  if (diffMin < 60) return isEnglish ? `${diffMin}m ago` : `${diffMin} 分钟前`
  const hours = Math.floor(diffMin / 60)
  if (hours < 24) return isEnglish ? `${hours}h ago` : `${hours} 小时前`
  return new Date(ms).toLocaleDateString()
}

function AntigravityQuotaRowGrid({
  quota,
  quotaCheckedAt,
  loggedIn,
}: {
  quota?: AntigravityQuotaSnapshot
  quotaCheckedAt?: string
  loggedIn: boolean
}) {
  const { isEnglish } = useI18n()
  const groups = Array.isArray(quota?.groups) ? quota.groups : []

  if (!loggedIn) {
    return (
      <p className="mt-1.5 text-[11px] text-muted-foreground">
        尚未完成 Google 授权登录，无法读取模型额度。
      </p>
    )
  }

  if (groups.length === 0) {
    return (
      <p className="mt-1.5 text-[11px] text-muted-foreground">
        {quota?.note ||
          (quotaCheckedAt
            ? "暂未返回模型组额度数据，可点击右侧刷新。"
            : "点击刷新即可同屏拉取该账号的模型额度。")}
      </p>
    )
  }

  return (
    <div className="mt-2 grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
      {groups.map((group, gi) => {
        const buckets = Array.isArray(group.buckets) ? group.buckets : []
        if (buckets.length === 0) return null
        // 优先展示首个额度窗口（如 5h / weekly），其余窗口紧随其后紧凑呈现
        return (
          <div key={`${group.name || "group"}-${gi}`} className="flex flex-col gap-1">
            {group.name && (
              <div className="truncate text-[11px] font-medium text-foreground/85">
                {group.name}
              </div>
            )}
            {buckets.map((bucket, bi) => {
              const rem = clampQuotaPercent(bucket.remainingPercent)
              const winLabel =
                bucket.window === "weekly"
                  ? isEnglish
                    ? "Weekly"
                    : "周额度"
                  : bucket.window === "5h"
                    ? "5h"
                    : bucket.window || bucket.name || ""
              const resetText = formatQuotaResetCountdown(bucket.resetTime, isEnglish)
              const barColor = getRemainingQuotaBarClass(rem)

              return (
                <div key={`${bucket.id || bi}`} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
                    <span className="truncate">
                      {winLabel ? `${winLabel} · ` : ""}
                      {isEnglish ? (
                        <span data-i18n-ignore="true">{rem}% left</span>
                      ) : (
                        <span>剩余 {rem}%</span>
                      )}
                    </span>
                    {resetText ? (
                      <span className="shrink-0">
                        {isEnglish ? (
                          <span data-i18n-ignore="true">Resets {resetText}</span>
                        ) : (
                          <span>重置 {resetText}</span>
                        )}
                      </span>
                    ) : rem >= 100 ? (
                      <span className="shrink-0">满额</span>
                    ) : null}
                  </div>
                  <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn("h-full rounded-full transition-[width,background-color] duration-[var(--rc-motion-fast)] motion-reduce:transition-none", barColor)}
                      style={{ width: `${rem}%` }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

/**
 * Antigravity CLI（Google 多账号）OAuth 授权、账号切换、备注维护与同屏额度对比面板。
 */
export function AntigravityAccountPanel({ provider }: { provider: ProviderConfigItem }) {
  const { isEnglish } = useI18n()
  const [state, setState] = React.useState<AntigravityAccountState | null>(null)
  const [statusText, setStatusText] = React.useState("使用 Google 账号登录 Antigravity CLI。")
  const [busyWarning, setBusyWarning] = React.useState("")
  const [pending, setPending] = React.useState<{
    loginId: string
    verificationUrl: string
    accountId?: string
    mode?: "active" | "new"
  } | null>(null)
  const [codeInput, setCodeInput] = React.useState("")
  const [newAccountLabel, setNewAccountLabel] = React.useState("")
  const [singleLabelInput, setSingleLabelInput] = React.useState("")
  const [editingLabelId, setEditingLabelId] = React.useState<string | null>(null)
  const [editingLabelValue, setEditingLabelValue] = React.useState("")

  const [busy, setBusy] = React.useState(false)
  const [switchingAccountId, setSwitchingAccountId] = React.useState<string | null>(null)
  const [refreshingQuotaTarget, setRefreshingQuotaTarget] = React.useState<string | null>(null)
  const [togglingAutoFailover, setTogglingAutoFailover] = React.useState(false)
  const [clearingCooldownKey, setClearingCooldownKey] = React.useState<string | null>(null)
  const [logoutConfirmOpen, setLogoutConfirmOpen] = React.useState(false)
  const [removeTarget, setRemoveTarget] = React.useState<AntigravityAccountItem | null>(null)
  const disabled = !provider.enabled

  const applyPending = React.useCallback(
    (raw?: {
      loginId?: string
      verificationUrl?: string
      accountId?: string
      mode?: "active" | "new"
    } | null) => {
      if (!raw?.loginId || !raw?.verificationUrl) {
        setPending(null)
        setCodeInput("")
        return false
      }
      try {
        const parsed = new URL(raw.verificationUrl)
        if (parsed.protocol !== "https:" || parsed.hostname !== "accounts.google.com") {
          return false
        }
        setPending({
          loginId: raw.loginId,
          verificationUrl: parsed.href,
          accountId: raw.accountId,
          mode: raw.mode,
        })
        return true
      } catch {
        return false
      }
    },
    []
  )

  const applyStateSnapshot = React.useCallback(
    (next: AntigravityAccountState) => {
      setState(next)
      setSingleLabelInput(next.accountLabel || "")
      if (next.installed === false) {
        setStatusText("尚未安装 Antigravity CLI，请先点击上方一键安装后再登录。")
      } else if (next.loggedIn) {
        const parts = [
          "Antigravity 账号已登录",
          next.tierName?.trim(),
          formatVersionLabel(next.version),
        ].filter(Boolean)
        setStatusText(parts.join(" · "))
      } else {
        setStatusText("尚未登录 Antigravity 账号")
      }
      if (next.pendingLogin) applyPending(next.pendingLogin)
      else setPending(null)
    },
    [applyPending]
  )

  const readAccount = React.useCallback(
    async (forceRefresh = false) => {
      if (disabled) {
        setStatusText("Antigravity CLI 未启用，请先开启上方开关后再登录。")
        return
      }
      try {
        const next = await platformApi.getAntigravityAccount(provider.id, forceRefresh)
        setBusyWarning("")
        applyStateSnapshot(next)
      } catch (err) {
        setStatusText(err instanceof Error ? err.message : "暂时无法读取账号状态，请重试。")
      }
    },
    [provider.id, disabled, applyStateSnapshot]
  )

  React.useEffect(() => {
    setPending(null)
    setCodeInput("")
    setNewAccountLabel("")
    setEditingLabelId(null)
    setBusyWarning("")
    void readAccount(false)
  }, [readAccount])

  const installed = state?.installed !== false
  const loggedIn = state?.loggedIn === true
  const accounts = Array.isArray(state?.accounts) ? state.accounts : []
  const loggedInCount = accounts.filter(
    (acc) => acc.loggedIn ?? (acc.id === state?.activeAccountId ? loggedIn : Boolean(acc.hasCredentials))
  ).length

  async function handleStartLogin(mode: "active" | "new" = "active") {
    if (busy || disabled || !installed || pending) return
    setBusy(true)
    setBusyWarning("")
    try {
      const res = await platformApi.startAntigravityLogin(provider.id, { mode })
      if (!applyPending({ ...res, mode: res.mode ?? mode })) {
        throw new Error("授权链接校验失败")
      }
      setNewAccountLabel("")
      setStatusText(
        mode === "new"
          ? "已生成新增账号授权链接，请在浏览器完成 Google 登录后回填授权码。"
          : "授权链接已生成，请在浏览器完成 Google 登录后回填授权码或回调链接。"
      )
    } catch (err) {
      if (isAntigravityBusyError(err)) {
        const msg = "Antigravity CLI 正在执行任务，请先等待或中止当前任务后再修改登录状态。"
        setBusyWarning(msg)
        toast.add({ title: "Antigravity CLI 正在运行中", description: msg, type: "warning" })
      } else {
        setStatusText(err instanceof Error ? err.message : "无法发起授权登录，请稍后重试。")
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmitCode() {
    if (busy || disabled || !pending) return
    const code = codeInput.trim()
    if (!code) {
      setStatusText("请粘贴完整的授权码或授权落地页链接。")
      return
    }
    setBusy(true)
    setBusyWarning("")
    try {
      const labelToSave = newAccountLabel.trim()
      await platformApi.submitAntigravityLogin(
        provider.id,
        pending.loginId,
        code,
        labelToSave || undefined
      )
      setPending(null)
      setCodeInput("")
      setNewAccountLabel("")
      toast.add({ title: "Antigravity 账号已登录", type: "success" })
      await readAccount(true)
    } catch (err) {
      if (isAntigravityBusyError(err)) {
        const msg = "Antigravity CLI 正在执行任务，请结束当前任务后再提交授权。"
        setBusyWarning(msg)
        toast.add({ title: "Antigravity CLI 正在运行中", description: msg, type: "warning" })
      } else {
        setPending(null)
        setStatusText(err instanceof Error ? err.message : "授权验证失败，请重新发起授权。")
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleCancel() {
    if (!pending || busy) return
    setBusy(true)
    try {
      await platformApi.cancelAntigravityLogin(provider.id, pending.loginId)
      setPending(null)
      setCodeInput("")
      setNewAccountLabel("")
      setStatusText(loggedIn ? "Antigravity 账号已登录" : "已取消授权。")
    } catch (err) {
      setStatusText(err instanceof Error ? err.message : "取消授权失败")
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveSingleLabel() {
    if (busy || disabled || !loggedIn) return
    setBusy(true)
    try {
      const res = await platformApi.setAntigravityAccountLabel(
        provider.id,
        singleLabelInput.trim()
      )
      setSingleLabelInput(res.accountLabel || "")
      toast.add({ title: "账号备注已保存", type: "success" })
    } catch (err) {
      toast.add({
        title: "保存账号备注失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveRowLabel(accountId: string) {
    if (busy || disabled) return
    const nextLabel = editingLabelValue.trim()
    setBusy(true)
    try {
      await platformApi.setAntigravityAccountLabel(provider.id, nextLabel, accountId)
      setState((prev) => {
        if (!prev?.accounts) return prev
        return {
          ...prev,
          accounts: prev.accounts.map((acc) =>
            acc.id === accountId ? { ...acc, label: nextLabel, accountLabel: nextLabel } : acc
          ),
        }
      })
      setEditingLabelId(null)
      toast.add({ title: "账号备注已保存", type: "success" })
    } catch (err) {
      toast.add({
        title: "保存账号备注失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setBusy(false)
    }
  }

  async function handleSwitchAccount(accountId: string) {
    if (busy || disabled || switchingAccountId) return
    setSwitchingAccountId(accountId)
    setBusyWarning("")
    try {
      const next = await platformApi.switchAntigravityAccount(provider.id, accountId)
      if (Array.isArray(next.accounts) || next.activeAccountId) {
        applyStateSnapshot(next)
      } else {
        await readAccount(true)
      }
      toast.add({ title: "已切换当前 Antigravity 账号", type: "success" })
    } catch (err) {
      if (isAntigravityBusyError(err)) {
        // 409 运行中保护：保持原 activeAccountId 不变并明确提示
        const msg = "Antigravity CLI 正在执行对话或工具调用，已保留当前生效账号，请等待任务结束后再切换。"
        setBusyWarning(msg)
        toast.add({ title: "暂时无法切换账号", description: msg, type: "warning" })
      } else {
        const msg = err instanceof Error ? err.message : "切换账号失败，请稍后重试"
        toast.add({ title: "切换账号失败", description: msg, type: "error" })
      }
    } finally {
      setSwitchingAccountId(null)
    }
  }

  async function handleRefreshQuotas(accountId?: string) {
    if (busy || disabled || refreshingQuotaTarget !== null) return
    setRefreshingQuotaTarget(accountId ?? "__all__")
    setBusyWarning("")
    try {
      const next = await platformApi.refreshAntigravityQuotas(provider.id, accountId)
      if (Array.isArray(next.accounts) || next.loggedIn !== undefined) {
        applyStateSnapshot(next)
      } else {
        await readAccount(true)
      }
      toast.add({
        title: accountId ? "已刷新该账号额度" : "已刷新全部账号额度",
        type: "success",
      })
    } catch (err) {
      if (isAntigravityBusyError(err)) {
        const msg = "Antigravity CLI 正在执行任务，部分额度探针暂被占用，请稍后再试。"
        setBusyWarning(msg)
        toast.add({ title: "刷新额度失败", description: msg, type: "warning" })
      } else {
        toast.add({
          title: "刷新额度失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          type: "error",
        })
      }
    } finally {
      setRefreshingQuotaTarget(null)
    }
  }

  async function handleConfirmRemoveAccount() {
    if (!removeTarget || busy) return
    const target = removeTarget
    setBusy(true)
    setBusyWarning("")
    try {
      const next = await platformApi.removeAntigravityAccount(provider.id, target.id)
      setRemoveTarget(null)
      if (Array.isArray(next.accounts) || next.activeAccountId !== undefined) {
        applyStateSnapshot(next)
      } else {
        await readAccount(true)
      }
      toast.add({ title: "已移除该 Antigravity 账号槽位", type: "info" })
    } catch (err) {
      if (isAntigravityBusyError(err)) {
        const msg = "Antigravity CLI 正在执行任务，请结束当前任务后再移除账号。"
        setBusyWarning(msg)
        setRemoveTarget(null)
        toast.add({ title: "无法移除账号", description: msg, type: "warning" })
      } else {
        toast.add({
          title: "移除账号失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          type: "error",
        })
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleAutoFailover(enabled: boolean) {
    if (busy || disabled || togglingAutoFailover) return
    setTogglingAutoFailover(true)
    try {
      const next = await platformApi.setAntigravityAutoFailover(provider.id, enabled)
      applyStateSnapshot(next)
      toast.add({
        title: enabled ? "已开启额度受限自动切号" : "已关闭额度受限自动切号",
        type: "success",
      })
    } catch (err) {
      toast.add({
        title: "更新自动切号开关失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setTogglingAutoFailover(false)
    }
  }

  async function handleClearCooldown(accountId: string, scopeKey: string) {
    const token = `${accountId}:${scopeKey}`
    if (busy || disabled || clearingCooldownKey) return
    setClearingCooldownKey(token)
    try {
      const next = await platformApi.clearAntigravityCooldown(provider.id, accountId, scopeKey)
      if (Array.isArray(next.accounts) || next.activeAccountId !== undefined) {
        applyStateSnapshot(next)
      } else {
        await readAccount(true)
      }
      toast.add({ title: "已解除该账号冷却状态", type: "success" })
    } catch (err) {
      toast.add({
        title: "解除冷却失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setClearingCooldownKey(null)
    }
  }

  async function handleLogout() {
    if (busy || !loggedIn) return
    setBusy(true)
    setBusyWarning("")
    try {
      await platformApi.logoutAntigravityAccount(provider.id)
      setLogoutConfirmOpen(false)
      setPending(null)
      await readAccount(true)
      toast.add({ title: "已退出当前 Antigravity 账号", type: "info" })
    } catch (err) {
      if (isAntigravityBusyError(err)) {
        const msg = "Antigravity CLI 正在执行任务，请结束当前任务后再退出登录。"
        setBusyWarning(msg)
        setLogoutConfirmOpen(false)
        toast.add({ title: "暂时无法退出", description: msg, type: "warning" })
      } else {
        const msg = err instanceof Error ? err.message : "退出失败，请结束当前任务后重试。"
        setStatusText(msg)
        toast.add({ title: "退出账号失败", description: msg, type: "error" })
      }
    } finally {
      setBusy(false)
    }
  }

  const anyBusy =
    busy ||
    switchingAccountId !== null ||
    refreshingQuotaTarget !== null ||
    togglingAutoFailover ||
    clearingCooldownKey !== null

  return (
    <div className="flex flex-col gap-3 rounded-xl tonal-surface p-4">
      {/* 顶栏：极简无外框状态指示 + 全局操作 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold">Google / Antigravity 账号</span>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                loggedIn ? "bg-success" : "bg-muted-foreground/35"
              )}
            />
            {accounts.length > 0 ? (
              isEnglish ? (
                <span data-i18n-ignore="true">
                  {loggedInCount}/{accounts.length} active
                </span>
              ) : (
                <span>
                  {loggedInCount}/{accounts.length} 已登录
                </span>
              )
            ) : (
              <span>{loggedIn ? state?.tierName || "已登录" : "未登录"}</span>
            )}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {installed && !pending && (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={anyBusy || disabled}
              onClick={() => void handleStartLogin("new")}
              className="h-6.5 bg-secondary px-2 text-[11.5px]"
            >
              <PlusIcon className="size-3" />
              <span>新增账号</span>
            </Button>
          )}
          {installed && (accounts.length > 0 || loggedIn) && !pending && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={anyBusy || disabled}
              onClick={() => void handleRefreshQuotas()}
              className="h-6.5 px-2 text-[11.5px] text-muted-foreground hover:text-foreground"
            >
              <RefreshCwIcon
                className={cn("size-3", refreshingQuotaTarget === "__all__" && "animate-spin")}
              />
              <span>刷新全部额度</span>
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={anyBusy || disabled}
            onClick={() => void readAccount(true)}
            className="h-6.5 px-2 text-[11.5px] text-muted-foreground hover:text-foreground"
          >
            <RefreshCwIcon className="size-3" />
            <span>刷新状态</span>
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">{statusText}</p>

      {loggedInCount >= 2 && (
        <AutoFailoverToggleRow
          enabled={state?.autoFailoverEnabled ?? true}
          busy={togglingAutoFailover}
          disabled={busy || disabled || switchingAccountId !== null || refreshingQuotaTarget !== null}
          onToggle={(nextEnabled) => void handleToggleAutoFailover(nextEnabled)}
        />
      )}

      {busyWarning && (
        <div className="rounded-lg bg-warning-soft px-3 py-2 text-[11.5px] text-warning-foreground">
          {busyWarning}
        </div>
      )}

      {/* OAuth 授权进行中面板 */}
      {pending && (
        <div className="flex flex-col gap-2.5 rounded-lg bg-muted p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-foreground">
              {pending.mode === "new" ? "正在授权新增账号" : "正在授权登录当前账号"}
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => void handleCancel()}
              className="h-6 px-2 text-[11px] text-muted-foreground"
            >
              <XIcon className="size-3" />
              <span>取消授权</span>
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={pending.verificationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <span>打开 Google 授权页面</span>
              <ExternalLinkIcon className="size-3" />
            </a>
            <span className="text-[11px] text-muted-foreground">
              登录完成后将页面授权码或完整回调链接粘贴到下方
            </span>
          </div>
          <Input
            value={newAccountLabel}
            onChange={(e) => setNewAccountLabel(e.target.value)}
            maxLength={64}
            placeholder="可选：为该账号设置备注（如个人号 / 工作号）"
            disabled={busy || disabled}
            className="h-8 text-xs"
          />
          <div className="flex items-center gap-2">
            <Input
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
              placeholder="粘贴授权码或授权落地页链接"
              disabled={busy || disabled}
              className="h-8 flex-1 text-xs"
            />
            <Button
              type="button"
              size="sm"
              disabled={busy || disabled || !codeInput.trim()}
              onClick={() => void handleSubmitCode()}
            >
              提交授权码
            </Button>
          </div>
        </div>
      )}

      {/* 多账号同屏列表与额度对比 */}
      {accounts.length > 0 ? (
        <div className="flex flex-col rounded-lg bg-muted">
          {accounts.map((acc) => {
            const isActive = state?.activeAccountId
              ? acc.id === state.activeAccountId
              : false
            const accLoggedIn = acc.loggedIn ?? (isActive ? loggedIn : Boolean(acc.hasCredentials))
            const displayLabel =
              acc.label?.trim() ||
              acc.accountLabel?.trim() ||
              (acc.isDefault ? (isEnglish ? "Default Account" : "默认账号") : acc.id)
            const isEditingThis = editingLabelId === acc.id
            const isSwitchingThis = switchingAccountId === acc.id
            const isRefreshingThis = refreshingQuotaTarget === acc.id
            const checkedAgo = formatRelativeCheckedAt(
              acc.quotaCheckedAt || acc.quota?.fetchedAt,
              isEnglish
            )
            const cooldowns = resolveAccountCooldowns(acc)
            const clearingScopeForRow =
              clearingCooldownKey?.startsWith(`${acc.id}:`) === true
                ? clearingCooldownKey.slice(acc.id.length + 1)
                : null

            const tier = resolveAccountTier(acc.tierName)
            const current = isActive && accLoggedIn
            return (
              <div key={acc.id} className={cn("min-w-0 p-3", current && tier?.level === "ultra" && "account-tier-active")}>
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full",
                      cooldowns.length ? "bg-warning" : current ? "bg-success" : "bg-muted-foreground/45")} />
                    {isEditingThis ? (
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                        <Input
                          value={editingLabelValue}
                          onChange={(e) => setEditingLabelValue(e.target.value)}
                          maxLength={64}
                          disabled={anyBusy || disabled}
                          placeholder="输入账号备注"
                          className="h-6.5 w-40 max-w-full px-2 text-xs"
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="secondary"
                          disabled={anyBusy || disabled}
                          onClick={() => void handleSaveRowLabel(acc.id)}
                          className="h-6.5 px-2 text-[11px]"
                        >
                          保存
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={anyBusy}
                          onClick={() => setEditingLabelId(null)}
                          className="h-6.5 px-1.5 text-[11px]"
                        >
                          取消
                        </Button>
                      </div>
                    ) : (
                      <>
                        <span title={displayLabel} className="truncate text-sm font-semibold text-foreground">
                          {displayLabel}
                        </span>
                        <button
                          type="button"
                          disabled={anyBusy || disabled}
                          onClick={() => {
                            setEditingLabelId(acc.id)
                            setEditingLabelValue(acc.label || acc.accountLabel || "")
                          }}
                          aria-label={`编辑 ${displayLabel} 备注`}
                          title="编辑账号备注"
                          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                        >
                          <PencilIcon className="size-3" />
                        </button>
                      </>
                    )}
                  </div>
                  {!isEditingThis && <AccountTierBadge tier={tier} accountId={acc.id} />}
                </div>
                <div className="mt-1 flex min-h-8 flex-wrap items-center justify-between gap-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {!accLoggedIn ? <span>未登录</span> : current ?
                      <span className="font-semibold text-success-foreground">当前生效</span> :
                      acc.isDefault && <span>默认</span>}
                    {checkedAgo && <span data-i18n-ignore="true">{checkedAgo}</span>}
                      {acc.refreshing || acc.quota?.refreshing ? <span>刷新中</span> :
                        (acc.stale || acc.quota?.stale) && <span>待刷新</span>}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
                    {!isActive && accLoggedIn && (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        disabled={anyBusy || disabled}
                        onClick={() => void handleSwitchAccount(acc.id)}
                        className="order-last h-7.5 rounded-full px-3 text-xs font-semibold"
                      >
                        {isSwitchingThis && <Spinner className="size-3" />}
                        <span>设为当前</span>
                      </Button>
                    )}
                    {isActive && !accLoggedIn && installed && !pending && (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        disabled={anyBusy || disabled}
                        onClick={() => void handleStartLogin("active")}
                        className="h-6.5 px-2 text-[11px]"
                      >
                        <LogInIcon className="size-3" />
                        <span>登录账号</span>
                      </Button>
                    )}
                    {accLoggedIn && (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={anyBusy || disabled}
                        onClick={() => void handleRefreshQuotas(acc.id)}
                        aria-label="刷新该账号额度"
                        title="刷新该账号额度"
                        className="size-6.5 text-muted-foreground hover:text-foreground"
                      >
                        <RefreshCwIcon
                          className={cn("size-3", isRefreshingThis && "animate-spin")}
                        />
                      </Button>
                    )}
                    {!acc.isDefault && (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={anyBusy || disabled}
                        onClick={() => setRemoveTarget(acc)}
                        aria-label="删除账号槽位"
                        title="删除账号槽位"
                        className="size-6.5 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2Icon className="size-3" />
                      </Button>
                    )}
                  </div>
                </div>

                {/* 冷却状态提示与快捷解除 */}
                <AccountCooldownBadges
                  cooldowns={cooldowns}
                  clearingScopeKey={clearingScopeForRow}
                  disabled={anyBusy || disabled}
                  onClearCooldown={(scopeKey) => void handleClearCooldown(acc.id, scopeKey)}
                />

                {/* 同屏额度进度对比 */}
                <AntigravityQuotaRowGrid
                  quota={acc.quota}
                  quotaCheckedAt={acc.quotaCheckedAt}
                  loggedIn={accLoggedIn}
                />
              </div>
            )
          })}
        </div>
      ) : (
        <>
          {/* 单账号兜底展示（未配置多账号列表时） */}
          {installed && loggedIn && !pending && (
            <div className="flex items-center gap-2">
              <Input
                value={singleLabelInput}
                onChange={(e) => setSingleLabelInput(e.target.value)}
                maxLength={64}
                placeholder="可选：当前账号备注（如个人号 / 工作号）"
                disabled={anyBusy || disabled}
                className="h-8 max-w-xs text-xs"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={anyBusy || disabled}
                onClick={() => void handleSaveSingleLabel()}
              >
                保存备注
              </Button>
            </div>
          )}

          {installed && !loggedIn && !pending && (
            <div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={anyBusy || disabled}
                onClick={() => void handleStartLogin("active")}
              >
                <LogInIcon data-icon="inline-start" />
                <span>登录 Google 账号</span>
              </Button>
            </div>
          )}
        </>
      )}

      {/* 底部当前登录账号退出操作 */}
      {installed && loggedIn && !pending && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={anyBusy || disabled}
            onClick={() => void handleStartLogin("active")}
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <LogInIcon className="size-3.5" />
            <span>重新授权当前账号</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={anyBusy || disabled}
            onClick={() => setLogoutConfirmOpen(true)}
            className="h-7 px-2 text-xs text-destructive hover:text-destructive"
          >
            <LogOutIcon className="size-3.5" />
            <span>退出当前账号</span>
          </Button>
        </div>
      )}

      <ConfirmAlertDialog
        open={logoutConfirmOpen}
        onOpenChange={setLogoutConfirmOpen}
        title="退出 Antigravity 账号"
        description="确定退出当前正在使用的 Antigravity 账号吗？退出后需重新完成 Google OAuth 登录。"
        confirmLabel="确认退出"
        pending={busy}
        onConfirm={() => void handleLogout()}
      />

      <ConfirmAlertDialog
        open={Boolean(removeTarget)}
        onOpenChange={(open) => {
          if (!open && !busy) setRemoveTarget(null)
        }}
        title="删除 Antigravity 账号槽位"
        description={`确定移除账号「${
          removeTarget?.label || removeTarget?.accountLabel || removeTarget?.id || ""
        }」吗？其本地凭据目录将被清理，默认账号槽位不受影响。`}
        confirmLabel="确认删除"
        pending={busy}
        onConfirm={() => void handleConfirmRemoveAccount()}
      />
    </div>
  )
}
