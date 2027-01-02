/// 用量分析 KPI 概览、Token 构成与分布、5 维消耗排行及上下文压力表。
library;

import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'usage_analytics_models.dart';

part 'usage_rankings.dart';

/// 顶部 4 张 KPI 概览卡片（1:1 对齐 Console usage-view.tsx）。
final class UsageKpiGrid extends StatelessWidget {
  const UsageKpiGrid({super.key, required this.analytics});

  final UsageAnalyticsModel analytics;

  @override
  Widget build(BuildContext context) {
    final tb = analytics.tokenBreakdown;
    final hasPrimary = tb.primaryCacheHitRate != null;
    final headlineRate = hasPrimary ? tb.primaryCacheHitRate! : tb.cacheHitRate;
    final displayCached = hasPrimary && tb.primaryCachedInputTokens != null
        ? tb.primaryCachedInputTokens!
        : tb.cachedInputTokens;
    final showSystemSummary =
        (tb.systemInputTokens ?? 0) > 0 && tb.cacheHitRate > 0;
    final cost = analytics.estimatedCost;

    final cards = [
      _KpiCard(
        label: '本周期用量',
        icon: DesktopGlyph.activity,
        value: formatCompactTokens(analytics.periodRawTokens),
        numericValue: analytics.periodRawTokens,
        valueFormatter: (v) => formatCompactTokens(v.round()),
        subline: '有效 ${formatCompactTokens(analytics.periodEffectiveTokens)}',
      ),
      _KpiCard(
        label: '历史累计用量',
        icon: DesktopGlyph.hardDrive,
        value: formatCompactTokens(
          analytics.lifetimeRawTotalTokens > 0
              ? analytics.lifetimeRawTotalTokens
              : tb.rawTotalTokens,
        ),
        numericValue: analytics.lifetimeRawTotalTokens > 0
            ? analytics.lifetimeRawTotalTokens
            : tb.rawTotalTokens,
        valueFormatter: (v) => formatCompactTokens(v.round()),
        subline: '跨所有历史会话累计',
      ),
      _KpiCard(
        label: '缓存命中率',
        icon: DesktopGlyph.layers,
        value: '${headlineRate.toStringAsFixed(1)}%',
        numericValue: headlineRate,
        valueFormatter: (v) => '${v.toStringAsFixed(1)}%',
        subline: '命中 ${formatCompactTokens(displayCached)}',
        extraLine: showSystemSummary
            ? '含系统调度 ${tb.cacheHitRate.toStringAsFixed(1)}%'
            : (tb.recent24hCacheHitRate != null
                  ? '近 24h ${tb.recent24hCacheHitRate!.toStringAsFixed(1)}%'
                  : null),
      ),
      _KpiCard(
        label: '估算费用与会话',
        icon: DesktopGlyph.coins,
        value: formatUsd(cost.amount),
        numericValue: cost.amount,
        valueFormatter: (v) => formatUsd(v.toDouble()),
        subline:
            '${analytics.periodSessions} 个会话 · ${analytics.activeDaysCount} 活跃天',
        extraLine: (cost.cacheSavedAmount ?? 0) > 0
            ? '缓存节省 ${formatUsd(cost.cacheSavedAmount)} · ${cost.pricingSource == 'models.dev' ? 'models.dev' : '基准定价'}'
            : (cost.matchedTokenPercent != null
                  ? '定价覆盖 ${cost.matchedTokenPercent!.toStringAsFixed(0)}%'
                  : null),
      ),
    ];

    return LayoutBuilder(
      builder: (context, constraints) {
        final cols = constraints.maxWidth >= 744
            ? 4
            : (constraints.maxWidth >= 560 ? 2 : 1);
        const gap = 12.0;
        final cardWidth = (constraints.maxWidth - gap * (cols - 1)) / cols;
        return Wrap(
          spacing: gap,
          runSpacing: gap,
          children: [
            for (final card in cards)
              SizedBox(
                width: cardWidth,
                child: DesktopSurface(
                  radius: DesktopRadius.xxl,
                  padding: const EdgeInsets.all(14),
                  child: card,
                ),
              ),
          ],
        );
      },
    );
  }
}

final class _KpiCard extends StatelessWidget {
  const _KpiCard({
    required this.label,
    required this.icon,
    required this.value,
    required this.subline,
    this.numericValue,
    this.valueFormatter,
    this.extraLine,
  });

  final String label;
  final DesktopGlyph icon;
  final String value;
  final num? numericValue;
  final String Function(num value)? valueFormatter;
  final String subline;
  final String? extraLine;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final valueStyle = DesktopType.code.copyWith(
      fontFeatures: DesktopType.figures,
      fontSize: 32,
      fontWeight: FontWeight.w600,
      color: tokens.textPrimary,
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: DesktopType.caption.copyWith(color: tokens.textMuted),
              ),
            ),
            DesktopIcon(icon, size: 14, color: tokens.textMuted),
          ],
        ),
        const SizedBox(height: 8),
        SizedBox(
          height: MediaQuery.textScalerOf(context).scale(44),
          child: FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: numericValue != null && valueFormatter != null
                ? DesktopNumberFlow(
                    value: numericValue!,
                    formatter: valueFormatter,
                    style: valueStyle,
                  )
                : Text(value, style: valueStyle),
          ),
        ),
        const SizedBox(height: 4),
        Text(
          subline,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: DesktopType.caption.copyWith(color: tokens.textSecondary),
        ),
        ...[
          const SizedBox(height: 2),
          Text(
            extraLine ?? ' ',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: DesktopType.caption.copyWith(
              fontSize: 11,
              color: tokens.textMuted,
            ),
          ),
        ],
      ],
    );
  }
}

