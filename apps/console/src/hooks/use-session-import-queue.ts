import * as React from "react"
import type { ThreadImportRuntimeState } from "@/components/import-threads-row"
import { isAbortError } from "@/lib/gateway-api"
import {
  IMPORT_MAX_CONCURRENCY,
  clearInFlightRuntimeEntries,
  type NormalizedImportableThreadItem,
} from "@/lib/importable-threads"
import { sessionsApi, type SessionSummaryItem } from "@/lib/sessions-api"

const POLL_INTERVAL_MS = 500

interface QueuedImportTask {
  item: NormalizedImportableThreadItem
  authorizeWorkspace: boolean
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"))
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      window.clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

/**
 * 本地 CLI 历史会话 3 路并发异步导入队列 Hook：
 * - 严格限制同时在飞的导入作业数 <= IMPORT_MAX_CONCURRENCY (3)；
 * - 支持 POST /sessions/import { async: true } 返回 202 { job } 后每 500ms 轮询进度，并兼容同步返回 { session }；
 * - 通过 queueEpochRef + Controller 归属双校验防止停止/重开竞态；组件卸载或主动中止时清理全部定时器、AbortController 与在飞状态。
 */
export function useSessionImportQueue({
  onImported,
  onClearSelectedKeys,
}: {
  onImported: (session: SessionSummaryItem) => void
  onClearSelectedKeys: (keys: string[]) => void
}) {
  const [runtimeByKey, setRuntimeByKey] = React.useState<
    Record<string, ThreadImportRuntimeState>
  >({})

  const queueRef = React.useRef<QueuedImportTask[]>([])
  const activeCountRef = React.useRef(0)
  const activeControllersRef = React.useRef<Map<string, AbortController>>(new Map())
  const queueEpochRef = React.useRef(0)
  const mountedRef = React.useRef(true)

  const stopAllImportWork = React.useCallback(() => {
    queueEpochRef.current += 1
    queueRef.current = []
    for (const ctrl of activeControllersRef.current.values()) {
      ctrl.abort()
    }
    activeControllersRef.current.clear()
    activeCountRef.current = 0
    if (mountedRef.current) {
      setRuntimeByKey((prev) => clearInFlightRuntimeEntries(prev))
    }
  }, [])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      stopAllImportWork()
    }
  }, [stopAllImportWork])

  const pumpQueue = React.useCallback(function pumpQueue() {
    const epoch = queueEpochRef.current
    while (activeCountRef.current < IMPORT_MAX_CONCURRENCY && queueRef.current.length > 0) {
      const task = queueRef.current.shift()!
      const { item, authorizeWorkspace } = task
      const ctrl = new AbortController()
      activeControllersRef.current.set(item.key, ctrl)
      activeCountRef.current += 1

      setRuntimeByKey((prev) => ({
        ...prev,
        [item.key]: {
          status: "reading",
          progress: 5,
          authorizeWorkspace,
        },
      }))

      void (async () => {
        try {
          const resp = await sessionsApi.importSession(
            {
              threadId: item.threadId,
              provider: item.provider,
              accountId: item.accountId,
              title: item.title,
              authorizeWorkspace: authorizeWorkspace || undefined,
              async: true,
            },
            ctrl.signal
          )

          if (ctrl.signal.aborted || !mountedRef.current || epoch !== queueEpochRef.current) {
            return
          }

          // 兼容同步返回 { session }
          if (resp.session && !resp.job) {
            setRuntimeByKey((prev) => ({
              ...prev,
              [item.key]: {
                status: "completed",
                progress: 100,
                session: resp.session,
                authorizeWorkspace,
              },
            }))
            onClearSelectedKeys([item.key])
            onImported(resp.session)
            return
          }

          let job = resp.job
          if (!job) {
            throw new Error("未收到有效的导入任务响应")
          }

          while (!ctrl.signal.aborted && mountedRef.current && epoch === queueEpochRef.current) {
            setRuntimeByKey((prev) => ({
              ...prev,
              [item.key]: {
                status: job!.status,
                progress: job!.progress,
                jobId: job!.id,
                session: job!.session,
                error: job!.error,
                authorizeWorkspace,
              },
            }))

            if (job.status === "completed") {
              onClearSelectedKeys([item.key])
              if (job.session) {
                onImported(job.session)
              }
              break
            }

            if (job.status === "failed") {
              break
            }

            await sleepWithSignal(POLL_INTERVAL_MS, ctrl.signal)
            const polled = await sessionsApi.getSessionImportJob(job.id, ctrl.signal)
            job = polled.job
          }
        } catch (err) {
          if (
            isAbortError(err) ||
            ctrl.signal.aborted ||
            !mountedRef.current ||
            epoch !== queueEpochRef.current
          ) {
            return
          }
          const message = err instanceof Error ? err.message : "导入失败，请重试"
          setRuntimeByKey((prev) => ({
            ...prev,
            [item.key]: {
              status: "failed",
              progress: 0,
              error: message,
              authorizeWorkspace,
            },
          }))
        } finally {
          // 仅当同 epoch 且当前槽位仍归属本 ctrl 时才回收计数与推进队列，防关窗重开竞态
          if (
            epoch === queueEpochRef.current &&
            activeControllersRef.current.get(item.key) === ctrl
          ) {
            activeControllersRef.current.delete(item.key)
            activeCountRef.current = Math.max(0, activeCountRef.current - 1)
            if (mountedRef.current) {
              pumpQueue()
            }
          }
        }
      })()
    }
  }, [onImported, onClearSelectedKeys])

  const enqueueImports = React.useCallback(
    (items: NormalizedImportableThreadItem[], authorizeWorkspace: boolean) => {
      if (items.length === 0) return
      const existingQueued = new Set(queueRef.current.map((t) => t.item.key))
      const addedEntries: Array<{ key: string; authorizeWorkspace: boolean }> = []

      for (const item of items) {
        if (activeControllersRef.current.has(item.key) || existingQueued.has(item.key)) {
          continue
        }
        const effectiveAuthorize = Boolean(
          authorizeWorkspace && item.workspacePath && !item.workspaceAuthorized
        )
        queueRef.current.push({
          item,
          authorizeWorkspace: effectiveAuthorize,
        })
        existingQueued.add(item.key)
        addedEntries.push({ key: item.key, authorizeWorkspace: effectiveAuthorize })
      }

      if (addedEntries.length === 0) return

      setRuntimeByKey((prev) => {
        const next = { ...prev }
        for (const entry of addedEntries) {
          next[entry.key] = {
            status: "queued",
            progress: 0,
            authorizeWorkspace: entry.authorizeWorkspace,
          }
        }
        return next
      })
      onClearSelectedKeys(addedEntries.map((entry) => entry.key))
      pumpQueue()
    },
    [onClearSelectedKeys, pumpQueue]
  )

  const runtimeStats = React.useMemo(() => {
    let active = 0
    let queued = 0
    const failedKeys: string[] = []
    for (const [key, rt] of Object.entries(runtimeByKey)) {
      if (rt.status === "reading" || rt.status === "persisting") active += 1
      else if (rt.status === "queued") queued += 1
      else if (rt.status === "failed") failedKeys.push(key)
    }
    return { active, queued, inFlight: active + queued, failedKeys }
  }, [runtimeByKey])

  const importedKeys = React.useMemo(() => {
    const set = new Set<string>()
    for (const [key, rt] of Object.entries(runtimeByKey)) {
      if (rt.status === "completed") set.add(key)
    }
    return set
  }, [runtimeByKey])

  return {
    runtimeByKey,
    runtimeStats,
    importedKeys,
    enqueueImports,
    stopAllImportWork,
  }
}
