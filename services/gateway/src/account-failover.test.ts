import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AccountFailoverCoordinator,
  buildFailoverPolicyKey,
  hasTurnToolSideEffects,
  classifyTurnSideEffects,
  buildInTurnCheckpointSummary,
  MAX_FAILOVER_RETRIES_PER_TURN,
  type FailoverAccountCandidate,
} from "./account-failover-coordinator.js";
import {
  assessCodexRateLimitsSnapshot,
  DEFAULT_QUOTA_COOLDOWN_MS,
  parseAntigravityQuotaWait,
  parseCodexQuotaWait,
  resolveAntigravityScopeFromModel,
} from "./account-quota-wait-parser.js";
import { handleAntigravityAccountRoute } from "./antigravity-account-route.js";
import { AntigravityAccountService } from "./antigravity-account-service.js";
import { CodexAccountService } from "./codex-account-service.js";
import { handleOfficialCodexAccountRoute } from "./codex-official-account-route.js";
import { filterServerMessageForClient } from "./event-payload-filter.js";
import type { StoredProviderConfig } from "./provider-config.js";
import { buildProviderQuotaSummary } from "./provider-quota-summary-route.js";
import type { RemoteSession } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import { evaluateBotTurnRateLimitFailover } from "./session/bot-turn-failover.js";
import { SessionFailoverController } from "./session/session-failover-controller.js";
import type { SessionManagerContext } from "./session/session-manager-context.js";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rcodex-failover-test-"));
}

function makeSessionOutputEntry(
  seq: number,
  eventType: string,
  jsonPayload?: Record<string, unknown>,
  chunk = "",
): SessionTimelineEntry {
  return {
    seq,
    ts: "2026-12-14T12:00:00.000Z",
    message: {
      type: "session-output",
      sessionId: "sess-1",
      payload: {
        sessionId: "sess-1",
        stream: "event",
        eventType,
        chunk,
        format: "jsonl",
        ...(jsonPayload ? { jsonPayload } : {}),
      },
    },
  };
}

function makeUserInputEntry(seq: number, prompt: string): SessionTimelineEntry {
  return {
    seq,
    ts: "2026-12-14T12:00:00.000Z",
    message: {
      type: "session-user-input",
      sessionId: "sess-1",
      payload: {
        sessionId: "sess-1",
        prompt,
      },
    },
  };
}

test("Codex priority orders eligible accounts before quota, retaining tie breaks and exclusions", () => {
  const coordinator = new AccountFailoverCoordinator();
  coordinator.markCooldown({
    runtime: "codex", accountId: "cooling", scopeKey: "*", scopeLabel: "Codex",
    cooldownUntilMs: Date.now() + 60_000, reason: "quota exceeded", source: "upstream_error",
  });
  const pick = (...slots: Array<Omit<FailoverAccountCandidate, "hasCredentials">>) =>
    coordinator.selectBestCandidate({
      runtime: "codex", excludeAccountId: "failed",
      candidates: slots.map(slot => ({ ...slot, hasCredentials: true })),
    })?.id;
  const pro = { id: "pro", cachedRemainingPercent: 99, priority: 1000 };
  const plus = { id: "plus" };
  assert.equal(pick(pro, plus), "plus");
  assert.equal(pick(pro, { ...plus, priority: 1000 }), "pro");
  assert.equal(pick(pro, { ...plus, priority: 0, cachedRemainingPercent: 0 },
    { id: "failed", priority: 0 }, { id: "logged-out", loggedIn: false, priority: 0 },
    { id: "cooling", priority: 0 }), "pro");
  assert.equal(pick({ ...pro, priority: 500, lastUsedAt: "2026-11-02" },
    { ...plus, cachedRemainingPercent: 99, lastUsedAt: "2026-11-01" }), "plus");
  assert.equal(pick(plus, { id: "peer", priority: 500 }), "plus");
});

test("wait parser: matches Codex/AGY quota waits and separates transient errors", () => {
  const nowMs = Date.parse("2026-12-14T10:00:00.000Z");

  // 1. Codex try again in 1h 20m
  const codexTextMatch = parseCodexQuotaWait({
    errorText: "You've hit your usage limit. Please try again in 1h 20m.",
    codexErrorInfo: "UsageLimitExceeded",
    nowMs,
  });
  assert.equal(codexTextMatch.matched, true);
  if (codexTextMatch.matched) {
    assert.equal(codexTextMatch.scopeKey, "*");
    assert.equal(codexTextMatch.source, "upstream_error");
    assert.equal(codexTextMatch.cooldownUntilMs, nowMs + (80 * 60_000));
  }

  // 2. Codex rateLimits.resetsAt fallback
  const resetAtSec = Math.floor((nowMs + 45 * 60_000) / 1000);
  const codexSnapshotMatch = parseCodexQuotaWait({
    errorText: "Usage limit exceeded",
    rateLimits: [
      {
        limitId: "primary",
        primary: {
          usedPercent: 100,
          resetsAt: resetAtSec,
          windowDurationMinutes: 300,
        },
      },
    ],
    nowMs,
  });
  assert.equal(codexSnapshotMatch.matched, true);
  if (codexSnapshotMatch.matched) {
    assert.equal(codexSnapshotMatch.source, "rate_limit_snapshot");
    assert.equal(codexSnapshotMatch.cooldownUntilMs, resetAtSec * 1000);
  }

  // 3. No explicit wait text -> 5 min default
  const defaultCooldown = parseCodexQuotaWait({
    codexErrorInfo: "UsageLimitExceeded",
    errorText: "Quota exceeded without explicit timestamp",
    nowMs,
  });
  assert.equal(defaultCooldown.matched, true);
  if (defaultCooldown.matched) {
    assert.equal(defaultCooldown.cooldownUntilMs, nowMs + DEFAULT_QUOTA_COOLDOWN_MS);
  }

  // 4. AGY RESOURCE_EXHAUSTED + model group scopeKey
  assert.equal(resolveAntigravityScopeFromModel("gemini-2.5-pro")?.scopeKey, "gemini");
  assert.equal(resolveAntigravityScopeFromModel("claude-sonnet-4-5")?.scopeKey, "claude");

  const agyMatch = parseAntigravityQuotaWait({
    errorText: "RESOURCE_EXHAUSTED: Quota exceeded for quota group. Retry in 25m.",
    model: "claude-sonnet-4-5",
    nowMs,
  });
  assert.equal(agyMatch.matched, true);
  if (agyMatch.matched) {
    assert.equal(agyMatch.scopeKey, "claude");
    assert.equal(agyMatch.cooldownUntilMs, nowMs + 25 * 60_000);
  }

  // 5. Negative exclusions must NEVER match
  const nonQuotaSamples = [
    "HTTP 401 Unauthorized - invalid_api_key",
    "403 Forbidden: login required",
    "context_length_exceeded: maximum context length exceeded",
    "Your prompt is too long for this model",
    "Tool execution failed: permission denied",
    "cancelled", "gateway_restart",
  ];
  const temporary = [
    "Error: ETIMEDOUT while connecting to upstream",
    "ECONNRESET: socket hang up",
    "500 Internal Server Error",
    "502 Bad Gateway",
    "503 Service Unavailable",
    "HTTP 429 Too Many Requests, retry in 5s",
    "Rate limit temporary burst, retry after 12 seconds",
    "status=failed", "stream disconnected", "request timed out", "429 retry after 15s", "overloaded",
  ];
  for (const errorText of temporary) {
    for (const parse of [parseCodexQuotaWait, parseAntigravityQuotaWait]) {
      const parsed = parse({ errorText, nowMs });
      assert.ok(parsed.matched && parsed.reason === "transient_failover", errorText);
      assert.equal(parsed.cooldownUntilMs, nowMs + 60_000);
    }
  }
  for (const sample of nonQuotaSamples) {
    assert.equal(
      parseCodexQuotaWait({ errorText: sample, nowMs }).matched,
      false,
      `Codex parser should reject: ${sample}`,
    );
    assert.equal(
      parseAntigravityQuotaWait({ errorText: sample, model: "gemini-2.5-pro", nowMs }).matched,
      false,
      `AGY parser should reject: ${sample}`,
    );
  }
});

