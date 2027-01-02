import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildFailoverPolicyKey,
  isAccountPriority,
  type AccountCooldownView,
  type AccountFailoverCoordinator,
  type FailoverAccountCandidate,
} from "./account-failover-coordinator.js";
import type { GatewayCodexRateLimit } from "./codex-account-service.js";

const DEFAULT_ACCOUNT_ID = "default";
const MAX_ACCOUNT_SLOTS = 64;
const MAX_ACCOUNT_LABEL_LENGTH = 64;
const MAX_AUTH_FILE_BYTES = 256 * 1024;
const MAX_SUBSCRIPTION_CACHE_ENTRIES = 128;
const LOGIN_SESSION_TTL_MS = 10 * 60_000;
const ACCOUNT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const OPENAI_AUTH_CLAIM_KEY = "https://api.openai.com/auth";

/**
 * 纯函数：只读解析 Codex `id_token` JWT payload 中的订阅到期时间。
 * - 严禁解析 `access_token`（不包含订阅到期时间）；
 * - 畸形 JWT、缺失字段、非法日期均静默返回 undefined，绝不抛出或泄露 token 原文。
 */
export function parseCodexIdTokenSubscriptionActiveUntil(idToken: unknown): string | undefined {
  if (typeof idToken !== "string") return undefined;
  const trimmed = idToken.trim();
  if (!trimmed) return undefined;
  const parts = trimmed.split(".");
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const rawPayload = Buffer.from(parts[1], "base64url").toString("utf8");
    const payload = JSON.parse(rawPayload) as Record<string, unknown> | null;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
    const authClaim = payload[OPENAI_AUTH_CLAIM_KEY];
    if (!authClaim || typeof authClaim !== "object" || Array.isArray(authClaim)) return undefined;
    const rawUntil = (authClaim as Record<string, unknown>).chatgpt_subscription_active_until;
    if (typeof rawUntil !== "string") return undefined;
    const trimmedUntil = rawUntil.trim();
    if (!trimmedUntil) return undefined;
    const parsedMs = Date.parse(trimmedUntil);
    if (!Number.isFinite(parsedMs) || parsedMs <= 0) return undefined;
    return new Date(parsedMs).toISOString();
  } catch {
    return undefined;
  }
}

export interface CodexOfficialAccountSlot {
  id: string;
  priority?: number;
  label?: string;
  accountLabel?: string;
  email?: string;
  planType?: string;
  accountType?: string;
  /** 仅从 Gateway 受管槽位 auth.json 的 id_token JWT 只读提取的 ISO-8601 UTC 订阅到期时间。 */
  subscriptionActiveUntil?: string;
  isDefault: boolean;
  isActive: boolean;
  loggedIn: boolean;
  hasCredentials: boolean;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  cooldown?: AccountCooldownView;
}

export interface CodexOfficialPendingLogin {
  loginId: string;
  verificationUrl: string;
  userCode: string;
  accountId: string;
  mode: "active" | "new";
}

export interface CodexOfficialAccountState {
  loggedIn: boolean;
  accountType?: string;
  email?: string;
  planType?: string;
  accountLabel?: string;
  /** 当前激活槽位的订阅到期时间（ISO-8601 UTC，缺失时省略该键）。 */
  subscriptionActiveUntil?: string;
  activeAccountId: string;
  autoFailoverEnabled: boolean;
  accounts: CodexOfficialAccountSlot[];
  pendingLogin: CodexOfficialPendingLogin | null;
}

export interface StartCodexOfficialLoginOptions {
  mode?: "active" | "current" | "new";
  accountId?: string;
  accountLabel?: string;
}

export interface CodexOfficialAccountSlotMeta {
  id: string;
  priority?: number;
  label?: string;
  email?: string;
  planType?: string;
  accountType?: string;
  isDefault: boolean;
  hasCredentials: boolean;
  createdAt: string;
  lastUsedAt?: string;
  updatedAt: string;
}

interface CodexOfficialAccountMetadataV1 {
  version: 1;
  activeAccountId: string;
  manualSwitchRevision?: string;
  accounts: CodexOfficialAccountSlotMeta[];
  updatedAt: string;
}

interface PendingCodexLoginSession extends CodexOfficialPendingLogin {
  providerId: string;
  expiresAtMs: number;
  initialLabel?: string;
  previousHasCredentials: boolean;
  completedByNotification?: boolean;
}

export interface CodexOfficialRuntimeBridge {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  assertCanManageOfficialAccount?(
    providerId: string,
    action: "login" | "logout",
    accountId?: string,
  ): void;
  assertCanChangeProvider?(providerId: string): void;
  disposeAccountRuntime?(providerId: string, accountId?: string): Promise<void>;
  getProviderHomePath?(providerId: string, accountId?: string): string;
  onNotification?(listener: (message: { method: string; params?: Record<string, unknown> }) => void): () => void;
}

