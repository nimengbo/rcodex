import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import { TaskBotStore } from "./taskbot-store.js";
import { handleBotGroupRoute } from "./botgroup/botgroup-route.js";
import {
  edit,
  pickNextReadyTodo,
  BotGroupTodoStore,
} from "./botgroup/botgroup-todo-store.js";
import { schedule, cleanTree } from "./botgroup/botgroup-todo-scheduler.js";
import type { TaskBotSessionManager } from "./taskbot-service.js";
import type { BotGroupTodoFile } from "./botgroup/botgroup-types.js";

async function setup(t: TestContext, enforced = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-todo-fixture-"));
  let now = new Date(2026, 3, 1, 12);
  const store = new BotGroupStore(root),
    taskBotStore = new TaskBotStore(root);
  await store.ensureRoot();
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({ id: "lead", name: "Lead", provider: "codex" });
  const calls: any[] = [];
  const session = {
    id: "mock-1",
    sessionType: "development",
    title: "mock",
    provider: "codex",
    status: "completed",
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    events: [],
    approvals: [],
  };
  const sessions = {
    async startSession(input: unknown) {
      calls.push(input);
      return session;
    },
    getSessionById: () => undefined,
    async waitForSessionTerminal() {
      return session;
    },
    listRecentSessionEvents: () => [
      {
        seq: 1,
        message: {
          type: "session-output",
          sessionId: session.id,
          payload: {
            eventType: "item/completed",
            jsonPayload: {
              item: {
                type: "agentMessage",
                phase: "final_answer",
                text: "调研结束，建议先核对记录。",
              },
            },
          },
        },
      },
    ],
    onSessionEvent: () => () => {},
    interruptSession: async () => {},
    resolveApproval: async () => {},
  } as TaskBotSessionManager;
  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions,
    now: () => now,
  });
  t.after(async () => {
    await service.waitForIdle();
    await service.dispose();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const g = await store.createGroup({
    name: "待办测试",
    members: [{ botId: "lead", role: "lead", handle: "lead" }],
    orchestration: { taskIsolationMode: enforced ? "enforced" : "legacy" },
  });
  const events: string[] = [];
  service.subscribe(g.id, (e) => events.push(e.type));
  async function api(
    method = "GET",
    suffix = "",
    body: unknown = {},
    authorized = true,
  ) {
    const res = await handleBotGroupRoute(
      {
        method,
        pathname:
          (method === "GET" ? "" : "/api") +
          "/botgroups/" +
          g.id +
          "/todos" +
          suffix,
        searchParams: new URLSearchParams(),
        authorized,
        readBody: async () => body,
      },
      service,
    );
    assert.ok(res);
    return { status: res.status, ...(res.body as any) };
  }
  const files = new BotGroupTodoStore(
    (id) => store.groupDir(id),
    () => now,
  );
  return {
    root,
    calls,
    files,
    service,
    g,
    api,
    store,
    events,
    advance: (minutes: number) => {
      now = new Date(+now + minutes * 60000);
    },
    tick: () => service.todos["tick"](g.id),
  };
}
test("双入口鉴权、并发记录不发消息，白名单、过滤与清理", async (t) => {
  const { api, events, calls } = await setup(t);
  assert.equal((await api("GET", "", {}, false)).status, 401);
  for (const body of [
    { title: " " },
    { title: "a".repeat(121) },
    { title: "a", description: "a".repeat(1001) },
    { title: "a", status: "in_progress" },
  ])
    assert.equal((await api("POST", "", body)).status, 400);
  const responses = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      api("POST", "", { title: " 想法 " + i }),
    ),
  );
  assert.ok(
    responses.every((r) => r.status === 201 && r.item.status === "note"),
  );
  assert.equal((await api()).counts.note, 12);
  assert.deepEqual(events, Array(12).fill("todos_changed"));
  assert.equal(calls.length, 0);
  const key = "/" + responses[0].item.id;
  assert.equal(
    (await api("PATCH", key, { status: "in_progress" })).status,
    400,
  );
  assert.equal(
    (await api("PATCH", key, { status: "done" })).item.status,
    "done",
  );
  assert.equal((await api("PATCH", key, { status: "ready" })).status, 409);
  assert.equal((await api("POST", "/clear-done")).clearedCount, 1);
  assert.equal(
    (await api("DELETE", "/" + responses[1].item.id)).counts.total,
    10,
  );
});
test("容量 1000、确定排序、自然日配额和损坏文件保护", async (t) => {
  const { api, files, g, advance, store } = await setup(t);
  await files.run(g.id, async (f, save) => {
    for (let j = 0; j < 1000; j++)
      edit(
        f,
        "POST",
        "",
        { title: String(j), priority: j < 998 ? "P1" : "P0", status: "ready" },
        new Date(j).toISOString(),
        true,
      );
    assert.equal(pickNextReadyTodo(f.items)?.title, "998");
    f.dailyQuota.usedCount = 3;
    await save();
  });
  assert.equal(
    (await api("POST", "", { title: "满" })).error,
    "botgroup_todo_limit_reached",
  );
  advance(1440);
  assert.equal((await api()).dailyQuota.usedCount, 0);
  const file = path.join(store.groupDir(g.id), "todos.json");
  for (const raw of ["{", "{}", '{"schemaVersion":2}']) {
    await fs.writeFile(file, raw);
    assert.equal((await api("POST", "", { title: "保护" })).status, 503);
    assert.equal(await fs.readFile(file, "utf8"), raw);
  }
});

