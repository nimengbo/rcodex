import * as React from "react"
import { AlertCircleIcon, ChevronLeftIcon, RefreshCwIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { toast } from "@/components/ui/toast"
import {
  OFFICE_TASKBOT_PREVIEW_MAX_BYTES,
  sanitizeOfficePreviewErrorMessage,
} from "@/lib/office-taskbot-preview-helpers"
import { fileToBase64 } from "@/office/office-attachments"
import {
  importTaskBotFileToOfficeDeliverable,
  ingestOfficeDeliverable,
} from "@/office/office-sprint2-api"
import {
  mapDeliverableToPreviewTab,
  OfficeDeliverablePreviewStage,
  type OfficePreviewTabItem,
} from "@/office/preview/office-deliverable-preview-stage"

export const DEV_OFFICE_PREVIEW_TIMEOUT_MS = 25_000

export interface DevOfficePreviewRequest {
  fileName: string
  sizeBytes?: number
  sourceKind: "session" | "taskbot" | "botgroup"
  sourceId: string
  /** 可选：智能体 workspace/home 快捷导入路径 */
  taskBotFile?: {
    botId: string
    scope: "workspace" | "home"
    relativePath: string
  }
  /** 通用原始 Blob 拉取器（会话 / 智能体 / 协作群附件均支持） */
  downloadBlob: (signal?: AbortSignal) => Promise<Blob>
  /** 标记精修提交回调：把结构化标记修改意见回填至当前对话输入框 */
  onApplyPrecisionEdit?: (payload: { prompt: string; summary: string }) => void
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => void
): { promise: Promise<T>; cancel: () => void } {
  let timer: number | null = null
  const cancel = () => {
    if (timer !== null) {
      window.clearTimeout(timer)
      timer = null
    }
  }
  const wrapped = new Promise<T>((resolve, reject) => {
    timer = window.setTimeout(() => {
      timer = null
      onTimeout()
      reject(new Error("加载预览超时，请检查网络后重试"))
    }, timeoutMs)
    promise.then(
      (value) => {
        cancel()
        resolve(value)
      },
      (err) => {
        cancel()
        reject(err)
      }
    )
  })
  return { promise: wrapped, cancel }
}

/**
 * 研发态「文档高清预览与精修」按需懒加载抽屉（未开启 builtin.office-preview 时 0 KB）。
 * 完整复用 OfficeDeliverablePreviewStage 与 PrecisionFocusModal，纯实底零毛玻璃。
 */
export default function DevOfficePreviewDrawer({
  request,
  onClose,
  onOpenAllGroupFiles,
}: {
  request: DevOfficePreviewRequest | null
  onClose: () => void
  onOpenAllGroupFiles?: (fileName: string) => void
}) {
  const [loading, setLoading] = React.useState(false)
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
  const [previewItem, setPreviewItem] = React.useState<OfficePreviewTabItem | null>(null)
  const [retryNonce, setRetryNonce] = React.useState(0)
  const reqSeqRef = React.useRef(0)
  const onCloseRef = React.useRef(onClose)
  React.useLayoutEffect(() => { onCloseRef.current = onClose })

  // 仅依赖 request 与手动重试序号，绝不因 onClose 回调重建而重置正在加载的预览流
  React.useEffect(() => {
    if (!request) {
      reqSeqRef.current += 1
      setLoading(false)
      setErrorMessage(null)
      setPreviewItem(null)
      return
    }
    if (request.sizeBytes && request.sizeBytes > OFFICE_TASKBOT_PREVIEW_MAX_BYTES) {
      toast.add({
        title: "文件超出 20 MB 在线预览上限，请直接下载查看",
        type: "warning",
      })
      onCloseRef.current()
      return
    }

    const seq = ++reqSeqRef.current
    const controller = new AbortController()
    setLoading(true)
    setErrorMessage(null)
    setPreviewItem(null)

    const loadTask = (async () => {
      let importedItem = null
      if (request.taskBotFile?.relativePath.trim()) {
        try {
          const res = await importTaskBotFileToOfficeDeliverable({
            botId: request.taskBotFile.botId,
            scope: request.taskBotFile.scope,
            relativePath: request.taskBotFile.relativePath,
            displayName: request.fileName,
          })
          importedItem = res.item
        } catch {
          // 回落通用 Blob 导入链路
        }
      }

      if (!importedItem) {
        const blob = await request.downloadBlob(controller.signal)
        if (controller.signal.aborted) return null
        if (blob.size > OFFICE_TASKBOT_PREVIEW_MAX_BYTES) {
          throw new Error("文件超出 20 MB 在线预览上限，请直接下载查看")
        }
        const safeFileName = /\.[a-z0-9]{2,5}$/i.test(request.fileName)
          ? request.fileName
          : blob.type === "image/jpeg"
            ? `${request.fileName || "image"}.jpg`
            : blob.type === "image/webp"
              ? `${request.fileName || "image"}.webp`
              : `${request.fileName || "image"}.png`
        const file = new File([blob], safeFileName, {
          type: blob.type || "application/octet-stream",
        })
        const contentBase64 = await fileToBase64(file)
        if (controller.signal.aborted) return null
        importedItem = await ingestOfficeDeliverable(
          {
            fileName: safeFileName,
            contentBase64,
            ...(request.sourceKind === "session"
              ? { sessionId: request.sourceId }
              : request.sourceKind === "taskbot"
                ? { sessionId: `taskbot:${request.sourceId}` }
                : { groupId: request.sourceId }),
            sourceBotName:
              request.sourceKind === "session"
                ? "会话附件"
                : request.sourceKind === "taskbot"
                  ? "智能体附件"
                  : "协作群附件",
          },
          controller.signal
        )
      }

      return importedItem
    })()

    const { promise: timedPromise, cancel: cancelTimeout } = withTimeout(
      loadTask,
      DEV_OFFICE_PREVIEW_TIMEOUT_MS,
      () => controller.abort()
    )

    void timedPromise
      .then((importedItem) => {
        if (reqSeqRef.current !== seq || controller.signal.aborted) return
        if (!importedItem) {
          throw new Error("暂无法解析该文件，请直接下载查看")
        }
        setPreviewItem(mapDeliverableToPreviewTab(importedItem))
      })
      .catch((err) => {
        if (reqSeqRef.current !== seq) return
        const msg = sanitizeOfficePreviewErrorMessage(
          err,
          "暂时无法加载该文件预览，请重试或直接下载查看"
        )
        setErrorMessage(msg)
        toast.add({ title: msg, type: "error" })
      })
      .finally(() => {
        if (reqSeqRef.current === seq) {
          setLoading(false)
        }
      })

    return () => {
      reqSeqRef.current += 1
      cancelTimeout()
      controller.abort()
    }
  }, [request, retryNonce])

  const handleClose = React.useCallback(() => {
    onCloseRef.current()
  }, [])

  return (
    <Sheet
      open={Boolean(request)}
      onOpenChange={(open) => {
        if (!open) handleClose()
      }}
    >
      <SheetContent
        disableBlur
        side="right"
        showCloseButton={false}
        className="flex w-full flex-col bg-[var(--trail-drawer-bg)] p-4 text-[var(--office-fg,var(--foreground))] sm:max-w-[780px]"
      >
        <SheetHeader className="sr-only">
          <SheetTitle>{previewItem?.title || request?.fileName || "文件预览与标记"}</SheetTitle>
          <SheetDescription>高清预览文档与图片，支持框选/涂抹标记精修</SheetDescription>
        </SheetHeader>
        {request?.sourceKind === "botgroup" && onOpenAllGroupFiles && (
          <div className="mb-2 flex shrink-0 items-center justify-between">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                const name = request.fileName
                handleClose()
                onOpenAllGroupFiles(name)
              }}
              className="gap-1 max-sm:min-h-[44px]"
            >
              <ChevronLeftIcon className="size-4" />
              <span>全部文件</span>
            </Button>
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {errorMessage && !loading && !previewItem ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 rounded-[var(--radius-xl)] bg-[var(--surface-l2)] p-6 text-center shadow-[var(--rc-elev-l2)]">
              <div className="flex size-11 items-center justify-center rounded-full bg-[var(--warning-soft)] text-[var(--warning-foreground)]">
                <AlertCircleIcon className="size-5" />
              </div>
              <div className="flex max-w-sm flex-col gap-1">
                <p className="truncate text-sm font-semibold">
                  {request?.fileName || "预览加载失败"}
                </p>
                <p role="alert" className="text-xs leading-relaxed text-[var(--office-fg-secondary,var(--muted-foreground))]">
                  {errorMessage}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="gap-1.5 rounded-full px-4 font-semibold max-sm:min-h-[44px]"
                >
                  <RefreshCwIcon className="size-3.5" />
                  <span>重试</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={handleClose}
                  className="gap-1 px-4 max-sm:min-h-[44px]"
                >
                  <XIcon className="size-3.5" />
                  <span>关闭</span>
                </Button>
              </div>
            </div>
          ) : (
            <OfficeDeliverablePreviewStage
              items={previewItem ? [previewItem] : []}
              activeId={previewItem?.id ?? ""}
              loading={loading}
              onSelectId={() => {}}
              onClose={handleClose}
              precisionContext={
                request?.onApplyPrecisionEdit
                  ? {
                      scope:
                        request.sourceKind === "taskbot"
                          ? "taskbot"
                          : request.sourceKind === "botgroup"
                            ? "botgroup"
                            : "handoff_draft",
                      ...(request.sourceKind === "taskbot" ? { botId: request.sourceId } : {}),
                      ...(request.sourceKind === "botgroup" ? { groupId: request.sourceId } : {}),
                      onSubmitPrepared: async (prepared) => {
                        request.onApplyPrecisionEdit?.({
                          prompt: prepared.agentPrompt,
                          summary: prepared.displaySummary,
                        })
                        handleClose()
                        return true
                      },
                    }
                  : undefined
              }
              className="min-h-0 flex-1"
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
