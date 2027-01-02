import * as React from "react"
import { AlertTriangleIcon } from "lucide-react"
import { AiShimmerStatus } from "@/components/ui/motion/ai-shimmer-status"
import { Spinner } from "@/components/ui/spinner"
import type {
  TaskBot,
  TaskBotChatMessage,
  TaskBotChatResponse,
  TaskBotLiveActivity,
} from "@/lib/gateway-api"
import type { OfficeTaskBotFilePreviewRequest } from "@/lib/office-taskbot-preview-helpers"
import { OfficeEmptyState } from "@/office/office-empty-state"
import type {
  MessageDeliverableRef,
  OfficeLocalFolderBindingStatus,
} from "@/office/office-p1-api"
import { OfficeProcessCard } from "@/office/office-process-card"
import type { mapTaskBotStepsToOfficeProcess } from "@/office/office-process-mapper"
import { OfficeEmployeeChatBubble } from "@/office/views/office-employee-chat-bubble"
import type { OfficeAudioBriefPayload } from "@/office/views/office-task-view"
import { splitCleanSpeechPoints } from "@/office/voice/office-voice-wav"

export interface OfficeTaskStreamProps {
  activeBot: TaskBot | null
  messages: TaskBotChatMessage[]
  thread: TaskBotChatResponse["thread"] | null
  liveActivity: TaskBotLiveActivity | null
  liveProcess: ReturnType<typeof mapTaskBotStepsToOfficeProcess>
  chatLoading: boolean
  running: boolean
  lastAssistantId: string
  lastUserAfterAssistant: boolean
  savedMsgIds: ReadonlySet<string>
  confirmedPlanIds: ReadonlySet<string>
  confirmingPlanId: string | null
  localFolderStatus: OfficeLocalFolderBindingStatus
  modelConfigured: boolean
  previewExpanded: boolean
  newCollectedCount: number
  previewEnabled: boolean
  activeArtifactId?: string
  unreadArtifactIds: ReadonlySet<string>
  canSaveToFolder?: boolean
  resolvingApproval: boolean
  resolvingInput: boolean
  onUnbindFolder: () => void
  onOpenModelSettings: () => void
  onOpenFileLink: (href: string, label: string, context?: import("@/lib/session-returned-attachments").FileLinkContext) => void
  onOpenAttachment: (req: OfficeTaskBotFilePreviewRequest) => void
  onPlayBriefing?: (payload: OfficeAudioBriefPayload) => void
  onSaveDeliverable: (messageId: string, content: string) => void
  onConfirmPlan: (messageId: string) => void
  onRevisePlan: () => void
  onPreviewArtifact: (ref: MessageDeliverableRef) => void
  onDownloadArtifact: (ref: MessageDeliverableRef) => void
  onSaveArtifactToFolder?: (ref: MessageDeliverableRef) => void
  onResolveApproval: (decision: "approved" | "rejected") => void
  onResolveInputCancel: () => void
}

/**
 * 1v1 对话消息流主体（PRD-34 Phase 1）：含状态提示条、去灰盒正文 + 权威成品卡与确认卡。
 */
