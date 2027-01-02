import { parseSessionReturnedAttachments, returnedFileHref, type FileLinkContext, type SessionReturnedAttachment } from "@/lib/session-returned-attachments"
import { InlineImageGallery } from "@/components/inline-image-gallery"
import { markdownMediaBlocks, fileName } from "@/lib/inline-media"
import * as React from "react"
import { FileIcon } from "lucide-react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { cn } from "@/lib/utils"
import {
  extractInlineCodeMentionToken,
  findMentionMatchesInText,
  type BotGroupMentionMatcher,
} from "@/lib/botgroup-mention-matcher"
import {
  countCodeBlockLines,
  shouldCollapseCodeBlock,
} from "@/lib/markdown-code-collapse"

const EXTERNAL_PROTOCOL_RE = /^(https?:|mailto:|tel:)/i
const BLOCKED_PROTOCOL_RE = /^(javascript:|vbscript:|data:)/i
const SCHEME_PREFIX_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/
const SANDBOX_FILE_HREF_RE =
  /^sandbox:(?:\/\/(?:localhost)?(?=\/))?(\/(?![\\/])[^?#]*)(?:\?[^#]*)?(#.*)?$/i

function isValidSandboxFileHref(href: string): boolean {
  const match = SANDBOX_FILE_HREF_RE.exec(href.trim())
  if (!match) return false
  const rawPath = match[1]
  if (Array.from(rawPath).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return false
  }
  return !decoded.split(/[\\/]/).includes("..")
}

function isExternalHref(href: string): boolean {
  return EXTERNAL_PROTOCOL_RE.test(href)
}

function isLocalFileHref(href: string): boolean {
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith("#")) return false
  if (isExternalHref(trimmed) || BLOCKED_PROTOCOL_RE.test(trimmed)) return false
  if (/^file:/i.test(trimmed)) return true
  if (/^sandbox:/i.test(trimmed)) return isValidSandboxFileHref(trimmed)
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return true
  const scheme = trimmed.match(SCHEME_PREFIX_RE)
  // 排除其他未知协议（如 custom://），但保留 `file.ts:12` 这类带行号的相对路径
  if (scheme && !/:\d+(?::\d+)?$/.test(trimmed)) {
    return false
  }
  return true
}

/**
 * 自定义 URL 净化：阻止 javascript:/vbscript:/data: 注入，同时保留 file:// 与本地相对路径
 * 交由自定义 <a> 渲染器拦截，避免被 react-markdown 置空成 href="" 触发 SPA 重载跳回会话列表。
 */
function safeMarkdownUrlTransform(url: string): string {
  const trimmed = String(url || "").trim()
  if (!trimmed) return ""
  if (BLOCKED_PROTOCOL_RE.test(trimmed)) return ""
  if (isExternalHref(trimmed) || trimmed.startsWith("#")) return trimmed
  if (isLocalFileHref(trimmed)) return trimmed
  return ""
}

function extractNodeText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(extractNodeText).join("")
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractNodeText(node.props.children)
  }
  return ""
}

const InsidePreContext = React.createContext(false)
const StreamingMarkdownContext = React.createContext(false)

function CollapsibleMarkdownPre({
  children,
  className: preClassName,
  ...rest
}: React.ComponentPropsWithoutRef<"pre">) {
  const streaming = React.useContext(StreamingMarkdownContext)
  const rawText = extractNodeText(children)
  const lineCount = countCodeBlockLines(rawText)
  const collapsible = !streaming && shouldCollapseCodeBlock(rawText)
  const [expanded, setExpanded] = React.useState(false)

  if (!collapsible) {
    return (
      <InsidePreContext.Provider value={true}>
        <pre className={preClassName} {...rest}>
          {children}
        </pre>
      </InsidePreContext.Provider>
    )
  }

  return (
    <InsidePreContext.Provider value={true}>
      <div className="relative my-2.5 overflow-hidden rounded-[0.6rem] bg-muted">
        <pre
          className={cn(
            "!my-0 !rounded-b-none",
            !expanded && "max-h-[360px] overflow-y-auto",
            preClassName
          )}
          {...rest}
        >
          {children}
        </pre>
        <div className="flex items-center justify-end border-t border-border/70 bg-muted/95 px-2.5 py-1">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {expanded ? "收起" : `展开全部 ${lineCount} 行`}
          </button>
        </div>
      </div>
    </InsidePreContext.Provider>
  )
}

