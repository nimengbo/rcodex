import '../../widgets/app_modal_bottom_sheet.dart';
import 'package:flutter/material.dart';

import '../../l10n/app_text.dart';
import '../../services/voice/mobile_voice_recorder_service.dart';
import '../../theme/app_floating_style.dart';
import '../../theme/app_motion.dart';
import '../../theme/app_theme_tokens.dart';
import 'unified_composer_voice_controller.dart';

const List<double> _waveEnvelope = [
  0.42,
  0.62,
  0.80,
  0.94,
  1.0,
  0.94,
  0.80,
  0.62,
  0.42,
];

String formatVoiceMmSs(int totalSeconds) {
  final clamped = totalSeconds.clamp(0, 3599);
  final m = (clamped ~/ 60).toString().padLeft(2, '0');
  final s = (clamped % 60).toString().padLeft(2, '0');
  return '$m:$s';
}

/// 9 柱对称包络实时声波（RepaintBoundary 隔离重绘；减动效/测试环境降级为静态 5 格标尺）。
class VoiceWaveformPainter extends CustomPainter {
  const VoiceWaveformPainter({
    required this.level,
    required this.color,
    required this.staticFallback,
  });

  final double level;
  final Color color;
  final bool staticFallback;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.fill;
    final count = staticFallback ? 5 : _waveEnvelope.length;
    const barW = 2.5;
    const gap = 3.0;
    final totalW = count * barW + (count - 1) * gap;
    var x = (size.width - totalW) / 2;
    final midY = size.height / 2;

    for (var i = 0; i < count; i++) {
      final weight = staticFallback
          ? const [0.45, 0.72, 1.0, 0.72, 0.45][i]
          : _waveEnvelope[i];
      final ratio = staticFallback
          ? (0.28 + level.clamp(0.0, 1.0) * 0.55) * weight
          : (0.20 + level.clamp(0.0, 1.0) * 0.80) * weight;
      final barH = (4.0 + ratio * 16.0).clamp(4.0, 20.0);
      final rect = RRect.fromRectAndRadius(
        Rect.fromCenter(center: Offset(x + barW / 2, midY), width: barW, height: barH),
        const Radius.circular(999),
      );
      canvas.drawRRect(rect, paint);
      x += barW + gap;
    }
  }

  @override
  bool shouldRepaint(covariant VoiceWaveformPainter oldDelegate) {
    return (oldDelegate.level - level).abs() > 0.015 ||
        oldDelegate.color != color ||
        oldDelegate.staticFallback != staticFallback;
  }
}

/// 胶囊原地变形内容：左侧红点+计时，中区 9 柱声波，右引导/取消预警（与正常输入行等高零跳动）。
class VoiceRecordingCapsuleContent extends StatelessWidget {
  const VoiceRecordingCapsuleContent({
    super.key,
    required this.controller,
    required this.height,
    required this.onCancelLocked,
  });

  final UnifiedComposerVoiceController controller;
  final double height;
  final VoidCallback onCancelLocked;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final phase = controller.phase;
    final isCancelPreview = phase == ComposerVoicePhase.cancelPreview;
    final isLocked = phase == ComposerVoicePhase.locked;
    final isTranscribing = controller.isTranscribingUi;
    final nearLimit =
        controller.elapsedSec >= MobileVoiceRecorderService.warnDurationSec;
    final timerText = nearLimit
        ? '${formatVoiceMmSs(controller.elapsedSec)} / 01:00'
        : formatVoiceMmSs(controller.elapsedSec);
    final staticWave = !AppMotion.shouldRunAmbientLoop(context);

