import * as React from "react"
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  MicIcon,
  PlusIcon,
  SearchIcon,
  Volume2Icon,
  XIcon,
} from "lucide-react"
import { ModelBrandIcon } from "@/components/model-brand-icon"
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  defaultProviderCatalogStore,
  refreshModelCatalogIfStale,
} from "@/lib/provider-catalog-store"
import { cn } from "@/lib/utils"
import {
  getVoiceProviderHealthReason,
  partitionVoiceModels,
  resolveSelectedVoiceProvider,
  type VoiceModelKind,
  type VoiceProviderEntry,
} from "@/office/voice/voice-provider-model-helpers"

interface SelectableRow {
  id: string
  type: "custom_query" | "saved_custom" | "provider_model" | "recommended"
}

export interface VoiceProviderModelPickerProps {
  variant?: "dev" | "office"
  kind: VoiceModelKind
  entries: VoiceProviderEntry[]
  providerConfigId: string
  fallbackProviderLabel?: string
  model: string
  loading?: boolean
  disabled?: boolean
  onChange: (next: { providerConfigId: string; model: string }) => void
  onOpenProviders: () => void
  triggerRef?: React.RefObject<HTMLButtonElement | null>
}

/**
 * 云语音专用 Provider-First 模型选择器（独立封装，零改动对话选择器）：
 * - 不由平台代判语音能力，全部已配置服务商开放可选（已停用 / 未配密钥排后并标轻提示，不锁死）；
 * - 选中服务商后右栏直接平铺全部真实模型（语音关键词模型优先排前），下方附常用推荐与自定义模型 ID 直选；
 * - ≥640px 桌面双栏弹层，<640px 窄屏上下结构（横向服务商胶囊条 + 全宽列表，触控热区 ≥44px）。
 */
