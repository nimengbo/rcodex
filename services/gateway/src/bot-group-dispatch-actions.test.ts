import { TASKBOT_MAX_QUEUED_CHAT_MESSAGES } from "./taskbot-types.js";
import { BOT_MAX_ATTACHMENTS_PER_MESSAGE } from "./bot-attachment-shared.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBotGroupDispatchPromptDirective,
  CROSS_GROUP_INTENT_RE,
  extractAndStripBotGroupDispatchProposals,
  MAX_DISPATCH_ACTIONS_PER_TURN,
  parseGroupDispatchAttachmentRefs,
  resolveTargetDispatchGroup,
  type BotGroupDispatchTargetSummary,
} from "./bot-group-dispatch-actions.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import type { StartSessionRequest } from "./codex-session-manager.js";
import type { ServerMessage } from "./protocol.js";
import type { RemoteSession, SessionAttachment } from "./session.js";
import type { SessionTimelineEntry } from "./session-history.js";
import { handleTaskBotAdminRoute } from "./taskbot-route.js";
import { TaskBotService, type TaskBotSessionManager } from "./taskbot-service.js";
import type { TaskBotGroupDispatchProposal } from "./taskbot-types.js";
import { TaskBotStore } from "./taskbot-store.js";
import { createAttachmentFileName, ensurePathInside } from "./attachment.js";

class DualFakeSessionManager implements TaskBotSessionManager {
  readonly started: Array<StartSessionRequest & { memoryMode?: "enabled" | "disabled" }> = [];
  readonly continued: Array<{ sessionId: string; prompt: string; attachments?: SessionAttachment[] }> = [];
  private readonly sessions = new Map<string, RemoteSession>();
  private readonly eventsBySession = new Map<string, SessionTimelineEntry[]>();
  private readonly seqBySession = new Map<string, number>();
  private readonly listeners = new Set<(msg: ServerMessage) => void>();
  private readonly terminalWaiters = new Map<string, Array<(session: RemoteSession) => void>>();
  private seq = 0;

  replyFactory?: (input: {
    kind: "start" | "continue";
    prompt: string;
    hiddenInstructions?: string;
    internalOrigin?: unknown;
  }) => string;

