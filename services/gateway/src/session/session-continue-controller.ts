import { webCapabilities } from "../provider-web-search-probe.js";
import {
  applyOfficePlanModePrompt,
  beginOfficePlanTurn,
  endOfficePlanTurn,
} from "../office/office-plan-mode.js";
import {
  buildFailoverContextSummary,
  MAX_FAILOVER_RETRIES_PER_TURN,
} from "../account-failover-coordinator.js";
import { appendAttachmentPrompt } from "../attachment.js";
import { prependQuoteContextToPrompt } from "../message-quote.js";
import {
  CodexAppServerTransientError,
  type CodexThreadOptions,
  type ThreadStartResponse,
} from "../codex-app-server-client.js";
import {
  type ImportedSessionReplay,
  trimReplayEventsToRecentRounds,
} from "../codex-session-import.js";
import { markCodexTurnStarted } from "../codex-turn-lifecycle.js";
import {
  gatewayMemoryReference,
  memoryTurnContext,
  prepareGatewayMemory,
} from "../gateway-memory-runtime.js";
import type { StoredProviderConfig } from "../provider-config.js";
import { resolveRcodexScheduleSkill } from "../schedule-skill-policy.js";
import { sessionTypeOf, type RemoteSession } from "../session.js";
import { SessionStartupOperation } from "../session-startup-operation.js";
import { SessionBusyError } from "../session-turn-lock.js";
import { appendWorkspaceFileReferencePrompt } from "../workspace-file.js";
import type { SessionManagerContext } from "./session-manager-context.js";
import { isBrowserToolEligibleSession } from "../computer-use/browser-tool-policy.js";
import {
  requireProviderSessionAction,
  SessionActionUnavailableError,
  type ContinueSessionRequest,
} from "./session-manager-types.js";
import {
  buildBridgePrompt,
  compactErrorMessage,
} from "./session-payload-helpers.js";
import {
  activePermissionProfileId,
  assertServiceTierSupported,
  codexProviderName,
  getProviderSessionId,
  isActiveSessionStatus,
  mergePastProviderSessionIds,
  mergeRuntimeConfig,
  normalizeLatestPrompt,
  nowIso,
  resolveSupportedReasoningEffort,
} from "./session-runtime-config.js";

/**
 * 负责续跑会话（工作区撤销租约、轮次锁、跨 Provider 分发、Codex 线程恢复与桥接重建）。
 */
export class SessionContinueController {
  constructor(private readonly ctx: SessionManagerContext) {}

  async continueSession(
    input: ContinueSessionRequest,
  ): Promise<RemoteSession | undefined> {
    const session = this.ctx.getSessionById(input.sessionId);
    if (this.ctx.sessionStore.isStaging(input.sessionId)) throw new SessionBusyError(input.sessionId, "turn_lock");
    if (session?.pendingFirstTurn) {
      const unlock = this.ctx.turnLock.tryAcquire(session.id);
      if (!unlock) throw new SessionBusyError(session.id, "turn_lock");
      const finish = this.ctx.sessionStore.stageDraft(session);
      const publish = this.ctx.events.stageDraftEvents(session.id);
      let accepted = false;
      try {
        if (!input.prompt.trim() && !input.attachments?.length) throw new Error("prompt_required");
        if (session.sessionType === "assistant") {
          if (input.workspaceFileRefs?.length) throw new Error("assistant_workspace_reference_unsupported");
        }
        const override = input.runtimeConfig;
        const result = await this.ctx.startSession({
          draftSessionId: session.id, sessionType: session.sessionType, workspacePath: session.workspacePath,
          provider: session.provider, providerConfigId: session.providerConfigId, agentPreset: session.agentPreset,
          title: session.title, prompt: input.prompt, attachments: input.attachments, workspaceFileRefs: input.workspaceFileRefs,
          skillName: input.skillName ?? session.draftSkillName,
          ...(input.officePlanMode === true ? { officePlanMode: true } : {}),
          runtimeConfig: {
            model: override?.model ?? session.modelOverride,
            permissionMode: override?.permissionMode ?? session.permissionMode,
            reasoningEffort: override?.reasoningEffort === undefined ? session.reasoningEffort : override.reasoningEffort,
            serviceTier: override?.serviceTier === undefined ? session.serviceTier : override.serviceTier,
          },
        });
        accepted = true;
        return result;
      } finally {
        try {
          finish(accepted);
          publish(accepted);
          if (!accepted) this.ctx.sessionStore.saveSession({
            ...session, status: "idle", draftExpiresAt: new Date(Date.now() + 30 * 60000).toISOString(),
          });
        } finally { unlock(); }
      }
    }
    const release = this.ctx.turnFileUndo && session && session.sessionType !== "assistant" && session.workspacePath
      ? await this.ctx.turnFileUndo?.beginRun(session.workspacePath)
      : undefined;
    try {
      return await this.continueSessionWithWorkspaceLease(input);
    } finally {
      release?.();
    }
  }

