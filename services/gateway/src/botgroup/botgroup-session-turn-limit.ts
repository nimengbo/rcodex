import {
  buildInTurnCheckpointSummary,
  classifyTurnSideEffects,
} from "../account-failover-coordinator.js";
import { redactMemorySecrets } from "../gateway-memory-validation.js";
import type { SessionTimelineEntry } from "../session-history.js";
import {
  detectStandaloneUpstreamErrorText,
  extractUpstreamErrorEnvelope,
  type StandaloneUpstreamErrorResult,
} from "../session/session-upstream-error.js";
import { BOTGROUP_MEMBER_SESSION_MAX_TURNS } from "./botgroup-types.js";

/** 环境变量覆盖成员会话主动预防轮换阈值时的安全边界。 */
const MIN_SESSION_MAX_TURNS = 1;
const MAX_SESSION_MAX_TURNS_ENV = 1_000;
const MAX_RAW_FAILURE_DETAIL_CHARS = 1_000;
const MAX_USER_FACING_FAILURE_CHARS = 240;

const TURN_LIMIT_CODE_RE = /\bsession_turn_limit_exceeded\b/i;
const EXPLICIT_TURN_LIMIT_ERROR_RE = new RegExp(
  [
    "\\bsession\\s+turn\\s+limit\\s+exceeded\\b",
    "\\bturn\\s+limit\\s+exceeded\\b",
    "\\bmax(?:imum)?\\s+(?:number\\s+of\\s+)?turns?\\s+(?:exceeded|reached)\\b",
    "\\breached\\s+(?:the\\s+)?max(?:imum)?\\s+(?:number\\s+of\\s+)?turns?\\b",
    "\\bconversation\\s+(?:has\\s+)?reached\\s+(?:its|the)\\s+turn\\s+limit\\b",
    "会话轮次已达上限",
    "对话轮次已达上限",
    "达到轮次上限",
    "已达到模型服务的轮次限制",
    "超过单次会话轮次限制",
    "模型已经回复了\\s*\\d+\\s*轮",
  ].join("|"),
  "i",
);

const TECHNICAL_DISCUSSION_RE = /(?:表示|说明|因为|原因|建议|排查|步骤|解决方法|可以|如果|如下|通常|常见|意味着|用于|触发了|复现|修复)/;

