import { checkFileCache } from "./test-support/file-cache-test-helper.test.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { handleBotGroupFileRoute } from "./botgroup/botgroup-route.js";
import { BotGroupService } from "./botgroup/botgroup-service.js";
import { BotGroupStore } from "./botgroup/botgroup-store.js";
import { TaskBotService, type TaskBotSessionManager } from "./taskbot-service.js";
import { TaskBotStore } from "./taskbot-store.js";

function createNoSessionManager(): TaskBotSessionManager {
  return {
    async startSession() {
      throw new Error("should not start session");
    },
    getSessionById: () => undefined,
    async waitForSessionTerminal() {
      throw new Error("should not wait session");
    },
    async interruptSession() {
      return undefined;
    },
    async continueSession() {
      throw new Error("should not continue session");
    },
    async getSessionEvents() {
      return [];
    },
    onSessionEvent: () => () => {},
  };
}

async function createTestHarness(t: test.TestContext): Promise<{
  baseUrl: string;
  service: BotGroupService;
  taskBotStore: TaskBotStore;
  store: BotGroupStore;
  allowedRoot: string;
  outsideRoot: string;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-botgroup-files-"));
  const allowedRoot = path.join(root, "allowed-repos");
  const outsideRoot = path.join(root, "outside");
  await fs.mkdir(allowedRoot, { recursive: true });
  await fs.mkdir(outsideRoot, { recursive: true });

  const taskBotStore = new TaskBotStore(root);
  await taskBotStore.ensureRoot();
  await taskBotStore.createBot({
    id: "ppt-expert",
    name: "PPT 专家",
    provider: "codex",
    model: "gpt-5.4",
    permissionMode: "auto",
  });
  const store = new BotGroupStore(root);
  await store.ensureRoot();
  const service = new BotGroupService({
    store,
    taskBotStore,
    sessions: createNoSessionManager(),
    providers: {
      listProviders: () => [],
      getProvider: () => undefined,
      resolveRuntime: () => ({ provider: "codex", model: "gpt-5.4" }),
    } as never,
    validateWorkspacePath: () => {},
  });

  // 预建一个无代码仓咨询群 + 一个绑定代码仓研发群
  await store.createGroup({
    id: "consulting-group",
    name: "战略咨询群",
    members: [{ botId: "ppt-expert", role: "lead" }],
  });
  const repoDir = path.join(allowedRoot, "demo-repo");
  await fs.mkdir(path.join(repoDir, "docs"), { recursive: true });
  await store.createGroup({
    id: "repo-group",
    name: "研发群",
    workspacePath: repoDir,
    members: [{ botId: "ppt-expert", role: "lead" }],
  });

  const server = http.createServer(async (req, res) => {
    const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const authorized = req.headers.authorization === "Bearer test-token";
    const handled = await handleBotGroupFileRoute({
      method: req.method ?? "GET",
      pathname: requestUrl.pathname,
      searchParams: requestUrl.searchParams,
      authorized,
      req,
      res,
      service,
      allowedFilesystemRoots: [allowedRoot],
    });
    if (!handled) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "not_found" }));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");

  t.after(async () => {
    service.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  });

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    service,
    taskBotStore,
    store,
    allowedRoot,
    outsideRoot,
  };
}

