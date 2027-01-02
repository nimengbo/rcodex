import { ResumeButton } from "./task-board-cards"
import type { ResumeState } from "./use-task-resume"
import { CallbackActions } from "@/components/botgroup-callback-dialog"
import * as React from "react"
import {
  ArchiveXIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CornerUpLeftIcon,
  EyeOffIcon,
  GitMergeIcon,
  RotateCcwIcon,
  SplitIcon,
} from "lucide-react"

import { BotAvatar } from "@/components/bot-avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { useI18n } from "@/lib/i18n"
import {
  type BoardTaskStep,
  type BotGroupBoardMergeGroup,
  type BotGroupBoardTask,
  type TaskBoardMutateAction,
} from "@/lib/gateway-api"
import {
  boardSteps,
  formatShortBotLabel,
  formatTaskBoardRelativeTime,
  formatTaskBoardStepDuration,
  getAttentionReasonLabel,
  getMergeablePrimaryTargets,
  getTaskLastExecutedAt,
  hasTaskLaterProgress,
  resolveStepJump,
  resolveTaskPrimaryJump,
} from "@/lib/task-board-model"

export type TaskBoardPopoverTarget =
  | {
      kind: "task"
      anchorEl: HTMLElement | null
      task: BotGroupBoardTask
    }
  | {
      kind: "step"
      anchorEl: HTMLElement | null
      task: BotGroupBoardTask
      step: BoardTaskStep
    }
  | {
      kind: "merge"
      anchorEl: HTMLElement | null
      mergeGroup: BotGroupBoardMergeGroup
      allTasks: BotGroupBoardTask[]
    }

function ResumeAlert({ message, children }: React.PropsWithChildren<{ message: string }>) {
  return (
    <div role="alert" className="flex w-full flex-wrap items-center justify-between gap-1 rounded-[10px] bg-destructive-soft px-2.5 py-2 text-xs text-destructive-foreground">
      {message}
      {children}
    </div>
  )
}

function getStatusBadgeProps(task: BotGroupBoardTask): {
  label: string
  variant: "warning" | "danger" | "info" | "success" | "default"
} {
  if (task.effectiveStatus === "attention") {
    return {
      label: getAttentionReasonLabel(task.attentionReason),
      variant: task.attentionReason === "error_interrupted" ? "danger" : "warning",
    }
  }
  if (task.effectiveStatus === "running") {
    return { label: "进行中", variant: "info" }
  }
  if (task.effectiveStatus === "done") {
    return { label: "已完成", variant: "success" }
  }
  return { label: "已忽略", variant: "default" }
}

function getStepStateLabel(state: BoardTaskStep["state"]): {
  label: string
  variant: "info" | "success" | "warning" | "danger" | "default"
} {
  switch (state) {
    case "running":
      return { label: "执行中", variant: "info" }
    case "done":
      return { label: "已完成", variant: "success" }
    case "waiting":
      return { label: "待拍板", variant: "warning" }
    case "error":
      return { label: "已中断", variant: "danger" }
    case "unclaimed":
      return { label: "无人认领", variant: "warning" }
    default:
      return { label: "排队中", variant: "default" }
  }
}

