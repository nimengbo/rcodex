import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import type {
  BoardTaskStep,
  BotGroupBoardMergeGroup,
  BotGroupBoardTask,
} from "../src/lib/gateway-api.ts"
import {
  TASK_BOARD_FLOW_GPU_LOAD_SHEDDING_THRESHOLD,
  buildTaskBoardLaneUnits,
  buildTaskProgressSegments,
  formatShortBotLabel,
  formatTaskBoardError,
  formatTaskBoardStepDuration,
  getAttentionReasonLabel,
  getMergeablePrimaryTargets,
  getTaskLastExecutedAt,
  getTaskLastExecutedTimeMs,
  hasTaskLaterProgress,
  packBoardTaskSteps,
  resolveStepJump,
  resolveTaskPrimaryJump,
  shouldShedFlowGpuLoad,
  summarizeTaskParticipants,
  BoardClock,
  resumeFailure,
  boardDuty,
  boardProgress,
  matchesBoardTask,
  currentAssignments,
  splitBoardColumns,
  splitFlowVisibilityLanes,
} from "../src/lib/task-board-model.ts"

const CONSOLE_ROOT = path.resolve(import.meta.dirname, "..")

function makeStep(
  id: string,
  col: number,
  startedAt: string,
  partial?: Partial<BoardTaskStep>
): BoardTaskStep {
  return {
    id,
    seq: col * 10 + 1,
    botId: `bot-${col}`,
    botName: `成员-${col}`,
    state: "done",
    summary: `步骤 ${id}`,
    col,
    startedAt,
    ...partial,
  }
}

function makeTask(
  partial: Partial<BotGroupBoardTask> & { id: string; title: string }
): BotGroupBoardTask {
  return {
    groupId: "g-1",
    groupName: "研发群",
    rootMessageId: `msg-${partial.id}`,
    rootSeq: 100,
    effectiveStatus: "running",
    steps: [],
    edges: [],
    createdAt: "2026-12-15T10:00:00.000Z",
    updatedAt: "2026-12-15T10:05:00.000Z",
    ...partial,
  }
}

test("splitBoardColumns 正确分栏并统一按最新时间倒序排列", () => {
  const tUnclaimed = makeTask({
    id: "t-unclaimed",
    title: "无人认领任务",
    effectiveStatus: "attention",
    attentionReason: "unclaimed",
    updatedAt: "2026-12-15T10:20:00.000Z",
  })
  const tWaiting = makeTask({
    id: "t-wait",
    title: "待拍板任务",
    effectiveStatus: "attention",
    attentionReason: "waiting_user",
    updatedAt: "2026-12-15T10:01:00.000Z",
  })
  const tErr = makeTask({
    id: "t-err",
    title: "已中断任务",
    effectiveStatus: "attention",
    attentionReason: "error_interrupted",
    updatedAt: "2026-12-15T10:10:00.000Z",
  })
  const tRun = makeTask({
    id: "t-run",
    title: "进行中",
    effectiveStatus: "running",
  })
  const tDone = makeTask({
    id: "t-done",
    title: "已完成",
    effectiveStatus: "done",
  })
  const tIgnored = makeTask({
    id: "t-ign",
    title: "已忽略",
    effectiveStatus: "ignored",
  })

  const cols = splitBoardColumns([
    tUnclaimed,
    tWaiting,
    tErr,
    tRun,
    tDone,
    tIgnored,
  ])
  assert.deepEqual(
    cols.attention.map((t) => t.id),
    ["t-err", "t-wait"]
  )
  assert.deepEqual(
    cols.unclaimed.map((t) => t.id),
    ["t-unclaimed"]
  )
  assert.deepEqual(
    cols.running.map((t) => t.id),
    ["t-run"]
  )
  assert.deepEqual(
    cols.done.map((t) => t.id),
    ["t-done"]
  )
  assert.deepEqual(
    cols.ignored.map((t) => t.id),
    ["t-ign"]
  )
})

test("buildTaskBoardLaneUnits 按 mergedAt 切分入支步骤与共享后续步骤并过滤已忽略项", () => {
  const mergedAt = "2026-12-15T10:15:00.000Z"
  const mergeGroup: BotGroupBoardMergeGroup = {
    id: "mg-1",
    groupId: "g-1",
    primaryTaskId: "t-primary",
    secondaryTaskIds: ["t-sec"],
    mergedAt,
  }

  const tPrimary = makeTask({
    id: "t-primary",
    title: "主线需求",
    effectiveStatus: "running",
    mergeGroupId: "mg-1",
    isMergePrimary: true,
    updatedAt: "2026-12-15T10:20:00.000Z",
    steps: [
      makeStep("p1", 0, "2026-12-15T10:05:00.000Z", { botId: "bot-pm" }),
      makeStep("p2", 1, "2026-12-15T10:20:00.000Z", {
        botId: "bot-fe",
        state: "running",
      }),
    ],
  })
  const tSec = makeTask({
    id: "t-sec",
    title: "并入分支",
    effectiveStatus: "done",
    mergeGroupId: "mg-1",
    isMergePrimary: false,
    updatedAt: "2026-12-15T10:12:00.000Z",
    steps: [
      makeStep("s1", 0, "2026-12-15T10:08:00.000Z", { botId: "bot-ux" }),
      makeStep("s2", 1, "2026-12-15T10:18:00.000Z", { botId: "bot-be" }),
    ],
  })
  const tStandalone = makeTask({
    id: "t-single",
    title: "独立任务",
    effectiveStatus: "attention",
    attentionReason: "waiting_user",
    updatedAt: "2026-12-15T10:25:00.000Z",
    owner: { botId: "bot-ops", botName: "运维" },
  })
  const tIgnored = makeTask({
    id: "t-ignored",
    title: "忽略杂谈",
    effectiveStatus: "ignored",
  })

  const lanes = buildTaskBoardLaneUnits(
    [tPrimary, tSec, tStandalone, tIgnored],
    [mergeGroup]
  )

  // 忽略项不可进流向轨道，待关注排在最前，合并轨道聚合为一个单元
  assert.equal(lanes.length, 2)
  assert.equal(lanes[0]!.kind, "single")
  assert.equal(lanes[0]!.id, "t-single")

  const mergedLane = lanes[1]!
  assert.equal(mergedLane.kind, "merged")
  if (mergedLane.kind === "merged") {
    assert.equal(mergedLane.branches.length, 2)
    assert.deepEqual(
      mergedLane.branches[0]!.preSteps.map((s) => s.id),
      ["p1"]
    )
    assert.deepEqual(
      mergedLane.branches[1]!.preSteps.map((s) => s.id),
      ["s1"]
    )
    assert.deepEqual(
      mergedLane.postSteps.map((s) => s.id),
      ["p2"]
    )
    assert.equal(mergedLane.effectiveStatus, "running")
    assert.ok(mergedLane.participantBotIds.includes("bot-ux"))
    assert.ok(mergedLane.participantBotIds.includes("bot-fe"))
  }
})

