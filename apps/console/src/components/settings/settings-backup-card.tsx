import * as React from "react"
import {
  ArrowRightIcon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  FolderOpenIcon,
  LockIcon,
  Share2Icon,
} from "lucide-react"
import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"
import { fetchOfficeLocalFolders } from "@/office/local-folders/office-local-folders-api"
import { exportOfficePack } from "@/office/office-api"
import { PackWizardDialog } from "@/office/pack-wizard-dialog"
import type { SettingsShellVariant } from "@/components/settings/settings-registry"

type ExportMode = "assets_only" | "full"

const EXPORT_CARDS: ReadonlyArray<{
  id: ExportMode
  title: string
  badge: string
  badgeTone: "safe" | "warn"
  icon: React.ComponentType<{ className?: string }>
  items: ReadonlyArray<string>
  boundary: string
}> = [
  {
    id: "assets_only",
    title: "分享给同事",
    badge: "不含密钥",
    badgeTone: "safe",
    icon: Share2Icon,
    items: [
      "数字员工人设与头像",
      "员工群编排与常用模板",
      "工作习惯与技能清单",
    ],
    boundary: "不包含账号密码与模型密钥，可放心分享复用",
  },
  {
    id: "full",
    title: "换机完整备份",
    badge: "口令加密",
    badgeTone: "warn",
    icon: LockIcon,
    items: [
      "以上全部数字员工与业务资产",
      "模型服务配置与 API 密钥",
      "语音与消息推送通道配置",
    ],
    boundary: "需设置至少 6 位加密口令，导入时凭口令解密",
  },
]

/**
 * 团队配置包导入 / 导出共享卡片（办公态「配置与备份」与研发态「存储与数据」复用）。
 */
