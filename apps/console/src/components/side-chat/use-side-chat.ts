import * as React from "react"
import {
  SideChatApiError,
  abortSideChatTurn,
  createSideChatTurn,
  deleteSideChatThread,
  fetchSideChatThread,
  generateClientRequestId,
  isTerminalEvent,
  pollSideChatEvents,
  shouldUsePollingMode,
  streamSideChatSse,
} from "@/lib/side-chat-api"
import {
  applySideChatEvent,
  applyTaskBotContextChange,
  buildQuotePayloadFields,
  buildSideChatModelOverride,
  buildSideChatThreadKey,
  buildSummaryTitleFromPrompt,
  computeBackoffDelayMs,
  createEmptySideChatEntry,
  isOldProjectThread,
  isSideChatGenerating,
  mergeServerSnapshot,
  shouldReuseSideChatPendingRequest,
  upsertThreadSummary,
  isSideChatSummaryGenerating,
} from "@/lib/side-chat-store"
import type {
  SideChatEntryState,
  SideChatEvent,
  SideChatModelPreference,
  SideChatPendingRequest,
  SideChatQuoteDraft,
  SideChatScope,
  SideChatTurnView,
} from "@/lib/side-chat-types"

const FOREGROUND_POLL_MS = 1000
const COLLAPSED_POLL_MS = 5000

export interface UseSideChatOptions {
  /** 当前页面视图是否处于激活状态。 */
  active: boolean
  /** 抽屉是否展开（收起且生成中降频轮询并主动断 SSE，断开 ≠ Abort）。 */
  open: boolean
  scope: SideChatScope | null
  /** TaskBot 权威上下文代次（变化时立即清空旧草稿/引用/待重试请求）。 */
  contextEpoch?: number
  /** TaskBot 权威绑定项目 ID（变化时立即清空旧草稿/引用/待重试请求）。 */
  boundProjectId?: string | null
  /** 旁聊默认模型覆盖偏好（follow_target 时不传覆盖字段）。 */
  modelPreference?: SideChatModelPreference
  onUnreadComplete?: (key: string) => void
}

export interface UseSideChatResult {
  entry: SideChatEntryState
  allEntries: ReadonlyMap<string, SideChatEntryState>
  refresh: (opts?: { silent?: boolean }) => Promise<void>
  openHistory: () => Promise<void>
  loadMore: () => Promise<void>
  selectThread: (sideChatId: string) => Promise<void>
  startNewThread: () => void
  dismissWindowTrimNotice: () => void
  setDraft: (next: string) => void
  setQuote: (quote: SideChatQuoteDraft | null) => void
  send: (overridePrompt?: string) => Promise<boolean>
  retryTurn: (turn: SideChatTurnView) => Promise<boolean>
  abort: () => Promise<void>
  requestClear: () => Promise<void>
  requestDeleteThread: (target?: { sideChatId: string; title?: string }) => void
  cancelClearConfirm: () => void
  confirmClearAndAbort: () => Promise<void>
  markRead: (key: string) => void
  openWithDraftAndQuote: (params: {
    scope: SideChatScope
    draft?: string
    quote?: SideChatQuoteDraft | null
    appendDraft?: boolean
  }) => void
  hasAnyHistoryForPrefix: (prefix: string) => boolean
  isAnyGeneratingForPrefix: (prefix: string) => boolean
}

