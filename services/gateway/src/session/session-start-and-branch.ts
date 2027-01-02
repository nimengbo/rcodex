import { SessionBusyError } from "../session-turn-lock.js";
import {
  applyOfficePlanModePrompt,
  beginOfficePlanTurn,
  endOfficePlanTurn,
  OFFICE_PLAN_MODE_PROMPT_INSTRUCTION,
} from "../office/office-plan-mode.js";
import { hasAttachmentUpload } from "../attachment-chunked-upload.js";
import { appendAttachmentPrompt } from "../attachment.js";
import { appendWorkspaceFileReferencePrompt } from "../workspace-file.js";
import { webCapabilities } from "../provider-web-search-probe.js";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isAssistantApiSession } from "../assistant-api-session-service.js";
import { ASSISTANT_GENERIC_HIDDEN_INSTRUCTIONS } from "../assistant-session-policy.js";
import type {
  CodexThreadOptions,
  ThreadStartResponse,
} from "../codex-app-server-client.js";
import {
  gatewayMemoryReference,
  memoryTurnContext,
  prepareGatewayMemory,
} from "../gateway-memory-runtime.js";
import {
  providerCapabilitiesForSessionProvider,
  providerCapabilitiesForType,
} from "../provider-capabilities.js";
import type { OpenAiCompatibleProviderConfig } from "../provider-config.js";
import { resolveProviderModelForStart } from "../provider-model-resolution.js";
import { resolveRcodexScheduleSkill } from "../schedule-skill-policy.js";
import { MAX_FAILOVER_RETRIES_PER_TURN } from "../account-failover-coordinator.js";
import { isBrowserToolEligibleStart } from "../computer-use/browser-tool-policy.js";
import {
  parseSessionType,
  sessionTypeOf,
  type RemoteSession,
} from "../session.js";
import {
  SessionBranchError,
  type BranchSessionRequest,
} from "../session-branch.js";
import {
  copyAssistantBranchFiles,
  remapAssistantBranchPaths,
} from "../session-branch-files.js";
import { copyBranchHistory } from "../session-branch-history.js";
import { prepareWorkspaceDirectory } from "../workspace-directory.js";
import { normalizeWorkspacePath } from "../workspace-path.js";
import type { SessionManagerContext } from "./session-manager-context.js";
import {
  requireProviderSessionAction,
  type ForkSessionRequest,
  type StartSessionRequest,
} from "./session-manager-types.js";
import { buildForkPrompt } from "./session-payload-helpers.js";
import {
  activePermissionProfileId,
  assertServiceTierSupported,
  codexProviderName,
  createSessionTitle,
  getProviderSessionId,
  mergeRuntimeConfig,
  normalizeLatestPrompt,
  normalizeRuntimeConfig,
  nowIso,
  resolveSupportedReasoningEffort,
} from "./session-runtime-config.js";

/**
 * 负责新会话创建（跨多 Provider 分发）、助手直连 API 会话、分支创建与会话重建分叉。
 */
export class SessionStartAndBranchController {
  constructor(private readonly ctx: SessionManagerContext) {}

  collectDrafts(now = Date.now()) {
    const drafts = this.ctx.sessionStore.listDrafts()
      .sort((a,b) => (a.draftExpiresAt ?? "").localeCompare(b.draftExpiresAt ?? ""));
    const free = (s: RemoteSession) => !this.ctx.turnLock.isLocked(s.id) && !hasAttachmentUpload(s.id);
    let count = drafts.length;
    return drafts.filter(s => {
      if (free(s) && (count > 20 || !(Date.parse(s.draftExpiresAt ?? "") > now))) {
        if (this.ctx.deleteSession(s.id)) { count--; return false; }
      }
      return true;
    });
  }

