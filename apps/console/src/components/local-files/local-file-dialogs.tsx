import * as React from "react"
import { AlertCircleIcon, XIcon } from "lucide-react"
import { LocalFolderFinder } from "@/components/local-files/local-folder-finder"
import { ConfirmAlertDialog } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { useI18n } from "@/lib/i18n"
import {
  MAX_FOLDER_DISPLAY_LABEL_LENGTH,
  formatAddFolderButtonLabel,
  formatFinderBrowseError,
  normalizeComparePath,
  resolveDisplayLabelOnNavigate,
  type FilesystemPlaceItem,
} from "@/lib/local-folder-finder"
import {
  resolveRootDisplayLabel,
  type FilesystemRootItem,
  type FilesystemRootsSnapshotLike,
} from "@/lib/local-files"
import { sessionsApi } from "@/lib/sessions-api"

export function AddLocalFolderDialog({
  open,
  onOpenChange,
  existingPaths,
  onAdded,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  existingPaths: string[]
  onAdded: (nextPath: string, snapshot: FilesystemRootsSnapshotLike) => void
}) {
  const { t } = useI18n()
  const [selectedPath, setSelectedPath] = React.useState("")
  const [displayLabel, setDisplayLabel] = React.useState("")
  const [labelUserEdited, setLabelUserEdited] = React.useState(false)
  const [browseBlocked, setBrowseBlocked] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [submitError, setSubmitError] = React.useState("")

  const labelStateRef = React.useRef({ userEdited: false, label: "" })
  React.useLayoutEffect(() => { labelStateRef.current = { userEdited: labelUserEdited, label: displayLabel } })

  React.useEffect(() => {
    if (open) {
      setSelectedPath("")
      setDisplayLabel("")
      setLabelUserEdited(false)
      setBrowseBlocked(false)
      setSubmitting(false)
      setSubmitError("")
    }
  }, [open])

  const handleLocationChange = React.useCallback(
    ({
      path,
      places,
      blocked,
    }: {
      path: string
      places: FilesystemPlaceItem[]
      blocked: boolean
    }) => {
      setSelectedPath(path)
      setBrowseBlocked(blocked)
      setSubmitError("")
      if (!blocked && path) {
        const resolved = resolveDisplayLabelOnNavigate({
          nextPath: path,
          places,
          userEdited: labelStateRef.current.userEdited,
          currentLabel: labelStateRef.current.label,
        })
        setDisplayLabel(resolved.label)
        setLabelUserEdited(resolved.userEdited)
      }
    },
    []
  )

  const handleConfirmAdd = async () => {
    const target = selectedPath.trim()
    if (!target || submitting || browseBlocked) return

    const normTarget = normalizeComparePath(target)
    const alreadyExists = existingPaths.some((p) => normalizeComparePath(p) === normTarget)
    if (alreadyExists && !labelUserEdited) {
      toast.add({ title: t("该目录已在列表中"), type: "info" })
      onAdded(target, { roots: existingPaths })
      onOpenChange(false)
      return
    }

    setSubmitting(true)
    setSubmitError("")
    try {
      const trimmedLabel = displayLabel.trim()
      const result = await sessionsApi.addFilesystemRoot(
        target,
        trimmedLabel || undefined
      )
      if (alreadyExists) {
        toast.add({ title: t("该目录已在列表中"), type: "info" })
      }
      onAdded(result.path || target, result)
      onOpenChange(false)
    } catch (err) {
      const mapped = formatFinderBrowseError(err)
      setSubmitError(mapped.message)
    } finally {
      setSubmitting(false)
    }
  }

  const buttonLabel = formatAddFolderButtonLabel(displayLabel)
  const canConfirm = Boolean(selectedPath.trim()) && !browseBlocked && !submitting

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (submitting) return
        onOpenChange(next)
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex h-[min(88dvh,640px)] w-[calc(100vw-16px)] max-w-none flex-col gap-0 overflow-hidden rounded-[var(--radius-2xl)] p-0 sm:h-[min(520px,82dvh)] sm:w-[min(720px,calc(100vw-24px))] sm:max-w-[720px]"
      >
        {/* 顶栏 */}
        <header className="rc-header-fade flex h-[52px] shrink-0 items-center justify-between px-5">
          <DialogTitle className="text-[15px] font-semibold text-foreground">
            {t("添加本地文件夹")}
          </DialogTitle>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={submitting}
            aria-label={t("关闭")}
            onClick={() => onOpenChange(false)}
          >
            <XIcon className="size-4" />
          </Button>
        </header>

        {/* 提交错误原位条 */}
        {submitError && (
          <div
            role="alert"
            className="flex shrink-0 items-center gap-2 bg-destructive-soft px-5 py-2 text-xs text-destructive-foreground"
          >
            <AlertCircleIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{t(submitError)}</span>
          </div>
        )}

        {/* Finder 双栏浏览主体 */}
        <LocalFolderFinder open={open} onLocationChange={handleLocationChange} />

        {/* 吸底栏：显示名称 + 取消 + 动态胶囊主按钮 */}
        <footer className="rc-footer-fade flex shrink-0 flex-col gap-2.5 bg-card px-4 py-3 [--rc-fade-surface:var(--card)] sm:h-[62px] sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-0">
          <label className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="shrink-0 text-[12.5px] text-muted-foreground">
              {t("显示名称")}
            </span>
            <input
              type="text"
              value={displayLabel}
              maxLength={MAX_FOLDER_DISPLAY_LABEL_LENGTH}
              disabled={submitting}
              onChange={(e) => {
                const next = e.target.value
                setDisplayLabel(next)
                setLabelUserEdited(Boolean(next.trim()))
              }}
              placeholder={t("输入目录显示名称")}
              className="h-9 min-w-0 flex-1 rounded-xl bg-muted px-3 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring sm:max-w-[240px]"
            />
          </label>

          <div className="flex shrink-0 items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
              className="h-[38px] rounded-full px-4 sm:h-9"
            >
              {t("取消")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canConfirm}
              onClick={() => void handleConfirmAdd()}
              className="h-[38px] max-w-[220px] rounded-full px-5 font-medium sm:h-9"
            >
              {submitting && <Spinner data-icon="inline-start" className="size-3.5" />}
              <span className="truncate">{t(buttonLabel)}</span>
            </Button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  )
}

export function RemoveLocalFolderDialog({
  target,
  onOpenChange,
  onConfirm,
  pending,
}: {
  target: FilesystemRootItem | null
  onOpenChange: (open: boolean) => void
  onConfirm: () => void | Promise<void>
  pending: boolean
}) {
  const { t } = useI18n()
  const label = target ? resolveRootDisplayLabel(target) : ""
  return (
    <ConfirmAlertDialog
      open={Boolean(target)}
      onOpenChange={onOpenChange}
      title={t(`移除目录「${label}」？`)}
      description={t("仅从列表移除快捷入口，不会删除电脑上的原文件。")}
      confirmLabel={t("移除")}
      cancelLabel={t("取消")}
      destructive={false}
      pending={pending}
      onConfirm={onConfirm}
    />
  )
}
