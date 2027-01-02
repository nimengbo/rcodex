import * as React from "react"
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  EyeIcon,
  EyeOffIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SendIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import {
  cancelWeChatQrSession,
  createFeishuOfficeChannel,
  createWeChatQrSession,
  createWeComOfficeChannel,
  deleteOfficeChannel,
  fetchOfficeChannels,
  pollWeChatQrSession,
  testOfficeChannel,
  toggleOfficeChannel,
  updateFeishuOfficeChannel,
  updateWeComOfficeChannel,
  type OfficeChannelKind,
  type OfficeChannelPublicItem,
} from "@/office/office-channels-api"
import {
  buildSafeQrImageSrc,
  extractChannelErrorMessage,
  getOfficeChannelMeta,
  validateWeComWebhookUrlClient,
} from "@/office/office-channels-helpers"
import { cn } from "@/lib/utils"

function ChannelBadge({ kind, small = false }: { kind: OfficeChannelKind; small?: boolean }) {
  const toneClass =
    kind === "wechat"
      ? "bg-[var(--office-badge-finance-bg)] text-[var(--office-badge-finance-ink)]"
      : kind === "feishu"
        ? "bg-[var(--office-badge-legal-bg)] text-[var(--office-badge-legal-ink)]"
        : "bg-[var(--office-badge-visual-bg)] text-[var(--office-badge-visual-ink)]"
  const Icon =
    kind === "wechat"
      ? MessageCircleIcon
      : kind === "feishu"
        ? MessageSquareIcon
        : UsersIcon
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        small ? "size-6 rounded-md" : "size-9 rounded-xl",
        toneClass
      )}
    >
      <Icon className={small ? "size-3.5" : "size-4"} />
    </span>
  )
}

function CapabilityPill({ kind }: { kind: OfficeChannelKind }) {
  const meta = getOfficeChannelMeta(kind)
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium",
        meta.isBidirectional
          ? "bg-[var(--office-vermilion-soft)] text-[var(--office-vermilion-text)]"
          : "bg-[var(--office-muted)] text-[var(--office-fg-secondary)]"
      )}
    >
      {meta.capabilityLabel}
    </span>
  )
}

type WeChatQrState =
  | "loading"
  | "ready"
  | "scanned"
  | "expired"
  | "needs_activation"

/**
 * 视图 E · 第 2 项：偏好与设置 → 消息与推送通道（个人微信 / 飞书 / 企业微信群）。
 * - 严格脱敏：永不回显明文密钥或完整机器人地址；
 * - 微信扫码弹窗暗色模式锁定纯白 #FFFFFF 二维码静区；关闭/失焦即停轮询并取消会话；
 * - 飞书前置检测插件就绪态；企微前端+后端双重地址白名单拦截且不清空原输入。
 */