/// Token 构成拆解、来源分布与模型源占比卡片。
final class UsageCompositionCard extends StatelessWidget {
  const UsageCompositionCard({super.key, required this.analytics});

  final UsageAnalyticsModel analytics;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final tb = analytics.tokenBreakdown;
    final input = math.max(0, tb.inputTokens);
    final cached = math.min(input, math.max(0, tb.cachedInputTokens));
    final uncachedInput = math.max(0, input - cached);
    final output = math.max(0, tb.outputTokens);
    final reasoning = math.min(output, math.max(0, tb.reasoningOutputTokens));
    final regularOutput = math.max(0, output - reasoning);
    final total = math.max(
      1,
      uncachedInput + cached + regularOutput + reasoning,
    );

    final segments = [
      (
        label: '缓存命中',
        value: cached,
        pct: (cached / total) * 100,
        color: tokens.chart2,
      ),
      (
        label: '新增输入',
        value: uncachedInput,
        pct: (uncachedInput / total) * 100,
        color: tokens.chart1,
      ),
      (
        label: '回复输出',
        value: regularOutput,
        pct: (regularOutput / total) * 100,
        color: tokens.chart3,
      ),
      (
        label: '思考输出',
        value: reasoning,
        pct: (reasoning / total) * 100,
        color: tokens.chart4,
      ),
    ];

    return DesktopCard(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('构成与分布', style: DesktopType.title.copyWith(fontSize: 14)),
          const SizedBox(height: 2),
          Text(
            'Token 构成、来源与模型源占比',
            style: DesktopType.caption.copyWith(color: tokens.textMuted),
          ),
          const SizedBox(height: 14),
          ClipRRect(
            borderRadius: BorderRadius.circular(4),
            child: SizedBox(
              height: 10,
              child: Row(
                children: [
                  for (final seg in segments)
                    if (seg.value > 0)
                      Expanded(
                        flex: math.max(1, seg.value),
                        child: Container(color: seg.color),
                      ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 14,
            runSpacing: 6,
            children: [
              for (final seg in segments)
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 8,
                      height: 8,
                      decoration: BoxDecoration(
                        color: seg.color,
                        borderRadius: BorderRadius.circular(2),
                      ),
                    ),
                    const SizedBox(width: 5),
                    Text(
                      '${seg.label} ${formatCompactTokens(seg.value)} (${seg.pct.toStringAsFixed(1)}%)',
                      style: DesktopType.caption.copyWith(
                        fontSize: 11.5,
                        color: tokens.textSecondary,
                      ),
                    ),
                  ],
                ),
            ],
          ),
          if (analytics.sourceBreakdown.isNotEmpty) ...[
            const SizedBox(height: 16),
            Text(
              '消耗来源分布',
              style: DesktopType.caption.copyWith(
                fontWeight: FontWeight.w600,
                color: tokens.textPrimary,
              ),
            ),
            const SizedBox(height: 8),
            for (final row in analytics.sourceBreakdown)
              _ShareRow(
                label: row.label,
                detail:
                    '${row.sessionCount} 会话 · ${formatCompactTokens(row.rawTokens)}',
                percent: row.sharePercent,
                color: tokens.chart1,
              ),
          ],
          const SizedBox(height: 16),
          Row(
            children: [
              Text(
                '模型源占比',
                style: DesktopType.caption.copyWith(
                  fontWeight: FontWeight.w600,
                  color: tokens.textPrimary,
                ),
              ),
              const SizedBox(width: 6),
              DesktopBadge('${analytics.providerBreakdown.length}'),
            ],
          ),
          const SizedBox(height: 8),
          if (analytics.providerBreakdown.isEmpty)
            Text(
              '当前周期暂无模型源分布数据',
              style: DesktopType.caption.copyWith(color: tokens.textMuted),
            )
          else
            for (final row in analytics.providerBreakdown)
              _ShareRow(
                label: row.label,
                detail:
                    '${row.sessionCount} 会话 · ${formatCompactTokens(row.rawTokens)}',
                percent: row.sharePercent,
                color: tokens.chart2,
              ),
        ],
      ),
    );
  }
}

final class _ShareRow extends StatelessWidget {
  const _ShareRow({
    required this.label,
    required this.detail,
    required this.percent,
    required this.color,
  });

  final String label;
  final String detail;
  final double percent;
  final Color color;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: DesktopType.caption.copyWith(
                    color: tokens.textPrimary,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              Text(
                '$detail · ${percent.toStringAsFixed(1)}%',
                style: DesktopType.code.copyWith(
                  fontFeatures: DesktopType.figures,
                  fontSize: 11,
                  color: tokens.textMuted,
                ),
              ),
            ],
          ),
          const SizedBox(height: 4),
          ClipRRect(
            borderRadius: BorderRadius.circular(3),
            child: LinearProgressIndicator(
              value: (percent / 100).clamp(0.0, 1.0),
              minHeight: 5,
              backgroundColor: tokens.muted,
              valueColor: AlwaysStoppedAnimation<Color>(color),
            ),
          ),
        ],
      ),
    );
  }
}
