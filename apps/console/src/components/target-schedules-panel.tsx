import { MetaText, StatusDot } from "@/components/ui/tag-meta"
import { useI18n } from "@/lib/i18n"
import * as React from "react"
import {
  ActivityIcon,
  AlertCircleIcon,
  ArrowLeftIcon,
  CalendarClockIcon,
  CheckIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react"
import { BotAvatar } from "@/components/bot-avatar"
import { ConfirmAlertDialog } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { TrailSegmented } from "@/components/ui/trail-segmented"
import { getConsoleDateLocale } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import {
  buildTargetScheduleMutation,
  defaultOnceLocalValue,
  scheduleFormValuesFromItem,
  type TargetScheduleFormValues,
} from "@/lib/target-schedule-form"
import type {
  BotGroupMember,
  TargetScheduleSummary,
  TaskBotHeartbeatConfig,
  TaskBotHeartbeatState,
} from "@/lib/gateway-api"
import {
  platformApi,
  type NotificationChannelItem,
  type ScheduleItem,
} from "@/lib/platform-api"

export function formatScheduleTime(iso?: string): string {
  if (!iso) return "—"
  try {
    return new Date(iso).toLocaleString(getConsoleDateLocale(), {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
  } catch {
    return iso
  }
}

export function formatScheduleTrigger(
  trigger?: ScheduleItem["trigger"]
): string {
  if (!trigger) return "定时"
  if (trigger.type === "once") {
    return `单次 · ${formatScheduleTime(trigger.runAt)}`
  }
  if (trigger.type === "interval" && trigger.intervalSeconds) {
    const mins = Math.round(trigger.intervalSeconds / 60)
    return mins >= 60 && mins % 60 === 0
      ? `每 ${mins / 60} 小时`
      : `每 ${mins} 分钟`
  }
  return trigger.expression || "cron"
}

export function isScheduleRunning(item: ScheduleItem): boolean {
  const status = item.activeRun?.status
  return (
    status === "running" || status === "queued" || status === "waiting_session"
  )
}

/**
 * 顶部紧凑状态条：在小助手聊天页与协作群聊页顶部直接呈现“运行中”与“调度中”的定时任务 / 主动巡检状态。
 */
export function TargetScheduleStatusStrip({
  summary,
  runningNames,
  heartbeatConfig,
  heartbeatState,
  onOpenManage,
  onRunHeartbeatNow,
  runningHeartbeatNow,
}: {
  summary?: TargetScheduleSummary
  runningNames?: string[]
  heartbeatConfig?: TaskBotHeartbeatConfig
  heartbeatState?: TaskBotHeartbeatState
  onOpenManage: () => void
  onRunHeartbeatNow?: () => void
  runningHeartbeatNow?: boolean
}) {
  const runningCount = summary?.runningCount ?? 0
  const activeCount = summary?.activeCount ?? 0
  const hbEnabled = Boolean(heartbeatConfig?.enabled)
  const hbRunning = Boolean(heartbeatState?.running)
  const hasAutoPaused = Boolean(heartbeatState?.autoPausedReason)

  if (
    runningCount === 0 &&
    activeCount === 0 &&
    !hbEnabled &&
    !hbRunning &&
    !hasAutoPaused
  ) {
    return null
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--surface-l1)]/75 px-4 py-1.5 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {(runningCount > 0 || hbRunning) && (
          <StatusDot tone="success">
            {hbRunning
              ? "主动巡检运行中"
              : runningNames && runningNames.length > 0
                ? `定时运行中 · ${runningNames[0]}${runningNames.length > 1 ? ` 等 ${runningNames.length} 项` : ""}`
                : `定时运行中 (${runningCount})`}
          </StatusDot>
        )}

        {activeCount > 0 && (
          <button
            type="button"
            onClick={onOpenManage}
            className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-foreground/85 transition-colors hover:bg-accent"
          >
            <CalendarClockIcon className="size-3.5 text-muted-foreground" />
            <span>调度中 {activeCount} 项</span>
            {summary?.nextRunAt && (
              <span className="text-muted-foreground">
                · 下次 {formatScheduleTime(summary.nextRunAt)}
              </span>
            )}
          </button>
        )}

        {hbEnabled && !hbRunning && (
          <button
            type="button"
            onClick={onOpenManage}
            className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-foreground/85 transition-colors hover:bg-accent"
          >
            <ActivityIcon className="size-3.5 text-primary" />
            <span>
              主动巡检每 {heartbeatConfig?.intervalMinutes ?? 30} 分钟
            </span>
            {heartbeatState?.nextRunAt && (
              <span className="text-muted-foreground">
                · 下次 {formatScheduleTime(heartbeatState.nextRunAt)}
              </span>
            )}
          </button>
        )}

        {hasAutoPaused && !hbEnabled && (
          <Badge variant="danger">巡检已自动暂停</Badge>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {hbEnabled && onRunHeartbeatNow && !hbRunning && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={runningHeartbeatNow}
            onClick={onRunHeartbeatNow}
          >
            {runningHeartbeatNow ? (
              <Spinner className="size-3" />
            ) : (
              <ZapIcon className="size-3" />
            )}
            立即巡检
          </Button>
        )}
        <Button type="button" size="xs" variant="ghost" onClick={onOpenManage}>
          管理调度
        </Button>
      </div>
    </div>
  )
}

/**
 * 可复用的目标定时任务管理面板（支持小助手与协作群）：
 * 区分展示“正在运行”“调度中”“已暂停/已结束”，支持快速创建、编辑、立即执行、暂停/恢复与删除。
 */
/** 共享定时任务列表与创建/编辑表单状态 Hook。 */
function useTargetSchedulesState({
  targetKind,
  targetId,
  enabled = true,
  onChanged,
}: {
  targetKind: "taskbot" | "botgroup"
  targetId: string
  enabled?: boolean
  onChanged?: () => void
}) {
  const [schedules, setSchedules] = React.useState<ScheduleItem[]>([])
  const [channels, setChannels] = React.useState<NotificationChannelItem[]>([])
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState("")
  const [busyId, setBusyId] = React.useState("")
  const [pendingDelete, setPendingDelete] = React.useState<ScheduleItem | null>(
    null
  )
  const [editingId, setEditingId] = React.useState("")

  const [name, setName] = React.useState("")
  const [prompt, setPrompt] = React.useState("")
  const [triggerType, setTriggerType] = React.useState<
    "cron" | "once" | "interval"
  >("cron")
  const [expression, setExpression] = React.useState("0 9 * * *")
  const [runAtLocal, setRunAtLocal] = React.useState(defaultOnceLocalValue)
  const [intervalMinutes, setIntervalMinutes] = React.useState(60)
  const [timezone, setTimezone] = React.useState("Asia/Shanghai")
  const [deliveryMode, setDeliveryMode] = React.useState<
    "source_session" | "isolated"
  >("source_session")
  const [selectedMentions, setSelectedMentions] = React.useState<string[]>([])
  const [selectedChannelIds, setSelectedChannelIds] = React.useState<string[]>(
    []
  )
  const [saving, setSaving] = React.useState(false)

  const load = React.useCallback(
    async (silent = false) => {
      if (!enabled || !targetId) return
      if (!silent) {
        setLoading(true)
        setLoadError("")
      }
      try {
        const [schedResp, chResp] = await Promise.all([
          platformApi.listSchedules(
            targetKind === "taskbot"
              ? { targetBotId: targetId, executionMode: "taskbot" }
              : { targetGroupId: targetId, executionMode: "botgroup" }
          ),
          platformApi
            .listNotificationChannels()
            .catch(() => ({ ok: true, channels: [] })),
        ])
        setSchedules(schedResp.items || [])
        setChannels(
          (chResp.channels || []).filter(
            (c) => c.enabled && c.recipientConfigured
          )
        )
        setLoadError("")
      } catch (err) {
        if (!silent) {
          setLoadError(err instanceof Error ? err.message : "请稍后重试")
        }
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [enabled, targetId, targetKind]
  )

  React.useEffect(() => {
    if (enabled) {
      void load()
    }
  }, [enabled, load])

  // 当存在正在运行的定时任务时自动 4 秒刷新一次状态，任务结束后停止高频刷新
  const hasRunning = React.useMemo(
    () => schedules.some(isScheduleRunning),
    [schedules]
  )
  React.useEffect(() => {
    if (!enabled || !hasRunning) return
    const timer = window.setInterval(() => void load(true), 4000)
    return () => window.clearInterval(timer)
  }, [enabled, hasRunning, load])

  const resetForm = React.useCallback(() => {
    setEditingId("")
    setName("")
    setPrompt("")
    setTriggerType("cron")
    setExpression("0 9 * * *")
    setRunAtLocal(defaultOnceLocalValue())
    setIntervalMinutes(60)
    setTimezone("Asia/Shanghai")
    setDeliveryMode("source_session")
    setSelectedMentions([])
    setSelectedChannelIds([])
  }, [])

  const editingSchedule = React.useMemo(
    () => schedules.find((item) => item.id === editingId) || null,
    [editingId, schedules]
  )

  const buildMutationInput = React.useCallback(
    (values: TargetScheduleFormValues) =>
      buildTargetScheduleMutation({ targetKind, targetId, values }),
    [targetId, targetKind]
  )

  const formValues = React.useCallback(
    (): TargetScheduleFormValues => ({
      name,
      prompt,
      triggerType,
      expression,
      runAtLocal,
      intervalMinutes,
      timezone,
      deliveryMode,
      selectedMentions,
      selectedChannelIds,
    }),
    [
      deliveryMode,
      expression,
      intervalMinutes,
      name,
      prompt,
      runAtLocal,
      timezone,
      selectedChannelIds,
      selectedMentions,
      triggerType,
    ]
  )

  const openEdit = React.useCallback((item: ScheduleItem) => {
    const values = scheduleFormValuesFromItem(item)
    setName(values.name)
    setPrompt(values.prompt)
    setTriggerType(values.triggerType)
    setExpression(values.expression)
    setRunAtLocal(values.runAtLocal)
    setIntervalMinutes(values.intervalMinutes)
    setTimezone(values.timezone)
    setDeliveryMode(values.deliveryMode)
    setSelectedMentions(values.selectedMentions)
    setSelectedChannelIds(values.selectedChannelIds)
    setEditingId(item.id)
  }, [])

  async function submitCreate(): Promise<boolean> {
    if (!name.trim() || !prompt.trim() || saving) return false
    setSaving(true)
    try {
      await platformApi.createSchedule(buildMutationInput(formValues()))
      toast.add({ title: "定时任务已创建并生效", type: "success" })
      await load(true)
      onChanged?.()
      return true
    } catch (err) {
      toast.add({
        title: "创建定时任务失败",
        description:
          err instanceof Error ? err.message : "请检查时间表达式或任务配置",
        type: "error",
      })
      return false
    } finally {
      setSaving(false)
    }
  }

  async function submitUpdate(): Promise<boolean> {
    if (!editingSchedule || !name.trim() || !prompt.trim() || saving)
      return false
    setSaving(true)
    try {
      await platformApi.updateSchedule(
        editingSchedule.id,
        editingSchedule.version,
        buildMutationInput(formValues())
      )
      setEditingId("")
      toast.add({ title: "定时任务已更新", type: "success" })
      await load(true)
      onChanged?.()
      return true
    } catch (err) {
      toast.add({
        title: "更新定时任务失败",
        description:
          err instanceof Error
            ? err.message
            : "请检查时间表达式或任务配置后重试",
        type: "error",
      })
      return false
    } finally {
      setSaving(false)
    }
  }

  async function handleAction(
    item: ScheduleItem,
    action: "run-once" | "pause" | "resume"
  ) {
    if (busyId) return
    setBusyId(item.id)
    try {
      await platformApi.scheduleAction(item.id, action, item.version)
      toast.add({
        title:
          action === "run-once"
            ? "已触发立即执行"
            : action === "pause"
              ? "已暂停定时任务"
              : "已恢复定时任务",
        type: "success",
      })
      await load(true)
      onChanged?.()
    } catch (err) {
      toast.add({
        title: "操作失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setBusyId("")
    }
  }

  async function confirmDelete() {
    if (!pendingDelete || busyId) return
    setBusyId(pendingDelete.id)
    try {
      await platformApi.deleteSchedule(pendingDelete.id, pendingDelete.version)
      setPendingDelete(null)
      toast.add({ title: "已删除定时任务", type: "info" })
      await load(true)
      onChanged?.()
    } catch (err) {
      toast.add({
        title: "删除失败",
        description: err instanceof Error ? err.message : "请稍后重试",
        type: "error",
      })
    } finally {
      setBusyId("")
    }
  }

  const runningItems = React.useMemo(
    () => schedules.filter(isScheduleRunning),
    [schedules]
  )
  const scheduledItems = React.useMemo(
    () =>
      schedules.filter((s) => !isScheduleRunning(s) && s.status === "active"),
    [schedules]
  )
  const otherItems = React.useMemo(
    () =>
      schedules.filter((s) => !isScheduleRunning(s) && s.status !== "active"),
    [schedules]
  )

  return {
    schedules,
    runningItems,
    scheduledItems,
    otherItems,
    channels,
    loading,
    loadError,
    busyId,
    editingSchedule,
    pendingDelete,
    setPendingDelete,
    form: {
      name,
      setName,
      prompt,
      setPrompt,
      triggerType,
      setTriggerType,
      expression,
      setExpression,
      runAtLocal,
      setRunAtLocal,
      intervalMinutes,
      setIntervalMinutes,
      deliveryMode,
      setDeliveryMode,
      selectedMentions,
      setSelectedMentions,
      selectedChannelIds,
      setSelectedChannelIds,
    },
    saving,
    resetForm,
    openEdit,
    load,
    submitCreate,
    submitUpdate,
    handleAction,
    confirmDelete,
  }
}

type ScheduleState = ReturnType<typeof useTargetSchedulesState>

/** 定时任务卡片：四态语义边框与标题层级，清晰 L1/L2/L3 内部信息节奏。 */
function ScheduleCard({
  item,
  busy,
  onAction,
  onRequestEdit,
  onRequestDelete,
}: {
  item: ScheduleItem
  busy: boolean
  onAction: (
    item: ScheduleItem,
    action: "run-once" | "pause" | "resume"
  ) => void
  onRequestEdit: (item: ScheduleItem) => void
  onRequestDelete: (item: ScheduleItem) => void
}) {
  const running = isScheduleRunning(item)
  const inactive = !running && item.status !== "active"

  return (
    <div
      className={cn(
        "flex flex-col gap-2.5 rounded-[var(--radius-xl)] p-4 transition-[background-color,box-shadow,opacity]",
        running
          ? "bg-[color-mix(in_srgb,var(--success)_7%,var(--surface-l2))] shadow-[var(--rc-elev-l3)]"
          : item.status === "active"
            ? "bg-[var(--surface-l2)] shadow-[var(--rc-elev-l2)] hover:shadow-[var(--rc-elev-l2-hover)]"
            : "bg-[var(--surface-well)] opacity-85 shadow-[var(--rc-elev-well)]"
      )}
    >
      {/* L1：任务名称、状态 Badge、触发频率与快捷操作 */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span
            className={cn(
              "truncate text-sm font-medium",
              inactive ? "text-foreground/75" : "text-foreground"
            )}
          >
            {item.name}
          </span>
          {running ? (
            <StatusDot tone="success">运行中</StatusDot>
          ) : item.status === "active" ? (
            <StatusDot tone="success">调度中</StatusDot>
          ) : item.status === "paused" ? (
            <StatusDot tone="warning">已暂停</StatusDot>
          ) : (
            <StatusDot tone="muted">已结束</StatusDot>
          )}
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {formatScheduleTrigger(item.trigger)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={busy || running}
            onClick={() => onAction(item, "run-once")}
            title="立即执行一次"
            aria-label="立即执行一次"
          >
            {busy ? (
              <Spinner className="size-3" />
            ) : (
              <ZapIcon className="size-3.5" />
            )}
          </Button>
          {item.status === "active" ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              onClick={() => onAction(item, "pause")}
              title="暂停"
              aria-label="暂停"
            >
              <PauseIcon className="size-3.5" />
            </Button>
          ) : item.status === "paused" ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              onClick={() => onAction(item, "resume")}
              title="恢复"
              aria-label="恢复"
            >
              <PlayIcon className="size-3.5" />
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={busy}
            onClick={() => onRequestEdit(item)}
            title="编辑"
            aria-label={`编辑${item.name}`}
          >
            <PencilIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={busy}
            onClick={() => onRequestDelete(item)}
            title="删除"
            aria-label="删除"
          >
            <Trash2Icon className="size-3.5 text-muted-foreground hover:text-destructive" />
          </Button>
        </div>
      </div>

      {/* L2：指令摘要 */}
      <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
        {item.prompt}
      </p>

      {/* L3：调度与执行元数据 */}
      {(item.status === "active" ||
        Boolean(item.lastRunAt) ||
        Boolean(item.targetMentions && item.targetMentions.length > 0)) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11.5px] text-muted-foreground tabular-nums">
          {item.status === "active" && (
            <span>下次执行：{formatScheduleTime(item.nextRunAt)}</span>
          )}
          {item.lastRunAt && (
            <span>
              上次：{formatScheduleTime(item.lastRunAt)}
              {item.lastRunStatus ? ` (${item.lastRunStatus})` : ""}
            </span>
          )}
          {item.targetMentions && item.targetMentions.length > 0 && (
            <span>指定成员：{item.targetMentions.length} 位</span>
          )}
        </div>
      )}
    </div>
  )
}

/** 共享定时任务表单字段（抽屉内联与嵌入式弹窗复用同一份逻辑与选中态样式）。 */
function ScheduleFormFields({
  targetKind,
  groupMembers,
  state,
}: {
  targetKind: "taskbot" | "botgroup"
  groupMembers?: BotGroupMember[]
  state: ScheduleState
}) {
  const { form, channels } = state
  return (
    <FieldGroup>
      <Field>
        <FieldLabel>任务名称</FieldLabel>
        <Input
          value={form.name}
          onChange={(e) => form.setName(e.target.value)}
          placeholder={
            targetKind === "taskbot"
              ? "例如：每日构建与依赖检查"
              : "例如：每日 9 点团队巡检晨会"
          }
          required
        />
      </Field>
      <Field>
        <FieldLabel>触发方式</FieldLabel>
        <div>
          <TrailSegmented<"cron" | "once" | "interval">
            aria-label="触发方式"
            layoutId={`target-schedule-trigger-${targetKind}`}
            size="xs"
            value={form.triggerType}
            onValueChange={form.setTriggerType}
            options={[
              { value: "cron", label: "Cron 周期" },
              { value: "once", label: "一次性时间" },
              { value: "interval", label: "固定间隔" },
            ]}
          />
        </div>
      </Field>

      {form.triggerType === "cron" && (
        <Field>
          <FieldLabel>Cron 表达式（Asia/Shanghai）</FieldLabel>
          <Input
            value={form.expression}
            onChange={(e) => form.setExpression(e.target.value)}
            placeholder="0 9 * * *"
            className="font-mono"
            required
          />
          <FieldDescription>
            例如 `0 9 * * *` 表示每天 09:00，`0 9 * * 1-5` 表示工作日 09:00。
          </FieldDescription>
        </Field>
      )}

      {form.triggerType === "once" && (
        <Field>
          <FieldLabel>计划执行时间</FieldLabel>
          <Input
            type="datetime-local"
            value={form.runAtLocal}
            onChange={(e) => form.setRunAtLocal(e.target.value)}
            required
          />
        </Field>
      )}

      {form.triggerType === "interval" && (
        <Field>
          <FieldLabel>间隔分钟数（最小 5 分钟）</FieldLabel>
          <Input
            type="number"
            min={5}
            max={10080}
            value={form.intervalMinutes}
            onChange={(e) =>
              form.setIntervalMinutes(Number(e.target.value) || 30)
            }
            required
          />
        </Field>
      )}

      {targetKind === "taskbot" && (
        <Field>
          <FieldLabel>结果投递</FieldLabel>
          <div>
            <TrailSegmented<"source_session" | "isolated">
              aria-label="结果投递"
              layoutId={`target-schedule-delivery-${targetKind}`}
              size="xs"
              value={form.deliveryMode}
              onValueChange={form.setDeliveryMode}
              options={[
                { value: "source_session", label: "写入智能体对话（推荐）" },
                { value: "isolated", label: "仅记录在任务历史" },
              ]}
            />
          </div>
        </Field>
      )}

      {targetKind === "botgroup" && groupMembers && groupMembers.length > 0 && (
        <Field>
          <div className="flex items-center justify-between gap-2">
            <FieldLabel>指定唤醒成员（留空则由群路由自动分配）</FieldLabel>
            {form.selectedMentions.length > 0 && (
              <span className="shrink-0 text-[11px] font-medium text-primary tabular-nums">
                {form.selectedMentions.length}/{groupMembers.length}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {groupMembers.map((member) => {
              const active = form.selectedMentions.includes(member.botId)
              const displayName = member.name || member.handle || member.botId
              const titleText =
                member.handle && member.handle !== displayName
                  ? `${displayName} (@${member.handle})`
                  : displayName
              return (
                <button
                  key={member.botId}
                  type="button"
                  aria-pressed={active}
                  title={titleText}
                  onClick={() =>
                    form.setSelectedMentions((prev) =>
                      prev.includes(member.botId)
                        ? prev.filter((id) => id !== member.botId)
                        : [...prev, member.botId]
                    )
                  }
                  className={cn(
                    "inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-1 text-xs font-medium transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
                    active
                      ? "bg-[color-mix(in_srgb,var(--brand-dot)_12%,var(--surface-l2))] text-foreground shadow-[var(--rc-elev-l2)] ring-1 ring-[var(--brand-dot)]/35"
                      : "bg-[var(--surface-well)]/75 text-foreground/85 hover:bg-[var(--surface-well)] hover:text-foreground"
                  )}
                >
                  <BotAvatar
                    avatar={member.avatar}
                    seed={member.botId || displayName}
                    size="xs"
                    preferStatic
                    className="size-5 shrink-0 rounded-full"
                  />
                  <span data-i18n-ignore="true" className="max-w-[168px] truncate">
                    {displayName}
                  </span>
                  {active && <CheckIcon className="size-3 shrink-0" />}
                </button>
              )
            })}
          </div>
        </Field>
      )}

      {channels.length > 0 && (
        <Field>
          <FieldLabel>通知渠道（可选）</FieldLabel>
          <div className="flex flex-wrap gap-1.5">
            {channels.map((ch) => {
              const active = form.selectedChannelIds.includes(ch.id)
              return (
                <Button
                  key={ch.id}
                  type="button"
                  size="xs"
                  variant="secondary"
                  aria-pressed={active}
                  className={cn(
                    active
                      ? "bg-[color-mix(in_srgb,var(--brand-dot)_12%,var(--surface-l2))] text-foreground shadow-[var(--rc-elev-l2)] ring-1 ring-[var(--brand-dot)]/35"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                  onClick={() =>
                    form.setSelectedChannelIds((prev) =>
                      prev.includes(ch.id)
                        ? prev.filter((id) => id !== ch.id)
                        : [...prev, ch.id]
                    )
                  }
                >
                  {ch.name}
                </Button>
              )
            })}
          </div>
        </Field>
      )}

      <Field>
        <FieldLabel>任务指令</FieldLabel>
        <Textarea
          rows={4}
          value={form.prompt}
          onChange={(e) => form.setPrompt(e.target.value)}
          placeholder="写清到期后需要自动完成的工作内容和输出要求"
          required
        />
      </Field>
    </FieldGroup>
  )
}

/** 共享定时任务列表正文（处理 Skeleton 加载、错误重试、标准 Empty 单主按钮及分组列表）。 */
function ScheduleListBody({
  state,
  onCreate,
  onEdit,
  emptyDescription,
}: {
  state: ScheduleState
  onCreate: () => void
  onEdit: (item: ScheduleItem) => void
  emptyDescription: string
}) {
  return (
    <>
      {state.loading ? (
        <div className="flex flex-col gap-3">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="flex flex-col gap-2.5 rounded-[var(--radius-xl)] bg-[var(--surface-l2)] p-4 shadow-[var(--rc-elev-l2)]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-4 w-14 rounded-full" />
                </div>
                <Skeleton className="h-6 w-16" />
              </div>
              <Skeleton className="h-3.5 w-4/5" />
              <Skeleton className="h-3 w-2/5" />
            </div>
          ))}
        </div>
      ) : state.loadError ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-[var(--radius-xl)] bg-destructive-soft [overflow-wrap:anywhere] px-5 py-8 text-center">
          <AlertCircleIcon className="size-5 text-[var(--destructive-foreground)]" />
          <div className="flex flex-col gap-1">
            <div className="text-sm font-medium text-foreground">操作失败</div>
            <p className="text-xs text-muted-foreground">{state.loadError}</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void state.load()}
          >
            <RefreshCwIcon className="size-3.5" />
            重试
          </Button>
        </div>
      ) : state.schedules.length === 0 ? (
        <Empty className="border-0 py-10">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarClockIcon />
            </EmptyMedia>
            <EmptyTitle>暂无定时任务</EmptyTitle>
            <EmptyDescription>{emptyDescription}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" size="sm" onClick={onCreate}>
              <PlusIcon className="size-3.5" />
              新建定时任务
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="flex flex-col gap-4">
          {state.runningItems.length > 0 && (
            <div className="flex flex-col gap-2.5">
              <div className="text-xs font-medium text-success tabular-nums">
                正在运行 ({state.runningItems.length})
              </div>
              {state.runningItems.map((item) => (
                <ScheduleCard
                  key={item.id}
                  item={item}
                  busy={state.busyId === item.id}
                  onAction={(target, action) =>
                    void state.handleAction(target, action)
                  }
                  onRequestEdit={onEdit}
                  onRequestDelete={state.setPendingDelete}
                />
              ))}
            </div>
          )}
          {state.scheduledItems.length > 0 && (
            <div className="flex flex-col gap-2.5">
              <div className="text-xs font-medium text-muted-foreground tabular-nums">
                调度中 ({state.scheduledItems.length})
              </div>
              {state.scheduledItems.map((item) => (
                <ScheduleCard
                  key={item.id}
                  item={item}
                  busy={state.busyId === item.id}
                  onAction={(target, action) =>
                    void state.handleAction(target, action)
                  }
                  onRequestEdit={onEdit}
                  onRequestDelete={state.setPendingDelete}
                />
              ))}
            </div>
          )}
          {state.otherItems.length > 0 && (
            <div className="flex flex-col gap-2.5">
              <div className="text-xs font-medium text-muted-foreground tabular-nums">
                已暂停 / 已结束 ({state.otherItems.length})
              </div>
              {state.otherItems.map((item) => (
                <ScheduleCard
                  key={item.id}
                  item={item}
                  busy={state.busyId === item.id}
                  onAction={(target, action) =>
                    void state.handleAction(target, action)
                  }
                  onRequestEdit={onEdit}
                  onRequestDelete={state.setPendingDelete}
                />
              ))}
            </div>
          )}
        </div>
      )}

      <ConfirmAlertDialog
        open={Boolean(state.pendingDelete)}
        onOpenChange={(open) => !open && state.setPendingDelete(null)}
        title="删除定时任务"
        description={
          state.pendingDelete
            ? `确定删除定时任务「${state.pendingDelete.name}」吗？此操作不可撤销。`
            : ""
        }
        confirmLabel="确认删除"
        pending={Boolean(state.busyId)}
        onConfirm={state.confirmDelete}
      />
    </>
  )
}

const EMPTY_SCHEDULES_DESCRIPTION =
  "暂未绑定定时任务。你可以点下方按钮新建，或直接在对话里交代“每天早上 9 点帮我巡检一次 / 30 分钟后复查”。"

/** 构造运行中 / 调度中紧凑汇总文案。 */
function formatSummaryLabel(state: ScheduleState): string {
  return state.runningItems.length > 0
    ? `运行中 ${state.runningItems.length} · 调度中 ${state.scheduledItems.length}`
    : `调度中 ${state.scheduledItems.length}`
}

/**
 * 可复用的目标定时任务管理面板（支持小助手与协作群）：
 * - embedded 模式（默认）：展示区块顶栏并通过弹窗创建，适配 Tab 内嵌场景；
 * - sheet 模式：隐藏内部重复顶栏，将标题与操作收口进外层 SheetHeader。
 */
export function TargetSchedulesListSection({
  targetKind,
  targetId,
  targetName,
  groupMembers,
  variant = "embedded",
  onRequestCreate,
  onChanged,
}: {
  targetKind: "taskbot" | "botgroup"
  targetId: string
  targetName: string
  groupMembers?: BotGroupMember[]
  variant?: "sheet" | "embedded"
  onRequestCreate?: () => void
  onChanged?: () => void
}) {
  const { t } = useI18n()
  const state = useTargetSchedulesState({
    targetKind,
    targetId,
    enabled: Boolean(targetId),
    onChanged,
  })
  const [formOpen, setFormOpen] = React.useState(false)

  function openCreate() {
    if (variant === "sheet" && onRequestCreate) {
      onRequestCreate()
      return
    }
    state.resetForm()
    setFormOpen(true)
  }

  function openEdit(item: ScheduleItem) {
    state.openEdit(item)
    setFormOpen(true)
  }

  async function handleDialogSubmit(e: React.FormEvent) {
    e.preventDefault()
    const ok = state.editingSchedule
      ? await state.submitUpdate()
      : await state.submitCreate()
    if (ok) {
      setFormOpen(false)
    }
  }

  const showHeaderCreate =
    !state.loading && !state.loadError && state.schedules.length > 0

  return (
    <div className="flex flex-col gap-4">
      {variant === "embedded" && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CalendarClockIcon className="size-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold">定时任务</h3>
            {!state.loading && !state.loadError && (
              <MetaText>{formatSummaryLabel(state)}</MetaText>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => void state.load()}
              aria-label="刷新定时任务"
            >
              <RefreshCwIcon className="size-3.5" />
            </Button>
            {showHeaderCreate && (
              <Button type="button" size="xs" onClick={openCreate}>
                <PlusIcon className="size-3.5" />
                新建定时任务
              </Button>
            )}
          </div>
        </div>
      )}

      <ScheduleListBody
        state={state}
        onCreate={openCreate}
        onEdit={openEdit}
        emptyDescription={EMPTY_SCHEDULES_DESCRIPTION}
      />

      <Dialog
        open={formOpen}
        onOpenChange={(next) => {
          if (state.saving) return
          if (!next) state.resetForm()
          setFormOpen(next)
        }}
      >
        <DialogContent
          showCloseButton={!state.saving}
          className="flex max-h-[88vh] flex-col gap-0 p-0 sm:max-w-lg"
        >
          <DialogHeader className="shrink-0 px-5 pt-5 pr-12 pb-3.5">
            <DialogTitle>
              {state.editingSchedule
                ? `编辑${targetKind === "taskbot" ? "智能体" : "协作群"}「${targetName}」的定时任务`
                : `为${targetKind === "taskbot" ? "智能体" : "协作群"}「${targetName}」新建定时任务`}
            </DialogTitle>
            <DialogDescription>
              {state.editingSchedule
                ? t("修改后将在下一次调度时按新配置执行。")
                : targetKind === "taskbot"
                  ? t("到达计划时间后自动触发执行，结果会写入智能体对话并按需推送通知。")
                  : t("到达计划时间后自动触发执行，结果会写入群消息流并按需推送通知。")}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={handleDialogSubmit}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <ScheduleFormFields
                targetKind={targetKind}
                groupMembers={groupMembers}
                state={state}
              />
            </div>
            <DialogFooter className="shrink-0 bg-[var(--surface-l4)] px-5 py-3">
              <Button
                type="button"
                variant="secondary"
                disabled={state.saving}
                onClick={() => {
                  state.resetForm()
                  setFormOpen(false)
                }}
              >
                取消
              </Button>
              <Button type="submit" disabled={state.saving}>
                {state.saving && <Spinner data-icon="inline-start" />}
                {state.editingSchedule ? "保存修改" : "创建并生效"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** 协作群专用的定时任务抽屉（三段式骨架 + 抽屉内联新建态）。 */
export function BotGroupSchedulesSheet({
  open,
  onOpenChange,
  groupId,
  members,
  onChanged,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  groupId: string
  groupName: string
  members: BotGroupMember[]
  onChanged?: () => void
}) {
  const [viewMode, setViewMode] = React.useState<"list" | "create" | "edit">(
    "list"
  )
  const inlineFormId = React.useId()

  const state = useTargetSchedulesState({
    targetKind: "botgroup",
    targetId: groupId,
    enabled: open && Boolean(groupId),
    onChanged,
  })
  const resetScheduleForm = state.resetForm

  // 每次重新打开或切换协作群时重置回列表视图，避免残留上次未提交表单
  React.useEffect(() => {
    if (!open || groupId) {
      setViewMode("list")
      resetScheduleForm()
    }
  }, [groupId, open, resetScheduleForm])

  function enterCreate() {
    state.resetForm()
    setViewMode("create")
  }

  function enterEdit(item: ScheduleItem) {
    state.openEdit(item)
    setViewMode("edit")
  }

  function closeForm() {
    state.resetForm()
    setViewMode("list")
  }

  async function handleInlineSubmit(e: React.FormEvent) {
    e.preventDefault()
    const ok = state.editingSchedule
      ? await state.submitUpdate()
      : await state.submitCreate()
    if (ok) {
      setViewMode("list")
    }
  }

  const showHeaderCreate =
    !state.loading && !state.loadError && state.schedules.length > 0

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="h-[52px] min-h-[52px] shrink-0 flex-row items-center justify-between gap-2 px-5 py-0 pr-14">
          {viewMode === "list" ? (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <SheetTitle className="truncate">定时任务</SheetTitle>
                {!state.loading && !state.loadError && (
                  <MetaText className="shrink-0 tabular-nums">
                    {formatSummaryLabel(state)}
                  </MetaText>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => void state.load()}
                  title="刷新定时任务"
                  aria-label="刷新定时任务"
                >
                  <RefreshCwIcon className="size-3.5" />
                </Button>
                {showHeaderCreate && (
                  <Button type="button" size="xs" onClick={enterCreate}>
                    <PlusIcon className="size-3.5" />
                    新建定时任务
                  </Button>
                )}
              </div>
            </>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                onClick={closeForm}
                title="返回"
                aria-label="返回"
              >
                <ArrowLeftIcon className="size-3.5" />
              </Button>
              <SheetTitle className="truncate">
                {viewMode === "edit" ? "编辑定时任务" : "新建定时任务"}
              </SheetTitle>
            </div>
          )}
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {viewMode === "list" ? (
            <ScheduleListBody
              state={state}
              onCreate={enterCreate}
              onEdit={enterEdit}
              emptyDescription={EMPTY_SCHEDULES_DESCRIPTION}
            />
          ) : (
            <form id={inlineFormId} onSubmit={handleInlineSubmit}>
              <ScheduleFormFields
                targetKind="botgroup"
                groupMembers={members}
                state={state}
              />
            </form>
          )}
        </div>

        {viewMode !== "list" && (
          <SheetFooter className="shrink-0 flex-row justify-end gap-2 px-5 py-3.5">
            <Button type="button" variant="ghost" onClick={closeForm}>
              取消
            </Button>
            <Button type="submit" form={inlineFormId} disabled={state.saving}>
              {state.saving && <Spinner data-icon="inline-start" />}
              {viewMode === "edit" ? "保存修改" : "创建并生效"}
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}
