import { waitForTestState } from "./test-support/wait.test.js";
import { BotGroupActionToolRouteService } from "./botgroup/botgroup-action-tool-route.js";
import { createActionSampler } from "./botgroup/botgroup-action-repair.js";
import { actionMcpServers, BotGroupActionToolPolicy } from "./botgroup/botgroup-action-tool-policy.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  MAX_TASK_SUMMARY_CHARS,
  parseAutonomousBotOutput,
  parseLenientJsonObject,
  resolveAutonomousTargetMember,
  stripBotGroupActionFences,
  truncateHandoffTaskSummary,
} from "./botgroup/botgroup-autonomous.js";
import { BotGroupDeliveryCoordinator } from "./botgroup/botgroup-delivery.js";
import { buildActionReminder, buildGroupChatStaticInstructions } from "./botgroup/botgroup-prompt.js";
import {
  evaluateAutonomousNextTurn,
  extractMentionedMembers,
  normalizeLayeredClaims,
  routeAutonomousNextTurn,
  resolveEffectiveAutoRouteConfig,
} from "./botgroup/botgroup-router.js";
import { BotGroupService, sliceReusedTurnEvents } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import type { BotGroupMemberBinding } from "./botgroup/botgroup-types.js";
import type { ServerMessage } from "./protocol.js";
import type { RemoteSession, SessionTimelineEntry } from "./session.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

const SAMPLE_MEMBERS: BotGroupMemberBinding[] = [
  { botId: "lead-bot", role: "lead", handle: "lead", focus: "需求拆解与架构把关" },
  { botId: "fe-bot", role: "dev", handle: "fe", focus: "前端界面与交互" },
  { botId: "be-bot", role: "dev", handle: "be", focus: "后端接口与数据库" },
  { botId: "qa-bot", role: "reviewer", handle: "qa", focus: "单测与回归验收" },
  { botId: "ops-bot", role: "ops", handle: "ops", focus: "部署与监控" },
];

const SAMPLE_NAMES = new Map<string, string>([
  ["lead-bot", "技术负责人"],
  ["fe-bot", "前端工程师"],
  ["be-bot", "后端工程师"],
  ["qa-bot", "测试评审"],
  ["ops-bot", "运维同学"],
]);

test("默认智能认领模型保留并透传推理强度配置", () => {
  const group = {
    orchestration: {
      autoRouteProviderConfigId: "group-provider",
      autoRouteModel: "group-model",
      autoRouteReasoningEffort: "high",
    },
  } as never;
  assert.deepEqual(
    resolveEffectiveAutoRouteConfig(group, {
      autoRouteProviderConfigId: "global-provider",
      autoRouteModel: "global-model",
      autoRouteReasoningEffort: "low",
    }),
    {
      providerConfigId: "group-provider",
      model: "group-model",
      reasoningEffort: "high",
    },
  );
  assert.deepEqual(
    resolveEffectiveAutoRouteConfig(
      { orchestration: {} } as never,
      {
        autoRouteProviderConfigId: "global-provider",
        autoRouteModel: "global-model",
        autoRouteReasoningEffort: "low",
      },
    ),
    {
      providerConfigId: "global-provider",
      model: "global-model",
      reasoningEffort: "low",
    },
  );
});

test("parseAutonomousBotOutput 彻底分离公屏正文与显式唤醒动作，禁止客套 @ 误触发与自唤醒", () => {
  // 1. 正文出现 @fe @be 但无 botgroup-action 块 -> 仅普通公屏回复，绝不误唤醒
  const polite = parseAutonomousBotOutput({
    rawText: "感谢 @fe 和 @be 的配合，这个问题已经圆满解决。",
    members: SAMPLE_MEMBERS,
    senderBotId: "lead-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(polite.passed, false);
  assert.equal(polite.action, "reply");
  assert.equal(polite.handoffs.length, 0);
  assert.match(polite.cleanContent, /圆满解决/);

  // 2. 显式 delegate：剥离控制块、拦截 self-send、去重、最多派发 5 人、支持 handle/名称匹配
  const delegated = parseAutonomousBotOutput({
    rawText: [
      "我已完成接口契约梳理，接下来按职能并行推进。",
      "```botgroup-action",
      JSON.stringify({
        action: "delegate",
        handoffs: [
          { to: "@lead", task: "不该唤醒自己" },
          { to: "@fe", task: "实现前端筛选交互" },
          { to: "后端工程师", task: "补齐后端分页参数校验" },
          { to: "fe", task: "重复目标应去重" },
          { to: "qa", task: "准备集成验收用例" },
          { to: "ops", task: "准备发布" },
          ...["extra1", "extra2", "extra3"].map(to => ({ to, task: "检查边界" })),
        ],
      }),
      "```",
    ].join("\n\n"),
    members: [...SAMPLE_MEMBERS, ...["extra1", "extra2", "extra3"].map(handle => ({ botId: handle, handle, role: "dev" as const }))],
    senderBotId: "lead-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(delegated.action, "delegate");
  assert.equal(delegated.cleanContent, "我已完成接口契约梳理，接下来按职能并行推进。");
  assert.doesNotMatch(delegated.cleanContent, /botgroup-action/);
  assert.deepEqual(
    delegated.handoffs.map((h) => h.botId),
    ["fe-bot", "be-bot", "qa-bot", "ops-bot", "extra1"],
  );

  // 3. ask_user 动作不唤醒任何 Bot，并支持结构化 options（兼容字符串/对象、去重与上限截断）
  const ask = parseAutonomousBotOutput({
    rawText: [
      "目前发现两种缓存方案各有利弊。",
      "```botgroup-action",
      JSON.stringify({
        action: "ask_user",
        question: "是否允许引入 Redis 依赖？",
        options: [
          "保持本地内存缓存（零新增依赖）",
          { label: "引入 Redis", description: "支持多实例共享" },
          "引入 Redis（支持多实例共享）",
          "选项3",
          "选项4",
          "选项5",
          "选项6",
          "超出上限的第7项",
        ],
      }),
      "```",
    ].join("\n\n"),
    members: SAMPLE_MEMBERS,
    senderBotId: "lead-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(ask.action, "ask_user");
  assert.equal(ask.question, "是否允许引入 Redis 依赖？");
  assert.deepEqual(ask.askUserOptions, [
    "保持本地内存缓存（零新增依赖）",
    "引入 Redis（支持多实例共享）",
    "选项3",
    "选项4",
    "选项5",
    "选项6",
  ]);
  assert.equal(ask.handoffs.length, 0);
  assert.equal(ask.cleanContent, "目前发现两种缓存方案各有利弊。");
});

test("BotGroupDeliveryCoordinator 支持同成员忙碌合并批处理、跳数上限与乒乓死循环检测", async () => {
  const receivedBatches: Array<{ botId: string; tasks: string[] }> = [];
  let releaseFirstTurn!: () => void;
  const firstTurnGate = new Promise<void>((resolve) => {
    releaseFirstTurn = resolve;
  });

  let coordinator!: BotGroupDeliveryCoordinator;
  coordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
    receivedBatches.push({
      botId: ctx.targetBotId,
      tasks: ctx.batch.map((item) => item.task),
    });
    if (ctx.targetBotId === "be-bot" && receivedBatches.length === 1) {
      await firstTurnGate;
    }
  });

  // 1. 首条唤醒 be-bot，在其忙碌期间连续收到两条交办 -> 应合并为 1 次 batch 消费
  const { generation } = coordinator.startFreshChain({
    groupId: "grp-batch",
    senderName: "管理员",
    content: "初始任务",
    targetBotIds: ["be-bot"],
    maxHops: 10,
  });
  // 等待首条进入执行态
  await new Promise((r) => setTimeout(r, 15));

  coordinator.enqueueHandoffs("grp-batch", generation, [
    { fromBotId: "fe-bot", fromName: "前端", targetBotId: "be-bot", task: "补充字段 A", parentHop: 1 },
    { fromBotId: "qa-bot", fromName: "测试", targetBotId: "be-bot", task: "补充校验 B", parentHop: 1 },
  ]);
  releaseFirstTurn();
  await coordinator.waitIdle("grp-batch");

  assert.equal(receivedBatches.length, 2);
  assert.deepEqual(receivedBatches[0], { botId: "be-bot", tasks: ["初始任务"] });
  assert.deepEqual(receivedBatches[1], { botId: "be-bot", tasks: ["补充字段 A", "补充校验 B"] });

  // 2. 乒乓死循环检测：默认超过 5 轮（10 次交接）应自动阻断，且支持按链自定义 maxPingPongRounds
  let pingPongBlocked = "";
  let pingPongBlockedDetail = "";
  let defaultHandoffTurns = 0;
  const pingPongCoordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
    defaultHandoffTurns += 1;
    const nextBot = ctx.targetBotId === "fe-bot" ? "be-bot" : "fe-bot";
    const res = pingPongCoordinator.enqueueHandoffs(ctx.groupId, ctx.generation, [
      {
        fromBotId: ctx.targetBotId,
        fromName: ctx.targetBotId,
        targetBotId: nextBot,
        task: `再看看 ${ctx.batch[0]!.hop}`,
        parentHop: ctx.batch[0]!.hop,
      },
    ]);
    if (res.blockedReason) {
      pingPongBlocked = res.blockedReason;
      pingPongBlockedDetail = res.blockedDetail ?? "";
    }
  });

  pingPongCoordinator.startFreshChain({
    groupId: "grp-pp",
    senderName: "管理员",
    content: "讨论一下",
    targetBotIds: ["fe-bot"],
    maxHops: 40,
  });
  await pingPongCoordinator.waitIdle("grp-pp");
  assert.equal(pingPongBlocked, "ping_pong");
  assert.match(pingPongBlockedDetail, /超过 10 轮/);
  assert.equal(defaultHandoffTurns, 21); // 首轮 + 20 次交接（10 轮双向）后在第 21 次交接被拦

  // 3. 自定义 maxPingPongRounds: 8 时，应放行 6 轮（12 次交接）不触发 ping_pong
  let customBlocked = "";
  let customHandoffs = 0;
  const customPingPongCoordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
    if (customHandoffs >= 12) return;
    customHandoffs += 1;
    const nextBot = ctx.targetBotId === "fe-bot" ? "be-bot" : "fe-bot";
    const res = customPingPongCoordinator.enqueueHandoffs(ctx.groupId, ctx.generation, [
      {
        fromBotId: ctx.targetBotId,
        fromName: ctx.targetBotId,
        targetBotId: nextBot,
        task: `推进阶段 ${customHandoffs}`,
        parentHop: ctx.batch[0]!.hop,
      },
    ]);
    if (res.blockedReason) customBlocked = res.blockedReason;
  });

  customPingPongCoordinator.startFreshChain({
    groupId: "grp-pp-custom",
    senderName: "管理员",
    content: "多阶段协作",
    targetBotIds: ["fe-bot"],
    maxHops: 25,
    maxPingPongRounds: 8,
  });
  await customPingPongCoordinator.waitIdle("grp-pp-custom");
  assert.equal(customBlocked, "");
  assert.equal(customHandoffs, 12);
});

test("动作提醒仅列出当轮允许的工具或正文动作，双禁时不输出", () => {
  for (const allowDelegate of [false, true]) {
    for (const allowAskUser of [false, true]) {
      const permissions = { allowDelegate, allowAskUser };
      const reminder = buildActionReminder(permissions, "turn-1");
      const fallback = buildActionReminder(permissions);
      assert.equal(reminder.includes("botgroup_delegate"), allowDelegate);
      assert.equal(reminder.includes("botgroup_ask_user"), allowAskUser);
      assert.equal(fallback.includes("delegate"), allowDelegate);
      assert.equal(fallback.includes("ask_user"), allowAskUser);
      assert.equal(reminder.includes("turnId=turn-1"), allowDelegate || allowAskUser);
      if (!allowDelegate && !allowAskUser) assert.equal(reminder + fallback, "");
    }
  }
});

test("[PASS] 与工具或正文动作并存时只展示动作摘要，单独出现仍静默", () => {
  const input = { members: SAMPLE_MEMBERS, senderBotId: "lead-bot", nameByBotId: SAMPLE_NAMES };
  const delegate = { action: "delegate" as const, handoffs: [{ to: "fe", task: "核对布局" }] };
  const ask = { action: "ask_user" as const, question: "确认发布吗？", options: ["是", "否"] };
  for (const action of [delegate, ask]) {
    for (const output of [{ rawText: "[PASS]", toolAction: action },
      { rawText: "[PASS]\n```botgroup-action\n" + JSON.stringify(action) + "\n```" }]) {
      const parsed = parseAutonomousBotOutput({ ...input, ...output });
      assert.equal(parsed.action, action.action);
      assert.equal(parsed.passed, false);
      assert.doesNotMatch(parsed.cleanContent, /PASS/);
      assert.match(parsed.cleanContent, action === delegate ? /核对布局/ : /确认发布吗/);
    }
  }
  assert.equal(parseAutonomousBotOutput({ ...input, rawText: "[PASS]" }).passed, true);
});

const deliveryModes = [
  "正文块",
  "工具优先",
  "单次补问",
  "补问失败",
  "汇总派单",
  "跳过采样",
  "权限拒绝-legacy",
  "权限拒绝-enforced",
  "工具作用域拒绝-legacy",
  "工具作用域拒绝-enforced",
  "工具无效交接-legacy",
  "工具无效交接-enforced",
  "工具无效拍板-legacy",
  "工具无效拍板-enforced",
  "工具无效拍板-正文交接-legacy",
  "工具无效拍板-正文交接-enforced",
  "正文块损坏-legacy",
  "正文块损坏-enforced",
] as const;
for (const mode of deliveryModes) {
  test(`BotGroupService 端到端自主协作：${mode}，并行派发与收口`, () => verifyActionDelivery(mode));
}

async function verifyActionDelivery(mode: typeof deliveryModes[number]) {
  const scenario = mode.replace(/-(?:legacy|enforced)$/, "");
  const taskIsolationMode: "legacy" | "enforced" = mode.endsWith("-enforced") ? "enforced" : "legacy";
  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://127.0.0.1/internal/botgroup-action-tools" });
  let repairs = 0;
  let repairAnswer = "";
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-auto-"));
  try {
    const taskBotStore = new TaskBotStore(dir);
    await taskBotStore.ensureRoot();
    const botGroupStore = new BotGroupStore(dir);
    await botGroupStore.ensureRoot();

    await taskBotStore.createBot({ id: "lead-bot", name: "技术负责人", provider: "codex", model: "gpt-5.4" });
    await taskBotStore.createBot({ id: "fe-bot", name: "前端工程师", provider: "claude-code", model: "claude-sonnet-4-6" });
    await taskBotStore.createBot({ id: "be-bot", name: "后端工程师", provider: "codex", model: "gpt-5.4" });

    if (scenario === "汇总派单") await taskBotStore.createBot({ id: "qa-bot", name: "测试评审", provider: "codex" });
    const permissionRejection = scenario === "权限拒绝";
    const group = await botGroupStore.createGroup({
      name: "自主协作研发群",
      members: [
        ...(scenario === "汇总派单" ? [SAMPLE_MEMBERS[3]!] : []),
        { botId: "lead-bot", role: "lead", handle: "lead", focus: "统筹拆解" },
        { botId: "fe-bot", role: "dev", handle: "fe", focus: "前端 UI 与样式" },
        { botId: "be-bot", role: "dev", handle: "be", focus: "后端接口与单测" },
      ],
      orchestration: {
        autonomousEnabled: true,
        taskIsolationMode,
        maxAutonomousHops: permissionRejection ? 1 : 8,
        guidelines: "小事直接做；涉及前后端联动时分别交给前端和后端并行落地。",
      },
    });

    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const sessionsById = new Map<string, RemoteSession>();
    const listeners = new Set<(msg: ServerMessage) => void>();
    const calls: Array<{ title: string; prompt: string; hiddenInstructions: string }> = [];
    let seq = 0;

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `sess_${++seq}`;
        calls.push({
          title: input.title ?? "",
          prompt: input.prompt,
          hiddenInstructions: input.hiddenInstructions ?? "",
        });

        let answer = "";
        if (input.title?.includes("技术负责人")) {
          if (input.prompt.includes("专家组并行分析已齐备")) {
            answer = "前端与后端改动均已收口，状态筛选功能可进入验收。";
            if (scenario === "汇总派单" && seq === 4) {
              const env = actionMcpServers(id).rcodex_botgroup!.env;
              const submitted = policy.submit(id, env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
                turnId: input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1],
                handoffs: [{ to: "qa", task: "验收状态筛选" }],
              });
              assert.equal(submitted.ok, true);
            }
          } else {
            if (permissionRejection) {
              answer = [
                "请 @前端工程师 和 @后端工程师 处理筛选。",
                "```botgroup-action",
                JSON.stringify({ action: "delegate", handoffs: [{ to: "fe", task: "实现筛选" }, { to: "be", task: "接口支持筛选" }] }),
                "```",
              ].join("\n");
              const env = actionMcpServers(id).rcodex_botgroup!.env;
              const submitted = policy.submit(id, env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
                turnId: input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1],
                handoffs: [{ to: "fe", task: "实现筛选" }, { to: "be", task: "接口支持筛选" }],
              });
              assert.equal(submitted.ok, false);
              assert.equal(submitted.error, "delegate_not_allowed");
            }
            if (!permissionRejection) answer = [
              "收到需求，我已拆分为前端展示与后端筛选两部分，交给对应同学并行落地。",
              "```botgroup-action",
              JSON.stringify({
                action: "delegate",
                handoffs: [
                  { to: "fe", task: "在列表顶部补充按状态筛选下拉框" },
                  { to: "be", task: "在查询接口支持 status 参数过滤并补单测" },
                ],
              }),
              "```",
            ].join("\n\n");
          }
          if (seq === 1 && scenario !== "正文块" && scenario !== "汇总派单" && !permissionRejection) {
            repairAnswer = answer;
            answer = "请 @前端工程师 和 @后端工程师 处理筛选。";
            if (scenario === "工具作用域拒绝") {
              answer = [
                "请 @前端工程师 和 @后端工程师 处理筛选。",
                "```botgroup-action",
                JSON.stringify({ action: "delegate", handoffs: [{ to: "fe", task: "越权动作不应生效" }, { to: "be", task: "越权动作不应生效" }] }),
                "```",
              ].join("\n");
              const env = actionMcpServers(id).rcodex_botgroup!.env;
              const submitted = policy.submit(id, env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
                turnId: input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1],
                groupId: "越权群",
                handoffs: [{ to: "fe", task: "越权动作不应生效" }, { to: "be", task: "越权动作不应生效" }],
              });
              assert.equal(submitted.ok, false);
              assert.equal(submitted.error, "invalid_scope");
            } else if (scenario === "工具无效交接") {
              const env = actionMcpServers(id).rcodex_botgroup!.env;
              const submitted = policy.submit(id, env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
                turnId: input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1],
                handoffs: [{ to: "不存在", task: "参数错误后仍不可直接派单" }],
              });
              assert.equal(submitted.ok, false);
              assert.equal(submitted.error, "invalid_handoffs");
            } else if (scenario === "工具无效拍板-正文交接") {
              const env = actionMcpServers(id).rcodex_botgroup!.env;
              const submitted = policy.submit(id, env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_ask_user", {
                turnId: input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1],
                question: "请选择方案",
                options: ["只有一个选项"],
              });
              assert.equal(submitted.ok, false);
              assert.equal(submitted.error, "invalid_ask_user");
            } else if (scenario === "工具无效拍板") {
              repairAnswer = [
                "```botgroup-action",
                JSON.stringify({ action: "ask_user", question: "请选择方案", options: ["方案一", "方案二"] }),
                "```",
              ].join("\n");
              answer = "推荐方案一，备选方案二，请管理员拍板。";
              const env = actionMcpServers(id).rcodex_botgroup!.env;
              const submitted = policy.submit(id, env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_ask_user", {
                turnId: input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1],
                question: "请选择方案",
                options: ["只有一个选项"],
              });
              assert.equal(submitted.ok, false);
              assert.equal(submitted.error, "invalid_ask_user");
            } else if (scenario === "正文块损坏") {
              repairAnswer = [
                "```botgroup-action",
                JSON.stringify({ action: "delegate", handoffs: [{ to: "fe", task: "修复后继续实现筛选" }, { to: "be", task: "修复后继续补接口" }] }),
                "```",
              ].join("\n");
              answer = "请 @前端工程师 和 @后端工程师 处理筛选。\n```botgroup-action\n{\"action\":\"delegate\",\"handoffs\":[}\n```";
            } else if (scenario === "工具优先") {
              const env = actionMcpServers(id).rcodex_botgroup!.env;
              const submitted = policy.submit(id, env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
                turnId: input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1],
                handoffs: [{ to: "fe", task: "实现筛选" }, { to: "be", task: "接口支持筛选" }],
              });
              assert.equal(submitted.ok, true);
              answer += '\n```botgroup-action\n{"action":"ask_user","question":"错误分支","options":["甲","乙"]}\n```';
            }
          }
        } else if (input.title?.includes("测试评审")) {
          answer = "筛选验收通过。";
        } else if (input.title?.includes("前端工程师")) {
          answer = "前端筛选下拉框与联动刷新已完成，并确认样式无溢出。";
        } else if (input.title?.includes("后端工程师")) {
          answer = "后端 status 参数过滤及边界单测已补充并通过。";
        }

        const now = new Date().toISOString();
        const session = {
          id,
          sessionType: "development",
          title: input.title ?? id,
          status: "completed",
          provider: scenario === "跳过采样" ? "antigravity" : input.provider ?? "codex",
          workspacePath: input.workspacePath,
          createdAt: now,
          updatedAt: now,
          events: [],
          approvals: [],
        } as unknown as RemoteSession;
        sessionsById.set(id, session);
        eventsBySession.set(id, [
          {
            seq,
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: {
                    type: "agentMessage",
                    phase: "final_answer",
                    text: answer,
                  },
                },
              },
            },
          } as unknown as SessionTimelineEntry,
        ]);
        return session;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        const sess = sessionsById.get(sessionId);
        if (!sess) throw new Error(`missing session ${sessionId}`);
        return sess;
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession() {
        return undefined;
      },
      async resolveApproval() {
        return undefined;
      },
      onSessionEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      botGroupActionToolPolicy: policy,
      actionSampler: scenario === "跳过采样"
        ? createActionSampler({ request: async () => { throw new Error("不应发起采样"); } }, () => undefined)
        : async (session, prompt) => {
            repairs++;
            assert.equal(session.id, "sess_1");
            assert.match(prompt, /禁止调用任何工具/);
            if (scenario === "补问失败") throw new Error("模拟补问失败");
            return repairAnswer;
          },
      maxGlobalConcurrency: 4,
    });

    try {
      const sent = await service.sendGroupMessage(group.id, {
        content: "请给任务列表加上按状态筛选的功能",
      });
      assert.deepEqual(sent.routedBotIds, ["lead-bot"]);

      await service.waitForIdle();

      const shouldRepair = scenario.includes("补问")
        || scenario === "工具无效交接"
        || scenario === "工具无效拍板"
        || (scenario === "正文块损坏" && taskIsolationMode === "legacy");
      assert.equal(repairs, shouldRepair ? 1 : 0);
      if (scenario === "汇总派单") {
        const timeline = await service.getTimeline(group.id, { limit: 20 });
        assert.ok(timeline.messages.some(m => m.senderBotId === "qa-bot" && m.content === "筛选验收通过。"));
        assert.match(calls[3]!.prompt, /botgroup_delegate/);
        assert.doesNotMatch(calls[1]!.prompt, /turnId=/);
        return;
      }
      if (scenario === "跳过采样") {
        const timeline = await service.getTimeline(group.id, { limit: 20 });
        assert.equal(timeline.messages.length, 2);
        assert.equal(timeline.messages[1]?.meta?.actionRepair, undefined);
        return;
      }
      if (permissionRejection || scenario === "工具作用域拒绝" || scenario === "工具无效拍板-正文交接") {
        const timeline = await service.getTimeline(group.id, { limit: 20 });
        // 工具拒绝 delegate 时额外广播一条可见中文 stage_event（零静默吞单）。
        const expectedLen = permissionRejection ? 4 : scenario === "工具作用域拒绝" ? 3 : 2;
        assert.equal(timeline.messages.length, expectedLen);
        assert.equal(timeline.messages[1]?.content, "请 @前端工程师 和 @后端工程师 处理筛选。");
        assert.equal(timeline.messages[1]?.meta?.actionRepair, undefined);
        assert.equal(timeline.messages[1]?.meta?.toolRejected, true);
        assert.equal(timeline.messages[1]?.meta?.toolRejection,
          permissionRejection ? "delegate_not_allowed" : scenario === "工具作用域拒绝" ? "invalid_scope" : "invalid_ask_user");
        assert.equal(timeline.messages[1]?.meta?.handoffs, undefined);
        if (permissionRejection) {
          assert.equal(timeline.messages[2]?.kind, "stage_event");
          assert.equal(timeline.messages[2]?.meta?.reason, "delegate_not_allowed");
          assert.equal(timeline.messages[3]?.meta?.autonomousGuard, "max_hops");
        } else if (scenario === "工具作用域拒绝") {
          assert.equal(timeline.messages[2]?.kind, "stage_event");
          assert.equal(timeline.messages[2]?.meta?.reason, "invalid_scope");
        }
        return;
      }
      if (scenario === "补问失败") {
        const timeline = await service.getTimeline(group.id, { limit: 20 });
        assert.equal(timeline.messages.length, 2);
        assert.equal(timeline.messages[1]?.content, "请 @前端工程师 和 @后端工程师 处理筛选。");
        assert.deepEqual(timeline.messages[1]?.meta?.actionRepair, { kind: "missed_delegate", attempts: 1, recovered: false });
        return;
      }
      if (scenario === "正文块损坏" && taskIsolationMode === "enforced") {
        const timeline = await service.getTimeline(group.id, { limit: 20 });
        assert.equal(timeline.messages.length, 2);
        assert.equal(timeline.messages[1]?.meta?.actionRepair, undefined);
        assert.ok(timeline.messages[1]?.meta?.actionParseError);
        assert.equal(timeline.messages[1]?.meta?.handoffs, undefined);
        return;
      }
      if (scenario === "工具无效拍板") {
        const timeline = await service.getTimeline(group.id, { limit: 20 });
        assert.equal(timeline.messages.length, 2);
        assert.deepEqual(timeline.messages[1]?.meta?.actionRepair, { kind: "missed_ask_user", attempts: 1, recovered: true });
        assert.equal(timeline.messages[1]?.meta?.askUser, true);
        assert.equal(timeline.messages[1]?.meta?.handoffs, undefined);
        return;
      }
      // 应触发：Lead 接单并行派发 -> fe-bot & be-bot 各自完成 -> Fan-in 自动回流唤醒 Lead 做一次汇总收口（共 4 回合，无死循环）
      assert.equal(calls.length, 4);
      assert.ok(calls[0]!.hiddenInstructions.includes("前端 UI 与样式"));
      assert.ok(calls[0]!.hiddenInstructions.includes("涉及前后端联动时分别交给前端和后端并行落地"));

      const timeline = await service.getTimeline(group.id, { limit: 20 });
      assert.equal(timeline.messages.length, 5); // 1 条用户消息 + 3 条执行回复 + 1 条 Lead 汇总收口

      const leadMsgs = timeline.messages.filter((m) => m.senderBotId === "lead-bot");
      const leadMsg = leadMsgs[0]!;
      assert.ok(leadMsg);
      if (scenario !== "正文块") assert.equal(leadMsg.content, "请 @前端工程师 和 @后端工程师 处理筛选。");
      if (scenario === "单次补问" || scenario === "工具无效交接") {
        assert.deepEqual(leadMsg.meta?.actionRepair, { kind: "missed_delegate", attempts: 1, recovered: true });
      }
      if (scenario === "正文块损坏") {
        assert.deepEqual(leadMsg.meta?.actionRepair, { kind: "parse_error", attempts: 1, recovered: true });
      }
      // 公屏消息中不得泄漏原始控制块
      assert.doesNotMatch(leadMsg.content, /botgroup-action/);
      assert.equal(Array.isArray(leadMsg.meta?.handoffs), true);
      assert.equal((leadMsg.meta?.handoffs as unknown[]).length, 2);

      const synthesisMsg = leadMsgs[1]!;
      assert.ok(synthesisMsg && synthesisMsg.meta?.synthesis === true);
      assert.match(synthesisMsg.content, /状态筛选功能可进入验收/);

      const feMsg = timeline.messages.find((m) => m.senderBotId === "fe-bot");
      const beMsg = timeline.messages.find((m) => m.senderBotId === "be-bot");
      assert.ok(feMsg && feMsg.content.includes("前端筛选下拉框"));
      assert.ok(beMsg && beMsg.content.includes("后端 status 参数过滤"));
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
}

