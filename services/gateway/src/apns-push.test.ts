import { pushText, outputPhase } from "./push-text-sanitizer.js";
import { internalTree } from "./test-support/distribution.test.js";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import http from "node:http";
import { once } from "node:events";
import { ApnsPushService } from "./apns-push-service.js";
import { PushDeviceStore } from "./push-device-store.js";
import { pushRoute } from "./push-route.js";
import type { ServerMessage } from "./protocol.js";

const relayParser = internalTree ? (await import("../../relay/src/apns-payload.js")).parsePush : undefined;

// 公开仓独立检查出站协议，内网再用真实接收端逐条解析。
function parsePush(row: Record<string, any>) {
  assert.ok(["alert", "liveactivity"].includes(row.pushType));
  assert.ok(Array.isArray(row.targets) && row.targets.length > 0);
  for (const target of row.targets) {
    assert.match(target.deviceToken, /^[a-f0-9]{64}$/i);
    assert.ok(["production", "sandbox"].includes(target.environment));
  }
  if (row.pushType === "alert") {
    assert.ok(row.alert.title && row.alert.body && row.alert.route.targetId);
    assert.equal(row.liveActivity, undefined);
  } else {
    assert.ok(["start", "update", "end"].includes(row.liveActivity.event));
    assert.ok(row.liveActivity.contentState.status);
    assert.equal(row.alert, undefined);
  }
  relayParser?.(row);
}

const hex = (n: number) => n.toString(16).padStart(64, "0");
const device = (n: number) => ({
  platform: "ios",
  deviceId: "d" + n,
  environment: "production",
  deviceToken: hex(n),
});
const activity = (id: string, n = 40) => ({
  deviceId: "d1",
  targetId: id,
  targetType: "session",
  activityPushToken: hex(n),
  environment: "production",
});
function setup(t: TestContext, reject?: (attempt: number) => boolean) {
  const dir = mkdtempSync(".test-push-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = 1760000000000;
  const rows: any[] = [];
  const invalid: string[] = [];
  const store = new PushDeviceStore(dir, () => now);
  const service = new ApnsPushService(
    store,
    "https://relay.invalid/relay/reports",
    async () => ({ installationId: "ri-test", installationSecret: "private", gatewayId: "gw-123" }),
    async (url, init) => {
      assert.equal(String(url), "https://relay.invalid/relay/push/apns");
      assert.equal(init?.redirect, "error");
      rows.push(JSON.parse(String(init?.body)));
      if (reject?.(rows.length)) return new Response(null, { status: 400 });
      return Response.json({ ok: true, invalidTokens: invalid });
    },
    () => now, undefined, undefined, () => 3,
  );
  return {
    dir,
    store,
    service,
    rows,
    invalid,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("设备原子写入、LRU、换绑、防迟到注销、活动上限及过期", (t) => {
  const { dir, store, advance } = setup(t);
  for (let i = 1; i <= 20; i++) store.register(device(i));
  store.register(device(1));
  store.register(device(21));
  assert.equal(statSync(join(dir, "push-devices.json")).mode & 0o777, 0o600);
  const loaded = new PushDeviceStore(dir);
  assert.equal(loaded.devices().length, 20);
  assert.equal(loaded.remove("d2", null), false);
  assert.equal(store.remove("d1", hex(2)), false);
  for (let i = 0; i < 33; i++) store.bind(activity("s" + i, 40 + i));
  assert.equal(store.activities().length, 32);
  advance(28800000);
  assert.equal(store.activities().length, 0);
  store.bind(activity("s"));
  store.register({ ...device(1), deviceId: "other" });
  assert.equal(store.activities().length, 0);
  assert.throws(() => store.bind(activity("s")));
});

test("真实 HTTP 仅用户鉴权，注册、活动、注销幂等，拒绝无效令牌", async (t) => {
  const { store, service } = setup(t);
  const server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url!, "http://localhost");
    void pushRoute(
      {
        req,
        res,
        requestUrl,
        method: req.method!,
        pathname: requestUrl.pathname,
        url: req.url!,
        authorizedAsUser: req.headers.authorization === "user",
        authorizedAsBoard: true,
      },
      service,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const call = (path: string, v?: unknown, auth = "user") =>
    fetch("http://127.0.0.1:" + addr.port + "/app/push/" + path, {
      method: v ? "POST" : "DELETE",
      headers: { authorization: auth },
      body: JSON.stringify(v),
    });
  assert.equal((await call("devices", device(1), "board")).status, 401);
  assert.equal((await call("devices", { ...device(1), deviceToken: "bad" })).status, 400);
  assert.equal((await call("devices", { ...device(1), detailMode: null })).status, 400);
  assert.deepEqual(await (await call("devices", device(1))).json(), {
    ok: true,
    registered: true,
    pushRelayConfigured: true,
  });
  const start = { deviceId: "d1", environment: "production", tokenKind: "start", activityPushToken: hex(83) };
  assert.equal((await call("live-activities", start)).status, 200);
  assert.equal(store.devices()[0].liveActivityStartToken, hex(83));
  assert.equal((await call("live-activities", activity("s"))).status, 200);
  await call("live-activities/s?deviceId=d1");
  assert.equal(store.activities().length, 0);
  for (const removed of [true, false])
    assert.deepEqual(await (await call("devices/d1")).json(), { ok: true, removed });
});

test("审批、拍板、终态不含审批参数，同设备前台去重及单设备限流", async (t) => {
  const { service, store, rows, advance } = setup(t);
  store.register(device(1));
  store.register(device(2));
  service.presence("socket", "d1");
  const msg = {
    type: "approval-requested",
    sessionId: "s",
    payload: { approval: { command: "PRIVATE" } },
  } as unknown as ServerMessage;
  for (let i = 0; i < 2; i++)
    service.session(
      msg,
      () => ({}),
      () => undefined,
    );
  await service.drain();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].targets.length, 1);
  assert.equal(rows[0].alert.route.notificationKey, "pending:s");
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|private/);
  service.presence("socket");
  service.notify("botgroup", "g", "waiting_decision");
  await service.drain();
  assert.equal(rows[1].alert.route.eventType, "botgroup_ask_user");
  assert.equal(rows[1].targets.length, 2);
  for (let i = 0; i < 20; i++) service.notify("taskbot", "bot" + i, i % 2 ? "failed" : "completed");
  await service.drain();
  assert.equal(rows.flatMap((r) => r.targets).length, 30);
  advance(60000);
  service.notify("taskbot", "bot0", "completed");
  await service.drain();
  assert.equal(rows.at(-1).targets.length, 2);
});

