import * as React from "react"
import { BrainCircuitIcon, Trash2Icon } from "lucide-react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { BuiltinCapabilityPluginsSection } from "@/components/plugins/builtin-capability-plugins-section"
import type { BuiltinCapabilityPluginId } from "@/shells/builtin-plugin-registry"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import {
  fetchOfficeMonthlyUsage,
  updateOfficePreferences,
  type OfficeMonthlyUsage,
} from "@/office/office-api"
import { OfficeDefaultModelBar } from "@/office/office-default-model-bar"
import { ConsoleViewBoundary } from "@/components/console-error-boundary"
import { Spinner } from "@/components/ui/spinner"
import { lazyWithRecovery } from "@/lib/console-recovery"
import { memoryV2Api } from "@/lib/memory-api"
import { pluginsApi, type PluginView } from "@/lib/plugins-api"
import {
  invalidateProviderCatalog,
  refreshModelCatalogIfStale,
} from "@/lib/provider-catalog-store"
import { skillCenterApi, type SkillCenterSkillView } from "@/lib/skill-center-api"
import { cn } from "@/lib/utils"
import { TrailSegmented } from "@/components/ui/trail-segmented"
import type { SettingsModelsSubTab } from "@/components/settings/settings-registry"

// 懒加载复用成熟模型服务管理视图，不增加 /office 首屏入口包体积
const LazyProvidersView = lazyWithRecovery(() =>
  import("@/views/providers-view").then((m) => ({ default: m.ProvidersView }))
)

/* -------------------------------------------------------------------------- */
/* 1. 模型与用量（办公态专属：顶部 2 枚分段胶囊「模型服务 / 用量与预算」）         */
/* -------------------------------------------------------------------------- */

