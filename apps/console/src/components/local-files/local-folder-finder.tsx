import * as React from "react"
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  HardDriveIcon,
  HomeIcon,
  Link2Icon,
  MonitorIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useRequestEpoch } from "@/hooks/use-request-epoch"
import { isAbortError } from "@/lib/gateway-api"
import { useI18n } from "@/lib/i18n"
import {
  deriveDefaultFolderLabel,
  filterHostDirectories,
  formatFinderBrowseError,
  isRootFilesystemPath,
  normalizeComparePath,
  type FilesystemPlaceItem,
  type HostDirectoryEntryLike,
} from "@/lib/local-folder-finder"
import { sessionsApi } from "@/lib/sessions-api"
import { cn } from "@/lib/utils"

function PlaceIcon({
  icon,
  className,
}: {
  icon: FilesystemPlaceItem["icon"]
  className?: string
}) {
  if (icon === "home") return <HomeIcon className={className} />
  if (icon === "desktop") return <MonitorIcon className={className} />
  if (icon === "documents") return <FileTextIcon className={className} />
  if (icon === "downloads") return <DownloadIcon className={className} />
  return <HardDriveIcon className={className} />
}

export interface LocalFolderFinderProps {
  open: boolean
  onLocationChange: (state: {
    path: string
    places: FilesystemPlaceItem[]
    blocked: boolean
  }) => void
}

/**
 * Finder / 访达式双栏本机文件夹选择器：
 * - 桌面端左侧 196px「常用位置 + 外部存储」，右侧主浏览区（返回上级 / 目录名 / 内联搜索 / 手动路径跳转 / 清爽目录列表 / 优雅空态）；
 * - < 640px 窄屏左栏自动收起为顶栏下方单行横向胶囊条；
 * - 全链路 useRequestEpoch + AbortController 取消旧请求，敏感路径 403 原位拦截并通知父级禁用确认按钮。
 */
