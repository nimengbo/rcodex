import * as React from "react"
import { AtSignIcon, MapPinIcon, SendIcon, XIcon } from "lucide-react"
import { MorphButton } from "@/components/ui/motion/morph-button"
import {
  BotGroupMentionComposerInput,
  type MentionEditor,
} from "@/components/botgroup-mention-composer-input"
import type { BotGroupMember } from "@/lib/gateway-api"
import { cn } from "@/lib/utils"
import {
  OfficeAttachButton,
  OfficeAttachmentTray,
  type useOfficeAttachments,
} from "@/office/office-attachments"
import {
  OfficeUnifiedMentionPanel,
  type OfficeGroupMentionFilter,
} from "@/office/office-deliverable-mention-panel"
import {
  extractActiveMentionQuery,
  type OfficeMentionCandidate,
} from "@/office/office-group-helpers"
import type { OfficeBriefingQuote } from "@/office/office-handoff-types"
import { OfficeQuoteBanner } from "@/office/office-handoff-widgets"
import type { OfficeDeliverableItem } from "@/office/office-sprint2-api"
import { OfficeVoiceTrigger } from "@/office/voice/office-voice-trigger"

export interface OfficeGroupsComposerProps {
  groupName: string
  members: BotGroupMember[]
  draft: string
  sending: boolean
  activeQuote: OfficeBriefingQuote | null
  anchorLock: { docTitle: string; hint: string; ownerName: string } | null
  attachments: ReturnType<typeof useOfficeAttachments>
  inputRef: React.RefObject<MentionEditor | null>
  mentionTriggerRef: React.RefObject<HTMLButtonElement | null>
  mentionOpen: boolean
  mentionFilter: OfficeGroupMentionFilter
  mentionActiveIdx: number
  visibleExperts: OfficeMentionCandidate[]
  visibleDeliverables: OfficeDeliverableItem[]
  deliverablesLoading: boolean
  voiceEnabled: boolean
  onChangeFilter: (next: OfficeGroupMentionFilter) => void
  onHoverFlatIndex: (idx: number) => void
  onApplyMention: (expert: OfficeMentionCandidate) => void
  onSelectDeliverable: (item: OfficeDeliverableItem) => void
  onToggleMention: () => void
  onCloseMention: () => void
  onDraftChange: (text: string, caret: number, hasQuery: boolean) => void
  onClearQuote: () => void
  onClearAnchor: () => void
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void
  onSend: (overrideText?: string) => void
  onOpenVoiceSettings?: () => void
}

/**
 * 员工群输入台（双分组 @专家/@文件 + 选区锚定提示 + 语音 + 附件）。
 */
