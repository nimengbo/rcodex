import type { ToolCallUpdate } from "@agentclientprotocol/sdk";
import { findAntigravityExecutable } from "../../antigravity-runtime-installer.js";
import { truncateUtf8Text } from "../../agent-runtime-sanitize.js";
import type { SessionRuntimeConfigInput } from "../../session/session-manager-types.js";
import {
  assertAcpTurnConfig,
  type AcpAgentProfile,
  type AcpTurnToolInterceptor,
} from "../acp-profile.js";

const MAX_TRACKED_META_TOOL_IDS = 1024;
const MAX_PLAN_STEPS = 256;
const MAX_PLAN_STEP_BYTES = 4000;

export interface AntigravityAccountTierInfo {
  name?: string;
  id?: string;
}

const ANTIGRAVITY_ERROR_MESSAGES = {
  missing: "Gateway 找不到 Antigravity CLI（agy），请先安装。",
  startup: "无法启动 Antigravity CLI 或协商 ACP 协议，请检查 CLI 版本。",
  auth: "请先用 Gateway 的运行用户登录 Antigravity CLI。",
  closed: "Antigravity CLI 连接已中断，无法确认本轮是否完成。",
  timeout: "Antigravity CLI 响应超时。",
  cancelled: "Antigravity 任务已停止。",
  resume: "Antigravity 无法恢复原会话；原历史仍可查看。",
  busy: "Antigravity 当前会话或 CLI 容量已满，请稍后再试。",
  failed: "Antigravity CLI 未能完成请求。",
  max_tokens: "Antigravity 本轮回复达到最大输出长度限制。",
  max_turn_requests: "Antigravity 本轮工具调用次数达到上限。",
  refusal: "Antigravity 拒绝处理该请求。",
  limit: "Antigravity 本轮输出超出 Gateway 限制。",
} as const;

export function extractAntigravityTier(meta: unknown): AntigravityAccountTierInfo | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const antigravity = (meta as { antigravity?: unknown }).antigravity;
  if (!antigravity || typeof antigravity !== "object") return undefined;
  const tier = (antigravity as { tier?: unknown }).tier;
  if (!tier || typeof tier !== "object") return undefined;
  const rawName = (tier as { name?: unknown }).name;
  const rawId = (tier as { id?: unknown }).id;
  const name = typeof rawName === "string" && rawName.trim() ? rawName.trim().slice(0, 80) : undefined;
  const id = typeof rawId === "string" && rawId.trim() ? rawId.trim().slice(0, 80) : undefined;
  return name || id ? { ...(name ? { name } : {}), ...(id ? { id } : {}) } : undefined;
}

function rawObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeAntigravityPlanStatus(value: unknown): "pending" | "inProgress" | "completed" {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (["completed", "complete", "done", "finished", "success", "skipped"].includes(normalized)) {
    return "completed";
  }
  if (["in_progress", "inprogress", "running", "active", "working", "started"].includes(normalized)) {
    return "inProgress";
  }
  return "pending";
}

function normalizeAntigravityPlanSteps(
  value: unknown,
): Array<{ step: string; status: "pending" | "inProgress" | "completed" }> {
  if (!Array.isArray(value)) return [];
  const steps: Array<{ step: string; status: "pending" | "inProgress" | "completed" }> = [];
  for (const entry of value) {
    if (steps.length >= MAX_PLAN_STEPS) break;
    if (typeof entry === "string") {
      const text = truncateUtf8Text(entry.trim(), MAX_PLAN_STEP_BYTES).text;
      if (text) steps.push({ step: text, status: "pending" });
      continue;
    }
    const item = rawObject(entry);
    const rawStep = [item.step, item.title, item.content, item.text, item.label].find(
      (candidate) => typeof candidate === "string" && candidate.trim().length > 0,
    );
    if (typeof rawStep !== "string") continue;
    const text = truncateUtf8Text(rawStep.trim(), MAX_PLAN_STEP_BYTES).text;
    if (!text) continue;
    steps.push({ step: text, status: normalizeAntigravityPlanStatus(item.status) });
  }
  return steps;
}

function isAntigravityPlanTool(update: ToolCallUpdate, raw: Record<string, unknown>): boolean {
  if (Array.isArray(raw.steps)) return true;
  const title = typeof update.title === "string" ? update.title : "";
  return /\bupdate_steps\b/i.test(title);
}

function isAntigravityFocusTool(update: ToolCallUpdate, raw: Record<string, unknown>): boolean {
  if (typeof raw.focus === "string" && raw.focus.trim().length > 0) return true;
  const title = typeof update.title === "string" ? update.title : "";
  return /\bupdate_focus\b/i.test(title);
}

/**
 * 拦截 Antigravity 过程元工具（update_steps / update_focus），转换为结构化计划与焦点进度事件，
 * 既完整保留丰富执行过程信息，又避免在时间线上产生无意义的空白工具行。
 */
