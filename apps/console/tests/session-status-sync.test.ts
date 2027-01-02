import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import {
  extractConsoleSnapshotSessions,
  extractSessionStateFromReconciledEvents,
  isActiveConsoleSessionStatus,
  isFailedSessionStatus,
  isInterruptedSessionStatus,
  normalizeConsoleTaskFourState,
  shouldSuggestAgyNewSession,
} from "../src/lib/session-status-sync.ts"
import { buildSessionTimeline, type RawSessionEventEntry } from "../src/lib/sessions-api.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SESSIONS_VIEW_PATH = path.resolve(__dirname, "../src/views/sessions-view.tsx")

test("extractConsoleSnapshotSessions 兼容数组与 { items } 形态并过滤无效条目", () => {
  const fromArray = extractConsoleSnapshotSessions([
    { id: "s1", provider: "antigravity", status: "completed" },
    null,
    { id: "   ", provider: "codex", status: "running" },
  ])
  assert.equal(fromArray.length, 1)
  assert.equal(fromArray[0]?.id, "s1")
  assert.equal(fromArray[0]?.status, "completed")

  const fromItems = extractConsoleSnapshotSessions({
    items: [
      { id: "s2", provider: "codex", status: "running" },
      { id: "s3", provider: "antigravity", status: "failed" },
    ],
  })
  assert.deepEqual(
    fromItems.map((item) => `${item.id}:${item.status}`),
    ["s2:running", "s3:failed"]
  )

  assert.deepEqual(extractConsoleSnapshotSessions(undefined), [])
  assert.deepEqual(extractConsoleSnapshotSessions({}), [])
})

test("extractSessionStateFromReconciledEvents 从增量事件中收口 running -> completed 状态", () => {
  const events: RawSessionEventEntry[] = [
    {
      message: {
        type: "session-status",
        sessionId: "s-qdii",
        timestamp: "2026-12-25T03:22:00.865Z",
        payload: {
          sessionId: "s-qdii",
          status: "running",
          session: { id: "s-qdii", provider: "antigravity", status: "running" },
        },
      },
    },
    {
      message: {
        type: "session-output",
        sessionId: "s-qdii",
        timestamp: "2026-12-25T03:22:55.393Z",
        payload: {
          sessionId: "s-qdii",
          eventType: "turn/completed",
          jsonPayload: { turn: { status: "completed" } },
        },
      },
    },
    {
      message: {
        type: "session-status",
        sessionId: "s-qdii",
        timestamp: "2026-12-25T03:22:55.393Z",
        payload: {
          sessionId: "s-qdii",
          status: "completed",
          session: {
            id: "s-qdii",
            provider: "antigravity",
            status: "completed",
            lastUpdatedAt: "2026-12-25T03:22:55.393Z",
          },
        },
      },
    },
    {
      message: {
        type: "session-finished",
        sessionId: "s-qdii",
        timestamp: "2026-12-25T03:22:55.394Z",
        payload: {
          sessionId: "s-qdii",
          status: "completed",
        },
      },
    },
  ]

  const result = extractSessionStateFromReconciledEvents("s-qdii", events)
  assert.equal(result.needsMetaRefresh, true)
  assert.equal(result.sessionPatch?.status, "completed")
  assert.equal(result.sessionPatch?.lastUpdatedAt, "2026-12-25T03:22:55.394Z")
  assert.equal(isActiveConsoleSessionStatus(result.sessionPatch?.status), false)
})

test("extractSessionStateFromReconciledEvents 忽略其他会话事件并在 turn/completed 时触发元信息刷新", () => {
  const onlyOtherSession = extractSessionStateFromReconciledEvents("s-target", [
    {
      message: {
        type: "session-finished",
        sessionId: "s-other",
        timestamp: "2026-12-25T03:22:55.394Z",
        payload: { sessionId: "s-other", status: "completed" },
      },
    },
  ])
  assert.equal(onlyOtherSession.sessionPatch, null)
  assert.equal(onlyOtherSession.needsMetaRefresh, false)

  const turnCompletedOnly = extractSessionStateFromReconciledEvents("s-target", [
    {
      message: {
        type: "session-output",
        sessionId: "s-target",
        timestamp: "2026-12-25T03:22:55.393Z",
        payload: {
          sessionId: "s-target",
          eventType: "turn/completed",
        },
      },
    },
  ])
  assert.equal(turnCompletedOnly.sessionPatch, null)
  assert.equal(turnCompletedOnly.needsMetaRefresh, true)
})

