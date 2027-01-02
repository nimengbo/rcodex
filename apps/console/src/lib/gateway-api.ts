import { cachedAttachment, clearAttachmentCache } from "./attachment-cache.ts"
import { reviewBody, type ReviewSelection, type Review } from "./botgroup-review-click.ts"
import type { ProxyInput, ProxySnapshot, ProxyResult } from "./network-proxy"
/**
 * rCodex Gateway API 客户端与鉴权/媒体缓存层。
 * 复用旧版 Console 的 localStorage Token 键，实现 /console 与 /console-v2 免重登无缝切换。
 */

import type {
  WorkspaceGitBranch,
  WorkspaceGitCommit,
  WorkspaceGitDiffResponse,
  WorkspaceGitStatusResponse,
} from "./sessions-api"
import { getActiveRemoteNode, LOCAL_NODE_ID, subscribeRemoteNodeSelection } from "./remote-node-selection.ts"
import {
  resolveAiDraftRequestTimeoutMs,
  type BotGroupAiDraftResponse,
  type CommitBotGroupAiInput,
  type CreateTaskBotPayloadInput,
  type GenerateBotGroupAiDraftInput,
  type GenerateTaskBotAiDraftInput,
  type TaskBotAiDraftResponse,
} from "./ai-draft-helpers.ts"
import { relayFetch } from "./relay-e2ee.ts"
import type { MessageQuoteRef } from "./message-quote.ts"
import type { SessionReturnedAttachment } from "./session-returned-attachments.ts"
import { normalizeTaskBotChatRuntime } from "./taskbot-chat-control.ts"

export * from "./ai-draft-helpers.ts"

const TOKEN_PREFIX = "rcodexConsoleToken"
const authListeners = new Set<() => void>()
export function subscribeAuthRevision(fn:()=>void) {
  authListeners.add(fn)
  return () => { authListeners.delete(fn) }
}
let consoleAuthRevision = 0
const MAX_AVATAR_BLOB_CACHE = 64
const MAX_BOTGROUP_DIFF_PAGE_LINES = 300

export function getConsoleTokenStorageKey(): string {
  const origin =
    typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
      ? window.location.origin
      : "unknown-origin"
  return `${TOKEN_PREFIX}:${origin}`
}

/** 兼容现行 Relay Gateway ID 路径与旧版的 /g/<gatewayId>/ 前缀。 */
export function getGatewayBasePrefix(): string {
  if (typeof window === "undefined") return ""
  const match = window.location.pathname.match(/^(\/(?:gw-[a-f0-9]{16}|g\/[^/]+))(?:\/|$)/)
  return match ? match[1] : ""
}

export function resolveControlPlaneUrl(apiPath: string): string {
  const normalized = apiPath.startsWith("/") ? apiPath : `/${apiPath}`
  return `${getGatewayBasePrefix()}${normalized}`
}

function resolveGatewayRequest(apiPath: string, controlPlane = false) {
  const normalized = apiPath.startsWith("/") ? apiPath : `/${apiPath}`
  const pathname = normalized.split("?", 1)[0]
  if (controlPlane || /^\/(?:nodes|auth)(?:\/|$)/.test(pathname) ||
      pathname === "/console-api/connection" || pathname === "/console-api/relay") {
    return { url: resolveControlPlaneUrl(normalized) }
  }
  const node = getActiveRemoteNode()
  const socket = pathname === "/ws" || pathname === "/console-ws"
  const path = node.id === LOCAL_NODE_ID ? normalized : `/nodes/${encodeURIComponent(node.id)}${socket ? "" : "/api"}${normalized}`
  return { url: resolveControlPlaneUrl(path), scope: node.signal }
}

export function resolveGatewayUrl(apiPath: string): string {
  return resolveGatewayRequest(apiPath).url
}

export function getStoredToken(): string {
  try {
    return window.localStorage.getItem(getConsoleTokenStorageKey())?.trim() || ""
  } catch {
    return ""
  }
}

export function getConsoleAuthRevision(): number {
  return consoleAuthRevision
}

export function saveStoredToken(token: string): void {
  clearAvatarBlobCache()
  void clearAttachmentCache(true)
  consoleAuthRevision += 1
  authListeners.forEach(fn=>fn())
  try {
    const key = getConsoleTokenStorageKey()
    if (token.trim()) {
      window.localStorage.setItem(key, token.trim())
    } else {
      window.localStorage.removeItem(key)
    }
  } catch {
    // 隐私模式或禁用存储时忽略
  }
}

export const DEFAULT_READ_TIMEOUT_MS = 20_000
export const DIFF_READ_TIMEOUT_MS = 30_000
const MAX_SAFE_SVG_BYTES = 65_536

export class GatewayApiError extends Error {
  status: number
  code: string
  details?: Record<string, unknown>
  constructor(message: string, status: number, code = "", details?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false
  const name = (err as { name?: string }).name
  return name === "AbortError"
}

let unauthorizedHandler: (() => void) | null = null

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn
}

export function notifyUnauthorized(): void {
  unauthorizedHandler?.()
}

export interface RequestJsonOptions extends RequestInit {
  /** 读取超时毫秒数；GET/HEAD 默认 20s，大 Diff 可传入 30s；传 0 表示不自动超时。 */
  timeoutMs?: number
  controlPlane?: boolean
}

interface CombinedSignalHandle {
  signal?: AbortSignal
  didTimeout: () => boolean
  wasExternallyAborted: () => boolean
  cleanup: () => void
}

function toAbortError(err?: unknown): Error {
  if (err instanceof Error && err.name === "AbortError") {
    return err
  }
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError")
  }
  const fallback = new Error("The operation was aborted.")
  fallback.name = "AbortError"
  return fallback
}

function createCombinedSignal(
  externalSignal?: AbortSignal | null,
  timeoutMs = 0,
  scopeSignal?: AbortSignal,
): CombinedSignalHandle {
  const signals = [externalSignal, scopeSignal].filter((signal): signal is AbortSignal => Boolean(signal))
  if (signals.length === 0 && timeoutMs <= 0) {
    return {
      signal: undefined,
      didTimeout: () => false,
      wasExternallyAborted: () => false,
      cleanup: () => {},
    }
  }
  const controller = new AbortController()
  let timedOut = false
  let externallyAborted = false
  let timer: ReturnType<typeof globalThis.setTimeout> | null = null

  const onExternalAbort = (event: Event) => {
    externallyAborted = true
    controller.abort((event.target as AbortSignal).reason)
  }

  for (const signal of signals) {
    if (signal.aborted) {
      externallyAborted = true
      controller.abort(signal.reason)
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true })
    }
  }

  if (timeoutMs > 0) {
    timer = globalThis.setTimeout(() => {
      timedOut = true
      const reason =
        typeof DOMException !== "undefined"
          ? new DOMException("Request timeout", "TimeoutError")
          : new Error("Request timeout")
      controller.abort(reason)
    }, timeoutMs)
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    wasExternallyAborted: () => externallyAborted,
    cleanup: () => {
      if (timer !== null) {
        globalThis.clearTimeout(timer)
        timer = null
      }
      for (const signal of signals) signal.removeEventListener("abort", onExternalAbort)
    },
  }
}

function mapSignalError(
  err: unknown,
  combined: CombinedSignalHandle,
  timeoutMessage: string
): Error {
  if (combined.didTimeout()) {
    return new GatewayApiError(timeoutMessage, 408, "timeout")
  }
  if (combined.wasExternallyAborted() || isAbortError(err)) {
    return toAbortError(err)
  }
  return err instanceof Error ? err : new Error(String(err))
}

/**
 * 在同一个信号与超时生命周期内读取响应体：
 * - 优先使用 response.body.getReader()，取消/超时时直接调用 reader.cancel() 立即中止流读取，
 *   避免 response.text()/blob() 锁流后无法取消响应体或绕过超时计时器。
 */
async function readBodyBytesWithSignal(
  response: Response,
  combined: CombinedSignalHandle,
  timeoutMessage: string
): Promise<Uint8Array[]> {
  const sig = combined.signal
  if (sig?.aborted) {
    void response.body?.cancel?.().catch(() => {})
    throw mapSignalError(sig.reason, combined, timeoutMessage)
  }
  const body = response.body
  if (!body || typeof body.getReader !== "function") {
    const buf = await readFallbackWithSignal(() => response.arrayBuffer(), combined, timeoutMessage)
    return buf.byteLength > 0 ? [new Uint8Array(buf)] : []
  }

  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let abortedError: Error | null = null
  const onAbort = () => {
    abortedError = mapSignalError(sig?.reason, combined, timeoutMessage)
    void reader.cancel(sig?.reason).catch(() => {})
  }
  sig?.addEventListener("abort", onAbort, { once: true })

  try {
    while (true) {
      if (abortedError) throw abortedError
      const { done, value } = await reader.read()
      if (abortedError) throw abortedError
      if (done) break
      if (value && value.byteLength > 0) {
        chunks.push(value)
      }
    }
    return chunks
  } catch (err) {
    if (abortedError) throw abortedError
    throw mapSignalError(err, combined, timeoutMessage)
  } finally {
    sig?.removeEventListener("abort", onAbort)
    try {
      reader.releaseLock()
    } catch {
      // 流已取消或关闭时忽略释放锁异常
    }
  }
}

async function readFallbackWithSignal<T>(
  reader: () => Promise<T>,
  combined: CombinedSignalHandle,
  timeoutMessage: string
): Promise<T> {
  const sig = combined.signal
  if (!sig) {
    return reader()
  }
  if (sig.aborted) {
    throw mapSignalError(sig.reason, combined, timeoutMessage)
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      reject(mapSignalError(sig.reason, combined, timeoutMessage))
    }
    sig.addEventListener("abort", onAbort, { once: true })
    reader().then(
      (value) => {
        sig.removeEventListener("abort", onAbort)
        if (!settled) {
          settled = true
          resolve(value)
        }
      },
      (err) => {
        sig.removeEventListener("abort", onAbort)
        if (!settled) {
          settled = true
          reject(mapSignalError(err, combined, timeoutMessage))
        }
      }
    )
  })
}

async function readJsonPayloadWithSignal(
  response: Response,
  combined: CombinedSignalHandle,
  timeoutMessage: string
): Promise<unknown> {
  const chunks = await readBodyBytesWithSignal(response, combined, timeoutMessage)
  if (chunks.length === 0) {
    return {}
  }
  const decoder = new TextDecoder()
  let rawText = ""
  for (const chunk of chunks) {
    rawText += decoder.decode(chunk, { stream: true })
  }
  rawText += decoder.decode()
  if (!rawText.trim()) {
    return {}
  }
  try {
    return JSON.parse(rawText) as unknown
  } catch {
    return {}
  }
}

async function readBlobWithSignal(
  response: Response,
  combined: CombinedSignalHandle,
  timeoutMessage: string
): Promise<Blob> {
  const chunks = await readBodyBytesWithSignal(response, combined, timeoutMessage)
  const contentType = response.headers.get("content-type") || ""
  const blobParts: BlobPart[] = chunks.map((chunk) => {
    const copy = new Uint8Array(chunk.byteLength)
    copy.set(chunk)
    return copy
  })
  return new Blob(blobParts, contentType ? { type: contentType } : undefined)
}