test("packBoardTaskSteps 正确处理超过 3 并行与超过 5 列折叠/展开", () => {
  const steps: BoardTaskStep[] = [
    makeStep("c0-1", 0, "2026-12-15T10:01:00.000Z"),
    makeStep("c0-2", 0, "2026-12-15T10:01:10.000Z"),
    makeStep("c0-3", 0, "2026-12-15T10:01:20.000Z"),
    makeStep("c0-4", 0, "2026-12-15T10:01:30.000Z"),
    makeStep("c1-1", 1, "2026-12-15T10:02:00.000Z"),
    makeStep("c2-1", 2, "2026-12-15T10:03:00.000Z"),
    makeStep("c3-1", 3, "2026-12-15T10:04:00.000Z"),
    makeStep("c4-1", 4, "2026-12-15T10:05:00.000Z"),
    makeStep("c5-1", 5, "2026-12-15T10:06:00.000Z"),
  ]

  const collapsed = packBoardTaskSteps(steps)
  // 共 6 列 -> 保留首列 + 折叠胶囊 + 最后 2 列（共 4 项）
  assert.equal(collapsed.length, 4)
  assert.equal(collapsed[0]!.kind, "col")
  if (collapsed[0]!.kind === "col") {
    assert.equal(collapsed[0]!.visibleSteps.length, 3)
    assert.equal(collapsed[0]!.overflowSteps.length, 1)
    assert.equal(collapsed[0]!.overflowSteps[0]!.id, "c0-4")
  }
  assert.equal(collapsed[1]!.kind, "collapsed")
  if (collapsed[1]!.kind === "collapsed") {
    assert.deepEqual(
      collapsed[1]!.steps.map((s) => s.id),
      ["c1-1", "c2-1", "c3-1"]
    )
  }
  assert.equal(collapsed[2]!.kind, "col")
  assert.equal(collapsed[3]!.kind, "col")

  const expanded = packBoardTaskSteps(steps, { expanded: true })
  assert.equal(expanded.length, 6)
  assert.ok(expanded.every((item) => item.kind === "col"))
})

test("splitFlowVisibilityLanes 与 shouldShedFlowGpuLoad 控制折叠和 GPU 降载阈值", () => {
  const lanes = buildTaskBoardLaneUnits(
    [
      makeTask({ id: "r1", title: "R1", effectiveStatus: "running" }),
      makeTask({ id: "r2", title: "R2", effectiveStatus: "running" }),
      makeTask({ id: "r3", title: "R3", effectiveStatus: "running" }),
      makeTask({
        id: "d1",
        title: "D1",
        effectiveStatus: "done",
        updatedAt: "2026-12-15T10:10:00.000Z",
      }),
      makeTask({
        id: "d2",
        title: "D2",
        effectiveStatus: "done",
        updatedAt: "2026-12-15T10:09:00.000Z",
      }),
      makeTask({
        id: "d3",
        title: "D3",
        effectiveStatus: "done",
        updatedAt: "2026-12-15T10:08:00.000Z",
      }),
      makeTask({
        id: "d4",
        title: "D4-folded-with-ui",
        effectiveStatus: "done",
        owner: { botId: "bot-ui", botName: "UI" },
        updatedAt: "2026-12-15T10:07:00.000Z",
      }),
      makeTask({
        id: "d5",
        title: "D5-folded",
        effectiveStatus: "done",
        owner: { botId: "bot-ops", botName: "Ops" },
        updatedAt: "2026-12-15T10:06:00.000Z",
      }),
    ],
    []
  )

  // 日常 3 条并发任务不再触发降载；达到新阈值 15 条才进入降载
  assert.equal(TASK_BOARD_FLOW_GPU_LOAD_SHEDDING_THRESHOLD, 15)
  assert.equal(shouldShedFlowGpuLoad(lanes), false)
  const heavyLanes = buildTaskBoardLaneUnits(
    Array.from({ length: 15 }, (_, idx) =>
      makeTask({ id: `hr-${idx}`, title: `HR-${idx}`, effectiveStatus: "running" })
    ),
    []
  )
  assert.equal(shouldShedFlowGpuLoad(heavyLanes), true)
  assert.equal(shouldShedFlowGpuLoad(heavyLanes.slice(0, 14)), false)

  const flowSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-flow.tsx"),
    "utf8"
  )
  const boardCssSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board.css"),
    "utf8"
  )
  assert.doesNotMatch(flowSrc, /lowPowerFlow && "animate-none"/)
  assert.doesNotMatch(boardCssSrc, /\.tb-flow\[data-low="true"\]\s+\.animate-spin/)

  // 构造 14 条按时间倒序的混合状态轨道（含较早但未闭环的 r3），验证默认严格保序只折第 13 条起更早轨道
  const manyTasks = Array.from({ length: 14 }, (_, idx) => {
    const mm = String(50 - idx).padStart(2, "0")
    return makeTask({
      id: `lane-${idx + 1}`,
      title: `任务 ${idx + 1}`,
      effectiveStatus:
        idx === 13 ? "running" : idx === 12 ? "attention" : "done",
      owner: idx === 12 ? { botId: "bot-ui", name: "UI" } : undefined,
      updatedAt: `2026-12-15T10:${mm}:00.000Z`,
    })
  })
  const manyLanes = buildTaskBoardLaneUnits(manyTasks, [])
  const defaultSplit = splitFlowVisibilityLanes(manyLanes)
  assert.equal(defaultSplit.visibleLanes.length, 12)
  assert.deepEqual(
    defaultSplit.collapsedLanes.map((l) => l.id),
    ["lane-13", "lane-14"]
  )

  // 反选 UI 成员时自动展平并释放折叠区命中的 lane-13
  const focusedSplit = splitFlowVisibilityLanes(manyLanes, {
    focusedBotId: "bot-ui",
  })
  assert.ok(focusedSplit.visibleLanes.some((l) => l.id === "lane-13"))
  assert.deepEqual(
    focusedSplit.collapsedLanes.map((l) => l.id),
    ["lane-14"]
  )
})