test("coordinator: 0600 atomic persistence, default policy (>=2), O(N) candidate selection, scope isolation & lazy expiry", () => {
  const dir = makeTempDir();
  try {
    const stateFile = path.join(dir, "data", "account-failover-state.json");
    let nowMs = Date.parse("2026-12-14T10:00:00.000Z");

    const coord = new AccountFailoverCoordinator({
      stateFilePath: stateFile,
      now: () => nowMs,
    });

    const codexPolicy = buildFailoverPolicyKey("codex", "official-codex");
    assert.equal(coord.resolveAutoFailoverEnabled(codexPolicy, 1), false);
    assert.equal(coord.resolveAutoFailoverEnabled(codexPolicy, 2), true);
    assert.equal(coord.resolveAutoFailoverEnabled("antigravity", 3), true);

    coord.setAutoFailoverEnabled(codexPolicy, false);
    assert.equal(coord.resolveAutoFailoverEnabled(codexPolicy, 3), false);

    // 0600 file permission check
    const stat = fs.statSync(stateFile);
    assert.equal(stat.mode & 0o777, 0o600);

    // Mark cooldown on gemini scope only for account-a
    coord.markCooldown({
      runtime: "antigravity",
      accountId: "acc-a",
      scopeKey: "gemini",
      scopeLabel: "Gemini",
      cooldownUntilMs: nowMs + 10 * 60_000,
      reason: "quota exceeded",
      source: "upstream_error",
    });

    // Candidate ranking: positive cachedRemainingPercent descending -> unknown -> 0%; tie-break oldest lastUsedAt
    const candidates: FailoverAccountCandidate[] = [
      { id: "acc-a", label: "账号 A", hasCredentials: true, loggedIn: true, cachedRemainingPercent: 90 },
      { id: "acc-zero", label: "账号 0", hasCredentials: true, loggedIn: true, cachedRemainingPercent: 0, lastUsedAt: "2026-12-14T08:00:00.000Z" },
      { id: "acc-unknown-new", label: "未知新", hasCredentials: true, loggedIn: true, lastUsedAt: "2026-12-14T09:30:00.000Z" },
      { id: "acc-unknown-old", label: "未知旧", hasCredentials: true, loggedIn: true, lastUsedAt: "2026-12-14T09:00:00.000Z" },
      { id: "acc-low", label: "低余量", hasCredentials: true, loggedIn: true, cachedRemainingPercent: 35 },
      { id: "acc-high", label: "高余量", hasCredentials: true, loggedIn: true, cachedRemainingPercent: 80 },
      { id: "acc-logged-out", label: "未登录", hasCredentials: false, loggedIn: false, cachedRemainingPercent: 100 },
    ];

    // On gemini scope, acc-a is excluded by cooldown, acc-high wins (80%)
    const pickGemini = coord.selectBestCandidate({
      runtime: "antigravity",
      candidates,
      excludeAccountId: "acc-low",
      scopeKey: "gemini",
    });
    assert.equal(pickGemini?.id, "acc-high");

    // On claude scope, acc-a is NOT blocked by gemini cooldown (90% > 80%)
    const pickClaude = coord.selectBestCandidate({
      runtime: "antigravity",
      candidates,
      excludeAccountId: "acc-low",
      scopeKey: "claude",
    });
    assert.equal(pickClaude?.id, "acc-a");

    // When only unknown vs 0% remain, oldest unknown wins over 0%
    const pickUnknownVsZero = coord.selectBestCandidate({
      runtime: "antigravity",
      candidates: candidates.filter((c) => c.id.startsWith("acc-unknown") || c.id === "acc-zero"),
      excludeAccountId: "none",
      scopeKey: "gemini",
    });
    assert.equal(pickUnknownVsZero?.id, "acc-unknown-old");

    // Reload from disk verifies persistence
    const reloaded = new AccountFailoverCoordinator({
      stateFilePath: stateFile,
      now: () => nowMs,
    });
    assert.equal(reloaded.resolveAutoFailoverEnabled(codexPolicy, 3), false);
    assert.equal(reloaded.getAccountCooldowns("antigravity", undefined, "acc-a").length, 1);

    // Lazy expiration restores acc-a when time passes cooldownUntil
    nowMs += 11 * 60_000;
    assert.equal(reloaded.getAccountCooldowns("antigravity", undefined, "acc-a").length, 0);
    const pickAfterExpiry = reloaded.selectBestCandidate({
      runtime: "antigravity",
      candidates,
      excludeAccountId: "acc-low",
      scopeKey: "gemini",
    });
    assert.equal(pickAfterExpiry?.id, "acc-a");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("coordinator: single-flight lock switches only once under concurrent rate-limit failures and computes all_exhausted recovery", async () => {
  let nowMs = Date.parse("2026-12-14T10:00:00.000Z");
  const coord = new AccountFailoverCoordinator({ now: () => nowMs });
  let activeAccountId = "acc-1";
  let switchCalls = 0;

  coord.registerRuntime("codex", "official", {
    getActiveAccountId: () => activeAccountId,
    getCandidates: () => [
      { id: "acc-1", label: "主号1", hasCredentials: true, loggedIn: true, cachedRemainingPercent: 0 },
      { id: "acc-2", label: "备号2", hasCredentials: true, loggedIn: true, cachedRemainingPercent: 75 },
    ],
    switchToAccount: async (targetId) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      switchCalls += 1;
      activeAccountId = targetId;
    },
  });

  const parsed = parseCodexQuotaWait({
    errorText: "usage limit reached, try again in 30m",
    codexErrorInfo: "UsageLimitExceeded",
    nowMs,
  });
  assert.equal(parsed.matched, true);
  if (!parsed.matched) return;

  // 5 concurrent sessions collide on acc-1 simultaneously
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      coord.handleRateLimitFailure({
        runtime: "codex",
        providerConfigId: "official",
        failedAccountId: "acc-1",
        parsed,
      }),
    ),
  );

  assert.equal(switchCalls, 1);
  assert.equal(activeAccountId, "acc-2");
  assert.equal(results.filter((r) => r.action === "switched").length, 1);
  assert.equal(results.filter((r) => r.action === "reused_active").length, 4);

  // Now acc-2 also hits limit with a shorter cooldown (10m < 30m on acc-1)
  const parsedShort = parseCodexQuotaWait({
    errorText: "usage limit reached, try again in 10m",
    codexErrorInfo: "UsageLimitExceeded",
    nowMs,
  });
  assert.equal(parsedShort.matched, true);
  if (!parsedShort.matched) return;

  const exhausted = await coord.handleRateLimitFailure({
    runtime: "codex",
    providerConfigId: "official",
    failedAccountId: "acc-2",
    parsed: parsedShort,
  });
  assert.equal(exhausted.action, "all_exhausted");
  if (exhausted.action === "all_exhausted") {
    assert.equal(exhausted.nextAvailableAccountId, "acc-2");
    assert.equal(exhausted.nextAvailableAccountLabel, "备号2");
    assert.equal(exhausted.nextAvailableAt, new Date(nowMs + 10 * 60_000).toISOString());
    assert.ok(exhausted.message.includes("当前所有 Codex 账号均已达额度上限"));
  }

  // Clear cooldown restores acc-1 immediately
  assert.equal(coord.clearCooldown("codex", "official", "acc-1"), true);
  assert.equal(coord.getAccountCooldowns("codex", "official", "acc-1").length, 0);
});