export async function requestJson<T = unknown>(
  apiPath: string,
  options: RequestJsonOptions = {}
): Promise<T> {
  const { controlPlane, timeoutMs, signal: externalSignal, ...fetchOptions } = options
  const method = (fetchOptions.method || "GET").toUpperCase()
  const isRead = method === "GET" || method === "HEAD"
  const effectiveTimeout = timeoutMs ?? (isRead ? DEFAULT_READ_TIMEOUT_MS : 0)

  const headers = new Headers(fetchOptions.headers)
  if (!headers.has("Accept")) headers.set("Accept", "application/json")
  const token = getStoredToken()
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`)
  }
  if (fetchOptions.body && !headers.has("Content-Type") && !(fetchOptions.body instanceof FormData)) {
    headers.set("Content-Type", "application/json")
  }

  const timeoutMessage = "请求超时，请检查连接后重试"
  const { url, scope } = resolveGatewayRequest(apiPath, controlPlane)
  const combined = createCombinedSignal(externalSignal, effectiveTimeout, scope)
  let response: Response
  let payload: unknown
  try {
    response = await relayFetch(url, {
      ...fetchOptions,
      headers,
      signal: combined.signal,
    })
    payload = await readJsonPayloadWithSignal(response, combined, timeoutMessage)
    scope?.throwIfAborted()
  } catch (err) {
    throw mapSignalError(err, combined, timeoutMessage)
  } finally {
    combined.cleanup()
  }

  const record =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : undefined
  const errMessage = typeof record?.message === "string" ? record.message : ""
  const errCode = typeof record?.error === "string" ? record.error
    : typeof record?.code === "string" ? record.code : ""
  if (
    response.status === 401 &&
    apiPath !== "/auth/login" &&
    apiPath !== "/auth/token-login" &&
    errCode !== "dsh_auth_failed"
  ) {
    handleRemoteUnauthorized(response)
    throw new GatewayApiError(
      errMessage || "登录态已失效，请重新登录",
      401,
      errCode || "unauthorized"
    )
  }
  if (!response.ok) {
    throw new GatewayApiError(
      errMessage || errCode || `请求失败（HTTP ${response.status}）`,
      response.status,
      errCode,
      record
    )
  }
  return payload as T
}

function handleRemoteUnauthorized(response: Response): void {
  if (response.headers.get("x-rcodex-remote-response") === "1") {
    throw new GatewayApiError("远程主机认证失败，请检查 Gateway 令牌", 401, "remote_node_remote_unauthorized")
  }
  notifyUnauthorized()
}

/** 统一 multipart/form-data 上传入口，自动携带 Bearer 令牌并接入全局 401 拦截。 */
export async function requestFormData<T = unknown>(
  apiPath: string,
  form: FormData,
  options: {
    method?: "POST" | "PUT"
    signal?: AbortSignal
    timeoutMs?: number
    onUploadProgress?: (fraction: number) => void
  } = {}
): Promise<T> {
  const headers = new Headers({ Accept: "application/json" })
  const token = getStoredToken()
  if (token) {
    headers.set("Authorization", `Bearer ${token}`)
  }
  const timeoutMessage = "上传超时，请重试"
  const { url, scope } = resolveGatewayRequest(apiPath)
  const combined = createCombinedSignal(options.signal, options.timeoutMs ?? 0, scope)
  let response: Response
  let payload: unknown
  try {
    response = await relayFetch(url, {
      method: options.method ?? "POST",
      headers,
      body: form,
      onUploadProgress: options.onUploadProgress,
      signal: combined.signal,
    })
    payload = await readJsonPayloadWithSignal(response, combined, timeoutMessage)
    scope?.throwIfAborted()
  } catch (err) {
    throw mapSignalError(err, combined, timeoutMessage)
  } finally {
    combined.cleanup()
  }
  const record =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : undefined
  const errMessage = typeof record?.message === "string" ? record.message : ""
  const errCode = typeof record?.error === "string" ? record.error : ""
  if (response.status === 401) {
    handleRemoteUnauthorized(response)
    throw new GatewayApiError(
      errMessage || "登录态已失效，请重新登录",
      401,
      errCode || "unauthorized"
    )
  }
  if (!response.ok) {
    throw new GatewayApiError(
      errMessage || errCode || `上传失败（HTTP ${response.status}）`,
      response.status,
      errCode
    )
  }
  if (options.onUploadProgress && response.status !== 201) {
    throw new Error("未确认上传结果，请检查目录或升级 Gateway")
  }
  return payload as T
}

export interface FileUpload {
  file: File
  name: string
  path: string
  signal: AbortSignal
  onProgress: (fraction: number) => void
}

export async function uploadDirectoryFile(endpoint: string, query: Record<string, string>, item: FileUpload) {
  if (item.file.size > 16 * 1024 * 1024) throw new Error("单个文件不能超过 16 MiB")
  const form = new FormData()
  form.append("file", item.file, item.name)
  const params = new URLSearchParams({ ...query, path: item.path })
  const result = await requestFormData<{ ok: boolean; name: string; relativePath: string; size: number }>(
    endpoint + "?" + params, form, { signal: item.signal, timeoutMs: 120000, onUploadProgress: item.onProgress }
  )
  if (!result?.ok || result.size !== item.file.size || !result.name ||
      result.relativePath !== [item.path, result.name].filter(Boolean).join("/")) {
    throw new Error("未确认上传结果，请检查目录或升级 Gateway")
  }
  return result
}

export async function requestText(
  apiPath: string,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS
): Promise<string> {
  if (fileRoute.test(apiPath)) {
    return (await requestBlob(apiPath, "text/plain, */*", signal, timeoutMs)).text()
  }
  const headers = new Headers({ Accept: "text/plain, */*" })
  const token = getStoredToken()
  if (token) {
    headers.set("Authorization", `Bearer ${token}`)
  }
  const timeoutMessage = "读取文件内容超时，请重试"
  const { url, scope } = resolveGatewayRequest(apiPath)
  const combined = createCombinedSignal(signal, timeoutMs, scope)
  try {
    const response = await relayFetch(url, {
      headers,
      signal: combined.signal,
    })
    scope?.throwIfAborted()
    if (response.status === 401) {
      void response.body?.cancel?.().catch(() => {})
      handleRemoteUnauthorized(response)
      throw new GatewayApiError("未授权访问文件内容", 401, "unauthorized")
    }
    if (!response.ok) {
      const payload = await readJsonPayloadWithSignal(response, combined, timeoutMessage).catch(
        () => ({})
      )
      const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null
      const errMessage = typeof record?.message === "string" ? record.message : ""
      const errCode = typeof record?.error === "string" ? record.error : ""
      throw new GatewayApiError(
        errMessage || errCode || `读取文件内容失败（HTTP ${response.status}）`,
        response.status,
        errCode
      )
    }
    const chunks = await readBodyBytesWithSignal(response, combined, timeoutMessage)
    scope?.throwIfAborted()
    const decoder = new TextDecoder()
    let text = ""
    for (const chunk of chunks) {
      text += decoder.decode(chunk, { stream: true })
    }
    text += decoder.decode()
    return text
  } catch (err) {
    if (err instanceof GatewayApiError) {
      throw err
    }
    throw mapSignalError(err, combined, timeoutMessage)
  } finally {
    combined.cleanup()
  }
}

const attachmentRoute = /^\/(?:api\/)?(?:taskbots\/[^/]+\/(?:chat\/)?|botgroups\/[^/]+\/)attachments\/[^/?]+(?:\?|$)/
const fileRoute = /^\/(?:api\/)?(?:taskbots\/[^/]+\/workspace-files|botgroups\/[^/]+\/files)\/(?:download|content)\?/

export async function requestBlob(
  apiPath: string,
  accept = "*/*",
  signal?: AbortSignal,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS,
  onHeaders?: (headers: Headers) => void,
  extraHeaders?: Record<string, string>,
  previous?: Blob
): Promise<Blob> {
  const immutable = attachmentRoute.test(apiPath)
  if (onHeaders || extraHeaders || (!immutable && !fileRoute.test(apiPath))) {
    return fetchBlob(apiPath, accept, signal, timeoutMs, onHeaders, extraHeaders, previous)
  }
  signal?.throwIfAborted()
  const token = getStoredToken()
  const key = resolveGatewayUrl(apiPath).replace(/([?&])inline=1(&|$)/, "$1").replace(/[?&]$/, "")
  const job = cachedAttachment(key, token, immutable, async old => {
    if (token !== getStoredToken()) throw new DOMException("Aborted", "AbortError")
    let etag = ""
    const blob = await fetchBlob(apiPath, accept, undefined, timeoutMs,
      headers => { etag = headers.get("etag") || "" },
      old ? { "If-None-Match": old.etag } : undefined, old?.blob)
    return { blob, etag: etag || (blob === old?.blob ? old.etag : "") }
  })
  // 取消单个预览时，其他正在等待同一份附件的视图仍可继续。
  if (!signal) return job
  return new Promise<Blob>((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    signal.addEventListener("abort", cancel, { once: true })
    job.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel))
  })
}

async function fetchBlob(
  apiPath: string,
  accept = "*/*",
  signal?: AbortSignal,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS,
  onHeaders?: (headers: Headers) => void,
  extraHeaders?: Record<string, string>,
  previous?: Blob
): Promise<Blob> {
  const headers = new Headers({ Accept: accept })
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value)
    }
  }
  const token = getStoredToken()
  if (token) {
    headers.set("Authorization", `Bearer ${token}`)
  }
  const timeoutMessage = "加载资源超时，请重试"
  const { url, scope } = resolveGatewayRequest(apiPath)
  const combined = createCombinedSignal(signal, timeoutMs, scope)
  try {
    const response = await relayFetch(url, {
      headers,
      signal: combined.signal,
    })
    scope?.throwIfAborted()
    if (response.status === 401) {
      void response.body?.cancel?.().catch(() => {})
      handleRemoteUnauthorized(response)
      throw new GatewayApiError("未授权访问媒体资源", 401, "unauthorized")
    }
    if (response.status === 304 && previous) return previous
    if (!response.ok && accept.startsWith("text/plain")) {
      const payload = await readJsonPayloadWithSignal(response, combined, timeoutMessage).catch(() => null)
      const error = payload as { message?: string; error?: string } | null
      throw new GatewayApiError(error?.message || `读取文件内容失败（HTTP ${response.status}）`, response.status, error?.error)
    }
    if (!response.ok) {
      void response.body?.cancel?.().catch(() => {})
      throw new GatewayApiError(`加载资源失败（HTTP ${response.status}）`, response.status)
    }
    onHeaders?.(response.headers)
    const blob = await readBlobWithSignal(response, combined, timeoutMessage)
    scope?.throwIfAborted()
    return blob
  } catch (err) {
    if (err instanceof GatewayApiError) {
      throw err
    }
    throw mapSignalError(err, combined, timeoutMessage)
  } finally {
    combined.cleanup()
  }
}

export async function requestPostBlob(
  apiPath: string,
  body: unknown,
  accept = "*/*",
  signal?: AbortSignal,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS
): Promise<Blob> {
  const headers = new Headers({
    Accept: accept,
    "Content-Type": "application/json",
  })
  const token = getStoredToken()
  if (token) {
    headers.set("Authorization", `Bearer ${token}`)
  }
  const timeoutMessage = "加载语音资源超时，请重试"
  const { url, scope } = resolveGatewayRequest(apiPath)
  const combined = createCombinedSignal(signal, timeoutMs, scope)
  try {
    const response = await relayFetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body ?? {}),
      signal: combined.signal,
    })
    scope?.throwIfAborted()
    if (response.status === 401) {
      void response.body?.cancel?.().catch(() => {})
      handleRemoteUnauthorized(response)
      throw new GatewayApiError("未授权访问媒体资源", 401, "unauthorized")
    }
    if (!response.ok) {
      let errMsg = `请求失败（HTTP ${response.status}）`
      try {
        const text = await response.text()
        const parsed = JSON.parse(text) as { userMessage?: string; error?: string }
        if (parsed.userMessage?.trim()) errMsg = parsed.userMessage.trim()
      } catch {
        // 忽略非 JSON 错误体
      }
      throw new GatewayApiError(errMsg, response.status)
    }
    const blob = await readBlobWithSignal(response, combined, timeoutMessage)
    scope?.throwIfAborted()
    return blob
  } catch (err) {
    if (err instanceof GatewayApiError) {
      throw err
    }
    throw mapSignalError(err, combined, timeoutMessage)
  } finally {
    combined.cleanup()
  }
}

export async function requestHeadContentLength(
  apiPath: string,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS
): Promise<number | null> {
  const headers = new Headers()
  const token = getStoredToken()
  if (token) {
    headers.set("Authorization", `Bearer ${token}`)
  }
  const { url, scope } = resolveGatewayRequest(apiPath)
  const combined = createCombinedSignal(signal, timeoutMs, scope)
  try {
    const response = await fetch(url, {
      method: "HEAD",
      headers,
      signal: combined.signal,
    })
    scope?.throwIfAborted()
    if (!response.ok) return null
    const raw = response.headers.get("content-length")
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  } catch {
    return null
  } finally {
    combined.cleanup()
  }
}

const ALLOWED_SVG_TAGS = new Set([
  "svg",
  "g",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "defs",
  "clippath",
  "title",
])

/**
 * 校验并净化服务端下发的验证码/二维码 SVG，转换为安全 <img> data URL：
 * - 限制体积上限（64 KB），拒绝含脚本、foreignObject、外链引用或事件处理器的 SVG；
 * - 渲染在 <img> 上下文中天然隔离脚本执行与样式泄漏，替代 dangerouslySetInnerHTML。
 */
export function safeSvgToDataUrl(rawSvg?: string | null): string {
  if (!rawSvg || typeof rawSvg !== "string") return ""
  const trimmed = rawSvg.trim()
  if (!trimmed || trimmed.length > MAX_SAFE_SVG_BYTES) return ""
  if (!/^(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(trimmed) || !/<\/svg>\s*$/i.test(trimmed)) {
    return ""
  }
  if (
    /<(?:script|foreignobject|iframe|object|embed|link|meta|style)\b/i.test(trimmed) ||
    /\bon[a-z]+\s*=/i.test(trimmed) ||
    /(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/i.test(trimmed)
  ) {
    return ""
  }
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") {
    return ""
  }
  try {
    const parser = new DOMParser()
    const doc = parser.parseFromString(trimmed, "image/svg+xml")
    if (doc.querySelector("parsererror")) return ""
    const root = doc.documentElement
    if (!root || root.tagName.toLowerCase() !== "svg") return ""

    const walk = (el: Element): boolean => {
      if (!ALLOWED_SVG_TAGS.has(el.tagName.toLowerCase())) return false
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase()
        const value = attr.value.trim()
        if (name.startsWith("on")) return false
        if (
          name === "href" ||
          name === "xlink:href" ||
          name === "src" ||
          /url\s*\(/i.test(value)
        ) {
          // 仅允许本地 #id 引用，拒绝任何外链或脚本协议
          if ((name === "href" || name === "xlink:href") && value.startsWith("#")) {
            continue
          }
          return false
        }
        if (/(?:javascript|vbscript):/i.test(value)) return false
      }
      for (const child of Array.from(el.children)) {
        if (!walk(child)) return false
      }
      return true
    }

    if (!walk(root)) return ""
    if (!root.getAttribute("xmlns")) {
      root.setAttribute("xmlns", "http://www.w3.org/2000/svg")
    }
    const serialized = new XMLSerializer().serializeToString(root)
    if (serialized.length > MAX_SAFE_SVG_BYTES) return ""
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`
  } catch {
    return ""
  }
}

// ── 受管媒体 Blob URL 缓存（上限 64 条，并发去重） ──

function createBlobUrlCache(maxEntries: number) {
  const cache = new Map<string, string>()
  const inFlight = new Map<string, Promise<string>>()

  function getCached(key?: string | null): string {
    if (!key) return ""
    const hit = cache.get(key)
    if (!hit) return ""
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }

  function seed(key: string, blob: Blob): string {
    const existing = cache.get(key)
    if (existing) return existing
    const objectUrl = URL.createObjectURL(blob)
    cache.set(key, objectUrl)
    while (cache.size > maxEntries) {
      const oldestKey = cache.keys().next().value
      if (!oldestKey) break
      const oldestUrl = cache.get(oldestKey)
      cache.delete(oldestKey)
      if (oldestUrl) URL.revokeObjectURL(oldestUrl)
    }
    return objectUrl
  }

  function load(key: string, accept: string, apiPath = key): Promise<string> {
    const cached = getCached(key)
    if (cached) return Promise.resolve(cached)
    const pending = inFlight.get(key)
    if (pending) return pending
    const scope = getActiveRemoteNode().signal
    const revision = consoleAuthRevision
    const pendingLoad = requestBlob(apiPath, accept)
      .then((blob) => scope.aborted || revision !== consoleAuthRevision ? "" : seed(key, blob))
      .catch(() => "")
      .finally(() => {
        if (inFlight.get(key) === pendingLoad) inFlight.delete(key)
      })
    inFlight.set(key, pendingLoad)
    return pendingLoad
  }

  function clear(): void {
    for (const url of cache.values()) {
      URL.revokeObjectURL(url)
    }
    cache.clear()
    inFlight.clear()
  }

  return { getCached, seed, load, clear }
}

const avatarBlobCache = createBlobUrlCache(MAX_AVATAR_BLOB_CACHE)
const botGroupAttachmentBlobCache = createBlobUrlCache(MAX_AVATAR_BLOB_CACHE)

export function getCachedAvatarBlobUrl(mediaUrl?: string | null): string {
  return avatarBlobCache.getCached(mediaUrl)
}

export function seedAvatarBlobUrl(mediaUrl: string, blob: Blob): string {
  return avatarBlobCache.seed(mediaUrl, blob)
}

export function loadAvatarBlobUrl(mediaUrl?: string | null): Promise<string> {
  if (
    !mediaUrl ||
    (!mediaUrl.startsWith("/taskbots/avatars/") &&
      !mediaUrl.startsWith("/account/avatar/") &&
      !/^\/console-api\/leaderboard\/avatars\/[a-f0-9]{64}$/.test(mediaUrl))
  ) {
    return Promise.resolve("")
  }
  const accept = /\.(mp4|webm)$/.test(mediaUrl) ? "video/*" : "image/*"
  return avatarBlobCache.load(mediaUrl, accept)
}

export function clearAvatarBlobCache(): void {
  avatarBlobCache.clear()
  botGroupAttachmentBlobCache.clear()
}

subscribeRemoteNodeSelection(() => { clearAvatarBlobCache(); void clearAttachmentCache() })

export function getBotGroupAttachmentPath(groupId: string, attachmentId: string): string {
  return `/botgroups/${encodeURIComponent(groupId)}/attachments/${encodeURIComponent(attachmentId)}`
}

export function getCachedBotGroupAttachmentBlobUrl(groupId: string, attachmentId: string): string {
  if (!groupId || !attachmentId) return ""
  return botGroupAttachmentBlobCache.getCached(getBotGroupAttachmentPath(groupId, attachmentId))
}

export function loadBotGroupAttachmentBlobUrl(groupId: string, attachmentId: string): Promise<string> {
  if (!groupId || !attachmentId) return Promise.resolve("")
  const path = getBotGroupAttachmentPath(groupId, attachmentId)
  return botGroupAttachmentBlobCache.load(path, "image/*", path)
}

