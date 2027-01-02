import * as React from "react"
import {
  ArrowUpRightIcon,
  FileTextIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  PaperclipIcon,
  PlusIcon,
  SendIcon,
  TagIcon,
  UsersIcon,
  XIcon,
} from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { gatewayApi, type TaskBot } from "@/lib/gateway-api"
import { fetchOfficeBotGroups, type OfficeBotGroupPublicItem, type OfficeTagCount } from "@/office/office-api"
import {
  fetchOfficeChannels,
  pushToOfficeChannel,
  type OfficeChannelPublicItem,
} from "@/office/office-channels-api"
import {
  extractChannelErrorMessage,
  isTextDeliverableExt,
} from "@/office/office-channels-helpers"
import { OFFICE_MAX_INGEST_BYTES } from "@/office/office-attachments"
import { DocThumbSvg } from "@/office/office-artwork"
import { OfficeEmployeeAvatar } from "@/office/office-employee-avatar"
import {
  buildSaveFormatFileName,
  detectRecommendedOutputFormat,
  getFormatDisplayLabel,
  getGeneratingLabel,
  hasMarkdownTable,
  OFFICE_SAVE_FORMAT_OPTIONS,
  type OfficeSaveOutputFormat,
} from "@/office/office-deliverable-format-helpers"
import { inferExpertBadge } from "@/office/office-group-helpers"
import {
  extractDefaultDeliverableTitle,
  MAX_PROJECT_TAG_LENGTH,
  MAX_PROJECT_TAGS_PER_ITEM,
  normalizeLocalProjectTags,
  type OfficeBriefingQuote,
  type OfficeDeliverableHandoffPayload,
} from "@/office/office-handoff-types"
import {
  downloadOfficeDeliverableBlob,
  ingestOfficeDeliverableWithMeta,
  type OfficeDeliverableItem,
} from "@/office/office-sprint2-api"
import { cn } from "@/lib/utils"

/* -------------------------------------------------------------------------- */
/* 1. 汇报「继续追问」引用条（工作区 / 协作群 / 数字员工 1v1 共用）                 */
/* -------------------------------------------------------------------------- */

