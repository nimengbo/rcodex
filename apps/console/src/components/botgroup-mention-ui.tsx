import { QuickMentionAvatar } from "@/components/quick-mention-avatar"
import { BotGroupMemberMentionPill } from "@/components/botgroup-member-mention-pill"
import * as React from "react"
import {
  ArrowRightIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleStopIcon,
  GitBranchIcon,
  ListChecksIcon,
  MessageCircleDashedIcon,
  PaperclipIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  SquareIcon,
  UsersIcon,
  XIcon,
} from "lucide-react"
import { AccountUserAvatar } from "@/components/account-user-avatar"
import { BotAvatar } from "@/components/bot-avatar"
import { LiveElapsedText, useLiveTickNow } from "@/components/live-elapsed-text"
import {
  isWaitingLiveActivity,
  resolveStableFocusBotId,
  sortLiveActivitiesStably,
} from "@/lib/live-elapsed-helpers"
import { formatShortElapsedLabel } from "@/lib/live-elapsed-helpers"
import { useAccountProfile } from "@/lib/account-profile-state"
import { MarkdownContent } from "@/components/markdown-content"
import { ModelBrandIcon } from "@/components/model-brand-icon"
import { PlanStepsList } from "@/components/plan-display"
import { formatReasoningEffortLabel } from "@/components/model-picker-popover"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { summarizePlanSnapshot } from "@/lib/plan-display-state"
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageHeader,
} from "@/components/ui/message"
import { MessageScrollerItem } from "@/components/ui/message-scroller"
import { Spinner } from "@/components/ui/spinner"
import { Trace } from "@/components/ui/trace"
import { TraceLiveStepRow } from "@/components/trace-step-utils"
import { translateText } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import {
  buildBotGroupMentionMatcher,
  findMentionMatchesInText,
  isAllMentionToken,
} from "@/lib/botgroup-mention-matcher"
import { splitTextWithHttpUrls } from "@/lib/composer-urls"
import {
  findDelegationLiveActivity,
  findDelegationReply,
  findDelegationTerminal,
  resolveGroupMemberByToken,
} from "@/lib/botgroup-delegation"
import type {
  BotGroupClaimRecord,
  BotGroupLiveActivity,
  BotGroupMember,
  BotGroupMessage,
  TaskBotAvatar,
} from "@/lib/gateway-api"

export {
  BotGroupMemberMentionPill,
  findDelegationReply,
  isAllMentionToken,
  resolveGroupMemberByToken,
}

/** 从用户输入草稿中提取对应的成员 handle 列表（供发送给后端 mentions 路由字段），与正文胶囊渲染共用同一最长前缀匹配。 */
export function extractExplicitMentionsFromText(
  text: string,
  members: BotGroupMember[]
): { handles: string[]; botIds: Set<string>; hasAll: boolean } {
  const handles: string[] = []
  const seenHandles = new Set<string>()
  const botIds = new Set<string>()
  let hasAll = false
  const matcher = buildBotGroupMentionMatcher(members)

  for (const match of findMentionMatchesInText(text, matcher)) {
    const rawToken = match.token
    if (!rawToken) continue
    if (isAllMentionToken(rawToken)) {
      hasAll = true
      if (!seenHandles.has("all")) {
        seenHandles.add("all")
        handles.push("all")
      }
      continue
    }
    const member = resolveGroupMemberByToken(rawToken, members)
    if (!member) continue
    botIds.add(member.botId)
    const canonicalHandle = member.handle?.trim() || member.botId
    if (!seenHandles.has(canonicalHandle)) {
      seenHandles.add(canonicalHandle)
      handles.push(canonicalHandle)
    }
  }

  return { handles, botIds, hasAll }
}

function renderPlainSegmentWithUrls(segment: string, keyPrefix: string): React.ReactNode {
  const tokens = splitTextWithHttpUrls(segment)
  if (tokens.length === 1 && tokens[0]?.type === "text") {
    return segment
  }
  return tokens.map((token, idx) =>
    token.type === "url" ? (
      <a
        key={`${keyPrefix}-u-${idx}`}
        href={token.href}
        target="_blank"
        rel="noopener noreferrer"
        className="underline decoration-current/45 underline-offset-2 transition-colors hover:decoration-current break-all"
      >
        {token.text}
      </a>
    ) : (
      <React.Fragment key={`${keyPrefix}-t-${idx}`}>{token.text}</React.Fragment>
    )
  )
}

/**
 * 渲染用户群聊消息正文：自动将 @ops / @昵称全称 / @全体成员 渲染为带头像的高亮胶囊，
 * 并自动识别裸 http/https 网址为可点击外链，其余正文保持原有换行与排版，不误伤邮箱地址。
 */
export function BotGroupUserMessageContent({
  content,
  members,
}: {
  content: string
  members: BotGroupMember[]
}) {
  const matcher = React.useMemo(() => buildBotGroupMentionMatcher(members), [members])
  const parts = React.useMemo(() => {
    const nodes: React.ReactNode[] = []
    let lastIndex = 0
    let idx = 0
    for (const match of findMentionMatchesInText(content, matcher)) {
      const isAll = isAllMentionToken(match.token)
      const member = isAll ? undefined : resolveGroupMemberByToken(match.token, members)
      if (!isAll && !member) continue
      if (match.start < lastIndex) continue

      if (match.start > lastIndex) {
        const keyPrefix = `txt-${idx++}`
        nodes.push(
          <React.Fragment key={keyPrefix}>
            {renderPlainSegmentWithUrls(content.slice(lastIndex, match.start), keyPrefix)}
          </React.Fragment>
        )
      }
      nodes.push(
        <BotGroupMemberMentionPill
          key={`mention-${idx++}`}
          member={member}
          isAll={isAll}
          fallbackLabel={match.token}
        />
      )
      lastIndex = match.end
    }
    if (lastIndex < content.length) {
      const keyPrefix = `txt-${idx}`
      nodes.push(
        <React.Fragment key={keyPrefix}>
          {renderPlainSegmentWithUrls(content.slice(lastIndex), keyPrefix)}
        </React.Fragment>
      )
    }
    return nodes
  }, [content, members, matcher])

  // 正文继承群聊气泡的字号和行高，发送中与回显使用同一排版。
  return <div className="whitespace-pre-wrap break-words">{parts}</div>
}

/**
 * 输入框上方成员快捷 @ 胶囊栏：展示群内每个成员的迷你头像 + 昵称，
 * 点击一键插入或取消 @昵称，已选中的成员实时高亮反馈。
 */
export function BotGroupQuickMentionBar({
  members,
  draft,
  onToggleMember,
  onToggleAll,
}: {
  members: BotGroupMember[]
  draft: string
  onToggleMember: (member: BotGroupMember) => void
  onToggleAll: () => void
}) {
  const extracted = React.useMemo(
    () => extractExplicitMentionsFromText(draft, members),
    [draft, members]
  )

  if (members.length === 0) return null

  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] text-muted-foreground">快速 @：</span>
      {members.map((member) => {
        const selected = extracted.botIds.has(member.botId)
        return (
          <button
            key={member.botId}
            type="button"
            onClick={() => onToggleMember(member)}
            title={
              selected
                ? `点击取消 @${member.name}`
                : `点击 @${member.name}${member.focus ? `（${member.focus}）` : ""}`
            }
            className={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded-full border py-0.5 pr-2 pl-1 text-[11px] font-medium transition-colors",
              selected
                ? "border-primary/40 bg-primary/12 text-primary shadow-2xs"
                : "border-border/70 bg-background/80 text-muted-foreground hover:border-border hover:bg-accent/60 hover:text-foreground"
            )}
          >
            <BotAvatar
              avatar={member.avatar}
              seed={member.botId}
              size="xs"
              preferStatic
              className="size-4 rounded-full"
            />
            <span className="max-w-[96px] truncate">{member.name}</span>
          </button>
        )
      })}
      <button
        type="button"
        onClick={onToggleAll}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
          extracted.hasAll
            ? "border-primary/40 bg-primary/12 text-primary shadow-2xs"
            : "border-border/70 bg-background/80 text-muted-foreground hover:border-border hover:bg-accent/60 hover:text-foreground"
        )}
      >
        <UsersIcon className="size-3" />
        <span>全体成员</span>
      </button>
    </div>
  )
}

function findLatestStepTitle(steps: BotGroupLiveActivity["steps"]): string | undefined {
  if (!steps || steps.length === 0) return undefined
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i]?.status === "running" && steps[i]?.title) {
      return steps[i]!.title
    }
  }
  return steps[steps.length - 1]?.title
}

type ClaimTurnStatus =
  | "completed"
  | "waiting_approval"
  | "waiting_input"
  | "running"
  | "failed"
  | "interrupted"

/**
 * 判断认领成员在当前用户回合的实时状态：
 * - 已输出正式回复 -> completed（完成后状态静默消隐）
 * - 当前最新回合且有活跃状态 -> waiting_approval / running
 * - 本回合出现失败事件或已开启后续新回合仍未回复 -> failed / interrupted
 */
