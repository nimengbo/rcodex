/**
 * 办公化过程可视化纯 TS 映射与强脱敏模块（零 React / 路径别名依赖，供 Node 单测直接导入）。
 * 铁律：严禁透传原始 step.detail、step.title、命令行、物理路径、工具 ID、堆栈或 JSON 载荷。
 */

export type OfficeProcessCardStatus =
  | "running"
  | "approval"
  | "done"
  | "interrupted"
  | "failed"

export interface RawProcessStepInput {
  id: string
  kind: string
  title?: string
  detail?: string
  status?: string
  timestamp?: string
}

export interface OfficeProcessStepView {
  id: string
  label: string
  count: number
  displayLabel: string
  status: "running" | "error" | "done" | "interrupted"
}

export interface OfficePlanStepView {
  index: number
  text: string
  status: "completed" | "running" | "pending"
}

export interface OfficeCollapsedStepsResult {
  totalRawCount: number
  totalMergedCount: number
  visibleSteps: OfficeProcessStepView[]
  hiddenBeforeExpandCount: number
  omittedBeyondCapCount: number
}

export const OFFICE_PROCESS_DEFAULT_VISIBLE = 5
export const OFFICE_PROCESS_EXPANDED_CAP = 12
export const OFFICE_PROCESS_MAX_LABEL_LEN = 48

const FORBIDDEN_TECH_TOKEN_RE =
  /\b(?:bash|sh|zsh|powershell|cmd\.exe|python3?|node|npm|pnpm|yarn|npx|git|curl|wget|rg|grep|sed|awk|cat|ls|mkdir|rm|mv|cp|chmod|chown|sudo|docker|kubectl|ssh|scp|stdout|stderr|traceback|tool_call|exit\s*code|reasoning|officeplanmode|planonly|artifactid)\b/gi

