import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { buildAcpPromptContent } from "./acp/acp-model-catalog.js";
import { ensureImageWorkspaceIgnore } from "./image-workspace-ignore.js";
import { piImageHeader } from "./pi-agent-image-header.js";
import { AcpOutputProjector } from "./acp/acp-output-projector.js";
import { ANTIGRAVITY_ACP_PROFILE } from "./acp/profiles/antigravity-profile.js";
import type { SessionTimelineEntry } from "./session-history.js";
import { advanceAgySessionUsage, AgyTurnMeter } from "./agy-session-usage.js";
import { collectAgyTurnImageUsage, countAgyImages, shouldRotateAgy } from "./botgroup/botgroup-session-turn-limit.js";

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.resolve(".test-agy-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("本地排除幂等，保留受追踪规则和用户文件", async t => {
  const cwd = await fixture(t);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  await fs.writeFile(path.join(cwd, ".gitignore"), "custom");
  git("add", ".gitignore");
  git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "fixture");
  const wt = path.join(await fixture(t), "linked");
  git("worktree", "add", "-q", "--detach", wt);
  for (const root of [cwd, wt]) {
    await fs.writeFile(path.join(root, ".geminiignore"), "custom");
    ensureImageWorkspaceIgnore(root);
    ensureImageWorkspaceIgnore(root);
    for (const name of [".antigravityignore", ".geminiignore"]) {
      const rules = await fs.readFile(path.join(root, name), "utf8");
      assert.equal(rules.split(".rcodex/generated-images/").length, 2);
      assert.ok(rules.includes(".rcodex/attachments/"));
      if (name === ".geminiignore") assert.ok(rules.startsWith("custom\n"));
    }
    for (const dir of ["attachments","generated-images"]) {
      await fs.mkdir(path.join(root, ".rcodex", dir), { recursive: true });
      await fs.writeFile(path.join(root, ".rcodex", dir, "a.png"), "data");
    }
    assert.equal(git("-C", root, "status", "--porcelain"), "");
  }
});

test("AGY 按图片或重图轮数轮换，读取同一调用只计一次", () => {
  const read = { kind: "tool-call", status: "completed", name: "view_image", callId: "1" };
  assert.equal(countAgyImages([{ message: { type: "session-timeline", payload: { items: [read, read] } } } as never],
    "- a.png（image/png，1MB）：/a.png", ".rcodex/generated-images/x.png"), 3);
  assert.equal(shouldRotateAgy("antigravity", { images: 3, turns: 1 }, {}), false);
  assert.ok(shouldRotateAgy("antigravity", { images: 4, turns: 1 }, {}));
  assert.ok(shouldRotateAgy("antigravity", { images: 3, turns: 2 }, {}));
  assert.ok(shouldRotateAgy("antigravity", { images: 2, turns: 2 }, { RCODEX_AGY_IMAGE_SESSION_MAX_TURNS: "2" }));
  assert.equal(shouldRotateAgy("codex", { images: 4, turns: 4 }), false);
});

test("ACP 竖图仅压送模帧，无编码器时回退原图", async t => {
  const dir = await fixture(t);
  const absolutePath = path.join(dir, "input.png");
  try { execFileSync("ffmpeg", ["-version"]); } catch { return t.skip("缺少 ffmpeg"); }
  execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","testsrc=size=800x1600:rate=1",
    "-frames:v","1","-threads","1",absolutePath]);
  await fs.appendFile(absolutePath, Buffer.alloc(300 * 1024));
  const original = await fs.readFile(absolutePath);
  const build = async () => (await buildAcpPromptContent({} as never, "test", [{
    id: "1", relativePath: "input.png", kind: "image", absolutePath, originalName: "input.png", mimeType: "image/png", size: original.length,
  }], { image: true }))[1];
  const frame = await build();
  assert.equal(frame.mimeType, "image/webp");
  const data = Buffer.from(String(frame.data), "base64");
  assert.ok(data.length < original.length);
  assert.equal(piImageHeader(data)?.height, 1280);
  await fs.appendFile(absolutePath, Buffer.alloc(2 * 1024 * 1024));
  const large = await fs.stat(absolutePath);
  const largeBuild = async () => (await buildAcpPromptContent({} as never, "test", [{
    id: "1", relativePath: "input.png", kind: "image", absolutePath, originalName: "input.png",
    mimeType: "image/png", size: large.size,
  }], { image: true }))[1];
  assert.equal((await largeBuild()).mimeType, "image/webp");
  const saved = process.env.PATH;
  try {
    process.env.PATH = dir;
    assert.equal((await largeBuild()).type, "resource_link");
    await fs.truncate(absolutePath, original.length);
    assert.equal((await build()).data, original.toString("base64"));
  } finally { process.env.PATH = saved; }
  assert.deepEqual(await fs.readFile(absolutePath), original);
});