  private finishSession(session: RemoteSession, answer: string): void {
    const seqNum = (this.seqBySession.get(session.id) ?? 0) + 1;
    this.seqBySession.set(session.id, seqNum);
    const existing = this.eventsBySession.get(session.id) ?? [];
    this.eventsBySession.set(session.id, [
      ...existing,
      {
        sequence: seqNum,
        message: {
          type: "session-output",
          sessionId: session.id,
          timestamp: new Date().toISOString(),
          payload: {
            sessionId: session.id,
            eventType: "item/completed",
            text: answer,
            jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: answer } },
          },
        },
      } as unknown as SessionTimelineEntry,
    ]);
    session.status = "completed";
    const waiters = this.terminalWaiters.get(session.id) ?? [];
    this.terminalWaiters.delete(session.id);
    for (const w of waiters) w(session);
    for (const l of this.listeners) {
      l({
        type: "session-finished",
        sessionId: session.id,
        timestamp: new Date().toISOString(),
        payload: { sessionId: session.id, status: "completed" },
      } as unknown as ServerMessage);
    }
  }

  async startSession(input: StartSessionRequest & { memoryMode?: "enabled" | "disabled" }): Promise<RemoteSession> {
    this.seq += 1;
    const id = `sess_${this.seq}`;
    const now = new Date().toISOString();
    const session: RemoteSession = {
      id,
      title: input.title ?? "session",
      sessionType: input.sessionType ?? "development",
      workspacePath: input.workspacePath ?? "",
      provider: input.provider ?? "codex",
      providerConfigId: input.providerConfigId,
      ...(input.runtimeConfig?.model ? { modelOverride: input.runtimeConfig.model } : {}),
      status: "running",
      createdAt: now,
      updatedAt: now,
      memoryMode: input.memoryMode,
    } as RemoteSession;
    this.sessions.set(id, session);
    this.started.push(input);
    const answer = this.replyFactory
      ? this.replyFactory({
          kind: "start",
          prompt: input.prompt,
          hiddenInstructions: input.hiddenInstructions,
          internalOrigin: input.internalOrigin,
        })
      : "默认答复";
    setTimeout(() => this.finishSession(session, answer), 5);
    return session;
  }

  async continueSession(input: {
    sessionId: string;
    prompt: string;
    attachments?: SessionAttachment[];
  }): Promise<RemoteSession | undefined> {
    const current = this.sessions.get(input.sessionId);
    if (!current) return undefined;
    this.continued.push(input);
    current.status = "running";
    const answer = this.replyFactory
      ? this.replyFactory({ kind: "continue", prompt: input.prompt })
      : `续聊答复: ${input.prompt}`;
    setTimeout(() => this.finishSession(current, answer), 5);
    return current;
  }

  getSessionById(sessionId: string): RemoteSession | undefined {
    return this.sessions.get(sessionId);
  }

  async waitForSessionTerminal(sessionId: string): Promise<RemoteSession> {
    const current = this.sessions.get(sessionId);
    if (!current) throw new Error(`missing session ${sessionId}`);
    if (current.status !== "running" && current.status !== "starting") return current;
    return new Promise((resolve) => {
      const list = this.terminalWaiters.get(sessionId) ?? [];
      list.push(resolve);
      this.terminalWaiters.set(sessionId, list);
    });
  }

  async interruptSession(): Promise<RemoteSession | undefined> {
    return undefined;
  }

  async getSessionEvents(sessionId: string): Promise<SessionTimelineEntry[]> {
    return this.eventsBySession.get(sessionId) ?? [];
  }

  listRecentSessionEvents(sessionId: string): SessionTimelineEntry[] {
    return this.eventsBySession.get(sessionId) ?? [];
  }

  onSessionEvent(listener: (message: ServerMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

async function seedBotChatAttachment(
  store: TaskBotStore,
  botId: string,
  originalName: string,
  bytes: Buffer,
  mimeType = "application/octet-stream",
): Promise<SessionAttachment> {
  const dir = store.chatAttachmentsDir(botId);
  await fs.mkdir(dir, { recursive: true });
  const { id, safeName, storedName } = createAttachmentFileName(originalName);
  const absPath = path.resolve(dir, storedName);
  ensurePathInside(dir, absPath);
  await fs.writeFile(absPath, bytes);
  const attachment: SessionAttachment = {
    id,
    originalName: safeName,
    mimeType,
    size: bytes.length,
    kind: mimeType.startsWith("image/") ? "image" : "file",
    absolutePath: absPath,
    relativePath: path.posix.join("taskbot-chat", botId, storedName),
  };
  await fs.writeFile(
    path.resolve(dir, `${id}.meta.json`),
    JSON.stringify({ botId, attachment, createdAt: new Date().toISOString() }, null, 2),
    "utf8",
  );
  return attachment;
}

function attachGroupDispatchBridge(
  taskBotService: TaskBotService,
  botGroupService: BotGroupService,
): void {
  const mapSummary = (g: Awaited<ReturnType<BotGroupService["listGroups"]>>[number]): BotGroupDispatchTargetSummary => {
    const enabledMembers = g.members.filter((m) => m.available);
    return {
      groupId: g.id,
      name: g.name,
      ...(g.description ? { description: g.description } : {}),
      memberHandles: enabledMembers.map((m) => m.handle),
      members: enabledMembers.map((m) => ({
        handle: m.handle,
        name: m.name,
        ...(m.isLead ? {isLead:true} : {}),
      })),
      busyCount: g.stats?.activeWorkerCount ?? 0,
    };
  };
  const listAvailableGroups = async () => {
    const all = await botGroupService.listGroups();
    return all.filter((g) => g.enabled && g.members.some((m) => m.available)).slice(0, 50).map(mapSummary);
  };
  taskBotService.attachGroupDispatchContext({
    listAvailableGroups,
    inspectGroup: async (ref) => {
      const all = await botGroupService.listGroups();
      const trimmed = ref.trim();
      const lower = trimmed.toLowerCase();
      const byId = all.find((g) => g.id === trimmed);
      const byName = byId ? [] : all.filter((g) => g.name.trim().toLowerCase() === lower);
      if (!byId && byName.length > 1) return { status: "ambiguous" };
      const matched = byId ?? byName[0];
      if (!matched) return { status: "not_found" };
      if (!matched.enabled || !matched.members.some((m) => m.available)) return { status: "disabled" };
      return { status: "ok", group: mapSummary(matched) };
    },
    dispatchToGroup: async (input) => {
      const candidates = await listAvailableGroups();
      const matched = resolveTargetDispatchGroup(input.groupId, candidates);
      const targetId = matched && !("ambiguous" in matched) ? matched.groupId : input.groupId;
      const ingested = input.sourceFiles?.length
        ? await botGroupService.ingestLocalFilesAsAttachments(targetId, input.sourceFiles)
        : { attachments: [], cleanup: async () => undefined };
      try {
        const sent = await botGroupService.sendGroupMessage(targetId, {
          content: input.content,
          mentions: input.mentions,
          senderName: input.senderName,
          ...(ingested.attachments.length ? { attachments: ingested.attachments.map((a) => ({ id: a.id })) } : {}),
          interrupt: false,
          deliveryMode: input.deliveryMode ?? "auto",
          sourceMeta: input.sourceMeta,
        });
        return {
          groupId: targetId,
          groupName: matched && !("ambiguous" in matched) ? matched.name : targetId,
          userMessage: sent.userMessage,
          routedBotIds: sent.routedBotIds,
          steeredBotIds: sent.steeredBotIds,
        };
      } catch (err) {
        await ingested.cleanup().catch(() => undefined);
        throw err;
      }
    },
  });
}

test("bot-group-dispatch-actions: 跨 Provider 围栏解析、剥离、上限 3 与畸形容错", () => {
  const groups: BotGroupDispatchTargetSummary[] = [
    {
      groupId: "design-group",
      name: "产品设计群",
      description: "方案规划与前后端协同开发交付，非常长的一段介绍用来测试截断边界超过六十个字符时的截断效果验证",
      memberHandles: ["pm", "ux", "backend"],
      members: [
        { handle: "pm", name: "产品经理", role: "lead" },
        { handle: "ux", name: "UX 专家", role: "specialist" },
        { handle: "backend", name: "后端开发", role: "dev" },
      ],
      busyCount: 0,
    },
    {
      groupId: "dup-1",
      name: "重名测试群",
      memberHandles: ["pm"],
      members: [{ handle: "pm", name: "产品经理" }],
      busyCount: 0,
    },
    {
      groupId: "dup-2",
      name: "重名测试群",
      memberHandles: ["pm"],
      members: [{ handle: "pm", name: "产品经理" }],
      busyCount: 0,
    },
  ];

  const directive = buildBotGroupDispatchPromptDirective({ groups });
  assert.ok(directive.includes("`design-group` | 产品设计群"));
  assert.ok(directive.includes("handles: pm, ux, backend"));
  assert.ok(directive.includes("待管理员确认后才会实际投递"));
  assert.ok(directive.includes("candidateGroupIds"));
  assert.equal(buildBotGroupDispatchPromptDirective({ groups: [] }), "");

  const rawReply = [
    "我已经整理好最终方案，点击下方卡片确认后即可投放：",
    "",
    "```rcodex-group-dispatch-action",
    "{bad json",
    "```",
    "```rcodex-group-dispatch-action",
    '{"action":"dispatch","groupId":"completely-nonexistent-group","content":"完全不存在的目标群应跳过"}',
    "```",
    "```rcodex-group-dispatch-action",
    '{"action":"dispatch","groupId":"产品设计群","candidateGroupIds":["dup-1","design-group"],"content":"第1条提案","mentions":["@pm","ux","pm"],"attachments":[{"source":"home","path":"outputs/spec.md"},{"source":"home","path":"outputs/spec.md"}]}',
    "```",
    "```rcodex-group-dispatch-action",
    '{"action":"dispatch","groupId":"重名测试群","content":"第2条歧义多候选提案","deliveryMode":"queue"}',
    "```",
    "```rcodex-group-dispatch-action",
    '{"action":"dispatch","groupId":"design-group","content":"第3条提案"}',
    "```",
    "```rcodex-group-dispatch-action",
    '{"action":"dispatch","groupId":"design-group","content":"第4条超限应被忽略"}',
    "```",
  ].join("\n");

  const parsed = extractAndStripBotGroupDispatchProposals({
    rawContent: rawReply,
    availableGroups: groups,
    turnMsgId: "msg_100",
    nowIso: "2026-12-15T07:30:00.000Z",
  });

  assert.equal(parsed.cleanContent, "我已经整理好最终方案，点击下方卡片确认后即可投放：");
  assert.equal(parsed.proposals.length, MAX_DISPATCH_ACTIONS_PER_TURN);
  assert.equal(parsed.proposals[0]?.status, "pending");
  assert.equal(parsed.proposals[0]?.groupId, "design-group");
  assert.equal(parsed.proposals[0]?.groupName, "产品设计群");
  assert.deepEqual(parsed.proposals[0]?.candidateGroupIds, ["design-group", "dup-1"]);
  assert.deepEqual(parsed.proposals[0]?.mentions, ["pm", "ux"]);
  assert.deepEqual(parsed.proposals[0]?.attachments, [{ source: "home", path: "outputs/spec.md" }]);
  assert.equal(parsed.proposals[1]?.groupId, "");
  assert.equal(parsed.proposals[1]?.groupName, undefined);
  assert.deepEqual(parsed.proposals[1]?.candidateGroupIds, ["dup-1", "dup-2"]);
  assert.equal(parsed.proposals[1]?.deliveryMode, "queue");
  assert.equal(parsed.proposals[2]?.content, "第3条提案");

  assert.throws(
    () => parseGroupDispatchAttachmentRefs(new Array(BOT_MAX_ATTACHMENTS_PER_MESSAGE+1).fill({ source: "home", path: "a.md" }), { strict: true }),
    /最多附带/,
  );
});

test("bot-group-dispatch-actions: 模糊群名包含匹配、口语意图识别与候选群去重归一化", () => {
  for (const utterance of [
    "帮我转发给研发群",
    "把方案转到设计群里",
    "发给前端群看看",
    "同步这个结论到后端群",
    "转发给测试组",
  ]) {
    assert.equal(CROSS_GROUP_INTENT_RE.test(utterance), true, `应命中口语投群意图: ${utterance}`);
  }
  assert.equal(CROSS_GROUP_INTENT_RE.test("帮我解释下这段代码"), false);

  const groups: BotGroupDispatchTargetSummary[] = [
    {
      groupId: "rd-fe",
      name: "前端研发群",
      memberHandles: ["claude"],
      members: [{ handle: "claude", name: "前端" }],
      busyCount: 0,
    },
    {
      groupId: "rd-be",
      name: "后端研发",
      memberHandles: ["backend"],
      members: [{ handle: "backend", name: "后端" }],
      busyCount: 0,
    },
    {
      groupId: "design-group",
      name: "产品设计体验群",
      memberHandles: ["pm", "ux"],
      members: [{ handle: "pm", name: "PM" }],
      busyCount: 0,
    },
  ];

  // 1. 模糊群名“研发群”剥离后缀匹配多个研发相关群，且置前于额外候选群并去重、过滤无效 ID
  const fuzzyMulti = extractAndStripBotGroupDispatchProposals({
    rawContent: [
      "已整理待选协作群：",
      "```rcodex-group-dispatch-action",
      '{"action":"dispatch","groupId":"研发群","candidateGroupIds":["design-group","invalid-id","rd-fe"],"content":"请研发评估"}',
      "```",
    ].join("\n"),
    availableGroups: groups,
    turnMsgId: "msg_fuzzy_1",
  });
  assert.equal(fuzzyMulti.proposals.length, 1);
  assert.equal(fuzzyMulti.proposals[0]?.groupId, "");
  assert.equal(fuzzyMulti.proposals[0]?.groupName, undefined);
  assert.deepEqual(fuzzyMulti.proposals[0]?.candidateGroupIds, ["rd-fe", "rd-be", "design-group"]);

  // 2. 单模糊命中（未精确命中）同样保留待选态 groupId="" 供小窗点选
  const fuzzySingle = extractAndStripBotGroupDispatchProposals({
    rawContent: [
      "```rcodex-group-dispatch-action",
      '{"action":"dispatch","groupId":"设计","content":"请产品确认"}',
      "```",
    ].join("\n"),
    availableGroups: groups,
    turnMsgId: "msg_fuzzy_2",
  });
  assert.equal(fuzzySingle.proposals.length, 1);
  assert.equal(fuzzySingle.proposals[0]?.groupId, "");
  assert.deepEqual(fuzzySingle.proposals[0]?.candidateGroupIds, ["design-group"]);

  // 3. groupId 显式留空 "" 且仅提供 candidateGroupIds（含重复与无效项）
  const emptyWithCandidates = extractAndStripBotGroupDispatchProposals({
    rawContent: [
      "```rcodex-group-dispatch-action",
      '{"action":"dispatch","groupId":"","candidateGroupIds":["rd-be","ghost-group","rd-fe","rd-be"],"content":"待选目标群"}',
      "```",
    ].join("\n"),
    availableGroups: groups,
    turnMsgId: "msg_fuzzy_3",
  });
  assert.equal(emptyWithCandidates.proposals.length, 1);
  assert.equal(emptyWithCandidates.proposals[0]?.groupId, "");
  assert.deepEqual(emptyWithCandidates.proposals[0]?.candidateGroupIds, ["rd-be", "rd-fe"]);
});

test("单聊→协作群投放全链路：待确认卡片状态机（不自动直发）、三类附件跨区拷贝与安全/原子回滚/幂等/频控/单跳防环", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-dispatch-e2e-"));
  let currentNowMs = Date.parse("2026-12-15T08:00:00.000Z");
  const clockDate = () => new Date(currentNowMs);

  const allowedRoot = path.join(root, "repos");
  const outsideRoot = path.join(root, "outside");
  const workspaceDir = path.join(allowedRoot, "demo-app");
  await fs.mkdir(path.join(workspaceDir, "docs"), { recursive: true });
  await fs.mkdir(outsideRoot, { recursive: true });
  await fs.writeFile(path.join(workspaceDir, "docs", "spec.md"), "# Spec\nAPI Contract", "utf8");
  await fs.writeFile(path.join(outsideRoot, "leak.txt"), "top secret outside", "utf8");

  const botStore = new TaskBotStore(path.join(root, "taskbots"), () => clockDate());
  const groupStore = new BotGroupStore(path.join(root, "botgroups"), () => clockDate());
  await botStore.ensureRoot();
  await groupStore.ensureRoot();

  const sessions = new DualFakeSessionManager();
  const taskBotService = new TaskBotService({
    store: botStore,
    sessions,
    allowedFilesystemRoots: [allowedRoot, botStore.rootDir],
    validateWorkspacePath: (ws) => {
      if (!path.resolve(ws).startsWith(allowedRoot)) {
        throw new Error("workspace_not_allowed");
      }
    },
    now: clockDate,
  });
  const botGroupService = new BotGroupService({
    store: groupStore,
    taskBotStore: botStore,
    sessions: sessions as unknown as NonNullable<ConstructorParameters<typeof BotGroupService>[0]["sessions"]>,
    now: clockDate,
  });
  attachGroupDispatchBridge(taskBotService, botGroupService);
  t.after(async () => {
    await botGroupService.waitForIdle();
    await botGroupService.dispose();
    taskBotService.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  });

  await botStore.createBot({ id: "solo-pm", name: "产品策划小助手", workspacePath: workspaceDir });
  await botStore.createBot({ id: "other-bot", name: "其他助手" });
  await botStore.createBot({ id: "grp-lead", name: "主策划 · PM" });
  await botStore.createBot({ id: "grp-backend", name: "后端 · Dev" });

  // 写入 solo-pm 的 home outputs/ 产物、敏感文件和符号链接
  const soloHome = botStore.botDir("solo-pm");
  const outputsDir = await botStore.checkedOutputsDir(await botStore.requireBot("solo-pm"),true);
  await fs.writeFile(path.join(outputsDir, "proposal.md"), "# 最终方案\n正文", "utf8");
  await fs.writeFile(path.join(soloHome, "secrets.json"), JSON.stringify({ webhookSecret: "s3cr3t" }), "utf8");
  await fs.symlink(path.join(outsideRoot, "leak.txt"), path.join(outputsDir, "sym-leak.txt"));

  const chatAtt = await seedBotChatAttachment(botStore, "solo-pm", "screenshot.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), "image/png");
  const otherAtt = await seedBotChatAttachment(botStore, "other-bot", "other.txt", Buffer.from("other bot file"), "text/plain");

  await groupStore.createGroup({
    id: "prod-group",
    name: "产品设计协作群",
    description: "产品定义与后端落地",
    members: [
      { botId: "grp-lead", isLead: true, handle: "pm", focus: "产品定义" },
      { botId: "grp-backend", isLead: false, handle: "backend", focus: "服务端研发" },
    ],
  });
  await groupStore.createGroup({
    id: "disabled-group",
    name: "已停用群",
    enabled: false,
    members: [{ botId: "grp-lead", isLead: true, handle: "pm", focus: "产品" }],
  });

  // 1. GET /chat/dispatch-groups 返回含中文昵称 members 且过滤停用群
  const groupsRes = await handleTaskBotAdminRoute(
    {
      method: "GET",
      pathname: "/taskbots/solo-pm/chat/dispatch-groups",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({}),
    },
    { service: taskBotService },
  );
  assert.equal(groupsRes?.status, 200);
  const groupItems = (groupsRes!.body as { items: BotGroupDispatchTargetSummary[] }).items;
  assert.equal(groupItems.length, 1);
  assert.equal(groupItems[0]?.groupId, "prod-group");
  assert.deepEqual(groupItems[0]?.members, [
    { handle: "pm", name: "主策划 · PM", isLead:true },
    { handle: "backend", name: "后端 · Dev" },
  ]);

  // 2. 入口 A：单聊模型输出 rcodex-group-dispatch-action -> 仅落盘为 status='pending' 提案卡片，严禁自动发进群
  sessions.replyFactory = ({ kind }) => {
    if (kind === "start") {
      return [
        "方案已整理好，请确认后投放到群：",
        "",
        "```rcodex-group-dispatch-action",
        JSON.stringify({
          action: "dispatch",
          groupId: "prod-group",
          content: "请后端评估跨群投放接口落地",
          mentions: ["backend"],
          attachments: [
            { source: "workspace", path: "docs/spec.md" },
            { source: "home", path: "outputs/proposal.md" },
            { source: "chat_attachment", attachmentId: chatAtt.id },
          ],
        }),
        "```",
        "```rcodex-group-dispatch-action",
        JSON.stringify({
          action: "dispatch",
          groupId: "prod-group",
          content: "第二个提案（用于测试取消）",
        }),
        "```",
      ].join("\n");
    }
    // 协作群与自主任务成员即使自己吐出控制块，也绝不可被解析或二次转发
    return [
      "群内处理中。",
      "```rcodex-group-dispatch-action",
      '{"action":"dispatch","groupId":"prod-group","content":"循环投放测试"}',
      "```",
    ].join("\n");
  };

  await taskBotService.sendChatMessage("solo-pm", { content: "把方案发到产品设计协作群" });
  for (let i = 0; i < 40; i += 1) {
    const th = await botStore.getChatThread("solo-pm", "primary");
    if (th?.status === "idle" && th.messages.length === 2) break;
    await new Promise((r) => setTimeout(r, 10));
  }

  // 新建会话必须注入群目录；且此时目标群消息仍为 0 条（绝未自动发群）
  assert.match(sessions.started[0]?.hiddenInstructions ?? "", /rcodex-group-dispatch-action/);
  assert.equal((await groupStore.queryMessages("prod-group", { limit: 10 })).messages.length, 0);

  const threadAfterTurn = await botStore.getChatThread("solo-pm", "primary");
  const assistantMsg = threadAfterTurn!.messages[1]!;
  assert.equal(assistantMsg.content, "方案已整理好，请确认后投放到群：");
  assert.equal(assistantMsg.groupDispatches?.length, 2);
  const proposal1 = assistantMsg.groupDispatches![0]!;
  const proposal2 = assistantMsg.groupDispatches![1]!;
  assert.equal(proposal1.status, "pending");
  assert.equal(proposal2.status, "pending");

  // 3. 取消第二个提案：pending -> cancelled，再取消幂等 200；尝试确认已取消提案返回 409
  const cancelRes = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: `/taskbots/solo-pm/chat/group-dispatches/${proposal2.id}/cancel`,
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({}),
    },
    { service: taskBotService },
  );
  assert.equal(cancelRes?.status, 200);
  assert.equal((cancelRes!.body as { idempotent: boolean; proposal: { status: string } }).idempotent, false);
  assert.equal((cancelRes!.body as { proposal: { status: string } }).proposal.status, "cancelled");

  const cancelAgain = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: `/taskbots/solo-pm/chat/group-dispatches/${proposal2.id}/cancel`,
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({}),
    },
    { service: taskBotService },
  );
  assert.equal(cancelAgain?.status, 200);
  assert.equal((cancelAgain!.body as { idempotent: boolean }).idempotent, true);

  const confirmCancelled = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({ proposalId: proposal2.id }),
    },
    { service: taskBotService },
  );
  assert.equal(confirmCancelled?.status, 409);
  assert.equal((confirmCancelled!.body as { error: string }).error, "taskbot_group_dispatch_cancelled");

  // 4. 确认第一个提案（带管理员微调文案 & 3 类附件）-> 202 + 独立拷贝附件 + 群消息带 meta.dispatchedFrom
  const confirmRes = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({
        proposalId: proposal1.id,
        content: "管理员微调：请优先落地后端接口",
        mentions: ["backend", "pm"],
      }),
    },
    { service: taskBotService },
  );
  assert.equal(confirmRes?.status, 202);
  const confirmBody = confirmRes!.body as {
    idempotent: boolean;
    dispatch: { dispatchId: string; groupId: string; attachmentCount: number; groupMessageSeq: number };
    proposal: { status: string; dispatchedMessageSeq?: number };
  };
  assert.equal(confirmBody.idempotent, false);
  assert.equal(confirmBody.dispatch.attachmentCount, 3);
  assert.equal(confirmBody.proposal.status, "dispatched");

  // 验证群消息落盘与来源溯源元信息 + 目标群附件独立拷贝（全新 att_ ID）
  const groupMsgs = (await groupStore.queryMessages("prod-group", { limit: 10 })).messages;
  assert.equal(groupMsgs.length, 1);
  assert.equal(groupMsgs[0]?.senderType, "user");
  assert.equal(groupMsgs[0]?.senderName, "管理员");
  assert.equal(groupMsgs[0]?.content, "管理员微调：请优先落地后端接口");
  assert.deepEqual(groupMsgs[0]?.mentions, ["backend", "pm"]);
  assert.equal(groupMsgs[0]?.attachments?.length, 3);
  assert.notEqual(groupMsgs[0]?.attachments?.[2]?.id, chatAtt.id);
  assert.deepEqual(groupMsgs[0]?.meta?.dispatchedFrom, {
    sourceBotId: "solo-pm",
    sourceBotName: "产品策划小助手",
    sourceThreadId: "primary",
    autoCallback: true, wakeSourceBot: true,
    sourceMessageId: assistantMsg.id,
    dispatchId: proposal1.id,
  });

  // 重复确认已投放提案 -> 200 idempotent: true，不重复发群；尝试取消已投放提案 -> 409
  const reconfirm = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({ proposalId: proposal1.id }),
    },
    { service: taskBotService },
  );
  assert.equal(reconfirm?.status, 200);
  assert.equal((reconfirm!.body as { idempotent: boolean }).idempotent, true);
  assert.equal((await groupStore.queryMessages("prod-group", { limit: 10 })).messages.length, 1);

  const cancelDispatched = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: `/taskbots/solo-pm/chat/group-dispatches/${proposal1.id}/cancel`,
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({}),
    },
    { service: taskBotService },
  );
  assert.equal(cancelDispatched?.status, 409);
  assert.equal((cancelDispatched!.body as { error: string }).error, "taskbot_group_dispatch_already_dispatched");

  // 等待群成员跑完一轮，验证协作群提示词与产物绝不注入/触发 rcodex-group-dispatch-action（单跳防环）
  await botGroupService.waitForIdle();
  const groupSessionPrompts = sessions.started.filter((s) => s.title?.includes("研发群") || !s.hiddenInstructions?.includes("[TaskBot 运行上下文"));
  for (const s of groupSessionPrompts) {
    assert.doesNotMatch(s.prompt ?? "", /rcodex-group-dispatch-action/);
    assert.doesNotMatch(s.hiddenInstructions ?? "", /rcodex-group-dispatch-action/);
  }
  const msgCountAfterGroupTurn = (await groupStore.queryMessages("prod-group", { limit: 20 })).messages.length;

  // 5. 续聊：无关对话不注入目录；含跨群意图词时按需注入
  await taskBotService.sendChatMessage("solo-pm", { content: "今天天气怎么样？" });
  for (let i = 0; i < 200 && (await botStore.getChatThread("solo-pm", "primary"))?.status === "running"; i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  const unrelatedPrompt = sessions.continued.at(-1)?.prompt ?? "";
  assert.doesNotMatch(unrelatedPrompt, /rcodex-group-dispatch-action/);

  await taskBotService.sendChatMessage("solo-pm", { content: "请把最新改动同步到产品设计协作群" });
  for (let i = 0; i < 200 && (await botStore.getChatThread("solo-pm", "primary"))?.status === "running"; i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  const dispatchPrompt = sessions.continued.at(-1)?.prompt ?? "";
  assert.match(dispatchPrompt, /rcodex-group-dispatch-action/);

  // 6. 入口 B 快捷投放：校验安全拦截、多附件失败原子回滚、409/404/503、幂等与 429 频控
  const beforeAttFiles = new Set(await fs.readdir(groupStore.attachmentsDir("prod-group")));
  const rollbackRes = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({
        groupId: "prod-group",
        content: "部分附件失败原子回滚校验",
        attachments: [
          { source: "home", path: "outputs/proposal.md" },
          { source: "home", path: "outputs/not-exists.md" },
        ],
      }),
    },
    { service: taskBotService },
  );
  assert.equal(rollbackRes?.status, 404);
  assert.equal((rollbackRes!.body as { error: string }).error, "taskbot_group_dispatch_file_not_found");
  const afterAttFiles = await fs.readdir(groupStore.attachmentsDir("prod-group"));
  assert.deepEqual(afterAttFiles.sort(), [...beforeAttFiles].sort());
  assert.equal((await groupStore.queryMessages("prod-group", { limit: 20 })).messages.length, msgCountAfterGroupTurn);

  // 安全红线检查（403）
  const securityPayloads = [
    { source: "workspace", path: "../../outside/leak.txt" },
    { source: "home", path: "secrets.json" },
    { source: "home", path: "bot.json" },
    { source: "home", path: "chat/primary.json" },
    { source: "home", path: "outputs/sym-leak.txt" },
    { source: "chat_attachment", attachmentId: otherAtt.id },
  ];
  for (const badAtt of securityPayloads) {
    const secRes = await handleTaskBotAdminRoute(
      {
        method: "POST",
        pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({
          groupId: "prod-group",
          content: "安全拦截测试",
          attachments: [badAtt],
        }),
      },
      { service: taskBotService },
    );
    assert.equal(secRes?.status, 403, `Expected 403 for ${JSON.stringify(badAtt)}, got ${secRes?.status}`);
    assert.equal((secRes!.body as { error: string }).error, "taskbot_group_dispatch_file_forbidden");
  }

  // 目标群不可用/不存在（409/404）
  const disabledRes = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({ groupId: "disabled-group", content: "发往停用群" }),
    },
    { service: taskBotService },
  );
  assert.equal(disabledRes?.status, 409);
  assert.equal((disabledRes!.body as { error: string }).error, "taskbot_group_dispatch_target_disabled");

  const missingGroupRes = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({ groupId: "no-such-group", content: "不存在群" }),
    },
    { service: taskBotService },
  );
  assert.equal(missingGroupRes?.status, 404);
  assert.equal((missingGroupRes!.body as { error: string }).error, "taskbot_group_dispatch_target_not_found");

  // 入口 B 带 idempotencyKey + /chats/:threadId/dispatch-to-group 兼容别名 + 429 频控验证
  const entryB1 = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chats/primary/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({
        groupId: "prod-group",
        content: "入口 B 快捷投放",
        idempotencyKey: "client-key-1",
      }),
    },
    { service: taskBotService },
  );
  assert.equal(entryB1?.status, 202);

  const entryB1Dup = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({
        groupId: "prod-group",
        content: "入口 B 快捷投放",
        idempotencyKey: "client-key-1",
      }),
    },
    { service: taskBotService },
  );
  assert.equal(entryB1Dup?.status, 200);
  assert.equal((entryB1Dup!.body as { idempotent: boolean }).idempotent, true);

  // 已消耗 2 次真实投放（proposal1 + entryB1），再连续发 58 次达 60 次上限，第 61 次触发 429
  for (let i = 0; i < 58; i += 1) {
    const okRes = await handleTaskBotAdminRoute(
      {
        method: "POST",
        pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
        searchParams: new URLSearchParams(),
        authorized: true,
        readBody: async () => ({ groupId: "prod-group", content: `频控测试 ${i}` }),
      },
      { service: taskBotService },
    );
    assert.equal(okRes?.status, 202);
  }
  const rateLimited = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({ groupId: "prod-group", content: "第 61 次超限" }),
    },
    { service: taskBotService },
  );
  assert.equal(rateLimited?.status, 429);
  assert.equal((rateLimited!.body as { error: string }).error, "taskbot_group_dispatch_rate_limited");

  // 未挂载 dispatchContext 时返回 503
  const detachedService = new TaskBotService({ store: botStore, sessions });
  t.after(() => detachedService.close());
  const unavailRes = await handleTaskBotAdminRoute(
    {
      method: "GET",
      pathname: "/taskbots/solo-pm/chat/dispatch-groups",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({}),
    },
    { service: detachedService },
  );
  assert.equal(unavailRes?.status, 503);
  assert.equal((unavailRes!.body as { error: string }).error, "taskbot_group_dispatch_unavailable");

  // 7. 独立自主任务（taskbot-service submitTask）绝不注入也不解析 rcodex-group-dispatch-action
  const taskStartedBefore = sessions.started.length;
  const createdTask = await taskBotService.submitTask("solo-pm", {
    title: "自主任务防环检查",
    prompt: "投放到产品设计协作群",
    executionMode: "direct",
  });
  for (let i = 0; i < 40; i += 1) {
    const taskNow = await botStore.getTask("solo-pm", createdTask.task.id);
    if (taskNow?.status === "completed") break;
    await new Promise((r) => setTimeout(r, 15));
  }
  const taskStartCall = sessions.started.slice(taskStartedBefore)[0];
  assert.doesNotMatch(taskStartCall?.hiddenInstructions ?? "", /rcodex-group-dispatch-action/);
  assert.doesNotMatch(taskStartCall?.prompt ?? "", /rcodex-group-dispatch-action/);

  // 8. 幂等缓存 TTL 超过 5 分钟后过期，允许重新投递；以及中断/切 epoch 后绝不落盘旧提案
  currentNowMs += 5 * 60_000 + 1_000;
  const afterTtlRes = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({
        groupId: "prod-group",
        content: "TTL 过期后重新投放",
        idempotencyKey: "client-key-1",
      }),
    },
    { service: taskBotService },
  );
  assert.equal(afterTtlRes?.status, 202);
  assert.equal((afterTtlRes!.body as { idempotent: boolean }).idempotent, false);

  // 8b. 待选态提案（groupId="" + candidateGroupIds）：未选群确认报 400，补传所选 groupId 后成功投递并回填 groupId
  sessions.replyFactory = () => [
    "已为您匹配候选协作群，请点击小窗选择一个发送：",
    "",
    "```rcodex-group-dispatch-action",
    JSON.stringify({
      action: "dispatch",
      groupId: "设计协作",
      candidateGroupIds: ["prod-group"],
      content: "小窗点选后发送的内容",
    }),
    "```",
  ].join("\n");
  await taskBotService.sendChatMessage("solo-pm", { content: "把最新方案转发给设计协作群" });
  for (let i = 0; i < 40; i += 1) {
    const threadNow = await botStore.getChatThread("solo-pm", "primary");
    const last = threadNow?.messages.at(-1);
    if (last?.role === "assistant" && last.groupDispatches?.some((d) => d.groupId === "")) break;
    await new Promise((r) => setTimeout(r, 15));
  }
  const pickerThread = await botStore.getChatThread("solo-pm", "primary");
  const pickerProposal = pickerThread?.messages.at(-1)?.groupDispatches?.[0];
  assert.ok(pickerProposal);
  assert.equal(pickerProposal.status, "pending");
  assert.equal(pickerProposal.groupId, "");
  assert.deepEqual(pickerProposal.candidateGroupIds, ["prod-group"]);

  const missingPickRes = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({ proposalId: pickerProposal.id }),
    },
    { service: taskBotService },
  );
  assert.equal(missingPickRes?.status, 400);
  assert.equal((missingPickRes!.body as { error: string }).error, "taskbot_group_dispatch_invalid");

  const pickedConfirmRes = await handleTaskBotAdminRoute(
    {
      method: "POST",
      pathname: "/taskbots/solo-pm/chat/dispatch-to-group",
      searchParams: new URLSearchParams(),
      authorized: true,
      readBody: async () => ({ proposalId: pickerProposal.id, groupId: "prod-group" }),
    },
    { service: taskBotService },
  );
  assert.equal(pickedConfirmRes?.status, 202);
  const pickedBody = pickedConfirmRes!.body as {
    proposal: { status: string; groupId: string; candidateGroupIds?: string[] };
  };
  assert.equal(pickedBody.proposal.status, "dispatched");
  assert.equal(pickedBody.proposal.groupId, "prod-group");
  assert.deepEqual(pickedBody.proposal.candidateGroupIds, ["prod-group"]);

  currentNowMs += 1_000;
  await taskBotService.sendChatMessage("solo-pm", { content: "发起中断前消息" });
  const interruptRes = await taskBotService.interruptChatThread("solo-pm");
  assert.equal(interruptRes.thread.status, "idle");
  await new Promise((r) => setTimeout(r, 30));
  const afterInterruptThread = await botStore.getChatThread("solo-pm", "primary");
  assert.equal(
    afterInterruptThread!.messages.some((m) => m.role === "assistant" && m.groupDispatches && m.groupDispatches.length > 0 && m.createdAt === clockDate().toISOString()),
    false,
  );

  await taskBotService.sendChatMessage("solo-pm", { content: "切上下文前消息" });
  const cleared = await taskBotService.clearPrimaryChat("solo-pm");
  assert.ok((cleared.contextEpoch ?? 0) >= 1);
  await new Promise((r) => setTimeout(r, 30));
  const afterClearThread = await botStore.getChatThread("solo-pm", "primary");
  assert.equal(afterClearThread!.messages.length, 0);
});

