import { checkFileCache } from "./test-support/file-cache-test-helper.test.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { RemoteSession } from "./session.js";
import { artifactHomeResolver, ARTIFACT_REGISTRY, registerSessionArtifacts } from "./taskbot-session-artifacts.js";
import { handleTaskBotFileRoute, resolveTaskBotFileForDispatch } from "./taskbot-files.js";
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

async function createHarness(t: test.TestContext): Promise<{
  service: TaskBotService;
  sessions: Map<string, RemoteSession>;
  baseUrl: string;
  store: TaskBotStore;
  allowedRoot: string;
  outsideRoot: string;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-files-"));
  const allowedRoot = path.join(root, "repos");
  const outsideRoot = path.join(root, "outside");
  await fs.mkdir(allowedRoot, { recursive: true });
  await fs.mkdir(outsideRoot, { recursive: true });

  const store = new TaskBotStore(root);
  await store.ensureRoot();
  await store.createBot({
    id: "solo-analyst",
    name: "数据分析专家",
    provider: "codex",
  });
  const repoDir = path.join(allowedRoot, "app-repo");
  await fs.mkdir(path.join(repoDir, "reports"), { recursive: true });
  await store.createBot({
    id: "repo-dev",
    name: "全栈开发专家",
    provider: "codex",
    workspacePath: repoDir,
  });

  const sessions = new Map<string, RemoteSession>();
  const resolveAntigravityHomeDir = artifactHomeResolver({ dataDir: root, antigravityHomePath: outsideRoot });
  const service = new TaskBotService({
    store,
    sessions: { ...createNoSessionManager(), getSessionById: id => sessions.get(id) },
  });

  const server = http.createServer(async (req, res) => {
    const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const authorized = req.headers.authorization === "Bearer bot-token";
    const handled = await handleTaskBotFileRoute({
      method: req.method ?? "GET",
      pathname: requestUrl.pathname,
      searchParams: requestUrl.searchParams,
      authorized,
      req,
      res,
      service,
      resolveAntigravityHomeDir,
      allowedFilesystemRoots: [allowedRoot],
    });
    if (!handled) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "not_found" }));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert(addr && typeof addr === "object");

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  });

  return {
    service, sessions,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    store,
    allowedRoot,
    outsideRoot,
  };
}

test("无绑定仓库的单个小助手无需会话即可浏览交付物、解析中文 file:// 并流式下载，且严格拦截 secrets.json", async (t) => {
  const { baseUrl, store } = await createHarness(t);
  const botDir = store.botDir("solo-analyst");
  const xlsxName = "销售漏斗测算表.xlsx";
  const xlsxBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xaa, 0xbb, 0xcc, 0xdd]);
  await fs.writeFile(path.join(botDir, xlsxName), xlsxBytes);
  await fs.writeFile(path.join(botDir, "secrets.json"), JSON.stringify({ apiKey: "top-secret" }), "utf8");
  await fs.writeFile(path.join(botDir, "notes.md"), "# 结论\n\n转化率提升 18%。\n", "utf8");

  const auth = { Authorization: "Bearer bot-token" };

  // 1. 未认证返回 401
  assert.equal((await fetch(`${baseUrl}/taskbots/solo-analyst/workspace-files`)).status, 401);

  // 2. 目录列表隐藏 secrets.json / bot.json / tasks / chat，但保留交付物与知识库
  const listResp = await fetch(`${baseUrl}/taskbots/solo-analyst/workspace-files?scope=workspace`, {
    headers: auth,
  });
  assert.equal(listResp.status, 200);
  const listJson = (await listResp.json()) as {
    listing: { entries: Array<{ name: string; previewKind?: string }> };
  };
  const names = listJson.listing.entries.map((e) => e.name);
  assert.equal(names.includes("secrets.json"), false);
  assert.equal(names.includes("bot.json"), false);
  assert.equal(names.includes(xlsxName), true);
  assert.equal(names.includes("notes.md"), true);

  // 3. 直接访问/解析/下载 secrets.json 一律返回 403
  assert.equal(
    (await fetch(`${baseUrl}/taskbots/solo-analyst/workspace-files/content?path=secrets.json`, { headers: auth })).status,
    403,
  );
  assert.equal(
    (await fetch(`${baseUrl}/taskbots/solo-analyst/workspace-files/download?path=secrets.json`, { headers: auth })).status,
    403,
  );
  assert.equal(
    (await fetch(
      `${baseUrl}/taskbots/solo-analyst/workspace-files/resolve?href=${encodeURIComponent(`file://${path.join(botDir, "secrets.json")}`)}`,
      { headers: auth },
    )).status,
    403,
  );

  // 4. 中文 file:// 链接解析 + 流式下载（含 Range 206）+ 文本预览
  const resolveResp = await fetch(
    `${baseUrl}/taskbots/solo-analyst/workspace-files/resolve?href=${encodeURIComponent(`file://${encodeURI(path.join(botDir, xlsxName))}`)}`,
    { headers: auth },
  );
  assert.equal(resolveResp.status, 200);
  const resolved = (await resolveResp.json()) as { file: { relativePath: string; previewKind: string } };
  assert.equal(resolved.file.relativePath, xlsxName);
  assert.equal(resolved.file.previewKind, "binary");

  const dlResp = await fetch(
    `${baseUrl}/taskbots/solo-analyst/workspace-files/download?scope=workspace&path=${encodeURIComponent(xlsxName)}`,
    { headers: auth },
  );
  assert.equal(dlResp.status, 200);
  assert.deepEqual(Buffer.from(await dlResp.arrayBuffer()), xlsxBytes);

  const rangeResp = await fetch(
    `${baseUrl}/taskbots/solo-analyst/workspace-files/download?scope=workspace&path=${encodeURIComponent(xlsxName)}`,
    { headers: { ...auth, Range: "bytes=0-3" } },
  );
  assert.equal(rangeResp.status, 206);
  assert.deepEqual(Buffer.from(await rangeResp.arrayBuffer()), xlsxBytes.subarray(0, 4));

  const mdResp = await fetch(
    `${baseUrl}/taskbots/solo-analyst/workspace-files/content?scope=workspace&path=notes.md`,
    { headers: auth },
  );
  assert.equal(mdResp.status, 200);
  assert.match(await mdResp.text(), /转化率提升 18%/);
  await checkFileCache(`${baseUrl}/taskbots/solo-analyst/workspace-files`, "notes.md", path.join(botDir, "notes.md"), auth);
});

