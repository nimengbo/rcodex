import { returnedFileHref, type FileLinkContext } from "@/lib/session-returned-attachments"
import { CopyMessageAction, EditMessageAction } from "@/components/message-reedit"
import * as React from "react"
import {
  BookmarkPlusIcon,
  CheckCircle2Icon,
  CircleIcon,
  ListChecksIcon,
  MoreHorizontalIcon,
  QuoteIcon,
} from "lucide-react"
import { MessageQuoteBubbleBlock } from "@/components/message-quote-widgets"
import { SessionReturnedAttachmentsCard } from "@/components/session-returned-attachments-card"
import {
  normalizeQuoteExcerpt,
  type MessageQuoteRef,
} from "@/lib/message-quote"
import { sessionsApi } from "@/lib/sessions-api"
import type { SessionReturnedAttachment } from "@/lib/session-returned-attachments"
import { FileArtifactCard } from "@/components/file-viewer/file-artifact-card"
import {
  FileContextMenu,
  FileOpenWithDropdown,
  type FileOpenActionRequest,
} from "@/components/file-viewer/file-context-menu"
import { MarkdownContent } from "@/components/markdown-content"
import {
  ChatMemoryCaptureCapsule,
  MemoryRecallTraceBar,
} from "@/components/memory-governance/chat-memory-widgets"
import { MessagePluginActions } from "@/components/plugins/message-plugin-actions"
import { SessionErrorCard } from "@/components/session-error-card"
import { SessionMessageAttachments } from "@/components/session-message-attachments"
import { SessionSystemNoticeBar } from "@/components/session-system-notice"
import { SessionTraceBlock } from "@/components/session-trace-block"
import { SessionTurnFilesCard } from "@/components/session-turn-files"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import { Message, MessageContent, MessageHeader } from "@/components/ui/message"
import { MessageScrollerItem } from "@/components/ui/message-scroller"
import { Spinner } from "@/components/ui/spinner"
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import type { FileViewerSource } from "@/lib/file-content-source"
import { extractPluginFileLinks } from "@/lib/file-viewer-registry"
import { getConsoleDateLocale } from "@/lib/i18n"
import type { PluginView } from "@/lib/plugins-api"
import type { TimelineRenderItem } from "@/lib/sessions-api"
import { cn } from "@/lib/utils"

function formatShortTime(iso?: string): string {
  if (!iso) return ""
  try {
    const d = new Date(iso)
    const now = new Date()
    const dateLocale = getConsoleDateLocale()
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString(dateLocale, { hour: "2-digit", minute: "2-digit" })
    }
    return d.toLocaleDateString(dateLocale, { month: "2-digit", day: "2-digit" })
  } catch {
    return ""
  }
}

export interface SessionTimelineRowProps {
  item: TimelineRenderItem
  sessionId: string
  hasActiveSession: boolean
  assistantLabel: string
  userPlugins: PluginView[]
  precedingUserPrompt?: string
  showingPlanAtBottom?: boolean
  retrying?: boolean
  onOpenDiffFile: (filePath: string) => void
  onReviewTurnFiles: (firstPath?: string) => void
  buildTurnFileSource: (filePath: string) => FileViewerSource
  createSessionHrefSource: (sessionId: string, href: string, label: string, context?: FileLinkContext) => FileViewerSource
  onOpenViewerModal: (source: FileViewerSource, req: FileOpenActionRequest) => void
  onOpenOfficeAttachment?: (attachment: import("@/lib/sessions-api").SessionMessageAttachment) => void
  onLocateFile: (relPath: string) => void
  onPreviewImage: (url: string, name: string) => void
  onRememberConclusion: (rawText: string, messageId: string) => void
  onOpenFileLink: (href: string, label: string, context?: FileLinkContext) => void
  renderFileLink: (params: {
    context?: FileLinkContext
    href: string
    label: string
    button: React.ReactElement
  }) => React.ReactNode
  onRetryErrorPrompt: (text: string) => void
  onPrefillErrorPrompt: (text: string) => void
  onQuoteMessage?: (quote: MessageQuoteRef) => void
  onJumpToQuote?: (quote: MessageQuoteRef) => void
  isQuoteHighlighted?: boolean
  animateArrive?: boolean
}