export interface ResolveMemberSessionMaxTurnsInput {
  provider?: string;
  providerType?: string;
  model?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * 解析群成员会话的保守预防轮换阈值。
 * 注：群内 turnCount 仅统计群触发次数，单次触发可能消耗多次模型工具调用；
 * 因此主动轮换作为降频辅助，执行期 session_turn_limit_exceeded 自动接续才是核心兜底。
 */
export function resolveMemberSessionMaxTurns(
  input: ResolveMemberSessionMaxTurnsInput = {},
): number {
  const env = input.env ?? process.env;
  const rawOverride = env.RCODEX_BOTGROUP_MEMBER_SESSION_MAX_TURNS?.trim();
  if (rawOverride && /^\d+$/.test(rawOverride)) {
    const parsed = Number.parseInt(rawOverride, 10);
    if (Number.isFinite(parsed) && parsed >= MIN_SESSION_MAX_TURNS) {
      return Math.min(MAX_SESSION_MAX_TURNS_ENV, parsed);
    }
  }

  const provider = input.provider?.trim().toLowerCase() ?? "";
  const providerType = input.providerType?.trim().toLowerCase() ?? "";
  const model = input.model?.trim().toLowerCase() ?? "";

  let threshold: number;
  if (provider === "antigravity" || /antigravity|gemini/.test(model)) {
    threshold = 40;
  } else if (provider === "deepseek-harness" || /deepseek/.test(model)) {
    threshold = 40;
  } else if (provider === "pi-agent" || provider === "deveco-code") {
    threshold = 40;
  } else if (provider === "claude-code" || providerType === "anthropic" || /claude/.test(model)) {
    threshold = 60;
  } else if (provider === "codex") {
    threshold = 120;
  } else {
    threshold = 80;
  }
  return Math.max(MIN_SESSION_MAX_TURNS, Math.min(BOTGROUP_MEMBER_SESSION_MAX_TURNS, threshold));
}

export interface DetectSessionTurnLimitInput {
  errorText?: string;
  turnEvents?: readonly SessionTimelineEntry[];
  partialText?: string;
  standaloneError?: StandaloneUpstreamErrorResult;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function isTurnLimitErrorString(raw: string | undefined, fromStructuredError: boolean): boolean {
  if (typeof raw !== "string") return false;
  const text = raw.trim();
  if (!text) return false;
  if (text.includes("```")) return false;

  const env = extractUpstreamErrorEnvelope(text, 3);
  if (env) {
    const codeMatch = [env.code, env.status, env.type].some(
      (v) => typeof v === "string" && TURN_LIMIT_CODE_RE.test(v),
    );
    if (codeMatch) return true;
    if (env.message && (TURN_LIMIT_CODE_RE.test(env.message) || EXPLICIT_TURN_LIMIT_ERROR_RE.test(env.message))) {
      return true;
    }
    return false;
  }

  // 非结构化错误文本中包含明显技术讨论句式或长多行正文时严禁误伤。
  if (!fromStructuredError && (text.length > 600 || TECHNICAL_DISCUSSION_RE.test(text))) {
    return false;
  }
  if (!fromStructuredError && text.split(/\r?\n/).filter((line) => line.trim()).length > 4) {
    return false;
  }
  return TURN_LIMIT_CODE_RE.test(text) || EXPLICIT_TURN_LIMIT_ERROR_RE.test(text);
}

/**
 * 识别错误通道或纯上游错误信封中的 session_turn_limit_exceeded。
 * 正常包含该错误码的技术回复、代码围栏与排查说明必须返回 false。
 */
export function detectSessionTurnLimitExceeded(input: DetectSessionTurnLimitInput): boolean {
  if (input.standaloneError?.matched && input.standaloneError.code === "session_turn_limit_exceeded") {
    return true;
  }
  if (input.errorText && isTurnLimitErrorString(input.errorText, false)) {
    return true;
  }
  if (input.partialText) {
    const standalone = detectStandaloneUpstreamErrorText(input.partialText);
    if (standalone.matched && standalone.code === "session_turn_limit_exceeded") {
      return true;
    }
  }
  if (input.turnEvents?.length) {
    for (let i = input.turnEvents.length - 1; i >= 0; i -= 1) {
      const msg = input.turnEvents[i]?.message;
      if (msg?.type !== "session-output") continue;
      const { eventType, chunk, jsonPayload, stream } = msg.payload;
      if (eventType === "error" || eventType?.startsWith("error/")) {
        const errRec = asRecord(jsonPayload?.error);
        const candidates = [
          typeof chunk === "string" ? chunk : undefined,
          typeof errRec?.code === "string" ? errRec.code : undefined,
          typeof errRec?.status === "string" ? errRec.status : undefined,
          typeof errRec?.message === "string" ? errRec.message : undefined,
          typeof jsonPayload?.message === "string" ? jsonPayload.message : undefined,
          errRec ? JSON.stringify(errRec) : undefined,
        ];
        if (candidates.some((c) => isTurnLimitErrorString(c, true))) return true;
        continue;
      }
      if (eventType === "turn/completed") {
        const turnErr = asRecord(asRecord(jsonPayload?.turn)?.error);
        if (turnErr) {
          const candidates = [
            typeof turnErr.code === "string" ? turnErr.code : undefined,
            typeof turnErr.status === "string" ? turnErr.status : undefined,
            typeof turnErr.message === "string" ? turnErr.message : undefined,
            JSON.stringify(turnErr),
          ];
          if (candidates.some((c) => isTurnLimitErrorString(c, true))) return true;
        }
        continue;
      }
      if (stream === "stderr" && typeof chunk === "string" && isTurnLimitErrorString(chunk, false)) {
        return true;
      }
    }
  }
  return false;
}

export interface EvaluateSessionTurnLimitRecoveryInput {
  botName: string;
  turnEvents?: readonly SessionTimelineEntry[];
  partialText?: string;
  alreadyRecovered?: boolean;
}

export type SessionTurnLimitRecoveryDecision =
  | {
      action: "retry";
      reason: "turn_limit_exceeded";
      sideEffectTier: "none" | "recoverable_local";
      checkpoint: string;
      liveStepSummary: string;
      message: string;
    }
  | {
      action: "abort";
      reason: "already_recovered" | "irreversible_external";
      sideEffectTier: "none" | "recoverable_local" | "irreversible_external";
      irreversibleReasons?: string[];
      message: string;
    };

/**
 * 评估命中 session_turn_limit_exceeded 后的恢复策略：
 * - 单轮最多自动恢复 1 次，防止死循环；
 * - 命中不可逆外部副作用时拒绝自动重跑并提示人工确认；
 * - 可恢复/无副作用时复用 turn-side-effects 生成断点续接指令。
 */
export function evaluateSessionTurnLimitRecovery(
  input: EvaluateSessionTurnLimitRecoveryInput,
): SessionTurnLimitRecoveryDecision {
  const botName = input.botName.trim() || "成员";
  const entries = input.turnEvents ?? [];
  const effects = classifyTurnSideEffects(entries);

  if (input.alreadyRecovered) {
    return {
      action: "abort",
      reason: "already_recovered",
      sideEffectTier: effects.tier,
      message: `${botName} 的会话已达到使用上限，自动接续后仍未完成，已解绑旧会话，请重新发起任务。`,
    };
  }
  if (effects.tier === "irreversible_external") {
    const reasons = effects.irreversibleReasons.join("、") || "高危外部操作";
    return {
      action: "abort",
      reason: "irreversible_external",
      sideEffectTier: effects.tier,
      irreversibleReasons: [...effects.irreversibleReasons],
      message: `${botName} 的会话已达到使用上限；因本轮已执行${reasons}，为避免重复执行已安全暂停并解绑旧会话，请确认状态后再继续。`,
    };
  }

  const baseCheckpoint = buildInTurnCheckpointSummary(entries, 2_200, input.partialText ?? "");
  const continuityDirective =
    "原会话已达到使用上限，已自动开启新会话接续，严禁重复已完成的文件修改、git commit 或派单；请先通过 git status / git diff / git log -1 核对工作区实际进度，直接从断点继续完成剩余任务与验证。";
  const replaced = baseCheckpoint.replace(
    /上个账号执行中断，已自动切换。[^。\n]*。?/,
    continuityDirective,
  );
  const checkpoint = replaced.includes("已自动开启新会话接续")
    ? replaced
    : `${replaced}\n${continuityDirective}`;

  return {
    action: "retry",
    reason: "turn_limit_exceeded",
    sideEffectTier: effects.tier,
    checkpoint,
    liveStepSummary: `${botName} 的会话已达到使用上限，正在自动接续任务`,
    message: `${botName} 的会话已达到使用上限，已自动开启新会话接续。`,
  };
}

/** 脱敏并截断原始失败详情，仅写入结构化 meta.rawFailureDetail 供排障。 */
export function extractRawFailureDetail(
  rawFailure: string | undefined,
  maxChars = MAX_RAW_FAILURE_DETAIL_CHARS,
): string | undefined {
  if (typeof rawFailure !== "string") return undefined;
  const cleaned = redactMemorySecrets(rawFailure).trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned;
}

function sanitizeBriefMessage(message: string | undefined): string {
  if (!message) return "";
  return redactMemorySecrets(message)
    .replace(/[{}\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

/**
 * 将嵌套 JSON 错误信封或原始上游报错转换为人类可读的中文摘要，杜绝原始 JSON 裸露公屏正文。
 */
export function formatBotGroupUserFacingFailure(
  rawFailure: string | undefined,
  botName?: string,
): string {
  const raw = typeof rawFailure === "string" ? rawFailure.trim() : "";
  const prefix = botName?.trim() ? `${botName.trim()} ` : "";
  if (!raw) return `${prefix}执行失败，请稍后重试。`;

  // 已经是我们生成的友好中文提示时直接透传，避免重复包装。
  if (/的会话已达到使用上限/.test(raw) && !raw.includes("{")) {
    return raw;
  }

  const env = extractUpstreamErrorEnvelope(raw, 3);
  if (env) {
    const codeTokens = [env.code, env.status, env.type]
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.toLowerCase());
    if (
      codeTokens.some((t) => t === "session_turn_limit_exceeded")
      || (env.message && (TURN_LIMIT_CODE_RE.test(env.message) || EXPLICIT_TURN_LIMIT_ERROR_RE.test(env.message)))
    ) {
      return `${prefix}的会话已达到使用上限，已解绑旧会话，请重新发起任务。`;
    }
    const brief = sanitizeBriefMessage(env.message);
    if (env.numericCode === 401 || env.numericCode === 403 || codeTokens.some((t) => t.includes("auth") || t.includes("unauthenticated"))) {
      return "模型服务鉴权失败，请检查密钥配置后重试。";
    }
    if (env.numericCode === 429 || codeTokens.some((t) => t.includes("rate_limit") || t.includes("resource_exhausted") || t.includes("quota"))) {
      return "模型服务请求过于频繁或额度受限，请稍后重试。";
    }
    if (
      (typeof env.numericCode === "number" && env.numericCode >= 500 && env.numericCode <= 599)
      || codeTokens.some((t) => t === "unavailable" || t === "deadline_exceeded" || t === "internal")
    ) {
      return "模型服务暂时不可用或超时，请稍后重试。";
    }
    if (env.numericCode === 400 || codeTokens.some((t) => t === "invalid_argument")) {
      return brief
        ? `模型请求参数异常（${brief}），请重试或开启新话题。`
        : "模型请求参数异常，请重试或开启新话题。";
    }
    return brief
      ? `模型服务返回异常（${brief}），请稍后重试。`
      : "模型服务返回异常，请稍后重试。";
  }

  if (TURN_LIMIT_CODE_RE.test(raw) || EXPLICIT_TURN_LIMIT_ERROR_RE.test(raw)) {
    return `${prefix}的会话已达到使用上限，已解绑旧会话，请重新发起任务。`;
  }

  const collapsed = redactMemorySecrets(raw).replace(/\s+/g, " ").trim();
  if (collapsed.length > MAX_USER_FACING_FAILURE_CHARS) {
    return `${collapsed.slice(0, MAX_USER_FACING_FAILURE_CHARS - 1)}…`;
  }
  return collapsed;
}

export interface AgyImageUsage { images: number; turns: number }

export function shouldRotateAgy(provider: string, usage?: AgyImageUsage, env = process.env) {
  const n = Number(env.RCODEX_AGY_IMAGE_SESSION_MAX_TURNS);
  const limit = Number.isSafeInteger(n) && n > 0 ? Math.min(n, 1000) : 3;
  return provider === "antigravity" && !!usage && (usage.images >= 4 || usage.turns >= limit);
}

// 只扫描本轮结构化事件与当前任务，不序列化 base64 或重复统计历史胶囊。
export function countAgyImages(events: SessionTimelineEntry[], task: string, reply: string) {
  const reads = new Set<string>();
  const generated = new Set<string>();
  let attachments = 0;
  for (const { message } of events) {
    if (message.type === "session-generated-image") generated.add(message.payload.relativePath);
    if (message.type === "session-user-input")
      attachments += message.payload.attachments?.filter(a => a.kind === "image").length ?? 0;
    if (message.type === "session-timeline") {
      for (const item of message.payload.items) {
        if (item.kind !== "tool-call" || item.status !== "completed") continue;
        if (/^(view_image|read_image|open_image)$/i.test(item.name) ||
            (item.detail.type === "read" && /\.(png|webp|jpe?g|gif)$/i.test(item.detail.path ?? ""))) reads.add(item.callId);
      }
    }
  }
  const attached = task.match(/（image\/[^，\n]+，/g)?.length ?? 0;
  for (const text of [task, reply]) {
    for (const match of text.matchAll(/\.rcodex\/generated-images\/[^\s"'`<>)]*/g)) {
      generated.add(match[0]);
      if (generated.size >= 4) return 4;
    }
  }
  return Math.min(4, Math.max(attachments, attached) + generated.size + reads.size);
}
