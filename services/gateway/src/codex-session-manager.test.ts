import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ApprovalStore } from "./approval-store.js";
import {
  RCODEX_WEB_SEARCH_MCP_SERVER_NAME,
  AssistantSessionPolicyService,
} from "./assistant-session-policy.js";
import { AssistantSessionRuntime } from "./assistant-session-runtime.js";
import { BotGroupActionToolPolicy } from "./botgroup/botgroup-action-tool-policy.js";
import { ClaudeCodeRuntimeClient, ClaudeSteerUnavailableError, type ClaudeRuntimeEvent } from "./claude-code-runtime-client.js";
import { CodexImportSyncCursorStore } from "./codex-import-sync-cursor.js";
import type {
  DeepSeekHarnessRuntimeClient,
  DeepSeekHarnessRuntimeEvent,
} from "./deepseek-harness-runtime-client.js";
import type {
  PiAgentRuntimeClient,
  PiAgentRuntimeEvent,
} from "./pi-agent-runtime-client.js";
import {
  CodexSessionManager,
  SessionActionUnavailableError,
} from "./codex-session-manager.js";
import { loadGatewayConfig } from "./config.js";
import type {
  CollectGeneratedImagesInput,
  GeneratedImageCollector,
  GeneratedImageSnapshot,
} from "./generated-image-collector.js";
import { InputRequestStore } from "./input-request-store.js";
import { SessionHistoryStore } from "./session-history.js";
import { SessionBusyError } from "./session-turn-lock.js";
import { type ServerMessage } from "./protocol.js";
import type { DeepSeekHarnessProviderConfig } from "./provider-config.js";
import { SessionStore } from "./session-store.js";
import { type RemoteSession } from "./session.js";
import { ScheduleToolPolicy } from "./schedule-tool-policy.js";
import type { SessionProviderResolver } from "./session-provider-resolver.js";

function createAssistantManager(rootPath: string, options: {
  gatewayMemory?: import("./gateway-memory-types.js").GatewayMemoryRuntime;
  memorySettings?: { supported: boolean; enabled: boolean };
  assistantApiFetch?: typeof fetch;
  assistantCapability?: import("./codex-runtime-capabilities.js").AssistantSessionCapability;
  listThreadsError?: Error;
  startTurnError?: Error;
  scheduleToolPolicy?: ScheduleToolPolicy;
  rejectNamedPermissionsOnTurn?: boolean;
  resumeActivePermissionProfile?: string;
  codexConfig?: Record<string, unknown>;
  providerResolver?: SessionProviderResolver;
  piClient?: PiAgentRuntimeClient;
  acpClient?: import("./antigravity-runtime-client.js").AntigravityRuntimeClient & import("./deveco-code-runtime-client.js").DevecoCodeRuntimeClient;
  claudeClient?: ClaudeCodeRuntimeClient;
  allowedPaths?: string;
  deepseekClient?: DeepSeekHarnessRuntimeClient;
  runtimeModelCapabilities?: import("./codex-session-manager.js").SessionRuntimeModelCapabilities;
  seedSessions?: RemoteSession[];
  availableThreadIds?: string[];
  onSessionsChange?: (sessions: RemoteSession[]) => void;
} = {}) {
  const sessionStore = new SessionStore(
    options.seedSessions ?? [],
    options.onSessionsChange,
  );
  const approvalStore = new ApprovalStore();
  let notificationListener: ((message: unknown) => void) | undefined;
  let serverRequestListener: ((message: unknown) => void) | undefined;
  const threadCalls: Array<Record<string, unknown>> = [];
  const threadMethods: string[] = [];
  const turnCalls: Array<Record<string, unknown>> = [];
  const steerCalls: unknown[][] = [];
  const appServerActions: string[] = [];
  const responses: Array<{ id: string | number; result: Record<string, unknown> }> = [];
  const appServerClient = {
    onNotification: (listener: (message: unknown) => void) => {
      notificationListener = listener;
    },
    onServerRequest: (listener: (message: unknown) => void) => {
      serverRequestListener = listener;
    },
    readConfig: async () => ({
      config: {
        model_provider: "openai",
        mcp_servers: { docs: { enabled: true } },
        ...options.codexConfig,
      },
    }),
    listSkills: async () => ({ data: [{ cwd: rootPath, skills: [], errors: [] }] }),
    listThreads: async () => {
      if (options.listThreadsError) throw options.listThreadsError;
      return (options.availableThreadIds ?? []).map((id) => ({ id }));
    },
    startThread: async (input: Record<string, unknown>) => {
      threadMethods.push("thread/start");
      threadCalls.push(input);
      return {
        thread: { id: `assistant-thread-${threadCalls.length}` },
        activePermissionProfile: { id: input.permissions },
      };
    },
    resumeThread: async (_threadId: string, input: Record<string, unknown>) => {
      threadMethods.push("thread/resume");
      threadCalls.push(input);
      return {
        thread: { id: "assistant-thread-1" },
        activePermissionProfile: {
          id: options.resumeActivePermissionProfile ?? input.permissions,
        },
      };
    },
    forkThread: async (_threadId: string, input: Record<string, unknown>) => {
      threadMethods.push("thread/fork");
      threadCalls.push(input);
      return {
        thread: { id: `assistant-thread-${threadCalls.length}` },
        activePermissionProfile: { id: input.permissions },
      };
    },
    startTurn: async (input: Record<string, unknown>) => {
      turnCalls.push(input);
      if (options.rejectNamedPermissionsOnTurn && input.permissions) {
        throw new Error(
          "failed to load configuration: default_permissions requires a `[permissions]` table",
        );
      }
      if (options.startTurnError) {
        throw options.startTurnError;
      }
      return `assistant-turn-${turnCalls.length}`;
    },
    setThreadMemoryMode: async () => {
      appServerActions.push("memory");
    },
    interruptTurn: async () => {
      appServerActions.push("interrupt");
    },
    steerTurn: async (...args: unknown[]) => {
      steerCalls.push(args);
      appServerActions.push("steer");
      return "assistant-steer-turn";
    },
    respond: async (id: string | number, result: Record<string, unknown>) => {
      responses.push({ id, result });
    },
    updateThreadSettings: async () => {
      appServerActions.push("runtime-config");
    },
  };
  const runtime = new AssistantSessionRuntime(rootPath);
  const policyService = new AssistantSessionPolicyService(
    appServerClient,
    { memoryRootPath: path.join(rootPath, "memory") },
  );
  const generatedImageCollector: GeneratedImageCollector = {
    snapshot: () => ({ files: new Set(), capturedAtMs: Date.now() }),
    collectNewImages: () => [],
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({ GATEWAY_DATA_DIR: rootPath, GATEWAY_ASSISTANT_DATA_DIR: rootPath, GATEWAY_ALLOWED_PATHS: options.allowedPaths }),
    sessionStore,
    approvalStore,
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    options.claudeClient,
    options.piClient,
    options.deepseekClient,
    {
      captureArchiveCursorByThreadId: async () => undefined,
      loadMetadataByThreadId: async () => undefined,
      loadGeneratedImageIncrementByThreadId: async () => undefined,
    } as never,
    undefined,
    undefined,
    generatedImageCollector,
    undefined,
    undefined,
    { getSettings: async () => options.memorySettings ?? ({ supported: true, enabled: true }) },
    undefined,
    options.runtimeModelCapabilities ?? { supportsServiceTier: async () => true },
    {
      antigravityClient: options.acpClient, devecoCodeClient: options.acpClient,
      capability: options.assistantCapability ?? {
        supported: true,
        reason: null,
        codexVersion: "0.147.0",
      },
      runtime,
      policyService,
      scheduleToolPolicy: options.scheduleToolPolicy,
      providerResolver: options.providerResolver,
      assistantApiFetch: options.assistantApiFetch,
      gatewayMemory: options.gatewayMemory,
    },
  );
  return {
    manager,
    appServerClient,
    sessionStore,
    approvalStore,
    threadCalls,
    threadMethods,
    turnCalls,
    steerCalls,
    appServerActions,
    responses,
    emitNotification: (message: unknown) => notificationListener?.(message),
    emitServerRequest: (message: unknown) => serverRequestListener?.(message),
  };
}

test("创建会话持久化具体 Provider 配置绑定", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-provider-binding-"));
  try {
    const providerResolver = {
      resolveForStart: () => ({
        sessionProvider: "codex" as const,
        displayName: "OpenRouter",
        config: {
          id: "provider-a",
          type: "openai-compatible" as const,
          providerName: "openrouter",
          displayName: "OpenRouter",
          baseUrl: "https://openrouter.example.com/v1",
          models: ["other-model", "gpt-5.6"],
          defaultModel: "gpt-5.6",
          modelsSource: "manual" as const,
          updatedAt: new Date().toISOString(),
          order: 0,
        },
      }),
      resolveBound: () => {
        throw new Error("not used");
      },
    } as unknown as SessionProviderResolver;
    const { manager, threadCalls } = createAssistantManager(root, {
      providerResolver,
    });
    const session = await manager.startSession({
      workspacePath: root,
      prompt: "检查绑定",
      provider: "codex",
      providerConfigId: "provider-a",
    });

    assert.equal(session.providerConfigId, "provider-a");
    assert.equal(session.providerDisplayName, "OpenRouter");
    assert.equal(threadCalls[0]?.model, "gpt-5.6");
    assert.equal(session.modelOverride, "gpt-5.6");
    assert.equal(session.modelLabel, "gpt-5.6");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("Codex 类 Provider 无可用模型时拒绝创建", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-provider-model-"));
  try {
    const providerResolver = {
      resolveForStart: () => ({
        sessionProvider: "codex" as const,
        displayName: "Empty Provider",
        config: {
          id: "provider-empty",
          type: "openai-compatible" as const,
          providerName: "empty_provider",
          displayName: "Empty Provider",
          baseUrl: "https://empty.example.com/v1",
          models: [],
          modelsSource: "manual" as const,
          updatedAt: new Date().toISOString(),
          order: 0,
        },
      }),
    } as unknown as SessionProviderResolver;
    const { manager, threadCalls } = createAssistantManager(root, {
      providerResolver,
    });

    await assert.rejects(
      manager.startSession({
        workspacePath: root,
        prompt: "检查空模型",
        provider: "codex",
        providerConfigId: "provider-empty",
      }),
      /session_model_required/,
    );
    assert.equal(threadCalls.length, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("Codex 会话创建、继续和分叉始终使用绑定的 modelProvider", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-provider-thread-"));
  try {
    const config = {
      id: "provider-openrouter",
      type: "openai-compatible" as const,
      providerName: "openrouter_rcodex",
      displayName: "OpenRouter",
      baseUrl: "https://openrouter.example.com/v1",
      apiKey: "secret",
      models: ["other-model", "gpt-5.6"],
      defaultModel: "gpt-5.6",
      modelsSource: "manual" as const,
      updatedAt: new Date().toISOString(),
      order: 0,
    };
    const resolved = {
      sessionProvider: "codex" as const,
      displayName: "OpenRouter",
      config,
    };
    const providerResolver = {
      resolveForStart: () => resolved,
      resolveBound: () => resolved,
      resolveForExistingSession: () => resolved,
    } as unknown as SessionProviderResolver;
    const {
      manager,
      sessionStore,
      threadCalls,
      threadMethods,
    } = createAssistantManager(root, { providerResolver });

    const created = await manager.startSession({
      workspacePath: root,
      prompt: "创建",
      provider: "codex",
      providerConfigId: config.id,
    });
    assert.equal(threadMethods[0], "thread/start");
    assert.equal(threadCalls[0]?.modelProvider, "openrouter_rcodex");
    sessionStore.updateSession(created.id, (session) => ({
      ...session,
      status: "completed",
      activeTurnId: undefined,
    }));

    await manager.continueSession({ sessionId: created.id, prompt: "继续" });
    assert.equal(threadMethods[1], "thread/resume");
    assert.equal(threadCalls[1]?.modelProvider, "openrouter_rcodex");
    sessionStore.updateSession(created.id, (session) => ({
      ...session,
      status: "completed",
      activeTurnId: undefined,
    }));

    await manager.forkSession({ sessionId: created.id, prompt: "分叉" });
    assert.equal(threadMethods[2], "thread/fork");
    assert.equal(threadCalls[2]?.modelProvider, "openrouter_rcodex");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("Gateway 恢复时批量补全历史会话 Provider 绑定且保留排序时间", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-provider-restore-"));
  try {
    const originalUpdatedAt = "2026-08-01T00:00:00.000Z";
    const fallbackConfig = {
      id: "provider-current",
      type: "openai-compatible" as const,
      providerName: "current_provider",
      displayName: "Current Provider",
      baseUrl: "https://current.example.com/v1",
      models: ["gpt-5.6"],
      modelsSource: "manual" as const,
      updatedAt: new Date().toISOString(),
      order: 0,
    };
    const resolved = {
      sessionProvider: "codex" as const,
      displayName: fallbackConfig.displayName,
      config: fallbackConfig,
    };
    const providerResolver = {
      resolveForStart: () => resolved,
      resolveBound: (providerConfigId: string) => {
        if (providerConfigId === "provider-disabled") {
          throw new Error("session_provider_config_disabled");
        }
        if (providerConfigId === fallbackConfig.id) {
          return resolved;
        }
        throw new Error("session_provider_config_missing");
      },
      resolveForExistingSession: (input: { providerConfigId?: string }) => {
        if (input.providerConfigId === "provider-disabled") {
          throw new Error("session_provider_config_disabled");
        }
        return resolved;
      },
    } as unknown as SessionProviderResolver;
    const makeSession = (
      id: string,
      providerConfigId?: string,
    ): RemoteSession => ({
      id,
      provider: "codex",
      providerConfigId,
      providerSessionId: `${id}-thread`,
      title: id,
      workspacePath: root,
      status: "completed",
      canResume: true,
      command: "codex app-server",
      args: [],
      prompt: id,
      createdAt: originalUpdatedAt,
      lastUpdatedAt: originalUpdatedAt,
    });
    const snapshots: RemoteSession[][] = [];
    const { manager, sessionStore } = createAssistantManager(root, {
      providerResolver,
      seedSessions: [
        makeSession("missing"),
        makeSession("orphan", "provider-deleted"),
        makeSession("disabled", "provider-disabled"),
      ],
      availableThreadIds: ["missing-thread", "orphan-thread", "disabled-thread"],
      onSessionsChange: (sessions) => snapshots.push(sessions),
    });

    await manager.restorePersistedSessions();

    assert.equal(
      sessionStore.getSessionById("missing")?.providerConfigId,
      fallbackConfig.id,
    );
    assert.equal(
      sessionStore.getSessionById("orphan")?.providerConfigId,
      "provider-deleted",
    );
    assert.equal(
      sessionStore.getSessionById("disabled")?.providerConfigId,
      "provider-disabled",
    );
    assert.equal(
      sessionStore.getSessionById("missing")?.providerDisplayName,
      fallbackConfig.displayName,
    );
    assert.equal(
      sessionStore.getSessionById("missing")?.lastUpdatedAt,
      originalUpdatedAt,
    );
    assert.deepEqual(
      snapshots[0]?.map((session) => session.providerConfigId),
      [fallbackConfig.id, "provider-deleted", "provider-disabled"],
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("大量历史会话 Provider 补全单次成批且保持恢复状态语义", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-provider-bulk-"));
  try {
    const fallbackConfig = {
      id: "provider-compatible-default",
      type: "openai-compatible" as const,
      providerName: "compatible_default",
      displayName: "Compatible Default",
      baseUrl: "https://compatible.example.com/v1",
      models: ["gpt-5.6"],
      modelsSource: "manual" as const,
      updatedAt: "2026-09-10T00:00:00.000Z",
      order: 1,
    };
    const resolved = {
      sessionProvider: "codex" as const,
      displayName: fallbackConfig.displayName,
      config: fallbackConfig,
    };
    const providerResolver = {
      resolveForStart: () => resolved,
      resolveBound: () => {
        throw new Error("session_provider_config_missing");
      },
      resolveForExistingSession: () => resolved,
    } as unknown as SessionProviderResolver;
    const originalUpdatedAt = "2026-08-01T00:00:00.000Z";
    const seedSessions = Array.from({ length: 173 }, (_, index): RemoteSession => ({
      id: `legacy-${index}`,
      provider: "codex",
      providerSessionId: `legacy-thread-${index}`,
      title: `Legacy ${index}`,
      workspacePath: root,
      status: "completed",
      canResume: false,
      resumeStatus: "history-only",
      command: "codex app-server",
      args: [],
      prompt: `Legacy ${index}`,
      createdAt: originalUpdatedAt,
      lastUpdatedAt: originalUpdatedAt,
    }));
    const snapshots: RemoteSession[][] = [];
    const { manager, sessionStore } = createAssistantManager(root, {
      providerResolver,
      seedSessions,
      availableThreadIds: [],
      onSessionsChange: (sessions) => snapshots.push(sessions),
    });

    await manager.restorePersistedSessions();

    assert.equal(snapshots[0]?.length, 173);
    assert.equal(
      snapshots[0]?.every((session) =>
        session.providerConfigId === fallbackConfig.id
        && session.lastUpdatedAt === originalUpdatedAt
        && session.canResume === false
        && session.resumeStatus === "history-only"
      ),
      true,
    );
    assert.equal(
      sessionStore.listSessions().every((session) =>
        session.providerConfigId === fallbackConfig.id
        && session.canResume === false
        && session.resumeStatus === "history-only"
      ),
      true,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("继续孤儿 Provider 绑定报错且不向其他服务发送请求", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-provider-orphan-"));
  try {
    const config = {
      id: "provider-replacement",
      type: "openai-compatible" as const,
      providerName: "replacement_provider",
      displayName: "Replacement Provider",
      baseUrl: "https://replacement.example.com/v1",
      models: ["gpt-5.6"],
      modelsSource: "manual" as const,
      updatedAt: new Date().toISOString(),
      order: 0,
    };
    const resolved = {
      sessionProvider: "codex" as const,
      displayName: config.displayName,
      config,
    };
    const providerResolver = {
      resolveForStart: () => resolved,
      resolveBound: () => {
        throw new Error("session_provider_config_missing");
      },
      resolveForExistingSession: () => { throw new Error("session_provider_config_missing"); },
    } as unknown as SessionProviderResolver;
    const { manager, sessionStore, threadCalls } = createAssistantManager(root, {
      providerResolver,
    });
    sessionStore.saveSession({
      id: "legacy-session",
      provider: "codex",
      providerConfigId: "provider-deleted",
      providerDisplayName: "Deleted Provider",
      providerSessionId: "legacy-thread",
      title: "历史会话",
      workspacePath: root,
      status: "completed",
      canResume: true,
      command: "codex app-server",
      args: [],
      prompt: "历史会话",
      createdAt: "2026-08-01T00:00:00.000Z",
      lastUpdatedAt: "2026-08-01T00:00:00.000Z",
    });

    await assert.rejects(manager.continueSession({
      sessionId: "legacy-session",
      prompt: "继续处理",
    }), /session_provider_config_missing/);
    assert.equal(sessionStore.getSessionById("legacy-session")?.providerConfigId, "provider-deleted");
    assert.equal(threadCalls.length, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("日常助手和研发会话注入内建定时工具、路由 Skill 且保留原权限", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-schedule-tool-"));
  try {
    const scheduleToolPolicy = new ScheduleToolPolicy({
      internalUrl: "http://127.0.0.1:8787/internal/schedule-tools",
      tokenIssuer: { issue: (sessionId) => `token-${sessionId}` },
      command: "/usr/bin/node",
      entrypointPath: "/opt/rcodex/schedule-mcp-server.js",
    });
    const { manager, threadCalls, turnCalls } = createAssistantManager(root, {
      scheduleToolPolicy,
      codexConfig: {
        model_provider: "openclaw",
        model_providers: {
          openclaw: {
            name: "openclaw",
            base_url: "https://new.example.test/v1",
          },
        },
      },
    });

    const assistant = await manager.startSession({
      sessionType: "assistant",
      prompt: "每天帮我看看新闻",
    });
    const assistantConfig = threadCalls[0]?.config as {
      mcp_servers?: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(assistantConfig.mcp_servers?.docs, { enabled: false });
    assert.equal(
      (assistantConfig.mcp_servers?.rcodex_schedule?.env as Record<string, string>)
        .RCODEX_SCHEDULE_SESSION_ID,
      assistant.id,
    );
    assert.equal(threadCalls[0]?.permissions, "rcodex-assistant-web");
    assert.deepEqual(threadCalls[0]?.environments, []);
    assert.equal(
      (turnCalls[0]?.skill as { name?: string } | undefined)?.name,
      "rcodex-schedule",
    );
    assert.match(
      String((turnCalls[0]?.skill as { path?: string } | undefined)?.path),
      /runtime-skills[\\/]rcodex-schedule[\\/]SKILL\.md$/,
    );

    const development = await manager.startSession({
      sessionType: "development",
      workspacePath: root,
      prompt: "通过我的 rCodex 定时任务每天检查一次项目",
      runtimeConfig: { permissionMode: "auto" },
    });
    const developmentConfig = threadCalls[1]?.config as {
      mcp_servers?: Record<string, Record<string, unknown>>;
    };
    assert.equal(
      (developmentConfig.mcp_servers?.rcodex_schedule?.env as Record<string, string>)
        .RCODEX_SCHEDULE_SESSION_ID,
      development.id,
    );
    assert.equal(threadCalls[1]?.approvalPolicy, "on-request");
    assert.equal(threadCalls[1]?.approvalsReviewer, "auto_review");
    assert.equal(threadCalls[1]?.sandbox, "workspace-write");
    assert.equal("environments" in (threadCalls[1] ?? {}), false);
    assert.equal("environments" in (turnCalls[1] ?? {}), false);
    assert.match(
      String(threadCalls[1]?.developerInstructions),
      /不要调用 openai-docs/,
    );
    assert.equal(
      (turnCalls[1]?.skill as { name?: string } | undefined)?.name,
      "rcodex-schedule",
    );

    await manager.startSession({
      sessionType: "development",
      workspacePath: root,
      prompt: "给这个项目实现一个 cron 解析器",
      runtimeConfig: { permissionMode: "auto" },
    });
    assert.equal(turnCalls[2]?.skill, undefined);
    assert.equal(threadCalls[2]?.developerInstructions, undefined);

    const scheduled = await manager.startSession({
      sessionType: "assistant",
      prompt: "每天执行新闻任务",
      scheduleToolsEnabled: false,
    });
    assert.equal(scheduled.scheduleToolsEnabled, false);
    assert.equal(turnCalls[3]?.skill, undefined);
    assert.deepEqual(
      ((threadCalls[3]?.config as { mcp_servers?: Record<string, unknown> })
        .mcp_servers)?.rcodex_schedule,
      {
        enabled: false,
        command: "/usr/bin/node",
        args: ["/opt/rcodex/schedule-mcp-server.js"],
      },
    );
    assert.deepEqual(
      ((threadCalls[3]?.config as {
        mcp_servers?: Record<string, Record<string, unknown>>;
      }).mcp_servers)?.[RCODEX_WEB_SEARCH_MCP_SERVER_NAME],
      {
        enabled: true,
        url: "https://mcp.exa.ai/mcp",
        enabled_tools: ["web_search_exa"],
        default_tools_approval_mode: "approve",
        supports_parallel_tool_calls: false,
      },
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("等待会话终态由实时事件唤醒并在超时后结束", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-session-wait-"));
  try {
    const { manager, emitNotification } = createAssistantManager(root);
    const session = await manager.startSession({
      sessionType: "assistant",
      prompt: "执行定时任务",
    });
    const completedPromise = manager.waitForSessionTerminal(session.id, 1_000);

    emitNotification({
      method: "turn/completed",
      params: {
        threadId: session.providerSessionId,
        turnId: session.activeTurnId,
        turn: { status: "completed" },
      },
    });

    assert.equal((await completedPromise).status, "completed");

    const running = await manager.continueSession({
      sessionId: session.id,
      prompt: "继续执行",
    });
    assert.ok(running);
    await assert.rejects(
      manager.waitForSessionTerminal(session.id, 5),
      /session_terminal_wait_timeout/,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("日常助手创建使用隐藏目录和命名权限且不公开路径", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-assistant-manager-"));
  try {
    const { manager, threadCalls, turnCalls } = createAssistantManager(root);
    const session = await manager.startSession({
      sessionType: "assistant",
      prompt: "查一下今天的新闻",
      runtimeConfig: { model: "gpt-5.5", reasoningEffort: "medium" },
    });

    assert.equal(session.sessionType, "assistant");
    assert.equal(session.workspacePath, "");
    assert.equal(session.provider, "codex");
    assert.equal(session.memoryMode, "enabled");
    assert.equal(session.permissionMode, undefined);
    assert.equal(threadCalls[0]?.permissions, "rcodex-assistant-web");
    assert.deepEqual(threadCalls[0]?.environments, []);
    assert.equal("sandbox" in (threadCalls[0] ?? {}), false);
    assert.deepEqual(threadCalls[0]?.runtimeWorkspaceRoots, [
      path.join(root, session.id),
    ]);
    assert.equal(turnCalls[0]?.permissions, undefined);
    assert.deepEqual(turnCalls[0]?.environments, []);
    assert.equal("sandboxPolicy" in (turnCalls[0] ?? {}), false);
    assert.equal(turnCalls[0]?.cwd, path.join(root, session.id));
    assert.equal(
      (threadCalls[0]?.config as Record<string, unknown>)
        .project_doc_max_bytes,
      0,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("日常助手 turn/start 继承线程命名权限以兼容 Codex 0.147", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-assistant-manager-"));
  try {
    const { manager, threadCalls, turnCalls } = createAssistantManager(root, {
      rejectNamedPermissionsOnTurn: true,
    });
    const session = await manager.startSession({
      sessionType: "assistant",
      prompt: "查一下今天的新闻",
    });

    assert.equal(session.status, "running");
    assert.equal(threadCalls[0]?.permissions, "rcodex-assistant-web");
    assert.equal(turnCalls[0]?.permissions, undefined);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("日常助手继续和分叉继承类型并按提示选择记忆权限", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-assistant-manager-"));
  try {
    const {
      manager,
      sessionStore,
      threadCalls,
      threadMethods,
      turnCalls,
    } = createAssistantManager(root, {
      // Codex 0.147 恢复线程时保留原活动权限，Gateway 需要在档位变化时分叉。
      resumeActivePermissionProfile: "rcodex-assistant-web",
    });
    const created = await manager.startSession({
      sessionType: "assistant",
      prompt: "你好",
    });
    sessionStore.updateSession(created.id, (session) => ({
      ...session,
      status: "completed",
      activeTurnId: undefined,
    }));

    const continuedReadOnly = await manager.continueSession({
      sessionId: created.id,
      prompt: "继续搜索",
    });
    assert.equal(continuedReadOnly?.providerSessionId, created.providerSessionId);
    assert.equal(threadMethods.at(-1), "thread/resume");
    assert.equal(
      (threadCalls.at(-1)?.config as Record<string, unknown>)
        .project_doc_max_bytes,
      0,
    );
    assert.deepEqual(turnCalls.at(-1)?.environments, []);
    assert.equal(
      threadMethods.filter((method) => method === "thread/fork").length,
      0,
    );

    sessionStore.updateSession(created.id, (session) => ({
      ...session,
      status: "completed",
      activeTurnId: undefined,
    }));

    const continued = await manager.continueSession({
      sessionId: created.id,
      prompt: "请记住这个称呼",
    });
    assert.equal(continued?.workspacePath, "");
    assert.equal(
      threadCalls.at(-1)?.permissions,
      "rcodex-assistant-memory-write",
    );
    assert.deepEqual(threadMethods.slice(-2), ["thread/resume", "thread/fork"]);
    assert.notEqual(continued?.providerSessionId, created.providerSessionId);
    assert.equal(turnCalls.at(-1)?.permissions, undefined);
    assert.deepEqual(turnCalls.at(-1)?.environments, []);

    sessionStore.updateSession(created.id, (session) => ({
      ...session,
      status: "completed",
      activeTurnId: undefined,
    }));
    const forked = await manager.forkSession({ sessionId: created.id });
    assert.equal(forked?.sessionType, "assistant");
    assert.equal(forked?.workspacePath, "");
    assert.notEqual(forked?.id, created.id);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("日常助手拒绝研发能力并自动拒绝越权授权", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-assistant-manager-"));
  try {
    const {
      manager,
      sessionStore,
      approvalStore,
      responses,
      emitServerRequest,
    } = createAssistantManager(root);
    await assert.rejects(
      manager.startSession({
        sessionType: "assistant",
        prompt: "你好",
        skillName: "systematic-debugging",
      }),
      /assistant_skill_unsupported/,
    );
    const session = await manager.startSession({
      sessionType: "assistant",
      prompt: "你好",
    });
    sessionStore.updateSession(session.id, (current) => ({
      ...current,
      status: "completed",
      activeTurnId: undefined,
    }));
    await assert.rejects(
      manager.continueSession({
        sessionId: session.id,
        prompt: "继续",
        workspaceFileRefs: [{
          name: "index.ts",
          path: "src/index.ts",
          size: 10,
          modifiedAt: "2026-08-19T00:00:00.000Z",
        }],
      }),
      /assistant_workspace_reference_unsupported/,
    );
    await assert.rejects(
      manager.updateSessionRuntimeConfig(session.id, {
        permissionMode: "full",
      }),
      /日常助手使用固定访问权限/,
    );

    emitServerRequest({
      id: "approval-1",
      method: "item/permissions/requestApproval",
      params: {
        threadId: session.providerSessionId,
        turnId: "turn-1",
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(responses, [{
      id: "approval-1",
      result: { decision: "decline" },
    }]);
    assert.deepEqual(approvalStore.listApprovalsBySession(session.id), []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("日常助手首次 turn 失败时不保留会话和隐藏目录", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-assistant-manager-"));
  try {
    const { manager, sessionStore } = createAssistantManager(root, {
      startTurnError: new Error("turn failed"),
    });
    await assert.rejects(
      manager.startSession({ sessionType: "assistant", prompt: "你好" }),
      /turn failed/,
    );
    assert.deepEqual(sessionStore.listSessions(), []);
    assert.deepEqual(await fs.readdir(root), []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

function createRunningSession(): RemoteSession {
  return {
    id: "session-1",
    title: "插话测试",
    workspacePath: "/data/remote_vibecoding_app",
    status: "running",
    activeTurnId: "turn-123",
    canResume: true,
    resumeStatus: "resumable",
    command: "codex app-server",
    args: ["thread/start", "turn/start"],
    prompt: "测试插话",
    createdAt: "2026-05-21T03:00:00.000Z",
    lastUpdatedAt: "2026-05-21T03:00:00.000Z",
  };
}

function createManagerWithSteerSpy() {
  const sessionStore = new SessionStore([createRunningSession()]);
  const approvalStore = new ApprovalStore();
  const inputRequestStore = new InputRequestStore();
  const historyStore = new SessionHistoryStore();
  let captured:
    | {
        threadId: string;
        expectedTurnId: string;
        prompt: string;
      }
    | undefined;

  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    steerTurn: async (threadId: string, expectedTurnId: string, prompt: string) => {
      captured = { threadId, expectedTurnId, prompt };
      return "turn-456";
    },
  } as const;

  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    approvalStore,
    inputRequestStore,
    historyStore,
    appServerClient as never,
  );

  return { manager, sessionStore, getCaptured: () => captured };
}

test("中断已从 app-server 丢失的 Codex 会话时会清理运行态", async () => {
  const sessionStore = new SessionStore([createRunningSession()]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    interruptTurn: async () => {
      throw new Error("thread not found: session-1");
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const session = await manager.interruptSession("session-1");

  assert.equal(session?.status, "failed");
  assert.equal(session?.activeTurnId, undefined);
  assert.equal(session?.canResume, true);
  assert.equal(session?.resumeStatus, "resumable");
  assert.ok(session?.finishedAt);
  assert.ok(session?.lastTurnFinishedAt);
});

test("中断 Codex 会话遇到普通运行时错误时不会误清理状态", async () => {
  const sessionStore = new SessionStore([createRunningSession()]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    interruptTurn: async () => {
      throw new Error("connection reset");
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  await assert.rejects(
    () => manager.interruptSession("session-1"),
    /connection reset/,
  );
  assert.equal(sessionStore.getSessionById("session-1")?.status, "running");
  assert.equal(
    sessionStore.getSessionById("session-1")?.activeTurnId,
    "turn-123",
  );
});

function createManagerWithContinueSpy() {
  const sessionStore = new SessionStore([
    {
      ...createRunningSession(),
      status: "completed",
      activeTurnId: undefined,
      latestPrompt: "测试插话",
    },
  ]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {},
    startTurn: async () => "turn-continue-1",
  } as const;

  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  return { manager, sessionStore };
}

test("恢复新轮次会清除旧 finishedAt 并保留上一轮完成时间", async () => {
  const previousFinishedAt = "2026-07-29T04:35:44.392Z";
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "session-resume-finished-at",
      providerSessionId: "thread-resume-finished-at",
      finishedAt: previousFinishedAt,
      lastTurnFinishedAt: previousFinishedAt,
    }),
  ]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => ({ thread: { id: "thread-resume-finished-at" } }),
    startTurn: async () => "turn-resume-finished-at",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const resumed = await manager.continueSession({
    sessionId: "session-resume-finished-at",
    prompt: "继续执行",
  });

  assert.equal(resumed?.status, "running");
  assert.equal(resumed?.activeTurnId, "turn-resume-finished-at");
  assert.equal(resumed?.finishedAt, undefined);
  assert.equal(resumed?.lastTurnFinishedAt, previousFinishedAt);
});

test("继续 Codex 会话时会解析 Skill 并传给 turn/start", async () => {
  const sessionStore = new SessionStore([createCompletedCodexSession()]);
  let capturedSkill: { name: string; path: string } | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {},
    startTurn: async (input: { skill?: { name: string; path: string } }) => {
      capturedSkill = input.skill;
      return "turn-skill-1";
    },
  } as const;
  const skillResolver = {
    resolveEnabledSkill: async (cwd: string, name: string) => {
      assert.equal(cwd, "/data/remote_vibecoding_app");
      assert.equal(name, "systematic-debugging");
      return {
        name,
        path: "/home/test/.codex/skills/systematic-debugging/SKILL.md",
      };
    },
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    skillResolver,
  );

  await manager.continueSession({
    sessionId: "session-1",
    prompt: "检查异常",
    skillName: "systematic-debugging",
  });

  assert.deepEqual(capturedSkill, {
    name: "systematic-debugging",
    path: "/home/test/.codex/skills/systematic-debugging/SKILL.md",
  });
});

function createCompletedCodexSession(overrides: Partial<RemoteSession> = {}): RemoteSession {
  return {
    ...createRunningSession(),
    status: "completed",
    activeTurnId: undefined,
    latestPrompt: "测试插话",
    ...overrides,
  };
}

function createMinimalAppServerClient() {
  return {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    listThreads: async () => [],
    updateThreadSettings: async () => {},
  } as const;
}

const fastModelCapabilities = {
  supportsServiceTier: async (
    provider: RemoteSession["provider"] | undefined,
    model: string | undefined,
    serviceTier: string,
  ) =>
    provider === "codex"
    && model === "gpt-5.6-sol"
    && serviceTier === "fast",
};

test("新 Codex 会话按绑定 Provider 配置启用记忆并在首轮前应用", async () => {
  const calls: string[] = [];
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => {
      calls.push("thread/start");
      return { thread: { id: "thread-memory-default" } };
    },
    setThreadMemoryMode: async (threadId: string, mode: string) => {
      calls.push(`memory:${threadId}:${mode}`);
    },
    startTurn: async () => {
      calls.push("turn/start");
      return "turn-memory-default";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      getSettings: async (providerId: string) => {
        assert.equal(providerId, "compatible-memory");
        return { supported: true, enabled: true };
      },
    } as never,
  );

  const session = await manager.startSession({
    workspacePath: "/tmp",
    prompt: "启用空间记忆",
    providerConfigId: "compatible-memory",
  });

  assert.equal(session.memoryMode, "enabled");
  assert.deepEqual(calls, [
    "thread/start",
    "memory:thread-memory-default:enabled",
    "turn/start",
  ]);
});

test("会话记忆模式串行更新且只在 Codex 成功后持久化", async () => {
  const firstWrite = createDeferred<void>();
  const calls: string[] = [];
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      provider: "codex",
      providerSessionId: "thread-memory-update",
      memoryMode: "disabled",
    }),
  ]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    setThreadMemoryMode: async (_threadId: string, mode: string) => {
      calls.push(mode);
      if (calls.length === 1) {
        await firstWrite.promise;
      }
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const enabling = manager.updateSessionMemoryMode("session-1", "enabled");
  const disabling = manager.updateSessionMemoryMode("session-1", "disabled");
  await Promise.resolve();

  assert.deepEqual(calls, ["enabled"]);
  assert.equal(sessionStore.getSessionById("session-1")?.memoryMode, "disabled");

  firstWrite.resolve();
  await enabling;
  await disabling;

  assert.deepEqual(calls, ["enabled", "disabled"]);
  assert.equal(sessionStore.getSessionById("session-1")?.memoryMode, "disabled");
});

test("会话记忆模式写入失败时保留原状态", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      provider: "codex",
      providerSessionId: "thread-memory-failed",
      memoryMode: "disabled",
    }),
  ]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    setThreadMemoryMode: async () => {
      throw new Error("memory mode rejected");
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  await assert.rejects(
    () => manager.updateSessionMemoryMode("session-1", "enabled"),
    /memory mode rejected/,
  );
  assert.equal(sessionStore.getSessionById("session-1")?.memoryMode, "disabled");
});

function createAgentCompletedEvent(input: {
  sessionId: string;
  timestamp: string;
  text: string;
  itemId: string;
  turnId?: string;
}): ServerMessage {
  return {
    type: "session-output",
    sessionId: input.sessionId,
    timestamp: input.timestamp,
    payload: {
      sessionId: input.sessionId,
      stream: "event",
      chunk: JSON.stringify({
        threadId: input.sessionId,
        turnId: input.turnId,
        item: {
          type: "agentMessage",
          id: input.itemId,
          text: input.text,
        },
      }),
      format: "jsonl",
      eventType: "item/completed",
      jsonPayload: {
        threadId: input.sessionId,
        turnId: input.turnId,
        item: {
          type: "agentMessage",
          id: input.itemId,
          text: input.text,
        },
      },
    },
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });

  return { promise, resolve, reject };
}

function assertInitialUserInputHistory(
  historyStore: SessionHistoryStore,
  sessionId: string,
  prompt: string,
): void {
  const messages = historyStore
    .listRecentEntries(sessionId, 20)
    .map((entry) => entry.message);
  const startedIndex = messages.findIndex(
    (message) => message.type === "session-started",
  );
  const inputIndex = messages.findIndex(
    (message) => message.type === "session-user-input",
  );
  const runningIndex = messages.findIndex(
    (message) =>
      message.type === "session-status" &&
      message.payload.session.status === "running",
  );
  const inputMessage = messages[inputIndex];

  assert.ok(startedIndex >= 0);
  assert.ok(inputIndex > startedIndex);
  assert.ok(runningIndex > inputIndex);
  assert.ok(inputMessage?.type === "session-user-input");
  assert.equal(inputMessage.payload.prompt, prompt);
}

test("会话置顶、取消置顶和重命名会更新会话元数据", () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "session-pin-rename",
      title: "原始标题",
      latestPrompt: "最近需求",
    }),
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
  );

  const pinned = manager.pinSession("session-pin-rename");
  assert.ok(pinned?.pinnedAt);
  assert.ok(pinned?.lastUpdatedAt);

  const renamed = manager.updateSessionDisplayName("session-pin-rename", "  重要任务  ");
  assert.equal(renamed?.displayName, "重要任务");
  assert.equal(renamed?.title, "原始标题");
  assert.equal(renamed?.latestPrompt, "最近需求");

  const cleared = manager.updateSessionDisplayName("session-pin-rename", "");
  assert.equal(cleared?.displayName, undefined);

  const unpinned = manager.unpinSession("session-pin-rename");
  assert.equal(unpinned?.pinnedAt, undefined);
});

test("会话重命名限制显示名长度", () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({ id: "session-display-name-limit" }),
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
  );

  assert.throws(
    () => manager.updateSessionDisplayName("session-display-name-limit", "重".repeat(81)),
    /display_name_too_long/,
  );
});

class FakeGeneratedImageCollector implements GeneratedImageCollector {
  snapshotCalls = 0;

  collectedInput: CollectGeneratedImagesInput | undefined;

  private readonly generatedSnapshot: GeneratedImageSnapshot = {
    files: new Set(["/tmp/generated-before.png"]),
    capturedAtMs: 1000,
  };

  snapshot(): GeneratedImageSnapshot {
    this.snapshotCalls += 1;
    return this.generatedSnapshot;
  }

  collectNewImages(input: CollectGeneratedImagesInput): string[] {
    this.collectedInput = input;
    return [`.rcodex/generated-images/${input.sessionId}/generated.png`];
  }
}

test("steerSession 会把当前 activeTurnId 作为 expectedTurnId 传给 app-server", async () => {
  const { manager, sessionStore, getCaptured } = createManagerWithSteerSpy();

  const updated = await manager.steerSession({
    sessionId: "session-1",
    prompt: "补充一句插话",
  });

  assert.deepEqual(getCaptured(), {
    threadId: "session-1",
    expectedTurnId: "turn-123",
    prompt: "补充一句插话",
  });
  assert.equal(updated?.activeTurnId, "turn-456");
  assert.equal(updated?.title, "补充一句插话");
  assert.equal(updated?.latestPrompt, "补充一句插话");
  assert.equal(sessionStore.getSessionById("session-1")?.activeTurnId, "turn-456");
  assert.equal(sessionStore.getSessionById("session-1")?.title, "补充一句插话");
  assert.equal(sessionStore.getSessionById("session-1")?.latestPrompt, "补充一句插话");
});

test("等待授权中的会话不允许插话", async () => {
  const sessionStore = new SessionStore([
    {
      ...createRunningSession(),
      status: "waiting-approval",
    },
  ]);
  let steerCalled = false;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    steerTurn: async () => {
      steerCalled = true;
      return "turn-456";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  await assert.rejects(
    () =>
      manager.steerSession({
        sessionId: "session-1",
        prompt: "等待时插话",
      }),
    (error) =>
      error instanceof SessionActionUnavailableError &&
      error.code === "session_steer_unavailable",
  );
  assert.equal(steerCalled, false);
});

function createClaudeSteerManager(
  steerSession: (sessionId: string, prompt: string) => { activeTurnId: string },
) {
  const sessionStore = new SessionStore([
    { ...createRunningSession(), provider: "claude-code", providerSessionId: "claude-provider-1" },
  ]);
  let appServerSteerCalled = false;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    steerTurn: async () => {
      appServerSteerCalled = true;
      return "turn-unexpected";
    },
  } as const;
  const claudeCodeClient = {
    onEvent: () => () => {},
    steerSession,
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    claudeCodeClient as never,
  );
  return { manager, sessionStore, appServerSteerCalled: () => appServerSteerCalled };
}

test("Claude Code 插话写入当前轮次且不新建轮次", async () => {
  const captured: Array<{ sessionId: string; prompt: string }> = [];
  const { manager, sessionStore, appServerSteerCalled } = createClaudeSteerManager(
    (sessionId, prompt) => {
      captured.push({ sessionId, prompt });
      return { activeTurnId: "turn-123" };
    },
  );

  const updated = await manager.steerSession({
    sessionId: "session-1",
    prompt: "顺便把测试也补上",
  });

  assert.deepEqual(captured, [{ sessionId: "session-1", prompt: "顺便把测试也补上" }]);
  assert.equal(appServerSteerCalled(), false);
  assert.equal(updated?.status, "running");
  assert.equal(updated?.activeTurnId, "turn-123");
  assert.equal(updated?.latestPrompt, "顺便把测试也补上");
  assert.equal(sessionStore.getSessionById("session-1")?.activeTurnId, "turn-123");
});

test("Claude Code 轮次已收尾时插话返回暂时不可插话", async () => {
  const { manager } = createClaudeSteerManager(() => {
    throw new ClaudeSteerUnavailableError();
  });

  await assert.rejects(
    () => manager.steerSession({ sessionId: "session-1", prompt: "晚到的插话" }),
    (error) =>
      error instanceof SessionActionUnavailableError &&
      error.code === "session_steer_unavailable",
  );
});

test("继续会话会把首页和通知展示文案更新为最近需求", async () => {
  const { manager, sessionStore } = createManagerWithContinueSpy();

  const updated = await manager.continueSession({
    sessionId: "session-1",
    prompt: "最近一轮需求文案",
  });

  assert.equal(updated?.latestPrompt, "最近一轮需求文案");
  assert.equal(updated?.title, "最近一轮需求文案");
  assert.equal(updated?.prompt, "测试插话");
  assert.equal(sessionStore.getSessionById("session-1")?.latestPrompt, "最近一轮需求文案");
});

test("运行中的会话不允许继续追问，避免重复 turn/start", async () => {
  const { manager } = createManagerWithSteerSpy();

  await assert.rejects(
    () =>
      manager.continueSession({
        sessionId: "session-1",
        prompt: "重复追问",
      }),
    (error) =>
      error instanceof SessionBusyError && error.reason === "active_session",
  );
});

test("并发继续追问时同一会话只允许第一个进入 app-server", async () => {
  const sessionStore = new SessionStore([
    {
      ...createRunningSession(),
      status: "completed",
      activeTurnId: undefined,
      latestPrompt: "旧需求",
    },
  ]);
  const turnStarted = createDeferred<string>();
  let resumeCalls = 0;
  let startTurnCalls = 0;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {
      resumeCalls += 1;
    },
    startTurn: async () => {
      startTurnCalls += 1;
      return turnStarted.promise;
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  const emittedEvents: ServerMessage[] = [];
  manager.onSessionEvent((event) => emittedEvents.push(event));

  const first = manager.continueSession({
    sessionId: "session-1",
    prompt: "第一条",
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(sessionStore.getSessionById("session-1")?.status, "starting");
  assert.equal(
    emittedEvents.findLast((event) => event.type === "session-status")?.payload
      .session.status,
    "starting",
  );

  await assert.rejects(
    () =>
      manager.continueSession({
        sessionId: "session-1",
        prompt: "第二条",
      }),
    (error) =>
      error instanceof SessionBusyError && error.reason === "active_session",
  );

  turnStarted.resolve("turn-after-lock");
  const updated = await first;

  assert.equal(updated?.activeTurnId, "turn-after-lock");
  assert.equal(resumeCalls, 1);
  assert.equal(startTurnCalls, 1);
});

test("继续会话启动失败时恢复进入续轮前的终态", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "session-start-failed",
      providerSessionId: "thread-start-failed",
      finishedAt: "2026-07-30T01:00:00.000Z",
      lastTurnFinishedAt: "2026-07-30T01:00:00.000Z",
    }),
  ]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {},
    startTurn: async () => {
      throw new Error("turn start failed");
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  await assert.rejects(
    () =>
      manager.continueSession({
        sessionId: "session-start-failed",
        prompt: "继续执行",
      }),
    /turn start failed/,
  );

  const restored = sessionStore.getSessionById("session-start-failed");
  assert.equal(restored?.status, "completed");
  assert.equal(restored?.activeTurnId, undefined);
  assert.equal(restored?.finishedAt, "2026-07-30T01:00:00.000Z");
});

test("底层轮次已进入运行态时后续异常不会恢复旧终态", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "session-running-before-error",
      providerSessionId: "thread-running-before-error",
    }),
  ]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {},
    startTurn: async () => {
      sessionStore.updateSession(
        "session-running-before-error",
        (existingSession) => ({
          ...existingSession,
          status: "running",
          activeTurnId: "turn-running-before-error",
        }),
      );
      throw new Error("response lost after turn started");
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  await assert.rejects(
    () =>
      manager.continueSession({
        sessionId: "session-running-before-error",
        prompt: "继续执行",
      }),
    /response lost after turn started/,
  );

  const current = sessionStore.getSessionById("session-running-before-error");
  assert.equal(current?.status, "running");
  assert.equal(current?.activeTurnId, "turn-running-before-error");
});

test("创建 Codex 会话会保存规范化后的工作区路径", async () => {
  const workspacePath = "/tmp/../tmp";
  let capturedCwd = "";
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async (_method: string, params: Record<string, unknown>) => {
      capturedCwd = String(params.cwd ?? "");
      return { thread: { id: "thread-normalized" } };
    },
    startTurn: async () => "turn-normalized",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const session = await manager.startSession({
    workspacePath,
    prompt: "测试路径规范化",
  });

  assert.equal(capturedCwd, "/tmp");
  assert.equal(session.workspacePath, "/tmp");
});

test("新建 Codex 会话使用 Gateway session id 与底层 thread id 分离", async () => {
  let capturedTurnThreadId = "";
  const historyStore = new SessionHistoryStore();
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-1" } }),
    startTurn: async (input: { threadId: string }) => {
      capturedTurnThreadId = input.threadId;
      return "turn-1";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    appServerClient as never,
  );

  const session = await manager.startSession({
    workspacePath: "/tmp",
    prompt: "测试双层 ID",
  });

  assert.notEqual(session.id, "provider-thread-1");
  assert.equal(session.providerSessionId, "provider-thread-1");
  assert.equal(capturedTurnThreadId, "provider-thread-1");
  assertInitialUserInputHistory(historyStore, session.id, "测试双层 ID");
});

test("助手最终消息会自动追加本轮生成图片 Markdown", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const generatedImageCollector = new FakeGeneratedImageCollector();
  const emittedEvents: ServerMessage[] = [];
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-1" } }),
    startTurn: async () => "turn-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    generatedImageCollector,
  );
  manager.onSessionEvent((event) => {
    emittedEvents.push(event);
  });

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "画一张图",
  });
  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-1",
      turnId: "turn-1",
      item: {
        type: "agentMessage",
        id: "agent-1",
        text: "图片已经生成。",
      },
    },
  });

  const output = emittedEvents.findLast((event) => (
    event.type === "session-output" &&
    event.payload.eventType === "item/completed"
  ));
  const item = output?.payload.jsonPayload?.item as Record<string, unknown> | undefined;
  assert.equal(generatedImageCollector.snapshotCalls, 1);
  assert.equal(generatedImageCollector.collectedInput?.sessionId, session.id);
  assert.equal(generatedImageCollector.collectedInput?.workspacePath, "/data/project");
  assert.equal(item?.text, `图片已经生成。\n\n![生成图片 1](.rcodex/generated-images/${session.id}/generated.png)`);
});

test("助手长回复会完整写入实时事件和历史且命令输出仍保持有界", async t => {
  const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), "long-reply-"));
  t.after(() => fs.rm(workspacePath, { recursive: true, force: true }));
  let notificationListener: (message: {
    method: string;
    params?: Record<string, unknown>;
  }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const historyStore = new SessionHistoryStore();
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-long-message" } }),
    startTurn: async () => "turn-long-message",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({ GATEWAY_ALLOWED_PATHS: workspacePath }),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    appServerClient as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  const session = await manager.startSession({
    workspacePath,
    prompt: "生成一份长报告",
  });
  const longText = `报告开始\n${"正文内容🙂".repeat(2500)}\n真实结尾`;
  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-long-message",
      turnId: "turn-long-message",
      item: {
        type: "agentMessage",
        id: "agent-long-message",
        text: longText,
      },
    },
  });

  const assistantOutput = emittedEvents.findLast((event) => (
    event.type === "session-output" &&
    event.payload.eventType === "item/completed" &&
    (event.payload.jsonPayload?.item as { type?: unknown } | undefined)?.type ===
      "agentMessage"
  ));
  assert.equal(assistantOutput?.type, "session-output");
  if (assistantOutput?.type !== "session-output") {
    assert.fail("缺少助手最终消息");
  }
  assert.equal(
    (assistantOutput.payload.jsonPayload?.item as { text?: unknown }).text,
    longText,
  );
  const persistedAssistant = historyStore
    .listRecentEntries(session.id, 20)
    .findLast((entry) => (
      entry.message.type === "session-output" &&
      entry.message.payload.eventType === "item/completed" &&
      (entry.message.payload.jsonPayload?.item as { type?: unknown } | undefined)
        ?.type === "agentMessage"
    ));
  assert.equal(persistedAssistant?.message.type, "session-output");
  if (persistedAssistant?.message.type !== "session-output") {
    assert.fail("历史缺少助手最终消息");
  }
  assert.equal(
    (persistedAssistant.message.payload.jsonPayload?.item as { text?: unknown })
      .text,
    longText,
  );

  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-long-message",
      turnId: "turn-long-message",
      item: {
        type: "commandExecution",
        id: "command-long-output",
        command: "生成大量输出",
        aggregatedOutput: "x".repeat(10_000),
        exitCode: 0,
      },
    },
  });
  const commandOutput = emittedEvents.findLast((event) => (
    event.type === "session-output" &&
    event.payload.eventType === "item/completed" &&
    (event.payload.jsonPayload?.item as { type?: unknown } | undefined)?.type ===
      "commandExecution"
  ));
  assert.equal(commandOutput?.type, "session-output");
  if (commandOutput?.type !== "session-output") {
    assert.fail("缺少命令完成消息");
  }
  const aggregatedOutput = String(
    (commandOutput.payload.jsonPayload?.item as { aggregatedOutput?: unknown })
      .aggregatedOutput ?? "",
  );
  assert.equal(aggregatedOutput.length, 4001);
  assert.equal(aggregatedOutput.endsWith("…"), true);
});

test("助手会话的生成图片写入私有运行目录，与图片代理读取目录一致", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-assistant-image-"));
  try {
    const { manager, emitNotification } = createAssistantManager(root);
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d,
    ]);
    const emittedEvents: ServerMessage[] = [];
    manager.onSessionEvent((event) => emittedEvents.push(event));
    const session = await manager.startSession({
      sessionType: "assistant",
      prompt: "画一张图",
    });
    assert.equal(session.workspacePath, "");
    emitNotification({
      method: "item/started",
      params: {
        threadId: "assistant-thread-1",
        turnId: "assistant-turn-1",
        item: {
          id: "assistant-image-1",
          type: "imageGeneration",
          result: png.toString("base64"),
          revisedPrompt: "图",
          status: "completed",
        },
      },
    });
    const liveEvent = emittedEvents.findLast(
      (event) => event.type === "session-generated-image",
    );
    if (liveEvent?.type !== "session-generated-image") {
      assert.fail("缺少生成图片实时事件");
    }
    assert.equal(liveEvent.payload.historyAvailable, true);
    const runtime = new AssistantSessionRuntime(root);
    assert.deepEqual(
      await fs.readFile(path.resolve(runtime.workspacePath(session.id), liveEvent.payload.relativePath)),
      png,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("imageGeneration 会实时直传图片且历史仅保存轻量元数据", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const historyStore = new SessionHistoryStore();
  const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-live-image-"));
  const png = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d,
  ]);
  const base64 = png.toString("base64");
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-image" } }),
    startTurn: async () => "turn-image-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({ GATEWAY_ALLOWED_PATHS: workspacePath }),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    appServerClient as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  const session = await manager.startSession({
    workspacePath,
    prompt: "生成图片",
  });
  notificationListener({
    method: "item/started",
    params: {
      threadId: "provider-thread-image",
      turnId: "turn-image-1",
      item: {
        id: "image-noop",
        type: "imageGeneration",
        result: base64,
        revisedPrompt: "noop",
        status: "completed",
      },
    },
  });

  const liveEvent = emittedEvents.findLast(
    (event) => event.type === "session-generated-image",
  );
  assert.equal(liveEvent?.type, "session-generated-image");
  if (liveEvent?.type !== "session-generated-image") {
    assert.fail("缺少生成图片实时事件");
  }
  assert.equal(liveEvent.payload.base64, base64);
  assert.equal(liveEvent.payload.revisedPrompt, "noop");
  assert.equal(liveEvent.payload.historyAvailable, true);
  assert.match(liveEvent.payload.relativePath, /^\.rcodex\/generated-images\//u);
  assert.deepEqual(
    await fs.readFile(path.resolve(workspacePath, liveEvent.payload.relativePath)),
    png,
  );

  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-image",
      turnId: "turn-image-1",
      item: {
        id: "agent-image-1",
        type: "agentMessage",
        text: "图片生成完成。",
      },
    },
  });
  const assistantOutput = emittedEvents.findLast(
    (event) =>
      event.type === "session-output" &&
      event.payload.eventType === "item/completed" &&
      (event.payload.jsonPayload?.item as { type?: unknown } | undefined)?.type ===
        "agentMessage",
  );
  assert.equal(assistantOutput?.type, "session-output");
  if (assistantOutput?.type !== "session-output") {
    assert.fail("缺少助手最终消息");
  }
  assert.equal(
    (assistantOutput.payload.jsonPayload?.item as { text?: unknown }).text,
    `图片生成完成。\n\n![生成图片 1](${liveEvent.payload.relativePath})`,
  );

  const persisted = historyStore
    .listRecentEntries(session.id, 20)
    .findLast((entry) => entry.message.type === "session-generated-image")
    ?.message;
  assert.equal(persisted?.type, "session-generated-image");
  if (persisted?.type !== "session-generated-image") {
    assert.fail("历史缺少生成图片元数据");
  }
  assert.equal(persisted.payload.base64, undefined);
  assert.equal(persisted.payload.relativePath, liveEvent.payload.relativePath);
  assert.equal(JSON.stringify(historyStore.listRecentEntries(session.id, 20)).includes(base64), false);
});

