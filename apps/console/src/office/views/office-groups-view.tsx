import * as React from "react"
import { AlertTriangleIcon, ArrowDownIcon } from "lucide-react"
import type { MentionEditor } from "@/components/botgroup-mention-composer-input"
import {
  applyMentionSelectionAtCaret,
  buildBotGroupMentionMatcher,
} from "@/lib/botgroup-mention-matcher"
import { useBuiltinCapabilityEnabled } from "@/components/plugins/builtin-tool-slots"
import { Spinner } from "@/components/ui/spinner"
import { ScrollMaskArea } from "@/components/ui/motion/scroll-mask-area"
import { toast } from "@/components/ui/toast"
import {
  gatewayApi,
  requestBlob,
  type BotGroup,
  type BotGroupMember,
  type TaskBot,
} from "@/lib/gateway-api"
import { cn } from "@/lib/utils"
import { OfficeOnDemandPreviewPane } from "@/office/components/office-on-demand-preview-pane"
import { OfficeSaveToFolderDialog } from "@/office/components/office-save-to-folder-dialog"
import { fetchOfficeLocalFolders } from "@/office/local-folders/office-local-folders-api"
import { type OfficeBotGroupPublicItem } from "@/office/office-api"
import { triggerOfficeBlobDownload, useOfficeAttachments } from "@/office/office-attachments"
import type { OfficeGroupMentionFilter } from "@/office/office-deliverable-mention-panel"
import {
  extractActiveMentionQuery,
  filterMentionCandidates,
  inferExpertBadge,
  type OfficeMentionCandidate,
} from "@/office/office-group-helpers"
import {
  type OfficeBriefingQuote,
  type OfficeDeliverableHandoffPayload,
  type OfficeLocalFileRef,
} from "@/office/office-handoff-types"
import { OfficeSaveDeliverableDialog } from "@/office/office-handoff-widgets"
import { removeMentionToken } from "@/office/office-mention-helpers"
import {
  bindBotGroupLocalFolder,
  type MessageDeliverableRef,
  type OfficeLocalFolderBindingStatus,
  type OfficeTaskGroupLedgerItem,
} from "@/office/office-p1-api"
import {
  updateOfficeDeliverableTags,
  type OfficeDeliverableItem,
} from "@/office/office-sprint2-api"
import { mapDeliverableToPreviewTab } from "@/office/preview/office-deliverable-preview-stage"
import { useOfficeSplitRatio } from "@/office/preview/office-split-resizer"
import {
  focusAndSelectFirstPlaceholder,
  resolveDraftInjection,
} from "@/office/prompt-templates/office-prompt-helpers"
import type { PendingPromptInjection } from "@/office/prompt-templates/use-office-prompt-library"
import { useOfficeChatScroll } from "@/office/use-office-chat-scroll"
import {
  attachMentionedDeliverable,
  useOfficeDeliverableMention,
} from "@/office/use-office-deliverable-mention"
import {
  CreateOfficeGroupDialog,
  OfficeGroupSettingsSheet,
} from "@/office/views/office-group-dialogs"
import {
  createOfficeGroupFromBots,
  saveOfficeGroupSettings,
  sendOfficeGroupMessage,
  uploadOfficeGroupFiles,
} from "@/office/views/office-groups-actions"
import { OfficeGroupsComposer } from "@/office/views/office-groups-composer"
import { OfficeGroupsHeader } from "@/office/views/office-groups-header"
import { OfficeGroupsMessageList } from "@/office/views/office-groups-message-list"
import type { OfficeAudioBriefPayload } from "@/office/views/office-task-view"
import { useOfficeGroupsData } from "@/office/views/use-office-groups-data"

const LazyLocalFolderDialog = React.lazy(() =>
  import("@/office/local-folders/office-local-folder-dialog").then((m) => ({
    default: m.OfficeLocalFolderDialog,
  }))
)