function replaceMentionsInText(
  text: string,
  renderMentionToken: (token: string, key: string) => React.ReactNode | null,
  keyPrefix: string,
  mentionMatcher?: BotGroupMentionMatcher
): React.ReactNode {
  if (!text.includes("@")) return text
  const candidates = findMentionMatchesInText(text, mentionMatcher)
  if (candidates.length === 0) return text

  const out: React.ReactNode[] = []
  let lastIndex = 0
  let matched = false
  let idx = 0
  for (const m of candidates) {
    if (m.start < lastIndex) continue
    const rendered = renderMentionToken(m.token, `${keyPrefix}-m-${idx++}`)
    if (!rendered) continue
    matched = true
    if (m.start > lastIndex) {
      out.push(text.slice(lastIndex, m.start))
    }
    out.push(rendered)
    lastIndex = m.end
  }
  if (!matched) return text
  if (lastIndex < text.length) {
    out.push(text.slice(lastIndex))
  }
  return out
}

function decorateChildrenWithMentions(
  children: React.ReactNode,
  renderMentionToken: ((token: string, key: string) => React.ReactNode | null) | undefined,
  keyPrefix: string,
  mentionMatcher?: BotGroupMentionMatcher
): React.ReactNode {
  if (!renderMentionToken) return children
  return React.Children.map(children, (child, index) => {
    if (typeof child === "string") {
      return replaceMentionsInText(child, renderMentionToken, `${keyPrefix}-${index}`, mentionMatcher)
    }
    return child
  })
}

/**
 * 通用安全 Markdown 渲染组件（使用 React.memo 隔离高频父视图轮询与秒级计时重渲染）。
 * 注意：调用方应传入稳定引用的 onOpenFileLink、renderMentionToken 与 mentionMatcher，避免每次渲染重建 components 拆建 DOM。
 */
