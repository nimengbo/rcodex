import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const CONSOLE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (rel: string) => fs.readFileSync(path.join(CONSOLE_ROOT, rel), "utf8")

test("ComposerShell 统一抽取并覆盖研发会话、智能体、协作群三大工作区", () => {
  const shell = read("src/components/composer-shell.tsx")
  assert.match(shell, /export function ComposerShell\(/)
  assert.match(shell, /export function useComposerSendFeedback\(/)
  assert.match(shell, /style\.setProperty\("--mx"/)
  assert.match(shell, /style\.setProperty\("--my"/)
  assert.match(shell, /event\.pointerType === "mouse"/)

  for (const rel of [
    "src/views/sessions-view.tsx",
    "src/views/taskbots-view.tsx",
    "src/views/botgroups-view.tsx",
  ]) {
    const src = read(rel)
    assert.match(src, /<ComposerShell\b/, rel)
    assert.match(src, /useComposerSendFeedback\(\)/, rel)
    assert.match(src, /sendFeedback\.triggerSendFeedback\(\)/, rel)
    assert.match(src, /sendFeedback\.launchClassName/, rel)
  }
})

test("精工浮台丝光样式置于 @layer components 且支持 @property、失焦暂停与减弱动效降级", () => {
  const css = read("src/index.css")
  assert.match(css, /@property --rc-composer-beam-angle/)
  assert.match(css, /@layer components\s*\{[\s\S]*\.rc-composer-shell\s*\{/)
  assert.match(css, /--rc-composer-accent:\s*var\(--brand-dot\)/)
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\)[\s\S]*\.rc-composer-pointer-glow/)
  assert.match(css, /:root\[data-window-inactive="1"\] \.rc-composer-beam-ring/)
  assert.match(css, /:root\[data-window-inactive="1"\] \.rc-composer-top-shimmer/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.rc-composer-shell\[data-busy="true"\]/)
  assert.match(css, /\.rc-send-arrow-launch/)
  assert.match(css, /\.rc-attachment-chip-pop/)
  assert.match(css, /\.rc-mention-popover-enter/)
})