export function OfficeTaskStream(props: OfficeTaskStreamProps) {
  const { activeBot, messages, thread, liveProcess, running } = props
  const [initial, setInitial] = React.useState<{ id?: string; ids: Set<string>; seeded: boolean }>(
    () => ({ ids: new Set(), seeded: false })
  )
  const ready = !props.chatLoading && messages.length > 0
  if (initial.id !== thread?.id || (!initial.seeded && ready)) {
    setInitial({ id: thread?.id, ids: new Set(messages.map((m) => m.id)), seeded: ready })
  }

  return (
    <>
      {props.localFolderStatus === "unavailable" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--warning-soft)] px-3.5 py-2 text-xs text-[var(--warning-foreground)]">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangleIcon className="size-3.5 shrink-0" />
            <span>已关联的本地目录暂时无法访问，不影响查看历史记录与已有文件。</span>
          </span>
          <button
            type="button"
            onClick={props.onUnbindFolder}
            className="font-semibold underline underline-offset-2 max-sm:min-h-[44px]"
          >
            解除关联
          </button>
        </div>
      )}

      {!props.modelConfigured && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--warning-soft)] px-3.5 py-2 text-xs text-[var(--warning-foreground)]">
          <span>请先配置模型服务后开始对话</span>
          <button
            type="button"
            onClick={props.onOpenModelSettings}
            className="font-semibold underline underline-offset-2 max-sm:min-h-[44px]"
          >
            去配置
          </button>
        </div>
      )}

      {props.chatLoading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-xs text-[var(--office-fg-muted)]">
          <Spinner className="size-4" />
          <AiShimmerStatus running stageKey="loading" label="正在加载对话…" />
        </div>
      ) : messages.length === 0 && !running ? (
        <div className="flex flex-col items-center justify-center py-14">
          <OfficeEmptyState
            glyph="tasks"
            title={activeBot ? `交代给「${activeBot.name}」` : "开始新对话"}
            description="描述你的需求或拖入参考文档，成品会以卡片形式留在对话中。"
            compact
            className="w-full max-w-[400px] bg-transparent shadow-none"
          />
        </div>
      ) : (
        messages.map((msg) => {
          const isFreshAi =
            initial.seeded &&
            msg.role !== "user" &&
            !initial.ids.has(msg.id)
          const bubble = (
            <OfficeEmployeeChatBubble
              key={msg.id}
              bot={activeBot!}
              message={msg}
              isLatestTurn={msg.id === props.lastAssistantId && !props.lastUserAfterAssistant}
              isRunning={running}
              saved={props.savedMsgIds.has(msg.id)}
              planConfirmed={props.confirmedPlanIds.has(msg.id)}
              confirmingPlan={props.confirmingPlanId === msg.id}
              threadId={props.thread?.id}
              onOpenFileLink={props.onOpenFileLink}
              onOpenAttachment={props.onOpenAttachment}
              onPlayBriefing={
                props.onPlayBriefing
                  ? (content) =>
                      props.onPlayBriefing?.({
                        title: activeBot?.name || "对话回复",
                        points: splitCleanSpeechPoints(content),
                        sourceText: content,
                      })
                  : undefined
              }
              onSaveDeliverable={props.onSaveDeliverable}
              onConfirmPlan={props.onConfirmPlan}
              onRevisePlan={props.onRevisePlan}
              activeArtifactId={props.activeArtifactId}
              unreadArtifactIds={props.unreadArtifactIds}
              previewEnabled={props.previewEnabled}
              onPreviewArtifact={props.onPreviewArtifact}
              onDownloadArtifact={props.onDownloadArtifact}
              canSaveArtifactToFolder={props.canSaveToFolder}
              onSaveArtifactToFolder={props.onSaveArtifactToFolder}
            />
          )
          return isFreshAi ? (
            <div key={msg.id} className="rc-stream-arrive">
              {bubble}
            </div>
          ) : (
            bubble
          )
        })
      )}

      {running && (
        <OfficeProcessCard
          steps={liveProcess.steps.map((s) => ({
            id: s.id,
            kind: s.kind as "tool" | "reasoning" | "file" | "approval" | "error",
            title: s.title ?? "",
            detail: s.detail,
            status:
              s.status === "error" ? "error" : s.status === "running" ? "running" : "done",
            timestamp: s.timestamp,
          }))}
          planSteps={liveProcess.planSteps.map((s) => ({
            step: s.step,
            status:
              s.status === "completed"
                ? "completed"
                : s.status === "in_progress" || s.status === "running"
                  ? "inProgress"
                  : "pending",
          }))}
          startedAt={props.liveActivity?.updatedAt}
          isLiveTurn
          sessionStatus={thread?.pendingApproval ? "waiting-approval" : thread?.status}
          hasPendingApproval={Boolean(thread?.pendingApproval)}
          traceFailed={liveProcess.hasError}
        />
      )}

      {thread?.pendingApproval && (
        <div className="rounded-2xl bg-[var(--warning-soft)] px-4 py-3 text-xs text-[var(--warning-foreground)]">
          <div className="font-semibold">等待您确认一项操作</div>
          <p className="mt-1 leading-relaxed opacity-90">
            请确认是否允许「{activeBot?.name || "数字员工"}」继续执行当前步骤。
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={props.resolvingApproval}
              onClick={() => props.onResolveApproval("approved")}
              className="inline-flex h-8 items-center rounded-full bg-[var(--office-primary)] px-4 text-xs font-semibold text-[var(--office-primary-fg)] disabled:opacity-50 max-sm:min-h-[44px]"
            >
              确认继续
            </button>
            <button
              type="button"
              disabled={props.resolvingApproval}
              onClick={() => props.onResolveApproval("rejected")}
              className="inline-flex h-8 items-center rounded-full bg-[var(--office-card)] px-4 text-xs font-medium text-[var(--office-fg)] disabled:opacity-50 max-sm:min-h-[44px]"
            >
              暂不执行
            </button>
          </div>
        </div>
      )}

      {thread?.pendingInput && (
        <div className="rounded-2xl bg-[var(--office-card)] px-4 py-3 text-xs text-[var(--office-fg)] shadow-[var(--office-shadow-card)]">
          <div className="font-semibold">需要您补充信息</div>
          <p className="mt-1 text-[var(--office-fg-secondary)]">
            {thread.pendingInput.questions?.[0]?.question || "请在输入框回复或取消本次提问。"}
          </p>
          <button
            type="button"
            disabled={props.resolvingInput}
            onClick={props.onResolveInputCancel}
            className="mt-2 inline-flex h-8 items-center rounded-full bg-[var(--office-muted)] px-3.5 text-xs font-medium hover:bg-[var(--office-hover)] max-sm:min-h-[44px]"
          >
            取消提问
          </button>
        </div>
      )}
    </>
  )
}