function resolveClaimTurnStatus(params: {
  userMessageSeq: number
  userCreatedAt?: string
  targetBotId: string | undefined
  displayName: string
  claimsCount: number
  messages: BotGroupMessage[]
  liveAct: BotGroupLiveActivity | undefined
  isLatestUserTurn: boolean
}): { status: ClaimTurnStatus; replyMsg: BotGroupMessage | undefined } {
  const {
    userMessageSeq,
    userCreatedAt,
    targetBotId,
    displayName,
    claimsCount,
    messages,
    liveAct,
    isLatestUserTurn,
  } = params

  const replyMsg = findDelegationReply(userMessageSeq, targetBotId, displayName, messages)
  if (replyMsg) {
    return { status: "completed", replyMsg }
  }

  let hasFailedEvent = false
  let hasResetEvent = false
  for (const msg of messages) {
    if (msg.seq <= userMessageSeq) continue
    if (msg.senderType === "user") break
    if (msg.kind !== "stage_event") continue
    if (msg.meta?.action === "reset_context") {
      hasResetEvent = true
      continue
    }
    if (
      msg.content.includes("回复失败") &&
      (claimsCount === 1 || msg.content.includes(displayName))
    ) {
      hasFailedEvent = true
    }
  }

  if (hasFailedEvent) {
    return { status: "failed", replyMsg: undefined }
  }
  if (hasResetEvent) {
    return { status: "interrupted", replyMsg: undefined }
  }
  // 默认不打断模式下，成员可能在后续新消息发出后仍处于运行中，优先以真实 liveAct 为准。
  if (liveAct) {
    return {
      status:
        liveAct.status === "waiting_approval"
          ? "waiting_approval"
          : liveAct.status === "waiting_input"
            ? "waiting_input"
            : "running",
      replyMsg: undefined,
    }
  }
  if (!isLatestUserTurn) {
    return { status: "interrupted", replyMsg: undefined }
  }

  // 刚发出消息后的极短窗口内 liveActivities 尚未抵达，避免在初始化瞬间闪烁为“已中断”
  const createdAtMs = userCreatedAt ? Date.parse(userCreatedAt) : Number.NaN
  if (Number.isFinite(createdAtMs) && Date.now() - createdAtMs < 5_000) {
    return { status: "running", replyMsg: undefined }
  }

  return { status: "interrupted", replyMsg: undefined }
}

/**
 * 管理员消息下方的成员接手发言流：
 * - 100% 复用普通群成员消息骨架（左头像 + 顶行 Meta + 右侧流式正文），彻底去卡片化；
 * - 进行中仅在顶行时间后展示极克制内联微状态，完成后状态静默消隐为普通群发言。
 */
export function BotGroupClaimMessages({
  userMessageSeq,
  userCreatedAt,
  claims,
  members,
  messages,
  liveActivities,
  isLatestUserTurn,
  animateEnter = false,
  showWeakMeta = false,
  roleLabels,
  formatTime,
  onOpenFileLink,
  renderMentionToken,
}: {
  userMessageSeq: number
  userCreatedAt?: string
  claims: BotGroupClaimRecord[]
  members: BotGroupMember[]
  messages: BotGroupMessage[]
  liveActivities: BotGroupLiveActivity[]
  isLatestUserTurn: boolean
  animateEnter?: boolean
  showWeakMeta?: boolean
  roleLabels: Record<string, string>
  formatTime: (iso?: string) => string
  onOpenFileLink?: (href: string, label: string) => void
  renderMentionToken?: (token: string, key: string) => React.ReactNode | null
}) {
  const claimMentionMatcher = React.useMemo(
    () => buildBotGroupMentionMatcher(members),
    [members]
  )

  if (!Array.isArray(claims) || claims.length === 0) return null

  const liveByBotId = new Map(liveActivities.map((act) => [act.botId, act]))
  const timeLabel = formatTime(userCreatedAt)

  return (
    <>
      {claims.map((claim, index) => {
        const member =
          members.find((m) => m.botId === claim.botId) ??
          resolveGroupMemberByToken(claim.handle || claim.name || claim.botId, members)
        const targetBotId = member?.botId || claim.botId
        const displayName = member?.name || claim.name || claim.handle || "协作者"
        const roleLabel = member?.isLead ? (roleLabels.lead || "负责人") : ""
        const rawNote = (claim.note || "").trim()
        const liveAct = targetBotId && isLatestUserTurn ? liveByBotId.get(targetBotId) : undefined
        const { status } = resolveClaimTurnStatus({
          userMessageSeq,
          userCreatedAt,
          targetBotId,
          displayName,
          claimsCount: claims.length,
          messages,
          liveAct,
          isLatestUserTurn,
        })
        const claimItemId = `${userMessageSeq}-claim-${targetBotId || index}-${index}`

        if (!rawNote) {
          if (status === "completed") {
            return null
          }
          const compactStatusText =
            status === "running"
              ? "正在处理…"
              : status === "waiting_approval"
                ? "待审批"
                : status === "waiting_input"
                  ? "待回答"
                  : status === "failed"
                    ? "回复失败"
                    : "已中断"
          const dotClass =
            status === "running"
              ? "animate-pulse bg-primary/75"
              : status === "waiting_approval" || status === "waiting_input"
                ? "bg-warning"
                : status === "failed"
                  ? "bg-destructive"
                  : "bg-muted-foreground/50"
          const textClass =
            status === "failed"
              ? "text-destructive/85"
              : status === "waiting_approval" || status === "waiting_input"
                ? "text-warning-foreground"
                : "text-muted-foreground"
          return (
            <MessageScrollerItem key={claimItemId} messageId={claimItemId}>
              <div
                data-bg-claim-for={userMessageSeq}
                className={cn(
                  "flex items-center gap-2 px-1 py-1.5 text-xs",
                  animateEnter && "rc-bg-msg-enter"
                )}
              >
                <QuickMentionAvatar id={claim.botId || targetBotId} name={displayName}>
                  <BotAvatar
                  avatar={member?.avatar}
                  seed={targetBotId || displayName}
                  size="xs"
                  preferStatic
                />
                </QuickMentionAvatar>
                <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
                <span className={cn("min-w-0 truncate", textClass)}>
                  <span className="font-medium text-foreground/90">{displayName}</span>{" "}
                  <span>{compactStatusText}</span>
                </span>
              </div>
            </MessageScrollerItem>
          )
        }

        const bodyText = rawNote

        return (
          <MessageScrollerItem key={claimItemId} messageId={claimItemId}>
            <div
              data-bg-claim-for={userMessageSeq}
              className={cn("rounded-2xl", animateEnter && "rc-bg-msg-enter")}
            >
              <Message align="start">
                <MessageAvatar className="self-start rounded-lg bg-transparent">
                  <QuickMentionAvatar id={claim.botId || targetBotId} name={displayName}>
                  <BotAvatar
                    avatar={member?.avatar}
                    seed={targetBotId || displayName}
                    size="md"
                    preferStatic
                  />
                </QuickMentionAvatar>
                </MessageAvatar>
                <MessageContent className="gap-1.5">
                  <MessageHeader className="flex-wrap gap-x-2 gap-y-0.5 px-0">
                    <span className="font-medium text-foreground">{displayName}</span>
                    {roleLabel && <span className="text-muted-foreground">{roleLabel}</span>}
                    {(member?.model || member?.provider) && (() => {
                      const effortLabel = formatReasoningEffortLabel(member.reasoningEffort)
                      return (
                        <span
                          className={cn(
                            "hidden items-center gap-1 text-muted-foreground/85 transition-opacity duration-200 sm:inline-flex",
                            !showWeakMeta && "opacity-60 group-hover/message:opacity-100"
                          )}
                        >
                          <ModelBrandIcon
                            provider={member.provider}
                            modelId={member.model}
                            size={12}
                          />
                          <span data-i18n-ignore="true" className="font-mono text-[11px]">
                            {member.model || member.provider}
                            {effortLabel ? ` · ${effortLabel}` : ""}
                          </span>
                        </span>
                      )
                    })()}
                    {timeLabel && (
                      <span className="text-muted-meta tabular-nums">{timeLabel}</span>
                    )}
                    {status === "running" && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
                        <span
                          aria-hidden="true"
                          className="size-1.5 animate-pulse rounded-full bg-primary/75"
                        />
                        <span>处理中</span>
                      </span>
                    )}
                    {status === "waiting_approval" && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-normal text-warning-foreground">
                        <span
                          aria-hidden="true"
                          className="size-1.5 rounded-full bg-warning"
                        />
                        <span>待审批</span>
                      </span>
                    )}
                    {status === "waiting_input" && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-normal text-warning-foreground">
                        <span
                          aria-hidden="true"
                          className="size-1.5 rounded-full bg-warning"
                        />
                        <span>待回答</span>
                      </span>
                    )}
                    {status === "failed" && (
                      <span className="text-xs font-normal text-destructive/80">回复失败</span>
                    )}
                    {status === "interrupted" && (
                      <span className="text-xs font-normal text-muted-foreground">已中断</span>
                    )}
                  </MessageHeader>

                  <Bubble variant="ghost" align="start" className="max-w-full">
                    <BubbleContent className="w-full">
                      <MarkdownContent
                        content={bodyText}
                        onOpenFileLink={onOpenFileLink}
                        renderMentionToken={renderMentionToken}
                        mentionMatcher={claimMentionMatcher}
                      />
                    </BubbleContent>
                  </Bubble>
                </MessageContent>
              </Message>
            </div>
          </MessageScrollerItem>
        )
      })}
    </>
  )
}