test("getTaskLastExecutedAt 与看板/流向按最后一步执行时间倒序及展示一致", () => {
  const doneWithRecentStep = makeTask({
    id: "step-latest",
    title: "步骤较新已完成",
    effectiveStatus: "done",
    createdAt: "2026-12-15T08:00:00.000Z",
    updatedAt: "2026-12-15T08:10:00.000Z",
    completedAt: "2026-12-15T08:05:00.000Z",
    steps: [
      makeStep("s1", 0, "2026-12-15T08:02:00.000Z"),
      makeStep("s2", 1, "2026-12-15T09:00:00.000Z", {
        at: "2026-12-15T11:30:00.000Z",
      }),
    ],
  })
  const runningOlderStep = makeTask({
    id: "running-older",
    title: "执行中但步骤时间更早",
    effectiveStatus: "running",
    createdAt: "2026-12-15T10:00:00.000Z",
    updatedAt: "2026-12-15T10:45:00.000Z",
    steps: [
      makeStep("r1", 0, "2026-12-15T10:40:00.000Z", { state: "running" }),
    ],
  })
  const noStepTask = makeTask({
    id: "no-step",
    title: "无步骤回退 updatedAt",
    effectiveStatus: "attention",
    createdAt: "2026-12-15T07:00:00.000Z",
    updatedAt: "2026-12-15T11:45:00.000Z",
    completedAt: "2026-12-15T12:59:00.000Z", // 不可被 completedAt 拉偏
  })

  assert.equal(
    getTaskLastExecutedAt(doneWithRecentStep),
    "2026-12-15T11:30:00.000Z"
  )
  assert.equal(
    getTaskLastExecutedAt(runningOlderStep),
    "2026-12-15T10:45:00.000Z"
  )
  assert.equal(getTaskLastExecutedAt(noStepTask), "2026-12-15T11:45:00.000Z")
  assert.ok(
    getTaskLastExecutedTimeMs(noStepTask) >
      getTaskLastExecutedTimeMs(doneWithRecentStep)
  )

  const lanes = buildTaskBoardLaneUnits(
    [runningOlderStep, doneWithRecentStep, noStepTask],
    []
  )
  assert.deepEqual(
    lanes.map((l) => l.id),
    ["no-step", "step-latest", "running-older"]
  )

  const cardsSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-cards.tsx"),
    "utf8"
  )
  const flowSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-flow.tsx"),
    "utf8"
  )
  const popoverSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-popover.tsx"),
    "utf8"
  )
  assert.ok(cardsSrc.includes("getTaskLastExecutedAt(task)"))
  assert.ok(flowSrc.includes("getTaskLastExecutedAt(task)"))
  assert.ok(popoverSrc.includes("getTaskLastExecutedAt(task)"))
})

test("getMergeablePrimaryTargets、错误文案脱敏与时长格式化", () => {
  const source = makeTask({ id: "t1", groupId: "g1", title: "需求A" })
  const sameGroupOk = makeTask({ id: "t2", groupId: "g1", title: "需求B" })
  const otherGroup = makeTask({ id: "t3", groupId: "g2", title: "他群需求" })
  const ignored = makeTask({
    id: "t4",
    groupId: "g1",
    title: "忽略",
    effectiveStatus: "ignored",
  })
  const alreadyMerged = makeTask({
    id: "t5",
    groupId: "g1",
    title: "已合组",
    mergeGroupId: "mg-9",
  })

  const targets = getMergeablePrimaryTargets(source, [
    source,
    sameGroupOk,
    otherGroup,
    ignored,
    alreadyMerged,
  ])
  assert.deepEqual(
    targets.map((t) => t.id),
    ["t2"]
  )
  assert.deepEqual(
    getMergeablePrimaryTargets(alreadyMerged, [source, sameGroupOk]),
    []
  )

  assert.equal(getAttentionReasonLabel("waiting_user"), "待拍板")
  assert.equal(getAttentionReasonLabel("error_interrupted"), "已中断")
  assert.equal(getAttentionReasonLabel("unclaimed"), "无人认领")

  assert.equal(formatTaskBoardStepDuration(45000), "45s")
  assert.equal(formatTaskBoardStepDuration(125000), "2m")
  assert.equal(formatTaskBoardStepDuration(5400000), "1h30m")

  assert.equal(
    formatTaskBoardError({ code: "botgroup_task_merge_conflict" }),
    "两条需求当前不可合并，请确认同群且未已合并或忽略"
  )
  assert.equal(
    formatTaskBoardError(new Error("HTTP 500 Internal")),
    "操作失败，请重试"
  )
})