/** 看板/流向图共用非模态轻钻取浮窗（零暗幕遮罩，支持 1 键校准、合并分支与跨群直达原消息）。 */
export function TaskBoardDetailPopover({
  target,
  allTasks,
  hideGroupBadge = false,
  busyTaskId,
  resume,
  canManualSettleTask,
  onOpenChange,
  onMutateTask,
  onSettleTask,
  onMergeTasks,
  onUnmerge,
  onJumpToMessage,
}: {
  target: TaskBoardPopoverTarget | null
  allTasks: readonly BotGroupBoardTask[]
  hideGroupBadge?: boolean
  busyTaskId?: string | null
  resume?: ResumeState
  canManualSettleTask?: (task: BotGroupBoardTask) => boolean
  onOpenChange: (open: boolean) => void
  onMutateTask: (task: BotGroupBoardTask, action: TaskBoardMutateAction) => Promise<void>
  onSettleTask?: (task: BotGroupBoardTask) => Promise<boolean>
  onMergeTasks: (groupId: string, primaryTaskId: string, secondaryTaskId: string) => Promise<void>
  onUnmerge: (groupId: string, mergeId: string, taskId?: string) => Promise<void>
  onJumpToMessage: (groupId: string, seq: number, fallbackSeq?: number) => void
}) {
  const { t } = useI18n()
  const [mergePickerOpen, setMergePickerOpen] = React.useState(false)
  const [mergingTargetId, setMergingTargetId] = React.useState<string | null>(null)
  const [unmergingId, setUnmergingId] = React.useState<string | null>(null)
  const [confirmSettleOpen, setConfirmSettleOpen] = React.useState(false)
  const [settlingSingle, setSettlingSingle] = React.useState(false)

  React.useEffect(() => {
    setMergePickerOpen(false)
    setMergingTargetId(null)
    setUnmergingId(null)
    setConfirmSettleOpen(false)
    setSettlingSingle(false)
  }, [target])

  const taskId = target?.kind === "task" ? target.task.id : undefined
  const currentTask = target?.kind === "task"
    ? allTasks.find(item => item.id === taskId && item.groupId === target.task.groupId)
    : undefined
  const clearFailure = resume?.clear
  const running = currentTask?.effectiveStatus === "running"
  const lastFailure = taskId ? resume?.failures.get(taskId) : undefined
  const failure = running ? undefined : lastFailure
  React.useEffect(() => {
    if (!taskId) return
    clearFailure?.(taskId)
    return () => clearFailure?.(taskId)
  }, [taskId, clearFailure])
  React.useEffect(() => {
    if (taskId && running && lastFailure) clearFailure?.(taskId)
  }, [taskId, running, lastFailure, clearFailure])

  if (!target) return null

  return (
    <Popover open={Boolean(target)} modal={false} onOpenChange={onOpenChange}>
      <PopoverContent
        anchor={target.anchorEl ?? undefined}
        side="bottom"
        align="start"
        sideOffset={8}
        showBackdrop={false}
        onClick={(e) => e.stopPropagation()}
        className="w-[min(340px,calc(100vw-24px))] gap-2.5 rounded-[var(--radius-xl)] p-3 text-sm text-popover-foreground"
      >
        {target.kind === "task" && (() => {
          const task = currentTask
          // 刷新后的快照决定可用操作，刚失败的请求仍需向用户说明原因。
          if (!task || failure?.missing) {
            return failure
              ? <ResumeAlert message={failure.message} />
              : <span>任务已移出当前看板</span>
          }
          const resumable = task.canResume === true && !!resume
          const statusBadge = getStatusBadgeProps(task)
          const mergeCandidates = getMergeablePrimaryTargets(task, allTasks)
          const busy = resume?.busy.has(task.id) || busyTaskId === task.id || mergingTargetId !== null || settlingSingle
          const settleEligible = Boolean(onSettleTask && canManualSettleTask?.(task))
          const relaySteps = boardSteps(task).slice(0, 6)
          const relTime = formatTaskBoardRelativeTime(getTaskLastExecutedAt(task))
          const hasLaterProgress = hasTaskLaterProgress(task)
          const primaryJump = resolveTaskPrimaryJump(task)
          const primaryJumpLabel = primaryJump.kind === "latest" ? "跳至最新进度" : "跳至原需求"

          return (
            <>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant={statusBadge.variant} className="h-5 px-2 text-[11px]">
                    {statusBadge.label}
                  </Badge>
                  {!hideGroupBadge && (
                    <Badge variant="default" className="h-5 max-w-[116px] px-2 text-[11px] font-normal">
                      <span data-i18n-ignore="true" title={task.groupName} className="truncate">
                        {task.groupName}
                      </span>
                    </Badge>
                  )}
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  {hasLaterProgress && !failure?.missing && (
                    <button
                      type="button"
                      title={t("回看原需求")}
                      aria-label={`${t("回看原需求")} #${task.rootSeq}`}
                      onClick={() => {
                        onJumpToMessage(task.groupId, task.rootSeq)
                        onOpenChange(false)
                      }}
                      className="relative inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums transition-[color,background-color,transform] duration-[var(--rc-motion-micro)] ease-[var(--rc-ease-out)] motion-reduce:transition-none after:absolute after:-inset-x-0.5 after:-inset-y-1.5 after:content-[''] hover:bg-foreground/[0.06] hover:text-foreground dark:hover:bg-white/[0.07] active:scale-[0.975] motion-reduce:active:scale-100 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      <CornerUpLeftIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                      <span>原需求</span>
                      <span data-i18n-ignore="true" className="font-mono">#{task.rootSeq}</span>
                    </button>
                  )}
                  <span className="text-[11px] text-muted-foreground tabular-nums">{relTime}</span>
                </div>
              </div>

              <p
                data-i18n-ignore="true"
                className="text-sm font-medium leading-snug text-foreground"
              >
                {task.fullTitle || task.title}
              </p>

              {task.attentionReason === "partial_cancelled" && (
                <div className="rounded-lg bg-warning-soft px-2.5 py-1.5 text-[11.5px] text-warning-foreground">
                  部分分支已取消，请核对后再结案；仅标记看板完成不会清除未决记录
                </div>
              )}

              {relaySteps.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                  {relaySteps.map((step, idx) => (
                    <React.Fragment key={step.id}>
                      {idx > 0 && <ArrowRightIcon className="size-3 shrink-0 opacity-50" />}
                      <span
                        data-i18n-ignore="true"
                        title={step.name || step.roleLabel}
                        className="rounded bg-[var(--surface-well)] px-1.5 py-0.5 text-foreground/85"
                      >
                        {formatShortBotLabel(step.name || step.roleLabel)}
                      </span>
                    </React.Fragment>
                  ))}
                </div>
              )}

              {task.dispatchedFrom && <CallbackActions task={task} />}
              {(task.summary || task.artifact) && (
                <div className="flex flex-col gap-1.5 rounded-[var(--radius-lg)] bg-[var(--surface-well)] px-2.5 py-2 text-xs">
                  {task.summary && (
                    <p data-i18n-ignore="true" className="leading-relaxed text-foreground/90">
                      {task.summary}
                    </p>
                  )}
                  {task.artifact && (
                    <span
                      data-i18n-ignore="true"
                      className="inline-flex w-fit rounded bg-background/90 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                    >
                      {task.artifact}
                    </span>
                  )}
                </div>
              )}

              {mergePickerOpen && mergeCandidates.length > 0 && (
                <div className="flex flex-col gap-1 rounded-[var(--radius-lg)] bg-[var(--surface-well)] p-2 shadow-[var(--rc-elev-well)]">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    选择要并入的主线需求
                  </span>
                  <div className="flex max-h-36 flex-col gap-1 overflow-y-auto">
                    {mergeCandidates.map((cand) => (
                      <button
                        key={cand.id}
                        type="button"
                        disabled={busy || resume?.busy.has(cand.id)}
                        onClick={() => {
                          setMergingTargetId(cand.id)
                          void onMergeTasks(task.groupId, cand.id, task.id)
                            .then(() => onOpenChange(false))
                            .finally(() => setMergingTargetId(null))
                        }}
                        className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-background disabled:opacity-60"
                      >
                        <span data-i18n-ignore="true" className="min-w-0 flex-1 truncate text-foreground">
                          {cand.title}
                        </span>
                        {mergingTargetId === cand.id ? (
                          <Spinner className="size-3.5 shrink-0" />
                        ) : (
                          <GitMergeIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div aria-hidden="true" className="h-1" />

              {confirmSettleOpen && settleEligible && onSettleTask ? (
                <div className="flex flex-col gap-2 rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning-foreground">
                  <span>核对并同步台账结案（带版本校验），原群聊天记录保持不变</span>
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={settlingSingle}
                      onClick={() => setConfirmSettleOpen(false)}
                    >
                      取消
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="default"
                      disabled={settlingSingle}
                      onClick={() => {
                        setSettlingSingle(true)
                        void onSettleTask(task)
                          .then((ok) => {
                            if (ok) onOpenChange(false)
                            else setConfirmSettleOpen(false)
                          })
                          .finally(() => setSettlingSingle(false))
                      }}
                    >
                      {settlingSingle && <Spinner data-icon="inline-start" className="size-3" />}
                      <span>确认结案</span>
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  {failure && (
                    <ResumeAlert message={failure.message}>
                      <Button size="xs" variant="ghost" onClick={() => {
                        onJumpToMessage(task.groupId, primaryJump.seq, primaryJump.fallbackSeq)
                        onOpenChange(false)
                      }}>打开会话 ↗</Button>
                    </ResumeAlert>
                  )}
                  {resumable && (
                    <div className="flex w-full flex-wrap items-center gap-2">
                      <ResumeButton task={task} resume={resume} busy={busy} jump={onJumpToMessage} detail />
                      {!failure && <Button size="md" className="max-[400px]:h-7" variant="secondary" onClick={() => {
                        onJumpToMessage(task.groupId, primaryJump.seq, primaryJump.fallbackSeq)
                        onOpenChange(false)
                      }}>查看会话 <ArrowUpRightIcon className="size-3" /></Button>}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-1">
                    {settleEligible && (
                      <Button
                        type="button"
                        size="xs"
                        variant={resumable ? "ghost" : "secondary"}
                        disabled={busy}
                        title="同步后台台账并校验版本状态"
                        onClick={() => setConfirmSettleOpen(true)}
                      >
                        <ArchiveXIcon data-icon="inline-start" className="size-3" />
                        核对并结案
                      </Button>
                    )}
                    {task.effectiveStatus !== "done" &&
                      task.effectiveStatus !== "ignored" && (
                        <Button
                          type="button"
                          size="xs"
                          variant={resumable || settleEligible ? "ghost" : "default"}
                          disabled={busy}
                          title="仅整理看板视图，不清除后台台账与未决审批"
                          onClick={() => {
                            void onMutateTask(task, "mark_done").then(() => onOpenChange(false))
                          }}
                        >
                          {busyTaskId === task.id ? (
                            <Spinner className="size-3" />
                          ) : (
                            <CheckIcon data-icon="inline-start" className="size-3" />
                          )}
                          <span>仅标看板完成</span>
                        </Button>
                      )}
                    {task.effectiveStatus === "done" && (
                      <Button
                        type="button"
                        size="xs"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          void onMutateTask(task, "reopen").then(() => onOpenChange(false))
                        }}
                      >
                        <RotateCcwIcon data-icon="inline-start" className="size-3" />
                        重新打开
                      </Button>
                    )}
                    {task.effectiveStatus !== "ignored" && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          void onMutateTask(task, "ignore").then(() => onOpenChange(false))
                        }}
                      >
                        <EyeOffIcon data-icon="inline-start" className="size-3" />
                        忽略
                      </Button>
                    )}
                    {mergeCandidates.length > 0 && (
                      <Button
                        type="button"
                        size="xs"
                        variant={mergePickerOpen ? "secondary" : "ghost"}
                        disabled={busy}
                        onClick={() => setMergePickerOpen((prev) => !prev)}
                      >
                        <GitMergeIcon data-icon="inline-start" className="size-3" />
                        合并
                      </Button>
                    )}
                  </div>

                  {!resumable && !failure && <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      onJumpToMessage(task.groupId, primaryJump.seq, primaryJump.fallbackSeq)
                      onOpenChange(false)
                    }}
                  >
                    {primaryJumpLabel}
                    <ArrowUpRightIcon data-icon="inline-end" className="size-3" />
                  </Button>}
                </div>
              )}
            </>
          )
        })()}

        {target.kind === "step" && (() => {
          const task = allTasks.find(item => item.id === target.task.id)
          const step = task?.steps.find(item => item.id === target.step.id)
          if (!task || !step) return <span>该步骤已移出当前看板</span>
          const stateMeta = getStepStateLabel(step.state)
          const duration = formatTaskBoardStepDuration(step.durationMs)
          const stepJump = resolveStepJump(task, step)
          const stepJumpLabel =
            stepJump.kind === "step"
              ? "跳至该步发言"
              : stepJump.kind === "latest"
                ? "跳至最新进度"
                : "跳至原需求"
          return (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <BotAvatar
                    avatar={step.avatar}
                    seed={step.botId || step.name}
                    size="md"
                    preferStatic
                  />
                  <span data-i18n-ignore="true" className="truncate font-medium text-foreground">
                    {step.name}
                  </span>
                  {step.roleLabel && (
                    <Badge variant="default" className="h-4.5 px-1.5 text-[10px]">
                      <span data-i18n-ignore="true">{step.roleLabel}</span>
                    </Badge>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {duration && (
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      {duration}
                    </span>
                  )}
                  <Badge variant={stateMeta.variant} className="h-5 px-1.5 text-[11px]">
                    {stateMeta.label}
                  </Badge>
                </div>
              </div>

              <div className="rounded-[var(--radius-lg)] bg-[var(--surface-well)] px-2.5 py-2 text-xs">
                <p data-i18n-ignore="true" className="leading-relaxed text-foreground/90">
                  {step.summary || task.title}
                </p>
                {step.artifact && (
                  <span
                    data-i18n-ignore="true"
                    className="mt-1.5 inline-flex rounded bg-background/90 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                  >
                    {step.artifact}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    onJumpToMessage(task.groupId, stepJump.seq, stepJump.fallbackSeq)
                    onOpenChange(false)
                  }}
                >
                  {stepJumpLabel}
                  <ArrowUpRightIcon data-icon="inline-end" className="size-3" />
                </Button>
              </div>
            </>
          )
        })()}

        {target.kind === "merge" && (() => {
          const { mergeGroup } = target
          const mergedList = allTasks.filter(task => task.mergeGroupId === mergeGroup.id)
          const busy = unmergingId !== null || mergedList.some(task => resume?.busy.has(task.id))
          return (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <GitMergeIcon className="size-4 text-primary" />
                  <span data-i18n-ignore={mergeGroup.label ? "true" : undefined}>
                    {mergeGroup.label || "合并推进"}
                  </span>
                </div>
                <Badge variant="default" className="h-5 px-2 text-[11px] tabular-nums">
                  {mergedList.length} 条分支
                </Badge>
              </div>

              {mergeGroup.summary && (
                <p data-i18n-ignore="true" className="text-xs text-muted-foreground">
                  {mergeGroup.summary}
                </p>
              )}

              <div className="flex flex-col gap-1.5">
                {mergedList.map((branchTask) => {
                  const isPrimary = branchTask.id === mergeGroup.primaryTaskId
                  const branchJump = resolveTaskPrimaryJump(branchTask)
                  const branchJumpLabel = t(
                    branchJump.kind === "latest" ? "跳至最新进度" : "跳至原需求"
                  )
                  return (
                    <div
                      key={branchTask.id}
                      className="flex items-center justify-between gap-2 rounded-[var(--radius-lg)] bg-[var(--surface-well)] px-2.5 py-1.5 text-xs"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        {isPrimary && (
                          <Badge variant="info" className="h-4 shrink-0 px-1 text-[10px]">
                            主线
                          </Badge>
                        )}
                        <span data-i18n-ignore="true" className="truncate font-medium text-foreground">
                          {branchTask.title}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          aria-label={branchJumpLabel}
                          title={branchJumpLabel}
                          onClick={() => {
                            onJumpToMessage(
                              branchTask.groupId,
                              branchJump.seq,
                              branchJump.fallbackSeq
                            )
                            onOpenChange(false)
                          }}
                          className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                        >
                          <ArrowUpRightIcon className="size-3.5" />
                        </button>
                        {!isPrimary && (
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => {
                              setUnmergingId(branchTask.id)
                              void onUnmerge(mergeGroup.groupId, mergeGroup.id, branchTask.id)
                                .then(() => onOpenChange(false))
                                .finally(() => setUnmergingId(null))
                            }}
                          >
                            {unmergingId === branchTask.id ? <Spinner className="size-3" /> : "拆出"}
                          </Button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>

              <div className="flex items-center justify-end">
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setUnmergingId("all")
                    void onUnmerge(mergeGroup.groupId, mergeGroup.id)
                      .then(() => onOpenChange(false))
                      .finally(() => setUnmergingId(null))
                  }}
                >
                  {unmergingId === "all" ? (
                    <Spinner className="size-3" />
                  ) : (
                    <SplitIcon data-icon="inline-start" className="size-3" />
                  )}
                  全部拆回
                </Button>
              </div>
            </>
          )
        })()}
      </PopoverContent>
    </Popover>
  )
}

/** 顶栏右上角「已忽略 N」非模态浮窗（不占第 4 列）。 */
export function IgnoredTasksPopover({
  tasks,
  onRestore,
  onJumpToMessage,
}: {
  tasks: readonly BotGroupBoardTask[]
  onRestore: (task: BotGroupBoardTask) => Promise<void>
  onJumpToMessage: (groupId: string, seq: number, fallbackSeq?: number) => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = React.useState(false)
  const [restoringId, setRestoringId] = React.useState<string | null>(null)

  if (tasks.length === 0) return null

  return (
    <Popover open={open} modal={false} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground tabular-nums"
          />
        }
      >
        <EyeOffIcon className="size-3.5" />
        <span>已忽略 {tasks.length}</span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        sideOffset={6}
        showBackdrop={false}
        className="w-[min(320px,calc(100vw-24px))] max-h-[320px] gap-2 overflow-y-auto rounded-[var(--radius-xl)] p-2.5"
      >
        <div className="flex flex-col gap-1.5">
          {tasks.map((task) => {
            const taskJump = resolveTaskPrimaryJump(task)
            const taskJumpLabel = t(
              taskJump.kind === "latest" ? "跳至最新进度" : "跳至原需求"
            )
            return (
              <div
                key={task.id}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-lg)] bg-[var(--surface-well)] px-2.5 py-2 text-xs"
              >
                <button
                  type="button"
                  title={taskJumpLabel}
                  onClick={() => {
                    onJumpToMessage(task.groupId, taskJump.seq, taskJump.fallbackSeq)
                    setOpen(false)
                  }}
                  className="min-w-0 flex-1 text-left"
                >
                  <p data-i18n-ignore="true" className="truncate font-medium text-foreground">
                    {task.title}
                  </p>
                  <span data-i18n-ignore="true" className="text-[11px] text-muted-foreground">
                    {task.groupName}
                  </span>
                </button>
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  disabled={restoringId === task.id}
                  onClick={() => {
                    setRestoringId(task.id)
                    void onRestore(task).finally(() => setRestoringId(null))
                  }}
                >
                  {restoringId === task.id ? <Spinner className="size-3" /> : "恢复追踪"}
                </Button>
              </div>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
