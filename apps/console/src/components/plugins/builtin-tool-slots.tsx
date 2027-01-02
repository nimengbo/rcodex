import * as React from "react"
import { EyeIcon, FolderOpenIcon, SparklesIcon } from "lucide-react"
import {
  BotGroupFilesSheet,
  type BotGroupSelectedFileTarget,
} from "@/components/botgroup-files-sheet"
import { ConsoleViewBoundary } from "@/components/console-error-boundary"
import type { BotGroupCuratedInitialTarget } from "@/components/plugins/botgroup-curated-files-drawer"
import type { DevOfficePreviewRequest } from "@/components/plugins/dev-office-preview-drawer"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { SidebarMenuButton } from "@/components/ui/sidebar"
import { Spinner } from "@/components/ui/spinner"
import { lazyWithRecovery } from "@/lib/console-recovery"
import {
  BUILTIN_PLUGIN_CHANGE_EVENT,
  isCapabilityPluginEnabled,
  type BuiltinCapabilityPluginId,
} from "@/shells/builtin-plugin-registry"

export type { BotGroupCuratedInitialTarget, DevOfficePreviewRequest }

// 全部跨模式工具包装器严格按需懒加载：未启用时 0 KB Chunk 下载
const LazyOfficeLocalFoldersView = lazyWithRecovery(
  () => import("@/office/local-folders/office-local-folders-view")
)
const LazyOfficeVoiceTrigger = lazyWithRecovery(() =>
  import("@/office/voice/office-voice-trigger").then((m) => ({
    default: m.OfficeVoiceTrigger,
  }))
)
const LazyOfficePromptLibraryModal = lazyWithRecovery(() =>
  import("@/office/prompt-templates/office-prompt-library-modal").then((m) => ({
    default: m.OfficePromptLibraryModal,
  }))
)
const LazyDevOfficePreviewDrawer = lazyWithRecovery(
  () => import("@/components/plugins/dev-office-preview-drawer")
)
const LazyBotGroupCuratedFilesDrawer = lazyWithRecovery(
  () => import("@/components/plugins/botgroup-curated-files-drawer")
)

/** 响应式读取某个内建能力插件在当前模式下的启用态。 */
export function useBuiltinCapabilityEnabled(
  pluginId: BuiltinCapabilityPluginId,
  activeShell: "office" | "dev"
): boolean {
  const [enabled, setEnabled] = React.useState(() =>
    isCapabilityPluginEnabled(pluginId, activeShell)
  )

  React.useEffect(() => {
    const sync = () => setEnabled(isCapabilityPluginEnabled(pluginId, activeShell))
    sync()
    window.addEventListener(BUILTIN_PLUGIN_CHANGE_EVENT, sync)
    window.addEventListener("storage", sync)
    return () => {
      window.removeEventListener(BUILTIN_PLUGIN_CHANGE_EVENT, sync)
      window.removeEventListener("storage", sync)
    }
  }, [pluginId, activeShell])

  return enabled
}

const PREVIEWABLE_OFFICE_EXT_RE = /\.(?:pptx|xlsx|xls|csv|docx|pdf|png|jpe?g|webp|gif)$/i

export type BuiltinToolSlotProps =
  | {
      slot: "dev.sidebar.nav"
      activeShell: "dev"
    }
  | {
      slot: "dev.composer.voice"
      activeShell: "dev"
      onTranscript: (text: string) => void
    }
  | {
      slot: "dev.composer.templates"
      activeShell: "dev"
      hasDraft?: boolean
      onInsertPrompt: (text: string, mode: "replace" | "append") => void
    }
  | {
      slot: "dev.attachment.preview"
      activeShell: "dev"
      fileName: string
      downloadUrl?: string
      onPreview?: () => void
    }

const SLOT_PLUGIN_MAP: Record<BuiltinToolSlotProps["slot"], BuiltinCapabilityPluginId> = {
  "dev.sidebar.nav": "builtin.office-local-folders",
  "dev.composer.voice": "builtin.office-voice",
  "dev.composer.templates": "builtin.office-templates",
  "dev.attachment.preview": "builtin.office-preview",
}