test("Console 已完整接入平台级任务看板、单群非模态轻抽屉与 aroundSeq 精准回跳", () => {
  const gatewayApiSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/lib/gateway-api.ts"),
    "utf8"
  )
  const appShellSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/app-shell.tsx"),
    "utf8"
  )
  const appSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/shells/dev-shell.tsx"),
    "utf8"
  )
  const botGroupsSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/views/botgroups-view.tsx"),
    "utf8"
  )
  const popoverSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-popover.tsx"),
    "utf8"
  )

  assert.ok(gatewayApiSrc.includes("getTaskBoard:"))
  assert.ok(gatewayApiSrc.includes("getTaskBoardBadge:"))
  assert.ok(gatewayApiSrc.includes("mutateTaskBoardTask:"))
  assert.ok(gatewayApiSrc.includes("createTaskBoardMerge:"))
  assert.ok(gatewayApiSrc.includes("deleteTaskBoardMerge:"))
  assert.ok(gatewayApiSrc.includes("aroundSeq"))

  assert.ok(appShellSrc.includes('"task-board"'))
  for (const prop of ["taskBoardAttentionCount", "taskBoardRunningCount"]) {
    assert.ok(appShellSrc.includes(prop) && appSrc.includes(prop))
  }
  assert.ok(
    appSrc.includes(
      'if (view === "task-board" && hasOpenTasks) setTaskBoardInitialGroupId("")'
    )
  )
  assert.ok(appSrc.includes("TaskBoardView"))
  assert.ok(appSrc.includes("refreshTaskBoardBadge"))

  assert.ok(botGroupsSrc.includes("TaskBoardGroupDrawer"))
  assert.ok(botGroupsSrc.includes("task_board_changed"))
  assert.ok(botGroupsSrc.includes("aroundSeq"))
  assert.ok(popoverSrc.includes("modal={false}"))
  assert.ok(popoverSrc.includes("showBackdrop={false}"))
})

test("formatShortBotLabel 精确提取短昵称且看板/流向图遵循 shadcn base-nova 平面契约", () => {
  assert.equal(formatShortBotLabel("产品经理 · PM"), "产品经理")
  assert.equal(formatShortBotLabel("资深前端研发工程师 · Frontend"), "资深前端")
  assert.equal(formatShortBotLabel("资深后端开发工程师 · Backend"), "资深后端")
  assert.equal(formatShortBotLabel("架构师 Lead-nmb"), "架构师")
  assert.equal(formatShortBotLabel("运维发布 · Ops"), "运维发布")

  const viewSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-view.tsx"),
    "utf8"
  )
  const flowSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-flow.tsx"),
    "utf8"
  )
  const cardsSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-cards.tsx"),
    "utf8"
  )

  // 零圆角彩弧边条
  assert.equal(viewSrc.includes("border-t-warning"), false)
  assert.equal(viewSrc.includes("border-t-info"), false)
  assert.equal(viewSrc.includes("border-t-success"), false)
  assert.equal(flowSrc.includes("border-l-[3px]"), false)
  assert.ok(viewSrc.includes("MAX_INLINE_GROUPS = 4"))

  // 流向图自然紧凑流与成员短昵称直出
  assert.equal(flowSrc.includes("items-stretch justify-between"), false)
  assert.ok(flowSrc.includes("tb-lane"))
  assert.equal(flowSrc.includes("md:min-w-[740px]"), false)
  assert.ok(flowSrc.includes("boardSteps(task)"))
  assert.ok(flowSrc.includes("formatShortBotLabel"))
  assert.ok(cardsSrc.includes("tb-track"))

  // 泳道严格按最新时间倒序（即使旧待关注也不会压过新完成任务）
  const lanesOrder = buildTaskBoardLaneUnits(
    [
      makeTask({
        id: "old-wait",
        title: "旧待拍板",
        effectiveStatus: "attention",
        attentionReason: "waiting_user",
        updatedAt: "2026-12-15T09:00:00.000Z",
      }),
      makeTask({
        id: "new-done",
        title: "新完成",
        effectiveStatus: "done",
        updatedAt: "2026-12-15T11:00:00.000Z",
      }),
    ],
    []
  )
  assert.deepEqual(
    lanesOrder.map((l) => l.id),
    ["new-done", "old-wait"]
  )
})

test("看板版本跨重启拒绝旧进程、同进程迟到响应及旧版时间戳倒灌", () => {
  const clock = new BoardClock()
  assert.ok(clock.accept({ generatedAt: "2026-12-06" }))
  assert.ok(!clock.accept({ generatedAt: "2026-12-05" }))
  assert.ok(clock.accept({ serverBootId: "a", boardVersion: 9 }))
  assert.ok(!clock.accept({ serverBootId: "a", boardVersion: 8 }))
  assert.ok(clock.accept({ serverBootId: "b", boardVersion: 0 }))
  assert.ok(!clock.accept({ serverBootId: "a", boardVersion: 10 }))
  assert.ok(resumeFailure("botgroup_not_found").missing)
  assert.match(resumeFailure("botgroup_task_waiting_user").message, /拍板/)
  assert.doesNotMatch(resumeFailure("HTTP 500").message, /HTTP/)
})