interface OfficeGroupsViewProps {
  initialGroupId?: string
  pendingQuote?: OfficeBriefingQuote | null
  pendingFiles?: File[]
  pendingLocalFileRefs?: OfficeLocalFileRef[]
  pendingPromptInjection?: PendingPromptInjection | null
  onConsumePendingHandoff?: () => void
  onConsumePromptInjection?: () => void
  onDraftChange?: (draft: string) => void
  onOpenPrompts?: () => void
  onHandoff?: (payload: OfficeDeliverableHandoffPayload) => void
  onOpenModelSettings?: () => void
  onOpenChannelSettings?: () => void
  onPlayBriefing?: (payload: OfficeAudioBriefPayload) => void
  onPreviewOpenChange?: (open: boolean) => void
  onOpenMobileNav?: () => void
  onRequestCreateGroup?: () => void
  onLedgerDirty?: () => void
  ledgerGroups?: OfficeTaskGroupLedgerItem[]
}

function toSettingsGroupAdapter(item: OfficeBotGroupPublicItem): BotGroup {
  return {
    id: item.id,
    name: item.name,
    description: item.description,
    enabled: item.enabled,
    workspaceMode: "office_doc_only",
    members: item.members.map((m) => ({
      botId: m.botId,
      name: m.name,
      isLead: m.isLead === true,
      canWriteFiles: m.canWriteFiles === true,
      ...(m.capabilities ? { capabilities: m.capabilities } : {}),
      handle: m.handle,
      focus: m.focus,
    })),
  }
}

/**
 * 视图 H：办公员工群工作台（PRD-34 Phase 1）。
 * - 彻底移除顶栏下拉切群器（统一走单左侧栏）；
 * - 通栏无套娃 + 单层 48px 轻顶栏 + AI 去灰盒 + msg.meta.deliverables 精准挂卡；
 * - Click-to-Open 按需预览（与 1v1 100% 同源：默认收起、1024px 联动左栏、375px 全屏 Sheet）。
 */
