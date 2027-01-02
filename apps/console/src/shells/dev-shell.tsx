import { consumeNeedsJump } from "@/components/global-needs-input"
import { useListSnapshot } from "@/hooks/use-list-snapshot"
import { useTaskBotPins } from "@/hooks/use-taskbot-pins"
import {
  defaultModelGroupStore,
  notifyModelGroupChangeFromWs,
  setModelGroupRealtimeConnected,
} from "@/lib/taskbot-model-group-store"
import { CallbackProvider } from "@/components/botgroup-callback-dialog"
import { formatQuotedFilePath } from "@/lib/local-files"
import { appendQuotedPath, enqueuePendingChatQuote, recordRecentChatTarget, usePendingChatQuote } from "@/lib/pending-chat-quote"
import {
  clearPendingLocalFilesTarget,
  peekPendingLocalFilesTarget,
  subscribeLocalFilesNavigation,
  type PendingLocalFilesTarget,
} from "@/lib/file-access-errors"
import type { QuoteTargetSelection } from "@/components/local-files/quote-to-chat-popover"
import { telemetryJumpEvent, type TelemetryTarget } from "@/lib/telemetry-navigation"
import { ConsoleErrorBoundary, ConsoleViewBoundary } from "@/components/console-error-boundary"
import { lazyWithRecovery } from "@/lib/console-recovery"
import * as React from "react"
import { OPEN_SYSTEM_PLUGINS_EVENT } from "@/components/file-viewer/file-context-menu"
import { SkillInstallQueuePill } from "@/components/skills/skill-install-queue-pill"
import { AppShell, type ConsoleNavView } from "@/components/app-shell"
import { PluginHostProvider } from "@/components/plugins/plugin-host-provider"
import { RemoteNodesProvider } from "@/components/remote-nodes-state"
import { makePanelSlotKey, usePluginHost } from "@/lib/plugin-slot-registry"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import {
  clearAvatarBlobCache,
  gatewayApi,
  isAbortError,
  type BotGroup,
  type GatewayHealth,
  type TaskBoardBadgeResponse,
  type TaskBot,
} from "@/lib/gateway-api"
import { sessionsApi, type SessionSummaryItem } from "@/lib/sessions-api"
import { sortBotGroupsByActivity } from "@/lib/botgroup-list-rail"
import {
  memoryV2Api,
  subscribeMemoryBadgeSync,
  subscribeMemoryJump,
} from "@/lib/memory-api"
import { useRequestEpoch } from "@/hooks/use-request-epoch"
import { useBoardSignals } from "@/components/task-board/use-board-signals"
import { consoleRealtime } from "@/lib/console-realtime"
import type { ConsoleRealtimeStatus } from "@/lib/console-realtime"
import {
  deriveConsolePetSignals,
  type PluginPetSignals,
  type TaskBotLiveStatsPatch,
} from "@/lib/plugin-pet-state"
import { refreshGlobalAccountProfile } from "@/lib/account-profile-state"
import {
  deriveGatewayUpdatePresentation,
  gatewayUpdateDelay,
  refreshGatewayUpdateState,
  useGatewayUpdateState,
} from "@/lib/gateway-update-state"
import {
  createSessionNavState,
  deriveWorkspaceNavDots,
  getSessionPetSignalCounts,
  hasMeaningfulSessionUpdate,
  syncSessionNavFromSummary,
} from "@/lib/nav-activity"
import {
  isHotKeepAliveView,
  shouldKeepViewMounted,
  updateHotViewLru,
  type HotKeepAliveView,
} from "@/lib/console-view-lifecycle"
import { pluginsApi, USER_PLUGINS_CHANGED_EVENT } from "@/lib/plugins-api"
import { useActiveRemoteNode } from "@/lib/remote-nodes-api"
import { playSoundForWsEvent, useConsoleSound } from "@/lib/sound"
import type {
  BlueprintMissingSkillNotice,
  TemplatesViewFocusRequest,
} from "@/lib/templates-api"
import {
  applySentTargetToLauncherDraft,
  loadLauncherPrefs,
  pushRecentId,
  resolveLauncherModeFallback,
  saveLauncherPrefs,
  type UnifiedLauncherPrefs,
} from "@/lib/unified-launcher"
import type { UnifiedLauncherDraftState } from "@/components/unified-launcher-view"
import { normalizeDevInnerHash } from "@/shells/shell-router"

const UnifiedLauncherView = lazyWithRecovery(() =>
  import("@/components/unified-launcher-view").then((m) => ({
    default: m.UnifiedLauncherView,
  }))
)

// SessionsView 与其余全部研发态视图统一按需懒加载，确保 /office 首屏 0 研发重包加载
const SessionsView = lazyWithRecovery(() =>
  import("@/views/sessions-view").then((m) => ({ default: m.SessionsView }))
)
const ProvidersView = lazyWithRecovery(() =>
  import("@/views/providers-view").then((m) => ({ default: m.ProvidersView }))
)
const UsageView = lazyWithRecovery(() =>
  import("@/views/usage-view").then((m) => ({ default: m.UsageView }))
)
const AutomationView = lazyWithRecovery(() =>
  import("@/views/automation-view").then((m) => ({ default: m.AutomationView }))
)
const BotGroupsView = lazyWithRecovery(() =>
  import("@/views/botgroups-view").then((m) => ({ default: m.BotGroupsView }))
)
const TaskBoardView = lazyWithRecovery(() =>
  import("@/components/task-board/task-board-view").then((m) => ({
    default: m.TaskBoardView,
  }))
)
const TaskBotsView = lazyWithRecovery(() =>
  import("@/views/taskbots-view").then((m) => ({ default: m.TaskBotsView }))
)
const MemoryView = lazyWithRecovery(() =>
  import("@/views/memory-view").then((m) => ({ default: m.MemoryView }))
)
const TemplatesView = lazyWithRecovery(() =>
  import("@/views/templates-view").then((m) => ({ default: m.TemplatesView }))
)
const SkillsView = lazyWithRecovery(() =>
  import("@/views/skills-view").then((m) => ({ default: m.SkillsView }))
)
const PluginsView = lazyWithRecovery(() =>
  import("@/views/plugins-view").then((m) => ({ default: m.PluginsView }))
)
const PluginPageView = lazyWithRecovery(() =>
  import("@/views/plugin-page-view").then((m) => ({ default: m.PluginPageView }))
)
const SystemView = lazyWithRecovery(() =>
  import("@/views/system-view").then((m) => ({ default: m.SystemView }))
)
const LocalFilesView = lazyWithRecovery(() =>
  import("@/views/local-files-view").then((m) => ({ default: m.LocalFilesView }))
)

const VALID_VIEWS: ConsoleNavView[] = [
  "launcher",
  "sessions",
  "providers",
  "usage",
  "automation",
  "taskbots",
  "botgroups",
  "task-board",
  "files",
  "templates",
  "memory",
  "skills",
  "plugins",
  "plugin-page",
  "system",
]

function readPluginPageKeyFromHash(): string | null {
  const hash = normalizeDevInnerHash(window.location.hash)
  if (!hash.startsWith("#plugin-page/")) return null
  const rest = hash.slice("#plugin-page/".length)
  const slashIdx = rest.indexOf("/")
  if (slashIdx <= 0) return null
  try {
    const pluginId = decodeURIComponent(rest.slice(0, slashIdx))
    const panelId = decodeURIComponent(rest.slice(slashIdx + 1))
    if (!pluginId || !panelId) return null
    return makePanelSlotKey(pluginId, panelId)
  } catch {
    return null
  }
}