test("派单原线程自动回传、禁止循环、手动重试与保守排队", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "callback-"));
  const store = new TaskBotStore(path.join(root, "bots"));
  const groups = new BotGroupStore(path.join(root, "groups"));
  await store.ensureRoot();
  await groups.ensureRoot();
  const sessions = new DualFakeSessionManager();
  const bot = new TaskBotService({ store, sessions });
  const service = new BotGroupService({ store: groups, taskBotStore: store, sessions });
  attachGroupDispatchBridge(bot, service);
  service.taskCallbacks.receive = input => bot.receiveGroupTaskCallback(input);
  service.taskCallbacks.protect = (...args) => bot.protectGroupCallback(...args);
  t.after(async () => {
    await service.waitForIdle();
    await service.dispose();
    bot.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  await store.createBot({ id: "source", name: "来源", groupDispatchPolicy: { enabled: true, allowedGroupIds: ["group"] } });
  await store.createBot({ id: "worker", name: "执行者" });
  await groups.createGroup({ id: "group", name: "协作群", members: [{ botId: "worker", handle: "lead", role: "lead" }] });
  const primary = await store.getOrCreatePrimaryChatThread("source");
  const proposal = { id: "dsp_test", status: "pending", groupId: "group", content: "执行任务", mentions: ["lead"], attachments: [], createdAt: primary.createdAt };
  await fs.writeFile(store.chatThreadFile("source", "legacy"), JSON.stringify({
    ...primary, id: "legacy", messages: [{ id: "original", role: "assistant", content: "确认", groupDispatches: [proposal] }],
  }));
  sessions.replyFactory = ({ hiddenInstructions }) => hiddenInstructions?.includes("本轮为协作群任务回传")
    ? '总结\n```rcodex-group-dispatch-action\n{"action":"dispatch","groupId":"group","content":"禁止循环"}\n```'
    : "[报告](file:///outputs/report.md)".repeat(12) + "结果".repeat(2100);
  const sent = await bot.dispatchChatToGroup("source", { threadId: "legacy", proposalId: proposal.id });
  assert.equal(sent.proposal?.sourceThreadId, "legacy");
  assert.equal(sent.proposal?.callbackStatus, "pending");
  await service.waitForIdle();
  const read = () => store.getChatThread("source", "legacy");
  for (let i = 0; i < 200 && (await read())?.messages.length !== 3; i++) await new Promise(r => setTimeout(r, 15));
  const messages = (await read())!.messages;
  assert.equal(messages[0].groupDispatches?.[0].callbackStatus, "delivered");
  const receipt = messages[1].groupCallback!;
  assert.equal(receipt.deliveredMode, "started");
  assert.equal(receipt.truncated, true);
  assert.equal(receipt.artifacts?.length, 10);
  assert.equal(receipt.artifacts?.[0].path, "/outputs/report.md");
  assert.ok(messages[1].content.length <= 4000);
  assert.equal(messages[2].content, "总结");
  assert.equal(messages[2].groupDispatches, undefined);
  const { handleBotGroupRoute } = await import("./botgroup/botgroup-route.js");
  const manual = (body: unknown) => handleBotGroupRoute({ method: "POST", pathname: "/botgroups/group/task-callback",
    authorized: true, searchParams: new URLSearchParams(), readBody: async () => body }, service);
  assert.equal((await manual({}))?.status, 400);
  const duplicate = await manual({ messageSeq: receipt.finalMessageSeq, force: true });
  assert.equal(duplicate?.status, 200);
  assert.equal((duplicate?.body as { idempotent: boolean }).idempotent, true);
  const byTask = await manual({ taskId: `bt_group_${sent.dispatch.groupMessageSeq}` });
  assert.equal((byTask?.body as { idempotent: boolean }).idempotent, true);
  const second = await bot.dispatchChatToGroup("source", { groupId: "group", content: "继续", threadId: "legacy", autoCallback: false });
  await service.waitForIdle();
  const page = await groups.queryMessages("group", { limit: 10 });
  const source = page.messages.find(m => m.seq === second.dispatch.groupMessageSeq)!.meta!.dispatchedFrom;
  assert.equal(source.autoCallback, false);
  assert.equal(source.wakeSourceBot, false);
  await store.deleteChatThread("source", "legacy");
  await store.updateBot("source", { enabled: false });
  const input = { messageSeq: page.messages.at(-1)!.seq, wakeSourceBot: false, summary: "人工摘要" };
  assert.equal((await manual(input))?.status, 409);
  await store.updateBot("source", { enabled: true });
  const results = await Promise.all([manual({ ...input, force: true }), manual(input)]);
  assert.deepEqual(results.map(r => r?.status), [200, 200]);
  const fallback = (await store.getChatThread("source", "primary"))!;
  assert.equal(fallback.messages.length, 1);
  assert.equal(fallback.messages[0].content, "人工摘要");
  assert.equal(fallback.messages[0].groupCallback?.threadFallbackToPrimary, true);
  assert.equal(fallback.messages[0].groupCallback?.deliveredMode, "silent");
  await store.updateChatThread("source", "primary", current => ({ ...current, status: "running" }));
  for (let i = 0; i <= TASKBOT_MAX_QUEUED_CHAT_MESSAGES; i++) {
    const result = await bot.receiveGroupTaskCallback({ source, wake: true, summary: "排队",
      meta: { ...receipt, finalMessageSeq: 100 + i, status: "failed" } });
    assert.equal(result.deliveredMode, i === TASKBOT_MAX_QUEUED_CHAT_MESSAGES ? "silent" : "queued");
  }
  assert.equal((await store.getChatThread("source", "primary"))!.messages.length, TASKBOT_MAX_QUEUED_CHAT_MESSAGES+2);
  await store.deleteBot("source");
  await assert.rejects(bot.receiveGroupTaskCallback({ source, wake: true, summary: "删除", meta: receipt }),
    { code: "botgroup_callback_source_bot_not_found" });
});

