import { CompactFilter } from "@/components/ui/compact-filter"
import { useI18n } from "@/lib/i18n"
import * as React from "react"
import { KanbanIcon, WorkflowIcon } from "lucide-react"

import { useBoardTools } from "./task-board-agents"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"

import { Skeleton } from "@/components/ui/skeleton"
import {
  InitialLoadErrorCard,
  StaleCacheBanner,
} from "@/components/ui/stale-cache-banner"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { type TaskBoardRange } from "@/lib/gateway-api"
import {
  matchesBoardTask,
  TASK_BOARD_FLOW_GPU_LOAD_SHEDDING_THRESHOLD,
  readTaskBoardRange,
  readTaskBoardViewMode,
  splitBoardColumns,
  writeTaskBoardRange,
  writeTaskBoardViewMode,
  type TaskBoardViewMode,
} from "@/lib/task-board-model"
import { cn } from "@/lib/utils"
import {
  SettleInterruptedBanner,
  SettleInterruptedDialog,
} from "./settle-interrupted-dialog"
import { BoardActions, TaskBoardMiniCard } from "./task-board-cards"
import { TaskBoardFlowView } from "./task-board-flow"
import {
  IgnoredTasksPopover,
  TaskBoardDetailPopover,
  type TaskBoardPopoverTarget,
} from "./task-board-popover"
import { useSettleInterrupted } from "./use-settle-interrupted"
import { useTaskBoardData } from "./use-task-board-data"

type MobileColKey = "unclaimed" | "attention" | "running" | "done"

const MAX_INLINE_GROUPS = 4

