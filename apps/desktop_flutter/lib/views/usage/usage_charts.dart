/// 用量分析 1:1 可视化图表组件（趋势图、模型环形占比、周内活跃柱图、年度活跃热力图）。
library;

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'usage_analytics_models.dart';

/// 用量趋势双系列面积折线图（支持鼠标悬停节点交互）。
final class UsageTrendChart extends StatefulWidget {
  const UsageTrendChart({
    super.key,
    required this.points,
    required this.showRaw,
    required this.showEffective,
    required this.onHoverPoint,
  });

  final List<UsageTrendPoint> points;
  final bool showRaw;
  final bool showEffective;
  final ValueChanged<UsageTrendPoint?> onHoverPoint;

  @override
  State<UsageTrendChart> createState() => _UsageTrendChartState();
}

final class _UsageTrendChartState extends State<UsageTrendChart> {
  int? _hoverIndex;
  Offset? _hoverPos;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    if (widget.points.isEmpty) {
      return SizedBox(
        height: 210,
        child: Center(
          child: Text(
            '当前周期暂无趋势数据',
            style: DesktopType.caption.copyWith(color: tokens.textMuted),
          ),
        ),
      );
    }

    final hovered =
        _hoverIndex != null &&
            _hoverIndex! >= 0 &&
            _hoverIndex! < widget.points.length
        ? widget.points[_hoverIndex!]
        : null;

