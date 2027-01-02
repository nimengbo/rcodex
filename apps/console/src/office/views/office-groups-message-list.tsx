import * as React from "react"
import { BookmarkPlusIcon, CheckIcon, HeadphonesIcon } from "lucide-react"
import { AiShimmerStatus } from "@/components/ui/motion/ai-shimmer-status"
import { BotGroupMemberMentionPill } from "@/components/botgroup-member-mention-pill"
import { resolveGroupMemberByToken } from "@/lib/botgroup-delegation"
import {
  findMentionMatchesInText,
  isAllMentionToken,
  type BotGroupMentionMatcher,
} from "@/lib/botgroup-mention-matcher"
import type { BotGroupMember, BotGroupMessage, TaskBot } from "@/lib/gateway-api"
import { cn } from "@/lib/utils"
import { OfficeArtifactCardList } from "@/office/components/office-artifact-card"
import type { OfficeBotGroupPublicItem } from "@/office/office-api"
import { OfficeEmployeeAvatar } from "@/office/office-employee-avatar"
import {
  inferExpertBadge,
  sanitizeOfficeGroupCopy,
} from "@/office/office-group-helpers"
import { OfficeL3ApprovalCard } from "@/office/office-l3-approval-card"
import { OfficeHtmlPreview } from "@/office/preview/office-html-preview"
import { groupHtmlLinks, officeHtmlFileName, type OfficeHtmlSource } from "@/lib/office-html-preview"
import { OfficeSafeMarkdown } from "@/office/office-markdown"
import type { MessageDeliverableRef } from "@/office/office-p1-api"
import { formatOfficeUserMessageDisplay } from "@/office/precision-edit/precision-edit-types"
import type { OfficeAudioBriefPayload } from "@/office/views/office-task-view"
import { splitCleanSpeechPoints } from "@/office/voice/office-voice-wav"

const OFFICE_USER_MENTION_PILL_CLASS =
  "bg-[color-mix(in_srgb,currentColor_16%,transparent)] text-[var(--office-primary-fg)] ring-[color-mix(in_srgb,currentColor_24%,transparent)]"

function renderOfficeUserMessageWithMentions(
  text: string,
  members: BotGroupMember[],
  matcher: BotGroupMentionMatcher
): React.ReactNode {
  const matches = findMentionMatchesInText(text, matcher)
  if (matches.length === 0) return text
  const parts: React.ReactNode[] = []
  let cursor = 0
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]!
    const all = isAllMentionToken(match.token)
    const member = all ? undefined : resolveGroupMemberByToken(match.token, members)
    if (!all && !member) continue
    if (match.start > cursor) parts.push(text.slice(cursor, match.start))
    parts.push(
      <BotGroupMemberMentionPill
        key={`m-${i}-${match.start}`}
        member={member}
        isAll={all}
        allLabel="全部专家"
        className={OFFICE_USER_MENTION_PILL_CLASS}
      />
    )
    cursor = match.end
  }
  if (parts.length === 0) return text
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

export interface OfficeGroupsMessageListProps {
  activeGroup: OfficeBotGroupPublicItem | null
  messages: BotGroupMessage[]
  botLookup: { byId: Map<string, TaskBot>; byName: Map<string, TaskBot> }
  enrichedMembers: BotGroupMember[]
  mentionMatcher: BotGroupMentionMatcher
  savedMessageKeys: ReadonlySet<string>
  sending: boolean
  activeArtifactId?: string
  unreadDocIds: ReadonlySet<string>
  previewEnabled: boolean
  canSaveToFolder?: boolean
  onPickStarter: (text: string) => void
  onRequestCreateGroup: () => void
  onPreviewArtifact: (item: MessageDeliverableRef) => void
  onDownloadArtifact: (item: MessageDeliverableRef) => void
  onSaveArtifactToFolder?: (item: MessageDeliverableRef) => void
  onSaveMessage: (payload: { messageKey: string; content: string; senderName: string }) => void
  onPlayBriefing?: (payload: OfficeAudioBriefPayload) => void
}

/**
 * 协作群消息流（PRD-34 Phase 1）：
 * - AI 专家回复去灰盒直排暖纸/暖炭画布；
 * - 成品卡片权威绑定 `msg.meta?.deliverables`（彻底消除 O(n²) messages.reduce 与卡片漂移）。
 */