export interface CodexOfficialAccountServiceOptions {
  metadataFilePath?: string;
  runtime: CodexOfficialRuntimeBridge;
  onAuthChanged?: (event: "login" | "logout" | "switch", cacheOnly?: boolean) => void;
  now?: () => number;
  failoverCoordinator?: AccountFailoverCoordinator;
  getCachedSlotRateLimits?: (providerId: string, accountId: string) => readonly GatewayCodexRateLimit[] | undefined;
  refreshFailedSlotRateLimits?: (providerId: string, accountId: string) => void;
}

/**
 * 单官方 Codex 多账号槽位管理器：
 * - `default` 槽位直接继承 `codex-providers/<officialId>`，零迁移兼容老版本；
 * - 新增账号槽位隔离在 `codex-providers/<officialId>__<accountId>` 各自独立 `CODEX_HOME`；
 * - 元数据落盘于 `codex-official-accounts.json`（0600 原子写），最多支持 64 个槽位。
 */
export class CodexOfficialAccountService {
  private accounts: CodexOfficialAccountSlotMeta[] = [];
  private activeAccountId = DEFAULT_ACCOUNT_ID;
  private manualSwitchRevision?: string;
  private readonly pendingByProvider = new Map<string, PendingCodexLoginSession>();
  private readonly subscriptionCache = new Map<string, { mtimeMs: number; value?: string }>();
  private readonly unsubscribeNotification?: () => void;
  private failoverCoordinator?: AccountFailoverCoordinator;
  private getCachedSlotRateLimits?: (providerId: string, accountId: string) => readonly GatewayCodexRateLimit[] | undefined;
  private refreshFailedSlotRateLimits?: (providerId: string, accountId: string) => void;
  private stopped = false;

  constructor(private readonly options: CodexOfficialAccountServiceOptions) {
    this.failoverCoordinator = options.failoverCoordinator;
    this.getCachedSlotRateLimits = options.getCachedSlotRateLimits;
    this.refreshFailedSlotRateLimits = options.refreshFailedSlotRateLimits;
    this.loadMetadataFromDisk();
    this.unsubscribeNotification = options.runtime.onNotification?.((message) => {
      if (message.method !== "account/login/completed") return;
      const providerId = typeof message.params?.providerConfigId === "string"
        ? message.params.providerConfigId
        : undefined;
      if (!providerId) return;
      const pending = this.pendingByProvider.get(providerId);
      if (!pending) return;
      const eventAccountId = typeof message.params?.codexAccountId === "string" && message.params.codexAccountId.trim()
        ? message.params.codexAccountId.trim()
        : DEFAULT_ACCOUNT_ID;
      if (eventAccountId !== pending.accountId) return;
      const eventLoginId = typeof message.params?.loginId === "string" ? message.params.loginId : undefined;
      if (eventLoginId && eventLoginId !== pending.loginId) return;
      if (message.params?.success === false) {
        this.clearPendingLogin(providerId, true);
        return;
      }
      pending.completedByNotification = true;
    });
  }

  /**
   * 按 mtimeMs 轻缓存只读读取 Gateway 受管槽位 `auth.json` 中的订阅到期时间（永不读 `~/.codex/auth.json`）。
   * 仅当 auth_mode 非 apikey 且存在合法 `tokens.id_token` 时返回规范化 ISO-8601 UTC 字符串。
   */
  getSlotSubscriptionActiveUntil(
    providerId: string,
    accountId?: string,
    accountType?: string,
  ): string | undefined {
    if (accountType && accountType !== "chatgpt") return undefined;
    const homePath = this.options.runtime.getProviderHomePath?.(providerId, accountId ?? DEFAULT_ACCOUNT_ID);
    if (!homePath) return undefined;
    const authPath = path.join(homePath, "auth.json");
    try {
      const stat = fs.statSync(authPath);
      if (!stat.isFile() || stat.size > MAX_AUTH_FILE_BYTES) {
        this.subscriptionCache.delete(authPath);
        return undefined;
      }
      const cached = this.subscriptionCache.get(authPath);
      if (cached && cached.mtimeMs === stat.mtimeMs) {
        return cached.value;
      }
      const raw = fs.readFileSync(authPath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, unknown> | null;
      let value: string | undefined;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.auth_mode !== "apikey") {
        const tokens = parsed.tokens;
        if (tokens && typeof tokens === "object" && !Array.isArray(tokens)) {
          value = parseCodexIdTokenSubscriptionActiveUntil((tokens as Record<string, unknown>).id_token);
        }
      }
      if (this.subscriptionCache.size >= MAX_SUBSCRIPTION_CACHE_ENTRIES && !this.subscriptionCache.has(authPath)) {
        const oldestKey = this.subscriptionCache.keys().next().value;
        if (oldestKey) this.subscriptionCache.delete(oldestKey);
      }
      this.subscriptionCache.set(authPath, { mtimeMs: stat.mtimeMs, ...(value ? { value } : {}) });
      return value;
    } catch {
      this.subscriptionCache.delete(authPath);
      return undefined;
    }
  }

  getActiveAccountId(): string {
    return this.activeAccountId;
  }

  getManualSwitchRevision(): string | undefined {
    return this.findSlot(this.activeAccountId)?.hasCredentials ? this.manualSwitchRevision : undefined;
  }