export function useSideChat({
  active,
  open,
  scope,
  contextEpoch,
  boundProjectId,
  modelPreference,
  onUnreadComplete,
}: UseSideChatOptions): UseSideChatResult {
  const [entries, setEntries] = React.useState<Map<string, SideChatEntryState>>(
    () => new Map()
  )
  const entriesRef = React.useRef(entries)
  React.useLayoutEffect(() => { entriesRef.current = entries })

  const activeKey = scope ? buildSideChatThreadKey(scope) : ""
  const openRef = React.useRef(open)
  React.useLayoutEffect(() => { openRef.current = open })
  const activeKeyRef = React.useRef(activeKey)
  React.useLayoutEffect(() => { activeKeyRef.current = activeKey })
  const onUnreadCompleteRef = React.useRef(onUnreadComplete)
  React.useLayoutEffect(() => { onUnreadCompleteRef.current = onUnreadComplete })
  const modelPrefRef = React.useRef<SideChatModelPreference | undefined>(modelPreference)
  React.useLayoutEffect(() => { modelPrefRef.current = modelPreference })
  const boundProjectIdRef = React.useRef<string | null | undefined>(boundProjectId)
  React.useLayoutEffect(() => { boundProjectIdRef.current = boundProjectId })

  // 记录单页每个线程当前正在进行的唯一流式/轮询控制器（绝不并发双拉）。
  const streamAbortMapRef = React.useRef<Map<string, AbortController>>(new Map())
  const pollTimerMapRef = React.useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const retryAttemptMapRef = React.useRef<Map<string, number>>(new Map())
  const inFlightKeysRef = React.useRef<Set<string>>(new Set())
  const sseDisabledKeysRef = React.useRef<Set<string>>(new Set())

  const updateEntry = React.useCallback(
    (
      key: string,
      fallbackScope: SideChatScope,
      updater: (prev: SideChatEntryState) => SideChatEntryState
    ) => {
      setEntries((prev) => {
        const current = prev.get(key) ?? createEmptySideChatEntry(fallbackScope)
        const next = updater(current)
        if (next === current) return prev
        const map = new Map(prev)
        map.set(key, next)
        return map
      })
    },
    []
  )

  const stopTransport = React.useCallback((key: string) => {
    const ctrl = streamAbortMapRef.current.get(key)
    if (ctrl) {
      streamAbortMapRef.current.delete(key)
      ctrl.abort()
    }
    const timer = pollTimerMapRef.current.get(key)
    if (timer !== undefined) {
      pollTimerMapRef.current.delete(key)
      clearTimeout(timer)
    }
    inFlightKeysRef.current.delete(key)
  }, [])

  React.useEffect(() => {
    const abortMap = streamAbortMapRef.current
    const timerMap = pollTimerMapRef.current
    return () => {
      for (const ctrl of abortMap.values()) ctrl.abort()
      abortMap.clear()
      for (const timer of timerMap.values()) clearTimeout(timer)
      timerMap.clear()
    }
  }, [])

  const getEntrySnapshot = React.useCallback(
    (targetScope: SideChatScope): SideChatEntryState => {
      const key = buildSideChatThreadKey(targetScope)
      return entriesRef.current.get(key) ?? createEmptySideChatEntry(targetScope)
    },
    []
  )

  // TaskBot 切项目/代次变更时立即清空本页旧草稿、旧引用与旧待重试请求，并中断旧订阅。
  React.useEffect(() => {
    if (!scope || scope.scopeType !== "taskbot") return
    if (contextEpoch === undefined && boundProjectId === undefined) return
    const key = buildSideChatThreadKey(scope)
    const current = entriesRef.current.get(key)
    if (!current) {
      updateEntry(key, scope, (prev) =>
        applyTaskBotContextChange(prev, contextEpoch, boundProjectId)
      )
      return
    }
    const next = applyTaskBotContextChange(current, contextEpoch, boundProjectId)
    if (next !== current) {
      if (
        current.contextEpoch !== next.contextEpoch ||
        (current.boundProjectId ?? null) !== (next.boundProjectId ?? null)
      ) {
        stopTransport(key)
      }
      updateEntry(key, scope, () => next)
    }
  }, [scope?.scopeType, scope?.scopeId, contextEpoch, boundProjectId, stopTransport, updateEntry])

  const reconcileThread = React.useCallback(
    async (
      targetScope: SideChatScope,
      opts?: {
        silent?: boolean
        beforeTurnId?: string
        sideChatId?: string
        limit?: number
        preserveDraftNewThread?: boolean
        threadsOnly?: boolean
      }
    ) => {
      const key = buildSideChatThreadKey(targetScope)
      if (!opts?.silent) {
        updateEntry(key, targetScope, (prev) => ({
          ...prev,
          loading: opts?.beforeTurnId || opts?.threadsOnly ? prev.loading : true,
          loadingMore: Boolean(opts?.beforeTurnId),
          threadsLoading: opts?.threadsOnly ? true : prev.threadsLoading,
        }))
      }
      try {
        const current = getEntrySnapshot(targetScope)
        const requestedSideChatId =
          opts?.sideChatId !== undefined
            ? opts.sideChatId
            : (opts?.preserveDraftNewThread ? undefined : (current.selectedSideChatId ?? current.thread?.sideChatId))
        const resp = await fetchSideChatThread({
          scopeType: targetScope.scopeType,
          scopeId: targetScope.scopeId,
          targetBotId: targetScope.targetBotId,
          threadId: targetScope.threadId ?? (targetScope.scopeType === "taskbot" ? "primary" : undefined),
          sideChatId: requestedSideChatId || undefined,
          beforeTurnId: opts?.beforeTurnId,
          limit: opts?.limit ?? 16,
          ...buildSideChatModelOverride(modelPrefRef.current),
        })
        const activeThread = resp.activeThread !== undefined ? resp.activeThread : resp.thread
        const currentActiveProjectId =
          resp.boundProjectId !== undefined
            ? resp.boundProjectId
            : targetScope.scopeType === "taskbot"
              ? boundProjectIdRef.current
              : undefined

        if (opts?.threadsOnly) {
          updateEntry(key, targetScope, (prev) => ({
            ...prev,
            threads: resp.threads ? resp.threads.slice() : prev.threads,
            threadsLoading: false,
            boundProjectId: currentActiveProjectId ?? prev.boundProjectId,
            boundProjectName:
              resp.boundProjectName !== undefined ? resp.boundProjectName : prev.boundProjectName,
          }))
          return
        }

        updateEntry(key, targetScope, (prev) =>
          mergeServerSnapshot(prev, activeThread, {
            availability: resp.availability,
            reasonCode: resp.reasonCode,
            userMessage: resp.userMessage,
            contextEpoch: resp.contextEpoch,
            boundProjectId: currentActiveProjectId,
            boundProjectName: resp.boundProjectName,
            hasLiveSummary: resp.hasLiveSummary,
            contextWindowTrimmed: resp.contextWindowTrimmed,
            threads: resp.threads,
            effectiveDriver: resp.effectiveDriver,
            effectiveProviderConfigId: resp.effectiveProviderConfigId,
            effectiveModel: resp.effectiveModel,
            effectiveReasoningEffort: resp.effectiveReasoningEffort,
            prependHistory: Boolean(opts?.beforeTurnId),
            preserveDraftNewThread: opts?.preserveDraftNewThread,
          })
        )
      } catch (err) {
        const apiErr = err instanceof SideChatApiError ? err : null
        updateEntry(key, targetScope, (prev) => ({
          ...prev,
          loading: false,
          loadingMore: false,
          threadsLoading: false,
          hydrated: true,
          lastError: opts?.threadsOnly
            ? prev.lastError
            : {
                errorCode: apiErr?.code || "network_error",
                userMessage: apiErr?.userMessage || "暂无法连接旁聊服务，请稍后重试。",
                retryable: true,
                retryAfterMs: apiErr?.retryAfterMs,
              },
        }))
      }
    },
    [getEntrySnapshot, updateEntry]
  )

  const consumeEvents = React.useCallback(
    (key: string, targetScope: SideChatScope, events: SideChatEvent[]) => {
      if (events.length === 0) return false
      let sawTerminal = false
      updateEntry(key, targetScope, (prev) => {
        if (!prev.thread) return prev
        let thread = prev.thread
        let effectiveModel = prev.effectiveModel
        let effectiveProviderConfigId = prev.effectiveProviderConfigId
        let effectiveReasoningEffort = prev.effectiveReasoningEffort
        for (const evt of events) {
          thread = applySideChatEvent(thread, evt)
          if (evt.type === "side_chat.started") {
            if (evt.model) effectiveModel = evt.model
            if (evt.providerConfigId) effectiveProviderConfigId = evt.providerConfigId
            // 服务端未指定思考档位时会省略该字段，需直接覆写以清掉上一轮旧档位。
            effectiveReasoningEffort = evt.reasoningEffort
          }
          if (isTerminalEvent(evt)) sawTerminal = true
        }
        const isUnread =
          sawTerminal && (!openRef.current || activeKeyRef.current !== key)
        const threads = prev.threads.map((item) =>
          item.sideChatId === thread.sideChatId
            ? {
                ...item,
                turnCount: Math.max(item.turnCount, thread.turns.length),
                updatedAt: sawTerminal ? new Date().toISOString() : item.updatedAt,
                activeTurnId: thread.activeTurnId,
                generating: Boolean(thread.activeTurnId),
                isGenerating: Boolean(thread.activeTurnId),
              }
            : item
        )
        return {
          ...prev,
          thread,
          threads,
          contextWindowTrimmed: thread.contextWindowTrimmed ?? prev.contextWindowTrimmed,
          effectiveModel,
          effectiveProviderConfigId,
          effectiveReasoningEffort,
          submitting: sawTerminal ? false : prev.submitting,
          hasUnreadActivity: isUnread ? true : prev.hasUnreadActivity,
          needsConfirmAbortTurnId: sawTerminal ? null : prev.needsConfirmAbortTurnId,
          lastError: sawTerminal ? null : prev.lastError,
        }
      })
      if (sawTerminal && (!openRef.current || activeKeyRef.current !== key)) {
        onUnreadCompleteRef.current?.(key)
      }
      return sawTerminal
    },
    [updateEntry]
  )

  const scheduleNextLoop = React.useCallback(
    (targetScope: SideChatScope, delayMs: number, runFn: (s: SideChatScope) => void) => {
      const key = buildSideChatThreadKey(targetScope)
      const prevTimer = pollTimerMapRef.current.get(key)
      if (prevTimer !== undefined) clearTimeout(prevTimer)
      const timer = setTimeout(() => {
        pollTimerMapRef.current.delete(key)
        runFn(targetScope)
      }, delayMs)
      pollTimerMapRef.current.set(key, timer)
    },
    []
  )

  const startStreamLoopRef = React.useRef<(targetScope: SideChatScope) => void>(() => {})

  const startStreamLoop = React.useCallback(
    (targetScope: SideChatScope) => {
      const key = buildSideChatThreadKey(targetScope)
      if (inFlightKeysRef.current.has(key)) return
      const snapshot = getEntrySnapshot(targetScope)
      const thread = snapshot.thread
      if (!thread?.sideChatId || !thread.activeTurnId) {
        updateEntry(key, targetScope, (prev) =>
          prev.streamingMode === "idle" ? prev : { ...prev, streamingMode: "idle" }
        )
        return
      }
      if (typeof document !== "undefined" && document.hidden) {
        updateEntry(key, targetScope, (prev) =>
          prev.streamingMode === "idle" ? prev : { ...prev, streamingMode: "idle" }
        )
        return
      }

      const isForeground = openRef.current && activeKeyRef.current === key
      const preferPoll =
        !isForeground ||
        shouldUsePollingMode() ||
        sseDisabledKeysRef.current.has(key)

      const ctrl = new AbortController()
      streamAbortMapRef.current.set(key, ctrl)
      inFlightKeysRef.current.add(key)

      const sideChatId = thread.sideChatId
      const afterEventId = Math.max(0, thread.lastEventId || 0)

      updateEntry(key, targetScope, (prev) => ({
        ...prev,
        streamingMode: preferPoll ? "poll" : "sse",
      }))

      const finishAttempt = () => {
        if (streamAbortMapRef.current.get(key) === ctrl) {
          streamAbortMapRef.current.delete(key)
        }
        inFlightKeysRef.current.delete(key)
      }

      const handleLoopError = async (err: unknown, wasSse: boolean) => {
        if (ctrl.signal.aborted) return
        if (err instanceof SideChatApiError && err.code === "side_chat_resync_required") {
          retryAttemptMapRef.current.set(key, 0)
          updateEntry(key, targetScope, (prev) => ({ ...prev, resyncRequired: true }))
          await reconcileThread(targetScope, { silent: true })
          if (isSideChatGenerating(getEntrySnapshot(targetScope))) {
            scheduleNextLoop(targetScope, 250, (s) => startStreamLoopRef.current(s))
          }
          return
        }
        if (wasSse) {
          // 直连 SSE 失败自动退化为同端点加密 JSON 轮询，不盲目重开 SSE。
          sseDisabledKeysRef.current.add(key)
        }
        // 断流先 GET 对账，避免在非终态下误导用户重发。
        await reconcileThread(targetScope, { silent: true })
        const after = getEntrySnapshot(targetScope)
        if (!isSideChatGenerating(after)) {
          retryAttemptMapRef.current.set(key, 0)
          updateEntry(key, targetScope, (prev) => ({ ...prev, streamingMode: "idle" }))
          return
        }
        const attempt = (retryAttemptMapRef.current.get(key) ?? 0) + 1
        retryAttemptMapRef.current.set(key, attempt)
        scheduleNextLoop(
          targetScope,
          computeBackoffDelayMs(attempt, FOREGROUND_POLL_MS, 10_000),
          (s) => startStreamLoopRef.current(s)
        )
      }

      if (!preferPoll) {
        void streamSideChatSse({
          sideChatId,
          afterEventId,
          signal: ctrl.signal,
          onEvent: (evt) => {
            retryAttemptMapRef.current.set(key, 0)
            consumeEvents(key, targetScope, [evt])
          },
        })
          .then(async ({ sawTerminal }) => {
            finishAttempt()
            if (ctrl.signal.aborted || sawTerminal) {
              updateEntry(key, targetScope, (prev) => ({ ...prev, streamingMode: "idle" }))
              return
            }
            // 流提前结束时先调 GET 对账；若仍在生成则降级轮询续拉。
            sseDisabledKeysRef.current.add(key)
            await reconcileThread(targetScope, { silent: true })
            if (isSideChatGenerating(getEntrySnapshot(targetScope))) {
              scheduleNextLoop(targetScope, FOREGROUND_POLL_MS, (s) =>
                startStreamLoopRef.current(s)
              )
            }
          })
          .catch((err) => {
            finishAttempt()
            void handleLoopError(err, true)
          })
        return
      }

      void pollSideChatEvents(sideChatId, afterEventId, ctrl.signal)
        .then(async (resp) => {
          finishAttempt()
          if (ctrl.signal.aborted) return
          retryAttemptMapRef.current.set(key, 0)
          const sawTerminal = consumeEvents(key, targetScope, resp.events ?? [])
          if (
            sawTerminal ||
            resp.status === "idle" ||
            resp.status === "completed" ||
            resp.status === "aborted" ||
            resp.status === "error"
          ) {
            if (!sawTerminal) {
              await reconcileThread(targetScope, { silent: true })
            }
            updateEntry(key, targetScope, (prev) => ({ ...prev, streamingMode: "idle" }))
            return
          }
          const delay = resp.hasMore
            ? 80
            : openRef.current && activeKeyRef.current === key
              ? FOREGROUND_POLL_MS
              : COLLAPSED_POLL_MS
          scheduleNextLoop(targetScope, delay, (s) => startStreamLoopRef.current(s))
        })
        .catch((err) => {
          finishAttempt()
          void handleLoopError(err, false)
        })
    },
    [consumeEvents, getEntrySnapshot, reconcileThread, scheduleNextLoop, updateEntry]
  )
  React.useLayoutEffect(() => { startStreamLoopRef.current = startStreamLoop })

  // 展开或切换目标时按需拉取 GET 快照（自动恢复最近活跃旁聊）；前台切换时清除未读点。
  React.useEffect(() => {
    if (!active || !open || !scope) return
    const key = buildSideChatThreadKey(scope)
    updateEntry(key, scope, (prev) =>
      prev.hasUnreadActivity ? { ...prev, hasUnreadActivity: false } : prev
    )
    const current = getEntrySnapshot(scope)
    if (!current.hydrated && !current.loading) {
      void reconcileThread(scope)
    } else if (isSideChatGenerating(current)) {
      startStreamLoop(scope)
    }
  }, [active, open, activeKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // 切换旁聊默认模型时保留持久化历史，仅静默 GET 刷新新驱动的可用性与 effectiveModel。
  const modelPrefSignature =
    modelPreference?.mode === "custom"
      ? `custom:${modelPreference.providerConfigId}:${modelPreference.model}:${modelPreference.reasoningEffort ?? ""}`
      : "follow_target"
  const prevModelPrefSigRef = React.useRef(modelPrefSignature)
  React.useEffect(() => {
    if (prevModelPrefSigRef.current === modelPrefSignature) return
    prevModelPrefSigRef.current = modelPrefSignature
    if (!active || !open || !scope) return
    const current = getEntrySnapshot(scope)
    if (current.hydrated && !isSideChatGenerating(current)) {
      void reconcileThread(scope, {
        silent: true,
        preserveDraftNewThread: current.isDraftNewThread,
      })
    }
  }, [active, open, activeKey, modelPrefSignature]) // eslint-disable-line react-hooks/exhaustive-deps

  // 收起抽屉时关闭前台短 SSE（断开 ≠ Abort），有在途生成时平滑切至 5s 轮询。
  React.useEffect(() => {
    if (!scope) return
    const key = buildSideChatThreadKey(scope)
    const current = getEntrySnapshot(scope)
    if (!open) {
      if (current.streamingMode === "sse") {
        stopTransport(key)
        if (isSideChatGenerating(current)) {
          scheduleNextLoop(scope, COLLAPSED_POLL_MS, (s) => startStreamLoopRef.current(s))
        }
      }
    } else if (isSideChatGenerating(current)) {
      startStreamLoop(scope)
    }
  }, [open, activeKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // 页面隐藏暂停轮询，恢复可见时立刻补读。
  React.useEffect(() => {
    if (typeof document === "undefined") return
    const onVisibility = () => {
      if (document.hidden) {
        for (const [k] of [...streamAbortMapRef.current.entries()]) {
          stopTransport(k)
        }
        return
      }
      for (const item of entriesRef.current.values()) {
        if (isSideChatGenerating(item)) {
          void reconcileThread(item.scope, { silent: true }).then(() => {
            if (isSideChatGenerating(getEntrySnapshot(item.scope))) {
              startStreamLoop(item.scope)
            }
          })
        }
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    return () => document.removeEventListener("visibilitychange", onVisibility)
  }, [getEntrySnapshot, reconcileThread, startStreamLoop, stopTransport])

  const submitRequest = React.useCallback(
    async (
      targetScope: SideChatScope,
      req: SideChatPendingRequest,
      opts?: { clearDraftOnAccept?: boolean }
    ): Promise<boolean> => {
      const key = buildSideChatThreadKey(targetScope)
      const prev = getEntrySnapshot(targetScope)
      if (isSideChatGenerating(prev)) return false

      updateEntry(key, targetScope, (cur) => ({
        ...cur,
        submitting: true,
        pendingRequest: req,
        lastError: null,
        needsConfirmAbortTurnId: null,
      }))

      try {
        const resp = await createSideChatTurn({
          scopeType: targetScope.scopeType,
          scopeId: targetScope.scopeId,
          targetBotId: targetScope.targetBotId,
          threadId:
            targetScope.threadId ??
            (targetScope.scopeType === "taskbot" ? "primary" : undefined),
          sideChatId: req.createNew ? undefined : req.sideChatId,
          createNew: req.createNew ? true : undefined,
          expectedRevision: req.createNew ? undefined : req.expectedRevision,
          expectedContextEpoch: req.expectedContextEpoch,
          clientRequestId: req.clientRequestId,
          prompt: req.prompt,
          ...(req.providerConfigId ? { providerConfigId: req.providerConfigId } : {}),
          ...(req.model ? { model: req.model } : {}),
          ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}),
          ...buildQuotePayloadFields(req.quote),
        })

        const nowIso = new Date().toISOString()
        const optimisticTurn: SideChatTurnView = {
          turnId: resp.turnId,
          prompt: req.prompt,
          quote: resp.quote,
          status: "starting",
          text: "",
          startedAt: nowIso,
          contextSynced: resp.contextSynced,
          createdAt: nowIso,
        }

        updateEntry(key, targetScope, (cur) => {
          const sameThread = cur.thread?.sideChatId === resp.sideChatId
          const existingTurns = sameThread ? (cur.thread?.turns ?? []) : []
          const alreadyHas = existingTurns.some((t) => t.turnId === resp.turnId)
          const nextTurns = alreadyHas ? existingTurns : [...existingTurns, optimisticTurn]
          const summaryTitle =
            resp.title ||
            (sameThread && cur.thread?.title) ||
            cur.threads.find((item) => item.sideChatId === resp.sideChatId)?.title ||
            buildSummaryTitleFromPrompt(req.prompt)
          const nextBoundProjectId =
            resp.boundProjectId !== undefined
              ? resp.boundProjectId
              : req.boundProjectId !== undefined
                ? req.boundProjectId
                : cur.boundProjectId
          const nextBoundProjectName =
            resp.boundProjectName !== undefined ? resp.boundProjectName : cur.boundProjectName

          return {
            ...cur,
            submitting: false,
            pendingRequest: null,
            isDraftNewThread: false,
            selectedSideChatId: resp.sideChatId,
            draft: opts?.clearDraftOnAccept ? "" : cur.draft,
            quote: opts?.clearDraftOnAccept ? null : cur.quote,
            lastError: null,
            cooldownUntilMs: 0,
            hydrated: true,
            hasLiveSummary: resp.hasLiveSummary ?? cur.hasLiveSummary,
            threads: upsertThreadSummary(cur.threads, {
              sideChatId: resp.sideChatId,
              title: summaryTitle,
              turnCount: Math.max(nextTurns.length, resp.usedTurns ?? 0),
              updatedAt: nowIso,
              createdAt: nowIso,
              boundProjectId: nextBoundProjectId,
              boundProjectName: nextBoundProjectName,
              activeTurnId: resp.turnId,
              generating: true,
              isGenerating: true,
            }),
            thread: {
              sideChatId: resp.sideChatId,
              scope: targetScope,
              title: summaryTitle,
              contextEpoch: req.expectedContextEpoch ?? cur.contextEpoch,
              boundProjectId: nextBoundProjectId,
              boundProjectName: nextBoundProjectName,
              contextSynced: resp.contextSynced,
              hasLiveSummary: resp.hasLiveSummary ?? cur.hasLiveSummary,
              contextWindowTrimmed: sameThread ? cur.thread?.contextWindowTrimmed : false,
              revision: resp.revision,
              lastEventId: sameThread
                ? Math.max(cur.thread?.lastEventId ?? 0, resp.lastEventId ?? 0)
                : Math.max(0, resp.lastEventId ?? 0),
              expiresAt: sameThread ? cur.thread?.expiresAt : undefined,
              activeTurnId: resp.turnId,
              usedTurns: resp.usedTurns,
              maxTurns: resp.maxTurns,
              hasMore: sameThread ? (cur.thread?.hasMore ?? false) : false,
              turns: nextTurns,
            },
          }
        })

        sseDisabledKeysRef.current.delete(key)
        startStreamLoop(targetScope)
        return true
      } catch (err) {
        const apiErr = err instanceof SideChatApiError ? err : null
        const retryAfterMs = apiErr?.retryAfterMs
        updateEntry(key, targetScope, (cur) => ({
          ...cur,
          submitting: false,
          pendingRequest: req,
          cooldownUntilMs:
            apiErr?.status === 429 && retryAfterMs ? Date.now() + retryAfterMs : cur.cooldownUntilMs,
          lastError: {
            errorCode: apiErr?.code || "request_failed",
            userMessage: apiErr?.userMessage || "发送失败，请稍后重试。",
            retryable: apiErr?.retryable ?? true,
            retryAfterMs,
          },
        }))
        return false
      }
    },
    [getEntrySnapshot, startStreamLoop, updateEntry]
  )

  const send = React.useCallback(
    async (overridePrompt?: string): Promise<boolean> => {
      if (!scope) return false
      const current = getEntrySnapshot(scope)
      // 旧项目只读回看态严禁直接发送，防止混入新项目上下文。
      if (isOldProjectThread(current)) return false
      const text = (overridePrompt !== undefined ? overridePrompt : current.draft).trim()
      if (!text) return false

      const override = buildSideChatModelOverride(modelPrefRef.current)
      const createNew = current.isDraftNewThread || !current.thread?.sideChatId
      const reusePending = shouldReuseSideChatPendingRequest(current.pendingRequest, {
        prompt: text,
        quoteExcerpt: current.quote?.excerpt ?? "",
        createNew,
        providerConfigId: override.providerConfigId,
        model: override.model,
        reasoningEffort: override.reasoningEffort,
      })
      const req: SideChatPendingRequest = reusePending && current.pendingRequest
        ? current.pendingRequest
        : {
            clientRequestId: generateClientRequestId(),
            prompt: text,
            quote: current.quote ?? undefined,
            expectedContextEpoch:
              scope.scopeType === "taskbot" ? (current.contextEpoch ?? contextEpoch) : undefined,
            boundProjectId:
              scope.scopeType === "taskbot"
                ? (current.boundProjectId !== undefined ? current.boundProjectId : boundProjectId)
                : undefined,
            sideChatId: createNew ? undefined : current.thread?.sideChatId,
            createNew: createNew ? true : undefined,
            expectedRevision: createNew ? undefined : current.thread?.revision,
            providerConfigId: override.providerConfigId,
            model: override.model,
            reasoningEffort: override.reasoningEffort,
          }
      return submitRequest(scope, req, { clearDraftOnAccept: overridePrompt === undefined })
    },
    [boundProjectId, contextEpoch, getEntrySnapshot, scope, submitRequest]
  )

  const retryTurn = React.useCallback(
    async (turn: SideChatTurnView): Promise<boolean> => {
      if (!scope) return false
      const current = getEntrySnapshot(scope)
      if (isOldProjectThread(current)) return false
      const override = buildSideChatModelOverride(modelPrefRef.current)
      const req: SideChatPendingRequest = {
        clientRequestId: generateClientRequestId(),
        prompt: turn.prompt,
        quote: turn.quote
          ? {
              kind: turn.quote.kind,
              seq: turn.quote.seq,
              messageId: turn.quote.messageId,
              senderName: turn.quote.senderName,
              excerpt: turn.quote.excerpt,
              selectionText:
                turn.quote.kind === "selection" ? turn.quote.excerpt : undefined,
            }
          : undefined,
        expectedContextEpoch:
          scope.scopeType === "taskbot" ? (current.thread?.contextEpoch ?? current.contextEpoch ?? contextEpoch) : undefined,
        boundProjectId:
          scope.scopeType === "taskbot"
            ? current.boundProjectId !== undefined
              ? current.boundProjectId
              : boundProjectId
            : undefined,
        sideChatId: current.thread?.sideChatId,
        expectedRevision: current.thread?.sideChatId ? current.thread.revision : undefined,
        providerConfigId: override.providerConfigId,
        model: override.model,
        reasoningEffort: override.reasoningEffort,
      }
      return submitRequest(scope, req, { clearDraftOnAccept: false })
    },
    [boundProjectId, contextEpoch, getEntrySnapshot, scope, submitRequest]
  )

  const abort = React.useCallback(async () => {
    if (!scope) return
    const key = buildSideChatThreadKey(scope)
    const current = getEntrySnapshot(scope)
    const sideChatId = current.thread?.sideChatId
    const turnId = current.thread?.activeTurnId
    if (!sideChatId || !turnId || current.aborting) return
    updateEntry(key, scope, (prev) => ({ ...prev, aborting: true }))
    try {
      const resp = await abortSideChatTurn(sideChatId, turnId)
      stopTransport(key)
      updateEntry(key, scope, (prev) => {
        if (!prev.thread) return { ...prev, aborting: false }
        const turns = prev.thread.turns.map((t) =>
          t.turnId === resp.turnId
            ? {
                ...t,
                status: resp.status,
                text: resp.partialText || t.text,
                reasoningText: resp.reasoningText ?? t.reasoningText,
                reasoningDurationMs: resp.reasoningDurationMs ?? t.reasoningDurationMs,
                completedAt: t.completedAt ?? new Date().toISOString(),
              }
            : t
        )
        const threads = prev.threads.map((item) =>
          item.sideChatId === sideChatId
            ? { ...item, activeTurnId: null, generating: false, isGenerating: false }
            : item
        )
        return {
          ...prev,
          aborting: false,
          submitting: false,
          streamingMode: "idle",
          needsConfirmAbortTurnId: null,
          pendingDeleteTarget:
            prev.pendingDeleteTarget?.sideChatId === sideChatId
              ? { ...prev.pendingDeleteTarget, activeTurnId: null }
              : prev.pendingDeleteTarget,
          threads,
          thread: {
            ...prev.thread,
            revision: Math.max(prev.thread.revision, resp.revision),
            lastEventId: Math.max(prev.thread.lastEventId, resp.lastEventId),
            activeTurnId: prev.thread.activeTurnId === resp.turnId ? null : prev.thread.activeTurnId,
            turns,
          },
        }
      })
    } catch (err) {
      const apiErr = err instanceof SideChatApiError ? err : null
      updateEntry(key, scope, (prev) => ({
        ...prev,
        aborting: false,
        lastError: {
          errorCode: apiErr?.code || "abort_failed",
          userMessage: apiErr?.userMessage || "停止失败，请稍后重试。",
          retryable: true,
        },
      }))
    }
  }, [getEntrySnapshot, scope, stopTransport, updateEntry])

  const selectThread = React.useCallback(
    async (sideChatId: string) => {
      if (!scope || !sideChatId) return
      const key = buildSideChatThreadKey(scope)
      const current = getEntrySnapshot(scope)
      if (current.thread?.sideChatId === sideChatId && !current.isDraftNewThread) {
        return
      }
      stopTransport(key)
      updateEntry(key, scope, (prev) => ({
        ...prev,
        isDraftNewThread: false,
        selectedSideChatId: sideChatId,
        pendingDeleteTarget: null,
        needsConfirmAbortTurnId: null,
        draft: "",
        quote: null,
        pendingRequest: null,
        lastError: null,
      }))
      await reconcileThread(scope, { sideChatId })
      if (isSideChatGenerating(getEntrySnapshot(scope))) {
        startStreamLoop(scope)
      }
    },
    [getEntrySnapshot, reconcileThread, scope, startStreamLoop, stopTransport, updateEntry]
  )

  const startNewThread = React.useCallback(() => {
    if (!scope) return
    const key = buildSideChatThreadKey(scope)
    stopTransport(key)
    updateEntry(key, scope, (prev) => ({
      ...prev,
      thread: null,
      isDraftNewThread: true,
      selectedSideChatId: null,
      pendingDeleteTarget: null,
      needsConfirmAbortTurnId: null,
      contextWindowTrimmed: false,
      draft: "",
      quote: null,
      pendingRequest: null,
      lastError: null,
      streamingMode: "idle",
      submitting: false,
    }))
  }, [scope, stopTransport, updateEntry])

  const requestDeleteThread = React.useCallback(
    (target?: { sideChatId: string; title?: string }) => {
      if (!scope) return
      const key = buildSideChatThreadKey(scope)
      const current = getEntrySnapshot(scope)
      const sideChatId = target?.sideChatId ?? current.thread?.sideChatId
      if (!sideChatId) return
      const isCurrent = current.thread?.sideChatId === sideChatId
      const summary = current.threads.find((item) => item.sideChatId === sideChatId)
      const activeTurnId = isCurrent
        ? (isSideChatGenerating(current) ? current.thread?.activeTurnId ?? null : null)
        : (summary && isSideChatSummaryGenerating(summary) ? (summary.activeTurnId ?? "__generating__") : null)
      updateEntry(key, scope, (prev) => ({
        ...prev,
        needsConfirmAbortTurnId: activeTurnId,
        pendingDeleteTarget: {
          sideChatId,
          title: target?.title ?? summary?.title ?? (isCurrent ? current.thread?.title : undefined),
          isCurrent,
          activeTurnId,
        },
      }))
    },
    [getEntrySnapshot, scope, updateEntry]
  )

  const executeDelete = React.useCallback(
    async (target: { sideChatId: string; isCurrent: boolean; activeTurnId?: string | null }) => {
      if (!scope) return
      const key = buildSideChatThreadKey(scope)
      const current = getEntrySnapshot(scope)
      updateEntry(key, scope, (prev) => ({ ...prev, deleting: true, lastError: null }))
      try {
        await deleteSideChatThread(target.sideChatId, {
          scope,
          confirmAbortTurnId:
            target.activeTurnId && target.activeTurnId !== "__generating__"
              ? target.activeTurnId
              : undefined,
        })
        if (target.isCurrent) {
          stopTransport(key)
        }
        const remainingThreads = current.threads.filter(
          (item) => item.sideChatId !== target.sideChatId
        )
        const nextThreadSummary = target.isCurrent
          ? (scope.scopeType === "taskbot"
              ? (remainingThreads.find(
                  (item) => (item.boundProjectId ?? null) === (current.boundProjectId ?? null)
                ) ?? remainingThreads[0])
              : remainingThreads[0])
          : undefined

        updateEntry(key, scope, (prev) => {
          const nextThreads = prev.threads.filter(
            (item) => item.sideChatId !== target.sideChatId
          )
          if (!target.isCurrent) {
            return {
              ...prev,
              deleting: false,
              pendingDeleteTarget: null,
              needsConfirmAbortTurnId: null,
              threads: nextThreads,
            }
          }
          return {
            ...createEmptySideChatEntry(scope),
            contextEpoch: prev.contextEpoch,
            boundProjectId: prev.boundProjectId,
            boundProjectName: prev.boundProjectName,
            effectiveDriver: prev.effectiveDriver,
            effectiveProviderConfigId: prev.effectiveProviderConfigId,
            effectiveModel: prev.effectiveModel,
            effectiveReasoningEffort: prev.effectiveReasoningEffort,
            availability: prev.availability,
            threads: nextThreads,
            selectedSideChatId: nextThreadSummary?.sideChatId ?? null,
            hydrated: true,
          }
        })

        if (target.isCurrent && nextThreadSummary) {
          await reconcileThread(scope, { sideChatId: nextThreadSummary.sideChatId })
          if (isSideChatGenerating(getEntrySnapshot(scope))) {
            startStreamLoop(scope)
          }
        }
      } catch (err) {
        const apiErr = err instanceof SideChatApiError ? err : null
        if (apiErr?.code === "side_chat_confirm_abort_required") {
          updateEntry(key, scope, (prev) => ({
            ...prev,
            deleting: false,
            needsConfirmAbortTurnId: prev.thread?.activeTurnId ?? target.activeTurnId ?? null,
            pendingDeleteTarget: {
              ...target,
              activeTurnId: prev.thread?.activeTurnId ?? target.activeTurnId ?? "__generating__",
            },
          }))
          return
        }
        updateEntry(key, scope, (prev) => ({
          ...prev,
          deleting: false,
          lastError: {
            errorCode: apiErr?.code || "delete_failed",
            userMessage: apiErr?.userMessage || "删除旁聊失败，请稍后重试。",
            retryable: true,
          },
        }))
      }
    },
    [getEntrySnapshot, reconcileThread, scope, startStreamLoop, stopTransport, updateEntry]
  )

  const requestClear = React.useCallback(async () => {
    requestDeleteThread()
  }, [requestDeleteThread])

  const cancelClearConfirm = React.useCallback(() => {
    if (!scope) return
    const key = buildSideChatThreadKey(scope)
    updateEntry(key, scope, (prev) => ({
      ...prev,
      needsConfirmAbortTurnId: null,
      pendingDeleteTarget: null,
    }))
  }, [scope, updateEntry])

  const confirmClearAndAbort = React.useCallback(async () => {
    if (!scope) return
    const current = getEntrySnapshot(scope)
    const target = current.pendingDeleteTarget ?? (
      current.thread?.sideChatId
        ? {
            sideChatId: current.thread.sideChatId,
            isCurrent: true,
            activeTurnId: current.needsConfirmAbortTurnId ?? current.thread.activeTurnId,
          }
        : null
    )
    if (!target) return
    await executeDelete(target)
  }, [executeDelete, getEntrySnapshot, scope])

  const dismissWindowTrimNotice = React.useCallback(() => {
    if (!scope) return
    const key = buildSideChatThreadKey(scope)
    updateEntry(key, scope, (prev) => ({
      ...prev,
      windowTrimNoticeDismissedForId: prev.thread?.sideChatId ?? "__none__",
    }))
  }, [scope, updateEntry])

  const openHistory = React.useCallback(async () => {
    if (!scope) return
    await reconcileThread(scope, { silent: false, threadsOnly: true })
  }, [reconcileThread, scope])

  const setDraft = React.useCallback(
    (next: string) => {
      if (!scope) return
      const key = buildSideChatThreadKey(scope)
      updateEntry(key, scope, (prev) => ({ ...prev, draft: next }))
    },
    [scope, updateEntry]
  )

  const setQuote = React.useCallback(
    (quote: SideChatQuoteDraft | null) => {
      if (!scope) return
      const key = buildSideChatThreadKey(scope)
      updateEntry(key, scope, (prev) => ({ ...prev, quote }))
    },
    [scope, updateEntry]
  )

  const markRead = React.useCallback(
    (key: string) => {
      const target = entriesRef.current.get(key)
      if (!target || !target.hasUnreadActivity) return
      updateEntry(key, target.scope, (prev) => ({ ...prev, hasUnreadActivity: false }))
    },
    [updateEntry]
  )

  const openWithDraftAndQuote = React.useCallback(
    (params: {
      scope: SideChatScope
      draft?: string
      quote?: SideChatQuoteDraft | null
      appendDraft?: boolean
    }) => {
      const key = buildSideChatThreadKey(params.scope)
      updateEntry(key, params.scope, (prev) => {
        const nextDraft =
          params.draft === undefined
            ? prev.draft
            : params.appendDraft && prev.draft.trim()
              ? `${prev.draft.trimEnd()}\n${params.draft.trim()}`
              : params.draft
        return {
          ...prev,
          hasUnreadActivity: false,
          draft: nextDraft,
          quote: params.quote !== undefined ? params.quote : prev.quote,
          contextEpoch:
            params.scope.scopeType === "taskbot" ? (prev.contextEpoch ?? contextEpoch) : undefined,
          boundProjectId:
            params.scope.scopeType === "taskbot"
              ? (prev.boundProjectId !== undefined ? prev.boundProjectId : boundProjectId)
              : undefined,
        }
      })
    },
    [boundProjectId, contextEpoch, updateEntry]
  )

  const loadMore = React.useCallback(async () => {
    if (!scope) return
    const current = getEntrySnapshot(scope)
    const oldest = current.thread?.turns[0]?.turnId
    if (!oldest || !current.thread?.hasMore || current.loadingMore) return
    await reconcileThread(scope, { beforeTurnId: oldest, limit: 16 })
  }, [getEntrySnapshot, reconcileThread, scope])

  const refresh = React.useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!scope) return
      await reconcileThread(scope, opts)
    },
    [reconcileThread, scope]
  )

  const hasAnyHistoryForPrefix = React.useCallback(
    (prefix: string) => {
      for (const [k, item] of entries.entries()) {
        if (k.startsWith(prefix) && ((item.thread && item.thread.turns.length > 0) || item.threads.length > 0)) {
          return true
        }
      }
      return false
    },
    [entries]
  )

  const isAnyGeneratingForPrefix = React.useCallback(
    (prefix: string) => {
      for (const [k, item] of entries.entries()) {
        if (k.startsWith(prefix) && isSideChatGenerating(item)) {
          return true
        }
      }
      return false
    },
    [entries]
  )

  const entry = scope
    ? (entries.get(activeKey) ?? createEmptySideChatEntry(scope))
    : createEmptySideChatEntry({ scopeType: "taskbot", scopeId: "" })

  return {
    entry,
    allEntries: entries,
    refresh,
    openHistory,
    loadMore,
    selectThread,
    startNewThread,
    dismissWindowTrimNotice,
    setDraft,
    setQuote,
    send,
    retryTurn,
    abort,
    requestClear,
    requestDeleteThread,
    cancelClearConfirm,
    confirmClearAndAbort,
    markRead,
    openWithDraftAndQuote,
    hasAnyHistoryForPrefix,
    isAnyGeneratingForPrefix,
  }
}