test("待办满额时自动滚动归档最旧 done 项（支持分卷与失败降级零丢数据）", async (t) => {
  const { BotGroupTodoStore } = await import("./botgroup/botgroup-todo-store.js");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "todo-archive-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const groupId = "grp";
  const groupDir = path.join(root, groupId);
  await fs.mkdir(groupDir, { recursive: true });
  const nowDate = new Date("2026-12-25T00:00:00.000Z");
  const store = new BotGroupTodoStore(() => groupDir, () => nowDate, {
    maxTodos: 3,
    archiveRollBytes: 250,
  });

  // 写入 3 条 done 项触发满额滚动归档（小分卷阈值确保 -001/-002 递增）
  await store.run(groupId, async (f, save) => {
    for (let i = 1; i <= 3; i += 1) {
      const created = edit(f, "POST", "", { title: `旧任务-${i}` }, new Date(i * 1000).toISOString(), true, store.maxTodos).item!;
      edit(f, "PATCH", created.id, { status: "done" }, new Date(i * 2000).toISOString(), true, store.maxTodos);
    }
    await save();
  });

  await store.run(groupId, async (f, save, archiveDone) => {
    const res = await archiveDone(1);
    assert.equal(res.failed, false);
    assert.equal(res.archivedCount, 1);
    edit(f, "POST", "", { title: "新任务-4" }, nowDate.toISOString(), true, store.maxTodos);
    await save();
  });
  await store.run(groupId, async (f, save, archiveDone) => {
    const res = await archiveDone(1);
    assert.equal(res.failed, false);
    assert.equal(res.archivedCount, 1);
    edit(f, "POST", "", { title: "新任务-5" }, nowDate.toISOString(), true, store.maxTodos);
    await save();
  });

  const archiveFiles = (await fs.readdir(groupDir))
    .filter((name) => /^todos-archive-202612(?:-\d{3,})?\.ndjson$/.test(name))
    .sort((a, b) => {
      const vol = (n: string) => Number(/^todos-archive-202612-(\d{3,})\.ndjson$/.exec(n)?.[1] ?? 0);
      return vol(a) - vol(b);
    });
  assert.ok(archiveFiles.length >= 2, `期望分卷递增，实际: ${archiveFiles.join(",")}`);
  assert.equal(archiveFiles[0], "todos-archive-202612.ndjson");
  assert.equal(archiveFiles[1], "todos-archive-202612-001.ndjson");

  const firstEntry = JSON.parse((await fs.readFile(path.join(groupDir, archiveFiles[0]!), "utf8")).trim());
  assert.equal(firstEntry.kind, "todo");
  assert.equal(firstEntry.groupId, groupId);
  assert.equal(firstEntry.item.title, "旧任务-1");

  // 归档失败降级：把下一个新卷路径占成目录，确认热数据零丢失且不写入损坏数据
  const nextVolPath = path.join(groupDir, "todos-archive-202612-002.ndjson");
  await fs.mkdir(nextVolPath);
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
  try {
    await store.run(groupId, async (f, _save, archiveDone) => {
      const beforeIds = f.items.map((item) => item.id);
      const res = await archiveDone(1);
      assert.equal(res.failed, true);
      assert.equal(res.archivedCount, 0);
      assert.deepEqual(f.items.map((item) => item.id), beforeIds, "归档失败不得删除热 done 数据");
    });
  } finally {
    console.warn = origWarn;
  }
  assert.ok(warnings.some((w) => w.includes("待办冷归档写入失败")));
});
for (const enforced of [false, true])
  test("群忙确认、并发防重与只读终态 " + enforced, async (t) => {
    const { api, g, service, calls, events } = await setup(t, enforced);
    const item = (await api("POST", "", { title: "修复闪退" })).item;
    const key = "/" + item.id;
    service["humanRoutes"].set(g.id, Promise.resolve());
    assert.equal(
      (await api("POST", key + "/dispatch")).error,
      "botgroup_busy_confirm_required",
    );
    const results = await Promise.all(
      [1, 2].map(() =>
        api("POST", key + "/dispatch", { confirmQueueWhenBusy: true }),
      ),
    );
    service["humanRoutes"].delete(g.id);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const ok = results.find((r) => r.status === 200);
    assert.equal(ok.queued, true);
    assert.equal(ok.taskId, g.id + ":" + ok.messageSeq);
    assert.equal((await api("DELETE", key)).status, 409);
    await service.waitForIdle();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].approvalDelegationPolicy, "patrol-readonly");
    const data = await api();
    assert.equal(data.dailyQuota.usedCount, 0);
    assert.equal(
      data.items[0].status,
      "in_progress",
      JSON.stringify(data.items),
    );
    assert.equal(data.items[0].queuedForDispatch, false);
    assert.match(data.items[0].lastRunSummary, /方案/);
    assert.ok(events.includes("message"));
    await service.todos.restore(g);
    assert.equal((await api()).items[0].status, "in_progress");
  });