test("routes, quota-summary & event-payload-filter: exposes auto-failover/clear-cooldown/cooldowns and preserves compact account/failover events", async () => {
  const providerCodex: StoredProviderConfig = {
    id: "codex-official",
    name: "Codex 官方",
    type: "codex",
    enabled: true,
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
  };
  const providerAgy: StoredProviderConfig = {
    id: "agy-host",
    name: "Antigravity",
    type: "antigravity",
    enabled: true,
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
  };

  let codexAutoEnabled = true;
  let clearedCodex: Array<{ providerId: string; accountId: string; scopeKey?: string }> = [];
  const codexRes1 = await handleOfficialCodexAccountRoute(
    {
      method: "POST",
      pathname: "/providers/codex-official/codex-account/auto-failover",
      readBody: async () => ({ enabled: false }),
    },
    {
      getProvider: () => providerCodex,
      accountService: {
        getStatus: async () => ({
          installed: true,
          loggedIn: true,
          activeAccountId: "default",
          autoFailoverEnabled: codexAutoEnabled,
          accounts: [],
        }),
        startLogin: async () => {
          throw new Error("unused");
        },
        cancelLogin: async () => {},
        setAccountLabel: (label) => ({ accountId: "default", accountLabel: label }),
        switchAccount: async () => {
          throw new Error("unused");
        },
        removeAccount: async () => {
          throw new Error("unused");
        },
        setAutoFailoverEnabled: async (_id, enabled) => {
          codexAutoEnabled = enabled;
          return {
            installed: true,
            loggedIn: true,
            activeAccountId: "default",
            autoFailoverEnabled: enabled,
            accounts: [],
          };
        },
        clearAccountCooldown: async (providerId, accountId, scopeKey) => {
          clearedCodex.push({ providerId, accountId, scopeKey });
          return {
            installed: true,
            loggedIn: true,
            activeAccountId: "default",
            autoFailoverEnabled: codexAutoEnabled,
            accounts: [],
          };
        },
        logout: async () => {
          throw new Error("unused");
        },
      },
    },
  );
  assert.equal(codexRes1?.statusCode, 200);
  assert.equal(codexAutoEnabled, false);

  const codexBad = await handleOfficialCodexAccountRoute(
    {
      method: "POST",
      pathname: "/providers/codex-official/codex-account/auto-failover",
      readBody: async () => ({ enabled: "yes" }),
    },
    {
      getProvider: () => providerCodex,
      accountService: {
        getStatus: async () => ({
          installed: true,
          loggedIn: true,
          activeAccountId: "default",
          autoFailoverEnabled: codexAutoEnabled,
          accounts: [],
        }),
        startLogin: async () => {
          throw new Error("unused");
        },
        cancelLogin: async () => {},
        setAccountLabel: (label) => ({ accountId: "default", accountLabel: label }),
        switchAccount: async () => {
          throw new Error("unused");
        },
        removeAccount: async () => {
          throw new Error("unused");
        },
        setAutoFailoverEnabled: async (_id, enabled) => ({
          installed: true,
          loggedIn: true,
          activeAccountId: "default",
          autoFailoverEnabled: enabled,
          accounts: [],
        }),
        logout: async () => {
          throw new Error("unused");
        },
      },
    },
  );
  assert.equal(codexBad?.statusCode, 400);

  const agyRes = await handleAntigravityAccountRoute(
    {
      method: "POST",
      pathname: "/providers/agy-host/antigravity-account/clear-cooldown",
      readBody: async () => ({ accountId: "work", scopeKey: "gemini" }),
    },
    {
      getProvider: () => providerAgy,
      accountService: {
        getStatus: async () => ({
          installed: true,
          loggedIn: true,
          activeAccountId: "work",
          autoFailoverEnabled: true,
          accounts: [],
        }),
        startLogin: async () => {
          throw new Error("unused");
        },
        submitLoginCode: async () => {
          throw new Error("unused");
        },
        cancelLogin: async () => {},
        clearAccountCooldown: async (accountId, scopeKey) => ({
          installed: true,
          loggedIn: true,
          activeAccountId: accountId,
          autoFailoverEnabled: true,
          accounts: [{ id: accountId, isDefault: false, isActive: true, hasCredentials: true, loggedIn: true }],
          ...(scopeKey ? {} : {}),
        }),
        logout: async () => {},
      },
    },
  );
  assert.equal(agyRes?.statusCode, 200);

  // quota-summary includes coordinator cooldowns
  const nowMs = Date.parse("2026-12-14T10:00:00.000Z");
  const coord = new AccountFailoverCoordinator({ now: () => nowMs });
  coord.markCooldown({
    runtime: "codex",
    providerConfigId: "codex-official",
    accountId: "default",
    scopeKey: "*",
    cooldownUntilMs: nowMs + 60_000,
    reason: "rate limit",
    source: "upstream_error",
  });
  coord.markCooldown({
    runtime: "antigravity",
    accountId: "work",
    scopeKey: "claude",
    scopeLabel: "Claude",
    cooldownUntilMs: nowMs + 120_000,
    reason: "quota",
    source: "upstream_error",
  });

  const summary = await buildProviderQuotaSummary(
    {
      getProviders: () => [providerCodex, providerAgy],
      usageService: {
        getCodexAccountSnapshots: async () => [
          {
            providerId: "codex-official",
            providerName: "Codex 官方",
            providerType: "codex",
            kind: "rate-limits",
            accountId: "default",
            accountLabel: "默认账号",
            isActive: true,
            fetchedAt: "2026-12-14T10:00:00.000Z",
          },
        ],
      } as unknown as Parameters<typeof buildProviderQuotaSummary>[0]["usageService"],
      antigravityInstaller: {
        inspectStatus: async () => ({ installed: true }),
      } as unknown as Parameters<typeof buildProviderQuotaSummary>[0]["antigravityInstaller"],
      antigravityAccountService: {
        getStatus: async () => ({
          installed: true,
          loggedIn: true,
          activeAccountId: "work",
          autoFailoverEnabled: true,
          accounts: [
            {
              id: "work",
              label: "工作号",
              isDefault: false,
              isActive: true,
              hasCredentials: true,
              loggedIn: true,
            },
          ],
        }),
        refreshQuotas: async () => {
          throw new Error("unused");
        },
      },
      failoverCoordinator: coord,
    },
    false,
  );
  const codexItem = summary.items.find((i) => i.providerId === "codex-official");
  const agyItem = summary.items.find((i) => i.providerId === "agy-host");
  assert.equal(codexItem?.cooldown?.scopeKey, "*");
  assert.equal(agyItem?.cooldown?.scopeKey, "claude");
  assert.equal(agyItem?.cooldowns?.length, 1);

  // compact filter preserves all account/failover contract fields
  const filtered = filterServerMessageForClient(
    {
      type: "session-output",
      sessionId: "sess-1",
      payload: {
        sessionId: "sess-1",
        stream: "event",
        eventType: "account/failover",
        chunk: "账号冷却切换",
        format: "jsonl",
        jsonPayload: {
          provider: "codex",
          fromAccountId: "acc-1",
          fromAccountLabel: "主号",
          toAccountId: "acc-2",
          toAccountLabel: "备号",
          exhausted: false,
          cooldownUntil: "2026-12-14T11:00:00.000Z",
          scopeKey: "*",
          retried: true,
          message: "主号 额度受限，已切换至 备号 并自动续行",
          secretInternalField: "should-be-stripped",
        },
      },
    },
    { includeRaw: false },
  );
  assert.equal(filtered.type, "session-output");
  if (filtered.type === "session-output") {
    assert.equal(filtered.payload.jsonPayload?.provider, "codex");
    assert.equal(filtered.payload.jsonPayload?.toAccountId, "acc-2");
    assert.equal(filtered.payload.jsonPayload?.retried, true);
    assert.equal(filtered.payload.jsonPayload?.secretInternalField, undefined);
  }
});