test("无代码仓咨询型 BOT 群无需任何会话即可浏览、解析中文 file:// 链接并流式下载与查看文件", async (t) => {
  const { baseUrl, store } = await createTestHarness(t);
  const wsDir = await store.ensureGroupWorkspace("consulting-group");
  const attDir = store.attachmentsDir("consulting-group");
  await fs.mkdir(path.join(wsDir, "charts"), { recursive: true });
  await fs.mkdir(attDir, { recursive: true });

  const pptxName = "沙特跨境选品立项与战略评估报告.pptx";
  const pptxBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x01, 0x02, 0x03]);
  const pptxPath = path.join(wsDir, pptxName);
  await fs.writeFile(pptxPath, pptxBytes);
  await fs.writeFile(path.join(wsDir, "summary.md"), "# 选品结论\n\n优先推进 T1。\n", "utf8");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  await fs.writeFile(path.join(wsDir, "charts", "funnel.png"), pngBytes);

  const storedAttName = "att_87e17b9bc66b4524ae2a41c12d391dfb-Noon 37款产品报告.pdf";
  const pdfBytes = Buffer.from("%PDF-1.7\nhello-pdf\n", "utf8");
  await fs.writeFile(path.join(attDir, storedAttName), pdfBytes);
  await fs.writeFile(path.join(attDir, "att_87e17b9bc66b4524ae2a41c12d391dfb.meta.json"), "{}", "utf8");

  const auth = { Authorization: "Bearer test-token" };

  // 1. 未认证返回 401
  const unauthResp = await fetch(`${baseUrl}/botgroups/consulting-group/files`);
  assert.equal(unauthResp.status, 401);

  // 2. 列出独立交付工作区文件（无需在 allowedFilesystemRoots 内）
  const listWsResp = await fetch(`${baseUrl}/botgroups/consulting-group/files?scope=workspace`, {
    headers: auth,
  });
  assert.equal(listWsResp.status, 200);
  const listWsJson = (await listWsResp.json()) as {
    ok: boolean;
    listing: { workspaceKind: string; entries: Array<{ name: string; type: string; previewKind?: string }> };
  };
  assert.equal(listWsJson.ok, true);
  assert.equal(listWsJson.listing.workspaceKind, "managed");
  assert.equal(listWsJson.listing.entries[0]?.name, "charts");
  assert.equal(listWsJson.listing.entries[0]?.type, "directory");
  const pptxEntry = listWsJson.listing.entries.find((e) => e.name === pptxName);
  assert.equal(pptxEntry?.previewKind, "binary");

  // 3. 列出群附件并自动过滤 .meta.json + 还原展示文件名
  const listAttResp = await fetch(`${baseUrl}/botgroups/consulting-group/files?scope=attachments`, {
    headers: auth,
  });
  assert.equal(listAttResp.status, 200);
  const listAttJson = (await listAttResp.json()) as {
    listing: { entries: Array<{ name: string; displayName?: string }> };
  };
  assert.equal(listAttJson.listing.entries.length, 1);
  assert.equal(listAttJson.listing.entries[0]?.displayName, "Noon 37款产品报告.pdf");

  // 4. 解析中文百分号编码的 file:// 链接（与 Bot 群聊消息格式一致）
  const pptxHref = `file://${encodeURI(pptxPath)}`;
  const resolveResp = await fetch(
    `${baseUrl}/botgroups/consulting-group/files/resolve?href=${encodeURIComponent(pptxHref)}`,
    { headers: auth },
  );
  assert.equal(resolveResp.status, 200);
  const resolveJson = (await resolveResp.json()) as {
    file: Record<string, unknown>;
  };
  assert.equal(resolveJson.file.scope, "workspace");
  assert.equal(resolveJson.file.relativePath, pptxName);
  assert.equal(resolveJson.file.previewKind, "binary");
  assert.equal("absolutePath" in resolveJson.file, false);

  // 5. 解析群附件里的含空格与中文 file:// 链接
  const attHref = `file://${path.join(attDir, storedAttName).replaceAll(" ", "%20")}`;
  const resolveAttResp = await fetch(
    `${baseUrl}/botgroups/consulting-group/files/resolve?href=${encodeURIComponent(attHref)}`,
    { headers: auth },
  );
  assert.equal(resolveAttResp.status, 200);
  const resolveAttJson = (await resolveAttResp.json()) as {
    file: { scope: string; displayName: string; relativePath: string };
  };
  assert.equal(resolveAttJson.file.scope, "attachments");
  assert.equal(resolveAttJson.file.displayName, "Noon 37款产品报告.pdf");
  assert.equal(resolveAttJson.file.relativePath, storedAttName);

  // 6. 文本预览返回 UTF-8 正文，二进制 PPTX 返回 415
  const textResp = await fetch(
    `${baseUrl}/botgroups/consulting-group/files/content?scope=workspace&path=${encodeURIComponent("summary.md")}`,
    { headers: auth },
  );
  assert.equal(textResp.status, 200);
  assert.match(await textResp.text(), /优先推进 T1/);
  await checkFileCache(`${baseUrl}/botgroups/consulting-group/files`, "summary.md", path.join(wsDir, "summary.md"), auth);

  const binaryTextResp = await fetch(
    `${baseUrl}/botgroups/consulting-group/files/content?scope=workspace&path=${encodeURIComponent(pptxName)}`,
    { headers: auth },
  );
  assert.equal(binaryTextResp.status, 415);

  // 7. 流式下载 PPTX 支持完整与 Range 206，图片 inline=1 返回 image/png
  const dlResp = await fetch(
    `${baseUrl}/botgroups/consulting-group/files/download?scope=workspace&path=${encodeURIComponent(pptxName)}`,
    { headers: auth },
  );
  assert.equal(dlResp.status, 200);
  assert.match(dlResp.headers.get("content-disposition") ?? "", /filename\*=UTF-8''/);
  assert.deepEqual(Buffer.from(await dlResp.arrayBuffer()), pptxBytes);

  const rangeResp = await fetch(
    `${baseUrl}/botgroups/consulting-group/files/download?scope=workspace&path=${encodeURIComponent(pptxName)}`,
    { headers: { ...auth, Range: "bytes=0-3" } },
  );
  assert.equal(rangeResp.status, 206);
  assert.deepEqual(Buffer.from(await rangeResp.arrayBuffer()), pptxBytes.subarray(0, 4));

  const imgResp = await fetch(
    `${baseUrl}/botgroups/consulting-group/files/download?scope=workspace&path=${encodeURIComponent("charts/funnel.png")}&inline=1`,
    { headers: auth },
  );
  assert.equal(imgResp.status, 200);
  assert.equal(imgResp.headers.get("content-type"), "image/png");
  assert.match(imgResp.headers.get("content-disposition") ?? "", /^inline;/);
  assert.deepEqual(Buffer.from(await imgResp.arrayBuffer()), pngBytes);
});