function DevLocalFoldersNavSlot() {
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <SidebarMenuButton
        tooltip="本地资料"
        isActive={open}
        onClick={() => setOpen(true)}
      >
        <FolderOpenIcon />
        <span>本地资料</span>
      </SidebarMenuButton>

      {open && (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent
            side="right"
            disableBlur
            className="flex w-full flex-col bg-card p-4 text-foreground sm:max-w-[920px]"
          >
            <SheetHeader className="px-5 py-3 pr-14 text-left">
              <SheetTitle>本地资料</SheetTitle>
              <SheetDescription>直连已授权目录浏览与检索，与代码仓库隔离</SheetDescription>
            </SheetHeader>
            <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-y-auto">
              <ConsoleViewBoundary
                fallback={
                  <div className="flex flex-1 items-center justify-center py-12 text-xs text-muted-foreground">
                    本地资料暂不可用，请关闭后重试
                  </div>
                }
              >
                <React.Suspense
                  fallback={
                    <div className="flex flex-1 items-center justify-center py-12">
                      <Spinner className="size-5 text-muted-foreground" />
                    </div>
                  }
                >
                  <LazyOfficeLocalFoldersView />
                </React.Suspense>
              </ConsoleViewBoundary>
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}

function DevComposerTemplatesSlot({
  hasDraft = false,
  onInsertPrompt,
}: {
  hasDraft?: boolean
  onInsertPrompt: (text: string, mode: "replace" | "append") => void
}) {
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <button
        type="button"
        aria-label="模板与提示词库"
        title="模板与提示词库"
        onClick={() => setOpen(true)}
        className="inline-flex size-8 items-center justify-center rounded-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-sm:size-11"
      >
        <SparklesIcon className="size-4" />
      </button>
      {open && (
        <ConsoleViewBoundary fallback={null}>
          <React.Suspense fallback={null}>
            <LazyOfficePromptLibraryModal
              open={open}
              hasExistingDraft={hasDraft}
              onOpenChange={setOpen}
              onInsertPrompt={onInsertPrompt}
            />
          </React.Suspense>
        </ConsoleViewBoundary>
      )}
    </>
  )
}

/**
 * 统一跨模式低耦合工具插槽：
 * 未启用时直接 return null，零 Hook 副作用、零请求、零异步分包加载。
 */
export function BuiltinToolSlot(props: BuiltinToolSlotProps) {
  const enabled = useBuiltinCapabilityEnabled(SLOT_PLUGIN_MAP[props.slot], props.activeShell)
  if (!enabled) return null

  if (props.slot === "dev.sidebar.nav") {
    return <DevLocalFoldersNavSlot />
  }

  if (props.slot === "dev.composer.voice") {
    return (
      <ConsoleViewBoundary fallback={null}>
        <React.Suspense fallback={null}>
          <LazyOfficeVoiceTrigger
            compact
            label="说话"
            onTranscriptReady={(text) => props.onTranscript(text)}
          />
        </React.Suspense>
      </ConsoleViewBoundary>
    )
  }

  if (props.slot === "dev.composer.templates") {
    return (
      <DevComposerTemplatesSlot
        hasDraft={props.hasDraft}
        onInsertPrompt={props.onInsertPrompt}
      />
    )
  }

  if (props.slot === "dev.attachment.preview") {
    if (!PREVIEWABLE_OFFICE_EXT_RE.test(props.fileName) || !props.onPreview) return null
    return (
      <button
        type="button"
        onClick={props.onPreview}
        className="inline-flex h-7 items-center gap-1 rounded-[10px] px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-sm:min-h-[44px]"
      >
        <EyeIcon className="size-3.5" />
        <span>预览 / 标记</span>
      </button>
    )
  }

  return null
}

export const DEV_OFFICE_PREVIEW_EVENT = "rcodex:dev-office-preview-open"

export type DevOfficePreviewDispatchPayload = Omit<
  DevOfficePreviewRequest,
  "onApplyPrecisionEdit"
>

/** 向当前活跃的研发态对话宿主派发高清预览与标记精修请求（供内联图片等深层子组件解耦调用）。 */
export function dispatchDevOfficePreview(payload: DevOfficePreviewDispatchPayload): void {
  if (typeof window === "undefined") return
  window.dispatchEvent(
    new CustomEvent<DevOfficePreviewDispatchPayload>(DEV_OFFICE_PREVIEW_EVENT, {
      detail: payload,
    })
  )
}

/**
 * 研发态「文档高清预览与精修」统一懒加载宿主：
 * 未开启 builtin.office-preview 或无活跃预览请求时直接 return null（0 KB）。
 */
export function DevOfficePreviewHost({
  request,
  onClose,
  sourceKind,
  sourceId,
  onApplyPrecisionEdit,
  onOpenAllGroupFiles,
}: {
  request: DevOfficePreviewRequest | null
  onClose: () => void
  sourceKind?: DevOfficePreviewRequest["sourceKind"]
  sourceId?: string
  onApplyPrecisionEdit?: DevOfficePreviewRequest["onApplyPrecisionEdit"]
  onOpenAllGroupFiles?: (fileName: string) => void
}) {
  const enabled = useBuiltinCapabilityEnabled("builtin.office-preview", "dev")
  const [dispatchedRequest, setDispatchedRequest] =
    React.useState<DevOfficePreviewRequest | null>(null)
  const onApplyRef = React.useRef(onApplyPrecisionEdit)
  React.useLayoutEffect(() => { onApplyRef.current = onApplyPrecisionEdit })
  const onCloseRef = React.useRef(onClose)
  React.useLayoutEffect(() => { onCloseRef.current = onClose })

  // 切换会话 / 智能体 / 协作群时清空旧派发请求，避免串群残留
  React.useEffect(() => {
    setDispatchedRequest(null)
  }, [sourceKind, sourceId])

  React.useEffect(() => {
    if (!enabled || !sourceKind || !sourceId) return
    const onOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<DevOfficePreviewDispatchPayload>).detail
      if (!detail) return
      if (detail.sourceKind !== sourceKind || detail.sourceId !== sourceId) return
      setDispatchedRequest({
        ...detail,
        onApplyPrecisionEdit: onApplyRef.current,
      })
    }
    window.addEventListener(DEV_OFFICE_PREVIEW_EVENT, onOpen)
    return () => window.removeEventListener(DEV_OFFICE_PREVIEW_EVENT, onOpen)
  }, [enabled, sourceKind, sourceId])

  // 稳定关闭回调引用，避免父组件 SSE/轮询重渲染触发预览抽屉重载死循环
  const handleClose = React.useCallback(() => {
    setDispatchedRequest(null)
    onCloseRef.current()
  }, [])

  const effectiveRequest = request ?? dispatchedRequest
  if (!enabled || !effectiveRequest) return null

  return (
    <ConsoleViewBoundary fallback={null}>
      <React.Suspense fallback={null}>
        <LazyDevOfficePreviewDrawer
          request={effectiveRequest}
          onClose={handleClose}
          onOpenAllGroupFiles={onOpenAllGroupFiles}
        />
      </React.Suspense>
    </ConsoleViewBoundary>
  )
}