test("绑定仓库的单个小助手支持 workspace 与 home 双作用域解析，并阻断越界与符号链接", async (t) => {
  const { baseUrl, store, allowedRoot, outsideRoot } = await createHarness(t);
  const repoDir = path.join(allowedRoot, "app-repo");
  const botHomeDir = store.botDir("repo-dev");
  const outsideFile = path.join(outsideRoot, "leak.txt");
  await fs.writeFile(outsideFile, "secret", "utf8");
  await fs.writeFile(path.join(repoDir, "reports", "audit.md"), "ok\nline2\n", "utf8");
  await fs.writeFile(path.join(botHomeDir, "knowledge", "playbook.md"), "# Playbook\n", "utf8");
  await fs.symlink(outsideFile, path.join(repoDir, "sym.txt"));

  const auth = { Authorization: "Bearer bot-token" };

  // 工作区相对链接 + 行号
  const wsResolve = await fetch(
    `${baseUrl}/taskbots/repo-dev/workspace-files/resolve?href=${encodeURIComponent("reports/audit.md#L2")}`,
    { headers: auth },
  );
  assert.equal(wsResolve.status, 200);
  const wsJson = (await wsResolve.json()) as { file: { scope: string; relativePath: string; line?: number } };
  assert.equal(wsJson.file.scope, "workspace");
  assert.equal(wsJson.file.relativePath, "reports/audit.md");
  assert.equal(wsJson.file.line, 2);

  // 小助手专属目录 file:// 链接自动命中 home 作用域
  const homeResolve = await fetch(
    `${baseUrl}/taskbots/repo-dev/workspace-files/resolve?href=${encodeURIComponent(`file://${path.join(botHomeDir, "knowledge", "playbook.md")}`)}`,
    { headers: auth },
  );
  assert.equal(homeResolve.status, 200);
  const homeJson = (await homeResolve.json()) as { file: { scope: string; relativePath: string } };
  assert.equal(homeJson.file.scope, "home");
  assert.equal(homeJson.file.relativePath, "knowledge/playbook.md");

  // 越界路径与符号链接均返回 403
  assert.equal(
    (await fetch(
      `${baseUrl}/taskbots/repo-dev/workspace-files/download?path=${encodeURIComponent("../../outside/leak.txt")}`,
      { headers: auth },
    )).status,
    403,
  );
  assert.equal(
    (await fetch(`${baseUrl}/taskbots/repo-dev/workspace-files/content?path=sym.txt`, { headers: auth })).status,
    403,
  );

  // 小助手工作区可变图片支持 private, no-cache + ETag/304 校验与覆盖失效
  const imgPath = path.join(repoDir, "reports", "chart.png");
  const imgV1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x10]);
  const imgV2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x10, 0x20, 0x30]);
  await fs.writeFile(imgPath, imgV1);
  const imgUrl = `${baseUrl}/taskbots/repo-dev/workspace-files/download?scope=workspace&path=${encodeURIComponent("reports/chart.png")}&inline=1`;

  const r1 = await fetch(imgUrl, { headers: auth });
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get("cache-control"), "private, no-cache");
  const etag1 = r1.headers.get("etag");
  assert.ok(etag1);
  assert.deepEqual(Buffer.from(await r1.arrayBuffer()), imgV1);

  const r304 = await fetch(imgUrl, { headers: { ...auth, "If-None-Match": etag1 } });
  assert.equal(r304.status, 304);
  assert.equal(r304.headers.get("etag"), etag1);
  assert.equal((await r304.arrayBuffer()).byteLength, 0);

  await fs.writeFile(imgPath, imgV2);
  const r2 = await fetch(imgUrl, { headers: { ...auth, "If-None-Match": etag1 } });
  assert.equal(r2.status, 200);
  const etag2 = r2.headers.get("etag");
  assert.ok(etag2 && etag2 !== etag1);
  assert.deepEqual(Buffer.from(await r2.arrayBuffer()), imgV2);
});

