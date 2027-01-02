import * as React from "react"
import {
  ActivityIcon,
  AlertCircleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  KanbanIcon,
  XIcon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import {
  InitialLoadErrorCard,
  StaleCacheBanner,
} from "@/components/ui/stale-cache-banner"
import { TrailSegmented } from "@/components/ui/trail-segmented"
import { type TaskBoardRange } from "@/lib/gateway-api"
import {
  TASK_BOARD_FLOW_GPU_LOAD_SHEDDING_THRESHOLD,
  splitBoardColumns,
} from "@/lib/task-board-model"
import {
  SettleInterruptedBanner,
  SettleInterruptedDialog,
} from "./settle-interrupted-dialog"
import { TaskBoardMiniCard } from "./task-board-cards"
import {
  TaskBoardDetailPopover,
  type TaskBoardPopoverTarget,
} from "./task-board-popover"
import { useSettleInterrupted } from "./use-settle-interrupted"
import { useTaskBoardData } from "./use-task-board-data"

/** 协作群顶栏非模态轻抽屉（无全屏暗幕，复用同一任务卡与校准/合并逻辑，支持跳回本群原消息）。 */
export function TaskBoardGroupDrawer({
  open,
  groupId,
  refreshSignal = 0,
  onClose,
  onOpenGlobalBoard,
  onJumpToMessage,
  onBadgeSync,
}: {
  open: boolean
  groupId: string
  refreshSignal?: number
  onClose: () => void
  onOpenGlobalBoard?: (groupId: string) => void
  onJumpToMessage: (seq: number, fallbackSeq?: number) => void
  onBadgeSync?: () => void
}) {
  const [range, setRange] =
    React.useState<Exclude<TaskBoardRange, "open">>("today")
  const [collapsedSections, setCollapsedSections] = React.useState<Set<string>>(
    () => new Set()
  )
  const [drillTarget, setDrillTarget] =
    React.useState<TaskBoardPopoverTarget | null>(null)
  const [settleDialogOpen, setSettleDialogOpen] = React.useState(false)
  const openerRef = React.useRef<HTMLElement | null>(null)
  const prevOpenRef = React.useRef(false)

  React.useEffect(() => {
    if (open && !prevOpenRef.current) {
      const active = document.activeElement
      openerRef.current = active instanceof HTMLElement ? active : null
    } else if (!open && prevOpenRef.current) {
      const target = openerRef.current
      openerRef.current = null
      if (target && target.isConnected) {
        requestAnimationFrame(() => {
          const active = document.activeElement
          if (!active || active === document.body) {
            target.focus()
          }
        })
      }
    }
    prevOpenRef.current = open
  }, [open])

  const {
    data,
    loading,
    errorText,
    busyTaskId,
    resume,
    refresh,
    mutateTask,
    mergeTasks,
    unmerge,
  } = useTaskBoardData({
    onResumed: task => setDrillTarget(prev =>
      prev?.kind === "task" && prev.task.id === task.id ? null : prev
    ),
    refreshSignal,
    active: open && Boolean(groupId),
    groupId,
    range,
    includeIgnored: false,
    limitPerColumn: 30,
    onBadgeSync,
  })

  const tasks = React.useMemo(() => data?.tasks ?? [], [data?.tasks])
  const settleGroupIds = React.useMemo(
    () => (groupId ? [groupId] : []),
    [groupId]
  )
  const settle = useSettleInterrupted({
    active: open && Boolean(groupId),
    groupIds: settleGroupIds,
    boardTasks: tasks,
    onAfterSettle: async () => {
      await refresh(true, true)
      onBadgeSync?.()
    },
  })

  const { refreshActiveTasks } = settle
  React.useEffect(() => {
    if (!open || refreshSignal === 0) return
    const timer = window.setTimeout(() => void refreshActiveTasks(), 250)
    return () => window.clearTimeout(timer)
  }, [open, refreshSignal, refreshActiveTasks])

  React.useEffect(() => {
    if (!open) return
    const handleEsc = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector(
          '[data-slot="popover-content"],[role="dialog"]'
        ) &&
        !drillTarget &&
        !settleDialogOpen
      ) {
        onClose()
      }
    }
    window.addEventListener("keydown", handleEsc)
    return () => window.removeEventListener("keydown", handleEsc)
  }, [open, drillTarget, settleDialogOpen, onClose])

  if (!open) return null

  const columns = splitBoardColumns(tasks)
  const hasAny =
    columns.unclaimed.length > 0 ||
    columns.attention.length > 0 ||
    columns.running.length > 0 ||
    columns.done.length > 0

  const toggleSection = (key: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const sections = [
    {
      key: "attention",
      title: "待拍板与异常",
      items: columns.attention,
      icon: AlertCircleIcon,
      iconClass: "text-warning-foreground",
      highlightCount: true,
    },
    {
      key: "running",
      title: "进行中",
      items: columns.running,
      icon: ActivityIcon,
      iconClass: "text-[var(--brand-dot)]",
      highlightCount: false,
    },
    {
      key: "unclaimed",
      title: "待认领",
      items: columns.unclaimed,
      icon: ClockIcon,
      iconClass: "text-muted-foreground",
      highlightCount: false,
    },
    {
      key: "done",
      title: "已完成",
      items: columns.done,
      icon: CheckCircle2Icon,
      iconClass: "text-success-foreground",
      highlightCount: false,
    },
  ]

  const handleDrawerJump = (_targetGroupId: string, seq: number, fallbackSeq?: number) => {
    onJumpToMessage(seq, fallbackSeq)
    if (window.innerWidth < 1280) {
      onClose()
    }
  }

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-30 hidden bg-[var(--trail-drawer-scrim)] max-xl:block"
      />
      <aside
        aria-label="本群任务看板"
        className="tb-drawer flex h-full w-[min(380px,100vw)] shrink-0 flex-col border-l border-[var(--trail-drawer-hairline)] max-xl:fixed max-xl:inset-y-2 max-xl:right-2 max-xl:z-40 max-xl:h-auto max-xl:rounded-[18px] max-xl:border-0 max-xl:bg-[var(--trail-drawer-bg)] max-xl:shadow-[var(--trail-drawer-shadow)] max-md:inset-0 max-md:w-full max-md:rounded-none"
      >
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <KanbanIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate text-[15px] font-semibold tracking-tight text-foreground">
            任务看板
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <TrailSegmented
            aria-label="时间范围"
            size="xs"
            layoutId="tb-drawer-range"
            value={range}
            onValueChange={setRange}
            options={[
              { value: "today", label: "今日" },
              { value: "7d", label: "近 7 天" },
            ]}
          />

          {onOpenGlobalBoard && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => onOpenGlobalBoard(groupId)}
              aria-label="全局看板"
              title="打开全局任务看板"
            >
              <ArrowUpRightIcon className="size-3.5" />
            </Button>
          )}

          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-8 rounded-[10px] text-muted-foreground hover:text-foreground"
            onClick={onClose}
            aria-label="关闭任务看板"
          >
            <XIcon className="size-4" />
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-3 px-3 pt-2 pb-4">
          {errorText && data && (
            <StaleCacheBanner
              error={errorText}
              retrying={loading}
              onRetry={() => void refresh(false)}
            />
          )}

          {loading && !data ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-18 w-full rounded-xl" />
              <Skeleton className="h-18 w-full rounded-xl" />
            </div>
          ) : errorText && !data ? (
            <InitialLoadErrorCard
              error={errorText}
              retrying={loading}
              onRetry={() => void refresh(false)}
            />
          ) : !hasAny ? (
            <Empty className="my-8 border-0">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <KanbanIcon />
                </EmptyMedia>
                <EmptyTitle className="text-sm">暂无待关注任务</EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            sections.map((section) => {
              const collapsed = collapsedSections.has(section.key)
              const SectionIcon = section.icon
              const isEmpty = section.items.length === 0
              return (
                <div key={section.key} className="flex flex-col gap-2">
                  <button
                    type="button"
                    aria-expanded={!collapsed}
                    onClick={() => toggleSection(section.key)}
                    className={
                      isEmpty
                        ? "flex items-center gap-1.5 rounded-md px-1 py-1 text-left text-[13px] font-semibold text-foreground opacity-70 transition-colors hover:bg-muted/50 hover:opacity-100"
                        : "flex items-center gap-1.5 rounded-md px-1 py-1 text-left text-[13px] font-semibold text-foreground transition-colors hover:bg-muted/50"
                    }
                  >
                    <SectionIcon
                      className={`size-3.5 shrink-0 ${section.iconClass}`}
                    />
                    <span className="truncate">{section.title}</span>
                    {section.highlightCount && section.items.length > 0 ? (
                      <Badge
                        variant="warning"
                        className="ml-auto h-4.5 px-1.5 font-mono text-[11px] tabular-nums"
                      >
                        {section.items.length}
                      </Badge>
                    ) : (
                      <span className="ml-auto font-mono text-[12px] font-medium text-muted-foreground tabular-nums">
                        {section.items.length}
                      </span>
                    )}
                    {collapsed ? (
                      <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    ) : (
                      <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                  </button>
                  {!collapsed && (
                    <div className="flex flex-col gap-2.5">
                      {section.key === "attention" && (
                        <SettleInterruptedBanner
                          count={settle.eligibleEntries.length}
                          onOpen={() => setSettleDialogOpen(true)}
                        />
                      )}
                      {section.items.map((task) => {
                        const candidate = settle.getCandidateForTask(task)
                        const isSettling = Boolean(
                          candidate &&
                          settle.settlingTaskIds.has(candidate.taskId)
                        )
                        return (
                          <TaskBoardMiniCard
                            resume={resume}
                            key={task.id}
                            task={task}
                            lowPowerFlow={
                              columns.running.length >=
                              TASK_BOARD_FLOW_GPU_LOAD_SHEDDING_THRESHOLD
                            }
                            hideGroupBadge
                            selected={
                              drillTarget?.kind === "task" &&
                              drillTarget.task.id === task.id
                            }
                            busy={busyTaskId === task.id || isSettling}
                            canManualSettle={Boolean(candidate)}
                            onSelect={(anchorEl, item) =>
                              setDrillTarget({
                                kind: "task",
                                anchorEl,
                                task: item,
                              })
                            }
                            onQuickMarkDone={(item) =>
                              void mutateTask(item, "mark_done")
                            }
                            onQuickSettle={(item) =>
                              void settle.settleSingle(item)
                            }
                            onJumpToMessage={handleDrawerJump}
                          />
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </ScrollArea>

      <TaskBoardDetailPopover
        resume={resume}
        target={drillTarget}
        allTasks={tasks}
        hideGroupBadge
        busyTaskId={busyTaskId}
        canManualSettleTask={(task) =>
          Boolean(settle.getCandidateForTask(task))
        }
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDrillTarget(null)
        }}
        onMutateTask={mutateTask}
        onSettleTask={settle.settleSingle}
        onMergeTasks={mergeTasks}
        onUnmerge={unmerge}
        onJumpToMessage={handleDrawerJump}
      />

      <SettleInterruptedDialog
        open={settleDialogOpen}
        entries={settle.eligibleEntries}
        protectedCount={settle.protectedCount}
        showGroupName={false}
        onOpenChange={setSettleDialogOpen}
        onConfirm={settle.settleBatch}
      />
      </aside>
    </>
  )
}