test("app-server 缺少图片通知时从原始归档回退直传", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  let archiveReadFinished = false;
  const emittedEvents: ServerMessage[] = [];
  const historyStore = new SessionHistoryStore();
  const workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-archive-image-"));
  const png = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d,
  ]);
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-archive-image" } }),
    startTurn: async () => "turn-archive-image-1",
  } as const;
  const importService = {
    loadMetadataByThreadId: async () => undefined,
    captureArchiveCursorByThreadId: async () => ({
      archivePath: "/home/user/.codex/sessions/archive-image.jsonl",
      offset: 4096,
      partialLine: "",
    }),
    loadGeneratedImageIncrementByThreadId: async () => {
      archiveReadFinished = true;
      return {
        archivePath: "/home/user/.codex/sessions/archive-image.jsonl",
        previousOffset: 4096,
        nextOffset: 8192,
        fileSize: 8192,
        partialLine: "",
        hasMore: false,
        images: [
          {
            imageId: "image-from-archive",
            turnId: "turn-archive-image-1",
            revisedPrompt: "归档中的测试图",
            timestamp: "2026-07-16T12:00:01.000Z",
            result: {
              bytes: png,
              sha256: "218ad85a233eff829618a6865ab681222b734c62d35a32b3eabd5c37d8945f86",
              mimeType: "image/png" as const,
              extension: ".png" as const,
              byteSize: png.length,
            },
          },
        ],
      };
    },
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({ GATEWAY_ALLOWED_PATHS: workspacePath }),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  const session = await manager.startSession({
    workspacePath,
    prompt: "生成图片",
  });
  notificationListener({
    method: "turn/completed",
    params: {
      threadId: "provider-thread-archive-image",
      turn: { id: "turn-archive-image-1", status: "completed" },
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(archiveReadFinished, true);
  const liveEvent = emittedEvents.findLast(
    (event) => event.type === "session-generated-image",
  );
  assert.equal(liveEvent?.type, "session-generated-image");
  if (liveEvent?.type !== "session-generated-image") {
    assert.fail("缺少归档回退生成图片事件");
  }
  assert.equal(liveEvent.timestamp, "2026-07-16T12:00:01.000Z");
  assert.equal(liveEvent.payload.imageId, "image-from-archive");
  assert.equal(liveEvent.payload.base64, png.toString("base64"));
  assert.deepEqual(
    await fs.readFile(path.resolve(workspacePath, liveEvent.payload.relativePath)),
    png,
  );
  assert.equal(
    JSON.stringify(historyStore.listRecentEntries(session.id, 20)).includes(
      png.toString("base64"),
    ),
    false,
  );
});

test("Codex 原生计划更新会映射为会话计划事件并写入历史", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const historyStore = new SessionHistoryStore();
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-plan" } }),
    startTurn: async () => "turn-plan-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    appServerClient as never,
  );
  manager.onSessionEvent((event) => {
    emittedEvents.push(event);
  });

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "实现计划浮窗",
  });
  notificationListener({
    method: "turn/plan/updated",
    params: {
      threadId: "provider-thread-plan",
      turnId: "turn-plan-1",
      explanation: "先确认协议，再更新 App。",
      plan: [
        { step: "确认 app-server 计划事件", status: "completed" },
        { step: "接入移动端浮窗", status: "inProgress" },
        { step: "补测试", status: "pending" },
      ],
    },
  });

  const planEvent = emittedEvents.find(
    (event) => event.type === "session-plan-updated",
  );
  assert.equal(planEvent?.sessionId, session.id);
  assert.equal(planEvent?.payload.explanation, "先确认协议，再更新 App。");
  assert.deepEqual(planEvent?.payload.steps, [
    { step: "确认 app-server 计划事件", status: "completed" },
    { step: "接入移动端浮窗", status: "inProgress" },
    { step: "补测试", status: "pending" },
  ]);

  const historyPlanEvent = historyStore
    .listRecentEntries(session.id, 20)
    .find((entry) => entry.message.type === "session-plan-updated");
  assert.equal(historyPlanEvent?.message.payload.turnId, "turn-plan-1");
});

test("Codex 计划更新会把当前任务之前的待处理项对齐为已完成", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-plan" } }),
    startTurn: async () => "turn-plan-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => {
    emittedEvents.push(event);
  });

  await manager.startSession({
    workspacePath: "/data/project",
    prompt: "对齐计划进度",
  });
  notificationListener({
    method: "turn/plan/updated",
    params: {
      threadId: "provider-thread-plan",
      turnId: "turn-plan-1",
      plan: [
        { step: "准备", status: "pending" },
        { step: "执行", status: "inProgress" },
        { step: "验证", status: "pending" },
      ],
    },
  });

  const planEvent = emittedEvents.find(
    (event) => event.type === "session-plan-updated",
  );
  assert.deepEqual(planEvent?.payload.steps, [
    { step: "准备", status: "completed" },
    { step: "执行", status: "inProgress" },
    { step: "验证", status: "pending" },
  ]);
});

test("Codex 成功完成轮次时会补齐最后一条计划进度", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-plan" } }),
    startTurn: async () => "turn-plan-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => {
    emittedEvents.push(event);
  });

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "完成计划任务",
  });
  notificationListener({
    method: "turn/plan/updated",
    params: {
      threadId: "provider-thread-plan",
      turnId: "turn-plan-1",
      plan: [
        { step: "确认计划事件", status: "completed" },
        { step: "实现收尾", status: "inProgress" },
        { step: "验证结果", status: "pending" },
      ],
    },
  });
  notificationListener({
    method: "turn/completed",
    params: {
      threadId: "provider-thread-plan",
      turnId: "turn-plan-1",
      turn: { status: "completed" },
    },
  });

  const planEvents = emittedEvents.filter(
    (event) => event.type === "session-plan-updated",
  );
  assert.equal(planEvents.length, 2);
  assert.equal(planEvents[1]?.sessionId, session.id);
  assert.deepEqual(planEvents[1]?.payload.steps, [
    { step: "确认计划事件", status: "completed" },
    { step: "实现收尾", status: "completed" },
    { step: "验证结果", status: "completed" },
  ]);
});

test("Codex 子智能体更新会映射为会话子智能体事件并写入历史", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const historyStore = new SessionHistoryStore();
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-agent" } }),
    startTurn: async () => "turn-agent-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    appServerClient as never,
  );
  manager.onSessionEvent((event) => {
    emittedEvents.push(event);
  });

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "使用子智能体检查代码",
  });
  notificationListener({
    method: "agent/updated",
    params: {
      threadId: "provider-thread-agent",
      turnId: "turn-agent-1",
      agent: {
        id: "agent-security",
        name: "安全检查",
        status: "inProgress",
        summary: "正在检查权限边界",
        agentThreadId: "child-thread-security",
      },
    },
  });

  const subagentEvent = emittedEvents.find(
    (event) => event.type === "session-subagents-updated",
  );
  assert.equal(subagentEvent?.sessionId, session.id);
  assert.equal(subagentEvent?.payload.threadId, "provider-thread-agent");
  assert.equal(subagentEvent?.payload.turnId, "turn-agent-1");
  assert.deepEqual(subagentEvent?.payload.agents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    status: agent.status,
    summary: agent.summary,
    threadId: agent.threadId,
  })), [
    {
      id: "agent-security",
      name: "安全检查",
      status: "running",
      summary: "正在检查权限边界",
      threadId: "child-thread-security",
    },
  ]);

  const historySubagentEvent = historyStore
    .listRecentEntries(session.id, 20)
    .find((entry) => entry.message.type === "session-subagents-updated");
  assert.equal(historySubagentEvent?.message.payload.agents[0]?.id, "agent-security");
});

test("Codex 子智能体数组更新会按 agent id 合并最新状态", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-agent" } }),
    startTurn: async () => "turn-agent-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => {
    emittedEvents.push(event);
  });

  await manager.startSession({
    workspacePath: "/data/project",
    prompt: "并行子智能体",
  });
  notificationListener({
    method: "subagents/updated",
    params: {
      threadId: "provider-thread-agent",
      turnId: "turn-agent-1",
      agents: [
        { id: "agent-a", name: "测试检查", status: "running" },
        { id: "agent-b", name: "代码审查", status: "pending" },
      ],
    },
  });
  notificationListener({
    method: "subagents/updated",
    params: {
      threadId: "provider-thread-agent",
      turnId: "turn-agent-1",
      agents: [
        { id: "agent-a", name: "测试检查", status: "completed", result: "通过" },
        { id: "agent-b", name: "代码审查", status: "blocked", summary: "等待授权" },
      ],
    },
  });

  const subagentEvents = emittedEvents.filter(
    (event) => event.type === "session-subagents-updated",
  );
  assert.equal(subagentEvents.length, 2);
  assert.deepEqual(subagentEvents[1]?.payload.agents.map((agent) => ({
    id: agent.id,
    status: agent.status,
    result: agent.result,
    summary: agent.summary,
  })), [
    { id: "agent-a", status: "completed", result: "通过", summary: undefined },
    { id: "agent-b", status: "waitingApproval", result: undefined, summary: "等待授权" },
  ]);
});

test("Codex collabAgentToolCall 会映射 spawnAgent 与 closeAgent 生命周期", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-collab" } }),
    startTurn: async () => "turn-collab-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "并行检查",
  });
  notificationListener({
    method: "item/started",
    params: {
      threadId: "provider-thread-collab",
      turnId: "turn-collab-1",
      item: {
        type: "collabAgentToolCall",
        id: "call-spawn-security",
        tool: "spawnAgent",
        prompt: "检查鉴权边界\n只返回高风险问题",
        senderThreadId: "provider-thread-collab",
        receiverThreadIds: ["child-thread-security"],
        agentsStates: {
          "child-thread-security": { status: "running" },
        },
        status: "inProgress",
      },
    },
  });
  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-collab",
      turnId: "turn-collab-1",
      item: {
        type: "collabAgentToolCall",
        id: "call-close-security",
        tool: "closeAgent",
        receiverThreadIds: ["child-thread-security"],
        status: "completed",
      },
    },
  });

  const updates = emittedEvents.filter(
    (event) => event.type === "session-subagents-updated",
  );
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0]?.payload.agents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    status: agent.status,
    summary: agent.summary,
    threadId: agent.threadId,
  })), [
    {
      id: "child-thread-security",
      name: "检查鉴权边界",
      status: "running",
      summary: "检查鉴权边界\n只返回高风险问题",
      threadId: "child-thread-security",
    },
  ]);
  assert.equal(updates[1]?.sessionId, session.id);
  assert.equal(updates[1]?.payload.agents[0]?.status, "completed");
});

test("Codex subAgentActivity 会映射真实 Agent 活动并在父轮次结束时收口", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "provider-thread-activity" } }),
    startTurn: async () => "turn-activity-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  await manager.startSession({
    workspacePath: "/data/project",
    prompt: "并行检查",
  });
  const emitActivity = (kind: "started" | "interacted" | "interrupted") => {
    notificationListener({
      method: "item/completed",
      params: {
        threadId: "provider-thread-activity",
        turnId: "turn-activity-1",
        item: {
          type: "subAgentActivity",
          id: `call-${kind}`,
          kind,
          agentThreadId: "child-thread-repo-modules",
          agentPath: "/root/repo_modules",
        },
      },
    });
  };

  emitActivity("started");
  emitActivity("interrupted");
  emitActivity("interacted");
  notificationListener({
    method: "turn/completed",
    params: {
      threadId: "provider-thread-activity",
      turn: { id: "turn-activity-1", status: "completed" },
    },
  });

  const updates = emittedEvents.filter(
    (event) => event.type === "session-subagents-updated",
  );
  assert.equal(updates.length, 4);
  assert.deepEqual(updates.map((event) => ({
    id: event.payload.agents[0]?.id,
    name: event.payload.agents[0]?.name,
    task: event.payload.agents[0]?.task,
    status: event.payload.agents[0]?.status,
    threadId: event.payload.agents[0]?.threadId,
  })), [
    {
      id: "child-thread-repo-modules",
      name: "repo_modules",
      task: "repo_modules",
      status: "running",
      threadId: "child-thread-repo-modules",
    },
    {
      id: "child-thread-repo-modules",
      name: "repo_modules",
      task: "repo_modules",
      status: "interrupted",
      threadId: "child-thread-repo-modules",
    },
    {
      id: "child-thread-repo-modules",
      name: "repo_modules",
      task: "repo_modules",
      status: "running",
      threadId: "child-thread-repo-modules",
    },
    {
      id: "child-thread-repo-modules",
      name: "repo_modules",
      task: "repo_modules",
      status: "completed",
      threadId: "child-thread-repo-modules",
    },
  ]);
});