test("8秒节流、审批立即推送、终态单调结束、按返回集合清理", async (t) => {
  const { service, store, rows, advance, invalid } = setup(t);
  store.register(device(1));
  store.register(device(2));
  store.bind(activity("s"));
  service.notify("session", "s", "running");
  advance(7999);
  service.notify("session", "s", "running");
  advance(1);
  service.notify("session", "s", "running");
  service.notify("session", "s", "waiting_approval");
  await service.drain();
  invalid.push(hex(2), hex(99));
  service.notify("session", "s", "failed");
  await service.drain();
  const live = rows.filter((r) => r.liveActivity);
  assert.deepEqual(
    live.map((r) => r.priority),
    [5, 5, 10, 10],
  );
  assert.equal(live[3].liveActivity.event, "end");
  assert.ok(live[3].liveActivity.timestamp > live[2].liveActivity.timestamp);
  assert.equal(store.activities().length, 0);
  assert.deepEqual(
    store.devices().map((d) => d.deviceId),
    ["d1"],
  );
});

test("注销取消排队消息，旧 token 失效不误删新绑定，远程启动仅发一次", async (t) => {
  const { service, store, rows, advance, invalid } = setup(t);
  store.register(device(1));
  service.notify("session", "s", "completed");
  store.remove("d1", null);
  await service.drain();
  assert.equal(rows.length, 0);
  store.register(device(1));
  store.bind({ ...activity("s"), tokenKind: "start" });
  service.notify("session", "s", "running");
  advance(8000);
  service.notify("session", "s", "running");
  await service.drain();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].liveActivity.event, "start");
  invalid.push(hex(1));
  service.notify("session", "other", "failed");
  await Promise.resolve();
  await Promise.resolve();
  store.register({ ...device(1), deviceToken: hex(9) });
  await service.drain();
  assert.equal(store.devices()[0].deviceToken, hex(9));
});

