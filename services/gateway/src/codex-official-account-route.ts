import { isAccountPriority } from "./account-failover-coordinator.js";
import { CodexAppServerTransientError } from "./codex-app-server-client.js";
import type {
  CodexOfficialAccountState,
  CodexOfficialPendingLogin,
  StartCodexOfficialLoginOptions,
} from "./codex-official-account-service.js";

const ACCOUNT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

interface AccountRuntime {
  assertCanChangeProvider(providerId: string): void;
  assertCanManageOfficialAccount?(providerId: string, action: "login" | "logout", accountId?: string): void;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
}

interface CodexOfficialAccountHandler {
  getStatus(providerId: string): Promise<CodexOfficialAccountState>;
  startLogin(providerId: string, options?: StartCodexOfficialLoginOptions): Promise<CodexOfficialPendingLogin>;
  cancelLogin(providerId: string, loginId: string): Promise<void>;
  setAccountPriority?(accountId: string, priority: number | null): void;
  setAccountLabel(label: string, accountId?: string): { accountId: string; accountLabel?: string };
  switchAccount(providerId: string, accountId: string): Promise<CodexOfficialAccountState>;
  removeAccount(providerId: string, accountId: string): Promise<CodexOfficialAccountState>;
  setAutoFailoverEnabled?(providerId: string, enabled: boolean): Promise<CodexOfficialAccountState>;
  clearAccountCooldown?(
    providerId: string,
    accountId: string,
    scopeKey?: string,
  ): Promise<CodexOfficialAccountState>;
  logout(providerId: string, accountId?: string): Promise<CodexOfficialAccountState>;
}

const OFFICIAL_CODEX_ERRORS: Array<{
  pattern: RegExp;
  statusCode: number;
  error: string;
  message: string;
}> = [
  {
    pattern: /session_provider_config_disabled/,
    statusCode: 409,
    error: "codex_provider_disabled",
    message: "官方 Codex 未启用，请先启用并保存配置后再试。",
  },
  {
    pattern: /runtime_busy|runtime_changing/,
    statusCode: 409,
    error: "codex_provider_runtime_busy",
    message: "官方 Codex 正在使用，请结束当前任务后再修改登录状态。",
  },
  {
    pattern: /codex_not_installed|\bENOENT\b/i,
    statusCode: 503,
    error: "codex_not_installed",
    message: "未安装 Codex 运行时，请先在 Provider 页面安装后重试。",
  },
  {
    pattern: /codex_provider_runtime_capacity/,
    statusCode: 503,
    error: "codex_provider_runtime_capacity",
    message: "运行中的 Codex 实例已达上限，请结束空闲会话后重试。",
  },
  {
    pattern: /codex_provider_port_in_use/,
    statusCode: 502,
    error: "codex_provider_port_in_use",
    message: "官方 Codex 运行端口被占用，请检查端口冲突后重试。",
  },
  {
    pattern: /official_codex_login_response_invalid/,
    statusCode: 502,
    error: "official_codex_login_response_invalid",
    message: "官方登录返回了无效的授权信息，请重试。",
  },
  {
    pattern: /codex_account_limit_reached/,
    statusCode: 409,
    error: "codex_account_limit_reached",
    message: "Codex 官方账号槽位已达上限（最多 64 个），请先移除闲置账号后再试。",
  },
  {
    pattern: /codex_account_not_found/,
    statusCode: 404,
    error: "codex_account_not_found",
    message: "指定的 Codex 官方账号槽位不存在。",
  },
  {
    pattern: /codex_default_account_cannot_remove/,
    statusCode: 400,
    error: "codex_default_account_cannot_remove",
    message: "默认账号槽位不可移除，请使用退出登录清理凭据。",
  },
  {
    pattern: /codex_account_id_invalid/,
    statusCode: 400,
    error: "codex_account_id_invalid",
    message: "账号 ID 无效。",
  },
  {
    pattern: /codex_login_mode_invalid/,
    statusCode: 400,
    error: "codex_login_mode_invalid",
    message: "登录模式无效，仅支持 active、current 或 new。",
  },
  {
    pattern: /codex_account_persist_failed/,
    statusCode: 500,
    error: "codex_account_persist_failed",
    message: "无法保存账号设置，请检查数据目录的写入权限和可用空间。",
  },
  {
    pattern: /codex_account_label_invalid/,
    statusCode: 400,
    error: "codex_account_label_invalid",
    message: "账号备注需为单行文本且不超过 64 个字符。",
  },
];

