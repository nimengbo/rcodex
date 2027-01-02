import * as React from "react"
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, SparklesIcon } from "lucide-react"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { consoleRealtime } from "@/lib/console-realtime"
import { gatewayApi, type TaskBot } from "@/lib/gateway-api"
import { isBotPinned } from "@/lib/taskbot-pin"
import { OfficeEmployeeAvatar } from "@/office/office-employee-avatar"
import { inferExpertBadge } from "@/office/office-group-helpers"
import { resolveDefaultOfficeBotId, saveLastOfficeBotId } from "@/office/office-quick-hire"
import { cn } from "@/lib/utils"

export interface OfficeBotPickerProps {
  selectedBotId: string
  onSelectBotId: (botId: string) => void
  onOpenTeam: () => void
  onBotsLoaded?: (bots: TaskBot[]) => void
  className?: string
}

/**
 * 工作台「选择数字员工」无描边轻量选择器（彻底移除裸聊默认助手）。
 * - 自动选中上次对话 / 置顶首位 / 列表首位的已启用数字员工；
 * - 实时列出真实已聘数字员工，支持键盘导航与 375px 窄屏贴底动作表（热区 >= 44px）。
 */
export function OfficeBotPicker({
  selectedBotId,
  onSelectBotId,
  onOpenTeam,
  onBotsLoaded,
  className,
}: OfficeBotPickerProps) {
  const [bots, setBots] = React.useState<TaskBot[]>([])
  const [open, setOpen] = React.useState(false)
  const [isMobile, setIsMobile] = React.useState(false)
  const [activeIndex, setActiveIndex] = React.useState(0)
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const triggerRef = React.useRef<HTMLButtonElement | null>(null)
  const onBotsLoadedRef = React.useRef(onBotsLoaded)
  React.useLayoutEffect(() => { onBotsLoadedRef.current = onBotsLoaded })
  const onSelectBotIdRef = React.useRef(onSelectBotId)
  React.useLayoutEffect(() => { onSelectBotIdRef.current = onSelectBotId })
  const selectedBotIdRef = React.useRef(selectedBotId)
  React.useLayoutEffect(() => { selectedBotIdRef.current = selectedBotId })

  const loadBots = React.useCallback(async () => {
    try {
      const resp = await gatewayApi.listTaskBots()
      const list = Array.isArray(resp.bots) ? resp.bots.filter((b) => b.enabled !== false) : []
      list.sort((a, b) => {
        const pa = isBotPinned(a) ? 0 : 1
        const pb = isBotPinned(b) ? 0 : 1
        if (pa !== pb) return pa - pb
        return a.name.localeCompare(b.name, "zh-CN")
      })
      setBots(list)
      onBotsLoadedRef.current?.(list)
      const currentId = selectedBotIdRef.current
      if (!currentId || !list.some((b) => b.id === currentId)) {
        const nextId = resolveDefaultOfficeBotId(list)
        if (nextId !== currentId) {
          onSelectBotIdRef.current(nextId)
        }
      }
    } catch {
      // 保留现有列表，避免短暂断网闪烁
    }
  }, [])

  React.useEffect(() => {
    void loadBots()
    return consoleRealtime.subscribe((msg) => {
      if (msg.type === "taskbot-update") {
        void loadBots()
      }
    })
  }, [loadBots])

  React.useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return
    const mq = window.matchMedia("(max-width: 639px)")
    const sync = () => setIsMobile(mq.matches)
    sync()
    mq.addEventListener?.("change", sync)
    return () => mq.removeEventListener?.("change", sync)
  }, [])

  const rows = React.useMemo(
    () =>
      bots.map((b) => ({
        id: b.id,
        name: b.name,
        avatar: b.avatar,
        badge: inferExpertBadge(`${b.name} ${b.description ?? ""}`),
      })),
    [bots]
  )

  const selectedRow = rows.find((r) => r.id === selectedBotId) ?? rows[0] ?? null

  React.useEffect(() => {
    if (!open) return
    const idx = selectedRow ? rows.findIndex((r) => r.id === selectedRow.id) : 0
    setActiveIndex(idx >= 0 ? idx : 0)
  }, [open, rows, selectedRow])

  React.useEffect(() => {
    if (!open || isMobile) return
    const onDocDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", onDocDown)
    return () => document.removeEventListener("mousedown", onDocDown)
  }, [open, isMobile])

  const choose = (id: string) => {
    saveLastOfficeBotId(id)
    onSelectBotId(id)
    setOpen(false)
    triggerRef.current?.focus()
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
        e.preventDefault()
        setOpen(true)
      }
      return
    }
    if (e.key === "Escape") {
      e.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
      return
    }
    const maxIdx = Math.max(0, rows.length - 1)
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setActiveIndex((prev) => (prev >= maxIdx ? 0 : prev + 1))
      return
    }
    if (e.key === "ArrowUp") {
      e.preventDefault()
      setActiveIndex((prev) => (prev <= 0 ? maxIdx : prev - 1))
      return
    }
    if (e.key === "Enter") {
      e.preventDefault()
      const target = rows[activeIndex]
      if (target) choose(target.id)
    }
  }

  const renderMenuBody = () => (
    <div className="flex flex-col gap-1">
      <div
        role="listbox"
        aria-label="选择数字员工"
        className="flex max-h-[280px] flex-col gap-0.5 overflow-y-auto pr-0.5 max-sm:max-h-[55vh]"
      >
        {rows.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs text-[var(--office-fg-muted)]">
            还没有已聘数字员工
          </div>
        ) : (
          rows.map((row, idx) => {
            const selected = row.id === selectedRow?.id
            return (
              <button
                key={row.id}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => choose(row.id)}
                className={cn(
                  "flex w-full items-center justify-between gap-2.5 rounded-[10px] px-3 py-2 text-left transition-colors max-sm:min-h-[44px]",
                  idx === activeIndex ? "bg-[var(--office-muted)]" : "hover:bg-[var(--office-muted)]"
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <OfficeEmployeeAvatar avatar={row.avatar} seed={row.id} badge={row.badge} small />
                  <span className="truncate text-[13px] font-medium text-[var(--office-fg)]">
                    {row.name}
                  </span>
                </div>
                {selected && (
                  <CheckIcon className="size-4 shrink-0 text-[var(--office-vermilion)]" />
                )}
              </button>
            )
          })
        )}
      </div>

      <div className="mt-1 pt-1">
        <button
          type="button"
          onClick={() => {
            setOpen(false)
            onOpenTeam()
          }}
          className="flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-xs font-medium text-[var(--office-fg-secondary)] transition-colors hover:bg-[var(--office-muted)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]"
        >
          <span>管理或聘用数字员工</span>
          <ArrowRightIcon className="size-3.5" />
        </button>
      </div>
    </div>
  )

  return (
    <div ref={rootRef} className={cn("relative inline-flex", className)} onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "inline-flex h-8 max-w-[180px] items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors max-sm:min-h-[44px]",
          selectedRow
            ? "bg-[var(--office-muted)] text-[var(--office-fg)] hover:bg-[var(--office-hover)]"
            : "text-[var(--office-fg-secondary)] hover:bg-[var(--office-muted)] hover:text-[var(--office-fg)]"
        )}
      >
        {selectedRow ? (
          <OfficeEmployeeAvatar
            avatar={selectedRow.avatar}
            seed={selectedRow.id}
            badge={selectedRow.badge}
            small
          />
        ) : (
          <SparklesIcon className="size-3.5 shrink-0 opacity-75" />
        )}
        <span className="truncate">{selectedRow?.name || "请先选员工"}</span>
        <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
      </button>

      {open && !isMobile && (
        <div className="office-card-surface absolute bottom-[calc(100%+8px)] left-0 z-50 w-[248px] rounded-2xl p-2 shadow-[var(--office-shadow-lift)]">
          {renderMenuBody()}
        </div>
      )}

      <Sheet open={open && isMobile} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          className="rounded-t-[var(--radius-2xl)] bg-[var(--office-card)] px-4 pt-4 pb-6 text-[var(--office-fg)]"
        >
          <SheetHeader className="pb-2 text-left">
            <SheetTitle className="text-sm font-semibold">选择数字员工</SheetTitle>
            <SheetDescription className="sr-only">
              选择一位数字员工直接发起 1 对 1 对话
            </SheetDescription>
          </SheetHeader>
          {renderMenuBody()}
        </SheetContent>
      </Sheet>
    </div>
  )
}
