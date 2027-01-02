import {
  readBotGroupRightDrawerPref,
  resolveBotGroupRestoredRightDrawer,
  shouldKeepBotGroupRightDrawerOnSwitch,
  writeBotGroupRightDrawerPref,
} from "@/lib/botgroup-right-drawer-pref"
import type { FileLinkContext } from "@/lib/session-returned-attachments"
import {
  InitialLoadErrorCard,
  StaleCacheBanner,
} from "@/components/ui/stale-cache-banner"
import { ConsoleErrorBoundary } from "@/components/console-error-boundary"
import { ModelSwitchBanner } from "@/components/model-switch-banner"
import { deriveBotGroupModelSwitchNotice } from "@/lib/model-switch-notice"
import { appendQuotedPath, recordRecentChatTarget, usePendingChatQuote } from "@/lib/pending-chat-quote"
import { EditMessageContext, useMessageReedit } from "@/components/message-reedit"
import { useSendReadyPulse } from "@/hooks/use-send-ready-pulse"
import { ComposerShell, useComposerSendFeedback } from "@/components/composer-shell"
import {
  AiShimmerStatus,
  AnimatedFolderOpenIcon,
  AnimatedSettingsIcon,
  MorphButton,
} from "@/components/ui/motion"
import { QuickMentionContext } from "@/components/quick-mention-avatar"
import { BotGroupMentionComposerInput, type MentionEditor } from "@/components/botgroup-mention-composer-input"
import {
  BotGroupCuratedFilesHost,
  BuiltinToolSlot,
  DevOfficePreviewHost,
  useBuiltinCapabilityEnabled,
  type BotGroupCuratedInitialTarget,
  type DevOfficePreviewRequest,
} from "@/components/plugins/builtin-tool-slots"
import { useGroupCallbackTasks } from "@/components/use-group-callback-tasks"
import { useHtmlBrowserAction } from "@/components/html-browser-action"
import * as React from "react"
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  AtSignIcon,
  CalendarClockIcon,
  CornerDownRightIcon,
  DownloadIcon,
  GitBranchIcon,
  KanbanIcon,
  ListChevronsDownUpIcon,
  ListChevronsUpDownIcon,
  ListTodoIcon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
  PaperclipIcon,
  PlusIcon,
  SquareIcon,
  UsersIcon,
  XIcon,
} from "lucide-react"
import { BotAvatar } from "@/components/bot-avatar"
import { triggerBotAttachmentDownload } from "@/components/bot-message-attachments"
import { useAccountProfile } from "@/lib/account-profile-state"
import { ChatApprovalBar, type ChatApprovalItem } from "@/components/chat-approval-bar"
import { BotGroupLivePlanDock } from "@/components/plan-display"
import {
  arePlanSnapshotsEqual,
  INITIAL_GROUP_PLAN_FOCUS_STATE,
  resolveGroupPlanFocusState,
} from "@/lib/plan-display-state"
import "./trail-groups.css"
import { BotGroupHeaderSwitcher } from "@/components/botgroup-header-switcher"
import { BotGroupListSidebar } from "@/components/botgroup-list-sidebar"
import { useSidebar } from "@/components/ui/sidebar"
import { BotGroupWorkspaceBadge } from "@/components/botgroup-workspace-badge"
import { TrailEmptyScenery } from "@/components/trail-empty-scenery"
import {
  buildActiveGroupStatsPatch,
  extractBotGroupMessagePreview,
  mergeBotGroupPendingAsks,
  readBotGroupListCollapsed,
  resolveEffectiveBotGroupRailCollapsed,
  resolveNextBotGroupIdAfterDelete,
  resolveNextFocusedPendingAskSeq,
  summarizeBotGroupLiveWorkers,
  writeBotGroupListCollapsed,
  type BotGroupAskUserSummary,
  type BotGroupStatsSnapshot,
} from "@/lib/botgroup-list-rail"
import { readResolvedAskSeqs, resolveBotGroupAskCardState, settleBotGroupAskCards } from "@/lib/botgroup-ask-user-decision"
import {
  BotGroupFeedCache,
  resolveBotGroupReturnSyncMode,
} from "@/lib/botgroup-feed-cache"
import {
  extractClipboardFiles,
  PendingAttachmentsStrip,
  shouldPreventDefaultOnFilePaste,
} from "@/components/pending-attachments-strip"
import {
  BotGroupSettingsDrawer,
  buildBotGroupDraftFromGroup,
  clampBotGroupOrchestrationLimits,
  createEmptyBotGroupDraft,
  isBotGroupDraftEqual,
  type BotGroupDiscardAction,
  type BotGroupDraft,
} from "@/components/botgroup-settings-drawer"
import { MAX_ATTACHMENTS_PER_TURN } from "@/lib/session-attachment-input"
import {
  getBotGroupDraftSyncKey,
  shouldSyncEditDrawerDraft,
} from "@/lib/botgroup-draft-sync"
import { useModelCatalog } from "@/components/model-picker-popover"
import {
  BotGroupDispatchStatusCapsule,
  BotGroupLiveWorkCards,
  BotGroupMemberMentionPill,
  BotGroupPendingUserMessageRow,
  type BotGroupPendingOutboundItem,
  extractExplicitMentionsFromText,
  isAllMentionToken,
  resolveGroupMemberByToken,
} from "@/components/botgroup-mention-ui"
import {
  BotGroupInteractionFlowPanel,
  BotGroupInteractionFlowTrigger,
} from "@/components/botgroup-interaction-flow"
import { BotGroupMessageRow, SynthesisRecoveryProvider } from "@/components/botgroup-message-row"
import { BotGroupStreamingMessageRow } from "@/components/botgroup-streaming-row"
import {
  applyBotGroupLiveDelta,
  getOrderedVisibleLiveStreams,
  mergeBotGroupMessagesBySeq,
  settleIncomingLiveTurns,
  settleLiveTurnId,
  stabilizeBotGroupMembers,
  type BotGroupLiveStreamItem,
} from "@/lib/botgroup-live-stream"
import {
  BotGroupTransferDialog,
  type BotGroupTransferSource,
} from "@/components/botgroup-transfer-dialog"
import { MessageQuoteDraftBar } from "@/components/message-quote-widgets"
import {
  clearQuoteDraftForTarget,
  getQuoteDraftForTarget,
  setQuoteDraftForTarget,
  type MessageQuoteDraftMap,
  type MessageQuoteRef,
} from "@/lib/message-quote"
import { BotGroupActiveInputStrip } from "@/components/botgroup-active-input-strip"
import {
  mergeActiveInputList,
  mergeActiveInputView,
  type BotGroupActiveInputLocalEntry,
  type TaskInputStatusEvent,
} from "@/lib/botgroup-active-inputs"
import { BotGroupSteerPreviewBar } from "@/components/botgroup-steer-ui"
import { SideChatDrawer } from "@/components/side-chat/side-chat-drawer"
import { SideChatTriggerButton } from "@/components/side-chat/side-chat-entry"
import { useSideChat } from "@/components/side-chat/use-side-chat"
import { useSideChatModelPreference } from "@/components/side-chat/side-chat-model-picker"
import {
  formatCarryOverDraft,
  pickDefaultGroupTargetBotId,
  stripLeadingMentionForSideChat,
} from "@/lib/side-chat-store"
import type { SideChatGroupMemberOption, SideChatScope } from "@/lib/side-chat-types"
import { MessageCircleDashedIcon } from "lucide-react"
import { ModelBrandIcon } from "@/components/model-brand-icon"
import { SessionInputRequestCard } from "@/components/session-extras"
import { BotGroupPendingAskBar } from "@/components/botgroup-pending-ask-bar"
import {
  BotGroupPauseStatusBar,
  resolveVisibleBotGroupPauseState,
} from "@/components/botgroup-pause-status-bar"
import type { BotGroupSelectedFileTarget } from "@/components/botgroup-files-sheet"
import { BotGroupSessionsSheet } from "@/components/botgroup-sessions-sheet"
import { BotGroupTodoDrawer, type TodoEditor } from "@/components/botgroup-todo-drawer"
import { MetaText } from "@/components/ui/tag-meta"
import type { Change } from "@/lib/botgroup-todo"
import { TaskBoardGroupDrawer } from "@/components/task-board/task-board-drawer"
import { BlueprintApplyDialog } from "@/components/templates/blueprint-apply-dialog"
import {
  SaveTemplateDialog,
  type SaveTemplateTarget,
} from "@/components/templates/save-template-dialog"
import {
  BotGroupEmptyTemplateGuide,
  MissingSkillsNoticeBanner,
} from "@/components/templates/template-empty-guides"
import {
  notifyTemplatesChanged,
  type BlueprintMissingSkillNotice,
  type TemplatesViewFocusRequest,
} from "@/lib/templates-api"
import { WorkspaceGitSheet } from "@/components/workspace-git-sheet"
import {
  createBotGroupGitApi,
  type BotGroupGitInitialSelection,
} from "@/lib/botgroup-git-changes"
import {
  applyMentionSelectionAtCaret,
  buildBotGroupMentionMatcher,
  extractMentionTriggerAtCaret,
} from "@/lib/botgroup-mention-matcher"
import {
  FileContextMenu,
  type FileOpenActionRequest,
} from "@/components/file-viewer/file-context-menu"
import { PluginFileViewerDialog } from "@/components/file-viewer/plugin-file-viewer-dialog"
import type { ViewerSurfaceMode } from "@/components/file-viewer/plugin-file-viewer-surface"
import { ComposerToolbarPluginTriggers } from "@/components/plugins/plugin-placement-slots"
import { WorkspacePluginPanelTriggers } from "@/components/plugins/workspace-plugin-panel-triggers"
import { usePluginHost } from "@/lib/plugin-slot-registry"
import {
  HtmlPreviewDialog,
} from "@/components/html-preview-canvas"
import { type FileViewerSource } from "@/lib/file-content-source"
import { useBotGroupFileAccess, type OpenResolvedGroupFile } from "@/components/botgroup-file-access"
import {
  classifyResolvedDirectoryTarget,
  requestNavigateToLocalFiles,
} from "@/lib/file-access-errors"
import { resolveGroupFileAction, resolveGroupFileFallbackAction, tryLocalFileOpen } from "@/lib/botgroup-file-action"
import { DESKTOP_SYSTEM_APP, getDefaultViewerPreference } from "@/lib/file-viewer-matcher"
import { canOpenGroupFileLocally, createBotGroupFileLink } from "@/lib/botgroup-file-source"
import { loadBotGroupHtmlPreviewBundle } from "@/lib/botgroup-html-preview-client"
import type { HtmlPreviewLoadedAsset } from "@/lib/html-preview-protocol"
import { canOpenFileWithSystemApp, openFileInDesktop } from "@/lib/desktop-file-actions"
import {
  matchFileViewers,
  usePluginFileViewers,
} from "@/lib/file-viewer-registry"
import {
  BotGroupSchedulesSheet,
  TargetScheduleStatusStrip,
} from "@/components/target-schedules-panel"
import {
  ChatForgetCandidatesCapsule,
  ChatRememberDialog,
} from "@/components/memory-governance/chat-memory-widgets"
import {
  notifyMemoryBadgeSync,
  type MemoryTurnCapturedEvent,
} from "@/lib/memory-api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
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
import {
  InputGroup,
  InputGroupAddon,
} from "@/components/ui/input-group"
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ComposerUrlStrip } from "@/components/composer-url-strip"
import { useRequestEpoch } from "@/hooks/use-request-epoch"
import { useBotGroupHistory } from "@/hooks/use-botgroup-history"
import { BotGroupDemandRail, HistoryButtons } from "@/components/botgroup-demand-rail"
import { useBotGroupMessageJump, type MessageJumpTarget } from "@/hooks/use-botgroup-message-jump"
import { resolveHasMoreAfterAroundSeq } from "@/lib/botgroup-message-jump"
import { useTailMessageScroller } from "@/hooks/use-tail-message-scroller"
import { useVirtualMessageWindow } from "@/hooks/use-virtual-message-window"
import { consoleRealtime } from "@/lib/console-realtime"
import {
  applyFolderPathsToTextarea,
  resolveDropPayload,
} from "@/lib/desktop-folder-drop"
import { useI18n } from "@/lib/i18n"
import {
  E2EE_FEED_DISCONNECTED_POLL_MS,
  E2EE_FEED_WS_CONNECTED_POLL_MS,
  resolveAdaptivePollIntervalMs,
  WS_CONNECTED_FALLBACK_POLL_MS,
} from "@/lib/polling-policy"
import { cn } from "@/lib/utils"
import {
  buildCommitBotGroupAiMembersPayload,
  createAiCommitRequestId,
  gatewayApi,
  getStoredToken,
  isAbortError,
  parseBotGroupAiCommitError,
  pickDefaultAiModelValue,
  resolveGatewayUrl,
  type BotGroup,
  type BotGroupAskUpdatedChange,
  type BotGroupAskUpdatedEventPayload,
  type BotGroupAttachment,
  type OwnedBotGroupFile,
  type BotGroupGlobalSettings,
  type BotGroupLiveActivity,
  type BotGroupLiveDeltaPayload,
  type BotGroupMember,
  type BotGroupMessage,
  type BotGroupPauseState,
  type TaskBoardBadgeResponse,
  type TaskBot,
} from "@/lib/gateway-api"
import {
  shouldSkipPlaintextEventSource,
  subscribeRelayE2eeUpgrade,
} from "@/lib/relay-e2ee"
import { fetchProviderList, useProviderList } from "@/lib/provider-catalog-store"

/** 顶部成员条优先把待审批与工作中成员排在前面，其余保持原有花名册顺序。 */
function sortMembersByLiveStatus(
  members: BotGroupMember[],
  liveByBotId: Map<string, BotGroupLiveActivity>
): BotGroupMember[] {
  if (members.length <= 1 || liveByBotId.size === 0) return members
  const rank = (botId: string): number => {
    const act = liveByBotId.get(botId)
    if (!act) return 2
    return act.status === "waiting_approval" ||
      act.status === "waiting_input" ||
      act.pendingInput?.status === "pending"
      ? 0
      : 1
  }
  return members
    .map((member, index) => ({ member, index, tier: rank(member.botId) }))
    .sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : a.index - b.index))
    .map((item) => item.member)
}

const MAX_BOTGROUP_ATTACHMENTS = MAX_ATTACHMENTS_PER_TURN
const MAX_BOTGROUP_ATTACHMENT_BYTES = 20 * 1024 * 1024
const BOTGROUP_FEED_PAGE_LIMIT = 30

/** 按 seq 合并增量群消息，保持时间顺序且不丢失已向上加载的历史消息。 */
const mergeBotGroupMessages = mergeBotGroupMessagesBySeq

