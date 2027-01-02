import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import {
  isNearChatBottom,
  OFFICE_CHAT_NEAR_BOTTOM_PX,
  shouldPerformInitialBottomPin,
} from "../src/office/use-office-chat-scroll.ts"

const readOffice = (rel: string) =>
  readFileSync(new URL(`../src/office/${rel}`, import.meta.url), "utf8")

test("isNearChatBottom 准确判定粘底与上翻历史边界", () => {
  assert.equal(
    isNearChatBottom({ scrollTop: 920, scrollHeight: 1500, clientHeight: 500 }),
    true
  )
  assert.equal(
    isNearChatBottom({
      scrollTop: 1500 - 500 - OFFICE_CHAT_NEAR_BOTTOM_PX - 1,
      scrollHeight: 1500,
      clientHeight: 500,
    }),
    false
  )
})

test("shouldPerformInitialBottomPin 在 loading 期间绝不提前消费初始贴底标记", () => {
  // 加载中不触发
  assert.equal(
    shouldPerformInitialBottomPin({
      scopeKey: "bot-a",
      pinnedScope: "",
      loading: true,
      itemCount: 12,
    }),
    false
  )
  // loading 结束且有消息时触发一次
  assert.equal(
    shouldPerformInitialBottomPin({
      scopeKey: "bot-a",
      pinnedScope: "",
      loading: false,
      itemCount: 12,
    }),
    true
  )
  // 同一 scope 已贴底过不再重复触发
  assert.equal(
    shouldPerformInitialBottomPin({
      scopeKey: "bot-a",
      pinnedScope: "bot-a",
      loading: false,
      itemCount: 13,
    }),
    false
  )
  // 切换员工/协作群后重新触发
  assert.equal(
    shouldPerformInitialBottomPin({
      scopeKey: "bot-b",
      pinnedScope: "bot-a",
      loading: false,
      itemCount: 5,
    }),
    true
  )
})

test("办公对话与协作群消息流默认瞬时贴底、含 loading 守卫与 ResizeObserver 稳底", () => {
  const hookSrc = readOffice("use-office-chat-scroll.ts")
  const taskSrc = readOffice("views/office-task-view.tsx")
  const groupSrc = readOffice("views/office-groups-view.tsx")

  assert.ok(hookSrc.includes("useLayoutEffect"))
  assert.ok(hookSrc.includes("ResizeObserver"))
  assert.ok(hookSrc.includes("el.scrollTop = el.scrollHeight"))
  assert.ok(!hookSrc.includes("backdrop-blur"))

  assert.ok(taskSrc.includes("useOfficeChatScroll"))
  assert.ok(taskSrc.includes("loading: chatLoading"))
  assert.match(taskSrc, /const \{[^}]*\bcontentRef\b[^}]*\} = useOfficeChatScroll\(/)
  assert.ok(taskSrc.includes("ref={contentRef}"))
  assert.ok(!taskSrc.includes('scrollIntoView({ block: "end", behavior: "smooth" })'))
  assert.ok(taskSrc.includes("回到底部"))

  assert.ok(groupSrc.includes("useOfficeChatScroll"))
  assert.ok(groupSrc.includes("loading: timelineLoading"))
  assert.match(groupSrc, /const \{[^}]*\bcontentRef\b[^}]*\} = useOfficeChatScroll\(/)
  assert.ok(groupSrc.includes("ref={contentRef}"))
  assert.ok(groupSrc.includes("回到底部"))
})