export function OfficeQuoteBanner({
  quote,
  onRemove,
  className,
}: {
  quote: OfficeBriefingQuote | null
  onRemove: () => void
  className?: string
}) {
  if (!quote) return null
  return (
    <div
      className={cn(
        "mb-2 flex items-center justify-between gap-2 rounded-xl bg-[var(--info-soft)] px-3 py-1.5 text-xs text-[var(--info-foreground)]",
        className
      )}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
        <PaperclipIcon className="size-3.5 shrink-0" />
        <span className="truncate">引用：《{quote.title}》</span>
      </span>
      <button
        type="button"
        aria-label="取消引用"
        onClick={onRemove}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-black/10 dark:hover:bg-white/10 max-sm:min-h-[44px] max-sm:min-w-[44px]"
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 2. 轻量项目标签编辑气泡 / 窄屏贴底 Sheet                                      */
/* -------------------------------------------------------------------------- */

export function OfficeTagEditorPopover({
  tags,
  availableTags,
  onChangeTags,
  alwaysVisible = false,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
  popoverAlign = "left",
  triggerContent,
  triggerClassName,
  triggerAriaLabel = "管理项目标签",
  className,
}: {
  tags: string[]
  availableTags: OfficeTagCount[]
  onChangeTags: (nextTags: string[]) => Promise<void> | void
  alwaysVisible?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideTrigger?: boolean
  popoverAlign?: "left" | "right"
  triggerContent?: React.ReactNode
  triggerClassName?: string
  triggerAriaLabel?: string
  className?: string
}) {
  const [innerOpen, setInnerOpen] = React.useState(false)
  const isControlled = typeof controlledOpen === "boolean"
  const open = isControlled ? controlledOpen : innerOpen
  const setOpen = React.useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const value = typeof next === "function" ? next(open) : next
      if (!isControlled) setInnerOpen(value)
      controlledOnOpenChange?.(value)
    },
    [controlledOnOpenChange, isControlled, open]
  )
  const [isMobile, setIsMobile] = React.useState(false)
  const [draft, setDraft] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const rootRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return
    const mq = window.matchMedia("(max-width: 639px)")
    const sync = () => setIsMobile(mq.matches)
    sync()
    mq.addEventListener?.("change", sync)
    return () => mq.removeEventListener?.("change", sync)
  }, [])

  React.useEffect(() => {
    if (!open || isMobile) return
    const onDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    document.addEventListener("mousedown", onDocDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onDocDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open, isMobile, setOpen])

  const commitTags = async (next: string[]) => {
    if (busy) return
    setBusy(true)
    try {
      await onChangeTags(next)
    } finally {
      setBusy(false)
    }
  }

  const handleAdd = async (raw: string) => {
    const clean = raw.replace(/[\r\n\t]+/g, " ").trim()
    if (!clean) return
    if (clean.length > MAX_PROJECT_TAG_LENGTH) {
      toast.add({ title: `单个项目标签最多 ${MAX_PROJECT_TAG_LENGTH} 个字`, type: "warning" })
      return
    }
    if (tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setDraft("")
      return
    }
    if (tags.length >= MAX_PROJECT_TAGS_PER_ITEM) {
      toast.add({ title: `最多添加 ${MAX_PROJECT_TAGS_PER_ITEM} 个标签`, type: "warning" })
      return
    }
    const next = normalizeLocalProjectTags([...tags, clean])
    setDraft("")
    await commitTags(next)
  }

  const handleRemove = async (target: string) => {
    await commitTags(tags.filter((t) => t !== target))
  }

  const reachedMax = tags.length >= MAX_PROJECT_TAGS_PER_ITEM
  const quickSuggestions = availableTags.filter(
    (entry) => !tags.some((t) => t.toLowerCase() === entry.tag.toLowerCase())
  )

  const renderBody = () => (
    <div className="flex flex-col gap-3">
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--office-vermilion-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--office-vermilion)]"
            >
              <span>
                <span className="mr-0.5 opacity-65">#</span>
                {tag}
              </span>
              <button
                type="button"
                aria-label={`移除标签 ${tag}`}
                disabled={busy}
                onClick={() => void handleRemove(tag)}
                className="inline-flex size-4 items-center justify-center rounded-full hover:bg-foreground/[0.06] dark:hover:bg-white/[0.08] max-sm:min-h-[44px] max-sm:min-w-[44px]"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {quickSuggestions.length > 0 && !reachedMax && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-medium text-[var(--office-fg-muted)]">常用标签</span>
          <div className="flex flex-wrap gap-1.5">
            {quickSuggestions.slice(0, 8).map((entry) => (
              <button
                key={entry.tag}
                type="button"
                disabled={busy}
                onClick={() => void handleAdd(entry.tag)}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--office-muted)] px-2.5 py-1 text-[11px] font-medium text-[var(--office-fg-secondary)] hover:bg-[var(--office-hover)] hover:text-[var(--office-fg)] tabular-nums max-sm:min-h-[44px]"
              >
                <span>
                  <span className="mr-0.5 opacity-65">#</span>
                  {entry.tag}
                </span>
                <span className="opacity-60">{entry.count}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <input
            value={draft}
            disabled={reachedMax || busy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === "Enter") {
                e.preventDefault()
                void handleAdd(draft)
              }
            }}
            placeholder={reachedMax ? `最多添加 ${MAX_PROJECT_TAGS_PER_ITEM} 个标签` : "输入新标签后回车"}
            className="h-8 flex-1 rounded-xl bg-[var(--office-muted)] px-3 text-xs text-[var(--office-fg)] outline-none placeholder:text-[var(--office-fg-muted)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-55 max-sm:min-h-[44px]"
          />
          {!reachedMax && (
            <button
              type="button"
              disabled={busy || !draft.trim()}
              onClick={() => void handleAdd(draft)}
              className="inline-flex h-8 shrink-0 items-center justify-center rounded-xl bg-[var(--office-secondary)] px-2.5 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] disabled:opacity-45 max-sm:min-h-[44px]"
            >
              <PlusIcon className="size-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  )

  return (
    <div ref={rootRef} className={cn("relative inline-flex", className)}>
      {!hideTrigger && (
        <button
          type="button"
          aria-label={triggerAriaLabel}
          title={triggerAriaLabel}
          onClick={(e) => {
            e.stopPropagation()
            setOpen((v) => !v)
          }}
          className={
            triggerClassName ||
            cn(
              "inline-flex items-center gap-1 rounded-full bg-[var(--office-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--office-fg-secondary)] transition-opacity hover:bg-[var(--office-hover)] hover:text-[var(--office-fg)] max-sm:min-h-[44px] max-sm:px-3 max-sm:opacity-100",
              !alwaysVisible && "sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
            )
          }
        >
          {triggerContent ?? (
            <>
              <TagIcon className="size-3" />
              <span>+ 标签</span>
            </>
          )}
        </button>
      )}

      {open && !isMobile && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "office-card-surface absolute top-[calc(100%+6px)] z-50 w-[276px] max-w-[calc(100cqi-16px)] rounded-2xl p-3 shadow-[var(--office-shadow-lift)]",
            popoverAlign === "right" ? "right-0" : "left-0"
          )}
        >
          {renderBody()}
        </div>
      )}

      <Sheet open={open && isMobile} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          className="rounded-t-[var(--radius-2xl)] bg-[var(--office-card)] px-4 pt-4 pb-6 text-[var(--office-fg)]"
        >
          <SheetHeader className="pb-2 text-left">
            <SheetTitle className="text-sm font-semibold">项目标签</SheetTitle>
            <SheetDescription className="sr-only">管理该文件的项目或活动标签</SheetDescription>
          </SheetHeader>
          {renderBody()}
        </SheetContent>
      </Sheet>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 3. 对话单条回复「存为成果」极简 440px 弹窗                                     */
