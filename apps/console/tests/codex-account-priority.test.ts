import assert from "node:assert/strict"
import test from "node:test"
import { platformApi } from "../src/lib/platform-api.ts"

test("官方账号优先级通过独立 POST 保存，保留 0 和 null，且不切换账号", async (t) => {
  const values = [1000, 0, null]
  const calls: unknown[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/providers/official%20codex/codex-account/priority")
    assert.equal(init.method, "POST")
    const body = JSON.parse(String(init.body))
    calls.push(body)
    return Response.json({ ok: true, ...body })
  })
  for (const priority of values) {
    const result = await platformApi.setCodexAccountPriority("official codex", "plus", priority)
    assert.equal(result.priority, priority)
  }
  assert.deepEqual(calls, values.map(priority => ({ accountId: "plus", priority })))
})

test("官方账号面板显示自定义优先级，可置底、优先和恢复默认", async (t) => {
  const { GlobalRegistrator } = await import("@happy-dom/global-registrator")
  const { createServer } = await import("vite")
  const { default: react } = await import("@vitejs/plugin-react")
  const { fileURLToPath } = await import("node:url")
  const server = await createServer({
    configFile: false, plugins: [react()],
    resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  GlobalRegistrator.register()
  t.after(async () => { await server.close(); await GlobalRegistrator.unregister() })
  const { createElement, act } = await import("react")
  const { createRoot } = await import("react-dom/client")
  const { OfficialCodexAccountPanel } = await server.ssrLoadModule("/src/components/provider-account-panels.tsx")
  const priorities: unknown[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("/providers/usage-summary?")) return Response.json({ items: [] })
    if (url === "/providers/official/codex-account") return Response.json({
      loggedIn: true, activeAccountId: "plus", accounts: [{ id: "plus", loggedIn: true, priority: 123 }],
    })
    assert.equal(url, "/providers/official/codex-account/priority")
    const body = JSON.parse(String(init.body))
    priorities.push(body.priority)
    return Response.json({ ok: true, ...body })
  })
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  env.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  const panel = createRoot(container)
  try {
    await act(async () => panel.render(createElement(OfficialCodexAccountPanel, {
      provider: { id: "official", type: "codex", enabled: true },
    })))
    const select = container.querySelector("select")
    assert.ok(select)
    assert.equal(select.value, "123")
    for (const value of ["1000", "0", ""]) {
      await act(async () => {
        select.value = value
        select.dispatchEvent(new Event("change", { bubbles: true }))
      })
      assert.equal(select.value, value)
    }
    assert.deepEqual(priorities, [1000, 0, null])
  } finally {
    await act(async () => panel.unmount())
    delete env.IS_REACT_ACT_ENVIRONMENT
  }
})