test("AGY 默认禁遥测，可显式回退，保留权限模式", () => {
  const old = process.env.RCODEX_AGY_DISABLE_TELEMETRY;
  try {
    delete process.env.RCODEX_AGY_DISABLE_TELEMETRY;
    assert.deepEqual(ANTIGRAVITY_ACP_PROFILE.buildSpawnArgs("ask"), ["acp", "--disable-telemetry"]);
    assert.deepEqual(ANTIGRAVITY_ACP_PROFILE.buildSpawnArgs("full"),
      ["acp", "--disable-telemetry", "--dangerously-skip-permissions"]);
    process.env.RCODEX_AGY_DISABLE_TELEMETRY = "false";
    assert.deepEqual(ANTIGRAVITY_ACP_PROFILE.buildSpawnArgs("full"), ["acp", "--dangerously-skip-permissions"]);
    assert.deepEqual(ANTIGRAVITY_ACP_PROFILE.buildSpawnArgs("auto"), ["acp"]);
  } finally {
    if (old === undefined) delete process.env.RCODEX_AGY_DISABLE_TELEMETRY;
    else process.env.RCODEX_AGY_DISABLE_TELEMETRY = old;
  }
});

test("AGY 真实 ACP 大写 Path 和 locations 跨实时流、滑窗去重，读图字节独立触发轮换", async t => {
  const dir = await fixture(t);
  const file = path.join(dir, "a b.png");
  const shot = path.join(dir, "insp_shot.png");
  await fs.writeFile(file, Buffer.alloc(1024 * 1024));
  await fs.writeFile(shot, Buffer.alloc(512 * 1024));
  const events: SessionTimelineEntry[] = [];
  const meter = new AgyTurnMeter();
  const output = new AcpOutputProjector(ANTIGRAVITY_ACP_PROFILE, "turn", event => {
    const payload = { sessionId: "s", stream: "event" as const, ...event };
    meter.observeOutput(payload);
    events.push({ message: { type: "session-output", timestamp: new Date().toISOString(), sessionId: "s", payload } });
  });
  output.update({ sessionUpdate: "tool_call", toolCallId: "a", title: "读取", kind: "read",
    status: "in_progress", rawInput: { Path: file } });
  assert.equal(countAgyImages(events, "", ""), 0);
  output.update({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" });
  output.update({ sessionUpdate: "tool_call", toolCallId: "shot", title: "read_file",
    locations: [{ path: shot, line: 42 }, { path: file }], status: "completed" });
  output.update({ sessionUpdate: "tool_call", toolCallId: "failed", title: "read_file",
    kind: "read", rawInput: { file_path: file }, status: "failed" });
  output.update({ sessionUpdate: "tool_call", toolCallId: "edit", title: "修改", kind: "edit",
    rawInput: { path: file }, status: "completed" });
  assert.equal(countAgyImages(events.slice(0, 2), "", ""), 1);
  assert.equal(countAgyImages([...events, ...events], "", ""), 2);
  const usage = await collectAgyTurnImageUsage(events.slice(2), "", "", meter);
  assert.deepEqual(usage, { images: 2, bytes: 1_572_864 });
  assert.ok(shouldRotateAgy("antigravity", { ...usage, turns: 1 }, {}));
  assert.equal(shouldRotateAgy("antigravity", { ...usage, turns: 1, bytes: usage.bytes - 1 }, {}), false);
});

test("AGY 兼容原始 Path、标题、toolType、视觉后缀及缺失文件，路径估算单轮至多 32 个", async t => {
  const dir = await fixture(t);
  const read = (id: string, fields: Record<string, unknown>): SessionTimelineEntry => ({
    message: { type: "session-output", timestamp: new Date().toISOString(), sessionId: "s",
      payload: { sessionId: "s", stream: "event", eventType: "item/completed",
        jsonPayload: { item: { type: "dynamicToolCall", id, ...fields } } } },
  });
  const events = [
    read("1", { kind: "read", rawInput: { Path: path.join(dir, "missing.HEIF") } }),
    read("2", { toolType: "read", title: "File ./a.PDF:1" }),
    read("3", { title: "read_file", details: [{ key: "locations", body: "pic.bmp:33" }] }),
    read("4", { kind: "read", details: [{ key: "path", body: "a.webp.txt" }] }),
  ];
  assert.deepEqual(await collectAgyTurnImageUsage(events, "", ""), { images: 3, bytes: 0 });
  const files = await Promise.all(Array.from({ length: 33 }, async (_, i) => {
    const file = path.join(dir, i + ".jpg");
    await fs.writeFile(file, "X");
    return read(String(i), { kind: "read", title: "File " + file });
  }));
  assert.deepEqual(await collectAgyTurnImageUsage(files, "", ""), { images: 33, bytes: 32 });
});

test("AGY 图片阈值可调且有界，含图会话纯文本续聊也推进轮数", () => {
  const next = advanceAgySessionUsage({ agyImageUsage: { images: 1, turns: 1 } },
    { images: 0, bytes: 0, plannerSteps: 2 }, 7);
  assert.deepEqual(next.agyImageUsage, { images: 1, turns: 2 });
  assert.ok(shouldRotateAgy("antigravity", next.agyImageUsage, {}));
  assert.equal(shouldRotateAgy("antigravity", next.agyImageUsage, { RCODEX_AGY_IMAGE_SESSION_MAX_TURNS: "3" }), false);
  assert.ok(shouldRotateAgy("antigravity", { images: 2, turns: 1 }, { RCODEX_AGY_IMAGE_SESSION_MAX_IMAGES: "2" }));
  assert.ok(shouldRotateAgy("antigravity", { images: 1000, turns: 1 }, { RCODEX_AGY_IMAGE_SESSION_MAX_IMAGES: "9000" }));
  assert.equal(shouldRotateAgy("antigravity", { images: 1, turns: 1, bytes: 262143 },
    { RCODEX_AGY_IMAGE_SESSION_MAX_BYTES: "1" }), false);
  assert.ok(shouldRotateAgy("antigravity", { images: 1, turns: 1, bytes: 262144 },
    { RCODEX_AGY_IMAGE_SESSION_MAX_BYTES: "262144" }));
  assert.ok(shouldRotateAgy("antigravity", { images: 1, turns: 1, bytes: 50 * 1024 ** 2 },
    { RCODEX_AGY_IMAGE_SESSION_MAX_BYTES: "999999999" }));
});

test("AGY 多步总量不会覆盖真实水位，续跑累加后在新会话清零", () => {
  const meter = new AgyTurnMeter();
  meter.observeOutput({ sessionId: "s", stream: "event", eventType: "thread/tokenUsage/updated",
    jsonPayload: { tokenUsage: { turnUsage: { inputTokens: 3000000 },
      last: { inputTokens: 170000, outputTokens: 0, cachedInputTokens: 0 } } } });
  assert.equal(meter.contextUsedTokens, 170000);
  const turn = { plannerSteps: 3, images: 1, bytes: 100, contextUsedTokens: meter.contextUsedTokens };
  const first = advanceAgySessionUsage(undefined, turn, 1);
  const second = advanceAgySessionUsage(first, { ...turn, plannerSteps: 2 }, 1);
  const third = advanceAgySessionUsage(second, { ...turn, images: 0, bytes: 0 }, 2);
  assert.deepEqual(third, { agyImageUsage: { images: 2, bytes: 200, turns: 3 },
    cumulativePlannerSteps: 8, lastContextUsedTokens: 170000, lastTaskRootSeq: 2 });
  const fresh = advanceAgySessionUsage(undefined, { plannerSteps: 1, images: 0, bytes: 0 }, 3);
  assert.equal(fresh.cumulativePlannerSteps, 1);
  assert.equal(fresh.agyImageUsage, undefined);
  assert.equal(fresh.lastContextUsedTokens, undefined);
});