test("Codex Agent 刷新会节流并补齐昵称、角色且忽略 thread preview", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  let metadataReadCount = 0;
  let activityReadCount = 0;
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async (method: string) => {
      if (method === "thread/read") {
        metadataReadCount += 1;
        return {
          thread: {
            id: "child-thread-security",
            agentNickname: "Dewey",
            agentRole: "reviewer",
            preview: "检查鉴权边界",
          },
        };
      }
      if (method === "thread/items/list") {
        activityReadCount += 1;
        return { data: [] };
      }
      return { thread: { id: "provider-thread-metadata" } };
    },
    startTurn: async () => "turn-metadata-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  await manager.startSession({
    workspacePath: "/data/project",
    prompt: "并行检查",
  });
  for (const kind of ["started", "interacted"] as const) {
    notificationListener({
      method: "item/completed",
      params: {
        threadId: "provider-thread-metadata",
        turnId: "turn-metadata-1",
        item: {
          type: "subAgentActivity",
          id: `call-${kind}`,
          kind,
          agentThreadId: "child-thread-security",
          agentPath: "/root/security_review",
        },
      },
    });
    // 等待首份查询落地，再验证第二次通知受节流；同一在途查询被新事件作废是正确行为。
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  const updates = emittedEvents.filter(
    (event) => event.type === "session-subagents-updated",
  );
  const initialAgent = updates[0]?.payload.agents[0];
  const enrichedAgent = updates.at(-1)?.payload.agents[0];
  assert.equal(initialAgent?.name, "security_review");
  assert.equal(initialAgent?.task, "security_review");
  assert.equal(enrichedAgent?.name, "Dewey");
  assert.equal(enrichedAgent?.task, "security_review");
  assert.equal(enrichedAgent?.role, "reviewer");
  assert.equal(enrichedAgent?.summary, undefined);
  assert.equal(metadataReadCount, 1);
  assert.equal(activityReadCount, 1);
});

test("Codex Agent 会读取最近真实活动且不把 thread preview 当进度", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const requests: string[] = [];
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async (method: string) => {
      requests.push(method);
      if (method === "thread/read") {
        return {
          thread: {
            id: "child-thread-progress",
            agentNickname: "Curie",
            agentRole: "worker",
            preview: "父会话最早的 StyleKit 需求",
            status: { type: "active", activeFlags: [] },
            updatedAt: 1_785_303_200,
          },
        };
      }
      if (method === "thread/items/list") {
        return {
          data: [{
            turnId: "child-turn-progress",
            item: {
              type: "commandExecution",
              id: "command-progress",
              command: "npm test -- --test-name-pattern Agent",
              status: "inProgress",
            },
          }],
        };
      }
      return { thread: { id: "provider-thread-progress" } };
    },
    startTurn: async () => "turn-progress-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  await manager.startSession({
    workspacePath: "/data/project",
    prompt: "并行检查",
  });
  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-progress",
      turnId: "turn-progress-1",
      item: {
        type: "subAgentActivity",
        id: "call-progress",
        kind: "started",
        agentThreadId: "child-thread-progress",
        agentPath: "/root/test_runner",
      },
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));

  const updates = emittedEvents.filter(
    (event) => event.type === "session-subagents-updated",
  );
  const agent = updates.at(-1)?.payload.agents[0] as Record<string, unknown> | undefined;
  assert.deepEqual(requests.filter((method) => ["thread/read", "thread/items/list"].includes(method)), [
    "thread/read",
    "thread/items/list",
  ]);
  assert.equal(agent?.name, "Curie");
  assert.equal(agent?.task, "test_runner");
  assert.equal(agent?.summary, undefined);
  assert.equal(agent?.activityType, "command");
  assert.match(String(agent?.activitySummary), /npm test/);
  assert.equal(agent?.turnId, "child-turn-progress");
  assert.equal(agent?.lastActivityAt, "2026-07-29T05:33:20.000Z");
  assert.equal(agent?.toolCallCount, undefined, "最近工具列表不是本次运行的累计总数");
  assert.equal(agent?.lastToolActivityAt, undefined, "线程更新时间不能充当工具调用观测时间");
});

test("Codex Agent 中断状态不会降级为 pending", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async (method: string) => {
      if (method === "thread/start") {
        return { thread: { id: "provider-thread-interrupted" } };
      }
      if (method === "thread/read") {
        return { thread: { id: "child-thread-interrupted", status: { type: "active", activeFlags: [] } } };
      }
      return { data: [] };
    },
    startTurn: async () => "turn-interrupted-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  await manager.startSession({ workspacePath: "/data/project", prompt: "并行检查" });
  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-interrupted",
      turnId: "turn-interrupted-1",
      item: {
        type: "subAgentActivity",
        id: "call-interrupted",
        kind: "interrupted",
        agentThreadId: "child-thread-interrupted",
        agentPath: "/root/interrupted_task",
      },
    },
  });

  const latest = emittedEvents
    .filter((event) => event.type === "session-subagents-updated")
    .at(-1)?.payload.agents[0] as Record<string, unknown> | undefined;
  assert.equal(latest?.status, "interrupted");
  assert.equal(latest?.activityType, "interrupted");

  notificationListener({
    method: "turn/completed",
    params: {
      threadId: "provider-thread-interrupted",
      turn: { id: "turn-interrupted-1", status: "completed" },
    },
  });
  const afterParentFinished = emittedEvents
    .filter((event) => event.type === "session-subagents-updated")
    .at(-1)?.payload.agents[0];
  assert.equal(afterParentFinished?.status, "interrupted");
});

test("Codex 空目标 wait 会有界刷新全部活动 Agent 并映射子线程终态", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const emittedEvents: ServerMessage[] = [];
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async (method: string, params: Record<string, unknown>) => {
      requests.push({ method, params });
      if (method === "thread/start") {
        return { thread: { id: "provider-thread-wait-all" } };
      }
      if (method === "thread/read") {
        const failed = params.threadId === "child-thread-failed";
        return {
          thread: {
            id: params.threadId,
            status: { type: failed ? "systemError" : "idle" },
            updatedAt: 1_785_303_200,
            ...(failed ? { error: "测试失败" } : {}),
          },
        };
      }
      return { data: [] };
    },
    startTurn: async () => "turn-wait-all-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  await manager.startSession({ workspacePath: "/data/project", prompt: "并行检查" });
  notificationListener({
    method: "subagents/updated",
    params: {
      threadId: "provider-thread-wait-all",
      turnId: "turn-wait-all-1",
      agents: [
        { id: "agent-done", name: "完成检查", status: "running", agentThreadId: "child-thread-done" },
        { id: "agent-failed", name: "失败检查", status: "running", agentThreadId: "child-thread-failed" },
        { id: "agent-old", name: "历史检查", status: "completed", agentThreadId: "child-thread-old" },
      ],
    },
  });
  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-wait-all",
      turnId: "turn-wait-all-1",
      item: {
        type: "collabAgentToolCall",
        id: "call-wait-empty",
        tool: "wait",
        receiverThreadIds: [],
        agentsStates: {},
        status: "completed",
      },
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));

  const threadRequests = requests.filter(({ method }) => method !== "thread/start");
  assert.equal(threadRequests.length, 4);
  assert.deepEqual(
    threadRequests.filter(({ method }) => method === "thread/read").map(({ params }) => params.threadId).sort(),
    ["child-thread-done", "child-thread-failed"],
  );
  assert.ok(threadRequests
    .filter(({ method }) => method === "thread/items/list")
    .every(({ params }) => params.limit === 12 && params.sortDirection === "desc"));
  const latest = emittedEvents
    .filter((event) => event.type === "session-subagents-updated")
    .at(-1)?.payload.agents ?? [];
  assert.equal(latest.find((agent) => agent.id === "agent-done")?.status, "completed");
  assert.equal(latest.find((agent) => agent.id === "agent-done")?.activityType, "completed");
  assert.equal(latest.find((agent) => agent.id === "agent-failed")?.status, "failed");
  assert.equal(latest.find((agent) => agent.id === "agent-failed")?.error, "测试失败");
  assert.equal(latest.find((agent) => agent.id === "agent-old")?.status, "completed");
});

test("Codex Agent 快速重复刷新会单飞且相同快照不重复广播", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  let metadataReadCount = 0;
  let releaseMetadataRead: (() => void) | undefined;
  const metadataGate = new Promise<void>((resolve) => {
    releaseMetadataRead = resolve;
  });
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async (method: string, params: Record<string, unknown>) => {
      if (method === "thread/start") {
        return { thread: { id: "provider-thread-single-flight" } };
      }
      if (method === "thread/read") {
        metadataReadCount += 1;
        await metadataGate;
        return { thread: { id: params.threadId, status: { type: "active" } } };
      }
      return { data: [] };
    },
    startTurn: async () => "turn-single-flight-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  await manager.startSession({ workspacePath: "/data/project", prompt: "并行检查" });
  notificationListener({
    method: "subagents/updated",
    params: {
      threadId: "provider-thread-single-flight",
      turnId: "turn-single-flight-1",
      agents: [{
        id: "agent-single-flight",
        name: "并发检查",
        status: "running",
        agentThreadId: "child-thread-single-flight",
      }],
    },
  });
  const emitWait = () => notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-single-flight",
      turnId: "turn-single-flight-1",
      item: {
        type: "collabAgentToolCall",
        id: "call-wait-single-flight",
        tool: "wait",
        receiverThreadIds: [],
        agentsStates: {},
      },
    },
  });
  emitWait();
  emitWait();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(metadataReadCount, 1);

  releaseMetadataRead?.();
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(metadataReadCount, 1);
  assert.equal(
    emittedEvents.filter((event) => event.type === "session-subagents-updated").length,
    1,
  );
});

test("父轮次结束会收口活动 Agent 且快照最多保留 20 个", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  let metadataReadCount = 0;
  const appServerClient = {
    onNotification: (listener: typeof notificationListener) => {
      notificationListener = listener;
    },
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async (method: string) => {
      if (method === "thread/read") {
        metadataReadCount += 1;
      }
      return { thread: { id: "provider-thread-many-agents" } };
    },
    startTurn: async () => "turn-many-agents-1",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  await manager.startSession({
    workspacePath: "/data/project",
    prompt: "批量检查",
  });
  for (let index = 0; index < 24; index += 1) {
    notificationListener({
      method: "item/started",
      params: {
        threadId: "provider-thread-many-agents",
        turnId: "turn-many-agents-1",
        item: {
          type: "subAgentActivity",
          id: `call-spawn-${index}`,
          kind: "started",
          agentThreadId: `child-thread-${index}`,
          agentPath: `/root/task-${index}`,
        },
      },
    });
  }
  notificationListener({
    method: "turn/completed",
    params: {
      threadId: "provider-thread-many-agents",
      turn: { id: "turn-many-agents-1", status: "completed" },
    },
  });

  const updates = emittedEvents.filter(
    (event) => event.type === "session-subagents-updated",
  );
  const latest = updates.at(-1);
  assert.equal(latest?.payload.agents.length, 20);
  assert.equal(latest?.payload.agents[0]?.id, "child-thread-4");
  assert.ok(latest?.payload.agents.every((agent) => agent.status === "completed"));
  assert.equal(metadataReadCount, 20);
});

test("子线程输出和终态不会污染或结束主会话", async () => {
  let notificationListener: (
    message: { method: string; params?: Record<string, unknown> },
  ) => void = () => {};
  const historyStore = new SessionHistoryStore();
  const emittedEvents: ServerMessage[] = [];
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    {
      onNotification: (listener: typeof notificationListener) => {
        notificationListener = listener;
      },
      onServerRequest: (_listener: (message: unknown) => void) => {},
      request: async () => ({ thread: { id: "provider-thread-isolation" } }),
      startTurn: async () => "parent-turn-isolation",
    } as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "父子流水隔离",
  });
  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-isolation",
      turnId: "parent-turn-isolation",
      item: {
        type: "subAgentActivity",
        id: "call-child-isolation",
        kind: "started",
        agentThreadId: "child-thread-isolation",
        agentPath: "/root/isolation_worker",
      },
    },
  });
  const parentOutputsBeforeChildEvents = historyStore
    .listRecentEntries(session.id, 100)
    .filter((entry) => entry.message.type === "session-output").length;

  notificationListener({
    method: "item/agentMessage/delta",
    params: {
      threadId: "child-thread-isolation",
      turnId: "child-turn-isolation",
      delta: "这段内容只属于子 Agent",
    },
  });
  notificationListener({
    method: "thread/status/changed",
    params: {
      threadId: "child-thread-isolation",
      turnId: "child-turn-isolation",
      status: { type: "idle" },
    },
  });
  notificationListener({
    method: "turn/completed",
    params: {
      threadId: "child-thread-isolation",
      turn: { id: "child-turn-isolation", status: "completed" },
    },
  });

  const currentSession = manager.getSessionById(session.id);
  assert.equal(currentSession?.status, "running");
  assert.equal(currentSession?.activeTurnId, "parent-turn-isolation");
  assert.equal(
    emittedEvents.filter((event) => event.type === "session-finished").length,
    0,
  );
  const parentHistory = historyStore.listRecentEntries(session.id, 100);
  assert.equal(
    parentHistory.filter((entry) => entry.message.type === "session-output")
      .length,
    parentOutputsBeforeChildEvents,
  );
  assert.equal(
    parentHistory.some(
      (entry) =>
        entry.message.type === "session-output" &&
        entry.message.payload.chunk.includes("只属于子 Agent"),
    ),
    false,
  );
  const childHistory = manager.listRecentSessionSubagentEvents(
    session.id,
    "child-thread-isolation",
    100,
  );
  assert.equal(childHistory.length, 3);
  assert.equal(
    childHistory.some(
      (entry) =>
        entry.message.type === "session-subagent-output" &&
        entry.message.payload.chunk?.includes("只属于子 Agent"),
    ),
    true,
  );
});

test("新建 Codex 会话会把模型和推理强度传给 app-server", async () => {
  let capturedThreadStart: Record<string, unknown> | undefined;
  let capturedTurnStart: { model?: string; reasoningEffort?: string } | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async (_method: string, params: Record<string, unknown>) => {
      capturedThreadStart = params;
      return { thread: { id: "provider-thread-1" }, model: "gpt-default" };
    },
    startTurn: async (input: { model?: string; reasoningEffort?: string }) => {
      capturedTurnStart = input;
      return "turn-1";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const session = await manager.startSession({
    workspacePath: "/tmp",
    prompt: "测试模型配置",
    runtimeConfig: {
      model: "gpt-5.1",
      reasoningEffort: "high",
    },
  });

  assert.equal(capturedThreadStart?.model, "gpt-5.1");
  assert.equal(capturedTurnStart?.model, "gpt-5.1");
  assert.equal(capturedTurnStart?.reasoningEffort, "high");
  assert.equal(session.modelOverride, "gpt-5.1");
  assert.equal(session.reasoningEffort, "high");
});

test("新建完全访问会话会贯通 thread/start、turn/start 和持久化", async () => {
  let capturedThreadStart: Record<string, unknown> | undefined;
  let capturedTurnStart: Record<string, unknown> | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    startThread: async (input: Record<string, unknown>) => {
      capturedThreadStart = input;
      return { thread: { id: "provider-thread-full" } };
    },
    startTurn: async (input: Record<string, unknown>) => {
      capturedTurnStart = input;
      return "turn-full";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const session = await manager.startSession({
    workspacePath: "/tmp",
    prompt: "完全访问测试",
    runtimeConfig: { permissionMode: "full" },
  });

  assert.equal(capturedThreadStart?.approvalPolicy, "never");
  assert.equal(capturedThreadStart?.sandbox, "danger-full-access");
  assert.equal(capturedTurnStart?.approvalPolicy, "never");
  assert.deepEqual(capturedTurnStart?.sandboxPolicy, {
    type: "dangerFullAccess",
  });
  assert.equal(session.permissionMode, "full");
});

test("新建 Codex Fast 会话会贯通 thread/start、turn/start 和持久化", async () => {
  let capturedThreadStart: Record<string, unknown> | undefined;
  let capturedTurnStart: Record<string, unknown> | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    startThread: async (input: Record<string, unknown>) => {
      capturedThreadStart = input;
      return {
        thread: { id: "provider-thread-fast" },
        model: "gpt-5.6-sol",
        serviceTier: "fast",
      };
    },
    startTurn: async (input: Record<string, unknown>) => {
      capturedTurnStart = input;
      return "turn-fast";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fastModelCapabilities,
  );

  const session = await manager.startSession({
    workspacePath: "/tmp",
    prompt: "测试 Fast",
    runtimeConfig: {
      model: "gpt-5.6-sol",
      serviceTier: "fast",
    },
  });

  assert.equal(capturedThreadStart?.serviceTier, "fast");
  assert.equal(capturedTurnStart?.serviceTier, "fast");
  assert.equal(session.serviceTier, "fast");
});

test("新建会话显式选择标准时不会采用上游返回的 Fast", async () => {
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    startThread: async () => ({
      thread: { id: "provider-thread-standard" },
      model: "gpt-5.6-sol",
      serviceTier: "fast",
    }),
    startTurn: async () => "turn-standard",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const session = await manager.startSession({
    workspacePath: "/tmp",
    prompt: "标准模式",
    runtimeConfig: {
      model: "gpt-5.6-sol",
      serviceTier: null,
    },
  });

  assert.equal(session.serviceTier, undefined);
});

test("旧客户端新建会话缺省速度时不会采用上游返回的 Fast", async () => {
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    startThread: async () => ({
      thread: { id: "provider-thread-legacy-standard" },
      model: "gpt-5.6-sol",
      serviceTier: "fast",
    }),
    startTurn: async () => "turn-legacy-standard",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const session = await manager.startSession({
    workspacePath: "/tmp",
    prompt: "旧客户端标准模式",
    runtimeConfig: {
      model: "gpt-5.6-sol",
    },
  });

  assert.equal(session.serviceTier, undefined);
});

test("继续 Codex 会话使用 providerSessionId 而不是 Gateway session id", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
    }),
  ]);
  let resumedThreadId = "";
  let startedThreadId = "";
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async (threadId: string) => {
      resumedThreadId = threadId;
    },
    startTurn: async (input: { threadId: string }) => {
      startedThreadId = input.threadId;
      return "turn-provider";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const updated = await manager.continueSession({
    sessionId: "gateway-session-1",
    prompt: "继续",
  });

  assert.equal(resumedThreadId, "provider-thread-1");
  assert.equal(startedThreadId, "provider-thread-1");
  assert.equal(updated?.providerSessionId, "provider-thread-1");
});

test("继续 Codex 会话会使用已保存的模型配置", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
      modelOverride: "gpt-5.1",
      reasoningEffort: "low",
    }),
  ]);
  let capturedTurnStart: { model?: string; reasoningEffort?: string } | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {},
    startTurn: async (input: { model?: string; reasoningEffort?: string }) => {
      capturedTurnStart = input;
      return "turn-provider";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  await manager.continueSession({
    sessionId: "gateway-session-1",
    prompt: "继续",
  });

  assert.equal(capturedTurnStart?.model, "gpt-5.1");
  assert.equal(capturedTurnStart?.reasoningEffort, "low");
});

test("继续会话会使用已保存的自动审查权限", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-auto",
      providerSessionId: "provider-thread-auto",
      permissionMode: "auto",
    }),
  ]);
  let capturedResume: Record<string, unknown> | undefined;
  let capturedTurnStart: Record<string, unknown> | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async (_threadId: string, input: Record<string, unknown>) => {
      capturedResume = input;
    },
    startTurn: async (input: Record<string, unknown>) => {
      capturedTurnStart = input;
      return "turn-auto";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  await manager.continueSession({
    sessionId: "gateway-session-auto",
    prompt: "继续",
  });

  assert.equal(capturedResume?.approvalsReviewer, "auto_review");
  assert.equal(capturedResume?.sandbox, "workspace-write");
  assert.equal(capturedTurnStart?.approvalsReviewer, "auto_review");
  assert.equal(
    (capturedTurnStart?.sandboxPolicy as { type?: string })?.type,
    "workspaceWrite",
  );
});

test("继续 Codex Fast 会话会把速度传给 resume 和下一轮", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-fast",
      providerSessionId: "provider-thread-fast",
      modelOverride: "gpt-5.6-sol",
      serviceTier: "fast",
    }),
  ]);
  let capturedResume: Record<string, unknown> | undefined;
  let capturedTurnStart: Record<string, unknown> | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async (_threadId: string, input: Record<string, unknown>) => {
      capturedResume = input;
      return { thread: { id: "provider-thread-fast" } };
    },
    startTurn: async (input: Record<string, unknown>) => {
      capturedTurnStart = input;
      return "turn-fast-next";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fastModelCapabilities,
  );

  const session = await manager.continueSession({
    sessionId: "gateway-session-fast",
    prompt: "继续 Fast",
  });

  assert.equal(capturedResume?.serviceTier, "fast");
  assert.equal(capturedTurnStart?.serviceTier, "fast");
  assert.equal(session?.serviceTier, "fast");
});

test("更新会话模型配置只影响后续轮次", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
    }),
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
  );

  const updated = await manager.updateSessionRuntimeConfig("gateway-session-1", {
    model: "gpt-5.1",
    reasoningEffort: "xhigh",
  });

  assert.equal(updated?.modelOverride, "gpt-5.1");
  assert.equal(updated?.modelLabel, "gpt-5.1");
  assert.equal(updated?.reasoningEffort, "xhigh");
});

test("非活动会话切换模型时不访问可能已回收的旧 thread", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-stale-model",
      providerSessionId: "provider-thread-stale-model",
      modelOverride: "gpt-5.5",
      modelLabel: "gpt-5.5",
    }),
  ]);
  let updateThreadSettingsCalls = 0;
  let resumed = false;
  let capturedTurnStart: { model?: string } | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    updateThreadSettings: async () => {
      updateThreadSettingsCalls += 1;
      assert.equal(resumed, true);
    },
    resumeThread: async () => {
      resumed = true;
      return { thread: { id: "provider-thread-stale-model" } };
    },
    startTurn: async (input: { model?: string }) => {
      capturedTurnStart = input;
      return "turn-after-model-update";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const updated = await manager.updateSessionRuntimeConfig(
    "gateway-session-stale-model",
    { model: "gpt-5.6-sol" },
  );

  assert.equal(updateThreadSettingsCalls, 0);
  assert.equal(updated?.modelOverride, "gpt-5.6-sol");
  assert.equal(updated?.modelLabel, "gpt-5.6-sol");

  await manager.continueSession({
    sessionId: "gateway-session-stale-model",
    prompt: "继续执行",
  });
  assert.equal(capturedTurnStart?.model, "gpt-5.6-sol");
  assert.equal(updateThreadSettingsCalls, 1);
});

test("历史不支持的档位不能静默降级，选择默认后才能继续", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-grok",
      providerSessionId: "provider-thread-grok",
      modelOverride: "grok-4.5",
      modelLabel: "grok-4.5",
      reasoningEffort: "medium",
    }),
  ]);
  let capturedTurnStart:
    | { model?: string; reasoningEffort?: string }
    | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => ({ thread: { id: "provider-thread-grok" } }),
    startTurn: async (input: { model?: string; reasoningEffort?: string }) => {
      capturedTurnStart = input;
      return "turn-grok-without-thinking";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      supportsServiceTier: async () => false,
      supportsReasoningEffort: async (_provider, model, effort) =>
        model !== "grok-4.5" || effort !== "medium",
    },
  );

  await assert.rejects(manager.continueSession({
    sessionId: "gateway-session-grok",
    prompt: "继续对话",
  }), /当前 Provider 或模型不支持 medium 推理强度/);
  assert.equal(capturedTurnStart, undefined);
  assert.equal(sessionStore.getSessionById("gateway-session-grok")?.reasoningEffort, "medium");

  const continued = await manager.continueSession({
    sessionId: "gateway-session-grok", prompt: "使用默认继续",
    runtimeConfig: { reasoningEffort: null },
  });
  assert.equal(capturedTurnStart?.model, "grok-4.5");
  assert.equal(capturedTurnStart?.reasoningEffort, undefined);
  assert.equal(continued?.reasoningEffort, undefined);
});

test("第三方模型拒绝显式提交不支持的推理强度", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-grok-config",
      providerSessionId: "provider-thread-grok-config",
      modelOverride: "grok-4.5",
      modelLabel: "grok-4.5",
    }),
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      supportsServiceTier: async () => false,
      supportsReasoningEffort: async () => false,
    },
  );

  await assert.rejects(
    () => manager.updateSessionRuntimeConfig("gateway-session-grok-config", {
      model: "grok-4.5",
      reasoningEffort: "medium",
    }),
    /当前 Provider 或模型不支持 medium 推理强度/,
  );
});

test("更新权限时会保留一并提交的模型、推理强度和速度", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-permission",
      providerSessionId: "provider-thread-permission",
      modelOverride: "gpt-5.6-sol",
      reasoningEffort: "high",
      serviceTier: "fast",
      permissionMode: "ask",
    }),
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fastModelCapabilities,
  );

  const updated = await manager.updateSessionRuntimeConfig(
    "gateway-session-permission",
    {
      model: "gpt-5.6-sol",
      reasoningEffort: "high",
      serviceTier: "fast",
      permissionMode: "auto",
    },
  );

  assert.equal(updated?.permissionMode, "auto");
  assert.equal(updated?.modelOverride, "gpt-5.6-sol");
  assert.equal(updated?.reasoningEffort, "high");
  assert.equal(updated?.serviceTier, "fast");
});

test("已完成会话只切换权限时不访问失效 thread 并在下一轮生效", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-stale-permission",
      providerSessionId: "provider-thread-stale-permission",
      modelOverride: "gpt-5.6-sol",
      reasoningEffort: "high",
      permissionMode: "ask",
    }),
  ]);
  let updateThreadSettingsCalls = 0;
  let capturedTurnStart: Record<string, unknown> | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    updateThreadSettings: async () => {
      updateThreadSettingsCalls += 1;
      throw new Error("thread not found: provider-thread-stale-permission");
    },
    resumeThread: async () => {},
    startTurn: async (input: Record<string, unknown>) => {
      capturedTurnStart = input;
      return "turn-after-permission-update";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const updated = await manager.updateSessionRuntimeConfig(
    "gateway-session-stale-permission",
    {
      model: "gpt-5.6-sol",
      reasoningEffort: "high",
      serviceTier: null,
      permissionMode: "full",
    },
  );
  await manager.continueSession({
    sessionId: "gateway-session-stale-permission",
    prompt: "继续执行",
  });

  assert.equal(updateThreadSettingsCalls, 0);
  assert.equal(updated?.permissionMode, "full");
  assert.equal(capturedTurnStart?.approvalPolicy, "never");
  assert.equal(
    (capturedTurnStart?.sandboxPolicy as { type?: string })?.type,
    "dangerFullAccess",
  );
});

test("Claude Code 运行配置更新会清理历史残留的 Codex 权限模式", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "claude-stale-permission",
      provider: "claude-code",
      modelOverride: "claude-opus-4-6",
      permissionMode: "ask",
    }),
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
  );

  const updated = await manager.updateSessionRuntimeConfig(
    "claude-stale-permission",
    { model: "claude-opus-4-6" },
  );

  assert.equal(updated?.permissionMode, undefined);
});

test("按发现目录校验原生档位，不再从型号名称推测", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
    }),
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined,
    {
      supportsServiceTier: async () => false,
      supportsReasoningEffort: async (_provider, model, effort) => {
        const metadata = new Map([
          ["gpt-5.6-sol", ["max", "ultra"]],
          ["gpt-5.6-terra", ["max", "ultra"]],
          ["gpt-5.6-luna", ["max"]],
          ["gpt-5.6-other", ["NativeDeep"]],
        ]);
        return metadata.get(model ?? "")?.includes(effort) === true;
      },
    },
  );

  const updated = await manager.updateSessionRuntimeConfig("gateway-session-1", {
    model: "gpt-5.6-sol",
    reasoningEffort: "ultra",
  });

  assert.equal(updated?.modelOverride, "gpt-5.6-sol");
  assert.equal(updated?.reasoningEffort, "ultra");

  const maxUpdated = await manager.updateSessionRuntimeConfig("gateway-session-1", {
    model: "gpt-5.6-sol",
    reasoningEffort: "max",
  });

  assert.equal(maxUpdated?.modelOverride, "gpt-5.6-sol");
  assert.equal(maxUpdated?.reasoningEffort, "max");
  const terraUpdated = await manager.updateSessionRuntimeConfig("gateway-session-1", {
    model: "gpt-5.6-terra",
    reasoningEffort: "ultra",
  });
  assert.equal(terraUpdated?.modelOverride, "gpt-5.6-terra");
  assert.equal(terraUpdated?.reasoningEffort, "ultra");

  const lunaUpdated = await manager.updateSessionRuntimeConfig("gateway-session-1", {
    model: "gpt-5.6-luna",
    reasoningEffort: "max",
  });
  assert.equal(lunaUpdated?.modelOverride, "gpt-5.6-luna");
  assert.equal(lunaUpdated?.reasoningEffort, "max");

  await assert.rejects(
    () => manager.updateSessionRuntimeConfig("gateway-session-1", {
      model: "gpt-5.6-luna",
      reasoningEffort: "ultra",
    }),
    /当前 Provider 或模型不支持 ultra 推理强度/,
  );
  await assert.rejects(
    () => manager.updateSessionRuntimeConfig("gateway-session-1", {
      model: "gpt-5.6-other",
      reasoningEffort: "max",
    }),
    /当前 Provider 或模型不支持 max 推理强度/,
  );
  const futureUpdated = await manager.updateSessionRuntimeConfig("gateway-session-1", {
    model: "gpt-5.6-other", reasoningEffort: "NativeDeep",
  });
  assert.equal(futureUpdated?.reasoningEffort, "NativeDeep");
});

test("会话 Fast 配置会同步线程设置且不改变当前活动轮次", async () => {
  const sessionStore = new SessionStore([
    {
      ...createRunningSession(),
      id: "gateway-session-fast",
      provider: "codex",
      providerSessionId: "provider-thread-fast",
      modelOverride: "gpt-5.6-sol",
    },
  ]);
  const captured: Array<Record<string, unknown>> = [];
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    updateThreadSettings: async (
      threadId: string,
      input: Record<string, unknown>,
    ) => {
      captured.push({ threadId, ...input });
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fastModelCapabilities,
  );

  const updated = await manager.updateSessionRuntimeConfig(
    "gateway-session-fast",
    {
      model: "gpt-5.6-sol",
      reasoningEffort: "high",
      serviceTier: "fast",
    },
  );

  assert.deepEqual(captured, [
    {
      threadId: "provider-thread-fast",
      model: "gpt-5.6-sol",
      reasoningEffort: "high",
      serviceTier: "fast",
    },
  ]);
  assert.equal(updated?.serviceTier, "fast");
  assert.equal(updated?.activeTurnId, "turn-123");
});

test("非活动会话的 Fast 配置不依赖旧 thread 并会持久化", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-fast",
      providerSessionId: "provider-thread-fast",
      modelOverride: "gpt-5.6-sol",
    }),
  ]);
  let updateThreadSettingsCalls = 0;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    updateThreadSettings: async () => {
      updateThreadSettingsCalls += 1;
      throw new Error("settings update failed");
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fastModelCapabilities,
  );

  const updated = await manager.updateSessionRuntimeConfig(
    "gateway-session-fast",
    {
      model: "gpt-5.6-sol",
      serviceTier: "fast",
    },
  );
  assert.equal(updateThreadSettingsCalls, 0);
  assert.equal(
    updated?.serviceTier,
    "fast",
  );
});