/* -------------------------------------------------------------------------- */

export function OfficeSaveDeliverableDialog({
  open,
  onOpenChange,
  contentText,
  sessionId,
  groupId,
  sourceBotName,
  originLabel,
  sourceScheduleId,
  sourceRunId,
  availableTags = [],
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  contentText: string
  sessionId?: string
  groupId?: string
  sourceBotName?: string
  originLabel?: string
  sourceScheduleId?: string
  sourceRunId?: string
  availableTags?: OfficeTagCount[]
  onSaved?: (item: OfficeDeliverableItem) => void
}) {
  const [title, setTitle] = React.useState("")
  const [outputFormat, setOutputFormat] = React.useState<OfficeSaveOutputFormat>("docx")
  const [recommendedFormat, setRecommendedFormat] = React.useState<OfficeSaveOutputFormat>("docx")
  const [selectedTags, setSelectedTags] = React.useState<string[]>([])
  const [tagDraft, setTagDraft] = React.useState("")
  const [saveError, setSaveError] = React.useState("")
  const [saving, setSaving] = React.useState(false)

  const contentHasTable = React.useMemo(() => hasMarkdownTable(contentText), [contentText])

  React.useEffect(() => {
    if (!open) return
    const rec = detectRecommendedOutputFormat(contentText)
    setRecommendedFormat(rec)
    setOutputFormat(rec)
    setTitle(extractDefaultDeliverableTitle(contentText))
    setSelectedTags([])
    setTagDraft("")
    setSaveError("")
  }, [open, contentText])

  const addTag = (raw: string) => {
    const clean = raw.replace(/[\r\n\t]+/g, " ").trim()
    if (!clean) return
    if (clean.length > MAX_PROJECT_TAG_LENGTH) {
      toast.add({ title: `单个项目标签最多 ${MAX_PROJECT_TAG_LENGTH} 个字`, type: "warning" })
      return
    }
    if (selectedTags.length >= MAX_PROJECT_TAGS_PER_ITEM) {
      toast.add({ title: `最多添加 ${MAX_PROJECT_TAGS_PER_ITEM} 个标签`, type: "warning" })
      return
    }
    setSelectedTags((prev) => normalizeLocalProjectTags([...prev, clean]))
    setTagDraft("")
  }

  const handleSave = async (overrideFormat?: OfficeSaveOutputFormat) => {
    const targetFormat = overrideFormat ?? outputFormat
    const cleanTitle = title.trim() || extractDefaultDeliverableTitle(contentText)
    if (saving || !contentText.trim()) return
    setSaveError("")
    setSaving(true)
    try {
      const pendingTags = tagDraft.trim()
        ? normalizeLocalProjectTags([...selectedTags, tagDraft])
        : selectedTags
      const res = await ingestOfficeDeliverableWithMeta({
        fileName: buildSaveFormatFileName(cleanTitle, targetFormat),
        displayTitle: cleanTitle,
        contentText,
        outputFormat: targetFormat,
        sessionId,
        groupId,
        sourceBotName: sourceBotName || "对话产出",
        originLabel: originLabel || "对话归档",
        projectTags: pendingTags,
        sourceScheduleId,
        sourceRunId,
      })
      if (!res.item) {
        setSaveError("文档转换未成功，您可以重试或先存为轻量文本。")
        return
      }
      onOpenChange(false)
      onSaved?.(res.item)
      toast.add({
        title: `已保存「${res.item.displayTitle}」`,
        type: "success",
      })
      if (res.formatNote) {
        toast.add({ title: res.formatNote, type: "info" })
      }
    } catch (err) {
      setSaveError(
        extractChannelErrorMessage(err, "文档转换未成功，您可以重试或先存为轻量文本。")
      )
    } finally {
      setSaving(false)
    }
  }

  const quickTags = availableTags.filter(
    (entry) => !selectedTags.some((t) => t.toLowerCase() === entry.tag.toLowerCase())
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-[var(--radius-2xl)] bg-[var(--office-card)] p-5 text-[var(--office-fg)] sm:max-w-[468px]">
        <DialogHeader>
          <DialogTitle>存为文件</DialogTitle>
          <DialogDescription className="sr-only">
            选择保存格式、标题与可选项目标签后保存
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 py-1">
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-[var(--office-fg-secondary)]">保存格式</span>
            <div role="radiogroup" aria-label="保存格式" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {OFFICE_SAVE_FORMAT_OPTIONS.map((opt) => {
                const selected = outputFormat === opt.id
                const isRecommended = recommendedFormat === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={saving}
                    onClick={() => {
                      setOutputFormat(opt.id)
                      if (saveError) setSaveError("")
                    }}
                    className={cn(
                      "relative flex flex-col items-center justify-center gap-1.5 rounded-2xl px-2 py-3 text-center transition-colors disabled:opacity-50 max-sm:min-h-[68px]",
                      selected
                        ? "bg-[var(--office-vermilion-soft)] ring-1 ring-[var(--office-vermilion)]/60"
                        : "bg-[var(--office-muted)] hover:bg-[var(--office-hover)]"
                    )}
                  >
                    {isRecommended && (
                      <span
                        className={cn(
                          "absolute top-1.5 right-1.5 rounded-full px-1.5 py-0.5 text-[10px] leading-none",
                          selected
                            ? "bg-[var(--office-card)] font-semibold text-[var(--office-vermilion)] shadow-2xs"
                            : "bg-[var(--office-vermilion-soft)] font-medium text-[var(--office-vermilion)]"
                        )}
                      >
                        推荐
                      </span>
                    )}
                    <div className="flex h-9 w-8 items-center justify-center">
                      {opt.id === "xlsx" ? (
                        <DocThumbSvg type="sheet" small />
                      ) : opt.id === "docx" ? (
                        <DocThumbSvg type="doc" small />
                      ) : opt.id === "pptx" ? (
                        <DocThumbSvg type="ppt" small />
                      ) : (
                        <span className="flex h-9 w-8 items-center justify-center rounded-md border border-[var(--office-svg-paper-stroke)] bg-[var(--office-svg-paper)]">
                          <FileTextIcon className="size-4 text-[var(--office-fg-muted)]" />
                        </span>
                      )}
                    </div>
                    <span
                      className={cn(
                        "text-xs",
                        selected
                          ? "font-semibold text-[var(--office-vermilion)]"
                          : "font-medium text-[var(--office-fg)]"
                      )}
                    >
                      {getFormatDisplayLabel(opt.id)}
                    </span>
                  </button>
                )
              })}
            </div>

            {outputFormat === "xlsx" && !contentHasTable && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--warning-soft)] px-3 py-2 text-xs text-[var(--warning-foreground)]">
                <span>当前内容未检测到表格，将按条目整理为单表</span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setOutputFormat("docx")}
                  className="shrink-0 font-semibold underline underline-offset-2 max-sm:min-h-[44px]"
                >
                  改存 Word
                </button>
              </div>
            )}
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-[var(--office-fg-secondary)]">文件标题</span>
            <input
              autoFocus
              disabled={saving}
              value={title}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === "Enter") {
                  e.preventDefault()
                  void handleSave()
                }
              }}
              className="h-9 w-full rounded-xl bg-[var(--office-muted)] px-3 text-[13px] text-[var(--office-fg)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-55 max-sm:min-h-[44px]"
            />
          </label>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-[var(--office-fg-secondary)]">
              项目标签（选填）
            </span>
            {selectedTags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {selectedTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--office-vermilion-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--office-vermilion)]"
                  >
                    <span>#{tag}</span>
                    <button
                      type="button"
                      aria-label={`移除标签 ${tag}`}
                      disabled={saving}
                      onClick={() => setSelectedTags((prev) => prev.filter((t) => t !== tag))}
                      className="inline-flex size-4 items-center justify-center rounded-full hover:bg-foreground/[0.06] dark:hover:bg-white/[0.08] max-sm:min-h-[44px] max-sm:min-w-[44px]"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <input
                value={tagDraft}
                disabled={saving || selectedTags.length >= MAX_PROJECT_TAGS_PER_ITEM}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === "Enter") {
                    e.preventDefault()
                    addTag(tagDraft)
                  }
                }}
                placeholder="输入新标签后回车"
                className="h-9 flex-1 rounded-xl bg-[var(--office-muted)] px-3 text-xs text-[var(--office-fg)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-55 max-sm:min-h-[44px]"
              />
              <button
                type="button"
                disabled={
                  saving || !tagDraft.trim() || selectedTags.length >= MAX_PROJECT_TAGS_PER_ITEM
                }
                onClick={() => addTag(tagDraft)}
                className="inline-flex h-9 items-center justify-center rounded-xl bg-[var(--office-secondary)] px-3 text-xs font-medium text-[var(--office-fg)] disabled:opacity-45 max-sm:min-h-[44px]"
              >
                添加
              </button>
            </div>
            {quickTags.length > 0 && selectedTags.length < MAX_PROJECT_TAGS_PER_ITEM && (
              <div className="flex flex-wrap gap-1.5">
                {quickTags.slice(0, 6).map((entry) => (
                  <button
                    key={entry.tag}
                    type="button"
                    disabled={saving}
                    onClick={() => addTag(entry.tag)}
                    className="rounded-full bg-[var(--office-muted)] px-2.5 py-0.5 text-[11px] text-[var(--office-fg-secondary)] hover:bg-[var(--office-hover)] max-sm:min-h-[44px]"
                  >
                    #{entry.tag}
                  </button>
                ))}
              </div>
            )}
          </div>

          {saveError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--destructive-soft)] px-3 py-2 text-xs text-[var(--destructive-foreground)]">
              <span className="min-w-0 flex-1">{saveError}</span>
              {outputFormat !== "md" && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setOutputFormat("md")
                    void handleSave("md")
                  }}
                  className="shrink-0 font-semibold underline underline-offset-2 max-sm:min-h-[44px]"
                >
                  改存轻量文本
                </button>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="flex-row justify-end gap-2 rounded-b-[20px]">
          <button
            type="button"
            disabled={saving}
            onClick={() => onOpenChange(false)}
            className="inline-flex h-9 items-center justify-center rounded-full bg-[var(--office-secondary)] px-4 text-xs font-medium text-[var(--office-fg)] disabled:opacity-45 max-sm:min-h-[44px]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-[var(--office-primary)] px-5 text-xs font-semibold text-[var(--office-primary-fg)] hover:opacity-90 disabled:opacity-50 max-sm:min-h-[44px]"
          >
            {saving && <Spinner className="size-3.5" />}
            <span>{saving ? getGeneratingLabel(outputFormat) : "生成并保存"}</span>
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/* -------------------------------------------------------------------------- */
/* 3b. 对话回复底部可点成品芯片（桌面切右侧预览 / 窄屏直达预览）                 */
/* -------------------------------------------------------------------------- */

