import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import type http from "node:http";
import { GatewayRelayControlError } from "./relay-controller.js";
import { handleGatewayRelayConsoleRoute } from "./relay-console-route.js";
import { handlePlatformRoutes } from "./routes/platform-routes.js";
import type { GatewayHttpRequestContext, GatewayRouteDeps } from "./routes/gateway-route-context.js";

const status = {
  configured: true,
  enabled: false,
  connectionState: "disabled" as const,
  gatewayId: "gw-1234567890abcdef",
  publicBaseUrl: "https://relay.rcodex.org/gw-1234567890abcdef",
};

test("Relay Console 路由返回脱敏状态并兼容 POST/PUT 开关", async () => {
  const changes: boolean[] = [];
  const controller = {
    getStatus: () => status,
    setEnabled: async (enabled: boolean) => {
      changes.push(enabled);
      return { ...status, enabled, connectionState: enabled ? "connecting" as const : "disabled" as const };
    },
  };

  const current = await handleGatewayRelayConsoleRoute({
    method: "GET",
    pathname: "/console-api/relay",
    body: undefined,
    controller,
  });
  assert.deepEqual(current, { statusCode: 200, body: status });

  const updatedViaPost = await handleGatewayRelayConsoleRoute({
    method: "POST",
    pathname: "/console-api/relay",
    body: { enabled: true },
    controller,
  });
  assert.equal(updatedViaPost?.statusCode, 200);

  const updatedViaPut = await handleGatewayRelayConsoleRoute({
    method: "PUT",
    pathname: "/console-api/relay",
    body: { enabled: false },
    controller,
  });
  assert.equal(updatedViaPut?.statusCode, 200);
  assert.deepEqual(changes, [true, false]);
  assert.doesNotMatch(JSON.stringify(updatedViaPut), /token/i);

  const rejectedMethod = await handleGatewayRelayConsoleRoute({
    method: "DELETE",
    pathname: "/console-api/relay",
    body: undefined,
    controller,
  });
  assert.equal(rejectedMethod?.statusCode, 405);
});

test("handlePlatformRoutes 为 PUT/POST /console-api/relay 读取请求体并返回最新中继状态", async () => {
  const changes: boolean[] = [];
  let currentEnabled = false;
  const deps = {
    config: {},
    allowedFilesystemRoots: ["/tmp"],
    taskBotService: {
      store: { avatarsDir: "/tmp/avatars" },
    },
    relayController: {
      getStatus: () => ({
        ...status,
        enabled: currentEnabled,
        connectionState: currentEnabled ? "connected" as const : "disabled" as const,
      }),
      setEnabled: async (enabled: boolean) => {
        changes.push(enabled);
        currentEnabled = enabled;
        return {
          ...status,
          enabled,
          connectionState: enabled ? "connected" as const : "disabled" as const,
        };
      },
    },
  } as unknown as GatewayRouteDeps;

  const invokeRelayRoute = async (method: string, payload?: string) => {
    const req = Readable.from(payload !== undefined ? [Buffer.from(payload, "utf8")] : []) as unknown as http.IncomingMessage;
    req.method = method;
    req.url = "/console-api/relay";
    let statusCode = 0;
    req.headers = {};
    const headers: Record<string, string | string[]> = {};
    let bodyText = "";
    const res = {
      statusCode: 0,
      setHeader(name: string, value: string | string[]) {
        headers[name.toLowerCase()] = value;
      },
      writeHead(code: number, extraHeaders?: Record<string, string | string[]>) {
        statusCode = code;
        if (extraHeaders) {
          for (const [key, value] of Object.entries(extraHeaders)) {
            headers[key.toLowerCase()] = value;
          }
        }
      },
      end(chunk?: Buffer | string) {
        if (chunk !== undefined) {
          bodyText += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : chunk;
        }
      },
    } as unknown as http.ServerResponse;

    const ctx: GatewayHttpRequestContext = {
      req,
      res,
      url: "/console-api/relay",
      requestUrl: new URL("http://127.0.0.1:8787/console-api/relay"),
      pathname: "/console-api/relay",
      method,
      authorizedAsUser: true,
      authorizedAsBoard: false,
    };
    const handled = await handlePlatformRoutes(ctx, deps);
    return {
      handled,
      statusCode,
      headers,
      body: bodyText ? JSON.parse(bodyText) as Record<string, unknown> : undefined,
    };
  };

  const putOn = await invokeRelayRoute("PUT", JSON.stringify({ enabled: true }));
  assert.equal(putOn.handled, true);
  assert.equal(putOn.statusCode, 200);
  assert.equal(putOn.headers["cache-control"], "no-store");
  assert.equal(putOn.body?.enabled, true);

  const postOff = await invokeRelayRoute("POST", JSON.stringify({ enabled: false }));
  assert.equal(postOff.handled, true);
  assert.equal(postOff.statusCode, 200);
  assert.equal(postOff.body?.enabled, false);
  assert.deepEqual(changes, [true, false]);

  const invalidJson = await invokeRelayRoute("PUT", "{broken");
  assert.equal(invalidJson.handled, true);
  assert.equal(invalidJson.statusCode, 400);
});

test("Relay Console 路由拒绝非法开关和未配置状态", async () => {
  const controller = {
    getStatus: () => status,
    setEnabled: async () => {
      throw new GatewayRelayControlError("gateway_relay_not_configured");
    },
  };

  assert.deepEqual(await handleGatewayRelayConsoleRoute({
    method: "POST",
    pathname: "/console-api/relay",
    body: {},
    controller,
  }), {
    statusCode: 400,
    body: {
      error: "gateway_relay_enabled_required",
      message: "需要选择开启或关闭远程访问。",
    },
  });

  assert.deepEqual(await handleGatewayRelayConsoleRoute({
    method: "POST",
    pathname: "/console-api/relay",
    body: { enabled: true },
    controller,
  }), {
    statusCode: 409,
    body: {
      error: "gateway_relay_not_configured",
      message: "尚未配置远程访问服务地址。",
    },
  });
});
