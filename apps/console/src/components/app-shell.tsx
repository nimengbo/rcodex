import "@/trail-shell.css"
import { GlobalNeedsInputDrawer, NeedsEntry } from "@/components/global-needs-input"
import { deriveTaskBoardNavIndicator } from "@/lib/nav-activity"
import * as React from "react"
import { useReducedMotion } from "motion/react"
import { cn } from "@/lib/utils"
import { NavMotionPills } from "@/components/nav-motion-pills"
import {
  AnimatedFolderOpenIcon,
  AnimatedSettingsIcon,
  AnimatedSlidersIcon,
  AnimatedSparklesIcon,
} from "@/components/ui/motion/animated-icons"
import {
  BarChart3Icon,
  BotIcon,
  BrainCircuitIcon,
  CalendarClockIcon,
  ChevronRightIcon,
  KanbanIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PlusIcon,
  PuzzleIcon,
  SearchIcon,
  SlidersIcon,
  UsersIcon,
  WrenchIcon,
} from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { AccountUserAvatar } from "@/components/account-user-avatar"
import { HealthQuotaPopover } from "@/components/health-quota-popover"
import { ConsoleErrorBoundary } from "@/components/console-error-boundary"
import { BuiltinToolSlot } from "@/components/plugins/builtin-tool-slots"
import { AppStatusBar } from "@/components/quota-status-bar"
import {
  SidebarFooterPluginTriggers,
} from "@/components/plugins/plugin-placement-slots"
import { PluginSlotIcon } from "@/components/plugins/plugin-slot-icon"
import { PreferencesPopover } from "@/components/preferences-popover"
import { RcLogoAvatar } from "@/components/rc-logo-avatar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useAccountProfile } from "@/lib/account-profile-state"
import { useI18n } from "@/lib/i18n"
import { ActiveRemoteNodeBanner } from "@/components/remote-node-switcher"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar"

function LauncherSidebarButton({
  active,
  collapsed,
  onClick,
}: {
  active: boolean
  collapsed: boolean
  onClick: () => void
}) {
  const { t } = useI18n()
  const { isMobile, setOpenMobile } = useSidebar()
  const label = t("发起需求")
  const handleClick = () => {
    onClick()
    if (isMobile) setOpenMobile(false)
  }
  const btn = (
    <button
      type="button"
      aria-label={label}
      aria-current={active ? "page" : undefined}
      onClick={handleClick}
      className={cn(
        "flex cursor-pointer items-center outline-hidden transition-[box-shadow,background-color,color,transform] duration-[var(--rc-motion-micro)] ease-[var(--rc-ease-out)] active:scale-[0.975] focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
        collapsed
          ? "mx-auto size-8 justify-center rounded-[var(--radius-xl)]"
          : "h-[34px] w-full gap-2 rounded-[var(--radius-xl)] px-2.5 text-[13px] font-medium",
        active
          ? "bg-primary text-primary-foreground shadow-[var(--rc-elev-btn-primary)]"
          : "bg-[var(--surface-l3)] bg-[image:var(--surface-l3-bg)] text-foreground shadow-[var(--rc-elev-l3)] hover:shadow-[var(--rc-elev-btn-secondary-hover)]"
      )}
    >
      <PlusIcon
        className={cn(
          "size-4 shrink-0",
          active ? "text-primary-foreground" : "text-[var(--brand-dot)]"
        )}
      />
      {!collapsed && <span className="truncate whitespace-nowrap">{label}</span>}
    </button>
  )
  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger render={btn} />
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    )
  }
  return btn
}

function LauncherMobileHeaderButton({
  active,
  onClick,
}: {
  active: boolean
  onClick: () => void
}) {
  const { t } = useI18n()
  const label = t("发起需求")
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span
        className={cn(
          "inline-flex size-8 items-center justify-center rounded-full transition-[box-shadow,background-color,color,transform] duration-[var(--rc-motion-micro)] ease-[var(--rc-ease-out)] active:scale-[0.95] motion-reduce:transition-none",
          active
            ? "bg-primary text-primary-foreground shadow-[var(--rc-elev-btn-primary)]"
            : "bg-[var(--surface-l3)] bg-[image:var(--surface-l3-bg)] text-[var(--brand-dot)] shadow-[var(--rc-elev-l3)]"
        )}
      >
        <PlusIcon className="size-4" />
      </span>
    </button>
  )
}