  private async defer(input: StartSessionRequest): Promise<RemoteSession> {
    const sessionType = parseSessionType(input.sessionType);
    const assistant = sessionType === "assistant";
    const provider = input.provider ?? "codex";
    const runtime = normalizeRuntimeConfig(input.runtimeConfig);
    if (provider === "claude-code" && !this.ctx.claudeCodeClient ||
        provider === "pi-agent" && !this.ctx.piAgentClient ||
        provider === "deepseek-harness" && !this.ctx.deepseekHarnessClient)
      throw new Error("provider_unavailable");
    const adapter = this.ctx.runtimeAdapters.get(provider);
    if (this.ctx.runtimeAdapters.isManaged(provider)) {
      if (!adapter || !input.providerConfig?.enabled || input.providerConfig.type !== adapter.providerType)
        throw new Error("provider_unavailable");
      adapter.assertTurnConfig(input);
    } else {
      if (assistant && provider === "codex" && input.providerConfig?.type !== "openai-compatible")
        this.ctx.assertAssistantSessionSupported();
      if (provider === "claude-code" || provider === "pi-agent") {
        if (input.skillName || runtime.permissionMode) throw new Error("unsupported_turn_config");
      }
      if (provider === "deepseek-harness" && runtime.permissionMode === "auto")
        throw new Error("unsupported_permission_mode");
      runtime.reasoningEffort = await resolveSupportedReasoningEffort(this.ctx.runtimeModelCapabilities,
        provider, runtime.model, runtime.reasoningEffort, true, input.providerConfigId, !assistant);
      await assertServiceTierSupported(this.ctx.runtimeModelCapabilities, provider, runtime.model,
        runtime.serviceTier, input.providerConfigId);
    }
    if (!assistant && !input.workspacePath?.trim()) throw new Error("workspace_required");
    const workspacePath = assistant ? "" : await prepareWorkspaceDirectory(
      normalizeWorkspacePath(input.workspacePath ?? ""), this.ctx.config.allowedFilesystemRoots);
    if (input.skillName && provider === "codex")
      await this.ctx.requireSkillResolver().resolveEnabledSkill(workspacePath, input.skillName, input.providerConfigId);

    // 查重到写入之间没有 await，同一请求并发完成校验时只分配一个 ID。
    const drafts = this.collectDrafts();
    let old = input.clientRequestId ? drafts.find(s => s.draftRequestId === input.clientRequestId) : undefined;
    if (old && this.ctx.turnLock.isLocked(old.id)) throw new SessionBusyError(old.id, "turn_lock");
    if (old && (sessionTypeOf(old) !== sessionType || old.workspacePath !== workspacePath)) {
      if (hasAttachmentUpload(old.id)) throw new SessionBusyError(old.id, "turn_lock");
      this.ctx.deleteSession(old.id);
      old = undefined;
    } else if (!old && drafts.length >= 20) {
      const victim = drafts.find(s => !this.ctx.turnLock.isLocked(s.id) && !hasAttachmentUpload(s.id));
      if (!victim) throw new Error("draft_capacity_reached");
      this.ctx.deleteSession(victim.id);
    }
    const id = old?.id ?? randomUUID();
    const at = nowIso();
    return this.ctx.sessionStore.saveSession({
      id, sessionType, provider, workspacePath, providerConfigId: input.providerConfigId,
      providerDisplayName: input.providerDisplayName, agentPreset: input.agentPreset,
      ...(assistant ? {assistantWorkspacePath: old?.assistantWorkspacePath ?? this.ctx.assistantSessionRuntime.newWorkspacePath(id)} : {}),
      modelOverride: runtime.model, reasoningEffort: runtime.reasoningEffort,
      serviceTier: runtime.serviceTier ?? undefined, permissionMode: runtime.permissionMode,
      pendingFirstTurn: true, draftRequestId: input.clientRequestId, draftSkillName: input.skillName,
      draftExpiresAt: new Date(Date.now() + 30 * 60000).toISOString(),
      status: "idle", command: "", args: [], title: input.title ?? "", prompt: "",
      createdAt: old?.createdAt ?? at, lastUpdatedAt: at,
    });
  }

  async startSession(input: StartSessionRequest): Promise<RemoteSession> {
    const release = this.ctx.turnFileUndo && input.sessionType !== "assistant" && input.workspacePath?.trim()
      ? await this.ctx.turnFileUndo?.beginRun(normalizeWorkspacePath(input.workspacePath))
      : undefined;
    try {
      return await this.startSessionWithWorkspaceLease(input);
    } finally {
      release?.();
    }
  }

  async branchSession(input: BranchSessionRequest): Promise<RemoteSession | undefined> {
    // 先按请求标识对账，成功后的重试不重新选择最新轮次。
    return this.ctx.branchCoordinator.run(input, (id) => this.ctx.getSessionById(id), async (sessionId) => {
      const source = this.ctx.getSessionById(input.sessionId);
      if (!source) throw new SessionBranchError("session_not_found", "原会话不存在", 404);
      if (source.handoffPending) throw new SessionBranchError("branch_no_completed_turn", "请等第一轮回复完成后再分支");
      if (input.targetProviderConfigId) {
        const branch = await this.ctx.handoffs.create(
          sessionId,
          input,
          source,
          this.ctx.historyStore,
          this.ctx.sessionProviderResolver,
          () => !!this.ctx.getSessionById(source.id),
          this.ctx.config.codexCommandDisplay ?? this.ctx.config.codexCommand,
        );
        if (!this.ctx.getSessionById(source.id)) {
          await this.ctx.handoffs.remove(sessionId);
          throw new SessionBranchError("session_not_found", "原会话已删除", 404);
        }
        this.ctx.sessionStore.saveSession(branch);
        this.ctx.events.emitSessionStarted(branch);
        return branch;
      }
      const binding = this.ctx.ensureSessionProviderBinding(source);
      requireProviderSessionAction(binding.session, "fork");
      if (isAssistantApiSession(binding.session)) {
        return this.branchAssistantApi(
          binding.session,
          sessionId,
          input.lastTurnId ?? binding.session.lastCompletedTurnId,
          input.lastTurnId,
        );
      }
      const lastTurnId = input.lastTurnId
        ?? await this.ctx.appServerClient.readLatestCompletedTurnId(getProviderSessionId(binding.session));
      if (!lastTurnId) throw new SessionBranchError("branch_no_completed_turn", "请等第一轮回复完成后再分支");
      if (lastTurnId === binding.session.activeTurnId) {
        throw new SessionBranchError("branch_turn_running", "这轮回复尚未完成，请选择之前的回复");
      }
      const result = await this.ctx.forkCodexSession(
        binding.session,
        { sessionId: source.id },
        binding.providerConfig,
        { sessionId, lastTurnId, requestedTurnId: input.lastTurnId },
      );
      if (!result) throw new SessionBranchError("branch_failed", "未能创建分支，请重试");
      return result;
    });
  }