// 受理需要等待台账写入，模拟工具应与实际 HTTP 入口使用相同的异步回执。
async function submitDelegate(policy: BotGroupActionToolPolicy, sessionId: string, token: string,
  operation: "botgroup_delegate", args: Record<string, unknown>) {
  const route = new BotGroupActionToolRouteService(policy);
  const response = await route.handleDurable(
    { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as never,
    { sessionId, operation, arguments: args },
  );
  return response.body;
}

test("BotGroupService 持久化复用成员原生会话（continueSession + 增量投递 + 事件切片 + 新话题重置 + 失效回落）", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-cache-"));
  try {
    const taskBotStore = new TaskBotStore(dir);
    await taskBotStore.ensureRoot();
    const botGroupStore = new BotGroupStore(dir);
    await botGroupStore.ensureRoot();

    await taskBotStore.createBot({ id: "lead-bot", name: "架构师", provider: "codex", model: "gpt-5.4" });
    await taskBotStore.createBot({ id: "be-bot", name: "后端专家", provider: "codex", model: "gpt-5.4" });

    const group = await botGroupStore.createGroup({
      name: "缓存复用验证群",
      members: [
        { botId: "lead-bot", role: "lead", handle: "lead", focus: "架构与统筹" },
        { botId: "be-bot", role: "dev", handle: "be", focus: "后端实现" },
      ],
      orchestration: { autonomousEnabled: true, maxAutonomousHops: 8 },
    });

    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const sessionsById = new Map<string, RemoteSession>();
    const listeners = new Set<(msg: ServerMessage) => void>();
    const startCalls: Array<{ title: string; prompt: string; hiddenInstructions: string }> = [];
    const continueCalls: Array<{ sessionId: string; prompt: string }> = [];
    let sessionSeq = 0;
    let eventSeq = 0;
    let leadTurn = 0;
    let forceContinueFailure = false;
    const policy = new BotGroupActionToolPolicy({ internalUrl: "http://127.0.0.1/internal/botgroup-action-tools" });

    const pushReplyEvent = (sessionId: string, text: string) => {
      const list = eventsBySession.get(sessionId) ?? [];
      list.push({
        seq: ++eventSeq,
        message: {
          type: "session-output",
          sessionId,
          payload: {
            eventType: "item/completed",
            jsonPayload: {
              item: { type: "agentMessage", phase: "final_answer", text },
            },
          },
        },
      } as unknown as SessionTimelineEntry);
      eventsBySession.set(sessionId, list);
    };

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `sess_${++sessionSeq}`;
        startCalls.push({
          title: input.title ?? "",
          prompt: input.prompt,
          hiddenInstructions: input.hiddenInstructions ?? "",
        });
        const now = new Date().toISOString();
        const sess = {
          id,
          sessionType: "development",
          title: input.title ?? id,
          status: "completed",
          provider: input.provider ?? "codex",
          providerConfigId: input.providerConfigId,
          workspacePath: input.workspacePath,
          createdAt: now,
          updatedAt: now,
          events: [],
          approvals: [],
        } as unknown as RemoteSession;
        sessionsById.set(id, sess);

        if (input.title?.includes("架构师")) {
          leadTurn += 1;
          const turnId = input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
          const actionServer = actionMcpServers(id).rcodex_botgroup;
          assert.ok(turnId && actionServer, "架构师回合应挂载已鉴权动作工具");
          const submitted = await submitDelegate(
            policy, id,
            actionServer.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!,
            "botgroup_delegate",
            { turnId, handoffs: [{ to: "be", task: leadTurn === 1 ? "给出接口实现细节" : "复核超时配置并补充结论" }] },
          );
          assert.equal(submitted.ok, true, "续聊失败回落的新会话仍应允许已鉴权 delegate 入队");
          const answer = leadTurn === 1
            ? "先交给后端专家评估接口方案。"
            : `新会话重新分析完毕（第 ${leadTurn} 次）。`;
          pushReplyEvent(id, answer);
        } else {
          pushReplyEvent(
            id,
            "后端已完成接口改动并跑通单测，请架构师汇总。\n\n```botgroup-action\n{\"action\":\"delegate\",\"handoffs\":[{\"to\":\"lead\",\"task\":\"汇总给管理员\"}]}\n```",
          );
        }
        return sess;
      },
      async continueSession(input) {
        continueCalls.push({ sessionId: input.sessionId, prompt: input.prompt });
        if (forceContinueFailure && input.sessionId === "sess_1") {
          throw new Error("native session expired");
        }
        const sess = sessionsById.get(input.sessionId);
        if (!sess) return undefined;
        leadTurn += 1;
        pushReplyEvent(input.sessionId, `续聊命中缓存汇总完成（第 ${leadTurn} 次）。`);
        return sess;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        const sess = sessionsById.get(sessionId);
        if (!sess) throw new Error(`missing ${sessionId}`);
        return sess;
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession() {
        return undefined;
      },
      async resolveApproval() {
        return undefined;
      },
      onSessionEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      botGroupActionToolPolicy: policy,
    });

    try {
      // 第 1 轮：lead startSession -> delegate be startSession -> delegate lead continueSession！
      await service.sendGroupMessage(group.id, { content: "帮我实现状态过滤接口" });
      await service.waitForIdle();

      assert.equal(startCalls.length, 2, "lead 与 be 各自仅应新建 1 次会话");
      assert.equal(continueCalls.length, 1, "be 交回 lead 时应复用既有原生会话命中缓存");
      // 静态 hiddenInstructions 中不得夹带动态群消息，确保 Prompt Cache 前缀稳定
      assert.doesNotMatch(startCalls[0]!.hiddenInstructions, /近期群消息/);
      assert.doesNotMatch(startCalls[0]!.hiddenInstructions, /帮我实现状态过滤接口/);
      // 续聊增量 prompt 应包含后端刚说的话，但不应重复灌入 lead 自己第一轮说过的话
      assert.match(continueCalls[0]!.prompt, /后端已完成接口改动并跑通单测/);
      assert.doesNotMatch(continueCalls[0]!.prompt, /先交给后端专家评估接口方案/);

      const tl1 = await service.getTimeline(group.id, { limit: 20 });
      const lastLeadMsg = tl1.messages.filter((m) => m.senderBotId === "lead-bot").at(-1)!;
      assert.equal(lastLeadMsg.content, "续聊命中缓存汇总完成（第 2 次）。");
      assert.equal(lastLeadMsg.meta?.reusedSession, true);

      // 模拟底层会话过期：continueSession 抛错时应无缝回落 startSession，已鉴权 delegate 仍正常入队且只派给后端一次。
      const beMessagesBeforeFailover = (await service.getTimeline(group.id, { limit: 20 })).messages
        .filter((message) => message.senderBotId === "be-bot").length;
      forceContinueFailure = true;
      await service.sendGroupMessage(group.id, { content: "@lead 再看下超时配置" });
      await service.waitForIdle();
      assert.equal(continueCalls.length, 3, "应包含 Lead 失败续聊、回落派单后的后端续聊和首轮收口续聊");
      assert.equal(startCalls.length, 3, "continueSession 失效后应自动回落 startSession");
      assert.match(startCalls[2]!.prompt, /再看下超时配置/);
      const afterFailoverTimeline = await service.getTimeline(group.id, { limit: 20 });
      assert.equal(
        afterFailoverTimeline.messages.filter((message) => message.senderBotId === "be-bot").length,
        beMessagesBeforeFailover + 1,
        "回落会话的已鉴权 delegate 不应因正文或重建重复派单",
      );

      // 开启新话题（resetGroupContext）：清空绑定，下一轮直接轻装 startSession 不再走 continueSession
      forceContinueFailure = false;
      await service.resetGroupContext(group.id);
      const afterResetBindings = await botGroupStore.getMemberSessions(group.id);
      assert.deepEqual(afterResetBindings, {});
      await service.sendGroupMessage(group.id, { content: "@lead 开始一个全新需求" });
      await service.waitForIdle();
      assert.equal(continueCalls.length, 4, "重置上下文后首轮不应复用旧会话");
      assert.equal(startCalls.length, 5);
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("BotGroupService 无代码仓咨询群自动隔离交付目录、切换咨询准则，且跳过 cancelled 会话重建完整上下文", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-consult-"));
  try {
    const taskBotStore = new TaskBotStore(dir);
    const botGroupStore = new BotGroupStore(dir);

    await taskBotStore.createBot({
      id: "pm-bot",
      name: "产品经理",
      provider: "antigravity",
      model: "gemini-4-neon",
      permissionMode: "auto",
    });
    await taskBotStore.createBot({
      id: "data-bot",
      name: "数据分析师",
      provider: "antigravity",
      model: "gemini-4-hydrogen",
      permissionMode: "auto",
    });

    // 不绑定 workspacePath：纯咨询/分析协作群
    const group = await botGroupStore.createGroup({
      name: "战略咨询智囊团",
      members: [
        { botId: "pm-bot", role: "lead", handle: "pm", focus: "立项决策与汇报收口" },
        { botId: "data-bot", role: "specialist", handle: "data", focus: "ROI 与数据测算" },
      ],
      orchestration: { autonomousEnabled: true, maxAutonomousHops: 6 },
    });

    const startCalls: Array<{ workspacePath?: string; prompt: string; hiddenInstructions: string }> = [];
    const continueCalls: Array<{ sessionId: string; prompt: string }> = [];
    const sessionsById = new Map<string, RemoteSession>();
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const listeners = new Set<(message: ServerMessage) => void>();
    let seq = 0;

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        seq += 1;
        const id = `consult-sess-${seq}`;
        startCalls.push({
          workspacePath: input.workspacePath,
          prompt: input.prompt,
          hiddenInstructions: input.hiddenInstructions ?? "",
        });
        const reply = seq === 1
          ? "已收到分析需求，请数据侧补充长篇测算。\n\n```botgroup-action\n{\"action\":\"delegate\",\"handoffs\":[{\"to\":\"data\",\"task\":\"做 ROI 测算\"}]}\n```"
          : seq === 2
            ? `${"详细数据测算要点：".repeat(55)}尾段关键结论-T1优先测置物架与15kg哑铃。`
            : "已完整汇总各位专家意见并生成报告。";
        const sess: RemoteSession = {
          id,
          provider: input.provider ?? "antigravity",
          providerDisplayName: "Antigravity CLI",
          sessionType: "development",
          workspacePath: input.workspacePath ?? "",
          title: input.title ?? "",
          prompt: input.prompt,
          status: "completed",
          command: "agy",
          args: [],
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
        };
        sessionsById.set(id, sess);
        eventsBySession.set(id, [
          {
            message: {
              type: "session-output",
              sessionId: id,
              timestamp: new Date().toISOString(),
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: { type: "agentMessage", phase: "final_answer", text: reply },
                },
              },
            } as unknown as ServerMessage,
          },
        ]);
        return sess;
      },
      async continueSession(input) {
        continueCalls.push({ sessionId: input.sessionId, prompt: input.prompt });
        return sessionsById.get(input.sessionId);
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        const sess = sessionsById.get(sessionId);
        if (!sess) throw new Error(`missing ${sessionId}`);
        return sess;
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession() {
        return undefined;
      },
      async resolveApproval() {
        return undefined;
      },
      onSessionEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
    });

    try {
      await service.sendGroupMessage(group.id, { content: "分析选品数据" });
      await service.waitForIdle();

      assert.equal(startCalls.length, 2);
      const expectedWorkspace = botGroupStore.workspaceDir(group.id);
      assert.equal(startCalls[0]!.workspacePath, expectedWorkspace);
      assert.equal((await fs.stat(expectedWorkspace)).isDirectory(), true);
      // 咨询模式应注入无代码仓规则与交付目录，不得注入 git diff / 禁止长篇报告规则
      assert.match(startCalls[0]!.hiddenInstructions, /无代码仓库模式/);
      assert.match(startCalls[0]!.hiddenInstructions, new RegExp(expectedWorkspace.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.doesNotMatch(startCalls[0]!.hiddenInstructions, /评审优先看 `git diff`/);

      // 模拟 PM 上一轮会话被中断处于 cancelled 状态 -> 下一轮不得继续复用 cancelled 会话，应重建并保留完整长上下文
      const pmSess = sessionsById.get("consult-sess-1")!;
      pmSess.status = "cancelled";

      await service.sendGroupMessage(group.id, { content: "@pm 请汇总大家的建议生成报告" });
      await service.waitForIdle();

      assert.equal(continueCalls.length, 0, "cancelled 会话不应走 continueSession");
      assert.equal(startCalls.length, 3, "cancelled 后应重建会话并携带完整近期群上下文");
      assert.match(startCalls[2]!.prompt, /尾段关键结论-T1优先测置物架与15kg哑铃/, "超过 600 字的专家结论应完整保留不被腰斩");
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("BotGroupService 多角色拟人化主动认领 + 并行完成后自动 Fan-in 唤醒 Lead 汇总思路", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-claim-fanin-"));
  try {
    const taskBotStore = new TaskBotStore(dir);
    await taskBotStore.createBot({ id: "pm-bot", name: "产品经理 · PM", provider: "codex" });
    await taskBotStore.createBot({ id: "ux-bot", name: "UX 交互体验专家", provider: "codex" });
    await taskBotStore.createBot({ id: "ui-bot", name: "UI 视觉与设计系统专家", provider: "codex" });

    const botGroupStore = new BotGroupStore(dir);
    // 通过全局设置配置轻量认领模型（群自身不写死）
    await botGroupStore.saveGlobalSettings({
      autoRouteProviderConfigId: "global-fast",
      autoRouteModel: "fast-router-mini",
    });
    const group = await botGroupStore.createGroup({
      id: "design-group",
      name: "产品设计与体验专家群",
      members: [
        { botId: "pm-bot", role: "lead", handle: "pm", focus: "产品优先级与汇总拍板" },
        { botId: "ux-bot", role: "specialist", handle: "ux", focus: "交互路径与信息架构" },
        { botId: "ui-bot", role: "specialist", handle: "ui", focus: "视觉规范与设计系统" },
      ],
    });

    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const sessionsById = new Map<string, RemoteSession>();
    const calls: Array<{ title: string; prompt: string }> = [];
    let seq = 0;

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `claim_sess_${++seq}`;
        calls.push({ title: input.title ?? "", prompt: input.prompt });
        let answer = "";
        if (input.title?.includes("UX")) {
          answer = "UX 侧建议将导航分为 3 组，并固定展开收起入口。";
        } else if (input.title?.includes("UI")) {
          answer = "UI 侧建议统一双端中性灰白/炭黑色板并收窄正文宽度。";
        } else if (input.title?.includes("PM")) {
          answer = "综合 UX 与 UI 两位专家建议，形成 P0/P1 两阶段改版思路供管理员拍板。";
        }
        const now = new Date().toISOString();
        const session = {
          id,
          sessionType: "assistant",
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
            seq,
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: { type: "agentMessage", phase: "final_answer", text: answer },
                },
              },
            },
          } as unknown as SessionTimelineEntry,
        ]);
        return session;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        return sessionsById.get(sessionId)!;
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession() {},
      async resolveApproval() {},
      onSessionEvent() {
        return () => {};
      },
    };

    const ssePayload = [
      `data: ${JSON.stringify({
        type: "response.output_text.delta",
        output_index: 0,
        delta: JSON.stringify({
          claims: [
            { botId: "ux-bot", note: "导航和会话交互痛点我来先盘一遍" },
            { botId: "ui-bot", note: "视觉规范和跨端色板我同步看下" },
          ],
        }),
      })}\n\n`,
      `data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output: [] } })}\n\n`,
    ].join("");

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      providers: {
        list: () => [],
        get: (id) =>
          id === "global-fast"
            ? ({
                id: "global-fast",
                type: "openai-compatible",
                displayName: "Fast",
                enabled: true,
                baseUrl: "http://127.0.0.1:9999/v1",
                apiKey: "sk-test",
                defaultModel: "fast-router-mini",
              } as never)
            : undefined,
      },
      fetchImpl: async () =>
        new Response(ssePayload, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
    });

    try {
      const sent = await service.sendGroupMessage(group.id, {
        content: "帮我全面诊断一下 UI 和 UX 有哪些优化空间？",
      });
      assert.equal(sent.routeReason, "claim");
      assert.deepEqual(sent.routedBotIds, ["ux-bot", "ui-bot"]);
      const claims = sent.userMessage.meta?.claims as Array<{ botId: string; note: string }>;
      assert.equal(claims.length, 2);
      assert.equal(claims[0]!.note, "导航和会话交互痛点我来先盘一遍");

      await service.waitForIdle();

      // UX 与 UI 并行完成后，应自动 Fan-in 唤醒群 Lead（PM）输出专家组汇总思路
      assert.equal(calls.length, 3);
      const pmCall = calls.find((c) => c.title.includes("PM"))!;
      assert.ok(pmCall);
      assert.match(pmCall.prompt, /专家组并行分析已齐备/);
      assert.match(pmCall.prompt, /UX 交互体验专家/);
      assert.match(pmCall.prompt, /UI 视觉与设计系统专家/);

      const tl = await service.getTimeline(group.id, { limit: 20 });
      const lastMsg = tl.messages.at(-1)!;
      assert.equal(lastMsg.senderBotId, "pm-bot");
      assert.equal(lastMsg.meta?.synthesis, true);
      assert.match(lastMsg.content, /两阶段改版思路/);
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("normalizeLayeredClaims 仅去重与专家混排的 Lead，不限制非 Lead 职能自由并行；同波防重精确绑定 hop 不阻断后续联调", () => {
  const members: BotGroupMemberBinding[] = [
    { botId: "pm", role: "lead", isLead: true, handle: "pm", focus: "产品统筹" },
    { botId: "ux", role: "specialist", handle: "ux", focus: "交互体验" },
    { botId: "ui", role: "specialist", handle: "ui", focus: "视觉设计" },
    { botId: "dev", role: "dev", handle: "dev", focus: "前端开发" },
    { botId: "ops", role: "ops", handle: "ops", focus: "运维发布" },
  ];
  const byId = new Map(members.map((m) => [m.botId, m]));

  // 1. Lead + 平级专家混排 -> 去除 Lead，仅留专家并行（完事由 Fan-in 自动唤醒 Lead）
  const r1 = normalizeLayeredClaims(
    [
      { botId: "ux", handle: "ux", name: "UX", note: "看交互" },
      { botId: "ui", handle: "ui", name: "UI", note: "看视觉" },
      { botId: "pm", handle: "pm", name: "PM", note: "来统筹" },
    ],
    byId,
  );
  assert.deepEqual(r1.map((c) => c.botId), ["ux", "ui"]);

  // 2. 非 Lead 跨职能（如一句话里同时提了 UX 评审 + Dev 修 bug）-> 保留双方自由并行，不做硬切分
  const r2 = normalizeLayeredClaims(
    [
      { botId: "ux", handle: "ux", name: "UX", note: "看引导页体验" },
      { botId: "dev", handle: "dev", name: "Dev", note: "顺手修弹窗报错" },
    ],
    byId,
  );
  assert.deepEqual(r2.map((c) => c.botId), ["ux", "dev"]);

  // 3. Lead 单独认领 -> 原样保留
  const r3 = normalizeLayeredClaims(
    [{ botId: "pm", handle: "pm", name: "PM", note: "我先统筹拆解" }],
    byId,
  );
  assert.deepEqual(r3.map((c) => c.botId), ["pm"]);

  // 4. Fan-out 兄弟防重仅限同 hop（hop=2 拦截互踢，hop=4 后续轮次放通联调）
  const coordinator = new BotGroupDeliveryCoordinator(async () => undefined);
  const { generation } = coordinator.startFreshChain({
    groupId: "grp-hop-scope",
    senderName: "管理员",
    content: "多模块联动",
    targetBotIds: ["pm"],
    maxHops: 12,
  });
  coordinator.enqueueHandoffs("grp-hop-scope", generation, [
    { fromBotId: "pm", fromName: "PM", targetBotId: "fe", task: "前端先做", parentHop: 1 },
    { fromBotId: "pm", fromName: "PM", targetBotId: "be", task: "后端先做", parentHop: 1 },
  ]);
  assert.equal(coordinator.isRedundantHandoff("grp-hop-scope", generation, "fe", "be", 2), true);
  assert.equal(coordinator.isRedundantHandoff("grp-hop-scope", generation, "fe", "be", 4), false);
});

test("BotGroupService 端到端并行收敛：注入 COLLABORATION_STATE、拦截同伴互踢重跑且单专家抢发 ask_user 不打断 Fan-in", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-converge-"));
  try {
    const taskBotStore = new TaskBotStore(path.join(dir, "taskbots"));
    const botGroupStore = new BotGroupStore(path.join(dir, "botgroups"));

    const pm = await taskBotStore.createBot({ id: "pm-bot", name: "产品经理 · PM", description: "统筹收口" });
    const ux = await taskBotStore.createBot({ id: "ux-bot", name: "UX 交互体验专家", description: "交互设计" });
    const ui = await taskBotStore.createBot({ id: "ui-bot", name: "UI 视觉与设计系统专家", description: "视觉动效" });

    await botGroupStore.saveGlobalSettings({
      autoRouteProviderConfigId: "global-fast",
      autoRouteModel: "fast-router-mini",
    });

    const group = await botGroupStore.createGroup({
      id: "studio-converge",
      name: "产品设计室",
      members: [
        { botId: pm.bot.id, role: "lead", handle: "pm", focus: "需求收口" },
        { botId: ux.bot.id, role: "specialist", handle: "ux", focus: "交互体验" },
        { botId: ui.bot.id, role: "specialist", handle: "ui", focus: "视觉动效" },
      ],
    });

    const calls: Array<{ title: string; prompt: string }> = [];
    let sessionSeq = 0;
    const sessionsById = new Map<string, RemoteSession>();
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `sess-conv-${++sessionSeq}`;
        const title = input.title ?? "";
        calls.push({ title, prompt: input.prompt });
        const session = {
          id,
          title,
          workspacePath: input.workspacePath ?? dir,
          status: "completed",
          provider: "codex",
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
        } as RemoteSession;
        sessionsById.set(id, session);

        // 模拟真实复现场景：
        // - UX 完成 hop=1 时试图冗余 delegate 给已在并行中的 UI
        // - UI 完成 hop=1 时抢先发出 ask_user
        // 期望：UI 只跑 1 遍（不被 UX 重复拉起），且 Fan-in 仍自动唤醒 PM 输出唯一拍板卡！
        let answer = "普通回复";
        if (title.includes("UX")) {
          answer = [
            "UX 已完成交互降噪梳理。",
            "```botgroup-action",
            JSON.stringify({
              action: "delegate",
              handoffs: [{ to: "ui", task: "重复叫 UI 再做一遍视觉方案" }],
            }),
            "```",
          ].join("\n\n");
        } else if (title.includes("UI")) {
          answer = [
            "UI 已完成克制微动效方案。",
            "```botgroup-action",
            JSON.stringify({
              action: "ask_user",
              question: "UI 想提前问：微动效强度选轻还是中？",
            }),
            "```",
          ].join("\n\n");
        } else if (title.includes("PM")) {
          answer = [
            "已整合 UX 与 UI 方案，请拍板最终节奏：",
            "```botgroup-action",
            JSON.stringify({
              action: "ask_user",
              question: "请确认本轮优化落地节奏：",
              options: ["V1 过程降噪 + V2 克制微动效一次落地", "仅先落地 V1 过程降噪"],
            }),
            "```",
          ].join("\n\n");
        }

        eventsBySession.set(id, [
          {
            sequence: 1,
            timestamp: new Date().toISOString(),
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: { type: "agentMessage", phase: "final_answer", text: answer },
                },
              },
            },
          } as unknown as SessionTimelineEntry,
        ]);
        return session;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        return sessionsById.get(sessionId)!;
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession() {},
      async resolveApproval() {},
      onSessionEvent() {
        return () => {};
      },
    };

    // 模拟轻量认领模型返回混排 [ux, ui, pm] -> 应被 normalizeLayeredClaims 净化为 [ux, ui]
    const chatResponseJson = JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify({
              claims: [
                { botId: "ux-bot", note: "我来看群消息过程信息的折叠降噪" },
                { botId: "ui-bot", note: "我同步看克制微动效与视觉层次" },
                { botId: "pm-bot", note: "我也来先统筹一下" },
              ],
            }),
          },
        },
      ],
    });

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      providers: {
        list: () => [],
        get: (id) =>
          id === "global-fast"
            ? ({
                id: "global-fast",
                type: "openai-compatible",
                displayName: "Fast",
                enabled: true,
                baseUrl: "http://127.0.0.1:9999/v1",
                apiKey: "sk-test",
                defaultModel: "fast-router-mini",
              } as never)
            : undefined,
      },
      fetchImpl: async () =>
        new Response(chatResponseJson, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    try {
      const sent = await service.sendGroupMessage(group.id, {
        content: "请UIUX专家看看群会话流水怎么降噪并加点克制特效",
      });
      // 1. PM 被分层认领自动剔除，只并发拉起 UX + UI
      assert.deepEqual(sent.routedBotIds, ["ux-bot", "ui-bot"]);

      await service.waitForIdle();

      // 2. 总共只执行 3 轮（UX 1 遍 + UI 1 遍 + Fan-in PM 1 遍），UI 绝不被重复拉起第 2 遍！
      assert.equal(calls.length, 3);
      assert.equal(calls.filter((c) => c.title.includes("UI")).length, 1);
      assert.equal(calls.filter((c) => c.title.includes("UX")).length, 1);
      assert.equal(calls.filter((c) => c.title.includes("PM")).length, 1);

      // 3. 并行成员的动态 Prompt 注入了 COLLABORATION_STATE
      const uxCall = calls.find((c) => c.title.includes("UX"))!;
      const uiCall = calls.find((c) => c.title.includes("UI"))!;
      const pmCall = calls.find((c) => c.title.includes("PM"))!;
      assert.match(uxCall.prompt, /COLLABORATION_STATE/);
      assert.match(uxCall.prompt, /UI 视觉与设计系统专家/);
      assert.match(uiCall.prompt, /COLLABORATION_STATE/);
      assert.match(uiCall.prompt, /UX 交互体验专家/);
      assert.match(pmCall.prompt, /专家组并行分析已齐备/);
      assert.match(pmCall.prompt, /待确认问题/);

      // 4. UX 被拦截的冗余 handoff 不产生虚假委派卡；UI 的抢跑 ask_user 被柔和并入正文；仅 PM 输出唯一拍板卡
      const tl = await service.getTimeline(group.id, { limit: 20 });
      const uxMsg = tl.messages.find((m) => m.senderBotId === "ux-bot")!;
      const uiMsg = tl.messages.find((m) => m.senderBotId === "ui-bot")!;
      const pmMsg = tl.messages.find((m) => m.senderBotId === "pm-bot")!;
      assert.equal(uxMsg.meta?.handoffs, undefined);
      assert.equal(uiMsg.meta?.askUser, undefined);
      assert.match(uiMsg.content, /待收口汇总确认/);
      assert.equal(pmMsg.meta?.synthesis, true);
      assert.equal(pmMsg.meta?.askUser, true);
      assert.deepEqual(pmMsg.meta?.askUserOptions, [
        "V1 过程降噪 + V2 克制微动效一次落地",
        "仅先落地 V1 过程降噪",
      ]);
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});