test("看板请求生命周期", async (t) => {
  const { GlobalRegistrator } = await import("@happy-dom/global-registrator")
  const { act, createElement } = await import("react")
  const { createServer } = await import("vite")
  const { default: react } = await import("@vitejs/plugin-react")
  const server = await createServer({
    configFile: false, plugins: [react()],
    resolve: { alias: { "@": path.join(CONSOLE_ROOT, "src") } },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  GlobalRegistrator.register()
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
  const { createRoot } = await import("react-dom/client")
  const root = createRoot(document.createElement("div"))
  t.after(async () => {
    await act(() => root.unmount())
    await server.close()
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT")
    await GlobalRegistrator.unregister()
  })
  const { consoleRealtime } = await server.ssrLoadModule("/src/lib/console-realtime.ts")
  let emit!: (msg: unknown) => void
  consoleRealtime.subscribe = (fn: typeof emit) => { emit = fn; return () => {} }
  const { useTaskBoardData } = await server.ssrLoadModule(
    "/src/components/task-board/use-task-board-data.ts"
  )
  const { gatewayApi } = await server.ssrLoadModule("/src/lib/gateway-api.ts")
  const reads: {
    signal: AbortSignal
    groupId: string
    resolve: (value: unknown) => void
  }[] = []
  gatewayApi.getTaskBoard = ({
    signal,
    groupId,
  }: {
    signal: AbortSignal
    groupId: string
  }) =>
    new Promise<unknown>((resolve) => reads.push({ signal, groupId, resolve }))
  let tick!: () => void
  window.setInterval = (fn, ms) => {
    assert.equal(ms, 10_000)
    tick = fn as () => void
    return 1
  }
  let board!: ReturnType<typeof useTaskBoardData>
  function Probe({ active, groupId }: { active: boolean; groupId: string }) {
    board = useTaskBoardData({ active, groupId, range: "today" })
    return null
  }
  const render = (groupId: string, active = true) =>
    act(async () => root.render(createElement(Probe, { active, groupId })))
  const background = () =>
    act(async () => {
      tick()
      window.dispatchEvent(new Event("focus"))
    })

  await t.test("慢首屏跨过轮询和回焦仍能落地", async () => {
    await render("one")
    assert.equal(board.loading, true)
    await background()
    assert.equal(reads.length, 1)
    assert.equal(reads[0].signal.aborted, false)
    await act(async () => reads[0].resolve("first"))
    assert.equal(board.data, "first")
    assert.equal(board.loading, false)
    await background()
    assert.equal(reads.length, 2)
  })

  await t.test("筛选和手动刷新可抢占，旧回包不能解除新请求保护", async () => {
    await render("two")
    assert.ok(reads[1].signal.aborted)
    assert.equal(reads[2].groupId, "two")
    await act(async () => {
      void board.refresh(false)
    })
    assert.ok(reads[2].signal.aborted)
    await act(async () => reads[2].resolve("stale"))
    await background()
    assert.equal(reads.length, 4)
    assert.equal(board.loading, true)
    assert.equal(board.data, "first")
    await act(async () => reads[3].resolve("second"))
    assert.equal(board.loading, false)
    assert.equal(board.data, "second")
  })

  await t.test("失活取消、复位并忽略迟到结果", async () => {
    await render("three")
    assert.equal(board.loading, true)
    await render("three", false)
    assert.ok(reads[4].signal.aborted)
    assert.equal(board.loading, false)
    await act(async () => reads[4].resolve("late"))
    assert.equal(board.data, "second")
    await render("three")
    assert.equal(reads.length, 6)
  })

  await t.test("写入完成后静默抢占最新筛选的请求并复位，卸载取消", async () => {
    let finish!: () => void
    gatewayApi.deleteTaskBoardMerge = () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
    const write = board.unmerge("three", "merge")
    await render("four")
    assert.ok(reads[5].signal.aborted)
    assert.equal(board.loading, true)
    await act(async () => {
      finish()
    })
    assert.ok(reads[6].signal.aborted)
    assert.equal(reads[7].groupId, "four")
    await act(async () => {
      reads[7].resolve("fourth")
      await write
    })
    assert.equal(board.data, "fourth")
    assert.equal(board.loading, false)
    await background()
    await render("five")
    assert.ok(reads[8].signal.aborted)
  })

  await t.test("群续聊信号在途合并补刷，继续单卡锁及冲突、失败不假迁", async () => {
    const task = makeTask({ id: "card", groupId: "five", title: "中断", effectiveStatus: "attention", canResume: true })
    const snap = (boardVersion: number) => ({ tasks: [task], serverBootId: "boot", boardVersion })
    const send = () => emit({ type: "botgroup-update", payload: { ...snap(2), reason: "task_board_changed", groupId: "five" } })
    send()
    send()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
    assert.equal(reads.length, 10)
    await act(async () => reads[9].resolve(snap(1)))
    assert.equal(reads.length, 11)
    assert.equal(board.data, "fourth")
    await act(async () => reads[10].resolve(snap(2)))
    let calls = 0
    let finish!: (value: unknown) => void
    gatewayApi.resumeTaskBoardTask = () => {
      calls++
      return new Promise(resolve => { finish = resolve })
    }
    await act(async () => {
      void board.resume.run({ ...task, canResume: undefined })
      void board.resume.run(task)
      void board.resume.run(task)
    })
    assert.equal(calls, 1)
    assert.ok(board.resume.busy.has(task.id))
    assert.ok(!board.resume.busy.has("other"))
    assert.equal(board.data.tasks[0].effectiveStatus, "attention")
    const running = { ...task, canResume: false, effectiveStatus: "running" }
    await act(async () => finish({ ...snap(3), task: running }))
    assert.equal(board.data.tasks[0].canResume, false)
    await act(async () => reads[11].resolve(snap(2)))
    assert.equal(board.data.tasks[0].effectiveStatus, "running")
    const { GatewayApiError } = await server.ssrLoadModule("/src/lib/gateway-api.ts")
    await act(async () => { void board.refresh(false) })
    await act(async () => reads[12].resolve(snap(4)))
    gatewayApi.resumeTaskBoardTask = async () => { throw new GatewayApiError("err", 400, "botgroup_task_waiting_user") }
    await act(async () => board.resume.run(task, undefined, true))
    assert.match(board.resume.failures.get(task.id).message, /拍板/)
    assert.equal(board.data.tasks[0].effectiveStatus, "attention")
    gatewayApi.resumeTaskBoardTask = async () => {
      throw new GatewayApiError("err", 409, "botgroup_task_already_running", { ...snap(5), task: running })
    }
    await act(async () => board.resume.run(task, undefined, true))
    assert.equal(board.data.tasks[0].effectiveStatus, "running")
    assert.equal(board.resume.failures.size, 0)
    assert.equal(board.resume.busy.size, 0)
  })

  await t.test("详情继续失败后刷新待拍板或移除任务仍保留错误，运行后清除", async () => {
    const { GatewayApiError } = await server.ssrLoadModule("/src/lib/gateway-api.ts")
    const { TaskBoardDetailPopover } = await server.ssrLoadModule(
      "/src/components/task-board/task-board-popover.tsx"
    )
    const task = makeTask({
      id: "detail", title: "中断", effectiveStatus: "attention", canResume: true,
    })
    const anchorEl = document.body.appendChild(document.createElement("button"))
    const target = { kind: "task", task, anchorEl }
    function Detail() {
      board = useTaskBoardData({ active: true, groupId: task.groupId, range: "today" })
      return createElement(TaskBoardDetailPopover, {
        target, allTasks: board.data?.tasks ?? [], resume: board.resume,
        onOpenChange: () => {},
      })
    }
    let version = 0
    const respond = async (tasks: BotGroupBoardTask[]) => {
      await act(async () => reads.at(-1)!.resolve({
        tasks, serverBootId: "detail-boot", boardVersion: ++version,
      }))
      assert.equal(board.data.boardVersion, version)
    }
    const refresh = async (tasks: BotGroupBoardTask[]) => {
      await act(async () => { void board.refresh(false) })
      await respond(tasks)
    }
    const popup = () => document.querySelector('[data-slot="popover-content"]')!
    const submit = async (status: number, code: string) => {
      gatewayApi.resumeTaskBoardTask = async () => {
        throw new GatewayApiError("err", status, code)
      }
      const before = reads.length
      await act(async () => popup().querySelector<HTMLButtonElement>(".tb-resume")!.click())
      assert.equal(reads.length, before + 1)
    }
    await act(async () => root.render(createElement(Detail)))
    await respond([task])
    await submit(400, "botgroup_task_waiting_user")
    const waiting = { ...task, canResume: false, attentionReason: "waiting_user" as const }
    await respond([waiting])
    assert.match(popup().querySelector('[role="alert"]')?.textContent ?? "", /还有待拍板事项，请先在会话中确认/)
    assert.match(popup().textContent ?? "", /打开会话/)
    assert.equal(popup().querySelector(".tb-resume"), null)
    await refresh([{ ...task, effectiveStatus: "running", canResume: false }])
    assert.match(popup().textContent ?? "", /进行中/)
    assert.equal(popup().querySelector('[role="alert"]'), null)
    assert.equal(board.resume.failures.size, 0)
    await refresh([task])
    await submit(403, "botgroup_task_resume_forbidden")
    await respond([{ ...task, canResume: false }])
    assert.match(popup().querySelector('[role="alert"]')?.textContent ?? "", /权限受限/)
    assert.equal(popup().querySelector(".tb-resume"), null)
    await refresh([task])
    await submit(404, "botgroup_not_found")
    await respond([])
    assert.equal(popup().querySelector('[role="alert"]')?.textContent, "原会话已不存在，无法继续")
    assert.equal(popup().querySelector("button, a"), null)
    await act(async () => root.render(null))
    anchorEl.remove()
  })

  await t.test("仅显式授权展示继续按钮，提交时保留局部禁用态", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server")
    const { ResumeButton } = await server.ssrLoadModule("/src/components/task-board/task-board-cards.tsx")
    const render = (canResume?: boolean, busy = false) => renderToStaticMarkup(createElement(ResumeButton, {
      task: makeTask({ id: "one", title: "续跑", effectiveStatus: "attention", canResume }),
      resume: { busy: new Set(busy ? ["one"] : ["other"]) },
    }))
    assert.equal(render(), "")
    assert.equal(render(false), "")
    assert.match(render(true), /继续任务：续跑/)
    assert.doesNotMatch(render(true), /disabled/)
    assert.match(render(true, true), /继续中…/)
    assert.match(render(true, true), /disabled/)
  })
})

test("占位步不计数，单步无比例，多步按完成数钳位", () => {
  const task = makeTask({
    id: "a",
    title: "审查",
    steps: [makeStep("0", 0, "", { state: "unclaimed", botId: undefined })],
  })
  assert.equal(boardProgress(task).total, 0)
  task.steps.push(makeStep("1", 1, "", { durationMs: 1000 }))
  assert.equal(boardProgress(task).percent, undefined)
  task.steps.push(makeStep("2", 2, "", { state: "running", durationMs: 2600 }))
  assert.equal(boardProgress(task).percent, 50)
  assert.equal(boardProgress(task).duration, 3600)
  task.steps[1].state = "running"
  assert.equal(boardProgress(task).percent, 15)
  task.steps[1].state = task.steps[2].state = "done"
  assert.equal(boardProgress(task).percent, 92)
})

test("成员执勤取最近运行步，关键词与聚焦取交集", () => {
  const task = makeTask({
    id: "a",
    title: "审查",
    steps: [
      makeStep("x", 1, "2026-01-02", { state: "running", summary: "Review" }),
    ],
  })
  const old = makeTask({
    id: "b",
    title: "旧任务",
    steps: [makeStep("y", 1, "2026-01-01", { state: "running" })],
  })
  assert.equal(
    currentAssignments([task, old]).get("bot-1")?.text,
    "#100 · Review"
  )
  assert.ok(matchesBoardTask(task, "review", "bot-1"))
  assert.ok(matchesBoardTask(task, "#100", null))
  assert.ok(!matchesBoardTask(task, "review", "bot-2"))
  assert.ok(!matchesBoardTask(task, "不存在", "bot-1"))
})

test("执勤矩阵按 Gateway 的 taskCount 和真实运行步骤统计，重复执行只计一人", () => {
  const members = Array.from({ length: 6 }, (_, i) => ({
    botId: "bot-" + i,
    name: "成员" + i,
    taskCount: i + 1,
  }))
  const steps = [1, 2, 2].map((i, j) =>
    makeStep("s" + j, i, "2026-01-02", { state: "running" })
  )
  const tasks = [
    makeTask({ id: "a", title: "任务一", steps }),
    makeTask({ id: "b", title: "任务二", steps: [steps[0]] }),
    ...(["ignored", "done"] as const).map((effectiveStatus) =>
      makeTask({
        id: effectiveStatus,
        title: "历史",
        effectiveStatus,
        steps: [makeStep("x", 3, "", { state: "running" })],
      })
    ),
  ]
  const { roster, busy, lit } = boardDuty(members, tasks)
  assert.equal(busy, 2)
  assert.equal(lit, 3)
  assert.equal(roster[5].taskCount, 6)
  assert.ok(roster[1].assignment)
  assert.ok(roster[2].assignment)
  assert.equal(roster[3].assignment, undefined)
  assert.equal(boardDuty(members, []).busy, 0)
  assert.equal(boardDuty([], []).lit, 0)
})

test("执勤侧栏单行截断且任务看板亮暗双主题对齐 L0-L4 光学海拔（零旧绿竖杠）", () => {
  const agentsSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-agents.tsx"),
    "utf8"
  )
  const cssSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board.css"),
    "utf8"
  )
  const flowSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-flow.tsx"),
    "utf8"
  )

  assert.match(agentsSrc, /className="min-w-0 flex-1"/)
  assert.match(agentsSrc, /className="block truncate font-medium text-foreground"/)
  assert.doesNotMatch(agentsSrc, /block break-words/)

  assert.doesNotMatch(cssSrc, /inset\s+[23]px\s+0\s+var\(--brand-dot\)/)
  assert.match(cssSrc, /--tb-well:\s*var\(--surface-well\)/)
  assert.match(cssSrc, /--tb-card-shadow:\s*var\(--rc-elev-l2\)/)
  assert.match(cssSrc, /background:\s*var\(--surface-l1-rail\)/)
  assert.match(cssSrc, /box-shadow:\s*var\(--rc-elev-l3\)/)
  assert.match(cssSrc, /box-shadow:\s*var\(--rc-elev-input\)/)
  assert.match(cssSrc, /box-shadow:\s*var\(--rc-elev-input-focus\)/)
  assert.match(cssSrc, /border-radius:\s*var\(--radius-xl\)/)
  assert.match(cssSrc, /border-radius:\s*var\(--radius-lg\)/)
  assert.match(flowSrc, /<div className="flex flex-col gap-1\.5">/)
})

