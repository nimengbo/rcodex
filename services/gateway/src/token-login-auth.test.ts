import assert from "node:assert/strict";
import http from "node:http";
import { Readable } from "node:stream";
import test from "node:test";
import WebSocket from "ws";
import { createCaptchaChallenge, isAuthorizedRequest } from "./auth.js";
import {
  AUTH_RATE_LIMIT_MAX_ENTRIES,
  AuthRateLimiter,
  checkProtectedHttpAuth,
  checkProtectedWebSocketUpgrade,
  resolveAuthRateLimitClientIp,
} from "./auth-rate-limiter.js";
import type { GatewayConfig } from "./config.js";
import { attachConsoleWebSocketServer } from "./console-websocket-server.js";
import type { GatewayRouteDeps } from "./routes/gateway-route-context.js";
import {
  handleProtocolRoute,
  handlePublicAndAuthRoutes,
} from "./routes/public-and-auth-routes.js";
import { attachGatewayWebSocketServer } from "./websocket-server.js";

function makeReq(input: {
  remoteAddress?: string;
  headers?: http.IncomingHttpHeaders;
  rawBody?: string;
  url?: string;
}): http.IncomingMessage {
  const req = Readable.from(input.rawBody !== undefined ? [input.rawBody] : []) as unknown as http.IncomingMessage;
  (req as { headers: http.IncomingHttpHeaders }).headers = input.headers ?? {};
  (req as { url?: string }).url = input.url ?? "/";
  (req as { socket: { remoteAddress?: string } }).socket = {
    remoteAddress: input.remoteAddress ?? "127.0.0.1",
  };
  return req;
}

function makeRes() {
  let statusCode = 0;
  let headers: http.OutgoingHttpHeaders = {};
  let rawBody = "";
  const res = {
    writeHead(code: number, responseHeaders: http.OutgoingHttpHeaders = {}) {
      statusCode = code;
      headers = { ...responseHeaders };
    },
    end(chunk?: string) {
      rawBody = String(chunk ?? "");
    },
  } as unknown as http.ServerResponse;
  return {
    res,
    read: () => ({
      statusCode,
      headers,
      body: rawBody ? JSON.parse(rawBody) as Record<string, unknown> : undefined,
    }),
  };
}

function makeGatewayConfig(): GatewayConfig {
  return {
    gatewayName: "test-gw",
    authUsername: "rcodex-admin",
    authPassword: "secret-password",
    authToken: "gw-secret-token-123",
  } as GatewayConfig;
}

function baseDeps(authRateLimiter: AuthRateLimiter): GatewayRouteDeps {
  const config = makeGatewayConfig();
  return {
    config,
    gatewayProtocolCapabilities: {},
    unifiedProviderService: {
      getAllProviders: () => [],
    } as unknown as GatewayRouteDeps["unifiedProviderService"],
    accountProfileStore: {
      getProfile: (username: string) => ({
        username,
        displayName: "Admin",
        avatarUrl: "",
        updatedAt: "2026-12-14T00:00:00.000Z",
      }),
    } as unknown as GatewayRouteDeps["accountProfileStore"],
    authRateLimiter,
  } as GatewayRouteDeps;
}

test("resolveAuthRateLimitClientIp: x-real-ip 优先、XFF 取最右非回环、非回环直连忽略伪造头", () => {
  // 1. 回环 + x-real-ip 非回环优先于 XFF
  assert.equal(
    resolveAuthRateLimitClientIp(makeReq({
      remoteAddress: "127.0.0.1",
      headers: {
        "x-rcodex-relay": "1",
        "x-forwarded-for": "198.51.100.12, 10.0.0.2",
        "x-real-ip": "198.51.100.99",
      },
    })),
    "198.51.100.99",
  );

  // 2. 回环 + XFF `1.1.1.1, 2.2.2.2` 取最右侧合法非回环 IP（堵死前缀伪造）
  assert.equal(
    resolveAuthRateLimitClientIp(makeReq({
      remoteAddress: "::ffff:127.0.0.1",
      headers: {
        "x-rcodex-relay-proxy": "1",
        "x-forwarded-for": "1.1.1.1, [2001:db8::9]:8443, 127.0.0.1",
      },
    })),
    "2001:db8::9",
  );
  assert.equal(
    resolveAuthRateLimitClientIp(makeReq({
      remoteAddress: "127.0.0.1",
      headers: {
        "x-forwarded-for": "1.1.1.1, 2.2.2.2",
      },
    })),
    "2.2.2.2",
  );

  // 3. 回环 + XFF 全回环时退回最右合法回环 IP
  assert.equal(
    resolveAuthRateLimitClientIp(makeReq({
      remoteAddress: "::1",
      headers: {
        "x-forwarded-for": "127.0.0.2, ::1",
      },
    })),
    "::1",
  );

  // 4. 非回环直连严格忽略一切代理头
  assert.equal(
    resolveAuthRateLimitClientIp(makeReq({
      remoteAddress: "192.0.2.88",
      headers: {
        "x-rcodex-relay": "1",
        "x-rcodex-relay-proxy": "1",
        "x-forwarded-for": "198.51.100.1, 203.0.113.9",
        "x-real-ip": "198.51.100.2",
      },
    })),
    "192.0.2.88",
  );
});