test("runtime failover: safety gate blocks mutating turns, read-only turns retry up to 6x & follow-up builds context summary", async () => {
  const nowMs = Date.parse("2026-12-14T10:00:00.000Z");
  const coord = new AccountFailoverCoordinator({ now: () => nowMs });
  let activeCodexAccount = "acc-1";
  coord.registerRuntime("codex", "codex-official", {
    getActiveAccountId: () => activeCodexAccount,
    getCandidates: () => [
      { id: "acc-1", label: "主号", hasCredentials: true, loggedIn: true },
      { id: "acc-2", label: "备号A", hasCredentials: true, loggedIn: true },
      { id: "acc-3", label: "备号B", hasCredentials: true, loggedIn: true },
      { id: "acc-4", label: "备号C", hasCredentials: true, loggedIn: true },
      { id: "acc-5", label: "备号D", hasCredentials: true, loggedIn: true },
    ],
    switchToAccount: (nextId) => {
      activeCodexAccount = nextId;
    },
  });

  // Side-effect helper check: read-only ok, write/command blocks
  assert.equal(
    hasTurnToolSideEffects([
      makeSessionOutputEntry(1, "item/started", { item: { type: "mcpToolCall", tool: "read_file" } }),
      makeSessionOutputEntry(2, "item/completed", { item: { type: "dynamicToolCall", kind: "read" } }),
    ]),
    false,
  );
  assert.equal(
    hasTurnToolSideEffects([
      makeSessionOutputEntry(1, "item/completed", { item: { type: "commandExecution" } }),
    ]),
    true,
  );
  assert.equal(
    hasTurnToolSideEffects([
      makeSessionOutputEntry(1, "item/completed", { item: { type: "dynamicToolCall", kind: "edit" } }),
    ]),
    true,
  );

  // Bot turn helper (TaskBot & BotGroup shared)
  const readOnlyDecision = await evaluateBotTurnRateLimitFailover({
    bridge: { coordinator: coord, resolveActiveCodexAccountId: () => activeCodexAccount },
    provider: "codex",
    providerType: "codex",
    providerConfigId: "codex-official",
    turnEvents: [
      makeSessionOutputEntry(1, "item/completed", { item: { type: "mcpToolCall", tool: "grep_search" } }),
    ],
    errorText: "You've hit your usage limit. Please try again in 20m.",
    attempt: 0,
  });
  assert.equal(readOnlyDecision.matched, true);
  if (readOnlyDecision.matched) {
    assert.equal(readOnlyDecision.action, "retry");
    assert.equal(readOnlyDecision.failoverPayload.toAccountId, "acc-2");
    assert.equal(readOnlyDecision.failoverPayload.retried, true);
  }

  // Bot turn with mutating side effect -> switches default account but aborts auto-retry
  const mutatingDecision = await evaluateBotTurnRateLimitFailover({
    bridge: { coordinator: coord, resolveActiveCodexAccountId: () => activeCodexAccount },
    provider: "codex",
    providerType: "codex",
    providerConfigId: "codex-official",
    turnEvents: [
      makeSessionOutputEntry(1, "item/completed", { item: { type: "commandExecution", command: "git push origin main" } }),
    ],
    errorText: "You've hit your usage limit. Please try again in 20m.",
    attempt: 0,
  });
  assert.equal(mutatingDecision.matched, true);
  if (mutatingDecision.matched) {
    assert.equal(mutatingDecision.action, "abort");
    assert.equal(mutatingDecision.failoverPayload.retried, false);
    assert.equal(activeCodexAccount, "acc-3");
    assert.ok(mutatingDecision.message.includes("git push"));
  }

  // Normal session controller test (with follow-up context + max 3 retry cap)
  const emitted: Array<{ eventType: string; chunk: string; jsonPayload?: Record<string, unknown> }> = [];
  const history: SessionTimelineEntry[] = [
    makeUserInputEntry(1, "第一轮问题：请帮我看一下配置"),
    makeSessionOutputEntry(2, "item/completed", { item: { type: "agentMessage", text: "第一轮回复：配置位于 config.ts" } }),
    makeSessionOutputEntry(3, "turn/completed", { turn: { id: "t-1", status: "completed" } }),
    makeUserInputEntry(4, "第二轮追问：继续分析限流策略"),
    makeSessionOutputEntry(5, "item/started", { item: { type: "commandExecution", command: "npm test" } }),
  ];
  const fakeCtx = {
    accountFailover: {
      coordinator: coord,
      resolveActiveCodexAccountId: () => activeCodexAccount,
    },
    ensureSessionProviderBinding: () => ({ providerConfig: { type: "codex" } }),
    historyStore: {
      listRecentEntries: () => history,
    },
    events: {
      emitSessionOutput: (ev: { eventType: string; chunk: string; jsonPayload?: Record<string, unknown> }) => {
        emitted.push(ev);
      },
    },
  } as unknown as SessionManagerContext;

  const controller = new SessionFailoverController(fakeCtx);
  const baseSession: RemoteSession = {
    id: "sess-1",
    title: "Test",
    sessionType: "development",
    workspacePath: "/tmp",
    provider: "codex",
    providerConfigId: "codex-official",
    codexAccountId: "acc-3",
    lastCompletedTurnId: "t-1",
    status: "running",
    prompt: "第一轮问题",
    latestPrompt: "第二轮追问：继续分析限流策略",
    createdAt: "2026-12-14T10:00:00.000Z",
    updatedAt: "2026-12-14T10:00:00.000Z",
  } as RemoteSession;

  // Retry 1 -> acc-4 (with follow-up context summary)
  const retry1 = await controller.handleAsyncTurnRateLimit({
    session: baseSession,
    errorText: "usage limit exceeded, try again in 15m",
    codexErrorInfo: "UsageLimitExceeded",
  });
  assert.equal(retry1.outcome, "retry");
  if (retry1.outcome === "retry") {
    assert.equal(retry1.toAccountId, "acc-4");
    assert.equal(retry1.isFollowUp, true);
    assert.match(retry1.retryPrompt, /npm test[\s\S]*严禁重复/);
    assert.ok(retry1.retryPrompt.includes("第一轮回复：配置位于 config.ts"));
    assert.ok(retry1.retryPrompt.includes("第二轮追问：继续分析限流策略"));
  }

  // Simulate hitting MAX_FAILOVER_RETRIES_PER_TURN = 6
  for (let i = 1; i < MAX_FAILOVER_RETRIES_PER_TURN; i += 1) {
    // replenish extra account for attempt
    const extraId = `acc-extra-${i}`;
    coord.registerRuntime("codex", "codex-official", {
      getActiveAccountId: () => activeCodexAccount,
      getCandidates: () => [
        { id: activeCodexAccount, label: activeCodexAccount, hasCredentials: true, loggedIn: true },
        { id: extraId, label: extraId, hasCredentials: true, loggedIn: true },
      ],
      switchToAccount: (nextId) => {
        activeCodexAccount = nextId;
      },
    });
    const r = await controller.handleAsyncTurnRateLimit({
      session: { ...baseSession, codexAccountId: activeCodexAccount },
      errorText: "usage limit exceeded, try again in 15m",
      codexErrorInfo: "UsageLimitExceeded",
    });
    assert.equal(r.outcome, "retry");
  }

  // 7th attempt must abort at MAX_FAILOVER_RETRIES_PER_TURN even if candidate exists
  coord.registerRuntime("codex", "codex-official", {
    getActiveAccountId: () => activeCodexAccount,
    getCandidates: () => [
      { id: activeCodexAccount, label: activeCodexAccount, hasCredentials: true, loggedIn: true },
      { id: "acc-backup-last", label: "最后备号", hasCredentials: true, loggedIn: true },
    ],
    switchToAccount: (nextId) => {
      activeCodexAccount = nextId;
    },
  });
  const blocked4 = await controller.handleAsyncTurnRateLimit({
    session: { ...baseSession, codexAccountId: activeCodexAccount },
    errorText: "usage limit exceeded, try again in 15m",
    codexErrorInfo: "UsageLimitExceeded",
  });
  assert.notEqual(activeCodexAccount, "acc-backup-last");
  assert.equal(blocked4.outcome, "failed_with_notice");
  if (blocked4.outcome === "failed_with_notice") {
    assert.ok(blocked4.finalFailureMessage.includes("单轮自动切号上限"));
  }

  // internalOrigin sessions (TaskBot/BotGroup) must never be auto-handled by SessionFailoverController
  assert.equal(
    controller.matchesRateLimitSignal({
      session: { ...baseSession, internalOrigin: { kind: "taskbot", taskBotId: "b1" } } as RemoteSession,
      errorText: "usage limit exceeded",
    }),
    false,
  );
  assert.ok(emitted.some((e) => e.eventType === "account/failover"));
});