test("空闲、人工让路、暂停、自动配额、重启不重放", async (t) => {
  const { api, service, g, tick, advance, files, calls } = await setup(t);
  await api("POST", "", { title: "低", priority: "P2", status: "ready" });
  await api("POST", "", { title: "高", priority: "P0", status: "ready" });
  await api("PATCH", "/auto-config", {
    enabled: true,
    idleThresholdMinutes: 5,
    dailyLimit: 1,
  });
  await tick();
  assert.equal(calls.length, 0);
  advance(5);
  service["humanRoutes"].set(g.id, Promise.resolve());
  await tick();
  service["humanRoutes"].delete(g.id);
  assert.equal((await api()).dailyQuota.usedCount, 0);
  advance(6);
  await tick();
  await service.waitForIdle();
  const data = await api();
  assert.equal(data.items[1].status, "in_progress");
  assert.equal(data.dailyQuota.usedCount, 1);
  await files.run(g.id, async (f, save) => {
    delete f.items[1].lastRunSummary;
    await save();
  });
  await service.todos.restore(g);
  const snapshot = await api();
  assert.equal(snapshot.items[1].status, "interrupted");
  assert.equal(snapshot.autoSchedule.state, "quota_reached");
  advance(30);
  await tick();
  assert.equal(calls.length, 1);
});
test("审批、无 Lead 和工作树检查失败均保守处理", async (t) => {
  const { files, g, root } = await setup(t);
  await files.run(g.id, async (f: BotGroupTodoFile) => {
    f.autoConfig.enabled = true;
    edit(
      f,
      "POST",
      "",
      { title: "abc", status: "ready" },
      new Date().toISOString(),
      true,
    );
    const r = { enabled: true, busy: false, pending: true };
    assert.equal(schedule(f, r, 600000).state, "no_lead");
    assert.equal(
      schedule(f, { ...r, lead: { id: "a", name: "a", handle: "a" } }, 600000)
        .state,
      "paused_pending_ask",
    );
  });
  assert.equal(await cleanTree(undefined), false);
  execFileSync("git", ["init", "-q", root]);
  assert.equal(await cleanTree(root), false);
});
for (const after of [false, true])
  test("消息写入失败边界，已追加=" + after, async (t) => {
    const { api, tick, advance, store, calls } = await setup(t);
    await api("POST", "", { title: "重试", status: "ready" });
    await api("PATCH", "/auto-config", { enabled: true });
    advance(11);
    if (after)
      t.mock.method(store, "maybeRotateActiveSegment" as never, async () => {
        throw Error("rotate");
      });
    else
      t.mock.method(store, "appendMessage", async () => {
        throw Error("append");
      });
    await assert.rejects(tick(), after ? /rotate/ : /append/);
    const data = await api();
    assert.equal(data.dailyQuota.usedCount, after ? 1 : 0);
    assert.equal(data.items[0].status, after ? "interrupted" : "ready");
    assert.equal(!!data.items[0].linkedTaskId, after);
    assert.equal(calls.length, 0);
  });