export function OfficeGroupsView({
  initialGroupId,
  pendingQuote,
  pendingFiles,
  pendingLocalFileRefs,
  pendingPromptInjection,
  onConsumePendingHandoff,
  onConsumePromptInjection,
  onDraftChange,
  onOpenPrompts,
  onHandoff,
  onOpenModelSettings,
  onOpenChannelSettings,
  onPlayBriefing,
  onPreviewOpenChange,
  onOpenMobileNav,
  onRequestCreateGroup,
  onLedgerDirty,
  ledgerGroups,
}: OfficeGroupsViewProps) {
  const voicePluginEnabled = useBuiltinCapabilityEnabled("builtin.office-voice", "office")
  const previewPluginEnabled = useBuiltinCapabilityEnabled("builtin.office-preview", "office")

  const [createOpen, setCreateOpen] = React.useState(false)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [saveFolderTarget, setSaveFolderTarget] = React.useState<MessageDeliverableRef | null>(null)
  const [localFolder, setLocalFolder] = React.useState<{
    folderId?: string; alias?: string; status: OfficeLocalFolderBindingStatus
  }>({ status: "unbound" })
  const [folderDialogOpen, setFolderDialogOpen] = React.useState(false)
  const [folderMeta, setFolderMeta] = React.useState({ maxFolders: 24, currentCount: 0 })
  const [draft, setDraft] = React.useState("")
  const [cursorPos, setCursorPos] = React.useState(0)
  const [mentionForcedOpen, setMentionForcedOpen] = React.useState(false)
  const [mentionDismissedDraft, setMentionDismissedDraft] = React.useState<string | null>(null)
  const mentionTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const [groupMentionFilter, setGroupMentionFilter] = React.useState<OfficeGroupMentionFilter>("all")
  const [mentionActiveIdx, setMentionActiveIdx] = React.useState(0)
  const [activeQuote, setActiveQuote] = React.useState<OfficeBriefingQuote | null>(null)
  const [saveDialogTarget, setSaveDialogTarget] = React.useState<{
    messageKey: string
    content: string
    senderName: string
  } | null>(null)
  const [savedMessageKeys, setSavedMessageKeys] = React.useState<Set<string>>(() => new Set())
  const [anchorLock, setAnchorLock] = React.useState<{
    docTitle: string
    hint: string
    ownerName: string
    ownerBotId?: string
  } | null>(null)
  const [sending, setSending] = React.useState(false)
  const sendingRef = React.useRef(false)
  const groupAttachments = useOfficeAttachments(10)
  const previewUploadRef = React.useRef<HTMLInputElement | null>(null)
  const inputRef = React.useRef<MentionEditor | null>(null)
  const splitContainerRef = React.useRef<HTMLDivElement | null>(null)
  const split = useOfficeSplitRatio()

  const handleGroupSwitch = React.useCallback(() => {
    setLocalFolder({ status: "unbound" })
  }, [])
  const data = useOfficeGroupsData({
    initialGroupId,
    onPreviewOpenChange,
    onGroupSwitch: handleGroupSwitch,
  })
  const {
    setGroups, bots, setActiveGroupId, activeGroup, messages, setMessages,
    timelineLoading, loading, previewExpanded, mobilePreviewOpen, setMobilePreviewOpen,
    expandPreview, collapsePreview, activeDocId, setActiveDocId,
    groupDeliverables, setGroupDeliverables, unreadDocIds, setUnreadDocIds,
    newCollectedCount, setNewCollectedCount, availableTags, setAvailableTags,
    deliverablesLoading, loadDirectory, loadGroupDeliverables,
  } = data
  // P0-1：从统一台账同步当前员工群已绑只读本地目录（含 available/unavailable 状态回显）
  React.useEffect(() => {
    const entry = ledgerGroups?.find((g) => g.groupId === activeGroup?.id)
    if (!entry) return
    setLocalFolder({ folderId: entry.boundLocalFolderId, alias: entry.boundLocalFolderAlias, status: entry.boundLocalFolderStatus })
  }, [activeGroup?.id, ledgerGroups])

  React.useEffect(() => {
    const hasFiles = Boolean(pendingFiles && pendingFiles.length > 0)
    const hasLocalRefs = Boolean(pendingLocalFileRefs && pendingLocalFileRefs.length > 0)
    const hasQuote = Boolean(pendingQuote)
    if (!hasFiles && !hasLocalRefs && !hasQuote) return
    if (hasQuote && pendingQuote) setActiveQuote(pendingQuote)
    if (hasFiles && pendingFiles) groupAttachments.addFiles(pendingFiles)
    if (hasLocalRefs && pendingLocalFileRefs) {
      const stat = groupAttachments.addLocalFileRefs(pendingLocalFileRefs)
      if (stat.skippedCount > 0) {
        toast.add({
          title: `发送栏最多携带 10 份文件，已加入前 ${stat.addedCount} 份`,
          type: "warning",
        })
      }
    }
    onConsumePendingHandoff?.()
  }, [pendingQuote, pendingFiles, pendingLocalFileRefs, groupAttachments, onConsumePendingHandoff])

  const { containerRef, contentRef, handleScroll, showJumpBottom, scrollToBottom } = useOfficeChatScroll({
    scopeKey: activeGroup?.id ?? "",
    itemCount: messages.length,
    loading: timelineLoading,
    streaming: sending,
  })

  const botLookup = React.useMemo(() => {
    const byId = new Map<string, TaskBot>()
    const byName = new Map<string, TaskBot>()
    for (const b of bots) {
      if (b.id) byId.set(b.id, b)
      if (b.name) byName.set(b.name, b)
    }
    return { byId, byName }
  }, [bots])

  const memberDisplayList = activeGroup?.members ?? []
  const enrichedMembers = React.useMemo<BotGroupMember[]>(
    () =>
      memberDisplayList.map((m) => {
        const matched = botLookup.byId.get(m.botId)
        return {
          botId: m.botId,
          name: m.name,
          handle: m.handle,
          focus: m.focus,
          isLead: m.isLead === true,
          canWriteFiles: m.canWriteFiles === true,
          avatar: matched?.avatar,
        }
      }),
    [memberDisplayList, botLookup]
  )
  const mentionMatcher = React.useMemo(
    () => buildBotGroupMentionMatcher(enrichedMembers),
    [enrichedMembers]
  )
  const mentionQueryObj = extractActiveMentionQuery(draft, cursorPos)
  const mentionOpen =
    mentionForcedOpen || (Boolean(mentionQueryObj) && mentionDismissedDraft !== draft)
  const deliverableMention = useOfficeDeliverableMention({
    enabled: mentionOpen && groupMentionFilter !== "experts",
    query: mentionQueryObj?.query ?? "",
    pageSize: 10,
  })
  const mentionCandidates = React.useMemo<OfficeMentionCandidate[]>(
    () => [
      { id: "__all__", handle: "全部专家", name: "全部专家", role: "广播给群内全部专家", badge: "slides", isAll: true },
      ...enrichedMembers.map((m) => ({
        id: m.botId,
        handle: m.handle?.trim() || m.name,
        name: m.name,
        role: m.focus || (m.isLead ? "负责人" : "协作专家"),
        badge: inferExpertBadge(`${m.name} ${m.isLead ? "负责人" : ""}`),
        avatar: m.avatar,
      })),
    ],
    [enrichedMembers]
  )
  const visibleExperts = React.useMemo(
    () =>
      groupMentionFilter === "deliverables"
        ? []
        : filterMentionCandidates(mentionCandidates, mentionQueryObj?.query ?? ""),
    [groupMentionFilter, mentionCandidates, mentionQueryObj?.query]
  )
  const visibleDeliverables =
    groupMentionFilter === "experts" ? [] : deliverableMention.items
  const flatMentionCount = visibleExperts.length + visibleDeliverables.length

  React.useEffect(() => {
    setMentionActiveIdx(0)
  }, [mentionQueryObj?.query, mentionOpen, groupMentionFilter])

  React.useEffect(() => {
    onDraftChange?.(draft)
  }, [draft, onDraftChange])

  React.useEffect(() => {
    if (!pendingPromptInjection?.text) return
    const next = resolveDraftInjection(draft, pendingPromptInjection.text, pendingPromptInjection.mode)
    setDraft(next)
    onConsumePromptInjection?.()
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        focusAndSelectFirstPlaceholder(inputRef.current as unknown as HTMLTextAreaElement | null, next)
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPromptInjection?.seq])

  const applyMention = (candidate: OfficeMentionCandidate) => {
    const editor = inputRef.current
    const caret = editor?.selectionStart ?? cursorPos
    const source = draft.slice(0, caret) + draft.slice(editor?.selectionEnd ?? caret)
    const { nextDraft, nextCaret } = applyMentionSelectionAtCaret(source, caret, candidate.isAll ? "全部专家" : candidate.name)
    setDraft(nextDraft); setCursorPos(nextCaret); setMentionForcedOpen(false); setMentionDismissedDraft(null)
    window.requestAnimationFrame(() => { inputRef.current?.focus({ preventScroll: true }); inputRef.current?.setSelectionRange(nextCaret, nextCaret) })
  }

  const handleSelectGroupDeliverable = React.useCallback(
    (item: OfficeDeliverableItem) => {
      if (mentionQueryObj) {
        const { nextText, nextCursor } = removeMentionToken(draft, cursorPos)
        setDraft(nextText)
        setCursorPos(nextCursor)
      }
      setMentionForcedOpen(false)
      setGroupMentionFilter("all")
      window.requestAnimationFrame(() => inputRef.current?.focus())
      void attachMentionedDeliverable({
        item,
        attachedArtifactIds: groupAttachments.attachedArtifactIds,
        currentCount: groupAttachments.items.length,
        maxCount: 10,
        addLoadingItem: groupAttachments.addLoadingItem,
        removeLoadingItem: groupAttachments.removeLoadingItem,
        onFileReady: (file, artifactId) => groupAttachments.addFiles([file], artifactId),
      })
    },
    [cursorPos, draft, groupAttachments, mentionQueryObj]
  )

  const handleBindLocalFolder = async (folderId: string | null) => {
    if (!activeGroup) return
    try {
      const res = await bindBotGroupLocalFolder(activeGroup.id, folderId)
      setLocalFolder({
        folderId: res.boundLocalFolderId,
        alias: res.boundLocalFolderAlias,
        status: res.boundLocalFolderStatus,
      })
      onLedgerDirty?.()
    } catch {
      toast.add({ title: "更新目录关联失败，请稍后重试", type: "warning" })
    }
  }

  const handleSend = async (overrideText?: string) => {
    if (sendingRef.current || !activeGroup) return
    const serialized = overrideText === undefined ? inputRef.current?.serialize() : undefined
    const prevDraft = draft
    const prevAnchor = anchorLock
    const prevQuote = activeQuote
    sendingRef.current = true
    setSending(true)
    try {
      await sendOfficeGroupMessage({
        groupId: activeGroup.id,
        serialized,
        overrideText,
        draft,
        activeQuote,
        anchorLock,
        enrichedMembers,
        mentionMatcher,
        attachments: groupAttachments,
        onOptimisticAdd: (msg) => setMessages((prev) => [...prev, msg]),
        onOptimisticReplace: (optimisticSeq, msg) =>
          setMessages((prev) => prev.map((m) => (m.seq === optimisticSeq ? msg : m))),
        onOptimisticRollback: (optimisticSeq) => {
          setMessages((prev) => prev.filter((m) => m.seq !== optimisticSeq))
          setDraft(prevDraft)
          setAnchorLock(prevAnchor)
          setActiveQuote(prevQuote)
        },
        onAfterSendClear: () => {
          setDraft("")
          setCursorPos(0)
          setAnchorLock(null)
          setActiveQuote(null)
          setMentionForcedOpen(false)
          groupAttachments.clearAll()
        },
        onRefreshDeliverables: async () => {
          await loadGroupDeliverables(activeGroup.id)
        },
        onLedgerDirty,
      })
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const handleUploadGroupDeliverable = async (files: File[]) => {
    if (!activeGroup || files.length === 0) return
    const count = await uploadOfficeGroupFiles(activeGroup.id, files)
    if (count > 0) {
      toast.add({ title: "已上传至本群共享文件", type: "success" })
      await loadGroupDeliverables(activeGroup.id)
      expandPreview(true)
    }
  }

  const handleCreateGroup = async (payload: { name: string; goal: string; memberBotIds: string[] }) => {
    setSubmitting(true)
    try {
      const created = await createOfficeGroupFromBots(payload, bots)
      if (created) {
        setGroups((prev) => [created, ...prev])
        setActiveGroupId(created.id)
        setCreateOpen(false)
        onLedgerDirty?.()
        toast.add({ title: `已创建员工群「${created.name}」`, type: "success" })
      }
    } catch {
      toast.add({ title: "创建员工群失败，请稍后重试", type: "warning" })
    } finally {
      setSubmitting(false)
    }
  }

  const handleSaveGroupSettings = async (patch: { name: string; goal: string; memberBotIds: string[] }) => {
    if (!activeGroup) return
    setSubmitting(true)
    try {
      const currentLeadBotId = activeGroup.members.find((m) => m.isLead)?.botId
      await saveOfficeGroupSettings(activeGroup.id, patch, bots, currentLeadBotId)
      await loadDirectory(); onLedgerDirty?.(); setSettingsOpen(false)
    } catch { toast.add({ title: "保存设置失败，请稍后重试", type: "warning" }) } finally { setSubmitting(false) }
  }
  const handleDeleteGroup = async () => {
    if (!activeGroup) return
    try {
      await gatewayApi.deleteBotGroup(activeGroup.id)
      setSettingsOpen(false); await loadDirectory(); onLedgerDirty?.(); toast.add({ title: "已解散员工群", type: "info" })
    } catch { toast.add({ title: "解散员工群失败，请稍后重试", type: "warning" }) }
  }

  const sharedPreviewItems = React.useMemo(
    () => groupDeliverables.map(mapDeliverableToPreviewTab),
    [groupDeliverables]
  )
  const isMobileViewport = () => typeof window !== "undefined" && window.innerWidth < 1024
  const showPreviewPanel = previewPluginEnabled && previewExpanded

  const handlePreviewArtifact = (ref: MessageDeliverableRef) => {
    setActiveDocId(ref.artifactId)
    setUnreadDocIds((prev) => { if (!prev.has(ref.artifactId)) return prev; const n = new Set(prev); n.delete(ref.artifactId); return n })
    setNewCollectedCount(0)
    if (!groupDeliverables.some((d) => d.artifactId === ref.artifactId) && activeGroup?.id) void loadGroupDeliverables(activeGroup.id, { silent: true })
    if (isMobileViewport()) setMobilePreviewOpen(true); else expandPreview(true)
  }

  const handleDownloadArtifact = async (ref: MessageDeliverableRef) => {
    try {
      const blob = await requestBlob(`/office/deliverables/${encodeURIComponent(ref.artifactId)}/download`)
      triggerOfficeBlobDownload(blob, ref.fileName || ref.displayTitle)
    } catch {
      toast.add({ title: "下载失败，请稍后重试", type: "error" })
    }
  }

  return (
    <div data-office-slot="office-groups" className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
      <input
        ref={previewUploadRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ""
          void handleUploadGroupDeliverable(files)
        }}
      />

      <OfficeGroupsHeader
        activeGroup={activeGroup}
        botById={botLookup.byId}
        deliverableCount={groupDeliverables.length}
        unreadCount={newCollectedCount}
        previewEnabled={previewPluginEnabled}
        previewExpanded={previewExpanded}
        localFolderId={localFolder.folderId}
        localFolderAlias={localFolder.alias}
        localFolderStatus={localFolder.status}
        onTogglePreview={() => {
          if (isMobileViewport()) setMobilePreviewOpen(true)
          else if (previewExpanded) collapsePreview(true)
          else expandPreview(true)
        }}
        onSelectLocalFolder={(folderId) => void handleBindLocalFolder(folderId)}
        onRequestAddLocalFolder={() => {
          void fetchOfficeLocalFolders()
            .then((res) => setFolderMeta({ maxFolders: res.maxFolders, currentCount: res.folders.length }))
            .catch(() => {})
          setFolderDialogOpen(true)
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenMobileNav={onOpenMobileNav}
      />

      <div ref={splitContainerRef} className={cn("flex min-h-0 flex-1 overflow-hidden", split.dragging && "select-none")}>
        <section
          style={showPreviewPanel && split.isDesktop ? { width: `${split.ratio}%` } : undefined}
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
            showPreviewPanel && "lg:min-w-[360px] lg:flex-none lg:shrink-0"
          )}
        >
          <div className="relative flex min-h-0 flex-1 flex-col">
            <ScrollMaskArea viewportRef={containerRef} onViewportScroll={handleScroll} viewportClassName={cn("px-3 py-4", !showPreviewPanel && "sm:px-6")}>
              <div ref={contentRef} className={cn("mx-auto flex w-full flex-col gap-4", showPreviewPanel ? "max-w-full" : "max-w-[780px]")}>
                {localFolder.status === "unavailable" && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--warning-soft)] px-3.5 py-2 text-xs text-[var(--warning-foreground)]">
                    <span className="inline-flex items-center gap-1.5">
                      <AlertTriangleIcon className="size-3.5 shrink-0" />
                      <span>已关联的本地目录暂时无法访问，不影响查看历史记录与已有文件。</span>
                    </span>
                    <button type="button" onClick={() => void handleBindLocalFolder(null)} className="font-semibold underline underline-offset-2 max-sm:min-h-[44px]">
                      解除关联
                    </button>
                  </div>
                )}

                {loading || timelineLoading ? (
                  <div className="flex items-center justify-center gap-2 py-16 text-xs text-[var(--office-fg-muted)]">
                    <Spinner className="size-4" />
                    <span>正在加载员工群…</span>
                  </div>
                ) : (
                  <OfficeGroupsMessageList
                    activeGroup={activeGroup}
                    messages={messages}
                    botLookup={botLookup}
                    enrichedMembers={enrichedMembers}
                    mentionMatcher={mentionMatcher}
                    savedMessageKeys={savedMessageKeys}
                    sending={sending}
                    activeArtifactId={showPreviewPanel ? activeDocId : undefined}
                    unreadDocIds={unreadDocIds}
                    previewEnabled={previewPluginEnabled}
                    canSaveToFolder={localFolder.status === "available"}
                    onSaveArtifactToFolder={setSaveFolderTarget}
                    onPickStarter={(text) => { setDraft(text); setCursorPos(text.length); inputRef.current?.focus() }}
                    onRequestCreateGroup={() => (onRequestCreateGroup ? onRequestCreateGroup() : setCreateOpen(true))}
                    onPreviewArtifact={handlePreviewArtifact}
                    onDownloadArtifact={(ref) => void handleDownloadArtifact(ref)}
                    onSaveMessage={setSaveDialogTarget}
                    onPlayBriefing={onPlayBriefing}
                  />
                )}
              </div>
            </ScrollMaskArea>
            {showJumpBottom && (
              <button
                type="button"
                aria-label="回到底部"
                onClick={() => scrollToBottom("smooth")}
                className="office-card-surface absolute right-5 bottom-3 z-20 inline-flex size-9 items-center justify-center rounded-full text-[var(--office-fg)] shadow-[var(--office-shadow-lift)] max-sm:size-11"
              >
                <ArrowDownIcon className="size-4" />
              </button>
            )}
          </div>

          {activeGroup && (
            <div className={cn("relative mx-auto w-full shrink-0 px-3 pt-2 pb-3 sm:pb-4", showPreviewPanel ? "max-w-full" : "max-w-[780px] sm:px-6")}>
              <OfficeGroupsComposer
                groupName={activeGroup.name}
                members={enrichedMembers}
                draft={draft}
                sending={sending}
                activeQuote={activeQuote}
                anchorLock={anchorLock}
                attachments={groupAttachments}
                inputRef={inputRef}
                mentionTriggerRef={mentionTriggerRef}
                mentionOpen={mentionOpen}
                mentionFilter={groupMentionFilter}
                mentionActiveIdx={mentionActiveIdx}
                visibleExperts={visibleExperts}
                visibleDeliverables={visibleDeliverables}
                deliverablesLoading={deliverableMention.loading}
                voiceEnabled={voicePluginEnabled}
                onChangeFilter={setGroupMentionFilter}
                onHoverFlatIndex={setMentionActiveIdx}
                onApplyMention={applyMention}
                onSelectDeliverable={handleSelectGroupDeliverable}
                onToggleMention={() => {
                  if (mentionOpen) {
                    setMentionForcedOpen(false)
                    if (mentionQueryObj) setMentionDismissedDraft(draft)
                  } else {
                    setGroupMentionFilter("all")
                    setMentionDismissedDraft(null)
                    setMentionForcedOpen(true)
                  }
                  window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
                }}
                onCloseMention={() => {
                  setMentionForcedOpen(false)
                  if (mentionQueryObj) setMentionDismissedDraft(draft)
                }}
                onDraftChange={(text, caret, hasQuery) => {
                  setDraft(text)
                  setCursorPos(caret)
                  if (hasQuery) setMentionDismissedDraft(null)
                  else setMentionForcedOpen(false)
                }}
                onClearQuote={() => setActiveQuote(null)}
                onClearAnchor={() => setAnchorLock(null)}
                onOpenVoiceSettings={onOpenModelSettings}
                onSend={(override) => void handleSend(override)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (mentionOpen && flatMentionCount > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault()
                      setMentionActiveIdx((i) => (i >= flatMentionCount - 1 ? 0 : i + 1))
                      return
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault()
                      setMentionActiveIdx((i) => (i <= 0 ? flatMentionCount - 1 : i - 1))
                      return
                    }
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault()
                      if (mentionActiveIdx < visibleExperts.length) {
                        const target = visibleExperts[mentionActiveIdx]
                        if (target) applyMention(target)
                      } else {
                        const doc = visibleDeliverables[mentionActiveIdx - visibleExperts.length]
                        if (doc) handleSelectGroupDeliverable(doc)
                      }
                      return
                    }
                    if (e.key === "Escape") {
                      e.preventDefault()
                      setMentionForcedOpen(false)
                      return
                    }
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault()
                    void handleSend()
                  }
                }}
              />
            </div>
          )}
        </section>

        <OfficeOnDemandPreviewPane
          containerRef={splitContainerRef}
          split={split}
          previewEnabled={previewPluginEnabled}
          showDesktopPanel={showPreviewPanel}
          mobileOpen={mobilePreviewOpen}
          onMobileOpenChange={setMobilePreviewOpen}
          items={sharedPreviewItems}
          rawDeliverables={groupDeliverables}
          activeId={activeDocId}
          unreadIds={unreadDocIds}
          newBannerCount={newCollectedCount}
          loading={deliverablesLoading}
          availableTags={availableTags}
          sheetDescription="查看与精修员工群共享文件"
          onSelectId={(id) => {
            setActiveDocId(id)
            setUnreadDocIds((prev) => {
              if (!prev.has(id)) return prev
              const next = new Set(prev)
              next.delete(id)
              return next
            })
          }}
          onViewLatestNew={() => {
            if (groupDeliverables[0]) setActiveDocId(groupDeliverables[0].artifactId)
            setUnreadDocIds(new Set())
            setNewCollectedCount(0)
          }}
          onDismissNewBanner={() => setNewCollectedCount(0)}
          onCollapseDesktop={() => collapsePreview(true)}
          onUploadFile={activeGroup ? () => previewUploadRef.current?.click() : undefined}
          onOpenPrompts={onOpenPrompts}
          onHandoff={onHandoff}
          onOpenChannelSettings={onOpenChannelSettings}
          onUpdateTags={async (artifactId, nextTags) => {
            const prevItems = groupDeliverables
            setGroupDeliverables((prev) =>
              prev.map((d) => (d.artifactId === artifactId ? { ...d, projectTags: nextTags } : d))
            )
            try {
              const res = await updateOfficeDeliverableTags(artifactId, nextTags)
              if (res?.availableTags) setAvailableTags(res.availableTags)
            } catch {
              setGroupDeliverables(prevItems)
              toast.add({ title: "更新标签失败，已恢复", type: "warning" })
            }
          }}
          precisionContext={
            activeGroup
              ? {
                  scope: "botgroup",
                  groupId: activeGroup.id,
                  groupName: activeGroup.name,
                  onSubmitPrepared: async (prepared) => {
                    try {
                      const res = await gatewayApi.sendBotGroupMessage(activeGroup.id, prepared.agentPrompt)
                      if (res.userMessage) {
                        setMessages((prev) => [...prev, { ...res.userMessage!, content: prepared.displaySummary }])
                      }
                      setMobilePreviewOpen(false)
                      return true
                    } catch {
                      return false
                    }
                  },
                }
              : undefined
          }
          onLockAnchor={(doc, detail) => {
            const owner = doc.ownerName || "专家"
            const matched = memberDisplayList.find((m) => m.name === owner || m.handle === owner)
            setAnchorLock({
              docTitle: doc.title,
              hint: detail || doc.anchorHint || doc.title,
              ownerName: owner,
              ownerBotId: matched?.botId,
            })
            setMobilePreviewOpen(false)
            toast.add({ title: `已锁定「${detail || doc.title}」，发送时将通知 @${owner}`, type: "info" })
            window.requestAnimationFrame(() => inputRef.current?.focus())
          }}
        />
      </div>

      <React.Suspense fallback={null}>
        {folderDialogOpen && (
          <LazyLocalFolderDialog
            open={folderDialogOpen}
            onOpenChange={setFolderDialogOpen}
            maxFolders={folderMeta.maxFolders}
            currentCount={folderMeta.currentCount}
            onBound={(folder) => {
              setFolderDialogOpen(false)
              void handleBindLocalFolder(folder.folderId)
            }}
          />
        )}
      </React.Suspense>

      <OfficeSaveDeliverableDialog
        open={Boolean(saveDialogTarget)}
        onOpenChange={(o) => !o && setSaveDialogTarget(null)}
        contentText={saveDialogTarget?.content ?? ""}
        groupId={activeGroup?.id}
        sourceBotName={saveDialogTarget?.senderName || "协作群专家"}
        originLabel="协作群回复"
        availableTags={availableTags}
        onSaved={(saved) => {
          if (saveDialogTarget) setSavedMessageKeys((prev) => new Set(prev).add(saveDialogTarget.messageKey))
          if (activeGroup?.id) void loadGroupDeliverables(activeGroup.id).then(() => setActiveDocId(saved.artifactId))
        }}
      />

      <CreateOfficeGroupDialog open={createOpen} onOpenChange={setCreateOpen} availableBots={bots} submitting={submitting} onCreate={(p) => void handleCreateGroup(p)} />
      <OfficeGroupSettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} group={activeGroup ? toSettingsGroupAdapter(activeGroup) : null} availableBots={bots} saving={submitting} onSave={(p) => void handleSaveGroupSettings(p)} onDelete={() => void handleDeleteGroup()} />
      <OfficeSaveToFolderDialog target={saveFolderTarget} folderId={localFolder.folderId} folderAlias={localFolder.alias} onClose={() => setSaveFolderTarget(null)} />
    </div>
  )
}