function AppShellSidebarState({
  children,
}: {
  children: (isIconCollapsed: boolean) => React.ReactNode
}) {
  const { state, isMobile } = useSidebar()
  const isIconCollapsed = state === "collapsed" && !isMobile
  return <>{children(isIconCollapsed)}</>
}

export type ConsoleNavView =
  | "launcher"
  | "sessions"
  | "providers"
  | "usage"
  | "automation"
  | "taskbots"
  | "botgroups"
  | "task-board"
  | "files"
  | "templates"
  | "memory"
  | "skills"
  | "plugins"
  | "plugin-page"
  | "system"

interface NavItem {
  id: ConsoleNavView
  label: string
  icon: React.ComponentType<{ className?: string }>
  badge?: number
  dot?: boolean
  dotTone?: "destructive" | "warning" | "primary" | "info"
  dotPulse?: boolean
  dotAriaLabel?: string
  dotTooltip?: string
}

interface NavGroup {
  id: string
  label: string
  items: NavItem[]
}

const EXPANDED_STORAGE_KEY = "rcodexConsoleNavExpanded"
const NAV_GROUP_OPEN_STORAGE_KEY = "rcodexConsoleNavGroupOpen"
const COLLAPSIBLE_GROUP_IDS = new Set(["capabilities", "system"])

function readStoredGroupOpenState(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(NAV_GROUP_OPEN_STORAGE_KEY)
    if (!raw) return { capabilities: true, system: true }
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      capabilities: parsed.capabilities !== false,
      system: parsed.system !== false,
    }
  } catch {
    return { capabilities: true, system: true }
  }
}