test("自动标准流程遇脏工作树降级，消息可追溯", async (t) => {
  const { api, tick, advance, store, calls, root, g, service } = await setup(t);
  const group = await store.updateGroup(g.id, {
    workspacePath: root,
    worktreeMode: "direct",
  });
  assert.ok(group);
  execFileSync("git", ["init", "-q", root]);
  await fs.writeFile(path.join(root, "dirty.txt"), "保留");
  await api("POST", "", { title: "未提交", status: "ready" });
  await api("PATCH", "/auto-config", { enabled: true, mode: "standard_flow" });
  advance(11);
  await tick();
  await service.waitForIdle();
  const data = await api();
  const msg = (await store.queryMessages(g.id, { limit: 10 })).messages.find(
    (m) => m.seq === data.items[0].linkedMessageSeq,
  );
  assert.equal(msg?.meta?.todoMode, "plan_only");
  assert.match(msg!.content, /未提交改动/);
  assert.equal(calls[0].approvalDelegationPolicy, "patrol-readonly");
  assert.equal(await fs.readFile(path.join(root, "dirty.txt"), "utf8"), "保留");
});
test("无有效 Lead 拒绝开启和交办，空池释放预约", async (t) => {
  const { api, service } = await setup(t);
  const active = service.todos.scheduler["active"];
  await api("PATCH", "/auto-config", { enabled: true });
  assert.equal(active.size, 0);
  const key =
    "/" + (await api("POST", "", { title: "待办", status: "ready" })).item.id;
  assert.equal(active.size, 1);
  await api("PATCH", key, { status: "note" });
  assert.equal(active.size, 0);
  await api("PATCH", "/auto-config", { enabled: false });
  await service["taskBotStore"].updateBot("lead", { enabled: false });
  assert.equal(
    (await api("PATCH", "/auto-config", { enabled: true })).error,
    "botgroup_todo_no_lead",
  );
  assert.equal(
    (await api("POST", key + "/dispatch")).error,
    "botgroup_todo_no_lead",
  );
});
test("投递失败时标记中断，手动重置后才能再次自动领取", async (t) => {
  const { api, service } = await setup(t);
  const key = "/" + (await api("POST", "", { title: "失败回归" })).item.id;
  t.mock.method(service["sessions"], "startSession", async () => {
    throw new Error("模拟成员故障");
  });
  await api("POST", key + "/dispatch");
  await service.waitForIdle();
  const failed = (await api()).items[0];
  assert.equal(failed.status, "interrupted");
  const reset = (await api("PATCH", key, { status: "ready" })).item;
  assert.equal(reset.status, "ready");
  assert.equal(reset.linkedTaskId, undefined);
});