test("会话运行配置更新按会话串行，后提交的 Fast 状态最终生效", async () => {
  const firstUpdate = createDeferred<void>();
  const calls: Array<string | null | undefined> = [];
  const sessionStore = new SessionStore([
    {
      ...createRunningSession(),
      id: "gateway-session-fast",
      provider: "codex",
      providerSessionId: "provider-thread-fast",
      modelOverride: "gpt-5.6-sol",
    },
  ]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    updateThreadSettings: async (
      _threadId: string,
      input: { serviceTier?: string | null },
    ) => {
      calls.push(input.serviceTier);
      if (calls.length === 1) {
        await firstUpdate.promise;
      }
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fastModelCapabilities,
  );

  const enableFast = manager.updateSessionRuntimeConfig("gateway-session-fast", {
    model: "gpt-5.6-sol",
    serviceTier: "fast",
  });
  const clearFast = manager.updateSessionRuntimeConfig("gateway-session-fast", {
    model: "gpt-5.6-sol",
    serviceTier: null,
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["fast"]);

  firstUpdate.resolve();
  await Promise.all([enableFast, clearFast]);
  assert.deepEqual(calls, ["fast", null]);
  assert.equal(
    sessionStore.getSessionById("gateway-session-fast")?.serviceTier,
    undefined,
  );
});

test("Claude Code 和未声明能力的模型不能开启 Fast", async () => {
  const codexStore = new SessionStore([
    createCompletedCodexSession({
      id: "unsupported-model",
      modelOverride: "third-party-model",
    }),
  ]);
  const codexManager = new CodexSessionManager(
    loadGatewayConfig({}),
    codexStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fastModelCapabilities,
  );
  await assert.rejects(
    () => codexManager.updateSessionRuntimeConfig("unsupported-model", {
      model: "third-party-model",
      serviceTier: "fast",
    }),
    /当前模型不支持快速模式/,
  );

  const claudeStore = new SessionStore([
    createCompletedCodexSession({
      id: "claude-fast",
      provider: "claude-code",
      modelOverride: "claude-opus-4-6",
    }),
  ]);
  const claudeManager = new CodexSessionManager(
    loadGatewayConfig({}),
    claudeStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
  );
  await assert.rejects(
    () => claudeManager.updateSessionRuntimeConfig("claude-fast", {
      model: "claude-opus-4-6",
      serviceTier: "fast",
    }),
    /Claude Code 会话不支持快速模式/,
  );
});

test("Sol Ultra 推理强度会传给 app-server", async () => {
  let capturedTurnStart: { model?: string; reasoningEffort?: string } | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({
      thread: { id: "provider-thread-ultra" },
      model: "gpt-5.6-sol",
    }),
    startTurn: async (input: { model?: string; reasoningEffort?: string }) => {
      capturedTurnStart = input;
      return "turn-ultra";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const session = await manager.startSession({
    workspacePath: "/tmp",
    prompt: "测试 Ultra",
    runtimeConfig: {
      model: "gpt-5.6-sol",
      reasoningEffort: "ultra",
    },
  });

  assert.equal(capturedTurnStart?.model, "gpt-5.6-sol");
  assert.equal(capturedTurnStart?.reasoningEffort, "ultra");
  assert.equal(session.reasoningEffort, "ultra");
});

test("Sol Max 推理强度会传给 app-server", async () => {
  let capturedTurnStart: { model?: string; reasoningEffort?: string } | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({
      thread: { id: "provider-thread-max" },
      model: "gpt-5.6-sol",
    }),
    startTurn: async (input: { model?: string; reasoningEffort?: string }) => {
      capturedTurnStart = input;
      return "turn-max";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const session = await manager.startSession({
    workspacePath: "/tmp",
    prompt: "测试 Max",
    runtimeConfig: {
      model: "gpt-5.6-sol",
      reasoningEffort: "max",
    },
  });

  assert.equal(capturedTurnStart?.model, "gpt-5.6-sol");
  assert.equal(capturedTurnStart?.reasoningEffort, "max");
  assert.equal(session.reasoningEffort, "max");
});

test("resume 失败时保留历史会话并记录显式失败原因", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      providerSessionId: "missing-provider-thread",
    }),
  ]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {
      throw new Error("thread missing");
    },
    startTurn: async () => "should-not-run",
  } as const;
  const importService = {
    loadReplayByThreadId: async () => undefined,
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
  );

  const updated = await manager.continueSession({
    sessionId: "gateway-session-1",
    prompt: "继续",
  });

  assert.equal(updated?.canResume, false);
  assert.equal(updated?.resumeStatus, "resume-failed");
  assert.equal(updated?.resumeFailureReason, "thread missing");
});

test("Codex 原生 resume 失败但存在本地回放时会桥接到新 thread", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      providerSessionId: "old-cli-thread",
      args: ["history/import", "history/replay"],
      workspacePath: "/data/remote_vibecoding_app",
    }),
  ]);
  let threadStartCalled = false;
  let capturedStartTurn:
    | {
        threadId: string;
        prompt: string;
      }
    | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {
      throw new Error("thread missing");
    },
    request: async () => {
      threadStartCalled = true;
      return {
        thread: { id: "new-bridge-thread" },
        model: "gpt-5.5",
        modelProvider: "openclaw",
      };
    },
    startTurn: async (input: { threadId: string; prompt: string }) => {
      capturedStartTurn = input;
      return "bridge-turn-1";
    },
  } as const;
  const importService = {
    loadMetadataByThreadId: async () => ({
      modelLabel: "gpt-5.5",
      modelProvider: "openclaw",
    }),
    loadReplayByThreadId: async () => ({
      prompt: "旧会话第一轮",
      title: "旧会话",
      latestPrompt: "旧会话最近一轮",
      workspacePath: "/data/remote_vibecoding_app",
      modelLabel: "gpt-5.4",
      modelProvider: "openclaw",
      createdAt: "2026-06-16T10:00:00.000Z",
      updatedAt: "2026-06-16T11:00:00.000Z",
      events: [
        {
          type: "session-output",
          sessionId: "old-cli-thread",
          timestamp: "2026-06-16T10:01:00.000Z",
          payload: {
            sessionId: "old-cli-thread",
            stream: "event",
            chunk: "",
            format: "jsonl",
            eventType: "item/completed",
            jsonPayload: {
              item: {
                type: "agentMessage",
                text: "旧回答",
              },
            },
          },
        },
      ],
    }),
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
  );

  const updated = await manager.continueSession({
    sessionId: "gateway-session-1",
    prompt: "继续处理",
  });

  assert.equal(threadStartCalled, true);
  assert.equal(capturedStartTurn?.threadId, "new-bridge-thread");
  assert.match(capturedStartTurn?.prompt ?? "", /旧会话第一轮/);
  assert.match(capturedStartTurn?.prompt ?? "", /旧回答/);
  assert.match(capturedStartTurn?.prompt ?? "", /继续处理/);
  assert.equal(updated?.providerSessionId, "new-bridge-thread");
  assert.deepEqual(updated?.pastProviderSessionIds, ["old-cli-thread"]);
  assert.equal(updated?.modelLabel, "gpt-5.5");
  assert.equal(updated?.modelProvider, "openclaw");
  assert.equal(updated?.resumeStatus, "resumable");
});

test("Codex 桥接新 thread 时只携带最近 5 轮完整历史", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-long-bridge",
      providerSessionId: "old-long-thread",
      args: ["history/import", "history/replay"],
      workspacePath: "/data/project",
    }),
  ]);
  let bridgePrompt = "";
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {
      throw new Error("thread missing");
    },
    request: async () => ({
      thread: { id: "new-long-bridge-thread" },
      model: "gpt-5.5",
      modelProvider: "openclaw",
    }),
    startTurn: async (input: { prompt: string }) => {
      bridgePrompt = input.prompt;
      return "bridge-turn-long";
    },
  } as const;
  const events = Array.from({ length: 9 }, (_, index) => {
    const round = index + 1;
    const timestamp = `2026-09-01T12:${String(round).padStart(2, "0")}:00.000Z`;
    return [
      {
        type: "session-user-input",
        sessionId: "old-long-thread",
        timestamp,
        payload: {
          sessionId: "old-long-thread",
          prompt: `第 ${round} 轮问题`,
        },
      },
      {
        type: "session-output",
        sessionId: "old-long-thread",
        timestamp,
        payload: {
          sessionId: "old-long-thread",
          stream: "event",
          eventType: "item/completed",
          jsonPayload: {
            item: {
              type: "agentMessage",
              id: `answer-${round}`,
              text: `第 ${round} 轮回答`,
            },
          },
        },
      },
    ] as ServerMessage[];
  }).flat();
  const importService = {
    loadMetadataByThreadId: async () => undefined,
    loadReplayByThreadId: async () => ({
      prompt: "第 1 轮问题",
      title: "长会话",
      latestPrompt: "第 9 轮问题",
      workspacePath: "/data/project",
      createdAt: "2026-09-01T12:00:00.000Z",
      updatedAt: "2026-09-01T12:09:00.000Z",
      events,
    }),
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
  );

  await manager.continueSession({
    sessionId: "gateway-session-long-bridge",
    prompt: "继续处理",
  });

  assert.doesNotMatch(bridgePrompt, /第 1 轮问题/);
  assert.doesNotMatch(bridgePrompt, /第 4 轮回答/);
  assert.match(bridgePrompt, /第 5 轮问题/);
  assert.match(bridgePrompt, /第 9 轮回答/);
  assert.match(bridgePrompt, /继续处理/);
});

test("Codex Fast 会话桥接到新 thread 时继续携带速度", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-fast-bridge",
      providerSessionId: "old-fast-thread",
      args: ["history/import", "history/replay"],
      workspacePath: "/data/remote_vibecoding_app",
      modelOverride: "gpt-5.6-sol",
      serviceTier: "fast",
    }),
  ]);
  let capturedThreadStart: Record<string, unknown> | undefined;
  let capturedTurnStart: Record<string, unknown> | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {
      throw new Error("thread missing");
    },
    startThread: async (input: Record<string, unknown>) => {
      capturedThreadStart = input;
      return { thread: { id: "new-fast-bridge-thread" } };
    },
    startTurn: async (input: Record<string, unknown>) => {
      capturedTurnStart = input;
      return "new-fast-bridge-turn";
    },
  } as const;
  const importService = {
    loadReplayByThreadId: async () => ({
      prompt: "旧会话",
      title: "旧会话",
      workspacePath: "/data/remote_vibecoding_app",
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T01:00:00.000Z",
      events: [],
    }),
    loadMetadataByThreadId: async () => undefined,
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fastModelCapabilities,
  );

  const session = await manager.continueSession({
    sessionId: "gateway-session-fast-bridge",
    prompt: "继续 Fast",
  });

  assert.equal(capturedThreadStart?.serviceTier, "fast");
  assert.equal(capturedTurnStart?.serviceTier, "fast");
  assert.equal(session?.serviceTier, "fast");
});

test("不可恢复会话继续追问时不会再触发 provider resume", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "history-only-session",
      providerSessionId: "provider-thread-1",
      canResume: false,
      resumeStatus: "history-only",
    }),
  ]);
  let resumeCalled = false;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => {
      resumeCalled = true;
    },
    startTurn: async () => "should-not-run",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  await assert.rejects(
    () =>
      manager.continueSession({
        sessionId: "history-only-session",
        prompt: "继续",
      }),
    (error) =>
      error instanceof SessionActionUnavailableError &&
      error.code === "session_not_resumable",
  );
  assert.equal(resumeCalled, false);
});

test("会话运行诊断会暴露当前继续追问排他锁", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
      title: "锁诊断",
    }),
  ]);
  const resumeGate = createDeferred<void>();
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    resumeThread: async () => resumeGate.promise,
    startTurn: async () => "turn-provider",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const continuing = manager.continueSession({
    sessionId: "gateway-session-1",
    prompt: "继续",
  });
  await Promise.resolve();

  const diagnostics = manager.getSessionRuntimeDiagnostics();
  assert.equal(diagnostics.turnLock.lockedCount, 1);
  assert.deepEqual(diagnostics.turnLock.lockedSessionIds, ["gateway-session-1"]);
  assert.equal(diagnostics.turnLock.lockedSessions[0]?.title, "锁诊断");

  resumeGate.resolve();
  await continuing;
  assert.equal(manager.getSessionRuntimeDiagnostics().turnLock.lockedCount, 0);
});

test("forkSession 会基于旧会话创建新的 Codex thread 并记录来源", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "old-session",
      providerSessionId: "old-provider-thread",
      title: "旧任务",
      prompt: "旧 prompt",
    }),
  ]);
  const historyStore = new SessionHistoryStore();
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    request: async () => ({ thread: { id: "new-provider-thread" } }),
    startTurn: async () => "new-turn",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    appServerClient as never,
  );

  const forked = await manager.forkSession({
    sessionId: "old-session",
    prompt: "新会话继续",
  });

  assert.ok(forked);
  assert.notEqual(forked?.id, "old-session");
  assert.equal(forked?.providerSessionId, "new-provider-thread");
  assert.equal(forked?.forkedFromSessionId, "old-session");
  assert.equal(forked?.prompt, "新会话继续");
  assertInitialUserInputHistory(historyStore, forked!.id, "新会话继续");
});

test("forkSession 优先使用 Codex thread/fork 并应用模型配置", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "old-session",
      providerSessionId: "old-provider-thread",
      title: "旧任务",
      prompt: "旧 prompt",
    }),
  ]);
  let capturedForkThreadId = "";
  let capturedForkOptions: { model?: string } | undefined;
  let capturedTurnStart: { threadId: string; model?: string; reasoningEffort?: string } | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    forkThread: async (threadId: string, options: { model?: string }) => {
      capturedForkThreadId = threadId;
      capturedForkOptions = options;
      return {
        thread: { id: "forked-provider-thread" },
        model: "gpt-5.1",
        modelProvider: "openai",
      };
    },
    startTurn: async (input: { threadId: string; model?: string; reasoningEffort?: string }) => {
      capturedTurnStart = input;
      return "forked-turn";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const forked = await manager.forkSession({
    sessionId: "old-session",
    prompt: "换高推理重建",
    runtimeConfig: {
      model: "gpt-5.1",
      reasoningEffort: "high",
    },
  });

  assert.equal(capturedForkThreadId, "old-provider-thread");
  assert.equal(capturedForkOptions?.model, "gpt-5.1");
  assert.equal(capturedTurnStart?.threadId, "forked-provider-thread");
  assert.equal(capturedTurnStart?.model, "gpt-5.1");
  assert.equal(capturedTurnStart?.reasoningEffort, "high");
  assert.equal(forked?.providerSessionId, "forked-provider-thread");
  assert.equal(forked?.modelOverride, "gpt-5.1");
  assert.equal(forked?.reasoningEffort, "high");
  assert.equal(forked?.forkedFromSessionId, "old-session");
});

test("forkSession 会继承 Codex Fast 速度并传给分叉线程和首轮", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "old-fast-session",
      providerSessionId: "old-fast-thread",
      modelOverride: "gpt-5.6-sol",
      modelLabel: "gpt-5.6-sol",
      serviceTier: "fast",
    }),
  ]);
  let capturedFork: Record<string, unknown> | undefined;
  let capturedTurnStart: Record<string, unknown> | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    forkThread: async (_threadId: string, input: Record<string, unknown>) => {
      capturedFork = input;
      return { thread: { id: "forked-fast-thread" } };
    },
    startTurn: async (input: Record<string, unknown>) => {
      capturedTurnStart = input;
      return "forked-fast-turn";
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    fastModelCapabilities,
  );

  const session = await manager.forkSession({
    sessionId: "old-fast-session",
    prompt: "Fast 分叉",
  });

  assert.equal(capturedFork?.serviceTier, "fast");
  assert.equal(capturedTurnStart?.serviceTier, "fast");
  assert.equal(session?.serviceTier, "fast");
});

test("标准会话分叉时不会采用上游返回的 Fast", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "old-standard-session",
      providerSessionId: "old-standard-thread",
      modelOverride: "gpt-5.6-sol",
      modelLabel: "gpt-5.6-sol",
    }),
  ]);
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    forkThread: async () => ({
      thread: { id: "forked-standard-thread" },
      serviceTier: "fast",
    }),
    startTurn: async () => "forked-standard-turn",
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const session = await manager.forkSession({
    sessionId: "old-standard-session",
    prompt: "标准分叉",
  });

  assert.equal(session?.serviceTier, undefined);
});

test("forkSession 会在 Claude Code 新会话上记录来源", async () => {
  const sourceSession: RemoteSession = {
    ...createCompletedCodexSession({
      id: "old-claude-session",
      provider: "claude-code",
      providerSessionId: "old-claude-provider",
      workspacePath: process.cwd(),
      title: "旧 Claude 任务",
      command: "claude",
      args: ["agent-sdk", "query"],
    }),
  };
  const sessionStore = new SessionStore([sourceSession]);
  const claudeCodeClient = {
    onEvent: (_listener: unknown) => () => {},
    startTurn: async () => ({
      providerSessionId: "new-claude-provider",
      activeTurnId: "new-claude-turn",
    }),
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({ GATEWAY_ALLOWED_PATHS: process.cwd() }),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
    claudeCodeClient as never,
  );

  const forked = await manager.forkSession({
    sessionId: "old-claude-session",
    prompt: "继续 Claude 任务",
  });

  assert.ok(forked);
  assert.equal(forked?.provider, "claude-code");
  assert.equal(forked?.providerSessionId, "new-claude-provider");
  assert.equal(forked?.forkedFromSessionId, "old-claude-session");
});

test("创建 Claude Code 会话按能力目录校验并传递模型与档位", async () => {
  let capturedStartTurn: { model?: string; reasoningEffort?: string } | undefined;
  const historyStore = new SessionHistoryStore();
  const claudeCodeClient = {
    onEvent: (_listener: unknown) => () => {},
    startTurn: async (input: { model?: string; reasoningEffort?: string }) => {
      capturedStartTurn = input;
      return {
        providerSessionId: "new-claude-provider",
        activeTurnId: "new-claude-turn",
      };
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({ GATEWAY_ALLOWED_PATHS: process.cwd() }),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    createMinimalAppServerClient() as never,
    claudeCodeClient as never,
    undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined,
    {
      supportsServiceTier: async () => false,
      supportsReasoningEffort: async (provider, model, effort) =>
        provider === "claude-code" && model === "claude-opus-4-6" && effort === "high",
    },
  );

  const session = await manager.startSession({
    workspacePath: process.cwd(),
    prompt: "测试 Claude 模型",
    provider: "claude-code",
    runtimeConfig: {
      model: "claude-opus-4-6",
      reasoningEffort: "high",
    },
  });

  assert.equal(capturedStartTurn?.model, "claude-opus-4-6");
  assert.equal(capturedStartTurn?.reasoningEffort, "high");
  assert.equal(session.modelOverride, "claude-opus-4-6");
  assert.equal(session.modelLabel, "claude-opus-4-6");
  assertInitialUserInputHistory(historyStore, session.id, "测试 Claude 模型");

  await assert.rejects(
    () => manager.startSession({
      workspacePath: process.cwd(),
      prompt: "拒绝 Claude Max",
      provider: "claude-code",
      runtimeConfig: {
        model: "gpt-5.6-sol",
        reasoningEffort: "max",
      },
    }),
    /当前 Provider 或模型不支持 max 推理强度/,
  );
});

test("创建 Claude Code 会话只在允许根目录内异步准备工作目录", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-claude-workspace-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-claude-outside-"));
  let capturedWorkspacePath = "";
  let startTurnCalls = 0;
  const claudeCodeClient = {
    onEvent: (_listener: unknown) => () => {},
    startTurn: async (input: { workspacePath: string }) => {
      startTurnCalls += 1;
      capturedWorkspacePath = input.workspacePath;
      return {
        providerSessionId: "new-claude-provider",
        activeTurnId: "new-claude-turn",
      };
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({ GATEWAY_ALLOWED_PATHS: root }),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
    claudeCodeClient as never,
  );

  try {
    const requestedWorkspace = path.join(root, "new", "project");
    const session = await manager.startSession({
      workspacePath: requestedWorkspace,
      prompt: "创建工作目录",
      provider: "claude-code",
    });

    assert.equal(capturedWorkspacePath, await fs.realpath(requestedWorkspace));
    assert.equal(session.workspacePath, capturedWorkspacePath);
    assert.equal(startTurnCalls, 1);

    const outsideWorkspace = path.join(outside, "blocked");
    await assert.rejects(
      () => manager.startSession({
        workspacePath: outsideWorkspace,
        prompt: "拒绝越界目录",
        provider: "claude-code",
      }),
      /workspace_not_allowed/,
    );
    assert.equal(startTurnCalls, 1);
    await assert.rejects(() => fs.stat(outsideWorkspace), { code: "ENOENT" });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("继续 Claude Code 会话时保留旧 providerSessionId 供导入过滤", async () => {
  const sourceSession: RemoteSession = {
    ...createCompletedCodexSession({
      id: "gateway-claude-session",
      provider: "claude-code",
      providerSessionId: "old-claude-provider",
      workspacePath: process.cwd(),
      command: "claude",
      args: ["agent-sdk", "query"],
      modelOverride: "claude-sonnet-4-5",
    }),
  };
  const sessionStore = new SessionStore([sourceSession]);
  let capturedStartTurn: { providerSessionId?: string; model?: string } | undefined;
  const claudeCodeClient = {
    onEvent: (_listener: unknown) => () => {},
    startTurn: async (input: { providerSessionId?: string; model?: string }) => {
      capturedStartTurn = input;
      return {
        providerSessionId: "new-claude-provider",
        activeTurnId: "new-claude-turn",
      };
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({ GATEWAY_ALLOWED_PATHS: process.cwd() }),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
    claudeCodeClient as never,
  );

  const continued = await manager.continueSession({
    sessionId: "gateway-claude-session",
    prompt: "继续",
  });

  assert.equal(capturedStartTurn?.providerSessionId, "old-claude-provider");
  assert.equal(capturedStartTurn?.model, "claude-sonnet-4-5");
  assert.equal(continued?.providerSessionId, "new-claude-provider");
  assert.equal(continued?.modelOverride, "claude-sonnet-4-5");
  assert.equal(continued?.modelLabel, "claude-sonnet-4-5");
  assert.deepEqual(continued?.pastProviderSessionIds, ["old-claude-provider"]);
});

test("可导入 Codex thread 过滤使用 providerSessionId 和历史 provider id", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
      pastProviderSessionIds: ["provider-thread-old"],
    }),
  ]);
  const importService = {
    listLocalArchiveThreads: async () => [],
    listImportableThreads: async () => ["provider-thread-1", "provider-thread-old", "fresh"].map(id => ({
      id, provider: "codex", title: id, preview: id, workspacePath: process.cwd(),
    })),
  };
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    listThreads: async () => [],
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
  );

  const all = await manager.listImportableThreads({ includeImported: true });
  assert.deepEqual(all.filter(t => t.alreadyImported).map(t => t.id).sort(), ["provider-thread-1", "provider-thread-old"]);
  const fresh = await manager.listImportableThreads({ includeImported: false });
  assert.deepEqual(fresh.filter(t => t.provider === "codex").map(t => t.id), ["fresh"]);
});

test("可导入 Codex 会话包含本地 jsonl 归档", async () => {
  const importService = {
    listLocalArchiveThreads: async () => [
      {
        id: "local-codex-thread-1",
        provider: "codex" as const,
        title: "本地 Codex 历史",
        preview: "从 CLI 导入",
        workspacePath: "/data/remote_vibecoding_app",
        createdAt: "2026-06-16T11:00:00.000Z",
        updatedAt: "2026-06-16T12:00:00.000Z",
        hasReplayableHistory: true,
      },
    ],
    listImportableThreads: async () => [],
  };
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    listThreads: async () => [],
  } as const;
  const claudeImportService = {
    listImportableThreads: async () => [],
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
    claudeImportService as never,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { antigravityImportService: { listImportableThreads: async () => [] } as never },
  );

  const threads = await manager.listImportableThreads();

  assert.equal(threads.length, 1);
  assert.equal(threads[0]?.id, "local-codex-thread-1");
  assert.equal(threads[0]?.provider, "codex");
  assert.equal(threads[0]?.hasReplayableHistory, true);
});

test("app-server thread 与本地归档同 id 时合并为一条", async () => {
  const importService = {
    listLocalArchiveThreads: async () => [
      {
        id: "shared-codex-thread",
        provider: "codex" as const,
        title: "本地标题",
        preview: "本地历史",
        workspacePath: "/data/local",
        createdAt: "2026-06-16T10:00:00.000Z",
        updatedAt: "2026-06-16T10:10:00.000Z",
        hasReplayableHistory: true,
      },
    ],
    listImportableThreads: async () => [
      {
        id: "shared-codex-thread",
        provider: "codex" as const,
        title: "App Server 标题",
        preview: "可原生继续",
        workspacePath: "/data/remote_vibecoding_app",
        createdAt: "2026-06-16T11:00:00.000Z",
        updatedAt: "2026-06-16T12:00:00.000Z",
        hasReplayableHistory: false,
      },
    ],
  };
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    listThreads: async () => [{ id: "shared-codex-thread" }],
  } as const;
  const claudeImportService = {
    listImportableThreads: async () => [],
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
    claudeImportService as never,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { antigravityImportService: { listImportableThreads: async () => [] } as never },
  );

  const threads = await manager.listImportableThreads();

  assert.equal(threads.length, 1);
  assert.equal(threads[0]?.title, "App Server 标题");
  assert.equal(threads[0]?.hasReplayableHistory, true);
});

test("app-server 低质量摘要不覆盖本地有效标题和预览", async () => {
  const importService = {
    listLocalArchiveThreads: async () => [
      {
        id: "shared-low-quality-thread",
        provider: "codex" as const,
        title: "本地有效标题",
        preview: "本地完整预览",
        workspacePath: "/data/local",
        createdAt: "2026-09-01T10:00:00.000Z",
        updatedAt: "2026-09-01T10:10:00.000Z",
        hasReplayableHistory: true,
      },
    ],
    listImportableThreads: async () => [
      {
        id: "shared-low-quality-thread",
        provider: "codex" as const,
        title: "01a05834-328f-...",
        preview: "",
        workspacePath: "/data/app-server",
        createdAt: "2026-09-01T11:00:00.000Z",
        updatedAt: "2026-09-01T12:00:00.000Z",
        hasReplayableHistory: false,
      },
    ],
  };
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    listThreads: async () => [{ id: "shared-low-quality-thread" }],
  } as const;
  const claudeImportService = {
    listImportableThreads: async () => [],
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
    claudeImportService as never,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { antigravityImportService: { listImportableThreads: async () => [] } as never },
  );

  const threads = await manager.listImportableThreads();

  assert.equal(threads.length, 1);
  assert.equal(threads[0]?.title, "本地有效标题");
  assert.equal(threads[0]?.preview, "本地完整预览");
  assert.equal(threads[0]?.workspacePath, "/data/app-server");
  assert.equal(threads[0]?.createdAt, "2026-09-01T11:00:00.000Z");
  assert.equal(threads[0]?.updatedAt, "2026-09-01T12:00:00.000Z");
  assert.equal(threads[0]?.hasReplayableHistory, true);
});

test("导入本地 Codex 历史不要求 app-server thread/list 包含该 id", async () => {
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    listThreads: async () => [],
  } as const;
  const importService = {
    loadReplayByThreadId: async () => ({
      prompt: "CLI 历史第一轮",
      title: "CLI 历史",
      latestPrompt: "CLI 历史最近一轮",
      workspacePath: "/data/remote_vibecoding_app",
      modelLabel: "gpt-5.5",
      modelProvider: "openclaw",
      createdAt: "2026-06-16T10:00:00.000Z",
      updatedAt: "2026-06-16T11:00:00.000Z",
      events: [
        {
          type: "session-finished",
          sessionId: "local-only-thread",
          timestamp: "2026-06-16T11:00:00.000Z",
          payload: {
            sessionId: "local-only-thread",
            status: "completed",
            exitCode: 0,
          },
        },
      ],
    }),
    loadMetadataByThreadId: async () => ({
      modelLabel: "gpt-5.5",
      modelProvider: "openclaw",
    }),
    listLocalArchiveThreads: async () => [],
    listImportableThreads: async () => [],
  };
  const historyStore = new SessionHistoryStore();
  const sessionStore = new SessionStore([]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
  );

  const session = await manager.importSession({
    threadId: "local-only-thread",
    provider: "codex",
  });

  assert.ok(session);
  assert.equal(session?.providerSessionId, "local-only-thread");
  assert.equal(session?.title, "CLI 历史");
  assert.equal(session?.canResume, true);
  assert.equal(session?.resumeStatus, "resumable");
  assert.deepEqual(session?.args, ["history/import", "history/replay"]);
  assert.equal(
    historyStore.listRecentEntries(session!.id, 10).at(-1)?.message.type,
    "session-finished",
  );
});

test("流式导入失败时不留下会话或半成品历史", async () => {
  const deletedHistoryIds: string[] = [];
  let flushCount = 0;
  const historyStore = new SessionHistoryStore({
    flushSessionHistory: async () => {
      flushCount += 1;
    },
    deleteSessionHistory: (sessionId) => {
      deletedHistoryIds.push(sessionId);
    },
  });
  const importService = {
    streamReplayByThreadId: async (
      threadId: string,
      options: {
        onBatch?: (events: ServerMessage[]) => Promise<void> | void;
      },
    ) => {
      await options.onBatch?.([
        {
          type: "session-user-input",
          sessionId: threadId,
          timestamp: "2026-09-01T12:00:00.000Z",
          payload: { sessionId: threadId, prompt: "导入到一半" },
        },
      ]);
      throw new Error("archive read failed");
    },
    loadReplayByThreadId: async () => undefined,
    listLocalArchiveThreads: async () => [],
    listImportableThreads: async () => [],
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    createMinimalAppServerClient() as never,
    undefined,
    undefined,
    undefined,
    importService as never,
  );

  await assert.rejects(
    () => manager.importSession({
      threadId: "failed-stream-thread",
      provider: "codex",
    }),
    /archive read failed/,
  );

  assert.deepEqual(manager.listSessions(), []);
  assert.ok(flushCount >= 2);
  assert.equal(deletedHistoryIds.length, 1);
  assert.deepEqual(
    historyStore.listRecentEntries(deletedHistoryIds[0]!, 10),
    [],
  );
});

test("导入 Codex 会话会记录源归档 offset 并从该位置同步新增事件", async () => {
  const threadId = "cursor-import-thread";
  let capturedIncrementOffset = -1;
  const importService = {
    loadReplayByThreadId: async () => ({
      prompt: "导入前问题",
      title: "导入游标测试",
      latestPrompt: "导入前问题",
      workspacePath: "/data/project",
      createdAt: "2026-06-18T10:00:00.000Z",
      updatedAt: "2026-06-18T10:00:01.000Z",
      archivePath: "/home/user/.codex/sessions/thread.jsonl",
      archiveOffset: 4096,
      events: [
        {
          type: "session-finished",
          sessionId: threadId,
          timestamp: "2026-06-18T10:00:01.000Z",
          payload: {
            sessionId: threadId,
            status: "completed",
            exitCode: 0,
          },
        },
      ],
    }),
    loadMetadataByThreadId: async () => undefined,
    loadReplayIncrementByThreadId: async (
      _threadId: string,
      options: { offset: number; archivePath?: string },
    ) => {
      capturedIncrementOffset = options.offset;
      assert.equal(options.archivePath, "/home/user/.codex/sessions/thread.jsonl");
      return {
        archivePath: "/home/user/.codex/sessions/thread.jsonl",
        previousOffset: options.offset,
        nextOffset: options.offset + 128,
        fileSize: options.offset + 128,
        partialLine: "",
        hasMore: false,
        parsedLineCount: 1,
        latestPrompt: "导入后问题",
        state: {
          metadata: {},
          workspacePath: "/data/project",
          createdAt: "2026-06-18T10:00:00.000Z",
          prompt: "",
          latestPrompt: "导入后问题",
          title: threadId,
          promptConsumed: true,
          parsedLineCount: 1,
          eventSequence: 1,
          pendingCalls: new Map(),
        },
        events: [
          {
            type: "session-output",
            sessionId: threadId,
            timestamp: "2026-06-18T10:00:02.000Z",
            payload: {
              sessionId: threadId,
              stream: "event",
              chunk: "导入后新增输出",
            },
          },
        ],
      };
    },
  };
  const cursorStore = new CodexImportSyncCursorStore();
  const historyStore = new SessionHistoryStore();
  const sessionStore = new SessionStore([]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    createMinimalAppServerClient() as never,
    undefined,
    undefined,
    undefined,
    importService as never,
    undefined,
    undefined,
    undefined,
    cursorStore,
  );

  const session = await manager.importSession({
    threadId,
    provider: "codex",
  });
  assert.ok(session);
  assert.equal(cursorStore.get(threadId)?.offset, 4096);

  const appendedCount = await manager.syncExternalSessionOnce(session!.id);

  assert.equal(capturedIncrementOffset, 4096);
  assert.equal(appendedCount, 1);
  assert.ok(
    historyStore
      .listRecentEntries(session!.id, 10)
      .some((entry) =>
        JSON.stringify(entry.message.payload).includes("导入后新增输出"),
      ),
  );
  assert.equal(cursorStore.get(threadId)?.offset, 4224);
});

test("导入 Codex 会话可同步源归档新增输出", async () => {
  const session = createCompletedCodexSession({
    id: "gateway-imported-session",
    provider: "codex",
    providerSessionId: "provider-imported-thread",
    args: ["history/import", "history/replay"],
    lastUpdatedAt: "2026-06-18T10:00:01.000Z",
  });
  const sessionStore = new SessionStore([session]);
  const historyStore = new SessionHistoryStore();
  historyStore.append(session.id, {
    type: "session-finished",
    sessionId: session.id,
    timestamp: "2026-06-18T10:00:01.000Z",
    payload: {
      sessionId: session.id,
      status: "completed",
      exitCode: 0,
      session,
    },
  });
  const importService = {
    loadReplayIncrementByThreadId: async () => ({
      archivePath: "/home/user/.codex/sessions/thread.jsonl",
      previousOffset: 0,
      nextOffset: 200,
      fileSize: 200,
      partialLine: "",
      hasMore: false,
      parsedLineCount: 2,
      latestPrompt: "外部继续问题",
      state: {
        metadata: {},
        workspacePath: "/data/project",
        createdAt: "2026-06-18T10:00:00.000Z",
        prompt: "",
        latestPrompt: "外部继续问题",
        title: "provider-imported-thread",
        promptConsumed: true,
        parsedLineCount: 2,
        eventSequence: 1,
        pendingCalls: new Map(),
      },
      events: [
        {
          type: "session-output",
          sessionId: "provider-imported-thread",
          timestamp: "2026-06-18T10:00:00.000Z",
          payload: {
            sessionId: "provider-imported-thread",
            stream: "event",
            chunk: "旧输出",
          },
        },
        {
          type: "session-output",
          sessionId: "provider-imported-thread",
          timestamp: "2026-06-18T10:00:02.000Z",
          payload: {
            sessionId: "provider-imported-thread",
            stream: "event",
            chunk: "新增输出",
          },
        },
      ],
    }),
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    createMinimalAppServerClient() as never,
    undefined,
    undefined,
    undefined,
    importService as never,
  );

  const appendedCount = await manager.syncExternalSessionOnce(session.id);
  const events = historyStore.listRecentEntries(session.id, 10);

  assert.equal(appendedCount, 1);
  assert.ok(
    events.some(
      (entry) =>
        entry.message.type === "session-output" &&
        JSON.stringify(entry.message.payload).includes("新增输出") &&
        entry.message.sessionId === session.id,
    ),
  );
  assert.ok(
    !events.some(
      (entry) =>
        entry.message.type === "session-output" &&
        JSON.stringify(entry.message.payload).includes("旧输出"),
    ),
  );
  assert.equal(
    sessionStore.getSessionById(session.id)?.lastUpdatedAt,
    "2026-06-18T10:00:02.000Z",
  );
});