test("白名单策略拒绝非法配置，旧配置默认关闭，非主话题取消不影响主话题", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dispatch-policy-"));
  const store = new TaskBotStore(root);
  await store.ensureRoot();
  const service = new TaskBotService({ store, sessions: new DualFakeSessionManager() });
  t.after(async () => { service.close(); await fs.rm(root, { recursive: true, force: true }); });
  const created = await store.createBot({ id: "source", name: "甲" });
  assert.equal(created.bot.groupDispatchPolicy, undefined);
  const policy = { enabled: true, allowedGroupIds: ["group", "group"] };
  for (const invalid of [null, { enabled: 1 }, { allowedGroupIds: "group" }, { allowedGroupIds: ["../group"] },
    { allowedGroupIds: ["settings"] }, { wakeSourceBot: "false" }, { autoCallback: null },
    { allowedGroupIds: Array.from({length: 21}, (_, i) => "g" + i) }]) {
    await assert.rejects(store.updateBot("source", { groupDispatchPolicy: (invalid && { ...policy, ...invalid }) as never }),
      { statusCode: 400 });
  }
  const updated = await store.updateBot("source", { groupDispatchPolicy: { ...policy, autoCallback: false, wakeSourceBot: true } });
  assert.deepEqual(updated.groupDispatchPolicy, { enabled: true, allowedGroupIds: ["group"], autoCallback: false, wakeSourceBot: false });
  const primary = await store.getOrCreatePrimaryChatThread("source");
  await fs.writeFile(store.chatThreadFile("source", "legacy"), JSON.stringify({ ...primary, id: "legacy",
    messages: [{ id: "m", groupDispatches: [{ id: "p", status: "pending" }] }] }));
  const cancel = () => handleTaskBotAdminRoute({ method: "POST", pathname: "/taskbots/source/chat/group-dispatches/p/cancel",
    authorized: true, searchParams: new URLSearchParams("threadId=legacy"), readBody: async () => ({}) }, { service });
  assert.equal((await cancel())?.status, 200);
  assert.equal((await cancel())?.status, 200);
  assert.equal((await store.getChatThread("source", "legacy"))?.messages[0].groupDispatches?.[0].status, "cancelled");
  assert.deepEqual((await store.getChatThread("source", "primary"))?.messages, []);
});

