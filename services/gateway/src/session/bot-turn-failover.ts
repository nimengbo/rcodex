import {
  formatAccountFailoverEventPayload,
  classifyTurnSideEffects,
  buildInTurnCheckpointSummary,
  MAX_FAILOVER_RETRIES_PER_TURN,
  type AccountFailoverCoordinator,
  type AccountFailoverEventPayload,
} from "../account-failover-coordinator.js";
import {
  extractCodexFailureSignalFromEvents,
  parseAntigravityQuotaWait,
  parseCodexQuotaWait,
  type AccountFailoverRuntime,
} from "../account-quota-wait-parser.js";
import type { AntigravityQuotaSnapshot } from "../antigravity-runtime-installer.js";
import type { GatewayCodexRateLimit } from "../codex-account-service.js";
import type { RemoteSession, SessionProvider } from "../session.js";
import type { SessionTimelineEntry } from "../session-history.js";

export interface BotTurnFailoverBridge {
  coordinator: AccountFailoverCoordinator;
  getCodexRateLimits?: (providerId: string, accountId: string) => readonly GatewayCodexRateLimit[] | undefined;
  getAntigravityCachedQuota?: (accountId: string) => AntigravityQuotaSnapshot | undefined;
  resolveActiveCodexAccountId?: (providerId?: string) => string | undefined;
  resolveActiveAntigravityAccountId?: () => string | undefined;
}

export async function preflightBotAccount(bridge: BotTurnFailoverBridge,
  provider: SessionProvider, providerType: string | undefined, providerConfigId?: string, model?: string,
  session?: Pick<RemoteSession, "codexAccountId" | "codexAccountSwitchRev" | "antigravityAccountId">) {
  if ((provider !== "codex" && provider !== "antigravity") || (providerType && providerType !== provider)) return;
  // 预检目标槽位的额度，手动换线程交给 continueSession，避免误报限流并重建整个群成员会话。
  const manual = provider === "codex" && session
    ? bridge.coordinator.getCodexManualSwitch?.(providerConfigId, session) : undefined;
  return bridge.coordinator.ensureHealthyActiveAccount({ runtime: provider, providerConfigId, model,
    accountId: provider === "codex" ? manual?.accountId ?? session?.codexAccountId : session?.antigravityAccountId });
}

export type BotTurnFailoverDecision =
  | { matched: false }
  | {
      matched: true;
      action: "retry" | "abort";
      failoverPayload: AccountFailoverEventPayload;
      message: string;
      checkpoint?: string;
    };

/**
 * 智能体（TaskBot）与协作群（BotGroup）共用的单轮额度受限切号判定器：
 * 复用统一解析器、副作用安全闸门与协调器单飞锁，禁止两处各自复制切号状态机。
 */
export async function evaluateBotTurnRateLimitFailover(input: {
  bridge?: BotTurnFailoverBridge;
  provider: SessionProvider;
  providerType?: string;
  providerConfigId?: string;
  model?: string;
  session?: Pick<RemoteSession, "id" | "codexAccountId" | "antigravityAccountId" | "modelOverride" | "interruptionReason" | "status">;
  turnEvents: readonly SessionTimelineEntry[];
  errorText?: string;
  partialText?: string;
  attempt: number;
}): Promise<BotTurnFailoverDecision> {
  const { bridge } = input;
  if (!bridge || input.session?.status === "cancelled" || input.session?.interruptionReason === "gateway_restart") return { matched: false };

  const runtime: AccountFailoverRuntime | undefined =
    input.provider === "codex" && (!input.providerType || input.providerType === "codex")
      ? "codex"
      : input.provider === "antigravity"
        ? "antigravity"
        : undefined;
  if (!runtime) return { matched: false };

  const failedAccountId = runtime === "codex"
    ? (input.session?.codexAccountId
      || bridge.resolveActiveCodexAccountId?.(input.providerConfigId)
      || "default")
    : (input.session?.antigravityAccountId
      || bridge.resolveActiveAntigravityAccountId?.()
      || "default");

  const sig = extractCodexFailureSignalFromEvents(input.turnEvents);
  const combinedError = [input.errorText, sig.primaryErrorText].filter(Boolean).join("\n") || "status=failed";
  const parsed = runtime === "codex"
    ? parseCodexQuotaWait({
        errorText: combinedError,
        codexErrorInfo: sig.codexErrorInfo,
        rateLimits: input.providerConfigId
          ? bridge.getCodexRateLimits?.(input.providerConfigId, failedAccountId)
          : undefined,
      })
    : parseAntigravityQuotaWait({
        errorText: combinedError,
        model: input.session?.modelOverride ?? input.model,
        cachedQuota: bridge.getAntigravityCachedQuota?.(failedAccountId),
      });
  if (!parsed.matched) return { matched: false };

  const capped = input.attempt >= MAX_FAILOVER_RETRIES_PER_TURN;
  const result = await bridge.coordinator.handleRateLimitFailure({
    recordOnly: capped,
    runtime,
    providerConfigId: input.providerConfigId,
    failedAccountId,
    parsed,
  });
  if (result.action === "disabled" && !capped) return { matched: false };

  if (result.action === "all_exhausted") {
    return {
      matched: true,
      action: "abort",
      failoverPayload: formatAccountFailoverEventPayload({ runtime, result, retried: false }),
      message: result.message,
    };
  }

  const effects = classifyTurnSideEffects(input.turnEvents);
  const irreversible = effects.tier === "irreversible_external";
  if (irreversible || result.action === "disabled") {
    const abortMessage = result.action !== "disabled"
      ? `${result.message}；本轮涉及 ${effects.irreversibleReasons.join("、")}，请核对结果并确认后继续。`
      : "已达单轮自动切号上限";
    return {
      matched: true,
      action: "abort",
      failoverPayload: formatAccountFailoverEventPayload({
        runtime,
        result,
        retried: false,
        overrideMessage: abortMessage,
      }),
      message: abortMessage,
    };
  }

  return {
    matched: true,
    action: "retry",
    checkpoint: effects.tier === "recoverable_local" || input.partialText?.trim() || parsed.reason === "transient_failover" || result.action === "reused_active"
      ? buildInTurnCheckpointSummary(input.turnEvents, 2500, input.partialText)
      : undefined,
    failoverPayload: formatAccountFailoverEventPayload({ runtime, result, retried: true }),
    message: result.message,
  };
}