export function OfficeChannelsPanel({
  embedded,
  onOpenSkills,
}: {
  embedded?: "dev" | "office"
  onOpenSkills?: () => void
}) {
  const cardSurface = embedded
    ? embedded === "office" ? "bg-[var(--office-card)]" : "bg-card"
    : "office-card-surface"
  const [channels, setChannels] = React.useState<OfficeChannelPublicItem[]>([])
  const [feishuPluginReady, setFeishuPluginReady] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  const [testingId, setTestingId] = React.useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = React.useState<OfficeChannelPublicItem | null>(null)

  // 微信扫码弹窗 5 态
  const [qrOpen, setQrOpen] = React.useState(false)
  const [qrState, setQrState] = React.useState<WeChatQrState>("loading")
  const [qrSessionId, setQrSessionId] = React.useState("")
  const [qrImageSrc, setQrImageSrc] = React.useState("")
  const [qrFallbackText, setQrFallbackText] = React.useState("")
  const [qrBoundChannelId, setQrBoundChannelId] = React.useState("")
  const [qrRebindChannelId, setQrRebindChannelId] = React.useState<string | undefined>(undefined)
  const [qrCheckingActivation, setQrCheckingActivation] = React.useState(false)
  const qrSessionRef = React.useRef("")
  React.useLayoutEffect(() => { qrSessionRef.current = qrSessionId })

  // 飞书配置抽屉
  const [feishuOpen, setFeishuOpen] = React.useState(false)
  const [feishuEditing, setFeishuEditing] = React.useState<OfficeChannelPublicItem | null>(null)
  const [feishuName, setFeishuName] = React.useState("飞书办公助手")
  const [feishuAppId, setFeishuAppId] = React.useState("")
  const [feishuAppSecret, setFeishuAppSecret] = React.useState("")
  const [feishuSecretVisible, setFeishuSecretVisible] = React.useState(false)
  const [feishuDomain, setFeishuDomain] = React.useState<"feishu" | "lark">("feishu")
  const [feishuAdvOpen, setFeishuAdvOpen] = React.useState(false)
  const [feishuError, setFeishuError] = React.useState("")
  const [feishuSaving, setFeishuSaving] = React.useState(false)
  const [recheckingPlugin, setRecheckingPlugin] = React.useState(false)

  // 企业微信群弹窗
  const [wecomOpen, setWecomOpen] = React.useState(false)
  const [wecomEditing, setWecomEditing] = React.useState<OfficeChannelPublicItem | null>(null)
  const [wecomName, setWecomName] = React.useState("")
  const [wecomUrl, setWecomUrl] = React.useState("")
  const [wecomError, setWecomError] = React.useState("")
  const [wecomSaving, setWecomSaving] = React.useState(false)

  const loadChannels = React.useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const dir = await fetchOfficeChannels()
      setChannels(dir.channels)
      setFeishuPluginReady(dir.capabilities.feishuPluginReady)
      return dir
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void loadChannels()
  }, [loadChannels])

  const cleanupQrSession = React.useCallback(() => {
    const activeSid = qrSessionRef.current
    if (activeSid) {
      qrSessionRef.current = ""
      setQrSessionId("")
      void cancelWeChatQrSession(activeSid)
    }
  }, [])

  const startWeChatQr = React.useCallback(
    async (rebindId?: string) => {
      cleanupQrSession()
      setQrRebindChannelId(rebindId)
      setQrOpen(true)
      setQrState("loading")
      setQrImageSrc("")
      setQrFallbackText("")
      setQrBoundChannelId("")
      try {
        const res = await createWeChatQrSession(rebindId)
        setQrSessionId(res.sessionId)
        setQrImageSrc(buildSafeQrImageSrc(res.qrSvg))
        setQrFallbackText(res.qrUrl)
        setQrState("ready")
      } catch (err) {
        toast.add({
          title: extractChannelErrorMessage(err, "获取登录二维码失败，请稍后重试"),
          type: "warning",
        })
        setQrState("expired")
      }
    },
    [cleanupQrSession]
  )

  // 微信扫码轮询：严格仅在弹窗打开且页面可见且处于等待状态时轮询
  React.useEffect(() => {
    if (!qrOpen || !qrSessionId || (qrState !== "ready" && qrState !== "scanned")) return
    let alive = true
    const pollOnce = () => {
      if (!alive || (typeof document !== "undefined" && document.visibilityState !== "visible")) {
        return
      }
      void pollWeChatQrSession(qrSessionId)
        .then((res) => {
          if (!alive) return
          if (res.status === "scaned" || res.status === "scanned") {
            setQrState("scanned")
            return
          }
          if (res.status === "expired") {
            setQrState("expired")
            setQrSessionId("")
            return
          }
          if (res.status === "confirmed") {
            setQrSessionId("")
            void loadChannels(true)
            if (res.needsActivationMessage && res.channel?.id) {
              setQrBoundChannelId(res.channel.id)
              setQrState("needs_activation")
            } else {
              setQrOpen(false)
              toast.add({ title: "个人微信已连接", type: "success" })
            }
          }
        })
        .catch(() => {
          if (alive) setQrState("expired")
        })
    }
    const timer = window.setInterval(pollOnce, 2200)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [qrOpen, qrSessionId, qrState, loadChannels])

  // 关闭弹窗或组件卸载即停轮询并调取消接口
  React.useEffect(() => {
    if (!qrOpen) {
      cleanupQrSession()
    }
  }, [qrOpen, cleanupQrSession])

  React.useEffect(() => {
    return () => {
      cleanupQrSession()
    }
  }, [cleanupQrSession])

  const handleCheckWeChatActivation = async () => {
    if (qrCheckingActivation) return
    setQrCheckingActivation(true)
    try {
      const dir = await loadChannels(true)
      const target = dir.channels.find((c) => c.id === qrBoundChannelId)
      if (target && !target.needsActivationMessage) {
        setQrOpen(false)
        toast.add({ title: "个人微信已激活并连接", type: "success" })
      } else {
        toast.add({
          title: "尚未收到微信首条消息，请先发一句「你好」后再检测",
          type: "info",
        })
      }
    } finally {
      setQrCheckingActivation(false)
    }
  }

  const openFeishuCreate = () => {
    setFeishuEditing(null)
    setFeishuName("飞书办公助手")
    setFeishuAppId("")
    setFeishuAppSecret("")
    setFeishuSecretVisible(false)
    setFeishuDomain("feishu")
    setFeishuAdvOpen(false)
    setFeishuError("")
    setFeishuOpen(true)
  }

  const openFeishuEdit = (item: OfficeChannelPublicItem) => {
    setFeishuEditing(item)
    setFeishuName(item.name)
    setFeishuAppId(item.feishuAppId ?? "")
    setFeishuAppSecret("")
    setFeishuSecretVisible(false)
    setFeishuDomain("feishu")
    setFeishuAdvOpen(false)
    setFeishuError("")
    setFeishuOpen(true)
  }

  const handleSaveFeishu = async () => {
    if (feishuSaving) return
    const name = feishuName.trim() || "飞书办公助手"
    const appId = feishuAppId.trim()
    const appSecret = feishuAppSecret.trim()
    if (!appId) {
      setFeishuError("请填写应用凭证编号。")
      return
    }
    if (!feishuEditing && !appSecret) {
      setFeishuError("请填写应用密钥。")
      return
    }
    setFeishuError("")
    setFeishuSaving(true)
    try {
      if (feishuEditing) {
        await updateFeishuOfficeChannel(feishuEditing.id, {
          name,
          appId,
          ...(appSecret ? { appSecret } : {}),
          domain: feishuDomain,
        })
      } else {
        await createFeishuOfficeChannel({
          name,
          appId,
          appSecret,
          domain: feishuDomain,
        })
      }
      await loadChannels(true)
      setFeishuOpen(false)
      toast.add({
        title: feishuEditing ? "飞书通道已更新" : "飞书通道已保存并开始连接",
        type: "success",
      })
    } catch (err) {
      setFeishuError(extractChannelErrorMessage(err, "保存失败，请检查飞书应用信息后重试。"))
    } finally {
      setFeishuSaving(false)
    }
  }

  const openWeComCreate = () => {
    setWecomEditing(null)
    setWecomName("")
    setWecomUrl("")
    setWecomError("")
    setWecomOpen(true)
  }

  const openWeComEdit = (item: OfficeChannelPublicItem) => {
    setWecomEditing(item)
    setWecomName(item.name)
    setWecomUrl("")
    setWecomError("")
    setWecomOpen(true)
  }

  const handleSaveWeCom = async () => {
    if (wecomSaving) return
    const name = wecomName.trim() || "企业微信群"
    const url = wecomUrl.trim()
    if (!wecomEditing || url) {
      const urlErr = validateWeComWebhookUrlClient(url)
      if (urlErr) {
        setWecomError(urlErr)
        return
      }
    }
    setWecomError("")
    setWecomSaving(true)
    try {
      if (wecomEditing) {
        await updateWeComOfficeChannel(wecomEditing.id, {
          name,
          ...(url ? { webhookUrl: url } : {}),
        })
      } else {
        await createWeComOfficeChannel({ name, webhookUrl: url })
      }
      await loadChannels(true)
      setWecomOpen(false)
      toast.add({
        title: wecomEditing ? "企业微信群通道已更新" : "企业微信群通道已添加",
        type: "success",
      })
    } catch (err) {
      // 保留用户原输入，原地红字反馈
      setWecomError(extractChannelErrorMessage(err, "保存失败，请检查地址后重试。"))
    } finally {
      setWecomSaving(false)
    }
  }

  const handleTest = async (item: OfficeChannelPublicItem) => {
    if (testingId) return
    setTestingId(item.id)
    try {
      const res = await testOfficeChannel(item.id)
      toast.add({
        title: res.message || "测试消息已发送，请查收",
        type: "success",
      })
      void loadChannels(true)
    } catch (err) {
      toast.add({
        title: extractChannelErrorMessage(err, "测试推送失败，请检查通道连接"),
        type: "warning",
      })
    } finally {
      setTestingId(null)
    }
  }

  const handleToggle = async (item: OfficeChannelPublicItem, nextEnabled: boolean) => {
    const prev = channels
    setChannels((list) =>
      list.map((c) =>
        c.id === item.id
          ? {
              ...c,
              enabled: nextEnabled,
              status: nextEnabled ? (c.kind === "wecom" ? "connected" : "pending") : "disabled",
            }
          : c
      )
    )
    try {
      const updated = await toggleOfficeChannel(item.id, nextEnabled)
      setChannels((list) => list.map((c) => (c.id === updated.id ? updated : c)))
      toast.add({ title: nextEnabled ? "通道已启用" : "通道已暂停", type: "info" })
    } catch (err) {
      setChannels(prev)
      toast.add({
        title: extractChannelErrorMessage(err, "状态切换失败，请稍后重试"),
        type: "warning",
      })
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    try {
      await deleteOfficeChannel(target.id)
      setChannels((list) => list.filter((c) => c.id !== target.id))
      toast.add({ title: `已移除「${target.name}」`, type: "info" })
    } catch (err) {
      toast.add({
        title: extractChannelErrorMessage(err, "移除失败，请稍后重试"),
        type: "warning",
      })
    }
  }

  const handleRecheckFeishuPlugin = async () => {
    setRecheckingPlugin(true)
    try {
      const dir = await loadChannels(true)
      if (dir.capabilities.feishuPluginReady) {
        toast.add({ title: "飞书连接组件已就绪", type: "success" })
      } else {
        toast.add({ title: "飞书连接组件尚未开启", type: "info" })
      }
    } finally {
      setRecheckingPlugin(false)
    }
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <div className={cn("flex items-center gap-3", embedded ? "justify-end empty:hidden" : "justify-between")}>
        {!embedded && <h2 className="office-serif text-[20px] font-semibold tracking-[-0.015em] text-[var(--office-fg)]">
          消息通知
        </h2>}
        {channels.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-[var(--office-primary)] px-4 text-xs font-semibold text-[var(--office-primary-fg)] hover:opacity-90 max-sm:min-h-[44px]">
              <PlusIcon className="size-3.5" />
              <span>添加通道</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="office-card-surface rounded-xl p-1 shadow-[var(--office-shadow-lift)]"
            >
              <DropdownMenuItem onClick={() => void startWeChatQr()} className="gap-2 text-xs max-sm:min-h-[44px]">
                <ChannelBadge kind="wechat" small />
                <span>个人微信</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={openFeishuCreate} className="gap-2 text-xs max-sm:min-h-[44px]">
                <ChannelBadge kind="feishu" small />
                <span>飞书</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={openWeComCreate} className="gap-2 text-xs max-sm:min-h-[44px]">
                <ChannelBadge kind="wecom" small />
                <span>企业微信群</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {loading ? (
        <div className={cn("flex items-center justify-center gap-2 rounded-2xl py-14 text-xs text-[var(--office-fg-muted)]", cardSurface)}>
          <Spinner className="size-4" />
          <span>正在读取消息通道…</span>
        </div>
      ) : channels.length === 0 ? (
        <div className="flex flex-col gap-3">
          {(
            [
              {
                kind: "wechat" as const,
                actionLabel: "扫码绑定",
              },
              {
                kind: "feishu" as const,
                actionLabel: "去配置",
              },
              {
                kind: "wecom" as const,
                actionLabel: "添加群机器人",
              },
            ]
          ).map((card) => {
            const meta = getOfficeChannelMeta(card.kind)
            return (
              <div
                key={card.kind}
                className={cn("flex flex-col gap-3 rounded-2xl px-5 py-4 sm:flex-row sm:items-center sm:justify-between", cardSurface)}
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <ChannelBadge kind={card.kind} />
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-[14px] font-semibold text-[var(--office-fg)]">
                      {meta.label}
                    </span>
                    <CapabilityPill kind={card.kind} />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (card.kind === "wechat") void startWeChatQr()
                    else if (card.kind === "feishu") openFeishuCreate()
                    else openWeComCreate()
                  }}
                  className="inline-flex h-8 shrink-0 items-center justify-center rounded-full bg-[var(--office-secondary)] px-4 text-xs font-medium text-[var(--office-fg)] transition-colors hover:bg-[var(--office-hover)] max-sm:min-h-[44px]"
                >
                  {card.actionLabel}
                </button>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {channels.map((item) => {
            const isFeishuMissingPlugin = item.kind === "feishu" && !feishuPluginReady
            const needsActivation = item.kind === "wechat" && Boolean(item.needsActivationMessage)
            let dotClass: string
            let statusTextClass = "text-[var(--office-fg-muted)]"
            let statusText: string

            if (!item.enabled || item.status === "disabled") {
              dotClass = "bg-[var(--office-hairline-strong)]"
              statusText = "已暂停"
            } else if (isFeishuMissingPlugin) {
              dotClass = "bg-[var(--warning)]"
              statusTextClass = "font-medium text-[var(--warning-foreground)]"
              statusText = "飞书连接组件尚未开启"
            } else if (needsActivation) {
              dotClass = "bg-[var(--warning)]"
              statusTextClass = "font-medium text-[var(--warning-foreground)]"
              statusText = "待微信发首条消息激活"
            } else if (item.status === "connected") {
              dotClass = "bg-[var(--success)]"
              statusTextClass = "text-[var(--office-fg-secondary)]"
              statusText =
                item.kind === "wecom"
                  ? `已连接${item.accountMasked ? ` · 密钥 ${item.accountMasked}` : ""}`
                  : `已连接 · 可在手机直接发消息对话`
            } else if (item.status === "pending") {
              dotClass = "bg-[var(--warning)]"
              statusTextClass = "text-[var(--warning-foreground)]"
              statusText = "正在建立连接"
            } else {
              dotClass = "bg-[var(--destructive)]"
              statusTextClass = "text-[var(--destructive-foreground)]"
              statusText = item.lastErrorText || "连接异常，请检查设置"
            }

            return (
              <div
                key={item.id}
                className={cn("flex flex-col gap-3 rounded-2xl px-5 py-4 sm:flex-row sm:items-center sm:justify-between", cardSurface)}
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <ChannelBadge kind={item.kind} />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[14px] font-semibold text-[var(--office-fg)]">
                        {item.name}
                      </span>
                      <CapabilityPill kind={item.kind} />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
                      <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
                      <span className={statusTextClass}>{statusText}</span>
                      {item.kind !== "wecom" && item.accountMasked && (
                        <span className="text-[var(--office-fg-muted)]">· {item.accountMasked}</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                  {isFeishuMissingPlugin ? (
                    <button
                      type="button"
                      onClick={() => onOpenSkills?.()}
                      className="inline-flex h-8 items-center rounded-full bg-[var(--office-secondary)] px-3 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] max-sm:min-h-[44px]"
                    >
                      去开启组件
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!item.enabled || testingId === item.id}
                      onClick={() => void handleTest(item)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--office-secondary)] px-3 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] disabled:opacity-50 max-sm:min-h-[44px]"
                    >
                      {testingId === item.id ? (
                        <Spinner className="size-3" />
                      ) : (
                        <SendIcon className="size-3" />
                      )}
                      <span>测试推送</span>
                    </button>
                  )}

                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label={`更多操作 ${item.name}`}
                      className="inline-flex size-8 items-center justify-center rounded-lg text-[var(--office-fg-secondary)] hover:bg-[var(--office-muted)] max-sm:min-h-[44px] max-sm:min-w-[44px]"
                    >
                      <MoreHorizontalIcon className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      className="office-card-surface rounded-xl p-1 shadow-[var(--office-shadow-lift)]"
                    >
                      {item.kind === "wechat" && (
                        <DropdownMenuItem
                          onClick={() => void startWeChatQr(item.id)}
                          className="gap-2 text-xs max-sm:min-h-[44px]"
                        >
                          <QrCodeIcon className="size-3.5" />
                          <span>重新扫码绑定</span>
                        </DropdownMenuItem>
                      )}
                      {item.kind === "feishu" && (
                        <DropdownMenuItem
                          onClick={() => openFeishuEdit(item)}
                          className="gap-2 text-xs max-sm:min-h-[44px]"
                        >
                          <PencilIcon className="size-3.5" />
                          <span>编辑</span>
                        </DropdownMenuItem>
                      )}
                      {item.kind === "wecom" && (
                        <DropdownMenuItem
                          onClick={() => openWeComEdit(item)}
                          className="gap-2 text-xs max-sm:min-h-[44px]"
                        >
                          <PencilIcon className="size-3.5" />
                          <span>编辑</span>
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        onClick={() => setDeleteTarget(item)}
                        className="gap-2 text-xs text-[var(--destructive-foreground)] max-sm:min-h-[44px]"
                      >
                        <Trash2Icon className="size-3.5" />
                        <span>解绑并删除</span>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>

                  <div className="inline-flex items-center justify-center max-sm:min-h-[44px] max-sm:min-w-[44px]">
                    <Switch
                      checked={item.enabled}
                      onCheckedChange={(checked) => void handleToggle(item, Boolean(checked))}
                      aria-label={`${item.enabled ? "暂停" : "启用"}${item.name}`}
                    />
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 个人微信 420px 扫码弹窗（5 态流转，暗色模式锁定纯白二维码静区） */}
      <Dialog open={qrOpen} onOpenChange={setQrOpen}>
        <DialogContent className="rounded-[var(--radius-2xl)] bg-[var(--office-card)] p-5 text-[var(--office-fg)] sm:max-w-[420px]">
          <DialogHeader className="text-center sm:text-center">
            <DialogTitle>
              {qrState === "needs_activation" ? "微信已绑定，还差最后一步" : "绑定个人微信"}
            </DialogTitle>
            <DialogDescription className="sr-only">使用手机微信扫码绑定通道</DialogDescription>
          </DialogHeader>

          {qrState === "needs_activation" ? (
            <div className="flex flex-col items-center gap-4 py-2">
              <span className="inline-flex size-12 items-center justify-center rounded-full bg-[var(--warning-soft)] text-[var(--warning-foreground)]">
                <MessageCircleIcon className="size-6" />
              </span>
              <div className="w-full rounded-xl bg-[var(--warning-soft)] px-4 py-3 text-center text-xs leading-[1.6] text-[var(--warning-foreground)]">
                请用手机微信给刚才绑定的账号发一句「你好」完成激活
              </div>
              <DialogFooter className="mx-0 mb-0 w-full flex-row justify-end gap-2 rounded-none border-t-0 bg-transparent px-0 pt-2 pb-0">
                <button
                  type="button"
                  onClick={() => setQrOpen(false)}
                  className="inline-flex h-9 items-center justify-center rounded-full bg-[var(--office-secondary)] px-4 text-xs font-medium text-[var(--office-fg)] max-sm:min-h-[44px]"
                >
                  稍后处理
                </button>
                <button
                  type="button"
                  disabled={qrCheckingActivation}
                  onClick={() => void handleCheckWeChatActivation()}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-[var(--office-primary)] px-4 text-xs font-semibold text-[var(--office-primary-fg)] disabled:opacity-50 max-sm:min-h-[44px]"
                >
                  {qrCheckingActivation && <Spinner className="size-3.5" />}
                  <span>检测激活状态</span>
                </button>
              </DialogFooter>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-4 py-2">
              <div className="relative flex size-[216px] items-center justify-center">
                {qrState === "loading" ? (
                  <div className="rc-office-skel size-[216px] rounded-2xl bg-[var(--office-muted)]" />
                ) : (
                  /* 暗色模式锁定纯白底静区确保手机微信可识别 */
                  <div className="flex size-[216px] items-center justify-center rounded-2xl bg-white p-3.5 shadow-xs ring-1 ring-[var(--office-hairline)]">
                    {qrImageSrc ? (
                      <img
                        src={qrImageSrc}
                        alt="微信绑定二维码"
                        className="size-[188px] object-contain"
                      />
                    ) : (
                      <div className="break-all px-2 text-center text-[11px] text-muted-foreground">
                        {qrFallbackText || "二维码已就绪"}
                      </div>
                    )}
                  </div>
                )}

                {qrState === "scanned" && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-2xl bg-[var(--office-card)]/92 text-center">
                    <CheckCircle2Icon className="size-7 text-[var(--success)]" />
                    <span className="text-xs font-medium text-[var(--office-fg)]">
                      请在手机微信点击确认
                    </span>
                  </div>
                )}

                {qrState === "expired" && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-2xl bg-[var(--office-card)]/92 text-center">
                    <span className="text-xs font-medium text-[var(--office-fg)]">
                      二维码已过期
                    </span>
                    <button
                      type="button"
                      onClick={() => void startWeChatQr(qrRebindChannelId)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--office-primary)] px-4 text-xs font-semibold text-[var(--office-primary-fg)] max-sm:min-h-[44px]"
                    >
                      <RefreshCwIcon className="size-3.5" />
                      <span>刷新二维码</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="text-xs text-[var(--office-fg-secondary)]">
                {qrState === "loading"
                  ? "正在获取登录二维码…"
                  : qrState === "scanned"
                    ? "等待手机确认…"
                    : qrState === "expired"
                      ? "请刷新二维码后重新扫码"
                      : "请用手机微信扫一扫"}
              </div>

              {qrState !== "expired" && (
                <button
                  type="button"
                  onClick={() => setQrOpen(false)}
                  className="inline-flex h-9 items-center justify-center rounded-full bg-[var(--office-secondary)] px-5 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] max-sm:min-h-[44px]"
                >
                  取消
                </button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* 飞书 460px 配置抽屉 */}
      <Sheet open={feishuOpen} onOpenChange={setFeishuOpen}>
        <SheetContent
          side="right"
          className="flex w-full flex-col bg-[var(--office-card)] p-0 text-[var(--office-fg)] sm:max-w-[460px]"
        >
          <SheetHeader className="px-5 py-3 pr-14 text-left">
            <SheetTitle>{feishuEditing ? "编辑飞书通道" : "配置飞书通道"}</SheetTitle>
            <SheetDescription className="sr-only">配置飞书应用凭据与推送连接</SheetDescription>
            <div className="pt-1">
              <CapabilityPill kind="feishu" />
            </div>
          </SheetHeader>

          <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
            {!feishuPluginReady && (
              <div className="flex flex-col gap-2 rounded-xl bg-[var(--warning-soft)] p-3.5 text-xs leading-[1.6] text-[var(--warning-foreground)]">
                <span>飞书连接组件尚未开启，启用后即可接收推送并在飞书里对话</span>
                <div className="flex flex-wrap items-center gap-3">
                  {onOpenSkills && (
                    <button
                      type="button"
                      onClick={() => {
                        setFeishuOpen(false)
                        onOpenSkills()
                      }}
                      className="font-semibold underline underline-offset-2 max-sm:min-h-[44px]"
                    >
                      去开启组件
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={recheckingPlugin}
                    onClick={() => void handleRecheckFeishuPlugin()}
                    className="font-medium hover:underline disabled:opacity-50 max-sm:min-h-[44px]"
                  >
                    {recheckingPlugin ? "检测中…" : "重新检测"}
                  </button>
                </div>
              </div>
            )}

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">通道名称</span>
              <input
                value={feishuName}
                onChange={(e) => setFeishuName(e.target.value)}
                placeholder="例如：飞书办公助手"
                className="h-9 rounded-[10px] border-0 bg-[var(--office-muted)] px-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] max-sm:min-h-[44px]"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">
                应用凭证编号
              </span>
              <input
                value={feishuAppId}
                onChange={(e) => setFeishuAppId(e.target.value)}
                placeholder="粘贴飞书应用的 App ID"
                className="h-9 rounded-[10px] border-0 bg-[var(--office-muted)] px-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] max-sm:min-h-[44px]"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">应用密钥</span>
              <div className="relative flex items-center">
                <input
                  type={feishuSecretVisible ? "text" : "password"}
                  value={feishuAppSecret}
                  onChange={(e) => setFeishuAppSecret(e.target.value)}
                  placeholder={
                    feishuEditing
                      ? "已安全保存，留空则保持不变"
                      : "粘贴飞书应用的 App Secret"
                  }
                  className="h-9 w-full rounded-[10px] border-0 bg-[var(--office-muted)] pr-10 pl-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] max-sm:min-h-[44px]"
                />
                <button
                  type="button"
                  aria-label={feishuSecretVisible ? "隐藏密钥" : "显示密钥"}
                  onClick={() => setFeishuSecretVisible((v) => !v)}
                  className="absolute right-1 inline-flex size-8 items-center justify-center rounded-md text-[var(--office-fg-muted)] hover:text-[var(--office-fg)] max-sm:min-h-[44px] max-sm:min-w-[44px]"
                >
                  {feishuSecretVisible ? (
                    <EyeOffIcon className="size-4" />
                  ) : (
                    <EyeIcon className="size-4" />
                  )}
                </button>
              </div>
            </label>

            <div>
              <button
                type="button"
                onClick={() => setFeishuAdvOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--office-fg-muted)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]"
              >
                <span>高级选项</span>
                <ChevronDownIcon
                  className={cn("size-3.5 transition-transform", feishuAdvOpen && "rotate-180")}
                />
              </button>
              {feishuAdvOpen && (
                <div className="mt-2 flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-[var(--office-fg-secondary)]">
                    服务区域
                  </span>
                  <div className="flex rounded-[10px] bg-[var(--office-secondary)] p-[3px]">
                    {(
                      [
                        { id: "feishu", label: "国内版（飞书）" },
                        { id: "lark", label: "国际版（Lark）" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setFeishuDomain(opt.id)}
                        className={cn(
                          "flex-1 rounded-md px-3 py-1.5 text-xs font-medium max-sm:min-h-[44px]",
                          feishuDomain === opt.id
                            ? "bg-[var(--office-card)] font-semibold text-[var(--office-fg)] shadow-2xs"
                            : "text-[var(--office-fg-secondary)]"
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {feishuError && (
              <div className="text-xs text-[var(--destructive-foreground)]">{feishuError}</div>
            )}
          </div>

          <SheetFooter className="flex-row justify-end gap-2 px-5 py-3.5">
            <button
              type="button"
              onClick={() => setFeishuOpen(false)}
              className="inline-flex h-9 items-center justify-center rounded-full bg-[var(--office-secondary)] px-4 text-xs font-medium text-[var(--office-fg)] max-sm:min-h-[44px]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={feishuSaving || !feishuPluginReady}
              onClick={() => void handleSaveFeishu()}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-[var(--office-primary)] px-5 text-xs font-semibold text-[var(--office-primary-fg)] disabled:opacity-45 max-sm:min-h-[44px]"
            >
              {feishuSaving && <Spinner className="size-3.5" />}
              <span>{feishuSaving ? "保存中…" : "保存并连接"}</span>
            </button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {/* 企业微信群 440px 弹窗 */}
      <Dialog open={wecomOpen} onOpenChange={setWecomOpen}>
        <DialogContent className="rounded-[var(--radius-2xl)] bg-[var(--office-card)] p-5 text-[var(--office-fg)] sm:max-w-[440px]">
          <DialogHeader className="text-left">
            <DialogTitle>{wecomEditing ? "编辑企业微信群" : "添加企业微信群机器人"}</DialogTitle>
            <DialogDescription className="sr-only">
              填写名称与企业微信群机器人地址以接收推送
            </DialogDescription>
            <div className="pt-1">
              <span className="inline-flex rounded-full bg-[var(--office-muted)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--office-fg-secondary)]">
                仅支持接收定时任务与文件推送
              </span>
            </div>
          </DialogHeader>

          <div className="flex min-w-0 flex-col gap-4 py-1">
            <label className="flex min-w-0 flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">通道名称</span>
              <input
                value={wecomName}
                onChange={(e) => setWecomName(e.target.value)}
                placeholder="例如：运营日报群"
                className="h-9 w-full min-w-0 rounded-[10px] border-0 bg-[var(--office-muted)] px-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] max-sm:min-h-[44px]"
              />
            </label>

            <div className="flex min-w-0 flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">
                企业微信群机器人地址
              </span>
              <input
                value={wecomUrl}
                onChange={(e) => {
                  setWecomUrl(e.target.value)
                  if (wecomError) setWecomError("")
                }}
                placeholder={
                  wecomEditing
                    ? `已安全保存${wecomEditing.accountMasked ? `（${wecomEditing.accountMasked}）` : ""}，留空则保持不变`
                    : "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                }
                className={cn(
                  "h-9 w-full min-w-0 rounded-[10px] bg-[var(--office-muted)] px-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] max-sm:min-h-[44px]",
                  wecomError
                    ? "border border-[var(--destructive)]"
                    : "border-0"
                )}
              />
              {wecomError ? (
                <div className="text-xs text-[var(--destructive-foreground)]">{wecomError}</div>
              ) : (
                <div className="text-[11px] text-[var(--office-fg-muted)]">
                  在企业微信群 → 群机器人 → 添加机器人即可复制地址
                </div>
              )}
            </div>
          </div>

          <DialogFooter className="flex-row justify-end gap-2 rounded-b-[20px]">
            <button
              type="button"
              onClick={() => setWecomOpen(false)}
              className="inline-flex h-9 items-center justify-center rounded-full bg-[var(--office-secondary)] px-4 text-xs font-medium text-[var(--office-fg)] max-sm:min-h-[44px]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={wecomSaving}
              onClick={() => void handleSaveWeCom()}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-[var(--office-primary)] px-5 text-xs font-semibold text-[var(--office-primary-fg)] disabled:opacity-45 max-sm:min-h-[44px]"
            >
              {wecomSaving && <Spinner className="size-3.5" />}
              <span>{wecomSaving ? "保存中…" : "保存通道"}</span>
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 解绑并删除二次确认 */}
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>解绑并删除「{deleteTarget?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              删除后将停止向该通道推送汇报与消息，原绑定记录可随时重新添加。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="office-danger-solid hover:opacity-90"
              onClick={() => void handleConfirmDelete()}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