test("quota snapshot reconciliation: bidirectionally calibrates cooldowns, prevents manual-clear re-lock loops, and auto-clears on recovery", async () => {
  let nowMs = Date.parse("2026-12-14T10:00:00.000Z");
  const dir = makeTempDir();
  try {
    const coord = new AccountFailoverCoordinator({
      stateFilePath: path.join(dir, "failover.json"),
      now: () => nowMs,
    });

    // 1. AGY wait parser picks the latest exhausted bucket resetTime in a group
    const agyT1 = new Date(nowMs + 45 * 60_000).toISOString();
    const agyT2 = new Date(nowMs + 180 * 60_000).toISOString();
    const parsedAgyLatest = parseAntigravityQuotaWait({
      errorText: "RESOURCE_EXHAUSTED",
      model: "claude-sonnet-4-5",
      cachedQuota: {
        fetchedAt: new Date(nowMs).toISOString(),
        groups: [
          {
            name: "Claude",
            buckets: [
              { id: "b1", name: "Short", window: "5h", remainingPercent: 0, usedPercent: 100, resetTime: agyT1 },
              { id: "b2", name: "Weekly", window: "7d", remainingPercent: 0, usedPercent: 100, resetTime: agyT2 },
            ],
          },
        ],
      },
      nowMs,
    });
    assert.equal(parsedAgyLatest.matched, true);
    if (parsedAgyLatest.matched) {
      assert.equal(parsedAgyLatest.cooldownUntilMs, Date.parse(agyT2));
    }

    // 2. Codex bidirectional calibration: lengthen shorter 5m default, then shorten longer stale snapshot
    coord.markCooldown({
      runtime: "codex",
      providerConfigId: "codex-official",
      accountId: "acc-1",
      scopeKey: "*",
      cooldownUntilMs: nowMs + 5 * 60_000,
      reason: "rate_limit_exceeded",
      source: "upstream_error",
    });

    const reset5hSec = Math.floor((nowMs + 5 * 60 * 60_000) / 1000);
    const reset7dSec = Math.floor((nowMs + 72 * 60 * 60_000) / 1000);
    const upCalibrated = coord.reconcileCodexQuotaCooldown({
      providerConfigId: "codex-official",
      accountId: "acc-1",
      rateLimits: [
        {
          id: "codex",
          primary: { usedPercent: 100, resetsAt: reset5hSec, windowDurationMins: 300 },
          secondary: { usedPercent: 100, resetsAt: reset7dSec, windowDurationMins: 10080 },
        },
      ],
    });
    assert.equal(upCalibrated.action, "calibrated");
    assert.equal(upCalibrated.entry?.cooldownUntil, new Date(reset7dSec * 1000).toISOString());
    assert.equal(upCalibrated.entry?.source, "rate_limit_snapshot");

    // Idempotent repeat stays unchanged
    const repeatUp = coord.reconcileCodexQuotaCooldown({
      providerConfigId: "codex-official",
      accountId: "acc-1",
      rateLimits: [
        {
          id: "codex",
          primary: { usedPercent: 100, resetsAt: reset5hSec },
          secondary: { usedPercent: 100, resetsAt: reset7dSec },
        },
      ],
    });
    assert.equal(repeatUp.action, "unchanged");

    // Shorten from 72h down to 40m when snapshot updates (bidirectional)
    const reset40mSec = Math.floor((nowMs + 40 * 60_000) / 1000);
    const downCalibrated = coord.reconcileCodexQuotaCooldown({
      providerConfigId: "codex-official",
      accountId: "acc-1",
      rateLimits: [
        {
          id: "codex",
          primary: { usedPercent: 100, resetsAt: reset40mSec },
          secondary: { usedPercent: 30, resetsAt: reset7dSec },
        },
      ],
    });
    assert.equal(downCalibrated.action, "calibrated");
    assert.equal(downCalibrated.entry?.cooldownUntil, new Date(reset40mSec * 1000).toISOString());

    // Empty observation does NOT clear existing cooldown
    const emptyObs = coord.reconcileCodexQuotaCooldown({
      providerConfigId: "codex-official",
      accountId: "acc-1",
      rateLimits: [],
    });
    assert.equal(emptyObs.action, "unchanged");
    assert.equal(coord.getAccountCooldowns("codex", "codex-official", "acc-1").length, 1);

    // 3. Anti-re-lock loop after clearCooldown within same reset cycle, then new cycle / real upstream error restores locking
    assert.equal(coord.clearCooldown("codex", "codex-official", "acc-1", "*"), true);
    assert.equal(coord.getAccountCooldowns("codex", "codex-official", "acc-1").length, 0);

    const sameCycle = coord.reconcileCodexQuotaCooldown({
      providerConfigId: "codex-official",
      accountId: "acc-1",
      rateLimits: [
        {
          id: "codex",
          primary: { usedPercent: 100, resetsAt: reset40mSec },
        },
      ],
    });
    assert.equal(sameCycle.action, "suppressed");
    assert.equal(coord.getAccountCooldowns("codex", "codex-official", "acc-1").length, 0);

    // New reset cycle (> prev reset + jitter) lifts suppression and calibrates
    const resetNewCycleSec = Math.floor((nowMs + 180 * 60_000) / 1000);
    const newCycle = coord.reconcileCodexQuotaCooldown({
      providerConfigId: "codex-official",
      accountId: "acc-1",
      rateLimits: [
        {
          id: "codex",
          spendControlReached: true,
          reachedType: "spend_control_reached",
          primary: { usedPercent: 80, resetsAt: resetNewCycleSec },
        },
      ],
    });
    assert.equal(newCycle.action, "calibrated");
    assert.equal(newCycle.entry?.cooldownUntil, new Date(resetNewCycleSec * 1000).toISOString());

    // Recovery auto-clears active cooldown
    const recoveredCodex = coord.reconcileCodexQuotaCooldown({
      providerConfigId: "codex-official",
      accountId: "acc-1",
      rateLimits: [
        {
          id: "codex",
          primary: { usedPercent: 12, resetsAt: resetNewCycleSec },
          secondary: { usedPercent: 25, resetsAt: reset7dSec },
        },
      ],
    });
    assert.equal(recoveredCodex.action, "cleared");
    assert.equal(coord.getAccountCooldowns("codex", "codex-official", "acc-1").length, 0);

    // Real upstream failure via handleRateLimitFailure (even when parsed.source === "rate_limit_snapshot") lifts short-window clear suppression
    coord.markCooldown({
      runtime: "codex",
      providerConfigId: "codex-official",
      accountId: "acc-1",
      scopeKey: "*",
      cooldownUntilMs: nowMs + 5 * 60_000,
      reason: "rate_limit_exceeded",
      source: "upstream_error",
    });
    assert.equal(coord.clearCooldown("codex", "codex-official", "acc-1", "*"), true);
    nowMs += 30_000;
    const graceSuppressed = coord.reconcileCodexQuotaCooldown({
      providerConfigId: "codex-official",
      accountId: "acc-1",
      rateLimits: [{ id: "codex", primary: { usedPercent: 100, resetsAt: resetNewCycleSec } }],
    });
    assert.equal(graceSuppressed.action, "suppressed");

    const parsedFromSnapshotHit = parseCodexQuotaWait({
      errorText: "Usage limit exceeded",
      rateLimits: [{ id: "codex", primary: { usedPercent: 100, resetsAt: resetNewCycleSec } }],
      nowMs,
    });
    assert.equal(parsedFromSnapshotHit.matched, true);
    if (parsedFromSnapshotHit.matched) {
      assert.equal(parsedFromSnapshotHit.source, "rate_limit_snapshot");
      await coord.handleRateLimitFailure({
        runtime: "codex",
        providerConfigId: "codex-official",
        failedAccountId: "acc-1",
        parsed: parsedFromSnapshotHit,
      });
    }
    assert.equal(coord.getAccountCooldowns("codex", "codex-official", "acc-1").length, 1);

    // 4. AGY per-scope calibration, manual clear suppression, and full-recovery global "*" clearing
    coord.markCooldown({
      runtime: "antigravity",
      providerConfigId: "antigravity",
      accountId: "agy-1",
      scopeKey: "*",
      cooldownUntilMs: nowMs + 5 * 60_000,
      reason: "RESOURCE_EXHAUSTED",
      source: "upstream_error",
    });
    coord.markCooldown({
      runtime: "antigravity",
      providerConfigId: "antigravity",
      accountId: "agy-1",
      scopeKey: "gemini",
      cooldownUntilMs: nowMs + 10 * 60_000,
      reason: "RESOURCE_EXHAUSTED",
      source: "upstream_error",
    });
    const agyClaudeReset = new Date(nowMs + 240 * 60_000).toISOString();
    const agyPartial = coord.reconcileAntigravityQuotaCooldown({
      accountId: "agy-1",
      quota: {
        fetchedAt: new Date(nowMs).toISOString(),
        groups: [
          {
            name: "Claude",
            buckets: [{ id: "c1", name: "Claude", window: "5h", remainingPercent: 0, usedPercent: 100, resetTime: agyClaudeReset }],
          },
          {
            name: "Gemini",
            buckets: [{ id: "g1", name: "Gemini", window: "5h", remainingPercent: 80, usedPercent: 20 }],
          },
        ],
      },
    });
    assert.deepEqual(agyPartial.calibratedScopes, ["claude"]);
    assert.deepEqual(agyPartial.clearedScopes, ["gemini"]);
    // "*" remains until all scopes recover
    const agyCooldowns = coord.getAccountCooldowns("antigravity", "antigravity", "agy-1");
    assert.equal(agyCooldowns.some((c) => c.scopeKey === "claude" && c.cooldownUntil === agyClaudeReset), true);
    assert.equal(agyCooldowns.some((c) => c.scopeKey === "*"), true);

    assert.equal(coord.clearCooldown("antigravity", "antigravity", "agy-1", "claude"), true);
    const agySuppressed = coord.reconcileAntigravityQuotaCooldown({
      accountId: "agy-1",
      quota: {
        fetchedAt: new Date(nowMs).toISOString(),
        groups: [
          {
            name: "Claude",
            buckets: [{ id: "c1", name: "Claude", window: "5h", remainingPercent: 0, usedPercent: 100, resetTime: agyClaudeReset }],
          },
        ],
      },
    });
    assert.deepEqual(agySuppressed.suppressedScopes, ["claude"]);

    const agyAllRecovered = coord.reconcileAntigravityQuotaCooldown({
      accountId: "agy-1",
      quota: {
        fetchedAt: new Date(nowMs).toISOString(),
        groups: [
          {
            name: "Claude",
            buckets: [{ id: "c1", name: "Claude", window: "5h", remainingPercent: 100, usedPercent: 0 }],
          },
          {
            name: "Gemini",
            buckets: [{ id: "g1", name: "Gemini", window: "5h", remainingPercent: 95, usedPercent: 5 }],
          },
        ],
      },
    });
    assert.deepEqual(agyAllRecovered.clearedScopes, ["*"]);
    assert.equal(coord.getAccountCooldowns("antigravity", "antigravity", "agy-1").length, 0);

    // 5. Bounded manual suppression eviction (520 clears do not grow unboundedly)
    for (let i = 0; i < 520; i += 1) {
      const acc = `bulk-${i}`;
      coord.markCooldown({
        runtime: "codex",
        providerConfigId: "codex-official",
        accountId: acc,
        scopeKey: "*",
        cooldownUntilMs: nowMs + 60 * 60_000,
        reason: "usage_limit_reached",
        source: "rate_limit_snapshot",
      });
      coord.clearCooldown("codex", "codex-official", acc, "*");
    }
    // Oldest entry ("bulk-0") was evicted once size exceeded MAX_MANUAL_SUPPRESSIONS (500)
    const evictedReconcile = coord.reconcileCodexQuotaCooldown({
      providerConfigId: "codex-official",
      accountId: "bulk-0",
      rateLimits: [{ id: "codex", primary: { usedPercent: 100, resetsAt: Math.floor((nowMs + 60 * 60_000) / 1000) } }],
    });
    assert.equal(evictedReconcile.action, "calibrated");
    const retainedReconcile = coord.reconcileCodexQuotaCooldown({
      providerConfigId: "codex-official",
      accountId: "bulk-519",
      rateLimits: [{ id: "codex", primary: { usedPercent: 100, resetsAt: Math.floor((nowMs + 60 * 60_000) / 1000) } }],
    });
    assert.equal(retainedReconcile.action, "suppressed");

    // 6. CodexAccountService + AntigravityAccountService wiring automatically calibrates on snapshot refresh
    const codexResetAtSec = Math.floor((nowMs + 90 * 60_000) / 1000);
    const codexSvc = new CodexAccountService(
      {
        onNotification: () => () => undefined,
        readAccount: async () => ({
          account: { type: "chatgpt", email: "slot@example.com", planType: "pro" },
          requiresOpenaiAuth: false,
        }),
        readAccountRateLimits: async () => ({
          rateLimits: {
            limitId: "codex",
            primary: { usedPercent: 100, resetsAt: codexResetAtSec },
          },
        }),
        readAccountUsage: async () => ({}),
      },
      {
        now: () => nowMs,
        onSnapshotUpdated: ({ providerConfigId, accountId, usage, nowMs: ts }) => {
          if (!usage.supported || usage.rateLimits.length === 0) return;
          coord.reconcileCodexQuotaCooldown({
            providerConfigId: providerConfigId ?? "codex-official",
            accountId,
            rateLimits: usage.rateLimits,
            nowMs: ts,
          });
        },
      },
    );
    await codexSvc.getSnapshotForAccount("codex-official", "slot-wire", true, "manual");
    assert.equal(
      coord.getPrimaryAccountCooldown("codex", "codex-official", "slot-wire")?.cooldownUntil,
      new Date(codexResetAtSec * 1000).toISOString(),
    );

    const agyDir = path.join(dir, "agy");
    const agyResetIso = new Date(nowMs + 150 * 60_000).toISOString();
    const agySvc = new AntigravityAccountService({
      metadataFilePath: path.join(agyDir, "meta.json"),
      profilesDir: path.join(agyDir, "profiles"),
      now: () => nowMs,
      failoverCoordinator: coord,
      installer: {
        getStatus: async () => ({ installed: true, version: "1.0.0" }),
        clearQuotaCache: () => undefined,
        getQuotaStatusForEnv: async () => ({
          status: "ok",
          checkedAt: new Date(nowMs).toISOString(),
          snapshot: {
            fetchedAt: new Date(nowMs).toISOString(),
            groups: [
              {
                name: "Gemini",
                buckets: [{ id: "g1", name: "Gemini", window: "5h", remainingPercent: 0, usedPercent: 100, resetTime: agyResetIso }],
              },
            ],
          },
        }),
      },
      runtimeClient: {
        hasActiveTurn: () => false,
        probeAuthStatus: async () => ({ loggedIn: true }),
        logout: async () => undefined,
        resetAuthState: () => undefined,
      },
    });
    await agySvc.refreshQuotas("default");
    const agyWiredCooldown = coord.getAccountCooldowns("antigravity", "antigravity", "default");
    assert.equal(agyWiredCooldown.length, 1);
    assert.equal(agyWiredCooldown[0]?.scopeKey, "gemini");
    assert.equal(agyWiredCooldown[0]?.cooldownUntil, agyResetIso);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("codex 5H vs weekly window cooldown isolation, non-reached filtering, and multi-account refresh auto-clear", async () => {
  const nowMs = Date.parse("2026-12-15T10:00:00.000Z");
  const reset5hSec = Math.floor((nowMs + 3 * 60 * 60_000) / 1000);
  const reset7dSec = Math.floor((nowMs + 6 * 24 * 60 * 60_000) / 1000);

  // 1. 5H exhausted + weekly available must strictly pick 5H even when reachedType/spendControlReached is set
  for (const extra of [
    { reachedType: "primary" },
    { reachedType: "five_hour" },
    { reachedType: "usage_limit_reached" },
    { reachedType: "not_reached" },
    { spendControlReached: true, reachedType: "spend_control_reached" },
  ]) {
    const assessed = assessCodexRateLimitsSnapshot(
      [
        {
          id: "codex",
          ...extra,
          primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: reset5hSec },
          secondary: { usedPercent: 25, windowDurationMins: 10_080, resetsAt: reset7dSec },
        },
      ],
      nowMs,
    );
    assert.equal(assessed.hasObservation, true);
    assert.equal(assessed.exhausted, true);
    assert.equal(assessed.resetMs, reset5hSec * 1000);
  }

  // 2. Weekly exhausted (>= 100%) adopts weekly resetsAt regardless of 5H state
  const weeklyExhausted = assessCodexRateLimitsSnapshot(
    [
      {
        id: "codex",
        reachedType: "weekly",
        primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: reset5hSec },
        secondary: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: reset7dSec },
      },
    ],
    nowMs,
  );
  assert.equal(weeklyExhausted.exhausted, true);
  assert.equal(weeklyExhausted.resetMs, reset7dSec * 1000);

  // 3. Inverted windowDurationMins (long in primary, 5H in secondary) still isolates 5H
  const inverted5h = assessCodexRateLimitsSnapshot(
    [
      {
        id: "codex",
        reachedType: "usage_limit_reached",
        primary: { usedPercent: 20, windowDurationMins: 10_080, resetsAt: reset7dSec },
        secondary: { usedPercent: 100, windowDurationMins: 300, resetsAt: reset5hSec },
      },
    ],
    nowMs,
  );
  assert.equal(inverted5h.exhausted, true);
  assert.equal(inverted5h.resetMs, reset5hSec * 1000);

  // 4. Non-reached enum values must never mark healthy accounts as exhausted
  for (const nonReached of ["none", "not_reached", "notreached", "not-reached", "notReached", "ok", "available", "false"]) {
    const healthy = assessCodexRateLimitsSnapshot(
      [
        {
          id: "codex",
          reachedType: nonReached,
          spendControlReached: false,
          primary: { usedPercent: 15, windowDurationMins: 300, resetsAt: reset5hSec },
          secondary: { usedPercent: 20, windowDurationMins: 10_080, resetsAt: reset7dSec },
        },
      ],
      nowMs,
    );
    assert.equal(healthy.hasObservation, true, `hasObservation for ${nonReached}`);
    assert.equal(healthy.exhausted, false, `exhausted should be false for ${nonReached}`);
    assert.equal(healthy.resetMs, undefined, `resetMs should be undefined for ${nonReached}`);
  }

  // Healthy cached snapshot with reachedType="not_reached" must not hijack parseCodexQuotaWait to 7d
  const parsedWithHealthyCache = parseCodexQuotaWait({
    errorText: "You've hit your usage limit. Please try again in 45m.",
    rateLimits: [
      {
        id: "codex",
        reachedType: "not_reached",
        primary: { usedPercent: 85, windowDurationMins: 300, resetsAt: reset5hSec },
        secondary: { usedPercent: 20, windowDurationMins: 10_080, resetsAt: reset7dSec },
      },
    ],
    nowMs,
  });
  assert.equal(parsedWithHealthyCache.matched, true);
  if (parsedWithHealthyCache.matched) {
    assert.equal(parsedWithHealthyCache.source, "upstream_error");
    assert.equal(parsedWithHealthyCache.cooldownUntilMs, nowMs + 45 * 60_000);
  }

  // 5. Fallback when no window >= 100%: short by default, long only when reachedType explicitly points to weekly/secondary
  const shortFallback = assessCodexRateLimitsSnapshot(
    [
      {
        id: "codex",
        spendControlReached: true,
        reachedType: "spend_control_reached",
        primary: { usedPercent: 75, windowDurationMins: 300, resetsAt: reset5hSec },
        secondary: { usedPercent: 30, windowDurationMins: 10_080, resetsAt: reset7dSec },
      },
    ],
    nowMs,
  );
  assert.equal(shortFallback.exhausted, true);
  assert.equal(shortFallback.resetMs, reset5hSec * 1000);

  const weeklyFallback = assessCodexRateLimitsSnapshot(
    [
      {
        id: "codex",
        reachedType: "weekly",
        primary: { usedPercent: 75, windowDurationMins: 300, resetsAt: reset5hSec },
        secondary: { usedPercent: 95, windowDurationMins: 10_080, resetsAt: reset7dSec },
      },
    ],
    nowMs,
  );
  assert.equal(weeklyFallback.exhausted, true);
  assert.equal(weeklyFallback.resetMs, reset7dSec * 1000);

  // Exhausted 5H without resetsAt must NOT borrow non-exhausted 7d resetsAt
  const missing5hReset = assessCodexRateLimitsSnapshot(
    [
      {
        id: "codex",
        reachedType: "usage_limit_reached",
        primary: { usedPercent: 100, windowDurationMins: 300 },
        secondary: { usedPercent: 25, windowDurationMins: 10_080, resetsAt: reset7dSec },
      },
    ],
    nowMs,
  );
  assert.equal(missing5hReset.exhausted, true);
  assert.equal(missing5hReset.resetMs, undefined);

  // 6. Multi-account refresh auto-clears wrongly locked full accounts and shortens 5H-only accounts from 7d to 5H
  const dir = makeTempDir();
  try {
    const coord = new AccountFailoverCoordinator({
      stateFilePath: path.join(dir, "failover.json"),
      now: () => nowMs,
    });
    for (const accId of ["slot-5h", "slot-full", "slot-7d"]) {
      coord.markCooldown({
        runtime: "codex",
        providerConfigId: "codex-official",
        accountId: accId,
        scopeKey: "*",
        cooldownUntilMs: reset7dSec * 1000,
        reason: "not_reached",
        source: "rate_limit_snapshot",
      });
    }

    const codexSvc = new CodexAccountService(
      {
        onNotification: () => () => undefined,
        readAccount: async (opts) => ({
          account: { type: "chatgpt", email: `${opts?.codexAccountId ?? "default"}@example.com`, planType: "pro" },
          requiresOpenaiAuth: false,
        }),
        readAccountRateLimits: async (opts) => {
          if (opts?.codexAccountId === "slot-5h") {
            return {
              rateLimits: {
                limitId: "codex",
                rateLimitReachedType: "primary",
                primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: reset5hSec },
                secondary: { usedPercent: 20, windowDurationMins: 10_080, resetsAt: reset7dSec },
              },
            };
          }
          if (opts?.codexAccountId === "slot-full") {
            return {
              rateLimits: {
                limitId: "codex",
                rateLimitReachedType: "not_reached",
                spendControlReached: false,
                primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: reset5hSec },
                secondary: { usedPercent: 18, windowDurationMins: 10_080, resetsAt: reset7dSec },
              },
            };
          }
          return {
            rateLimits: {
              limitId: "codex",
              rateLimitReachedType: "weekly",
              primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: reset5hSec },
              secondary: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: reset7dSec },
            },
          };
        },
        readAccountUsage: async () => ({}),
      },
      {
        now: () => nowMs,
        onSnapshotUpdated: ({ providerConfigId, accountId, usage, nowMs: ts }) => {
          if (!usage.supported || usage.rateLimits.length === 0) return;
          coord.reconcileCodexQuotaCooldown({
            providerConfigId: providerConfigId ?? "codex-official",
            accountId,
            rateLimits: usage.rateLimits,
            nowMs: ts,
          });
        },
      },
    );

    await Promise.all([
      codexSvc.getSnapshotForAccount("codex-official", "slot-5h", true, "manual"),
      codexSvc.getSnapshotForAccount("codex-official", "slot-full", true, "manual"),
      codexSvc.getSnapshotForAccount("codex-official", "slot-7d", true, "manual"),
    ]);

    assert.equal(
      coord.getPrimaryAccountCooldown("codex", "codex-official", "slot-5h")?.cooldownUntil,
      new Date(reset5hSec * 1000).toISOString(),
    );
    assert.equal(
      coord.getPrimaryAccountCooldown("codex", "codex-official", "slot-full"),
      undefined,
    );
    assert.equal(
      coord.getPrimaryAccountCooldown("codex", "codex-official", "slot-7d")?.cooldownUntil,
      new Date(reset7dSec * 1000).toISOString(),
    );
    codexSvc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("三档续接区分只读、本地断点、发布及破坏性操作，摘要有界脱敏", () => {
  const event = (item: Record<string, unknown>) => makeSessionOutputEntry(1, "item/completed", { item });
  const cmd = (command: string) => event({ type: "commandExecution", command });
  assert.equal(classifyTurnSideEffects(["ls", "rg foo", "git status", "cat a | head", "sed -n 1p a"].map(cmd)).tier, "none");
  const local = [event({ type: "fileChange", changes: [{ path: "src/test.ts" }] }),
    cmd("npm test"), cmd("git commit -m ok"), cmd("echo TOKEN=secretvalue > file"),
    event({ type: "agentMessage", text: "用例已通过" })];
  assert.equal(classifyTurnSideEffects(local).tier, "recoverable_local");
  const summary = buildInTurnCheckpointSummary(local);
  assert.ok(summary.includes("src/test.ts"));
  assert.match(summary, /npm test.*git commit/);
  assert.match(summary, /用例已通过/);
  assert.doesNotMatch(summary, /secretvalue/);
  assert.ok(buildInTurnCheckpointSummary(local, 64).length <= 64);
  for (const command of ["git push", "npm publish", "docker push", "rm -fr build", "rm -rf dist",
    "gateway_service.sh restart", "bash release_ios_app.sh", "package_gateway_npm.sh --publish",
    "kubectl apply -f a", "ssh host cmd", "git reset --hard", "git clean -fd", "drop table t",
    "curl -X POST https://example.org", "wget --post-data=data https://example.org"]) {
    assert.equal(classifyTurnSideEffects([cmd(command), ...local]).tier, "irreversible_external", command);
  }
  assert.equal(classifyTurnSideEffects([cmd("curl -d foo http://127.0.0.1:3000")]).tier, "recoverable_local");
  assert.equal(classifyTurnSideEffects([event({ type: "mcpToolCall", tool: "wechat_push_draft" })]).tier, "irreversible_external");
});