export function OfficeDeliverableChip({
  item,
  onClick,
}: {
  item: OfficeDeliverableItem
  onClick: () => void
}) {
  const toneClass =
    item.category === "sheet"
      ? "bg-[var(--office-badge-finance-bg)] text-[var(--office-badge-finance-ink)]"
      : item.category === "ppt"
        ? "bg-[var(--office-badge-slides-bg)] text-[var(--office-badge-slides-ink)]"
        : item.category === "image"
          ? "bg-[var(--office-badge-visual-bg)] text-[var(--office-badge-visual-ink)]"
          : "bg-[var(--office-badge-legal-bg)] text-[var(--office-badge-legal-ink)]"
  const shortExt = (item.ext || item.category || "DOC").replace(/^\./, "").toUpperCase()
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex max-w-full items-center gap-2 rounded-xl bg-[var(--office-card)] px-2.5 py-1.5 text-left text-xs text-[var(--office-fg)] shadow-2xs transition-colors hover:bg-[var(--office-card-warm)] max-sm:min-h-[44px]"
    >
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold",
          toneClass
        )}
      >
        {shortExt.slice(0, 2)}
      </span>
      <span className="truncate font-medium">{item.displayTitle}</span>
      <span className="shrink-0 font-mono text-[10px] text-[var(--office-fg-muted)] uppercase">
        {shortExt}
      </span>
      <ArrowUpRightIcon className="size-3 shrink-0 text-[var(--office-fg-muted)]" />
    </button>
  )
}