test("计划不发送已完成步骤正文，普通输出只读事件类型，续期不重置节流", async (t) => {
  const { service, store, rows, advance } = setup(t);
  store.register(device(1));
  store.bind(activity("s"));
  const emit = (type: string, payload: object) =>
    service.session(
      { type, sessionId: "s", payload } as ServerMessage,
      () => ({}),
      () => undefined,
    );
  emit("session-plan-updated", { steps: [{ status: "completed", step: "PRIVATE" }, { status: "pending" }] });
  store.bind(activity("s"));
  emit("session-output", { eventType: "item/reasoning/textDelta", chunk: "PRIVATE" });
  advance(8000);
  emit("session-output", { eventType: "item/commandExecution/outputDelta", chunk: "PRIVATE" });
  await service.drain();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].liveActivity.contentState.progress, 50);
  assert.equal(rows[1].liveActivity.contentState.phaseLabel, "执行命令");
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});

test("设备级令牌持久化、旧客户端续期、显式清除及失效清理", (t) => {
  const { store, dir } = setup(t);
  const d = { ...device(1), liveActivityStartToken: hex(80) };
  store.register(d);
  store.register(device(1));
  assert.equal(new PushDeviceStore(dir).devices()[0].liveActivityStartToken, hex(80));
  assert.throws(() => store.register({ ...d, liveActivityStartToken: "abc" }));
  store.register({ ...d, liveActivityStartToken: null });
  assert.equal(store.devices()[0].liveActivityStartToken, undefined);
  store.register(d);
  store.bind(activity("s"));
  store.invalidate(new Set([hex(40), hex(80)]), true);
  assert.equal(store.activities().length, 0);
  assert.equal(new PushDeviceStore(dir).devices()[0].liveActivityStartToken, undefined);
  store.register(d);
  store.bind(activity("s"));
  store.remove("d1", null);
  assert.equal(store.activities().length, 0);
  assert.equal(new PushDeviceStore(dir).devices().length, 0);
});

test("后台远程拉起按设备限两条，更新令牌接管后保持配额，结束后释放", async (t) => {
  const { store, service, rows } = setup(t);
  store.register({ ...device(1), liveActivityStartToken: hex(80) });
  store.register({ ...device(2), liveActivityStartToken: hex(81) });
  service.presence("ws", "d2");
  service.notify("botgroup", "g", "waiting_decision", false);
  service.notify("botgroup", "g", "running");
  service.notify("session", "g", "running");
  service.notify("taskbot", "t", "running");
  await service.drain();
  assert.equal(rows.length, 2);
  assert.ok(
    rows.every(
      (r) =>
        r.liveActivity.event === "start" && r.targets.length === 1 && r.targets[0].deviceToken === hex(80),
    ),
  );
  assert.equal(rows[0].liveActivity.attributesType, "RcodexTaskAttributes");
  assert.equal(rows[0].liveActivity.attributes.title, "协作群任务");
  store.bind(activity("g"));
  service.notify("session", "g", "waiting_approval", false);
  service.notify("taskbot", "t", "running");
  await service.drain();
  assert.equal(rows.length, 3);
  assert.equal(rows[2].liveActivity.event, "update");
  assert.equal(rows[2].targets[0].deviceToken, hex(40));
  assert.ok(rows[2].liveActivity.timestamp > rows[1].liveActivity.timestamp);
  service.notify("session", "g", "completed", false);
  await service.drain();
  assert.equal(rows.at(-1).liveActivity.event, "end");
  service.notify("taskbot", "t", "running");
  await service.drain();
  assert.equal(rows.at(-1).liveActivity.attributes.title, "智能体任务");
  assert.equal(store.devices()[0].liveActivityStartToken, hex(80));
});