test("主错误隔离 stderr；未知失败跟随并发切换，不延长冷却", async () => {
  const noise = makeSessionOutputEntry(1, "log", {}, "500 403 exit code timed out");
  if (noise.message.type === "session-output") noise.message.payload.stream = "stderr";
  const events = [noise, makeSessionOutputEntry(2, "turn/completed", { turn: { error: { message: "UsageLimitExceeded" } } })];
  const coordinator = new AccountFailoverCoordinator();
  let active = "A";
  let switches = 0;
  coordinator.registerRuntime("codex", "default", {
    getActiveAccountId: () => active,
    getCandidates: () => ["A", "B"].map(id => ({ id, hasCredentials: true })),
    switchToAccount: id => { active = id; switches++; },
  });
  const run = (turnEvents: SessionTimelineEntry[]) => evaluateBotTurnRateLimitFailover({
    bridge: { coordinator }, provider: "codex", session: { id: "s", codexAccountId: "A", status: "failed" },
    turnEvents, attempt: 0, errorText: "执行失败（status=failed）", partialText: "已读取文件",
  });
  assert.equal((await run(events)).matched, true);
  const before = coordinator.getAccountCooldowns("codex", "default", "A");
  const follow = await run([]);
  assert.ok(follow.matched && follow.action === "retry" && follow.checkpoint);
  assert.deepEqual(coordinator.getAccountCooldowns("codex", "default", "A"), before);
  assert.equal(switches, 1);
});