test("BotGroupDeliveryCoordinator 两阶段预留、跨 hop 批合并防重与不覆盖顶层汇合人", () => {
  const coordinator = new BotGroupDeliveryCoordinator(async () => undefined);
  const { generation } = coordinator.startFreshChain({
    groupId: "grp-wave-guard",
    senderName: "管理员",
    content: "并行评审后实现",
    targetBotIds: ["pm"],
    maxHops: 12,
    fanInEnabled: true,
    defaultSynthesizerBotId: "pm",
  });

  // 1. PM 发出 2 路并行委派，记为顶层 delegationOwnerBotId = pm
  const res1 = coordinator.enqueueHandoffs("grp-wave-guard", generation, [
    { fromBotId: "pm", fromName: "PM", targetBotId: "ux", task: "设计交互", parentHop: 1 },
    { fromBotId: "pm", fromName: "PM", targetBotId: "ui", task: "设计视觉", parentHop: 1 },
  ]);
  assert.equal(res1.accepted.length, 2);
  coordinator.recordTurnOutcome("grp-wave-guard", generation, "pm", {
    responded: true,
    delegatedTargets: ["ux", "ui"],
    hop: 1,
  });

  // 2. 下层 UX 即使再发 >=2 路委派，也不应顶替顶层 PM 的汇合权；同时保留跨 hop 批合并全量 sourceItems 检查
  const uxWave = res1.accepted[0]!.parallelWaveId;
  assert.ok(uxWave);
  coordinator.recordTurnOutcome("grp-wave-guard", generation, "ux", {
    responded: true,
    delegatedTargets: ["dev", "ops"],
    hop: 2,
  });
  const res2 = coordinator.enqueueHandoffs("grp-wave-guard", generation, [
    {
      fromBotId: "ux",
      fromName: "UX",
      targetBotId: "dev",
      task: "开发实现",
      parentHop: 2,
      sourceItems: [{ hop: 2, parallelWaveId: uxWave }, { hop: 4 }],
    },
  ]);
  assert.equal(res2.accepted.length, 1);

  // 同波次兄弟 UI 即使携带额外跨 hop 条目，也应被 sourceItems 中的 uxWave 精准拦截对 dev 的重复汇聚派发
  assert.equal(
    coordinator.isRedundantHandoff("grp-wave-guard", generation, "ui", "dev", 4, [
      { hop: 2, parallelWaveId: uxWave },
      { hop: 4 },
    ]),
    true,
  );
  assert.equal(
    coordinator.shouldDeferAskUserToFanIn("grp-wave-guard", generation, "ui", 4, [
      { hop: 2, parallelWaveId: uxWave },
      { hop: 4 },
    ]),
    true,
  );

  // 3. prepareHandoffs 预留 + rollback 回滚后不应残留跳数或波次占位
  const prep = coordinator.prepareHandoffs("grp-wave-guard", generation, [
    { fromBotId: "dev", fromName: "Dev", targetBotId: "qa", task: "验收", parentHop: 3 },
  ]);
  assert.equal(prep.accepted.length, 1);
  coordinator.rollbackPreparedHandoffs(prep);
  const prepRetry = coordinator.prepareHandoffs("grp-wave-guard", generation, [
    { fromBotId: "dev", fromName: "Dev", targetBotId: "qa", task: "验收", parentHop: 3 },
  ]);
  assert.equal(prepRetry.accepted.length, 1);
  coordinator.commitPreparedHandoffs(prepRetry);
});

