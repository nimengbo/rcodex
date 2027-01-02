import * as React from "react"
import { toast } from "@/components/ui/toast"
import {
  gatewayApi,
  GatewayApiError,
  type BotGroupBoardTask,
  type TaskResumeResponse,
} from "@/lib/gateway-api"
import { resumeFailure } from "@/lib/task-board-model"

type Task = BotGroupBoardTask
type Jump = (groupId: string, seq: number, fallbackSeq?: number) => void
export type ResumeState = ReturnType<typeof useTaskResume>

export function useTaskResume(
  apply: (response: TaskResumeResponse) => void,
  sync: () => void,
  close: (task: Task) => void
) {
  const locks = React.useRef(new Set<string>())
  const [busy, setBusy] = React.useState(new Set<string>())
  const [failures, setFailures] = React.useState(
    new Map<string, ReturnType<typeof resumeFailure>>()
  )
  const [pulse, setPulse] = React.useState(new Set<string>())
  const timers = React.useRef(new Map<string, number>())
  const mounted = React.useRef(true)
  React.useEffect(() => {
    mounted.current = true
    const scheduled = timers.current
    return () => {
      mounted.current = false
      scheduled.forEach((timer) => window.clearTimeout(timer))
      scheduled.clear()
    }
  }, [])

  const clear = React.useCallback((id: string) => {
    setFailures((prev) => {
      if (!prev.has(id)) return prev
      const next = new Map(prev)
      next.delete(id)
      return next
    })
  }, [])

  async function run(task: Task, jump?: Jump, inline = false) {
    const id = task.id
    if (task.canResume !== true || locks.current.has(id)) return
    locks.current.add(id)
    setBusy(new Set(locks.current))
    clear(id)
    const action = (children: string, seq: number) =>
      jump && {
        children,
        onClick: () => jump(task.groupId, seq, task.rootSeq),
      }
    try {
      const response = await gatewayApi.resumeTaskBoardTask(task.groupId, id, {
        clientRequestId:
          globalThis.crypto?.randomUUID?.() ??
          `resume-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        expectedUpdatedAt: task.updatedAt,
      })
      if (!mounted.current) return
      apply(response)
      close(task)
      if (!document.hidden) {
        window.clearTimeout(timers.current.get(id))
        timers.current.set(
          id,
          window.setTimeout(() => {
            timers.current.delete(id)
            setPulse(new Set(timers.current.keys()))
          }, 1200)
        )
        setPulse(new Set(timers.current.keys()))
      }
      toast.add({
        title: "已在会话中继续",
        type: "success",
        timeout: 3500,
        actionProps: action("查看会话", response.messageSeq || task.rootSeq),
      })
    } catch (err) {
      if (!mounted.current) return
      if (
        err instanceof GatewayApiError &&
        err.status === 409 &&
        err.code === "botgroup_task_already_running"
      ) {
        if (err.details?.task)
          apply(err.details as unknown as TaskResumeResponse)
        close(task)
        toast.add({ title: "该任务已在进行中", type: "info", timeout: 3500 })
        return
      }
      const failure =
        err instanceof GatewayApiError
          ? resumeFailure(err.code, err.details?.reason)
          : resumeFailure("")
      if (inline) setFailures((prev) => new Map(prev).set(id, failure))
      else
        toast.add({
          title: failure.message,
          type: "error",
          actionProps: failure.missing
            ? undefined
            : action("打开会话", task.latestSeq || task.rootSeq),
        })
    } finally {
      locks.current.delete(id)
      if (mounted.current) {
        setBusy(new Set(locks.current))
        sync()
      }
    }
  }
  return { busy, run, pulse, failures, clear, locks }
}
