import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { loadGatewayConfig } from "./config.js";
import {
  assembleMemoryPromptContext,
  assembleMemoryPromptContextStructured,
  MEMORY_TOKEN_ESTIMATOR_ID,
} from "./memory-bridge/memory-context-assembler.js";
import { MemoryBridgeService } from "./memory-bridge/memory-bridge-service.js";
import { MemoryUsageStatsStore } from "./memory-bridge/memory-usage-stats-store.js";
import {
  buildBotProjectEntryUri,
  buildProjectEntryUri,
  isUriAllowedForScope,
  resolveCanonicalProjectId,
} from "./memory-bridge/memory-bridge-types.js";
import {
  createMemoryMcpServer,
  MEMORY_MCP_TOOLS,
  MemoryInternalClient,
} from "./memory-bridge/memory-mcp-server.js";
import { MemoryRouteService } from "./memory-bridge/memory-route.js";
import {
  MemoryToolPolicy,
  MemoryToolTokenRegistry,
  RCODEX_MEMORY_MCP_SERVER_NAME,
  supportsMemoryMcpForProvider,
} from "./memory-bridge/memory-tool-policy.js";
import { OpenVikingClient } from "./memory-bridge/openviking-client.js";

const execFileAsync = promisify(execFile);

async function createTempGitRepo(): Promise<{ dir: string; mainRepo: string; worktree: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-repo-"));
  const mainRepo = path.join(dir, "main-repo");
  const worktree = path.join(dir, "wt-group");
  await fs.mkdir(path.join(mainRepo, "src", "auth"), { recursive: true });
  await execFileAsync("git", ["init"], { cwd: mainRepo });
  await execFileAsync("git", ["config", "user.name", "Test"], { cwd: mainRepo });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: mainRepo });
  await fs.writeFile(
    path.join(mainRepo, "src", "auth", "token.ts"),
    "// Token 校验工具\nexport function verifySessionToken(token: string): boolean { return Boolean(token); }\n",
    "utf8",
  );
  await execFileAsync("git", ["add", "."], { cwd: mainRepo });
  await execFileAsync("git", ["commit", "-m", "init"], { cwd: mainRepo });
  await execFileAsync("git", ["worktree", "add", "-b", "botgroup/demo", worktree], { cwd: mainRepo });
  return { dir, mainRepo, worktree };
}