  /** 绑定切号协调器与只读额度缓存读取器（用于打破启动期循环依赖）。 */
  setFailoverSupport(support: {
    coordinator?: AccountFailoverCoordinator;
    getCachedSlotRateLimits?: (providerId: string, accountId: string) => readonly GatewayCodexRateLimit[] | undefined;
    refreshFailedSlotRateLimits?: (providerId: string, accountId: string) => void;
  }): void {
    if (support.coordinator) this.failoverCoordinator = support.coordinator;
    if (support.getCachedSlotRateLimits) this.getCachedSlotRateLimits = support.getCachedSlotRateLimits;
    if (support.refreshFailedSlotRateLimits) this.refreshFailedSlotRateLimits = support.refreshFailedSlotRateLimits;
  }

  /** 零阻塞构建当前 provider 下的切号候选池（严禁同步探测远端额度）。 */
  getFailoverCandidates(providerId: string): FailoverAccountCandidate[] {
    this.ensureDefaultSlot();
    return this.accounts.map((slot) => {
      const rateLimits = this.getCachedSlotRateLimits?.(providerId, slot.id);
      let cachedRemainingPercent: number | undefined;
      if (rateLimits && rateLimits.length > 0) {
        let minRemaining: number | undefined;
        for (const limit of rateLimits) {
          for (const win of [limit.primary, limit.secondary]) {
            if (!win || typeof win.usedPercent !== "number" || !Number.isFinite(win.usedPercent)) continue;
            if (win.resetsAt && (win.resetsAt > 1e12 ? win.resetsAt : win.resetsAt * 1000) <= this.now()) continue;
            const rem = Math.max(0, Math.min(100, 100 - win.usedPercent));
            if (minRemaining === undefined || rem < minRemaining) minRemaining = rem;
          }
        }
        cachedRemainingPercent = minRemaining;
      }
      return {
        id: slot.id,
        ...(slot.label ? { label: slot.label } : slot.email ? { label: slot.email } : {}),
        hasCredentials: slot.hasCredentials,
        loggedIn: slot.hasCredentials,
        ...(slot.priority !== undefined ? { priority: slot.priority } : {}),
        ...(slot.lastUsedAt ? { lastUsedAt: slot.lastUsedAt } : {}),
        ...(cachedRemainingPercent !== undefined ? { cachedRemainingPercent } : {}),
      };
    });
  }

  /** 供自动切号协调器调用的快切通道：同步更新激活槽位并异步刷新旧受限号缓存。 */
  switchAccountForFailover(providerId: string, targetAccountId: string, failedAccountId?: string): void {
    this.ensureDefaultSlot();
    const target = this.findSlot(normalizeAccountId(targetAccountId));
    if (!target) {
      throw new Error("codex_account_not_found");
    }
    const changed = this.activeAccountId !== target.id;
    if (changed) this.manualSwitchRevision = undefined;
    this.activeAccountId = target.id;
    const nowIso = new Date(this.now()).toISOString();
    target.lastUsedAt = nowIso;
    target.updatedAt = nowIso;
    this.persistMetadata();
    this.failoverCoordinator?.clearCooldown("codex", providerId, target.id);
    if (changed) {
      this.options.onAuthChanged?.("switch", !failedAccountId);
    }
    if (failedAccountId && failedAccountId !== target.id) {
      this.refreshFailedSlotRateLimits?.(providerId, failedAccountId);
    }
  }

  async setAutoFailoverEnabled(providerId: string, enabled: boolean): Promise<CodexOfficialAccountState> {
    if (this.stopped) throw new Error("codex_account_closed");
    this.failoverCoordinator?.setAutoFailoverEnabled(
      buildFailoverPolicyKey("codex", providerId),
      enabled,
    );
    return this.getStatus(providerId);
  }

  async clearAccountCooldown(
    providerId: string,
    rawAccountId: string,
    scopeKey?: string,
  ): Promise<CodexOfficialAccountState> {
    if (this.stopped) throw new Error("codex_account_closed");
    const targetId = normalizeAccountId(rawAccountId);
    if (!this.findSlot(targetId)) {
      throw new Error("codex_account_not_found");
    }
    this.failoverCoordinator?.clearCooldown("codex", providerId, targetId, scopeKey);
    return this.getStatus(providerId);
  }

  /** 返回当前所有已登记槽位（激活槽位排在最前），供多账号额度聚合使用。 */
  listSlotsActiveFirst(): CodexOfficialAccountSlotMeta[] {
    this.ensureDefaultSlot();
    return [...this.accounts].sort((a, b) => {
      if (a.id === this.activeAccountId && b.id !== this.activeAccountId) return -1;
      if (b.id === this.activeAccountId && a.id !== this.activeAccountId) return 1;
      return 0;
    });
  }