test("人工单聊先落盘再逐条直投，白名单、歧义、停用、附件、限流和重试", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dispatch-auto-"));
  const store = new TaskBotStore(root);
  await store.ensureRoot();
  const sessions = new DualFakeSessionManager();
  const service = new TaskBotService({ store, sessions });
  t.after(async () => { service.close(); await fs.rm(root, { recursive: true, force: true }); });
  const policy = { enabled: true, allowedGroupIds: ["ok", "disabled"] };
  await store.createBot({ id: "source", name: "甲", groupDispatchPolicy: policy });
  const groups = ["ok", "other"].map(groupId => ({ groupId, name: groupId, memberHandles: ["lead"], members: [], busyCount: 0 }));
  const read = async () => (await store.getChatThread("source", "primary"))?.messages.at(-1);
  const sent: string[] = [];
  let revokeDuringCheck = false;
  service.attachGroupDispatchContext({
    listAvailableGroups: async () => groups,
    inspectGroup: async id => {
      if (revokeDuringCheck) await store.updateBot("source", { groupDispatchPolicy: { ...policy, enabled: false } });
      return id === "disabled" ? { status: "disabled" } : { status: "ok", group: groups[0] };
    },
    dispatchToGroup: async ({ sourceMeta, groupId, content }) => {
      if (sourceMeta.sourceMessageId) {
        const msg = await read();
        assert.equal(msg?.id, sourceMeta.sourceMessageId);
        assert.equal(msg?.groupDispatches?.find(p => p.id === sourceMeta.dispatchId)?.status, "pending");
        assert.equal(sourceMeta.autoCallback, true);
        assert.equal(sourceMeta.wakeSourceBot, true);
      }
      sent.push(content);
      return { groupId, groupName: "测试群", userMessage: { id: "g", seq: sent.length } as never,
        routedBotIds: ["lead"], steeredBotIds: [] };
    },
  });
  const run = async (items: object[], done: (p: TaskBotGroupDispatchProposal[]) => boolean) => {
    sessions.replyFactory = () => items.map(item => ["```rcodex-group-dispatch-action",
      JSON.stringify({ content: "投放", ...item }), "```"].join("\n")).join("\n");
    const before = (await read())?.id;
    await service.sendChatMessage("source", { content: "投放到协作群" });
    for (let i = 0; i < 200; i++) {
      const msg = await read();
      if (msg && msg.id !== before && msg.groupDispatches && done(msg.groupDispatches)) return msg.groupDispatches;
      await new Promise(r => setTimeout(r, 10));
    }
    assert.fail(JSON.stringify(await read()));
  };
  const ok = { groupId: "ok" };
  const first = await run([{ groupId: "disabled" }, { ...ok, attachments: [{ source: "home", path: "../secret" }] }, ok, ok],
    p => p[2]?.status === "dispatched");
  assert.equal(first.length, 3);
  assert.match(first[0].autoDispatchFallbackReason!, /停用/);
  assert.match(first[1].autoDispatchFallbackReason!, /附件/);
  assert.equal(first[2].autoDispatched, true);
  assert.equal(first[2].callbackStatus, "pending");
  assert.equal(first[2].idempotencyKey, "auto:" + (await read())?.id + ":" + first[2].id);
  assert.equal((await service.dispatchChatToGroup("source", { proposalId: first[2].id })).idempotent, true);
  const second = await run([{ groupId: "", candidateGroupIds: ["ok", "other"] }, { groupId: "other" },
    { ...ok, attachments: [{ source: "bad" }] }], p => !!p[2]?.autoDispatchFallbackReason);
  assert.ok(second.every(p => p.status === "pending"));
  assert.equal(second[0].groupId, "");
  assert.equal(second[1].autoDispatchFallbackReason, undefined);
  assert.equal(sent.length, 1);
  revokeDuringCheck = true;
  const revoked = await run([ok], p => !!p[0]?.autoDispatchFallbackReason);
  assert.equal(revoked[0].status, "pending");
  assert.equal(sent.length, 1);
  revokeDuringCheck = false;
  await store.updateBot("source", { groupDispatchPolicy: policy });
  for (let i = 0; i < 59; i++) await service.dispatchChatToGroup("source", { ...ok, content: "手工" });
  const last = await run([ok], p => !!p[0]?.autoDispatchFallbackReason);
  assert.match(last[0].autoDispatchFallbackReason!, /频率/);
  assert.equal(last[0].status, "pending");
  assert.equal(sent.length, 60);
});