test("预检只用缓存，单飞避开耗尽号，短冷无健康备号不落盘", async () => {
  assert.equal(MAX_FAILOVER_RETRIES_PER_TURN, 6);
  let now = Date.now();
  let active = "A";
  let switches = 0;
  const coordinator = new AccountFailoverCoordinator({ now: () => now });
  const candidates = ["A", "B", "C"].map(id => ({ id, hasCredentials: true, cachedRemainingPercent: id === "C" ? 80 : 0 }));
  coordinator.registerRuntime("codex", "default", {
    getActiveAccountId: () => active,
    getCandidates: () => candidates,
    switchToAccount: (id, probe) => { assert.equal(probe, undefined); active = id; switches++; },
  });
  const preflight = () => coordinator.ensureHealthyActiveAccount({ runtime: "codex", accountId: "A" });
  assert.deepEqual(await Promise.all([preflight(), preflight()]), ["C", "C"]);
  assert.equal(switches, 1);
  const run = () => evaluateBotTurnRateLimitFailover({ bridge: { coordinator, resolveActiveCodexAccountId: () => active },
    provider: "codex", attempt: 0, turnEvents: [], errorText: "HTTP 429 retry in 10s" });
  assert.deepEqual(await run(), { matched: false });
  assert.deepEqual(coordinator.getAccountCooldowns("codex", "default", "C"), []);
  candidates[1].cachedRemainingPercent = 60;
  assert.ok((await run()).matched);
  assert.equal(active, "B");
  coordinator.reconcileCodexQuotaCooldown({ accountId: "C", rateLimits: [{ id: "main", primary: { usedPercent: 10 } }] });
  assert.equal(coordinator.getAccountCooldowns("codex", "default", "C")[0]?.cooldownUntil, new Date(now + 60000).toISOString());
  now += 60000;
  assert.equal(coordinator.isAccountCoolingDown("codex", "default", "C"), false);
});