type HandoffBranchState =
  | "queued"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "skipped"
  | "interrupted"
  | "idle"

type HandoffBranchGeometry = {
  key: string
  d: string
  ty: number
  state: HandoffBranchState
  index: number
}

type HandoffConnectorGeometry = {
  width: number
  height: number
  startX: number
  endX: number
  oy: number
  branches: HandoffBranchGeometry[]
}

function getHandoffBranchState(item: {
  liveAct?: BotGroupLiveActivity
  replyMsg?: BotGroupMessage
  terminalStatus?: "failed" | "skipped" | "interrupted"
}): HandoffBranchState {
  if (item.replyMsg && item.replyMsg.meta?.interrupted !== true) return "completed"
  if (item.terminalStatus) return item.terminalStatus
  if (item.liveAct) {
    if (item.liveAct.status === "queued") return "queued"
    return item.liveAct.status === "waiting_approval" || item.liveAct.status === "waiting_input"
      ? "waiting_approval"
      : "running"
  }
  if (item.replyMsg) return "completed"
  return "idle"
}

function isSameConnectorGeometry(
  prev: HandoffConnectorGeometry | null,
  next: HandoffConnectorGeometry | null
): boolean {
  if (prev === next) return true
  if (!prev || !next) return false
  if (
    Math.abs(prev.width - next.width) >= 0.5 ||
    Math.abs(prev.height - next.height) >= 0.5 ||
    Math.abs(prev.oy - next.oy) >= 0.5 ||
    prev.branches.length !== next.branches.length
  ) {
    return false
  }
  return prev.branches.every((b, idx) => {
    const nb = next.branches[idx]
    return (
      b.key === nb.key &&
      b.state === nb.state &&
      b.d === nb.d &&
      Math.abs(b.ty - nb.ty) < 0.5
    )
  })
}

function computeConnectorGeometry(
  colEl: HTMLDivElement | null,
  originEl: HTMLDivElement | null,
  cardsEl: HTMLDivElement | null
): HandoffConnectorGeometry | null {
  if (!colEl || !originEl || !cardsEl) return null
  const colRect = colEl.getBoundingClientRect()
  // 移动端（<640px）隐藏 SVG 列时宽高为 0，直接跳过测量
  if (colRect.width <= 0 || colRect.height <= 0) return null

  const originRect = originEl.getBoundingClientRect()
  const oy = originRect.top + originRect.height / 2 - colRect.top
  const startX = 2
  const endX = colRect.width - 2
  const c1x = startX + (endX - startX) * 0.52
  const c2x = startX + (endX - startX) * 0.48

  const cardNodes = Array.from(cardsEl.querySelectorAll<HTMLElement>("[data-handoff-card]"))
  const branches: HandoffBranchGeometry[] = []
  cardNodes.forEach((cardNode, index) => {
    const key = cardNode.dataset.handoffKey
    const state = cardNode.dataset.state as HandoffBranchState | undefined
    if (!key || !state) return
    const cardRect = cardNode.getBoundingClientRect()
    const ty = cardRect.top + cardRect.height / 2 - colRect.top
    const d = `M ${startX},${oy.toFixed(1)} C ${c1x.toFixed(1)},${oy.toFixed(1)} ${c2x.toFixed(1)},${ty.toFixed(1)} ${endX.toFixed(1)},${ty.toFixed(1)}`
    branches.push({ key, d, ty, state, index })
  })

  return {
    width: colRect.width,
    height: colRect.height,
    startX,
    endX,
    oy,
    branches,
  }
}

/**
 * 协作委派卡片组（展示 Bot 向其他成员派发的 handoffs）：
 * - 实时新派发播放“起点脉冲 → SVG 三次贝塞尔绘制 → 卡片弹性落位”三段式入场动效；
 * - 协作进行中保留低饱和流光与收起态微动箭头，待审批冻结转琥珀虚线，已完成自动折叠为接力条。
 */
