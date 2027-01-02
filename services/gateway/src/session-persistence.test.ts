import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { collectProtectedSessionIds, GatewayPersistence } from "./persistence.js";
import { sanitizeSessionError, SessionStore } from "./session-store.js";
import type { RemoteSession } from "./session.js";
import type { SessionCockpitSnapshot } from "./session-cockpit.js";
import type { SessionChangeIndexSnapshot } from "./session-change-index.js";

function session(revision: number): RemoteSession {
  return {
    id: "session-1",
    title: `revision-${revision}`,
    workspacePath: "/data/workspace",
    status: "completed",
    command: "codex",
    args: [],
    prompt: "persist",
    createdAt: "2026-08-26T00:00:00.000Z",
    lastUpdatedAt: new Date(revision).toISOString(),
  };
}

test("GatewayPersistence 合并保存会话并保持原数组格式", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-session-persistence-"));
  try {
    const persistence = new GatewayPersistence(tempDir);
    for (let revision = 1; revision <= 100; revision += 1) {
      persistence.saveSessions([session(revision)]);
    }
    await persistence.flushSessions();

    await persistence.close();
    await fs.access(path.join(tempDir, "sessions.sqlite"));
    await assert.rejects(fs.access(path.join(tempDir, "sessions.json")));
    const reloaded = new GatewayPersistence(tempDir);
    const parsed = reloaded.loadSessions();
    assert.equal(Array.isArray(parsed), true);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]?.title, "revision-100");
    await reloaded.close();
    assert.deepEqual(
      (await fs.readdir(tempDir)).filter((name) => name.endsWith(".tmp")),
      [],
    );
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("GatewayPersistence 保留 DeepSeek Harness Agent 模式元数据", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-session-preset-"));
  try {
    const persistence = new GatewayPersistence(tempDir);
    persistence.saveSessions([{
      ...session(1),
      provider: "deepseek-harness",
      agentPreset: "cordis",
      agentPresetName: "创造模式",
    }]);
    await persistence.flushSessions();

    const reloaded = new GatewayPersistence(tempDir).loadSessions()[0];
    assert.equal(reloaded?.agentPreset, "cordis");
    assert.equal(reloaded?.agentPresetName, "创造模式");
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("GatewayPersistence 按会话持久化驾驶舱、索引和独立 diff", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-session-insight-"));
  try {
    const persistence = new GatewayPersistence(tempDir);
    const cockpit: SessionCockpitSnapshot = {
      version: 1,
      sessionId: "session-1",
      completeness: "complete",
      sessionType: "development",
      status: "running",
      counts: {
        turns: 2,
        tools: 3,
        subagents: 0,
        activeSubagents: 0,
        peakParallelSubagents: 0,
        pendingApprovals: 0,
        pendingInputs: 0,
        warnings: 0,
        failures: 0,
      },
      plan: [],
      recentActivities: [],
      verification: [],
      artifacts: [],
      startedAt: "2026-09-10T00:00:00.000Z",
      updatedAt: "2026-09-10T00:01:00.000Z",
    };
    const changes: SessionChangeIndexSnapshot = {
      version: 1,
      sessionId: "session-1",
      files: {
        "src/a.ts": {
          path: "src/a.ts",
          status: "modified",
          insertions: 1,
          deletions: 1,
          hasLargeDiff: false,
          summary: "1 增 / 1 删",
          updatedAt: "2026-09-10T00:01:00.000Z",
          language: "TypeScript",
          module: "src",
        },
      },
      updatedAt: "2026-09-10T00:01:00.000Z",
      completeness: "complete",
    };

    for (let revision = 0; revision < 100; revision += 1) {
      persistence.saveSessionCockpit("session-1", {
        ...cockpit,
        counts: { ...cockpit.counts, tools: revision },
      });
      persistence.saveSessionChangeIndex("session-1", changes);
      persistence.saveSessionDiff("session-1", "src/a.ts", `diff revision ${revision}`);
    }
    await persistence.flushSessionInsights("session-1");

    const reloaded = new GatewayPersistence(tempDir);
    assert.equal(reloaded.loadSessionCockpit("session-1")?.counts.tools, 99);
    assert.equal(reloaded.loadSessionChangeIndex("session-1")?.files["src/a.ts"]?.language, "TypeScript");
    assert.equal(reloaded.loadSessionDiff("session-1", "src/a.ts"), "diff revision 99");
    const insightRoot = path.join(tempDir, "session-insights", "session-1");
    assert.equal((await fs.readdir(path.join(insightRoot, "diffs"))).length, 1);

    await persistence.deleteSessionInsights("session-1");
    await assert.rejects(fs.access(insightRoot));
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("sessions.sqlite 2s 合并节流、flush 保数据及 30 天冷归档跳过受保护引用会话", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-session-archive-"));
  try {
    const nowMs = Date.parse("2026-12-24T12:00:00.000Z");
    const oldIso = "2026-11-01T00:00:00.000Z";
    const freshIso = "2026-12-20T00:00:00.000Z";

    // 1. 准备引用保护现场：协作群 member-sessions.json 与 TaskBot chat/index.json
    await fs.mkdir(path.join(tempDir, "botgroups", "g1"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "botgroups", "g1", "member-sessions.json"),
      JSON.stringify({ dev: { sessionId: "stale-protected-bg" } }),
    );
    await fs.mkdir(path.join(tempDir, "taskbots", "bot1", "chat"), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, "taskbots", "bot1", "chat", "index.json"),
      JSON.stringify({ threads: [{ id: "primary", sessionId: "stale-protected-tb" }] }),
    );

    const persistence = new GatewayPersistence(tempDir, { sessionsWriteIntervalMs: 500 });
    const allSessions: RemoteSession[] = [
      { ...session(1), id: "stale-archive", status: "completed", lastUpdatedAt: oldIso },
      { ...session(2), id: "stale-running", status: "running", lastUpdatedAt: oldIso },
      { ...session(3), id: "stale-protected-bg", status: "completed", lastUpdatedAt: oldIso },
      { ...session(4), id: "stale-protected-tb", status: "failed", lastUpdatedAt: oldIso },
      { ...session(5), id: "fresh-done", status: "completed", lastUpdatedAt: freshIso },
    ];
    const store = new SessionStore(allSessions, (rows) => persistence.saveSessions(rows));
    // 节流验证：连续 save 后在 500ms 窗口内尚未落盘，flush 后一次性写最新状态
    persistence.saveSessions(allSessions);
    persistence.saveSessions(allSessions);
    assert.deepEqual(persistence.loadSessions(), []);
    await persistence.flushSessions();
    assert.equal(persistence.loadSessions().length, 5);

    const protectedIds = collectProtectedSessionIds(tempDir);
    assert.equal(protectedIds.has("stale-protected-bg"), true);
    assert.equal(protectedIds.has("stale-protected-tb"), true);

    const result = await persistence.archiveStaleSessions({
      maxAgeDays: 30,
      protectedSessionIds: protectedIds,
      nowMs,
      getCurrentSessions: () => store.listSessions(),
      onPruned: (ids, isStillEligible) => store.removeArchivedSessions(ids, isStillEligible),
    });
    assert.equal(result.archivedCount, 1);
    assert.equal(result.remainingCount, 4);
    assert.equal(store.listSessions().length, 4);

    const archiveRaw = await fs.readFile(path.join(tempDir, "sessions-archive-202611.json"), "utf8");
    const archived = JSON.parse(archiveRaw) as RemoteSession[];
    assert.deepEqual(archived.map((r) => r.id), ["stale-archive"]);
    assert.deepEqual(
      new GatewayPersistence(tempDir).loadSessions().map((r) => r.id).sort(),
      ["fresh-done", "stale-protected-bg", "stale-protected-tb", "stale-running"],
    );

    // 校验 sanitizeSessionError 提取错误码并脱敏
    const sanitized = sanitizeSessionError(
      new Error("codex_provider_port_in_use at http://127.0.0.1:8899 token Bearer secret123"),
    );
    assert.equal(sanitized.errorCode, "codex_provider_port_in_use");
    assert.ok(sanitized.errorSummary && !sanitized.errorSummary.includes("secret123"));
    assert.ok((sanitized.errorSummary?.length ?? 0) <= 160);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("archiveStaleSessions 在 flush 异步窗口内不丢失新建会话、不误删恢复为 running 的旧会话，且并发调用单飞", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-session-archive-race-"));
  try {
    const nowMs = Date.parse("2026-12-24T12:00:00.000Z");
    const oldIso = "2026-11-01T00:00:00.000Z";
    const freshIso = "2026-12-24T11:59:59.000Z";
    const persistence = new GatewayPersistence(tempDir, { sessionsWriteIntervalMs: 500 });
    const store = new SessionStore(
      [
        { ...session(1), id: "s-old-resumed", status: "completed", lastUpdatedAt: oldIso },
        { ...session(2), id: "s-old-drop", status: "completed", lastUpdatedAt: oldIso },
      ],
      (rows) => persistence.saveSessions(rows),
    );
    persistence.saveSessions(store.listSessions());

    // 在调用 archiveStaleSessions 的同一轮中（模拟 flush() 让出事件循环期间）：
    // 1) 新建 S_new；2) 将 s-old-resumed 恢复为 running；3) 并发发起两次 archiveStaleSessions
    const archivePromise1 = persistence.archiveStaleSessions({
      maxAgeDays: 30,
      protectedSessionIds: new Set<string>(),
      nowMs,
      getCurrentSessions: () => store.listSessions(),
      onPruned: (ids, isStillEligible) => store.removeArchivedSessions(ids, isStillEligible),
    });
    const archivePromise2 = persistence.archiveStaleSessions({
      maxAgeDays: 30,
      protectedSessionIds: new Set<string>(),
      nowMs,
      getCurrentSessions: () => store.listSessions(),
      onPruned: (ids, isStillEligible) => store.removeArchivedSessions(ids, isStillEligible),
    });
    assert.equal(archivePromise1, archivePromise2, "并发调用应共享同一单飞 Promise");

    store.saveSession({ ...session(3), id: "s-new", status: "running", lastUpdatedAt: freshIso });
    store.updateSession("s-old-resumed", (existing) => ({
      ...existing,
      status: "running",
      lastUpdatedAt: freshIso,
    }));

    const res = await archivePromise1;
    assert.equal(res.archivedCount, 1);
    assert.equal(res.remainingCount, 2);

    const onDiskIds = new GatewayPersistence(tempDir).loadSessions().map((r) => r.id).sort();
    assert.deepEqual(onDiskIds, ["s-new", "s-old-resumed"]);
    assert.equal(store.getSessionById("s-old-resumed")?.status, "running");
    assert.equal(store.getSessionById("s-new")?.status, "running");
    assert.equal(store.getSessionById("s-old-drop"), undefined);

    const archiveRaw = await fs.readFile(path.join(tempDir, "sessions-archive-202611.json"), "utf8");
    assert.deepEqual((JSON.parse(archiveRaw) as RemoteSession[]).map((r) => r.id), ["s-old-drop"]);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("archiveStaleSessions 对超过 7 天非受保护终态热会话截断摘要，且不触碰活跃/7天内/受保护会话", async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-compact-hot-"));
  try {
    const persistence = new GatewayPersistence(tempDir);
    const nowMs = Date.parse("2026-12-25T10:00:00.000Z");
    const tenDaysAgo = "2026-12-15T10:00:00.000Z";
    const twoDaysAgo = "2026-12-23T10:00:00.000Z";
    const longPrompt = "超长群上下文".repeat(200);
    const longTitle = "超长会话标题".repeat(40);

    const store = new SessionStore(
      [
        {
          ...session(1),
          id: "s-10d-terminal",
          status: "completed",
          prompt: longPrompt,
          latestPrompt: longPrompt,
          title: longTitle,
          lastUpdatedAt: tenDaysAgo,
        },
        {
          ...session(2),
          id: "s-10d-protected",
          status: "completed",
          prompt: longPrompt,
          latestPrompt: longPrompt,
          title: longTitle,
          lastUpdatedAt: tenDaysAgo,
        },
        {
          ...session(3),
          id: "s-10d-running",
          status: "running",
          prompt: longPrompt,
          latestPrompt: longPrompt,
          title: longTitle,
          lastUpdatedAt: tenDaysAgo,
        },
        {
          ...session(4),
          id: "s-2d-terminal",
          status: "failed",
          prompt: longPrompt,
          latestPrompt: longPrompt,
          title: longTitle,
          lastUpdatedAt: twoDaysAgo,
        },
      ],
      (sessions) => persistence.saveSessions(sessions),
    );
    persistence.saveSessions(store.listSessions());
    await persistence.flushSessions();

    const res = await persistence.archiveStaleSessions({
      maxAgeDays: 30,
      compactAgeDays: 7,
      protectedSessionIds: new Set(["s-10d-protected"]),
      nowMs,
      getCurrentSessions: () => store.listSessions(),
      onPruned: (ids, isStillEligible) => store.removeArchivedSessions(ids, isStillEligible),
      onCompacted: (compactor) => store.updateSessions(compactor).length,
    });

    assert.equal(res.archivedCount, 0);
    assert.equal(res.compactedCount, 1);
    assert.equal(res.remainingCount, 4);

    const compacted = store.getSessionById("s-10d-terminal")!;
    assert.ok(compacted.prompt.length <= 500 && compacted.prompt.endsWith("…"));
    assert.ok((compacted.latestPrompt?.length ?? 0) <= 500 && compacted.latestPrompt?.endsWith("…"));
    assert.ok((compacted.title?.length ?? 0) <= 120 && compacted.title?.endsWith("…"));

    assert.equal(store.getSessionById("s-10d-protected")?.prompt, longPrompt);
    assert.equal(store.getSessionById("s-10d-running")?.prompt, longPrompt);
    assert.equal(store.getSessionById("s-2d-terminal")?.prompt, longPrompt);

    const onDisk = new GatewayPersistence(tempDir).loadSessions();
    assert.equal(onDisk.find((r) => r.id === "s-10d-terminal")?.prompt.length, 500);
    assert.equal(onDisk.find((r) => r.id === "s-10d-protected")?.prompt, longPrompt);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test("sanitizeSessionError 自动推断常见错误码、支持兜底码并脱敏截断至 <=160 字符", () => {
  const rateLimit = sanitizeSessionError(
    new Error("HTTP 429 Too Many Requests at https://api.example.com/v1 with Bearer secret-token-123456"),
    "deepseek_turn_failed",
  );
  assert.equal(rateLimit.errorCode, "rate_limit");
  assert.ok(!rateLimit.errorSummary?.includes("https://api.example.com"));
  assert.ok(!rateLimit.errorSummary?.includes("secret-token-123456"));
  assert.ok((rateLimit.errorSummary?.length ?? 0) <= 160);

  const fallback = sanitizeSessionError("未知底层异常 sk_live_abcdef1234567890", "deepseek_turn_failed");
  assert.equal(fallback.errorCode, "deepseek_turn_failed");
  assert.ok(!fallback.errorSummary?.includes("sk_live_abcdef1234567890"));
});
