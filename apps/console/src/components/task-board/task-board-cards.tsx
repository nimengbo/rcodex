import * as React from "react"
import { CallbackActions } from "@/components/botgroup-callback-dialog"
import {
  PlayIcon,
  ActivityIcon,
  ArchiveXIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  GitMergeIcon,
} from "lucide-react"

import { BotAvatar } from "@/components/bot-avatar"
import { useI18n } from "@/lib/i18n"
import "./task-board.css"
import type { ResumeState } from "./use-task-resume"
import { Spinner } from "@/components/ui/spinner"
import { type BotGroupBoardTask } from "@/lib/gateway-api"
import {
  TASK_BOARD_MAX_COLLAPSED_PARTICIPANTS,
  boardProgress,
  buildTaskProgressSegments,
  formatTaskBoardStepDuration,
  formatTaskBoardRelativeTime,
  getAttentionReasonLabel,
  getTaskLastExecutedAt,
  resolveTaskPrimaryJump,
  summarizeTaskParticipants,
  type TaskBoardParticipant,
} from "@/lib/task-board-model"
import { cn } from "@/lib/utils"

function ParticipantAvatar({
  participant,
  sizePx,
}: {
  participant: TaskBoardParticipant
  sizePx: 22 | 30
}) {
  const isActive = participant.state === "running"
  return (
    <span
      className="tb-participant-avatar-wrap"
      data-active={isActive ? "true" : undefined}
    >
      <BotAvatar
        title={participant.name}
        avatar={participant.avatar}
        seed={participant.botId || participant.name}
        size={sizePx === 22 ? "sm" : "md"}
        preferStatic
        className={cn(
          "rounded-full",
          sizePx === 22 ? "size-[22px]" : "size-[30px]"
        )}
      />
      {isActive && (
        <span aria-hidden="true" className="tb-participant-live-dot" />
      )}
    </span>
  )
}

