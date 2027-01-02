import { parseClientMessageId } from "./botgroup-send-dedupe.js";
import { readTimelineRoute } from "./botgroup-timeline-route.js";
import {parseClick} from "./botgroup-review-decision.js";
import type http from "node:http";
import { AiDraftGenerationError } from "../ai-draft-generator.js";
import { InputRequestError, parseResolveInputBody } from "../structured-input.js";
import { TaskBotValidationError } from "../taskbot-types.js";
import { BotGroupAiCommitError, type CommitBotGroupAiInput } from "./botgroup-ai-draft.js";
export { handleBotGroupAttachmentRoute } from "./botgroup-attachment.js";
export { handleBotGroupFileRoute } from "./botgroup-files.js";
export { handleBotGroupGitRoute, type BotGroupGitRouteOptions } from "./botgroup-git.js";
import { handleBotGroupGitRoute, type BotGroupGitRouteOptions } from "./botgroup-git.js";
import type { BotGroupService } from "./botgroup-service.js";
import {
  assertValidGroupId,
  BotGroupValidationError,
  type CreateBotGroupInput,
  type UpdateBotGroupGlobalSettingsInput,
  type UpdateBotGroupInput,
} from "./botgroup-types.js";

export interface BotGroupRouteResponse {
  status: number;
  body: unknown;
}

export interface BotGroupAdminRouteRequest {
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  authorized: boolean;
  readBody: (maxBytes?: number) => Promise<unknown>;
  signal?: AbortSignal;
}

function normalizeBotGroupPath(pathname: string): string | undefined {
  if (pathname === "/botgroups" || pathname.startsWith("/botgroups/")) {
    return pathname;
  }
  if (pathname === "/api/botgroups" || pathname.startsWith("/api/botgroups/")) {
    return pathname.slice(4);
  }
  return undefined;
}

function asRecord(value: unknown, errorMessage = "请求体必须为 JSON 对象"): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BotGroupValidationError(errorMessage, "botgroup_invalid_json", 400);
  }
  return value as Record<string, unknown>;
}

function parseOptionalInt(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? Math.floor(num) : undefined;
}

function toErrorResponse(error: unknown): BotGroupRouteResponse {
  if (error instanceof AiDraftGenerationError) {
    return {
      status: error.statusCode,
      body: { ok: false, error: error.code, message: error.message },
    };
  }
  if (error instanceof InputRequestError) {
    return {
      status: error.statusCode,
      body: { ok: false, error: error.code, message: error.message },
    };
  }
  if (error instanceof BotGroupAiCommitError) {
    return {
      status: error.statusCode,
      body: error.toResponseBody(),
    };
  }
  if (error instanceof BotGroupValidationError &&
      (error.code.startsWith("botgroup_task_") || error.code.startsWith("botgroup_todo_") || error.code === "botgroup_busy_confirm_required" || error.code === "botgroup_review_conflict")) {
    return { status: error.statusCode, body: { ok: false, error: error.code, message: error.message, ...error.details } };
  }
  if (error instanceof BotGroupValidationError || error instanceof TaskBotValidationError) {
    return {
      status: error.statusCode,
      body: { ok: false, error: error.code, message: error.message },
    };
  }
  if (error instanceof URIError) {
    return {
      status: 400,
      body: { ok: false, error: "botgroup_invalid_uri", message: "请求路径编码不正确" },
    };
  }
  const code = error instanceof Error ? error.message : "";
  if (code === "invalid_json_body") {
    return { status: 400, body: { ok: false, error: code, message: "请求体不是合法的 JSON" } };
  }
  if (code === "request_body_too_large") {
    return { status: 413, body: { ok: false, error: code, message: "请求内容超出大小上限" } };
  }
  if (code === "workspace_not_allowed") {
    return { status: 403, body: { ok: false, error: code, message: "所选工作目录不在 Gateway 允许范围内" } };
  }
  return {
    status: 500,
    body: { ok: false, error: "botgroup_internal_error", message: code || "研发群服务处理失败" },
  };
}

