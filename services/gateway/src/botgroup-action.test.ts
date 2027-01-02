import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import test from "node:test";
import { actionMcpServers, BotGroupActionToolPolicy } from "./botgroup/botgroup-action-tool-policy.js";
import { BotGroupActionToolRouteService } from "./botgroup/botgroup-action-tool-route.js";
import { detectMissedBotGroupActionIntent } from "./botgroup/botgroup-autonomous.js";
import { createActionSampler, repairBotGroupAction } from "./botgroup/botgroup-action-repair.js";
import type { RemoteSession } from "./session.js";

const context = {
  groupId: "g",
  botId: "a",
  allowDelegate: true,
  allowAskUser: true,
  members: ["a", "b"].map((botId) => ({ botId, handle: "bot-" + botId, focus: "", isLead: botId === "a", capabilities: [] })),
  nameByBotId: new Map([
    ["a", "战牛"],
    ["b", "水牛"],
  ]),
};
const internalUrl = "http://127.0.0.1/internal/botgroup-action-tools";
const ask = { question: "确认吗", options: ["是", "否"] };
test("回环鉴权、跨群与跨轮隔离、互斥覆盖、目标解析和一次消费", async () => {
  const policy = new BotGroupActionToolPolicy({ internalUrl });
  const route = new BotGroupActionToolRouteService(policy);
  let token = "",
    nonce = "";
  const submit = (args: object, operation = "botgroup_ask_user", remoteAddress = "::1", headers = {}) =>
    route.handle(
      { socket: { remoteAddress }, headers: { authorization: "Bearer " + token, ...headers } } as IncomingMessage,
      { sessionId: "s", operation, arguments: { turnId: nonce, ...args } },
    );
  const result = await policy.run(context, undefined, async (turnId) => {
    nonce = turnId;
    token = actionMcpServers("s").rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
    assert.equal(submit(ask, undefined, "10.0.0.1").statusCode, 403);
    assert.equal(submit(ask, undefined, "::1", { "x-forwarded-for": "127.0.0.1" }).statusCode, 403);
    assert.equal(submit(ask, undefined, "::1", { authorization: "Bearer invalid" }).statusCode, 401);
    for (const field of ["groupId", "botId", "senderBotId"]) {
      const topLevel = route.handle(
        { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as IncomingMessage,
        { sessionId: "s", operation: "botgroup_ask_user", arguments: { turnId, ...ask }, [field]: "other" },
      );
      assert.deepEqual(topLevel, { statusCode: 400, body: { ok: false, error: "invalid_request" } }, field);
      assert.deepEqual(submit({ ...ask, [field]: "other" }), {
        statusCode: 400,
        body: { ok: false, error: "invalid_scope" },
      }, field);
    }
    assert.equal(submit({ ...ask, options: ["a"] }).body.ok, false);
    assert.equal(submit(ask).body.ok, true);
    const delegate = (...targets: string[]) =>
      submit({ handoffs: targets.map((to) => ({ to, task: "评审" })) }, "botgroup_delegate").body;
    assert.equal(delegate("bot-a").ok, false);
    assert.equal(delegate("不存在").ok, false);
    assert.equal(delegate(...Array(100).fill("bot-b")).ok, false);
    assert.equal(delegate("@水牛", "bot-b").ok, true);
    return { sessionId: "s" };
  });
  assert.deepEqual(result.toolAction, { action: "delegate", handoffs: [{ to: "bot-b", task: "评审" }] });
  assert.equal(submit(ask).body.error, "no_active_turn");
  assert.deepEqual(actionMcpServers("s"), {});
  await policy.run({ ...context, groupId: "other" }, "s", async () => {
    assert.equal(submit(ask).statusCode, 401);
    return { sessionId: "s" };
  });
  const rejected = await policy.run({ ...context, allowDelegate: false, allowAskUser: false }, "s", async (id) => {
    assert.equal(submit(ask).body.error, "stale_turn_id");
    nonce = id;
    assert.equal(submit(ask).body.error, "ask_user_not_allowed");
    assert.equal(submit({}, "botgroup_delegate").body.error, "delegate_not_allowed");
    return { sessionId: "s" };
  });
  assert.equal(rejected.toolRejected, true);
  assert.equal(rejected.toolRejection, "delegate_not_allowed");
});

test("已鉴权动作在续聊失败切号重建后仍回传", async () => {
  const policy = new BotGroupActionToolPolicy({ internalUrl });
  const route = new BotGroupActionToolRouteService(policy);
  const result = await policy.run(context, undefined, async (turnId) => {
    const first = actionMcpServers("old-session").rcodex_botgroup!;
    const token = first.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
    const submitted = route.handle(
      { socket: { remoteAddress: "::1" }, headers: { authorization: `Bearer ${token}` } } as IncomingMessage,
      { sessionId: "old-session", operation: "botgroup_delegate", arguments: { turnId, handoffs: [{ to: "@水牛", task: "续聊后继续评审" }] } },
    );
    assert.equal(submitted.body.ok, true);
    // 模拟底层 continueSession 失败后由 BotGroupService 切换到新 session。
    policy.prepareFreshSession();
    assert.ok(actionMcpServers("new-session").rcodex_botgroup);
    return { sessionId: "new-session" };
  });
  assert.deepEqual(result.toolAction, { action: "delegate", handoffs: [{ to: "bot-b", task: "续聊后继续评审" }] });
  assert.equal(result.toolRejected, undefined);
});

test("硬拒绝优先于后续参数错误，且不会被洗白", async () => {
  const policy = new BotGroupActionToolPolicy({ internalUrl });
  const result = await policy.run(context, undefined, async (turnId) => {
    const server = actionMcpServers("s").rcodex_botgroup!;
    const token = server.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
    assert.deepEqual(policy.submit("s", token, "botgroup_delegate", {
      turnId,
      groupId: "越权群",
      handoffs: [{ to: "bot-b", task: "不应执行" }],
    }), { ok: false, error: "invalid_scope" });
    assert.deepEqual(policy.submit("s", token, "botgroup_delegate", {
      turnId,
      handoffs: [{ to: "不存在", task: "参数错误" }],
    }).error, "invalid_handoffs");
    return { sessionId: "s" };
  });
  assert.equal(result.toolRejected, true);
  assert.equal(result.toolRejection, "invalid_scope");
});

test("无效交接目标保留可补偿的拒绝原因", async () => {
  const policy = new BotGroupActionToolPolicy({ internalUrl });
  const result = await policy.run(context, undefined, async (turnId) => {
    const server = actionMcpServers("s").rcodex_botgroup!;
    const submitted = policy.submit("s", server.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!, "botgroup_delegate", { turnId, handoffs: [{ to: "不存在", task: "继续处理" }] });
    assert.deepEqual(submitted, {
      ok: false,
      error: "invalid_handoffs",
      validMembers: [{ handle: "bot-b", isLead: false, name: "水牛" }],
      allowedTargetBotIds: ["b"],
    });
    return { sessionId: "s" };
  });
  assert.equal(result.toolRejected, true);
  assert.equal(result.toolRejection, "invalid_handoffs");
});

test("256 槽满时拒绝新挂载，过期和中止均关闭回合", async () => {
  let now = 0;
  const policy = new BotGroupActionToolPolicy({ internalUrl, now: () => now });
  const controller = new AbortController();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tasks = Array.from({ length: 256 }, (_, i) =>
    policy.run(context, String(i), async () => {
      await pending;
      return { sessionId: String(i) };
    }),
  );
  try {
    await policy.run(context, undefined, async () => {
      assert.deepEqual(actionMcpServers("new"), {});
      return { sessionId: "new" };
    });
    now = 6 * 60 * 60_000 + 1;
    await policy.run(
      context,
      undefined,
      async () => {
        assert.ok(actionMcpServers("new").rcodex_botgroup);
        controller.abort();
        assert.deepEqual(actionMcpServers("new"), {});
        return { sessionId: "new" };
      },
      controller.signal,
    );
  } finally {
    release();
    await Promise.all(tasks);
  }
});

test("识别交棒、拍板和格式错误，忽略客套、过去时、自指与无关句", () => {
  const detect = (cleanContent: string) =>
    detectMissedBotGroupActionIntent({
      ...context,
      senderBotId: "a",
      allowHandoffs: true,
      cleanContent,
    });
  assert.equal(detect("提交已完成，交棒 @水牛 评审")?.kind, "missed_delegate");
  assert.equal(detect("请 @bot-b 创建 PR")?.kind, "missed_delegate");
  for (const text of [
    "审计通过，交 @水牛 核对上线",
    "现交@bot-b 核验",
    "请 @bot-b 核验合入",
    "请 @水牛 审计",
    "请 @水牛 上线",
    "请 @水牛 发布",
    "请 @水牛 合入",
    "请 @水牛 核验",
    "后续另行验收。现交 @水牛 核对",
  ]) assert.equal(detect(text)?.kind, "missed_delegate", text);
  assert.equal(detect("推荐方案直接改，备选方案回滚，请拍板")?.kind, "missed_ask_user");
  assert.equal(
    detectMissedBotGroupActionIntent({
      ...context,
      senderBotId: "a",
      allowHandoffs: true,
      cleanContent: "",
      actionParseError: { reason: "invalid_json", rawLength: 5 },
    })?.kind,
    "parse_error",
  );
  for (const text of [
    "已交棒 @水牛 评审",
    "已交 @水牛 核对",
    "未交 @水牛",
    "提交 @水牛 的改动",
    "后续合入主干/真机验收前再按规范交 @水牛 核对上线",
    "后续需合入上线时按规范交 @水牛 核对",
    "暂不交 @水牛 发布",
    "待修完后再交 @水牛 复审",
    "待修完再请 @bot-b 审计",
    "上线前再交 @水牛 核对",
    "合入前再交 @水牛 核对",
    "验收前再交 @水牛 核对",
    "完成时按规范交 @水牛 核对",
    "再按规范交 @水牛 核对",
    ...["后续", "暂时不", "先不", "稍后", "以后", "留待", "择机"].map(prefix => prefix + "请 @bot-b 发布"),
    "收到 @水牛 的方案",
    "感谢 @水牛。请管理员核对",
    "已按 @水牛 要求完成",
    "已完成",
    "方案 1（推荐方案）请确认",
    "请 @战牛 修复",
    "请 @bot-b2 评审",
    "[PASS]",
  ])
    assert.equal(detect(text), undefined, text);
});

test("补问超时终止采样，单次失败后降级", async () => {
  let stopped = 0;
  assert.equal(
    await repairBotGroupAction(
      async (_session, _prompt, _text, signal) => {
        signal.addEventListener("abort", () => stopped++);
        return new Promise((resolve) => setTimeout(() => resolve(undefined), 50));
      },
      {} as RemoteSession,
      "",
      { kind: "parse_error", reason: "invalid_json", mentionedHandles: [] },
      context,
      new AbortController().signal,
      5,
    ),
    undefined,
  );
  assert.equal(stopped, 1);
});

test("原生无工具采样固定源轮次，拒收过期结果", async () => {
  const sample = createActionSampler(
    {
      request: async (method: string, params: Record<string, unknown>) => {
        assert.equal(method, "thread/sample");
        assert.equal(params.disableMcp, true);
        assert.equal(params.expectedTurnId, "t");
        assert.equal(params.codexAccountId, "acct-test");
        return { sourceTurnId: "old", text: "迟到" };
      },
    } as never,
    () => undefined,
  );
  const session = { id: "s", provider: "codex", codexAccountId: "acct-test", status: "completed", lastCompletedTurnId: "t" } as RemoteSession;
  assert.equal(await sample(session, "修复", "", new AbortController().signal), undefined);
});

test("真实 stdio MCP 子进程经回环 HTTP 提交动作", async () => {
  const { createServer } = await import("node:http");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const { readJsonBody } = await import("./http-json-body.js");
  const server = createServer(async (req, res) => {
    const result = route.handle(req, await readJsonBody(req));
    res.writeHead(result.statusCode, { "content-type": "application/json" });
    res.end(JSON.stringify(result.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const policy = new BotGroupActionToolPolicy({
    internalUrl: `http://127.0.0.1:${addr.port}/internal/botgroup-action-tools`,
  });
  const route = new BotGroupActionToolRouteService(policy);
  const client = new Client({ name: "botgroup-test", version: "1" });
  try {
    const result = await policy.run(context, undefined, async (turnId) => {
      const serverConfig = actionMcpServers("s").rcodex_botgroup!;
      await client.connect(new StdioClientTransport(serverConfig));
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ["botgroup_delegate", "botgroup_ask_user"],
      );
      const reply = await client.callTool({ name: "botgroup_ask_user", arguments: { turnId, ...ask } });
      assert.equal(reply.isError, false);
      return { sessionId: "s" };
    });
    assert.deepEqual(result.toolAction, { action: "ask_user", ...ask });
  } finally {
    await client.close();
    server.close();
  }
});

test("工具层同步预检：accepted 回执、波次/重复/白名单/跳数硬拒绝且不被参数错误覆盖", async () => {
  const policy = new BotGroupActionToolPolicy({ internalUrl });
  const route = new BotGroupActionToolRouteService(policy);
  const members = ["horse", "buffalo", "lead", "qa"].map((botId) => ({
    botId,
    handle: `bot-${botId}`,
    focus: "",
    role: (botId === "lead" ? "lead" : "dev") as "lead" | "dev",
  }));
  const nameByBotId = new Map([
    ["horse", "铁血战马"],
    ["buffalo", "水牛"],
    ["lead", "奶子哥"],
    ["qa", "测试小伙"],
  ]);
  const call = (sessionId: string, token: string, turnId: string, handoffs: Array<{ to: string; task: string }>) =>
    route.handle(
      { socket: { remoteAddress: "::1" }, headers: { authorization: "Bearer " + token } } as IncomingMessage,
      { sessionId, operation: "botgroup_delegate", arguments: { turnId, handoffs } },
    ).body as Record<string, unknown>;

  // 1. 显式汇总轮受理回传参与者，返回 status: "accepted"
  const synRes = await policy.run(
    {
      groupId: "g1",
      botId: "horse",
      members,
      nameByBotId,
      allowDelegate: true,
      allowAskUser: true,
      maxDelegateCount: 1,
      wave: {
        participantBotIds: ["buffalo", "lead"],
        isExplicitSynthesisTurn: true,
        alreadyDispatchedTargets: new Set(["qa"]),
      },
    },
    undefined,
    async (turnId) => {
      const token = actionMcpServers("s1").rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
      // 已派发过的 qa 在工具层同步硬拒绝
      assert.equal(call("s1", token, turnId, [{ to: "bot-qa", task: "重复" }]).error, "duplicate_wave_target");
      // 剩余跳数 1 时一次派 2 人触发 hop_limit
      assert.equal(
        call("s1", token, turnId, [
          { to: "bot-buffalo", task: "复审" },
          { to: "bot-lead", task: "拍板" },
        ]).error,
        "hop_limit",
      );
      // 合法回传水牛返回 status: "accepted"
      const ok = call("s1", token, turnId, [{ to: "bot-buffalo", task: "Round 2 复审" }]);
      assert.equal(ok.ok, true);
      assert.equal(ok.status, "accepted");
      assert.deepEqual(ok.resolved, ["bot-buffalo"]);
      return { sessionId: "s1" };
    },
  );
  assert.deepEqual(synRes.toolAction, {
    action: "delegate",
    handoffs: [{ to: "bot-buffalo", task: "Round 2 复审" }],
  });

  // 2. 硬拒绝优先级：先触发 parallel_branch_active，再触发 invalid_handoffs，不得覆盖硬拒绝码
  const hardDeny = await policy.run(
    {
      groupId: "g1",
      botId: "buffalo",
      members,
      nameByBotId,
      allowDelegate: true,
      allowAskUser: false,
      wave: {
        participantBotIds: ["buffalo", "lead"],
        isExplicitSynthesisTurn: false,
      },
    },
    undefined,
    async (turnId) => {
      const token = actionMcpServers("s2").rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
      assert.equal(call("s2", token, turnId, [{ to: "bot-lead", task: "互派" }]).error, "parallel_branch_active");
      assert.equal(call("s2", token, turnId, [{ to: "不存在", task: "bad" }]).error, "invalid_handoffs");
      return { sessionId: "s2" };
    },
  );
  assert.equal(hardDeny.toolRejected, true);
  assert.equal(hardDeny.toolRejection, "parallel_branch_active");
  assert.equal(hardDeny.toolRejectedOperation, "botgroup_delegate");
  assert.deepEqual(hardDeny.toolRejectedTargets, [{ botId: "lead", reason: "parallel_branch_active" }]);

  // 3. 仅参数错误时记录 invalid_handoffs，随后合法受理时清理旧 rejectionCode
  const invalidOnly = await policy.run(
    {
      groupId: "g1",
      botId: "horse",
      members,
      nameByBotId,
      allowDelegate: true,
      allowAskUser: false,
    },
    undefined,
    async (turnId) => {
      const token = actionMcpServers("s3").rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
      assert.equal(call("s3", token, turnId, [{ to: "不存在", task: "bad" }]).error, "invalid_handoffs");
      return { sessionId: "s3" };
    },
  );
  assert.equal(invalidOnly.toolRejected, true);
  assert.equal(invalidOnly.toolRejection, "invalid_handoffs");
  assert.equal(invalidOnly.toolRejectedOperation, "botgroup_delegate");

  const recoveredAfterInvalid = await policy.run(
    {
      groupId: "g1",
      botId: "horse",
      members,
      nameByBotId,
      allowDelegate: true,
      allowAskUser: false,
    },
    undefined,
    async (turnId) => {
      const token = actionMcpServers("s4").rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
      assert.equal(call("s4", token, turnId, [{ to: "不存在", task: "bad" }]).error, "invalid_handoffs");
      const ok = call("s4", token, turnId, [{ to: "bot-buffalo", task: "合法重提" }]);
      assert.equal(ok.ok, true);
      assert.equal(ok.status, "accepted");
      return { sessionId: "s4" };
    },
  );
  assert.deepEqual(recoveredAfterInvalid.toolAction, {
    action: "delegate",
    handoffs: [{ to: "bot-buffalo", task: "合法重提" }],
  });
  assert.equal(recoveredAfterInvalid.toolRejected, undefined);
  assert.equal(recoveredAfterInvalid.toolRejection, undefined);
});

test("长驻会话滑动续期、旧轮可重试、并行禁派优先", async () => {
  let now = 0;
  const policy = new BotGroupActionToolPolicy({ internalUrl, now: () => now });
  let token = "";
  await policy.run(context, "s", async turnId => {
    token = actionMcpServers("s").rcodex_botgroup!.env.RCODEX_BOTGROUP_ACTION_INTERNAL_TOKEN!;
    now = 355 * 60_000;
    assert.equal(policy.submit("s", token, "botgroup_ask_user", { turnId: "old" }).error, "stale_turn_id");
    assert.ok(policy.submit("s", token, "botgroup_ask_user", { turnId, ...ask }).ok);
    now += 30 * 60_000;
    assert.ok(policy.submit("s", token, "botgroup_ask_user", { turnId, ...ask }).ok);
    now += 61 * 60_000;
    assert.deepEqual(policy.submit("s", token, "botgroup_ask_user", { turnId }), {
      ok: false, error: "no_active_turn", reason: "turn_expired",
    });
    return { sessionId: "s" };
  });
  await policy.run({ ...context, allowDelegate: false, allowAskUser: false,
    wave: { participantBotIds: ["a","b"], isExplicitSynthesisTurn: false } }, "s", async () => {
    assert.equal(policy.submit("s", token, "botgroup_delegate", { turnId: "old" }).error, "parallel_branch_active");
    return { sessionId: "s" };
  });
});
