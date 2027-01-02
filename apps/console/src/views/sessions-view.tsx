import { TrailDirectoryToggle } from "@/components/trail-directory-toggle"
import { TrailDirectory } from "@/components/trail-directory"
import { TrailEmptyScenery } from "@/components/trail-empty-scenery"
import { useI18n } from "@/lib/i18n"
import type { FileLinkContext } from "@/lib/session-returned-attachments"
import { ConsoleErrorBoundary } from "@/components/console-error-boundary"
import { appendQuotedPath, recordRecentChatTarget, usePendingChatQuote } from "@/lib/pending-chat-quote"
import { useListSnapshot } from "@/hooks/use-list-snapshot"
import { useSendReadyPulse } from "@/hooks/use-send-ready-pulse"
import { ComposerShell, useComposerSendFeedback } from "@/components/composer-shell"
import { ListLoadError } from "@/components/list-load-error"
import { EditMessageContext, useMessageReedit } from "@/components/message-reedit"
import * as React from "react"
import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CircleIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileDiffIcon,
  FolderGit2Icon,
  FolderIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GitForkIcon,
  ListChecksIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PaperclipIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SquareIcon,
  WifiOffIcon,
  WrapTextIcon,
  XIcon,
} from "lucide-react"
import { ComputerUseInlineCard } from "@/components/computer-use-inline-card"
import {
  ComputerUseSidePanel,
  ComputerUseTriggerButton,
} from "@/components/computer-use-session-entry"
import { useComputerUseWorkspace } from "@/hooks/use-computer-use-workspace"
import { computerUseErrorMessage } from "@/lib/computer-use-api"
import {
  formatPendingApprovalDisplay,
  isComputerUseHumanInputApproval,
} from "@/lib/session-approval-display"
import { ChatForgetCandidatesCapsule, ChatRememberDialog } from "@/components/memory-governance/chat-memory-widgets"
import { ModelBrandIcon } from "@/components/model-brand-icon"
import { FileContextMenu, type FileOpenActionRequest } from "@/components/file-viewer/file-context-menu"
import { PluginFileViewerDialog } from "@/components/file-viewer/plugin-file-viewer-dialog"
import type { ViewerSurfaceMode } from "@/components/file-viewer/plugin-file-viewer-surface"
import { ComposerToolbarPluginTriggers } from "@/components/plugins/plugin-placement-slots"
import { WorkspacePluginPanelTriggers } from "@/components/plugins/workspace-plugin-panel-triggers"
import { usePluginHost } from "@/lib/plugin-slot-registry"
import { SessionColdStartGuide } from "@/components/session-cold-start-guide"
import {
  ImportThreadsDialog,
  SessionInputRequestCard,
} from "@/components/session-extras"
import { SessionCreateDraft } from "@/components/session-create-draft"
import { getSessionPermissionOptions, resolveSessionPermissionMode } from "@/lib/session-permissions"
import {
  SessionSubagentDetailSheet,
  SessionSubagentsPanel,
} from "@/components/session-subagents-panel"
import {
  CREATE_SESSION_DRAFT_TAB_ID,
  SessionTabsBar,
  readSessionTabsPreference,
  writeSessionTabsPreference,
  type SessionTabItemView,
} from "@/components/session-tabs-bar"
import { SessionTimelineRow } from "@/components/session-timeline-row"
import {
  DevOfficePreviewHost,
  useBuiltinCapabilityEnabled,
  type DevOfficePreviewRequest,
} from "@/components/plugins/builtin-tool-slots"
import { ContextUsageRing } from "@/components/session-turn-files"
import {
  CodeDiffViewer,
  DiffViewModeToggle,
  useDiffViewPreference,
} from "@/components/code-diff-viewer"
import { useExternalFileAccess } from "@/components/botgroup-file-access"
import { WorkspaceFilesSheet } from "@/components/workspace-files-sheet"
import {
  classifyResolvedDirectoryTarget,
  formatFileAccessErrorToast,
  requestNavigateToLocalFiles,
} from "@/lib/file-access-errors"
import { WorkspaceGitSheet } from "@/components/workspace-git-sheet"
import {
  createSessionFileSource,
  createWorkspaceFileSource,
  triggerBrowserBlobDownload,
  type FileViewerSource,
} from "@/lib/file-content-source"
import { canOpenFileWithSystemApp, openFileInDesktop } from "@/lib/desktop-file-actions"
import {
  matchFileViewers,
  resolvePreferredFileAction,
  usePluginFileViewers,
} from "@/lib/file-viewer-registry"
import {
  ModelPickerPopover,
  useModelCatalogState,
  type ModelPickerValue,
} from "@/components/model-picker-popover"
import { pickFallbackModelSelectionForSessionType } from "@/lib/session-model-selection"
import { Alert, AlertAction, AlertTitle } from "@/components/ui/alert"
import { ConfirmAlertDialog } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { MetaText } from "@/components/ui/tag-meta"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@/components/ui/code-block"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupTextarea } from "@/components/ui/input-group"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Progress } from "@/components/ui/progress"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { useRequestEpoch } from "@/hooks/use-request-epoch"
import { useVirtualMessageWindow } from "@/hooks/use-virtual-message-window"
import { canAutoFillViewportHistory } from "@/lib/virtual-message-window"
import {
  consoleRealtime,
  type ConsoleRealtimeStatus,
} from "@/lib/console-realtime"
import { subscribeDesktopLowPower } from "@/lib/desktop-power-bridge"
import { clearAvatarBlobCache, GatewayApiError, isAbortError } from "@/lib/gateway-api"
import { getConsoleDateLocale } from "@/lib/i18n"
import {
  HISTORY_EVENT_PAGE_LIMIT,
  INITIAL_EVENT_PAGE_LIMIT,
  SessionTimelineProjector,
  mergeSessionEventPages,
  resolveNextAfterCursor,
  trimEventPagesForTabSnapshot,
  type SessionEventPage,
} from "@/lib/session-event-merge"
import {
  extractConsoleSnapshotSessions,
  extractSessionStateFromReconciledEvents,
  isActiveConsoleSessionStatus,
  SESSION_METADATA_REFRESH_EVENT_TYPES,
  shouldSuggestAgyNewSession,
} from "@/lib/session-status-sync"
import {
  extractClipboardFiles,
  PendingAttachmentsStrip,
  shouldPreventDefaultOnFilePaste,
} from "@/components/pending-attachments-strip"
import { ComposerUrlStrip } from "@/components/composer-url-strip"
import { SessionFollowUpQueueBar } from "@/components/session-followup-queue-bar"
import { MessageQuoteDraftBar } from "@/components/message-quote-widgets"
import {
  clearQuoteDraftForTarget,
  getQuoteDraftForTarget,
  resolveQuoteJumpCandidateIds,
  setQuoteDraftForTarget,
  type MessageQuoteDraftMap,
  type MessageQuoteRef,
} from "@/lib/message-quote"
import {
  appendOptimisticQueuedInput,
  applyFollowUpQueueSnapshot,
  consumeFollowUpQueueIfNew,
  extractLatestFollowUpQueueWithCursor,
  parseQueuedInputSummary,
  resolveSessionSteerDeliveryMode,
  type QueuedInputSummary,
  type SessionFollowUpQueueState,
} from "@/lib/session-followup-queue"
import {
  applyFolderPathsToTextarea,
  resolveDropPayload,
} from "@/lib/desktop-folder-drop"
import {
  appendSessionPendingFiles,
  MAX_SESSION_ATTACHMENTS,
  resolveSessionTurnPrompt,
} from "@/lib/session-attachment-input"
import { cn } from "@/lib/utils"
import {
  AiShimmerStatus,
  AnimatedFolderOpenIcon,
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
  buildSessionTimeline,
  sessionsApi,
  type RawSessionEventEntry,
  type SessionFileDiffPage,
  type SessionInputRequest,
  type SessionPendingApproval,
  type SessionSubagentItem,
  type SessionSummaryItem,
  type SessionWorkbenchFileChange,
  type SessionWorkbenchResponse,
  type TurnFileChangeSummary,
} from "@/lib/sessions-api"

const MAX_GIT_SUMMARY_CACHE = 50
const MAX_TAB_SNAPSHOT_CACHE = 4
const GIT_SUMMARY_TTL_MS = 10_000
const SESSION_DIFF_PAGE_LIMIT = 300
const CHANGED_FILES_PAGE_LIMIT = 50
const MAX_RECONCILE_PAGES_PER_CYCLE = 3
/** 单次上滑加载最多静默补页次数：遇到整页都在折叠执行流水内时自动继续追溯，确保出现新可见内容。 */
const MAX_OLDER_BACKFILL_PAGES = 3
const OLDER_PRELOAD_ROOT_MARGIN_PX = 280
const WS_CONNECTED_CALIBRATION_MS = 25_000
const WS_DISCONNECTED_POLL_MS = 6_000

/** 计算会话真实的改动文件总数（/workbench.changes.files 仅包含前 8 条预览，总数以 changedFilesCount 为准）。 */
function resolveChangedFilesTotal(
  changes?: SessionWorkbenchResponse["changes"] | null
): number {
  const previewLen = Array.isArray(changes?.files) ? changes.files.length : 0
  const reported = Number(changes?.changedFilesCount)
  if (Number.isFinite(reported) && reported >= 0) {
    return Math.max(previewLen, Math.floor(reported))
  }
  return previewLen
}

const METADATA_REFRESH_NOTICE_TYPES = SESSION_METADATA_REFRESH_EVENT_TYPES

function workspaceGroupName(ws?: string): string {
  if (!ws) return "日常会话"
  const parts = ws.replace(/\/+$/, "").split("/").filter(Boolean)
  return parts[parts.length - 1] || ws
}

function sessionTitle(s: SessionSummaryItem): string {
  return (s.displayName || s.title || s.id).trim()
}

function sessionModelDisplay(s: SessionSummaryItem): string {
  return s.modelLabel || s.modelOverride || s.model || s.providerDisplayName || s.provider
}

function formatShortTime(iso?: string): string {
  if (!iso) return ""
  try {
    const d = new Date(iso)
    const now = new Date()
    const dateLocale = getConsoleDateLocale()
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString(dateLocale, { hour: "2-digit", minute: "2-digit" })
    }
    return d.toLocaleDateString(dateLocale, { month: "2-digit", day: "2-digit" })
  } catch {
    return ""
  }
}