/* -------------------------------------------------------------------------- */
/* 4. 成果库 / 预览舞台「继续流转」目标选择器（鉴权下载 Blob -> File -> 追加挂载）  */
/* -------------------------------------------------------------------------- */

export function OfficeDeliverableFlowMenu({
  artifactId,
  title,
  ext,
  sizeBytes,
  onHandoff,
  onOpenChannelSettings,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
  popoverAlign = "right",
  triggerContent,
  triggerClassName,
  triggerAriaLabel = "转发文件",
  className,
}: {
  artifactId: string
  title: string
  ext?: string
  sizeBytes?: number
  onHandoff: (payload: OfficeDeliverableHandoffPayload) => void
  onOpenChannelSettings?: () => void
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideTrigger?: boolean
  popoverAlign?: "left" | "right"
  triggerContent?: React.ReactNode
  triggerClassName?: string
  triggerAriaLabel?: string
  className?: string
}) {
  const [innerOpen, setInnerOpen] = React.useState(false)
  const isControlled = typeof controlledOpen === "boolean"
  const open = isControlled ? controlledOpen : innerOpen
  const setOpen = React.useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const value = typeof next === "function" ? next(open) : next
      if (!isControlled) setInnerOpen(value)
      controlledOnOpenChange?.(value)
    },
    [controlledOnOpenChange, isControlled, open]
  )
  const [isMobile, setIsMobile] = React.useState(false)
  const [bots, setBots] = React.useState<TaskBot[]>([])
  const [groups, setGroups] = React.useState<OfficeBotGroupPublicItem[]>([])
  const [channels, setChannels] = React.useState<OfficeChannelPublicItem[]>([])
  const [loadingTargets, setLoadingTargets] = React.useState(false)
  const [preparing, setPreparing] = React.useState(false)
  const [pushingChannelId, setPushingChannelId] = React.useState<string | null>(null)
  const rootRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return
    const mq = window.matchMedia("(max-width: 639px)")
    const sync = () => setIsMobile(mq.matches)
    sync()
    mq.addEventListener?.("change", sync)
    return () => mq.removeEventListener?.("change", sync)
  }, [])

  React.useEffect(() => {
    if (!open) return
    let alive = true
    setLoadingTargets(true)
    void Promise.all([
      gatewayApi.listTaskBots().catch(() => ({ bots: [] as TaskBot[] })),
      fetchOfficeBotGroups().catch(() => []),
      fetchOfficeChannels().catch(() => ({
        channels: [] as OfficeChannelPublicItem[],
        capabilities: { feishuPluginReady: false },
      })),
    ])
      .then(([botRes, grpList, chDir]) => {
        if (!alive) return
        setBots(Array.isArray(botRes.bots) ? botRes.bots.filter((b) => b.enabled !== false) : [])
        setGroups(Array.isArray(grpList) ? grpList.filter((g) => g.enabled !== false) : [])
        setChannels(chDir.channels.filter((c) => c.enabled))
      })
      .finally(() => {
        if (alive) setLoadingTargets(false)
      })
    return () => {
      alive = false
    }
  }, [open])

  React.useEffect(() => {
    if (!open || isMobile) return
    const onDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    document.addEventListener("mousedown", onDocDown)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("mousedown", onDocDown)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open, isMobile, setOpen])

  const handlePickTarget = async (target: OfficeDeliverableHandoffPayload["target"]) => {
    if (preparing) return
    if (typeof sizeBytes === "number" && sizeBytes > OFFICE_MAX_INGEST_BYTES) {
      toast.add({
        title: "文件超过 20 MB 附件上限，建议下载后精简再上传",
        type: "warning",
      })
      return
    }
    setPreparing(true)
    try {
      const blob = await downloadOfficeDeliverableBlob(artifactId)
      if (!blob || blob.size === 0) {
        toast.add({ title: "暂时无法读取原件，请稍后重试", type: "warning" })
        return
      }
      if (blob.size > OFFICE_MAX_INGEST_BYTES) {
        toast.add({
          title: "文件超过 20 MB 附件上限，建议下载后精简再上传",
          type: "warning",
        })
        return
      }
      const fileName =
        ext && !title.toLowerCase().endsWith(`.${ext.toLowerCase()}`)
          ? `${title}.${ext}`
          : title
      const file = new File([blob], fileName, {
        type: blob.type || "application/octet-stream",
      })
      setOpen(false)
      onHandoff({ target, files: [file] })
    } catch {
      toast.add({ title: "暂时无法读取原件，请稍后重试", type: "warning" })
    } finally {
      setPreparing(false)
    }
  }

  const handlePushChannel = async (ch: OfficeChannelPublicItem) => {
    if (preparing || pushingChannelId) return
    setPushingChannelId(ch.id)
    try {
      const res = await pushToOfficeChannel({
        channelId: ch.id,
        sourceType: "deliverable",
        artifactId,
      })
      setOpen(false)
      toast.add({
        title: `已推送至「${res.channelName || ch.name}」`,
        type: "success",
      })
    } catch (err) {
      toast.add({
        title: extractChannelErrorMessage(err, "推送失败，请稍后重试"),
        type: "warning",
      })
    } finally {
      setPushingChannelId(null)
    }
  }

  const isTextFormat = isTextDeliverableExt(ext)
  const renderMenu = () => (
    <div className="flex max-h-[380px] flex-col gap-1 overflow-y-auto pr-0.5 max-sm:max-h-[60vh]">
      {preparing && (
        <div className="flex items-center gap-2 rounded-xl bg-[var(--info-soft)] px-3 py-2 text-xs text-[var(--info-foreground)]">
          <Spinner className="size-3.5" />
          <span>准备文件中…</span>
        </div>
      )}

      <div className="px-3 pt-1.5 pb-1 text-[11px] font-medium text-[var(--office-fg-muted)]">
        发给数字员工修改
      </div>

      {loadingTargets ? (
        <div className="flex items-center gap-2 px-3 py-2 text-xs text-[var(--office-fg-muted)]">
          <Spinner className="size-3.5" />
          <span>读取列表…</span>
        </div>
      ) : (
        <>
          {bots.length === 0 ? (
            <div className="mx-2 rounded-xl bg-[var(--office-muted)] px-3 py-2 text-xs text-[var(--office-fg-secondary)]">
              还没有数字员工，可先去人才市场聘用
            </div>
          ) : (
            bots.map((bot) => (
            <button
              key={bot.id}
              type="button"
              disabled={preparing}
              onClick={() => void handlePickTarget({ kind: "taskbot", botId: bot.id })}
              className="flex w-full items-center justify-between gap-2.5 rounded-[10px] px-3 py-2 text-left text-[13px] hover:bg-[var(--office-muted)] disabled:opacity-50 max-sm:min-h-[44px]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <OfficeEmployeeAvatar
                  avatar={bot.avatar}
                  seed={bot.id}
                  badge={inferExpertBadge(`${bot.name} ${bot.description ?? ""}`)}
                  small
                />
                <span className="truncate font-medium">{bot.name}</span>
              </span>
            </button>
          ))
          )}

          {groups.length > 0 && (
            <>
              <div className="mt-1 px-3 pt-2 pb-1 text-[11px] font-medium text-[var(--office-fg-muted)]">
                发到协作群讨论
              </div>
              {groups.map((grp) => (
                <button
                  key={grp.id}
                  type="button"
                  disabled={preparing || Boolean(pushingChannelId)}
                  onClick={() => void handlePickTarget({ kind: "botgroup", groupId: grp.id })}
                  className="flex w-full items-center justify-between gap-2.5 rounded-[10px] px-3 py-2 text-left text-[13px] hover:bg-[var(--office-muted)] disabled:opacity-50 max-sm:min-h-[44px]"
                >
                  <span className="truncate font-medium">{grp.name}</span>
                  <span className="shrink-0 text-[11px] text-[var(--office-fg-muted)] tabular-nums">
                    {grp.memberCount} 位专家
                  </span>
                </button>
              ))}
            </>
          )}

          {/* 第 3 组：推送到微信 / 飞书 / 企微群（不新增平级大按钮） */}
          <div className="mt-1 px-3 pt-2 pb-1 text-[11px] font-medium text-[var(--office-fg-muted)]">
            推送到微信 / 飞书 / 企微
          </div>
          {!isTextFormat && (
            <div className="mx-2 mb-1.5 rounded-lg bg-[var(--office-card-warm)] px-2.5 py-1.5 text-[11px] leading-[1.45] text-[var(--office-fg-secondary)]">
              将发送该文件的标题、摘要与关键信息
            </div>
          )}
          {channels.length === 0 ? (
            <div className="mx-2 flex flex-col items-start gap-1.5 rounded-xl bg-[var(--office-muted)] px-3 py-2 text-xs text-[var(--office-fg-secondary)]">
              <span>还没有连接微信、飞书或企业微信群</span>
              {onOpenChannelSettings && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false)
                    onOpenChannelSettings()
                  }}
                  className="font-medium text-[var(--office-vermilion)] hover:underline max-sm:min-h-[44px]"
                >
                  去连接通道 →
                </button>
              )}
            </div>
          ) : (
            channels.map((ch) => {
              const Icon =
                ch.kind === "wechat"
                  ? MessageCircleIcon
                  : ch.kind === "feishu"
                    ? MessageSquareIcon
                    : UsersIcon
              const toneClass =
                ch.kind === "wechat"
                  ? "bg-[var(--office-badge-finance-bg)] text-[var(--office-badge-finance-ink)]"
                  : ch.kind === "feishu"
                    ? "bg-[var(--office-badge-legal-bg)] text-[var(--office-badge-legal-ink)]"
                    : "bg-[var(--office-badge-visual-bg)] text-[var(--office-badge-visual-ink)]"
              return (
                <button
                  key={ch.id}
                  type="button"
                  disabled={preparing || Boolean(pushingChannelId)}
                  onClick={() => void handlePushChannel(ch)}
                  className="flex w-full items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-left text-[13px] hover:bg-[var(--office-muted)] disabled:opacity-50 max-sm:min-h-[44px]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "inline-flex size-6 shrink-0 items-center justify-center rounded-md",
                        toneClass
                      )}
                    >
                      <Icon className="size-3.5" />
                    </span>
                    <span className="truncate font-medium">{ch.name}</span>
                  </span>
                  {pushingChannelId === ch.id ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[var(--office-fg-muted)]">
                      <Spinner className="size-3" />
                      <span>推送中…</span>
                    </span>
                  ) : ch.kind === "wechat" && ch.needsActivationMessage ? (
                    <span className="shrink-0 text-[11px] text-[var(--warning-foreground)]">
                      待激活
                    </span>
                  ) : null}
                </button>
              )
            })
          )}
        </>
      )}
    </div>
  )

  return (
    <div ref={rootRef} className={cn("relative inline-flex", className)}>
      {!hideTrigger && (
        <button
          type="button"
          disabled={preparing}
          aria-label={triggerAriaLabel}
          title={triggerAriaLabel}
          onClick={(e) => {
            e.stopPropagation()
            setOpen((v) => !v)
          }}
          className={
            triggerClassName ||
            "inline-flex h-8 items-center gap-1 rounded-[10px] bg-[var(--office-secondary)] px-3 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] disabled:opacity-50 max-sm:min-h-[44px]"
          }
        >
          {preparing ? (
            <Spinner className="size-3.5" />
          ) : (
            triggerContent ?? (
              <>
                <SendIcon className="size-3" />
                <span>转发</span>
              </>
            )
          )}
        </button>
      )}

      {open && !isMobile && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "office-card-surface absolute top-[calc(100%+6px)] z-50 w-[288px] max-w-[calc(100cqi-16px)] rounded-2xl p-2 shadow-[var(--office-shadow-lift)]",
            popoverAlign === "left" ? "left-0" : "right-0"
          )}
        >
          {renderMenu()}
        </div>
      )}

      <Sheet open={open && isMobile} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          className="rounded-t-[var(--radius-2xl)] bg-[var(--office-card)] px-4 pt-4 pb-6 text-[var(--office-fg)]"
        >
          <SheetHeader className="pb-2 text-left">
            <SheetTitle className="text-sm font-semibold">转发</SheetTitle>
            <SheetDescription className="sr-only">选择接收该文件的数字员工或协作群</SheetDescription>
          </SheetHeader>
          {renderMenu()}
        </SheetContent>
      </Sheet>
    </div>
  )
}