test("outputs 默认交付目录在无绑定与绑定仓库（含上级目录场景）下均支持解析、预览与下载", async (t) => {
  const { baseUrl, store, allowedRoot } = await createHarness(t);
  const auth = { Authorization: "Bearer bot-token" };

  // 1. 无绑定仓库的小助手写入 ${botHomeDir}/outputs/
  const soloHome = store.botDir("solo-analyst");
  // 模拟升级前未保存 managedOutputs 的历史配置。
  const legacy = await store.requireBot("solo-analyst");
  delete legacy.managedOutputs;
  await fs.writeFile(path.join(soloHome, "bot.json"), JSON.stringify(legacy));
  await fs.mkdir(path.join(soloHome, "outputs"), { recursive: true });
  const soloPdf = Buffer.from("%PDF-1.4\nsolo-report", "utf8");
  const soloMd = "# 调研报告\n\n结论正常。\n";
  await fs.writeFile(path.join(soloHome, "outputs", "市场调研.pdf"), soloPdf);
  await fs.writeFile(path.join(soloHome, "outputs", "summary.md"), soloMd, "utf8");

  const soloResolvePdf = await fetch(
    `${baseUrl}/taskbots/solo-analyst/workspace-files/resolve?href=${encodeURIComponent(`file://${encodeURI(path.join(soloHome, "outputs", "市场调研.pdf"))}`)}`,
    { headers: auth },
  );
  assert.equal(soloResolvePdf.status, 200);
  const soloPdfJson = (await soloResolvePdf.json()) as {
    file: { scope: string; relativePath: string; previewKind: string };
  };
  assert.equal(soloPdfJson.file.scope, "workspace");
  assert.equal(soloPdfJson.file.relativePath, "outputs/市场调研.pdf");
  assert.equal(soloPdfJson.file.previewKind, "binary");

  const soloDl = await fetch(
    `${baseUrl}/taskbots/solo-analyst/workspace-files/download?scope=${soloPdfJson.file.scope}&path=${encodeURIComponent(soloPdfJson.file.relativePath)}`,
    { headers: auth },
  );
  assert.equal(soloDl.status, 200);
  assert.deepEqual(Buffer.from(await soloDl.arrayBuffer()), soloPdf);

  const soloList = await fetch(`${baseUrl}/taskbots/solo-analyst/workspace-files?scope=home&path=outputs`, {
    headers: auth,
  });
  assert.equal(soloList.status, 200);
  const soloListJson = (await soloList.json()) as { listing: { entries: Array<{ name: string; previewKind?: string }> } };
  assert.deepEqual(
    soloListJson.listing.entries.map((e) => [e.name, e.previewKind]),
    [
      ["市场调研.pdf", "binary"],
      ["summary.md", "text"],
    ],
  );

  // 2. 绑定外部代码仓库的小助手写入 ${botHomeDir}/outputs/
  const boundHome = store.botDir("repo-dev");
  await fs.mkdir(path.join(boundHome, "outputs"), { recursive: true });
  await fs.writeFile(path.join(boundHome, "outputs", "architecture.md"), "# 架构方案\n", "utf8");
  const chartPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  await fs.writeFile(path.join(boundHome, "outputs", "diagram.png"), chartPng);

  const boundResolveMd = await fetch(
    `${baseUrl}/taskbots/repo-dev/workspace-files/resolve?href=${encodeURIComponent(`file://${path.join(boundHome, "outputs", "architecture.md")}`)}`,
    { headers: auth },
  );
  assert.equal(boundResolveMd.status, 200);
  const boundMdJson = (await boundResolveMd.json()) as {
    file: { scope: string; relativePath: string; previewKind: string };
  };
  assert.equal(boundMdJson.file.scope, "home");
  assert.equal(boundMdJson.file.relativePath, "outputs/architecture.md");
  assert.equal(boundMdJson.file.previewKind, "text");

  const boundContent = await fetch(
    `${baseUrl}/taskbots/repo-dev/workspace-files/content?scope=${boundMdJson.file.scope}&path=${encodeURIComponent(boundMdJson.file.relativePath)}`,
    { headers: auth },
  );
  assert.equal(boundContent.status, 200);
  assert.equal(await boundContent.text(), "# 架构方案\n");

  const boundResolveImg = await fetch(
    `${baseUrl}/taskbots/repo-dev/workspace-files/resolve?href=${encodeURIComponent("outputs/diagram.png")}`,
    { headers: auth },
  );
  assert.equal(boundResolveImg.status, 200);
  const boundImgJson = (await boundResolveImg.json()) as {
    file: { scope: string; relativePath: string; previewKind: string };
  };
  assert.equal(boundImgJson.file.scope, "home");
  assert.equal(boundImgJson.file.relativePath, "outputs/diagram.png");
  assert.equal(boundImgJson.file.previewKind, "image");

  // 3. 当绑定工作区是小助手主目录的父目录时，file://${botHomeDir}/outputs/... 仍优先命中 home 作用域且 secrets.json 仍被禁止
  const ancestorRoot = path.dirname(store.rootDir);
  await store.createBot({
    id: "ancestor-dev",
    name: "全仓开发助手",
    provider: "codex",
    workspacePath: ancestorRoot,
  });
  // 重新构造含 ancestorRoot 的受信任根目录校验
  const ancestorBotHome = store.botDir("ancestor-dev");
  await fs.mkdir(path.join(ancestorBotHome, "outputs"), { recursive: true });
  await fs.writeFile(path.join(ancestorBotHome, "outputs", "bundle.zip"), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  await fs.writeFile(path.join(ancestorBotHome, "secrets.json"), JSON.stringify({ token: "secret" }), "utf8");

  const ancestorService = new TaskBotService({ store, sessions: createNoSessionManager() });
  const { resolveTaskBotFileLink } = await import("./taskbot-files.js");
  const resolvedAncestor = await resolveTaskBotFileLink({
    service: ancestorService,
    botId: "ancestor-dev",
    href: `file://${path.join(ancestorBotHome, "outputs", "bundle.zip")}`,
    allowedFilesystemRoots: [allowedRoot, ancestorRoot],
  });
  assert.equal(resolvedAncestor.scope, "home");
  assert.equal(resolvedAncestor.relativePath, "outputs/bundle.zip");
  assert.equal(resolvedAncestor.previewKind, "binary");

  await assert.rejects(
    () =>
      resolveTaskBotFileLink({
        service: ancestorService,
        botId: "ancestor-dev",
        href: path.relative(ancestorRoot, path.join(ancestorBotHome, "secrets.json")),
        allowedFilesystemRoots: [allowedRoot, ancestorRoot],
      }),
    /安全策略禁止访问智能体凭据文件/,
  );
});

async function artifacts(t: test.TestContext) {
  const h = await createHarness(t);
  const bot = "solo-analyst";
  const root = path.join(h.outsideRoot, "brain", "convA");
  const account = path.join(path.dirname(h.outsideRoot), "antigravity-profiles/acct-2/.gemini/antigravity-cli/brain");
  const registry = path.join(h.store.botDir(bot), ARTIFACT_REGISTRY);
  const virtual = "__session_artifacts__/default/convA/";
  await fs.mkdir(root, { recursive: true });
  h.sessions.set("old", { id: "old", provider: "antigravity", providerSessionId: "convA" } as RemoteSession);
  const thread = await h.store.getOrCreatePrimaryChatThread(bot);
  await h.store.updateChatThread(bot, thread.id, current => ({ ...current, sessionId: "old" }));
  const request = (route: string, params: Record<string, string>, id = bot) =>
    fetch(h.baseUrl + "/taskbots/" + id + "/workspace-files" + route + "?" + new URLSearchParams(params),
      { headers: { Authorization: "Bearer bot-token" } });
  const resolve = (href: string, id = bot) => request("/resolve", { href }, id);
  const read = (file: string, route = "/content", id = bot) => request(route, { scope: "home", path: file }, id);
  async function registered(conv: string) {
    for (let i = 0; i < 100; i++) {
      const json = await fs.readFile(registry, "utf8").then(raw => JSON.parse(raw)).catch(() => undefined);
      if (json && json.entries.some((e: { conversationId: string }) => e.conversationId === conv)) return;
      await new Promise(done => setTimeout(done, 10));
    }
    assert.fail("会话未登记 " + conv);
  }
  return { ...h, request, resolve, read, registered, root, registry, account, virtual, bot };
}

test("历史会话 HTML 与内联图片复用 home，登记后清理会话仍可访问", async t => {
  const h = await artifacts(t);
  const html = "pelican_amperuncloud.html";
  const png = "pelican_amperuncloud.png";
  const image = Buffer.from([137, 80, 78, 71, 0, 10]);
  const content = "<html>预览</html>";
  await fs.writeFile(path.join(h.root, html), content);
  await fs.writeFile(path.join(h.root, png), image);
  const href = "file://" + path.join(h.root, html);
  const response = await h.resolve(href);
  assert.equal(response.status, 200);
  const { file } = await response.json();
  assert.equal(file.scope, "home");
  assert.equal(file.relativePath, h.virtual + html);
  assert.equal(file.absolutePath, undefined);
  await h.registered("convA");
  h.sessions.clear();
  // 使用全新服务，避免旧缓存掩盖登记本回填失败。
  const cold = new TaskBotService({ store: h.store, sessions: createNoSessionManager() });
  const dispatched = await resolveTaskBotFileForDispatch({
    service: cold, botId: h.bot, scope: "home", relativePath: file.relativePath,
    allowedFilesystemRoots: [h.allowedRoot], resolveAntigravityHomeDir: () => h.outsideRoot,
  });
  assert.equal(dispatched.absolutePath, path.join(h.root, html));
  for (const suffix of [":10", "?raw=1#L10-L20"]) {
    const located = await h.resolve(href + suffix);
    assert.equal((await located.json()).file.line, 10);
  }
  for (const route of ["/content", "/download"]) {
    const result = await h.read(file.relativePath, route);
    assert.equal(result.status, 200);
    assert.equal(await result.text(), content);
  }
  assert.equal((await h.resolve(href)).status, 200);
  t.mock.method(os, "homedir", () => h.outsideRoot);
  for (const link of [path.join(h.root, png), "~/brain/convA/" + png]) {
    const r = await h.resolve(link);
    assert.equal(r.status, 200);
    const inline = await h.request("/download", { scope: "home", path: (await r.json()).file.relativePath, inline: "1" });
    assert.equal(inline.status, 200);
    assert.match(inline.headers.get("content-disposition")!, /^inline;/);
    assert.equal(inline.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await inline.arrayBuffer()), image);
  }
});