  async forkSession(
    input: ForkSessionRequest,
  ): Promise<RemoteSession | undefined> {
    const source = this.ctx.getSessionById(input.sessionId);
    const release = this.ctx.turnFileUndo && source && source.sessionType !== "assistant" && source.workspacePath
      ? await this.ctx.turnFileUndo.beginRun(source.workspacePath)
      : undefined;
    try {
      return await this.forkSessionWithWorkspaceLease(input);
    } finally {
      release?.();
    }
  }

  private async startSessionWithWorkspaceLease(input: StartSessionRequest): Promise<RemoteSession> {
    const sessionType = parseSessionType(input.sessionType);
    if (sessionType === "assistant") {
      if (input.skillName) {
        throw new Error("assistant_skill_unsupported");
      }
      if (input.runtimeConfig?.permissionMode) {
        throw new Error("assistant_permission_fixed");
      }
    }

    if (this.ctx.sessionProviderResolver) {
      const resolved = this.ctx.sessionProviderResolver.resolveForStart({
        provider: input.provider,
        providerConfigId: input.providerConfigId,
      });
      input = {
        ...input,
        provider: resolved.sessionProvider,
        providerConfigId: resolved.config.id,
        providerDisplayName: resolved.displayName,
        providerConfig: resolved.config,
      };
    }

    if (sessionType === "assistant") {
      const resolvedType = input.providerConfig?.type ?? input.provider ?? "codex";
      if (!providerCapabilitiesForType(resolvedType).sessionTypes.includes("assistant")) {
        throw new Error("assistant_provider_unsupported");
      }
    }

    if (input.providerConfig) {
      const resolvedModel = resolveProviderModelForStart(
        input.providerConfig,
        input.runtimeConfig?.model,
      );
      input = {
        ...input,
        runtimeConfig: {
          ...input.runtimeConfig,
          model: resolvedModel.model,
        },
      };
    }

    if (input.deferFirstTurn) {
      if (input.agentPreset && input.provider !== "deepseek-harness") throw new Error("agent_preset_provider_unsupported");
      return this.defer(input);
    }

    if (sessionType === "assistant" && input.providerConfig?.type === "openai-compatible") {
      return this.startAssistantApiSession(input, input.providerConfig);
    }

    if (input.agentPreset && input.provider !== "deepseek-harness") {
      throw new Error("agent_preset_provider_unsupported");
    }

    if (this.ctx.runtimeAdapters.isManaged(input.provider)) {
      if (input.provider === "antigravity" && !input.internalOrigin && this.ctx.sessionFailover) {
        const target = await this.ctx.accountFailover?.coordinator.ensureHealthyActiveAccount({
          runtime: "antigravity", providerConfigId: input.providerConfigId, model: input.runtimeConfig?.model, accountId: input.antigravityAccountId,
        });
        let currentInput = target ? { ...input, antigravityAccountId: target } : input;
        for (let attempt = 0; attempt <= MAX_FAILOVER_RETRIES_PER_TURN; attempt += 1) {
          const failedAccountId =
            currentInput.antigravityAccountId?.trim()
            || this.ctx.resolveActiveAntigravityAccountId?.()
            || "default";
          try {
            const started = await this.startAdapterSession(currentInput);
            if (attempt) this.ctx.sessionFailover.recordRetries(started.id, attempt);
            return started;
          } catch (error) {
            const res = await this.ctx.sessionFailover.tryHandleStartupRateLimit({
              runtime: "antigravity",
              providerConfigId: currentInput.providerConfigId,
              failedAccountId,
              model: currentInput.runtimeConfig?.model,
              error,
              attempt,
            });
            if (res.action === "retry") {
              currentInput = { ...currentInput, antigravityAccountId: res.nextAccountId };
              continue;
            }
            if (res.message) throw new Error(res.message);
            throw error;
          }
        }
      }
      return this.startAdapterSession(input);
    }

    if (input.provider === "claude-code") {
      if (input.skillName) {
        throw new Error("Claude Code 会话不支持 Codex Skill");
      }
      if (input.runtimeConfig?.permissionMode) {
        throw new Error("Claude Code 会话不支持 Codex 权限模式");
      }
      const workspacePath = sessionType === "assistant"
        ? ""
        : normalizeWorkspacePath(input.workspacePath ?? "");
      const hiddenInstructions = sessionType === "assistant"
        ? mergeAssistantHiddenInstructions(input.hiddenInstructions)
        : await this.mergeDynamicSkillHiddenInstructions(
            input,
            "claude-code",
            workspacePath,
          );
      return this.ctx.startClaudeSession({
        ...input,
        sessionType,
        workspacePath,
        ...(hiddenInstructions !== undefined ? { hiddenInstructions } : {}),
      });
    }

    if (input.provider === "pi-agent") {
      if (input.skillName) {
        throw new Error("PI Agent 会话不支持 Codex Skill");
      }
      if (input.runtimeConfig?.permissionMode) {
        throw new Error("PI Agent 会话权限由 Provider 配置管理");
      }
      const workspacePath = sessionType === "assistant"
        ? ""
        : normalizeWorkspacePath(input.workspacePath ?? "");
      const hiddenInstructions = sessionType === "assistant"
        ? mergeAssistantHiddenInstructions(input.hiddenInstructions)
        : await this.mergeDynamicSkillHiddenInstructions(
            input,
            "pi-agent",
            workspacePath,
          );
      return this.ctx.startPiAgentSession({
        ...input,
        sessionType,
        workspacePath,
        ...(hiddenInstructions !== undefined ? { hiddenInstructions } : {}),
      });
    }

    if (input.provider === "deepseek-harness") {
      if (input.runtimeConfig?.permissionMode === "auto") {
        throw new Error("DeepSeek Harness 会话权限仅支持 ask 或 full");
      }
      const workspacePath = sessionType === "assistant"
        ? ""
        : normalizeWorkspacePath(input.workspacePath ?? "");
      const hiddenInstructions = sessionType === "assistant"
        ? mergeAssistantHiddenInstructions(input.hiddenInstructions)
        : await this.mergeDynamicSkillHiddenInstructions(
            input,
            "deepseek-harness",
            workspacePath,
          );
      return this.ctx.startDeepSeekHarnessSession({
        ...input,
        sessionType,
        workspacePath,
        ...(hiddenInstructions !== undefined ? { hiddenInstructions } : {}),
      });
    }

    if (sessionType === "assistant") {
      // 仅原生 Codex 日常助手需要校验宿主 Codex CLI 版本，不得误拦截 Antigravity 等其他运行时。
      this.ctx.assertAssistantSessionSupported();
    }

    if (
      !input.internalOrigin
      && this.ctx.sessionFailover
      && (!input.providerConfig || input.providerConfig.type === "codex")
    ) {
      const target = await this.ctx.accountFailover?.coordinator.ensureHealthyActiveAccount({
        runtime: "codex", providerConfigId: input.providerConfigId, model: input.runtimeConfig?.model, accountId: input.codexAccountId,
      });
      let currentInput = target ? { ...input, codexAccountId: target } : input;
      for (let attempt = 0; attempt <= MAX_FAILOVER_RETRIES_PER_TURN; attempt += 1) {
        const failedAccountId =
          currentInput.codexAccountId?.trim()
          || this.ctx.resolveActiveCodexAccountId?.(currentInput.providerConfigId)
          || "default";
        try {
          const started = await this.startCodexSessionOnce(currentInput);
          if (attempt) this.ctx.sessionFailover.recordRetries(started.id, attempt);
          return started;
        } catch (error) {
          const res = await this.ctx.sessionFailover.tryHandleStartupRateLimit({
            runtime: "codex",
            providerConfigId: currentInput.providerConfigId,
            failedAccountId,
            model: currentInput.runtimeConfig?.model,
            error,
            attempt,
          });
          if (res.action === "retry") {
            currentInput = { ...currentInput, codexAccountId: res.nextAccountId };
            continue;
          }
          if (res.message) throw new Error(res.message);
          throw error;
        }
      }
    }
    return this.startCodexSessionOnce(input);
  }

