import * as React from "react"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  SparklesIcon,
} from "lucide-react"
import type { SideChatTurnView } from "@/lib/side-chat-types"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

function formatElapsedSec(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000))
  return `${sec}s`
}

export interface SideChatThinkingBlockProps {
  turn: SideChatTurnView
}

/**
 * 旁聊 v2.0 思考态实时可见块（四阶段状态机）：
 * 1. starting（无思考/无正文）：呼吸点 + 正在连接模型…（>3s 浮现等宽耗时）
 * 2. phase === "thinking" 且有 reasoning_delta：默认展开柔底实时思考卡（140px 内滚 + 顶缘渐隐，上翻暂停自动滚底）
 * 3. phase === "answering" / 终态且有 reasoningText：自动平滑折叠为单行摘要胶囊（.rc-bg-collapse，尊重用户手动展/折态）
 * 4. 无思考流模型等待首字：绝不伪造思考文本，仅单行呼吸点 + 耗时（>30s 柔和切换文案）
 */
export function SideChatThinkingBlock({ turn }: SideChatThinkingBlockProps) {
  const { t } = useI18n()
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const autoScrollRef = React.useRef(true)

  const hasReasoning = Boolean(turn.reasoningText && turn.reasoningText.length > 0)
  const isStarting = turn.status === "starting"
  const isRunning = turn.status === "running"
  const isActiveWait = isStarting || isRunning
  const isThinkingPhase =
    isActiveWait && hasReasoning && turn.phase !== "answering" && !turn.text
  const isWaitingNoReasoning = isActiveWait && !hasReasoning && !turn.text

  // 记录用户是否手动切换过展开/折叠态（一旦手动切换，尊重用户选择不被自动折叠覆盖）。
  const [userExpandedOverride, setUserExpandedOverride] = React.useState<boolean | null>(null)
  const expanded =
    userExpandedOverride !== null ? userExpandedOverride : isThinkingPhase

  // 从展开态自动/手动折叠时保留 200ms 让 .rc-bg-collapse 完成高度收敛动画后再切换单行胶囊。
  const [settledPill, setSettledPill] = React.useState(() => !expanded && !isThinkingPhase)
  React.useEffect(() => {
    if (expanded || isThinkingPhase) {
      setSettledPill(false)
      return
    }
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    if (reduced) {
      setSettledPill(true)
      return
    }
    const timer = window.setTimeout(() => setSettledPill(true), 200)
    return () => window.clearTimeout(timer)
  }, [expanded, isThinkingPhase])

  // 实时耗时计时器：仅在活跃等待或思考阶段运行，终态立刻停表。
  const [nowMs, setNowMs] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (!isThinkingPhase && !isWaitingNoReasoning) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isThinkingPhase, isWaitingNoReasoning])

  // 思考流自动滚底（用户向上回翻时暂停跟随）。
  React.useEffect(() => {
    if (!expanded || !isThinkingPhase || !scrollRef.current) return
    if (autoScrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [expanded, isThinkingPhase, turn.reasoningText])

  const handleScroll = React.useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    autoScrollRef.current = distFromBottom < 24
  }, [])

  const [mountedAt] = React.useState(Date.now)
  const startBaseMs = React.useMemo(() => {
    const raw = turn.reasoningStartedAt || turn.startedAt || turn.createdAt
    const parsed = raw ? Date.parse(raw) : Number.NaN
    return Number.isFinite(parsed) ? parsed : mountedAt
  }, [mountedAt, turn.createdAt, turn.reasoningStartedAt, turn.startedAt])

  const elapsedMs =
    turn.reasoningDurationMs !== undefined
      ? turn.reasoningDurationMs
      : Math.max(0, nowMs - startBaseMs)
  const elapsedSecText = formatElapsedSec(elapsedMs)
  const elapsedRoundedSec = Math.max(0, Math.round(elapsedMs / 1000))

  // 阶段 1 & 4：无思考文本的等待首字态（严禁伪造思考文本）
  if (isWaitingNoReasoning) {
    const waitLabel = isStarting
      ? t("正在连接模型…")
      : elapsedRoundedSec >= 30
        ? t("正在深度分析上下文…")
        : t("正在结合上下文思考…")
    const showElapsed = !isStarting || elapsedRoundedSec > 3

    return (
      <div className="flex items-center gap-2 py-1 text-[12.5px] text-muted-foreground">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 animate-pulse rounded-full bg-[var(--brand-dot)] motion-reduce:animate-none"
        />
        <span>{waitLabel}</span>
        {showElapsed && (
          <span className="font-mono text-[11.5px] text-muted-foreground/80 tabular-nums">
            {elapsedSecText}
          </span>
        )}
      </div>
    )
  }

  if (!hasReasoning) return null

  const summaryLabel = isThinkingPhase
    ? t("正在思考…")
    : turn.status === "aborted"
      ? `${t("已停止思考")}（${elapsedSecText}）`
      : turn.status === "error"
        ? `${t("思考阶段连接中断")}（${elapsedSecText}）`
        : `${t("已思考")} ${elapsedRoundedSec} ${t("秒")}`

  const toggleExpanded = () => {
    setUserExpandedOverride(!expanded)
  }

  return (
    <div className="mb-2">
      {/* 折叠态单行柔胶囊按钮 / 展开态无边框柔底实时思考卡 */}
      {settledPill && !expanded && !isThinkingPhase ? (
        <button
          type="button"
          onClick={toggleExpanded}
          aria-expanded={false}
          className="inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full bg-foreground/[0.045] px-2.5 text-[12px] text-muted-foreground transition-[background-color,color] duration-150 hover:bg-foreground/[0.075] hover:text-foreground dark:bg-white/[0.055] dark:hover:bg-white/[0.09]"
        >
          <SparklesIcon className="size-3 shrink-0 text-muted-foreground/80" />
          <span className="truncate tabular-nums">{summaryLabel}</span>
          <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground/75" />
        </button>
      ) : (
        <div className="rounded-[var(--radius-xl)] bg-[color-mix(in_srgb,var(--foreground)_3.5%,var(--surface-l2))] px-3 py-2 dark:bg-[color-mix(in_srgb,white_4.5%,var(--surface-l2))]">
          <button
            type="button"
            onClick={toggleExpanded}
            aria-expanded={expanded}
            className="flex h-7 w-full cursor-pointer items-center justify-between gap-2 text-left"
          >
            <span className="flex min-w-0 items-center gap-2">
              {isThinkingPhase ? (
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 animate-pulse rounded-full bg-[var(--brand-dot)] motion-reduce:animate-none"
                />
              ) : (
                <SparklesIcon className="size-3 shrink-0 text-muted-foreground/80" />
              )}
              <span className="truncate text-[12px] font-medium text-foreground/85 tabular-nums">
                {summaryLabel}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              {isThinkingPhase && (
                <span className="font-mono text-[11.5px] text-muted-foreground tabular-nums">
                  {elapsedSecText}
                </span>
              )}
              <ChevronDownIcon
                className={cn(
                  "size-3.5 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                  expanded && "rotate-180"
                )}
              />
            </span>
          </button>

          <div className="rc-bg-collapse" data-open={expanded ? "true" : "false"}>
            <div className="rc-bg-collapse-inner">
              <div className="relative mt-1">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 z-10 h-3.5 bg-gradient-to-b from-[color-mix(in_srgb,var(--foreground)_3.5%,var(--surface-l2))] to-transparent dark:from-[color-mix(in_srgb,white_4.5%,var(--surface-l2))]"
                />
                <div
                  ref={scrollRef}
                  onScroll={handleScroll}
                  className={cn(
                    "overflow-y-auto overscroll-contain pt-1 text-[12px] leading-[1.6] text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]",
                    isThinkingPhase ? "max-h-[140px]" : "max-h-[240px]"
                  )}
                >
                  {turn.reasoningText}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
