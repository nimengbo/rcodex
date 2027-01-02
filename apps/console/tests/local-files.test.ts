import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import {
  OVERSIZE_FILE_MESSAGE,
  SENSITIVE_ACCESS_MESSAGE,
  classifyLocalFile,
  formatLocalFileErrorMessage,
  formatLocalFileSize,
  formatQuotedFilePath,
  groupFilesystemRoots,
  isLikelySensitiveFileName,
  isOversizeLocalFileError,
  isSensitiveLocalFileError,
  joinRootAndRelativePath,
  parseDelimitedTable,
  pickFallbackRootAfterRemove,
  resolveCodeLanguage,
  resolveRootDisplayLabel,
  supportsRenderedToggle,
} from "../src/lib/local-files.ts"
import { appendQuotedPath } from "../src/lib/pending-chat-quote.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC_ROOT = path.resolve(__dirname, "../src")

test("groupFilesystemRoots 正确分组并兼容旧 roots[] 响应", () => {
  const grouped = groupFilesystemRoots({
    items: [
      { path: "/work/a", label: "a", kind: "configured", removable: false, writable: true },
      { path: "/home/u/docs", label: "docs", kind: "added", removable: true, writable: true },
      { path: "/tmp", label: "tmp", kind: "builtin_tmp", removable: false, writable: false },
      { path: "/home/u/.agy/brain", label: "brain", kind: "builtin_agy", removable: false, writable: false },
    ],
  })
  assert.deepEqual(grouped.myFolders.map((i) => i.path), ["/work/a", "/home/u/docs"])
  assert.deepEqual(grouped.quickAccess.map((i) => i.path), ["/tmp", "/home/u/.agy/brain"])
  assert.equal(grouped.myFolders[0]?.removable, false)
  assert.equal(grouped.myFolders[1]?.removable, true)
  assert.equal(resolveRootDisplayLabel(grouped.quickAccess[0]!), "临时文件")
  assert.equal(resolveRootDisplayLabel(grouped.quickAccess[1]!), "AGY 产物")
  assert.equal(
    resolveRootDisplayLabel({
      path: "/data/antigravity-profiles/acct-6596c510/.gemini/antigravity-cli/brain",
      label: "AGY 产物目录 (acct-6596c510)",
      kind: "builtin_agy",
      removable: false,
      writable: false,
    }),
    "AGY 产物 (acct-6596c510)"
  )
  assert.equal(
    resolveRootDisplayLabel({
      path: "/home/u/.gemini/antigravity-cli/brain",
      label: "AGY 产物目录",
      kind: "builtin_agy",
      removable: false,
      writable: false,
    }),
    "AGY 产物"
  )

  const legacy = groupFilesystemRoots({ roots: ["/legacy/root"] })
  assert.equal(legacy.myFolders.length, 1)
  assert.equal(legacy.myFolders[0]?.kind, "configured")
  assert.equal(legacy.myFolders[0]?.removable, false)
})

test("pickFallbackRootAfterRemove 优先回退剩余我的目录，无自定义目录时退回空选态不自动选 /tmp", () => {
  const snap = {
    items: [
      { path: "/added-2", label: "added-2", kind: "added" as const, removable: true, writable: true },
      { path: "/tmp", label: "tmp", kind: "builtin_tmp" as const, removable: false, writable: false },
    ],
  }
  assert.equal(pickFallbackRootAfterRemove(snap, "/added-1"), "/added-2")
  assert.equal(pickFallbackRootAfterRemove(snap, "/added-2"), "")
  assert.equal(pickFallbackRootAfterRemove({ items: [] }, "/added-2"), "")
})