export function AppShell({
  activeView,
  onSelectView,
  onOpenAccount,
  gatewayVersion,
  pendingSessionApprovalCount,
  pendingTaskBotCount,
  taskBoardAttentionCount,
  taskBoardRunningCount,
  pendingMemoryApprovalCount,
  hasPluginIssue,
  pagePanels,
  activePluginPageKey,
  onSelectPluginPage,
  onOpenCommandPalette,
  hasSessionActivity,
  sessionActivityPulse,
  hasTaskBotActivity,
  taskBotActivityPulse,
  hasBotGroupActivity,
  botGroupActivityTone,
  botGroupActivityPulse,
  hasGatewayUpdate,
  gatewayUpdateVersion,
  soundEnabled,
  onToggleSound,
  showQuotaBar,
  onToggleQuotaBar,
  children,
}: {
  activeView: ConsoleNavView
  onSelectView: (view: ConsoleNavView) => void
  onOpenAccount?: () => void
  gatewayVersion?: string
  pendingSessionApprovalCount?: number
  pendingTaskBotCount?: number
  taskBoardAttentionCount?: number
  taskBoardRunningCount?: number
  pendingMemoryApprovalCount?: number
  hasPluginIssue?: boolean
  pagePanels?: Array<{
    key: string
    title: string
    pluginName: string
    icon?: string
    logoSrc?: string | null
    displayMode?: "icon-only" | "icon-label"
  }>
  activePluginPageKey?: string | null
  onSelectPluginPage?: (key: string) => void
  onOpenCommandPalette?: () => void
  hasSessionActivity?: boolean
  sessionActivityPulse?: boolean
  hasTaskBotActivity?: boolean
  taskBotActivityPulse?: boolean
  hasBotGroupActivity?: boolean
  botGroupActivityTone?: "warning" | "primary" | "info"
  botGroupActivityPulse?: boolean
  hasGatewayUpdate?: boolean
  gatewayUpdateVersion?: string
  soundEnabled: boolean
  onToggleSound: () => void
  showQuotaBar?: boolean
  onToggleQuotaBar?: () => void
  children: React.ReactNode
}) {
  const { profile, displayName } = useAccountProfile()
  const [quotaBarVisible, setQuotaBarVisible] = React.useState(() => {
    try {
      return window.localStorage.getItem("rcodexConsoleQuotaBar") !== "0"
    } catch {
      return true
    }
  })
  React.useEffect(() => {
    const sync = () => {
      try {
        setQuotaBarVisible(window.localStorage.getItem("rcodexConsoleQuotaBar") !== "0")
      } catch {
        // 忽略存储异常
      }
    }
    window.addEventListener("rcodex:quota-bar-change", sync)
    window.addEventListener("storage", sync)
    return () => {
      window.removeEventListener("rcodex:quota-bar-change", sync)
      window.removeEventListener("storage", sync)
    }
  }, [])
  const isQuotaBarVisible = showQuotaBar ?? quotaBarVisible
  const accountUsername = profile?.username || "admin"
  // 无历史偏好且宽屏 (>=1280px) 时首访默认展开导轨，帮助建立图标-标签映射；手动折叠后持久记忆
  const [sidebarOpen, setSidebarOpen] = React.useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(EXPANDED_STORAGE_KEY)
      if (saved === "1") return true
      if (saved === "0") return false
      return typeof window !== "undefined" ? window.innerWidth >= 1280 : false
    } catch {
      return false
    }
  })

  const handleOpenChange = React.useCallback((next: boolean) => {
    setSidebarOpen(next)
    try {
      window.localStorage.setItem(EXPANDED_STORAGE_KEY, next ? "1" : "0")
    } catch {
      // 忽略存储异常
    }
  }, [])

  const [groupOpenMap, setGroupOpenMap] = React.useState<Record<string, boolean>>(
    readStoredGroupOpenState
  )

  const toggleNavGroup = React.useCallback((groupId: string) => {
    setGroupOpenMap((prev) => {
      const next = { ...prev, [groupId]: !(prev[groupId] ?? true) }
      try {
        window.localStorage.setItem(NAV_GROUP_OPEN_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // 忽略存储异常
      }
      return next
    })
  }, [])

  const board = deriveTaskBoardNavIndicator({
    attentionCount: taskBoardAttentionCount,
    runningCount: taskBoardRunningCount,
  })
  const navGroups: NavGroup[] = [
    {
      id: "workspace",
      label: "工作区",
      items: [
        {
          id: "sessions",
          label: "会话",
          icon: MessageSquareIcon,
          badge: pendingSessionApprovalCount || undefined,
          dot: !pendingSessionApprovalCount && Boolean(hasSessionActivity),
          dotTone: sessionActivityPulse ? "primary" : "info",
          dotPulse: Boolean(sessionActivityPulse),
          dotAriaLabel: "有新动态",
          dotTooltip: hasSessionActivity ? "会话（有新动态）" : undefined,
        },
        {
          id: "taskbots",
          label: "智能体",
          icon: BotIcon,
          badge: pendingTaskBotCount || undefined,
          dot: !pendingTaskBotCount && Boolean(hasTaskBotActivity),
          dotTone: taskBotActivityPulse ? "primary" : "info",
          dotPulse: Boolean(taskBotActivityPulse),
          dotAriaLabel: "有新动态",
          dotTooltip: hasTaskBotActivity ? "智能体（有新动态）" : undefined,
        },
        {
          id: "botgroups",
          label: "协作群",
          icon: UsersIcon,
          dot: Boolean(hasBotGroupActivity),
          dotTone: botGroupActivityTone ?? (botGroupActivityPulse ? "primary" : "info"),
          dotPulse: Boolean(botGroupActivityPulse),
          dotAriaLabel: "有新动态",
          dotTooltip: hasBotGroupActivity ? "协作群（有新动态）" : undefined,
        },
        {
          id: "task-board",
          label: "任务看板",
          icon: KanbanIcon,
          dot: board.showDot,
          dotTone: board.dotTone,
          dotPulse: board.dotPulse,
          dotAriaLabel: board.dotAriaLabel,
          dotTooltip: board.dotTooltip,
        },
        {
          id: "files",
          label: "本地文件",
          icon: AnimatedFolderOpenIcon,
        },
      ],
    },
    {
      id: "capabilities",
      label: "能力配置",
      items: [
        { id: "templates", label: "人才市场", icon: AnimatedSparklesIcon },
        { id: "skills", label: "技能", icon: WrenchIcon },
        {
          id: "plugins",
          label: "插件",
          icon: PuzzleIcon,
          dot: Boolean(hasPluginIssue),
          dotTone: "warning",
          dotTooltip: hasPluginIssue ? "插件（存在待处理项）" : undefined,
          dotAriaLabel: "存在待处理插件",
        },
        { id: "automation", label: "定时任务", icon: CalendarClockIcon },
        {
          id: "memory",
          label: "记忆",
          icon: BrainCircuitIcon,
          badge:
            pendingMemoryApprovalCount && pendingMemoryApprovalCount > 0
              ? pendingMemoryApprovalCount
              : undefined,
        },
        { id: "providers", label: "模型服务", icon: AnimatedSlidersIcon },
      ],
    },
    {
      id: "system",
      label: "监控与管理",
      items: [
        { id: "usage", label: "用量", icon: BarChart3Icon },
        {
          id: "system",
          label: "设置",
          icon: AnimatedSettingsIcon,
          dot: Boolean(hasGatewayUpdate),
          dotTooltip: hasGatewayUpdate
            ? gatewayUpdateVersion
              ? `设置（发现新版本 v${gatewayUpdateVersion}）`
              : "设置（有可用更新）"
            : undefined,
        },
      ],
    },
  ]

  const shouldReduceMotion = useReducedMotion()
  const [hoveredNavId, setHoveredNavId] = React.useState<string | null>(null)
  // 包含当前激活视图的可折叠分组自动展开，避免迷失定位
  React.useEffect(() => {
    const activeGroup = navGroups.find(
      (g) => COLLAPSIBLE_GROUP_IDS.has(g.id) && g.items.some((i) => i.id === activeView)
    )
    if (!activeGroup) return
    setGroupOpenMap((prev) => {
      if (prev[activeGroup.id] !== false) return prev
      const next = { ...prev, [activeGroup.id]: true }
      try {
        window.localStorage.setItem(NAV_GROUP_OPEN_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // 忽略存储异常
      }
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView])

  return (
    <GlobalNeedsInputDrawer><SidebarProvider
      open={sidebarOpen}
      onOpenChange={handleOpenChange}
      style={{ "--sidebar-width": "14rem", "--sidebar-width-icon": "4.25rem" } as React.CSSProperties}
      className="trail-shell relative flex h-full min-h-0 flex-col overflow-hidden"
    >
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <Sidebar collapsible="icon" variant="sidebar">
        <AppShellSidebarState>
        {(isIconCollapsed) => (
        <>
        <SidebarHeader
          data-desktop-sidebar-header="true"
          className="h-[52px] shrink-0 justify-center px-2.5 py-0 md:px-5 group-data-[collapsible=icon]:h-auto group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:gap-1.5 group-data-[collapsible=icon]:px-2 group-data-[collapsible=icon]:py-2"
        >
          <div
            data-desktop-sidebar-header-row="true"
            className="flex items-center justify-between group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:gap-1.5"
          >
            <div
              data-desktop-hide-brand="true"
              className="flex items-center gap-2.5 overflow-hidden px-0.5 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
            >
              <RcLogoAvatar size="sm" title="rCodex" className="size-7 rounded-lg" />
              <div className="flex min-w-0 items-center group-data-[collapsible=icon]:hidden">
                <span className="truncate text-sm font-semibold leading-tight">rCodex</span>
              </div>
            </div>
            <SidebarTrigger
              data-desktop-header-trigger="true"
              aria-label={sidebarOpen ? "收起导航栏" : "展开导航栏"}
              title={sidebarOpen ? "收起导航栏" : "展开导航栏"}
              className="size-7 shrink-0 text-sidebar-foreground/75 hover:text-sidebar-foreground"
            />
          </div>
        </SidebarHeader>

        <SidebarContent data-desktop-sidebar-content="true" className="md:px-2.5" onMouseLeave={() => setHoveredNavId(null)}>
          <div className="px-2.5 pt-2 pb-1 group-data-[collapsible=icon]:px-2">
            <LauncherSidebarButton
              active={activeView === "launcher"}
              collapsed={isIconCollapsed}
              onClick={() => onSelectView("launcher")}
            />
          </div>
          <NeedsEntry />
          {navGroups.map((group, idx) => {
            const isCollapsible = COLLAPSIBLE_GROUP_IDS.has(group.id)
            const hasActiveItem = group.items.some((item) => item.id === activeView)
            const isGroupExpanded =
              isIconCollapsed || !isCollapsible || hasActiveItem || (groupOpenMap[group.id] ?? true)
            const groupAlertCount = group.items.reduce((sum, item) => sum + (item.badge || 0), 0)
            const hasGroupDot =
              groupAlertCount > 0 || group.items.some((item) => Boolean(item.dot))
            const groupDotTone =
              groupAlertCount > 0 || group.items.some((item) => item.dot && item.dotTone === "warning")
                ? "bg-warning-foreground"
                : group.items.some((item) => item.dot && item.dotTone === "destructive")
                  ? "bg-destructive"
                  : group.items.some((item) => item.dot && item.dotTone === "primary")
                    ? "bg-primary"
                    : "bg-[var(--brand-dot)]"
            return (
            <React.Fragment key={group.id}>
              {idx > 0 && (
                <SidebarSeparator className="my-1.5 hidden group-data-[collapsible=icon]:block" />
              )}
              <SidebarGroup
                data-desktop-first-group={idx === 0 ? "true" : undefined}
                className={`px-2.5 py-0.5 group-data-[collapsible=icon]:px-2 ${idx > 0 ? "mt-5 group-data-[collapsible=icon]:mt-0" : ""}`}
              >
                {idx === 0 ? (
                  <div data-desktop-workspace-row="true" className="mb-1 group-data-[collapsible=icon]:mb-0 group-data-[collapsible=icon]:hidden">
                    <SidebarGroupLabel className="h-6 px-2 text-xs font-medium tracking-[0.01em] text-muted-foreground">
                      {group.label}
                    </SidebarGroupLabel>
                    <SidebarTrigger
                      data-desktop-workspace-trigger="true"
                      aria-label={sidebarOpen ? "收起导航栏" : "展开导航栏"}
                      title={sidebarOpen ? "收起导航栏" : "展开导航栏"}
                      className="hidden size-6 shrink-0 text-sidebar-foreground/50 hover:text-sidebar-foreground [&>svg]:size-3.5"
                    />
                  </div>
                ) : isCollapsible ? (
                  <button
                    type="button"
                    aria-expanded={isGroupExpanded}
                    onClick={() => toggleNavGroup(group.id)}
                    className="mb-1 flex h-6 w-full cursor-pointer items-center justify-between gap-1.5 rounded-md px-2 text-left text-xs font-medium tracking-[0.01em] text-muted-foreground outline-hidden transition-colors duration-[var(--rc-motion-micro)] hover:bg-foreground/[0.03] hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:hidden motion-reduce:transition-none"
                  >
                    <span className="flex min-w-0 items-center gap-1">
                      <ChevronRightIcon
                        className={`size-3 shrink-0 text-muted-meta transition-transform duration-[var(--rc-motion-fast)] ease-[var(--rc-ease-out)] motion-reduce:transition-none ${isGroupExpanded ? "rotate-90" : ""}`}
                      />
                      <span className="truncate">{group.label}</span>
                    </span>
                    {!isGroupExpanded && (
                      <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                        {hasGroupDot && (
                          <span aria-hidden="true" className={`size-1.5 rounded-full ${groupDotTone}`} />
                        )}
                        <span className="font-mono text-xs font-normal text-muted-foreground">
                          {groupAlertCount > 0 ? groupAlertCount : group.items.length}
                        </span>
                      </span>
                    )}
                  </button>
                ) : (
                  <SidebarGroupLabel className="mb-1 h-6 px-2 text-xs font-medium tracking-[0.01em] text-muted-foreground">
                    {group.label}
                  </SidebarGroupLabel>
                )}
                <SidebarGroupContent
                  className={isCollapsible && !isIconCollapsed ? "rc-bg-collapse" : undefined}
                  data-open={isCollapsible && !isIconCollapsed ? (isGroupExpanded ? "true" : "false") : undefined}
                >
                  <div
                    className={isCollapsible && !isIconCollapsed ? "rc-bg-collapse-inner" : undefined}
                    inert={isCollapsible && !isIconCollapsed && !isGroupExpanded ? true : undefined}
                  >
                  <SidebarMenu>
                    {group.items.map((item) => {
                      const Icon = item.icon
                      const isNavActive = activeView === item.id
                      const isNavHovered = hoveredNavId === item.id && !isNavActive
                      const hasIndicator = Boolean(item.badge || item.dot)
                      const dotColorClass =
                        item.dotTone === "primary"
                          ? "bg-primary"
                          : item.dotTone === "info"
                            ? "bg-[var(--brand-dot)]"
                            : item.dotTone === "destructive"
                              ? "bg-destructive"
                              : "bg-warning-foreground"
                      const dotClassName = item.badge
                        ? "bg-warning-foreground"
                        : `${dotColorClass}${item.dotPulse ? " animate-pulse motion-reduce:animate-none" : ""}`
                      const tooltipText = item.badge
                        ? `${item.label}（${item.badge}）`
                        : item.dotTooltip || item.label
                      return (
                        <SidebarMenuItem
                          key={item.id}
                          onMouseEnter={() => setHoveredNavId(item.id)}
                        >
                          <SidebarMenuButton
                            isActive={isNavActive}
                            data-nav-motion="true"
                            tooltip={tooltipText}
                            title={!isIconCollapsed && item.dot && item.dotTooltip ? item.dotTooltip : undefined}
                            aria-label={item.dot && item.dotTooltip ? item.dotTooltip : item.label}
                            onClick={() => onSelectView(item.id)}
                            className={cn("relative isolate overflow-visible group-data-[collapsible=icon]:overflow-hidden data-active:bg-transparent data-active:shadow-none", !shouldReduceMotion && "hover:bg-transparent dark:hover:bg-transparent")}
                          >
                            <NavMotionPills active={isNavActive} hovered={isNavHovered} reducedMotion={shouldReduceMotion} />
                            <Icon />
                            <span className="truncate group-data-[collapsible=icon]:hidden">
                              {item.label}
                            </span>
                            {hasIndicator ? (
                              <span
                                aria-hidden="true"
                                className={`pointer-events-none absolute top-1 right-1 hidden size-2 rounded-full ${dotClassName} group-data-[collapsible=icon]:inline-flex`}
                              />
                            ) : null}
                          </SidebarMenuButton>
                          {item.badge ? (
                            <SidebarMenuBadge className="bg-warning-soft text-warning-foreground tabular-nums">
                              {item.badge}
                            </SidebarMenuBadge>
                          ) : item.dot ? (
                            <SidebarMenuBadge className="bg-transparent px-1.5">
                              <span
                                aria-label={item.dotAriaLabel || "有可用更新"}
                                className={`size-1.5 rounded-full ${dotColorClass}${item.dotPulse ? " animate-pulse motion-reduce:animate-none" : ""}`}
                              />
                            </SidebarMenuBadge>
                          ) : null}
                        </SidebarMenuItem>
                      )
                    })}
                  </SidebarMenu>
                  </div>
                </SidebarGroupContent>
              </SidebarGroup>
            </React.Fragment>
            )
          })}

          {pagePanels && pagePanels.length > 0 && onSelectPluginPage && (
            <>
              <SidebarSeparator className="my-1 hidden group-data-[collapsible=icon]:block" />
              <SidebarGroup className="px-2.5 py-1 group-data-[collapsible=icon]:px-2">
                <SidebarGroupLabel className="h-6 px-2 text-xs font-medium tracking-[0.01em] text-muted-foreground">
                  扩展工具
                </SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {pagePanels.slice(0, 3).map((panelItem) => {
                      const iconOnly = panelItem.displayMode === "icon-only"
                      const pluginNavId = `plugin:${panelItem.key}`
                      const isPluginActive =
                        activeView === "plugin-page" &&
                        activePluginPageKey === panelItem.key
                      const isPluginHovered = hoveredNavId === pluginNavId && !isPluginActive
                      return (
                        <SidebarMenuItem
                          key={panelItem.key}
                          onMouseEnter={() => setHoveredNavId(pluginNavId)}
                        >
                          <SidebarMenuButton
                            isActive={isPluginActive}
                            data-nav-motion="true"
                            tooltip={`${panelItem.title} · ${panelItem.pluginName}`}
                            onClick={() => onSelectPluginPage(panelItem.key)}
                            className={cn("relative isolate overflow-visible group-data-[collapsible=icon]:overflow-hidden data-active:bg-transparent data-active:shadow-none", !shouldReduceMotion && "hover:bg-transparent dark:hover:bg-transparent")}
                          >
                            <NavMotionPills active={isPluginActive} hovered={isPluginHovered} reducedMotion={shouldReduceMotion} />
                            <PluginSlotIcon
                              logo={panelItem.logoSrc}
                              icon={panelItem.icon || "app-window"}
                            />
                            {!iconOnly && (
                              <span className="truncate group-data-[collapsible=icon]:hidden">
                                {panelItem.title}
                              </span>
                            )}
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      )
                    })}
                    {pagePanels.length > 3 && (() => {
                      const morePluginActive =
                        activeView === "plugin-page" &&
                        pagePanels.slice(3).some((p) => p.key === activePluginPageKey)
                      const morePluginHovered = hoveredNavId === "plugin:more" && !morePluginActive
                      return (
                      <SidebarMenuItem onMouseEnter={() => setHoveredNavId("plugin:more")}>
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <SidebarMenuButton
                                isActive={morePluginActive}
                                data-nav-motion="true"
                                tooltip="更多工具"
                                className={cn("relative isolate overflow-visible group-data-[collapsible=icon]:overflow-hidden data-active:bg-transparent data-active:shadow-none", !shouldReduceMotion && "hover:bg-transparent dark:hover:bg-transparent")}
                              />
                            }
                          >
                            <NavMotionPills active={morePluginActive} hovered={morePluginHovered} reducedMotion={shouldReduceMotion} />
                            <MoreHorizontalIcon />
                            <span className="truncate group-data-[collapsible=icon]:hidden">
                              更多工具
                            </span>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent side="right" align="end" className="min-w-44">
                            {pagePanels.slice(3).map((panelItem) => (
                              <DropdownMenuItem
                                key={panelItem.key}
                                onClick={() => onSelectPluginPage(panelItem.key)}
                              >
                                <PluginSlotIcon
                                  logo={panelItem.logoSrc}
                                  icon={panelItem.icon || "app-window"}
                                />
                                <span className="truncate">{panelItem.title}</span>
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </SidebarMenuItem>
                      )
                    })()}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            </>
          )}
        </SidebarContent>

        {/* 底部入口：瘦身为 2 行（软底快速跳转 + 个人名片与状态/偏好紧凑双图标同行） */}
        <SidebarFooter className="rail-foot gap-1.5 px-2.5 pt-2 pb-3 md:px-5 md:group-data-[collapsible=icon]:px-[18px]">
          <SidebarFooterPluginTriggers />
          <SidebarMenu className="gap-1.5">
            {onOpenCommandPalette && (
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="搜索页面或命令 (⌘K / Ctrl+K)"
                  onClick={onOpenCommandPalette}
                  className="bg-foreground/[0.04] hover:bg-foreground/[0.07] dark:bg-white/[0.05] dark:hover:bg-white/[0.08] group-data-[collapsible=icon]:bg-transparent"
                >
                  <SearchIcon />
                  <span className="flex-1 truncate text-xs group-data-[collapsible=icon]:hidden">
                    快速跳转
                  </span>
                  <kbd className="rounded bg-card/80 px-1.5 py-0.5 font-mono text-[10px] text-sidebar-foreground/65 dark:bg-white/[0.08] group-data-[collapsible=icon]:hidden">
                    ⌘K
                  </kbd>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
            <SidebarMenuItem>
              <div className="flex items-center gap-1 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:gap-1">
                <SidebarMenuButton
                  size="lg"
                  isActive={activeView === "system"}
                  tooltip={`${displayName}（@${accountUsername}）`}
                  onClick={() => (onOpenAccount ? onOpenAccount() : onSelectView("system"))}
                  className="h-auto min-w-0 flex-1 py-1.5 group-data-[collapsible=icon]:flex-none"
                >
                  <AccountUserAvatar size="sm" title={displayName} />
                  <div className="flex min-w-0 flex-1 flex-col text-left leading-tight group-data-[collapsible=icon]:hidden">
                    <span className="truncate text-xs font-medium text-sidebar-foreground">
                      {displayName}
                    </span>
                    <span className="truncate font-mono text-xs text-muted-meta">
                      @{accountUsername}
                    </span>
                  </div>
                </SidebarMenuButton>
                <div className="flex shrink-0 items-center gap-0.5 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:gap-0.5">
                  <HealthQuotaPopover gatewayVersion={gatewayVersion} compact={!isIconCollapsed} />
                  <PreferencesPopover
                    soundEnabled={soundEnabled}
                    onToggleSound={onToggleSound}
                    showQuotaBar={isQuotaBarVisible}
                    onToggleQuotaBar={() => {
                      const next = !isQuotaBarVisible
                      setQuotaBarVisible(next)
                      onToggleQuotaBar?.()
                      try {
                        window.localStorage.setItem("rcodexConsoleQuotaBar", next ? "1" : "0")
                      } catch {
                        // 忽略存储异常
                      }
                      window.dispatchEvent(
                        new CustomEvent("rcodex:quota-bar-change", { detail: { visible: next } })
                      )
                    }}
                    onOpenAppearance={() => {
                      onSelectView("system")
                      window.location.hash = "#system/appearance"
                    }}
                    trigger={
                      !isIconCollapsed ? (
                        <button
                          type="button"
                          title="外观偏好"
                          aria-label="外观偏好"
                          className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-[var(--rc-radius-shell-item)] text-sidebar-foreground/75 outline-hidden transition-colors duration-[var(--rc-motion-micro)] hover:bg-foreground/[0.05] hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring motion-reduce:transition-none"
                        >
                          <SlidersIcon className="size-4" />
                        </button>
                      ) : undefined
                    }
                  />
                </div>
              </div>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <BuiltinToolSlot slot="dev.sidebar.nav" activeShell="dev" />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
        <SidebarRail />
        </>
        )}
        </AppShellSidebarState>
        </Sidebar>

        <SidebarInset className="min-h-0 min-w-0 overflow-hidden bg-background">
          <div className="rc-header-fade flex h-[52px] shrink-0 items-center justify-between gap-2 px-3 md:hidden">
            <div className="flex min-w-0 items-center gap-1.5">
              <SidebarTrigger
                aria-label="打开导航菜单"
                title="打开导航菜单"
                className="-ml-1.5 size-11 shrink-0 text-foreground"
              />
              <RcLogoAvatar size="sm" title="rCodex" className="size-6 rounded-md" />
              <span className="truncate text-[14.5px] font-semibold tracking-[-0.01em] text-foreground">
                rCodex
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <LauncherMobileHeaderButton
                active={activeView === "launcher"}
                onClick={() => onSelectView("launcher")}
              />
              <NeedsEntry compact />
            </div>
          </div>
          <ActiveRemoteNodeBanner />
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
        </SidebarInset>
      </div>
      <ConsoleErrorBoundary
        scope="chrome"
        variant="compact"
        resetKeys={[activeView]}
        className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 bg-muted/60 px-3 py-1 text-xs text-muted-foreground"
      >
        <AppStatusBar enabled={isQuotaBarVisible} />
      </ConsoleErrorBoundary>
    </SidebarProvider></GlobalNeedsInputDrawer>
  )
}