  private async startCodexSessionOnce(input: StartSessionRequest): Promise<RemoteSession> {
    const sessionType = parseSessionType(input.sessionType);
    const sessionId = input.draftSessionId ?? randomUUID();
    let assistantWorkspaceCreated = false;
    let assistantWorkspaceDir: string | undefined;
    const runtimeConfig = normalizeRuntimeConfig(input.runtimeConfig);
    try {
      if (sessionType === "assistant") {
        assistantWorkspaceDir = await this.ctx.assistantSessionRuntime.ensureWorkspace(sessionId);
        assistantWorkspaceCreated = true;
      }
      const codexHiddenInstructions =
        sessionType !== "assistant" && input.workspacePath?.trim()
          ? await this.mergeDynamicSkillHiddenInstructions(
              input,
              "codex",
              normalizeWorkspacePath(input.workspacePath),
            )
          : input.hiddenInstructions;
      const executionContext = await this.ctx.resolveCodexExecutionContext({
        providerConfig: input.providerConfig,
        sessionType,
        providerConfigId: input.providerConfigId,
        sessionId,
        workspacePath: input.workspacePath,
        permissionMode: input.officePlanMode === true ? "ask" : runtimeConfig.permissionMode,
        prompt: input.prompt,
        forceRefresh: sessionType === "assistant",
        scheduleToolsEnabled: input.scheduleToolsEnabled,
        memoryToolsEnabled: input.memoryToolsEnabled,
        memoryContext: input.memoryContext,
        internalOrigin: input.internalOrigin,
        scheduleId: input.scheduleId,
        scheduleRunId: input.scheduleRunId,
        browserToolsEnabled: isBrowserToolEligibleStart(input),
        browserContext: input.browserContext,
        hiddenInstructions: codexHiddenInstructions,
        sandboxWritableRoots: input.sandboxWritableRoots,
        sandboxEnforceWorkspaceWrite: input.sandboxEnforceWorkspaceWrite,
      });
      const workspacePath = executionContext.workspacePath;
      const memoryMode = input.memoryMode
        ?? (sessionType === "assistant"
          ? "enabled"
          : await this.ctx.resolveDefaultSessionMemoryMode(input.providerConfigId));
      const explicitSkill = input.skillName
        ? await this.ctx.requireSkillResolver().resolveEnabledSkill(
            workspacePath,
            input.skillName,
            input.providerConfigId,
          )
        : undefined;
      const skill = explicitSkill ?? (
        this.ctx.scheduleToolPolicy && input.scheduleToolsEnabled !== false
          ? resolveRcodexScheduleSkill(sessionType, input.prompt)
          : undefined
      );
      runtimeConfig.reasoningEffort = await resolveSupportedReasoningEffort(
        this.ctx.runtimeModelCapabilities,
        "codex",
        runtimeConfig.model,
        runtimeConfig.reasoningEffort,
        true,
        input.providerConfigId,
        sessionType !== "assistant",
      );
      await assertServiceTierSupported(
        this.ctx.runtimeModelCapabilities,
        "codex",
        runtimeConfig.model,
        runtimeConfig.serviceTier,
        input.providerConfigId,
      );
      const resolvedCodexAccountId = input.providerConfig?.type === "codex"
        ? (input.codexAccountId?.trim() || this.ctx.resolveActiveCodexAccountId?.(input.providerConfigId) || undefined)
        : undefined;
      const switchRev = resolvedCodexAccountId
        ? this.ctx.accountFailover?.coordinator.getCodexManualSwitch?.(input.providerConfigId)?.revision
        : undefined;
      const threadOptions: CodexThreadOptions = {
        providerConfigId: input.providerConfigId,
        ...(resolvedCodexAccountId ? { codexAccountId: resolvedCodexAccountId } : {}),
        cwd: workspacePath,
        ...executionContext.threadPermissionOptions,
        model: runtimeConfig.model,
        modelProvider: codexProviderName(input.providerConfig),
        serviceTier: runtimeConfig.serviceTier,
      };
      const threadResponse = typeof this.ctx.appServerClient.startThread === "function"
        ? await this.ctx.appServerClient.startThread(threadOptions)
        : await this.ctx.appServerClient.request<ThreadStartResponse>("thread/start", {
            ...threadOptions,
            ephemeral: false,
          });

      const providerSessionId = threadResponse.thread?.id;
      if (!providerSessionId) {
        throw new Error("Codex app-server 未返回 thread id");
      }
      if (
        sessionType === "assistant"
        && executionContext.assistantPolicy
        && activePermissionProfileId(threadResponse)
          !== executionContext.assistantPolicy.permissionProfile
      ) {
        throw new Error("assistant_permission_profile_mismatch");
      }
      this.ctx.threadToSessionId.set(providerSessionId, sessionId);
      await this.ctx.applyMemoryModeBestEffort(providerSessionId, memoryMode);
      const createdAt = nowIso();
      const session: RemoteSession = {
        id: sessionId,
        sessionType,
        provider: "codex",
        providerConfigId: input.providerConfigId,
        ...(resolvedCodexAccountId ? { codexAccountId: resolvedCodexAccountId } : {}),
        ...(switchRev ? { codexAccountSwitchRev: switchRev } : {}),
        providerDisplayName: input.providerDisplayName,
        providerSessionId,
        title: createSessionTitle(input),
        latestPrompt: normalizeLatestPrompt(input.prompt),
        workspacePath: sessionType === "assistant" ? "" : workspacePath,
        ...(assistantWorkspaceDir ? { assistantWorkspacePath: assistantWorkspaceDir } : {}),
        status: "starting",
        canResume: true,
        resumeStatus: "resumable",
        command: `${this.ctx.config.codexCommandDisplay} app-server`,
        args: ["thread/start", "turn/start"],
        prompt: input.prompt,
        modelOverride: runtimeConfig.model,
        modelLabel: runtimeConfig.model ?? threadResponse.model,
        modelProvider:
          codexProviderName(input.providerConfig)
          ?? threadResponse.modelProvider,
        reasoningEffort: runtimeConfig.reasoningEffort,
        serviceTier: runtimeConfig.serviceTier ?? undefined,
        permissionMode: input.officePlanMode === true
          ? runtimeConfig.permissionMode
          : executionContext.permissionMode,
        ...(input.approvalDelegationPolicy
          ? { approvalDelegationPolicy: input.approvalDelegationPolicy }
          : {}),
        scheduleToolsEnabled: input.scheduleToolsEnabled !== false,
        ...(input.memoryToolsEnabled === true ? { memoryToolsEnabled: true } : {}),
        scheduleId: input.scheduleId,
        scheduleRunId: input.scheduleRunId,
        memoryMode,
        forkedFromSessionId: input.forkedFromSessionId,
        createdAt,
        lastUpdatedAt: createdAt,
        ...(input.internalOrigin ? { internalOrigin: input.internalOrigin } : {}),
        hiddenAt: input.hiddenAt,
      };

      this.ctx.sessionStore.saveSession(session);
      this.ctx.events.emitSessionStarted(session);
      const memoryContext = memoryTurnContext(session, input.prompt, "codex");
      const preparedMemory = await prepareGatewayMemory(this.ctx.gatewayMemory, memoryContext);
      const generatedImageSnapshot = this.ctx.generatedImageCollector.snapshot();
      const generatedImageArchiveCursor =
        await this.ctx.generatedImages.captureArchiveCursor(providerSessionId);
      const codexTurnPrompt = applyOfficePlanModePrompt(
        await appendWorkspaceFileReferencePrompt(
          appendAttachmentPrompt(input.prompt, input.attachments ?? []),
          workspacePath,
          input.workspaceFileRefs ?? [],
        ),
        input.officePlanMode,
      );
      if (input.officePlanMode === true) {
        beginOfficePlanTurn(sessionId);
      }
      const activeTurnId = await this.ctx.appServerClient.startTurn({
        threadId: providerSessionId,
        prompt: codexTurnPrompt,
        gatewayMemoryReference: gatewayMemoryReference(preparedMemory),
        attachments: input.attachments ?? [],
        cwd: workspacePath,
        ...executionContext.turnPermissionOptions,
        model: runtimeConfig.model,
        reasoningEffort: runtimeConfig.reasoningEffort,
        serviceTier: runtimeConfig.serviceTier,
        skill,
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
      this.ctx.events.emitSessionUserInput(
        sessionId,
        input.prompt,
        input.attachments,
        input.workspaceFileRefs,
        undefined,
        input.officePlanMode === true,
      );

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
      endOfficePlanTurn(sessionId);
      if (input.providerConfig?.type === "openai-compatible" && error instanceof Error) {
        webCapabilities(this.ctx.config.dataDir).failure(sessionId, error.message);
      }
      if (input.draftSessionId) {
        for (const [thread, id] of this.ctx.threadToSessionId) if (id === sessionId) this.ctx.threadToSessionId.delete(thread);
      } else if (this.ctx.getSessionById(sessionId)) {
        this.ctx.deleteSession(sessionId);
      }
      if (assistantWorkspaceCreated && !input.draftSessionId) {
        await this.ctx.assistantSessionRuntime.removeWorkspace(sessionId).catch(() => undefined);
      }
      throw error;
    }
  }

  private async startAssistantApiSession(
    input: StartSessionRequest,
    provider: OpenAiCompatibleProviderConfig,
  ): Promise<RemoteSession> {
    const runtime = normalizeRuntimeConfig(input.runtimeConfig);
    runtime.model ??= provider.defaultModel;
    runtime.reasoningEffort = await resolveSupportedReasoningEffort(
      this.ctx.runtimeModelCapabilities,
      "codex",
      runtime.model,
      runtime.reasoningEffort,
      true,
      provider.id,
      false,
    );
    await assertServiceTierSupported(
      this.ctx.runtimeModelCapabilities,
      "codex",
      runtime.model,
      runtime.serviceTier,
      provider.id,
    );
    const id = input.draftSessionId ?? randomUUID();
    const createdAt = nowIso();
    const assistantWorkspaceDir = await this.ctx.assistantSessionRuntime.ensureWorkspace(id);
    const session: RemoteSession = {
      id,
      sessionType: "assistant",
      runtime: "assistant-api",
      provider: "codex",
      providerConfigId: provider.id,
      providerDisplayName: provider.displayName,
      title: createSessionTitle(input),
      prompt: input.prompt,
      workspacePath: "",
      assistantWorkspacePath: assistantWorkspaceDir,
      status: "starting",
      command: "Provider API",
      args: ["responses"],
      memoryMode: "enabled",
      modelOverride: runtime.model ?? provider.defaultModel,
      reasoningEffort: runtime.reasoningEffort,
      serviceTier: runtime.serviceTier ?? undefined,
      scheduleToolsEnabled: input.scheduleToolsEnabled !== false,
      scheduleId: input.scheduleId,
      scheduleRunId: input.scheduleRunId,
      ...(input.internalOrigin ? { internalOrigin: input.internalOrigin } : {}),
      hiddenAt: input.hiddenAt,
      forkedFromSessionId: input.forkedFromSessionId,
      createdAt,
      lastUpdatedAt: createdAt,
    };
    this.ctx.sessionStore.saveSession(session);
    try {
      this.ctx.events.emitSessionStarted(session);
      return await this.ctx.assistantApi.start(session, provider, input.prompt, input.attachments);
    } catch (error) {
      if (input.draftSessionId) throw error;
      this.ctx.deleteSession(id);
      await this.ctx.assistantSessionRuntime.removeWorkspace(id);
      throw error;
    }
  }

  private async branchAssistantApi(
    source: RemoteSession,
    id: string,
    turnId?: string,
    requestedTurnId?: string,
  ): Promise<RemoteSession> {
    if (!turnId) throw new SessionBranchError("branch_no_completed_turn", "请等第一轮回复完成后再分支");
    if (turnId === source.activeTurnId) throw new SessionBranchError("branch_turn_running", "这轮回复尚未完成");
    const sourceRoot = this.ctx.assistantSessionRuntime.workspacePath(
      source.id,
      { existingSession: true, persistedWorkspacePath: source.assistantWorkspacePath },
    );
    const targetRoot = await this.ctx.assistantSessionRuntime.ensureWorkspace(id);
    try {
      await copyAssistantBranchFiles(sourceRoot, targetRoot);
      const copiedAttachments = path.join(targetRoot, ".rcodex", "attachments", source.id);
      const targetAttachments = this.ctx.assistantSessionRuntime.attachmentDirectory(id, targetRoot);
      // 直连按当前会话的私有附件目录取图；分支复制后同步目录名和历史引用。
      await fs.rename(copiedAttachments, targetAttachments).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      const history = await copyBranchHistory(this.ctx.historyStore, source.id, id, turnId, {
        transform: (event) => {
          const remapped = remapAssistantBranchPaths(
            remapAssistantBranchPaths(event, sourceRoot, targetRoot),
            copiedAttachments,
            targetAttachments,
          );
          if (remapped.type === "session-user-input" && remapped.payload.attachments) {
            return {
              ...remapped,
              payload: {
                ...remapped.payload,
                attachments: remapped.payload.attachments.map((attachment) => ({
                  ...attachment,
                  relativePath: path.posix.join(".rcodex", "attachments", id, path.basename(attachment.absolutePath)),
                })),
              },
            };
          }
          return remapped;
        },
      });
      const createdAt = nowIso();
      const session: RemoteSession = {
        ...source,
        id,
        runtime: "assistant-api",
        providerSessionId: `assistant-api:${id}`,
        title: `${source.displayName || source.title} · 分支`,
        assistantWorkspacePath: targetRoot,
        displayName: undefined,
        status: "completed",
        activeTurnId: undefined,
        pendingReconciliationTurnId: undefined,
        pastProviderSessionIds: [],
        lastCompletedTurnId: turnId,
        latestPrompt: history.latestPrompt,
        forkedFromSessionId: source.id,
        forkedFromTurnId: turnId,
        forkedFromTitle: source.title,
        branchRequestedTurnId: requestedTurnId,
        branchCutoffAt: history.cutoffAt,
        scheduleId: undefined,
        scheduleRunId: undefined,
        internalOrigin: undefined,
        hiddenAt: undefined,
        createdAt,
        lastUpdatedAt: createdAt,
      };
      this.ctx.sessionStore.saveSession(session);
      this.ctx.events.emitSessionStarted(session);
      return session;
    } catch (error) {
      this.ctx.historyStore.delete(id);
      await this.ctx.assistantSessionRuntime.removeWorkspace(id);
      throw error;
    }
  }

  private async forkSessionWithWorkspaceLease(input: ForkSessionRequest): Promise<RemoteSession | undefined> {
    let sourceSession = this.ctx.getSessionById(input.sessionId);
    if (!sourceSession) {
      return undefined;
    }
    const providerBinding = this.ctx.ensureSessionProviderBinding(sourceSession);
    sourceSession = providerBinding.session;
    requireProviderSessionAction(sourceSession, "rebuild");
    if (
      sourceSession.provider === "claude-code"
      && input.runtimeConfig?.permissionMode
    ) {
      throw new Error("Claude Code 会话不支持 Codex 权限模式");
    }
    if (
      sessionTypeOf(sourceSession) === "assistant"
      && input.runtimeConfig?.permissionMode
    ) {
      throw new Error("assistant_permission_fixed");
    }

    const runtimeConfig = mergeRuntimeConfig(
      sourceSession,
      input.runtimeConfig,
    );
    runtimeConfig.reasoningEffort = await resolveSupportedReasoningEffort(
      this.ctx.runtimeModelCapabilities,
      sourceSession.provider ?? "codex",
      runtimeConfig.model ?? sourceSession.modelLabel,
      runtimeConfig.reasoningEffort,
      input.runtimeConfig?.reasoningEffort !== undefined,
      sourceSession.providerConfigId,
      sessionTypeOf(sourceSession) !== "assistant",
    );
    // 下游再次合并源会话时必须保留显式清除语义，undefined 会重新继承旧档位。
    const resolvedInput = {
      ...input,
      runtimeConfig: { ...runtimeConfig, reasoningEffort: runtimeConfig.reasoningEffort ?? null },
    };

    if (isAssistantApiSession(sourceSession)) {
      const branch = await this.branchAssistantApi(sourceSession, randomUUID(), sourceSession.lastCompletedTurnId);
      return this.ctx.continueSession({
        sessionId: branch.id,
        prompt: input.prompt?.trim() || "请继续。",
        runtimeConfig: input.runtimeConfig,
      });
    }

    if (providerCapabilitiesForSessionProvider(
      sourceSession.provider ?? "codex",
    ).actions.fork) {
      const forkedCodexSession = await this.ctx.forkCodexSession(
        sourceSession,
        resolvedInput,
        providerBinding.providerConfig,
      ).catch(() => undefined);
      if (forkedCodexSession) {
        return forkedCodexSession;
      }
    }

    return this.ctx.startSession({
      sessionType: sessionTypeOf(sourceSession),
      workspacePath: sourceSession.workspacePath,
      prompt: buildForkPrompt(sourceSession, resolvedInput.prompt),
      title: resolvedInput.title?.trim() || `${sourceSession.title}（新会话）`,
      provider: sourceSession.provider,
      providerConfigId: sourceSession.providerConfigId,
      ...(sourceSession.codexAccountId ? { codexAccountId: sourceSession.codexAccountId } : {}),
      ...(sourceSession.provider === "deepseek-harness" && sourceSession.agentPreset
        ? { agentPreset: sourceSession.agentPreset }
        : {}),
      forkedFromSessionId: sourceSession.id,
      runtimeConfig,
    });
  }

  private async startAdapterSession(input: StartSessionRequest): Promise<RemoteSession> {
    const adapter = this.ctx.runtimeAdapters.get(input.provider);
    const descriptor = this.ctx.runtimeAdapters.getManaged(input.provider);
    const provider = input.providerConfig;
    if (!adapter || provider?.type !== adapter.providerType || !provider.enabled) {
      throw new Error(`${descriptor?.displayName ?? "当前 Provider"} 会话配置不可用`);
    }
    adapter.assertTurnConfig(input);
    const sessionType = parseSessionType(input.sessionType);
    const runtimeConfig = normalizeRuntimeConfig(input.runtimeConfig);
    const permissionMode = sessionType === "assistant" ? "ask" : (runtimeConfig.permissionMode ?? "ask");
    const sessionId = input.draftSessionId ?? randomUUID();
    let assistantWorkspaceCreated = false;
    let assistantWorkspaceDir: string | undefined;
    let workspacePath = "";
    try {
      if (sessionType === "assistant") {
        assistantWorkspaceDir = await this.ctx.assistantSessionRuntime.ensureWorkspace(sessionId);
        assistantWorkspaceCreated = true;
      } else {
        workspacePath = await prepareWorkspaceDirectory(
          normalizeWorkspacePath(input.workspacePath ?? ""),
          this.ctx.config.allowedFilesystemRoots,
        );
      }
      if (input.memoryToolsEnabled === true && input.memoryContext && this.ctx.memoryToolPolicy) {
        this.ctx.memoryToolPolicy.registerSessionContext(sessionId, input.memoryContext);
      }
      if (sessionType !== "assistant" && isBrowserToolEligibleStart(input) && this.ctx.browserToolPolicy) {
        this.ctx.browserToolPolicy.registerSessionContext(sessionId, {
          ...(input.browserContext ?? {}),
          gatewaySessionId: sessionId,
          ...(provider.id ? { providerConfigId: provider.id } : {}),
          ...(runtimeConfig.model ? { model: runtimeConfig.model } : {}),
        });
      }
      const at = nowIso();
      const baseHiddenInstructions = sessionType === "assistant"
        ? mergeAssistantHiddenInstructions(input.hiddenInstructions)
        : await this.mergeDynamicSkillHiddenInstructions(
            input,
            adapter.provider,
            workspacePath,
          );
      const hiddenInstructions = input.officePlanMode === true
        ? (baseHiddenInstructions?.trim()
          ? `${OFFICE_PLAN_MODE_PROMPT_INSTRUCTION}\n\n${baseHiddenInstructions}`
          : OFFICE_PLAN_MODE_PROMPT_INSTRUCTION)
        : baseHiddenInstructions;
      if (input.officePlanMode === true) {
        beginOfficePlanTurn(sessionId);
      }
      const resolvedAntigravityAccountId = adapter.provider === "antigravity"
        ? (input.antigravityAccountId?.trim() || this.ctx.resolveActiveAntigravityAccountId?.() || "default")
        : undefined;
      return await adapter.start({
        id: sessionId,
        provider: adapter.provider as RemoteSession["provider"],
        providerConfigId: provider.id,
        ...(resolvedAntigravityAccountId ? { antigravityAccountId: resolvedAntigravityAccountId } : {}),
        providerDisplayName: provider.displayName,
        sessionType,
        workspacePath,
        ...(assistantWorkspaceDir ? { assistantWorkspacePath: assistantWorkspaceDir } : {}),
        title: createSessionTitle(input),
        prompt: input.prompt,
        status: "starting",
        command: adapter.defaultCommand,
        args: [...adapter.defaultArgs],
        createdAt: at,
        lastUpdatedAt: at,
        modelProvider: adapter.modelProvider,
        modelOverride: runtimeConfig.model,
        modelLabel: adapter.resolveModelLabel(runtimeConfig.model),
        reasoningEffort: runtimeConfig.reasoningEffort,
        permissionMode,
        ...(input.memoryToolsEnabled === true ? { memoryToolsEnabled: true } : {}),
        ...(input.approvalDelegationPolicy
          ? { approvalDelegationPolicy: input.approvalDelegationPolicy }
          : {}),
        scheduleId: input.scheduleId,
        scheduleRunId: input.scheduleRunId,
        ...(input.internalOrigin ? { internalOrigin: input.internalOrigin } : {}),
        hiddenAt: input.hiddenAt,
      }, () => this.ctx.checkProviderBinding(provider.id, adapter.providerType), input.attachments ?? [], hiddenInstructions, input.workspaceFileRefs);
    } catch (error) {
      endOfficePlanTurn(sessionId);
      if (assistantWorkspaceCreated && !input.draftSessionId) {
        await this.ctx.assistantSessionRuntime.removeWorkspace(sessionId).catch(() => undefined);
      }
      throw error;
    }
  }

  private async mergeDynamicSkillHiddenInstructions(
    input: StartSessionRequest,
    runtime: string,
    workspacePath: string,
  ): Promise<string | undefined> {
    if (input.disableDynamicSkills === true || input.internalOrigin === "ai-draft") {
      return input.hiddenInstructions;
    }
    const aggregator = this.ctx.runtimeCapabilityAggregator;
    if (!aggregator) return input.hiddenInstructions;
    const excludeIds = input.skillContext?.excludeSkillIds;
    const skillInstructions = await aggregator
      .buildContextSkillPromptInstructions({
        runtime,
        cwd: workspacePath || undefined,
        projectId: input.memoryContext?.projectId,
        botId: input.skillContext?.botId ?? input.memoryContext?.botId,
        groupId: input.skillContext?.groupId ?? input.memoryContext?.groupId,
        ...(excludeIds && excludeIds.length > 0
          ? { excludeSkillIds: new Set(excludeIds.map((id) => id.toLowerCase())) }
          : {}),
      })
      .catch(() => "");
    if (!skillInstructions) return input.hiddenInstructions;
    const existing = input.hiddenInstructions?.trim();
    return existing ? `${existing}\n\n${skillInstructions}` : skillInstructions;
  }
}

function mergeAssistantHiddenInstructions(existing?: string): string {
  const trimmed = existing?.trim();
  return trimmed
    ? `${ASSISTANT_GENERIC_HIDDEN_INSTRUCTIONS}\n\n${trimmed}`
    : ASSISTANT_GENERIC_HIDDEN_INSTRUCTIONS;
}