test("提前绑定不发 start，失效回执不删普通令牌，终态后迟到的 update 立即结束", async (t) => {
  const { store, service, rows, invalid } = setup(t);
  store.register({ ...device(1), liveActivityStartToken: hex(80) });
  store.bind(activity("a"));
  service.notify("session", "a", "running");
  await service.drain();
  assert.equal(rows[0].liveActivity.event, "update");
  service.notify("session", "b", "running");
  await service.drain();
  service.notify("session", "b", "completed", false);
  store.bind(activity("b", 41));
  service.bound("session", "b");
  await service.drain();
  assert.equal(rows.at(-1).liveActivity.event, "end");
  invalid.push(hex(80));
  service.notify("session", "c", "running");
  await service.drain();
  assert.equal(store.devices()[0].liveActivityStartToken, undefined);
  assert.equal(store.devices()[0].deviceToken, hex(1));
});

test("摘要脱敏在码点截断前完成，输出满足真实 Relay 规则", () => {
  assert.equal(pushText("𠮷𠮷𠮷𠮷", 3), "𠮷𠮷…");
  assert.equal(pushText("🧩", 3), "…");
  assert.equal(pushText("修改 /Users/me/a.ts 和 C:\\work\\b.ts", 48), "修改 a.ts 和 b.ts");
  assert.equal(outputPhase("item/commandExecution/outputDelta", "npm test"), "运行测试");
  for (const sample of ["sk-12345678", "gho-xxx ghp_12345678", "Bearer\t12345678", "eyJ1234567890.signature",
    "a".repeat(24), "https://example.com/x", "www.example.com", "token=12345678", "/data/me/a.ts"]) {
    const title = pushText("项目\n" + sample, 48);
    assert.doesNotMatch(title, /12345678|example|a{24}|\/data/);
    parsePush({ pushType: "alert", targets: [{ deviceToken: hex(4), environment: "production" }],
      alert: { title, body: title, route: { eventType: "task_finished", targetType: "session", targetId: "s", notificationKey: "s" } } });
  }
});

test("摘要和隐私设备分别推送，计划、审批、终态计时与旧设备续期", async t => {
  const { service, store, dir, rows, advance } = setup(t);
  store.register(device(1));
  store.register({ ...device(2), detailMode: "private" });
  store.register(device(2));
  assert.deepEqual(new PushDeviceStore(dir).devices().map(d => d.detailMode), ["summary", "private"]);
  store.bind(activity("s"));
  store.bind({ ...activity("s", 41), deviceId: "d2" });
  const session = { id: "s", title: "月报" };
  const emit = (type: string, payload: object) => service.session(
    { type, sessionId: "s", payload } as ServerMessage, () => session, () => undefined);
  emit("session-started", { session });
  advance(9000);
  emit("session-plan-updated", { steps: [{ status: "completed", step: "编译" }, { status: "inProgress", step: "月报测试" }] });
  emit("approval-requested", { approval: { command: "cat SECRET" } });
  advance(69000);
  emit("session-finished", { status: "completed", session });
  await service.drain();
  assert.equal(rows.length, 12);
  for (const row of rows) {
    parsePush(row);
    assert.equal(row.targets.length, 1);
    if (row.liveActivity) assert.equal(row.liveActivity.contentState.startedAtEpochSec, 1760000000);
    if ([hex(2), hex(41)].includes(row.targets[0].deviceToken)) {
      assert.doesNotMatch(JSON.stringify(row), /月报|stepText|终端命令|耗时|stepCurrent|stepTotal|pendingCount/);
    }
  }
  assert.doesNotMatch(JSON.stringify(rows), /SECRET/);
  assert.ok(rows.some(r => r.alert?.title === "月报 · 需要审批" && r.alert.body.includes("执行终端命令")));
  assert.ok(rows.some(r => r.liveActivity?.contentState.stepText === "1/2 · 月报测试" &&
    r.liveActivity.contentState.stepCurrent === 1 && r.liveActivity.contentState.stepTotal === 2));
  assert.ok(rows.some(r => r.alert?.body.includes("共 2 步 · 耗时 1m18s")));
});

