import * as React from "react"
import { AudioLinesIcon, Volume2Icon } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { playConsoleSound, useConsoleSound, type SoundKind } from "@/lib/sound"
import { cn } from "@/lib/utils"
import { fetchOfficeChannels } from "@/office/office-channels-api"
import { OfficeChannelsPanel } from "@/office/views/office-channels-panel"
import { OfficeVoiceSettingsPanel } from "@/office/voice/office-voice-settings-panel"
import {
  BUILTIN_PLUGIN_CHANGE_EVENT,
  isCapabilityPluginEnabled,
} from "@/shells/builtin-plugin-registry"
import type { SettingsShellVariant } from "@/components/settings/settings-registry"

export interface SettingsVoicePanelProps {
  variant: SettingsShellVariant
  onOpenProviders: () => void
  onOpenSkills: () => void
  onSummaryChange?: (summary: string) => void
}

const SOUND_SCENARIOS: ReadonlyArray<{
  kind: SoundKind
  title: string
  desc: string
}> = [
  { kind: "start", title: "任务开始", desc: "助手开始执行任务时" },
  { kind: "complete", title: "任务完成", desc: "交付成品或回复结束时" },
  { kind: "approval", title: "需要确认", desc: "需你批准关键操作时" },
]

/**
 * 统一「语音与通知」面板（双态复用）：
 * 1. 消息提示音开关 + 3 场景真实试听（直接复用 lib/sound.ts）
 * 2. 云语音与热词（完整复用 OfficeVoiceSettingsPanel，关闭态给价值引导卡）
 * 3. 消息推送通道（复用 OfficeChannelsPanel，标题展示已开启通道数）
 */