function formatTokens(n?: number): string {
  if (!n || n <= 0) return ""
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

export function SessionsView({
  telemetrySession, onTelemetryOpened,
  active = true,
  onSessionsSync,
  onOpenProviders,
  bots,
  groups,
  loadingBots,
  botsError,
  onRefreshBots,
  loadingGroups,
  groupsError,
  onRefreshGroups,
  recentBotIds,
  recentGroupIds,
  onOpenTaskBots,
  onOpenTemplates,
  onOpenBotGroups,
  onSentToTaskBot,
  onSentToBotGroup,
}: {
  telemetrySession?: string
  onTelemetryOpened?: (id:undefined)=>void
  active?: boolean
  onSessionsSync?: (sessions: SessionSummaryItem[]) => void
  onOpenProviders?: () => void
  bots?: readonly import("@/lib/gateway-api").TaskBot[]
  groups?: readonly import("@/lib/gateway-api").BotGroup[]
  loadingBots?: boolean
  botsError?: string | null
  onRefreshBots?: () => void
  loadingGroups?: boolean
  groupsError?: string | null
  onRefreshGroups?: () => void
  recentBotIds?: readonly string[]
  recentGroupIds?: readonly string[]
  onOpenTaskBots?: () => void
  onOpenTemplates?: () => void
  onOpenBotGroups?: () => void
  onSentToTaskBot?: (botId: string) => void
  onSentToBotGroup?: (groupId: string) => void
} = {}) {
  const { t } = useI18n()
  const { catalog, loaded: catalogLoaded } = useModelCatalogState()
  const goToProviders = React.useCallback(() => {
    if (onOpenProviders) {
      onOpenProviders()
    } else {
      window.location.hash = "#providers"
    }
  }, [onOpenProviders])

  const [loadingList, setLoadingList] = React.useState(true)
  const [searchText, setSearchText] = React.useState("")
  const [debouncedQuery, setDebouncedQuery] = React.useState("")
  const [collapsedGroups, setCollapsedGroups] = React.useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem("rcodexConsoleCollapsedProjects")
      const arr = raw ? JSON.parse(raw) : []
      return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [])
    } catch {
      return new Set()
    }
  })

  const initialTabsPref = React.useMemo(() => readSessionTabsPreference(), [])
  const [openTabIds, setOpenTabIds] = React.useState<string[]>(initialTabsPref.order)
  const [selectedId, setSelectedId] = React.useState(initialTabsPref.activeId)
  const [unreadTabIds, setUnreadTabIds] = React.useState<Set<string>>(() => new Set())
  const [directoryHidden, setDirectoryHidden] = React.useState(false)
  const [mobileShowDetail, setMobileShowDetail] = React.useState(false)
  const [detail, setDetail] = React.useState<SessionSummaryItem | null>(null)
  const [eventPages, setEventPages] = React.useState<SessionEventPage[]>([])
  const [hasMoreEvents, setHasMoreEvents] = React.useState(false)
  const [eventsNextBefore, setEventsNextBefore] = React.useState<string | number | null>(null)
  const [loadingOlderEvents, setLoadingOlderEvents] = React.useState(false)
  const [olderLoadError, setOlderLoadError] = React.useState(false)
  const [loadedOlderHistory, setLoadedOlderHistory] = React.useState(false)
  const [detachedFromLatest, setDetachedFromLatest] = React.useState(false)
  const [hasUnreadLatest, setHasUnreadLatest] = React.useState(false)
  const [jumpingToLatest, setJumpingToLatest] = React.useState(false)
  const [approvals, setApprovals] = React.useState<SessionPendingApproval[]>([])
  const [inputRequests, setInputRequests] = React.useState<SessionInputRequest[]>([])
  const [changedFiles, setChangedFiles] = React.useState<SessionWorkbenchFileChange[]>([])
  const [changedFilesTotal, setChangedFilesTotal] = React.useState(0)
  const [changedFilesFilteredTotal, setChangedFilesFilteredTotal] = React.useState(0)
  const [changedFilesNextCursor, setChangedFilesNextCursor] = React.useState<string | null>(null)
  const [loadingChangedFiles, setLoadingChangedFiles] = React.useState(false)
  const [changedFilesQuery, setChangedFilesQuery] = React.useState("")
  const [debouncedChangedFilesQuery, setDebouncedChangedFilesQuery] = React.useState("")
  const [turnFileChanges, setTurnFileChanges] = React.useState<
    Record<string, TurnFileChangeSummary | SessionWorkbenchFileChange[]>
  >({})
  const [turnFileCounts, setTurnFileCounts] = React.useState<Record<string, number>>({})
  const [fallbackContextUsage, setFallbackContextUsage] = React.useState<{
    lastEventTokens?: number
    usedTokens: number
    contextWindow: number
  }>({ usedTokens: 0, contextWindow: 0 })
  const [showHidden, setShowHidden] = React.useState(false)
  const { lastGoodData: sessions, patch: setSessions, hasLoadedOnce, loadError,
    resolve: acceptSessions, reject: failSessions } =
    useListSnapshot<SessionSummaryItem>(JSON.stringify([debouncedQuery, showHidden]))
  const [importOpen, setImportOpen] = React.useState(false)
  const [tokenTotal, setTokenTotal] = React.useState(0)
  const [loadingDetail, setLoadingDetail] = React.useState(false)
  const [savingRuntime, setSavingRuntime] = React.useState(false)
  const [pendingModel, setPendingModel] = React.useState<{
    sessionId: string
    value: ModelPickerValue
  } | null>(null)
  const [permOpen, setPermOpen] = React.useState(false)
  const [realtimeStatus, setRealtimeStatus] = React.useState<ConsoleRealtimeStatus>(() =>
    consoleRealtime.getStatus()
  )
  const [wsReconnectBannerVisible, setWsReconnectBannerVisible] = React.useState(false)

  const [draft, setDraft] = React.useState("")
  const draftRef = React.useRef(draft)
  React.useLayoutEffect(() => {
    draftRef.current = draft
  }, [draft])
  const getDraftText = React.useCallback(() => draftRef.current, [])
  const [pendingFiles, setPendingFiles] = React.useState<File[]>([])
  const devOfficePreviewEnabled = useBuiltinCapabilityEnabled("builtin.office-preview", "dev")
  const [devPreviewReq, setDevPreviewReq] = React.useState<DevOfficePreviewRequest | null>(null)
  const handleOpenDevSessionOfficeAttachment = React.useCallback(
    (att: import("@/lib/sessions-api").SessionMessageAttachment) => {
      if (!selectedId || !att.relativePath) return
      const sid = selectedId
      setDevPreviewReq({
        fileName: att.originalName,
        sizeBytes: att.size,
        sourceKind: "session",
        sourceId: sid,
        downloadBlob: () => sessionsApi.downloadSessionFileBlob(sid, att.relativePath),
        onApplyPrecisionEdit: ({ prompt }) => {
          setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${prompt}` : prompt))
          toast.add({ title: "已将标记修改意见填入输入框", type: "success" })
        },
      })
    },
    [selectedId]
  )
  const [composerDragActive, setComposerDragActive] = React.useState(false)
  const [rememberTarget, setRememberTarget] = React.useState<{
    rawText: string
    messageId?: string
  } | null>(null)
  const [forgetQuery, setForgetQuery] = React.useState<string | null>(null)
  const [previewImage, setPreviewImage] = React.useState<{
    url: string
    name: string
    pendingFile?: File
  } | null>(null)
  const [sending, setSending] = React.useState(false)
  const sendReadyPulse = useSendReadyPulse({
    contextKey: selectedId,
    hasContent: draft.trim().length > 0 || pendingFiles.length > 0,
    busySending: sending,
  })
  const sendFeedback = useComposerSendFeedback()
  const [interrupting, setInterrupting] = React.useState(false)
  const interruptLockRef = React.useRef(false)
  const [followUpQueuesBySession, setFollowUpQueuesBySession] = React.useState<
    Record<string, SessionFollowUpQueueState>
  >({})
  const [queueActionBusy, setQueueActionBusy] = React.useState(false)
  const queueActionLockRef = React.useRef(false)
  const lastConsumedQueueCursorRef = React.useRef<Map<string, string>>(new Map())
  const [submittingApprovals, setSubmittingApprovals] = React.useState<
    Record<string, "approved" | "always" | "rejected">
  >({})
  const approvalLockRef = React.useRef<Set<string>>(new Set())
  const [browserOpen, setBrowserOpen] = React.useState(false)
  const [expandedApprovalIds, setExpandedApprovalIds] = React.useState<Set<string>>(
    () => new Set()
  )
  const [planExpanded, setPlanExpanded] = React.useState(false)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const composerTextareaRef = React.useRef<HTMLTextAreaElement | null>(null)

  // 删除会话确认弹窗状态
  const [pendingDeleteSession, setPendingDeleteSession] = React.useState<SessionSummaryItem | null>(
    null
  )
  const [deletingSession, setDeletingSession] = React.useState(false)

  // 改动文件 + 分页 Diff 抽屉（每次最多渲染 300 行）
  const [diffSheetOpen, setDiffSheetOpen] = React.useState(false)
  const diffSheetOpenRef = React.useRef(false)
  React.useEffect(() => {
    diffSheetOpenRef.current = diffSheetOpen
  }, [diffSheetOpen])
  const [activeDiffPath, setActiveDiffPath] = React.useState("")
  const [diffPage, setDiffPage] = React.useState<
    (SessionFileDiffPage & { error?: string }) | null
  >(null)
  const [loadingDiff, setLoadingDiff] = React.useState(false)
  const [diffListCollapsed, setDiffListCollapsed] = React.useState(false)
  const [diffWrapLines, setDiffWrapLines] = React.useState(false)
  const { effectiveMode: diffViewMode, setPreference: setDiffViewMode } = useDiffViewPreference()

  // 工作区 Git 抽屉与当前分支轻量摘要（按 workspacePath 缓存 10 秒，最多 50 项 LRU 淘汰）
  const [gitSheetOpen, setGitSheetOpen] = React.useState(false)
  const [gitSheetTab, setGitSheetTab] = React.useState<"changes" | "branches" | "history">(
    "changes"
  )
  const [gitSummary, setGitSummary] = React.useState<{
    workspacePath: string
    branch: string
    changeCount: number
  } | null>(null)
  const gitSummaryCacheRef = React.useRef<
    Map<string, { at: number; branch: string; changeCount: number }>
  >(new Map())

  // 工作区文件浏览抽屉
  const [fsSheetOpen, setFsSheetOpen] = React.useState(false)
  const [fsSheetInitialFilePath, setFsSheetInitialFilePath] = React.useState("")
  const [fsSheetInitialDirPath, setFsSheetInitialDirPath] = React.useState<string | undefined>(undefined)
  const [selectedSubagentId, setSelectedSubagentId] = React.useState<string>("")
  const { plugins: userPlugins } = usePluginFileViewers()
  const pluginHost = usePluginHost()
  const closeAllSessionRightPanelsRef = React.useRef<
    (except?: "browser" | "files" | "git" | "diff" | "subagent" | "plugin") => void
  >(() => {})
  const userPluginsRef = React.useRef(userPlugins)
  React.useEffect(() => {
    userPluginsRef.current = userPlugins
  }, [userPlugins])
  const [viewerModal, setViewerModal] = React.useState<{
    source: FileViewerSource
    viewerKey?: string
    mode: ViewerSurfaceMode
  } | null>(null)

  // 重命名弹窗
  const [renameTarget, setRenameTarget] = React.useState<SessionSummaryItem | null>(null)
  const [renameInput, setRenameInput] = React.useState("")

  // 新建会话工作区草稿页状态
  const [newSessionType, setNewSessionType] = React.useState<"development" | "assistant">(
    "development"
  )
  const [createFocusToken, setCreateFocusToken] = React.useState(0)
  const [newModelSelection, setNewModelSelection] = React.useState<ModelPickerValue>({
    provider: "",
    providerConfigId: undefined,
    model: "",
    reasoningEffort: "",
  })
  const [newPermission, setNewPermission] = React.useState("auto")
  const [newWorkspace, setNewWorkspace] = React.useState("")
  const [newPrompt, setNewPrompt] = React.useState("")

  const selectedIdRef = React.useRef(selectedId)
  const openTabIdsRef = React.useRef(openTabIds)
  React.useEffect(() => {
    selectedIdRef.current = selectedId
  }, [selectedId])

  const openViewerModal = React.useCallback(
    (source: FileViewerSource, req: FileOpenActionRequest) => {
      setViewerModal({
        source,
        viewerKey: req.kind === "viewer" ? req.match.key : undefined,
        mode: req.kind === "viewer" ? "canvas" : "source",
      })
    },
    []
  )

  const createSessionHrefSource = React.useCallback(
    (sessionId: string, href: string, label: string, context?: FileLinkContext): FileViewerSource => {
      const cleanPath = href
        .replace(/^file:\/\//i, "")
        .replace(/#L\d+(?:C\d+)?$/i, "")
        .replace(/:\d+(?::\d+)?$/, "")
      const fileName = cleanPath.split(/[/\\]/).pop() || label || href
      let resolvedPromise: Promise<Awaited<ReturnType<typeof sessionsApi.resolveSessionFileLink>>> | null = null
      const ensureResolved = () => {
        if (!resolvedPromise) {
          resolvedPromise = sessionsApi.resolveSessionFileLink(sessionId, href, undefined, undefined, context?.messageId)
        }
        return resolvedPromise
      }
      return {
        sourceKey: `session-href:${sessionId}:${context?.messageId ?? ""}:${href}`,
        fileName,
        displayPath: cleanPath || label,
        sizeBytes: null,
        resolveDesktopTarget: async () => {
          const file = await sessionsApi.resolveSessionFileLink(sessionId, href, undefined, undefined, context?.messageId)
          return {
            kind: "session", sessionId, path: file.relativePath, worktreePath: file.worktreePath,
            fileName: file.displayName || fileName, revisionKey: file.modifiedAt,
          }
        },
        onLocateInSheet: () => {
          void ensureResolved()
            .then((file) => {
              const dirRoute = classifyResolvedDirectoryTarget(file)
              if (dirRoute?.route === "local-files") {
                requestNavigateToLocalFiles({
                  rootPath: dirRoute.rootPath,
                  relativePath: dirRoute.relativePath,
                  displayName: dirRoute.displayName,
                  returnHash: window.location.hash || "#sessions",
                  returnLabel: "返回会话",
                })
                return
              }
              if (file.accessMode === "referenced-readonly" && file.rootPath) {
                requestNavigateToLocalFiles({
                  rootPath: file.rootPath,
                  relativePath: file.relativePath.includes("/")
                    ? file.relativePath.slice(0, file.relativePath.lastIndexOf("/"))
                    : "",
                  displayName: file.displayName,
                  returnHash: window.location.hash || "#sessions",
                  returnLabel: "返回会话",
                })
                return
              }
              if (dirRoute) {
                setFsSheetInitialFilePath("")
                setFsSheetInitialDirPath(dirRoute.relativePath)
                closeAllSessionRightPanelsRef.current("files")
                setFsSheetOpen(true)
                return
              }
              setFsSheetInitialDirPath(undefined)
              setFsSheetInitialFilePath(file.relativePath)
              closeAllSessionRightPanelsRef.current("files")
              setFsSheetOpen(true)
            })
            .catch((err) => {
              toast.add(formatFileAccessErrorToast(err, fileName))
            })
        },
        statSize: async (signal) => {
          try {
            const file = await sessionsApi.resolveSessionFileLink(sessionId, href, undefined, signal, context?.messageId)
            return file.size
          } catch {
            return null
          }
        },
        readContent: async (format, signal) => {
          const file = await ensureResolved()
          if (file.accessMode === "referenced-readonly" && file.rootPath) {
            const wsSource = createWorkspaceFileSource({
              workspacePath: file.rootPath,
              relativePath: file.relativePath,
              fileName: file.displayName || fileName,
              sizeBytes: file.size,
            })
            return wsSource.readContent(format, signal)
          }
          if (format === "text") {
            return sessionsApi.readSessionFileText(
              sessionId,
              file.relativePath,
              file.worktreePath,
              signal
            )
          }
          const blob = await sessionsApi.downloadSessionFileBlob(
            sessionId,
            file.relativePath,
            file.worktreePath,
            signal
          )
          const buf = await blob.arrayBuffer()
          const bytes = new Uint8Array(buf)
          let binary = ""
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
          }
          return btoa(binary)
        },
        downloadOriginal: async () => {
          const file = await ensureResolved()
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
          const blob = await sessionsApi.downloadSessionFileBlob(
            sessionId,
            file.relativePath,
            file.worktreePath
          )
          triggerBrowserBlobDownload(blob, file.displayName || fileName)
        },
      }
    },
    []
  )

  const { runAccess: runSessionFileAccess, accessDialog: sessionFileAccessDialog } =
    useExternalFileAccess(active ? selectedId : undefined)

  const handleOpenSessionFileLink = React.useCallback((href: string, label: string, context?: FileLinkContext) => {
    const sid = selectedIdRef.current
    if (!sid) return
    const cleanPath = href
      .replace(/^file:\/\//i, "")
      .replace(/#L\d+(?:C\d+)?$/i, "")
      .replace(/:\d+(?::\d+)?$/, "")
    const displayFileName = label || cleanPath.split(/[/\\]/).pop() || "文件"

    runSessionFileAccess({
      fileName: displayFileName,
      resolve: (signal) => sessionsApi.resolveSessionFileLink(sid, href, undefined, signal, context?.messageId),
      onResolved: async (file) => {
        if (selectedIdRef.current !== sid) return
        const dirRoute = classifyResolvedDirectoryTarget(file)
        if (dirRoute) {
          if (dirRoute.route === "local-files") {
            requestNavigateToLocalFiles({
              rootPath: dirRoute.rootPath,
              relativePath: dirRoute.relativePath,
              displayName: dirRoute.displayName,
              returnHash: window.location.hash || "#sessions",
              returnLabel: "返回会话",
            })
            return
          }
          setFsSheetInitialFilePath("")
          setFsSheetInitialDirPath(dirRoute.relativePath)
          closeAllSessionRightPanelsRef.current("files")
          setFsSheetOpen(true)
          return
        }

        const fileName = file.displayName || file.relativePath.split("/").pop() || label
        const matched = matchFileViewers(fileName, userPluginsRef.current)
        const preferred = resolvePreferredFileAction(
          fileName,
          matched.enabledMatches,
          canOpenFileWithSystemApp(fileName)
        )

        // 跨目录已授权/内置只读文件直接走 /filesystem 只读预览
        if (file.accessMode === "referenced-readonly" && file.rootPath) {
          const wsSource: FileViewerSource = {
            ...createWorkspaceFileSource({
              workspacePath: file.rootPath,
              relativePath: file.relativePath,
              fileName,
              sizeBytes: file.size,
            }),
            accessMode: "referenced-readonly",
            allowWorkspaceWriteback: false,
          }
          setViewerModal({
            source: wsSource,
            viewerKey: preferred?.kind === "viewer" ? preferred.match.key : undefined,
            mode: preferred?.kind === "viewer" ? "canvas" : "source",
          })
          return
        }

        if (preferred?.kind === "desktop") {
          await openFileInDesktop("default", () => ({
            kind: "session", sessionId: sid, path: file.relativePath, worktreePath: file.worktreePath,
            fileName, revisionKey: file.modifiedAt,
          }))
          return
        }
        if (preferred?.kind === "viewer") {
          const src = createSessionFileSource({
            sessionId: sid,
            relativePath: file.relativePath,
            worktreePath: file.worktreePath,
            fileName,
            sizeBytes: file.size,
            onLocateInSheet: () => {
              setFsSheetInitialDirPath(undefined)
              setFsSheetInitialFilePath(file.relativePath)
              closeAllSessionRightPanelsRef.current("files")
              setFsSheetOpen(true)
            },
          })
          setViewerModal({
            source: src,
            viewerKey: preferred.match.key,
            mode: "canvas",
          })
          return
        }
        setFsSheetInitialDirPath(undefined)
        setFsSheetInitialFilePath(file.relativePath)
        closeAllSessionRightPanelsRef.current("files")
        setFsSheetOpen(true)
      },
    })
  }, [runSessionFileAccess])

  const setHostWorkspaceContext = pluginHost?.setWorkspaceContext
  React.useEffect(() => {
    if (!active || !setHostWorkspaceContext) return
    setHostWorkspaceContext((prev) => ({
      ...prev,
      activeView: "sessions",
      sessionId: selectedId || undefined,
      workspaceId: detail?.workspacePath || undefined,
      onOpenFile: (relPath) => handleOpenSessionFileLink(relPath, relPath),
    }))
  }, [active, selectedId, detail?.workspacePath, setHostWorkspaceContext, handleOpenSessionFileLink])

  const renderSessionMarkdownFileLink = React.useCallback(
    ({ href, label, button, context }: { context?: FileLinkContext; href: string; label: string; button: React.ReactElement }) => {
      const sid = selectedIdRef.current
      if (!sid) return button
      const src = createSessionHrefSource(sid, href, label, context)
      return (
        <FileContextMenu inline source={src} onOpen={(req) => openViewerModal(src, req)}>
          {button}
        </FileContextMenu>
      )
    },
    [createSessionHrefSource, openViewerModal]
  )

  const buildTurnFileSource = React.useCallback(
    (filePath: string) => {
      const sid = selectedIdRef.current
      const ws = detail?.workspacePath
      const locate = ws
        ? () => {
            setFsSheetInitialFilePath(filePath)
            closeAllSessionRightPanelsRef.current("files")
            setFsSheetOpen(true)
          }
        : undefined
      if (sid) {
        return createSessionFileSource({
          sessionId: sid,
          relativePath: filePath,
          onLocateInSheet: locate,
        })
      }
      return createWorkspaceFileSource({
        workspacePath: ws || "",
        relativePath: filePath,
        onLocateInSheet: locate,
      })
    },
    [detail?.workspacePath]
  )
  React.useEffect(() => {
    openTabIdsRef.current = openTabIds
    writeSessionTabsPreference(openTabIds, selectedId)
  }, [openTabIds, selectedId])

  // 多标签独立草稿与有界 LRU 会话快照缓存（最多保留 12 个近期标签，实现零白屏秒切与滚动位置还原）
  interface SessionTabSnapshot {
    detail: SessionSummaryItem | null
    eventPages: SessionEventPage[]
    hasMoreEvents: boolean
    eventsNextBefore: string | number | null
    eventsNextAfter: string | null
    approvals: SessionPendingApproval[]
    inputRequests: SessionInputRequest[]
    changedFiles: SessionWorkbenchFileChange[]
    changedFilesTotal: number
    turnFileChanges: Record<string, TurnFileChangeSummary | SessionWorkbenchFileChange[]>
    turnFileCounts: Record<string, number>
    tokenTotal: number
    fallbackContextUsage: { lastEventTokens?: number; usedTokens: number; contextWindow: number }
    scrollTop: number
  }
  const draftBySessionRef = React.useRef<Map<string, string>>(new Map())
  const tabSnapshotCacheRef = React.useRef<Map<string, SessionTabSnapshot>>(new Map())
  const hasReceivedRealtimeSnapshotRef = React.useRef(false)
  const prevSelectedIdRef = React.useRef<string>("")
  const pendingRestoreScrollRef = React.useRef<number | null>(null)
  const latestTabStateRef = React.useRef<{
    detail: SessionSummaryItem | null
    eventPages: SessionEventPage[]
    hasMoreEvents: boolean
    eventsNextBefore: string | number | null
    approvals: SessionPendingApproval[]
    inputRequests: SessionInputRequest[]
    changedFiles: SessionWorkbenchFileChange[]
    changedFilesTotal: number
    turnFileChanges: Record<string, TurnFileChangeSummary | SessionWorkbenchFileChange[]>
    turnFileCounts: Record<string, number>
    tokenTotal: number
    fallbackContextUsage: { lastEventTokens?: number; usedTokens: number; contextWindow: number }
    draft: string
  }>({
    detail: null,
    eventPages: [],
    hasMoreEvents: false,
    eventsNextBefore: null,
    approvals: [],
    inputRequests: [],
    changedFiles: [],
    changedFilesTotal: 0,
    turnFileChanges: {},
    turnFileCounts: {},
    tokenTotal: 0,
    fallbackContextUsage: { usedTokens: 0, contextWindow: 0 },
    draft: "",
  })
  React.useLayoutEffect(() => {
    latestTabStateRef.current = {
      detail,
      eventPages,
      hasMoreEvents,
      eventsNextBefore,
      approvals,
      inputRequests,
      changedFiles,
      changedFilesTotal,
      turnFileChanges,
      turnFileCounts,
      tokenTotal,
      fallbackContextUsage,
      draft,
    }
  })

  const openSessionTab = React.useCallback((id: string) => {
    const clean = id.trim()
    if (!clean) return
    setOpenTabIds((prev) => (prev.includes(clean) ? prev : [...prev, clean]))
    setSelectedId(clean)
    setUnreadTabIds((prev) => {
      if (!prev.has(clean)) return prev
      const next = new Set(prev)
      next.delete(clean)
      return next
    })
  }, [])

  React.useEffect(()=>{
    if(!active || !telemetrySession)return
    openSessionTab(telemetrySession)
    onTelemetryOpened?.(undefined)
  },[active,telemetrySession,onTelemetryOpened,openSessionTab])

  React.useEffect(() => {
    if (!active || !selectedId || selectedId === CREATE_SESSION_DRAFT_TAB_ID) return
    const title = detail?.title?.trim() || selectedId.slice(0, 8)
    recordRecentChatTarget({ kind: "session", id: selectedId, title })
  }, [active, selectedId, detail?.title])

  usePendingChatQuote(["session", "new-session"], active, (quote) => {
    if (quote.targetKind === "new-session" || !quote.targetId) {
      openCreateSessionDraft()
      setNewPrompt((prev) => appendQuotedPath(prev, quote.text))
      return
    }
    const targetId = quote.targetId
    if (selectedIdRef.current === targetId) {
      const nextDraft = appendQuotedPath(latestTabStateRef.current.draft, quote.text)
      draftBySessionRef.current.set(targetId, nextDraft)
      setDraft(nextDraft)
    } else {
      // 跨会话引用仅预写目标标签草稿，勿同步 setDraft，防止切换 effect 覆盖原会话草稿
      const baseDraft = draftBySessionRef.current.get(targetId) ?? ""
      draftBySessionRef.current.set(targetId, appendQuotedPath(baseDraft, quote.text))
      openSessionTab(targetId)
    }
    window.setTimeout(() => composerTextareaRef.current?.focus(), 60)
  })

  /** 打开或聚焦工作区内嵌的新建会话草稿标签页；支持指定研发目录或日常助手模式。 */
  const openCreateSessionDraft = React.useCallback(
    (presetWorkspace?: string, presetType?: "development" | "assistant") => {
      const trimmedPreset = typeof presetWorkspace === "string" ? presetWorkspace.trim() : ""
      if (presetType === "assistant") {
        setNewSessionType("assistant")
      } else if (trimmedPreset) {
        setNewSessionType("development")
        setNewWorkspace(trimmedPreset)
      } else if (presetType === "development") {
        setNewSessionType("development")
      } else if (!openTabIdsRef.current.includes(CREATE_SESSION_DRAFT_TAB_ID)) {
        const currentWs = latestTabStateRef.current.detail?.workspacePath?.trim() || ""
        if (currentWs) {
          setNewWorkspace((prev) => prev || currentWs)
        }
      }
      setOpenTabIds((prev) =>
        prev.includes(CREATE_SESSION_DRAFT_TAB_ID)
          ? prev
          : [...prev, CREATE_SESSION_DRAFT_TAB_ID]
      )
      setSelectedId(CREATE_SESSION_DRAFT_TAB_ID)
      setCreateFocusToken((n) => n + 1)
      setMobileShowDetail(true)
    },
    []
  )

  const closeSessionTab = React.useCallback((id: string) => {
    const clean = id.trim()
    if (!clean) return
    draftBySessionRef.current.delete(clean)
    tabSnapshotCacheRef.current.delete(clean)
    setUnreadTabIds((prev) => {
      if (!prev.has(clean)) return prev
      const next = new Set(prev)
      next.delete(clean)
      return next
    })
    setOpenTabIds((prev) => {
      const idx = prev.indexOf(clean)
      if (idx < 0) return prev
      const next = prev.filter((item) => item !== clean)
      if (selectedIdRef.current === clean) {
        const nextActive = next[idx] || next[idx - 1] || ""
        setSelectedId(nextActive)
        if (!nextActive) {
          setDetail(null)
          setMobileShowDetail(false)
        }
      }
      return next
    })
  }, [])

  const closeOtherTabs = React.useCallback((keepId: string) => {
    const clean = keepId.trim()
    if (!clean) return
    for (const key of Array.from(draftBySessionRef.current.keys())) {
      if (key !== clean) draftBySessionRef.current.delete(key)
    }
    for (const key of Array.from(tabSnapshotCacheRef.current.keys())) {
      if (key !== clean) tabSnapshotCacheRef.current.delete(key)
    }
    setUnreadTabIds(new Set())
    setOpenTabIds((prev) => (prev.includes(clean) ? [clean] : prev.slice(0, 1)))
    setSelectedId(clean)
  }, [])

  const closeAllTabs = React.useCallback(() => {
    draftBySessionRef.current.clear()
    tabSnapshotCacheRef.current.clear()
    setUnreadTabIds(new Set())
    setOpenTabIds([])
    setSelectedId("")
    setDetail(null)
    setMobileShowDetail(false)
  }, [])

  React.useEffect(() => {
    return subscribeDesktopLowPower((payload) => {
      if (!payload.active) return
      const keepId = selectedIdRef.current.trim()
      for (const key of Array.from(tabSnapshotCacheRef.current.keys())) {
        if (key !== keepId) {
          tabSnapshotCacheRef.current.delete(key)
        }
      }
      clearAvatarBlobCache()
    })
  }, [])

  // 按页缓存时间线投影、滚动锚点与增量游标对账状态
  const [projector] = React.useState(() => new SessionTimelineProjector())
  const [quoteDrafts, setQuoteDrafts] = React.useState<MessageQuoteDraftMap>({})
  const [highlightedQuoteMessageId, setHighlightedQuoteMessageId] = React.useState<string | null>(
    null
  )
  const quoteHighlightTimerRef = React.useRef<number | null>(null)
  const activeSessionQuote = selectedId
    ? getQuoteDraftForTarget(quoteDrafts, "session", selectedId)
    : null
  const activeSessionQuoteRef = React.useRef<MessageQuoteRef | null>(null)
  activeSessionQuoteRef.current = activeSessionQuote

  React.useEffect(() => {
    return () => {
      if (quoteHighlightTimerRef.current !== null) {
        window.clearTimeout(quoteHighlightTimerRef.current)
      }
    }
  }, [])

  const handleQuoteMessageForRow = React.useCallback(
    (quote: MessageQuoteRef) => {
      const targetId = selectedIdRef.current
      if (!targetId) return
      setQuoteDrafts((prev) => setQuoteDraftForTarget(prev, "session", targetId, quote))
      window.requestAnimationFrame(() => {
        composerTextareaRef.current?.focus()
      })
    },
    []
  )

  const handleClearActiveQuote = React.useCallback(() => {
    const targetId = selectedIdRef.current
    if (!targetId) return
    setQuoteDrafts((prev) => clearQuoteDraftForTarget(prev, "session", targetId))
  }, [])

  const handleJumpToQuoteForRow = React.useCallback(
    (quote: MessageQuoteRef) => {
      const container = viewportRef.current
      const rawId = quote.messageId.trim()
      if (!rawId) return
      const candidates = resolveQuoteJumpCandidateIds(rawId)
      let targetEl: HTMLElement | null = null
      let matchedId = rawId
      if (container) {
        // 1. 优先按权威 data-quote-message-id 精准定位（支持无显式 ID 的 timestamp / 跨端引用）
        const byQuoteAttr = container.querySelector<HTMLElement>(
          `[data-quote-message-id="${CSS.escape(rawId)}"]`
        )
        if (byQuoteAttr) {
          targetEl = byQuoteAttr
          matchedId = byQuoteAttr.getAttribute("data-message-id") || rawId
        }
        // 2. 兜底按 data-message-id 候选集匹配（含 u-/a- 前缀剥离与拼接）
        if (!targetEl) {
          for (const id of candidates) {
            const found = container.querySelector<HTMLElement>(
              `[data-message-id="${CSS.escape(id)}"]`
            )
            if (found) {
              targetEl = found
              matchedId = id
              break
            }
          }
        }
      }
      if (!targetEl) {
        toast.add({
          title: "未找到原消息",
          description: "原消息可能已被折叠或不在当前已加载历史中",
        })
        return
      }
      targetEl.scrollIntoView({ behavior: "smooth", block: "center" })
      setHighlightedQuoteMessageId(matchedId)
      if (quoteHighlightTimerRef.current !== null) {
        window.clearTimeout(quoteHighlightTimerRef.current)
      }
      quoteHighlightTimerRef.current = window.setTimeout(() => {
        setHighlightedQuoteMessageId((curr) => (curr === matchedId ? null : curr))
      }, 1800)
    },
    [toast]
  )
  const viewportRef = React.useRef<HTMLDivElement | null>(null)
  const [viewportNode, setViewportNode] = React.useState<HTMLDivElement | null>(null)
  const setViewportRef = React.useCallback((node: HTMLDivElement | null) => {
    viewportRef.current = node
    setViewportNode((prev) => (prev === node ? prev : node))
  }, [])
  const olderSentinelRef = React.useRef<HTMLDivElement | null>(null)
  const autoLoadReadyAtRef = React.useRef<number>(0)
  const autoFillCountRef = React.useRef<number>(0)
  const loadOlderRef = React.useRef<() => void>(() => {})
  const pendingPrependAnchorRef = React.useRef<{
    anchorMessageId: string | null
    anchorOffsetTop: number
    prevHeight: number
    prevTop: number
  } | null>(null)
  const detachedFromLatestRef = React.useRef(false)
  const eventsNextAfterRef = React.useRef<string | null>(null)
  const reconcilingSessionRef = React.useRef<string>("")
  const reconcileQueuedRef = React.useRef(false)
  const reconcileFollowupTimerRef = React.useRef<number | null>(null)
  const reconcileFnRef = React.useRef<(id: string) => Promise<void>>(async () => {})

  const listEpoch = useRequestEpoch()
  const detailEpoch = useRequestEpoch()
  const olderEpoch = useRequestEpoch()
  const reconcileEpoch = useRequestEpoch()
  const metaRefreshEpoch = useRequestEpoch()
  const changesEpoch = useRequestEpoch()
  const diffEpoch = useRequestEpoch()
  const gitSummaryEpoch = useRequestEpoch()

  React.useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchText.trim()), 250)
    return () => window.clearTimeout(t)
  }, [searchText])

  React.useEffect(() => {
    const t = window.setTimeout(() => setDebouncedChangedFilesQuery(changedFilesQuery.trim()), 220)
    return () => window.clearTimeout(t)
  }, [changedFilesQuery])

  // 初始化及切换会话类型时校准默认模型源；不支持目标类型的选择自动回落至首个可用模型源
  React.useEffect(() => {
    if (catalog.length === 0) return
    const next = pickFallbackModelSelectionForSessionType(
      catalog,
      newModelSelection,
      newSessionType
    )
    if (next !== newModelSelection) {
      setNewModelSelection(next)
    }
  }, [catalog, newModelSelection, newSessionType])

  // 旧筛选条件下发起的写操作完成后，不能抢占当前列表的请求。
  const currentList = React.useRef(acceptSessions)
  React.useLayoutEffect(() => {
    currentList.current = acceptSessions
    return () => listEpoch.cancel()
  }, [acceptSessions, listEpoch])
  const loadList = React.useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (currentList.current !== acceptSessions) return
      const req = listEpoch.begin()
      if (!opts.silent) setLoadingList(true)
      try {
        const resp = await sessionsApi.listAll({
          limit: 500,
          query: debouncedQuery || undefined,
          includeHidden: showHidden,
          signal: req.signal,
        })
        if (!req.isCurrent()) return
        const items = resp.items
        acceptSessions(items)
        if (!selectedIdRef.current && openTabIdsRef.current.length === 0 && items.length > 0) {
          openSessionTab(items[0].id)
        }
      } catch (err) {
        if (req.isCurrent()) failSessions(err)
      } finally {
        if (req.isCurrent()) setLoadingList(false)
      }
    },
    [debouncedQuery, showHidden, listEpoch, openSessionTab, acceptSessions, failSessions]
  )

  React.useEffect(() => {
    loadList()
  }, [loadList])

  const applySessionUpdates = React.useCallback(
    (updates: readonly (Partial<SessionSummaryItem> & { id: string })[]) => {
      if (updates.length === 0) return
      const byId = new Map(updates.map((s) => [s.id, s]))
      setSessions((prev) =>
        prev.map((item) => {
          const next = byId.get(item.id)
          return next ? { ...item, ...next } : item
        })
      )
      const currentSelected = selectedIdRef.current
      const updatedCurrent = currentSelected ? byId.get(currentSelected) : undefined
      if (updatedCurrent) {
        setDetail((prev) => {
          if (prev && prev.id === updatedCurrent.id) {
            return { ...prev, ...updatedCurrent }
          }
          if (!prev && typeof updatedCurrent.provider === "string") {
            return updatedCurrent as SessionSummaryItem
          }
          return prev
        })
      }
      // 同步更新后台 Tab 快照缓存中的会话状态，避免切回标签页时先回放过期的 running 状态
      for (const [tabId, patch] of byId) {
        const cached = tabSnapshotCacheRef.current.get(tabId)
        if (cached?.detail && cached.detail.id === tabId) {
          cached.detail = { ...cached.detail, ...patch }
        }
      }
    },
    [setSessions]
  )

  /** 仅同步会话元信息（状态、待审批、提问卡、改动文件与用量），不覆盖已加载的历史事件页。 */
  const refreshSelectedSessionMeta = React.useCallback(
    async (id: string) => {
      if (!id || id !== selectedIdRef.current) return
      const req = metaRefreshEpoch.begin()
      try {
        const wbResp = await sessionsApi.workbench(id, 1, req.signal).catch(() => null)
        if (!req.isCurrent() || id !== selectedIdRef.current || !wbResp) return
        if (wbResp.session) {
          setDetail(wbResp.session)
          setSessions((prev) =>
            prev.map((s) => (s.id === wbResp.session!.id ? { ...s, ...wbResp.session } : s))
          )
        }
        if (Array.isArray(wbResp.approvals)) setApprovals(wbResp.approvals)
        if (Array.isArray(wbResp.inputRequests)) {
          setInputRequests(wbResp.inputRequests.filter((r) => !r.status || r.status === "pending"))
        }
        if (wbResp.changes) {
          const nextTotal = resolveChangedFilesTotal(wbResp.changes)
          setChangedFilesTotal(nextTotal)
          // 审阅抽屉未打开时同步最新预览列表；若抽屉已打开并分页展开了更多文件，不将其截断回 8 条。
          if (!diffSheetOpenRef.current && Array.isArray(wbResp.changes.files)) {
            setChangedFiles(wbResp.changes.files)
            setChangedFilesFilteredTotal(nextTotal)
            setChangedFilesNextCursor(null)
          }
        }
        if (wbResp.events?.turnFileChanges) {
          setTurnFileChanges((prev) => ({ ...prev, ...wbResp.events!.turnFileChanges }))
        }
        if (wbResp.events?.turnFileCounts) {
          setTurnFileCounts((prev) => ({ ...prev, ...wbResp.events!.turnFileCounts }))
        }
        const tu = wbResp.tokenUsage || wbResp.events?.tokenUsage
        if (tu) {
          if (typeof tu.totalTokens === "number") setTokenTotal(tu.totalTokens)
          setFallbackContextUsage({
            lastEventTokens: tu.lastEventTokens,
            usedTokens: tu.lastEventTokens ?? tu.lastTokens ?? 0,
            contextWindow: tu.modelContextWindow ?? 0,
          })
        }
      } catch (err) {
        if (isAbortError(err)) return
      }
    },
    [metaRefreshEpoch, setSessions]
  )

  /**
   * 按服务端 `after` 游标增量补齐当前会话的新事件：
   * - 同一会话最多一个增量请求在途，重复通知合并为下一次补齐；
   * - 单轮最多顺序拉取 3 页（每页最多 240 条），仍有积压时调度下轮；
   * - 仅增量合并，绝不以最近 180 条快照覆盖已加载的更早历史。
   */
  const reconcileSelectedEvents = React.useCallback(
    async (id: string) => {
      if (!id || id !== selectedIdRef.current) return
      // 当前处于向上翻阅历史的脱离窗口时，不把实时尾页直接拼到旧窗口，避免产生断层或覆盖阅读位置
      if (detachedFromLatestRef.current) {
        return
      }
      if (reconcilingSessionRef.current === id) {
        reconcileQueuedRef.current = true
        return
      }
      reconcilingSessionRef.current = id
      reconcileQueuedRef.current = false
      const req = reconcileEpoch.begin()
      let hasRemainingBacklog = false
      let needsMetaRefresh = false
      try {
        let cursor = eventsNextAfterRef.current
        for (let pageIndex = 0; pageIndex < MAX_RECONCILE_PAGES_PER_CYCLE; pageIndex++) {
          if (!req.isCurrent() || id !== selectedIdRef.current || detachedFromLatestRef.current) return
          const resp = await sessionsApi.events(id, {
            limit: cursor ? HISTORY_EVENT_PAGE_LIMIT : INITIAL_EVENT_PAGE_LIMIT,
            after: cursor,
            signal: req.signal,
          })
          if (!req.isCurrent() || id !== selectedIdRef.current || detachedFromLatestRef.current) return
          const incoming = Array.isArray(resp.events) ? resp.events : []
          if (incoming.length > 0) {
            setEventPages((prevPages) => {
              const merged = mergeSessionEventPages(
                prevPages,
                incoming,
                "append",
                `s-${id}`
              )
              if (merged.trimmedOlder) {
                setHasMoreEvents(true)
              }
              return merged.pages
            })
            const stateSync = extractSessionStateFromReconciledEvents(id, incoming)
            if (stateSync.sessionPatch) {
              applySessionUpdates([{ ...stateSync.sessionPatch, id }])
            }
            if (stateSync.needsMetaRefresh) {
              needsMetaRefresh = true
            }
          }
          if (resp.turnFileChanges) {
            setTurnFileChanges((prev) => ({ ...prev, ...resp.turnFileChanges }))
          }
          if (resp.turnFileCounts) {
            setTurnFileCounts((prev) => ({ ...prev, ...resp.turnFileCounts }))
          }
          if (resp.tokenUsage) {
            if (typeof resp.tokenUsage.totalTokens === "number") {
              setTokenTotal(resp.tokenUsage.totalTokens)
            }
            setFallbackContextUsage({
              lastEventTokens: resp.tokenUsage.lastEventTokens,
              usedTokens: resp.tokenUsage.lastEventTokens ?? resp.tokenUsage.lastTokens ?? 0,
              contextWindow: resp.tokenUsage.modelContextWindow ?? 0,
            })
          }
          const nextAfter = resolveNextAfterCursor(
            incoming,
            resp.nextAfter,
            cursor,
            resp.nextAfterCursor
          )
          if (nextAfter) {
            eventsNextAfterRef.current = nextAfter
          }
          const advanced = Boolean(nextAfter && nextAfter !== cursor)
          cursor = nextAfter
          if (!resp.hasMore || incoming.length === 0 || !advanced) {
            hasRemainingBacklog = false
            break
          }
          hasRemainingBacklog = pageIndex === MAX_RECONCILE_PAGES_PER_CYCLE - 1
        }
        if (needsMetaRefresh && req.isCurrent() && id === selectedIdRef.current) {
          void refreshSelectedSessionMeta(id)
        }
      } catch (err) {
        if (isAbortError(err) || !req.isCurrent()) return
      } finally {
        if (reconcilingSessionRef.current === id) {
          reconcilingSessionRef.current = ""
        }
        if (
          (reconcileQueuedRef.current || hasRemainingBacklog) &&
          id === selectedIdRef.current
        ) {
          reconcileQueuedRef.current = false
          if (reconcileFollowupTimerRef.current !== null) {
            window.clearTimeout(reconcileFollowupTimerRef.current)
          }
          reconcileFollowupTimerRef.current = window.setTimeout(() => {
            reconcileFollowupTimerRef.current = null
            if (selectedIdRef.current === id) {
              void reconcileFnRef.current(id)
            }
          }, 250)
        }
      }
    },
    [applySessionUpdates, reconcileEpoch, refreshSelectedSessionMeta]
  )

  React.useEffect(() => {
    reconcileFnRef.current = reconcileSelectedEvents
  }, [reconcileSelectedEvents])

  const loadSelectedSession = React.useCallback(
    async (id: string, silent = false) => {
      if (!id) return
      const req = detailEpoch.begin()
      if (!silent) setLoadingDetail(true)
      try {
        // 首屏通过 /workbench 一次性获取元信息与最近 180 条规范事件
        const wbResp = await sessionsApi.workbench(id, INITIAL_EVENT_PAGE_LIMIT, req.signal).catch(
          (err) => {
            if (isAbortError(err)) throw err
            return null
          }
        )
        if (!req.isCurrent() || id !== selectedIdRef.current) return
        const evResp =
          wbResp?.events && Array.isArray(wbResp.events.events)
            ? wbResp.events
            : await sessionsApi.events(id, {
                limit: INITIAL_EVENT_PAGE_LIMIT,
                signal: req.signal,
              })
        if (!req.isCurrent() || id !== selectedIdRef.current) return
        if (wbResp?.session) {
          setDetail(wbResp.session)
        } else {
          const fallback = await sessionsApi.get(id, req.signal).catch(() => null)
          if (!req.isCurrent() || id !== selectedIdRef.current) return
          if (fallback?.session) setDetail(fallback.session)
        }
        const initialEvents = Array.isArray(evResp.events) ? evResp.events : []
        const merged = mergeSessionEventPages([], initialEvents, "replace", `s-${id}`)
        projector.clear()
        detachedFromLatestRef.current = false
        setDetachedFromLatest(false)
        setHasUnreadLatest(false)
        setEventPages(merged.pages)
        setHasMoreEvents(Boolean(evResp.hasMore) || merged.trimmedOlder)
        setEventsNextBefore(evResp.nextBefore ?? null)
        eventsNextAfterRef.current = resolveNextAfterCursor(
          merged.events,
          evResp.nextAfter,
          null,
          evResp.nextAfterCursor
        )
        setApprovals(Array.isArray(wbResp?.approvals) ? wbResp!.approvals! : [])
        setInputRequests(
          Array.isArray(wbResp?.inputRequests)
            ? wbResp!.inputRequests!.filter((r) => !r.status || r.status === "pending")
            : []
        )
        const previewFiles = Array.isArray(wbResp?.changes?.files) ? wbResp!.changes!.files! : []
        const totalChanged = resolveChangedFilesTotal(wbResp?.changes)
        setChangedFiles(previewFiles)
        setChangedFilesTotal(totalChanged)
        setChangedFilesFilteredTotal(totalChanged)
        setChangedFilesNextCursor(null)
        setTurnFileChanges({
          ...(wbResp?.events?.turnFileChanges || {}),
          ...(evResp.turnFileChanges || {}),
        })
        setTurnFileCounts({
          ...(wbResp?.events?.turnFileCounts || {}),
          ...(evResp.turnFileCounts || {}),
        })
        const tu = wbResp?.tokenUsage || evResp.tokenUsage
        setTokenTotal(tu?.totalTokens ?? 0)
        setFallbackContextUsage({
          lastEventTokens: tu?.lastEventTokens,
          usedTokens: tu?.lastEventTokens ?? tu?.lastTokens ?? 0,
          contextWindow: tu?.modelContextWindow ?? 0,
        })
      } catch (err) {
        if (isAbortError(err) || !req.isCurrent()) return
        if (!silent) {
          toast.add({
            title: "加载会话内容失败",
            description: err instanceof Error ? err.message : "请稍后重试",
            type: "error",
          })
        }
      } finally {
        if (!silent && req.isCurrent()) setLoadingDetail(false)
      }
    },
    [detailEpoch, projector]
  )

  // 切换选中会话时保存旧标签草稿与有界快照、取消在途请求，命中新标签快照则零白屏秒切并静默补齐增量
  React.useEffect(() => {
    const prevId = prevSelectedIdRef.current
    if (
      prevId &&
      prevId !== CREATE_SESSION_DRAFT_TAB_ID &&
      prevId !== selectedId &&
      openTabIdsRef.current.includes(prevId)
    ) {
      const snapState = latestTabStateRef.current
      if (snapState.draft.trim()) {
        draftBySessionRef.current.set(prevId, snapState.draft)
      } else {
        draftBySessionRef.current.delete(prevId)
      }
      if (snapState.eventPages.length > 0 || snapState.detail) {
        const cache = tabSnapshotCacheRef.current
        const trimmedSnapshot = trimEventPagesForTabSnapshot(
          snapState.eventPages,
          snapState.hasMoreEvents,
          snapState.eventsNextBefore
        )
        cache.delete(prevId)
        cache.set(prevId, {
          detail: snapState.detail,
          eventPages: trimmedSnapshot.pages,
          hasMoreEvents: trimmedSnapshot.hasMore,
          eventsNextBefore: trimmedSnapshot.nextBefore,
          eventsNextAfter: eventsNextAfterRef.current,
          approvals: snapState.approvals,
          inputRequests: snapState.inputRequests,
          changedFiles: snapState.changedFiles,
          changedFilesTotal: snapState.changedFilesTotal,
          turnFileChanges: snapState.turnFileChanges,
          turnFileCounts: snapState.turnFileCounts,
          tokenTotal: snapState.tokenTotal,
          fallbackContextUsage: snapState.fallbackContextUsage,
          scrollTop: viewportRef.current?.scrollTop ?? 0,
        })
        while (cache.size > MAX_TAB_SNAPSHOT_CACHE) {
          const oldest = cache.keys().next().value
          if (!oldest) break
          cache.delete(oldest)
        }
      }
    }
    prevSelectedIdRef.current = selectedId

    detailEpoch.cancel()
    olderEpoch.cancel()
    reconcileEpoch.cancel()
    metaRefreshEpoch.cancel()
    changesEpoch.cancel()
    diffEpoch.cancel()
    reconcilingSessionRef.current = ""
    reconcileQueuedRef.current = false
    if (reconcileFollowupTimerRef.current !== null) {
      window.clearTimeout(reconcileFollowupTimerRef.current)
      reconcileFollowupTimerRef.current = null
    }
    projector.clear()
    detachedFromLatestRef.current = false
    setDetachedFromLatest(false)
    setHasUnreadLatest(false)
    setJumpingToLatest(false)
    setLoadingOlderEvents(false)
    setActiveDiffPath("")
    setDiffPage(null)
    setDiffSheetOpen(false)
    setChangedFilesNextCursor(null)
    setLoadingChangedFiles(false)
    setChangedFilesQuery("")
    setDebouncedChangedFilesQuery("")
    setGitSheetOpen(false)
    setFsSheetOpen(false)
    setSelectedSubagentId("")
    setPlanExpanded(false)
    setPendingFiles([])
    setPreviewImage((prev) => (prev?.pendingFile ? null : prev))
    setOlderLoadError(false)
    setLoadedOlderHistory(false)
    // 切换或打开会话后短暂停用自动触顶预加载，避免首屏尚未滚到底部时误触发。
    autoLoadReadyAtRef.current = Date.now() + 350

    if (!selectedId || selectedId === CREATE_SESSION_DRAFT_TAB_ID) {
      eventsNextAfterRef.current = null
      setDetail(null)
      setEventPages([])
      setHasMoreEvents(false)
      setEventsNextBefore(null)
      setApprovals([])
      setInputRequests([])
      setChangedFiles([])
      setChangedFilesTotal(0)
      setChangedFilesFilteredTotal(0)
      setTurnFileChanges({})
      setTurnFileCounts({})
      setTokenTotal(0)
      setFallbackContextUsage({ usedTokens: 0, contextWindow: 0 })
      setDraft("")
      setLoadingDetail(false)
      return
    }

    setDraft(draftBySessionRef.current.get(selectedId) ?? "")

    const cached = tabSnapshotCacheRef.current.get(selectedId)
    if (cached) {
      // 刷新 LRU 顺序并立刻回放缓存快照，随后静默对账增量事件
      tabSnapshotCacheRef.current.delete(selectedId)
      tabSnapshotCacheRef.current.set(selectedId, cached)
      setDetail(cached.detail)
      setEventPages(cached.eventPages)
      setHasMoreEvents(cached.hasMoreEvents)
      setEventsNextBefore(cached.eventsNextBefore)
      eventsNextAfterRef.current = cached.eventsNextAfter
      setApprovals(cached.approvals)
      setInputRequests(cached.inputRequests)
      setChangedFiles(cached.changedFiles)
      setChangedFilesTotal(cached.changedFilesTotal)
      setChangedFilesFilteredTotal(cached.changedFilesTotal)
      setTurnFileChanges(cached.turnFileChanges)
      setTurnFileCounts(cached.turnFileCounts)
      setTokenTotal(cached.tokenTotal)
      setFallbackContextUsage(cached.fallbackContextUsage)
      pendingRestoreScrollRef.current = cached.scrollTop
      setLoadingDetail(false)
      void reconcileSelectedEvents(selectedId)
      void refreshSelectedSessionMeta(selectedId)
      return
    }

    eventsNextAfterRef.current = null
    setEventPages([])
    setHasMoreEvents(false)
    setEventsNextBefore(null)
    setChangedFiles([])
    setChangedFilesTotal(0)
    setChangedFilesFilteredTotal(0)
    setTurnFileChanges({})
    setTurnFileCounts({})
    setFallbackContextUsage({ usedTokens: 0, contextWindow: 0 })
    void loadSelectedSession(selectedId)
  }, [
    selectedId,
    loadSelectedSession,
    reconcileSelectedEvents,
    refreshSelectedSessionMeta,
    detailEpoch,
    olderEpoch,
    reconcileEpoch,
    metaRefreshEpoch,
    changesEpoch,
    diffEpoch,
    projector,
  ])

  // 组件卸载时清理补齐定时器
  React.useEffect(() => {
    return () => {
      if (reconcileFollowupTimerRef.current !== null) {
        window.clearTimeout(reconcileFollowupTimerRef.current)
      }
    }
  }, [])

  // 订阅共享 WebSocket 连接状态与会话通知信封（每标签页仅维护一条 /console-ws）
  React.useEffect(() => {
    const unsubStatus = consoleRealtime.subscribeStatus(setRealtimeStatus)
    const unsubMessages = consoleRealtime.subscribe((msg) => {
      if (msg.type === "console-snapshot") {
        const snapshotSessions = extractConsoleSnapshotSessions(msg.payload.sessions)
        const currentId = selectedIdRef.current
        const prevStatus =
          currentId && latestTabStateRef.current.detail?.id === currentId
            ? latestTabStateRef.current.detail.status
            : undefined
        if (snapshotSessions.length > 0) {
          applySessionUpdates(snapshotSessions)
        }
        const isReconnectSnapshot = hasReceivedRealtimeSnapshotRef.current
        hasReceivedRealtimeSnapshotRef.current = true
        const nextStatus = currentId
          ? snapshotSessions.find((s) => s.id === currentId)?.status
          : undefined
        const statusChanged = Boolean(prevStatus && nextStatus && prevStatus !== nextStatus)
        if (
          currentId &&
          currentId !== CREATE_SESSION_DRAFT_TAB_ID &&
          (isReconnectSnapshot || statusChanged)
        ) {
          if (!detachedFromLatestRef.current) {
            void reconcileSelectedEvents(currentId)
          }
          void refreshSelectedSessionMeta(currentId)
        }
        return
      }
      if (msg.type !== "console-sessions-update") return
      const { sessions: updatedSessions, events: notices, requiresReconcile } = msg.payload

      if (updatedSessions.length > 0) {
        applySessionUpdates(updatedSessions)
      }

      if (requiresReconcile) {
        void loadList({ silent: true })
      }

      const currentId = selectedIdRef.current
      if (notices.length > 0 && openTabIdsRef.current.length > 0) {
        const bgIds = notices
          .map((n) => n.sessionId)
          .filter(
            (sid): sid is string =>
              Boolean(sid) && sid !== currentId && openTabIdsRef.current.includes(sid)
          )
        if (bgIds.length > 0) {
          setUnreadTabIds((prev) => {
            let changed = false
            const next = new Set(prev)
            for (const sid of bgIds) {
              if (!next.has(sid)) {
                next.add(sid)
                changed = true
              }
            }
            return changed ? next : prev
          })
        }
      }
      if (!currentId || currentId === CREATE_SESSION_DRAFT_TAB_ID) return
      const matchedNotices = notices.filter((n) => n.sessionId === currentId)
      if (matchedNotices.length === 0) return

      // WS 通知仅作为失效提示，按 after 游标增量拉取规范事件，绝不直接拼接随机 ID 事件
      if (detachedFromLatestRef.current) {
        setHasUnreadLatest(true)
      } else {
        void reconcileSelectedEvents(currentId)
      }
      if (matchedNotices.some((n) => METADATA_REFRESH_NOTICE_TYPES.has(n.type))) {
        void refreshSelectedSessionMeta(currentId)
      }
    })
    return () => {
      unsubStatus()
      unsubMessages()
    }
  }, [applySessionUpdates, loadList, reconcileSelectedEvents, refreshSelectedSessionMeta])

  // WS 健康时仅做低频游标校准；断开时按 6 秒间隔以游标补齐，绝不重复全量拉取 Workbench
  React.useEffect(() => {
    if (!active || !selectedId || selectedId === CREATE_SESSION_DRAFT_TAB_ID) return
    const intervalMs =
      realtimeStatus === "connected" ? WS_CONNECTED_CALIBRATION_MS : WS_DISCONNECTED_POLL_MS
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return
      void reconcileSelectedEvents(selectedId)
      // 仅在当前会话仍处于活跃运行态时顺带校准元信息，兜底防止偶发漏帧导致状态长期卡在 running
      const currentStatus =
        latestTabStateRef.current.detail?.id === selectedId
          ? latestTabStateRef.current.detail.status
          : undefined
      if (isActiveConsoleSessionStatus(currentStatus)) {
        void refreshSelectedSessionMeta(selectedId)
      }
    }, intervalMs)
    return () => window.clearInterval(timer)
  }, [active, selectedId, realtimeStatus, reconcileSelectedEvents, refreshSelectedSessionMeta])

  const isCreateDraftActive = selectedId === CREATE_SESSION_DRAFT_TAB_ID

  const activeSession = isCreateDraftActive
    ? null
    : detail?.id === selectedId
      ? detail
      : sessions.find((s) => s.id === selectedId) ?? null

  // 仅在出现未消费的新 `session-followup-queue` 事件时同步快照，避免流式增量刷新 eventPages 重放旧快照覆盖最新状态
  React.useEffect(() => {
    const sid = activeSession?.id
    if (!sid || eventPages.length === 0) return
    for (let i = eventPages.length - 1; i >= 0; i--) {
      const found = extractLatestFollowUpQueueWithCursor(eventPages[i]!.events, sid)
      if (found) {
        const freshSnapshot = consumeFollowUpQueueIfNew(lastConsumedQueueCursorRef.current, found)
        if (freshSnapshot) {
          setFollowUpQueuesBySession((prev) => applyFollowUpQueueSnapshot(prev, freshSnapshot))
        }
        return
      }
    }
  }, [activeSession?.id, eventPages])

  const closeAllSessionRightPanels = React.useCallback(
    (except?: "browser" | "files" | "git" | "diff" | "subagent" | "plugin") => {
      if (except !== "browser") setBrowserOpen(false)
      if (except !== "files") setFsSheetOpen(false)
      if (except !== "git") setGitSheetOpen(false)
      if (except !== "diff") setDiffSheetOpen(false)
      if (except !== "subagent") setSelectedSubagentId("")
      if (except !== "plugin" && pluginHost?.drawerOpen) {
        pluginHost.closeDrawer()
      }
    },
    [pluginHost]
  )
  closeAllSessionRightPanelsRef.current = closeAllSessionRightPanels

  const openBrowserPanel = React.useCallback(() => {
    closeAllSessionRightPanels("browser")
    setBrowserOpen(true)
  }, [closeAllSessionRightPanels])

  const computerUse = useComputerUseWorkspace({
    active: active && Boolean(activeSession),
    open: browserOpen,
    canAutoExpand:
      !diffSheetOpen &&
      !gitSheetOpen &&
      !fsSheetOpen &&
      !selectedSubagentId &&
      !pluginHost?.drawerOpen,
    onRequestOpen: openBrowserPanel,
    gatewaySessionId: activeSession?.id,
    initialSessionId: activeSession?.computerUseSessionId,
  })

  // 切换左侧会话时若目标无活跃浏览器任务则自动收起侧栏。
  const prevBrowserSessionIdRef = React.useRef<string>("")
  React.useEffect(() => {
    const prevId = prevBrowserSessionIdRef.current
    prevBrowserSessionIdRef.current = selectedId
    if (!prevId || prevId === selectedId) return
    if (!selectedId || selectedId === CREATE_SESSION_DRAFT_TAB_ID) {
      setBrowserOpen(false)
      return
    }
    const target =
      detail?.id === selectedId
        ? detail
        : sessions.find((s) => s.id === selectedId) ?? null
    if (browserOpen && !target?.computerUseSessionId) {
      setBrowserOpen(false)
    }
  }, [selectedId, detail, sessions, browserOpen])

  const activePermissionOptions = getSessionPermissionOptions(catalog, activeSession)
  const draftPermissionOptions = getSessionPermissionOptions(catalog, {
    provider: newModelSelection.provider,
    providerConfigId: newModelSelection.providerConfigId,
    sessionType: newSessionType,
  })
  const draftPermissionMode = resolveSessionPermissionMode(draftPermissionOptions, newPermission)

  const recentWorkspaces = React.useMemo(
    () =>
      Array.from(
        new Set(
          sessions
            .map((s) => s.workspacePath?.trim())
            .filter((p): p is string => Boolean(p))
        )
      ),
    [sessions]
  )

  // 标签只需快照元数据。切换或关闭时同步有界缓存，不在输入和滚动时复制事件页。
  const [tabFallbacks, setTabFallbacks] = React.useState(new Map<string, SessionSummaryItem>())
  React.useEffect(() => {
    const next = new Map<string, SessionSummaryItem>()
    for (const id of openTabIds) {
      const summary = tabSnapshotCacheRef.current.get(id)?.detail
      if (summary) next.set(id, summary)
    }
    setTabFallbacks(next)
  }, [openTabIds, selectedId])

  const sessionTabViews = React.useMemo<SessionTabItemView[]>(() => {
    const byId = new Map<string, SessionSummaryItem>()
    for (const s of sessions) byId.set(s.id, s)
    if (detail?.id) {
      const existing = byId.get(detail.id)
      byId.set(detail.id, existing ? { ...existing, ...detail } : detail)
    }
    return openTabIds.map((id) => {
      if (id === CREATE_SESSION_DRAFT_TAB_ID) {
        return {
          id,
          title: "新建会话",
          isDraft: true,
        }
      }
      const meta = byId.get(id) ?? tabFallbacks.get(id)
      return {
        id,
        title: meta ? sessionTitle(meta) : `会话 ${id.slice(0, 6)}`,
        status: meta?.status,
        pendingApprovalCount: meta?.pendingApprovalCount,
        unread: unreadTabIds.has(id) && id !== selectedId,
      }
    })
  }, [openTabIds, sessions, detail, unreadTabIds, selectedId, tabFallbacks])

  // 轻量读取当前会话工作区的 Git 分支名称与变更计数（10 秒 TTL、最多 50 个工作区 LRU 缓存）
  const activeWorkspacePath = activeSession?.workspacePath || ""
  React.useEffect(() => {
    if (!activeWorkspacePath) {
      gitSummaryEpoch.cancel()
      setGitSummary(null)
      return
    }
    const cache = gitSummaryCacheRef.current
    const cached = cache.get(activeWorkspacePath)
    if (cached && Date.now() - cached.at < GIT_SUMMARY_TTL_MS) {
      // 命中后刷新 LRU 顺序
      cache.delete(activeWorkspacePath)
      cache.set(activeWorkspacePath, cached)
      setGitSummary({
        workspacePath: activeWorkspacePath,
        branch: cached.branch,
        changeCount: cached.changeCount,
      })
      return
    }
    const req = gitSummaryEpoch.begin()
    sessionsApi
      .gitStatus(activeWorkspacePath, 0, 1, req.signal)
      .then((resp) => {
        if (!req.isCurrent()) return
        if (resp.state !== "repository") {
          setGitSummary(null)
          return
        }
        const branch =
          resp.branch || (resp.detached ? resp.commit?.shortHash || "HEAD" : "")
        const changeCount =
          (resp.counts?.staged ?? 0) +
          (resp.counts?.unstaged ?? 0) +
          (resp.counts?.untracked ?? 0)
        cache.delete(activeWorkspacePath)
        cache.set(activeWorkspacePath, {
          at: Date.now(),
          branch,
          changeCount,
        })
        while (cache.size > MAX_GIT_SUMMARY_CACHE) {
          const oldest = cache.keys().next().value
          if (!oldest) break
          cache.delete(oldest)
        }
        setGitSummary({ workspacePath: activeWorkspacePath, branch, changeCount })
      })
      .catch((err) => {
        if (isAbortError(err) || !req.isCurrent()) return
        setGitSummary(null)
      })
  }, [activeWorkspacePath, gitSummaryEpoch])

  const groupedSessions = React.useMemo(() => {
    type SessionGroup = {
      key: string
      name: string
      kind: "pinned" | "workspace" | "general"
      workspacePath?: string
      items: SessionSummaryItem[]
      runningCount: number
      pendingCount: number
    }
    const pinned: SessionSummaryItem[] = []
    const general: SessionSummaryItem[] = []
    const workspaceMap = new Map<string, SessionGroup>()
    for (const s of sessions) {
      if (s.pinned) {
        pinned.push(s)
        continue
      }
      const ws = (s.workspacePath || "").replace(/\/+$/, "")
      // 日常助手或未绑定工作区目录的会话统一归入顶部的「日常会话」，与研发项目目录明确区隔。
      if (s.sessionType === "assistant" || !ws) {
        general.push(s)
        continue
      }
      let entry = workspaceMap.get(ws)
      if (!entry) {
        entry = {
          key: ws,
          name: workspaceGroupName(ws),
          kind: "workspace",
          workspacePath: ws,
          items: [],
          runningCount: 0,
          pendingCount: 0,
        }
        workspaceMap.set(ws, entry)
      }
      entry.items.push(s)
      if (s.status === "running" || s.status === "starting") entry.runningCount += 1
      if ((s.pendingApprovalCount ?? 0) > 0) entry.pendingCount += 1
    }
    const groups: SessionGroup[] = []
    if (pinned.length > 0) {
      groups.push({
        key: "__pinned__",
        name: "置顶会话",
        kind: "pinned",
        items: pinned,
        runningCount: pinned.filter((s) => s.status === "running" || s.status === "starting").length,
        pendingCount: pinned.filter((s) => (s.pendingApprovalCount ?? 0) > 0).length,
      })
    }
    if (general.length > 0) {
      groups.push({
        key: "__general__",
        name: "日常会话",
        kind: "general",
        items: general,
        runningCount: general.filter((s) => s.status === "running" || s.status === "starting").length,
        pendingCount: general.filter((s) => (s.pendingApprovalCount ?? 0) > 0).length,
      })
    }
    groups.push(...Array.from(workspaceMap.values()))
    return groups
  }, [sessions])

  const pendingApprovalSessions = React.useMemo(
    () => sessions.filter((s) => (s.pendingApprovalCount ?? 0) > 0),
    [sessions]
  )
  const totalPendingApprovals = React.useMemo(
    () => pendingApprovalSessions.reduce((sum, s) => sum + (s.pendingApprovalCount ?? 0), 0),
    [pendingApprovalSessions]
  )

  const onSessionsSyncRef = React.useRef(onSessionsSync)
  React.useEffect(() => {
    onSessionsSyncRef.current = onSessionsSync
  }, [onSessionsSync])
  React.useEffect(() => {
    if (hasLoadedOnce) onSessionsSyncRef.current?.(sessions)
  }, [sessions, hasLoadedOnce])

  const persistCollapsed = React.useCallback((next: Set<string>) => {
    try {
      window.localStorage.setItem(
        "rcodexConsoleCollapsedProjects",
        JSON.stringify(Array.from(next))
      )
    } catch {
      // 忽略存储异常
    }
  }, [])

  const toggleProjectGroup = React.useCallback(
    (key: string) => {
      setCollapsedGroups((prev) => {
        const next = new Set(prev)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        persistCollapsed(next)
        return next
      })
    },
    [persistCollapsed]
  )

  const handleJumpToNextPendingApproval = React.useCallback(() => {
    if (pendingApprovalSessions.length === 0) return
    const curIdx = pendingApprovalSessions.findIndex((s) => s.id === selectedId)
    const target =
      curIdx >= 0
        ? pendingApprovalSessions[(curIdx + 1) % pendingApprovalSessions.length]
        : pendingApprovalSessions[0]
    if (!target) return
    const ws = (target.workspacePath || "").replace(/\/+$/, "")
    const groupKey = target.pinned
      ? "__pinned__"
      : target.sessionType === "assistant" || !ws
        ? "__general__"
        : ws
    setCollapsedGroups((prev) => {
      if (!prev.has(groupKey)) return prev
      const next = new Set(prev)
      next.delete(groupKey)
      persistCollapsed(next)
      return next
    })
    openSessionTab(target.id)
    setMobileShowDetail(true)
  }, [pendingApprovalSessions, selectedId, persistCollapsed, openSessionTab])

  const allGroupsCollapsed =
    groupedSessions.length > 0 && groupedSessions.every((g) => collapsedGroups.has(g.key))

  function handleToggleAllGroups() {
    if (allGroupsCollapsed) {
      const empty = new Set<string>()
      setCollapsedGroups(empty)
      persistCollapsed(empty)
    } else {
      const all = new Set(groupedSessions.map((g) => g.key))
      setCollapsedGroups(all)
      persistCollapsed(all)
    }
  }

  const { items: timeline, metrics } = React.useMemo(
    () =>
      projector.project(eventPages, {
        turnFileChanges,
        turnFileCounts,
        sessionStatus: activeSession?.status,
      }),
    [projector, eventPages, turnFileChanges, turnFileCounts, activeSession?.status]
  )

  const changedFilesRef = React.useRef(changedFiles)
  React.useLayoutEffect(() => {
    changedFilesRef.current = changedFiles
  })
  const openDiffForFileRef = React.useRef<(path: string) => Promise<void>>(async () => {})
  const sendTurnPayloadRef = React.useRef<
    (prompt: string, files: File[]) => Promise<void>
  >(async () => {})

  const handleOpenDiffFileForRow = React.useCallback((filePath: string) => {
    closeAllSessionRightPanels("diff")
    setDiffSheetOpen(true)
    void openDiffForFileRef.current(filePath)
  }, [closeAllSessionRightPanels])

  const handleReviewTurnFilesForRow = React.useCallback((firstTurnPath?: string) => {
    closeAllSessionRightPanels("diff")
    setDiffSheetOpen(true)
    const targetPath = firstTurnPath || changedFilesRef.current[0]?.path
    if (targetPath) void openDiffForFileRef.current(targetPath)
  }, [closeAllSessionRightPanels])

  const handleLocateFileForRow = React.useCallback((relPath: string) => {
    setFsSheetInitialFilePath(relPath)
    closeAllSessionRightPanels("files")
    setFsSheetOpen(true)
  }, [closeAllSessionRightPanels])

  const handlePreviewImageForRow = React.useCallback((url: string, name: string) => {
    setPreviewImage({ url, name })
  }, [])

  const handleRememberConclusionForRow = React.useCallback(
    (rawText: string, messageId: string) => {
      setRememberTarget({ rawText, messageId })
    },
    []
  )

  const handleRetryErrorForRow = React.useCallback((text: string) => {
    void sendTurnPayloadRef.current(text, []).catch(() => {})
  }, [])

  const handlePrefillErrorForRow = React.useCallback((text: string) => {
    setDraft(text)
    composerTextareaRef.current?.focus()
  }, [])

  const selectedSubagent = React.useMemo<SessionSubagentItem | null>(
    () => (selectedSubagentId ? metrics.subagents.find((a) => a.id === selectedSubagentId) ?? null : null),
    [selectedSubagentId, metrics.subagents]
  )

  React.useLayoutEffect(() => {
    sendTurnPayloadRef.current = async (prompt: string, files: File[]) => sendTurnPayload(prompt, files)
    openDiffForFileRef.current = (filePath: string) => openDiffForFile(filePath)
  })

  // 任一右侧抽屉/面板展开时自动收起浏览器侧栏，保证同一视口右侧单抽屉互斥。
  React.useEffect(() => {
    if (
      diffSheetOpen ||
      gitSheetOpen ||
      fsSheetOpen ||
      Boolean(selectedSubagentId) ||
      Boolean(pluginHost?.drawerOpen)
    ) {
      setBrowserOpen(false)
    }
  }, [
    diffSheetOpen,
    gitSheetOpen,
    fsSheetOpen,
    selectedSubagentId,
    pluginHost?.drawerOpen,
  ])

  // 历史页前插后保持当前阅读锚点，或切换已缓存选项卡时恢复滚动位置
  React.useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    if (pendingRestoreScrollRef.current !== null) {
      const targetTop = pendingRestoreScrollRef.current
      pendingRestoreScrollRef.current = null
      viewport.scrollTop = targetTop
      return
    }
    const pending = pendingPrependAnchorRef.current
    if (!pending) return
    pendingPrependAnchorRef.current = null
    const alignAnchor = () => {
      if (!viewportRef.current) return false
      if (pending.anchorMessageId) {
        const escapedId =
          typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(pending.anchorMessageId)
            : pending.anchorMessageId.replace(/["\\]/g, "\\$&")
        const anchorEl = viewportRef.current.querySelector<HTMLElement>(
          `[data-message-id="${escapedId}"]`
        )
        if (anchorEl) {
          const nextOffsetTop =
            anchorEl.getBoundingClientRect().top -
            viewportRef.current.getBoundingClientRect().top
          const drift = nextOffsetTop - pending.anchorOffsetTop
          if (Math.abs(drift) > 0.5) {
            viewportRef.current.scrollTop += drift
          }
          return true
        }
      }
      return false
    }

    if (alignAnchor()) {
      // 补偿 MessageScrollerItem 的 content-visibility:auto 在首帧布局后的真实高度微差。
      const rafId = window.requestAnimationFrame(() => {
        alignAnchor()
      })
      return () => window.cancelAnimationFrame(rafId)
    }
    const delta = viewport.scrollHeight - pending.prevHeight
    if (delta > 0) {
      viewport.scrollTop = pending.prevTop + delta
    }
  }, [timeline, viewportNode])

  const timelineKeys = React.useMemo(() => timeline.map((item) => item.id), [timeline])
  const {
    virtualized: virtualizedTimeline,
    startIndex: virtualTimelineStart,
    endIndex: virtualTimelineEnd,
    topSpacerPx: virtualTimelineTopSpacerPx,
    bottomSpacerPx: virtualTimelineBottomSpacerPx,
    getMeasureRef: getTimelineMeasureRef,
  } = useVirtualMessageWindow({
    scopeKey: selectedId,
    itemKeys: timelineKeys,
    viewportRef,
    viewportElement: viewportNode,
    gapPx: 28,
    pinTail: !detachedFromLatest,
  })

  const effectiveTokens = metrics.totalTokens || tokenTotal
  const effectiveContextUsed = metrics.contextUsedTokens || (activeSession?.provider === "antigravity"
    ? fallbackContextUsage.lastEventTokens ?? 0
    : fallbackContextUsage.usedTokens)
  const effectiveContextWindow = metrics.contextWindow || fallbackContextUsage.contextWindow

  const isRunning = activeSession?.status === "running" || activeSession?.status === "starting"
  const activeApprovals =
    approvals.length > 0 ? approvals : activeSession?.pendingApprovals ?? []

  async function handleLoadOlderEvents() {
    if (!selectedId || !hasMoreEvents || eventsNextBefore === null || loadingOlderEvents) return
    const targetId = selectedId
    const req = olderEpoch.begin()
    const basePages = eventPages
    const prevTopItemIds = new Set(timeline.map((item) => item.id))
    setLoadingOlderEvents(true)
    setOlderLoadError(false)
    try {
      let cursor: string | number | null = eventsNextBefore
      let nextHasMore: boolean = hasMoreEvents
      const accumulatedEvents: RawSessionEventEntry[] = []
      let mergedTurnFileChanges: Record<string, TurnFileChangeSummary | SessionWorkbenchFileChange[]> =
        {}
      let mergedTurnFileCounts: Record<string, number> = {}

      for (let attempt = 0; attempt < MAX_OLDER_BACKFILL_PAGES; attempt += 1) {
        if (!cursor) break
        const older = await sessionsApi.events(targetId, {
          limit: HISTORY_EVENT_PAGE_LIMIT,
          before: cursor,
          signal: req.signal,
        })
        if (!req.isCurrent() || targetId !== selectedIdRef.current) return
        const olderItems = Array.isArray(older.events) ? older.events : []
        if (olderItems.length > 0) {
          accumulatedEvents.unshift(...olderItems)
        }
        if (older.turnFileChanges) {
          mergedTurnFileChanges = { ...older.turnFileChanges, ...mergedTurnFileChanges }
        }
        if (older.turnFileCounts) {
          mergedTurnFileCounts = { ...older.turnFileCounts, ...mergedTurnFileCounts }
        }
        nextHasMore = Boolean(older.hasMore)
        const nextCursor = older.nextBefore ?? null
        const cursorAdvanced = nextCursor !== null && String(nextCursor) !== String(cursor)
        cursor = nextCursor

        if (!nextHasMore || !cursorAdvanced) {
          break
        }

        // 检查本次累计前插是否已产生新的可见对话/卡片项；若全被折叠进既有执行流水，则静默补拉下一页。
        const previewMerged = mergeSessionEventPages(
          basePages,
          accumulatedEvents,
          "prepend",
          `s-${targetId}`
        )
        const previewTimeline = buildSessionTimeline(previewMerged.events, {
          sessionStatus: activeSession?.status,
        }).items
        let newTopCount = 0
        let hasNewConversationItem = false
        for (const item of previewTimeline) {
          if (prevTopItemIds.has(item.id)) continue
          newTopCount += 1
          if (item.kind === "user" || item.kind === "assistant" || item.kind === "error") {
            hasNewConversationItem = true
            break
          }
        }
        if (hasNewConversationItem || newTopCount >= 2) {
          break
        }
      }

      if (!req.isCurrent() || targetId !== selectedIdRef.current) return
      if (viewportRef.current) {
        const viewport = viewportRef.current
        const viewportRect = viewport.getBoundingClientRect()
        let anchorMessageId: string | null = null
        let anchorOffsetTop = 0
        const items = viewport.querySelectorAll<HTMLElement>("[data-message-id]")
        for (const el of items) {
          const rect = el.getBoundingClientRect()
          if (rect.bottom >= viewportRect.top) {
            anchorMessageId = el.getAttribute("data-message-id")
            anchorOffsetTop = rect.top - viewportRect.top
            break
          }
        }
        pendingPrependAnchorRef.current = {
          anchorMessageId,
          anchorOffsetTop,
          prevHeight: viewport.scrollHeight,
          prevTop: viewport.scrollTop,
        }
      }
      if (accumulatedEvents.length > 0) {
        setEventPages((prevPages) => {
          const merged = mergeSessionEventPages(
            prevPages,
            accumulatedEvents,
            "prepend",
            `s-${targetId}`
          )
          if (merged.trimmedNewer) {
            detachedFromLatestRef.current = true
            setDetachedFromLatest(true)
          }
          return merged.pages
        })
      }
      if (Object.keys(mergedTurnFileChanges).length > 0) {
        setTurnFileChanges((prev) => ({ ...mergedTurnFileChanges, ...prev }))
      }
      if (Object.keys(mergedTurnFileCounts).length > 0) {
        setTurnFileCounts((prev) => ({ ...mergedTurnFileCounts, ...prev }))
      }
      setLoadedOlderHistory(true)
      setHasMoreEvents(nextHasMore)
      setEventsNextBefore(cursor)
    } catch (err) {
      if (isAbortError(err) || !req.isCurrent()) return
      setOlderLoadError(true)
      toast.add({
        title: "加载更早记录失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      if (req.isCurrent()) setLoadingOlderEvents(false)
    }
  }

  React.useEffect(() => {
    loadOlderRef.current = () => {
      void handleLoadOlderEvents()
    }
  })

  React.useEffect(() => {
    autoFillCountRef.current = 0
  }, [selectedId])

  // 顶部哨兵无感预加载 + 超高视口首屏未满自动补拉更早历史（上限 4 页防死循环）。
  React.useEffect(() => {
    const viewport = viewportNode ?? viewportRef.current
    const sentinel = olderSentinelRef.current
    if (
      !viewport ||
      !sentinel ||
      !selectedId ||
      selectedId === CREATE_SESSION_DRAFT_TAB_ID ||
      !hasMoreEvents ||
      eventsNextBefore === null ||
      loadingOlderEvents ||
      loadingDetail ||
      olderLoadError ||
      timeline.length === 0
    ) {
      return
    }

    let deferredTimer: number | null = null
    const maybeTrigger = () => {
      const remaining = autoLoadReadyAtRef.current - Date.now()
      if (remaining > 0) {
        if (deferredTimer === null) {
          deferredTimer = window.setTimeout(() => {
            deferredTimer = null
            maybeTrigger()
          }, remaining + 16)
        }
        return
      }
      if (
        canAutoFillViewportHistory({
          hasMore: hasMoreEvents,
          loadingInitial: loadingDetail,
          loadingOlder: loadingOlderEvents,
          olderError: olderLoadError,
          itemCount: timeline.length,
          scrollHeight: viewport.scrollHeight,
          clientHeight: viewport.clientHeight,
          autoFilledPages: autoFillCountRef.current,
        })
      ) {
        autoFillCountRef.current += 1
        loadOlderRef.current()
        return
      }
      if (viewport.scrollHeight <= viewport.clientHeight + 48) return
      if (viewport.scrollTop > OLDER_PRELOAD_ROOT_MARGIN_PX + 80) return
      loadOlderRef.current()
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          maybeTrigger()
        }
      },
      {
        root: viewport,
        rootMargin: `${OLDER_PRELOAD_ROOT_MARGIN_PX}px 0px 0px 0px`,
        threshold: 0,
      }
    )
    observer.observe(sentinel)
    maybeTrigger()
    return () => {
      observer.disconnect()
      if (deferredTimer !== null) window.clearTimeout(deferredTimer)
    }
  }, [
    selectedId,
    viewportNode,
    hasMoreEvents,
    eventsNextBefore,
    loadingOlderEvents,
    loadingDetail,
    olderLoadError,
    timeline.length,
  ])

  /** 从脱离最新尾部的历史浏览窗口快速跳回实时最新消息。 */
  async function handleJumpToLatest() {
    if (!selectedId || jumpingToLatest) return
    const targetId = selectedId
    olderEpoch.cancel()
    setJumpingToLatest(true)
    try {
      await loadSelectedSession(targetId, true)
      if (targetId !== selectedIdRef.current) return
      window.requestAnimationFrame(() => {
        const viewport = viewportRef.current
        if (viewport) {
          viewport.scrollTop = viewport.scrollHeight
        }
      })
    } finally {
      setJumpingToLatest(false)
    }
  }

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

  // WebSocket 断连超过 3 秒展示轻量重连横幅，恢复后立即隐藏
  React.useEffect(() => {
    if (!active || realtimeStatus === "connected") {
      setWsReconnectBannerVisible(false)
      return
    }
    const timer = window.setTimeout(() => {
      setWsReconnectBannerVisible(true)
    }, 3000)
    return () => window.clearTimeout(timer)
  }, [active, realtimeStatus])

  async function waitUntilSessionIdle(sessionId: string, timeoutMs = 6000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const detail = await sessionsApi.get(sessionId)
      const status = detail.session?.status
      if (status !== "running" && status !== "starting") {
        return true
      }
      await new Promise((resolve) => window.setTimeout(resolve, 160))
    }
    return false
  }

  async function sendTurnPayload(
    promptText: string,
    filesToSend: File[],
    options?: { interrupt?: boolean }
  ) {
    const prompt = resolveSessionTurnPrompt(promptText, filesToSend)
    if (!activeSession || (!prompt && filesToSend.length === 0) || sending) return
    const targetSessionId = activeSession.id
    const forceInterrupt = options?.interrupt === true
    if (forceInterrupt && interruptLockRef.current) return
    if (forceInterrupt) {
      interruptLockRef.current = true
      setInterrupting(true)
    }
    setSending(true)
    try {
      const uploaded =
        filesToSend.length > 0
          ? await sessionsApi.uploadAttachments(targetSessionId, filesToSend)
          : []
      const isQueueDefaultEngine = activeSession.midTurnInputMode === "queue_default"
      const steerDeliveryMode = resolveSessionSteerDeliveryMode(
        activeSession.midTurnInputMode,
        forceInterrupt
      )
      if (forceInterrupt && !isQueueDefaultEngine) {
        await sessionsApi.interrupt(targetSessionId)
        const settled = await waitUntilSessionIdle(targetSessionId)
        if (!settled) {
          throw new Error("等待当前执行中断超时，请稍后重试")
        }
      }
      const activeQuoteForSend = activeSessionQuoteRef.current ?? undefined
      const sendRes = await sessionsApi.sendTurn(
        targetSessionId,
        prompt,
        forceInterrupt ? isQueueDefaultEngine : isRunning,
        uploaded,
        steerDeliveryMode || activeQuoteForSend
          ? {
              ...(steerDeliveryMode ? { deliveryMode: steerDeliveryMode } : {}),
              ...(activeQuoteForSend ? { quote: activeQuoteForSend } : {}),
            }
          : undefined
      )
      if (activeQuoteForSend) {
        setQuoteDrafts((prev) => clearQuoteDraftForTarget(prev, "session", targetSessionId))
      }
      const queuedInput = parseQueuedInputSummary(sendRes?.queuedInput)
      if (queuedInput) {
        setFollowUpQueuesBySession((prev) =>
          appendOptimisticQueuedInput(prev, targetSessionId, {
            ...queuedInput,
            promptPreview: queuedInput.promptPreview || prompt,
            attachmentCount: uploaded.length,
          })
        )
      }
      await Promise.all([
        detachedFromLatestRef.current
          ? loadSelectedSession(targetSessionId, true)
          : reconcileSelectedEvents(targetSessionId),
        refreshSelectedSessionMeta(targetSessionId),
        loadList({ silent: true }),
      ])
    } catch (err) {
      toast.add({
        title: "发送失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
      throw err
    } finally {
      if (forceInterrupt) {
        interruptLockRef.current = false
        setInterrupting(false)
      }
      setSending(false)
    }
  }

  async function handleCancelQueuedInput(sessionId: string, queueId: string) {
    if (!sessionId || !queueId || queueActionLockRef.current) return
    queueActionLockRef.current = true
    setQueueActionBusy(true)
    try {
      const res = await sessionsApi.cancelQueuedInput(sessionId, queueId)
      setFollowUpQueuesBySession((prev) =>
        applyFollowUpQueueSnapshot(prev, {
          sessionId,
          items: res.queue,
          reason: "cancelled",
        })
      )
    } catch (err) {
      toast.add({
        title: "取消排队失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      queueActionLockRef.current = false
      setQueueActionBusy(false)
    }
  }

  async function handleInterruptAndSendQueued(sessionId: string, item: QueuedInputSummary) {
    if (!sessionId || !item.queueId || queueActionLockRef.current) return
    queueActionLockRef.current = true
    setQueueActionBusy(true)
    try {
      // 统一走服务端原子 send-now 契约，保留完整原文与附件，兼容 running 打断与 paused_on_error 立即续发；失败保留原队列项。
      const res = await sessionsApi.sendQueuedInputNow(sessionId, item.queueId)
      setFollowUpQueuesBySession((prev) =>
        applyFollowUpQueueSnapshot(prev, {
          sessionId,
          items: res.queue,
          reason: "dequeued",
        })
      )
      await Promise.all([
        detachedFromLatestRef.current
          ? loadSelectedSession(sessionId, true)
          : reconcileSelectedEvents(sessionId),
        refreshSelectedSessionMeta(sessionId),
        loadList({ silent: true }),
      ])
    } catch (err) {
      toast.add({
        title: "立即发送失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      queueActionLockRef.current = false
      setQueueActionBusy(false)
    }
  }

  async function handleClearPausedQueue(sessionId: string) {
    const items = followUpQueuesBySession[sessionId]?.items ?? []
    if (!sessionId || items.length === 0 || queueActionLockRef.current) return
    queueActionLockRef.current = true
    setQueueActionBusy(true)
    try {
      for (const item of items) {
        try {
          await sessionsApi.cancelQueuedInput(sessionId, item.queueId)
        } catch {
          // 单条已出队时忽略继续清理其余项
        }
      }
      setFollowUpQueuesBySession((prev) =>
        applyFollowUpQueueSnapshot(prev, { sessionId, items: [], reason: "cancelled" })
      )
    } finally {
      queueActionLockRef.current = false
      setQueueActionBusy(false)
    }
  }

  async function handleSend(options?: { interrupt?: boolean }) {
    if (!activeSession || (!draft.trim() && pendingFiles.length === 0) || sending || interrupting) {
      return
    }
    sendFeedback.triggerSendFeedback()
    const prompt = draft.trim()
    const rememberMatch = prompt.match(/^\/remember(?:\s+([\s\S]+))?$/i)
    if (rememberMatch && pendingFiles.length === 0) {
      setDraft("")
      setRememberTarget({ rawText: (rememberMatch[1] || "").trim() })
      return
    }
    const forgetMatch = prompt.match(/^\/forget\s+([\s\S]+)$/i)
    if (forgetMatch && pendingFiles.length === 0) {
      const q = forgetMatch[1]!.trim()
      if (q) {
        setDraft("")
        setForgetQuery(q)
        return
      }
    }
    const filesToSend = pendingFiles.slice()
    setDraft("")
    setPendingFiles([])
    setPreviewImage((prev) => (prev?.pendingFile ? null : prev))
    try {
      await sendTurnPayload(prompt, filesToSend, options)
    } catch {
      setDraft(prompt)
      setPendingFiles(filesToSend)
    }
  }

  const reedit = useMessageReedit({
    draft, setDraft, input: composerTextareaRef, blocked: sending || interrupting,
    target: activeSession?.id, running: isRunning,
    stop: async () => {
      if (!activeSession || interruptLockRef.current) return false
      const id = activeSession.id
      interruptLockRef.current = true
      setInterrupting(true)
      try {
        const result = await sessionsApi.interrupt(id)
        if (result.ok === false || selectedIdRef.current !== id) return false
        void Promise.all([reconcileSelectedEvents(id), refreshSelectedSessionMeta(id)]).catch(() => {})
        return true
      } finally {
        interruptLockRef.current = false
        setInterrupting(false)
      }
    },
  })
  async function handleInterrupt() {
    if (!activeSession || interruptLockRef.current) return
    interruptLockRef.current = true
    setInterrupting(true)
    try {
      await sessionsApi.interrupt(activeSession.id)
      toast.add({ title: "已请求中断当前执行", type: "info" })
      await Promise.all([
        reconcileSelectedEvents(activeSession.id),
        refreshSelectedSessionMeta(activeSession.id),
      ])
    } catch (err) {
      toast.add({
        title: "中断失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      interruptLockRef.current = false
      setInterrupting(false)
    }
  }

  async function handleModelChange(next: ModelPickerValue) {
    if (!activeSession || savingRuntime) return
    // 松手时与滑条清除拖动预览同批更新，旧会话快照不会抢回选中态。
    setPendingModel({ sessionId: activeSession.id, value: next })
    setSavingRuntime(true)
    try {
      const resp = await sessionsApi.updateRuntimeConfig(activeSession.id, {
        model: next.model || null,
        reasoningEffort: next.reasoningEffort || null,
        serviceTier: next.serviceTier || null,
      })
      if (resp.session) {
        if (selectedIdRef.current === activeSession.id) {
          metaRefreshEpoch.cancel()
          setDetail(resp.session)
        }
        setSessions((prev) =>
          prev.map((s) => (s.id === resp.session.id ? { ...s, ...resp.session } : s))
        )
      }
      toast.add({ title: "模型与推理配置已更新", type: "success" })
    } catch (err) {
      toast.add({
        title: "切换模型失败",
        description: err instanceof Error ? err.message : "当前会话可能不支持动态切换",
        type: "error",
      })
    } finally {
      setPendingModel(null)
      setSavingRuntime(false)
    }
  }

  async function handlePermissionChange(mode: string) {
    if (
      !activeSession ||
      savingRuntime ||
      !activePermissionOptions.some((option) => option.value === mode)
    ) return
    setSavingRuntime(true)
    setPermOpen(false)
    try {
      const resp = await sessionsApi.updateRuntimeConfig(activeSession.id, {
        model: activeSession.modelOverride ?? undefined,
        reasoningEffort: activeSession.reasoningEffort ?? undefined,
        permissionMode: mode,
      })
      if (resp.session) {
        setDetail(resp.session)
        setSessions((prev) =>
          prev.map((s) => (s.id === resp.session.id ? { ...s, ...resp.session } : s))
        )
      }
      toast.add({ title: "权限模式已更新", type: "success" })
    } catch (err) {
      toast.add({
        title: "切换权限失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setSavingRuntime(false)
    }
  }

  async function handleApproval(
    approvalId: string,
    decision: "approved" | "rejected" | "always",
    approval?: SessionPendingApproval
  ) {
    if (!activeSession || approvalLockRef.current.has(approvalId)) return
    const isHumanBrowserInput = approval
      ? isComputerUseHumanInputApproval(approval)
      : false
    approvalLockRef.current.add(approvalId)
    setSubmittingApprovals((prev) => ({ ...prev, [approvalId]: decision }))
    try {
      if (decision === "approved" && isHumanBrowserInput) {
        await computerUse.approveHumanInput(
          approvalId,
          approval?.itemId,
          activeSession.id
        )
        toast.add({
          title: "已同意并进入浏览器接管",
          type: "success",
        })
      } else {
        await sessionsApi.resolveApproval(activeSession.id, approvalId, decision)
        toast.add({
          title:
            decision === "rejected"
              ? isHumanBrowserInput
                ? "已拒绝人工接管"
                : "已拒绝授权"
              : "已同意授权",
          type: "success",
        })
      }
      await Promise.all([
        reconcileSelectedEvents(activeSession.id),
        refreshSelectedSessionMeta(activeSession.id),
        loadList({ silent: true }),
      ])
    } catch (err) {
      const description =
        isHumanBrowserInput && err instanceof GatewayApiError
          ? computerUseErrorMessage(err)
          : err instanceof Error
            ? err.message
            : "请稍后重试"
      toast.add({
        title: "处理审批失败",
        description,
        type: "error",
      })
    } finally {
      approvalLockRef.current.delete(approvalId)
      setSubmittingApprovals((prev) => {
        const next = { ...prev }
        delete next[approvalId]
        return next
      })
    }
  }

  function toggleApprovalCommandExpand(approvalId: string) {
    setExpandedApprovalIds((prev) => {
      const next = new Set(prev)
      if (next.has(approvalId)) next.delete(approvalId)
      else next.add(approvalId)
      return next
    })
  }

  async function handleTogglePin(s: SessionSummaryItem) {
    try {
      await sessionsApi.pin(s.id, !s.pinned)
      toast.add({ title: s.pinned ? "已取消置顶" : "已置顶会话", type: "info" })
      await loadList({ silent: true })
    } catch (err) {
      toast.add({
        title: "操作失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    }
  }

  async function handleRenameSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!renameTarget || !renameInput.trim()) return
    try {
      await sessionsApi.rename(renameTarget.id, renameInput.trim())
      setRenameTarget(null)
      toast.add({ title: "会话名称已更新", type: "success" })
      await loadList({ silent: true })
      if (renameTarget.id === selectedId) {
        await loadSelectedSession(selectedId, true)
      }
    } catch (err) {
      toast.add({
        title: "重命名失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    }
  }

  async function handleHideSession(targetId: string) {
    try {
      await sessionsApi.hide(targetId)
      toast.add({ title: "会话已归档隐藏", type: "info" })
      if (showHidden) {
        await loadList({ silent: true })
      } else {
        const remaining = sessions.filter((s) => s.id !== targetId)
        setSessions(remaining)
        closeSessionTab(targetId)
      }
    } catch (err) {
      toast.add({
        title: "操作失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    }
  }

  async function handleUnhideSession(targetId: string) {
    try {
      await sessionsApi.unhide(targetId)
      toast.add({ title: "会话已恢复显示", type: "success" })
      await loadList({ silent: true })
    } catch (err) {
      toast.add({
        title: "恢复失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    }
  }

  async function handleForkSession(targetId: string) {
    try {
      const resp = await sessionsApi.fork(targetId)
      toast.add({ title: "已从当前会话创建分支", type: "success" })
      await loadList({ silent: true })
      if (resp.session?.id) openSessionTab(resp.session.id)
    } catch (err) {
      toast.add({
        title: "分叉会话失败",
        description: err instanceof Error ? err.message : "当前模型源可能不支持分叉",
        type: "error",
      })
    }
  }

  function handleDeleteSession(target: SessionSummaryItem) {
    if (deletingSession) return
    setPendingDeleteSession(target)
  }

  async function confirmDeleteSession() {
    const target = pendingDeleteSession
    if (!target || deletingSession) return
    setDeletingSession(true)
    try {
      await sessionsApi.remove(target.id)
      setPendingDeleteSession(null)
      toast.add({ title: "会话已永久删除", type: "info" })
      const remaining = sessions.filter((s) => s.id !== target.id)
      setSessions(remaining)
      closeSessionTab(target.id)
    } catch (err) {
      toast.add({
        title: "删除失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setDeletingSession(false)
    }
  }

  async function handleSetMemoryMode(next: "auto" | "read-only" | "off") {
    if (!activeSession || savingRuntime) return
    const cur = (activeSession.memoryMode as "auto" | "read-only" | "off") || "auto"
    if (next === cur) return
    setSavingRuntime(true)
    try {
      const resp = await sessionsApi.updateMemoryMode(activeSession.id, next)
      if (resp.session) {
        setDetail(resp.session)
        setSessions((prev) =>
          prev.map((s) => (s.id === resp.session!.id ? { ...s, ...resp.session } : s))
        )
      }
      const label = next === "auto" ? "自动读写" : next === "read-only" ? "仅召回" : "关闭"
      toast.add({ title: `本会话记忆模式已设为「${label}」`, type: "info" })
    } catch (err) {
      toast.add({
        title: "切换记忆模式失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setSavingRuntime(false)
    }
  }

  /** 按需分页拉取会话的完整改动文件列表（/workbench 仅返回前 8 条预览，审阅抽屉打开时拉取真实分页清单）。 */
  const loadChangedFilesPage = React.useCallback(
    async (
      sessionId: string,
      opts: { cursor?: string | null; append?: boolean; query?: string } = {}
    ) => {
      if (!sessionId || sessionId !== selectedIdRef.current) return
      const req = changesEpoch.begin()
      setLoadingChangedFiles(true)
      try {
        const resp = await sessionsApi.changes(sessionId, {
          cursor: opts.cursor ?? undefined,
          limit: CHANGED_FILES_PAGE_LIMIT,
          query: opts.query,
          signal: req.signal,
        })
        if (!req.isCurrent() || sessionId !== selectedIdRef.current) return
        const page = resp.changes
        const incoming = Array.isArray(page?.files) ? page!.files! : []
        const reportedTotal =
          typeof page?.totalCount === "number" && Number.isFinite(page.totalCount)
            ? Math.max(0, Math.floor(page.totalCount))
            : incoming.length
        setChangedFiles((prev) => {
          if (!opts.append) return incoming
          const seen = new Set(prev.map((item) => item.path))
          const next = [...prev]
          for (const file of incoming) {
            if (!seen.has(file.path)) {
              seen.add(file.path)
              next.push(file)
            }
          }
          return next
        })
        setChangedFilesFilteredTotal(reportedTotal)
        if (!opts.query?.trim()) {
          setChangedFilesTotal((prev) => Math.max(reportedTotal, incoming.length, opts.append ? prev : 0))
        }
        setChangedFilesNextCursor(
          typeof page?.nextCursor === "string" && page.nextCursor ? page.nextCursor : null
        )
      } catch (err) {
        if (isAbortError(err) || !req.isCurrent()) return
        toast.add({
          title: "加载改动文件列表失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          type: "error",
        })
      } finally {
        if (req.isCurrent()) setLoadingChangedFiles(false)
      }
    },
    [changesEpoch]
  )

  // 审阅抽屉打开或筛选关键词变化时按需加载完整改动文件列表，关闭时重置筛选并取消在途请求
  React.useEffect(() => {
    if (!diffSheetOpen) {
      changesEpoch.cancel()
      setLoadingChangedFiles(false)
      setChangedFilesQuery("")
      setDebouncedChangedFilesQuery("")
      return
    }
    if (!selectedId || selectedId === CREATE_SESSION_DRAFT_TAB_ID) return
    void loadChangedFilesPage(selectedId, {
      cursor: null,
      append: false,
      query: debouncedChangedFilesQuery,
    })
  }, [
    diffSheetOpen,
    selectedId,
    debouncedChangedFilesQuery,
    loadChangedFilesPage,
    changesEpoch,
  ])

  async function openDiffForFile(
    filePath: string,
    opts: { cursor?: number; snapshotId?: string } = {}
  ) {
    if (!activeSession) return
    const targetSessionId = activeSession.id
    const req = diffEpoch.begin()
    const targetCursor = Math.max(0, Math.floor(opts.cursor ?? 0))
    setActiveDiffPath(filePath)
    setLoadingDiff(true)
    if (targetCursor === 0) {
      setDiffPage(null)
    }
    try {
      const page = await sessionsApi.fileDiff(targetSessionId, filePath, {
        cursor: targetCursor,
        limit: SESSION_DIFF_PAGE_LIMIT,
        snapshotId: targetCursor > 0 ? opts.snapshotId : undefined,
        signal: req.signal,
      })
      if (!req.isCurrent() || targetSessionId !== selectedIdRef.current) return
      setDiffPage(page)
    } catch (err) {
      if (isAbortError(err) || !req.isCurrent()) return
      setDiffPage({
        path: filePath,
        diff: "",
        cursor: targetCursor,
        nextCursor: null,
        totalLines: 0,
        truncated: false,
        binary: false,
        error: err instanceof Error ? err.message : "读取 Diff 失败",
      })
    } finally {
      if (req.isCurrent()) setLoadingDiff(false)
    }
  }

  function handleCreated(createdId: string) {
    setNewPrompt("")
    toast.add({ title: "新会话已创建", type: "success" })

    setOpenTabIds((prev) => {
      const withoutCreated = prev.filter((id) => id !== createdId)
      if (withoutCreated.includes(CREATE_SESSION_DRAFT_TAB_ID)) {
        return withoutCreated.map((id) =>
          id === CREATE_SESSION_DRAFT_TAB_ID ? createdId : id
        )
      }
      return [...withoutCreated, createdId]
    })
    setSelectedId(createdId)
    setMobileShowDetail(true)
    void loadList({ silent: true })
  }

  const currentPermLabel =
    activePermissionOptions.find((option) => option.value === activeSession?.permissionMode)?.label ||
    "权限"

  return (
    <div className="relative flex h-full min-h-0 min-w-0 overflow-hidden">
      {/* 左侧会话目录（窄屏选中会话或新建草稿后收起，避免 360px 视口横向溢出） */}
      <TrailDirectory selection={selectedId}
        className={cn(
          "flex w-full shrink-0 flex-col border-r border-[var(--trail-drawer-hairline)] md:w-72",
          "trail-directory trail-chat-list",
          mobileShowDetail && (activeSession || isCreateDraftActive) ? "hidden md:flex" : "flex",
          directoryHidden && activeSession && "md:hidden"
        )}
      >
        <div className="trail-sky flex shrink-0 items-center justify-between px-3">
          <div className="flex items-center gap-1.5">
            <h1 className="text-[15px] font-semibold leading-tight tracking-[-0.01em] text-foreground">会话</h1>
          </div>
          <div className="flex items-center gap-0.5">
            {activeSession && <TrailDirectoryToggle collapsed={false} onChange={setDirectoryHidden} />}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => openCreateSessionDraft()}
                    aria-label="新建会话"
                  />
                }
              >
                <PlusIcon />
              </TooltipTrigger>
              <TooltipContent side="bottom">新建会话</TooltipContent>
            </Tooltip>
          </div>
        </div>

        <div className="flex items-center gap-1 px-3 pb-2">
          <InputGroup className="h-8 min-w-0 flex-1 rounded-[var(--radius-lg)] border-0 bg-[var(--input-bg)] shadow-[var(--rc-elev-input)] has-[[data-slot=input-group-control]:focus-visible]:shadow-[var(--rc-elev-input-focus)]">
            <InputGroupAddon align="inline-start">
              <SearchIcon className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="搜索会话或目录"
              className="text-xs"
            />
          </InputGroup>
            {groupedSessions.length > 1 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      onClick={handleToggleAllGroups}
                      aria-label={allGroupsCollapsed ? "展开全部项目" : "折叠全部项目"}
                    />
                  }
                >
                  {allGroupsCollapsed ? <ChevronsUpDownIcon /> : <ChevronsDownUpIcon />}
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {allGroupsCollapsed ? "展开全部项目" : "折叠全部项目"}
                </TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant={showHidden ? "secondary" : "ghost"}
                    onClick={() => setShowHidden((v) => !v)}
                    aria-label={showHidden ? "隐藏已归档会话" : "查看已归档会话"}
                  />
                }
              >
                {showHidden ? <EyeIcon /> : <EyeOffIcon />}
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {showHidden ? "正在显示已归档会话（点击收起）" : "查看已归档会话"}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => setImportOpen(true)}
                    aria-label="导入本地 CLI 会话"
                  />
                }
              >
                <DownloadIcon />
              </TooltipTrigger>
              <TooltipContent side="bottom">导入本地 CLI 会话</TooltipContent>
            </Tooltip>
        </div>

        {/* 吸顶待审批聚合跳转条：避免后台阻塞会话藏在折叠分组中 */}
        {pendingApprovalSessions.length > 0 && (
          <div className="shrink-0 px-3 pb-2">
            <button
              type="button"
              onClick={handleJumpToNextPendingApproval}
              className="flex w-full items-center justify-between gap-2 rounded-[10px] bg-warning-soft px-2.5 py-1.5 text-left text-xs font-medium text-warning-foreground transition-colors hover:brightness-98"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ShieldAlertIcon className="size-3.5 shrink-0 text-warning-foreground" />
                <span className="truncate tabular-nums">
                  {totalPendingApprovals} 项待审批（{pendingApprovalSessions.length} 个会话）
                </span>
              </span>
              <span className="shrink-0 text-[11px] underline underline-offset-2">跳转</span>
            </button>
          </div>
        )}

        <ScrollArea
          viewportClassName={SIDEBAR_LIST_VIEWPORT_CLASS}
          className="min-h-0 flex-1"
        >
          <ListLoadError message={loadError} cached={sessions.length > 0} loading={loadingList} retry={() => void loadList()} />
          {loadError && !sessions.length ? null : (!hasLoadedOnce || loadingList) && sessions.length === 0 ? (
            <div className="flex flex-col gap-2 p-2">
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
            </div>
          ) : sessions.length === 0 ? (
            <Empty className="gap-3 border-0 px-4 py-10">
              <EmptyHeader className="gap-2">
                <TrailEmptyScenery route="sessions" compact className="mb-1 md:hidden" />
                <EmptyTitle className="text-[14px] font-medium text-foreground">暂无匹配会话</EmptyTitle>
                <p className="text-[12.5px] text-muted-foreground md:hidden">直接开启研发会话或日常对话</p>
              </EmptyHeader>
              <EmptyContent className="md:hidden">
                <Button size="sm" onClick={() => openCreateSessionDraft()}>
                  <PlusIcon data-icon="inline-start" />
                  新建会话
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <div className="flex flex-col gap-2">
              {groupedSessions.map((group, groupIndex) => {
                const isSearching = Boolean(searchText.trim())
                const isCollapsed = !isSearching && collapsedGroups.has(group.key)
                const containsSelected = group.items.some((s) => s.id === selectedId)
                const prevGroup = groupIndex > 0 ? groupedSessions[groupIndex - 1] : null
                const isFirstWorkspaceGroup =
                  group.kind === "workspace" && (!prevGroup || prevGroup.kind !== "workspace")
                const workspaceGroupCount = isFirstWorkspaceGroup
                  ? groupedSessions.filter((g) => g.kind === "workspace").length
                  : 0
                const GroupIcon =
                  group.kind === "pinned"
                    ? PinIcon
                    : group.kind === "general"
                      ? MessageSquareIcon
                      : isCollapsed
                        ? FolderIcon
                        : FolderOpenIcon

                return (
                  <React.Fragment key={group.key}>
                    {isFirstWorkspaceGroup && prevGroup && (
                      <div className="mt-2 flex items-center gap-2 px-1.5 pt-1">
                        <span className="text-[11px] font-medium tracking-wide text-muted-foreground/85">
                          研发目录
                        </span>
                        <span className="text-[10px] text-muted-meta tabular-nums">
                          {workspaceGroupCount}
                        </span>
                      </div>
                    )}
                    <div className="flex flex-col gap-1">
                      {/* 项目/日常分组头部：加粗高亮 + 图标 + 数量胶囊 + 点击折叠 + 悬停快捷新建 */}
                      <div
                        className={cn(
                          "group/proj flex items-center gap-1 rounded-[10px] px-1.5 py-1.5 transition-colors",
                          isCollapsed && containsSelected
                            ? "bg-foreground/[0.06] text-foreground"
                            : "bg-transparent text-foreground/85 hover:bg-foreground/[0.04]"
                        )}
                      >
                        <button
                          type="button"
                          aria-expanded={!isCollapsed}
                          title={group.workspacePath || group.name}
                          onClick={() => toggleProjectGroup(group.key)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <ChevronRightIcon
                            className={cn(
                              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                              !isCollapsed && "rotate-90"
                            )}
                          />
                          <GroupIcon
                            className={cn(
                              "size-3.5 shrink-0",
                              group.kind === "general"
                                ? "text-primary"
                                : group.kind === "workspace"
                                  ? "text-primary/80"
                                  : "text-muted-foreground"
                            )}
                          />
                          <span className="min-w-0 flex-1 truncate text-xs font-semibold tracking-tight">
                            {group.name}
                          </span>
                        </button>

                        <div className="flex max-w-full flex-wrap items-center gap-1">
                          {group.runningCount > 0 && <Spinner className="size-3 text-primary" />}
                          {group.pendingCount > 0 && (
                            <span
                              className="size-2 rounded-full bg-warning"
                              title={`${group.pendingCount} 个会话待审批`}
                            />
                          )}
                          {(group.workspacePath || group.kind === "general") && (
                            <button
                              type="button"
                              title={
                                group.kind === "general"
                                  ? "新建日常会话"
                                  : `在「${group.name}」下新建会话`
                              }
                              aria-label={
                                group.kind === "general"
                                  ? "新建日常会话"
                                  : `在 ${group.name} 下新建会话`
                              }
                              onClick={(e) => {
                                e.stopPropagation()
                                if (group.kind === "general") {
                                  openCreateSessionDraft(undefined, "assistant")
                                } else {
                                  openCreateSessionDraft(group.workspacePath || "", "development")
                                }
                              }}
                              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-100 transition-opacity hover:bg-background/80 hover:text-foreground md:size-5 md:opacity-0 md:group-hover/proj:opacity-100 md:group-focus-within/proj:opacity-100"
                            >
                              <PlusIcon className="size-3" />
                            </button>
                          )}
                          <span className="rounded-full bg-background/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground tabular-nums">
                            {group.items.length}
                          </span>
                        </div>
                      </div>

                    {/* 项目下属会话通过缩进区分层级 */}
                    {!isCollapsed && (
                      <div className="ml-3 flex flex-col gap-1.5 pl-2">
                        {group.items.map((item) => {
                          const active = item.id === selectedId
                          const running = item.status === "running" || item.status === "starting"
                          const hasPending = (item.pendingApprovalCount ?? 0) > 0
                          const rowNode = (
                            <div
                              key={item.id}
                              className={cn(
                                "group flex items-center gap-1",
                                SIDEBAR_ITEM_BASE_CLASS,
                                active ? SIDEBAR_ITEM_ACTIVE_CLASS : SIDEBAR_ITEM_INACTIVE_CLASS
                              )}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  openSessionTab(item.id)
                                  setMobileShowDetail(true)
                                }}
                                className="flex min-w-0 flex-1 flex-col gap-1 rounded-[14px] px-2.5 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                              >
                                <div className="flex items-center gap-1.5">
                                  {running && <Spinner className="size-3 shrink-0" />}
                                  {!running && hasPending && (
                                    <span className="size-2 shrink-0 rounded-full bg-warning" />
                                  )}
                                  {item.pinned && group.kind !== "pinned" && (
                                    <PinIcon className="size-3 shrink-0 text-muted-foreground" />
                                  )}
                                  <span
                                    data-i18n-ignore="true"
                                    className={cn(
                                      "min-w-0 flex-1 truncate text-[13px]",
                                      active
                                        ? "font-semibold text-foreground"
                                        : "font-medium text-foreground/80"
                                    )}
                                  >
                                    {sessionTitle(item)}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                  <span className="flex min-w-0 items-center gap-1.5">
                                    <ModelBrandIcon
                                      modelId={item.modelLabel || item.modelOverride || item.model}
                                      provider={item.provider}
                                      providerLabel={item.providerDisplayName}
                                      size={13}
                                    />
                                    <span className="truncate">{sessionModelDisplay(item)}</span>
                                  </span>
                                  <span className="shrink-0 tabular-nums">
                                    {formatShortTime(
                                      item.lastUpdatedAt || item.updatedAt || item.createdAt
                                    )}
                                  </span>
                                </div>
                              </button>

                              <DropdownMenu>
                                <DropdownMenuTrigger
                                  render={
                                    <Button
                                      size="icon-xs"
                                      variant="ghost"
                                      className="mr-1 shrink-0 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 data-popup-open:opacity-100"
                                      aria-label="更多操作"
                                    />
                                  }
                                >
                                  <MoreHorizontalIcon />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  <DropdownMenuGroup>
                                    <DropdownMenuItem onClick={() => handleTogglePin(item)}>
                                      <PinIcon />
                                      {item.pinned ? "取消置顶" : "置顶会话"}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onClick={() => {
                                        setRenameTarget(item)
                                        setRenameInput(sessionTitle(item))
                                      }}
                                    >
                                      <PencilIcon />
                                      重命名
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onClick={() => handleForkSession(item.id)}>
                                      <GitForkIcon />
                                      分叉新会话
                                    </DropdownMenuItem>
                                    {item.hidden || item.hiddenAt ? (
                                      <DropdownMenuItem onClick={() => handleUnhideSession(item.id)}>
                                        <EyeIcon />
                                        恢复显示
                                      </DropdownMenuItem>
                                    ) : (
                                      <DropdownMenuItem onClick={() => handleHideSession(item.id)}>
                                        <EyeOffIcon />
                                        归档隐藏
                                      </DropdownMenuItem>
                                    )}
                                    <DropdownMenuItem
                                      onClick={() => handleDeleteSession(item)}
                                      className="text-destructive focus:text-destructive"
                                    >
                                      <AnimatedTrashIcon />
                                      永久删除
                                    </DropdownMenuItem>
                                  </DropdownMenuGroup>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          )
                          return group.items.length <= 60 ? (
                            <AttentionListItem
                              key={item.id}
                              active={false}
                              className="bg-transparent p-0 shadow-none hover:bg-transparent dark:hover:bg-transparent"
                            >
                              {rowNode}
                            </AttentionListItem>
                          ) : (
                            rowNode
                          )
                        })}
                      </div>
                    )}
                    </div>
                  </React.Fragment>
                )
              })}
            </div>
          )}
        </ScrollArea>
      </TrailDirectory>

      {/* 右侧主对话区 */}
      <section
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col bg-background",
          mobileShowDetail && (activeSession || isCreateDraftActive) ? "flex" : "hidden md:flex"
        )}
      >
        <SessionTabsBar
          tabs={sessionTabViews}
          activeId={selectedId}
          onSelect={(id) => {
            openSessionTab(id)
            if (id === CREATE_SESSION_DRAFT_TAB_ID) {
              setCreateFocusToken((n) => n + 1)
            }
            setMobileShowDetail(true)
          }}
          onClose={closeSessionTab}
          onCloseOthers={closeOtherTabs}
          onCloseAll={closeAllTabs}
          onNewSession={() => openCreateSessionDraft()}
        />
        {wsReconnectBannerVisible && (
          <Alert
            variant="warning"
            role="status"
            className="shrink-0 rounded-none border-x-0 border-t-0 px-4 py-2 pr-24"
          >
            <WifiOffIcon />
            <AlertTitle className="truncate text-xs">
              实时连接已断开，正在尝试自动重连…
            </AlertTitle>
            <AlertAction className="top-1/2 -translate-y-1/2">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  consoleRealtime.ensureConnected()
                  void loadList({ silent: true })
                  if (activeSession?.id) {
                    void reconcileSelectedEvents(activeSession.id)
                    void refreshSelectedSessionMeta(activeSession.id)
                  }
                }}
              >
                <AnimatedRefreshIcon data-icon="inline-start" />
                立即刷新
              </Button>
            </AlertAction>
          </Alert>
        )}
        {isCreateDraftActive ||
        (!activeSession &&
          !(loadError && !sessions.length) &&
          (!catalogLoaded || catalog.some((p) => p.enabled))) ? (
          <SessionCreateDraft
            catalog={catalog}
            catalogLoaded={catalogLoaded}
            onOpenProviders={goToProviders}
            sessionType={newSessionType}
            onSessionTypeChange={setNewSessionType}
            workspace={newWorkspace}
            onWorkspaceChange={setNewWorkspace}
            recentWorkspaces={recentWorkspaces}
            modelSelection={newModelSelection}
            onModelSelectionChange={setNewModelSelection}
            permission={draftPermissionMode}
            onPermissionChange={setNewPermission}
            permissionOptions={draftPermissionOptions}
            prompt={newPrompt}
            onPromptChange={setNewPrompt}
            focusToken={createFocusToken}
            onCreated={handleCreated}
            onPreviewImage={({url,name,file}) => setPreviewImage({url,name,pendingFile:file})}
            onBackMobile={() => setMobileShowDetail(false)}
            bots={bots}
            groups={groups}
            loadingBots={loadingBots}
            botsError={botsError}
            onRefreshBots={onRefreshBots}
            loadingGroups={loadingGroups}
            groupsError={groupsError}
            onRefreshGroups={onRefreshGroups}
            recentBotIds={recentBotIds}
            recentGroupIds={recentGroupIds}
            onOpenTaskBots={onOpenTaskBots}
            onOpenTemplates={onOpenTemplates}
            onOpenBotGroups={onOpenBotGroups}
            onSentToTaskBot={onSentToTaskBot}
            onSentToBotGroup={onSentToBotGroup}
          />
        ) : !activeSession && loadError && !sessions.length ? null : !activeSession ? (
          <div className="flex min-h-0 flex-1 overflow-y-auto px-4 py-6">
            <SessionColdStartGuide onGoProviders={goToProviders} />
          </div>
        ) : (
          <>
            <header className="rc-header-fade trail-header flex shrink-0 items-center gap-2">
              {directoryHidden && <TrailDirectoryToggle collapsed onChange={setDirectoryHidden} />}
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="-ml-1 shrink-0 md:hidden"
                  aria-label="返回会话列表"
                  onClick={() => setMobileShowDetail(false)}
                >
                  <ArrowLeftIcon />
                </Button>
                <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-[15px] font-semibold leading-[1.25] tracking-[-0.01em]">{sessionTitle(activeSession)}</h2>
                  {shouldSuggestAgyNewSession(activeSession.provider, effectiveContextUsed) && (
                    <Badge variant="warning" className="shrink-0" role="status"
                      title="上下文已达 200K，建议新建会话以减少重复上传。当前会话仍可继续。">
                      <span className="hidden md:inline">建议新建会话</span>
                      <span className="md:hidden">200K+</span>
                    </Badge>
                  )}
                  {isRunning && (
                    <Badge variant="info">
                      <Spinner data-icon="inline-start" />
                      <AiShimmerStatus running stageKey="session-running" label="运行中" />
                    </Badge>
                  )}
                </div>
                <div className="flex overflow-hidden whitespace-nowrap items-center gap-2 text-[11.5px] leading-tight text-muted-foreground">
                  {activeSession.workspacePath && (
                    <span className="flex items-center gap-1 truncate">
                      <FolderGit2Icon className="size-3.5 shrink-0" />
                      <span className="truncate">{activeSession.workspacePath}</span>
                    </span>
                  )}
                  <span className="inline-flex shrink-0 items-center gap-1.5">
                    <ModelBrandIcon
                      modelId={
                        activeSession.modelLabel ||
                        activeSession.modelOverride ||
                        activeSession.model
                      }
                      provider={activeSession.provider}
                      providerLabel={activeSession.providerDisplayName}
                      size={14}
                    />
                    <span>{sessionModelDisplay(activeSession)}</span>
                  </span>
                  {effectiveTokens > 0 && (
                    <span className="tabular-nums">{formatTokens(effectiveTokens)} tokens</span>
                  )}
                </div>
                </div>
              </div>

              <div className="trail-tools ml-auto flex shrink-0 items-center gap-1">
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
                {activeSession.workspacePath && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant={fsSheetOpen ? "secondary" : "ghost"}
                          aria-label="工作区文件"
                          aria-expanded={fsSheetOpen}
                          onClick={() => {
                            if (fsSheetOpen) {
                              setFsSheetOpen(false)
                            } else {
                              closeAllSessionRightPanels("files")
                              setFsSheetOpen(true)
                            }
                          }}
                        />
                      }
                    >
                      <AnimatedFolderOpenIcon />
                    </TooltipTrigger>
                    <TooltipContent side="bottom">工作区文件</TooltipContent>
                  </Tooltip>
                )}

                {activeSession.workspacePath && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant={gitSheetOpen ? "secondary" : "ghost"}
                          aria-label="工作区 Git"
                          aria-expanded={gitSheetOpen}
                          onClick={() => {
                            if (gitSheetOpen) {
                              setGitSheetOpen(false)
                              return
                            }
                            closeAllSessionRightPanels("git")
                            setGitSheetTab(
                              gitSummary?.branch && gitSummary.changeCount === 0
                                ? "branches"
                                : "changes"
                            )
                            setGitSheetOpen(true)
                          }}
                          className="relative"
                        />
                      }
                    >
                      <GitBranchIcon />
                      {gitSummary?.workspacePath === activeSession.workspacePath && gitSummary.changeCount > 0 && (
                        <span className="trail-dot" />
                      )}
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      Git 分支、工作区变更与提交历史
                      {gitSummary?.workspacePath === activeSession.workspacePath && (
                        <span> · {gitSummary.branch} ({gitSummary.changeCount})</span>
                      )}
                    </TooltipContent>
                  </Tooltip>
                )}

                <DropdownMenu>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <DropdownMenuTrigger
                          render={
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              className="relative" aria-label="更多操作"
                            />
                          }
                        />
                      }
                    >
                      <MoreHorizontalIcon />
                      {changedFilesTotal > 0 && <span className="trail-dot" />}
                    </TooltipTrigger>
                    <TooltipContent>更多操作</TooltipContent>
                  </Tooltip>
                  <DropdownMenuContent align="end" className="min-w-36">
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>长期记忆模式</DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={(activeSession.memoryMode as "auto" | "read-only" | "off") || "auto"}
                        onValueChange={(next) => {
                          if (next === "auto" || next === "read-only" || next === "off") {
                            void handleSetMemoryMode(next)
                          }
                        }}
                      >
                        <DropdownMenuRadioItem disabled={savingRuntime} value="auto">自动读写</DropdownMenuRadioItem>
                        <DropdownMenuRadioItem disabled={savingRuntime} value="read-only">仅召回</DropdownMenuRadioItem>
                        <DropdownMenuRadioItem disabled={savingRuntime} value="off">已关闭</DropdownMenuRadioItem>
                      </DropdownMenuRadioGroup>
                    </DropdownMenuGroup>
                    {changedFilesTotal > 0 && (
                      <DropdownMenuItem onClick={() => {
                        closeAllSessionRightPanels("diff")
                        setDiffSheetOpen(true)
                        if (changedFiles[0]?.path) openDiffForFile(changedFiles[0].path)
                      }}>
                        <FileDiffIcon />
                        <span>代码改动审阅</span>
                        <MetaText className="ml-auto font-mono text-[11px] tabular-nums">
                          {changedFilesTotal}
                        </MetaText>
                      </DropdownMenuItem>
                    )}
                    <WorkspacePluginPanelTriggers inMenu
                      onBeforeOpen={() => closeAllSessionRightPanels("plugin")}
                    />
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </header>

            <div className="relative min-h-0 flex-1">
              <EditMessageContext.Provider value={reedit.action}>
              <MessageScrollerProvider key={selectedId} autoScroll>
                <MessageScroller>
                  {/* 历史前插锚点由本组件精确对齐，关闭原语默认 preserveScrollOnPrepend 避免双重补偿引起滚动大幅弹跳 */}
                  <MessageScrollerViewport
                    ref={setViewportRef}
                    preserveScrollOnPrepend={false}
                    className="trail-feed pt-4 pb-8"
                  >
                    <MessageScrollerContent className="mx-auto w-full max-w-[720px] gap-7">
                      {timeline.length > 0 && (
                        <div ref={olderSentinelRef} aria-hidden="true" className="h-px w-full shrink-0" />
                      )}
                      {loadingOlderEvents ? (
                        <Marker variant="separator" className="py-1 text-xs">
                          <MarkerIcon>
                            <Spinner />
                          </MarkerIcon>
                          <MarkerContent>正在加载更早对话…</MarkerContent>
                        </Marker>
                      ) : hasMoreEvents ? (
                        <Marker variant="separator" className="py-1 text-xs">
                          <MarkerContent>
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={handleLoadOlderEvents}
                            >
                              {olderLoadError ? "加载失败，点击重试" : "加载更早对话"}
                            </Button>
                          </MarkerContent>
                        </Marker>
                      ) : loadedOlderHistory && timeline.length > 0 ? (
                        <Marker variant="separator" className="py-1 text-xs">
                          <MarkerContent>已加载全部历史</MarkerContent>
                        </Marker>
                      ) : null}
                      {loadingDetail && timeline.length === 0 ? (
                        <div className="flex flex-col gap-4 py-4">
                          <Skeleton className="ml-auto h-12 w-1/2 rounded-xl" />
                          <Skeleton className="h-24 w-3/4 rounded-xl" />
                        </div>
                      ) : timeline.length === 0 ? (
                        <Empty className="my-auto border-0 py-14">
                          <EmptyHeader>
                            <EmptyTitle className="text-sm">暂无对话流水</EmptyTitle>
                            <EmptyDescription>在下方输入指令继续此会话。</EmptyDescription>
                          </EmptyHeader>
                        </Empty>
                      ) : (
                        <>
                          {virtualizedTimeline && virtualTimelineTopSpacerPx > 0 && (
                            <div
                              aria-hidden="true"
                              data-virtual-spacer="top"
                              className="w-full shrink-0 [overflow-anchor:none]"
                              style={{ height: virtualTimelineTopSpacerPx }}
                            />
                          )}
                          {Array.from(
                            {
                              length: Math.max(
                                0,
                                Math.min(timeline.length - 1, virtualTimelineEnd) -
                                  Math.max(0, virtualTimelineStart) +
                                  1
                              ),
                            },
                            (_, offset) => {
                              const itemIdx = Math.max(0, virtualTimelineStart) + offset
                              const item = timeline[itemIdx]!
                              let precedingUserPrompt = ""
                              if (item.kind === "error") {
                                for (let k = itemIdx - 1; k >= 0; k -= 1) {
                                  if (timeline[k].kind === "user" && timeline[k].content.trim()) {
                                    precedingUserPrompt = timeline[k].content.trim()
                                    break
                                  }
                                }
                              }
                              const showingPlanAtBottom =
                                item.kind === "plan" &&
                                isRunning &&
                                metrics.planActive &&
                                item.id === metrics.activePlanId

                              return (
                                <div
                                  key={item.id}
                                  ref={getTimelineMeasureRef(item.id)}
                                  className="min-w-0 shrink-0"
                                >
                                  <ConsoleErrorBoundary
                                    scope="item"
                                    variant="compact"
                                    resetKeys={[
                                      selectedId,
                                      item.id,
                                      item.kind,
                                      item.streaming ? "streaming" : item.endedAt ?? "",
                                    ]}
                                  >
                                  <SessionTimelineRow
                                    item={item}
                                    sessionId={selectedId}
                                    hasActiveSession={Boolean(activeSession)}
                                    assistantLabel={activeSession?.providerDisplayName || "助手"}
                                    userPlugins={userPlugins}
                                    precedingUserPrompt={precedingUserPrompt}
                                    showingPlanAtBottom={showingPlanAtBottom}
                                    retrying={item.kind === "error" ? sending : false}
                                    onOpenDiffFile={handleOpenDiffFileForRow}
                                    onReviewTurnFiles={handleReviewTurnFilesForRow}
                                    buildTurnFileSource={buildTurnFileSource}
                                    createSessionHrefSource={createSessionHrefSource}
                                    onOpenViewerModal={openViewerModal}
                                    onOpenOfficeAttachment={
                                      devOfficePreviewEnabled
                                        ? handleOpenDevSessionOfficeAttachment
                                        : undefined
                                    }
                                    onLocateFile={handleLocateFileForRow}
                                    onPreviewImage={handlePreviewImageForRow}
                                    onRememberConclusion={handleRememberConclusionForRow}
                                    onOpenFileLink={handleOpenSessionFileLink}
                                    renderFileLink={renderSessionMarkdownFileLink}
                                    onRetryErrorPrompt={handleRetryErrorForRow}
                                    onPrefillErrorPrompt={handlePrefillErrorForRow}
                                    onQuoteMessage={handleQuoteMessageForRow}
                                    onJumpToQuote={handleJumpToQuoteForRow}
                                    isQuoteHighlighted={highlightedQuoteMessageId === item.id}
                                  />
                                  </ConsoleErrorBoundary>
                                </div>
                              )
                            }
                          )}
                          {virtualizedTimeline && virtualTimelineBottomSpacerPx > 0 && (
                            <div
                              aria-hidden="true"
                              data-virtual-spacer="bottom"
                              className="w-full shrink-0 [overflow-anchor:none]"
                              style={{ height: virtualTimelineBottomSpacerPx }}
                            />
                          )}
                        </>
                      )}
                    </MessageScrollerContent>
                  </MessageScrollerViewport>
                  {detachedFromLatest ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      disabled={jumpingToLatest}
                      onClick={() => void handleJumpToLatest()}
                      className="absolute inset-s-1/2 bottom-4 z-10 -translate-x-1/2 gap-1.5 rounded-full border border-border bg-background/95 px-3 shadow-sm hover:bg-muted"
                    >
                      {jumpingToLatest ? (
                        <Spinner data-icon="inline-start" />
                      ) : (
                        <ArrowDownIcon data-icon="inline-start" />
                      )}
                      {hasUnreadLatest ? "有新消息 · 回到最新" : "回到最新消息"}
                    </Button>
                  ) : (
                    <MessageScrollerButton />
                  )}
                </MessageScroller>
              </MessageScrollerProvider>
              </EditMessageContext.Provider>
            </div>

            {/* 协作子 Agent 实时面板（默认折叠为单行胶囊，由用户主动展开/收起） */}
            {activeSession && metrics.subagents.length > 0 && (
              <SessionSubagentsPanel
                sessionId={activeSession.id}
                provider={activeSession.provider}
                subagents={metrics.subagents}
                onSelectAgent={(agent) => {
                  closeAllSessionRightPanels("subagent")
                  setSelectedSubagentId(agent.id)
                }}
                onStopped={() => void reconcileSelectedEvents(activeSession.id)}
              />
            )}

            {/* 底部贴合式托盘（计划清单 / 提问卡 / 待审批条）+ 输入栏 */}
            {(() => {
              const hasActivePlanBar =
                isRunning && metrics.planActive && metrics.planSteps.length > 0
              const hasDockTray =
                hasActivePlanBar || inputRequests.length > 0 || activeApprovals.length > 0
              const planDoneCount = hasActivePlanBar
                ? metrics.planSteps.filter((s) => s.status === "completed").length
                : 0
              const planTotalCount = hasActivePlanBar ? metrics.planSteps.length : 0
              const planPercent =
                planTotalCount > 0 ? Math.round((planDoneCount / planTotalCount) * 100) : 0
              const planAllDone = planTotalCount > 0 && planDoneCount === planTotalCount

              return (
                <div className="trail-composer mx-auto w-[calc(100%-40px)] max-w-[720px] shrink-0 pt-1 pb-[18px]">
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

                  <ComputerUseInlineCard
                    capabilityStatus={computerUse.capabilityStatus}
                    open={browserOpen}
                    snapshot={computerUse.snapshot}
                    onViewScreen={openBrowserPanel}
                    onTakeoverAndOpen={computerUse.openAndTakeover}
                  />

                  {hasDockTray && (
                    <div className="flex flex-col gap-2 rounded-t-2xl border border-b-0 border-border/80 bg-muted/25 p-2.5">
                      {/* 进行中执行计划卡：抬升为 surface.raised 前景层，配 3px 细进度条与右对齐 tabular-nums */}
                      {hasActivePlanBar && (
                        <Trace className="rounded-xl border border-border/80 bg-popover px-3.5 py-2.5 shadow-xs">
                          <TraceCollapsible open={planExpanded} onOpenChange={setPlanExpanded}>
                            <TraceCollapsibleTrigger className="w-full justify-between">
                              <TraceLine status="running" className="min-w-0 flex-1">
                                <TraceIcon>
                                  <ListChecksIcon />
                                </TraceIcon>
                                <TraceTitle>任务清单</TraceTitle>
                                <TraceDescription className="ml-auto pl-2 text-xs tabular-nums">
                                  {planDoneCount} / {planTotalCount}
                                </TraceDescription>
                              </TraceLine>
                            </TraceCollapsibleTrigger>
                            <Progress
                              value={planPercent}
                              size="sm"
                              variant={planAllDone ? "success" : "info"}
                              className="mt-2"
                            />
                            <TraceCollapsibleContent className="flex flex-col gap-1 text-xs">
                              {metrics.planSteps.map((ps, idx) => (
                                <div key={idx} className="flex items-center gap-2">
                                  {ps.status === "completed" ? (
                                    <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />
                                  ) : ps.status === "in_progress" || ps.status === "inProgress" ? (
                                    <Spinner className="size-3.5 shrink-0 text-[var(--brand-dot)]" />
                                  ) : (
                                    <CircleIcon className="size-3.5 shrink-0 text-muted-meta" />
                                  )}
                                  <span
                                    className={cn(
                                      ps.status === "completed" &&
                                        "text-muted-foreground line-through"
                                    )}
                                  >
                                    {ps.step}
                                  </span>
                                </div>
                              ))}
                            </TraceCollapsibleContent>
                          </TraceCollapsible>
                        </Trace>
                      )}

                      {/* 结构化提问交互卡片（ask_user_question） */}
                      {inputRequests.length > 0 && (
                        <div className="flex flex-col gap-2">
                          {inputRequests.map((req) => (
                            <SessionInputRequestCard
                              key={req.id}
                              sessionId={activeSession.id}
                              request={req}
                              onResolved={() => {
                                void reconcileSelectedEvents(activeSession.id)
                                void refreshSelectedSessionMeta(activeSession.id)
                              }}
                            />
                          ))}
                        </div>
                      )}

                      {/* 待处理工具授权条：置于 Trace 之外，使用 Item + ItemActions 与完整命令展开 + 防重锁 */}
                      {activeApprovals.length > 0 && (
                        <ItemGroup className="gap-2">
                          {activeApprovals.map((ap) => {
                            const display = formatPendingApprovalDisplay(ap)
                            const cmdText = display.commandText
                            const isLongCommand = cmdText.length > 120 || cmdText.includes("\n")
                            const isExpanded = expandedApprovalIds.has(ap.id)
                            const pendingDecision = submittingApprovals[ap.id]
                            const isBusy = Boolean(pendingDecision)
                            const isHighRisk =
                              ap.riskLevel === "high" ||
                              ap.riskLevel === "critical" ||
                              /(?:^|\s)(?:rm\s+-rf|sudo\s+|mkfs|dd\s+if=|git\s+push\s+--force|git\s+reset\s+--hard)/i.test(
                                cmdText
                              )

                            return (
                              <Item
                                key={ap.id}
                                variant="muted"
                                size="sm"
                                className="trail-approval items-start border-transparent bg-warning-soft"
                              >
                                <ItemMedia variant="icon" className="mt-0.5 text-warning-foreground">
                                  <ShieldAlertIcon />
                                </ItemMedia>
                                <ItemContent className="min-w-0 gap-2">
                                  <ItemTitle className="line-clamp-none">
                                    {display.title}
                                  </ItemTitle>
                                  {display.reasonText && (
                                    <p className="text-xs text-muted-foreground">
                                      {display.reasonText}
                                    </p>
                                  )}
                                  {isHighRisk && (
                                    <Alert variant="destructive" className="py-1.5">
                                      <AlertCircleIcon />
                                      <AlertTitle className="text-xs">
                                        高风险操作，请核对完整命令后再授权
                                      </AlertTitle>
                                    </Alert>
                                  )}
                                  {cmdText && (
                                    <div className="flex flex-col items-start gap-1">
                                      <CodeBlock size="sm" className="bg-background/90">
                                        <CodeBlockActions>
                                          <CodeBlockCopyButton value={cmdText} />
                                        </CodeBlockActions>
                                        <CodeBlockContent
                                          wrap
                                          className={cn(
                                            !isExpanded && isLongCommand
                                              ? "max-h-20 overflow-hidden"
                                              : "max-h-56"
                                          )}
                                        >
                                          {cmdText}
                                        </CodeBlockContent>
                                      </CodeBlock>
                                      {isLongCommand && (
                                        <Button
                                          type="button"
                                          size="xs"
                                          variant="link"
                                          onClick={() => toggleApprovalCommandExpand(ap.id)}
                                          className="h-auto px-0 text-warning-foreground"
                                        >
                                          {isExpanded ? "收起完整命令" : "展开完整命令"}
                                        </Button>
                                      )}
                                    </div>
                                  )}
                                </ItemContent>
                                <ItemActions className="flex-wrap">
                                  <Button
                                    size="xs"
                                    disabled={isBusy}
                                    onClick={() => handleApproval(ap.id, "approved", ap)}
                                  >
                                    {pendingDecision === "approved" ? (
                                      <Spinner data-icon="inline-start" />
                                    ) : (
                                      <CheckIcon data-icon="inline-start" />
                                    )}
                                    {display.approveLabel}
                                  </Button>
                                  {(!ap.permissionMetadata?.allowedDecisions ||
                                    ap.permissionMetadata.allowedDecisions.includes("always")) && (
                                    <Tooltip>
                                      <TooltipTrigger
                                        render={
                                          <Button
                                            size="xs"
                                            variant="secondary"
                                            disabled={isBusy}
                                            onClick={() => handleApproval(ap.id, "always", ap)}
                                          />
                                        }
                                      >
                                        {pendingDecision === "always" && (
                                          <Spinner data-icon="inline-start" />
                                        )}
                                        本会话始终允许
                                      </TooltipTrigger>
                                      <TooltipContent side="top">
                                        允许当前会话及后续同类请求自动放行
                                      </TooltipContent>
                                    </Tooltip>
                                  )}
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={isBusy}
                                    onClick={() => handleApproval(ap.id, "rejected", ap)}
                                  >
                                    {pendingDecision === "rejected" ? (
                                      <Spinner data-icon="inline-start" />
                                    ) : (
                                      <XIcon data-icon="inline-start" />
                                    )}
                                    拒绝
                                  </Button>
                                </ItemActions>
                              </Item>
                            )
                          })}
                        </ItemGroup>
                      )}
                    </div>
                  )}

                  {forgetQuery && activeSession && (
                    <div className="mb-2">
                      <ChatForgetCandidatesCapsule
                        query={forgetQuery}
                        channel="session"
                        sessionId={activeSession.id}
                        onDismiss={() => setForgetQuery(null)}
                      />
                    </div>
                  )}

                  <ChatRememberDialog
                    open={Boolean(rememberTarget)}
                    initialRawText={rememberTarget?.rawText ?? ""}
                    channel="session"
                    sessionId={activeSession?.id}
                    messageId={rememberTarget?.messageId}
                    onOpenChange={(open) => {
                      if (!open) setRememberTarget(null)
                    }}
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
                    resetKeys={[activeSession.id]}
                    getDraftText={getDraftText}
                  >
                  <ComposerShell
                    busy={isRunning}
                    dragActive={composerDragActive}
                    dockJoined={hasDockTray}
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
                    className="h-auto flex-col items-stretch border-0 bg-transparent shadow-none ring-0 focus-within:border-transparent focus-within:ring-0 has-[[data-slot=input-group-control]:focus-visible]:shadow-none dark:bg-transparent"
                  >
                    {reedit.bar}
                    {activeSession &&
                      ((followUpQueuesBySession[activeSession.id]?.items?.length ?? 0) > 0 ||
                        Boolean(activeSessionQuote)) && (
                      <div className="px-3 pt-2">
                        <SessionFollowUpQueueBar
                          queue={followUpQueuesBySession[activeSession.id]}
                          busy={queueActionBusy || sending || interrupting}
                          onCancelItem={(queueId) =>
                            handleCancelQueuedInput(activeSession.id, queueId)
                          }
                          onInterruptAndSend={(item) =>
                            handleInterruptAndSendQueued(activeSession.id, item)
                          }
                          onClearAll={() => handleClearPausedQueue(activeSession.id)}
                        />
                        {activeSessionQuote && (
                          <MessageQuoteDraftBar
                            quote={activeSessionQuote}
                            onCancel={handleClearActiveQuote}
                            className={
                              (followUpQueuesBySession[activeSession.id]?.items?.length ?? 0) > 0
                                ? "mt-1.5"
                                : undefined
                            }
                          />
                        )}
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
                      onPaste={(e) => {
                        const files = extractClipboardFiles(e.clipboardData)
                        if (files.length === 0) return
                        if (shouldPreventDefaultOnFilePaste(e.clipboardData, files)) {
                          e.preventDefault()
                        }
                        appendFiles(files)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape" && activeSessionQuote) {
                          e.preventDefault()
                          handleClearActiveQuote()
                          return
                        }
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          void handleSend()
                        }
                      }}
                      placeholder={
                        isRunning
                          ? activeSession.midTurnInputMode === "queue_default"
                            ? "正在处理上一条，新消息将排队发送"
                            : "执行中：可直接发送中途引导，支持粘贴图片或附件"
                          : "输入消息或粘贴附件，Enter 发送"
                      }
                      className="max-h-36 min-h-11 resize-none px-4 pt-3 pb-1 text-[14px] leading-[22px] tracking-normal md:min-h-14 md:pt-[18px]"
                    />
                    <ComposerUrlStrip text={draft} />
                <InputGroupAddon align="block-end" className="justify-between px-3 pb-2.5">
                  <div className="flex flex-wrap items-center gap-1">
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
                      <TooltipContent side="top">添加图片或文件（最多 20 个）</TooltipContent>
                    </Tooltip>
                    <ModelPickerPopover
                      catalog={catalog}
                      lockedProvider={activeSession.provider}
                      lockedProviderConfigId={activeSession.providerConfigId}
                      disabled={savingRuntime}
                      value={pendingModel?.sessionId === activeSession.id ? pendingModel.value : {
                        provider: activeSession.provider,
                        providerConfigId: activeSession.providerConfigId,
                        model: activeSession.modelOverride || activeSession.model || "",
                        reasoningEffort: activeSession.reasoningEffort || "",
                        serviceTier: activeSession.serviceTier || "",
                      }}
                      onChange={handleModelChange}
                    />

                    {activePermissionOptions.length > 0 && (
                      <Popover open={permOpen} onOpenChange={setPermOpen}>
                        <PopoverTrigger
                          render={
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={savingRuntime}
                              className="gap-1 text-muted-foreground hover:text-foreground"
                            />
                          }
                        >
                          <ShieldCheckIcon data-icon="inline-start" />
                          <span>{currentPermLabel}</span>
                        </PopoverTrigger>
                        <PopoverContent align="start" className="w-60 p-1.5">
                          <div className="flex flex-col gap-0.5">
                            {activePermissionOptions.map((opt) => {
                              const selected = activeSession.permissionMode === opt.value
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() => handlePermissionChange(opt.value)}
                                  className={cn(
                                    "flex flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors",
                                    selected ? "bg-accent" : "hover:bg-accent/60"
                                  )}
                                >
                                  <div className="flex items-center justify-between text-xs font-medium">
                                    <span>{opt.label}</span>
                                    {selected && <CheckIcon className="size-3.5" />}
                                  </div>
                                  <span className="text-[11px] text-muted-foreground">
                                    {opt.desc}
                                  </span>
                                </button>
                              )
                            })}
                          </div>
                        </PopoverContent>
                      </Popover>
                    )}
                    <ComposerToolbarPluginTriggers disabled={sending} />
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <ContextUsageRing
                      usedTokens={effectiveContextUsed}
                      contextWindow={effectiveContextWindow}
                    />
                    {(() => {
                      const hasDraftOrFiles = Boolean(draft.trim()) || pendingFiles.length > 0
                      const showStopOnly = isRunning && !hasDraftOrFiles
                      return (
                        <div className="flex items-center gap-1.5">
                          {!showStopOnly && isRunning && (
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
                                  aria-label={showStopOnly ? "停止生成" : "发送"}
                                  className={!showStopOnly ? sendReadyPulse.pulseClassName || undefined : undefined}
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
                                ? "立即中断当前执行"
                                : isRunning
                                  ? "中途引导发送（不打断当前执行，Enter）"
                                  : "发送消息（Enter）"}
                            </TooltipContent>
                          </Tooltip>
                        </div>
                      )
                    })()}
                  </div>
                </InputGroupAddon>
              </InputGroup>
                  </ComposerShell>
                  </ConsoleErrorBoundary>
                </div>
              )
            })()}
          </>
        )}
      </section>

      {activeSession && (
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
          targetKey={`session:${activeSession.id}`}
          providerId={activeSession.providerConfigId}
          model={activeSession.modelOverride || activeSession.model}
          catalog={catalog}
          catalogLoaded={catalogLoaded}
          onSessionChange={computerUse.handlePanelSessionChange}
          onNewTask={computerUse.handleNewTask}
        />
      )}

      {/* 导入本地 CLI 历史会话弹窗 */}
      <ImportThreadsDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={async () => {
          await loadList({ silent: true })
        }}
        onOpenSession={async (sessionId) => {
          await loadList({ silent: true })
          if (sessionId) openSessionTab(sessionId)
        }}
      />

      {/* 重命名会话弹窗 */}
      <Dialog open={Boolean(renameTarget)} onOpenChange={(o) => !o && setRenameTarget(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>重命名会话</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleRenameSubmit} className="flex flex-col gap-4">
            <Input
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              placeholder="输入新名称"
              required
            />
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => setRenameTarget(null)}>
                取消
              </Button>
              <Button type="submit">保存</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 改动文件 + 分页 Diff 审阅抽屉（单页最多 300 行，横纵滚动完整阅读代码） */}
      <Sheet open={diffSheetOpen} onOpenChange={setDiffSheetOpen}>
        <SheetContent className="w-[min(96vw,90rem)] gap-0 p-0 sm:max-w-[90rem]">
          <SheetHeader className="h-[52px] min-h-[52px] shrink-0 justify-center px-5 py-0 pr-14">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <FileDiffIcon className="size-4 shrink-0 text-primary" />
                <SheetTitle className="truncate">代码改动审阅</SheetTitle>
                <MetaText className="shrink-0 font-mono text-[11px] tabular-nums">
                  {debouncedChangedFilesQuery
                    ? `${changedFilesFilteredTotal} / ${changedFilesTotal}`
                    : changedFilesTotal}
                </MetaText>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <DiffViewModeToggle mode={diffViewMode} onChange={setDiffViewMode} />
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant={diffListCollapsed ? "secondary" : "ghost"}
                        aria-label={diffListCollapsed ? "展开文件列表" : "收起文件列表"}
                        className="hidden md:inline-flex"
                        onClick={() => setDiffListCollapsed((v) => !v)}
                      />
                    }
                  >
                    {diffListCollapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {diffListCollapsed ? "展开文件列表" : "收起文件列表（专注看代码）"}
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant={diffWrapLines ? "secondary" : "ghost"}
                        aria-label={diffWrapLines ? "关闭自动换行" : "开启自动换行"}
                        onClick={() => setDiffWrapLines((v) => !v)}
                      />
                    }
                  >
                    <WrapTextIcon />
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {diffWrapLines ? "关闭自动换行（横向滚动）" : "开启自动换行"}
                  </TooltipContent>
                </Tooltip>
              </div>
            </div>
          </SheetHeader>

          <ConsoleErrorBoundary
            scope="panel"
            variant="panel"
            resetKeys={[diffSheetOpen, activeDiffPath || selectedId]}
            fallbackActionLabel="关闭"
            onFallbackAction={() => setDiffSheetOpen(false)}
          >
          <div
            className={cn(
              "grid min-h-0 flex-1",
              diffListCollapsed ? "grid-cols-1" : "md:grid-cols-[260px_minmax(0,1fr)]"
            )}
          >
            <div
              className={cn(
                "min-h-0 flex-col bg-[var(--trail-drawer-rail-bg)]",
                diffListCollapsed ? "hidden" : activeDiffPath ? "hidden md:flex" : "flex"
              )}
            >
              {(changedFilesTotal > 8 || changedFilesQuery.length > 0) && (
                <div className="shrink-0 p-2 pb-1.5">
                  <div className="relative flex items-center">
                    <SearchIcon className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
                    <Input
                      value={changedFilesQuery}
                      onChange={(e) => setChangedFilesQuery(e.target.value)}
                      placeholder="筛选改动文件路径..."
                      className="h-8 pr-7 pl-8 text-xs"
                    />
                    {changedFilesQuery && (
                      <button
                        type="button"
                        aria-label="清空筛选"
                        onClick={() => setChangedFilesQuery("")}
                        className="absolute right-2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              )}
              <ScrollArea className="min-h-0 flex-1 p-2">
                <div className="flex flex-col gap-1">
                  {loadingChangedFiles && changedFiles.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                      <Spinner className="size-3.5" />
                      <span>正在加载改动文件...</span>
                    </div>
                  ) : changedFiles.length === 0 ? (
                    <div className="py-8 text-center text-xs text-muted-foreground">
                      {debouncedChangedFilesQuery ? "未找到匹配的改动文件" : "暂无改动文件"}
                    </div>
                  ) : (
                    changedFiles.map((f) => {
                      const statusMeta =
                        f.status === "added"
                          ? { text: "新增", variant: "success" as const }
                          : f.status === "deleted"
                            ? { text: "删除", variant: "danger" as const }
                            : f.status === "renamed"
                              ? { text: "重命名", variant: "warning" as const }
                              : null
                      return (
                        <button
                          key={f.path}
                          type="button"
                          onClick={() => openDiffForFile(f.path, { cursor: 0 })}
                          className={cn(
                            "flex flex-col gap-0.5 rounded-[var(--radius-lg)] px-2.5 py-2 text-left text-xs transition-[background-color,box-shadow,color]",
                            activeDiffPath === f.path
                              ? "bg-[var(--surface-l2)] font-medium text-foreground shadow-[var(--rc-elev-l2)]"
                              : "hover:bg-foreground/[0.045] dark:hover:bg-white/[0.055]"
                          )}
                        >
                          <span className="truncate font-mono" title={f.path}>
                            {f.path}
                          </span>
                          <div className="flex items-center gap-2 font-mono text-[10px] text-muted-foreground tabular-nums">
                            <span>
                              +{f.insertions ?? f.additions ?? 0} / -{f.deletions ?? 0}
                            </span>
                            {statusMeta && (
                              <Badge variant={statusMeta.variant} className="h-4 px-1.5 text-[10px]">
                                {statusMeta.text}
                              </Badge>
                            )}
                          </div>
                        </button>
                      )
                    })
                  )}
                  {changedFilesNextCursor && selectedId && (
                    <div className="pt-2">
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        className="w-full"
                        disabled={loadingChangedFiles}
                        onClick={() =>
                          void loadChangedFilesPage(selectedId, {
                            cursor: changedFilesNextCursor,
                            append: true,
                            query: debouncedChangedFilesQuery,
                          })
                        }
                      >
                        {loadingChangedFiles && <Spinner data-icon="inline-start" />}
                        <span>
                          {t(
                            `加载更多（已显示 ${changedFiles.length} / ${
                              debouncedChangedFilesQuery
                                ? changedFilesFilteredTotal
                                : changedFilesTotal
                            }）`
                          )}
                        </span>
                      </Button>
                    </div>
                  )}
                </div>
              </ScrollArea>
            </div>

            <div
              className={cn(
                "min-h-0 min-w-0 flex-col bg-[var(--surface-l0)]",
                activeDiffPath || diffListCollapsed ? "flex" : "hidden md:flex"
              )}
            >
              {activeDiffPath && (
                <div className="flex shrink-0 items-center justify-between gap-2 bg-[var(--surface-l1)]/75 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            className="md:hidden"
                            aria-label="返回文件列表"
                            onClick={() => {
                              setActiveDiffPath("")
                              setDiffPage(null)
                            }}
                          />
                        }
                      >
                        <ArrowLeftIcon />
                      </TooltipTrigger>
                      <TooltipContent side="bottom">返回文件列表</TooltipContent>
                    </Tooltip>
                    <span className="truncate font-mono text-xs font-medium">{activeDiffPath}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
                    {diffPage && !diffPage.binary && diffPage.totalLines > 0 && (
                      <span>
                        {diffPage.cursor + 1}–
                        {Math.min(diffPage.totalLines, diffPage.cursor + SESSION_DIFF_PAGE_LIMIT)}/
                        {diffPage.totalLines} 行
                      </span>
                    )}
                    {diffPage &&
                      !diffPage.binary &&
                      !diffPage.error &&
                      (diffPage.cursor > 0 || diffPage.nextCursor !== null) && (
                        <div className="flex items-center gap-0.5">
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label="上一页"
                                  disabled={loadingDiff || diffPage.cursor <= 0}
                                  onClick={() =>
                                    openDiffForFile(activeDiffPath, {
                                      cursor: Math.max(0, diffPage.cursor - SESSION_DIFF_PAGE_LIMIT),
                                      snapshotId: diffPage.snapshotId,
                                    })
                                  }
                                />
                              }
                            >
                              <ChevronLeftIcon />
                            </TooltipTrigger>
                            <TooltipContent side="bottom">上一页</TooltipContent>
                          </Tooltip>
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  aria-label="下一页"
                                  disabled={loadingDiff || diffPage.nextCursor === null}
                                  onClick={() =>
                                    openDiffForFile(activeDiffPath, {
                                      cursor: diffPage.nextCursor ?? 0,
                                      snapshotId: diffPage.snapshotId,
                                    })
                                  }
                                />
                              }
                            >
                              <ChevronRightIcon />
                            </TooltipTrigger>
                            <TooltipContent side="bottom">下一页</TooltipContent>
                          </Tooltip>
                        </div>
                      )}
                    {loadingDiff && <Spinner className="size-3.5" />}
                  </div>
                </div>
              )}

              <ScrollArea horizontal className="min-h-0 flex-1">
                {loadingDiff && !diffPage ? (
                  <div className="flex items-center justify-center py-12">
                    <Spinner />
                  </div>
                ) : !diffPage ? (
                  <Empty className="border-0 py-14">
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <FileDiffIcon />
                      </EmptyMedia>
                      <EmptyTitle className="text-sm">选择左侧文件查看差异内容</EmptyTitle>
                    </EmptyHeader>
                  </Empty>
                ) : diffPage.error ? (
                  <div className="flex flex-col items-center gap-2 py-12 text-center text-xs text-destructive">
                    <span>{diffPage.error}</span>
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      onClick={() => openDiffForFile(activeDiffPath, { cursor: 0 })}
                    >
                      重新加载
                    </Button>
                  </div>
                ) : diffPage.binary ? (
                  <Empty className="border-0 py-12">
                    <EmptyHeader>
                      <EmptyTitle className="text-xs text-muted-foreground">
                        二进制文件，不以文本方式渲染差异
                      </EmptyTitle>
                    </EmptyHeader>
                  </Empty>
                ) : !diffPage.diff ? (
                  <Empty className="border-0 py-12">
                    <EmptyHeader>
                      <EmptyTitle className="text-xs text-muted-foreground">
                        暂无可显示的文本差异
                      </EmptyTitle>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <CodeDiffViewer
                    diff={diffPage.diff}
                    cursor={diffPage.cursor}
                    oldLineStart={diffPage.oldLineStart}
                    newLineStart={diffPage.newLineStart}
                    maxLines={SESSION_DIFF_PAGE_LIMIT}
                    mode={diffViewMode}
                    wrapLines={diffWrapLines}
                  />
                )}
              </ScrollArea>
            </div>
          </div>
          </ConsoleErrorBoundary>
        </SheetContent>
      </Sheet>

      {/* 工作区 Git 分支 / 变更 / 提交历史抽屉 */}
      {activeSession?.workspacePath && (
        <WorkspaceGitSheet
          open={gitSheetOpen}
          onOpenChange={setGitSheetOpen}
          workspacePath={activeSession.workspacePath}
          initialTab={gitSheetTab}
          onBranchSwitched={(branch) => {
            gitSummaryCacheRef.current.delete(activeSession.workspacePath!)
            setGitSummary((prev) =>
              prev ? { ...prev, branch } : { workspacePath: activeSession.workspacePath!, branch, changeCount: 0 }
            )
          }}
        />
      )}

      {/* 工作区文件浏览与代码阅读抽屉 */}
      {activeSession?.workspacePath && (
        <WorkspaceFilesSheet
          open={fsSheetOpen}
          onOpenChange={(next) => {
            setFsSheetOpen(next)
            if (!next) {
              setFsSheetInitialFilePath("")
              setFsSheetInitialDirPath(undefined)
            }
          }}
          workspacePath={activeSession.workspacePath}
          initialFilePath={fsSheetInitialFilePath || undefined}
          initialDirPath={fsSheetInitialDirPath}
        />
      )}
      {sessionFileAccessDialog}
      <PluginFileViewerDialog
        open={Boolean(viewerModal)}
        onOpenChange={(next) => {
          if (!next) setViewerModal(null)
        }}
        source={viewerModal?.source ?? null}
        initialViewerKey={viewerModal?.viewerKey}
        initialMode={viewerModal?.mode ?? "canvas"}
      />
      {activeSession && (
        <SessionSubagentDetailSheet
          sessionId={activeSession.id}
          agent={selectedSubagent}
          onOpenChange={(open) => !open && setSelectedSubagentId("")}
        />
      )}

      <Dialog
        open={Boolean(previewImage)}
        onOpenChange={(open) => !open && setPreviewImage(null)}
      >
        <DialogContent className="max-w-4xl p-4">
          <DialogHeader className="pr-8">
            <DialogTitle className="truncate text-sm">
              {previewImage?.name || "图片预览"}
            </DialogTitle>
          </DialogHeader>
          {previewImage && (
            <div className="flex max-h-[78vh] items-center justify-center overflow-auto rounded-lg bg-muted/35 p-2">
              <img
                src={previewImage.url}
                alt={previewImage.name}
                className="max-h-[74vh] max-w-full rounded object-contain"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmAlertDialog
        open={Boolean(pendingDeleteSession)}
        onOpenChange={(open) => !open && setPendingDeleteSession(null)}
        title="永久删除会话"
        description={
          pendingDeleteSession
            ? `确定永久删除会话「${sessionTitle(pendingDeleteSession)}」吗？此操作不可撤销。`
            : ""
        }
        confirmLabel="永久删除"
        pending={deletingSession}
        onConfirm={confirmDeleteSession}
      />

      <DevOfficePreviewHost
        request={devPreviewReq}
        onClose={() => setDevPreviewReq(null)}
        sourceKind="session"
        sourceId={selectedId}
        onApplyPrecisionEdit={({ prompt }) => {
          setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${prompt}` : prompt))
          toast.add({ title: "已将标记修改意见填入输入框", type: "success" })
        }}
      />
    </div>
  )
}
