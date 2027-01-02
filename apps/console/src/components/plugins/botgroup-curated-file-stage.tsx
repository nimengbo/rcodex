import { createPortal } from "react-dom"
import { useI18n } from "@/lib/i18n"
import * as React from "react"
import {
  AlertCircleIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileIcon,
  FileWarningIcon,
  MonitorIcon,
  PenToolIcon,
  RefreshCwIcon,
  SmartphoneIcon,
} from "lucide-react"
import { HtmlSandboxPreviewBody } from "@/components/html-preview-canvas"
import { MarkdownContent } from "@/components/markdown-content"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { TrailSegmented } from "@/components/ui/trail-segmented"
import { copyTextToClipboard } from "@/lib/clipboard-files"
import { gatewayApi, GatewayApiError } from "@/lib/gateway-api"
import { loadBotGroupHtmlPreviewBundle } from "@/lib/botgroup-html-preview-client"
import {
  isAllowedHtmlPreviewScope,
  type HtmlPreviewLoadedAsset,
} from "@/lib/html-preview-protocol"
import { sanitizeOfficePreviewErrorMessage } from "@/lib/office-taskbot-preview-helpers"
import { ensureBotGroupFileDeliverable, type CuratedGroupFileItem } from "@/lib/botgroup-curated-files-api"
import {
  buildCuratedFileQuotePrompt,
  formatCuratedFileSize,
  formatCuratedFileTime,
  isCuratedOfficeDocFile,
  isCuratedTextOrHtmlFile,
} from "@/components/plugins/botgroup-curated-files-helpers"
import { fetchOfficePreviewImageBlob, type OfficeDeliverableItem } from "@/office/office-sprint2-api"
import {
  mapDeliverableToPreviewTab,
  OfficeDeliverablePreviewStage,
  type OfficePreviewTabItem,
} from "@/office/preview/office-deliverable-preview-stage"

const SLOW_LOADING_ESCAPE_MS = 8_000

export interface BotGroupCuratedFileStageProps {
  disablePrecision: boolean
  toolbar: HTMLDivElement | null
  groupId: string
  item: CuratedGroupFileItem
  /** 外部是否请求立即进入图片标记精修模式 */
  autoEnterPrecision?: boolean
  onDeliverableEnsured?: (itemId: string, deliverable: OfficeDeliverableItem) => void
  onDownload: (item: CuratedGroupFileItem) => void
  onQuoteToGroup: (prompt: string) => void
  onApplyPrecisionEdit: (payload: { prompt: string; summary: string }) => boolean
  onRefreshList: () => void
  onPrecisionActiveChange?: (active: boolean) => void
}

/**
 * 群文件单文件高清预览与分层修改舞台：
 * - 纯看图：直走流式 GET 秒开，零入库；点「标记修改」按需调用 ensure-deliverable 挂载精修舞台；
 * - PPT/Word/PDF/Excel：复用或按需调用 ensure-deliverable 挂载 OfficeDeliverablePreviewStage；
 * - HTML / MD / TXT / JSON：直走 GET /files/content 渲染，支持双视口/源码切换与复制；
 * - >20MB / 不支持格式 / 404 / >8s 耗时逃生全部原位降级，绝不静默关抽屉。
 */