test("巡检主动登记当前和过去的对话，限定账号槽位并拒绝非法槽位", async t => {
  const h = await artifacts(t);
  h.sessions.set("new", { id: "new", provider: "antigravity", providerSessionId: "convB",
    pastProviderSessionIds: ["past"], antigravityAccountId: "acct-2" } as RemoteSession);
  h.sessions.set("bad", { id: "bad", provider: "antigravity", providerSessionId: "invalid",
    antigravityAccountId: "../account" } as RemoteSession);
  await h.service.appendHeartbeatMessage(h.bot, { provider: "antigravity", content: "巡检", sessionId: "bad", sourceLabel: "巡检" });
  await h.service.appendHeartbeatMessage(h.bot, { provider: "antigravity", content: "巡检", sessionId: "new", sourceLabel: "巡检" });
  await h.registered("past");
  h.sessions.delete("new");
  assert.equal((await h.read("__session_artifacts__/default/invalid/file.html")).status, 403);
  for (const id of ["convB", "past"]) {
    const dir = path.join(h.account, id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "v1.2.html"), "ok");
    assert.equal((await h.resolve(path.join(dir, "v1.2.html"))).status, 200);
    assert.equal((await h.read("__session_artifacts__/default/" + id + "/v1.2.html")).status, 403);
  }
  assert.equal((await h.read("__session_artifacts__/acct-2/convA/x")).status, 403);
  assert.equal((await h.resolve(path.join(h.account, "convB/v1.2.html"), "repo-dev")).status, 403);
  assert.equal((await h.read("__session_artifacts__/acct-2/convB/v1.2.html", "/content", "repo-dev")).status, 403);
  // 即使会话号一致，也不能通过槽位目录软链读取另一个账号。
  const slot = path.resolve(h.account, "../../..");
  await fs.rename(slot, slot + "-other");
  await fs.symlink(slot + "-other", slot, "dir");
  assert.equal((await h.read("__session_artifacts__/acct-2/convB/v1.2.html")).status, 403);
});

