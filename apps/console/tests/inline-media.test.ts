import test from "node:test"
import assert from "node:assert/strict"
import { mediaBlocks, limited, markdownMediaBlocks } from "../src/lib/inline-media.ts"
test("原位合并、句内底聚、去重和上限", () => {
  assert.deepEqual(
    mediaBlocks(
      "![图](a.jpg)\n[b](b.gif)\n对比 [A](./a.jpg) 和 [C](file:///x/c.png?size=2)"
    ),
    [
      ["a.jpg", "b.gif"],
      "对比 [a.jpg](<./a.jpg>) 和 [c.png](<file:///x/c.png>)",
      ["file:///x/c.png"],
    ]
  )
  assert.equal(
    mediaBlocks(
      Array.from({ length: 15 }, (_, i) => "[x](" + i + ".png)").join("\n")
    )[0].length,
    12
  )
})
test("保护代码、流式半截、外链、SVG", () => {
  const s =
    "`[a](b.png)`\n~~~\n![a](b.jpg)\n~~~\n[a](a.svg) [a](https://a/b.png) [a](data:a.png) ![a](b.jpg"
  assert.deepEqual(mediaBlocks(s), [s])
})
test("sandbox:/ 图片链接仅放行合法绝对路径并拒绝恶意/穿越链接", () => {
  assert.deepEqual(mediaBlocks("![图](sandbox:/data/group/roles.png)"), [
    ["sandbox:/data/group/roles.png"],
  ])
  assert.deepEqual(mediaBlocks("![图](sandbox:///data/group/roles.png)"), [
    ["sandbox:///data/group/roles.png"],
  ])
  assert.deepEqual(mediaBlocks("![图](sandbox://localhost/data/group/roles.png)"), [
    ["sandbox://localhost/data/group/roles.png"],
  ])
  for (const bad of [
    "![坏](sandbox://evil.com/a.png)",
    "![坏](sandbox:../a.png)",
    "![坏](sandbox:/a/../b.png)",
    "![坏](sandbox:relative.png)",
    "![坏](sandbox:javascript:alert(1).png)",
  ]) {
    assert.deepEqual(mediaBlocks(bad), [bad], bad)
  }
})
test("最多四个任务，取消不抢占名额", async () => {
  let peak = 0,
    count = 0
  const jobs = Array.from({ length: 10 }, (_, i) => {
    const c = new AbortController()
    const job = limited(c.signal, async () => {
      peak = Math.max(++count, peak)
      await new Promise((r) => setTimeout(r, 5))
      count--
    })
    if (i === 6) c.abort()
    return job
  })
  const results = await Promise.allSettled(jobs)
  assert.equal(peak, 4)
  assert.equal(results.filter((x) => x.status === "rejected").length, 1)
})

import {
  clearInlineImageMemoryCache,
  loadPicture,
  peekCachedOriginal,
} from "../src/lib/inline-image-loader.ts"
import { clearAttachmentCache } from "../src/lib/attachment-cache.ts"
import { saveStoredToken } from "../src/lib/gateway-api.ts"
import {
  selectRemoteNode,
  LOCAL_NODE_ID,
} from "../src/lib/remote-node-selection.ts"
test("群外引用只带票据，缩略图与原图隔离，认证与节点变更淘汰缓存", async (t) => {
  const calls: URL[] = []
  t.mock.method(globalThis, "fetch", async (path: string) => {
    const url = new URL(path, "http://localhost")
    calls.push(url)
    if (url.pathname.endsWith("/resolve"))
      return Response.json({ file: { fileToken: "test-reference" } })
    return new Response(new Blob(["test"], { type: "image/webp" }), {
      headers: {
        "X-Image-Original-Bytes": "600000",
        "X-Image-Original-Mime": "image/gif",
        "X-Image-Variant": url.searchParams.has("variant")
          ? "thumb"
          : "original",
      },
    })
  })
  const read = (w: number) =>
    loadPicture(
      { group: "g" },
      "file:///a.gif",
      w,
      new AbortController().signal
    )
  const img = await read(360)
  assert.ok(img.gif && img.thumb)
  assert.equal(calls[1].searchParams.get("fileToken"), "test-reference")
  assert.equal(calls[1].searchParams.get("path"), null)
  assert.equal(calls[1].searchParams.get("w"), "360")
  await read(360)
  assert.equal(calls.length, 2)
  assert.equal((await read(0)).thumb, false)
  saveStoredToken("")
  await read(360)
  selectRemoteNode("other")
  selectRemoteNode(LOCAL_NODE_ID)
  await read(360)
  assert.equal(calls.length, 8)
  await assert.rejects(
    loadPicture(
      { group: "g", session: "s" },
      ".rcodex/generated-images/other/a.png",
      720,
      new AbortController().signal
    )
  )
  assert.equal(calls.length, 8)
})

test("禁用图片请求时员工与群聊均保留 Markdown 原文，不生成图库", () => {
  const text = "![图片](workspace/a.png)\n[图](b.jpg)"
  for (const owner of [{ imageBotId: "b" }, { imageGroupId: "g" }, { imageBotId: "b", imageGroupId: "g" }]) {
    assert.deepEqual(markdownMediaBlocks(text, { ...owner, disableImageRequests: true }), [text])
    assert.deepEqual(markdownMediaBlocks(text, owner), [["workspace/a.png", "b.jpg"]])
  }
  assert.deepEqual(markdownMediaBlocks(text, {}), [text])
})

