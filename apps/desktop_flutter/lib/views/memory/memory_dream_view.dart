/// 记忆整理（梦境）全 4 段主视图（1:1 对齐 Console memory-dream-view.tsx）。
/// - 顶部两段式 Hero 卡（状态胶囊 + 每日 HH:MM Switch + 整理设置 + 立即整理 + 4 列元信息与预算进度条）；
/// - 4 张统一结构 KPI 指标卡；
/// - 7:5 双可视化图表区（趋势图 + 相似度双阈值直方图与抽屉实时联动）；
/// - 整理记录与 3 列合并对比回滚区。
library;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'memory_domain_badge.dart';
import 'memory_dream_charts.dart';
import 'memory_dream_logs.dart';
import 'memory_dream_policy_drawer.dart';
import 'memory_v2_models.dart';

final class MemoryDreamView extends StatefulWidget {
  const MemoryDreamView({
    super.key,
    required this.client,
    required this.onChanged,
  });

  final MemoryV2Client client;
  final VoidCallback onChanged;

  @override
  State<MemoryDreamView> createState() => _MemoryDreamViewState();
}

class _MemoryDreamViewState extends State<MemoryDreamView> {
  DreamOverviewModel? _overview;
  bool _loading = true;
  bool _triggering = false;
  bool _policyOpen = false;
  String? _error;