function mapOfficialCodexAccountError(error: unknown): { statusCode: number; body: Record<string, unknown> } {
  if (error instanceof CodexAppServerTransientError && error.kind === "timeout") {
    return {
      statusCode: 504,
      body: { error: "official_codex_account_timeout", message: "官方 Codex 服务响应超时，请稍后重试。" },
    };
  }
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? "");
  for (const entry of OFFICIAL_CODEX_ERRORS) {
    if (entry.pattern.test(text)) {
      return { statusCode: entry.statusCode, body: { error: entry.error, message: entry.message } };
    }
  }
  if (/超时|timeout/i.test(text)) {
    return {
      statusCode: 504,
      body: { error: "official_codex_account_timeout", message: "官方 Codex 服务响应超时，请稍后重试。" },
    };
  }
  return {
    statusCode: 502,
    body: { error: "official_codex_account_unavailable", message: "官方登录暂不可用，请稍后重试。" },
  };
}

function parseOptionalAccountId(value: unknown): { ok: true; accountId?: string } | { ok: false } {
  if (value === undefined) return { ok: true };
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (!trimmed || !ACCOUNT_ID_PATTERN.test(trimmed)) return { ok: false };
  return { ok: true, accountId: trimmed };
}

function parseRequiredAccountId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return ACCOUNT_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