test("绑定代码仓的 BOT 群拦截越界路径与符号链接逃逸，并支持带行号的相对链接解析", async (t) => {
  const { baseUrl, allowedRoot, outsideRoot } = await createTestHarness(t);
  const repoDir = path.join(allowedRoot, "demo-repo");
  const secretFile = path.join(outsideRoot, "secret.txt");
  await fs.writeFile(secretFile, "top-secret", "utf8");
  await fs.writeFile(path.join(repoDir, "docs", "spec.md"), "line1\nline2\n", "utf8");
  await fs.symlink(secretFile, path.join(repoDir, "leak.txt"));

  const auth = { Authorization: "Bearer test-token" };

  // 带行号的相对路径正常解析
  const okResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent("docs/spec.md#L2")}`,
    { headers: auth },
  );
  assert.equal(okResp.status, 200);
  const okJson = (await okResp.json()) as { file: { relativePath: string; line?: number } };
  assert.equal(okJson.file.relativePath, "docs/spec.md");
  assert.equal(okJson.file.line, 2);

  // 路径穿越被拒（403）
  const escapeResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/download?scope=workspace&path=${encodeURIComponent("../../outside/secret.txt")}`,
    { headers: auth },
  );
  assert.equal(escapeResp.status, 403);

  // 群外绝对 file:// 链接被拒（403）
  const outsideResolveResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent(`file://${secretFile}`)}`,
    { headers: auth },
  );
  assert.equal(outsideResolveResp.status, 403);

  // 符号链接被拒（403）
  const symlinkResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/content?scope=workspace&path=leak.txt`,
    { headers: auth },
  );
  assert.equal(symlinkResp.status, 403);
});