export function getTaskBotAttachmentPath(botId: string, attachmentId: string): string {
  return `/taskbots/${encodeURIComponent(botId)}/chat/attachments/${encodeURIComponent(attachmentId)}`
}

export function getCachedTaskBotAttachmentBlobUrl(botId: string, attachmentId: string): string {
  if (!botId || !attachmentId) return ""
  return botGroupAttachmentBlobCache.getCached(getTaskBotAttachmentPath(botId, attachmentId))
}

export function loadTaskBotAttachmentBlobUrl(botId: string, attachmentId: string): Promise<string> {
  if (!botId || !attachmentId) return Promise.resolve("")
  const path = getTaskBotAttachmentPath(botId, attachmentId)
  return botGroupAttachmentBlobCache.load(path, "image/*", path)
}

// ── 业务数据结构 ──

export type TaskBotAvatarStateKey =
  | "idle"
  | "warming"
  | "thinking"
  | "working"
  | "patrolling"
  | "waiting"
  | "celebrating"
  | "resting"
  | "error"

export interface TaskBotAvatarStateMedia {
  mediaUrl: string
  mediaKind: "image" | "video"
  posterUrl?: string
}

export interface TaskBotAvatar {
  mascot?: string
  accessory?: string
  palette?: string
  mediaUrl?: string | null
  mediaKind?: "image" | "video" | null
  posterUrl?: string | null
  states?: Partial<Record<TaskBotAvatarStateKey, TaskBotAvatarStateMedia | null>>
}

export interface TaskBotPresetAvatar {
  id: string
  name: string
  role: string
  mediaUrl: string
  mediaKind: "image"
  mascot: string
  accessory: string
  palette: string
}

export interface TaskBotHeartbeatActiveHours {
  enabled: boolean
  start: string
  end: string
  timezone: string
}

export interface TaskBotHeartbeatConfig {
  enabled: boolean
  intervalMinutes: number
  activeHours: TaskBotHeartbeatActiveHours
  isolatedSession: boolean
  skipWhenBusy: boolean
  patrolProvider?: string
  patrolProviderConfigId?: string
  patrolModel?: string
  notificationChannelIds: string[]
  maxConsecutiveFailures: number
}

export interface TaskBotHeartbeatRunRecord {
  id: string
  startedAt: string
  finishedAt?: string
  status:
    | "running"
    | "ok_silent"
    | "alerted"
    | "skipped_busy"
    | "skipped_quiet_hours"
    | "skipped_empty"
    | "failed"
    | string
  summary?: string
  errorMessage?: string
  sessionId?: string
  model?: string
  totalTokens?: number
}

export interface TaskBotHeartbeatState {
  running: boolean
  currentRunId?: string
  currentStartedAt?: string
  nextRunAt?: string
  lastRunAt?: string
  lastStatus?: string
  lastSummary?: string
  consecutiveFailures: number
  autoPausedReason?: string
  recentRuns: TaskBotHeartbeatRunRecord[]
}

export interface TargetScheduleSummary {
  totalCount: number
  activeCount: number
  runningCount: number
  nextRunAt?: string
}

export interface TaskBotSkillBinding {
  id: string
  name: string
  description?: string
  path: string
  note?: string
}

export interface TaskBotAvailableSkill {
  id: string
  name: string
  description: string
  path: string
  source: string
  origin?: "gateway" | "local-unmanaged"
}

export type TaskBotActivitySource = "group" | "chat" | "task" | "heartbeat"
export type TaskBotLoadLevel = "idle" | "normal" | "busy" | "heavy"
export type TaskBotWorklogStatus = "completed" | "failed" | "cancelled" | "alerted" | "ok_silent"

export interface TaskBotActivityBySource {
  group: number
  chat: number
  task: number
  heartbeat: number
}

export interface TaskBotActivitySummary {
  lastActiveAt?: string
  lastSource?: TaskBotActivitySource
  lastDirectActiveAt?: string
  lastDirectSource?: Exclude<TaskBotActivitySource, "group">
  lastSourceTitle?: string
  todayDate: string
  todayTotal: number
  todayFailed: number
  todayDurationMs: number
  bySource: TaskBotActivityBySource
  loadLevel: TaskBotLoadLevel
}

export interface TaskBotWorklogEntry {
  id: string
  botId: string
  source: TaskBotActivitySource
  sourceId?: string
  sourceTitle?: string
  summary: string
  status: TaskBotWorklogStatus
  durationMs?: number
  model?: string
  createdAt: string
}

export interface TaskBotWorklogsResponse {
  ok: boolean
  date: string
  summary: TaskBotActivitySummary
  entries: TaskBotWorklogEntry[]
  totalCount: number
  availableDates: string[]
}

import {
  TASKBOT_WEBHOOK_EVENTS,
  type TaskBotWebhookConfig,
  type TaskBotWebhookDeliveryRecord,
  type TaskBotWebhookEventType,
} from "./taskbot-webhook-helpers.ts"

export {
  TASKBOT_WEBHOOK_EVENTS,
  type TaskBotWebhookConfig,
  type TaskBotWebhookDeliveryRecord,
  type TaskBotWebhookEventType,
}

export interface TaskBotGroupDispatchPolicy {
  enabled: boolean
  allowedGroupIds: string[]
  autoCallback?: boolean
  wakeSourceBot?: boolean
}

export interface TaskBotModelSpec {
  provider: string
  providerConfigId: string
  model?: string
  reasoningEffort?: string | null
}

export interface TaskBotModelGroupSwitchRecord {
  revision: number
  switchedAt: string
  from: TaskBotModelSpec
  to: TaskBotModelSpec
  affectedBotCount: number
  runningBotCount: number
}

export interface TaskBotModelGroup {
  id: string
  name: string
  description: string
  provider: string
  providerConfigId: string
  model?: string
  reasoningEffort?: string | null
  revision: number
  recentSwitches?: TaskBotModelGroupSwitchRecord[]
  createdAt: string
  updatedAt: string
  providerDisplayName?: string
  providerType?: string
  providerHealth: "ready" | "disabled" | "missing" | "missing_credentials"
  effectiveModel?: string
  memberBotIds: string[]
  memberCount: number
  runningMemberCount: number
}

export interface ModelGroupMembersResult {
  ok: boolean
  group: TaskBotModelGroup
  groups: TaskBotModelGroup[]
  transferredBotIds: string[]
  transferredFrom: string[]
  affectedGroups: TaskBotModelGroup[]
  deferredRunningBotIds: string[]
  materializedFailedBotIds?: string[]
}

export interface BatchSwitchModelGroupItemInput {
  groupId: string
  expectedRevision: number
  model?: string | null
  reasoningEffort?: string | null
}

export interface BatchSwitchModelGroupsInput {
  clientRequestId: string
  sourceProviderConfigId: string
  targetProviderConfigId: string
  items: BatchSwitchModelGroupItemInput[]
}

export interface BatchSwitchModelGroupItemResult {
  groupId: string
  revision: number
  updatedBotIds: string[]
  deferredRunningBotIds: string[]
  materializedFailedBotIds: string[]
}

export interface BatchSwitchModelGroupsResult {
  ok: boolean
  committed: boolean
  groups: TaskBotModelGroup[]
  results: BatchSwitchModelGroupItemResult[]
}

export interface SwitchImpactSummary {
  totalMembers: number
  willUpdateCount: number
  unchangedCount: number
  skippedOverrideCount: number
  runningNowCount: number
  independentPatrolCount: number
}

export interface SwitchImpactBotItem {
  botId: string
  name: string
  current: { provider: string; providerConfigId: string; model?: string; reasoningEffort?: string | null }
  status: "idle" | "running_chat" | "running_task" | "running_group" | "running_heartbeat"
  effectTiming: "immediate" | "next_turn" | "unchanged"
  hasIndependentPatrolModel: boolean
}

export interface TaskBot {
  groupDispatchPolicy?: TaskBotGroupDispatchPolicy
  pinned?: boolean
  pinnedAt?: string
  id: string
  name: string
  description?: string
  avatar?: TaskBotAvatar
  tags?: string[]
  skills?: TaskBotSkillBinding[]
  enabled: boolean
  provider: string
  providerConfigId?: string
  model?: string
  reasoningEffort?: string
  executionMode?: string
  worktreeMode?: string
  workspacePath?: string
  permissionMode?: string
  heartbeat?: TaskBotHeartbeatConfig
  heartbeatState?: TaskBotHeartbeatState
  scheduleSummary?: TargetScheduleSummary
  webhook?: TaskBotWebhookConfig
  hasHookToken?: boolean
  hookTokenPrefix?: string
  hookTokenUpdatedAt?: string
  hasWebhookSecret?: boolean
  lastActiveAt?: string
  createdAt?: string
  lastMessagePreview?: string
  lastMessageRole?: "user" | "assistant"
  pendingConfirmSummary?: string
  lastMessageAt?: string
  updatedAt?: string
  sourceTemplateId?: string
  activeSummary?: string
  activitySummary?: TaskBotActivitySummary
  modelGroupId?: string
  modelGroupName?: string
  modelGroupRevision?: number
  modelConfigSource?: "independent" | "group" | "group_override"
  /** 当前活跃对话实际使用的模型（后端增量透出） */
  activeSessionModel?: string
  /** 当前活跃对话实际使用的提供方（后端增量透出） */
  activeSessionProvider?: string
  /** 存在活跃对话且最新模型配置尚未生效，需新开对话后生效 */
  modelPendingNewSession?: boolean
  stats?: {
    totalTasks?: number
    activeTasks?: number
    awaitingConfirmation?: number
    runningChatCount?: number
    runningScheduleCount?: number
    pendingApprovalCount?: number
    pendingInputCount?: number
    knowledgeFileCount?: number
  }
}

import type { ComputerUseSession } from "@/lib/computer-use-protocol"
import type { MemoryRecallTrace, MemoryTurnCapturedEvent } from "@/lib/memory-api"
import type { RawSessionEventEntry, SessionInputRequest } from "@/lib/sessions-api"

export type TaskBotAttachment = BotGroupAttachment

export type PlanStepStatus = "pending" | "inProgress" | "completed" | (string & {})

export interface PlanStep {
  step: string
  status: PlanStepStatus
}

export interface PlanSnapshot {
  /** 可选单行计划说明（≤200 字符） */
  explanation?: string
  /** 步骤清单（1~24 条，单条 step ≤120 字符） */
  steps: PlanStep[]
  /** 仅在轮次失败/中断/取消且留档时置为 true；实时态与正常完成态省略 */
  interrupted?: boolean
  /** ISO-8601 最近更新时间 */
  updatedAt: string
}

export interface TaskBotChatMessage {
  processTurnId?: string
  id: string
  role: "user" | "assistant" | "system"
  content: string
  createdAt?: string
  provider?: string
  model?: string
  reasoningEffort?: string
  usage?: BotGroupMessageUsage
  sourceLabel?: string
  taskId?: string
  taskEvent?: string
  attachments?: TaskBotAttachment[]
  plan?: PlanSnapshot
  memoryCapture?: MemoryTurnCapturedEvent
  memoryTrace?: MemoryRecallTrace
  groupCallback?: TaskBotGroupCallbackMeta
  groupDispatches?: TaskBotGroupDispatchProposal[]
  /** 办公模式「先出计划」单轮标记（仅正常完成时落盘至助手消息）。 */
  officePlanMode?: boolean
  /** 被引用消息快照（PATROL-60 统一引用回复）。 */
  quote?: MessageQuoteRef
  /** 本轮结构化返回附件（PATROL-80）。 */
  returnedAttachments?: SessionReturnedAttachment[]
  returnedAttachmentsTruncatedCount?: number
  /** 对话内权威结构化成品卡片引用（PRD-34 Phase 1，上限 10 条）。 */
  deliverables?: Array<{
    artifactId: string
    versionGroupId: string
    versionNum: number
    displayTitle: string
    fileName: string
    category: "doc" | "sheet" | "ppt" | "pdf" | "image"
    ext: string
    sizeBytes: number
    isPrecisionRevised?: boolean
    thumbReady?: boolean
  }>
  deliverablesTruncated?: boolean
}

export type TaskBotGroupDispatchAttachmentSource =
  | { source: "workspace"; path: string }
  | { source: "home"; path: string }
  | { source: "chat_attachment"; attachmentId: string }

export type TaskBotGroupDispatchStatus = "pending" | "dispatched" | "cancelled"

export type TaskBotGroupCallbackStatus = "pending" | "delivered" | "failed"

export interface TaskBotGroupCallbackArtifactRef {
  label: string
  path?: string
  url?: string
  kind?: "artifact" | "attachment"
}
export interface TaskBotGroupCallbackMeta {
  dispatchId: string
  groupId: string
  groupName: string
  rootMessageSeq: number
  finalMessageSeq: number
  status: "completed" | "failed"
  mode: "auto" | "manual"
  finalSenderName?: string
  taskTitle?: string
  artifacts?: TaskBotGroupCallbackArtifactRef[] // 硬上限 10 条
  truncated?: boolean
  wokeSourceBot: boolean
  deliveredMode: "started" | "queued" | "silent"
  threadFallbackToPrimary?: boolean
  callbackDepth: number // 固定 1
}

export interface BotGroupTaskCallbackState {
  status: "pending" | "delivered" | "failed"
  mode?: "auto" | "manual"
  lastFinalSeq?: number
  deliveredAt?: string
  sourceMessageId?: string
  error?: string
  /** 有界保留最近 20 个已成功回传幂等键 `${dispatchId}:${finalSeq}` */
  deliveredKeys?: string[]
}

export interface TaskCallbackInput {
  taskId?: string        // 与 messageSeq 至少传其一；传 taskId 时按任务看板 O(1) 定位
  messageSeq?: number    // 可选：指定某条群回复消息作为回传锚点（如群消息操作栏触发）
  summary?: string       // 可选：管理员编辑后的回传摘要（服务端硬截断 ≤4000 字符）
  wakeSourceBot?: boolean
  force?: boolean // 失败重试，已成功的消息仍由服务端去重
}

export interface TaskCallbackResponse {
  ok: true
  idempotent: boolean
  callback: {
    dispatchId: string
    sourceBotId: string
    sourceBotName: string
    sourceThreadId: string
    resolvedThreadId: string
    threadFallbackToPrimary?: boolean
    status: "completed" | "failed"
    mode: "manual"
    finalMessageSeq: number
    callbackMessageId: string
    wokeSourceBot: boolean
    deliveredMode: "started" | "queued" | "silent"
    deliveredAt: string
  }
  taskCallbackState: BotGroupTaskCallbackState
}

export interface TaskBotGroupDispatchProposal {
  autoDispatched?: boolean
  autoDispatchFallbackReason?: string
  autoCallback?: boolean
  wakeSourceBot?: boolean
  sourceThreadId?: string
  callbackStatus?: TaskBotGroupCallbackStatus
  callbackAt?: string
  callbackMessageId?: string
  callbackFinalSeq?: number
  callbackError?: string
  id: string
  status: TaskBotGroupDispatchStatus
  groupId: string
  groupName?: string
  candidateGroupIds?: string[]
  mentions: string[]
  content: string
  attachments: TaskBotGroupDispatchAttachmentSource[]
  deliveryMode?: "auto" | "queue"
  idempotencyKey?: string
  createdAt: string
  dispatchedGroupId?: string
  dispatchedGroupName?: string
  dispatchedMessageId?: string
  dispatchedMessageSeq?: number
  dispatchedAt?: string
  routedBotIds?: string[]
  steeredBotIds?: string[]
  attachmentCount?: number
  cancelledAt?: string
}

