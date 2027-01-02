import * as React from "react"
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArchiveIcon,
  CheckIcon,
  ChevronDownIcon,
  FileCodeIcon,
  FileTextIcon,
  FolderOpenIcon,
  PackageIcon,
  ShieldAlertIcon,
  UploadCloudIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { useRequestEpoch } from "@/hooks/use-request-epoch"
import { isAbortError } from "@/lib/gateway-api"
import {
  SKILL_BUNDLE_ARCHIVE_MAX_BYTES,
  SKILL_BUNDLE_PREVIEW_VISIBLE_FILES,
  canCommitBundlePreview,
  extractSkillBundleErrorCode,
  formatBundleBytes,
  formatSkillBundleErrorMessage,
  hasHighRiskFlags,
  isSkillIdConflictErrorCode,
  isSupportedSkillArchiveName,
  prepareFolderFilesForBundle,
  type SkillBundlePreviewResponse,
} from "@/lib/skill-bundle-import"
import {
  SKILL_ID_PATTERN,
  skillCenterApi,
  type SkillCenterSkillView,
} from "@/lib/skill-center-api"
import { cn } from "@/lib/utils"

export interface SkillBundleImportHandle {
  submitCommit: () => Promise<void>
  reset: () => void
}

export interface SkillBundleImportStateSnapshot {
  hasPreview: boolean
  previewing: boolean
  committing: boolean
  canSubmit: boolean
}

function supportsDirectoryPicker(): boolean {
  if (typeof document === "undefined") return false
  const input = document.createElement("input")
  return "webkitdirectory" in input
}

/**
 * 「导入技能」抽屉的「技能包」Tab：
 * - 步骤 1：双选投放区（支持拖拽压缩包、选择压缩包、选择本地文件夹，不支持目录选择的浏览器自动降级）；
 * - 步骤 2：两段式预检确认（包摘要、元数据微调、ID 冲突原地改名重提、包内文件清单、高/中危风险片段与必勾选解锁门禁）。
 */
export const SkillBundleImportTab = React.forwardRef<
  SkillBundleImportHandle,
  {
    open: boolean
    onStateChange: (state: SkillBundleImportStateSnapshot) => void
    onCommitted: (item: SkillCenterSkillView) => void
  }
