import * as React from "react"
import { FileTextIcon, PaperclipIcon, XIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import {
  extractClipboardFiles,
  isPendingImageFile,
  shouldPreventDefaultOnFilePaste,
} from "@/lib/clipboard-files"
import { buildLocalFileRefKey, type OfficeLocalFileRef } from "@/office/office-handoff-types"
import { cn } from "@/lib/utils"

export { buildLocalFileRefKey }

export interface OfficePendingAttachment {
  id: string
  /** 常规浏览器上传文件；本地文件夹直连引用项留空，避免前端读入内存重传。 */
  file?: File
  isImage: boolean
  previewUrl?: string
  /** 若通过 `@` 引用成果库挂载，记录来源成果 ID 以支持去重。 */
  sourceArtifactId?: string
  /** 若来自本地文件夹直连，记录只读引用以走免上传 attach（严禁入成果库）。 */
  localFileRef?: OfficeLocalFileRef
  /** 发送预检失败时挂载单芯片人话原因，供用户一键剔除。 */
  errorMessage?: string
}

export interface AddLocalFileRefsResult {
  addedCount: number
  dedupedCount: number
  skippedCount: number
}

export function getOfficeAttachmentName(item: OfficePendingAttachment): string {
  return item.localFileRef?.name || item.file?.name || "附件"
}

export function getOfficeAttachmentSize(item: OfficePendingAttachment): number {
  return item.localFileRef?.sizeBytes ?? item.file?.size ?? 0
}

export interface OfficePendingMentionDownload {
  id: string
  fileName: string
  controller: AbortController
}

const INGESTABLE_EXT_RE = /\.(docx?|xlsx?|csv|pptx?|pdf|txt|md|html?|png|jpe?g|webp|gif|bmp)$/i
export const OFFICE_MAX_INGEST_BYTES = 20 * 1024 * 1024

export function isIngestableOfficeFile(file: File): boolean {
  return (
    INGESTABLE_EXT_RE.test(file.name) &&
    file.size > 0 &&
    file.size <= OFFICE_MAX_INGEST_BYTES
  )
}

export function formatOfficeFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : ""
      const idx = result.indexOf(",")
      resolve(idx >= 0 ? result.slice(idx + 1) : result)
    }
    reader.onerror = () => reject(new Error("读取文件内容失败"))
    reader.readAsDataURL(file)
  })
}

export function triggerOfficeBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement("a")
    link.href = url
    link.download = fileName || "download"
    document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 3000)
  }
}

/**
 * 统一办公附件管理 Hook（首页 / 我的任务 / 办公协作群 3 处复用）：
 * - 支持多文件选择器 `<input type="file" multiple>`；
 * - 支持容器拖拽放下；
 * - 支持 `Ctrl+V` / `Cmd+V` 剪贴板粘贴图片与文件（复用 clipboard-files.ts）；
 * - 图片缩略图 ObjectURL 在移除或卸载时严格 revokeObjectURL 防内存泄漏。
 */
