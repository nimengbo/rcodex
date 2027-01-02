import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DeliverablesIndex } from "./office/deliverables-index.js";
import { OfficeBootstrapStore } from "./office/office-bootstrap.js";
import { OfficePackService } from "./office/office-pack-service.js";
import { handleOfficeRoutes } from "./office/office-routes.js";
import type { RemoteSession } from "./session.js";
import { TaskBotService } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

test("GET /office/deliverables?botId= 精准归集员工产物且不跨员工串文件、零路径泄露", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-emp-chat-"));
  try {
    const botStore = new TaskBotStore(rootDir);
    const { bot: botA } = await botStore.createBot({
      name: "行政与会议秘书",
      description: "会议纪要",
      provider: "codex",
      executionMode: "direct",
    });
    const { bot: botB } = await botStore.createBot({
      name: "经营数据分析师",
      description: "数据分析",
      provider: "codex",
      executionMode: "direct",
    });

    // 给 botA 的主线程挂接一个历史 sessionId，验证 OR 归集
    const threadA = await botStore.getOrCreatePrimaryChatThread(botA.id);
    await botStore.updateChatThread(botA.id, threadA.id, (cur) => ({
      ...cur,
      sessionId: "legacy-sess-bot-a",
    }));

    const index = new DeliverablesIndex(rootDir);
    const f1 = path.join(rootDir, "a-auto.pptx");
    const f2 = path.join(rootDir, "a-legacy.docx");
    const f3 = path.join(rootDir, "b-other.xlsx");
    await fs.writeFile(f1, "pptx-a", "utf8");
    await fs.writeFile(f2, "docx-a", "utf8");
    await fs.writeFile(f3, "xlsx-b", "utf8");

    await index.registerArtifact({
      displayTitle: "部门周报",
      fileName: "a-auto.pptx",
      storageFilePath: f1,
      sourceSessionId: `taskbot:${botA.id}`,
      sourceBotName: botA.name,
      projectTags: ["周报"],
    });
    await index.registerArtifact({
      displayTitle: "会议纪要",
      fileName: "a-legacy.docx",
      storageFilePath: f2,
      sourceSessionId: "legacy-sess-bot-a",
      sourceBotName: botA.name,
      projectTags: ["周报"],
    });
    await index.registerArtifact({
      displayTitle: "财务对比表",
      fileName: "b-other.xlsx",
      storageFilePath: f3,
      sourceSessionId: `taskbot:${botB.id}`,
      sourceBotName: botB.name,
      projectTags: ["周报"],
    });

    const bootstrapStore = new OfficeBootstrapStore(rootDir);
    const packService = new OfficePackService(bootstrapStore);
    const callList = (query: string) =>
      handleOfficeRoutes(
        {
          method: "GET",
          pathname: "/office/deliverables",
          searchParams: new URLSearchParams(query),
          authorized: true,
          readBody: async () => ({}),
        },
        {
          bootstrapStore,
          packService,
          deliverablesIndex: index,
          taskBotService: { store: botStore } as unknown as TaskBotService,
        },
      );

    // 仅归集 botA（包含 taskbot:<botA> 与历史线程 sessionId），绝不混入 botB
    const resA = await callList(`botId=${encodeURIComponent(botA.id)}&tag=${encodeURIComponent("周报")}`);
    assert.equal(resA?.statusCode, 200);
    const itemsA = resA?.body.items as Array<{ displayTitle: string }>;
    assert.equal(itemsA.length, 2);
    assert.deepEqual(
      itemsA.map((x) => x.displayTitle).sort(),
      ["会议纪要", "部门周报"],
    );
    assert.ok(!JSON.stringify(resA?.body).includes(rootDir));

    // botB 仅返回自身文件
    const resB = await callList(`botId=${encodeURIComponent(botB.id)}`);
    assert.equal(resB?.statusCode, 200);
    const itemsB = resB?.body.items as Array<{ displayTitle: string }>;
    assert.equal(itemsB.length, 1);
    assert.equal(itemsB[0]?.displayTitle, "财务对比表");
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
});