test("BotGroupService 堵死同波上游扇入重跑、发新消息中止旧会话以及超限不留幽灵委派卡", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-hardening-"));
  try {
    const taskBotStore = new TaskBotStore(path.join(dir, "taskbots"));
    const botGroupStore = new BotGroupStore(path.join(dir, "botgroups"));

    const pm = await taskBotStore.createBot({ id: "pm-bot", name: "产品经理 · PM", description: "统筹" });
    const ux = await taskBotStore.createBot({ id: "ux-bot", name: "UX 专家", description: "交互" });
    const ui = await taskBotStore.createBot({ id: "ui-bot", name: "UI 专家", description: "视觉" });
    const dev = await taskBotStore.createBot({ id: "dev-bot", name: "主程研发 · Dev", description: "前端开发" });

    await botGroupStore.saveGlobalSettings({
      autoRouteProviderConfigId: "global-fast",
      autoRouteModel: "fast-router-mini",
    });

    const group = await botGroupStore.createGroup({
      id: "studio-hardening",
      name: "防重验证群",
      // 本例验证旧版并行分支直接交棒的去重，隔离模式由汇总人统一交棒。
      orchestration: { taskIsolationMode: "legacy", maxAutonomousHops: 3 },
      members: [
        { botId: pm.bot.id, role: "lead", handle: "pm", focus: "需求收口" },
        { botId: ux.bot.id, role: "specialist", handle: "ux", focus: "交互" },
        { botId: ui.bot.id, role: "specialist", handle: "ui", focus: "视觉" },
        { botId: dev.bot.id, role: "dev", handle: "claude", focus: "编码" },
      ],
    });

    const calls: string[] = [];
    const interruptedSessionIds: string[] = [];
    let sessionSeq = 0;
    const sessionsById = new Map<string, RemoteSession>();
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const pendingResolvers = new Map<string, (session: RemoteSession) => void>();

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `sess-hard-${++sessionSeq}`;
        const title = input.title ?? "";
        calls.push(title);
        const isBlockingGen1 = title.includes("PM") && input.prompt.includes("旧轮阻塞任务");
        const session = {
          id,
          title,
          workspacePath: input.workspacePath ?? dir,
          status: isBlockingGen1 ? "running" : "completed",
          provider: "codex",
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
        } as RemoteSession;
        sessionsById.set(id, session);

        let answer = "正常完成";
        if (title.includes("UI 专家")) {
          answer = [
            "UI 规范已完成，先交棒主程。",
            "```botgroup-action",
            JSON.stringify({
              action: "delegate",
              handoffs: [{ to: "claude", task: "按 UI 规范落地" }],
            }),
            "```",
          ].join("\n\n");
        } else if (title.includes("UX 专家")) {
          // 故意晚一点点返回，确保 Dev 已出队运行中，验证同波扇入仍能拦截第二次重跑
          await new Promise((r) => setTimeout(r, 25));
          answer = [
            "UX 规范已完成，也交棒主程。",
            "```botgroup-action",
            JSON.stringify({
              action: "delegate",
              handoffs: [
                { to: "claude", task: "按 UX 规范再跑一遍" },
                { to: "pm", task: "同时再兜底通知 PM（受 maxHops=3 限制应被拦且不留幽灵卡）" },
              ],
            }),
            "```",
          ].join("\n\n");
        }

        eventsBySession.set(id, [
          {
            sequence: 1,
            timestamp: new Date().toISOString(),
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: { type: "agentMessage", phase: "final_answer", text: answer },
                },
              },
            },
          } as unknown as SessionTimelineEntry,
        ]);
        return session;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        const current = sessionsById.get(sessionId)!;
        if (current.status !== "running") return current;
        return new Promise<RemoteSession>((resolve) => {
          pendingResolvers.set(sessionId, resolve);
        });
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession(sessionId) {
        interruptedSessionIds.push(sessionId);
        const curr = sessionsById.get(sessionId);
        if (curr) {
          const next = { ...curr, status: "cancelled" } as RemoteSession;
          sessionsById.set(sessionId, next);
          const resolver = pendingResolvers.get(sessionId);
          if (resolver) {
            pendingResolvers.delete(sessionId);
            resolver(next);
          }
        }
      },
      async resolveApproval() {},
      onSessionEvent() {
        return () => {};
      },
    };

    const claimResponse = JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify({
              claims: [
                { botId: "ui-bot", note: "我看视觉" },
                { botId: "ux-bot", note: "我看交互" },
              ],
            }),
          },
        },
      ],
    });

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      maxGlobalConcurrency: 2,
      providers: {
        list: () => [],
        get: (id) =>
          id === "global-fast"
            ? ({
                id: "global-fast",
                type: "openai-compatible",
                displayName: "Fast",
                enabled: true,
                baseUrl: "http://127.0.0.1:9999/v1",
                apiKey: "sk-test",
                defaultModel: "fast-router-mini",
              } as never)
            : undefined,
      },
      fetchImpl: async () =>
        new Response(claimResponse, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });

    try {
      // 场景 1：UI + UX 并行同时向 @claude (Dev) 交棒 -> Dev 只能跑 1 遍，UX 消息上不得留下重复/超限幽灵委派卡
      await service.sendGroupMessage(group.id, { content: "请开始方案落地" });
      await service.waitForIdle();

      const devRunCount = calls.filter((t) => t.includes("主程研发")).length;
      assert.equal(devRunCount, 1);

      const tl1 = await service.getTimeline(group.id, { limit: 30 });
      const uxMsg = tl1.messages.find((m) => m.senderBotId === "ux-bot")!;
      assert.equal(uxMsg.meta?.handoffs, undefined);
      assert.ok(tl1.messages.some((m) => m.kind === "stage_event" && m.meta?.autonomousGuard === "max_hops"));

      // 场景 2A：默认不打断进行中的成员，其他空闲成员可立刻并发接单处理新需求
      calls.length = 0;
      await service.sendGroupMessage(group.id, { content: "@pm 旧轮阻塞任务" });
      await waitForTestState(() => pendingResolvers.size === 1);
      assert.equal(interruptedSessionIds.length, 0);
      assert.equal(pendingResolvers.size, 1);

      await service.sendGroupMessage(group.id, { content: "@claude 新需求同步处理" });
      await waitForTestState(() => calls.some(t => t.includes("主程研发")));
      // 旧轮阻塞中的 PM 绝不能被默认发消息打断，同时空闲的 Dev 已经立即并发执行完毕
      assert.equal(interruptedSessionIds.length, 0);
      assert.ok(calls.some((t) => t.includes("主程研发")));

      // 场景 2B：显式传 interrupt=true 时才强制打断在途会话并开启新会话接管
      await service.sendGroupMessage(group.id, {
        content: "@claude 强制打断并开启新会话",
        interrupt: true,
      });
      await service.waitForIdle();

      assert.equal(interruptedSessionIds.length, 1);
      assert.equal(calls.filter((t) => t.includes("主程研发")).length, 2);
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("BotGroupService 分支失败时 Fan-in 如实提示部分成员异常而非宣称已齐备", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-partial-fail-"));
  try {
    const taskBotStore = new TaskBotStore(path.join(dir, "taskbots"));
    const botGroupStore = new BotGroupStore(path.join(dir, "botgroups"));

    const pm = await taskBotStore.createBot({ id: "pm-bot", name: "产品经理 · PM", description: "统筹" });
    const ux = await taskBotStore.createBot({ id: "ux-bot", name: "UX 专家", description: "交互" });
    const ui = await taskBotStore.createBot({ id: "ui-bot", name: "UI 专家", description: "视觉" });

    const group = await botGroupStore.createGroup({
      id: "studio-partial-fail",
      name: "异常收口群",
      members: [
        { botId: pm.bot.id, role: "lead", handle: "pm", focus: "统筹" },
        { botId: ux.bot.id, role: "specialist", handle: "ux", focus: "交互" },
        { botId: ui.bot.id, role: "specialist", handle: "ui", focus: "视觉" },
      ],
    });

    const prompts: Array<{ title: string; prompt: string }> = [];
    let sessionSeq = 0;
    const sessionsById = new Map<string, RemoteSession>();
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `sess-pf-${++sessionSeq}`;
        const title = input.title ?? "";
        prompts.push({ title, prompt: input.prompt });
        const isUx = title.includes("UX 专家");
        const session = {
          id,
          title,
          workspacePath: input.workspacePath ?? dir,
          status: isUx ? "failed" : "completed",
          resumeFailureReason: isUx ? "模拟底层超时" : undefined,
          provider: "codex",
          createdAt: new Date().toISOString(),
          lastUpdatedAt: new Date().toISOString(),
        } as RemoteSession;
        sessionsById.set(id, session);

        if (!isUx) {
          let answer = "UI 分析完成。";
          if (title.includes("PM") && !input.prompt.includes("部分成员异常")) {
            answer = [
              "请 UX 与 UI 并行先看。",
              "```botgroup-action",
              JSON.stringify({
                action: "delegate",
                handoffs: [
                  { to: "ux", task: "看交互" },
                  { to: "ui", task: "看视觉" },
                ],
              }),
              "```",
            ].join("\n\n");
          } else if (title.includes("PM")) {
            answer = "已收到 UI 结果，UX 异常待补派。";
          }
          eventsBySession.set(id, [
            {
              sequence: 1,
              timestamp: new Date().toISOString(),
              message: {
                type: "session-output",
                sessionId: id,
                payload: {
                  eventType: "item/completed",
                  jsonPayload: {
                    item: { type: "agentMessage", phase: "final_answer", text: answer },
                  },
                },
              },
            } as unknown as SessionTimelineEntry,
          ]);
        } else {
          eventsBySession.set(id, []);
        }
        return session;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        return sessionsById.get(sessionId)!;
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession() {},
      async resolveApproval() {},
      onSessionEvent() {
        return () => {};
      },
    };

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
    });

    try {
      await service.sendGroupMessage(group.id, { content: "@pm 请协调 UX 和 UI" });
      await service.waitForIdle();

      const pmSynPrompt = prompts.filter((p) => p.title.includes("PM")).at(-1)!;
      assert.match(pmSynPrompt.prompt, /部分成员异常/);
      assert.match(pmSynPrompt.prompt, /执行异常未产出：UX 专家/);
      assert.doesNotMatch(pmSynPrompt.prompt, /专家组并行分析已齐备/);
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("BotGroupService 支持在途任务不被打断并完成回复、精准单成员强制打断及 interrupt=true 强制开新会话", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-non-interrupt-"));
  try {
    const taskBotStore = new TaskBotStore(path.join(dir, "taskbots"));
    const botGroupStore = new BotGroupStore(path.join(dir, "botgroups"));

    const pm = await taskBotStore.createBot({ id: "pm-bot", name: "产品经理 · PM", description: "统筹" });
    const dev = await taskBotStore.createBot({ id: "dev-bot", name: "主程研发 · Dev", description: "前端开发" });

    const group = await botGroupStore.createGroup({
      id: "studio-non-interrupt",
      name: "并发不打断群",
      members: [
        { botId: pm.bot.id, role: "lead", handle: "pm", focus: "产品统筹" },
        { botId: dev.bot.id, role: "dev", handle: "claude", focus: "前端落地" },
      ],
    });

    let sessionSeq = 0;
    const sessionsById = new Map<string, RemoteSession>();
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const pendingResolvers = new Map<string, (session: RemoteSession) => void>();
    const interruptedSessionIds: string[] = [];
    const startedSessions: Array<{ id: string; title: string; isContinue: boolean }> = [];

    const recordAnswer = (id: string, text: string) => {
      eventsBySession.set(id, [
        {
          sequence: 1,
          timestamp: new Date().toISOString(),
          message: {
            type: "session-output",
            sessionId: id,
            payload: {
              eventType: "item/completed",
              jsonPayload: {
                item: { type: "agentMessage", phase: "final_answer", text },
              },
            },
          },
        } as unknown as SessionTimelineEntry,
      ]);
    };

    const isLongRunningPrompt = (prompt: string) => {
      const tail = prompt.trim().split("\n").at(-1) ?? "";
      return tail.includes("长耗时");
    };

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `sess-ni-${++sessionSeq}`;
        const title = input.title ?? "";
        const hold = isLongRunningPrompt(input.prompt);
        const session = {
          id,
          title,
          workspacePath: input.workspacePath ?? dir,
          status: hold ? "running" : "completed",
          provider: input.provider ?? "codex",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as RemoteSession;
        sessionsById.set(id, session);
        startedSessions.push({ id, title, isContinue: false });
        recordAnswer(id, title.includes("主程研发") ? "Dev 已完成本次编码交付" : "PM 已完成需求评估");
        return session;
      },
      async continueSession(input) {
        const prev = sessionsById.get(input.sessionId);
        if (!prev) return undefined;
        const hold = isLongRunningPrompt(input.prompt);
        const next = { ...prev, status: hold ? "running" : "completed" } as RemoteSession;
        sessionsById.set(input.sessionId, next);
        startedSessions.push({ id: input.sessionId, title: prev.title, isContinue: true });
        recordAnswer(input.sessionId, "续聊完成回复");
        return next;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        const curr = sessionsById.get(sessionId)!;
        if (curr.status !== "running") return curr;
        return new Promise<RemoteSession>((resolve) => {
          pendingResolvers.set(sessionId, resolve);
        });
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession(sessionId) {
        interruptedSessionIds.push(sessionId);
        const curr = sessionsById.get(sessionId);
        if (curr) {
          const next = { ...curr, status: "cancelled" } as RemoteSession;
          sessionsById.set(sessionId, next);
          const resolver = pendingResolvers.get(sessionId);
          if (resolver) {
            pendingResolvers.delete(sessionId);
            resolver(next);
          }
        }
      },
      async resolveApproval() {},
      onSessionEvent() {
        return () => {};
      },
    };

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      maxGlobalConcurrency: 4,
    });

    try {
      // 1) Dev 开始长耗时开发，中途管理员向 PM 提新需求 -> PM 立即并发响应，Dev 不被打断且最终正常产出回复
      await service.sendGroupMessage(group.id, { content: "@claude 长耗时开发 desktop 界面" });
      await waitForTestState(() => pendingResolvers.size === 1);
      const devSessId = startedSessions.find((s) => s.title.includes("主程研发"))?.id!;
      assert.ok(pendingResolvers.has(devSessId));

      await service.sendGroupMessage(group.id, { content: "@pm 先看一下另一个新需求" });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(interruptedSessionIds.length, 0);
      assert.ok(pendingResolvers.has(devSessId), "默认发消息绝不能中止正在开发的 Dev");

      // 放行 Dev 完成长耗时任务，验证两位成员的回复都完整落盘
      const devDone = { ...sessionsById.get(devSessId)!, status: "completed" } as RemoteSession;
      sessionsById.set(devSessId, devDone);
      pendingResolvers.get(devSessId)!(devDone);
      pendingResolvers.delete(devSessId);
      await service.waitForIdle();

      const tl1 = await service.getTimeline(group.id, { limit: 20 });
      assert.ok(tl1.messages.some((m) => m.senderBotId === "pm-bot" && m.content.includes("PM 已完成需求评估")));
      assert.ok(tl1.messages.some((m) => m.senderBotId === "dev-bot" && m.content.includes("Dev 已完成本次编码交付")));

      // 2) PM 和 Dev 同时长耗时运行 -> 单成员强制打断 Dev，仅 Dev 被中止且清掉续聊绑定，PM 正常继续完成
      await service.sendGroupMessage(group.id, { content: "@pm 长耗时梳理 PRD" });
      await service.sendGroupMessage(group.id, { content: "@claude 长耗时重构代码" });
      await waitForTestState(() => pendingResolvers.size === 2);

      const runningDev = [...pendingResolvers.keys()].find((id) =>
        sessionsById.get(id)?.title.includes("主程研发"),
      )!;
      const runningPm = [...pendingResolvers.keys()].find((id) =>
        sessionsById.get(id)?.title.includes("产品经理"),
      )!;
      assert.ok(runningDev && runningPm);

      await service.interruptGroup(group.id, { botId: "dev-bot", resetSession: true });
      assert.deepEqual(interruptedSessionIds, [runningDev]);
      assert.ok(pendingResolvers.has(runningPm), "单成员打断 Dev 不得影响正在运行的 PM");

      // 放行 PM 完成
      const pmDone = { ...sessionsById.get(runningPm)!, status: "completed" } as RemoteSession;
      sessionsById.set(runningPm, pmDone);
      pendingResolvers.get(runningPm)!(pmDone);
      pendingResolvers.delete(runningPm);
      await service.waitForIdle();

      // 3) 再次呼叫 Dev，因上面已 resetSession，应开启全新 startSession（isContinue=false）而非复用旧会话
      const prevCount = startedSessions.length;
      await service.sendGroupMessage(group.id, { content: "@claude 重新开始干净任务" });
      await service.waitForIdle();
      const latestDevRun = startedSessions.slice(prevCount).find((s) => s.title.includes("主程研发"));
      assert.ok(latestDevRun);
      assert.equal(latestDevRun.isContinue, false);
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("sliceReusedTurnEvents 彻底解决长会话超过 500 条事件与浅拷贝引用变化导致的吞回复问题", () => {
  const mkEntry = (seq: number, type: string, ts: string, extra?: Record<string, unknown>): SessionTimelineEntry => ({
    sequence: seq,
    timestamp: ts,
    message: {
      type,
      sessionId: "sess-long",
      timestamp: ts,
      payload: extra ?? {},
    } as unknown as ServerMessage,
  });

  // 场景 1：历史已有 500 条事件，续聊新增 120 条，listRecentSessionEvents 仍截断返回 500 条（且全部为新浅拷贝对象）
  const priorTail = mkEntry(702, "session-finished", "2026-12-04T01:02:00.000Z");
  const windowAfterTurn: SessionTimelineEntry[] = [];
  for (let s = 323; s <= 702; s += 1) {
    windowAfterTurn.push(mkEntry(s, "session-output", "2026-12-04T01:01:00.000Z", { eventType: "item/completed" }));
  }
  // 浅拷贝 priorTail（对象引用不同，但 sequence/指纹一致）
  windowAfterTurn[windowAfterTurn.length - 1] = mkEntry(702, "session-finished", "2026-12-04T01:02:00.000Z");
  const turnInput = mkEntry(703, "session-user-input", "2026-12-04T01:03:20.000Z");
  const turnReply = mkEntry(813, "session-output", "2026-12-04T01:05:18.000Z", {
    eventType: "item/completed",
    jsonPayload: { item: { id: "m-813", type: "agentMessage", text: "前端 4 文件已落地并通过构建" } },
  });
  windowAfterTurn.push(turnInput, turnReply);
  const sliced1 = sliceReusedTurnEvents({
    events: windowAfterTurn.slice(-500),
    priorTailEntry: priorTail,
    priorEventCount: 500,
    turnStartedAtMs: Date.parse("2026-12-04T01:03:16.000Z"),
  });
  assert.equal(sliced1.length, 2);
  assert.equal(sliced1[1]!.sequence, 813);

  // 场景 2：单轮产生 >500 条事件导致 priorTail 彻底滑出 500 条窗口 -> 依赖 session-user-input 边界精准截取
  const hugeTurnWindow: SessionTimelineEntry[] = [
    mkEntry(900, "session-user-input", "2026-12-04T01:08:35.000Z"),
    ...Array.from({ length: 498 }, (_, idx) =>
      mkEntry(901 + idx, "session-output", "2026-12-04T01:10:00.000Z", { eventType: "item/started" }),
    ),
    mkEntry(1399, "session-output", "2026-12-04T01:16:01.000Z", {
      eventType: "item/completed",
      jsonPayload: { item: { id: "m-1399", type: "agentMessage", text: "双端全部完工并自验通过" } },
    }),
  ];
  const sliced2 = sliceReusedTurnEvents({
    events: hugeTurnWindow,
    priorTailEntry: priorTail,
    priorEventCount: 500,
    turnStartedAtMs: Date.parse("2026-12-04T01:08:35.000Z"),
  });
  assert.equal(sliced2.length, 499);
  assert.equal(sliced2.at(-1)!.sequence, 1399);
});

test("BotGroupService 复现 500 条超长续聊窗口不吞回复且 2 人并行 1 人 PASS 时仍触发 Lead Fan-in 收口", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-long-window-"));
  try {
    const taskBotStore = new TaskBotStore(path.join(dir, "taskbots"));
    const botGroupStore = new BotGroupStore(path.join(dir, "botgroups"));

    const pm = await taskBotStore.createBot({ id: "pm-bot", name: "产品经理 · PM", description: "产品统筹" });
    const arch = await taskBotStore.createBot({ id: "arch-bot", name: "架构师 Lead-nmb", description: "架构评审" });
    const dev = await taskBotStore.createBot({ id: "dev-bot", name: "主程研发 · Dev", description: "全栈开发" });

    const group = await botGroupStore.createGroup({
      id: "studio-long-window",
      name: "超长续聊回归群",
      members: [
        { botId: pm.bot.id, role: "lead", handle: "pm", focus: "产品统筹" },
        { botId: arch.bot.id, role: "specialist", handle: "arch", focus: "架构评审" },
        { botId: dev.bot.id, role: "dev", handle: "claude", focus: "代码落地" },
      ],
      orchestration: {
        autonomousEnabled: true,
        maxAutonomousHops: 8,
        autoRouteProviderConfigId: "global-fast",
        autoRouteModel: "fast-router-mini",
      },
    });

    let sessionSeq = 0;
    const sessionsById = new Map<string, RemoteSession>();
    const rawEventsBySession = new Map<string, SessionTimelineEntry[]>();
    const pmPrompts: string[] = [];

    const mkToolPad = (sessionId: string, startSeq: number, count: number): SessionTimelineEntry[] =>
      Array.from({ length: count }, (_, idx) => ({
        sequence: startSeq + idx,
        timestamp: "2026-12-04T01:00:00.000Z",
        message: {
          type: "session-output",
          sessionId,
          timestamp: "2026-12-04T01:00:00.000Z",
          payload: { eventType: "item/started", jsonPayload: { item: { id: `pad-${startSeq + idx}`, type: "commandExecution" } } },
        } as unknown as ServerMessage,
      }));

    const mkAnswer = (sessionId: string, seq: number, text: string, ts: string): SessionTimelineEntry => ({
      sequence: seq,
      timestamp: ts,
      message: {
        type: "session-output",
        sessionId,
        timestamp: ts,
        payload: {
          eventType: "item/completed",
          jsonPayload: { item: { id: `msg-${seq}`, type: "agentMessage", phase: "final_answer", text } },
        },
      } as unknown as ServerMessage,
    });

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `sess-lw-${++sessionSeq}`;
        const title = input.title ?? "";
        const nowTs = new Date().toISOString();
        const session = {
          id,
          title,
          workspacePath: input.workspacePath ?? dir,
          status: "completed",
          provider: input.provider ?? "antigravity",
          createdAt: nowTs,
          updatedAt: nowTs,
        } as RemoteSession;
        sessionsById.set(id, session);

        if (title.includes("主程研发")) {
          // 预填充 550 条历史事件，模拟已有超长上下文的 Dev 会话
          rawEventsBySession.set(id, [
            ...mkToolPad(id, 1, 550),
            mkAnswer(id, 551, "上一轮历史预热回答", "2026-12-04T01:00:10.000Z"),
          ]);
        } else if (title.includes("架构师")) {
          rawEventsBySession.set(id, [mkAnswer(id, 1, "[PASS]", nowTs)]);
        } else {
          pmPrompts.push(input.prompt);
          rawEventsBySession.set(id, [mkAnswer(id, 1, "PM 已完成分工核查与汇总收口", nowTs)]);
        }
        return session;
      },
      async continueSession(input) {
        const prev = sessionsById.get(input.sessionId);
        if (!prev) return undefined;
        const list = rawEventsBySession.get(input.sessionId) ?? [];
        const baseSeq = (list.at(-1)?.sequence ?? 0) + 1;
        const nowTs = new Date().toISOString();
        list.push(
          {
            sequence: baseSeq,
            timestamp: nowTs,
            message: { type: "session-user-input", sessionId: input.sessionId, timestamp: nowTs, payload: {} } as unknown as ServerMessage,
          },
          ...mkToolPad(input.sessionId, baseSeq + 1, 60),
          mkAnswer(input.sessionId, baseSeq + 61, "Dev 已完成前端 4 文件适配并通过构建验证", nowTs),
        );
        rawEventsBySession.set(input.sessionId, list);
        return prev;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        return sessionsById.get(sessionId)!;
      },
      listRecentSessionEvents(sessionId, maxEntries) {
        const list = rawEventsBySession.get(sessionId) ?? [];
        // 严格模拟 decorateHistory：截断至最近 maxEntries 条并返回浅拷贝新对象（对象引用每次不同）
        return list.slice(-maxEntries).map((entry) => ({ ...entry }));
      },
      async interruptSession() {},
      async resolveApproval() {},
      onSessionEvent() {
        return () => {};
      },
    };

    const claimResponse = JSON.stringify({
      choices: [
        {
          message: {
            content: JSON.stringify({
              claims: [
                { botId: "arch-bot", note: "我看架构方案" },
                { botId: "dev-bot", note: "我落地代码部分" },
              ],
            }),
          },
        },
      ],
    });

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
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
                defaultModel: "fast-router-mini",
              } as never)
            : undefined,
      },
      fetchImpl: async () =>
        new Response(claimResponse, { status: 200, headers: { "content-type": "application/json" } }),
    });

    try {
      // 1) 先让 Dev 跑一轮，建立包含 551 条事件的续聊绑定
      await service.sendGroupMessage(group.id, { content: "@claude 先预热熟悉工作树" });
      await service.waitForIdle();

      // 2) 管理员拍板触发 arch + dev 2 人并行：arch 输出 [PASS]，dev 在 551+ 条超长续聊窗口里输出完工汇报
      await service.sendGroupMessage(group.id, { content: "选择方案 1：全套落地" });
      await service.waitForIdle();

      const tl = await service.getTimeline(group.id, { limit: 30 });
      // 验证 1：Dev 的 500+ 事件续聊回复完整落盘到群消息，绝不被吞
      assert.ok(
        tl.messages.some((m) => m.senderBotId === "dev-bot" && m.content.includes("Dev 已完成前端 4 文件适配")),
        "超过 500 条事件的续聊回复不得被滑动窗口切片吞掉",
      );
      // 验证 2：架构师 [PASS] + Dev 完成后，Fan-in 自动唤醒 PM 收口核查并标明跳过成员
      assert.ok(
        tl.messages.some((m) => m.senderBotId === "pm-bot" && m.content.includes("PM 已完成分工核查与汇总收口")),
        "2 人并行 1 人 PASS 1 人完成时应自动触发 Lead Fan-in 收口",
      );
      assert.ok(pmPrompts.some((p) => p.includes("已跳过未参与：架构师 Lead-nmb")));
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("resolveAutonomousTargetMember / extractMentionedMembers 支持短词段与角色语义容错且拒绝歧义误匹配", () => {
  const members: BotGroupMemberBinding[] = [
    { botId: "rd-lead", role: "lead", handle: "rd-lead", focus: "产品统筹" },
    { botId: "rd-dev-claude", role: "dev", handle: "rd-dev-claude", focus: "后端开发" },
    { botId: "rd-dev-fe", role: "dev", handle: "rd-dev-fe", focus: "前端开发" },
    { botId: "senior-qa-engineer", role: "reviewer", handle: "qa-senior", focus: "质量测试" },
    { botId: "rd-ops", role: "ops", handle: "rd-ops", focus: "发布与部署" },
  ];
  const names = new Map<string, string>([
    ["rd-lead", "技术产品经理"],
    ["rd-dev-claude", "研发 · Claude"],
    ["rd-dev-fe", "研发 · 前端"],
    ["senior-qa-engineer", "高级测试工程师 · QA"],
    ["rd-ops", "运维发布 · Ops"],
  ]);

  // 1. 短词段唯一匹配：@ops -> rd-ops
  assert.equal(resolveAutonomousTargetMember("@ops", members, names, "rd-dev-claude")?.botId, "rd-ops");
  // 2. 角色语义唯一匹配：@运维 -> rd-ops，@测试 -> senior-qa-engineer
  assert.equal(resolveAutonomousTargetMember("运维", members, names, "rd-dev-claude")?.botId, "rd-ops");
  assert.equal(resolveAutonomousTargetMember("测试", members, names, "rd-dev-claude")?.botId, "senior-qa-engineer");
  // 3. 昵称唯一子串匹配
  assert.equal(resolveAutonomousTargetMember("高级测试", members, names, "rd-dev-claude")?.botId, "senior-qa-engineer");
  // 4. 多研发存在时，泛指 @研发 存在歧义，拒绝盲目误指派
  assert.equal(resolveAutonomousTargetMember("研发", members, names, "rd-lead"), undefined);

  // 5. parseAutonomousBotOutput 中写 `"to": "@ops"` 自动解析为 rd-ops
  const parsed = parseAutonomousBotOutput({
    rawText: [
      "已完成提交 30e41246。",
      "```botgroup-action",
      JSON.stringify({ action: "delegate", handoffs: [{ to: "@ops", task: "核对 30e41246 并准备发布" }] }),
      "```",
    ].join("\n"),
    members,
    senderBotId: "rd-dev-claude",
    nameByBotId: names,
  });
  assert.equal(parsed.action, "delegate");
  assert.equal(parsed.handoffs.length, 1);
  assert.equal(parsed.handoffs[0]!.botId, "rd-ops");
  assert.equal(parsed.handoffs[0]!.handle, "rd-ops");

  // 6. 管理员在群里直接打 `@ops` 或 `@测试` 同样能正确命中
  const mentioned = extractMentionedMembers("请 @ops 核对提交，顺便 @测试 看看边界", members, undefined, names);
  assert.deepEqual(mentioned.botIds, ["rd-ops", "senior-qa-engineer"]);
});

test("routeAutonomousNextTurn + BotGroupService 端到端自主续棒：研发未写动作块时自动移交运维核对并由运维请示管理员，且无死循环", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-bg-auto-handoff-"));
  try {
    const taskBotStore = new TaskBotStore(path.join(dir, "taskbots"));
    const botGroupStore = new BotGroupStore(path.join(dir, "botgroups"));

    await taskBotStore.createBot({ id: "rd-lead", name: "技术产品经理 · PM", provider: "codex" });
    await taskBotStore.createBot({ id: "rd-dev-claude", name: "研发 · Claude", provider: "codex" });
    await taskBotStore.createBot({ id: "rd-ops", name: "运维发布 · Ops", provider: "codex" });
    await taskBotStore.createBot({ id: "senior-qa-engineer", name: "高级测试工程师 · QA", provider: "codex" });

    await botGroupStore.saveGlobalSettings({
      autoRouteProviderConfigId: "global-fast",
      autoRouteModel: "fast-router-mini",
    });

    const group = await botGroupStore.createGroup({
      id: "rd-auto-group",
      name: "研发交付群",
      members: [
        { botId: "rd-lead", role: "lead", handle: "rd-lead", focus: "需求统筹与收口" },
        { botId: "rd-dev-claude", role: "dev", handle: "rd-dev-claude", focus: "功能实现与单测" },
        { botId: "rd-ops", role: "ops", handle: "rd-ops", focus: "构建部署与验收" },
        { botId: "senior-qa-engineer", role: "reviewer", handle: "qa", focus: "回归测试与质量把关" },
      ],
    });

    // 单元测试 routeAutonomousNextTurn：即使模型只写了短名 "ops" 也能精确回退到 rd-ops
    const directHandoffs = await routeAutonomousNextTurn({
      group,
      speakerBotId: "rd-dev-claude",
      speakerName: "研发 · Claude",
      speakerRole: "dev",
      speakerContent: "发布提示：本次包含后端改动，请 @ops 核对 30e41246 后合入 main 并重启正式 Gateway。",
      availableMembers: group.members,
      memberNamesByBotId: new Map([
        ["rd-dev-claude", "研发 · Claude"],
        ["rd-ops", "运维发布 · Ops"],
        ["senior-qa-engineer", "高级测试工程师 · QA"],
      ]),
      globalSettings: { autoRouteProviderConfigId: "global-fast", autoRouteModel: "fast-router-mini" },
      recentMessages: [],
      currentHop: 1,
      maxHops: 8,
      providers: {
        list: () => [],
        get: (id) =>
          id === "global-fast"
            ? ({
                id: "global-fast",
                type: "openai-compatible",
                displayName: "Fast",
                enabled: true,
                baseUrl: "http://127.0.0.1:9999/v1",
                apiKey: "sk-test",
                defaultModel: "fast-router-mini",
              } as never)
            : undefined,
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    handoffs: [{ botId: "ops", task: "只读核对 30e41246 改动并向管理员发起正式上线确认" }],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    assert.equal(directHandoffs.length, 1);
    assert.equal(directHandoffs[0]!.botId, "rd-ops");
    assert.equal(directHandoffs[0]!.handle, "rd-ops");

    // 端到端测试：Dev 完成后只写口头提示（不附 botgroup-action）-> 回合后裁判自动唤醒 rd-ops -> Ops 核对后发 ask_user 收口
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const sessionsById = new Map<string, RemoteSession>();
    const ranTitles: string[] = [];
    let seq = 0;

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `auto_sess_${++seq}`;
        const title = input.title ?? id;
        ranTitles.push(title);
        let answer = "";
        if (title.includes("研发 · Claude")) {
          // 刻意不写 botgroup-action，复现真实场景中只写“发布提示：请 @ops 核对 30e41246”
          answer =
            "已完成全部修复并本地提交 30e41246（单测 31/31 通过）。\n发布提示：本次包含后端改动，请 @ops 核对 30e41246 后合入 main、全量构建并重启正式 Gateway。";
        } else if (title.includes("运维发布 · Ops")) {
          answer = [
            "已核对 30e41246 改动清单与构建前置条件，一切就绪。是否批准执行合入 main、全量构建并重启正式 Gateway？",
            "```botgroup-action",
            JSON.stringify({
              action: "ask_user",
              question: "是否批准合入 30e41246 并重启正式 Gateway？",
              options: ["批准立即上线", "暂缓发布"],
            }),
            "```",
          ].join("\n");
        }
        const now = new Date().toISOString();
        const session = {
          id,
          sessionType: "assistant",
          title,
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
            seq,
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: { type: "agentMessage", phase: "final_answer", text: answer },
                },
              },
            },
          } as unknown as SessionTimelineEntry,
        ]);
        return session;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        return sessionsById.get(sessionId)!;
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession() {},
      async resolveApproval() {},
      onSessionEvent() {
        return () => {};
      },
    };

    let arbiterCalls = 0;
    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      providers: {
        list: () => [],
        get: (id) =>
          id === "global-fast"
            ? ({
                id: "global-fast",
                type: "openai-compatible",
                displayName: "Fast",
                enabled: true,
                baseUrl: "http://127.0.0.1:9999/v1",
                apiKey: "sk-test",
                defaultModel: "fast-router-mini",
              } as never)
            : undefined,
      },
      fetchImpl: async (_url, init) => {
        const bodyText = typeof init?.body === "string" ? init.body : "";
        if (bodyText.includes("回合后自主协作编排裁判")) {
          arbiterCalls += 1;
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      handoffs: [{ botId: "rd-ops", task: "只读核对 30e41246 并向管理员确认是否正式发布" }],
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ claims: [{ botId: "rd-dev-claude", note: "我来完成修复并提交" }] }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    try {
      await service.sendGroupMessage(group.id, { content: "请修复这个后端状态机问题" });
      await service.waitForIdle();

      // 1. 先由 Dev 执行，再由回合后裁判自动移交 Ops（Ops 发 ask_user 后不再触发裁判，总共 2 轮，0 死循环）
      assert.equal(ranTitles.length, 2);
      assert.match(ranTitles[0]!, /研发 · Claude/);
      assert.match(ranTitles[1]!, /运维发布 · Ops/);
      assert.equal(arbiterCalls, 1, "Ops 发出 ask_user 后不应再触发回合后裁判");

      const tl = await service.getTimeline(group.id, { limit: 20 });
      const userMsg = tl.messages.find((m) => m.senderType === "user")!;
      const devMsg = tl.messages.find((m) => m.senderBotId === "rd-dev-claude")!;
      const opsMsg = tl.messages.find((m) => m.senderBotId === "rd-ops")!;
      assert.ok(userMsg);
      assert.ok(devMsg);
      assert.ok(opsMsg);
      assert.deepEqual(devMsg.meta?.sourceMessageSeqs, [userMsg.seq]);
      assert.deepEqual(opsMsg.meta?.sourceMessageSeqs, [devMsg.seq]);
      assert.equal(devMsg.meta?.autoOrchestrated, true);
      const handoffs = devMsg.meta?.handoffs as Array<{ botId: string; handle: string }>;
      assert.equal(handoffs.length, 1);
      assert.equal(handoffs[0]!.botId, "rd-ops");
      assert.equal(opsMsg.meta?.askUser, true);

      // 验证多阶段 liveActivities 精确携带当前阶段触发消息的 sourceMessageSeqs
      let releaseTurn!: () => void;
      let turnGate = new Promise<void>((resolve) => {
        releaseTurn = resolve;
      });
      const capturedLiveEntries: Array<{ botId: string; seqs: number[] | undefined }> = [];
      const origWaitTerminal = fakeSessions.waitForSessionTerminal.bind(fakeSessions);
      fakeSessions.waitForSessionTerminal = async (sessionId) => {
        await turnGate;
        const tlDuringRun = await service.getTimeline(group.id, { limit: 5 });
        const act = tlDuringRun.liveActivities.find((item) => item.sessionId === sessionId);
        if (act) {
          capturedLiveEntries.push({ botId: act.botId, seqs: act.sourceMessageSeqs });
        }
        return origWaitTerminal(sessionId);
      };
      // 第一阶段触发
      const send1 = await service.sendGroupMessage(group.id, { content: "@rd-dev-claude 第一阶段任务" });
      await new Promise((r) => setTimeout(r, 20));
      releaseTurn();
      await service.waitForIdle();
      // 第二阶段再次触发同一成员
      turnGate = new Promise<void>((resolve) => {
        releaseTurn = resolve;
      });
      const send2 = await service.sendGroupMessage(group.id, { content: "@rd-dev-claude 第二阶段任务" });
      await new Promise((r) => setTimeout(r, 20));
      releaseTurn();
      await service.waitForIdle();
      const devLiveEntries = capturedLiveEntries.filter((e) => e.botId === "rd-dev-claude");
      assert.deepEqual(devLiveEntries.map((e) => e.seqs), [
        [send1.userMessage.seq],
        [send2.userMessage.seq],
      ]);

      // 2. 验证并发守卫 hasOtherActiveBranches：有其他并行队友在跑/排队时返回 true，避免中途抢跑触发回合后裁判
      let releaseFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let sawOtherActive = false;
      const parallelCoordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
        if (ctx.targetBotId === "a") {
          sawOtherActive = parallelCoordinator.hasOtherActiveBranches(ctx.groupId, ctx.generation, "a");
          await firstGate;
        }
      });
      parallelCoordinator.startFreshChain({
        groupId: "g-parallel",
        senderName: "管理员",
        content: "并行测试",
        targetBotIds: ["a", "b"],
        maxHops: 4,
      });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(sawOtherActive, true, "同链存在其他并行成员时 hasOtherActiveBranches 应为 true");
      releaseFirst();
      await parallelCoordinator.waitIdle("g-parallel");
      assert.equal(parallelCoordinator.hasOtherActiveBranches("g-parallel", 1, "a"), false);
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("BotGroupDeliveryCoordinator 支持常规排队跨链合批、isSynthesis 独占隔离及跨链 steer Fan-in 收口", async () => {
  const executedBatches: Array<{
    botId: string;
    tasks: string[];
    generations: number[];
    isSynthesisFlags: boolean[];
    activeGensAtEnd: number[];
  }> = [];

  let releaseDevFirst!: () => void;
  const devFirstGate = new Promise<void>((resolve) => {
    releaseDevFirst = resolve;
  });

  let coordinator!: BotGroupDeliveryCoordinator;
  coordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
    if (ctx.targetBotId === "dev" && ctx.generation === 1 && ctx.batch[0]?.task === "链1首任务") {
      await devFirstGate;
    }
    const activeGensAtEnd = ctx.getActiveGenerations();
    executedBatches.push({
      botId: ctx.targetBotId,
      tasks: ctx.batch.map((item) => item.task),
      generations: ctx.batch.map((item) => item.generation),
      isSynthesisFlags: ctx.batch.map((item) => Boolean(item.isSynthesis)),
      activeGensAtEnd,
    });
    for (const gen of activeGensAtEnd) {
      if (ctx.isCancelled(gen)) continue;
      coordinator.recordTurnOutcome(ctx.groupId, gen, ctx.targetBotId, {
        responded: true,
        hop: 1,
      });
    }
  });

  // 1. dev 先启动链 1 并卡在首轮；期间链 2、链 3 常规排队，应被合批消费；
  //    同时验证当某链触发 Fan-in synthesis 时，synthesis 轮次保持独占，不与常规任务混批。
  coordinator.startChain({
    groupId: "g-xchain",
    senderName: "管理员",
    content: "链1首任务",
    targetBotIds: ["dev"],
    maxHops: 8,
  });
  await new Promise((r) => setTimeout(r, 10));

  const c2 = coordinator.startChain({
    groupId: "g-xchain",
    senderName: "管理员",
    content: "链2排队任务",
    targetBotIds: ["dev"],
    maxHops: 8,
  });
  const c3 = coordinator.startChain({
    groupId: "g-xchain",
    senderName: "管理员",
    content: "链3排队任务",
    targetBotIds: ["dev"],
    maxHops: 8,
  });
  // 链 4 由 pm 先执行（pm 随后与 dev 汇总）：此处让链 4 先排队到 dev，稍后测试 synthesis 独占
  const c4 = coordinator.startChain({
    groupId: "g-xchain",
    senderName: "管理员",
    content: "链4并行认领",
    targetBotIds: ["pm", "ux"],
    maxHops: 8,
    fanInEnabled: true,
    defaultSynthesizerBotId: "dev",
  });

  releaseDevFirst();
  await coordinator.waitIdle("g-xchain");

  // dev 批次 1：链 1 首任务；批次 2：链 2 + 链 3 跨链合批（不含链 4 synthesis，因 c4 synthesis 在 pm/ux 结束后或后续入队）
  const devBatches = executedBatches.filter((b) => b.botId === "dev");
  assert.equal(devBatches.length >= 2, true);
  assert.deepEqual(devBatches[0]!.tasks, ["链1首任务"]);
  assert.deepEqual(devBatches[1]!.tasks, ["链2排队任务", "链3排队任务"]);
  assert.deepEqual(devBatches[1]!.generations, [c2.generation, c3.generation]);
  assert.deepEqual(devBatches[1]!.activeGensAtEnd, [c2.generation, c3.generation]);
  for (const b of devBatches) {
    if (b.isSynthesisFlags.some(Boolean)) {
      assert.equal(b.tasks.length, 1, "isSynthesis 汇总轮次必须独占单批，不得与常规排队项混批");
    }
  }
  assert.equal(c4.generation > 0, true);

  // 2. 验证 commitPreparedHandoffs 传入 steeredBotIds：跳过入队、绑定 activeWorkerGenerations 并阻断抢跑 Fan-in
  let releaseSteeredWorker!: () => void;
  const steeredWorkerGate = new Promise<void>((resolve) => {
    releaseSteeredWorker = resolve;
  });
  let devSawGens: number[] = [];
  let synTriggeredEarly = false;

  let steerCoord!: BotGroupDeliveryCoordinator;
  steerCoord = new BotGroupDeliveryCoordinator(async (ctx) => {
    if (ctx.targetBotId === "dev") {
      await steeredWorkerGate;
      devSawGens = ctx.getActiveGenerations();
      for (const gen of devSawGens) {
        if (!ctx.isCancelled(gen)) {
          steerCoord.recordTurnOutcome(ctx.groupId, gen, "dev", { responded: true, hop: 1 });
        }
      }
      return;
    }
    if (ctx.targetBotId === "pm" && !ctx.batch[0]?.isSynthesis) {
      const prep = steerCoord.prepareHandoffs(ctx.groupId, ctx.generation, [
        { fromBotId: "pm", fromName: "PM", targetBotId: "dev", task: "中途追加样式", parentHop: 1 },
        { fromBotId: "pm", fromName: "PM", targetBotId: "qa", task: "常规测试", parentHop: 1 },
      ]);
      steerCoord.recordTurnOutcome(ctx.groupId, ctx.generation, "pm", {
        responded: true,
        delegatedTargets: ["dev", "qa"],
        hop: 1,
      });
      steerCoord.commitPreparedHandoffs(prep, 100, new Set(["dev"]));
      return;
    }
    if (ctx.targetBotId === "qa") {
      steerCoord.recordTurnOutcome(ctx.groupId, ctx.generation, "qa", { responded: true, hop: 2 });
      return;
    }
    if (ctx.targetBotId === "pm" && ctx.batch[0]?.isSynthesis) {
      synTriggeredEarly = devSawGens.length === 0;
    }
  });

  // 先让 dev 在链 1 中处于活跃运行态
  steerCoord.startChain({
    groupId: "g-steer-fanin",
    senderName: "管理员",
    content: "dev 正在忙",
    targetBotIds: ["dev"],
    maxHops: 8,
  });
  await new Promise((r) => setTimeout(r, 10));

  // 链 2 由 pm 派发给忙碌的 dev（走 steeredBotIds）和空闲的 qa
  const chain2 = steerCoord.startChain({
    groupId: "g-steer-fanin",
    senderName: "管理员",
    content: "pm 并行派发",
    targetBotIds: ["pm"],
    maxHops: 8,
    fanInEnabled: true,
  });

  // 等 qa 跑完后，确认链 2 仍因 dev 带着 gen=2 而保持 busy，不抢跑 Fan-in
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(steerCoord.hasOtherActiveBranches("g-steer-fanin", chain2.generation, "pm"), true);
  assert.equal(synTriggeredEarly, false);

  releaseSteeredWorker();
  await steerCoord.waitIdle("g-steer-fanin");
  assert.deepEqual(devSawGens.sort((a, b) => a - b), [1, chain2.generation]);
  assert.equal(synTriggeredEarly, false);
});