    return SizedBox(
      height: height,
      child: Row(
        children: [
          if (isLocked)
            IconButton(
              tooltip: context.tr('取消'),
              onPressed: onCancelLocked,
              constraints: const BoxConstraints.tightFor(width: 44, height: 44),
              padding: EdgeInsets.zero,
              color: tokens.textSecondary,
              icon: const Icon(Icons.delete_outline_rounded, size: 20),
            )
          else
            const SizedBox(width: 14),
          if (isTranscribing) ...[
            SizedBox.square(
              dimension: 15,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: tokens.primary,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                phase == ComposerVoicePhase.polishing
                    ? context.tr('整理口语…')
                    : context.tr('听写中…'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w500,
                  color: tokens.textPrimary,
                ),
              ),
            ),
          ] else ...[
            Container(
              width: 7,
              height: 7,
              decoration: BoxDecoration(
                color: tokens.danger,
                shape: BoxShape.circle,
              ),
            ),
            const SizedBox(width: 8),
            Text(
              timerText,
              style: TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                fontFeatures: const [FontFeature.tabularFigures()],
                color: nearLimit ? tokens.danger : tokens.textPrimary,
              ),
            ),
            const SizedBox(width: 10),
            RepaintBoundary(
              child: CustomPaint(
                size: const Size(46.5, 22),
                painter: VoiceWaveformPainter(
                  level: controller.amplitude,
                  color: isCancelPreview ? tokens.danger : tokens.primary,
                  staticFallback: staticWave,
                ),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Align(
                alignment: Alignment.centerRight,
                child: isCancelPreview
                    ? Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            Icons.delete_outline_rounded,
                            size: 15,
                            color: tokens.danger,
                          ),
                          const SizedBox(width: 4),
                          Flexible(
                            child: Text(
                              context.tr('松手取消'),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: tokens.textPrimary,
                              ),
                            ),
                          ),
                        ],
                      )
                    : isLocked
                    ? const SizedBox.shrink()
                    : Text(
                        context.tr('← 滑动取消'),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: tokens.textMuted,
                        ),
                      ),
              ),
            ),
            const SizedBox(width: 8),
          ],
        ],
      ),
    );
  }
}

/// 48×48dp 上滑免手锁扣浮囊（挂载于 transientOverlayWidgets，不计入 dockHeight）。
class VoiceLockOverlayPill extends StatelessWidget {
  const VoiceLockOverlayPill({super.key, required this.lockedHover});

  final bool lockedHover;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final colorScheme = Theme.of(context).colorScheme;
    final reduced = AppMotion.isReduced(context);