  private async continueSessionWithWorkspaceLease(
    input: ContinueSessionRequest,
  ): Promise<RemoteSession | undefined> {
    let session = this.ctx.getSessionById(input.sessionId);
    if (!session) {
      return undefined;
    }

    if (isActiveSessionStatus(session.status)) {
      throw new SessionBusyError(session.id, "active_session");
    }

    requireProviderSessionAction(session, "continue");

    // 旧普通对话即使 CLI 线程已回收，也可以用 Gateway 历史迁移到同一 Provider。
    const assistantBinding = sessionTypeOf(session) === "assistant"
      ? this.ctx.ensureSessionProviderBinding(session)
      : undefined;
    if (session.canResume === false && assistantBinding?.providerConfig?.type !== "openai-compatible") {
      throw new SessionActionUnavailableError(
        "session_not_resumable",
        "当前会话只能回看历史，底层线程已不可恢复",
        session.id,
      );
    }

    const providerBinding = assistantBinding ?? this.ctx.ensureSessionProviderBinding(session);
    session = providerBinding.session;

    const release = this.ctx.turnLock.tryAcquire(session.id);
    if (!release) {
      throw new SessionBusyError(session.id, "turn_lock");
    }
    this.ctx.sessionFailover?.resetTurnRetries(session.id);

    const operation = (session.provider ?? "codex") === "codex"
      ? new SessionStartupOperation(this.ctx.config.codexAppServerRequestTimeoutMs ?? 60_000)
      : undefined;
    if (operation) this.ctx.startupOperations.set(session.id, operation);
    try {
      const startingSession = this.ctx.sessionStore.updateSession(
        session.id,
        (existingSession) => ({
          ...existingSession,
          status: "starting",
          activeTurnId: undefined,
          pendingReconciliationTurnId: undefined,
          finishedAt: undefined,
          ...(input.approvalDelegationPolicy
            ? { approvalDelegationPolicy: input.approvalDelegationPolicy }
            : {}),
          ...(input.internalOrigin
            ? { internalOrigin: input.internalOrigin, hiddenAt: undefined }
            : {}),
          lastUpdatedAt: nowIso(),
        }),
      );
      if (startingSession) {
        if (input.approvalDelegationPolicy || input.internalOrigin) {
          // 仅同步内部来源/托管审批策略字段，保留 session 的原终态快照以便续聊失败时准确回滚。
          session = {
            ...session,
            ...(input.approvalDelegationPolicy
              ? { approvalDelegationPolicy: input.approvalDelegationPolicy }
              : {}),
            ...(input.internalOrigin
              ? { internalOrigin: input.internalOrigin, hiddenAt: undefined }
              : {}),
          };
        }
        this.ctx.events.emitSessionStatus(startingSession);
      }
      const continuation = this.continueSessionLocked(
        session,
        input,
        providerBinding.providerConfig,
        operation,
      );
      return operation ? await operation.wait(continuation) : await continuation;
    } catch (error) {
      if (input.officePlanMode === true) {
        endOfficePlanTurn(session.id);
      }
      this.restoreSessionAfterContinueFailure(session);
      throw error;
    } finally {
      if (operation && this.ctx.startupOperations.get(session.id) === operation) {
        this.ctx.startupOperations.delete(session.id);
      }
      release();
      operation?.finish();
    }
  }

  private restoreSessionAfterContinueFailure(previousSession: RemoteSession): void {
    const currentSession = this.ctx.getSessionById(previousSession.id);
    if (
      !currentSession ||
      currentSession.status !== "starting" ||
      currentSession.activeTurnId
    ) {
      return;
    }

    const restoredSession = this.ctx.sessionStore.updateSession(
      previousSession.id,
      (existingSession) => ({
        ...existingSession,
        status: previousSession.status,
        activeTurnId: previousSession.activeTurnId,
        finishedAt: previousSession.finishedAt,
        lastTurnStartedAt: previousSession.lastTurnStartedAt,
        lastTurnFinishedAt: previousSession.lastTurnFinishedAt,
        lastUpdatedAt: nowIso(),
      }),
    );
    if (restoredSession) {
      this.ctx.events.emitSessionStatus(restoredSession);
    }
  }