export function useOfficeAttachments(maxCount = 10) {
  const [items, setItems] = React.useState<OfficePendingAttachment[]>([])
  const [loadingItems, setLoadingItems] = React.useState<OfficePendingMentionDownload[]>([])
  const [dragging, setDragging] = React.useState(false)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const itemsRef = React.useRef<OfficePendingAttachment[]>(items)
  React.useLayoutEffect(() => { itemsRef.current = items })
  const loadingItemsRef = React.useRef<OfficePendingMentionDownload[]>(loadingItems)
  React.useLayoutEffect(() => { loadingItemsRef.current = loadingItems })

  React.useEffect(() => {
    return () => {
      for (const item of itemsRef.current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
      }
      for (const pending of loadingItemsRef.current) {
        pending.controller.abort()
      }
    }
  }, [])

  const addFiles = React.useCallback(
    (rawFiles: File[], sourceArtifactId?: string) => {
      if (rawFiles.length === 0) return
      setItems((prev) => {
        const next = [...prev]
        for (const file of rawFiles) {
          if (next.length >= maxCount) break
          if (
            sourceArtifactId &&
            next.some((it) => it.sourceArtifactId === sourceArtifactId)
          ) {
            continue
          }
          const dup = next.some(
            (it) =>
              !it.localFileRef &&
              it.file &&
              it.file.name === file.name &&
              it.file.size === file.size &&
              it.file.lastModified === file.lastModified
          )
          if (dup) continue
          const isImage = isPendingImageFile(file)
          const previewUrl =
            isImage && typeof URL.createObjectURL === "function"
              ? URL.createObjectURL(file)
              : undefined
          next.push({
            id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
            file,
            isImage,
            previewUrl,
            ...(sourceArtifactId ? { sourceArtifactId } : {}),
          })
        }
        return next
      })
    },
    [maxCount]
  )

  const addLocalFileRefs = React.useCallback(
    (refs: OfficeLocalFileRef[]): AddLocalFileRefsResult => {
      if (refs.length === 0) return { addedCount: 0, dedupedCount: 0, skippedCount: 0 }
      const current = itemsRef.current
      const existingKeys = new Set(
        current
          .filter((it) => it.localFileRef)
          .map((it) => buildLocalFileRefKey(it.localFileRef!))
      )
      let addedCount = 0
      let dedupedCount = 0
      let skippedCount = 0
      const toAdd: OfficePendingAttachment[] = []
      let projected = current.length

      for (const ref of refs) {
        const key = buildLocalFileRefKey(ref)
        if (existingKeys.has(key)) {
          dedupedCount += 1
          continue
        }
        if (projected >= maxCount) {
          skippedCount += 1
          continue
        }
        existingKeys.add(key)
        projected += 1
        addedCount += 1
        toAdd.push({
          id: `lcl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
          isImage: ref.category === "image",
          localFileRef: ref,
        })
      }

      if (toAdd.length > 0) {
        setItems((prev) => {
          const next = [...prev]
          for (const entry of toAdd) {
            if (next.length >= maxCount) break
            const k = buildLocalFileRefKey(entry.localFileRef!)
            if (next.some((it) => it.localFileRef && buildLocalFileRefKey(it.localFileRef) === k)) {
              continue
            }
            next.push(entry)
          }
          return next
        })
      }
      return { addedCount, dedupedCount, skippedCount }
    },
    [maxCount]
  )

  const setLocalFileErrors = React.useCallback(
    (failures: Array<{ folderId?: string; relativePath: string; fileName?: string; userMessage: string }>) => {
      if (failures.length === 0) {
        setItems((prev) => prev.map((it) => (it.errorMessage ? { ...it, errorMessage: undefined } : it)))
        return
      }
      setItems((prev) =>
        prev.map((it) => {
          if (!it.localFileRef) return it
          const matched = failures.find(
            (f) =>
              f.relativePath === it.localFileRef!.relativePath &&
              (!f.folderId || f.folderId === it.localFileRef!.folderId)
          )
          if (matched) return { ...it, errorMessage: matched.userMessage }
          return it.errorMessage ? { ...it, errorMessage: undefined } : it
        })
      )
    },
    []
  )

  const addLoadingItem = React.useCallback(
    (id: string, fileName: string, controller: AbortController) => {
      setLoadingItems((prev) => [...prev, { id, fileName, controller }])
    },
    []
  )

  const removeLoadingItem = React.useCallback((id: string) => {
    setLoadingItems((prev) => prev.filter((it) => it.id !== id))
  }, [])

  const cancelLoadingItem = React.useCallback((id: string) => {
    setLoadingItems((prev) => {
      const target = prev.find((it) => it.id === id)
      target?.controller.abort()
      return prev.filter((it) => it.id !== id)
    })
  }, [])

  const attachedArtifactIds = React.useMemo(() => {
    const set = new Set<string>()
    for (const it of items) {
      if (it.sourceArtifactId) set.add(it.sourceArtifactId)
    }
    return set
  }, [items])

  const removeItem = React.useCallback((id: string) => {
    setItems((prev) => {
      const target = prev.find((it) => it.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return prev.filter((it) => it.id !== id)
    })
  }, [])

  const clearAll = React.useCallback(() => {
    setItems((prev) => {
      for (const it of prev) {
        if (it.previewUrl) URL.revokeObjectURL(it.previewUrl)
      }
      return []
    })
  }, [])

  const openPicker = React.useCallback(() => {
    fileInputRef.current?.click()
  }, [])

  const handleInputChange = React.useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? [])
      addFiles(files)
      e.target.value = ""
    },
    [addFiles]
  )

  const handlePaste = React.useCallback(
    (e: React.ClipboardEvent) => {
      const files = extractClipboardFiles(e.clipboardData)
      if (files.length === 0) return
      if (shouldPreventDefaultOnFilePaste(e.clipboardData, files)) {
        e.preventDefault()
      }
      addFiles(files)
    },
    [addFiles]
  )

  const handleDragOver = React.useCallback((e: React.DragEvent) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault()
      setDragging(true)
    }
  }, [])

  const handleDragLeave = React.useCallback((e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragging(false)
    }
  }, [])

  const handleDrop = React.useCallback(
    (e: React.DragEvent) => {
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length === 0) return
      e.preventDefault()
      setDragging(false)
      addFiles(files)
    },
    [addFiles]
  )

  return {
    items,
    loadingItems,
    attachedArtifactIds,
    dragging,
    fileInputRef,
    addFiles,
    addLocalFileRefs,
    setLocalFileErrors,
    addLoadingItem,
    removeLoadingItem,
    cancelLoadingItem,
    removeItem,
    clearAll,
    openPicker,
    inputProps: {
      ref: fileInputRef,
      type: "file" as const,
      multiple: true,
      onChange: handleInputChange,
      className: "hidden",
      "aria-hidden": true,
    },
    dropProps: {
      onDragOver: handleDragOver,
      onDragLeave: handleDragLeave,
      onDrop: handleDrop,
    },
    handlePaste,
  }
}

export function OfficeAttachButton({
  onClick,
  compact = false,
  className,
}: {
  onClick: () => void
  compact?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="添加附件"
      title="添加附件（支持拖拽或 Ctrl+V 粘贴）"
      className={cn(
        "inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-xs font-medium text-[var(--office-fg-secondary)] transition-colors hover:bg-[var(--office-hover)] hover:text-[var(--office-fg)] max-sm:min-h-[44px] max-sm:min-w-[44px]",
        compact && "px-2",
        className
      )}
    >
      <PaperclipIcon className="size-3.5" />
      {!compact && <span>附件</span>}
    </button>
  )
}

export function OfficeAttachmentTray({
  items,
  loadingItems = [],
  onRemove,
  onCancelLoading,
  className,
}: {
  items: OfficePendingAttachment[]
  loadingItems?: OfficePendingMentionDownload[]
  onRemove: (id: string) => void
  onCancelLoading?: (id: string) => void
  className?: string
}) {
  if (items.length === 0 && loadingItems.length === 0) return null
  return (
    <div className={cn("flex flex-wrap gap-2 pb-1", className)}>
      {items.map((item) => {
        const displayName = getOfficeAttachmentName(item)
        const displaySize = getOfficeAttachmentSize(item)
        const isLocalRef = Boolean(item.localFileRef)
        const hasError = Boolean(item.errorMessage)
        return (
          <div
            key={item.id}
            title={hasError ? item.errorMessage : undefined}
            className={cn(
              "inline-flex max-w-[240px] items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs shadow-2xs",
              hasError
                ? "border-transparent bg-[var(--destructive-soft)] text-[var(--destructive-foreground)]"
                : "border-[var(--office-hairline)] bg-[var(--office-card)] text-[var(--office-fg)]"
            )}
          >
            {item.isImage && item.previewUrl ? (
              <img
                src={item.previewUrl}
                alt={displayName}
                className="size-7 shrink-0 rounded-md object-cover"
              />
            ) : (
              <span
                className={cn(
                  "inline-flex size-7 shrink-0 items-center justify-center rounded-md",
                  hasError
                    ? "bg-[var(--destructive)]/15 text-[var(--destructive-foreground)]"
                    : "bg-[var(--office-muted)] text-[var(--office-fg-secondary)]"
                )}
              >
                <FileTextIcon className="size-3.5" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{displayName}</div>
              <div
                className={cn(
                  "flex items-center gap-1 text-[10px] tabular-nums",
                  hasError ? "text-[var(--destructive-foreground)]" : "text-[var(--office-fg-muted)]"
                )}
              >
                {hasError ? (
                  <span className="truncate font-medium">无法读取</span>
                ) : (
                  <>
                    {displaySize > 0 && <span>{formatOfficeFileSize(displaySize)}</span>}
                    {isLocalRef && (
                      <span className="rounded bg-[var(--office-vermilion-soft)] px-1 py-px text-[9.5px] font-medium text-[var(--office-vermilion)]">
                        本地只读
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
            <button
              type="button"
              aria-label={`移除附件 ${displayName}`}
              onClick={() => onRemove(item.id)}
              className={cn(
                "inline-flex size-5 shrink-0 items-center justify-center rounded-full max-sm:min-h-[44px] max-sm:min-w-[44px]",
                hasError
                  ? "text-[var(--destructive-foreground)] hover:bg-[var(--destructive)]/15"
                  : "text-[var(--office-fg-muted)] hover:bg-[var(--office-muted)] hover:text-[var(--office-fg)]"
              )}
            >
              <XIcon className="size-3" />
            </button>
          </div>
        )
      })}
      {loadingItems.map((item) => (
        <div
          key={item.id}
          className="inline-flex max-w-[220px] items-center gap-2 rounded-xl border border-[var(--office-hairline)] bg-[var(--office-card-warm)] px-2.5 py-1.5 text-xs text-[var(--office-fg)] shadow-2xs"
        >
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-[var(--office-vermilion-soft)] text-[var(--office-vermilion)]">
            <Spinner className="size-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{item.fileName}</div>
            <div className="text-[10px] text-[var(--office-fg-muted)]">正在准备原件…</div>
          </div>
          {onCancelLoading && (
            <button
              type="button"
              aria-label={`取消引用 ${item.fileName}`}
              onClick={() => onCancelLoading(item.id)}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[var(--office-fg-muted)] hover:bg-[var(--office-muted)] hover:text-[var(--office-fg)] max-sm:min-h-[44px] max-sm:min-w-[44px]"
            >
              <XIcon className="size-3" />
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