function readViewFromHash(): ConsoleNavView {
  const hash = normalizeDevInnerHash(window.location.hash)
  if (!hash || hash === "#" || hash === "#new" || hash === "#launcher") {
    return "launcher"
  }
  if (/^#system(?:[?/]|$)/.test(hash)) return "system"
  if (/^#providers(?:[?/]|$)/.test(hash)) return "providers"
  if (/^#memory[?/]/.test(hash)) return "memory"
  if (hash === "#taskbots/model-groups") return "taskbots"
  if (hash.startsWith("#plugin-page/")) {
    return readPluginPageKeyFromHash() ? "plugin-page" : "plugins"
  }
  const raw = hash.replace(/^#/, "").trim() as ConsoleNavView
  return VALID_VIEWS.includes(raw) ? raw : "launcher"
}

function ViewFallback() {
  return (
    <div className="flex h-full flex-1 items-center justify-center bg-background">
      <Spinner className="size-5 text-muted-foreground" />
    </div>
  )
}

function isSessionFailureStatus(status: string): boolean {
  return status === "failed" || status === "error"
}

function DevConsoleRoot({
  health,
  onLogout,
}: {
  health: GatewayHealth | null
  onLogout: () => void
}) {
  const [activeView, setActiveView] = React.useState<ConsoleNavView>(readViewFromHash)
  const [activePluginPageKey, setActivePluginPageKey] = React.useState<string | null>(
    readPluginPageKeyFromHash
  )
  const [openNodesRequest, setOpenNodesRequest] = React.useState(0)
  const [openAccountRequest, setOpenAccountRequest] = React.useState(0)
  const [templatesFocusRequest, setTemplatesFocusRequest] =
    React.useState<TemplatesViewFocusRequest | null>(null)
  const [pendingSelectGroup, setPendingSelectGroup] = React.useState<{
    groupId: string
    missingSkills: BlueprintMissingSkillNotice[]
    targetSeq?: number
    targetFallbackSeq?: number
  } | null>(null)
  const [taskBoardInitialGroupId, setTaskBoardInitialGroupId] = React.useState<string | null>(null)
  const [pendingSelectBot, setPendingSelectBot] = React.useState<{
    botId: string
    missingSkills?: string[]
  } | null>(null)
  const [hotViews, setHotViews] = React.useState<HotKeepAliveView[]>(() =>
    updateHotViewLru([], readViewFromHash())
  )
  const {
    lastGoodData: bots,
    patch: setBots,
    hasLoadedOnce: botsReady,
    loadError: botError,
    resolve: acceptBots,
    reject: failBots,
    reset: resetBots,
  } = useListSnapshot<TaskBot>()
  const [botsSyncedAt, setBotsSyncedAt] = React.useState<number | undefined>()
  const {
    lastGoodData: groups,
    patch: setGroups,
    hasLoadedOnce: groupsReady,
    loadError: groupError,
    resolve: acceptGroups,
    reject: failGroups,
    reset: resetGroups,
  } = useListSnapshot<BotGroup>()
  const [loadingBots, setLoadingBots] = React.useState(false)
  const [loadingGroups, setLoadingGroups] = React.useState(false)
  const botsLoadedRef = React.useRef(false)
  const groupsLoadedRef = React.useRef(false)
  const groupsLastFetchedAtRef = React.useRef(0)
  const groupsNeedsRefreshRef = React.useRef(false)
  const [botGroupDirtyRevision, setBotGroupDirtyRevision] = React.useState(0)
  const [botGroupDirtyGroups, setBotGroupDirtyGroups] = React.useState<Record<string, number>>({})
  const [taskBotDirtyRevision, setTaskBotDirtyRevision] = React.useState(0)
  const [taskBotDirtyBots, setTaskBotDirtyBots] = React.useState<Record<string, number>>({})
  const [taskBotModeRequest, setTaskBotModeRequest] = React.useState<{
    mode: "bots" | "model-groups"
    nonce: number
  } | null>(() => {
    if (typeof window === "undefined") return null
    return normalizeDevInnerHash(window.location.hash) === "#taskbots/model-groups"
      ? { mode: "model-groups", nonce: 1 }
      : null
  })
  const initialSessionsRef = React.useRef(false)
  const sessionNavStateRef = React.useRef(createSessionNavState())
  const failedSessionStatusRef = React.useRef(new Map<string, string>())
  const hasSessionStatusBaselineRef = React.useRef(false)
  const [pendingSessionApprovalCount, setPendingSessionApprovalCount] = React.useState(0)
  const [runningSessionsCount, setRunningSessionsCount] = React.useState(0)
  const [petRunningSessionsCount, setPetRunningSessionsCount] = React.useState(0)
  const [petQueuedSessionsCount, setPetQueuedSessionsCount] = React.useState(0)
  const [unreadSessionActivity, setUnreadSessionActivity] = React.useState(false)
  const [unreadTaskBotActivity, setUnreadTaskBotActivity] = React.useState(false)
  const [unreadBotGroupActivity, setUnreadBotGroupActivity] = React.useState(false)
  const [pendingMemoryApprovalCount, setPendingMemoryApprovalCount] = React.useState(0)
  const [taskBoardBadge, setTaskBoardBadge] = React.useState<TaskBoardBadgeResponse>({
    ok: true,
    attentionCount: 0,
    runningCount: 0,
    todayDone: 0,
    todayTotal: 0,
    byGroup: {},
  })
  const [realtimeStatus, setRealtimeStatus] = React.useState<ConsoleRealtimeStatus>("disconnected")
  const [hasRealtimeConnected, setHasRealtimeConnected] = React.useState(false)
  const [petFailurePulse, setPetFailurePulse] = React.useState(0)
  const [hasPluginIssue, setHasPluginIssue] = React.useState(false)
  const activeViewRef = React.useRef<ConsoleNavView>(activeView)
  React.useLayoutEffect(() => {
    activeViewRef.current = activeView
  })
  const botsRefreshTimerRef = React.useRef<number | null>(null)
  const groupsRefreshTimerRef = React.useRef<number | null>(null)
  const authEpochRef = React.useRef(0)
  const botsEpoch = useRequestEpoch()
  const groupsEpoch = useRequestEpoch()
  const sessionBadgeEpoch = useRequestEpoch()
  const { enabled: soundEnabled, toggle: toggleSound } = useConsoleSound()
  const soundEnabledRef = React.useRef(soundEnabled)
  const gatewayUpdateState = useGatewayUpdateState()
  const gatewayUpdatePresentation = React.useMemo(
    () =>
      deriveGatewayUpdatePresentation({
        diagnostics: gatewayUpdateState.diagnostics,
        runtimeStatus: gatewayUpdateState.runtimeStatus,
        fallbackVersion: health?.gatewayVersion,
        checkError: gatewayUpdateState.checkError,
      }),
    [
      gatewayUpdateState.diagnostics,
      gatewayUpdateState.runtimeStatus,
      gatewayUpdateState.checkError,
      health?.gatewayVersion,
    ]
  )
  React.useEffect(() => {
    soundEnabledRef.current = soundEnabled
  }, [soundEnabled])

  const syncSessionBadges = React.useCallback(
    (items: SessionSummaryItem[], replaceAll = false) => {
      const previousStatuses = failedSessionStatusRef.current
      const nextStatuses = replaceAll ? new Map<string, string>() : new Map(previousStatuses)
      const suppressInitialFailures = replaceAll && !hasSessionStatusBaselineRef.current
      let failureJustAppeared = false
      for (const item of items) {
        if (!item?.id) continue
        const status = typeof item.status === "string" ? item.status : ""
        nextStatuses.set(item.id, status)
        if (
          !suppressInitialFailures &&
          isSessionFailureStatus(status) &&
          previousStatuses.get(item.id) !== status
        ) {
          failureJustAppeared = true
        }
      }
      failedSessionStatusRef.current = nextStatuses
      if (replaceAll && items.length > 0) {
        hasSessionStatusBaselineRef.current = true
      }

      const { runningCount, pendingApprovalCount } = syncSessionNavFromSummary(
        sessionNavStateRef.current,
        items,
        replaceAll
      )
      const petSessionCounts = getSessionPetSignalCounts(sessionNavStateRef.current)
      setPendingSessionApprovalCount(pendingApprovalCount)
      setRunningSessionsCount(runningCount)
      setPetRunningSessionsCount(petSessionCounts.runningCount)
      setPetQueuedSessionsCount(petSessionCounts.queuedCount)
      if (failureJustAppeared) setPetFailurePulse((value) => value + 1)
    },
    []
  )

  const clearViewUnread = React.useCallback((view: ConsoleNavView) => {
    if (view === "sessions") setUnreadSessionActivity(false)
    else if (view === "taskbots") setUnreadTaskBotActivity(false)
    else if (view === "botgroups") setUnreadBotGroupActivity(false)
  }, [])

  React.useEffect(() => {
    clearViewUnread(activeView)
  }, [activeView, clearViewUnread])

  const refreshBots = React.useCallback(
    async (options?: { silent?: boolean }) => {
      const authEpoch = authEpochRef.current
      const req = botsEpoch.begin()
      const showLoading = !options?.silent && !botsLoadedRef.current
      if (showLoading) setLoadingBots(true)
      try {
        const resp = await gatewayApi.listTaskBots(req.signal)
        if (authEpochRef.current !== authEpoch || !req.isCurrent()) return
        if (!Array.isArray(resp.bots)) throw new Error("加载失败")
        acceptBots(resp.bots)
        setBotsSyncedAt(Date.now())
        botsLoadedRef.current = true
      } catch (err) {
        if (isAbortError(err) || authEpochRef.current !== authEpoch || !req.isCurrent()) return
        failBots(err)
      } finally {
        if (authEpochRef.current === authEpoch && req.isCurrent()) setLoadingBots(false)
      }
    },
    [acceptBots, botsEpoch, failBots]
  )

  const { optimistic: optimisticPins, toggle: toggleBotPin, reset: resetBotPins } =
    useTaskBotPins(authEpochRef, setBots, refreshBots)

  const handleLogout = React.useCallback(() => {
    authEpochRef.current += 1
    botsEpoch.cancel()
    groupsEpoch.cancel()
    sessionBadgeEpoch.cancel()
    if (botsRefreshTimerRef.current !== null) {
      window.clearTimeout(botsRefreshTimerRef.current)
      botsRefreshTimerRef.current = null
    }
    if (groupsRefreshTimerRef.current !== null) {
      window.clearTimeout(groupsRefreshTimerRef.current)
      groupsRefreshTimerRef.current = null
    }
    resetBotPins()
    resetBots()
    resetGroups()
    clearAvatarBlobCache()
    onLogout()
  }, [botsEpoch, groupsEpoch, sessionBadgeEpoch, resetBotPins, resetBots, resetGroups, onLogout])

  const refreshGroups = React.useCallback(
    async (options?: { silent?: boolean }) => {
      const authEpoch = authEpochRef.current
      const req = groupsEpoch.begin()
      const showLoading = !options?.silent
      if (showLoading) setLoadingGroups(true)
      try {
        const resp = await gatewayApi.listBotGroups(req.signal)
        if (authEpochRef.current !== authEpoch || !req.isCurrent()) return
        if (!Array.isArray(resp.groups) || resp.ok === false) throw new Error("加载失败")
        acceptGroups(sortBotGroupsByActivity(resp.groups))
        groupsLoadedRef.current = true
        groupsLastFetchedAtRef.current = Date.now()
        groupsNeedsRefreshRef.current = false
      } catch (err) {
        if (authEpochRef.current !== authEpoch || !req.isCurrent()) return
        failGroups(err)
      } finally {
        if (authEpochRef.current === authEpoch && req.isCurrent()) setLoadingGroups(false)
      }
    },
    [groupsEpoch, acceptGroups, failGroups]
  )

  const scheduleBackgroundBotsRefresh = React.useCallback(() => {
    if (botsRefreshTimerRef.current !== null) return
    botsRefreshTimerRef.current = window.setTimeout(() => {
      botsRefreshTimerRef.current = null
      void refreshBots({ silent: botsLoadedRef.current })
    }, 800)
  }, [refreshBots])

  const scheduleBackgroundGroupsRefresh = React.useCallback(() => {
    if (groupsRefreshTimerRef.current !== null) return
    groupsRefreshTimerRef.current = window.setTimeout(() => {
      groupsRefreshTimerRef.current = null
      void refreshGroups({ silent: true })
    }, 800)
  }, [refreshGroups])

  // 维护标签页唯一 /console-ws 连接；退出研发壳时断开并清理在途定时器
  React.useEffect(() => {
    const unsubscribe = consoleRealtime.subscribe((msg) => {
      if (msg.type === "console-snapshot") {
        const raw = msg.payload.sessions
        const items = Array.isArray(raw)
          ? (raw as SessionSummaryItem[])
          : raw && typeof raw === "object" && Array.isArray((raw as { items?: unknown }).items)
            ? (raw as { items: SessionSummaryItem[] }).items
            : null
        if (items !== null) syncSessionBadges(items, true)
        return
      }
      if (msg.type === "console-sessions-update") {
        const updatedSessions = Array.isArray(msg.payload.sessions) ? msg.payload.sessions : []
        const updatedEvents = Array.isArray(msg.payload.events) ? msg.payload.events : []
        if (updatedSessions.length > 0) syncSessionBadges(updatedSessions)
        if (
          activeViewRef.current !== "sessions" &&
          hasMeaningfulSessionUpdate(
            updatedSessions,
            updatedEvents,
            sessionNavStateRef.current.knownVisibleIds
          )
        ) {
          setUnreadSessionActivity(true)
        }
        for (const notice of updatedEvents) {
          playSoundForWsEvent(notice, soundEnabledRef.current)
        }
        return
      }
      if (msg.type === "taskbot-update") {
        if (msg.payload.reason === "model-group") {
          notifyModelGroupChangeFromWs()
          scheduleBackgroundBotsRefresh()
          return
        }
        if (msg.payload.reason === "pin" || msg.payload.reason === "activity") {
          scheduleBackgroundBotsRefresh()
          return
        }
        const updatedBotId = typeof msg.payload.botId === "string" ? msg.payload.botId.trim() : ""
        if (updatedBotId) {
          setTaskBotDirtyBots((prev) => ({
            ...prev,
            [updatedBotId]: (prev[updatedBotId] ?? 0) + 1,
          }))
        } else {
          setTaskBotDirtyRevision((prev) => prev + 1)
        }
        if (activeViewRef.current !== "taskbots") setUnreadTaskBotActivity(true)
        scheduleBackgroundBotsRefresh()
        return
      }
      if (msg.type === "botgroup-update") {
        const updatedGroupId =
          typeof msg.payload.groupId === "string" ? msg.payload.groupId.trim() : ""
        if (updatedGroupId) {
          setBotGroupDirtyGroups((prev) => ({
            ...prev,
            [updatedGroupId]: (prev[updatedGroupId] ?? 0) + 1,
          }))
          if (
            typeof msg.payload.latestSeq === "number" &&
            Number.isFinite(msg.payload.latestSeq)
          ) {
            const incomingSeq = msg.payload.latestSeq
            setGroups((prev) => {
              const idx = prev.findIndex((g) => g.id === updatedGroupId)
              if (idx < 0) return prev
              const current = prev[idx]!
              const currentSeq = current.stats?.latestSeq ?? 0
              if (incomingSeq <= currentSeq) return prev
              const next = [...prev]
              next[idx] = {
                ...current,
                stats: {
                  ...current.stats,
                  latestSeq: incomingSeq,
                },
              }
              return next
            })
          }
        } else {
          setBotGroupDirtyRevision((prev) => prev + 1)
        }
        if (msg.payload.reason === "task-status") scheduleBackgroundGroupsRefresh()
        if (activeViewRef.current !== "botgroups") {
          groupsNeedsRefreshRef.current = true
          setUnreadBotGroupActivity(true)
          scheduleBackgroundGroupsRefresh()
        }
      }
    })
    return () => {
      unsubscribe()
      if (botsRefreshTimerRef.current !== null) {
        window.clearTimeout(botsRefreshTimerRef.current)
        botsRefreshTimerRef.current = null
      }
      if (groupsRefreshTimerRef.current !== null) {
        window.clearTimeout(groupsRefreshTimerRef.current)
        groupsRefreshTimerRef.current = null
      }
    }
  }, [
    setGroups,
    syncSessionBadges,
    scheduleBackgroundBotsRefresh,
    scheduleBackgroundGroupsRefresh,
  ])

  React.useEffect(() => {
    const unsub = consoleRealtime.subscribeStatus((status) => {
      if (status === "connected") setHasRealtimeConnected(true)
      setModelGroupRealtimeConnected(status === "connected")
      setRealtimeStatus(status)
    })
    return () => {
      unsub()
      setModelGroupRealtimeConnected(false)
    }
  }, [])

  React.useEffect(() => {
    defaultModelGroupStore.setBotsRefreshListener(() => {
      scheduleBackgroundBotsRefresh()
    })
    return () => {
      defaultModelGroupStore.setBotsRefreshListener(undefined)
    }
  }, [scheduleBackgroundBotsRefresh])

  const patchGroupStats = React.useCallback(
    (
      groupId: string,
      statsPatch: Partial<NonNullable<(typeof groups)[number]["stats"]>>
    ) => {
      setGroups((prev) => {
        const idx = prev.findIndex((g) => g.id === groupId)
        if (idx < 0) return prev
        const current = prev[idx]!
        const prevStats = current.stats ?? {}
        const nextStats = { ...prevStats, ...statsPatch }
        if (
          prevStats.latestSeq === nextStats.latestSeq &&
          prevStats.lastMessageAt === nextStats.lastMessageAt &&
          prevStats.lastMessagePreview === nextStats.lastMessagePreview &&
          prevStats.lastMessageSenderName === nextStats.lastMessageSenderName &&
          prevStats.activeWorkerCount === nextStats.activeWorkerCount &&
          prevStats.taskStatus === nextStats.taskStatus &&
          prevStats.runningWorkerCount === nextStats.runningWorkerCount &&
          prevStats.queuedWorkerCount === nextStats.queuedWorkerCount &&
          prevStats.activeWorkerSummary === nextStats.activeWorkerSummary &&
          prevStats.pendingApprovalCount === nextStats.pendingApprovalCount &&
          prevStats.pendingInputCount === nextStats.pendingInputCount &&
          prevStats.pendingAsk === nextStats.pendingAsk &&
          prevStats.pendingAskCount === nextStats.pendingAskCount &&
          prevStats.pendingAskQuestion === nextStats.pendingAskQuestion &&
          prevStats.pendingAsks === nextStats.pendingAsks
        ) {
          return prev
        }
        const next = [...prev]
        next[idx] = { ...current, stats: nextStats }
        return next
      })
    },
    [setGroups]
  )

  const patchBotStats = React.useCallback(
    (botId: string, patch: TaskBotLiveStatsPatch) => {
      setBots((prev) => {
        const idx = prev.findIndex((b) => b.id === botId)
        if (idx < 0) return prev
        const current = prev[idx]!
        const prevStats = current.stats ?? {}
        const nextStats = { ...prevStats, ...patch.stats }
        const prevHeartbeatRunning = Boolean(current.heartbeatState?.running)
        const nextHeartbeatRunning =
          typeof patch.heartbeatRunning === "boolean"
            ? patch.heartbeatRunning
            : prevHeartbeatRunning
        const prevScheduleRunning = current.scheduleSummary?.runningCount ?? 0
        const nextScheduleRunning =
          typeof patch.runningScheduleCount === "number"
            ? patch.runningScheduleCount
            : prevScheduleRunning
        if (
          prevStats.activeTasks === nextStats.activeTasks &&
          prevStats.awaitingConfirmation === nextStats.awaitingConfirmation &&
          prevStats.runningChatCount === nextStats.runningChatCount &&
          prevStats.runningScheduleCount === nextStats.runningScheduleCount &&
          prevStats.pendingApprovalCount === nextStats.pendingApprovalCount &&
          prevStats.pendingInputCount === nextStats.pendingInputCount &&
          prevHeartbeatRunning === nextHeartbeatRunning &&
          prevScheduleRunning === nextScheduleRunning &&
          current.activeSummary === patch.activeSummary
        ) {
          return prev
        }
        const next = [...prev]
        next[idx] = {
          ...current,
          activeSummary: patch.activeSummary,
          heartbeatState: current.heartbeatState
            ? { ...current.heartbeatState, running: nextHeartbeatRunning }
            : nextHeartbeatRunning
              ? { running: true, consecutiveFailures: 0, recentRuns: [] }
              : undefined,
          scheduleSummary: current.scheduleSummary
            ? { ...current.scheduleSummary, runningCount: nextScheduleRunning }
            : nextScheduleRunning > 0
              ? { totalCount: 0, activeCount: 0, runningCount: nextScheduleRunning }
              : undefined,
          stats: nextStats,
        }
        return next
      })
    },
    []
  )

  const patchBotTags = React.useCallback(
    (botId: string, tags: string[] | undefined) => {
      setBots((prev) => {
        const idx = prev.findIndex((b) => b.id === botId)
        if (idx < 0) return prev
        const current = prev[idx]!
        const next = [...prev]
        next[idx] = tags && tags.length > 0 ? { ...current, tags } : { ...current, tags: undefined }
        return next
      })
    },
    []
  )

  React.useEffect(() => {
    let timer: number | undefined
    const schedule = () => {
      window.clearTimeout(timer)
      if (document.visibilityState !== "visible") return
      if (gatewayUpdateDelay() === 0) void refreshGatewayUpdateState({ silent: true })
      timer = window.setTimeout(schedule, gatewayUpdateDelay())
    }
    schedule()
    document.addEventListener("visibilitychange", schedule)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", schedule)
    }
  }, [])

  React.useEffect(() => {
    let active = true
    void refreshGlobalAccountProfile({ silent: true })
    const refreshMemoryBadge = () => {
      void memoryV2Api
        .getStatus()
        .then((res) => {
          if (active) {
            setPendingMemoryApprovalCount(
              res.engineMode === "openviking_native" ? 0 : res.counts.pendingApprovals
            )
          }
        })
        .catch(() => {})
    }
    refreshMemoryBadge()
    const unsubBadge = subscribeMemoryBadgeSync((count) => {
      if (typeof count === "number") setPendingMemoryApprovalCount(count)
      else refreshMemoryBadge()
    })
    const unsubJump = subscribeMemoryJump(() => {
      setActiveView("memory")
      setHotViews((prev) => updateHotViewLru(prev, "memory"))
      window.history.replaceState(null, "", "#memory")
    })
    const refreshPluginIssue = () => {
      void pluginsApi
        .list()
        .then((res) => {
          if (!active) return
          const items = Array.isArray(res.plugins) ? res.plugins : []
          setHasPluginIssue(
            items.some(
              (p) =>
                Boolean(p.manifestError) ||
                p.circuitOpen ||
                (p.needsPermissionConfirm && (p.addedCapabilities?.length ?? 0) > 0)
            )
          )
        })
        .catch(() => {})
    }
    refreshPluginIssue()
    window.addEventListener(USER_PLUGINS_CHANGED_EVENT, refreshPluginIssue)
    return () => {
      active = false
      unsubBadge()
      unsubJump()
      window.removeEventListener(USER_PLUGINS_CHANGED_EVENT, refreshPluginIssue)
    }
  }, [])

  const badgeRequestId = React.useRef(0)
  const hasOpenTasks = taskBoardBadge.attentionCount + taskBoardBadge.runningCount > 0
  const badgeFlight = React.useRef({ busy: false, pending: false })
  const refreshTaskBoardBadge = React.useCallback(function refreshBadge() {
    const state = badgeFlight.current
    if (state.busy) {
      state.pending = true
      return
    }
    state.busy = true
    const authEpoch = authEpochRef.current
    const requestId = ++badgeRequestId.current
    void gatewayApi
      .getTaskBoardBadge()
      .then((res) => {
        if (authEpochRef.current !== authEpoch || requestId !== badgeRequestId.current) return
        setTaskBoardBadge({
          ok: res.ok ?? true,
          attentionCount: res.attentionCount ?? 0,
          runningCount: res.runningCount ?? 0,
          todayDone: res.todayDone ?? 0,
          todayTotal: res.todayTotal ?? 0,
          byGroup: res.byGroup ?? {},
        })
      })
      .catch(() => {})
      .finally(() => {
        state.busy = false
        if (state.pending) {
          state.pending = false
          if (!document.hidden) refreshBadge()
        }
      })
  }, [])

  React.useEffect(() => { refreshTaskBoardBadge() }, [refreshTaskBoardBadge])
  useBoardSignals(true, refreshTaskBoardBadge)

  React.useEffect(() => {
    if (!botsLoadedRef.current) void refreshBots()
    const groupsStale =
      !groupsLoadedRef.current ||
      groupsNeedsRefreshRef.current ||
      Date.now() - groupsLastFetchedAtRef.current > 30_000
    if (
      !groupsLoadedRef.current ||
      ((activeView === "botgroups" || activeView === "skills") && groupsStale)
    ) {
      void refreshGroups({ silent: groupsLoadedRef.current })
    }
    if (
      !hotViews.includes("sessions") &&
      activeView !== "sessions" &&
      !initialSessionsRef.current
    ) {
      initialSessionsRef.current = true
      const authEpoch = authEpochRef.current
      const req = sessionBadgeEpoch.begin()
      sessionsApi
        .listAll({ limit: 500, signal: req.signal })
        .then((resp) => {
          if (authEpochRef.current !== authEpoch || !req.isCurrent()) return
          if (Array.isArray(resp.items)) syncSessionBadges(resp.items, true)
        })
        .catch(() => {})
    }
  }, [activeView, hotViews, refreshBots, refreshGroups, sessionBadgeEpoch, syncSessionBadges])

  const handleConsumeDirtyGroup = React.useCallback((groupId: string) => {
    setBotGroupDirtyGroups((prev) => {
      if (!(groupId in prev)) return prev
      const next = { ...prev }
      delete next[groupId]
      return next
    })
  }, [])

  const handleConsumeDirtyBot = React.useCallback((botId: string) => {
    setTaskBotDirtyBots((prev) => {
      if (!(botId in prev)) return prev
      const next = { ...prev }
      delete next[botId]
      return next
    })
  }, [])

  React.useEffect(() => {
    const onHash = () => {
      if (window.location.hash.startsWith("#/office")) return
      const next = readViewFromHash()
      const inner = normalizeDevInnerHash(window.location.hash)
      setActiveView(next)
      if (next === "plugin-page") setActivePluginPageKey(readPluginPageKeyFromHash())
      if (inner === "#system/nodes") setOpenNodesRequest((count) => count + 1)
      if (inner === "#taskbots/model-groups") {
        setTaskBotModeRequest({ mode: "model-groups", nonce: Date.now() })
      }
      if (isHotKeepAliveView(next)) setHotViews((prev) => updateHotViewLru(prev, next))
    }
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])

  const handleSelectView = React.useCallback((view: ConsoleNavView) => {
    setActiveView(view)
    if (isHotKeepAliveView(view)) setHotViews((prev) => updateHotViewLru(prev, view))
    if (view !== "plugin-page") window.history.replaceState(null, "", `#${view}`)
  }, [])

  const handleOpenPluginPage = React.useCallback((pluginId: string, panelId: string) => {
    const key = makePanelSlotKey(pluginId, panelId)
    setActivePluginPageKey(key)
    setActiveView("plugin-page")
    window.history.replaceState(
      null,
      "",
      `#plugin-page/${encodeURIComponent(pluginId)}/${encodeURIComponent(panelId)}`
    )
  }, [])

  const handleSelectPluginPageByKey = React.useCallback(
    (key: string) => {
      const sep = key.indexOf(":")
      if (sep <= 0) return
      handleOpenPluginPage(key.slice(0, sep), key.slice(sep + 1))
    },
    [handleOpenPluginPage]
  )

  React.useEffect(() => {
    const onOpenPlugins = () => handleSelectView("plugins")
    window.addEventListener(OPEN_SYSTEM_PLUGINS_EVENT, onOpenPlugins)
    return () => window.removeEventListener(OPEN_SYSTEM_PLUGINS_EVENT, onOpenPlugins)
  }, [handleSelectView])

  const pendingTaskBotCount = bots.reduce(
    (sum, b) => sum + (b.stats?.awaitingConfirmation ?? 0),
    0
  )
  const petSignals = React.useMemo<PluginPetSignals>(
    () =>
      deriveConsolePetSignals({
        disconnected: hasRealtimeConnected && realtimeStatus === "disconnected",
        sessionRunningCount: petRunningSessionsCount,
        sessionQueuedCount: petQueuedSessionsCount,
        pendingSessionApprovalCount,
        pendingMemoryApprovalCount,
        bots,
        groups,
        failurePulse: petFailurePulse,
      }),
    [
      bots,
      groups,
      pendingMemoryApprovalCount,
      pendingSessionApprovalCount,
      petFailurePulse,
      petQueuedSessionsCount,
      petRunningSessionsCount,
      hasRealtimeConnected,
      realtimeStatus,
    ]
  )
  const navDots = React.useMemo(
    () =>
      deriveWorkspaceNavDots(activeView, {
        runningSessionsCount,
        unreadSessionActivity,
        bots,
        unreadTaskBotActivity,
        groups,
        unreadBotGroupActivity,
      }),
    [
      activeView,
      runningSessionsCount,
      unreadSessionActivity,
      bots,
      unreadTaskBotActivity,
      groups,
      unreadBotGroupActivity,
    ]
  )

  const handleNavigatePluginView = React.useCallback(
    (view: string) => handleSelectView(view as ConsoleNavView),
    [handleSelectView]
  )

  const handleOpenTemplatesView = React.useCallback(
    (focus?: Omit<TemplatesViewFocusRequest, "nonce">) => {
      if (focus) setTemplatesFocusRequest({ ...focus, nonce: Date.now() })
      handleSelectView("templates")
    },
    [handleSelectView]
  )

  const [pendingLocalFilesTarget, setPendingLocalFilesTarget] =
    React.useState<PendingLocalFilesTarget | null>(() => peekPendingLocalFilesTarget())

  React.useEffect(() => {
    return subscribeLocalFilesNavigation((target) => {
      setPendingLocalFilesTarget(target)
      handleSelectView("files")
    })
  }, [handleSelectView])

  const handleQuoteLocalFileToChat = React.useCallback(
    (target: QuoteTargetSelection, absolutePath: string) => {
      const quoted = formatQuotedFilePath(absolutePath)
      if (!quoted) return
      enqueuePendingChatQuote({
        targetKind: target.kind,
        targetId: target.id,
        text: quoted,
      })
      if (target.kind === "taskbot") {
        handleSelectView("taskbots")
      } else if (target.kind === "botgroup") {
        handleSelectView("botgroups")
      } else {
        handleSelectView("sessions")
      }
      toast.add({ title: "已将文件路径填入输入框", type: "success" })
    },
    [handleSelectView]
  )

  const handleAppliedBlueprintJump = React.useCallback(
    (groupId: string, missingSkills: BlueprintMissingSkillNotice[] = []) => {
      setPendingSelectGroup({ groupId, missingSkills })
      handleSelectView("botgroups")
    },
    [handleSelectView]
  )

  const handleJumpToGroupMessageFromBoard = React.useCallback(
    (groupId: string, seq: number, fallbackSeq?: number) => {
      setPendingSelectGroup({
        groupId,
        missingSkills: [],
        targetSeq: seq,
        ...(fallbackSeq !== undefined ? { targetFallbackSeq: fallbackSeq } : {}),
      })
      handleSelectView("botgroups")
    },
    [handleSelectView]
  )

  const handleOpenGlobalTaskBoard = React.useCallback(
    (groupId?: string) => {
      setTaskBoardInitialGroupId(groupId || null)
      handleSelectView("task-board")
    },
    [handleSelectView]
  )

  const handleCreatedBotJump = React.useCallback(
    (botId: string, meta?: { missingSkills?: string[] }) => {
      setPendingSelectBot({ botId, missingSkills: meta?.missingSkills })
      handleSelectView("taskbots")
    },
    [handleSelectView]
  )

  const [launcherPrefs, setLauncherPrefs] = React.useState<UnifiedLauncherPrefs>(() =>
    loadLauncherPrefs()
  )
  const [launcherDraft, setLauncherDraft] = React.useState<UnifiedLauncherDraftState>(() => {
    const initial = loadLauncherPrefs()
    return {
      mode: initial.mode,
      sessionType: "development",
      workspace: initial.recentWorkspaces[0] ?? "",
      modelSelection: { provider: "", model: "", reasoningEffort: "" },
      permission: "",
      prompt: "",
      files: [],
      selectedBotId: initial.lastBotId ?? "",
      selectedGroupId: initial.lastGroupId ?? "",
    }
  })
  const [launcherFocusToken, setLauncherFocusToken] = React.useState(0)
  const [launcherModeCalibrated, setLauncherModeCalibrated] = React.useState(false)
  const [telemetrySession, setTelemetrySession] = React.useState<string>()

  const patchLauncherDraft = React.useCallback((patch: Partial<UnifiedLauncherDraftState>) => {
    setLauncherDraft((prev) => ({ ...prev, ...patch }))
  }, [])

  const updateLauncherPrefs = React.useCallback(
    (updater: (prev: UnifiedLauncherPrefs) => UnifiedLauncherPrefs) => {
      setLauncherPrefs((prev) => {
        const next = updater(prev)
        saveLauncherPrefs(next)
        return next
      })
    },
    []
  )

  // 列表首次加载完成后校准记住的模式与默认选中对象（不存在则平滑回退 direct）
  React.useEffect(() => {
    if (launcherModeCalibrated || !botsReady || !groupsReady) return
    setLauncherModeCalibrated(true)
    const resolvedMode = resolveLauncherModeFallback(launcherPrefs, bots, groups)
    if (resolvedMode !== launcherDraft.mode) {
      setLauncherDraft((prev) => ({ ...prev, mode: resolvedMode }))
    }
  }, [bots, botsReady, groups, groupsReady, launcherDraft.mode, launcherModeCalibrated, launcherPrefs])

  // 兼容「本地文件」引用到新建会话草稿
  usePendingChatQuote(["new-session"], activeView === "launcher", (quote) => {
    setLauncherDraft((prev) => ({
      ...prev,
      prompt: appendQuotedPath(prev.prompt, quote.text),
    }))
    setLauncherFocusToken((n) => n + 1)
  })

  const handleLauncherCreatedSession = React.useCallback(
    (sessionId: string) => {
      const ws = launcherDraft.workspace.trim()
      updateLauncherPrefs((prev) => ({
        ...prev,
        mode: "direct",
        recentWorkspaces:
          launcherDraft.sessionType === "development" && ws
            ? pushRecentId(prev.recentWorkspaces, ws)
            : prev.recentWorkspaces,
      }))
      setLauncherDraft((prev) => ({ ...prev, prompt: "", files: [] }))
      recordRecentChatTarget({ kind: "session", id: sessionId, title: sessionId })
      toast.add({ title: "新会话已创建", type: "success" })
      setTelemetrySession(sessionId)
      handleSelectView("sessions")
    },
    [handleSelectView, launcherDraft.sessionType, launcherDraft.workspace, updateLauncherPrefs]
  )

  const completeSentToTaskBot = React.useCallback(
    (botId: string, clearLauncherDraft: boolean) => {
      const matched = bots.find((b) => b.id === botId)
      updateLauncherPrefs((prev) => ({
        ...prev,
        mode: "taskbot",
        lastBotId: botId,
        recentBotIds: pushRecentId(prev.recentBotIds, botId),
      }))
      setLauncherDraft((prev) =>
        applySentTargetToLauncherDraft(prev, {
          clearDraft: clearLauncherDraft,
          targetKind: "taskbot",
          targetId: botId,
        })
      )
      recordRecentChatTarget({ kind: "taskbot", id: botId, title: matched?.name || botId })
      toast.add({ title: "已发送至智能体", type: "success" })
      setPendingSelectBot({ botId })
      handleSelectView("taskbots")
    },
    [bots, handleSelectView, updateLauncherPrefs]
  )

  const handleLauncherSentToTaskBot = React.useCallback(
    (botId: string) => completeSentToTaskBot(botId, true),
    [completeSentToTaskBot]
  )

  const handleSessionDraftSentToTaskBot = React.useCallback(
    (botId: string) => completeSentToTaskBot(botId, false),
    [completeSentToTaskBot]
  )

  const completeSentToBotGroup = React.useCallback(
    (groupId: string, clearLauncherDraft: boolean) => {
      const matched = groups.find((g) => g.id === groupId)
      updateLauncherPrefs((prev) => ({
        ...prev,
        mode: "botgroup",
        lastGroupId: groupId,
        recentGroupIds: pushRecentId(prev.recentGroupIds, groupId),
      }))
      setLauncherDraft((prev) =>
        applySentTargetToLauncherDraft(prev, {
          clearDraft: clearLauncherDraft,
          targetKind: "botgroup",
          targetId: groupId,
        })
      )
      recordRecentChatTarget({ kind: "botgroup", id: groupId, title: matched?.name || groupId })
      toast.add({ title: "已发送至协作群", type: "success" })
      setPendingSelectGroup({ groupId, missingSkills: [] })
      handleSelectView("botgroups")
    },
    [groups, handleSelectView, updateLauncherPrefs]
  )

  const handleLauncherSentToBotGroup = React.useCallback(
    (groupId: string) => completeSentToBotGroup(groupId, true),
    [completeSentToBotGroup]
  )

  const handleSessionDraftSentToBotGroup = React.useCallback(
    (groupId: string) => completeSentToBotGroup(groupId, false),
    [completeSentToBotGroup]
  )

  React.useEffect(() => {
    const jump = (event: Event) => {
      const { kind, id, seq } = (event as CustomEvent<TelemetryTarget>).detail
      if (kind === "taskbot") handleCreatedBotJump(id)
      else if (kind === "botgroup") {
        if (seq) handleJumpToGroupMessageFromBoard(id, seq)
        else handleAppliedBlueprintJump(id)
      } else if (kind === "session") {
        setTelemetrySession(id)
        handleSelectView("sessions")
      }
    }
    window.addEventListener(telemetryJumpEvent, jump)
    consumeNeedsJump()
    return () => window.removeEventListener(telemetryJumpEvent, jump)
  }, [
    handleCreatedBotJump,
    handleAppliedBlueprintJump,
    handleJumpToGroupMessageFromBoard,
    handleSelectView,
  ])

  return (
    <PluginHostProvider
      activeView={activeView}
      onNavigateView={handleNavigatePluginView}
      onOpenPagePanel={handleOpenPluginPage}
      hasRunningSession={runningSessionsCount > 0}
      petSignals={petSignals}
    >
      <ConsoleShellFrame
        activeView={activeView}
        activePluginPageKey={activePluginPageKey}
        onSelectView={(view) => {
          if (view === "task-board" && hasOpenTasks) setTaskBoardInitialGroupId("")
          if (view === "launcher") setLauncherFocusToken((n) => n + 1)
          handleSelectView(view)
        }}
        onSelectPluginPage={handleSelectPluginPageByKey}
        onOpenAccount={() => {
          setOpenAccountRequest((count) => count + 1)
          handleSelectView("system")
        }}
        gatewayVersion={health?.gatewayVersion}
        pendingSessionApprovalCount={pendingSessionApprovalCount}
        pendingTaskBotCount={pendingTaskBotCount}
        taskBoardAttentionCount={taskBoardBadge.attentionCount}
        taskBoardRunningCount={taskBoardBadge.runningCount}
        pendingMemoryApprovalCount={pendingMemoryApprovalCount}
        hasPluginIssue={hasPluginIssue}
        hasSessionActivity={navDots.hasSessionActivity}
        sessionActivityPulse={navDots.sessionActivityPulse}
        hasTaskBotActivity={navDots.hasTaskBotActivity}
        taskBotActivityPulse={navDots.taskBotActivityPulse}
        hasBotGroupActivity={navDots.hasBotGroupActivity}
        botGroupActivityTone={navDots.botGroupActivityTone}
        botGroupActivityPulse={navDots.botGroupActivityPulse}
        hasGatewayUpdate={gatewayUpdatePresentation.hasUpdateIndicator}
        gatewayUpdateVersion={gatewayUpdatePresentation.targetVersion}
        soundEnabled={soundEnabled}
        onToggleSound={async () => {
          const next = await toggleSound()
          toast.add({
            title: next ? "提示音已开启" : "提示音已关闭",
            type: "info",
          })
        }}
      >
        {activeView === "launcher" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <UnifiedLauncherView
                draft={launcherDraft}
                onPatchDraft={patchLauncherDraft}
                recentWorkspaces={launcherPrefs.recentWorkspaces}
                recentBotIds={launcherPrefs.recentBotIds}
                recentGroupIds={launcherPrefs.recentGroupIds}
                bots={bots}
                groups={groups}
                loadingBots={loadingBots || (!botsReady && !botError)}
                botsError={botError}
                onRefreshBots={() => void refreshBots()}
                loadingGroups={loadingGroups || (!groupsReady && !groupError)}
                groupsError={groupError}
                onRefreshGroups={() => void refreshGroups()}
                focusToken={launcherFocusToken}
                onOpenProviders={() => handleSelectView("providers")}
                onOpenTaskBots={() => handleSelectView("taskbots")}
                onOpenTemplates={() => handleOpenTemplatesView()}
                onOpenBotGroups={() => handleSelectView("botgroups")}
                onCreatedSession={handleLauncherCreatedSession}
                onSentToTaskBot={handleLauncherSentToTaskBot}
                onSentToBotGroup={handleLauncherSentToBotGroup}
              />
            </ConsoleViewBoundary>
          </div>
        )}
        {shouldKeepViewMounted("sessions", activeView, hotViews) && (
          <div
            className={
              activeView === "sessions" ? "flex h-full min-h-0 flex-1 flex-col" : "hidden"
            }
            aria-hidden={activeView !== "sessions"}
          >
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <SessionsView
                active={activeView === "sessions"}
                telemetrySession={telemetrySession}
                onTelemetryOpened={setTelemetrySession}
                onSessionsSync={(list) => syncSessionBadges(list, true)}
                onOpenProviders={() => handleSelectView("providers")}
                bots={bots}
                groups={groups}
                loadingBots={loadingBots || (!botsReady && !botError)}
                botsError={botError}
                onRefreshBots={() => void refreshBots()}
                loadingGroups={loadingGroups || (!groupsReady && !groupError)}
                groupsError={groupError}
                onRefreshGroups={() => void refreshGroups()}
                recentBotIds={launcherPrefs.recentBotIds}
                recentGroupIds={launcherPrefs.recentGroupIds}
                onOpenTaskBots={() => handleSelectView("taskbots")}
                onOpenTemplates={() => handleOpenTemplatesView()}
                onOpenBotGroups={() => handleSelectView("botgroups")}
                onSentToTaskBot={handleSessionDraftSentToTaskBot}
                onSentToBotGroup={handleSessionDraftSentToBotGroup}
              />
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "providers" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <ProvidersView />
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "usage" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <UsageView />
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "automation" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <AutomationView />
            </ConsoleViewBoundary>
          </div>
        )}
        {shouldKeepViewMounted("botgroups", activeView, hotViews) && (
          <div
            className={
              activeView === "botgroups" ? "flex h-full min-h-0 flex-1 flex-col" : "hidden"
            }
            aria-hidden={activeView !== "botgroups"}
          >
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <CallbackProvider jump={handleCreatedBotJump}>
                <BotGroupsView
                  active={activeView === "botgroups"}
                  groups={groups}
                  allBots={bots}
                  loadingGroups={loadingGroups || (!groupsReady && !groupError)}
                  groupError={groupError}
                  onRefreshGroups={refreshGroups}
                  onRefreshBots={refreshBots}
                  onPatchGroupStats={patchGroupStats}
                  dirtyRevision={botGroupDirtyRevision}
                  dirtyGroupRevisions={botGroupDirtyGroups}
                  onConsumeDirtyGroup={handleConsumeDirtyGroup}
                  onOpenProviders={() => handleSelectView("providers")}
                  onOpenSkills={() => handleSelectView("skills")}
                  onOpenTemplatesView={handleOpenTemplatesView}
                  onOpenTaskBot={handleCreatedBotJump}
                  pendingSelectGroup={pendingSelectGroup}
                  onConsumePendingSelectGroup={() => setPendingSelectGroup(null)}
                  taskBoardByGroup={taskBoardBadge.byGroup}
                  onOpenGlobalTaskBoard={handleOpenGlobalTaskBoard}
                  onTaskBoardBadgeSync={refreshTaskBoardBadge}
                />
              </CallbackProvider>
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "task-board" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />} resetKeys={[activeView]} fallbackActionLabel="返回会话" onFallbackAction={() => handleSelectView("sessions")}>
              <CallbackProvider jump={handleCreatedBotJump}>
                <TaskBoardView
                  active={activeView === "task-board"}
                  initialGroupId={taskBoardInitialGroupId}
                  onConsumeInitialGroupId={() => setTaskBoardInitialGroupId(null)}
                  onJumpToGroupMessage={handleJumpToGroupMessageFromBoard}
                  onBadgeSync={refreshTaskBoardBadge}
                />
              </CallbackProvider>
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "files" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />} resetKeys={[activeView]} fallbackActionLabel="返回会话" onFallbackAction={() => handleSelectView("sessions")}>
              <LocalFilesView
                bots={bots}
                groups={groups}
                onQuoteToChat={handleQuoteLocalFileToChat}
                initialTarget={pendingLocalFilesTarget}
                onClearInitialTarget={() => {
                  if (pendingLocalFilesTarget) {
                    clearPendingLocalFilesTarget(pendingLocalFilesTarget.nonce)
                  }
                  setPendingLocalFilesTarget(null)
                }}
                onReturnToOrigin={(returnHash) => {
                  if (returnHash) {
                    window.location.hash = returnHash
                  }
                }}
              />
            </ConsoleViewBoundary>
          </div>
        )}
        {shouldKeepViewMounted("taskbots", activeView, hotViews) && (
          <div
            className={
              activeView === "taskbots" ? "flex h-full min-h-0 flex-1 flex-col" : "hidden"
            }
            aria-hidden={activeView !== "taskbots"}
          >
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <TaskBotsView
                active={activeView === "taskbots"}
                bots={bots}
                groups={groups}
                loadingBots={loadingBots || (!botsReady && !botError)}
                botsError={botError}
                botsSyncedAt={botsSyncedAt}
                onRefreshBots={refreshBots}
                onRefreshGroups={refreshGroups}
                onPatchBotStats={patchBotStats}
                onPatchBotTags={patchBotTags}
                optimisticPins={optimisticPins}
                onTogglePin={toggleBotPin}
                dirtyRevision={taskBotDirtyRevision}
                dirtyBotRevisions={taskBotDirtyBots}
                onConsumeDirtyBot={handleConsumeDirtyBot}
                onOpenProviders={() => handleSelectView("providers")}
                onOpenSkills={() => handleSelectView("skills")}
                onOpenTemplatesView={handleOpenTemplatesView}
                onJumpToGroupMessage={handleJumpToGroupMessageFromBoard}
                onOpenNewBotGroup={handleAppliedBlueprintJump}
                pendingSelectBot={pendingSelectBot}
                onConsumePendingSelectBot={() => setPendingSelectBot(null)}
                workspaceModeRequest={taskBotModeRequest}
                onConsumeWorkspaceModeRequest={() => setTaskBotModeRequest(null)}
              />
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "templates" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <TemplatesView
                active={activeView === "templates"}
                bots={bots}
                groups={groups}
                focusRequest={templatesFocusRequest}
                onOpenProviders={() => handleSelectView("providers")}
                onRefreshGroups={refreshGroups}
                onRefreshBots={refreshBots}
                onAppliedBlueprintSelect={handleAppliedBlueprintJump}
                onCreatedBotSelect={handleCreatedBotJump}
              />
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "memory" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <MemoryView />
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "skills" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <SkillsView
                active={activeView === "skills"}
                bots={bots}
                groups={groups}
                onRefreshBots={refreshBots}
                onOpenPlugins={() => handleSelectView("plugins")}
              />
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "plugins" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <PluginsView
                active={activeView === "plugins"}
                onIssueChange={setHasPluginIssue}
                onOpenSkills={() => handleSelectView("skills")}
              />
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "plugin-page" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <PluginPageView
                active={activeView === "plugin-page"}
                activePageKey={activePluginPageKey}
                onOpenPlugins={() => handleSelectView("plugins")}
              />
            </ConsoleViewBoundary>
          </div>
        )}
        {activeView === "system" && (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <ConsoleViewBoundary fallback={<ViewFallback />}>
              <SystemView
                onLogout={handleLogout}
                openNodesRequest={openNodesRequest}
                openAccountRequest={openAccountRequest}
                onSelectView={(view) => handleSelectView(view)}
              />
            </ConsoleViewBoundary>
          </div>
        )}
      </ConsoleShellFrame>
    </PluginHostProvider>
  )
}