test("拒绝其他会话、隐藏文件、目录枚举、登记本、路径穿越和各级软链", async t => {
  const h = await artifacts(t);
  const check = async (response: Response, code = "taskbot_file_path_escape") => {
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, code);
  };
  h.sessions.set("ordinary", { provider: "antigravity", providerSessionId: "convOther" } as RemoteSession);
  await fs.writeFile(path.join(h.root, "a.html"), "ok");
  await fs.writeFile(h.registry, '{"version":1,"entries":[]}');
  await check(await h.resolve(path.dirname(h.root)), "taskbot_sensitive_path_forbidden");
  await check(await h.resolve(h.root + "/../convA/a.html"));
  await check(await h.resolve("file://" + h.root + "/%2e%2e/convA/a.html"));
  for (const id of ["convOther", "random", "convB"]) {
    await check(await h.resolve(path.join(h.root, "..", id, "a.html")), "taskbot_sensitive_path_forbidden");
    await check(await h.read("__session_artifacts__/default/" + id + "/a.html"));
  }
  await check(await h.resolve(path.join(h.root, "a.html"), "repo-dev"), "taskbot_sensitive_path_forbidden");
  await check(await h.read(h.virtual + "a.html", "/download", "repo-dev"));
  for (const sub of [".system_generated/logs/transcript.jsonl", ".tempmediaStorage/a", ".user_uploaded/a", "dir/.env"]) {
    await check(await h.resolve(path.join(h.root, sub)), "taskbot_file_forbidden");
    await check(await h.read(h.virtual + sub), "taskbot_file_forbidden");
  }
  for (const sub of ["../x", "/x", "a//b", "a\0b"]) await check(await h.read(h.virtual + sub));
  for (const route of ["/content", "/download", ""]) {
    await check(await h.read(ARTIFACT_REGISTRY, route), "taskbot_file_forbidden");
  }
  await check(await h.read("__session_artifacts__", ""), "taskbot_file_forbidden");
  const list = await (await h.read("", "")).json();
  assert.ok(!list.listing.entries.some((e: { name: string }) => e.name === ARTIFACT_REGISTRY));
  await fs.symlink(h.registry, path.join(h.root, "evil.html"));
  await fs.symlink(h.outsideRoot, path.join(h.root, "sub"), "dir");
  for (const sub of ["evil.html", "sub/a.html"]) {
    await check(await h.resolve(path.join(h.root, sub)), "taskbot_file_symlink_not_allowed");
    await check(await h.read(h.virtual + sub, "/download"), "taskbot_file_symlink_not_allowed");
  }
  assert.equal((await h.resolve("a.html")).status, 404);
});

