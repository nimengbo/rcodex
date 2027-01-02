import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import {
  createSessionNavState,
  deriveWorkspaceNavDots,
  getSessionPetSignalCounts,
  hasMeaningfulSessionUpdate,
  syncSessionNavFromSummary,
} from "../src/lib/nav-activity.ts"
import type { BotGroup, TaskBot } from "../src/lib/gateway-api.ts"
import type { SessionSummaryItem } from "../src/lib/sessions-api.ts"

const CONSOLE_ROOT = path.resolve(import.meta.dirname, "..")

test("群顶栏以单一按钮展开和收起交互流，保留高频操作、折叠菜单及窄屏入口", () => {
  const src = fs.readFileSync(path.join(CONSOLE_ROOT, "src/views/botgroups-view.tsx"), "utf8")
  const header = src.slice(src.indexOf('className="trail-tools'), src.indexOf("</header>", src.indexOf('className="trail-tools')))
  const [tools, menu] = header.split("<DropdownMenuContent")
  assert.doesNotMatch(tools, /trail-switch|>\s*对话\s*<|\bsegmented\b/)
  assert.equal((tools.match(/<BotGroupInteractionFlowTrigger\b/g) ?? []).length, 1)
  assert.ok(tools.includes("open={interactionFlowOpen}"))
  assert.ok(tools.includes("buttonRef={interactionFlowTriggerRef}"))
  assert.ok(tools.includes("onToggle={() => setInteractionFlowOpen((prev) => !prev)}"))
  for (const label of ["文件", "Git 变更", "任务看板", "更多操作"]) {
    assert.ok(tools.includes(`aria-label="${label}"`))
  }
  assert.equal((tools.match(/<Tooltip>/g) ?? []).length, 3)
  for (const key of ["liveActivities.length", "todoBadge?.counts.ready", "todoBadge?.counts.interrupted",
    "scheduleSummary?.runningCount", "attentionCount"]) assert.ok(tools.includes(key))
  for (const key of ["toggleProcessExpanded", "openSessionsSheetWithGuard", "openTodos", "ListTodoIcon",
    "openSchedulesSheetWithGuard", "toggleEditGroupDrawer", "WorkspacePluginPanelTriggers inMenu",
    "openGitSheetWithGuard", "toggleTaskBoardDrawer"]) assert.ok(menu.includes(key))
  assert.equal((menu.match(/className="lg:hidden"/g) ?? []).length, 2)
  assert.ok(header.includes("activeGroup.workspacePath?.trim()"))
})

test("顶栏仅图标按钮固定为 32px 方形，交互流保留对称内边距和自适应宽度", () => {
  const css = fs.readFileSync(path.join(CONSOLE_ROOT, "src/trail-shell.css"), "utf8")
  assert.doesNotMatch(css, /\.trail-tools\s*>\s*button\s*\{[^}]*(?:width\s*:\s*32px|padding\s*:\s*0)/)
  const iconRule = css.match(/\.trail-tools\s*>\s*button:is\(\[data-size\^="icon"\],\s*\.trail-browser\)\s*\{([^}]*)\}/)
  assert.ok(iconRule)
  assert.match(iconRule[1], /width:\s*32px/)
  assert.match(iconRule[1], /height:\s*32px/)
  assert.match(iconRule[1], /padding:\s*0/)

  const flow = fs.readFileSync(path.join(CONSOLE_ROOT, "src/components/botgroup-interaction-flow.tsx"), "utf8")
  const start = flow.indexOf("export function BotGroupInteractionFlowTrigger")
  const trigger = flow.slice(start, flow.indexOf("</Button>", start))
  assert.match(trigger, /\bh-8\b/)
  assert.doesNotMatch(trigger, /data-icon="inline-start"|size="icon/)
})