test("群启动与拍板按设备隔离，隐私切换拦截已排队的摘要", async t => {
  const { service, store, rows } = setup(t);
  store.register({ ...device(1), liveActivityStartToken: hex(50) });
  store.register({ ...device(2), liveActivityStartToken: hex(51), detailMode: "private" });
  service.notify("botgroup", "g", "running", true, undefined, { groupName: "研发", memberName: "小王", stepSummary: "评审" });
  await service.drain();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].liveActivity.attributes.title, "研发");
  assert.equal(rows[0].liveActivity.contentState.phaseLabel, "小王 · 处理中");
  assert.doesNotMatch(JSON.stringify(rows[1]), /小王|研发|评审|stepText/);
  service.notify("botgroup", "g", "waiting_decision", true, undefined, { groupName: "研发", question: "是否发布？第二句", optionCount: 3 });
  await service.drain();
  assert.equal(rows[2].alert.body, "是否发布（共 3 个选项）");
  assert.equal(rows[3].alert.title, "协作群等待拍板");
  rows.forEach(row => parsePush(row));
  store.bind(activity("pending"));
  service.notify("session", "pending", "waiting_approval", true, undefined, { title: "敏感摘要" });
  store.register({ ...device(1), detailMode: "private" });
  await service.drain();
  assert.doesNotMatch(JSON.stringify(rows.slice(4)), /敏感摘要|stepText/);
});

test("按需查询智能体昵称，隐私设备不触发查名，运行状态最多保留64个", async t => {
  const { store } = setup(t);
  const rows: any[] = [];
  let lookups = 0;
  const service = new ApnsPushService(store, "https://relay.invalid", async () =>
    ({ installationId: "test", installationSecret: "test" }), async (_, init) => {
      rows.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, invalidTokens: [] });
    }, Date.now, async () => { lookups++; return "审核助手"; });
  store.register({ ...device(1), detailMode: "private" });
  service.notify("taskbot", "a", "failed");
  await service.drain();
  assert.equal(lookups, 0);
  store.register({ ...device(1), detailMode: "summary" });
  service.notify("taskbot", "b", "failed");
  await service.drain();
  assert.equal(rows[1].alert.title, "审核助手 · 执行中断");
  for (let n = 0; n < 65; n++) {
    service.session({ type: "session-plan-updated", sessionId: "s" + n,
      payload: { steps: [{ status: "inProgress", step: "整理" }] } } as ServerMessage,
      () => ({}), () => undefined);
  }
  service.notify("session", "s0", "completed");
  service.notify("session", "s64", "completed");
  await service.drain();
  assert.doesNotMatch(rows.find(row => row.alert.route.targetId === "s0").alert.body, /耗时|共 1 步/);
  assert.match(rows.find(row => row.alert.route.targetId === "s64").alert.body, /共 1 步 · 耗时/);
  rows.forEach(row => parsePush(row));
});

test("会话工作区只传末段，审批去重和处理穿透节流，忽略在途输出", async t => {
  const { service, store, rows } = setup(t);
  store.register({ ...device(1), liveActivityStartToken: hex(50) });
  const session = { id: "s", title: "回归", workspacePath: "/home/dev/项目" };
  const emit = (type: string, id = "") => service.session(
    { type, sessionId: "s", payload: { session, approval: { id, command: "PRIVATE" } } } as unknown as ServerMessage,
    () => session, () => undefined);
  emit("session-started");
  await service.drain();
  assert.equal(rows[0].liveActivity.attributes.spaceName, "项目");
  store.bind(activity("s"));
  for (const id of ["a", "a", "b"]) emit("approval-requested", id);
  emit("session-output");
  for (const id of ["a", "a", "b"]) emit("approval-resolved", id);
  await service.drain();
  rows.forEach(row => parsePush(row));
  const updates = rows.filter(r => r.liveActivity?.event === "update");
  assert.deepEqual(updates.map(r => r.liveActivity.contentState.pendingCount), [1, 2, 1, undefined]);
  assert.equal(updates[1].liveActivity.contentState.stepText, "2项待审 · 执行终端命令");
  assert.equal(updates.at(-1).liveActivity.contentState.status, "running");
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|home/);
});

