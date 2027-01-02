import { webCapabilities } from "../../provider-web-search-probe.js";
import { webThreadConfig } from "../../web-tools/web-tool-policy.js";
import {
  actionMcpServers,
  RCODEX_BOTGROUP_MCP_SERVER_NAME,
} from "../../botgroup/botgroup-action-tool-policy.js";
import { randomUUID } from "node:crypto";
import {
  CodexAppServerTransientError,
  codexPermissionSettingsForMode,
} from "../../codex-app-server-client.js";
import {
  gatewayMemoryReference,
  memoryTurnContext,
  prepareGatewayMemory,
} from "../../gateway-memory-runtime.js";
import { MAX_PROVIDER_CONFIGS, type StoredProviderConfig } from "../../provider-config.js";
import { rcodexScheduleDeveloperInstructions } from "../../schedule-skill-policy.js";
import type { MemoryScopeContext } from "../../memory-bridge/memory-bridge-types.js";
import { isBrowserToolEligibleStart, type BrowserToolScopeContext } from "../../computer-use/browser-tool-policy.js";
import {
  sessionTypeOf,
  type RemoteSession,
  type SessionMemoryMode,
  type SessionPermissionMode,
  type SessionType,
} from "../../session.js";
import { SessionBranchError } from "../../session-branch.js";
import {
  copyAssistantBranchFiles,
  remapAssistantBranchPaths,
} from "../../session-branch-files.js";
import { copyBranchHistory, type BranchHistoryResult } from "../../session-branch-history.js";
import { recoverCodexBranchTurn } from "../../session-branch-recovery.js";
import { normalizeWorkspacePath } from "../../workspace-path.js";
import type { SessionManagerContext } from "../session-manager-context.js";
import type {
  CodexExecutionContext,
  ForkSessionRequest,
} from "../session-manager-types.js";
import {
  buildForkPrompt,
  compactErrorMessage,
} from "../session-payload-helpers.js";
import {
  activePermissionProfileId,
  assertServiceTierSupported,
  codexProviderName,
  getProviderSessionId,
  isMissingActiveTurnError,
  isTerminalSessionStatus,
  mergeRuntimeConfig,
  normalizeLatestPrompt,
  nowIso,
} from "../session-runtime-config.js";

/**
 * Codex 原生线程操作服务：
 * 负责执行上下文装配（含助手权限 profile）、记忆模式同步、分叉/分支与已启动轮次取消。
 */
export class CodexSessionOps {
  constructor(private readonly ctx: SessionManagerContext) {}