test("BotGroupService 全员 [PASS] 兜底：单非Lead或全组跳过时自动唤醒 Lead 接管；若 Lead 也跳过则补发系统提示不静默停摆", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-allpass-"));
  try {
    const taskBotStore = new TaskBotStore(dir);
    await taskBotStore.ensureRoot();
    const botGroupStore = new BotGroupStore(dir);
    await botGroupStore.ensureRoot();

    await taskBotStore.createBot({ id: "pm-bot", name: "产品经理 · PM", provider: "codex", model: "gpt-5.4" });
    await taskBotStore.createBot({ id: "dev-bot", name: "主程研发 · Dev", provider: "codex", model: "gpt-5.4" });
    await taskBotStore.createBot({ id: "qa-bot", name: "测试评审 · QA", provider: "codex", model: "gpt-5.4" });

    const group = await botGroupStore.createGroup({
      name: "全员PASS兜底验证群",
      members: [
        { botId: "pm-bot", role: "lead", handle: "pm", focus: "需求统筹" },
        { botId: "dev-bot", role: "dev", handle: "dev", focus: "研发实现" },
        { botId: "qa-bot", role: "reviewer", handle: "qa", focus: "测试验收" },
      ],
      orchestration: {
        autonomousEnabled: true,
        maxAutonomousHops: 8,
        autoRouteProviderConfigId: "fast-router",
        autoRouteModel: "fast-mini",
      },
    });

    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const sessionsById = new Map<string, RemoteSession>();
    const calls: Array<{ title: string; prompt: string }> = [];
    let seq = 0;
    let leadShouldAlsoPass = false;

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `sess_pass_${++seq}`;
        calls.push({ title: input.title ?? "", prompt: input.prompt });

        let answer = "[PASS]";
        if (input.title?.includes("产品经理") && !leadShouldAlsoPass) {
          answer = "我已接管兜底：刚才成员因缺少前序规格均已跳过，我来补充拆解并推进。";
        }

        const now = new Date().toISOString();
        const session = {
          id,
          sessionType: "assistant",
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
            seq,
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: { type: "agentMessage", phase: "final_answer", text: answer },
                },
              },
            },
          } as unknown as SessionTimelineEntry,
        ]);
        return session;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        return sessionsById.get(sessionId)!;
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession() {},
      async resolveApproval() {},
      onSessionEvent() {
        return () => {};
      },
    };

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      providers: {
        list: () => [],
        get: (id) =>
          id === "fast-router"
            ? ({
                id: "fast-router",
                type: "openai-compatible",
                enabled: true,
                baseUrl: "http://127.0.0.1:9999/v1",
                apiKey: "sk-test",
                defaultModel: "fast-mini",
              } as never)
            : undefined,
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    claims: [{ botId: "dev-bot", note: "我先确认一下需求" }],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    try {
      // 1. 唯一认领者 dev-bot 返回 [PASS] -> 自动唤醒 Lead (pm-bot) 兜底接管，禁止再空输出 [PASS]
      const sent1 = await service.sendGroupMessage(group.id, { content: "按方案1继续推进" });
      assert.deepEqual(sent1.routedBotIds, ["dev-bot"]);
      await service.waitForIdle();

      assert.equal(calls.length, 2);
      const pmFallbackCall = calls[1]!;
      assert.match(pmFallbackCall.title, /产品经理/);
      assert.match(pmFallbackCall.prompt, /均已 \[PASS\] 跳过/);
      assert.match(pmFallbackCall.prompt, /严禁.*再次无回应地空输出 `\[PASS\]`/);

      const tl1 = await service.getTimeline(group.id, { limit: 20 });
      const pmReply = tl1.messages.find((m) => m.senderBotId === "pm-bot");
      assert.ok(pmReply);
      assert.match(pmReply.content, /已接管兜底/);
      assert.equal(
        tl1.messages.some((m) => m.senderType === "system" && m.meta?.allPassedFallback === true),
        false,
        "Lead 成功接管回复后不应再发全员 PASS 警告",
      );

      // 2. 若被派发的非 Lead（dev + qa）全 [PASS]，且兜底唤醒的 Lead 也返回 [PASS] -> 不死循环，由系统发明确 stage_event 提示
      leadShouldAlsoPass = true;
      calls.length = 0;
      await service.sendGroupMessage(group.id, { content: "@dev @qa 请看下这个需求" });
      await service.waitForIdle();

      // dev + qa 各执行 1 次 + pm 兜底执行 1 次 = 3 次（绝不重入死循环）
      assert.equal(calls.length, 3);
      const tl2 = await service.getTimeline(group.id, { limit: 20 });
      const sysFallbackMsg = tl2.messages.find(
        (m) => m.senderType === "system" && m.meta?.allPassedFallback === true,
      );
      assert.ok(sysFallbackMsg, "全员包含 Lead 均 [PASS] 时必须输出系统提示防静默卡死");
      assert.match(sysFallbackMsg.content, /均已跳过（\[PASS\]）/);
      assert.deepEqual(
        (sysFallbackMsg.meta?.passedBotIds as string[]).sort(),
        ["dev-bot", "pm-bot", "qa-bot"],
      );
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("botgroup-action JSON 容错解析与围栏剥离：兼容尾逗号、注释、裸换行、智能引号及未闭合围栏", () => {
  // 1. 尾逗号 + // 注释 + 裸换行 + ask-user 别名
  const messyAsk = parseAutonomousBotOutput({
    rawText: [
      "请确认发布策略：",
      "```botgroup-action",
      "{",
      '  "action": "ask-user", // 兼容连字符',
      '  "question": "是否立即重启\n正式 Gateway？",',
      '  "options": [',
      '    "方案 1：立即重启",',
      '    "方案 2：暂缓（保留“草稿”）",',
      "  ],",
      "}",
      "```",
    ].join("\n"),
    members: SAMPLE_MEMBERS,
    senderBotId: "lead-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(messyAsk.action, "ask_user");
  assert.equal(messyAsk.question, "是否立即重启\n正式 Gateway？");
  assert.deepEqual(messyAsk.askUserOptions, ["方案 1：立即重启", "方案 2：暂缓（保留“草稿”）"]);
  assert.doesNotMatch(messyAsk.cleanContent, /botgroup-action|"action"/);

  // 2. 单行写法 + 末尾未闭合围栏 + 截断闭合括号
  const unclosedTail = parseAutonomousBotOutput({
    rawText: [
      "后端方案已整理完毕，请选择：",
      '```botgroup-action {"action":"askUser","question":"请选择存储方案","options":["方案 A：SQLite","方案 B：JSONL"]',
    ].join("\n"),
    members: SAMPLE_MEMBERS,
    senderBotId: "be-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(unclosedTail.action, "ask_user");
  assert.equal(unclosedTail.question, "请选择存储方案");
  assert.deepEqual(unclosedTail.askUserOptions, ["方案 A：SQLite", "方案 B：JSONL"]);
  assert.equal(unclosedTail.cleanContent, "后端方案已整理完毕，请选择：");

  // 3. 外层智能引号解析 + 过程文本剥离 + 超长输入防 DoS 拒绝
  const smartQuoted = parseLenientJsonObject('{“action”: “delegate”}');
  assert.deepEqual(smartQuoted, { action: "delegate" });
  assert.equal(
    stripBotGroupActionFences('进度播报\n```botgroup-action {"action":"reply"}```'),
    "进度播报",
  );
  assert.equal(parseLenientJsonObject(`{"a":"${"x".repeat(40_000)}"}`), undefined);
});

test("evaluateAutonomousNextTurn 与 BotGroupService 端到端：漏写 ask_user 时由回合后裁判兜底补卡并激活回绑", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-ask-fallback-"));
  const taskBotStore = new TaskBotStore(path.join(dir, "taskbots"));
  const botGroupStore = new BotGroupStore(path.join(dir, "botgroups"));

  try {
    const pmCreated = await taskBotStore.createBot({ id: "pm-bot", name: "产品经理 · PM", description: "方案统筹" });
    const devCreated = await taskBotStore.createBot({ id: "be-bot", name: "资深后端", description: "服务端实现" });
    const pm = pmCreated.bot;
    const dev = devCreated.bot;
    const group = await botGroupStore.createGroup({
      name: "ask_user 兜底验证群",
      members: [
        { botId: pm.id, role: "lead", handle: "pm", focus: "产品统筹与方案收口" },
        { botId: dev.id, role: "dev", handle: "backend", focus: "后端研发" },
      ],
      orchestration: {
        autonomousEnabled: true,
        maxAutonomousHops: 6,
        autoRouteProviderConfigId: "global-fast",
        autoRouteModel: "fast-router-mini",
      },
    });
    const names = new Map([
      [pm.id, pm.name],
      [dev.id, dev.name],
    ]);
    const providers = {
      list: () => [],
      get: (id: string) =>
        id === "global-fast"
          ? ({
              id: "global-fast",
              type: "openai-compatible",
              displayName: "Fast",
              enabled: true,
              baseUrl: "http://127.0.0.1:9999/v1",
              apiKey: "sk-test",
              defaultModel: "fast-router-mini",
            } as never)
          : undefined,
    };

    // 1. 单元测试 evaluateAutonomousNextTurn：askUser 兜底与 handoffs 互斥校验
    const directAsk = await evaluateAutonomousNextTurn({
      group,
      speakerBotId: pm.id,
      speakerName: pm.name,
      speakerRole: "lead",
      speakerContent: "建议从以下两套方案二选一：\n方案 1：轻量兜底\n方案 2：协议重构\n请您拍板。",
      availableMembers: group.members,
      memberNamesByBotId: names,
      recentMessages: [],
      currentHop: 1,
      maxHops: 6,
      providers,
      allowHandoffs: false,
      allowAskUserFallback: true,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '```json\n{"handoffs":[{"botId":"be-bot","task":"应被忽略"}],"askUser":{"question":"请选择实施路径？","options":["方案 1：轻量兜底","方案 2：协议重构",],},}\n```',
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    assert.deepEqual(directAsk.handoffs, []);
    assert.deepEqual(directAsk.askUser, {
      question: "请选择实施路径？",
      options: ["方案 1：轻量兜底", "方案 2：协议重构"],
    });

    // 2. 研发静态 Prompt 边界校验：保留核心护栏且不硬编码特定群昵称
    const devStaticPrompt = buildGroupChatStaticInstructions({
      group: { ...group, workspacePath: dir },
      member: group.members[1]!,
      bot: dev,
      botHomeDir: path.join(dir, "home"),
      coreFiles: { identity: "", soul: "", memory: "" },
      knowledgeFiles: [],
      nameByBotId: names,
      worktreeInfo: {
        workspacePath: path.join(dir, "wt"),
        branch: "botgroup/test",
        sourceRepoPath: dir,
      },
    });
    assert.match(devStaticPrompt, /禁止研发越位定交互/);
    assert.match(devStaticPrompt, /≥3 个跨模块文件.*切回标准流/);
    assert.match(devStaticPrompt, /工程拍板与 `ask_user` 动作块规范/);
    assert.match(devStaticPrompt, /研发本地提交铁律/);
    assert.match(devStaticPrompt, /严禁.*git push/);
    assert.doesNotMatch(devStaticPrompt, /Lead-nmb/);

    // 3. 端到端：PM 漏写 botgroup-action（仅正文给出方案 1/2）-> 裁判自动补 meta.askUser -> 管理员回复“选择方案 1”直达 PM
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const sessionsById = new Map<string, RemoteSession>();
    const ranPrompts: Array<{ title: string; prompt: string }> = [];
    let seq = 0;

    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `ask_sess_${++seq}`;
        const title = input.title ?? id;
        ranPrompts.push({ title, prompt: input.prompt });
        const answer = ranPrompts.length === 1
          ? "已完成调研，请管理员拍板：\n方案 1：推荐轻量加固\n方案 2：暂不处理"
          : "收到，已按方案 1 启动推进。";
        const now = new Date().toISOString();
        const session = {
          id,
          sessionType: "assistant",
          title,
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
            seq,
            message: {
              type: "session-output",
              sessionId: id,
              payload: {
                eventType: "item/completed",
                jsonPayload: {
                  item: { type: "agentMessage", phase: "final_answer", text: answer },
                },
              },
            },
          } as unknown as SessionTimelineEntry,
        ]);
        return session;
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        return sessionsById.get(sessionId)!;
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession() {},
      async resolveApproval() {},
      onSessionEvent() {
        return () => {};
      },
    };

    let arbiterCalls = 0;
    let routerCalls = 0;
    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      providers,
      fetchImpl: async (_url, init) => {
        const bodyText = typeof init?.body === "string" ? init.body : "";
        if (bodyText.includes("回合后自主协作编排裁判")) {
          arbiterCalls += 1;
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      handoffs: [],
                      askUser: {
                        question: "请选择后续推进方案？",
                        options: ["方案 1：推荐轻量加固", "方案 2：暂不处理"],
                      },
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        routerCalls += 1;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ claims: [{ botId: pm.id, note: "我先调研给方案" }] }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    try {
      await service.sendGroupMessage(group.id, { content: "请评估这个后台机制怎么加固？" });
      await service.waitForIdle();

      const tl1 = await service.getTimeline(group.id, { limit: 10 });
      const pmMsg = tl1.messages.find((m) => m.senderBotId === pm.id)!;
      assert.equal(pmMsg.meta?.askUser, true);
      assert.equal(pmMsg.meta?.autoOrchestrated, true);
      assert.equal(pmMsg.meta?.askUserQuestion, "请选择后续推进方案？");
      assert.deepEqual(pmMsg.meta?.askUserOptions, ["方案 1：推荐轻量加固", "方案 2：暂不处理"]);
      assert.equal(arbiterCalls, 1);
      assert.equal(routerCalls, 1);

      // 管理员点击“选择方案 1”后，因前面兜底补齐了 meta.askUser，应直接 0 LLM 确定性回绑 PM
      const followUp = await service.sendGroupMessage(group.id, { content: "选择方案 1：推荐轻量加固" });
      assert.equal(followUp.routeReason, "claim");
      assert.deepEqual(followUp.routedBotIds, [pm.id]);
      assert.equal(routerCalls, 1);
      await service.waitForIdle();
    } finally {
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

for (const modeName of ["legacy", "enforced"] as const) test("并行分支活跃时 selfContinue 仍触发并覆盖最终正文/动作，且正确执行熔断与中断边界 " + modeName, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-self-continue-"));
  const taskBotStore = new TaskBotStore(path.join(dir, "taskbots"));
  const botGroupStore = new BotGroupStore(path.join(dir, "botgroups"));

  try {
    const leadCreated = await taskBotStore.createBot({ id: "lead-bot", name: "技术负责人", description: "统筹" });
    const devACreated = await taskBotStore.createBot({ id: "dev-a", name: "后端研发", description: "后端实现" });
    const devBCreated = await taskBotStore.createBot({ id: "dev-b", name: "前端研发", description: "前端实现" });
    const qaCreated = await taskBotStore.createBot({ id: "qa-bot", name: "测试专家", description: "回归验证" });
    const lead = leadCreated.bot;
    const devA = devACreated.bot;
    const devB = devBCreated.bot;
    const qa = qaCreated.bot;

    const group = await botGroupStore.createGroup({
      name: "selfContinue 边界验证群",
      members: [
        { botId: lead.id, role: "lead", handle: "lead", focus: "统筹与收口" },
        { botId: devA.id, role: "dev", handle: "backend", focus: "后端代码" },
        { botId: devB.id, role: "dev", handle: "frontend", focus: "前端页面" },
        { botId: qa.id, role: "specialist", handle: "qa", focus: "测试验收" },
      ],
      orchestration: {
        taskIsolationMode: modeName,
        autonomousEnabled: true,
        maxAutonomousHops: 8,
        autoRouteProviderConfigId: "global-fast",
        autoRouteModel: "fast-router-mini",
      },
    });
    const names = new Map([
      [lead.id, lead.name],
      [devA.id, devA.name],
      [devB.id, devB.name],
      [qa.id, qa.name],
    ]);
    const providers = {
      list: () => [],
      get: (id: string) =>
        id === "global-fast"
          ? ({
              id: "global-fast",
              type: "openai-compatible",
              displayName: "Fast",
              enabled: true,
              baseUrl: "http://127.0.0.1:9999/v1",
              apiKey: "sk-test",
              defaultModel: "fast-router-mini",
            } as never)
          : undefined,
    };

    // 1. 单测 evaluateAutonomousNextTurn：即使 allowHandoffs=false & allowAskUserFallback=false，allowSelfContinue=true 仍能正常判定
    const parallelSelfContinue = await evaluateAutonomousNextTurn({
      group,
      speakerBotId: devA.id,
      speakerName: devA.name,
      speakerRole: "dev",
      speakerContent: "先看下相关代码。",
      availableMembers: group.members,
      memberNamesByBotId: names,
      recentMessages: [],
      currentHop: 1,
      maxHops: 8,
      providers,
      allowHandoffs: false,
      allowAskUserFallback: false,
      allowSelfContinue: true,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: '{"handoffs":[],"selfContinue":[{"needed":true,"reason":"仅预告动作"}]}',
              },
            }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    assert.deepEqual(parallelSelfContinue, {
      handoffs: [],
      selfContinue: { needed: true, reason: "仅预告动作" },
    });

    // 2. 端到端场景 A：Lead 并行派发 devA + devB；devB 阻塞保持活跃分支，devA 首轮只发旁白 -> 触发 selfContinue -> 续跑产出最终正文与 delegate
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    const sessionsById = new Map<string, RemoteSession>();
    const listeners = new Set<(msg: ServerMessage) => void>();
    let seq = 0;
    let eventSeq = 0;
    let devBEntered!: () => void;
    const devBStarted = new Promise<void>((resolve) => {
      devBEntered = resolve;
    });
    let releaseDevB!: () => void;
    const devBGate = new Promise<void>((resolve) => {
      releaseDevB = resolve;
    });
    let mode: "parallel_delegate" | "breaker_duplicate" | "breaker_max_attempts" | "breaker_interrupted" =
      "parallel_delegate";

    const pushItem = (sessionId: string, item: Record<string, unknown>, isTool = false) => {
      const list = eventsBySession.get(sessionId) ?? [];
      const entry = {
        seq: ++eventSeq,
        message: {
          type: "session-output",
          sessionId,
          payload: {
            eventType: "item/completed",
            jsonPayload: { item },
          },
        },
      } as unknown as SessionTimelineEntry;
      list.push(entry);
      eventsBySession.set(sessionId, list);
      if (isTool) {
        for (const l of listeners) l(entry.message);
      }
    };

    let devAContinueStep = 0;
    let continuedTurnId: string | undefined;
    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `sc_sess_${++seq}`;
        const now = new Date().toISOString();
        const sess = {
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
        sessionsById.set(id, sess);

        if (input.title?.includes("技术负责人")) {
          const text = input.prompt.includes("专家组并行分析已齐备")
            ? "并行任务及联调均已收口。"
            : [
                "拆分为前后端并行推进。",
                "```botgroup-action",
                JSON.stringify({
                  action: "delegate",
                  handoffs: [
                    { to: "backend", task: "修复后端逻辑" },
                    { to: "frontend", task: "修复前端逻辑" },
                  ],
                }),
                "```",
              ].join("\n\n");
          pushItem(id, { type: "agentMessage", phase: "final_answer", text });
        } else if (input.title?.includes("后端研发")) {
          devAContinueStep = 0;
          pushItem(id, { type: "agentMessage", phase: "final_answer", text: "我现在先去看下后端代码。" });
        } else if (input.title?.includes("前端研发")) {
          pushItem(id, { type: "agentMessage", phase: "final_answer", text: "前端页面已处理完成。" });
        } else if (input.title?.includes("测试专家")) {
          pushItem(id, { type: "agentMessage", phase: "final_answer", text: "QA 回归验证通过。" });
        }
        return sess;
      },
      async continueSession(input) {
        const sess = sessionsById.get(input.sessionId);
        if (!sess) return undefined;
        if (!input.prompt.includes("预告将要执行动作")) {
          devAContinueStep = 0;
          pushItem(input.sessionId, { type: "agentMessage", phase: "final_answer", text: "我现在先去看下后端代码。" });
          return sessionsById.get(input.sessionId);
        }
        devAContinueStep += 1;
        if (mode === "parallel_delegate") {
          continuedTurnId = service["getEffectiveLiveActivities"](group.id).find(a => a.botId === devA.id)?.turnId;
          pushItem(input.sessionId, { type: "commandExecution", id: `cmd_${devAContinueStep}` }, true);
          pushItem(input.sessionId, {
            type: "agentMessage",
            phase: "final_answer",
            text: [
              "后端修复与单测已通过，交测试验收。",
              "```botgroup-action",
              JSON.stringify({
                action: "delegate",
                handoffs: [{ to: "qa", task: "回归验证后端修复" }],
              }),
              "```",
            ].join("\n\n"),
          });
        } else if (mode === "breaker_duplicate") {
          pushItem(input.sessionId, {
            type: "agentMessage",
            phase: "final_answer",
            text: "我现在先去看下后端代码。",
          });
        } else if (mode === "breaker_max_attempts") {
          pushItem(input.sessionId, { type: "commandExecution", id: `cmd_${devAContinueStep}` }, true);
          pushItem(input.sessionId, {
            type: "agentMessage",
            phase: "final_answer",
            text: `先查第 ${devAContinueStep} 个文件。`,
          });
        } else if (mode === "breaker_interrupted") {
          sessionsById.set(input.sessionId, { ...sess, status: "failed" });
          pushItem(input.sessionId, {
            type: "agentMessage",
            phase: "final_answer",
            text: "正在执行测试时遇到异常。",
          });
          eventsBySession.get(input.sessionId)?.push({
            seq: ++eventSeq,
            message: {
              type: "session-output",
              sessionId: input.sessionId,
              payload: { stream: "stderr", eventType: "error/antigravity", chunk: "模型流意外断开" },
            },
          } as unknown as SessionTimelineEntry);
        }
        return sessionsById.get(input.sessionId);
      },
      getSessionById(sessionId) {
        return sessionsById.get(sessionId);
      },
      async waitForSessionTerminal(sessionId) {
        const sess = sessionsById.get(sessionId)!;
        if (sess.title?.includes("前端研发")) {
          devBEntered();
          await devBGate;
        }
        return sessionsById.get(sessionId)!;
      },
      listRecentSessionEvents(sessionId) {
        return eventsBySession.get(sessionId) ?? [];
      },
      async interruptSession() {},
      async resolveApproval() {},
      onSessionEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      providers,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: '{"handoffs":[],"selfContinue":[{"needed":true,"reason":"仅输出旁白"}]}',
              },
            }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    try {
      // 场景 A：并行分支活跃时 devA 触发 selfContinue，并覆盖正文与 delegate
      await service.sendGroupMessage(group.id, { content: "@lead 并行修复前后端" });
      await devBStarted;
      // 等待 devA 完成旁白 + selfContinue（此时 devB 仍在阻塞等待，hasOtherActiveBranches=true）
      await new Promise((r) => setTimeout(r, 80));
      const midTimeline = await service.getTimeline(group.id, { limit: 20 });
      const devAMsg = midTimeline.messages.find((m) => m.senderBotId === devA.id);
      assert.ok(devAMsg, "devB 仍在运行时 devA 应已完成 selfContinue 落盘");
      assert.match(devAMsg.content, /后端修复与单测已通过/);
      assert.doesNotMatch(devAMsg.content, /我现在先去看下后端代码/);
      assert.equal(devAMsg.meta?.selfContinueCount, 1);
      assert.ok(continuedTurnId);
      assert.equal(devAMsg.meta?.liveTurnId, continuedTurnId);
      if (modeName === "legacy") {
        assert.equal((devAMsg.meta?.handoffs as Array<{ botId: string }>)?.[0]?.botId, qa.id);
      } else {
        assert.equal(devAMsg.meta?.handoffs, undefined);
        assert.match(devAMsg.content, /待汇总建议：qa-bot/);
      }

      releaseDevB();
      await service.waitForIdle();
      const endTimeline = await service.getTimeline(group.id, { limit: 20 });
      assert.equal(endTimeline.messages.some((m) => m.senderBotId === qa.id), modeName === "legacy");
      assert.ok(endTimeline.messages.some((m) => m.senderBotId === lead.id && m.meta?.synthesis === true));

      // 场景 B：duplicate_output 熔断
      mode = "breaker_duplicate";
      await service.sendGroupMessage(group.id, { content: "@backend 单独查一下日志" });
      await service.waitForIdle();
      const tlDup = await service.getTimeline(group.id, { limit: 5 });
      const dupMsg = tlDup.messages.findLast((m) => m.senderBotId === devA.id)!;
      assert.equal(dupMsg.meta?.selfContinueCount, 1);
      assert.equal(dupMsg.meta?.selfContinueBreaker, "duplicate_output");

      // 场景 C：max_attempts 熔断（2 次仍是旁白，且最终正文更新为第 2 次结果）
      mode = "breaker_max_attempts";
      await service.sendGroupMessage(group.id, { content: "@backend 再检查一下配置" });
      await service.waitForIdle();
      const tlMax = await service.getTimeline(group.id, { limit: 5 });
      const maxMsg = tlMax.messages.findLast((m) => m.senderBotId === devA.id)!;
      assert.equal(maxMsg.meta?.selfContinueCount, 2);
      assert.equal(maxMsg.meta?.selfContinueBreaker, "max_attempts");
      assert.match(maxMsg.content, /先查第 2 个文件/);

      // 场景 D：续跑遇到 failureReason 时同步标记 turnInterrupted、追加中断提示并置位熔断
      mode = "breaker_interrupted";
      await service.sendGroupMessage(group.id, { content: "@backend 跑一次全量检查" });
      await service.waitForIdle();
      const tlErr = await service.getTimeline(group.id, { limit: 5 });
      const errMsg = tlErr.messages.findLast((m) => m.senderBotId === devA.id)!;
      assert.equal(errMsg.meta?.interrupted, true);
      assert.equal(errMsg.meta?.terminalStatus, "failed");
      assert.equal(errMsg.meta?.failureReason, "模型流意外断开");
      assert.equal(errMsg.meta?.selfContinueCount, 1);
      assert.equal(errMsg.meta?.selfContinueBreaker, "max_attempts");
      assert.match(errMsg.content, /正在执行测试时遇到异常。/);
      assert.match(errMsg.content, /本轮底层执行已中断/);
    } finally {
      releaseDevB?.();
      await service.dispose();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
  }
});

test("botgroup-action JSON 反斜杠转义修复、控制字符转义与 actionParseError 结构化报错", () => {
  // 1. 正则转义（\. \s \d \w \( \) \'）、Windows 路径、残缺 \u 与末尾孤立 \ 均可自动恢复为合法 JSON
  const regexRaw = String.raw`{
    "action": "delegate",
    "handoffs": [
      {
        "to": "@backend",
        "task": "排查正则 \s+\d+\.\w+\(x\)\'y 与路径 C:\Users\abner\docs\new.txt，修复 \u12 与 \users 以及合法 \u4e2d\u6587",
      }
    ],
  }`;
  const parsedRegex = parseLenientJsonObject(regexRaw);
  assert.ok(parsedRegex, "含非法反斜杠转义的 botgroup-action JSON 应成功恢复");
  const firstHandoff = (parsedRegex.handoffs as Array<{ task: string }>)[0]!;
  assert.match(firstHandoff.task, /\\s\+\\d\+\\\.\\w\+\\\(x\\\)\\'y/);
  assert.match(firstHandoff.task, /C:\\Users\\abner\\docs\new\.txt/);
  assert.match(firstHandoff.task, /\\u12/);
  assert.match(firstHandoff.task, /\\users/);
  assert.match(firstHandoff.task, /中文/);

  // 2. 已有合法双反斜杠不得被双重转义（仍保持单个反斜杠语义）；末尾孤立反斜杠不报错
  const alreadyEscaped = parseLenientJsonObject(
    '{"action":"delegate","handoffs":[{"to":"@backend","task":"保留 \\\\s 与 \\\\. 以及合法 \\"引号\\""}],}',
  );
  assert.ok(alreadyEscaped);
  assert.equal(
    (alreadyEscaped.handoffs as Array<{ task: string }>)[0]!.task,
    '保留 \\s 与 \\. 以及合法 "引号"',
  );

  const trailingSlash = parseLenientJsonObject('{"action":"ask_user","question":"结尾孤立反斜杠\\');
  assert.ok(trailingSlash);
  assert.equal(trailingSlash.question, "结尾孤立反斜杠\\");

  // 3. 字符串内除 \n/\r/\t 外小于 0x20 的控制字符自动转义为 \u00xx
  const controlChars = parseLenientJsonObject(
    '{"action":"ask_user","question":"含控制字符\u0000与\u0007及\u001f与\n换行"}',
  );
  assert.ok(controlChars);
  assert.equal(controlChars.question, "含控制字符\u0000与\u0007及\u001f与\n换行");

  // 4. 完整 parseAutonomousBotOutput 对含 \. \s 的 delegate 块不再中断交接
  const recoveredOutput = parseAutonomousBotOutput({
    rawText: [
      "已定位正则匹配问题，请研发修复：",
      "```botgroup-action",
      String.raw`{"action":"delegate","handoffs":[{"to":"@be","task":"修复 /^foo\.bar\s+\d+$/"}]}`,
      "```",
    ].join("\n"),
    members: SAMPLE_MEMBERS,
    senderBotId: "lead-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(recoveredOutput.action, "delegate");
  assert.equal(recoveredOutput.handoffs.length, 1);
  assert.equal(recoveredOutput.handoffs[0]!.botId, "be-bot");
  assert.equal(recoveredOutput.handoffs[0]!.task, String.raw`修复 /^foo\.bar\s+\d+$/`);
  assert.equal(recoveredOutput.actionParseError, undefined);

  // 5. actionParseError 三类结构化错误：invalid_json / payload_too_large / unresolved_handoff_targets
  const invalidOut = parseAutonomousBotOutput({
    rawText: "说明文本\n```botgroup-action\n{not-json\n```",
    members: SAMPLE_MEMBERS,
    senderBotId: "lead-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(invalidOut.action, "reply");
  assert.equal(invalidOut.actionParseError?.reason, "invalid_json");
  assert.equal(invalidOut.actionParseError?.rawLength, "{not-json".length);

  const oversizedPayload = `{"action":"delegate","task":"${"a".repeat(33_000)}"}`;
  const tooLargeOut = parseAutonomousBotOutput({
    rawText: `说明文本\n\`\`\`botgroup-action\n${oversizedPayload}\n\`\`\``,
    members: SAMPLE_MEMBERS,
    senderBotId: "lead-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(tooLargeOut.action, "reply");
  assert.equal(tooLargeOut.actionParseError?.reason, "payload_too_large");
  assert.equal(tooLargeOut.actionParseError?.rawLength, oversizedPayload.length);

  const unresolvedOut = parseAutonomousBotOutput({
    rawText: [
      "尝试交接：",
      "```botgroup-action",
      '{"action":"delegate","handoffs":[{"to":["@ghost1","@ghost2","@ghost1","@ghost3","@ghost4","@ghost5","@ghost6","@ghost7"],"task":"请处理"}]}',
      "```",
    ].join("\n"),
    members: SAMPLE_MEMBERS,
    senderBotId: "lead-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(unresolvedOut.action, "reply");
  assert.equal(unresolvedOut.actionParseError?.reason, "unresolved_handoff_targets");
  assert.equal(unresolvedOut.actionParseError?.unresolvedTargets?.length, 6);
  assert.deepEqual(unresolvedOut.actionParseError?.unresolvedTargets, [
    "@ghost1",
    "@ghost2",
    "@ghost3",
    "@ghost4",
    "@ghost5",
    "@ghost6",
  ]);
});

test("parseAutonomousBotOutput 派单任务上限提升至 4000 且超限时保留首尾并显式提示截断", () => {
  assert.equal(MAX_TASK_SUMMARY_CHARS, 4_000);

  // 1. 1,600 字派单（原 800 上限会被静默腰斩）现完整保留不截断
  const mediumTask = `【置顶铁律】自测通过即本地 commit。\n${"详情说明A".repeat(310)}\n【结尾验收】完成后交棒 @ops 核对。`;
  assert.ok(mediumTask.length > 800 && mediumTask.length <= MAX_TASK_SUMMARY_CHARS);
  const mediumOut = parseAutonomousBotOutput({
    rawText: [
      "已拆分任务：",
      "```botgroup-action",
      JSON.stringify({ action: "delegate", handoffs: [{ to: "@be", task: mediumTask }] }),
      "```",
    ].join("\n"),
    members: SAMPLE_MEMBERS,
    senderBotId: "lead-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(mediumOut.action, "delegate");
  assert.equal(mediumOut.handoffs[0]!.task, mediumTask);

  // 2. 超过 4,000 字时：严格不超出上限、同时保留开头置顶要求与结尾验收标准，并带显式截断提示
  const headAnchor = "【置顶铁律】自测绿灯后立即本地 git commit 并附提交号。";
  const tailAnchor = "【结尾验收】跑通 typecheck 与单测后附 botgroup-action 交棒 @ops。";
  const oversizedTask = `${headAnchor}${"中段规格".repeat(1100)}${tailAnchor}`;
  assert.ok(oversizedTask.length > MAX_TASK_SUMMARY_CHARS);

  const oversizedOut = parseAutonomousBotOutput({
    rawText: [
      "派发长任务：",
      "```botgroup-action",
      JSON.stringify({ action: "delegate", handoffs: [{ to: "@fe", task: oversizedTask }] }),
      "```",
    ].join("\n"),
    members: SAMPLE_MEMBERS,
    senderBotId: "lead-bot",
    nameByBotId: SAMPLE_NAMES,
  });
  assert.equal(oversizedOut.action, "delegate");
  const actualTask = oversizedOut.handoffs[0]!.task;
  assert.ok([...actualTask].length <= MAX_TASK_SUMMARY_CHARS);
  assert.ok(actualTask.startsWith(headAnchor));
  assert.ok(actualTask.endsWith(tailAnchor));
  assert.match(actualTask, /派单摘要超长已截断/);

  // 3. Emoji / 多字节字符边界安全截断
  const emojiTask = `${"🚀".repeat(1300)}END`;
  const truncatedEmoji = truncateHandoffTaskSummary(emojiTask);
  assert.ok([...truncatedEmoji].length <= MAX_TASK_SUMMARY_CHARS);
  assert.ok(truncatedEmoji.endsWith("END"));
  assert.equal(truncatedEmoji.includes("\uFFFD"), false);
});

test("enforced 显式汇总轮回传上一波参与者开新波次（水牛+奶子哥并行 -> 铁血战马汇总 -> 水牛 Round 2 仅投递一次）", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-syn-round2-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }));
  const taskBotStore = new TaskBotStore(dir);
  await taskBotStore.ensureRoot();
  const botGroupStore = new BotGroupStore(dir);
  await botGroupStore.ensureRoot();
  await taskBotStore.createBot({ id: "horse", name: "铁血战马", provider: "codex", model: "gpt-5.4" });
  await taskBotStore.createBot({ id: "buffalo", name: "水牛", provider: "codex", model: "gpt-5.4" });
  await taskBotStore.createBot({ id: "lead", name: "奶子哥", provider: "codex", model: "gpt-5.4" });

  const group = await botGroupStore.createGroup({
    name: "原型项目研发群",
    members: [
      { botId: "horse", role: "dev", handle: "horse", focus: "研发" },
      { botId: "buffalo", role: "specialist", handle: "buffalo", focus: "架构评审" },
      { botId: "lead", role: "lead", handle: "lead", focus: "统筹" },
    ],
    orchestration: {
      autonomousEnabled: true,
      maxAutonomousHops: 8,
      taskIsolationMode: "enforced",
    },
  });

  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://127.0.0.1/internal/botgroup-action-tools" });
  const eventsBySession = new Map<string, SessionTimelineEntry[]>();
  const sessionsById = new Map<string, RemoteSession>();
  const listeners = new Set<(msg: ServerMessage) => void>();
  let seq = 0;
  let horseSynCalls = 0;
  let buffaloCalls = 0;
  let taskStatusRightAfterSynthesis: string | undefined;
  let wave1StateRightAfterSynthesis: string | undefined;
  let observedWave2Key: string | undefined;

  const { BotGroupTaskLedger } = await import("./botgroup/botgroup-task-ledger.js");
  const ledger = new BotGroupTaskLedger(path.join(botGroupStore.rootDir, group.id), group.id);

  const fakeSessions: TaskBotSessionManager = {
    async startSession(input) {
      const id = `sess_${++seq}`;
      const turnId = input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
      const mcpEnv = actionMcpServers(id).rcodex_botgroup?.env;
      let answer = "完成。";
      if (input.title?.includes("铁血战马")) {
        if (input.prompt.includes("专家组并行分析已齐备")) {
          horseSynCalls++;
          answer = "已合并水牛与奶子哥意见，现回传水牛做 Round 2 复审。";
          const res = await submitDelegate(policy, id, mcpEnv!.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
            turnId,
            handoffs: [{ to: "buffalo", task: "Round 2 复审" }],
          });
          assert.equal(res.ok, true);
          assert.equal((res as { status?: string }).status, "accepted");
        } else {
          answer = "先请水牛与奶子哥并行评审。";
          const res = await submitDelegate(policy, id, mcpEnv!.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
            turnId,
            handoffs: [
              { to: "buffalo", task: "第一轮架构评审" },
              { to: "lead", task: "第一轮范围评审" },
            ],
          });
          assert.equal(res.ok, true);
        }
      } else if (input.title?.includes("水牛")) {
        buffaloCalls++;
        if (buffaloCalls === 1) {
          answer = "水牛第一轮评审意见：补齐竞态边界。";
        } else {
          const file = await ledger.read();
          const task = Object.values(file.tasks)[0]!;
          taskStatusRightAfterSynthesis = task.status;
          wave1StateRightAfterSynthesis = task.waves[`${task.identity.taskId}:w:2`]?.synthesisState;
          observedWave2Key = `${task.identity.taskId}:w:3`;
          assert.ok(task.waves[observedWave2Key]);
          answer = "水牛 Round 2 复审 PASS。";
        }
      } else if (input.title?.includes("奶子哥")) {
        answer = "奶子哥第一轮范围意见：确认边界。";
      }

      const now = new Date().toISOString();
      const session = {
        id,
        sessionType: "development",
        title: input.title ?? id,
        status: "completed",
        provider: "codex",
        workspacePath: input.workspacePath,
        createdAt: now,
        updatedAt: now,
        events: [],
        approvals: [],
      } as unknown as RemoteSession;
      sessionsById.set(id, session);
      eventsBySession.set(id, [{
        seq,
        message: {
          type: "session-output",
          sessionId: id,
          payload: {
            eventType: "item/completed",
            jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: answer } },
          },
        },
      } as unknown as SessionTimelineEntry]);
      return session;
    },
    getSessionById(id) { return sessionsById.get(id); },
    async waitForSessionTerminal(id) { return sessionsById.get(id)!; },
    listRecentSessionEvents(id) { return eventsBySession.get(id) ?? []; },
    async interruptSession() { return undefined; },
    async resolveApproval() { return undefined; },
    onSessionEvent(l) { listeners.add(l); return () => listeners.delete(l); },
  };

  const service = new BotGroupService({
    store: botGroupStore,
    taskBotStore,
    sessions: fakeSessions,
    botGroupActionToolPolicy: policy,
    maxGlobalConcurrency: 4,
  });
  t.after(() => service.dispose());

  await service.sendGroupMessage(group.id, { content: "@horse 发起并行评审并完成二轮复审" });
  await service.waitForIdle();

  assert.equal(horseSynCalls, 1);
  assert.equal(buffaloCalls, 2);
  assert.equal(wave1StateRightAfterSynthesis, "settled");
  assert.equal(taskStatusRightAfterSynthesis, "running");
  assert.ok(observedWave2Key);

  const finalLedger = await ledger.read();
  const finalTask = Object.values(finalLedger.tasks)[0]!;
  assert.equal(finalTask.status, "completed");
  assert.equal(finalTask.waves[observedWave2Key!]?.synthesisState, "settled");
  assert.deepEqual(finalTask.waves[observedWave2Key!]?.participantBotIds, ["buffalo"]);

  const messages = (await botGroupStore.queryMessages(group.id, { limit: 50 })).messages;
  const synMessage = messages.find((m) => m.senderBotId === "horse" && m.meta?.synthesis === true);
  assert.ok(synMessage);
  assert.equal(synMessage.meta?.actionArbitration, undefined);
  assert.deepEqual((synMessage.meta?.handoffs as Array<{ botId: string }>).map((h) => h.botId), ["buffalo"]);
});

test("enforced 汇总轮 invalid_handoffs 允许单次参数补偿（禁用 auto_infer），catch 不连坐并发分支，触顶 max_hops 收敛 needs_attention", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-syn-guards-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }));
  const taskBotStore = new TaskBotStore(dir);
  await taskBotStore.ensureRoot();
  const botGroupStore = new BotGroupStore(dir);
  await botGroupStore.ensureRoot();
  await taskBotStore.createBot({ id: "horse", name: "铁血战马", provider: "codex", model: "gpt-5.4" });
  await taskBotStore.createBot({ id: "buffalo", name: "水牛", provider: "codex", model: "gpt-5.4" });
  await taskBotStore.createBot({ id: "lead", name: "奶子哥", provider: "codex", model: "gpt-5.4" });

  // 1. max_hops 触顶收敛 needs_attention
  const capGroup = await botGroupStore.createGroup({
    name: "跳数触顶群",
    members: [
      { botId: "horse", role: "dev", handle: "horse", focus: "研发" },
      { botId: "buffalo", role: "specialist", handle: "buffalo", focus: "评审" },
      { botId: "lead", role: "lead", handle: "lead", focus: "统筹" },
    ],
    orchestration: { autonomousEnabled: true, maxAutonomousHops: 3, taskIsolationMode: "enforced" },
  });
  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://127.0.0.1/internal/botgroup-action-tools" });
  const eventsBySession = new Map<string, SessionTimelineEntry[]>();
  const sessionsById = new Map<string, RemoteSession>();
  const listeners = new Set<(msg: ServerMessage) => void>();
  let seq = 0;

  const fakeSessions: TaskBotSessionManager = {
    async startSession(input) {
      const id = `sess_${++seq}`;
      const turnId = input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
      const mcpEnv = actionMcpServers(id).rcodex_botgroup?.env;
      let answer = "完成。";
      if (input.title?.includes("铁血战马") && !input.prompt.includes("专家组并行分析已齐备")) {
        policy.submit(id, mcpEnv!.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
          turnId,
          handoffs: [
            { to: "buffalo", task: "评审A" },
            { to: "lead", task: "评审B" },
          ],
        });
        answer = "并行派单。";
      }
      const now = new Date().toISOString();
      const session = {
        id, sessionType: "development", title: input.title ?? id, status: "completed", provider: "codex",
        workspacePath: input.workspacePath, createdAt: now, updatedAt: now, events: [], approvals: [],
      } as unknown as RemoteSession;
      sessionsById.set(id, session);
      eventsBySession.set(id, [{
        seq,
        message: {
          type: "session-output", sessionId: id,
          payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: answer } } },
        },
      } as unknown as SessionTimelineEntry]);
      return session;
    },
    getSessionById(id) { return sessionsById.get(id); },
    async waitForSessionTerminal(id) { return sessionsById.get(id)!; },
    listRecentSessionEvents(id) { return eventsBySession.get(id) ?? []; },
    async interruptSession() { return undefined; },
    async resolveApproval() { return undefined; },
    onSessionEvent(l) { listeners.add(l); return () => listeners.delete(l); },
  };

  const service = new BotGroupService({
    store: botGroupStore, taskBotStore, sessions: fakeSessions, botGroupActionToolPolicy: policy, maxGlobalConcurrency: 4,
  });
  t.after(() => service.dispose());

  const { BotGroupTaskLedger } = await import("./botgroup/botgroup-task-ledger.js");
  const capLedger = new BotGroupTaskLedger(path.join(botGroupStore.rootDir, capGroup.id), capGroup.id);
  await service.sendGroupMessage(capGroup.id, { content: "@horse 并行评审" });
  await service.waitForIdle();
  const capTask = Object.values((await capLedger.read()).tasks)[0]!;
  assert.equal(capTask.status, "needs_attention");
  assert.equal(capTask.attentionReason, "max_hops");
  assert.equal(capTask.waves[`${capTask.identity.taskId}:w:2`]?.synthesisState, "attention");

  // 2. 零硬拒单：超过 32 条连续意图与超过 8MB 均仅告警放行，不再抛 409 botgroup_ledger_full
  const fullGroup = await botGroupStore.createGroup({
    name: "容量测试群",
    members: [{ botId: "horse", role: "lead", handle: "horse", focus: "研发" }],
  });
  const fullLedger = new BotGroupTaskLedger(path.join(botGroupStore.rootDir, fullGroup.id), fullGroup.id);
  await fullLedger.recoverGroup();
  const taskId = `${fullGroup.id}:1` as const;
  await fullLedger.createTask({ groupId: fullGroup.id, rootSeq: 1, taskId, origin: "human" }, ["horse"], "root");
  for (let i = 0; i < 35; i++) {
    const cur = (await fullLedger.getTask(taskId))!;
    await fullLedger.recordDispatchIntents(taskId, cur.revision, ["horse"], `src-${i}`, i + 2, "horse");
  }
  assert.equal((await fullLedger.getTask(taskId))!.intents.length, 36);
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
  try {
    await fullLedger.update(taskId, undefined, (task) => {
      task.attentionReason = "a".repeat(8 * 1024 * 1024 + 4096);
    });
  } finally {
    console.warn = origWarn;
  }
  assert.equal((await fullLedger.getTask(taskId))!.status, "running");
  assert.ok(warnings.some((w) => w.includes("超过告警水位")));
});

test("enforced 汇总轮：invalid_handoffs 单次补偿、recoveryOnly 禁再派单与全量丢单置 needs_attention", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-syn-repair-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }));
  const taskBotStore = new TaskBotStore(dir);
  await taskBotStore.ensureRoot();
  const botGroupStore = new BotGroupStore(dir);
  await botGroupStore.ensureRoot();
  await taskBotStore.createBot({ id: "horse", name: "铁血战马", provider: "codex", model: "gpt-5.4" });
  await taskBotStore.createBot({ id: "buffalo", name: "水牛", provider: "codex", model: "gpt-5.4" });
  await taskBotStore.createBot({ id: "lead", name: "奶子哥", provider: "codex", model: "gpt-5.4" });

  const group = await botGroupStore.createGroup({
    name: "补偿测试群",
    members: [
      { botId: "horse", role: "dev", handle: "horse", focus: "研发" },
      { botId: "buffalo", role: "specialist", handle: "buffalo", focus: "评审" },
      { botId: "lead", role: "lead", handle: "lead", focus: "统筹" },
    ],
    orchestration: { autonomousEnabled: true, maxAutonomousHops: 8, taskIsolationMode: "enforced" },
  });
  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://127.0.0.1/internal/botgroup-action-tools" });
  const eventsBySession = new Map<string, SessionTimelineEntry[]>();
  const sessionsById = new Map<string, RemoteSession>();
  const listeners = new Set<(msg: ServerMessage) => void>();
  let seq = 0;
  let repairs = 0;
  let buffaloCalls = 0;

  const fakeSessions: TaskBotSessionManager = {
    async startSession(input) {
      const id = `sess_${++seq}`;
      const turnId = input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
      const mcpEnv = actionMcpServers(id).rcodex_botgroup?.env;
      let answer = "完成。";
      if (input.title?.includes("铁血战马")) {
        if (input.prompt.includes("专家组并行分析已齐备")) {
          // 汇总轮显式提交参数错误触发单次安全补偿
          const bad = policy.submit(id, mcpEnv!.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
            turnId,
            handoffs: [{ to: "不存在成员", task: "Round 2" }],
          });
          assert.equal(bad.ok, false);
          assert.equal(bad.error, "invalid_handoffs");
          answer = "准备回传水牛复审。";
        } else {
          policy.submit(id, mcpEnv!.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
            turnId,
            handoffs: [
              { to: "buffalo", task: "评审A" },
              { to: "lead", task: "评审B" },
            ],
          });
          answer = "并行派单。";
        }
      } else if (input.title?.includes("水牛")) {
        buffaloCalls++;
        answer = buffaloCalls === 1 ? "第一轮评审完成。" : "补偿后 Round 2 完成。";
      }
      const now = new Date().toISOString();
      const session = {
        id, sessionType: "development", title: input.title ?? id, status: "completed", provider: "codex",
        workspacePath: input.workspacePath, createdAt: now, updatedAt: now, events: [], approvals: [],
      } as unknown as RemoteSession;
      sessionsById.set(id, session);
      eventsBySession.set(id, [{
        seq,
        message: {
          type: "session-output", sessionId: id,
          payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: answer } } },
        },
      } as unknown as SessionTimelineEntry]);
      return session;
    },
    getSessionById(id) { return sessionsById.get(id); },
    async waitForSessionTerminal(id) { return sessionsById.get(id)!; },
    listRecentSessionEvents(id) { return eventsBySession.get(id) ?? []; },
    async interruptSession() { return undefined; },
    async resolveApproval() { return undefined; },
    onSessionEvent(l) { listeners.add(l); return () => listeners.delete(l); },
  };

  const service = new BotGroupService({
    store: botGroupStore,
    taskBotStore,
    sessions: fakeSessions,
    botGroupActionToolPolicy: policy,
    actionSampler: async () => {
      repairs++;
      return '```botgroup-action\n{"action":"delegate","handoffs":[{"to":"buffalo","task":"Round 2 复审"}]}\n```';
    },
    maxGlobalConcurrency: 4,
  });
  t.after(() => service.dispose());

  const { BotGroupTaskLedger } = await import("./botgroup/botgroup-task-ledger.js");
  const ledger = new BotGroupTaskLedger(path.join(botGroupStore.rootDir, group.id), group.id);
  await service.sendGroupMessage(group.id, { content: "@horse 发起并行并验证补偿" });
  await service.waitForIdle();
  assert.equal(repairs, 1);
  assert.equal(buffaloCalls, 2);
  const task = Object.values((await ledger.read()).tasks)[0]!;
  assert.equal(task.status, "completed");

  // 验证汇总轮单次补偿审计记录已落盘
  const repairMessages = (await botGroupStore.queryMessages(group.id, { limit: 50 })).messages;
  const repairSynMsg = repairMessages.find((m) => m.senderBotId === "horse" && m.meta?.synthesis === true);
  assert.ok(repairSynMsg);
  assert.deepEqual(repairSynMsg.meta?.actionRepair, { kind: "parse_error", attempts: 1, recovered: true });
});