export interface BotGroupDispatchTargetMember {
  handle: string
  name: string
  role?: string
}

export interface BotGroupDispatchTargetSummary {
  groupId: string
  name: string
  description?: string
  memberHandles: string[]
  members: BotGroupDispatchTargetMember[]
  busyCount: number
}

export interface TaskBotDispatchReceipt {
  dispatchId: string
  groupId: string
  groupName: string
  groupMessageId: string
  groupMessageSeq: number
  routedBotIds: string[]
  steeredBotIds: string[]
  attachmentCount: number
  createdAt: string
}

export interface DispatchTaskBotToGroupInput {
  autoCallback?: boolean
  wakeSourceBot?: boolean
  proposalId?: string
  groupId?: string
  content?: string
  mentions?: string[]
  attachments?: TaskBotGroupDispatchAttachmentSource[]
  deliveryMode?: "auto" | "queue"
  sourceMessageId?: string
  idempotencyKey?: string
}

export interface BotGroupDispatchedFromMeta {
  autoCallback?: boolean
  wakeSourceBot?: boolean
  sourceBotId: string
  sourceBotName: string
  sourceThreadId: string
  sourceMessageId?: string
  dispatchId: string
}

export interface TaskBotPendingApproval {
  approvalId: string
  sessionId: string
  summary: string
  reason?: string
  requestMethod?: string
  command?: string
  createdAt: string
}

export interface TaskBotTask {
  id: string
  botId: string
  title: string
  status: string
  executionMode?: string
  stage?: string
  trigger?: "console" | "hook"
  callbackUrl?: string
  planSummary?: string
  resultSummary?: string
  errorMessage?: string
  pendingApproval?: TaskBotPendingApproval
  pendingInput?: SessionInputRequest
  createdAt?: string
  updatedAt?: string
  completedAt?: string
}

export interface TaskBotTaskDetail extends TaskBotTask {
  inputMarkdown?: string
  planMarkdown?: string
  resultMarkdown?: string
  hookDeliveries?: TaskBotWebhookDeliveryRecord[]
}

export interface TaskBotLiveActivity {
  processTurnId?: string
  kind?: string
  taskId?: string
  status?: string
  label?: string
  steps?: Array<{
    id?: string
    kind?: string
    title: string
    status?: string
    at?: string
    time?: string
    timestamp?: string
  }>
  plan?: PlanSnapshot
  reasoning?: string
  preview?: string
  updatedAt?: string
}

export interface TaskBotChatMessagePage {
  hasMore: boolean
  nextBeforeMessageId?: string
  totalCount: number
}

export interface TaskBotEffectiveMemoryProject {
  projectId: string | null
  name: string | null
  source: "thread_binding" | "bot_workspace" | "none"
  status: "active" | "invalid" | "none"
  invalidReason?: "project_not_found" | "project_forbidden"
}

export interface TaskBotChatProjectOption {
  projectId: string
  name: string
  canonicalRepoRoot: string
  activeCount: number
  isBotDefaultWorkspace: boolean
}

export interface UpdateTaskBotChatProjectBindingInput {
  mode?: "bind" | "clear" | "inherit_bot_workspace"
  projectId?: string | null
  interruptRunning?: boolean
  threadId?: string
}

export interface UpdateTaskBotChatProjectBindingResult {
  thread: NonNullable<TaskBotChatResponse["thread"]>
  sessionReset: boolean
  previousProjectId: string | null
  contextEpoch: number
}

export interface TaskBotChatResponse {
  ok: boolean
  thread?: {
    id: string
    status?: string
    deliveryMode?: string
    deliveredMode?: string
    queuedCount?: number
    boundProjectId?: string | null
    effectiveMemoryProject?: TaskBotEffectiveMemoryProject
    contextEpoch?: number
    contextResetBeforeMessageId?: string
    pendingApproval?: TaskBotPendingApproval
    pendingInput?: SessionInputRequest
    computerUseSessionId?: string
    computerUse?: ComputerUseSession
    messages: TaskBotChatMessage[]
  }
  activeTasks?: TaskBotTask[]
  messagePage?: TaskBotChatMessagePage
  liveActivity?: TaskBotLiveActivity | null
  heartbeatState?: TaskBotHeartbeatState
  scheduleSummary?: TargetScheduleSummary
  personaState?: {
    completeness?: number
    bootstrapStatus?: string
    missingDimensions?: string[]
  }
}

export interface TaskBotChatSendResponse {
  ok: boolean
  deliveryMode?: string
  deliveredMode?: string
  steered?: boolean
  queued?: boolean
  queuedCount?: number
  pendingQueueCount?: number
  reason?: string
  queueReason?: string
  thread?: {
    id: string
    status?: string
    deliveryMode?: string
    deliveredMode?: string
    queuedCount?: number
    pendingApproval?: TaskBotPendingApproval
    pendingInput?: SessionInputRequest
    messages?: TaskBotChatMessage[]
  }
}

export interface TaskBotChatInterruptResponse {
  ok: boolean
  stoppedChat?: boolean
  stoppedTasks?: number
  stoppedHeartbeat?: boolean
  stoppedSchedules?: number
  schedulePreserved?: boolean
  interruptedCount?: number
  clearedQueueCount?: number
  message?: string
  thread?: TaskBotChatResponse["thread"]
}

export interface BotGroupMember {
  available?: boolean
  botId: string
  name: string
  isLead?: boolean
  canWriteFiles?: boolean
  capabilities?: string[]
  resourceScopes?: string[]
  policyVersion?: number
  handle?: string
  focus?: string
  skills?: TaskBotSkillBinding[]
  provider?: string
  model?: string
  reasoningEffort?: string
  canSteer?: boolean
  agyNativeAppend?: boolean
  avatar?: TaskBotAvatar
  /** 成员当前活跃/绑定会话实际使用的模型 */
  activeSessionModel?: string
  activeSessionProvider?: string
  /** 成员当前最新配置的模型 */
  configuredModel?: string
  configuredProvider?: string
  /** 当前绑定会话模型与最新配置不一致，需新开对话后生效 */
  modelMismatch?: boolean
}

export interface BotGroupClaimRecord {
  botId: string
  handle: string
  name: string
  note: string
}

export interface BotGroupGlobalSettings {
  autoRouteProviderConfigId?: string
  autoRouteModel?: string
  autoRouteReasoningEffort?: string
  maxPerBotConcurrency?: number
  maxGlobalConcurrency?: number
  updatedAt?: string
}

export interface BotGroupOrchestration {
  autonomousEnabled?: boolean
  maxAutonomousHops?: number
  maxPingPongRounds?: number
  guidelines?: string
  autoRouteProviderConfigId?: string
  autoRouteModel?: string
  autoRouteReasoningEffort?: string
}

export type BotGroupAskUserStatus = "pending" | "resolved" | "dismissed"


export interface BotGroupPendingAskItem {
  review?: Review
  messageId: string
  seq: number
  botId: string
  senderName: string
  question: string
  options?: string[]
  createdAt: string
}

export interface BotGroupAskUpdatedChange {
  messageId: string
  seq: number
  askUserStatus: BotGroupAskUserStatus
  askResolvedBySeq?: number
  askResolvedReply?: string
  askResolvedAt?: string
}

export interface BotGroupAskUpdatedEventPayload {
  changes: BotGroupAskUpdatedChange[]
  pendingAsk: boolean
  pendingAskCount: number
  pendingAskQuestion?: string
  pendingAsks: BotGroupPendingAskItem[]
}

export type BotGroupPauseReason =
  | "hop_limit"
  | "pingpong_limit"
  | "awaiting_confirmation"
  | "interrupted_recovery"
  | "all_passed"

export interface BotGroupPauseState {
  id: string
  reason: BotGroupPauseReason
  summary: string
  taskRootSeq?: number
  taskId?: string
  waveKey?: string
  sourceSeq?: number
  extensionCount?: number
  canContinue: boolean
  pausedAt: string
}

export interface BotGroupResumeResponse {
  ok: boolean
  resumed?: boolean
  alreadyResumed?: boolean
  routeReason?: string
  pauseState?: BotGroupPauseState | null
}

export interface BotGroup {
  enabled?: boolean
  id: string
  name: string
  description?: string
  workspacePath?: string
  workspaceMode?: "git_repo" | "office_doc_only"
  worktreeMode?: "isolated" | "direct"
  worktree?: {
    mode: "isolated" | "direct"
    active: boolean
    path?: string
    branch?: string
  }
  members: BotGroupMember[]
  orchestration?: BotGroupOrchestration
  scheduleSummary?: TargetScheduleSummary
  diversityHint?: string
  sourceBlueprintId?: string
  createdAt?: string
  updatedAt?: string
  stats?: {
    messageCount?: number
    latestSeq?: number
    lastMessagePreview?: string
    lastMessageSenderName?: string
    lastMessageAt?: string
    activeWorkerCount?: number
    activeWorkerSummary?: string
    taskStatus?: "running" | "waiting" | "completed" | "failed" | "idle"
    runningWorkerCount?: number
    queuedWorkerCount?: number
    pendingApprovalCount?: number
    pendingInputCount?: number
    pendingAsk?: boolean
    pendingAskCount?: number
    pendingAskQuestion?: string
    pendingAsks?: BotGroupPendingAskItem[]
    pauseState?: BotGroupPauseState | null
  }
}

export type BotGroupFileScope = "workspace" | "deliverables" | "attachments"
export type TaskBotFileScope = "workspace" | "home"
export type BotGroupFilePreviewKind = "text" | "image" | "binary"

export interface BotGroupFileEntry {
  name: string
  displayName?: string
  path: string
  type: "file" | "directory"
  size: number | null
  modifiedAt: string
  previewKind?: BotGroupFilePreviewKind
}

export interface BotGroupDirectoryListing {
  groupId: string
  scope: BotGroupFileScope
  workspaceKind: "bound" | "managed"
  path: string
  parentPath: string | null
  entries: BotGroupFileEntry[]
  totalCount: number
  truncated: boolean
}

export interface TaskBotDirectoryListing {
  botId: string
  scope: TaskBotFileScope
  workspaceKind: "bound" | "managed"
  path: string
  parentPath: string | null
  entries: BotGroupFileEntry[]
  totalCount: number
  truncated: boolean
}

interface BotGroupFileMetadata {
  displayName: string
  size: number
  modifiedAt: string
  previewKind: BotGroupFilePreviewKind
  mimeType?: string
  line?: number
  column?: number
  entryType?: "file" | "directory"
  rootPath?: string
}

export interface OwnedBotGroupFile extends BotGroupFileMetadata {
  scope: BotGroupFileScope
  relativePath: string
  etag?: string
  readonly: false
  accessMode?: never
}

export interface ReferencedBotGroupFile extends BotGroupFileMetadata {
  accessMode: "referenced-readonly"
  fileToken?: string
  expiresAt?: string
  readonly: true
  canArchiveToDeliverables?: boolean
  relativePath?: string
  scope?: BotGroupFileScope | "external"
}

export type ResolvedBotGroupFile = OwnedBotGroupFile | ReferencedBotGroupFile

export interface ResolvedTaskBotFile {
  scope: TaskBotFileScope | "external"
  relativePath: string
  displayName: string
  size: number
  modifiedAt: string
  etag?: string
  previewKind?: BotGroupFilePreviewKind
  mimeType?: string
  line?: number
  column?: number
  entryType?: "file" | "directory"
  accessMode?: "referenced-readonly"
  rootPath?: string
  readonly?: boolean
}

export interface BotGroupAttachment {
  id: string
  originalName: string
  mimeType: string
  size: number
  kind: "image" | "file"
  relativePath?: string
  absolutePath?: string
  extractedTextRelativePath?: string
  extractedTextAbsolutePath?: string
  url?: string
}

export interface BotGroupMessageUsage {
  inputTokens: number
  outputTokens: number
  cachedInputTokens?: number
  totalTokens: number
  durationMs?: number
  tokensPerSecond?: number
}

export type BotGroupMessageKind = "chat" | "stage_event" | "bot_progress" | (string & {})

export interface BotGroupGitChangeFile {
  path: string
  originalPath?: string
  status?: string
  group?: "staged" | "unstaged" | "untracked"
  additions?: number
  insertions?: number
  deletions?: number
  committed?: boolean
}

export interface BotGroupGitChangeCommit {
  hash: string
  shortHash?: string
  subject?: string
}

export type BotGroupGitCommitState = "committed" | "uncommitted" | "partial"
export type BotGroupGitAttribution = "verified" | "unverified"
export type BotGroupGitAttributionReason = "concurrent_writers" | "cross_worktree" | "unknown"
export type BotGroupParallelFollowupState =
  | "forwarded_to_synthesis"
  | "no_successor"
  | "synthesis_failed"

export interface BotGroupActionArbitrationMeta {
  source?: string
  downgradedReason?: string
  parallelFollowupState?: BotGroupParallelFollowupState
  droppedTargets?: Array<{ botId: string; reason: string }>
  approvedBotIds?: string[]
}

export interface BotGroupGitChangesMeta {
  branch?: string | null
  baseSha?: string | null
  headSha?: string | null
  baseHeadSha?: string | null
  commits?: BotGroupGitChangeCommit[]
  commitHash?: string | null
  shortHash?: string | null
  totalFiles?: number
  additions?: number
  insertions?: number
  deletions?: number
  hasUncommitted?: boolean
  commitState?: BotGroupGitCommitState
  uncommittedCount?: number
  attribution?: BotGroupGitAttribution
  attributionReason?: BotGroupGitAttributionReason
  worktreePath?: string
  truncated?: boolean
  files?: Array<string | BotGroupGitChangeFile>
  summary?: string
}

export interface BotGroupSynthesisRecovery {
  taskId: string
  waveKey: string
  branchSeqs: number[]
}

export interface BotGroupDemandAnchorItem {
  seq: number
  createdAt: string
  senderName: string
  preview: string
  attachmentCount: number
  hasImage: boolean
  isDecision: boolean
}

export interface BotGroupMessage {
  seq: number
  id?: string
  kind: BotGroupMessageKind
  senderType: "user" | "bot" | "system"
  senderBotId?: string
  senderName: string
  senderIsLead?: boolean
  senderModel?: string
  senderReasoningEffort?: string
  senderAvatar?: TaskBotAvatar
  content: string
  mentions?: string[]
  createdAt?: string
  attachments?: BotGroupAttachment[]
  meta?: Record<string, unknown> & {
    liveTurnId?: string
    usage?: BotGroupMessageUsage
    progress?: boolean
    sessionId?: string
    sourceMessageSeqs?: number[]
    synthesisRecovery?: BotGroupSynthesisRecovery
    memoryCapture?: MemoryTurnCapturedEvent
    memoryTrace?: MemoryRecallTrace
    gitChanges?: BotGroupGitChangesMeta
    actionArbitration?: BotGroupActionArbitrationMeta
    plan?: PlanSnapshot
    dispatchedFrom?: BotGroupDispatchedFromMeta
    askUser?: boolean
    askUserQuestion?: string
    review?: Review
    askUserOptions?: string[]
    askUserStatus?: BotGroupAskUserStatus
    askResolvedBySeq?: number
    askResolvedReply?: string
    askResolvedAt?: string
    askDismissReason?: string
    /** 对话内权威结构化成品卡片引用（PRD-34 Phase 1）。 */
    deliverables?: Array<{
      artifactId: string
      versionGroupId: string
      versionNum: number
      displayTitle: string
      fileName: string
      category: "doc" | "sheet" | "ppt" | "pdf" | "image"
      ext: string
      sizeBytes: number
      isPrecisionRevised?: boolean
      thumbReady?: boolean
    }>
    deliverablesTruncated?: boolean
    replyToAskSeq?: number
    replyToAskId?: string
    resolvedAskSeqs?: number[]
    replyToSeq?: number
    quote?: MessageQuoteRef
  }
  memoryCapture?: MemoryTurnCapturedEvent
  memoryTrace?: MemoryRecallTrace
}