test("sessions-view 已接入 console-snapshot、增量对账状态收敛与活跃态校准", () => {
  const src = readFileSync(SESSIONS_VIEW_PATH, "utf8")
  assert.match(src, /msg\.type === "console-snapshot"/)
  assert.match(src, /extractConsoleSnapshotSessions\(msg\.payload\.sessions\)/)
  assert.match(src, /extractSessionStateFromReconciledEvents\(id, incoming\)/)
  assert.match(src, /isActiveConsoleSessionStatus\(currentStatus\)/)
  assert.match(src, /tabSnapshotCacheRef\.current\.get\(tabId\)/)
})

test("PATROL-56：严格区分 running/interrupted/failed/completed 四态，不将中断或失败误判为已完成", () => {
  assert.equal(normalizeConsoleTaskFourState("running"), "running")
  assert.equal(normalizeConsoleTaskFourState("starting"), "running")
  assert.equal(normalizeConsoleTaskFourState("waiting-approval"), "running")
  assert.equal(normalizeConsoleTaskFourState("interrupted"), "interrupted")
  assert.equal(normalizeConsoleTaskFourState("cancelled"), "interrupted")
  assert.equal(normalizeConsoleTaskFourState("stopped"), "interrupted")
  assert.equal(normalizeConsoleTaskFourState("failed"), "failed")
  assert.equal(normalizeConsoleTaskFourState("error"), "failed")
  assert.equal(normalizeConsoleTaskFourState("completed"), "completed")

  assert.equal(isInterruptedSessionStatus("interrupted"), true)
  assert.equal(isFailedSessionStatus("error"), true)

  // session-finished 无显式 status 但带中断原因时必须落入 interrupted 而非 completed
  const interruptedRes = extractSessionStateFromReconciledEvents("s-int", [
    {
      message: {
        type: "session-finished",
        sessionId: "s-int",
        timestamp: "2026-12-26T04:00:00.000Z",
        payload: { sessionId: "s-int", reason: "interrupted" },
      },
    },
  ])
  assert.equal(interruptedRes.sessionPatch?.status, "interrupted")
  assert.equal(interruptedRes.needsMetaRefresh, true)

  // session-finished 带 error 载荷时必须落入 failed
  const failedRes = extractSessionStateFromReconciledEvents("s-fail", [
    {
      message: {
        type: "session-finished",
        sessionId: "s-fail",
        timestamp: "2026-12-26T04:00:01.000Z",
        payload: { sessionId: "s-fail", error: "network_lost" },
      },
    },
  ])
  assert.equal(failedRes.sessionPatch?.status, "failed")
})

test("单聊 200K 提示仅针对 Antigravity 当前上下文", () => {
  assert.equal(shouldSuggestAgyNewSession("antigravity", 199_999), false)
  assert.equal(shouldSuggestAgyNewSession("antigravity", 200_000), true)
  assert.equal(shouldSuggestAgyNewSession("codex", 300_000), false)
})

test("旧版 ACP 整轮累计值不能把单聊水位推过 200K", () => {
  const total = { totalTokens: 520_000, inputTokens: 510_000, outputTokens: 10_000 }
  const event = (eventType: string, data: Record<string, unknown>) => ({
    message: {
      type: "session-output", timestamp: "2027-01-02T01:00:00.000Z",
      payload: { eventType, jsonPayload: { sourceProvider: "antigravity", ...data } },
    },
  })
  const { metrics } = buildSessionTimeline([
    event("thread/contextUsage/updated", { contextUsage: { usedTokens: 123_456 } }),
    event("thread/tokenUsage/updated", { tokenUsage: { last: total, turnUsage: total, total } }),
  ])
  assert.equal(metrics.contextUsedTokens, 123_456)
  assert.equal(shouldSuggestAgyNewSession("antigravity", metrics.contextUsedTokens), false)
})