export function OfficeGroupsMessageList({
  activeGroup,
  messages,
  botLookup,
  enrichedMembers,
  mentionMatcher,
  savedMessageKeys,
  sending,
  activeArtifactId,
  unreadDocIds,
  previewEnabled,
  canSaveToFolder = false,
  onPickStarter,
  onRequestCreateGroup,
  onPreviewArtifact,
  onDownloadArtifact,
  onSaveArtifactToFolder,
  onSaveMessage,
  onPlayBriefing,
}: OfficeGroupsMessageListProps) {
  const [htmlSource, setHtmlSource] = React.useState<OfficeHtmlSource | null>(null)
  React.useEffect(() => setHtmlSource(null), [activeGroup?.id])
  const [initial, setInitial] = React.useState<{ id?: string; keys: Set<string>; seeded: boolean }>(
    () => ({ keys: new Set(), seeded: false })
  )
  const ready = messages.length > 0
  if (initial.id !== activeGroup?.id || (!initial.seeded && ready)) {
    setInitial({ id: activeGroup?.id, keys: new Set(messages.map((m) => String(m.id || m.seq))), seeded: ready })
  }
  if (messages.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center">
        <div className="text-sm font-semibold text-[var(--office-fg)]">
          {activeGroup ? `欢迎来到「${activeGroup.name}」` : "创建你的第一个员工群"}
        </div>
        <p className="max-w-xs text-xs leading-relaxed text-[var(--office-fg-muted)]">
          {activeGroup
            ? "输入 @ 点名专家协作，生成的成品卡片将留在对应回复下。"
            : "把财务、演示、法务与视觉专家拉到一起，一次交代即可接力交付。"}
        </p>
        {activeGroup ? (
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            {[
              "@全部专家 核查本季度经营数据并更新演示方案",
              "@全部专家 汇总本周重点进展并输出一页纸摘要",
            ].map((starter) => (
              <button
                key={starter}
                type="button"
                onClick={() => onPickStarter(starter)}
                className="rounded-full border border-[var(--office-hairline)] bg-[var(--office-card)] px-3.5 py-1.5 text-xs text-[var(--office-fg-secondary)] shadow-2xs hover:border-[var(--office-hairline-strong)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]"
              >
                {starter}
              </button>
            ))}
          </div>
        ) : (
          <button
            type="button"
            onClick={onRequestCreateGroup}
            className="inline-flex h-9 items-center rounded-full bg-[var(--office-primary)] px-5 text-xs font-semibold text-[var(--office-primary-fg)] max-sm:min-h-[44px]"
          >
            新建员工群
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-5">
      {htmlSource && "groupId" in htmlSource && htmlSource.groupId === activeGroup?.id && (
        <OfficeHtmlPreview source={htmlSource} onClose={() => setHtmlSource(null)} />
      )}
      {messages.map((msg) => {
        const isUser = msg.senderType === "user"
        const badge = inferExpertBadge(`${msg.senderName} ${msg.senderIsLead ? "负责人" : ""}`)
        const senderBot = !isUser
          ? (msg.senderBotId ? botLookup.byId.get(msg.senderBotId) : undefined) ??
            (msg.senderName ? botLookup.byName.get(msg.senderName) : undefined)
          : undefined
        const msgKey = String(msg.id || msg.seq)
        const msgDeliverables = Array.isArray(msg.meta?.deliverables)
          ? (msg.meta!.deliverables as MessageDeliverableRef[])
          : []
        const msgTruncated = Boolean(msg.meta?.deliverablesTruncated)

        const groupId = activeGroup?.id
        const html = previewEnabled && groupId && /[.]htm/i.test(msg.content) ? groupHtmlLinks(msg.content) : null
        const renderLink = (index: number) => {
          const link = html?.links[index]
          if (!link || !groupId) return null
          return <button type="button" className="break-all underline underline-offset-2" onClick={() =>
            setHtmlSource({ kind: "group", groupId, seq: msg.seq, name: link.name, href: link.href })
          }>{sanitizeOfficeGroupCopy(link.label) || link.name}</button>
        }
        const attachments = previewEnabled && groupId && msg.attachments?.map(att => {
          const name = officeHtmlFileName(att.originalName)
          return name && <button type="button" key={att.id} className="block min-h-11 max-w-full truncate underline" onClick={() =>
            setHtmlSource({ kind: "groupAttachment", groupId, name, attachmentId: att.id, size: att.size })
          }>{name}</button>
        })
        if (isUser) {
          return (
            <div key={msgKey} className="flex justify-end">
              <div className="max-w-[80%] rounded-2xl bg-[var(--office-primary)] px-4 py-2.5 text-[14px] leading-[1.6] text-[var(--office-primary-fg)]">
                <div className="whitespace-pre-wrap break-words">
                  {html?.links.length ? <OfficeSafeMarkdown content={sanitizeOfficeGroupCopy(html.content)} renderLink={renderLink} /> : renderOfficeUserMessageWithMentions(
                    sanitizeOfficeGroupCopy(formatOfficeUserMessageDisplay(msg.content)),
                    enrichedMembers,
                    mentionMatcher
                  )}
                  {attachments}
                </div>
              </div>
            </div>
          )
        }

        const isFreshArrive =
          initial.seeded && !initial.keys.has(msgKey)
        return (
          <div key={msgKey} className={cn("flex items-start gap-2.5", isFreshArrive && "rc-stream-arrive")}>
            <OfficeEmployeeAvatar
              avatar={msg.senderAvatar ?? senderBot?.avatar}
              seed={senderBot?.id || msg.senderBotId || msg.senderName}
              badge={badge}
              small
            />
            <div className="min-w-0 flex-1">
              <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[var(--office-fg)]">
                <span>{msg.senderName}</span>
                {msg.senderIsLead && (
                  <span className="text-[11px] font-normal text-[var(--office-fg-muted)]">
                    · 负责人
                  </span>
                )}
              </div>

              <div className="text-[14.5px] leading-[1.72] text-[var(--office-fg)]">
                <OfficeSafeMarkdown content={sanitizeOfficeGroupCopy(html?.content ?? msg.content)} renderLink={html?.links.length ? renderLink : undefined} />
                {attachments}
              </div>

              {msgDeliverables.length > 0 && (
                <OfficeArtifactCardList
                  items={msgDeliverables}
                  truncated={msgTruncated}
                  activeArtifactId={activeArtifactId}
                  unreadIds={unreadDocIds}
                  previewEnabled={previewEnabled}
                  canSaveToFolder={canSaveToFolder}
                  onPreview={onPreviewArtifact}
                  onDownload={onDownloadArtifact}
                  onSaveToFolder={onSaveArtifactToFolder}
                />
              )}

              {msg.content.trim().length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  {onPlayBriefing && (
                    <button
                      type="button"
                      onClick={() => {
                        const clean = sanitizeOfficeGroupCopy(msg.content)
                        onPlayBriefing({
                          id: msgKey,
                          title: msg.senderName || "协作群专家",
                          points: splitCleanSpeechPoints(clean),
                          sourceText: clean,
                          autoStart: true,
                        })
                      }}
                      className="inline-flex h-7 items-center gap-1 rounded-[10px] px-2 text-xs font-medium text-[var(--office-fg-secondary)] transition-colors hover:bg-[var(--office-card)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]"
                    >
                      <HeadphonesIcon className="size-3.5" />
                      <span>朗读</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      onSaveMessage({
                        messageKey: msgKey,
                        content: sanitizeOfficeGroupCopy(msg.content),
                        senderName: msg.senderName || "协作群专家",
                      })
                    }
                    className={cn(
                      "inline-flex h-7 items-center gap-1 rounded-[10px] px-2 text-xs font-medium transition-colors hover:bg-[var(--office-card)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]",
                      savedMessageKeys.has(msgKey)
                        ? "text-[var(--success)]"
                        : "text-[var(--office-fg-secondary)]"
                    )}
                  >
                    {savedMessageKeys.has(msgKey) ? (
                      <>
                        <CheckIcon className="size-3" />
                        <span>已保存</span>
                      </>
                    ) : (
                      <>
                        <BookmarkPlusIcon className="size-3" />
                        <span>存为文件</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>
        )
      })}
      <OfficeL3ApprovalCard />
      {sending && (
        <div className="inline-flex self-start items-center gap-2 rounded-full bg-[var(--office-muted)] px-3 py-1.5 text-xs text-[var(--office-fg-secondary)]">
          <span className="rc-office-pulse size-1.5 rounded-full bg-[var(--office-vermilion)]" />
          <AiShimmerStatus running stageKey="relay" label="专家们正在接力处理…" />
        </div>
      )}
    </div>
  )
}