  private async continueSessionLocked(
    session: RemoteSession,
    input: ContinueSessionRequest,
    providerConfig?: StoredProviderConfig,
    operation?: SessionStartupOperation,
  ): Promise<RemoteSession | undefined> {
    if (sessionTypeOf(session) === "assistant") {
      if (input.skillName) {
        throw new Error("assistant_skill_unsupported");
      }
      if ((input.workspaceFileRefs?.length ?? 0) > 0) {
        throw new Error("assistant_workspace_reference_unsupported");
      }
      if (input.runtimeConfig?.permissionMode) {
        throw new Error("assistant_permission_fixed");
      }
    }

    if (input.officePlanMode === true) {
      beginOfficePlanTurn(session.id);
    } else {
      endOfficePlanTurn(session.id);
    }
    if (input.memoryContext && this.ctx.memoryToolPolicy) {
      this.ctx.memoryToolPolicy.registerSessionContext(session.id, input.memoryContext);
    }
    if (
      sessionTypeOf(session) !== "assistant"
      && (isBrowserToolEligibleSession(session) || input.internalOrigin === "taskbot")
      && this.ctx.browserToolPolicy
    ) {
      this.ctx.browserToolPolicy.registerSessionContext(session.id, {
        ...(input.browserContext ?? {}),
        gatewaySessionId: session.id,
        ...(providerConfig?.id ? { providerConfigId: providerConfig.id } : {}),
        ...(input.runtimeConfig?.model ?? session.modelOverride ? { model: input.runtimeConfig?.model ?? session.modelOverride } : {}),
      });
    }
    if (this.ctx.runtimeAdapters.isManaged(session.provider)) {
      const adapter = this.ctx.runtimeAdapters.get(session.provider);
      const descriptor = this.ctx.runtimeAdapters.getManaged(session.provider);
      if (!adapter || providerConfig?.type !== adapter.providerType) {
        throw new Error(`${descriptor?.displayName ?? "当前 Provider"} 会话配置不可用`);
      }
      const restartOnAccount = async (target: string) => {
        this.ctx.runtimeAdapters.delete("antigravity", session.id);
        const oldNativeId = session.providerSessionId;
        const summary = buildFailoverContextSummary(
          this.ctx.historyStore.listRecentEntries(session.id, 120),
          4_000,
        );
        const bridgedPrompt = summary
          ? `${summary}\n\n本轮用户指令：\n${input.prompt}`
          : input.prompt;
        const updatedSession = this.ctx.sessionStore.updateSession(session.id, (cur) => ({
          ...cur,
          antigravityAccountId: target,
          providerSessionId: undefined,
          pastProviderSessionIds:
            oldNativeId && !(cur.pastProviderSessionIds ?? []).includes(oldNativeId)
              ? [...(cur.pastProviderSessionIds ?? []), oldNativeId]
              : cur.pastProviderSessionIds,
          status: "starting",
          activeTurnId: undefined,
          lastUpdatedAt: nowIso(),
        })) ?? session;
        return await adapter.start(
          { ...updatedSession, prompt: bridgedPrompt },
          () => this.ctx.checkProviderBinding(providerConfig.id, adapter.providerType),
          input.attachments ?? [],
        );
      };
      if (adapter.provider === "antigravity" && !session.internalOrigin && !input.internalOrigin) {
        const target = await this.ctx.accountFailover?.coordinator.ensureHealthyActiveAccount({
          runtime: "antigravity", providerConfigId: providerConfig.id, accountId: session.antigravityAccountId,
          model: input.runtimeConfig?.model ?? session.modelOverride,
        });
        if (target) return restartOnAccount(target);
      }
      try {
        return await adapter.continue(
          session,
          input,
          () => this.ctx.checkProviderBinding(providerConfig.id, adapter.providerType),
        );
      } catch (error) {
        if (
          adapter.provider === "antigravity"
          && !session.internalOrigin
          && !input.internalOrigin
          && this.ctx.sessionFailover
          && this.ctx.getSessionById(session.id)?.status === "starting"
        ) {
          const failedAccountId =
            session.antigravityAccountId
            || this.ctx.resolveActiveAntigravityAccountId?.()
            || "default";
          const res = await this.ctx.sessionFailover.tryHandleStartupRateLimit({
            runtime: "antigravity",
            providerConfigId: providerConfig.id,
            failedAccountId,
            model: input.runtimeConfig?.model ?? session.modelOverride,
            error,
            attempt: 0,
          });
          if (res.action === "retry") {
            this.ctx.sessionFailover.recordRetries(session.id);
            return restartOnAccount(res.nextAccountId);
          }
          if (res.message) throw new Error(res.message);
        }
        throw error;
      }
    }
    if (sessionTypeOf(session) === "assistant" && providerConfig?.type === "openai-compatible") {
      if (input.skillName || input.workspaceFileRefs?.length || input.runtimeConfig?.permissionMode) {
        throw new Error("普通对话不支持编程工具、工作区引用或权限设置");
      }
      const runtime = mergeRuntimeConfig(session, input.runtimeConfig);
      runtime.reasoningEffort = await resolveSupportedReasoningEffort(
        this.ctx.runtimeModelCapabilities,
        "codex",
        runtime.model,
        runtime.reasoningEffort,
        true,
        providerConfig.id,
        false,
      );
      await assertServiceTierSupported(
        this.ctx.runtimeModelCapabilities,
        "codex",
        runtime.model,
        runtime.serviceTier,
        providerConfig.id,
      );
      return this.ctx.assistantApi.start(
        {
          ...session,
          modelOverride: runtime.model,
          reasoningEffort: runtime.reasoningEffort,
          serviceTier: runtime.serviceTier ?? undefined,
          scheduleToolsEnabled: input.scheduleToolsEnabled ?? session.scheduleToolsEnabled,
        },
        providerConfig,
        input.prompt,
        input.attachments,
        input.clientUserMessageId,
      );
    }
    if (session.provider === "claude-code") {
      if (input.skillName) {
        throw new Error("Claude Code 会话不支持 Codex Skill");
      }
      return this.ctx.continueClaudeSession(
        session,
        input.prompt,
        input.attachments ?? [],
        input.workspaceFileRefs ?? [],
        input.runtimeConfig,
        providerConfig?.type === "claude-code" ? providerConfig : undefined,
        input.quote,
      );
    }

    if (session.provider === "deepseek-harness") {
      return this.ctx.continueDeepSeekHarnessSession(
        session,
        input,
        providerConfig?.type === "deepseek-harness"
          ? providerConfig
          : undefined,
      );
    }

    if (session.provider === "pi-agent") {
      return this.ctx.continuePiAgentSession(session, input, providerConfig);
    }

    if (session.provider !== undefined && session.provider !== "codex") {
      throw new SessionActionUnavailableError(
        "session_provider_unsupported",
        "当前会话使用了 Gateway 无法识别的 Provider",
        session.id,
      );
    }

    const sessionType = sessionTypeOf(session);

    // 账号隔离的原生线程不能跨账号 resume。改走新线程并保留原始用户输入和附件。
    const coordinator = this.ctx.accountFailover?.coordinator;
    const official = !providerConfig || providerConfig.type === "codex";
    const origin = session.internalOrigin ?? input.internalOrigin;
    const manual = official && (!origin || origin === "botgroup" || origin === "taskbot")
      ? coordinator?.getCodexManualSwitch?.(session.providerConfigId, session) : undefined;
    // 群成员和智能体在上层已做额度预检。手动选择不依赖自动切号开关。
    const preflight = official && !origin
      ? await coordinator?.ensureHealthyActiveAccount({
          runtime: "codex", providerConfigId: session.providerConfigId, accountId: manual?.accountId ?? session.codexAccountId,
          model: input.runtimeConfig?.model ?? session.modelOverride,
        }) : undefined;
    const selected = preflight ?? manual?.accountId;
    const targetAccount = selected !== session.codexAccountId ? selected : undefined;
    operation?.assertActive();
    const freshHandoff = !!targetAccount || (session.handoffPending === true && !session.providerSessionId);
    let providerSessionId = freshHandoff ? "" : getProviderSessionId(session);
    const previousProviderSessionId = targetAccount ? session.providerSessionId : providerSessionId;
    const runtimeConfig = mergeRuntimeConfig(session, input.runtimeConfig);
    runtimeConfig.reasoningEffort = await resolveSupportedReasoningEffort(
      this.ctx.runtimeModelCapabilities,
      "codex",
      runtimeConfig.model ?? session.modelLabel,
      runtimeConfig.reasoningEffort,
      input.runtimeConfig?.reasoningEffort !== undefined,
      session.providerConfigId,
      sessionType !== "assistant",
    );
    operation?.assertActive();
    const boundModelProvider = codexProviderName(providerConfig);
    const executionContext = await this.ctx.resolveCodexExecutionContext({
      providerConfig,
      sessionType,
      providerConfigId: session.providerConfigId,
      sessionId: session.id,
      workspacePath: session.workspacePath,
      permissionMode: input.officePlanMode === true ? "ask" : runtimeConfig.permissionMode,
      prompt: input.prompt,
      scheduleToolsEnabled: session.scheduleToolsEnabled !== false
        && input.scheduleToolsEnabled !== false,
      memoryToolsEnabled: session.memoryToolsEnabled === true
        && input.memoryToolsEnabled !== false,
      internalOrigin: input.internalOrigin ?? session.internalOrigin,
      scheduleId: session.scheduleId,
      scheduleRunId: session.scheduleRunId,
      browserToolsEnabled: isBrowserToolEligibleSession(session),
      browserContext: input.browserContext,
      sandboxWritableRoots: input.sandboxWritableRoots,
      sandboxEnforceWorkspaceWrite: input.sandboxEnforceWorkspaceWrite,
    });
    operation?.assertActive();
    const workspacePath = executionContext.workspacePath;
    const explicitSkill = input.skillName
      ? await this.ctx.requireSkillResolver().resolveEnabledSkill(
          workspacePath,
          input.skillName,
          session.providerConfigId,
        )
      : undefined;
    const scheduleToolsEnabled = Boolean(this.ctx.scheduleToolPolicy)
      && session.scheduleToolsEnabled !== false
      && input.scheduleToolsEnabled !== false;
    const skill = explicitSkill ?? (
      scheduleToolsEnabled
        ? resolveRcodexScheduleSkill(sessionType, input.prompt)
        : undefined
    );
    await assertServiceTierSupported(
      this.ctx.runtimeModelCapabilities,
      "codex",
      runtimeConfig.model ?? session.modelLabel,
      runtimeConfig.serviceTier,
      session.providerConfigId,
    );
    operation?.assertActive();
    const memoryMode = session.memoryMode
      ?? await this.ctx.resolveDefaultSessionMemoryMode(session.providerConfigId);
    operation?.assertActive();
    let bridgeReplay: ImportedSessionReplay | undefined;
    let bridgeModelLabel: string | undefined;
    let bridgeModelProvider: string | undefined;
    const threadOptions: CodexThreadOptions = {
      providerConfigId: session.providerConfigId,
      codexAccountId: targetAccount ?? session.codexAccountId,
      cwd: workspacePath,
      ...executionContext.threadPermissionOptions,
      model: runtimeConfig.model,
      modelProvider: boundModelProvider,
      serviceTier: runtimeConfig.serviceTier,
    };
    let resumedThreadActive = false;
    try {
      const resumeResponse = freshHandoff
        ? await this.ctx.appServerClient.startThread(
            threadOptions,
            operation ? { signal: operation.controller.signal } : undefined,
          )
        : await this.ctx.appServerClient.resumeThread(
            providerSessionId,
            threadOptions,
            operation ? { signal: operation.controller.signal } : undefined,
          );
      operation?.assertActive();
      if (freshHandoff) {
        providerSessionId = resumeResponse.thread?.id ?? "";
        const owner = this.ctx.threadToSessionId.get(providerSessionId);
        if (!providerSessionId || (owner && owner !== session.id)) {
          throw new Error("未能创建独立的目标线程");
        }
        this.ctx.threadToSessionId.set(providerSessionId, session.id);
        if (targetAccount && previousProviderSessionId && this.ctx.threadToSessionId.get(previousProviderSessionId) === session.id) {
          this.ctx.threadToSessionId.delete(previousProviderSessionId);
        }
        this.ctx.sessionStore.updateSession(session.id, (current) => ({
          ...current, providerSessionId,
          ...(manual && targetAccount === manual.accountId ? { codexAccountSwitchRev: manual.revision } : {}),
          ...(targetAccount ? { codexAccountId: targetAccount,
            pastProviderSessionIds: [...new Set([...(current.pastProviderSessionIds ?? []), ...(previousProviderSessionId ? [previousProviderSessionId] : [])])] } : {}),
        }));
      }
      resumedThreadActive = (resumeResponse?.thread?.status as { type?: string } | undefined)?.type === "active";
      const expectedAssistantProfile =
        executionContext.assistantPolicy?.permissionProfile;
      if (
        sessionType === "assistant"
        && expectedAssistantProfile
        && activePermissionProfileId(resumeResponse)
          !== expectedAssistantProfile
      ) {
        // Codex 0.147 会恢复线程原有的活动权限，而不会应用 resume 请求中的
        // 自定义 profile。仅在档位变化时分叉，既保持历史连续性，也避免每轮复制。
        const forkResponse = await this.ctx.appServerClient.forkThread(
          providerSessionId,
          threadOptions,
          operation ? { signal: operation.controller.signal } : undefined,
        );
        operation?.assertActive();
        const forkedProviderSessionId = forkResponse.thread?.id?.trim();
        if (
          !forkedProviderSessionId
          || forkedProviderSessionId === providerSessionId
          || activePermissionProfileId(forkResponse)
            !== expectedAssistantProfile
        ) {
          throw new Error("assistant_permission_profile_mismatch");
        }
        providerSessionId = forkedProviderSessionId;
        bridgeModelLabel = runtimeConfig.model ?? forkResponse.model;
        bridgeModelProvider = forkResponse.modelProvider;
        this.ctx.threadToSessionId.set(providerSessionId, session.id);
      }
    } catch (error) {
      operation?.assertActive();
      // 暂态传输失败不代表线程丢失，禁止触发全历史回放和新线程桥接。
      if (freshHandoff) throw error;
      if (error instanceof CodexAppServerTransientError) throw error;
      if (error instanceof Error && /^codex_(?:thread_provider|archive_)/.test(error.message)) throw error;
      const fullBridgeReplay = await this.ctx.importService.loadReplayByThreadId(
        providerSessionId,
      );
      operation?.assertActive();
      bridgeReplay = fullBridgeReplay
        ? {
            ...fullBridgeReplay,
            events: trimReplayEventsToRecentRounds(
              fullBridgeReplay.events,
              5,
            ),
          }
        : undefined;
      if (bridgeReplay?.workspacePath) {
        try {
          const threadResponse = typeof this.ctx.appServerClient.startThread === "function"
            ? await this.ctx.appServerClient.startThread(threadOptions)
            : await this.ctx.appServerClient.request<ThreadStartResponse>(
                "thread/start",
                { ...threadOptions, ephemeral: false },
              );
          operation?.assertActive();
          providerSessionId = threadResponse.thread?.id ?? "";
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
          bridgeModelLabel = runtimeConfig.model ?? threadResponse.model;
          bridgeModelProvider = threadResponse.modelProvider;
          this.ctx.threadToSessionId.set(providerSessionId, session.id);
        } catch (bridgeError) {
          operation?.assertActive();
          const failedSession = this.ctx.sessionStore.updateSession(
            session.id,
            (existingSession) => ({
              ...existingSession,
              status: session.status,
              activeTurnId: session.activeTurnId,
              canResume: false,
              resumeStatus: "resume-failed",
              resumeFailureReason: compactErrorMessage(bridgeError),
              finishedAt: session.finishedAt,
              lastTurnStartedAt: session.lastTurnStartedAt,
              lastTurnFinishedAt: session.lastTurnFinishedAt,
              lastUpdatedAt: nowIso(),
            }),
          );
          if (failedSession) {
            this.ctx.events.emitSessionStatus(failedSession);
          }
          return failedSession;
        }
      } else {
        const failedSession = this.ctx.sessionStore.updateSession(
          session.id,
          (existingSession) => ({
            ...existingSession,
            status: session.status,
            activeTurnId: session.activeTurnId,
            canResume: false,
            resumeStatus: "resume-failed",
            resumeFailureReason: compactErrorMessage(error),
            finishedAt: session.finishedAt,
            lastTurnStartedAt: session.lastTurnStartedAt,
            lastTurnFinishedAt: session.lastTurnFinishedAt,
            lastUpdatedAt: nowIso(),
          }),
        );
        if (failedSession) {
          this.ctx.events.emitSessionStatus(failedSession);
        }
        return failedSession;
      }
    }

    operation?.assertActive();
    if (resumedThreadActive && providerSessionId === previousProviderSessionId) {
      const activeTurn = await this.ctx.appServerClient.readActiveTurn(
        providerSessionId,
        operation ? { signal: operation.controller.signal } : undefined,
      );
      operation?.assertActive();
      if (activeTurn) {
        const activeSession = this.ctx.sessionStore.updateSession(session.id, (current) =>
          markCodexTurnStarted(current, activeTurn.id, activeTurn.startedAt, nowIso()),
        );
        if (activeSession) this.ctx.events.emitSessionStatus(activeSession);
      }
      throw new SessionBusyError(session.id, "active_session");
    }
    const attachments = input.attachments ?? [];
    const workspaceFileRefs = input.workspaceFileRefs ?? [];
    const latestPrompt = normalizeLatestPrompt(input.prompt);
    let providerPrompt = appendAttachmentPrompt(
      prependQuoteContextToPrompt(input.prompt, input.quote),
      attachments,
    );
    if (targetAccount && !session.handoffPending) {
      const summary = buildFailoverContextSummary(this.ctx.historyStore.listRecentEntries(session.id, 120), 4_000);
      if (summary) providerPrompt = summary + "\n\n本轮用户指令：\n" + providerPrompt;
    }
    if (session.handoffPending) providerPrompt = await this.ctx.handoffs.firstPrompt(session, providerPrompt);
    if (sessionType === "development") {
      providerPrompt = await appendWorkspaceFileReferencePrompt(
        providerPrompt,
        workspacePath,
        workspaceFileRefs,
      );
    }
    if (bridgeReplay && providerSessionId !== previousProviderSessionId) {
      providerPrompt = buildBridgePrompt(bridgeReplay, providerPrompt);
    }
    providerPrompt = applyOfficePlanModePrompt(providerPrompt, input.officePlanMode);
    operation?.assertActive();
    // 清除继承设置仍属于准备阶段，失败或取消不能误判成已发送 turn/start。
    if (!runtimeConfig.reasoningEffort && this.ctx.appServerClient.updateThreadSettings) {
      await this.ctx.appServerClient.updateThreadSettings(
        providerSessionId,
        { reasoningEffort: null },
        operation ? { signal: operation.controller.signal } : undefined,
      );
      operation?.assertActive();
    }
    await this.ctx.applyMemoryModeBestEffort(
      providerSessionId,
      memoryMode,
      operation?.controller.signal,
    );
    operation?.assertActive();
    const generatedImageSnapshot = this.ctx.generatedImageCollector.snapshot();
    const generatedImageArchiveCursor =
      await this.ctx.generatedImages.captureArchiveCursor(providerSessionId);
    if (previousProviderSessionId && providerSessionId !== previousProviderSessionId) {
      await this.ctx.resetMemoryContext(session);
    }
    const memoryContext = memoryTurnContext(session, input.prompt, "codex", input.clientUserMessageId);
    const preparedMemory = await prepareGatewayMemory(this.ctx.gatewayMemory, memoryContext);
    operation?.assertActive();
    operation?.beginTurn();
    let activeTurnId: string | undefined;
    try {
      activeTurnId = await this.ctx.appServerClient.startTurn({
        threadId: providerSessionId,
        clientUserMessageId: input.clientUserMessageId,
        prompt: providerPrompt,
        gatewayMemoryReference: gatewayMemoryReference(preparedMemory),
        attachments,
        cwd: workspacePath,
        ...executionContext.turnPermissionOptions,
        model: runtimeConfig.model,
        reasoningEffort: runtimeConfig.reasoningEffort,
        serviceTier: runtimeConfig.serviceTier,
        skill,
      });
    } catch (error) {
      if (providerConfig?.type === "openai-compatible" && error instanceof Error) {
        webCapabilities(this.ctx.config.dataDir).failure(session.id, error.message);
      }
      // 已发送但未确认的启动不能恢复为可重试终态，避免重复执行用户任务。
      const current = this.ctx.getSessionById(session.id);
      if (
        error instanceof CodexAppServerTransientError && error.requestSent
        && current?.status === "starting"
      ) {
        const unconfirmed = this.ctx.sessionStore.updateSession(session.id, (existing) => ({
          ...existing,
          status: "running",
          providerSessionId,
          ...(session.handoffPending ? { handoffPending: false } : {}),
          finishedAt: undefined,
          lastUpdatedAt: nowIso(),
        }));
        if (unconfirmed) this.ctx.events.emitSessionStatus(unconfirmed);
      }
      if (operation?.cancellationRequested && this.ctx.getSessionById(session.id)?.activeTurnId) {
        await this.ctx.cancelStartedCodexTurn(session.id, providerSessionId);
        throw error;
      }
      if (
        !session.internalOrigin
        && !input.internalOrigin
        && this.ctx.sessionFailover
        && (!providerConfig || providerConfig.type === "codex")
        && !(error instanceof CodexAppServerTransientError && error.requestSent)
        && this.ctx.getSessionById(session.id)?.status === "starting"
        && !this.ctx.getSessionById(session.id)?.activeTurnId
      ) {
        const failedAccountId =
          targetAccount || session.codexAccountId
          || this.ctx.resolveActiveCodexAccountId?.(session.providerConfigId)
          || "default";
        const res = await this.ctx.sessionFailover.tryHandleStartupRateLimit({
          runtime: "codex",
          providerConfigId: session.providerConfigId,
          failedAccountId,
          model: runtimeConfig.model,
          error,
          attempt: 0,
        });
        if (res.action === "retry") {
          this.ctx.events.emitSessionUserInput(
            session.id,
            input.prompt,
            attachments,
            workspaceFileRefs,
            input.clientUserMessageId,
            input.officePlanMode === true,
            input.quote,
          );
          const summary = buildFailoverContextSummary(
            this.ctx.historyStore.listRecentEntries(session.id, 120),
            4_000,
          );
          const bridgedPrompt = summary
            ? `${summary}\n\n本轮用户指令：\n${providerPrompt}`
            : providerPrompt;
          const latest = this.ctx.getSessionById(session.id) ?? session;
          this.ctx.sessionFailover.recordRetries(session.id);
          await this.ctx.sessionFailover.retryCodexSessionInPlace(latest, res.nextAccountId, bridgedPrompt);
          return this.ctx.getSessionById(session.id);
        }
        if (res.message) throw new Error(res.message);
      }
      throw error;
    }
    // ACK 已到达，即使用户此时停止，本次原文中的明确纠正仍是已送达证据。
    if (session.handoffPending) {
      this.ctx.sessionStore.updateSession(session.id, (current) => ({ ...current, handoffPending: false }));
    }
    this.ctx.events.emitSessionUserInput(
      session.id,
      input.prompt,
      attachments,
      workspaceFileRefs,
      input.clientUserMessageId,
      input.officePlanMode === true,
      input.quote,
    );
    if (operation?.cancellationRequested) {
      await this.ctx.recordMemoryDelivery(memoryContext, preparedMemory, activeTurnId);
      await this.ctx.cancelStartedCodexTurn(session.id, providerSessionId, activeTurnId);
      throw new CodexAppServerTransientError("cancelled", "会话启动已取消");
    }
    this.ctx.generatedImages.rememberSnapshot(
      session.id,
      activeTurnId,
      generatedImageSnapshot,
    );
    this.ctx.generatedImages.rememberArchiveCursor(
      session.id,
      activeTurnId,
      generatedImageArchiveCursor,
    );

    const runningSession = this.ctx.sessionStore.updateSession(
      session.id,
      (existingSession) => ({
        ...existingSession,
        workspacePath: sessionType === "assistant" ? "" : workspacePath,
        providerSessionId,
        pastProviderSessionIds: mergePastProviderSessionIds(
          existingSession.pastProviderSessionIds,
          previousProviderSessionId,
          providerSessionId,
        ),
        title: latestPrompt ?? existingSession.title,
        status: "running",
        activeTurnId,
        latestPrompt: latestPrompt ?? existingSession.latestPrompt,
        canResume: true,
        resumeStatus: "resumable",
        resumeFailureReason: undefined,
        modelOverride: runtimeConfig.model,
        modelLabel:
          bridgeModelLabel ?? runtimeConfig.model ?? existingSession.modelLabel,
        modelProvider:
          boundModelProvider
          ?? bridgeModelProvider
          ?? existingSession.modelProvider,
        reasoningEffort: runtimeConfig.reasoningEffort,
        serviceTier: runtimeConfig.serviceTier ?? undefined,
        permissionMode: input.officePlanMode === true
          ? existingSession.permissionMode
          : executionContext.permissionMode,
        scheduleToolsEnabled: existingSession.scheduleToolsEnabled !== false
          && input.scheduleToolsEnabled !== false,
        memoryMode,
        finishedAt: undefined,
        lastTurnStartedAt: nowIso(),
        lastUpdatedAt: nowIso(),
      }),
    );

    if (runningSession) {
      this.ctx.events.emitSessionStatus(runningSession);
      void this.ctx.refreshSessionModelMetadata(runningSession.id);
      await this.ctx.recordMemoryDelivery(memoryContext, preparedMemory, activeTurnId);
      return this.ctx.getSessionById(session.id) ?? runningSession;
    }

    return this.ctx.getSessionById(session.id);
  }
}