test("classifyLocalFile、supportsRenderedToggle 与 resolveCodeLanguage 准确分类", () => {
  assert.equal(classifyLocalFile("README.md"), "markdown")
  assert.equal(supportsRenderedToggle("markdown"), true)
  assert.equal(classifyLocalFile("demo.html"), "html")
  assert.equal(supportsRenderedToggle("html"), true)
  assert.equal(classifyLocalFile("logo.svg"), "svg")
  assert.equal(supportsRenderedToggle("svg"), true)
  assert.equal(classifyLocalFile("photo.webp"), "image")
  assert.equal(classifyLocalFile("clip.mp4"), "video")
  assert.equal(classifyLocalFile("data.csv"), "csv")
  assert.equal(classifyLocalFile("rows.tsv"), "tsv")
  assert.equal(classifyLocalFile("app.tsx"), "code")
  assert.equal(resolveCodeLanguage("app.tsx"), "tsx")
  assert.equal(classifyLocalFile("archive.zip"), "binary")
  assert.equal(supportsRenderedToggle("binary"), false)
  assert.equal(isLikelySensitiveFileName(".env"), true)
  assert.equal(isLikelySensitiveFileName("id_ed25519"), true)
  assert.equal(isLikelySensitiveFileName("notes.md"), false)
})

test("路径拼接、大小格式化与敏感错误脱敏提示", () => {
  assert.equal(joinRootAndRelativePath("/tmp/", "/a/b.md"), "/tmp/a/b.md")
  assert.equal(joinRootAndRelativePath("C:\\Users\\demo\\", "doc/a.txt"), "C:\\Users\\demo\\doc\\a.txt")
  assert.equal(formatLocalFileSize(512), "512 B")
  assert.equal(formatLocalFileSize(2048), "2.0 KB")
  assert.equal(formatQuotedFilePath("/tmp/a b.md"), "`/tmp/a b.md`")

  const err403 = Object.assign(new Error("workspace_not_allowed"), { status: 403 })
  assert.equal(isSensitiveLocalFileError(err403), true)
  assert.equal(formatLocalFileErrorMessage(err403), SENSITIVE_ACCESS_MESSAGE)
  assert.ok(!formatLocalFileErrorMessage(err403).includes("403"))

  const err413 = Object.assign(new Error("加载资源失败（HTTP 413）"), { status: 413 })
  assert.equal(isOversizeLocalFileError(err413), true)
  assert.equal(formatLocalFileErrorMessage(err413), OVERSIZE_FILE_MESSAGE)
  assert.ok(!formatLocalFileErrorMessage(err413).includes("413"))

  const errTooLarge = Object.assign(new Error("document_too_large"), { code: "document_too_large" })
  assert.equal(isOversizeLocalFileError(errTooLarge), true)
  assert.equal(formatLocalFileErrorMessage(errTooLarge), OVERSIZE_FILE_MESSAGE)
})

test("parseDelimitedTable 支持引号转义并受行列上限保护", () => {
  const table = parseDelimitedTable('name,note\n"a,b","line ""1"""\nc,d\ne,f', ",", 2, 2)
  assert.deepEqual(table.headers, ["name", "note"])
  assert.deepEqual(table.rows[0], ["a,b", 'line "1"'])
  assert.equal(table.truncatedRows, true)
  assert.equal(table.truncatedCols, false)
})

test("appendQuotedPath 保留用户已有草稿不覆盖", () => {
  assert.equal(appendQuotedPath("", "`/tmp/a.md`"), "`/tmp/a.md` ")
  assert.equal(appendQuotedPath("请帮我分析", "`/tmp/a.md`"), "请帮我分析 `/tmp/a.md` ")
  assert.equal(appendQuotedPath("查看：\n", "`/tmp/a.md`"), "查看：\n`/tmp/a.md` ")
})