test("白名单自动派单到真实协作群，回传唤醒的动作块不再直投", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "auto-callback-"));
  const store = new TaskBotStore(path.join(root, "bots"));
  const groups = new BotGroupStore(path.join(root, "groups"));
  await store.ensureRoot();
  await groups.ensureRoot();
  const sessions = new DualFakeSessionManager();
  const bot = new TaskBotService({ store, sessions });
  const service = new BotGroupService({ store: groups, taskBotStore: store, sessions });
  attachGroupDispatchBridge(bot, service);
  service.taskCallbacks.receive = input => bot.receiveGroupTaskCallback(input);
  service.taskCallbacks.protect = (...args) => bot.protectGroupCallback(...args);
  t.after(async () => {
    await service.waitForIdle();
    await service.dispose();
    bot.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  await store.createBot({ id: "source", name: "来源", groupDispatchPolicy: { enabled: true, allowedGroupIds: ["group"] } });
  await store.createBot({ id: "worker", name: "执行者" });
  await groups.createGroup({ id: "group", name: "协作群", members: [{ botId: "worker", handle: "lead", role: "lead" }] });
  const action = '\n```rcodex-group-dispatch-action\n{"groupId":"group","mentions":["lead"],"content":"执行任务"}\n```';
  sessions.replyFactory = ({ internalOrigin }) => internalOrigin === "botgroup" ? "群内已处理" : "收到" + action;
  await bot.sendChatMessage("source", { content: "投放到协作群" });
  const read = () => store.getChatThread("source", "primary");
  for (let i = 0; i < 200 && (await read())?.messages.length !== 4; i++) await new Promise(r => setTimeout(r, 15));
  const messages = (await read())!.messages;
  assert.equal(messages[1].groupDispatches?.[0].autoDispatched, true);
  assert.equal(messages[1].groupDispatches?.[0].callbackStatus, "delivered");
  assert.equal(messages[2].groupCallback?.deliveredMode, "started");
  assert.equal(messages[3].content, "收到");
  assert.equal(messages[3].groupDispatches, undefined);
  assert.equal((await groups.queryMessages("group", { limit: 20 })).messages.filter(m => m.meta?.dispatchedFrom).length, 1);
});

