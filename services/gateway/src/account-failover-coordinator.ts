import { classifyTurnSideEffects } from "./turn-side-effects.js";
export { classifyTurnSideEffects, buildInTurnCheckpointSummary } from "./turn-side-effects.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assessAntigravityQuotaSnapshot,
  resolveAntigravityScopeFromModel,
  TRANSIENT_FAILOVER_COOLDOWN_MS,
  assessCodexRateLimitsSnapshot,
  type AccountFailoverRuntime,
  type ParsedQuotaWaitResult,
  type CodexWindowType,
} from "./account-quota-wait-parser.js";
import type { AntigravityQuotaSnapshot } from "./antigravity-runtime-installer.js";
import type { GatewayCodexRateLimit } from "./codex-account-service.js";
import type { SessionTimelineEntry } from "./session-history.js";

export const MAX_FAILOVER_RETRIES_PER_TURN = 6;
const MAX_MANUAL_SUPPRESSIONS = 500;
const MANUAL_CLEAR_SHORT_WINDOW_MS = 5 * 60_000;
const RESET_CYCLE_JITTER_MS = 2 * 60_000;

interface ManualCooldownSuppression {
  clearedAtMs: number;
  graceUntilMs: number;
  cycleResetUntilMs?: number;
}

export interface AccountCooldownView {
  active: boolean;
  scopeKey: string;
  scopeLabel?: string;
  windowType?: CodexWindowType;
  cooldownUntil: string;
  remainingSeconds: number;
  reason?: string;
}

export interface AccountFailoverCooldownEntry {
  runtime: AccountFailoverRuntime;
  providerConfigId: string;
  accountId: string;
  scopeKey: string;
  scopeLabel?: string;
  windowType?: CodexWindowType;
  cooldownUntil: string;
  reason: string;
  rawWaitText?: string;
  source: "upstream_error" | "rate_limit_snapshot";
  updatedAt: string;
}

interface PersistedAccountFailoverStateV1 {
  version: 1;
  policies: Record<string, { autoFailoverEnabled?: boolean }>;
  cooldowns: AccountFailoverCooldownEntry[];
  updatedAt: string;
}

export const DEFAULT_ACCOUNT_PRIORITY = 500;

export function isAccountPriority(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1000;
}

export interface FailoverAccountCandidate {
  priority?: number;
  id: string;
  label?: string;
  hasCredentials: boolean;
  loggedIn?: boolean;
  lastUsedAt?: string;
  cachedRemainingPercent?: number;
}

export interface AccountFailoverRuntimeAdapter {
  getActiveAccountId(): string;
  getManualSwitchRevision?(): string | undefined;
  getCandidates(scopeKey?: string, providerConfigId?: string): FailoverAccountCandidate[];
  switchToAccount(
    targetAccountId: string,
    failedAccountId?: string,
    providerConfigId?: string,
  ): Promise<void> | void;
}

export interface AccountFailoverEventPayload {
  provider: AccountFailoverRuntime;
  fromAccountId: string;
  fromAccountLabel: string;
  toAccountId?: string;
  toAccountLabel?: string;
  exhausted?: boolean;
  cooldownUntil?: string;
  nextAvailableAccountLabel?: string;
  nextAvailableAt?: string;
  scopeKey?: string;
  retried: boolean;
  message: string;
}