>(function SkillBundleImportTab({ open, onStateChange, onCommitted }, ref) {
  const previewEpoch = useRequestEpoch()
  const commitEpoch = useRequestEpoch()

  const [dragging, setDragging] = React.useState(false)
  const [previewing, setPreviewing] = React.useState(false)
  const [committing, setCommitting] = React.useState(false)
  const [bundleTitle, setBundleTitle] = React.useState("")
  const [preview, setPreview] = React.useState<SkillBundlePreviewResponse | null>(null)
  const [localSkippedJunk, setLocalSkippedJunk] = React.useState(0)

  const [name, setName] = React.useState("")
  const [skillId, setSkillId] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [showAllFiles, setShowAllFiles] = React.useState(false)
  const [riskAcknowledged, setRiskAcknowledged] = React.useState(false)

  const [fatalError, setFatalError] = React.useState("")
  const [idConflictError, setIdConflictError] = React.useState("")
  const [previewExpired, setPreviewExpired] = React.useState(false)
  const [commitError, setCommitError] = React.useState("")

  const archiveInputRef = React.useRef<HTMLInputElement | null>(null)
  const folderInputRef = React.useRef<HTMLInputElement | null>(null)
  const skillIdInputRef = React.useRef<HTMLInputElement | null>(null)
  const canPickFolder = React.useMemo(() => supportsDirectoryPicker(), [])

  const resetAll = React.useCallback(() => {
    previewEpoch.cancel()
    commitEpoch.cancel()
    setDragging(false)
    setPreviewing(false)
    setCommitting(false)
    setBundleTitle("")
    setPreview(null)
    setLocalSkippedJunk(0)
    setName("")
    setSkillId("")
    setDescription("")
    setShowAllFiles(false)
    setRiskAcknowledged(false)
    setFatalError("")
    setIdConflictError("")
    setPreviewExpired(false)
    setCommitError("")
  }, [previewEpoch, commitEpoch])

  React.useEffect(() => {
    if (!open) {
      resetAll()
    }
  }, [open, resetAll])

  const canSubmit = canCommitBundlePreview({
    preview,
    id: skillId,
    name,
    riskAcknowledged,
    committing,
    expired: previewExpired,
  })

  React.useEffect(() => {
    onStateChange({
      hasPreview: Boolean(preview),
      previewing,
      committing,
      canSubmit,
    })
  }, [preview, previewing, committing, canSubmit, onStateChange])

  const applyPreviewResult = React.useCallback(
    (resp: SkillBundlePreviewResponse, sourceLabel: string, extraSkippedJunk = 0) => {
      setPreview(resp)
      setBundleTitle(sourceLabel)
      setLocalSkippedJunk(extraSkippedJunk)
      setName(resp.name || resp.suggestedId)
      setSkillId(resp.suggestedId || "")
      setDescription(resp.description || "")
      setShowAllFiles(false)
      setRiskAcknowledged(false)
      setFatalError("")
      setCommitError("")
      setPreviewExpired(false)
      setIdConflictError(resp.conflict ? "该技能标识已存在，请修改后重试" : "")
      if (resp.conflict) {
        window.requestAnimationFrame(() => skillIdInputRef.current?.focus())
      }
    },
    []
  )

  const handleArchiveFile = React.useCallback(
    async (file: File) => {
      if (!isSupportedSkillArchiveName(file.name)) {
        setFatalError("仅支持 .zip、.skill、.tar.gz 或 .tgz 技能压缩包")
        return
      }
      if (file.size > SKILL_BUNDLE_ARCHIVE_MAX_BYTES) {
        setFatalError("压缩包体积超过 10 MB 上限，请精简后重试")
        return
      }
      const req = previewEpoch.begin()
      setPreviewing(true)
      setFatalError("")
      setPreview(null)
      try {
        const resp = await skillCenterApi.previewSkillBundleArchive(file, req.signal)
        if (!req.isCurrent()) return
        applyPreviewResult(resp, file.name)
      } catch (err) {
        if (!req.isCurrent() || isAbortError(err)) return
        setFatalError(formatSkillBundleErrorMessage(err))
      } finally {
        if (req.isCurrent()) setPreviewing(false)
      }
    },
    [previewEpoch, applyPreviewResult]
  )

  const handleFolderFiles = React.useCallback(
    async (fileList: FileList) => {
      const rawFiles = Array.from(fileList)
      if (rawFiles.length === 0) return
      const req = previewEpoch.begin()
      setPreviewing(true)
      setFatalError("")
      setPreview(null)
      try {
        const prepared = await prepareFolderFilesForBundle(
          rawFiles.map((file) => ({
            path:
              (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
            size: file.size,
            readBytes: async () => new Uint8Array(await file.arrayBuffer()),
          }))
        )
        if (!req.isCurrent()) return
        const resp = await skillCenterApi.previewSkillBundleFolder(
          {
            mode: "files",
            rootName: prepared.rootName,
            files: prepared.files,
          },
          req.signal
        )
        if (!req.isCurrent()) return
        applyPreviewResult(resp, prepared.rootName || "本地技能文件夹", prepared.skippedJunkCount)
      } catch (err) {
        if (!req.isCurrent() || isAbortError(err)) return
        setFatalError(formatSkillBundleErrorMessage(err))
      } finally {
        if (req.isCurrent()) setPreviewing(false)
      }
    },
    [previewEpoch, applyPreviewResult]
  )

  const handleSubmitCommit = React.useCallback(async () => {
    if (!preview || committing || previewExpired) return
    const trimmedName = name.trim()
    const trimmedId = skillId.trim()
    if (!trimmedName) {
      setCommitError("请输入技能名称")
      return
    }
    if (!SKILL_ID_PATTERN.test(trimmedId)) {
      setIdConflictError("技能标识须为 2~64 位小写字母、数字、连字符或下划线")
      skillIdInputRef.current?.focus()
      return
    }
    if (preview.requiresRiskAck && !riskAcknowledged) {
      setCommitError("请先核对并勾选安全风险确认后再继续导入")
      return
    }

    const req = commitEpoch.begin()
    setCommitting(true)
    setCommitError("")
    setIdConflictError("")

    try {
      const resp = await skillCenterApi.commitSkillBundle(
        {
          previewToken: preview.previewToken,
          id: trimmedId,
          name: trimmedName,
          description: description.trim() || undefined,
          enabled: true,
          acknowledgeRisks: preview.requiresRiskAck ? riskAcknowledged : undefined,
          riskAckToken: preview.requiresRiskAck ? preview.riskAckToken : undefined,
        },
        req.signal
      )
      if (!req.isCurrent()) return
      toast.add({ title: `已导入「${resp.item.name}」`, type: "success" })
      onCommitted(resp.item)
    } catch (err) {
      if (!req.isCurrent() || isAbortError(err)) return
      const code = extractSkillBundleErrorCode(err)
      if (isSkillIdConflictErrorCode(code)) {
        // 409 注册表或磁盘同名目录冲突均保留 previewToken，原地标红技能标识并聚焦，免重传
        setIdConflictError("该技能标识已存在，请修改后重试")
        window.requestAnimationFrame(() => skillIdInputRef.current?.focus())
        return
      }
      if (code === "skill_bundle_preview_expired") {
        setPreviewExpired(true)
        return
      }
      setCommitError(formatSkillBundleErrorMessage(err, "导入技能包失败，请稍后重试"))
    } finally {
      if (req.isCurrent()) setCommitting(false)
    }
  }, [
    preview,
    committing,
    previewExpired,
    name,
    skillId,
    description,
    riskAcknowledged,
    commitEpoch,
    onCommitted,
  ])

  React.useImperativeHandle(
    ref,
    () => ({
      submitCommit: handleSubmitCommit,
      reset: resetAll,
    }),
    [handleSubmitCommit, resetAll]
  )

  // 步骤 1：选择压缩包 / 文件夹 或 正在解析态
  if (!preview) {
    return (
      <div className="space-y-3.5">
        {fatalError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl bg-destructive-soft px-3.5 py-2.5 text-xs text-destructive-foreground"
          >
            <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 flex-1 leading-relaxed">{fatalError}</span>
          </div>
        )}

        <div
          onDragOver={(e) => {
            e.preventDefault()
            if (!previewing) setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            if (previewing) return
            const file = e.dataTransfer.files?.[0]
            if (file) void handleArchiveFile(file)
          }}
          className={cn(
            "flex flex-col items-center justify-center rounded-xl border border-dashed px-5 py-8 text-center transition-colors",
            dragging
              ? "border-ring bg-accent/60"
              : "border-border bg-muted/65"
          )}
        >
          {previewing ? (
            <div className="flex flex-col items-center gap-3 py-3">
              <Spinner className="size-5" />
              <p className="text-xs font-medium text-foreground">
                正在解析技能包并检查安全…
              </p>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  previewEpoch.cancel()
                  setPreviewing(false)
                }}
              >
                取消
              </Button>
            </div>
          ) : (
            <>
              <div className="mb-3 grid size-9 place-items-center rounded-xl bg-card text-muted-foreground shadow-xs">
                <UploadCloudIcon className="size-5" />
              </div>
              <p className="text-[13px] font-medium text-foreground">
                拖入技能压缩包，或从本地选择
              </p>

              <div className="mt-4 flex w-full flex-col justify-center gap-2 sm:w-auto sm:flex-row">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => archiveInputRef.current?.click()}
                  className="min-h-9 sm:min-h-8"
                >
                  <ArchiveIcon data-icon="inline-start" className="size-3.5" />
                  选择压缩包
                </Button>
                {canPickFolder && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => folderInputRef.current?.click()}
                    className="min-h-9 sm:min-h-8"
                  >
                    <FolderOpenIcon data-icon="inline-start" className="size-3.5" />
                    选择本地文件夹
                  </Button>
                )}
              </div>

              <p className="mt-3.5 text-[11.5px] text-muted-foreground tabular-nums">
                支持 .zip、.skill、.tar.gz 或本地文件夹（解压后 ≤ 20 MB，最多 100 个文件）
              </p>
              {!canPickFolder && (
                <p className="mt-1.5 text-[11.5px] text-muted-foreground">
                  当前浏览器暂不支持直接选文件夹，请打包为 .zip 后上传
                </p>
              )}
            </>
          )}

          <input
            ref={archiveInputRef}
            type="file"
            accept=".zip,.skill,.tar.gz,.tgz,application/zip,application/gzip"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ""
              if (file) void handleArchiveFile(file)
            }}
          />
          {canPickFolder && (
            <input
              ref={folderInputRef}
              type="file"
              {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void handleFolderFiles(e.target.files)
                }
                e.target.value = ""
              }}
            />
          )}
        </div>
      </div>
    )
  }

  // 步骤 2：预检摘要 + 元数据微调 + 文件清单 + 风险门禁
  const totalSkippedJunk = (preview.summary.skippedJunkCount || 0) + localSkippedJunk
  const visibleFiles = showAllFiles
    ? preview.files
    : preview.files.slice(0, SKILL_BUNDLE_PREVIEW_VISIBLE_FILES)
  const hiddenFileCount = Math.max(0, preview.files.length - visibleFiles.length)
  const highRisk = hasHighRiskFlags(preview.riskFlags)

  return (
    <div className="space-y-3.5">
      {/* 1. 包摘要条 */}
      <div className="rounded-xl bg-muted/65 px-3.5 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <PackageIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate text-[13.5px] font-semibold text-foreground">
              {bundleTitle || preview.name || preview.suggestedId}
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={committing}
            onClick={resetAll}
            className="shrink-0 text-xs"
          >
            重新选包
          </Button>
        </div>
        <div className="mt-1 font-mono text-[11.5px] text-muted-foreground tabular-nums">
          {preview.summary.totalFiles} 个文件 · {formatBundleBytes(preview.summary.totalBytes)}
          {preview.summary.scriptCount > 0 ? ` · 含 ${preview.summary.scriptCount} 个脚本` : ""}
        </div>
        {totalSkippedJunk > 0 && (
          <div className="mt-1 text-[11.5px] text-muted-foreground">
            已自动忽略 {totalSkippedJunk} 个系统临时文件
          </div>
        )}
      </div>

      {/* 预检过期提示 */}
      {previewExpired && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl bg-warning-soft px-3.5 py-2.5 text-xs text-warning-foreground"
        >
          <span>预检已过期，请重新选择技能包</span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={resetAll}
            className="h-6 shrink-0 px-2 text-xs text-warning-foreground hover:bg-warning/15"
          >
            重新选包
          </Button>
        </div>
      )}

      {/* 2. 元数据微调 */}
      <FieldGroup className="gap-3">
        <Field>
          <FieldLabel className="text-xs">技能名称</FieldLabel>
          <Input
            value={name}
            disabled={committing || previewExpired}
            onChange={(e) => {
              setName(e.target.value)
              setCommitError("")
            }}
            placeholder="例如：数据分析助手"
            className="text-xs"
          />
        </Field>

        <Field>
          <FieldLabel className="text-xs">技能标识</FieldLabel>
          <Input
            ref={skillIdInputRef}
            value={skillId}
            disabled={committing || previewExpired}
            onChange={(e) => {
              setSkillId(e.target.value)
              setIdConflictError("")
              setCommitError("")
            }}
            placeholder="my-skill"
            className={cn(
              "font-mono text-xs",
              idConflictError && "border-destructive focus-visible:ring-destructive/30"
            )}
          />
          {idConflictError && <FieldError>{idConflictError}</FieldError>}
        </Field>

        <Field>
          <FieldLabel className="text-xs">简介</FieldLabel>
          <Textarea
            value={description}
            disabled={committing || previewExpired}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            placeholder="简述技能用途"
            className="text-xs leading-relaxed"
          />
        </Field>
      </FieldGroup>

      {/* 3. 包内文件只读概览 */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 px-0.5 text-xs font-medium text-foreground">
          <span>包内文件</span>
          <span className="font-mono text-[11.5px] text-muted-foreground tabular-nums">
            {preview.files.length}
          </span>
        </div>
        <div className="overflow-hidden rounded-xl bg-muted/55">
          {visibleFiles.map((file) => (
            <div
              key={file.path}
              className="flex h-[34px] items-center gap-2 px-3 text-xs"
            >
              {file.isScript ? (
                <FileCodeIcon className="size-3.5 shrink-0 text-warning-foreground" />
              ) : (
                <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span
                title={file.path}
                className="min-w-0 flex-1 truncate font-mono text-[12px] text-foreground"
              >
                {file.path}
              </span>
              {file.isEntry && (
                <span className="shrink-0 rounded-md bg-info-soft px-1.5 py-0.5 text-[11px] text-info-foreground">
                  入口
                </span>
              )}
              {file.isScript && (
                <span className="shrink-0 rounded-md bg-warning-soft px-1.5 py-0.5 text-[11px] text-warning-foreground">
                  脚本
                </span>
              )}
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                {formatBundleBytes(file.bytes)}
              </span>
            </div>
          ))}
          {hiddenFileCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllFiles(true)}
              className="flex h-8 w-full cursor-pointer items-center justify-center gap-1 text-xs text-muted-foreground transition-colors hover:bg-accent/55 hover:text-foreground"
            >
              <ChevronDownIcon className="size-3.5" />
              <span>展开其余 {hiddenFileCount} 个文件</span>
            </button>
          )}
        </div>
      </div>

      {/* 4. 静态安全风险告警与强制勾选门禁 */}
      {preview.requiresRiskAck && (
        <div
          className={cn(
            "rounded-xl border p-3.5",
            highRisk
              ? "border-destructive-border/60 bg-destructive-soft"
              : "border-warning-border/60 bg-warning-soft"
          )}
        >
          <div
            className={cn(
              "flex items-center gap-2 text-xs font-semibold",
              highRisk ? "text-destructive-foreground" : "text-warning-foreground"
            )}
          >
            {highRisk ? (
              <ShieldAlertIcon className="size-4 shrink-0" />
            ) : (
              <AlertTriangleIcon className="size-4 shrink-0" />
            )}
            <span>
              {highRisk
                ? `检测到安全风险提醒（${preview.riskFlags.length} 项）`
                : `包含可执行脚本（${preview.summary.scriptCount || preview.riskFlags.length} 个）`}
            </span>
          </div>

          <div className="mt-2.5 space-y-2">
            {preview.riskFlags.map((flag, idx) => (
              <div key={`${flag.code}:${flag.file ?? ""}:${flag.line ?? idx}`} className="space-y-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                  <span
                    className={cn(
                      "font-medium",
                      highRisk ? "text-destructive-foreground" : "text-warning-foreground"
                    )}
                  >
                    {flag.reason}
                  </span>
                  {flag.file && (
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {flag.file}
                      {typeof flag.line === "number" ? ` : 第 ${flag.line} 行` : ""}
                    </span>
                  )}
                </div>
                {flag.snippet && (
                  <pre className="overflow-x-auto rounded-lg bg-card/85 px-2.5 py-1.5 font-mono text-[11.5px] text-foreground">
                    <code>{flag.snippet}</code>
                  </pre>
                )}
              </div>
            ))}
          </div>

          <label
            className={cn(
              "mt-3 flex cursor-pointer items-start gap-2 pt-2.5 text-xs font-medium select-none",
              highRisk
                ? "border-destructive-border/50 text-destructive-foreground"
                : "border-warning-border/50 text-warning-foreground"
            )}
          >
            <button
              type="button"
              role="checkbox"
              aria-checked={riskAcknowledged}
              disabled={committing || previewExpired}
              onClick={() => {
                setRiskAcknowledged((prev) => !prev)
                setCommitError("")
              }}
              className={cn(
                "mt-0.5 grid size-4 shrink-0 cursor-pointer place-items-center rounded-[4px] border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                riskAcknowledged
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-current/45 bg-card"
              )}
            >
              {riskAcknowledged && <CheckIcon className="size-3 stroke-[2.5]" />}
            </button>
            <span className="leading-relaxed">
              我已核对以上文件与提醒，确认来源可信并继续导入
            </span>
          </label>
        </div>
      )}

      {commitError && <FieldError>{commitError}</FieldError>}
    </div>
  )
})