/**
 * 隔离的会话时间线条目行（React.memo）：
 * 配合稳定的父级回调引用，保证流式运行期间历史静态消息零重渲染。
 */
export const SessionTimelineRow = React.memo(function SessionTimelineRow({
  item,
  sessionId,
  hasActiveSession,
  assistantLabel,
  userPlugins,
  precedingUserPrompt = "",
  showingPlanAtBottom = false,
  retrying = false,
  onOpenDiffFile,
  onReviewTurnFiles,
  buildTurnFileSource,
  createSessionHrefSource,
  onOpenViewerModal,
  onOpenOfficeAttachment,
  onLocateFile,
  onPreviewImage,
  onRememberConclusion,
  onOpenFileLink,
  renderFileLink,
  onRetryErrorPrompt,
  onPrefillErrorPrompt,
  onQuoteMessage,
  onJumpToQuote,
  isQuoteHighlighted = false,
  animateArrive = false,
}: SessionTimelineRowProps) {
  const handleTurnOpenFile = React.useCallback(
    (file: { path: string }) => {
      onOpenDiffFile(file.path)
    },
    [onOpenDiffFile]
  )

  // 网关以轮次 ID 绑定返回附件，旧消息退回展示 ID。
  const fileMessageId = item.turnId || item.id
  const handleDownloadReturnedAttachment = React.useCallback(
    async (att: SessionReturnedAttachment) => {
      if (!sessionId) return
      try {
        const blob = await sessionsApi.downloadSessionFileBlob(sessionId, att.relativePath)
        const url = URL.createObjectURL(blob)
        const link = document.createElement("a")
        link.href = url
        link.download = att.name
        document.body.appendChild(link)
        link.click()
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      } catch {
        onOpenFileLink(att.relativePath, att.name, { messageId: fileMessageId })
      }
    },
    [onOpenFileLink, sessionId, fileMessageId]
  )

  const handleTurnReviewAll = React.useCallback(() => {
    onReviewTurnFiles(item.turnFileChanges?.files?.[0]?.path)
  }, [item.turnFileChanges, onReviewTurnFiles])

  const wrapTurnFileRow = React.useCallback(
    (file: { path: string }, rowNode: React.ReactNode) => {
      const src = buildTurnFileSource(file.path)
      return (
        <FileContextMenu source={src} onOpen={(req) => onOpenViewerModal(src, req)}>
          {rowNode}
        </FileContextMenu>
      )
    },
    [buildTurnFileSource, onOpenViewerModal]
  )

  const renderTurnFileAction = React.useCallback(
    (file: { path: string }) => {
      const src = buildTurnFileSource(file.path)
      return (
        <FileOpenWithDropdown
          source={src}
          onOpen={(req) => onOpenViewerModal(src, req)}
          trigger={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={`打开方式 ${file.path}`}
              onClick={(e) => e.stopPropagation()}
              className="mr-1 shrink-0 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
            >
              <MoreHorizontalIcon className="size-3.5" />
            </Button>
          }
        />
      )
    },
    [buildTurnFileSource, onOpenViewerModal]
  )

  if (item.kind === "system") {
    return (
      <MessageScrollerItem messageId={item.id}>
        <SessionSystemNoticeBar message={item.content} tone={item.systemTone} />
      </MessageScrollerItem>
    )
  }

  if (item.kind === "error") {
    return (
      <MessageScrollerItem messageId={item.id}>
        <SessionErrorCard
          message={item.content}
          code={item.errorCode}
          detail={item.errorDetail}
          promptText={precedingUserPrompt}
          retrying={retrying}
          onRetry={onRetryErrorPrompt}
          onPrefill={onPrefillErrorPrompt}
        />
      </MessageScrollerItem>
    )
  }

  if (item.kind === "plan" && item.planSteps && item.planSteps.length > 0) {
    if (showingPlanAtBottom) return null
    const doneCount = item.planSteps.filter((s) => s.status === "completed").length
    const allDone = doneCount === item.planSteps.length
    return (
      <MessageScrollerItem messageId={item.id}>
        <Trace className="rounded-xl bg-muted/40 px-4 py-2.5">
          <TraceCollapsible defaultOpen={false}>
            <TraceCollapsibleTrigger className="w-full justify-between">
              <TraceLine className="min-w-0 flex-1">
                <TraceIcon className="size-3.5 [&_svg:not([class*='size-'])]:size-3.5">
                  {allDone ? <CheckCircle2Icon className="text-success" /> : <ListChecksIcon />}
                </TraceIcon>
                <TraceTitle>任务清单{allDone ? " · 已完成" : ""}</TraceTitle>
                <TraceDescription className="ml-auto pl-2 text-[11px] tabular-nums">
                  {doneCount} / {item.planSteps.length}
                </TraceDescription>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent className="flex flex-col gap-1.5 text-xs">
              {item.planExplanation && (
                <p className="text-muted-foreground">{item.planExplanation}</p>
              )}
              {item.planSteps.map((ps, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  {ps.status === "completed" ? (
                    <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />
                  ) : ps.status === "in_progress" || ps.status === "inProgress" ? (
                    <CircleIcon className="size-3.5 shrink-0 text-primary" />
                  ) : (
                    <CircleIcon className="size-3.5 shrink-0 text-muted-meta" />
                  )}
                  <span
                    className={cn(
                      ps.status === "completed" && "text-muted-foreground line-through"
                    )}
                  >
                    {ps.step}
                  </span>
                </div>
              ))}
            </TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
      </MessageScrollerItem>
    )
  }

  if (item.kind === "trace" && item.steps) {
    return (
      <MessageScrollerItem messageId={item.id}>
        <div className="flex flex-col gap-2.5">
          <SessionTraceBlock
            steps={item.steps}
            startedAt={item.startedAt || item.timestamp}
            endedAt={item.endedAt}
            traceFailed={item.traceFailed}
          />
          {item.memoryTrace && <MemoryRecallTraceBar trace={item.memoryTrace} />}
          {item.memoryCapture && <ChatMemoryCaptureCapsule event={item.memoryCapture} />}
          {(item.turnFileChanges || (item.turnFileCount ?? 0) > 0) && (
            <SessionTurnFilesCard
              summary={item.turnFileChanges}
              fallbackCount={item.turnFileCount}
              onOpenFile={handleTurnOpenFile}
              onReviewAll={handleTurnReviewAll}
              wrapFileRow={wrapTurnFileRow}
              renderFileAction={renderTurnFileAction}
            />
          )}
        </div>
      </MessageScrollerItem>
    )
  }

  const isUser = item.kind === "user"
  const pluginLinks = !isUser && hasActiveSession
    ? extractPluginFileLinks(item.content, userPlugins)
    : []

  const handleQuoteClick = () => {
    if (!onQuoteMessage) return
    const hasImage = Array.isArray(item.attachments)
      ? item.attachments.some((att) => att.kind === "image")
      : false
    const hasFile = Array.isArray(item.attachments)
      ? item.attachments.some((att) => att.kind !== "image")
      : false
    const excerpt = normalizeQuoteExcerpt(item.content, { hasImage, hasFile })
    if (!excerpt) return
    onQuoteMessage({
      messageId: item.quoteMessageId || item.id,
      senderRole: isUser ? "user" : "assistant",
      senderName: isUser ? "我" : assistantLabel,
      excerpt,
    })
  }

  return (
    <MessageScrollerItem
      messageId={item.id}
      data-quote-message-id={item.quoteMessageId}
      scrollAnchor={isUser}
      className={cn(
        "rounded-xl transition-colors duration-500",
        !isUser && (item.streaming || animateArrive) && "rc-stream-arrive",
        isQuoteHighlighted && "bg-primary/10 ring-1 ring-primary/35"
      )}
    >
      <Message align={isUser ? "end" : "start"}>
        <MessageContent className="gap-3">
          <MessageHeader className="gap-2 px-0">
            <span>{isUser ? "我" : assistantLabel}</span>
            {item.streaming && <Spinner className="size-3" />}
            {!isUser && item.turnSpeedTps && !item.streaming && (
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {item.turnSpeedTps.toFixed(1)} tok/s
              </span>
            )}
            {item.timestamp && (
              <span className="text-muted-meta tabular-nums">
                {formatShortTime(item.timestamp)}
              </span>
            )}
          </MessageHeader>

          {isUser &&
            hasActiveSession &&
            Array.isArray(item.attachments) &&
            item.attachments.length > 0 && (
              <SessionMessageAttachments
                sessionId={sessionId}
                attachments={item.attachments}
                align="end"
                onPreviewImage={onPreviewImage}
                onOpenFile={onOpenViewerModal}
                onOpenOfficeAttachment={onOpenOfficeAttachment}
                onLocateFile={onLocateFile}
              />
            )}

          {(item.content.trim().length > 0 || item.quote) && (
            <Bubble
              variant={isUser ? "secondary" : "ghost"}
              align={isUser ? "end" : "start"}
              className={cn(!isUser && "max-w-full")}
            >
              <BubbleContent className={cn(!isUser && "w-full", "flex flex-col gap-2")}>
                {item.quote && (
                  <MessageQuoteBubbleBlock
                    quote={item.quote}
                    variant={isUser ? "user-bubble" : "surface"}
                    onClick={onJumpToQuote}
                  />
                )}
                {item.content.trim().length > 0 && (
                  <MarkdownContent
                    content={item.content}
                    messageId={fileMessageId}
                    returnedAttachments={item.returnedAttachments}
                    onOpenFileLink={onOpenFileLink}
                    renderFileLink={renderFileLink}
                  />
                )}
              </BubbleContent>
            </Bubble>
          )}

          {!isUser &&
            Array.isArray(item.returnedAttachments) &&
            item.returnedAttachments.length > 0 && (
              <SessionReturnedAttachmentsCard
                attachments={item.returnedAttachments}
                truncatedCount={item.returnedAttachmentsTruncatedCount}
                onPreview={(att) => onOpenFileLink(att.relativePath, att.name, { messageId: fileMessageId })}
                onDownload={(att) => void handleDownloadReturnedAttachment(att)}
              />
            )}

          {pluginLinks.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {pluginLinks.map((lnk) => (
                <FileArtifactCard
                  key={lnk.href}
                  source={createSessionHrefSource(sessionId, returnedFileHref(lnk.href, item.returnedAttachments), lnk.label, { messageId: fileMessageId })}
                  onOpen={onOpenViewerModal}
                />
              ))}
            </div>
          )}

          {!isUser && item.memoryTrace && <MemoryRecallTraceBar trace={item.memoryTrace} />}
          {!isUser && item.memoryCapture && <ChatMemoryCaptureCapsule event={item.memoryCapture} />}

          {(item.content.trim().length > 0 || (item.attachments && item.attachments.length > 0)) && !item.streaming && (
            <div
              data-slot="message-actions"
              className="flex items-center gap-1 opacity-80 transition-opacity focus-within:opacity-100 sm:opacity-50 sm:group-hover/message:opacity-100 sm:hover:opacity-100"
            >
              {onQuoteMessage && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  title="引用" aria-label="引用"
                  onClick={handleQuoteClick}
                >
                  <QuoteIcon className="size-3" />
                </Button>
              )}
              {item.content.trim().length > 0 && <CopyMessageAction text={item.content} />}
              {isUser && item.content.trim().length > 0 && <EditMessageAction text={item.content} />}
              {item.content.trim().length > 0 && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  title="记住此结论" aria-label="记住此结论"
                  onClick={() => onRememberConclusion(item.content, item.id)}
                >
                  <BookmarkPlusIcon className="size-3" />
                </Button>
              )}
              <MessagePluginActions
                scope="session"
                targetId={sessionId}
                messageId={item.id}
                role={isUser ? "user" : "assistant"}
                text={item.content}
              />
            </div>
          )}

          {!isUser && (item.turnFileChanges || (item.turnFileCount ?? 0) > 0) && (
            <SessionTurnFilesCard
              summary={item.turnFileChanges}
              fallbackCount={item.turnFileCount}
              onOpenFile={handleTurnOpenFile}
              onReviewAll={handleTurnReviewAll}
              wrapFileRow={wrapTurnFileRow}
              renderFileAction={renderTurnFileAction}
            />
          )}
        </MessageContent>
      </Message>
    </MessageScrollerItem>
  )
})