function createAntigravityToolInterceptor(): AcpTurnToolInterceptor {
  const planToolIds = new Set<string>();
  const focusToolIds = new Set<string>();
  let lastFocusText = "";

  return {
    intercept(update, emit) {
      const raw = rawObject(update.rawInput);
      if (planToolIds.has(update.toolCallId) || isAntigravityPlanTool(update, raw)) {
        if (planToolIds.size < MAX_TRACKED_META_TOOL_IDS) planToolIds.add(update.toolCallId);
        const steps = normalizeAntigravityPlanSteps(raw.steps);
        if (steps.length > 0) {
          const explanation =
            typeof raw.explanation === "string" && raw.explanation.trim()
              ? truncateUtf8Text(raw.explanation.trim(), 1000).text
              : undefined;
          emit("turn/plan/updated", { plan: steps, ...(explanation ? { explanation } : {}) });
        }
        return true;
      }
      if (focusToolIds.has(update.toolCallId) || isAntigravityFocusTool(update, raw)) {
        if (focusToolIds.size < MAX_TRACKED_META_TOOL_IDS) focusToolIds.add(update.toolCallId);
        const focus = typeof raw.focus === "string" ? raw.focus.trim() : "";
        if (focus && focus !== lastFocusText) {
          lastFocusText = focus;
          emit("antigravity/notice", {
            message: truncateUtf8Text(focus, 12_000).text,
            noticeKind: "focus",
          });
        }
        return true;
      }
      return false;
    },
    reset() {
      planToolIds.clear();
      focusToolIds.clear();
      lastFocusText = "";
    },
  };
}

export function createAntigravityProfile(
  onAccountTier?: (tier: AntigravityAccountTierInfo) => void,
): AcpAgentProfile {
  return {
    provider: "antigravity",
    providerType: "antigravity",
    displayName: "Antigravity CLI",
    modelProvider: "Antigravity",
    shortName: "Antigravity",
    defaultCommand: "agy",
    defaultArgs: ["acp"],
    // 后台服务的 PATH 可能不含用户安装目录；实际启动与安装检测必须使用同一查找规则。
    resolveCommand: (configured) => configured ?? findAntigravityExecutable()?.executable ?? "agy",
    buildSpawnArgs: (permissionMode) => [
      "acp",
      ...(process.env.RCODEX_AGY_DISABLE_TELEMETRY === "false" ? [] : ["--disable-telemetry"]),
      ...(permissionMode === "full" ? ["--dangerously-skip-permissions"] : []),
    ],
    clientCapabilities: {
      session: { compaction: {}, notices: {} },
      elicitation: { form: {} },
    },
    permissionStrategy: {
      mode: "native-config-option",
      nativeModeMap: {
        ask: [{ value: "default", effective: "ask" }],
        auto: [
          { value: "auto", effective: "auto" },
          // agy 1.5.30 的 ACP 仅提供自动接受编辑，其他操作仍由 CLI 请求确认。
          { value: "accept-edits", effective: "auto" },
          { value: "default", effective: "ask" },
        ],
      },
      // --dangerously-skip-permissions 是 CLI 启动参数；切换 full 与普通模式时重建进程并用原生会话 ID 恢复。
      requiresProcessRestart: (current, next) => (current === "full") !== (next === "full"),
    },
    strictModelSelection: true,
    supportsElicitation: true,
    supportsExternalSessionImport: true,
    reasoningSource: "antigravity-acp",
    approvalMethodPrefix: "antigravity/request_permission",
    noticeEventType: "antigravity/notice",
    errorEventType: "error/antigravity",
    testConfigSuccessMessage: "Antigravity CLI 连接成功；登录状态将在首次会话时验证。",
    approvalReason: "Antigravity 请求执行此操作",
    interruptedByRestartMessage: "Gateway 已重启，无法确认 Antigravity 上一轮是否完成。",
    permissionExpiredMessage: "Antigravity 授权请求已过期或取消。",
    unsupportedTurnConfigMessage: "Antigravity 不支持 Skill 或速度覆盖。",
    steerStartFailedMessage: "Antigravity 插话启动失败",
    errorMessages: ANTIGRAVITY_ERROR_MESSAGES,
    hooks: {
      onSessionMeta(meta) {
        const tier = extractAntigravityTier(meta);
        if (tier) onAccountTier?.(tier);
      },
      createToolInterceptor: createAntigravityToolInterceptor,
    },
  };
}

export const ANTIGRAVITY_ACP_PROFILE: AcpAgentProfile = createAntigravityProfile();

export function assertAntigravityTurnConfig(input: {
  skillName?: string;
  runtimeConfig?: SessionRuntimeConfigInput;
}): void {
  assertAcpTurnConfig(ANTIGRAVITY_ACP_PROFILE, input);
}