test("窄栏将头像收至成员名册，显示总人数并为交互流保留工作区间距", () => {
  const css = fs.readFileSync(path.join(CONSOLE_ROOT, "src/views/trail-groups.css"), "utf8")
  const view = fs.readFileSync(path.join(CONSOLE_ROOT, "src/views/botgroups-view.tsx"), "utf8")
  assert.match(view, /trail-roster-total[^>]*>\s*<UsersIcon[^>]*>\s*<span[^>]*>\{orderedMembers.length\}/)
  const compact = css.slice(css.indexOf("@container (max-width: 540px)"), css.indexOf("@container (max-width: 350px)"))
  assert.match(compact, /\.trail-members > button:not\(:last-child\)[^{]*\{\s*display:\s*none/)
  assert.match(compact, /\.trail-roster-total\s*\{\s*display:\s*inline-flex/)
  assert.match(css, /\.trail-workspace-branch-trigger\s*\{[^}]*flex-shrink:\s*0/)
})

test("全站顶栏统一瘦身至 52px 且协作群左侧合并单行（5 枚紧凑头像 + 低调分支微标）", () => {
  const trailShell = fs.readFileSync(path.join(CONSOLE_ROOT, "src/trail-shell.css"), "utf8")
  const trailGroups = fs.readFileSync(path.join(CONSOLE_ROOT, "src/views/trail-groups.css"), "utf8")
  const bgView = fs.readFileSync(path.join(CONSOLE_ROOT, "src/views/botgroups-view.tsx"), "utf8")
  const wsBadge = fs.readFileSync(path.join(CONSOLE_ROOT, "src/components/botgroup-workspace-badge.tsx"), "utf8")

  assert.doesNotMatch(trailShell, /height:\s*64px/)
  assert.equal((trailShell.match(/height:\s*52px/g) ?? []).length >= 2, true)
  assert.match(trailShell, /padding:\s*0 16px/)
  assert.match(trailGroups, /@container \(max-width: 820px\)/)
  assert.match(bgView, /trail-group-header flex h-\[52px\]/)
  assert.match(bgView, /orderedMembers\.slice\(0, 5\)/)
  assert.match(bgView, /orderedMembers\.length - 5/)
  assert.match(bgView, /<BotGroupWorkspaceBadge\b/)
  assert.match(wsBadge, /<CopyMorphButton\b/)
  assert.match(wsBadge, /FolderGit2Icon/)
})

test("内部和归档会话不占小点或待审批数字，普通会话保持可见", () => {
  const state = createSessionNavState()
  const regular: SessionSummaryItem = {
    id: "regular", provider: "codex", sessionType: "development", status: "running", pendingApprovalCount: 2,
  }
  const excluded: SessionSummaryItem[] = [
    { ...regular, id: "group-session", internalOrigin: "botgroup" },
    { ...regular, id: "bot-session", internalOrigin: "taskbot" },
    { ...regular, id: "legacy-schedule", scheduleRunId: "run-before-internal-origin" },
    { ...regular, id: "archived", hiddenAt: "2026-12-08T00:00:00.000Z" },
  ]

  assert.deepEqual(syncSessionNavFromSummary(state, excluded), { runningCount: 0, pendingApprovalCount: 0 })
  assert.equal(hasMeaningfulSessionUpdate(excluded, [], state.knownVisibleIds), false)
  assert.deepEqual(syncSessionNavFromSummary(state, [regular]), { runningCount: 1, pendingApprovalCount: 2 })

  const event = { key: "regular:output", type: "session-output", sessionId: regular.id, timestamp: "" }
  assert.equal(hasMeaningfulSessionUpdate([], [{ ...event, visibleInSessionList: false }], state.knownVisibleIds), false)
  const archived = { ...regular, visibleInSessionList: false }
  assert.deepEqual(syncSessionNavFromSummary(state, [archived]), { runningCount: 0, pendingApprovalCount: 0 })
  assert.equal(state.knownVisibleIds.has(regular.id), false)
  assert.equal(hasMeaningfulSessionUpdate([archived], [{ ...event, visibleInSessionList: true }], state.knownVisibleIds), false)
  assert.equal(hasMeaningfulSessionUpdate([], [{ ...event, visibleInSessionList: true }], state.knownVisibleIds), true)
  assert.deepEqual(syncSessionNavFromSummary(state, [regular]), { runningCount: 1, pendingApprovalCount: 2 })
  assert.deepEqual(syncSessionNavFromSummary(state, [], true), { runningCount: 0, pendingApprovalCount: 0 })
})

test("一级导航动态小点按当前视图、后台运行、待关注及未读更新精确亮灭", () => {
  const state = createSessionNavState()

  const sessions: SessionSummaryItem[] = [
    { id: "s-normal", provider: "codex", status: "running" },
    { id: "s-hidden", provider: "codex", status: "running", hidden: true },
    { id: "s-bot", provider: "codex", status: "running", sessionType: "botgroup" },
  ]
  const { runningCount } = syncSessionNavFromSummary(state, sessions, true)
  assert.equal(runningCount, 1)
  assert.deepEqual([...state.runningIds], ["s-normal"])

  // 非会话页收到可见会话更新 -> 触发未读动态；隐藏/内部会话不触发
  assert.equal(
    hasMeaningfulSessionUpdate([], [{ key: "1", type: "session-finished", sessionId: "s-normal", timestamp: "" }], state.knownVisibleIds),
    true,
  )
  assert.equal(
    hasMeaningfulSessionUpdate([], [{ key: "2", type: "session-finished", sessionId: "s-hidden", timestamp: "" }], state.knownVisibleIds),
    false,
  )

  const idleBots: TaskBot[] = [
    {
      id: "bot-1",
      name: "巡检",
      enabled: true,
      provider: "codex",
      stats: { activeTasks: 0, awaitingConfirmation: 0 },
    },
  ]
  const runningGroups: BotGroup[] = [
    {
      id: "g-1",
      name: "产品群",
      members: [],
      stats: { activeWorkerCount: 1, pendingAskCount: 0 },
    },
  ]
  const pendingAskGroups: BotGroup[] = [
    {
      id: "g-2",
      name: "需求群",
      members: [],
      stats: { activeWorkerCount: 0, pendingAsk: true, pendingAskCount: 1 },
    },
  ]

  // 用户正在「用量」页：会话运行(primary+pulse)、智能体未读(info)、协作群运行(primary+pulse)均亮小点
  const onUsage = deriveWorkspaceNavDots("usage", {
    runningSessionsCount: runningCount,
    unreadSessionActivity: false,
    bots: idleBots,
    unreadTaskBotActivity: true,
    groups: runningGroups,
    unreadBotGroupActivity: false,
  })
  assert.equal(onUsage.hasSessionActivity, true)
  assert.equal(onUsage.sessionActivityPulse, true)
  assert.equal(onUsage.hasTaskBotActivity, true)
  assert.equal(onUsage.taskBotActivityPulse, false)
  assert.equal(onUsage.hasBotGroupActivity, true)
  assert.equal(onUsage.botGroupActivityTone, "primary")
  assert.equal(onUsage.botGroupActivityPulse, true)

  // 协作群存在待拍板时切至 warning 语义色；用户切回协作群页时自动隐藏该页提醒点
  const onSessionsWithAsk = deriveWorkspaceNavDots("sessions", {
    runningSessionsCount: runningCount,
    unreadSessionActivity: true,
    bots: idleBots,
    unreadTaskBotActivity: false,
    groups: pendingAskGroups,
    unreadBotGroupActivity: false,
  })
  assert.equal(onSessionsWithAsk.hasSessionActivity, false)
  assert.equal(onSessionsWithAsk.hasBotGroupActivity, true)
  assert.equal(onSessionsWithAsk.botGroupActivityTone, "warning")

  const onBotGroups = deriveWorkspaceNavDots("botgroups", {
    runningSessionsCount: runningCount,
    unreadSessionActivity: false,
    bots: idleBots,
    unreadTaskBotActivity: false,
    groups: pendingAskGroups,
    unreadBotGroupActivity: true,
  })
  assert.equal(onBotGroups.hasBotGroupActivity, false)
  assert.equal(onBotGroups.hasSessionActivity, true)
})

test("普通会话区分运行中与启动/排队态，并在实时等待审批未带计数时兜底计入待确认", () => {
  const state = createSessionNavState()
  const firstSync = syncSessionNavFromSummary(
    state,
    [
      { id: "s-run", provider: "codex", status: "running" },
      { id: "s-start", provider: "codex", status: "starting" },
      { id: "s-queue", provider: "codex", status: "queued" },
      { id: "s-wait", provider: "codex", status: "waiting-approval", pendingApprovalCount: 2 },
    ],
    true
  )
  assert.deepEqual(firstSync, { runningCount: 3, pendingApprovalCount: 2 })
  assert.deepEqual(getSessionPetSignalCounts(state), { runningCount: 1, queuedCount: 2 })

  // console-sessions-update 不带 pendingApprovalCount 但 status=waiting-approval 时，保留且不少于 1
  const wsWait = syncSessionNavFromSummary(state, [
    { id: "s-wait", provider: "codex", status: "waiting-approval" },
    { id: "s-start", provider: "codex", status: "waiting-approval" },
  ])
  assert.deepEqual(wsWait, { runningCount: 2, pendingApprovalCount: 3 })
  assert.deepEqual(getSessionPetSignalCounts(state), { runningCount: 1, queuedCount: 1 })

  // 恢复运行后清除待审批计数并进入运行态
  const resumed = syncSessionNavFromSummary(state, [
    { id: "s-wait", provider: "codex", status: "running" },
    { id: "s-start", provider: "codex", status: "completed" },
  ])
  assert.deepEqual(resumed, { runningCount: 3, pendingApprovalCount: 0 })
  assert.deepEqual(getSessionPetSignalCounts(state), { runningCount: 2, queuedCount: 1 })
})

import { deriveTaskBoardNavIndicator } from "../src/lib/nav-activity.ts"
import { translateConsoleText } from "../src/lib/i18n-en.ts"

test("任务看板按待关注优先级显示单点并翻译计数", () => {
  for (const [attentionCount, runningCount, tone, label, english] of [
    [0, 0, undefined, undefined, undefined],
    [0, 3, "info", "3 项进行中", "3 in progress"],
    [1, 0, "warning", "1 项待关注", "1 needs attention"],
    [2, 3, "warning", "2 项待关注，3 项进行中", "2 need attention, 3 in progress"],
    [NaN, Infinity, undefined, undefined, undefined],
    [-1, 1.9, "info", "1 项进行中", "1 in progress"],
  ] as const) {
    const result = deriveTaskBoardNavIndicator({ attentionCount, runningCount })
    assert.deepEqual(result, {
      showDot: !!tone, hasOpenTasks: !!tone, dotTone: tone, dotPulse: tone === "info",
      dotAriaLabel: label, dotTooltip: label && `任务看板（${label}）`,
    })
    if (label) {
      assert.equal(translateConsoleText(label, "en"), english)
      assert.equal(translateConsoleText(result.dotTooltip!, "en"), `Task Board (${english})`)
    }
  }
})
