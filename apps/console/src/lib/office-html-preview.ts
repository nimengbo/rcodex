import {
  gatewayApi,
  getBotGroupAttachmentPath,
  getTaskBotAttachmentPath,
  requestBlob,
} from "./gateway-api.ts"
import { botGroupFileRoute } from "./desktop-file-actions.ts"
import { isHtmlFileName } from "./html-artifact-links.ts"
import { OFFICE_TASKBOT_PREVIEW_MAX_BYTES } from "./office-taskbot-preview-helpers.ts"
import { loadBotGroupHtmlPreviewBundle } from "./botgroup-html-preview-client.ts"
import {
  isAllowedHtmlPreviewScope,
  type BotGroupHtmlPreviewTarget,
  type HtmlPreviewLoadedAsset,
} from "./html-preview-protocol.ts"

export type OfficeHtmlSource = {
  name: string
  size?: number
} & (
  | {
      kind: "task"
      botId: string
      href: string
      messageId?: string
      threadId?: string
    }
  | {
      kind: "resolvedTask"
      botId: string
      scope: "workspace" | "home"
      path: string
    }
  | { kind: "attachment"; botId: string; attachmentId: string }
  | {
      kind: "resolvedGroup"
      groupId: string
      scope: "workspace" | "deliverables"
      path: string
    }
  | { kind: "group"; groupId: string; seq: number; href: string }
  | { kind: "groupAttachment"; groupId: string; attachmentId: string }
  | {
      kind: "local_file" | "deliverable"
      id: string
      download: (id: string, signal?: AbortSignal) => Promise<Blob>
    }
)