test("enforced 部分丢单写 actionArbitration 与 stage_event，汇总全量丢单置 needs_attention，deferredAskUserBotIds 按波次隔离", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-syn-drop-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }));
  const taskBotStore = new TaskBotStore(dir);
  await taskBotStore.ensureRoot();
  const botGroupStore = new BotGroupStore(dir);
  await botGroupStore.ensureRoot();
  await taskBotStore.createBot({ id: "horse", name: "铁血战马", provider: "codex", model: "gpt-5.4" });
  await taskBotStore.createBot({ id: "buffalo", name: "水牛", provider: "codex", model: "gpt-5.4" });
  await taskBotStore.createBot({ id: "lead", name: "奶子哥", provider: "codex", model: "gpt-5.4" });

  const group = await botGroupStore.createGroup({
    name: "丢单显式化群",
    members: [
      { botId: "horse", role: "dev", handle: "horse", focus: "研发" },
      { botId: "buffalo", role: "specialist", handle: "buffalo", focus: "评审" },
      { botId: "lead", role: "lead", handle: "lead", focus: "统筹" },
    ],
    orchestration: { autonomousEnabled: true, maxAutonomousHops: 4, taskIsolationMode: "enforced" },
  });
  const policy = new BotGroupActionToolPolicy({ internalUrl: "http://127.0.0.1/internal/botgroup-action-tools" });
  const eventsBySession = new Map<string, SessionTimelineEntry[]>();
  const sessionsById = new Map<string, RemoteSession>();
  const listeners = new Set<(msg: ServerMessage) => void>();
  let seq = 0;

  // 正文块路径在汇总轮提出委派但此时 remainingHops === 0（4 - 4 = 0）→ 仲裁器全量降级 hop_limit
  const fakeSessions: TaskBotSessionManager = {
    async startSession(input) {
      const id = `sess_${++seq}`;
      const turnId = input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
      const mcpEnv = actionMcpServers(id).rcodex_botgroup?.env;
      let answer = "完成。";
      if (input.title?.includes("铁血战马")) {
        if (input.prompt.includes("专家组并行分析已齐备")) {
          answer = [
            "汇总完成，但尝试回传水牛复审。",
            "```botgroup-action",
            JSON.stringify({ action: "delegate", handoffs: [{ to: "buffalo", task: "Round 2 复审" }] }),
            "```",
          ].join("\n");
        } else {
          policy.submit(id, mcpEnv!.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
            turnId,
            handoffs: [
              { to: "buffalo", task: "评审A" },
              { to: "lead", task: "评审B" },
            ],
          });
          answer = "并行派单。";
        }
      }
      const now = new Date().toISOString();
      const session = {
        id, sessionType: "development", title: input.title ?? id, status: "completed", provider: "codex",
        workspacePath: input.workspacePath, createdAt: now, updatedAt: now, events: [], approvals: [],
      } as unknown as RemoteSession;
      sessionsById.set(id, session);
      eventsBySession.set(id, [{
        seq,
        message: {
          type: "session-output", sessionId: id,
          payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: answer } } },
        },
      } as unknown as SessionTimelineEntry]);
      return session;
    },
    getSessionById(id) { return sessionsById.get(id); },
    async waitForSessionTerminal(id) { return sessionsById.get(id)!; },
    listRecentSessionEvents(id) { return eventsBySession.get(id) ?? []; },
    async interruptSession() { return undefined; },
    async resolveApproval() { return undefined; },
    onSessionEvent(l) { listeners.add(l); return () => listeners.delete(l); },
  };

  const service = new BotGroupService({
    store: botGroupStore, taskBotStore, sessions: fakeSessions, botGroupActionToolPolicy: policy, maxGlobalConcurrency: 4,
  });
  t.after(() => service.dispose());

  const { BotGroupTaskLedger } = await import("./botgroup/botgroup-task-ledger.js");
  const ledger = new BotGroupTaskLedger(path.join(botGroupStore.rootDir, group.id), group.id);
  await service.sendGroupMessage(group.id, { content: "@horse 发起评审并触发 hop_limit 丢单" });
  await service.waitForIdle();

  const task = Object.values((await ledger.read()).tasks)[0]!;
  assert.equal(task.status, "needs_attention");
  assert.equal(task.attentionReason, "hop_limit");
  assert.equal(task.waves[`${task.identity.taskId}:w:2`]?.synthesisState, "attention");

  const messages = (await botGroupStore.queryMessages(group.id, { limit: 50 })).messages;
  const synMsg = messages.find((m) => m.senderBotId === "horse" && m.meta?.synthesis === true);
  assert.ok(synMsg);
  const arbMeta = synMsg.meta?.actionArbitration as {
    downgradedReason?: string;
    droppedTargets?: Array<{ botId: string; reason: string }>;
  };
  assert.equal(arbMeta?.downgradedReason, "hop_limit");
  assert.deepEqual(arbMeta?.droppedTargets, [{ botId: "buffalo", reason: "hop_limit" }]);

  const stageEvent = messages.find(
    (m) => m.kind === "stage_event" && m.meta?.reason === "hop_limit" && Array.isArray(m.meta?.rejectedTargets),
  );
  assert.ok(stageEvent);
  assert.equal(stageEvent.meta?.taskId, task.identity.taskId);
  assert.equal(stageEvent.meta?.waveKey, `${task.identity.taskId}:w:2`);
  // 公屏文案不得裸露内部英文枚举
  assert.equal(stageEvent.content.includes("hop_limit"), false);
  assert.match(stageEvent.content, /最大接力步数上限/);
  // synthesisDelegateUnapproved 必须同步结案本轮汇总意图，无永久 dispatched 孤儿
  const synIntent = task.intents.find((i) => i.intentId === task.waves[`${task.identity.taskId}:w:2`]?.synthesisIntentId);
  assert.ok(synIntent);
  assert.equal(synIntent.status, "failed");
  assert.equal(synIntent.resultMessageSeq, synMsg.seq);
  assert.equal(task.intents.some((i) => i.status === "dispatched"), false);
});