  /** 同步单槽位实时探测到的账号信息（邮箱/套餐/登录态），变化时原子落盘。 */
  recordSlotAccountInfo(
    accountId: string,
    info: { loggedIn: boolean; email?: string; planType?: string; accountType?: string },
  ): void {
    const slot = this.findSlot(accountId.trim() || DEFAULT_ACCOUNT_ID);
    if (!slot) return;
    const email = sanitizeText(info.email, 256);
    const planType = sanitizeText(info.planType, 64);
    const accountType = sanitizeText(info.accountType, 64);
    const changed = slot.hasCredentials !== info.loggedIn
      || (info.loggedIn && ((email !== undefined && slot.email !== email)
        || (planType !== undefined && slot.planType !== planType)
        || (accountType !== undefined && slot.accountType !== accountType)))
      || (!info.loggedIn && (slot.email !== undefined || slot.planType !== undefined || slot.accountType !== undefined));
    if (!changed) return;
    slot.hasCredentials = info.loggedIn;
    if (info.loggedIn) {
      if (email !== undefined) slot.email = email;
      if (planType !== undefined) slot.planType = planType;
      if (accountType !== undefined) slot.accountType = accountType;
    } else {
      slot.email = undefined;
      slot.planType = undefined;
      slot.accountType = undefined;
    }
    slot.updatedAt = new Date(this.now()).toISOString();
    this.persistMetadata();
  }

  async getStatus(providerId: string): Promise<CodexOfficialAccountState> {
    this.expireStalePendingLogins();
    this.ensureDefaultSlot();

    const pending = this.pendingByProvider.get(providerId);
    let probedActiveAccount: { account?: { type?: string; email?: string; planType?: string } | null } | undefined;

    if (pending) {
      const pendingRead = await this.options.runtime.request("account/read", {
        providerConfigId: providerId,
        codexAccountId: pending.accountId,
        refreshToken: false,
      }) as { account?: { type?: string; email?: string; planType?: string } | null };

      if (pending.accountId === this.activeAccountId) {
        probedActiveAccount = pendingRead;
      }

      const shouldCommit = Boolean(pendingRead.account)
        && (pending.completedByNotification || pending.mode === "new" || !pending.previousHasCredentials);
      if (shouldCommit) {
        this.commitPendingLogin(providerId, pending, pendingRead.account!);
      }
    }

    const activeSlot = this.ensureDefaultSlot();
    if (!probedActiveAccount || activeSlot.id !== pending?.accountId) {
      probedActiveAccount = await this.options.runtime.request("account/read", {
        providerConfigId: providerId,
        codexAccountId: activeSlot.id,
        refreshToken: false,
      }) as { account?: { type?: string; email?: string; planType?: string } | null };
    }

    const account = probedActiveAccount.account;
    const loggedIn = Boolean(account);
    this.recordSlotAccountInfo(activeSlot.id, {
      loggedIn,
      email: account?.email,
      planType: account?.planType,
      accountType: account?.type,
    });

    const refreshedActive = this.ensureDefaultSlot();
    const activePending = this.pendingByProvider.get(providerId);
    return this.buildState(providerId, refreshedActive, loggedIn, account ?? undefined, activePending);
  }

  async startLogin(
    providerId: string,
    options: StartCodexOfficialLoginOptions = {},
  ): Promise<CodexOfficialPendingLogin> {
    if (this.stopped) throw new Error("codex_account_closed");
    this.expireStalePendingLogins();
    this.ensureDefaultSlot();

    const rawMode = options.mode ?? "active";
    if (rawMode !== "active" && rawMode !== "current" && rawMode !== "new") {
      throw new Error("codex_login_mode_invalid");
    }
    const mode: "active" | "new" = rawMode === "new" ? "new" : "active";
    const initialLabel = options.accountLabel !== undefined
      ? normalizeAccountLabel(options.accountLabel)
      : undefined;

    let targetAccountId: string;
    let previousHasCredentials = false;
    if (mode === "new") {
      if (this.accounts.length >= MAX_ACCOUNT_SLOTS) {
        throw new Error("codex_account_limit_reached");
      }
      targetAccountId = this.allocateAccountId();
    } else {
      targetAccountId = options.accountId !== undefined
        ? normalizeAccountId(options.accountId)
        : this.activeAccountId;
      const slot = this.findSlot(targetAccountId);
      if (!slot) {
        throw new Error("codex_account_not_found");
      }
      previousHasCredentials = slot.hasCredentials;
      this.assertManageSlot(providerId, "login", targetAccountId);
    }

    // 同一官方配置只保留 1 个在途授权会话，重启授权前清理未提交的临时槽位目录。
    const prevPending = this.pendingByProvider.get(providerId);
    if (prevPending) {
      await this.options.runtime.request("account/login/cancel", {
        providerConfigId: providerId,
        codexAccountId: prevPending.accountId,
        loginId: prevPending.loginId,
      }).catch(() => undefined);
      await this.clearPendingLoginAsync(providerId, true);
    }

    const response = await this.options.runtime.request("account/login/start", {
      providerConfigId: providerId,
      codexAccountId: targetAccountId,
      type: "chatgptDeviceCode",
    }) as {
      type?: string;
      loginId?: string;
      verificationUrl?: string;
      userCode?: string;
    };

    let url: URL;
    try {
      url = new URL(response.verificationUrl ?? "");
    } catch {
      throw new Error("official_codex_login_response_invalid");
    }
    if (
      response.type !== "chatgptDeviceCode"
      || url.protocol !== "https:"
      || url.hostname !== "auth.openai.com"
      || !response.loginId
      || !response.userCode
    ) {
      throw new Error("official_codex_login_response_invalid");
    }

    const pending: PendingCodexLoginSession = {
      providerId,
      loginId: response.loginId,
      verificationUrl: url.href,
      userCode: response.userCode,
      accountId: targetAccountId,
      mode,
      expiresAtMs: this.now() + LOGIN_SESSION_TTL_MS,
      ...(initialLabel !== undefined ? { initialLabel } : {}),
      previousHasCredentials,
    };
    this.pendingByProvider.set(providerId, pending);

    return {
      loginId: pending.loginId,
      verificationUrl: pending.verificationUrl,
      userCode: pending.userCode,
      accountId: pending.accountId,
      mode: pending.mode,
    };
  }