test("并发图片请求只扫描一次，失配节流后从活跃会话重新获取归属", async t => {
  const h = await artifacts(t);
  const scan = t.mock.method(h.store, "listChatThreads");
  const active = t.mock.method(h.service, "getActiveSessionAttributions", () => [] as { botId: string; sessionId: string }[]);
  const clock = Date.now();
  const now = t.mock.method(Date, "now", () => clock);
  const file = "__session_artifacts__/default/fresh/img.png";
  const responses = await Promise.all(Array.from({ length: 6 }, () => h.read(file, "/download")));
  assert.ok(responses.every(r => r.status === 403));
  assert.equal(scan.mock.callCount(), 1);
  await fs.mkdir(path.join(h.outsideRoot, "brain/fresh"));
  await fs.writeFile(path.join(h.outsideRoot, "brain/fresh/img.png"), "x");
  h.sessions.set("active", { id: "active", provider: "antigravity", providerSessionId: "fresh" } as RemoteSession);
  active.mock.mockImplementation(() => [{ botId: h.bot, sessionId: "active" }]);
  now.mock.mockImplementation(() => clock + 501);
  assert.equal((await h.read(file, "/download")).status, 200);
  assert.equal(scan.mock.callCount(), 2);
  await h.registered("fresh");
});

test("登记本损坏时保留动态归属，历史消息只信会话 ID，且拒绝 brain 和会话目录软链", async t => {
  const h = await artifacts(t);
  const thread = await h.store.getOrCreatePrimaryChatThread(h.bot);
  await h.store.updateChatThread(h.bot, thread.id, current => ({
    ...current, sessionId: undefined, messages: [{ id: "m", role: "assistant", sessionId: "old",
      content: "file://" + path.join(h.outsideRoot, "brain/untrusted/a.html"), createdAt: new Date().toISOString() }],
  }));
  await fs.writeFile(h.registry, "{");
  const warn = t.mock.method(console, "warn", () => {});
  await fs.writeFile(path.join(h.root, "a.html"), "ok");
  assert.equal((await h.read(h.virtual + "a.html")).status, 200);
  await h.registered("convA");
  assert.ok(warn.mock.callCount() > 0);
  assert.equal((await h.read("__session_artifacts__/default/untrusted/a.html")).status, 403);
  for (const dir of [h.root, path.dirname(h.root)]) {
    await fs.rename(dir, dir + "-real");
    await fs.symlink(dir + "-real", dir, "dir");
    const r = await h.read(h.virtual + "a.html");
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "taskbot_file_symlink_not_allowed");
    await fs.unlink(dir);
    await fs.rename(dir + "-real", dir);
  }
});

test("同一智能体并发登记串行落盘，单会话最多 64 条，登记本最近 200 条去重", async t => {
  const h = await artifacts(t);
  for (let i = 0; i < 4; i++) {
    const id = "run" + i;
    h.sessions.set(id, { id, provider: "antigravity", providerSessionId: id,
      pastProviderSessionIds: Array.from({ length: 80 }, (_, j) => id + "_" + j) } as RemoteSession);
    registerSessionArtifacts(h.service, h.bot, id);
  }
  await h.registered("run3");
  const rows = JSON.parse(await fs.readFile(h.registry, "utf8")).entries as { conversationId: string }[];
  assert.equal(new Set(rows.map(e => e.conversationId)).size, 200);
  assert.equal(rows.length, 200);
  assert.equal(rows[0].conversationId, "run3");
  assert.equal(rows.filter(e => e.conversationId.startsWith("run3")).length, 64);
});

