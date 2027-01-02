export type MediaBlock = string | string[]
const link = /(?<!\\)!?\[[^\]\n]*\]\((<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)/g
export function fileName(href: string) {
  const name = href.split(/[?#]/)[0].split(/[\\/]/).pop() || "image"
  try {
    return decodeURIComponent(name).split(/[\\/]/).pop() || "image"
  } catch {
    return name
  }
}

// 图库独立于 Markdown 的 img 渲染器，禁图时必须在分块前短路。
export function markdownMediaBlocks(
  text: string,
  { disableImageRequests, imageBotId, imageGroupId }: {
    disableImageRequests?: boolean
    imageBotId?: string
    imageGroupId?: string
  }
): MediaBlock[] {
  if (disableImageRequests || !(imageBotId || imageGroupId)) return [text]
  return mediaBlocks(text)
}

// 仅在完整链接闭合后分块。反引号与围栏内保留原始 Markdown。
export function mediaBlocks(text: string): MediaBlock[] {
  const blocks: MediaBlock[] = [],
    seen = new Set<string>(),
    bottom: string[] = []
  let lines: string[] = [],
    group: string[] = [],
    fence = "",
    ticks = 0
  function flushText() {
    if (lines.join("\n").trim()) blocks.push(lines.join("\n"))
    lines = []
  }
  function flushGroup() {
    if (group.length) blocks.push(group)
    group = []
  }
  for (const line of text.split("\n")) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
    if (marker || fence || /^(?: {4}|\t)/.test(line)) {
      if (!fence && marker) fence = marker
      else if (marker?.startsWith(fence) && line.trim() === marker) fence = ""
      flushGroup()
      lines.push(line)
      continue
    }
    const found: { href: string; key: string; start: number; end: number }[] =
      []
    let cursor = 0
    function scan(to: number) {
      for (const m of line.slice(cursor, to).matchAll(/(?<!\\)`+/g)) {
        if (!ticks) ticks = m[0].length
        else if (ticks === m[0].length) ticks = 0
      }
      cursor = to
    }
    for (const m of line.matchAll(link)) {
      scan(m.index)
      if (ticks) continue
      cursor = m.index + m[0].length
      const href = m[1].trim().replace(/^<|>$/g, "").split(/[?#]/)[0]
      const isValidSandboxAbs =
        /^sandbox:(?:\/\/(?:localhost)?(?=\/))?\/(?![\\/])[^?#]*$/i.test(href) &&
        !Array.from(href).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
      if (
        !/\.(png|jpe?g|webp|gif)$/i.test(href) ||
        (!isValidSandboxAbs &&
          /^(?:\/\/|\\\\|(?!(?:file:\/\/\/|[a-z]:[\\/]))[\w+.-]+:)/i.test(href))
      )
        continue
      let key = href
        .replace(/^(?:file|sandbox):(?:\/\/(?:localhost)?(?=\/))?/i, "")
        .replaceAll("\\", "/")
        .replace(/^(\.\/)+/, "")
      try {
        key = decodeURIComponent(key)
      } catch {
        continue
      }
      if (key.split("/").includes("..")) continue
      found.push({ href, key, start: m.index, end: cursor })
    }
    scan(line.length)
    if (!found.length) {
      if (line.trim()) flushGroup()
      lines.push(line)
      continue
    }
    let pos = 0,
      plain = "",
      body = ""
    for (const f of found) {
      const part = line.slice(pos, f.start)
      plain += part
      body +=
        part +
        "[" +
        fileName(f.href).replace(/[[\]\r\n]/g, "_") +
        "](<" +
        f.href.replaceAll(">", "%3E") +
        ">)"
      pos = f.end
    }
    const inline = (plain + line.slice(pos)).trim() !== ""
    if (inline) flushGroup()
    else flushText()
    let overflow = false
    for (const f of found) {
      if (seen.has(f.key)) continue
      if (seen.size >= 12) {
        overflow = true
        continue
      }
      seen.add(f.key)
      if (inline) bottom.push(f.href)
      else group.push(f.href)
    }
    if (inline || overflow) {
      flushGroup()
      lines.push(body + line.slice(pos))
    }
  }
  flushGroup()
  flushText()
  if (bottom.length) blocks.push(bottom)
  return seen.size ? blocks : [text]
}

let running = 0
const queue = new Set<() => void>()
export async function limited<T>(signal: AbortSignal, load: () => Promise<T>) {
  signal.throwIfAborted()
  if (running >= 4)
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        queue.delete(start)
        reject(signal.reason)
      }
      const start = () => {
        signal.removeEventListener("abort", abort)
        queue.delete(start)
        resolve()
      }
      queue.add(start)
      signal.addEventListener("abort", abort, { once: true })
    })
  else running++
  try {
    signal.throwIfAborted()
    return await load()
  } finally {
    const next = queue.values().next().value
    if (next) next()
    else running--
  }
}