test("任务看板流向视图不再向最右侧汇总胶囊绘制跨屏长连线，仅保留真实下游 merge 汇聚线", () => {
  const flowSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-flow.tsx"),
    "utf8"
  )
  assert.match(flowSrc, /endKey\?: string/)
  assert.match(flowSrc, /if \(endKey\) connect\(startKey, endKey, fallbackTone/)
  assert.match(flowSrc, /if \(endKey\) \{[\s\S]*?connect\(pk, endKey, fallbackTone/)
  const edgeLogic = flowSrc.slice(flowSrc.indexOf("const connectColumns"), flowSrc.indexOf("setSvgEdges(segments)"))
  assert.doesNotMatch(edgeLogic, /terminal:\$\{lane\.id\}/)
  assert.match(edgeLogic, /mergeKey,\s*"merge"/)
  assert.match(flowSrc, /data-flow-node=\{`terminal:\$\{lane\.id\}`\}/)
})

test("B04: partial_cancelled 文案清晰且卡片与浮窗分离视图标完与台账结案", () => {
  assert.equal(getAttentionReasonLabel("partial_cancelled"), "部分完成，待核对")

  const cardsSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-cards.tsx"),
    "utf8"
  )
  const popoverSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-popover.tsx"),
    "utf8"
  )
  assert.match(cardsSrc, /aria-label="核对并结案"/)
  assert.match(cardsSrc, /aria-label="仅标记看板完成"/)
  assert.match(popoverSrc, /task\.attentionReason === "partial_cancelled"/)
  assert.match(popoverSrc, /核对并结案/)
  assert.match(popoverSrc, /仅标看板完成/)
  assert.match(popoverSrc, /确认结案/)
})

