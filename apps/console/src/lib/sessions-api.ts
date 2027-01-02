import {
  DIFF_READ_TIMEOUT_MS,
  requestBlob,
  requestFormData,
  uploadDirectoryFile,
  type FileUpload,
  requestHeadContentLength,
  requestJson,
  requestText,
} from "./gateway-api.ts"
import { formatApprovalResolvedLabel } from "./session-approval-display.ts"
import {
  parseMessageQuoteRef,
  type MessageQuoteRef,
} from "./message-quote.ts"
import {
  parseSessionReturnedAttachments,
  type SessionReturnedAttachment,
} from "./session-returned-attachments.ts"
import {
  parseQueuedInputSummary,
  type QueuedInputSummary,
  type SessionMidTurnInputMode,
  type SessionSteerDeliveryMode,
} from "./session-followup-queue.ts"
import {
  extractLegacyDshToolDeltaStep,
  isLegacyDshReasoningChunk,
  normalizeLegacyDshFlatToolItem,
  scopeDshItemId,
} from "./dsh-timeline-compat.ts"
import type { MemoryRecallTrace, MemoryTurnCapturedEvent } from "@/lib/memory-api"

export interface SessionSummaryItem {
  pendingFirstTurn?: boolean
  computerUseSessionId?: string
  id: string
  provider: string
  midTurnInputMode?: SessionMidTurnInputMode
  providerConfigId?: string
  providerDisplayName?: string
  sessionType?: string
  workspacePath?: string
  title?: string
  displayName?: string
  prompt?: string
  latestPrompt?: string
  model?: string
  modelOverride?: string | null
  modelLabel?: string | null
  reasoningEffort?: string | null
  serviceTier?: string | null
  permissionMode?: string
  memoryMode?: "auto" | "read-only" | "off" | string
  status: string
  pinned?: boolean
  hidden?: boolean
  hiddenAt?: string | null
  visibleInSessionList?: boolean
  internalOrigin?: string
  scheduleId?: string
  scheduleRunId?: string
  approvalDelegationPolicy?: unknown
  createdAt?: string
  updatedAt?: string
  lastUpdatedAt?: string
  lastEventAt?: string
  pendingApprovalCount?: number
  pendingApprovals?: SessionPendingApproval[]
  lastMessagePreview?: string
}

export interface SessionPendingApproval {
  id: string
  sessionId?: string
  itemId?: string
  requestMethod?: string
  method?: string
  summary?: string
  reason?: string
  title?: string
  description?: string
  command?: string
  riskLevel?: string
  createdAt?: string
  permissionMetadata?: {
    allowedDecisions?: string[]
    permissionMode?: string
  }
}

export interface RawSessionEventEntry {
  seq?: number
  sequence?: number
  id?: string
  message?: {
    type?: string
    sessionId?: string
    requestId?: string
    timestamp?: string
    payload?: Record<string, unknown>
  }
}

export interface SessionWorkbenchFileChange {
  path: string
  status?: string
  insertions?: number
  deletions?: number
  additions?: number
  binary?: boolean
}

export interface SessionPlanStep {
  step: string
  status: string
}

export interface TurnFileChangeSummary {
  totalCount?: number
  truncated?: boolean
  files?: SessionWorkbenchFileChange[]
}

export interface SessionEventsResponse {
  events: RawSessionEventEntry[]
  hasMore?: boolean
  nextBefore?: string | number | null
  nextAfter?: string | number | null
  /** 服务端返回的同毫秒精确增量游标（`<ISO时间戳>|<数量>`）。 */
  nextAfterCursor?: string | null
  turnFileCounts?: Record<string, number>
  turnFileChanges?: Record<string, TurnFileChangeSummary | SessionWorkbenchFileChange[]>
  tokenUsage?: {
    inputTokens?: number
    outputTokens?: number
    cachedInputTokens?: number
    totalTokens?: number
    lastTokens?: number
    lastEventTokens?: number
    modelContextWindow?: number
  }
}

export interface SessionInputRequestQuestion {
  id: string
  header?: string
  question: string
  isOther?: boolean
  isSecret?: boolean
  multiSelect?: boolean
  options: Array<{ label: string; description?: string }>
}

export interface SessionInputRequest {
  id: string
  sessionId?: string
  status?: string
  delivery?: string
  questions: SessionInputRequestQuestion[]
  createdAt?: string
}

export type ImportableThreadSourceStatus =
  | "available"
  | "empty"
  | "unsupported"
  | "disabled"
  | "error"

export interface ImportableThreadSourceSummary {
  provider: string
  enabled: boolean
  supported: boolean
  status: ImportableThreadSourceStatus
  itemCount: number
  durationMs?: number
  message?: string
}

export interface ImportableThreadItem {
  threadId?: string
  id?: string
  provider: string
  accountId?: string
  title?: string
  preview?: string
  workspacePath?: string
  updatedAt?: string
  createdAt?: string
  alreadyImported?: boolean
  existingSessionId?: string
  workspaceAuthorized?: boolean
  canResume?: boolean
  hasReplayableHistory?: boolean
}

export type SessionImportJobStatus =
  | "queued"
  | "reading"
  | "persisting"
  | "completed"
  | "failed"

export interface SessionImportJob {
  id: string
  threadId: string
  provider: string
  accountId?: string
  title?: string
  authorizeWorkspace?: boolean
  status: SessionImportJobStatus
  progress: number
  bytesRead?: number
  totalBytes?: number
  session?: SessionSummaryItem
  error?: string
  createdAt?: string
  updatedAt?: string
}

export interface WorkspaceGitEntry {
  path: string
  indexStatus: string
  worktreeStatus: string
  originalPath?: string
}

export interface WorkspaceGitCommit {
  hash: string
  shortHash: string
  subject: string
  author?: string
  committedAt?: string | null
}

export interface WorkspaceGitStatusResponse {
  state: "repository" | "not-repository"
  repositoryRoot?: string | null
  branch?: string | null
  detached?: boolean
  snapshotId?: string
  commit?: WorkspaceGitCommit | null
  counts?: { staged: number; unstaged: number; untracked: number }
  entries: WorkspaceGitEntry[]
  hasMore?: boolean
  nextOffset?: number | null
}

export interface WorkspaceGitBranch {
  name: string
  ref: string
  remote: boolean
  current: boolean
  occupied: boolean
}

export interface WorkspaceDirectoryEntry {
  name: string
  path: string
  relativePath: string
  type: "directory" | "file"
  size: number | null
  modifiedAt?: string | null
}

function normalizeDirectoryEntries(
  rawEntries: unknown
): WorkspaceDirectoryEntry[] {
  if (!Array.isArray(rawEntries)) return []
  const entries: WorkspaceDirectoryEntry[] = []
  for (const raw of rawEntries) {
    if (!raw || typeof raw !== "object") continue
    const rec = raw as Record<string, unknown>
    const name = typeof rec.name === "string" ? rec.name : ""
    const rawPath =
      typeof rec.relativePath === "string" && rec.relativePath
        ? rec.relativePath
        : typeof rec.path === "string"
          ? rec.path
          : name
    if (!name && !rawPath) continue
    // Gateway 目录接口返回 type: "directory" | "file"，同时兼容旧字段 "dir" 与 isDirectory
    const rawType = typeof rec.type === "string" ? rec.type.toLowerCase() : ""
    const isDir =
      rawType === "directory" ||
      rawType === "dir" ||
      rec.isDirectory === true
    entries.push({
      name: name || rawPath.split("/").pop() || rawPath,
      path: rawPath,
      relativePath: rawPath,
      type: isDir ? "directory" : "file",
      size: typeof rec.size === "number" && Number.isFinite(rec.size) ? rec.size : null,
      modifiedAt: typeof rec.modifiedAt === "string" ? rec.modifiedAt : null,
    })
  }
  return entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === "directory" ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}
export interface WorkspaceGitDiffResponse {
  path: string
  diff: string
  nextCursor: number | null
  totalLines: number
  oldLineStart?: number
  newLineStart?: number
  snapshotId?: string
  binary?: boolean
}

export interface SessionChangesPageResponse {
  changes?: {
    files?: SessionWorkbenchFileChange[]
    totalCount?: number
    cursor?: string
    nextCursor?: string
    limit?: number
    completeness?: string
  }
}

export interface SessionWorkbenchResponse {
  session?: SessionSummaryItem
  approvals?: SessionPendingApproval[]
  inputRequests?: SessionInputRequest[]
  events?: SessionEventsResponse
  changes?: {
    files?: SessionWorkbenchFileChange[]
    changedFilesCount?: number
    insertions?: number
    deletions?: number
  }
  tokenUsage?: {
    totalTokens?: number
    inputTokens?: number
    outputTokens?: number
    lastTokens?: number
    lastEventTokens?: number
    modelContextWindow?: number
  }
}

export interface SessionMessageAttachment {
  id: string
  originalName: string
  mimeType: string
  size: number
  kind: "image" | "file"
  relativePath: string
  absolutePath?: string
}

export interface TimelineTraceStep {
  id: string
  kind: "reasoning" | "command" | "tool" | "file" | "approval" | "error"
  title: string
  detail?: string
  status: "running" | "error" | "done"
  timestamp?: string
}

export interface TimelineRenderItem {
  id: string
  kind: "user" | "assistant" | "trace" | "plan" | "error" | "system"
  content: string
  /** 系统提示条语义等级（如账号自动切号成功或全部冷却提示）。 */
  systemTone?: "info" | "warning"
  /** 错误卡片可选错误码（如 3051 / invalid_request_error）。 */
  errorCode?: string
  /** 错误卡片可选原始详情报文（仅在与主摘要不同时填充）。 */
  errorDetail?: string
  timestamp?: string
  /** 执行流水的开始时间（ISO 字符串），用于实时计时与完成后展示总耗时。 */
  startedAt?: string
  /** 执行流水的结束时间（ISO 字符串）。 */
  endedAt?: string
  /** 仅当整轮执行以 failed 终态失败时为 true，避免单步中间非零退出码误把整条已通过流水标红。 */
  traceFailed?: boolean
  streaming?: boolean
  turnId?: string
  turnFileChanges?: TurnFileChangeSummary
  turnFileCount?: number
  turnSpeedTps?: number
  steps?: TimelineTraceStep[]
  /** 嵌入式任务清单卡片数据（进行中在底栏浮动，完成后回落至对应轮次对话流中）。 */
  planSteps?: SessionPlanStep[]
  planExplanation?: string
  planCompleted?: boolean
  /** 用户消息附带的图片/文件附件元数据。 */
  attachments?: SessionMessageAttachment[]
  /** 单轮办公「先出方案」瞬态标记（来自后端 session-user-input 事件元数据）。 */
  officePlanMode?: boolean
  /** 本轮沉淀记忆与召回溯源（轻量内联胶囊用）。 */
  memoryCapture?: MemoryTurnCapturedEvent
  memoryTrace?: MemoryRecallTrace
  /** 被引用消息快照（PATROL-60 统一引用回复）。 */
  quote?: MessageQuoteRef
  /** 后端权威引用定位键（不含 u-/a- 渲染前缀与合成指纹）。 */
  quoteMessageId?: string
  /** 本轮结构化返回附件（PATROL-80）。 */
  returnedAttachments?: SessionReturnedAttachment[]
  returnedAttachmentsTruncatedCount?: number
}