  async cancelLogin(providerId: string, loginId: string): Promise<void> {
    this.expireStalePendingLogins();
    const pending = this.pendingByProvider.get(providerId);
    const targetAccountId = pending?.accountId ?? this.activeAccountId;
    await this.options.runtime.request("account/login/cancel", {
      providerConfigId: providerId,
      codexAccountId: targetAccountId,
      loginId,
    });
    if (pending && pending.loginId === loginId) {
      await this.clearPendingLoginAsync(providerId, true);
    }
  }

  setAccountLabel(rawLabel: string, accountId?: string): { accountId: string; accountLabel?: string } {
    this.ensureDefaultSlot();
    const targetId = accountId !== undefined ? normalizeAccountId(accountId) : this.activeAccountId;
    const slot = this.findSlot(targetId);
    if (!slot) {
      throw new Error("codex_account_not_found");
    }
    const normalized = normalizeAccountLabel(rawLabel);
    slot.label = normalized;
    slot.updatedAt = new Date(this.now()).toISOString();
    this.persistMetadata();
    return {
      accountId: slot.id,
      ...(normalized ? { accountLabel: normalized } : {}),
    };
  }

  setAccountPriority(rawAccountId: string, priority: number | null): void {
    if (this.stopped) throw new Error("codex_account_closed");
    if (priority !== null && !isAccountPriority(priority)) throw new Error("codex_account_priority_invalid");
    const slot = this.findSlot(normalizeAccountId(rawAccountId));
    if (!slot) throw new Error("codex_account_not_found");
    const updated = { ...slot, updatedAt: new Date(this.now()).toISOString() };
    if (priority === null) delete updated.priority;
    else updated.priority = priority;
    this.commitAccountChange(slot, updated);
  }

  async switchAccount(providerId: string, rawAccountId: string): Promise<CodexOfficialAccountState> {
    if (this.stopped) throw new Error("codex_account_closed");
    this.ensureDefaultSlot();
    const targetId = normalizeAccountId(rawAccountId);
    const target = this.findSlot(targetId);
    if (!target) {
      throw new Error("codex_account_not_found");
    }

    const pending = this.pendingByProvider.get(providerId);
    if (pending) {
      await this.clearPendingLoginAsync(providerId, true);
    }

    const changed = this.activeAccountId !== target.id;
    const nowIso = new Date(this.now()).toISOString();
    this.commitAccountChange(target, { ...target, lastUsedAt: nowIso, updatedAt: nowIso }, changed);
    this.failoverCoordinator?.clearCooldown("codex", providerId, target.id);

    if (changed) {
      this.options.onAuthChanged?.("switch");
    }
    return this.getStatus(providerId);
  }

  async logout(providerId: string, rawAccountId?: string): Promise<CodexOfficialAccountState> {
    if (this.stopped) throw new Error("codex_account_closed");
    this.ensureDefaultSlot();
    const targetId = rawAccountId !== undefined && rawAccountId.trim() !== ""
      ? normalizeAccountId(rawAccountId)
      : this.activeAccountId;
    const target = this.findSlot(targetId);
    if (!target) {
      throw new Error("codex_account_not_found");
    }

    this.assertManageSlot(providerId, "logout", targetId);
    await this.options.runtime.request("account/logout", {
      providerConfigId: providerId,
      codexAccountId: targetId,
    });

    if (targetId === this.activeAccountId) this.manualSwitchRevision = undefined;
    target.hasCredentials = false;
    target.email = undefined;
    target.planType = undefined;
    target.accountType = undefined;
    target.updatedAt = new Date(this.now()).toISOString();
    this.persistMetadata();

    if (targetId !== this.activeAccountId) {
      await this.options.runtime.disposeAccountRuntime?.(providerId, targetId);
    }
    this.options.onAuthChanged?.("logout");
    return this.getStatus(providerId);
  }