export function VoiceProviderModelPicker({
  variant = "office",
  kind,
  entries,
  providerConfigId,
  fallbackProviderLabel,
  model,
  loading = false,
  disabled = false,
  onChange,
  onOpenProviders,
  triggerRef,
}: VoiceProviderModelPickerProps) {
  const mutedSurface = variant === "dev" ? "bg-muted/60" : "bg-[var(--office-muted)]"
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState("")
  const [focusProviderKey, setFocusProviderKey] = React.useState("")
  const [highlightedIndex, setHighlightedIndex] = React.useState(-1)

  const desktopInputRef = React.useRef<HTMLInputElement>(null)
  const mobileInputRef = React.useRef<HTMLInputElement>(null)

  const selectedState = React.useMemo(
    () => resolveSelectedVoiceProvider(providerConfigId, entries, fallbackProviderLabel),
    [entries, fallbackProviderLabel, providerConfigId]
  )

  const focusedProvider = React.useMemo(() => {
    if (focusProviderKey) {
      const hit = entries.find((item) => item.key === focusProviderKey)
      if (hit) return hit
    }
    if (selectedState?.entry) {
      return selectedState.entry
    }
    return entries[0] ?? null
  }, [entries, focusProviderKey, selectedState])

  const isFocusedSelectedProvider = Boolean(
    focusedProvider && providerConfigId.trim() === focusedProvider.key
  )

  const partitions = React.useMemo(
    () =>
      partitionVoiceModels({
        kind,
        provider: focusedProvider,
        query,
        selectedModel: model,
        isSelectedProvider: isFocusedSelectedProvider,
      }),
    [focusedProvider, isFocusedSelectedProvider, kind, model, query]
  )

  const isSearching = query.trim().length > 0

  // 汇总当前可见可选行，用于统一处理 ↑/↓/Enter 键盘导航
  const selectableRows = React.useMemo<SelectableRow[]>(() => {
    const rows: SelectableRow[] = []
    if (partitions.customQueryCandidate) {
      rows.push({ id: partitions.customQueryCandidate, type: "custom_query" })
    }
    if (partitions.savedCustomModel) {
      rows.push({ id: partitions.savedCustomModel, type: "saved_custom" })
    }
    for (const id of partitions.providerModels) {
      rows.push({ id, type: "provider_model" })
    }
    for (const id of partitions.recommendedModels) {
      rows.push({ id, type: "recommended" })
    }
    return rows
  }, [partitions])

  React.useEffect(() => {
    if (!open) return
    setHighlightedIndex((prev) => {
      if (selectableRows.length === 0) return -1
      if (prev >= 0 && prev < selectableRows.length) return prev
      return isSearching ? 0 : -1
    })
  }, [isSearching, open, selectableRows.length])

  const focusVisibleSearchInput = React.useCallback(() => {
    requestAnimationFrame(() => {
      const desktopEl = desktopInputRef.current
      if (desktopEl && desktopEl.offsetParent !== null) {
        desktopEl.focus()
        return
      }
      const mobileEl = mobileInputRef.current
      if (mobileEl && mobileEl.offsetParent !== null) {
        mobileEl.focus()
      }
    })
  }, [])

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen)
      if (nextOpen) {
        setQuery("")
        setHighlightedIndex(-1)
        const initialProvider = selectedState?.entry ?? entries[0]
        setFocusProviderKey(initialProvider?.key ?? "")
        void refreshModelCatalogIfStale()
        void defaultProviderCatalogStore.refreshProviderListIfStale()
        focusVisibleSearchInput()
      }
    },
    [entries, focusVisibleSearchInput, selectedState]
  )

  const handleSelectProvider = React.useCallback(
    (key: string) => {
      setFocusProviderKey(key)
      setHighlightedIndex(-1)
      focusVisibleSearchInput()
    },
    [focusVisibleSearchInput]
  )

  const onProviderClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    handleSelectProvider(event.currentTarget.dataset.providerKey!)
  }

  const handleCommitModel = React.useCallback(
    (nextModelId: string) => {
      if (!focusedProvider) return
      const cleanModel = nextModelId.trim()
      if (!cleanModel) return
      onChange({
        providerConfigId: focusedProvider.key,
        model: cleanModel,
      })
      setOpen(false)
    },
    [focusedProvider, onChange]
  )

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      if (selectableRows.length === 0) return
      e.preventDefault()
      setHighlightedIndex((prev) => (prev + 1) % selectableRows.length)
      return
    }
    if (e.key === "ArrowUp") {
      if (selectableRows.length === 0) return
      e.preventDefault()
      setHighlightedIndex((prev) =>
        prev <= 0 ? selectableRows.length - 1 : prev - 1
      )
      return
    }
    if (e.key === "Enter") {
      e.preventDefault()
      if (highlightedIndex >= 0 && selectableRows[highlightedIndex]) {
        handleCommitModel(selectableRows[highlightedIndex].id)
        return
      }
      if (partitions.customQueryCandidate) {
        handleCommitModel(partitions.customQueryCandidate)
        return
      }
      if (selectableRows.length === 1 && selectableRows[0]) {
        handleCommitModel(selectableRows[0].id)
      }
    }
  }

  const handleManageProviders = () => {
    setOpen(false)
    onOpenProviders()
  }

  const kindLabel = kind === "asr" ? "语音识别" : "语音播报"
  const cleanModel = model.trim()
  const isMissingProvider = selectedState?.health === "missing"
  const statusReason = selectedState
    ? getVoiceProviderHealthReason(selectedState.health)
    : ""
  const hasSelection = Boolean(selectedState || cleanModel)

  const triggerAriaLabel = selectedState
    ? `选择${kindLabel}模型，当前 ${selectedState.label}${cleanModel ? ` / ${cleanModel}` : ""}${
        statusReason ? `（${statusReason}）` : ""
      }`
    : cleanModel
      ? `选择${kindLabel}模型，当前 ${cleanModel}`
      : `选择${kindLabel}模型，当前未选择`

  // 首次加载骨架态（52px 等高，零布局抖动）
  if (loading) {
    return (
      <div
        aria-busy="true"
        aria-label={`正在加载${kindLabel}模型选项`}
        className={cn("rc-office-skel flex h-[52px] w-full items-center gap-2.5 rounded-[10px] px-3", mutedSurface)}
      >
        <div className="size-7 shrink-0 rounded-[8px] bg-[var(--office-secondary)]" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="h-2.5 w-24 rounded bg-[var(--office-secondary)]" />
          <div className="h-3.5 w-36 rounded bg-[var(--office-secondary)]" />
        </div>
      </div>
    )
  }

  const rowIndexMap = new Map<string, number>()
  selectableRows.forEach((row, idx) => {
    rowIndexMap.set(`${row.type}:${row.id}`, idx)
  })

  const renderModelList = (isMobile: boolean) => {
    if (!focusedProvider) {
      return (
        <div className="flex flex-col items-center justify-center gap-2 px-3 py-8 text-center text-xs text-[var(--office-fg-secondary)]">
          <span>还没有已配置的模型服务</span>
          <button
            type="button"
            onClick={handleManageProviders}
            className="inline-flex items-center gap-1 font-semibold text-[var(--office-fg)] underline underline-offset-2 hover:opacity-80 max-sm:min-h-[44px]"
          >
            <span>管理模型服务</span>
            <ArrowRightIcon className="size-3.5" />
          </button>
        </div>
      )
    }

    const itemBaseClass = isMobile
      ? "flex w-full min-h-[44px] items-center justify-between gap-2 rounded-[8px] px-3 py-2 text-left transition-colors"
      : "flex w-full min-h-[34px] items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left transition-colors"

    const renderOptionButton = (
      id: string,
      rowType: SelectableRow["type"],
      extraTag?: string
    ) => {
      const idx = rowIndexMap.get(`${rowType}:${id}`) ?? -1
      const highlighted = idx >= 0 && idx === highlightedIndex
      const isSelected = isFocusedSelectedProvider && cleanModel === id

      return (
        <button
          key={`${rowType}:${id}`}
          type="button"
          role="option"
          aria-selected={isSelected}
          data-highlighted={highlighted ? "true" : undefined}
          onMouseEnter={() => setHighlightedIndex(idx)}
          onClick={() => handleCommitModel(id)}
          className={cn(
            itemBaseClass,
            isSelected
              ? "bg-[var(--office-secondary)] font-semibold text-[var(--office-fg)]"
              : highlighted
                ? "bg-[var(--office-muted)] text-[var(--office-fg)]"
                : "text-[var(--office-fg)]/90 hover:bg-[var(--office-muted)]"
          )}
        >
          <span
            data-i18n-ignore="true"
            className={cn(
              "min-w-0 flex-1 font-mono text-[12.5px]",
              isMobile ? "break-all" : "truncate"
            )}
          >
            {id}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {extraTag && (
              <span className="font-sans text-[11px] font-normal text-[var(--office-fg-secondary)]">
                {extraTag}
              </span>
            )}
            {isSelected && <CheckIcon className="size-3.5 shrink-0 text-[var(--office-fg)]" />}
          </span>
        </button>
      )
    }

    return (
      <div
        role="listbox"
        aria-label={`${focusedProvider.label} ${kindLabel}模型列表`}
        className="flex flex-col gap-0.5"
      >
        {/* 自定义模型 ID 确认行（输入非空且不与可见项精确重名时置顶） */}
        {partitions.customQueryCandidate && (
          <button
            type="button"
            role="option"
            aria-selected={false}
            data-highlighted={
              rowIndexMap.get(`custom_query:${partitions.customQueryCandidate}`) ===
              highlightedIndex
                ? "true"
                : undefined
            }
            onMouseEnter={() =>
              setHighlightedIndex(
                rowIndexMap.get(`custom_query:${partitions.customQueryCandidate}`) ?? 0
              )
            }
            onClick={() => handleCommitModel(partitions.customQueryCandidate!)}
            className={cn(
              "flex w-full items-center gap-2 rounded-[9px] bg-[var(--office-vermilion-tint)] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--office-vermilion-soft)]",
              isMobile ? "min-h-[44px] px-3 py-2" : "min-h-[36px]",
              rowIndexMap.get(`custom_query:${partitions.customQueryCandidate}`) ===
                highlightedIndex && "bg-[var(--office-vermilion-soft)]"
            )}
          >
            <PlusIcon className="size-3.5 shrink-0 text-[var(--office-vermilion-text)]" />
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--office-fg)]">
              使用自定义模型「
              <span data-i18n-ignore="true" className="font-mono font-semibold">
                {partitions.customQueryCandidate}
              </span>
              」
            </span>
            <kbd className="shrink-0 rounded bg-[var(--office-muted)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--office-fg-secondary)]">
              ↵
            </kbd>
          </button>
        )}

        {/* 历史自定义模型回显（置于首行，标记「已选 · 自定义」） */}
        {partitions.savedCustomModel &&
          renderOptionButton(partitions.savedCustomModel, "saved_custom", "已选 · 自定义")}

        {/* 空模型清单温和提示 */}
        {partitions.hasNoProviderModels && !isSearching && (
          <div className="mb-1 rounded-lg bg-[var(--office-muted)]/70 px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--office-fg-secondary)]">
            未获取到该服务的模型列表，可选用常用推荐或直接输入模型名
          </div>
        )}

        {/* 分组 1：服务商全部真实模型（默认直接平铺可见，语音模型优先排前） */}
        {partitions.providerModels.length > 0 && (
          <>
            <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium text-[var(--office-fg-muted)] first:pt-1">
              服务商模型
            </div>
            {partitions.providerModels.map((id) =>
              renderOptionButton(id, "provider_model")
            )}
          </>
        )}

        {/* 分组 2：常用推荐 */}
        {partitions.recommendedModels.length > 0 && (
          <>
            <div className="px-2.5 pt-2 pb-1 text-[11px] font-medium text-[var(--office-fg-muted)] first:pt-1">
              常用推荐
            </div>
            {partitions.recommendedModels.map((id) => renderOptionButton(id, "recommended"))}
          </>
        )}
      </div>
    )
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange} modal>
      <PopoverTrigger
        render={
          <button
            ref={triggerRef}
            type="button"
            disabled={disabled}
            aria-label={triggerAriaLabel}
            aria-expanded={open}
            className={cn(
              "flex min-h-[52px] w-full items-center gap-2.5 rounded-[10px] px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-50",
              isMissingProvider
                ? "bg-[var(--warning-soft)] hover:brightness-[0.98] dark:hover:brightness-[1.08]"
                : open
                  ? "bg-[var(--office-hover)]"
                  : cn(mutedSurface, variant === "dev" ? "hover:bg-muted" : "hover:bg-[var(--office-hover)]")
            )}
          />
        }
      >
        <span
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-[8px]",
            isMissingProvider
              ? "bg-[var(--office-card)]/90 shadow-2xs"
              : hasSelection
                ? "bg-[var(--office-card)] shadow-2xs"
                : "bg-[var(--office-card)]/70"
          )}
        >
          {hasSelection ? (
            <ModelBrandIcon
              modelId={cleanModel}
              provider={selectedState?.provider}
              providerLabel={selectedState?.label}
              size={15}
            />
          ) : kind === "asr" ? (
            <MicIcon className="size-3.5 text-[var(--office-fg-muted)]" />
          ) : (
            <Volume2Icon className="size-3.5 text-[var(--office-fg-muted)]" />
          )}
        </span>

        {hasSelection ? (
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
            <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] leading-tight text-[var(--office-fg-secondary)]">
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  isMissingProvider
                    ? "bg-[var(--warning-foreground)]"
                    : selectedState?.health === "ready"
                      ? "bg-[var(--success)]"
                      : "bg-[var(--office-fg-muted)]/60"
                )}
              />
              <span
                data-i18n-ignore="true"
                className={cn(
                  "truncate",
                  isMissingProvider && "text-[var(--office-fg)]"
                )}
              >
                {selectedState ? selectedState.label : "未选择服务商"}
              </span>
              {statusReason && (
                <span
                  className={cn(
                    "shrink-0",
                    isMissingProvider
                      ? "font-medium text-[var(--warning-foreground)]"
                      : "text-[var(--office-fg-secondary)]"
                  )}
                >
                  · {statusReason}
                </span>
              )}
            </span>
            <span
              data-i18n-ignore="true"
              className={cn(
                "truncate font-mono text-[13px] font-semibold leading-snug",
                cleanModel
                  ? "text-[var(--office-fg)]"
                  : "font-sans font-normal text-[var(--office-fg-secondary)]"
              )}
            >
              {cleanModel || "选择模型"}
            </span>
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--office-fg-secondary)]">
            选择模型服务与语音模型
          </span>
        )}

        <ChevronDownIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150",
            isMissingProvider
              ? "text-[var(--warning-foreground)]"
              : "text-[var(--office-fg-secondary)]",
            open && "rotate-180"
          )}
        />
      </PopoverTrigger>

      <PopoverContent
        align="start"
        sideOffset={6}
        showBackdrop
        onClick={(e) => e.stopPropagation()}
        className="w-[calc(100vw-24px)] max-w-[468px] gap-0 overflow-hidden rounded-2xl bg-[var(--office-card)] p-0 text-[var(--office-fg)] shadow-[var(--office-shadow-lift)] ring-1 ring-[var(--office-hairline-strong)] sm:w-[min(468px,calc(100vw-2rem))]"
      >
        <PopoverClose className="sr-only">关闭语音模型选择器</PopoverClose>

        {/* 桌面端（≥640px）：双栏结构，左栏「语音服务」置顶 + 「其他模型服务」开放可选 */}
        <div className="hidden min-h-[300px] max-h-[min(410px,68dvh)] grid-cols-[168px_minmax(0,1fr)] sm:grid">
          <div className="flex h-full min-h-0 flex-col bg-[var(--office-sidebar)]">
            <div className="office-thin-scroll flex flex-1 flex-col gap-0.5 overflow-y-auto p-1.5">
              {entries.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-[var(--office-fg-secondary)]">
                  暂无模型服务
                </p>
              ) : (() => {
                const voiceEntries = entries.filter((e) => e.isVoiceService)
                const otherEntries = entries.filter((e) => !e.isVoiceService)
                const renderProviderRow = (prov: VoiceProviderEntry) => {
                  const isFocused = focusedProvider?.key === prov.key
                  const isCurrent = providerConfigId.trim() === prov.key
                  const reason = getVoiceProviderHealthReason(prov.health)
                  return (
                    <button
                      key={prov.key}
                      type="button"
                      data-provider-key={prov.key}
                      onClick={onProviderClick}
                      className={cn(
                        "flex min-h-[36px] w-full items-center gap-2 rounded-[var(--radius-lg)] px-2 py-1.5 text-left transition-[background-color,box-shadow,color] duration-[var(--rc-motion-micro)] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                        isFocused
                          ? "bg-[var(--surface-l2)] font-semibold text-foreground shadow-[var(--rc-elev-l2)]"
                          : "text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground dark:hover:bg-white/[0.055]"
                      )}
                    >
                      <ModelBrandIcon
                        provider={prov.voiceProtocol || prov.provider || prov.providerType}
                        providerLabel={prov.label}
                        size={14}
                      />
                      <span className="flex min-w-0 flex-1 flex-col leading-tight">
                        <span
                          data-i18n-ignore="true"
                          className={cn(
                            "truncate text-[12.5px]",
                            isCurrent && "font-semibold text-[var(--office-fg)]"
                          )}
                        >
                          {prov.label}
                        </span>
                        {reason && (
                          <span className="truncate text-[10.5px] font-normal text-[var(--office-fg-secondary)]">
                            {reason}
                          </span>
                        )}
                      </span>
                      {prov.health === "ready" && (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-[var(--success)]"
                        />
                      )}
                    </button>
                  )
                }

                return (
                  <>
                    {voiceEntries.length > 0 && (
                      <>
                        <div className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-[var(--office-fg-muted)] first:pt-1">
                          语音服务
                        </div>
                        {voiceEntries.map(renderProviderRow)}
                      </>
                    )}
                    {otherEntries.length > 0 && (
                      <>
                        {voiceEntries.length > 0 && (
                          <div className="px-2 pt-2 pb-1 text-[11px] font-medium text-[var(--office-fg-muted)]">
                            其他模型服务
                          </div>
                        )}
                        {otherEntries.map(renderProviderRow)}
                      </>
                    )}
                  </>
                )
              })()}
            </div>

            <div className="p-1.5">
              <button
                type="button"
                onClick={handleManageProviders}
                className="flex min-h-[32px] w-full items-center justify-between rounded-[8px] px-2 text-[11.5px] font-medium text-[var(--office-fg-secondary)] transition-colors hover:bg-[var(--office-hover)]/60 hover:text-[var(--office-fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              >
                <span>添加语音服务</span>
                <ArrowRightIcon className="size-3" />
              </button>
            </div>
          </div>

          {/* 右栏：复合搜索/自定义输入 + 平铺真实模型与常用推荐 */}
          <div className="flex min-h-0 min-w-0 flex-col">
            <div className="p-2">
              <div className={cn("flex h-9 items-center gap-2 rounded-[10px] px-2.5 transition-colors focus-within:bg-[var(--office-card)] focus-within:ring-2 focus-within:ring-[var(--ring)]", mutedSurface)}>
                <SearchIcon className="size-3.5 shrink-0 text-[var(--office-fg-muted)]" />
                <input
                  ref={desktopInputRef}
                  type="text"
                  role="combobox"
                  aria-expanded={open}
                  aria-autocomplete="list"
                  aria-label={`搜索或输入${kindLabel}模型 ID`}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={handleInputKeyDown}
                  placeholder="搜索或输入模型 ID…"
                  className="min-w-0 flex-1 bg-transparent font-mono text-xs text-[var(--office-fg)] outline-none placeholder:font-sans placeholder:text-[var(--office-fg-secondary)]"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => {
                      setQuery("")
                      desktopInputRef.current?.focus()
                    }}
                    className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[var(--office-fg-secondary)] hover:bg-[var(--office-hover)] hover:text-[var(--office-fg)]"
                  >
                    <XIcon className="size-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="office-thin-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
              {renderModelList(false)}
            </div>
          </div>
        </div>

        {/* 窄屏 / 移动端（<640px）：顶部横向服务商胶囊条（语音服务置顶 + 轻竖线分隔） + 全宽搜索与列表 */}
        <div className="flex max-h-[72dvh] flex-col sm:hidden">
          <div className="bg-[var(--office-sidebar)] px-2 py-1.5">
            <div className="office-no-scrollbar flex items-center gap-1.5 overflow-x-auto">
              {(() => {
                const voiceEntries = entries.filter((e) => e.isVoiceService)
                const otherEntries = entries.filter((e) => !e.isVoiceService)
                const renderPill = (prov: VoiceProviderEntry) => {
                  const isFocused = focusedProvider?.key === prov.key
                  const reason = getVoiceProviderHealthReason(prov.health)
                  return (
                    <button
                      key={prov.key}
                      type="button"
                      data-provider-key={prov.key}
                      onClick={onProviderClick}
                      className={cn(
                        "inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs transition-[background-color,box-shadow,color] duration-[var(--rc-motion-micro)] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                        isFocused
                          ? "bg-[var(--surface-l2)] font-semibold text-foreground shadow-[var(--rc-elev-l2)]"
                          : "bg-transparent text-muted-foreground hover:bg-foreground/[0.045] dark:hover:bg-white/[0.055]"
                      )}
                    >
                      <ModelBrandIcon
                        provider={prov.voiceProtocol || prov.provider || prov.providerType}
                        providerLabel={prov.label}
                        size={14}
                      />
                      <span data-i18n-ignore="true">{prov.label}</span>
                      {reason ? (
                        <span className="text-[10.5px] font-normal text-[var(--office-fg-secondary)]">
                          · {reason}
                        </span>
                      ) : (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-[var(--success)]"
                        />
                      )}
                    </button>
                  )
                }
                return (
                  <>
                    {voiceEntries.map(renderPill)}
                    {voiceEntries.length > 0 && otherEntries.length > 0 && (
                      <span
                        aria-hidden="true"
                        className="mx-0.5 h-[18px] w-px shrink-0 bg-[var(--office-hairline-strong)]"
                      />
                    )}
                    {otherEntries.map(renderPill)}
                    <button
                      type="button"
                      onClick={handleManageProviders}
                      className="inline-flex min-h-[44px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-xs font-medium text-[var(--office-fg-secondary)] hover:bg-[var(--office-hover)]/60 hover:text-[var(--office-fg)]"
                    >
                      <span>添加语音服务</span>
                      <ArrowRightIcon className="size-3" />
                    </button>
                  </>
                )
              })()}
            </div>
          </div>

          <div className="p-2">
            <div className={cn("flex min-h-[44px] items-center gap-2 rounded-[10px] px-3 transition-colors focus-within:bg-[var(--office-card)] focus-within:ring-2 focus-within:ring-[var(--ring)]", mutedSurface)}>
              <SearchIcon className="size-4 shrink-0 text-[var(--office-fg-muted)]" />
              <input
                ref={mobileInputRef}
                type="text"
                role="combobox"
                aria-expanded={open}
                aria-autocomplete="list"
                aria-label={`搜索或输入${kindLabel}模型 ID`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder="搜索或输入模型 ID…"
                className="min-w-0 flex-1 bg-transparent font-mono text-[13px] text-[var(--office-fg)] outline-none placeholder:font-sans placeholder:text-[var(--office-fg-secondary)]"
              />
              {query && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => {
                    setQuery("")
                    mobileInputRef.current?.focus()
                  }}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--office-fg-secondary)] hover:bg-[var(--office-hover)] hover:text-[var(--office-fg)]"
                >
                  <XIcon className="size-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="office-thin-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
            {renderModelList(true)}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