test("未绑定智能体仅允许本机专属托管产物，拒绝跨助手、.gemini 和软链替换", async t => {
  const { store, baseUrl, outsideRoot } = await createHarness(t);
  const botId = "solo-analyst";
  const dir = store.outputsDir(botId);
  assert.equal(dir, path.join(path.dirname(outsideRoot), "managed-workspaces", "taskbots", botId, "outputs"));
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, "report.md");
  await fs.writeFile(file, "report");
  const get = (suffix: string, id = botId) => fetch(
    `${baseUrl}/taskbots/${id}/workspace-files/${suffix}`,
    { headers: { Authorization: "Bearer bot-token" } },
  );
  const href = "resolve?href=" + encodeURIComponent("file://" + file);
  assert.equal((await get(href)).status, 200);
  await store.createBot({ id: "other-bot", name: "其他助手" });
  assert.equal((await get(href, "other-bot")).status, 403);
  const read = (name: string) => get("download?scope=home&path=outputs/" + name);
  assert.equal(await (await read("report.md")).text(), "report");
  await fs.mkdir(path.join(dir, ".gemini"));
  await fs.writeFile(path.join(dir, ".gemini/key"), "private");
  assert.equal((await read(".gemini/key")).status, 403);
  await fs.writeFile(path.join(outsideRoot, "report.md"), "outside");
  await fs.symlink(path.join(outsideRoot, "report.md"), path.join(dir, "link"));
  assert.equal((await read("link")).status, 403);
  await fs.rename(dir, dir + "-saved");
  await fs.symlink(outsideRoot, dir, "dir");
  assert.equal((await read("report.md")).status, 403);
});