export function SettingsPackBackupCard({
  variant,
  onOpenLocalFolders,
  onSummaryChange,
}: {
  variant: SettingsShellVariant
  onOpenLocalFolders?: () => void
  onSummaryChange?: (summary: string) => void
}) {
  const isOffice = variant === "office"
  const [packOpen, setPackOpen] = React.useState(false)
  const [exportPass, setExportPass] = React.useState("")
  const [showPass, setShowPass] = React.useState(false)
  const [exportType, setExportType] = React.useState<ExportMode>("assets_only")
  const [exporting, setExporting] = React.useState(false)
  const [folderStats, setFolderStats] = React.useState<{
    loaded: boolean
    total: number
    unavailable: number
  }>({ loaded: false, total: 0, unavailable: 0 })

  const onSummaryChangeRef = React.useRef(onSummaryChange)
  React.useLayoutEffect(() => { onSummaryChangeRef.current = onSummaryChange })
  const hasFolderEntry = Boolean(onOpenLocalFolders)

  React.useEffect(() => {
    if (!hasFolderEntry) return
    let alive = true
    void fetchOfficeLocalFolders()
      .then((res) => {
        if (!alive) return
        const list = Array.isArray(res.folders) ? res.folders : []
        const unavailable = list.filter((f) => f.status === "unavailable").length
        setFolderStats({ loaded: true, total: list.length, unavailable })
        onSummaryChangeRef.current?.(
          unavailable > 0
            ? `已关联 ${list.length} 个目录 · ${unavailable} 个暂不可用`
            : list.length > 0
              ? `已关联 ${list.length} 个目录`
              : "暂未关联目录"
        )
      })
      .catch(() => {
        if (!alive) return
        setFolderStats({ loaded: true, total: 0, unavailable: 0 })
      })
    return () => {
      alive = false
    }
  }, [hasFolderEntry])

  const passValid = exportPass.trim().length >= 6

  const handleExport = async () => {
    if (exportType === "full" && !passValid) {
      toast.add({ title: "导出含凭据的配置包需设置至少 6 位口令", type: "warning" })
      return
    }
    setExporting(true)
    try {
      const res = await exportOfficePack({
        mode: exportType,
        ...(exportType === "full" ? { passphrase: exportPass.trim() } : {}),
      })
      if (res.ok && res.packData) {
        const blob = new Blob([res.packData], { type: "application/json;charset=utf-8" })
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = res.fileName || "team-office.rcodex-pack"
        a.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      toast.add({
        title: res.ok
          ? "配置包已生成并开始下载"
          : res.userMessage || "暂无法生成配置包，请稍后重试",
        type: res.ok ? "success" : "warning",
      })
    } catch {
      toast.add({ title: "配置包导出服务暂未就绪，请稍后重试", type: "info" })
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <section
        data-settings-anchor="office-backup"
        className={cn(
          "flex flex-col gap-4 rounded-2xl p-5",
          isOffice ? "office-card-surface" : "bg-card"
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">团队配置包</h3>
          <button
            type="button"
            onClick={() => setPackOpen(true)}
            className={cn(
              "inline-flex h-8 items-center justify-center rounded-[10px] px-3 text-xs font-medium transition-colors max-sm:min-h-[44px]",
              isOffice
                ? "bg-[var(--office-secondary)] text-[var(--office-fg)] hover:bg-[var(--office-hover)]"
                : "bg-secondary text-secondary-foreground hover:bg-accent"
            )}
          >
            导入配置包
          </button>
        </div>

        {/* 场景对比双卡 */}
        <div
          role="radiogroup"
          aria-label="导出配置包类型"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
        >
          {EXPORT_CARDS.map((card) => {
            const Icon = card.icon
            const selected = exportType === card.id
            return (
              <button
                key={card.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setExportType(card.id)}
                className={cn(
                  "flex flex-col gap-3 rounded-xl p-4 text-left transition-[box-shadow,background-color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isOffice
                    ? selected
                      ? "bg-[var(--office-muted)] ring-[1.5px] ring-[var(--office-primary)]/70"
                      : "bg-[var(--office-muted)]/45 hover:bg-[var(--office-muted)]/80"
                    : selected
                      ? "bg-muted ring-[1.5px] ring-primary/70"
                      : "bg-muted/45 hover:bg-muted/80"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <Icon
                      className={cn(
                        "size-4 shrink-0",
                        selected
                          ? isOffice
                            ? "text-[var(--office-vermilion-text)]"
                            : "text-primary"
                          : isOffice
                            ? "text-[var(--office-fg-muted)]"
                            : "text-muted-foreground"
                      )}
                    />
                    <span className="text-[13.5px] font-semibold">{card.title}</span>
                  </span>
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium",
                      card.badgeTone === "safe"
                        ? "bg-[var(--success-soft)] text-[var(--success-foreground)]"
                        : "bg-[var(--warning-soft)] text-[var(--warning-foreground)]"
                    )}
                  >
                    {card.badge}
                  </span>
                </div>

                <ul className="flex flex-col gap-1.5">
                  {card.items.map((item) => (
                    <li
                      key={item}
                      className={cn(
                        "flex items-center gap-2 text-xs",
                        isOffice ? "text-[var(--office-fg-secondary)]" : "text-muted-foreground"
                      )}
                    >
                      <CheckIcon
                        aria-hidden="true"
                        className={cn(
                          "size-3 shrink-0 stroke-[2.5]",
                          selected
                            ? isOffice
                              ? "text-[var(--office-vermilion-text)]"
                              : "text-primary"
                            : "opacity-60"
                        )}
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>

                <span
                  className={cn(
                    "mt-auto text-[11.5px] leading-snug",
                    isOffice ? "text-[var(--office-fg-muted)]" : "text-muted-foreground"
                  )}
                >
                  {card.boundary}
                </span>
              </button>
            )
          })}
        </div>

        {/* 加密口令输入区（仅完整备份态展开） */}
        {exportType === "full" && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex min-w-[220px] flex-1 items-center">
                <input
                  type={showPass ? "text" : "password"}
                  value={exportPass}
                  onChange={(e) => setExportPass(e.target.value)}
                  placeholder="设置至少 6 位加密口令"
                  aria-label="配置包加密口令"
                  className={cn(
                    "h-9 w-full rounded-[10px] pr-10 pl-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-[44px] max-sm:pr-12",
                    isOffice
                      ? "bg-[var(--office-muted)] text-[var(--office-fg)]"
                      : "bg-muted text-foreground"
                  )}
                />
                <button
                  type="button"
                  aria-label={showPass ? "隐藏口令" : "显示口令"}
                  onClick={() => setShowPass((v) => !v)}
                  className={cn(
                    "absolute right-1 inline-flex size-7 items-center justify-center rounded-md max-sm:right-0 max-sm:size-11",
                    isOffice
                      ? "text-[var(--office-fg-muted)] hover:text-[var(--office-fg)]"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {showPass ? (
                    <EyeOffIcon className="size-3.5" />
                  ) : (
                    <EyeIcon className="size-3.5" />
                  )}
                </button>
              </div>
              <span
                className={cn(
                  "inline-flex items-center gap-1 text-xs font-medium",
                  passValid
                    ? "text-[var(--success-foreground)]"
                    : "text-[var(--warning-foreground)]"
                )}
              >
                {passValid && <CheckIcon className="size-3.5" aria-hidden="true" />}
                <span>{passValid ? "口令长度达标" : "至少 6 位字符"}</span>
              </span>
            </div>
          </div>
        )}

        <button
          type="button"
          disabled={exporting}
          onClick={() => void handleExport()}
          className={cn(
            "inline-flex h-9 self-start items-center justify-center rounded-full px-4 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-45 max-sm:min-h-[44px]",
            isOffice
              ? "bg-[var(--office-primary)] text-[var(--office-primary-fg)]"
              : "bg-primary text-primary-foreground"
          )}
        >
          {exporting
            ? "正在导出…"
            : exportType === "full"
              ? "加密并导出完整包"
              : "导出业务资产包"}
        </button>
      </section>

      {onOpenLocalFolders && (
        <section
          className={cn(
            "flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5",
            isOffice ? "office-card-surface" : "bg-card"
          )}
        >
          <div className="flex min-w-0 items-start gap-3">
            <span
              className={cn(
                "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl",
                isOffice ? "bg-[var(--office-muted)]" : "bg-muted"
              )}
            >
              <FolderOpenIcon
                className={cn(
                  "size-4",
                  isOffice ? "text-[var(--office-fg-secondary)]" : "text-muted-foreground"
                )}
              />
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">本地工作文件夹</span>
                {folderStats.loaded && (
                  <span
                    className={cn(
                      "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums",
                      isOffice
                        ? "bg-[var(--office-muted)] text-[var(--office-fg-secondary)]"
                        : "bg-muted text-muted-foreground"
                    )}
                  >
                    {folderStats.total > 0
                      ? `已关联 ${folderStats.total} 个目录`
                      : "暂未关联目录"}
                  </span>
                )}
                {folderStats.unavailable > 0 && (
                  <span className="inline-flex items-center rounded-full bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--warning-foreground)] tabular-nums">
                    {folderStats.unavailable} 个暂不可用
                  </span>
                )}
              </div>
              <span
                className={cn(
                  "text-xs",
                  isOffice ? "text-[var(--office-fg-muted)]" : "text-muted-foreground"
                )}
              >
                仅作为只读资料袋供参考，不会自动改写本机原件
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenLocalFolders}
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1 rounded-[10px] px-3 text-xs font-medium transition-colors max-sm:min-h-[44px]",
              isOffice
                ? "bg-[var(--office-secondary)] text-[var(--office-fg)] hover:bg-[var(--office-hover)]"
                : "bg-secondary text-secondary-foreground hover:bg-accent"
            )}
          >
            <span>管理文件夹</span>
            <ArrowRightIcon className="size-3.5" />
          </button>
        </section>
      )}

      <PackWizardDialog open={packOpen} onOpenChange={setPackOpen} />
    </div>
  )
}