export type AccountFailoverHandleResult =
  | {
      action: "switched" | "reused_active";
      fromAccountId: string;
      fromAccountLabel: string;
      toAccountId: string;
      toAccountLabel: string;
      cooldownUntil: string;
      scopeKey: string;
      message: string;
    }
  | {
      action: "all_exhausted";
      fromAccountId: string;
      fromAccountLabel: string;
      cooldownUntil: string;
      nextAvailableAccountId?: string;
      nextAvailableAccountLabel?: string;
      nextAvailableAt?: string;
      scopeKey: string;
      message: string;
    }
  | {
      action: "disabled";
      fromAccountId: string;
      fromAccountLabel: string;
      cooldownUntil: string;
      scopeKey: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 归一化冷却与锁作用域中的 providerId：AGY 宿主机单例统一归入 `"antigravity"`。 */
export function normalizeFailoverProviderId(
  runtime: AccountFailoverRuntime,
  providerConfigId?: string,
): string {
  if (runtime === "antigravity") return "antigravity";
  return providerConfigId?.trim() || "default";
}

/** 构造自动切号开关持久化策略键：`codex:<providerId>` 或 `antigravity`。 */
export function buildFailoverPolicyKey(
  runtime: AccountFailoverRuntime,
  providerConfigId?: string,
): string {
  if (runtime === "antigravity") return "antigravity";
  return `codex:${providerConfigId?.trim() || "default"}`;
}

/** 格式化账号在前端与系统提示中的可读名称。 */
export function formatFailoverAccountLabel(
  account: Pick<FailoverAccountCandidate, "id" | "label"> | undefined,
  fallbackId: string,
): string {
  const label = account?.label?.trim();
  if (label) return label;
  const id = (account?.id || fallbackId).trim();
  return id === "default" ? "默认账号" : id;
}

function formatClockHhMm(epochMs: number): string {
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatRecoveryHint(targetMs: number, nowMs: number): string {
  const diffMin = Math.max(1, Math.ceil((targetMs - nowMs) / 60_000));
  const hhmm = formatClockHhMm(targetMs);
  if (diffMin < 60) {
    return `${hhmm}（约 ${diffMin} 分钟后）`;
  }
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  const dur = mins > 0 ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`;
  return `${hhmm}（约 ${dur}后）`;
}

/** 构造严格符合前后端契约的 `account/failover` 系统事件载荷。 */
export function formatAccountFailoverEventPayload(input: {
  runtime: AccountFailoverRuntime;
  result: AccountFailoverHandleResult;
  retried: boolean;
  overrideMessage?: string;
}): AccountFailoverEventPayload {
  const { runtime, result, retried, overrideMessage } = input;
  if (result.action === "all_exhausted") {
    return {
      provider: runtime,
      fromAccountId: result.fromAccountId,
      fromAccountLabel: result.fromAccountLabel,
      exhausted: true,
      cooldownUntil: result.cooldownUntil,
      ...(result.nextAvailableAccountLabel ? { nextAvailableAccountLabel: result.nextAvailableAccountLabel } : {}),
      ...(result.nextAvailableAt ? { nextAvailableAt: result.nextAvailableAt } : {}),
      scopeKey: result.scopeKey,
      retried: false,
      message: overrideMessage ?? result.message,
    };
  }
  if (result.action === "disabled") {
    return {
      provider: runtime,
      fromAccountId: result.fromAccountId,
      fromAccountLabel: result.fromAccountLabel,
      cooldownUntil: result.cooldownUntil,
      scopeKey: result.scopeKey,
      retried: false,
      message: overrideMessage ?? `${result.fromAccountLabel} 额度受限`,
    };
  }
  return {
    provider: runtime,
    fromAccountId: result.fromAccountId,
    fromAccountLabel: result.fromAccountLabel,
    toAccountId: result.toAccountId,
    toAccountLabel: result.toAccountLabel,
    cooldownUntil: result.cooldownUntil,
    scopeKey: result.scopeKey,
    retried,
    message: overrideMessage ?? result.message,
  };
}

/** 提取当前最后一轮的用户输入之后的事件切片（用于判断本轮副作用）。 */
export function extractCurrentTurnTimelineEntries(
  entries: readonly SessionTimelineEntry[],
): SessionTimelineEntry[] {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const msg = entries[i]?.message;
    if (!msg) continue;
    if (msg.type === "session-user-input") {
      return entries.slice(i);
    }
    if (msg.type === "session-output" && msg.payload.eventType === "turn/started") {
      return entries.slice(i);
    }
  }
  return [...entries];
}

/** 兼容旧调用方，自动续接须按风险档位决策。 */
export function hasTurnToolSideEffects(entries: readonly SessionTimelineEntry[]): boolean {
  return classifyTurnSideEffects(entries).tier !== "none";
}

/** 提取最近 6~8 轮精简对话摘要（上限 4,000 字符），供跨账号重建线程时衔接上下文。 */
export function buildFailoverContextSummary(
  entries: readonly SessionTimelineEntry[],
  maxChars = 4_000,
): string {
  const lines: string[] = [];
  for (const entry of entries) {
    const msg = entry?.message;
    if (!msg) continue;
    if (msg.type === "session-user-input") {
      const prompt = typeof msg.payload.prompt === "string" ? msg.payload.prompt.trim() : "";
      if (prompt) {
        lines.push(`用户：${prompt.slice(0, 600)}`);
      }
      continue;
    }
    if (msg.type === "session-output" && msg.payload.eventType === "item/completed") {
      const item = isRecord(msg.payload.jsonPayload?.item) ? msg.payload.jsonPayload.item : undefined;
      if (item?.type === "agentMessage" && typeof item.text === "string") {
        const text = item.text.trim();
        if (text && item.phase !== "commentary") {
          lines.push(`助手：${text.slice(0, 900)}`);
        }
      }
    }
  }
  if (lines.length === 0) return "";
  const recent = lines.slice(-14);
  let combined = recent.join("\n\n");
  if (combined.length > maxChars) {
    combined = combined.slice(-maxChars);
  }
  return `以下是同一对话切换账号前的近期上下文摘要，请基于此自然衔接当前指令：\n${combined}`;
}

/**
 * Codex / Antigravity 统一冷却与自动切号协调器：
 * - 持久化 `data/account-failover-state.json`（0600 原子写）；
 * - 按 `runtime:providerId` 提供并发单飞锁，杜绝多会话同时撞限二次跳号；
 * - O(N) 零阻塞缓存选号，严禁在热路径同步探测远端额度；
 * - 支持冷却到期惰性回池、手切/手动解除冷却立即清标。
 */
export class AccountFailoverCoordinator {
  private policies: Record<string, { autoFailoverEnabled?: boolean }> = {};
  private cooldowns: AccountFailoverCooldownEntry[] = [];
  private readonly adapters = new Map<string, AccountFailoverRuntimeAdapter>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly manualSuppressions = new Map<string, ManualCooldownSuppression>();
  private readonly now: () => number;
  private readonly stateFilePath?: string;

  constructor(options: { stateFilePath?: string; now?: () => number } = {}) {
    this.stateFilePath = options.stateFilePath;
    this.now = options.now ?? (() => Date.now());
    this.loadFromDisk();
  }

  registerRuntime(
    runtime: AccountFailoverRuntime,
    providerConfigId: string | undefined,
    adapter: AccountFailoverRuntimeAdapter,
  ): void {
    const key = this.lockKey(runtime, providerConfigId);
    this.adapters.set(key, adapter);
  }

  resolveAutoFailoverEnabled(policyKey: string, loggedInCount: number): boolean {
    const configured = this.policies[policyKey]?.autoFailoverEnabled;
    if (typeof configured === "boolean") return configured;
    return loggedInCount >= 2;
  }

  setAutoFailoverEnabled(policyKey: string, enabled: boolean): void {
    this.policies[policyKey] = { autoFailoverEnabled: Boolean(enabled) };
    this.persistToDisk();
  }

  pruneExpiredCooldowns(nowMs = this.now()): boolean {
    const before = this.cooldowns.length;
    this.cooldowns = this.cooldowns.filter((entry) => {
      const untilMs = Date.parse(entry.cooldownUntil);
      return Number.isFinite(untilMs) && untilMs > nowMs;
    });
    const changed = this.cooldowns.length !== before;
    if (changed) {
      this.persistToDisk();
    }
    return changed;
  }

  markCooldown(input: {
    runtime: AccountFailoverRuntime;
    providerConfigId?: string;
    accountId: string;
    scopeKey: string;
    scopeLabel?: string;
    windowType?: CodexWindowType;
    cooldownUntilMs: number;
    reason: string;
    rawWaitText?: string;
    source: "upstream_error" | "rate_limit_snapshot";
  }): AccountFailoverCooldownEntry {
    const nowMs = this.now();
    this.pruneExpiredCooldowns(nowMs);
    const providerId = normalizeFailoverProviderId(input.runtime, input.providerConfigId);
    const accountId = input.accountId.trim() || "default";
    const scopeKey = input.scopeKey.trim() || "*";
    if (input.source === "upstream_error") {
      this.clearManualSuppression(input.runtime, providerId, accountId, scopeKey);
    }
    return this.upsertCooldownInternal({
      ...input,
      providerConfigId: providerId,
      accountId,
      scopeKey,
      allowShorten: false,
      persist: true,
      nowMs,
    }).entry;
  }

  private upsertCooldownInternal(input: {
    runtime: AccountFailoverRuntime;
    providerConfigId: string;
    accountId: string;
    scopeKey: string;
    scopeLabel?: string;
    windowType?: CodexWindowType;
    cooldownUntilMs: number;
    reason: string;
    rawWaitText?: string;
    source: "upstream_error" | "rate_limit_snapshot";
    allowShorten: boolean;
    persist: boolean;
    nowMs: number;
  }): { entry: AccountFailoverCooldownEntry; changed: boolean } {
    const safeUntilMs = Math.max(input.nowMs + 1_000, input.cooldownUntilMs);
    const resolvedUntilIso = new Date(safeUntilMs).toISOString();
    const nowIso = new Date(input.nowMs).toISOString();

    const idx = this.cooldowns.findIndex(
      (item) =>
        item.runtime === input.runtime
        && item.providerConfigId === input.providerConfigId
        && item.accountId === input.accountId
        && item.scopeKey === input.scopeKey,
    );
    const prev = idx >= 0 ? this.cooldowns[idx] : undefined;
    const prevUntilMs = prev ? Date.parse(prev.cooldownUntil) : 0;
    // 短报错不能替换较晚重置时间的窗口、原因和来源。
    if (prev && !input.allowShorten && (safeUntilMs < prevUntilMs
      || (safeUntilMs === prevUntilMs && prev.windowType && input.windowType !== "weekly"))) {
      return { entry: prev, changed: false };
    }
    const changed = !prev
      || prev.cooldownUntil !== resolvedUntilIso
      || prev.windowType !== input.windowType
      || prev.source !== input.source
      || prev.reason !== input.reason
      || (prev.scopeLabel ?? "") !== (input.scopeLabel ?? "")
      || (prev.rawWaitText ?? "") !== (input.rawWaitText ?? "");

    if (!changed && prev) {
      return { entry: prev, changed: false };
    }

    const entry: AccountFailoverCooldownEntry = {
      runtime: input.runtime,
      providerConfigId: input.providerConfigId,
      accountId: input.accountId,
      scopeKey: input.scopeKey,
      ...(input.scopeLabel ? { scopeLabel: input.scopeLabel } : {}),
      ...(input.windowType ? { windowType: input.windowType } : {}),
      cooldownUntil: resolvedUntilIso,
      reason: input.reason,
      ...(input.rawWaitText ? { rawWaitText: input.rawWaitText } : {}),
      source: input.source,
      updatedAt: nowIso,
    };
    if (idx >= 0) {
      this.cooldowns[idx] = entry;
    } else {
      this.cooldowns.push(entry);
    }
    if (input.persist) {
      this.persistToDisk();
    }
    return { entry, changed: true };
  }

  private removeCooldownInternal(
    runtime: AccountFailoverRuntime,
    providerId: string,
    accountId: string,
    scopeKey: string | undefined,
    persist = true,
    quotaOnly = false,
  ): AccountFailoverCooldownEntry[] {
    const removed: AccountFailoverCooldownEntry[] = [];
    const kept: AccountFailoverCooldownEntry[] = [];
    for (const item of this.cooldowns) {
      const sameAccount =
        item.runtime === runtime
        && item.providerConfigId === providerId
        && item.accountId === accountId;
      const matchesScope = !scopeKey || item.scopeKey === scopeKey;
      if (sameAccount && matchesScope && (!quotaOnly || item.reason !== "transient_failover")) {
        removed.push(item);
      } else {
        kept.push(item);
      }
    }
    if (removed.length > 0) {
      this.cooldowns = kept;
      if (persist) {
        this.persistToDisk();
      }
    }
    return removed;
  }

  clearCooldown(
    runtime: AccountFailoverRuntime,
    providerConfigId: string | undefined,
    accountId: string,
    scopeKey?: string,
  ): boolean {
    const nowMs = this.now();
    this.pruneExpiredCooldowns(nowMs);
    const providerId = normalizeFailoverProviderId(runtime, providerConfigId);
    const targetAccountId = accountId.trim() || "default";
    const targetScope = scopeKey?.trim();
    const removed = this.removeCooldownInternal(
      runtime,
      providerId,
      targetAccountId,
      targetScope,
      false,
    );
    if (removed.length === 0) return false;
    for (const item of removed) {
      const itemUntilMs = Date.parse(item.cooldownUntil);
      const isSnapshotCycle =
        item.source === "rate_limit_snapshot"
        && Number.isFinite(itemUntilMs)
        && itemUntilMs > nowMs;
      this.recordManualSuppression(
        this.suppressionKey(runtime, providerId, targetAccountId, item.scopeKey),
        {
          clearedAtMs: nowMs,
          graceUntilMs: nowMs + MANUAL_CLEAR_SHORT_WINDOW_MS,
          ...(isSnapshotCycle ? { cycleResetUntilMs: itemUntilMs } : {}),
        },
      );
    }
    this.persistToDisk();
    return true;
  }

  /**
   * 依据最新 Codex `rateLimits` 快照双向校准账号冷却：
   * - 仅将自身 `usedPercent >= 100` 的窗口计入已耗尽重置时间（周额未耗尽时不覆盖 5H），无窗口 `>= 100%` 时仅在有效限流标记下按窗口类型兜底；
   * - 全部窗口 `< 100%` 且无有效限流标记：自动解除冷却；
   * - 手动解除同一重置周期内不再自动复锁，待真实上游报错或进入新周期后恢复。
   */
  reconcileCodexQuotaCooldown(input: {
    providerConfigId?: string;
    accountId: string;
    rateLimits?: readonly GatewayCodexRateLimit[];
    nowMs?: number;
  }): {
    action: "unchanged" | "calibrated" | "cleared" | "suppressed";
    entry?: AccountFailoverCooldownEntry;
  } {
    const nowMs = input.nowMs ?? this.now();
    this.pruneExpiredCooldowns(nowMs);
    const providerId = normalizeFailoverProviderId("codex", input.providerConfigId);
    const accountId = input.accountId.trim() || "default";
    const assessment = assessCodexRateLimitsSnapshot(input.rateLimits, nowMs);
    if (!assessment.hasObservation) {
      return { action: "unchanged" };
    }
    // 快照可能只带 5h，缺失周窗口不代表额度恢复。仍允许更晚的重置时间延长冷却。
    if (!assessment.weeklyRecovered) {
      const weekly = this.cooldowns.find(item => item.runtime === "codex" && item.providerConfigId === providerId
        && item.accountId === accountId && item.scopeKey === "*" && item.windowType === "weekly");
      if (weekly && (assessment.resetMs ?? 0) <= Date.parse(weekly.cooldownUntil)) {
        return { action: "unchanged", entry: weekly };
      }
    }
    if (!assessment.exhausted) {
      this.clearManualSuppression("codex", providerId, accountId, "*");
      const removed = this.removeCooldownInternal("codex", providerId, accountId, "*", true, true);
      return { action: removed.length > 0 ? "cleared" : "unchanged" };
    }
    if (assessment.resetMs === undefined) {
      return { action: "unchanged" };
    }
    if (this.isManualClearSuppressed("codex", providerId, accountId, "*", assessment.resetMs, nowMs)) {
      return { action: "suppressed" };
    }
    const { entry, changed } = this.upsertCooldownInternal({
      runtime: "codex",
      providerConfigId: providerId,
      accountId,
      scopeKey: "*",
      scopeLabel: "全部模型",
      windowType: assessment.windowType,
      cooldownUntilMs: assessment.resetMs,
      reason: assessment.reason ?? "usage_limit_reached",
      source: "rate_limit_snapshot",
      allowShorten: true,
      persist: true,
      nowMs,
    });
    return { action: changed ? "calibrated" : "unchanged", entry };
  }

  /**
   * 依据最新 Antigravity `/quota` 快照按模型组双向校准或自动解冷：
   * - 组内存在 `remainingPercent <= 0` 且有未来 `resetTime`：校准对应 `scopeKey` 至最晚有效重置时间；
   * - 组内全部桶 `> 0%`：自动解除对应 `scopeKey`；全组均恢复时一并清理 `"*"` 全局冷却。
   */
  reconcileAntigravityQuotaCooldown(input: {
    providerConfigId?: string;
    accountId: string;
    quota?: AntigravityQuotaSnapshot;
    nowMs?: number;
  }): {
    calibratedScopes: string[];
    clearedScopes: string[];
    suppressedScopes: string[];
  } {
    const nowMs = input.nowMs ?? this.now();
    this.pruneExpiredCooldowns(nowMs);
    const providerId = normalizeFailoverProviderId("antigravity", input.providerConfigId);
    const accountId = input.accountId.trim() || "default";
    const assessment = assessAntigravityQuotaSnapshot(input.quota, nowMs);
    if (!assessment.hasObservation) {
      return { calibratedScopes: [], clearedScopes: [], suppressedScopes: [] };
    }

    const calibratedScopes: string[] = [];
    const clearedScopes: string[] = [];
    const suppressedScopes: string[] = [];
    let dirty = false;

    for (const scope of assessment.scopes) {
      if (!scope.exhausted) {
        this.clearManualSuppression("antigravity", providerId, accountId, scope.scopeKey);
        const removed = this.removeCooldownInternal("antigravity", providerId, accountId, scope.scopeKey, false, true);
        if (removed.length > 0) {
          clearedScopes.push(scope.scopeKey);
          dirty = true;
        }
        continue;
      }
      if (scope.resetMs === undefined) continue;
      if (
        this.isManualClearSuppressed(
          "antigravity",
          providerId,
          accountId,
          scope.scopeKey,
          scope.resetMs,
          nowMs,
        )
      ) {
        suppressedScopes.push(scope.scopeKey);
        continue;
      }
      const { changed } = this.upsertCooldownInternal({
        runtime: "antigravity",
        providerConfigId: providerId,
        accountId,
        scopeKey: scope.scopeKey,
        scopeLabel: scope.scopeLabel,
        cooldownUntilMs: scope.resetMs,
        reason: "RESOURCE_EXHAUSTED",
        source: "rate_limit_snapshot",
        allowShorten: true,
        persist: false,
        nowMs,
      });
      if (changed) {
        calibratedScopes.push(scope.scopeKey);
        dirty = true;
      }
    }

    if (assessment.allRecovered) {
      this.clearManualSuppression("antigravity", providerId, accountId, "*");
      const removedGlobal = this.removeCooldownInternal("antigravity", providerId, accountId, "*", false, true);
      if (removedGlobal.length > 0) {
        clearedScopes.push("*");
        dirty = true;
      }
    }

    if (dirty) {
      this.persistToDisk();
    }
    return { calibratedScopes, clearedScopes, suppressedScopes };
  }

  private suppressionKey(
    runtime: AccountFailoverRuntime,
    providerId: string,
    accountId: string,
    scopeKey: string,
  ): string {
    return `${runtime}\u0000${providerId}\u0000${accountId}\u0000${scopeKey}`;
  }

  private recordManualSuppression(key: string, entry: ManualCooldownSuppression): void {
    if (this.manualSuppressions.has(key)) {
      this.manualSuppressions.delete(key);
    } else if (this.manualSuppressions.size >= MAX_MANUAL_SUPPRESSIONS) {
      const oldestKey = this.manualSuppressions.keys().next().value;
      if (oldestKey !== undefined) this.manualSuppressions.delete(oldestKey);
    }
    this.manualSuppressions.set(key, entry);
  }

  private clearManualSuppression(
    runtime: AccountFailoverRuntime,
    providerId: string,
    accountId: string,
    scopeKey: string,
  ): void {
    if (scopeKey === "*") {
      const prefix = `${runtime}\u0000${providerId}\u0000${accountId}\u0000`;
      for (const key of this.manualSuppressions.keys()) {
        if (key.startsWith(prefix)) {
          this.manualSuppressions.delete(key);
        }
      }
      return;
    }
    this.manualSuppressions.delete(this.suppressionKey(runtime, providerId, accountId, scopeKey));
  }

  private isManualClearSuppressed(
    runtime: AccountFailoverRuntime,
    providerId: string,
    accountId: string,
    scopeKey: string,
    snapshotResetMs: number,
    nowMs: number,
  ): boolean {
    const exactKey = this.suppressionKey(runtime, providerId, accountId, scopeKey);
    const candidateKeys = scopeKey === "*"
      ? [exactKey]
      : [exactKey, this.suppressionKey(runtime, providerId, accountId, "*")];

    for (const key of candidateKeys) {
      const entry = this.manualSuppressions.get(key);
      if (!entry) continue;

      if (entry.cycleResetUntilMs !== undefined) {
        if (nowMs >= entry.cycleResetUntilMs || snapshotResetMs > entry.cycleResetUntilMs + RESET_CYCLE_JITTER_MS) {
          this.manualSuppressions.delete(key);
          continue;
        }
        return true;
      }

      if (nowMs < entry.graceUntilMs) {
        if (key === exactKey) {
          // 首次在短窗口内看到快照周期时绑定本次重置时间戳，避免后续同周期刷新反复复锁。
          entry.cycleResetUntilMs = snapshotResetMs;
        }
        return true;
      }
      this.manualSuppressions.delete(key);
    }
    return false;
  }

  getAccountCooldowns(
    runtime: AccountFailoverRuntime,
    providerConfigId: string | undefined,
    accountId: string,
  ): AccountCooldownView[] {
    const nowMs = this.now();
    this.pruneExpiredCooldowns(nowMs);
    const providerId = normalizeFailoverProviderId(runtime, providerConfigId);
    const targetAccountId = accountId.trim() || "default";
    const views: AccountCooldownView[] = [];
    for (const item of this.cooldowns) {
      if (
        item.runtime !== runtime
        || item.providerConfigId !== providerId
        || item.accountId !== targetAccountId
      ) {
        continue;
      }
      const untilMs = Date.parse(item.cooldownUntil);
      if (!Number.isFinite(untilMs) || untilMs <= nowMs) continue;
      views.push({
        active: true,
        scopeKey: item.scopeKey,
        ...(item.scopeLabel ? { scopeLabel: item.scopeLabel } : {}),
        ...(item.windowType ? { windowType: item.windowType } : {}),
        cooldownUntil: item.cooldownUntil,
        remainingSeconds: Math.max(1, Math.ceil((untilMs - nowMs) / 1000)),
        reason: item.reason,
      });
    }
    views.sort((a, b) => Date.parse(a.cooldownUntil) - Date.parse(b.cooldownUntil));
    return views;
  }

  getPrimaryAccountCooldown(
    runtime: AccountFailoverRuntime,
    providerConfigId: string | undefined,
    accountId: string,
  ): AccountCooldownView | undefined {
    const list = this.getAccountCooldowns(runtime, providerConfigId, accountId);
    if (list.length === 0) return undefined;
    return list.find((item) => item.scopeKey === "*") ?? list[0];
  }

  isAccountCoolingDown(
    runtime: AccountFailoverRuntime,
    providerConfigId: string | undefined,
    accountId: string,
    scopeKey = "*",
    nowMs = this.now(),
  ): boolean {
    return this.getBlockingUntilMs(runtime, providerConfigId, accountId, scopeKey, nowMs) !== undefined;
  }

  /**
   * O(N) 零阻塞缓存选号：
   * 1. 过滤掉未登录、当前受限号、以及 `scopeKey` 或 `"*"` 仍在冷却中的账号；
   * 2. 按显式优先级升序，同档优先选本地缓存明确有余量（>0%）且剩余比例高者；其次未知缓存；跳过已知 0%；
   * 3. 同级按最久未使用（`lastUsedAt` 升序）轮换。
   */
  selectBestCandidate(input: {
    runtime: AccountFailoverRuntime;
    providerConfigId?: string;
    candidates: readonly FailoverAccountCandidate[];
    excludeAccountId: string;
    scopeKey?: string;
    nowMs?: number;
  }): FailoverAccountCandidate | undefined {
    const nowMs = input.nowMs ?? this.now();
    const scopeKey = input.scopeKey?.trim() || "*";
    const eligible = input.candidates.filter((c) => {
      if (c.id === input.excludeAccountId || (c.cachedRemainingPercent ?? 1) <= 0) return false;
      if (!c.hasCredentials || c.loggedIn === false) return false;
      return !this.isAccountCoolingDown(
        input.runtime,
        input.providerConfigId,
        c.id,
        scopeKey,
        nowMs,
      );
    });
    if (eligible.length === 0) return undefined;

    const scored = eligible.map((candidate, index) => {
      const rem = candidate.cachedRemainingPercent;
      const tier =
        typeof rem === "number" && Number.isFinite(rem)
          ? (rem > 0 ? 2 : 0)
          : 1;
      const remScore = typeof rem === "number" && Number.isFinite(rem) ? rem : -1;
      const lastUsedMs = candidate.lastUsedAt ? Date.parse(candidate.lastUsedAt) : 0;
      const safeLastUsedMs = Number.isFinite(lastUsedMs) ? lastUsedMs : 0;
      const priority = isAccountPriority(candidate.priority) ? candidate.priority : DEFAULT_ACCOUNT_PRIORITY;
      return { candidate, index, priority, tier, remScore, safeLastUsedMs };
    });

    scored.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.tier !== b.tier) return b.tier - a.tier;
      if (a.tier === 2 && a.remScore !== b.remScore) return b.remScore - a.remScore;
      if (a.safeLastUsedMs !== b.safeLastUsedMs) return a.safeLastUsedMs - b.safeLastUsedMs;
      return a.index - b.index;
    });

    return scored[0]?.candidate;
  }

  /** 手动选择只影响之前已绑定其他官方槽位的会话。自动切号不会生成或延续该信号。 */
  getCodexManualSwitch(providerConfigId?: string, session?: {
    codexAccountId?: string; codexAccountSwitchRev?: string;
  }): { accountId: string; revision: string } | undefined {
    const adapter = this.adapters.get(this.lockKey("codex", providerConfigId)) ?? this.adapters.get("codex:default");
    const revision = adapter?.getManualSwitchRevision?.();
    if (!adapter || !revision) return;
    const accountId = adapter.getActiveAccountId();
    if (session && (!session.codexAccountId || session.codexAccountId === accountId
      || session.codexAccountSwitchRev === revision)) return;
    return { accountId, revision };
  }

  /** 在同一把切换锁内检查本轮实际绑定号。预切不传失败号，避免触发适配器的额度探测。 */
  async ensureHealthyActiveAccount(input: {
    runtime: AccountFailoverRuntime; providerConfigId?: string; model?: string; accountId?: string;
  }): Promise<string | undefined> {
    const { runtime, providerConfigId } = input;
    const key = this.lockKey(runtime, providerConfigId);
    return this.withLock(key, async () => {
      const adapter = this.adapters.get(key) ?? (runtime === "codex" ? this.adapters.get("codex:default") : undefined);
      if (!adapter) return;
      const active = adapter.getActiveAccountId();
      const id = input.accountId || active;
      const scopeKey = runtime === "codex" ? "*" : resolveAntigravityScopeFromModel(input.model).scopeKey;
      const provider = normalizeFailoverProviderId(runtime, providerConfigId);
      const candidates = adapter.getCandidates(scopeKey, provider).filter(c => c.hasCredentials && c.loggedIn !== false);
      const current = candidates.find(c => c.id === id);
      if (!current || !this.resolveAutoFailoverEnabled(buildFailoverPolicyKey(runtime, provider), candidates.length)) return;
      const blocked = (c: FailoverAccountCandidate) => (c.cachedRemainingPercent ?? 1) <= 0
        || this.isAccountCoolingDown(runtime, provider, c.id, scopeKey);
      if (!blocked(current)) return;
      if (candidates.some(c => c.id === active && !blocked(c))) return active;
      const target = this.selectBestCandidate({ ...input, candidates, scopeKey, excludeAccountId: id });
      if (!target) return;
      await adapter.switchToAccount(target.id, undefined, provider);
      return target.id;
    });
  }

  /**
   * 单飞并发锁处理限流切号：
   * - 按 `runtime:providerId` 串行化切换，若 `failedAccountId` 已被先到请求切走且当前活跃号健康，直接复用不再跳号；
   * - 全号均冷却时返回最先恢复账号与预计时间。
   */
  async handleRateLimitFailure(input: {
    runtime: AccountFailoverRuntime;
    providerConfigId?: string;
    failedAccountId: string;
    parsed: Extract<ParsedQuotaWaitResult, { matched: true }>;
    recordOnly?: boolean;
  }): Promise<AccountFailoverHandleResult> {
    const key = this.lockKey(input.runtime, input.providerConfigId);
    return this.withLock(key, async () => {
      const adapter = this.adapters.get(key)
        ?? (input.runtime === "codex" ? this.adapters.get(this.lockKey("codex", "default")) : undefined);
      const nowMs = this.now();
      this.pruneExpiredCooldowns(nowMs);
      const normalizedProvider = normalizeFailoverProviderId(input.runtime, input.providerConfigId);
      const policyKey = buildFailoverPolicyKey(input.runtime, input.providerConfigId);

      const candidates = adapter ? adapter.getCandidates(input.parsed.scopeKey, normalizedProvider) : [];
      const failedCandidate = candidates.find((c) => c.id === input.failedAccountId);
      const fromAccountLabel = formatFailoverAccountLabel(failedCandidate, input.failedAccountId);
      const loggedInCandidates = candidates.filter((c) => c.hasCredentials && c.loggedIn !== false);

      const autoEnabled = this.resolveAutoFailoverEnabled(policyKey, loggedInCandidates.length);
      const transient = input.parsed.reason === "transient_failover";
      const scopeKey = input.parsed.scopeKey;
      const currentActiveId = adapter?.getActiveAccountId();
      const previous = this.getBlockingUntilMs(input.runtime, normalizedProvider, input.failedAccountId, scopeKey, nowMs);
      const selected = this.selectBestCandidate({
        runtime: input.runtime, providerConfigId: normalizedProvider, candidates,
        excludeAccountId: input.failedAccountId, scopeKey, nowMs,
      });
      // 临时失败没有可用备号时不写冷却。并发旧轮只跟随，不延长既有冷却。
      if (transient && (input.recordOnly || !autoEnabled || !selected || loggedInCandidates.length < 2)) {
        return { action: "disabled", fromAccountId: input.failedAccountId, fromAccountLabel,
          cooldownUntil: new Date(previous ?? nowMs).toISOString(), scopeKey };
      }
      const follow = previous !== undefined || (!!currentActiveId && currentActiveId !== input.failedAccountId);
      const recorded = transient && follow ? { cooldownUntil: new Date(previous ?? nowMs).toISOString() }
        : this.markCooldown({
          runtime: input.runtime, providerConfigId: normalizedProvider, accountId: input.failedAccountId,
          scopeKey, scopeLabel: input.parsed.scopeLabel, windowType: input.parsed.windowType,
          cooldownUntilMs: transient ? nowMs + TRANSIENT_FAILOVER_COOLDOWN_MS : input.parsed.cooldownUntilMs,
          reason: input.parsed.reason, rawWaitText: input.parsed.rawWaitText, source: input.parsed.source,
        });
      const reason = transient ? "本轮执行异常" : "额度受限";
      // 重试耗尽仍记录真实冷却，但不能再切一次默认账号。
      if (input.recordOnly || !adapter || !autoEnabled || loggedInCandidates.length < 2) {
        return {
          action: "disabled",
          fromAccountId: input.failedAccountId,
          fromAccountLabel,
          cooldownUntil: recorded.cooldownUntil,
          scopeKey: input.parsed.scopeKey,
        };
      }


      if (
        currentActiveId
        && currentActiveId !== input.failedAccountId
        && !this.isAccountCoolingDown(
          input.runtime,
          normalizedProvider,
          currentActiveId,
          input.parsed.scopeKey,
          nowMs,
        )
      ) {
        const activeCand = loggedInCandidates.find((c) => c.id === currentActiveId);
        if (activeCand && (activeCand.cachedRemainingPercent ?? 1) > 0) {
          const toAccountLabel = formatFailoverAccountLabel(activeCand, currentActiveId);
          return {
            action: "reused_active",
            fromAccountId: input.failedAccountId,
            fromAccountLabel,
            toAccountId: currentActiveId,
            toAccountLabel,
            cooldownUntil: recorded.cooldownUntil,
            scopeKey: input.parsed.scopeKey,
            message: `${fromAccountLabel} ${reason}，已自动切换至 ${toAccountLabel} 继续`,
          };
        }
      }

      if (selected) {
        await adapter.switchToAccount(selected.id, transient ? undefined : input.failedAccountId, normalizedProvider);
        const toAccountLabel = formatFailoverAccountLabel(selected, selected.id);
        return {
          action: "switched",
          fromAccountId: input.failedAccountId,
          fromAccountLabel,
          toAccountId: selected.id,
          toAccountLabel,
          cooldownUntil: recorded.cooldownUntil,
          scopeKey: input.parsed.scopeKey,
          message: `${fromAccountLabel} ${reason}，已自动切换至 ${toAccountLabel} 继续`,
        };
      }

      const runtimeLabel = input.runtime === "codex" ? "Codex" : "Antigravity";
      let bestAccount: FailoverAccountCandidate | undefined;
      let soonestUntilMs: number | undefined;
      for (const cand of loggedInCandidates) {
        const untilMs = this.getBlockingUntilMs(
          input.runtime,
          normalizedProvider,
          cand.id,
          input.parsed.scopeKey,
          nowMs,
        );
        if (untilMs === undefined) continue;
        if (soonestUntilMs === undefined || untilMs < soonestUntilMs) {
          soonestUntilMs = untilMs;
          bestAccount = cand;
        }
      }
      const fallbackUntilMs = soonestUntilMs ?? Date.parse(recorded.cooldownUntil);
      const nextLabel = formatFailoverAccountLabel(bestAccount ?? failedCandidate, input.failedAccountId);
      const nextAtIso = new Date(fallbackUntilMs).toISOString();
      return {
        action: "all_exhausted",
        fromAccountId: input.failedAccountId,
        fromAccountLabel,
        cooldownUntil: recorded.cooldownUntil,
        nextAvailableAccountId: bestAccount?.id ?? input.failedAccountId,
        nextAvailableAccountLabel: nextLabel,
        nextAvailableAt: nextAtIso,
        scopeKey: input.parsed.scopeKey,
        message: `当前所有 ${runtimeLabel} 账号均已达额度上限，最快可用账号「${nextLabel}」预计 ${formatRecoveryHint(fallbackUntilMs, nowMs)} 恢复`,
      };
    });
  }

  private getBlockingUntilMs(
    runtime: AccountFailoverRuntime,
    providerConfigId: string | undefined,
    accountId: string,
    scopeKey: string,
    nowMs: number,
  ): number | undefined {
    const providerId = normalizeFailoverProviderId(runtime, providerConfigId);
    const targetAccountId = accountId.trim() || "default";
    const targetScope = scopeKey.trim() || "*";
    let maxBlockingMs: number | undefined;
    for (const item of this.cooldowns) {
      if (
        item.runtime !== runtime
        || item.providerConfigId !== providerId
        || item.accountId !== targetAccountId
      ) {
        continue;
      }
      const blocksScope = item.scopeKey === "*" || (targetScope !== "*" && item.scopeKey === targetScope);
      if (!blocksScope) {
        continue;
      }
      const untilMs = Date.parse(item.cooldownUntil);
      if (!Number.isFinite(untilMs) || untilMs <= nowMs) continue;
      if (maxBlockingMs === undefined || untilMs > maxBlockingMs) {
        maxBlockingMs = untilMs;
      }
    }
    return maxBlockingMs;
  }

  private lockKey(runtime: AccountFailoverRuntime, providerConfigId?: string): string {
    return `${runtime}:${normalizeFailoverProviderId(runtime, providerConfigId)}`;
  }

  private async withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.locks.get(key) === tail) {
        this.locks.delete(key);
      }
    }
  }

  private loadFromDisk(): void {
    if (!this.stateFilePath) return;
    try {
      const raw = fs.readFileSync(this.stateFilePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedAccountFailoverStateV1>;
      if (!parsed || parsed.version !== 1) return;
      if (isRecord(parsed.policies)) {
        const loadedPolicies: Record<string, { autoFailoverEnabled?: boolean }> = {};
        for (const [k, v] of Object.entries(parsed.policies)) {
          if (isRecord(v) && typeof v.autoFailoverEnabled === "boolean") {
            loadedPolicies[k] = { autoFailoverEnabled: v.autoFailoverEnabled };
          }
        }
        this.policies = loadedPolicies;
      }
      if (Array.isArray(parsed.cooldowns)) {
        const nowMs = this.now();
        this.cooldowns = parsed.cooldowns.filter((item): item is AccountFailoverCooldownEntry => {
          if (!item || typeof item !== "object") return false;
          if (item.runtime !== "codex" && item.runtime !== "antigravity") return false;
          if (typeof item.accountId !== "string" || !item.accountId.trim()) return false;
          if (typeof item.scopeKey !== "string" || !item.scopeKey.trim()) return false;
          const untilMs = Date.parse(item.cooldownUntil);
          return Number.isFinite(untilMs) && untilMs > nowMs;
        });
      }
    } catch {
      // 文件不存在或损坏时从空状态初始化。
    }
  }

  private persistToDisk(): void {
    if (!this.stateFilePath) return;
    const payload: PersistedAccountFailoverStateV1 = {
      version: 1,
      policies: this.policies,
      cooldowns: this.cooldowns,
      updatedAt: new Date(this.now()).toISOString(),
    };
    const tempPath = `${this.stateFilePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
    try {
      fs.mkdirSync(path.dirname(this.stateFilePath), { recursive: true });
      fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(tempPath, this.stateFilePath);
    } catch {
      try { fs.rmSync(tempPath, { force: true }); } catch { /* ignore */ }
    }
  }
}
