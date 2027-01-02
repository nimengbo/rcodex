part of '../desktop_memory.dart';

extension _MemoryOverview on _DesktopMemoryState {
  Widget _buildHeader(RcodexDesktopTokens tokens) {
    final success = tokens.semantic(DesktopTone.success);
    final warning = tokens.semantic(DesktopTone.warning);
    final healthy = _status.isHealthy;
    final studioUrl = _status.studioUrl;

    return DesktopPageHeader(
      title: const Text('记忆共治中心', style: DesktopType.title),
      actions: [
        Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              height: 30,
              padding: const EdgeInsets.symmetric(horizontal: 10),
              decoration: BoxDecoration(
                color: healthy ? success.soft : warning.soft,
                borderRadius: BorderRadius.circular(DesktopRadius.pill),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 6,
                    height: 6,
                    decoration: BoxDecoration(
                      color: healthy ? success.base : warning.base,
                      shape: BoxShape.circle,
                    ),
                  ),
                  const SizedBox(width: 6),
                  Text(
                    healthy ? '记忆引擎已连接' : '记忆引擎降级中',
                    style: DesktopType.caption.copyWith(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w500,
                      color: healthy ? success.foreground : warning.foreground,
                    ),
                  ),
                  if (studioUrl != null && studioUrl.isNotEmpty) ...[
                    Container(
                      width: 1,
                      height: 12,
                      margin: const EdgeInsets.symmetric(horizontal: 8),
                      color: (healthy ? success.border : warning.border),
                    ),
                    InkWell(
                      onTap: () => launchUrl(
                        Uri.parse(studioUrl),
                        mode: LaunchMode.externalApplication,
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            '控制台',
                            style: DesktopType.caption.copyWith(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w500,
                              color: healthy
                                  ? success.foreground
                                  : warning.foreground,
                            ),
                          ),
                          const SizedBox(width: 3),
                          DesktopIcon(
                            DesktopGlyph.open,
                            size: 11,
                            color: healthy
                                ? success.foreground
                                : warning.foreground,
                          ),
                        ],
                      ),
                    ),
                  ],
                ],
              ),
            ),
            const SizedBox(width: 8),
            SizedBox(
              width: 32,
              height: 32,
              child: DesktopButton(
                kind: DesktopButtonKind.secondary,
                height: 32,
                padding: EdgeInsets.zero,
                tooltip: '刷新全部数据',
                onPressed: _refreshAll,
                child: DesktopIcon(
                  DesktopGlyph.refresh,
                  size: 14,
                  color: tokens.textPrimary,
                ),
              ),
            ),
          ],
        ),
      ],
    );
  }

  List<Widget> _buildConditionalBanners(RcodexDesktopTokens tokens) {
    final banners = <Widget>[];
    final warning = tokens.semantic(DesktopTone.warning);
    final info = tokens.semantic(DesktopTone.info);
    final danger = tokens.semantic(DesktopTone.danger);

    if (_status.isDegraded) {
      banners.add(
        Container(
          margin: const EdgeInsets.only(bottom: 12),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: warning.soft.withValues(alpha: 0.65),
            borderRadius: BorderRadius.circular(DesktopRadius.xl),
            border: Border.all(color: warning.border),
          ),
          child: Row(
            children: [
              DesktopIcon(
                DesktopGlyph.alertTriangle,
                size: 15,
                color: warning.foreground,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  _status.healthMessage.isNotEmpty
                      ? _status.healthMessage
                      : '记忆引擎当前处于降级模式，已自动切换为本地关键词检索。',
                  style: DesktopType.caption.copyWith(
                    color: warning.foreground,
                  ),
                ),
              ),
              const SizedBox(width: 10),
              DesktopButton(
                kind: DesktopButtonKind.secondary,
                height: 28,
                onPressed: _probing ? null : () => _loadStatus(probe: true),
                child: Text(_probing ? '重测中…' : '立即重测'),
              ),
            ],
          ),
        ),
      );
    }

    final pendingLegacy = _legacyPreview?.pendingCount ?? 0;
    if (_status.legacyMigrationAvailable || pendingLegacy > 0) {
      banners.add(
        Container(
          margin: const EdgeInsets.only(bottom: 12),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: info.soft.withValues(alpha: 0.45),
            borderRadius: BorderRadius.circular(DesktopRadius.xl),
            border: Border.all(color: info.border),
          ),
          child: Row(
            children: [
              DesktopIcon(
                DesktopGlyph.sparkles,
                size: 15,
                color: info.foreground,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  pendingLegacy > 0
                      ? '发现尚未导入共治索引的历史记忆数据（待导入 $pendingLegacy 条）'
                      : '发现尚未导入共治索引的历史记忆数据',
                  style: DesktopType.caption.copyWith(color: info.foreground),
                ),
              ),
              DesktopSurface(
                elevation: DesktopElevation.l2,
                radius: DesktopRadius.md,
                child: DesktopButton(
                  kind: DesktopButtonKind.ghost,
                  height: 28,
                  onPressed: _openLegacyDialog,
                  child: Text(
                    '检查数量',
                    style: TextStyle(color: tokens.textPrimary),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              DesktopButton(
                kind: DesktopButtonKind.primary,
                height: 28,
                onPressed: _openLegacyDialog,
                child: const Text('一键导入历史记忆'),
              ),
            ],
          ),
        ),
      );
    }

    if (_error != null && _error!.isNotEmpty) {
      banners.add(
        Container(
          margin: const EdgeInsets.only(bottom: 12),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: danger.soft.withValues(alpha: 0.65),
            borderRadius: BorderRadius.circular(DesktopRadius.xl),
            border: Border.all(color: danger.border),
          ),
          child: Text(
            _error!,
            style: DesktopType.caption.copyWith(color: danger.foreground),
          ),
        ),
      );
    }
    return banners;
  }

  Widget _buildKpiCards(RcodexDesktopTokens tokens) {
    final danger = tokens.semantic(DesktopTone.danger);
    final warning = tokens.semantic(DesktopTone.warning);
    final issues = _status.openConflicts + _status.staleEntries;
    final rate = _status.adoptionRate != null
        ? (_status.adoptionRate! <= 1
              ? (_status.adoptionRate! * 100).round()
              : _status.adoptionRate!.round())
        : computeMemoryAdoptionRate(_status.totalHits, _status.totalReads);

    final cards = [
      _OverviewKpiCard(
        label: '生效记忆',
        value: '${_status.totalEntries}',
        subtitle: '含置顶 ${_status.pinnedEntries} 条',
      ),
      _OverviewKpiCard(
        label: '待审晋升',
        value: '${_status.pendingProposals}',
        valueColor: _status.pendingProposals > 0 ? danger.foreground : null,
        subtitle: '点击进入审批队列',
        onTap: () => _selectSection(MemorySection.inbox),
      ),
      _OverviewKpiCard(
        label: '冲突与过期',
        value: '$issues',
        valueColor: issues > 0 ? warning.foreground : null,
        subtitle: '冲突 ${_status.openConflicts} · 过期 ${_status.staleEntries}',
        onTap: () => _selectSection(MemorySection.staleConflicts),
      ),
      _OverviewKpiCard(
        label: '本周采纳',
        value: '${_status.totalReads}',
        subtitle:
            '曝光 ${_status.totalHits}${rate != null ? ' · 采纳率 $rate%' : ''}',
      ),
      _OverviewKpiCard(
        label: '回收站',
        value: '${_status.forgottenEntries}',
        subtitle: '30 天内可恢复',
        onTap: () => _selectSection(MemorySection.trash),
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

final class _OverviewKpiCard extends StatelessWidget {
  const _OverviewKpiCard({
    required this.label,
    required this.value,
    required this.subtitle,
    this.valueColor,
    this.onTap,
  });

  final String label;
  final String value;
  final String subtitle;
  final Color? valueColor;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final card = DesktopSurface(
      elevation: DesktopElevation.l2,
      radius: DesktopRadius.xxl,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: DesktopType.caption.copyWith(
              fontSize: 12,
              color: tokens.textMuted,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            value,
            style: DesktopType.title.copyWith(
              fontSize: 22,
              fontWeight: FontWeight.w700,
              color: valueColor ?? tokens.textPrimary,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
          const SizedBox(height: 4),
          Text(
            subtitle,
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
    if (onTap == null) return card;
    return Material(
      color: Colors.transparent,
      borderRadius: BorderRadius.circular(DesktopRadius.xl),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
        child: card,
      ),
    );
  }
}