export const MarkdownContent = React.memo(function MarkdownContent({
  content,
  messageId, threadId, messageSeq, returnedAttachments,
  imageBotId,
  imageGroupId,
  imageSessionId,
  previewShell,
  disableImageRequests,
  streaming = false,
  className,
  onOpenFileLink,
  renderFileLink,
  renderMentionToken,
  mentionMatcher,
}: {
  content: string
  messageId?: string
  threadId?: string
  messageSeq?: number
  returnedAttachments?: readonly SessionReturnedAttachment[]
  imageBotId?: string
  imageGroupId?: string
  imageSessionId?: string
  /** 透传给内联图片画廊：办公模式点击图片直通右侧预览舞台，研发模式保持原抽屉行为。 */
  previewShell?: "office" | "dev"
  /** 只读文档不自动请求文中嵌入的外部或相对资源。 */
  disableImageRequests?: boolean
  /** 流式吐字期暂缓长代码块自动折叠，避免输出中途塌高跳动（CLS = 0）。 */
  streaming?: boolean
  className?: string
  onOpenFileLink?: (href: string, label: string, context?: FileLinkContext) => void
  /** 可选：自定义包装本地文件链接（如挂载右键上下文菜单）。 */
  renderFileLink?: (params: {
    context?: FileLinkContext
    href: string
    label: string
    button: React.ReactElement
  }) => React.ReactNode
  /** 可选：将群聊正文中裸写的 @handle/@全称 或行内反引号 `@全称` 渲染为带头像的真实成员胶囊。 */
  renderMentionToken?: (token: string, key: string) => React.ReactNode | null
  /** 可选：基于当前群成员编译的按长度降序 `@` 前缀匹配器。 */
  mentionMatcher?: BotGroupMentionMatcher
}) {
  const files = React.useMemo(() => parseSessionReturnedAttachments(returnedAttachments), [returnedAttachments])
  const context = React.useMemo(() => ({ messageId, threadId, messageSeq }), [messageId, threadId, messageSeq])
  const openFile = React.useMemo(() => onOpenFileLink && ((href: string, label: string) =>
    onOpenFileLink(returnedFileHref(href, files), label, context)
  ), [onOpenFileLink, files, context])
  const components = React.useMemo(
    () => ({
      img({src, alt, title}: React.ComponentPropsWithoutRef<"img">) {
        if (disableImageRequests || typeof src !== "string" || !src) return <span>{alt}</span>
        if (isValidSandboxFileHref(src)) {
          const label = alt?.trim() || fileName(src)
          if (openFile) {
            return (
              <button
                type="button"
                title={label}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  openFile(src, label)
                }}
                className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-left font-medium text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:bg-primary/10 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <FileIcon className="size-3.5 shrink-0 opacity-80" />
                <span className="break-all">{label}</span>
              </button>
            )
          }
          return <span>{label}</span>
        }
        if ((imageGroupId || imageBotId) && !/^(?:https?:)?\/\//i.test(src)) {
          // 未被白名单接管的本地图片不可交给浏览器自行下载。
          return <span>{fileName(src)}</span>
        }
        return <img src={src} alt={alt ?? ""} title={title} loading="lazy" />
      },
      pre(props: React.ComponentPropsWithoutRef<"pre">) {
        return <CollapsibleMarkdownPre {...props} />
      },
      code: function MarkdownCode({ children, className: codeClassName, ...rest }: React.ComponentPropsWithoutRef<"code">) {
        const insidePre = React.useContext(InsidePreContext)
        if (!insidePre && renderMentionToken) {
          const rawText = extractNodeText(children)
          const token = extractInlineCodeMentionToken(rawText)
          if (token) {
            const rendered = renderMentionToken(token, `code-m-${token}`)
            if (rendered) return <>{rendered}</>
          }
        }
        return (
          <code className={codeClassName} {...rest}>
            {children}
          </code>
        )
      },
      p({ children, ...rest }: React.ComponentPropsWithoutRef<"p">) {
        return (
          <p {...rest}>{decorateChildrenWithMentions(children, renderMentionToken, "p", mentionMatcher)}</p>
        )
      },
      li({ children, ...rest }: React.ComponentPropsWithoutRef<"li">) {
        return (
          <li {...rest}>{decorateChildrenWithMentions(children, renderMentionToken, "li", mentionMatcher)}</li>
        )
      },
      blockquote({ children, ...rest }: React.ComponentPropsWithoutRef<"blockquote">) {
        return (
          <blockquote {...rest}>
            {decorateChildrenWithMentions(children, renderMentionToken, "bq", mentionMatcher)}
          </blockquote>
        )
      },
      strong({ children, ...rest }: React.ComponentPropsWithoutRef<"strong">) {
        return (
          <strong {...rest}>
            {decorateChildrenWithMentions(children, renderMentionToken, "st", mentionMatcher)}
          </strong>
        )
      },
      em({ children, ...rest }: React.ComponentPropsWithoutRef<"em">) {
        return (
          <em {...rest}>{decorateChildrenWithMentions(children, renderMentionToken, "em", mentionMatcher)}</em>
        )
      },
      td({ children, ...rest }: React.ComponentPropsWithoutRef<"td">) {
        return (
          <td {...rest}>{decorateChildrenWithMentions(children, renderMentionToken, "td", mentionMatcher)}</td>
        )
      },
      th({ children, ...rest }: React.ComponentPropsWithoutRef<"th">) {
        return (
          <th {...rest}>{decorateChildrenWithMentions(children, renderMentionToken, "th", mentionMatcher)}</th>
        )
      },
      a({ href, children, ...rest }: React.ComponentPropsWithoutRef<"a">) {
        const rawHref = typeof href === "string" ? href.trim() : ""
        if (!rawHref) {
          return <span>{children}</span>
        }
        if (rawHref.startsWith("#")) {
          return (
            <a href={rawHref} {...rest}>
              {children}
            </a>
          )
        }
        if (isExternalHref(rawHref)) {
          return (
            <a href={rawHref} target="_blank" rel="noopener noreferrer" {...rest}>
              {children}
            </a>
          )
        }
        if (isLocalFileHref(rawHref)) {
          const label = extractNodeText(children).trim() || rawHref
          if (openFile || renderFileLink) {
            const btn = (
              <button
                type="button"
                title={/\.(?:png|jpe?g|gif|webp)$/i.test(rawHref) ? label : rawHref}
                onClick={(e) => {
                  if (!openFile) return
                  e.preventDefault()
                  e.stopPropagation()
                  openFile(rawHref, label)
                }}
                className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-left font-medium text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:bg-primary/10 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <FileIcon className="size-3.5 shrink-0 opacity-80" />
                <span className="break-all">{children}</span>
              </button>
            )
            return renderFileLink ? <>{renderFileLink({ href: returnedFileHref(rawHref, files), label, button: btn, context })}</> : btn
          }
          // 未绑定本地文件打开器时仅做安全文本展示，严禁产生空链接触发 SPA 跳转
          return (
            <span
              title={/\.(?:png|jpe?g|gif|webp)$/i.test(rawHref) ? label : rawHref}
              className="font-medium text-foreground/85 underline decoration-dotted underline-offset-2"
            >
              {children}
            </span>
          )
        }
        return <span>{children}</span>
      },
    }),
    [openFile, files, context, renderFileLink, renderMentionToken, mentionMatcher, imageBotId, imageGroupId, disableImageRequests]
  )

  return (
    <StreamingMarkdownContext.Provider value={streaming}>
      <div data-i18n-ignore="true" className={cn("rc-prose", className)}>
        {markdownMediaBlocks(content, { disableImageRequests, imageBotId, imageGroupId }).map((block,index) =>
          typeof block === "string" ? <ReactMarkdown key={index}
          remarkPlugins={[remarkGfm]}
          urlTransform={safeMarkdownUrlTransform}
          components={components}
        >
          {block || ""}
        </ReactMarkdown> : <InlineImageGallery key={index} items={block} owner={{group:imageGroupId,bot:imageBotId,session:imageSessionId}} openFile={openFile} previewShell={previewShell}/>
        )}
      </div>
    </StreamingMarkdownContext.Provider>
  )
})