test("耗尽快照兜底尊重取消、上下文与重置边界", () => {
  const nowMs = Date.now();
  const rateLimits = [{ id: "main", primary: { usedPercent: 100, resetsAt: nowMs + 900000 } }];
  for (const errorText of ["cancelled", "gateway_restart", "context_length_exceeded", "prompt too long"]) {
    assert.equal(parseCodexQuotaWait({ rateLimits, nowMs, errorText, codexErrorInfo: "UsageLimitExceeded" }).matched, false);
  }
  const hit = parseCodexQuotaWait({ rateLimits, nowMs, errorText: "status=failed" });
  assert.ok(hit.matched && hit.cooldownUntilMs === nowMs + 900000);
  const expired = parseCodexQuotaWait({ rateLimits, nowMs: nowMs + 900001, errorText: "status=failed" });
  assert.ok(expired.matched && expired.reason === "transient_failover");
});

test("周冷却抵抗短报错和残缺快照，确认周额度恢复后可回落至 5h", () => {
  const nowMs = Date.now();
  const coord = new AccountFailoverCoordinator({ now: () => nowMs });
  const accountId = "weekly";
  const primary = { usedPercent: 100, windowDurationMins: 300, resetsAt: nowMs + 81 * 60_000 };
  const secondary = { usedPercent: 100, windowDurationMins: 10080, resetsAt: nowMs + 343500_000 };
  const sync = (p = primary, s?: typeof secondary) => coord.reconcileCodexQuotaCooldown({
    accountId, rateLimits: [{ id: "main", primary: p, secondary: s }],
  });
  const view = () => coord.getPrimaryAccountCooldown("codex", undefined, accountId);
  sync();
  sync(primary, secondary);
  for (const rateLimits of [[{ id: "main", primary: secondary, secondary: primary }], undefined]) {
    const parsed = parseCodexQuotaWait({ nowMs, errorText: "usage limit reached, try again in 5m", rateLimits });
    assert.ok(parsed.matched);
    if (rateLimits) assert.equal(parsed.windowType, "weekly");
    coord.markCooldown({ ...parsed, accountId });
  }
  sync();
  sync({ ...primary, usedPercent: 1 });
  assert.equal(view()?.cooldownUntil, new Date(secondary.resetsAt).toISOString());
  assert.equal(view()?.windowType, "weekly");
  sync(primary, { ...secondary, usedPercent: 2 });
  assert.equal(view()?.windowType, "5h");
  assert.equal(view()?.cooldownUntil, new Date(primary.resetsAt).toISOString());
});