function ConsoleShellFrame({
  activePluginPageKey,
  onSelectPluginPage,
  ...appShellProps
}: Omit<React.ComponentProps<typeof AppShell>, "pagePanels" | "onOpenCommandPalette"> & {
  activePluginPageKey: string | null
  onSelectPluginPage: (key: string) => void
}) {
  const host = usePluginHost()
  const sidebarNavPanels = React.useMemo(
    () =>
      (host?.sidebarNavPanels ?? []).map((s) => ({
        key: s.key,
        title: s.panel.title || s.plugin.name || s.plugin.id,
        pluginName: s.plugin.name || s.plugin.id,
        icon: s.panel.icon,
        logoSrc: s.logoSrc,
        displayMode: s.displayMode,
      })),
    [host?.sidebarNavPanels]
  )
  const handleSelectSidebarPanel = React.useCallback(
    (key: string) => {
      const matched = host?.sidebarNavPanels.find((s) => s.key === key)
      if (matched && host) {
        host.openPanel(matched.plugin.id, matched.panel.id, { openMode: matched.openMode })
        return
      }
      onSelectPluginPage(key)
    },
    [host, onSelectPluginPage]
  )
  return (
    <AppShell
      {...appShellProps}
      pagePanels={sidebarNavPanels}
      activePluginPageKey={activePluginPageKey}
      onSelectPluginPage={handleSelectSidebarPanel}
      onOpenCommandPalette={host?.openCommandPalette}
    />
  )
}

function NodeScopedDevShell({
  health,
  onLogout,
}: {
  health: GatewayHealth | null
  onLogout: () => void
}) {
  const { epoch } = useActiveRemoteNode()
  return (
    <ConsoleErrorBoundary>
      <DevConsoleRoot key={epoch} health={health} onLogout={onLogout} />
      <SkillInstallQueuePill />
    </ConsoleErrorBoundary>
  )
}

/**
 * `/dev` 研发控制台壳（懒加载入口，内含按需加载的 SessionsView 及全量研发视图）。
 */
export function DevShell({
  health,
  onLogout,
}: {
  health: GatewayHealth | null
  onLogout: () => void
}) {
  return (
    <RemoteNodesProvider>
      <NodeScopedDevShell health={health} onLogout={onLogout} />
    </RemoteNodesProvider>
  )
}