/** Trail UI 多人协作任务短卡（全局看板与单群轻抽屉共用：主区看进度详情，底部支持卡内原地展开全员分工）。 */
export function TaskBoardMiniCard({
  task,
  hideGroupBadge = false,
  lowPowerFlow = false,
  selected = false,
  busy = false,
  resume,
  canManualSettle = false,
  onSelect,
  onQuickMarkDone,
  onQuickSettle,
  onJumpToMessage,
}: {
  task: BotGroupBoardTask
  hideGroupBadge?: boolean
  lowPowerFlow?: boolean
  selected?: boolean
  busy?: boolean
  resume?: ResumeState
  canManualSettle?: boolean
  onSelect: (anchorEl: HTMLElement, task: BotGroupBoardTask) => void
  onQuickMarkDone?: (task: BotGroupBoardTask) => void
  onQuickSettle?: (task: BotGroupBoardTask) => void
  onJumpToMessage?: (groupId: string, seq: number, fallbackSeq?: number) => void
}) {
  const isAttention = task.effectiveStatus === "attention"
  const isRunning = task.effectiveStatus === "running"
  const isDone = task.effectiveStatus === "done"
  const isErr = task.attentionReason === "error_interrupted"
  const relTime = formatTaskBoardRelativeTime(getTaskLastExecutedAt(task))

  const { t } = useI18n()
  const { done, total, duration, running } = boardProgress(task)
  const segments = React.useMemo(() => buildTaskProgressSegments(task), [task])
  const participants = React.useMemo(
    () => summarizeTaskParticipants(task),
    [task]
  )
  const lastRunningSegIdx = React.useMemo(() => {
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      if (segments[i] === "running") return i
    }
    return -1
  }, [segments])

  const track = isRunning
    ? "running"
    : isAttention && task.attentionReason !== "unclaimed"
      ? isErr
        ? "error"
        : "waiting"
      : undefined
  const detail = running?.summary || task.summary
  const metaTime = formatTaskBoardStepDuration(duration) || relTime

  const [participantsExpanded, setParticipantsExpanded] = React.useState(false)
  const cardRef = React.useRef<HTMLDivElement>(null)
  const toggleBtnRef = React.useRef<HTMLButtonElement>(null)
  const timelineRef = React.useRef<HTMLDivElement>(null)
  const fill = React.useRef<HTMLSpanElement>(null)

  React.useEffect(() => {
    const el = fill.current
    if (!el || !isRunning || lowPowerFlow || typeof el.animate !== "function")
      return
    const media = window.matchMedia("(prefers-reduced-motion: reduce)")
    let motion: Animation | undefined
    function sync() {
      motion?.cancel()
      if (!media.matches)
        motion = el?.animate(
          segments.length === 0
            ? { transform: ["translateX(0)", "translateX(194%)"] }
            : { opacity: [0.5, 1] },
          {
            duration: 1200,
            iterations: Infinity,
            direction: "alternate",
            easing: "ease-in-out",
          }
        )
    }
    sync()
    media.addEventListener("change", sync)
    return () => {
      motion?.cancel()
      media.removeEventListener("change", sync)
    }
  }, [isRunning, lowPowerFlow, segments.length, lastRunningSegIdx])

  const handleToggleParticipants = () => {
    setParticipantsExpanded((prev) => {
      const next = !prev
      if (next) {
        requestAnimationFrame(() => {
          const reduced = window.matchMedia(
            "(prefers-reduced-motion: reduce)"
          ).matches
          timelineRef.current?.scrollIntoView({
            block: "nearest",
            behavior: reduced ? "auto" : "smooth",
          })
        })
      }
      return next
    })
  }

  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && participantsExpanded) {
      e.preventDefault()
      e.stopPropagation()
      setParticipantsExpanded(false)
      toggleBtnRef.current?.focus()
    }
  }

  const visibleCollapsed = participants.slice(
    0,
    TASK_BOARD_MAX_COLLAPSED_PARTICIPANTS
  )
  const overflowCount = Math.max(
    0,
    participants.length - visibleCollapsed.length
  )
  const activeParticipant = participants.find((p) => p.state === "running")
  const toggleAriaLabel = participantsExpanded
    ? `${t("收起分工")} · ${participants.length} ${t("人参与")}`
    : `${t("展开分工")} · ${participants.length} ${t("人参与")}${activeParticipant ? ` · ${activeParticipant.shortRole} ${t("执行中")}` : ""}`

  return (
    <div
      ref={cardRef}
      data-status={track}
      data-landed={isRunning && resume?.pulse.has(task.id)}
      onKeyDown={handleCardKeyDown}
      className={cn(
        "tb-card group/card relative flex flex-col",
        participants.length > 0 ? "pb-2" : "pb-3",
        selected &&
          "shadow-sm ring-[1.5px] ring-foreground/22 dark:ring-foreground/28",
        busy && "pointer-events-none opacity-65"
      )}
    >
      <button
        type="button"
        disabled={busy}
        onClick={(e) => onSelect(cardRef.current ?? e.currentTarget, task)}
        className="group/main flex w-full min-w-0 flex-col gap-2 text-left"
      >
        <span className="flex w-full min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="shrink-0 font-mono font-medium tabular-nums">
            #{task.rootSeq}
          </span>
          {metaTime && (
            <>
              <span aria-hidden="true" className="opacity-45">
                ·
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 font-mono tabular-nums">
                <ClockIcon className="size-3 shrink-0 opacity-75" />
                {metaTime}
              </span>
            </>
          )}
          {task.mergeGroupId && (
            <GitMergeIcon
              aria-label={t("已合并")}
              className="size-3 shrink-0 opacity-80"
            />
          )}
          {total > 0 && (
            <span
              className={cn(
                "ml-auto inline-flex shrink-0 items-center gap-1 font-mono font-medium tabular-nums",
                isDone ? "text-success-foreground" : "text-muted-foreground"
              )}
            >
              {isDone && <CheckIcon className="size-3 shrink-0" />}
              {done}/{total} {t("步")}
            </span>
          )}
        </span>

        {!hideGroupBadge && (
          <span
            data-i18n-ignore="true"
            className="tb-group truncate text-xs font-medium text-muted-foreground"
          >
            {task.groupName}
          </span>
        )}

        <strong
          data-i18n-ignore="true"
          className="line-clamp-2 text-[14px] leading-[1.45] font-semibold tracking-[-0.01em] text-foreground group-hover/main:underline group-hover/main:decoration-foreground/25 group-hover/main:underline-offset-2"
        >
          {task.title}
        </strong>
      </button>
      <div className="flex w-full min-w-0 flex-col gap-2">
        {(task.canResume === true ||
          detail ||
          (isAttention && task.attentionReason !== "unclaimed") ||
          isRunning) && (
          <span
            className="mt-2 flex w-full min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 text-[12px] leading-[1.45]"
            data-tone={track}
          >
            <button
              type="button"
              disabled={busy}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              onClick={(e) =>
                onSelect(cardRef.current ?? e.currentTarget, task)
              }
            >
              {isRunning && <ActivityIcon className="size-3.5 shrink-0" />}
              <span className="truncate">
                {isAttention && task.attentionReason !== "unclaimed"
                  ? t(getAttentionReasonLabel(task.attentionReason))
                  : detail || t("进行中")}
              </span>
            </button>
            <ResumeButton
              task={task}
              resume={resume}
              busy={busy}
              jump={onJumpToMessage}
            />
          </span>
        )}

        {track && (
          <span
            className="tb-track"
            data-tone={track}
            data-segmented={segments.length > 0 ? "true" : undefined}
          >
            {segments.length > 0 ? (
              segments.map((seg, idx) => (
                <span
                  key={idx}
                  data-seg={seg}
                  ref={
                    isRunning && idx === lastRunningSegIdx ? fill : undefined
                  }
                />
              ))
            ) : (
              <span
                ref={fill}
                style={{ width: isRunning ? "34%" : "100%" }}
                data-indefinite={isRunning}
              />
            )}
          </span>
        )}
      </div>

      {task.dispatchedFrom && (
        <div className="mt-2">
          <CallbackActions task={task} />
        </div>
      )}

      {participants.length > 0 && (
        <div className="mt-2 rounded-[var(--radius-lg)] bg-foreground/[0.035] px-2 py-1 dark:bg-white/[0.04]">
          <button
            ref={toggleBtnRef}
            type="button"
            disabled={busy}
            aria-expanded={participantsExpanded}
            aria-label={toggleAriaLabel}
            onClick={handleToggleParticipants}
            className="flex min-h-[34px] w-full items-center gap-2 rounded-[calc(var(--radius-lg)-2px)] px-1 py-1 text-left transition-colors duration-150 hover:bg-foreground/[0.045] active:scale-[0.985] pointer-coarse:min-h-[44px]"
          >
            {participantsExpanded ? (
              <span className="flex-1 text-[12px] font-medium text-muted-foreground tabular-nums">
                {participants.length} {t("人参与")}
              </span>
            ) : (
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5">
                {visibleCollapsed.map((participant) => {
                  const active = participant.state === "running"
                  return (
                    <span
                      key={participant.key}
                      className="inline-flex min-w-0 items-center gap-1.5"
                    >
                      <ParticipantAvatar
                        participant={participant}
                        sizePx={22}
                      />
                      <span
                        data-i18n-ignore="true"
                        data-tone={active ? "running" : undefined}
                        className={cn(
                          "max-w-[72px] truncate text-[12px] leading-none",
                          active
                            ? "font-semibold"
                            : "font-medium text-foreground/80"
                        )}
                      >
                        {participant.shortRole}
                      </span>
                    </span>
                  )
                })}
                {overflowCount > 0 && (
                  <span className="inline-flex h-[20px] items-center rounded-full bg-foreground/[0.06] px-1.5 font-mono text-[11px] font-medium text-muted-foreground tabular-nums">
                    +{overflowCount}
                  </span>
                )}
              </span>
            )}
            <ChevronDownIcon
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                participantsExpanded && "rotate-180"
              )}
            />
          </button>

          {participantsExpanded && (
            <div ref={timelineRef} className="flex flex-col pt-1.5 pb-1">
              {participants.map((participant, idx) => {
                const isLast = idx === participants.length - 1
                const pRunning = participant.state === "running"
                const pWaiting = participant.state === "waiting"
                const pError = participant.state === "error"
                const pDone = participant.state === "done"
                const showSubName =
                  participant.name && participant.name !== participant.shortRole
                return (
                  <div
                    key={participant.key}
                    className={cn("flex gap-2.5", !isLast && "pb-3")}
                  >
                    <div className="flex w-[30px] shrink-0 flex-col items-center">
                      <ParticipantAvatar
                        participant={participant}
                        sizePx={30}
                      />
                      {!isLast && (
                        <span aria-hidden="true" className="tb-timeline-line" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 pt-0.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-baseline gap-1.5">
                          <span
                            data-i18n-ignore="true"
                            className="shrink-0 text-[12.5px] leading-snug font-semibold text-foreground"
                          >
                            {participant.shortRole}
                          </span>
                          {showSubName && (
                            <span
                              data-i18n-ignore="true"
                              title={participant.name}
                              className="truncate text-xs leading-snug text-muted-foreground"
                            >
                              {participant.name}
                            </span>
                          )}
                        </div>
                        <span
                          data-tone={
                            pRunning
                              ? "running"
                              : pWaiting
                                ? "waiting"
                                : pError
                                  ? "error"
                                  : undefined
                          }
                          className={cn(
                            "inline-flex shrink-0 items-center gap-1 font-mono text-xs leading-snug font-medium tabular-nums",
                            pDone
                              ? "text-success-foreground"
                              : !pRunning && !pWaiting && !pError
                                ? "text-muted-foreground"
                                : ""
                          )}
                        >
                          {pRunning ? (
                            <>
                              <ActivityIcon className="size-3 shrink-0" />
                              {t("执行中")}
                            </>
                          ) : pWaiting ? (
                            t("待拍板")
                          ) : pError ? (
                            t("已中断")
                          ) : pDone && participant.stepCount > 0 ? (
                            <>
                              <CheckIcon className="size-3 shrink-0" />
                              {participant.stepCount} {t("步")}
                            </>
                          ) : participant.stepCount > 0 ? (
                            `${participant.stepCount} ${t("步")}`
                          ) : null}
                        </span>
                      </div>
                      {participant.summary && (
                        <p
                          data-i18n-ignore="true"
                          data-tone={pRunning ? "running" : undefined}
                          className={cn(
                            "mt-0.5 line-clamp-2 text-[12px] leading-[1.55]",
                            !pRunning && "text-muted-foreground"
                          )}
                        >
                          {participant.summary}
                        </p>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      <BoardActions
        {...{
          task,
          busy: busy || resume?.busy.has(task.id),
          canManualSettle,
          onQuickMarkDone,
          onQuickSettle,
          onJumpToMessage,
        }}
      />
    </div>
  )
}

export function ResumeButton({
  task,
  resume,
  busy,
  jump,
  detail = false,
}: {
  task: BotGroupBoardTask
  resume?: ResumeState
  busy?: boolean
  jump?: React.ComponentProps<typeof TaskBoardMiniCard>["onJumpToMessage"]
  detail?: boolean
}) {
  if (task.canResume !== true || !resume) return null
  const pending = resume.busy.has(task.id)
  return (
    <button
      type="button"
      className={cn("tb-resume", detail && "tb-resume-primary")}
      disabled={busy || pending}
      aria-busy={pending}
      aria-label={`继续任务：${task.title}`}
      title={
        task.resumeStrategy === "retry_synthesis" ? "仅重试汇总" : "继续任务"
      }
      onClick={(e) => {
        e.stopPropagation()
        void resume.run(task, jump, detail)
      }}
    >
      {pending ? (
        <Spinner className="size-3" />
      ) : (
        <PlayIcon className="size-3" />
      )}
      {pending ? "继续中…" : "继续"}
    </button>
  )
}

export function BoardActions({
  resume,
  task,
  busy,
  canManualSettle,
  onQuickMarkDone,
  onQuickSettle,
  onJumpToMessage,
}: Omit<React.ComponentProps<typeof TaskBoardMiniCard>, "onSelect">) {
  const { t } = useI18n()
  const isDone = task.effectiveStatus === "done"
  const jump = resolveTaskPrimaryJump(task)
  const jumpLabel = t(jump.kind === "latest" ? "跳至最新进度" : "跳至原需求")
  return (
    <>
      <ResumeButton
        task={task}
        resume={resume}
        busy={busy}
        jump={onJumpToMessage}
      />
      <div
        data-landed={resume?.pulse.has(task.id)}
        className="tb-actions flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/card:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100"
      >
        {resume?.busy.has(task.id) ? null : busy ? (
          <Spinner className="size-3.5 text-muted-foreground" />
        ) : (
          <>
            {canManualSettle && onQuickSettle && (
              <button
                type="button"
                aria-label="核对并结案"
                title="核对并结案（同步台账）"
                onClick={(e) => {
                  e.stopPropagation()
                  onQuickSettle(task)
                }}
                className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <ArchiveXIcon className="size-3.5" />
              </button>
            )}
            {!isDone && !canManualSettle && onQuickMarkDone && (
              <button
                type="button"
                aria-label="仅标记看板完成"
                title="仅标记看板完成（不影响后台台账与未决审批）"
                onClick={(e) => {
                  e.stopPropagation()
                  onQuickMarkDone(task)
                }}
                className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-success-soft hover:text-success-foreground"
              >
                <CheckIcon className="size-3.5" />
              </button>
            )}
            {onJumpToMessage && (
              <button
                type="button"
                aria-label={jumpLabel}
                title={jumpLabel}
                onClick={(e) => {
                  e.stopPropagation()
                  onJumpToMessage(task.groupId, jump.seq, jump.fallbackSeq)
                }}
                className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <ArrowUpRightIcon className="size-3.5" />
              </button>
            )}
          </>
        )}
      </div>
    </>
  )
}