async function attachmentFixture(t: TestContext) {
  const env = await setup(t);
  const { g, store } = env;
  const dir = store.attachmentsDir(g.id);
  await fs.mkdir(dir, { recursive: true });
  const files = await Promise.all(
    Array.from({ length: 22 }, async (_, n) => {
      const id = "att_" + String(n).padStart(16, "0");
      const originalName =
        n === 0 ? "报".repeat(130) + ".docx" : "截图" + n + ".png";
      const absolutePath = path.join(dir, id);
      const metaPath = absolutePath + ".meta.json";
      const attachment = {
        id,
        absolutePath,
        originalName,
        relativePath: "attachments/" + id,
        size: 3,
        kind: n ? "image" : "file",
        mimeType: n ? "image/png" : "application/octet-stream",
        ...(n === 0
          ? {
              extractedTextRelativePath: id + ".txt",
              extractedTextAbsolutePath: absolutePath + ".txt",
            }
          : {}),
      };
      await fs.writeFile(absolutePath, "abc");
      if (attachment.extractedTextAbsolutePath)
        await fs.writeFile(attachment.extractedTextAbsolutePath, "报告");
      await fs.writeFile(
        metaPath,
        JSON.stringify({ groupId: n === 21 ? "different" : g.id, attachment }),
      );
      return { attachment, metaPath, ref: { id } };
    }),
  );
  return { ...env, files };
}