test("AuthRateLimiter: 单 IP 有界限流 + 全局 O(1) 分布式熔断与自动恢复", () => {
  let nowMs = Date.parse("2026-12-14T10:00:00.000Z");
  const limiter = new AuthRateLimiter({ now: () => nowMs });

  for (let i = 1; i <= 9; i += 1) {
    assert.deepEqual(limiter.checkIpOnly("203.0.113.10"), { allowed: true });
    assert.deepEqual(limiter.recordFailure("203.0.113.10"), { blocked: false, remainingAttempts: 10 - i });
  }
  assert.deepEqual(limiter.recordFailure("203.0.113.10"), { blocked: true, scope: "ip", retryAfterSec: 300 });
  assert.deepEqual(limiter.checkIpOnly("203.0.113.10"), { allowed: false, scope: "ip", retryAfterSec: 300 });

  nowMs += 120_000;
  assert.deepEqual(limiter.checkIpOnly("203.0.113.10"), { allowed: false, scope: "ip", retryAfterSec: 180 });
  nowMs += 180_000;
  assert.deepEqual(limiter.checkIpOnly("203.0.113.10"), { allowed: true });

  // 全局熔断激活期间停止扩张 Map；通过 recordIpFailureOnly 验证单 IP Map 满容 2000 有界淘汰
  for (let i = 0; i < AUTH_RATE_LIMIT_MAX_ENTRIES + 500; i += 1) {
    limiter.recordIpFailureOnly(`198.18.${Math.floor(i / 250)}.${i % 250}`);
  }
  assert.equal(limiter.size, AUTH_RATE_LIMIT_MAX_ENTRIES);
});

