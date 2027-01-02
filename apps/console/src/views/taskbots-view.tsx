import { TrailDirectoryToggle } from "@/components/trail-directory-toggle"
import { Surface } from "@/components/ui/surface"
import { TrailSegmented } from "@/components/ui/trail-segmented"
import { TrailDirectory } from "@/components/trail-directory"
import { TrailEmptyScenery } from "@/components/trail-empty-scenery"
import type { FileLinkContext } from "@/lib/session-returned-attachments"
import {
  InitialLoadErrorCard,
  StaleCacheBanner,
} from "@/components/ui/stale-cache-banner"
import { ConsoleErrorBoundary } from "@/components/console-error-boundary"
import { ModelSwitchBanner } from "@/components/model-switch-banner"
import { useSendReadyPulse } from "@/hooks/use-send-ready-pulse"
import { ComposerShell, useComposerSendFeedback } from "@/components/composer-shell"
import {
  deriveTaskBotModelSwitchNotice,
  formatModelSavedToastTitle,
} from "@/lib/model-switch-notice"
import { appendQuotedPath, recordRecentChatTarget, usePendingChatQuote } from "@/lib/pending-chat-quote"
import { taskBotRunningStatusLabel, taskBotSubtitle } from "@/lib/taskbot-subtitle"
import { DispatchPolicyEditor, policyDraft } from "@/components/taskbot-dispatch-policy"
import {
  CopyMessageAction,
  EditMessageContext,
  useMessageReedit,
  EditMessageAction,
} from "@/components/message-reedit"
import {
  MessageQuoteBubbleBlock,
  MessageQuoteDraftBar,
} from "@/components/message-quote-widgets"
import { SessionReturnedAttachmentsCard } from "@/components/session-returned-attachments-card"
import {
  parseSessionReturnedAttachments,
  returnedFileSource,
  type SessionReturnedAttachment,
} from "@/lib/session-returned-attachments"
import {
  clearQuoteDraftForTarget,
  getQuoteDraftForTarget,
  normalizeQuoteExcerpt,
  parseMessageQuoteRef,
  setQuoteDraftForTarget,
  type MessageQuoteDraftMap,
  type MessageQuoteRef,
} from "@/lib/message-quote"
import { MetaText, StatusDot } from "@/components/ui/tag-meta"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import {
  formatTaskBotActivitySourceLabel,
  isBotPinned,
  resolveTaskBotDisplayActivity,
  sortPinnedBots,
  splitSidebarBots,
  type BotPin,
} from "@/lib/taskbot-pin"
import { GroupCallbackReceipt } from "@/components/group-callback-receipt"
import * as React from "react"
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  BookmarkPlusIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  EyeIcon,
  MessageSquareIcon,
  FolderGit2Icon,
  PaperclipIcon,
  PencilIcon,
  QuoteIcon,
  PinIcon,
  PinOffIcon,
  BrainIcon,
  EllipsisIcon,
  PlusIcon,
  RotateCcwIcon,
  SaveIcon,
  SearchIcon,
  SendIcon,
  SquareIcon,
  StoreIcon,
  UploadIcon,
  XIcon,
} from "lucide-react"
import { BotAvatar } from "@/components/bot-avatar"
import { SideChatDrawer } from "@/components/side-chat/side-chat-drawer"
import {
  SideChatHoverQuoteButton,
  SideChatTriggerButton,
} from "@/components/side-chat/side-chat-entry"
import { useSideChat } from "@/components/side-chat/use-side-chat"
import { useSideChatModelPreference } from "@/components/side-chat/side-chat-model-picker"
import { formatCarryOverDraft } from "@/lib/side-chat-store"
import type { SideChatScope } from "@/lib/side-chat-types"
import { MessageCircleDashedIcon } from "lucide-react"
import { BotMessageAttachments } from "@/components/bot-message-attachments"
import { ComposerUrlStrip } from "@/components/composer-url-strip"
import {
  extractClipboardFiles,
  PendingAttachmentsStrip,
  shouldPreventDefaultOnFilePaste,
} from "@/components/pending-attachments-strip"
import { TraceLiveStepRow } from "@/components/trace-step-utils"
import { TaskBotProcessView } from "@/components/taskbot-process"
import { ChatApprovalBar, type ChatApprovalItem } from "@/components/chat-approval-bar"
import { MessagePlanArchiveBar, TaskBotLivePlanDock } from "@/components/plan-display"
import { useTaskBotChatWindow } from "@/hooks/use-taskbot-chat-window"
import {
  applyFolderPathsToTextarea,
  resolveDropPayload,
} from "@/lib/desktop-folder-drop"
import {
  FileContextMenu,
  type FileOpenActionRequest,
} from "@/components/file-viewer/file-context-menu"
import { PluginFileViewerDialog } from "@/components/file-viewer/plugin-file-viewer-dialog"
import type { ViewerSurfaceMode } from "@/components/file-viewer/plugin-file-viewer-surface"
import {
  TaskBotFilesSheet,
  triggerTaskBotFileDownload,
  type TaskBotSelectedFileTarget,
} from "@/components/botgroup-files-sheet"
import { useExternalFileAccess } from "@/components/botgroup-file-access"
import { createWorkspaceFileSource, type FileViewerSource } from "@/lib/file-content-source"
import {
  classifyResolvedDirectoryTarget,
  formatFileAccessErrorToast,
  requestNavigateToLocalFiles,
} from "@/lib/file-access-errors"
import {
  matchFileViewers,
  resolvePreferredViewer,
  usePluginFileViewers,
} from "@/lib/file-viewer-registry"
import {
  TargetSchedulesListSection,
  TargetScheduleStatusStrip,
} from "@/components/target-schedules-panel"
import { TaskBotAvatarStatesEditor } from "@/components/taskbot-avatar-states-editor"
import { TaskBotPresetAvatarPicker } from "@/components/taskbot-preset-avatar-picker"
import {
  defaultModelGroupStore,
} from "@/lib/taskbot-model-group-store"
import {
  TaskBotModelGroupsPanel,
  type TaskBotModelGroupPanelActions,
} from "@/components/taskbot-model-groups-panel"
import {
  AVATAR_STATE_META,
  AVATAR_STATE_ORDER,
  TaskBotCompanionCard,
} from "@/components/taskbot-companion-card"
import { SessionInputRequestCard, WorkspacePathField } from "@/components/session-extras"
import { TaskBotHeartbeatPanel } from "@/components/taskbot-heartbeat-panel"
import { TaskBotSkillPills, TaskBotSkillsPanel } from "@/components/taskbot-skills-panel"
import { TaskBotWebhookPanel } from "@/components/taskbot-webhook-panel"
import { canReplayTaskWebhook } from "@/lib/taskbot-webhook-helpers"
import {
  formatDurationShortMinutes,
  formatRelativeActiveTime,
  getLoadLevelMeta,
  TaskBotWorklogPanel,
} from "@/components/taskbot-worklog-panel"
import { MarkdownContent } from "@/components/markdown-content"
import {
  ChatForgetCandidatesCapsule,
  ChatMemoryCaptureCapsule,
  ChatRememberDialog,
  MemoryRecallTraceBar,
} from "@/components/memory-governance/chat-memory-widgets"
import { TaskBotGroupDispatchCards } from "@/components/taskbot-group-dispatch-card"
import {
  createDispatchGroupsLoader,
  TaskBotGroupDispatchPopover,
  type TaskBotGroupDispatchDialogTarget,
  type TaskBotGroupDispatchDraft,
} from "@/components/taskbot-group-dispatch-dialog"
import { ModelBrandIcon } from "@/components/model-brand-icon"
import { ComputerUseInlineCard } from "@/components/computer-use-inline-card"
import {
  ComputerUseSidePanel,
  ComputerUseTriggerButton,
} from "@/components/computer-use-session-entry"
import { useComputerUseWorkspace } from "@/hooks/use-computer-use-workspace"
import {
  formatReasoningEffortLabel,
  ModelPickerPopover,
  useModelCatalogState,
  type ModelPickerValue,
} from "@/components/model-picker-popover"
import { taskBotModelConfigEqual } from "@/lib/taskbot-model-config"
import {
  inferBotAttachmentScope,
  isOfficeTaskBotPreviewable,
  type OfficeTaskBotFilePreviewRequest,
} from "@/lib/office-taskbot-preview-helpers"
import {
  DevOfficePreviewHost,
  useBuiltinCapabilityEnabled,
  type DevOfficePreviewRequest,
} from "@/components/plugins/builtin-tool-slots"

function toTaskBotModelPickerValue(bot: {
  provider: string
  providerConfigId?: string | null
  model?: string | null
  reasoningEffort?: string | null
}): ModelPickerValue {
  return {
    provider: bot.provider,
    providerConfigId: bot.providerConfigId || undefined,
    model: bot.model || "",
    reasoningEffort: bot.reasoningEffort || "",
  }
}
import {
  TaskBotSidebarFilter,
  TaskBotSidebarTagFilterButton,
} from "@/components/taskbot-sidebar-filter"
import { TaskBotProjectPickerPopover } from "@/components/taskbot-project-picker-popover"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  ConfirmAlertDialog,
} from "@/components/ui/alert-dialog"
import {
  TaskBotCreateDrawer,
  type TaskBotCreateDiscardAction,
  type TaskBotCreateMode,
} from "@/components/taskbot-create-drawer"
import { BlueprintApplyDialog } from "@/components/templates/blueprint-apply-dialog"
import {
  SaveTemplateDialog,
  type SaveTemplateTarget,
} from "@/components/templates/save-template-dialog"
import {
  MissingSkillsNoticeBanner,
  TaskBotEmptyTemplateGuide,
} from "@/components/templates/template-empty-guides"
import {
  notifyTemplatesChanged,
  type BlueprintMissingSkillNotice,
  type TemplatesViewFocusRequest,
} from "@/lib/templates-api"
import type { BotGroup } from "@/lib/gateway-api"
import type { SessionInputRequest } from "@/lib/sessions-api"
import { Badge } from "@/components/ui/badge"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem } from "@/components/ui/context-menu"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  TaskBotTagChipsEditor,
  TaskBotTagPopover,
} from "@/components/taskbot-tag-popover"
import {
  TASKBOT_UNGROUPED_KEY,
  collectTaskBotTagPool,
  formatTaskBotTagError,
  groupTaskBotsByPrimaryTag,
  matchesTaskBotSearchQuery,
  matchesTaskBotTagFilter,
  normalizeTaskBotTagsLenient,
  readTaskBotCollapsedGroups,
  readTaskBotSidebarViewMode,
  writeTaskBotCollapsedGroups,
  writeTaskBotSidebarViewMode,
  type TaskBotSidebarViewMode,
} from "@/lib/taskbot-tags"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker"
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageHeader,
} from "@/components/ui/message"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useRequestEpoch } from "@/hooks/use-request-epoch"
import { getConsoleDateLocale, useI18n } from "@/lib/i18n"
import {
  buildMessageUsageTitle,
  formatCompactTokenCount,
  normalizeMessageUsage,
} from "@/lib/message-usage"
import {
  buildTaskBotLiveStatsPatch,
  type TaskBotLiveStatsPatch,
} from "@/lib/plugin-pet-state"
import {
  isTaskBotInterruptible,
  isTaskBotQueueFullError,
  resolveTaskBotDeliveryReceipt,
  resolveTaskBotInterruptNotice,
  resolveTaskBotSendRuntime,
  type TaskBotDeliveryReceipt,
} from "@/lib/taskbot-chat-control"
import { cn } from "@/lib/utils"
import {
  AiShimmerStatus,
  AnimatedFolderOpenIcon,
  AnimatedSettingsIcon,
  AnimatedRefreshIcon,
  AnimatedTrashIcon,
  AttentionListItem,
  MorphButton,
} from "@/components/ui/motion"
import {
  SIDEBAR_ITEM_ACTIVE_CLASS,
  SIDEBAR_ITEM_BASE_CLASS,
  SIDEBAR_ITEM_INACTIVE_CLASS,
  SIDEBAR_LIST_VIEWPORT_CLASS,
} from "@/lib/sidebar-item-style"
import {
  GatewayApiError,
  gatewayApi,
  getCachedTaskBotAttachmentBlobUrl,
  isAbortError,
  loadTaskBotAttachmentBlobUrl,
  seedAvatarBlobUrl,
  type BotGroupDispatchTargetSummary,
  type TaskBot,
  type TaskBotAttachment,
  type TaskBotChatProjectOption,
  type TaskBotEffectiveMemoryProject,
  type TaskBotGroupDispatchProposal,
  type TaskBotPresetAvatar,
} from "@/lib/gateway-api"
import { appendSessionPendingFiles, MAX_SESSION_ATTACHMENTS } from "@/lib/session-attachment-input"

type TaskBotPermissionMode = "ask" | "auto" | "full"

const TASKBOT_PERMISSION_OPTIONS: Array<{
  value: TaskBotPermissionMode
  label: string
  desc: string
}> = [
  {
    value: "ask",
    label: "每次询问",
    desc: "操作前弹窗向你确认，经同意后再执行。",
  },
  {
    value: "auto",
    label: "自动托管",
    desc: "常规读写与排查自动放行；命中敏感凭据或高危操作会自动暂停等你审批。",
  },
  {
    value: "full",
    label: "完全放行",
    desc: "最大程度自动执行工具与命令，减少中途打断。",
  },
]

function normalizeTaskBotPermissionMode(raw?: string): TaskBotPermissionMode {
  if (raw === "ask" || raw === "full") return raw
  return "auto"
}

type SubTab = "chat" | "worklog" | "automation" | "brain" | "settings"
type BrainFileKey = "identity" | "soul" | "memory" | "heartbeat"
type BrainTabKey = BrainFileKey | "skills"

function formatTime(iso?: string): string {
  if (!iso) return ""
  try {
    return new Date(iso).toLocaleTimeString(getConsoleDateLocale(), { hour: "2-digit", minute: "2-digit" })
  } catch {
    return ""
  }
}

async function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ""))
    reader.onerror = () => reject(new Error("读取本地文件失败"))
    reader.readAsDataURL(file)
  })
}