    return SizedBox(
      height: 220,
      child: LayoutBuilder(
        builder: (context, constraints) {
          final showRight =
              _hoverPos != null && _hoverPos!.dx < constraints.maxWidth * 0.58;
          final tooltipLeft = (_hoverPos == null
                  ? 56.0
                  : (showRight
                        ? (_hoverPos!.dx + 14).clamp(
                            48.0,
                            math.max(48.0, constraints.maxWidth - 190),
                          )
                        : (_hoverPos!.dx - 190).clamp(
                            48.0,
                            math.max(48.0, constraints.maxWidth - 190),
                          )))
              .toDouble();
          return MouseRegion(
            onExit: (_) {
              if (_hoverIndex != null) {
                setState(() {
                  _hoverIndex = null;
                  _hoverPos = null;
                });
                widget.onHoverPoint(null);
              }
            },
            onHover: (event) {
              if (widget.points.isEmpty) return;
              const leftPad = 48.0;
              const rightPad = 14.0;
              final plotW = math.max(
                1.0,
                constraints.maxWidth - leftPad - rightPad,
              );
              final relX = (event.localPosition.dx - leftPad).clamp(0.0, plotW);
              final idx = widget.points.length == 1
                  ? 0
                  : ((relX / plotW) * (widget.points.length - 1)).round().clamp(
                      0,
                      widget.points.length - 1,
                    );
              setState(() {
                _hoverPos = event.localPosition;
                if (idx != _hoverIndex) {
                  _hoverIndex = idx;
                  widget.onHoverPoint(widget.points[idx]);
                }
              });
            },
            child: Stack(
              children: [
                CustomPaint(
                  size: Size(constraints.maxWidth, 220),
                  painter: _UsageTrendPainter(
                    points: widget.points,
                    showRaw: widget.showRaw,
                    showEffective: widget.showEffective,
                    hoverIndex: _hoverIndex,
                    rawColor: tokens.chart1,
                    effectiveColor: tokens.chart2,
                    gridColor: tokens.drawerHairline,
                    textColor: tokens.textMuted,
                  ),
                ),
                if (hovered != null)
                  Positioned(
                    top: 10,
                    left: tooltipLeft,
                    child: IgnorePointer(
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(minWidth: 168),
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 8,
                          ),
                          decoration: BoxDecoration(
                            color: tokens.popover.withValues(alpha: 0.94),
                            borderRadius: BorderRadius.circular(
                              DesktopRadius.md,
                            ),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                hovered.label,
                                style: DesktopType.caption.copyWith(
                                  fontWeight: FontWeight.w600,
                                  color: tokens.textPrimary,
                                ),
                              ),
                              const SizedBox(height: 4),
                              Text(
                                '原始 ${formatExactTokens(hovered.rawTokens)}',
                                style: DesktopType.code.copyWith(
                                  fontFeatures: DesktopType.figures,
                                  fontSize: 11,
                                  color: tokens.chart1,
                                ),
                              ),
                              Text(
                                '有效 ${formatExactTokens(hovered.effectiveTokens)}',
                                style: DesktopType.code.copyWith(
                                  fontFeatures: DesktopType.figures,
                                  fontSize: 11,
                                  color: tokens.chart2,
                                ),
                              ),
                              if (hovered.cacheHitRate != null)
                                Text(
                                  '缓存命中 ${hovered.cacheHitRate!.toStringAsFixed(1)}%',
                                  style: DesktopType.caption.copyWith(
                                    fontSize: 10.5,
                                    color: tokens.textMuted,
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
          );
        },
      ),
    );
  }
}

final class _UsageTrendPainter extends CustomPainter {
  const _UsageTrendPainter({
    required this.points,
    required this.showRaw,
    required this.showEffective,
    required this.hoverIndex,
    required this.rawColor,
    required this.effectiveColor,
    required this.gridColor,
    required this.textColor,
  });

  final List<UsageTrendPoint> points;
  final bool showRaw;
  final bool showEffective;
  final int? hoverIndex;
  final Color rawColor;
  final Color effectiveColor;
  final Color gridColor;
  final Color textColor;

  @override
  void paint(Canvas canvas, Size size) {
    const leftPad = 48.0;
    const rightPad = 14.0;
    const topPad = 12.0;
    const bottomPad = 24.0;
    final plotW = math.max(1.0, size.width - leftPad - rightPad);
    final plotH = math.max(1.0, size.height - topPad - bottomPad);

    var maxVal = 1;
    for (final p in points) {
      if (showRaw && p.rawTokens > maxVal) maxVal = p.rawTokens;
      if (showEffective && p.effectiveTokens > maxVal) {
        maxVal = p.effectiveTokens;
      }
    }

    final gridPaint = Paint()
      ..color = gridColor
      ..strokeWidth = 1;
    final labelStyle = DesktopType.code.copyWith(fontFeatures: DesktopType.figures,
      fontSize: 10,
      color: textColor,
    );

    // 4 条水平网格线 + Y 轴紧凑刻度
    for (var i = 0; i <= 3; i++) {
      final ratio = i / 3;
      final y = topPad + plotH * (1 - ratio);
      canvas.drawLine(Offset(leftPad, y), Offset(leftPad + plotW, y), gridPaint);
      final tickVal = (maxVal * ratio).round();
      final tp = TextPainter(
        text: TextSpan(text: formatCompactTokens(tickVal), style: labelStyle),
        textDirection: TextDirection.ltr,
      )..layout();
      tp.paint(canvas, Offset(leftPad - tp.width - 6, y - tp.height / 2));
    }

    Offset pointAt(int idx, int value) {
      final x = points.length == 1
          ? leftPad + plotW / 2
          : leftPad + (plotW * idx / (points.length - 1));
      final y = topPad + plotH * (1 - (value / maxVal).clamp(0.0, 1.0));
      return Offset(x, y);
    }

    void drawSeries(List<int> values, Color color) {
      if (values.isEmpty) return;
      final linePath = Path();
      final areaPath = Path();
      for (var i = 0; i < values.length; i++) {
        final pt = pointAt(i, values[i]);
        if (i == 0) {
          linePath.moveTo(pt.dx, pt.dy);
          areaPath.moveTo(pt.dx, topPad + plotH);
          areaPath.lineTo(pt.dx, pt.dy);
        } else {
          final prev = pointAt(i - 1, values[i - 1]);
          final midX = (prev.dx + pt.dx) / 2;
          linePath.cubicTo(midX, prev.dy, midX, pt.dy, pt.dx, pt.dy);
          areaPath.cubicTo(midX, prev.dy, midX, pt.dy, pt.dx, pt.dy);
        }
        if (i == values.length - 1) {
          areaPath.lineTo(pt.dx, topPad + plotH);
          areaPath.close();
        }
      }

      canvas.drawPath(
        areaPath,
        Paint()
          ..shader = LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [
              color.withValues(alpha: 0.22),
              color.withValues(alpha: 0.01),
            ],
          ).createShader(Rect.fromLTWH(leftPad, topPad, plotW, plotH)),
      );
      canvas.drawPath(
        linePath,
        Paint()
          ..color = color
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.0
          ..strokeCap = StrokeCap.round,
      );
    }

    if (showRaw) {
      drawSeries(points.map((e) => e.rawTokens).toList(), rawColor);
    }
    if (showEffective) {
      drawSeries(points.map((e) => e.effectiveTokens).toList(), effectiveColor);
    }

    // X 轴稀疏标签（最多 6 个）
    final step = math.max(1, (points.length / 5).ceil());
    for (var i = 0; i < points.length; i++) {
      if (i % step != 0 && i != points.length - 1) continue;
      final pt = pointAt(i, 0);
      final tp = TextPainter(
        text: TextSpan(text: points[i].label, style: labelStyle),
        textDirection: TextDirection.ltr,
      )..layout();
      final x = (pt.dx - tp.width / 2).clamp(
        leftPad,
        leftPad + plotW - tp.width,
      );
      tp.paint(canvas, Offset(x, topPad + plotH + 6));
    }

    // 悬停参考线与节点圆点
    final hi = hoverIndex;
    if (hi != null && hi >= 0 && hi < points.length) {
      final p = points[hi];
      final x = pointAt(hi, 0).dx;
      canvas.drawLine(
        Offset(x, topPad),
        Offset(x, topPad + plotH),
        Paint()
          ..color = textColor.withValues(alpha: 0.45)
          ..strokeWidth = 1,
      );
      if (showRaw) {
        canvas.drawCircle(
          pointAt(hi, p.rawTokens),
          4,
          Paint()..color = rawColor,
        );
      }
      if (showEffective) {
        canvas.drawCircle(
          pointAt(hi, p.effectiveTokens),
          4,
          Paint()..color = effectiveColor,
        );
      }
    }
  }

  @override
  bool shouldRepaint(covariant _UsageTrendPainter oldDelegate) =>
      oldDelegate.points != points ||
      oldDelegate.showRaw != showRaw ||
      oldDelegate.showEffective != showEffective ||
      oldDelegate.hoverIndex != hoverIndex ||
      oldDelegate.rawColor != rawColor ||
      oldDelegate.effectiveColor != effectiveColor;
}

/// 模型消耗占比环形图（前 4 模型 + 其他）。
final class UsageModelDonutChart extends StatelessWidget {
  const UsageModelDonutChart({super.key, required this.models});

  final List<UsageRankingRow> models;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final palette = [
      tokens.chart1,
      tokens.chart2,
      tokens.chart3,
      tokens.chart4,
      tokens.chart5,
    ];
    final nonZero = models.where((m) => m.rawTokens > 0).toList();
    if (nonZero.isEmpty) {
      return SizedBox(
        height: 150,
        child: Center(
          child: Text(
            '暂无模型占比数据',
            style: DesktopType.caption.copyWith(color: tokens.textMuted),
          ),
        ),
      );
    }

    final top = nonZero.take(4).toList();
    final restSum = nonZero
        .skip(4)
        .fold<int>(0, (sum, r) => sum + r.rawTokens);
    final slices = <({String label, int value, Color color})>[
      for (var i = 0; i < top.length; i++)
        (label: top[i].label, value: top[i].rawTokens, color: palette[i]),
      if (restSum > 0) (label: '其他', value: restSum, color: palette[4]),
    ];
    final total = slices.fold<int>(0, (sum, s) => sum + s.value);

    return Row(
      children: [
        SizedBox(
          width: 112,
          height: 112,
          child: Stack(
            alignment: Alignment.center,
            children: [
              CustomPaint(
                size: const Size(112, 112),
                painter: _DonutPainter(
                  slices: slices,
                  total: math.max(1, total),
                  trackColor: tokens.muted,
                ),
              ),
              Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    formatCompactTokens(total),
                    style: DesktopType.code.copyWith(fontFeatures: DesktopType.figures,
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: tokens.textPrimary,
                    ),
                  ),
                  Text(
                    '总 Token',
                    style: DesktopType.caption.copyWith(
                      fontSize: 10,
                      color: tokens.textMuted,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        const SizedBox(width: 14),
        Expanded(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              for (final s in slices)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 3),
                  child: Row(
                    children: [
                      Container(
                        width: 8,
                        height: 8,
                        decoration: BoxDecoration(
                          color: s.color,
                          borderRadius: BorderRadius.circular(2),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          s.label,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: DesktopType.caption.copyWith(
                            fontSize: 11.5,
                            color: tokens.textSecondary,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Text(
                        '${((s.value / math.max(1, total)) * 100).toStringAsFixed(1)}%',
                        style: DesktopType.code.copyWith(fontFeatures: DesktopType.figures,
                          fontSize: 11,
                          color: tokens.textMuted,
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

final class _DonutPainter extends CustomPainter {
  const _DonutPainter({
    required this.slices,
    required this.total,
    required this.trackColor,
  });

  final List<({String label, int value, Color color})> slices;
  final int total;
  final Color trackColor;

  @override
  void paint(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    final radius = math.min(size.width, size.height) / 2 - 10;
    const stroke = 13.0;
    final rect = Rect.fromCircle(center: center, radius: radius);

    canvas.drawArc(
      rect,
      0,
      math.pi * 2,
      false,
      Paint()
        ..color = trackColor
        ..style = PaintingStyle.stroke
        ..strokeWidth = stroke,
    );

    var startAngle = -math.pi / 2;
    for (final s in slices) {
      final sweep = (s.value / total) * math.pi * 2;
      if (sweep <= 0) continue;
      canvas.drawArc(
        rect,
        startAngle,
        math.max(0.02, sweep - 0.03),
        false,
        Paint()
          ..color = s.color
          ..style = PaintingStyle.stroke
          ..strokeWidth = stroke
          ..strokeCap = StrokeCap.butt,
      );
      startAngle += sweep;
    }
  }

  @override
  bool shouldRepaint(covariant _DonutPainter oldDelegate) =>
      oldDelegate.slices != slices || oldDelegate.total != total;
}

/// 周内活跃节奏柱状图（周一至周日累计分布）。
final class UsageWeekdayChart extends StatelessWidget {
  const UsageWeekdayChart({super.key, required this.days});

  final List<UsageDailyActivityPoint> days;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    const labels = ['一', '二', '三', '四', '五', '六', '日'];
    final buckets = List<int>.filled(7, 0);
    for (final d in days) {
      final dt = DateTime.tryParse(d.date);
      if (dt == null) continue;
      final idx = (dt.weekday - 1).clamp(0, 6);
      buckets[idx] += d.rawTokens > 0 ? d.rawTokens : d.effectiveTokens;
    }
    final maxVal = buckets.reduce(math.max);
    if (maxVal <= 0) {
      return SizedBox(
        height: 112,
        child: Center(
          child: Text(
            '暂无周内活跃分布',
            style: DesktopType.caption.copyWith(color: tokens.textMuted),
          ),
        ),
      );
    }

    return SizedBox(
      height: 116,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          for (var i = 0; i < 7; i++)
            Expanded(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    Expanded(
                      child: Align(
                        alignment: Alignment.bottomCenter,
                        child: Tooltip(
                          message:
                              '周${labels[i]} · ${formatCompactTokens(buckets[i])} Token',
                          child: FractionallySizedBox(
                            heightFactor: (buckets[i] / maxVal).clamp(
                              0.06,
                              1.0,
                            ),
                            widthFactor: 0.72,
                            child: Container(
                              decoration: BoxDecoration(
                                color: buckets[i] == maxVal
                                    ? tokens.chart2
                                    : tokens.chart1.withValues(alpha: 0.72),
                                borderRadius: BorderRadius.circular(4),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      labels[i],
                      style: DesktopType.caption.copyWith(
                        fontSize: 11,
                        color: tokens.textMuted,
                      ),
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// 年度活跃分布热力图（53 周 × 7 天）。
final class UsageActivityHeatmap extends StatelessWidget {
  const UsageActivityHeatmap({
    super.key,
    required this.days,
    required this.onHoverDay,
  });

  final List<UsageDailyActivityPoint> days;
  final ValueChanged<UsageDailyActivityPoint?> onHoverDay;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final byDate = <String, UsageDailyActivityPoint>{
      for (final d in days) d.date: d,
    };
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final start = today.subtract(const Duration(days: 52 * 7 + 6));
    final startMonday = start.subtract(Duration(days: start.weekday - 1));

    var maxTokens = 1;
    for (final d in days) {
      if (d.rawTokens > maxTokens) maxTokens = d.rawTokens;
    }

    Color cellColor(int value) {
      if (value <= 0) return tokens.muted;
      final ratio = value / maxTokens;
      if (ratio < 0.25) return tokens.chart2.withValues(alpha: 0.28);
      if (ratio < 0.5) return tokens.chart2.withValues(alpha: 0.52);
      if (ratio < 0.75) return tokens.chart2.withValues(alpha: 0.76);
      return tokens.chart2;
    }

    String isoDate(DateTime dt) =>
        '${dt.year.toString().padLeft(4, '0')}-${dt.month.toString().padLeft(2, '0')}-${dt.day.toString().padLeft(2, '0')}';

    // 统计每列首个有效月份，用于顶部月份刻度标签
    final weekMonthLabels = List<String?>.filled(53, null);
    int? prevMonth;
    for (var w = 0; w < 53; w++) {
      final monday = startMonday.add(Duration(days: w * 7));
      if (!monday.isAfter(today) && monday.month != prevMonth) {
        weekMonthLabels[w] = '${monday.month}月';
        prevMonth = monday.month;
      }
    }
    const weekdayLabels = ['一', '', '三', '', '五', '', ''];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        LayoutBuilder(
          builder: (context, constraints) {
            // 按可用宽度自适应 53 周方格尺寸，避免宽屏右侧大面积留白
            const leftColWidth = 22.0;
            const gap = 3.0;
            final available = constraints.maxWidth - leftColWidth;
            final cellSize = ((available / 53) - gap).clamp(10.0, 20.0);
            final rowStep = cellSize + gap;
            return SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // 左侧周几标签列
                  Padding(
                    padding: const EdgeInsets.only(top: 16, right: 6),
                    child: Column(
                      children: [
                        for (var d = 0; d < 7; d++)
                          SizedBox(
                            height: rowStep,
                            child: Align(
                              alignment: Alignment.centerLeft,
                              child: Text(
                                weekdayLabels[d],
                                style: DesktopType.caption.copyWith(
                                  fontSize: 9.5,
                                  color: tokens.textMuted,
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                  for (var w = 0; w < 53; w++)
                    Padding(
                      padding: EdgeInsets.only(right: w == 52 ? 0 : gap),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          SizedBox(
                            height: 16,
                            width: cellSize,
                            child: Text(
                              weekMonthLabels[w] ?? '',
                              softWrap: false,
                              overflow: TextOverflow.visible,
                              style: DesktopType.caption.copyWith(
                                fontSize: 9.5,
                                color: tokens.textMuted,
                              ),
                            ),
                          ),
                          for (var d = 0; d < 7; d++)
                            Builder(
                              builder: (context) {
                                final cellDate = startMonday.add(
                                  Duration(days: w * 7 + d),
                                );
                                final future = cellDate.isAfter(today);
                                final key = isoDate(cellDate);
                                final point = byDate[key];
                                final val = point?.rawTokens ?? 0;
                                return Padding(
                                  padding: const EdgeInsets.only(bottom: gap),
                                  child: MouseRegion(
                                    onEnter: (_) => onHoverDay(
                                      point ??
                                          UsageDailyActivityPoint(
                                            date: key,
                                            rawTokens: 0,
                                            effectiveTokens: 0,
                                            sessionCount: 0,
                                          ),
                                    ),
                                    onExit: (_) => onHoverDay(null),
                                    child: Container(
                                      width: cellSize,
                                      height: cellSize,
                                      decoration: BoxDecoration(
                                        color: future
                                            ? Colors.transparent
                                            : cellColor(val),
                                        borderRadius: BorderRadius.circular(2),
                                      ),
                                    ),
                                  ),
                                );
                              },
                            ),
                        ],
                      ),
                    ),
                ],
              ),
            );
          },
        ),
        const SizedBox(height: 8),
        Row(
          mainAxisAlignment: MainAxisAlignment.end,
          children: [
            Text(
              '少',
              style: DesktopType.caption.copyWith(
                fontSize: 10.5,
                color: tokens.textMuted,
              ),
            ),
            const SizedBox(width: 6),
            for (final alpha in [0.0, 0.28, 0.52, 0.76, 1.0])
              Container(
                width: 10,
                height: 10,
                margin: const EdgeInsets.symmetric(horizontal: 1.5),
                decoration: BoxDecoration(
                  color: alpha == 0.0
                      ? tokens.muted
                      : tokens.chart2.withValues(alpha: alpha),
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            const SizedBox(width: 6),
            Text(
              '多',
              style: DesktopType.caption.copyWith(
                fontSize: 10.5,
                color: tokens.textMuted,
              ),
            ),
          ],
        ),
      ],
    );
  }
}