export function SettingsVoicePanel({
  variant,
  onOpenProviders,
  onOpenSkills,
  onSummaryChange,
}: SettingsVoicePanelProps) {
  const isOffice = variant === "office"
  const { enabled: soundEnabled, toggle: toggleSound } = useConsoleSound()
  const [voicePluginEnabled, setVoicePluginEnabled] = React.useState(() =>
    isCapabilityPluginEnabled("builtin.office-voice", variant)
  )
  const [playingKind, setPlayingKind] = React.useState<SoundKind | null>(null)
  const [channelCount, setChannelCount] = React.useState<{
    loaded: boolean
    enabled: number
  }>({ loaded: false, enabled: 0 })
  const lastPreviewAtRef = React.useRef(0)
  const pulseTimerRef = React.useRef<number | null>(null)
  const onSummaryChangeRef = React.useRef(onSummaryChange)
  React.useLayoutEffect(() => { onSummaryChangeRef.current = onSummaryChange })

  React.useEffect(() => {
    const sync = () =>
      setVoicePluginEnabled(isCapabilityPluginEnabled("builtin.office-voice", variant))
    window.addEventListener(BUILTIN_PLUGIN_CHANGE_EVENT, sync)
    return () => window.removeEventListener(BUILTIN_PLUGIN_CHANGE_EVENT, sync)
  }, [variant])

  React.useEffect(() => {
    let alive = true
    void fetchOfficeChannels()
      .then((dir) => {
        if (!alive) return
        const enabled = dir.channels.filter((c) => c.enabled).length
        setChannelCount({ loaded: true, enabled })
      })
      .catch(() => {
        if (!alive) return
        setChannelCount({ loaded: true, enabled: 0 })
      })
    return () => {
      alive = false
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current)
      }
    }
  }, [])

  React.useEffect(() => {
    if (!channelCount.loaded) return
    onSummaryChangeRef.current?.(
      channelCount.enabled > 0
        ? `已开启 ${channelCount.enabled} 个通道`
        : soundEnabled
          ? "提示音已开启"
          : "未配置通道"
    )
  }, [channelCount, soundEnabled])

  const handlePreviewSound = React.useCallback((kind: SoundKind) => {
    const now = Date.now()
    if (now - lastPreviewAtRef.current < 300) return
    lastPreviewAtRef.current = now

    setPlayingKind(kind)
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current)
    }
    pulseTimerRef.current = window.setTimeout(() => {
      setPlayingKind((curr) => (curr === kind ? null : curr))
    }, 450)

    void playConsoleSound(kind)
      .then(() => {
        if (!soundEnabled) {
          toast.add({ title: "试听效果 · 开启上方开关后生效", type: "info" })
        }
      })
      .catch(() => {
        toast.add({ title: "当前浏览器暂无法播放提示音", type: "warning" })
      })
  }, [soundEnabled])

  return (
    <div className="flex flex-col gap-6">
      {/* 1. 消息提示音 + 3 场景试听 */}
      <div data-settings-anchor="sound" className="rounded-2xl">
        <h3
          className={cn(
            "mb-2 px-1 text-xs font-medium",
            isOffice ? "text-[var(--office-fg-muted)]" : "text-muted-foreground"
          )}
        >
          提示音
        </h3>
        <div
          className={cn(
            "flex flex-col gap-1.5 overflow-hidden rounded-2xl",
            isOffice
              ? "bg-[var(--office-card)]"
              : "bg-card"
          )}
        >
          <div className="flex min-h-[54px] items-center justify-between gap-4 px-4 py-3">
            <span className="text-[13px] font-medium">消息提示音</span>
            <Switch
              checked={soundEnabled}
              onCheckedChange={() => toggleSound()}
              aria-label="消息提示音"
            />
          </div>

          {SOUND_SCENARIOS.map((item) => {
            const isPlaying = playingKind === item.kind
            return (
              <div
                key={item.kind}
                className={cn(
                  "flex min-h-[52px] items-center justify-between gap-3 px-4 py-2.5 transition-opacity duration-150",
                  !soundEnabled && "opacity-65"
                )}
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium">{item.title}</div>
                  <div
                    className={cn(
                      "text-xs",
                      isOffice ? "text-[var(--office-fg-muted)]" : "text-muted-foreground"
                    )}
                  >
                    {item.desc}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handlePreviewSound(item.kind)}
                  aria-label={`试听${item.title}提示音`}
                  className={cn(
                    "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] px-3 text-xs font-medium transition-colors max-sm:min-h-[44px] max-sm:px-3.5",
                    isOffice
                      ? "bg-[var(--office-muted)] text-[var(--office-fg)] hover:bg-[var(--office-hover)]"
                      : "bg-muted text-foreground hover:bg-accent"
                  )}
                >
                  <Volume2Icon
                    aria-hidden="true"
                    className={cn(
                      "size-3.5 shrink-0",
                      isPlaying && "animate-pulse",
                      isPlaying &&
                        (isOffice
                          ? "text-[var(--office-vermilion-text)]"
                          : "text-primary")
                    )}
                  />
                  <span>试听</span>
                </button>
              </div>
            )
          })}
        </div>
      </div>

      {/* 2. 云语音与热词（完整复用最新双轨语音与本机音色） */}
      <div data-settings-anchor="cloud-voice" className="rounded-2xl">
        <h3
          className={cn(
            "mb-2 px-1 text-xs font-medium",
            isOffice ? "text-[var(--office-fg-muted)]" : "text-muted-foreground"
          )}
        >
          云语音与热词
        </h3>
        {voicePluginEnabled ? (
          <OfficeVoiceSettingsPanel embedded={variant} onOpenProviders={onOpenProviders} />
        ) : (
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-4 rounded-2xl p-4",
              isOffice ? "bg-[var(--office-card)]" : "bg-card"
            )}
          >
            <div className="flex min-w-0 items-center gap-3.5">
              <span
                className={cn(
                  "flex size-10 shrink-0 items-center justify-center rounded-[var(--radius-lg)]",
                  isOffice ? "bg-[var(--office-muted)]" : "bg-muted"
                )}
              >
                <AudioLinesIcon
                  aria-hidden="true"
                  className={cn(
                    "size-5",
                    isOffice ? "text-[var(--office-fg-secondary)]" : "text-muted-foreground"
                  )}
                />
              </span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[13.5px] font-semibold">语音助手已关闭</span>
                <span
                  className={cn(
                    "text-xs leading-snug",
                    isOffice ? "text-[var(--office-fg-muted)]" : "text-muted-foreground"
                  )}
                >
                  开启后支持语音转文字快速派活，以及回复内容一键语音播报
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenSkills}
              className={cn(
                "inline-flex h-8 shrink-0 items-center rounded-full px-4 text-xs font-semibold transition-opacity hover:opacity-90 max-sm:min-h-[44px]",
                isOffice
                  ? "bg-[var(--office-primary)] text-[var(--office-primary-fg)]"
                  : "bg-primary text-primary-foreground"
              )}
            >
              去开启
            </button>
          </div>
        )}
      </div>

      {/* 3. 消息推送通道 */}
      <div data-settings-anchor="channels" className="rounded-2xl">
        <div className="mb-2 flex items-center justify-between gap-2 px-1">
          <h3
            className={cn(
              "text-xs font-medium",
              isOffice ? "text-[var(--office-fg-muted)]" : "text-muted-foreground"
            )}
          >
            消息推送通道
          </h3>
          {channelCount.loaded && (
            <span
              className={cn(
                "text-xs tabular-nums",
                channelCount.enabled > 0
                  ? "font-medium text-[var(--success-foreground)]"
                  : isOffice
                    ? "text-[var(--office-fg-muted)]"
                    : "text-muted-foreground"
              )}
            >
              {channelCount.enabled > 0
                ? `已开启 ${channelCount.enabled} 个通道`
                : "未配置"}
            </span>
          )}
        </div>
        <OfficeChannelsPanel embedded={variant} onOpenSkills={onOpenSkills} />
      </div>
    </div>
  )
}