  double? _previewGrayMin;
  double? _previewAutoMin;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.client.fetchDreamOverview(days: 14);
      if (!mounted) return;
      setState(() {
        _overview = res;
        _previewGrayMin = null;
        _previewAutoMin = null;
        _loading = false;
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = '$err';
      });
    }
  }

  Future<void> _toggleAuto(bool enabled) async {
    final ov = _overview;
    if (ov == null) return;
    try {
      await widget.client.updateDreamConfig(
        enabled: enabled,
        cron: ov.config.cron,
        similarityThreshold: ov.config.autoMergeMin,
        maxCandidatesPerRun: ov.config.maxCandidatesPerRun,
        grayZoneMin: ov.config.grayZoneMin,
      );
      await _load();
      widget.onChanged();
    } catch (err) {
      if (!mounted) return;
      setState(() => _error = '切换自动整理失败：$err');
    }
  }

  Future<void> _triggerRun() async {
    setState(() {
      _triggering = true;
      _error = null;
    });
    try {
      await widget.client.triggerDreamRun();
      if (!mounted) return;
      setState(() => _triggering = false);
      await _load();
      widget.onChanged();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _triggering = false;
        _error = '触发整理失败：$err';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final ov = _overview;

    if (_loading && ov == null) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 28),
        child: Center(child: DesktopSpinner()),
      );
    }

    if (ov == null) {
      return Container(
        padding: const EdgeInsets.all(24),
        decoration: BoxDecoration(
          color: tokens.card,
          borderRadius: BorderRadius.circular(DesktopRadius.xl),
        ),
        child: Column(
          children: [
            Text(
              _error ?? '暂无整理数据',
              style: DesktopType.caption.copyWith(color: danger.foreground),
            ),
            const SizedBox(height: 10),
            DesktopButton(
              kind: DesktopButtonKind.secondary,
              height: 30,
              onPressed: _load,
              child: const Text('重试'),
            ),
          ],
        ),
      );
    }

    final grayMin = _previewGrayMin ?? ov.config.grayZoneMin;
    final autoMin = _previewAutoMin ?? ov.config.autoMergeMin;

    return Stack(
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_error != null) ...[
              Container(
                padding: const EdgeInsets.all(10),
                margin: const EdgeInsets.only(bottom: 12),
                decoration: BoxDecoration(
                  color: danger.soft.withValues(alpha: 0.65),
                  borderRadius: BorderRadius.circular(DesktopRadius.md),
                  border: Border.all(color: danger.border),
                ),
                child: Text(
                  _error!,
                  style: DesktopType.caption.copyWith(color: danger.foreground),
                ),
              ),
            ],
            _buildHeroCard(tokens, ov),
            const SizedBox(height: 16),
            _buildKpiRow(tokens, ov),
            const SizedBox(height: 16),
            LayoutBuilder(
              builder: (context, constraints) {
                final trendChart = DreamTrendChart(points: ov.trendPoints);
                final simChart = DreamSimilarityChart(
                  buckets: ov.similarityHistogram,
                  grayZoneMin: grayMin,
                  autoMergeMin: autoMin,
                );
                if (constraints.maxWidth >= 780) {
                  return Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(flex: 7, child: trendChart),
                      const SizedBox(width: 16),
                      Expanded(flex: 5, child: simChart),
                    ],
                  );
                }
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    trendChart,
                    const SizedBox(height: 16),
                    simChart,
                  ],
                );
              },
            ),
            const SizedBox(height: 16),
            if (ov.runs.isEmpty)
              Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 680),
                  child: Container(
                    padding: const EdgeInsets.all(28),
                    decoration: BoxDecoration(
                      color: tokens.card,
                      borderRadius: BorderRadius.circular(DesktopRadius.xl),
                    ),
                    child: Column(
                      children: [
                        DesktopIcon(
                          DesktopGlyph.layers,
                          size: 28,
                          color: tokens.textMuted,
                        ),
                        const SizedBox(height: 10),
                        Text(
                          '暂无整理记录',
                          style: DesktopType.title.copyWith(fontSize: 15),
                        ),
                        const SizedBox(height: 6),
                        Text(
                          '系统会定期扫描重复与相似的记忆条目，安全归并后可随时按单条或整批回滚。',
                          textAlign: TextAlign.center,
                          style: DesktopType.caption.copyWith(
                            color: tokens.textMuted,
                          ),
                        ),
                        const SizedBox(height: 14),
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            DesktopButton(
                              kind: DesktopButtonKind.primary,
                              height: 30,
                              onPressed: _triggering ? null : _triggerRun,
                              child: const Text('立即整理'),
                            ),
                            const SizedBox(width: 8),
                            DesktopButton(
                              kind: DesktopButtonKind.secondary,
                              height: 30,
                              onPressed: () =>
                                  setState(() => _policyOpen = true),
                              child: const Text('整理设置'),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              )
            else
              DreamLogsSection(
                runs: ov.runs,
                client: widget.client,
                onChanged: () {
                  _load();
                  widget.onChanged();
                },
              ),
          ],
        ),
        if (_policyOpen)
          Positioned.fill(
            child: ColoredBox(
              color: Colors.black.withValues(alpha: 0.2),
              child: DreamPolicyDrawer(
                config: ov.config,
                availableModels: ov.availableModels,
                client: widget.client,
                onClose: () => setState(() {
                  _policyOpen = false;
                  _previewGrayMin = null;
                  _previewAutoMin = null;
                }),
                onPreviewThresholds: (g, a) => setState(() {
                  _previewGrayMin = g;
                  _previewAutoMin = a;
                }),
                onSaved: () {
                  setState(() {
                    _policyOpen = false;
                    _previewGrayMin = null;
                    _previewAutoMin = null;
                  });
                  _load();
                  widget.onChanged();
                },
              ),
            ),
          ),
      ],
    );
  }

  Widget _buildHeroCard(RcodexDesktopTokens tokens, DreamOverviewModel ov) {
    final success = tokens.semantic(DesktopTone.success);
    final info = tokens.semantic(DesktopTone.info);
    final budgetRatio = ov.dailyBudgetTokens > 0
        ? (ov.todayUsedTokens / ov.dailyBudgetTokens).clamp(0.0, 1.0)
        : 0.0;
    final statusBg = ov.running
        ? info.soft
        : (ov.config.enabled ? success.soft : tokens.muted);
    final statusBorder = ov.running
        ? info.border
        : (ov.config.enabled ? success.border : tokens.drawerHairline);
    final statusFg = ov.running
        ? info.foreground
        : (ov.config.enabled ? success.foreground : tokens.textMuted);
    final statusText = ov.running
        ? '整理中${ov.runningStage.isNotEmpty ? ' · ${ov.runningStage}' : ''}'
        : (ov.config.enabled ? '自动整理已开启' : '已暂停');

    return Container(
      decoration: BoxDecoration(
        color: tokens.card,
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.all(16),
            child: Wrap(
              spacing: 12,
              runSpacing: 10,
              crossAxisAlignment: WrapCrossAlignment.center,
              alignment: WrapAlignment.spaceBetween,
              children: [
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Container(
                      width: 36,
                      height: 36,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: tokens.primary.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(DesktopRadius.lg),
                      ),
                      child: DesktopIcon(
                        DesktopGlyph.layers,
                        size: 18,
                        color: tokens.primary,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              '记忆整理',
                              style: DesktopType.title.copyWith(
                                fontSize: 15,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                            const SizedBox(width: 8),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 2,
                              ),
                              decoration: BoxDecoration(
                                color: statusBg,
                                borderRadius: BorderRadius.circular(
                                  DesktopRadius.pill,
                                ),
                                border: Border.all(color: statusBorder),
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Container(
                                    width: 6,
                                    height: 6,
                                    decoration: BoxDecoration(
                                      color: statusFg,
                                      shape: BoxShape.circle,
                                    ),
                                  ),
                                  const SizedBox(width: 5),
                                  Text(
                                    statusText,
                                    style: DesktopType.caption.copyWith(
                                      fontSize: 11,
                                      fontWeight: FontWeight.w500,
                                      color: statusFg,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 2),
                        Text(
                          '低峰期自动聚类去重、生成精炼摘要，置顶记忆始终跳过保护。',
                          style: DesktopType.caption.copyWith(
                            fontSize: 12,
                            color: tokens.textMuted,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
                Wrap(
                  spacing: 8,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          '每日 ${ov.config.cron}',
                          style: DesktopType.caption.copyWith(
                            fontSize: 12,
                            color: tokens.textMuted,
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                        const SizedBox(width: 4),
                        Switch(
                          value: ov.config.enabled,
                          onChanged: _toggleAuto,
                        ),
                      ],
                    ),
                    DesktopButton(
                      kind: DesktopButtonKind.secondary,
                      height: 30,
                      onPressed: () => setState(() => _policyOpen = true),
                      child: const Text('整理设置'),
                    ),
                    DesktopButton(
                      kind: DesktopButtonKind.primary,
                      height: 30,
                      onPressed: (ov.running || _triggering)
                          ? null
                          : _triggerRun,
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (ov.running || _triggering) ...[
                            const DesktopSpinner(size: 13),
                            const SizedBox(width: 6),
                          ],
                          const Text('立即整理'),
                        ],
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          Divider(height: 1, color: tokens.drawerHairline),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
            child: LayoutBuilder(
              builder: (_, c) {
                final items = [
                  _HeroMetaItem(
                    label: '上次运行',
                    value: ov.lastRunAt.isEmpty
                        ? '尚未运行'
                        : '${formatMemoryRelativeTime(ov.lastRunAt)}'
                              '${ov.lastRunDurationMs != null ? ' · ${(ov.lastRunDurationMs! / 1000).toStringAsFixed(1)}s' : ''}',
                  ),
                  _HeroMetaItem(
                    label: '下次计划',
                    value: ov.nextScheduledAt.isEmpty
                        ? '每日 ${ov.config.cron}'
                        : formatMemoryRelativeTime(ov.nextScheduledAt),
                  ),
                  _HeroMetaItem(
                    label: '所用模型',
                    value: ov.resolvedModel.isEmpty
                        ? '系统默认'
                        : ov.resolvedModel,
                    mono: true,
                  ),
                ];
                final budgetItem = Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Text(
                          '今日预算',
                          style: DesktopType.caption.copyWith(
                            fontSize: 11,
                            color: tokens.textMuted,
                          ),
                        ),
                        const Spacer(),
                        Text(
                          '${formatMemoryTokens(ov.todayUsedTokens)} / ${formatMemoryTokens(ov.dailyBudgetTokens)} tok',
                          style: DesktopType.caption.copyWith(
                            fontSize: 11,
                            color: tokens.textPrimary,
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(DesktopRadius.pill),
                      child: Container(
                        height: 6,
                        color: tokens.muted,
                        child: FractionallySizedBox(
                          alignment: Alignment.centerLeft,
                          widthFactor: budgetRatio,
                          child: Container(color: tokens.primary),
                        ),
                      ),
                    ),
                  ],
                );
                if (c.maxWidth >= 680) {
                  return Row(
                    children: [
                      for (final it in items) Expanded(child: it),
                      Expanded(child: budgetItem),
                    ],
                  );
                }
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Wrap(spacing: 16, runSpacing: 10, children: items),
                    const SizedBox(height: 10),
                    budgetItem,
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildKpiRow(RcodexDesktopTokens tokens, DreamOverviewModel ov) {
    final compression = ov.totalMerged > 0
        ? '${(ov.totalArchivedSources / ov.totalMerged).toStringAsFixed(1)} : 1'
        : '—';
    final avgSimText = ov.avgClusterSimilarity != null
        ? '${(ov.avgClusterSimilarity! * 100).toStringAsFixed(0)}%'
        : '—';
    final rollbackRateText = ov.rollbackRate != null
        ? '${(ov.rollbackRate! * 100).toStringAsFixed(1)}%'
        : '0%';

    final cards = [
      _DreamKpiCard(
        title: '累计归并',
        badge: '写时防重 ${ov.totalDeduped} 次',
        badgeTone: DesktopTone.neutral,
        value: '${ov.totalArchivedSources}',
        unit: '条',
        footer: '共运行 ${ov.totalRuns} 次',
      ),
      _DreamKpiCard(
        title: '合并产出',
        badge: '压缩比 $compression',
        badgeTone: DesktopTone.success,
        value: '${ov.totalMerged}',
        unit: '簇',
        footer: '已跳过置顶记忆',
      ),
      _DreamKpiCard(
        title: '平均合并相似度',
        badge: '拦截冲突 ${ov.conflictBlockedCount} 次',
        badgeTone: DesktopTone.warning,
        value: avgSimText,
        unit: '',
        footer:
            '${ov.config.grayZoneMin.toStringAsFixed(2)} – ${ov.config.autoMergeMin.toStringAsFixed(2)} 由模型复核',
      ),
      _DreamKpiCard(
        title: '累计节省上下文',
        badge: '撤销率 $rollbackRateText',
        badgeTone: DesktopTone.success,
        value: formatMemoryTokens(ov.estimatedTokensSaved),
        unit: 'tok',
        footer: '近 30 天回滚 ${ov.totalReverted} 次',
      ),
    ];

    return LayoutBuilder(
      builder: (_, c) {
        if (c.maxWidth >= 780) {
          return Row(
            children: [
              for (var i = 0; i < cards.length; i++) ...[
                Expanded(child: cards[i]),
                if (i + 1 < cards.length) const SizedBox(width: 12),
              ],
            ],
          );
        }
        return Wrap(
          spacing: 12,
          runSpacing: 12,
          children: [
            for (final card in cards)
              SizedBox(width: (c.maxWidth - 12) / 2, child: card),
          ],
        );
      },
    );
  }
}

final class _HeroMetaItem extends StatelessWidget {
  const _HeroMetaItem({
    required this.label,
    required this.value,
    this.mono = false,
  });

  final String label;
  final String value;
  final bool mono;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          style: DesktopType.caption.copyWith(
            fontSize: 11,
            color: tokens.textMuted,
          ),
        ),
        const SizedBox(height: 3),
        Text(
          value,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: (mono ? DesktopType.code : DesktopType.caption).copyWith(
            fontSize: 12,
            fontWeight: FontWeight.w500,
            color: tokens.textPrimary,
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
      ],
    );
  }
}

final class _DreamKpiCard extends StatelessWidget {
  const _DreamKpiCard({
    required this.title,
    required this.badge,
    required this.badgeTone,
    required this.value,
    required this.unit,
    required this.footer,
  });

  final String title;
  final String badge;
  final DesktopTone badgeTone;
  final String value;
  final String unit;
  final String footer;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: tokens.card,
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: DesktopType.caption.copyWith(
                    fontSize: 12,
                    color: tokens.textMuted,
                  ),
                ),
              ),
              DesktopBadge(badge, tone: badgeTone),
            ],
          ),
          const SizedBox(height: 8),
          Row(
            crossAxisAlignment: CrossAxisAlignment.baseline,
            textBaseline: TextBaseline.alphabetic,
            children: [
              Text(
                value,
                style: DesktopType.title.copyWith(
                  fontSize: 22,
                  fontWeight: FontWeight.w700,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
              if (unit.isNotEmpty) ...[
                const SizedBox(width: 4),
                Text(
                  unit,
                  style: DesktopType.caption.copyWith(
                    fontSize: 12,
                    color: tokens.textMuted,
                  ),
                ),
              ],
            ],
          ),
          const SizedBox(height: 4),
          Text(
            footer,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: DesktopType.caption.copyWith(
              fontSize: 11,
              color: tokens.textMuted,
            ),
          ),
        ],
      ),
    );
  }
}