test("群并行、拍板和智能体对话计数，隐私设备不发任何增强字段", async t => {
  const { service, store, rows } = setup(t);
  for (const n of [1, 2]) {
    store.register({ ...device(n), detailMode: n === 1 ? "summary" : "private" });
    store.bind({ ...activity("g", n + 40), deviceId: "d" + n, targetType: "botgroup" });
    store.bind({ ...activity("b", n + 50), deviceId: "d" + n, targetType: "taskbot" });
  }
  service.notify("botgroup", "g", "running", false, undefined,
    { memberName: "研发", activeWorkers: 2, stepCurrent: 1, stepTotal: 4 });
  service.notify("botgroup", "g", "waiting_decision", false, undefined,
    { memberName: "产品", question: "是否发布？", pendingCount: 2 });
  service.notify("taskbot", "b", "running", false);
  await service.drain();
  rows.forEach(row => parsePush(row));
  const states = (n: number) => rows.filter(r => r.targets[0].deviceToken === hex(n)).map(r => r.liveActivity.contentState);
  assert.equal(states(41)[0].phaseLabel, "2人协作");
  assert.equal(states(41)[0].progress, 25);
  assert.equal(states(41)[1].stepText, "产品：是否发布");
  assert.equal(states(41)[1].pendingCount, 2);
  assert.equal(states(51)[0].activeWorkers, 3);
  assert.equal(rows.find(r => r.liveActivity.contentState.status === "waiting_decision").priority, 10);
  assert.equal(states(42).length + states(52).length, 3);
  assert.doesNotMatch(JSON.stringify([...states(42), ...states(52)]),
    /研发|产品|人协作|stepText|spaceName|actorName|activeWorkers|pendingCount|stepCurrent|stepTotal/);
});

test("旧 Relay 拒收增强字段后只重试一次，10 分钟内使用旧协议", async t => {
  const { service, store, rows, advance } = setup(t, n => n === 1);
  store.register({ ...device(1), liveActivityStartToken: hex(50) });
  const detail = { title: "回归", spaceName: "项目", memberName: "成员", activeWorkers: 2,
    stepSummary: "步".repeat(80), stepCurrent: 0, stepTotal: 3 };
  const send = () => service.notify("session", "s", "running", false, undefined, detail);
  send();
  await service.drain();
  store.bind(activity("s"));
  advance(590000);
  send();
  await service.drain();
  advance(10000);
  send();
  await service.drain();
  rows.forEach(row => parsePush(row));
  assert.deepEqual(rows.map(r => r.liveActivity.contentState.stepText.length), [72, 48, 48, 72]);
  assert.equal(rows[0].liveActivity.attributes.spaceName, "项目");
  assert.doesNotMatch(JSON.stringify(rows.slice(1, 3)), /spaceName|actorName|activeWorkers|stepCurrent|stepTotal/);
});

test("同一智能体并行会话独立清理审批，另一会话仍待审时不发终态", async t => {
  const { service, store, rows } = setup(t);
  store.register(device(1));
  store.bind({ ...activity("b"), targetType: "taskbot" });
  const emit = (id: string, type: string) => {
    const session = { id, internalOrigin: "taskbot" };
    service.session({ type, sessionId: id, payload: { session, status: "completed", approval: { id: "same" } } } as unknown as ServerMessage, () => session, () => "b");
  };
  emit("a", "approval-requested");
  emit("b", "session-started");
  emit("b", "approval-requested");
  emit("b", "session-finished");
  emit("a", "approval-resolved");
  await service.drain();
  const states = rows.filter(r => r.liveActivity).map(r => r.liveActivity.contentState);
  assert.deepEqual(states.map(s => s.pendingCount), [1, 2, 1, undefined]);
  assert.equal(states.at(-1).status, "running");
});

test("400 后切换隐私设置拦截摘要重试，旧载荷被拒不重复发送", async t => {
  const { service, store, rows } = setup(t, n => {
    if (n === 1) store.register({ ...device(1), detailMode: "private" });
    return true;
  });
  store.register(device(1));
  store.bind(activity("s"));
  service.notify("session", "s", "running", false, undefined, { memberName: "研发", stepSummary: "测试" });
  await service.drain();
  assert.equal(rows.length, 1);
  service.notify("session", "s", "waiting_approval", false);
  await service.drain();
  assert.equal(rows.length, 2);
  assert.doesNotMatch(JSON.stringify(rows[1]), /研发|测试|actorName|stepText/);
});