  async removeAccount(providerId: string, rawAccountId: string): Promise<CodexOfficialAccountState> {
    if (this.stopped) throw new Error("codex_account_closed");
    this.ensureDefaultSlot();
    const targetId = normalizeAccountId(rawAccountId);
    const index = this.accounts.findIndex((item) => item.id === targetId);
    if (index < 0) {
      throw new Error("codex_account_not_found");
    }
    const target = this.accounts[index]!;
    if (target.isDefault || target.id === DEFAULT_ACCOUNT_ID) {
      throw new Error("codex_default_account_cannot_remove");
    }

    this.assertManageSlot(providerId, "logout", target.id);
    const pending = this.pendingByProvider.get(providerId);
    if (pending?.accountId === target.id) {
      await this.clearPendingLoginAsync(providerId, false);
    }

    await this.options.runtime.disposeAccountRuntime?.(providerId, target.id);
    this.cleanupIsolatedSlotDir(providerId, target.id);

    const wasActive = target.id === this.activeAccountId;
    this.accounts.splice(index, 1);
    if (wasActive) {
      this.manualSwitchRevision = undefined;
      this.activeAccountId = DEFAULT_ACCOUNT_ID;
      this.options.onAuthChanged?.("switch");
    }
    this.persistMetadata();
    return this.getStatus(providerId);
  }

  shutdown(): void {
    this.stopped = true;
    this.unsubscribeNotification?.();
    this.pendingByProvider.clear();
  }

  private assertManageSlot(providerId: string, action: "login" | "logout", accountId: string): void {
    if (this.options.runtime.assertCanManageOfficialAccount) {
      this.options.runtime.assertCanManageOfficialAccount(providerId, action, accountId);
    } else {
      this.options.runtime.assertCanChangeProvider?.(providerId);
    }
  }

  private commitPendingLogin(
    providerId: string,
    pending: PendingCodexLoginSession,
    account: { type?: string; email?: string; planType?: string },
  ): void {
    const nowIso = new Date(this.now()).toISOString();
    const email = sanitizeText(account.email, 256);
    const planType = sanitizeText(account.planType, 64);
    const accountType = sanitizeText(account.type, 64);

    if (pending.mode === "new") {
      let existing = this.findSlot(pending.accountId);
      if (!existing) {
        if (this.accounts.length >= MAX_ACCOUNT_SLOTS) {
          this.pendingByProvider.delete(providerId);
          return;
        }
        existing = {
          id: pending.accountId,
          ...(pending.initialLabel ? { label: pending.initialLabel } : {}),
          ...(email ? { email } : {}),
          ...(planType ? { planType } : {}),
          ...(accountType ? { accountType } : {}),
          isDefault: false,
          hasCredentials: true,
          createdAt: nowIso,
          lastUsedAt: nowIso,
          updatedAt: nowIso,
        };
        this.accounts.push(existing);
      } else {
        existing.hasCredentials = true;
        if (email !== undefined) existing.email = email;
        if (planType !== undefined) existing.planType = planType;
        if (accountType !== undefined) existing.accountType = accountType;
        if (pending.initialLabel !== undefined) existing.label = pending.initialLabel;
        existing.lastUsedAt = nowIso;
        existing.updatedAt = nowIso;
      }
      if (this.activeAccountId !== existing.id) this.manualSwitchRevision = undefined;
      this.activeAccountId = existing.id;
    } else {
      const slot = this.findSlot(pending.accountId) ?? this.ensureDefaultSlot();
      slot.hasCredentials = true;
      if (email !== undefined) slot.email = email;
      if (planType !== undefined) slot.planType = planType;
      if (accountType !== undefined) slot.accountType = accountType;
      if (pending.initialLabel !== undefined) slot.label = pending.initialLabel;
      if (slot.id === this.activeAccountId) slot.lastUsedAt = nowIso;
      slot.updatedAt = nowIso;
    }

    this.pendingByProvider.delete(providerId);
    this.persistMetadata();
    this.options.onAuthChanged?.("login");
  }