test("绑定代码仓的 BOT 群通过 scope=deliverables 浏览、解析并预览独立交付目录中的交互稿", async (t) => {
  const { baseUrl, store } = await createTestHarness(t);
  const deliverablesDir = await store.ensureGroupWorkspace("repo-group");
  const protoPath = path.join(deliverablesDir, "ux-prototype.html");
  await fs.writeFile(protoPath, "<h1>交互原型 v1</h1>", "utf8");

  const auth = { Authorization: "Bearer test-token" };

  // 1. 列出 deliverables 作用域内容
  const listResp = await fetch(`${baseUrl}/botgroups/repo-group/files?scope=deliverables`, {
    headers: auth,
  });
  assert.equal(listResp.status, 200);
  const listJson = (await listResp.json()) as {
    listing: { scope: string; workspaceKind: string; entries: Array<{ name: string }> };
  };
  assert.equal(listJson.listing.scope, "deliverables");
  assert.equal(listJson.listing.workspaceKind, "managed");
  assert.equal(listJson.listing.entries.some((e) => e.name === "ux-prototype.html"), true);

  // 2. 通过绝对 file:// 路径和 deliverables/ 相对路径都能解析到 scope="deliverables"
  const resolveAbsResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent(`file://${protoPath}`)}`,
    { headers: auth },
  );
  assert.equal(resolveAbsResp.status, 200);
  const resolveAbsJson = (await resolveAbsResp.json()) as {
    file: { scope: string; relativePath: string };
  };
  assert.equal(resolveAbsJson.file.scope, "deliverables");
  assert.equal(resolveAbsJson.file.relativePath, "ux-prototype.html");

  const resolveRelResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent("deliverables/ux-prototype.html")}`,
    { headers: auth },
  );
  assert.equal(resolveRelResp.status, 200);
  assert.equal(
    ((await resolveRelResp.json()) as { file: { scope: string } }).file.scope,
    "deliverables",
  );

  // 3. 读取交互稿正文
  const contentResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/content?scope=deliverables&path=ux-prototype.html`,
    { headers: auth },
  );
  assert.equal(contentResp.status, 200);
  assert.match(await contentResp.text(), /交互原型 v1/);

  // 4. 交付物可变图片走 private, no-cache + ETag/304 校验，文件覆盖后 ETag 必须变化
  const diagramPath = path.join(deliverablesDir, "architecture.png");
  const imgV1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
  const imgV2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03, 0x04]);
  await fs.writeFile(diagramPath, imgV1);

  const imgUrl = `${baseUrl}/botgroups/repo-group/files/download?scope=deliverables&path=architecture.png&inline=1`;
  const firstImgResp = await fetch(imgUrl, { headers: auth });
  assert.equal(firstImgResp.status, 200);
  assert.equal(firstImgResp.headers.get("cache-control"), "private, no-cache");
  const etag1 = firstImgResp.headers.get("etag");
  assert.ok(etag1);
  assert.deepEqual(Buffer.from(await firstImgResp.arrayBuffer()), imgV1);

  const cached304Resp = await fetch(imgUrl, {
    headers: { ...auth, "If-None-Match": etag1 },
  });
  assert.equal(cached304Resp.status, 304);
  assert.equal(cached304Resp.headers.get("etag"), etag1);
  assert.equal(cached304Resp.headers.get("cache-control"), "private, no-cache");
  assert.equal((await cached304Resp.arrayBuffer()).byteLength, 0);

  await fs.writeFile(diagramPath, imgV2);
  const updatedResp = await fetch(imgUrl, {
    headers: { ...auth, "If-None-Match": etag1 },
  });
  assert.equal(updatedResp.status, 200);
  const etag2 = updatedResp.headers.get("etag");
  assert.ok(etag2 && etag2 !== etag1);
  assert.deepEqual(Buffer.from(await updatedResp.arrayBuffer()), imgV2);
});

test("BOT 群 deliverables 下 .html/.htm 识别为 text 预览，兼容 workspace/ 前缀并严格拦截路径与软链逃逸", async (t) => {
  const { baseUrl, store, outsideRoot } = await createTestHarness(t);
  const deliverablesDir = await store.ensureGroupWorkspace("repo-group");
  await fs.mkdir(path.join(deliverablesDir, "sub"), { recursive: true });

  const htmlPath = path.join(deliverablesDir, "design-review.html");
  const htmPath = path.join(deliverablesDir, "sub", "mobile-flow.htm");
  const htmlBody = "<!doctype html><html><body><h1>交互稿 · 中文</h1></body></html>";
  const htmBody = "<html><body><p>第1行</p>\n<p>第2行</p></body></html>";
  await fs.writeFile(htmlPath, htmlBody, "utf8");
  await fs.writeFile(htmPath, htmBody, "utf8");

  const outsideHtml = path.join(outsideRoot, "leak.html");
  await fs.writeFile(outsideHtml, "<h1>outside</h1>", "utf8");
  await fs.symlink(outsideHtml, path.join(deliverablesDir, "symlink-leak.html"));

  const auth = { Authorization: "Bearer test-token" };

  // 1. workspace/ 前缀相对路径（含子目录与行号）解析到 deliverables 且 previewKind === "text"
  const wsPrefixHtmlResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent("workspace/design-review.html")}`,
    { headers: auth },
  );
  assert.equal(wsPrefixHtmlResp.status, 200);
  const wsPrefixHtmlJson = (await wsPrefixHtmlResp.json()) as {
    file: { scope: string; relativePath: string; previewKind: string };
  };
  assert.equal(wsPrefixHtmlJson.file.scope, "deliverables");
  assert.equal(wsPrefixHtmlJson.file.relativePath, "design-review.html");
  assert.equal(wsPrefixHtmlJson.file.previewKind, "text");

  const wsPrefixHtmResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent("workspace/sub/mobile-flow.htm#L2")}`,
    { headers: auth },
  );
  assert.equal(wsPrefixHtmResp.status, 200);
  const wsPrefixHtmJson = (await wsPrefixHtmResp.json()) as {
    file: { scope: string; relativePath: string; previewKind: string; line?: number };
  };
  assert.equal(wsPrefixHtmJson.file.scope, "deliverables");
  assert.equal(wsPrefixHtmJson.file.relativePath, "sub/mobile-flow.htm");
  assert.equal(wsPrefixHtmJson.file.previewKind, "text");
  assert.equal(wsPrefixHtmJson.file.line, 2);

  // 2. 绝对路径与 file:// 链接解析 .htm/.html 且 content 接口返回 UTF-8
  const absHtmResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent(htmPath)}`,
    { headers: auth },
  );
  assert.equal(absHtmResp.status, 200);
  assert.equal(
    ((await absHtmResp.json()) as { file: { previewKind: string } }).file.previewKind,
    "text",
  );

  const fileUrlHtmlResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent(`file://${htmlPath}`)}`,
    { headers: auth },
  );
  assert.equal(fileUrlHtmlResp.status, 200);
  assert.equal(
    ((await fileUrlHtmlResp.json()) as { file: { scope: string; previewKind: string } }).file.scope,
    "deliverables",
  );

  for (const [relPath, expected] of [
    ["design-review.html", htmlBody],
    ["sub/mobile-flow.htm", htmBody],
  ] as const) {
    const contentResp = await fetch(
      `${baseUrl}/botgroups/repo-group/files/content?scope=deliverables&path=${encodeURIComponent(relPath)}`,
      { headers: auth },
    );
    assert.equal(contentResp.status, 200);
    assert.equal(contentResp.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(await contentResp.text(), expected);
  }

  // 3. 路径逃逸与软链逃逸全部被拦截
  for (const invalidRelativeHref of [
    "workspace/../../outside/leak.html",
    "deliverables/../../outside/leak.html",
  ]) {
    const invalidResp = await fetch(
      `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent(invalidRelativeHref)}`,
      { headers: auth },
    );
    assert.equal(invalidResp.status, 403, `预期越界相对链接被拒绝: ${invalidRelativeHref}`);
  }

  for (const escapeHref of [
    `file://${outsideHtml}`,
    outsideHtml,
    "workspace/symlink-leak.html",
  ]) {
    const escapeResp = await fetch(
      `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent(escapeHref)}`,
      { headers: auth },
    );
    assert.equal(escapeResp.status, 403, `预期逃逸链接被拒绝: ${escapeHref}`);
  }

  const contentEscapeResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/content?scope=deliverables&path=${encodeURIComponent("../../outside/leak.html")}`,
    { headers: auth },
  );
  assert.equal(contentEscapeResp.status, 403);
});

test("BOT 群精准放行 .rcodex/generated-images/*.png|*.gif 预览与下载，同时继续 403 拦截 .rcodex/config.json", async (t) => {
  const { baseUrl, allowedRoot } = await createTestHarness(t);
  const repoDir = path.join(allowedRoot, "demo-repo");
  const genDir = path.join(repoDir, ".rcodex", "generated-images", "session-1");
  await fs.mkdir(genDir, { recursive: true });
  const pngBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
    "base64",
  );
  const gifBytes = Buffer.from(
    "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    "base64",
  );
  await fs.writeFile(path.join(genDir, "result.png"), pngBytes);
  await fs.writeFile(path.join(genDir, "anim.gif"), gifBytes);
  await fs.writeFile(path.join(repoDir, ".rcodex", "config.json"), '{"secret":"demo"}', "utf8");

  const auth = { Authorization: "Bearer test-token" };

  // 1. .rcodex/generated-images 下的 PNG 与 GIF 可通过 /files/resolve 与 /files/download?inline=1 正常访问
  for (const [relPath, expectedMime, expectedBytes] of [
    [".rcodex/generated-images/session-1/result.png", "image/png", pngBytes],
    [".rcodex/generated-images/session-1/anim.gif", "image/gif", gifBytes],
  ] as const) {
    const resolveResp = await fetch(
      `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent(relPath)}`,
      { headers: auth },
    );
    assert.equal(resolveResp.status, 200, `resolve 应放行: ${relPath}`);
    const resolveJson = (await resolveResp.json()) as { file: { entryType: string; relativePath: string } };
    assert.equal(resolveJson.file.entryType, "file");
    assert.equal(resolveJson.file.relativePath, relPath);

    const downloadResp = await fetch(
      `${baseUrl}/botgroups/repo-group/files/download?scope=workspace&path=${encodeURIComponent(relPath)}&inline=1`,
      { headers: auth },
    );
    assert.equal(downloadResp.status, 200, `inline download 应放行: ${relPath}`);
    assert.equal(downloadResp.headers.get("content-type"), expectedMime);
    assert.deepEqual(Buffer.from(await downloadResp.arrayBuffer()), expectedBytes);
  }

  // 2. .rcodex/generated-images/session-1/result.png 缩略图变体接口正常返回 200
  const thumbResp = await fetch(
    `${baseUrl}/botgroups/repo-group/files/download?scope=workspace&path=${encodeURIComponent(".rcodex/generated-images/session-1/result.png")}&inline=1&variant=thumb&w=240`,
    { headers: auth },
  );
  assert.equal(thumbResp.status, 200);

  // 3. .rcodex/config.json 与 .rcodex/generated-images 目录仍被严格 403 拦截
  for (const blockedPath of [".rcodex/config.json", ".rcodex/generated-images"]) {
    const blockedResolve = await fetch(
      `${baseUrl}/botgroups/repo-group/files/resolve?href=${encodeURIComponent(blockedPath)}`,
      { headers: auth },
    );
    assert.equal(blockedResolve.status, 403, `resolve 必须 403 拦截: ${blockedPath}`);
    const blockedDownload = await fetch(
      `${baseUrl}/botgroups/repo-group/files/download?scope=workspace&path=${encodeURIComponent(blockedPath)}`,
      { headers: auth },
    );
    assert.equal(blockedDownload.status, 403, `download 必须 403 拦截: ${blockedPath}`);
  }
});

test("A5–A7 转发后群副本独立，按消息序号打开，超限整批回滚", async (t) => {
  const { baseUrl, service, store, taskBotStore } = await createTestHarness(t);
  const groupId = "consulting-group";
  const botId = "ppt-expert";
  const bot = new TaskBotService({ store: taskBotStore, sessions: createNoSessionManager() });
  const outputs = await taskBotStore.checkedOutputsDir(await taskBotStore.requireBot(botId), true);
  const names = ["page.html", "report.md"];
  for (const name of names) await fs.writeFile(path.join(outputs, name), "copy-" + name);
  let seq = 0;
  bot.attachGroupDispatchContext({
    listAvailableGroups: async () => [
      {
        groupId,
        name: "设计群",
        memberHandles: ["ppt"],
        members: [{ handle: "ppt", name: "PPT" }],
        busyCount: 0,
      },
    ],
    dispatchToGroup: async (input) => {
      const { attachments } = await service.ingestLocalFilesAsAttachments(groupId, input.sourceFiles!);
      const userMessage = await store.appendMessage(groupId, {
        senderType: "user",
        senderName: "测试",
        kind: "chat",
        content: input.content,
        attachments,
      });
      seq = userMessage.seq;
      return { groupId, groupName: "设计群", userMessage, routedBotIds: [], steeredBotIds: [] };
    },
  });
  const send = (files: string[]) =>
    bot.dispatchChatToGroup(botId, {
      groupId,
      content: "转发",
      autoCallback: false,
      attachments: files.map((name) => ({ source: "home", path: "outputs/" + name })),
    });
  const dir = store.attachmentsDir(groupId);
  await fs.writeFile(path.join(outputs, "large.md"), "");
  await fs.truncate(path.join(outputs, "large.md"), 50 * 1024 * 1024 + 1);
  await assert.rejects(send(["page.html", "large.md"]), { statusCode: 413 });
  assert.deepEqual(await fs.readdir(dir), []);
  await assert.rejects(send(Array.from({ length: 100 }, (_, i) => i + ".md")), { statusCode: 413 });
  await fs.symlink(path.join(outputs, "page.html"), path.join(outputs, "link.html"));
  for (const blocked of ["link.html", "../private.md", ".gemini/key", "secrets.json"]) {
    await assert.rejects(send([blocked]), { statusCode: 403 });
  }
  await send(names);
  const headers = { Authorization: "Bearer test-token" };
  const url = baseUrl + "/botgroups/" + groupId + "/files/";
  for (const name of names) {
    await fs.unlink(path.join(outputs, name));
    await fs.writeFile(path.join(await store.ensureGroupWorkspace(groupId), name), "other");
    const response = await fetch(url + "resolve?href=./" + name + "&messageSeq=" + seq, { headers });
    assert.equal(response.status, 200);
    const { file } = (await response.json()) as { file: { scope: string; relativePath: string } };
    assert.equal(file.scope, "attachments");
    const foreign = await fetch(
      baseUrl +
        "/botgroups/repo-group/files/download?scope=attachments&path=" +
        encodeURIComponent(file.relativePath),
      { headers },
    );
    assert.notEqual(foreign.status, 200);
    const abs = path.join(dir, file.relativePath);
    const escape = await fetch(
      baseUrl + "/botgroups/repo-group/files/resolve?href=" + encodeURIComponent(abs),
      { headers },
    );
    assert.equal(escape.status, 403);
    for (const action of ["content", "download"]) {
      const read = await fetch(
        url + action + "?scope=attachments&path=" + encodeURIComponent(file.relativePath),
        { headers },
      );
      assert.equal(read.status, 200);
      assert.equal(await read.text(), "copy-" + name);
    }
  }
});

test("A7 群附件目标目录为软链时禁止投放", async (t) => {
  const { store, service, outsideRoot } = await createTestHarness(t);
  const groupId = "consulting-group";
  const src = path.join(await store.ensureGroupWorkspace(groupId), "report.md");
  await fs.writeFile(src, "ok");
  const dir = store.attachmentsDir(groupId);
  if (await fs.stat(dir).catch(() => undefined)) await fs.rmdir(dir);
  await fs.symlink(outsideRoot, dir, "dir");
  await assert.rejects(
    service.ingestLocalFilesAsAttachments(groupId, [{ absolutePath: src, originalName: "report.md" }]),
    { statusCode: 403 },
  );
  assert.deepEqual(await fs.readdir(outsideRoot), []);
});
