/// 记忆整理 7:5 双可视化图表（1:1 对齐 Console memory-dream-charts.tsx）。
/// - DreamTrendChart：14 天归并源条数 vs 合并产出条数双序列柱图 + Hover Tooltip；
/// - DreamSimilarityChart：相似度分桶直方图 + 灰区下限/自动合并双竖向虚线阈值标尺联动预览。
library;

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'memory_v2_models.dart';

final class DreamTrendChart extends StatefulWidget {
  const DreamTrendChart({super.key, required this.points});

  final List<DreamTrendPoint> points;

  @override
  State<DreamTrendChart> createState() => _DreamTrendChartState();
}

class _DreamTrendChartState extends State<DreamTrendChart> {
  int? _hoverIndex;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final success = tokens.semantic(DesktopTone.success);
    final pts = widget.points;
    final maxVal = pts.fold<int>(
      1,
      (m, p) => math.max(m, math.max(p.archivedSources, p.mergedClusters)),
    );

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: tokens.card,
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '近 14 天整理趋势',
                      style: DesktopType.body.copyWith(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '归并源记忆与合并产出对比',
                      style: DesktopType.caption.copyWith(
                        fontSize: 11.5,
                        color: tokens.textMuted,
                      ),
                    ),
                  ],
                ),
              ),
              _LegendDot(color: tokens.primary, label: '归并源条数'),
              const SizedBox(width: 12),
              _LegendDot(color: success.base, label: '合并产出'),
            ],
          ),
          const SizedBox(height: 16),
          if (pts.isEmpty)
            const SizedBox(
              height: 168,
              child: Center(
                child: Text('暂无趋势数据', style: DesktopType.caption),
              ),
            )
          else ...[
            SizedBox(
              height: 168,
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  for (var i = 0; i < pts.length; i++)
                    Expanded(
                      child: MouseRegion(
                        onEnter: (_) => setState(() => _hoverIndex = i),
                        onExit: (_) => setState(() => _hoverIndex = null),
                        child: Tooltip(
                          message:
                              '${pts[i].date}\n归并源：${pts[i].archivedSources} · 产出：${pts[i].mergedClusters} · 节省：${pts[i].tokensSaved} tok',
                          child: Container(
                            margin: const EdgeInsets.symmetric(horizontal: 2),
                            decoration: BoxDecoration(
                              color: _hoverIndex == i
                                  ? tokens.sidebarActive.withValues(alpha: 0.45)
                                  : Colors.transparent,
                              borderRadius: BorderRadius.circular(
                                DesktopRadius.sm,
                              ),
                            ),
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.end,
                              children: [
                                Expanded(
                                  child: Align(
                                    alignment: Alignment.bottomCenter,
                                    child: Row(
                                      mainAxisAlignment:
                                          MainAxisAlignment.center,
                                      crossAxisAlignment:
                                          CrossAxisAlignment.end,
                                      children: [
                                        _Bar(
                                          ratio: pts[i].archivedSources / maxVal,
                                          color: tokens.primary.withValues(
                                            alpha: 0.85,
                                          ),
                                        ),
                                        const SizedBox(width: 2),
                                        _Bar(
                                          ratio: pts[i].mergedClusters / maxVal,
                                          color: success.base,
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                                const SizedBox(height: 6),
                                Text(
                                  pts[i].date.length >= 10
                                      ? pts[i].date.substring(5)
                                      : pts[i].date,
                                  maxLines: 1,
                                  overflow: TextOverflow.clip,
                                  style: DesktopType.caption.copyWith(
                                    fontSize: 9.5,
                                    color: tokens.textMuted,
                                    fontFeatures: const [
                                      FontFeature.tabularFigures(),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

final class DreamSimilarityChart extends StatelessWidget {
  const DreamSimilarityChart({
    super.key,
    required this.buckets,
    required this.grayZoneMin,
    required this.autoMergeMin,
  });

  final List<DreamSimilarityBucketModel> buckets;
  final double grayZoneMin;
  final double autoMergeMin;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final warning = tokens.semantic(DesktopTone.warning);
    final maxCount = buckets.fold<int>(1, (m, b) => math.max(m, b.count));

    double markerX(double threshold) =>
        ((threshold - 0.60) / (1.0 - 0.60)).clamp(0.0, 1.0);

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: tokens.card,
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '相似度分布与双阈值',
                      style: DesktopType.body.copyWith(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '灰区 ${grayZoneMin.toStringAsFixed(2)} · 自动合并 ${autoMergeMin.toStringAsFixed(2)}',
                      style: DesktopType.caption.copyWith(
                        fontSize: 11.5,
                        color: tokens.textMuted,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                  ],
                ),
              ),
              _LegendDot(color: warning.base, label: '灰区'),
              const SizedBox(width: 10),
              _LegendDot(color: tokens.primary, label: '自动合并'),
            ],
          ),
          const SizedBox(height: 16),
          if (buckets.isEmpty)
            const SizedBox(
              height: 168,
              child: Center(
                child: Text('暂无相似度分布数据', style: DesktopType.caption),
              ),
            )
          else
            SizedBox(
              height: 168,
              child: LayoutBuilder(
                builder: (context, constraints) {
                  final chartH = constraints.maxHeight - 22;
                  final chartW = constraints.maxWidth;
                  return Stack(
                    clipBehavior: Clip.none,
                    children: [
                      Column(
                        children: [
                          SizedBox(
                            height: chartH,
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.end,
                              children: [
                                for (final b in buckets)
                                  Expanded(
                                    child: Tooltip(
                                      message:
                                          '${b.bucket}\n候选：${b.count} · 已合并：${b.mergedCount}',
                                      child: Padding(
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: 2,
                                        ),
                                        child: LayoutBuilder(
                                          builder: (_, c) {
                                            final h = math.max(
                                              b.count > 0 ? 4.0 : 0.0,
                                              c.maxHeight *
                                                  (b.count / maxCount),
                                            );
                                            final isAuto =
                                                b.min >= autoMergeMin ||
                                                b.max >= autoMergeMin;
                                            final isGray =
                                                !isAuto &&
                                                b.max >= grayZoneMin;
                                            final barColor = isAuto
                                                ? tokens.primary
                                                : (isGray
                                                      ? warning.base
                                                      : tokens.muted);
                                            return Align(
                                              alignment: Alignment.bottomCenter,
                                              child: Container(
                                                height: h,
                                                decoration: BoxDecoration(
                                                  color: barColor,
                                                  borderRadius:
                                                      const BorderRadius.vertical(
                                                        top: Radius.circular(4),
                                                      ),
                                                ),
                                              ),
                                            );
                                          },
                                        ),
                                      ),
                                    ),
                                  ),
                              ],
                            ),
                          ),
                          const SizedBox(height: 6),
                          Row(
                            children: [
                              for (final b in buckets)
                                Expanded(
                                  child: Text(
                                    b.bucket,
                                    textAlign: TextAlign.center,
                                    maxLines: 1,
                                    overflow: TextOverflow.clip,
                                    style: DesktopType.caption.copyWith(
                                      fontSize: 9.5,
                                      color: tokens.textMuted,
                                      fontFeatures: const [
                                        FontFeature.tabularFigures(),
                                      ],
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ],
                      ),
                      Positioned(
                        left: (chartW * markerX(grayZoneMin)).clamp(
                          0,
                          math.max(0, chartW - 2),
                        ),
                        top: 0,
                        height: chartH,
                        child: _DashedRule(
                          color: warning.base,
                          labelColor: Colors.white,
                          label: grayZoneMin.toStringAsFixed(2),
                        ),
                      ),
                      Positioned(
                        left: (chartW * markerX(autoMergeMin)).clamp(
                          0,
                          math.max(0, chartW - 2),
                        ),
                        top: 0,
                        height: chartH,
                        child: _DashedRule(
                          color: tokens.primary,
                          labelColor: tokens.onPrimary,
                          label: autoMergeMin.toStringAsFixed(2),
                        ),
                      ),
                    ],
                  );
                },
              ),
            ),
        ],
      ),
    );
  }
}

final class _Bar extends StatelessWidget {
  const _Bar({required this.ratio, required this.color});

  final double ratio;
  final Color color;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (_, c) {
      final h = ratio <= 0 ? 0.0 : math.max(4.0, c.maxHeight * ratio);
      return Container(
        width: 7,
        height: h,
        decoration: BoxDecoration(
          color: color,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(3)),
        ),
      );
    },
  );
}

final class _DashedRule extends StatelessWidget {
  const _DashedRule({
    required this.color,
    required this.labelColor,
    required this.label,
  });

  final Color color;
  final Color labelColor;
  final String label;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return CustomPaint(
      painter: _DashedLinePainter(color),
      child: Align(
        alignment: Alignment.topCenter,
        child: Container(
          margin: const EdgeInsets.only(top: 2),
          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
          decoration: BoxDecoration(
            color: color,
            borderRadius: BorderRadius.circular(3),
            border: Border.all(color: tokens.card),
          ),
          child: Text(
            label,
            style: DesktopType.caption.copyWith(
              fontSize: 9,
              fontWeight: FontWeight.w600,
              color: labelColor,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ),
      ),
    );
  }
}

final class _DashedLinePainter extends CustomPainter {
  const _DashedLinePainter(this.color);

  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 1.5;
    double y = 0;
    while (y < size.height) {
      canvas.drawLine(
        Offset(size.width / 2, y),
        Offset(size.width / 2, math.min(y + 4, size.height)),
        paint,
      );
      y += 7;
    }
  }

  @override
  bool shouldRepaint(covariant _DashedLinePainter oldDelegate) =>
      oldDelegate.color != color;
}

final class _LegendDot extends StatelessWidget {
  const _LegendDot({required this.color, required this.label});

  final Color color;
  final String label;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 8,
          height: 8,
          decoration: BoxDecoration(
            color: color,
            borderRadius: BorderRadius.circular(2),
          ),
        ),
        const SizedBox(width: 5),
        Text(
          label,
          style: DesktopType.caption.copyWith(
            fontSize: 11,
            color: tokens.textMuted,
          ),
        ),
      ],
    );
  }
}