/** 紧凑国际耗时格式（对齐 App 与旧版 Console：9s / 1m 23s / 1h 2m）。 */
export function formatTraceElapsed(
  startedAt?: string,
  endedAt?: string,
  isLive = false,
  nowMs = Date.now()
): string {
  const startMs = startedAt ? Date.parse(startedAt) : Number.NaN
  if (!Number.isFinite(startMs)) return ""
  const endMs = !isLive && endedAt ? Date.parse(endedAt) : nowMs
  if (!Number.isFinite(endMs)) return ""
  const sec = Math.max(0, Math.floor((endMs - startMs) / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const remSec = sec % 60
  if (min < 60) return remSec > 0 ? `${min}m ${remSec}s` : `${min}m`
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`
}

export interface SessionSubagentItem {
  id: string
  name: string
  status: "pending" | "running" | "waitingApproval" | "interrupted" | "completed" | "failed" | string
  revision?: number
  role?: string
  model?: string
  task?: string
  summary?: string
  result?: string
  error?: string
  threadId?: string
  turnId?: string
  parentTurnId?: string
  turnStartedAt?: string
  activitySummary?: string
  toolCallCount?: number
  updatedAt?: string
}

export interface SessionLiveMetrics {
  contextUsedTokens: number
  contextWindow: number
  totalTokens: number
  planSteps: SessionPlanStep[]
  planExplanation: string
  /** 当前是否存在未完成且正在推进的任务清单（为 false 时底栏自动收起，清单保留在对话流内）。 */
  planActive: boolean
  /** 当前活跃任务清单对应的对话流节点 ID，用于避免底栏与流水内重复渲染。 */
  activePlanId?: string
  subagents: SessionSubagentItem[]
}

function readStr(val: unknown): string {
  return typeof val === "string" ? val : ""
}

function extractTextFromBlocks(val: unknown): string {
  if (typeof val === "string") return val
  if (!Array.isArray(val)) return ""
  const parts: string[] = []
  for (const block of val) {
    if (typeof block === "string") {
      parts.push(block)
    } else if (block && typeof block === "object") {
      const rec = block as Record<string, unknown>
      if (typeof rec.text === "string") parts.push(rec.text)
      else if (typeof rec.content === "string") parts.push(rec.content)
      else if (typeof rec.value === "string") parts.push(rec.value)
    }
  }
  return parts.join("\n").trim()
}

function formatToolDetail(item: Record<string, unknown>): string {
  const direct =
    readStr(item.aggregatedOutput) ||
    readStr(item.output) ||
    readStr(item.result) ||
    readStr(item.stdout) ||
    readStr(item.stderr)
  if (direct.trim()) return direct.trim().slice(0, 600)
  if (Array.isArray(item.details)) {
    const lines = item.details
      .map((d) => {
        if (!d || typeof d !== "object") return ""
        const rec = d as Record<string, unknown>
        const k = readStr(rec.title) || readStr(rec.key)
        const v = typeof rec.value === "string" ? rec.value : JSON.stringify(rec.value ?? "")
        return k ? `${k}: ${v}` : v
      })
      .filter(Boolean)
    if (lines.length > 0) return lines.join("\n").slice(0, 500)
  }
  if (Array.isArray(item.changes)) {
    const paths = item.changes
      .map((c) => (c && typeof c === "object" ? readStr((c as Record<string, unknown>).path) : ""))
      .filter(Boolean)
    if (paths.length > 0) return paths.join("\n").slice(0, 400)
  }
  return ""
}

function normalizeTurnFileSummary(
  raw?: TurnFileChangeSummary | SessionWorkbenchFileChange[]
): TurnFileChangeSummary | undefined {
  if (!raw) return undefined
  if (Array.isArray(raw)) {
    return raw.length > 0 ? { totalCount: raw.length, files: raw } : undefined
  }
  const files = Array.isArray(raw.files) ? raw.files : []
  const totalCount = Math.max(files.length, Number(raw.totalCount) || 0)
  if (totalCount <= 0) return undefined
  return { totalCount, truncated: raw.truncated, files }
}

function normalizeSessionAttachments(raw: unknown): SessionMessageAttachment[] {
  if (!Array.isArray(raw)) return []
  const list: SessionMessageAttachment[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const relativePath = readStr(rec.relativePath) || readStr(rec.path)
    const originalName = readStr(rec.originalName) || readStr(rec.name) || relativePath.split("/").pop() || "附件"
    if (!relativePath && !originalName) continue
    const mimeType = readStr(rec.mimeType) || readStr(rec.contentType) || "application/octet-stream"
    const rawKind = readStr(rec.kind)
    const isImg =
      rawKind === "image" ||
      mimeType.toLowerCase().startsWith("image/") ||
      /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(originalName)
    list.push({
      id: readStr(rec.id) || `att-${i}-${originalName}`,
      originalName,
      mimeType,
      size: typeof rec.size === "number" && Number.isFinite(rec.size) ? rec.size : 0,
      kind: isImg ? "image" : "file",
      relativePath,
      absolutePath: readStr(rec.absolutePath) || undefined,
    })
  }
  return list
}

export function mergeSubagentLists(
  existing: SessionSubagentItem[],
  incoming: SessionSubagentItem[],
  limit = 100
): SessionSubagentItem[] {
  if (incoming.length === 0) return existing
  const byId = new Map<string, SessionSubagentItem>()
  for (const agent of existing) byId.set(agent.id, agent)
  for (const agent of incoming) {
    if (!agent.id) continue
    const prev = byId.get(agent.id)
    if (prev) {
      if (
        typeof prev.revision === "number" &&
        typeof agent.revision === "number" &&
        agent.revision < prev.revision
      ) {
        continue
      }
      if (
        typeof prev.revision !== "number" &&
        typeof agent.revision !== "number" &&
        prev.updatedAt &&
        agent.updatedAt &&
        Date.parse(agent.updatedAt) < Date.parse(prev.updatedAt)
      ) {
        continue
      }
      byId.set(agent.id, {
        ...prev,
        ...agent,
        name: agent.name || prev.name,
        role: agent.role || prev.role,
        model: agent.model || prev.model,
        task: agent.task || prev.task,
        turnStartedAt: agent.turnStartedAt || prev.turnStartedAt,
        toolCallCount:
          typeof agent.toolCallCount === "number"
            ? Math.max(prev.toolCallCount ?? 0, agent.toolCallCount)
            : prev.toolCallCount,
      })
    } else {
      byId.set(agent.id, agent)
    }
  }
  const all = Array.from(byId.values())
  return all.length > limit ? all.slice(-limit) : all
}

function normalizeSubagentStatus(raw: string): SessionSubagentItem["status"] {
  const s = raw.trim()
  if (s === "inProgress" || s === "in_progress" || s === "running" || s === "starting") {
    return "running"
  }
  if (s === "waitingApproval" || s === "waiting-approval" || s === "waiting_approval") {
    return "waitingApproval"
  }
  if (s === "interrupted" || s === "cancelled" || s === "canceled") return "interrupted"
  if (s === "completed" || s === "done" || s === "success") return "completed"
  if (s === "failed" || s === "error") return "failed"
  return "pending"
}

function parseSubagentsPayload(rawAgents: unknown, fallbackTs: string): SessionSubagentItem[] {
  if (!Array.isArray(rawAgents)) return []
  const out: SessionSubagentItem[] = []
  for (const raw of rawAgents) {
    if (!raw || typeof raw !== "object") continue
    const rec = raw as Record<string, unknown>
    const id = readStr(rec.id) || readStr(rec.threadId)
    if (!id) continue
    out.push({
      id,
      name: readStr(rec.name) || readStr(rec.role) || `子 Agent ${id.slice(0, 6)}`,
      status: normalizeSubagentStatus(readStr(rec.status)),
      revision: typeof rec.revision === "number" ? rec.revision : undefined,
      role: readStr(rec.role) || undefined,
      model: readStr(rec.model) || undefined,
      task: readStr(rec.task) || undefined,
      summary: readStr(rec.summary) || undefined,
      result: readStr(rec.result) || undefined,
      error: readStr(rec.error) || undefined,
      threadId: readStr(rec.threadId) || undefined,
      turnId: readStr(rec.turnId) || undefined,
      parentTurnId: readStr(rec.parentTurnId) || undefined,
      turnStartedAt: readStr(rec.turnStartedAt) || undefined,
      activitySummary: readStr(rec.activitySummary) || undefined,
      toolCallCount: typeof rec.toolCallCount === "number" ? rec.toolCallCount : undefined,
      updatedAt: readStr(rec.updatedAt) || fallbackTs || undefined,
    })
  }
  return out
}

function isActiveSessionStatus(status?: string): boolean {
  return status === "running" || status === "starting" || status === "waiting-approval"
}

export interface ParsedSessionError {
  message: string
  code?: string
  detail?: string
}

const MAX_ERROR_JSON_PARSE_CHARS = 16_384
const MAX_ERROR_MESSAGE_CHARS = 1_200
const MAX_ERROR_DETAIL_CHARS = 4_000

function tryParseNestedJson(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > MAX_ERROR_JSON_PARSE_CHARS) return null
  if (
    !(trimmed.startsWith("{") && trimmed.endsWith("}")) &&
    !(trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return null
  }
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

function formatErrorRawDetail(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  const parsed = tryParseNestedJson(trimmed)
  if (parsed && typeof parsed === "object") {
    try {
      return JSON.stringify(parsed, null, 2).slice(0, MAX_ERROR_DETAIL_CHARS)
    } catch {
      return trimmed.slice(0, MAX_ERROR_DETAIL_CHARS)
    }
  }
  return trimmed.slice(0, MAX_ERROR_DETAIL_CHARS)
}

function readErrorCode(rec: Record<string, unknown>): string | undefined {
  const code = rec.code ?? rec.status ?? rec.statusCode
  if (typeof code === "number" && Number.isFinite(code)) return String(code)
  if (typeof code === "string" && code.trim()) return code.trim().slice(0, 64)
  const errType = readStr(rec.type) || readStr(rec.codexErrorInfo)
  if (errType && errType !== "other") return errType.slice(0, 64)
  return undefined
}

/**
 * 统一从 Codex / Claude / ACP / Gateway 各类错误载荷中提取可读摘要与可选错误码，
 * 自动解包双层 JSON 报文（例如 `{"error":{"code":"3051","message":"..."}}`）。
 */
export function parseSessionErrorDetails(
  raw: unknown,
  fallbackRaw?: string,
  depth = 0
): ParsedSessionError | null {
  if (depth > 4 || raw === null || raw === undefined) return null

  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const nested = tryParseNestedJson(trimmed)
    if (nested && typeof nested === "object") {
      const inner = parseSessionErrorDetails(nested, fallbackRaw || trimmed, depth + 1)
      if (inner) return inner
    }
    const detail = fallbackRaw ? formatErrorRawDetail(fallbackRaw) : undefined
    return {
      message: trimmed.slice(0, MAX_ERROR_MESSAGE_CHARS),
      ...(detail && detail !== trimmed ? { detail } : {}),
    }
  }

  if (typeof raw !== "object" || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const ownCode = readErrorCode(rec)
  const ownDetail =
    fallbackRaw ||
    (() => {
      try {
        const serialized = JSON.stringify(rec)
        return serialized.length <= MAX_ERROR_JSON_PARSE_CHARS
          ? serialized
          : serialized.slice(0, MAX_ERROR_JSON_PARSE_CHARS)
      } catch {
        return ""
      }
    })()

  // 优先向内解包嵌套的 `error` 字段（如 `{ error: { message: "{...}" } }`）。
  if (rec.error !== undefined && rec.error !== null) {
    const nested = parseSessionErrorDetails(rec.error, ownDetail, depth + 1)
    if (nested) {
      const additional = readStr(rec.additionalDetails)
      const mergedMessage =
        additional && !nested.message.includes(additional)
          ? `${nested.message}\n${additional}`
          : nested.message
      const formattedDetail =
        nested.detail || (ownDetail ? formatErrorRawDetail(ownDetail) : undefined)
      return {
        message: mergedMessage.slice(0, MAX_ERROR_MESSAGE_CHARS),
        code: nested.code || ownCode,
        ...(formattedDetail && formattedDetail !== mergedMessage
          ? { detail: formattedDetail }
          : {}),
      }
    }
  }

  const msgText =
    readStr(rec.message) ||
    readStr(rec.detail) ||
    readStr(rec.text) ||
    readStr(rec.reason) ||
    readStr(rec.chunk)
  if (msgText) {
    const nested = parseSessionErrorDetails(msgText, ownDetail, depth + 1)
    if (nested) {
      const additional = readStr(rec.additionalDetails)
      const mergedMessage =
        additional && !nested.message.includes(additional)
          ? `${nested.message}\n${additional}`
          : nested.message
      const formattedDetail =
        nested.detail || (ownDetail ? formatErrorRawDetail(ownDetail) : undefined)
      return {
        message: mergedMessage.slice(0, MAX_ERROR_MESSAGE_CHARS),
        code: nested.code || ownCode,
        ...(formattedDetail && formattedDetail !== mergedMessage
          ? { detail: formattedDetail }
          : {}),
      }
    }
  }

  return null
}

/** 基于 FNV-1a 生成确定性短指纹，避免无显式 ID 事件在滑窗截断后回退数组下标导致 key 漂移。 */
function stableTimelineFingerprint(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

function getExplicitEventKey(entry: RawSessionEventEntry): string {
  const id = readStr(entry.id)
  if (id) return id
  if (typeof entry.seq === "number" && Number.isFinite(entry.seq)) return `seq-${entry.seq}`
  if (typeof entry.sequence === "number" && Number.isFinite(entry.sequence)) {
    return `seq-${entry.sequence}`
  }
  return ""
}

function resolveEventStableKey(
  entry: RawSessionEventEntry,
  type: string,
  ts: string,
  payload: Record<string, unknown>,
  occurrenceMap: Map<string, number>
): string {
  const explicit = getExplicitEventKey(entry)
  if (explicit) return explicit

  const jp =
    payload.jsonPayload && typeof payload.jsonPayload === "object"
      ? (payload.jsonPayload as Record<string, unknown>)
      : null
  const item =
    jp?.item && typeof jp.item === "object" ? (jp.item as Record<string, unknown>) : null
  const sample =
    readStr(payload.eventType) ||
    readStr(payload.status) ||
    readStr(item?.id) ||
    readStr(jp?.itemId) ||
    readStr(payload.turnId) ||
    readStr(jp?.turnId) ||
    readStr(payload.prompt) ||
    readStr(payload.text) ||
    readStr(payload.chunk)
  const base = `${type}|${ts}|${sample.length}|${stableTimelineFingerprint(sample.slice(0, 512))}`
  const count = occurrenceMap.get(base) ?? 0
  occurrenceMap.set(base, count + 1)
  return count === 0 ? base : `${base}#${count}`
}

/**
 * 完整解析 Gateway 会话事件流，兼容 Codex / Antigravity ACP / Claude Code / Pi Agent 全协议：
 * - session-user-input / item.type=userMessage -> 用户气泡（含图片与文件附件）
 * - item.type=agentMessage + 活跃 item/agentMessage/delta -> 助手 Markdown 正文
 * - item.type=commandExecution / dynamicToolCall / toolCall / mcpToolCall / fileChange / reasoning
 *   与 item/reasoning/completed -> 归并折叠到执行过程 Trace（按 item.id 原地更新状态与耗时）
 * - 终态错误事件（error / turn/completed failed / session-finished failed）-> 独立错误卡片（按 turnId 去重）
 * - 将逐轮 turnFileChanges / turnFileCounts / turnSpeed 附着到每轮最终回答上
 * - 在 turn/completed、session-finished、后续消息到达或会话非运行态时强制收口残留 running 步骤
 */
export function buildSessionTimeline(
  events: RawSessionEventEntry[],
  extras: {
    turnFileChanges?: Record<string, TurnFileChangeSummary | SessionWorkbenchFileChange[]>
    turnFileCounts?: Record<string, number>
    sessionStatus?: string
  } = {}
): {
  items: TimelineRenderItem[]
  metrics: SessionLiveMetrics
} {
  const items: TimelineRenderItem[] = []
  let activeTrace: TimelineRenderItem | null = null
  let currentTurnId = ""
  let pendingTurnStartedAt = ""
  const userItemByDedup = new Map<string, TimelineRenderItem>()
  const agentMsgByItemId = new Map<string, TimelineRenderItem>()
  const errorItemByTurnId = new Map<string, TimelineRenderItem>()
  const streamingMsgByItemId = new Map<string, string>()
  const streamingReasonByItemId = new Map<string, string>()
  const turnSpeedByTurnId = new Map<string, number>()
  const fallbackTurnFiles = new Map<string, Map<string, SessionWorkbenchFileChange>>()

  const metrics: SessionLiveMetrics = {
    contextUsedTokens: 0,
    contextWindow: 0,
    totalTokens: 0,
    planSteps: [],
    planExplanation: "",
    planActive: false,
    subagents: [],
  }
  const planItemById = new Map<string, TimelineRenderItem>()
  const memoryCapturedByTurn = new Map<string, MemoryTurnCapturedEvent>()
  let lastCapturedFallback: MemoryTurnCapturedEvent | null = null
  const fallbackOccurrence = new Map<string, number>()
  const userKeyOccurrence = new Map<string, number>()
  let planGroupSeq = 0
  let currentPlanKey = ""

  const normalizePlanSteps = (raw: unknown): SessionPlanStep[] => {
    if (!Array.isArray(raw)) return []
    return raw
      .map((s) => {
        if (!s || typeof s !== "object") return null
        const rec = s as Record<string, unknown>
        const label = readStr(rec.step) || readStr(rec.title) || readStr(rec.content)
        if (!label) return null
        const st = readStr(rec.status) || "pending"
        const normalized =
          st === "inProgress" || st === "in_progress"
            ? "in_progress"
            : st === "completed" || st === "done"
              ? "completed"
              : "pending"
        return { step: label, status: normalized }
      })
      .filter((s): s is SessionPlanStep => Boolean(s))
  }

  const upsertPlanUpdate = (
    rawSteps: unknown,
    explanation: string | undefined,
    ts: string,
    turnId?: string
  ) => {
    const steps = normalizePlanSteps(rawSteps)
    if (steps.length === 0) return
    const allCompleted = steps.every((s) => s.status === "completed")
    const resolvedTurnId = turnId || currentTurnId || undefined
    const planKey = resolvedTurnId
      ? `plan-${resolvedTurnId}`
      : currentPlanKey || `plan-seq-${++planGroupSeq}`
    currentPlanKey = planKey

    metrics.planSteps = steps
    if (typeof explanation === "string") {
      metrics.planExplanation = explanation
    }
    metrics.planActive = !allCompleted
    metrics.activePlanId = !allCompleted ? planKey : undefined

    const existing = planItemById.get(planKey)
    if (existing) {
      existing.planSteps = steps
      if (typeof explanation === "string") existing.planExplanation = explanation
      existing.planCompleted = allCompleted
      if (ts) existing.timestamp = ts
      return
    }
    flushTrace(ts)
    const node: TimelineRenderItem = {
      id: planKey,
      kind: "plan",
      content: "",
      timestamp: ts,
      turnId: resolvedTurnId,
      planSteps: steps,
      planExplanation: explanation || "",
      planCompleted: allCompleted,
    }
    planItemById.set(planKey, node)
    items.push(node)
  }

  const settleTraceSteps = (trace: TimelineRenderItem | null, endTs?: string) => {
    if (!trace || !trace.steps) return
    for (const step of trace.steps) {
      if (step.status === "running") {
        step.status = "done"
      }
    }
    if (endTs) {
      trace.endedAt = endTs
    } else if (!trace.endedAt) {
      trace.endedAt = trace.steps[trace.steps.length - 1]?.timestamp || trace.startedAt || trace.timestamp
    }
  }

  const flushTrace = (endTs?: string) => {
    if (activeTrace && activeTrace.steps && activeTrace.steps.length > 0) {
      // 一旦该执行流水被后续回复或新提问截断，其中未显式完成的历史步骤应统一收口，防止永久转圈。
      settleTraceSteps(activeTrace, endTs)
      items.push(activeTrace)
    }
    activeTrace = null
  }

  const settleActiveTrace = (endTs?: string, markFailed = false) => {
    const trace = activeTrace
    if (!trace) return
    if (markFailed) trace.traceFailed = true
    settleTraceSteps(trace, endTs)
  }

  const pushRemainingActiveTrace = (forceSettle: boolean) => {
    const trace = activeTrace
    if (trace && trace.steps && trace.steps.length > 0) {
      if (forceSettle) settleTraceSteps(trace)
      items.push(trace)
    }
    activeTrace = null
  }

  const upsertTraceStep = (step: TimelineTraceStep, turnId?: string) => {
    if (!step.title.trim()) return
    if (!activeTrace) {
      const startTs = pendingTurnStartedAt || step.timestamp
      pendingTurnStartedAt = ""
      activeTrace = {
        id: `trace-${step.id}`,
        kind: "trace",
        content: "",
        timestamp: step.timestamp || startTs,
        startedAt: startTs || step.timestamp,
        endedAt: step.timestamp || startTs,
        turnId: turnId || currentTurnId || undefined,
        steps: [],
      }
    } else {
      if (turnId && !activeTrace.turnId) {
        activeTrace.turnId = turnId
      }
      if (step.timestamp) {
        if (!activeTrace.startedAt) activeTrace.startedAt = step.timestamp
        activeTrace.endedAt = step.timestamp
      }
    }
    const existing = activeTrace.steps!.find((s) => s.id === step.id)
    if (existing) {
      existing.title = step.title
      if (step.detail) existing.detail = step.detail
      existing.status = step.status
      if (step.timestamp) existing.timestamp = step.timestamp
    } else {
      activeTrace.steps!.push(step)
    }
  }

  const pushUserMessage = (
    id: string,
    text: string,
    ts: string,
    turnId?: string,
    attachments: SessionMessageAttachment[] = [],
    hasExplicitId = true,
    officePlanMode = false,
    quote?: MessageQuoteRef,
    quoteMessageId?: string
  ) => {
    const clean = text.trim()
    if (!clean && attachments.length === 0) return
    const resolvedQuoteId = (quoteMessageId || ts || "").trim() || undefined
    const dedup = `${ts.slice(0, 16)}:${clean.slice(0, 100)}`
    const prev = userItemByDedup.get(dedup)
    if (prev) {
      if (attachments.length > 0 && (!prev.attachments || prev.attachments.length === 0)) {
        prev.attachments = attachments
      }
      if (officePlanMode) prev.officePlanMode = true
      if (quote && !prev.quote) prev.quote = quote
      if (resolvedQuoteId && !prev.quoteMessageId) prev.quoteMessageId = resolvedQuoteId
      return
    }
    flushTrace(ts)
    pendingTurnStartedAt = ts || ""
    currentPlanKey = ""
    metrics.planActive = false
    metrics.activePlanId = undefined

    // 无显式事件 ID 时按时间戳+正文长度+内容哈希生成滑窗稳定键，避免新事件推入时下标偏移卸载 Prompt 卡片
    let resolvedId = id
    if (!hasExplicitId) {
      const baseSig = `${ts}|${clean.length}|${stableTimelineFingerprint(clean)}`
      const seenCount = userKeyOccurrence.get(baseSig) ?? 0
      userKeyOccurrence.set(baseSig, seenCount + 1)
      resolvedId = seenCount === 0 ? baseSig : `${baseSig}#${seenCount}`
    }

    const node: TimelineRenderItem = {
      id: `u-${resolvedId}`,
      kind: "user",
      content: clean,
      timestamp: ts,
      turnId: turnId || currentTurnId || undefined,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(officePlanMode ? { officePlanMode: true } : {}),
      ...(quote ? { quote } : {}),
      ...(resolvedQuoteId ? { quoteMessageId: resolvedQuoteId } : {}),
    }
    userItemByDedup.set(dedup, node)
    items.push(node)
  }

  const pushAssistantMessage = (
    itemId: string,
    text: string,
    ts: string,
    streaming = false,
    turnId?: string,
    quoteMessageId?: string
  ) => {
    const clean = text.trim()
    if (!clean) return
    const resolvedTurnId = turnId || currentTurnId || undefined
    const resolvedQuoteId = (quoteMessageId || resolvedTurnId || ts || "").trim() || undefined
    const existing = agentMsgByItemId.get(itemId)
    if (existing) {
      existing.content = clean
      existing.streaming = streaming
      if (ts) existing.timestamp = ts
      if (resolvedTurnId) existing.turnId = resolvedTurnId
      if (resolvedQuoteId && !existing.quoteMessageId) {
        existing.quoteMessageId = resolvedQuoteId
      }
      return
    }
    flushTrace(ts)
    const node: TimelineRenderItem = {
      id: `a-${itemId}`,
      kind: "assistant",
      content: clean,
      timestamp: ts,
      streaming,
      turnId: resolvedTurnId,
      ...(resolvedQuoteId ? { quoteMessageId: resolvedQuoteId } : {}),
    }
    agentMsgByItemId.set(itemId, node)
    items.push(node)
  }

  const parseFailoverNotice = (
    jp: Record<string, unknown>
  ): { message: string; tone: "info" | "warning" } | null => {
    const explicitMessage = readStr(jp.message)
    const fromLabel = readStr(jp.fromAccountLabel) || readStr(jp.fromAccountId)
    const toLabel = readStr(jp.toAccountLabel) || readStr(jp.toAccountId)
    const exhausted = jp.exhausted === true
    const retried = jp.retried !== false
    let message = explicitMessage
    if (!message) {
      if (exhausted) {
        const provider =
          readStr(jp.provider) === "antigravity" ? "Antigravity" : "Codex"
        const nextLabel = readStr(jp.nextAvailableAccountLabel)
        const nextAt = readStr(jp.nextAvailableAt)
        message = nextLabel
          ? nextAt
            ? `当前所有 ${provider} 账号均已达额度上限，最快可用账号「${nextLabel}」预计 ${nextAt} 恢复`
            : `当前所有 ${provider} 账号均已达额度上限，最快可用账号「${nextLabel}」待恢复`
          : `当前所有 ${provider} 账号均已达额度上限，请稍后再试`
      } else if (fromLabel && toLabel) {
        message = retried
          ? `账号「${fromLabel}」额度受限，已自动切换至「${toLabel}」继续`
          : `账号「${fromLabel}」额度受限，已切换默认账号为「${toLabel}」`
      }
    }
    if (!message) return null
    return {
      message,
      tone: exhausted || !retried ? "warning" : "info",
    }
  }

  const pushSystemNotice = (
    fallbackKey: string,
    message: string,
    tone: "info" | "warning",
    ts: string,
    turnId?: string
  ) => {
    const clean = message.trim()
    if (!clean) return
    const last = items[items.length - 1]
    if (last && last.kind === "system" && last.content === clean) {
      return
    }
    flushTrace(ts)
    items.push({
      id: `sys-${fallbackKey}`,
      kind: "system",
      content: clean,
      systemTone: tone,
      timestamp: ts,
      turnId: turnId || currentTurnId || undefined,
    })
  }

  const pushErrorItem = (
    fallbackKey: string,
    parsed: ParsedSessionError,
    ts: string,
    turnId?: string
  ) => {
    const clean = parsed.message.trim()
    if (!clean) return
    const resolvedTurnId = turnId || currentTurnId || undefined
    if (resolvedTurnId) {
      const existing = errorItemByTurnId.get(resolvedTurnId)
      if (existing) {
        existing.content = clean
        if (parsed.code) existing.errorCode = parsed.code
        if (parsed.detail && parsed.detail !== clean) existing.errorDetail = parsed.detail
        if (ts) existing.timestamp = ts
        return
      }
    }
    settleActiveTrace(ts, true)
    flushTrace(ts)
    const node: TimelineRenderItem = {
      id: `err-${resolvedTurnId || fallbackKey}`,
      kind: "error",
      content: clean,
      ...(parsed.code ? { errorCode: parsed.code } : {}),
      ...(parsed.detail && parsed.detail !== clean ? { errorDetail: parsed.detail } : {}),
      timestamp: ts,
      turnId: resolvedTurnId,
    }
    if (resolvedTurnId) errorItemByTurnId.set(resolvedTurnId, node)
    items.push(node)
  }

  const recordFallbackFileChange = (turnId: string, item: Record<string, unknown>) => {
    if (!turnId) return
    const changes = Array.isArray(item.changes) ? item.changes : []
    for (const ch of changes) {
      if (!ch || typeof ch !== "object") continue
      const rec = ch as Record<string, unknown>
      const filePath = readStr(rec.path) || readStr(rec.filePath)
      if (!filePath) continue
      let map = fallbackTurnFiles.get(turnId)
      if (!map) {
        map = new Map()
        fallbackTurnFiles.set(turnId, map)
      }
      const kind = readStr(rec.kind) || readStr(rec.status) || "modified"
      map.set(filePath, {
        path: filePath,
        status: kind === "create" ? "added" : kind === "delete" ? "deleted" : kind,
        insertions: typeof rec.insertions === "number" ? rec.insertions : undefined,
        deletions: typeof rec.deletions === "number" ? rec.deletions : undefined,
      })
    }
  }

  for (let i = 0; i < events.length; i++) {
    const entry = events[i]
    const msg = entry?.message
    if (!msg) continue
    const type = readStr(msg.type)
    const ts = readStr(msg.timestamp)
    const payload = (msg.payload || {}) as Record<string, unknown>
    const explicitKey = getExplicitEventKey(entry)
    const key = explicitKey || resolveEventStableKey(entry, type, ts, payload, fallbackOccurrence)

    if (
      type === "session-user-input" ||
      type === "user-input" ||
      type === "session-input" ||
      payload.role === "user"
    ) {
      const text =
        readStr(payload.prompt) ||
        readStr(payload.text) ||
        extractTextFromBlocks(payload.content)
      const attachments = normalizeSessionAttachments(payload.attachments)
      const quote = parseMessageQuoteRef(payload.quote) ?? undefined
      const authoritativeUserQuoteId =
        readStr(payload.clientUserMessageId) || readStr(msg.requestId) || ts
      pushUserMessage(
        key,
        text,
        ts,
        undefined,
        attachments,
        Boolean(explicitKey),
        payload.officePlanMode === true,
        quote,
        authoritativeUserQuoteId
      )
      continue
    }

    if (type === "session-returned-attachments") {
      const parsedAttachments = parseSessionReturnedAttachments(payload.attachments)
      if (parsedAttachments.length > 0) {
        const eventTurnId = readStr(payload.turnId) || currentTurnId || undefined
        const truncatedCount =
          typeof payload.truncatedCount === "number" &&
          Number.isFinite(payload.truncatedCount) &&
          payload.truncatedCount > 0
            ? Math.floor(payload.truncatedCount)
            : 0
        // 优先挂载到同回合最后一条助手消息，无同回合时挂载到最近一条助手消息
        let target: TimelineRenderItem | undefined
        if (eventTurnId) {
          for (let j = items.length - 1; j >= 0; j--) {
            if (items[j].kind === "assistant" && items[j].turnId === eventTurnId) {
              target = items[j]
              break
            }
          }
        }
        if (!target) {
          for (let j = items.length - 1; j >= 0; j--) {
            if (items[j].kind === "assistant") {
              target = items[j]
              break
            }
          }
        }
        if (target) {
          target.returnedAttachments = parsedAttachments
          if (truncatedCount > 0) {
            target.returnedAttachmentsTruncatedCount = truncatedCount
          }
        } else {
          items.push({
            id: `a-ret-${eventTurnId || key}`,
            kind: "assistant",
            content: "",
            timestamp: ts,
            turnId: eventTurnId,
            returnedAttachments: parsedAttachments,
            ...(truncatedCount > 0
              ? { returnedAttachmentsTruncatedCount: truncatedCount }
              : {}),
          })
        }
      }
      continue
    }

    if (type === "session-finished" || type === "session-status") {
      const st = readStr(payload.status)
      if (st && !isActiveSessionStatus(st)) {
        settleActiveTrace(ts, st === "failed")
        metrics.planActive = false
        metrics.activePlanId = undefined
        for (const msgNode of agentMsgByItemId.values()) {
          msgNode.streaming = false
        }
        if (st === "failed") {
          const sessionObj =
            payload.session && typeof payload.session === "object"
              ? (payload.session as Record<string, unknown>)
              : null
          const parsed =
            parseSessionErrorDetails(payload.error) ||
            parseSessionErrorDetails(payload.message) ||
            (sessionObj ? parseSessionErrorDetails(sessionObj.error) : null)
          if (parsed) {
            pushErrorItem(key, parsed, ts, currentTurnId || undefined)
          }
        }
      }
      continue
    }

    if (type === "session-plan-updated") {
      upsertPlanUpdate(
        payload.steps ?? payload.plan,
        typeof payload.explanation === "string" ? payload.explanation : undefined,
        ts,
        readStr(payload.turnId) || currentTurnId || undefined
      )
      continue
    }

    if (type === "session-subagents-updated") {
      const parsed = parseSubagentsPayload(payload.agents, ts)
      if (parsed.length > 0) {
        metrics.subagents = mergeSubagentLists(metrics.subagents, parsed)
      }
      continue
    }

    if (type === "approval-resolved") {
      const ap = (payload.approval || {}) as Record<string, unknown>
      const decision = readStr(payload.decision)
      const label = formatApprovalResolvedLabel(ap, readStr)
      upsertTraceStep({
        id: `ap-${readStr(ap.id) || key}`,
        kind: "approval",
        title: `审批结果（${decision === "rejected" ? "已拒绝" : "已允许"}）：${label.slice(0, 72)}`,
        status: decision === "rejected" ? "error" : "done",
        timestamp: ts,
      })
      continue
    }

    if (type === "session-memory-captured") {
      const cap = payload as unknown as MemoryTurnCapturedEvent
      if (cap && (Array.isArray(cap.capturedEntries) || Array.isArray(cap.pendingProposals))) {
        const targetTurnId = readStr(cap.turnId) || currentTurnId
        if (targetTurnId) {
          memoryCapturedByTurn.set(targetTurnId, cap)
        } else {
          lastCapturedFallback = cap
        }
      }
      continue
    }

    if (type !== "session-output") continue

    const stream = readStr(payload.stream)
    const eventType = readStr(payload.eventType)
    const jp = (payload.jsonPayload || {}) as Record<string, unknown>
    const turnObj = (jp.turn || null) as Record<string, unknown> | null
    const eventTurnId =
      readStr(jp.turnId) ||
      readStr(payload.turnId) ||
      (turnObj ? readStr(turnObj.id) : "") ||
      ""
    if (eventTurnId) currentTurnId = eventTurnId

    if (eventType === "turn/started") {
      if (ts) pendingTurnStartedAt = ts
      continue
    }
    if (eventType === "account/failover") {
      const parsed = parseFailoverNotice(jp)
      if (parsed) {
        pushSystemNotice(
          key,
          parsed.message,
          parsed.tone,
          ts,
          eventTurnId || currentTurnId || undefined
        )
      }
      continue
    }
    if (eventType === "turn/plan/updated") {
      upsertPlanUpdate(
        jp.plan ?? jp.steps,
        typeof jp.explanation === "string" ? jp.explanation : undefined,
        ts,
        eventTurnId || currentTurnId || undefined
      )
      continue
    }
    if (eventType === "turn/completed") {
      const turnStatus = turnObj ? readStr(turnObj.status) : readStr(jp.status)
      const isTurnFailed = turnStatus === "failed"
      settleActiveTrace(ts, isTurnFailed)
      metrics.planActive = false
      metrics.activePlanId = undefined
      for (const msgNode of agentMsgByItemId.values()) {
        if (!eventTurnId || msgNode.turnId === eventTurnId) {
          msgNode.streaming = false
        }
      }
      if (isTurnFailed) {
        const parsed =
          parseSessionErrorDetails(turnObj?.error) ||
          parseSessionErrorDetails(jp.error) ||
          parseSessionErrorDetails(jp.message) || { message: "本轮执行失败，请重试。" }
        pushErrorItem(key, parsed, ts, eventTurnId || currentTurnId || undefined)
      }
      continue
    }

    // 上下文窗口与 Token 统计
    if (eventType === "thread/contextUsage/updated") {
      const cu = (jp.contextUsage || {}) as Record<string, unknown>
      if (typeof cu.usedTokens === "number") metrics.contextUsedTokens = cu.usedTokens
      if (typeof cu.modelContextWindow === "number") metrics.contextWindow = cu.modelContextWindow
      continue
    }
    if (eventType === "thread/tokenUsage/updated") {
      const tu = (jp.tokenUsage || {}) as Record<string, unknown>
      const total = (tu.total || tu) as Record<string, unknown>
      const last = (tu.last || {}) as Record<string, unknown>
      if (typeof total.totalTokens === "number") metrics.totalTokens = total.totalTokens
      if (typeof tu.modelContextWindow === "number" && tu.modelContextWindow > 0) {
        metrics.contextWindow = tu.modelContextWindow
      }
      // 旧版 ACP 会把整轮累计复制到 last，不能覆盖当前上下文快照。
      const turn = tu.turnUsage as Record<string, unknown> | undefined
      const legacyAgyTotal = jp.sourceProvider === "antigravity" && turn &&
        last.totalTokens === turn.totalTokens && last.inputTokens === turn.inputTokens &&
        (Number(last.outputTokens) > 0 || Number(last.cachedInputTokens) > 0 ||
          Number(last.reasoningOutputTokens) > 0 ||
          (metrics.contextWindow > 0 && Number(last.totalTokens) > metrics.contextWindow))
      if (typeof tu.contextUsedTokens === "number" && tu.contextUsedTokens > 0) {
        metrics.contextUsedTokens = tu.contextUsedTokens
      } else if (!legacyAgyTotal && typeof last.totalTokens === "number" && last.totalTokens > 0) {
        metrics.contextUsedTokens = last.totalTokens
      }
      const speed = (tu.turnSpeed || null) as Record<string, unknown> | null
      if (
        eventTurnId &&
        speed &&
        typeof speed.tokensPerSecond === "number" &&
        speed.tokensPerSecond > 0
      ) {
        turnSpeedByTurnId.set(eventTurnId, speed.tokensPerSecond)
      }
      continue
    }

    // 流式增量聚合（正在生成中的助手文本与思考文本）
    if (eventType === "item/agentMessage/delta") {
      const turnScope = eventTurnId || currentTurnId
      const rawItemId = readStr(jp.itemId) || readStr(jp.turnId) || `stream-${key}`
      const delta = readStr(payload.chunk) || readStr(jp.delta) || readStr(payload.text)
      if (isLegacyDshReasoningChunk(jp)) {
        if (delta) {
          const reasonId = `reason::${scopeDshItemId(rawItemId, turnScope)}`
          const nextText = (streamingReasonByItemId.get(reasonId) || "") + delta
          streamingReasonByItemId.set(reasonId, nextText)
          upsertTraceStep({
            id: reasonId,
            kind: "reasoning",
            title: "思考过程",
            detail: nextText.slice(-500),
            status: "running",
            timestamp: ts,
          })
        }
        continue
      }
      const itemId = scopeDshItemId(rawItemId, turnScope)
      if (delta) {
        const nextText = (streamingMsgByItemId.get(itemId) || "") + delta
        streamingMsgByItemId.set(itemId, nextText)
        const authoritativeAssistantQuoteId =
          readStr(jp.itemId) || readStr(jp.turnId) || turnScope || readStr(msg.requestId) || ts
        pushAssistantMessage(itemId, nextText, ts, true, turnScope, authoritativeAssistantQuoteId)
      }
      continue
    }
    if (eventType === "item/reasoning/textDelta" || eventType === "item/reasoning/summaryTextDelta") {
      const itemId = readStr(jp.itemId) || readStr(jp.turnId) || `reason-stream-${key}`
      const delta = readStr(payload.chunk) || readStr(jp.delta) || readStr(payload.text)
      if (delta) {
        const nextText = (streamingReasonByItemId.get(itemId) || "") + delta
        streamingReasonByItemId.set(itemId, nextText)
        upsertTraceStep({
          id: itemId,
          kind: "reasoning",
          title: "思考过程",
          detail: nextText.slice(-500),
          status: "running",
          timestamp: ts,
        })
      }
      continue
    }

    // 独立推理完成事件（Antigravity ACP）
    if (eventType === "item/reasoning/completed") {
      const itemId = readStr(jp.itemId) || `reason-${key}`
      const text =
        readStr(jp.text) ||
        readStr(jp.summary) ||
        extractTextFromBlocks(jp.summary) ||
        readStr(payload.text)
      if (text.trim()) {
        streamingReasonByItemId.delete(itemId)
        upsertTraceStep({
          id: itemId,
          kind: "reasoning",
          title: "思考过程",
          detail: text.trim().slice(0, 700),
          status: "done",
          timestamp: ts,
        })
      }
      continue
    }

    // 兼容旧版 DSH 工具输出事件（未伴随 item/completed 时原地收口对应 Trace 步骤）
    const legacyDshToolStep = extractLegacyDshToolDeltaStep(eventType, jp, payload, ts)
    if (legacyDshToolStep) {
      upsertTraceStep(legacyDshToolStep)
      continue
    }

    // 标准结构化 item 事件：item/started、item/updated、item/completed（并兼容旧版 DSH 扁平工具载荷）
    const item = ((jp.item || null) as Record<string, unknown> | null) ?? normalizeLegacyDshFlatToolItem(eventType, jp, key)
    if (item && (eventType === "item/started" || eventType === "item/updated" || eventType === "item/completed")) {
      const itemType = readStr(item.type)
      const turnScope = readStr(item.turnId) || eventTurnId || currentTurnId
      const rawItemId = readStr(item.id) || `item-${key}`
      const itemId =
        itemType === "agentMessage" || itemType === "assistantMessage" || itemType === "message"
          ? scopeDshItemId(rawItemId, turnScope)
          : rawItemId
      const isCompleted = eventType === "item/completed" || readStr(item.status) === "completed"
      const isFailed =
        readStr(item.status) === "failed" ||
        readStr(item.status) === "error" ||
        (typeof item.exitCode === "number" && item.exitCode !== 0)
      const stepStatus: "running" | "error" | "done" = isFailed
        ? "error"
        : isCompleted
          ? "done"
          : "running"

      if (itemType === "userMessage") {
        const text = readStr(item.text) || extractTextFromBlocks(item.content)
        const explicitItemId = readStr(item.id)
        pushUserMessage(
          explicitItemId || key,
          text,
          ts,
          undefined,
          [],
          Boolean(explicitItemId || explicitKey),
          false,
          undefined,
          explicitItemId || readStr(msg.requestId) || ts
        )
        continue
      }

      if (itemType === "agentMessage" || itemType === "assistantMessage" || itemType === "message") {
        const text = readStr(item.text) || extractTextFromBlocks(item.content)
        if (text.trim()) {
          streamingMsgByItemId.delete(itemId)
          const authoritativeAssistantQuoteId =
            readStr(item.id) || turnScope || readStr(msg.requestId) || ts
          pushAssistantMessage(
            itemId,
            text,
            ts,
            !isCompleted,
            turnScope,
            authoritativeAssistantQuoteId
          )
        }
        continue
      }

      if (itemType === "reasoning") {
        const text =
          readStr(item.text) ||
          extractTextFromBlocks(item.summary) ||
          extractTextFromBlocks(item.content)
        if (text.trim()) {
          upsertTraceStep({
            id: itemId,
            kind: "reasoning",
            title: "思考过程",
            detail: text.trim().slice(0, 700),
            status: stepStatus,
            timestamp: ts,
          })
        }
        continue
      }

      if (itemType === "commandExecution") {
        const cmd = readStr(item.command) || readStr(item.title) || "执行命令"
        upsertTraceStep({
          id: itemId,
          kind: "command",
          title: `执行命令：${cmd.slice(0, 100)}`,
          detail: formatToolDetail(item) || undefined,
          status: stepStatus,
          timestamp: ts,
        })
        continue
      }

      if (itemType === "fileChange") {
        const title = readStr(item.title) || "修改文件"
        const tid = readStr(item.turnId) || eventTurnId || currentTurnId
        recordFallbackFileChange(tid, item)
        upsertTraceStep(
          {
            id: itemId,
            kind: "file",
            title,
            detail: formatToolDetail(item) || undefined,
            status: stepStatus,
            timestamp: ts,
          },
          tid
        )
        continue
      }

      if (
        itemType === "dynamicToolCall" ||
        itemType === "toolCall" ||
        itemType === "mcpToolCall" ||
        itemType === "webSearch" ||
        itemType === "collabAgentToolCall"
      ) {
        const label =
          readStr(item.title) ||
          readStr(item.toolName) ||
          readStr(item.name) ||
          readStr(item.query) ||
          itemType
        // 同步提取 collabAgentToolCall 与 Antigravity invoke_subagent 调用为子 Agent 卡片（兼容尚无 session-subagents-updated 的历史/ACP 事件）
        const subMeta =
          item.subagent && typeof item.subagent === "object"
            ? (item.subagent as Record<string, unknown>)
            : null
        const isInvokeSubagent =
          itemType === "collabAgentToolCall" ||
          Boolean(subMeta) ||
          /\binvoke_subagent\b/i.test(label)
        if (isInvokeSubagent) {
          const role = readStr(subMeta?.role) || readStr(item.role)
          const typeName = readStr(subMeta?.typeName)
          const model = readStr(subMeta?.model) || readStr(item.model)
          const promptText = readStr(subMeta?.prompt) || readStr(item.prompt)
          const convId = readStr(subMeta?.conversationId) || readStr(item.threadId)
          const subStatus = normalizeSubagentStatus(
            isFailed ? "failed" : isCompleted ? "completed" : readStr(item.status) || "running"
          )
          const displayName =
            role ||
            (label && !/^Run\s+invoke_subagent$/i.test(label) ? label : "") ||
            `子 Agent #${metrics.subagents.length + 1}`
          metrics.subagents = mergeSubagentLists(metrics.subagents, [
            {
              id: convId || itemId,
              name: displayName,
              status: subStatus,
              role: role || typeName || undefined,
              model: model || undefined,
              task: promptText || undefined,
              summary: promptText ? promptText.slice(0, 180) : undefined,
              turnStartedAt: ts || undefined,
              updatedAt: ts || undefined,
            },
          ])
        }
        upsertTraceStep({
          id: itemId,
          kind: "tool",
          title: label.slice(0, 110),
          detail: formatToolDetail(item) || undefined,
          status: stepStatus,
          timestamp: ts,
        })
        continue
      }
    }

    // 兼容部分直接输出到 assistant stream 或旧事件的文本
    if (
      eventType === "item/agentMessage/completed" ||
      eventType === "assistant_message" ||
      (stream === "assistant" && readStr(payload.text).trim())
    ) {
      const text = readStr(jp.text) || readStr(payload.text)
      if (text.trim()) {
        const authoritativeAssistantQuoteId =
          readStr(jp.itemId) || readStr(jp.turnId) || currentTurnId || readStr(msg.requestId) || ts
        pushAssistantMessage(
          readStr(jp.itemId) || key,
          text,
          ts,
          false,
          undefined,
          authoritativeAssistantQuoteId
        )
      }
      continue
    }

    if (eventType === "error") {
      const parsed =
        parseSessionErrorDetails(jp.error) ||
        parseSessionErrorDetails(jp) ||
        parseSessionErrorDetails(payload.text || payload.chunk)
      if (parsed) {
        if (jp.willRetry === true) {
          upsertTraceStep(
            {
              id: `err-${key}`,
              kind: "error",
              title: parsed.message.slice(0, 120),
              detail: (parsed.detail || parsed.message).slice(0, 1200),
              status: "error",
              timestamp: ts,
            },
            eventTurnId || currentTurnId || undefined
          )
        } else {
          pushErrorItem(key, parsed, ts, eventTurnId || currentTurnId || undefined)
        }
      }
      continue
    }

    if (stream === "stderr") {
      const rawStderr = readStr(payload.text) || readStr(payload.chunk) || readStr(jp.message)
      const parsed = parseSessionErrorDetails(rawStderr)
      if (parsed) {
        upsertTraceStep(
          {
            id: `stderr-${key}`,
            kind: "error",
            title: parsed.message.slice(0, 120),
            detail: (parsed.detail || parsed.message).slice(0, 1200),
            status: "error",
            timestamp: ts,
          },
          eventTurnId || currentTurnId || undefined
        )
      }
    }
  }

  pushRemainingActiveTrace(Boolean(extras.sessionStatus && !isActiveSessionStatus(extras.sessionStatus)))

  // 若会话已离开运行态，兜底收口所有残留 running 步骤、streaming 标记与底栏活跃任务清单。
  if (extras.sessionStatus && !isActiveSessionStatus(extras.sessionStatus)) {
    metrics.planActive = false
    metrics.activePlanId = undefined
    for (const node of items) {
      if (node.kind === "trace") {
        settleTraceSteps(node)
      } else if (node.kind === "assistant" && node.streaming) {
        node.streaming = false
      }
    }
    if (metrics.subagents.length > 0) {
      const terminalStatus =
        extras.sessionStatus === "failed"
          ? "failed"
          : extras.sessionStatus === "cancelled"
            ? "interrupted"
            : "completed"
      metrics.subagents = metrics.subagents.map((ag) =>
        ag.status === "running" || ag.status === "pending" || ag.status === "waitingApproval"
          ? { ...ag, status: terminalStatus }
          : ag
      )
    }
  }

  // 将逐轮改动文件摘要与生成速度附着到每轮的最后一条助手回答（或无回答时附着到最后一条执行流水）
  const lastAssistantByTurn = new Map<string, TimelineRenderItem>()
  const lastTraceByTurn = new Map<string, TimelineRenderItem>()
  for (const node of items) {
    if (!node.turnId) continue
    if (node.kind === "assistant") lastAssistantByTurn.set(node.turnId, node)
    else if (node.kind === "trace") lastTraceByTurn.set(node.turnId, node)
  }

  const allTurnIds = new Set<string>([
    ...lastAssistantByTurn.keys(),
    ...lastTraceByTurn.keys(),
  ])
  for (const tid of allTurnIds) {
    const target = lastAssistantByTurn.get(tid) ?? lastTraceByTurn.get(tid)
    if (!target) continue
    const serverSummary = normalizeTurnFileSummary(extras.turnFileChanges?.[tid])
    if (serverSummary) {
      target.turnFileChanges = serverSummary
    } else {
      const fb = fallbackTurnFiles.get(tid)
      if (fb && fb.size > 0) {
        const files = Array.from(fb.values())
        target.turnFileChanges = { totalCount: files.length, files }
      } else if (extras.turnFileCounts && typeof extras.turnFileCounts[tid] === "number" && extras.turnFileCounts[tid] > 0) {
        target.turnFileCount = extras.turnFileCounts[tid]
      }
    }
    const tps = turnSpeedByTurnId.get(tid)
    if (tps && target.kind === "assistant" && !target.streaming) {
      target.turnSpeedTps = tps
    }
    const captured = memoryCapturedByTurn.get(tid)
    if (captured) {
      target.memoryCapture = captured
    }
  }

  if (lastCapturedFallback) {
    for (let idx = items.length - 1; idx >= 0; idx--) {
      if (items[idx]?.kind === "assistant" || items[idx]?.kind === "trace") {
        if (!items[idx]!.memoryCapture) {
          items[idx]!.memoryCapture = lastCapturedFallback
        }
        break
      }
    }
  }

  return { items, metrics }
}

export interface SessionFileDiffPage {
  path: string
  diff: string
  cursor: number
  nextCursor: number | null
  totalLines: number
  oldLineStart?: number
  newLineStart?: number
  truncated: boolean
  snapshotId?: string
  binary: boolean
}

export interface SessionEventsQueryOptions {
  limit?: number
  before?: string | number | null
  after?: string | number | null
  signal?: AbortSignal
}

const MAX_DIFF_PAGE_LINES = 300

function normalizeFileDiffResponse(
  raw: Record<string, unknown>,
  fallbackPath: string,
  fallbackCursor: number
): SessionFileDiffPage {
  // Gateway /sessions/:id/changes/diff 返回 { diff: SessionFileDiffChunk }；同时兼容平铺结构
  const nested =
    raw.diff && typeof raw.diff === "object" ? (raw.diff as Record<string, unknown>) : raw
  const diffText =
    typeof nested.diff === "string"
      ? nested.diff
      : typeof nested.content === "string"
        ? nested.content
        : Array.isArray(nested.lines)
          ? nested.lines.filter((x): x is string => typeof x === "string").join("\n")
          : ""
  const nextCursorRaw = nested.nextCursor
  const nextCursor =
    typeof nextCursorRaw === "number" && Number.isFinite(nextCursorRaw) ? nextCursorRaw : null
  const cursorRaw = nested.cursor
  const cursor =
    typeof cursorRaw === "number" && Number.isFinite(cursorRaw) ? cursorRaw : fallbackCursor
  const totalLinesRaw = nested.totalLines
  const totalLines =
    typeof totalLinesRaw === "number" && Number.isFinite(totalLinesRaw)
      ? totalLinesRaw
      : diffText
        ? diffText.split("\n").length
        : 0
  const binary =
    nested.binary === true || /^Binary files |^GIT binary patch/m.test(diffText)
  const oldLineStart =
    typeof nested.oldLineStart === "number" &&
    Number.isFinite(nested.oldLineStart) &&
    nested.oldLineStart > 0
      ? Math.floor(nested.oldLineStart)
      : undefined
  const newLineStart =
    typeof nested.newLineStart === "number" &&
    Number.isFinite(nested.newLineStart) &&
    nested.newLineStart > 0
      ? Math.floor(nested.newLineStart)
      : undefined
  return {
    path: typeof nested.path === "string" && nested.path ? nested.path : fallbackPath,
    diff: diffText,
    cursor,
    nextCursor,
    totalLines,
    ...(oldLineStart !== undefined ? { oldLineStart } : {}),
    ...(newLineStart !== undefined ? { newLineStart } : {}),
    truncated: nested.truncated === true || nextCursor !== null,
    snapshotId: typeof nested.snapshotId === "string" ? nested.snapshotId : undefined,
    binary,
  }
}

export const sessionsApi = {
  list: (
    params: {
      limit?: number
      query?: string
      cursor?: string
      includeHidden?: boolean
      signal?: AbortSignal
    } = {}
  ) => {
    const qs = new URLSearchParams()
    qs.set("limit", String(params.limit ?? 500))
    if (params.query?.trim()) qs.set("search", params.query.trim())
    if (params.cursor) qs.set("cursor", params.cursor)
    qs.set("visibility", params.includeHidden ? "all" : "active")
    return requestJson<{
      items: SessionSummaryItem[]
      hasMore?: boolean
      nextCursor?: string | null
      summary?: Record<string, unknown>
    }>(`/sessions?${qs.toString()}`, { signal: params.signal })
  },
  /** 自动续页拉取全部轻量会话列表（单次上限 500，若后端仍有 nextCursor 则自动续页至结束）。 */
  listAll: async (
    params: {
      limit?: number
      query?: string
      includeHidden?: boolean
      signal?: AbortSignal
    } = {}
  ) => {
    const MAX_PAGES = 20
    const pageLimit = params.limit ?? 500
    const allItems: SessionSummaryItem[] = []
    const seenIds = new Set<string>()
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    let summary: Record<string, unknown> | undefined

    for (let page = 0; page < MAX_PAGES; page += 1) {
      if (params.signal?.aborted) break
      const resp = await sessionsApi.list({
        limit: pageLimit,
        query: params.query,
        cursor,
        includeHidden: params.includeHidden,
        signal: params.signal,
      })
      if (page === 0) summary = resp.summary
      if (!Array.isArray(resp.items)) throw new Error("会话列表格式异常")
      const items = resp.items
      for (const item of items) {
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id)
          allItems.push(item)
        }
      }
      const next =
        typeof resp.nextCursor === "string" && resp.nextCursor ? resp.nextCursor : null
      if (!resp.hasMore || !next || seenCursors.has(next)) {
        break
      }
      seenCursors.add(next)
      cursor = next
    }

    return { items: allItems, summary }
  },
  get: (sessionId: string, signal?: AbortSignal) =>
    requestJson<{ session: SessionSummaryItem }>(`/sessions/${encodeURIComponent(sessionId)}`, {
      signal,
    }),
  workbench: (sessionId: string, limit = 180, signal?: AbortSignal) =>
    requestJson<SessionWorkbenchResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/workbench?limit=${limit}`,
      { signal }
    ),
  changes: (
    sessionId: string,
    options: {
      cursor?: string | null
      limit?: number
      query?: string
      status?: string
      signal?: AbortSignal
    } = {}
  ) => {
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)))
    const qs = new URLSearchParams({ limit: String(limit) })
    if (options.cursor && options.cursor.trim()) qs.set("cursor", options.cursor.trim())
    if (options.query && options.query.trim()) qs.set("query", options.query.trim())
    if (options.status && options.status.trim()) qs.set("status", options.status.trim())
    return requestJson<SessionChangesPageResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/changes?${qs.toString()}`,
      { signal: options.signal }
    )
  },
  events: (sessionId: string, options: SessionEventsQueryOptions = {}) => {
    const qs = new URLSearchParams({ limit: String(options.limit ?? 240) })
    if (
      options.before !== undefined &&
      options.before !== null &&
      String(options.before).trim().length > 0
    ) {
      qs.set("before", String(options.before).trim())
    } else if (
      options.after !== undefined &&
      options.after !== null &&
      String(options.after).trim().length > 0
    ) {
      qs.set("after", String(options.after).trim())
    }
    return requestJson<SessionEventsResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/events?${qs.toString()}`,
      { signal: options.signal }
    )
  },
  fileDiff: async (
    sessionId: string,
    filePath: string,
    options: {
      cursor?: number
      limit?: number
      ignoreWhitespace?: boolean
      snapshotId?: string
      signal?: AbortSignal
    } = {}
  ): Promise<SessionFileDiffPage> => {
    const cursor = Math.max(0, Math.floor(options.cursor ?? 0))
    const limit = Math.min(MAX_DIFF_PAGE_LINES, Math.max(1, Math.floor(options.limit ?? MAX_DIFF_PAGE_LINES)))
    const qs = new URLSearchParams({
      path: filePath,
      cursor: String(cursor),
      limit: String(limit),
    })
    if (options.ignoreWhitespace) qs.set("ignoreWhitespace", "true")
    if (options.snapshotId) qs.set("snapshotId", options.snapshotId)
    const raw = await requestJson<Record<string, unknown>>(
      `/sessions/${encodeURIComponent(sessionId)}/changes/diff?${qs.toString()}`,
      { signal: options.signal, timeoutMs: DIFF_READ_TIMEOUT_MS }
    )
    return normalizeFileDiffResponse(raw, filePath, cursor)
  },
  updateRuntimeConfig: (
    sessionId: string,
    patch: {
      model?: string | null
      reasoningEffort?: string | null
      permissionMode?: string
      serviceTier?: string | null
    }
  ) =>
    requestJson<{ session: SessionSummaryItem }>(
      `/sessions/${encodeURIComponent(sessionId)}/runtime-config`,
      {
        method: "POST",
        body: JSON.stringify(patch),
      }
    ),
  create: (input: {
    deferFirstTurn?: boolean
    clientRequestId?: string
    hasAttachments?: boolean
    prompt: string
    provider?: string
    providerConfigId?: string
    model?: string
    reasoningEffort?: string
    serviceTier?: string
    permissionMode?: string
    workspacePath?: string
    sessionType?: "development" | "assistant"
    officePlanMode?: boolean
  }) =>
    requestJson<{ session: SessionSummaryItem }>("/sessions", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  uploadAttachments: async (sessionId: string, files: File[]) => {
    const form = new FormData()
    for (const file of files) {
      form.append("files", file, file.name)
    }
    const payload = await requestFormData<{ attachments?: unknown[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/attachments`,
      form
    )
    return Array.isArray(payload.attachments) ? payload.attachments : []
  },
  fetchImageBlob: (sessionId: string, relativePath: string, preview = true, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ path: relativePath })
    if (preview) qs.set("preview", "1")
    return requestBlob(`/sessions/${encodeURIComponent(sessionId)}/images?${qs.toString()}`, "image/*", signal)
  },
  resolveSessionFileLink: async (
    sessionId: string,
    href: string,
    worktreePath?: string,
    signal?: AbortSignal,
    messageId?: string
  ) => {
    const qs = new URLSearchParams({ href })
    if (messageId?.trim()) qs.set("messageId", messageId.trim())
    if (worktreePath) qs.set("worktreePath", worktreePath)
    const resp = await requestJson<{
      file: {
        relativePath: string
        displayName: string
        size: number
        modifiedAt: string
        worktreePath?: string
        line?: number
        column?: number
        entryType?: "file" | "directory"
        accessMode?: "referenced-readonly"
        rootPath?: string
        scope?: string
        readonly?: boolean
      }
    }>(`/sessions/${encodeURIComponent(sessionId)}/files/resolve?${qs.toString()}`, { signal })
    return resp.file
  },
  readSessionFileText: (
    sessionId: string,
    relativePath: string,
    worktreePath?: string,
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams({ path: relativePath })
    if (worktreePath) qs.set("worktreePath", worktreePath)
    return requestText(
      `/sessions/${encodeURIComponent(sessionId)}/files/content?${qs.toString()}`,
      signal
    )
  },
  statSessionFileSize: (
    sessionId: string,
    relativePath: string,
    worktreePath?: string,
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams({ path: relativePath })
    if (worktreePath) qs.set("worktreePath", worktreePath)
    return requestHeadContentLength(
      `/sessions/${encodeURIComponent(sessionId)}/files/download?${qs.toString()}`,
      signal
    )
  },
  downloadSessionFileBlob: (
    sessionId: string,
    relativePath: string,
    worktreePath?: string,
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams({ path: relativePath })
    if (worktreePath) qs.set("worktreePath", worktreePath)
    return requestBlob(
      `/sessions/${encodeURIComponent(sessionId)}/files/download?${qs.toString()}`,
      "*/*",
      signal
    )
  },
  sendTurn: (
    sessionId: string,
    prompt: string,
    isRunning = false,
    attachments: unknown[] = [],
    options?: {
      officePlanMode?: boolean
      deliveryMode?: SessionSteerDeliveryMode
      quote?: MessageQuoteRef
    }
  ) =>
    requestJson<{
      ok?: boolean
      session?: SessionSummaryItem
      queuedInput?: QueuedInputSummary
    }>(
      `/sessions/${encodeURIComponent(sessionId)}/${isRunning ? "steer" : "turns"}`,
      {
        method: "POST",
        body: JSON.stringify({
          prompt,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(options?.officePlanMode === true ? { officePlanMode: true } : {}),
          ...(isRunning && options?.deliveryMode ? { deliveryMode: options.deliveryMode } : {}),
          ...(options?.quote ? { quote: options.quote } : {}),
        }),
      }
    ),
  cancelQueuedInput: async (sessionId: string, queueId: string) => {
    const res = await requestJson<{ cancelled?: boolean; queue?: unknown[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/queued-inputs/${encodeURIComponent(queueId)}`,
      { method: "DELETE" }
    )
    const queue: QueuedInputSummary[] = []
    if (Array.isArray(res?.queue)) {
      for (const entry of res.queue) {
        const parsed = parseQueuedInputSummary(entry)
        if (parsed) queue.push(parsed)
      }
    }
    return { cancelled: res?.cancelled !== false, queue }
  },
  sendQueuedInputNow: async (sessionId: string, queueId: string) => {
    const res = await requestJson<{
      session?: SessionSummaryItem
      queue?: unknown[]
    }>(
      `/sessions/${encodeURIComponent(sessionId)}/queued-inputs/${encodeURIComponent(queueId)}/send-now`,
      { method: "POST" }
    )
    const queue: QueuedInputSummary[] = []
    if (Array.isArray(res?.queue)) {
      for (const entry of res.queue) {
        const parsed = parseQueuedInputSummary(entry)
        if (parsed) queue.push(parsed)
      }
    }
    return { session: res?.session, queue }
  },
  interrupt: (sessionId: string) =>
    requestJson<{ ok?: boolean }>(`/sessions/${encodeURIComponent(sessionId)}/interrupt`, {
      method: "POST",
    }),
  subagentEvents: (sessionId: string, threadId: string, limit = 120, signal?: AbortSignal) =>
    requestJson<SessionEventsResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/subagents/${encodeURIComponent(threadId)}/events?limit=${limit}`,
      { signal }
    ),
  stopSubagent: (sessionId: string, threadId: string) =>
    requestJson<{ ok?: boolean }>(
      `/sessions/${encodeURIComponent(sessionId)}/subagents/${encodeURIComponent(threadId)}/stop`,
      { method: "POST" }
    ),
  resolveApproval: (
    sessionId: string,
    approvalId: string,
    decision: "approved" | "rejected" | "always",
    signal?: AbortSignal
  ) =>
    requestJson<{ ok?: boolean } & Record<string, unknown>>(
      `/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify({ decision }),
        signal,
      }
    ),
  pin: (sessionId: string, pinned: boolean) =>
    requestJson<{ session?: SessionSummaryItem }>(
      `/sessions/${encodeURIComponent(sessionId)}/${pinned ? "pin" : "unpin"}`,
      { method: "POST" }
    ),
  rename: (sessionId: string, displayName: string) =>
    requestJson<{ session?: SessionSummaryItem }>(
      `/sessions/${encodeURIComponent(sessionId)}/display-name`,
      {
        method: "PATCH",
        body: JSON.stringify({ displayName }),
      }
    ),
  hide: (sessionId: string) =>
    requestJson<{ ok?: boolean }>(`/sessions/${encodeURIComponent(sessionId)}/hide`, {
      method: "POST",
    }),
  unhide: (sessionId: string) =>
    requestJson<{ session?: SessionSummaryItem }>(
      `/sessions/${encodeURIComponent(sessionId)}/unhide`,
      { method: "POST" }
    ),
  remove: (sessionId: string) =>
    requestJson<{ ok?: boolean }>(`/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    }),
  fork: (sessionId: string) =>
    requestJson<{ session?: SessionSummaryItem }>(
      `/sessions/${encodeURIComponent(sessionId)}/fork`,
      { method: "POST", body: "{}" }
    ),
  updateMemoryMode: (sessionId: string, mode: "auto" | "read-only" | "off") =>
    requestJson<{ session?: SessionSummaryItem }>(
      `/sessions/${encodeURIComponent(sessionId)}/memory-mode`,
      { method: "POST", body: JSON.stringify({ mode }) }
    ),
  resolveInputRequest: (
    sessionId: string,
    requestId: string,
    answers: Record<string, string[]>,
    opts: { skippedQuestionIds?: string[]; cancel?: boolean } = {}
  ) =>
    requestJson<{ request?: SessionInputRequest }>(
      `/sessions/${encodeURIComponent(sessionId)}/input-requests/${encodeURIComponent(requestId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify({
          answers,
          ...(opts.skippedQuestionIds?.length
            ? { skippedQuestionIds: opts.skippedQuestionIds }
            : {}),
          ...(opts.cancel ? { cancel: true } : {}),
        }),
      }
    ),
  listImportableThreads: (signal?: AbortSignal) =>
    requestJson<{
      groups?: Array<{
        provider?: string
        label?: string
        workspacePath?: string
        threads?: ImportableThreadItem[]
        items?: ImportableThreadItem[]
      }>
      threads?: ImportableThreadItem[]
      sources?: ImportableThreadSourceSummary[]
    }>("/importable-threads", {
      headers: { "X-Rcodex-Import-View": "groups" },
      signal,
    }),
  importSession: (
    input: {
      threadId: string
      provider: string
      accountId?: string
      title?: string
      authorizeWorkspace?: boolean
      async?: boolean
    },
    signal?: AbortSignal
  ) =>
    requestJson<{ session?: SessionSummaryItem; job?: SessionImportJob }>("/sessions/import", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    }),
  getSessionImportJob: (jobId: string, signal?: AbortSignal) =>
    requestJson<{ job: SessionImportJob }>(
      `/sessions/import-jobs/${encodeURIComponent(jobId)}`,
      { signal }
    ),
  listFilesystemRoots: () =>
    requestJson<{
      roots?: string[]
      defaultRoot?: string
      allowedRoots?: string[]
      configuredRoots?: string[]
      items?: Array<{
        path: string
        label: string
        kind: "configured" | "added" | "builtin_tmp" | "builtin_agy" | "builtin_codex" | "builtin_claude"
        removable: boolean
        writable: boolean
      }>
    }>("/filesystem/roots"),
  getFilesystemPlaces: (signal?: AbortSignal) =>
    requestJson<{
      places: Array<{
        id: string
        label: string
        path: string
        section: "common" | "storage"
        icon: "home" | "desktop" | "documents" | "downloads" | "drive"
      }>
      defaultPath: string
      platform: string
    }>("/filesystem/places", { signal }),
  addFilesystemRoot: (path: string, label?: string) => {
    const trimmedLabel = typeof label === "string" ? label.trim() : ""
    return requestJson<{
      path: string
      roots?: string[]
      defaultRoot?: string
      items?: Array<{
        path: string
        label: string
        kind: "configured" | "added" | "builtin_tmp" | "builtin_agy" | "builtin_codex" | "builtin_claude"
        removable: boolean
        writable: boolean
      }>
    }>("/filesystem/roots", {
      method: "POST",
      body: JSON.stringify(trimmedLabel ? { path, label: trimmedLabel } : { path }),
    })
  },
  removeFilesystemRoot: (path: string) =>
    requestJson<{
      path: string
      roots?: string[]
      defaultRoot?: string
      items?: Array<{
        path: string
        label: string
        kind: "configured" | "added" | "builtin_tmp" | "builtin_agy" | "builtin_codex" | "builtin_claude"
        removable: boolean
        writable: boolean
      }>
    }>("/filesystem/roots", {
      method: "DELETE",
      body: JSON.stringify({ path }),
    }),
  searchWorkspaceFiles: (workspacePath: string, query: string, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ workspacePath, query })
    return requestJson<{
      results?: Array<{
        name: string
        path: string
        size?: number
        modifiedAt?: string
      }>
    }>(`/filesystem/workspace/search?${qs.toString()}`, { signal })
  },
  listHostDir: async (
    dirPath: string,
    directoriesOnly = false,
    options?: { allowOutsideRoots?: boolean; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams({ path: dirPath })
    if (directoriesOnly) qs.set("directoriesOnly", "1")
    if (directoriesOnly && options?.allowOutsideRoots === true) qs.set("allowOutsideRoots", "1")
    const resp = await requestJson<{
      path?: string
      parentPath?: string | null
      entries?: unknown[]
      truncated?: boolean
      isWithinAllowedRoots?: boolean
    }>(`/filesystem/list?${qs.toString()}`, { signal: options?.signal })
    return {
      path: resp.path,
      parentPath: resp.parentPath ?? null,
      entries: normalizeDirectoryEntries(resp.entries),
      truncated: resp.truncated === true,
      isWithinAllowedRoots: resp.isWithinAllowedRoots,
    }
  },
  uploadWorkspaceFile: (workspacePath: string, item: FileUpload) =>
    uploadDirectoryFile("/filesystem/workspace/upload", { workspacePath }, item),
  listWorkspaceDir: async (
    workspacePath: string,
    relativePath = "",
    signal?: AbortSignal,
    options?: { sort?: "mtime" | "name"; offset?: number; limit?: number; refresh?: boolean },
  ) => {
    const qs = new URLSearchParams({ workspacePath })
    if (relativePath) qs.set("path", relativePath)
    if (options?.sort) qs.set("sort", options.sort)
    if (options?.offset !== undefined && options.offset > 0) qs.set("offset", String(options.offset))
    if (options?.limit !== undefined && options.limit > 0) qs.set("limit", String(options.limit))
    if (options?.refresh) qs.set("refresh", "1")
    const resp = await requestJson<{
      path?: string
      parentPath?: string | null
      entries?: unknown[]
      totalCount?: number
      truncated?: boolean
      hasMore?: boolean
      nextOffset?: number | null
      sort?: "mtime" | "name"
    }>(`/filesystem/workspace/list?${qs.toString()}`, { signal })
    const entries = normalizeDirectoryEntries(resp.entries)
    return {
      path: resp.path ?? relativePath,
      parentPath: resp.parentPath ?? null,
      entries,
      totalCount: typeof resp.totalCount === "number" ? resp.totalCount : entries.length,
      truncated: Boolean(resp.truncated ?? resp.hasMore),
      hasMore: Boolean(resp.hasMore ?? resp.truncated),
      nextOffset: typeof resp.nextOffset === "number" ? resp.nextOffset : null,
      sort: resp.sort === "name" ? ("name" as const) : ("mtime" as const),
    }
  },
  readWorkspaceFile: async (workspacePath: string, relativePath: string, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ workspacePath, path: relativePath })
    const resp = await requestJson<{
      document?: {
        title?: string
        markdown?: string
        content?: string
        truncated?: boolean
        path?: string
      }
      content?: string
      markdown?: string
      truncated?: boolean
      path?: string
    }>(`/filesystem/read?${qs.toString()}`, { signal })
    return {
      // Gateway /filesystem/read 将文件内容放在 document.markdown 字段中
      content:
        resp.document?.markdown ??
        resp.document?.content ??
        resp.markdown ??
        resp.content ??
        "",
      title: resp.document?.title,
      truncated: resp.document?.truncated ?? resp.truncated,
      path: resp.document?.path ?? resp.path ?? relativePath,
    }
  },
  statWorkspaceFileSize: (workspacePath: string, relativePath: string, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ workspacePath, path: relativePath })
    return requestHeadContentLength(`/filesystem/download?${qs.toString()}`, signal)
  },
  downloadWorkspaceFileBlob: (workspacePath: string, relativePath: string, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ workspacePath, path: relativePath })
    return requestBlob(`/filesystem/download?${qs.toString()}`, "*/*", signal)
  },
  gitStatus: (workspacePath: string, offset = 0, limit = 50, signal?: AbortSignal) => {
    const qs = new URLSearchParams({
      workspacePath,
      offset: String(offset),
      limit: String(limit),
    })
    return requestJson<WorkspaceGitStatusResponse>(
      `/filesystem/workspace/git-status?${qs.toString()}`,
      { signal }
    )
  },
  gitBranches: (workspacePath: string, query = "", offset = 0, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ workspacePath, offset: String(offset) })
    if (query.trim()) qs.set("query", query.trim())
    return requestJson<{
      entries: WorkspaceGitBranch[]
      hasMore?: boolean
      nextOffset?: number
      total?: number
    }>(`/filesystem/workspace/git-branches?${qs.toString()}`, { signal })
  },
  gitSwitchBranch: (workspacePath: string, ref: string, expectedHead?: string) =>
    requestJson<{ branch: string }>("/filesystem/workspace/git-switch", {
      method: "POST",
      body: JSON.stringify({
        workspacePath,
        ref,
        ...(expectedHead ? { expectedHead } : {}),
      }),
    }),
  gitHistory: (workspacePath: string, limit = 20, cursor = "", signal?: AbortSignal) => {
    const qs = new URLSearchParams({ workspacePath, limit: String(limit) })
    if (cursor) qs.set("cursor", cursor)
    return requestJson<{
      state: "repository" | "not-repository"
      entries: WorkspaceGitCommit[]
      hasMore?: boolean
      nextCursor?: string | null
    }>(`/filesystem/workspace/git-history?${qs.toString()}`, { signal })
  },
  gitCommitFiles: (workspacePath: string, commit: string, offset = 0, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ workspacePath, commit, offset: String(offset) })
    return requestJson<{
      entries: Array<{ path: string; originalPath?: string; status: string }>
      hasMore?: boolean
      nextOffset?: number
      total?: number
    }>(`/filesystem/workspace/git-commit-files?${qs.toString()}`, { signal })
  },
  gitDiff: (params: {
    workspacePath: string
    path: string
    originalPath?: string
    commit?: string
    group?: "staged" | "unstaged" | "untracked"
    cursor?: number
    limit?: number
    snapshotId?: string
    signal?: AbortSignal
  }) => {
    const limit = Math.min(
      MAX_DIFF_PAGE_LINES,
      Math.max(1, Math.floor(params.limit ?? MAX_DIFF_PAGE_LINES))
    )
    const qs = new URLSearchParams({
      workspacePath: params.workspacePath,
      path: params.path,
      cursor: String(Math.max(0, Math.floor(params.cursor ?? 0))),
      limit: String(limit),
    })
    if (params.originalPath) qs.set("originalPath", params.originalPath)
    if (params.commit) qs.set("commit", params.commit)
    if (params.group) qs.set("group", params.group)
    if (params.snapshotId) qs.set("snapshotId", params.snapshotId)
    return requestJson<WorkspaceGitDiffResponse>(
      `/filesystem/workspace/git-diff?${qs.toString()}`,
      { signal: params.signal, timeoutMs: DIFF_READ_TIMEOUT_MS }
    )
  },
}