test("worktree 路径归一化到主仓 projectId 且 URI 越权严格拦截", async () => {
  const { dir, mainRepo, worktree } = await createTempGitRepo();
  try {
    const mainResolved = await resolveCanonicalProjectId(mainRepo);
    const wtResolved = await resolveCanonicalProjectId(worktree);
    assert.equal(wtResolved.canonicalRepoRoot, mainResolved.canonicalRepoRoot);
    assert.equal(wtResolved.projectId, mainResolved.projectId);

    const ctx = {
      projectId: wtResolved.projectId,
      botId: "rd-dev-claude",
      groupId: "product-design-studio",
    };
    assert.equal(
      isUriAllowedForScope(buildProjectEntryUri(wtResolved.projectId, "decisions", "adr-1"), ctx),
      true,
    );
    assert.equal(
      isUriAllowedForScope(
        buildBotProjectEntryUri("rd-dev-claude", wtResolved.projectId, "rules", "r1"),
        ctx,
      ),
      true,
    );
    assert.equal(
      isUriAllowedForScope(buildProjectEntryUri("other-project-00000000", "decisions", "adr-1"), ctx),
      false,
    );
    assert.equal(
      isUriAllowedForScope(
        buildBotProjectEntryUri("other-bot", wtResolved.projectId, "rules", "r1"),
        ctx,
      ),
      false,
    );
    assert.equal(
      isUriAllowedForScope(`viking://resources/projects/${wtResolved.projectId}/../secret.md`, ctx),
      false,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("assembleMemoryPromptContext 严格执行 L0/L1 字符预算硬截断", () => {
  const longIndex = "核心模块：\n" + "services/gateway/src/botgroup/botgroup-service.ts\n".repeat(60);
  const hits = Array.from({ length: 6 }, (_, i) => ({
    uri: `viking://resources/projects/demo/decisions/d-${i}.md`,
    title: `决策条目 ${i}`,
    scope: "project" as const,
    tier: "L2_EXPERIENCE" as const,
    status: i === 0 ? ("stale" as const) : ("active" as const),
    score: 0.9 - i * 0.1,
    abstract: "这是很长的决策摘要内容。".repeat(20),
    relatedPaths: ["services/gateway/src/index.ts"],
    staleReason: i === 0 ? "关联文件已变更" : undefined,
  }));
  const output = assembleMemoryPromptContext({
    repoMapIndex: longIndex,
    hits,
    maxChars: 1_200,
  });
  assert.ok(output.length <= 1_200, `actual length=${output.length}`);
  assert.match(output, /memory_read/);
  assert.match(output, /可能过期/);
});

test("OpenVikingClient 连续失败 3 次触发熔断并自动降级 FallbackMarkdownProvider", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-cb-"));
  let nowMs = 1_000_000;
  let fetchCalls = 0;
  try {
    const client = new OpenVikingClient({
      config: {
        enabled: true,
        baseUrl: "http://127.0.0.1:19999",
        requestTimeoutMs: 500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      now: () => nowMs,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("ECONNREFUSED");
      },
    });
    assert.equal(client.circuitState(), "closed");
    await assert.rejects(() => client.find({ query: "test" }));
    await assert.rejects(() => client.find({ query: "test" }));
    assert.equal(client.circuitState(), "closed");
    await assert.rejects(() => client.find({ query: "test" }));
    assert.equal(client.circuitState(), "open");

    // 冷却期内直接熔断拒绝，不再发起网络请求
    const callsBeforeOpen = fetchCalls;
    await assert.rejects(() => client.find({ query: "test" }), /openviking_circuit_open/);
    assert.equal(fetchCalls, callsBeforeOpen);

    // 冷却期过后进入半开探测
    nowMs += 31_000;
    assert.equal(client.circuitState(), "half_open");

    // MemoryBridgeService 在熔断或不可用时无感回落本地 Markdown
    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: true,
        baseUrl: "http://127.0.0.1:19999",
        requestTimeoutMs: 400,
        circuitFailureThreshold: 1,
        circuitCooldownMs: 30_000,
      },
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const ctx = { projectId: "proj-1", botId: "bot-a", groupId: "grp-1" };
    const written = await bridge.proposeInternal(ctx, {
      kind: "pitfall",
      title: "避免全量读 MEMORY.md",
      content: "使用 memory_search 检索后再 memory_read 展开，TOKEN=sk-secret-123456 应被脱敏。",
      relatedPaths: ["src/auth/token.ts"],
    }, { pinned: true });
    assert.equal(written.status, "written");
    assert.ok(written.uri);

    const hits = await bridge.search(ctx, "memory_search 检索");
    assert.equal(bridge.mode(), "fallback");
    assert.ok(hits.length >= 1);
    assert.equal(hits[0]!.uri, written.uri);
    const full = await bridge.read(ctx, written.uri!, "full");
    assert.ok(!full.includes("sk-secret-123456"), "敏感凭据必须脱敏");
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("增量 Repo Map 同步与 Git 变更自动标 stale + L3 宪法提案拦截", async () => {
  const { dir, mainRepo, worktree } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-sync-"));
  try {
    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      repoMapDebounceMs: 0,
    });
    const { projectId, canonicalRepoRoot } = await resolveCanonicalProjectId(worktree);
    const sync1 = await bridge.repoMapSync.syncNow(worktree, "startup");
    assert.equal(sync1.projectId, projectId);
    assert.equal(sync1.canonicalRepoRoot, canonicalRepoRoot);
    assert.ok(sync1.syncedModules >= 1);

    const ctx = { projectId, canonicalRepoRoot, botId: "rd-dev-claude", groupId: "g1" };
    const mapContent = await bridge.repoMap(ctx, { focusPath: "src/auth" });
    assert.match(mapContent, /verifySessionToken/);

    // 写入一条关联 src/auth/token.ts 的经验记忆
    const exp = await bridge.propose(ctx, {
      kind: "decision",
      title: "Auth Token 校验约定",
      content: "verifySessionToken 必须校验非空。",
      relatedPaths: ["src/auth/token.ts"],
      sourceCommit: sync1.headCommit.slice(0, 8),
    });
    assert.equal(exp.status, "written");

    // 模拟代码仓微改动（< 15 行）：源头降噪不触发误报 stale
    await fs.writeFile(
      path.join(mainRepo, "src", "auth", "token.ts"),
      "// Token 校验工具（注释微调）\nexport function verifySessionToken(token: string): boolean { return Boolean(token && token.trim()); }\n",
      "utf8",
    );
    await execFileAsync("git", ["add", "."], { cwd: mainRepo });
    await execFileAsync("git", ["commit", "-m", "minor comment tweak"], { cwd: mainRepo });
    const syncMicro = await bridge.repoMapSync.syncNow(worktree, "git_change");
    assert.ok(syncMicro.changedFiles.includes("src/auth/token.ts"));
    assert.equal(syncMicro.staleUris.includes(exp.uri!), false, "<15行微改动不得误标 stale");

    // 模拟实质性重构（>= 15 行）：触发关联条目自动标 stale
    const substantiveBody = [
      "// Token 校验工具 v2 实质性重构",
      ...Array.from({ length: 16 }, (_, idx) => `const TOKEN_STEP_${idx} = ${idx + 1};`),
      "export function verifySessionTokenV2(token: string): boolean { return token.length > 5 && TOKEN_STEP_0 > 0; }",
    ].join("\n") + "\n";
    await fs.writeFile(path.join(mainRepo, "src", "auth", "token.ts"), substantiveBody, "utf8");
    await execFileAsync("git", ["add", "."], { cwd: mainRepo });
    await execFileAsync("git", ["commit", "-m", "update token substantively"], { cwd: mainRepo });

    const sync2 = await bridge.repoMapSync.syncNow(worktree, "git_change");
    assert.ok(sync2.changedFiles.includes("src/auth/token.ts"));
    assert.ok(sync2.staleUris.includes(exp.uri!));

    const hitsAfterChange = await bridge.search(ctx, "Auth Token 校验约定");
    const staleHit = hitsAfterChange.find((h) => h.uri === exp.uri);
    assert.equal(staleHit?.status, "stale");

    // L3 项目级/全局规则默认通过脱敏与指纹校验后自动生效（不进待审队列），并支持后续召回与撤销
    const l3 = await bridge.propose(ctx, {
      kind: "rule",
      title: "全局新铁律",
      content: "所有修改必须通过单测。",
      promoteToConstitution: true,
    });
    assert.equal(l3.status, "written");
    assert.ok(l3.uri);
    const pending = await bridge.listPendingProposals();
    assert.equal(pending.length, 0);
    const l3Hits = await bridge.search(ctx, "全局新铁律 单测");
    assert.ok(l3Hits.some((h) => h.uri === l3.uri && h.tier === "L3_CONSTITUTION" && !h.pinned));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("rcodex_memory MCP 4 工具路由、作用域锁定、越权拦截与配置解析", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-mcp-"));
  try {
    assert.equal(MEMORY_MCP_TOOLS.length, 4);
    const cfg = loadGatewayConfig({
      GATEWAY_PORT: "9876",
      RCODEX_OPENVIKING_URL: "http://127.0.0.1:1933",
    });
    assert.equal(cfg.memoryInternalUrl, "http://127.0.0.1:9876/internal/memory-tools");
    assert.equal(cfg.openViking.enabled, true);
    assert.equal(cfg.openViking.baseUrl, "http://127.0.0.1:1933");

    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
    });
    const registry = new MemoryToolTokenRegistry();
    const policy = new MemoryToolPolicy({
      internalUrl: "http://127.0.0.1:8787/internal/memory-tools",
      tokenRegistry: registry,
    });
    const route = new MemoryRouteService({ bridge, tokenRegistry: registry });

    const scopeA = { projectId: "proj-a", botId: "bot-a", groupId: "grp-a" };
    const threadCfg = policy.mergeThreadConfig("sess-1", {}, true, scopeA);
    const mcpMap = threadCfg.mcp_servers as Record<string, { env: Record<string, string> }>;
    const token = mcpMap[RCODEX_MEMORY_MCP_SERVER_NAME]!.env.RCODEX_MEMORY_INTERNAL_TOKEN!;

    const claudeMcps = policy.claudeMcpServers("sess-1", scopeA);
    assert.ok(claudeMcps[RCODEX_MEMORY_MCP_SERVER_NAME]?.env.RCODEX_MEMORY_INTERNAL_TOKEN);

    const internalClient = new MemoryInternalClient({
      internalUrl: "http://127.0.0.1:8787/internal/memory-tools",
      token,
      sourceSessionId: "sess-1",
      fetch: async (_url, init) => {
        const res = await route.handleInternal({
          remoteAddress: "127.0.0.1",
          authorization: (init?.headers as Record<string, string>)?.authorization,
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response(JSON.stringify(res.body), {
          status: res.statusCode,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const server = createMemoryMcpServer(internalClient);
    assert.ok(server);

    const proposed = (await internalClient.call("memory_propose", {
      kind: "decision",
      title: "路由隔离约定",
      content: "内部接口仅允许 loopback 调用。",
    })) as { status: string; uri: string };
    assert.equal(proposed.status, "written");

    const searched = (await internalClient.call("memory_search", {
      query: "loopback",
      limit: 3,
    })) as { hits: Array<{ uri: string }> };
    assert.equal(searched.hits[0]!.uri, proposed.uri);

    const readRes = (await internalClient.call("memory_read", {
      uri: proposed.uri,
      level: "full",
    })) as { content: string };
    assert.match(readRes.content, /仅允许 loopback/);

    // 越权读取其他项目必须 403 拦截
    await assert.rejects(
      () =>
        internalClient.call("memory_read", {
          uri: "viking://resources/projects/other-proj/decisions/secret.md",
        }),
      /memory_uri_forbidden/,
    );

    // 非 loopback 地址必须 403 拒绝
    const remoteRes = await route.handleInternal({
      remoteAddress: "10.0.0.5",
      authorization: `Bearer ${token}`,
      body: { operation: "repo_map", sourceSessionId: "sess-1", arguments: {} },
    });
    assert.equal(remoteRes.statusCode, 403);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import type { RemoteSession, SessionTimelineEntry } from "./session.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

test("BotGroupService 集成 MemoryBridge：注入 L0/L1 压缩上下文、启用 memoryToolsEnabled 并异步沉淀经验", async () => {
  const { dir, mainRepo } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-bg-"));
  try {
    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const { bot } = await taskBotStore.createBot({
      id: "dev-bot",
      name: "主程研发",
      provider: "codex",
      permissionMode: "auto",
    });
    const groupStore = new BotGroupStore(dataDir);
    await groupStore.ensureRoot();
    const group = await groupStore.createGroup({
      id: "grp-mem",
      name: "记忆联调群",
      workspacePath: mainRepo,
      worktreeMode: "direct",
      members: [{ botId: bot.id, role: "lead", handle: "dev", focus: "研发" }],
    });

    const flashProvider = {
      id: "flash-test",
      name: "Flash",
      type: "openai-compatible" as const,
      enabled: true,
      baseUrl: "https://mock-llm.local/v1",
      apiKey: "mock-key",
      models: ["deepseek-v4-1-flash-1017"],
      defaultModel: "deepseek-v4-1-flash-1017",
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    };
    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      providers: {
        list: () => [flashProvider],
        get: (id) => (id === flashProvider.id ? flashProvider : undefined),
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    items: [
                      {
                        kind: "rule",
                        title: "verifySessionToken 边界校验规则",
                        content: "verifySessionToken 对空字符串统一返回 false。",
                        relatedPaths: ["src/auth/token.ts"],
                        confidence: 0.94,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      repoMapDebounceMs: 0,
    });
    const { projectId } = await resolveCanonicalProjectId(mainRepo);
    await bridge.propose(
      { projectId, canonicalRepoRoot: mainRepo, botId: bot.id, groupId: group.id },
      {
        kind: "pitfall",
        title: "Token 校验必须拒绝空字符串",
        content: "verifySessionToken 必须拦截空字符串，防止匿名放行。",
        relatedPaths: ["src/auth/token.ts"],
      },
    );

    const capturedStarts: Array<{
      prompt: string;
      hiddenInstructions?: string;
      memoryToolsEnabled?: boolean;
    }> = [];
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const sessionsById = new Map<string, RemoteSession>();
    let seq = 0;

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `mem_sess_${++seq}`;
        capturedStarts.push({
          prompt: input.prompt,
          hiddenInstructions: input.hiddenInstructions,
          memoryToolsEnabled: input.memoryToolsEnabled,
        });
        const now = new Date().toISOString();
        const session = {
          id,
          sessionType: "development",
          title: input.title ?? id,
          status: "completed",
          provider: input.provider ?? "codex",
          workspacePath: input.workspacePath,
          createdAt: now,
          updatedAt: now,
          events: [],
          approvals: [],
        } as unknown as RemoteSession;
        sessionsById.set(id, session);
        eventsBySession.set(id, [
          {
            seq: 1,
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: {
                    type: "agentMessage",
                    phase: "final_answer",
                    text: "已核对 verifySessionToken，确认对空字符串返回 false 并补充边界校验说明。",
                  },
                },
              },
            },
          } as unknown as SessionTimelineEntry,
        ]);
        return session;
      },
      getSessionById: (id) => sessionsById.get(id),
      waitForSessionTerminal: async (id) => sessionsById.get(id)!,
      listRecentSessionEvents: (id) => eventsBySession.get(id) ?? [],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: () => () => {},
    };

    const service = new BotGroupService({
      store: groupStore,
      taskBotStore,
      sessions: fakeSessions,
      memoryBridge: bridge,
    });

    try {
      await service.sendGroupMessage(group.id, { content: "@dev 请检查 verifySessionToken" });
      await service.waitForIdle();
      await bridge.flushBatchBuffers();
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(capturedStarts.length, 1);
      assert.equal(capturedStarts[0]!.memoryToolsEnabled, true);
      assert.match(capturedStarts[0]!.prompt, /记忆与项目索引（L0\/L1 按需指针）/);
      assert.match(capturedStarts[0]!.prompt, /verifySessionToken/);

      const afterHits = await bridge.search(
        { projectId, botId: bot.id, groupId: group.id },
        "verifySessionToken 边界校验",
      );
      assert.ok(afterHits.some((h) => h.scope === "bot_project"));
    } finally {
      await service.dispose();
      bridge.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("检索阈值/去噪/excludeStale/目录级stale/query提纯与续聊RepoMap去重按能力接线", async () => {
  const { dir, mainRepo, worktree } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-p0p1-"));
  try {
    const { projectId, canonicalRepoRoot } = await resolveCanonicalProjectId(worktree);
    const findPayloads: Array<Record<string, unknown>> = [];
    let remoteHits: Array<{ uri: string; score: number; tags: string[]; abstract: string }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "ok", version: "1.9.0" }), { status: 200 });
      }
      if (url.includes("/api/v1/search/find")) {
        findPayloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(
          JSON.stringify({ status: "ok", result: { memories: remoteHits, resources: [], skills: [] } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: "ok", result: {} }), { status: 200 });
    };

    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: true,
        baseUrl: "http://127.0.0.1:19998",
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      fetchImpl: mockFetch,
      repoMapDebounceMs: 0,
    });
    await bridge.initialize();

    const sync1 = await bridge.repoMapSync.syncNow(worktree, "startup");
    const ctx = { projectId, canonicalRepoRoot, botId: "rd-dev-claude", groupId: "g-p0p1" };

    // 1. search() 透传 scoreThreshold=0.45 并本地过滤低分项、远端 /repo-map/ 与 legacy-memory.md
    remoteHits = [
      { uri: `viking://resources/projects/${projectId}/repo-map/modules/src-auth.md`, score: 0.95, tags: ["scope=project"], abstract: "旧 repo map" },
      { uri: "viking://agent/bots/rd-dev-claude/global/rules/legacy-memory.md", score: 0.92, tags: ["scope=bot_global"], abstract: "旧 legacy memory" },
      { uri: `viking://resources/projects/${projectId}/decisions/low.md`, score: 0.39, tags: ["scope=project"], abstract: "低相关噪声" },
      { uri: `viking://resources/projects/${projectId}/decisions/high.md`, score: 0.72, tags: ["scope=project"], abstract: "高相关决策：" + "A".repeat(310) },
    ];
    const filtered = await bridge.search(ctx, "校验 Token 规则");
    assert.equal(findPayloads[0]?.score_threshold, 0.45);
    assert.deepEqual(
      filtered.map((h) => h.uri),
      [`viking://resources/projects/${projectId}/decisions/high.md`],
    );

    // 2. 深层目录前缀匹配 stale + 浅层目录(<=2层无后缀)降噪 + excludeStale 默认隔离 + 非 MCP 放宽单条摘要至 360 字且关闭工具提示
    // 模拟切入 OV 前已存在的本地记忆。
    await bridge.updateOpenVikingConfig({ enabled: false });
    const shallowDirProp = await bridge.propose(ctx, {
      kind: "pitfall",
      title: "浅层目录降噪样本",
      content: "src/auth 为浅层目录不应连坐标 stale。",
      relatedPaths: ["src/auth/"],
    });
    const dirProp = await bridge.propose(ctx, {
      kind: "pitfall",
      title: "目录级关联踩坑",
      content: "src/auth/v2 目录下禁止跳过验签。",
      relatedPaths: ["src/auth/v2/"],
    });
    const unrelatedDirProp = await bridge.propose(ctx, {
      kind: "pitfall",
      title: "无关前缀目录",
      content: "src/auth/v 目录不应被 src/auth/v2 变更误标。",
      relatedPaths: ["src/auth/v"],
    });
    await bridge.updateOpenVikingConfig({ enabled: true });
    const staleUris = await bridge.governanceStore.markProjectEntriesStale(
      projectId,
      ["src/auth/v2/token.ts"],
      sync1.headCommit,
    );
    assert.ok(!staleUris.includes(shallowDirProp.uri!));
    assert.ok(staleUris.includes(dirProp.uri!));
    assert.ok(!staleUris.includes(unrelatedDirProp.uri!));

    remoteHits = [
      { uri: dirProp.uri!, score: 0.88, tags: ["scope=project", "status=stale"], abstract: "已过期条目" },
      { uri: `viking://resources/projects/${projectId}/decisions/high.md`, score: 0.75, tags: ["scope=project"], abstract: "长摘要：" + "B".repeat(330) },
    ];
    const noMcpAssembled = await bridge.assemblePromptContextWithTrace(ctx, "Token 长摘要校验", {
      includeToolHint: false,
      snippetMaxChars: 360,
    });
    assert.doesNotMatch(noMcpAssembled.promptText, /memory_read/);
    assert.doesNotMatch(noMcpAssembled.promptText, /已过期条目/);
    assert.ok(noMcpAssembled.promptText.includes("B".repeat(260)), "非 MCP 运行时单条摘要应放宽至 360 字");

    const withStaleAssembled = await bridge.assemblePromptContextWithTrace(ctx, "Token 含过期排查", {
      excludeStale: false,
    });
    assert.match(withStaleAssembled.promptText, /已过期条目/);
    assert.match(withStaleAssembled.promptText, /可能过期/);

    // 3. buildMemoryQueryHint 去工作树路径噪声、保留核心路径/符号与问句且限长 400 字
    const { BotGroupService, buildMemoryQueryHint } = await import("./botgroup/botgroup-service.js");
    const longTask = [
      `工作树：${worktree}/（分支 botgroup/product-design-studio）。`,
      `请查看 [memory-bridge-service.ts](file://${worktree}/services/gateway/src/memory-bridge/memory-bridge-service.ts) 中的 \`assemblePromptContextWithTrace\` 为什么总召回无关条目？`,
      "补充说明：".repeat(80),
    ].join(" ");
    const queryHint = buildMemoryQueryHint([{ task: longTask }]);
    assert.ok([...queryHint].length <= 400);
    assert.doesNotMatch(queryHint, /_worktrees/);
    assert.match(queryHint, /services\/gateway\/src\/memory-bridge\/memory-bridge-service\.ts/);
    assert.match(queryHint, /assemblePromptContextWithTrace/);
    assert.equal(buildMemoryQueryHint([{ task: "继续吧" }]), "继续吧");

    // 4. BotGroupService 续聊去重 L0 RepoMap、rebuild fallback 恢复注入、以及按 Provider 能力门控工具提示
    const { BotGroupStore } = await import("./botgroup/botgroup-store.js");
    const { TaskBotStore } = await import("./taskbot-store.js");
    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const groupStore = new BotGroupStore(dataDir);
    await groupStore.ensureRoot();

    const codexBot = (await taskBotStore.createBot({
      id: "dev-codex-mem",
      name: "研发",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: mainRepo,
    })).bot;
    const dsBot = (await taskBotStore.createBot({
      id: "qa-ds-mem",
      name: "测试",
      provider: "deepseek-harness",
      model: "deepseek-chat",
      workspacePath: mainRepo,
    })).bot;
    await taskBotStore.writeCoreFiles(codexBot.id, { memory: "codex 已有长期记忆" });
    await taskBotStore.writeCoreFiles(dsBot.id, { memory: "deepseek 已有长期记忆" });

    const group = await groupStore.createGroup({
      name: "记忆P0P1验证群",
      workspacePath: mainRepo,
      worktreeMode: "direct",
      orchestration: { autonomousEnabled: false },
      members: [
        { botId: codexBot.id, role: "lead", handle: "dev" },
        { botId: dsBot.id, role: "reviewer", handle: "qa" },
      ],
    });

    const startCalls: Array<{ prompt: string; hiddenInstructions?: string; memoryToolsEnabled?: boolean }> = [];
    const continueCalls: Array<{ prompt: string }> = [];
    let failNextContinue = false;
    let seqId = 0;
    const sessionsById = new Map<string, import("./session.js").RemoteSession>();
    const eventsBySession = new Map<string, import("./session-history.js").SessionTimelineEntry[]>();
    const pushReply = (id: string, text: string) => {
      eventsBySession.set(id, [{
        seq: 1,
        message: {
          type: "session-output",
          sessionId: id,
          payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text } } },
        },
      } as unknown as import("./session-history.js").SessionTimelineEntry]);
    };

    const fakeSessions: import("./taskbot-service.js").TaskBotSessionManager = {
      startSession: async (input) => {
        seqId += 1;
        const id = `mem-s-${seqId}`;
        const sess: import("./session.js").RemoteSession = {
          id,
          sessionType: "development",
          title: input.title || "mock",
          provider: input.provider || "codex",
          workspacePath: input.workspacePath || mainRepo,
          status: "completed",
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
          command: "mock",
          args: [],
          prompt: input.prompt,
        };
        sessionsById.set(id, sess);
        startCalls.push({
          prompt: input.prompt,
          hiddenInstructions: input.hiddenInstructions,
          memoryToolsEnabled: input.memoryToolsEnabled,
        });
        pushReply(id, "已完成首轮/重建核对。");
        return sess;
      },
      continueSession: async (input) => {
        if (failNextContinue) {
          failNextContinue = false;
          throw new Error("native_resume_lost");
        }
        continueCalls.push({ prompt: input.prompt });
        const sess = sessionsById.get(input.sessionId)!;
        pushReply(input.sessionId, "已完成续聊核对。");
        return sess;
      },
      getSessionById: (id) => sessionsById.get(id),
      waitForSessionTerminal: async (id) => sessionsById.get(id)!,
      listRecentSessionEvents: (id) => eventsBySession.get(id) ?? [],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: () => () => {},
    };

    assert.equal(supportsMemoryMcpForProvider("codex"), true);
    assert.equal(supportsMemoryMcpForProvider("claude-code"), true);
    assert.equal(supportsMemoryMcpForProvider("antigravity"), true);
    assert.equal(supportsMemoryMcpForProvider("acp"), true);
    assert.equal(supportsMemoryMcpForProvider("deepseek-harness"), false);

    const groupSvc = new BotGroupService({
      store: groupStore,
      taskBotStore,
      sessions: fakeSessions,
      memoryBridge: bridge,
    });

    try {
      // 4a. codex 首轮：注入 L0 RepoMap + 工具提示 + memoryToolsEnabled=true
      await groupSvc.sendGroupMessage(group.id, { content: "@dev 首轮排查 Token" });
      await groupSvc.waitForIdle();
      assert.equal(startCalls.length, 1);
      assert.equal(startCalls[0]!.memoryToolsEnabled, true);
      assert.match(startCalls[0]!.prompt, /项目结构索引（L0 Repo Map）/);
      assert.match(startCalls[0]!.prompt, /memory_read/);
      assert.match(startCalls[0]!.hiddenInstructions ?? "", /已启用按需检索工具/);

      // 4b. codex 续聊且 headCommit 未变：跳过 L0 RepoMap 重复注入
      await groupSvc.sendGroupMessage(group.id, { content: "@dev 续聊排查 Token" });
      await groupSvc.waitForIdle();
      assert.equal(continueCalls.length, 1);
      assert.doesNotMatch(continueCalls[0]!.prompt, /项目结构索引（L0 Repo Map）/);

      // 4c. codex 续聊失败触发 rebuild fallback：恢复 L0 RepoMap 注入
      failNextContinue = true;
      await groupSvc.sendGroupMessage(group.id, { content: "@dev 断线重建排查 Token" });
      await groupSvc.waitForIdle();
      assert.equal(startCalls.length, 2);
      assert.match(startCalls[1]!.prompt, /项目结构索引（L0 Repo Map）/);

      // 4d. deepseek-harness（不支持 MCP）：不启 memoryToolsEnabled，静态与动态提示均不引导 memory_read
      await groupSvc.sendGroupMessage(group.id, { content: "@qa 请核对 Token" });
      await groupSvc.waitForIdle();
      const dsCall = startCalls[2]!;
      assert.equal(dsCall.memoryToolsEnabled, undefined);
      assert.doesNotMatch(dsCall.prompt, /memory_read/);
      assert.doesNotMatch(dsCall.hiddenInstructions ?? "", /已启用按需检索工具/);
    } finally {
      await groupSvc.dispose();
      bridge.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("MemoryUsageStatsStore 支持原子落盘、重启恢复、跨日归档与 30 天有界裁剪及坏文件容错", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-usage-stats-"));
  try {
    let clock = new Date(2026, 11, 1, 10, 0, 0);
    const store1 = new MemoryUsageStatsStore(dataDir, {
      flushDebounceMs: 20,
      now: () => clock,
    });
    await store1.load();
    store1.record({
      findCalls: 2,
      totalFindLatencyMs: 300,
      findCacheHits: 1,
      findSkippedLowSignal: 3,
      writeCalls: 4,
      distillCalls: 1,
      distillItems: 2,
    });
    store1.dispose();

    const rawFile = await fs.readFile(store1.filePath, "utf8");
    const stat = await fs.stat(store1.filePath);
    assert.equal(stat.mode & 0o777, 0o600);
    assert.match(rawFile, /"version": 1/);

    // 同一天重启后重新 load：今日与累计完全恢复
    const store2 = new MemoryUsageStatsStore(dataDir, {
      flushDebounceMs: 20,
      now: () => clock,
    });
    await store2.load();
    const snapSameDay = store2.getSnapshot();
    assert.equal(snapSameDay.dayKey, "2026-12-01");
    assert.equal(snapSameDay.findCalls, 2);
    assert.equal(snapSameDay.findAvgLatencyMs, 150);
    assert.equal(snapSameDay.savedRequestsTotal, 4);
    assert.equal(snapSameDay.writeCalls, 4);
    assert.equal(snapSameDay.distillCalls, 1);
    assert.equal(snapSameDay.distillItems, 2);
    assert.equal(snapSameDay.lifetime?.trackedDays, 1);
    assert.equal(snapSameDay.lifetime?.findCalls, 2);

    // 连续跨 35 天写入：recentDays 严格裁剪 <= 30 天，lifetime 持续累计
    for (let offset = 1; offset <= 35; offset += 1) {
      clock = new Date(2026, 11, 1 + offset, 9, 0, 0);
      store2.record({ findCalls: 1, totalFindLatencyMs: 100 });
    }
    await store2.flush();

    const diskAfterRollover = JSON.parse(await fs.readFile(store2.filePath, "utf8")) as {
      recentDays: Array<{ dayKey: string }>;
      today: { dayKey: string };
      lifetime: { counts: { findCalls: number } };
    };
    assert.equal(diskAfterRollover.recentDays.length, 30);
    assert.equal(diskAfterRollover.lifetime.counts.findCalls, 37);

    const snapFinal = store2.getSnapshot();
    assert.equal(snapFinal.findCalls, 1);
    assert.equal(snapFinal.lifetime?.findCalls, 37);
    assert.equal(snapFinal.lifetime?.trackedDays, 31);
    store2.dispose();

    // 损坏 JSON 文件安全降级不抛错
    await fs.writeFile(store2.filePath, "{corrupted-json", "utf8");
    const storeCorrupt = new MemoryUsageStatsStore(dataDir, { now: () => clock });
    await storeCorrupt.load();
    assert.equal(storeCorrupt.getSnapshot().findCalls, 0);
    storeCorrupt.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("MemoryBridgeService 重启后保留当日及累计记忆用量统计", async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bridge-usage-"));
  try {
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v1/search/find")) {
        return new Response(
          JSON.stringify({ result: { memories: [], resources: [], skills: [] } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ status: "ok" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const bridge1 = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: true,
        baseUrl: "http://127.0.0.1:1933",
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      fetchImpl: fetchMock,
    });
    await bridge1.initialize();

    await bridge1.search({ projectId: "proj-u" }, "继续吧"); // 低信号跳过 -> findSkippedLowSignal +1
    await bridge1.search({ projectId: "proj-u" }, "检查 Gateway 重启日志"); // findCalls +1
    await bridge1.search({ projectId: "proj-u" }, "检查 Gateway 重启日志"); // 缓存命中 -> findCacheHits +1
    bridge1.dispose();

    // 模拟 Gateway 重启后重建 MemoryBridgeService 并 initialize()
    const bridge2 = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: true,
        baseUrl: "http://127.0.0.1:1933",
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      fetchImpl: fetchMock,
    });
    await bridge2.initialize();
    const restored = bridge2.getUsageStats();
    assert.equal(restored.findCalls, 1);
    assert.equal(restored.findSkippedLowSignal, 1);
    assert.equal(restored.findCacheHits, 1);
    assert.equal(restored.savedRequestsTotal, 2);
    assert.equal(restored.lifetime?.findCalls, 1);
    assert.equal(restored.lifetime?.savedRequestsTotal, 2);
    assert.equal(restored.lifetime?.trackedDays, 1);
    bridge2.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("buildMemoryQueryHint 为短拍板补充 ask_user 议题且放宽 Pinned Top-5 与 bot_project 必读规范召回", async () => {
  const { dir, mainRepo } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pinned5-"));
  try {
    const { projectId, canonicalRepoRoot } = await resolveCanonicalProjectId(mainRepo);
    const searchCalls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "ok", version: "1.9.0" }), { status: 200 });
      }
      if (url.includes("/api/v1/search/find")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
        searchCalls.push(body.query ?? "");
        return new Response(
          JSON.stringify({
            status: "ok",
            result: {
              memories: [
                {
                  uri: `viking://resources/projects/${projectId}/decisions/semantic-hit.md`,
                  score: 0.85,
                  tags: ["scope=project"],
                  abstract: "语义命中决策：Android 构建号采用 YMMDDHHmm 递增格式。",
                },
              ],
              resources: [],
              skills: [],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: "ok", result: {} }), { status: 200 });
    };

    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: true,
        baseUrl: "http://127.0.0.1:19996",
        requestTimeoutMs: 1_500,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      fetchImpl: mockFetch,
      repoMapDebounceMs: 0,
    });
    await bridge.initialize();

    const ctx = { projectId, canonicalRepoRoot, botId: "ops-bot", groupId: "grp-p1" };

    // 模拟切入 OV 前已存在的本地记忆。
    await bridge.updateOpenVikingConfig({ enabled: false });
    // 1. 连续写入 5 条 Pinned 铁律 + 1 条非置顶 bot_project 成员必读规范
    for (let i = 1; i <= 5; i += 1) {
      await bridge.proposeInternal(
        { projectId, canonicalRepoRoot, groupId: ctx.groupId },
        {
          kind: "rule",
          title: `项目铁律 ${i}`,
          content: `铁律正文 ${i}：Android 构建禁止越界或变更签名密钥。`,
        },
        { forceCreate: true, pinned: true },
      );
    }
    await bridge.proposeInternal(
      { projectId, canonicalRepoRoot, botId: ctx.botId },
      {
        kind: "rule",
        title: "运维成员项目必读规范",
        content: "bot_project 必读规范：Android 测试包交付必须附带 HTTP 200 局域网下载链接。",
      },
      { forceCreate: true, pinned: false, explicitScope: "bot_project" },
    );

    await bridge.updateOpenVikingConfig({ enabled: true });
    // 2. buildMemoryQueryHint 为短拍板补充 ask_user 上下文，避免触发 isTrivialRecallQuery 检索盲区
    const { buildMemoryQueryHint } = await import("./botgroup/botgroup-service.js");
    const { isTrivialRecallQuery } = await import("./memory-bridge/memory-bridge-service.js");
    const enrichedHint = buildMemoryQueryHint(
      [{ task: "选择方案 1：推荐方案：立即按此方案落库" }],
      [
        {
          id: "m1",
          groupId: ctx.groupId,
          seq: 1,
          senderType: "bot",
          senderBotId: ctx.botId,
          senderName: "PM",
          kind: "chat",
          mentions: [],
          content: "建议将 Android build-number 与记忆召回规则一次补齐。",
          meta: {
            askUser: true,
            askUserQuestion: "是否立刻修复 Android 构建号与记忆链路断点？",
          },
          createdAt: new Date().toISOString(),
        },
      ],
    );
    assert.match(enrichedHint, /相关议题：/);
    assert.match(enrichedHint, /Android 构建号/);
    assert.equal(isTrivialRecallQuery("选择方案 1：推荐方案：立即执行"), true);
    assert.equal(isTrivialRecallQuery(enrichedHint), false);

    // 3. Top-5 Pinned + bot_project 必读规范 + 语义命中同时进入 recalledEntries 且不互相挤占
    const assembled = await bridge.assemblePromptContextWithTrace(ctx, enrichedHint, { maxChars: 6_000 });
    assert.equal(searchCalls.length, 1);
    const titles = assembled.trace.recalledEntries.map((e) => e.title);
    for (let i = 1; i <= 5; i += 1) {
      assert.ok(titles.includes(`项目铁律 ${i}`), `缺少第 ${i} 条 Pinned 铁律`);
    }
    assert.ok(titles.includes("运维成员项目必读规范"), "同一成员 bot_project 必读规范必须稳定召回");
    assert.ok(
      assembled.trace.recalledEntries.some((e) => e.uri.endsWith("semantic-hit.md")),
      "放宽 Pinned 槽位后语义命中仍应保留进入召回列表",
    );

    bridge.dispose();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("MemoryRouteService 记录 4 类记忆工具调用轨迹、脱敏截断并按时间窗/上限消费", async () => {
  let fakeNowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const registry = new MemoryToolTokenRegistry();
  const fakeBridge: ConstructorParameters<typeof MemoryRouteService>[0]["bridge"] = {
    mode: () => "fallback",
    async search(_ctx, query) {
      if (query === "boom") {
        throw new Error("search_backend_down");
      }
      return [
        {
          uri: "viking://projects/p1/decisions/d1.md",
          title: "决策一",
          scope: "project",
          abstract: "摘要",
          score: 0.9,
        },
        {
          uri: "viking://projects/p1/decisions/d2.md",
          title: "决策二",
          scope: "project",
          abstract: "摘要二",
          score: 0.8,
        },
      ];
    },
    async read(_ctx, uri, _level) {
      if (uri.includes("forbidden")) {
        throw new Error("memory_uri_forbidden");
      }
      if (uri.includes("no-heading")) {
        return "不包含标题的摘要内容 SECRET_BODY_SHOULD_NOT_LEAK";
      }
      return "---\nid: mem_1\n---\n# 标题中的Token=sk-" + "1234567890abcdef1234567890\n\n这里是敏感正文内容 SECRET_BODY_NEVER_IN_TRACE";
    },
    async repoMap() {
      return "# L0 Repo Map\nsecret-repo-map-body";
    },
    async propose() {
      return {
        id: "mem_prop_1",
        status: "written",
        uri: "viking://projects/p1/rules/new-rule.md",
      };
    },
    async getEntryTitle(uri) {
      return uri.includes("no-heading") ? "回退索引标题" : undefined;
    },
    recordTurnAsync: () => undefined,
    syncRepoMapAsync: () => undefined,
    assemblePromptContext: async () => "",
    dispose: () => undefined,
  };

  const route = new MemoryRouteService({
    bridge: fakeBridge,
    tokenRegistry: registry,
    now: () => fakeNowMs,
  });

  const tokBot1 = registry.issue("sess-b1", {
    projectId: "proj-1",
    groupId: "grp-1",
    botId: "bot-1",
  });
  const tokBot2 = registry.issue("sess-b2", {
    projectId: "proj-1",
    groupId: "grp-1",
    botId: "bot-2",
  });

  const turnStart = fakeNowMs;

  // 1. memory_search 命中 + 长查询与凭据脱敏截断（<= 120）
  const longQuery = `token=${"sk-"}1234567890abcdef1234567890 ${"超长检索关键词".repeat(30)}`;
  const searchRes = await route.handleInternal({
    remoteAddress: "127.0.0.1",
    authorization: `Bearer ${tokBot1}`,
    body: {
      operation: "memory_search",
      sourceSessionId: "sess-b1",
      arguments: { query: longQuery },
    },
  });
  assert.equal(searchRes.statusCode, 200);

  // 2. memory_read（Markdown 标题提取 + getEntryTitle 回退 + 403 forbidden）
  fakeNowMs += 10;
  await route.handleInternal({
    remoteAddress: "127.0.0.1",
    authorization: `Bearer ${tokBot1}`,
    body: {
      operation: "memory_read",
      sourceSessionId: "sess-b1",
      arguments: { uri: "viking://projects/p1/decisions/d1.md", level: "full" },
    },
  });
  fakeNowMs += 10;
  await route.handleInternal({
    remoteAddress: "127.0.0.1",
    authorization: `Bearer ${tokBot1}`,
    body: {
      operation: "memory_read",
      sourceSessionId: "sess-b1",
      arguments: { uri: "viking://projects/p1/decisions/no-heading.md", level: "abstract" },
    },
  });
  fakeNowMs += 10;
  const forbiddenRes = await route.handleInternal({
    remoteAddress: "127.0.0.1",
    authorization: `Bearer ${tokBot1}`,
    body: {
      operation: "memory_read",
      sourceSessionId: "sess-b1",
      arguments: { uri: "viking://projects/p1/forbidden.md", level: "full" },
    },
  });
  assert.equal(forbiddenRes.statusCode, 403);

  // 3. memory_propose + repo_map + error
  fakeNowMs += 10;
  await route.handleInternal({
    remoteAddress: "127.0.0.1",
    authorization: `Bearer ${tokBot1}`,
    body: {
      operation: "memory_propose",
      sourceSessionId: "sess-b1",
      arguments: {
        kind: "rule",
        title: "新增规则标题",
        content: "SECRET_PROPOSE_CONTENT_MUST_NOT_LEAK",
      },
    },
  });
  fakeNowMs += 10;
  await route.handleInternal({
    remoteAddress: "127.0.0.1",
    authorization: `Bearer ${tokBot1}`,
    body: {
      operation: "repo_map",
      sourceSessionId: "sess-b1",
      arguments: { focusPath: "services/gateway/src/botgroup", query: "memoryTrace" },
    },
  });
  fakeNowMs += 10;
  const errRes = await route.handleInternal({
    remoteAddress: "127.0.0.1",
    authorization: `Bearer ${tokBot1}`,
    body: {
      operation: "memory_search",
      sourceSessionId: "sess-b1",
      arguments: { query: "boom" },
    },
  });
  assert.equal(errRes.statusCode, 400);

  // 隔离校验：bot-2 不应读取到 bot-1 的调用
  assert.deepEqual(
    route.claimToolCalls({ groupId: "grp-1", botId: "bot-2", sinceMs: turnStart, untilMs: fakeNowMs }),
    [],
  );

  // 消费 bot-1 的 7 条轨迹
  const claimed = route.claimToolCalls({
    groupId: "grp-1",
    botId: "bot-1",
    sinceMs: turnStart,
    untilMs: fakeNowMs,
  });
  assert.equal(claimed.length, 7);
  assert.equal(claimed[0]!.tool, "memory_search");
  assert.equal(claimed[0]!.hitCount, 2);
  assert.equal(claimed[0]!.status, "ok");
  assert.ok(claimed[0]!.query && claimed[0]!.query.length <= 120);
  assert.equal(claimed[0]!.query.includes("sk-" + "1234567890abcdef1234567890"), false);

  assert.equal(claimed[1]!.tool, "memory_read");
  assert.equal(claimed[1]!.status, "ok");
  assert.ok(claimed[1]!.title && !claimed[1]!.title.includes("sk-" + "1234567890abcdef1234567890"));
  assert.equal(claimed[2]!.title, "回退索引标题");
  assert.equal(claimed[3]!.status, "forbidden");
  assert.equal(claimed[4]!.tool, "memory_propose");
  assert.equal(claimed[4]!.uri, "viking://projects/p1/rules/new-rule.md");
  assert.equal(claimed[5]!.tool, "repo_map");
  assert.match(claimed[5]!.query ?? "", /botgroup memoryTrace/);
  assert.equal(claimed[6]!.status, "error");

  const serialized = JSON.stringify(claimed);
  assert.equal(serialized.includes("SECRET_BODY"), false);
  assert.equal(serialized.includes("SECRET_PROPOSE_CONTENT"), false);
  assert.equal(serialized.includes("secret-repo-map-body"), false);

  // 二次消费应为空
  assert.deepEqual(
    route.claimToolCalls({ groupId: "grp-1", botId: "bot-1", sinceMs: turnStart, untilMs: fakeNowMs }),
    [],
  );

  // 4. 环形缓冲上限（50 条）与单次消费上限（20 条）
  const floodStart = fakeNowMs + 1;
  for (let i = 1; i <= 55; i += 1) {
    fakeNowMs += 1;
    await route.handleInternal({
      remoteAddress: "127.0.0.1",
      authorization: `Bearer ${tokBot2}`,
      body: {
        operation: "memory_search",
        sourceSessionId: "sess-b2",
        arguments: { query: `flood-${i}` },
      },
    });
  }
  const floodClaimed = route.claimToolCalls({
    groupId: "grp-1",
    botId: "bot-2",
    sinceMs: floodStart,
    untilMs: fakeNowMs,
  });
  assert.equal(floodClaimed.length, 20);
  assert.equal(floodClaimed[0]!.query, "flood-36");
  assert.equal(floodClaimed[19]!.query, "flood-55");
  // 同窗口剩余记录已被一并清理，不会泄漏到下一轮
  assert.deepEqual(
    route.claimToolCalls({ groupId: "grp-1", botId: "bot-2", sinceMs: 0, untilMs: fakeNowMs }),
    [],
  );

  // 5. 30 分钟 TTL 自动过期
  fakeNowMs += 1;
  await route.handleInternal({
    remoteAddress: "127.0.0.1",
    authorization: `Bearer ${tokBot2}`,
    body: {
      operation: "repo_map",
      sourceSessionId: "sess-b2",
      arguments: { query: "ttl-check" },
    },
  });
  fakeNowMs += 30 * 60_000 + 1;
  assert.deepEqual(
    route.claimToolCalls({ groupId: "grp-1", botId: "bot-2", sinceMs: 0, untilMs: fakeNowMs }),
    [],
  );
});

test("PR1 结构化组装器：预算优先级预留 1~2 条直接相关结论（T01 地图开关场景）且零截断 URI", () => {
  const repoMapIndex = "# 项目结构地图（L0 Repo Map）\n- projectId: `demo-1`\n" +
    "- `services/gateway/src/memory-bridge/`（20 文件）：memory-bridge-service.ts\n".repeat(12);
  const pinnedRules = [
    "Git 分支管理",
    "UI 文案规范",
    "Android 打包签名",
    "Mobile UI 规范",
  ].map((title, i) => ({
    id: `pin_${i}`,
    uri: `viking://resources/projects/remote_vibecoding_app-ab81dcde/decisions/pin-${i}.md`,
    version: 1,
    title,
    scope: "project" as const,
    tier: "L2_EXPERIENCE" as const,
    kind: "decision" as const,
    status: "active" as const,
    pinned: true,
    score: 1.5,
    abstract: `${title}强制约定：必须先核对工作区边界并保留校验记录。` + "说明文本。".repeat(14),
  }));
  const memberNorms = [1, 2].map((i) => ({
    id: `mem_norm_${i}`,
    uri: `viking://agent/bots/arch/projects/remote_vibecoding_app-ab81dcde/rules/norm-${i}.md`,
    version: 1,
    title: `成员规范 ${i}`,
    scope: "bot_project" as const,
    tier: "L2_EXPERIENCE" as const,
    kind: "rule" as const,
    status: "active" as const,
    pinned: false,
    score: 1.1,
    abstract: `成员项目规范 ${i}：输出前核对模块边界与错误码。` + "细节补充。".repeat(14),
  }));
  const targetDecisions = [
    {
      id: "dec_mem_gov",
      uri: "viking://resources/projects/remote_vibecoding_app-ab81dcde/decisions/memory-governance.md",
      version: 2,
      title: "记忆治理架构决策",
      scope: "project" as const,
      tier: "L2_EXPERIENCE" as const,
      kind: "decision" as const,
      status: "active" as const,
      pinned: false,
      score: 0.91,
      abstract: "采用分层预算组装与 V2 轨迹，严禁截断 URI 与否定约束。其余长背景说明。".repeat(3),
    },
    {
      id: "dec_mem_capture",
      uri: "viking://resources/projects/remote_vibecoding_app-ab81dcde/decisions/memory-capture-contract.md",
      version: 1,
      title: "记忆工具采集契约",
      scope: "project" as const,
      tier: "L2_EXPERIENCE" as const,
      kind: "decision" as const,
      status: "active" as const,
      pinned: false,
      score: 0.87,
      abstract: "记忆采集需在下游确认接受后幂等记账，不得在组装阶段写入曝光。",
    },
  ];

  for (const mapOn of [true, false]) {
    const res = assembleMemoryPromptContextStructured({
      repoMapIndex: mapOn ? repoMapIndex : undefined,
      hits: [...pinnedRules, ...memberNorms, ...targetDecisions],
      maxChars: 2_400,
      includeToolHint: true,
    });
    assert.ok(res.promptText.length <= 2_400);
    assert.equal(res.budgetUsed, res.promptText.length);
    assert.equal(res.budgetUnit, "chars");
    assert.equal(res.estimator, MEMORY_TOKEN_ESTIMATOR_ID);

    // 两条目标决策结论必须进入最终字符串和 included
    assert.match(res.promptText, /采用分层预算组装与 V2 轨迹/);
    assert.match(res.promptText, /memory-capture-contract\.md/);
    const includedUris = new Set(res.included.map((item) => item.uri));
    assert.ok(includedUris.has(targetDecisions[0]!.uri), `mapOn=${mapOn} 时应包含记忆治理决策`);
    assert.ok(includedUris.has(targetDecisions[1]!.uri), `mapOn=${mapOn} 时应包含记忆工具采集契约`);

    // 每条 included 的 URI 在 promptText 中必须完整出现
    for (const item of res.included) {
      assert.ok(res.promptText.includes(item.uri), `URI 不应被截断: ${item.uri}`);
    }
    assert.equal(assembleMemoryPromptContext({
      repoMapIndex: mapOn ? repoMapIndex : undefined,
      hits: [...pinnedRules, ...memberNorms, ...targetDecisions],
      maxChars: 2_400,
      includeToolHint: true,
    }), res.promptText);
  }
});

test("PR1 硬上限保护、无工具模型结论兜底与禁止截断否定条件（T03 场景）", () => {
  const longRules = Array.from({ length: 4 }, (_, i) => ({
    id: `hard_rule_${i}`,
    uri: `viking://resources/projects/remote_vibecoding_app-ab81dcde/decisions/very-long-rule-identifier-segment-${i}.md`,
    version: 1,
    title: `强制规则 ${i + 1}`,
    scope: "project" as const,
    tier: "L3_CONSTITUTION" as const,
    kind: "rule" as const,
    status: "active" as const,
    pinned: true,
    mandatory: true,
    score: 1.5,
    abstract: `Rule ${i + 1} 强制约束：严禁跳过签名校验与环境透传，must not bypass signing check。` + "细节".repeat(80),
  }));
  const relevantNoTool = {
    id: "rel_no_tool",
    uri: "viking://resources/projects/remote_vibecoding_app-ab81dcde/decisions/no-tool-conclusion.md",
    version: 1,
    title: "无工具模型结论",
    scope: "project" as const,
    tier: "L2_EXPERIENCE" as const,
    kind: "decision" as const,
    status: "active" as const,
    pinned: false,
    score: 0.9,
    abstract: "无记忆工具模型必须直接拿到完整结论，禁止仅返回空 URI 指针。",
  };

  // A. 预算足够时，无工具模型拿到实际摘要而非 pointer，且无 toolHint
  const enough = assembleMemoryPromptContextStructured({
    hits: [...longRules, relevantNoTool],
    maxChars: 2_800,
    includeToolHint: false,
    supportsMemoryTools: false,
  });
  assert.equal(enough.pauseRequired, false);
  assert.doesNotMatch(enough.promptText, /memory_read/);
  const relIncluded = enough.included.find((x) => x.uri === relevantNoTool.uri);
  assert.ok(relIncluded);
  assert.notEqual(relIncluded.representation, "pointer");
  assert.match(relIncluded.sentAbstract, /禁止仅返回空 URI 指针/);

  // B. 软预算超限但硬上限可容纳时：移除可选内容、标记 softBudgetExceeded 且完整保留强制规则
  const softOver = assembleMemoryPromptContextStructured({
    repoMapIndex: "# Repo Map\n- services/gateway/src/index.ts\n",
    hits: [...longRules, relevantNoTool],
    maxChars: 1_200,
    hardMaxChars: 2_600,
    includeToolHint: false,
  });
  assert.equal(softOver.softBudgetExceeded, true);
  assert.equal(softOver.pauseRequired, false);
  assert.equal(softOver.repoMapIncluded, false);
  assert.equal(softOver.included.filter((x) => x.category === "mandatory_rule").length, 4);

  // C. 硬上限不足时：不截断单条强制规则或 URI，触发 pauseRequired 并输出缺失规则清单
  const hardInsufficient = assembleMemoryPromptContextStructured({
    hits: longRules,
    maxChars: 900,
    hardMaxChars: 900,
    includeToolHint: false,
  });
  assert.ok(hardInsufficient.promptText.length <= 900);
  assert.equal(hardInsufficient.pauseRequired, true);
  assert.ok(hardInsufficient.missingMandatoryRules.length >= 1);
  assert.match(hardInsufficient.promptText, /受影响操作请暂停/);
  for (const item of hardInsufficient.included) {
    assert.ok(hardInsufficient.promptText.includes(item.sentAbstract));
    assert.ok(hardInsufficient.promptText.includes(item.uri));
  }
});

test("PR1 memoryTrace V2 与不改写历史 hitCount 及重启幂等发送确认记账（T05/T07 场景）", async () => {
  const { dir, worktree } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-pr1-v2-"));
  try {
    const { projectId, canonicalRepoRoot } = await resolveCanonicalProjectId(worktree);
    const cacheDir = path.join(dataDir, "memory-cache");
    const legacyUri = `viking://resources/projects/${projectId}/decisions/legacy-v1-hit.md`;
    await fs.mkdir(path.join(cacheDir, "entries", "resources", "projects", projectId, "decisions"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(cacheDir, "entries", "resources", "projects", projectId, "decisions", "legacy-v1-hit.md"),
      `---\nid: mem_v1_legacy\nversion: 1\nkind: decision\nscope: project\ntier: L2_EXPERIENCE\nstatus: active\npinned: true\nprojectId: ${projectId}\nhitCount: 5\nupdatedAt: "2026-12-01T00:00:00.000Z"\n---\n\n# 历史置顶规则\n\n历史 hitCount 必须保持 5 不被 V2 改写。\n`,
      "utf8",
    );

    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      repoMapDebounceMs: 0,
    });
    await bridge.initialize();
    await bridge.repoMapSync.syncNow(worktree, "startup");

    const ctx = { projectId, canonicalRepoRoot, botId: "backend", groupId: "g-v2" };
    const created = await bridge.proposeInternal(ctx, {
      kind: "decision",
      title: "记忆治理 V2 轨迹契约",
      content: "组装函数不更新曝光，仅在下游接受后以请求标识与代次幂等记账。",
    });
    assert.ok(created.entry);

    // 1. 连续调用组装函数 2 次，不得增加 hitCount（仍为 5）也不得增加 injectedCount
    const assembled1 = await bridge.assemblePromptContextWithTrace(ctx, "记忆治理 V2 轨迹契约");
    const assembled2 = await bridge.assemblePromptContextWithTrace(ctx, "记忆治理 V2 轨迹契约");
    assert.equal(assembled1.trace.schemaVersion, 2);
    assert.equal(assembled1.trace.delivery, "unknown");
    assert.equal(assembled1.trace.estimator, MEMORY_TOKEN_ESTIMATOR_ID);
    assert.equal(assembled1.trace.budgetUnit, "chars");
    assert.equal(assembled1.trace.budgetUsed, assembled1.promptText.length);
    assert.ok((assembled1.trace.candidateCount ?? 0) >= 2);
    const omittedSum = assembled1.trace.omittedCounts
      ? assembled1.trace.omittedCounts.budget
        + assembled1.trace.omittedCounts.duplicate
        + assembled1.trace.omittedCounts.stale
        + assembled1.trace.omittedCounts.superseded
        + assembled1.trace.omittedCounts.inapplicable
      : 0;
    assert.equal(assembled1.trace.recalledEntries.length + omittedSum, assembled1.trace.candidateCount);
    assert.equal((await bridge.governanceStore.getEntryById("mem_v1_legacy"))?.hitCount, 5);
    assert.equal((await bridge.governanceStore.getEntryById("mem_v1_legacy"))?.injectedCount ?? 0, 0);
    assert.equal((await bridge.governanceStore.getEntryById(created.entry!.id))?.injectedCount ?? 0, 0);

    // 2. rejected / shadowReplay 均不计数
    const rejected = await bridge.confirmMemoryDelivery({
      requestId: "req-1",
      contextGeneration: "gen-1",
      entries: assembled2.trace.recalledEntries,
      accepted: false,
    });
    assert.equal(rejected.counted, 0);
    const shadow = await bridge.confirmMemoryDelivery({
      requestId: "req-1",
      contextGeneration: "gen-1",
      entries: assembled2.trace.recalledEntries,
      accepted: true,
      shadowReplay: true,
    });
    assert.equal(shadow.counted, 0);
    assert.equal((await bridge.governanceStore.getEntryById("mem_v1_legacy"))?.injectedCount, undefined);

    // 3. accepted=true 记 1 次；重复请求幂等去重；重启后仍幂等去重
    const accepted1 = await bridge.confirmMemoryDelivery({
      requestId: "req-1",
      contextGeneration: "gen-1",
      entries: assembled2.trace.recalledEntries,
      accepted: true,
    });
    assert.ok(accepted1.counted >= 2);
    const dupSameProcess = await bridge.confirmMemoryDelivery({
      requestId: "req-1",
      contextGeneration: "gen-1",
      entries: assembled2.trace.recalledEntries,
      accepted: true,
    });
    assert.equal(dupSameProcess.counted, 0);
    assert.equal(dupSameProcess.deduplicated, accepted1.counted);
    assert.equal((await bridge.governanceStore.getEntryById("mem_v1_legacy"))?.hitCount, 5);
    assert.equal((await bridge.governanceStore.getEntryById("mem_v1_legacy"))?.injectedCount, 1);
    assert.equal((await bridge.governanceStore.getEntryById(created.entry!.id))?.injectedCount, 1);
    bridge.dispose();

    const restartedBridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      repoMapDebounceMs: 0,
    });
    await restartedBridge.initialize();
    const dupAfterRestart = await restartedBridge.confirmMemoryDelivery({
      requestId: "req-1",
      contextGeneration: "gen-1",
      entries: assembled2.trace.recalledEntries,
      accepted: true,
    });
    assert.equal(dupAfterRestart.counted, 0);
    assert.equal(dupAfterRestart.deduplicated, accepted1.counted);
    assert.equal((await restartedBridge.governanceStore.getEntryById("mem_v1_legacy"))?.hitCount, 5);
    assert.equal((await restartedBridge.governanceStore.getEntryById("mem_v1_legacy"))?.injectedCount, 1);

    // 4. 新 requestId 再次确认会正常累加至 2
    const nextReq = await restartedBridge.confirmMemoryDelivery({
      requestId: "req-2",
      contextGeneration: "gen-2",
      entries: [{ id: created.entry!.id, uri: created.entry!.uri, version: created.entry!.version }],
      accepted: true,
    });
    assert.equal(nextReq.counted, 1);
    assert.equal((await restartedBridge.governanceStore.getEntryById(created.entry!.id))?.injectedCount, 2);
    restartedBridge.dispose();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("PR1 群聊重建草稿失败不重复计数、取消不计数，以及单聊接受后下游失败不抹除计数（T05/T10）", async () => {
  const { dir, mainRepo } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-pr1-senders-"));
  try {
    const { projectId, canonicalRepoRoot } = await resolveCanonicalProjectId(mainRepo);
    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      repoMapDebounceMs: 0,
    });
    await bridge.initialize();
    await bridge.repoMapSync.syncNow(mainRepo, "startup");

    const pinned = await bridge.proposeInternal(
      { projectId, canonicalRepoRoot },
      {
        kind: "decision",
        title: "交付记账基线",
        content: "未采用草稿与启动失败不计数，已接受请求不因后续执行失败被抹除。",
      },
      { forceCreate: true, pinned: true },
    );
    assert.ok(pinned.entry);

    const { BotGroupStore } = await import("./botgroup/botgroup-store.js");
    const { BotGroupService } = await import("./botgroup/botgroup-service.js");
    const { TaskBotStore } = await import("./taskbot-store.js");
    const { TaskBotService } = await import("./taskbot-service.js");

    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();
    const groupStore = new BotGroupStore(dataDir);
    await groupStore.ensureRoot();

    const bot = (await taskBotStore.createBot({
      id: "pr1-dev",
      name: "后端",
      provider: "codex",
      model: "gpt-5.4",
      workspacePath: mainRepo,
    })).bot;
    const group = await groupStore.createGroup({
      name: "PR1交付验证群",
      workspacePath: mainRepo,
      worktreeMode: "direct",
      orchestration: { autonomousEnabled: false },
      members: [{ botId: bot.id, role: "lead", handle: "backend" }],
    });

    let seq = 0;
    let failContinue = false;
    let failNextStartWithRateLimit = false;
    let forceSessionTerminalFailed = false;
    const sessionsById = new Map<string, import("./session.js").RemoteSession>();
    const eventsBySession = new Map<string, import("./session-history.js").SessionTimelineEntry[]>();

    const fakeSessions: import("./taskbot-service.js").TaskBotSessionManager = {
      startSession: async (input) => {
        if (failNextStartWithRateLimit) {
          failNextStartWithRateLimit = false;
          throw new Error("429 rate limit exceeded");
        }
        seq += 1;
        const id = `pr1-sess-${seq}`;
        const status = forceSessionTerminalFailed ? "failed" : "completed";
        const sess = {
          id,
          sessionType: "development",
          title: input.title || "mock",
          status,
          provider: input.provider || "codex",
          workspacePath: input.workspacePath || mainRepo,
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
          command: "mock",
          args: [],
          prompt: input.prompt,
          ...(forceSessionTerminalFailed ? { resumeFailureReason: "downstream_exec_error" } : {}),
        } as unknown as import("./session.js").RemoteSession;
        sessionsById.set(id, sess);
        eventsBySession.set(id, forceSessionTerminalFailed
          ? []
          : [{
              seq: 1,
              message: {
                type: "session-output",
                sessionId: id,
                payload: {
                  eventType: "item/completed",
                  jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: "确认完成。" } },
                },
              },
            } as unknown as import("./session-history.js").SessionTimelineEntry]);
        return sess;
      },
      continueSession: async (input) => {
        if (failContinue) {
          failContinue = false;
          throw new Error("continue_session_lost");
        }
        return sessionsById.get(input.sessionId);
      },
      getSessionById: (id) => sessionsById.get(id),
      waitForSessionTerminal: async (id) => sessionsById.get(id)!,
      listRecentSessionEvents: (id) => eventsBySession.get(id) ?? [],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: () => () => {},
    };

    const groupSvc = new BotGroupService({
      store: groupStore,
      taskBotStore,
      sessions: fakeSessions,
      memoryBridge: bridge,
    });
    const taskBotSvc = new TaskBotService({
      store: taskBotStore,
      sessions: fakeSessions,
      memoryBridge: bridge,
    });

    try {
      // 1. 群聊首轮成功接受：injectedCount = 1
      await groupSvc.sendGroupMessage(group.id, { content: "@backend 核对交付记账" });
      await groupSvc.waitForIdle();
      assert.equal((await bridge.governanceStore.getEntryById(pinned.entry!.id))?.injectedCount, 1);

      // 2a. 群聊续聊失败 -> 重建草稿首次 startSession 失败（未采用草稿不计数，仍为 1）
      failContinue = true;
      failNextStartWithRateLimit = true;
      await groupSvc.sendGroupMessage(group.id, { content: "@backend 重建草稿失败不计数" });
      await groupSvc.waitForIdle();
      assert.equal((await bridge.governanceStore.getEntryById(pinned.entry!.id))?.injectedCount, 1);

      // 2b. 再次重建成功接受（仅 +1 => 总计 2，且恢复 RepoMap）
      failContinue = true;
      await groupSvc.sendGroupMessage(group.id, { content: "@backend 重建成功核对" });
      await groupSvc.waitForIdle();
      assert.equal((await bridge.governanceStore.getEntryById(pinned.entry!.id))?.injectedCount, 2);

      const groupMsgs = (await groupStore.queryMessages(group.id, { limit: 20 })).messages;
      const lastBotMsg = [...groupMsgs].reverse().find((m) => m.senderType === "bot");
      const lastTrace = lastBotMsg?.meta?.memoryTrace as import("./memory-bridge/memory-governance-types.js").MemoryRecallTrace | undefined;
      assert.equal(lastTrace?.schemaVersion, 2);
      assert.equal(lastTrace?.delivery, "accepted");
      assert.equal(lastTrace?.repoMapIncluded, true);

      // 3. 单聊启动阶段失败（未接受）不计数；接受后下游执行失败（terminal.status=failed）不抹除已接受的计数（总计 3）
      failNextStartWithRateLimit = true;
      await taskBotSvc.sendChatMessage(bot.id, { content: "单聊启动失败不计数" });
      for (let i = 0; i < 40; i += 1) {
        const view = await taskBotSvc.getPrimaryChatView(bot.id);
        if (view.thread.status !== "running") break;
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal((await bridge.governanceStore.getEntryById(pinned.entry!.id))?.injectedCount, 2);

      forceSessionTerminalFailed = true;
      await taskBotSvc.sendChatMessage(bot.id, { content: "单聊接受后执行失败应保留记账" });
      for (let i = 0; i < 40; i += 1) {
        const view = await taskBotSvc.getPrimaryChatView(bot.id);
        if (view.thread.status !== "running" && view.thread.messages.some((m) => m.role === "assistant" && m.content.includes("downstream_exec_error"))) {
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal((await bridge.governanceStore.getEntryById(pinned.entry!.id))?.injectedCount, 3);
      const chatView = await taskBotSvc.getPrimaryChatView(bot.id);
      const failedAssistant = [...chatView.thread.messages].reverse().find((m) => m.role === "assistant");
      assert.equal(failedAssistant?.memoryTrace?.schemaVersion, 2);
      assert.equal(failedAssistant?.memoryTrace?.delivery, "accepted");
    } finally {
      taskBotSvc.close();
      await groupSvc.dispose();
      bridge.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("PR2 确定性 applicability 匹配与 rCodex 4 条置顶规则分类（T02 场景）", async () => {
  const { dir, mainRepo } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-mem-pr2-app-"));
  try {
    const { projectId, canonicalRepoRoot } = await resolveCanonicalProjectId(mainRepo);
    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      repoMapDebounceMs: 0,
    });
    await bridge.initialize();
    await bridge.repoMapSync.syncNow(mainRepo, "startup");

    const { MemoryGovernanceService } = await import("./memory-bridge/memory-governance-service.js");
    const { handleMemoryGovernanceRoute } = await import("./memory-bridge/memory-governance-route.js");
    const { RCODEX_PINNED_RULE_PRESETS } = await import("./memory-bridge/memory-rule-applicability.js");
    const gov = new MemoryGovernanceService({ bridge });

    const ctx = { projectId, canonicalRepoRoot, botId: "backend", groupId: "g-pr2" };
    // 1. 写入 4 条置顶规则并挂载冻结分类预设（通过 governance 路由验证 POST /applicability）
    const ruleContents = [
      "跨项目 Git 分支管理：先判定能否快进，分叉时保留原分支并核对等效改动。",
      "UI 文案防废话与防 PRD 泄漏硬规范：禁止把生效范围清单抄进 UI。",
      "Android 打包签名铁律：必须同时透传 ANDROID_USER_HOME 与 XDG_CONFIG_HOME 并校验 apksigner 指纹。",
      "rCodex Mobile 原生 UI 设计铁律：顶栏统一悬浮半透明胶囊。",
    ];
    for (let i = 0; i < RCODEX_PINNED_RULE_PRESETS.length; i += 1) {
      const preset = RCODEX_PINNED_RULE_PRESETS[i]!;
      const created = await gov.createEntry({
        title: `置顶规则 ${i + 1}`,
        content: ruleContents[i]!,
        scope: "project",
        kind: i === 2 ? "pitfall" : "decision",
        projectId,
        pinned: true,
      });
      const revBefore = bridge.governanceStore.getRevision();
      const routeRes = await handleMemoryGovernanceRoute(
        {
          method: "POST",
          pathname: `/memory/v2/entries/${created.entry!.id}/applicability`,
          searchParams: new URLSearchParams(),
          authorized: true,
          readBody: async () => ({ version: created.entry!.version, applicability: preset.applicability }),
        },
        gov,
        bridge,
      );
      assert.equal(routeRes?.statusCode, 200);
      assert.ok(bridge.governanceStore.getRevision() > revBefore);
    }

    // 写入一条其它项目的置顶 Android 规则，确认权限绝对优先于适用性
    await gov.createEntry({
      title: "跨项目越权规则",
      content: "Android 越权规则绝不能泄露到当前项目。",
      scope: "project",
      kind: "rule",
      projectId: "other-project-99999999",
      pinned: true,
    });

    // 写入目标记忆架构决策
    await gov.createEntry({
      title: "Gateway 记忆架构分层与预算方案",
      content: "Gateway 记忆系统采用 L0/L1/L2/L3 分层预算与 V2 轨迹，严禁置顶规则挤占语义命中。",
      scope: "project",
      kind: "decision",
      projectId,
    });

    // 2. 问「Gateway 记忆架构」：4 条置顶全跳过，预算 100% 留给记忆架构决策
    const memReview = await bridge.assemblePromptContextWithTrace(
      ctx,
      "请评审 Gateway 记忆架构与 Token 预算优化方案",
      { maxChars: 2_400 },
    );
    assert.ok((memReview.trace.omittedCounts?.inapplicable ?? 0) >= 4);
    assert.doesNotMatch(memReview.promptText, /ANDROID_USER_HOME|apksigner/);
    assert.doesNotMatch(memReview.promptText, /悬浮半透明胶囊/);
    assert.doesNotMatch(memReview.promptText, /跨项目越权规则/);
    assert.match(memReview.promptText, /Gateway 记忆架构分层与预算方案/);

    // 3. 同一会话切到「打 Android 测试包」：签名规则强制完整生效，交付触发 Git 规则保守指针，UI/Mobile 跳过
    const androidBuild = await bridge.assemblePromptContextWithTrace(
      ctx,
      "现在开始打 Android 测试包，检查签名与交付链路",
      { maxChars: 2_400 },
    );
    assert.match(androidBuild.promptText, /ANDROID_USER_HOME 与 XDG_CONFIG_HOME/);
    assert.doesNotMatch(androidBuild.promptText, /悬浮半透明胶囊/);
    assert.doesNotMatch(androidBuild.promptText, /跨项目越权规则/);
    const gitPointerEntry = androidBuild.trace.recalledEntries.find((e) => e.title === "置顶规则 1");
    assert.equal(gitPointerEntry?.representation, "pointer");

    // 4. 模糊词「发个版」：保守降级为 pointer_only，不占正文预算
    const ambiguous = await bridge.assemblePromptContextWithTrace(ctx, "发个版", { maxChars: 2_400 });
    assert.ok(ambiguous.trace.recalledEntries.some((e) => e.representation === "pointer"));
    assert.doesNotMatch(ambiguous.promptText, /ANDROID_USER_HOME/);

    bridge.dispose();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("PR2 单聊线程级 boundProjectId、四路同源、409/403/404 与旧 Token 吊销及迟到回执隔离（T04）", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pr2-bind-"));
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pr2-bind-data-"));
  const repoA = path.join(dir, "repo-alpha");
  const repoB = path.join(dir, "repo-beta");
  const repoForbidden = path.join(dir, "forbidden-repo");
  try {
    for (const repo of [repoA, repoB, repoForbidden]) {
      await fs.mkdir(path.join(repo, "src"), { recursive: true });
      await execFileAsync("git", ["init"], { cwd: repo });
      await execFileAsync("git", ["config", "user.name", "Test"], { cwd: repo });
      await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
      await fs.writeFile(path.join(repo, "src", "main.ts"), `export const repoName = "${path.basename(repo)}";\n`, "utf8");
      await execFileAsync("git", ["add", "."], { cwd: repo });
      await execFileAsync("git", ["commit", "-m", "init"], { cwd: repo });
    }

    const infoA = await resolveCanonicalProjectId(repoA);
    const infoB = await resolveCanonicalProjectId(repoB);
    const infoForbidden = await resolveCanonicalProjectId(repoForbidden);

    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: false,
        requestTimeoutMs: 1_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      repoMapDebounceMs: 0,
    });
    await bridge.initialize();
    await bridge.repoMapSync.syncNow(repoA, "startup");
    await bridge.repoMapSync.syncNow(repoB, "startup");
    await bridge.repoMapSync.syncNow(repoForbidden, "startup");

    await bridge.proposeInternal(
      { projectId: infoA.projectId, canonicalRepoRoot: infoA.canonicalRepoRoot },
      { kind: "decision", title: "Alpha 专属决策", content: "ALPHA_PROJECT_SECRET_DECISION_ONLY" },
      { forceCreate: true },
    );
    await bridge.proposeInternal(
      { projectId: infoB.projectId, canonicalRepoRoot: infoB.canonicalRepoRoot },
      { kind: "decision", title: "Beta 专属决策", content: "BETA_PROJECT_SECRET_DECISION_ONLY" },
      { forceCreate: true },
    );

    const { TaskBotStore } = await import("./taskbot-store.js");
    const { TaskBotService } = await import("./taskbot-service.js");
    const { handleTaskBotAdminRoute } = await import("./taskbot-route.js");
    const taskBotStore = new TaskBotStore(dataDir);
    await taskBotStore.ensureRoot();

    // 未绑定工作区的单聊小助手
    const bot = (await taskBotStore.createBot({
      id: "arch-unbound",
      name: "架构师",
      provider: "codex",
      model: "gpt-5.4",
    })).bot;

    const tokenRegistry = new MemoryToolTokenRegistry();
    const memoryRoute = new MemoryRouteService({ bridge, tokenRegistry });
    const issuedTokensBySession = new Map<string, string>();
    const startInputs: Array<{ workspacePath?: string; hiddenInstructions?: string; memoryContext?: import("./memory-bridge/memory-bridge-types.js").MemoryScopeContext }> = [];
    let sessionSeq = 0;
    let holdTerminalGate: (() => void) | undefined;
    const sessionsById = new Map<string, import("./session.js").RemoteSession>();
    const eventsBySession = new Map<string, import("./session-history.js").SessionTimelineEntry[]>();

    const fakeSessions: import("./taskbot-service.js").TaskBotSessionManager = {
      startSession: async (input) => {
        sessionSeq += 1;
        const id = `tb-bind-sess-${sessionSeq}`;
        startInputs.push({
          workspacePath: input.workspacePath,
          hiddenInstructions: input.hiddenInstructions,
          memoryContext: input.memoryContext,
        });
        if (input.memoryToolsEnabled && input.memoryContext) {
          issuedTokensBySession.set(id, tokenRegistry.issue(id, input.memoryContext));
        }
        const sess = {
          id,
          sessionType: "development",
          title: input.title || "mock",
          status: "completed",
          provider: input.provider || "codex",
          workspacePath: input.workspacePath || "",
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
          command: "mock",
          args: [],
          prompt: input.prompt,
        } as unknown as import("./session.js").RemoteSession;
        sessionsById.set(id, sess);
        eventsBySession.set(id, [{
          seq: 1,
          message: {
            type: "session-output",
            sessionId: id,
            payload: {
              eventType: "item/completed",
              jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: `reply-${sessionSeq}` } },
            },
          },
        } as unknown as import("./session-history.js").SessionTimelineEntry]);
        return sess;
      },
      getSessionById: (id) => sessionsById.get(id),
      waitForSessionTerminal: async (id) => {
        if (holdTerminalGate) {
          await new Promise<void>((resolve) => {
            const release = holdTerminalGate!;
            holdTerminalGate = () => {
              release();
              resolve();
            };
          });
        }
        return sessionsById.get(id)!;
      },
      listRecentSessionEvents: (id) => eventsBySession.get(id) ?? [],
      interruptSession: async () => undefined,
      resolveApproval: async () => undefined,
      onSessionEvent: () => () => {},
    };

    const allowForbidden = new Set<string>();
    const taskBotSvc = new TaskBotService({
      store: taskBotStore,
      sessions: fakeSessions,
      memoryBridge: bridge,
      onRevokeMemorySession: (sid) => tokenRegistry.revokeSession(sid),
      validateWorkspacePath: (wsPath) => {
        if (path.resolve(wsPath) === path.resolve(repoForbidden) || allowForbidden.has(path.resolve(wsPath))) {
          throw new Error("workspace_forbidden");
        }
      },
    });

    const routeCall = async (method: string, pathname: string, body?: unknown) => {
      return await handleTaskBotAdminRoute(
        {
          method,
          pathname,
          searchParams: new URLSearchParams(),
          authorized: true,
          readBody: async () => body ?? {},
        },
        { service: taskBotSvc },
      );
    };

    try {
      // 1. 初始未绑项目不猜项目，项目列表不包含越权目录
      const initView = await routeCall("GET", `/taskbots/${bot.id}/chat`);
      assert.equal(initView?.status, 200);
      const initThread = (initView!.body as { thread: { effectiveMemoryProject?: { status: string; projectId: string | null } } }).thread;
      assert.equal(initThread.effectiveMemoryProject?.status, "none");
      assert.equal(initThread.effectiveMemoryProject?.projectId, null);

      const projectsRes = await routeCall("GET", `/taskbots/${bot.id}/chat/projects`);
      assert.equal(projectsRes?.status, 200);
      const listedIds = (projectsRes!.body as { items: Array<{ projectId: string }> }).items.map((x) => x.projectId);
      assert.ok(listedIds.includes(infoA.projectId));
      assert.ok(listedIds.includes(infoB.projectId));
      assert.equal(listedIds.includes(infoForbidden.projectId), false);

      // 2. 错误码契约校验：400 / 403 / 404
      const badMode = await routeCall("PATCH", `/taskbots/${bot.id}/chat/project-binding`, { mode: "bad" });
      assert.equal(badMode?.status, 400);
      assert.equal((badMode?.body as { error: string }).error, "taskbot_invalid_project_binding");

      const forbiddenBind = await routeCall("PATCH", `/taskbots/${bot.id}/chat/project-binding`, {
        mode: "bind",
        projectId: infoForbidden.projectId,
      });
      assert.equal(forbiddenBind?.status, 403);
      assert.equal((forbiddenBind?.body as { error: string }).error, "taskbot_project_forbidden");

      const notFoundBind = await routeCall("PATCH", `/taskbots/${bot.id}/chat/project-binding`, {
        mode: "bind",
        projectId: "non-existent-project-00000000",
      });
      assert.equal(notFoundBind?.status, 404);
      assert.equal((notFoundBind?.body as { error: string }).error, "taskbot_project_not_found");

      // 3. 绑定到 Repo A -> 发送对话，校验四路同源与执行工作区不变
      const bindA = await routeCall("PATCH", `/taskbots/${bot.id}/chat/project-binding`, {
        mode: "bind",
        projectId: infoA.projectId,
      });
      assert.equal(bindA?.status, 200);
      assert.equal((bindA!.body as { sessionReset: boolean; contextEpoch: number }).sessionReset, true);
      assert.equal((bindA!.body as { contextEpoch: number }).contextEpoch, 1);

      const bindASame = await routeCall("PATCH", `/taskbots/${bot.id}/chat/project-binding`, {
        mode: "bind",
        projectId: infoA.projectId,
      });
      assert.equal((bindASame!.body as { sessionReset: boolean }).sessionReset, false);

      await taskBotSvc.sendChatMessage(bot.id, { content: "分析 ALPHA_PROJECT_SECRET_DECISION_ONLY" });
      for (let i = 0; i < 40; i += 1) {
        const v = await taskBotSvc.getPrimaryChatView(bot.id);
        if (v.thread.status !== "running" && v.thread.messages.some((m) => m.content === "reply-1")) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(startInputs[0]!.memoryContext?.projectId, infoA.projectId);
      assert.equal(startInputs[0]!.workspacePath, taskBotStore.outputsDir(bot.id), "绑定项目不得改变执行工作区");
      assert.match(startInputs[0]!.hiddenInstructions ?? "", /ALPHA_PROJECT_SECRET_DECISION_ONLY/);

      const sessAId = "tb-bind-sess-1";
      const tokenA = issuedTokensBySession.get(sessAId)!;
      const mcpRepoMapA = await memoryRoute.handleInternal({
        remoteAddress: "127.0.0.1",
        authorization: `Bearer ${tokenA}`,
        body: { operation: "repo_map", sourceSessionId: sessAId, arguments: {} },
      });
      assert.equal(mcpRepoMapA.statusCode, 200);
      assert.equal((mcpRepoMapA.body.result as { projectId: string }).projectId, infoA.projectId);

      // 4. 运行中切换未传 interruptRunning -> 409；传入后切换 B，旧 Token 立即 403 且不回放旧项目历史、迟到回复不落盘
      holdTerminalGate = () => undefined;
      await taskBotSvc.sendChatMessage(bot.id, { content: "A项目进行中问题" });
      for (let i = 0; i < 40; i += 1) {
        if (startInputs.length >= 2) break;
        await new Promise((r) => setTimeout(r, 20));
      }

      const busyRes = await routeCall("PATCH", `/taskbots/${bot.id}/chat/project-binding`, {
        mode: "bind",
        projectId: infoB.projectId,
      });
      assert.equal(busyRes?.status, 409);
      assert.equal((busyRes?.body as { error: string }).error, "taskbot_chat_busy_cannot_switch_project");

      const switchB = await routeCall("PATCH", `/taskbots/${bot.id}/chat/project-binding`, {
        mode: "bind",
        projectId: infoB.projectId,
        interruptRunning: true,
      });
      assert.equal(switchB?.status, 200);
      assert.equal((switchB!.body as { sessionReset: boolean; contextEpoch: number }).sessionReset, true);
      assert.equal((switchB!.body as { contextEpoch: number }).contextEpoch, 2);

      // 释放被挂起的旧会话 A，验证迟到回执不写入新项目线程
      const releaseOld = holdTerminalGate;
      holdTerminalGate = undefined;
      releaseOld?.();
      await new Promise((r) => setTimeout(r, 40));

      // 旧会话 Token（含早期已结束会话 sess-1 与在途被中断会话 sess-2）立即被吊销返回 403 memory_tool_token_revoked
      for (const oldSid of [sessAId, "tb-bind-sess-2"]) {
        const oldTok = issuedTokensBySession.get(oldSid)!;
        const revokedCall = await memoryRoute.handleInternal({
          remoteAddress: "127.0.0.1",
          authorization: `Bearer ${oldTok}`,
          body: { operation: "repo_map", sourceSessionId: oldSid, arguments: {} },
        });
        assert.equal(revokedCall.statusCode, 403);
        assert.equal(revokedCall.body.error, "memory_tool_token_revoked");
      }

      // 在 B 项目下发消息：仅携带 B 项目记忆，严禁回放 A 项目消息
      await taskBotSvc.sendChatMessage(bot.id, { content: "分析 BETA_PROJECT_SECRET_DECISION_ONLY" });
      for (let i = 0; i < 40; i += 1) {
        const v = await taskBotSvc.getPrimaryChatView(bot.id);
        if (v.thread.status !== "running" && v.thread.messages.some((m) => m.content === "reply-3")) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      const bStart = startInputs[2]!;
      assert.equal(bStart.memoryContext?.projectId, infoB.projectId);
      assert.doesNotMatch(bStart.hiddenInstructions ?? "", /ALPHA_PROJECT_SECRET_DECISION_ONLY/);
      assert.doesNotMatch(bStart.hiddenInstructions ?? "", /reply-1|reply-2/);
      assert.match(bStart.hiddenInstructions ?? "", /BETA_PROJECT_SECRET_DECISION_ONLY/);

      // 切换保留可回看的历史，但新项目过程只关联本轮用户消息。
      const history = (await taskBotSvc.getPrimaryChat(bot.id)).messages;
      assert.ok(!history.some(m => m.content === "reply-2"));
      for (const reply of ["reply-1", "reply-3"]) {
        const turn = history.find(m => m.content === reply)?.processTurnId;
        assert.ok(turn && history.some(m => m.role === "user" && m.id === turn));
        const page = await taskBotSvc.getChatProcess(bot.id, turn, 0, 20);
        assert.deepEqual(page.events.map(e => e.kind === "text" ? e.text : e.title), [reply]);
      }

      // 5. 若绑定的 B 项目后续失效/被撤权，绝不静默回退到其他项目，状态标 invalid
      allowForbidden.add(path.resolve(repoB));
      const invalidView = await taskBotSvc.getPrimaryChatView(bot.id);
      assert.equal(invalidView.thread.effectiveMemoryProject?.status, "invalid");
      assert.equal(invalidView.thread.effectiveMemoryProject?.invalidReason, "project_forbidden");

      // 6. 显式 clear 回到无项目模式
      const clearedRes = await routeCall("PATCH", `/taskbots/${bot.id}/chat/project-binding`, { mode: "clear" });
      assert.equal(clearedRes?.status, 200);
      const clearedThread = (clearedRes!.body as { thread: { boundProjectId?: string | null; effectiveMemoryProject?: { status: string } } }).thread;
      assert.equal(clearedThread.boundProjectId, null);
      assert.equal(clearedThread.effectiveMemoryProject?.status, "none");

      // 模拟旧适配器握手后、记忆送达确认返回前切走项目。迟到确认不得恢复旧会话。
      await taskBotSvc.updateChatProjectBinding(bot.id, { mode: "bind", projectId: infoA.projectId });
      let releaseDelivery!: () => void;
      const gate = new Promise<void>(resolve => { releaseDelivery = resolve; });
      const confirm = bridge.confirmMemoryDelivery.bind(bridge);
      let waiting = false;
      bridge.confirmMemoryDelivery = async input => {
        const result = await confirm(input);
        waiting = true;
        await gate;
        return result;
      };
      const sent = await taskBotSvc.sendChatMessage(bot.id, { content: "分析 ALPHA_PROJECT_SECRET_DECISION_ONLY" });
      const lateTurn = sent.thread.messages.at(-1)!.id;
      try {
        for (let i = 0; i < 100 && !waiting; i++) await new Promise(r => setTimeout(r, 10));
        assert.ok(waiting);
        await taskBotSvc.updateChatProjectBinding(bot.id, { mode: "clear", interruptRunning: true });
        const sid = "tb-bind-sess-4";
        const oldAccess = await memoryRoute.handleInternal({
          remoteAddress: "127.0.0.1",
          authorization: `Bearer ${issuedTokensBySession.get(sid)!}`,
          body: { operation: "repo_map", sourceSessionId: sid, arguments: {} },
        });
        assert.equal(oldAccess.body.error, "memory_tool_token_revoked");
      } finally {
        releaseDelivery();
      }
      await new Promise(r => setTimeout(r, 50));
      const afterSwitch = await taskBotSvc.getPrimaryChat(bot.id);
      assert.equal(afterSwitch.sessionId, undefined);
      assert.ok(!afterSwitch.messages.some(m => m.content === "reply-4"));
      assert.deepEqual((await taskBotSvc.getChatProcess(bot.id, lateTurn, 0, 20)).events, []);
    } finally {
      taskBotSvc.close();
      bridge.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test("PR2 governanceRevision/authRevision 缓存键失效与在途迟到结果防复活（T06）", async () => {
  const { dir, mainRepo } = await createTempGitRepo();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pr2-rev-"));
  try {
    const { projectId, canonicalRepoRoot } = await resolveCanonicalProjectId(mainRepo);
    let remoteFindCount = 0;
    let delayFindGate: (() => void) | undefined;
    let remotePayload: Array<{ uri: string; score: number; tags: string[]; abstract: string }> = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "ok", version: "1.9.0" }), { status: 200 });
      }
      if (url.includes("/api/v1/search/find")) {
        remoteFindCount += 1;
        if (delayFindGate) {
          await new Promise<void>((resolve) => {
            const prev = delayFindGate!;
            delayFindGate = () => {
              prev();
              resolve();
            };
          });
        }
        return new Response(
          JSON.stringify({ status: "ok", result: { memories: remotePayload, resources: [], skills: [] } }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: "ok", result: {} }), { status: 200 });
    };

    const bridge = new MemoryBridgeService({
      dataDir,
      openViking: {
        enabled: true,
        baseUrl: "http://127.0.0.1:19997",
        requestTimeoutMs: 2_000,
        circuitFailureThreshold: 3,
        circuitCooldownMs: 30_000,
      },
      fetchImpl: mockFetch,
      repoMapDebounceMs: 0,
    });
    await bridge.initialize();

    const { MemoryGovernanceService } = await import("./memory-bridge/memory-governance-service.js");
    const gov = new MemoryGovernanceService({ bridge });
    const ctx = { projectId, canonicalRepoRoot, botId: "backend", groupId: "g-rev" };

    // 模拟切入 OV 前已存在的本地记忆。
    await bridge.updateOpenVikingConfig({ enabled: false });
    const created = await gov.createEntry({
      title: "缓存失效校验条目",
      content: "验证 governanceRevision 变更后旧缓存立即失效且绝不复活。",
      scope: "project",
      kind: "decision",
      projectId,
    });
    await bridge.updateOpenVikingConfig({ enabled: true });
    remotePayload = [
      {
        uri: created.entry!.uri,
        score: 0.9,
        tags: ["scope=project"],
        abstract: created.entry!.abstract,
      },
    ];

    // 1. 首次查询进缓存，二次查询命中缓存
    const hit1 = await bridge.search(ctx, "缓存失效校验");
    const hit2 = await bridge.search(ctx, "缓存失效校验");
    assert.equal(hit1.length, 1);
    assert.equal(hit2.length, 1);
    assert.equal(remoteFindCount, 1);

    // 2. 统计写（read / confirmDelivery）不得递增 governanceRevision（避免缓存雪崩）
    const revBeforeStats = bridge.governanceStore.getRevision();
    await bridge.read(ctx, created.entry!.uri, "full");
    await bridge.confirmMemoryDelivery({
      requestId: "req-cache-stat",
      contextGeneration: "gen-cache",
      entries: [{ id: created.entry!.id, uri: created.entry!.uri, version: created.entry!.version }],
      accepted: true,
    });
    assert.equal(bridge.governanceStore.getRevision(), revBeforeStats);
    const hit3 = await bridge.search(ctx, "缓存失效校验");
    assert.equal(hit3.length, 1);
    assert.equal(remoteFindCount, 1);

    // 3. 在途慢请求期间执行 forgetEntry -> 递增 governanceRevision，慢请求结果必须被丢弃且绝不写入缓存
    delayFindGate = () => undefined;
    const slowSearchPromise = bridge.search(ctx, "在途迟到防复活");
    await new Promise((r) => setTimeout(r, 20));
    await gov.forgetEntry(created.entry!.id, {
      version: created.entry!.version,
      reason: "撤权遗忘",
      recordFingerprint: false,
    });
    assert.ok(bridge.governanceStore.getRevision() > revBeforeStats);

    const releaseSlow = delayFindGate;
    delayFindGate = undefined;
    releaseSlow?.();
    const slowRes = await slowSearchPromise;
    assert.deepEqual(slowRes, []);

    // 后续再次检索也不得复活已遗忘条目
    const afterForget = await bridge.search(ctx, "在途迟到防复活");
    assert.deepEqual(afterForget, []);

    // 4. authRevision 变更同样立即失效缓存
    const authBefore = bridge.getAuthRevision();
    bridge.notifyAuthScopeChanged();
    assert.notEqual(bridge.getAuthRevision(), authBefore);

    bridge.dispose();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
