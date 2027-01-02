import * as React from "react"
import { ConsoleViewBoundary } from "@/components/console-error-boundary"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { SidebarProvider } from "@/components/ui/sidebar"
import { NumberFlowMetric } from "@/components/ui/motion/number-flow-metric"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { lazyWithRecovery } from "@/lib/console-recovery"
import { consoleRealtime } from "@/lib/console-realtime"
import { gatewayApi, type BotGroup, type TaskBot } from "@/lib/gateway-api"
import {
  OFFICE_TASKBOT_PREVIEW_MAX_BYTES,
  sanitizeOfficePreviewErrorMessage,
  type OfficeTaskBotFilePreviewRequest,
} from "@/lib/office-taskbot-preview-helpers"
import { fileToBase64 } from "@/office/office-attachments"
import type { OfficeTagCount } from "@/office/office-api"
import type {
  OfficeBriefingQuote,
  OfficeDeliverableHandoffPayload,
} from "@/office/office-handoff-types"
import {
  importTaskBotFileToOfficeDeliverable,
  ingestOfficeDeliverable,
  updateOfficeDeliverableTags,
} from "@/office/office-sprint2-api"
import {
  mapDeliverableToPreviewTab,
  OfficeDeliverablePreviewStage,
  type OfficePreviewTabItem,
} from "@/office/preview/office-deliverable-preview-stage"
import { taskHtmlSource, type OfficeHtmlSource } from "@/lib/office-html-preview"
import { OfficeHtmlPreview } from "@/office/preview/office-html-preview"
import { invalidateOfficeMentionCache } from "@/office/use-office-deliverable-mention"
import type { OfficeSettingsSection } from "@/office/views/office-settings-view"
import { isBotPinned, type BotPin } from "@/lib/taskbot-pin"
import { cn } from "@/lib/utils"

// 按需懒加载复用完整生产级 TaskBotsView 与 TemplatesView（人才市场），绝不污染首屏入口包体
const LazyTaskBotsView = lazyWithRecovery(() =>
  import("@/views/taskbots-view").then((m) => ({ default: m.TaskBotsView }))
)
const LazyTemplatesView = lazyWithRecovery(() =>
  import("@/views/templates-view").then((m) => ({ default: m.TemplatesView }))
)

type TeamSubTab = "mine" | "market"

interface OfficeTeamViewProps {
  initialTab?: TeamSubTab
  initialBotId?: string
  initialFiles?: File[]
  initialQuote?: OfficeBriefingQuote | null
  onConsumeInitialBotId?: () => void
  onOpenEmployeeChat?: (botId: string) => void
  onOpenGroup: (groupId?: string) => void
  onOpenSettings?: (section: OfficeSettingsSection) => void
  onHandoff?: (payload: OfficeDeliverableHandoffPayload) => void
}

/**
 * 视图 F：数字员工（全高贴顶透底懒加载复用完整 TaskBotsView + TemplatesView 人才市场）。
 * - 完整保留人设、专属知识库、技能、模型分组、拟人头像、工作日志、1对1对话与市场聘用/发布；
 * - 支持办公模式「继续追问」引用条与成果库「交给数字员工继续改」预挂附件透传；
 * - 所有跳转回调平滑留在 /office 内部，绝不把用户甩回研发视角。
 */