/**
 * 协作群单一「群文件」渐进增强宿主：
 * - builtin.office-preview 关闭时直接渲染原生 BotGroupFilesSheet（0 打扰、0 KB）；
 * - builtin.office-preview 开启时懒加载增强宽抽屉（默认「自动整理」，可一键切回「目录树」）。
 */
export function BotGroupCuratedFilesHost({
  open,
  onOpenChange,
  groupId,
  groupName,
  workspacePath,
  initialFile,
  curatedInitialTarget,
  onOpenFileLink,
  onFillGroupPrompt,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  groupId: string
  groupName: string
  workspacePath?: string
  initialFile?: BotGroupSelectedFileTarget | null
  curatedInitialTarget?: BotGroupCuratedInitialTarget | null
  onOpenFileLink?: (href: string, label: string) => void
  onFillGroupPrompt?: (prompt: string) => void
}) {
  const enabled = useBuiltinCapabilityEnabled("builtin.office-preview", "dev")

  // 关闭插件，或外部明确要求在目录树定位特定工作区文件时，使用原生目录树抽屉
  if (!enabled || initialFile) {
    return (
      <BotGroupFilesSheet
        open={open}
        onOpenChange={onOpenChange}
        groupId={groupId}
        groupName={groupName}
        workspacePath={workspacePath}
        initialFile={initialFile}
        onOpenFileLink={onOpenFileLink}
      />
    )
  }

  if (!open) return null

  return (
    <ConsoleViewBoundary fallback={null}>
      <React.Suspense fallback={null}>
        <LazyBotGroupCuratedFilesDrawer
          open={open}
          onOpenChange={onOpenChange}
          groupId={groupId}
          groupName={groupName}
          workspacePath={workspacePath}
          initialTarget={curatedInitialTarget}
          onOpenFileLink={onOpenFileLink}
          onFillGroupPrompt={onFillGroupPrompt}
        />
      </React.Suspense>
    </ConsoleViewBoundary>
  )
}