export function officeHtmlFileName(href: string) {
  href = href.trim()
  if (!isHtmlFileName(href) || href.startsWith("//")) return ""
  const sandboxMatch =
    /^sandbox:(?:\/\/(?:localhost)?(?=\/))?(\/(?![\\/])[^?#]*)(?:\?[^#]*)?(?:#.*)?$/i.exec(href)
  const isValidSandbox = Boolean(
    sandboxMatch &&
      !Array.from(sandboxMatch[1]).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
      !(() => {
        try {
          return decodeURIComponent(sandboxMatch[1]).split(/[\\/]/).includes("..")
        } catch {
          return true
        }
      })()
  )
  if (
    /^[a-z][\w+.-]*:/i.test(href) &&
    !isValidSandbox &&
    !/^(?:file:\/\/|[a-z]:[\\/])/i.test(href)
  )
    return ""
  return (
    href
      .replace(/^(?:file|sandbox):(?:\/\/(?:localhost)?(?=\/))?/i, "")
      .split(/[?#]/)[0]
      .replace(/:\d+(?::\d+)?$/, "")
      .split(/[\\/]/)
      .pop() || ""
  )
}

export function isOfficeHtml(item?: { ext?: string; title: string } | null) {
  const ext = item?.ext?.trim()
  return ext ? /^\.?html?$/i.test(ext) : isHtmlFileName(item?.title ?? "")
}

export class HtmlTooLarge extends Error {}
function checkSize(size?: number) {
  if (size !== undefined && size > OFFICE_TASKBOT_PREVIEW_MAX_BYTES)
    throw new HtmlTooLarge()
}

async function original(source: OfficeHtmlSource, signal: AbortSignal) {
  switch (source.kind) {
    case "task": {
      const { botId, href, messageId, threadId } = source
      const { file } = await gatewayApi.resolveTaskBotFileLink(
        botId,
        href,
        signal,
        messageId,
        threadId
      )
      signal.throwIfAborted()
      if (
        !file ||
        file.scope === "external" ||
        !file.relativePath ||
        !isHtmlFileName(file.relativePath)
      )
        throw new Error()
      checkSize(file.size)
      return gatewayApi.downloadTaskBotFile(
        botId,
        file.scope,
        file.relativePath,
        { signal }
      )
    }
    case "group": {
      const { groupId, href, seq } = source
      const { file } = await gatewayApi.resolveBotGroupFileLink(
        groupId,
        href,
        signal,
        seq
      )
      signal.throwIfAborted()
      if (!file || !isHtmlFileName(file.displayName)) throw new Error()
      checkSize(file.size)
      if (file.accessMode === "referenced-readonly") {
        if (!file.fileToken) throw new Error()
        return requestBlob(
          botGroupFileRoute(groupId, "download", { fileToken: file.fileToken }),
          "*/*",
          signal
        )
      }
      return gatewayApi.downloadBotGroupFile(
        groupId,
        file.scope,
        file.relativePath,
        { signal }
      )
    }
    case "resolvedGroup":
      return gatewayApi.downloadBotGroupFile(
        source.groupId,
        source.scope,
        source.path,
        { signal }
      )
    case "resolvedTask":
      return gatewayApi.downloadTaskBotFile(
        source.botId,
        source.scope,
        source.path,
        { signal }
      )
    case "attachment":
      return requestBlob(
        getTaskBotAttachmentPath(source.botId, source.attachmentId),
        "*/*",
        signal
      )
    case "groupAttachment":
      return requestBlob(
        getBotGroupAttachmentPath(source.groupId, source.attachmentId),
        "*/*",
        signal
      )
    default:
      return source.download(source.id, signal)
  }
}

// 元数据只用于提前拒绝，解码前再次检查实际体积，撤销后不再交付内容。
export async function readOfficeHtml(
  source: OfficeHtmlSource,
  signal: AbortSignal
): Promise<{
  html: string
  blob: Blob
  previewAssets?: HtmlPreviewLoadedAsset[]
  previewPartial?: boolean
}> {
  signal.throwIfAborted()
  checkSize(source.size)
  if (source.kind === "resolvedGroup") {
    const enhanced = await loadBotGroupHtmlPreviewBundle(
      { groupId: source.groupId, scope: source.scope, path: source.path },
      signal
    )
    signal.throwIfAborted()
    if (enhanced.kind === "enhanced") {
      const html = enhanced.bundle.html
      if (!html.trim()) throw new Error()
      return {
        html,
        blob: new Blob([html], { type: "text/html;charset=utf-8" }),
        previewAssets: enhanced.bundle.assets,
        previewPartial: enhanced.bundle.partial,
      }
    }
  }
  if (source.kind === "group") {
    const { groupId, href, seq } = source
    const { file } = await gatewayApi.resolveBotGroupFileLink(groupId, href, signal, seq)
    signal.throwIfAborted()
    if (!file || !isHtmlFileName(file.displayName)) throw new Error()
    checkSize(file.size)
    const ownedTarget: BotGroupHtmlPreviewTarget | null =
      file.accessMode !== "referenced-readonly" &&
      isAllowedHtmlPreviewScope(file.scope) &&
      file.relativePath
        ? { groupId, scope: file.scope, path: file.relativePath }
        : null
    if (ownedTarget) {
      const enhanced = await loadBotGroupHtmlPreviewBundle(ownedTarget, signal)
      signal.throwIfAborted()
      if (enhanced.kind === "enhanced" && enhanced.bundle.html.trim()) {
        return {
          html: enhanced.bundle.html,
          blob: new Blob([enhanced.bundle.html], { type: "text/html;charset=utf-8" }),
          previewAssets: enhanced.bundle.assets,
          previewPartial: enhanced.bundle.partial,
        }
      }
    }
    const blob = file.accessMode === "referenced-readonly"
      ? (file.fileToken
          ? await requestBlob(botGroupFileRoute(groupId, "download", { fileToken: file.fileToken }), "*/*", signal)
          : (() => { throw new Error() })())
      : await gatewayApi.downloadBotGroupFile(groupId, file.scope, file.relativePath, { signal })
    signal.throwIfAborted()
    checkSize(blob.size)
    const html = await blob.text()
    signal.throwIfAborted()
    if (!html.trim()) throw new Error()
    return { html, blob }
  }
  const blob = await original(source, signal)
  signal.throwIfAborted()
  checkSize(blob.size)
  const html = await blob.text()
  signal.throwIfAborted()
  if (!html.trim()) throw new Error()
  return { html, blob }
}

export function taskHtmlSource(
  req: import("./office-taskbot-preview-helpers.ts").OfficeTaskBotFilePreviewRequest
): OfficeHtmlSource | null {
  const name =
    officeHtmlFileName(req.displayName || "") ||
    officeHtmlFileName(req.relativePath)
  if (!name) return null
  const base = { botId: req.botId, name, size: req.sizeBytes }
  if (req.attachmentId)
    return { ...base, kind: "attachment", attachmentId: req.attachmentId }
  return {
    ...base,
    kind: "resolvedTask",
    scope: req.scope,
    path: req.relativePath,
  }
}

// 仅转义原文的左括号，保留真实地址与标签。脱敏后再解码，避免正文伪造按钮。
function escapeLinkText(text: string) {
  return text.replaceAll("⟦", "⟦:")
}

export function decodeLinkText(text: string) {
  return text.replaceAll("⟦:", "⟦")
}

export function splitGroupHtmlLinks(text: string) {
  return text.split(/⟦([0-9]+)⟧/).map((part, i) =>
    i % 2 ? Number(part) : decodeLinkText(part)
  )
}

// 在消息脱敏前保存文件地址；显示文本不暴露本地绝对路径。
export function groupHtmlLinks(text: string) {
  const links: { href: string; name: string; label: string }[] = []
  const content = text.replace(
    /```[\s\S]*?```|~~~[\s\S]*?~~~|(?<!!)\[([^\]\n]*)\]\(([^\s)]+)\)|⟦/g,
    (raw, label?: string, path?: string) => {
      if (!path) return escapeLinkText(raw)
      const href = path.replace(/^<|>$/g, "")
      const name = officeHtmlFileName(href)
      if (!name) return escapeLinkText(raw)
      const index =
        links.push({
          href,
          name,
          label: label && !/[\\/]/.test(label) ? label : name,
        }) - 1
      return "⟦" + index + "⟧"
    }
  )
  return { links, content: links.length ? content : text }
}