async function captureVideoPoster(file: File): Promise<string | undefined> {
  const objectUrl = URL.createObjectURL(file)
  try {
    return await new Promise((resolve) => {
      const video = document.createElement("video")
      let settled = false
      const done = (val?: string) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        video.pause()
        video.removeAttribute("src")
        video.load()
        resolve(val)
      }
      const timer = window.setTimeout(() => done(undefined), 4000)
      video.muted = true
      video.playsInline = true
      video.preload = "auto"
      video.onerror = () => done(undefined)
      video.onloadeddata = () => {
        try {
          const vw = video.videoWidth
          const vh = video.videoHeight
          if (!vw || !vh) return done(undefined)
          const canvas = document.createElement("canvas")
          canvas.width = 256
          canvas.height = 256
          const ctx = canvas.getContext("2d")
          if (!ctx) return done(undefined)
          const side = Math.min(vw, vh)
          ctx.drawImage(video, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, 256, 256)
          const webp = canvas.toDataURL("image/webp", 0.82)
          done(webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", 0.84))
        } catch {
          done(undefined)
        }
      }
      video.src = objectUrl
    })
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export function TaskBotsView({
  active = true,
  bots,
  groups = [],
  loadingBots,
  botsError = "",
  botsSyncedAt,
  onRefreshBots,
  onRefreshGroups,
  onPatchBotStats,
  onPatchBotTags,
  optimisticPins,
  onTogglePin,
  dirtyRevision = 0,
  dirtyBotRevisions,
  onConsumeDirtyBot,
  onOpenProviders,
  onOpenSkills,
  onOpenTemplatesView,
  onJumpToGroupMessage,
  onOpenNewBotGroup,
  pendingSelectBot,
  onConsumePendingSelectBot,
  workspaceModeRequest,
  onConsumeWorkspaceModeRequest,
  onOpenOfficeFilePreview,
  officeProfileOnly = false,
  onOpenExternalChat,
}: {
  active?: boolean
  bots: TaskBot[]
  groups?: BotGroup[]
  loadingBots: boolean
  botsError?: string
  botsSyncedAt?: number
  onRefreshBots: (options?: { silent?: boolean }) => Promise<void>
  onRefreshGroups?: (options?: { silent?: boolean }) => Promise<void>
  onPatchBotStats?: (botId: string, patch: TaskBotLiveStatsPatch) => void
  optimisticPins: ReadonlyMap<string, BotPin>
  onTogglePin: (bot: TaskBot) => void
  onPatchBotTags?: (botId: string, tags: string[] | undefined) => void
  dirtyRevision?: number
  dirtyBotRevisions?: Readonly<Record<string, number>>
  onConsumeDirtyBot?: (botId: string) => void
  onOpenProviders?: () => void
  onOpenSkills?: () => void
  onOpenTemplatesView?: (focus?: Omit<TemplatesViewFocusRequest, "nonce">) => void
  onJumpToGroupMessage?: (groupId: string, seq: number) => void
  onOpenNewBotGroup?: (groupId: string, missingSkills: BlueprintMissingSkillNotice[]) => void
  pendingSelectBot?: {
    botId: string
    missingSkills?: string[]
    initialFiles?: File[]
    initialQuote?: { title: string; content: string }
  } | null
  onConsumePendingSelectBot?: () => void
  workspaceModeRequest?: { mode: "bots" | "model-groups"; nonce: number } | null
  onConsumeWorkspaceModeRequest?: () => void
  /** 仅办公模式传入：拦截办公格式文件链接与消息附件并交由高清预览舞台打开；研发模式不传、零改动。 */
  onOpenOfficeFilePreview?: (req: OfficeTaskBotFilePreviewRequest) => void
  /** 仅办公模式传入：隐藏研发 1v1 聊天流，专注员工档案配置并露出「去对话」跳转。 */
  officeProfileOnly?: boolean
  onOpenExternalChat?: (botId: string) => void
}) {
  const [draft, setDraft] = React.useState("")
  const devOfficePreviewEnabled = useBuiltinCapabilityEnabled("builtin.office-preview", "dev")
  const [devPreviewReq, setDevPreviewReq] = React.useState<DevOfficePreviewRequest | null>(null)
  const openDevTaskBotOfficePreview = React.useCallback((req: OfficeTaskBotFilePreviewRequest) => {
    setDevPreviewReq({
      fileName: req.displayName || req.relativePath || "附件",
      sizeBytes: req.sizeBytes,
      sourceKind: "taskbot",
      sourceId: req.botId,
      taskBotFile: req.relativePath
        ? { botId: req.botId, scope: req.scope, relativePath: req.relativePath }
        : undefined,
      downloadBlob: () =>
        req.attachmentId
          ? gatewayApi.downloadTaskBotAttachment(req.botId, req.attachmentId)
          : gatewayApi.downloadTaskBotFile(req.botId, req.scope, req.relativePath),
      onApplyPrecisionEdit: ({ prompt }) => {
        setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${prompt}` : prompt))
        toast.add({ title: "已将标记修改意见填入输入框", type: "success" })
      },
    })
  }, [])
  const effectiveOfficeFilePreview =
    onOpenOfficeFilePreview ?? (devOfficePreviewEnabled ? openDevTaskBotOfficePreview : undefined)
  const onOpenOfficeFilePreviewRef = React.useRef(effectiveOfficeFilePreview)
  React.useLayoutEffect(() => { onOpenOfficeFilePreviewRef.current = effectiveOfficeFilePreview })
  const { t, isEnglish } = useI18n()
  const { catalog, loaded: catalogLoaded } = useModelCatalogState()
  const hasEnabledProvider = React.useMemo(
    () => catalog.some((p) => p.enabled),
    [catalog]
  )
  const [directoryHidden, setDirectoryHidden] = React.useState(false)
  const [mobileShowDetail, setMobileShowDetail] = React.useState(false)
  const [selectedBotId, setSelectedBotId] = React.useState("")
  const [sidebarNowMs, setSidebarNowMs] = React.useState(() => Date.now())
  const [workspaceMode, setWorkspaceMode] = React.useState<"bots" | "model-groups">(() =>
    typeof window !== "undefined" && window.location.hash === "#taskbots/model-groups"
      ? "model-groups"
      : "bots"
  )
  const [applyingGroupFromBot, setApplyingGroupFromBot] = React.useState(false)
  const [modelGroupActions, setModelGroupActions] =
    React.useState<TaskBotModelGroupPanelActions | null>(null)

  React.useEffect(() => {
    if (!workspaceModeRequest) return
    setWorkspaceMode(workspaceModeRequest.mode)
    onConsumeWorkspaceModeRequest?.()
  }, [workspaceModeRequest, onConsumeWorkspaceModeRequest])
  const [subTab, setSubTab] = React.useState<SubTab>(officeProfileOnly ? "settings" : "chat")
  const draftRef = React.useRef(draft)
  React.useLayoutEffect(() => {
    draftRef.current = draft
  }, [draft])
  const getDraftText = React.useCallback(() => draftRef.current, [])
  const [pendingFiles, setPendingFiles] = React.useState<File[]>([])
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const [previewImage, setPreviewImage] = React.useState<{
    url: string
    name: string
    pendingFile?: File
  } | null>(null)
  const [composerDragActive, setComposerDragActive] = React.useState(false)
  const composerTextareaRef = React.useRef<HTMLTextAreaElement | null>(null)
  const [sending, setSending] = React.useState(false)
  const sendReadyPulse = useSendReadyPulse({
    contextKey: selectedBotId,
    hasContent: draft.trim().length > 0 || pendingFiles.length > 0,
    busySending: sending,
  })
  const sendFeedback = useComposerSendFeedback()
  const [sendingBotId, setSendingBotId] = React.useState("")
  const [interrupting, setInterrupting] = React.useState(false)
  const [dismissedModelNoticeByBot, setDismissedModelNoticeByBot] = React.useState<Record<string, string>>({})
  const [replayingTaskId, setReplayingTaskId] = React.useState<string | null>(null)
  const [deliveryReceipt, setDeliveryReceipt] = React.useState<TaskBotDeliveryReceipt | null>(null)
  const [rememberTarget, setRememberTarget] = React.useState<{
    rawText: string
    messageId?: string
  } | null>(null)
  const [forgetQuery, setForgetQuery] = React.useState<string | null>(null)
  const [justSentAt, setJustSentAt] = React.useState<number | undefined>(undefined)
  const [lastCompletedAt, setLastCompletedAt] = React.useState<number | undefined>(undefined)
  const [planExpanded, setPlanExpanded] = React.useState(false)
  const prevRunningRef = React.useRef(false)
  const prevWaitingApprovalRef = React.useRef(false)

  // 记忆与人格
  const [brainFiles, setBrainFiles] = React.useState<{
    identity: string
    soul: string
    memory: string
    heartbeat: string
  }>({ identity: "", soul: "", memory: "", heartbeat: "" })
  const [activeBrainTab, setActiveBrainTab] = React.useState<BrainTabKey>("skills")
  const activeBrainFile: BrainFileKey =
    activeBrainTab === "skills" ? "identity" : activeBrainTab
  const [brainViewMode, setBrainViewMode] = React.useState<"preview" | "edit">("preview")
  const [savingBrain, setSavingBrain] = React.useState(false)
  const [runningHeartbeatQuick, setRunningHeartbeatQuick] = React.useState(false)

  // 配置页状态
  const [policy, setPolicy] = React.useState(policyDraft())
  const [editName, setEditName] = React.useState("")
  const [editDesc, setEditDesc] = React.useState("")
  const [editWorkspace, setEditWorkspace] = React.useState("")
  const [editEnabled, setEditEnabled] = React.useState(true)
  const [editTags, setEditTags] = React.useState<string[]>([])
  const [editPermissionMode, setEditPermissionMode] =
    React.useState<TaskBotPermissionMode>("auto")
  const [sidebarViewMode, setSidebarViewMode] = React.useState<TaskBotSidebarViewMode>(() =>
    readTaskBotSidebarViewMode()
  )
  const [collapsedGroups, setCollapsedGroups] = React.useState<Set<string>>(() =>
    readTaskBotCollapsedGroups()
  )
  const [sidebarSearchQuery, setSidebarSearchQuery] = React.useState("")
  const [sidebarSearchOpen, setSidebarSearchOpen] = React.useState(false)
  const sidebarSearchInputRef = React.useRef<HTMLInputElement | null>(null)
  const sidebarSearchButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const sidebarTagFilterButtonRef = React.useRef<HTMLButtonElement | null>(null)
  const [activeTagFilter, setActiveTagFilter] = React.useState("")
  const [optimisticTagsByBotId, setOptimisticTagsByBotId] = React.useState<
    Record<string, string[]>
  >({})
  const [tagPopoverError, setTagPopoverError] = React.useState<string | null>(null)
  const tagMutationSeqRef = React.useRef<Map<string, number>>(new Map())
  const confirmedTagsByBotRef = React.useRef<Map<string, string[]>>(new Map())
  const inFlightTagCountRef = React.useRef<Map<string, number>>(new Map())
  const [pendingModel, setPendingModel] = React.useState<{
    botId: string
    value: ModelPickerValue
  } | null>(null)
  const [modelDraft, setEditModelVal] = React.useState<ModelPickerValue>({
    provider: "codex",
    model: "",
    reasoningEffort: "",
  })
  const pendingModelRef = React.useRef<{
    botId: string
    value: ModelPickerValue
  } | null>(null)
  const effectiveModelRef = React.useRef<{
    botId: string
    value: ModelPickerValue
  } | null>(null)
  const savingModel = pendingModel !== null && pendingModel.botId === selectedBotId
  const editModelVal = savingModel ? pendingModel.value : modelDraft
  const [savingConfig, setSavingConfig] = React.useState(false)
  const [detachModelConfirmOpen, setDetachModelConfirmOpen] = React.useState(false)
  const pendingDetachModelRef = React.useRef<{
    kind: "quick" | "settings"
    value: ModelPickerValue
  } | null>(null)
  const [uploadingAvatar, setUploadingAvatar] = React.useState(false)
  const [presetAvatars, setPresetAvatars] = React.useState<TaskBotPresetAvatar[]>([])
  const [applyingPresetId, setApplyingPresetId] = React.useState("")
  const [appearanceOpen, setAppearanceOpen] = React.useState(false)
  const avatarFileInputRef = React.useRef<HTMLInputElement | null>(null)
  const appearanceSectionRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    let alive = true
    gatewayApi
      .listTaskBotPresetAvatars()
      .then((res) => {
        if (alive && Array.isArray(res.avatars)) {
          setPresetAvatars(res.avatars)
        }
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  // 右侧推入式新建智能体侧栏
  const [createOpen, setCreateOpen] = React.useState(false)
  const [createInitialMode, setCreateInitialMode] = React.useState<TaskBotCreateMode>("ai")
  const [createInitialRoleId, setCreateInitialRoleId] = React.useState<string | undefined>(undefined)
  const [createDirty, setCreateDirty] = React.useState(false)
  const [createDiscardAction, setCreateDiscardAction] =
    React.useState<TaskBotCreateDiscardAction | null>(null)
  const [applyBlueprintId, setApplyBlueprintId] = React.useState<string | null>(null)
  const [saveRoleTarget, setSaveRoleTarget] = React.useState<SaveTemplateTarget | null>(null)
  const [missingSkillsByBot, setMissingSkillsByBot] = React.useState<Record<string, string[]>>({})
  const [filesSheetOpen, setFilesSheetOpen] = React.useState(false)
  const [browserOpen, setBrowserOpen] = React.useState(false)
  const [pendingQuote, setPendingQuote] = React.useState<{ title: string; content: string } | null>(null)

  React.useEffect(() => {
    if (!pendingSelectBot) return
    setSelectedBotId(pendingSelectBot.botId)
    setMobileShowDetail(true)
    if (pendingSelectBot.missingSkills && pendingSelectBot.missingSkills.length > 0) {
      const missing = pendingSelectBot.missingSkills
      setMissingSkillsByBot((prev) => ({
        ...prev,
        [pendingSelectBot.botId]: missing,
      }))
    }
    if (pendingSelectBot.initialFiles && pendingSelectBot.initialFiles.length > 0) {
      const incoming = pendingSelectBot.initialFiles
      setPendingFiles((prev) => appendSessionPendingFiles(prev, incoming).nextFiles)
    }
    if (pendingSelectBot.initialQuote) {
      setPendingQuote(pendingSelectBot.initialQuote)
    }
    onConsumePendingSelectBot?.()
  }, [pendingSelectBot, onConsumePendingSelectBot])

  React.useEffect(() => {
    if (!active || !selectedBotId) return
    const matched = bots.find((b) => b.id === selectedBotId)
    recordRecentChatTarget({ kind: "taskbot", id: selectedBotId, title: matched?.name || selectedBotId })
  }, [active, selectedBotId, bots])

  usePendingChatQuote(["taskbot"], active, (quote) => {
    if (!quote.targetId) return
    setSelectedBotId(quote.targetId)
    setMobileShowDetail(true)
    setDraft((prev) => appendQuotedPath(prev, quote.text))
    window.setTimeout(() => composerTextareaRef.current?.focus(), 60)
  })
  const [filesInitialTarget, setFilesInitialTarget] =
    React.useState<TaskBotSelectedFileTarget | null>(null)

  React.useEffect(() => {
    setFilesSheetOpen(false)
    setFilesInitialTarget(null)
    setJustSentAt(undefined)
    setLastCompletedAt(undefined)
    setAppearanceOpen(false)
    prevRunningRef.current = false
  }, [selectedBotId])

  // 仅在智能体页可见时刷新相对时间，避免隐藏页面持续定时唤醒。
  React.useEffect(() => {
    if (!active) return
    let timer: number | undefined
    const updateNow = () => {
      if (document.visibilityState === "visible") {
        setSidebarNowMs(Date.now())
      }
    }
    const startTimer = () => {
      if (timer === undefined && document.visibilityState === "visible") {
        updateNow()
        timer = window.setInterval(updateNow, 60_000)
      }
    }
    const stopTimer = () => {
      if (timer !== undefined) {
        window.clearInterval(timer)
        timer = undefined
      }
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") startTimer()
      else stopTimer()
    }
    updateNow()
    startTimer()
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      stopTimer()
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [active])

  const sortedBots = React.useMemo(
    () => sortPinnedBots(bots, optimisticPins),
    [bots, optimisticPins]
  )

  React.useEffect(() => {
    setOptimisticTagsByBotId((prev) => {
      const keys = Object.keys(prev)
      if (keys.length === 0) return prev
      let changed = false
      const next = { ...prev }
      for (const id of keys) {
        if ((inFlightTagCountRef.current.get(id) ?? 0) === 0) {
          delete next[id]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [bots])

  const sidebarBots = React.useMemo(
    () =>
      sortedBots.map((bot) =>
        bot.id in optimisticTagsByBotId
          ? { ...bot, tags: optimisticTagsByBotId[bot.id] }
          : bot
      ),
    [sortedBots, optimisticTagsByBotId]
  )

  const existingSidebarTagPool = React.useMemo(
    () => collectTaskBotTagPool(sidebarBots, []),
    [sidebarBots]
  )
  const hasSidebarTags = existingSidebarTagPool.length > 0
  const ungroupedCount = React.useMemo(
    () => hasSidebarTags
      ? sidebarBots.reduce((n, bot) => n + Number(!normalizeTaskBotTagsLenient(bot.tags).length), 0)
      : 0,
    [hasSidebarTags, sidebarBots]
  )
  const hasUngroupedBots = ungroupedCount > 0
  const effectiveTagFilter = React.useMemo(() => {
    if (!hasSidebarTags || !activeTagFilter) return ""
    if (activeTagFilter === TASKBOT_UNGROUPED_KEY) {
      return hasUngroupedBots ? TASKBOT_UNGROUPED_KEY : ""
    }
    const lower = activeTagFilter.toLowerCase()
    return existingSidebarTagPool.some((item) => item.tag.toLowerCase() === lower)
      ? activeTagFilter
      : ""
  }, [hasSidebarTags, activeTagFilter, hasUngroupedBots, existingSidebarTagPool])

  const filteredSidebarBots = React.useMemo(
    () =>
      sidebarBots.filter(
        (bot) =>
          matchesTaskBotTagFilter(bot, effectiveTagFilter) &&
          matchesTaskBotSearchQuery(bot, sidebarSearchQuery)
      ),
    [sidebarBots, effectiveTagFilter, sidebarSearchQuery]
  )

  const { pinnedBots, regularBots } = React.useMemo(
    () => splitSidebarBots(filteredSidebarBots),
    [filteredSidebarBots]
  )
  const sidebarTagGroups = React.useMemo(
    () => sidebarViewMode === "grouped" && hasSidebarTags
      ? groupTaskBotsByPrimaryTag(regularBots, existingSidebarTagPool)
      : [],
    [sidebarViewMode, hasSidebarTags, regularBots, existingSidebarTagPool]
  )

  React.useEffect(() => {
    if (!selectedBotId && sortedBots.length > 0) {
      setSelectedBotId(sortedBots[0].id)
    } else if (selectedBotId && sortedBots.length > 0 && !sortedBots.some((b) => b.id === selectedBotId)) {
      setSelectedBotId(sortedBots[0].id)
    }
  }, [sortedBots, selectedBotId])

  const activeBot = React.useMemo(
    () => sidebarBots.find((b) => b.id === selectedBotId) ?? null,
    [sidebarBots, selectedBotId]
  )

  const [sideChatOpen, setSideChatOpen] = React.useState(false)
  const [sideChatFocusSignal, setSideChatFocusSignal] = React.useState(0)

  const openFilesSheet = React.useCallback(() => {
    if (filesSheetOpen) {
      setFilesSheetOpen(false)
      return
    }
    if (createOpen) {
      if (createDirty) {
        setCreateDiscardAction({ type: "openFiles" })
        return
      }
      setCreateDiscardAction(null)
      setCreateOpen(false)
    }
    setBrowserOpen(false)
    setSideChatOpen(false)
    setFilesInitialTarget(null)
    setFilesSheetOpen(true)
  }, [filesSheetOpen, createOpen, createDirty])

  const openBrowserPanel = React.useCallback(() => {
    setFilesSheetOpen(false)
    setSideChatOpen(false)
    if (createOpen) {
      if (createDirty) {
        setCreateDiscardAction({ type: "openBrowser" })
        return
      }
      setCreateDiscardAction(null)
      setCreateOpen(false)
    }
    setBrowserOpen(true)
  }, [createOpen, createDirty])

  const toggleSideChat = React.useCallback(() => {
    setSideChatOpen((prev) => {
      const next = !prev
      if (next) {
        setFilesSheetOpen(false)
        setBrowserOpen(false)
        setCreateOpen(false)
      }
      return next
    })
  }, [])

  React.useEffect(() => {
    if (filesSheetOpen || createOpen || browserOpen) {
      setSideChatOpen(false)
    }
  }, [filesSheetOpen, createOpen, browserOpen])

  React.useEffect(() => {
    if (!active || !activeBot) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key === "/") {
        event.preventDefault()
        toggleSideChat()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [active, activeBot, toggleSideChat])

  React.useEffect(() => {
    if (filesSheetOpen || createOpen) {
      setBrowserOpen(false)
    }
  }, [filesSheetOpen, createOpen])
  const recentBotWorkspaces = React.useMemo(() => {
    const seen = new Set<string>()
    const items: string[] = []
    for (const bot of sortedBots) {
      const trimmed = bot.workspacePath?.trim()
      if (!trimmed) continue
      const key = trimmed.replace(/\/+$/, "") || trimmed
      if (seen.has(key)) continue
      seen.add(key)
      items.push(trimmed)
      if (items.length >= 6) break
    }
    return items
  }, [sortedBots])
  const settingsDirtyCount = React.useMemo(() => {
    if (!activeBot) return 0
    let count = 0
    if (JSON.stringify(policy) !== JSON.stringify(policyDraft(activeBot.groupDispatchPolicy))) count += 1
    if (editName.trim() !== activeBot.name.trim()) count += 1
    if (editDesc.trim() !== (activeBot.description || "").trim()) count += 1
    if (editWorkspace.trim() !== (activeBot.workspacePath || "").trim()) count += 1
    if (editEnabled !== activeBot.enabled) count += 1
    if (
      JSON.stringify(normalizeTaskBotTagsLenient(editTags)) !==
      JSON.stringify(normalizeTaskBotTagsLenient(activeBot.tags))
    ) {
      count += 1
    }
    if (editPermissionMode !== normalizeTaskBotPermissionMode(activeBot.permissionMode)) {
      count += 1
    }
    if (
      editModelVal.provider !== activeBot.provider ||
      (editModelVal.providerConfigId || "") !== (activeBot.providerConfigId || "") ||
      (editModelVal.model || "") !== (activeBot.model || "") ||
      (editModelVal.reasoningEffort || "") !== (activeBot.reasoningEffort || "")
    ) {
      count += 1
    }
    return count
  }, [activeBot, policy, editName, editDesc, editWorkspace, editEnabled, editTags, editPermissionMode, editModelVal])
  const isSettingsDirty = settingsDirtyCount > 0

  function handleResetConfig() {
    if (!activeBot) return
    setPolicy(policyDraft(activeBot.groupDispatchPolicy))
    setEditName(activeBot.name)
    setEditDesc(activeBot.description || "")
    setEditWorkspace(activeBot.workspacePath || "")
    setEditEnabled(activeBot.enabled)
    setEditTags(normalizeTaskBotTagsLenient(activeBot.tags))
    setEditPermissionMode(normalizeTaskBotPermissionMode(activeBot.permissionMode))
    setEditModelVal({
      provider: activeBot.provider,
      providerConfigId: activeBot.providerConfigId,
      model: activeBot.model || "",
      reasoningEffort: activeBot.reasoningEffort || "",
    })
  }

  function handleJumpToAppearance() {
    setAppearanceOpen(true)
    window.requestAnimationFrame(() => {
      appearanceSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
    })
  }
  const { plugins: userPlugins } = usePluginFileViewers()
  const userPluginsRef = React.useRef(userPlugins)
  React.useEffect(() => {
    userPluginsRef.current = userPlugins
  }, [userPlugins])
  const [pluginViewerModal, setPluginViewerModal] = React.useState<{
    source: FileViewerSource
    viewerKey?: string
    mode: ViewerSurfaceMode
  } | null>(null)
  const activeBotIdRef = React.useRef("")
  const [quoteDrafts, setQuoteDrafts] = React.useState<MessageQuoteDraftMap>({})
  const [highlightedQuoteMessageId, setHighlightedQuoteMessageId] = React.useState<string | null>(
    null
  )
  const quoteHighlightTimerRef = React.useRef<number | null>(null)
  const activeBotQuote = activeBot
    ? getQuoteDraftForTarget(quoteDrafts, "taskbot", activeBot.id)
    : null

  React.useEffect(() => {
    return () => {
      if (quoteHighlightTimerRef.current !== null) {
        window.clearTimeout(quoteHighlightTimerRef.current)
      }
    }
  }, [])

  const handleJumpToTaskBotQuote = React.useCallback(
    (quote: MessageQuoteRef) => {
      const targetId = quote.messageId.trim()
      if (!targetId) return
      const targetEl = document.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(targetId)}"]`
      )
      if (!targetEl) {
        toast.add({
          title: "未找到原消息",
          description: "原消息可能不在当前已加载对话中",
        })
        return
      }
      targetEl.scrollIntoView({ behavior: "smooth", block: "center" })
      setHighlightedQuoteMessageId(targetId)
      if (quoteHighlightTimerRef.current !== null) {
        window.clearTimeout(quoteHighlightTimerRef.current)
      }
      quoteHighlightTimerRef.current = window.setTimeout(() => {
        setHighlightedQuoteMessageId((curr) => (curr === targetId ? null : curr))
      }, 1800)
    },
    [toast]
  )
  React.useLayoutEffect(() => {
    activeBotIdRef.current = activeBot?.id ?? ""
    return () => {
      activeBotIdRef.current = ""
    }
  }, [activeBot?.id])

  const openPluginViewerModal = React.useCallback(
    (source: FileViewerSource, req: FileOpenActionRequest) => {
      setPluginViewerModal({
        source,
        viewerKey: req.kind === "viewer" ? req.match.key : undefined,
        mode: req.kind === "viewer" ? "canvas" : "source",
      })
    },
    []
  )

  const createBotHrefSource = React.useCallback(
    (botId: string, href: string, label: string, context?: FileLinkContext): FileViewerSource => {
      const cleanPath = href
        .replace(/^file:\/\//i, "")
        .replace(/#L\d+(?:C\d+)?$/i, "")
        .replace(/:\d+(?::\d+)?$/, "")
      const fileName = cleanPath.split(/[/\\]/).pop() || label || href
      let resolvedPromise: ReturnType<typeof gatewayApi.resolveTaskBotFileLink> | null = null
      const ensureResolved = () => {
        if (!resolvedPromise) {
          resolvedPromise = gatewayApi.resolveTaskBotFileLink(botId, href, undefined, context?.messageId, context?.threadId)
        }
        return resolvedPromise
      }
      return {
        sourceKey: `bot-href:${botId}:${context?.threadId ?? ""}:${context?.messageId ?? ""}:${href}`,
        fileName,
        displayPath: cleanPath || label,
        sizeBytes: null,
        onLocateInSheet: () => {
          void ensureResolved()
            .then((resp) => {
              const file = resp.file
              if (!file) throw new Error("未定位到智能体目录内的对应文件")
              const dirRoute = classifyResolvedDirectoryTarget(file)
              if (dirRoute?.route === "local-files") {
                requestNavigateToLocalFiles({
                  rootPath: dirRoute.rootPath,
                  relativePath: dirRoute.relativePath,
                  displayName: dirRoute.displayName,
                  returnHash: window.location.hash || "#taskbots",
                  returnLabel: "返回智能体",
                })
                return
              }
              if (file.scope === "external" && file.rootPath) {
                requestNavigateToLocalFiles({
                  rootPath: file.rootPath,
                  relativePath: file.relativePath.includes("/")
                    ? file.relativePath.slice(0, file.relativePath.lastIndexOf("/"))
                    : "",
                  displayName: file.displayName,
                  returnHash: window.location.hash || "#taskbots",
                  returnLabel: "返回智能体",
                })
                return
              }
              setFilesInitialTarget({
                scope: file.scope === "external" ? "workspace" : file.scope,
                path: file.relativePath,
                displayName: file.displayName,
                previewKind: file.previewKind,
                size: file.size,
                modifiedAt: file.modifiedAt,
                entryType: file.entryType,
              })
              setFilesSheetOpen(true)
            })
            .catch((err) => {
              toast.add(formatFileAccessErrorToast(err, fileName))
            })
        },
        readContent: async (format, signal) => {
          const resp = await ensureResolved()
          const file = resp.file
          if (!file) throw new Error("未定位到智能体目录内的对应文件")
          if (file.accessMode === "referenced-readonly" && file.rootPath) {
            const wsSource = createWorkspaceFileSource({
              workspacePath: file.rootPath,
              relativePath: file.relativePath,
              fileName: file.displayName || fileName,
              sizeBytes: file.size,
            })
            return wsSource.readContent(format, signal)
          }
          const scope = file.scope === "external" ? "workspace" : file.scope
          if (format === "text") {
            return gatewayApi.readTaskBotFileContent(botId, scope, file.relativePath, signal)
          }
          const blob = await gatewayApi.downloadTaskBotFile(botId, scope, file.relativePath, {
            signal,
          })
          const buf = await blob.arrayBuffer()
          const bytes = new Uint8Array(buf)
          let binary = ""
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
          }
          return btoa(binary)
        },
        downloadOriginal: async () => {
          const resp = await ensureResolved()
          const file = resp.file
          if (!file) throw new Error("未定位到智能体目录内的对应文件")
          if (file.accessMode === "referenced-readonly" && file.rootPath) {
            const wsSource = createWorkspaceFileSource({
              workspacePath: file.rootPath,
              relativePath: file.relativePath,
              fileName: file.displayName || fileName,
              sizeBytes: file.size,
            })
            await wsSource.downloadOriginal()
            return
          }
          const scope = file.scope === "external" ? "workspace" : file.scope
          await triggerTaskBotFileDownload(
            botId,
            scope,
            file.relativePath,
            file.displayName || fileName
          )
        },
      }
    },
    []
  )

  const renderBotFileLink = React.useCallback(
    ({ href, label, button, context }: { context?: FileLinkContext; href: string; label: string; button: React.ReactElement }) => {
      const botId = activeBotIdRef.current
      if (!botId) return button
      const src = createBotHrefSource(botId, href, label, context)
      return (
        <FileContextMenu inline source={src} onOpen={(req) => openPluginViewerModal(src, req)}>
          {button}
        </FileContextMenu>
      )
    },
    [createBotHrefSource, openPluginViewerModal]
  )

  const { runAccess: runBotFileAccess, accessDialog: botFileAccessDialog } =
    useExternalFileAccess(active ? activeBot?.id : undefined)

  /** 拦截单个小助手对话与档案 Markdown 中的本地/file:// 文件链接：引用恒定，避免破坏 MarkdownContent 的 memo 缓存。 */
  const handleOpenBotFileLink = React.useCallback((href: string, label: string, context?: FileLinkContext) => {
    const botId = activeBotIdRef.current
    if (!botId) return
    const cleanPath = href
      .replace(/^file:\/\//i, "")
      .replace(/#L\d+(?:C\d+)?$/i, "")
      .replace(/:\d+(?::\d+)?$/, "")
    const displayFileName = label || cleanPath.split(/[/\\]/).pop() || "文件"

    runBotFileAccess({
      fileName: displayFileName,
      resolve: (signal) => gatewayApi.resolveTaskBotFileLink(botId, href, signal, context?.messageId, context?.threadId),
      onResolved: async (resp) => {
        if (activeBotIdRef.current !== botId) return
        const file = resp.file
        if (!file) throw new Error("未定位到智能体目录内的对应文件")

        const dirRoute = classifyResolvedDirectoryTarget(file)
        if (dirRoute) {
          if (dirRoute.route === "local-files") {
            requestNavigateToLocalFiles({
              rootPath: dirRoute.rootPath,
              relativePath: dirRoute.relativePath,
              displayName: dirRoute.displayName,
              returnHash: window.location.hash || "#taskbots",
              returnLabel: "返回智能体",
            })
            return
          }
          const scope = dirRoute.scope === "home" ? "home" : "workspace"
          setFilesInitialTarget({
            scope,
            path: dirRoute.relativePath,
            displayName: dirRoute.displayName,
            entryType: "directory",
          })
          setFilesSheetOpen(true)
          return
        }

        const resolvedName = file.displayName || file.relativePath || href
        if (
          onOpenOfficeFilePreviewRef.current &&
          file.scope !== "external" &&
          isOfficeTaskBotPreviewable(resolvedName)
        ) {
          onOpenOfficeFilePreviewRef.current({
            botId,
            scope: file.scope,
            relativePath: file.relativePath,
            displayName: file.displayName || label || resolvedName,
            sizeBytes: file.size,
          })
          return
        }
        const matched = matchFileViewers(resolvedName, userPluginsRef.current)
        const preferred = resolvePreferredViewer(resolvedName, matched.enabledMatches)

        // 跨目录已授权/内置只读文件直接走 /filesystem/download & /read 只读预览或下载
        if (file.accessMode === "referenced-readonly" && file.rootPath) {
          const wsSource: FileViewerSource = {
            ...createWorkspaceFileSource({
              workspacePath: file.rootPath,
              relativePath: file.relativePath,
              fileName: resolvedName,
              sizeBytes: file.size,
            }),
            accessMode: "referenced-readonly",
            allowWorkspaceWriteback: false,
          }
          if (file.previewKind === "binary" && !preferred) {
            await wsSource.downloadOriginal()
            toast.add({ title: `已开始下载「${resolvedName}」`, type: "success" })
            return
          }
          setPluginViewerModal({
            source: wsSource,
            viewerKey: preferred?.key,
            mode: preferred ? "canvas" : "source",
          })
          return
        }

        if (preferred) {
          const src = createBotHrefSource(botId, href, label, context)
          setPluginViewerModal({
            source: src,
            viewerKey: preferred.key,
            mode: "canvas",
          })
          return
        }
        const ownedScope = file.scope === "external" ? "workspace" : file.scope
        if (file.previewKind === "binary") {
          await triggerTaskBotFileDownload(
            botId,
            ownedScope,
            file.relativePath,
            file.displayName || label
          )
          toast.add({
            title: `已开始下载「${file.displayName || label}」`,
            type: "success",
          })
          return
        }
        setFilesInitialTarget({
          scope: ownedScope,
          path: file.relativePath,
          displayName: file.displayName,
          previewKind: file.previewKind,
          size: file.size,
          modifiedAt: file.modifiedAt,
        })
        setFilesSheetOpen(true)
      },
    })
  }, [createBotHrefSource, runBotFileAccess])

  // 置顶和消息刷新都会替换对象，仅配置值变动才重填编辑草稿。
  const policyKey = JSON.stringify(policyDraft(activeBot?.groupDispatchPolicy))
  const settingsTagsKey = JSON.stringify(activeBot?.tags ?? [])
  const syncSettings = React.useEffectEvent(() => {
    if (!activeBot) return
    setPolicy(policyDraft(activeBot.groupDispatchPolicy))
    setEditName(activeBot.name)
    setEditDesc(activeBot.description || "")
    setEditWorkspace(activeBot.workspacePath || "")
    setEditEnabled(activeBot.enabled)
    setEditTags(normalizeTaskBotTagsLenient(activeBot.tags))
    setEditPermissionMode(normalizeTaskBotPermissionMode(activeBot.permissionMode))
  })
  React.useEffect(() => {
    syncSettings()
  }, [activeBot?.id, activeBot?.name, activeBot?.description, activeBot?.workspacePath,
    activeBot?.enabled, policyKey, settingsTagsKey, activeBot?.permissionMode])

  // 列表刷新会替换整个对象，只有模型字段或智能体变化时才同步配置草稿与同步生效引用。
  const { id: botId, provider, providerConfigId, model, reasoningEffort } = activeBot ?? {}
  React.useLayoutEffect(() => {
    if (!botId || !provider) {
      effectiveModelRef.current = null
      return
    }
    const nextValue = toTaskBotModelPickerValue({
      provider,
      providerConfigId,
      model,
      reasoningEffort,
    })
    setEditModelVal(nextValue)
    if (!pendingModelRef.current || pendingModelRef.current.botId !== botId) {
      effectiveModelRef.current = { botId, value: nextValue }
    }
  }, [botId, provider, providerConfigId, model, reasoningEffort])

  const filesEpoch = useRequestEpoch()
  const projectSwitchEpoch = useRequestEpoch()
  const [deleteBotConfirmOpen, setDeleteBotConfirmOpen] = React.useState(false)
  const [deletingBot, setDeletingBot] = React.useState(false)
  const [projectPickerOpen, setProjectPickerOpen] = React.useState(false)
  const [projectCacheVersion, setProjectCacheVersion] = React.useState(0)
  const [knownProjectsCount, setKnownProjectsCount] = React.useState<number | null>(null)
  const [switchingProject, setSwitchingProject] = React.useState(false)
  const [projectSwitchError, setProjectSwitchError] = React.useState<string | null>(null)
  const [pendingProjectSwitch, setPendingProjectSwitch] = React.useState<
    | { kind: "bind"; project: TaskBotChatProjectOption; forceInterrupt?: boolean }
    | { kind: "clear"; forceInterrupt?: boolean }
    | null
  >(null)
  const invalidProjectAlertRef = React.useRef<HTMLDivElement | null>(null)
  const {
    chatData, chatLoadedBotId, messages, loadingChat, loadChat, patchChatThread, patchGroupDispatchProposal, hasMoreMessages,
    loadingOlderMessages, loadedOlderMessages, olderLoadError, handleLoadOlderMessages,
    processes, chatViewportRef, chatOlderSentinelRef, requestScrollToBottom,
  } = useTaskBotChatWindow(selectedBotId, active, subTab === "chat")
  const [dispatchTarget, setDispatchTarget] =
    React.useState<(TaskBotGroupDispatchDialogTarget & { savedDraft?: TaskBotGroupDispatchDraft }) | null>(null)
  const [dispatchGroups, handleGroupsLoaded] = React.useState<BotGroupDispatchTargetSummary[]>()
  const [loadDispatchGroups] = React.useState(createDispatchGroupsLoader)
  React.useEffect(() => {
    if (!active || subTab !== "chat" || !activeBot?.id || dispatchGroups) return
    let disposed = false
    void loadDispatchGroups(activeBot.id).then((items) => {
      if (!disposed) handleGroupsLoaded(items)
    }, () => {
      // 预热失败由用户打开浮窗时重新请求。
    })
    return () => { disposed = true }
  }, [active, subTab, activeBot?.id, dispatchGroups, loadDispatchGroups])
  const seenDispatchProposalIdsRef = React.useRef<Set<string>>(new Set())
  const autoPopupBaselineBotRef = React.useRef<string>("")
  const composerAnchorRef = React.useRef<HTMLDivElement | null>(null)
  const dispatchDraftsRef = React.useRef<Map<string, TaskBotGroupDispatchDraft>>(new Map())
  const saveDispatchDraft = React.useCallback((key: string, draft: TaskBotGroupDispatchDraft) => {
    dispatchDraftsRef.current.set(key, draft)
  }, [])
  const clearDispatchDraft = React.useCallback((key: string) => {
    dispatchDraftsRef.current.delete(key)
  }, [])
  const handleDispatchOpenChange = React.useCallback((open: boolean) => {
    if (!open) setDispatchTarget(null)
  }, [])
  const openDispatchPickerForProposal = React.useCallback(
    (
      anchorEl: HTMLElement | null,
      messageId: string,
      proposal: TaskBotGroupDispatchProposal,
      messageAttachments?: readonly TaskBotAttachment[],
      triggerSource: "auto" | "manual" = "manual"
    ) => {
      setDispatchTarget({
        draftKey: proposal.id,
        savedDraft: dispatchDraftsRef.current.get(proposal.id),
        triggerSource,
        anchorEl,
        proposalId: proposal.id,
        proposal,
        recommendedGroupId: proposal.groupId,
        candidateGroupIds: proposal.candidateGroupIds,
        initialMentions: proposal.mentions,
        messageId,
        content: proposal.content,
        attachments: messageAttachments ? [...messageAttachments] : undefined,
        proposalAttachments: proposal.attachments,
      })
    },
    []
  )
  React.useEffect(() => {
    setDispatchTarget(null)
    autoPopupBaselineBotRef.current = ""
    dispatchDraftsRef.current.clear()
  }, [activeBot?.id])
  React.useEffect(() => {
    const botId = activeBot?.id
    if (!active || subTab !== "chat" || !botId || chatLoadedBotId !== botId) return
    if (autoPopupBaselineBotRef.current !== botId) {
      for (const msg of messages) {
        if (!Array.isArray(msg.groupDispatches)) continue
        for (const item of msg.groupDispatches) {
          seenDispatchProposalIdsRef.current.add(item.id)
        }
      }
      autoPopupBaselineBotRef.current = botId
      return
    }
    let newestPending: {
      messageId: string
      proposal: TaskBotGroupDispatchProposal
      attachments?: TaskBotAttachment[]
    } | null = null
    for (const msg of messages) {
      if (msg.role !== "assistant" || !Array.isArray(msg.groupDispatches)) continue
      for (const item of msg.groupDispatches) {
        if (seenDispatchProposalIdsRef.current.has(item.id)) continue
        seenDispatchProposalIdsRef.current.add(item.id)
        if (item.status === "pending") {
          newestPending = {
            messageId: msg.id,
            proposal: item,
            attachments: msg.attachments,
          }
        }
      }
    }
    if (newestPending && !dispatchTarget) {
      openDispatchPickerForProposal(
        composerAnchorRef.current,
        newestPending.messageId,
        newestPending.proposal,
        newestPending.attachments,
        "auto"
      )
    }
  }, [
    active,
    subTab,
    activeBot?.id,
    chatLoadedBotId,
    messages,
    dispatchTarget,
    openDispatchPickerForProposal,
  ])
  const handleProposalUpdated = React.useCallback(
    (messageId: string, updated: TaskBotGroupDispatchProposal) => {
      const botId = activeBotIdRef.current
      if (!botId) return
      if (updated.status !== "pending") {
        dispatchDraftsRef.current.delete(updated.id)
      }
      patchGroupDispatchProposal(botId, messageId, updated)
    },
    [patchGroupDispatchProposal]
  )
  const handleJumpToDispatchGroup = React.useCallback(
    (groupId: string) => {
      if (!groupId) return
      void onRefreshGroups?.({ silent: true })
      onOpenNewBotGroup?.(groupId, [])
    },
    [onOpenNewBotGroup, onRefreshGroups]
  )
  const activeBotChatThread = chatData?.thread
  const effectiveMemoryProject: TaskBotEffectiveMemoryProject | undefined = React.useMemo(() => {
    const thread = activeBotChatThread
    if (!thread) return undefined
    if (thread.effectiveMemoryProject) return thread.effectiveMemoryProject
    if (thread.boundProjectId === null) {
      return { projectId: null, name: null, source: "none", status: "none" }
    }
    if (typeof thread.boundProjectId === "string" && thread.boundProjectId.trim()) {
      return {
        projectId: thread.boundProjectId,
        name: thread.boundProjectId,
        source: "thread_binding",
        status: "active",
      }
    }
    return { projectId: null, name: null, source: "none", status: "none" }
  }, [activeBotChatThread])
  const effectiveProjectId =
    effectiveMemoryProject?.status === "active"
      ? (effectiveMemoryProject.projectId ?? undefined)
      : undefined
  const isProjectBindingInvalid = effectiveMemoryProject?.status === "invalid"

  const sideChatScope = React.useMemo<SideChatScope | null>(
    () =>
      activeBot
        ? {
            scopeType: "taskbot",
            scopeId: activeBot.id,
            threadId: "primary",
          }
        : null,
    [activeBot]
  )
  const sideChatBoundProjectId = React.useMemo<string | null | undefined>(() => {
    if (!activeBotChatThread) return undefined
    if (effectiveMemoryProject?.status === "active") {
      return effectiveMemoryProject.projectId ?? null
    }
    return null
  }, [activeBotChatThread, effectiveMemoryProject])
  const sideChatModelPref = useSideChatModelPreference()
  const sideChat = useSideChat({
    active: active && Boolean(activeBot),
    open: sideChatOpen,
    scope: sideChatScope,
    contextEpoch: activeBotChatThread?.contextEpoch,
    boundProjectId: sideChatBoundProjectId,
    modelPreference: sideChatModelPref.preference,
  })
  const handleInsertIntoMainComposer = React.useCallback(
    (text: string) => {
      setDraft((prev) => formatCarryOverDraft(prev, text, { scopeType: "taskbot" }))
      window.requestAnimationFrame(() => {
        composerTextareaRef.current?.focus()
      })
    },
    [setDraft]
  )
  const openSideChatWithFocus = React.useCallback(() => {
    setFilesSheetOpen(false)
    setBrowserOpen(false)
    setCreateOpen(false)
    setSideChatOpen(true)
    setSideChatFocusSignal((n) => n + 1)
  }, [])

  const computerUse = useComputerUseWorkspace({
    active: active && Boolean(activeBot),
    open: browserOpen,
    canAutoExpand: !createOpen && !filesSheetOpen,
    onRequestOpen: openBrowserPanel,
    taskBotId: activeBot?.id,
    threadId: activeBotChatThread?.id,
    initialSessionId: activeBotChatThread?.computerUseSessionId,
    initialSnapshot: activeBotChatThread?.computerUse ?? null,
  })

  // 切换左侧智能体时等待目标会话加载完成；若无活跃浏览器任务则自动收起侧栏，切页内子 Tab 保持展开。
  const prevBrowserBotIdRef = React.useRef<string>("")
  const pendingBotSwitchCheckRef = React.useRef<string>("")
  React.useEffect(() => {
    const prevId = prevBrowserBotIdRef.current
    prevBrowserBotIdRef.current = selectedBotId
    if (prevId && prevId !== selectedBotId) {
      pendingBotSwitchCheckRef.current = selectedBotId
    }
  }, [selectedBotId])
  React.useEffect(() => {
    if (
      !pendingBotSwitchCheckRef.current ||
      chatLoadedBotId !== pendingBotSwitchCheckRef.current
    ) {
      return
    }
    pendingBotSwitchCheckRef.current = ""
    if (browserOpen && !computerUse.hasActiveTask) {
      setBrowserOpen(false)
    }
  }, [chatLoadedBotId, browserOpen, computerUse.hasActiveTask])

  const loadFiles = React.useCallback(
    async (botId: string) => {
      const req = filesEpoch.begin()
      try {
        const resp = await gatewayApi.getTaskBotFiles(botId, req.signal)
        if (!req.isCurrent()) return
        if (resp.files) {
          setBrainFiles({
            identity: resp.files.identity || "",
            soul: resp.files.soul || "",
            memory: resp.files.memory || "",
            heartbeat: resp.files.heartbeat || "",
          })
        }
      } catch (err) {
        if (isAbortError(err)) return
        // 忽略单次文件拉取失败
      }
    },
    [filesEpoch]
  )

  React.useEffect(() => {
    projectSwitchEpoch.cancel()
    setDeliveryReceipt(null)
    setInterrupting(false)
    setPlanExpanded(false)
    setProjectPickerOpen(false)
    setKnownProjectsCount(null)
    setPendingProjectSwitch(null)
    setProjectSwitchError(null)
    setSwitchingProject(false)
    prevWaitingApprovalRef.current = false
    setPendingFiles([])
    setPreviewImage(null)
    if (!selectedBotId) {
      filesEpoch.cancel()
      return
    }
    loadFiles(selectedBotId)
  }, [selectedBotId, loadFiles, filesEpoch, projectSwitchEpoch])

  function appendFiles(fileList: FileList | File[]) {
    const result = appendSessionPendingFiles(pendingFiles, fileList)
    if (result.oversizedCount > 0) {
      toast.add({ title: "部分附件超过 20 MB，已跳过", type: "error" })
    }
    if (result.capacityFull) {
      toast.add({ title: `每条消息最多添加 ${MAX_SESSION_ATTACHMENTS} 个附件`, type: "info" })
      return
    }
    if (result.truncatedCount > 0) {
      toast.add({ title: `每条消息最多添加 ${MAX_SESSION_ATTACHMENTS} 个附件，超出部分已忽略`, type: "info" })
    }
    if (result.addedCount > 0) {
      setPendingFiles(result.nextFiles)
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const files = extractClipboardFiles(e.clipboardData)
    if (files.length === 0) return
    if (shouldPreventDefaultOnFilePaste(e.clipboardData, files)) {
      e.preventDefault()
    }
    appendFiles(files)
  }

  async function handleSend(options?: { interrupt?: boolean }) {
    if (!activeBot || (!draft.trim() && pendingFiles.length === 0 && !pendingQuote) || sending || interrupting) return
    sendFeedback.triggerSendFeedback()
    const rawDraft = draft.trim()
    const activeQuote = pendingQuote
    const text = activeQuote
      ? `【引用汇报：《${activeQuote.title}》】\n${activeQuote.content.slice(0, 1800)}\n\n${rawDraft}`
      : rawDraft
    const rememberMatch = text.match(/^\/remember(?:\s+([\s\S]+))?$/i)
    if (rememberMatch && pendingFiles.length === 0) {
      setDraft("")
      setRememberTarget({ rawText: (rememberMatch[1] || "").trim() })
      return
    }
    const forgetMatch = text.match(/^\/forget\s+([\s\S]+)$/i)
    if (forgetMatch && pendingFiles.length === 0) {
      const q = forgetMatch[1]!.trim()
      if (q) {
        setDraft("")
        setForgetQuery(q)
        return
      }
    }
    if (isProjectBindingInvalid) {
      invalidProjectAlertRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
      toast.add({
        title: "请先重新选择项目或切回无项目模式",
        type: "warning",
      })
      return
    }
    const filesToSend = pendingFiles.slice()
    const forceInterrupt = options?.interrupt === true
    setDraft("")
    setPendingQuote(null)
    const activeQuoteForSend =
      getQuoteDraftForTarget(quoteDrafts, "taskbot", activeBot.id) ?? undefined
    if (activeQuoteForSend) {
      setQuoteDrafts((prev) => clearQuoteDraftForTarget(prev, "taskbot", activeBot.id))
    }
    setPendingFiles([])
    setPreviewImage((prev) => (prev?.pendingFile ? null : prev))
    setSending(true)
    if (forceInterrupt) setInterrupting(true)
    setSendingBotId(activeBot.id)
    setJustSentAt(Date.now())
    requestScrollToBottom()
    try {
      const uploaded =
        filesToSend.length > 0
          ? await gatewayApi.uploadTaskBotAttachments(activeBot.id, filesToSend)
          : []
      if (forceInterrupt) {
        await gatewayApi.interruptTaskBotChat(activeBot.id)
      }
      const syncedSelection =
        effectiveModelRef.current?.botId === activeBot.id
          ? effectiveModelRef.current.value
          : null
      const sendRuntime = resolveTaskBotSendRuntime(syncedSelection, activeBot)
      const resp = await gatewayApi.sendTaskBotChat(
        activeBot.id,
        text,
        sendRuntime,
        uploaded,
        activeQuoteForSend ? { quote: activeQuoteForSend } : undefined
      )
      if (activeBotIdRef.current !== activeBot.id) return
      const hasPendingApproval =
        chatData?.thread?.status === "waiting_approval" ||
        Boolean(chatData?.thread?.pendingApproval) ||
        (chatData?.activeTasks ?? []).some((t) => t.status === "waiting_approval")
      const receipt = resolveTaskBotDeliveryReceipt(resp, {
        threadStatus: forceInterrupt ? "idle" : chatData?.thread?.status,
        hasPendingApproval: forceInterrupt ? false : hasPendingApproval,
      })
      setDeliveryReceipt(receipt)
      await loadChat(activeBot.id, true)
    } catch (err) {
      if (activeBotIdRef.current !== activeBot.id) return
      // 发送失败或触发队列上限时完整保留用户输入草稿与待发附件，不清空输入框。
      setDraft(text)
      setPendingFiles(filesToSend)
      if (activeQuoteForSend) {
        setQuoteDrafts((prev) =>
          setQuoteDraftForTarget(prev, "taskbot", activeBot.id, activeQuoteForSend)
        )
      }
      if (isTaskBotQueueFullError(err)) {
        toast.add({
          title: "排队已满，请稍候再试",
          description: err instanceof Error && err.message.trim() ? err.message : undefined,
          type: "error",
        })
      } else {
        toast.add({
          title: "发送失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          type: "error",
        })
      }
    } finally {
      setSending(false)
      if (forceInterrupt) setInterrupting(false)
      setSendingBotId("")
    }
  }

  async function handleInterrupt() {
    if (!activeBot || interrupting) return
    const hadAutomationOrTask =
      automationRunning ||
      (chatData?.activeTasks ?? []).some(
        (task) => task.status === "running" || task.status === "waiting_approval"
      )
    setInterrupting(true)
    try {
      const resp = await gatewayApi.interruptTaskBotChat(activeBot.id)
      setDeliveryReceipt(null)
      toast.add({
        title: resolveTaskBotInterruptNotice(resp, hadAutomationOrTask),
        type: "success",
      })
      await Promise.all([loadChat(activeBot.id, true), onRefreshBots()])
    } catch (err) {
      toast.add({
        title: "停止失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setInterrupting(false)
    }
  }

  async function handleTaskAction(taskId: string, action: "confirm" | "revise") {
    if (!activeBot) return
    try {
      await gatewayApi.confirmTaskBotTask(activeBot.id, taskId, action)
      toast.add({
        title: action === "confirm" ? "已确认执行方案" : "已退回修改方案",
        type: "success",
      })
      await Promise.all([loadChat(activeBot.id, true), onRefreshBots()])
    } catch (err) {
      toast.add({
        title: "操作失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    }
  }

  async function handleReplayPendingTaskWebhook(taskId: string) {
    if (!activeBot || replayingTaskId) return
    setReplayingTaskId(taskId)
    try {
      const resp = await gatewayApi.replayTaskBotWebhook(activeBot.id, taskId)
      toast.add({
        title: resp.ok ? "Webhook 已重放" : "Webhook 重放失败",
        description:
          resp.delivery.errorMessage ||
          `${resp.delivery.statusCode ? `HTTP ${resp.delivery.statusCode} · ` : ""}${resp.delivery.durationMs} ms`,
        type: resp.ok ? "success" : "error",
      })
    } catch (err) {
      toast.add({
        title: "重放 Webhook 失败",
        description: err instanceof Error ? err.message : "请确认已配置回调地址",
        type: "error",
      })
    } finally {
      setReplayingTaskId(null)
    }
  }

  const handleResolveBotApproval = React.useCallback(
    async (
      botId: string,
      target:
        | { kind: "chat"; approvalId: string }
        | { kind: "task"; taskId: string; approvalId: string },
      decision: "approved" | "rejected"
    ) => {
      try {
        if (target.kind === "chat") {
          await gatewayApi.resolveTaskBotChatApproval(botId, target.approvalId, decision)
        } else {
          await gatewayApi.resolveTaskBotTaskApproval(
            botId,
            target.taskId,
            target.approvalId,
            decision
          )
        }
        toast.add({
          title: decision === "rejected" ? "已拒绝该操作" : "已允许，智能体继续执行中",
          type: "success",
        })
        await Promise.all([loadChat(botId, true), onRefreshBots()])
      } catch (err) {
        toast.add({
          title: "审批提交失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          type: "error",
        })
      }
    },
    [loadChat, onRefreshBots]
  )

  async function handleSaveBrain() {
    if (!activeBot || savingBrain) return
    setSavingBrain(true)
    try {
      await gatewayApi.saveTaskBotFiles(activeBot.id, {
        [activeBrainFile]: brainFiles[activeBrainFile],
      })
      toast.add({ title: "档案已保存", type: "success" })
    } catch (err) {
      toast.add({
        title: "保存失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setSavingBrain(false)
    }
  }

  async function handleAvatarUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file || !activeBot) return
    setUploadingAvatar(true)
    try {
      const isVideo =
        file.type === "video/mp4" ||
        file.type === "video/webm" ||
        /\.(mp4|webm)$/i.test(file.name)
      const [dataBase64, posterBase64] = await Promise.all([
        fileToDataUrl(file),
        isVideo ? captureVideoPoster(file) : Promise.resolve(undefined),
      ])
      const uploaded = await gatewayApi.uploadAvatarMedia({
        dataBase64,
        ...(posterBase64 ? { posterBase64 } : {}),
      })
      seedAvatarBlobUrl(uploaded.mediaUrl, file)
      await gatewayApi.updateTaskBot(activeBot.id, {
        avatar: {
          ...activeBot.avatar,
          mediaUrl: uploaded.mediaUrl,
          mediaKind: uploaded.mediaKind,
          posterUrl: uploaded.posterUrl ?? null,
        },
      })
      await onRefreshBots()
      toast.add({
        title: uploaded.mediaKind === "video" ? "动态视频头像已上传并生效" : "自定义头像已上传并生效",
        type: "success",
      })
    } catch (err) {
      toast.add({
        title: "上传头像失败",
        description: err instanceof Error ? err.message : "请检查文件格式与大小",
        type: "error",
      })
    } finally {
      setUploadingAvatar(false)
    }
  }

  async function handleSelectPresetAvatar(preset: TaskBotPresetAvatar) {
    if (!activeBot || applyingPresetId) return
    if (activeBot.avatar?.mediaUrl === preset.mediaUrl) return
    setApplyingPresetId(preset.id)
    try {
      await gatewayApi.updateTaskBot(activeBot.id, {
        avatar: {
          ...activeBot.avatar,
          mascot: preset.mascot,
          accessory: preset.accessory,
          palette: preset.palette,
          mediaUrl: preset.mediaUrl,
          mediaKind: "image",
          posterUrl: null,
        },
      })
      await onRefreshBots()
      toast.add({ title: `已切换为「${preset.name}」拟人头像`, type: "success" })
    } catch (err) {
      toast.add({
        title: "应用内置头像失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setApplyingPresetId("")
    }
  }

  async function handleClearCustomAvatar() {
    if (!activeBot) return
    try {
      await gatewayApi.updateTaskBot(activeBot.id, {
        avatar: {
          ...activeBot.avatar,
          mediaUrl: null,
          mediaKind: null,
          posterUrl: null,
        },
      })
      await onRefreshBots()
      toast.add({ title: "已恢复默认头像", type: "success" })
    } catch (err) {
      toast.add({
        title: "恢复默认头像失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    }
  }

  async function applyQuickModelChange(next: ModelPickerValue, detachFromModelGroup = false) {
    if (!activeBot || pendingModel || pendingModelRef.current || savingConfig) return
    const targetBotId = activeBot.id
    const prevEffective =
      effectiveModelRef.current?.botId === targetBotId
        ? effectiveModelRef.current
        : { botId: targetBotId, value: toTaskBotModelPickerValue(activeBot) }
    const nextPending = { botId: targetBotId, value: next }
    pendingModelRef.current = nextPending
    effectiveModelRef.current = nextPending
    setPendingModel(nextPending)
    try {
      const { bot } = await gatewayApi.updateTaskBot(targetBotId, {
        provider: next.provider,
        providerConfigId: next.providerConfigId || null,
        model: next.model || null,
        reasoningEffort: next.reasoningEffort || null,
        ...(detachFromModelGroup
          ? {
              detachFromModelGroup: true,
              expectedModelGroupId: activeBot.modelGroupId,
              expectedModelGroupRevision: activeBot.modelGroupRevision,
            }
          : {}),
      })
      const confirmedValue = toTaskBotModelPickerValue(bot)
      if (effectiveModelRef.current?.botId === bot.id) effectiveModelRef.current = { botId: bot.id, value: confirmedValue }
      if (activeBotIdRef.current === bot.id) setEditModelVal(confirmedValue)
      await onRefreshBots()
      setDismissedModelNoticeByBot((prev) => {
        if (!prev[bot.id]) return prev
        const nextMap = { ...prev }
        delete nextMap[bot.id]
        return nextMap
      })
      toast.add({
        title: t(
          formatModelSavedToastTitle({
            scope: "taskbot",
            pendingNewSession: bot.modelPendingNewSession === true,
            defaultTitle: "智能体模型已切换",
          })
        ),
        type: "success",
      })
    } catch (err) {
      if (effectiveModelRef.current?.botId === targetBotId) effectiveModelRef.current = prevEffective
      if (err instanceof GatewayApiError && err.status === 409) {
        void defaultModelGroupStore.fetchGroups(true)
        await onRefreshBots()
        toast.add({
          title: t("分组配置已被其他操作更新"),
          description: t("已为你刷新最新配置，请重新确认后再操作"),
          type: "error",
        })
      } else {
        toast.add({ title: "切换模型失败", description: err instanceof Error ? err.message : "请稍后重试", type: "error" })
      }
    } finally {
      pendingModelRef.current = null
      setPendingModel(null)
    }
  }

  function handleQuickModelChange(next: ModelPickerValue) {
    if (!activeBot) return
    const current = toTaskBotModelPickerValue(activeBot)
    if (!taskBotModelConfigEqual(current, next) && activeBot.modelConfigSource === "group") {
      pendingDetachModelRef.current = { kind: "quick", value: next }
      setDetachModelConfirmOpen(true)
      return
    }
    void applyQuickModelChange(next)
  }

  function requestCloseCreateDrawer() {
    if (!createOpen) return
    if (createDirty) {
      setCreateDiscardAction({ type: "close" })
      return
    }
    setCreateDiscardAction(null)
    setCreateOpen(false)
  }

  function handleSelectBotWithGuard(botId: string) {
    if (botId === selectedBotId) {
      setMobileShowDetail(true)
      return
    }
    if (createOpen && createDirty) {
      setCreateDiscardAction({ type: "switchBot", botId })
      return
    }
    setCreateDiscardAction(null)
    setSelectedBotId(botId)
    setMobileShowDetail(true)
  }

  function handleConfirmCreateDiscard() {
    const action = createDiscardAction
    if (!action) return
    setCreateDiscardAction(null)
    setCreateDirty(false)
    setCreateOpen(false)
    if (action.type === "switchBot") {
      setSelectedBotId(action.botId)
      setMobileShowDetail(true)
    } else if (action.type === "openBrowser") {
      setFilesSheetOpen(false)
      setBrowserOpen(true)
    } else if (action.type === "openFiles") {
      setBrowserOpen(false)
      setFilesInitialTarget(null)
      setFilesSheetOpen(true)
    }
  }

  function handleDeleteBot() {
    if (!activeBot || deletingBot) return
    setDeleteBotConfirmOpen(true)
  }

  async function confirmDeleteBot() {
    if (!activeBot || deletingBot) return
    setDeletingBot(true)
    try {
      await gatewayApi.deleteTaskBot(activeBot.id)
      setDeleteBotConfirmOpen(false)
      setMobileShowDetail(false)
      toast.add({ title: "已删除智能体", type: "info" })
      await onRefreshBots()
    } catch (err) {
      toast.add({
        title: "删除失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setDeletingBot(false)
    }
  }

  async function saveTaskBotConfig(detachFromModelGroup = false, skipModelFields = false) {
    if (!activeBot || savingConfig || savingModel) return
    const currentModel = toTaskBotModelPickerValue(activeBot)
    const modelChanged = !taskBotModelConfigEqual(currentModel, editModelVal)
    const includeModel =
      !skipModelFields && (activeBot.modelConfigSource !== "group" || modelChanged || detachFromModelGroup)
    setSavingConfig(true)
    try {
      const { bot } = await gatewayApi.updateTaskBot(activeBot.id, {
        name: editName.trim(),
        ...(JSON.stringify(policy) !== JSON.stringify(policyDraft(activeBot.groupDispatchPolicy)) && { groupDispatchPolicy: policy }),
        description: editDesc.trim(),
        workspacePath: editWorkspace.trim() || null,
        enabled: editEnabled,
        tags: editTags.length > 0 ? editTags : null,
        permissionMode: editPermissionMode,
        ...(includeModel && {
          provider: editModelVal.provider || activeBot.provider,
          providerConfigId: editModelVal.providerConfigId || null,
          model: editModelVal.model || null,
          reasoningEffort: editModelVal.reasoningEffort || null,
        }),
        ...(detachFromModelGroup
          ? {
              detachFromModelGroup: true,
              expectedModelGroupId: activeBot.modelGroupId,
              expectedModelGroupRevision: activeBot.modelGroupRevision,
            }
          : {}),
      })
      const confirmedTags = normalizeTaskBotTagsLenient(bot.tags)
      confirmedTagsByBotRef.current.set(bot.id, confirmedTags)
      onPatchBotTags?.(bot.id, confirmedTags.length > 0 ? confirmedTags : undefined)
      if (activeBotIdRef.current === bot.id) {
        setEditTags(confirmedTags)
      }
      const confirmedValue = toTaskBotModelPickerValue(bot)
      effectiveModelRef.current = { botId: bot.id, value: confirmedValue }
      if (activeBotIdRef.current === bot.id) {
        setEditModelVal(confirmedValue)
      }
      await onRefreshBots()
      setProjectCacheVersion((v) => v + 1)
      if (modelChanged) {
        setDismissedModelNoticeByBot((prev) => {
          if (!prev[bot.id]) return prev
          const nextMap = { ...prev }
          delete nextMap[bot.id]
          return nextMap
        })
      }
      toast.add({
        title: t(
          formatModelSavedToastTitle({
            scope: "taskbot",
            pendingNewSession: modelChanged && bot.modelPendingNewSession === true,
            defaultTitle: "配置已保存",
          })
        ),
        type: "success",
      })
    } catch (err) {
      if (err instanceof GatewayApiError && err.status === 409) {
        void defaultModelGroupStore.fetchGroups(true)
        await onRefreshBots()
        toast.add({
          title: t("分组配置已被其他操作更新"),
          description: t("已为你刷新最新配置，请重新确认后再操作"),
          type: "error",
        })
      } else {
        toast.add({
          title: "保存配置失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          type: "error",
        })
      }
    } finally {
      setSavingConfig(false)
    }
  }

  function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault()
    if (!activeBot || savingConfig || savingModel) return
    const currentModel = toTaskBotModelPickerValue(activeBot)
    if (activeBot.modelConfigSource === "group" && !taskBotModelConfigEqual(currentModel, editModelVal)) {
      pendingDetachModelRef.current = { kind: "settings", value: editModelVal }
      setDetachModelConfirmOpen(true)
      return
    }
    void saveTaskBotConfig()
  }

  async function confirmDetachModel() {
    const pending = pendingDetachModelRef.current
    pendingDetachModelRef.current = null
    setDetachModelConfirmOpen(false)
    if (!pending) return
    if (pending.kind === "quick") {
      await applyQuickModelChange(pending.value, true)
    } else {
      await saveTaskBotConfig(true)
    }
  }

  /**
   * 单智能体改已分组模型的「应用到整组」出路：
   * 严格先执行分组 PATCH（带 expectedRevision），成功后才提交非模型字段更新；
   * 若遇 409 版本冲突则直接阻断并提示刷新，不执行第二步。
   */
  async function confirmApplyToWholeGroup() {
    const pending = pendingDetachModelRef.current
    if (!pending || !activeBot?.modelGroupId || applyingGroupFromBot) return
    setApplyingGroupFromBot(true)
    try {
      const next = pending.value
      const resp = await gatewayApi.updateTaskBotModelGroup(activeBot.modelGroupId, {
        expectedRevision: activeBot.modelGroupRevision,
        provider: next.provider || activeBot.provider,
        providerConfigId: next.providerConfigId || activeBot.providerConfigId,
        model: next.model ? next.model : null,
        reasoningEffort: next.reasoningEffort ? next.reasoningEffort : null,
      })
      defaultModelGroupStore.upsertSingleGroup(resp.group)
      pendingDetachModelRef.current = null
      setDetachModelConfirmOpen(false)
      const failedCount = resp.materializedFailedBotIds?.length ?? 0
      if (pending.kind === "settings") {
        // 组 PATCH 成功后仅保存非模型字段，防止覆盖组强跟随配置
        await saveTaskBotConfig(false, true)
        if (failedCount > 0) {
          toast.add({
            title: t("分组已切换，部分成员同步失败"),
            description: t(`${failedCount} 个成员同步失败，请稍后刷新核对`),
            type: "warning",
          })
        }
      } else {
        await onRefreshBots()
        toast.add({
          title: t(`已将「${resp.group.name}」整组切换`),
          description:
            failedCount > 0
              ? t(`${failedCount} 个成员同步失败，请稍后刷新核对`)
              : resp.deferredRunningBotIds.length > 0
                ? t(`${resp.deferredRunningBotIds.length} 个运行中，将在下一轮生效`)
                : undefined,
          type: failedCount > 0 ? "warning" : "success",
        })
      }
    } catch (err) {
      if (err instanceof GatewayApiError && err.status === 409) {
        void defaultModelGroupStore.fetchGroups(true)
        await onRefreshBots()
        toast.add({
          title: t("分组配置已被其他操作更新"),
          description: t("已为你刷新最新配置，请重新确认后再操作"),
          type: "error",
        })
      } else {
        toast.add({
          title: t("切换模型失败"),
          description: err instanceof Error ? err.message : t("请稍后重试"),
          type: "error",
        })
      }
    } finally {
      setApplyingGroupFromBot(false)
    }
  }

  async function handleQuickRunHeartbeat() {
    if (!activeBot || runningHeartbeatQuick) return
    setRunningHeartbeatQuick(true)
    try {
      const resp = await gatewayApi.runTaskBotHeartbeatNow(activeBot.id)
      toast.add({
        title: resp.run.status === "ok_silent" ? "巡检正常（已静默）" : "主动巡检已完成",
        description: resp.run.summary || resp.run.errorMessage,
        type: resp.run.status === "failed" ? "error" : "success",
      })
      await Promise.all([loadChat(activeBot.id, true), onRefreshBots()])
    } catch (err) {
      toast.add({
        title: "触发巡检失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setRunningHeartbeatQuick(false)
    }
  }

  const pendingTasks = (chatData?.activeTasks ?? []).filter(
    (t) => t.status === "awaiting_confirmation"
  )
  const waitingApprovals = React.useMemo((): ChatApprovalItem[] => {
    if (!activeBot || !chatData) return []
    const items: ChatApprovalItem[] = []
    const seenApprovalIds = new Set<string>()
    const thread = chatData.thread
    if (thread?.status === "waiting_approval") {
      const pending = thread.pendingApproval
      const isHumanBrowser = Boolean(
        pending &&
          (pending.requestMethod === "computer-use-human-input" ||
            pending.summary === "浏览器任务需要人工接管")
      )
      if (pending?.approvalId) seenApprovalIds.add(pending.approvalId)
      items.push({
        id: pending?.approvalId || `thread-${thread.id}`,
        actorName: activeBot.name,
        actorAvatar: activeBot.avatar,
        actorSeed: activeBot.id,
        reason:
          pending?.reason ||
          (isHumanBrowser
            ? "需要你接管浏览器完成当前操作"
            : "请求执行敏感操作，确认后继续"),
        summary: pending?.summary || "待审批操作",
        command: pending?.command,
        approveLabel: isHumanBrowser ? "同意并接管" : undefined,
        allowAlways: false,
        canResolve: Boolean(pending?.approvalId),
        onResolve: async (decision) => {
          if (!pending?.approvalId || decision === "always") return
          if (decision === "approved" && isHumanBrowser) {
            try {
              await computerUse.approveHumanInput(
                pending.approvalId,
                computerUse.snapshot?.sessionId,
                pending.sessionId
              )
              toast.add({
                title: "已同意并进入浏览器接管",
                type: "success",
              })
              await Promise.all([loadChat(activeBot.id, true), onRefreshBots()])
            } catch (err) {
              toast.add({
                title: "审批提交失败",
                description: err instanceof Error ? err.message : "请稍后重试",
                type: "error",
              })
            }
            return
          }
          await handleResolveBotApproval(
            activeBot.id,
            { kind: "chat", approvalId: pending.approvalId },
            decision
          )
        },
      })
    }
    for (const task of chatData.activeTasks ?? []) {
      if (task.status !== "waiting_approval") continue
      const pending = task.pendingApproval
      if (pending?.approvalId && seenApprovalIds.has(pending.approvalId)) continue
      if (pending?.approvalId) seenApprovalIds.add(pending.approvalId)
      items.push({
        id: pending?.approvalId || `task-${task.id}`,
        actorName: activeBot.name,
        actorAvatar: activeBot.avatar,
        actorSeed: activeBot.id,
        reason: task.title ? `任务「${task.title}」待你审批` : "请求执行敏感操作，确认后继续",
        summary: pending?.summary || "待审批操作",
        command: pending?.command,
        allowAlways: false,
        canResolve: Boolean(pending?.approvalId),
        onResolve: async (decision) => {
          if (!pending?.approvalId || decision === "always") return
          await handleResolveBotApproval(
            activeBot.id,
            { kind: "task", taskId: task.id, approvalId: pending.approvalId },
            decision
          )
        },
      })
    }
    return items
  }, [activeBot, chatData, computerUse, handleResolveBotApproval, loadChat, onRefreshBots])
  const waitingInputs = React.useMemo(() => {
    if (!activeBot || !chatData) return []
    const items: Array<{
      key: string
      kind: "chat" | "task"
      taskId?: string
      taskTitle?: string
      request: SessionInputRequest
    }> = []
    const seenIds = new Set<string>()
    const threadPending = chatData.thread?.pendingInput
    if (threadPending && (!threadPending.status || threadPending.status === "pending")) {
      seenIds.add(threadPending.id)
      items.push({
        key: `thread-${threadPending.id}`,
        kind: "chat",
        request: threadPending,
      })
    }
    for (const task of chatData.activeTasks ?? []) {
      const pending = task.pendingInput
      if (!pending || (pending.status && pending.status !== "pending")) continue
      if (seenIds.has(pending.id)) continue
      seenIds.add(pending.id)
      items.push({
        key: `task-${task.id}-${pending.id}`,
        kind: "task",
        taskId: task.id,
        taskTitle: task.title,
        request: pending,
      })
    }
    return items
  }, [activeBot, chatData])
  const live = chatData?.liveActivity
  const answeredTurns = React.useMemo(
    () => new Set(messages.filter(m => m.role === "assistant").map(m => m.processTurnId)),
    [messages]
  )
  const currentScheduleSummary = chatData?.scheduleSummary ?? activeBot?.scheduleSummary
  const currentHeartbeatState = chatData?.heartbeatState ?? activeBot?.heartbeatState
  const isWaitingApproval =
    chatData?.thread?.status === "waiting_approval" || waitingApprovals.length > 0
  const isWaitingInput =
    chatData?.thread?.status === "waiting_input" || waitingInputs.length > 0
  const hasLivePlan = Boolean(live?.plan && live.plan.steps.length > 0)

  // 待审批或待回答卡片出现时自动折叠计划面板让位
  React.useEffect(() => {
    const hasBlocking = waitingApprovals.length > 0 || waitingInputs.length > 0
    if (hasBlocking && !prevWaitingApprovalRef.current) {
      setPlanExpanded(false)
    }
    prevWaitingApprovalRef.current = hasBlocking
  }, [waitingApprovals.length, waitingInputs.length])

  React.useEffect(() => {
    if (!hasLivePlan) {
      setPlanExpanded(false)
    }
  }, [hasLivePlan])
  const isCurrentlyBusy =
    isTaskBotInterruptible(chatData, runningHeartbeatQuick) ||
    Boolean(currentHeartbeatState?.running) ||
    (currentScheduleSummary?.runningCount ?? 0) > 0
  const reedit = useMessageReedit({
    draft, setDraft, input: composerTextareaRef, blocked: sending || interrupting,
    target: activeBot ? `${activeBot.id}:${activeBotChatThread?.id ?? ""}` : undefined, running: isCurrentlyBusy,
    stop: async () => {
      if (!activeBot) return false
      const id = activeBot.id
      setInterrupting(true)
      try {
        const result = await gatewayApi.interruptTaskBotChat(id)
        if (!result.ok || activeBotIdRef.current !== id) return false
        setDeliveryReceipt(null)
        void Promise.all([loadChat(id, true), onRefreshBots()]).catch(() => {})
        return result.stoppedChat !== false || Boolean(result.stoppedTasks || result.stoppedHeartbeat || result.stoppedSchedules)
      } finally {
        if (activeBotIdRef.current === id) setInterrupting(false)
      }
    },
  })
  const isBusyForProjectSwitch =
    isCurrentlyBusy || (chatData?.thread?.queuedCount ?? 0) > 0

  const modelSwitchNotice = React.useMemo(
    () => deriveTaskBotModelSwitchNotice(activeBot),
    [activeBot]
  )
  const isModelNoticeDismissed = Boolean(
    activeBot &&
      modelSwitchNotice &&
      dismissedModelNoticeByBot[activeBot.id] === modelSwitchNotice.fingerprint
  )
  const isModelResetBusy = Boolean(
    isCurrentlyBusy ||
      sending ||
      interrupting ||
      waitingApprovals.length > 0 ||
      waitingInputs.length > 0
  )

  const handleApplyModelNewChat = React.useCallback(async () => {
    if (!activeBot) return
    const targetId = activeBot.id
    try {
      await gatewayApi.interruptTaskBotChat(targetId, { resetSession: true })
      setDismissedModelNoticeByBot((prev) => {
        if (!prev[targetId]) return prev
        const nextMap = { ...prev }
        delete nextMap[targetId]
        return nextMap
      })
      await Promise.all([onRefreshBots(), loadChat(targetId, true)])
      toast.add({ title: t("已开启新对话，新模型已生效"), type: "success" })
    } catch (err) {
      toast.add({
        title: t("操作失败"),
        description: err instanceof Error ? err.message : t("请稍后重试"),
        type: "error",
      })
      throw err
    }
  }, [activeBot, loadChat, onRefreshBots, t])

  const executeProjectSwitch = React.useCallback(
    async (
      action:
        | { kind: "bind"; project: TaskBotChatProjectOption }
        | { kind: "clear" },
      interruptRunning: boolean,
      openedFromModal: boolean,
    ) => {
      if (!activeBot) return
      const botIdSnapshot = activeBot.id
      const req = projectSwitchEpoch.begin()
      setSwitchingProject(true)
      setProjectSwitchError(null)
      try {
        const res = await gatewayApi.updateTaskBotChatProjectBinding(
          botIdSnapshot,
          action.kind === "bind"
            ? {
                mode: "bind",
                projectId: action.project.projectId,
                interruptRunning,
              }
            : {
                mode: "clear",
                interruptRunning,
              },
        )
        if (!req.isCurrent()) return
        setPendingProjectSwitch(null)
        setDeliveryReceipt(null)
        setPlanExpanded(false)
        patchChatThread(botIdSnapshot, res.thread)
        const nextProjectName =
          res.thread.effectiveMemoryProject?.status === "active"
            ? res.thread.effectiveMemoryProject.name ||
              (action.kind === "bind" ? action.project.name : undefined)
            : undefined
        toast.add({
          title: nextProjectName ? `已切换至「${nextProjectName}」` : "已切回无项目模式",
          type: "success",
          timeout: 3000,
        })
        await Promise.all([loadChat(botIdSnapshot, true), onRefreshBots()])
      } catch (err) {
        if (!req.isCurrent()) return
        if (err instanceof GatewayApiError && err.status === 409) {
          void loadChat(botIdSnapshot, true)
          setPendingProjectSwitch({ ...action, forceInterrupt: true })
          setProjectSwitchError(null)
          return
        }
        if (err instanceof GatewayApiError && (err.status === 403 || err.status === 404)) {
          setPendingProjectSwitch(null)
          setProjectCacheVersion((v) => v + 1)
          void loadChat(botIdSnapshot, true)
          toast.add({
            title: "所选项目已不可用",
            description: "请重新选择有权限的项目或切回无项目模式。",
            type: "warning",
          })
          return
        }
        const msg = err instanceof Error ? err.message : "切换项目失败，请稍后重试"
        if (openedFromModal) {
          setProjectSwitchError(msg)
        } else {
          toast.add({
            title: "切换项目失败",
            description: msg,
            type: "error",
          })
        }
      } finally {
        if (req.isCurrent()) setSwitchingProject(false)
      }
    },
    [activeBot, loadChat, onRefreshBots, patchChatThread, projectSwitchEpoch],
  )

  const handleRequestProjectSwitch = React.useCallback(
    (action: { kind: "bind"; project: TaskBotChatProjectOption } | { kind: "clear" }) => {
      if (!activeBot || switchingProject) return
      if (messages.length === 0 && !isBusyForProjectSwitch) {
        void executeProjectSwitch(action, false, false)
        return
      }
      setProjectSwitchError(null)
      setPendingProjectSwitch({ ...action, forceInterrupt: isBusyForProjectSwitch })
    },
    [activeBot, executeProjectSwitch, isBusyForProjectSwitch, messages.length, switchingProject],
  )

  const contextBoundaryLabel =
    effectiveMemoryProject?.status === "active" && effectiveMemoryProject.name
      ? `已切换至「${effectiveMemoryProject.name}」· 新上下文`
      : "已切回无项目模式 · 新上下文"

  React.useEffect(() => {
    if (prevRunningRef.current && !isCurrentlyBusy && chatData?.thread?.status !== "error") {
      setLastCompletedAt(Date.now())
      setDeliveryReceipt(null)
    }
    prevRunningRef.current = isCurrentlyBusy
  }, [isCurrentlyBusy, chatData?.thread?.status])

  const seenDirtyRevisionRef = React.useRef(dirtyRevision)
  const seenDirtyBotRevisionsRef = React.useRef<Record<string, number>>({})
  React.useEffect(() => {
    const globalDirty = dirtyRevision !== seenDirtyRevisionRef.current
    if (globalDirty) {
      seenDirtyRevisionRef.current = dirtyRevision
    }
    const botRev = selectedBotId ? dirtyBotRevisions?.[selectedBotId] ?? 0 : 0
    const botDirty =
      Boolean(selectedBotId) && botRev > (seenDirtyBotRevisionsRef.current[selectedBotId] ?? 0)
    if (botDirty && selectedBotId) {
      seenDirtyBotRevisionsRef.current[selectedBotId] = botRev
      onConsumeDirtyBot?.(selectedBotId)
    }
    if ((globalDirty || botDirty) && active && selectedBotId) {
      void loadChat(selectedBotId, true)
    }
  }, [active, dirtyRevision, dirtyBotRevisions, loadChat, onConsumeDirtyBot, selectedBotId])

  // 将当前选中智能体的对话/审批/巡检运行态即时回写至全局列表，让桌宠在发送瞬间无需等轮询即可切态。
  const activeBotStatsRef = React.useRef(activeBot?.stats)
  React.useLayoutEffect(() => {
    activeBotStatsRef.current = activeBot?.stats
  }, [activeBot?.stats])
  React.useEffect(() => {
    if (!onPatchBotStats || !selectedBotId) return
    const sendingForSelected = sending && sendingBotId === selectedBotId
    if (chatLoadedBotId === selectedBotId && chatData) {
      onPatchBotStats(
        selectedBotId,
        buildTaskBotLiveStatsPatch({
          chatData,
          sending: sendingForSelected,
          runningHeartbeatQuick,
          waitingApprovalsCount: waitingApprovals.length,
          waitingInputsCount: waitingInputs.length,
        })
      )
      return
    }
    if (sendingForSelected) {
      const prevStats = activeBotStatsRef.current
      onPatchBotStats(selectedBotId, {
        activeSummary: "正在思考与回复…",
        stats: {
          activeTasks: prevStats?.activeTasks ?? 0,
          awaitingConfirmation: prevStats?.awaitingConfirmation ?? 0,
          runningChatCount: 1,
          runningScheduleCount: prevStats?.runningScheduleCount ?? 0,
          pendingApprovalCount: prevStats?.pendingApprovalCount ?? 0,
          pendingInputCount: prevStats?.pendingInputCount ?? 0,
        },
      })
    }
  }, [
    onPatchBotStats,
    selectedBotId,
    chatLoadedBotId,
    chatData,
    sending,
    sendingBotId,
    runningHeartbeatQuick,
    waitingApprovals.length,
    waitingInputs.length,
  ])

  const lastMsgTime = messages[messages.length - 1]?.createdAt
  const lastInteractionAt = React.useMemo(() => {
    const parsed = lastMsgTime ? Date.parse(lastMsgTime) : NaN
    const candidates = [
      Number.isFinite(parsed) ? parsed : 0,
      justSentAt ?? 0,
      lastCompletedAt ?? 0,
    ]
    const maxTs = Math.max(...candidates)
    return maxTs > 0 ? maxTs : undefined
  }, [lastMsgTime, justSentAt, lastCompletedAt])
  const automationBadgeCount =
    (currentScheduleSummary?.activeCount ?? 0) + (activeBot?.heartbeat?.enabled ? 1 : 0)
  const automationRunning =
    (currentScheduleSummary?.runningCount ?? 0) > 0 || Boolean(currentHeartbeatState?.running)
  const activeSummary = activeBot?.activitySummary
  const activeLoadMeta = getLoadLevelMeta(activeSummary?.loadLevel ?? "idle")
  const activeTodayTotal = activeSummary?.todayTotal ?? 0
  const activeTodayDuration = activeSummary?.todayDurationMs ?? 0

  const sidebarSearchVisible =
    sidebarBots.length > 0 && (sidebarSearchOpen || sidebarSearchQuery.trim().length > 0)

  React.useEffect(() => {
    if (sidebarBots.length === 0) setSidebarSearchOpen(false)
  }, [sidebarBots.length])

  React.useEffect(() => {
    if (sidebarSearchOpen && sidebarBots.length > 0) {
      sidebarSearchInputRef.current?.focus()
    }
  }, [sidebarBots.length, sidebarSearchOpen])

  const handleToggleSidebarSearch = React.useCallback(() => {
    if (sidebarSearchVisible) {
      setSidebarSearchQuery("")
      setSidebarSearchOpen(false)
    } else {
      setSidebarSearchOpen(true)
    }
  }, [sidebarSearchVisible])

  const handleToggleSidebarViewMode = React.useCallback(() => {
    setSidebarViewMode((prev) => {
      const next: TaskBotSidebarViewMode = prev === "grouped" ? "flat" : "grouped"
      writeTaskBotSidebarViewMode(next)
      return next
    })
  }, [])

  const handleToggleCollapsedGroup = React.useCallback((groupKey: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      writeTaskBotCollapsedGroups(next)
      return next
    })
  }, [])

  // 就地快打标：乐观刷新侧栏与标签池，按 botId 递增 mutationSeq 防止乱序回包覆盖，失败自动回滚。
  const handleQuickUpdateTags = React.useCallback(
    async (targetBotId: string, nextTagsRaw: string[]) => {
      const nextTags = normalizeTaskBotTagsLenient(nextTagsRaw)
      const inFlight = inFlightTagCountRef.current.get(targetBotId) ?? 0
      if (inFlight === 0) {
        const currentServerBot = sortedBots.find((b) => b.id === targetBotId)
        confirmedTagsByBotRef.current.set(
          targetBotId,
          normalizeTaskBotTagsLenient(currentServerBot?.tags)
        )
      }
      const seq = (tagMutationSeqRef.current.get(targetBotId) ?? 0) + 1
      tagMutationSeqRef.current.set(targetBotId, seq)
      inFlightTagCountRef.current.set(targetBotId, inFlight + 1)
      setTagPopoverError(null)
      setOptimisticTagsByBotId((prev) => ({ ...prev, [targetBotId]: nextTags }))
      onPatchBotTags?.(targetBotId, nextTags.length > 0 ? nextTags : undefined)
      if (activeBotIdRef.current === targetBotId) {
        setEditTags(nextTags)
      }
      try {
        const { bot } = await gatewayApi.updateTaskBot(targetBotId, {
          tags: nextTags.length > 0 ? nextTags : null,
        })
        if (tagMutationSeqRef.current.get(targetBotId) !== seq) return
        const confirmedTags = normalizeTaskBotTagsLenient(bot.tags)
        confirmedTagsByBotRef.current.set(targetBotId, confirmedTags)
        setOptimisticTagsByBotId((prev) => ({ ...prev, [targetBotId]: confirmedTags }))
        onPatchBotTags?.(
          targetBotId,
          confirmedTags.length > 0 ? confirmedTags : undefined
        )
        if (activeBotIdRef.current === targetBotId) {
          setEditTags(confirmedTags)
        }
      } catch (err) {
        if (tagMutationSeqRef.current.get(targetBotId) !== seq) return
        const rollbackTags = confirmedTagsByBotRef.current.get(targetBotId) ?? []
        const errMsg = formatTaskBotTagError(err)
        setOptimisticTagsByBotId((prev) => ({ ...prev, [targetBotId]: rollbackTags }))
        onPatchBotTags?.(
          targetBotId,
          rollbackTags.length > 0 ? rollbackTags : undefined
        )
        if (activeBotIdRef.current === targetBotId) {
          setEditTags(rollbackTags)
          setTagPopoverError(errMsg)
        }
        toast.add({
          title: "更新标签失败",
          description: errMsg,
          type: "error",
        })
      } finally {
        const cur = inFlightTagCountRef.current.get(targetBotId) ?? 1
        inFlightTagCountRef.current.set(targetBotId, Math.max(0, cur - 1))
      }
    },
    [onPatchBotTags, sortedBots]
  )

  if (workspaceMode === "model-groups") {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
        <div className="rc-header-fade flex h-[52px] shrink-0 items-center justify-between gap-3 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <TrailSegmented<"bots" | "model-groups">
              aria-label="智能体管理视图"
              layoutId="taskbots-workspace-mode-header"
              size="sm"
              value={workspaceMode}
              onValueChange={(next) => {
                setWorkspaceMode(next)
                if (
                  next === "bots" &&
                  typeof window !== "undefined" &&
                  window.location.hash === "#taskbots/model-groups"
                ) {
                  window.history.replaceState(null, "", "#taskbots")
                }
              }}
              options={[
                { value: "bots", label: officeProfileOnly ? "员工" : "智能体" },
                { value: "model-groups", label: "模型分组" },
              ]}
            />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => modelGroupActions?.refresh()}
              aria-label="刷新模型分组"
              title="刷新"
              disabled={!modelGroupActions}
            >
              <AnimatedRefreshIcon />
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => modelGroupActions?.openBatchSwitch()}
              disabled={!modelGroupActions}
              className="hidden sm:inline-flex"
            >
              {t("按 Provider 换源")}
            </Button>
            <Button
              size="sm"
              onClick={() => modelGroupActions?.openCreate()}
              disabled={!modelGroupActions}
            >
              <PlusIcon data-icon="inline-start" /> 新建分组
            </Button>
          </div>
        </div>
        <TaskBotModelGroupsPanel
          active={active}
          bots={bots}
          catalog={catalog}
          loadingBots={loadingBots}
          onRefreshBots={onRefreshBots}
          onActionsReady={setModelGroupActions}
        />
      </div>
    )
  }

  return (
    <div className="relative flex h-full min-h-0 min-w-0 overflow-hidden">
      {/* 左侧小助手列表（窄屏进入详情后收起，避免横向溢出） */}
      <TrailDirectory selection={selectedBotId}
        className={cn(
          "flex w-full shrink-0 flex-col border-r border-[var(--trail-drawer-hairline)] md:w-72",
          "trail-directory trail-chat-list",
          mobileShowDetail && activeBot ? "hidden md:flex" : "flex",
          directoryHidden && activeBot && "md:hidden"
        )}
      >
        <div className="trail-sky flex shrink-0 items-center justify-between px-3">
          <div className="flex items-center gap-1.5">
            <h1 className="text-[15px] font-semibold leading-tight tracking-[-0.01em] text-foreground">
              {officeProfileOnly ? "员工" : "智能体"}
            </h1>
          </div>
          <div className="flex items-center gap-0.5">
            {sidebarBots.length > 0 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      ref={sidebarSearchButtonRef}
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      className={cn(
                        "max-sm:size-11",
                        sidebarSearchVisible
                          ? "bg-foreground/[0.06] text-foreground dark:bg-white/[0.07]"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                      onClick={handleToggleSidebarSearch}
                      aria-label="搜索智能体"
                      aria-expanded={sidebarSearchVisible}
                    >
                      <SearchIcon className="size-4" />
                    </Button>
                  }
                />
                <TooltipContent side="bottom" sideOffset={6}>
                  搜索智能体
                </TooltipContent>
              </Tooltip>
            )}
            {sidebarBots.length > 0 && hasSidebarTags && (
              <TaskBotSidebarTagFilterButton
                active={effectiveTagFilter}
                onSelect={setActiveTagFilter}
                tags={existingSidebarTagPool}
                total={sidebarBots.length}
                ungrouped={ungroupedCount}
                viewMode={sidebarViewMode}
                onToggleViewMode={handleToggleSidebarViewMode}
                triggerRef={sidebarTagFilterButtonRef}
              />
            )}
            {!officeProfileOnly && onOpenTemplatesView && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      className="text-muted-foreground hover:text-foreground max-sm:size-11"
                      onClick={() => onOpenTemplatesView({ tab: "roles" })}
                      aria-label="人才市场"
                    >
                      <StoreIcon className="size-4" />
                    </Button>
                  }
                />
                <TooltipContent side="bottom" sideOffset={6}>
                  人才市场
                </TooltipContent>
              </Tooltip>
            )}
            {activeBot && <TrailDirectoryToggle collapsed={false} onChange={setDirectoryHidden} />}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground max-sm:size-11"
                    onClick={() => {
                      if (createOpen) {
                        requestCloseCreateDrawer()
                      } else {
                        setCreateInitialMode("ai")
                        setCreateInitialRoleId(undefined)
                        setCreateDiscardAction(null)
                        setCreateOpen(true)
                      }
                    }}
                    aria-label={officeProfileOnly ? "新增员工" : "新建智能体"}
                  >
                    <PlusIcon className="size-4" />
                  </Button>
                }
              />
              <TooltipContent side="bottom" sideOffset={6}>
                {officeProfileOnly ? "新增员工" : "新建智能体"}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>

        {sidebarBots.length > 0 && (
          <TaskBotSidebarFilter
            query={sidebarSearchQuery}
            onQueryChange={setSidebarSearchQuery}
            active={effectiveTagFilter}
            onSelect={setActiveTagFilter}
            tags={existingSidebarTagPool}
            searchOpen={sidebarSearchOpen}
            onSearchClose={() => setSidebarSearchOpen(false)}
            searchInputRef={sidebarSearchInputRef}
            searchButtonRef={sidebarSearchButtonRef}
            filterButtonRef={sidebarTagFilterButtonRef}
          />
        )}

        <div className="shrink-0 px-3 pb-2.5">
          <TrailSegmented<"bots" | "model-groups">
            aria-label="智能体管理视图"
            layoutId="taskbots-workspace-mode-sidebar"
            size="xs"
            fullWidth
            value={workspaceMode}
            onValueChange={setWorkspaceMode}
            options={[
              { value: "bots", label: officeProfileOnly ? "员工" : "智能体" },
              { value: "model-groups", label: "模型分组" },
            ]}
          />
        </div>

        <ScrollArea
          viewportClassName={SIDEBAR_LIST_VIEWPORT_CLASS}
          className="min-h-0 flex-1"
        >
          {botsError && sidebarBots.length > 0 && (
            <div className="mb-2 px-1">
              <StaleCacheBanner
                error={botsError}
                lastSyncedAtMs={botsSyncedAt}
                retrying={loadingBots}
                onRetry={() => void onRefreshBots({ silent: false })}
              />
            </div>
          )}
          {loadingBots && sidebarBots.length === 0 && !botsError ? (
            <div className="flex flex-col gap-2 p-2">
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
            </div>
          ) : botsError && sidebarBots.length === 0 ? (
            <InitialLoadErrorCard
              error={botsError}
              retrying={loadingBots}
              onRetry={() => void onRefreshBots({ silent: false })}
              className="py-10"
            />
          ) : sidebarBots.length === 0 ? (
            <Empty className="gap-3 border-0 px-4 py-10">
              <EmptyHeader className="gap-2">
                <TrailEmptyScenery route="taskbots" compact className="mb-1 md:hidden" />
                <EmptyTitle className="text-[14px] font-medium text-foreground">暂无智能体</EmptyTitle>
                <p className="text-[12.5px] text-muted-foreground md:hidden">创建角色开始独立或协作任务</p>
              </EmptyHeader>
              <EmptyContent className="md:hidden">
                <Button
                  size="sm"
                  onClick={() => {
                    setCreateInitialMode("ai")
                    setCreateInitialRoleId(undefined)
                    setCreateDiscardAction(null)
                    setCreateOpen(true)
                  }}
                >
                  <PlusIcon data-icon="inline-start" />
                  新建智能体
                </Button>
              </EmptyContent>
            </Empty>
          ) : filteredSidebarBots.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
              <p className="text-xs text-muted-foreground">{t("没有匹配的智能体")}</p>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                onClick={() => {
                  setSidebarSearchQuery("")
                  setActiveTagFilter("")
                }}
              >
                {t("重置筛选")}
              </Button>
            </div>
          ) : (() => {
            const renderBotSidebarRow = (bot: TaskBot) => {
              const active = bot.id === selectedBotId
              const displayActivity = resolveTaskBotDisplayActivity(bot)
              const runningLabel = taskBotRunningStatusLabel(bot, isEnglish)
              const subtitle = taskBotSubtitle(bot, isEnglish)
              const hasPendingConfirm = bot.enabled && (bot.stats?.awaitingConfirmation ?? 0) > 0
              const hasPendingInput = bot.enabled && (bot.stats?.pendingInputCount ?? 0) > 0
              const pinned = isBotPinned(bot)
              const pinLabel = pinned ? t("取消置顶") : t("置顶智能体")
              const PinAction = pinned ? PinOffIcon : PinIcon
              const pending = optimisticPins.has(bot.id)
              const togglePin = () => onTogglePin(bot)
              const rowContent = (
                <ContextMenu key={bot.id}>
                  <ContextMenuTrigger render={<div className="group/pin relative" />}>
                    <button
                      type="button"
                      onClick={() => handleSelectBotWithGuard(bot.id)}
                      className={cn(
                        "flex w-full items-center gap-2.5 px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                        SIDEBAR_ITEM_BASE_CLASS,
                        !bot.enabled && "opacity-60",
                        active ? SIDEBAR_ITEM_ACTIVE_CLASS : SIDEBAR_ITEM_INACTIVE_CLASS
                      )}
                    >
                      <div className="relative shrink-0">
                        <BotAvatar avatar={bot.avatar} seed={bot.id} size="md" />
                        {runningLabel ? (
                          <span
                            role="status"
                            data-testid={`sidebar-taskbot-running-${bot.id}`}
                            title={runningLabel}
                            aria-label={runningLabel}
                            className={cn(
                              "absolute -right-0.5 -bottom-0.5 size-2.5 animate-pulse rounded-full bg-[var(--brand-dot)] ring-2 motion-reduce:animate-none",
                              active ? "ring-card dark:ring-secondary" : "ring-sidebar-rail"
                            )}
                          />
                        ) : pinned ? (
                          <span
                            className={cn(
                              "pointer-events-none absolute -right-0.5 -bottom-0.5 flex size-[15px] items-center justify-center rounded-full bg-background text-primary ring-2",
                              active ? "ring-card dark:ring-secondary" : "ring-sidebar-rail"
                            )}
                          >
                            <PinIcon aria-hidden="true" className="size-2.5 fill-current" />
                          </span>
                        ) : null}
                      </div>
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex items-center justify-between gap-1.5 pointer-fine:group-hover/pin:pr-6 pointer-fine:group-focus-within/pin:pr-6">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={cn(
                                "truncate text-sm",
                                active
                                  ? "font-semibold text-foreground"
                                  : "font-medium text-foreground/80"
                              )}
                            >
                              {bot.name}
                            </span>
                            {hasPendingInput ? (
                              <Badge
                                variant="warning"
                                data-testid={`sidebar-taskbot-pending-input-${bot.id}`}
                                className="h-4 shrink-0 px-1.5 text-[10px] font-semibold"
                              >
                                待回答
                              </Badge>
                            ) : (
                              hasPendingConfirm && (
                                <span
                                  className="size-2 shrink-0 rounded-full bg-warning"
                                  title="有待确认方案"
                                />
                              )
                            )}
                          </div>
                          {displayActivity && (
                            <span
                              className="shrink-0 text-[11px] text-muted-foreground tabular-nums"
                              title={
                                formatTaskBotActivitySourceLabel(displayActivity.source, isEnglish) +
                                new Date(displayActivity.at).toLocaleString(getConsoleDateLocale())
                              }
                            >
                              {formatRelativeActiveTime(displayActivity.at, sidebarNowMs)}
                            </span>
                          )}
                        </div>
                        {subtitle.text ? (
                          <div className="flex min-w-0">
                            <span
                              className={cn("min-w-0 flex-1 truncate text-xs leading-4", subtitle.tone)}
                              title={subtitle.text.length > 120 ? subtitle.text.slice(0, 120) + "…" : subtitle.text}
                            >
                              {subtitle.text}
                            </span>
                          </div>
                        ) : (
                          <span className="flex min-w-0 items-center gap-1 text-xs leading-4 text-muted-foreground">
                            <ModelBrandIcon modelId={bot.model} provider={bot.provider} size={12} />
                            <span className="truncate">{[bot.provider, bot.model].filter(Boolean).join(" · ")}</span>
                          </span>
                        )}
                      </div>
                    </button>
                    {officeProfileOnly && onOpenExternalChat && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label="去和该员工对话"
                        title="去和该员工对话"
                        className={cn(
                          "absolute top-1.5 right-8 opacity-0 transition-opacity duration-150 pointer-coarse:hidden",
                          "group-hover/pin:opacity-100 group-focus-within/pin:opacity-100"
                        )}
                        onClick={(e) => {
                          e.stopPropagation()
                          onOpenExternalChat(bot.id)
                        }}
                      >
                        <MessageSquareIcon className="size-3.5" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={pending}
                      aria-label={pinLabel}
                      title={pinLabel}
                      className={cn(
                        "pointer-events-none absolute top-1.5 right-1.5 opacity-0 transition-opacity duration-150 pointer-coarse:hidden",
                        "pointer-fine:group-hover/pin:pointer-events-auto pointer-fine:group-hover/pin:opacity-100",
                        "pointer-fine:group-focus-within/pin:pointer-events-auto pointer-fine:group-focus-within/pin:opacity-100",
                        "focus-visible:pointer-events-auto focus-visible:opacity-100",
                        pinned ? "text-primary" : "text-muted-foreground hover:text-foreground"
                      )}
                      onClick={togglePin}
                    >
                      <PinAction className="size-3.5" />
                    </Button>
                  </ContextMenuTrigger>
                  <ContextMenuContent className="min-w-36">
                    <ContextMenuItem disabled={pending} onClick={togglePin}>
                      <PinAction />
                      {pinLabel}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              )
              return filteredSidebarBots.length <= 60 ? (
                <AttentionListItem
                  key={bot.id}
                  active={false}
                  className="bg-transparent p-0 shadow-none hover:bg-transparent dark:hover:bg-transparent"
                >
                  {rowContent}
                </AttentionListItem>
              ) : (
                rowContent
              )
            }

            const searching = sidebarSearchQuery.trim().length > 0
            const flat = !hasSidebarTags || sidebarViewMode === "flat"
            const showDivider = pinnedBots.length > 0 &&
              (flat ? regularBots.length > 0 : sidebarTagGroups.length > 0)
            return (
              <div className="flex flex-col gap-1.5">
                {pinnedBots.map(renderBotSidebarRow)}
                {showDivider && <div className="h-1.5" aria-hidden="true" />}
                {flat ? regularBots.map(renderBotSidebarRow) : sidebarTagGroups.map((group) => {
                  const isCollapsed = !searching && collapsedGroups.has(group.key)
                  return (
                    <div key={group.key} className="flex flex-col gap-0.5">
                      <button
                        type="button"
                        aria-expanded={!isCollapsed}
                        onClick={() => handleToggleCollapsedGroup(group.key)}
                        className="flex items-center justify-between gap-1.5 rounded-[10px] px-2 py-1 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
                      >
                        <span className="flex min-w-0 items-center gap-1">
                          {isCollapsed ? (
                            <ChevronRightIcon className="size-3.5 shrink-0" />
                          ) : (
                            <ChevronDownIcon className="size-3.5 shrink-0" />
                          )}
                          <span
                            data-i18n-ignore={group.isUngrouped ? undefined : "true"}
                            className="truncate"
                          >
                            {group.label}
                          </span>
                          <span className="shrink-0 opacity-70 tabular-nums">
                            {group.bots.length}
                          </span>
                        </span>
                        {isCollapsed && (group.waitingCount > 0 || group.runningCount > 0) && (
                          <span className="flex shrink-0 items-center gap-1">
                            {group.waitingCount > 0 && (
                              <Badge
                                variant="warning"
                                className="h-4 px-1.5 text-[10px] font-semibold tabular-nums"
                              >
                                {group.waitingCount}
                              </Badge>
                            )}
                            {group.runningCount > 0 && (
                              <span
                                className="size-2 shrink-0 animate-pulse rounded-full bg-[var(--brand-dot)] motion-reduce:animate-none"
                                title="组内有智能体运行中"
                              />
                            )}
                          </span>
                        )}
                      </button>
                      {!isCollapsed && (
                        <div className="flex flex-col gap-1.5">
                          {group.bots.map(renderBotSidebarRow)}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })()}
        </ScrollArea>
      </TrailDirectory>

      {/* 右侧主区 */}
      <section
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col bg-background",
          mobileShowDetail && activeBot ? "flex" : "hidden md:flex"
        )}
      >
        {!activeBot ? (
          botsError && sortedBots.length === 0 ? (
            <InitialLoadErrorCard
              error={botsError}
              retrying={loadingBots}
              onRetry={() => void onRefreshBots({ silent: false })}
              className="m-auto"
            />
          ) : sortedBots.length === 0 && !loadingBots ? (
            <div className="flex min-h-0 flex-1 overflow-y-auto">
              <TaskBotEmptyTemplateGuide
                hasEnabledProvider={hasEnabledProvider}
                onOpenProviders={onOpenProviders}
                onSelectBlueprintId={(bpId) => setApplyBlueprintId(bpId)}
                onSelectRoleId={(roleId) => {
                  setCreateInitialMode("template")
                  setCreateInitialRoleId(roleId)
                  setCreateDiscardAction(null)
                  setCreateOpen(true)
                }}
                onOpenTemplateLibrary={() =>
                  onOpenTemplatesView?.({ tab: "roles" })
                }
                onOpenManualCreate={() => {
                  setCreateInitialMode("ai")
                  setCreateInitialRoleId(undefined)
                  setCreateDiscardAction(null)
                  setCreateOpen(true)
                }}
              />
            </div>
          ) : (
            <Empty className="m-auto w-full max-w-[380px] gap-3 border-0 px-6 text-center">
              <EmptyHeader className="gap-2">
                <TrailEmptyScenery route="taskbots" />
                <EmptyTitle className="mt-1 text-[16px] leading-[1.4] font-semibold tracking-[-0.015em] text-foreground">
                  选择一个智能体，或创建新角色
                </EmptyTitle>
                <p className="text-[13px] leading-relaxed text-muted-foreground">
                  从左侧查看流水与对话，或直接配置新成员
                </p>
              </EmptyHeader>
              <EmptyContent className="mt-1 flex-row flex-wrap items-center justify-center gap-2">
                <Button
                  size="sm"
                  onClick={() => {
                    setCreateInitialMode("ai")
                    setCreateInitialRoleId(undefined)
                    setCreateDiscardAction(null)
                    setCreateOpen(true)
                  }}
                >
                  <PlusIcon data-icon="inline-start" />
                  新建智能体
                </Button>
                {onOpenTemplatesView && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onOpenTemplatesView({ tab: "roles" })}
                  >
                    逛人才市场
                  </Button>
                )}
              </EmptyContent>
            </Empty>
          )
        ) : (
          <>
            <header className="rc-header-fade trail-header flex shrink-0 items-center gap-2">
              {directoryHidden && <TrailDirectoryToggle collapsed onChange={setDirectoryHidden} />}
              <div className="flex min-w-0 items-center gap-2 md:gap-3">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="-ml-1 shrink-0 md:hidden"
                  aria-label="返回智能体列表"
                  onClick={() => setMobileShowDetail(false)}
                >
                  <ArrowLeftIcon />
                </Button>
                <span className="trail-identity shrink-0"><BotAvatar avatar={activeBot.avatar} seed={activeBot.id} size="md" /></span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <h2 className="truncate text-[15px] font-semibold leading-[1.25] tracking-[-0.01em]">{activeBot.name}</h2>
                    <button
                      type="button"
                      onClick={() => setSubTab("worklog")}
                      title="点击查看今日工作负荷与工作流水"
                      className={cn(
                        "trail-load inline-flex shrink-0 items-center gap-1.5 rounded-full bg-muted/55 px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-muted tabular-nums",
                        activeTodayTotal > 0 && activeLoadMeta.textClass !== "text-foreground"
                          ? activeLoadMeta.textClass
                          : "text-muted-foreground"
                      )}
                    >
                      <span className={cn("size-1.5 rounded-full", activeLoadMeta.dotClass)} />
                      {activeTodayTotal > 0 ? (
                        isEnglish ? (
                          <span data-i18n-ignore="true">
                            {t(activeLoadMeta.label)} · {activeTodayTotal}{" "}
                            <span className="hidden sm:inline">
                              {activeTodayTotal === 1 ? "run" : "runs"} ·{" "}
                              {formatDurationShortMinutes(activeTodayDuration)}
                            </span>
                          </span>
                        ) : (
                          <>
                            <span>
                              {activeLoadMeta.label} · {activeTodayTotal}
                            </span>
                            <span className="hidden sm:inline">
                              次 · {formatDurationShortMinutes(activeTodayDuration)}
                            </span>
                          </>
                        )
                      ) : (
                        <span>今日空闲</span>
                      )}
                    </button>
                    <TaskBotTagPopover
                      botId={activeBot.id}
                      tags={activeBot.tags}
                      allBots={sidebarBots}
                      errorText={tagPopoverError}
                      onClearError={() => setTagPopoverError(null)}
                      onUpdateTags={(id, nextTags) => void handleQuickUpdateTags(id, nextTags)}
                    />
                  </div>
                  {!officeProfileOnly && (
                    <p className="truncate text-[11.5px] leading-tight text-muted-foreground">
                      {activeBot.workspacePath || activeBot.id}
                    </p>
                  )}
                </div>
              </div>

              <div className="trail-tools ml-auto flex shrink-0 items-center gap-1">
                <div className="trail-switch">
                  {!officeProfileOnly && (
                    <button type="button" aria-pressed={subTab === "chat"} onClick={() => setSubTab("chat")}>
                      对话
                      {(pendingTasks.length + waitingApprovals.length + waitingInputs.length > 0) && (
                        <span className="trail-dot" title={String(pendingTasks.length + waitingApprovals.length + waitingInputs.length)} />
                      )}
                    </button>
                  )}
                  <button type="button" aria-pressed={subTab === "worklog"} onClick={() => setSubTab("worklog")}>
                    流水
                    {(activeSummary?.todayFailed ?? 0) > 0 && <span className="trail-dot" title="今日存在失败记录" />}
                  </button>
                </div>
                {officeProfileOnly && onOpenExternalChat && (
                  <Button
                    type="button"
                    size="sm"
                    className="shrink-0 rounded-full px-4 max-sm:min-h-[44px]"
                    onClick={() => onOpenExternalChat(activeBot.id)}
                  >
                    去对话
                    <ArrowRightIcon data-icon="inline-end" />
                  </Button>
                )}
                {!officeProfileOnly && (
                <ComputerUseTriggerButton
                  capabilityStatus={computerUse.capabilityStatus}
                  open={browserOpen}
                  status={computerUse.snapshot?.status}
                  unreadFailed={computerUse.unreadFailed}
                  onToggle={() => {
                    if (browserOpen) {
                      computerUse.notifyUserCollapsed()
                      setBrowserOpen(false)
                    } else {
                      openBrowserPanel()
                    }
                  }}
                />
                )}
                <SideChatTriggerButton
                  open={sideChatOpen}
                  hasHistory={sideChat.hasAnyHistoryForPrefix(`taskbot:${activeBot.id}`)}
                  generating={sideChat.isAnyGeneratingForPrefix(`taskbot:${activeBot.id}`)}
                  onToggle={toggleSideChat}
                />
                <Tooltip>
                  <TooltipTrigger render={
                    <Button variant={filesSheetOpen ? "secondary" : "ghost"} size="icon-sm" aria-label="文件"
                      aria-expanded={filesSheetOpen}
                      onClick={openFilesSheet} />
                  }>
                    <AnimatedFolderOpenIcon />
                  </TooltipTrigger>
                  <TooltipContent>查看和下载该智能体的工作区或专属目录文件</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger render={
                    <Button variant="ghost" size="icon-sm" aria-label="记忆与人格"
                      aria-pressed={subTab === "brain"} onClick={() => setSubTab("brain")} />
                  }>
                    <BrainIcon />
                  </TooltipTrigger>
                  <TooltipContent>记忆与人格</TooltipContent>
                </Tooltip>
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button className="relative" variant="ghost" size="icon-sm" title={t("智能体操作")} aria-label={t("智能体操作")} />}>
                    <EllipsisIcon />
                    {(automationRunning || automationBadgeCount > 0) && <span className="trail-dot" />}
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuGroup>
                      <DropdownMenuItem onClick={() => setSubTab("automation")}>
                        <CalendarClockIcon />
                        <span>巡检与定时</span>
                        {automationRunning ? (
                          <span className="ml-auto size-1.5 animate-pulse rounded-full bg-[var(--brand-dot)] motion-reduce:animate-none" />
                        ) : automationBadgeCount > 0 ? (
                          <MetaText className="ml-auto font-mono text-[11px] tabular-nums">{automationBadgeCount}</MetaText>
                        ) : null}
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => setSubTab("settings")}>
                        <AnimatedSettingsIcon />
                        <span>配置</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => setSaveRoleTarget({
                        kind: "role", botId: activeBot.id, botName: activeBot.name,
                      })}>
                        <BookmarkPlusIcon />存为专家角色
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={optimisticPins.has(activeBot.id)} onClick={() => onTogglePin(activeBot)}>
                        {isBotPinned(activeBot) ? <PinOffIcon /> : <PinIcon />}
                        {isBotPinned(activeBot) ? t("取消置顶") : t("置顶智能体")}
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </header>

            <MissingSkillsNoticeBanner
              items={missingSkillsByBot[activeBot.id] ?? []}
              targetScope="bot"
              targetId={activeBot.id}
              botId={activeBot.id}
              onOpenSkills={onOpenSkills}
              onInstalled={() => void onRefreshBots()}
              onDismiss={() =>
                setMissingSkillsByBot((prev) => {
                  const next = { ...prev }
                  delete next[activeBot.id]
                  return next
                })
              }
            />

            {!officeProfileOnly && subTab === "chat" && (
              <>
                <TargetScheduleStatusStrip
                  summary={currentScheduleSummary}
                  heartbeatConfig={activeBot.heartbeat}
                  heartbeatState={currentHeartbeatState}
                  onOpenManage={() => setSubTab("automation")}
                  onRunHeartbeatNow={() => void handleQuickRunHeartbeat()}
                  runningHeartbeatNow={runningHeartbeatQuick}
                />
                <ModelSwitchBanner
                  notice={modelSwitchNotice}
                  dismissed={isModelNoticeDismissed}
                  isBusy={isModelResetBusy}
                  onDismiss={() => {
                    if (!activeBot || !modelSwitchNotice) return
                    setDismissedModelNoticeByBot((prev) => ({
                      ...prev,
                      [activeBot.id]: modelSwitchNotice.fingerprint,
                    }))
                  }}
                  onConfirmReset={handleApplyModelNewChat}
                />
                <div className="relative min-h-0 flex-1">
                  <TaskBotCompanionCard
                    bot={activeBot}
                    active={active && subTab === "chat"}
                    threadStatus={chatData?.thread?.status}
                    liveActivity={live}
                    pendingCount={pendingTasks.length}
                    heartbeatState={currentHeartbeatState}
                    scheduleSummary={currentScheduleSummary}
                    justSentAt={justSentAt}
                    lastCompletedAt={lastCompletedAt}
                    lastInteractionAt={lastInteractionAt}
                  />
                  {/* 滚动位置完全交由 useTailMessageScroller 统一管理，关闭原语锚点吸顶避免新消息把页面弹回开头 */}
                  <EditMessageContext.Provider value={reedit.action}>
              <MessageScrollerProvider key={activeBot.id} autoScroll={false}>
                    <MessageScroller>
                      <MessageScrollerViewport
                        ref={chatViewportRef}
                        preserveScrollOnPrepend={false}
                        className="trail-feed pt-4 pb-8 [overflow-anchor:none]"
                      >
                        <MessageScrollerContent className="mx-auto w-full max-w-[720px] gap-5">
                          {messages.length > 0 && (
                            <div
                              ref={chatOlderSentinelRef}
                              aria-hidden="true"
                              className="h-px w-full shrink-0"
                            />
                          )}
                          {loadingOlderMessages ? (
                            <Marker variant="separator" className="py-1 text-xs">
                              <MarkerIcon>
                                <Spinner />
                              </MarkerIcon>
                              <MarkerContent>正在加载更早消息…</MarkerContent>
                            </Marker>
                          ) : hasMoreMessages ? (
                            <Marker variant="separator" className="py-1 text-xs">
                              <MarkerContent>
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => void handleLoadOlderMessages()}
                                >
                                  {olderLoadError ? "加载失败，点击重试" : "加载更早消息"}
                                </Button>
                              </MarkerContent>
                            </Marker>
                          ) : loadedOlderMessages && messages.length > 0 ? (
                            <Marker variant="separator" className="py-1 text-xs">
                              <MarkerContent>已加载全部历史</MarkerContent>
                            </Marker>
                          ) : null}
                          {loadingChat && messages.length === 0 ? (
                            <div className="flex flex-col gap-4 py-4">
                              <Skeleton className="h-14 w-2/3 rounded-xl" />
                              <Skeleton className="ml-auto h-12 w-1/2 rounded-xl" />
                            </div>
                          ) : messages.length === 0 ? (
                            <Empty className="my-auto border-0 py-14">
                              <EmptyHeader>
                                <BotAvatar avatar={activeBot.avatar} seed={activeBot.id} size="xl" />
                                <EmptyTitle>{activeBot.name}</EmptyTitle>
                                <EmptyDescription>
                                  {activeBot.description || "直接输入问题或研发指令，开始对话。"}
                                </EmptyDescription>
                                {effectiveMemoryProject?.status === "none" &&
                                  knownProjectsCount !== 0 && (
                                    <Button
                                      type="button"
                                      variant="secondary"
                                      size="sm"
                                      className="mt-2"
                                      onClick={() => setProjectPickerOpen(true)}
                                    >
                                      <FolderGit2Icon data-icon="inline-start" />
                                      选择关联项目
                                    </Button>
                                  )}
                              </EmptyHeader>
                            </Empty>
                          ) : (
                            messages.map((msg) => {
                              if (msg.groupCallback) {
                                return (
                                  <MessageScrollerItem key={msg.id} messageId={msg.id}>
                                    <GroupCallbackReceipt meta={msg.groupCallback} content={msg.content}
                                      onOpenArtifact={async (_, { source, file }) => {
                                        const matched = matchFileViewers(source.fileName, userPlugins)
                                        const preferred = resolvePreferredViewer(source.fileName, matched.enabledMatches)
                                        if (!preferred && file.previewKind === "binary") {
                                          await source.downloadOriginal()
                                          return
                                        }
                                        setPluginViewerModal({ source, viewerKey: preferred?.key, mode: preferred ? "canvas" : "source" })
                                      }}
                                      onJump={onJumpToGroupMessage ?? handleJumpToDispatchGroup} />
                                  </MessageScrollerItem>
                                )
                              }
                              const isUser = msg.role === "user"
                              const retList = isUser ? [] : parseSessionReturnedAttachments(msg.returnedAttachments)
                              const isResetBoundary =
                                activeBotChatThread?.contextResetBeforeMessageId === msg.id
                              return (
                                <React.Fragment key={msg.id}>
                                  <MessageScrollerItem messageId={msg.id}>
                                  <Message align={isUser ? "end" : "start"}>
                                    {!isUser && (
                                      <MessageAvatar className="self-start rounded-lg bg-transparent">
                                        <BotAvatar
                                          avatar={activeBot.avatar}
                                          seed={activeBot.id}
                                          size="sm"
                                          preferStatic
                                        />
                                      </MessageAvatar>
                                    )}
                                    <MessageContent className="gap-1">
                                      {(() => {
                                        const resolvedModel = !isUser ? msg.model : undefined
                                        const resolvedProvider = !isUser ? msg.provider : undefined
                                        const resolvedEffortLabel = !isUser
                                          ? formatReasoningEffortLabel(msg.reasoningEffort)
                                          : ""
                                        const msgUsage = !isUser ? normalizeMessageUsage(msg.usage) : null
                                        const compactTok = formatCompactTokenCount(msgUsage?.totalTokens)
                                        const hasSpeed =
                                          typeof msgUsage?.tokensPerSecond === "number" &&
                                          Number.isFinite(msgUsage.tokensPerSecond) &&
                                          msgUsage.tokensPerSecond > 0
                                        return (
                                          <MessageHeader className="flex-wrap gap-x-2 gap-y-0.5 px-0">
                                            <span>{isUser ? "我" : activeBot.name}</span>
                                            {msg.sourceLabel && (
                                              <MetaText>{msg.sourceLabel}</MetaText>
                                            )}
                                            {!isUser && (resolvedModel || resolvedProvider) && (
                                              <span className="inline-flex items-center gap-1 text-muted-foreground/85">
                                                <ModelBrandIcon
                                                  provider={resolvedProvider}
                                                  modelId={resolvedModel}
                                                  size={12}
                                                />
                                                <span data-i18n-ignore="true" className="font-mono text-[11px]">
                                                  {resolvedModel || resolvedProvider}
                                                  {resolvedEffortLabel ? ` · ${resolvedEffortLabel}` : ""}
                                                </span>
                                              </span>
                                            )}
                                            {!isUser && msgUsage && compactTok && (
                                              <span
                                                className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-muted-foreground/80"
                                                title={buildMessageUsageTitle(msgUsage, t)}
                                              >
                                                <span>{compactTok} tok</span>
                                                {hasSpeed && (
                                                  <span className="text-muted-meta">
                                                    · {msgUsage.tokensPerSecond!.toFixed(1)} tok/s
                                                  </span>
                                                )}
                                              </span>
                                            )}
                                            <span className="text-muted-meta tabular-nums">
                                              {formatTime(msg.createdAt)}
                                            </span>
                                          </MessageHeader>
                                        )
                                      })()}
                                      {msg.role === "assistant" && msg.processTurnId && msg.processTurnId !== live?.processTurnId && (
                                        <TaskBotProcessView book={processes} turnId={msg.processTurnId} answer={msg.content} />
                                      )}
                                      {!isUser && msg.plan && msg.plan.steps.length > 0 && (
                                        <MessagePlanArchiveBar plan={msg.plan} />
                                      )}
                                      {(msg.content.trim().length > 0 || parseMessageQuoteRef(msg.quote)) && (
                                        <Bubble
                                          variant={isUser ? "secondary" : "ghost"}
                                          align={isUser ? "end" : "start"}
                                          className={cn(
                                            !isUser && "max-w-full",
                                            highlightedQuoteMessageId === msg.id &&
                                              "ring-2 ring-primary/40 transition-shadow"
                                          )}
                                        >
                                          <BubbleContent className={cn(!isUser && "w-full", "flex flex-col gap-2")}>
                                            {(() => {
                                              const parsedQuote = parseMessageQuoteRef(msg.quote)
                                              if (!parsedQuote) return null
                                              return (
                                                <MessageQuoteBubbleBlock
                                                  quote={parsedQuote}
                                                  variant={isUser ? "user-bubble" : "surface"}
                                                  onClick={handleJumpToTaskBotQuote}
                                                />
                                              )
                                            })()}
                                            {msg.content.trim().length > 0 && (
                                              <MarkdownContent
                                                imageBotId={activeBot?.id}
                                                messageId={msg.id}
                                                threadId={activeBotChatThread?.id}
                                                returnedAttachments={msg.returnedAttachments}
                                                content={msg.content}
                                                onOpenFileLink={handleOpenBotFileLink}
                                                renderFileLink={renderBotFileLink}
                                              />
                                            )}
                                          </BubbleContent>
                                        </Bubble>
                                      )}
                                      {Array.isArray(msg.attachments) &&
                                        msg.attachments.length > 0 && (
                                          <BotMessageAttachments
                                            scopeId={activeBot.id}
                                            sourcePrefix="tb-att"
                                            attachments={msg.attachments}
                                            align={isUser ? "end" : "start"}
                                            getCachedImageUrl={getCachedTaskBotAttachmentBlobUrl}
                                            loadImageUrl={loadTaskBotAttachmentBlobUrl}
                                            downloadAttachment={gatewayApi.downloadTaskBotAttachment}
                                            onPreviewImage={(url, name) =>
                                              setPreviewImage({ url, name })
                                            }
                                            onOpenFile={openPluginViewerModal}
                                            onOpenOfficeAttachment={
                                              effectiveOfficeFilePreview
                                                ? (att) =>
                                                    effectiveOfficeFilePreview({
                                                      botId: activeBot.id,
                                                      scope: inferBotAttachmentScope(att.relativePath),
                                                      relativePath: att.relativePath ?? "",
                                                      displayName: att.originalName,
                                                      attachmentId: att.id,
                                                      sizeBytes: att.size,
                                                    })
                                                : undefined
                                            }
                                          />
                                        )}
                                      {retList.length > 0 && (
                                        <SessionReturnedAttachmentsCard
                                          attachments={retList}
                                          truncatedCount={msg.returnedAttachmentsTruncatedCount}
                                          onPreview={(att) =>
                                            handleOpenBotFileLink(returnedFileSource(att)?.path ?? att.relativePath, att.name, { messageId: msg.id, threadId: activeBotChatThread?.id })
                                          }
                                          onDownload={(att: SessionReturnedAttachment) => {
                                            const scope =
                                              att.scope === "taskbot_output"
                                                ? "home"
                                                : "workspace"
                                            const downloadPath =
                                              att.scope === "taskbot_output" &&
                                              !att.relativePath.startsWith("outputs/")
                                                ? `outputs/${att.relativePath}`
                                                : att.relativePath
                                            void gatewayApi
                                              .downloadTaskBotFile(
                                                activeBot.id,
                                                scope,
                                                downloadPath
                                              )
                                              .then((blob) => {
                                                const url = URL.createObjectURL(blob)
                                                const a = document.createElement("a")
                                                a.href = url
                                                a.download = att.name
                                                document.body.appendChild(a)
                                                a.click()
                                                a.remove()
                                                window.setTimeout(
                                                  () => URL.revokeObjectURL(url),
                                                  1000
                                                )
                                              })
                                              .catch(() => {
                                                handleOpenBotFileLink(
                                                  returnedFileSource(att)?.path ?? att.relativePath,
                                                  att.name,
                                                  { messageId: msg.id, threadId: activeBotChatThread?.id }
                                                )
                                              })
                                          }}
                                        />
                                      )}
                                      {!isUser && Array.isArray(msg.groupDispatches) && msg.groupDispatches.length > 0 && (
                                        <TaskBotGroupDispatchCards
                                          botId={activeBot.id}
                                          messageId={msg.id}
                                          proposals={msg.groupDispatches}
                                          messageAttachments={msg.attachments}
                                          groups={dispatchGroups ?? []}
                                          onProposalUpdated={handleProposalUpdated}
                                          onOpenDispatchPicker={openDispatchPickerForProposal}
                                          onOpenGroup={handleJumpToDispatchGroup}
                                        />
                                      )}
                                      {!isUser && msg.memoryTrace && (
                                        <MemoryRecallTraceBar trace={msg.memoryTrace} />
                                      )}
                                      {!isUser && msg.memoryCapture && (
                                        <ChatMemoryCaptureCapsule event={msg.memoryCapture} />
                                      )}
                                      {(msg.content.trim().length > 0 ||
                                        (msg.role === "assistant" && !!msg.returnedAttachments?.length) ||
                                        (Array.isArray(msg.attachments) && msg.attachments.length > 0)) && (
                                        <div
                                          data-slot="message-actions"
                                          className="flex flex-wrap items-center gap-1 pt-0.5 opacity-80 transition-opacity focus-within:opacity-100 sm:opacity-50 sm:group-hover/message:opacity-100 sm:hover:opacity-100"
                                        >
                                          <Button
                                            type="button"
                                            size="xs"
                                            variant="ghost"
                                            title="引用" aria-label="引用"
                                            onClick={() => {
                                              const hasImage = Array.isArray(msg.attachments)
                                                ? msg.attachments.some(
                                                    (att) =>
                                                      att.kind === "image" ||
                                                      (att.mimeType ?? "").startsWith("image/")
                                                  )
                                                : false
                                              const hasFile = Array.isArray(msg.attachments)
                                                ? msg.attachments.some(
                                                    (att) =>
                                                      att.kind !== "image" &&
                                                      !(att.mimeType ?? "").startsWith("image/")
                                                  )
                                                : false
                                              const excerpt = normalizeQuoteExcerpt(msg.content, {
                                                hasImage,
                                                hasFile,
                                              })
                                              if (!excerpt) return
                                              setQuoteDrafts((prev) =>
                                                setQuoteDraftForTarget(prev, "taskbot", activeBot.id, {
                                                  messageId: msg.id,
                                                  senderRole: isUser ? "user" : "bot",
                                                  senderName: isUser ? "我" : activeBot.name,
                                                  excerpt,
                                                })
                                              )
                                              window.requestAnimationFrame(() => {
                                                composerTextareaRef.current?.focus()
                                              })
                                            }}
                                          >
                                            <QuoteIcon className="size-3" />
                                          </Button>
                                          {msg.content.trim().length > 0 && (
                                            <SideChatHoverQuoteButton
                                              onClick={() => {
                                                const hasImage = Array.isArray(msg.attachments)
                                                  ? msg.attachments.some(
                                                      (att) =>
                                                        att.kind === "image" ||
                                                        (att.mimeType ?? "").startsWith("image/")
                                                    )
                                                  : false
                                                const hasFile = Array.isArray(msg.attachments)
                                                  ? msg.attachments.some(
                                                      (att) =>
                                                        att.kind !== "image" &&
                                                        !(att.mimeType ?? "").startsWith("image/")
                                                    )
                                                  : false
                                                const excerpt = normalizeQuoteExcerpt(msg.content, {
                                                  hasImage,
                                                  hasFile,
                                                })
                                                if (!excerpt) return
                                                sideChat.openWithDraftAndQuote({
                                                  scope: {
                                                    scopeType: "taskbot",
                                                    scopeId: activeBot.id,
                                                    threadId: "primary",
                                                  },
                                                  quote: {
                                                    kind: "taskbot_message",
                                                    messageId: msg.id,
                                                    senderName: isUser ? "我" : activeBot.name,
                                                    excerpt,
                                                  },
                                                })
                                                openSideChatWithFocus()
                                              }}
                                            />
                                          )}
                                          <CopyMessageAction text={msg.content} />
                                          {isUser && <EditMessageAction text={msg.content} />}
                                          {msg.content.trim().length > 0 && (
                                            <Button
                                              type="button"
                                              size="xs"
                                              variant="ghost"
                                              title="记住此结论" aria-label="记住此结论"
                                              onClick={() =>
                                                setRememberTarget({
                                                  rawText: msg.content,
                                                  messageId: msg.id,
                                                })
                                              }
                                            >
                                              <BookmarkPlusIcon className="size-3" />
                                            </Button>
                                          )}
                                          <Button
                                            type="button"
                                            size="xs"
                                            variant="ghost"
                                            title="转发到协作群" aria-label="转发到协作群"
                                            onClick={(e) =>
                                              setDispatchTarget({
                                                draftKey: `msg:${msg.id}`,
                                                savedDraft: dispatchDraftsRef.current.get(`msg:${msg.id}`),
                                                triggerSource: "manual",
                                                anchorEl: e.currentTarget,
                                                messageId: msg.id,
                                                content: msg.content,
                                                attachments: msg.attachments,
                                                returnedAttachments: msg.role === "assistant" ? parseSessionReturnedAttachments(msg.returnedAttachments) : undefined,
                                              })
                                            }
                                          >
                                            <SendIcon className="size-3" />
                                          </Button>
                                        </div>
                                      )}
                                    </MessageContent>
                                  </Message>
                                  {isUser && msg.processTurnId && msg.processTurnId !== live?.processTurnId && !answeredTurns.has(msg.processTurnId) && (
                                    <TaskBotProcessView book={processes} turnId={msg.processTurnId} />
                                  )}
                                </MessageScrollerItem>
                                {isResetBoundary && (
                                  <MessageScrollerItem messageId={`ctx-reset-${msg.id}`}>
                                    <Marker
                                      variant="separator"
                                      className="my-3 px-2 text-xs text-muted-foreground"
                                    >
                                      <MarkerContent>{contextBoundaryLabel}</MarkerContent>
                                    </Marker>
                                  </MessageScrollerItem>
                                )}
                                </React.Fragment>
                              )
                            })
                          )}

                          {/* 待确认任务条 */}
                          {pendingTasks.map((task) => (
                            <MessageScrollerItem key={task.id} messageId={`pending-${task.id}`}>
                              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted/60 px-4 py-3">
                                <div className="flex min-w-0 flex-col gap-0.5">
                                  <span className="text-xs text-muted-foreground">待确认方案</span>
                                  <span className="truncate text-sm font-medium">{task.title}</span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <Button
                                    size="xs"
                                    onClick={() => handleTaskAction(task.id, "confirm")}
                                  >
                                    <CheckIcon data-icon="inline-start" />
                                    确认执行
                                  </Button>
                                  <Button
                                    size="xs"
                                    variant="secondary"
                                    onClick={() => handleTaskAction(task.id, "revise")}
                                  >
                                    <RotateCcwIcon data-icon="inline-start" />
                                    退回修改
                                  </Button>
                                  {canReplayTaskWebhook(activeBot, task) && (
                                    <Button
                                      size="xs"
                                      variant="secondary"
                                      disabled={replayingTaskId === task.id}
                                      onClick={() => void handleReplayPendingTaskWebhook(task.id)}
                                    >
                                      {replayingTaskId === task.id ? (
                                        <Spinner data-icon="inline-start" />
                                      ) : (
                                        <RotateCcwIcon data-icon="inline-start" />
                                      )}
                                      重放 Webhook
                                    </Button>
                                  )}
                                </div>
                              </div>
                            </MessageScrollerItem>
                          ))}

                          {/* 实时执行 Trace */}
                          {live && (
                            <MessageScrollerItem messageId="taskbot-live" className="rc-stream-arrive">
                              <div className="flex flex-col gap-2 rounded-xl bg-muted/50 px-4 py-3">
                                <div className="flex items-start gap-2 text-sm font-medium text-foreground">
                                  <Spinner className="mt-0.5 size-3.5 shrink-0" />
                                  <AiShimmerStatus
                                    running
                                    stageKey={live.label || live.processTurnId || "working"}
                                    label={live.processTurnId || live.steps?.length ? activeBot.name : live.label || (isEnglish ? "Working…" : "正在处理中…")}
                                    className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]"
                                  />
                                </div>
                                {live.processTurnId ? (
                                  <TaskBotProcessView book={processes} live turnId={live.processTurnId} />
                                ) : (
                                  <>
                                    {live.steps?.map((step, i) => (
                                      <TraceLiveStepRow
                                        wrap
                                        key={step.id || i}
                                        cacheKey={`tb:${activeBot.id}:${live.taskId || live.kind}:${step.id || i}`}
                                        title={step.title}
                                        status={step.status}
                                        explicitTime={step.at || step.time || step.timestamp}
                                        fallbackIso={live.updatedAt}
                                      />
                                    ))}
                                    {live.reasoning && live.reasoning !== live.preview && (
                                      <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{live.reasoning}</p>
                                    )}
                                    {live.preview && <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{live.preview}</p>}
                                  </>
                                )}
                              </div>
                            </MessageScrollerItem>
                          )}
                        </MessageScrollerContent>
                      </MessageScrollerViewport>
                      <MessageScrollerButton />
                    </MessageScroller>
                  </MessageScrollerProvider>
              </EditMessageContext.Provider>
                </div>

                <div className="trail-composer mx-auto w-[calc(100%-40px)] max-w-[720px] shrink-0 pt-1 pb-[18px] space-y-2">
                  {forgetQuery && activeBot && (
                    <ChatForgetCandidatesCapsule
                      query={forgetQuery}
                      channel="session"
                      botId={activeBot.id}
                      projectId={effectiveProjectId}
                      onDismiss={() => setForgetQuery(null)}
                    />
                  )}
                  <ChatRememberDialog
                    open={Boolean(rememberTarget)}
                    initialRawText={rememberTarget?.rawText ?? ""}
                    channel="session"
                    botId={activeBot?.id}
                    projectId={effectiveProjectId}
                    messageId={rememberTarget?.messageId}
                    onOpenChange={(open) => {
                      if (!open) setRememberTarget(null)
                    }}
                  />
                  <TaskBotGroupDispatchPopover
                    open={Boolean(dispatchTarget)}
                    botId={activeBot?.id}
                    threadId={activeBotChatThread?.id}
                    target={dispatchTarget}
                    cachedGroups={dispatchGroups}
                    loadGroups={loadDispatchGroups}
                    savedDraft={dispatchTarget?.savedDraft ?? null}
                    scrollContainerRef={chatViewportRef}
                    onSaveDraft={saveDispatchDraft}
                    onClearDraft={clearDispatchDraft}
                    onGroupsLoaded={handleGroupsLoaded}
                    onProposalUpdated={handleProposalUpdated}
                    onOpenGroup={handleJumpToDispatchGroup}
                    onOpenChange={handleDispatchOpenChange}
                  />
                  <ComputerUseInlineCard
                    capabilityStatus={computerUse.capabilityStatus}
                    open={browserOpen}
                    snapshot={computerUse.snapshot}
                    onViewScreen={openBrowserPanel}
                    onTakeoverAndOpen={computerUse.openAndTakeover}
                  />
                  {waitingInputs.length > 0 && (
                    <div className="flex flex-col gap-2">
                      {waitingInputs.map((item) => (
                        <SessionInputRequestCard
                          key={item.request.id}
                          request={item.request}
                          actorName={activeBot.name}
                          badgeLabel="待你回答"
                          contextLabel={item.kind === "task" ? item.taskTitle : undefined}
                          onSubmitResolve={async (requestId, answers, opts) => {
                            if (item.kind === "task" && item.taskId) {
                              await gatewayApi.resolveTaskBotTaskInput(
                                activeBot.id,
                                item.taskId,
                                requestId,
                                answers,
                                opts
                              )
                            } else {
                              await gatewayApi.resolveTaskBotChatInput(
                                activeBot.id,
                                requestId,
                                answers,
                                opts
                              )
                            }
                          }}
                          onResolved={async () => {
                            await Promise.all([loadChat(activeBot.id, true), onRefreshBots()])
                          }}
                        />
                      ))}
                    </div>
                  )}
                  <ChatApprovalBar items={waitingApprovals} />
                  {deliveryReceipt && (
                    <div
                      role="status"
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-xs",
                        deliveryReceipt.tone === "info"
                          ? "bg-primary/10 text-primary"
                          : "bg-warning-soft text-warning-foreground"
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium">{t(deliveryReceipt.text)}</span>
                        {typeof deliveryReceipt.queuedCount === "number" &&
                          deliveryReceipt.queuedCount > 0 && (
                            <span className="shrink-0 opacity-80">
                              {t(`等待排队：${deliveryReceipt.queuedCount} 条`)}
                            </span>
                          )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setDeliveryReceipt(null)}
                        aria-label={t("关闭提示")}
                        className="shrink-0 rounded-md p-0.5 opacity-70 transition-opacity hover:opacity-100"
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    </div>
                  )}
                  <TaskBotLivePlanDock
                    plan={live?.plan}
                    open={planExpanded}
                    onOpenChange={setPlanExpanded}
                  />
                  {isCurrentlyBusy && !officeProfileOnly && (
                    <div className="flex items-center justify-between gap-2 rounded-xl bg-foreground/[0.035] px-3 py-1.5 text-xs dark:bg-white/[0.045]">
                      <span className="min-w-0 truncate text-muted-foreground">
                        {t("当前正在执行主线任务，可先在旁聊中单独提问")}
                      </span>
                      <button
                        type="button"
                        onClick={openSideChatWithFocus}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md bg-[color-mix(in_srgb,var(--primary)_12%,transparent)] px-2 py-0.5 text-[11.5px] font-medium text-primary transition-colors hover:bg-[color-mix(in_srgb,var(--primary)_18%,transparent)]"
                      >
                        <MessageCircleDashedIcon className="size-3 shrink-0" />
                        {t("旁问一句（不打断）")}
                      </button>
                    </div>
                  )}
                  {isProjectBindingInvalid && (
                    <Alert
                      ref={invalidProjectAlertRef}
                      variant="warning"
                      aria-live="polite"
                      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 [&>svg]:text-warning-foreground"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning-foreground" />
                        <AlertDescription className="min-w-0 text-xs text-warning-foreground">
                          {effectiveMemoryProject?.invalidReason === "project_forbidden"
                            ? effectiveMemoryProject.name
                              ? `无权访问原关联项目「${effectiveMemoryProject.name}」，已暂停加载该项目记忆。`
                              : "无权访问原关联项目，已暂停加载该项目记忆。"
                            : "原关联项目已不可用，已暂停加载该项目记忆。"}
                        </AlertDescription>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="secondary"
                          disabled={switchingProject}
                          className="border-warning-border bg-card text-foreground"
                          onClick={() => {
                            setProjectCacheVersion((v) => v + 1)
                            setProjectPickerOpen(true)
                          }}
                        >
                          重新选择
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={switchingProject}
                          className="text-warning-foreground hover:bg-warning-border/25"
                          onClick={() => handleRequestProjectSwitch({ kind: "clear" })}
                        >
                          切回无项目
                        </Button>
                      </div>
                    </Alert>
                  )}
                  {pendingQuote && (
                    <div className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-info/10 px-3 py-1.5 text-xs text-info">
                      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                        <PaperclipIcon className="size-3.5 shrink-0" />
                        <span className="truncate">引用汇报：《{pendingQuote.title}》</span>
                      </span>
                      <button
                        type="button"
                        aria-label="取消引用汇报"
                        onClick={() => setPendingQuote(null)}
                        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-black/10 dark:hover:bg-white/10 max-sm:min-h-[44px] max-sm:min-w-[44px]"
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    </div>
                  )}
                  <PendingAttachmentsStrip
                    files={pendingFiles}
                    onRemove={(idx, removedFile) => {
                      setPreviewImage((prev) =>
                        prev?.pendingFile === removedFile ? null : prev
                      )
                      setPendingFiles((prev) => prev.filter((_, i) => i !== idx))
                    }}
                    onPreviewImage={(payload) =>
                      setPreviewImage({
                        url: payload.url,
                        name: payload.name,
                        pendingFile: payload.file,
                      })
                    }
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    className="sr-only"
                    tabIndex={-1}
                    onChange={(e) => {
                      if (e.target.files) appendFiles(e.target.files)
                      e.target.value = ""
                    }}
                  />
                  <ConsoleErrorBoundary
                    scope="composer"
                    variant="inline"
                    resetKeys={[activeBot.id]}
                    getDraftText={getDraftText}
                  >
                  <ComposerShell
                    busy={isCurrentlyBusy}
                    dragActive={composerDragActive}
                    recoil={sendFeedback.recoiling}
                    onDragOver={(e) => {
                      if (!Array.from(e.dataTransfer?.types || []).includes("Files")) return
                      e.preventDefault()
                      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"
                      if (!composerDragActive) setComposerDragActive(true)
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setComposerDragActive(false)
                      }
                    }}
                    onDrop={(e) => {
                      setComposerDragActive(false)
                      if (!Array.from(e.dataTransfer?.types || []).includes("Files")) return
                      e.preventDefault()
                      const { folderPaths, attachmentFiles } = resolveDropPayload(e.dataTransfer)
                      if (folderPaths.length > 0) {
                        applyFolderPathsToTextarea({
                          textarea: composerTextareaRef.current,
                          currentDraft: draft,
                          folderPaths,
                          setDraft,
                        })
                      }
                      if (attachmentFiles.length > 0) appendFiles(attachmentFiles)
                    }}
                  >
                  <InputGroup
                    ref={composerAnchorRef}
                    className="h-auto flex-col items-stretch border-0 bg-transparent shadow-none ring-0 focus-within:border-transparent focus-within:ring-0 has-[[data-slot=input-group-control]:focus-visible]:shadow-none dark:bg-transparent"
                  >
                    {reedit.bar}
                    {activeBotQuote && (
                      <div className="px-3 pt-2">
                        <MessageQuoteDraftBar
                          quote={activeBotQuote}
                          onCancel={() =>
                            setQuoteDrafts((prev) =>
                              clearQuoteDraftForTarget(prev, "taskbot", activeBot.id)
                            )
                          }
                        />
                      </div>
                    )}
                    <InputGroupTextarea
                      ref={composerTextareaRef}
                      rows={1}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onCompositionStart={sendReadyPulse.onCompositionStart}
                      onCompositionEnd={(e) =>
                        sendReadyPulse.onCompositionEnd(
                          e.currentTarget.value.trim().length > 0 || pendingFiles.length > 0
                        )
                      }
                      onPaste={handlePaste}
                      onKeyDown={(e) => {
                        if (e.key === "Escape" && activeBotQuote) {
                          e.preventDefault()
                          setQuoteDrafts((prev) =>
                            clearQuoteDraftForTarget(prev, "taskbot", activeBot.id)
                          )
                          return
                        }
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          void handleSend()
                        }
                      }}
                      placeholder={
                        isWaitingApproval
                          ? `${activeBot.name} 正在等待审批，此时发送的消息将排队执行，支持粘贴图片或附件`
                          : isWaitingInput
                            ? `${activeBot.name} 正在等待你回答上方问题，此时发送的消息将排队执行`
                            : isCurrentlyBusy
                              ? `${activeBot.name} 正在执行中，可随时插话或排队，支持粘贴图片或附件`
                              : `给 ${activeBot.name} 发送消息，支持粘贴图片或附件，Enter 发送`
                      }
                      className="max-h-36 min-h-11 resize-none px-4 pt-3 pb-1 text-[14px] leading-[22px] tracking-normal md:min-h-14 md:pt-[18px]"
                    />
                    <ComposerUrlStrip text={draft} />
                    <InputGroupAddon align="block-end" className="justify-between gap-1.5 px-3 pb-2.5">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                disabled={sending}
                                onClick={() => fileInputRef.current?.click()}
                                aria-label="添加附件"
                              />
                            }
                          >
                            <PaperclipIcon />
                          </TooltipTrigger>
                          <TooltipContent side="top">添加附件（最多 20 个）</TooltipContent>
                        </Tooltip>
                        <ModelPickerPopover
                          catalog={catalog}
                          value={editModelVal}
                          disabled={Boolean(pendingModel) || savingConfig}
                          triggerClassName="max-w-[132px] sm:max-w-72"
                          onChange={handleQuickModelChange}
                        />
                        <TaskBotProjectPickerPopover
                          botId={activeBot.id}
                          effectiveProject={effectiveMemoryProject}
                          submitting={switchingProject}
                          disabled={sending || interrupting}
                          open={projectPickerOpen}
                          onOpenChange={setProjectPickerOpen}
                          cacheVersion={projectCacheVersion}
                          onProjectsLoaded={(items) => setKnownProjectsCount(items.length)}
                          onSelectProject={(project) =>
                            handleRequestProjectSwitch({ kind: "bind", project })
                          }
                          onClearProject={() => handleRequestProjectSwitch({ kind: "clear" })}
                        />
                      </div>
                      {(() => {
                        const hasDraftOrFiles = Boolean(draft.trim()) || pendingFiles.length > 0
                        const showStopOnly = isCurrentlyBusy && !hasDraftOrFiles
                        return (
                          <div className="flex items-center gap-1.5">
                            {!showStopOnly && isCurrentlyBusy && (
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="secondary"
                                      disabled={!hasDraftOrFiles || sending || interrupting}
                                      onClick={() => void handleSend({ interrupt: true })}
                                      className="rc-composer-aux-enter h-7 border-destructive/35 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                                    />
                                  }
                                >
                                  <SquareIcon className="mr-1 size-3 fill-current" />
                                  打断并发送
                                </TooltipTrigger>
                                <TooltipContent side="top">
                                  强制中断当前执行，并立即发送本条消息
                                </TooltipContent>
                              </Tooltip>
                            )}
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <MorphButton
                                    type="button"
                                    size="icon-sm"
                                    variant={showStopOnly ? "destructive" : "default"}
                                    stateKey={
                                      showStopOnly
                                        ? interrupting
                                          ? "stopping"
                                          : "stop"
                                        : sending
                                          ? "sending"
                                          : "send"
                                    }
                                    disabled={
                                      showStopOnly
                                        ? interrupting
                                        : !hasDraftOrFiles || sending || interrupting
                                    }
                                    onClick={showStopOnly ? handleInterrupt : () => void handleSend()}
                                    className={!showStopOnly ? sendReadyPulse.pulseClassName || undefined : undefined}
                                    aria-label={
                                      showStopOnly
                                        ? t("停止当前执行")
                                        : isCurrentlyBusy
                                          ? t("插话发送")
                                          : t("发送")
                                    }
                                  >
                                    {showStopOnly ? (
                                      interrupting ? (
                                        <Spinner />
                                      ) : (
                                        <SquareIcon />
                                      )
                                    ) : sending ? (
                                      <Spinner />
                                    ) : (
                                      <ArrowUpIcon className={sendFeedback.launchClassName || undefined} />
                                    )}
                                  </MorphButton>
                                }
                              />
                              <TooltipContent side="top">
                                {showStopOnly
                                  ? "停止当前执行"
                                  : isCurrentlyBusy
                                    ? t("插话发送")
                                    : t("发送")}
                              </TooltipContent>
                            </Tooltip>
                          </div>
                        )
                      })()}
                    </InputGroupAddon>
                  </InputGroup>
                  </ComposerShell>
                  </ConsoleErrorBoundary>
                </div>
              </>
            )}

            {subTab === "worklog" && (
              <TaskBotWorklogPanel bot={activeBot} isBusy={isCurrentlyBusy} />
            )}

            {subTab === "automation" && (
              <ScrollArea className="min-h-0 flex-1 px-5 py-5">
                <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 pb-8">
                  <TaskBotHeartbeatPanel
                    bot={activeBot}
                    onUpdated={async () => {
                      await Promise.all([onRefreshBots(), loadChat(activeBot.id, true), loadFiles(activeBot.id)])
                    }}
                  />
                  <div className="pt-5">
                    <TargetSchedulesListSection
                      targetKind="taskbot"
                      targetId={activeBot.id}
                      targetName={activeBot.name}
                      onChanged={() => {
                        void onRefreshBots()
                        void loadChat(activeBot.id, true)
                      }}
                    />
                  </div>
                </div>
              </ScrollArea>
            )}

            {subTab === "brain" && (
              <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Tabs
                    value={activeBrainTab}
                    onValueChange={(v) => setActiveBrainTab(v as BrainTabKey)}
                  >
                    <TabsList>
                      <TabsTrigger value="skills">
                        技能卡片{(activeBot.skills?.length ?? 0) > 0 ? ` (${activeBot.skills!.length})` : ""}
                      </TabsTrigger>
                      <TabsTrigger value="identity">IDENTITY.md</TabsTrigger>
                      <TabsTrigger value="soul">SOUL.md</TabsTrigger>
                      <TabsTrigger value="memory">MEMORY.md</TabsTrigger>
                      <TabsTrigger value="heartbeat">HEARTBEAT.md</TabsTrigger>
                    </TabsList>
                  </Tabs>

                  {activeBrainTab !== "skills" && (
                    <div className="flex items-center gap-2">
                      <TrailSegmented<"preview" | "edit">
                        aria-label="文档视图模式"
                        layoutId="taskbot-brain-view-mode"
                        value={brainViewMode}
                        onValueChange={setBrainViewMode}
                        options={[
                          { value: "preview", label: "预览", icon: <EyeIcon className="size-3.5" /> },
                          { value: "edit", label: "编辑", icon: <PencilIcon className="size-3.5" /> },
                        ]}
                      />
                      <Button size="sm" onClick={handleSaveBrain} disabled={savingBrain}>
                        {savingBrain ? <Spinner data-icon="inline-start" /> : <SaveIcon data-icon="inline-start" />}
                        保存
                      </Button>
                    </div>
                  )}
                </div>

                {activeBrainTab === "skills" ? (
                  <ScrollArea className="min-h-0 flex-1 rounded-xl bg-muted/30 p-5">
                    <div className="mx-auto max-w-3xl">
                      <TaskBotSkillsPanel
                        botId={activeBot.id}
                        botName={activeBot.name}
                        skills={activeBot.skills ?? []}
                        onUpdated={() => void onRefreshBots()}
                      />
                    </div>
                  </ScrollArea>
                ) : brainViewMode === "preview" ? (
                  <ScrollArea className="min-h-0 flex-1 rounded-xl bg-muted/35 p-5">
                    <div className="mx-auto flex max-w-3xl flex-col gap-4">
                      {activeBrainFile === "identity" && (activeBot.skills?.length ?? 0) > 0 && (
                        <Surface elevation="l2" radius="2xl" className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                          <TaskBotSkillPills
                            skills={activeBot.skills}
                            maxVisible={8}
                            onClick={() => setActiveBrainTab("skills")}
                          />
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => setActiveBrainTab("skills")}
                          >
                            管理技能
                          </Button>
                        </Surface>
                      )}
                      <MarkdownContent
                        content={brainFiles[activeBrainFile] || "_当前档案为空_"}
                        onOpenFileLink={handleOpenBotFileLink}
                      />
                    </div>
                  </ScrollArea>
                ) : (
                  <Textarea
                    value={brainFiles[activeBrainFile]}
                    onChange={(e) =>
                      setBrainFiles((prev) => ({
                        ...prev,
                        [activeBrainFile]: e.target.value,
                      }))
                    }
                    className="min-h-0 flex-1 resize-none rounded-xl bg-card p-4 font-mono text-sm leading-relaxed"
                  />
                )}
              </div>
            )}

            {subTab === "settings" && (() => {
              const configuredStatesCount = AVATAR_STATE_ORDER.filter((key) =>
                Boolean(activeBot.avatar?.states?.[key]?.mediaUrl)
              ).length
              const activePresetMatch = presetAvatars.find(
                (p) => p.mediaUrl && p.mediaUrl === activeBot.avatar?.mediaUrl
              )
              const avatarSummaryLabel = activePresetMatch
                ? `内置形象「${activePresetMatch.name}」`
                : activeBot.avatar?.mediaUrl
                  ? "已上传自定义主头像"
                  : "默认矢量形象"
              const identityEffortLabel = formatReasoningEffortLabel(editModelVal.reasoningEffort)
              const identityModelLabel = editModelVal.model || activeBot.provider
              return (
                <div className="flex min-h-0 flex-1 flex-col">
                  <ScrollArea className="min-h-0 flex-1 px-5 py-6">
                    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4.5 pb-6">
                      <form
                        id="taskbot-settings-form"
                        onSubmit={handleSaveConfig}
                        className="flex flex-col gap-4.5"
                      >
                      {/* 1. 首屏紧凑身份概览条：头像 + 运行态 + 启用开关 */}
                      <section className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-2xl)] bg-[var(--surface-l2)] px-5 py-4 shadow-[var(--rc-elev-l2)]">
                        <div className="flex min-w-0 items-center gap-3.5">
                          <BotAvatar
                            avatar={activeBot.avatar}
                            seed={activeBot.id}
                            size="lg"
                            className="rounded-xl"
                          />
                          <div className="flex min-w-0 flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-base font-semibold tracking-tight text-foreground">
                                {editName.trim() || activeBot.name}
                              </span>
                              <StatusDot tone={editEnabled ? "success" : "warning"}>{editEnabled ? "运行中" : "已暂停"}</StatusDot>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                              <span className="font-mono">{identityModelLabel}</span>
                              {identityEffortLabel && <span>· 推理 {identityEffortLabel}</span>}
                              {activeBot.modelGroupName && <span>{t(`· 跟随分组「${activeBot.modelGroupName}」`)}</span>}
                              <span>·</span>
                              <button
                                type="button"
                                onClick={handleJumpToAppearance}
                                className="text-foreground underline underline-offset-2 hover:text-primary"
                              >
                                更换形象
                              </button>
                            </div>
                          </div>
                        </div>

                        <label
                          htmlFor="tb-enabled"
                          className="flex cursor-pointer items-center gap-2.5 rounded-full bg-muted/75 px-3 py-1.5 text-xs font-medium text-foreground select-none max-sm:min-h-[44px]"
                        >
                          <span>{officeProfileOnly ? "启用员工" : "启用智能体"}</span>
                          <Switch
                            id="tb-enabled"
                            checked={editEnabled}
                            onCheckedChange={setEditEnabled}
                          />
                        </label>
                      </section>

                      <DispatchPolicyEditor key={activeBot.id} groups={groups} value={policy} onChange={setPolicy} />
                      {/* 2. 首屏核心配置区：模型与推理强度 + 名称/工作区/职责 */}
                      <section className="overflow-hidden rounded-[var(--radius-2xl)] bg-[var(--surface-l2)] shadow-[var(--rc-elev-l2)]">
                        <div className="px-5 py-3.5">
                          <h2 className="text-sm font-semibold text-foreground">核心配置</h2>
                          {!officeProfileOnly && (
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              配置智能体的驱动模型、授权工作目录与职责定位。
                            </p>
                          )}
                        </div>
                        <div className="flex flex-col gap-4 p-5">
                          <Field className="gap-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <FieldLabel>模型与推理强度</FieldLabel>
                              {!officeProfileOnly && (
                                <span className="text-[11px] text-muted-foreground">
                                  点击上方切换模型，下方可直接调节推理强度
                                </span>
                              )}
                            </div>
                            <ModelPickerPopover
                              catalog={catalog}
                              value={editModelVal}
                              onChange={setEditModelVal}
                              triggerVariant="field"
                              inlineRuntimeControls
                              showServiceTier={false}
                              disabled={savingModel || (catalog.length === 0 && !editModelVal.model)}
                            />
                          </Field>

                          <div className={cn("grid grid-cols-1 gap-4", !officeProfileOnly && "sm:grid-cols-2")}>
                            <Field className="gap-1.5">
                              <FieldLabel htmlFor="tb-name">名称</FieldLabel>
                              <Input
                                id="tb-name"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                placeholder={officeProfileOnly ? "输入员工名称" : "输入智能体名称"}
                                required
                                className="h-9 bg-background max-sm:min-h-[44px]"
                              />
                            </Field>
                            {!officeProfileOnly && (
                              <Field className="gap-1.5">
                                <FieldLabel htmlFor="tb-workspace">绑定项目目录（可选）</FieldLabel>
                                <WorkspacePathField
                                  key={activeBot.id}
                                  inputId="tb-workspace"
                                  value={editWorkspace}
                                  onChange={setEditWorkspace}
                                  recentWorkspaces={recentBotWorkspaces}
                                  placeholder="留空为通用对话；可选授权项目目录"
                                />
                              </Field>
                            )}
                          </div>

                          <Field className="gap-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <FieldLabel htmlFor="tb-desc">职责说明</FieldLabel>
                              <span className="text-[11px] tabular-nums text-muted-foreground">
                                {editDesc.length} 字
                              </span>
                            </div>
                            <Textarea
                              id="tb-desc"
                              rows={3}
                              value={editDesc}
                              onChange={(e) => setEditDesc(e.target.value)}
                              placeholder={officeProfileOnly ? "描述该员工的专长领域与协作边界…" : "描述该智能体的专长领域与协作边界…"}
                              className="bg-background leading-relaxed"
                            />
                          </Field>

                          <Field className="gap-1.5">
                            <FieldLabel>标签</FieldLabel>
                            <TaskBotTagChipsEditor
                              tags={editTags}
                              allBots={sidebarBots}
                              disabled={savingConfig}
                              onChangeTags={setEditTags}
                            />
                          </Field>

                          <Field className="gap-2">
                            <FieldLabel>操作审批策略</FieldLabel>
                            <div
                              role="radiogroup"
                              aria-label="操作审批策略"
                              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                            >
                              {TASKBOT_PERMISSION_OPTIONS.map((opt) => {
                                const selected = editPermissionMode === opt.value
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    onClick={() => setEditPermissionMode(opt.value)}
                                    className={cn(
                                      "flex cursor-pointer flex-col gap-1 rounded-[10px] px-3 py-2.5 text-left transition-colors",
                                      selected
                                        ? "bg-primary/5 ring-[1.5px] ring-primary"
                                        : "bg-muted/60 hover:bg-muted"
                                    )}
                                  >
                                    <div className="flex items-center justify-between gap-1.5">
                                      <span className="text-xs font-semibold text-foreground">
                                        {opt.label}
                                      </span>
                                      <MetaText className="font-mono">{opt.value}</MetaText>
                                    </div>
                                    <span className="text-[11px] leading-relaxed text-muted-foreground">
                                      {opt.desc}
                                    </span>
                                  </button>
                                )
                              })}
                            </div>
                            <p className="text-xs text-muted-foreground">
                              单聊对话与加入协作群均默认沿用此权限设置；需要人工确认时会在对话底部直接弹出审批条。
                            </p>
                          </Field>
                        </div>
                      </section>
                      </form>

                      {/* 3. 可折叠「形象与动作头像」区（默认收起，不挤占首屏） */}
                      <section
                        ref={appearanceSectionRef}
                        className="overflow-hidden rounded-[var(--radius-2xl)] bg-[var(--surface-l2)] shadow-[var(--rc-elev-l2)]"
                      >
                        <button
                          type="button"
                          aria-expanded={appearanceOpen}
                          onClick={() => setAppearanceOpen((prev) => !prev)}
                          className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-muted/40"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <BotAvatar
                              avatar={activeBot.avatar}
                              seed={activeBot.id}
                              size="md"
                              preferStatic
                            />
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-foreground">
                                形象与动作头像
                              </div>
                              <div className="truncate text-xs text-muted-foreground">
                                {isEnglish
                                  ? `${t(avatarSummaryLabel)} · ${configuredStatesCount}/${AVATAR_STATE_ORDER.length} states configured`
                                  : `${avatarSummaryLabel} · 已配置 ${configuredStatesCount}/${AVATAR_STATE_ORDER.length} 个动作态`}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2.5 text-xs text-muted-foreground">
                            <div className="hidden items-center gap-1 sm:flex" aria-hidden="true">
                              {AVATAR_STATE_ORDER.map((stateKey) => {
                                const ready = Boolean(activeBot.avatar?.states?.[stateKey]?.mediaUrl)
                                return (
                                  <span
                                    key={stateKey}
                                    title={`${AVATAR_STATE_META[stateKey].shortLabel}${ready ? "（已配置）" : "（未配置）"}`}
                                    className={cn(
                                      "grid size-4.5 place-items-center rounded text-[11px] leading-none",
                                      ready
                                        ? "bg-success-soft text-success-foreground"
                                        : "bg-muted/60 text-muted-foreground"
                                    )}
                                  >
                                    {AVATAR_STATE_META[stateKey].shortLabel[0]}
                                  </span>
                                )
                              })}
                            </div>
                            <span>{appearanceOpen ? "收起" : "展开配置"}</span>
                            <ChevronDownIcon
                              className={cn(
                                "size-4 transition-transform duration-200",
                                appearanceOpen && "rotate-180"
                              )}
                            />
                          </div>
                        </button>

                        {appearanceOpen && (
                          <div className="flex flex-col gap-5 p-5">
                            <div className="flex items-center justify-between rounded-lg bg-muted/45 px-3 py-2 text-xs text-muted-foreground">
                              <span>头像与多状态动作修改即时生效，无需点击底部保存。</span>
                            </div>

                            <div className="flex flex-col gap-4 rounded-xl bg-muted/35 p-4">
                              <div className="flex flex-wrap items-center gap-5">
                                <BotAvatar avatar={activeBot.avatar} seed={activeBot.id} size="xl" />
                                <div className="flex min-w-0 flex-1 flex-col gap-2">
                                  <div className="text-sm font-medium">角色主头像</div>
                                  <p className="text-xs text-muted-foreground">
                                    可直接选用内置拟人职能头像，或上传自定义 PNG / JPG / WebP（≤2MB）、GIF（≤5MB）、MP4 / WebM 小视频（≤8MB）。
                                  </p>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <input
                                      ref={avatarFileInputRef}
                                      type="file"
                                      accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm"
                                      hidden
                                      onChange={handleAvatarUpload}
                                    />
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="secondary"
                                      disabled={uploadingAvatar}
                                      onClick={() => avatarFileInputRef.current?.click()}
                                    >
                                      {uploadingAvatar ? (
                                        <Spinner data-icon="inline-start" />
                                      ) : (
                                        <UploadIcon data-icon="inline-start" />
                                      )}
                                      上传头像
                                    </Button>
                                    {activeBot.avatar?.mediaUrl && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        onClick={handleClearCustomAvatar}
                                      >
                                        恢复默认
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              </div>
                              <TaskBotPresetAvatarPicker
                                presets={presetAvatars}
                                currentAvatar={activeBot.avatar}
                                busy={Boolean(applyingPresetId) || uploadingAvatar}
                                onSelect={(preset) => void handleSelectPresetAvatar(preset)}
                              />
                            </div>

                            <TaskBotAvatarStatesEditor bot={activeBot} onUpdated={onRefreshBots} />
                          </div>
                        )}
                      </section>

                      {/* 4. 开放 Hook 与 Webhook */}
                      <TaskBotWebhookPanel
                        bot={activeBot}
                        onBotUpdated={() => onRefreshBots()}
                      />

                      {/* 5. 独立危险操作区：与保存按钮彻底分离防误触 */}
                      <section className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-2xl)] bg-[var(--surface-l2)] px-5 py-3.5 shadow-[var(--rc-elev-l2)]">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-sm font-medium text-foreground">删除智能体</span>
                          <span className="text-xs text-muted-foreground">
                            移除该智能体的配置与任务绑定，此操作不可撤销。
                          </span>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          onClick={handleDeleteBot}
                        >
                          <AnimatedTrashIcon data-icon="inline-start" />
                          删除智能体
                        </Button>
                      </section>
                    </div>
                  </ScrollArea>

                  {/* 吸底保存栏：实时感知脏状态与一键还原 */}
                  <div className="rc-footer-fade shrink-0 bg-background/95 px-5 py-3">
                    <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        {isSettingsDirty ? (
                          <>
                            <span
                              aria-hidden="true"
                              className="size-2 rounded-full bg-warning ring-3 ring-warning/20"
                            />
                            <span className="font-medium text-foreground">
                              有 {settingsDirtyCount} 项未保存更改
                            </span>
                          </>
                        ) : (
                          <span>所有配置已同步</span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {isSettingsDirty && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={savingConfig || savingModel}
                            onClick={handleResetConfig}
                          >
                            <RotateCcwIcon data-icon="inline-start" />
                            还原更改
                          </Button>
                        )}
                        <Button
                          type="submit"
                          form="taskbot-settings-form"
                          size="sm"
                          disabled={savingConfig || savingModel || !isSettingsDirty || !editName.trim()}
                        >
                          {savingConfig ? (
                            <Spinner data-icon="inline-start" />
                          ) : (
                            <SaveIcon data-icon="inline-start" />
                          )}
                          保存配置
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )
            })()}
          </>
        )}
      </section>

      {/* 右侧推入式新建智能体侧栏（从模板 / AI 创建 / 手动创建） */}
      <TaskBotCreateDrawer
        open={createOpen}
        catalog={catalog}
        existingBots={sidebarBots}
        recentWorkspaces={recentBotWorkspaces}
        initialMode={createInitialMode}
        initialRoleTemplateId={createInitialRoleId}
        pendingDiscardAction={createDiscardAction}
        onDirtyChange={setCreateDirty}
        onRequestClose={requestCloseCreateDrawer}
        onCancelDiscardPrompt={() => setCreateDiscardAction(null)}
        onConfirmDiscardPrompt={handleConfirmCreateDiscard}
        onCreated={async (bot, meta) => {
          setCreateDiscardAction(null)
          setCreateDirty(false)
          setCreateOpen(false)
          await onRefreshBots()
          setSelectedBotId(bot.id)
          setMobileShowDetail(true)
          if (meta?.missingSkills && meta.missingSkills.length > 0) {
            const missing = meta.missingSkills
            setMissingSkillsByBot((prev) => ({
              ...prev,
              [bot.id]: missing,
            }))
          }
        }}
      />

      {activeBot && (
        <SideChatDrawer
          open={sideChatOpen}
          scopeType="taskbot"
          targetName={activeBot.name}
          targetBotId={activeBot.id}
          targetAvatar={activeBot.avatar}
          targetBusy={isCurrentlyBusy}
          entry={sideChat.entry}
          focusSignal={sideChatFocusSignal}
          onClose={() => setSideChatOpen(false)}
          onDraftChange={sideChat.setDraft}
          onClearQuote={() => sideChat.setQuote(null)}
          onSend={sideChat.send}
          onRetryTurn={sideChat.retryTurn}
          onAbort={sideChat.abort}
          onRequestClear={sideChat.requestClear}
          onCancelClearConfirm={sideChat.cancelClearConfirm}
          onConfirmClearAndAbort={sideChat.confirmClearAndAbort}
          onLoadMore={sideChat.loadMore}
          onInsertReply={handleInsertIntoMainComposer}
          onMovePromptToMainline={handleInsertIntoMainComposer}
          onSelectThread={sideChat.selectThread}
          onNewThread={sideChat.startNewThread}
          onRequestDeleteThread={sideChat.requestDeleteThread}
          onDismissWindowTrimNotice={sideChat.dismissWindowTrimNotice}
          onOpenHistory={sideChat.openHistory}
          modelPreference={sideChatModelPref.preference}
          onModelPreferenceChange={sideChatModelPref.setPreference}
        />
      )}

      {activeBot && (
        <ComputerUseSidePanel
          open={browserOpen}
          onOpenChange={(nextOpen) => {
            if (nextOpen) {
              openBrowserPanel()
            } else {
              computerUse.notifyUserCollapsed()
              setBrowserOpen(false)
            }
          }}
          capabilityStatus={computerUse.capabilityStatus}
          capabilities={computerUse.capabilities}
          snapshot={computerUse.snapshot}
          launch={computerUse.launch}
          pendingApproval={computerUse.pendingApproval}
          pendingDirectTakeover={computerUse.pendingDirectTakeover}
          targetKey={`bot:${activeBot.id}`}
          taskBotId={activeBot.id}
          providerId={activeBot.providerConfigId}
          model={activeBot.model}
          catalog={catalog}
          catalogLoaded={catalogLoaded}
          onSessionChange={computerUse.handlePanelSessionChange}
          onNewTask={computerUse.handleNewTask}
        />
      )}

      <BlueprintApplyDialog
        open={Boolean(applyBlueprintId)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setApplyBlueprintId(null)
        }}
        blueprintId={applyBlueprintId ?? undefined}
        existingGroups={groups}
        allBotsCount={bots.length}
        recentWorkspaces={recentBotWorkspaces}
        onOpenProviders={onOpenProviders}
        onApplied={(result) => {
          void Promise.all([onRefreshBots(), onRefreshGroups?.()]).then(() => {
            onOpenNewBotGroup?.(result.group.id, result.missingSkills ?? [])
          })
        }}
      />

      <SaveTemplateDialog
        open={Boolean(saveRoleTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setSaveRoleTarget(null)
        }}
        target={saveRoleTarget}
        onSaved={(saved) => {
          notifyTemplatesChanged()
          onOpenTemplatesView?.({
            tab: saved.kind,
            source: "custom",
            selectedId: saved.id,
          })
        }}
      />
      {activeBot && (
        <TaskBotFilesSheet
          open={filesSheetOpen}
          onOpenChange={setFilesSheetOpen}
          botId={activeBot.id}
          botName={activeBot.name}
          workspacePath={activeBot.workspacePath}
          initialFile={filesInitialTarget}
          onOpenFileLink={handleOpenBotFileLink}
        />
      )}
      {botFileAccessDialog}
      <AlertDialog
        open={Boolean(pendingProjectSwitch)}
        onOpenChange={(next) => {
          if (switchingProject) return
          if (!next) {
            setPendingProjectSwitch(null)
            setProjectSwitchError(null)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingProjectSwitch?.forceInterrupt
                ? pendingProjectSwitch.kind === "bind"
                  ? "当前有进行中任务，仍要切换？"
                  : "当前有进行中任务，仍要清除？"
                : pendingProjectSwitch?.kind === "bind"
                  ? "切换项目并开启新上下文？"
                  : "清除项目并开启新上下文？"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingProjectSwitch?.forceInterrupt
                ? pendingProjectSwitch.kind === "bind"
                  ? `切换至「${pendingProjectSwitch.project.name}」将开启新上下文，当前任务结果不会带入新项目。`
                  : "清除项目将开启无项目新上下文，当前任务结果不会带入新对话。"
                : pendingProjectSwitch?.kind === "bind"
                  ? `将关联至「${pendingProjectSwitch.project.name}」并开启新上下文，不带入当前对话记录。仅切换记忆范围，不改变当前工作区目录。`
                  : effectiveMemoryProject?.name
                    ? `清除后将开启无项目新上下文，不再加载「${effectiveMemoryProject.name}」的记忆与结构地图，也不带入当前对话记录。`
                    : "清除后将开启无项目新上下文，不再加载当前项目的记忆与结构地图，也不带入当前对话记录。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {projectSwitchError && (
            <div className="rounded-lg border border-destructive-border bg-destructive-soft px-3 py-2 text-xs text-destructive-foreground">
              {projectSwitchError}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={switchingProject}>
              {pendingProjectSwitch?.forceInterrupt ? "继续等待" : "取消"}
            </AlertDialogCancel>
            <AlertDialogAction
              type="button"
              variant={pendingProjectSwitch?.forceInterrupt ? "destructive" : "default"}
              disabled={switchingProject}
              onClick={() => {
                if (!pendingProjectSwitch) return
                void executeProjectSwitch(
                  pendingProjectSwitch,
                  Boolean(pendingProjectSwitch.forceInterrupt),
                  true,
                )
              }}
            >
              {switchingProject && <Spinner data-icon="inline-start" />}
              {pendingProjectSwitch?.forceInterrupt
                ? pendingProjectSwitch.kind === "bind"
                  ? "仍要切换"
                  : "仍要清除"
                : pendingProjectSwitch?.kind === "bind"
                  ? "确认切换"
                  : "确认清除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={detachModelConfirmOpen}
        onOpenChange={(open) => {
          if (applyingGroupFromBot) return
          setDetachModelConfirmOpen(open)
          if (!open) pendingDetachModelRef.current = null
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("调整已分组智能体的模型")}</DialogTitle>
          </DialogHeader>
          <p className="m-0 text-sm text-muted-foreground">
            {activeBot
              ? t(`「${activeBot.name}」当前跟随模型分组「${activeBot.modelGroupName || t("模型分组")}」。你可以应用到整组，或仅移出该智能体后单独修改。`)
              : ""}
          </p>
          <DialogFooter className="flex-wrap gap-2 sm:justify-end">
            <Button
              variant="ghost"
              disabled={applyingGroupFromBot}
              onClick={() => {
                setDetachModelConfirmOpen(false)
                pendingDetachModelRef.current = null
              }}
            >
              {t("取消")}
            </Button>
            <Button
              variant="secondary"
              disabled={applyingGroupFromBot}
              onClick={() => void confirmDetachModel()}
            >
              {t("仅移出并修改")}
            </Button>
            {activeBot?.modelGroupId && (
              <Button
                disabled={applyingGroupFromBot}
                onClick={() => void confirmApplyToWholeGroup()}
              >
                {applyingGroupFromBot && <Spinner data-icon="inline-start" />}
                {t("应用到整组")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmAlertDialog
        open={deleteBotConfirmOpen}
        onOpenChange={setDeleteBotConfirmOpen}
        title="删除智能体"
        description={
          activeBot
            ? `确定删除智能体「${activeBot.name}」吗？删除后该智能体配置将被移除，此操作不可撤销。`
            : ""
        }
        confirmLabel="确认删除"
        requireHold
        pending={deletingBot}
        onConfirm={confirmDeleteBot}
      />

      <Dialog open={Boolean(previewImage)} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="truncate">{previewImage?.name || "图片预览"}</DialogTitle>
          </DialogHeader>
          {previewImage && (
            <div className="flex flex-col items-center gap-3">
              <img
                src={previewImage.url}
                alt={previewImage.name}
                className="max-h-[70vh] w-auto max-w-full rounded-xl object-contain"
              />
              <div className="flex w-full justify-end">
                <a
                  href={previewImage.url}
                  download={previewImage.name || "image"}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium transition-colors hover:bg-accent"
                >
                  <DownloadIcon className="size-3.5" />
                  下载原图
                </a>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <PluginFileViewerDialog
        open={Boolean(pluginViewerModal)}
        onOpenChange={(next) => {
          if (!next) setPluginViewerModal(null)
        }}
        source={pluginViewerModal?.source ?? null}
        initialViewerKey={pluginViewerModal?.viewerKey}
        initialMode={pluginViewerModal?.mode ?? "canvas"}
      />

      <DevOfficePreviewHost
        request={devPreviewReq}
        onClose={() => setDevPreviewReq(null)}
        sourceKind="taskbot"
        sourceId={activeBot?.id}
        onApplyPrecisionEdit={({ prompt }) => {
          setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${prompt}` : prompt))
          toast.add({ title: "已将标记修改意见填入输入框", type: "success" })
        }}
      />
    </div>
  )
}