test("原图（width=0）缓存命中、修订变更失效、fileToken 变更不破缓存、生成图 304 复用", async (t) => {
  await clearAttachmentCache(true)
  clearInlineImageMemoryCache()
  let downloads = 0
  let tokenNo = 0
  let rev = "etag-v1"
  const genEtag = '"gen-1"'
  const seenIfNoneMatch: (string | null)[] = []

  t.mock.method(globalThis, "fetch", async (path: string, init?: RequestInit) => {
    const url = new URL(path, "http://localhost")
    if (url.pathname.endsWith("/resolve")) {
      tokenNo += 1
      return Response.json({
        file: {
          scope: "workspace",
          relativePath: "docs/hero.png",
          fileToken: `ephemeral-token-${tokenNo}`,
          etag: rev,
          size: 4096,
        },
      })
    }
    if (url.searchParams.get("path")?.includes("generated-images/")) {
      const inm = new Headers(init?.headers).get("if-none-match")
      seenIfNoneMatch.push(inm)
      if (inm === genEtag) {
        return new Response(null, { status: 304 })
      }
      downloads += 1
      return new Response(new Blob(["gen-bytes"], { type: "image/png" }), {
        headers: {
          etag: genEtag,
          "X-Image-Original-Bytes": "9",
          "X-Image-Variant": "original",
        },
      })
    }
    downloads += 1
    return new Response(new Blob(["orig-bytes"], { type: "image/png" }), {
      headers: {
        etag: rev,
        "X-Image-Original-Bytes": "4096",
        "X-Image-Variant": "original",
        "X-Image-Width": "800",
        "X-Image-Height": "400",
      },
    })
  })

  // 1. 首次拉取原图并持久化；清掉内存后再次打开同修订（即使 fileToken 变了）应零下载命中
  const first = await loadPicture({ group: "g-orig" }, "docs/hero.png", 0, new AbortController().signal)
  assert.equal(first.thumb, false)
  assert.equal(first.size, 4096)
  assert.equal(first.ratio, 2)
  assert.equal(downloads, 1)

  clearInlineImageMemoryCache()
  const second = await loadPicture({ group: "g-orig" }, "docs/hero.png", 0, new AbortController().signal)
  assert.equal(second.size, 4096)
  assert.equal(second.ratio, 2)
  assert.equal(downloads, 1)

  // 2. 修订变更后应重新下载
  rev = "etag-v2"
  clearInlineImageMemoryCache()
  await loadPicture({ group: "g-orig" }, "docs/hero.png", 0, new AbortController().signal)
  assert.equal(downloads, 2)

  // 3. 生成图清内存后带 If-None-Match 命中 304
  const genFile = `.rcodex/generated-images/s1/${"a".repeat(64)}.png`
  const gen1 = await loadPicture(
    { group: "g-gen", session: "s1" },
    genFile,
    0,
    new AbortController().signal
  )
  assert.equal(gen1.size, 9)
  assert.equal(downloads, 3)

  clearInlineImageMemoryCache()
  const gen2 = await loadPicture(
    { group: "g-gen", session: "s1" },
    genFile,
    0,
    new AbortController().signal
  )
  assert.equal(gen2.size, 9)
  assert.equal(downloads, 3)
  assert.deepEqual(seenIfNoneMatch, [null, '"gen-1"'])

  await clearAttachmentCache(true)
  clearInlineImageMemoryCache()
})

test("peekCachedOriginal 仅查内存/持久化原图且绝不发起网络请求", async (t) => {
  await clearAttachmentCache(true)
  clearInlineImageMemoryCache()
  let calls = 0
  t.mock.method(globalThis, "fetch", async (path: string) => {
    calls += 1
    const url = new URL(path, "http://localhost")
    if (url.pathname.endsWith("/resolve")) {
      return Response.json({
        file: {
          scope: "workspace",
          relativePath: "docs/peek.png",
          etag: '"p1"',
          size: 2048,
        },
      })
    }
    return new Response(new Blob(["peek-orig"], { type: "image/png" }), {
      headers: {
        etag: '"p1"',
        "X-Image-Original-Bytes": "2048",
        "X-Image-Variant": url.searchParams.has("variant") ? "thumb" : "original",
      },
    })
  })

  // 未缓存时返回 undefined 且不发请求
  assert.equal(await peekCachedOriginal({ group: "g-peek" }, "docs/peek.png"), undefined)
  assert.equal(calls, 0)

  // 下载原图后再查缩略图（模拟重开灯箱）
  await loadPicture({ group: "g-peek" }, "docs/peek.png", 0, new AbortController().signal)
  const callsAfterOrig = calls
  const hit = await peekCachedOriginal({ group: "g-peek" }, "docs/peek.png")
  assert.equal(hit?.thumb, false)
  assert.equal(hit?.size, 2048)
  assert.equal(calls, callsAfterOrig)

  await clearAttachmentCache(true)
  clearInlineImageMemoryCache()
})