test("附件整组替换、去重、标题兜底、历史无附件兼容及仅解引用", async (t) => {
  const { api, files, store, g } = await attachmentFixture(t);
  const refs = files.slice(0, 5).map((f) => f.ref);
  const created = await api("POST", "", {
    title: " ",
    attachments: [
      { ...refs[0], absolutePath: "/fake", originalName: "fake", size: 9000 },
      ...refs,
    ],
  });
  assert.equal(created.status, 201);
  assert.equal(created.item.title, "报".repeat(120));
  assert.deepEqual(
    created.item.attachments,
    files.slice(0, 5).map((f) => f.attachment),
  );
  const key = "/" + created.item.id;
  assert.deepEqual(
    (await api("PATCH", key, { title: "保留" })).item.attachments,
    created.item.attachments,
  );
  assert.deepEqual(
    (await api("PATCH", key, { attachments: [refs[1]] })).item.attachments,
    [files[1].attachment],
  );
  await api("PATCH", key, { attachments: [] });
  const stored = JSON.parse(
    await fs.readFile(path.join(store.groupDir(g.id), "todos.json"), "utf8"),
  );
  assert.ok(!("attachments" in stored.items[0]));
  assert.ok(!("attachments" in (await api()).items[0]));
  await api("PATCH", key, { attachments: refs });
  assert.equal((await api("DELETE", key)).status, 200);
  const second = await api("POST", "", { attachments: [refs[1]] });
  assert.equal(second.item.title, files[1].attachment.originalName);
  const done = "/" + second.item.id;
  await api("PATCH", done, { status: "done" });
  for (const patch of [
    { attachments: [] },
    { title: "覆盖" },
    { status: "note", attachments: refs },
  ]) {
    const blocked = await api("PATCH", done, patch);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.error, "botgroup_todo_already_done");
  }
  assert.equal((await api("POST", "/clear-done")).clearedCount, 1);
  for (const { attachment, metaPath } of files) {
    assert.equal(await fs.readFile(attachment.absolutePath, "utf8"), "abc");
    assert.deepEqual(
      JSON.parse(await fs.readFile(metaPath, "utf8")).attachment,
      attachment,
    );
  }
});
test("超限、伪造归属、缺失及非法 ID 不落盘", async (t) => {
  const { api, files } = await attachmentFixture(t);
  for (const [attachments, error] of [
    [files.slice(0, 21).map((f) => f.ref), "botgroup_todo_too_many_attachments"],
    [[files[21].ref], "botgroup_attachment_not_found"],
    [[{ id: "att_ffffffffffffffff" }], "botgroup_attachment_not_found"],
    [[{ id: "../escape" }], "botgroup_invalid_attachment_id"],
    [[{}], "botgroup_invalid_attachment_id"],
    [[], "botgroup_todo_invalid"],
    [null, "botgroup_todo_invalid"],
  ] as const) {
    const result = await api("POST", "", { attachments });
    assert.equal(result.status, 400);
    assert.equal(result.error, error);
  }
  assert.equal((await api()).revision, 0);
});
for (const mode of ["manual", "queue", "auto"])
  test(
    "群消息与 Lead 获得有效附件及 Office 文本，缺失文件降级 " + mode,
    async (t) => {
      const { api, files, service, g, store, advance, tick, calls } =
        await attachmentFixture(t);
      const [doc, img, lost] = files;
      const created = await api("POST", "", {
        title: "核对",
        attachments: [doc.ref, img.ref, lost.ref],
        status: "ready",
      });
      const key = "/" + created.item.id;
      await fs.unlink(lost.attachment.absolutePath);
      if (mode === "auto") {
        await api("PATCH", "/auto-config", { enabled: true });
        advance(11);
        await tick();
      } else {
        if (mode === "queue")
          service["humanRoutes"].set(g.id, Promise.resolve());
        const res = await api("POST", key + "/dispatch", {
          confirmQueueWhenBusy: mode === "queue",
        });
        service["humanRoutes"].delete(g.id);
        assert.equal(res.status, 200);
        assert.equal(res.queued, mode === "queue");
      }
      await service.waitForIdle();
      const blocked = await api("PATCH", key, { attachments: [] });
      assert.equal(blocked.status, 409);
      assert.equal(blocked.error, "botgroup_todo_in_progress");
      const msg = (
        await store.queryMessages(g.id, { limit: 10 })
      ).messages.find((m) => m.meta?.todoId === created.item.id)!;
      assert.deepEqual(msg.attachments, [doc.attachment, img.attachment]);
      assert.ok(
        msg.content.includes("已失效或不可读：" + lost.attachment.originalName),
      );
      assert.ok(!msg.content.includes(doc.attachment.absolutePath));
      assert.equal(calls.length, 1);
      for (const file of [
        doc.attachment.absolutePath,
        doc.attachment.extractedTextAbsolutePath!,
        img.attachment.absolutePath,
      ])
        assert.ok(calls[0].prompt.includes(file));
      assert.ok(!calls[0].prompt.includes(lost.attachment.absolutePath));
    },
  );