test("导入 Codex 会话同步源归档时会跳过实时通道已收到的同文助手消息", async () => {
  const session = createCompletedCodexSession({
    id: "gateway-imported-agent-dedupe",
    provider: "codex",
    providerSessionId: "provider-imported-agent-dedupe",
    args: ["history/import", "history/replay"],
    lastUpdatedAt: "2026-07-08T06:55:09.060Z",
  });
  const sessionStore = new SessionStore([session]);
  const historyStore = new SessionHistoryStore();
  const realtimeText = "实时通道已经收到的助手回复";
  historyStore.append(
    session.id,
    createAgentCompletedEvent({
      sessionId: session.id,
      timestamp: "2026-07-08T06:55:09.060Z",
      text: realtimeText,
      itemId: "msg_realtime_1",
      turnId: "turn-realtime-1",
    }),
  );
  const importService = {
    loadReplayIncrementByThreadId: async () => ({
      archivePath: "/home/user/.codex/sessions/thread.jsonl",
      previousOffset: 0,
      nextOffset: 200,
      fileSize: 200,
      partialLine: "",
      hasMore: false,
      parsedLineCount: 2,
      state: {
        metadata: {},
        workspacePath: "/data/project",
        createdAt: "2026-07-08T06:55:00.000Z",
        prompt: "",
        latestPrompt: "",
        title: "provider-imported-agent-dedupe",
        promptConsumed: true,
        parsedLineCount: 2,
        eventSequence: 2,
        pendingCalls: new Map(),
      },
      events: [
        createAgentCompletedEvent({
          sessionId: "provider-imported-agent-dedupe",
          timestamp: "2026-07-08T06:55:09.061Z",
          text: realtimeText,
          itemId: "imported-agent-1",
        }),
        createAgentCompletedEvent({
          sessionId: "provider-imported-agent-dedupe",
          timestamp: "2026-07-08T06:55:10.000Z",
          text: "外部归档新增的助手回复",
          itemId: "imported-agent-2",
        }),
      ],
    }),
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    createMinimalAppServerClient() as never,
    undefined,
    undefined,
    undefined,
    importService as never,
  );

  const appendedCount = await manager.syncExternalSessionOnce(session.id);
  const events = historyStore.listRecentEntries(session.id, 10);
  const importedDuplicate = events.find((entry) =>
    JSON.stringify(entry.message.payload).includes("imported-agent-1"),
  );
  const importedNew = events.find((entry) =>
    JSON.stringify(entry.message.payload).includes("imported-agent-2"),
  );

  assert.equal(appendedCount, 1);
  assert.equal(importedDuplicate, undefined);
  assert.ok(importedNew);
});

test("旧导入会话没有同步游标时不会从归档头部扫描", async () => {
  const session = createCompletedCodexSession({
    id: "legacy-imported-session",
    provider: "codex",
    providerSessionId: "legacy-provider-thread",
    args: ["history/import", "history/replay"],
    lastUpdatedAt: "2026-06-18T10:00:01.000Z",
  });
  const sessionStore = new SessionStore([session]);
  const historyStore = new SessionHistoryStore();
  historyStore.append(session.id, {
    type: "session-finished",
    sessionId: session.id,
    timestamp: "2026-06-18T10:00:01.000Z",
    payload: {
      sessionId: session.id,
      status: "completed",
      exitCode: 0,
      session,
    },
  });
  const capturedOffsets: number[] = [];
  const importService = {
    loadReplayIncrementByThreadId: async (
      _threadId: string,
      options: { offset: number },
    ) => {
      capturedOffsets.push(options.offset);
      return {
        archivePath: "/home/user/.codex/sessions/legacy.jsonl",
        previousOffset: 8192,
        nextOffset: 8192,
        fileSize: 8192,
        partialLine: "",
        hasMore: false,
        parsedLineCount: 0,
        state: {
          metadata: {},
          workspacePath: "",
          createdAt: "2026-06-18T10:00:00.000Z",
          prompt: "",
          latestPrompt: "",
          title: "legacy-provider-thread",
          promptConsumed: false,
          parsedLineCount: 0,
          eventSequence: 0,
          pendingCalls: new Map(),
        },
        events: [],
      };
    },
  };
  const cursorStore = new CodexImportSyncCursorStore();
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    createMinimalAppServerClient() as never,
    undefined,
    undefined,
    undefined,
    importService as never,
    undefined,
    undefined,
    undefined,
    cursorStore,
  );

  const appendedCount = await manager.syncExternalSessionOnce(session.id);

  assert.equal(appendedCount, 0);
  assert.equal(capturedOffsets[0], Number.MAX_SAFE_INTEGER);
  assert.ok(!capturedOffsets.includes(0));
  assert.equal(cursorStore.get("legacy-provider-thread")?.offset, 8192);
});

test("普通 Codex 会话不会启动源归档增量同步", async () => {
  const session = createCompletedCodexSession({
    id: "normal-codex-session",
    provider: "codex",
    providerSessionId: "normal-provider-thread",
    args: ["thread/start", "turn/start"],
  });
  let called = false;
  const importService = {
    loadReplayIncrementByThreadId: async () => {
      called = true;
      return undefined;
    },
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([session]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
    undefined,
    undefined,
    undefined,
    importService as never,
  );

  const appendedCount = await manager.syncExternalSessionOnce(session.id);

  assert.equal(appendedCount, 0);
  assert.equal(called, false);
});

test("Codex app-server 不可用时导入列表仍返回 Claude 历史", async () => {
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    listThreads: async () => {
      throw new Error("Codex app-server 连接不可用");
    },
  } as const;
  const claudeImportService = {
    listImportableThreads: async () => [
      {
        id: "claude-session-1",
        title: "Claude 历史",
        preview: "历史内容",
        workspacePath: "",
        updatedAt: "2026-06-16T12:00:00.000Z",
        provider: "claude-code" as const,
      },
    ],
  };
  const importService = {
    listLocalArchiveThreads: async () => [],
    listImportableThreads: async () => [],
  };
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
    undefined,
    undefined,
    undefined,
    importService as never,
    claudeImportService as never,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { antigravityImportService: { listImportableThreads: async () => [] } as never },
  );

  const threads = await manager.listImportableThreads();

  assert.deepEqual(threads, [
    {
      id: "claude-session-1",
      threadId: "claude-session-1",
      alreadyImported: false, workspaceAuthorized: false, canResume: false,
      title: "Claude 历史",
      preview: "历史内容",
      workspacePath: "",
      updatedAt: "2026-06-16T12:00:00.000Z",
      provider: "claude-code",
    },
  ]);
});

test("会话不在等待授权状态时会结算过期授权请求", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      status: "completed",
    }),
  ]);
  const approvalStore = new ApprovalStore([
    {
      id: "approval-1",
      sessionId: "gateway-session-1",
      backendRequestId: 0,
      status: "pending",
      summary: "需要授权",
      reason: "测试",
      source: "event",
      createdAt: "2026-05-25T00:00:00.000Z",
    },
  ]);
  let responded = false;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    respond: async () => {
      responded = true;
    },
  } as const;
  const emittedEvents: ServerMessage[] = [];
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    approvalStore,
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );
  manager.onSessionEvent((event) => {
    emittedEvents.push(event);
  });

  const resolvedApproval = await manager.resolveApproval("gateway-session-1", "approval-1", "approved");

  assert.equal(resolvedApproval?.status, "rejected");
  assert.equal(resolvedApproval?.decisionNote, "stale-session-not-waiting");
  assert.equal(responded, false);
  assert.equal(emittedEvents.at(-1)?.type, "approval-resolved");
});

test("同一会话存在多个待授权时批准一个会恢复运行且不清理其他待授权", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      status: "waiting-approval",
    }),
  ]);
  const approvalStore = new ApprovalStore();
  const approvalOne = approvalStore.createApproval({
    sessionId: "gateway-session-1",
    backendRequestId: 1,
    summary: "授权 1",
    reason: "测试",
    source: "event",
  });
  const approvalTwo = approvalStore.createApproval({
    sessionId: "gateway-session-1",
    backendRequestId: 2,
    summary: "授权 2",
    reason: "测试",
    source: "event",
  });
  const approvalThree = approvalStore.createApproval({
    sessionId: "gateway-session-1",
    backendRequestId: 3,
    summary: "授权 3",
    reason: "测试",
    source: "event",
  });
  const respondedPayloads: Array<{ requestId: string | number; result: Record<string, unknown> }> = [];
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    respond: async (requestId: string | number, result: Record<string, unknown>) => {
      respondedPayloads.push({ requestId, result });
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    approvalStore,
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  const resolvedApproval = await manager.resolveApproval("gateway-session-1", approvalOne.id, "approved");
  const approvals = manager.listApprovals("gateway-session-1");

  assert.equal(resolvedApproval?.status, "approved");
  assert.deepEqual(respondedPayloads, [{ requestId: 1, result: { decision: "accept" } }]);
  assert.equal(sessionStore.getSessionById("gateway-session-1")?.status, "running");
  assert.equal(approvals.find((approval) => approval.id === approvalOne.id)?.status, "approved");
  assert.equal(approvals.find((approval) => approval.id === approvalTwo.id)?.status, "pending");
  assert.equal(approvals.find((approval) => approval.id === approvalThree.id)?.status, "pending");
});

test("自动授权不会把运行中的会话卡成等待授权", async () => {
  let serverRequestListener: (message: { id: string | number; method: string; params?: Record<string, unknown> }) => void = () => {};
  const sessionStore = new SessionStore([
    {
      ...createRunningSession(),
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
      workspacePath: "/data/remote_vibecoding_app",
      status: "running",
    },
  ]);
  const approvalStore = new ApprovalStore([], [
    {
      id: "rule-1",
      workspacePath: "/data/remote_vibecoding_app",
      requestMethod: "execCommandApproval",
      commandPreview: "npm test",
      createdAt: "2026-05-25T00:00:00.000Z",
    },
  ]);
  const respondedPayloads: Array<{ requestId: string | number; result: Record<string, unknown> }> = [];
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    approvalStore,
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (_listener: (message: ServerMessage) => void) => {},
      onServerRequest: (listener: typeof serverRequestListener) => {
        serverRequestListener = listener;
      },
      respond: async (requestId: string | number, result: Record<string, unknown>) => {
        respondedPayloads.push({ requestId, result });
      },
    } as never,
  );

  await serverRequestListener({
    id: 7,
    method: "execCommandApproval",
    params: {
      threadId: "gateway-session-1",
      turnId: "turn-123",
      itemId: "approval-item-1",
      command: "npm test",
      reason: "测试自动授权",
    },
  });

  const approvals = manager.listApprovals("gateway-session-1");
  assert.deepEqual(respondedPayloads, [{ requestId: 7, result: { decision: "accept" } }]);
  assert.equal(sessionStore.getSessionById("gateway-session-1")?.status, "running");
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.status, "approved");
  assert.equal(approvals[0]?.autoApproved, true);
});

test("子 Agent 会继承父 Agent 已批准的同类补丁授权", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  let serverRequestListener: (message: { id: string | number; method: string; params?: Record<string, unknown> }) => void = () => {};
  const respondedPayloads: Array<{ requestId: string | number; result: Record<string, unknown> }> = [];
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (listener: typeof notificationListener) => {
        notificationListener = listener;
      },
      onServerRequest: (listener: typeof serverRequestListener) => {
        serverRequestListener = listener;
      },
      request: async () => ({ thread: { id: "provider-thread-parent-inheritance" } }),
      startTurn: async () => "turn-parent-inheritance",
      respond: async (requestId: string | number, result: Record<string, unknown>) => {
        respondedPayloads.push({ requestId, result });
      },
    } as never,
  );

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "父子协作",
  });
  serverRequestListener({
    id: 76,
    method: "applyPatchApproval",
    params: {
      threadId: "provider-thread-parent-inheritance",
      turnId: "turn-parent-inheritance",
      itemId: "parent-patch-item",
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const parentApproval = manager.listApprovals(session.id)[0];
  await manager.resolveApproval(session.id, parentApproval!.id, "approved");

  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-parent-inheritance",
      turnId: "turn-parent-inheritance",
      item: {
        type: "subAgentActivity",
        id: "call-child-inheritance-started",
        kind: "started",
        agentThreadId: "child-thread-inheritance",
        agentPath: "/root/inherited_patch_worker",
      },
    },
  });
  serverRequestListener({
    id: 77,
    method: "item/fileChange/requestApproval",
    params: {
      threadId: "child-thread-inheritance",
      turnId: "child-turn-inheritance",
      itemId: "child-patch-item",
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(respondedPayloads, [
    { requestId: 76, result: { decision: "accept" } },
    { requestId: 77, result: { decision: "accept" } },
  ]);
  const childApproval = manager.listApprovals(session.id).find(
    (approval) => approval.backendRequestId === 77,
  );
  assert.equal(childApproval?.threadId, "child-thread-inheritance");
  assert.equal(childApproval?.status, "approved");
  assert.equal(childApproval?.autoApproved, true);
});

test("子 Agent 会继承父 Agent 已批准的同类型命令授权", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  let serverRequestListener: (message: { id: string | number; method: string; params?: Record<string, unknown> }) => void = () => {};
  const respondedPayloads: Array<{ requestId: string | number; result: Record<string, unknown> }> = [];
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (listener: typeof notificationListener) => {
        notificationListener = listener;
      },
      onServerRequest: (listener: typeof serverRequestListener) => {
        serverRequestListener = listener;
      },
      request: async () => ({ thread: { id: "provider-thread-command-inheritance" } }),
      startTurn: async () => "turn-command-inheritance",
      respond: async (requestId: string | number, result: Record<string, unknown>) => {
        respondedPayloads.push({ requestId, result });
      },
    } as never,
  );

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "父子执行测试",
  });
  serverRequestListener({
    id: 78,
    method: "execCommandApproval",
    params: {
      threadId: "provider-thread-command-inheritance",
      turnId: "turn-command-inheritance",
      itemId: "parent-command-item",
      command: "npm test",
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const parentApproval = manager.listApprovals(session.id)[0];
  await manager.resolveApproval(session.id, parentApproval!.id, "approved");
  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-command-inheritance",
      turnId: "turn-command-inheritance",
      item: {
        type: "subAgentActivity",
        id: "call-command-child-started",
        kind: "started",
        agentThreadId: "child-thread-command-inheritance",
        agentPath: "/root/inherited_command_worker",
      },
    },
  });

  serverRequestListener({
    id: 79,
    method: "item/commandExecution/requestApproval",
    params: {
      threadId: "child-thread-command-inheritance",
      turnId: "child-turn-command-inheritance",
      itemId: "child-same-command-item",
      command: "npm test",
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  serverRequestListener({
    id: 80,
    method: "execCommandApproval",
    params: {
      threadId: "child-thread-command-inheritance",
      turnId: "child-turn-command-inheritance",
      itemId: "child-new-command-item",
      command: "npm run build",
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  serverRequestListener({
    id: 81,
    method: "execCommandApproval",
    params: {
      threadId: "child-thread-command-inheritance",
      turnId: "child-turn-command-inheritance",
      itemId: "child-missing-command-item",
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  serverRequestListener({
    id: 82,
    method: "applyPatchApproval",
    params: {
      threadId: "child-thread-command-inheritance",
      turnId: "child-turn-command-inheritance",
      itemId: "child-cross-family-patch-item",
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(respondedPayloads, [
    { requestId: 78, result: { decision: "accept" } },
    { requestId: 79, result: { decision: "accept" } },
    { requestId: 80, result: { decision: "accept" } },
    { requestId: 81, result: { decision: "accept" } },
  ]);
  const newCommandApproval = manager.listApprovals(session.id).find(
    (approval) => approval.backendRequestId === 80,
  );
  assert.equal(newCommandApproval?.command, "npm run build");
  assert.equal(newCommandApproval?.status, "approved");
  assert.equal(newCommandApproval?.autoApproved, true);
  const missingCommandApproval = manager.listApprovals(session.id).find(
    (approval) => approval.backendRequestId === 81,
  );
  assert.equal(missingCommandApproval?.status, "approved");
  assert.equal(missingCommandApproval?.autoApproved, true);
  const crossFamilyApproval = manager.listApprovals(session.id).find(
    (approval) => approval.backendRequestId === 82,
  );
  assert.equal(crossFamilyApproval?.requestMethod, "applyPatchApproval");
  assert.equal(crossFamilyApproval?.status, "pending");
  assert.equal(crossFamilyApproval?.autoApproved, false);
});

test("子 Agent 生命周期会把写入授权路由到主会话", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  let serverRequestListener: (message: { id: string | number; method: string; params?: Record<string, unknown> }) => void = () => {};
  const approvalStore = new ApprovalStore([], [
    {
      id: "rule-child-patch",
      workspacePath: "/data/project",
      requestMethod: "applyPatchApproval",
      createdAt: "2026-07-30T00:00:00.000Z",
    },
  ]);
  const respondedPayloads: Array<{ requestId: string | number; result: Record<string, unknown> }> = [];
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    approvalStore,
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (listener: typeof notificationListener) => {
        notificationListener = listener;
      },
      onServerRequest: (listener: typeof serverRequestListener) => {
        serverRequestListener = listener;
      },
      request: async () => ({ thread: { id: "provider-thread-child-approval" } }),
      startTurn: async () => "turn-child-approval",
      respond: async (requestId: string | number, result: Record<string, unknown>) => {
        respondedPayloads.push({ requestId, result });
      },
    } as never,
  );

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "并行修改",
  });
  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-child-approval",
      turnId: "turn-child-approval",
      item: {
        type: "subAgentActivity",
        id: "call-child-started",
        kind: "started",
        agentThreadId: "child-thread-patch",
        agentPath: "/root/patch_worker",
      },
    },
  });

  serverRequestListener({
    id: 71,
    method: "applyPatchApproval",
    params: {
      threadId: "child-thread-patch",
      turnId: "child-turn-patch",
      itemId: "child-patch-item",
      reason: "需要写入代码",
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(respondedPayloads, [{ requestId: 71, result: { decision: "accept" } }]);
  const approval = manager.listApprovals(session.id)[0];
  assert.equal(approval?.sessionId, session.id);
  assert.equal(approval?.threadId, "child-thread-patch");
  assert.equal(approval?.status, "approved");
});

test("结构化子 Agent 列表会把手动授权结果回送原子线程请求", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  let serverRequestListener: (message: { id: string | number; method: string; params?: Record<string, unknown> }) => void = () => {};
  const respondedPayloads: Array<{ requestId: string | number; result: Record<string, unknown> }> = [];
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (listener: typeof notificationListener) => {
        notificationListener = listener;
      },
      onServerRequest: (listener: typeof serverRequestListener) => {
        serverRequestListener = listener;
      },
      request: async () => ({ thread: { id: "provider-thread-child-manual" } }),
      startTurn: async () => "turn-child-manual",
      respond: async (requestId: string | number, result: Record<string, unknown>) => {
        respondedPayloads.push({ requestId, result });
      },
    } as never,
  );

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "并行测试",
  });
  notificationListener({
    method: "subagents/updated",
    params: {
      threadId: "provider-thread-child-manual",
      turnId: "turn-child-manual",
      agents: [{
        id: "agent-child-manual",
        name: "测试 Agent",
        status: "running",
        agentThreadId: "child-thread-manual",
      }],
    },
  });
  serverRequestListener({
    id: 72,
    method: "execCommandApproval",
    params: {
      threadId: "child-thread-manual",
      turnId: "child-turn-manual",
      itemId: "child-command-item",
      command: "npm test",
      reason: "需要执行测试",
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  const approval = manager.listApprovals(session.id)[0];
  assert.equal(approval?.threadId, "child-thread-manual");
  assert.equal(approval?.status, "pending");
  assert.equal(manager.getSessionById(session.id)?.status, "waiting-approval");

  await manager.resolveApproval(session.id, approval!.id, "approved");
  assert.deepEqual(respondedPayloads, [{ requestId: 72, result: { decision: "accept" } }]);
  assert.equal(manager.getSessionById(session.id)?.status, "running");
});

test("子 Agent 输入请求会归入主会话并把回答回送原请求", async () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  let serverRequestListener: (message: { id: string | number; method: string; params?: Record<string, unknown> }) => void = () => {};
  const respondedPayloads: Array<{ requestId: string | number; result: Record<string, unknown> }> = [];
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (listener: typeof notificationListener) => {
        notificationListener = listener;
      },
      onServerRequest: (listener: typeof serverRequestListener) => {
        serverRequestListener = listener;
      },
      request: async () => ({ thread: { id: "provider-thread-child-input" } }),
      startTurn: async () => "turn-child-input",
      respond: async (requestId: string | number, result: Record<string, unknown>) => {
        respondedPayloads.push({ requestId, result });
      },
    } as never,
  );

  const session = await manager.startSession({
    workspacePath: "/data/project",
    prompt: "并行确认",
  });
  notificationListener({
    method: "item/completed",
    params: {
      threadId: "provider-thread-child-input",
      turnId: "turn-child-input",
      item: {
        type: "subAgentActivity",
        id: "call-child-input-started",
        kind: "started",
        agentThreadId: "child-thread-input",
        agentPath: "/root/input_worker",
      },
    },
  });
  serverRequestListener({
    id: 75,
    method: "item/tool/requestUserInput",
    params: {
      threadId: "child-thread-input",
      turnId: "child-turn-input",
      itemId: "child-input-item",
      questions: [{
        id: "release_mode",
        header: "发布方式",
        question: "选择发布方式",
        options: [{ label: "仅提交", description: "不发布" }],
      }],
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  const request = manager.listInputRequests(session.id)[0];
  assert.equal(request?.threadId, "child-thread-input");
  assert.equal(request?.status, "pending");
  assert.equal(manager.getSessionById(session.id)?.status, "waiting-approval");

  await manager.resolveInputRequest(session.id, request!.id, {
    release_mode: ["仅提交"],
  });
  assert.deepEqual(respondedPayloads, [{
    requestId: 75,
    result: {
      answers: {
        release_mode: { answers: ["仅提交"] },
      },
    },
  }]);
  assert.equal(manager.getSessionById(session.id)?.activeTurnId, "turn-child-input");
  assert.equal(manager.listInputRequests(session.id)[0]?.status, "sending");
  notificationListener({ method: "serverRequest/resolved", params: { threadId: "child-thread-input", requestId: 75 } });
  assert.equal(manager.listInputRequests(session.id)[0]?.status, "submitted");
  assert.equal(manager.getSessionById(session.id)?.status, "running");
});

test("未知子线程授权和输入请求会立即解除底层等待", async () => {
  let serverRequestListener: (message: { id: string | number; method: string; params?: Record<string, unknown> }) => void = () => {};
  const respondedPayloads: Array<{ requestId: string | number; result: Record<string, unknown> }> = [];
  new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (_listener: (message: ServerMessage) => void) => {},
      onServerRequest: (listener: typeof serverRequestListener) => {
        serverRequestListener = listener;
      },
      respond: async (requestId: string | number, result: Record<string, unknown>) => {
        respondedPayloads.push({ requestId, result });
      },
    } as never,
  );

  serverRequestListener({
    id: 73,
    method: "applyPatchApproval",
    params: {
      threadId: "unknown-child-thread",
      turnId: "unknown-child-turn",
      itemId: "unknown-child-patch",
    },
  });
  serverRequestListener({
    id: 74,
    method: "item/tool/requestUserInput",
    params: {
      threadId: "unknown-child-thread",
      turnId: "unknown-child-turn",
      itemId: "unknown-child-input",
      questions: [],
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(respondedPayloads, [
    { requestId: 73, result: { decision: "decline" } },
    { requestId: 74, result: { answers: {} } },
  ]);
});

test("运行中的会话仍可处理遗留 pending 授权", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      status: "running",
    }),
  ]);
  const approvalStore = new ApprovalStore([
    {
      id: "approval-1",
      sessionId: "gateway-session-1",
      backendRequestId: 1,
      status: "pending",
      summary: "需要授权",
      reason: "测试",
      source: "event",
      createdAt: "2026-05-25T00:00:00.000Z",
    },
  ]);
  const respondedPayloads: Array<{ requestId: string | number; result: Record<string, unknown> }> = [];
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    approvalStore,
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (_listener: (message: ServerMessage) => void) => {},
      onServerRequest: (_listener: (message: unknown) => void) => {},
      respond: async (requestId: string | number, result: Record<string, unknown>) => {
        respondedPayloads.push({ requestId, result });
      },
    } as never,
  );

  const resolvedApproval = await manager.resolveApproval("gateway-session-1", "approval-1", "approved");

  assert.equal(resolvedApproval?.status, "approved");
  assert.deepEqual(respondedPayloads, [{ requestId: 1, result: { decision: "accept" } }]);
  assert.equal(sessionStore.getSessionById("gateway-session-1")?.status, "running");
});

test("底层 active 状态会把等待授权会话恢复为运行中", () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const sessionStore = new SessionStore([
    {
      ...createRunningSession(),
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
      status: "waiting-approval",
    },
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (listener: typeof notificationListener) => {
        notificationListener = listener;
      },
      onServerRequest: (_listener: (message: unknown) => void) => {},
    } as never,
  );

  notificationListener({
    method: "thread/status/changed",
    params: {
      threadId: "gateway-session-1",
      status: { type: "active" },
    },
  });

  assert.equal(
    manager.getSessionById("gateway-session-1")?.status,
    "waiting-approval",
  );

  notificationListener({
    method: "thread/status/changed",
    params: {
      threadId: "provider-thread-1",
      status: { type: "active" },
    },
  });

  assert.equal(manager.getSessionById("gateway-session-1")?.status, "running");
});

test("底层迟到 active 不会重新激活已完成会话", () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const finishedAt = "2026-08-30T20:33:29.893Z";
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
      activeTurnId: undefined,
      finishedAt,
      lastTurnFinishedAt: finishedAt,
      lastUpdatedAt: finishedAt,
    }),
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (listener: typeof notificationListener) => {
        notificationListener = listener;
      },
      onServerRequest: (_listener: (message: unknown) => void) => {},
    } as never,
  );
  manager.onSessionEvent((event) => emittedEvents.push(event));

  notificationListener({
    method: "thread/status/changed",
    params: {
      threadId: "provider-thread-1",
      status: { type: "active" },
    },
  });

  const session = manager.getSessionById("gateway-session-1");
  assert.equal(session?.status, "completed");
  assert.equal(session?.activeTurnId, undefined);
  assert.equal(session?.finishedAt, finishedAt);
  assert.equal(session?.lastUpdatedAt, finishedAt);
  assert.equal(emittedEvents.length, 0);
});

test("底层 idle 状态会把运行中 Codex 会话收尾且后续用量事件不会重新激活", () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const sessionStore = new SessionStore([
    {
      ...createRunningSession(),
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
      activeTurnId: "turn-1",
      status: "running",
    },
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (listener: typeof notificationListener) => {
        notificationListener = listener;
      },
      onServerRequest: (_listener: (message: unknown) => void) => {},
    } as never,
  );

  notificationListener({
    method: "thread/status/changed",
    params: {
      threadId: "provider-thread-1",
      status: { type: "idle" },
    },
  });
  notificationListener({
    method: "thread/tokenUsage/updated",
    params: {
      threadId: "provider-thread-1",
      turnId: "turn-1",
      tokenUsage: {
        total: { totalTokens: 1 },
      },
    },
  });

  const session = manager.getSessionById("gateway-session-1");
  assert.equal(session?.status, "completed");
  assert.equal(session?.activeTurnId, undefined);
  assert.ok(session?.finishedAt);
  assert.ok(session?.lastTurnFinishedAt);
});

test("同一轮同时收到 idle 与 turn/completed 时只发一次完成事件", () => {
  let notificationListener: (message: { method: string; params?: Record<string, unknown> }) => void = () => {};
  const emittedEvents: ServerMessage[] = [];
  const sessionStore = new SessionStore([
    {
      ...createRunningSession(),
      id: "gateway-session-1",
      providerSessionId: "provider-thread-1",
      activeTurnId: "turn-1",
      status: "running",
    },
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (listener: typeof notificationListener) => {
        notificationListener = listener;
      },
      onServerRequest: (_listener: (message: unknown) => void) => {},
    } as never,
  );
  manager.onSessionEvent((event) => {
    emittedEvents.push(event);
  });

  notificationListener({
    method: "thread/status/changed",
    params: {
      threadId: "provider-thread-1",
      turnId: "turn-1",
      status: { type: "idle" },
    },
  });
  notificationListener({
    method: "turn/completed",
    params: {
      threadId: "provider-thread-1",
      turnId: "turn-1",
      turn: { status: "completed" },
    },
  });

  assert.equal(
    emittedEvents.filter((event) => event.type === "session-finished").length,
    1,
  );
});

test("列出授权时会清理终态会话里的过期待处理项", () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      status: "completed",
    }),
  ]);
  const approvalStore = new ApprovalStore([
    {
      id: "approval-1",
      sessionId: "gateway-session-1",
      backendRequestId: 0,
      status: "pending",
      summary: "需要授权",
      reason: "测试",
      source: "event",
      createdAt: "2026-05-25T00:00:00.000Z",
    },
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    approvalStore,
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (_listener: (message: ServerMessage) => void) => {},
      onServerRequest: (_listener: (message: unknown) => void) => {},
      respond: async () => {},
    } as never,
  );

  const approvals = manager.listApprovals("gateway-session-1");

  assert.equal(approvals[0]?.status, "rejected");
  assert.equal(approvals[0]?.decisionNote, "stale-session-not-waiting");
});

test("浏览器人工接管审批仅在活跃 waiting_user 时豁免，僵尸与重启残留自动结算清理", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      status: "completed",
      computerUseSessionId: "cu-session-1",
      computerUse: {
        sessionId: "cu-session-1",
        status: "waiting_user",
        control: "none",
        expiresAt: "2099-01-01T00:00:00.000Z",
        sensitiveInput: false,
      },
    }),
  ]);
  const approvalStore = new ApprovalStore([
    {
      id: "approval-cu-1",
      sessionId: "gateway-session-1",
      itemId: "cu-session-1",
      requestMethod: "computer-use-human-input",
      sourceEventType: "computer-use-human-input",
      status: "pending",
      summary: "浏览器任务需要人工接管",
      reason: "需要登录",
      source: "event",
      createdAt: "2026-05-25T00:00:00.000Z",
    },
    {
      id: "approval-cu-zombie",
      sessionId: "gateway-session-1",
      itemId: "cu-session-dead",
      requestMethod: "computer-use-human-input",
      sourceEventType: "computer-use-human-input",
      status: "pending",
      summary: "浏览器任务需要人工接管",
      reason: "需要登录",
      source: "event",
      createdAt: "2026-05-25T00:00:00.000Z",
    },
    {
      id: "approval-stale-1",
      sessionId: "gateway-session-1",
      backendRequestId: 0,
      status: "pending",
      summary: "旧工具授权",
      reason: "测试",
      source: "event",
      createdAt: "2026-05-25T00:00:00.000Z",
    },
  ]);
  let waitingAlive = true;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    approvalStore,
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (_listener: (message: ServerMessage) => void) => {},
      onServerRequest: (_listener: (message: unknown) => void) => {},
      respond: async () => {},
    } as never,
  );
  manager.setComputerUseApprovalWaitingCheck(
    (gatewaySessionId, computerSessionId) =>
      waitingAlive && gatewaySessionId === "gateway-session-1" && computerSessionId === "cu-session-1",
  );

  // 1) 活跃且处于 waiting_user 的审批保留 pending；对应任务已不存在的僵尸审批立即清理
  const firstRead = manager.listApprovals("gateway-session-1");
  assert.equal(firstRead.find((item) => item.id === "approval-cu-1")?.status, "pending");
  assert.equal(firstRead.find((item) => item.id === "approval-cu-zombie")?.status, "rejected");
  assert.equal(firstRead.find((item) => item.id === "approval-cu-zombie")?.decisionNote, "stale-session-not-waiting");
  assert.equal(firstRead.find((item) => item.id === "approval-stale-1")?.status, "rejected");

  // 2) 当浏览器任务销毁/离开 waiting_user，或宿主会话恢复为活跃态时，再次 listApprovals 也必须清扫僵尸审批
  waitingAlive = false;
  sessionStore.updateSession("gateway-session-1", (current) => ({ ...current, status: "running" }));
  const secondRead = manager.listApprovals("gateway-session-1");
  assert.equal(secondRead.find((item) => item.id === "approval-cu-1")?.status, "rejected");
  assert.equal(secondRead.find((item) => item.id === "approval-cu-1")?.decisionNote, "stale-session-not-waiting");

  // 3) Gateway 重启 restorePersistedSessions() 立即清理磁盘残留的待接管审批
  const restartSessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-restart-1",
      status: "completed",
      provider: "claude-code",
    }),
  ]);
  const restartApprovalStore = new ApprovalStore([
    {
      id: "approval-restart-cu",
      sessionId: "gateway-restart-1",
      itemId: "cu-session-lost",
      requestMethod: "computer-use-human-input",
      sourceEventType: "computer-use-human-input",
      status: "pending",
      summary: "浏览器任务需要人工接管",
      reason: "需要登录",
      source: "event",
      createdAt: "2026-05-25T00:00:00.000Z",
    },
  ]);
  const restartManager = new CodexSessionManager(
    loadGatewayConfig({}),
    restartSessionStore,
    restartApprovalStore,
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      onNotification: (_listener: (message: ServerMessage) => void) => {},
      onServerRequest: (_listener: (message: unknown) => void) => {},
      respond: async () => {},
    } as never,
  );
  await restartManager.restorePersistedSessions();
  assert.equal(restartApprovalStore.getApprovalById("approval-restart-cu")?.status, "rejected");
  assert.equal(restartApprovalStore.getApprovalById("approval-restart-cu")?.decisionNote, "stale-session-not-waiting");
});

test("会话不在等待输入状态时拒绝提交输入回答", async () => {
  const sessionStore = new SessionStore([
    createCompletedCodexSession({
      id: "gateway-session-1",
      status: "completed",
    }),
  ]);
  const inputRequestStore = new InputRequestStore([
    {
      id: "input-1",
      sessionId: "gateway-session-1",
      threadId: "provider-thread-1",
      turnId: "turn-1",
      itemId: "item-1",
      backendRequestId: 1,
      status: "pending",
      summary: "需要选择",
      questions: [{id: "q1", question: "平台", header: "", isOther: true, isSecret: false, options: []}],
      createdAt: "2026-05-25T00:00:00.000Z",
    },
  ]);
  let responded = false;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    respond: async () => {
      responded = true;
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    inputRequestStore,
    new SessionHistoryStore(),
    appServerClient as never,
  );

  await assert.rejects(
    () => manager.resolveInputRequest("gateway-session-1", "input-1", { q1: ["电脑"] }),
    (error) =>
      error instanceof Error && "code" in error &&
      error.code === "input_request_turn_changed",
  );
  assert.equal(responded, false);
});