export function OfficeTeamView({
  initialTab,
  initialBotId,
  initialFiles,
  initialQuote,
  onConsumeInitialBotId,
  onOpenEmployeeChat,
  onOpenGroup,
  onOpenSettings,
  onHandoff,
}: OfficeTeamViewProps) {
  const [tab, setTab] = React.useState<TeamSubTab>(initialTab ?? "mine")

  React.useEffect(() => {
    if (initialTab) setTab(initialTab)
  }, [initialTab])
  const [bots, setBots] = React.useState<TaskBot[]>([])
  const [groups, setGroups] = React.useState<BotGroup[]>([])
  const [loadingBots, setLoadingBots] = React.useState(true)
  const [dirtyRevision, setDirtyRevision] = React.useState(0)
  const [optimisticPins, setOptimisticPins] = React.useState<ReadonlyMap<string, BotPin>>(
    () => new Map()
  )
  const [pendingSelectBot, setPendingSelectBot] = React.useState<{
    botId: string
    missingSkills?: string[]
    initialFiles?: File[]
    initialQuote?: { title: string; content: string }
  } | null>(null)
  const [previewOpen, setPreviewOpen] = React.useState(false)
  const [previewLoading, setPreviewLoading] = React.useState(false)
  const [htmlSource, setHtmlSource] = React.useState<OfficeHtmlSource | null>(null)
  const [previewItem, setPreviewItem] = React.useState<OfficePreviewTabItem | null>(null)
  const [availableTags, setAvailableTags] = React.useState<OfficeTagCount[]>([])
  const previewReqSeqRef = React.useRef(0)
  const botsRef = React.useRef<TaskBot[]>([])
  React.useLayoutEffect(() => { botsRef.current = bots })

  const handleOpenOfficeFilePreview = React.useCallback(
    (req: OfficeTaskBotFilePreviewRequest) => {
      if (req.sizeBytes && req.sizeBytes > OFFICE_TASKBOT_PREVIEW_MAX_BYTES) {
        toast.add({
          title: "文件超出 20 MB 在线预览上限，请直接下载查看",
          type: "warning",
        })
        return
      }
      const seq = ++previewReqSeqRef.current
      const html = taskHtmlSource(req)
      setHtmlSource(html)
      if (html) {
        setPreviewOpen(false)
        return
      }
      setPreviewOpen(true)
      setPreviewLoading(true)
      setPreviewItem(null)
      void (async () => {
        try {
          let importedItem = null
          if (req.relativePath.trim()) {
            try {
              const res = await importTaskBotFileToOfficeDeliverable({
                botId: req.botId,
                scope: req.scope,
                relativePath: req.relativePath,
                displayName: req.displayName,
              })
              importedItem = res.item
            } catch (importErr) {
              if (!req.attachmentId) throw importErr
            }
          }
          if (!importedItem && req.attachmentId) {
            const blob = await gatewayApi.downloadTaskBotAttachment(req.botId, req.attachmentId)
            if (blob.size > OFFICE_TASKBOT_PREVIEW_MAX_BYTES) {
              throw new Error("文件超出 20 MB 在线预览上限，请直接下载查看")
            }
            const fileName = req.displayName?.trim() || "document"
            const base64 = await fileToBase64(new File([blob], fileName, { type: blob.type }))
            const botName = botsRef.current.find((b) => b.id === req.botId)?.name?.trim() || "数字员工"
            importedItem = await ingestOfficeDeliverable({
              fileName,
              displayTitle: fileName,
              contentBase64: base64,
              sessionId: `taskbot:${req.botId}`,
              sourceBotName: botName,
              originLabel: botName,
            })
          }
          if (seq !== previewReqSeqRef.current) return
          if (!importedItem) {
            throw new Error("未获取到文件预览信息，请稍后重试")
          }
          invalidateOfficeMentionCache()
          setPreviewItem(mapDeliverableToPreviewTab(importedItem))
        } catch (err) {
          if (seq !== previewReqSeqRef.current) return
          setPreviewOpen(false)
          toast.add({
            title: sanitizeOfficePreviewErrorMessage(err, "暂时无法在线预览该文件，请稍后重试"),
            type: "error",
          })
        } finally {
          if (seq === previewReqSeqRef.current) {
            setPreviewLoading(false)
          }
        }
      })()
    },
    []
  )

  const handleUpdatePreviewTags = React.useCallback(
    async (artifactId: string, nextTags: string[]) => {
      try {
        const res = await updateOfficeDeliverableTags(artifactId, nextTags)
        if (!res.ok) return
        setAvailableTags(res.availableTags)
        setPreviewItem((prev) =>
          prev && prev.id === artifactId ? { ...prev, projectTags: nextTags } : prev
        )
      } catch {
        toast.add({ title: "标签保存失败，请稍后重试", type: "error" })
      }
    },
    []
  )

  const refreshBots = React.useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) setLoadingBots(true)
    try {
      const resp = await gatewayApi.listTaskBots()
      setBots(Array.isArray(resp.bots) ? resp.bots : [])
    } catch {
      // 保留现有数据
    } finally {
      if (!options?.silent) setLoadingBots(false)
    }
  }, [])

  const refreshGroups = React.useCallback(async (_options?: { silent?: boolean }) => {
    void _options
    try {
      const resp = await gatewayApi.listBotGroups()
      setGroups(Array.isArray(resp.groups) ? resp.groups : [])
    } catch {
      // 忽略临时异常
    }
  }, [])

  React.useEffect(() => {
    void Promise.all([refreshBots(), refreshGroups()])
    return consoleRealtime.subscribe((msg) => {
      if (msg.type === "taskbot-update") {
        setDirtyRevision((v) => v + 1)
        void refreshBots({ silent: true })
      } else if (msg.type === "botgroup-update") {
        void refreshGroups({ silent: true })
      }
    })
  }, [refreshBots, refreshGroups])

  React.useEffect(() => {
    if (!initialBotId) return
    setTab("mine")
    setPendingSelectBot({
      botId: initialBotId,
      ...(initialFiles && initialFiles.length > 0 ? { initialFiles } : {}),
      ...(initialQuote ? { initialQuote: { title: initialQuote.title, content: initialQuote.content } } : {}),
    })
    onConsumeInitialBotId?.()
  }, [initialBotId, initialFiles, initialQuote, onConsumeInitialBotId])

  const handleTogglePin = React.useCallback(
    (bot: TaskBot) => {
      const nextPinned = !isBotPinned(bot)
      setOptimisticPins((prev) => {
        const next = new Map(prev)
        next.set(bot.id, {
          pinned: nextPinned,
          pinnedAt: nextPinned ? new Date().toISOString() : undefined,
        })
        return next
      })
      const req = nextPinned ? gatewayApi.pinTaskBot(bot.id) : gatewayApi.unpinTaskBot(bot.id)
      void req
        .then(() => refreshBots({ silent: true }))
        .finally(() => {
          setOptimisticPins((prev) => {
            const next = new Map(prev)
            next.delete(bot.id)
            return next
          })
        })
    },
    [refreshBots]
  )

  return (
    <div
      data-office-slot="office-team"
      style={
        {
          "--background": "var(--office-bg)",
          "--foreground": "var(--office-fg)",
          "--card": "var(--office-card)",
          "--card-foreground": "var(--office-fg)",
          "--popover": "var(--office-card)",
          "--popover-foreground": "var(--office-fg)",
          "--muted": "var(--office-muted)",
          "--muted-foreground": "var(--office-fg-muted)",
          "--secondary": "var(--office-secondary)",
          "--secondary-foreground": "var(--office-fg)",
          "--accent": "var(--office-muted)",
          "--accent-foreground": "var(--office-fg)",
          "--border": "var(--office-hairline)",
          "--input": "var(--office-hairline-strong)",
          "--sidebar": "var(--office-sidebar)",
          "--sidebar-foreground": "var(--office-fg)",
          "--sidebar-border": "var(--office-hairline)",
        } as React.CSSProperties
      }
      className="flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-[var(--office-bg)] text-[var(--office-fg)]"
    >
      {htmlSource && <OfficeHtmlPreview source={htmlSource} onClose={() => setHtmlSource(null)} />}
      {/* 极简顶部双标签栏（无套娃边框、零横向跳动） */}
      <div className="flex shrink-0 items-center gap-5 px-4 sm:px-7">
        {(
          [
            { id: "mine", label: "我的员工" },
            { id: "market", label: "人才市场" },
          ] as const
        ).map((item) => {
          const active = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.id)}
              className={cn(
                "relative inline-flex shrink-0 items-center gap-1.5 py-2.5 text-[13px] whitespace-nowrap transition-colors max-sm:min-h-[44px]",
                active
                  ? "font-semibold text-[var(--office-fg)]"
                  : "font-medium text-[var(--office-fg-muted)] hover:text-[var(--office-fg)]"
              )}
            >
              <span>{item.label}</span>
              {item.id === "mine" && bots.length > 0 && (
                <span className="rounded-full bg-[var(--office-muted)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--office-fg-secondary)] tabular-nums">
                  <NumberFlowMetric value={bots.length} />
                </span>
              )}
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute right-0 bottom-0 left-0 h-[2px] rounded-sm bg-[var(--office-vermilion)]"
                />
              )}
            </button>
          )
        })}
      </div>

      {/* 全高贴顶透底懒加载挂载生产级 TaskBotsView / TemplatesView（包裹 SidebarProvider 满足内置 SidebarTrigger 上下文） */}
      <SidebarProvider className="min-h-0 flex-1 flex-col overflow-hidden">
        {tab === "mine" ? (
          <ConsoleViewBoundary
            fallback={
              <div className="flex min-h-[300px] flex-1 items-center justify-center">
                <Spinner className="size-5 text-muted-foreground" />
              </div>
            }
          >
            <LazyTaskBotsView
              active
              bots={bots}
              groups={groups}
              loadingBots={loadingBots}
              onRefreshBots={refreshBots}
              onRefreshGroups={refreshGroups}
              optimisticPins={optimisticPins}
              onTogglePin={handleTogglePin}
              dirtyRevision={dirtyRevision}
              onOpenProviders={() => onOpenSettings?.("model")}
              onOpenSkills={() => onOpenSettings?.("skills")}
              onOpenTemplatesView={() => setTab("market")}
              onJumpToGroupMessage={(groupId) => onOpenGroup(groupId)}
              onOpenNewBotGroup={(groupId) => onOpenGroup(groupId)}
              pendingSelectBot={pendingSelectBot}
              onConsumePendingSelectBot={() => setPendingSelectBot(null)}
              onOpenOfficeFilePreview={handleOpenOfficeFilePreview}
              officeProfileOnly={Boolean(onOpenEmployeeChat)}
              onOpenExternalChat={onOpenEmployeeChat}
            />
          </ConsoleViewBoundary>
        ) : (
          <ConsoleViewBoundary
            fallback={
              <div className="flex min-h-[300px] flex-1 items-center justify-center">
                <Spinner className="size-5 text-muted-foreground" />
              </div>
            }
          >
            <LazyTemplatesView
              active
              defaultScope="office"
              bots={bots}
              groups={groups}
              onOpenProviders={() => onOpenSettings?.("model")}
              onRefreshGroups={refreshGroups}
              onRefreshBots={refreshBots}
              onAppliedBlueprintSelect={(groupId) => {
                void refreshGroups({ silent: true })
                onOpenGroup(groupId)
              }}
              onCreatedBotSelect={(botId, meta) => {
                void refreshBots({ silent: true })
                if (onOpenEmployeeChat) {
                  onOpenEmployeeChat(botId)
                  return
                }
                setTab("mine")
                setPendingSelectBot({ botId, missingSkills: meta?.missingSkills })
              }}
            />
          </ConsoleViewBoundary>
        )}
      </SidebarProvider>

      {/* 数字员工产出的办公文件高清预览抽屉（直接复用 OfficeDeliverablePreviewStage） */}
      <Sheet
        open={previewOpen}
        onOpenChange={(open) => {
          if (!open) {
            previewReqSeqRef.current += 1
            setPreviewOpen(false)
            setPreviewLoading(false)
            setPreviewItem(null)
          }
        }}
      >
        <SheetContent
          side="right"
          showCloseButton={false}
          className="flex w-full flex-col bg-[var(--office-bg)] p-4 text-[var(--office-fg)] sm:max-w-[760px]"
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{previewItem?.title || "文件预览"}</SheetTitle>
            <SheetDescription>预览与下载数字员工生成的文件</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <OfficeDeliverablePreviewStage
              items={previewItem ? [previewItem] : []}
              activeId={previewItem?.id ?? ""}
              loading={previewLoading}
              onSelectId={() => {}}
              onClose={() => {
                previewReqSeqRef.current += 1
                setPreviewOpen(false)
                setPreviewLoading(false)
                setPreviewItem(null)
              }}
              availableTags={availableTags}
              onUpdateTags={handleUpdatePreviewTags}
              onHandoff={(payload) => {
                setPreviewOpen(false)
                setPreviewItem(null)
                onHandoff?.(payload)
              }}
              onOpenChannelSettings={() => {
                setPreviewOpen(false)
                setPreviewItem(null)
                onOpenSettings?.("channels")
              }}
              className="min-h-0 flex-1"
            />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