  private buildState(
    providerId: string,
    activeSlot: CodexOfficialAccountSlotMeta,
    activeLoggedIn: boolean,
    liveActiveAccount: { type?: string; email?: string; planType?: string } | undefined,
    pending: PendingCodexLoginSession | undefined,
  ): CodexOfficialAccountState {
    const activeEmail = activeLoggedIn ? (sanitizeText(liveActiveAccount?.email, 256) ?? activeSlot.email) : undefined;
    const activePlan = activeLoggedIn ? (sanitizeText(liveActiveAccount?.planType, 64) ?? activeSlot.planType) : undefined;
    const activeType = activeLoggedIn ? (sanitizeText(liveActiveAccount?.type, 64) ?? activeSlot.accountType) : undefined;

    const accounts: CodexOfficialAccountSlot[] = this.accounts.map((slot) => {
      const isActive = slot.id === this.activeAccountId;
      const loggedIn = isActive ? activeLoggedIn : slot.hasCredentials;
      const email = isActive ? activeEmail : (loggedIn ? slot.email : undefined);
      const planType = isActive ? activePlan : (loggedIn ? slot.planType : undefined);
      const accountType = isActive ? activeType : (loggedIn ? slot.accountType : undefined);
      const subscriptionActiveUntil = loggedIn && (!accountType || accountType === "chatgpt")
        ? this.getSlotSubscriptionActiveUntil(providerId, slot.id, accountType)
        : undefined;
      const cooldown = this.failoverCoordinator?.getPrimaryAccountCooldown("codex", providerId, slot.id);
      return {
        id: slot.id,
        ...(slot.label ? { label: slot.label, accountLabel: slot.label } : {}),
        ...(email ? { email } : {}),
        ...(planType ? { planType } : {}),
        ...(accountType ? { accountType } : {}),
        ...(subscriptionActiveUntil ? { subscriptionActiveUntil } : {}),
        isDefault: Boolean(slot.isDefault),
        isActive,
        loggedIn,
        hasCredentials: loggedIn,
        createdAt: slot.createdAt,
        updatedAt: slot.updatedAt,
        ...(slot.priority !== undefined ? { priority: slot.priority } : {}),
        ...(slot.lastUsedAt ? { lastUsedAt: slot.lastUsedAt } : {}),
        ...(cooldown ? { cooldown } : {}),
      };
    });

    const activeSlotView = accounts.find((slot) => slot.id === this.activeAccountId);
    const activeSubscriptionActiveUntil = activeLoggedIn ? activeSlotView?.subscriptionActiveUntil : undefined;

    const loggedInCount = accounts.filter((slot) => slot.loggedIn).length;
    const autoFailoverEnabled = this.failoverCoordinator
      ? this.failoverCoordinator.resolveAutoFailoverEnabled(
          buildFailoverPolicyKey("codex", providerId),
          loggedInCount,
        )
      : loggedInCount >= 2;

    return {
      loggedIn: activeLoggedIn,
      ...(activeType ? { accountType: activeType } : {}),
      ...(activeEmail ? { email: activeEmail } : {}),
      ...(activePlan ? { planType: activePlan } : {}),
      ...(activeSlot.label ? { accountLabel: activeSlot.label } : {}),
      ...(activeSubscriptionActiveUntil ? { subscriptionActiveUntil: activeSubscriptionActiveUntil } : {}),
      activeAccountId: this.activeAccountId,
      autoFailoverEnabled,
      accounts,
      pendingLogin: pending
        ? {
            loginId: pending.loginId,
            verificationUrl: pending.verificationUrl,
            userCode: pending.userCode,
            accountId: pending.accountId,
            mode: pending.mode,
          }
        : null,
    };
  }

  private expireStalePendingLogins(): void {
    const nowMs = this.now();
    for (const [providerId, pending] of this.pendingByProvider) {
      if (pending.expiresAtMs <= nowMs) {
        this.clearPendingLogin(providerId, true);
      }
    }
  }

  private clearPendingLogin(providerId: string, cleanupStaging: boolean): void {
    const pending = this.pendingByProvider.get(providerId);
    if (!pending) return;
    this.pendingByProvider.delete(providerId);
    if (cleanupStaging && pending.mode === "new" && !this.findSlot(pending.accountId)) {
      void this.options.runtime.disposeAccountRuntime?.(providerId, pending.accountId)
        .finally(() => this.cleanupIsolatedSlotDir(providerId, pending.accountId));
    }
  }

  private async clearPendingLoginAsync(providerId: string, cleanupStaging: boolean): Promise<void> {
    const pending = this.pendingByProvider.get(providerId);
    if (!pending) return;
    this.pendingByProvider.delete(providerId);
    if (cleanupStaging && pending.mode === "new" && !this.findSlot(pending.accountId)) {
      await this.options.runtime.disposeAccountRuntime?.(providerId, pending.accountId).catch(() => undefined);
      this.cleanupIsolatedSlotDir(providerId, pending.accountId);
    }
  }