    return Align(
      alignment: Alignment.centerRight,
      child: Padding(
        padding: EdgeInsets.zero,
        child: Semantics(
          label: context.tr('上滑锁定免手录音'),
          child: AnimatedScale(
            scale: lockedHover && !reduced ? 1.08 : 1.0,
            duration: AppMotion.resolve(context, AppMotion.snappyDuration),
            curve: AppMotion.bouncyCurve,
            child: Container(
              width: 48,
              height: 48,
              decoration: lockedHover
                  ? BoxDecoration(
                      color: tokens.primary,
                      shape: BoxShape.circle,
                    )
                  : AppFloatingStyle.surface(tokens, circular: true),
              child: Icon(
                lockedHover ? Icons.lock_rounded : Icons.lock_open_rounded,
                size: 20,
                color: lockedHover
                    ? colorScheme.onPrimary
                    : tokens.textSecondary,
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 失败保音恢复条（挂 headerWidgets，距底栏 8dp，radius 14，零额外 Border.all，≤360dp 自动缩图标钮）。
class VoiceFailedDraftBar extends StatelessWidget {
  const VoiceFailedDraftBar({
    super.key,
    required this.draft,
    required this.onRetry,
    required this.onDiscard,
    this.onPreview,
    this.previewing = false,
  });

  final MobileVoiceDraft draft;
  final VoidCallback onRetry;
  final VoidCallback onDiscard;
  final VoidCallback? onPreview;
  final bool previewing;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final compact = MediaQuery.sizeOf(context).width <= 360;

    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Container(
        constraints: const BoxConstraints(minHeight: 48),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: AppFloatingStyle.floatingStrip(
          tokens,
          radius: BorderRadius.circular(14),
          tintAccent: tokens.warning,
        ),
        child: Row(
          children: [
            Icon(Icons.error_outline_rounded, size: 16, color: tokens.warning),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                '${context.tr('识别未成功')} · ${formatVoiceMmSs(draft.durationSec)}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w500,
                  fontFeatures: const [FontFeature.tabularFigures()],
                  color: tokens.textPrimary,
                ),
              ),
            ),
            TextButton(
              onPressed: onRetry,
              style: TextButton.styleFrom(
                minimumSize: const Size(44, 44),
                padding: const EdgeInsets.symmetric(horizontal: 8),
                foregroundColor: tokens.primary,
                textStyle: const TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                ),
              ),
              child: Text(context.tr('重试')),
            ),
            if (onPreview != null)
              compact
                  ? IconButton(
                      tooltip: previewing
                          ? context.tr('停止')
                          : context.tr('试听'),
                      onPressed: onPreview,
                      constraints: const BoxConstraints.tightFor(
                        width: 44,
                        height: 44,
                      ),
                      color: tokens.textSecondary,
                      icon: Icon(
                        previewing
                            ? Icons.stop_rounded
                            : Icons.play_arrow_rounded,
                        size: 20,
                      ),
                    )
                  : TextButton(
                      onPressed: onPreview,
                      style: TextButton.styleFrom(
                        minimumSize: const Size(44, 44),
                        padding: const EdgeInsets.symmetric(horizontal: 8),
                        foregroundColor: tokens.textSecondary,
                        textStyle: const TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                      child: Text(
                        previewing ? context.tr('停止') : context.tr('试听'),
                      ),
                    ),
            compact
                ? IconButton(
                    tooltip: context.tr('丢弃'),
                    onPressed: onDiscard,
                    constraints: const BoxConstraints.tightFor(
                      width: 44,
                      height: 44,
                    ),
                    color: tokens.textSecondary,
                    icon: const Icon(Icons.close_rounded, size: 18),
                  )
                : TextButton(
                    onPressed: onDiscard,
                    style: TextButton.styleFrom(
                      minimumSize: const Size(44, 44),
                      padding: const EdgeInsets.symmetric(horizontal: 8),
                      foregroundColor: tokens.textSecondary,
                      textStyle: const TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                    child: Text(context.tr('丢弃')),
                  ),
          ],
        ),
      ),
    );
  }
}

/// 麦克风权限被拒原生底单（radius 24 + 顶部把手，主按钮跳转系统设置）。
Future<void> showVoicePermissionSheet(
  BuildContext context, {
  required VoidCallback onOpenSettings,
}) {
  final tokens = context.appThemeTokens;
  final colorScheme = Theme.of(context).colorScheme;
  return showAppModalBottomSheet<void>(
    fullWidth: true,
    showDragHandle: false,
    context: context,
    backgroundColor: tokens.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
    ),
    builder: (sheetContext) {
      return SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 10, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 36,
                  height: 4,
                  decoration: BoxDecoration(
                    color: tokens.border,
                    borderRadius: BorderRadius.circular(999),
                  ),
                ),
              ),
              const SizedBox(height: 18),
              Text(
                sheetContext.tr('需要麦克风权限'),
                style: TextStyle(
                  fontSize: 17,
                  fontWeight: FontWeight.w600,
                  color: tokens.textPrimary,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                sheetContext.tr('开启后即可按住说话，语音转文字输入。'),
                style: TextStyle(fontSize: 14, color: tokens.textSecondary),
              ),
              const SizedBox(height: 20),
              FilledButton(
                onPressed: () {
                  Navigator.of(sheetContext).pop();
                  onOpenSettings();
                },
                style: FilledButton.styleFrom(
                  backgroundColor: tokens.primary,
                  foregroundColor: colorScheme.onPrimary,
                  minimumSize: const Size.fromHeight(48),
                  shape: const StadiumBorder(),
                ),
                child: Text(sheetContext.tr('前往系统设置')),
              ),
              const SizedBox(height: 8),
              TextButton(
                onPressed: () => Navigator.of(sheetContext).pop(),
                style: TextButton.styleFrom(
                  minimumSize: const Size.fromHeight(44),
                  foregroundColor: tokens.textSecondary,
                ),
                child: Text(sheetContext.tr('暂不开启')),
              ),
            ],
          ),
        ),
      );
    },
  );
}