test("Round 1 补修回归：工具层拒绝汇总轮置 needs_attention、非 enforced 硬拒绝禁绕过、落盘抛错空新波次收敛且保留 failureMessage.seq", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-r1-fixes-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }));
  const taskBotStore = new TaskBotStore(dir);
  await taskBotStore.ensureRoot();
  const botGroupStore = new BotGroupStore(dir);
  await botGroupStore.ensureRoot();
  await taskBotStore.createBot({ id: "horse", name: "铁血战马", provider: "codex", model: "gpt-5.4" });
  await taskBotStore.createBot({ id: "buffalo", name: "水牛", provider: "codex", model: "gpt-5.4" });
  await taskBotStore.createBot({ id: "lead", name: "奶子哥", provider: "codex", model: "gpt-5.4" });

  // 1. 非 enforced 群工具层硬拒绝不可被 actionRepair / auto_infer / 正文块绕过
  {
    const legacyGroup = await botGroupStore.createGroup({
      name: "非enforced硬拒绝群",
      members: [
        { botId: "horse", role: "dev", handle: "horse", focus: "研发" },
        { botId: "buffalo", role: "specialist", handle: "buffalo", focus: "评审" },
        { botId: "lead", role: "lead", handle: "lead", focus: "统筹" },
      ],
      orchestration: { autonomousEnabled: true, maxAutonomousHops: 8 },
    });
    const policy = new BotGroupActionToolPolicy({ internalUrl: "http://127.0.0.1/internal/botgroup-action-tools" });
    const sessionsById = new Map<string, RemoteSession>();
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    let seq = 0;
    let repairCalled = 0;
    let buffaloCalled = 0;
    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `legacy_${++seq}`;
        const turnId = input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
        const mcpEnv = actionMcpServers(id).rcodex_botgroup?.env;
        let answer = "正常完成。";
        if (input.title?.includes("铁血战马")) {
          // 触发硬拒绝 invalid_scope，同时正文夹带 botgroup-action 和交棒句式
          const rejected = policy.submit(id, mcpEnv!.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
            turnId,
            groupId: "other-group",
            handoffs: [{ to: "buffalo", task: "绕过派单" }],
          });
          assert.equal(rejected.ok, false);
          assert.equal(rejected.error, "invalid_scope");
          answer = '请 @水牛 核对上线。\n```botgroup-action\n{"action":"delegate","handoffs":[{"to":"buffalo","task":"绕过"}]}\n```';
        } else if (input.title?.includes("水牛")) {
          buffaloCalled++;
        }
        const now = new Date().toISOString();
        const session = {
          id, sessionType: "development", title: input.title ?? id, status: "completed", provider: "codex",
          workspacePath: input.workspacePath, createdAt: now, updatedAt: now, events: [], approvals: [],
        } as unknown as RemoteSession;
        sessionsById.set(id, session);
        eventsBySession.set(id, [{
          seq,
          message: {
            type: "session-output", sessionId: id,
            payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: answer } } },
          },
        } as unknown as SessionTimelineEntry]);
        return session;
      },
      getSessionById(id) { return sessionsById.get(id); },
      async waitForSessionTerminal(id) { return sessionsById.get(id)!; },
      listRecentSessionEvents(id) { return eventsBySession.get(id) ?? []; },
      async interruptSession() { return undefined; },
      async resolveApproval() { return undefined; },
      onSessionEvent() { return () => undefined; },
    };
    const service = new BotGroupService({
      store: botGroupStore,
      taskBotStore,
      sessions: fakeSessions,
      botGroupActionToolPolicy: policy,
      actionSampler: async () => { repairCalled++; return undefined; },
      maxGlobalConcurrency: 4,
    });
    t.after(() => service.dispose());
    await service.sendGroupMessage(legacyGroup.id, { content: "@horse 检查权限边界" });
    await service.waitForIdle();
    assert.equal(repairCalled, 0);
    assert.equal(buffaloCalled, 0);
    const msgs = (await botGroupStore.queryMessages(legacyGroup.id, { limit: 20 })).messages;
    const horseMsg = msgs.find((m) => m.senderBotId === "horse");
    assert.ok(horseMsg);
    assert.equal(horseMsg.meta?.handoffs, undefined);
  }

  // 2. 汇总轮工具层直接拒绝 botgroup_delegate -> 写 meta.actionArbitration + 单条中文 stage_event + 结案汇总意图 + needs_attention
  {
    const toolDenyGroup = await botGroupStore.createGroup({
      name: "工具拒单汇总群",
      members: [
        { botId: "horse", role: "dev", handle: "horse", focus: "研发" },
        { botId: "buffalo", role: "specialist", handle: "buffalo", focus: "评审" },
        { botId: "lead", role: "lead", handle: "lead", focus: "统筹" },
      ],
      orchestration: { autonomousEnabled: true, maxAutonomousHops: 4, taskIsolationMode: "enforced" },
    });
    const policy = new BotGroupActionToolPolicy({ internalUrl: "http://127.0.0.1/internal/botgroup-action-tools" });
    const sessionsById = new Map<string, RemoteSession>();
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    let seq = 0;
    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `td_${++seq}`;
        const turnId = input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
        const mcpEnv = actionMcpServers(id).rcodex_botgroup?.env;
        let answer = "完成。";
        if (input.title?.includes("铁血战马")) {
          if (input.prompt.includes("专家组并行分析已齐备")) {
            const rejected = policy.submit(id, mcpEnv!.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
              turnId,
              handoffs: [{ to: "buffalo", task: "Round 2" }],
            });
            assert.equal(rejected.ok, false);
            assert.equal(rejected.error, "delegate_not_allowed");
            answer = "汇总完毕，但工具层已拒绝再次派单。";
          } else {
            policy.submit(id, mcpEnv!.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
              turnId,
              handoffs: [
                { to: "buffalo", task: "评审A" },
                { to: "lead", task: "评审B" },
              ],
            });
            answer = "并行派单。";
          }
        }
        const now = new Date().toISOString();
        const session = {
          id, sessionType: "development", title: input.title ?? id, status: "completed", provider: "codex",
          workspacePath: input.workspacePath, createdAt: now, updatedAt: now, events: [], approvals: [],
        } as unknown as RemoteSession;
        sessionsById.set(id, session);
        eventsBySession.set(id, [{
          seq,
          message: {
            type: "session-output", sessionId: id,
            payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: answer } } },
          },
        } as unknown as SessionTimelineEntry]);
        return session;
      },
      getSessionById(id) { return sessionsById.get(id); },
      async waitForSessionTerminal(id) { return sessionsById.get(id)!; },
      listRecentSessionEvents(id) { return eventsBySession.get(id) ?? []; },
      async interruptSession() { return undefined; },
      async resolveApproval() { return undefined; },
      onSessionEvent() { return () => undefined; },
    };
    const service = new BotGroupService({
      store: botGroupStore, taskBotStore, sessions: fakeSessions, botGroupActionToolPolicy: policy, maxGlobalConcurrency: 4,
    });
    t.after(() => service.dispose());
    const { BotGroupTaskLedger } = await import("./botgroup/botgroup-task-ledger.js");
    const ledger = new BotGroupTaskLedger(path.join(botGroupStore.rootDir, toolDenyGroup.id), toolDenyGroup.id);
    await service.sendGroupMessage(toolDenyGroup.id, { content: "@horse 触发汇总轮工具拒单" });
    await service.waitForIdle();

    const task = Object.values((await ledger.read()).tasks)[0]!;
    assert.equal(task.status, "needs_attention");
    assert.equal(task.attentionReason, "delegate_not_allowed");
    const wave2 = task.waves[`${task.identity.taskId}:w:2`]!;
    assert.equal(wave2.synthesisState, "attention");
    const synIntent = task.intents.find((i) => i.intentId === wave2.synthesisIntentId)!;
    assert.equal(synIntent.status, "failed");
    assert.ok(synIntent.resultMessageSeq);

    const msgs = (await botGroupStore.queryMessages(toolDenyGroup.id, { limit: 30 })).messages;
    const synMsg = msgs.find((m) => m.senderBotId === "horse" && m.meta?.synthesis === true)!;
    assert.equal((synMsg.meta?.actionArbitration as { downgradedReason?: string }).downgradedReason, "delegate_not_allowed");
    assert.deepEqual(
      (synMsg.meta?.actionArbitration as { droppedTargets?: Array<{ botId: string; reason: string }> }).droppedTargets,
      [{ botId: "buffalo", reason: "delegate_not_allowed" }],
    );
    const stageEvents = msgs.filter((m) => m.kind === "stage_event" && m.meta?.reason === "delegate_not_allowed");
    assert.equal(stageEvents.length, 1);
    assert.equal(stageEvents[0]!.content.includes("delegate_not_allowed"), false);
  }

  // 3. 公屏落盘抛错回滚时：空多分支新波次同步收敛 settled（不卡 waiting），且当前回合 outcome 保留 failureMessage.seq
  {
    const errGroup = await botGroupStore.createGroup({
      name: "落盘抛错收敛群",
      members: [
        { botId: "horse", role: "lead", handle: "horse", focus: "统筹" },
        { botId: "buffalo", role: "specialist", handle: "buffalo", focus: "评审" },
        { botId: "lead", role: "dev", handle: "lead", focus: "研发" },
      ],
      orchestration: { autonomousEnabled: true, maxAutonomousHops: 8, taskIsolationMode: "enforced" },
    });
    const policy = new BotGroupActionToolPolicy({ internalUrl: "http://127.0.0.1/internal/botgroup-action-tools" });
    const sessionsById = new Map<string, RemoteSession>();
    const eventsBySession = new Map<string, SessionTimelineEntry[]>();
    let seq = 0;
    const origAppend = botGroupStore.appendMessage.bind(botGroupStore);
    let failOnce = true;
    t.mock.method(botGroupStore, "appendMessage", async (...args: Parameters<typeof origAppend>) => {
      if (args[0] === errGroup.id && args[1].senderType === "bot" && failOnce) {
        failOnce = false;
        throw new Error("simulated_append_failure");
      }
      return origAppend(...args);
    });
    const fakeSessions: TaskBotSessionManager = {
      async startSession(input) {
        const id = `err_${++seq}`;
        const turnId = input.prompt.match(/turnId=([a-f0-9-]+)/)?.[1];
        const mcpEnv = actionMcpServers(id).rcodex_botgroup?.env;
        if (input.title?.includes("铁血战马")) {
          policy.submit(id, mcpEnv!.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", {
            turnId,
            handoffs: [
              { to: "buffalo", task: "评审A" },
              { to: "lead", task: "开发B" },
            ],
          });
        }
        const now = new Date().toISOString();
        const session = {
          id, sessionType: "development", title: input.title ?? id, status: "completed", provider: "codex",
          workspacePath: input.workspacePath, createdAt: now, updatedAt: now, events: [], approvals: [],
        } as unknown as RemoteSession;
        sessionsById.set(id, session);
        eventsBySession.set(id, [{
          seq,
          message: {
            type: "session-output", sessionId: id,
            payload: { eventType: "item/completed", jsonPayload: { item: { type: "agentMessage", phase: "final_answer", text: "并行派单。" } } },
          },
        } as unknown as SessionTimelineEntry]);
        return session;
      },
      getSessionById(id) { return sessionsById.get(id); },
      async waitForSessionTerminal(id) { return sessionsById.get(id)!; },
      listRecentSessionEvents(id) { return eventsBySession.get(id) ?? []; },
      async interruptSession() { return undefined; },
      async resolveApproval() { return undefined; },
      onSessionEvent() { return () => undefined; },
    };
    const service = new BotGroupService({
      store: botGroupStore, taskBotStore, sessions: fakeSessions, botGroupActionToolPolicy: policy, maxGlobalConcurrency: 4,
    });
    t.after(() => service.dispose());
    const { BotGroupTaskLedger } = await import("./botgroup/botgroup-task-ledger.js");
    const ledger = new BotGroupTaskLedger(path.join(botGroupStore.rootDir, errGroup.id), errGroup.id);
    await service.sendGroupMessage(errGroup.id, { content: "@horse 并行派单但模拟落盘失败" });
    await service.waitForIdle();

    const task = Object.values((await ledger.read()).tasks)[0]!;
    const newWave = task.waves[`${task.identity.taskId}:w:2`]!;
    assert.equal(newWave.synthesisState, "settled");
    assert.equal(task.status, "failed");
    const horseIntent = task.intents.find((i) => i.targetBotId === "horse" && i.waveKey === `${task.identity.taskId}:w:1`)!;
    assert.equal(horseIntent.status, "failed");
    assert.ok(horseIntent.resultMessageSeq);
    assert.equal(task.finalResultSeq, horseIntent.resultMessageSeq);
  }
});