export function BotGroupDelegationCards({
  senderName,
  senderBotId,
  senderAvatar,
  senderIsUser = false,
  dispatchedTime,
  dispatchSeq,
  handoffs,
  members,
  messages,
  liveActivities,
  defaultExpanded = false,
  animateEnter = false,
  onSelectLiveDetail,
  onJumpToReply,
}: {
  senderName: string
  senderBotId?: string
  senderAvatar?: TaskBotAvatar
  /** 发起方是否为管理员（用户消息路由认领或显式 @ 分派），用于渲染专属管理员原点头像而非随机 Bot 头像。 */
  senderIsUser?: boolean
  dispatchedTime?: string
  dispatchSeq?: number
  handoffs: Array<Record<string, unknown>>
  members: BotGroupMember[]
  messages?: BotGroupMessage[]
  liveActivities: BotGroupLiveActivity[]
  nowMs?: number
  defaultExpanded?: boolean
  animateEnter?: boolean
  onSelectLiveDetail?: (botId: string) => void
  onJumpToReply?: (seq: number) => void
}) {
  const { displayName: accountDisplayName } = useAccountProfile()
  const resolvedSenderName = senderIsUser ? accountDisplayName : senderName
  const liveByBotId = new Map(liveActivities.map((act) => [act.botId, act]))
  const resolvedHandoffs = handoffs.map((handoff, index) => {
    const rawTarget = String(handoff.handle || handoff.name || handoff.botId || "协作者")
      .trim()
      .slice(0, 80)
    const member =
      (typeof handoff.botId === "string"
        ? members.find((m) => m.botId === handoff.botId)
        : undefined) ?? resolveGroupMemberByToken(rawTarget, members)
    const targetBotId =
      member?.botId ?? (typeof handoff.botId === "string" ? handoff.botId : undefined)
    const displayName = member?.name || rawTarget
    const task = typeof handoff.task === "string" ? handoff.task.trim().slice(0, 800) : ""
    const replyMsg = findDelegationReply(dispatchSeq, targetBotId, displayName, messages, members)
    const terminal = findDelegationTerminal(
      dispatchSeq,
      targetBotId,
      displayName,
      messages,
      members
    )
    const candidateLiveAct = !replyMsg && !terminal && targetBotId
      ? liveByBotId.get(targetBotId)
      : undefined
    const liveAct = findDelegationLiveActivity(
      dispatchSeq,
      targetBotId,
      displayName,
      candidateLiveAct,
      messages,
      members
    )
    const branchState = getHandoffBranchState({
      liveAct,
      replyMsg,
      terminalStatus: terminal?.status,
    })
    return {
      key: `${rawTarget}-${index}`,
      member,
      displayName,
      task,
      liveAct,
      replyMsg,
      terminalStatus: terminal?.status,
      branchState,
    }
  })

  const allCompleted =
    resolvedHandoffs.length > 0 && resolvedHandoffs.every((item) =>
      item.branchState === "completed"
      || item.branchState === "failed"
      || item.branchState === "skipped"
      || item.branchState === "interrupted"
    )
  const hasRunning = resolvedHandoffs.some(
    (item) => item.branchState === "running"
  )
  const hasQueued = resolvedHandoffs.some((item) => item.branchState === "queued")
  const hasWaitingApproval = resolvedHandoffs.some(
    (item) => item.branchState === "waiting_approval"
  )
  const hasFailed = resolvedHandoffs.some(
    (item) => item.branchState === "failed" || item.branchState === "interrupted"
  )
  const allFailed =
    resolvedHandoffs.length > 0 &&
    resolvedHandoffs.every(
      (item) => item.branchState === "failed" || item.branchState === "interrupted"
    )
  const hasSkipped = resolvedHandoffs.some((item) => item.branchState === "skipped")

  const [autoCollapsed, setAutoCollapsed] = React.useState<boolean>(() => allCompleted)
  const [manualExpanded, setManualExpanded] = React.useState<boolean | null>(null)
  const prevAllCompletedRef = React.useRef(allCompleted)

  React.useEffect(() => {
    const prev = prevAllCompletedRef.current
    prevAllCompletedRef.current = allCompleted
    if (!allCompleted) {
      setAutoCollapsed(false)
      return
    }
    if (!prev && allCompleted) {
      const timer = window.setTimeout(() => {
        setAutoCollapsed(true)
      }, 600)
      return () => window.clearTimeout(timer)
    }
    setAutoCollapsed(true)
  }, [allCompleted])

  React.useEffect(() => {
    setManualExpanded(null)
  }, [defaultExpanded])

  const isExpanded =
    hasWaitingApproval || (manualExpanded ?? (defaultExpanded || !autoCollapsed))

  // 仅在实时新派发消息首次展开时播放一次入场脉冲与弹簧动效；折叠回看或历史刷新保持静止
  const hasTriggeredEnterRef = React.useRef(Boolean(animateEnter && isExpanded))
  const [playLiveEnter, setPlayLiveEnter] = React.useState<boolean>(() =>
    Boolean(animateEnter && isExpanded)
  )

  React.useEffect(() => {
    if (animateEnter && isExpanded && !hasTriggeredEnterRef.current) {
      hasTriggeredEnterRef.current = true
      setPlayLiveEnter(true)
    }
  }, [animateEnter, isExpanded])

  React.useEffect(() => {
    if (!isExpanded && hasTriggeredEnterRef.current && playLiveEnter) {
      setPlayLiveEnter(false)
    }
  }, [isExpanded, playLiveEnter])

  const gradId = React.useId()
  const originShellRef = React.useRef<HTMLDivElement>(null)
  const connectorRef = React.useRef<HTMLDivElement>(null)
  const cardsRef = React.useRef<HTMLDivElement>(null)
  const [geometry, setGeometry] = React.useState<HandoffConnectorGeometry | null>(null)

  const branchSnapshotKey = resolvedHandoffs
    .map((item) => `${item.key}:${item.branchState}`)
    .join("|")

  React.useLayoutEffect(() => {
    if (!isExpanded || handoffs.length === 0) {
      setGeometry((prev) => (prev === null ? prev : null))
      return
    }
    const next = computeConnectorGeometry(
      connectorRef.current,
      originShellRef.current,
      cardsRef.current
    )
    setGeometry((prev) => (isSameConnectorGeometry(prev, next) ? prev : next))
  }, [isExpanded, handoffs.length, branchSnapshotKey])

  React.useEffect(() => {
    if (!isExpanded || handoffs.length === 0) return
    const colEl = connectorRef.current
    const cardsEl = cardsRef.current
    const originEl = originShellRef.current
    if (!colEl || !cardsEl || !originEl || typeof ResizeObserver === "undefined") return

    let rafId = 0
    const scheduleMeasure = () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      rafId = window.requestAnimationFrame(() => {
        rafId = 0
        const next = computeConnectorGeometry(
          connectorRef.current,
          originShellRef.current,
          cardsRef.current
        )
        setGeometry((prev) => (isSameConnectorGeometry(prev, next) ? prev : next))
      })
    }

    const ro = new ResizeObserver(scheduleMeasure)
    ro.observe(colEl)
    ro.observe(cardsEl)
    ro.observe(originEl)
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
      ro.disconnect()
    }
  }, [isExpanded, handoffs.length])

  if (handoffs.length === 0) return null

  const firstReplySeq = resolvedHandoffs.find((item) => item.replyMsg)?.replyMsg?.seq

  return (
    <div aria-label="协作委派" className="mt-1 flex flex-col">
      {/* 单行接力摘要条：方案 3 无底轻注行，悬停才浮出极淡圆角底，零外框 */}
      <div className="group/relay flex min-h-[30px] w-full items-center justify-between gap-2 rounded-lg bg-transparent px-1.5 py-1 text-xs transition-colors hover:bg-foreground/[0.045] dark:hover:bg-white/[0.05] pointer-coarse:min-h-[40px]">
        <button
          type="button"
          onClick={() => setManualExpanded(!isExpanded)}
          aria-expanded={isExpanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
        >
          <GitBranchIcon className="size-3.5 shrink-0 text-primary/70" />
          <span className="shrink-0 font-medium text-foreground/85">{senderName}</span>
          <span
            aria-hidden="true"
            data-running={hasRunning && !hasWaitingApproval ? "true" : "false"}
            className="rc-bg-relay-arrow inline-flex shrink-0 items-center text-muted-meta"
          >
            <ArrowRightIcon className="size-3.5" />
          </span>
          <div className="flex min-w-0 items-center gap-1.5">
            <div className="flex shrink-0 items-center -space-x-1">
              {resolvedHandoffs.slice(0, 3).map((item) => (
                <BotAvatar
                  key={item.key}
                  avatar={item.member?.avatar}
                  seed={item.member?.botId || item.displayName}
                  size="xs"
                  preferStatic
                  className="size-4 rounded-full ring-1 ring-background"
                />
              ))}
            </div>
            <span className="truncate text-muted-foreground">
              {resolvedHandoffs.map((item) => item.displayName).join(" · ")}
            </span>
          </div>
        </button>
        <div className="flex shrink-0 items-center gap-2 text-[11px]">
          {hasWaitingApproval ? (
            <span className="font-medium text-warning-foreground">待审批</span>
          ) : hasRunning ? (
            <span className="font-medium text-primary">协作中</span>
          ) : hasQueued ? (
            <span className="font-medium text-muted-foreground">排队中</span>
          ) : hasFailed ? (
            <span className="font-medium text-destructive">
              {resolvedHandoffs.length <= 1 || allFailed ? "执行失败" : "部分失败"}
            </span>
          ) : hasSkipped ? (
            <span className="font-medium text-muted-foreground">已跳过</span>
          ) : allCompleted ? (
            onJumpToReply && firstReplySeq != null ? (
              <button
                type="button"
                onClick={() => onJumpToReply(firstReplySeq)}
                title="定位到对话流水中的回复"
                className="inline-flex cursor-pointer items-center gap-1 text-success-foreground hover:underline"
              >
                <CheckCircle2Icon className="size-3" />
                <span>已完成</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 text-success-foreground">
                <CheckCircle2Icon className="size-3" />
                <span>已完成</span>
              </span>
            )
          ) : (
            <span className="text-muted-foreground/80">已派发</span>
          )}
          <button
            type="button"
            onClick={() => setManualExpanded(!isExpanded)}
            aria-expanded={isExpanded}
            className="inline-flex cursor-pointer items-center gap-0.5 text-muted-foreground transition-colors group-hover/relay:text-foreground hover:text-foreground"
          >
            <span>{isExpanded ? "收起" : "查看任务"}</span>
            {isExpanded ? (
              <ChevronUpIcon className="size-3" />
            ) : (
              <ChevronDownIcon className="size-3" />
            )}
          </button>
        </div>
      </div>

      {/* 无跳动手风琴展开区：左侧发起方 + SVG 三次贝塞尔流光通道 + 右侧弹簧委派卡 */}
      <div className="rc-bg-collapse" data-open={isExpanded ? "true" : "false"}>
        <div className="rc-bg-collapse-inner">
          <div
            data-live-enter={playLiveEnter ? "true" : "false"}
            data-has-running={hasRunning ? "true" : "false"}
            className="rc-bg-handoff-stage relative flex items-stretch pt-2.5 pb-0.5"
          >
            <div className="rc-bg-handoff-origin relative z-[2] hidden w-[78px] shrink-0 flex-col items-center justify-center gap-1.5 sm:flex">
              <div
                ref={originShellRef}
                className="rc-bg-origin-shell relative inline-flex size-8 items-center justify-center rounded-lg shadow-2xs"
              >
                <span
                  aria-hidden="true"
                  className="rc-bg-origin-ripple pointer-events-none absolute -inset-0.5 rounded-lg border-[1.5px] border-primary"
                />
                {senderIsUser ? (
                  <AccountUserAvatar size="md" title={resolvedSenderName} />
                ) : (
                  <BotAvatar
                    avatar={senderAvatar}
                    seed={senderBotId || senderName}
                    size="md"
                    preferStatic
                  />
                )}
              </div>
              <div className="flex flex-col items-center text-center leading-tight">
                <span className="max-w-[76px] truncate text-[11px] font-medium text-foreground/90">
                  {resolvedSenderName}
                </span>
                {dispatchedTime && (
                  <span className="text-[10px] text-muted-foreground tabular-nums">
                    {dispatchedTime} {senderIsUser ? "分派" : "派发"}
                  </span>
                )}
              </div>
            </div>

            <div
              ref={connectorRef}
              aria-hidden="true"
              className="pointer-events-none relative hidden w-11 shrink-0 sm:block"
            >
              {geometry && geometry.branches.length > 0 && (
                <svg
                  className="absolute inset-0 size-full overflow-visible"
                  viewBox={`0 0 ${geometry.width.toFixed(1)} ${geometry.height.toFixed(1)}`}
                >
                  <defs>
                    {/* userSpaceOnUse 防止单人水平直线 bbox 高度为 0 导致渐变不可见 */}
                    <linearGradient
                      id={gradId}
                      gradientUnits="userSpaceOnUse"
                      x1={geometry.startX}
                      y1={0}
                      x2={geometry.endX}
                      y2={0}
                    >
                      <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.12" />
                      <stop offset="55%" stopColor="var(--primary)" stopOpacity="1" />
                      <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.88" />
                    </linearGradient>
                  </defs>
                  {geometry.branches.map((branch) => {
                    const branchStyle = {
                      "--branch-index": branch.index,
                    } as React.CSSProperties
                    return (
                      <React.Fragment key={branch.key}>
                        <path
                          className="rc-bg-branch-track"
                          data-state={branch.state}
                          d={branch.d}
                          pathLength={1}
                          style={branchStyle}
                        />
                        {branch.state === "running" && (
                          <path
                            className="rc-bg-branch-beam"
                            data-active="true"
                            d={branch.d}
                            pathLength={1}
                            stroke={`url(#${gradId})`}
                            style={branchStyle}
                          />
                        )}
                        {branch.state === "waiting_approval" && (
                          <path
                            className="rc-bg-branch-dash-waiting"
                            d={branch.d}
                            style={branchStyle}
                          />
                        )}
                      </React.Fragment>
                    )
                  })}
                  <circle
                    className="rc-bg-branch-dot rc-bg-branch-dot-origin"
                    cx={geometry.startX}
                    cy={geometry.oy}
                    r={2.6}
                  />
                  {geometry.branches.map((branch) => (
                    <circle
                      key={`dot-${branch.key}`}
                      className="rc-bg-branch-dot rc-bg-branch-dot-target"
                      data-state={branch.state}
                      cx={geometry.endX}
                      cy={branch.ty}
                      r={2.4}
                      style={{ "--branch-index": branch.index } as React.CSSProperties}
                    />
                  ))}
                </svg>
              )}
            </div>

            <div
              ref={cardsRef}
              className="rc-bg-handoff-cards flex min-w-0 flex-1 flex-col gap-2.5"
            >
              {resolvedHandoffs.map((item, index) => {
                const runningStep =
                  findLatestStepTitle(item.liveAct?.steps) || item.liveAct?.preview
                const isRunningStep = Boolean(
                        item.liveAct && item.liveAct.status !== "waiting_approval" && item.liveAct.status !== "queued"
                )
                return (
                  <div
                    key={item.key}
                    data-handoff-card="true"
                    data-handoff-key={item.key}
                    data-state={item.branchState}
                    style={{ "--branch-index": index } as React.CSSProperties}
                    className="rc-bg-handoff-card relative flex min-w-0 flex-col gap-1.5 overflow-hidden rounded-[var(--radius-xl)] bg-[var(--surface-l2)] px-3.5 py-2.5 shadow-[var(--rc-elev-l2)] transition-[background-color,box-shadow] duration-[180ms] hover:shadow-[var(--rc-elev-l2-hover)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <BotAvatar
                          avatar={item.member?.avatar}
                          seed={item.member?.botId || item.displayName}
                          size="xs"
                          preferStatic
                          className="size-5 rounded-md"
                        />
                        <span className="truncate text-xs font-semibold text-foreground">
                          {item.displayName}
                        </span>
                        {(() => {
                          const branchModel = item.replyMsg
                            ? item.replyMsg.senderModel || item.member?.model
                            : item.member?.model
                          const branchEffort = formatReasoningEffortLabel(
                            item.replyMsg
                              ? item.replyMsg.senderReasoningEffort
                              : item.member?.reasoningEffort
                          )
                          if (!branchModel && !item.member?.provider) return null
                          return (
                            <span className="hidden min-w-0 items-center gap-1 truncate text-[11px] text-muted-foreground sm:inline-flex">
                              <ModelBrandIcon
                                provider={item.member?.provider}
                                modelId={branchModel}
                                size={12}
                              />
                              <span data-i18n-ignore="true" className="truncate font-mono">
                                {branchModel || item.member?.provider}
                                {branchEffort ? ` · ${branchEffort}` : ""}
                              </span>
                            </span>
                          )
                        })()}
                      </div>
                      {item.branchState === "queued" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-muted-foreground">
                          <span>排队中</span>
                        </span>
                      ) : item.branchState === "failed" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-destructive">
                          <span>失败</span>
                        </span>
                      ) : item.branchState === "interrupted" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-warning-foreground">
                          <span>已中断</span>
                        </span>
                      ) : item.branchState === "skipped" ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-muted-foreground">
                          <span>已跳过</span>
                        </span>
                      ) : item.liveAct ? (
                        item.liveAct.status === "waiting_approval" ? (
                          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-warning-foreground">
                            <ShieldAlertIcon className="size-3" />
                            <span>待审批</span>
                          </span>
                        ) : (
                          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-primary">
                            <Spinner className="size-3" />
                            <span>工作中</span>
                          </span>
                        )
                      ) : item.replyMsg ? (
                        onJumpToReply ? (
                          <button
                            type="button"
                            onClick={() => onJumpToReply(item.replyMsg!.seq)}
                            title="定位到对话流水中的回复"
                            className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-medium text-success-foreground hover:underline"
                          >
                            <CheckCircle2Icon className="size-3" />
                            <span>已完成</span>
                          </button>
                        ) : (
                          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-success-foreground">
                            <CheckCircle2Icon className="size-3" />
                            <span>已完成</span>
                          </span>
                        )
                      ) : (
                        <span className="shrink-0 text-[11px] text-muted-foreground">已派发</span>
                      )}
                    </div>

                    {item.task && (
                      <p className="line-clamp-3 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/85">
                        {item.task}
                      </p>
                    )}

                    {item.liveAct && (
                      <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
                        <span
                          className={cn(
                            "min-w-0 truncate",
                            isRunningStep ? "rc-bg-shimmer" : "text-warning-foreground"
                          )}
                        >
                          {runningStep || item.liveAct.label || "处理中…"}
                        </span>
                        <div className="flex shrink-0 items-center gap-2">
                          <LiveElapsedText
                            startedAt={item.liveAct.startedAt}
                            running
                            format="short"
                            className="font-mono text-muted-foreground tabular-nums"
                          />
                          {onSelectLiveDetail && item.member && (
                            <button
                              type="button"
                              onClick={() => onSelectLiveDetail(item.member!.botId)}
                              className="cursor-pointer font-medium text-primary hover:underline"
                            >
                              详情
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 底部实时「灵动协作胶囊」工作坞：
 * - 默认折叠为单行轻磨砂胶囊（叠放活跃头像 + Text Shimmer 实时步骤 + 耗时），零挤占视口；
 * - 点击平滑手风琴展开完整 Trace/思考/草稿详情，多成员并行时改用成员 Tab 单卡切换；
 * - 待审批操作由输入框上方的审批确认条直接承接，此处仅同步保留状态提示与打断控制；
 * - 「打断」收进展开态并加二次确认防误触。
 */
function LiveFocusSilentStatusBadge({ startedAt }: { startedAt?: string }) {
  const nowMs = useLiveTickNow(Boolean(startedAt))
  const startMs = startedAt ? Date.parse(startedAt) : NaN
  const silentElapsed =
    Number.isFinite(startMs) && nowMs - startMs >= 60_000
      ? formatShortElapsedLabel(startedAt, nowMs)
      : ""
  if (silentElapsed) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-warning-foreground">
        <Spinner className="size-3" />
        <span>等待响应 · {silentElapsed}</span>
      </span>
    )
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-primary">
      <Spinner className="size-3" />
      <span>工作中</span>
    </span>
  )
}

// 只反转滚动容器的起点，内部步骤仍按时间正序，向上翻阅时不强制滚到底。
function LiveSteps({ activity }: { activity: BotGroupLiveActivity }) {
  const steps = activity.steps ?? []
  return (
    <div
      role="region"
      aria-label={translateText("执行细节")}
      tabIndex={0}
      className="flex max-h-[min(32dvh,18rem)] w-full min-w-0 flex-col-reverse overflow-y-auto overscroll-contain focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <Trace className="shrink-0">
        {steps.map((step, idx) => (
          <TraceLiveStepRow
            key={step.id || idx}
            cacheKey={`bg:${activity.botId}:${activity.sessionId || activity.startedAt || "live"}:${step.id || step.title}`}
            title={step.title}
            status={step.status}
            explicitTime={step.at || step.time || step.timestamp}
            fallbackIso={activity.updatedAt}
          />
        ))}
      </Trace>
    </div>
  )
}

const LIVE_STATUS_HOLD_MS = 300

function useStabilizedCapsuleStatus(
  key: string,
  text: string,
  streaming: boolean,
  immediate: boolean
): { text: string; streaming: boolean } {
  const [shown, setShown] = React.useState({ key, text, streaming })
  const [mountedAt] = React.useState(Date.now)
  const lastCommitRef = React.useRef(mountedAt)

  React.useEffect(() => {
    const keyChanged = shown.key !== key
    const unchanged = shown.text === text && shown.streaming === streaming
    if (keyChanged || immediate) {
      if (keyChanged || !unchanged) {
        lastCommitRef.current = Date.now()
        setShown({ key, text, streaming })
      }
      return
    }
    if (unchanged) return
    const waitMs = LIVE_STATUS_HOLD_MS - (Date.now() - lastCommitRef.current)
    if (waitMs <= 0) {
      lastCommitRef.current = Date.now()
      setShown({ key, text, streaming })
      return
    }
    const timer = window.setTimeout(() => {
      lastCommitRef.current = Date.now()
      setShown({ key, text, streaming })
    }, waitMs)
    return () => window.clearTimeout(timer)
  }, [key, text, streaming, immediate, shown.key, shown.text, shown.streaming])

  if (shown.key !== key || immediate) {
    return { text, streaming }
  }
  return { text: shown.text, streaming: shown.streaming }
}

export function BotGroupLiveWorkCards({
  activities,
  members,
  streamingTurnIds,
  expandedBotId,
  defaultExpanded = false,
  onSelectBot,
  onSideChatMember,
  onClearExpanded,
  onExpandedChange,
  onInterrupt,
  onInterruptBot,
}: {
  activities: BotGroupLiveActivity[]
  members: BotGroupMember[]
  /** 已在主消息流内联吐字的 turnId 集合；命中时底部胶囊退居轻量「正在回复…」态，消除双刷。 */
  streamingTurnIds?: ReadonlySet<string>
  nowMs?: number
  expandedBotId: string | null
  defaultExpanded?: boolean
  onSelectBot?: (botId: string) => void
  onSideChatMember?: (botId: string) => void
  onClearExpanded?: () => void
  onExpandedChange?: (expanded: boolean) => void
  onInterrupt: () => void
  onInterruptBot?: (botId: string) => void
}) {
  const [manualExpanded, setManualExpanded] = React.useState<boolean | null>(null)
  const [selectedBotId, setSelectedBotId] = React.useState<string | null>(null)
  const [confirmInterrupt, setConfirmInterrupt] = React.useState(false)
  const [confirmInterruptBotId, setConfirmInterruptBotId] = React.useState<string | null>(null)
  const toggleBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const [stickyFocusBotId, setStickyFocusBotId] = React.useState<string | null>(null)

  const orderedActivities = React.useMemo(
    () => sortLiveActivitiesStably(activities),
    [activities]
  )
  const waitingActivities = React.useMemo(
    () => orderedActivities.filter(isWaitingLiveActivity),
    [orderedActivities]
  )
  const waitingCount = waitingActivities.length
  const focusBotId = resolveStableFocusBotId(
    orderedActivities,
    selectedBotId,
    stickyFocusBotId
  )
  const focusActivity =
    orderedActivities.find((a) => a.botId === focusBotId) ?? orderedActivities[0] ?? null
  const focusIsWaiting = Boolean(focusActivity && isWaitingLiveActivity(focusActivity))
  const focusIsStreamingInFeed = Boolean(
    focusActivity &&
      !focusIsWaiting &&
      focusActivity.turnId &&
      streamingTurnIds?.has(focusActivity.turnId)
  )
  const rawLeadStep = focusActivity
    ? focusIsStreamingInFeed
      ? "正在回复…"
      : findLatestStepTitle(focusActivity.steps) ||
        focusActivity.label ||
        "正在协作处理…"
    : ""
  const statusKey = focusActivity ? `${focusActivity.botId}:${focusActivity.turnId ?? ""}` : ""
  const stableStatus = useStabilizedCapsuleStatus(
    statusKey,
    rawLeadStep,
    focusIsStreamingInFeed,
    focusIsWaiting
  )

  React.useEffect(() => {
    setStickyFocusBotId(focusActivity?.botId ?? null)
  }, [focusActivity?.botId])

  React.useEffect(() => {
    if (activities.length === 0) {
      setManualExpanded(null)
      setSelectedBotId(null)
      setConfirmInterrupt(false)
      setConfirmInterruptBotId(null)
    }
  }, [activities.length])

  React.useEffect(() => {
    setManualExpanded(null)
  }, [defaultExpanded])

  React.useEffect(() => {
    if (!expandedBotId) return
    setSelectedBotId(expandedBotId)
    setManualExpanded(true)
  }, [expandedBotId])

  React.useEffect(() => {
    if (!confirmInterrupt) return
    const timer = window.setTimeout(() => setConfirmInterrupt(false), 3000)
    return () => window.clearTimeout(timer)
  }, [confirmInterrupt])

  React.useEffect(() => {
    if (!confirmInterruptBotId) return
    const timer = window.setTimeout(() => setConfirmInterruptBotId(null), 3000)
    return () => window.clearTimeout(timer)
  }, [confirmInterruptBotId])

  const isPanelExpanded = activities.length > 0 && (manualExpanded ?? defaultExpanded)

  React.useEffect(() => {
    onExpandedChange?.(isPanelExpanded)
  }, [isPanelExpanded, onExpandedChange])

  React.useEffect(() => {
    if (!isPanelExpanded) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector('[data-slot="dialog-content"],[data-slot="popover-content"],[role="dialog"]')
      ) {
        return
      }
      setManualExpanded(false)
      setConfirmInterrupt(false)
      onClearExpanded?.()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isPanelExpanded, onClearExpanded])

  if (orderedActivities.length === 0 || !focusActivity) return null

  const memberById = new Map(members.map((m) => [m.botId, m]))
  const leadStep = stableStatus.text
  const leadStepCount = focusActivity.steps?.length ?? 0

  const namesSummary =
    orderedActivities.length === 1
      ? orderedActivities[0]!.botName
      : orderedActivities.length === 2
        ? `${orderedActivities[0]!.botName} · ${orderedActivities[1]!.botName}`
        : `${orderedActivities[0]!.botName} 等 ${orderedActivities.length} 位`

  function handleToggleCapsule() {
    const next = !isPanelExpanded
    setManualExpanded(next)
    if (!next) {
      setConfirmInterrupt(false)
      onClearExpanded?.()
    }
  }

  function handleInterruptClick() {
    if (!confirmInterrupt) {
      setConfirmInterrupt(true)
      return
    }
    setConfirmInterrupt(false)
    onInterrupt()
  }

  function handleInterruptSingleBotClick(botId: string) {
    if (!onInterruptBot) return
    if (confirmInterruptBotId !== botId) {
      setConfirmInterruptBotId(botId)
      return
    }
    setConfirmInterruptBotId(null)
    onInterruptBot(botId)
  }

  const focusMember = memberById.get(focusActivity.botId)
  const focusPending = focusActivity.pendingApproval
  const focusActivityTimestamp = focusActivity.updatedAt || focusActivity.startedAt

  return (
    <div className="relative z-20 mx-auto h-11 w-[calc(100%-40px)] max-w-[720px] shrink-0">
      <div
        data-testid="botgroup-live-floating-capsule"
        onKeyDown={(e) => {
          if (e.key === "Escape" && isPanelExpanded) {
            e.preventDefault()
            e.stopPropagation()
            setManualExpanded(false)
            setConfirmInterrupt(false)
            onClearExpanded?.()
            toggleBtnRef.current?.focus({ preventScroll: true })
          }
        }}
        className={cn(
          "rc-motion-capsule-panel absolute inset-x-0 bottom-2 z-30 flex w-full flex-col-reverse overflow-hidden border-0 shadow-[var(--shadow-floating)] transition-[background-color,box-shadow,border-radius] duration-[var(--rc-motion-standard)] ease-[var(--rc-ease-standard)] motion-reduce:transition-none",
          waitingCount > 0 ? "bg-[var(--warning-soft)]" : "bg-[var(--surface-l4)]",
          isPanelExpanded ? "rounded-[var(--radius-2xl)]" : "rounded-[var(--radius-xl)]"
        )}
      >
        {/* 顶层单行灵动协作胶囊（在 flex-col-reverse 中锚定底边，展开时零垂直位移） */}
        <div className="flex h-9 shrink-0 items-center justify-between gap-2.5 px-3.5">
          <button
            ref={toggleBtnRef}
            type="button"
            onClick={handleToggleCapsule}
            aria-expanded={isPanelExpanded}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
          >
            {/* 叠放活跃成员头像（单层圆角去双环） */}
            <div className="flex shrink-0 items-center -space-x-1.5">
              {orderedActivities.slice(0, 3).map((act) => {
                const m = memberById.get(act.botId)
                const isWait = isWaitingLiveActivity(act)
                return (
                  <BotAvatar
                    key={act.botId}
                    avatar={act.avatar ?? m?.avatar}
                    seed={act.botId}
                    size="xs"
                    preferStatic
                    className={cn(
                      "relative size-5 rounded-md",
                      waitingCount > 0
                        ? isWait
                          ? "shadow-[0_0_0_1.5px_var(--warning)]"
                          : "shadow-[0_0_0_1.5px_var(--warning-soft)]"
                        : "shadow-[0_0_0_1.5px_var(--surface-l4)]"
                    )}
                  />
                )
              })}
              {orderedActivities.length > 3 && (
                <span
                  className={cn(
                    "relative inline-flex size-5 items-center justify-center rounded-md bg-muted text-[10px] font-medium text-muted-foreground",
                    waitingCount > 0
                      ? "shadow-[0_0_0_1.5px_var(--warning-soft)]"
                      : "shadow-[0_0_0_1.5px_var(--surface-l4)]"
                  )}
                >
                  +{orderedActivities.length - 3}
                </span>
              )}
            </div>

            {waitingCount > 0 ? (
              <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs leading-5 font-medium text-warning-foreground">
                <ShieldAlertIcon className="size-3.5 shrink-0" />
                <span className="truncate">
                  敏感操作待你审批 · {waitingActivities.map((a) => a.botName).join(" · ")}
                </span>
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-2 text-xs leading-5">
                <span className="max-w-[44%] shrink-0 truncate font-medium text-foreground">{namesSummary}</span>
                <span aria-hidden="true" className="shrink-0 text-muted-meta">
                  ·
                </span>
                {stableStatus.streaming ? (
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {leadStep}
                  </span>
                ) : !focusIsWaiting && focusActivityTimestamp ? (
                  <LiveElapsedText
                    startedAt={focusActivityTimestamp}
                    running
                    format="short"
                    minThresholdMs={60_000}
                    formatLabel={(elapsed) => `等待模型响应（已静默 ${elapsed}）`}
                    fallback={leadStep}
                    className="rc-bg-shimmer min-w-0 flex-1 truncate"
                  />
                ) : (
                  <span className="rc-bg-shimmer min-w-0 flex-1 truncate">{leadStep}</span>
                )}
              </div>
            )}
          </button>

          <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
            {waitingCount === 0 && leadStepCount > 0 && (
              <span className="hidden h-5 min-w-[42px] shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--surface-well)] px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums sm:inline-flex">
                {leadStepCount} 步
              </span>
            )}
            <LiveElapsedText
              startedAt={focusActivity.startedAt}
              running
              format="clock"
              className="min-w-[42px] shrink-0 text-right font-mono text-[11px] leading-none text-muted-foreground tabular-nums whitespace-nowrap"
            />

            {isPanelExpanded && (
              <span className="mr-1.5 inline-flex shrink-0 items-center">
                <Button
                  type="button"
                  size="icon-xs"
                  data-testid="botgroup-interrupt-all-button"
                  data-confirming={confirmInterrupt || undefined}
                  variant={confirmInterrupt ? "danger" : "ghost"}
                  onClick={handleInterruptClick}
                  aria-label={
                    confirmInterrupt
                      ? "再次点击确认终止全部进行中协作"
                      : orderedActivities.length > 1
                        ? "全部打断"
                        : "打断"
                  }
                  title={
                    confirmInterrupt
                      ? "再次点击确认终止全部进行中协作"
                      : orderedActivities.length > 1
                        ? "强制终止全部进行中成员（再次点击确认）"
                        : "强制终止当前成员（再次点击确认）"
                  }
                  className={cn(
                    "size-6 shrink-0 rounded-full border-0 transition-[background-color,color,opacity,transform] duration-[var(--rc-motion-micro)] active:scale-[0.94] motion-reduce:transition-none pointer-coarse:min-h-[34px] pointer-coarse:min-w-[34px]",
                    confirmInterrupt
                      ? "bg-[var(--danger-solid)] text-[var(--danger-solid-fg)] shadow-xs hover:opacity-92 focus-visible:ring-2 focus-visible:ring-destructive/50"
                      : "bg-transparent text-destructive/75 hover:bg-destructive-soft hover:text-destructive-foreground focus-visible:ring-2 focus-visible:ring-destructive/35"
                  )}
                >
                  {orderedActivities.length > 1 ? (
                    <CircleStopIcon className={cn("size-3.5", confirmInterrupt && "animate-pulse motion-reduce:animate-none")} />
                  ) : (
                    <SquareIcon className={cn("size-2.5 fill-current", confirmInterrupt && "animate-pulse motion-reduce:animate-none")} />
                  )}
                </Button>
              </span>
            )}

            <button
              type="button"
              onClick={handleToggleCapsule}
              className="inline-flex w-[44px] shrink-0 cursor-pointer items-center justify-end gap-0.5 text-[11.5px] font-medium leading-none text-primary hover:underline"
            >
              <span>{isPanelExpanded ? "收起" : "详情"}</span>
              {isPanelExpanded ? (
                <ChevronDownIcon className="size-3" />
              ) : (
                <ChevronUpIcon className="size-3" />
              )}
            </button>
          </div>
        </div>

        {/* 展开态：悬浮向上平滑展开 + 42dvh 封顶内滚，不推挤对话流 */}
        <div className="rc-bg-collapse" data-open={isPanelExpanded ? "true" : "false"}>
          <div className="rc-bg-collapse-inner" inert={!isPanelExpanded}>
            <div
              className={cn(
                "mx-1 mt-1 flex max-h-[42dvh] min-w-0 flex-col overflow-hidden rounded-[var(--radius-xl)] bg-[var(--surface-l2)] transition-[opacity,transform] motion-reduce:transition-none",
                isPanelExpanded
                  ? "translate-y-0 opacity-100 duration-[var(--rc-motion-standard)] ease-[var(--rc-ease-out)]"
                  : "translate-y-1.5 opacity-0 duration-[var(--rc-motion-fast)] ease-[var(--rc-ease-exit)]"
              )}
            >
              {orderedActivities.length > 1 && (
                <div
                  data-testid="botgroup-live-agent-tabs"
                  className="flex max-h-[96px] shrink-0 flex-wrap items-center gap-1.5 overflow-y-auto bg-foreground/[0.025] px-3 py-2 dark:bg-white/[0.03]"
                >
                  {orderedActivities.map((act) => {
                    const m = memberById.get(act.botId)
                    const isActiveTab = act.botId === focusActivity.botId
                    const isWait =
                      act.status === "waiting_approval" ||
                      act.status === "waiting_input" ||
                      act.pendingInput?.status === "pending"
                    return (
                      <button
                        key={`${act.botId}-${act.sessionId || ""}`}
                        type="button"
                        onClick={() => {
                          setSelectedBotId(act.botId)
                          onSelectBot?.(act.botId)
                        }}
                        className={cn(
                          "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition-colors",
                          isActiveTab
                            ? isWait
                              ? "border-warning-border bg-warning-soft font-medium text-warning-foreground"
                              : "border-primary/40 bg-primary/8 font-medium text-foreground"
                            : "border-transparent bg-muted/45 text-muted-foreground hover:bg-muted/80 hover:text-foreground"
                        )}
                      >
                        <BotAvatar
                          avatar={act.avatar ?? m?.avatar}
                          seed={act.botId}
                          size="xs"
                          preferStatic
                          className="size-4 rounded-sm"
                        />
                        <span>{act.botName}</span>
                        {isWait ? (
                          <ShieldAlertIcon className="size-3 text-warning-foreground" />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="size-1.5 animate-pulse rounded-full bg-primary/75"
                          />
                        )}
                      </button>
                    )
                  })}
                </div>
              )}

              {/* 单卡焦点详情（独立内滚区，绝不挤压或滚走顶部多智能体切换条） */}
              <div
                className={cn(
                  "flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-3 pt-2.5 pb-3",
                  focusIsWaiting && "mx-2 my-2 rounded-lg bg-warning-soft/45 px-2.5 py-2"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <BotAvatar
                      avatar={focusActivity.avatar ?? focusMember?.avatar}
                      seed={focusActivity.botId}
                      size="xs"
                      preferStatic
                      className="size-5 rounded-md"
                    />
                    <span className="truncate text-xs font-semibold text-foreground">
                      {focusActivity.botName}
                    </span>
                    {(focusActivity.model || focusMember?.model || focusMember?.provider) && (() => {
                      const focusModel = focusActivity.model || focusMember?.model
                      const focusEffort = formatReasoningEffortLabel(focusMember?.reasoningEffort)
                      return (
                        <span className="inline-flex min-w-0 items-center gap-1 truncate text-[11px] text-muted-foreground/80">
                          <ModelBrandIcon
                            provider={focusMember?.provider}
                            modelId={focusModel}
                            size={12}
                          />
                          <span data-i18n-ignore="true" className="truncate font-mono">
                            {focusModel || focusMember?.provider}
                            {focusEffort ? ` · ${focusEffort}` : ""}
                          </span>
                        </span>
                      )
                    })()}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {focusIsWaiting ? (
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-warning-foreground">
                        <ShieldAlertIcon className="size-3" />
                        <span>待你审批</span>
                      </span>
                    ) : (
                      <LiveFocusSilentStatusBadge startedAt={focusActivityTimestamp} />
                    )}
                    {onSideChatMember && (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`向 ${focusActivity.botName} 发起旁聊`}
                        title={`向 ${focusActivity.botName} 发起旁聊（不打断）`}
                        onClick={() => onSideChatMember(focusActivity.botId)}
                        className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
                      >
                        <MessageCircleDashedIcon className="size-3.5" />
                      </Button>
                    )}
                    {onInterruptBot && activities.length > 1 && (
                      <Button
                        type="button"
                        size="icon-xs"
                        data-testid="botgroup-interrupt-member-button"
                        data-confirming={confirmInterruptBotId === focusActivity.botId || undefined}
                        variant={
                          confirmInterruptBotId === focusActivity.botId ? "danger" : "ghost"
                        }
                        onClick={() => handleInterruptSingleBotClick(focusActivity.botId)}
                        aria-label={
                          confirmInterruptBotId === focusActivity.botId
                            ? `再次点击确认打断 ${focusActivity.botName}`
                            : `打断 ${focusActivity.botName}`
                        }
                        title={
                          confirmInterruptBotId === focusActivity.botId
                            ? `再次点击确认打断 ${focusActivity.botName}`
                            : `仅打断 ${focusActivity.botName}（不影响其他进行中的成员）`
                        }
                        className={cn(
                          "size-6 shrink-0 rounded-full border-0 transition-[background-color,color,opacity,transform] duration-[var(--rc-motion-micro)] active:scale-[0.94] motion-reduce:transition-none pointer-coarse:min-h-[34px] pointer-coarse:min-w-[34px]",
                          confirmInterruptBotId === focusActivity.botId
                            ? "bg-[var(--danger-solid)] text-[var(--danger-solid-fg)] shadow-xs hover:opacity-92 focus-visible:ring-2 focus-visible:ring-destructive/50"
                            : "bg-transparent text-destructive/75 hover:bg-destructive-soft hover:text-destructive-foreground focus-visible:ring-2 focus-visible:ring-destructive/35"
                        )}
                      >
                        <SquareIcon
                          className={cn(
                            "size-2.5 fill-current",
                            confirmInterruptBotId === focusActivity.botId &&
                              "animate-pulse motion-reduce:animate-none"
                          )}
                        />
                      </Button>
                    )}
                  </div>
                </div>

                {focusIsWaiting ? (
                  <div className="flex flex-col gap-1.5">
                    <p className="text-xs font-medium text-warning-foreground">
                      {focusPending?.reason || "该成员请求执行敏感操作，请在下方输入区上方的审批条中确认后继续。"}
                    </p>
                    <pre
                      data-i18n-ignore="true"
                      className="max-h-24 overflow-auto rounded-lg bg-muted/65 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-foreground"
                    >
                      {focusPending?.summary || focusActivity.label || translateText("待审批操作")}
                    </pre>
                  </div>
                ) : (() => {
                  const focusPlan =
                    focusActivity.plan && focusActivity.plan.steps.length > 0
                      ? focusActivity.plan
                      : undefined
                  const focusPlanSummary = focusPlan ? summarizePlanSnapshot(focusPlan) : null
                  return (
                    <div className="flex flex-col gap-2">
                      {focusPlan && focusPlanSummary && (
                        <div className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                              <ListChecksIcon
                                className={cn(
                                  "size-3.5 shrink-0",
                                  focusPlanSummary.allDone ? "text-success" : "text-[var(--brand-dot)]"
                                )}
                              />
                              <span>任务清单</span>
                            </span>
                            <span className="text-[11px] tabular-nums text-muted-foreground">
                              {focusPlanSummary.doneCount} / {focusPlanSummary.totalCount}
                            </span>
                          </div>
                          <Progress
                            value={focusPlanSummary.percent}
                            size="sm"
                            variant={focusPlanSummary.allDone ? "success" : "info"}
                          />
                          <details key={focusActivity.botId}>
                            <summary className="cursor-pointer text-xs">查看任务清单</summary>
                            <PlanStepsList plan={focusPlan} mode="live" listClassName="max-h-[16dvh]" />
                          </details>
                        </div>
                      )}
                      <div className="flex min-w-0 flex-col gap-2 text-xs">
                        {focusPlanSummary && (
                          <span className="text-[11px] font-medium text-muted-foreground">
                            执行细节
                          </span>
                        )}
                        {focusActivity.steps && focusActivity.steps.length > 0 && (
                          <LiveSteps
                            key={`${focusActivity.botId}:${focusActivity.startedAt}`}
                            activity={focusActivity}
                          />
                        )}
                        {!focusIsStreamingInFeed && focusActivity.reasoning && (
                          <p className="max-h-[12dvh] overflow-y-auto pt-1.5 whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground">
                            {focusActivity.reasoning}
                          </p>
                        )}
                      </div>
                    </div>
                  )
                })()}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 群聊发送→路由/唤醒阶段的底部单行过渡胶囊（与 BotGroupLiveWorkCards 共用槽位），
 * 并在超过 13 秒仍未收到实时状态时自动止转，给出可手动刷新的兜底提示。
 */
export function BotGroupDispatchStatusCapsule({
  label,
  spinning,
  timedOut = false,
  onRefresh,
}: {
  label: string
  spinning: boolean
  timedOut?: boolean
  onRefresh?: () => void
}) {
  return (
    <div
      data-testid="botgroup-dispatch-capsule"
      className="relative z-20 mx-auto h-11 w-[calc(100%-40px)] max-w-[720px] shrink-0"
    >
      <div
        className={cn(
          "absolute inset-x-0 bottom-2 flex h-9 w-full items-center justify-between gap-2.5 rounded-[var(--radius-xl)] border-0 px-3.5 shadow-[var(--shadow-floating)] transition-[background-color,box-shadow] duration-[var(--rc-motion-fast)] ease-[var(--rc-ease-out)] motion-reduce:transition-none",
          timedOut ? "bg-[var(--warning-soft)]" : "bg-[var(--surface-l4)]"
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 text-xs">
          {spinning ? (
            <Spinner data-testid="botgroup-dispatch-spinner" className="size-3.5 shrink-0 text-primary" />
          ) : (
            <CheckCircle2Icon
              className={cn(
                "size-3.5 shrink-0",
                timedOut ? "text-warning-foreground" : "text-primary"
              )}
            />
          )}
          <span
            className={cn(
              "min-w-0 flex-1 truncate font-medium",
              timedOut ? "text-foreground" : "text-muted-foreground"
            )}
          >
            {label}
          </span>
        </div>
        {timedOut && onRefresh && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-6 shrink-0 gap-1 px-2 text-[11px] font-medium text-primary hover:text-primary"
            onClick={onRefresh}
          >
            <RefreshCwIcon className="size-3" />
            刷新
          </Button>
        )}
      </div>
    </div>
  )
}

export interface BotGroupPendingOutboundItem {
  localId: string
  content: string
  attachmentNames: string[]
  uploadingAttachments: boolean
  failed: boolean
  errorMessage?: string
}

/** Console 群聊乐观发送消息卡片：点击发送 0ms 上屏，支持上传中/发送中与失败原地重试/放回编辑。 */
export function BotGroupPendingUserMessageRow({
  item,
  members,
  sending,
  onRetry,
  onEditToDraft,
  onDismiss,
}: {
  item: BotGroupPendingOutboundItem
  members: BotGroupMember[]
  sending: boolean
  onRetry: (localId: string) => void
  onEditToDraft: (localId: string) => void
  onDismiss: (localId: string) => void
}) {
  const { displayName: accountDisplayName } = useAccountProfile()
  return (
    <MessageScrollerItem messageId={`pending-${item.localId}`}>
      <div data-testid={`botgroup-pending-msg-${item.localId}`} className="rounded-2xl">
        <Message align="end">
          <MessageAvatar className="self-start rounded-lg bg-transparent">
            <AccountUserAvatar size="md" title={accountDisplayName} />
          </MessageAvatar>
          <MessageContent className="gap-1.5">
            <MessageHeader className="flex-wrap gap-x-2 gap-y-0.5 px-0">
              <span className="font-medium text-foreground">{accountDisplayName}</span>
              <span className="text-[11px] text-muted-foreground">刚刚</span>
            </MessageHeader>
            {item.content.trim().length > 0 && (
              <Bubble
                variant={item.failed ? "destructive" : "secondary"}
                align="end"
              >
                <BubbleContent>
                  <BotGroupUserMessageContent content={item.content} members={members} />
                </BubbleContent>
              </Bubble>
            )}
            {item.attachmentNames.length > 0 && (
              <div className="flex flex-wrap justify-end gap-1.5">
                {item.attachmentNames.map((name, idx) => (
                  <span
                    key={`${name}-${idx}`}
                    className="inline-flex max-w-[200px] items-center gap-1 rounded-md border border-border/70 bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground"
                  >
                    <PaperclipIcon className="size-3 shrink-0" />
                    <span className="truncate">{name}</span>
                  </span>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5 text-[11px]">
              {!item.failed ? (
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <Spinner className="size-3 text-primary" />
                  <span>{item.uploadingAttachments ? "正在上传附件…" : "发送中…"}</span>
                </span>
              ) : (
                <>
                  <span className="font-medium text-destructive">
                    发送失败{item.errorMessage ? ` · ${item.errorMessage}` : ""}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="h-6 px-2 text-[11px] font-medium text-primary"
                    disabled={sending}
                    onClick={() => onRetry(item.localId)}
                  >
                    重试
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="h-6 px-2 text-[11px] text-muted-foreground"
                    disabled={sending}
                    onClick={() => onEditToDraft(item.localId)}
                  >
                    编辑
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="size-6 p-0 text-muted-foreground"
                    disabled={sending}
                    aria-label="移除发送失败消息"
                    onClick={() => onDismiss(item.localId)}
                  >
                    <XIcon className="size-3" />
                  </Button>
                </>
              )}
            </div>
          </MessageContent>
        </Message>
      </div>
    </MessageScrollerItem>
  )
}
