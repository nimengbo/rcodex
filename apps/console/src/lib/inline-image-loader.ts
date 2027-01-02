import {
  MAX_ATTACHMENT_DISK_FILE_BYTES,
  captureAttachmentCacheEpoch,
  readCachedBlobWithMeta,
  writeCachedBlobWithMeta,
} from "./attachment-cache.ts"
import {
  gatewayApi,
  GatewayApiError,
  getConsoleAuthRevision,
  getStoredToken,
  subscribeAuthRevision,
  requestBlob,
} from "./gateway-api.ts"
import {
  getActiveRemoteNode,
  subscribeRemoteNodeSelection,
} from "./remote-node-selection.ts"
import { groupGeneratedPath } from "./group-generated-image.ts"
import { limited } from "./inline-media.ts"

export type Owner = { group?: string; bot?: string; session?: string }
export type Picture = {
  blob: Blob
  thumb: boolean
  size: number
  gif: boolean
  ratio?: number
}
type PictureMeta = Omit<Picture, "blob">

const MAX_MEMORY_ENTRIES = 48
const MAX_MEMORY_BYTES = 32 * 1024 * 1024

const cache = new Map<string, Picture>()
// 记录已解析图片的稳定定位与修订标识，供大图灯箱零网络请求探测原图磁盘缓存。
const resolvedMetaCache = new Map<
  string,
  { stableLocator: Record<string, unknown>; revision: string }
>()
let bytes = 0

function rememberInMemory(key: string, pic: Picture) {
  if (pic.blob.size > MAX_MEMORY_BYTES) return
  const existing = cache.get(key)
  if (existing) {
    bytes -= existing.blob.size
    cache.delete(key)
  }
  bytes += pic.blob.size
  cache.set(key, pic)
  while (cache.size > MAX_MEMORY_ENTRIES || bytes > MAX_MEMORY_BYTES) {
    const oldest = cache.keys().next().value!
    bytes -= cache.get(oldest)!.blob.size
    cache.delete(oldest)
  }
}

export function clearInlineImageMemoryCache() {
  cache.clear()
  resolvedMetaCache.clear()
  bytes = 0
}

/** 仅查询内存与 IndexedDB 中的已缓存原图（width=0），绝不发起网络请求。 */
export async function peekCachedOriginal(
  owner: Owner,
  href: string,
  signal?: AbortSignal
): Promise<Picture | undefined> {
  const activeNode = getActiveRemoteNode()
  const epoch = activeNode.epoch
  const nodeId = activeNode.id
  const auth = getConsoleAuthRevision()
  const token = getStoredToken()
  const cacheEpoch = captureAttachmentCacheEpoch()
  const memKey = JSON.stringify([epoch, auth, owner, href, 0])
  const memHit = cache.get(memKey)
  if (memHit && !memHit.thumb) {
    cache.delete(memKey)
    cache.set(memKey, memHit)
    return memHit
  }

  let persistentParts: unknown[] | null
  const isGenerated = Boolean(
    owner.group && /\.rcodex\/generated-images\//i.test(decodeURIComponent(href))
  )
  if (isGenerated) {
    const path = groupGeneratedPath(href, owner.session)
    if (!path) return undefined
    persistentParts = [
      nodeId,
      token,
      "inline-image",
      buildOwnerKey(owner),
      { kind: "generated", path },
      0,
    ]
  } else {
    const metaKey = JSON.stringify([epoch, auth, buildOwnerKey(owner), href])
    const resolved = resolvedMetaCache.get(metaKey)
    if (!resolved) return undefined
    persistentParts = [
      nodeId,
      token,
      "inline-image",
      buildOwnerKey(owner),
      resolved.stableLocator,
      0,
      resolved.revision,
    ]
  }

  const cached = await readCachedBlobWithMeta<PictureMeta>(
    persistentParts,
    cacheEpoch
  ).catch(() => undefined)
  if (
    signal?.aborted ||
    epoch !== getActiveRemoteNode().epoch ||
    auth !== getConsoleAuthRevision() ||
    !cached?.meta ||
    cached.meta.thumb
  ) {
    return undefined
  }
  const restored: Picture = {
    blob: cached.blob,
    size: cached.meta.size ?? cached.blob.size,
    thumb: false,
    gif: Boolean(cached.meta.gif),
    ratio: cached.meta.ratio,
  }
  if (restored.blob.size <= MAX_ATTACHMENT_DISK_FILE_BYTES) {
    rememberInMemory(memKey, restored)
  }
  return restored
}