/** 工作区主入口：shadcn base-nova 四列任务看板 + 需求维度横向流向图。 */
export function TaskBoardView({
  active = true,
  initialGroupId,
  onConsumeInitialGroupId,
  onJumpToGroupMessage,
  onBadgeSync,
}: {
  active?: boolean
  initialGroupId?: string | null
  onConsumeInitialGroupId?: () => void
  onJumpToGroupMessage: (groupId: string, seq: number, fallbackSeq?: number) => void
  onBadgeSync?: () => void
}) {
  const [selectedGroupId, setSelectedGroupId] = React.useState<string>(
    initialGroupId ?? ""
  )
  const [range, setRange] = React.useState<TaskBoardRange>(() =>
    initialGroupId === "" ? "open" : readTaskBoardRange()
  )
  const [viewMode, setViewMode] = React.useState<TaskBoardViewMode>(() =>
    readTaskBoardViewMode()
  )
  const [limitPerColumn, setLimitPerColumn] = React.useState(20)
  const [selectedCol, setMobileCol] = React.useState<MobileColKey | null>(null)
  const { t } = useI18n()
  const [drillTarget, setDrillTarget] =
    React.useState<TaskBoardPopoverTarget | null>(null)
  const [settleDialogOpen, setSettleDialogOpen] = React.useState(false)

  React.useEffect(() => {
    if (initialGroupId === undefined || initialGroupId === null) return
    setSelectedGroupId(initialGroupId)
    if (initialGroupId === "") {
      setRange("open")
      setLimitPerColumn(20)
      setDrillTarget(null)
      setMobileCol(null)
    }
    onConsumeInitialGroupId?.()
  }, [initialGroupId, onConsumeInitialGroupId])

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
    active,
    groupId: selectedGroupId || undefined,
    range,
    includeIgnored: range !== "open",
    limitPerColumn,
    onBadgeSync,
  })

  const tasks = React.useMemo(() => data?.tasks ?? [], [data?.tasks])
  const root = React.useRef<HTMLDivElement>(null)
  const tools = useBoardTools(
    root,
    active,
    data?.activeMembers ?? [],
    tasks,
    Boolean(data?.hasMoreByColumn?.running)
  )
  const { query, focus } = tools
  const filtering = Boolean(query.trim() || focus)
  const visible = React.useMemo(
    () =>
      filtering
        ? tasks.filter((task) => matchesBoardTask(task, query, focus))
        : tasks,
    [filtering, tasks, query, focus]
  )
  const columns = React.useMemo(() => splitBoardColumns(visible), [visible])
  const ignored = React.useMemo(
    () => tasks.filter((task) => task.effectiveStatus === "ignored"),
    [tasks]
  )
  const mobileCol =
    selectedCol ??
    (["attention", "running", "unclaimed", "done"] as const).find(
      (k) => columns[k].length
    ) ??
    "attention"
  React.useEffect(
    () => setMobileCol(null),
    [query, focus, range, selectedGroupId]
  )
  const more =
    limitPerColumn < 100 &&
    Object.values(data?.hasMoreByColumn ?? {}).some(Boolean)
  const groups = React.useMemo(() => data?.groups ?? [], [data?.groups])
  const settleGroupIds = React.useMemo(
    () => (selectedGroupId ? [selectedGroupId] : groups.map((g) => g.groupId)),
    [selectedGroupId, groups]
  )
  const settleGroupNames = React.useMemo(
    () => new Map(groups.map((g) => [g.groupId, g.name])),
    [groups]
  )
  const settle = useSettleInterrupted({
    active,
    groupIds: settleGroupIds,
    boardTasks: tasks,
    groupNames: settleGroupNames,
    onAfterSettle: async () => {
      await refresh(true, true)
      onBadgeSync?.()
    },
  })
  const summary = data?.summary ?? {
    todayTotal: 0,
    todayDone: 0,
    attentionCount: 0,
    runningCount: 0,
    doneCount: 0,
    ignoredCount: 0,
  }
  const progressRatio =
    summary.todayTotal > 0
      ? Math.min(
          100,
          Math.round((summary.todayDone / summary.todayTotal) * 100)
        )
      : 0

  const handleRangeChange = (next: TaskBoardRange) => {
    setRange(next)
    setLimitPerColumn(20)
    writeTaskBoardRange(next)
  }

  const handleViewModeChange = (next: TaskBoardViewMode) => {
    setViewMode(next)
    setDrillTarget(null)
    writeTaskBoardViewMode(next)
  }

  const selectedTaskId =
    drillTarget?.kind === "task" ? drillTarget.task.id : undefined

  const renderColumn = (
    key: MobileColKey,
    title: string,
    dotClass: string,
    items: typeof columns.attention
  ) => (
    <section key={key} className="tb-well" data-current={mobileCol === key}>
      <h2 className="flex items-center gap-2 px-1 py-1 text-[13px] font-semibold">
        <span className={cn("size-2 rounded-full", dotClass)} />
        {t(title)}
        <span className="ml-auto font-mono text-xs">{items.length}</span>
      </h2>
      {key === "attention" && (
        <SettleInterruptedBanner
          count={settle.eligibleEntries.length}
          onOpen={() => setSettleDialogOpen(true)}
        />
      )}

      {items.length === 0 ? (
        <div className="flex flex-1 items-center justify-center py-10 text-xs text-muted-foreground">
          {t("暂无记录")}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {items.map((task) => {
            const candidate = settle.getCandidateForTask(task)
            const isSettling = Boolean(
              candidate && settle.settlingTaskIds.has(candidate.taskId)
            )
            return (
              <TaskBoardMiniCard
                resume={resume}
                key={task.id}
                task={task}
                hideGroupBadge={Boolean(selectedGroupId)}
                lowPowerFlow={
                  columns.running.length >=
                  TASK_BOARD_FLOW_GPU_LOAD_SHEDDING_THRESHOLD
                }
                selected={selectedTaskId === task.id}
                busy={busyTaskId === task.id || isSettling}
                canManualSettle={Boolean(candidate)}
                onSelect={(anchorEl, item) =>
                  setDrillTarget({ kind: "task", anchorEl, task: item })
                }
                onQuickMarkDone={(item) => void mutateTask(item, "mark_done")}
                onQuickSettle={(item) => void settle.settleSingle(item)}
                onJumpToMessage={onJumpToGroupMessage}
              />
            )
          })}
        </div>
      )}
    </section>
  )

  const hasNonIgnoredTasks =
    columns.unclaimed.length > 0 ||
    columns.attention.length > 0 ||
    columns.running.length > 0 ||
    columns.done.length > 0

  return (
    <div ref={root} className="tb-root flex h-full min-h-0 min-w-0 flex-1">
      {loading && !data && tools.expanded ? (
        <Skeleton className="w-[220px] shrink-0" />
      ) : (
        tools.rail
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <h1 className="text-base leading-[1.35] font-semibold tracking-[-0.01em] text-foreground">
              任务看板
            </h1>
            <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
              {summary.todayTotal > 0 ? (
                <>
                  <span>
                    今日 {summary.todayDone}/{summary.todayTotal} 完成
                  </span>
                  <span className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-muted sm:inline-block">
                    <span
                      className="block h-full rounded-full bg-success"
                      style={{ width: `${progressRatio}%` }}
                    />
                  </span>
                </>
              ) : (
                <span>今日暂无任务</span>
              )}
            </div>
            {tools.controls}
          </div>

          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-3">
            {/* 四个群以内直接选择，更多群共用一个下拉入口 */}
            {groups.length > MAX_INLINE_GROUPS ? (
              <CompactFilter
                label={t("协作群")}
                className="w-52"
                value={selectedGroupId}
                options={[
                  { value: "", label: t("全部群") },
                  ...groups.map((g) => ({
                    value: g.groupId,
                    label:
                      g.name +
                      (g.attentionCount ? " (" + g.attentionCount + ")" : ""),
                  })),
                ]}
                onChange={setSelectedGroupId}
              />
            ) : (
              (groups.length > 0 || selectedGroupId) && (
                <div
                  role="group"
                  aria-label="协作群"
                  className="flex max-w-full min-w-0 flex-wrap items-center gap-1"
                >
                  <span className="shrink-0 px-1 text-xs text-muted-foreground">
                    协作群
                  </span>
                  <button
                    type="button"
                    aria-pressed={!selectedGroupId}
                    onClick={() => setSelectedGroupId("")}
                    className={cn(
                      "h-7 shrink-0 rounded-md px-2 text-xs transition-colors",
                      !selectedGroupId
                        ? "bg-secondary font-medium text-foreground"
                        : "bg-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                    )}
                  >
                    全部群
                  </button>
                  {groups.map((g) => {
                    const selected = selectedGroupId === g.groupId
                    return (
                      <button
                        key={g.groupId}
                        aria-pressed={selected}
                        type="button"
                        onClick={() =>
                          setSelectedGroupId((prev) =>
                            prev === g.groupId ? "" : g.groupId
                          )
                        }
                        className={cn(
                          "inline-flex h-7 max-w-[136px] shrink-0 items-center gap-1.5 rounded-md px-2 text-xs transition-colors",
                          selected
                            ? "bg-secondary font-medium text-foreground"
                            : "bg-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                        )}
                      >
                        <span data-i18n-ignore="true" className="truncate">
                          {g.name}
                        </span>
                        {g.attentionCount > 0 && !selected && (
                          <span className="size-1.5 shrink-0 rounded-full bg-warning" />
                        )}
                      </button>
                    )
                  })}
                </div>
              )
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="px-1 text-xs text-muted-foreground">
                状态与时间
              </span>
              <SegmentedControl
                aria-label="状态与时间"
                value={range}
                onValueChange={handleRangeChange}
                options={[
                  { value: "today", label: "今日" },
                  { value: "7d", label: "近 7 天" },
                  { value: "open", label: "未闭环" },
                ]}
              />
            </div>

            {/* 看板 / 流向双视图切换 */}
            <SegmentedControl
              aria-label="视图切换"
              value={viewMode}
              onValueChange={handleViewModeChange}
              options={[
                {
                  value: "board",
                  label: "看板",
                  icon: <KanbanIcon className="size-3.5 shrink-0" />,
                },
                {
                  value: "flow",
                  label: "流向",
                  icon: <WorkflowIcon className="size-3.5 shrink-0" />,
                },
              ]}
            />

            <IgnoredTasksPopover
              tasks={ignored}
              onRestore={(task) => mutateTask(task, "restore")}
              onJumpToMessage={onJumpToGroupMessage}
            />
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-3 p-2">
            {errorText && data && (
              <StaleCacheBanner
                error={errorText}
                retrying={loading}
                onRetry={() => void refresh(false)}
              />
            )}

            {loading && !data ? (
              <div className={viewMode === "board" ? "tb-grid" : "tb-loading"}>
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className={viewMode === "board" ? "tb-well" : "tb-lane"}
                    data-current={i === 0}
                  >
                    <Skeleton className="h-6 w-1/3" />
                    <Skeleton className="h-16 w-full" />
                    <Skeleton className="h-12 w-full" />
                  </div>
                ))}
              </div>
            ) : errorText && !data ? (
              <InitialLoadErrorCard
                error={errorText}
                retrying={loading}
                onRetry={() => void refresh(false)}
              />
            ) : !hasNonIgnoredTasks ? (
              <Empty className="my-10 border-0">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <KanbanIcon />
                  </EmptyMedia>
                  <EmptyTitle>
                    {t(
                      filtering
                        ? "未找到匹配筛选条件的任务"
                        : selectedGroupId
                          ? "当前群暂无协作任务"
                          : range === "open"
                            ? "所有协作任务均已闭环"
                            : range === "today"
                              ? "今日暂无协作任务"
                              : "近 7 天暂无协作任务"
                    )}
                  </EmptyTitle>
                </EmptyHeader>
                {(filtering || selectedGroupId || range !== "7d") && (
                  <EmptyContent>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        filtering
                          ? tools.clear()
                          : selectedGroupId
                            ? setSelectedGroupId("")
                            : handleRangeChange("7d")
                      }
                    >
                      {t(
                        filtering
                          ? "清除搜索与聚焦"
                          : selectedGroupId
                            ? "查看全部群"
                            : "查看近 7 天"
                      )}
                    </Button>
                  </EmptyContent>
                )}
              </Empty>
            ) : viewMode === "flow" ? (
              <>
                <SettleInterruptedBanner
                  count={settle.eligibleEntries.length}
                  onOpen={() => setSettleDialogOpen(true)}
                />
                <TaskBoardFlowView
                  renderActions={(task) => {
                    const candidate = settle.getCandidateForTask(task)
                    return (
                      <BoardActions
                        resume={resume}
                        task={task}
                        busy={
                          busyTaskId === task.id ||
                          Boolean(
                            candidate &&
                            settle.settlingTaskIds.has(candidate.taskId)
                          )
                        }
                        canManualSettle={Boolean(candidate)}
                        onQuickMarkDone={(item) =>
                          void mutateTask(item, "mark_done")
                        }
                        onQuickSettle={(item) => void settle.settleSingle(item)}
                        onJumpToMessage={onJumpToGroupMessage}
                      />
                    )
                  }}
                  tasks={visible}
                  mergeGroups={data?.mergeGroups ?? []}
                  focusedBotId={focus}
                  hideGroupBadge={Boolean(selectedGroupId)}
                  onSelectTarget={(nextTarget) => setDrillTarget(nextTarget)}
                />
              </>
            ) : (
              <>
                {/* 375px 窄屏列切签 */}
                <div className="tb-tabs">
                  {(
                    [
                      {
                        key: "attention",
                        label: "待处理",
                        count: columns.attention.length,
                      },
                      {
                        key: "running",
                        label: "进行中",
                        count: columns.running.length,
                      },
                      {
                        key: "unclaimed",
                        label: "待认领",
                        count: columns.unclaimed.length,
                      },
                      {
                        key: "done",
                        label: "已完成",
                        count: columns.done.length,
                      },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      aria-pressed={mobileCol === tab.key}
                      onClick={() => setMobileCol(tab.key)}
                      className={cn(
                        "inline-flex flex-1 items-center justify-center gap-1 rounded-md py-2 text-xs font-medium transition-colors",
                        mobileCol === tab.key
                          ? "border-border bg-secondary text-foreground"
                          : "border-border/70 bg-transparent text-muted-foreground hover:bg-muted/60"
                      )}
                    >
                      <span>{t(tab.label)}</span>
                      <span className="tabular-nums opacity-85">
                        {tab.count}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="tb-grid">
                  {renderColumn(
                    "unclaimed",
                    "待认领",
                    "bg-muted-foreground",
                    columns.unclaimed
                  )}
                  {renderColumn(
                    "running",
                    "进行中",
                    "bg-[var(--brand-dot)]",
                    columns.running
                  )}
                  {renderColumn(
                    "attention",
                    "待拍板与异常",
                    "bg-warning-foreground",
                    columns.attention
                  )}
                  {renderColumn(
                    "done",
                    "已完成",
                    "bg-success",
                    columns.done
                  )}
                </div>
              </>
            )}
            {more && (
              <Button
                variant="ghost"
                size="sm"
                disabled={loading}
                onClick={() => setLimitPerColumn((n) => Math.min(100, n + 20))}
              >
                {filtering && t("仅检索当前已加载任务") + " · "}
                {t("加载更多")}
              </Button>
            )}
          </div>
        </div>
      </div>

      <TaskBoardDetailPopover
        resume={resume}
        target={drillTarget}
        allTasks={tasks}
        hideGroupBadge={Boolean(selectedGroupId)}
        busyTaskId={busyTaskId}
        canManualSettleTask={(task) =>
          Boolean(settle.getCandidateForTask(task))
        }
        onOpenChange={(open) => {
          if (!open) setDrillTarget(null)
        }}
        onMutateTask={mutateTask}
        onSettleTask={settle.settleSingle}
        onMergeTasks={mergeTasks}
        onUnmerge={unmerge}
        onJumpToMessage={onJumpToGroupMessage}
      />

      <SettleInterruptedDialog
        open={settleDialogOpen}
        entries={settle.eligibleEntries}
        protectedCount={settle.protectedCount}
        showGroupName={!selectedGroupId}
        onOpenChange={setSettleDialogOpen}
        onConfirm={settle.settleBatch}
      />
    </div>
  )
}
