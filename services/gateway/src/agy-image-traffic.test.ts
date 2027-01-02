import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { buildAcpPromptContent } from "./acp/acp-model-catalog.js";
import { ensureImageWorkspaceIgnore } from "./image-workspace-ignore.js";
import { piImageHeader } from "./pi-agent-image-header.js";
import { countAgyImages, shouldRotateAgy } from "./botgroup/botgroup-session-turn-limit.js";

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
  assert.equal(shouldRotateAgy("antigravity", { images: 3, turns: 2 }, {}), false);
  assert.ok(shouldRotateAgy("antigravity", { images: 4, turns: 1 }, {}));
  assert.ok(shouldRotateAgy("antigravity", { images: 3, turns: 3 }, {}));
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