export function OfficeGroupsComposer({ inputRef, mentionTriggerRef, ...props }: OfficeGroupsComposerProps) {
  const { attachments, draft, sending, activeQuote, anchorLock } = props

  return (
    <>
      {props.mentionOpen && (
        <OfficeUnifiedMentionPanel
          filter={props.mentionFilter}
          onChangeFilter={props.onChangeFilter}
          experts={props.visibleExperts}
          deliverables={props.visibleDeliverables}
          deliverablesLoading={props.deliverablesLoading}
          activeFlatIndex={props.mentionActiveIdx}
          attachedArtifactIds={attachments.attachedArtifactIds}
          onHoverFlatIndex={props.onHoverFlatIndex}
          onSelectExpert={props.onApplyMention}
          onSelectDeliverable={props.onSelectDeliverable}
          triggerRef={mentionTriggerRef}
          onClose={props.onCloseMention}
        />
      )}

      <div
        className={cn(
          "office-desk-surface @container/office-composer rounded-[var(--radius-2xl)] px-3 pt-2.5 pb-2 transition-colors @[500px]/office-composer:px-4 @[500px]/office-composer:pt-3 @[500px]/office-composer:pb-2.5",
          attachments.dragging && "ring-2 ring-[var(--office-vermilion)]"
        )}
        {...attachments.dropProps}
      >
        <input {...attachments.inputProps} />
        <OfficeQuoteBanner quote={activeQuote} onRemove={props.onClearQuote} />
        <OfficeAttachmentTray
          items={attachments.items}
          loadingItems={attachments.loadingItems}
          onRemove={attachments.removeItem}
          onCancelLoading={attachments.cancelLoadingItem}
        />
        {anchorLock && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-[var(--info-soft)] px-2.5 py-1.5 text-xs text-[var(--info-foreground)]">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
              <MapPinIcon className="size-3.5 shrink-0" />
              <span className="truncate">
                已锁定 {anchorLock.hint} · 自动通知 @{anchorLock.ownerName}
              </span>
            </span>
            <button
              type="button"
              aria-label="取消锚点"
              onClick={props.onClearAnchor}
              className="inline-flex size-6 items-center justify-center rounded hover:bg-black/10 max-sm:min-h-[44px] max-sm:min-w-[44px]"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        )}

        <BotGroupMentionComposerInput
          ref={inputRef}
          members={props.members}
          value={draft}
          querying={props.mentionOpen}
          allLabel="全部专家"
          placeholder={`在「${props.groupName}」发消息，输入 @ 点名专家…`}
          className="min-h-[40px] max-h-[140px] w-full bg-transparent text-[14.5px] leading-[1.6] text-[var(--office-fg)]"
          onPaste={attachments.handlePaste}
          onChange={(text, caret, query) => {
            props.onDraftChange(text, caret, Boolean(query || extractActiveMentionQuery(text, caret)))
          }}
          onDismiss={props.onCloseMention}
          onKeyDown={props.onKeyDown}
        />

        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 pt-2 @[420px]/office-composer:flex-nowrap @[500px]/office-composer:gap-2">
          <div className="flex items-center gap-0.5 @[500px]/office-composer:gap-1">
            <OfficeAttachButton onClick={attachments.openPicker} compact />
            <button
              ref={mentionTriggerRef}
              type="button"
              aria-label="点名专家或引用文件"
              title="点名专家或引用文件"
              onClick={props.onToggleMention}
              className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-[10px] px-2 text-xs font-medium text-[var(--office-fg-secondary)] hover:bg-[var(--office-muted)] hover:text-[var(--office-fg)] @[500px]/office-composer:px-2.5 max-sm:min-h-[44px] max-sm:min-w-[44px]"
            >
              <AtSignIcon className="size-3.5" />
              <span className="hidden @[500px]/office-composer:inline">点名</span>
            </button>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1 @[500px]/office-composer:gap-1.5">
            {props.voiceEnabled && (
              <OfficeVoiceTrigger
                label="按住说"
                compact
                triggerClassName="px-2 @[500px]/office-composer:px-3 max-sm:min-w-[44px]"
                labelClassName="hidden @[500px]/office-composer:inline"
                onOpenVoiceSettings={props.onOpenVoiceSettings}
                onTranscriptReady={(text, opts) => {
                  const merged = draft.trim() ? `${draft.trim()} ${text}` : text
                  props.onDraftChange(merged, merged.length, false)
                  if (opts?.autoSend) props.onSend(merged)
                }}
              />
            )}
            <MorphButton
              type="button"
              stateKey={sending ? "sending" : "send"}
              disabled={sending || (!draft.trim() && attachments.items.length === 0 && !activeQuote)}
              onClick={() => props.onSend()}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--office-primary)] px-3 text-xs font-semibold whitespace-nowrap text-[var(--office-primary-fg)] hover:bg-[var(--office-primary)] hover:opacity-92 disabled:opacity-45 @[500px]/office-composer:px-4 max-sm:min-h-[44px]"
            >
              <SendIcon className="size-3 shrink-0" />
              <span>{sending ? "发送中…" : "发送"}</span>
            </MorphButton>
          </div>
        </div>
      </div>
    </>
  )
}