test("TaskBotChatMessage officePlanMode: 正常完成才打标，失败/中断绝不打标，默认省略", async () => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-tb-plan-"));
  try {
    const botStore = new TaskBotStore(rootDir);
    const { bot } = await botStore.createBot({
      name: "方案顾问",
      description: "先出方案后执行",
      provider: "codex",
      executionMode: "direct",
    });

    let nextTerminalStatus: "completed" | "failed" | "cancelled" = "completed";
    let nextReply = "这是完整中文执行方案";
    const startCalls: Array<Record<string, unknown>> = [];

    const mockSessions = {
      startSession: async (input: Record<string, unknown>) => {
        startCalls.push(input);
        const s: RemoteSession = {
          id: `sess-${startCalls.length}`,
          sessionType: "development",
          workspacePath: String(input.workspacePath ?? rootDir),
          status: "running",
          title: "t",
          command: "",
          args: [],
          prompt: String(input.prompt ?? ""),
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
        };
        return s;
      },
      continueSession: async (input: Record<string, unknown>) => {
        startCalls.push(input);
        return {
          id: String(input.sessionId),
          sessionType: "development",
          workspacePath: rootDir,
          status: "running",
          title: "t",
          command: "",
          args: [],
          prompt: String(input.prompt ?? ""),
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
        } as RemoteSession;
      },
      waitForSessionTerminal: async (sessionId: string) => ({
        id: sessionId,
        sessionType: "development",
        workspacePath: rootDir,
        status: nextTerminalStatus,
        title: "t",
        command: "",
        args: [],
        prompt: "",
        createdAt: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
      } as RemoteSession),
      listRecentSessionEvents: () => [
        {
          sequence: 1,
          timestamp: new Date().toISOString(),
          message: {
            type: "session-output",
            sessionId: `sess-${startCalls.length}`,
            timestamp: new Date().toISOString(),
            payload: {
              sessionId: `sess-${startCalls.length}`,
              stream: "event",
              eventType: "item/agentMessage/delta",
              chunk: nextReply,
            },
          },
        },
      ],
      onSessionEvent: () => () => undefined,
      getSessionById: () => undefined,
    };

    const service = new TaskBotService({ store: botStore, sessions: mockSessions as never });
    const waitIdle = async () => {
      for (let i = 0; i < 60; i += 1) {
        const t = await botStore.getOrCreatePrimaryChatThread(bot.id);
        if (t.status !== "running") return t;
        await new Promise((r) => setTimeout(r, 25));
      }
      return botStore.getOrCreatePrimaryChatThread(bot.id);
    };

    // 1. officePlanMode: true 且正常完成 -> 用户与助手消息均带 officePlanMode: true
    nextTerminalStatus = "completed";
    nextReply = "第一步：收集数据；第二步：输出周报 PPT。";
    await service.sendChatMessage(bot.id, {
      content: "先给我出一份周报方案",
      officePlanMode: true,
    });
    let thread = await waitIdle();
    let lastUser = [...thread.messages].reverse().find((m) => m.role === "user");
    let lastAssistant = [...thread.messages].reverse().find((m) => m.role === "assistant");
    assert.equal(lastUser?.officePlanMode, true);
    assert.equal(lastAssistant?.officePlanMode, true);

    // 2. officePlanMode: true 但回合失败 -> 助手消息严禁打标 officePlanMode
    nextTerminalStatus = "failed";
    nextReply = "网络中断";
    await service.sendChatMessage(bot.id, {
      content: "再出一版活动方案",
      officePlanMode: true,
    });
    thread = await waitIdle();
    lastAssistant = [...thread.messages].reverse().find((m) => m.role === "assistant");
    assert.equal(lastAssistant?.officePlanMode, undefined);

    // 3. 普通对话（未传 officePlanMode）-> 用户与助手均省略字段
    nextTerminalStatus = "completed";
    nextReply = "已执行完毕。";
    await service.sendChatMessage(bot.id, {
      content: "按刚才方案执行",
    });
    thread = await waitIdle();
    lastUser = [...thread.messages].reverse().find((m) => m.role === "user");
    lastAssistant = [...thread.messages].reverse().find((m) => m.role === "assistant");
    assert.equal(lastUser?.officePlanMode, undefined);
    assert.equal(lastAssistant?.officePlanMode, undefined);
    await service.waitForIdle();
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});