  private cleanupIsolatedSlotDir(providerId: string, accountId: string): void {
    if (!accountId || accountId === DEFAULT_ACCOUNT_ID) return;
    const dir = this.options.runtime.getProviderHomePath?.(providerId, accountId);
    if (!dir) return;
    const expectedSuffix = `${path.sep}${providerId}__${accountId}`;
    if (!path.resolve(dir).endsWith(expectedSuffix)) return;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // 忽略清理异常。
    }
  }

  private loadMetadataFromDisk(): void {
    const nowIso = new Date(this.now()).toISOString();
    const fallbackDefault: CodexOfficialAccountSlotMeta = {
      id: DEFAULT_ACCOUNT_ID,
      isDefault: true,
      hasCredentials: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const filePath = this.options.metadataFilePath;
    if (!filePath) {
      this.accounts = [fallbackDefault];
      this.activeAccountId = DEFAULT_ACCOUNT_ID;
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<CodexOfficialAccountMetadataV1>;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.accounts)) {
        const seen = new Set<string>();
        const loaded: CodexOfficialAccountSlotMeta[] = [];
        for (const item of parsed.accounts) {
          if (!item || typeof item !== "object") continue;
          const id = typeof item.id === "string" ? item.id.trim() : "";
          if (!id || !ACCOUNT_ID_PATTERN.test(id) || seen.has(id)) continue;
          seen.add(id);
          const safeLabel = typeof item.label === "string" ? safeNormalizeAccountLabel(item.label) : undefined;
          const safeEmail = sanitizeText(item.email, 256);
          const safePlan = sanitizeText(item.planType, 64);
          const safeType = sanitizeText(item.accountType, 64);
          loaded.push({
            id,
            ...(isAccountPriority(item.priority) ? { priority: item.priority } : {}),
            ...(safeLabel ? { label: safeLabel } : {}),
            ...(safeEmail ? { email: safeEmail } : {}),
            ...(safePlan ? { planType: safePlan } : {}),
            ...(safeType ? { accountType: safeType } : {}),
            isDefault: id === DEFAULT_ACCOUNT_ID,
            hasCredentials: Boolean(item.hasCredentials),
            createdAt: typeof item.createdAt === "string" && item.createdAt ? item.createdAt : nowIso,
            ...(typeof item.lastUsedAt === "string" && item.lastUsedAt ? { lastUsedAt: item.lastUsedAt } : {}),
            updatedAt: typeof item.updatedAt === "string" && item.updatedAt ? item.updatedAt : nowIso,
          });
          if (loaded.length >= MAX_ACCOUNT_SLOTS) break;
        }
        if (!seen.has(DEFAULT_ACCOUNT_ID)) {
          loaded.unshift(fallbackDefault);
          if (loaded.length > MAX_ACCOUNT_SLOTS) loaded.length = MAX_ACCOUNT_SLOTS;
        }
        this.accounts = loaded;
        const requestedActive = typeof parsed.activeAccountId === "string" ? parsed.activeAccountId.trim() : "";
        this.activeAccountId = this.findSlot(requestedActive) ? requestedActive : DEFAULT_ACCOUNT_ID;
        if (requestedActive === this.activeAccountId && typeof parsed.manualSwitchRevision === "string"
          && /^[a-f0-9-]{36}$/.test(parsed.manualSwitchRevision)) {
          this.manualSwitchRevision = parsed.manualSwitchRevision;
        }
        return;
      }
    } catch {
      // 文件不存在或损坏时初始化默认槽位。
    }
    this.accounts = [fallbackDefault];
    this.activeAccountId = DEFAULT_ACCOUNT_ID;
  }

  /** 显式设置须先完成原子落盘，写入失败时内存与原有会话绑定均保持不变。 */
  private commitAccountChange(slot: CodexOfficialAccountSlotMeta, updated: CodexOfficialAccountSlotMeta, activate = false): void {
    if (!this.accounts.includes(slot)) throw new Error("codex_account_not_found");
    const next = {
      activeAccountId: activate ? slot.id : this.activeAccountId,
      manualSwitchRevision: activate ? randomUUID() : this.manualSwitchRevision,
      accounts: this.accounts.map(item => item === slot ? updated : item),
    };
    this.persistMetadata(next);
    this.activeAccountId = next.activeAccountId;
    this.manualSwitchRevision = next.manualSwitchRevision;
    // 登录、登出等异步操作可能仍持有槽位引用。
    Object.assign(slot, updated);
    if (updated.priority === undefined) delete slot.priority;
  }

  private persistMetadata(change?: Pick<CodexOfficialAccountMetadataV1, "accounts" | "activeAccountId" | "manualSwitchRevision">): void {
    const filePath = this.options.metadataFilePath;
    if (!filePath) return;
    const payload: CodexOfficialAccountMetadataV1 = {
      version: 1,
      activeAccountId: this.activeAccountId,
      manualSwitchRevision: this.manualSwitchRevision,
      accounts: this.accounts,
      ...change,
      updatedAt: new Date(this.now()).toISOString(),
    };
    const tempPath = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tempPath, filePath);
    } catch {
      try { fs.rmSync(tempPath, { force: true }); } catch { /* ignore */ }
      if (change) throw new Error("codex_account_persist_failed");
    }
  }

  private ensureDefaultSlot(): CodexOfficialAccountSlotMeta {
    let slot = this.findSlot(this.activeAccountId) ?? this.findSlot(DEFAULT_ACCOUNT_ID);
    if (!slot) {
      const nowIso = new Date(this.now()).toISOString();
      slot = {
        id: DEFAULT_ACCOUNT_ID,
        isDefault: true,
        hasCredentials: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.accounts.unshift(slot);
      this.activeAccountId = DEFAULT_ACCOUNT_ID;
    }
    return slot;
  }

  private findSlot(accountId: string): CodexOfficialAccountSlotMeta | undefined {
    return this.accounts.find((item) => item.id === accountId);
  }

  private allocateAccountId(): string {
    for (let attempt = 0; attempt < 16; attempt++) {
      const candidate = `acct-${randomUUID().slice(0, 8)}`;
      if (!this.findSlot(candidate)) return candidate;
    }
    return `acct-${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

function normalizeAccountId(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned || !ACCOUNT_ID_PATTERN.test(cleaned)) {
    throw new Error("codex_account_id_invalid");
  }
  return cleaned;
}

function normalizeAccountLabel(raw: string): string | undefined {
  const cleaned = raw.trim();
  if (!cleaned) return undefined;
  if (/[\r\n]/.test(cleaned) || cleaned.length > MAX_ACCOUNT_LABEL_LENGTH) {
    throw new Error("codex_account_label_invalid");
  }
  return cleaned;
}

function safeNormalizeAccountLabel(raw: string): string | undefined {
  try {
    return normalizeAccountLabel(raw);
  } catch {
    return undefined;
  }
}

function sanitizeText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}