export function BotGroupCuratedFileStage({
  groupId,
  item,
  toolbar,
  disablePrecision,
  autoEnterPrecision = false,
  onDeliverableEnsured,
  onDownload,
  onQuoteToGroup,
  onApplyPrecisionEdit,
  onRefreshList,
  onPrecisionActiveChange,
}: BotGroupCuratedFileStageProps) {
  const { t } = useI18n()
  const [stageMode, setStageMode] = React.useState<"preview" | "precision">(
    autoEnterPrecision && item.canPrecisionEdit ? "precision" : "preview"
  )
  const [loading, setLoading] = React.useState(true)
  const [slowEscapeVisible, setSlowEscapeVisible] = React.useState(false)
  const [errorState, setErrorState] = React.useState<{
    kind: "missing" | "error"
    message: string
  } | null>(null)

  const [imageUrl, setImageUrl] = React.useState("")
  const [textContent, setTextContent] = React.useState<string | null>(null)
  const [htmlAssets, setHtmlAssets] = React.useState<HtmlPreviewLoadedAsset[] | null>(null)
  const [htmlPartial, setHtmlPartial] = React.useState(false)
  const [htmlMode, setHtmlMode] = React.useState<"preview" | "source">("preview")
  const [htmlViewport, setHtmlViewport] = React.useState<"desktop" | "mobile">("desktop")
  const [mdMode, setMdMode] = React.useState<"preview" | "source">("preview")
  const [copied, setCopied] = React.useState(false)
  const [deliverableTab, setDeliverableTab] = React.useState<OfficePreviewTabItem | null>(null)
  const [retryNonce, setRetryNonce] = React.useState(0)

  const onDeliverableEnsuredRef = React.useRef(onDeliverableEnsured)
  React.useLayoutEffect(() => { onDeliverableEnsuredRef.current = onDeliverableEnsured })

  // 切换文件时重置内部视图状态
  React.useEffect(() => {
    setStageMode(autoEnterPrecision && item.canPrecisionEdit ? "precision" : "preview")
    setHtmlMode("preview")
    setHtmlViewport("desktop")
    setMdMode("preview")
    setErrorState(null)
    setTextContent(null)
    setHtmlAssets(null)
    setHtmlPartial(false)
    setDeliverableTab(null)
    setImageUrl("")
  }, [autoEnterPrecision, item.canPrecisionEdit, item.id])

  // 通知外层当前是否处于精修模式（用于未提交标记防误触保护）
  React.useEffect(() => {
    const inPrecision = Boolean(stageMode === "precision" && deliverableTab)
    onPrecisionActiveChange?.(inPrecision)
    return () => onPrecisionActiveChange?.(false)
  }, [deliverableTab, onPrecisionActiveChange, stageMode])

  const isHtml = item.ext.toLowerCase() === "html" || item.ext.toLowerCase() === "htm"
  const isTextOrHtml = isCuratedTextOrHtmlFile(item)
  const isOfficeDoc = isCuratedOfficeDocFile(item)
  const isImage = item.category === "image"
  const needDeliverableStage =
    !item.tooLargeForPreview && item.previewable && (isOfficeDoc || (isImage && stageMode === "precision"))

  // 主加载流（严格带 AbortController 与 >8s 耗时逃生提示）
  React.useEffect(() => {
    if (item.tooLargeForPreview || !item.previewable) {
      setLoading(false)
      setSlowEscapeVisible(false)
      setErrorState(null)
      return
    }

    const controller = new AbortController()
    let objectUrl = ""
    setLoading(true)
    setSlowEscapeVisible(false)
    setErrorState(null)

    const slowTimer = window.setTimeout(() => {
      if (!controller.signal.aborted) {
        setSlowEscapeVisible(true)
      }
    }, SLOW_LOADING_ESCAPE_MS)

    const run = async () => {
      // 1. 需要 OfficeDeliverablePreviewStage（PPT/Word/PDF/Excel 或图片进入精修态）
      if (needDeliverableStage) {
        if (item.artifactId) {
          setDeliverableTab({
            id: item.artifactId,
            type:
              item.category === "image" ||
              item.category === "ppt" ||
              item.category === "sheet" ||
              item.category === "doc"
                ? item.category
                : "other",
            label: item.fileName,
            title: item.fileName,
            version: item.versionLabel || "v1",
            ownerName: item.ownerName,
            ext: item.ext,
            sizeBytes: item.sizeBytes,
          })
          return
        }
        if (!item.scope || !item.relativePath) {
          throw new Error("缺少文件路径，请刷新列表后重试")
        }
        const ensured = await ensureBotGroupFileDeliverable(groupId, {
          scope: item.scope,
          path: item.relativePath,
          displayTitle: item.fileName,
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        if (!ensured?.item) {
          throw new Error("暂时无法准备预览，请下载原件查看")
        }
        onDeliverableEnsuredRef.current?.(item.id, ensured.item)
        setDeliverableTab(mapDeliverableToPreviewTab(ensured.item))
        return
      }

      // 2. 纯看图（直走流式 GET 秒开，零入库）
      if (isImage) {
        const blob =
          item.scope && item.relativePath
            ? await gatewayApi.downloadBotGroupFile(groupId, item.scope, item.relativePath, {
                inline: true,
                signal: controller.signal,
              })
            : item.artifactId
              ? await fetchOfficePreviewImageBlob(item.artifactId, "preview", controller.signal)
              : null
        if (controller.signal.aborted) return
        if (!blob) throw new Error("该文件已移动或被删除，暂无法查看")
        objectUrl = URL.createObjectURL(blob)
        setImageUrl(objectUrl)
        return
      }

      // 3. HTML / Markdown / 文本 / JSON（群自有 workspace/deliverables HTML 走多文件增强，其他走单文件）
      if (isTextOrHtml && item.scope && item.relativePath) {
        if (isHtml && isAllowedHtmlPreviewScope(item.scope)) {
          const enhanced = await loadBotGroupHtmlPreviewBundle(
            {
              groupId,
              scope: item.scope,
              path: item.relativePath,
            },
            controller.signal
          )
          if (controller.signal.aborted) return
          if (enhanced.kind === "enhanced") {
            setTextContent(enhanced.bundle.html)
            setHtmlAssets(enhanced.bundle.assets)
            setHtmlPartial(enhanced.bundle.partial)
            return
          }
        }
        const content = await gatewayApi.readBotGroupFileContent(
          groupId,
          item.scope,
          item.relativePath,
          controller.signal
        )
        if (controller.signal.aborted) return
        setTextContent(typeof content === "string" ? content : "")
      }
    }

    void run()
      .catch((err) => {
        if (controller.signal.aborted) return
        const isMissing = err instanceof GatewayApiError && (err.status === 404 || err.status === 403)
        setErrorState({
          kind: isMissing ? "missing" : "error",
          message: isMissing
            ? "该文件已移动或被删除，暂无法查看"
            : sanitizeOfficePreviewErrorMessage(err, "暂时无法加载预览，请重试或下载原件"),
        })
      })
      .finally(() => {
        window.clearTimeout(slowTimer)
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      })

    return () => {
      window.clearTimeout(slowTimer)
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [
    groupId,
    isImage,
    isTextOrHtml,
    item.artifactId,
    item.category,
    item.ext,
    item.fileName,
    item.id,
    item.ownerName,
    item.previewable,
    item.relativePath,
    item.scope,
    item.sizeBytes,
    item.tooLargeForPreview,
    item.versionLabel,
    needDeliverableStage,
    retryNonce,
  ])

  const handleCopyText = async () => {
    if (!textContent) return
    try {
      await copyTextToClipboard(textContent)
      setCopied(true)
      toast.add({ title: "已复制内容", type: "success" })
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.add({ title: "复制失败", type: "warning" })
    }
  }

  // 工具与文件操作共用舞台顶栏，正文只占剩余空间。
  function tools(html: boolean, toggle: boolean) {
    if (!toolbar) return null
    const mode = html ? htmlMode : mdMode
    const setMode = html ? setHtmlMode : setMdMode
    return createPortal(
      <>
        {toggle && (
          <TrailSegmented<"preview" | "source">
            aria-label={t(html ? "预览模式" : "阅读模式")}
            layoutId="curated-stage-mode"
            size="xs"
            value={mode}
            onValueChange={setMode}
            options={(["preview", "source"] as const).map((value) => {
              const Icon = value === "preview" ? EyeIcon : Code2Icon
              const label = t(value === "source" ? "源码" : html ? "预览" : "阅读")
              return {
                value,
                ariaLabel: label,
                icon: <Icon className="size-3.5" />,
                label: <span className="hidden xl:inline">{label}</span>,
              }
            })}
          />
        )}
        {html && mode === "preview" && (
          <TrailSegmented<"desktop" | "mobile">
            aria-label={t("预览视口")}
            layoutId="curated-stage-viewport"
            size="xs"
            value={htmlViewport}
            onValueChange={setHtmlViewport}
            options={(["desktop", "mobile"] as const).map((value) => {
              const Icon = value === "desktop" ? MonitorIcon : SmartphoneIcon
              const label = t(value === "desktop" ? "桌面视口" : "手机视口")
              return {
                value,
                ariaLabel: label,
                label: <Icon className="size-3.5" />,
              }
            })}
          />
        )}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="max-sm:size-11"
          aria-label={t("复制全文")}
          title={t("复制全文")}
          onClick={handleCopyText}
        >
          {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
        </Button>
      </>,
      toolbar
    )
  }

  // 1. >20 MB 超大文件原位降级卡
  if (item.tooLargeForPreview) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6">
        <div className="flex w-full max-w-[400px] flex-col items-center gap-4 rounded-[var(--rc-radius-card)] bg-[var(--surface-l2)] p-6 text-center shadow-[var(--rc-elev-l2)]">
          <div className="flex size-11 items-center justify-center rounded-full bg-[var(--warning-soft)] text-[var(--warning-foreground)]">
            <FileWarningIcon className="size-5" />
          </div>
          <div className="flex max-w-full flex-col gap-1">
            <p className="max-w-full truncate text-sm font-semibold text-foreground">{item.fileName}</p>
            <p className="text-xs text-muted-foreground">文件超过 20 MB 在线预览上限</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => onDownload(item)}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90 max-sm:min-h-[44px]"
            >
              <DownloadIcon className="size-3.5" />
              <span>下载原件</span>
            </button>
            <button
              type="button"
              onClick={() => onQuoteToGroup(buildCuratedFileQuotePrompt(item))}
              className="inline-flex h-9 items-center rounded-[10px] bg-secondary px-3.5 text-xs font-medium text-foreground hover:bg-accent max-sm:min-h-[44px]"
            >
              引用到群聊
            </button>
          </div>
        </div>
      </div>
    )
  }

  // 2. 不支持在线预览格式原位降级卡
  if (!item.previewable) {
    const meta = [
      item.ext.toUpperCase(),
      formatCuratedFileSize(item.sizeBytes),
      formatCuratedFileTime(item.updatedAt),
    ]
      .filter(Boolean)
      .join(" · ")
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6">
        <div className="flex w-full max-w-[400px] flex-col items-center gap-4 rounded-[var(--rc-radius-card)] bg-[var(--surface-l2)] p-6 text-center shadow-[var(--rc-elev-l2)]">
          <div className="flex size-11 items-center justify-center rounded-full bg-[var(--surface-well)] text-muted-foreground shadow-[var(--rc-elev-well)]">
            <FileIcon className="size-5" />
          </div>
          <div className="flex max-w-full flex-col gap-1">
            <p className="max-w-full truncate text-sm font-semibold text-foreground">{item.fileName}</p>
            {meta && <p className="font-mono text-[11.5px] text-muted-foreground tabular-nums">{meta}</p>}
            <p className="text-xs text-muted-foreground">暂不支持在线预览</p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => onDownload(item)}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90 max-sm:min-h-[44px]"
            >
              <DownloadIcon className="size-3.5" />
              <span>下载原件</span>
            </button>
            <button
              type="button"
              onClick={() => onQuoteToGroup(buildCuratedFileQuotePrompt(item))}
              className="inline-flex h-9 items-center rounded-[10px] bg-secondary px-3.5 text-xs font-medium text-foreground hover:bg-accent max-sm:min-h-[44px]"
            >
              引用到群聊
            </button>
          </div>
        </div>
      </div>
    )
  }

  // 3. 404/403 或加载失败原位错误卡（绝不静默关抽屉）
  if (errorState && !loading) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6">
        <div className="flex w-full max-w-[400px] flex-col items-center gap-4 rounded-[var(--rc-radius-card)] bg-[var(--surface-l2)] p-6 text-center shadow-[var(--rc-elev-l2)]">
          <div className="flex size-11 items-center justify-center rounded-full bg-[var(--warning-soft)] text-[var(--warning-foreground)]">
            <AlertCircleIcon className="size-5" />
          </div>
          <div className="flex max-w-full flex-col gap-1">
            <p className="max-w-full truncate text-sm font-semibold text-foreground">{item.fileName}</p>
            <p role="alert" className="text-xs leading-relaxed text-muted-foreground">
              {errorState.message}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {errorState.kind === "missing" ? (
              <button
                type="button"
                onClick={onRefreshList}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90 max-sm:min-h-[44px]"
              >
                <RefreshCwIcon className="size-3.5" />
                <span>刷新列表</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90 max-sm:min-h-[44px]"
                >
                  <RefreshCwIcon className="size-3.5" />
                  <span>重试</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDownload(item)}
                  className="inline-flex h-9 items-center gap-1 rounded-[10px] bg-secondary px-3.5 text-xs font-medium text-foreground hover:bg-accent max-sm:min-h-[44px]"
                >
                  <DownloadIcon className="size-3.5" />
                  <span>下载原件</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  // 4. 加载态 + >8s 耗时下载逃生条
  if (loading) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <Spinner className="size-5 text-muted-foreground" />
        <div className="flex max-w-xs flex-col gap-1">
          <span className="truncate text-xs font-medium text-foreground">{item.fileName}</span>
          <span className="text-xs text-muted-foreground">正在准备预览…</span>
        </div>
        {slowEscapeVisible && (
          <div className="mt-2 flex items-center gap-3 rounded-[var(--radius-xl)] bg-[var(--surface-well)] px-3.5 py-2.5 text-xs text-muted-foreground shadow-[var(--rc-elev-well)] transition-opacity duration-150">
            <span>耗时较长，可直接下载查看</span>
            <button
              type="button"
              onClick={() => onDownload(item)}
              className="font-semibold text-foreground underline underline-offset-2 max-sm:min-h-[44px]"
            >
              下载原件
            </button>
          </div>
        )}
      </div>
    )
  }

  // 5. 办公高清预览与精修舞台（PPT/Word/PDF/Excel 或图片精修模式）
  if (needDeliverableStage && deliverableTab) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3 sm:p-4">
        <OfficeDeliverablePreviewStage
          items={[deliverableTab]}
          activeId={deliverableTab.id}
          onSelectId={() => {}}
          onLockAnchor={(tab, detail) =>
            onQuoteToGroup(buildCuratedFileQuotePrompt({ ...item, fileName: tab.title }, detail))
          }
          precisionContext={
            item.canPrecisionEdit
              ? {
                  scope: "botgroup",
                  groupId,
                  onSubmitPrepared: async (prepared) => {
                    return onApplyPrecisionEdit({
                      prompt: prepared.agentPrompt,
                      summary: prepared.displaySummary,
                    })
                  },
                }
              : undefined
          }
          className="min-h-0 flex-1"
        />
      </div>
    )
  }

  // 6. 纯看图秒开模式（点击「标记修改」按需触发 ensure-deliverable 进入精修舞台）
  if (isImage && imageUrl) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-5">
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-[var(--rc-radius-card)] bg-[var(--surface-l2)] p-4 shadow-[var(--rc-elev-l2)]">
          <img
            src={imageUrl}
            alt={item.fileName}
            className="max-h-full max-w-full rounded-[var(--rc-radius-card-inner)] object-contain"
          />
        </div>
        {item.canPrecisionEdit &&
          toolbar &&
          createPortal(
            <button
              type="button"
              disabled={disablePrecision}
              aria-label={t("标记修改")}
              title={t("标记修改")}
              onClick={() => setStageMode("precision")}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-semibold text-primary-foreground max-sm:size-11"
            >
              <PenToolIcon className="size-4" />
              <span className="hidden sm:inline">{t("标记修改")}</span>
            </button>,
            toolbar
          )}
      </div>
    )
  }

  // 7. HTML 交互原型双视口预览
  if (isHtml && textContent !== null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {tools(true, true)}
        <HtmlSandboxPreviewBody
          htmlContent={textContent}
          previewAssets={htmlAssets}
          previewPartial={htmlPartial}
          loading={false}
          error=""
          fileName={item.fileName}
          mode={htmlMode}
          viewport={htmlViewport}
          reloadNonce={0}
          onSwitchToSource={() => setHtmlMode("source")}
          onDownload={() => onDownload(item)}
        />
      </div>
    )
  }

  // 8. Markdown / 文本 / JSON 阅读与源码预览
  if (isTextOrHtml && textContent !== null) {
    const isMarkdown = item.ext.toLowerCase() === "md" || item.ext.toLowerCase() === "mdx"
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {tools(false, isMarkdown)}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
          <div className="mx-auto max-w-3xl rounded-[var(--rc-radius-card)] bg-[var(--surface-l2)] p-5 shadow-[var(--rc-elev-l2)]">
            {isMarkdown && mdMode === "preview" ? (
              <MarkdownContent content={textContent} />
            ) : (
              <pre className="overflow-x-auto font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                {textContent}
              </pre>
            )}
          </div>
        </div>
      </div>
    )
  }

  return null
}
