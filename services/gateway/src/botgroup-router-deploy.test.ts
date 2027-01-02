import assert from "node:assert/strict";
import test from "node:test";
import {
  extractMentionedMembers,
  isSilentPassOutput,
  routeAutonomousNextTurn,
  routeGroupMessage,
  sliceHeadTail,
} from "./botgroup/botgroup-router.js";
import { buildGroupChatStaticInstructions } from "./botgroup/botgroup-prompt.js";
import type { BotGroupConfig } from "./botgroup/botgroup-types.js";

const SAMPLE_GROUP: BotGroupConfig = {
  id: "core-rd",
  name: "核心研发群",
  description: "测试群",
  enabled: true,
  members: [
    { botId: "lead-1", role: "lead", handle: "架构师", focus: "架构与审计" },
    { botId: "dev-1", role: "dev", handle: "dev", focus: "后端开发" },
    { botId: "qa-1", role: "reviewer", handle: "qa", focus: "边界与测试" },
    { botId: "ops-1", role: "ops", handle: "ops", focus: "发布与回滚" },
  ],
  orchestration: {
    autonomousEnabled: true,
    maxAutonomousHops: 12,
    autoRouteProviderConfigId: "fast-router",
    autoRouteModel: "fast-mini",
  },
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

test("extractMentionedMembers 与 isSilentPassOutput 解析中英文 @ 提及与静默跳过", () => {
  const hit = extractMentionedMembers("@架构师 请和 @dev 一起看看，顺便抄送 @qa @ops", SAMPLE_GROUP.members);
  assert.deepEqual(hit.botIds, ["lead-1", "dev-1", "qa-1", "ops-1"]);

  assert.equal(isSilentPassOutput("[PASS]"), true);
  assert.equal(isSilentPassOutput("  `[pass]` "), true);
  assert.equal(isSilentPassOutput("我觉得有风险"), false);

  // 支持按 Bot 昵称（memberNamesByBotId）与 @全体成员 路由
  const nameMap = new Map<string, string>([
    ["ops-1", "运维小助手"],
    ["qa-1", "测试验证专员"],
  ]);
  const byNickname = extractMentionedMembers(
    "@运维小助手 @测试验证专员 审一下改动并跑回归",
    SAMPLE_GROUP.members,
    undefined,
    nameMap,
  );
  assert.deepEqual(byNickname.botIds, ["ops-1", "qa-1"]);
  assert.deepEqual(byNickname.handles, ["ops", "qa"]);

  const byAll = extractMentionedMembers("@全体成员 同步一下进展", [...SAMPLE_GROUP.members, ...["a", "b", "c"].map(handle => ({ botId: handle, handle, role: "dev" as const }))]);
  assert.equal(byAll.botIds.length, 6);
});

test("routeGroupMessage 支持显式 @、轻量路由选人与超时回落 Lead（Fail-Open）", async () => {
  const direct = await routeGroupMessage({
    group: SAMPLE_GROUP,
    availableMembers: SAMPLE_GROUP.members,
    content: "@qa 帮我补几个边界用例",
    recentMessages: [],
  });
  assert.equal(direct.reason, "mention");
  assert.deepEqual(direct.targetBotIds, ["qa-1"]);

  // 轻量路由超时或报错时自动 Fail-Open 兜底给 Lead
  const fallback = await routeGroupMessage({
    group: SAMPLE_GROUP,
    availableMembers: SAMPLE_GROUP.members,
    content: "这个模块要不要拆表？",
    recentMessages: [],
    providers: {
      list: () => [],
      get: () => ({
        id: "fast-router",
        type: "openai-compatible",
        name: "Fast",
        enabled: true,
        baseUrl: "http://127.0.0.1:9",
        apiKey: "sk-test",
        defaultModel: "fast-mini",
      } as never),
    },
    timeoutMs: 80,
    fetchImpl: async (_url, init) => {
      await new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
      throw new Error("unreachable");
    },
  });
  assert.equal(fallback.reason, "lead_fallback");
  assert.deepEqual(fallback.targetBotIds, ["lead-1"]);
  assert.equal(fallback.claims.length, 1);
  assert.equal(fallback.claims[0]!.botId, "lead-1");
  assert.equal(fallback.claims[0]!.note, "");
});

test("routeGroupMessage 支持全局轻量模型继承、群级覆盖及多角色拟人化主动认领解析", async () => {
  const groupWithoutOverride: BotGroupConfig = {
    ...SAMPLE_GROUP,
    orchestration: { autonomousEnabled: true, maxAutonomousHops: 12 },
  };
  let requestedModel = "";
  const sseBody = [
    `data: ${JSON.stringify({
      type: "response.output_text.delta",
      output_index: 0,
      delta: JSON.stringify({
        claims: [
          { botId: "dev-1", note: "后端接口这块我来先看下" },
          { botId: "ops-1", note: "发布和回滚风险我同步排查" },
          { botId: "unknown-bot", note: "非法成员应自动忽略" },
        ],
      }),
    })}\n\n`,
    `data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [] } })}\n\n`,
  ].join("");

  const res = await routeGroupMessage({
    group: groupWithoutOverride,
    availableMembers: SAMPLE_GROUP.members,
    memberNamesByBotId: new Map([
      ["dev-1", "后端工程师"],
      ["ops-1", "运维发布 · Ops"],
    ]),
    globalSettings: {
      autoRouteProviderConfigId: "global-fast",
      autoRouteModel: "global-mini-model",
    },
    content: "这次改完接口顺便核对一下上线回滚方案",
    recentMessages: [],
    providers: {
      list: () => [],
      get: (id) =>
        id === "global-fast"
          ? ({
              id: "global-fast",
              type: "openai-compatible",
              enabled: true,
              baseUrl: "http://127.0.0.1:9999/v1",
              apiKey: "sk-test",
              defaultModel: "fallback-model",
            } as never)
          : undefined,
    },
    fetchImpl: async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      requestedModel = parsed.model ?? "";
      return new Response(sseBody, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    },
  });

  assert.equal(requestedModel, "global-mini-model");
  assert.equal(res.reason, "claim");
  assert.deepEqual(res.targetBotIds, ["dev-1", "ops-1"]);
  assert.equal(res.claims.length, 2);
  assert.equal(res.claims[0]!.name, "后端工程师");
  assert.equal(res.claims[1]!.note, "发布和回滚风险我同步排查");
});

test("routeGroupMessage 兼容标准 /chat/completions 接口（如 Mistral/DeepSeek）并在 404 时自动回退 /responses", async () => {
  const groupWithoutOverride: BotGroupConfig = {
    ...SAMPLE_GROUP,
    orchestration: { autonomousEnabled: true, maxAutonomousHops: 12 },
  };
  const calledUrls: string[] = [];

  // 1) 标准 OpenAI-Compatible 网关优先走 /chat/completions
  const chatRes = await routeGroupMessage({
    group: groupWithoutOverride,
    availableMembers: SAMPLE_GROUP.members,
    memberNamesByBotId: new Map([
      ["lead-1", "产品经理 · PM"],
      ["dev-1", "主力研发 · Dev"],
    ]),
    globalSettings: {
      autoRouteProviderConfigId: "mistral-fast",
      autoRouteModel: "deepseek-v4-1-flash-1017",
    },
    content: "暂时没有了，就按刚定的 PRD 推进吧",
    recentMessages: [
      {
        seq: 8,
        id: "m8",
        groupId: "g1",
        senderType: "bot",
        senderBotId: "lead-1",
        senderName: "产品经理 · PM",
        kind: "chat",
        mentions: [],
        content: "已更新 ui-ux-revamp-prd.md，准备进入 Phase 1 双线推进。",
        createdAt: "2026-12-03T07:00:00.000Z",
      },
    ],
    providers: {
      list: () => [],
      get: (id) =>
        id === "mistral-fast"
          ? ({
              id: "mistral-fast",
              type: "openai-compatible",
              enabled: true,
              baseUrl: "https://api.mistral.ai/v1",
              apiKey: "sk-mistral-test",
              defaultModel: "deepseek-v4-1-flash-1017",
            } as never)
          : undefined,
    },
    fetchImpl: async (url) => {
      calledUrls.push(String(url));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  claims: [
                    {
                      botId: "lead-1",
                      note: "明白，按刚定稿的 PRD 推进，我这就把 Phase 1 任务拆出来同步开工",
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  assert.deepEqual(calledUrls, ["https://api.mistral.ai/v1/chat/completions"]);
  assert.equal(chatRes.reason, "claim");
  assert.deepEqual(chatRes.targetBotIds, ["lead-1"]);
  assert.match(chatRes.claims[0]!.note, /PRD/);

  // 2) 当 /chat/completions 返回 404 时自动回退到 /responses
  const fallbackUrls: string[] = [];
  const sseBody = [
    `data: ${JSON.stringify({
      type: "response.output_text.delta",
      output_index: 0,
      delta: JSON.stringify({
        claims: [{ botId: "dev-1", note: "收到，我先去排查接口超时和日志链路" }],
      }),
    })}\n\n`,
    `data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [] } })}\n\n`,
  ].join("");
  const responsesRes = await routeGroupMessage({
    group: groupWithoutOverride,
    availableMembers: SAMPLE_GROUP.members,
    globalSettings: {
      autoRouteProviderConfigId: "responses-only",
      autoRouteModel: "gpt-4.1-mini",
    },
    content: "排查一下接口超时原因",
    recentMessages: [],
    providers: {
      list: () => [],
      get: (id) =>
        id === "responses-only"
          ? ({
              id: "responses-only",
              type: "openai-compatible",
              enabled: true,
              baseUrl: "http://127.0.0.1:9999/v1",
              apiKey: "sk-test",
            } as never)
          : undefined,
    },
    fetchImpl: async (url) => {
      const target = String(url);
      fallbackUrls.push(target);
      if (target.endsWith("/chat/completions")) {
        return new Response("not found", { status: 404 });
      }
      return new Response(sseBody, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    },
  });

  assert.deepEqual(fallbackUrls, [
    "http://127.0.0.1:9999/v1/chat/completions",
    "http://127.0.0.1:9999/v1/responses",
  ]);
  assert.equal(responsesRes.reason, "claim");
  assert.deepEqual(responsesRes.targetBotIds, ["dev-1"]);
  assert.match(responsesRes.claims[0]!.note, /超时/);

  // 3) 免 API Key 本地网关（如 DeepSeek Harness）自动补全 /v1/chat/completions；Anthropic（claude-code）优先走 /v1/messages
  const dsUrls: string[] = [];
  const dsRes = await routeGroupMessage({
    group: groupWithoutOverride,
    availableMembers: SAMPLE_GROUP.members,
    globalSettings: {
      autoRouteProviderConfigId: "ds-local",
      autoRouteModel: "deepseek-chat",
    },
    content: "检查一下本地构建脚本",
    recentMessages: [],
    providers: {
      list: () => [],
      get: (id) =>
        id === "ds-local"
          ? ({
              id: "ds-local",
              type: "deepseek-harness",
              enabled: true,
              baseUrl: "http://198.51.100.42:3080",
            } as never)
          : undefined,
    },
    fetchImpl: async (url) => {
      dsUrls.push(String(url));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"claims":[{"botId":"ops-1","note":"构建脚本我先核对一遍依赖和产物路径"}]}' } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.deepEqual(dsUrls, ["http://198.51.100.42:3080/v1/chat/completions"]);
  assert.equal(dsRes.reason, "claim");
  assert.deepEqual(dsRes.targetBotIds, ["ops-1"]);

  const claudeUrls: string[] = [];
  const claudeRes = await routeGroupMessage({
    group: groupWithoutOverride,
    availableMembers: SAMPLE_GROUP.members,
    globalSettings: {
      autoRouteProviderConfigId: "claude-api",
      autoRouteModel: "claude-haiku",
    },
    content: "帮我梳理下整体技术方案",
    recentMessages: [],
    providers: {
      list: () => [],
      get: (id) =>
        id === "claude-api"
          ? ({
              id: "claude-api",
              type: "claude-code",
              enabled: true,
              baseUrl: "https://api.anthropic.example",
              apiKey: "sk-ant-test",
            } as never)
          : undefined,
    },
    fetchImpl: async (url) => {
      claudeUrls.push(String(url));
      return new Response(
        JSON.stringify({
          content: [{ type: "text", text: '{"claims":[{"botId":"lead-1","note":"技术方案我先拉通架构主线和取舍点"}]}' }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.deepEqual(claudeUrls, ["https://api.anthropic.example/v1/messages"]);
  assert.equal(claudeRes.reason, "claim");
  assert.deepEqual(claudeRes.targetBotIds, ["lead-1"]);
});

test("routeGroupMessage 注入本群协作约定并截断防膨胀，静态协作指令包含职能防越位护栏", async () => {
  const longGuidelines = `1. 默认由 @pm 接单：交互流程交 @ux，视觉稿交 @ui，改代码交 @claude。\n${"补充说明".repeat(200)}`;
  const designGroup: BotGroupConfig = {
    ...SAMPLE_GROUP,
    id: "design-studio",
    name: "产品设计与体验专家群",
    workspacePath: "/tmp/demo-repo",
    members: [
      { botId: "pm-1", role: "lead", handle: "pm", focus: "产品定义与统筹" },
      { botId: "ux-1", role: "specialist", handle: "ux", focus: "交互体验设计" },
      { botId: "dev-1", role: "dev", handle: "claude", focus: "前端落地实现" },
    ],
    orchestration: {
      autonomousEnabled: true,
      maxAutonomousHops: 8,
      autoRouteProviderConfigId: "fast-router",
      autoRouteModel: "fast-mini",
      guidelines: longGuidelines,
    },
  };

  let capturedSystem = "";
  let capturedUser = "";
  const res = await routeGroupMessage({
    group: designGroup,
    availableMembers: designGroup.members,
    busyBotIds: new Set(["dev-1"]),
    content: "后面这些视觉稿能不能在 Console 里加个内置浏览器卡片直接看？",
    recentMessages: [],
    providers: {
      list: () => [],
      get: () => ({
        id: "fast-router",
        type: "openai-compatible",
        enabled: true,
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "sk-test",
        defaultModel: "fast-mini",
      } as never),
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      capturedSystem = body.messages?.find((m) => m.role === "system")?.content ?? "";
      capturedUser = body.messages?.find((m) => m.role === "user")?.content ?? "";
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"claims":[{"botId":"pm-1","note":"先对齐视觉稿预览的交互目标并组织设计与研发评估"}]}' } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  assert.equal(res.reason, "claim");
  assert.deepEqual(res.targetBotIds, ["pm-1"]);
  assert.match(capturedUser, /本群协作约定：1\. 默认由 @pm 接单/);
  assert.match(capturedUser, /botId=dev-1.*状态=正在执行任务中/);
  // 确认超长群规被压缩并截断在合理边界内，防止拉高轻量路由延迟
  const guidelinesLine = capturedUser.split("\n").find((line) => line.startsWith("本群协作约定：")) ?? "";
  assert.ok(guidelinesLine.length <= "本群协作约定：".length + 480);
  assert.match(capturedSystem, /严格尊重「本群协作约定」/);
  assert.match(capturedSystem, /切勿仅由研发单点包办产品交互决策/);
  assert.match(capturedSystem, /状态=正在执行任务中/);

  const staticPrompt = buildGroupChatStaticInstructions({
    group: designGroup,
    member: designGroup.members[2]!,
    bot: {
      id: "dev-1",
      name: "主程研发 · Dev",
      description: "资深前端研发工程师",
      enabled: true,
      provider: "claude-code",
      permissionMode: "auto",
      executionMode: "direct",
      worktreeMode: "isolated",
      repoKnowledgePaths: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    } as never,
    botHomeDir: "/tmp/bot-dev",
    coreFiles: { identity: "资深前端研发工程师", soul: "", memory: "" },
    knowledgeFiles: [],
    nameByBotId: new Map([
      ["pm-1", "产品经理 · PM"],
      ["ux-1", "UX 交互体验专家"],
      ["dev-1", "主程研发 · Dev"],
    ]),
  });
  assert.match(staticPrompt, /不得越位直接替管理员敲定交互形态/);
  assert.match(staticPrompt, /仅输出技术可行性、成本与安全边界/);
});

test("routeGroupMessage 过滤系统重启播报、明确 ops 与 dev 排查边界并上报调度用量", async () => {
  let capturedSystem = "";
  let capturedUser = "";
  const routerUsageRecords: Array<{ channel: string; model: string; totalTokens?: number }> = [];

  const decision = await routeGroupMessage({
    group: {
      ...SAMPLE_GROUP,
      orchestration: {
        ...SAMPLE_GROUP.orchestration,
        autoRouteModel: "deepseek-v4-1-flash-1017",
      },
    },
    availableMembers: SAMPLE_GROUP.members,
    memberNamesByBotId: new Map([
      ["lead-1", "产品经理 · PM"],
      ["dev-1", "主程研发 · Dev"],
      ["qa-1", "测试专员 · QA"],
      ["ops-1", "运维发布 · Ops"],
    ]),
    content: "调度用的Token没记录在我的用量里面吗？我今天没看到ds 的消耗。是哪里出了问题了？",
    recentMessages: [
      {
        seq: 309,
        id: "m309",
        groupId: "core-rd",
        senderType: "bot",
        senderBotId: "ops-1",
        senderName: "运维发布 · Ops",
        kind: "chat",
        mentions: [],
        content: "已完成 65a76519 的合入、推送与异步重启接单。",
        createdAt: "2026-12-04T06:16:00.000Z",
      },
      {
        seq: 310,
        id: "m310",
        groupId: "core-rd",
        senderType: "system",
        senderName: "群聊调度",
        kind: "chat",
        mentions: [],
        content: "计划内重启完成：目标提交 65a76519 已在新进程 PID 57710 运行。",
        createdAt: "2026-12-04T06:17:00.000Z",
      },
    ],
    providers: {
      list: () => [],
      get: () => ({
        id: "fast-router",
        name: "DeepSeek",
        type: "openai-compatible",
        enabled: true,
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "sk-test",
        defaultModel: "deepseek-v4-1-flash-1017",
      } as never),
    },
    onUsage: (record) =>
      routerUsageRecords.push({
        channel: record.channel,
        model: record.model,
        totalTokens: record.usage.totalTokens,
      }),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      capturedSystem = body.messages?.find((m) => m.role === "system")?.content ?? "";
      capturedUser = body.messages?.find((m) => m.role === "user")?.content ?? "";
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  claims: [{ botId: "dev-1", note: "我来排查轻量调度与用量账本未记账的原因" }],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 520, completion_tokens: 45, total_tokens: 565 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  assert.deepEqual(decision.targetBotIds, ["dev-1"]);
  assert.doesNotMatch(capturedUser, /计划内重启完成/);
  assert.match(capturedSystem, /明确 `ops`（运维发布）与研发\/负责人的排查边界/);
  assert.match(capturedSystem, /严禁.*惯性派给同一角色|严禁.*错派给 `ops`/);
  assert.deepEqual(routerUsageRecords, [
    {
      channel: "botgroup-router",
      model: "deepseek-v4-1-flash-1017",
      totalTokens: 565,
    },
  ]);

  // P2-2 低风险单点极速通道：验证路由器提示词与研发静态铁律包含单点直派与自动升级兜底
  assert.match(capturedSystem, /低风险单点极速通道/);
  const devStatic = buildGroupChatStaticInstructions({
    group: { ...SAMPLE_GROUP, workspacePath: "/tmp/demo-repo" },
    member: SAMPLE_GROUP.members[1]!,
    bot: {
      id: "dev-1",
      name: "主程研发 · Dev",
      description: "研发工程师",
      enabled: true,
      provider: "claude-code",
      permissionMode: "auto",
      executionMode: "direct",
      worktreeMode: "isolated",
      repoKnowledgePaths: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    } as never,
    botHomeDir: "/tmp/bot-dev",
    coreFiles: { identity: "", soul: "", memory: "" },
    knowledgeFiles: [],
    nameByBotId: new Map([
      ["lead-1", "产品经理 · PM"],
      ["dev-1", "主程研发 · Dev"],
      ["ops-1", "运维发布 · Ops"],
    ]),
  });
  assert.match(devStatic, /极速通道.*自动升级兜底|≥3 个跨模块文件.*切回标准流/);
});

test("首尾截断保护：routeGroupMessage 历史上下文与 routeAutonomousNextTurn 发言内容同时保留开头定调与结尾交棒", async () => {
  // 1. sliceHeadTail 在阈值内完整保留，超长保留头尾
  assert.equal(sliceHeadTail("短消息", 10, 10), "短消息");
  const headTail = sliceHeadTail("START-" + "中".repeat(40) + "-END", 6, 4);
  assert.match(headTail, /^START-.*-END$/);

  // 2. routeGroupMessage 最近上下文保留长消息尾部交棒信息（>1700 字不再被 160 字硬截断丢弃）
  const longAnalysis = [
    "【开篇结论】经过官方协议对比，飞书单条上限 30 KB，微信 iLink 需保持 4000 字节分片。",
    "细节推导：".repeat(360),
    "确认后可交由 @架构师 推进落地实施。",
  ].join("");
  assert.ok(longAnalysis.length > 1700);

  let capturedRouteUserPrompt = "";
  const routeRes = await routeGroupMessage({
    group: SAMPLE_GROUP,
    availableMembers: SAMPLE_GROUP.members,
    memberNamesByBotId: new Map([
      ["lead-1", "架构师 Lead-nmb"],
      ["dev-1", "主程研发 · Dev"],
      ["ops-1", "运维发布 · Ops"],
    ]),
    content: "可以，按这个方案推进吧",
    recentMessages: [
      {
        seq: 493,
        id: "m493",
        groupId: "core-rd",
        senderType: "bot",
        senderBotId: "dev-1",
        senderName: "主程研发 · Dev",
        kind: "chat",
        mentions: [],
        content: longAnalysis,
        createdAt: "2026-12-04T13:00:00.000Z",
      },
    ],
    providers: {
      list: () => [],
      get: () => ({
        id: "fast-router",
        type: "openai-compatible",
        enabled: true,
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "sk-test",
        defaultModel: "fast-mini",
      } as never),
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      capturedRouteUserPrompt = body.messages?.find((m) => m.role === "user")?.content ?? "";
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"claims":[{"botId":"lead-1","note":"我来统筹并推进落地"}]}' } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.deepEqual(routeRes.targetBotIds, ["lead-1"]);
  assert.match(capturedRouteUserPrompt, /【开篇结论】/);
  assert.match(capturedRouteUserPrompt, /确认后可交由 @架构师 推进落地实施/);

  // 3. routeAutonomousNextTurn 对 >4000 字长发言同时保留开头与结尾交棒话术（不再被 slice(0, 900) 截掉）
  const longSpeakerReply = [
    "【改动总览】已完成飞书正文直发与 iLink 保守分片改造。",
    "详细实现说明与单测记录：".repeat(380),
    "已完成本地 commit `7792810b`，请交棒 @ops 运维发布核对合入并触发重启。",
  ].join("\n");
  assert.ok(longSpeakerReply.length > 4000);

  let capturedHandoffUserPrompt = "";
  const handoffs = await routeAutonomousNextTurn({
    group: SAMPLE_GROUP,
    speakerBotId: "dev-1",
    speakerName: "主程研发 · Dev",
    speakerRole: "dev",
    speakerContent: longSpeakerReply,
    availableMembers: SAMPLE_GROUP.members,
    memberNamesByBotId: new Map([
      ["lead-1", "架构师 Lead-nmb"],
      ["dev-1", "主程研发 · Dev"],
      ["ops-1", "运维发布 · Ops"],
    ]),
    recentMessages: [],
    currentHop: 1,
    maxHops: 8,
    providers: {
      list: () => [],
      get: () => ({
        id: "fast-router",
        type: "openai-compatible",
        enabled: true,
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "sk-test",
        defaultModel: "fast-mini",
      } as never),
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      capturedHandoffUserPrompt = body.messages?.find((m) => m.role === "user")?.content ?? "";
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"handoffs":[{"botId":"ops-1","task":"核对提交 7792810b 并准备上线"}]}' } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.equal(handoffs.length, 1);
  assert.equal(handoffs[0]!.botId, "ops-1");
  assert.match(capturedHandoffUserPrompt, /【改动总览】/);
  assert.match(capturedHandoffUserPrompt, /7792810b.*@ops/);
});

test("routeGroupMessage 支持 ask_user 原提问者优先绑定（确定性直达、显式改派放行与过期隔离）", async () => {
  const membersWithPmAndBackend = [
    { botId: "pm-1", role: "lead" as const, handle: "pm", focus: "产品定义与方案统筹" },
    { botId: "ux-1", role: "specialist" as const, handle: "ux", focus: "交互流程设计" },
    { botId: "backend-1", role: "dev" as const, handle: "backend", focus: "服务端逻辑与单测" },
    { botId: "ops-1", role: "ops" as const, handle: "ops", focus: "发布与重启" },
  ];
  const nameMap = new Map([
    ["pm-1", "产品经理 · PM"],
    ["ux-1", "UX 交互体验专家"],
    ["backend-1", "资深后端开发工程师 · Backend"],
    ["ops-1", "运维发布 · Ops"],
  ]);

  let llmCallCount = 0;
  let lastSystemPrompt = "";
  let lastUserPrompt = "";
  const mockProviders = {
    list: () => [],
    get: () => ({
      id: "fast-router",
      type: "openai-compatible",
      enabled: true,
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "sk-test",
      defaultModel: "fast-mini",
    } as never),
  };

  // 1. 存在未决 ask_user 且管理员点击“选择方案 1：...”未指明他人 -> 直接确定性回绑原提问者 ux-1（0 LLM 调用）
  const uxAskMsg = {
    seq: 461,
    id: "m461",
    groupId: "g-design",
    senderType: "bot" as const,
    senderBotId: "ux-1",
    senderName: "UX 交互体验专家",
    kind: "chat" as const,
    mentions: [],
    content: "交互流程已梳理两套方案，请管理员拍板。",
    meta: {
      askUser: true,
      askUserQuestion: "请选择首屏信息架构方案",
      askUserOptions: ["方案 1：单栏沉浸聚焦", "方案 2：左右双栏对照"],
    },
    createdAt: "2026-12-04T11:48:00.000Z",
  };

  const directAskReply = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members: membersWithPmAndBackend },
    availableMembers: membersWithPmAndBackend,
    memberNamesByBotId: nameMap,
    content: "选择方案 1：单栏沉浸聚焦",
    recentMessages: [uxAskMsg],
    providers: mockProviders,
    fetchImpl: async () => {
      llmCallCount += 1;
      throw new Error("should not call llm for direct ask_user binding");
    },
  });
  assert.equal(llmCallCount, 0);
  assert.equal(directAskReply.reason, "claim");
  assert.deepEqual(directAskReply.targetBotIds, ["ux-1"]);

  // 2. 拍板文案明确指定改派给“资深后端” -> 放行给轻量模型并附带 pendingAsk 上下文，最终派给 backend-1
  const redirectAskReply = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members: membersWithPmAndBackend },
    availableMembers: membersWithPmAndBackend,
    memberNamesByBotId: nameMap,
    content: "选择方案 1：推荐方案：立即交由资深后端修复（首尾截断 + askUser 绑定）",
    recentMessages: [uxAskMsg],
    providers: mockProviders,
    fetchImpl: async (_url, init) => {
      llmCallCount += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      lastSystemPrompt = body.messages?.find((m) => m.role === "system")?.content ?? "";
      lastUserPrompt = body.messages?.find((m) => m.role === "user")?.content ?? "";
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"claims":[{"botId":"backend-1","note":"立即落地首尾截断与 askUser 绑定修复"}]}' } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.equal(llmCallCount, 1);
  assert.deepEqual(redirectAskReply.targetBotIds, ["backend-1"]);
  assert.match(lastSystemPrompt, /ask_user 原提问者优先绑定/);
  assert.match(lastUserPrompt, /当前待管理员拍板的 ask_user 提问：由 UX 交互体验专家（botId=ux-1）发起/);

  // 3. ask_user 之后已有 user 回复过（已解决）-> 后续消息不再被旧 ask_user 绑定
  const afterUserMsg = {
    seq: 462,
    id: "m462",
    groupId: "g-design",
    senderType: "user" as const,
    senderName: "管理员",
    kind: "chat" as const,
    mentions: [],
    content: "选择方案 1：单栏沉浸聚焦",
    createdAt: "2026-12-04T11:49:00.000Z",
  };
  const resolvedAskRes = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members: membersWithPmAndBackend },
    availableMembers: membersWithPmAndBackend,
    memberNamesByBotId: nameMap,
    content: "同意，继续吧",
    recentMessages: [uxAskMsg, afterUserMsg],
    providers: mockProviders,
    fetchImpl: async () => {
      llmCallCount += 1;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"claims":[{"botId":"pm-1","note":"继续跟进后续排期"}]}' } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.equal(llmCallCount, 2);
  assert.deepEqual(resolvedAskRes.targetBotIds, ["pm-1"]);

  // 4. 无轻量模型可用时（Fail-Open），存在未决 ask_user 优先兜底给原提问者 ux-1 而非 lead(pm-1)
  const failOpenAskRes = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members: membersWithPmAndBackend },
    availableMembers: membersWithPmAndBackend,
    memberNamesByBotId: nameMap,
    content: "按刚才方案细化一下补充字段",
    recentMessages: [uxAskMsg],
  });
  assert.deepEqual(failOpenAskRes.targetBotIds, ["ux-1"]);
});

test("routeGroupMessage 未显式 @ 时一步联合输出 claims 与 delivery，超时/缺模型兜底 queue", async () => {
  const nameMap = new Map<string, string>([
    ["lead-1", "产品经理 · PM"],
    ["dev-1", "后端研发 · Dev"],
    ["qa-1", "测试专员 · QA"],
  ]);
  const members = SAMPLE_GROUP.members.slice(0, 3);
  const mockProviders = {
    list: () => [],
    get: (id: string) =>
      id === "fast-router"
        ? ({
            id: "fast-router",
            name: "Fast Router",
            type: "openai-compatible",
            enabled: true,
            baseUrl: "https://mock-router.local/v1",
            apiKey: "mock-key",
            models: ["fast-mini"],
            defaultModel: "fast-mini",
            createdAt: "2026-12-06T00:00:00.000Z",
            updatedAt: "2026-12-06T00:00:00.000Z",
          } as never)
        : undefined,
  };

  const busySummaries = new Map([
    ["dev-1", { taskSummary: "修复登录鉴权 Token 边界校验", canSteer: true }],
    ["qa-1", { taskSummary: "执行全量回归用例", canSteer: false }],
  ]);

  let capturedUser = "";
  let capturedSystem = "";
  // 1. 一步输出 claims + delivery=steer（dev-1 可 steer）且对 canSteer=false 的 qa-1 强钳为 queue
  const llmRes = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: nameMap,
    busyBotIds: new Set(["dev-1", "qa-1"]),
    busyBotSummaries: busySummaries,
    content: "顺便把空字符串 token 也一起拦掉，测试同步补一下",
    recentMessages: [],
    providers: mockProviders,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
      };
      capturedSystem = body.messages?.find((m) => m.role === "system")?.content ?? "";
      capturedUser = body.messages?.find((m) => m.role === "user")?.content ?? "";
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  claims: [
                    { botId: "dev-1", note: "一并把空字符串 token 校验补进当前修复", delivery: "steer" },
                    { botId: "qa-1", note: "等我手里回归跑完再补测空串用例", delivery: "steer" },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  assert.equal(llmRes.reason, "claim");
  assert.deepEqual(llmRes.targetBotIds, ["dev-1", "qa-1"]);
  assert.equal(llmRes.deliveryDecisionSource, "llm");
  assert.deepEqual(llmRes.deliveryIntents, {
    "dev-1": "steer",
    "qa-1": "queue",
  });
  assert.match(capturedUser, /在途任务=修复登录鉴权 Token 边界校验.*支持steer中途补充/);
  assert.match(capturedUser, /在途任务=执行全量回归用例.*仅支持queue排队/);
  assert.match(capturedSystem, /"delivery":"steer"|"delivery":"steer或queue"/);

  // 2. 自动认领超限/超时 -> 回落 lead-1（即使空闲不写入 deliveryIntents；若 lead 忙碌则兜底 queue）
  const busyLeadFallback = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: nameMap,
    busyBotIds: new Set(["lead-1"]),
    busyBotSummaries: new Map([["lead-1", { taskSummary: "梳理发版清单", canSteer: true }]]),
    content: "新需求：评审一下支付模块",
    recentMessages: [],
    providers: mockProviders,
    timeoutMs: 25,
    fetchImpl: async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  assert.equal(busyLeadFallback.reason, "lead_fallback");
  assert.equal(busyLeadFallback.deliveryDecisionSource, "fallback");
  assert.deepEqual(busyLeadFallback.deliveryIntents, { "lead-1": "queue" });

  // 3. deliveryMode=queue / forceInterrupt 强制 override 为 queue
  const overrideRes = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: nameMap,
    busyBotIds: new Set(["dev-1"]),
    busyBotSummaries: new Map([["dev-1", { taskSummary: "修复鉴权", canSteer: true }]]),
    deliveryMode: "queue",
    content: "补充一下日志打印",
    recentMessages: [],
    providers: mockProviders,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"claims":[{"botId":"dev-1","note":"补充日志","delivery":"steer"}]}' } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
  assert.equal(overrideRes.deliveryDecisionSource, "override");
  assert.deepEqual(overrideRes.deliveryIntents, { "dev-1": "queue" });
});

test("routeGroupMessage 显式 @ 按忙碌状态分支：全空闲零调用、可 steer 走极简 5s 意图研判并记账、超时兜底 steer", async () => {
  const nameMap = new Map<string, string>([
    ["dev-1", "后端研发 · Dev"],
    ["qa-1", "测试专员 · QA"],
  ]);
  const usageRecords: Array<{ channel: string; model: string; totalTokens?: number }> = [];
  const mockProviders = {
    list: () => [],
    get: (id: string) =>
      id === "fast-router"
        ? ({
            id: "fast-router",
            name: "Fast Router",
            type: "openai-compatible",
            enabled: true,
            baseUrl: "https://mock-router.local/v1",
            apiKey: "mock-key",
            models: ["fast-mini"],
            defaultModel: "fast-mini",
            createdAt: "2026-12-06T00:00:00.000Z",
            updatedAt: "2026-12-06T00:00:00.000Z",
          } as never)
        : undefined,
  };

  let llmCalls = 0;
  // 1. 目标全空闲 -> 零 LLM 调用
  const idleRes = await routeGroupMessage({
    group: SAMPLE_GROUP,
    availableMembers: SAMPLE_GROUP.members,
    memberNamesByBotId: nameMap,
    content: "@dev 看下这个报错",
    recentMessages: [],
    providers: mockProviders,
    fetchImpl: async () => {
      llmCalls += 1;
      throw new Error("should_not_be_called_when_idle");
    },
  });
  assert.equal(llmCalls, 0);
  assert.equal(idleRes.reason, "mention");
  assert.equal(idleRes.deliveryIntents, undefined);
  assert.equal(idleRes.deliveryDecisionSource, undefined);

  // 2. 命中忙碌可 steer 目标 -> 极简意图研判判定 queue，且记账到 onUsage
  const busySummaries = new Map([
    ["dev-1", { taskSummary: "正在修登录接口并发锁", canSteer: true }],
    ["qa-1", { taskSummary: "正在跑回归套件", canSteer: false }],
  ]);
  const llmQueueRes = await routeGroupMessage({
    group: SAMPLE_GROUP,
    availableMembers: SAMPLE_GROUP.members,
    memberNamesByBotId: nameMap,
    busyBotIds: new Set(["dev-1", "qa-1"]),
    busyBotSummaries: busySummaries,
    content: "@dev @qa 等你们这轮做完，再帮我部署一下测试环境",
    recentMessages: [],
    recentTasks: [{ rootSeq: 18, title: "修登录", status: "running", updatedAt: SAMPLE_GROUP.updatedAt }],
    providers: mockProviders,
    onUsage: (r) => usageRecords.push({ channel: r.channel, model: r.model, totalTokens: r.usage.totalTokens }),
    fetchImpl: async () => {
      llmCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"intents":{"dev-1":"queue"},"continueTaskRootSeq":18}' } }],
          usage: { prompt_tokens: 80, completion_tokens: 15, total_tokens: 95 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  // 显式 @ 两位成员且含忙碌可 steer 目标时，并行发起 steer 意图研判 + WP3 多 @ 轻量分拆（2 次轻量调用）
  assert.equal(llmCalls, 2);
  assert.equal(usageRecords.length, 2);
  assert.equal(usageRecords[0]!.channel, "botgroup-router");
  assert.equal(usageRecords[0]!.totalTokens, 95);
  assert.equal(llmQueueRes.continueTaskRootSeq, 18);
  assert.equal(llmQueueRes.deliveryDecisionSource, "llm");
  assert.deepEqual(llmQueueRes.deliveryIntents, {
    "dev-1": "queue",
    "qa-1": "queue",
  });

  // 3. 超时/异常 -> 显式 @ 忙碌可 steer 兜底 steer，不可 steer 兜底 queue
  const timeoutRes = await routeGroupMessage({
    group: SAMPLE_GROUP,
    availableMembers: SAMPLE_GROUP.members,
    memberNamesByBotId: nameMap,
    busyBotIds: new Set(["dev-1", "qa-1"]),
    busyBotSummaries: busySummaries,
    content: "@dev @qa 顺便加上灰度开关检查",
    recentMessages: [],
    providers: mockProviders,
    timeoutMs: 25,
    fetchImpl: async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  assert.equal(timeoutRes.deliveryDecisionSource, "fallback");
  assert.deepEqual(timeoutRes.deliveryIntents, {
    "dev-1": "steer",
    "qa-1": "queue",
  });

  // 4. forceInterrupt / deliveryMode=queue -> 零 LLM 调用且 override 为 queue
  const prevCalls = llmCalls;
  const overrideRes = await routeGroupMessage({
    group: SAMPLE_GROUP,
    availableMembers: SAMPLE_GROUP.members,
    memberNamesByBotId: nameMap,
    busyBotIds: new Set(["dev-1"]),
    busyBotSummaries: busySummaries,
    deliveryMode: "queue",
    content: "@dev 这条等本轮结束后处理",
    recentMessages: [],
    providers: mockProviders,
    fetchImpl: async () => {
      llmCalls += 1;
      throw new Error("should_not_be_called_on_override");
    },
  });
  assert.equal(llmCalls, prevCalls);
  assert.equal(overrideRes.deliveryDecisionSource, "override");
  assert.deepEqual(overrideRes.deliveryIntents, { "dev-1": "queue" });
});

test("[P0-3] 轻量路由与回合后裁判保持系统指令与静态群前缀逐字稳定，最大化缓存命中", async () => {
  const capturedSystems: string[] = [];
  const capturedUsers: string[] = [];
  const mockProviders = {
    list: () => [],
    get: () => ({
      id: "fast-router",
      type: "openai-compatible",
      enabled: true,
      baseUrl: "https://mock-router.local/v1",
      apiKey: "mock-key",
      defaultModel: "fast-mini",
    } as never),
  };
  const captureFetch = (replyJson: string) => async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      messages?: Array<{ role?: string; content?: string }>;
    };
    capturedSystems.push(body.messages?.find((m) => m.role === "system")?.content ?? "");
    capturedUsers.push(body.messages?.find((m) => m.role === "user")?.content ?? "");
    return new Response(
      JSON.stringify({ choices: [{ message: { content: replyJson } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  // 第 1 次：全部空闲，无 pendingAsk
  await routeGroupMessage({
    group: SAMPLE_GROUP,
    availableMembers: SAMPLE_GROUP.members,
    content: "排查一下登录鉴权失败原因",
    recentMessages: [],
    providers: mockProviders,
    fetchImpl: captureFetch('{"claims":[{"botId":"dev-1","note":"检查登录鉴权逻辑"}]}'),
  });

  // 第 2 次：存在忙碌成员 + pendingAsk（系统指令与静态名录前缀仍应逐字相同）
  await routeGroupMessage({
    group: SAMPLE_GROUP,
    availableMembers: SAMPLE_GROUP.members,
    busyBotIds: new Set(["dev-1"]),
    busyBotSummaries: new Map([["dev-1", { taskSummary: "修复接口", canSteer: true }]]),
    content: "顺便检查一下限流阈值是否合理",
    recentMessages: [
      {
        id: "m1",
        groupId: SAMPLE_GROUP.id,
        seq: 1,
        senderType: "bot",
        senderBotId: "lead-1",
        senderName: "架构师",
        kind: "chat",
        content: "请拍板方案",
        createdAt: "2026-12-09T00:00:00.000Z",
        meta: { askUser: true, askUserQuestion: "是否调整限流？", askUserOptions: ["方案 1", "方案 2"] },
      },
    ],
    providers: mockProviders,
    fetchImpl: captureFetch('{"claims":[{"botId":"dev-1","note":"检查限流阈值","delivery":"steer"}]}'),
  });

  assert.equal(capturedSystems[0], capturedSystems[1]);
  const prefix0 = capturedUsers[0]!.split("\n管理员新消息：")[0]!;
  assert.ok(capturedUsers[1]!.startsWith(prefix0));

  // 回合后自主接力：不同 hop 与不同发言者时，静态群前缀逐字相同
  const handoffSystems: string[] = [];
  const handoffUsers: string[] = [];
  const handoffFetch = async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      messages?: Array<{ role?: string; content?: string }>;
    };
    handoffSystems.push(body.messages?.find((m) => m.role === "system")?.content ?? "");
    handoffUsers.push(body.messages?.find((m) => m.role === "user")?.content ?? "");
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"handoffs":[]}' } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  await routeAutonomousNextTurn({
    group: SAMPLE_GROUP,
    speakerBotId: "dev-1",
    speakerName: "后端",
    speakerRole: "dev",
    speakerContent: "已修完，请测试验证。",
    availableMembers: SAMPLE_GROUP.members,
    currentHop: 0,
    maxHops: 4,
    providers: mockProviders,
    fetchImpl: handoffFetch,
  });
  await routeAutonomousNextTurn({
    group: SAMPLE_GROUP,
    speakerBotId: "qa-1",
    speakerName: "测试",
    speakerRole: "qa",
    speakerContent: "验证通过，请运维发布。",
    availableMembers: SAMPLE_GROUP.members,
    busyBotIds: new Set(["lead-1"]),
    currentHop: 2,
    maxHops: 4,
    providers: mockProviders,
    fetchImpl: handoffFetch,
  });

  assert.equal(handoffSystems[0], handoffSystems[1]);
  const handoffStaticPrefix0 = handoffUsers[0]!.split("\n当前接力步数：")[0]!;
  assert.ok(handoffUsers[1]!.startsWith(handoffStaticPrefix0));
});

test("routeGroupMessage 多待拍板卡定向回绑、matchedAskSeq 消歧与模糊回复不误清", async () => {
  const members = [
    { botId: "pm-1", role: "lead" as const, handle: "pm", focus: "产品统筹" },
    { botId: "be-1", role: "dev" as const, handle: "backend", focus: "后端开发" },
    { botId: "fe-1", role: "dev" as const, handle: "frontend", focus: "前端开发" },
  ];
  const nameMap = new Map([
    ["pm-1", "产品经理 · PM"],
    ["be-1", "资深后端 · Backend"],
    ["fe-1", "资深前端 · Frontend"],
  ]);
  const pendingAsks = [
    {
      messageId: "gm-ask-10",
      seq: 10,
      botId: "be-1",
      senderName: "资深后端 · Backend",
      question: "后端存储结构是否迁移？",
      options: ["方案 1：立即迁移", "方案 2：保持兼容"],
      createdAt: "2026-12-16T01:00:00.000Z",
    },
    {
      messageId: "gm-ask-11",
      seq: 11,
      botId: "fe-1",
      senderName: "资深前端 · Frontend",
      question: "前端定位条放输入区上方还是顶部？",
      options: ["方案 A：输入区上方", "方案 B：顶部悬浮"],
      createdAt: "2026-12-16T01:01:00.000Z",
    },
  ];
  const mockProviders = {
    list: () => [],
    get: () => ({
      id: "fast-router",
      type: "openai-compatible",
      enabled: true,
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "sk-test",
      defaultModel: "fast-mini",
    } as never),
  };

  // 1. 显式 replyToAskSeq 最高优先定绑到目标提问成员，即使目标忙碌支持 steer 也强制走 queue
  const directed = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: nameMap,
    busyBotIds: new Set(["be-1"]),
    busyBotSummaries: new Map([["be-1", { taskSummary: "处理另一项任务", canSteer: true }]]),
    content: "同意",
    recentMessages: [],
    pendingAsks,
    replyToAskSeq: 10,
    replyToAskId: "gm-ask-10",
    providers: mockProviders,
    fetchImpl: async () => {
      throw new Error("replyToAskSeq should bind deterministically without LLM");
    },
  });
  assert.deepEqual(directed.targetBotIds, ["be-1"]);
  assert.equal(directed.matchedAskSeq, 10);
  assert.equal(directed.deliveryIntents?.["be-1"], "queue");
  assert.equal(directed.deliveryDecisionSource, "override");

  // 2. 存在 2 张卡且仅发模糊「同意」无 @ 且无 LLM（Fail-Open）：绝不误绑单卡、绝不返回 matchedAskSeq
  const ambiguousNoLlm = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: nameMap,
    content: "同意",
    recentMessages: [],
    pendingAsks,
  });
  assert.equal(ambiguousNoLlm.reason, "lead_fallback");
  assert.deepEqual(ambiguousNoLlm.targetBotIds, ["pm-1"]);
  assert.equal(ambiguousNoLlm.matchedAskSeq, undefined);

  // 3. 显式 @唯一未决提问者 + 拍板短语 -> 精准命中该成员卡 matchedAskSeq
  const explicitMentionAsk = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: nameMap,
    content: "@frontend 选择方案 A：输入区上方",
    recentMessages: [],
    pendingAsks,
  });
  assert.equal(explicitMentionAsk.reason, "mention");
  assert.deepEqual(explicitMentionAsk.targetBotIds, ["fe-1"]);
  assert.equal(explicitMentionAsk.matchedAskSeq, 11);

  // 4. 轻量模型唯一消歧返回 matchedAskSeq -> 精准回绑并核销对应卡片
  let capturedPrompt = "";
  const llmDisambiguated = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: nameMap,
    content: "前端那个定位条就放输入区上方吧",
    recentMessages: [],
    pendingAsks,
    providers: mockProviders,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      capturedPrompt = body.messages?.find((m) => m.role === "user")?.content ?? "";
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '{"matchedAskSeq":11,"claims":[{"botId":"fe-1","note":"按输入区上方方案实现定位条"}]}',
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.match(capturedPrompt, /当前存在 2 项待管理员拍板的 ask_user 提问/);
  assert.equal(llmDisambiguated.matchedAskSeq, 11);
  assert.deepEqual(llmDisambiguated.targetBotIds, ["fe-1"]);

  for (const matched of [true, false]) {
    const decision = await routeGroupMessage({
      group: { ...SAMPLE_GROUP, members }, availableMembers: members, memberNamesByBotId: nameMap,
      content: matched ? "老客户还需要一段时间升级，存储结构先保持兼容吧" : "就按第二个方案执行，先保持兼容",
      recentMessages: [], pendingAsks: [pendingAsks[0]!], providers: mockProviders,
      fetchImpl: async (_url, init) => {
        capturedPrompt = JSON.parse(String(init?.body)).messages.at(-1).content;
        const content = JSON.stringify({
          ...(matched ? { matchedAskSeq: 10 } : {}),
          claims: [{ botId: "be-1", note: "保持兼容" }],
        });
        return Response.json({ choices: [{ message: { content } }] });
      },
    });
    assert.match(capturedPrompt, /seq=10/);
    assert.equal(decision.matchedAskSeq, 10);
  }

  // 5. 仅有 1 张未决卡时，无关普通聊天不返回 matchedAskSeq（不误清卡）
  const unrelatedChat = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: nameMap,
    content: "另外顺便看下今天 CI 构建耗时为什么变长了",
    recentMessages: [],
    pendingAsks: [pendingAsks[0]!],
    providers: mockProviders,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"claims":[{"botId":"be-1","note":"排查 CI 构建耗时"}]}' } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
  assert.equal(unrelatedChat.matchedAskSeq, undefined);

  // 6. 单卡且超过 48 字的强拍板补充说明（无 LLM / Fail-Open）同样命中 matchedAskSeq；带问号或另外仍不误清
  const longDecisionReply = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: nameMap,
    content: "按方案 1，补充说明：请保留外置盘的历史记录不要在启动时直接抹盘，并同步补齐悬空符号链接和权限异常仍拒绝启动的回归单测",
    recentMessages: [],
    pendingAsks: [pendingAsks[0]!],
  });
  assert.equal(longDecisionReply.matchedAskSeq, 10);

  // 兼容无空格「按方案1」与「就按这个」长补充说明
  for (const text of [
    "按方案1，补充说明：请保留外置盘的历史记录不要在启动时直接抹盘，同时补齐权限异常和悬空符号链接的回归单测",
    "就按这个，补充说明：请保持现有接口字段完全向后兼容，不要改旧客户端仍在读取的字段，并验证回归测试全绿",
  ]) {
    const decision = await routeGroupMessage({
      group: { ...SAMPLE_GROUP, members },
      availableMembers: members,
      memberNamesByBotId: nameMap,
      content: text,
      recentMessages: [],
      pendingAsks: [pendingAsks[0]!],
    });
    assert.equal(decision.matchedAskSeq, 10);
  }

  const longQuestionReply = await routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: nameMap,
    content: "按方案 1，补充说明：但是这个地方如果出现并发写盘会不会产生脏数据？我们需要先确认锁边界再往下做吧",
    recentMessages: [],
    pendingAsks: [pendingAsks[0]!],
  });
  assert.equal(longQuestionReply.matchedAskSeq, undefined);
});

test("轻量路由仅采信传入的五条近期根序号，不增加请求", async () => {
  for (const root of [11, "11", 15, 16, 0, 11.1, 999]) {
    let calls = 0;
    let request = "";
    const result = await routeGroupMessage({
      group: SAMPLE_GROUP, availableMembers: SAMPLE_GROUP.members,
      content: "上一步的修改再核对下", recentMessages: [],
      recentTasks: [11, 12, 13, 14, 15, 16].map(rootSeq => ({ rootSeq, title: "候选" + rootSeq,
        status: rootSeq === 15 ? "attention" : "running", attentionReason: rootSeq === 15 ? "error_interrupted" : undefined,
        updatedAt: SAMPLE_GROUP.updatedAt })),
      providers: { list: () => [], get: id => ({ id, type: "openai-compatible", enabled: true,
        baseUrl: "http://127.0.0.1:9999/v1", apiKey: "sk-test" } as never) },
      fetchImpl: async (_, init) => {
        calls++;
        request = String(init?.body);
        const delta = JSON.stringify({ claims: [{ botId: "dev-1", note: "我会核对" }], continueTaskRootSeq: root });
        return Response.json({ choices: [{ message: { content: delta } }] });
      },
    });
    assert.equal(calls, 1);
    assert.match(request, /候选11/);
    assert.match(request, /候选15/);
    assert.match(request, /error_interrupted/);
    assert.doesNotMatch(request, /候选16/);
    assert.equal(result.continueTaskRootSeq, root === 11 || root === 15 ? root : undefined);
  }
});

test("extractMentionedMembers 支持中文紧贴免空格 @handle/@全称昵称、标点后 @，且不误伤邮箱与 @@all", () => {
  const members: BotGroupConfig["members"] = [
    { botId: "ui-1", isLead: false, handle: "ui", focus: "UI 视觉与设计系统" },
    { botId: "ui-2", isLead: false, handle: "ux", focus: "UX 交互体验" },
    { botId: "be-1", isLead: false, handle: "senior-backend-engineer", focus: "后端开发" },
    { botId: "fe-1", isLead: false, handle: "rd-dev-claude", focus: "前端开发" },
  ];
  const names = new Map([
    ["ui-1", "UI 视觉与设计系统专家"],
    ["ui-2", "UI 交互体验专家"],
    ["be-1", "资深后端开发工程师 · Backend"],
    ["fe-1", "资深前端研发工程师 · Frontend"],
  ]);

  // 1. 中文紧贴 @handle 与含空格/中点的完整昵称
  assert.deepEqual(extractMentionedMembers("帮我看看@ui", members, undefined, names).botIds, ["ui-1"]);
  assert.deepEqual(extractMentionedMembers("太奇怪了@rd-dev-claude", members, undefined, names).botIds, ["fe-1"]);
  assert.deepEqual(
    extractMentionedMembers("这地打断按钮也太奇怪了@UI 视觉与设计系统专家 介入。", members, undefined, names).botIds,
    ["ui-1"],
  );
  assert.deepEqual(
    extractMentionedMembers("看看@资深后端开发工程师 · Backend 怎么说", members, undefined, names).botIds,
    ["be-1"],
  );
  assert.deepEqual(extractMentionedMembers("你好！@ux，帮看下", members, undefined, names).botIds, ["ui-2"]);

  // 2. 邮箱地址与 @@all 严格不误触
  assert.deepEqual(
    extractMentionedMembers("联系foo@bar.com、user.name@gmail.com、a.b+1@foo.io以及@@all和@@ui", members, undefined, names).botIds,
    [],
  );
  assert.deepEqual(
    extractMentionedMembers("发给ui@example.com就行", members, undefined, names).botIds,
    [],
  );

  // 3. 紧贴中文的 @handle 也能在 ask_user 拍板识别前被正确剥离
  const askRes = routeGroupMessage({
    group: { ...SAMPLE_GROUP, members },
    availableMembers: members,
    memberNamesByBotId: names,
    content: "同意@ui",
    recentMessages: [],
    pendingAsks: [
      {
        seq: 42,
        messageId: "m42",
        botId: "ui-1",
        senderName: "UI 视觉与设计系统专家",
        question: "请确认是否修改？",
        options: ["同意", "拒绝"],
      },
    ],
  });
  return askRes.then((r) => {
    assert.equal(r.matchedAskSeq, 42);
    assert.deepEqual(r.targetBotIds, ["ui-1"]);
  });
});