function createClaudeApprovalHarness() {
  let listener!: (event: ClaudeRuntimeEvent) => void;
  let available = true;
  const sessions = new SessionStore([createCompletedCodexSession({
    id: "claude-approval-session", provider: "claude-code", providerSessionId: "claude-thread",
    workspacePath: "/tmp", status: "running", activeTurnId: "claude-turn", finishedAt: undefined,
  })]);
  const approvals = new ApprovalStore();
  const inputs = new InputRequestStore();
  const calls: unknown[][] = [];
  const events: ServerMessage[] = [];
  const manager = new CodexSessionManager(loadGatewayConfig({}), sessions, approvals, inputs,
    new SessionHistoryStore(), createMinimalAppServerClient() as never, {
      onEvent(next: typeof listener) { listener = next; },
      resolvePermission(...args: unknown[]) {
        // 授权落库前必须让 Runtime 校验请求；记忆权限也不能先生成 Gateway 规则。
        assert.equal(approvals.listApprovalsBySession("claude-approval-session")
          .find((approval) => approval.backendRequestId === args[0])?.status, "pending");
        calls.push(args);
        return available;
      },
    } as never);
  manager.onSessionEvent((event) => events.push(event));
  const request = (id: string, command = "ls /tmp", rawEvent: Record<string, unknown> = {}) => {
    listener({ type: "approval-requested", sessionId: "claude-approval-session", providerSessionId: "claude-thread",
      turnId: "claude-turn", backendRequestId: id, toolName: "Bash", summary: "需要授权", reason: "请确认执行", command, rawEvent });
    return approvals.listApprovalsBySession("claude-approval-session").find((approval) => approval.backendRequestId === id)!;
  };
  const close = (id: string) => listener({ type: "approval-closed", sessionId: "claude-approval-session",
    providerSessionId: "claude-thread", backendRequestId: id });
  const ask = () => listener({ type: "input-requested", sessionId: "claude-approval-session", providerSessionId: "claude-thread",
    turnId: "claude-turn", backendRequestId: "question", toolUseId: "question-tool", questions: [
      { id: "q", question: "选择？", header: "选择", isOther: true, isSecret: false, options: [] },
    ] });
  return { manager, approvals, sessions, inputs, calls, events, request, close, ask,
    emit: (event: ClaudeRuntimeEvent) => listener(event), setAvailable: (value: boolean) => { available = value; } };
}

test("Claude Code SDK 人工审批不复用会话批准、命令片段或旧工作区规则", async () => {
  const h = createClaudeApprovalHarness();
  const first = h.request("first", "ls /tmp && pwd");
  await h.manager.resolveApproval(first.sessionId, first.id, "approved");
  const same = h.request("same", "ls /tmp && pwd");
  const segment = h.request("segment");
  h.approvals.createRule({ workspacePath: "/tmp", requestMethod: "claude/tool/Bash" });
  const ruled = h.request("ruled", "rm /tmp/example");
  for (const approval of [same, segment, ruled]) {
    assert.equal(approval.status, "pending");
    assert.equal(approval.autoApproved, false);
  }
  assert.deepEqual(h.calls, [["first", "approved", false]]);
  assert.equal(h.events.filter((event) => event.type === "approval-requested").length, 4);
  assert.equal(h.sessions.getSessionById(first.sessionId)?.status, "waiting-approval");
});

test("Claude Code 不支持的记住操作保留待授权请求", async () => {
  const h = createClaudeApprovalHarness();
  const approval = h.request("once-only", "pwd", { allowedDecisions: ["approved", "rejected"] });
  assert.deepEqual(approval.permissionMetadata, {
    allowedDecisions: ["approved", "rejected"],
  });
  await assert.rejects(h.manager.resolveApproval(approval.sessionId, approval.id, "always"), /不支持所选操作/);
  assert.equal(h.approvals.getApprovalById(approval.id)?.status, "pending");
  assert.equal(h.calls.length, 0);
  await h.manager.resolveApproval(approval.sessionId, approval.id, "approved");
  assert.deepEqual(h.calls, [["once-only", "approved", false]]);
});

test("Claude Code 审批关联原工具 ID，回调仍使用独立请求 ID", async () => {
  const h = createClaudeApprovalHarness();
  const approval = h.request("request-uuid", "pwd", { toolUseId: "tool-original" });
  assert.equal(approval.itemId, "tool-original");
  assert.equal(approval.backendRequestId, "request-uuid");
  await h.manager.resolveApproval(approval.sessionId, approval.id, "approved");
  assert.deepEqual(h.calls, [["request-uuid", "approved", false]]);
  assert.equal(h.request("legacy").itemId, "legacy");
});

test("Claude Code 总是批准仅传 SDK remember，不创建 Gateway 工作区规则", async () => {
  const h = createClaudeApprovalHarness();
  const approval = h.request("remember");
  const resolved = await h.manager.resolveApproval(approval.sessionId, approval.id, "always");
  assert.equal(resolved?.status, "approved");
  assert.notEqual(resolved?.decisionNote, "always-approved-for-workspace");
  assert.deepEqual(h.calls, [["remember", "approved", true]]);
  assert.equal(h.approvals.listRules().length, 0);
  assert.equal(h.sessions.getSessionById(approval.sessionId)?.status, "running");
});

for (const decision of ["approved", "always", "rejected"] as const) {
  test(`Claude Code 已过期请求不能持久化为批准或创建规则：${decision}`, async () => {
    const h = createClaudeApprovalHarness();
    const approval = h.request("expired");
    h.setAvailable(false);
    await assert.rejects(h.manager.resolveApproval(approval.sessionId, approval.id, decision), /授权请求已失效/);
    assert.equal(h.approvals.getApprovalById(approval.id)?.status, "rejected");
    assert.match(h.approvals.getApprovalById(approval.id)?.decisionNote ?? "", /过期或取消/);
    assert.equal(h.approvals.listRules().length, 0);
    assert.equal(h.sessions.getSessionById(approval.sessionId)?.status, "running");
    assert.equal(await h.manager.resolveApproval(approval.sessionId, approval.id, "always"), undefined);
    assert.equal(h.calls.length, 1);
  });
}

test("Claude Code 关闭审批保留其他待授权卡和待答输入，重复关闭不覆盖已批准", async () => {
  const h = createClaudeApprovalHarness();
  const first = h.request("first");
  const second = h.request("second");
  h.close("first");
  assert.equal(h.approvals.getApprovalById(first.id)?.status, "rejected");
  assert.equal(h.approvals.getApprovalById(second.id)?.status, "pending");
  assert.equal(h.sessions.getSessionById(first.sessionId)?.status, "waiting-approval");
  h.ask();
  await h.manager.resolveApproval(second.sessionId, second.id, "approved");
  h.close("second");
  assert.equal(h.approvals.getApprovalById(second.id)?.status, "approved");
  assert.equal(h.sessions.getSessionById(first.sessionId)?.status, "waiting-approval");
  h.emit({ type: "input-closed", sessionId: first.sessionId, providerSessionId: "claude-thread", backendRequestId: "question" });
  assert.equal(h.sessions.getSessionById(first.sessionId)?.status, "running");
  const third = h.request("third");
  h.close("third");
  assert.equal(h.approvals.getApprovalById(third.id)?.status, "rejected");
  assert.equal(h.sessions.getSessionById(first.sessionId)?.status, "running");
});

test("Claude Code 关闭审批等待输入完成，且迟到关闭不能复活结束会话", () => {
  const h = createClaudeApprovalHarness();
  const approval = h.request("input-wait");
  h.ask();
  h.close("input-wait");
  assert.equal(h.sessions.getSessionById(approval.sessionId)?.status, "waiting-approval");
  h.emit({ type: "input-closed", sessionId: approval.sessionId, providerSessionId: "claude-thread", backendRequestId: "question" });
  assert.equal(h.sessions.getSessionById(approval.sessionId)?.status, "running");
  h.request("terminal");
  h.sessions.updateSession(approval.sessionId, (session) => ({ ...session, status: "completed", activeTurnId: undefined }));
  h.close("terminal");
  h.close("unknown");
  assert.equal(h.sessions.getSessionById(approval.sessionId)?.status, "completed");
});

test("Claude Code 拒绝单个工具不提前结束 SDK 轮次", async () => {
  const h = createClaudeApprovalHarness();
  const first = h.request("first");
  const second = h.request("second");
  await h.manager.resolveApproval(first.sessionId, first.id, "rejected");
  assert.equal(h.sessions.getSessionById(first.sessionId)?.status, "waiting-approval");
  await h.manager.resolveApproval(second.sessionId, second.id, "rejected");
  assert.equal(h.sessions.getSessionById(first.sessionId)?.status, "running");
  assert.equal(h.sessions.getSessionById(first.sessionId)?.finishedAt, undefined);
  assert.deepEqual(h.calls, [["first", "rejected", false], ["second", "rejected", false]]);
  assert.equal(h.events.some((event) => event.type === "session-finished"), false);
});

test("Claude Code provider 未启用时新建会话不会卡在 starting", async () => {
  const config = loadGatewayConfig({
    GATEWAY_ENABLE_CLAUDE_CODE: "false",
    GATEWAY_ALLOWED_PATHS: process.cwd(),
  });
  const sessionStore = new SessionStore([]);
  const manager = new CodexSessionManager(
    config,
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
    new ClaudeCodeRuntimeClient(config),
  );

  await assert.rejects(
    () =>
      manager.startSession({
        workspacePath: process.cwd(),
        prompt: "测试 Claude provider 未开启",
        provider: "claude-code",
      }),
    /Claude Code provider 未启用/,
  );

  const [session] = sessionStore.listSessions();
  assert.equal(session?.provider, "claude-code");
  assert.equal(session?.status, "failed");
  assert.equal(session?.canResume, true);
  assert.equal(session?.resumeStatus, "resumable");
  assert.equal(session?.activeTurnId, undefined);
});

test("网关重启后会把遗留 Claude Code 运行态修正为可继续失败态", async () => {
  const stuckSession: RemoteSession = {
    id: "claude-stuck-1",
    provider: "claude-code",
    title: "卡住的 Claude 会话",
    workspacePath: "/data/remote_vibecoding_app",
    status: "starting",
    canResume: true,
    resumeStatus: "resumable",
    command: "claude",
    args: ["agent-sdk", "query"],
    prompt: "测试恢复",
    createdAt: "2026-05-22T03:00:00.000Z",
    lastUpdatedAt: "2026-05-22T03:00:00.000Z",
  };
  const sessionStore = new SessionStore([stuckSession]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
  );

  await manager.restorePersistedSessions();

  const recovered = sessionStore.getSessionById("claude-stuck-1");
  assert.equal(recovered?.status, "failed");
  assert.equal(recovered?.canResume, true);
  assert.equal(recovered?.resumeStatus, "resumable");
  assert.equal(recovered?.activeTurnId, undefined);
});

test("网关重启恢复运行中的 Codex Fast 会话时携带模型和速度", async () => {
  const sessionStore = new SessionStore([
    {
      ...createRunningSession(),
      id: "codex-fast-running",
      provider: "codex",
      providerSessionId: "codex-fast-thread",
      modelOverride: "gpt-5.6-sol",
      serviceTier: "fast",
    },
  ]);
  let capturedResume: Record<string, unknown> | undefined;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    listThreads: async () => [{ id: "codex-fast-thread" }],
    resumeThread: async (_threadId: string, input: Record<string, unknown>) => {
      capturedResume = input;
      return { thread: { id: "codex-fast-thread" } };
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    appServerClient as never,
  );

  await manager.restorePersistedSessions();

  assert.equal(capturedResume?.model, "gpt-5.6-sol");
  assert.equal(capturedResume?.serviceTier, "fast");
  assert.equal(
    sessionStore.getSessionById("codex-fast-running")?.serviceTier,
    "fast",
  );
});

test("网关重启后会恢复 Codex 矛盾运行态且不恢复 thread", async () => {
  const finishedAt = "2026-08-30T20:33:29.893Z";
  const completedSession = createCompletedCodexSession({
    id: "codex-finished-but-running",
    providerSessionId: "codex-finished-thread",
    activeTurnId: undefined,
    finishedAt,
    lastTurnFinishedAt: finishedAt,
    lastUpdatedAt: finishedAt,
  });
  const contradictorySession: RemoteSession = {
    ...completedSession,
    status: "running",
    lastUpdatedAt: "2026-08-30T23:17:19.659Z",
  };
  const sessionStore = new SessionStore([contradictorySession]);
  const historyStore = new SessionHistoryStore();
  historyStore.append(contradictorySession.id, {
    type: "session-status",
    sessionId: contradictorySession.id,
    timestamp: finishedAt,
    payload: {
      sessionId: contradictorySession.id,
      status: "completed",
      session: completedSession,
    },
  });
  historyStore.append(contradictorySession.id, {
    type: "session-status",
    sessionId: contradictorySession.id,
    timestamp: contradictorySession.lastUpdatedAt,
    payload: {
      sessionId: contradictorySession.id,
      status: "running",
      session: contradictorySession,
    },
  });
  let resumeCount = 0;
  const appServerClient = {
    onNotification: (_listener: (message: ServerMessage) => void) => {},
    onServerRequest: (_listener: (message: unknown) => void) => {},
    listThreads: async () => [{ id: "codex-finished-thread" }],
    resumeThread: async () => {
      resumeCount += 1;
      return { thread: { id: "codex-finished-thread" } };
    },
  } as const;
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    historyStore,
    appServerClient as never,
  );

  await manager.restorePersistedSessions();

  const recovered = sessionStore.getSessionById(contradictorySession.id);
  assert.equal(recovered?.status, "completed");
  assert.equal(recovered?.activeTurnId, undefined);
  assert.equal(recovered?.finishedAt, finishedAt);
  assert.equal(resumeCount, 0);
});

test("网关重启后保留 App 内创建的 Claude Code 已完成会话为可继续", async () => {
  const completedSession: RemoteSession = {
    id: "claude-app-session-1",
    provider: "claude-code",
    providerSessionId: "claude-provider-session-1",
    title: "App 内创建的 Claude 会话",
    workspacePath: "/data/remote_vibecoding_app",
    status: "completed",
    canResume: false,
    resumeStatus: "history-only",
    command: "claude",
    args: ["agent-sdk", "query"],
    prompt: "测试继续能力",
    createdAt: "2026-05-22T03:00:00.000Z",
    lastUpdatedAt: "2026-05-22T03:10:00.000Z",
  };
  const importedHistorySession: RemoteSession = {
    ...completedSession,
    id: "claude-imported-session-1",
    providerSessionId: "claude-imported-session-1",
    title: "导入的 Claude 历史",
    args: ["history/import"],
  };
  const sessionStore = new SessionStore([
    completedSession,
    importedHistorySession,
  ]);
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    sessionStore,
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    createMinimalAppServerClient() as never,
  );

  await manager.restorePersistedSessions();

  const restoredAppSession = sessionStore.getSessionById("claude-app-session-1");
  assert.equal(restoredAppSession?.canResume, true);
  assert.equal(restoredAppSession?.resumeStatus, "resumable");

  const restoredImportedSession = sessionStore.getSessionById("claude-imported-session-1");
  assert.equal(restoredImportedSession?.canResume, true);
  assert.equal(restoredImportedSession?.resumeStatus, "resumable");
});

interface FakePiAgentClient {
  client: PiAgentRuntimeClient;
  startCalls: Array<Parameters<PiAgentRuntimeClient["startTurn"]>[0]>;
  interruptCalls: string[];
  emit(event: PiAgentRuntimeEvent): void;
}

function createFakePiAgentClient(): FakePiAgentClient {
  let listener: ((event: PiAgentRuntimeEvent) => void) | undefined;
  const startCalls: Array<Parameters<PiAgentRuntimeClient["startTurn"]>[0]> = [];
  const interruptCalls: string[] = [];
  const fake = {
    onEvent(next: (event: PiAgentRuntimeEvent) => void) {
      listener = next;
      return () => {
        if (listener === next) listener = undefined;
      };
    },
    async startTurn(input: Parameters<PiAgentRuntimeClient["startTurn"]>[0]) {
      startCalls.push(input);
      return {
        providerSessionId: `pi-provider-${startCalls.length}`,
        activeTurnId: `pi-turn-${startCalls.length}`,
      };
    },
    async interruptSession(sessionId: string) {
      interruptCalls.push(sessionId);
      listener?.({
        type: "finished",
        sessionId,
        providerSessionId: "pi-provider-1",
        activeTurnId: "pi-turn-1",
        exitStatus: "cancelled",
      });
    },
    resolvePermission() {
      return true;
    },
  } as unknown as PiAgentRuntimeClient;

  return {
    client: fake,
    startCalls,
    interruptCalls,
    emit: (event) => listener?.(event),
  };
}

function createPiAgentSession(
  status: RemoteSession["status"],
  options: { canResume?: boolean } = {},
): RemoteSession {
  return {
    id: "pi-session-1",
    provider: "pi-agent",
    providerDisplayName: "PI Agent",
    providerSessionId: "pi-provider-1",
    title: "PI 会话",
    latestPrompt: "上一轮任务",
    workspacePath: "/tmp/pi-workspace",
    status,
    activeTurnId: status === "running" ? "pi-turn-1" : undefined,
    canResume: options.canResume ?? false,
    resumeStatus: options.canResume ? "resumable" : "history-only",
    command: "pi",
    args: ["agent-sdk"],
    prompt: "上一轮任务",
    modelProvider: "PI Agent",
    modelOverride: "pi-model",
    modelLabel: "pi-model",
    createdAt: "2026-09-12T00:00:00.000Z",
    lastUpdatedAt: "2026-09-12T00:01:00.000Z",
  };
}