test("任务看板跳转解析：默认直达 latestSeq，缺失/非法回退 rootSeq，步骤级无 seq 优先最新进度", () => {
  // hasTaskLaterProgress
  assert.equal(hasTaskLaterProgress({ rootSeq: 10, latestSeq: 15 }), true)
  assert.equal(hasTaskLaterProgress({ rootSeq: 10, latestSeq: 10 }), false)
  assert.equal(hasTaskLaterProgress({ rootSeq: 10, latestSeq: 8 }), false)
  assert.equal(hasTaskLaterProgress({ rootSeq: 10, latestSeq: NaN }), false)
  assert.equal(hasTaskLaterProgress({ rootSeq: 10, latestSeq: 12.5 }), false)
  assert.equal(
    hasTaskLaterProgress({ rootSeq: 10, latestSeq: undefined as unknown as number }),
    false
  )

  // resolveTaskPrimaryJump
  assert.deepEqual(resolveTaskPrimaryJump({ rootSeq: 10, latestSeq: 18 }), {
    seq: 18,
    kind: "latest",
    fallbackSeq: 10,
  })
  assert.deepEqual(resolveTaskPrimaryJump({ rootSeq: 10, latestSeq: 10 }), {
    seq: 10,
    kind: "root",
  })
  assert.deepEqual(resolveTaskPrimaryJump({ rootSeq: 10, latestSeq: 0 }), {
    seq: 10,
    kind: "root",
  })
  assert.deepEqual(
    resolveTaskPrimaryJump({ rootSeq: 10, latestSeq: Infinity }),
    { seq: 10, kind: "root" }
  )

  // resolveStepJump
  assert.deepEqual(
    resolveStepJump({ rootSeq: 10, latestSeq: 18 }, { seq: 14 }),
    { seq: 14, kind: "step", fallbackSeq: 10 }
  )
  assert.deepEqual(
    resolveStepJump({ rootSeq: 10, latestSeq: 18 }, { seq: undefined }),
    { seq: 18, kind: "latest", fallbackSeq: 10 }
  )
  assert.deepEqual(
    resolveStepJump({ rootSeq: 10, latestSeq: 18 }, { seq: 0 }),
    { seq: 18, kind: "latest", fallbackSeq: 10 }
  )
  assert.deepEqual(
    resolveStepJump({ rootSeq: 10, latestSeq: 10 }, { seq: undefined }),
    { seq: 10, kind: "root" }
  )

  // 关键入口接线与防退回守卫
  const cardsSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-cards.tsx"),
    "utf8"
  )
  const popoverSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-popover.tsx"),
    "utf8"
  )
  assert.match(cardsSrc, /resolveTaskPrimaryJump\(task\)/)
  assert.match(cardsSrc, /onJumpToMessage\(task\.groupId,\s*jump\.seq,\s*jump\.fallbackSeq\)/)
  assert.doesNotMatch(cardsSrc, /aria-label="跳至原消息"/)
  assert.match(popoverSrc, /hasLaterProgress &&/)
  assert.match(popoverSrc, /CornerUpLeftIcon/)
  assert.match(popoverSrc, /title=\{t\("回看原需求"\)\}/)
  assert.match(popoverSrc, /aria-label=\{`\$\{t\("回看原需求"\)\} #\$\{task\.rootSeq\}`\}/)
  assert.match(popoverSrc, /data-i18n-ignore="true" className="font-mono">#{task\.rootSeq}</)
  assert.match(popoverSrc, /resolveTaskPrimaryJump\(task\)/)
  assert.match(popoverSrc, /resolveStepJump\(task,\s*step\)/)
  assert.match(popoverSrc, /resolveTaskPrimaryJump\(branchTask\)/)
  assert.match(popoverSrc, /aria-label=\{branchJumpLabel\}/)
  assert.match(popoverSrc, /title=\{taskJumpLabel\}/)
})