subscribeRemoteNodeSelection(clearInlineImageMemoryCache)
subscribeAuthRevision(clearInlineImageMemoryCache)

function buildOwnerKey(owner: Owner) {
  return {
    group: owner.group ?? "",
    bot: owner.bot ?? "",
    session: owner.session ?? "",
  }
}

function buildRevisionFromFile(file: {
  etag?: unknown
  modifiedAt?: unknown
  size?: unknown
}): string {
  if (typeof file.etag === "string" && file.etag.trim()) {
    return file.etag.trim()
  }
  if (file.modifiedAt !== undefined && file.modifiedAt !== null && String(file.modifiedAt).trim()) {
    return `${String(file.modifiedAt).trim()}:${file.size ?? ""}`
  }
  return ""
}

export function loadPicture(
  owner: Owner,
  href: string,
  width: number,
  signal: AbortSignal,
  refresh = false
) {
  const activeNode = getActiveRemoteNode()
  const epoch = activeNode.epoch
  const nodeId = activeNode.id
  const auth = getConsoleAuthRevision()
  const token = getStoredToken()
  const cacheEpoch = captureAttachmentCacheEpoch()
  const memKey = JSON.stringify([epoch, auth, owner, href, width])

  function check() {
    signal.throwIfAborted()
    if (
      epoch !== getActiveRemoteNode().epoch ||
      auth !== getConsoleAuthRevision()
    )
      throw new DOMException("Expired", "AbortError")
  }

  return limited(signal, async () => {
    check()
    const hit = cache.get(memKey)
    if (hit && !refresh) {
      cache.delete(memKey)
      cache.set(memKey, hit)
      return hit
    }

    const { group, bot, session } = owner
    const root = group
      ? "/botgroups/" + encodeURIComponent(group) + "/files"
      : "/taskbots/" + encodeURIComponent(bot!) + "/workspace-files"
    const qs = new URLSearchParams({ inline: "1" })
    if (width) {
      qs.set("variant", "thumb")
      qs.set("w", String(width))
    }

    const isGenerated = Boolean(
      group && /\.rcodex\/generated-images\//i.test(decodeURIComponent(href))
    )
    let persistentParts: unknown[] | null = null
    let revision = ""
    let previousCached: { blob: Blob; etag: string; meta?: PictureMeta } | undefined

    if (isGenerated) {
      const path = groupGeneratedPath(href, session)
      if (!path) throw new GatewayApiError("Unavailable", 403)
      qs.set("scope", "workspace")
      qs.set("path", path)
      // 生成图不走 resolve：持久化键不含短时令牌，后续通过 If-None-Match 复用 304 缓存。
      persistentParts = [
        nodeId,
        token,
        "inline-image",
        buildOwnerKey(owner),
        { kind: "generated", path },
        width,
      ]
      if (!refresh) {
        previousCached = await readCachedBlobWithMeta<PictureMeta>(
          persistentParts,
          cacheEpoch
        ).catch(() => undefined)
        check()
      }
    } else {
      const { file } = group
        ? await gatewayApi.resolveBotGroupFileLink(group, href, signal)
        : await gatewayApi.resolveTaskBotFileLink(bot!, href, signal)
      check()
      // 目录链接严禁发起图片下载，直接静默跳过防破图。
      if (file.entryType === "directory") {
        throw new GatewayApiError("Directory", 400, "file_is_directory")
      }
      if ("fileToken" in file && file.fileToken) qs.set("fileToken", file.fileToken)
      else if ("scope" in file && file.scope && file.scope !== "external") {
        qs.set("scope", file.scope)
        qs.set("path", file.relativePath || "")
      } else {
        throw new GatewayApiError("Unavailable", 403)
      }

      revision = buildRevisionFromFile(
        file as unknown as { etag?: unknown; modifiedAt?: unknown; size?: unknown }
      )
      // 严禁将短时 fileToken 写入缓存键，仅使用稳定路径/引用定位与服务端修订标识。
      const stableLocator =
        "scope" in file && file.scope && file.scope !== "external" && file.relativePath
          ? { kind: "workspace", scope: file.scope, path: file.relativePath }
          : { kind: "href", href }

      if (revision) {
        resolvedMetaCache.set(
          JSON.stringify([epoch, auth, buildOwnerKey(owner), href]),
          {
            stableLocator,
            revision,
          }
        )
        if (resolvedMetaCache.size > 256) {
          const oldest = resolvedMetaCache.keys().next().value
          if (oldest !== undefined) resolvedMetaCache.delete(oldest)
        }
        persistentParts = [
          nodeId,
          token,
          "inline-image",
          buildOwnerKey(owner),
          stableLocator,
          width,
          revision,
        ]
        if (!refresh) {
          const cached = await readCachedBlobWithMeta<PictureMeta>(
            persistentParts,
            cacheEpoch
          ).catch(() => undefined)
          check()
          if (cached?.meta) {
            const restored: Picture = {
              blob: cached.blob,
              size: cached.meta.size ?? cached.blob.size,
              thumb: Boolean(cached.meta.thumb),
              gif: Boolean(cached.meta.gif),
              ratio: cached.meta.ratio,
            }
            if (restored.blob.size <= MAX_ATTACHMENT_DISK_FILE_BYTES) {
              rememberInMemory(memKey, restored)
            }
            return restored
          }
        }
      }
    }

    let headers = new Headers()
    const blob = await requestBlob(
      root + "/download?" + qs,
      "image/*",
      signal,
      60000,
      (h) => {
        headers = h
      },
      isGenerated && previousCached?.etag
        ? { "If-None-Match": previousCached.etag }
        : undefined,
      isGenerated ? previousCached?.blob : undefined
    )
    check()

    let pic: Picture
    if (isGenerated && previousCached?.meta && blob === previousCached.blob) {
      pic = {
        blob,
        size: previousCached.meta.size ?? blob.size,
        thumb: Boolean(previousCached.meta.thumb),
        gif: Boolean(previousCached.meta.gif),
        ratio: previousCached.meta.ratio,
      }
    } else {
      if (!/^image\/(png|jpe?g|gif|webp)$/i.test(blob.type.split(";")[0]))
        throw new GatewayApiError("Unavailable", 403)
      const size = Number(headers.get("X-Image-Original-Bytes")) || blob.size
      const w = Number(headers.get("X-Image-Width")),
        h = Number(headers.get("X-Image-Height"))
      pic = {
        blob,
        size,
        thumb: headers.get("X-Image-Variant") === "thumb",
        gif:
          size > 500 * 1024 &&
          headers.get("X-Image-Original-Mime") === "image/gif",
        ratio: w > 0 && h > 0 ? w / h : undefined,
      }
    }

    if (blob.size <= MAX_ATTACHMENT_DISK_FILE_BYTES) {
      rememberInMemory(memKey, pic)
      const responseEtag =
        headers.get("etag") ||
        (isGenerated && blob === previousCached?.blob ? previousCached.etag : "")
      const shouldPersist =
        persistentParts &&
        (isGenerated ? Boolean(responseEtag) : Boolean(revision)) &&
        !(isGenerated && blob === previousCached?.blob)
      if (shouldPersist && persistentParts) {
        const meta: PictureMeta = {
          size: pic.size,
          thumb: pic.thumb,
          gif: pic.gif,
          ...(pic.ratio !== undefined ? { ratio: pic.ratio } : {}),
        }
        void writeCachedBlobWithMeta(
          persistentParts,
          { blob, etag: responseEtag || revision, meta },
          cacheEpoch
        ).catch(() => undefined)
      }
    }
    return pic
  })
}
