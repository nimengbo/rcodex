import { CompactFilter } from "@/components/ui/compact-filter"
import { useI18n } from "@/lib/i18n"
import * as React from "react"
import {
  ArrowRightIcon,
  CheckIcon,
  HeadphonesIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SparklesIcon,
} from "lucide-react"
import { AiShimmerStatus, AnimatedTrashIcon } from "@/components/ui/motion"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { OfficeEmptyState } from "@/office/office-empty-state"
import { gatewayApi, type TaskBot } from "@/lib/gateway-api"
import {
  createOfficeSchedule,
  deleteOfficeSchedule,
  fetchOfficeBotGroups,
  fetchOfficeLatestBriefing,
  fetchOfficeScheduleRunOutput,
  fetchOfficeScheduleRuns,
  fetchOfficeSchedules,
  mapSchedulePresetToLabel,
  parseOfficeScheduleNl,
  runOfficeScheduleNow,
  sanitizeOfficeText,
  toggleOfficeSchedule,
  updateOfficeSchedule,
  type OfficeBotGroupPublicItem,
  type OfficeLatestBriefingItem,
  type OfficeScheduleExecutionMode,
  type OfficeSchedulePreset,
  type OfficeSchedulePublicItem,
  type OfficeScheduleRunPublicItem,
} from "@/office/office-api"
import { OfficeEmployeeAvatar } from "@/office/office-employee-avatar"
import { OfficeChannelPushPicker } from "@/office/office-channel-push-picker"
import {
  fetchOfficeChannels,
  type OfficeChannelPublicItem,
} from "@/office/office-channels-api"
import {
  formatChannelDestinationSummary,
  OFFICE_MAX_NOTIFICATION_CHANNELS,
} from "@/office/office-channels-helpers"
import { inferExpertBadge } from "@/office/office-group-helpers"
import {
  formatShortMonthDayTime,
  type OfficeDeliverableHandoffPayload,
} from "@/office/office-handoff-types"
import { OfficeSaveDeliverableDialog } from "@/office/office-handoff-widgets"
import { OfficeSafeMarkdown } from "@/office/office-markdown"
import { cn } from "@/lib/utils"

const PRESET_OPTIONS: Array<{ id: OfficeSchedulePreset; label: string }> = [
  { id: "daily", label: "每天" },
  { id: "weekdays", label: "工作日" },
  { id: "weekly", label: "每周五" },
  { id: "monthly", label: "每月1日" },
]

const EXEC_MODE_OPTIONS: Array<{ id: OfficeScheduleExecutionMode; label: string }> = [
  { id: "taskbot", label: "数字员工" },
  { id: "botgroup", label: "协作群" },
  { id: "heartbeat", label: "默认助手" },
]

