import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { handleClaudeAccountRoute } from "./claude-account-route.js";
import {
  ClaudeAccountError,
  ClaudeAccountService,
  parseClaudeAuthStatus,
  parseClaudeLoginUrl,
  resolveClaudeAccountExecutable,
  type ClaudeAccountServiceOptions,
  type ClaudeAccountTarget,
} from "./claude-account-service.js";
import type { StoredProviderConfig } from "./provider-config.js";

// 以真实子进程模拟官方 CLI：登录态落在 CLAUDE_CONFIG_DIR，授权码从标准输入读取。
const FAKE_CLI = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path");
const file = path.join(process.env.CLAUDE_CONFIG_DIR, "fake-login");
const [, , , action] = process.argv;
fs.appendFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, "calls"), action + "\\n");
if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_BASE_URL) process.exit(9);
if (action === "status") {
  const ok = fs.existsSync(file);
  console.log(JSON.stringify(ok
    ? { loggedIn: true, authMethod: "claude.ai", email: "me@example.com", subscriptionType: "pro" }
    : { loggedIn: false, authMethod: "none" }));
  process.exitCode = ok ? 0 : 1;
} else if (action === "logout") {
  fs.rmSync(file, { force: true });
} else {
  process.stdout.write("If the browser didn't open, visit:\\nhttps://claude.ai/oauth/auth");
  setTimeout(() => process.stdout.write("orize?state=s1\\nPaste code here if prompted > "), 20);
  process.stdin.once("data", (data) => {
    const code = String(data).trim();
    if (code === "hang") return;
    if (code !== "good#s1") { console.error("Couldn't log in:\\n rejected " + code); process.exit(1); }
    fs.writeFileSync(file, "1");
    process.exit(0);
  });
}
`;

function setup(t: TestContext, options: Partial<ClaudeAccountServiceOptions> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "claude-account-"));
  const cli = path.join(home, "fake-claude.cjs");
  fs.writeFileSync(cli, FAKE_CLI, { mode: 0o755 });
  let changes = 0;
  const service = new ClaudeAccountService({
    resolveExecutable: ({ command }) => command,
    onCredentialsChanged: () => { changes += 1; },
    ...options,
  });
  t.after(() => {
    service.shutdown();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const target: ClaudeAccountTarget = {
    providerId: "cc",
    config: {
      enabled: true, command: cli, homePath: home, defaultModel: "sonnet", models: [],
      permissionMode: "default", autoApprove: false,
    },
  };
  const calls = () => fs.readFileSync(path.join(home, "calls"), "utf8").trim().split("\n");
  return { service, target, calls, changes: () => changes };
}

const hasCode = (code: string) => (error: unknown) => error instanceof ClaudeAccountError && error.code === code;
const skip = process.platform === "win32" ? "测试用假 CLI 依赖 shebang" : false;

test("登录、读取账号与退出全部由 CLI 完成", { skip }, async (t) => {
  const { service, target, changes } = setup(t);
  assert.equal((await service.getStatus(target)).loggedIn, false);

  const login = await service.startLogin(target);
  assert.equal(login.verificationUrl, "https://claude.ai/oauth/authorize?state=s1");
  assert.deepEqual(await service.startLogin(target), login, "重复点击应复用同一授权");
  assert.equal((await service.getStatus(target)).pendingLogin?.loginId, login.loginId);

  const status = await service.submitCode(target, login.loginId, "good#s1");
  assert.equal(status.loggedIn, true);
  assert.equal(status.email, "me@example.com");
  assert.equal(status.pendingLogin, undefined);
  assert.equal(changes(), 1);

  assert.equal((await service.logout(target)).loggedIn, false);
  assert.equal(changes(), 2);
});

test("授权码错误后会话作废，可重新发起", { skip }, async (t) => {
  const { service, target, changes } = setup(t);
  const login = await service.startLogin(target);
  await assert.rejects(service.submitCode(target, login.loginId, "good#s1\nextra"), hasCode("claude_login_code_invalid"));
  await assert.rejects(service.submitCode(target, login.loginId, "secret#state"), (error: unknown) => {
    assert.ok(error instanceof ClaudeAccountError);
    assert.equal(error.code, "claude_login_failed");
    assert.equal(error.message, "claude_login_failed");
    assert.doesNotMatch(JSON.stringify(error), /secret|state|rejected/);
    return true;
  });
  await assert.rejects(service.submitCode(target, login.loginId, "good#s1"), hasCode("claude_login_session_expired"));
  assert.equal(changes(), 0);
  assert.notEqual((await service.startLogin(target)).loginId, login.loginId);
});

test("提交超时与授权过期都会结束会话", { skip }, async (t) => {
  const slow = setup(t, { submitTimeoutMs: 50 });
  const login = await slow.service.startLogin(slow.target);
  await assert.rejects(slow.service.submitCode(slow.target, login.loginId, "hang"), hasCode("claude_login_timeout"));

  const { service, target } = setup(t);
  const pending = await service.startLogin(target);
  service.cancelLogin(target, "other");
  assert.ok((await service.getStatus(target)).pendingLogin);
  service.cancelLogin(target, pending.loginId);
  assert.equal((await service.getStatus(target)).pendingLogin, undefined);
});

test("其他 Provider 不能接管进行中的授权", { skip }, async (t) => {
  const { service, target } = setup(t);
  const login = await service.startLogin(target);
  const other = { ...target, providerId: "cc-2" };
  await assert.rejects(service.startLogin(other), hasCode("claude_login_in_progress"));
  await assert.rejects(service.submitCode(other, login.loginId, "good#s1"), hasCode("claude_login_session_expired"));
  assert.equal((await service.getStatus(other)).pendingLogin, undefined);
});

test("自定义地址禁止账号登录，API Key 只提示优先级", { skip }, async (t) => {
  const { service, target } = setup(t);
  const custom = { ...target, config: { ...target.config, baseUrl: "https://proxy.example.com" } };
  await assert.rejects(service.startLogin(custom), hasCode("claude_custom_endpoint"));
  const login = await service.startLogin(target);
  await assert.rejects(service.submitCode(custom, login.loginId, "good#s1"), hasCode("claude_custom_endpoint"));
  const moved = { ...target, config: { ...target.config, homePath: target.config.homePath + "-new" } };
  await assert.rejects(service.submitCode(moved, login.loginId, "good#s1"), hasCode("claude_login_session_expired"));
  const keyed = { ...target, config: { ...target.config, apiKey: "test-key" } };
  assert.equal((await service.getStatus(keyed)).apiKeyConfigured, true);
});

test("状态短时缓存，强制刷新重新查询", { skip }, async (t) => {
  const { service, target, calls } = setup(t);
  await Promise.all([service.getStatus(target), service.getStatus(target)]);
  assert.equal(calls().length, 1);
  await Promise.all([service.getStatus(target, true), service.getStatus(target, true)]);
  assert.equal(calls().length, 2);
});

test("登录后其他 Provider 缓存的状态一并失效", { skip }, async (t) => {
  const { service, target } = setup(t);
  // 末尾分隔符不同但指向同一目录，模拟两份配置共用登录态。
  const shared = { providerId: "cc-2", config: { ...target.config, homePath: `${target.config.homePath}${path.sep}` } };
  assert.equal((await service.getStatus(shared)).loggedIn, false);
  const login = await service.startLogin(target);
  await service.submitCode(target, login.loginId, "good#s1");
  assert.equal((await service.getStatus(shared)).loggedIn, true);
});

test("CLI 不存在时返回未安装", async (t) => {
  const { service, target } = setup(t);
  const missing = { ...target, config: { ...target.config, command: path.join(target.config.homePath, "missing") } };
  assert.equal((await service.getStatus(missing)).installed, false);
  await assert.rejects(service.startLogin(missing), hasCode("claude_not_installed"));
});

test("只接受 Claude 官方授权链接，且链接必须完整", () => {
  assert.equal(parseClaudeLoginUrl("https://claude.ai/oauth/authorize?a=1"), undefined);
  assert.equal(parseClaudeLoginUrl("https://evil.example/oauth/authorize?a=1\n"), undefined);
  assert.equal(
    parseClaudeLoginUrl("https://claude.com/cai/oauth/authorize?a=1\n"),
    "https://claude.com/cai/oauth/authorize?a=1",
  );
});

test("非 Claude 账号认证不算已登录，异常输出报错", () => {
  assert.equal(parseClaudeAuthStatus('{"loggedIn":true,"authMethod":"api_key"}').loggedIn, false);
  assert.throws(() => parseClaudeAuthStatus("oops"), hasCode("claude_status_failed"));
  assert.throws(() => parseClaudeAuthStatus("{}"), hasCode("claude_status_failed"));
});

test("默认命令使用 SDK 自带 CLI，自定义命令保持不变", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-sdk-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = path.join(root, "claude-agent-sdk", "sdk.mjs");
  const original = process.env;
  process.env = { ...original, HOME: root, PATH: root };
  delete process.env.CLAUDE_COMMAND;
  t.after(() => { process.env = original; });
  assert.equal(resolveClaudeAccountExecutable("claude", entry), "claude");
  const dir = path.join(root, `claude-agent-sdk-${process.platform}-${process.arch}`);
  const binary = path.join(dir, process.platform === "win32" ? "claude.exe" : "claude");
  fs.mkdirSync(dir);
  fs.writeFileSync(binary, "");
  assert.equal(resolveClaudeAccountExecutable("claude", entry), binary);
  assert.equal(resolveClaudeAccountExecutable("/opt/claude", entry), "/opt/claude");
});

test("路由校验 Provider、方法与输入，并映射错误", { skip }, async (t) => {
  const { service, target } = setup(t);
  const { enabled: _enabled, ...config } = target.config;
  const base = { ...config, displayName: "Claude", updatedAt: "2026-12-19T00:00:00.000Z" };
  const providers: Record<string, StoredProviderConfig> = {
    cc: { ...base, id: "cc", type: "claude-code", enabled: true },
    off: { ...base, id: "off", type: "claude-code", enabled: false },
  };
  const request = (method: string, pathname: string, body: unknown = {}) => handleClaudeAccountRoute(
    { method, pathname, readBody: async () => body },
    { getProvider: (id) => providers[id], accountService: service },
  );
  assert.equal(await request("GET", "/providers/cc"), undefined);
  assert.equal((await request("GET", "/providers/none/claude-account"))?.statusCode, 404);
  assert.equal((await request("GET", "/providers/cc/claude-account/login"))?.statusCode, 405);
  assert.equal((await request("GET", "/providers/off/claude-account"))?.statusCode, 409);
  assert.equal((await request("GET", "/providers/cc/claude-account"))?.statusCode, 200);

  providers.cc!.baseUrl = "https://proxy.example.com";
  const denied = await request("POST", "/providers/cc/claude-account/login");
  assert.equal(denied?.statusCode, 409);
  assert.equal((denied?.body as { error: string }).error, "claude_custom_endpoint");
  delete providers.cc!.baseUrl;
  const login = await request("POST", "/providers/cc/claude-account/login");
  const { loginId } = login?.body as { loginId: string };
  assert.equal((await request("POST", "/providers/cc/claude-account/submit", { loginId }))?.statusCode, 400);
  const done = await request("POST", "/providers/cc/claude-account/submit", { loginId, code: " good#s1 " });
  assert.equal(done?.statusCode, 200);
  assert.equal((done?.body as { loggedIn: boolean }).loggedIn, true);
});

test("授权十分钟后失效，停机后拒绝继续授权", { skip }, async t => {
  let now = 1;
  const { service, target } = setup(t, { now: () => now });
  const login = await service.startLogin(target);
  now += 600_000;
  assert.equal(Date.parse(login.expiresAt), now);
  await assert.rejects(service.submitCode(target, login.loginId, "good#s1"), hasCode("claude_login_session_expired"));
  service.shutdown();
  await assert.rejects(service.startLogin(target), hasCode("claude_login_in_progress"));
});