export function OfficeModelsUsagePanel({
  subTab,
  onSubTabChange,
  initialProviderFilter,
  onOpenVoiceSettings,
}: {
  subTab: SettingsModelsSubTab
  onSubTabChange: (tab: SettingsModelsSubTab) => void
  initialProviderFilter?: "all" | "voice" | "enabled"
  onOpenVoiceSettings?: () => void
}) {
  const handleProvidersChanged = React.useCallback(() => {
    invalidateProviderCatalog({ refetch: true })
    void refreshModelCatalogIfStale()
  }, [])

  return (
    <div className="flex flex-col gap-4">
      <TrailSegmented<SettingsModelsSubTab>
        value={subTab}
        onValueChange={onSubTabChange}
        aria-label="模型与用量分段"
        layoutId="office-settings-models-subtab"
        options={[
          { value: "providers", label: "模型服务" },
          { value: "usage", label: "用量与预算" },
        ]}
        className="w-fit"
        itemClassName="px-3.5 max-sm:min-h-[44px]"
      />

      {subTab === "providers" ? (
        <div
          data-settings-anchor="office-models"
          className="flex min-h-[560px] flex-col overflow-hidden rounded-2xl"
        >
          <OfficeDefaultModelBar />
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl">
            <ConsoleViewBoundary
              fallback={
                <div className="flex min-h-[320px] flex-1 items-center justify-center">
                  <Spinner className="size-5 text-muted-foreground" />
                </div>
              }
            >
              <LazyProvidersView
                officeMode
                initialFilter={initialProviderFilter}
                onOpenVoiceSettings={onOpenVoiceSettings}
                onProvidersChanged={handleProvidersChanged}
              />
            </ConsoleViewBoundary>
          </div>
        </div>
      ) : (
        <div data-settings-anchor="office-usage" className="rounded-2xl">
          <OfficeUsagePanel />
        </div>
      )}
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 2. 技能与插件（已彻底移除双 UI 与风格包，仅保留内置工具 + 技能 + 扩展插件）    */
/* -------------------------------------------------------------------------- */

export function OfficeSkillsPanel({
  onOpenVoiceSettings,
  onOpenLocalFolders,
  onSummaryChange,
}: {
  onOpenVoiceSettings?: () => void
  onOpenLocalFolders?: () => void
  onSummaryChange?: (summary: string) => void
} = {}) {
  const [skills, setSkills] = React.useState<SkillCenterSkillView[]>([])
  const [plugins, setPlugins] = React.useState<PluginView[]>([])
  const [loading, setLoading] = React.useState(true)
  const onSummaryChangeRef = React.useRef(onSummaryChange)
  React.useLayoutEffect(() => { onSummaryChangeRef.current = onSummaryChange })

  React.useEffect(() => {
    let alive = true
    void Promise.all([
      skillCenterApi.listSkills().catch(() => ({ items: [] as SkillCenterSkillView[] })),
      pluginsApi.list().catch(() => ({ plugins: [] as PluginView[] })),
    ])
      .then(([skillResp, pluginResp]) => {
        if (!alive) return
        setSkills(Array.isArray(skillResp.items) ? skillResp.items : [])
        setPlugins(Array.isArray(pluginResp.plugins) ? pluginResp.plugins : [])
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  const enabledSkillsCount = React.useMemo(
    () => skills.filter((s) => s.enabled).length,
    [skills]
  )

  React.useEffect(() => {
    if (loading) return
    onSummaryChangeRef.current?.(
      skills.length > 0 ? `已启用 ${enabledSkillsCount} / ${skills.length}` : `已安装 ${plugins.length}`
    )
  }, [enabledSkillsCount, loading, plugins.length, skills.length])

  const toggleSkill = async (skill: SkillCenterSkillView, checked: boolean) => {
    if (skill.readonly) {
      toast.add({ title: "内置只读技能暂不支持停用", type: "info" })
      return
    }
    setSkills((prev) => prev.map((s) => (s.id === skill.id ? { ...s, enabled: checked } : s)))
    try {
      await skillCenterApi.updateSkill(skill.id, { enabled: checked })
      toast.add({ title: checked ? "已启用技能" : "已停用技能", type: "info" })
    } catch {
      setSkills((prev) => prev.map((s) => (s.id === skill.id ? { ...s, enabled: !checked } : s)))
      toast.add({ title: "更新技能状态失败，请稍后重试", type: "warning" })
    }
  }

  const handleCapabilityQuickAction = (pluginId: BuiltinCapabilityPluginId) => {
    if (pluginId === "builtin.office-voice") {
      onOpenVoiceSettings?.()
    } else if (pluginId === "builtin.office-local-folders") {
      onOpenLocalFolders?.()
    }
  }

  return (
    <div data-settings-anchor="office-skills" className="flex flex-col gap-6 rounded-2xl">
      <BuiltinCapabilityPluginsSection
        variant="office"
        onQuickAction={handleCapabilityQuickAction}
      />

      <div className="flex flex-col gap-4">
        <h3 className="px-1 text-xs font-medium text-[var(--office-fg-muted)]">扩展与通道</h3>
        <section className="office-card-surface overflow-hidden rounded-2xl">
          <div className="flex items-center justify-between gap-2 px-5 py-4">
            <h4 className="text-sm font-semibold text-[var(--office-fg)]">技能</h4>
            {!loading && skills.length > 0 && (
              <span className="inline-flex items-center rounded-full bg-[var(--office-muted)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--office-fg-secondary)] tabular-nums">
                已启用 {enabledSkillsCount} / {skills.length}
              </span>
            )}
          </div>
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--office-fg-muted)]">
              <Spinner className="size-4" />
              <span>正在加载技能列表…</span>
            </div>
          ) : skills.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-[var(--office-fg-muted)]">
              暂未安装技能
            </div>
          ) : (
            <div className="">
              {skills.map((skill) => (
                <div key={skill.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[var(--office-fg)]">
                      {skill.name}
                    </div>
                    {skill.description && (
                      <div className="mt-0.5 line-clamp-2 text-xs text-[var(--office-fg-muted)]">
                        {skill.description}
                      </div>
                    )}
                  </div>
                  <Switch
                    checked={skill.enabled}
                    disabled={skill.readonly}
                    onCheckedChange={(checked) => void toggleSkill(skill, Boolean(checked))}
                    aria-label={`${skill.enabled ? "停用" : "启用"}${skill.name}`}
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="office-card-surface overflow-hidden rounded-2xl">
          <div className="flex items-center justify-between gap-2 px-5 py-4">
            <h4 className="text-sm font-semibold text-[var(--office-fg)]">扩展插件</h4>
            {!loading && plugins.length > 0 && (
              <span className="inline-flex items-center rounded-full bg-[var(--office-muted)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--office-fg-secondary)] tabular-nums">
                已安装 {plugins.length}
              </span>
            )}
          </div>
          {plugins.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-[var(--office-fg-muted)]">
              暂未安装扩展插件
            </div>
          ) : (
            <div className="">
              {plugins.map((plugin) => (
                <div key={plugin.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[var(--office-fg)]">
                      {plugin.name}
                    </div>
                    {plugin.description && (
                      <div className="mt-0.5 line-clamp-2 text-xs text-[var(--office-fg-muted)]">
                        {plugin.description}
                      </div>
                    )}
                  </div>
                  {plugin.version && (
                    <span className="shrink-0 font-mono text-[11px] text-[var(--office-fg-muted)]">
                      v{plugin.version}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 3. 记忆与习惯（全量直连真实 /memory/v2/entries API）                          */
/* -------------------------------------------------------------------------- */

interface OfficeMemoryItem {
  id: string
  version: number
  text: string
  source: string
}

const MEMORY_STARTER_CAPSULES = [
  "汇报结论尽量控制在 3 点以内",
  "涉及金额统一保留两位小数",
  "先列大纲确认后再写全文",
] as const

export function OfficeMemoryPanel({
  onSummaryChange,
}: {
  onSummaryChange?: (summary: string) => void
} = {}) {
  const [memories, setMemories] = React.useState<OfficeMemoryItem[]>([])
  const [loading, setLoading] = React.useState(true)
  const [query, setQuery] = React.useState("")
  const [draft, setDraft] = React.useState("")
  const [saving, setSaving] = React.useState(false)
  const [pendingDelete, setPendingDelete] = React.useState<OfficeMemoryItem | null>(null)
  const draftInputRef = React.useRef<HTMLInputElement>(null)
  const onSummaryChangeRef = React.useRef(onSummaryChange)
  React.useLayoutEffect(() => { onSummaryChangeRef.current = onSummaryChange })

  const loadMemories = React.useCallback(async () => {
    setLoading(true)
    try {
      const resp = await memoryV2Api.listEntries({
        scope: "all",
        query: query.trim() || undefined,
        limit: 50,
      })
      setMemories(
        (resp.items ?? []).map((entry) => ({
          id: entry.id,
          version: entry.version,
          text: entry.abstract || entry.title,
          source: entry.pinned ? "置顶记忆" : "已保存偏好",
        }))
      )
    } catch {
      setMemories([])
    } finally {
      setLoading(false)
    }
  }, [query])

  React.useEffect(() => {
    void loadMemories()
  }, [loadMemories])

  React.useEffect(() => {
    if (loading || query.trim()) return
    onSummaryChangeRef.current?.(
      memories.length > 0 ? `已记住 ${memories.length} 条` : "暂未记住偏好"
    )
  }, [loading, memories.length, query])

  const handleAdd = async () => {
    const clean = draft.trim()
    if (!clean) return
    setSaving(true)
    try {
      const res = await memoryV2Api.createEntry({
        title: clean.slice(0, 32),
        content: clean,
        scope: "user",
      })
      if (res.entry) {
        setDraft("")
        toast.add({ title: "已记住这条偏好", type: "success" })
        await loadMemories()
      } else {
        toast.add({ title: "保存未完成，请稍后重试", type: "warning" })
      }
    } catch {
      toast.add({ title: "保存偏好失败，请检查连接后重试", type: "warning" })
    } finally {
      setSaving(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return
    const target = pendingDelete
    setPendingDelete(null)
    try {
      await memoryV2Api.forgetEntry(target.id, { version: target.version })
      setMemories((prev) => prev.filter((m) => m.id !== target.id))
      toast.add({ title: "已删除该偏好", type: "info" })
    } catch {
      toast.add({ title: "删除失败，请稍后重试", type: "warning" })
    }
  }

  return (
    <div data-settings-anchor="office-memory" className="flex flex-col gap-5 rounded-2xl">
      <section className="office-card-surface flex flex-col gap-3 rounded-2xl p-5">
        <h3 className="text-sm font-semibold text-[var(--office-fg)]">我的工作习惯</h3>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索已记住的偏好…"
          className="h-9 rounded-[10px] bg-[var(--office-muted)] px-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] max-sm:min-h-[44px]"
        />
        <div className="flex items-center gap-2">
          <input
            ref={draftInputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleAdd()
            }}
            placeholder="新增一条偏好，例如：汇报结论尽量控制在 3 点以内"
            className="h-9 flex-1 rounded-[10px] bg-[var(--office-muted)] px-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] max-sm:min-h-[44px]"
          />
          <button
            type="button"
            disabled={saving || !draft.trim()}
            onClick={() => void handleAdd()}
            className="inline-flex h-9 items-center justify-center rounded-full bg-[var(--office-primary)] px-4 text-xs font-semibold text-[var(--office-primary-fg)] disabled:opacity-45 max-sm:min-h-[44px]"
          >
            {saving ? "保存中…" : "记住"}
          </button>
        </div>

        <div className="overflow-hidden rounded-xl bg-[var(--office-muted)]">
          {loading ? (
            <div className="flex items-center justify-center gap-2 px-4 py-6 text-xs text-[var(--office-fg-muted)]">
              <Spinner className="size-4" />
              <span>正在读取偏好记忆…</span>
            </div>
          ) : memories.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-4 py-7 text-center">
              <span className="flex size-10 items-center justify-center rounded-xl bg-[var(--office-card)] text-[var(--office-fg-secondary)]">
                <BrainCircuitIcon className="size-5" aria-hidden="true" />
              </span>
              <span className="text-[13px] font-medium text-[var(--office-fg)]">
                还没记住任何工作习惯
              </span>
              {!query.trim() && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">
                  {MEMORY_STARTER_CAPSULES.map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => {
                        setDraft(sample)
                        draftInputRef.current?.focus()
                      }}
                      className="rounded-full bg-[var(--office-card)] px-3 py-1.5 text-xs text-[var(--office-fg-secondary)] transition-colors hover:bg-[var(--office-hover)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            memories.map((item) => (
              <div key={item.id} className="flex items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <div className="text-[13px] leading-relaxed text-[var(--office-fg)]">
                    {item.text}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--office-fg-muted)]">
                    {item.source}
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="删除偏好"
                  onClick={() => setPendingDelete(item)}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-[var(--office-fg-muted)] hover:bg-[var(--destructive-soft)] hover:text-[var(--destructive-foreground)] max-sm:min-h-[44px] max-sm:min-w-[44px]"
                >
                  <Trash2Icon className="size-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </section>

      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除这条偏好？</AlertDialogTitle>
            <AlertDialogDescription>{pendingDelete?.text}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="office-danger-solid hover:opacity-90"
              onClick={() => void handleConfirmDelete()}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* 4. 用量与费用                                                                */
/* -------------------------------------------------------------------------- */

export function OfficeUsagePanel() {
  const [usage, setUsage] = React.useState<OfficeMonthlyUsage>({
    month: new Date().toISOString().slice(0, 7),
    llmCostCny: 0,
    voiceCostCny: 0,
    imageCostCny: 0,
    totalCostCny: 0,
    softBudgetCny: 100,
    budgetState: "normal",
  })

  const [budgetDraft, setBudgetDraft] = React.useState("100")

  React.useEffect(() => {
    let active = true
    void fetchOfficeMonthlyUsage().then((data) => {
      if (active && data) {
        setUsage(data)
        setBudgetDraft(String(data.softBudgetCny ?? 100))
      }
    })
    return () => {
      active = false
    }
  }, [])

  const commitBudget = () => {
    const parsed = Number(budgetDraft.trim())
    const next = Number.isFinite(parsed) && parsed >= 10 ? Math.round(parsed) : 100
    setBudgetDraft(String(next))
    setUsage((prev) => ({ ...prev, softBudgetCny: next }))
    void updateOfficePreferences({ softBudgetCny: next })
      .then(() => toast.add({ title: `月度提醒线已更新为 ¥${next}`, type: "success" }))
      .catch(() => toast.add({ title: "保存预算提醒线失败", type: "warning" }))
  }

  const budgetLimit = usage.softBudgetCny ?? 100
  const ratio = budgetLimit > 0 ? Math.min(1, Math.max(0, usage.totalCostCny / budgetLimit)) : 0
  const isWarn = usage.budgetState !== "normal" || ratio >= 0.8

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          { label: "智能对话", value: usage.llmCostCny },
          { label: "语音识别与播报", value: usage.voiceCostCny },
          { label: "商业生图与修图", value: usage.imageCostCny },
        ].map((kpi) => (
          <div key={kpi.label} className="office-card-surface rounded-2xl p-4">
            <div className="text-xs text-[var(--office-fg-muted)]">{kpi.label}</div>
            <div className="mt-1.5 text-2xl font-semibold text-[var(--office-fg)] tabular-nums">
              ¥{kpi.value.toFixed(2)}
            </div>
          </div>
        ))}
      </div>

      <section className="office-card-surface flex flex-col gap-3 rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--office-fg)]">月度软预算提醒</h3>
            <p className="mt-0.5 text-xs text-[var(--office-fg-muted)]">
              达到 80% 时轻提醒，不影响继续正常办公
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs text-[var(--office-fg-secondary)]">
            <span>提醒线（元）</span>
            <input
              type="text"
              inputMode="numeric"
              value={budgetDraft}
              onChange={(e) => setBudgetDraft(e.target.value.replace(/[^\d]/g, ""))}
              onBlur={commitBudget}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitBudget()
              }}
              className="h-8 w-24 rounded-[var(--radius-lg)] bg-[var(--input-bg)] px-2.5 text-right text-xs shadow-[var(--rc-elev-input)] tabular-nums outline-none transition-[background-color,box-shadow] duration-[var(--rc-motion-micro)] motion-reduce:transition-none focus-visible:shadow-[var(--rc-elev-input-focus)] max-sm:min-h-[44px]"
            />
          </label>
        </div>

        <div className="h-[7px] w-full overflow-hidden rounded-full bg-[var(--office-muted)]">
          <div
            className={cn(
              "h-full origin-left rounded-full transition-transform duration-200 ease-out",
              isWarn ? "bg-[var(--warning)]" : "bg-[var(--office-primary)]"
            )}
            style={{ transform: `scaleX(${ratio})` }}
          />
        </div>
        <div className="flex items-center justify-between text-xs text-[var(--office-fg-muted)] tabular-nums">
          <span>
            {usage.month} 累计：¥{usage.totalCostCny.toFixed(2)}
          </span>
          <span>¥{budgetLimit.toFixed(2)}</span>
        </div>
      </section>
    </div>
  )
}