  async resolveExecutionContext(input: {
    providerConfigId?: string;
    providerConfig?: StoredProviderConfig;
    sessionType: SessionType;
    sessionId: string;
    workspacePath?: string;
    permissionMode?: SessionPermissionMode;
    prompt: string;
    forceRefresh?: boolean;
    scheduleToolsEnabled?: boolean;
    memoryToolsEnabled?: boolean;
    memoryContext?: MemoryScopeContext;
    internalOrigin?: RemoteSession["internalOrigin"];
    scheduleId?: string;
    scheduleRunId?: string;
    browserToolsEnabled?: boolean;
    browserContext?: BrowserToolScopeContext;
    hiddenInstructions?: string;
    sandboxWritableRoots?: string[];
    sandboxEnforceWorkspaceWrite?: boolean;
  }): Promise<CodexExecutionContext> {
    const scheduleToolsEnabled = Boolean(this.ctx.scheduleToolPolicy)
      && input.scheduleToolsEnabled !== false;
    const scheduleDeveloperInstructions = scheduleToolsEnabled
      ? rcodexScheduleDeveloperInstructions(input.sessionType, input.prompt)
      : undefined;
    const extraDeveloperInstructions = [
      input.hiddenInstructions?.trim(),
      scheduleDeveloperInstructions,
    ].filter(Boolean).join("\n\n") || undefined;
    const routeWeb = (config: Record<string, unknown>) => {
      const provider = input.providerConfig;
      return provider?.type === "openai-compatible"
        ? webThreadConfig(config, provider, webCapabilities(this.ctx.config.dataDir), input.sessionId)
        : config;
    };
    if (input.sessionType === "assistant") {
      this.ctx.assertAssistantSessionSupported();
      const workspacePath = this.ctx.assistantSessionRuntime.workspacePath(
        input.sessionId,
      );
      let policyService = this.ctx.assistantSessionPolicyService;
      if (input.providerConfigId && this.ctx.providerPolicyFactory) {
        let providerService = this.ctx.providerPolicyServices.get(input.providerConfigId);
        if (!providerService) {
          providerService = this.ctx.providerPolicyFactory(input.providerConfigId);
          this.ctx.providerPolicyServices.set(input.providerConfigId, providerService);
          if (this.ctx.providerPolicyServices.size > MAX_PROVIDER_CONFIGS) {
            this.ctx.providerPolicyServices.delete(
              this.ctx.providerPolicyServices.keys().next().value!,
            );
          }
        }
        policyService = providerService;
      }
      const assistantPolicy = await policyService.buildPolicy({
        workspacePath,
        prompt: input.prompt,
        forceRefresh: input.forceRefresh,
      });
      const config = this.ctx.scheduleToolPolicy?.mergeThreadConfig(
        input.sessionId,
        assistantPolicy.config,
        scheduleToolsEnabled,
      ) ?? assistantPolicy.config;
      return {
        workspacePath,
        assistantPolicy,
        threadPermissionOptions: {
          permissions: assistantPolicy.permissionProfile,
          // 空 environments 让纯对话会话不挂载本地执行环境。
          environments: [],
          runtimeWorkspaceRoots: assistantPolicy.runtimeWorkspaceRoots,
          baseInstructions: assistantPolicy.baseInstructions,
          developerInstructions: extraDeveloperInstructions
            ? `${assistantPolicy.developerInstructions}\n${extraDeveloperInstructions}`
            : assistantPolicy.developerInstructions,
          config: routeWeb(config),
        },
        turnPermissionOptions: {
          // 每轮重复声明，确保旧线程恢复后也不会回落到 local 环境。
          environments: [],
          runtimeWorkspaceRoots: assistantPolicy.runtimeWorkspaceRoots,
        },
      };
    }

    const configuredWorkspace = input.workspacePath?.trim();
    if (!configuredWorkspace) {
      throw new Error("workspace_required");
    }
    const workspacePath = normalizeWorkspacePath(configuredWorkspace);
    const permissionMode = input.permissionMode ?? "ask";
    const normalizedWritableRoots = input.sandboxWritableRoots
      ?.map((root) => root.trim())
      .filter(Boolean)
      .map((root) => normalizeWorkspacePath(root));
    const permissionSettings = codexPermissionSettingsForMode(
      permissionMode,
      workspacePath,
      normalizedWritableRoots?.length || input.sandboxEnforceWorkspaceWrite
        ? {
            writableRoots: normalizedWritableRoots,
            enforceWorkspaceWrite: input.sandboxEnforceWorkspaceWrite,
          }
        : undefined,
    );
    const baseThreadConfig = this.ctx.scheduleToolPolicy?.mergeThreadConfig(
      input.sessionId,
      {},
      scheduleToolsEnabled,
    ) ?? {};
    const memoryMergedThreadConfig = this.ctx.memoryToolPolicy && input.memoryToolsEnabled === true
      ? this.ctx.memoryToolPolicy.mergeThreadConfig(
          input.sessionId,
          baseThreadConfig,
          true,
          input.memoryContext,
        )
      : baseThreadConfig;
    const browserEligible = input.browserToolsEnabled ?? isBrowserToolEligibleStart({
      internalOrigin: input.internalOrigin,
      scheduleId: input.scheduleId,
      scheduleRunId: input.scheduleRunId,
    });
    const browserMergedThreadConfig = this.ctx.browserToolPolicy && browserEligible
      ? await this.ctx.browserToolPolicy.mergeThreadConfig(
          input.sessionId,
          memoryMergedThreadConfig,
          true,
          input.browserContext,
        )
      : memoryMergedThreadConfig;
    const capabilityInjector =
      this.ctx.runtimeCapabilityAggregator ?? this.ctx.userPluginManager;
    const pluginConfig = capabilityInjector
      ? capabilityInjector.mergeCodexThreadConfig(browserMergedThreadConfig)
      : browserMergedThreadConfig;
    const actionServer = actionMcpServers(input.sessionId)[RCODEX_BOTGROUP_MCP_SERVER_NAME];
    const mergedThreadConfig = routeWeb(actionServer ? {
      ...pluginConfig,
      mcp_servers: {
        ...(pluginConfig.mcp_servers as Record<string, unknown>),
        // full 下 never 无法弹窗。仅对本轮绑定的内置工具免弹，动作仍由 Gateway 鉴权和仲裁。
        [RCODEX_BOTGROUP_MCP_SERVER_NAME]: permissionMode === "full" ? {
          ...actionServer,
          tools: {
            botgroup_delegate: { approval_mode: "approve" },
            botgroup_ask_user: { approval_mode: "approve" },
          },
        } : actionServer,
      },
    } : pluginConfig);
    return {
      workspacePath,
      permissionMode,
      threadPermissionOptions: {
        approvalPolicy: permissionSettings.approvalPolicy,
        approvalsReviewer: permissionSettings.approvalsReviewer,
        sandbox: permissionSettings.sandbox,
        developerInstructions: extraDeveloperInstructions,
        config: Object.keys(mergedThreadConfig).length > 0 ? mergedThreadConfig : undefined,
      },
      turnPermissionOptions: {
        approvalPolicy: permissionSettings.approvalPolicy,
        approvalsReviewer: permissionSettings.approvalsReviewer,
        sandboxPolicy: permissionSettings.sandboxPolicy,
      },
    };
  }