export type BoardTaskColumnStatus = "attention" | "running" | "done" | "ignored"
export type BoardTaskAttentionReason =
  | "waiting_user"
  | "unclaimed"
  | "error_interrupted"
  | "partial_cancelled"
export type BoardStepState =
  | "queued"
  | "running"
  | "done"
  | "waiting"
  | "error"
  | "unclaimed"
export type TaskBoardRange = "today" | "7d" | "open"
export type TaskBoardMutateAction = "mark_done" | "reopen" | "ignore" | "restore"

export interface BoardTaskStep {
  id: string
  col: number
  botId?: string
  name: string
  roleLabel: string
  avatar?: TaskBotAvatar
  state: BoardStepState
  seq?: number
  durationMs?: number
  at?: string
  startedAt?: string
  summary: string
  artifact?: string
}

export interface BoardTaskEdge {
  from: string
  to: string
  tone: "done" | "running" | "waiting" | "error" | "pending"
}

export type BoardTaskResumeStrategy = "retry_synthesis" | "continue_task"

export interface BoardVersion {
  boardVersion?: number
  serverBootId?: string
  generatedAt?: string
}

export interface TaskResumeResponse extends BoardVersion {
  task: BotGroupBoardTask
  strategy: BoardTaskResumeStrategy
  rootSeq: number
  messageSeq: number
  deduped?: boolean
}

export interface BotGroupBoardTask {
  canResume?: boolean
  resumeStrategy?: BoardTaskResumeStrategy
  resumeBlockReason?: string
  id: string
  groupId: string
  groupName: string
  rootSeq: number
  latestSeq: number
  mergedMessageSeqs: number[]
  title: string
  fullTitle: string
  dispatchedFrom?: {
    sourceBotId?: string
    sourceBotName: string
    sourceThreadId?: string
    sourceMessageId?: string
    dispatchId: string
    autoCallback?: boolean
    wakeSourceBot?: boolean
  }
  callbackState?: BotGroupTaskCallbackState
  autoStatus: Exclude<BoardTaskColumnStatus, "ignored">
  attentionReason?: BoardTaskAttentionReason
  manualOverride?: { status: "done" | "ignored"; at: string }
  effectiveStatus: BoardTaskColumnStatus
  owner?: { botId?: string; name: string; avatar?: TaskBotAvatar }
  summary?: string
  artifact?: string
  mergeGroupId?: string
  steps: BoardTaskStep[]
  edges: BoardTaskEdge[]
  createdAt: string
  updatedAt: string
  completedAt?: string
}

export interface BotGroupBoardMergeGroup {
  id: string
  groupId: string
  primaryTaskId: string
  secondaryTaskIds: string[]
  label?: string
  summary?: string
  mergedAt: string
  createdAt: string
}

export interface TaskBoardGroupSummary {
  groupId: string
  name: string
  attentionCount: number
  runningCount: number
  doneCount: number
}

export interface TaskBoardActiveMember {
  botId: string
  name: string
  avatar?: TaskBotAvatar
  taskCount: number
}

export interface TaskBoardQueryResponse extends BoardVersion {
  ok: boolean
  generatedAt: string
  summary: {
    todayTotal: number
    todayDone: number
    attentionCount: number
    runningCount: number
    doneCount: number
    ignoredCount: number
  }
  groups: TaskBoardGroupSummary[]
  activeMembers: TaskBoardActiveMember[]
  tasks: BotGroupBoardTask[]
  mergeGroups: BotGroupBoardMergeGroup[]
  hasMoreByColumn?: {
    attention?: boolean
    running?: boolean
    done?: boolean
  }
}

export interface TaskBoardBadgeResponse {
  ok: boolean
  attentionCount: number
  runningCount: number
  todayDone: number
  todayTotal: number
  byGroup: Record<string, { attentionCount: number; runningCount: number }>
}

export interface TaskBoardMutateResponse {
  ok: boolean
  task: BotGroupBoardTask
  affectedTaskIds: string[]
  previousOverrides: Record<string, { status: "done" | "ignored"; at: string } | null>
}

export interface TaskBoardMergeCreateResponse {
  ok: boolean
  mergeGroup: BotGroupBoardMergeGroup
}

export interface BotGroupActiveTaskSummary {
  taskId: string
  rootSeq: number
  origin: string
  status: string
  completedBranches: number
  unfinishedBranches: number
  waitingSynthesis: boolean
  revision: number
  canManualSettle?: boolean
}

export interface BotGroupActiveTasksResponse {
  ok: boolean
  groupId: string
  taskIsolationMode?: string
  tasks: BotGroupActiveTaskSummary[]
  totalCount?: number
}

export interface SettleInterruptedTasksRequest {
  mode?: "selected" | "all_safe"
  taskIds?: string[]
  expectedRevisions?: Record<string, number>
  reason?: string
}

export interface SettleInterruptedTaskSkipItem {
  taskId: string
  code: "not_found" | "status_changed" | "active_hold" | "revision_mismatch"
  currentStatus?: string
  currentRevision?: number
}

export interface SettleInterruptedTasksResponse {
  ok: true
  groupId: string
  settled: Array<{ taskId: string; rootSeq: number; settledAt: string; revision: number }>
  skipped: SettleInterruptedTaskSkipItem[]
}

export interface TaskBoardMergeDeleteResponse {
  ok: boolean
  unmergedTaskIds: string[]
}

export type BotGroupSessionRebuildReason =
  | "initial"
  | "continue_failed"
  | "max_turns"
  | "bootstrap_changed"
  | "provider_changed"
  | "workspace_changed"
  | "session_missing"
  | "manual_reset"
  | (string & {})

export interface BotGroupSessionTurnCachePoint {
  turn: number
  inputTokens: number
  cachedInputTokens: number
  hitRate: number
  at?: string
}

export interface BotGroupSessionItem {
  sessionId: string
  botId: string
  botName: string
  botHandle?: string
  botIsLead?: boolean
  provider?: string
  model?: string
  activeSessionModel?: string
  activeSessionProvider?: string
  configuredModel?: string
  configuredProvider?: string
  modelMismatch?: boolean
  status: string
  isCurrentBinding: boolean
  isPendingSession?: boolean
  turnCount: number
  queuedTaskCount?: number
  eventCount?: number
  promptChars?: number
  estimatedPromptTokens?: number
  /** 单会话最近或累计输入缓存命中率（0-100） */
  cacheHitRate?: number
  usage?: BotGroupMessageUsage
  rebuildReason?: BotGroupSessionRebuildReason
  rebuildDetail?: string
  handoverCapsuleChars?: number
  startedAt?: string
  updatedAt?: string
}

export interface BotGroupSessionAuditSummary {
  turnCount: number
  totalPromptChars: number
  estimatedPromptTokens: number
  memoryBlocksCount: number
  memoryChars: number
  toolCallCount: number
  truncated: boolean
  /** 会话聚合输入缓存命中率（0-100） */
  cacheHitRate?: number
  /** 逐轮输入缓存命中率趋势点 */
  turnCacheTrend?: BotGroupSessionTurnCachePoint[]
}

export interface BotGroupPendingApproval {
  id: string
  sessionId: string
  summary: string
  reason?: string
  allowedDecisions?: string[]
  createdAt?: string
}

export interface BotGroupLiveActivity {
  turnId?: string
  runtimeTurnId?: string
  taskId?: string
  intentId?: string
  botId: string
  botName: string
  isLead?: boolean
  model?: string
  avatar?: TaskBotAvatar
  status: string
  queuedCount?: number
  label?: string
  startedAt?: string
  updatedAt?: string
  sessionId?: string
  sourceMessageSeqs?: number[]
  pendingApproval?: BotGroupPendingApproval
  pendingInput?: SessionInputRequest
  reasoning?: string
  preview?: string
  plan?: PlanSnapshot
  steps?: Array<{
    id?: string
    kind?: string
    title: string
    status?: string
    at?: string
    time?: string
    timestamp?: string
  }>
}

export interface BotGroupLiveDeltaPayload {
  /** 权威配对键 = activityKey（与 live.turnId、message.meta.liveTurnId 一致） */
  turnId: string
  botId: string
  botName: string
  botAvatar?: TaskBotAvatar
  isLead?: boolean
  model?: string
  /** 单 turnId 内单调递增序号（1, 2, 3...），前端用于防乱序/去重 */
  seq: number
  mode: "append" | "replace" | "clear"
  delta?: string
  text?: string
  /** 超单轮缓冲上限 64KB 时置 true */
  truncated?: boolean
  startedAt?: string
  updatedAt: string
}

export type AccountAvatarMode = "default" | "preset" | "custom"

export interface AccountProfile {
  username: string
  displayName: string
  avatarMode: AccountAvatarMode
  avatarPresetId?: string
  avatarUrl?: string
  avatarVersion: number
  updatedAt?: string
}

export interface GatewayHealth {
  ok: boolean
  gatewayName?: string
  gatewayVersion?: string
}

export interface CaptchaChallenge {
  captchaId: string
  imageSvg: string
  expiresInSeconds?: number
}

export interface ConsoleQrCapabilities {
  supported: boolean
}

export interface ConsoleQrChallenge {
  challengeId: string
  pollSecret: string
  qrUri: string
  qrSvg: string
  gatewayName?: string
  expiresAt: number | string
  expiresInSeconds: number
  pollIntervalMs: number
}

export type ConsoleQrPollStatus =
  | "pending"
  | "scanned"
  | "rejected"
  | "expired"
  | "consumed"
  | "approved"

export interface ConsoleQrPollResponse {
  status: ConsoleQrPollStatus
  expiresAt?: number | string
  auth?: {
    token: string
    username: string
    gatewayName?: string
    profile?: AccountProfile
  }
}

function buildInputResolveBody(
  answers: Record<string, string[]>,
  opts?: {
    skippedQuestionIds?: string[]
    submissionId?: string
    continueAfterTurn?: boolean
    cancel?: boolean
  }
) {
  return {
    answers,
    ...(opts?.skippedQuestionIds?.length ? { skippedQuestionIds: opts.skippedQuestionIds } : {}),
    ...(opts?.submissionId ? { submissionId: opts.submissionId } : {}),
    ...(typeof opts?.continueAfterTurn === "boolean"
      ? { continueAfterTurn: opts.continueAfterTurn }
      : {}),
    ...(opts?.cancel ? { cancel: true } : {}),
  }
}

export type StorageCleanupCategory = "plugins" | "profile_cache" | "history_backups"
export type StorageDisk = NonNullable<StorageSummaryResponse["disk"]>
export interface StoragePolicy {
  autoReclaimWorktrees: boolean
  worktreeIdleDays: number
  keepPluginVersions: number
  compressColdArchives: boolean
}
export interface StorageSummaryResponse {
  ok: true
  scannedAt: string
  scanning: boolean
  stale: boolean
  disk?: {
    lowSpace: boolean
    checkedAt: string
    path: string
    label?: string
    totalBytes: number
    usedBytes: number
    freeBytes: number
    usedPercent: number
  }
  rcodexTotalBytes: number
  reclaimableBytes: number
  categories: Array<{
    id: StorageCleanupCategory | "botgroup_worktrees" | "botgroup_archives" | "sessions_and_logs"
    label: string
    bytes: number
    fileCount: number
    reclaimableBytes: number
    autoCleanable: boolean
    riskLevel: "safe" | "caution"
    topItems: Array<{
      id: string
      label: string
      path: string
      bytes: number
      version?: string
      lastModifiedAt?: string
      active?: boolean
    }>
  }>
  externalHints?: Array<{ id: string; label: string; path: string; bytes: number }>
  policy: StoragePolicy
}
export interface StorageCleanupRequest {
  mode: "dry_run" | "execute"
  targets: Array<{ categoryId: StorageCleanupCategory; itemIds?: string[] }>
  policyOverrides?: { keepPluginVersions?: number }
}
export interface StorageCleanupResponse {
  ok: true
  mode: StorageCleanupRequest["mode"]
  estimatedBytes: number
  reclaimedBytes: number
  deletedCount: number
  plannedItems: Array<{ categoryId: string; label: string; path: string; bytes: number }>
  totalPlannedCount: number
  skipped: Array<{ path: string; reason: string }>
  errors: string[]
}

import type {AgentSnapshot, ReleaseRequest, ReleaseResult} from "./agent-resources"