test("智能体单聊 builtinReadonlyRoots 打通 /tmp 与 AGY brain 只读解析预览下载，并严守防线", async t => {
  const { store, allowedRoot, outsideRoot } = await createHarness(t);
  const botId = "solo-analyst";
  const dataDir = path.dirname(outsideRoot);
  const tmpRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rcodex-taskbot-tmp-")));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const brainDir = path.join(dataDir, "antigravity-profiles", "acct-rb", ".gemini", "antigravity-cli", "brain");
  const convDir = path.join(brainDir, "conv-rb");
  await fs.mkdir(convDir, { recursive: true });
  const brainDoc = path.join(convDir, "notes.md");
  const brainEnv = path.join(convDir, ".env");
  const brainHtml = path.join(convDir, "report.html");
  const tmpDoc = path.join(tmpRoot, "tmp-preview.txt");
  const tmpCred = path.join(tmpRoot, "providers.json");
  const tmpLink = path.join(tmpRoot, "evil-link.txt");
  await fs.writeFile(brainDoc, "# AGY 笔记\n内容");
  await fs.writeFile(brainEnv, "TOKEN=1");
  await fs.writeFile(brainHtml, "<script>alert(1)</script>");
  await fs.writeFile(tmpDoc, "hello tmp");
  await fs.writeFile(tmpCred, "{}");
  await fs.symlink(tmpCred, tmpLink);
  const outerGemini = path.join(dataDir, "antigravity-profiles", "acct-rb", ".gemini", "antigravity-cli", "settings.json");
  await fs.writeFile(outerGemini, "{}");

  const builtinReadonlyRoots = [tmpRoot, brainDir];
  const service = new TaskBotService({ store, sessions: createNoSessionManager() });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const handled = await handleTaskBotFileRoute({
      method: req.method ?? "GET",
      pathname: url.pathname,
      searchParams: url.searchParams,
      authorized: req.headers.authorization === "Bearer bot-token",
      req,
      res,
      service,
      allowedFilesystemRoots: [allowedRoot],
      builtinReadonlyRoots,
      dataDir,
    });
    if (!handled) {
      res.statusCode = 404;
      res.end("not found");
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}/taskbots/${botId}/workspace-files`;
  const get = (suffix: string) => fetch(`${base}/${suffix}`, { headers: { Authorization: "Bearer bot-token" } });

  // 1) AGY brain 文档可直接 resolve -> content -> download（含行号）
  const rBrain = await get(`resolve?href=${encodeURIComponent("file://" + brainDoc + "#L2")}`);
  assert.equal(rBrain.status, 200);
  const { file: brainFile } = await rBrain.json() as { file: { scope: string; relativePath: string; line: number; absolutePath?: string } };
  assert.equal(brainFile.scope, "home");
  assert.equal(brainFile.line, 2);
  assert.equal(brainFile.absolutePath, undefined);
  assert.match(brainFile.relativePath, /^__builtin_readonly__\/[a-f0-9]{16}\/conv-rb\/notes\.md$/);
  const cBrain = await get(`content?scope=home&path=${encodeURIComponent(brainFile.relativePath)}`);
  assert.equal(cBrain.status, 200);
  assert.equal(await cBrain.text(), "# AGY 笔记\n内容");
  assert.equal(cBrain.headers.get("x-content-type-options"), "nosniff");

  // 2) /tmp 普通文件可直接 resolve + content
  const rTmp = await get(`resolve?href=${encodeURIComponent(tmpDoc)}`);
  assert.equal(rTmp.status, 200);
  const { file: tmpFile } = await rTmp.json() as { file: { relativePath: string } };
  const cTmp = await get(`content?scope=home&path=${encodeURIComponent(tmpFile.relativePath)}`);
  assert.equal(cTmp.status, 200);
  assert.equal(await cTmp.text(), "hello tmp");

  // 3) HTML 下载强制 sandbox CSP + nosniff + attachment
  const rHtml = await get(`resolve?href=${encodeURIComponent("file://" + brainHtml)}`);
  assert.equal(rHtml.status, 200);
  const { file: htmlFile } = await rHtml.json() as { file: { relativePath: string } };
  const dHtml = await get(`download?scope=home&path=${encodeURIComponent(htmlFile.relativePath)}&inline=1`);
  assert.equal(dHtml.status, 200);
  assert.equal(dHtml.headers.get("content-security-policy"), "sandbox");
  assert.equal(dHtml.headers.get("x-content-type-options"), "nosniff");
  assert.match(dHtml.headers.get("content-disposition") ?? "", /^attachment;/);

  // 4) 敏感文件、.gemini 外层、符号链接、目录列表与 workspace 作用域越权全部 403
  for (const blocked of [brainEnv, tmpCred, tmpLink, outerGemini]) {
    const res = await get(`resolve?href=${encodeURIComponent("file://" + blocked)}`);
    assert.equal(res.status, 403, blocked);
  }
  assert.equal((await get(`content?scope=workspace&path=${encodeURIComponent(tmpFile.relativePath)}`)).status, 403);
  assert.equal((await fetch(`${base}?scope=home&path=__builtin_readonly__`, { headers: { Authorization: "Bearer bot-token" } })).status, 403);
});

test("A1–A4 默认及托管输出、单消息唯一文件名、同名冲突和旧客户端", async (t) => {
  const { store, baseUrl } = await createHarness(t);
  const headers = { Authorization: "Bearer bot-token" };
  for (const id of ["solo-analyst", "repo-dev"]) {
    if (id === "solo-analyst") {
      const legacy = await store.requireBot(id);
      delete legacy.managedOutputs;
      await fs.writeFile(path.join(store.botDir(id), "bot.json"), JSON.stringify(legacy));
    }
    const bot = await store.requireBot(id);
    const outputs = await store.checkedOutputsDir(bot, true);
    const files = ["page.html", "plan.md", "nested/v1/deep.html", "a/spec.md", "b/spec.md"];
    for (const name of files) {
      await fs.mkdir(path.dirname(path.join(outputs, name)), { recursive: true });
      await fs.writeFile(path.join(outputs, name), name);
    }
    const messageId = "msg_604481b4-5";
    const thread = await store.getOrCreatePrimaryChatThread(id);
    const returnedAttachments = files.map((relativePath) => ({ relativePath, scope: "taskbot_output" }));
    await fs.writeFile(
      store.chatThreadFile(id, thread.id),
      JSON.stringify({ ...thread, messages: [{ id: messageId, role: "assistant", returnedAttachments }] }),
    );
    const url = baseUrl + "/taskbots/" + id + "/workspace-files/";
    const resolve = (href: string, context = "") =>
      fetch(url + "resolve?href=" + encodeURIComponent(href) + context, { headers });
    const context = "&messageId=" + messageId + "&threadId=" + thread.id;
    for (const name of files.slice(0, 2)) {
      const response = await resolve("./" + name);
      assert.equal(response.status, 200);
      const { file } = (await response.json()) as { file: { scope: string; relativePath: string } };
      assert.equal(file.relativePath, "outputs/" + name);
      assert.equal(
        (await fetch(url + "content?scope=" + file.scope + "&path=" + file.relativePath, { headers })).status,
        200,
      );
    }
    assert.equal((await resolve("./deep.html")).status, 404);
    const deep = await resolve("./deep.html#L10", context);
    assert.equal(deep.status, 200);
    assert.equal(((await deep.json()) as { file: { line: number } }).file.line, 10);
    assert.equal((await resolve("./spec.md", context)).status, 404);
    assert.equal((await resolve("./a/spec.md", context)).status, 200);
    assert.equal((await resolve("./deep.html", "&messageId=other")).status, 404);
    assert.equal((await resolve("../page.html", context)).status, 403);
  }
});