test("本地文件视图源码契约：导航归位、只读边界、非破坏移除、SVG 禁 innerHTML", () => {
  const appShell = fs.readFileSync(path.join(SRC_ROOT, "components/app-shell.tsx"), "utf8")
  const app = fs.readFileSync(path.join(SRC_ROOT, "shells/dev-shell.tsx"), "utf8")
  const view = fs.readFileSync(path.join(SRC_ROOT, "views/local-files-view.tsx"), "utf8")
  const preview = fs.readFileSync(path.join(SRC_ROOT, "components/local-files/local-file-preview.tsx"), "utf8")
  const dialogs = fs.readFileSync(path.join(SRC_ROOT, "components/local-files/local-file-dialogs.tsx"), "utf8")

  assert.match(appShell, /id:\s*"files"[\s\S]*label:\s*"本地文件"/)
  assert.match(app, /"files",[\s\S]*activeView === "files"/)
  assert.match(view, /useLazyFileTree/)
  assert.match(view, /searchWorkspaceFiles/)
  assert.match(view, /item\.removable &&/)
  assert.match(dialogs, /仅从列表移除快捷入口，不会删除电脑上的原文件。/)
  assert.match(dialogs, /destructive=\{false\}/)
  assert.match(dialogs, /LocalFolderFinder/)
  assert.match(preview, /accessMode:\s*"referenced-readonly"/)
  assert.match(preview, /HtmlSandboxPreviewBody/)
  assert.match(preview, /isOversizeLocalFileError\(err\)/)
  assert.match(preview, /文件较大，请下载查看/)
  assert.ok(!preview.includes("dangerouslySetInnerHTML"))
  assert.ok(!view.includes("uploadWorkspaceFile"))
  // 默认不自动选中或打开任何目录（防 /tmp 等万级目录进入即卡死），支持排序切换与加载更多
  assert.ok(!view.includes("grouped.myFolders[0]?.path || grouped.quickAccess[0]?.path"))
  assert.match(view, /sortMode/)
  assert.match(view, /onLoadMoreDir/)
  assert.match(view, /点击上方目录以浏览文件/)
})

test("跨群与跨会话引用到对话隔离草稿，不污染原草稿且保留目标群附件与引用路径", () => {
  const botgroupsSrc = fs.readFileSync(path.join(SRC_ROOT, "views/botgroups-view.tsx"), "utf8")
  const sessionsSrc = fs.readFileSync(path.join(SRC_ROOT, "views/sessions-view.tsx"), "utf8")

  // 确认跨目标切换分支均不调用 setDraft，而是先写入目标草稿 Map 再触发切换
  const bgMatch = botgroupsSrc.match(/usePendingChatQuote\(\["botgroup"\][\s\S]*?\n {2}\}\)/)
  assert.ok(bgMatch, "未找到 botgroups-view.tsx usePendingChatQuote")
  assert.match(
    bgMatch[0],
    /if \(targetId === selectedGroupId\) \{[\s\S]*?setDraft\([\s\S]*?\} else \{[\s\S]*?groupDrafts\.current\.set\(targetId,[\s\S]*?files:\s*prevTarget\?\.files[\s\S]*?replyTarget[\s\S]*?setSelectedGroupId\(targetId\)/
  )
  const bgElseBranch = bgMatch[0].split("} else {")[1] ?? ""
  assert.ok(!bgElseBranch.includes("setDraft("), "跨群分支禁止调用 setDraft")

  const ssMatch = sessionsSrc.match(/usePendingChatQuote\(\["session", "new-session"\][\s\S]*?\n {2}\}\)/)
  assert.ok(ssMatch, "未找到 sessions-view.tsx usePendingChatQuote")
  assert.match(
    ssMatch[0],
    /if \(selectedIdRef\.current === targetId\) \{[\s\S]*?setDraft\(nextDraft\)[\s\S]*?\} else \{[\s\S]*?draftBySessionRef\.current\.set\(targetId,[\s\S]*?openSessionTab\(targetId\)/
  )
  const ssElseBranch = ssMatch[0].split("} else {")[1] ?? ""
  assert.ok(!ssElseBranch.includes("setDraft("), "跨会话分支禁止调用 setDraft")
})