const todoPath=(group:string,id?:string)=>`/botgroups/${encodeURIComponent(group)}/todos${id?"/"+encodeURIComponent(id):""}`
export const gatewayApi = {
  getProxy: (signal: AbortSignal) => requestJson<ProxySnapshot>("/console-api/system/proxy", { signal, cache: "no-store" }),
  saveProxy: (draft: ProxyInput) => requestJson<ProxySnapshot>("/console-api/system/proxy",{method:"PUT",body:JSON.stringify(draft),timeoutMs:15000}),
  testProxy: (draft: ProxyInput,targetUrl?:string) => requestJson<ProxyResult>("/console-api/system/proxy/test",{method:"POST",body:JSON.stringify({draft,targetUrl}),timeoutMs:15000}),
  listTodos:(group:string)=>requestJson<import("./botgroup-todo").Snapshot>(todoPath(group)),
  createTodo:(group:string,body:import("./botgroup-todo").Draft & {status:"note"|"ready"})=>requestJson(todoPath(group),{method:"POST",body:JSON.stringify(body)}),
  patchTodo:(group:string,id:string,body:Partial<import("./botgroup-todo").Draft> & {status?:"note"|"ready"|"done"})=>requestJson(todoPath(group,id),{method:"PATCH",body:JSON.stringify(body)}),
  deleteTodo:(group:string,id:string)=>requestJson(todoPath(group,id),{method:"DELETE"}),
  clearDone:(group:string)=>requestJson(todoPath(group,"clear-done"),{method:"POST",body:"{}"}),
  configureTodos:(group:string,body:Partial<import("./botgroup-todo").Config>)=>requestJson(todoPath(group,"auto-config"),{method:"PATCH",body:JSON.stringify(body)}),
  dispatchTodo:(group:string,id:string,confirmQueueWhenBusy=false)=>requestJson(todoPath(group,id)+"/dispatch",{method:"POST",body:JSON.stringify({confirmQueueWhenBusy})}),
  getAgentResources: (refresh=false, signal?: AbortSignal) =>
    requestJson<AgentSnapshot>(`/console-api/system/agent-resources?refresh=${refresh?1:0}`,{signal}),
  releaseAgentResources: (body: ReleaseRequest) =>
    requestJson<ReleaseResult>("/console-api/system/agent-resources/release",{method:"POST",body:JSON.stringify(body)}),
  getStorageDisk: () => requestJson<{ ok: true; disk: StorageDisk }>("/console-api/system/storage/disk"),
  getStorageSummary: (refresh = false) =>
    requestJson<StorageSummaryResponse>(`/console-api/system/storage/summary?refresh=${refresh ? 1 : 0}`),
  runStorageCleanup: (payload: StorageCleanupRequest) =>
    requestJson<StorageCleanupResponse>("/console-api/system/storage/cleanup", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateStoragePolicy: (payload: Partial<StoragePolicy>) =>
    requestJson<{ ok: true; policy: StoragePolicy }>("/console-api/system/storage/policy", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  health: () => requestJson<GatewayHealth>("/healthz"),
  captcha: () => requestJson<CaptchaChallenge>("/auth/captcha"),
  login: (body: { username: string; password: string; captchaId: string; captchaAnswer: string }) =>
    requestJson<{
      token: string
      username: string
      gatewayName?: string
      profile?: AccountProfile
    }>("/auth/login", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  tokenLogin: (token: string) =>
    requestJson<{
      token: string
      username: string
      gatewayName?: string
      profile?: AccountProfile
    }>("/auth/token-login", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  consoleQrCapabilities: (signal?: AbortSignal) =>
    requestJson<ConsoleQrCapabilities>("/auth/console-qr/capabilities", {
      method: "GET",
      cache: "no-store",
      controlPlane: true,
      timeoutMs: 5_000,
      signal,
    }),
  createConsoleQrChallenge: (signal?: AbortSignal) =>
    requestJson<ConsoleQrChallenge>("/auth/console-qr/challenges", {
      method: "POST",
      body: "{}",
      cache: "no-store",
      controlPlane: true,
      timeoutMs: 10_000,
      signal,
    }),
  pollConsoleQrChallenge: (challengeId: string, pollSecret: string, signal?: AbortSignal) =>
    requestJson<ConsoleQrPollResponse>(
      `/auth/console-qr/challenges/${encodeURIComponent(challengeId)}/poll`,
      {
        method: "POST",
        body: JSON.stringify({ pollSecret }),
        cache: "no-store",
        controlPlane: true,
        timeoutMs: 10_000,
        signal,
      }
    ),
  summary: () => requestJson<Record<string, unknown>>("/console-api/summary"),
  listTaskBots: (signal?: AbortSignal) =>
    requestJson<{ ok: boolean; bots: TaskBot[] }>("/taskbots", { signal }),
  listTaskBotModelGroups: (signal?: AbortSignal) =>
    requestJson<{ ok: boolean; groups: TaskBotModelGroup[] }>("/taskbots/model-groups", { signal }),
  createTaskBotModelGroup: (input: {
    name: string
    description?: string
    provider: string
    providerConfigId: string
    model?: string | null
    reasoningEffort?: string | null
    memberBotIds?: string[]
    allowTransfer?: boolean
    transferFromOtherGroups?: boolean
    expectedSourceRevisions?: Record<string, number>
  }) =>
    requestJson<ModelGroupMembersResult & { transferredMembers: string[] }>("/taskbots/model-groups", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateTaskBotModelGroup: (
    groupId: string,
    input: {
      name?: string
      description?: string
      provider?: string
      providerConfigId?: string
      model?: string | null
      reasoningEffort?: string | null
      expectedRevision?: number
    }
  ) =>
    requestJson<{
      ok: boolean
      group: TaskBotModelGroup
      updatedBotIds: string[]
      deferredRunningBotIds: string[]
      skippedOverrideBotIds: string[]
      materializedFailedBotIds: string[]
    }>(`/taskbots/model-groups/${encodeURIComponent(groupId)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  deleteTaskBotModelGroup: (groupId: string) =>
    requestJson<{ ok: boolean; detachedBotIds: string[]; materializedFailedBotIds?: string[] }>(`/taskbots/model-groups/${encodeURIComponent(groupId)}`, { method: "DELETE" }),
  updateTaskBotModelGroupMembers: (
    groupId: string,
    input: {
      botIds?: string[]
      addBotIds?: string[]
      removeBotIds?: string[]
      allowTransfer?: boolean
      transferFromOtherGroups?: boolean
      expectedRevision?: number
      expectedSourceRevisions?: Record<string, number>
    }
  ) =>
    requestJson<ModelGroupMembersResult & { addedBotIds: string[]; removedBotIds: string[] }>(`/taskbots/model-groups/${encodeURIComponent(groupId)}/members`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  batchSwitchTaskBotModelGroups: (input: BatchSwitchModelGroupsInput) =>
    requestJson<BatchSwitchModelGroupsResult>("/taskbots/model-groups/batch-switch", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  previewTaskBotModelGroupSwitch: (groupId: string, input: { provider: string; providerConfigId: string; model?: string; reasoningEffort?: string; expectedRevision?: number }) =>
    requestJson<{ ok: boolean; target: { provider: string; providerConfigId: string; model?: string; reasoningEffort?: string | null }; summary: SwitchImpactSummary; affectedBots: SwitchImpactBotItem[] }>(`/taskbots/model-groups/${encodeURIComponent(groupId)}/switch-preview`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  switchTaskBotModelGroup: (groupId: string, input: { provider: string; providerConfigId: string; model?: string; reasoningEffort?: string; expectedRevision?: number }) =>
    requestJson<{ ok: boolean; group: TaskBotModelGroup; updatedBotIds: string[]; deferredRunningBotIds: string[] }>(`/taskbots/model-groups/${encodeURIComponent(groupId)}/switch`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  listAvailableTaskBotSkills: (refresh = false, signal?: AbortSignal) =>
    requestJson<{ ok: boolean; skills: TaskBotAvailableSkill[] }>(
      refresh ? "/taskbots/skills?refresh=1" : "/taskbots/skills",
      { signal }
    ),
  uploadTaskBotFile: (id: string, item: FileUpload) =>
    uploadDirectoryFile(`/taskbots/${encodeURIComponent(id)}/workspace-files/upload`, { scope: "workspace" }, item),
  listTaskBotFiles: (
    botId: string,
    opts?: { scope?: TaskBotFileScope; path?: string; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams()
    if (opts?.scope) qs.set("scope", opts.scope)
    if (opts?.path) qs.set("path", opts.path)
    const query = qs.toString()
    return requestJson<{ ok: boolean; listing: TaskBotDirectoryListing }>(
      `/taskbots/${encodeURIComponent(botId)}/workspace-files${query ? `?${query}` : ""}`,
      { signal: opts?.signal }
    )
  },
  resolveTaskBotFileLink: (botId: string, href: string, signal?: AbortSignal, messageId?: string, threadId?: string) => {
    const qs = new URLSearchParams({ href })
    if (messageId?.trim()) qs.set("messageId", messageId.trim())
    if (threadId?.trim()) qs.set("threadId", threadId.trim())
    return requestJson<{ ok: boolean; file: ResolvedTaskBotFile }>(
      `/taskbots/${encodeURIComponent(botId)}/workspace-files/resolve?${qs.toString()}`,
      { signal }
    )
  },
  readTaskBotFileContent: (
    botId: string,
    scope: TaskBotFileScope,
    filePath: string,
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams({ scope, path: filePath })
    return requestText(
      `/taskbots/${encodeURIComponent(botId)}/workspace-files/content?${qs.toString()}`,
      signal
    )
  },
  downloadTaskBotFile: (
    botId: string,
    scope: TaskBotFileScope,
    filePath: string,
    opts?: { inline?: boolean; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams({ scope, path: filePath })
    if (opts?.inline) qs.set("inline", "1")
    return requestBlob(
      `/taskbots/${encodeURIComponent(botId)}/workspace-files/download?${qs.toString()}`,
      "*/*",
      opts?.signal,
      120_000
    )
  },
  createTaskBot: (input: CreateTaskBotPayloadInput & { groupDispatchPolicy?: TaskBotGroupDispatchPolicy }) =>
    requestJson<{ ok: boolean; bot: TaskBot; hookToken?: string; missingSkills?: string[] }>(
      "/taskbots",
      {
        method: "POST",
        body: JSON.stringify(input),
      }
    ),
  generateTaskBotAiDraft: (
    input: GenerateTaskBotAiDraftInput,
    signal?: AbortSignal
  ) =>
    requestJson<TaskBotAiDraftResponse>("/taskbots/ai-draft", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
      timeoutMs: resolveAiDraftRequestTimeoutMs(input.reasoningEffort),
    }),
  pinTaskBot: (botId: string) =>
    requestJson<{ ok: true; bot: TaskBot }>(`/taskbots/${encodeURIComponent(botId)}/pin`, { method: "POST" }),
  unpinTaskBot: (botId: string) =>
    requestJson<{ ok: true; bot: TaskBot }>(`/taskbots/${encodeURIComponent(botId)}/unpin`, { method: "POST" }),
  deleteTaskBot: (botId: string) =>
    requestJson<{ ok: boolean }>(`/taskbots/${encodeURIComponent(botId)}`, {
      method: "DELETE",
    }),
  getTaskBotProcess: (botId: string, turnId: string, after: number, signal: AbortSignal) => {
    const query = new URLSearchParams({ turnId, after: String(after), limit: "100" })
    return requestJson<import("./taskbot-process").ProcessPage>(
      `/taskbots/${encodeURIComponent(botId)}/chat/process?${query}`,
      { signal }
    )
  },
  getTaskBotChat: (
    botId: string,
    opts?:
      | AbortSignal
      | {
          limit?: number
          beforeMessageId?: string
          afterMessageId?: string
          signal?: AbortSignal
        }
  ) => {
    const normalized =
      opts && typeof opts === "object" && "aborted" in opts
        ? { signal: opts as AbortSignal }
        : (opts as
            | {
                limit?: number
                beforeMessageId?: string
                afterMessageId?: string
                signal?: AbortSignal
              }
            | undefined)
    const qs = new URLSearchParams()
    if (normalized?.limit && Number.isFinite(normalized.limit)) {
      qs.set("limit", String(Math.floor(normalized.limit)))
    }
    if (normalized?.beforeMessageId) qs.set("beforeMessageId", normalized.beforeMessageId)
    if (normalized?.afterMessageId) qs.set("afterMessageId", normalized.afterMessageId)
    const query = qs.toString()
    return requestJson<TaskBotChatResponse>(
      `/taskbots/${encodeURIComponent(botId)}/chat${query ? `?${query}` : ""}`,
      { signal: normalized?.signal }
    )
  },
  sendTaskBotChat: (
    botId: string,
    content: string,
    runtime?: {
      provider?: string
      providerConfigId?: string | null
      model?: string | null
      reasoningEffort?: string | null
    },
    attachments?: TaskBotAttachment[],
    options?: { officePlanMode?: boolean; quote?: MessageQuoteRef }
  ) =>
    requestJson<TaskBotChatSendResponse>(`/taskbots/${encodeURIComponent(botId)}/chat/messages`, {
      method: "POST",
      body: JSON.stringify({
        content,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(runtime ? normalizeTaskBotChatRuntime(runtime) : {}),
        ...(options?.officePlanMode === true ? { officePlanMode: true } : {}),
        ...(options?.quote ? { quote: options.quote } : {}),
      }),
    }),
  uploadTaskBotAttachments: async (botId: string, files: File[]) => {
    const form = new FormData()
    for (const file of files) {
      form.append("files", file, file.name)
    }
    const payload = await requestFormData<{ ok?: boolean; attachments?: TaskBotAttachment[] }>(
      `/taskbots/${encodeURIComponent(botId)}/chat/attachments`,
      form
    )
    return Array.isArray(payload.attachments) ? payload.attachments : []
  },
  downloadTaskBotAttachment: (botId: string, attachmentId: string) =>
    requestBlob(getTaskBotAttachmentPath(botId, attachmentId), "*/*", undefined, 120_000),
  interruptTaskBotChat: (botId: string, options?: { resetSession?: boolean }) =>
    requestJson<TaskBotChatInterruptResponse>(`/taskbots/${encodeURIComponent(botId)}/chat/interrupt`, {
      method: "POST",
      body: JSON.stringify(
        typeof options?.resetSession === "boolean"
          ? { resetSession: options.resetSession }
          : {}
      ),
    }),
  clearTaskBotChat: (botId: string) =>
    requestJson<{ ok: boolean; thread?: TaskBotChatResponse["thread"]; activeTasks?: unknown[] }>(
      `/taskbots/${encodeURIComponent(botId)}/chat`,
      { method: "DELETE" }
    ),
  listTaskBotChatProjects: (botId: string, signal?: AbortSignal) =>
    requestJson<{ ok: boolean; items: TaskBotChatProjectOption[] }>(
      `/taskbots/${encodeURIComponent(botId)}/chat/projects`,
      { signal }
    ),
  updateTaskBotChatProjectBinding: (
    botId: string,
    body: UpdateTaskBotChatProjectBindingInput
  ) =>
    requestJson<{ ok: boolean } & UpdateTaskBotChatProjectBindingResult>(
      `/taskbots/${encodeURIComponent(botId)}/chat/project-binding`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      }
    ),
  listTaskBotDispatchGroups: (botId: string, signal?: AbortSignal) =>
    requestJson<{ ok: boolean; items: BotGroupDispatchTargetSummary[] }>(
      `/taskbots/${encodeURIComponent(botId)}/chat/dispatch-groups`,
      { signal }
    ),
  dispatchTaskBotChatToGroup: (
    botId: string,
    body: DispatchTaskBotToGroupInput,
    threadId?: string
  ) =>
    requestJson<{
      ok: boolean
      idempotent: boolean
      dispatch: TaskBotDispatchReceipt
      proposal?: TaskBotGroupDispatchProposal
    }>(`/taskbots/${encodeURIComponent(botId)}/${threadId ? `chats/${encodeURIComponent(threadId)}` : "chat"}/dispatch-to-group`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  cancelTaskBotGroupDispatch: (botId: string, proposalId: string) =>
    requestJson<{
      ok: boolean
      idempotent: boolean
      proposal: TaskBotGroupDispatchProposal
    }>(
      `/taskbots/${encodeURIComponent(botId)}/chat/group-dispatches/${encodeURIComponent(proposalId)}/cancel`,
      {
        method: "POST",
        body: JSON.stringify({}),
      }
    ),
  getTaskBotFiles: (botId: string, signal?: AbortSignal) =>
    requestJson<{
      ok: boolean
      files: { identity: string; soul: string; memory: string; heartbeat?: string }
    }>(`/taskbots/${encodeURIComponent(botId)}/files`, { signal }),
  saveTaskBotFiles: (
    botId: string,
    files: { identity?: string; soul?: string; memory?: string; heartbeat?: string }
  ) =>
    requestJson<{ ok: boolean }>(`/taskbots/${encodeURIComponent(botId)}/files`, {
      method: "PUT",
      body: JSON.stringify(files),
    }),
  getTaskBotHeartbeat: (botId: string, signal?: AbortSignal) =>
    requestJson<{
      ok: boolean
      heartbeat: TaskBotHeartbeatConfig
      state: TaskBotHeartbeatState
      checklist: string
    }>(`/taskbots/${encodeURIComponent(botId)}/heartbeat`, { signal }),
  runTaskBotHeartbeatNow: (botId: string) =>
    requestJson<{
      ok: boolean
      run: TaskBotHeartbeatRunRecord
      heartbeat: TaskBotHeartbeatConfig
      state: TaskBotHeartbeatState
      checklist: string
    }>(`/taskbots/${encodeURIComponent(botId)}/heartbeat/run-once`, {
      method: "POST",
      body: "{}",
    }),
  getTaskBotWorklogs: (
    botId: string,
    opts?: { date?: string; source?: string; limit?: number; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams()
    if (opts?.date) qs.set("date", opts.date)
    if (opts?.source && opts.source !== "all") qs.set("source", opts.source)
    if (opts?.limit && Number.isFinite(opts.limit)) qs.set("limit", String(Math.floor(opts.limit)))
    const query = qs.toString()
    return requestJson<TaskBotWorklogsResponse>(
      `/taskbots/${encodeURIComponent(botId)}/worklogs${query ? `?${query}` : ""}`,
      { signal: opts?.signal }
    )
  },
  updateTaskBot: (botId: string, patch: Record<string, unknown> & { tags?: string[] | null }) =>
    requestJson<{ ok: boolean; bot: TaskBot }>(`/taskbots/${encodeURIComponent(botId)}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  rotateTaskBotHookToken: (botId: string) =>
    requestJson<{ ok: boolean; bot: TaskBot; hookToken: string }>(
      `/taskbots/${encodeURIComponent(botId)}/hook-token/rotate`,
      {
        method: "POST",
        body: JSON.stringify({}),
      }
    ),
  testTaskBotWebhook: (botId: string, url?: string) =>
    requestJson<{ ok: boolean; delivery: TaskBotWebhookDeliveryRecord }>(
      `/taskbots/${encodeURIComponent(botId)}/webhook/test`,
      {
        method: "POST",
        body: JSON.stringify(url?.trim() ? { url: url.trim() } : {}),
      }
    ),
  listTaskBotTasks: (
    botId: string,
    opts?: { status?: string; limit?: number; offset?: number }
  ) => {
    const params = new URLSearchParams()
    if (opts?.status) params.set("status", opts.status)
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit))
    if (opts?.offset !== undefined) params.set("offset", String(opts.offset))
    const query = params.toString()
    return requestJson<{
      ok: boolean
      items: TaskBotTask[]
      total: number
      offset: number
      limit: number
    }>(`/taskbots/${encodeURIComponent(botId)}/tasks${query ? `?${query}` : ""}`)
  },
  getTaskBotTaskDetail: (botId: string, taskId: string) =>
    requestJson<{ ok: boolean; task: TaskBotTaskDetail }>(
      `/taskbots/${encodeURIComponent(botId)}/tasks/${encodeURIComponent(taskId)}`
    ),
  replayTaskBotWebhook: (botId: string, taskId: string) =>
    requestJson<{ ok: boolean; delivery: TaskBotWebhookDeliveryRecord }>(
      `/taskbots/${encodeURIComponent(botId)}/tasks/${encodeURIComponent(taskId)}/webhook/replay`,
      {
        method: "POST",
        body: JSON.stringify({}),
      }
    ),
  confirmTaskBotTask: (botId: string, taskId: string, action: "confirm" | "revise" | "cancel", note?: string) =>
    requestJson<{ ok: boolean }>(
      `/taskbots/${encodeURIComponent(botId)}/tasks/${encodeURIComponent(taskId)}/${action}`,
      {
        method: "POST",
        body: JSON.stringify({ note: note || "" }),
      }
    ),
  resolveTaskBotChatApproval: (
    botId: string,
    approvalId: string,
    decision: "approved" | "rejected",
    note?: string
  ) =>
    requestJson<{ ok: boolean }>(
      `/taskbots/${encodeURIComponent(botId)}/chat/approvals/${encodeURIComponent(approvalId)}`,
      {
        method: "POST",
        body: JSON.stringify({ decision, ...(note ? { note } : {}) }),
      }
    ),
  resolveTaskBotTaskApproval: (
    botId: string,
    taskId: string,
    approvalId: string,
    decision: "approved" | "rejected",
    note?: string
  ) =>
    requestJson<{ ok: boolean }>(
      `/taskbots/${encodeURIComponent(botId)}/tasks/${encodeURIComponent(taskId)}/approvals/${encodeURIComponent(approvalId)}`,
      {
        method: "POST",
        body: JSON.stringify({ decision, ...(note ? { note } : {}) }),
      }
    ),
  resolveTaskBotChatInput: (
    botId: string,
    requestId: string,
    answers: Record<string, string[]>,
    opts?: {
      skippedQuestionIds?: string[]
      submissionId?: string
      continueAfterTurn?: boolean
      cancel?: boolean
    }
  ) =>
    requestJson<{ ok: boolean; request: SessionInputRequest; thread?: TaskBotChatResponse["thread"] }>(
      `/taskbots/${encodeURIComponent(botId)}/chat/inputs/${encodeURIComponent(requestId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify(buildInputResolveBody(answers, opts)),
      }
    ),
  resolveTaskBotTaskInput: (
    botId: string,
    taskId: string,
    requestId: string,
    answers: Record<string, string[]>,
    opts?: {
      skippedQuestionIds?: string[]
      submissionId?: string
      continueAfterTurn?: boolean
      cancel?: boolean
    }
  ) =>
    requestJson<{ ok: boolean; request: SessionInputRequest; task?: TaskBotTask }>(
      `/taskbots/${encodeURIComponent(botId)}/tasks/${encodeURIComponent(taskId)}/inputs/${encodeURIComponent(requestId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify(buildInputResolveBody(answers, opts)),
      }
    ),
  resolveBotGroupApproval: (
    groupId: string,
    sessionId: string,
    approvalId: string,
    decision: "approved" | "always" | "rejected"
  ) =>
    requestJson<unknown>(
      `/botgroups/${encodeURIComponent(groupId)}/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}/resolve`,
      { method: "POST", body: JSON.stringify({ decision }) }
    ),
  fetchBotGroupImage: (groupId: string, sessionId: string, path: string, signal?: AbortSignal) =>
    requestBlob(
      `/botgroups/${encodeURIComponent(groupId)}/sessions/${encodeURIComponent(sessionId)}/images?${new URLSearchParams({ path, preview: "1" })}`,
      "image/*",
      signal
    ),
  resolveBotGroupInput: (
    groupId: string,
    requestId: string,
    answers: Record<string, string[]>,
    opts?: {
      skippedQuestionIds?: string[]
      submissionId?: string
      continueAfterTurn?: boolean
      cancel?: boolean
    }
  ) =>
    requestJson<{ ok: boolean; request: SessionInputRequest }>(
      `/botgroups/${encodeURIComponent(groupId)}/inputs/${encodeURIComponent(requestId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify(buildInputResolveBody(answers, opts)),
      }
    ),
  listTaskBotPresetAvatars: () =>
    requestJson<{ ok: boolean; avatars: TaskBotPresetAvatar[] }>("/taskbots/preset-avatars"),
  uploadAvatarMedia: (payload: { dataBase64: string; posterBase64?: string }) =>
    requestJson<{ ok: boolean; mediaUrl: string; mediaKind: "image" | "video"; posterUrl?: string }>(
      "/taskbots/avatar-media",
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  getBotGroupSettings: () =>
    requestJson<{ ok: boolean; settings: BotGroupGlobalSettings }>("/botgroups/settings"),
  updateBotGroupSettings: (patch: {
    autoRouteProviderConfigId?: string | null
    autoRouteModel?: string | null
    autoRouteReasoningEffort?: string | null
    maxPerBotConcurrency?: number | null
    maxGlobalConcurrency?: number | null
  }) =>
    requestJson<{ ok: boolean; settings: BotGroupGlobalSettings }>("/botgroups/settings", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  listBotGroups: (signal?: AbortSignal) =>
    requestJson<{ ok: boolean; groups: BotGroup[] }>("/botgroups", { signal }),
  createBotGroup: (input: {
    name: string
    description?: string
    workspacePath?: string
    workspaceMode?: "git_repo" | "office_doc_only"
    worktreeMode?: "isolated" | "direct"
    members: Array<{
      botId: string
      isLead?: boolean
      canWriteFiles?: boolean
      capabilities?: string[]
      handle?: string
      focus?: string
    }>
    orchestration?: BotGroupOrchestration
  }) =>
    requestJson<{ ok: boolean; group: BotGroup }>("/botgroups", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  generateBotGroupAiDraft: (
    input: GenerateBotGroupAiDraftInput,
    signal?: AbortSignal
  ) =>
    requestJson<BotGroupAiDraftResponse>("/botgroups/ai-draft", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
      timeoutMs: resolveAiDraftRequestTimeoutMs(input.reasoningEffort),
    }),
  commitBotGroupAi: (input: CommitBotGroupAiInput, signal?: AbortSignal) =>
    requestJson<{
      ok?: boolean
      group: BotGroup
      createdBots: TaskBot[]
      reusedBotIds: string[]
    }>("/botgroups/ai-commit", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    }),
  updateBotGroup: (
    groupId: string,
    patch: {
      name?: string
      description?: string
      workspacePath?: string | null
      workspaceMode?: "git_repo" | "office_doc_only"
      worktreeMode?: "isolated" | "direct"
      members?: Array<{
        botId: string
        isLead?: boolean
        canWriteFiles?: boolean
        capabilities?: string[]
        handle?: string
        focus?: string
      }>
      orchestration?: BotGroupOrchestration
    }
  ) =>
    requestJson<{ ok: boolean; group: BotGroup }>(`/botgroups/${encodeURIComponent(groupId)}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  resetBotGroupContext: (groupId: string) =>
    requestJson<{ ok: boolean; clearedCount?: number }>(
      `/botgroups/${encodeURIComponent(groupId)}/reset-context`,
      {
        method: "POST",
        body: JSON.stringify({}),
      }
    ),
  deleteBotGroup: (groupId: string) =>
    requestJson<{ ok: boolean }>(`/botgroups/${encodeURIComponent(groupId)}`, {
      method: "DELETE",
    }),
  getBotGroupDemandAnchors: (
    groupId: string,
    { beforeSeq, limit = 50, includeDecisions, signal }: {
      beforeSeq?: number; limit?: number; includeDecisions?: boolean; signal?: AbortSignal
    } = {}
  ) => {
    const qs = new URLSearchParams({ limit: String(limit) })
    if (beforeSeq !== undefined) qs.set("beforeSeq", String(beforeSeq))
    if (includeDecisions) qs.set("includeDecisions", "1")
    return requestJson<{
      ok: true
      groupId: string
      items: BotGroupDemandAnchorItem[]
      latestSeq: number
      hasMore: boolean
      nextBeforeSeq: number | null
      scanTruncated: boolean
    }>(`/botgroups/${encodeURIComponent(groupId)}/demand-anchors?${qs}`, { signal })
  },
  getBotGroupTimeline: (
    groupId: string,
    opts?:
      | AbortSignal
      | {
          limit?: number
          beforeSeq?: number
          afterSeq?: number
          aroundSeq?: number
          signal?: AbortSignal
        }
  ) => {
    const normalized =
      opts && typeof opts === "object" && "aborted" in opts
        ? { signal: opts as AbortSignal }
        : (opts as
            | {
                limit?: number
                beforeSeq?: number
                afterSeq?: number
                aroundSeq?: number
                signal?: AbortSignal
              }
            | undefined)
    const qs = new URLSearchParams()
    qs.set("limit", String(normalized?.limit ?? 30))
    if (normalized?.beforeSeq !== undefined && Number.isFinite(normalized.beforeSeq)) {
      qs.set("beforeSeq", String(Math.floor(normalized.beforeSeq)))
    }
    if (normalized?.afterSeq !== undefined && Number.isFinite(normalized.afterSeq)) {
      qs.set("afterSeq", String(Math.floor(normalized.afterSeq)))
    }
    if (normalized?.aroundSeq !== undefined && Number.isFinite(normalized.aroundSeq)) {
      qs.set("aroundSeq", String(Math.floor(normalized.aroundSeq)))
    }
    return requestJson<{
      ok: boolean
      group?: BotGroup
      messages: BotGroupMessage[]
      liveActivities?: BotGroupLiveActivity[]
      hasMore?: boolean
      latestSeq?: number
      hasMoreOlder?: boolean
      hasMoreNewer?: boolean
      targetFound?: boolean
    }>(`/botgroups/${encodeURIComponent(groupId)}/timeline?${qs.toString()}`, {
      signal: normalized?.signal,
    })
  },
  retryBotGroupSynthesis: (groupId: string, taskId: string, waveKey?: string) =>
    requestJson<{ ok: boolean; taskId: string; waveKey: string; synthesizerBotId: string }>(
      `/botgroups/${encodeURIComponent(groupId)}/tasks/${encodeURIComponent(taskId)}/retry-synthesis`,
      { method: "POST", body: JSON.stringify({ waveKey }) }
    ),
  callbackBotGroupTaskToSource: (groupId: string, payload: TaskCallbackInput) =>
    requestJson<TaskCallbackResponse>(`/botgroups/${encodeURIComponent(groupId)}/task-callback`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getTaskBoard: (opts?: {
    groupId?: string
    range?: TaskBoardRange
    includeIgnored?: boolean
    limitPerColumn?: number
    signal?: AbortSignal
  }) => {
    const qs = new URLSearchParams()
    if (opts?.groupId) qs.set("groupId", opts.groupId)
    if (opts?.range) qs.set("range", opts.range)
    if (opts?.includeIgnored) qs.set("includeIgnored", "1")
    if (opts?.limitPerColumn !== undefined && Number.isFinite(opts.limitPerColumn)) {
      qs.set("limitPerColumn", String(Math.max(1, Math.min(100, Math.floor(opts.limitPerColumn)))))
    }
    const query = qs.toString()
    return requestJson<TaskBoardQueryResponse>(
      `/botgroups/task-board${query ? `?${query}` : ""}`,
      { signal: opts?.signal }
    )
  },
  getTaskBoardBadge: (signal?: AbortSignal) =>
    requestJson<TaskBoardBadgeResponse>("/botgroups/task-board/badge", { signal }),
  resumeTaskBoardTask: (groupId: string, taskId: string, body: {
    clientRequestId: string; expectedUpdatedAt?: string
  }) => requestJson<TaskResumeResponse>(
    `/botgroups/${encodeURIComponent(groupId)}/task-board/tasks/${encodeURIComponent(taskId)}/resume`,
    { method: "POST", body: JSON.stringify(body), timeoutMs: 30_000 }
  ),
  mutateTaskBoardTask: (
    groupId: string,
    taskId: string,
    body: { action: TaskBoardMutateAction; applyToMergeGroup?: boolean }
  ) =>
    requestJson<TaskBoardMutateResponse>(
      `/botgroups/${encodeURIComponent(groupId)}/task-board/tasks/${encodeURIComponent(taskId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      }
    ),
  createTaskBoardMerge: (
    groupId: string,
    body: {
      primaryTaskId: string
      secondaryTaskId: string
      label?: string
      summary?: string
    }
  ) =>
    requestJson<TaskBoardMergeCreateResponse>(
      `/botgroups/${encodeURIComponent(groupId)}/task-board/merges`,
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    ),
  deleteTaskBoardMerge: (groupId: string, mergeId: string, taskId?: string) => {
    const qs = taskId ? `?taskId=${encodeURIComponent(taskId)}` : ""
    return requestJson<TaskBoardMergeDeleteResponse>(
      `/botgroups/${encodeURIComponent(groupId)}/task-board/merges/${encodeURIComponent(mergeId)}${qs}`,
      {
        method: "DELETE",
      }
    )
  },
  getBotGroupActiveTasks: (groupId: string, signal?: AbortSignal) =>
    requestJson<BotGroupActiveTasksResponse>(
      `/botgroups/${encodeURIComponent(groupId)}/active-tasks`,
      { signal }
    ),
  settleInterruptedTasks: (groupId: string, body: SettleInterruptedTasksRequest) =>
    requestJson<SettleInterruptedTasksResponse>(
      `/botgroups/${encodeURIComponent(groupId)}/tasks/settle-interrupted`,
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    ),
  uploadBotGroupAttachments: async (groupId: string, files: File[], signal?: AbortSignal) => {
    const form = new FormData()
    for (const file of files) {
      form.append("files", file, file.name)
    }
    const payload = await requestFormData<{ ok?: boolean; attachments?: BotGroupAttachment[] }>(
      `/botgroups/${encodeURIComponent(groupId)}/attachments`,
      form,
      { signal }
    )
    return Array.isArray(payload.attachments) ? payload.attachments : []
  },
  downloadBotGroupAttachment: (groupId: string, attachmentId: string) =>
    requestBlob(getBotGroupAttachmentPath(groupId, attachmentId), "*/*", undefined, 120_000),
  listBotGroupSessions: (
    groupId: string,
    opts?: { limit?: number; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams()
    qs.set("limit", String(opts?.limit ?? 50))
    return requestJson<{ ok: boolean; sessions: BotGroupSessionItem[] }>(
      `/botgroups/${encodeURIComponent(groupId)}/sessions?${qs.toString()}`,
      { signal: opts?.signal }
    )
  },
  getBotGroupSessionEvents: (
    groupId: string,
    sessionId: string,
    opts?: { limit?: number; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams()
    qs.set("limit", String(opts?.limit ?? 200))
    return requestJson<{
      ok: boolean
      session?: BotGroupSessionItem
      events: RawSessionEventEntry[]
      auditSummary?: BotGroupSessionAuditSummary
    }>(
      `/botgroups/${encodeURIComponent(groupId)}/sessions/${encodeURIComponent(sessionId)}/events?${qs.toString()}`,
      { signal: opts?.signal }
    )
  },
  uploadBotGroupFile: (id: string, scope: "workspace" | "deliverables", item: FileUpload) =>
    uploadDirectoryFile(`/botgroups/${encodeURIComponent(id)}/files/upload`, { scope }, item),
  listBotGroupFiles: (
    groupId: string,
    opts?: { scope?: BotGroupFileScope; path?: string; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams()
    if (opts?.scope) qs.set("scope", opts.scope)
    if (opts?.path) qs.set("path", opts.path)
    const query = qs.toString()
    return requestJson<{ ok: boolean; listing: BotGroupDirectoryListing }>(
      `/botgroups/${encodeURIComponent(groupId)}/files${query ? `?${query}` : ""}`,
      { signal: opts?.signal }
    )
  },
  resolveBotGroupFileLink: (groupId: string, href: string, signal?: AbortSignal, messageSeq?: number) => {
    const qs = new URLSearchParams({ href })
    if (messageSeq && Number.isSafeInteger(messageSeq) && messageSeq > 0) qs.set("messageSeq", String(messageSeq))
    return requestJson<{ ok: boolean; file: ResolvedBotGroupFile }>(
      `/botgroups/${encodeURIComponent(groupId)}/files/resolve?${qs.toString()}`,
      { signal }
    )
  },
  readBotGroupFileContent: (
    groupId: string,
    scope: BotGroupFileScope,
    filePath: string,
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams({ scope, path: filePath })
    return requestText(
      `/botgroups/${encodeURIComponent(groupId)}/files/content?${qs.toString()}`,
      signal
    )
  },
  downloadBotGroupFile: (
    groupId: string,
    scope: BotGroupFileScope,
    filePath: string,
    opts?: { inline?: boolean; variant?: "thumb"; width?: number; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams({ scope, path: filePath })
    if (opts?.inline) qs.set("inline", "1")
    if (opts?.variant === "thumb") {
      qs.set("variant", "thumb")
      if (opts.width) qs.set("w", String(opts.width))
    }
    return requestBlob(
      `/botgroups/${encodeURIComponent(groupId)}/files/download?${qs.toString()}`,
      "*/*",
      opts?.signal,
      120_000
    )
  },
  resumeBotGroup: (
    groupId: string,
    body?: { pauseId?: string; taskRootSeq?: number }
  ) =>
    requestJson<BotGroupResumeResponse>(
      `/botgroups/${encodeURIComponent(groupId)}/resume`,
      {
        method: "POST",
        body: JSON.stringify(body ?? {}),
      }
    ),
  sendBotGroupMessage: (
    groupId: string,
    content: string,
    attachments?: BotGroupAttachment[],
    mentions?: string[],
    options?: {
      interrupt?: boolean
      deliveryMode?: "auto" | "queue"
      replyToAskSeq?: number
      selection?: ReviewSelection
      replyToAskId?: string
      replyToSeq?: number
      quote?: MessageQuoteRef
    }
  ) =>
    requestJson<{
      ok: boolean
      alreadyResolved?: boolean
      askStatus?: BotGroupAskUserStatus
      resolvedBySeq?: number
      pendingAsk?: boolean
      pendingAskCount?: number
      pendingAskQuestion?: string
      pendingAsks?: BotGroupPendingAskItem[]
      userMessage?: BotGroupMessage
      routedBotIds?: string[]
      routeReason?: string
      steeredBotIds?: string[]
    }>(
      `/botgroups/${encodeURIComponent(groupId)}/messages`,
      {
        method: "POST",
        body: JSON.stringify(options?.selection ? reviewBody(options.selection, options.replyToAskId, options.replyToAskSeq) : {
          content,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          ...(mentions && mentions.length > 0 ? { mentions } : {}),
          ...(options?.interrupt ? { interrupt: true } : {}),
          ...(options?.deliveryMode === "queue" ? { deliveryMode: "queue" } : {}),
          ...(typeof options?.replyToAskSeq === "number" &&
          Number.isFinite(options.replyToAskSeq)
            ? { replyToAskSeq: options.replyToAskSeq }
            : {}),
          ...(options?.replyToAskId?.trim()
            ? { replyToAskId: options.replyToAskId.trim() }
            : {}),
          ...(typeof options?.replyToSeq === "number" &&
          Number.isFinite(options.replyToSeq) &&
          options.replyToSeq > 0
            ? { replyToSeq: Math.trunc(options.replyToSeq) }
            : {}),
          ...(options?.quote ? { quote: options.quote } : {}),
        }),
      }
    ),
  submitBotGroupActiveInput: (
    groupId: string,
    taskId: string,
    body: {
      clientInputId: string
      intentId: string
      expectedTurnId: string
      mode: "append_current"
      text: string
    }
  ) =>
    requestJson<{
      ok: true
      inputId: string
      clientInputId: string
      taskId: string
      intentId: string
      expectedTurnId: string
      mode: "append_current"
      status:
        | "recorded"
        | "sending"
        | "accepted"
        | "rejected_not_applied"
        | "uncertain"
        | "revoked"
      version: number
      reasonCode?: string
      createdAt: string
      updatedAt: string
    }>(
      `/botgroups/${encodeURIComponent(groupId)}/tasks/${encodeURIComponent(taskId)}/inputs`,
      {
        method: "POST",
        cache: "no-store",
        body: JSON.stringify(body),
      }
    ),
  listBotGroupActiveInputs: (
    groupId: string,
    taskId: string,
    options?: { limit?: number; cursor?: string; signal?: AbortSignal }
  ) => {
    const params = new URLSearchParams()
    if (options?.limit) params.set("limit", String(options.limit))
    if (options?.cursor) params.set("cursor", options.cursor)
    const qs = params.toString()
    return requestJson<{
      ok: true
      taskId: string
      items: Array<{
        inputId: string
        clientInputId: string
        taskId: string
        intentId: string
        expectedTurnId: string
        mode: "append_current"
        status:
          | "recorded"
          | "sending"
          | "accepted"
          | "rejected_not_applied"
          | "uncertain"
          | "revoked"
        version: number
        reasonCode?: string
        createdAt: string
        updatedAt: string
      }>
      nextCursor?: string
      hasMore?: boolean
    }>(
      `/botgroups/${encodeURIComponent(groupId)}/tasks/${encodeURIComponent(taskId)}/inputs${qs ? `?${qs}` : ""}`,
      {
        method: "GET",
        cache: "no-store",
        signal: options?.signal,
      }
    )
  },
  dismissBotGroupAsk: (
    groupId: string,
    askRef: number | string,
    reason = "user_dismissed"
  ) =>
    requestJson<{
      ok: boolean
      alreadySettled?: boolean
      ask?: {
        messageId: string
        seq: number
        askUserStatus: BotGroupAskUserStatus
        askResolvedAt?: string
      }
      pendingAsk?: boolean
      pendingAskCount?: number
      pendingAskQuestion?: string
      pendingAsks?: BotGroupPendingAskItem[]
    }>(
      `/botgroups/${encodeURIComponent(groupId)}/asks/${encodeURIComponent(String(askRef))}/dismiss`,
      {
        method: "POST",
        body: JSON.stringify({ reason }),
      }
    ),
  transferBotGroupMessage: (
    sourceGroupId: string,
    payload: {
      targetGroupId: string
      sourceSeq?: number
      content: string
      mentions?: string[]
      autoCallback?: boolean
      includeArtifacts?: boolean
      clientTransferId?: string
    }
  ) =>
    requestJson<{
      ok: boolean
      dispatchId: string
      targetGroupId: string
      targetGroupName: string
      targetMessageSeq: number
      routedBotIds: string[]
      autoCallback: boolean
      idempotent?: boolean
    }>(`/botgroups/${encodeURIComponent(sourceGroupId)}/transfer`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listPendingBotGroupAsks: (
    sort: "oldest" | "newest" = "oldest",
    signal?: AbortSignal
  ) =>
    requestJson<{
      ok: boolean
      totalCount: number
      groupCount: number
      fetchedAt: string
      items: Array<{
        groupId: string
        groupName: string
        review?: Review
        askId: string
        seq: number
        botId: string
        senderName: string
        question: string
        options: string[]
        createdAt: string
        waitingMs: number
      }>
    }>(`/botgroups/pending-asks?sort=${sort}`, { signal }),
  interruptBotGroup: (
    groupId: string,
    options?: { botId?: string; resetSession?: boolean }
  ) =>
    requestJson<{ ok: boolean; interruptedCount?: number }>(
      `/botgroups/${encodeURIComponent(groupId)}/interrupt`,
      {
        method: "POST",
        body: JSON.stringify({
          ...(options?.botId ? { botId: options.botId } : {}),
          ...(typeof options?.resetSession === "boolean"
            ? { resetSession: options.resetSession }
            : {}),
        }),
      }
    ),
  getBotGroupGitStatus: (
    groupId: string,
    opts?: { offset?: number; limit?: number; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams({
      offset: String(Math.max(0, Math.floor(opts?.offset ?? 0))),
      limit: String(Math.max(1, Math.floor(opts?.limit ?? 50))),
    })
    return requestJson<WorkspaceGitStatusResponse>(
      `/botgroups/${encodeURIComponent(groupId)}/git/status?${qs.toString()}`,
      { signal: opts?.signal }
    )
  },
  getBotGroupGitBranches: (
    groupId: string,
    opts?: { query?: string; offset?: number; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams({
      offset: String(Math.max(0, Math.floor(opts?.offset ?? 0))),
    })
    if (opts?.query?.trim()) qs.set("query", opts.query.trim())
    return requestJson<{
      entries: WorkspaceGitBranch[]
      hasMore?: boolean
      nextOffset?: number
      total?: number
    }>(`/botgroups/${encodeURIComponent(groupId)}/git/branches?${qs.toString()}`, {
      signal: opts?.signal,
    })
  },
  getBotGroupGitHistory: (
    groupId: string,
    opts?: { limit?: number; cursor?: string; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams({
      limit: String(Math.max(1, Math.floor(opts?.limit ?? 20))),
    })
    if (opts?.cursor) qs.set("cursor", opts.cursor)
    return requestJson<{
      state: "repository" | "not-repository"
      entries: WorkspaceGitCommit[]
      hasMore?: boolean
      nextCursor?: string | null
    }>(`/botgroups/${encodeURIComponent(groupId)}/git/history?${qs.toString()}`, {
      signal: opts?.signal,
    })
  },
  getBotGroupGitCommitFiles: (
    groupId: string,
    commit: string,
    opts?: { offset?: number; signal?: AbortSignal }
  ) => {
    const qs = new URLSearchParams({
      commit,
      offset: String(Math.max(0, Math.floor(opts?.offset ?? 0))),
    })
    return requestJson<{
      entries: Array<{ path: string; originalPath?: string; status: string }>
      hasMore?: boolean
      nextOffset?: number
      total?: number
    }>(`/botgroups/${encodeURIComponent(groupId)}/git/commit-files?${qs.toString()}`, {
      signal: opts?.signal,
    })
  },
  getBotGroupGitDiff: (
    groupId: string,
    params: {
      path: string
      originalPath?: string
      commit?: string
      group?: "staged" | "unstaged" | "untracked"
      cursor?: number
      limit?: number
      snapshotId?: string
      signal?: AbortSignal
    }
  ) => {
    const limit = Math.min(
      MAX_BOTGROUP_DIFF_PAGE_LINES,
      Math.max(1, Math.floor(params.limit ?? MAX_BOTGROUP_DIFF_PAGE_LINES))
    )
    const qs = new URLSearchParams({
      path: params.path,
      cursor: String(Math.max(0, Math.floor(params.cursor ?? 0))),
      limit: String(limit),
    })
    if (params.originalPath) qs.set("originalPath", params.originalPath)
    if (params.commit) qs.set("commit", params.commit)
    if (params.group) qs.set("group", params.group)
    if (params.snapshotId) qs.set("snapshotId", params.snapshotId)
    return requestJson<WorkspaceGitDiffResponse>(
      `/botgroups/${encodeURIComponent(groupId)}/git/diff?${qs.toString()}`,
      { signal: params.signal, timeoutMs: DIFF_READ_TIMEOUT_MS }
    )
  },
  getBotGroupGitCommitDiff: (
    groupId: string,
    params: {
      commit: string
      path: string
      originalPath?: string
      cursor?: number
      limit?: number
      snapshotId?: string
      signal?: AbortSignal
    }
  ) => {
    const limit = Math.min(
      MAX_BOTGROUP_DIFF_PAGE_LINES,
      Math.max(1, Math.floor(params.limit ?? MAX_BOTGROUP_DIFF_PAGE_LINES))
    )
    const qs = new URLSearchParams({
      commit: params.commit,
      path: params.path,
      cursor: String(Math.max(0, Math.floor(params.cursor ?? 0))),
      limit: String(limit),
    })
    if (params.originalPath) qs.set("originalPath", params.originalPath)
    if (params.snapshotId) qs.set("snapshotId", params.snapshotId)
    return requestJson<WorkspaceGitDiffResponse>(
      `/botgroups/${encodeURIComponent(groupId)}/git/commit-diff?${qs.toString()}`,
      { signal: params.signal, timeoutMs: DIFF_READ_TIMEOUT_MS }
    )
  },
}