  async applyMemoryModeBestEffort(
    threadId: string,
    mode: SessionMemoryMode,
    signal?: AbortSignal,
  ): Promise<void> {
    if (typeof this.ctx.appServerClient.setThreadMemoryMode !== "function") {
      return;
    }
    if (this.ctx.appliedMemoryModesByThreadId.get(threadId) === mode) {
      return;
    }

    try {
      await this.ctx.appServerClient.setThreadMemoryMode(threadId, mode, { signal });
      this.ctx.appliedMemoryModesByThreadId.set(threadId, mode);
    } catch (error) {
      // Memory 是附加能力，应用默认值失败不能阻断会话主流程。
      console.warn(
        `[gateway] Codex 会话 ${threadId} 应用记忆模式失败：${compactErrorMessage(error)}`,
      );
    }
  }

  async cancelStartedTurn(
    sessionId: string,
    threadId: string,
    confirmedTurnId?: string,
  ): Promise<void> {
    const session = this.ctx.getSessionById(sessionId);
    const turnId = confirmedTurnId ?? session?.activeTurnId;
    if (!turnId) {
      throw new CodexAppServerTransientError(
        "disconnected",
        "尚未确认活动轮次，请稍后检查会话状态",
      );
    }
    try {
      await this.ctx.appServerClient.interruptTurn(threadId, turnId);
    } catch (error) {
      if (!isMissingActiveTurnError(error)) throw error;
    }
    const current = this.ctx.getSessionById(sessionId);
    if (!current || isTerminalSessionStatus(current.status)) return;
    const finishedAt = nowIso();
    const cancelled = this.ctx.sessionStore.updateSession(sessionId, (existing) => ({
      ...existing,
      status: "cancelled",
      activeTurnId: undefined,
      canResume: true,
      resumeStatus: "resumable",
      finishedAt,
      lastTurnFinishedAt: finishedAt,
      lastUpdatedAt: finishedAt,
    }));
    if (cancelled) {
      this.ctx.events.emitSessionStatus(cancelled);
      this.ctx.events.emitSessionFinished(cancelled, 1);
    }
  }