test("全局分布式熔断拦截 /auth/token-login 并保护合法 Token、WS 与 /auth/login 逃生通道不自伤", async (t) => {
  let nowMs = Date.parse("2026-12-14T10:00:00.000Z");
  const limiter = new AuthRateLimiter({ now: () => nowMs });
  const deps = baseDeps(limiter);
  const config = deps.config;

  const invokeTokenLogin = async (rawBody: string, remoteAddress: string) => {
    const out = makeRes();
    await handlePublicAndAuthRoutes(
      {
        req: makeReq({ rawBody, remoteAddress, url: "/auth/token-login" }),
        res: out.res,
        url: "/auth/token-login",
        requestUrl: new URL("http://127.0.0.1/auth/token-login"),
        pathname: "/auth/token-login",
        method: "POST",
        authorizedAsUser: false,
        authorizedAsBoard: false,
      },
      deps,
    );
    return out.read();
  };

  // 1. 模拟 10 个不同 IP 各错 6 次（共 60 次）触发 3 分钟全局熔断
  for (let ipIdx = 1; ipIdx <= 10; ipIdx += 1) {
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const res = await invokeTokenLogin(
        JSON.stringify({ token: "wrong-distributed-token" }),
        `198.51.100.${ipIdx}`,
      );
      if (ipIdx === 10 && attempt === 6) {
        assert.equal(res.statusCode, 429);
        assert.equal(res.headers["Retry-After"], "180");
        assert.equal(res.body?.error, "rate_limited");
      } else {
        assert.equal(res.statusCode, 401);
      }
    }
  }

  // 2. 全局熔断期间：全新 IP 调用 /auth/token-login（哪怕带正确 Token）也立即 429 + 提示账号密码逃生
  const freshTokenLogin = await invokeTokenLogin(
    JSON.stringify({ token: "gw-secret-token-123" }),
    "203.0.113.250",
  );
  assert.equal(freshTokenLogin.statusCode, 429);
  assert.equal(freshTokenLogin.headers["Cache-Control"], "no-store");
  assert.equal(freshTokenLogin.headers["Retry-After"], "180");
  assert.match(String(freshTokenLogin.body?.message ?? ""), /账号密码与验证码登录/);

  // 3. 全局熔断期间：未封 IP 持正确 Token 调受保护 HTTP API 仍放行（零自伤）
  const protectedValidOut = makeRes();
  const allowedValid = checkProtectedHttpAuth(
    makeReq({
      remoteAddress: "203.0.113.250",
      headers: { authorization: "Bearer gw-secret-token-123" },
      url: "/sessions",
    }),
    protectedValidOut.res,
    limiter,
    true,
  );
  assert.equal(allowedValid, true);

  // 4. 全局熔断期间：真实 WS (/ws 与 /console-ws) 持正确 Token 正常升级，持错误 Token 返回 429
  const server = http.createServer();
  const wss = attachGatewayWebSocketServer(
    server,
    config,
    { onSessionEvent: () => () => {}, subscribeExternalSessionSync: () => () => {} } as never,
    { authRateLimiter: limiter },
  );
  const consoleWss = attachConsoleWebSocketServer(
    server,
    config,
    { onSessionEvent: () => () => {}, getSessionById: () => undefined } as never,
    async () => ({ generatedAt: "", summary: {}, serverHealth: {} }),
    { authRateLimiter: limiter },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  t.after(async () => {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => consoleWss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  for (const wsPath of ["/ws", "/console-ws"]) {
    const validWs = new WebSocket(`ws://127.0.0.1:${addr.port}${wsPath}?token=${config.authToken}`);
    await new Promise<void>((resolve, reject) => {
      validWs.once("open", resolve);
      validWs.once("error", reject);
    });
    validWs.terminate();

    const wrongTokenStatus = (headers: Record<string, string>) => new Promise<number | undefined>((resolve, reject) => {
      const badWs = new WebSocket(`ws://127.0.0.1:${addr.port}${wsPath}?token=wrong-token`, { headers });
      badWs.once("unexpected-response", (_req, response) => {
        response.resume();
        resolve(response.statusCode);
      });
      badWs.once("error", reject);
    });
    // 代理转发的公网请求仍被熔断，回环地址仅豁免全局熔断，错误令牌必须被拒绝。
    assert.equal(await wrongTokenStatus({ "x-real-ip": "203.0.113.251" }), 429);
    assert.equal(await wrongTokenStatus({}), 401);
  }

  // 5. 全局熔断期间：管理员仍可通过 POST /auth/login（账号+密码+验证码）成功逃生
  const challenge = createCaptchaChallenge();
  const exprMatch = challenge.imageSvg.match(/(\d+)\s*([+-])\s*(\d+)\s*=\s*\?/);
  assert.ok(exprMatch);
  const left = Number(exprMatch[1]);
  const op = exprMatch[2];
  const right = Number(exprMatch[3]);
  const answer = String(op === "+" ? left + right : left - right);
  const loginOut = makeRes();
  await handlePublicAndAuthRoutes(
    {
      req: makeReq({
        remoteAddress: "203.0.113.250",
        rawBody: JSON.stringify({
          username: "rcodex-admin",
          password: "secret-password",
          captchaId: challenge.captchaId,
          captchaAnswer: answer,
        }),
        url: "/auth/login",
      }),
      res: loginOut.res,
      url: "/auth/login",
      requestUrl: new URL("http://127.0.0.1/auth/login"),
      pathname: "/auth/login",
      method: "POST",
      authorizedAsUser: false,
      authorizedAsBoard: false,
    },
    deps,
  );
  assert.equal(loginOut.read().statusCode, 200);
  assert.equal(loginOut.read().body?.token, "gw-secret-token-123");

  // 6. 3 分钟全局熔断过期后，/auth/token-login 自动恢复 200
  nowMs += 180_000;
  const recovered = await invokeTokenLogin(
    JSON.stringify({ token: "gw-secret-token-123" }),
    "203.0.113.250",
  );
  assert.equal(recovered.statusCode, 200);
});

test("全接口 401 旁路限流与无凭据探活豁免：带错 Token 扫 /sessions /ws 封禁，无 Token 20 次均 401", async () => {
  const limiter = new AuthRateLimiter();
  const config = makeGatewayConfig();

  // 1. 连续 20 次不带 Token 访问受保护 HTTP 与 WS -> 仅返回 401，不触发 429、不记失败
  for (let i = 0; i < 20; i += 1) {
    const out = makeRes();
    const ok = checkProtectedHttpAuth(
      makeReq({ remoteAddress: "198.51.100.200", headers: {}, url: "/sessions" }),
      out.res,
      limiter,
      false,
    );
    assert.equal(ok, false);
    assert.equal(out.read().statusCode, 401);

    const chunks: string[] = [];
    const fakeSocket = {
      end(chunk?: string) {
        if (chunk) chunks.push(String(chunk));
      },
      destroy() {},
    } as unknown as import("node:stream").Duplex;
    const wsOk = checkProtectedWebSocketUpgrade(
      makeReq({ remoteAddress: "198.51.100.200", headers: {}, url: "/ws" }),
      fakeSocket,
      limiter,
      false,
    );
    assert.equal(wsOk, false);
    assert.match(chunks.join(""), /^HTTP\/1\.1 401 Unauthorized/);
  }
  assert.equal(limiter.size, 0);

  // 2. 带错误 Token 扫 /sessions 与 /ws 混合共 10 次 -> 触发单 IP 封禁 429
  for (let i = 1; i <= 9; i += 1) {
    const out = makeRes();
    const ok = checkProtectedHttpAuth(
      makeReq({
        remoteAddress: "198.51.100.201",
        headers: { authorization: "Bearer wrong-bypass" },
        url: "/sessions",
      }),
      out.res,
      limiter,
      false,
    );
    assert.equal(ok, false);
    assert.equal(out.read().statusCode, 401);
  }

  // 第 10 次落在 WS upgrade 上触发 429
  const wsChunks: string[] = [];
  const fakeSocket = {
    end(chunk?: string) {
      if (chunk) wsChunks.push(String(chunk));
    },
    destroy() {},
  } as unknown as import("node:stream").Duplex;
  const wsBlocked = checkProtectedWebSocketUpgrade(
    makeReq({
      remoteAddress: "198.51.100.201",
      url: "/ws?token=wrong-bypass",
    }),
    fakeSocket,
    limiter,
    isAuthorizedRequest(makeReq({ url: "/ws?token=wrong-bypass" }), config),
  );
  assert.equal(wsBlocked, false);
  assert.match(wsChunks.join(""), /^HTTP\/1\.1 429 Too Many Requests/);
  assert.match(wsChunks.join(""), /Retry-After: 300/);

  // 封禁期间即使突然携带正确 Token 访 /sessions 也在校验前直接 429
  const blockedRightOut = makeRes();
  const blockedRight = checkProtectedHttpAuth(
    makeReq({
      remoteAddress: "198.51.100.201",
      headers: { authorization: `Bearer ${config.authToken}` },
      url: "/sessions",
    }),
    blockedRightOut.res,
    limiter,
    true,
  );
  assert.equal(blockedRight, false);
  assert.equal(blockedRightOut.read().statusCode, 429);
  assert.equal(blockedRightOut.read().headers["Retry-After"], "300");

  // 3. GET /protocol 依然公开声明 /auth/token-login
  const protoOut = makeRes();
  assert.equal(
    handleProtocolRoute(
      {
        req: makeReq({}),
        res: protoOut.res,
        url: "/protocol",
        requestUrl: new URL("http://127.0.0.1/protocol"),
        pathname: "/protocol",
        method: "GET",
        authorizedAsUser: false,
        authorizedAsBoard: false,
      },
      baseDeps(limiter),
    ),
    true,
  );
  assert.ok((protoOut.read().body?.httpRoutes as string[] | undefined)?.includes("/auth/token-login"));
});