test("T5 受保护回执跨 201 条截尾，确认失败重启只补记，线程删除禁止换投",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"ledger-receipt-"));
  const store=new TaskBotStore(path.join(root,"bots"));
  const groups=new BotGroupStore(path.join(root,"groups"));
  await store.ensureRoot();
  await groups.ensureRoot();
  const sessions=new DualFakeSessionManager();
  const bot=new TaskBotService({store,sessions});
  const service=new BotGroupService({store:groups,taskBotStore:store,sessions});
  t.after(async()=>{
    await service.waitForIdle();
    await service.dispose();
    bot.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  await store.createBot({id:"source",name:"来源"});
  await store.createBot({id:"worker",name:"执行者"});
  await groups.createGroup({id:"group",name:"协作群",orchestration:{taskIsolationMode:"enforced"},
    members:[{botId:"worker",handle:"lead",role:"lead"}]});
  sessions.replyFactory=()=>"已处理";
  const source={sourceBotId:"source",sourceBotName:"来源",sourceThreadId:"primary",dispatchId:"d",autoCallback:true,wakeSourceBot:false};
  await service.sendGroupMessage("group",{content:"@lead 检查",sourceMeta:source});
  await service.waitForIdle();
  const ledger=service.ledger("group");
  const record=Object.values((await ledger.read()).tasks)[0]!;
  assert.equal(record.callback?.status,"pending_delivery");
  const id=record.identity.taskId;
  const seq=record.finalResultSeq!;
  const key="group:d:"+seq;
  const claim=await ledger.claimCallback(id,seq,false);
  const binding=await bot.protectGroupCallback("source","primary",key);
  await ledger.update(id,undefined,t=>Object.assign(t.callback!,binding));
  assert.ok(claim);
  const input={source,summary:"结果",wake:false,protection:{key,...binding},
    meta:{groupId:"group",groupName:"协作群",dispatchId:"d",rootMessageSeq:record.identity.rootSeq,
      finalMessageSeq:seq,finalSenderName:"执行者",taskTitle:"测试",truncated:false,callbackDepth:1 as const,
      status:"completed" as const,mode:"auto" as const}};
  const receipt=await bot.receiveGroupTaskCallback(input);
  await store.updateChatThread("source","primary",current=>({...current,
    messages:[...current.messages,...Array.from({length:201},(_,i)=>({id:"m"+i,role:"user" as const,
      createdAt:new Date().toISOString(),content:"新消息"}))]}));
  const thread=await store.getChatThread("source","primary");
  assert.equal(thread?.messages.length,200);
  assert.doesNotMatch(JSON.stringify(thread),/callbackProtection|receiverEpoch/);
  assert.equal((await bot.receiveGroupTaskCallback(input)).callbackMessageId,receipt.callbackMessageId);
  let deliveries=0;
  service.taskCallbacks.receive=async input=>{deliveries++;return bot.receiveGroupTaskCallback(input)};
  service.taskCallbacks.protect=(...args)=>bot.protectGroupCallback(...args);
  assert.deepEqual(await ledger.recoverGroup(),[id]);
  await service.taskCallbacks.notifyTask("group",id,true);
  assert.equal(deliveries,0);
  assert.equal((await ledger.getTask(id)).callback?.status,"delivered");
  const other=await bot.protectGroupCallback("source","primary","another");
  await store.deleteChatThread("source","primary");
  await assert.rejects(bot.protectGroupCallback("source","primary","another",other.receiverEpoch));
});