export async function handleOfficialCodexAccountRoute(input: {
  method: string; pathname: string; readBody?: () => Promise<unknown>;
}, dependencies: {
  getProvider: (id: string) => { type: string; enabled?: boolean } | undefined;
  runtime?: AccountRuntime;
  accountService?: CodexOfficialAccountHandler;
}): Promise<{ statusCode: number; body: Record<string, unknown> } | undefined> {
  const match = input.pathname.match(
    /^\/providers\/([^/]+)\/codex-account(?:\/(login|cancel|logout|label|priority|switch|remove|auto-failover|clear-cooldown))?$/,
  );
  if (!match) return undefined;
  let id: string;
  try {
    id = decodeURIComponent(match[1]!);
  } catch {
    return { statusCode: 404, body: { error: "provider_not_found" } };
  }
  const provider = dependencies.getProvider(id);
  if (!provider) return { statusCode: 404, body: { error: "provider_not_found" } };
  if (provider.type !== "codex") return { statusCode: 400, body: { error: "official_codex_provider_required", message: "此操作仅用于官方 Codex。" } };
  const action = match[2];
  const accountService = dependencies.accountService;
  const runtime = dependencies.runtime;

  try {
    if (provider.enabled === false) throw new Error("session_provider_config_disabled");

    if (input.method === "GET" && !action) {
      if (accountService) {
        const status = await accountService.getStatus(id);
        return { statusCode: 200, body: status as unknown as Record<string, unknown> };
      }
      const response = await runtime!.request("account/read", { providerConfigId: id, refreshToken: false }) as {
        account?: { type?: string; email?: string; planType?: string } | null;
      };
      // 只返回登录状态，不能把未来协议新增的 token 等字段透传到客户端。
      return { statusCode: 200, body: { loggedIn: Boolean(response.account), accountType: response.account?.type,
        email: response.account?.email, planType: response.account?.planType } };
    }
    if (input.method !== "POST" || !action) return { statusCode: 405, body: { error: "method_not_allowed" } };

    if (action === "login") {
      if (accountService) {
        const body = await input.readBody?.() as {
          mode?: unknown;
          accountId?: unknown;
          accountLabel?: unknown;
        } | undefined;
        if (body?.mode !== undefined && body.mode !== "active" && body.mode !== "current" && body.mode !== "new") {
          throw new Error("codex_login_mode_invalid");
        }
        const parsedId = parseOptionalAccountId(body?.accountId);
        if (!parsedId.ok) throw new Error("codex_account_id_invalid");
        const login = await accountService.startLogin(id, {
          ...(body?.mode ? { mode: body.mode as "active" | "current" | "new" } : {}),
          ...(parsedId.accountId ? { accountId: parsedId.accountId } : {}),
          ...(typeof body?.accountLabel === "string" ? { accountLabel: body.accountLabel } : {}),
        });
        return { statusCode: 200, body: login as unknown as Record<string, unknown> };
      }
      (runtime!.assertCanManageOfficialAccount ?? runtime!.assertCanChangeProvider)
        .call(runtime, id, "login");
      const response = await runtime!.request("account/login/start", { providerConfigId: id, type: "chatgptDeviceCode" }) as {
        type: string; loginId: string; verificationUrl: string; userCode: string;
      };
      const url = new URL(response.verificationUrl);
      if (response.type !== "chatgptDeviceCode" || url.protocol !== "https:" || url.hostname !== "auth.openai.com"
        || !response.loginId || !response.userCode) throw new Error("official_codex_login_response_invalid");
      return { statusCode: 200, body: { loginId: response.loginId, verificationUrl: response.verificationUrl, userCode: response.userCode } };
    }

    if (action === "cancel") {
      const body = await input.readBody?.() as { loginId?: unknown } | undefined;
      if (typeof body?.loginId !== "string" || !body.loginId.trim() || body.loginId.length > 128) {
        return { statusCode: 400, body: { error: "invalid_login_id", message: "登录授权信息已失效。" } };
      }
      if (accountService) {
        await accountService.cancelLogin(id, body.loginId);
      } else {
        await runtime!.request("account/login/cancel", { providerConfigId: id, loginId: body.loginId });
      }
      return { statusCode: 200, body: { ok: true } };
    }

    if (action === "label") {
      if (!accountService) {
        return { statusCode: 501, body: { error: "codex_multi_account_unsupported" } };
      }
      const body = await input.readBody?.() as { accountLabel?: unknown; accountId?: unknown } | undefined;
      const raw = typeof body?.accountLabel === "string" ? body.accountLabel : "";
      const parsedId = parseOptionalAccountId(body?.accountId);
      if (!parsedId.ok) throw new Error("codex_account_id_invalid");
      const result = accountService.setAccountLabel(raw, parsedId.accountId);
      return { statusCode: 200, body: { ok: true, ...result } };
    }

    if (action === "priority") {
      if (!accountService?.setAccountPriority) {
        return { statusCode: 501, body: { error: "codex_multi_account_unsupported" } };
      }
      const body = await input.readBody?.() as { accountId?: unknown; priority?: unknown } | undefined;
      const accountId = parseRequiredAccountId(body?.accountId);
      if (!accountId) throw new Error("codex_account_id_invalid");
      const priority = body?.priority;
      if (priority !== null && !isAccountPriority(priority)) {
        return { statusCode: 400, body: { error: "codex_account_priority_invalid", message: "优先级应为 0 到 1000 的整数，或传 null 恢复默认。" } };
      }
      accountService.setAccountPriority(accountId, priority);
      return { statusCode: 200, body: { ok: true, accountId, priority } };
    }

    if (action === "switch") {
      if (!accountService) {
        return { statusCode: 501, body: { error: "codex_multi_account_unsupported" } };
      }
      const body = await input.readBody?.() as { accountId?: unknown } | undefined;
      const accountId = parseRequiredAccountId(body?.accountId);
      if (!accountId) throw new Error("codex_account_id_invalid");
      const status = await accountService.switchAccount(id, accountId);
      return { statusCode: 200, body: { ok: true, ...(status as unknown as Record<string, unknown>) } };
    }

    if (action === "remove") {
      if (!accountService) {
        return { statusCode: 501, body: { error: "codex_multi_account_unsupported" } };
      }
      const body = await input.readBody?.() as { accountId?: unknown } | undefined;
      const accountId = parseRequiredAccountId(body?.accountId);
      if (!accountId) throw new Error("codex_account_id_invalid");
      const status = await accountService.removeAccount(id, accountId);
      return { statusCode: 200, body: { ok: true, ...(status as unknown as Record<string, unknown>) } };
    }

    if (action === "auto-failover") {
      if (!accountService?.setAutoFailoverEnabled) {
        return { statusCode: 501, body: { error: "codex_multi_account_unsupported" } };
      }
      const body = await input.readBody?.() as { enabled?: unknown } | undefined;
      if (typeof body?.enabled !== "boolean") {
        return { statusCode: 400, body: { error: "invalid_request", message: "enabled 必须为布尔值。" } };
      }
      const status = await accountService.setAutoFailoverEnabled(id, body.enabled);
      return { statusCode: 200, body: { ok: true, ...(status as unknown as Record<string, unknown>) } };
    }

    if (action === "clear-cooldown") {
      if (!accountService?.clearAccountCooldown) {
        return { statusCode: 501, body: { error: "codex_multi_account_unsupported" } };
      }
      const body = await input.readBody?.() as { accountId?: unknown; scopeKey?: unknown } | undefined;
      const accountId = parseRequiredAccountId(body?.accountId);
      if (!accountId) throw new Error("codex_account_id_invalid");
      const scopeKey = typeof body?.scopeKey === "string" && body.scopeKey.trim()
        ? body.scopeKey.trim().slice(0, 64)
        : undefined;
      const status = await accountService.clearAccountCooldown(id, accountId, scopeKey);
      return { statusCode: 200, body: { ok: true, ...(status as unknown as Record<string, unknown>) } };
    }

    if (accountService) {
      const body = await input.readBody?.() as { accountId?: unknown } | undefined;
      const parsedId = parseOptionalAccountId(body?.accountId);
      if (!parsedId.ok) throw new Error("codex_account_id_invalid");
      const status = await accountService.logout(id, parsedId.accountId);
      return { statusCode: 200, body: { ok: true, ...(status as unknown as Record<string, unknown>) } };
    }

    (runtime!.assertCanManageOfficialAccount ?? runtime!.assertCanChangeProvider)
      .call(runtime, id, "logout");
    await runtime!.request("account/logout", { providerConfigId: id });
    return { statusCode: 200, body: { ok: true } };
  } catch (error) {
    return mapOfficialCodexAccountError(error);
  }
}