test("PI Agent 缺少绑定拒绝继续且插话不会落入 Codex app-server", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pi-actions-"));
  try {
    const fake = createFakePiAgentClient();
    const { manager, sessionStore, appServerActions, turnCalls } = createAssistantManager(root, {
      piClient: fake.client,
      seedSessions: [createPiAgentSession("completed", { canResume: true })],
    });

    await assert.rejects(
      () => manager.continueSession({
        sessionId: "pi-session-1",
        prompt: "继续",
      }),
      (error: unknown) =>
        error instanceof Error && error.message === "PI Agent 会话配置不可用",
    );

    sessionStore.updateSession("pi-session-1", (session) => ({
      ...session,
      status: "running",
      activeTurnId: "pi-turn-1",
    }));
    await assert.rejects(
      () => manager.steerSession({
        sessionId: "pi-session-1",
        prompt: "插话",
      }),
      (error: unknown) =>
        error instanceof SessionActionUnavailableError
        && error.code === "session_steer_unavailable",
    );

    const steers: unknown[][] = [];
    fake.client.steerSession = async (...args) => { steers.push(args); };
    const attachments: SessionAttachment[] = [{ id: 'a', originalName: 'a.txt', kind: 'file', mimeType: 'text/plain', size: 1,
      relativePath: '.rcodex/attachments/pi-session-1/a.txt', absolutePath: '/synthetic/a.txt' }];
    const workspaceFileRefs = [{ name: 'r', path: 'r.txt', size: 1, modifiedAt: '' }];
    await manager.steerSession({ sessionId: "pi-session-1", prompt: "继续执行", clientUserMessageId: "pi-input-1", deliveryMode: "followUp", attachments, workspaceFileRefs });
    assert.deepEqual(steers, [["pi-session-1", "继续执行", "pi-input-1", "followUp", { attachments, workspaceFileRefs }]]);
    assert.equal(sessionStore.getSessionById("pi-session-1")?.activeTurnId, "pi-turn-1");
    // SDK 确认与结束同一时刻到达，不能把结束状态覆盖回运行中。
    fake.client.steerSession = async () => {
      fake.emit({ type: "finished", sessionId: "pi-session-1", providerSessionId: "pi-provider-1", activeTurnId: "pi-turn-1", exitStatus: "completed", canResume: true });
    };
    await manager.steerSession({ sessionId: "pi-session-1", prompt: "结束边界" });
    assert.equal(sessionStore.getSessionById("pi-session-1")?.status, "completed");
    assert.deepEqual(appServerActions, []);
    assert.deepEqual(turnCalls, []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("PI Agent 绑定续聊、审批过期、终态和重启恢复独立于 Codex", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pi-lifecycle-"));
  try {
    const fake = createFakePiAgentClient();
    let resumable = true;
    fake.client.canResume = async () => resumable;
    const config = { id: "pi-config", type: "pi-agent", enabled: true, defaultModel: "pi-model", models: ["pi-model"] };
    const resolved = { sessionProvider: "pi-agent", displayName: "PI Agent", config };
    const providerResolver = { resolveBound: () => resolved, resolveForExistingSession: () => resolved } as unknown as SessionProviderResolver;
    const { manager, sessionStore, approvalStore, appServerActions, turnCalls, threadMethods } = createAssistantManager(root, {
      piClient: fake.client, providerResolver,
      seedSessions: [{ ...createPiAgentSession("completed", { canResume: true }), providerConfigId: config.id }],
    });
    const workspaceFileRefs = [{ name: 'r', path: 'r.txt', size: 1, modifiedAt: '' }];
    await manager.continueSession({ sessionId: "pi-session-1", prompt: "继续", workspaceFileRefs });
    assert.deepEqual(fake.startCalls[0]?.workspaceFileRefs, workspaceFileRefs);
    assert.equal(fake.startCalls[0]?.providerSessionId, "pi-provider-1");
    assert.equal(fake.startCalls[0]?.providerConfig?.id, config.id);
    fake.emit({ type: "approval-requested", sessionId: "pi-session-1", providerSessionId: "pi-provider-1", backendRequestId: "req", toolName: "bash", command: "echo safe" });
    assert.equal(sessionStore.getSessionById("pi-session-1")?.status, "waiting-approval");
    fake.emit({ type: "approval-expired", sessionId: "pi-session-1", providerSessionId: "pi-provider-1", backendRequestId: "req" });
    assert.equal(sessionStore.getSessionById("pi-session-1")?.status, "running");
    assert.equal(approvalStore.listApprovalsBySession("pi-session-1")[0]?.status, "rejected");
    fake.emit({ type: "finished", sessionId: "pi-session-1", providerSessionId: "pi-provider-1", activeTurnId: "pi-turn-1", exitStatus: "completed", canResume: true });
    assert.equal(sessionStore.getSessionById("pi-session-1")?.activeTurnId, undefined);
    await assert.rejects(manager.continueSession({ sessionId: "pi-session-1", prompt: "继续", skillName: "ignored" }), /暂不支持/);
    sessionStore.updateSession("pi-session-1", s => ({ ...s, status: "running", activeTurnId: "orphan" }));
    fake.emit({ type: "approval-requested", sessionId: "pi-session-1", providerSessionId: "pi-provider-1", backendRequestId: "orphan-approval", toolName: "bash" });
    await manager.restorePersistedSessions();
    assert.ok(approvalStore.listApprovalsBySession("pi-session-1").every(a => a.status !== "pending"));
    assert.equal(sessionStore.getSessionById("pi-session-1")?.status, "failed");
    assert.equal(sessionStore.getSessionById("pi-session-1")?.canResume, true);
    resumable = false;
    await manager.restorePersistedSessions();
    assert.equal(sessionStore.getSessionById("pi-session-1")?.resumeStatus, "history-only");
    await assert.rejects(manager.continueSession({ sessionId: "pi-session-1", prompt: "继续" }), /不可恢复/);
    assert.deepEqual(appServerActions, []); assert.deepEqual(turnCalls, []); assert.deepEqual(threadMethods, []);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("PI 未绑定Provider的旧事件仍仅复用相同完整作用域", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pi-scope-"));
  try {
    const fake = createFakePiAgentClient();
    const { manager, approvalStore } = createAssistantManager(root, { piClient: fake.client,
      seedSessions: [createPiAgentSession("running")], });
    const emit = (id: string, scope?: string) => fake.emit({ type: "approval-requested", sessionId: "pi-session-1",
      providerSessionId: "pi-provider-1", backendRequestId: id, toolName: "bash", command: "same preview", approvalScope: scope });
    emit("first", "a".repeat(64));
    const first = approvalStore.listApprovalsBySession("pi-session-1")[0]!;
    await manager.resolveApproval("pi-session-1", first.id, "always");
    emit("same", "a".repeat(64));
    assert.equal(approvalStore.listApprovalsBySession("pi-session-1").length, 2);
    assert.equal(approvalStore.listApprovalsBySession("pi-session-1")[1]?.autoApproved, true);
    emit("different-parameters", "b".repeat(64));
    emit("legacy");
    assert.equal(approvalStore.listApprovalsBySession("pi-session-1").filter(a => a.status === "pending").length, 2);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("PI 绑定Provider的总是允许复用不同参数，并保留自动审批记录与范围隔离", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pi-rule-"));
  try {
    const fake = createFakePiAgentClient();
    const resolved: unknown[] = [];
    let available = true;
    fake.client.resolvePermission = (id, decision) => { resolved.push([id, decision]); return available; };
    const firstSession = { ...createPiAgentSession("running"), providerConfigId: "pi-config" };
    const { manager, sessionStore, approvalStore } = createAssistantManager(root, { piClient: fake.client,
      seedSessions: [firstSession,
        { ...firstSession, id: "same", providerSessionId: "same-native" },
        { ...firstSession, id: "other-provider", providerConfigId: "another", providerSessionId: "another-native" },
        { ...firstSession, id: "other-project", workspacePath: "/tmp/other", providerSessionId: "other-native" }], });
    const emit = (id: string, sessionId = firstSession.id, toolName = "bash", scope = "a".repeat(64)) => {
      const target = sessionStore.getSessionById(sessionId)!;
      fake.emit({ type: "approval-requested", sessionId, providerSessionId: target.providerSessionId!,
        backendRequestId: id, toolName, command: id === "first" ? "pwd" : "ls -la", approvalScope: scope });
    };
    emit("first");
    await manager.resolveApproval(firstSession.id, approvalStore.listApprovalsBySession(firstSession.id)[0]!.id, "always");
    emit("changed-parameters", firstSession.id, "bash", "b".repeat(64));
    const automatic = approvalStore.listApprovalsBySession(firstSession.id).at(-1)!;
    assert.equal(automatic.status, "approved");
    assert.equal(automatic.autoApproved, true);
    assert.equal(automatic.decisionNote, "auto-approved-for-workspace");
    assert.ok(resolved.some(value => JSON.stringify(value) === JSON.stringify(["changed-parameters", "approved"])));
    emit("same-workspace-provider", "same");
    assert.equal(approvalStore.listApprovalsBySession("same")[0]!.status, "approved");
    emit("other-provider", "other-provider"); emit("other-project", "other-project");
    emit("different-tool", firstSession.id, "read");
    assert.equal(approvalStore.listApprovalsBySession("other-provider")[0]!.status, "pending");
    assert.equal(approvalStore.listApprovalsBySession("other-project")[0]!.status, "pending");
    assert.equal(approvalStore.listApprovalsBySession(firstSession.id).at(-1)!.status, "pending");
    available = false;
    emit("expired", "same");
    const expired = approvalStore.listApprovalsBySession("same").at(-1)!;
    assert.equal(expired.status, "rejected");
    assert.equal(expired.autoApproved, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("PI Agent 中断调用自身运行时", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pi-interrupt-"));
  try {
    const fake = createFakePiAgentClient();
    const { manager, appServerActions } = createAssistantManager(root, {
      piClient: fake.client,
      seedSessions: [createPiAgentSession("running")],
    });

    const interrupted = await manager.interruptSession("pi-session-1");

    assert.deepEqual(fake.interruptCalls, ["pi-session-1"]);
    assert.deepEqual(appServerActions, []);
    assert.equal(interrupted?.status, "cancelled");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("PI Agent 重建不先尝试 Codex 原生分叉", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pi-rebuild-"));
  try {
    const fake = createFakePiAgentClient();
    const { manager, threadMethods } = createAssistantManager(root, {
      piClient: fake.client,
      seedSessions: [createPiAgentSession("completed")],
    });

    const rebuilt = await manager.forkSession({
      sessionId: "pi-session-1",
      prompt: "换个模型重建",
      runtimeConfig: { model: "pi-model-2" },
    });

    assert.equal(rebuilt?.provider, "pi-agent");
    assert.equal(rebuilt?.forkedFromSessionId, "pi-session-1");
    assert.equal(fake.startCalls.length, 1);
    assert.equal(fake.startCalls[0]?.model, "pi-model-2");
    assert.deepEqual(threadMethods, []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Pi 配置保存不触碰在途SDK或Codex，终态竞态保持且下次续聊携带新配置', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-config-save-'));
  try {
    const fake = createFakePiAgentClient();
    const config = { id: 'pi-config', type: 'pi-agent', enabled: true, defaultModel: 'default', thinkingLevel: 'medium', models: ['default', 'new'], updatedAt: 'one' };
    const resolved = { sessionProvider: 'pi-agent', config, displayName: 'Pi' };
    const providerResolver = { resolveBound: () => resolved, resolveForExistingSession: () => resolved } as unknown as SessionProviderResolver;
    const { manager, sessionStore, appServerActions } = createAssistantManager(root, { piClient: fake.client, providerResolver,
      seedSessions: [{ ...createPiAgentSession('running'), providerConfigId: config.id }] });
    const validations: string[][] = [];
    fake.client.validateSessionConfig = async (_p, model, effort) => {
      validations.push([model, effort]);
      if (model === 'bad') throw new Error('invalid');
      fake.emit({ type: 'finished', sessionId: 'pi-session-1', providerSessionId: 'pi-provider-1', activeTurnId: 'pi-turn-1', exitStatus: 'completed', canResume: true });
    };
    const updated = await manager.updateSessionRuntimeConfig('pi-session-1', { model: 'new', reasoningEffort: 'high' });
    assert.equal(updated?.status, 'completed'); assert.equal(updated?.activeTurnId, undefined);
    assert.equal(updated?.modelOverride, 'new'); assert.equal(updated?.providerConfigId, config.id);
    assert.deepEqual(appServerActions, []); assert.equal(fake.startCalls.length, 0);
    await assert.rejects(manager.updateSessionRuntimeConfig('pi-session-1', { model: 'bad' }), /invalid/);
    assert.equal(sessionStore.getSessionById('pi-session-1')?.modelOverride, 'new');
    await assert.rejects(manager.updateSessionRuntimeConfig('pi-session-1', { serviceTier: 'fast' }), /仅支持/);
    await assert.rejects(manager.updateSessionRuntimeConfig('pi-session-1', { permissionMode: 'full-access' }), /仅支持/);
    fake.client.canResume = async () => true;
    await manager.continueSession({ sessionId: 'pi-session-1', prompt: 'continue' });
    assert.equal(fake.startCalls[0]?.model, 'new'); assert.equal(fake.startCalls[0]?.reasoningEffort, 'high');
    await manager.updateSessionRuntimeConfig('pi-session-1', { model: null, reasoningEffort: null });
    assert.deepEqual(validations.at(-1), ['default', 'medium']);
    assert.equal(sessionStore.getSessionById('pi-session-1')?.modelOverride, undefined);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    fake.client.validateSessionConfig = async () => { await gate; };
    const requests = Array.from({ length: 8 }, () => manager.updateSessionRuntimeConfig('pi-session-1', { model: 'new' }));
    await assert.rejects(manager.updateSessionRuntimeConfig('pi-session-1', { model: 'new' }), /繁忙/);
    release(); await Promise.all(requests);
    // continue准备期间保存默认配置，旧turn参数不能覆盖随后保存的新默认。
    let entered!: () => void; const entering = new Promise<void>(r => { entered = r; });
    let resume!: () => void; const resumeGate = new Promise<void>(r => { resume = r; });
    fake.client.canResume = async () => { entered(); await resumeGate; return true; };
    sessionStore.updateSession('pi-session-1', s => ({ ...s, status: 'completed', activeTurnId: undefined }));
    const continuing = manager.continueSession({ sessionId: 'pi-session-1', prompt: 'race' });
    await entering;
    await manager.updateSessionRuntimeConfig('pi-session-1', { model: 'default', reasoningEffort: 'medium' });
    resume(); await continuing;
    assert.equal(sessionStore.getSessionById('pi-session-1')?.modelOverride, 'default');
    assert.equal(fake.startCalls.at(-1)?.model, 'new');
    assert.deepEqual(appServerActions, []);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("Pi 首次使用继承Provider默认并交由执行SDK校验，目录未安装不阻断按需加载", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pi-first-default-"));
  try {
    const fake = createFakePiAgentClient();
    let discoveryChecks = 0;
    const { manager } = createAssistantManager(root, { piClient: fake.client,
      runtimeModelCapabilities: {
        supportsServiceTier: async () => false,
        getDefaultReasoningEffort: async (_provider, _model, id) => {
          assert.equal(id, "pi-default"); return "max";
        },
        supportsReasoningEffort: async () => { discoveryChecks++; return false; },
      },
    });
    const created = await manager.startSession({ workspacePath: root, prompt: "首次使用",
      provider: "pi-agent", providerConfigId: "pi-default" });
    assert.equal(created.reasoningEffort, "max");
    assert.equal(fake.startCalls[0]?.reasoningEffort, "max");
    assert.equal(discoveryChecks, 0);
    await assert.rejects(manager.startSession({ workspacePath: root, prompt: "显式选择",
      provider: "pi-agent", providerConfigId: "pi-default", runtimeConfig: { reasoningEffort: "max" } }), /不支持/);
    assert.equal(fake.startCalls.length, 1);
    assert.equal(discoveryChecks, 1);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("PI Agent 拒绝无效的会话运行配置和 Codex 记忆", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-pi-config-"));
  try {
    const fake = createFakePiAgentClient();
    const { manager, appServerActions } = createAssistantManager(root, {
      piClient: fake.client,
      seedSessions: [createPiAgentSession("completed")],
    });

    await assert.rejects(
      () => manager.updateSessionRuntimeConfig("pi-session-1", {
        model: "pi-model-2",
      }),
      (error: unknown) =>
        error instanceof Error && error.message === 'PI Agent 会话配置不可用',
    );
    await assert.rejects(
      () => manager.updateSessionMemoryMode("pi-session-1", "enabled"),
      (error: unknown) =>
        error instanceof SessionActionUnavailableError
        && error.code === "session_memory_unsupported",
    );

    assert.equal(manager.getSessionById("pi-session-1")?.modelOverride, "pi-model");
    assert.equal(manager.getSessionById("pi-session-1")?.permissionMode, undefined);
    assert.deepEqual(appServerActions, []);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

interface FakeDeepSeekHarnessClient {
  client: DeepSeekHarnessRuntimeClient;
  startCalls: Array<Parameters<DeepSeekHarnessRuntimeClient["startTurn"]>[0]>;
  interruptCalls: string[];
  permissionCalls: Array<{
    backendRequestId: string | number;
    decision: "approved" | "rejected";
  }>;
  emit(event: DeepSeekHarnessRuntimeEvent): void;
}

function createFakeDeepSeekHarnessClient(): FakeDeepSeekHarnessClient {
  let listener: ((event: DeepSeekHarnessRuntimeEvent) => void) | undefined;
  const startCalls: Array<Parameters<DeepSeekHarnessRuntimeClient["startTurn"]>[0]> = [];
  const interruptCalls: string[] = [];
  const permissionCalls: FakeDeepSeekHarnessClient["permissionCalls"] = [];
  const fake = {
    onEvent(next: (event: DeepSeekHarnessRuntimeEvent) => void) {
      listener = next;
      return () => {
        if (listener === next) {
          listener = undefined;
        }
      };
    },
    async startTurn(input: Parameters<DeepSeekHarnessRuntimeClient["startTurn"]>[0]) {
      startCalls.push(input);
      return {
        providerSessionId: input.providerSessionId ?? "harness-session-1",
        activeTurnId: "harness-turn-2",
        agentPreset: input.providerSessionId ? undefined : input.agentPreset ?? "standard",
      };
    },
    async listAgentPresets() {
      return {
        presets: [
          { id: "standard", name: "标准模式", trust: "system", isDefault: true },
          { id: "cordis", name: "创造模式", trust: "system", isDefault: false },
        ],
        authorable: true,
      };
    },
    async interruptSession(sessionId: string) {
      interruptCalls.push(sessionId);
      listener?.({
        type: "finished",
        sessionId,
        providerSessionId: "harness-session-1",
        activeTurnId: "harness-turn-1",
        exitStatus: "cancelled",
      });
    },
    async resolvePermission(
      backendRequestId: string | number,
      decision: "approved" | "rejected",
    ) {
      permissionCalls.push({ backendRequestId, decision });
      return true;
    },
  } as unknown as DeepSeekHarnessRuntimeClient;

  return {
    client: fake,
    startCalls,
    interruptCalls,
    permissionCalls,
    emit: (event) => listener?.(event),
  };
}

function createDeepSeekRemoteProvider(): DeepSeekHarnessProviderConfig {
  return {
    id: "deepseek-remote",
    type: "deepseek-harness",
    displayName: "DeepSeek Remote",
    baseUrl: "http://127.0.0.1:3080",
    models: ["deepseek-v4-flash"],
    modelsSource: "manual",
    updatedAt: "2026-09-11T00:00:00.000Z",
    order: 0,
    enabled: true,
    command: "dsh",
    defaultModel: "deepseek-v4-flash",
  };
}

function createDeepSeekProviderResolver(
  config: DeepSeekHarnessProviderConfig,
): SessionProviderResolver {
  const resolved = {
    sessionProvider: "deepseek-harness" as const,
    displayName: config.displayName,
    config,
  };
  return {
    resolveForStart: () => resolved,
    resolveForExistingSession: () => resolved,
    resolveBound: () => resolved,
  } as unknown as SessionProviderResolver;
}

function createDeepSeekSession(
  status: RemoteSession["status"],
): RemoteSession {
  return {
    id: "deepseek-session-1",
    provider: "deepseek-harness",
    providerConfigId: "deepseek-remote",
    providerDisplayName: "DeepSeek Remote",
    providerSessionId: "harness-session-1",
    title: "DeepSeek 会话",
    latestPrompt: "上一轮任务",
    workspacePath: "/tmp/deepseek-workspace",
    status,
    activeTurnId: status === "running" ? "harness-turn-1" : undefined,
    canResume: true,
    resumeStatus: "resumable",
    command: "dsh",
    args: [],
    prompt: "上一轮任务",
    modelProvider: "DeepSeek",
    modelOverride: "deepseek-v4-flash",
    modelLabel: "deepseek-v4-flash",
    createdAt: "2026-09-11T00:00:00.000Z",
    lastUpdatedAt: "2026-09-11T00:01:00.000Z",
  };
}

test("DSH 明确不支持推理时，新建与续聊清除旧客户端和历史档位", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-dsh-no-reasoning-"));
  try {
    const fake = createFakeDeepSeekHarnessClient();
    const { manager, sessionStore } = createAssistantManager(root, {
      providerResolver: createDeepSeekProviderResolver(createDeepSeekRemoteProvider()),
      deepseekClient: fake.client,
      seedSessions: [{ ...createDeepSeekSession("completed"), reasoningEffort: "low" }],
      runtimeModelCapabilities: {
        supportsServiceTier: async () => false,
        supportsReasoningEffort: async () => false,
        getReasoningCapabilities: async () => ({ status: "unsupported", source: "harness", efforts: [] }),
      },
    });
    const created = await manager.startSession({ workspacePath: root, prompt: "测试旧客户端",
      provider: "deepseek-harness", providerConfigId: "deepseek-remote", runtimeConfig: { reasoningEffort: "low" } });
    assert.equal(created.reasoningEffort, undefined);
    const continued = await manager.continueSession({ sessionId: "deepseek-session-1", prompt: "继续" });
    assert.equal(continued?.reasoningEffort, undefined);
    assert.equal(sessionStore.getSessionById("deepseek-session-1")?.reasoningEffort, undefined);
    assert.equal(fake.startCalls.length, 2);
    assert.ok(fake.startCalls.every((call) => call.reasoningEffort === undefined));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("非 DeepSeek Harness Provider 拒绝 Agent 模式", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-agent-preset-provider-"));
  try {
    const { manager } = createAssistantManager(root);
    await assert.rejects(
      () => manager.startSession({
        workspacePath: "/data/project",
        prompt: "创建 Agent",
        provider: "codex",
        agentPreset: "cordis",
      }),
      /agent_preset_provider_unsupported/,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("新建 DeepSeek Harness 会话贯通 Agent 模式、权限和 Skill", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-deepseek-create-"));
  try {
    const provider = createDeepSeekRemoteProvider();
    const fake = createFakeDeepSeekHarnessClient();
    const { manager } = createAssistantManager(root, {
      providerResolver: createDeepSeekProviderResolver(provider),
      deepseekClient: fake.client,
    });

    const created = await manager.startSession({
      sessionType: "development",
      workspacePath: "/tmp/deepseek-workspace",
      prompt: "创建 DSH Agent",
      provider: "deepseek-harness",
      providerConfigId: "deepseek-remote",
      agentPreset: "cordis",
      skillName: "systematic-debugging",
      runtimeConfig: { permissionMode: "full" },
    });

    assert.equal(fake.startCalls.length, 1);
    assert.equal(fake.startCalls[0]?.agentPreset, "cordis");
    assert.equal(fake.startCalls[0]?.permissionMode, "full");
    assert.equal(fake.startCalls[0]?.skillName, "systematic-debugging");
    assert.equal(fake.startCalls[0]?.model, "deepseek-v4-flash");
    assert.deepEqual(fake.startCalls[0]?.content, [{
      type: "text",
      text: "创建 DSH Agent",
    }]);
    assert.equal(created.agentPreset, "cordis");
    assert.equal(created.agentPresetName, "创造模式");
    assert.equal(created.permissionMode, "full");
    assert.equal(created.modelOverride, "deepseek-v4-flash");
    assert.equal(created.modelLabel, "deepseek-v4-flash");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("DeepSeek Harness 没有固定默认时明确拒绝，手选型号可以创建", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-deepseek-default-"));
  try {
    const provider = createDeepSeekRemoteProvider();
    provider.defaultModel = "";
    const fake = createFakeDeepSeekHarnessClient();
    const { manager } = createAssistantManager(root, {
      providerResolver: createDeepSeekProviderResolver(provider),
      deepseekClient: fake.client,
    });

    const request = {
      sessionType: "development",
      workspacePath: "/tmp/deepseek-workspace",
      prompt: "确认具体 Harness 模型",
      provider: "deepseek-harness",
      providerConfigId: "deepseek-remote",
    } as const;
    await assert.rejects(manager.startSession(request), /session_model_required/);
    assert.equal(fake.startCalls.length, 0);
    const created = await manager.startSession({ ...request, runtimeConfig: { model: "deepseek-v4-flash" } });
    assert.equal(fake.startCalls[0]?.model, "deepseek-v4-flash");
    assert.equal(created.modelOverride, "deepseek-v4-flash");
    assert.equal(created.modelLabel, "deepseek-v4-flash");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("DeepSeek Harness 远程会话续问复用远端 session，不调用 Codex app-server", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-deepseek-continue-"));
  try {
    const provider = createDeepSeekRemoteProvider();
    const fake = createFakeDeepSeekHarnessClient();
    const { manager, threadMethods } = createAssistantManager(root, {
      providerResolver: createDeepSeekProviderResolver(provider),
      deepseekClient: fake.client,
      seedSessions: [createDeepSeekSession("completed")],
    });
    const imagePath = path.join(root, "screen.png");
    await fs.writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const continued = await manager.continueSession({
      sessionId: "deepseek-session-1",
      prompt: "继续检查剩余问题",
      skillName: "systematic-debugging",
      runtimeConfig: { permissionMode: "ask" },
      attachments: [{
        id: "attachment-1",
        originalName: "screen.png",
        mimeType: "image/png",
        size: 4,
        kind: "image",
        relativePath: ".rcodex/attachments/screen.png",
        absolutePath: imagePath,
      }],
    });

    assert.equal(fake.startCalls.length, 1);
    assert.equal(fake.startCalls[0]?.providerSessionId, "harness-session-1");
    assert.match(fake.startCalls[0]?.prompt ?? "", /^继续检查剩余问题/);
    assert.equal(fake.startCalls[0]?.permissionMode, "ask");
    assert.equal(fake.startCalls[0]?.skillName, "systematic-debugging");
    assert.equal(fake.startCalls[0]?.content?.[1]?.type, "image");
    assert.equal(fake.startCalls[0]?.providerConfig?.id, "deepseek-remote");
    assert.deepEqual(threadMethods, []);
    assert.equal(continued?.status, "running");
    assert.equal(continued?.activeTurnId, "harness-turn-2");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("DeepSeek Harness 中断走远端 cancel，不调用 Codex app-server", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-deepseek-interrupt-"));
  try {
    const provider = createDeepSeekRemoteProvider();
    const fake = createFakeDeepSeekHarnessClient();
    const { manager, threadMethods } = createAssistantManager(root, {
      providerResolver: createDeepSeekProviderResolver(provider),
      deepseekClient: fake.client,
      seedSessions: [createDeepSeekSession("running")],
    });

    const interrupted = await manager.interruptSession("deepseek-session-1");

    assert.deepEqual(fake.interruptCalls, ["deepseek-session-1"]);
    assert.deepEqual(threadMethods, []);
    assert.equal(interrupted?.status, "cancelled");
    assert.equal(interrupted?.activeTurnId, undefined);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("DeepSeek Harness 审批事件进入 ApprovalStore 并通过远端响应恢复会话", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-deepseek-approval-"));
  try {
    const provider = createDeepSeekRemoteProvider();
    const fake = createFakeDeepSeekHarnessClient();
    const { manager, approvalStore, threadMethods } = createAssistantManager(root, {
      providerResolver: createDeepSeekProviderResolver(provider),
      deepseekClient: fake.client,
      seedSessions: [createDeepSeekSession("running")],
    });

    fake.emit({
      type: "approval-requested",
      sessionId: "deepseek-session-1",
      providerSessionId: "harness-session-1",
      backendRequestId: "approval-rpc-1",
      toolName: "shell",
      reason: "需要执行命令",
    });

    const pending = manager.listApprovals("deepseek-session-1");
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.status, "pending");
    assert.equal(pending[0]?.backendRequestId, "approval-rpc-1");
    assert.equal(
      manager.getSessionById("deepseek-session-1")?.status,
      "waiting-approval",
    );

    const resolved = await manager.resolveApproval(
      "deepseek-session-1",
      pending[0]!.id,
      "approved",
    );

    assert.equal(resolved?.status, "approved");
    assert.deepEqual(fake.permissionCalls, [{
      backendRequestId: "approval-rpc-1",
      decision: "approved",
    }]);
    assert.equal(
      manager.getSessionById("deepseek-session-1")?.status,
      "running",
    );
    assert.deepEqual(threadMethods, []);
    assert.equal(approvalStore.getApprovalById(pending[0]!.id)?.status, "approved");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("网关重启后远程 DeepSeek Harness 会话保留续问能力", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-deepseek-restore-"));
  try {
    const provider = createDeepSeekRemoteProvider();
    const fake = createFakeDeepSeekHarnessClient();
    const session = createDeepSeekSession("completed");
    session.canResume = false;
    session.resumeStatus = "history-only";
    const { manager, sessionStore } = createAssistantManager(root, {
      providerResolver: createDeepSeekProviderResolver(provider),
      deepseekClient: fake.client,
      seedSessions: [session],
      availableThreadIds: [],
    });

    await manager.restorePersistedSessions();

    assert.equal(sessionStore.getSessionById(session.id)?.canResume, true);
    assert.equal(sessionStore.getSessionById(session.id)?.resumeStatus, "resumable");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("内部调度创建的隔离会话持久化来源标记并默认隐藏", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-schedule-session-"));
  try {
    const { manager } = createAssistantManager(root);
    const created = await manager.startSession({
      sessionType: "assistant",
      prompt: "执行每日新闻任务",
      scheduleToolsEnabled: false,
      scheduleId: "schedule-1",
      scheduleRunId: "run-1",
      hiddenAt: "2026-08-24T12:00:00.000Z",
    });

    assert.equal(created.scheduleId, "schedule-1");
    assert.equal(created.scheduleRunId, "run-1");
    assert.equal(created.hiddenAt, "2026-08-24T12:00:00.000Z");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("普通对话不指定推理、清空旧档位后续聊和恢复均省略上游 reasoning", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-assistant-unset-reasoning-"));
  try {
    const provider = { id: "grok-optional", type: "openai-compatible" as const, providerName: "grok", displayName: "Grok",
      enabled: true, baseUrl: "https://provider.invalid/v1", apiKey: "test", models: ["grok-4.7"], defaultModel: "grok-4.7",
      modelsSource: "manual" as const, updatedAt: "", order: 0 };
    const resolved = { config: provider, displayName: "Grok", sessionProvider: "codex" as const };
    const requests: Record<string, any>[] = [];
    const { manager, threadCalls, turnCalls, appServerActions } = createAssistantManager(root, {
      providerResolver: { resolveForStart: () => resolved, resolveForExistingSession: () => resolved, resolveBound: () => resolved } as unknown as SessionProviderResolver,
      runtimeModelCapabilities: {
        supportsServiceTier: async () => false,
        supportsReasoningEffort: async (_provider, _model, effort) => effort === "low",
        getDefaultReasoningEffort: async () => "low",
      },
      assistantApiFetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        if (body.reasoning) return new Response(JSON.stringify({ error: {
          message: 'model "grok-4.7" does not have a known Gemini thinking configuration',
          code: "convert_request_failed",
        } }), { status: 400 });
        return new Response('data: {"type":"response.output_text.delta","delta":"你好"}\n\ndata: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n');
      },
    });
    const first = await manager.startSession({ sessionType: "assistant", prompt: "你好", providerConfigId: provider.id });
    assert.equal((await manager.waitForSessionTerminal(first.id, 2000)).status, "completed");
    assert.equal(requests[0]?.model, "grok-4.7");
    assert.equal(Object.hasOwn(requests[0]!, "reasoning"), false);
    await manager.updateSessionRuntimeConfig(first.id, { model: "grok-4.7", reasoningEffort: "low" });
    await manager.continueSession({ sessionId: first.id, prompt: "显式推理" });
    assert.equal((await manager.waitForSessionTerminal(first.id, 2000)).status, "failed");
    assert.deepEqual(requests[1]?.reasoning, { effort: "low" });
    assert.equal(requests.length, 2);

    const cleared = await manager.updateSessionRuntimeConfig(first.id, { model: "grok-4.7", reasoningEffort: null });
    assert.equal(cleared?.reasoningEffort, undefined);
    await manager.continueSession({ sessionId: first.id, prompt: "不指定推理继续" });
    assert.equal((await manager.waitForSessionTerminal(first.id, 2000)).status, "completed");
    await manager.restorePersistedSessions();
    await manager.continueSession({ sessionId: first.id, prompt: "恢复后继续" });
    assert.equal((await manager.waitForSessionTerminal(first.id, 2000)).status, "completed");
    assert.equal(requests.length, 4);
    for (const request of requests.slice(2)) {
      assert.equal(Object.hasOwn(request, "reasoning"), false);
      assert.equal(request.model, "grok-4.7");
    }
    assert.equal(manager.getSessionById(first.id)?.reasoningEffort, undefined);
    assert.deepEqual(threadCalls, []); assert.deepEqual(turnCalls, []); assert.deepEqual(appServerActions, []);
    await manager.stopSessionReconciliation();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("OpenAI 兼容普通对话直连且续聊、分支、配置和恢复不调用 Codex", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-direct-manager-"));
  try {
    const provider = { id: "grok-direct", type: "openai-compatible" as const, providerName: "grok", displayName: "Grok",
      enabled: true, baseUrl: "https://provider.invalid/v1", apiKey: "test", models: ["grok-4.7"], defaultModel: "grok-4.7",
      modelsSource: "manual" as const, updatedAt: "", order: 0 };
    const resolved = { config: provider, displayName: "Grok", sessionProvider: "codex" as const };
    const requests: any[] = [];
    const context = createAssistantManager(root, {
      providerResolver: { resolveForStart: () => resolved, resolveForExistingSession: () => resolved, resolveBound: () => resolved } as unknown as SessionProviderResolver,
      assistantApiFetch: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return new Response('data: {"type":"response.output_text.delta","delta":"你好"}\n\ndata: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n');
      },
    });
    const { manager, threadCalls, turnCalls, appServerActions } = context;
    const first = await manager.startSession({ sessionType: "assistant", prompt: "你好", providerConfigId: provider.id });
    const completed = await manager.waitForSessionTerminal(first.id, 2000);
    assert.equal(completed.runtime, "assistant-api"); assert.equal(completed.status, "completed");
    assert.equal(first.command, "Provider API"); assert.deepEqual(requests[0].tools.map((tool: any) => tool.name), ["read_skill", "web_search"]);
    await manager.updateSessionMemoryMode(first.id, "disabled");
    await manager.updateSessionRuntimeConfig(first.id, { model: "grok-4.7" });
    const branch = await manager.branchSession({ sessionId: first.id, requestId: "direct-branch-request-123" });
    assert.equal(branch?.runtime, "assistant-api"); assert.equal(branch?.forkedFromSessionId, first.id);
    const retried = await manager.branchSession({ sessionId: first.id, requestId: "direct-branch-request-123" });
    assert.equal(retried?.id, branch?.id);
    const imageDirectory = await new AssistantSessionRuntime(root).ensureAttachmentDirectory(first.id);
    const imagePath = path.join(imageDirectory, "image.png");
    await fs.writeFile(imagePath, Buffer.from([1, 2, 3]));
    await manager.continueSession({ sessionId: first.id, prompt: "第二句", attachments: [{
      id: "direct-image", kind: "image", originalName: "image.png", absolutePath: imagePath,
      relativePath: `.rcodex/attachments/${first.id}/image.png`, size: 3, mimeType: "image/png",
    }] });
    await manager.waitForSessionTerminal(first.id, 2000);
    assert.equal(requests[1].input.length, 3);
    const imageBranch = await manager.branchSession({ sessionId: first.id, requestId: "direct-image-branch-request" });
    await manager.continueSession({ sessionId: imageBranch!.id, prompt: "看看刚才的图片" });
    assert.equal((await manager.waitForSessionTerminal(imageBranch!.id, 2000)).status, "completed");
    assert.equal(requests[2].input[2].content[1].image_url, "data:image/png;base64,AQID");
    await manager.restorePersistedSessions();
    assert.equal(manager.getSessionById(first.id)?.canResume, true);
    assert.deepEqual(threadCalls, []); assert.deepEqual(turnCalls, []); assert.deepEqual(appServerActions, []);
    // 相同 Provider 的编程会话仍走原来的 Codex 路径。
    await manager.startSession({ sessionType: "development", workspacePath: root, prompt: "检查代码", providerConfigId: provider.id });
    assert.equal(threadCalls.length, 1); assert.equal(turnCalls.length, 1);
    await manager.stopSessionReconciliation();
  } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }); }
});

test("CLI 不可用仍能创建和迁移旧普通对话；停止、插话和迟到通知不触发 CLI", { timeout: 5000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-direct-migration-"));
  try {
    const provider = { id: "direct-migration", type: "openai-compatible" as const, providerName: "grok", displayName: "Grok",
      enabled: true, baseUrl: "https://provider.invalid/v1", apiKey: "test", models: ["grok-4.7"], defaultModel: "grok-4.7",
      modelsSource: "manual" as const, updatedAt: "", order: 0 };
    const resolved = { config: provider, displayName: "Grok", sessionProvider: "codex" as const };
    const legacy: RemoteSession = { id: "legacy-assistant", sessionType: "assistant", provider: "codex", providerConfigId: provider.id,
      providerSessionId: "expired-thread", title: "旧对话", prompt: "历史问题", command: "codex", args: [], workspacePath: "",
      status: "completed", canResume: false, lastCompletedTurnId: "old-turn", createdAt: "", lastUpdatedAt: "" };
    const requests: any[] = [];
    let requestStarted!: () => void;
    const ready = new Promise<void>((resolve) => { requestStarted = resolve; });
    const f = createAssistantManager(root, {
      seedSessions: [legacy], assistantCapability: { supported: false, reason: "codex_version_unknown" },
      listThreadsError: new Error("Codex 不可用"),
      providerResolver: { resolveForStart: () => resolved, resolveForExistingSession: () => resolved, resolveBound: () => resolved } as unknown as SessionProviderResolver,
      assistantApiFetch: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)));
        requestStarted();
        return new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("abort")), { once: true }));
      },
    });
    const { manager } = f;
    manager.publishSessionEvent({ type: "session-user-input", sessionId: legacy.id, timestamp: new Date().toISOString(),
      payload: { sessionId: legacy.id, prompt: "历史问题" } });
    manager.publishSessionEvent({ type: "session-output", sessionId: legacy.id, timestamp: new Date().toISOString(),
      payload: { sessionId: legacy.id, stream: "event", chunk: "", eventType: "item/completed",
        jsonPayload: { turnId: "old-turn", item: { id: "old-message", type: "agentMessage", text: "历史回答" } } } });
    await manager.continueSession({ sessionId: legacy.id, prompt: "继续对话", runtimeConfig: { reasoningEffort: "low" } });
    await ready;
    assert.deepEqual(requests[0].input.map((entry: any) => entry.content[0].text), ["历史问题", "历史回答", "继续对话"]);
    assert.equal(requests[0].reasoning.effort, "low");
    await assert.rejects(manager.steerSession({ sessionId: legacy.id, prompt: "插话" }), { code: "session_steer_unavailable" });
    await manager.updateSessionRuntimeConfig(legacy.id, { model: "grok-4.7" });
    f.emitNotification({ method: "turn/completed", params: { threadId: "expired-thread", turn: { id: "old-turn", status: "completed" } } });
    await new Promise(setImmediate);
    assert.equal(manager.getSessionById(legacy.id)?.status, "running");
    assert.equal((await manager.interruptSession(legacy.id))?.status, "cancelled");
    const created = await manager.startSession({ sessionType: "assistant", providerConfigId: provider.id, prompt: "新对话" });
    await manager.interruptSession(created.id);
    await manager.restorePersistedSessions();
    assert.deepEqual(f.threadCalls, []); assert.deepEqual(f.turnCalls, []); assert.deepEqual(f.appServerActions, []);
    await manager.stopSessionReconciliation();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});


function piLifecycleManager(root: string) {
  const fake = createFakePiAgentClient();
  fake.client.canResume = async () => true;
  const config = { id: 'pi-config', type: 'pi-agent', enabled: true, defaultModel: 'pi-model', models: ['pi-model'] };
  const resolved = { sessionProvider: 'pi-agent', displayName: 'Pi', config };
  const providerResolver = { resolveForStart: () => resolved, resolveBound: () => resolved,
    resolveForExistingSession: () => resolved } as unknown as SessionProviderResolver;
  return { fake, ...createAssistantManager(root, { piClient: fake.client, providerResolver,
    seedSessions: [{ ...createPiAgentSession('completed', { canResume: true }), providerConfigId: config.id }] }) };
}

test('Pi 轮次规范事件只发一次，旧轮迟到终态不能结束新轮', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-turn-events-'));
  try {
    const { manager, fake } = piLifecycleManager(root);
    const events: ServerMessage[] = [];
    manager.onSessionEvent(e => events.push(e));
    await manager.continueSession({ sessionId: 'pi-session-1', prompt: '第一轮' });
    const first = { sessionId: 'pi-session-1', providerSessionId: 'pi-provider-1', activeTurnId: 'pi-turn-1' };
    fake.emit({ type: 'started', ...first });
    fake.emit({ type: 'finished', ...first, exitStatus: 'error', canResume: true });
    fake.emit({ type: 'finished', ...first, exitStatus: 'completed', canResume: true });
    await manager.continueSession({ sessionId: 'pi-session-1', prompt: '第二轮' });
    fake.emit({ type: 'finished', ...first, exitStatus: 'completed', canResume: true });
    fake.emit({ type: 'started', ...first });
    assert.equal(manager.getSessionById('pi-session-1')?.activeTurnId, 'pi-turn-2');
    fake.emit({ type: 'finished', ...first, activeTurnId: 'pi-turn-2', exitStatus: 'completed', canResume: true });
    const starts = events.filter(e => e.type === 'session-output' && e.payload.eventType === 'turn/started');
    const ends = events.filter(e => e.type === 'session-output' && e.payload.eventType === 'turn/completed');
    assert.equal(starts.length, 2);
    assert.deepEqual(ends.map(e => (e.payload as any).jsonPayload.turn.status), ['failed', 'completed']);
    assert.equal(events.filter(e => e.type === 'session-finished').length, 2);
    const replay = manager.listRecentSessionEvents('pi-session-1', 100);
    assert.equal(replay.filter(e => e.message.type === 'session-output' && e.message.payload.eventType === 'turn/completed').length, 2);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('Pi 启动元数据晚于终态返回时不复活任务，准备失败也有轮次终态', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-fast-finish-'));
  try {
    const { manager, fake } = piLifecycleManager(root);
    const events: ServerMessage[] = [];
    manager.onSessionEvent(e => events.push(e));
    fake.client.startTurn = async input => {
      const turn = { providerSessionId: 'pi-provider-1', activeTurnId: 'fast-turn' };
      fake.emit({ type: 'started', sessionId: input.sessionId, ...turn });
      fake.emit({ type: 'finished', sessionId: input.sessionId, ...turn, exitStatus: 'error', canResume: true });
      return turn;
    };
    const finished = await manager.continueSession({ sessionId: 'pi-session-1', prompt: '极快失败' });
    assert.equal(finished?.status, 'failed');
    assert.equal(finished?.activeTurnId, undefined);
    assert.ok(events.findIndex(e => e.type === 'session-user-input') < events.findIndex(e => e.type === 'session-output'));
    fake.client.startTurn = async () => { throw new Error('PI Agent 活动任务已达上限，请稍后重试'); };
    await assert.rejects(manager.continueSession({ sessionId: 'pi-session-1', prompt: '准备失败' }), /已达上限/);
    const ends = events.filter(e => e.type === 'session-output' && e.payload.eventType === 'turn/completed');
    assert.deepEqual(ends.map(e => (e.payload as any).jsonPayload.turn.status), ['failed', 'failed']);
    assert.equal(manager.getSessionById('pi-session-1')?.status, 'failed');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('Pi 重启补齐排队输入、工具、重试和压缩的终态且重复恢复幂等', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-restore-display-'));
  try {
    const fake = createFakePiAgentClient(); fake.client.canResume = async () => true;
    const { manager } = createAssistantManager(root, { piClient: fake.client, seedSessions: [createPiAgentSession('running')] });
    const output = (eventType: string, data: Record<string, unknown>, chunk = '') => fake.emit({ type: 'output',
      sessionId: 'pi-session-1', providerSessionId: 'pi-provider-1', eventType, chunk,
      jsonPayload: { turnId: 'pi-turn-1', ...data } });
    output('pi-agent/toolSnapshot', { itemId: 'tool', toolName: 'bash', status: 'inProgress', output: '保留输出' });
    output('pi-agent/toolSnapshot', { itemId: 'done', toolName: 'read', status: 'completed', output: '已经完成' });
    output('pi-agent/inputStatus', { inputId: 'input', mode: 'followUp', status: 'queued' });
    output('pi-agent/retryStatus', { status: 'running', attempt: 2 });
    output('item/started', { item: { id: 'compaction', type: 'contextCompaction', status: 'running' } });
    await manager.restorePersistedSessions();
    const replay = manager.listRecentSessionEvents('pi-session-1', 100).map(e => e.message);
    const payloads = replay.filter(e => e.type === 'session-output').map(e => e.payload as any);
    assert.equal(payloads.findLast(e => e.eventType === 'pi-agent/toolSnapshot' && e.jsonPayload.itemId === 'tool')?.jsonPayload.status, 'cancelled');
    assert.equal(payloads.findLast(e => e.eventType === 'pi-agent/toolSnapshot' && e.jsonPayload.itemId === 'tool')?.jsonPayload.output, '保留输出');
    assert.equal(payloads.filter(e => e.eventType === 'pi-agent/toolSnapshot' && e.jsonPayload.itemId === 'done').length, 1);
    assert.equal(payloads.findLast(e => e.eventType === 'pi-agent/inputStatus')?.jsonPayload.status, 'cancelled');
    assert.equal(payloads.findLast(e => e.eventType === 'pi-agent/retryStatus')?.jsonPayload.status, 'failed');
    assert.equal(payloads.findLast(e => e.eventType === 'item/completed')?.jsonPayload.item.status, 'cancelled');
    assert.equal(payloads.findLast(e => e.eventType === 'turn/completed')?.jsonPayload.turn.status, 'failed');
    assert.equal(replay.filter(e => e.type === 'session-finished').length, 1);
    await manager.restorePersistedSessions();
    assert.equal(manager.listRecentSessionEvents('pi-session-1', 100).length, replay.length);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('统一记忆在 Codex 新建续聊插话保留原文，分叉历史不作为新观察', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rcodex-memory-runtime-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const contexts: import('./gateway-memory-types.js').MemoryTurnContext[] = [];
  const delivered: import('./gateway-memory-types.js').MemoryTurnContext[] = [];
  const resets: Array<{ id: string; preserveReferences: boolean | undefined }> = [];
  const prepared = { available: true, referenceText: '构建目录 /new/build', entries: [{ id: 'host', version: 2 }],
    estimatedTokens: 20, projectId: null, policyRevision: 1 };
  const memory: import('./gateway-memory-types.js').GatewayMemoryRuntime = {
    prepare: async (context) => { contexts.push(structuredClone(context)); return prepared; },
    delivered: async (context) => { delivered.push(structuredClone(context)); },
    resetContext: async (id, preserveReferences) => { resets.push({ id, preserveReferences }); },
    search: async () => prepared, remember: async () => { throw new Error('unused'); }, forget: async () => undefined,
  };
  const f = createAssistantManager(root, { gatewayMemory: memory });
  const original = '  检查构建机\n    不要发版  ';
  const created = await f.manager.startSession({ workspacePath: root, prompt: original, provider: 'codex' });
  assert.equal(f.turnCalls[0]!.prompt, original);
  assert.match(String(f.turnCalls[0]!.gatewayMemoryReference), /\/new\/build/);
  assert.equal(created.prompt, original);
  assert.equal(delivered[0]!.prompt, original);
  assert.equal(delivered[0]!.turnId, 'assistant-turn-1');
  await f.manager.steerSession({ sessionId: created.id, prompt: '路径换成新目录', clientUserMessageId: 'steer-source' });
  assert.equal(f.steerCalls[0]![2], '路径换成新目录');
  assert.match(String(f.steerCalls[0]![5]), /gateway_memory_reference/);
  assert.equal(delivered[1]!.sourceId, `${created.id}:steer-source`);
  f.sessionStore.updateSession(created.id, (value) => ({ ...value, status: 'completed', activeTurnId: undefined }));
  await f.manager.continueSession({ sessionId: created.id, prompt: '以后使用新机器', clientUserMessageId: 'continue-source' });
  assert.equal(f.turnCalls.at(-1)!.prompt, '以后使用新机器');
  assert.equal(delivered.at(-1)!.prompt, '以后使用新机器');
  assert.equal(delivered.at(-1)!.sourceId, `${created.id}:continue-source`);
  f.sessionStore.updateSession(created.id, (value) => ({ ...value, status: 'completed', activeTurnId: undefined }));
  await f.manager.forkSession({ sessionId: created.id });
  assert.equal(delivered.at(-1)!.prompt, '');
  assert.equal(delivered.at(-1)!.learningDisabled, true);
  f.emitNotification({ method: 'item/completed', params: { threadId: created.providerSessionId,
    item: { id: 'compact-memory', type: 'contextCompaction', status: 'completed' } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(resets.at(-1), { id: created.id, preserveReferences: true });
  const completedResets = resets.length;
  for (const status of ['failed', 'cancelled']) {
    f.emitNotification({ method: 'item/completed', params: { threadId: created.providerSessionId,
      item: { id: `compact-${status}`, type: 'contextCompaction', status } } });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(resets.length, completedResets);
  f.emitNotification({ method: 'thread/compacted', params: { threadId: created.providerSessionId } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(resets.length, completedResets + 1);
  assert.deepEqual(resets.at(-1), { id: created.id, preserveReferences: true });
  const reads = contexts.length, writes = delivered.length;
  f.sessionStore.updateSession(created.id, (value) => ({ ...value, status: 'completed', activeTurnId: undefined, memoryMode: 'disabled' }));
  await f.manager.continueSession({ sessionId: created.id, prompt: '不要读取记忆' });
  assert.equal(contexts.length, reads); assert.equal(delivered.length, writes);
  assert.equal(f.turnCalls.at(-1)!.gatewayMemoryReference, undefined);
});

test('统一记忆允许原生记忆关闭的新会话召回，显式关闭在续聊和助手分叉仍有效', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rcodex-memory-default-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const providers: Array<string | undefined> = [];
  let reads = 0;
  const memory = {
    isEnabled: async () => { providers.push(undefined); return true; },
    prepare: async () => { reads++; return { available: true, referenceText: '构建机 192.0.2.10', entries: [], estimatedTokens: 10,
      projectId: null, policyRevision: 1 }; }, delivered: async () => undefined,
  } as unknown as import('./gateway-memory-types.js').GatewayMemoryRuntime;
  const f = createAssistantManager(root, { gatewayMemory: memory, memorySettings: { supported: false, enabled: false } });
  const created = await f.manager.startSession({ workspacePath: root, prompt: '构建机在哪里', provider: 'codex',
    providerConfigId: 'gateway-memory-provider' });
  assert.equal(created.memoryMode, 'enabled');
  assert.deepEqual(providers, [undefined]);
  assert.equal(reads, 1);
  assert.match(String(f.turnCalls[0]!.gatewayMemoryReference), /192\.0\.2\.10/);
  await f.manager.updateSessionMemoryMode(created.id, 'disabled');
  f.sessionStore.updateSession(created.id, value => ({ ...value, status: 'completed', activeTurnId: undefined }));
  await f.manager.continueSession({ sessionId: created.id, prompt: '保持关闭' });
  assert.equal(reads, 1);
  assert.equal(f.turnCalls.at(-1)!.gatewayMemoryReference, undefined);
  assert.deepEqual(providers, [undefined]);
  const assistant = await f.manager.startSession({ sessionType: 'assistant', prompt: '你好', provider: 'codex' });
  await f.manager.updateSessionMemoryMode(assistant.id, 'disabled');
  f.sessionStore.updateSession(assistant.id, value => ({ ...value, status: 'completed', activeTurnId: undefined }));
  const readsBeforeFork = reads;
  const fork = await f.manager.forkSession({ sessionId: assistant.id });
  assert.equal(fork?.memoryMode, 'disabled');
  assert.equal(reads, readsBeforeFork);
});

test('统一记忆关闭或不可用时保留原生默认', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rcodex-memory-fallback-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const native of [false, true]) {
    for (const throws of [false, true]) {
      const memory = { isEnabled: async () => { if (throws) throw new Error('unavailable'); return false; },
        prepare: async () => ({ available: false, referenceText: '', entries: [], estimatedTokens: 0, projectId: null, policyRevision: 1 }),
        delivered: async () => undefined } as unknown as import('./gateway-memory-types.js').GatewayMemoryRuntime;
      const f = createAssistantManager(root, { gatewayMemory: memory, memorySettings: { supported: true, enabled: native } });
      const created = await f.manager.startSession({ workspacePath: root, prompt: '你好', provider: 'codex', providerConfigId: 'other' });
      assert.equal(created.memoryMode, native ? 'enabled' : 'disabled');
    }
  }
});

test('统一记忆在 Codex turn/start 被拒绝时不登记使用或学习', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rcodex-memory-rejected-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let reads = 0, writes = 0;
  const memory = { prepare: async () => { reads++; return { available: true, referenceText: '', entries: [], estimatedTokens: 0, projectId: null, policyRevision: 1 }; },
    delivered: async () => { writes++; } } as unknown as import('./gateway-memory-types.js').GatewayMemoryRuntime;
  const f = createAssistantManager(root, { gatewayMemory: memory, startTurnError: new Error('rejected') });
  await assert.rejects(f.manager.startSession({ workspacePath: root, prompt: '新纠正', provider: 'codex' }), /rejected/);
  assert.equal(reads, 1); assert.equal(writes, 0);
});

test('统一记忆登记期间收到终态，不再发布旧运行态或复活会话', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rcodex-memory-terminal-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const memory = { prepare: async () => ({ available: true, referenceText: '', entries: [], estimatedTokens: 0, projectId: null, policyRevision: 1 }),
    delivered: async (context: import('./gateway-memory-types.js').MemoryTurnContext) => {
      const current = f.sessionStore.getSessionById(context.sessionId)!;
      f.emitNotification({ method: 'turn/completed', params: { threadId: current.providerSessionId,
        turn: { id: context.turnId, status: 'completed' } } });
    } } as unknown as import('./gateway-memory-types.js').GatewayMemoryRuntime;
  const f = createAssistantManager(root, { gatewayMemory: memory });
  const created = await f.manager.startSession({ workspacePath: root, prompt: '立即完成', provider: 'codex' });
  assert.equal(created.status, 'completed');
  assert.equal(f.sessionStore.getSessionById(created.id)!.status, 'completed');
});

for (const runtime of ["claude-code", "pi-agent", "deepseek-harness"] as const) {
  test(`统一记忆在 ${runtime} 的新建续聊保留原文，登记期间终态不会复活，拒绝后不学习`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-memory-engines-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let emit: (event: any) => void = () => undefined;
    let reject = false;
    const starts: Array<{ prompt: string; content?: unknown }> = [];
    const observed: import("./gateway-memory-types.js").MemoryTurnContext[] = [];
    const fake = {
      onEvent(listener: (event: any) => void) { emit = listener; return () => undefined; },
      canResume: async () => true,
      startTurn: async (input: { prompt: string; content?: unknown }) => {
        starts.push(input);
        if (reject) throw new Error("fixture_rejected");
        return { providerSessionId: "fixture-thread", activeTurnId: `fixture-turn-${starts.length}` };
      },
    };
    const config = { id: `fixture-${runtime}`, type: runtime, displayName: runtime, enabled: true,
      models: ["fixture"], defaultModel: "fixture", baseUrl: "http://127.0.0.1:3080" };
    const resolved = { sessionProvider: runtime, config, displayName: runtime };
    const providerResolver = { resolveForStart: () => resolved, resolveBound: () => resolved,
      resolveForExistingSession: () => resolved } as unknown as SessionProviderResolver;
    const memory = {
      prepare: async () => ({ available: true, referenceText: "构建目录 /fixture/build", entries: [{ id: "host", version: 1 }],
        estimatedTokens: 20, projectId: null, policyRevision: 1 }),
      delivered: async (context: import("./gateway-memory-types.js").MemoryTurnContext) => {
        observed.push(structuredClone(context));
        emit(runtime === "claude-code"
          ? { type: "finished", sessionId: context.sessionId, providerSessionId: "fixture-thread", status: "completed", exitCode: 0 }
          : { type: "finished", sessionId: context.sessionId, providerSessionId: "fixture-thread", activeTurnId: context.turnId,
              exitStatus: "completed", canResume: true });
      },
    } as unknown as import("./gateway-memory-types.js").GatewayMemoryRuntime;
    const f = createAssistantManager(root, { gatewayMemory: memory, providerResolver, allowedPaths: root,
      claudeClient: runtime === "claude-code" ? fake as never : undefined,
      piClient: runtime === "pi-agent" ? fake as never : undefined,
      deepseekClient: runtime === "deepseek-harness" ? fake as never : undefined });
    const original = "  检查构建机\n    不要发版  ";
    const created = await f.manager.startSession({ workspacePath: root, prompt: original, provider: runtime, providerConfigId: config.id });
    assert.equal(created.status, "completed");
    assert.equal(created.prompt, original);
    const continued = await f.manager.continueSession({ sessionId: created.id, prompt: "构建目录已经迁移" });
    assert.equal(continued?.status, "completed");
    assert.equal(continued?.activeTurnId, undefined);
    assert.deepEqual(observed.map(ctx => ctx.prompt), [original, "构建目录已经迁移"]);
    assert.ok(observed.every(ctx => ctx.runtime === runtime));
    for (const [index, call] of starts.entries()) {
      assert.match(call.prompt, /<gateway_memory_reference>/);
      assert.match(call.prompt, /\/fixture\/build/);
      assert.ok(call.prompt.endsWith(observed[index].prompt));
      if (runtime === "deepseek-harness") assert.match(JSON.stringify(call.content), /gateway_memory_reference/);
    }
    reject = true;
    await assert.rejects(f.manager.continueSession({ sessionId: created.id, prompt: "未送达的新资料" }), /fixture_rejected/);
    assert.equal(observed.length, 2);
  });
}

test("兼容 Provider 原生搜索被拒后同线程续聊自动换用免费工具", async t => {
  const root = await fs.mkdtemp(path.join(process.cwd(), ".web-session-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const config = {
    id: "web-provider", enabled: true, type: "openai-compatible", providerName: "web_provider",
    displayName: "Web", baseUrl: "https://example.invalid/v1", apiKey: "dummy",
    models: ["model"], defaultModel: "model", modelsSource: "manual", updatedAt: "", order: 0,
  };
  const { createHash } = await import("node:crypto");
  const key = config.id + ":" + createHash("sha256").update(config.baseUrl + config.defaultModel).digest("hex");
  await fs.writeFile(path.join(root, "provider-capability-cache.json"),
    JSON.stringify({ [key]: { state: "supported", expires: Date.now() + 60000 } }));
  const resolve = () => ({ sessionProvider: "codex", displayName: "Web", config });
  const providerResolver = { resolveForStart: resolve, resolveBound: resolve,
    resolveForExistingSession: resolve } as unknown as SessionProviderResolver;
  const f = createAssistantManager(root, { providerResolver });
  const session = await f.manager.startSession({ workspacePath: root, prompt: "检索",
    provider: "codex", providerConfigId: config.id });
  const initial = f.threadCalls[0].config as any;
  assert.equal(initial.web_search, "live");
  assert.deepEqual(initial.mcp_servers.rcodex_web.enabled_tools, ["web_fetch"]);
  f.emitNotification({ method: "turn/completed", params: { threadId: session.providerSessionId,
    turn: { id: session.activeTurnId, status: "failed", error: { message: "400 unsupported tool: web_search" } } } });
  await f.manager.continueSession({ sessionId: session.id, prompt: "再查" });
  const resumed = f.threadCalls[1].config as any;
  assert.equal(resumed.web_search, "disabled");
  assert.deepEqual(resumed.mcp_servers.rcodex_web.enabled_tools, ["web_search", "web_fetch"]);
});

test("Codex full 群会话新建和续聊仅免除两个内置群动作的工具弹窗", async t => {
  const root = await fs.mkdtemp(path.join(process.cwd(), ".botgroup-mcp-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { manager, sessionStore, threadCalls, threadMethods, turnCalls } = createAssistantManager(root);
  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://127.0.0.1/internal/botgroup-action-tools" });
  const context = {
    groupId: "group", botId: "lead", members: [], nameByBotId: new Map<string, string>(),
    allowDelegate: true, allowAskUser: true,
  };
  // 只有交付物写权限的群成员即便使用 full，也仍受 workspace-write 限制。
  const sandbox = { sandboxEnforceWorkspaceWrite: true, sandboxWritableRoots: [root] };
  const start = (permissionMode: "full" | "ask" | "auto") => manager.startSession({
    workspacePath: root, prompt: "协作", runtimeConfig: { permissionMode }, ...sandbox,
  });
  const actionServer = () => {
    const config = threadCalls.at(-1)?.config as {
      mcp_servers?: Record<string, Record<string, unknown>>;
    } | undefined;
    return config?.mcp_servers?.rcodex_botgroup;
  };
  const checkFull = () => {
    assert.equal(threadCalls.at(-1)?.approvalPolicy, "never");
    assert.equal(turnCalls.at(-1)?.approvalPolicy, "never");
    assert.equal(threadCalls.at(-1)?.sandbox, "workspace-write");
    assert.deepEqual(turnCalls.at(-1)?.sandboxPolicy, {
      type: "workspaceWrite", writableRoots: [root], networkAccess: false,
      excludeTmpdirEnvVar: false, excludeSlashTmp: false,
    });
    const server = actionServer();
    assert.ok(server);
    assert.equal(server.default_tools_approval_mode, undefined);
    assert.deepEqual(server.tools, {
      botgroup_delegate: { approval_mode: "approve" },
      botgroup_ask_user: { approval_mode: "approve" },
    });
  };
  const { sessionId } = await policy.run(context, undefined, async () => {
    const session = await start("full");
    checkFull();
    return { sessionId: session.id };
  });
  sessionStore.updateSession(sessionId, s => ({ ...s, status: "completed", activeTurnId: undefined }));
  await policy.run(context, sessionId, async () => {
    await manager.continueSession({ sessionId, prompt: "继续", ...sandbox });
    assert.equal(threadMethods.at(-1), "thread/resume");
    checkFull();
    return { sessionId };
  });
  await start("full");
  assert.equal(actionServer(), undefined);
  for (const mode of ["ask", "auto"] as const) {
    await policy.run(context, undefined, async () => {
      const session = await start(mode);
      assert.equal(threadCalls.at(-1)?.approvalPolicy, "on-request");
      const server = actionServer();
      assert.ok(server);
      assert.equal(server.tools, undefined);
      assert.equal(server.default_tools_approval_mode, undefined);
      return { sessionId: session.id };
    });
  }
});

test("MCP 工具请求逐次进入审批列表，原生撤回和拒绝不结束整轮", async t => {
  const root = await fs.mkdtemp(path.join(process.cwd(), ".mcp-approval-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const f = createAssistantManager(root);
  const s = await f.manager.startSession({ workspacePath: root, prompt: "测试工具审批" });
  const events: string[] = [];
  f.manager.onSessionEvent(event => events.push(event.type));
  const request = (id: number, patch = {}) => f.emitServerRequest({
    id, method: "mcpServer/elicitation/request",
    params: {
      threadId: s.providerSessionId, turnId: s.activeTurnId, mode: "form", serverName: "rcodex_botgroup",
      _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "botgroup_delegate", tool_params: { key: "private-marker" } },
      requestedSchema: { type: "object", properties: {} }, ...patch,
    },
  });
  const pending = () => f.manager.listApprovals(s.id).filter(a => a.status === "pending");
  request(0);
  request(0);
  assert.equal(pending().length, 1);
  const a = pending()[0];
  assert.match(a.summary, /rcodex_botgroup.*botgroup_delegate/);
  assert.ok(!JSON.stringify(a).includes("private-marker"));
  assert.ok(events.includes("approval-requested"));
  assert.equal(f.sessionStore.getSessionById(s.id)?.status, "waiting-approval");
  const { Readable } = await import("node:stream");
  const { handleSessionControlRoutes } = await import("./routes/session-control-routes.js");
  let status = 0;
  let code = "";
  await handleSessionControlRoutes({
    method: "POST", url: `/sessions/${s.id}/approvals/${a.id}/resolve`,
    req: Readable.from(['{"decision":"always"}']),
    res: {
      writeHead(value: number) { status = value; },
      end(body: Buffer) { code = JSON.parse(body.toString()).error; },
    },
  } as never, { sessionManager: f.manager } as never);
  assert.equal(status, 409);
  assert.equal(code, "approval_decision_not_supported");
  assert.equal(pending().length, 1);
  assert.equal(f.responses.length, 0);
  await Promise.all([f.manager.resolveApproval(s.id, a.id, "approved"), f.manager.resolveApproval(s.id, a.id, "approved")]);
  assert.deepEqual(f.responses, [{ id: 0, result: { action: "accept", content: {}, _meta: null } }]);
  request(1);
  assert.equal(pending().length, 1);
  await f.manager.resolveApproval(s.id, pending()[0].id, "rejected");
  assert.equal(f.sessionStore.getSessionById(s.id)?.status, "running");
  assert.deepEqual(f.responses[1], { id: 1, result: { action: "decline", content: null, _meta: null } });
  request(2);
  request(6);
  f.emitNotification({ method: "serverRequest/resolved", params: { threadId: s.providerSessionId, requestId: 2 } });
  assert.equal(pending().length, 1);
  assert.equal(f.sessionStore.getSessionById(s.id)?.status, "waiting-approval");
  f.emitNotification({ method: "serverRequest/resolved", params: { threadId: s.providerSessionId, requestId: 6 } });
  assert.equal(pending().length, 0);
  request(3, { mode: "url" });
  request(4, { threadId: "unknown" });
  request(7, { threadId: undefined });
  request(5, { requestedSchema: { type: "object", properties: { name: { type: "string" } } } });
  assert.deepEqual(f.responses.slice(2).map(r => r.result.action), ["decline", "decline", "decline", "decline"]);
  assert.equal(pending().length, 0);
});

test("MCP 工具请求在途撤回后回包失败也要清卡，未撤回的失败可重试", async t => {
  const root = await fs.mkdtemp(path.join(process.cwd(), ".mcp-approval-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const f = createAssistantManager(root);
  const s = await f.manager.startSession({ workspacePath: root, prompt: "测试撤回" });
  const resolved: string[] = [];
  f.manager.onSessionEvent(event => {
    if (event.type === "approval-resolved") resolved.push(event.payload.approval.id);
  });
  const request = (id: number) => {
    f.emitServerRequest({ id, method: "mcpServer/elicitation/request", params: {
      threadId: s.providerSessionId, turnId: s.activeTurnId, mode: "form", serverName: "fixture",
      _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "hello" },
      requestedSchema: { type: "object", properties: {} },
    } });
  };
  request(1);
  request(2);
  const [first, second] = f.manager.listApprovals(s.id);
  f.appServerClient.respond = async () => { throw new Error("disconnected"); };
  await assert.rejects(f.manager.resolveApproval(s.id, first.id, "approved"), /disconnected/);
  assert.equal(f.approvalStore.getApprovalById(first.id)?.status, "pending");
  f.appServerClient.respond = async requestId => {
    f.emitNotification({ method: "serverRequest/resolved", params: { threadId: s.providerSessionId, requestId } });
    if (requestId !== second.backendRequestId) throw new Error("disconnected");
  };
  await assert.rejects(f.manager.resolveApproval(s.id, first.id, "approved"), /disconnected/);
  assert.equal(f.approvalStore.getApprovalById(first.id)?.status, "rejected");
  assert.equal(f.approvalStore.getApprovalById(first.id)?.decisionNote, "native-request-closed");
  assert.equal(f.sessionStore.getSessionById(s.id)?.status, "waiting-approval");
  await f.manager.resolveApproval(s.id, second.id, "approved");
  assert.equal(f.approvalStore.getApprovalById(second.id)?.status, "approved");
  assert.equal(f.sessionStore.getSessionById(s.id)?.status, "running");
  request(3);
  const last = f.manager.listApprovals(s.id).find(a => a.status === "pending")!;
  await assert.rejects(f.manager.resolveApproval(s.id, last.id, "approved"), /disconnected/);
  assert.equal(f.approvalStore.getApprovalById(last.id)?.status, "rejected");
  assert.equal(f.sessionStore.getSessionById(s.id)?.status, "running");
  assert.deepEqual(resolved, [first.id, second.id, last.id]);
});

import { isVisibleUserSession, isUserArchivedSession } from "./session.js";
import { parseStartSessionBody } from "./session-create-request.js";
import { validateAttachmentsForSession } from "./routes/session-attachment-helpers.js";
import { holdAttachmentUpload } from "./attachment-chunked-upload.js";
import { createSessionTitle } from "./session/session-runtime-config.js";

async function draftImage(session: RemoteSession) {
  const relativePath = ".rcodex/attachments/" + session.id + "/a.png";
  const absolutePath = path.join(session.assistantWorkspacePath || session.workspacePath, relativePath);
  await fs.mkdir(path.dirname(absolutePath), {recursive:true});
  const bytes = Buffer.from("89504e470d0a1a0a", "hex");
  await fs.writeFile(absolutePath, bytes);
  return {id:"a",kind:"image" as const,originalName:"报价.png",absolutePath,relativePath,size:bytes.length,mimeType:"image/png"};
}

test("暂存首轮：同键复用、隐身、并发互斥、失败保图、跨会话拒绝和重试", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"draft-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const options = {allowedPaths:root,startTurnError:new Error("startup-error") as Error|undefined};
  const {manager,threadCalls,turnCalls} = createAssistantManager(root,options);
  const events: ServerMessage[] = [];
  manager.onSessionEvent(e=>events.push(e));
  assert.throws(()=>parseStartSessionBody({workspacePath:root,prompt:""}),/prompt_required/);
  const request = parseStartSessionBody({workspacePath:root,clientRequestId:"one",deferFirstTurn:true,hasAttachments:true});
  const [draft, same] = await Promise.all([manager.startSession(request), manager.startSession(request)]);
  assert.equal(same.id,draft.id);
  assert.equal(threadCalls.length,0);
  assert.ok(!isVisibleUserSession(draft) && !isUserArchivedSession(draft));
  const image = await draftImage(draft);
  assert.throws(()=>validateAttachmentsForSession({...draft,id:"other"},[image],null as never),/attachment/);
  const input = {sessionId:draft.id,prompt:"",attachments:[image]};
  await assert.rejects(manager.continueSession(input),/startup-error/);
  assert.equal(manager.getSessionById(draft.id)?.status,"idle");
  assert.equal(events.length,0);
  await fs.access(image.absolutePath);
  options.startTurnError = undefined;
  const started = manager.continueSession(input);
  await assert.rejects(manager.continueSession(input),SessionBusyError);
  const live = await started;
  assert.equal(live?.id,draft.id);
  assert.equal(live?.title,"图片 · 报价");
  assert.equal(live?.pendingFirstTurn,undefined);
  assert.deepEqual(turnCalls.at(-1)?.attachments,[image]);
  assert.equal(events.filter(e=>e.type==="session-started").length,1);
  assert.deepEqual(events.filter(e=>e.type==="session-user-input").map(e=>e.payload),[input]);
  assert.equal(createSessionTitle({...input,attachments:[image,image]}),"图片对话（2 张）");
  assert.equal(createSessionTitle({...input,attachments:[{...image,originalName:"IMG_123.png"}]}),"图片对话");
  assert.equal(createSessionTitle({...input,prompt:"分析"}),"分析");
});

test("暂存首轮：容量淘汰、切换工作区、恢复过期清理保护上传",async t=>{
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"draft-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {manager,sessionStore}=createAssistantManager(root,{allowedPaths:root});
  const req={workspacePath:root,prompt:"",deferFirstTurn:true,clientRequestId:"same"};
  await assert.rejects(manager.startSession({...req,workspacePath:path.dirname(root)}),/workspace_not_allowed/);
  const first=await manager.startSession(req);
  const second=await manager.startSession({...req,workspacePath:path.join(root,"b")});
  assert.notEqual(first.id,second.id);
  assert.equal(manager.getSessionById(first.id),undefined);
  const release=holdAttachmentUpload(second.id);
  t.after(release);
  sessionStore.updateSession(second.id,s=>({...s,draftExpiresAt:new Date(0).toISOString()}));
  for(let i=0;i<21;i++) await manager.startSession({...req,clientRequestId:String(i)});
  assert.equal(sessionStore.listSessions().length,20);
  assert.equal(manager.listSessions().length,0);
  assert.ok(manager.getSessionById(second.id));
  release();
  await manager.restorePersistedSessions();
  assert.equal(manager.getSessionById(second.id),undefined);
  assert.equal(sessionStore.listSessions().length,19);
});

for (const provider of ["claude-code","pi-agent","deepseek-harness","antigravity","deveco-code","openai-compatible"] as const) {
  test("暂存首轮：固定 ID 与真实图片 "+provider,async t=>{
    const root = await fs.mkdtemp(path.join(os.tmpdir(),"draft-"));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const api = provider === "openai-compatible";
    const config = {id:"test-provider",type:provider,enabled:true,displayName:provider,models:["test"],defaultModel:"test",
      baseUrl:"https://provider.invalid/v1", apiKey:"test"};
    const resolved = {config,displayName:provider,sessionProvider:api?"codex":provider};
    const calls: any[] = [];
    const client = {onEvent:()=>()=>{},labelForModel:()=>undefined,deleteSession:()=>{},
      startTurn:async (input:any)=>{
        calls.push(input);
        const turn={activeTurnId:"one",turnId:"one",providerSessionId:"native"};
        await input.onBind?.(turn);
        input.onReady?.(turn);
        return turn;
      }};
    const {manager}=createAssistantManager(root,{
      allowedPaths:root,piClient:client as never,claudeClient:client as never,deepseekClient:client as never,
      acpClient:client as never,
      providerResolver:{resolveForStart:()=>resolved,resolveBound:()=>resolved,resolveForExistingSession:()=>resolved} as never,
      assistantApiFetch:async(_url,init)=>{
        calls.push(init?.body);
        return new Response('data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n');
      },
    });
    const events:ServerMessage[]=[];
    manager.onSessionEvent(e=>events.push(e));
    const draft=await manager.startSession({prompt:"",deferFirstTurn:true,workspacePath:root,
      sessionType:api?"assistant":"development",providerConfigId:config.id});
    assert.equal(calls.length,0);
    const image=await draftImage(draft);
    const input={sessionId:draft.id,prompt:"",attachments:[image]};
    const live=await manager.continueSession(input);
    assert.equal(live?.id,draft.id);
    assert.equal(live?.title,"图片 · 报价");
    if(api) await manager.waitForSessionTerminal(draft.id,2000);
    assert.equal(calls.length,1);
    if(api) assert.match(calls[0],/input_image/);
    else if(provider==="claude-code") assert.match(calls[0].prompt,/a\.png/);
    else if(provider==="deepseek-harness") assert.equal(calls[0].content[1].type,"image");
    else assert.deepEqual(calls[0].attachments,[image]);
    assert.deepEqual(events.filter(e=>e.type==="session-user-input").map(e=>e.payload),[input]);
    assert.equal(events.filter(e=>e.type==="session-started").length,1);
  });
}

test("暂存首轮：路由拦截空输入和非法操作，分片落盘图片可直接激活",async t=>{
  const {Readable}=await import("node:stream");
  const {handleSessionActionRoutes}=await import("./routes/session-action-routes.js");
  const {ChunkedAttachmentUploadStore,hasAttachmentUpload}=await import("./attachment-chunked-upload.js");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"draft-http-"));
  const store=new ChunkedAttachmentUploadStore();
  t.after(async()=>{await store.dispose();await fs.rm(root,{recursive:true,force:true});});
  const {manager,turnCalls}=createAssistantManager(root,{allowedPaths:root});
  const post=async(url:string,body:unknown)=>{
    let status=0;
    let data:any;
    const res={writeHead(code:number){status=code;},end(buf:Buffer){data=JSON.parse(buf.toString());}};
    await handleSessionActionRoutes({req:Readable.from([JSON.stringify(body)]),res,url,method:"POST"} as never,
      {sessionManager:manager,allowedFilesystemRoots:[root]} as never);
    return {status,...data};
  };
  const args={deferFirstTurn:true,workspacePath:root,clientRequestId:"repeat"};
  assert.equal((await post("/sessions",{...args,clientRequestId:"a".repeat(129)})).status,400);
  const {session}=await post("/sessions",args);
  const prefix="/sessions/"+session.id+"/";
  for(const action of ["interrupt","steer","branch","fork"]) {
    assert.equal((await post(prefix+action,{})).error,"session_pending_first_turn");
  }
  assert.equal((await post(prefix+"turns",{prompt:""})).error,"prompt_required");
  const chunk=Buffer.from("89504e470d0a1a0a","hex");
  const {uploadId}=await store.initUpload({session,fileName:"clipboard.png",size:chunk.length,mimeType:"image/png",
    directory:path.join(root,".rcodex","attachments",session.id)});
  assert.ok(hasAttachmentUpload(session.id));
  await store.writeChunk({sessionId:session.id,uploadId,index:0,chunk});
  const file=await store.completeUpload({sessionId:session.id,uploadId});
  assert.equal(hasAttachmentUpload(session.id),false);
  const updated=await post("/sessions",{...args,title:"指定标题"});
  assert.equal(updated.session.id,session.id);
  const response=await post(prefix+"turns",{prompt:"",attachments:[file]});
  assert.equal(response.status,200,JSON.stringify(response));
  assert.equal(response.session.title,"指定标题");
  assert.equal(turnCalls.length,1);
});

test("助手通用文件：首轮、插话、续聊传递附件路径，仍拒绝跨会话和工作区引用", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "assistant-doc-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const {manager, sessionStore, turnCalls, steerCalls} = createAssistantManager(root);
  const draft = await manager.startSession({sessionType:"assistant", deferFirstTurn:true, prompt:""});
  const runtime = new AssistantSessionRuntime(root);
  const relativePath = ".rcodex/attachments/" + draft.id + "/notes.txt";
  const absolutePath = path.join(await runtime.ensureAttachmentDirectory(draft.id), "notes.txt");
  await fs.writeFile(absolutePath, "abc");
  const file = {kind:"file" as const, id:"doc", originalName:"notes.txt", size:3, mimeType:"text/plain", absolutePath, relativePath};
  const input = {sessionId:draft.id, prompt:"", attachments:[file]};
  assert.throws(() => validateAttachmentsForSession({...draft,id:"other"}, [file], runtime), /attachment/);
  assert.throws(() => validateAttachmentsForSession(draft, [{...file, extractedTextAbsolutePath:path.join(root,"bad"),
    extractedTextRelativePath:"../bad"}], runtime), /attachment|path/);
  const refs = [{name:"a",path:"a",size:1,modifiedAt:new Date().toISOString()}];
  await assert.rejects(manager.continueSession({...input,workspaceFileRefs:refs}), /assistant_workspace_reference_unsupported/);
  await manager.continueSession(input);
  assert.ok(String(turnCalls[0]?.prompt).includes(relativePath));
  await assert.rejects(manager.steerSession({...input,prompt:"检查",workspaceFileRefs:refs}), /assistant_workspace_reference_unsupported/);
  await manager.steerSession({...input,prompt:"检查"});
  assert.ok(String(steerCalls[0]?.[2]).includes(relativePath));
  sessionStore.updateSession(draft.id, s => ({...s,status:"completed",activeTurnId:undefined}));
  await manager.continueSession({...input,prompt:"继续"});
  assert.ok(String(turnCalls[1]?.prompt).includes(relativePath));
});

test("PATROL-40：非 mcp_tool_call 的 elicitation 表单/URL 映射为 input-request 并可提交；未知 serverRequest 显式拒绝", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "patrol40-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const f = createAssistantManager(root);
  const s = await f.manager.startSession({ workspacePath: root, prompt: "测试提问映射" });
  const events: string[] = [];
  f.manager.onSessionEvent((e) => events.push(e.type));

  // 1. 普通非空表单 elicitation/request -> input-requested
  f.emitServerRequest({
    id: 101,
    method: "mcpServer/elicitation/request",
    params: {
      threadId: s.providerSessionId,
      turnId: s.activeTurnId,
      mode: "form",
      message: "请选择目标环境",
      requestedSchema: {
        type: "object",
        properties: {
          env: { type: "string", title: "环境", oneOf: [{ const: "prod", title: "生产" }, { const: "staging", title: "预发" }] },
        },
        required: ["env"],
      },
    },
  });
  const formReq = f.manager.listInputRequests(s.id).find((r) => r.backendRequestId === 101);
  assert.ok(formReq, "非空表单 elicitation 必须生成 input-request");
  assert.equal(formReq.transport, "codex-elicitation");
  assert.ok(events.includes("input-requested"));
  assert.equal(f.sessionStore.getSessionById(s.id)?.status, "waiting-approval");

  await f.manager.resolveInputRequest(s.id, formReq.id, { [formReq.questions[0]!.id]: ["生产"] });
  assert.deepEqual(f.responses.at(-1), { id: 101, result: { action: "accept", content: { env: "prod" }, _meta: null } });
  assert.equal(f.sessionStore.getSessionById(s.id)?.status, "running");

  // 2. 普通 URL elicitation/request -> input-requested，取消回 decline
  f.emitServerRequest({
    id: 102,
    method: "mcpServer/elicitation/request",
    params: {
      threadId: s.providerSessionId,
      turnId: s.activeTurnId,
      mode: "url",
      url: "https://example.com/auth",
      message: "请完成授权",
    },
  });
  const urlReq = f.manager.listInputRequests(s.id).find((r) => r.backendRequestId === 102);
  assert.ok(urlReq, "URL elicitation 必须生成 input-request");
  await f.manager.resolveInputRequest(s.id, urlReq.id, {}, { cancel: true });
  assert.deepEqual(f.responses.at(-1), { id: 102, result: { action: "decline", content: null, _meta: null } });

  // 3. 未知 serverRequest（已知会话 & 未知会话）必须显式回包拒绝，严禁静默挂死
  f.emitServerRequest({ id: 103, method: "item/futureUnknown/ask", params: { threadId: s.providerSessionId } });
  f.emitServerRequest({ id: 104, method: "item/futureUnknown/ask", params: { threadId: "unknown-thread" } });
  assert.deepEqual(f.responses.slice(-2), [
    { id: 103, result: { decision: "decline" } },
    { id: 104, result: { decision: "decline" } },
  ]);
});

test("PATROL-51：listImportableThreads 兼容返回 threadId；/sessions/import 兼容 id/threadId trim 与 async", async () => {
  const manager = new CodexSessionManager(
    loadGatewayConfig({}),
    new SessionStore([]),
    new ApprovalStore(),
    new InputRequestStore(),
    new SessionHistoryStore(),
    {
      listThreads: async () => [],
      onNotification: () => () => {},
      onServerRequest: () => () => {},
      onReset: () => () => {},
      onStatus: () => () => {},
      onDisconnected: () => () => {},
      onServerExit: () => () => {},
    } as never,
    undefined,
    undefined,
    undefined,
    {
      listLocalArchiveThreads: async () => [
        {
          id: "thread-codex-1",
          provider: "codex",
          title: "历史会话",
          preview: "内容",
          workspacePath: "/work/demo",
          createdAt: "2026-12-23T00:00:00.000Z",
          updatedAt: "2026-12-23T01:00:00.000Z",
          hasReplayableHistory: true,
        },
      ],
      listImportableThreads: async () => [],
    } as never,
    { listImportableThreads: async () => [] } as never,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { antigravityImportService: { listImportableThreads: async () => [] } as never },
  );
  const listed = await manager.listImportableThreads();
  assert.equal(listed[0]?.id, "thread-codex-1");
  assert.equal(listed[0]?.threadId, "thread-codex-1");

  const { Readable } = await import("node:stream");
  const { handleSessionActionRoutes } = await import("./routes/session-action-routes.js");
  const importedCalls: Array<{ threadId: string; provider: string }> = [];
  const asyncCalls: Array<{ threadId: string; provider: string }> = [];
  const callRoute = async (body: unknown) => {
    let statusCode = 0;
    let payload: Record<string, unknown> = {};
    const res = {
      setHeader() {},
      writeHead(code: number) { statusCode = code; },
      end(chunk: Buffer) { payload = JSON.parse(chunk.toString("utf8")); },
    };
    await handleSessionActionRoutes(
      {
        req: Readable.from([JSON.stringify(body)]),
        res,
        method: "POST",
        url: "/sessions/import",
      } as never,
      {
        sessionManager: {
          importSession: async (input: { threadId: string; provider: string }) => {
            importedCalls.push(input);
            return { id: input.threadId };
          },
        },
        sessionImportJobService: {
          create: (input: { threadId: string; provider: string }) => {
            asyncCalls.push(input);
            return { id: "job-1", threadId: input.threadId };
          },
        },
        allowedFilesystemRoots: ["/work"],
      } as never,
    );
    return { statusCode, payload };
  };

  const badBlank = await callRoute({ threadId: "   ", provider: "codex" });
  assert.equal(badBlank.statusCode, 400);
  assert.equal(badBlank.payload.message, "需要提供 threadId");

  const byId = await callRoute({ id: "  thread-from-id  ", provider: "codex" });
  assert.equal(byId.statusCode, 200);
  assert.deepEqual(importedCalls.at(-1)?.threadId, "thread-from-id");

  const byAsync = await callRoute({ id: "thread-async-1", provider: "codex", async: true });
  assert.equal(byAsync.statusCode, 202);
  assert.equal(asyncCalls.at(-1)?.threadId, "thread-async-1");
});
