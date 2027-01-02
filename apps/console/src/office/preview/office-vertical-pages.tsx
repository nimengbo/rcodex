import * as React from "react"
import { ChevronDownIcon, MapPinIcon, RotateCcwIcon } from "lucide-react"
import {
  fetchOfficePreviewPageBlob,
  type OfficePreviewManifest,
} from "@/office/office-sprint2-api"
import { cn } from "@/lib/utils"

export type OfficePreviewPageMode = "continuous" | "single" | "outline"

const MAX_CONCURRENT_PAGE_LOADS = 3

/**
 * 竖向多页连续查看器（PPT 16:9 / Word·PDF 210:297）：
 * - Zero CLS 暖纸骨架占位 + IntersectionObserver 按需懒加载（并发 <= 3）；
 * - 外置轻页眉绝不遮正文，单页失败隔离可重试；
 * - 切文档/卸载全量 revokeObjectURL 防内存泄漏。
 */
export function OfficeVerticalPageStream({
  artifactId,
  title,
  isPpt,
  totalPages,
  manifest,
  scrollRootRef,
  onVisiblePageChange,
  onLockPageAnchor,
  pageNodeRefs,
  fetchPageBlob = fetchOfficePreviewPageBlob,
}: {
  artifactId: string
  title: string
  isPpt: boolean
  totalPages: number
  manifest: OfficePreviewManifest | null
  scrollRootRef: React.RefObject<HTMLDivElement | null>
  onVisiblePageChange: (page: number) => void
  onLockPageAnchor?: (page: number, slideTitle?: string) => void
  pageNodeRefs: React.MutableRefObject<Map<number, HTMLDivElement>>
  fetchPageBlob?: (
    artifactId: string,
    pageNo: number,
    tier: "hd" | "thumb",
    signal?: AbortSignal
  ) => Promise<Blob>
}) {
  const readyPagesKey = manifest && !manifest.degradedMode ? manifest.readyPages.join(",") : ""
  const readySet = React.useMemo(
    () => new Set(readyPagesKey ? readyPagesKey.split(",").map(Number).filter(Number.isFinite) : []),
    [readyPagesKey]
  )
  const slideMap = React.useMemo(() => {
    const map = new Map<
      number,
      { page: number; title: string; bullets: string[]; speakerNotes?: string }
    >()
    for (const s of manifest?.structuredSlides ?? []) {
      map.set(s.page, s)
    }
    return map
  }, [manifest?.structuredSlides])

  const [blobUrls, setBlobUrls] = React.useState<Record<number, string>>({})
  const [failedPages, setFailedPages] = React.useState<Set<number>>(() => new Set())
  const [expandedNotes, setExpandedNotes] = React.useState<Set<number>>(() => new Set())
  const urlsRef = React.useRef<Map<number, string>>(new Map())
  const requestedRef = React.useRef<Set<number>>(new Set())
  const queueRef = React.useRef<number[]>([])
  const activeCountRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)
  const aliveRef = React.useRef(true)
  const onVisiblePageChangeRef = React.useRef(onVisiblePageChange)
  React.useEffect(() => {
    onVisiblePageChangeRef.current = onVisiblePageChange
  }, [onVisiblePageChange])

  // 切文档或卸载：取消在途请求并全量释放 ObjectURL
  React.useEffect(() => {
    aliveRef.current = true
    const ac = new AbortController()
    abortRef.current = ac
    urlsRef.current.forEach((url) => URL.revokeObjectURL(url))
    urlsRef.current.clear()
    requestedRef.current.clear()
    queueRef.current = []
    activeCountRef.current = 0
    setBlobUrls({})
    setFailedPages(new Set())
    setExpandedNotes(new Set())

    return () => {
      aliveRef.current = false
      ac.abort()
      urlsRef.current.forEach((url) => URL.revokeObjectURL(url))
      urlsRef.current.clear()
    }
  }, [artifactId])

  const fetchPageBlobRef = React.useRef(fetchPageBlob)
  React.useEffect(() => {
    fetchPageBlobRef.current = fetchPageBlob
  }, [fetchPageBlob])

  const pumpQueue = React.useCallback(function pumpQueue() {
    const ac = abortRef.current
    if (!ac || ac.signal.aborted) return
    while (activeCountRef.current < MAX_CONCURRENT_PAGE_LOADS && queueRef.current.length > 0) {
      const pageNo = queueRef.current.shift()!
      activeCountRef.current += 1
      void fetchPageBlobRef.current(artifactId, pageNo, "hd", ac.signal)
        .then((blob) => {
          if (ac.signal.aborted || !aliveRef.current) return
          const url = URL.createObjectURL(blob)
          const old = urlsRef.current.get(pageNo)
          if (old) URL.revokeObjectURL(old)
          urlsRef.current.set(pageNo, url)
          setBlobUrls((prev) => ({ ...prev, [pageNo]: url }))
          setFailedPages((prev) => {
            if (!prev.has(pageNo)) return prev
            const next = new Set(prev)
            next.delete(pageNo)
            return next
          })
        })
        .catch(() => {
          if (ac.signal.aborted || !aliveRef.current) return
          setFailedPages((prev) => new Set(prev).add(pageNo))
        })
        .finally(() => {
          activeCountRef.current = Math.max(0, activeCountRef.current - 1)
          pumpQueue()
        })
    }
  }, [artifactId])

  const enqueuePage = React.useCallback(
    (pageNo: number, forceRetry = false) => {
      if (!readySet.has(pageNo)) return
      if (!forceRetry && (urlsRef.current.has(pageNo) || requestedRef.current.has(pageNo))) {
        return
      }
      requestedRef.current.add(pageNo)
      if (!queueRef.current.includes(pageNo)) {
        queueRef.current.push(pageNo)
      }
      pumpQueue()
    },
    [pumpQueue, readySet]
  )

  // 首批默认预取前 2 页，首屏即刻清晰可见
  React.useEffect(() => {
    if (readySet.size === 0) return
    enqueuePage(1)
    if (totalPages >= 2) enqueuePage(2)
  }, [enqueuePage, readySet, totalPages])

  // 视口预取（上下预取 ~2 页）与滚动主页面同步
  React.useEffect(() => {
    const root = scrollRootRef.current
    if (!root || typeof IntersectionObserver === "undefined") {
      for (let p = 1; p <= Math.min(totalPages, 6); p++) enqueuePage(p)
      return
    }
    const ratios = new Map<number, number>()
    const prefetchObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const no = Number((entry.target as HTMLElement).dataset.pageNo)
          if (Number.isFinite(no) && no >= 1) {
            enqueuePage(no)
            if (no + 1 <= totalPages) enqueuePage(no + 1)
            if (no - 1 >= 1) enqueuePage(no - 1)
          }
        }
      },
      { root, rootMargin: "520px 0px 520px 0px", threshold: 0 }
    )

    const activeObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const no = Number((entry.target as HTMLElement).dataset.pageNo)
          if (!Number.isFinite(no) || no < 1) continue
          ratios.set(no, entry.isIntersecting ? entry.intersectionRatio : 0)
        }
        let bestPage = 1
        let bestRatio = -1
        for (const [p, r] of ratios.entries()) {
          if (r > bestRatio || (r === bestRatio && p < bestPage)) {
            bestRatio = r
            bestPage = p
          }
        }
        if (bestRatio > 0) onVisiblePageChangeRef.current(bestPage)
      },
      { root, threshold: [0.1, 0.35, 0.6, 0.85] }
    )

    pageNodeRefs.current.forEach((node) => {
      prefetchObserver.observe(node)
      activeObserver.observe(node)
    })

    return () => {
      prefetchObserver.disconnect()
      activeObserver.disconnect()
    }
  }, [enqueuePage, pageNodeRefs, scrollRootRef, totalPages])

  const pages = Array.from({ length: totalPages }, (_, i) => i + 1)

  return (
    <div className="flex flex-col gap-3.5 px-3.5 pt-2.5 pb-4">
      {pages.map((no) => {
        const slide = slideMap.get(no)
        const hasRenderImg = readySet.has(no)
        const url = blobUrls[no]
        const failed = failedPages.has(no)
        const notesOpen = expandedNotes.has(no)
        const isCover = no === 1

        return (
          <div
            key={no}
            data-page-no={no}
            ref={(el) => {
              if (el) pageNodeRefs.current.set(no, el)
              else pageNodeRefs.current.delete(no)
            }}
            className="group/slide flex scroll-mt-3 flex-col"
          >
            {/* 外置轻页眉（去除与 L2 重复的总页数，压缩至 20px） */}
            <div className="mb-1 flex h-5 items-center justify-between gap-2 px-1 max-sm:h-6">
              <div className="inline-flex min-w-0 items-center gap-2 opacity-75">
                <span className="shrink-0 font-mono text-[11px] font-medium text-[var(--office-fg-muted)] tabular-nums">
                  {String(no).padStart(2, "0")}
                </span>
                {slide?.title && (
                  <span className="truncate text-xs font-medium text-[var(--office-fg-secondary)]">
                    {slide.title}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1 transition-opacity sm:opacity-0 sm:group-hover/slide:opacity-100 sm:focus-within:opacity-100">
                {onLockPageAnchor && (
                  <button
                    type="button"
                    onClick={() => onLockPageAnchor(no, slide?.title)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-[var(--office-fg-secondary)] hover:bg-[var(--office-muted)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]"
                  >
                    <MapPinIcon className="size-3" />
                    <span>引用此页</span>
                  </button>
                )}
                {slide?.speakerNotes && (
                  <button
                    type="button"
                    aria-expanded={notesOpen}
                    onClick={() =>
                      setExpandedNotes((prev) => {
                        const next = new Set(prev)
                        if (next.has(no)) next.delete(no)
                        else next.add(no)
                        return next
                      })
                    }
                    className="inline-flex h-7 items-center gap-0.5 rounded-lg px-2 text-[11px] font-medium text-[var(--office-fg-secondary)] hover:bg-[var(--office-muted)] hover:text-[var(--office-fg)] max-sm:min-h-[44px]"
                  >
                    <span>备注</span>
                    <ChevronDownIcon
                      className={cn("size-3 transition-transform", notesOpen && "rotate-180")}
                    />
                  </button>
                )}
              </div>
            </div>

            {/* 严格锁定画幅比例（Zero CLS） */}
            <div
              className={cn(
                "office-card-surface relative w-full overflow-hidden rounded-2xl bg-[var(--office-card)]",
                isPpt ? "aspect-[16/9]" : "aspect-[210/297]"
              )}
            >
              {hasRenderImg ? (
                url ? (
                  <img
                    src={url}
                    alt={`${title} 第 ${no} 页`}
                    className="h-full w-full object-contain"
                  />
                ) : failed ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-[var(--office-card-warm)] px-4 text-center">
                    <span className="text-xs text-[var(--office-fg-muted)]">
                      第 {no} 页暂未加载出来
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setFailedPages((prev) => {
                          const next = new Set(prev)
                          next.delete(no)
                          return next
                        })
                        requestedRef.current.delete(no)
                        enqueuePage(no, true)
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--office-secondary)] px-3.5 text-xs font-medium text-[var(--office-fg)] hover:bg-[var(--office-hover)] max-sm:min-h-[44px]"
                    >
                      <RotateCcwIcon className="size-3.5" />
                      <span>重试</span>
                    </button>
                  </div>
                ) : (
                  <div
                    aria-label={`正在加载第 ${no} 页`}
                    className="flex h-full w-full flex-col justify-between bg-[var(--office-card-warm)] p-6"
                  >
                    <div className="space-y-3">
                      <div className="rc-office-skel h-5 w-1/3 rounded-md bg-[var(--office-muted)]" />
                      <div className="rc-office-skel h-3.5 w-4/5 rounded-md bg-[var(--office-muted)]" />
                      <div className="rc-office-skel h-3.5 w-2/3 rounded-md bg-[var(--office-muted)]" />
                    </div>
                    <div className="flex justify-end font-mono text-[11px] text-[var(--office-fg-muted)] tabular-nums opacity-70">
                      P{no}
                    </div>
                  </div>
                )
              ) : slide ? (
                <div className="relative flex h-full w-full flex-col justify-between p-6 sm:p-8">
                  <span
                    aria-hidden="true"
                    className="absolute top-0 right-0 left-0 h-1 bg-[var(--office-vermilion)]/85"
                  />
                  {isCover ? (
                    <div className="flex flex-1 flex-col items-start justify-center gap-3">
                      <span className="rounded-full bg-[var(--office-vermilion-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--office-vermilion)]">
                        演示文稿 · 共 {totalPages} 页
                      </span>
                      <h3 className="office-serif text-xl font-semibold leading-[1.3] text-[var(--office-fg)] sm:text-2xl">
                        {slide.title}
                      </h3>
                      {slide.bullets.length > 0 && (
                        <div className="space-y-1 text-xs text-[var(--office-fg-secondary)] sm:text-sm">
                          {slide.bullets.slice(0, 3).map((b, i) => (
                            <p key={i}>{b}</p>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-1 flex-col gap-3 overflow-y-auto pt-1">
                      <div className="pb-2">
                        <h3 className="office-serif text-base font-semibold text-[var(--office-fg)] sm:text-lg">
                          {slide.title}
                        </h3>
                      </div>
                      {slide.bullets.length > 0 && (
                        <ul className="space-y-2 text-xs leading-[1.65] text-[var(--office-fg-secondary)] sm:text-[13px]">
                          {slide.bullets.map((b, i) => (
                            <li key={i} className="flex items-start gap-2">
                              <span
                                aria-hidden="true"
                                className="mt-2 size-1.5 shrink-0 rounded-full bg-[var(--office-vermilion)]/75"
                              />
                              <span>{b}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                  <div className="flex items-center justify-between pt-2 text-[10px] text-[var(--office-fg-muted)] tabular-nums">
                    <span className="truncate">{title}</span>
                    <span className="shrink-0 font-mono">
                      P{slide.page} / {totalPages}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-[var(--office-card-warm)] text-xs text-[var(--office-fg-muted)]">
                  第 {no} 页
                </div>
              )}
            </div>

            {slide?.speakerNotes && notesOpen && (
              <div className="mt-2 rounded-xl bg-[var(--office-muted)] px-3.5 py-2.5 text-xs leading-[1.65] whitespace-pre-wrap text-[var(--office-fg-secondary)]">
                {slide.speakerNotes}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