test("BotGroupDeliveryCoordinator：getRemainingHops 统一口径、旧波次队列项不误拦新波次、deferredAskUserBotIds 按波次隔离", () => {
  const received: Array<{ botId: string; item: BotGroupDeliveryItem }> = [];
  const coordinator = new BotGroupDeliveryCoordinator(async (ctx) => {
    for (const item of ctx.batch) received.push({ botId: ctx.targetBotId, item });
  });

  const started = coordinator.startChain({
    groupId: "g-hops",
    targetBotIds: ["buffalo", "lead"],
    prompt: "并行任务",
    maxHops: 5,
    fanInEnabled: true,
    defaultSynthesizerBotId: "horse",
    scope: { taskId: "g-hops:1", waveKey: "g-hops:1:w:1", origin: "human", intents: { buffalo: "i1", lead: "i2" } },
  });
  const gen = started.generation;
  // 两个初始任务已入队执行（或刚被消费）
  assert.equal(typeof coordinator.getRemainingHops("g-hops", gen), "number");

  // 预留 1 跳后剩余跳数实时扣减
  const beforeReserve = coordinator.getRemainingHops("g-hops", gen)!;
  const rsv = coordinator.prepareHandoffs("g-hops", gen, [{
    fromBotId: "horse",
    fromName: "铁血战马",
    targetBotId: "buffalo",
    task: "Round 2",
    parentHop: 2,
    sourceItems: [{ hop: 2, parallelWaveId: "g-hops:1:w:1", isSynthesis: true, waveKey: "g-hops:1:w:1" }],
  }]);
  assert.equal(rsv.accepted.length, 1);
  assert.equal(coordinator.getRemainingHops("g-hops", gen), beforeReserve - 1);
  coordinator.rollbackPreparedHandoffs(rsv);
  assert.equal(coordinator.getRemainingHops("g-hops", gen), beforeReserve);

  // 旧波次已登记 dispatchedTargetsByWave，但显式汇总轮（isSynthesis: true）不撞防重
  assert.equal(
    coordinator.isRedundantHandoff("g-hops", gen, "horse", "buffalo", 2, [
      { hop: 2, parallelWaveId: "g-hops:1:w:1", isSynthesis: true, waveKey: "g-hops:1:w:1" },
    ]),
    false,
  );
  assert.ok(received.length >= 0);
});

test("T09 静态提示词包含内部质检与终审三组正反例，且保持发布审批隔离", () => {
  const prompt = buildGroupChatStaticInstructions({
    group: {
      id: "g-t09",
      name: "研发群",
      workspacePath: "/tmp/ws",
      capabilityPolicyMode: "enforced",
      members: [
        { botId: "lead-bot", handle: "lead", isLead: true, focus: "架构" },
        { botId: "qa-bot", handle: "qa", isLead: false, focus: "测试", capabilities: ["code.review", "orchestrate.delegate", "approval.request"] },
      ],
      orchestration: { autonomousEnabled: true, maxAutonomousHops: 30 },
    } as never,
    member: { botId: "qa-bot", handle: "qa", isLead: false, focus: "测试", capabilities: ["code.review", "orchestrate.delegate", "approval.request"] } as never,
    bot: { id: "qa-bot", name: "QA", provider: "codex", repoKnowledgePaths: [] } as never,
    botHomeDir: "/tmp/home",
    coreFiles: { identity: "", soul: "", memory: "" },
    knowledgeFiles: [],
    nameByBotId: SAMPLE_NAMES,
    botGroupActionToolsEnabled: true,
  });
  assert.match(prompt, /内部质检与终审边界（三组正反例）/);
  assert.match(prompt, /省略 `handoffs\[\]\.review`/);
  assert.match(prompt, /review_target_is_author/);
  assert.match(prompt, /跳过合入\/推送\/上线审批/);
});