  async forkSession(
    sourceSession: RemoteSession,
    input: ForkSessionRequest,
    providerConfig?: StoredProviderConfig,
    branch?: { sessionId: string; lastTurnId: string; requestedTurnId?: string },
  ): Promise<RemoteSession | undefined> {
    const sourceProviderSessionId = getProviderSessionId(sourceSession);
    const sessionType = sessionTypeOf(sourceSession);
    if (sessionType === "assistant" && input.runtimeConfig?.permissionMode) {
      throw new Error("assistant_permission_fixed");
    }
    const runtimeConfig = mergeRuntimeConfig(
      sourceSession,
      input.runtimeConfig,
    );
    const prompt = branch ? sourceSession.prompt : buildForkPrompt(sourceSession, input.prompt);
    const sessionId = branch?.sessionId ?? randomUUID();
    let assistantWorkspaceCreated = false;
    let branchHistory: BranchHistoryResult | undefined;
    let createdThreadId: string | undefined;
    try {
      let assistantWorkspaceDir: string | undefined;
      if (sessionType === "assistant") {
        assistantWorkspaceDir = await this.ctx.assistantSessionRuntime.ensureWorkspace(sessionId);
        assistantWorkspaceCreated = true;
      }
      const executionContext = await this.resolveExecutionContext({
        providerConfig,
        sessionType,
        providerConfigId: sourceSession.providerConfigId,
        sessionId,
        workspacePath: sourceSession.workspacePath,
        permissionMode: runtimeConfig.permissionMode,
        prompt,
        forceRefresh: sessionType === "assistant",
        scheduleToolsEnabled: sourceSession.scheduleToolsEnabled,
      });
      const workspacePath = executionContext.workspacePath;
      if (branch) {
        const sourceWorkspace = sessionType === "assistant"
          ? this.ctx.assistantSessionRuntime.workspacePath(
              sourceSession.id,
              { existingSession: true, persistedWorkspacePath: sourceSession.assistantWorkspacePath },
            )
          : undefined;
        branchHistory = await copyBranchHistory(
          this.ctx.historyStore,
          sourceSession.id,
          sessionId,
          branch.lastTurnId,
          {
            recoverTurn: (completedItemIds) => recoverCodexBranchTurn(
              this.ctx.appServerClient,
              sourceProviderSessionId,
              sourceSession.id,
              branch.lastTurnId,
              completedItemIds,
            ),
            transform: sourceWorkspace
              ? (event) => remapAssistantBranchPaths(event, sourceWorkspace, workspacePath)
              : undefined,
          },
        );
        if (sourceWorkspace) {
          await copyAssistantBranchFiles(sourceWorkspace, workspacePath);
          executionContext.threadPermissionOptions.developerInstructions = [
            executionContext.threadPermissionOptions.developerInstructions,
            `此会话继承了历史上下文和工作文件。历史中的工作目录 ${JSON.stringify(sourceWorkspace)} 现在对应 ${JSON.stringify(workspacePath)}，访问历史文件时使用新目录。`,
          ].filter(Boolean).join("\n");
        }
      }
      await assertServiceTierSupported(
        this.ctx.runtimeModelCapabilities,
        "codex",
        runtimeConfig.model ?? sourceSession.modelLabel,
        runtimeConfig.serviceTier,
        sourceSession.providerConfigId,
      );
      const forkResponse = await this.ctx.appServerClient.forkThread(
        sourceProviderSessionId,
        {
          ...(branch ? { lastTurnId: branch.lastTurnId } : {}),
          cwd: workspacePath,
          providerConfigId: sourceSession.providerConfigId,
          ...(sourceSession.codexAccountId ? { codexAccountId: sourceSession.codexAccountId } : {}),
          ...executionContext.threadPermissionOptions,
          model: runtimeConfig.model,
          modelProvider: codexProviderName(providerConfig),
          serviceTier: runtimeConfig.serviceTier,
        },
      );
      const providerSessionId = forkResponse.thread?.id;
      if (!providerSessionId) {
        if (branch) throw new SessionBranchError("branch_failed", "未能创建独立会话，请重试");
        if (assistantWorkspaceCreated) {
          await this.ctx.assistantSessionRuntime.removeWorkspace(sessionId);
        }
        return undefined;
      }
      if (branch && providerSessionId === sourceProviderSessionId) {
        throw new SessionBranchError("branch_failed", "未能创建独立会话，请重试");
      }
      createdThreadId = providerSessionId;
      if (
        sessionType === "assistant"
        && executionContext.assistantPolicy
        && activePermissionProfileId(forkResponse)
          !== executionContext.assistantPolicy.permissionProfile
      ) {
        throw new Error("assistant_permission_profile_mismatch");
      }

      const memoryMode = sourceSession.memoryMode ?? (sessionType === "assistant"
        ? "enabled"
        : await this.ctx.resolveDefaultSessionMemoryMode(sourceSession.providerConfigId));
      const createdAt = nowIso();
      this.ctx.threadToSessionId.set(providerSessionId, sessionId);
      if (!runtimeConfig.reasoningEffort && this.ctx.appServerClient.updateThreadSettings) {
        await this.ctx.appServerClient.updateThreadSettings(providerSessionId, { reasoningEffort: null });
      }
      await this.applyMemoryModeBestEffort(providerSessionId, memoryMode);
      const session: RemoteSession = {
        id: sessionId,
        sessionType,
        provider: "codex",
        providerConfigId: sourceSession.providerConfigId,
        ...(sourceSession.codexAccountId ? { codexAccountId: sourceSession.codexAccountId } : {}),
        providerDisplayName: sourceSession.providerDisplayName,
        providerSessionId,
        // 分支来源不是运行时迁移历史，不能接管原线程的消息路由。
        pastProviderSessionIds: branch ? [] : [sourceProviderSessionId],
        title: input.title?.trim() || `${sourceSession.displayName || sourceSession.title}${branch ? " · 分支" : "（新会话）"}`,
        latestPrompt: normalizeLatestPrompt(prompt),
        workspacePath: sessionType === "assistant" ? "" : workspacePath,
        ...(assistantWorkspaceDir ? { assistantWorkspacePath: assistantWorkspaceDir } : {}),
        status: branch ? "completed" : "starting",
        canResume: true,
        resumeStatus: "resumable",
        command: `${this.ctx.config.codexCommandDisplay} app-server`,
        args: branch ? ["thread/fork"] : ["thread/fork", "turn/start"],
        prompt: branchHistory?.prompt ?? prompt,
        modelOverride: runtimeConfig.model,
        modelLabel:
          runtimeConfig.model ?? forkResponse.model ?? sourceSession.modelLabel,
        modelProvider:
          codexProviderName(providerConfig)
          ?? forkResponse.modelProvider
          ?? sourceSession.modelProvider,
        reasoningEffort: runtimeConfig.reasoningEffort,
        serviceTier: runtimeConfig.serviceTier ?? undefined,
        permissionMode: executionContext.permissionMode,
        scheduleToolsEnabled: sourceSession.scheduleToolsEnabled !== false,
        memoryMode,
        forkedFromSessionId: sourceSession.id,
        ...(branch ? {
          forkedFromTurnId: branch.lastTurnId,
          forkedFromTitle: sourceSession.displayName || sourceSession.title,
          branchRequestedTurnId: branch.requestedTurnId,
          branchCutoffAt: branchHistory?.cutoffAt,
          lastCompletedTurnId: branch.lastTurnId,
          latestPrompt: normalizeLatestPrompt(branchHistory?.latestPrompt ?? prompt),
        } : {}),
        createdAt,
        lastUpdatedAt: createdAt,
      };

      this.ctx.sessionStore.saveSession(session);
      this.ctx.events.emitSessionStarted(session);
      if (branch) {
        await this.ctx.historyStore.flush(sessionId);
        return session;
      }
      // 自动生成的“继续”及继承历史不构成新的用户观察；只学习显式分叉输入。
      const memoryContext = memoryTurnContext(session, input.prompt ?? "", "codex");
      memoryContext.learningDisabled ||= !input.prompt?.trim();
      const preparedMemory = await prepareGatewayMemory(this.ctx.gatewayMemory, memoryContext);
      const generatedImageSnapshot = this.ctx.generatedImageCollector.snapshot();
      const generatedImageArchiveCursor =
        await this.ctx.generatedImages.captureArchiveCursor(providerSessionId);
      const activeTurnId = await this.ctx.appServerClient.startTurn({
        threadId: providerSessionId,
        prompt,
        gatewayMemoryReference: gatewayMemoryReference(preparedMemory),
        attachments: [],
        cwd: workspacePath,
        ...executionContext.turnPermissionOptions,
        model: runtimeConfig.model,
        reasoningEffort: runtimeConfig.reasoningEffort,
        serviceTier: runtimeConfig.serviceTier,
      });
      this.ctx.generatedImages.rememberSnapshot(
        sessionId,
        activeTurnId,
        generatedImageSnapshot,
      );
      this.ctx.generatedImages.rememberArchiveCursor(
        sessionId,
        activeTurnId,
        generatedImageArchiveCursor,
      );
      this.ctx.events.emitSessionUserInput(sessionId, prompt);
      const runningSession = this.ctx.sessionStore.updateSession(
        sessionId,
        (existingSession) => ({
          ...existingSession,
          status: "running",
          activeTurnId,
          startedAt: nowIso(),
          lastTurnStartedAt: nowIso(),
          lastUpdatedAt: nowIso(),
        }),
      );
      if (runningSession) {
        this.ctx.events.emitSessionStatus(runningSession);
        void this.ctx.refreshSessionModelMetadata(runningSession.id);
        await this.ctx.recordMemoryDelivery(memoryContext, preparedMemory, activeTurnId);
        return this.ctx.getSessionById(sessionId) ?? runningSession;
      }
      return session;
    } catch (error) {
      if (providerConfig?.type === "openai-compatible" && error instanceof Error) {
        webCapabilities(this.ctx.config.dataDir).failure(sessionId, error.message);
      }
      if (this.ctx.getSessionById(sessionId)) {
        this.ctx.deleteSession(sessionId);
      }
      if (assistantWorkspaceCreated) {
        await this.ctx.assistantSessionRuntime.removeWorkspace(sessionId).catch(() => undefined);
      }
      if (branch) {
        await this.ctx.historyStore.flush(sessionId).catch(() => undefined);
        this.ctx.historyStore.delete(sessionId);
        if (createdThreadId) {
          this.ctx.threadToSessionId.delete(createdThreadId);
          await this.ctx.appServerClient.request("thread/archive", { threadId: createdThreadId }).catch(() => undefined);
        }
      }
      throw error;
    }
  }
}
