import * as React from "react"

import { toast } from "@/components/ui/toast"
import { useRequestEpoch } from "@/hooks/use-request-epoch"
import {
  gatewayApi,
  isAbortError,
  type BotGroupBoardTask,
  type BoardVersion,
  type TaskBoardMutateAction,
  type TaskBoardQueryResponse,
  type TaskBoardRange,
} from "@/lib/gateway-api"
import { BoardClock, formatTaskBoardError } from "@/lib/task-board-model"
import { useBoardSignals } from "./use-board-signals"
import { useTaskResume } from "./use-task-resume"

function getActionSuccessLabel(action: TaskBoardMutateAction): string {
  switch (action) {
    case "mark_done":
      return "已标为完成"
    case "reopen":
      return "已重新打开"
    case "ignore":
      return "已忽略该条消息"
    case "restore":
      return "已恢复追踪"
  }
}

function getUndoAction(
  prevOverride: { status: "done" | "ignored"; at: string } | null | undefined,
  performed: TaskBoardMutateAction
): TaskBoardMutateAction {
  if (prevOverride?.status === "done") return "mark_done"
  if (prevOverride?.status === "ignored") return "ignore"
  if (performed === "ignore") return "restore"
  return "reopen"
}

/** 看板数据源与 1 键校准/撤销/合并状态闭环（同时驱动工作区任务看板与单群轻抽屉）。 */
export function useTaskBoardData({
  active,
  groupId,
  range,
  includeIgnored = false,
  limitPerColumn = 20,
  onBadgeSync,
  refreshSignal,
  onResumed,
}: {
  active: boolean
  groupId?: string
  range: TaskBoardRange
  includeIgnored?: boolean
  limitPerColumn?: number
  onBadgeSync?: () => void
  refreshSignal?: number
  onResumed?: (task: BotGroupBoardTask) => void
}) {
  const [data, setData] = React.useState<TaskBoardQueryResponse | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [errorText, setErrorText] = React.useState<string | null>(null)
  const [busyTaskId, setBusyTaskId] = React.useState<string | null>(null)
  const fetchEpoch = useRequestEpoch()
  const clock = React.useRef(new BoardClock())
  const pending = React.useRef(false)
  const noteVersion = React.useCallback((version: BoardVersion) => {
    clock.current.accept(version)
  }, [])
  const inFlightRef = React.useRef(false)
  const refreshAfterWrite = React.useRef<(() => Promise<void>) | null>(null)
  const mountedRef = React.useRef(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadBoard = React.useCallback(
    async (silent = false, force = false) => {
      // 后台刷新让正在读取的快照先落地，写操作完成后则必须重新读取。
      if (
        !active ||
        !mountedRef.current ||
        (silent && !force && inFlightRef.current)
      )
        return
      pending.current = false
      inFlightRef.current = true
      const req = fetchEpoch.begin()
      if (!silent) {
        setLoading(true)
      }
      try {
        const resp = await gatewayApi.getTaskBoard({
          groupId: groupId || undefined,
          range,
          includeIgnored,
          limitPerColumn,
          signal: req.signal,
        })
        if (!req.isCurrent() || !mountedRef.current) return
        if (!clock.current.accept(resp)) return
        setData(resp)
        setErrorText(null)
      } catch (err) {
        if (isAbortError(err) || !req.isCurrent() || !mountedRef.current) return
        setErrorText(formatTaskBoardError(err))
      } finally {
        if (req.isCurrent() && mountedRef.current) {
          inFlightRef.current = false
          setLoading(false)
          if (pending.current) void refreshAfterWrite.current?.()
        }
      }
    },
    [active, fetchEpoch, groupId, range, includeIgnored, limitPerColumn]
  )

  React.useEffect(() => {
    if (!active) {
      fetchEpoch.cancel()
      inFlightRef.current = false
      setLoading(false)
      return
    }
    // 写入或撤销可能跨越筛选切换，只刷新当前仍打开的看板。
    refreshAfterWrite.current = () => loadBoard(true, true)
    void loadBoard(false)
    return () => {
      pending.current = false
      refreshAfterWrite.current = null
    }
  }, [active, fetchEpoch, loadBoard])

  const signalRefresh = React.useCallback(
    (realtime: boolean) => {
      if (inFlightRef.current && realtime) pending.current = true
      else void loadBoard(true)
    },
    [loadBoard]
  )
  useBoardSignals(active, signalRefresh, groupId, noteVersion, refreshSignal)

  const resume = useTaskResume(
    (response) => {
      const task = response.task
      if (!task || !clock.current.accept(response)) return
      setData((cur) => {
        if (
          !cur ||
          !cur.tasks.some((t) => t.id === task.id && t.groupId === task.groupId)
        )
          return cur
        return {
          ...cur,
          tasks: [
            task,
            ...cur.tasks.filter(
              (t) => t.id !== task.id || t.groupId !== task.groupId
            ),
          ],
        }
      })
    },
    () => {
      void refreshAfterWrite.current?.()
      onBadgeSync?.()
    },
    (task) => onResumed?.(task)
  )

  const mutateTask = React.useCallback(
    async function applyMutation(
      task: BotGroupBoardTask,
      action: TaskBoardMutateAction,
      options?: { silentUndo?: boolean }
    ) {
      if (resume.locks.current.has(task.id)) return
      setBusyTaskId(task.id)
      const prevData = data
      // 乐观更新本地任务状态
      setData((cur) => {
        if (!cur) return cur
        const optimisticStatus =
          action === "mark_done"
            ? "done"
            : action === "ignore"
              ? "ignored"
              : task.autoStatus
        return {
          ...cur,
          tasks: cur.tasks.map((item) =>
            item.id === task.id ||
            (task.mergeGroupId && item.mergeGroupId === task.mergeGroupId)
              ? { ...item, effectiveStatus: optimisticStatus, canResume: false }
              : item
          ),
        }
      })

      try {
        const resp = await gatewayApi.mutateTaskBoardTask(
          task.groupId,
          task.id,
          {
            action,
            applyToMergeGroup: true,
          }
        )
        await refreshAfterWrite.current?.()
        onBadgeSync?.()

        if (!options?.silentUndo) {
          const prevOverride = resp.previousOverrides?.[task.id]
          const undoAction = getUndoAction(prevOverride, action)
          toast.add({
            title: getActionSuccessLabel(action),
            type: "success",
            timeout: 6000,
            actionProps: {
              children: "撤销",
              onClick: () => {
                void applyMutation(resp.task, undoAction, { silentUndo: true })
              },
            },
          })
        }
      } catch (err) {
        if (prevData)
          setData((cur) => {
            if (!cur) return cur
            const previous = prevData.tasks.find((item) => item.id === task.id)
            const current = cur.tasks.find((item) => item.id === task.id)
            if (
              !previous ||
              !current ||
              current.updatedAt !== previous.updatedAt
            )
              return cur
            return {
              ...cur,
              tasks: cur.tasks.map((item) =>
                item.id === task.id ||
                (task.mergeGroupId && item.mergeGroupId === task.mergeGroupId)
                  ? (prevData.tasks.find(
                      (old) =>
                        old.id === item.id && old.updatedAt === item.updatedAt
                    ) ?? item)
                  : item
              ),
            }
          })
        void refreshAfterWrite.current?.()
        toast.add({
          title: formatTaskBoardError(err),
          type: "error",
        })
      } finally {
        if (mountedRef.current) setBusyTaskId(null)
      }
    },
    [data, onBadgeSync, resume.locks]
  )

  const mergeTasks = React.useCallback(
    async (
      targetGroupId: string,
      primaryTaskId: string,
      secondaryTaskId: string
    ) => {
      try {
        await gatewayApi.createTaskBoardMerge(targetGroupId, {
          primaryTaskId,
          secondaryTaskId,
        })
        await refreshAfterWrite.current?.()
        onBadgeSync?.()
        toast.add({ title: "已合并推进", type: "success" })
      } catch (err) {
        toast.add({ title: formatTaskBoardError(err), type: "error" })
      }
    },
    [onBadgeSync]
  )

  const unmerge = React.useCallback(
    async (targetGroupId: string, mergeId: string, taskId?: string) => {
      try {
        await gatewayApi.deleteTaskBoardMerge(targetGroupId, mergeId, taskId)
        await refreshAfterWrite.current?.()
        onBadgeSync?.()
        toast.add({
          title: taskId ? "已拆出分支" : "已拆回独立需求",
          type: "success",
        })
      } catch (err) {
        toast.add({ title: formatTaskBoardError(err), type: "error" })
      }
    },
    [onBadgeSync]
  )

  return {
    data,
    loading,
    errorText,
    busyTaskId,
    refresh: loadBoard,
    resume,
    mutateTask,
    mergeTasks,
    unmerge,
  }
}