test("PATROL-46：正常完成且无未决拍板自动置 done；有 pending_ask 保留 in_progress；旧回执不覆盖已 done；重启台账已完成自动置 done", async (t) => {
  const { api, service, g, store, files, events } = await setup(t, true);
  // 1. 正常完成（无 pending_ask）自动流转 done 并广播 todos_changed
  const todo1 = (await api("POST", "", { title: "自动结案测试", status: "ready" })).item;
  const dispatch1 = await api("POST", `/${todo1.id}/dispatch`, { mode: "standard_flow" });
  assert.equal(dispatch1.status, 200);
  const stored1 = await files.run(g.id, async (f) => f.items.find((i) => i.id === todo1.id)!);
  events.length = 0;
  (service.todos as unknown as { report(id: string, token: string, stage: string, plan: boolean): void })
    .report(g.id, stored1.dispatchToken!, "completed", false);
  await new Promise((r) => setTimeout(r, 30));
  const after1 = (await api()).items.find((i: { id: string }) => i.id === todo1.id);
  assert.equal(after1.status, "done");
  assert.ok(after1.completedAt);
  assert.ok(events.includes("todos_changed"));

  // 2. 重启 restore：台账已 completed 且无 pendingAskSeqs 的非 plan_only 项自动置 done
  await service.waitForIdle();
  const todo3 = (await api("POST", "", { title: "重启补结案", status: "ready" })).item;
  const d3 = await api("POST", `/${todo3.id}/dispatch`, { mode: "standard_flow", confirmQueueWhenBusy: true });
  assert.equal(d3.status, 200, JSON.stringify(d3));
  await service.waitForIdle();
  await new Promise((r) => setTimeout(r, 40));
  const ledgerPath = path.join(store.groupDir(g.id), "task-ledger.json");
  const state = JSON.parse(await fs.readFile(ledgerPath, "utf8"));
  const task = state.tasks[d3.taskId];
  assert.ok(task, JSON.stringify({ taskId: d3.taskId, keys: Object.keys(state.tasks) }));
  task.status = "completed";
  task.pendingAskSeqs = [];
  await fs.writeFile(ledgerPath, JSON.stringify(state));
  await files.run(g.id, async (f, save) => {
    const it = f.items.find((i) => i.id === todo3.id)!;
    it.status = "in_progress";
    delete it.completedAt;
    it.lastRunSummary = "本轮推进中";
    await save();
  });
  await service.todos.restore(g);
  const after3 = (await api()).items.find((i: { id: string }) => i.id === todo3.id);
  assert.equal(after3.status, "done");
  assert.ok(after3.completedAt);

  // 3. 已有 pending_ask 时完成不误结案，保留 in_progress；手动标记完成 in_progress -> done 后，旧回执不覆盖
  const todo2 = (await api("POST", "", { title: "待拍板测试", status: "ready" })).item;
  const d2 = await api("POST", `/${todo2.id}/dispatch`, { mode: "standard_flow", confirmQueueWhenBusy: true });
  assert.equal(d2.status, 200, JSON.stringify(d2));
  const stored2 = await files.run(g.id, async (f) => f.items.find((i) => i.id === todo2.id)!);
  const askMsg = await store.appendMessage(g.id, {
    senderType: "bot",
    senderBotId: "lead",
    senderName: "负责人",
    kind: "chat",
    mentions: [],
    content: "请拍板方案",
    meta: { askUser: true, askUserQuestion: "选哪个方案？", askUserOptions: ["A", "B"], askUserStatus: "pending" },
  });
  await service.waitForIdle();
  const ledgerBefore2 = JSON.parse(await fs.readFile(ledgerPath, "utf8"));
  if (ledgerBefore2.tasks[d2.taskId]) {
    ledgerBefore2.tasks[d2.taskId].status = "waiting_user";
    ledgerBefore2.tasks[d2.taskId].pendingAskSeqs = [askMsg.seq];
    delete ledgerBefore2.tasks[d2.taskId].callback;
    await fs.writeFile(ledgerPath, JSON.stringify(ledgerBefore2));
  }
  await files.run(g.id, async (f, save) => {
    const it = f.items.find((i) => i.id === todo2.id)!;
    it.status = "in_progress";
    delete it.completedAt;
    await save();
  });
  (service.todos as unknown as { report(id: string, token: string, stage: string, plan: boolean): void })
    .report(g.id, stored2.dispatchToken!, "completed", false);
  await new Promise((r) => setTimeout(r, 30));
  const after2 = (await api()).items.find((i: { id: string }) => i.id === todo2.id);
  assert.equal(after2.status, "in_progress");
  assert.match(after2.lastRunSummary, /拍板/);

  const manualDone = await api("PATCH", `/${todo2.id}`, { status: "done" });
  assert.equal(manualDone.status, 200);
  assert.equal(manualDone.item.status, "done");
  (service.todos as unknown as { report(id: string, token: string, stage: string, plan: boolean): void })
    .report(g.id, stored2.dispatchToken!, "failed", false);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await api()).items.find((i: { id: string }) => i.id === todo2.id).status, "done");
});