/** 二次黑名单强脱敏：剥离路径、MCP/工具 ID、技术命令词、JSON 块并截断至 <= 48 字。 */
export function sanitizeOfficeProcessText(raw?: string, maxLen = OFFICE_PROCESS_MAX_LABEL_LEN): string {
  const input = String(raw ?? "")
  if (!input.trim()) return ""
  const cleaned = input
    // 去除 JSON 对象/数组片段
    .replace(/\{[^{}]{0,400}\}/g, " ")
    .replace(/\[[^[\]]{0,200}\]/g, " ")
    // 去除 Windows / Unix 绝对路径
    .replace(/[A-Za-z]:\\(?:[^\s\\]+\\)*[^\s\\]*/g, " ")
    .replace(/(?:^|[\s"'`(])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]*/g, " ")
    // 去除 MCP 工具前缀与 snake_case 内部工具名
    .replace(/\bmcp__[A-Za-z0-9_.-]+/gi, " ")
    .replace(/\b[a-z]+_[a-z0-9_]{3,}\b/g, " ")
    // 去除技术命令行与内部词
    .replace(FORBIDDEN_TECH_TOKEN_RE, " ")
    // 去除残留反引号与多余空白标点
    .replace(/[`'"<>]+/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s:：·,，;；\-—]+|[\s:：·,，;；\-—]+$/g, "")
    .trim()

  if (!cleaned) return ""
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}` : cleaned
}

/**
 * 严格白名单映射：绝不回退原始 step.title 或 step.detail。
 * 仅对 step.kind 与原始标题/详情做内部语义分类，输出纯中文办公人话。
 */
export function mapTraceStepToOfficeLabel(step: RawProcessStepInput): string {
  const kind = String(step.kind ?? "").toLowerCase()
  if (kind === "reasoning") return "梳理思路与结构"
  if (kind === "file") return "整理文档与素材内容"
  if (kind === "approval") return "等待您确认一项操作"
  if (kind === "error") return "处理遇到中断，正在调整"

  const hint = `${step.title ?? ""} ${step.detail ?? ""}`.toLowerCase()
  if (/(search|web|fetch|exa|tavily|browse|http)/.test(hint)) return "检索参考资料"
  if (/(excel|sheet|xlsx|xls|csv|spreadsheet)/.test(hint)) return "核算表格数据"
  if (/(ppt|slide|pptx|deck|presentation)/.test(hint)) return "编排演示文稿"
  if (/(doc|docx|word|pdf|markdown|\.md)/.test(hint)) return "整理文档内容"
  if (/(image|draw|vision|png|jpe?g|webp|diagram|chart)/.test(hint)) return "处理图片素材"
  if (/(memory|preference|recall)/.test(hint)) return "参考您的工作偏好"

  return "调用办公技能处理中"
}

/** 净化计划清单步骤文案；过滤为空时回退安全中文兜底。 */
export function mapPlanStepToOfficeItem(
  raw: { step?: string; status?: string },
  index: number
): OfficePlanStepView {
  const st = String(raw.status ?? "").toLowerCase()
  const status: OfficePlanStepView["status"] =
    st === "completed" || st === "done"
      ? "completed"
      : st === "in_progress" || st === "inprogress" || st === "running"
        ? "running"
        : "pending"
  const text = sanitizeOfficeProcessText(raw.step) || `推进第 ${index + 1} 项步骤`
  return { index, text, status }
}

/**
 * 归并相邻同义步骤并执行渲染上限裁切：
 * - 展开前默认仅显示最新 5 步；
 * - 展开后封顶最近 12 步，更早步骤以计数摘要省略，防超长任务 DOM 膨胀。
 */
export function collapseOfficeProcessSteps(
  rawSteps: readonly RawProcessStepInput[],
  options?: {
    expandedAll?: boolean
    isInterrupted?: boolean
    defaultLimit?: number
    maxCap?: number
  }
): OfficeCollapsedStepsResult {
  const defaultLimit = options?.defaultLimit ?? OFFICE_PROCESS_DEFAULT_VISIBLE
  const maxCap = options?.maxCap ?? OFFICE_PROCESS_EXPANDED_CAP
  const expandedAll = Boolean(options?.expandedAll)

  const merged: OfficeProcessStepView[] = []
  for (let i = 0; i < rawSteps.length; i++) {
    const raw = rawSteps[i]!
    const label = mapTraceStepToOfficeLabel(raw)
    const rawSt = String(raw.status ?? "").toLowerCase()
    const mappedStatus: OfficeProcessStepView["status"] =
      rawSt === "error"
        ? "error"
        : rawSt === "running"
          ? "running"
          : "done"

    const prev = merged[merged.length - 1]
    if (prev && prev.label === label && prev.status === mappedStatus) {
      prev.count += 1
      prev.displayLabel = `${prev.label}（${prev.count} 次）`
    } else {
      merged.push({
        id: raw.id || `step-${i}`,
        label,
        count: 1,
        displayLabel: label,
        status: mappedStatus,
      })
    }
  }

  if (options?.isInterrupted && merged.length > 0) {
    const last = merged[merged.length - 1]!
    if (last.status === "running") {
      last.status = "interrupted"
    }
  }

  const totalMergedCount = merged.length
  const cappedAll =
    totalMergedCount > maxCap ? merged.slice(totalMergedCount - maxCap) : merged
  const omittedBeyondCapCount = Math.max(0, totalMergedCount - maxCap)

  if (expandedAll) {
    return {
      totalRawCount: rawSteps.length,
      totalMergedCount,
      visibleSteps: cappedAll,
      hiddenBeforeExpandCount: 0,
      omittedBeyondCapCount,
    }
  }

  const visibleSteps =
    cappedAll.length > defaultLimit ? cappedAll.slice(cappedAll.length - defaultLimit) : cappedAll
  const hiddenBeforeExpandCount = Math.max(0, totalMergedCount - visibleSteps.length)

  return {
    totalRawCount: rawSteps.length,
    totalMergedCount,
    visibleSteps,
    hiddenBeforeExpandCount,
    omittedBeyondCapCount,
  }
}

/** 格式化实时计时器 `mm:ss` 与中文摘要耗时（如 `18 秒` / `1 分 23 秒`）。 */
export function formatOfficeElapsed(
  startedAt?: string,
  endedAt?: string,
  isLive = false,
  nowMs = Date.now()
): { seconds: number; clock: string; label: string } {
  const startMs = startedAt ? Date.parse(startedAt) : Number.NaN
  if (!Number.isFinite(startMs)) {
    return { seconds: 0, clock: "00:00", label: "" }
  }
  const endMs = !isLive && endedAt ? Date.parse(endedAt) : nowMs
  if (!Number.isFinite(endMs)) {
    return { seconds: 0, clock: "00:00", label: "" }
  }
  const totalSec = Math.max(0, Math.floor((endMs - startMs) / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const pad = (n: number) => String(n).padStart(2, "0")
  const clock = hours > 0 ? `${hours}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`

  let label = `${totalSec} 秒`
  if (hours > 0) {
    label = mins > 0 ? `${hours} 小时 ${mins} 分` : `${hours} 小时`
  } else if (mins > 0) {
    label = secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分`
  }
  return { seconds: totalSec, clock, label }
}

/**
 * 推导单轮过程卡终态（绝不在中断或失败时伪造“已完成”）。
 */
export function deriveOfficeProcessCardStatus(args: {
  isLiveTurn: boolean
  sessionStatus?: string
  hasPendingApproval?: boolean
  traceFailed?: boolean
  hasErrorStep?: boolean
}): OfficeProcessCardStatus {
  const st = String(args.sessionStatus ?? "").toLowerCase()
  if (args.isLiveTurn && (args.hasPendingApproval || st === "waiting-approval")) {
    return "approval"
  }
  if (args.isLiveTurn && (st === "running" || st === "starting")) {
    return "running"
  }
  if (st === "interrupted" || st === "cancelled" || st === "canceled") {
    return "interrupted"
  }
  if (args.traceFailed || (args.isLiveTurn && st === "failed")) {
    return "failed"
  }
  if (!args.isLiveTurn && args.hasErrorStep && args.traceFailed) {
    return "failed"
  }
  return "done"
}

export interface TaskBotLiveStepLike {
  id?: string
  kind?: string
  title?: string
  detail?: string
  status?: string
  at?: string
  time?: string
  timestamp?: string
}

export interface TaskBotPlanSnapshotLike {
  steps?: Array<{ step?: string; status?: string }>
}

/**
 * 将 TaskBotLiveActivity / ProcessPage 步骤安全适配为办公白名单过程步骤：
 * 绝不透传原始 Shell 命令、物理路径、工具 ID 或模型指标。
 */
export function mapTaskBotStepsToOfficeProcess(
  rawSteps: readonly TaskBotLiveStepLike[] | undefined,
  plan?: TaskBotPlanSnapshotLike | null,
  threadStatus?: string
): {
  steps: RawProcessStepInput[]
  planSteps: Array<{ step: string; status: string }>
  hasError: boolean
} {
  const steps: RawProcessStepInput[] = []
  let hasError = false
  if (Array.isArray(rawSteps)) {
    for (let i = 0; i < rawSteps.length; i++) {
      const item = rawSteps[i]
      if (!item) continue
      const st = String(item.status ?? "").toLowerCase()
      const normalizedStatus =
        st === "failed" || st === "error"
          ? "error"
          : st === "running" || st === "in_progress"
            ? "running"
            : "done"
      if (normalizedStatus === "error") hasError = true
      steps.push({
        id: item.id || `tb-step-${i}`,
        kind: item.kind || "tool",
        title: item.title,
        detail: item.detail,
        status: normalizedStatus,
        timestamp: item.timestamp || item.at || item.time,
      })
    }
  }
  const planSteps: Array<{ step: string; status: string }> = Array.isArray(plan?.steps)
    ? plan.steps
        .map((s) => ({
          step: String(s?.step ?? ""),
          status: String(s?.status ?? "pending"),
        }))
        .filter((s) => s.step.trim().length > 0)
    : []
  if (String(threadStatus ?? "").toLowerCase() === "failed") {
    hasError = true
  }
  return { steps, planSteps, hasError }
}