export function LocalFolderFinder({ open, onLocationChange }: LocalFolderFinderProps) {
  const { t } = useI18n()
  const placesEpoch = useRequestEpoch()
  const listEpoch = useRequestEpoch()

  const [places, setPlaces] = React.useState<FilesystemPlaceItem[]>([])
  const [loadingPlaces, setLoadingPlaces] = React.useState(false)

  const [currentPath, setCurrentPath] = React.useState("")
  const [parentPath, setParentPath] = React.useState<string | null>(null)
  const [entries, setEntries] = React.useState<HostDirectoryEntryLike[]>([])
  const [loadingDir, setLoadingDir] = React.useState(false)
  const [browseError, setBrowseError] = React.useState<{
    sensitive: boolean
    message: string
  } | null>(null)

  const [headerMode, setHeaderMode] = React.useState<"browse" | "search" | "path">("browse")
  const [filterQuery, setFilterQuery] = React.useState("")
  const [manualPathInput, setManualPathInput] = React.useState("")

  const searchInputRef = React.useRef<HTMLInputElement | null>(null)
  const pathInputRef = React.useRef<HTMLInputElement | null>(null)
  const placesRef = React.useRef<FilesystemPlaceItem[]>([])
  React.useLayoutEffect(() => { placesRef.current = places })

  const loadDirectory = React.useCallback(
    async (targetPath: string, placesList?: FilesystemPlaceItem[]) => {
      const req = listEpoch.begin()
      setLoadingDir(true)
      setBrowseError(null)
      setFilterQuery("")
      setHeaderMode("browse")

      try {
        const resp = await sessionsApi.listHostDir(targetPath, true, {
          allowOutsideRoots: true,
          signal: req.signal,
        })
        if (!req.isCurrent()) return
        const resolvedPath = resp.path || targetPath
        const nextParent = resp.parentPath ?? null
        const nextEntries: HostDirectoryEntryLike[] = Array.isArray(resp.entries)
          ? resp.entries
              .filter((e) => Boolean(e?.name))
              .map((e) => ({
                name: e.name,
                path: e.path || e.relativePath,
                type: e.type,
              }))
          : []

        setCurrentPath(resolvedPath)
        setParentPath(nextParent)
        setEntries(nextEntries)
        onLocationChange({
          path: resolvedPath,
          places: placesList ?? placesRef.current,
          blocked: false,
        })
      } catch (err) {
        if (!req.isCurrent() || isAbortError(err)) return
        const mapped = formatFinderBrowseError(err)
        setBrowseError(mapped)
        setCurrentPath(targetPath)
        setEntries([])
        onLocationChange({
          path: targetPath,
          places: placesList ?? placesRef.current,
          blocked: true,
        })
      } finally {
        if (req.isCurrent()) setLoadingDir(false)
      }
    },
    [listEpoch, onLocationChange]
  )

  // 打开弹窗时拉取本机常用位置与外部存储并定位默认目录
  React.useEffect(() => {
    if (!open) {
      placesEpoch.cancel()
      listEpoch.cancel()
      return
    }
    const req = placesEpoch.begin()
    setLoadingPlaces(true)
    setBrowseError(null)
    setHeaderMode("browse")
    setFilterQuery("")

    void (async () => {
      try {
        const resp = await sessionsApi.getFilesystemPlaces(req.signal)
        if (!req.isCurrent()) return
        const list = Array.isArray(resp.places) ? resp.places : []
        setPlaces(list)
        const initial = resp.defaultPath || list[0]?.path || ""
        await loadDirectory(initial, list)
      } catch (err) {
        if (!req.isCurrent() || isAbortError(err)) return
        setPlaces([])
        // 兼容旧后端未提供 /filesystem/places 时直接拉默认目录
        await loadDirectory("", [])
      } finally {
        if (req.isCurrent()) setLoadingPlaces(false)
      }
    })()

    return () => {
      placesEpoch.cancel()
      listEpoch.cancel()
    }
  }, [open, placesEpoch, listEpoch, loadDirectory])

  React.useEffect(() => {
    if (headerMode === "search") {
      window.requestAnimationFrame(() => searchInputRef.current?.focus())
    } else if (headerMode === "path") {
      setManualPathInput(currentPath)
      window.requestAnimationFrame(() => {
        pathInputRef.current?.focus()
        pathInputRef.current?.select()
      })
    }
  }, [headerMode, currentPath])

  const commonPlaces = React.useMemo(
    () => places.filter((p) => p.section === "common"),
    [places]
  )
  const storagePlaces = React.useMemo(
    () => places.filter((p) => p.section === "storage"),
    [places]
  )

  const normCurrent = normalizeComparePath(currentPath)
  const currentTitle = deriveDefaultFolderLabel(currentPath, places) || currentPath || "/"
  const atRoot = isRootFilesystemPath(currentPath, parentPath)
  const filteredEntries = React.useMemo(
    () => filterHostDirectories(entries, filterQuery),
    [entries, filterQuery]
  )

  const handleGoUp = () => {
    if (atRoot || loadingDir) return
    if (parentPath !== null && parentPath !== undefined) {
      void loadDirectory(parentPath)
    }
  }

  const handleJumpManualPath = (e: React.FormEvent) => {
    e.preventDefault()
    const target = manualPathInput.trim()
    if (!target) return
    void loadDirectory(target)
  }

  const renderPlaceRow = (place: FilesystemPlaceItem) => {
    const active = normalizeComparePath(place.path) === normCurrent
    return (
      <button
        key={place.id}
        type="button"
        title={place.path}
        onClick={() => void loadDirectory(place.path)}
        className={cn(
          "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
          active
            ? "bg-accent font-medium text-foreground"
            : "text-foreground/85 hover:bg-accent/55"
        )}
      >
        <PlaceIcon icon={place.icon} className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{t(place.label)}</span>
      </button>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
      {/* 窄屏（< 640px）单行横向滑动胶囊位置条 */}
      {places.length > 0 && (
        <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto bg-sidebar px-3 py-2 [scrollbar-width:none] sm:hidden [&::-webkit-scrollbar]:hidden">
          {places.map((place) => {
            const active = normalizeComparePath(place.path) === normCurrent
            return (
              <button
                key={place.id}
                type="button"
                onClick={() => void loadDirectory(place.path)}
                className={cn(
                  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors",
                  active
                    ? "bg-accent font-medium text-foreground"
                    : "bg-muted/70 text-muted-foreground hover:text-foreground"
                )}
              >
                <PlaceIcon icon={place.icon} className="size-3.5 shrink-0" />
                <span>{t(place.label)}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* 桌面端（>= 640px）左侧 196px 常用位置 + 外部存储导航栏 */}
      <aside className="hidden w-[196px] shrink-0 flex-col gap-4 overflow-y-auto border-r border-border/85 bg-sidebar px-2.5 py-3 sm:flex">
        {loadingPlaces && places.length === 0 ? (
          <div className="space-y-1.5 px-1">
            <Skeleton className="h-8 w-full rounded-lg" />
            <Skeleton className="h-8 w-4/5 rounded-lg" />
            <Skeleton className="h-8 w-5/6 rounded-lg" />
          </div>
        ) : (
          <>
            {commonPlaces.length > 0 && (
              <div className="space-y-0.5">
                <div className="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
                  {t("常用位置")}
                </div>
                {commonPlaces.map(renderPlaceRow)}
              </div>
            )}

            {storagePlaces.length > 0 && (
              <div className="space-y-0.5">
                <div className="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
                  {t("外部存储")}
                </div>
                {storagePlaces.map(renderPlaceRow)}
              </div>
            )}
          </>
        )}
      </aside>

      {/* 右侧主浏览区 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
        {/* 46px 右栏顶条：默认浏览 / 内联筛选 / 手动路径跳转 */}
        <div className="flex h-[46px] shrink-0 items-center justify-between gap-2 px-3">
          {headerMode === "search" ? (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                ref={searchInputRef}
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation()
                    setFilterQuery("")
                    setHeaderMode("browse")
                  }
                }}
                placeholder={t("筛选当前目录…")}
                aria-label={t("筛选当前目录…")}
                className="h-8 min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
              />
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t("收起筛选")}
                onClick={() => {
                  setFilterQuery("")
                  setHeaderMode("browse")
                }}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          ) : headerMode === "path" ? (
            <form onSubmit={handleJumpManualPath} className="flex min-w-0 flex-1 items-center gap-1.5">
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={t("返回浏览")}
                onClick={() => setHeaderMode("browse")}
              >
                <ArrowLeftIcon className="size-3.5" />
              </Button>
              <input
                ref={pathInputRef}
                type="text"
                value={manualPathInput}
                onChange={(e) => setManualPathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation()
                    setHeaderMode("browse")
                  }
                }}
                placeholder={t("输入完整文件夹路径…")}
                aria-label={t("输入完整文件夹路径…")}
                spellCheck={false}
                autoComplete="off"
                className="h-8 min-w-0 flex-1 rounded-lg bg-muted px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <Button type="submit" size="xs" variant="secondary" className="h-7 px-2.5 text-xs">
                {t("跳转")}
              </Button>
            </form>
          ) : (
            <>
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={atRoot || loadingDir}
                        aria-label={t("返回上级目录")}
                        onClick={handleGoUp}
                        className="size-[30px] shrink-0"
                      />
                    }
                  >
                    <ArrowUpIcon className="size-3.5" />
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{t("返回上级目录")}</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="min-w-0 truncate text-[13.5px] font-semibold text-foreground" />
                    }
                  >
                    {t(currentTitle)}
                  </TooltipTrigger>
                  {currentPath && (
                    <TooltipContent side="bottom" className="max-w-md break-all font-mono text-xs">
                      {currentPath}
                    </TooltipContent>
                  )}
                </Tooltip>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t("筛选当前目录")}
                        onClick={() => setHeaderMode("search")}
                        className="size-[30px]"
                      />
                    }
                  >
                    <SearchIcon className="size-3.5" />
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{t("筛选当前目录")}</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t("手动输入路径")}
                        onClick={() => setHeaderMode("path")}
                        className="size-[30px]"
                      />
                    }
                  >
                    <Link2Icon className="size-3.5" />
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{t("手动输入路径")}</TooltipContent>
                </Tooltip>
              </div>
            </>
          )}
        </div>

        {/* 敏感路径 403 / 不可访问原位报错条（不关闭弹窗） */}
        {browseError && (
          <div
            role="alert"
            className="mx-3 mt-3 flex items-center gap-2 rounded-xl bg-destructive-soft px-3 py-2 text-xs text-destructive-foreground"
          >
            <AlertCircleIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{t(browseError.message)}</span>
          </div>
        )}

        {/* 目录列表 / 优雅空态 */}
        <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
          {loadingDir ? (
            <div className="space-y-1.5 px-1 py-1">
              <Skeleton className="h-9 w-full rounded-lg" />
              <Skeleton className="h-9 w-5/6 rounded-lg" />
              <Skeleton className="h-9 w-4/5 rounded-lg" />
              <Skeleton className="h-9 w-3/4 rounded-lg" />
            </div>
          ) : browseError ? null : filteredEntries.length > 0 ? (
            <div className="flex flex-col gap-0.5" role="list">
              {filteredEntries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  role="listitem"
                  title={entry.path}
                  onClick={() => void loadDirectory(entry.path)}
                  className="group flex h-[38px] w-full cursor-pointer items-center gap-2.5 rounded-[9px] px-3 text-left text-[13px] text-foreground transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <FolderIcon className="size-[15px] shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                </button>
              ))}
            </div>
          ) : filterQuery.trim() ? (
            <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2.5 text-center">
              <p className="text-xs text-muted-foreground">{t("未找到匹配的子文件夹")}</p>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                onClick={() => setFilterQuery("")}
              >
                {t("清空筛选")}
              </Button>
            </div>
          ) : (
            <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-2 px-6 text-center">
              <span className="grid size-11 place-items-center rounded-full bg-muted text-muted-foreground">
                <FolderIcon className="size-5" />
              </span>
              <p className="mt-1 text-sm font-semibold text-foreground">
                {t("这个文件夹目前是空的")}
              </p>
              <p className="text-[12.5px] text-muted-foreground">
                {t("仍可添加，后续放入文件即可直接查看。")}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