export function BotGroupsView({
  active = true,
  groups,
  allBots,
  loadingGroups,
  groupError,
  onRefreshGroups,
  onRefreshBots,
  onPatchGroupStats,
  dirtyRevision = 0,
  dirtyGroupRevisions,
  onConsumeDirtyGroup,
  onOpenProviders,
  onOpenSkills,
  onOpenTemplatesView,
  onOpenTaskBot,
  pendingSelectGroup,
  onConsumePendingSelectGroup,
  taskBoardByGroup,
  onOpenGlobalTaskBoard,
  onTaskBoardBadgeSync,
}: {
  active?: boolean
  groups: BotGroup[]
  allBots: TaskBot[]
  loadingGroups: boolean
  groupError: string
  onRefreshGroups: (options?: { silent?: boolean }) => Promise<void>
  onRefreshBots?: () => Promise<void>
  onPatchGroupStats?: (groupId: string, statsPatch: BotGroupStatsSnapshot) => void
  dirtyRevision?: number
  dirtyGroupRevisions?: Readonly<Record<string, number>>
  onConsumeDirtyGroup?: (groupId: string) => void
  onOpenProviders?: () => void
  onOpenSkills?: () => void
  onOpenTemplatesView?: (focus?: Omit<TemplatesViewFocusRequest, "nonce">) => void
  onOpenTaskBot?: (botId: string) => void
  pendingSelectGroup?: {
    groupId: string
    missingSkills: BlueprintMissingSkillNotice[]
    targetSeq?: number
    targetFallbackSeq?: number
  } | null
  onConsumePendingSelectGroup?: () => void
  taskBoardByGroup?: TaskBoardBadgeResponse["byGroup"]
  onOpenGlobalTaskBoard?: (groupId: string) => void
  onTaskBoardBadgeSync?: () => void
}) {
  const { t, isEnglish } = useI18n()
  const [selectedGroupId, setSelectedGroupId] = React.useState<string>("")
  const selectedGroupIdRef = React.useRef<string>(selectedGroupId)
  selectedGroupIdRef.current = selectedGroupId
  const [messages, setMessages] = React.useState<BotGroupMessage[]>([])
  const messagesRef = React.useRef<BotGroupMessage[]>(messages)
  messagesRef.current = messages
  const [loadedGroupId, setLoadedGroupId] = React.useState("")
  const [liveActivities, setLiveActivities] = React.useState<BotGroupLiveActivity[]>([])
  const [liveStreamsByTurnId, setLiveStreamsByTurnId] = React.useState<Record<string, BotGroupLiveStreamItem>>({})
  const liveStreamsByTurnIdRef = React.useRef<Record<string, BotGroupLiveStreamItem>>(liveStreamsByTurnId)
  liveStreamsByTurnIdRef.current = liveStreamsByTurnId
  const settledTurnIdsRef = React.useRef<Set<string>>(new Set())
  const streamSettledSeqsRef = React.useRef<Set<number>>(new Set())
  const streamOrderSeqRef = React.useRef(0)
  const stableMembersRef = React.useRef<BotGroupMember[]>([])
  const [loadingFeed, setLoadingFeed] = React.useState(false)
  const [feedError, setFeedError] = React.useState<{
    groupId: string
    message: string
    error: unknown
  } | null>(null)
  const [feedSyncedAtByGroup, setFeedSyncedAtByGroup] = React.useState<Record<string, number>>({})
  const activeFeedError = feedError?.groupId === selectedGroupId ? feedError : null
  const activeFeedSyncedAt = selectedGroupId ? feedSyncedAtByGroup[selectedGroupId] : undefined
  const [draft, setDraft] = React.useState("")
  const draftRef = React.useRef(draft)
  React.useLayoutEffect(() => {
    draftRef.current = draft
  }, [draft])
  const getDraftText = React.useCallback(() => draftRef.current, [])
  const [pendingFiles, setPendingFiles] = React.useState<File[]>([])
  const devOfficePreviewEnabled = useBuiltinCapabilityEnabled("builtin.office-preview", "dev")
  const [devPreviewReq, setDevPreviewReq] = React.useState<DevOfficePreviewRequest | null>(null)
  const handleOpenDevOfficeAttachment = React.useCallback((att: BotGroupAttachment) => {
    const groupId = activeGroupRef.current?.id
    if (!groupId) return
    setDevPreviewReq({
      fileName: att.originalName,
      sizeBytes: att.size,
      sourceKind: "botgroup",
      sourceId: groupId,
      downloadBlob: () => gatewayApi.downloadBotGroupAttachment(groupId, att.id),
      onApplyPrecisionEdit: ({ prompt }) => {
        setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${prompt}` : prompt))
        toast.add({ title: "已将标记修改意见填入输入框", type: "success" })
      },
    })
  }, [])
  type PendingAskReplyTarget = {
    seq: number
    id?: string
    senderName?: string
    question?: string
  }
  const [pendingAskReply, setPendingAskReply] =
    React.useState<PendingAskReplyTarget | null>(null)
  const [transferSource, setTransferSource] =
    React.useState<BotGroupTransferSource | null>(null)
  const handleTransferMessageForRow = React.useCallback((msg: BotGroupMessage) => {
    const grp = activeGroupRef.current
    if (!grp) return
    setTransferSource({
      groupId: grp.id,
      groupName: grp.name,
      seq: msg.seq,
      content: msg.content,
      attachments: msg.attachments,
    })
  }, [])
  const pendingAskHadTextRef = React.useRef(false)
  // 按群保存输入内容、附件与待拍板绑定，切换时不丢弃未发送的编辑。
  const groupDrafts = React.useRef(
    new Map<
      string,
      { text: string; files: File[]; replyTarget?: PendingAskReplyTarget }
    >()
  )
  const previousGroup = React.useRef(selectedGroupId)
  React.useLayoutEffect(() => {
    if (previousGroup.current === selectedGroupId) return
    if (draft || pendingFiles.length || pendingAskReply) {
      groupDrafts.current.set(previousGroup.current, {
        text: draft,
        files: pendingFiles,
        ...(pendingAskReply ? { replyTarget: pendingAskReply } : {}),
      })
    } else {
      groupDrafts.current.delete(previousGroup.current)
    }
    const next = groupDrafts.current.get(selectedGroupId)
    previousGroup.current = selectedGroupId
    setDraft(next?.text ?? "")
    setPendingFiles(next?.files ?? [])
    setPendingAskReply(next?.replyTarget ?? null)
    pendingAskHadTextRef.current = Boolean(next?.text?.trim())
    setMentionOpen(false)
  }, [selectedGroupId, draft, pendingFiles, pendingAskReply])
  const [sending, setSending] = React.useState(false)
  const sendReadyPulse = useSendReadyPulse({
    contextKey: selectedGroupId,
    hasContent: draft.trim().length > 0 || pendingFiles.length > 0,
    busySending: sending,
  })
  const sendFeedback = useComposerSendFeedback()
  const [sendingAskSeqs, setSendingAskSeqs] = React.useState<Set<number>>(() => new Set())
  const sendingAskSeqsRef = React.useRef<Set<number>>(new Set())
  const [dismissingAskSeqs, setDismissingAskSeqs] = React.useState<Set<number>>(() => new Set())
  const dismissingAskSeqsRef = React.useRef<Set<number>>(new Set())
  const [focusedPendingAskSeq, setFocusedPendingAskSeq] = React.useState<number | null>(null)
  const [pauseState, setPauseState] = React.useState<BotGroupPauseState | null>(null)
  const [dismissedPauseIdByGroup, setDismissedPauseIdByGroup] = React.useState<
    Record<string, string>
  >({})
  const [resumingPause, setResumingPause] = React.useState(false)
  const resumingPauseGroupIdsRef = React.useRef<Set<string>>(new Set())
  const [resumedPauseSuccess, setResumedPauseSuccess] = React.useState(false)
  const [resumePauseError, setResumePauseError] = React.useState("")
  const [pendingOutbound, setPendingOutbound] = React.useState<
    Array<
      BotGroupPendingOutboundItem & {
        groupId: string
        handles: string[]
        files: File[]
        uploaded: BotGroupAttachment[]
        forceInterrupt: boolean
        forceQueueMode: boolean
        replyTarget?: PendingAskReplyTarget
        quote?: MessageQuoteRef
      }
    >
  >([])
  const [quoteDrafts, setQuoteDrafts] = React.useState<MessageQuoteDraftMap>({})
  const [dispatchHandoff, setDispatchHandoff] = React.useState<{
    groupId: string
    sourceSeq: number
    targetNames: string[]
    allDeferred: boolean
    timedOut: boolean
  } | null>(null)
  const dispatchTimeoutRef = React.useRef<number | null>(null)
  const dispatchCatchUpRef = React.useRef<number | null>(null)
  const [memoryCapturesByTurnId, setMemoryCapturesByTurnId] = React.useState<
    Record<string, MemoryTurnCapturedEvent>
  >({})
  const [rememberTarget, setRememberTarget] = React.useState<{
    rawText: string
    messageId?: string
    botId?: string
  } | null>(null)
  const [forgetQuery, setForgetQuery] = React.useState<string | null>(null)
  const [previewImage, setPreviewImage] = React.useState<{
    url: string
    name: string
    pendingFile?: File
  } | null>(null)
  const [mentionOpen, setMentionOpen] = React.useState(false)
  const [mentionQuery, setMentionQuery] = React.useState("")
  const [mentionActiveIdx, setMentionActiveIdx] = React.useState(0)
  const [expandedLiveBotId, setExpandedLiveBotId] = React.useState<string | null>(null)
  const [liveWorkCardsExpanded, setLiveWorkCardsExpanded] = React.useState(false)
  const [groupPlanState, dispatchGroupPlan] = React.useReducer(
    resolveGroupPlanFocusState,
    INITIAL_GROUP_PLAN_FOCUS_STATE
  )
  const [interactionFlowOpen, setInteractionFlowOpen] = React.useState(false)
  const [interactionFlowReceiving, setInteractionFlowReceiving] = React.useState(false)
  const interactionFlowTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const interactionFlowReceivingTimerRef = React.useRef<number | null>(null)

  const { isMobile } = useSidebar()
  const [groupsCollapsed, setGroupsCollapsed] = React.useState<boolean>(() =>
    readBotGroupListCollapsed()
  )
  const toggleGroupsCollapsed = React.useCallback(() => {
    setGroupsCollapsed((prev) => {
      const next = !prev
      writeBotGroupListCollapsed(next)
      return next
    })
  }, [])
  const setGroupsExpanded = React.useCallback(() => {
    setGroupsCollapsed(false)
    writeBotGroupListCollapsed(false)
  }, [])
  const railCollapsed =
    !groupError &&
    resolveEffectiveBotGroupRailCollapsed({
      isMobile,
      collapsedPreference: groupsCollapsed,
      loadingGroups,
      groupCount: groups.length,
    })

  const [processExpanded, setProcessExpanded] = React.useState<boolean>(() => {
    try {
      return window.localStorage.getItem("rcodexConsoleBotGroupExpandProcess") === "true"
    } catch {
      return false
    }
  })

  const toggleProcessExpanded = React.useCallback(() => {
    setProcessExpanded((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem("rcodexConsoleBotGroupExpandProcess", next ? "true" : "false")
      } catch {
        // 忽略隐私模式存储限制
      }
      return next
    })
  }, [])

  React.useEffect(() => {
    return () => {
      if (interactionFlowReceivingTimerRef.current !== null) {
        window.clearTimeout(interactionFlowReceivingTimerRef.current)
      }
    }
  }, [])
  // 新建 / 编辑 BOT 群右侧推入式侧栏
  const [groupEditorMode, setGroupEditorMode] = React.useState<"create" | "edit" | null>(null)
  const [drawerDraft, setDrawerDraft] = React.useState<BotGroupDraft>(() =>
    createEmptyBotGroupDraft()
  )
  const [drawerBaseline, setDrawerBaseline] = React.useState<BotGroupDraft>(() =>
    createEmptyBotGroupDraft()
  )
  const [pendingDiscardAction, setPendingDiscardAction] =
    React.useState<BotGroupDiscardAction | null>(null)
  const modelCatalog = useModelCatalog()
  const routeProviders = useProviderList()
  const [globalGroupSettings, setGlobalGroupSettings] = React.useState<BotGroupGlobalSettings | null>(null)
  const [savingGroup, setSavingGroup] = React.useState(false)
  const [groupCommitError, setGroupCommitError] = React.useState("")
  const [applyBlueprintId, setApplyBlueprintId] = React.useState<string | null>(null)
  const [saveBlueprintTarget, setSaveBlueprintTarget] = React.useState<SaveTemplateTarget | null>(null)
  const [missingSkillsByGroup, setMissingSkillsByGroup] = React.useState<
    Record<string, BlueprintMissingSkillNotice[]>
  >({})
  const commitRequestIdRef = React.useRef<string>(createAiCommitRequestId())
  const [resettingContext, setResettingContext] = React.useState(false)
  const [dismissedModelNoticeByGroup, setDismissedModelNoticeByGroup] = React.useState<
    Record<string, string>
  >({})
  const [filesSheetOpen, setFilesSheetOpen] = React.useState(false)
  const [curatedInitialTarget, setCuratedInitialTarget] =
    React.useState<BotGroupCuratedInitialTarget | null>(null)
  const [rosterOpen, setRosterOpen] = React.useState(false)
  const [schedulesSheetOpen, setSchedulesSheetOpen] = React.useState(false)
  const [sessionsSheetOpen, setSessionsSheetOpen] = React.useState(false)
  const [gitSheetOpen, setGitSheetOpen] = React.useState(false)
  const [gitInitialSelection, setGitInitialSelection] =
    React.useState<BotGroupGitInitialSelection | null>(null)
  const pendingGitSelectionRef = React.useRef<BotGroupGitInitialSelection | null>(null)
  const [sessionsInitialId, setSessionsInitialId] = React.useState<string | null>(null)
  const pendingSessionIdRef = React.useRef<string | null>(null)
  const [filesInitialTarget, setFilesInitialTarget] =
    React.useState<BotGroupSelectedFileTarget | null>(null)
  const pendingFileTargetRef = React.useRef<BotGroupSelectedFileTarget | null>(null)
  const [htmlPreview, setHtmlPreview] = React.useState<{
    open: boolean
    fileName: string
    pathLabel: string
    content: string | null
    assets: HtmlPreviewLoadedAsset[] | null
    partial: boolean
    loading: boolean
    error: string
    source:
      | { kind: "viewerSource"; source: FileViewerSource }
      | { kind: "attachment"; groupId: string; attachment: BotGroupAttachment }
      | null
  }>({
    open: false,
    fileName: "",
    pathLabel: "",
    content: null,
    assets: null,
    partial: false,
    loading: false,
    error: "",
    source: null,
  })
  const [htmlDownloading, setHtmlDownloading] = React.useState(false)
  const [realtimeStatus, setRealtimeStatus] = React.useState(() => consoleRealtime.getStatus())
  React.useEffect(() => consoleRealtime.subscribeStatus(setRealtimeStatus), [])
  const [preferQueueInsteadOfSteer, setPreferQueueInsteadOfSteer] = React.useState(false)
  const [activeInputsByGroup, setActiveInputsByGroup] = React.useState<
    Record<string, BotGroupActiveInputLocalEntry[]>
  >({})
  const [composerDragActive, setComposerDragActive] = React.useState(false)

  const htmlBrowser = useHtmlBrowserAction(htmlPreview.open ? htmlPreview.source : null)
  const htmlPreviewEpoch = useRequestEpoch()
  const textareaRef = React.useRef<MentionEditor | null>(null)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const mentionListRef = React.useRef<HTMLDivElement | null>(null)
  const mentionNavByKeyboardRef = React.useRef(false)
  const mentionLastPointerRef = React.useRef<{ x: number; y: number } | null>(null)

  React.useEffect(() => {
    const keepRightDrawer =
      typeof window !== "undefined" &&
      shouldKeepBotGroupRightDrawerOnSwitch(window.innerWidth)
    setPreviewImage((prev) => (prev?.pendingFile ? null : prev))
    if (!keepRightDrawer) {
      setFilesSheetOpen(false)
      setSchedulesSheetOpen(false)
      setTodoOpen(false)
      setTaskBoardDrawerOpen(false)
    }
    const nextGroupPause =
      groups.find((g) => g.id === selectedGroupId)?.stats?.pauseState ?? null
    setPauseState(nextGroupPause)
    setResumingPause(
      Boolean(selectedGroupId && resumingPauseGroupIdsRef.current.has(selectedGroupId))
    )
    setResumedPauseSuccess(false)
    setResumePauseError("")
    setFilesInitialTarget(null)
    setCuratedInitialTarget(null)
    setPreferQueueInsteadOfSteer(false)
    htmlPreviewEpoch.cancel()
    setHtmlPreview((prev) => (prev.open ? { ...prev, open: false, loading: false } : prev))
  }, [selectedGroupId, htmlPreviewEpoch])

  const activeLatestMsg = React.useMemo(
    () =>
      messages.length > 0
        ? [...messages]
            .reverse()
            .find((m) => m.kind !== "bot_progress" && !(m.kind === "stage_event" && m.meta?.progress === true))
        : undefined,
    [messages]
  )

  const recentGroupWorkspaces = React.useMemo(() => {
    const seen = new Set<string>()
    const items: string[] = []
    for (const g of groups) {
      const trimmed = g.workspacePath?.trim()
      if (!trimmed) continue
      const key = trimmed.replace(/\/+$/, "") || trimmed
      if (seen.has(key)) continue
      seen.add(key)
      items.push(trimmed)
      if (items.length >= 6) break
    }
    return items
  }, [groups])

  React.useEffect(() => {
    if (!selectedGroupId && groups.length > 0) {
      setSelectedGroupId(groups[0].id)
    } else if (
      selectedGroupId &&
      groups.length > 0 &&
      !groups.some((g) => g.id === selectedGroupId)
    ) {
      setSelectedGroupId(groups[0].id)
    }
  }, [groups, selectedGroupId])

  const activeGroup = React.useMemo(
    () => groups.find((g) => g.id === selectedGroupId) ?? null,
    [groups, selectedGroupId]
  )
  const stableActiveGroupMembers = React.useMemo(() => {
    const next = activeGroup?.members ?? []
    const stable = stabilizeBotGroupMembers(stableMembersRef.current, next)
    stableMembersRef.current = stable
    return stable
  }, [activeGroup?.members])
  const feedOwnedByActiveGroup = Boolean(activeGroup && loadedGroupId === activeGroup.id)
  const visibleMessages = React.useMemo(
    () => (feedOwnedByActiveGroup ? messages : []),
    [feedOwnedByActiveGroup, messages]
  )
  const visibleLiveActivities = React.useMemo(
    () => (feedOwnedByActiveGroup ? liveActivities : []),
    [feedOwnedByActiveGroup, liveActivities]
  )
  const orderedVisibleStreams = React.useMemo(
    () => (feedOwnedByActiveGroup ? getOrderedVisibleLiveStreams(liveStreamsByTurnId) : []),
    [feedOwnedByActiveGroup, liveStreamsByTurnId]
  )
  const streamingTurnIds = React.useMemo(() => {
    const ids = new Set<string>()
    for (const item of orderedVisibleStreams) ids.add(item.turnId)
    return ids
  }, [orderedVisibleStreams])
  const liveActivityByTurnId = React.useMemo(() => {
    const map = new Map<string, BotGroupLiveActivity>()
    for (const act of visibleLiveActivities) {
      if (act.turnId) map.set(act.turnId, act)
    }
    return map
  }, [visibleLiveActivities])
  const handleQuoteMessageForRow = React.useCallback((q: MessageQuoteRef) => {
    const groupId = selectedGroupIdRef.current
    if (!groupId) return
    setQuoteDrafts((prev) => setQuoteDraftForTarget(prev, "botgroup", groupId, q))
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus()
    })
  }, [])
  const jumpIdRef = React.useRef(0)
  const [pendingJumpTarget, setPendingJumpTarget] = React.useState<MessageJumpTarget | null>(null)
  const handleJumpToMessage = React.useCallback((seq: number, fallbackSeq?: number) => {
    const groupId = selectedGroupIdRef.current
    if (groupId) {
      setPendingJumpTarget({
        id: ++jumpIdRef.current,
        groupId,
        seq,
        ...(fallbackSeq !== undefined ? { fallbackSeq } : {}),
      })
    }
  }, [])
  React.useEffect(() => {
    if (!pendingSelectGroup || !active) return
    setSelectedGroupId(pendingSelectGroup.groupId)
    setMobileShowDetail(true)
    if (
      typeof pendingSelectGroup.targetSeq === "number" &&
      Number.isFinite(pendingSelectGroup.targetSeq) &&
      pendingSelectGroup.targetSeq > 0
    ) {
      setPendingJumpTarget({
        id: ++jumpIdRef.current,
        groupId: pendingSelectGroup.groupId,
        seq: pendingSelectGroup.targetSeq,
        ...(typeof pendingSelectGroup.targetFallbackSeq === "number" &&
        Number.isFinite(pendingSelectGroup.targetFallbackSeq) &&
        pendingSelectGroup.targetFallbackSeq > 0
          ? { fallbackSeq: pendingSelectGroup.targetFallbackSeq }
          : {}),
      })
    }
    if (pendingSelectGroup.missingSkills.length > 0) {
      setMissingSkillsByGroup((prev) => ({
        ...prev,
        [pendingSelectGroup.groupId]: pendingSelectGroup.missingSkills,
      }))
    }
    onConsumePendingSelectGroup?.()
  }, [active, pendingSelectGroup, onConsumePendingSelectGroup])

  React.useEffect(() => {
    if (!active || !selectedGroupId) return
    const matched = groups.find((g) => g.id === selectedGroupId)
    recordRecentChatTarget({ kind: "botgroup", id: selectedGroupId, title: matched?.name || selectedGroupId })
  }, [active, selectedGroupId, groups])

  usePendingChatQuote(["botgroup"], active, (quote) => {
    const targetId = quote.targetId
    if (!targetId) return
    setMobileShowDetail(true)
    if (targetId === selectedGroupId) {
      setDraft((prev) => appendQuotedPath(prev, quote.text))
    } else {
      // 跨群引用直接写入目标群草稿缓存，避免切换 useLayoutEffect 把引用串写回原群并清空目标群
      const prevTarget = groupDrafts.current.get(targetId)
      groupDrafts.current.set(targetId, {
        text: appendQuotedPath(prevTarget?.text ?? "", quote.text),
        files: prevTarget?.files ?? [],
        ...(prevTarget?.replyTarget ? { replyTarget: prevTarget.replyTarget } : {}),
      })
      setSelectedGroupId(targetId)
    }
    window.setTimeout(() => textareaRef.current?.focus(), 60)
  })

  const hasEnabledProvider = React.useMemo(
    () => modelCatalog.some((p) => p.enabled),
    [modelCatalog]
  )
  const { displayName: accountDisplayName } = useAccountProfile()
  const botGroupGitApi = React.useMemo(
    () => (activeGroup?.id ? createBotGroupGitApi(activeGroup.id) : undefined),
    [activeGroup?.id]
  )
  React.useEffect(() => {
    const keepRightDrawer =
      typeof window !== "undefined" &&
      shouldKeepBotGroupRightDrawerOnSwitch(window.innerWidth)
    if (!keepRightDrawer) {
      setGitSheetOpen(false)
    }
    setGitInitialSelection(null)
    pendingGitSelectionRef.current = null
  }, [activeGroup?.id])
  const { plugins: userPlugins } = usePluginFileViewers()
  const pluginHost = usePluginHost()
  const userPluginsRef = React.useRef(userPlugins)
  React.useEffect(() => {
    userPluginsRef.current = userPlugins
  }, [userPlugins])
  const [pluginViewerModal, setPluginViewerModal] = React.useState<{
    source: FileViewerSource
    viewerKey?: string
    mode: ViewerSurfaceMode
  } | null>(null)
  const activeMembersRef = React.useRef(activeGroup?.members ?? [])
  activeMembersRef.current = activeGroup?.members ?? []
  const activeGroupMentionMatcher = React.useMemo(
    () => buildBotGroupMentionMatcher(activeGroup?.members ?? []),
    [activeGroup?.members]
  )

  /** 将 Bot 对话流水中的 @ui / `@ui` / @全体成员 统一渲染为带头像与完整昵称的成员胶囊（引用稳定，兼容 React.memo）。 */
  const renderGroupMentionToken = React.useCallback((token: string, key: string) => {
    if (isAllMentionToken(token)) {
      return <BotGroupMemberMentionPill key={key} isAll />
    }
    const member = resolveGroupMemberByToken(token, activeMembersRef.current)
    if (!member) return null
    return <BotGroupMemberMentionPill key={key} member={member} fallbackLabel={token} />
  }, [])

  const loadRouteSelectorOptions = React.useCallback(async () => {
    const [, settingsResp] = await Promise.all([
      fetchProviderList().catch(() => []),
      gatewayApi.getBotGroupSettings().catch(() => null),
    ])
    setGlobalGroupSettings(settingsResp?.settings ?? null)
  }, [])

  const feedEpoch = useRequestEpoch()
  const silentFeedEpoch = useRequestEpoch()
  // 同一群只允许一个补拉，普通增量刷新不能取消它。
  const askRefreshRef = React.useRef<AbortController | null>(null)
  React.useEffect(() => () => {
    askRefreshRef.current?.abort()
    askRefreshRef.current = null
  }, [selectedGroupId])
  const olderFeedEpoch = useRequestEpoch()
  const fullFeedInFlightGroupIdRef = React.useRef<string>("")
  const pendingSilentSyncGroupIdRef = React.useRef<string>("")
  const loadGroupFeedRef = React.useRef<
    ((groupId: string, silent?: boolean) => Promise<void>) | null
  >(null)
  const latestSeqRef = React.useRef(0)
  const feedCacheRef = React.useRef<BotGroupFeedCache | null>(null)
  if (!feedCacheRef.current) {
    feedCacheRef.current = new BotGroupFeedCache()
  }
  const seenDirtyRevisionRef = React.useRef(dirtyRevision)
  const seenGroupDirtyRevisionsRef = React.useRef<Record<string, number>>({})
  const prevActiveRef = React.useRef(active)
  const [initialMaxSeq, setInitialMaxSeq] = React.useState<number | null>(null)
  const [hasMoreMessages, setHasMoreMessages] = React.useState(false)
  const [loadingOlderMessages, setLoadingOlderMessages] = React.useState(false)
  const [loadedOlderMessages, setLoadedOlderMessages] = React.useState(false)
  const [olderLoadError, setOlderLoadError] = React.useState(false)

  const activeGroupLatestSeqRef = React.useRef<number | undefined>(undefined)
  activeGroupLatestSeqRef.current = activeGroup?.stats?.latestSeq
  const onConsumeDirtyGroupRef = React.useRef(onConsumeDirtyGroup)
  onConsumeDirtyGroupRef.current = onConsumeDirtyGroup
  const inflightFileLinkRef = React.useRef<Set<string>>(new Set())
  const [deletingGroup, setDeletingGroup] = React.useState(false)
  const [mobileShowDetail, setMobileShowDetail] = React.useState(false)
  const [todoRefresh,refreshTodos]=React.useReducer((n:number)=>n+1,0)
  const [todoDrafts] = React.useState(() => new Map<string, TodoEditor>())
  const [todoOpen,setTodoOpen]=React.useState(false)
  const [todoChange,setTodoChange]=React.useState<Change>()
  const todoBadge=todoChange?.groupId===selectedGroupId?todoChange:undefined
  const publishTodo=React.useCallback((v:Change)=>{
    if(v?.groupId!==selectedGroupIdRef.current||!v.counts)return
    setTodoChange(old=>old?.groupId===v.groupId&&old.revision>v.revision?old:v)
  },[])
  const closeAllRightDrawers = React.useCallback(
    (
      except?:
        | "todo"
        | "taskBoard"
        | "files"
        | "git"
        | "sessions"
        | "schedules"
        | "editor"
        | "sideChat"
    ) => {
      if (except !== "editor") setGroupEditorMode(null)
      if (except !== "todo") setTodoOpen(false)
      if (except !== "taskBoard") setTaskBoardDrawerOpen(false)
      if (except !== "files") setFilesSheetOpen(false)
      if (except !== "git") setGitSheetOpen(false)
      if (except !== "sessions") setSessionsSheetOpen(false)
      if (except !== "schedules") setSchedulesSheetOpen(false)
      if (except !== "sideChat") setSideChatOpen(false)
    },
    []
  )
  const [sideChatOpen, setSideChatOpen] = React.useState(false)
  const [sideChatFocusSignal, setSideChatFocusSignal] = React.useState(0)
  const [sideChatTargetByGroup, setSideChatTargetByGroup] = React.useState<Record<string, string>>({})

  const sideChatBusyBotIds = React.useMemo(() => {
    const set = new Set<string>()
    for (const act of liveActivities) {
      if (act.botId) set.add(act.botId)
    }
    return set
  }, [liveActivities])

  const sideChatRecentSpeakerBotId = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i]
      if (m.senderType === "bot" && m.senderBotId) return m.senderBotId
    }
    return undefined
  }, [messages])

  const sideChatGroupMembers = React.useMemo<SideChatGroupMemberOption[]>(() => {
    if (!activeGroup) return []
    return (activeGroup.members ?? []).map((m) => ({
      botId: m.botId,
      name: m.name || m.handle || m.botId,
      handle: m.handle,
      avatar: m.avatar,
      isLead: m.isLead,
      enabled: m.available !== false,
      busy: sideChatBusyBotIds.has(m.botId),
      recentSpeaker: m.botId === sideChatRecentSpeakerBotId,
    }))
  }, [activeGroup, sideChatBusyBotIds, sideChatRecentSpeakerBotId])

  const activeSideChatTargetBotId = React.useMemo(() => {
    if (!activeGroup) return ""
    const stored = sideChatTargetByGroup[activeGroup.id]
    if (stored && sideChatGroupMembers.some((m) => m.botId === stored && m.enabled !== false)) {
      return stored
    }
    return pickDefaultGroupTargetBotId(sideChatGroupMembers) ?? ""
  }, [activeGroup, sideChatGroupMembers, sideChatTargetByGroup])

  const activeSideChatTargetMember = React.useMemo(
    () => sideChatGroupMembers.find((m) => m.botId === activeSideChatTargetBotId) ?? null,
    [sideChatGroupMembers, activeSideChatTargetBotId]
  )

  const sideChatScope = React.useMemo<SideChatScope | null>(() => {
    if (!activeGroup || !activeSideChatTargetBotId) return null
    return {
      scopeType: "botgroup",
      scopeId: activeGroup.id,
      targetBotId: activeSideChatTargetBotId,
    }
  }, [activeGroup, activeSideChatTargetBotId])

  const sideChatModelPref = useSideChatModelPreference()
  const sideChat = useSideChat({
    active: active && Boolean(activeGroup),
    open: sideChatOpen,
    scope: sideChatScope,
    modelPreference: sideChatModelPref.preference,
  })

  const openSideChatForBot = React.useCallback(
    (targetBotId?: string, opts?: { draft?: string; quote?: { kind: "group_seq"; seq: number; senderName?: string; excerpt: string } | null }) => {
      const groupId = selectedGroupIdRef.current
      if (!groupId) return
      const resolvedBotId = targetBotId || activeSideChatTargetBotId
      if (!resolvedBotId) return
      setSideChatTargetByGroup((prev) => ({ ...prev, [groupId]: resolvedBotId }))
      if (opts?.draft !== undefined || opts?.quote !== undefined) {
        sideChat.openWithDraftAndQuote({
          scope: {
            scopeType: "botgroup",
            scopeId: groupId,
            targetBotId: resolvedBotId,
          },
          draft: opts.draft,
          quote: opts.quote,
        })
      }
      setRosterOpen(false)
      closeAllRightDrawers("sideChat")
      setSideChatOpen(true)
      setSideChatFocusSignal((n) => n + 1)
    },
    [activeSideChatTargetBotId, closeAllRightDrawers, sideChat]
  )

  const toggleSideChat = React.useCallback(() => {
    if (sideChatOpen) {
      setSideChatOpen(false)
      return
    }
    if (!activeSideChatTargetBotId) return
    closeAllRightDrawers("sideChat")
    setSideChatOpen(true)
    setSideChatFocusSignal((n) => n + 1)
  }, [activeSideChatTargetBotId, closeAllRightDrawers, sideChatOpen])

  React.useEffect(() => {
    if (!active || !activeGroup) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key === "/") {
        event.preventDefault()
        toggleSideChat()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [active, activeGroup, toggleSideChat])

  const handleSideChatQuoteForRow = React.useCallback(
    (msg: BotGroupMessage) => {
      const targetBotId =
        msg.senderType === "bot" && msg.senderBotId
          ? msg.senderBotId
          : activeSideChatTargetBotId
      if (!targetBotId) return
      const excerpt = msg.content.replace(/\s+/g, " ").trim().slice(0, 240)
      if (!excerpt) return
      openSideChatForBot(targetBotId, {
        quote: {
          kind: "group_seq",
          seq: msg.seq,
          senderName: msg.senderType === "user" ? accountDisplayName || "我" : msg.senderName,
          excerpt,
        },
      })
    },
    [accountDisplayName, activeSideChatTargetBotId, openSideChatForBot]
  )

  const handleSideChatCarryOverToMainline = React.useCallback(
    (text: string) => {
      setDraft((prev) =>
        formatCarryOverDraft(prev, text, {
          scopeType: "botgroup",
          memberName: activeSideChatTargetMember?.name,
          memberHandle: activeSideChatTargetMember?.handle,
        })
      )
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus()
      })
    },
    [activeSideChatTargetMember]
  )
  function openTodos(discard=false){
    if(!discard&&isDrawerDirty){setPendingDiscardAction({type:"openTodos"});return}
    closeAllRightDrawers("todo")
    setTodoOpen(true)
    writeBotGroupRightDrawerPref("todo")
  }
  const [taskBoardDrawerOpen, setTaskBoardDrawerOpen] = React.useState(false)
  const [taskBoardRefreshSignal, setTaskBoardRefreshSignal] = React.useState(0)
  const callbackTasks = useGroupCallbackTasks(active ? activeGroup?.id : undefined, taskBoardRefreshSignal)
  const onTaskBoardBadgeSyncRef = React.useRef(onTaskBoardBadgeSync)
  onTaskBoardBadgeSyncRef.current = onTaskBoardBadgeSync
  const onPatchGroupStatsRef = React.useRef(onPatchGroupStats)
  onPatchGroupStatsRef.current = onPatchGroupStats
  const scrollVirtualMessageToKeyRef = React.useRef<(key: string) => boolean>(() => false)

  const triggerInteractionFlowReceiving = React.useCallback(() => {
    setInteractionFlowReceiving(true)
    if (interactionFlowReceivingTimerRef.current !== null) {
      window.clearTimeout(interactionFlowReceivingTimerRef.current)
    }
    interactionFlowReceivingTimerRef.current = window.setTimeout(() => {
      setInteractionFlowReceiving(false)
      interactionFlowReceivingTimerRef.current = null
    }, 420)
  }, [])

  const isDrawerDirty = React.useMemo(
    () => groupEditorMode !== null && !isBotGroupDraftEqual(drawerDraft, drawerBaseline),
    [groupEditorMode, drawerDraft, drawerBaseline]
  )
  // 提交阶段同步，避免后台刷新覆盖刚编辑的草稿
  const isDrawerDirtyRef = React.useRef(isDrawerDirty)
  const activeGroupRef = React.useRef(activeGroup)
  React.useLayoutEffect(() => {
    isDrawerDirtyRef.current = isDrawerDirty
    activeGroupRef.current = activeGroup
  })
  const activeGroupConfigKey = getBotGroupDraftSyncKey(activeGroup)
  // 仅配置变化时更新抽屉快照，统计刷新不重置草稿。
  const [drawerSnapshot, setDrawerSnapshot] = React.useState({ key: activeGroupConfigKey, group: activeGroup })
  if (drawerSnapshot.key !== activeGroupConfigKey) {
    setDrawerSnapshot({ key: activeGroupConfigKey, group: activeGroup })
  }
  const drawerActiveGroup = drawerSnapshot.group
  const lastDrawerSyncedRef = React.useRef({ groupId: "", key: "" })

  React.useEffect(() => {
    const currentGroup = activeGroupRef.current
    if (groupEditorMode !== "edit" || !currentGroup || !activeGroupConfigKey) {
      lastDrawerSyncedRef.current = { groupId: "", key: "" }
      return
    }
    const shouldSync = shouldSyncEditDrawerDraft({
      mode: groupEditorMode,
      groupId: currentGroup.id,
      groupSyncKey: activeGroupConfigKey,
      lastSyncedGroupId: lastDrawerSyncedRef.current.groupId,
      lastSyncedKey: lastDrawerSyncedRef.current.key,
      isDirty: isDrawerDirtyRef.current,
    })
    if (!shouldSync) return
    const nextDraft = buildBotGroupDraftFromGroup(currentGroup, allBots, modelCatalog)
    lastDrawerSyncedRef.current = {
      groupId: currentGroup.id,
      key: activeGroupConfigKey,
    }
    setDrawerDraft(nextDraft)
    setDrawerBaseline(nextDraft)
  }, [groupEditorMode, activeGroupConfigKey, allBots, modelCatalog])

  React.useEffect(() => {
    if (groupEditorMode === "edit" && !activeGroup) {
      setGroupEditorMode(null)
      setPendingDiscardAction(null)
    }
  }, [groupEditorMode, activeGroup])

  /** 比较群实时动态列表是否等价，避免保底轮询和 SSE 空数组重复 setState 引起整页重渲染。 */
  const isLiveActivitiesEqual = React.useCallback(
    (prev: BotGroupLiveActivity[], next: BotGroupLiveActivity[]) => {
      if (prev === next) return true
      if (prev.length !== next.length) return false
      if (prev.length === 0) return true
      for (let i = 0; i < prev.length; i += 1) {
        const a = prev[i]
        const b = next[i]
        const aLastStep = a.steps?.[a.steps.length - 1]
        const bLastStep = b.steps?.[b.steps.length - 1]
        const aSeqs = a.sourceMessageSeqs ?? []
        const bSeqs = b.sourceMessageSeqs ?? []
        const sameSeqs =
          aSeqs.length === bSeqs.length && aSeqs.every((seq, idx) => seq === bSeqs[idx])
        if (
          a.botId !== b.botId ||
          a.status !== b.status ||
          a.queuedCount !== b.queuedCount ||
          a.label !== b.label ||
          a.updatedAt !== b.updatedAt ||
          a.sessionId !== b.sessionId ||
          a.turnId !== b.turnId ||
          a.startedAt !== b.startedAt ||
          !sameSeqs ||
          (a.reasoning?.length ?? 0) !== (b.reasoning?.length ?? 0) ||
          a.preview !== b.preview ||
          (a.steps?.length ?? 0) !== (b.steps?.length ?? 0) ||
          aLastStep?.title !== bLastStep?.title ||
          aLastStep?.status !== bLastStep?.status ||
          !arePlanSnapshotsEqual(a.plan, b.plan)
        ) {
          return false
        }
      }
      return true
    },
    []
  )

  const hasWaitingGroupApproval = React.useMemo(
    () =>
      liveActivities.some(
        (act) =>
          act.status === "waiting_approval" ||
          act.status === "waiting_input" ||
          act.pendingInput?.status === "pending"
      ),
    [liveActivities]
  )

  React.useEffect(() => {
    dispatchGroupPlan({
      type: "sync",
      activities: liveActivities,
      hasWaitingApproval: hasWaitingGroupApproval,
    })
  }, [liveActivities, hasWaitingGroupApproval])

  const activeGroupIdRef = React.useRef("")
  React.useEffect(() => {
    activeGroupIdRef.current = activeGroup?.id ?? ""
  }, [activeGroup?.id])

  const lastListRefreshAtRef = React.useRef(0)
  const triggerSilentGroupsRefresh = React.useCallback(
    (force = false) => {
      const now = Date.now()
      if (!force && now - lastListRefreshAtRef.current < 1500) return
      lastListRefreshAtRef.current = now
      void onRefreshGroups({ silent: true })
    },
    [onRefreshGroups]
  )

  /** 打开专注宽屏 HTML 视觉稿沙箱画布（由链接解析结果或入口卡直接拉起）。 */
  const openGroupHtmlPreview = React.useCallback(
    async (source: FileViewerSource) => {
      const req = htmlPreviewEpoch.begin()
      setHtmlPreview({
        open: true,
        fileName: source.fileName,
        pathLabel: source.displayPath || source.fileName,
        content: null,
        assets: null,
        partial: false,
        loading: true,
        error: "",
        source: { kind: "viewerSource", source },
      })
      try {
        if (source.htmlPreviewTarget) {
          const enhanced = await loadBotGroupHtmlPreviewBundle(source.htmlPreviewTarget, req.signal)
          if (!req.isCurrent()) return
          if (enhanced.kind === "enhanced") {
            setHtmlPreview((prev) => ({
              ...prev,
              content: enhanced.bundle.html,
              assets: enhanced.bundle.assets,
              partial: enhanced.bundle.partial,
              loading: false,
              error: "",
            }))
            return
          }
        }
        const text = await source.readContent("text", req.signal)
        if (!req.isCurrent()) return
        setHtmlPreview((prev) => ({
          ...prev,
          content: text,
          assets: null,
          partial: false,
          loading: false,
          error: "",
        }))
      } catch (err) {
        if (!req.isCurrent()) return
        setHtmlPreview((prev) => ({
          ...prev,
          loading: false,
          error: err instanceof Error ? err.message : "读取视觉稿内容失败，请下载后本地查看",
        }))
      }
    },
    [htmlPreviewEpoch]
  )

  /** 预览群附件中的单文件 HTML 视觉稿。 */
  const handlePreviewHtmlAttachment = React.useCallback(
    (groupId: string, attachment: BotGroupAttachment) => {
      const req = htmlPreviewEpoch.begin()
      setHtmlPreview({
        open: true,
        fileName: attachment.originalName,
        pathLabel: attachment.relativePath || attachment.originalName,
        content: null,
        assets: null,
        partial: false,
        loading: true,
        error: "",
        source: { kind: "attachment", groupId, attachment },
      })
      void (async () => {
        try {
          const blob = await gatewayApi.downloadBotGroupAttachment(groupId, attachment.id)
          if (!req.isCurrent()) return
          const text = await blob.text()
          if (!req.isCurrent()) return
          setHtmlPreview((prev) => ({
            ...prev,
            content: text,
            loading: false,
            error: "",
          }))
        } catch (err) {
          if (!req.isCurrent()) return
          setHtmlPreview((prev) => ({
            ...prev,
            loading: false,
            error: err instanceof Error ? err.message : "读取视觉稿附件失败，请下载后本地查看",
          }))
        }
      })()
    },
    [htmlPreviewEpoch]
  )

  /** 从视觉稿入口卡快捷下载链接对应的本地文件。 */
  const handleDownloadHtmlLink = React.useCallback((href: string, label: string) => {
    const groupId = activeGroupIdRef.current
    if (!groupId) return
    const dedupKey = `dl:${groupId}:${href}`
    if (inflightFileLinkRef.current.has(dedupKey)) return
    inflightFileLinkRef.current.add(dedupKey)
    void (async () => {
      try {
        const { source } = await createBotGroupFileLink(groupId, href, label).resolve()
        await source.downloadOriginal()
        toast.add({
          title: `已开始下载「${source.fileName}」`,
          type: "success",
        })
      } catch (err) {
        if (isAbortError(err)) return
        toast.add({
          title: `无法下载「${label || "文件"}」`,
          description: err instanceof Error ? err.message : "请确认该文件仍位于当前群目录内",
          type: "error",
        })
      } finally {
        inflightFileLinkRef.current.delete(dedupKey)
      }
    })()
  }, [])

  /** 预览弹窗内点击「去群里点评」：关闭画布、保持原滚动位并聚焦输入框预填文件名引用。 */
  const handleCommentHtmlInGroup = React.useCallback((fileName: string) => {
    htmlPreviewEpoch.cancel()
    setHtmlPreview((prev) => ({ ...prev, open: false, loading: false }))
    const refToken = `\`${fileName}\``
    setDraft((prev) => {
      const trimmed = prev.trim()
      if (!trimmed) return `关于 ${refToken}：`
      if (prev.includes(fileName)) return prev
      const sep = prev.endsWith(" ") || prev.endsWith("\n") ? "" : " "
      return `${prev}${sep}${refToken} `
    })
    // 避开 Base UI Dialog 退出时自动焦点恢复窗口，稳稳落焦到群输入框末尾
    window.setTimeout(() => {
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus({ preventScroll: true })
        const len = el.value.length
        el.setSelectionRange(len, len)
      })
    }, 130)
  }, [htmlPreviewEpoch])

  /** 下载当前弹窗正在预览的视觉稿。 */
  const handleDownloadActiveHtml = React.useCallback(() => {
    const source = htmlPreview.source
    if (!source || htmlDownloading) return
    setHtmlDownloading(true)
    void (async () => {
      try {
        if (source.kind === "viewerSource") {
          await source.source.downloadOriginal()
        } else {
          await triggerBotAttachmentDownload(
            source.groupId,
            source.attachment,
            gatewayApi.downloadBotGroupAttachment
          )
        }
        toast.add({
          title: `已开始下载「${htmlPreview.fileName}」`,
          type: "success",
        })
      } catch (err) {
        toast.add({
          title: "下载视觉稿失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          type: "error",
        })
      } finally {
        setHtmlDownloading(false)
      }
    })()
  }, [htmlPreview.source, htmlPreview.fileName, htmlDownloading])

  const locateGroupFile = React.useCallback((groupId: string, file: OwnedBotGroupFile) => {
    if (activeGroupIdRef.current !== groupId) return
    const target: BotGroupSelectedFileTarget = {
      scope: file.scope,
      path: file.relativePath,
      displayName: file.displayName,
      previewKind: file.previewKind,
      size: file.size,
      modifiedAt: file.modifiedAt,
      entryType: file.entryType,
    }
    setPluginViewerModal(null)
    if (isDrawerDirtyRef.current) {
      pendingFileTargetRef.current = target
      setPendingDiscardAction({ type: "openFiles" })
      return
    }
    setPendingDiscardAction(null)
    setFilesInitialTarget(target)
    closeAllRightDrawers("files")
    setFilesSheetOpen(true)
    writeBotGroupRightDrawerPref("files")
  }, [closeAllRightDrawers])

  const createGroupHrefSource = React.useCallback((groupId: string, href: string, label: string, context?: FileLinkContext) =>
    createBotGroupFileLink(groupId, href, label, locateGroupFile, context?.messageSeq), [locateGroupFile])

  const openAttachmentViewer = React.useCallback((source: FileViewerSource, action: FileOpenActionRequest) => {
    setPluginViewerModal({
      source: { ...source, allowWorkspaceWriteback: false },
      viewerKey: action.kind === "viewer" ? action.match.key : undefined,
      mode: action.kind === "viewer" ? "canvas" : "source",
    })
  }, [])

  const openResolvedGroupFile = React.useCallback<OpenResolvedGroupFile>(
    async (link, { file, source }, action) => {
      const current = () => activeGroupIdRef.current === link.groupId
      if (!current()) return
      const dirRoute = classifyResolvedDirectoryTarget(file)
      if (dirRoute) {
        if (dirRoute.route === "local-files") {
          requestNavigateToLocalFiles({
            rootPath: dirRoute.rootPath,
            relativePath: dirRoute.relativePath,
            displayName: dirRoute.displayName,
            returnHash: window.location.hash || "#botgroups",
            returnLabel: "返回协作群",
          })
          return
        }
        const scope =
          dirRoute.scope === "deliverables" || dirRoute.scope === "attachments"
            ? dirRoute.scope
            : "workspace"
        locateGroupFile(link.groupId, {
          scope,
          relativePath: dirRoute.relativePath,
          displayName: dirRoute.displayName,
          size: 0,
          modifiedAt: file.modifiedAt,
          previewKind: "binary",
          mimeType: "inode/directory",
          readonly: false,
          entryType: "directory",
        })
        return
      }
      const fileName = source.fileName
      const matched = matchFileViewers(fileName, userPluginsRef.current)
      const desktop = Boolean(source.resolveDesktopTarget && canOpenFileWithSystemApp(fileName))
      const local = !action && !desktop && canOpenGroupFileLocally(source)
      const localPreferred = local && getDefaultViewerPreference(matched.matchedExtension) === DESKTOP_SYSTEM_APP
      if (localPreferred && await tryLocalFileOpen(source, current)) return
      if (!current()) return
      const preferred = action ?? resolveGroupFileAction(source, matched.enabledMatches, file.previewKind === "text", desktop)
      if (preferred?.kind === "desktop" && source.resolveDesktopTarget) {
        await openFileInDesktop("default", source.resolveDesktopTarget)
        return
      }
      if (preferred?.kind === "html") {
        void openGroupHtmlPreview(source)
        return
      }
      const fallback = resolveGroupFileFallbackAction(file, !action && desktop, local && !localPreferred)
      if (preferred || fallback === "source") {
        setPluginViewerModal({
          source,
          viewerKey: preferred?.kind === "viewer" ? preferred.match.key : undefined,
          mode: preferred?.kind === "viewer" ? "canvas" : "source",
        })
        return
      }
      if (fallback === "desktop" && source.resolveDesktopTarget) {
        await openFileInDesktop("default", source.resolveDesktopTarget)
        return
      }
      if (fallback !== "locate") {
        if (fallback === "local" && await tryLocalFileOpen(source, current)) return
        if (!current()) return
        await source.downloadOriginal()
        if (!current()) return
        toast.add({ title: `已开始下载「${fileName}」`, type: "success" })
        return
      }
      source.onLocateInSheet?.()
    },
    [openGroupHtmlPreview]
  )
  const { openGroupFile, accessDialog } = useBotGroupFileAccess(
    active ? activeGroup?.id : undefined,
    openResolvedGroupFile
  )

  const renderGroupFileLink = React.useCallback(
    ({ href, label, button, context }: { context?: FileLinkContext; href: string; label: string; button: React.ReactElement }) => {
      const groupId = activeGroupIdRef.current
      if (!groupId) return button
      const source = createGroupHrefSource(groupId, href, label, context)
      return <FileContextMenu inline source={source} onOpen={(action) => openGroupFile(source, action)}>{button}</FileContextMenu>
    },
    [createGroupHrefSource, openGroupFile]
  )

  /** 保持 Markdown 的点击回调引用稳定，群文件定位在动作触发后执行。 */
  const handleOpenGroupFileLink = React.useCallback((href: string, label: string, context?: FileLinkContext) => {
    const groupId = activeGroupIdRef.current
    if (groupId) openGroupFile(createGroupHrefSource(groupId, href, label, context))
  }, [createGroupHrefSource, openGroupFile])

  const setHostWorkspaceContext = pluginHost?.setWorkspaceContext
  React.useEffect(() => {
    if (!active || !setHostWorkspaceContext) return
    setHostWorkspaceContext((prev) => ({
      ...prev,
      activeView: "botgroups",
      botGroupId: activeGroup?.id || undefined,
      workspaceId: activeGroup?.workspacePath || undefined,
      onOpenFile: (relPath) => handleOpenGroupFileLink(relPath, relPath),
    }))
  }, [active, activeGroup?.id, activeGroup?.workspacePath, setHostWorkspaceContext, handleOpenGroupFileLink])

  const scrollLatestRef = React.useRef<() => void>(() => {})
  const historyFeed = useBotGroupHistory({
    groupId: selectedGroupId, latest: latestSeqRef, rows: messagesRef,
    older: olderFeedEpoch, silent: silentFeedEpoch, merge: mergeBotGroupMessages,
    setRows: setMessages, setMore: setHasMoreMessages,
    resetOlder: () => { setLoadingOlderMessages(false); setOlderLoadError(false) },
    sync: () => void loadGroupFeedRef.current?.(selectedGroupId, true),
    suspend: () => suspendAutoScrollForJump(350),
  })
  const { mode: feedMode, reset: resetHistory, setUnread } = historyFeed
  const loadGroupFeed = React.useCallback(
    async (groupId: string, silent = false) => {
      if (!groupId || selectedGroupIdRef.current !== groupId) return

      // 全量拉取进行中时禁止 silent 增量 abort 全量请求，记录待补拉标记并在全量完成后补拉一次。
      if (silent && fullFeedInFlightGroupIdRef.current === groupId) {
        pendingSilentSyncGroupIdRef.current = groupId
        return
      }

      if (!silent) {
        silentFeedEpoch.cancel()
        fullFeedInFlightGroupIdRef.current = groupId
        pendingSilentSyncGroupIdRef.current = ""
        setLoadingFeed(true)
      }

      const req = silent ? silentFeedEpoch.begin() : feedEpoch.begin()
      try {
        const useIncremental = silent && latestSeqRef.current > 0
        const resp = await gatewayApi.getBotGroupTimeline(
          groupId,
          useIncremental
            ? { afterSeq: latestSeqRef.current, limit: 80, signal: req.signal }
            : { limit: BOTGROUP_FEED_PAGE_LIMIT, signal: req.signal }
        )
        if (!req.isCurrent() || selectedGroupIdRef.current !== groupId) return
        if (resp.group?.id && resp.group.id !== groupId) return
        if (silent && fullFeedInFlightGroupIdRef.current === groupId) return

        const incoming = Array.isArray(resp.messages) ? resp.messages : []
        const tailSeq = incoming[incoming.length - 1]?.seq ?? 0
        const nextLatest = Math.max(resp.latestSeq ?? 0, tailSeq)
        const snapshot = resp.group?.stats
        if (Array.isArray(snapshot?.pendingAsks) && nextLatest >= latestSeqRef.current) {
          onPatchGroupStatsRef.current?.(groupId, {
            latestSeq: nextLatest,
            pendingAsk: snapshot.pendingAsk ?? snapshot.pendingAsks.length > 0,
            pendingAskCount: snapshot.pendingAskCount ?? snapshot.pendingAsks.length,
            pendingAskQuestion: snapshot.pendingAskQuestion,
            pendingAsks: snapshot.pendingAsks,
          })
        }
        const nextLive = Array.isArray(resp.liveActivities) ? resp.liveActivities : []
        setLiveActivities((prev) => (isLiveActivitiesEqual(prev, nextLive) ? prev : nextLive))
        if (nextLive.length > 0) {
          setResumedPauseSuccess(false)
        }
        if (resp.group?.stats) {
          const nextPause = resp.group.stats.pauseState ?? null
          setPauseState(nextPause)
          if (!nextPause) {
            setResumePauseError("")
            setResumedPauseSuccess(false)
          }
        } else if (nextLive.length > 0) {
          setPauseState(null)
        }
        setLoadedGroupId((prev) => (prev === groupId ? prev : groupId))
        setFeedError((prev) => (prev?.groupId === groupId ? null : prev))
        setFeedSyncedAtByGroup((prev) => ({ ...prev, [groupId]: Date.now() }))
        if (silent && feedMode.current === "detached") {
          const count = nextLatest - latestSeqRef.current
          if (count > 0) {
            latestSeqRef.current = nextLatest
            setUnread(prev => prev + count)
            feedCacheRef.current?.markDirty(groupId)
          }
          return
        }
        const settleIncoming = (items: BotGroupMessage[]) => {
          if (items.length === 0) return
          const newlySettledTurns = settleIncomingLiveTurns(
            items,
            liveStreamsByTurnIdRef.current,
            settledTurnIdsRef.current,
            streamSettledSeqsRef.current
          )
          if (newlySettledTurns.length > 0) {
            setLiveStreamsByTurnId((prev) => {
              let changed = false
              const next = { ...prev }
              for (const turnId of newlySettledTurns) {
                if (next[turnId]) {
                  delete next[turnId]
                  changed = true
                }
              }
              return changed ? next : prev
            })
          }
        }
        if (!silent) {
          if (feedMode.current === "detached") {
            resetHistory()
            scrollLatestRef.current()
          }
          settleIncoming(incoming)
          latestSeqRef.current = nextLatest
          setInitialMaxSeq(nextLatest)
          setMessages(incoming)
          setHasMoreMessages(Boolean(resp.hasMoreOlder ?? resp.hasMore))
          setLoadedOlderMessages(false)
          setOlderLoadError(false)
        } else {
          // afterSeq 限量返回时只推进到已收到的末条，避免跨过未读页。
          if (tailSeq > latestSeqRef.current) {
            latestSeqRef.current = tailSeq
            if (resp.hasMoreNewer) pendingSilentSyncGroupIdRef.current = groupId
          }
          if (incoming.length > 0) {
            settleIncoming(incoming)
            setMessages((prev) => mergeBotGroupMessages(prev, incoming))
          }
          if (!useIncremental && resp.hasMore !== undefined) {
            // 静默刷新最新页不能覆盖定位历史消息后得到的最早分页边界。
            const oldest = messagesRef.current[0]?.seq
            setHasMoreMessages((prev) => resolveHasMoreAfterAroundSeq(oldest, incoming, resp.hasMore, prev))
          }
          // 轮询 / E2EE 模式下无 SSE ask_updated：若服务端 pendingAsks 已收敛本地挂起卡，补拉一次最新页同步单卡状态。
          if (useIncremental && Array.isArray(resp.group?.stats?.pendingAsks)) {
            const serverPendingAsks = resp.group.stats.pendingAsks
            if (serverPendingAsks.length < 20) {
              const serverPendingSeqs = new Set(serverPendingAsks.map((a) => a.seq))
              const mergedPreview = mergeBotGroupMessages(messagesRef.current, incoming)
              let maxUserSeq = 0
              for (let i = mergedPreview.length - 1; i >= 0; i -= 1) {
                if (mergedPreview[i]?.senderType === "user") {
                  maxUserSeq = mergedPreview[i]!.seq
                  break
                }
              }
              const staleAsk = mergedPreview.slice().reverse().find(
                (m) =>
                  m.senderType !== "user" &&
                  m.meta?.askUserStatus === "pending" &&
                  m.seq <= nextLatest &&
                  m.meta?.askUser === true &&
                  resolveBotGroupAskCardState({
                    msg: m,
                    messages: mergedPreview,
                    lastUserMessageSeq: maxUserSeq,
                  }).status === "pending" &&
                  !serverPendingSeqs.has(m.seq)
              )
              if (staleAsk && !askRefreshRef.current) {
                const controller = new AbortController()
                askRefreshRef.current = controller
                void gatewayApi
                  .getBotGroupTimeline(groupId, {
                    beforeSeq: staleAsk.seq + 1,
                    limit: BOTGROUP_FEED_PAGE_LIMIT,
                    signal: controller.signal,
                  })
                  .then((page) => {
                    if (controller.signal.aborted || feedMode.current !== "live" || selectedGroupIdRef.current !== groupId) return
                    // 只接受已收敛卡片，避免慢回包覆盖较新的 SSE 状态。
                    const settled = new Map(page.messages.filter((m) =>
                      m.meta?.askUserStatus === "resolved" || m.meta?.askUserStatus === "dismissed"
                    ).map((m) => [m.seq, m]))
                    if (!settled.size) return
                    setMessages((prev) => prev.map((m) =>
                      m.meta?.askUserStatus === "pending" ? settled.get(m.seq) ?? m : m
                    ))
                  })
                  .catch(() => {
                    // 下次增量刷新重试。
                  })
                  .finally(() => {
                    if (askRefreshRef.current === controller) askRefreshRef.current = null
                  })
              }
            }
          }
        }
      } catch (err) {
        if (isAbortError(err) || !req.isCurrent()) return
        if (selectedGroupIdRef.current !== groupId) return
        const msg = err instanceof Error ? err.message : "请稍后重试"
        setFeedError({ groupId, message: msg, error: err })
      } finally {
        if (silent && req.isCurrent() && pendingSilentSyncGroupIdRef.current === groupId) {
          pendingSilentSyncGroupIdRef.current = ""
          void loadGroupFeedRef.current?.(groupId, true)
        }
        if (!silent && req.isCurrent()) {
          if (fullFeedInFlightGroupIdRef.current === groupId) {
            fullFeedInFlightGroupIdRef.current = ""
          }
          setLoadingFeed(false)
          if (
            selectedGroupIdRef.current === groupId &&
            pendingSilentSyncGroupIdRef.current === groupId
          ) {
            pendingSilentSyncGroupIdRef.current = ""
            void loadGroupFeedRef.current?.(groupId, true)
          }
        }
      }
    },
    [feedEpoch, silentFeedEpoch, isLiveActivitiesEqual, feedMode, resetHistory, setUnread]
  )
  loadGroupFeedRef.current = loadGroupFeed

  const syncOrMarkDirtyGroup = React.useCallback(
    (groupId: string) => {
      if (!groupId) return
      if (selectedGroupIdRef.current === groupId) {
        void loadGroupFeed(groupId, true)
      } else {
        feedCacheRef.current?.markDirty(groupId)
      }
    },
    [loadGroupFeed]
  )

  const capturePrependAnchorRef = React.useRef<() => void>(() => {})

  const oldestMessageSeq = messages[0]?.seq

  const handleLoadOlderMessages = React.useCallback(async () => {
    const targetGroupId = selectedGroupId
    if (fullFeedInFlightGroupIdRef.current || !targetGroupId || !hasMoreMessages || !oldestMessageSeq || loadingOlderMessages) return
    const req = olderFeedEpoch.begin()
    setLoadingOlderMessages(true)
    setOlderLoadError(false)
    try {
      const resp = await gatewayApi.getBotGroupTimeline(targetGroupId, {
        beforeSeq: oldestMessageSeq,
        limit: BOTGROUP_FEED_PAGE_LIMIT,
        signal: req.signal,
      })
      if (!req.isCurrent() || selectedGroupIdRef.current !== targetGroupId) return
      if (resp.group?.id && resp.group.id !== targetGroupId) return
      const older = Array.isArray(resp.messages) ? resp.messages : []
      if (older.length > 0) {
        capturePrependAnchorRef.current()
        setMessages((prev) => mergeBotGroupMessages(older, prev))
      }
      setHasMoreMessages(Boolean(resp.hasMoreOlder ?? resp.hasMore) && older.length > 0)
      setLoadedOlderMessages(true)
    } catch (err) {
      if (isAbortError(err) || !req.isCurrent()) return
      if (selectedGroupIdRef.current !== targetGroupId) return
      setOlderLoadError(true)
      toast.add({
        title: "加载更早群消息失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      if (req.isCurrent()) setLoadingOlderMessages(false)
    }
  }, [selectedGroupId, oldestMessageSeq, hasMoreMessages, loadingOlderMessages, olderFeedEpoch])

  const lastGroupMsg = messages.length > 0 ? messages[messages.length - 1] : undefined
  const activeStreamChars = orderedVisibleStreams.reduce((sum, s) => sum + s.text.length, 0)
  const activeStreamTurnIds = React.useMemo(
    () => orderedVisibleStreams.map((s) => s.turnId),
    [orderedVisibleStreams]
  )
  const groupTailSignature = `${lastGroupMsg?.seq ?? 0}:${lastGroupMsg?.content.length ?? 0}:${visibleLiveActivities.length}:${orderedVisibleStreams.length}:${activeStreamChars}`

  const {
    viewportRef: feedViewportRef,
    setViewportRef: setFeedViewportRef,
    viewportNode: feedViewportNode,
    olderSentinelRef: feedOlderSentinelRef,
    capturePrependAnchor,
    requestScrollToBottom,
    suspendAutoScrollForJump,
  } = useTailMessageScroller({
    scopeKey: selectedGroupId,
    active,
    itemCount: messages.length,
    firstItemKey: messages[0] ? String(messages[0].seq) : "",
    lastItemKey: lastGroupMsg ? String(lastGroupMsg.seq) : "",
    tailSignature: groupTailSignature,
    nearBottomThreshold: 48,
    detachedHistory: historyFeed.detached,
    activeStreamTurnIds,
    smoothStreamFollow: true,
    suppressInitialBottom: active && pendingJumpTarget?.groupId === selectedGroupId,
    loadingInitial: loadingFeed || loadedGroupId !== selectedGroupId,
    hasMore: hasMoreMessages,
    loadingOlder: loadingOlderMessages,
    olderError: olderLoadError,
    onLoadOlder: () => {
      void handleLoadOlderMessages()
    },
  })

  React.useEffect(() => {
    capturePrependAnchorRef.current = capturePrependAnchor
  }, [capturePrependAnchor])

  const visibleMessageKeys = React.useMemo(
    () => visibleMessages.map((m) => String(m.seq)),
    [visibleMessages]
  )
  const {
    virtualized: virtualizedMessages,
    startIndex: virtualMsgStart,
    endIndex: virtualMsgEnd,
    topSpacerPx: virtualMsgTopSpacerPx,
    bottomSpacerPx: virtualMsgBottomSpacerPx,
    getMeasureRef: getMessageMeasureRef,
    scrollToItemKey: scrollVirtualMessageToKey,
    alignViewportScrollTop,
    clearPinnedKey,
  } = useVirtualMessageWindow({
    scopeKey: selectedGroupId,
    itemKeys: visibleMessageKeys,
    viewportRef: feedViewportRef,
    viewportElement: feedViewportNode,
    gapPx: 20,
    pinTail: true,
  })
  scrollVirtualMessageToKeyRef.current = scrollVirtualMessageToKey
  const highlightedMsgSeq = useBotGroupMessageJump({
    target: pendingJumpTarget,
    active,
    selectedGroupId,
    loadedGroupId,
    loadingFeed,
    viewportRef: feedViewportRef,
    messagesRef,
    loadAround: (groupId, seq, signal) =>
      gatewayApi.getBotGroupTimeline(groupId, { aroundSeq: seq, limit: 41, signal }),
    mergePage: (incoming, more, newer, tip) => {
      askRefreshRef.current?.abort()
      historyFeed.mergePage(incoming, more, newer, tip)
      setLoadedOlderMessages(true)
    },
    mount: (key) => scrollVirtualMessageToKeyRef.current(key),
    alignViewportScrollTop,
    clearPinnedKey,
    suspendAutoScrollForJump,
    finish: (id) => setPendingJumpTarget((prev) => prev?.id === id ? null : prev),
  })

  scrollLatestRef.current = requestScrollToBottom
  const returnLatest = ({ force = false }: { force?: boolean } = {}) => {
    if (feedMode.current !== "detached" || (loadingFeed && !force)) return
    setPendingJumpTarget(null)
    historyFeed.cancelPages()
    const cached = feedCacheRef.current?.get(selectedGroupId)
    const incremental = !!cached && latestSeqRef.current - cached.latestSeq <= 80
    if (!force && !incremental) {
      void loadGroupFeed(selectedGroupId, false)
      return
    }
    // 发送回执优先于旧全量请求。先解除在途锁，再从实时快照补拉，禁止历史行写回缓存。
    if (force) {
      feedEpoch.cancel()
      fullFeedInFlightGroupIdRef.current = ""
      pendingSilentSyncGroupIdRef.current = ""
      setLoadingFeed(false)
    }
    resetHistory()
    latestSeqRef.current = cached?.latestSeq ?? 0
    setInitialMaxSeq(cached?.initialMaxSeq ?? null)
    setMessages(cached?.messages ?? [])
    setHasMoreMessages(cached?.hasMoreMessages ?? false)
    setLoadedOlderMessages(cached?.loadedOlderMessages ?? false)
    if (!cached) setLoadedGroupId("")
    requestScrollToBottom()
    void loadGroupFeed(selectedGroupId, incremental)
  }
  const returnLatestRef = React.useRef(returnLatest)
  returnLatestRef.current = returnLatest

  // 实时把已加载群的聊天流水同步进多群 LRU 缓存，切群或切走菜单时无需丢弃内存态。
  React.useEffect(() => {
    const cache = feedCacheRef.current
    if (!cache || !loadedGroupId || loadedGroupId !== selectedGroupId) return
    if (feedMode.current !== "live" || historyFeed.detached) return
    cache.set(loadedGroupId, {
      groupId: loadedGroupId,
      messages,
      liveActivities,
      latestSeq: latestSeqRef.current,
      initialMaxSeq,
      hasMoreMessages,
      loadedOlderMessages,
      updatedAtMs: Date.now(),
    })
  }, [
    loadedGroupId,
    selectedGroupId,
    messages,
    liveActivities,
    initialMaxSeq,
    hasMoreMessages,
    loadedOlderMessages, feedMode, historyFeed.detached,
  ])

  // 同步来自 App 全局 WebSocket 的 dirty 群标记（泛化更新标全部缓存，定向更新仅标对应群）。
  React.useEffect(() => {
    const cache = feedCacheRef.current
    if (!cache) return
    if (dirtyRevision !== seenDirtyRevisionRef.current) {
      seenDirtyRevisionRef.current = dirtyRevision
      cache.markAllDirty()
    }
    if (!dirtyGroupRevisions) return
    for (const [groupId, rev] of Object.entries(dirtyGroupRevisions)) {
      if ((seenGroupDirtyRevisionsRef.current[groupId] ?? 0) < rev) {
        seenGroupDirtyRevisionsRef.current[groupId] = rev
        cache.markDirty(groupId)
      }
    }
  }, [dirtyRevision, dirtyGroupRevisions])

  // 切换群组时取消旧请求并优先从多群 LRU 缓存秒恢复，必要时仅拉取 afterSeq 增量。
  React.useEffect(() => {
    olderFeedEpoch.cancel()
    setPendingOutbound([])
    setDispatchHandoff(null)
    if (dispatchTimeoutRef.current !== null) {
      window.clearTimeout(dispatchTimeoutRef.current)
      dispatchTimeoutRef.current = null
    }
    if (dispatchCatchUpRef.current !== null) {
      window.clearTimeout(dispatchCatchUpRef.current)
      dispatchCatchUpRef.current = null
    }
    setLoadingOlderMessages(false)
    setOlderLoadError(false)
    setInteractionFlowOpen(false)
    if (
      typeof window === "undefined" ||
      !shouldKeepBotGroupRightDrawerOnSwitch(window.innerWidth)
    ) {
      setSessionsSheetOpen(false)
    }
    setSessionsInitialId(null)
    dispatchGroupPlan({ type: "reset" })
    setLiveWorkCardsExpanded(false)
    setMemoryCapturesByTurnId({})
    setExpandedLiveBotId(null)
    sendingAskSeqsRef.current.clear()
    setSendingAskSeqs(new Set())
    dismissingAskSeqsRef.current.clear()
    setDismissingAskSeqs(new Set())
    setFocusedPendingAskSeq(null)
    fullFeedInFlightGroupIdRef.current = ""
    pendingSilentSyncGroupIdRef.current = ""
    settledTurnIdsRef.current.clear()
    streamSettledSeqsRef.current.clear()
    streamOrderSeqRef.current = 0
    setLiveStreamsByTurnId({})
    if (!selectedGroupId) {
      feedEpoch.cancel()
      silentFeedEpoch.cancel()
      latestSeqRef.current = 0
      setInitialMaxSeq(null)
      setMessages([])
      setLiveActivities([])
      setLoadedGroupId("")
      setHasMoreMessages(false)
      setLoadedOlderMessages(false)
      return
    }

    const cache = feedCacheRef.current
    const cached = cache?.get(selectedGroupId)
    const syncMode = resolveBotGroupReturnSyncMode({
      cached,
      isDirty: cache?.isDirty(selectedGroupId) ?? false,
      summaryLatestSeq: activeGroupLatestSeqRef.current,
      sseDisabled: shouldSkipPlaintextEventSource(),
    })

    if (cached && syncMode !== "full") {
      feedEpoch.cancel()
      silentFeedEpoch.cancel()
      latestSeqRef.current = cached.latestSeq
      setInitialMaxSeq(cached.initialMaxSeq)
      setMessages(cached.messages)
      setLiveActivities(cached.liveActivities)
      setLoadedGroupId(selectedGroupId)
      setHasMoreMessages(cached.hasMoreMessages)
      setLoadedOlderMessages(cached.loadedOlderMessages)
      setLoadingFeed(false)
      if (syncMode === "incremental") {
        cache?.consumeDirty(selectedGroupId)
        onConsumeDirtyGroupRef.current?.(selectedGroupId)
        void loadGroupFeed(selectedGroupId, true)
      }
      return
    }

    latestSeqRef.current = 0
    setInitialMaxSeq(null)
    setMessages([])
    setLiveActivities([])
    setLoadedGroupId("")
    setHasMoreMessages(false)
    setLoadedOlderMessages(false)
    cache?.consumeDirty(selectedGroupId)
    onConsumeDirtyGroupRef.current?.(selectedGroupId)
    void loadGroupFeed(selectedGroupId)
  }, [selectedGroupId, loadGroupFeed, feedEpoch, silentFeedEpoch, olderFeedEpoch])

  // 仅当前页面激活时保持 SSE 订阅与保底轮询，切走时自动释放连接；切回时按 dirty / latestSeq 增量补齐。
  React.useEffect(() => {
    const wasActive = prevActiveRef.current
    prevActiveRef.current = active
    if (!active || !selectedGroupId) return

    if (!wasActive) {
      const cache = feedCacheRef.current
      const cached = cache?.peek(selectedGroupId)
      const syncMode = resolveBotGroupReturnSyncMode({
        cached:
          cached ??
          (latestSeqRef.current > 0
            ? {
                groupId: selectedGroupId,
                messages: [],
                liveActivities: [],
                latestSeq: latestSeqRef.current,
                initialMaxSeq: null,
                hasMoreMessages: false,
                loadedOlderMessages: false,
                updatedAtMs: Date.now(),
              }
            : undefined),
        isDirty: cache?.isDirty(selectedGroupId) ?? false,
        summaryLatestSeq: activeGroupLatestSeqRef.current,
        sseDisabled: shouldSkipPlaintextEventSource(),
      })
      if (syncMode === "incremental") {
        cache?.consumeDirty(selectedGroupId)
        onConsumeDirtyGroupRef.current?.(selectedGroupId)
        void loadGroupFeed(selectedGroupId, true)
      }
    }

    let alive = true
    const currentGroupId = selectedGroupId
    const token = getStoredToken()
    let es: EventSource | null = null
    let sseHealthy = false
    let sawSseDisconnect = false
    let pollTimer: number | null = null

    const clearPollTimer = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer)
        pollTimer = null
      }
    }

    // E2EE / SSE 断连期间的自适应保底轮询：WS 连通期 60s 兜底并由 WS 增量驱动，断连期 5s，不可见即暂停
    const ensureFallbackPoll = () => {
      if (!alive || sseHealthy || pollTimer !== null) return
      const intervalMs = resolveAdaptivePollIntervalMs({
        hidden: typeof document !== "undefined" ? document.hidden : false,
        wsConnected: consoleRealtime.getStatus() === "connected",
        connectedMs: E2EE_FEED_WS_CONNECTED_POLL_MS,
        disconnectedMs: E2EE_FEED_DISCONNECTED_POLL_MS,
      })
      if (intervalMs === null) return
      pollTimer = window.setInterval(() => {
        if (!alive || sseHealthy || document.hidden) {
          clearPollTimer()
          return
        }
        void loadGroupFeed(currentGroupId, true)
      }, intervalMs)
    }
    const resetFallbackPoll = () => {
      clearPollTimer()
      ensureFallbackPoll()
    }

    const stopPlaintextEventSource = () => {
      if (es) {
        try {
          es.close()
        } catch {
          // 忽略关闭异常
        }
        es = null
      }
      sseHealthy = false
      sawSseDisconnect = true
      ensureFallbackPoll()
    }

    // 原生 EventSource 无法封装进 /e2ee/rpc，E2EE 激活期间直接走 WS + 保底轮询以避免 426 循环
    if (token && typeof EventSource === "function" && !shouldSkipPlaintextEventSource()) {
      try {
        const streamQuery = new URLSearchParams({ token })
        if (latestSeqRef.current > 0) {
          streamQuery.set("afterSeq", String(latestSeqRef.current))
        }
        const sseUrl = resolveGatewayUrl(
          `/botgroups/${encodeURIComponent(currentGroupId)}/stream?${streamQuery.toString()}`
        )
        es = new EventSource(sseUrl)
        const triggerSync = () => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          void loadGroupFeed(currentGroupId, true)
          triggerSilentGroupsRefresh()
        }
        es.addEventListener("open", () => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          sseHealthy = true
          clearPollTimer()
          if (sawSseDisconnect && !document.hidden) {
            sawSseDisconnect = false
            void loadGroupFeed(currentGroupId, true)
          }
        })
        es.addEventListener("error", () => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          if (shouldSkipPlaintextEventSource()) {
            stopPlaintextEventSource()
            return
          }
          sseHealthy = false
          sawSseDisconnect = true
          ensureFallbackPoll()
        })
        es.addEventListener("message", (ev) => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          try {
            const parsed = JSON.parse((ev as MessageEvent).data)
            const eventGroupId = parsed?.groupId ?? parsed?.payload?.groupId
            if (
              typeof eventGroupId === "string" &&
              eventGroupId &&
              eventGroupId !== currentGroupId
            ) {
              return
            }
            const msg = parsed?.payload as BotGroupMessage | undefined
            if (
              msg &&
              typeof msg === "object" &&
              typeof msg.seq === "number" &&
              Number.isFinite(msg.seq) &&
              msg.seq > 0 &&
              typeof msg.content === "string" &&
              feedMode.current === "live" &&
              (latestSeqRef.current === 0 || msg.seq <= latestSeqRef.current + 1)
            ) {
              const liveTurnId =
                typeof msg.meta?.liveTurnId === "string" ? msg.meta.liveTurnId : ""
              latestSeqRef.current = Math.max(latestSeqRef.current, msg.seq)
              setMessages((prev) => mergeBotGroupMessages(prev, [msg]))
              if (liveTurnId) {
                const hadStream = Boolean(liveStreamsByTurnIdRef.current[liveTurnId])
                settleLiveTurnId(settledTurnIdsRef.current, liveTurnId)
                if (hadStream) {
                  streamSettledSeqsRef.current.add(msg.seq)
                  setLiveStreamsByTurnId((prev) => {
                    if (!prev[liveTurnId]) return prev
                    const next = { ...prev }
                    delete next[liveTurnId]
                    return next
                  })
                }
                // 乐观移除同 turnId 的底部胶囊，避免 250ms 后二次卸载引起高度跳变
                setLiveActivities((prev) =>
                  prev.some((a) => a.turnId === liveTurnId)
                    ? prev.filter((a) => a.turnId !== liveTurnId)
                    : prev
                )
              }
              triggerSilentGroupsRefresh()
              return
            }
          } catch {
            // 解析异常降级补拉
          }
          triggerSync()
        })
        es.addEventListener("live_delta", (ev) => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          try {
            const parsed = JSON.parse((ev as MessageEvent).data)
            const eventGroupId = parsed?.groupId ?? parsed?.payload?.groupId
            if (
              typeof eventGroupId === "string" &&
              eventGroupId &&
              eventGroupId !== currentGroupId
            ) {
              return
            }
            const deltaPayload = parsed?.payload as BotGroupLiveDeltaPayload | undefined
            if (
              !deltaPayload ||
              typeof deltaPayload.turnId !== "string" ||
              typeof deltaPayload.seq !== "number"
            ) {
              return
            }
            setLiveStreamsByTurnId((prev) =>
              applyBotGroupLiveDelta(
                prev,
                deltaPayload,
                settledTurnIdsRef.current,
                () => ++streamOrderSeqRef.current
              )
            )
          } catch {
            // 忽略解析异常
          }
        })
        es.addEventListener("live", (ev) => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          try {
            const parsed = JSON.parse((ev as MessageEvent).data)
            const eventGroupId = parsed?.payload?.groupId
            if (typeof eventGroupId === "string" && eventGroupId && eventGroupId !== currentGroupId) {
              return
            }
            const list = parsed?.payload?.liveActivities
            if (Array.isArray(list)) {
              setLiveActivities((prev) => (isLiveActivitiesEqual(prev, list) ? prev : list))
              if (list.length > 0) {
                setPauseState(null)
                setResumedPauseSuccess(false)
                setResumePauseError("")
              }
            }
          } catch {
            // 忽略解析异常
          }
        })
        es.addEventListener("task_input_status", (ev) => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          try {
            const parsed = JSON.parse((ev as MessageEvent).data)
            const evt = (parsed?.payload ?? parsed) as Partial<TaskInputStatusEvent> | undefined
            const eventGroupId = evt?.groupId ?? parsed?.groupId
            if (
              typeof eventGroupId === "string" &&
              eventGroupId &&
              eventGroupId !== currentGroupId
            ) {
              return
            }
            if (!evt?.inputId || !evt.clientInputId || !evt.taskId || !evt.status || typeof evt.version !== "number") {
              return
            }
            setActiveInputsByGroup((prev) => ({
              ...prev,
              [currentGroupId]: mergeActiveInputView(prev[currentGroupId] ?? [], {
                groupId: currentGroupId,
                inputId: evt.inputId!,
                clientInputId: evt.clientInputId!,
                taskId: evt.taskId!,
                intentId: evt.intentId ?? "",
                expectedTurnId: "",
                mode: "append_current",
                status: evt.status!,
                version: evt.version!,
                reasonCode: evt.reasonCode,
                createdAt: evt.updatedAt ?? new Date().toISOString(),
                updatedAt: evt.updatedAt ?? new Date().toISOString(),
              }),
            }))
          } catch {
            // 忽略解析异常
          }
        })
        es.addEventListener("pause_updated", (ev) => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          try {
            const parsed = JSON.parse((ev as MessageEvent).data)
            const eventGroupId = parsed?.groupId ?? parsed?.payload?.groupId
            if (
              typeof eventGroupId === "string" &&
              eventGroupId &&
              eventGroupId !== currentGroupId
            ) {
              return
            }
            const nextPause = (parsed?.payload?.pauseState ?? null) as BotGroupPauseState | null
            setPauseState(nextPause)
            setResumePauseError("")
            if (!nextPause) {
              setResumedPauseSuccess(false)
            }
          } catch {
            // 忽略解析异常
          }
        })
        es.addEventListener("memory", (ev) => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          try {
            const parsed = JSON.parse((ev as MessageEvent).data)
            const captured = parsed?.payload as (MemoryTurnCapturedEvent & { groupId?: string }) | undefined
            if (captured?.groupId && captured.groupId !== currentGroupId) {
              return
            }
            if (captured && captured.eventType === "memory.turn_captured" && captured.turnId) {
              setMemoryCapturesByTurnId((prev) => ({
                ...prev,
                [captured.turnId]: captured,
              }))
              if (Array.isArray(captured.pendingProposals) && captured.pendingProposals.length > 0) {
                notifyMemoryBadgeSync()
              }
            }
          } catch {
            // 忽略解析异常
          }
        })
        es.addEventListener("todos_changed", (event) => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          try { publishTodo(JSON.parse((event as MessageEvent).data).payload) } catch { /* 忽略损坏事件 */ }
        })
        es.addEventListener("task_board_changed", (event) => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          setTaskBoardRefreshSignal((prev) => prev + 1)
          let version
          try { version = JSON.parse((event as MessageEvent).data)?.payload } catch { /* 旧版仅提示刷新 */ }
          window.dispatchEvent(new CustomEvent("rcodex:task-board-changed", {
            detail: { groupId: currentGroupId, boardVersion: version?.boardVersion, serverBootId: version?.serverBootId },
          }))
        })
        es.addEventListener("ask_updated", (ev) => {
          if (!alive || selectedGroupIdRef.current !== currentGroupId) return
          try {
            const parsed = JSON.parse((ev as MessageEvent).data)
            const eventGroupId = parsed?.groupId
            if (
              typeof eventGroupId === "string" &&
              eventGroupId &&
              eventGroupId !== currentGroupId
            ) {
              return
            }
            const payload = parsed?.payload as BotGroupAskUpdatedEventPayload | undefined
            if (!payload) return
            const changes = Array.isArray(payload.changes) ? payload.changes : []
            if (changes.length > 0 && feedMode.current === "live") {
              const bySeq = new Map<number, BotGroupAskUpdatedChange>()
              const byId = new Map<string, BotGroupAskUpdatedChange>()
              for (const ch of changes) {
                if (typeof ch.seq === "number") bySeq.set(ch.seq, ch)
                if (ch.messageId) byId.set(ch.messageId, ch)
              }
              setMessages((prev) => {
                let updated = false
                const next = prev.map((msg) => {
                  const hit = bySeq.get(msg.seq) ?? (msg.id ? byId.get(msg.id) : undefined)
                  if (!hit) return msg
                  updated = true
                  return {
                    ...msg,
                    meta: {
                      ...msg.meta,
                      askUserStatus: hit.askUserStatus,
                      ...(hit.askResolvedBySeq !== undefined
                        ? { askResolvedBySeq: hit.askResolvedBySeq }
                        : {}),
                      ...(hit.askResolvedReply !== undefined
                        ? { askResolvedReply: hit.askResolvedReply }
                        : {}),
                      ...(hit.askResolvedAt !== undefined
                        ? { askResolvedAt: hit.askResolvedAt }
                        : {}),
                    },
                  }
                })
                return updated ? next : prev
              })
            }
            onPatchGroupStatsRef.current?.(currentGroupId, {
              pendingAsk: Boolean(payload.pendingAsk),
              pendingAskCount:
                payload.pendingAskCount ??
                (Array.isArray(payload.pendingAsks) ? payload.pendingAsks.length : 0),
              pendingAskQuestion: payload.pendingAskQuestion,
              ...(Array.isArray(payload.pendingAsks) ? { pendingAsks: payload.pendingAsks } : {}),
            })
            triggerSilentGroupsRefresh()
          } catch {
            // 忽略解析异常
          }
        })
      } catch {
        sseHealthy = false
        sawSseDisconnect = true
      }
    }
    ensureFallbackPoll()
    const unsubscribeE2eeUpgrade = subscribeRelayE2eeUpgrade(() => {
      if (!alive) return
      stopPlaintextEventSource()
    })
    const unsubscribeRealtimeStatus = consoleRealtime.subscribeStatus(() => {
      if (!alive || sseHealthy) return
      resetFallbackPoll()
    })
    const unsubscribeRealtimeMessage = consoleRealtime.subscribe((rtMsg) => {
      if (!alive || sseHealthy || document.hidden || selectedGroupIdRef.current !== currentGroupId) {
        return
      }
      if (rtMsg.type !== "botgroup-update") return
      const eventGroupId = rtMsg.payload?.groupId
      if (eventGroupId && eventGroupId !== currentGroupId) return
      if (rtMsg.payload.reason === "todos_changed") {
        // 加密中继只返回更新原因，缺少群流中的计数。
        refreshTodos()
        return
      }
      void loadGroupFeed(currentGroupId, true)
      triggerSilentGroupsRefresh()
    })
    const handleVisibilityChange = () => {
      if (!alive) return
      if (document.hidden) {
        clearPollTimer()
        return
      }
      void loadGroupFeed(currentGroupId, true)
      if (!sseHealthy) {
        ensureFallbackPoll()
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => {
      alive = false
      unsubscribeE2eeUpgrade()
      unsubscribeRealtimeStatus()
      unsubscribeRealtimeMessage()
      document.removeEventListener("visibilitychange", handleVisibilityChange)
      es?.close()
      clearPollTimer()
    }
  }, [active, selectedGroupId, loadGroupFeed, isLiveActivitiesEqual, triggerSilentGroupsRefresh, publishTodo])

  // 协作群摘要自适应轮询：WS 连通期降频至 60s 兜底，WS 断连保留 10_000ms，页面不可见暂停，恢复可见轻量同步
  React.useEffect(() => {
    if (!active) return
    let timer: number | null = null
    const schedule = () => {
      if (timer !== null) {
        window.clearInterval(timer)
        timer = null
      }
      const intervalMs = resolveAdaptivePollIntervalMs({
        hidden: document.hidden,
        wsConnected: realtimeStatus === "connected",
        connectedMs: WS_CONNECTED_FALLBACK_POLL_MS,
        disconnectedMs: 10_000,
      })
      if (intervalMs === null) return
      timer = window.setInterval(() => {
        if (!document.hidden) {
          triggerSilentGroupsRefresh()
        }
      }, intervalMs)
    }
    const handleVisibility = () => {
      if (document.hidden) {
        if (timer !== null) {
          window.clearInterval(timer)
          timer = null
        }
        return
      }
      triggerSilentGroupsRefresh()
      schedule()
    }
    schedule()
    document.addEventListener("visibilitychange", handleVisibility)
    return () => {
      if (timer !== null) {
        window.clearInterval(timer)
      }
      document.removeEventListener("visibilitychange", handleVisibility)
    }
  }, [active, realtimeStatus, triggerSilentGroupsRefresh])

  const busyBotIdSet = React.useMemo(
    () => new Set(liveActivities.map((a) => a.botId)),
    [liveActivities]
  )

  const busyMentionedMembers = React.useMemo(() => {
    if (!activeGroup || busyBotIdSet.size === 0 || !draft.trim()) return []
    const extracted = extractExplicitMentionsFromText(draft, activeGroup.members)
    if (extracted.hasAll) {
      return activeGroup.members.filter((m) => busyBotIdSet.has(m.botId))
    }
    if (extracted.botIds.size === 0) return []
    return activeGroup.members.filter(
      (m) => extracted.botIds.has(m.botId) && busyBotIdSet.has(m.botId)
    )
  }, [activeGroup, busyBotIdSet, draft])

  const hasSteerableBusyMention = React.useMemo(
    () => busyMentionedMembers.some((m) => m.canSteer === true),
    [busyMentionedMembers]
  )

  const activeGroupInputs = React.useMemo(
    () => (activeGroup ? activeInputsByGroup[activeGroup.id] ?? [] : []),
    [activeGroup, activeInputsByGroup]
  )

  const runningSteerTaskIdsKey = React.useMemo(() => {
    if (!activeGroup) return ""
    const ids = new Set<string>()
    for (const act of liveActivities) {
      if (act.status !== "running" || !act.taskId?.trim()) continue
      const member = activeGroup.members.find((m) => m.botId === act.botId)
      if (member?.agyNativeAppend === true || member?.canSteer === true) {
        ids.add(act.taskId.trim())
      }
    }
    return [...ids].sort().join(",")
  }, [activeGroup, liveActivities])

  // 切群/运行中 taskId 变化时通过只读 GET /inputs 对齐底层推进态（零正文，不阻塞发送）。
  React.useEffect(() => {
    if (!selectedGroupId || !runningSteerTaskIdsKey) return
    const taskIds = runningSteerTaskIdsKey.split(",").filter(Boolean)
    const ac = new AbortController()
    const groupId = selectedGroupId
    const syncOnce = () => {
      for (const taskId of taskIds) {
        void gatewayApi
          .listBotGroupActiveInputs(groupId, taskId, { limit: 20, signal: ac.signal })
          .then((resp) => {
            if (ac.signal.aborted || !Array.isArray(resp.items) || resp.items.length === 0) return
            setActiveInputsByGroup((prev) => ({
              ...prev,
              [groupId]: mergeActiveInputList(prev[groupId] ?? [], groupId, resp.items),
            }))
          })
          .catch(() => {
            // 静默忽略临时对账失败，不影响主消息流
          })
      }
    }
    syncOnce()
    const timer = window.setInterval(syncOnce, 6000)
    return () => {
      ac.abort()
      window.clearInterval(timer)
    }
  }, [runningSteerTaskIdsKey, selectedGroupId])

  React.useEffect(() => {
    if (!hasSteerableBusyMention && preferQueueInsteadOfSteer) {
      setPreferQueueInsteadOfSteer(false)
    }
  }, [hasSteerableBusyMention, preferQueueInsteadOfSteer])

  const mentionCandidates = React.useMemo(() => {
    if (!activeGroup) return []
    const q = mentionQuery.trim().toLowerCase()
    const base = [
      ...activeGroup.members.filter(m => m.available !== false).map((m) => ({
        id: m.botId,
        handle: m.handle || m.name,
        insertLabel: m.name,
        name: m.name,
        role: m.isLead ? "负责人" : "",
        focus: m.focus || "",
        provider: m.provider,
        model: m.model,
        canSteer: m.canSteer === true,
        avatar: m.avatar,
      })),
      {
        id: "__all__",
        handle: "all",
        insertLabel: "全体成员",
        name: "全体成员",
        role: "广播通知",
        focus: "通知群内全部成员协作",
        provider: undefined,
        model: undefined,
        canSteer: false,
        avatar: undefined,
      },
    ]
    if (!q) return base
    return base.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.handle.toLowerCase().includes(q) ||
        item.role.toLowerCase().includes(q) ||
        item.focus.toLowerCase().includes(q)
    )
  }, [activeGroup, mentionQuery])

  // 仅在弹窗打开或筛选词变化时回到列表顶部；绝不能监听 mentionActiveIdx，否则鼠标悬停改下标会把滚动条抢回顶部
  React.useLayoutEffect(() => {
    const listEl = mentionListRef.current
    if (!mentionOpen || !listEl) return
    listEl.scrollTop = 0
  }, [mentionOpen, mentionQuery])

  // 仅在键盘方向键导航态下，将当前激活项滚入可视区；鼠标悬停/滚轮浏览时不干预 scrollTop
  React.useLayoutEffect(() => {
    const listEl = mentionListRef.current
    if (!mentionOpen || !listEl || !mentionNavByKeyboardRef.current) return
    const activeEl = listEl.querySelector<HTMLElement>('[data-mention-active="true"]')
    if (!activeEl) return
    const listRect = listEl.getBoundingClientRect()
    const itemRect = activeEl.getBoundingClientRect()
    const pad = 4
    if (itemRect.top < listRect.top + pad) {
      listEl.scrollTop -= listRect.top + pad - itemRect.top
    } else if (itemRect.bottom > listRect.bottom - pad) {
      listEl.scrollTop += itemRect.bottom - (listRect.bottom - pad)
    }
  }, [mentionOpen, mentionActiveIdx, mentionCandidates.length])

  const syncMentionAtCaret = React.useCallback(
    (val: string, caretPos?: number | null) => {
      mentionNavByKeyboardRef.current = false
      const trigger = extractMentionTriggerAtCaret(val, caretPos)
      if (trigger) {
        setMentionOpen(true)
        setMentionQuery(trigger.query)
        setMentionActiveIdx(0)
      } else {
        setMentionOpen(false)
      }
    },
    []
  )

  function handleDraftChange(val: string, caretPos?: number | null, query = false) {
    setDraft(val)
    if (val.trim()) {
      pendingAskHadTextRef.current = true
    } else if (pendingAskHadTextRef.current) {
      pendingAskHadTextRef.current = false
      setPendingAskReply(null)
    }
    if (query) syncMentionAtCaret(val, caretPos)
    else setMentionOpen(false)
  }

  const quickMention = React.useCallback((id: string | undefined, name: string) => {
    const members = activeMembersRef.current
    const member = id ? members.find((m) => m.botId === id) : resolveGroupMemberByToken(name, members)
    if (!member) {
      toast.add({ title: "该成员已不在当前群", type: "info" })
      return
    }
    const editor = textareaRef.current
    if (!editor) return
    if (member.available === false) {
      toast.add({ title: "暂不可用", type: "info" })
      return
    }
    const groupId = selectedGroupIdRef.current
    const text = editor.value
    const duplicate = extractExplicitMentionsFromText(text, members).botIds.has(member.botId)
    const { nextDraft, nextCaret } = duplicate
      ? { nextDraft: text, nextCaret: text.length }
      : applyMentionSelectionAtCaret(text, editor.selectionStart, member.name, false)
    setDraft(nextDraft)
    setMentionOpen(false)
    window.requestAnimationFrame(() => {
      const next = textareaRef.current
      if (!next || groupId !== selectedGroupIdRef.current || next.value !== nextDraft) return
      next.focus({ preventScroll: true })
      next.setSelectionRange(nextCaret, nextCaret)
    })
  }, [])

  function handleMentionButtonClick() {
    const editor = textareaRef.current
    if (mentionOpen) {
      mentionNavByKeyboardRef.current = false
      setMentionOpen(false)
      window.requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        const end = el.selectionEnd ?? el.value.length
        el.focus({ preventScroll: true })
        el.setSelectionRange(end, end)
      })
      return
    }
    const start = editor?.selectionStart ?? draft.length
    const end = editor?.selectionEnd ?? start
    const before = draft.slice(0, start)
    const after = draft.slice(end)
    const existingTrigger = extractMentionTriggerAtCaret(draft, start)
    let nextCaret = start
    if (existingTrigger) {
      setMentionQuery(existingTrigger.query)
    } else {
      const needSpace = before.length > 0 && !/\s$/.test(before)
      const inserted = needSpace ? " @" : "@"
      setDraft(`${before}${inserted}${after}`)
      nextCaret = before.length + inserted.length
      setMentionQuery("")
    }
    mentionNavByKeyboardRef.current = false
    setMentionActiveIdx(0)
    setMentionOpen(true)
    window.requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus({ preventScroll: true })
      el.setSelectionRange(nextCaret, nextCaret)
    })
  }

  function insertMention(displayLabel: string) {
    const editor = textareaRef.current
    const caret = editor?.selectionStart ?? draft.length
    const source = draft.slice(0, caret) + draft.slice(editor?.selectionEnd ?? caret)
    const { nextDraft, nextCaret: nextCaretPos } = applyMentionSelectionAtCaret(source, caret, displayLabel)
    setDraft(nextDraft)
    mentionNavByKeyboardRef.current = false
    setMentionOpen(false)
    setMentionActiveIdx(0)
    window.requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el || el !== editor) return
      el.focus({ preventScroll: true })
      el.setSelectionRange(nextCaretPos, nextCaretPos)
    })
  }

  function appendFiles(fileList: FileList | File[]) {
    const raw = Array.from(fileList)
    if (raw.length === 0) return
    const valid = raw.filter((f) => f.size <= MAX_BOTGROUP_ATTACHMENT_BYTES)
    if (valid.length < raw.length) {
      toast.add({
        title: "部分附件超过 20 MB，已跳过",
        type: "error",
      })
    }
    if (valid.length === 0) return
    setPendingFiles((prev) => {
      const remaining = MAX_BOTGROUP_ATTACHMENTS - prev.length
      if (remaining <= 0) {
        toast.add({
          title: `每条消息最多添加 ${MAX_BOTGROUP_ATTACHMENTS} 个附件`,
          type: "info",
        })
        return prev
      }
      if (valid.length > remaining) {
        toast.add({
          title: `每条消息最多添加 ${MAX_BOTGROUP_ATTACHMENTS} 个附件，超出部分已忽略`,
          type: "info",
        })
      }
      return [...prev, ...valid].slice(0, MAX_BOTGROUP_ATTACHMENTS)
    })
  }

  function handlePaste(e: React.ClipboardEvent<HTMLDivElement>) {
    const files = extractClipboardFiles(e.clipboardData)
    if (files.length === 0) return
    if (shouldPreventDefaultOnFilePaste(e.clipboardData, files)) {
      e.preventDefault()
    }
    appendFiles(files)
  }

  const clearDispatchTimers = React.useCallback(() => {
    if (dispatchTimeoutRef.current !== null) {
      window.clearTimeout(dispatchTimeoutRef.current)
      dispatchTimeoutRef.current = null
    }
    if (dispatchCatchUpRef.current !== null) {
      window.clearTimeout(dispatchCatchUpRef.current)
      dispatchCatchUpRef.current = null
    }
  }, [])

  React.useEffect(() => () => clearDispatchTimers(), [clearDispatchTimers])

  // 当实时活动到来或已有 Bot 发言落盘时，自动收起过渡状态胶囊，无缝交棒给 BotGroupLiveWorkCards。
  React.useEffect(() => {
    if (!dispatchHandoff) return
    const hasLive = liveActivities.length > 0
    const hasBotReply = messages.some(
      (msg) => msg.seq > dispatchHandoff.sourceSeq && msg.senderType === "bot"
    )
    if (hasLive || hasBotReply) {
      clearDispatchTimers()
      setDispatchHandoff(null)
    }
  }, [dispatchHandoff, liveActivities.length, messages, clearDispatchTimers])

  const applyAskReceipt = React.useCallback((
    groupId: string,
    resp: Awaited<ReturnType<typeof gatewayApi.sendBotGroupMessage>>,
    targetSeq?: number
  ) => {
    const reply = resp.userMessage
    const targets = new Set(readResolvedAskSeqs(reply?.meta))
    if (targetSeq !== undefined) targets.add(targetSeq)
    const stats = activeGroupRef.current?.stats
    const current = selectedGroupIdRef.current === groupId
    if (current && feedMode.current === "detached") {
      returnLatestRef.current({ force: true })
    } else if (current && reply && reply.seq <= latestSeqRef.current + 1) {
      latestSeqRef.current = Math.max(latestSeqRef.current, reply.seq)
      setMessages((prev) =>
        mergeBotGroupMessages(settleBotGroupAskCards(prev, reply, targetSeq), [reply])
      )
    }
    // 旧网关未返回统计时，同步移除精确目标，包括不在当前分页内的卡片。
    if (!Array.isArray(resp.pendingAsks) && (!current || !targets.size)) return
    const items = resp.pendingAsks ?? mergeBotGroupPendingAsks({
      statsPendingAsks: stats?.pendingAsks,
      statsLatestSeq: stats?.latestSeq,
      messages: messagesRef.current,
      lastUserMessageSeq: reply?.seq ?? 0,
    }).filter((item) => !targets.has(item.seq))
    onPatchGroupStatsRef.current?.(groupId, {
      ...(current && reply ? { latestSeq: Math.max(reply.seq, latestSeqRef.current) } : {}),
      pendingAsk: resp.pendingAsk ?? items.length > 0,
      pendingAskCount: resp.pendingAskCount ?? items.length,
      pendingAskQuestion: resp.pendingAskQuestion ?? items[items.length - 1]?.question,
      pendingAsks: items,
    })
  }, [])

  const executePendingSend = React.useCallback(
    async (item: {
      localId: string
      groupId: string
      content: string
      handles: string[]
      files: File[]
      uploaded: BotGroupAttachment[]
      forceInterrupt: boolean
      forceQueueMode: boolean
      replyTarget?: PendingAskReplyTarget
      quote?: MessageQuoteRef
    }) => {
      const targetGroup =
        groups.find((g) => g.id === item.groupId) ?? activeGroupRef.current
      if (!targetGroup) {
        setSending(false)
        return
      }
      try {
        let uploaded = item.uploaded
        if (uploaded.length === 0 && item.files.length > 0) {
          uploaded = await gatewayApi.uploadBotGroupAttachments(item.groupId, item.files)
          setPendingOutbound((prev) =>
            prev.map((entry) =>
              entry.localId === item.localId
                ? { ...entry, uploaded, uploadingAttachments: false }
                : entry
            )
          )
        }
        const sendOptions = {
          ...(item.forceInterrupt
            ? { interrupt: true }
            : item.forceQueueMode
              ? { deliveryMode: "queue" as const }
              : {}),
          ...(item.replyTarget
            ? {
                replyToAskSeq: item.replyTarget.seq,
                ...(item.replyTarget.id
                  ? { replyToAskId: item.replyTarget.id }
                  : {}),
              }
            : {}),
          ...(item.quote
            ? {
                ...(typeof item.quote.seq === "number" && item.quote.seq > 0
                  ? { replyToSeq: item.quote.seq }
                  : {}),
                quote: item.quote,
              }
            : {}),
        }
        const resp = await gatewayApi.sendBotGroupMessage(
          item.groupId,
          item.content,
          uploaded,
          item.handles.length > 0 ? item.handles : undefined,
          Object.keys(sendOptions).length > 0 ? sendOptions : undefined
        )
        setPendingOutbound((prev) => prev.filter((entry) => entry.localId !== item.localId))
        const stillCurrentGroup = activeGroupRef.current?.id === item.groupId
        if (stillCurrentGroup) {
          setPauseState(null)
          setResumePauseError("")
          setResumedPauseSuccess(false)
        }
        applyAskReceipt(item.groupId, resp, item.replyTarget?.seq)
        clearDispatchTimers()
        const routedIds = Array.isArray(resp.routedBotIds) ? resp.routedBotIds : []
        const steeredIds = Array.isArray(resp.steeredBotIds) ? resp.steeredBotIds : []
        if (stillCurrentGroup && liveActivities.length === 0 && routedIds.length > 0) {
          const memberNameById = new Map(targetGroup.members.map((m) => [m.botId, m.name]))
          const targetNames = routedIds
            .map((id) => memberNameById.get(id)?.trim() || "")
            .filter(Boolean)
          const meta = resp.userMessage?.meta
          const deferredSet = new Set<string>([
            ...(Array.isArray(meta?.busyDeferredBotIds) ? meta.busyDeferredBotIds.map(String) : []),
            ...(Array.isArray(meta?.steerFallbackBotIds) ? meta.steerFallbackBotIds.map(String) : []),
          ])
          const allDeferred =
            routedIds.every((id) => deferredSet.has(id)) && steeredIds.length === 0
          const sourceSeq = resp.userMessage?.seq ?? latestSeqRef.current
          setDispatchHandoff({
            groupId: item.groupId,
            sourceSeq,
            targetNames,
            allDeferred,
            timedOut: false,
          })
          if (allDeferred) {
            dispatchTimeoutRef.current = window.setTimeout(() => {
              setDispatchHandoff((cur) =>
                cur && cur.groupId === item.groupId && cur.sourceSeq === sourceSeq ? null : cur
              )
            }, 4000)
          } else {
            // 13s 防假转圈兜底
            dispatchTimeoutRef.current = window.setTimeout(() => {
              setDispatchHandoff((cur) =>
                cur && cur.groupId === item.groupId && cur.sourceSeq === sourceSeq
                  ? { ...cur, timedOut: true }
                  : cur
              )
            }, 13_000)
            dispatchCatchUpRef.current = window.setTimeout(() => {
              syncOrMarkDirtyGroup(item.groupId)
            }, 1200)
          }
        }
        if (item.forceInterrupt) {
          toast.add({ title: "已打断在途任务，开启新会话处理", type: "info" })
        }
        requestScrollToBottom()
        syncOrMarkDirtyGroup(item.groupId)
      } catch (err) {
        const message = err instanceof Error ? err.message : "请稍后重试"
        setPendingOutbound((prev) =>
          prev.map((entry) =>
            entry.localId === item.localId
              ? { ...entry, failed: true, uploadingAttachments: false, errorMessage: message }
              : entry
          )
        )
      } finally {
        setSending(false)
      }
    },
    [applyAskReceipt, groups, liveActivities.length, clearDispatchTimers, syncOrMarkDirtyGroup, requestScrollToBottom]
  )

  async function handleSend(options?: { interrupt?: boolean }) {
    if (!activeGroup || (!draft.trim() && pendingFiles.length === 0) || sending) return
    sendFeedback.triggerSendFeedback()
    const serialized = textareaRef.current?.serialize()
    const text = (serialized?.content ?? draft).trim()
    const rememberMatch = text.match(/^\/remember(?:\s+([\s\S]+))?$/i)
    if (rememberMatch && pendingFiles.length === 0) {
      setDraft("")
      setPendingAskReply(null)
      pendingAskHadTextRef.current = false
      setRememberTarget({ rawText: (rememberMatch[1] || "").trim() })
      return
    }
    const forgetMatch = text.match(/^\/forget\s+([\s\S]+)$/i)
    if (forgetMatch && pendingFiles.length === 0) {
      const q = forgetMatch[1]!.trim()
      if (q) {
        setDraft("")
        setPendingAskReply(null)
        pendingAskHadTextRef.current = false
        setForgetQuery(q)
        return
      }
    }
    const filesToSend = pendingFiles.slice()
    const forceInterrupt = options?.interrupt === true
    const forceQueueMode = !forceInterrupt && hasSteerableBusyMention && preferQueueInsteadOfSteer
    const replyTarget = pendingAskReply ?? undefined
    const activeQuote = getQuoteDraftForTarget(quoteDrafts, "botgroup", activeGroup.id) ?? undefined
    const handlesToSend =
      serialized?.handles ?? extractExplicitMentionsFromText(text, activeGroup.members).handles

    const localId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const outboundItem = {
      localId,
      groupId: activeGroup.id,
      content: text,
      handles: handlesToSend,
      files: filesToSend,
      uploaded: [] as BotGroupAttachment[],
      attachmentNames: filesToSend.map((f) => f.name),
      uploadingAttachments: filesToSend.length > 0,
      failed: false,
      forceInterrupt,
      forceQueueMode,
      ...(replyTarget ? { replyTarget } : {}),
      ...(activeQuote ? { quote: activeQuote } : {}),
    }
    clearDispatchTimers()
    setDispatchHandoff(null)
    setSending(true)
    setPendingOutbound((prev) => [...prev, outboundItem])
    setDraft("")
    setPendingFiles([])
    setPendingAskReply(null)
    if (activeQuote) {
      setQuoteDrafts((prev) => clearQuoteDraftForTarget(prev, "botgroup", activeGroup.id))
    }
    pendingAskHadTextRef.current = false
    setPreferQueueInsteadOfSteer(false)
    setPreviewImage((prev) => (prev?.pendingFile ? null : prev))
    setMentionOpen(false)
    if (feedMode.current === "live") requestScrollToBottom()
    await executePendingSend(outboundItem)
  }

  function handleRetryPendingOutbound(localId: string) {
    if (sending) return
    const target = pendingOutbound.find((entry) => entry.localId === localId)
    if (!target) return
    clearDispatchTimers()
    setDispatchHandoff(null)
    setSending(true)
    const nextItem = {
      ...target,
      failed: false,
      errorMessage: undefined,
      uploadingAttachments: target.files.length > 0 && target.uploaded.length === 0,
    }
    setPendingOutbound((prev) =>
      prev.map((entry) => (entry.localId === localId ? nextItem : entry))
    )
    void executePendingSend(nextItem)
  }

  function handleEditFailedOutbound(localId: string) {
    const target = pendingOutbound.find((entry) => entry.localId === localId)
    if (!target) return
    setPendingOutbound((prev) => prev.filter((entry) => entry.localId !== localId))
    setDraft(prev => [target.content, prev].filter(Boolean).join("\n"))
    if (!pendingAskReply && target.replyTarget) {
      setPendingAskReply(target.replyTarget)
      pendingAskHadTextRef.current = Boolean(target.content.trim())
    }
    if (pendingFiles.length === 0 && target.files.length > 0) {
      setPendingFiles(target.files)
    }
  }

  function handleDismissFailedOutbound(localId: string) {
    setPendingOutbound((prev) => prev.filter((entry) => entry.localId !== localId))
  }

  const sendingRef = React.useRef(false)
  sendingRef.current = sending

  const lastUserMessageSeq = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.senderType === "user") {
        return messages[i]!.seq
      }
    }
    return 0
  }, [messages])

  const handleQuickReplyAskUser = React.useCallback(
    async (replyText: string, targetAsk?: { seq: number; id?: string; selection?: import("@/lib/botgroup-review-click").ReviewSelection }) => {
      const group = activeGroupRef.current
      const text = replyText.trim()
      if (!group || !text) return
      const askSeq = targetAsk?.seq
      if (askSeq !== undefined) {
        if (sendingAskSeqsRef.current.has(askSeq) || dismissingAskSeqsRef.current.has(askSeq)) {
          return
        }
        sendingAskSeqsRef.current.add(askSeq)
        setSendingAskSeqs(new Set(sendingAskSeqsRef.current))
      } else if (sendingRef.current) {
        return
      }
      const targetGroupId = group.id
      if (askSeq === undefined) setSending(true)
      try {
        const extracted = extractExplicitMentionsFromText(text, group.members)
        const resp = await gatewayApi.sendBotGroupMessage(
          targetGroupId,
          text,
          [],
          extracted.handles.length > 0 ? extracted.handles : undefined,
          targetAsk
            ? {
                replyToAskSeq: targetAsk.seq,
                selection: targetAsk.selection,
                ...(targetAsk.id ? { replyToAskId: targetAsk.id } : {}),
              }
            : undefined
        )
        if (resp.alreadyResolved) {
          toast.add({ title: "该拍板已处理", type: "info" })
          if (selectedGroupIdRef.current === targetGroupId && targetAsk) {
            const nextStatus = resp.askStatus ?? "resolved"
            setMessages((prev) =>
              prev.map((m) =>
                m.seq === targetAsk.seq
                  ? {
                      ...m,
                      meta: {
                        ...m.meta,
                        askUserStatus: nextStatus,
                        ...(resp.resolvedBySeq !== undefined
                          ? { askResolvedBySeq: resp.resolvedBySeq }
                          : {}),
                      },
                    }
                  : m
              )
            )
          }
          applyAskReceipt(targetGroupId, resp, askSeq)
          return
        }
        applyAskReceipt(targetGroupId, resp, askSeq)
        if (selectedGroupIdRef.current === targetGroupId) {
          requestScrollToBottom()
          await loadGroupFeed(targetGroupId, true)
          triggerSilentGroupsRefresh()
        } else {
          feedCacheRef.current?.markDirty(targetGroupId)
        }
      } catch (err) {
        toast.add({
          title: "快捷回复发送失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          type: "error",
        })
      } finally {
        if (askSeq !== undefined) {
          sendingAskSeqsRef.current.delete(askSeq)
          setSendingAskSeqs(new Set(sendingAskSeqsRef.current))
        } else {
          setSending(false)
        }
      }
    },
    [applyAskReceipt, loadGroupFeed, requestScrollToBottom, triggerSilentGroupsRefresh]
  )

  const handleDismissAskUser = React.useCallback(
    async (targetAsk: { seq: number; id?: string }) => {
      const group = activeGroupRef.current
      if (!group) return
      const askSeq = targetAsk.seq
      if (dismissingAskSeqsRef.current.has(askSeq) || sendingAskSeqsRef.current.has(askSeq)) {
        return
      }
      const targetGroupId = group.id
      dismissingAskSeqsRef.current.add(askSeq)
      setDismissingAskSeqs(new Set(dismissingAskSeqsRef.current))
      try {
        const resp = await gatewayApi.dismissBotGroupAsk(targetGroupId, askSeq)
        if (selectedGroupIdRef.current === targetGroupId) {
          const nextStatus = resp.ask?.askUserStatus ?? "dismissed"
          const resolvedAt = resp.ask?.askResolvedAt ?? new Date().toISOString()
          setMessages((prev) =>
            prev.map((m) =>
              m.seq === askSeq
                ? {
                    ...m,
                    meta: {
                      ...m.meta,
                      askUserStatus: nextStatus,
                      askResolvedAt: resolvedAt,
                      askDismissReason: "user_dismissed",
                    },
                  }
                : m
            )
          )
          if (Array.isArray(resp.pendingAsks)) {
            onPatchGroupStatsRef.current?.(targetGroupId, {
              pendingAsk: Boolean(resp.pendingAsk),
              pendingAskCount: resp.pendingAskCount ?? resp.pendingAsks.length,
              pendingAskQuestion: resp.pendingAskQuestion,
              pendingAsks: resp.pendingAsks,
            })
          }
          triggerSilentGroupsRefresh()
        } else {
          feedCacheRef.current?.markDirty(targetGroupId)
        }
      } catch (err) {
        toast.add({
          title: "忽略拍板失败",
          description: err instanceof Error ? err.message : "请稍后重试",
          type: "error",
        })
      } finally {
        dismissingAskSeqsRef.current.delete(askSeq)
        setDismissingAskSeqs(new Set(dismissingAskSeqsRef.current))
      }
    },
    [triggerSilentGroupsRefresh]
  )

  const handlePrefillAskUserReply = React.useCallback(
    (draftText: string, target?: PendingAskReplyTarget) => {
      setDraft(draftText)
      setPendingAskReply(target ?? null)
      pendingAskHadTextRef.current = Boolean(draftText.trim())
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus()
        const len = draftText.length
        el.setSelectionRange(len, len)
      })
    },
    []
  )

  async function handleResolveGroupApproval(
    sessionId: string,
    approvalId: string,
    decision: "approved" | "always" | "rejected"
  ) {
    const targetGroupId = selectedGroupIdRef.current
    try {
      if (!targetGroupId) return
      await gatewayApi.resolveBotGroupApproval(targetGroupId, sessionId, approvalId, decision)
      toast.add({
        title: decision === "rejected" ? "已拒绝该操作" : "已放行，成员继续执行中",
        type: "success",
      })
      if (targetGroupId) {
        syncOrMarkDirtyGroup(targetGroupId)
      }
    } catch (err) {
      toast.add({
        title: "审批提交失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    }
  }

  async function handleInterrupt() {
    if (!activeGroup) return
    const targetGroupId = activeGroup.id
    try {
      await gatewayApi.interruptBotGroup(targetGroupId, { resetSession: true })
      toast.add({ title: "已强制打断当前协作，下次将开启新会话", type: "info" })
      if (selectedGroupIdRef.current === targetGroupId) {
        await loadGroupFeed(targetGroupId, true)
      } else {
        feedCacheRef.current?.markDirty(targetGroupId)
      }
    } catch (err) {
      toast.add({
        title: "打断失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    }
  }

  async function handleInterruptBot(botId: string) {
    if (!activeGroup) return
    const targetGroupId = activeGroup.id
    const memberName =
      activeGroup.members.find((m) => m.botId === botId)?.name ||
      liveActivities.find((a) => a.botId === botId)?.botName ||
      "该成员"
    try {
      await gatewayApi.interruptBotGroup(targetGroupId, { botId, resetSession: true })
      toast.add({ title: `已打断 ${memberName}，不影响其他进行中的成员`, type: "info" })
      if (selectedGroupIdRef.current === targetGroupId) {
        await loadGroupFeed(targetGroupId, true)
      } else {
        feedCacheRef.current?.markDirty(targetGroupId)
      }
    } catch (err) {
      toast.add({
        title: "打断失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    }
  }

  async function handleResetContext(): Promise<boolean> {
    if (!activeGroup || resettingContext) return false
    const targetGroupId = activeGroup.id
    setResettingContext(true)
    try {
      await gatewayApi.resetBotGroupContext(targetGroupId)
      feedCacheRef.current?.delete(targetGroupId)
      toast.add({ title: "已开启新话题，成员上下文已重置", type: "info" })
      if (selectedGroupIdRef.current === targetGroupId) {
        await loadGroupFeed(targetGroupId, true)
      }
      return true
    } catch (err) {
      toast.add({
        title: "重置上下文失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
      return false
    } finally {
      setResettingContext(false)
    }
  }

  function applyOpenCreateDrawer() {
    const empty = createEmptyBotGroupDraft()
    commitRequestIdRef.current = createAiCommitRequestId()
    isDrawerDirtyRef.current = false
    lastDrawerSyncedRef.current = { groupId: "", key: "" }
    setGroupCommitError("")
    setPendingDiscardAction(null)
    setDrawerDraft(empty)
    setDrawerBaseline(empty)
    closeAllRightDrawers("editor")
    setGroupEditorMode("create")
    void loadRouteSelectorOptions()
  }

  function openCreateGroupDrawer() {
    if (groupEditorMode !== null && isDrawerDirty) {
      setPendingDiscardAction({ type: "openCreate" })
      return
    }
    applyOpenCreateDrawer()
  }

  function toggleEditGroupDrawer() {
    if (groupEditorMode === "edit") {
      requestCloseDrawer()
      return
    }
    if (!activeGroup) return
    const nextDraft = buildBotGroupDraftFromGroup(activeGroup, allBots, modelCatalog)
    setGroupCommitError("")
    setPendingDiscardAction(null)
    isDrawerDirtyRef.current = false
    lastDrawerSyncedRef.current = {
      groupId: activeGroup.id,
      key: getBotGroupDraftSyncKey(activeGroup),
    }
    setDrawerDraft(nextDraft)
    setDrawerBaseline(nextDraft)
    closeAllRightDrawers("editor")
    setGroupEditorMode("edit")
    writeBotGroupRightDrawerPref("edit")
    void loadRouteSelectorOptions()
  }

  function requestCloseDrawer() {
    if (groupEditorMode === null) return
    if (isDrawerDirty) {
      setPendingDiscardAction({ type: "close" })
      return
    }
    const wasEdit = groupEditorMode === "edit"
    setPendingDiscardAction(null)
    setGroupCommitError("")
    setGroupEditorMode(null)
    if (wasEdit) writeBotGroupRightDrawerPref(null)
  }

  function handleDiscardDrawerEdits() {
    setPendingDiscardAction(null)
    setGroupCommitError("")
    isDrawerDirtyRef.current = false
    setDrawerDraft(drawerBaseline)
    toast.add({ title: "已放弃未保存更改", type: "info" })
  }

  function handleSelectGroupWithGuard(groupId: string) {
    if (groupId === selectedGroupId) {
      setMobileShowDetail(true)
      return
    }
    if (groupEditorMode !== null && isDrawerDirty) {
      setPendingDiscardAction({ type: "switchGroup", groupId })
      return
    }
    setPendingDiscardAction(null)
    setSelectedGroupId(groupId)
    setMobileShowDetail(true)
    triggerSilentGroupsRefresh(true)
  }

  function openFilesSheetWithGuard() {
    if (groupEditorMode !== null && isDrawerDirty) {
      pendingFileTargetRef.current = null
      setPendingDiscardAction({ type: "openFiles" })
      return
    }
    setPendingDiscardAction(null)
    setFilesInitialTarget(null)
    closeAllRightDrawers("files")
    setFilesSheetOpen(true)
    writeBotGroupRightDrawerPref("files")
  }

  function openSchedulesSheetWithGuard() {
    if (groupEditorMode !== null && isDrawerDirty) {
      setPendingDiscardAction({ type: "openSchedules" })
      return
    }
    setPendingDiscardAction(null)
    closeAllRightDrawers("schedules")
    setSchedulesSheetOpen(true)
    writeBotGroupRightDrawerPref("schedules")
  }

  function openSessionsSheetWithGuard(sessionId?: string) {
    if (groupEditorMode !== null && isDrawerDirty) {
      pendingSessionIdRef.current = sessionId ?? null
      setPendingDiscardAction({ type: "openSessions" })
      return
    }
    setPendingDiscardAction(null)
    setSessionsInitialId(sessionId ?? null)
    closeAllRightDrawers("sessions")
    setSessionsSheetOpen(true)
    writeBotGroupRightDrawerPref("sessions")
  }

  function openGitSheetWithGuard(selection?: BotGroupGitInitialSelection | null) {
    if (!activeGroup?.workspacePath?.trim()) return
    if (groupEditorMode !== null && isDrawerDirty) {
      pendingGitSelectionRef.current = selection ?? null
      setPendingDiscardAction({ type: "openGit" })
      return
    }
    setPendingDiscardAction(null)
    setGitInitialSelection(selection ?? null)
    closeAllRightDrawers("git")
    setGitSheetOpen(true)
    writeBotGroupRightDrawerPref("git")
  }

  function toggleTaskBoardDrawer() {
    if (taskBoardDrawerOpen) {
      setTaskBoardDrawerOpen(false)
      writeBotGroupRightDrawerPref(null)
      return
    }
    if (groupEditorMode !== null && isDrawerDirty) {
      setPendingDiscardAction({ type: "openTaskBoard" })
      return
    }
    setPendingDiscardAction(null)
    closeAllRightDrawers("taskBoard")
    setTaskBoardDrawerOpen(true)
    writeBotGroupRightDrawerPref("taskBoard")
  }

  // 刷新后仅在桌面推入式宽屏（>= 1280px）一次性恢复用户上次打开的常驻右侧栏，避免移动端弹窗遮屏。
  const rightDrawerRestoredRef = React.useRef(false)
  const toggleEditGroupDrawerRef = React.useRef(toggleEditGroupDrawer)
  toggleEditGroupDrawerRef.current = toggleEditGroupDrawer
  React.useEffect(() => {
    if (!active || !activeGroup || rightDrawerRestoredRef.current) return
    rightDrawerRestoredRef.current = true
    const restored = resolveBotGroupRestoredRightDrawer({
      pref: readBotGroupRightDrawerPref(),
      viewportWidth: typeof window !== "undefined" ? window.innerWidth : 0,
      hasWorkspacePath: Boolean(activeGroup.workspacePath?.trim()),
      hasGitApi: Boolean(botGroupGitApi),
    })
    if (!restored) return
    if (restored === "todo") {
      setTodoOpen(true)
    } else if (restored === "taskBoard") {
      setTaskBoardDrawerOpen(true)
    } else if (restored === "files") {
      setFilesSheetOpen(true)
    } else if (restored === "schedules") {
      setSchedulesSheetOpen(true)
    } else if (restored === "sessions") {
      setSessionsSheetOpen(true)
    } else if (restored === "git") {
      setGitSheetOpen(true)
    } else if (restored === "edit") {
      toggleEditGroupDrawerRef.current()
    }
  }, [active, activeGroup, botGroupGitApi])

  const openSessionsSheetWithGuardRef = React.useRef(openSessionsSheetWithGuard)
  openSessionsSheetWithGuardRef.current = openSessionsSheetWithGuard
  const openGitSheetWithGuardRef = React.useRef(openGitSheetWithGuard)
  openGitSheetWithGuardRef.current = openGitSheetWithGuard
  const onOpenTaskBotRef = React.useRef(onOpenTaskBot)
  React.useLayoutEffect(() => { onOpenTaskBotRef.current = onOpenTaskBot })
  const canOpenTaskBot = Boolean(onOpenTaskBot)

  const handleOpenTaskBotForRow = React.useMemo(
    () =>
      canOpenTaskBot
        ? (botId: string) => {
            onOpenTaskBotRef.current?.(botId)
          }
        : undefined,
    [canOpenTaskBot]
  )
  const openSessionsSheetForRow = React.useCallback((sessionId?: string) => {
    openSessionsSheetWithGuardRef.current(sessionId)
  }, [])
  const openGitSheetForRow = React.useCallback(
    (selection: BotGroupGitInitialSelection) => {
      openGitSheetWithGuardRef.current(selection)
    },
    []
  )
  const handleQuickReplyAskUserForRow = React.useCallback(
    (replyText: string, target: { seq: number; id?: string; selection?: import("@/lib/botgroup-review-click").ReviewSelection }) => {
      void handleQuickReplyAskUser(replyText, target)
    },
    [handleQuickReplyAskUser]
  )
  const handleDismissAskUserForRow = React.useCallback(
    (target: { seq: number; id?: string }) => {
      void handleDismissAskUser(target)
    },
    [handleDismissAskUser]
  )
  const handlePreviewImageForRow = React.useCallback((url: string, name: string) => {
    setPreviewImage({ url, name })
  }, [])
  const handleLocateAttachmentForRow = React.useCallback((att: BotGroupAttachment) => {
    setPendingDiscardAction(null)
    setFilesInitialTarget({
      scope: "attachments",
      path: att.originalName,
      displayName: att.originalName,
      size: att.size,
    })
    closeAllRightDrawers("files")
    setFilesSheetOpen(true)
    writeBotGroupRightDrawerPref("files")
  }, [closeAllRightDrawers])
  const handleSelectLiveBotForRow = React.useCallback((botId: string) => {
    setExpandedLiveBotId(botId)
  }, [])
  const handleRememberConclusionForRow = React.useCallback(
    (rawText: string, messageId?: string, botId?: string) => {
      setRememberTarget({ rawText, messageId, botId })
    },
    []
  )

  function handleConfirmDiscardPrompt() {
    const action = pendingDiscardAction
    if (!action) return
    setPendingDiscardAction(null)
    setGroupCommitError("")
    isDrawerDirtyRef.current = false
    setDrawerDraft(drawerBaseline)

    switch (action.type) {
      case "close":
        if (groupEditorMode === "edit") writeBotGroupRightDrawerPref(null)
        setGroupEditorMode(null)
        break
      case "switchGroup":
        if (groupEditorMode === "create") {
          setGroupEditorMode(null)
        }
        setSelectedGroupId(action.groupId)
        setMobileShowDetail(true)
        break
      case "openCreate":
        applyOpenCreateDrawer()
        break
      case "openTodos":
        openTodos(true)
        break
      case "openTaskBoard":
        closeAllRightDrawers("taskBoard")
        setTaskBoardDrawerOpen(true)
        writeBotGroupRightDrawerPref("taskBoard")
        break
      case "openFiles":
        setFilesInitialTarget(pendingFileTargetRef.current)
        pendingFileTargetRef.current = null
        closeAllRightDrawers("files")
        setFilesSheetOpen(true)
        writeBotGroupRightDrawerPref("files")
        break
      case "openSchedules":
        closeAllRightDrawers("schedules")
        setSchedulesSheetOpen(true)
        writeBotGroupRightDrawerPref("schedules")
        break
      case "openSessions":
        setSessionsInitialId(pendingSessionIdRef.current)
        pendingSessionIdRef.current = null
        closeAllRightDrawers("sessions")
        setSessionsSheetOpen(true)
        writeBotGroupRightDrawerPref("sessions")
        break
      case "openGit":
        setGitInitialSelection(pendingGitSelectionRef.current)
        pendingGitSelectionRef.current = null
        closeAllRightDrawers("git")
        setGitSheetOpen(true)
        writeBotGroupRightDrawerPref("git")
        break
    }
  }

  async function persistGroupEditChanges(): Promise<boolean> {
    if (groupEditorMode !== "edit" || !activeGroup || savingGroup) return false
    const pendingNewBots = (drawerDraft.pendingNewBots ?? []).filter((item) => item.included)
    const totalCount = drawerDraft.members.length + pendingNewBots.length
    if (!drawerDraft.name.trim() || totalCount === 0) return false
    if (!isDrawerDirty) return true

    setSavingGroup(true)
    setGroupCommitError("")
    const { maxAutonomousHops, maxPingPongRounds } = clampBotGroupOrchestrationLimits(
      drawerDraft.maxAutonomousHops,
      drawerDraft.maxPingPongRounds
    )
    const orchestrationPayload = {
      autonomousEnabled: drawerDraft.autonomousEnabled,
      maxAutonomousHops,
      maxPingPongRounds,
      guidelines: drawerDraft.guidelines.trim(),
      autoRouteProviderConfigId: drawerDraft.autoRoute.providerConfigId || "",
      autoRouteModel: drawerDraft.autoRoute.providerConfigId
        ? drawerDraft.autoRoute.model.trim()
        : "",
      autoRouteReasoningEffort: drawerDraft.autoRoute.providerConfigId
        ? drawerDraft.autoRoute.reasoningEffort || ""
        : "",
    }
    const hasWorkspace = Boolean(drawerDraft.workspacePath.trim())
    const membersPayload = drawerDraft.members.map((m) => ({
      botId: m.botId,
      isLead: m.isLead,
      canWriteFiles: m.isLead ? false : Boolean(hasWorkspace && m.canWriteFiles),
      ...(m.handle ? { handle: m.handle } : {}),
      focus: m.focus.trim(),
    }))

    try {
      await gatewayApi.updateBotGroup(activeGroup.id, {
        name: drawerDraft.name.trim(),
        description: drawerDraft.description.trim(),
        workspacePath: drawerDraft.workspacePath.trim() || null,
        ...(drawerDraft.workspacePath.trim() ? { worktreeMode: drawerDraft.worktreeMode } : {}),
        members: membersPayload,
        orchestration: {
          ...(activeGroup.orchestration || {}),
          ...orchestrationPayload,
        },
      })
      isDrawerDirtyRef.current = false
      setDrawerBaseline(drawerDraft)
      setPendingDiscardAction(null)
      toast.add({ title: "群设置已保存", type: "success" })
      await onRefreshGroups()
      return true
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : "请检查成员配置或项目目录"
      setGroupCommitError(message)
      toast.add({
        title: "保存失败",
        description: message,
        type: "error",
      })
      return false
    } finally {
      setSavingGroup(false)
    }
  }

  async function handleSaveAndExportBlueprint(): Promise<boolean> {
    if (!activeGroup) return false
    const saved = await persistGroupEditChanges()
    if (!saved) return false
    setSaveBlueprintTarget({
      kind: "blueprint",
      groupId: activeGroup.id,
      groupName: drawerDraft.name.trim() || activeGroup.name,
    })
    return true
  }

  async function handleSaveGroup(e: React.FormEvent) {
    e.preventDefault()
    if (groupEditorMode === "edit") {
      await persistGroupEditChanges()
      return
    }
    const pendingNewBots = (drawerDraft.pendingNewBots ?? []).filter((item) => item.included)
    const totalCount = drawerDraft.members.length + pendingNewBots.length
    if (!drawerDraft.name.trim() || totalCount === 0 || savingGroup) return
    setSavingGroup(true)
    setGroupCommitError("")
    const { maxAutonomousHops, maxPingPongRounds } = clampBotGroupOrchestrationLimits(
      drawerDraft.maxAutonomousHops,
      drawerDraft.maxPingPongRounds
    )
    const orchestrationPayload = {
      autonomousEnabled: drawerDraft.autonomousEnabled,
      maxAutonomousHops,
      maxPingPongRounds,
      guidelines: drawerDraft.guidelines.trim(),
      autoRouteProviderConfigId: drawerDraft.autoRoute.providerConfigId || "",
      autoRouteModel: drawerDraft.autoRoute.providerConfigId
        ? drawerDraft.autoRoute.model.trim()
        : "",
      autoRouteReasoningEffort: drawerDraft.autoRoute.providerConfigId
        ? drawerDraft.autoRoute.reasoningEffort || ""
        : "",
    }
    const hasWorkspace = Boolean(drawerDraft.workspacePath.trim())
    const membersPayload = drawerDraft.members.map((m) => ({
      botId: m.botId,
      isLead: m.isLead,
      canWriteFiles: m.isLead ? false : Boolean(hasWorkspace && m.canWriteFiles),
      ...(m.handle ? { handle: m.handle } : {}),
      focus: m.focus.trim(),
    }))
    try {
      if (groupEditorMode === "create" && pendingNewBots.length > 0) {
        const effectiveDefaultModel =
          drawerDraft.defaultNewBotModel ?? pickDefaultAiModelValue(modelCatalog)
        const commitMembers = buildCommitBotGroupAiMembersPayload({
          reusedMembers: drawerDraft.members,
          pendingNewBots,
          defaultNewBotModel: effectiveDefaultModel,
          workspacePath: drawerDraft.workspacePath,
        })
        const resp = await gatewayApi.commitBotGroupAi({
          clientRequestId: commitRequestIdRef.current,
          group: {
            name: drawerDraft.name.trim(),
            description: drawerDraft.description.trim() || undefined,
            workspacePath: drawerDraft.workspacePath.trim() || undefined,
            ...(drawerDraft.workspacePath.trim() ? { worktreeMode: drawerDraft.worktreeMode } : {}),
            orchestration: orchestrationPayload,
          },
          members: commitMembers,
        })
        const createdCount = resp.createdBots?.length ?? pendingNewBots.length
        toast.add({
          title:
            createdCount > 0
              ? `协作群已创建（并新建 ${createdCount} 位成员）`
              : "协作群已创建",
          type: "success",
        })
        commitRequestIdRef.current = createAiCommitRequestId()
        setPendingDiscardAction(null)
        setGroupEditorMode(null)
        await Promise.all([onRefreshGroups(), onRefreshBots?.()])
        if (resp.group?.id) {
          setSelectedGroupId(resp.group.id)
          setMobileShowDetail(true)
        }
      } else if (groupEditorMode === "create") {
        const resp = await gatewayApi.createBotGroup({
          name: drawerDraft.name.trim(),
          description: drawerDraft.description.trim() || undefined,
          workspacePath: drawerDraft.workspacePath.trim() || undefined,
          ...(drawerDraft.workspacePath.trim() ? { worktreeMode: drawerDraft.worktreeMode } : {}),
          members: membersPayload,
          orchestration: orchestrationPayload,
        })
        toast.add({ title: "协作群已创建", type: "success" })
        setPendingDiscardAction(null)
        setGroupEditorMode(null)
        await onRefreshGroups()
        if (resp.group?.id) {
          setSelectedGroupId(resp.group.id)
          setMobileShowDetail(true)
        }
      } else if (groupEditorMode === "edit" && activeGroup) {
        await gatewayApi.updateBotGroup(activeGroup.id, {
          name: drawerDraft.name.trim(),
          description: drawerDraft.description.trim(),
          workspacePath: drawerDraft.workspacePath.trim() || null,
          ...(drawerDraft.workspacePath.trim() ? { worktreeMode: drawerDraft.worktreeMode } : {}),
          members: membersPayload,
          orchestration: {
            ...(activeGroup.orchestration || {}),
            ...orchestrationPayload,
          },
        })
        isDrawerDirtyRef.current = false
        setDrawerBaseline(drawerDraft)
        setPendingDiscardAction(null)
        toast.add({ title: "群设置已保存", type: "success" })
        await onRefreshGroups()
      }
    } catch (err) {
      if (groupEditorMode === "create" && pendingNewBots.length > 0) {
        const info = parseBotGroupAiCommitError(err)
        setGroupCommitError(info.message)
        toast.add({
          title: "创建群失败",
          description: info.message,
          type: "error",
        })
      } else {
        toast.add({
          title: "保存失败",
          description: err instanceof Error ? err.message : "请检查成员配置或项目目录",
          type: "error",
        })
      }
    } finally {
      setSavingGroup(false)
    }
  }

  async function confirmDeleteGroup() {
    if (!activeGroup || deletingGroup) return
    setDeletingGroup(true)
    try {
      await gatewayApi.deleteBotGroup(activeGroup.id)
      feedCacheRef.current?.delete(activeGroup.id)
      const nextGroupId = resolveNextBotGroupIdAfterDelete(groups, activeGroup.id)
      // 先切换到剩余首群，再刷新列表，避免 activeGroup 经过 null 导致整树卸载重建。
      selectedGroupIdRef.current = nextGroupId
      setSelectedGroupId(nextGroupId)
      toast.add({ title: "已删除协作群", type: "info" })
      setPendingDiscardAction(null)
      setGroupEditorMode(null)
      setMobileShowDetail(false)
      await onRefreshGroups()
    } catch (err) {
      toast.add({
        title: "删除失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setDeletingGroup(false)
    }
  }

  const handleDrawerDraftChange = React.useCallback(
    (updater: React.SetStateAction<BotGroupDraft>) => {
      // 同步标记 dirty，确保执行期后台统计轮询/SSE 刷新不会冲刷刚添加的成员草稿
      isDrawerDirtyRef.current = true
      setGroupCommitError("")
      setDrawerDraft(updater)
    },
    []
  )

  const handleAiDraftHydrated = React.useCallback(() => {
    commitRequestIdRef.current = createAiCommitRequestId()
    setGroupCommitError("")
  }, [])

  const handleCancelDiscardPrompt = React.useCallback(() => {
    setPendingDiscardAction(null)
  }, [])

  const drawerActionsRef = React.useRef({
    handleSaveGroup,
    requestCloseDrawer,
    handleDiscardDrawerEdits,
    handleConfirmDiscardPrompt,
    handleResetContext,
    confirmDeleteGroup,
    handleSaveAndExportBlueprint,
  })
  drawerActionsRef.current = {
    handleSaveGroup,
    requestCloseDrawer,
    handleDiscardDrawerEdits,
    handleConfirmDiscardPrompt,
    handleResetContext,
    confirmDeleteGroup,
    handleSaveAndExportBlueprint,
  }

  const handleDrawerSubmit = React.useCallback(
    (e: React.FormEvent) => drawerActionsRef.current.handleSaveGroup(e),
    []
  )
  const handleDrawerRequestClose = React.useCallback(() => {
    drawerActionsRef.current.requestCloseDrawer()
  }, [])
  const handleDrawerDiscardEdits = React.useCallback(() => {
    drawerActionsRef.current.handleDiscardDrawerEdits()
  }, [])
  const handleDrawerConfirmDiscardPrompt = React.useCallback(() => {
    drawerActionsRef.current.handleConfirmDiscardPrompt()
  }, [])
  const handleDrawerResetContext = React.useCallback(
    () => drawerActionsRef.current.handleResetContext(),
    []
  )
  const handleDrawerDeleteGroup = React.useCallback(
    () => drawerActionsRef.current.confirmDeleteGroup(),
    []
  )
  const handleDrawerSaveAndExportBlueprint = React.useCallback(
    () => drawerActionsRef.current.handleSaveAndExportBlueprint(),
    []
  )
  const handleDrawerSaveAsBlueprint = React.useMemo(
    () =>
      drawerActiveGroup
        ? () =>
            setSaveBlueprintTarget({
              kind: "blueprint",
              groupId: drawerActiveGroup.id,
              groupName: drawerActiveGroup.name,
            })
        : undefined,
    [drawerActiveGroup]
  )

  const isBusy = liveActivities.length > 0
  const reedit = useMessageReedit({
    target: activeGroup?.id,
    running: isBusy,
    blocked: sending,
    draft,
    setDraft: handleDraftChange,
    input: textareaRef,
    stop: async () => {
      if (!activeGroup) return false
      try {
        await gatewayApi.interruptBotGroup(activeGroup.id, { resetSession: true })
        return true
      } catch {
        return false
      }
    },
  })
  const liveByBotId = React.useMemo(
    () => new Map(liveActivities.map((act) => [act.botId, act])),
    [liveActivities]
  )
  const pendingAskItems = React.useMemo(
    () =>
      mergeBotGroupPendingAsks({
        statsPendingAsks: activeGroup?.stats?.pendingAsks,
        statsLatestSeq: activeGroup?.stats?.latestSeq,
        messages,
        lastUserMessageSeq,
      }),
    [activeGroup?.stats?.pendingAsks, activeGroup?.stats?.latestSeq, messages, lastUserMessageSeq]
  )
  const activeAskUserSummary = React.useMemo<BotGroupAskUserSummary>(() => {
    if (pendingAskItems.length === 0) {
      return { count: 0, latestQuestion: "" }
    }
    const latest = pendingAskItems[pendingAskItems.length - 1]
    return {
      count: pendingAskItems.length,
      latestQuestion: latest?.question?.trim() || "",
    }
  }, [pendingAskItems])

  const visiblePauseState = React.useMemo(
    () =>
      resolveVisibleBotGroupPauseState({
        pauseState,
        liveActivityCount: liveActivities.length,
        pendingAskCount: pendingAskItems.length,
        dismissedPauseId: selectedGroupId ? dismissedPauseIdByGroup[selectedGroupId] : null,
      }),
    [
      pauseState,
      liveActivities.length,
      pendingAskItems.length,
      selectedGroupId,
      dismissedPauseIdByGroup,
    ]
  )

  const handleResumePausedGroup = React.useCallback(async () => {
    const groupId = selectedGroupIdRef.current
    const targetPause = visiblePauseState
    if (!groupId || !targetPause || resumingPauseGroupIdsRef.current.has(groupId)) return
    resumingPauseGroupIdsRef.current.add(groupId)
    setResumingPause(true)
    setResumePauseError("")
    try {
      const resp = await gatewayApi.resumeBotGroup(groupId, {
        pauseId: targetPause.id,
        ...(typeof targetPause.taskRootSeq === "number"
          ? { taskRootSeq: targetPause.taskRootSeq }
          : {}),
      })
      if (selectedGroupIdRef.current !== groupId) return
      if (resp.alreadyResumed) {
        setPauseState(resp.pauseState ?? null)
        setResumedPauseSuccess(false)
        toast.add({ title: "协作已在推进中", type: "info" })
      } else {
        setResumedPauseSuccess(true)
        toast.add({ title: "已恢复推进", type: "success" })
      }
      void loadGroupFeed(groupId, true)
    } catch (err) {
      if (selectedGroupIdRef.current !== groupId) return
      const apiErr = err as { status?: number; code?: string; message?: string }
      if (apiErr?.status === 409 || apiErr?.code === "botgroup_already_running") {
        setPauseState(null)
        setResumedPauseSuccess(false)
        setResumePauseError("")
        toast.add({ title: "协作已在推进中", type: "info" })
        void loadGroupFeed(groupId, true)
        return
      }
      const msg =
        apiErr?.status === 400 || apiErr?.code === "botgroup_resume_not_allowed"
          ? apiErr.message || "当前暂停需补充指令或 @指定成员 后继续"
          : "恢复失败，请检查网络后重试"
      setResumePauseError(msg)
    } finally {
      resumingPauseGroupIdsRef.current.delete(groupId)
      if (selectedGroupIdRef.current === groupId) {
        setResumingPause(false)
      }
    }
  }, [visiblePauseState, loadGroupFeed])

  const handleFocusMentionFromPause = React.useCallback(() => {
    setDraft((prev) => {
      if (/(?:^|\s)@$/.test(prev)) return prev
      const sep = prev.length === 0 || /\s$/.test(prev) ? "" : " "
      return `${prev}${sep}@`
    })
    setMentionOpen(true)
    setMentionQuery("")
    setMentionActiveIdx(0)
    window.setTimeout(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus({ preventScroll: true })
      const len = el.value.length
      el.setSelectionRange(len, len)
    }, 0)
  }, [])

  const modelSwitchNotice = React.useMemo(
    () => deriveBotGroupModelSwitchNotice(activeGroup),
    [activeGroup]
  )
  const isModelNoticeDismissed = Boolean(
    activeGroup &&
      modelSwitchNotice &&
      dismissedModelNoticeByGroup[activeGroup.id] === modelSwitchNotice.fingerprint
  )
  const isModelResetBusy = Boolean(
    isBusy || sending || resettingContext || pendingAskItems.length > 0
  )

  async function handleApplyGroupModelNewChat() {
    if (!activeGroup) return
    const targetGroupId = activeGroup.id
    const singleBotId =
      modelSwitchNotice?.members.length === 1 ? modelSwitchNotice.members[0]?.botId : undefined
    try {
      await gatewayApi.interruptBotGroup(
        targetGroupId,
        singleBotId ? { botId: singleBotId, resetSession: true } : { resetSession: true }
      )
      setDismissedModelNoticeByGroup((prev) => {
        if (!prev[targetGroupId]) return prev
        const nextMap = { ...prev }
        delete nextMap[targetGroupId]
        return nextMap
      })
      feedCacheRef.current?.delete(targetGroupId)
      await Promise.all([
        onRefreshGroups(),
        selectedGroupIdRef.current === targetGroupId
          ? loadGroupFeed(targetGroupId, true)
          : Promise.resolve(),
      ])
      toast.add({ title: "已开启新对话，新模型已生效", type: "success" })
    } catch (err) {
      toast.add({
        title: "操作失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
      throw err
    }
  }

  React.useEffect(() => {
    setFocusedPendingAskSeq((prev) =>
      resolveNextFocusedPendingAskSeq({
        items: pendingAskItems,
        currentFocusedSeq: prev,
      })
    )
  }, [pendingAskItems])

  // 将当前已加载激活群的实时流水/消息回写至全局群列表缓存，切走后不回退成页面初载的历史快照。
  const activeGroupStatsRef = React.useRef(activeGroup?.stats)
  activeGroupStatsRef.current = activeGroup?.stats
  React.useEffect(() => {
    if (!onPatchGroupStats) return
    if (!selectedGroupId || loadedGroupId !== selectedGroupId) return
    const patch = buildActiveGroupStatsPatch({
      liveActivities,
      activeLatestMsg,
      askUserSummary: activeAskUserSummary,
      // 旧后端缺省字段时保持本地推导；内容未变时复用引用，避免回写触发循环。
      pendingAsks: activeGroupStatsRef.current?.pendingAsks === undefined
        ? undefined
        : activeGroupStatsRef.current.pendingAsks.length === pendingAskItems.length &&
            pendingAskItems.every((item, i) => item === activeGroupStatsRef.current?.pendingAsks?.[i])
          ? activeGroupStatsRef.current.pendingAsks
          : pendingAskItems,
      latestSeq: latestSeqRef.current,
      existingStats: activeGroupStatsRef.current,
      members: activeGroup?.members,
    })
    onPatchGroupStats(selectedGroupId, patch)
  }, [
    onPatchGroupStats,
    activeGroup?.members,
    selectedGroupId,
    loadedGroupId,
    liveActivities,
    activeLatestMsg,
    activeAskUserSummary,
    pendingAskItems,
  ])

  return (
    <div className="relative flex h-full min-h-0 min-w-0 overflow-hidden">
      <BotGroupListSidebar
        groups={groups}
        loadingGroups={loadingGroups}
        groupError={groupError}
        retryGroups={() => void onRefreshGroups()}
        selectedGroupId={selectedGroupId}
        activeFeedLoaded={loadedGroupId === selectedGroupId}
        mobileShowDetail={mobileShowDetail}
        hasActiveGroup={Boolean(activeGroup)}
        liveActivities={liveActivities}
        activeLatestMsg={activeLatestMsg}
        activeAskUserSummary={activeAskUserSummary}
        onSelectGroup={handleSelectGroupWithGuard}
        onOpenCreateGroup={openCreateGroupDrawer}
        collapsed={groupsCollapsed}
        onToggleCollapsed={toggleGroupsCollapsed}
        onOpenTemplateLibrary={
          onOpenTemplatesView ? () => onOpenTemplatesView({ tab: "blueprints" }) : undefined
        }
      />

      {/* 主群聊工作区 */}
      <section
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col bg-background",
          mobileShowDetail && activeGroup ? "flex" : "hidden md:flex"
        )}
      >
        {!activeGroup ? (
          groups.length === 0 && (groupError || loadingGroups) ? null : groups.length === 0 ? (
            <div className="flex min-h-0 flex-1 overflow-y-auto">
              <BotGroupEmptyTemplateGuide
                hasEnabledProvider={hasEnabledProvider}
                onOpenProviders={onOpenProviders}
                onSelectBlueprintId={(bpId) => setApplyBlueprintId(bpId)}
                onOpenTemplateLibrary={() =>
                  onOpenTemplatesView?.({ tab: "blueprints" })
                }
                onOpenBlankCreate={openCreateGroupDrawer}
              />
            </div>
          ) : (
            <Empty className="m-auto w-full max-w-[380px] gap-3 border-0 px-6 text-center">
              <EmptyHeader className="gap-2">
                <TrailEmptyScenery route="groups" />
                <EmptyTitle className="mt-1 text-[16px] leading-[1.4] font-semibold tracking-[-0.015em] text-foreground">
                  选择一个协作群，或组建新团队
                </EmptyTitle>
                <p className="text-[13px] leading-relaxed text-muted-foreground">
                  从左侧继续对话，或直接开启新的协作
                </p>
              </EmptyHeader>
              <EmptyContent className="mt-1 flex-row flex-wrap items-center justify-center gap-2">
                <Button size="sm" onClick={openCreateGroupDrawer}>
                  <PlusIcon data-icon="inline-start" />
                  新建协作群
                </Button>
                {onOpenTemplatesView && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onOpenTemplatesView({ tab: "blueprints" })}
                  >
                    逛人才市场
                  </Button>
                )}
              </EmptyContent>
            </Empty>
          )
        ) : (
          <>
            {/* 单行极简 52px 顶栏 */}
            <header className="rc-header-fade trail-group-header flex h-[52px] shrink-0 flex-nowrap items-center justify-between gap-2 px-4 py-0 md:px-5 xl:gap-4">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="-ml-1 shrink-0 md:hidden"
                  aria-label="返回协作群列表"
                  onClick={() => setMobileShowDetail(false)}
                >
                  <ArrowLeftIcon />
                </Button>
                {railCollapsed && (() => {
                  const activeLiveStats =
                    loadedGroupId === activeGroup.id
                      ? summarizeBotGroupLiveWorkers(liveActivities, activeGroup.members)
                      : undefined
                  return (
                    <BotGroupHeaderSwitcher
                      groups={groups}
                      activeGroup={activeGroup}
                      activeFeedLoaded={loadedGroupId === activeGroup.id}
                      activeLatestMsg={activeLatestMsg}
                      activeLatestPreview={
                        activeLatestMsg ? extractBotGroupMessagePreview(activeLatestMsg) : undefined
                      }
                      activeAskUserSummary={activeAskUserSummary}
                      activeRunningCount={activeLiveStats?.runningWorkerCount}
                      activeWaitingCount={activeLiveStats?.pendingApprovalCount}
                      activeWaitingInputCount={activeLiveStats?.pendingInputCount}
                      activeQueuedCount={activeLiveStats?.queuedWorkerCount}
                      activeLiveSummary={activeLiveStats?.activeWorkerSummary}
                      onSelectGroup={handleSelectGroupWithGuard}
                      onExpandSidebar={setGroupsExpanded}
                      onOpenCreateGroup={openCreateGroupDrawer}
                      onOpenTemplateLibrary={
                        onOpenTemplatesView
                          ? () => onOpenTemplatesView({ tab: "blueprints" })
                          : undefined
                      }
                    />
                  )
                })()}
                <h2
                  title={activeGroup.name}
                  className={cn(
                    "min-w-0 shrink truncate text-[15px] leading-tight font-semibold tracking-[-0.01em]",
                    railCollapsed && "md:hidden"
                  )}
                >
                  {activeGroup.name}
                </h2>
                {(() => {
                  const orderedMembers = sortMembersByLiveStatus(
                    activeGroup.members,
                    liveByBotId
                  )
                  const visibleMembers = orderedMembers.slice(0, 5)
                  const desktopOverflow = Math.max(0, orderedMembers.length - 5)
                  const mobileOverflow = Math.max(0, orderedMembers.length - 4)
                  return (
                    <div className="trail-members flex items-center gap-1.5">
                      {visibleMembers.map((m, idx) => {
                        const liveAct = liveByBotId.get(m.botId)
                        const isWait =
                          liveAct?.status === "waiting_approval" ||
                          liveAct?.status === "waiting_input" ||
                          liveAct?.pendingInput?.status === "pending"
                        const isQueued = liveAct?.status === "queued"
                        const roleTag = m.isLead ? "负责人" : ""
                        const permTag =
                          !m.isLead && activeGroup.workspacePath?.trim() && m.canWriteFiles
                            ? t("可改文件")
                            : ""
                        const roleLabel = [roleTag ? t(roleTag) : "", permTag]
                          .filter(Boolean)
                          .join(" · ")
                        const skillText =
                          m.skills && m.skills.length > 0
                            ? ` · ${isEnglish ? "Skills" : "技能"}: ${m.skills.map((s) => s.name).join(" / ")}`
                            : ""
                        const baseTitle = `${m.name}${roleLabel ? ` · ${roleLabel}` : ""}${skillText}${m.focus ? ` · ${m.focus}` : ""}${m.model ? ` · ${m.model}` : ""}`
                        const liveTitle = liveAct
                          ? `${baseTitle} · ${
                              liveAct.status === "waiting_input" ||
                              liveAct.pendingInput?.status === "pending"
                                ? t("等待你回答问题")
                                : isWait
                                  ? t("敏感操作待审批")
                                  : isQueued
                                    ? t("排队中")
                                    : isEnglish
                                      ? `Working: ${liveAct.label || "Processing"}`
                                      : `工作中：${liveAct.label || "处理中"}`
                            }${isEnglish ? " (click for details)" : "（点击查看详情）"}`
                          : baseTitle
                        return (
                          <button
                            key={m.botId}
                            type="button"
                            disabled={!liveAct}
                            onClick={() => {
                              if (liveAct) setExpandedLiveBotId(m.botId)
                            }}
                            title={liveTitle}
                            className={cn(
                              "relative rounded-lg transition-[transform,opacity] duration-200",
                              idx >= 4 ? "hidden sm:inline-flex" : "inline-flex",
                              liveAct
                                ? "-translate-y-0.5 cursor-pointer"
                                : liveActivities.length > 0
                                  ? "cursor-default opacity-60 hover:opacity-100"
                                  : "cursor-default"
                            )}
                          >
                            {liveAct && (
                              <span
                                aria-hidden="true"
                                className={cn(
                                  "rc-bg-avatar-ring pointer-events-none absolute -inset-0.5 rounded-lg",
                                  isWait ? "bg-warning/30" : isQueued ? "bg-muted-foreground/25" : "bg-primary/25"
                                )}
                              />
                            )}
                            <BotAvatar
                              avatar={m.avatar}
                              seed={m.botId}
                              size="sm"
                              className={cn(
                                "relative size-6",
                                liveAct &&
                                  (isWait ? "ring-2 ring-warning/80" : isQueued ? "ring-2 ring-muted-foreground/50" : "ring-2 ring-primary/65")
                              )}
                            />
                            {liveAct && (
                              <span
                                aria-hidden="true"
                                className={cn(
                                  "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-[var(--surface-l1-rail)]",
                                  isWait ? "bg-warning" : isQueued ? "bg-muted-foreground" : "bg-primary"
                                )}
                              />
                            )}
                          </button>
                        )
                      })}
                      <Popover open={rosterOpen} onOpenChange={setRosterOpen}>
                        <PopoverTrigger
                          type="button"
                          title={`查看全部 ${orderedMembers.length} 位群成员`}
                          className="inline-flex h-6 items-center gap-1 rounded-full bg-foreground/[0.045] px-2 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground dark:bg-white/[0.055] dark:hover:bg-white/[0.09]"
                        >
                          <span className="trail-roster-total hidden items-center gap-1">
                            <UsersIcon className="size-3" />
                            <span className="tabular-nums">{orderedMembers.length}</span>
                          </span>
                          <span className="inline-flex items-center gap-1 sm:hidden">
                            {mobileOverflow > 0 ? (
                              <span className="tabular-nums">+{mobileOverflow}</span>
                            ) : (
                              <>
                                <UsersIcon className="size-3" />
                                <span className="tabular-nums">{orderedMembers.length}</span>
                              </>
                            )}
                          </span>
                          <span className="hidden items-center gap-1 sm:inline-flex">
                            {desktopOverflow > 0 ? (
                              <span className="tabular-nums">+{desktopOverflow}</span>
                            ) : (
                              <>
                                <UsersIcon className="size-3" />
                                <span className="tabular-nums">{orderedMembers.length}</span>
                              </>
                            )}
                          </span>
                        </PopoverTrigger>
                        <PopoverContent align="start" className="w-80 gap-1.5 p-2">
                          <div className="flex items-center justify-between px-1.5 py-1">
                            <span className="text-xs font-medium text-foreground">
                              群成员花名册（{orderedMembers.length}）
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              点击空闲成员可 @
                            </span>
                          </div>
                          <div className="flex max-h-72 flex-col gap-0.5 overflow-y-auto pr-0.5">
                            {orderedMembers.map((m) => {
                              const liveAct = liveByBotId.get(m.botId)
                              const isWait =
                                liveAct?.status === "waiting_approval" ||
                                liveAct?.status === "waiting_input" ||
                                liveAct?.pendingInput?.status === "pending"
                              return (
                                <div
                                  key={m.botId}
                                  className="group/roster flex w-full items-center gap-1 rounded-md pr-1 transition-colors hover:bg-muted/80"
                                >
                                <button
                                  type="button"
                                  disabled={!liveAct && m.available === false}
                                  onClick={() => {
                                    setRosterOpen(false)
                                    if (liveAct) {
                                      setExpandedLiveBotId(m.botId)
                                    } else if (m.available !== false) {
                                      insertMention(m.name)
                                    }
                                  }}
                                  className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5 text-left"
                                >
                                  <div className="relative shrink-0">
                                    <BotAvatar avatar={m.avatar} seed={m.botId} size="sm" />
                                    {liveAct && (
                                      <span
                                        aria-hidden="true"
                                        className={cn(
                                          "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-popover",
                                          isWait ? "bg-warning" : "bg-primary"
                                        )}
                                      />
                                    )}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                      <span className="truncate text-xs font-medium text-foreground">
                                        {m.name}
                                      </span>
                                      {m.isLead ? (
                                        <Badge
                                          variant="default"
                                          className="h-4 shrink-0 px-1.5 text-[10px] font-medium"
                                        >
                                          负责人
                                        </Badge>
                                      ) : activeGroup.workspacePath?.trim() &&
                                        m.canWriteFiles ? (
                                        <span className="shrink-0 text-[11px] text-muted-foreground">
                                          可改文件
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                      {m.model && (
                                        <span
                                          data-i18n-ignore="true"
                                          className="max-w-[140px] truncate font-mono"
                                        >
                                          {m.model}
                                        </span>
                                      )}
                                      {m.model && <span aria-hidden="true">·</span>}
                                      <span
                                        className={cn(
                                          "truncate",
                                          isWait
                                            ? "font-medium text-warning-foreground"
                                            : liveAct
                                              ? "font-medium text-primary"
                                              : "text-muted-foreground/80"
                                        )}
                                      >
                                        {isWait
                                          ? "待审批"
                                          : liveAct
                                            ? (
                                              <AiShimmerStatus
                                                running
                                                stageKey={liveAct.label || "working"}
                                                label={liveAct.label || "工作中"}
                                              />
                                            )
                                            : "待命"}
                                      </span>
                                    </div>
                                  </div>
                                </button>
                                {m.available !== false && (
                                  <button
                                    type="button"
                                    aria-label={`向 ${m.name} 发起旁聊`}
                                    title={`向 ${m.name} 发起旁聊`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      openSideChatForBot(m.botId)
                                    }}
                                    className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[background-color,color,opacity] hover:bg-foreground/[0.06] hover:text-foreground group-hover/roster:opacity-100 focus-visible:opacity-100"
                                  >
                                    <MessageCircleDashedIcon className="size-3.5" />
                                  </button>
                                )}
                                </div>
                              )
                            })}
                          </div>
                          <div className="pt-1.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 w-full justify-start gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                              onClick={() => {
                                setRosterOpen(false)
                                toggleEditGroupDrawer()
                              }}
                            >
                              <AnimatedSettingsIcon className="size-3.5" />
                              管理成员
                            </Button>
                          </div>
                        </PopoverContent>
                      </Popover>
                    </div>
                  )
                })()}
                {activeGroup.workspacePath && (
                  <BotGroupWorkspaceBadge
                    groupId={activeGroup.id}
                    workspacePath={activeGroup.workspacePath}
                    worktree={activeGroup.worktree}
                    worktreeMode={activeGroup.worktreeMode}
                  />
                )}
              </div>

              <div className="trail-tools flex shrink-0 items-center gap-1">
                <BotGroupInteractionFlowTrigger
                  open={interactionFlowOpen}
                  receiving={interactionFlowReceiving}
                  liveActivities={liveActivities}
                  buttonRef={interactionFlowTriggerRef}
                  onToggle={() => setInteractionFlowOpen((prev) => !prev)}
                />
                <SideChatTriggerButton
                  open={sideChatOpen}
                  hasHistory={sideChat.hasAnyHistoryForPrefix(`botgroup:${activeGroup.id}:`)}
                  generating={sideChat.isAnyGeneratingForPrefix(`botgroup:${activeGroup.id}:`)}
                  onToggle={toggleSideChat}
                />
                <Tooltip>
                  <TooltipTrigger render={
                    <Button variant={filesSheetOpen ? "secondary" : "ghost"} size="icon-sm"
                      aria-label="文件" onClick={openFilesSheetWithGuard}>
                      <AnimatedFolderOpenIcon />
                    </Button>
                  } />
                  <TooltipContent>文件</TooltipContent>
                </Tooltip>
                {activeGroup.workspacePath?.trim() && (
                  <Tooltip>
                    <TooltipTrigger render={
                      <Button className="hidden lg:inline-flex" variant={gitSheetOpen ? "secondary" : "ghost"}
                        size="icon-sm" aria-label="Git 变更" onClick={() => openGitSheetWithGuard()}>
                        <GitBranchIcon />
                      </Button>
                    } />
                    <TooltipContent>Git 变更</TooltipContent>
                  </Tooltip>
                )}
                <Tooltip>
                  <TooltipTrigger render={
                    <Button className="relative hidden lg:inline-flex" variant={taskBoardDrawerOpen ? "secondary" : "ghost"}
                      size="icon-sm" aria-label="任务看板" aria-expanded={taskBoardDrawerOpen}
                      onClick={toggleTaskBoardDrawer}>
                      <KanbanIcon />
                      {(taskBoardByGroup?.[activeGroup.id]?.attentionCount ?? 0) > 0 && <span className="trail-dot" />}
                    </Button>
                  } />
                  <TooltipContent>任务看板</TooltipContent>
                </Tooltip>
                <DropdownMenu>
                  <DropdownMenuTrigger render={
                    <Button variant="ghost" size="icon-sm" className="relative" aria-label="更多操作">
                      <MoreHorizontalIcon />
                      {liveActivities.length || todoBadge?.counts.ready || todoBadge?.counts.interrupted ||
                        activeGroup.scheduleSummary?.runningCount ? (
                        <span className="trail-dot" />
                      ) : (taskBoardByGroup?.[activeGroup.id]?.attentionCount ?? 0) > 0 && (
                        <span className="trail-dot lg:hidden" />
                      )}
                    </Button>
                  } />
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuCheckboxItem checked={processExpanded} onCheckedChange={toggleProcessExpanded}>
                      {processExpanded ? <ListChevronsDownUpIcon /> : <ListChevronsUpDownIcon />}
                      {processExpanded ? "收起过程消息" : "展开过程消息"}
                    </DropdownMenuCheckboxItem>
                    <DropdownMenuItem onClick={() => openSessionsSheetWithGuard()}>
                      <MessageSquareTextIcon />
                      <span>关联会话</span>
                      {liveActivities.length > 0 && (
                        <MetaText className="ml-auto font-mono text-[11px] tabular-nums">
                          {liveActivities.length}
                        </MetaText>
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => openTodos()}>
                      <ListTodoIcon />
                      <span>待办池</span>
                      {(!!todoBadge?.counts.ready || !!todoBadge?.counts.interrupted) && (
                        <span className="ml-auto flex items-center gap-1.5">
                          {!!todoBadge?.counts.ready && (
                            <MetaText className="font-mono text-[11px] tabular-nums">
                              {todoBadge.counts.ready}
                            </MetaText>
                          )}
                          {!!todoBadge?.counts.interrupted && (
                            <span
                              aria-label="已中断"
                              className="size-1.5 rounded-full bg-warning"
                            />
                          )}
                        </span>
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {activeGroup.workspacePath?.trim() && (
                      <DropdownMenuItem className="lg:hidden" onClick={() => openGitSheetWithGuard()}>
                        <GitBranchIcon />
                        Git 变更
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={openSchedulesSheetWithGuard}>
                      <CalendarClockIcon />
                      <span>定时</span>
                      {(activeGroup.scheduleSummary?.runningCount ?? 0) > 0 ? (
                        <span className="ml-auto size-1.5 animate-pulse rounded-full bg-[var(--brand-dot)] motion-reduce:animate-none" />
                      ) : (activeGroup.scheduleSummary?.activeCount ?? 0) > 0 ? (
                        <MetaText className="ml-auto font-mono text-[11px] tabular-nums">
                          {activeGroup.scheduleSummary?.activeCount}
                        </MetaText>
                      ) : null}
                    </DropdownMenuItem>
                    <DropdownMenuItem className="lg:hidden"
                      onClick={toggleTaskBoardDrawer}
                    >
                      <KanbanIcon />
                      <span>任务看板</span>
                      {(taskBoardByGroup?.[activeGroup.id]?.attentionCount ?? 0) > 0 && (
                        <Badge
                          variant="warning"
                          className="ml-auto h-4 px-1 text-[10px] tabular-nums"
                        >
                          {taskBoardByGroup?.[activeGroup.id]?.attentionCount}
                        </Badge>
                      )}
                    </DropdownMenuItem>
                    <WorkspacePluginPanelTriggers inMenu onBeforeOpen={() => closeAllRightDrawers()} />
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={toggleEditGroupDrawer}>
                      <AnimatedSettingsIcon />
                      群设置
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </header>

            <MissingSkillsNoticeBanner
              items={missingSkillsByGroup[activeGroup.id] ?? []}
              targetScope="group"
              targetId={activeGroup.id}
              memberBotIdsByHandle={Object.fromEntries(
                (activeGroup.members ?? [])
                  .filter((m) => Boolean(m.handle && m.botId))
                  .map((m) => [(m.handle || "").trim().toLowerCase(), m.botId])
              )}
              onOpenSkills={onOpenSkills}
              onInstalled={() => void Promise.all([onRefreshGroups(), onRefreshBots?.()])}
              onDismiss={() =>
                setMissingSkillsByGroup((prev) => {
                  const next = { ...prev }
                  delete next[activeGroup.id]
                  return next
                })
              }
            />

            <TargetScheduleStatusStrip
              summary={activeGroup.scheduleSummary}
              onOpenManage={openSchedulesSheetWithGuard}
            />

            <ModelSwitchBanner
              notice={modelSwitchNotice}
              dismissed={isModelNoticeDismissed}
              isBusy={isModelResetBusy}
              onDismiss={() => {
                if (!activeGroup || !modelSwitchNotice) return
                setDismissedModelNoticeByGroup((prev) => ({
                  ...prev,
                  [activeGroup.id]: modelSwitchNotice.fingerprint,
                }))
              }}
              onConfirmReset={handleApplyGroupModelNewChat}
            />

            {/* 对话流滚动完全由 useTailMessageScroller 统一管理，关闭原语锚点吸顶避免新消息把页面弹回开头 */}
            <div className="relative min-h-0 flex-1">
              <BotGroupInteractionFlowPanel
                open={interactionFlowOpen}
                groupId={activeGroup.id}
                messages={visibleMessages}
                members={activeGroup.members}
                liveActivities={visibleLiveActivities}
                loadingInitial={loadingFeed || !feedOwnedByActiveGroup}
                triggerRef={interactionFlowTriggerRef}
                onClose={() => setInteractionFlowOpen(false)}
                onCollapseFinished={triggerInteractionFlowReceiving}
                onJumpToMessage={handleJumpToMessage}
                onSelectLiveDetail={(botId) => setExpandedLiveBotId(botId)}
              />
              <QuickMentionContext.Provider value={quickMention}>
              <EditMessageContext.Provider value={reedit.action}>
              <SynthesisRecoveryProvider groupId={activeGroup.id} active={active}>
              <MessageScrollerProvider key={activeGroup.id} autoScroll={false}>
                <MessageScroller>
                  <MessageScrollerViewport
                    ref={setFeedViewportRef}
                    preserveScrollOnPrepend={false}
                    className="trail-feed py-4"
                  >
                    <MessageScrollerContent className="mx-auto max-w-[720px] gap-3">
                      {visibleMessages.length > 0 && (
                        <div
                          ref={feedOlderSentinelRef}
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
                      ) : hasMoreMessages && feedOwnedByActiveGroup ? (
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
                      ) : loadedOlderMessages && visibleMessages.length > 0 ? (
                        <Marker variant="separator" className="py-1 text-xs">
                          <MarkerContent>已加载全部历史</MarkerContent>
                        </Marker>
                      ) : null}
                      {activeFeedError && (visibleMessages.length > 0 || pendingOutbound.length > 0) && (
                        <StaleCacheBanner
                          error={activeFeedError.error}
                          lastSyncedAtMs={activeFeedSyncedAt}
                          retrying={loadingFeed}
                          onRetry={() => void loadGroupFeed(selectedGroupId, visibleMessages.length > 0)}
                          className="mb-2.5"
                        />
                      )}
                      {(loadingFeed || (!feedOwnedByActiveGroup && !activeFeedError)) && visibleMessages.length === 0 && pendingOutbound.length === 0 ? (
                        <div className="flex flex-col gap-4 py-4">
                          <Skeleton className="h-16 w-2/3 rounded-xl" />
                          <Skeleton className="ml-auto h-12 w-1/2 rounded-xl" />
                          <Skeleton className="h-24 w-3/4 rounded-xl" />
                        </div>
                      ) : activeFeedError && visibleMessages.length === 0 && pendingOutbound.length === 0 ? (
                        <InitialLoadErrorCard
                          error={activeFeedError.error}
                          retrying={loadingFeed}
                          onRetry={() => void loadGroupFeed(selectedGroupId, false)}
                          className="my-auto"
                        />
                      ) : visibleMessages.length === 0 && pendingOutbound.length === 0 ? (
                        <Empty className="my-auto border-0 py-14">
                          <EmptyHeader>
                            <EmptyMedia variant="icon">
                              <UsersIcon />
                            </EmptyMedia>
                            <EmptyTitle>开始群内协作</EmptyTitle>
                            <EmptyDescription>
                              直接描述需求或问题，群成员会按职能自主协作；输入 @ 可指定成员。
                            </EmptyDescription>
                          </EmptyHeader>
                        </Empty>
                      ) : (
                        <>
                          {virtualizedMessages && virtualMsgTopSpacerPx > 0 && (
                            <div
                              aria-hidden="true"
                              data-virtual-spacer="top"
                              className="w-full shrink-0 [overflow-anchor:none]"
                              style={{ height: virtualMsgTopSpacerPx }}
                            />
                          )}
                          {Array.from(
                            {
                              length: Math.max(
                                0,
                                Math.min(visibleMessages.length - 1, virtualMsgEnd) -
                                  Math.max(0, virtualMsgStart) +
                                  1
                              ),
                            },
                            (_, offset) => {
                              const msg =
                                visibleMessages[Math.max(0, virtualMsgStart) + offset]!
                              const isUser = msg.senderType === "user"
                              const isProgress =
                                !isUser &&
                                (msg.kind === "bot_progress" || msg.meta?.progress === true)
                              const hasDelegations =
                                msg.kind !== "stage_event" &&
                                ((!isUser &&
                                  !isProgress &&
                                  Array.isArray(msg.meta?.handoffs) &&
                                  msg.meta.handoffs.length > 0) ||
                                  (isUser &&
                                    ((Array.isArray(msg.meta?.claims) &&
                                      msg.meta.claims.length > 0) ||
                                      (Array.isArray(msg.mentions) &&
                                        msg.mentions.length > 0))))
                              const waitingForUser =
                                msg.kind !== "stage_event" && msg.meta?.askUser === true
                              const askCardState =
                                waitingForUser && !isUser
                                  ? resolveBotGroupAskCardState({
                                      msg,
                                      messages: visibleMessages,
                                      lastUserMessageSeq,
                                    })
                                  : null
                              return (
                                <div
                                  key={msg.seq}
                                  ref={getMessageMeasureRef(String(msg.seq))}
                                  className="min-w-0 shrink-0"
                                >
                                  <ConsoleErrorBoundary
                                    scope="item"
                                    variant="compact"
                                    resetKeys={[activeGroup.id, msg.seq, msg.id ?? "", msg.kind]}
                                  >
                                  <BotGroupMessageRow
                                    callbackTask={callbackTasks.get(msg.seq)}
                                    msg={msg}
                                    groupId={activeGroup.id}
                                    members={stableActiveGroupMembers}
                                    workspaceBound={Boolean(activeGroup.workspacePath?.trim())}
                                    accountDisplayName={accountDisplayName}
                                    processExpanded={processExpanded}
                                    shouldAnimateEnter={
                                      !streamSettledSeqsRef.current.has(msg.seq) &&
                                      initialMaxSeq !== null &&
                                      msg.seq > initialMaxSeq
                                    }
                                    streamSettled={streamSettledSeqsRef.current.has(msg.seq)}
                                    highlighted={highlightedMsgSeq === msg.seq}
                                    userPlugins={userPlugins}
                                    mentionMatcher={activeGroupMentionMatcher}
                                    askCardState={askCardState}
                                    sendingThisAsk={sendingAskSeqs.has(msg.seq)}
                                    dismissingThisAsk={dismissingAskSeqs.has(msg.seq)}
                                    delegationMessages={
                                      hasDelegations ? visibleMessages : undefined
                                    }
                                    delegationLiveActivities={
                                      hasDelegations ? visibleLiveActivities : undefined
                                    }
                                    capturedMemoryEvent={
                                      msg.id ? memoryCapturesByTurnId[msg.id] : undefined
                                    }
                                    onOpenTaskBot={handleOpenTaskBotForRow}
                                    onOpenSessionsSheet={openSessionsSheetForRow}
                                    onOpenGroupFileLink={handleOpenGroupFileLink}
                                    renderGroupFileLink={renderGroupFileLink}
                                    renderGroupMentionToken={renderGroupMentionToken}
                                    onQuickReplyAskUser={handleQuickReplyAskUserForRow}
                                    onPrefillAskUserReply={handlePrefillAskUserReply}
                                    onDismissAskUser={handleDismissAskUserForRow}
                                    onPreviewImage={handlePreviewImageForRow}
                                    onOpenAttachmentViewer={openAttachmentViewer}
                                    onOpenOfficeAttachment={
                                      devOfficePreviewEnabled
                                        ? handleOpenDevOfficeAttachment
                                        : undefined
                                    }
                                    onLocateAttachment={handleLocateAttachmentForRow}
                                    createGroupHrefSource={createGroupHrefSource}
                                    onOpenGroupFile={openGroupFile}
                                    onPreviewHtmlAttachment={handlePreviewHtmlAttachment}
                                    onDownloadHtmlLink={handleDownloadHtmlLink}
                                    onSelectLiveBot={handleSelectLiveBotForRow}
                                    onJumpToMessage={handleJumpToMessage}
                                    onOpenGitSheet={openGitSheetForRow}
                                    onRememberConclusion={handleRememberConclusionForRow}
                                    onTransferMessage={handleTransferMessageForRow}
                                    onQuoteMessage={handleQuoteMessageForRow}
                                    onSideChatQuote={handleSideChatQuoteForRow}
                                  />
                                  </ConsoleErrorBoundary>
                                </div>
                              )
                            }
                          )}
                          {virtualizedMessages && virtualMsgBottomSpacerPx > 0 && (
                            <div
                              aria-hidden="true"
                              data-virtual-spacer="bottom"
                              className="w-full shrink-0 [overflow-anchor:none]"
                              style={{ height: virtualMsgBottomSpacerPx }}
                            />
                          )}
                        </>
                      )}
                      {!historyFeed.detached && feedOwnedByActiveGroup && orderedVisibleStreams.length > 0 && (
                        <div
                          data-stream-group="true"
                          data-stream-dense={orderedVisibleStreams.length >= 3 ? "true" : undefined}
                          className="flex min-w-0 flex-col gap-6"
                        >
                          {orderedVisibleStreams.map((streamItem) => {
                            const liveAct = liveActivityByTurnId.get(streamItem.turnId)
                            const latestStep = liveAct?.steps?.[liveAct.steps.length - 1]
                            const activeToolLabel =
                              latestStep && latestStep.status === "running" && latestStep.title
                                ? latestStep.title
                                : undefined
                            return (
                              <BotGroupStreamingMessageRow
                                key={`stream:${streamItem.turnId}`}
                                item={streamItem}
                                groupId={activeGroup.id}
                                members={stableActiveGroupMembers}
                                dense={orderedVisibleStreams.length >= 3}
                                activeToolLabel={activeToolLabel}
                                mentionMatcher={activeGroupMentionMatcher}
                                onOpenGroupFileLink={handleOpenGroupFileLink}
                                renderGroupFileLink={renderGroupFileLink}
                                renderGroupMentionToken={renderGroupMentionToken}
                              />
                            )
                          })}
                        </div>
                      )}
                      {historyFeed.detached && (
                        <button className="mx-auto mb-12 text-sm text-muted-foreground hover:text-foreground"
                          disabled={historyFeed.loading || loadingFeed} onClick={historyFeed.loadNewer}>
                          {historyFeed.loading ? t("加载中…") : t("加载后续消息")}
                        </button>
                      )}
                      {pendingOutbound
                        .filter((entry) => entry.groupId === activeGroup.id)
                        .map((entry) => (
                          <BotGroupPendingUserMessageRow
                            key={entry.localId}
                            item={entry}
                            members={activeGroup.members}
                            sending={sending}
                            onRetry={handleRetryPendingOutbound}
                            onEditToDraft={handleEditFailedOutbound}
                            onDismiss={handleDismissFailedOutbound}
                          />
                        ))}
                    </MessageScrollerContent>
                  </MessageScrollerViewport>
                  {active && feedOwnedByActiveGroup && (
                    <BotGroupDemandRail key={activeGroup.id} groupId={activeGroup.id} viewport={feedViewportNode}
                      hidden={!!(groupEditorMode || filesSheetOpen || rosterOpen || schedulesSheetOpen ||
                        sessionsSheetOpen || gitSheetOpen || todoOpen || taskBoardDrawerOpen || sideChatOpen || previewImage)}
                      messages={visibleMessages} live={!historyFeed.detached} jump={handleJumpToMessage} />
                  )}
                  {historyFeed.detached
                    ? <HistoryButtons unread={historyFeed.unread} busy={loadingFeed} onReturn={() => returnLatest()} />
                    : (
                      <MessageScrollerButton
                        hasLiveStream={orderedVisibleStreams.length > 0}
                        onClick={() => requestScrollToBottom()}
                      />
                    )}
                </MessageScroller>
              </MessageScrollerProvider>
              </SynthesisRecoveryProvider>
              </EditMessageContext.Provider>
              </QuickMentionContext.Provider>
            </div>

            {/* 底部实时灵动协作胶囊（与发送过渡胶囊共用同一槽位） */}
            {liveActivities.length > 0 ? (
              <BotGroupLiveWorkCards
                activities={liveActivities}
                members={stableActiveGroupMembers}
                streamingTurnIds={streamingTurnIds}
                expandedBotId={expandedLiveBotId}
                defaultExpanded={processExpanded}
                onSelectBot={(botId) => setExpandedLiveBotId(botId)}
                onSideChatMember={(botId) => openSideChatForBot(botId)}
                onClearExpanded={() => setExpandedLiveBotId(null)}
                onExpandedChange={setLiveWorkCardsExpanded}
                onInterrupt={handleInterrupt}
                onInterruptBot={handleInterruptBot}
              />
            ) : (() => {
              const activePending = [...pendingOutbound]
                .reverse()
                .find((entry) => entry.groupId === activeGroup.id && !entry.failed)
              if (sending && activePending) {
                return (
                  <BotGroupDispatchStatusCapsule
                    label={
                      activePending.uploadingAttachments
                        ? "正在上传附件并发送…"
                        : "正在发送并路由给群成员…"
                    }
                    spinning
                  />
                )
              }
              if (dispatchHandoff && dispatchHandoff.groupId === activeGroup.id) {
                const names = dispatchHandoff.targetNames
                const summary =
                  names.length === 0
                    ? "成员"
                    : names.length === 1
                      ? names[0]!
                      : names.length === 2
                        ? `${names[0]} · ${names[1]}`
                        : `${names[0]} 等 ${names.length} 位`
                if (dispatchHandoff.allDeferred) {
                  return (
                    <BotGroupDispatchStatusCapsule
                      label={`已为 ${summary} 排入本轮之后处理`}
                      spinning={false}
                    />
                  )
                }
                if (dispatchHandoff.timedOut) {
                  return (
                    <BotGroupDispatchStatusCapsule
                      label="已送达，暂未收到实时状态 · 点此刷新"
                      spinning={false}
                      timedOut
                      onRefresh={() => void loadGroupFeed(activeGroup.id, true)}
                    />
                  )
                }
                return (
                  <BotGroupDispatchStatusCapsule
                    label={`已派发，正在唤醒 ${summary}…`}
                    spinning
                  />
                )
              }
              return null
            })()}

            {/* 底部极简输入区 */}
            <div className="trail-composer mx-auto w-[calc(100%-40px)] max-w-[720px] shrink-0 pt-1 pb-[18px]">
              {(() => {
                const waitingInputs = liveActivities.filter(
                  (act) =>
                    act.pendingInput &&
                    (!act.pendingInput.status || act.pendingInput.status === "pending")
                )
                if (waitingInputs.length === 0) return null
                return (
                  <div className="mb-2 flex flex-col gap-2">
                    {waitingInputs.map((act) => {
                      const req = act.pendingInput!
                      return (
                        <SessionInputRequestCard
                          key={req.id}
                          request={req}
                          actorName={act.botName}
                          badgeLabel="待你回答"
                          onSubmitResolve={async (requestId, answers, opts) => {
                            await gatewayApi.resolveBotGroupInput(
                              activeGroup.id,
                              requestId,
                              answers,
                              opts
                            )
                          }}
                          onResolved={() => {
                            const targetGroupId = selectedGroupIdRef.current
                            if (targetGroupId) {
                              syncOrMarkDirtyGroup(targetGroupId)
                            }
                          }}
                        />
                      )
                    })}
                  </div>
                )
              })()}
              <ChatApprovalBar
                className="mb-2"
                items={liveActivities
                  .filter((act) => act.status === "waiting_approval")
                  .map((act): ChatApprovalItem => {
                    const member = activeGroup.members.find((m) => m.botId === act.botId)
                    const pending = act.pendingApproval
                    return {
                      id: pending?.id || `${act.botId}-${act.sessionId || "wait"}`,
                      actorName: act.botName,
                      actorAvatar: act.avatar ?? member?.avatar,
                      actorSeed: act.botId,
                      reason: pending?.reason || "请求执行敏感操作，确认后继续",
                      summary: pending?.summary || act.label || "待审批操作",
                      allowAlways: Boolean(
                        pending &&
                          (!pending.allowedDecisions ||
                            pending.allowedDecisions.includes("always"))
                      ),
                      canResolve: Boolean(pending),
                      onResolve: async (decision) => {
                        if (!pending) return
                        await handleResolveGroupApproval(pending.sessionId, pending.id, decision)
                      },
                    }
                  })}
              />
              {!(liveActivities.length > 0 && liveWorkCardsExpanded) && (
                <BotGroupLivePlanDock
                  activities={liveActivities}
                  members={activeGroup.members}
                  state={groupPlanState}
                  onDispatch={dispatchGroupPlan}
                  className="mb-2"
                />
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
              <BotGroupPendingAskBar
                items={pendingAskItems}
                focusedSeq={focusedPendingAskSeq}
                onFocusSeq={(seq) => setFocusedPendingAskSeq(seq)}
                onLocateSeq={(seq) => {
                  setFocusedPendingAskSeq(seq)
                  void handleJumpToMessage(seq)
                }}
              />
              <BotGroupPauseStatusBar
                pauseState={visiblePauseState}
                submitting={resumingPause}
                resumedSuccess={resumedPauseSuccess}
                errorMessage={resumePauseError}
                onResume={() => void handleResumePausedGroup()}
                onMentionMember={handleFocusMentionFromPause}
                onDismiss={(pauseId) => {
                  if (!selectedGroupId) return
                  setDismissedPauseIdByGroup((prev) => ({
                    ...prev,
                    [selectedGroupId]: pauseId,
                  }))
                }}
              />
              <BotGroupActiveInputStrip
                entries={activeGroupInputs}
                onDismiss={(inputKey) => {
                  if (!activeGroup) return
                  setActiveInputsByGroup((prev) => ({
                    ...prev,
                    [activeGroup.id]: (prev[activeGroup.id] ?? []).filter(
                      (i) => (i.inputId || i.clientInputId) !== inputKey
                    ),
                  }))
                }}
              />
              <BotGroupSteerPreviewBar
                busyMentionedMembers={busyMentionedMembers}
                preferQueue={preferQueueInsteadOfSteer}
                onTogglePreferQueue={() => setPreferQueueInsteadOfSteer((prev) => !prev)}
                onAskSideChat={(targetBotId) => {
                  const targetMember = busyMentionedMembers.find((m) => m.botId === targetBotId)
                  const carried = stripLeadingMentionForSideChat(draft, targetMember)
                  openSideChatForBot(targetBotId, carried ? { draft: carried } : undefined)
                }}
              />
              <div className="relative">
                {mentionOpen && mentionCandidates.length > 0 && (
                  <div
                    ref={mentionListRef}
                    onWheel={() => {
                      mentionNavByKeyboardRef.current = false
                    }}
                    onMouseMove={(e) => {
                      const last = mentionLastPointerRef.current
                      if (!last) {
                        mentionLastPointerRef.current = { x: e.clientX, y: e.clientY }
                        return
                      }
                      if (
                        Math.abs(e.clientX - last.x) > 1 ||
                        Math.abs(e.clientY - last.y) > 1
                      ) {
                        mentionLastPointerRef.current = { x: e.clientX, y: e.clientY }
                        mentionNavByKeyboardRef.current = false
                      }
                    }}
                    className="rc-mention-popover-enter absolute bottom-full left-0 z-20 mb-1.5 max-h-52 w-fit min-w-[260px] max-w-[min(420px,100%)] overflow-y-auto rounded-[var(--radius-xl)] bg-[var(--surface-l4)] p-1 shadow-[var(--rc-elev-l4)]"
                  >
                    {mentionCandidates.map((item, idx) => {
                      const activeItem = idx === (mentionActiveIdx % mentionCandidates.length)
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-mention-active={activeItem ? "true" : undefined}
                          onMouseEnter={(e) => {
                            const last = mentionLastPointerRef.current
                            const moved =
                              Boolean(last) &&
                              (Math.abs(e.clientX - last!.x) > 1 ||
                                Math.abs(e.clientY - last!.y) > 1)
                            mentionLastPointerRef.current = { x: e.clientX, y: e.clientY }
                            // 键盘方向键滚动列表时若指针未发生真实位移，忽略滚动引起的被动 mouseEnter，避免抢回高亮
                            if (mentionNavByKeyboardRef.current && !moved) return
                            mentionNavByKeyboardRef.current = false
                            setMentionActiveIdx(idx)
                          }}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => insertMention(item.insertLabel)}
                          className={cn(
                            "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors",
                            activeItem
                              ? "bg-[color-mix(in_srgb,var(--primary)_12%,var(--surface-l4))] text-foreground shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--primary)_28%,transparent)] dark:bg-[color-mix(in_srgb,var(--primary)_18%,var(--surface-l4))] dark:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--primary)_38%,transparent)]"
                              : "text-foreground/90 hover:bg-foreground/[0.06] dark:hover:bg-white/[0.08]"
                          )}
                        >
                          {item.id !== "__all__" ? (
                            <BotAvatar
                              avatar={item.avatar}
                              seed={item.id}
                              size="xs"
                              preferStatic
                            />
                          ) : (
                            <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                              <UsersIcon className="size-3" />
                            </span>
                          )}
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span className="truncate font-medium">{item.name}</span>
                            {item.role && (
                              <span
                                className={cn(
                                  "shrink-0 text-[11px]",
                                  activeItem ? "text-foreground/75" : "text-muted-foreground"
                                )}
                              >
                                {item.role}
                              </span>
                            )}
                            {(item.model || item.provider) && (
                              <span
                                className={cn(
                                  "hidden min-w-0 items-center gap-1 truncate text-[11px] sm:inline-flex",
                                  activeItem ? "text-foreground/75" : "text-muted-foreground"
                                )}
                              >
                                <ModelBrandIcon
                                  provider={item.provider}
                                  modelId={item.model}
                                  size={11}
                                />
                                <span data-i18n-ignore="true" className="truncate font-mono">
                                  {item.model || item.provider}
                                </span>
                              </span>
                            )}
                          </div>
                          {item.id !== "__all__" && busyBotIdSet.has(item.id) && (
                            <Badge
                              variant={item.canSteer ? "info" : "default"}
                              className="h-4.5 shrink-0 px-1.5 text-[10px]"
                            >
                              {item.canSteer ? "执行中 · 可中途追加" : "执行中 · 将排队"}
                            </Badge>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}

                {forgetQuery && activeGroup && (
                  <div className="mb-2">
                    <ChatForgetCandidatesCapsule
                      query={forgetQuery}
                      channel="botgroup"
                      groupId={activeGroup.id}
                      onDismiss={() => setForgetQuery(null)}
                    />
                  </div>
                )}

                <ChatRememberDialog
                  open={Boolean(rememberTarget)}
                  initialRawText={rememberTarget?.rawText ?? ""}
                  channel="botgroup"
                  groupId={activeGroup?.id}
                  messageId={rememberTarget?.messageId}
                  botId={rememberTarget?.botId}
                  onOpenChange={(open) => {
                    if (!open) setRememberTarget(null)
                  }}
                />

                {reedit.bar}
                {(() => {
                  const activeGroupQuote = getQuoteDraftForTarget(
                    quoteDrafts,
                    "botgroup",
                    activeGroup.id
                  )
                  if (!activeGroupQuote) return null
                  return (
                    <MessageQuoteDraftBar
                      quote={activeGroupQuote}
                      onCancel={() =>
                        setQuoteDrafts((prev) =>
                          clearQuoteDraftForTarget(prev, "botgroup", activeGroup.id)
                        )
                      }
                      className="mb-1.5"
                    />
                  )
                })()}
                {pendingAskReply && (
                  <div
                    data-testid="botgroup-ask-reply-binding-bar"
                    className="mb-1.5 flex items-center justify-between gap-2 rounded-xl bg-warning-soft px-3 py-1.5 text-xs text-warning-foreground"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <CornerDownRightIcon className="size-3.5 shrink-0" />
                      <span className="truncate font-medium">
                        {pendingAskReply.senderName
                          ? `正在补充回复 ${pendingAskReply.senderName}`
                          : "正在补充回复待拍板"}
                      </span>
                      {pendingAskReply.question?.trim() && (
                        <span className="hidden min-w-0 truncate opacity-80 sm:inline">
                          · {pendingAskReply.question.replace(/\s+/g, " ").trim()}
                        </span>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      data-testid="botgroup-ask-reply-clear-btn"
                      aria-label="取消关联"
                      className="shrink-0 text-warning-foreground hover:bg-warning/15 hover:text-warning-foreground"
                      onClick={() => {
                        setPendingAskReply(null)
                        pendingAskHadTextRef.current = false
                        textareaRef.current?.focus()
                      }}
                    >
                      <XIcon />
                    </Button>
                  </div>
                )}
                <ConsoleErrorBoundary
                  scope="composer"
                  variant="inline"
                  resetKeys={[activeGroup.id]}
                  getDraftText={getDraftText}
                >
                <ComposerShell
                  busy={isBusy}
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
                        textarea: textareaRef.current,
                        currentDraft: draft,
                        folderPaths,
                        setDraft: handleDraftChange,
                      })
                    }
                    if (attachmentFiles.length > 0) appendFiles(attachmentFiles)
                  }}
                >
                <InputGroup
                  className="h-auto flex-col items-stretch border-0 bg-transparent shadow-none ring-0 focus-within:border-transparent focus-within:ring-0 has-[[data-slot=input-group-control]:focus-visible]:shadow-none dark:bg-transparent"
                >
                  <BotGroupMentionComposerInput
                    key={activeGroup.id}
                    members={activeGroup.members}
                    querying={mentionOpen}
                    ref={textareaRef}
                    value={draft}
                    onChange={handleDraftChange}
                    onCompositionStart={sendReadyPulse.onCompositionStart}
                    onCompositionEnd={(e) =>
                      sendReadyPulse.onCompositionEnd(
                        (e.currentTarget.textContent || "").trim().length > 0 ||
                          pendingFiles.length > 0
                      )
                    }
                    onDismiss={() => setMentionOpen(false)}
                    onPaste={handlePaste}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (mentionOpen && mentionCandidates.length > 0) {
                        if (e.key === "ArrowDown") {
                          e.preventDefault()
                          mentionNavByKeyboardRef.current = true
                          setMentionActiveIdx((prev) => (prev + 1) % mentionCandidates.length)
                          return
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault()
                          mentionNavByKeyboardRef.current = true
                          setMentionActiveIdx(
                            (prev) =>
                              (prev - 1 + mentionCandidates.length) % mentionCandidates.length
                          )
                          return
                        }
                        if (
                          (e.key === "Enter" || e.key === "Tab") &&
                          !e.shiftKey &&
                          !e.nativeEvent.isComposing
                        ) {
                          e.preventDefault()
                          const picked =
                            mentionCandidates[mentionActiveIdx % mentionCandidates.length]
                          if (picked) insertMention(picked.insertLabel)
                          return
                        }
                      }
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        handleSend()
                      } else if (e.key === "Escape") {
                        mentionNavByKeyboardRef.current = false
                        setMentionOpen(false)
                      }
                    }}
                    placeholder={
                      isBusy
                        ? "有成员正在执行中：直接发送不打断在途任务，其他空闲成员可响应"
                        : "发消息，@ 提及成员"
                    }
                    className="max-h-36 min-h-11 resize-none px-4 pt-3 pb-1 text-[14px] leading-[22px] tracking-normal md:min-h-14 md:pt-[18px]"
                  />
                  <ComposerUrlStrip text={draft} />
                <InputGroupAddon align="block-end" className="justify-between px-3 pb-2.5">
                    <div className="flex items-center gap-1">
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              onClick={() => fileInputRef.current?.click()}
                              aria-label="添加附件"
                            />
                          }
                        >
                          <PaperclipIcon />
                        </TooltipTrigger>
                        <TooltipContent side="top">添加附件（最多 20 个）</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              data-testid="botgroup-mention-button"
                              aria-label="提及成员"
                              aria-expanded={mentionOpen}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={handleMentionButtonClick}
                              className={cn(mentionOpen && "bg-accent text-accent-foreground")}
                            />
                          }
                        >
                          <AtSignIcon />
                        </TooltipTrigger>
                        <TooltipContent side="top">提及成员（@）</TooltipContent>
                      </Tooltip>
                      <ComposerToolbarPluginTriggers disabled={sending} />
                      <BuiltinToolSlot
                        slot="dev.composer.templates"
                        activeShell="dev"
                        hasDraft={Boolean(draft.trim())}
                        onInsertPrompt={(text, mode) =>
                          setDraft((prev) =>
                            mode === "append" && prev.trim() ? `${prev.trim()}\n${text}` : text
                          )
                        }
                      />
                    </div>

                    {(() => {
                      const hasDraftOrFiles = Boolean(draft.trim()) || pendingFiles.length > 0
                      const showStopOnly = isBusy && !hasDraftOrFiles
                      return (
                        <div className="flex items-center gap-1.5">
                          {!showStopOnly && (
                            <BuiltinToolSlot
                              slot="dev.composer.voice"
                              activeShell="dev"
                              onTranscript={(text) =>
                                setDraft((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text))
                              }
                            />
                          )}
                          {!showStopOnly && isBusy && (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="secondary"
                                    disabled={!hasDraftOrFiles || sending}
                                    onClick={() => void handleSend({ interrupt: true })}
                                    className="rc-composer-aux-enter h-7 border-destructive/35 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                                  />
                                }
                              >
                                <SquareIcon className="mr-1 size-3 fill-current" />
                                打断并新开
                              </TooltipTrigger>
                              <TooltipContent side="top">
                                强制打断当前在途成员，开启新会话处理本条消息
                              </TooltipContent>
                            </Tooltip>
                          )}
                          <MorphButton
                            size="icon-sm"
                            variant={showStopOnly ? "destructive" : "default"}
                            stateKey={showStopOnly ? "stop" : sending ? "sending" : "send"}
                            disabled={showStopOnly ? false : !hasDraftOrFiles || sending}
                            onClick={showStopOnly ? handleInterrupt : () => void handleSend()}
                            className={!showStopOnly ? sendReadyPulse.pulseClassName || undefined : undefined}
                            title={
                              showStopOnly
                                ? "强制打断当前协作"
                                : hasSteerableBusyMention && !preferQueueInsteadOfSteer
                                  ? "中途追加要求"
                                  : isBusy
                                    ? "发送消息（不打断进行中的成员）"
                                    : "发送消息"
                            }
                            aria-label={showStopOnly ? "强制打断当前协作" : "发送消息"}
                          >
                            {showStopOnly ? (
                              <SquareIcon />
                            ) : sending ? (
                              <Spinner />
                            ) : (
                              <ArrowUpIcon className={sendFeedback.launchClassName || undefined} />
                            )}
                          </MorphButton>
                        </div>
                      )
                    })()}
                  </InputGroupAddon>
                </InputGroup>
                </ComposerShell>
                </ConsoleErrorBoundary>
              </div>
            </div>
          </>
        )}
      </section>

      {activeGroup && activeSideChatTargetMember && (
        <SideChatDrawer
          open={sideChatOpen}
          scopeType="botgroup"
          targetName={activeSideChatTargetMember.name}
          targetBotId={activeSideChatTargetMember.botId}
          targetAvatar={activeSideChatTargetMember.avatar}
          targetBusy={activeSideChatTargetMember.busy}
          groupMembers={sideChatGroupMembers}
          hasHistoryForBot={(botId) =>
            sideChat.hasAnyHistoryForPrefix(`botgroup:${activeGroup.id}:${botId}`)
          }
          onSelectGroupMember={(botId) => {
            setSideChatTargetByGroup((prev) => ({ ...prev, [activeGroup.id]: botId }))
            setSideChatFocusSignal((n) => n + 1)
          }}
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
          onInsertReply={handleSideChatCarryOverToMainline}
          onMovePromptToMainline={handleSideChatCarryOverToMainline}
          onSelectThread={sideChat.selectThread}
          onNewThread={sideChat.startNewThread}
          onRequestDeleteThread={sideChat.requestDeleteThread}
          onDismissWindowTrimNotice={sideChat.dismissWindowTrimNotice}
          onOpenHistory={sideChat.openHistory}
          modelPreference={sideChatModelPref.preference}
          onModelPreferenceChange={sideChatModelPref.setPreference}
        />
      )}

      {activeGroup && active && <BotGroupTodoDrawer key={activeGroup.id} group={activeGroup.id} drafts={todoDrafts} open={todoOpen}
        signal={todoRefresh} change={todoBadge} publish={publishTodo} close={()=>{setTodoOpen(false);writeBotGroupRightDrawerPref(null)}} settings={toggleEditGroupDrawer} jump={handleJumpToMessage}/>}
      {activeGroup && (
        <TaskBoardGroupDrawer
          open={taskBoardDrawerOpen}
          groupId={activeGroup.id}
          refreshSignal={taskBoardRefreshSignal}
          onClose={() => {
            setTaskBoardDrawerOpen(false)
            writeBotGroupRightDrawerPref(null)
          }}
          onOpenGlobalBoard={(gid) => {
            setTaskBoardDrawerOpen(false)
            writeBotGroupRightDrawerPref(null)
            onOpenGlobalTaskBoard?.(gid)
          }}
          onJumpToMessage={(seq, fallbackSeq) => {
            void handleJumpToMessage(seq, fallbackSeq)
          }}
          onBadgeSync={() => onTaskBoardBadgeSyncRef.current?.()}
        />
      )}

      {/* 群文件查看与下载抽屉（插件关闭时原生 BotGroupFilesSheet，开启时渐进增强自动整理与精修宽抽屉） */}
      {activeGroup && (
        <BotGroupCuratedFilesHost
          open={filesSheetOpen}
          onOpenChange={(nextOpen) => {
            setFilesSheetOpen(nextOpen)
            if (!nextOpen) {
              setCuratedInitialTarget(null)
              writeBotGroupRightDrawerPref(null)
            }
          }}
          groupId={activeGroup.id}
          groupName={activeGroup.name}
          workspacePath={activeGroup.workspacePath}
          initialFile={filesInitialTarget}
          curatedInitialTarget={curatedInitialTarget}
          onOpenFileLink={handleOpenGroupFileLink}
          onFillGroupPrompt={(prompt) => {
            setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${prompt}` : prompt))
          }}
        />
      )}

      {activeGroup && (
        <BotGroupSchedulesSheet
          open={schedulesSheetOpen}
          onOpenChange={(nextOpen) => {
            setSchedulesSheetOpen(nextOpen)
            if (!nextOpen) writeBotGroupRightDrawerPref(null)
          }}
          groupId={activeGroup.id}
          groupName={activeGroup.name}
          members={activeGroup.members}
          onChanged={() => {
            void onRefreshGroups()
          }}
        />
      )}

      {/* 群内「会话集合」审计抽屉 */}
      {activeGroup && (
        <BotGroupSessionsSheet
          open={sessionsSheetOpen}
          onOpenChange={(nextOpen) => {
            setSessionsSheetOpen(nextOpen)
            if (!nextOpen) writeBotGroupRightDrawerPref(null)
          }}
          groupId={activeGroup.id}
          groupName={activeGroup.name}
          members={activeGroup.members}
          initialSessionId={sessionsInitialId}
          hasLiveActivity={loadedGroupId === activeGroup.id && isBusy}
        />
      )}

      {/* 复用只读 WorkspaceGitSheet 查看群工作区变更与提交 Diff */}
      {activeGroup?.workspacePath?.trim() && botGroupGitApi && (
        <WorkspaceGitSheet
          open={gitSheetOpen}
          onOpenChange={(nextOpen) => {
            setGitSheetOpen(nextOpen)
            if (!nextOpen) writeBotGroupRightDrawerPref(null)
          }}
          workspacePath={activeGroup.workspacePath.trim()}
          gitApi={botGroupGitApi}
          readOnly
          initialSelection={gitInitialSelection}
        />
      )}

      {/* 右侧推入式群资料与设置侧栏（编辑 / 新建同源复用） */}
      <BotGroupSettingsDrawer
        open={groupEditorMode !== null}
        mode={groupEditorMode === "create" ? "create" : "edit"}
        activeGroup={drawerActiveGroup}
        allBots={allBots}
        draft={drawerDraft}
        isDirty={isDrawerDirty}
        savingGroup={savingGroup}
        resettingContext={resettingContext}
        deletingGroup={deletingGroup}
        liveActivities={liveActivities}
        modelCatalog={modelCatalog}
        routeProviders={routeProviders}
        globalGroupSettings={globalGroupSettings}
        recentWorkspaces={recentGroupWorkspaces}
        pendingDiscardAction={pendingDiscardAction}
        commitErrorMessage={groupCommitError}
        onDraftChange={handleDrawerDraftChange}
        onAiDraftHydrated={handleAiDraftHydrated}
        onSubmit={handleDrawerSubmit}
        onRequestClose={handleDrawerRequestClose}
        onDiscardEdits={handleDrawerDiscardEdits}
        onCancelDiscardPrompt={handleCancelDiscardPrompt}
        onConfirmDiscardPrompt={handleDrawerConfirmDiscardPrompt}
        onResetContext={handleDrawerResetContext}
        onDeleteGroup={handleDrawerDeleteGroup}
        onSaveAsBlueprint={handleDrawerSaveAsBlueprint}
        onSaveAndExportBlueprint={handleDrawerSaveAndExportBlueprint}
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

      <HtmlPreviewDialog
        browser={htmlBrowser}
        open={htmlPreview.open}
        onOpenChange={(open) => {
          if (!open) {
            htmlPreviewEpoch.cancel()
            setHtmlPreview((prev) => ({ ...prev, open: false, loading: false, assets: null, partial: false }))
          }
        }}
        fileName={htmlPreview.fileName}
        pathLabel={htmlPreview.pathLabel}
        htmlContent={htmlPreview.content}
        previewAssets={htmlPreview.assets}
        previewPartial={htmlPreview.partial}
        loading={htmlPreview.loading}
        error={htmlPreview.error}
        downloading={htmlDownloading}
        onDownload={htmlPreview.source ? handleDownloadActiveHtml : undefined}
        onCommentInGroup={activeGroup ? handleCommentHtmlInGroup : undefined}
      />

      {accessDialog}
      <PluginFileViewerDialog
        open={Boolean(pluginViewerModal)}
        onOpenChange={(next) => {
          if (!next) setPluginViewerModal(null)
        }}
        source={pluginViewerModal?.source ?? null}
        initialViewerKey={pluginViewerModal?.viewerKey}
        initialMode={pluginViewerModal?.mode ?? "canvas"}
      />

      <BlueprintApplyDialog
        open={Boolean(applyBlueprintId)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setApplyBlueprintId(null)
        }}
        blueprintId={applyBlueprintId ?? undefined}
        existingGroups={groups}
        allBotsCount={allBots.length}
        recentWorkspaces={recentGroupWorkspaces}
        onOpenProviders={onOpenProviders}
        onApplied={(result) => {
          void Promise.all([onRefreshGroups(), onRefreshBots?.()]).then(() => {
            setSelectedGroupId(result.group.id)
            setMobileShowDetail(true)
            if (result.missingSkills?.length > 0) {
              setMissingSkillsByGroup((prev) => ({
                ...prev,
                [result.group.id]: result.missingSkills,
              }))
            }
          })
        }}
      />

      <SaveTemplateDialog
        open={Boolean(saveBlueprintTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setSaveBlueprintTarget(null)
        }}
        target={saveBlueprintTarget}
        onSaved={(saved) => {
          notifyTemplatesChanged()
          onOpenTemplatesView?.({
            tab: saved.kind,
            source: "custom",
            selectedId: saved.id,
          })
        }}
      />

      <DevOfficePreviewHost
        request={devPreviewReq}
        onClose={() => setDevPreviewReq(null)}
        sourceKind="botgroup"
        sourceId={activeGroup?.id}
        onOpenAllGroupFiles={(fileName) => {
          setPendingDiscardAction(null)
          setFilesInitialTarget(null)
          setCuratedInitialTarget({ fileName })
          closeAllRightDrawers("files")
          setFilesSheetOpen(true)
          writeBotGroupRightDrawerPref("files")
        }}
        onApplyPrecisionEdit={({ prompt }) => {
          setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${prompt}` : prompt))
          toast.add({ title: "已将标记修改意见填入输入框", type: "success" })
        }}
      />

      <BotGroupTransferDialog
        open={Boolean(transferSource)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setTransferSource(null)
        }}
        source={transferSource}
        groups={groups}
        onOpenCreateGroup={openCreateGroupDrawer}
        onTransferred={(targetGroupId) => {
          void onRefreshGroups().then(() => {
            setSelectedGroupId(targetGroupId)
            setMobileShowDetail(true)
          })
        }}
      />

    </div>
  )
}