function splitAudioPoints(text: string): string[] {
  const parts = String(text ?? "")
    .split(/\n+/)
    .map((line) => line.replace(/^[-*•#\d.)、]+\s*/, "").trim())
    .filter(Boolean)
  if (parts.length > 0) return parts.slice(0, 5)
  return [String(text ?? "").trim().slice(0, 120)].filter(Boolean)
}

function buildHandoffTarget(
  mode: OfficeScheduleExecutionMode | undefined,
  botId?: string,
  groupId?: string
): OfficeDeliverableHandoffPayload["target"] {
  if (mode === "taskbot" && botId) return { kind: "taskbot", botId }
  if (mode === "botgroup" && groupId) return { kind: "botgroup", groupId }
  return { kind: "workspace" }
}

/**
 * 视图 G：定时汇报真闭环（3 段执行对象、顶部按需最新简报、2 行出版物卡片、600px 专注阅读抽屉）。
 * 严禁进页预拉全部任务 runs 正文；无结果时诚实提示，绝不拿任务描述充当汇报结论朗读。
 */
export function OfficeBriefingsView({
  pendingApprovalsCount,
  onOpenApprovals,
  onPlayBriefing,
  onOpenTeamMarket,
  onOpenGroups,
  onOpenAssets,
  onOpenChannelSettings,
  onHandoffFollowUp,
}: {
  pendingApprovalsCount: number
  onOpenApprovals: () => void
  dateLabel: string
  onPlayBriefing?: (payload: { title: string; points: string[]; sourceText?: string }) => void
  onOpenTeamMarket?: () => void
  onOpenGroups?: () => void
  onOpenAssets?: () => void
  onOpenChannelSettings?: () => void
  onHandoffFollowUp?: (payload: OfficeDeliverableHandoffPayload) => void
}) {
  const { t } = useI18n()
  const [schedules, setSchedules] = React.useState<OfficeSchedulePublicItem[]>([])
  const [latestBriefing, setLatestBriefing] = React.useState<OfficeLatestBriefingItem | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [bots, setBots] = React.useState<TaskBot[]>([])
  const [groups, setGroups] = React.useState<OfficeBotGroupPublicItem[]>([])
  const [availableChannels, setAvailableChannels] = React.useState<OfficeChannelPublicItem[]>([])
  const [followUpQuotePending, setFollowUpQuotePending] = React.useState<
    OfficeDeliverableHandoffPayload["quote"] | null
  >(null)

  // 新建 / 编辑抽屉状态
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const [editingId, setEditingId] = React.useState<string | null>(null)
  const [editingTargetUnavailable, setEditingTargetUnavailable] = React.useState(false)
  const [formChannelIds, setFormChannelIds] = React.useState<string[]>([])
  const [editingChannelRefs, setEditingChannelRefs] = React.useState<
    Array<{ id: string; name: string; available: boolean }>
  >([])
  const [deliveryReasonOpen, setDeliveryReasonOpen] = React.useState(false)
  const [deleteTarget, setDeleteTarget] = React.useState<OfficeSchedulePublicItem | null>(null)
  const [runningId, setRunningId] = React.useState<string | null>(null)
  const [nlInput, setNlInput] = React.useState("")
  const [parsingNl, setParsingNl] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [formName, setFormName] = React.useState("")
  const [formPrompt, setFormPrompt] = React.useState("")
  const [formPreset, setFormPreset] = React.useState<OfficeSchedulePreset>("daily")
  const [formTime, setFormTime] = React.useState("09:00")
  const [formMode, setFormMode] = React.useState<OfficeScheduleExecutionMode>("heartbeat")
  const [formBotId, setFormBotId] = React.useState("")
  const [formGroupId, setFormGroupId] = React.useState("")

  // 600px 专注阅读抽屉状态
  const [readerSchedule, setReaderSchedule] = React.useState<OfficeSchedulePublicItem | null>(null)
  const [runs, setRuns] = React.useState<OfficeScheduleRunPublicItem[]>([])
  const [runsHasMore, setRunsHasMore] = React.useState(false)
  const [runsOffset, setRunsOffset] = React.useState(0)
  const [runsLoading, setRunsLoading] = React.useState(false)
  const [activeRunId, setActiveRunId] = React.useState("")
  const [fullOutputMap, setFullOutputMap] = React.useState<Record<string, { text: string; truncated: boolean }>>({})
  const [savedRunIds, setSavedRunIds] = React.useState<Set<string>>(() => new Set())
  const [archivingRunId, setArchivingRunId] = React.useState<string | null>(null)
  const [archiveDialogTarget, setArchiveDialogTarget] = React.useState<{
    schedule: OfficeSchedulePublicItem
    run: OfficeScheduleRunPublicItem
    contentText: string
  } | null>(null)

  const loadAll = React.useCallback(async () => {
    setLoading(true)
    try {
      const [items, brief] = await Promise.all([
        fetchOfficeSchedules(),
        fetchOfficeLatestBriefing(),
      ])
      setSchedules(items ?? [])
      setLatestBriefing(brief)
    } finally {
      setLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void loadAll()
  }, [loadAll])

  // 打开新建/编辑抽屉时按需读取真实数字员工、协作群与已启用消息通道
  React.useEffect(() => {
    if (!sheetOpen) return
    let alive = true
    void Promise.all([
      gatewayApi.listTaskBots().catch(() => ({ bots: [] as TaskBot[] })),
      fetchOfficeBotGroups().catch(() => []),
      fetchOfficeChannels().catch(() => ({
        channels: [] as OfficeChannelPublicItem[],
        capabilities: { feishuPluginReady: false },
      })),
    ]).then(([botRes, grpList, chDir]) => {
      if (!alive) return
      setBots(Array.isArray(botRes.bots) ? botRes.bots.filter((b) => b.enabled !== false) : [])
      setGroups(Array.isArray(grpList) ? grpList.filter((g) => g.enabled !== false) : [])
      setAvailableChannels(chDir.channels.filter((c) => c.enabled))
    })
    return () => {
      alive = false
    }
  }, [sheetOpen])

  const loadRunsForReader = React.useCallback(
    async (scheduleId: string, opts?: { offset?: number; append?: boolean; preferRunId?: string }) => {
      const offset = opts?.offset ?? 0
      setRunsLoading(true)
      try {
        const page = await fetchOfficeScheduleRuns(scheduleId, 20, offset)
        const nextItems = page?.items ?? []
        setRuns((prev) => (opts?.append ? [...prev, ...nextItems] : nextItems))
        setRunsHasMore(Boolean(page?.hasMore))
        setRunsOffset(offset + nextItems.length)
        if (!opts?.append) {
          const prefer =
            opts?.preferRunId && nextItems.some((r) => r.runId === opts.preferRunId)
              ? opts.preferRunId
              : nextItems[0]?.runId ?? ""
          setActiveRunId(prefer)
        }
      } finally {
        setRunsLoading(false)
      }
    },
    []
  )

  const openReader = (schedule: OfficeSchedulePublicItem, preferRunId?: string) => {
    setReaderSchedule(schedule)
    setDeliveryReasonOpen(false)
    setRuns([])
    setRunsHasMore(false)
    setRunsOffset(0)
    setActiveRunId(preferRunId ?? "")
    void loadRunsForReader(schedule.id, { offset: 0, append: false, preferRunId })
  }

  // 若阅读抽屉内有 running/queued 记录，自动短轮询刷新，不打断往期阅读
  const hasRunningRun = runs.some((r) => r.status === "running" || r.status === "queued")
  React.useEffect(() => {
    if (!readerSchedule || !hasRunningRun) return
    let alive = true
    const scheduleId = readerSchedule.id
    const timer = window.setInterval(() => {
      if (!alive || (typeof document !== "undefined" && document.visibilityState !== "visible")) return
      void fetchOfficeScheduleRuns(scheduleId, 20, 0).then((page) => {
        if (!alive || !page) return
        setRuns(page.items)
        if (page.items.some((r) => r.status === "succeeded")) {
          void fetchOfficeLatestBriefing().then((b) => {
            if (alive) setLatestBriefing(b)
          })
        }
      })
    }, 2500)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [readerSchedule, hasRunningRun])

  const openCreate = () => {
    setEditingId(null)
    setEditingTargetUnavailable(false)
    setNlInput("")
    setFormName("")
    setFormPrompt("")
    setFormPreset("daily")
    setFormTime("09:00")
    setFormMode("heartbeat")
    setFormBotId("")
    setFormGroupId("")
    setFormChannelIds([])
    setEditingChannelRefs([])
    setSheetOpen(true)
  }

  const openEdit = (item: OfficeSchedulePublicItem) => {
    setEditingId(item.id)
    setEditingTargetUnavailable(item.targetAvailable === false)
    setNlInput("")
    setFormName(item.name)
    setFormPrompt(sanitizeOfficeText(item.prompt || item.description || ""))
    setFormPreset(item.frequencyPreset || "daily")
    const timeMatch = /(\d{1,2}:\d{2})/.exec(item.time || item.humanLabel || "")
    setFormTime(timeMatch ? timeMatch[1]!.padStart(5, "0") : "09:00")
    setFormMode(item.executionMode || "heartbeat")
    setFormBotId(item.targetBotId || "")
    setFormGroupId(item.targetGroupId || "")
    setFormChannelIds(item.notificationChannelIds ?? [])
    setEditingChannelRefs(item.notificationChannels ?? [])
    setSheetOpen(true)
  }

  const toggleFormChannel = (id: string) => {
    setFormChannelIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id)
      if (prev.length >= OFFICE_MAX_NOTIFICATION_CHANNELS) {
        toast.add({
          title: `最多选择 ${OFFICE_MAX_NOTIFICATION_CHANNELS} 个推送通道`,
          type: "info",
        })
        return prev
      }
      return [...prev, id]
    })
  }

  const handleToggleSchedule = async (item: OfficeSchedulePublicItem, checked: boolean) => {
    const prevStatus = item.status
    setSchedules((prev) =>
      prev.map((s) => (s.id === item.id ? { ...s, status: checked ? "active" : "paused" } : s))
    )
    try {
      const updated = await toggleOfficeSchedule(item.id, checked)
      if (updated) {
        setSchedules((prev) => prev.map((s) => (s.id === updated.id ? updated : s)))
      }
      toast.add({ title: checked ? "定时任务已开启" : "定时任务已暂停", type: "info" })
    } catch {
      setSchedules((prev) =>
        prev.map((s) => (s.id === item.id ? { ...s, status: prevStatus } : s))
      )
      toast.add({ title: "状态切换失败，请稍后重试", type: "warning" })
    }
  }

  const handleRunNow = async (item: OfficeSchedulePublicItem) => {
    if (item.targetAvailable === false) {
      toast.add({ title: "原负责人已不可用，请先编辑重新指派", type: "warning" })
      openEdit(item)
      return
    }
    setRunningId(item.id)
    try {
      const res = await runOfficeScheduleNow(item.id)
      toast.add({
        title: res.userMessage || `已开始执行「${item.name}」`,
        type: "success",
      })
      if (res.item) {
        setSchedules((prev) => prev.map((s) => (s.id === res.item!.id ? res.item! : s)))
      }
      if (readerSchedule?.id === item.id) {
        await loadRunsForReader(item.id, { offset: 0, append: false, preferRunId: res.runId })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : ""
      toast.add({ title: msg || "立即运行失败，请稍后重试", type: "warning" })
    } finally {
      setRunningId(null)
    }
  }

  const handlePlayScheduleLatest = async (item: OfficeSchedulePublicItem) => {
    if (!onPlayBriefing) return
    const page = await fetchOfficeScheduleRuns(item.id, 10, 0)
    const hit = page?.items.find((r) => r.status === "succeeded" && r.hasOutput && r.outputText.trim())
    if (!hit) {
      toast.add({
        title: "还没有生成汇报内容，先点立即运行试试吧",
        type: "info",
      })
      return
    }
    onPlayBriefing({
      title: `${item.name} · ${formatShortMonthDayTime(hit.finishedAt || hit.plannedAt)}`,
      points: splitAudioPoints(hit.outputText),
      sourceText: hit.outputText,
    })
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    try {
      const ok = await deleteOfficeSchedule(target.id)
      if (ok) {
        setSchedules((prev) => prev.filter((s) => s.id !== target.id))
        if (readerSchedule?.id === target.id) setReaderSchedule(null)
        toast.add({ title: `已删除「${target.name}」`, type: "info" })
      } else {
        toast.add({ title: "删除失败，请稍后重试", type: "warning" })
      }
    } catch {
      toast.add({ title: "删除失败，请稍后重试", type: "warning" })
    }
  }

  const handleParseNl = async () => {
    if (!nlInput.trim()) return
    setParsingNl(true)
    try {
      const parsed = await parseOfficeScheduleNl(nlInput.trim())
      setFormName(parsed.name)
      setFormPreset(parsed.frequencyPreset)
      setFormTime(parsed.time)
      setFormPrompt(sanitizeOfficeText(nlInput.trim()))
      toast.add({ title: `已识别为「${parsed.humanLabel}」`, type: "success" })
    } finally {
      setParsingNl(false)
    }
  }

  const isFormTargetValid =
    formMode === "heartbeat" ||
    (formMode === "taskbot" && Boolean(formBotId) && bots.some((b) => b.id === formBotId)) ||
    (formMode === "botgroup" && Boolean(formGroupId) && groups.some((g) => g.id === formGroupId))

  const handleSaveSchedule = async () => {
    const cleanName = sanitizeOfficeText(formName).trim()
    if (!cleanName) {
      toast.add({ title: "请填写任务名称", type: "warning" })
      return
    }
    if (!isFormTargetValid) {
      toast.add({ title: "请选择可用的负责人", type: "warning" })
      return
    }
    const prompt = sanitizeOfficeText(formPrompt).trim() || `生成${cleanName}`
    const targetPayload = {
      executionMode: formMode,
      targetBotId: formMode === "taskbot" ? formBotId : null,
      targetGroupId: formMode === "botgroup" ? formGroupId : null,
      notificationChannelIds: formChannelIds,
    }
    setSaving(true)
    try {
      if (editingId) {
        const updated = await updateOfficeSchedule(editingId, {
          name: cleanName,
          prompt,
          description: mapSchedulePresetToLabel(formPreset, formTime),
          frequencyPreset: formPreset,
          time: formTime,
          weekday: formPreset === "weekly" ? 5 : undefined,
          dayOfMonth: formPreset === "monthly" ? 1 : undefined,
          ...targetPayload,
        })
        if (updated) {
          setSchedules((prev) => prev.map((s) => (s.id === updated.id ? updated : s)))
          setSheetOpen(false)
          toast.add({ title: `已更新「${cleanName}」`, type: "success" })
        } else {
          toast.add({ title: "保存失败，请稍后重试", type: "warning" })
        }
        return
      }

      const created = await createOfficeSchedule({
        name: cleanName,
        prompt,
        description: mapSchedulePresetToLabel(formPreset, formTime),
        frequencyPreset: formPreset,
        time: formTime,
        weekday: formPreset === "weekly" ? 5 : undefined,
        dayOfMonth: formPreset === "monthly" ? 1 : undefined,
        ...targetPayload,
      })
      if (!created) {
        toast.add({ title: "创建失败，请检查服务连接", type: "warning" })
        return
      }
      setSchedules((prev) => [created, ...prev])
      setSheetOpen(false)
      toast.add({ title: `已创建「${cleanName}」`, type: "success" })
    } catch (err) {
      const msg = err instanceof Error ? err.message : ""
      toast.add({ title: msg || "保存失败，请确认连接后重试", type: "warning" })
    } finally {
      setSaving(false)
    }
  }

  const activeRun = runs.find((r) => r.runId === activeRunId) ?? runs[0] ?? null
  const activeRunCachedFull = activeRun ? fullOutputMap[activeRun.runId] : undefined
  const activeRunText = activeRunCachedFull?.text ?? activeRun?.outputText ?? ""
  const activeRunTruncated = activeRunCachedFull?.truncated ?? Boolean(activeRun?.outputTruncated)

  const handleArchiveRun = async (schedule: OfficeSchedulePublicItem, run: OfficeScheduleRunPublicItem) => {
    if (archivingRunId || savedRunIds.has(run.runId)) return
    setArchivingRunId(run.runId)
    try {
      let text = fullOutputMap[run.runId]?.text ?? run.outputText
      if (run.outputTruncated && !fullOutputMap[run.runId]) {
        const full = await fetchOfficeScheduleRunOutput(schedule.id, run.runId)
        if (full?.outputText) {
          text = full.outputText
          setFullOutputMap((prev) => ({
            ...prev,
            [run.runId]: { text: full.outputText, truncated: full.outputTruncated },
          }))
        }
      }
      setArchiveDialogTarget({ schedule, run, contentText: text })
    } catch {
      toast.add({ title: "读取汇报正文失败，请稍后重试", type: "warning" })
    } finally {
      setArchivingRunId(null)
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <span className="text-sm font-semibold text-[var(--office-fg)]">我的定时任务</span>
          <span className="text-xs text-[var(--office-fg-muted)] tabular-nums">
            共 {schedules.length} 项
          </span>
        </div>

        <div className="flex items-center gap-2">
          {pendingApprovalsCount > 0 && (
            <button
              type="button"
              onClick={onOpenApprovals}
              className="inline-flex h-8 items-center justify-center rounded-full bg-[var(--warning-soft)] px-3 text-xs font-medium text-[var(--warning-foreground)] max-sm:min-h-[44px]"
            >
              待确认 ({pendingApprovalsCount})
            </button>
          )}
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full bg-[var(--office-primary)] px-4 text-xs font-semibold text-[var(--office-primary-fg)] transition-opacity hover:opacity-90 max-sm:min-h-[44px]"
          >
            <PlusIcon className="size-3.5" />
            <span>新建定时任务</span>
          </button>
        </div>
      </div>

      {/* 顶部按需「最新一期简报」出版物卡（无真实产出时完全不占位） */}
      {latestBriefing && (
        <article className="office-card-surface relative flex flex-col gap-3 overflow-hidden rounded-2xl px-5 py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="office-serif text-[16px] font-semibold text-[var(--office-fg)]">
              {latestBriefing.scheduleName}
            </h3>
            <span className="text-[11px] text-[var(--office-fg-muted)] tabular-nums">
              {latestBriefing.targetName} · {formatShortMonthDayTime(latestBriefing.finishedAt)}
            </span>
          </div>
          <p className="line-clamp-3 text-[13px] leading-[1.7] text-[var(--office-fg-secondary)]">
            {latestBriefing.outputPreview || latestBriefing.outputText}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const matched = schedules.find((s) => s.id === latestBriefing.scheduleId) ?? {
                  id: latestBriefing.scheduleId,
                  name: latestBriefing.scheduleName,
                  description: "",
                  status: "active",
                  executionMode: latestBriefing.executionMode,
                  targetBotId: latestBriefing.targetBotId,
                  targetGroupId: latestBriefing.targetGroupId,
                  targetName: latestBriefing.targetName,
                  targetAvailable: true,
                  humanLabel: "",
                }
                openReader(matched, latestBriefing.runId)
              }}
              className="inline-flex h-8 items-center rounded-full bg-[var(--office-secondary)] px-3.5 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] max-sm:min-h-[44px]"
            >
              查看全文
            </button>
            {onPlayBriefing && (
              <button
                type="button"
                onClick={() =>
                  onPlayBriefing({
                    title: latestBriefing.scheduleName,
                    points: splitAudioPoints(latestBriefing.outputText),
                    sourceText: latestBriefing.outputText,
                  })
                }
                className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs font-medium text-[var(--office-fg-secondary)] hover:bg-[var(--office-muted)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]"
              >
                <HeadphonesIcon className="size-3.5" />
                <span>朗读</span>
              </button>
            )}
          </div>
        </article>
      )}

      <section aria-label="我的定时任务" className="flex flex-col gap-3">
        {loading ? (
          <div className="office-card-surface flex items-center justify-center gap-2 rounded-2xl py-12 text-xs text-[var(--office-fg-muted)]">
            <Spinner className="size-4" />
            <span>正在读取定时任务…</span>
          </div>
        ) : schedules.length === 0 ? (
          <OfficeEmptyState
            glyph="schedule"
            title="还没有定时任务"
            action={
              <button
                type="button"
                onClick={openCreate}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--office-secondary)] px-4 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] max-sm:min-h-[44px]"
              >
                <PlusIcon className="size-3.5" />
                <span>新建第一个定时任务</span>
              </button>
            }
          />
        ) : (
          <div className="flex flex-col gap-3">
            {schedules.map((item) => {
              const enabled = item.status === "active"
              const unavailable = item.targetAvailable === false
              const isRunning = item.lastRunStatus === "running" || item.lastRunStatus === "queued"
              const isFailed = item.lastRunStatus === "failed"
              return (
                <article
                  key={item.id}
                  className="office-card-surface relative flex flex-col gap-3 overflow-hidden rounded-[var(--radius-2xl)] px-4 py-4 transition-[box-shadow,background-color,transform] duration-[160ms] ease-[var(--rc-ease-out)] hover:shadow-[var(--rc-elev-l2-hover)] motion-reduce:transition-none sm:flex-row sm:items-center sm:justify-between"
                >
                  {/* 2 行高扫读排版 */}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="office-serif text-[15px] font-semibold text-[var(--office-fg)]">
                        {item.name}
                      </span>
                      <span className="rounded-full bg-[var(--office-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--office-fg-secondary)] tabular-nums">
                        {sanitizeOfficeText(item.humanLabel)}
                      </span>
                      {isRunning && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--info-foreground)]">
                          <Spinner className="size-3" />
                          <AiShimmerStatus running stageKey={item.id} label="运行中" />
                        </span>
                      )}
                      {isFailed && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--destructive-foreground)]">
                          <span className="size-1.5 rounded-full bg-[var(--destructive)]" />
                          <span>上次运行失败</span>
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--office-fg-muted)]">
                      <span>{item.targetName || "默认助手"}</span>
                      <span>·</span>
                      <span className="tabular-nums">
                        {item.lastRunAt
                          ? `上次运行 ${formatShortMonthDayTime(item.lastRunAt)}`
                          : "尚未运行"}
                      </span>
                      {item.notificationChannels && item.notificationChannels.length > 0 && (
                        <>
                          <span>·</span>
                          <span className="tabular-nums">
                            {formatChannelDestinationSummary(item.notificationChannels)}
                          </span>
                        </>
                      )}
                      {item.hasUnavailableNotificationChannel && (
                        <span className="rounded-full bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--warning-foreground)]">
                          部分推送通道已停用
                        </span>
                      )}
                      {unavailable && (
                        <>
                          <span className="rounded-full bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--warning-foreground)]">
                            原负责人已不可用
                          </span>
                          <button
                            type="button"
                            onClick={() => openEdit(item)}
                            className="font-medium text-[var(--office-vermilion)] hover:underline max-sm:min-h-[44px]"
                          >
                            重新指派
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* 收敛操作层级 */}
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => openReader(item)}
                      className="inline-flex h-8 items-center rounded-full bg-[var(--office-secondary)] px-3.5 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] max-sm:min-h-[44px]"
                    >
                      查看汇报
                    </button>
                    {onPlayBriefing && (
                      <button
                        type="button"
                        onClick={() => void handlePlayScheduleLatest(item)}
                        className="inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-[var(--office-fg-secondary)] hover:bg-[var(--office-muted)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]"
                      >
                        <HeadphonesIcon className="size-3.5" />
                        <span>朗读</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={runningId === item.id || unavailable}
                      onClick={() => void handleRunNow(item)}
                      aria-label={`立即运行 ${item.name}`}
                      className="inline-flex size-8 items-center justify-center rounded-lg text-[var(--office-fg-secondary)] hover:bg-[var(--office-muted)] disabled:opacity-40 max-sm:min-h-[44px] max-sm:min-w-[44px]"
                    >
                      {runningId === item.id ? (
                        <Spinner className="size-3.5" />
                      ) : (
                        <PlayIcon className="size-3.5" />
                      )}
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        aria-label={`更多操作 ${item.name}`}
                        className="inline-flex size-8 items-center justify-center rounded-lg text-[var(--office-fg-secondary)] hover:bg-[var(--office-muted)] max-sm:min-h-[44px] max-sm:min-w-[44px]"
                      >
                        <MoreHorizontalIcon className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        className="office-card-surface rounded-xl p-1 shadow-[var(--office-shadow-lift)]"
                      >
                        <DropdownMenuItem onClick={() => openEdit(item)} className="gap-2 text-xs">
                          <PencilIcon className="size-3.5" />
                          <span>编辑</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => setDeleteTarget(item)}
                          className="gap-2 text-xs text-[var(--destructive-foreground)]"
                        >
                          <AnimatedTrashIcon className="size-3.5" />
                          <span>删除</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <div className="inline-flex items-center justify-center max-sm:min-h-[44px] max-sm:min-w-[44px]">
                      <Switch
                        checked={enabled}
                        onCheckedChange={(checked) => void handleToggleSchedule(item, Boolean(checked))}
                        aria-label={`${enabled ? "暂停" : "开启"}${item.name}`}
                      />
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      {/* 右侧 600px 专注汇报阅读抽屉 */}
      <Sheet open={Boolean(readerSchedule)} onOpenChange={(o) => !o && setReaderSchedule(null)}>
        <SheetContent
          side="right"
          className="flex w-full flex-col bg-[var(--office-card)] p-0 text-[var(--office-fg)] sm:max-w-[600px]"
        >
          {readerSchedule && (
            <>
              <div className="flex shrink-0 items-start justify-between gap-3 px-5 py-4 pr-12">
                <div className="min-w-0">
                  <h3 className="office-serif truncate text-[17px] font-semibold">
                    {readerSchedule.name}
                  </h3>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--office-fg-muted)]">
                    <span>{readerSchedule.targetName || "默认助手"}</span>
                    {readerSchedule.lastDeliveryStatus === "delivered" &&
                      (readerSchedule.notificationChannels?.length ?? 0) > 0 && (
                        <span className="inline-flex items-center gap-1 text-[var(--success-foreground)] tabular-nums">
                          <span className="size-1.5 rounded-full bg-[var(--success)]" />
                          <span>
                            已推送至 {readerSchedule.notificationChannels!.length} 处
                          </span>
                        </span>
                      )}
                    {readerSchedule.lastDeliveryStatus === "failed" && (
                      <button
                        type="button"
                        onClick={() => setDeliveryReasonOpen((v) => !v)}
                        className="inline-flex items-center gap-1 text-[var(--warning-foreground)] hover:underline max-sm:min-h-[44px]"
                      >
                        <span className="size-1.5 rounded-full bg-[var(--warning)]" />
                        <span>推送未送达</span>
                      </button>
                    )}
                  </div>
                  {deliveryReasonOpen && readerSchedule.lastDeliveryStatus === "failed" && (
                    <div className="mt-2 rounded-lg bg-[var(--warning-soft)] px-3 py-2 text-xs text-[var(--warning-foreground)]">
                      {readerSchedule.lastDeliveryErrorText || "通道连接异常或已失效，请检查设置。"}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={runningId === readerSchedule.id || readerSchedule.targetAvailable === false}
                  onClick={() => void handleRunNow(readerSchedule)}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-[var(--office-secondary)] px-3 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] disabled:opacity-45 max-sm:min-h-[44px]"
                >
                  {runningId === readerSchedule.id ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <PlayIcon className="size-3" />
                  )}
                  <span>立即运行</span>
                </button>
              </div>

              {hasRunningRun && (
                <div className="flex shrink-0 items-center gap-2 bg-[var(--info-soft)] px-5 py-2 text-xs text-[var(--info-foreground)]">
                  <Spinner className="size-3.5" />
                  <AiShimmerStatus running stageKey="generating-banner" label="正在生成最新一期汇报，不影响阅读往期内容…" />
                </div>
              )}

              {/* 期次切换条 */}
              {runs.length > 0 && (
                <div className="flex shrink-0 flex-wrap items-center gap-1.5 bg-[var(--office-card-warm)] px-5 py-2.5">
                  {(runs.length > 5 ? runs.slice(0, 3) : runs).map((run) => {
                    const selected = run.runId === activeRun?.runId
                    const dotClass =
                      run.status === "succeeded"
                        ? "bg-[var(--success)]"
                        : run.status === "failed"
                          ? "bg-[var(--destructive)]"
                          : "bg-[var(--info)]"
                    return (
                      <button
                        key={run.runId}
                        type="button"
                        onClick={() => setActiveRunId(run.runId)}
                        className={cn(
                          "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs whitespace-nowrap transition-colors tabular-nums max-sm:min-h-[44px]",
                          selected
                            ? "bg-[var(--office-vermilion-soft)] font-semibold text-[var(--office-vermilion)]"
                            : "bg-[var(--office-muted)] text-[var(--office-fg-secondary)] hover:bg-[var(--office-hover)]"
                        )}
                      >
                        <span className={cn("size-1.5 rounded-full", dotClass)} />
                        <span>{formatShortMonthDayTime(run.finishedAt || run.plannedAt)}</span>
                      </button>
                    )
                  })}
                  {runs.length > 5 && (
                    <CompactFilter label={t("历史期次")} placeholder={t("历史期次")}
                      value={runs.slice(3).find(run => run.runId === activeRun?.runId)?.runId ?? null}
                      options={runs.slice(3).map(run => ({ value: run.runId, label: formatShortMonthDayTime(run.finishedAt || run.plannedAt) }))}
                      onChange={setActiveRunId} />
                  )}
                  {runsHasMore && (
                    <button
                      type="button"
                      disabled={runsLoading}
                      onClick={() =>
                        void loadRunsForReader(readerSchedule.id, {
                          offset: runsOffset,
                          append: true,
                        })
                      }
                      className="shrink-0 rounded-full px-2.5 py-1 text-xs font-medium text-[var(--office-fg-muted)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]"
                    >
                      加载更早
                    </button>
                  )}
                </div>
              )}

              {/* 主阅读舞台 */}
              <div className="flex-1 overflow-y-auto px-5 py-5">
                {runsLoading && runs.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 py-16 text-xs text-[var(--office-fg-muted)]">
                    <Spinner className="size-4" />
                    <span>正在读取汇报记录…</span>
                  </div>
                ) : !activeRun ? (
                  <div className="flex flex-col items-center gap-3 py-16 text-center">
                    <div className="text-sm font-medium text-[var(--office-fg)]">
                      还没有生成过汇报内容
                    </div>
                    <button
                      type="button"
                      disabled={readerSchedule.targetAvailable === false}
                      onClick={() => void handleRunNow(readerSchedule)}
                      className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--office-secondary)] px-4 text-xs font-medium text-[var(--office-fg)] max-sm:min-h-[44px]"
                    >
                      立即运行一次
                    </button>
                  </div>
                ) : activeRun.status === "failed" ? (
                  <div className="flex flex-col items-start gap-3 rounded-2xl bg-[var(--destructive-soft)] p-5 text-xs text-[var(--destructive-foreground)]">
                    <div className="font-semibold">本期汇报生成失败</div>
                    <p className="leading-relaxed">
                      {activeRun.errorMessage || "执行过程中出现异常，请稍后重试。"}
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleRunNow(readerSchedule)}
                      className="rounded-full bg-[var(--office-card)] px-3.5 py-1.5 font-medium text-[var(--office-fg)] max-sm:min-h-[44px]"
                    >
                      立即重试
                    </button>
                  </div>
                ) : activeRun.status === "running" || activeRun.status === "queued" ? (
                  <div className="flex items-center gap-2 rounded-2xl bg-[var(--office-muted)] p-5 text-xs text-[var(--office-fg-secondary)]">
                    <Spinner className="size-4" />
                    <AiShimmerStatus running stageKey="generating-body" label="正在生成本期汇报内容…" />
                  </div>
                ) : !activeRun.hasOutput || !activeRunText.trim() ? (
                  <div className="py-16 text-center text-xs text-[var(--office-fg-muted)]">
                    本期运行已结束，暂无可读正文。
                  </div>
                ) : (
                  <div className="text-[13.5px] leading-[1.78]">
                    <OfficeSafeMarkdown content={activeRunText} />
                    {activeRunTruncated && (
                      <div className="mt-4 rounded-xl bg-[var(--office-muted)] px-3.5 py-2.5 text-xs text-[var(--office-fg-secondary)]">
                        正文较长已节选展示，存为文件后可查看完整内容
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 底部固定行动栏（仅成功有正文时显现，右侧唯一炭墨主按钮） */}
              {activeRun && activeRun.status === "succeeded" && activeRun.hasOutput && activeRunText.trim() && (
                <div className="rc-footer-fade flex shrink-0 flex-wrap items-center justify-between gap-2 bg-[var(--office-card)] px-5 py-3 [--rc-fade-surface:var(--office-card)]">
                  <div className="flex flex-wrap items-center gap-2">
                    {onPlayBriefing && (
                      <button
                        type="button"
                        onClick={() =>
                          onPlayBriefing({
                            title: `${readerSchedule.name} · ${formatShortMonthDayTime(activeRun.finishedAt || activeRun.plannedAt)}`,
                            points: splitAudioPoints(activeRunText),
                            sourceText: activeRunText,
                          })
                        }
                        className="inline-flex h-9 items-center gap-1 rounded-full bg-[var(--office-secondary)] px-3.5 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] max-sm:min-h-[44px]"
                      >
                        <HeadphonesIcon className="size-3.5" />
                        <span>朗读</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={archivingRunId === activeRun.runId || savedRunIds.has(activeRun.runId)}
                      onClick={() => void handleArchiveRun(readerSchedule, activeRun)}
                      className={cn(
                        "inline-flex h-9 items-center gap-1 rounded-full px-3.5 text-xs font-medium max-sm:min-h-[44px]",
                        savedRunIds.has(activeRun.runId)
                          ? "bg-[var(--success-soft)] text-[var(--success-foreground)]"
                          : "bg-[var(--office-secondary)] text-[var(--office-fg)] hover:bg-[var(--office-hover)]"
                      )}
                    >
                      {savedRunIds.has(activeRun.runId) && <CheckIcon className="size-3.5" />}
                      <span>
                        {archivingRunId === activeRun.runId
                          ? "存入中…"
                          : savedRunIds.has(activeRun.runId)
                            ? "已保存"
                            : "存为文件"}
                      </span>
                    </button>
                    <OfficeChannelPushPicker
                      scheduleId={readerSchedule.id}
                      runId={activeRun.runId}
                      onOpenChannelSettings={() => {
                        setReaderSchedule(null)
                        onOpenChannelSettings?.()
                      }}
                    />
                    {savedRunIds.has(activeRun.runId) && onOpenAssets && (
                      <button
                        type="button"
                        onClick={() => {
                          setReaderSchedule(null)
                          onOpenAssets()
                        }}
                        className="text-xs font-medium text-[var(--office-vermilion)] hover:underline max-sm:min-h-[44px]"
                      >
                        去查看
                      </button>
                    )}
                  </div>

                  {onHandoffFollowUp && (
                    <button
                      type="button"
                      onClick={() => {
                        const dateTag = formatShortMonthDayTime(
                          activeRun.finishedAt || activeRun.plannedAt
                        )
                        const title = `${readerSchedule.name} · ${dateTag}`
                        const quote = {
                          title,
                          content: activeRunText,
                          scheduleId: readerSchedule.id,
                          runId: activeRun.runId,
                        }
                        if (readerSchedule.executionMode === "heartbeat") {
                          const enabledBots = bots.filter((b) => b.enabled !== false)
                          if (enabledBots.length === 0) {
                            toast.add({
                              title: "还没有数字员工，请先去人才市场聘用",
                              type: "info",
                            })
                            return
                          }
                          if (enabledBots.length === 1) {
                            setReaderSchedule(null)
                            onHandoffFollowUp({
                              target: { kind: "taskbot", botId: enabledBots[0]!.id },
                              quote,
                            })
                            return
                          }
                          setFollowUpQuotePending(quote)
                          return
                        }
                        const target = buildHandoffTarget(
                          readerSchedule.executionMode,
                          readerSchedule.targetBotId,
                          readerSchedule.targetGroupId
                        )
                        setReaderSchedule(null)
                        onHandoffFollowUp({
                          target,
                          quote,
                        })
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--office-primary)] px-4 text-xs font-semibold text-[var(--office-primary-fg)] hover:opacity-90 max-sm:min-h-[44px]"
                    >
                      <span>继续追问</span>
                      <ArrowRightIcon className="size-3.5" />
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </SheetContent>
      </Sheet>

      {/* 新建 / 编辑抽屉（含 3 段「执行对象」选择器） */}
      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent className="bg-[var(--office-card)] text-[var(--office-fg)] sm:max-w-[460px]">
          <SheetHeader className="px-5 py-3 pr-14">
            <SheetTitle>{editingId ? "编辑定时任务" : "新建定时任务"}</SheetTitle>
            <SheetDescription>用一句话描述需求，自动生成中文汇报周期</SheetDescription>
          </SheetHeader>

          <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
            <div className="flex flex-col gap-2 rounded-xl bg-[var(--office-muted)] p-3">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--office-fg-secondary)]">
                <SparklesIcon className="size-3.5 text-[var(--office-vermilion)]" />
                <span>一句话智能填入</span>
              </span>
              <textarea
                rows={2}
                value={nlInput}
                onChange={(e) => setNlInput(e.target.value)}
                placeholder="例如：每个工作日早上9点整理昨日待办"
                className="w-full resize-none rounded-lg border border-[var(--office-hairline-strong)] bg-[var(--office-card)] px-3 py-2 text-[13px] text-[var(--office-fg)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              />
              <button
                type="button"
                disabled={parsingNl || !nlInput.trim()}
                onClick={() => void handleParseNl()}
                className="self-end rounded-lg bg-[var(--office-secondary)] px-3 py-1.5 text-xs font-medium text-[var(--office-fg)] transition-colors hover:bg-[var(--office-hover)] disabled:opacity-45 max-sm:min-h-[44px]"
              >
                {parsingNl ? "正在解析…" : "自动填入"}
              </button>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">任务名称</span>
              <input
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="例如：每周重点进展汇总"
                className="h-9 rounded-[10px] border border-[var(--office-hairline-strong)] bg-[var(--office-muted)] px-3 text-[13px] text-[var(--office-fg)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] max-sm:min-h-[44px]"
              />
            </label>

            {/* 3 段「执行对象」轻分段器 */}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">由谁执行</span>
              {editingTargetUnavailable && !isFormTargetValid && (
                <div className="rounded-xl bg-[var(--warning-soft)] px-3.5 py-2.5 text-xs text-[var(--warning-foreground)]">
                  原负责人已不可用，请重新选择
                </div>
              )}
              <div className="flex rounded-[10px] bg-[var(--office-secondary)] p-[3px]">
                {EXEC_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFormMode(opt.id)}
                    className={cn(
                      "flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors max-sm:min-h-[44px]",
                      formMode === opt.id
                        ? "bg-[var(--office-card)] font-semibold text-[var(--office-fg)] shadow-2xs"
                        : "text-[var(--office-fg-secondary)]"
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {formMode === "taskbot" && (
                <div className="flex max-h-[180px] flex-col gap-1.5 overflow-y-auto">
                  {bots.length === 0 ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--office-muted)] px-3.5 py-3 text-xs text-[var(--office-fg-secondary)]">
                      <span>还没有聘用数字员工</span>
                      {onOpenTeamMarket && (
                        <button
                          type="button"
                          onClick={() => {
                            setSheetOpen(false)
                            onOpenTeamMarket()
                          }}
                          className="font-medium text-[var(--office-vermilion)] hover:underline max-sm:min-h-[44px]"
                        >
                          去人才市场聘用 →
                        </button>
                      )}
                    </div>
                  ) : (
                    bots.map((bot) => {
                      const selected = formBotId === bot.id
                      return (
                        <button
                          key={bot.id}
                          type="button"
                          onClick={() => setFormBotId(bot.id)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] transition-colors max-sm:min-h-[44px]",
                            selected
                              ? "bg-[var(--office-vermilion-soft)] font-semibold text-[var(--office-fg)]"
                              : "bg-[var(--office-muted)] hover:bg-[var(--office-hover)]"
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <OfficeEmployeeAvatar
                              avatar={bot.avatar}
                              seed={bot.id}
                              badge={inferExpertBadge(`${bot.name} ${bot.description ?? ""}`)}
                              small
                            />
                            <span className="truncate">{bot.name}</span>
                          </span>
                          {selected && (
                            <CheckIcon className="size-4 shrink-0 text-[var(--office-vermilion)]" />
                          )}
                        </button>
                      )
                    })
                  )}
                </div>
              )}

              {formMode === "botgroup" && (
                <div className="flex max-h-[180px] flex-col gap-1.5 overflow-y-auto">
                  {groups.length === 0 ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--office-muted)] px-3.5 py-3 text-xs text-[var(--office-fg-secondary)]">
                      <span>还没有办公协作群</span>
                      {onOpenGroups && (
                        <button
                          type="button"
                          onClick={() => {
                            setSheetOpen(false)
                            onOpenGroups()
                          }}
                          className="font-medium text-[var(--office-vermilion)] hover:underline max-sm:min-h-[44px]"
                        >
                          去新建协作群 →
                        </button>
                      )}
                    </div>
                  ) : (
                    groups.map((grp) => {
                      const selected = formGroupId === grp.id
                      return (
                        <button
                          key={grp.id}
                          type="button"
                          onClick={() => setFormGroupId(grp.id)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] transition-colors max-sm:min-h-[44px]",
                            selected
                              ? "bg-[var(--office-vermilion-soft)] font-semibold text-[var(--office-fg)]"
                              : "bg-[var(--office-muted)] hover:bg-[var(--office-hover)]"
                          )}
                        >
                          <span className="truncate">{grp.name}</span>
                          <span className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--office-fg-muted)] tabular-nums">
                            <span>{grp.memberCount} 位专家</span>
                            {selected && (
                              <CheckIcon className="size-4 text-[var(--office-vermilion)]" />
                            )}
                          </span>
                        </button>
                      )
                    })
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">重复频率</span>
              <div className="flex flex-wrap gap-1.5">
                {PRESET_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFormPreset(opt.id)}
                    className={cn(
                      "rounded-full px-3 py-1.5 text-xs font-medium transition-colors max-sm:min-h-[44px]",
                      formPreset === opt.id
                        ? "bg-[var(--office-vermilion-soft)] font-semibold text-[var(--office-vermilion)]"
                        : "bg-[var(--office-muted)] text-[var(--office-fg-secondary)] hover:bg-[var(--office-hover)]"
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">发送时间</span>
              <input
                type="time"
                value={formTime}
                onChange={(e) => setFormTime(e.target.value)}
                className="h-9 w-36 rounded-[10px] border border-[var(--office-hairline-strong)] bg-[var(--office-muted)] px-3 text-[13px] text-[var(--office-fg)] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] max-sm:min-h-[44px]"
              />
            </label>

            {/* 自动推送到（可选） */}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">
                自动推送到（可选）
              </span>
              {editingChannelRefs
                .filter((ref) => !ref.available && formChannelIds.includes(ref.id))
                .length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {editingChannelRefs
                    .filter((ref) => !ref.available && formChannelIds.includes(ref.id))
                    .map((ref) => (
                      <span
                        key={ref.id}
                        className="inline-flex items-center gap-1 rounded-full bg-[var(--warning-soft)] px-2.5 py-1 text-xs font-medium text-[var(--warning-foreground)]"
                      >
                        <span>{ref.name} · 已停用</span>
                        <button
                          type="button"
                          aria-label={`移除已停用通道 ${ref.name}`}
                          onClick={() => toggleFormChannel(ref.id)}
                          className="inline-flex size-4 items-center justify-center rounded-full hover:bg-black/10 max-sm:min-h-[44px] max-sm:min-w-[44px]"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                </div>
              )}

              {availableChannels.length === 0 ? (
                <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--office-muted)] px-3.5 py-2.5 text-xs text-[var(--office-fg-secondary)]">
                  <span>尚未连接微信、飞书或企业微信群</span>
                  {onOpenChannelSettings && (
                    <button
                      type="button"
                      onClick={() => {
                        setSheetOpen(false)
                        onOpenChannelSettings()
                      }}
                      className="shrink-0 font-medium text-[var(--office-vermilion)] hover:underline max-sm:min-h-[44px]"
                    >
                      去连接通道 →
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {availableChannels.map((ch) => {
                    const selected = formChannelIds.includes(ch.id)
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => toggleFormChannel(ch.id)}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-colors max-sm:min-h-[44px]",
                          selected
                            ? "bg-[var(--office-vermilion-soft)] font-semibold text-[var(--office-vermilion)]"
                            : "bg-[var(--office-muted)] font-medium text-[var(--office-fg-secondary)] hover:bg-[var(--office-hover)]"
                        )}
                      >
                        {selected && <CheckIcon className="size-3 shrink-0" />}
                        <span>
                          {ch.name}
                          {ch.kind === "wechat" && ch.needsActivationMessage ? " · 待激活" : ""}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-[var(--office-fg-secondary)]">
                汇报内容说明
              </span>
              <textarea
                rows={3}
                value={formPrompt}
                onChange={(e) => setFormPrompt(e.target.value)}
                placeholder="简要说明希望汇总的内容范围…"
                className="w-full resize-none rounded-[10px] border border-[var(--office-hairline-strong)] bg-[var(--office-muted)] px-3 py-2 text-[13px] text-[var(--office-fg)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              />
            </label>
          </div>

          <SheetFooter className="flex-row justify-end gap-2 px-5 py-3.5">
            <button
              type="button"
              onClick={() => setSheetOpen(false)}
              className="inline-flex h-9 items-center justify-center rounded-full bg-[var(--office-secondary)] px-4 text-xs font-medium text-[var(--office-fg)] max-sm:min-h-[44px]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving || !isFormTargetValid}
              onClick={() => void handleSaveSchedule()}
              className="inline-flex h-9 items-center justify-center rounded-full bg-[var(--office-primary)] px-5 text-xs font-semibold text-[var(--office-primary-fg)] disabled:opacity-45 max-sm:min-h-[44px]"
            >
              {saving ? "正在保存…" : editingId ? "保存修改" : "保存并启用"}
            </button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <OfficeSaveDeliverableDialog
        open={Boolean(archiveDialogTarget)}
        onOpenChange={(o) => !o && setArchiveDialogTarget(null)}
        contentText={archiveDialogTarget?.contentText ?? ""}
        sourceBotName={archiveDialogTarget?.schedule.targetName || "定时任务"}
        originLabel="定时任务"
        sourceScheduleId={archiveDialogTarget?.schedule.id}
        sourceRunId={archiveDialogTarget?.run.runId}
        onSaved={() => {
          if (archiveDialogTarget) {
            const rid = archiveDialogTarget.run.runId
            setSavedRunIds((prev) => new Set(prev).add(rid))
          }
        }}
      />

      <AlertDialog
        open={Boolean(followUpQuotePending)}
        onOpenChange={(o) => !o && setFollowUpQuotePending(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>选一位数字员工继续追问</AlertDialogTitle>
            <AlertDialogDescription>
              该历史任务未指定具体员工，选择一位员工即可带着内容继续对话。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex max-h-[240px] flex-col gap-1 overflow-y-auto py-1">
            {bots
              .filter((b) => b.enabled !== false)
              .map((bot) => (
                <button
                  key={bot.id}
                  type="button"
                  onClick={() => {
                    const q = followUpQuotePending
                    setFollowUpQuotePending(null)
                    setReaderSchedule(null)
                    if (q && onHandoffFollowUp) {
                      onHandoffFollowUp({
                        target: { kind: "taskbot", botId: bot.id },
                        quote: q,
                      })
                    }
                  }}
                  className="flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left text-[13px] font-medium text-[var(--office-fg)] transition-colors hover:bg-[var(--office-muted)] max-sm:min-h-[44px]"
                >
                  <span className="truncate">{bot.name}</span>
                  <ArrowRightIcon className="size-3.5 shrink-0 text-[var(--office-fg-muted)]" />
                </button>
              ))}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除「{deleteTarget?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>删除后将不再按计划自动生成该汇报。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="office-danger-solid hover:opacity-90"
              onClick={() => void handleConfirmDelete()}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