/**
 * 处理研发群 SSE 实时增量事件流（GET /botgroups/:groupId/stream?afterSeq=）。
 * 返回 true 表示已接管响应流。
 */
export async function handleBotGroupStreamRoute(input: {
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  authorized: boolean;
  req: http.IncomingMessage;
  res: http.ServerResponse;
  service: BotGroupService;
}): Promise<boolean> {
  const normalized = normalizeBotGroupPath(input.pathname);
  if (!normalized || input.method !== "GET") return false;
  const match = normalized.match(/^\/botgroups\/([^/]+)\/stream$/);
  if (!match) return false;

  if (!input.authorized) {
    input.res.statusCode = 401;
    input.res.setHeader("Content-Type", "application/json; charset=utf-8");
    input.res.end(JSON.stringify({ ok: false, error: "unauthorized", message: "缺少有效认证信息" }));
    return true;
  }

  let groupId: string;
  try {
    groupId = assertValidGroupId(decodeURIComponent(match[1]!));
    const group = await input.service.getGroup(groupId);
    if (!group) {
      input.res.statusCode = 404;
      input.res.setHeader("Content-Type", "application/json; charset=utf-8");
      input.res.end(JSON.stringify({ ok: false, error: "botgroup_not_found", message: "找不到指定的研发群" }));
      return true;
    }
  } catch (error) {
    const errResp = toErrorResponse(error);
    input.res.statusCode = errResp.status;
    input.res.setHeader("Content-Type", "application/json; charset=utf-8");
    input.res.end(JSON.stringify(errResp.body));
    return true;
  }

  input.res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const writeSse = (eventName: string, data: unknown): void => {
    if (input.res.writableEnded) return;
    input.res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // 若客户端带了 afterSeq，建连后立刻补发断线期间遗漏的消息。
  const afterSeq = parseOptionalInt(input.searchParams.get("afterSeq"));
  if (afterSeq !== undefined) {
    try {
      const delta = await input.service.getTimeline(groupId, { afterSeq, limit: 100 });
      for (const msg of delta.messages) {
        writeSse("message", { type: "message", groupId, seq: msg.seq, payload: msg, at: msg.createdAt });
      }
      writeSse("ask_updated", {
        type: "ask_updated",
        groupId,
        payload: {
          changes: [],
          pendingAsk: delta.group.stats.pendingAsk,
          pendingAskCount: delta.group.stats.pendingAskCount,
          ...(delta.group.stats.pendingAskQuestion
            ? { pendingAskQuestion: delta.group.stats.pendingAskQuestion }
            : {}),
          pendingAsks: delta.group.stats.pendingAsks,
        },
        at: new Date().toISOString(),
      });
      writeSse("live", { type: "live", groupId, payload: { liveActivities: delta.liveActivities }, at: new Date().toISOString() });
      writeSse("pause_updated", {
        type: "pause_updated",
        groupId,
        payload: { pauseState: delta.group.stats.pauseState ?? null },
        at: new Date().toISOString(),
      });
    } catch {
      // 忽略补发异常，保持流活跃。
    }
  }

  // 无论是否传 afterSeq，建连/重连均补发当前活跃流式气泡首帧 replace 快照。
  for (const snapshotEvent of input.service.getLiveStreamSnapshots(groupId)) {
    writeSse(snapshotEvent.type, snapshotEvent);
  }

  const unsubscribe = input.service.subscribe(groupId, (ev) => {
    writeSse(ev.type, ev);
  });

  const pingTimer = setInterval(() => {
    writeSse("ping", { type: "ping", groupId, at: new Date().toISOString() });
  }, 25_000);
  pingTimer.unref?.();

  const cleanup = (): void => {
    clearInterval(pingTimer);
    unsubscribe();
  };

  input.req.on("close", cleanup);
  input.res.on("close", cleanup);
  return true;
}

/** 处理研发群 REST 管理、群聊与流水线门禁路由（/botgroups 与 /api/botgroups）。 */
export async function handleBotGroupRoute(
  request: BotGroupAdminRouteRequest,
  service: BotGroupService,
  options?: BotGroupGitRouteOptions,
): Promise<BotGroupRouteResponse | undefined> {
  const normalized = normalizeBotGroupPath(request.pathname);
  if (!normalized) return undefined;

  if (!request.authorized) {
    return { status: 401, body: { ok: false, error: "unauthorized", message: "缺少有效认证信息" } };
  }

  const gitResponse = await handleBotGroupGitRoute(request, service, options);
  if (gitResponse) {
    return gitResponse;
  }

  const { method, searchParams } = request;
  try {
    if (normalized === "/botgroups") {
      if (method === "GET") {
        const groups = await service.listGroups();
        return { status: 200, body: { ok: true, groups } };
      }
      if (method === "POST") {
        const body = asRecord(await request.readBody(128 * 1024));
        const group = await service.createGroup(body as unknown as CreateBotGroupInput);
        return { status: 201, body: { ok: true, group } };
      }
    }

    if (normalized === "/botgroups/settings") {
      if (method === "GET") {
        const settings = await service.getGlobalSettings();
        return { status: 200, body: { ok: true, settings } };
      }
      if (method === "PUT" || method === "PATCH") {
        const body = asRecord(await request.readBody(32 * 1024));
        const settings = await service.updateGlobalSettings(
          body as unknown as UpdateBotGroupGlobalSettingsInput,
        );
        return { status: 200, body: { ok: true, settings } };
      }
    }

    if (normalized === "/botgroups/ai-draft" && method === "POST") {
      const body = asRecord(await request.readBody(64 * 1024));
      const str = (v: unknown, maxLen: number): string | undefined => {
        if (typeof v !== "string") return undefined;
        const t = v.trim();
        return t ? t.slice(0, maxLen) : undefined;
      };
      const result = await service.generateAiDraft({
        prompt: typeof body.prompt === "string" ? body.prompt : "",
        workspacePath: str(body.workspacePath, 1024),
        preferReuseExisting: typeof body.preferReuseExisting === "boolean" ? body.preferReuseExisting : undefined,
        maxNewBots: typeof body.maxNewBots === "number" ? body.maxNewBots : undefined,
        selection: {
          provider: str(body.provider, 80),
          providerConfigId: str(body.providerConfigId, 160),
          model: str(body.model, 160),
          reasoningEffort: str(body.reasoningEffort, 80),
        },
        signal: request.signal,
      });
      return { status: 200, body: result };
    }

    if (normalized === "/botgroups/ai-commit" && method === "POST") {
      const body = asRecord(await request.readBody(256 * 1024));
      const result = await service.commitAiGroup(body as unknown as CommitBotGroupAiInput);
      return { status: 201, body: result };
    }

    if (normalized === "/botgroups/pending-asks" && method === "GET") {
      const rawSort = searchParams.get("sort");
      if (rawSort !== null && rawSort !== "" && rawSort !== "oldest" && rawSort !== "newest") {
        throw new BotGroupValidationError("sort 仅支持 oldest 或 newest", "botgroup_invalid_request", 400);
      }
      const sort: "oldest" | "newest" = rawSort === "newest" ? "newest" : "oldest";
      return { status: 200, body: await service.listPendingAsks(sort) };
    }

    if (normalized === "/botgroups/task-board/badge" && method === "GET") {
      const badge = await service.getTaskBoardBadge();
      return { status: 200, body: badge };
    }

    if (normalized === "/botgroups/task-board" && method === "GET") {
      const rawRange = searchParams.get("range");
      const range = rawRange === "7d" || rawRange === "open" ? rawRange : "today";
      const includeIgnored =
        searchParams.get("includeIgnored") === "1" || searchParams.get("includeIgnored") === "true";
      const board = await service.getTaskBoard({
        groupId: searchParams.get("groupId")?.trim() || undefined,
        range,
        includeIgnored,
        limitPerColumn: parseOptionalInt(searchParams.get("limitPerColumn")),
      });
      return { status: 200, body: board };
    }

    const retry = normalized.match(/^\/botgroups\/([^/]+)\/tasks\/([^/]+)\/retry-synthesis$/);
    if (retry && method === "POST") {
      const groupId = assertValidGroupId(decodeURIComponent(retry[1]!));
      const body = asRecord(await request.readBody(4096));
      if (body.waveKey !== undefined && (typeof body.waveKey !== "string" || !body.waveKey.trim()))
        throw new BotGroupValidationError("波次标识无效", "synthesis_invalid_wave", 400);
      return { status:200, body:await service.retrySynthesis(groupId, decodeURIComponent(retry[2]!), body.waveKey) };
    }

    const active = normalized.match(/^\/botgroups\/([^/]+)\/active-tasks$/);
    if (active && method === "GET") {
      const id = assertValidGroupId(decodeURIComponent(active[1]!));
      return {status: 200, body: await service.getUnsettledTasksSummary(id)};
    }

    const settleInterrupted = normalized.match(/^\/botgroups\/([^/]+)\/tasks\/settle-interrupted$/);
    if (settleInterrupted && method === "POST") {
      const id = assertValidGroupId(decodeURIComponent(settleInterrupted[1]!));
      const body = asRecord(await request.readBody(16 * 1024));
      const rawMode = body.mode;
      if (rawMode !== undefined && rawMode !== "selected" && rawMode !== "all_safe") {
        throw new BotGroupValidationError("清理模式无效，仅支持 selected 或 all_safe", "botgroup_invalid_request", 400);
      }
      const mode: "selected" | "all_safe" = rawMode ?? "selected";
      let taskIds: string[] | undefined;
      if (body.taskIds !== undefined) {
        if (!Array.isArray(body.taskIds) || !body.taskIds.every((item) => typeof item === "string")) {
          throw new BotGroupValidationError("taskIds 必须为字符串数组", "botgroup_invalid_request", 400);
        }
        taskIds = body.taskIds;
      }
      if (mode === "selected" && (!taskIds || taskIds.length === 0)) {
        throw new BotGroupValidationError("mode=selected 时必须提供至少 1 个 taskId", "botgroup_invalid_request", 400);
      }
      let expectedRevisions: Record<string, number> | undefined;
      if (body.expectedRevisions !== undefined) {
        const revObj = asRecord(body.expectedRevisions, "expectedRevisions 必须为对象");
        expectedRevisions = {};
        for (const [k, v] of Object.entries(revObj)) {
          if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
            throw new BotGroupValidationError(`expectedRevisions[${k}] 必须为非负整数`, "botgroup_invalid_request", 400);
          }
          expectedRevisions[k] = v;
        }
      }
      let reason: string | undefined;
      if (body.reason !== undefined) {
        if (typeof body.reason !== "string") {
          throw new BotGroupValidationError("reason 必须为字符串", "botgroup_invalid_request", 400);
        }
        if ([...body.reason.trim()].length > 120) {
          throw new BotGroupValidationError("reason 长度不得超过 120 字", "botgroup_invalid_request", 400);
        }
        reason = body.reason;
      }
      const res = await service.settleInterruptedTasks(id, { mode, taskIds, expectedRevisions, reason });
      return { status: res.conflict ? 409 : 200, body: res.body };
    }

    const todoMatch = normalized.match(/^\/botgroups\/([^/]+)\/todos(?:\/(auto-config|clear-done|todo_[a-f0-9-]{12})(\/dispatch)?)?$/);
    if (todoMatch) {
      const id = assertValidGroupId(decodeURIComponent(todoMatch[1]!));
      const key = todoMatch[2] ?? "";
      const dispatch = !!todoMatch[3];
      const allowed = !key ? ["GET", "POST"] : key.startsWith("todo_")
        ? dispatch ? ["POST"] : ["PATCH", "DELETE"]
        : dispatch ? [] : [key === "auto-config" ? "PATCH" : "POST"];
      if (allowed.includes(method)) {
        const body = method === "GET" || method === "DELETE" || key === "clear-done"
          ? {} : asRecord(await request.readBody(16 * 1024));
        const data = await service.todos.request(id, method, key, body, searchParams, dispatch);
        return { status: method === "POST" && !key ? 201 : 200, body: { ok: true, ...data } };
      }
    }

    const groupRootMatch = normalized.match(/^\/botgroups\/([^/]+)$/);
    if (groupRootMatch) {
      const groupId = assertValidGroupId(decodeURIComponent(groupRootMatch[1]!));
      if (method === "GET") {
        const group = await service.getGroup(groupId);
        if (!group) return { status: 404, body: { ok: false, error: "botgroup_not_found", message: "找不到指定的研发群" } };
        return { status: 200, body: { ok: true, group } };
      }
      if (method === "PUT" || method === "PATCH") {
        const body = asRecord(await request.readBody(128 * 1024));
        const group = await service.updateGroup(groupId, body as unknown as UpdateBotGroupInput);
        return { status: 200, body: { ok: true, group } };
      }
      if (method === "DELETE") {
        const deleted = await service.deleteGroup(groupId);
        if (!deleted) return { status: 404, body: { ok: false, error: "botgroup_not_found", message: "找不到指定的研发群" } };
        return { status: 200, body: { ok: true } };
      }
    }

    if (method === "GET") {
      const response = await readTimelineRoute(normalized, searchParams, service);
      if (response) return response;
    }

    const callbackMatch = normalized.match(/^\/botgroups\/([^/]+)\/task-callback$/);
    if (callbackMatch && method === "POST") {
      const groupId = assertValidGroupId(decodeURIComponent(callbackMatch[1]!));
      const result = await service.taskCallbacks.manual(groupId, asRecord(await request.readBody(64 * 1024)));
      return { status: 200, body: { ok: true, ...result } };
    }

    const boardResume = normalized.match(/^\/botgroups\/([^/]+)\/task-board\/tasks\/([^/]+)\/resume$/);
    if (boardResume && method === "POST") {
      const groupId = assertValidGroupId(decodeURIComponent(boardResume[1]!));
      const taskId = decodeURIComponent(boardResume[2]!).trim();
      const body = asRecord((await request.readBody(8 * 1024)) ?? {});
      const result = await service.resumeTaskBoardTask(groupId, taskId, {
        clientRequestId: body.clientRequestId,
        expectedUpdatedAt: body.expectedUpdatedAt,
      });
      return { status: 200, body: result };
    }

    const boardTaskMatch = normalized.match(/^\/botgroups\/([^/]+)\/task-board\/tasks\/([^/]+)$/);
    if (boardTaskMatch && method === "PATCH") {
      const groupId = assertValidGroupId(decodeURIComponent(boardTaskMatch[1]!));
      const taskId = decodeURIComponent(boardTaskMatch[2]!).trim();
      const body = asRecord(await request.readBody(32 * 1024));
      const result = await service.patchTaskBoardTask(groupId, taskId, {
        action: body.action,
        applyToMergeGroup: typeof body.applyToMergeGroup === "boolean" ? body.applyToMergeGroup : undefined,
      });
      return { status: 200, body: { ok: true, ...result } };
    }

    const boardMergesMatch = normalized.match(/^\/botgroups\/([^/]+)\/task-board\/merges$/);
    if (boardMergesMatch && method === "POST") {
      const groupId = assertValidGroupId(decodeURIComponent(boardMergesMatch[1]!));
      const body = asRecord(await request.readBody(32 * 1024));
      const mergeGroup = await service.createTaskBoardMerge(groupId, {
        primaryTaskId: body.primaryTaskId,
        secondaryTaskId: body.secondaryTaskId,
        label: body.label,
        summary: body.summary,
      });
      return { status: 201, body: { ok: true, mergeGroup } };
    }

    const boardMergeItemMatch = normalized.match(/^\/botgroups\/([^/]+)\/task-board\/merges\/([^/]+)$/);
    if (boardMergeItemMatch && method === "DELETE") {
      const groupId = assertValidGroupId(decodeURIComponent(boardMergeItemMatch[1]!));
      const mergeId = decodeURIComponent(boardMergeItemMatch[2]!).trim();
      const taskId = searchParams.get("taskId")?.trim() || undefined;
      const unmergedTaskIds = await service.deleteTaskBoardMerge(groupId, mergeId, taskId);
      return { status: 200, body: { ok: true, unmergedTaskIds } };
    }

    const sessionsListMatch = normalized.match(/^\/botgroups\/([^/]+)\/sessions$/);
    if (sessionsListMatch && method === "GET") {
      const groupId = assertValidGroupId(decodeURIComponent(sessionsListMatch[1]!));
      const result = await service.listGroupSessions(groupId, {
        limit: parseOptionalInt(searchParams.get("limit")),
      });
      return { status: 200, body: { ok: true, ...result } };
    }

    const sessionEventsMatch = normalized.match(/^\/botgroups\/([^/]+)\/sessions\/([^/]+)\/events$/);
    if (sessionEventsMatch && method === "GET") {
      const groupId = assertValidGroupId(decodeURIComponent(sessionEventsMatch[1]!));
      const sessionId = decodeURIComponent(sessionEventsMatch[2]!);
      const result = await service.getGroupSessionEvents(groupId, sessionId, {
        limit: parseOptionalInt(searchParams.get("limit")),
      });
      return { status: 200, body: { ok: true, ...result } };
    }

    const messagesMatch = normalized.match(/^\/botgroups\/([^/]+)\/messages$/);
    if (messagesMatch && method === "POST") {
      const groupId = assertValidGroupId(decodeURIComponent(messagesMatch[1]!));
      const body = asRecord(await request.readBody(256 * 1024));
      const clientMessageId = parseClientMessageId(body.clientMessageId);
      let replyToAskSeq: number | undefined;
      if (body.replyToAskSeq !== undefined && body.replyToAskSeq !== null) {
        if (
          typeof body.replyToAskSeq !== "number"
          || !Number.isInteger(body.replyToAskSeq)
          || body.replyToAskSeq <= 0
        ) {
          throw new BotGroupValidationError("replyToAskSeq 必须为正整数", "botgroup_invalid_ask_ref", 400);
        }
        replyToAskSeq = body.replyToAskSeq;
      }
      let replyToAskId: string | undefined;
      if (body.replyToAskId !== undefined && body.replyToAskId !== null) {
        if (typeof body.replyToAskId !== "string" || !body.replyToAskId.trim()) {
          throw new BotGroupValidationError("replyToAskId 必须为非空字符串", "botgroup_invalid_ask_ref", 400);
        }
        replyToAskId = body.replyToAskId.trim();
      }
      let replyToSeq: number | undefined;
      if (body.replyToSeq !== undefined && body.replyToSeq !== null) {
        if (
          typeof body.replyToSeq !== "number"
          || !Number.isInteger(body.replyToSeq)
          || body.replyToSeq <= 0
        ) {
          throw new BotGroupValidationError("replyToSeq 必须为正整数", "invalid_quote_ref", 400);
        }
        replyToSeq = body.replyToSeq;
      }
      const result = await service.sendGroupMessage(groupId, {
        ...(clientMessageId ? { clientMessageId } : {}),
        click:parseClick(body),
        content: String(body.content ?? ""),
        mentions: Array.isArray(body.mentions) ? body.mentions.map(String) : undefined,
        senderName: typeof body.senderName === "string" ? body.senderName : undefined,
        attachments: body.attachments,
        interrupt: body.interrupt === true || body.forceInterrupt === true,
        deliveryMode: body.deliveryMode === "queue" ? "queue" : "auto",
        ...(replyToAskSeq !== undefined ? { replyToAskSeq } : {}),
        ...(replyToAskId !== undefined ? { replyToAskId } : {}),
        ...(replyToSeq !== undefined ? { replyToSeq } : {}),
        ...(body.quote !== undefined && body.quote !== null ? { quote: body.quote } : {}),
      });
      if (result.deduped || ("alreadyResolved" in result && result.alreadyResolved)) {
        return { status: 200, body: { ok: true, ...result } };
      }
      return { status: 201, body: { ok: true, ...result } };
    }

    const transferMatch = normalized.match(/^\/botgroups\/([^/]+)\/transfer$/);
    if (transferMatch && method === "POST") {
      const sourceGroupId = assertValidGroupId(decodeURIComponent(transferMatch[1]!));
      const body = asRecord(await request.readBody(64 * 1024));
      if (typeof body.targetGroupId !== "string" || !body.targetGroupId.trim()) {
        throw new BotGroupValidationError("必须指定目标协作群 targetGroupId", "botgroup_invalid_request", 400);
      }
      if (typeof body.content !== "string") {
        throw new BotGroupValidationError("转交内容 content 必须为字符串", "botgroup_transfer_invalid_content", 400);
      }
      let sourceSeq: number | undefined;
      if (body.sourceSeq !== undefined && body.sourceSeq !== null) {
        if (typeof body.sourceSeq !== "number" || !Number.isSafeInteger(body.sourceSeq) || body.sourceSeq <= 0) {
          throw new BotGroupValidationError("sourceSeq 必须为正整数", "botgroup_invalid_request", 400);
        }
        sourceSeq = body.sourceSeq;
      }
      if (body.mentions !== undefined && !Array.isArray(body.mentions)) {
        throw new BotGroupValidationError("mentions 必须为字符串数组", "botgroup_invalid_request", 400);
      }
      if (body.autoCallback !== undefined && typeof body.autoCallback !== "boolean") {
        throw new BotGroupValidationError("autoCallback 必须为布尔值", "botgroup_invalid_request", 400);
      }
      if (body.includeArtifacts !== undefined && typeof body.includeArtifacts !== "boolean") {
        throw new BotGroupValidationError("includeArtifacts 必须为布尔值", "botgroup_invalid_request", 400);
      }
      if (body.clientTransferId !== undefined && typeof body.clientTransferId !== "string") {
        throw new BotGroupValidationError("clientTransferId 必须为字符串", "botgroup_invalid_request", 400);
      }
      const { response, idempotent } = await service.transferGroupMessage(sourceGroupId, {
        targetGroupId: body.targetGroupId.trim(),
        ...(sourceSeq !== undefined ? { sourceSeq } : {}),
        content: body.content,
        ...(Array.isArray(body.mentions) ? { mentions: body.mentions.map(String) } : {}),
        ...(typeof body.autoCallback === "boolean" ? { autoCallback: body.autoCallback } : {}),
        ...(typeof body.includeArtifacts === "boolean" ? { includeArtifacts: body.includeArtifacts } : {}),
        ...(typeof body.clientTransferId === "string" ? { clientTransferId: body.clientTransferId } : {}),
      });
      return { status: idempotent ? 200 : 201, body: response };
    }

    const askDismissMatch = normalized.match(/^\/botgroups\/([^/]+)\/asks\/([^/]+)\/dismiss$/);
    if (askDismissMatch && method === "POST") {
      const groupId = assertValidGroupId(decodeURIComponent(askDismissMatch[1]!));
      const askRef = decodeURIComponent(askDismissMatch[2]!).trim();
      let body: Record<string, unknown> = {};
      try {
        body = asRecord(await request.readBody(16 * 1024));
      } catch {
        // 兼容无请求体的 POST /dismiss 调用
      }
      const result = await service.dismissAskUser(
        groupId,
        askRef,
        typeof body.reason === "string" ? body.reason : undefined,
      );
      return { status: 200, body: { ok: true, ...result } };
    }

    const interruptMatch = normalized.match(/^\/botgroups\/([^/]+)\/interrupt$/);
    if (interruptMatch && method === "POST") {
      const groupId = assertValidGroupId(decodeURIComponent(interruptMatch[1]!));
      let body: Record<string, unknown> = {};
      try {
        body = asRecord(await request.readBody(32 * 1024));
      } catch {
        // 兼容无请求体的旧客户端 POST /interrupt 调用
      }
      const stats = await service.interruptGroupWithStats(groupId, {
        botId: typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined,
        resetSession: typeof body.resetSession === "boolean" ? body.resetSession : undefined,
      });
      if (!stats.ok) {
        return {
          status: 200,
          body: {
            ok: false,
            partial: true,
            error: "interrupt_timeout",
            interrupted: stats.interrupted,
            interruptedCount: stats.interrupted,
            timedOutCount: stats.timedOutCount,
            timedOutBotIds: stats.timedOutBotIds,
            message: "部分成员会话中断超时，系统已清理状态并继续回收底层进程",
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          interrupted: stats.interrupted,
          interruptedCount: stats.interrupted,
          timedOutCount: 0,
        },
      };
    }

    const resetContextMatch = normalized.match(/^\/botgroups\/([^/]+)\/reset-context$/);
    if (resetContextMatch && method === "POST") {
      const groupId = assertValidGroupId(decodeURIComponent(resetContextMatch[1]!));
      await service.resetGroupContext(groupId);
      return { status: 200, body: { ok: true } };
    }

    const resumeMatch = normalized.match(/^\/botgroups\/([^/]+)\/resume$/);
    if (resumeMatch && method === "POST") {
      const groupId = assertValidGroupId(decodeURIComponent(resumeMatch[1]!));
      let body: Record<string, unknown> = {};
      try {
        body = asRecord(await request.readBody(32 * 1024));
      } catch {
        // 允许空请求体调用一键继续
      }
      const pauseId = typeof body.pauseId === "string" && body.pauseId.trim() ? body.pauseId.trim() : undefined;
      const rawRootSeq = body.taskRootSeq;
      const taskRootSeq = typeof rawRootSeq === "number" && Number.isSafeInteger(rawRootSeq) && rawRootSeq > 0
        ? rawRootSeq
        : undefined;
      const result = await service.resumePausedGroup(groupId, { pauseId, taskRootSeq });
      return { status: 200, body: { ok: true, ...result } };
    }

    const inputResolveMatch = normalized.match(/^\/botgroups\/([^/]+)\/inputs\/([^/]+)\/resolve$/);
    if (inputResolveMatch && method === "POST") {
      const groupId = assertValidGroupId(decodeURIComponent(inputResolveMatch[1]!));
      const requestId = decodeURIComponent(inputResolveMatch[2]!);
      const body = asRecord(await request.readBody(128 * 1024));
      const { answers, options } = parseResolveInputBody(body);
      const resolvedRequest = await service.resolveInputRequest(groupId, requestId, answers, options);
      return { status: 200, body: { ok: true, request: resolvedRequest } };
    }

    return { status: 404, body: { ok: false, error: "botgroup_route_not_found", message: "未找到对应的研发群接口" } };
  } catch (error) {
    return toErrorResponse(error);
  }
}