test("summarizeTaskParticipants 与 buildTaskProgressSegments 正确归并多人分工并收敛超长分段", () => {
  const unclaimedOnly = makeTask({
    id: "t-empty",
    title: "待认领需求",
    effectiveStatus: "attention",
    attentionReason: "unclaimed",
    steps: [makeStep("u0", 0, "", { botId: undefined, name: "", roleLabel: "", state: "unclaimed" })],
  })
  assert.deepEqual(summarizeTaskParticipants(unclaimedOnly), [])
  assert.deepEqual(buildTaskProgressSegments(unclaimedOnly), [])

  const ownerFallback = makeTask({
    id: "t-owner",
    title: "单人认领无步骤",
    effectiveStatus: "running",
    summary: "正在分析",
    owner: { botId: "bot-pm", name: "产品经理 · PM" },
    steps: [],
  })
  assert.deepEqual(summarizeTaskParticipants(ownerFallback), [
    {
      key: "bot-pm",
      botId: "bot-pm",
      name: "产品经理 · PM",
      shortRole: "产品",
      avatar: undefined,
      state: "running",
      stepCount: 0,
      doneCount: 0,
      summary: "正在分析",
    },
  ])

  const multiTask = makeTask({
    id: "t-multi",
    title: "多人协作需求",
    effectiveStatus: "running",
    steps: [
      makeStep("s1", 0, "2026-12-31T10:00:00.000Z", {
        botId: "bot-fe",
        name: "资深前端研发工程师 · Frontend",
        roleLabel: "前端",
        state: "done",
        summary: "完成页面布局",
      }),
      makeStep("s2", 1, "2026-12-31T10:02:00.000Z", {
        botId: "bot-qa",
        name: "Summer✊· QA",
        roleLabel: "",
        state: "waiting",
        summary: "等待确认回归用例",
      }),
      makeStep("s3", 2, "2026-12-31T10:03:00.000Z", {
        botId: "bot-fe",
        name: "资深前端研发工程师 · Frontend",
        roleLabel: "前端",
        state: "running",
        summary: "正在联调样式",
      }),
      makeStep("s4", 3, "2026-12-31T10:04:00.000Z", {
        botId: "bot-ops",
        name: "猪耳朵小柒· Ops",
        roleLabel: "运维",
        state: "error",
        summary: "发布预检中断",
      }),
      makeStep("s5", 4, "2026-12-31T10:05:00.000Z", {
        botId: "bot-ops",
        name: "猪耳朵小柒· Ops",
        roleLabel: "运维",
        state: "done",
        summary: "已补充回滚脚本",
      }),
    ],
  })

  const participants = summarizeTaskParticipants(multiTask)
  assert.deepEqual(
    participants.map((p) => p.key),
    ["bot-fe", "bot-qa", "bot-ops"]
  )
  assert.equal(participants[0]!.shortRole, "前端")
  assert.equal(participants[0]!.state, "running")
  assert.equal(participants[0]!.stepCount, 2)
  assert.equal(participants[0]!.doneCount, 1)
  assert.equal(participants[0]!.summary, "正在联调样式")

  assert.equal(participants[1]!.shortRole, "Summer✊")
  assert.equal(participants[1]!.state, "waiting")

  // error 优先级高于 done，且 summary 保留高优异常摘要
  assert.equal(participants[2]!.shortRole, "运维")
  assert.equal(participants[2]!.state, "error")
  assert.equal(participants[2]!.stepCount, 2)
  assert.equal(participants[2]!.doneCount, 1)
  assert.equal(participants[2]!.summary, "发布预检中断")

  assert.deepEqual(buildTaskProgressSegments(multiTask), [
    "done",
    "waiting",
    "running",
    "error",
    "done",
  ])

  const longTask = makeTask({
    id: "t-long",
    title: "超长协作流程",
    steps: Array.from({ length: 16 }, (_, idx) =>
      makeStep(`l-${idx}`, idx, "", {
        botId: `bot-${idx}`,
        name: `成员${idx}`,
        roleLabel: "研发",
        state: idx === 11 ? "running" : idx >= 14 ? "queued" : "done",
      })
    ),
  })
  const collapsedSegments = buildTaskProgressSegments(longTask)
  assert.equal(collapsedSegments.length, 12)
  assert.ok(collapsedSegments.includes("running"))
  assert.equal(collapsedSegments[11], "pending")

  const cardsSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board-cards.tsx"),
    "utf8"
  )
  const cssSrc = fs.readFileSync(
    path.join(CONSOLE_ROOT, "src/components/task-board/task-board.css"),
    "utf8"
  )
  assert.match(cardsSrc, /summarizeTaskParticipants\(task\)/)
  assert.match(cardsSrc, /buildTaskProgressSegments\(task\)/)
  assert.match(cardsSrc, /aria-expanded=\{participantsExpanded\}/)
  assert.match(cardsSrc, /e\.key === "Escape" && participantsExpanded/)
  assert.match(cssSrc, /\.tb-card > \.tb-actions\s*\{[\s\S]*?top:\s*8px;[\s\S]*?bottom:\s*auto;/)
})
