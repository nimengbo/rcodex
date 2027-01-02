part of '../../../screens/memory_center_screen.dart';

extension on MemoryGovernanceStatusModel {
  List<MemoryProjectFacetModel> get facetsProjects => projects;
}

extension on AppThemeTokens {
  // 部分主题的警示色仅适合图标，正文不足 AA 时回退到主文字色。
  Color get warningForeground {
    final a = surface.computeLuminance() + .05;
    final b = warning.computeLuminance() + .05;
    return (a > b ? a / b : b / a) >= 4.5 ? warning : textPrimary;
  }
}

class _Dot extends StatelessWidget {
  const _Dot(this.color);
  final Color color;
  @override
  Widget build(BuildContext context) => Container(
    width: 6,
    height: 6,
    decoration: BoxDecoration(shape: BoxShape.circle, color: color),
  );
}

class _MetricCell extends StatelessWidget {
  const _MetricCell({
    required this.label,
    required this.value,
    this.highlight,
    this.onTap,
    this.selected,
  });
  final String label;
  final int value;
  final Color? highlight;
  final VoidCallback? onTap;
  final bool? selected;
  @override
  Widget build(BuildContext context) {
    final t = context.appThemeTokens;
    return Expanded(
      child: Semantics(
        selected: selected,
        child: InkWell(
          onTap: onTap,
          child: Container(
            constraints: const BoxConstraints(minHeight: 44),
            decoration: BoxDecoration(
              color: selected == true ? t.surfaceSoft : null,
              borderRadius: BorderRadius.circular(10),
            ),
            child: Column(
              children: [
                FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    '$value',
                    style: TextStyle(
                      fontSize: 22,
                      fontWeight: FontWeight.w700,
                      fontFeatures: const [FontFeature.tabularFigures()],
                      color: highlight ?? t.textPrimary,
                    ),
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  label,
                  textAlign: TextAlign.center,
                  style: Theme.of(
                    context,
                  ).textTheme.labelSmall?.copyWith(color: t.textMuted),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _MemoryEntryRow extends StatelessWidget {
  const _MemoryEntryRow({
    required this.entry,
    required this.onOpen,
    required this.onTogglePin,
    required this.onDelete,
  });
  final MemoryEntrySummaryModel entry;
  final VoidCallback onOpen, onTogglePin, onDelete;

  Future<void> _actions(BuildContext context) async {
    final action = await showAppModalBottomSheet<VoidCallback>(
      context: context,
      builder: (sheet) {
        final error = Theme.of(sheet).colorScheme.error;
        return ListView(
          shrinkWrap: true,
          padding: EdgeInsets.zero,
          children: [
            ListTile(
              key: ValueKey('memory-entry-pin-${entry.id}'),
              leading: Icon(
                entry.pinned ? Icons.push_pin_rounded : Icons.push_pin_outlined,
              ),
              title: Text(context.tr(entry.pinned ? '取消置顶' : '置顶')),
              onTap: () => Navigator.pop(sheet, onTogglePin),
            ),
            ListTile(
              leading: const Icon(Icons.edit_outlined),
              title: Text(context.tr('查看与编辑')),
              onTap: () => Navigator.pop(sheet, onOpen),
            ),
            ListTile(
              key: ValueKey('memory-entry-delete-${entry.id}'),
              leading: Icon(Icons.delete_outline_rounded, color: error),
              title: Text(context.tr('删除记忆'), style: TextStyle(color: error)),
              onTap: () => Navigator.pop(sheet, onDelete),
            ),
          ],
        );
      },
    );
    if (context.mounted) action?.call();
  }

  @override
  Widget build(BuildContext context) {
    final t = context.appThemeTokens;
    final meta = TextStyle(
      fontSize: 11.5,
      color: t.textMuted,
      fontFeatures: const [FontFeature.tabularFigures()],
    );
    return Row(
      key: ValueKey('memory-entry-card-${entry.id}'),
      children: [
        Expanded(
          child: InkWell(
            onTap: onOpen,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 13, 0, 13),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      if (entry.pinned) ...[
                        Semantics(
                          label: context.tr('置顶'),
                          child: _Dot(
                            AppBrandMark.resolveDotColor(
                              t,
                              Theme.of(context).brightness,
                            ),
                          ),
                        ),
                        const SizedBox(width: 7),
                      ],
                      Expanded(
                        child: Text(
                          entry.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 14.5,
                            fontWeight: FontWeight.w600,
                            color: t.textPrimary,
                          ),
                        ),
                      ),
                    ],
                  ),
                  if (entry.abstractText.trim().isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(
                      entry.abstractText.trim(),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12.5,
                        height: 1.42,
                        color: t.textSecondary,
                      ),
                    ),
                  ],
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 6,
                    children: [
                      Text(
                        '${context.tr(entry.scopeLabel)} · ${BotMemoryText.memoryKind(entry.kind)}',
                        style: meta,
                      ),
                      if (entry.hitCount > 0)
                        Text(
                          context.tr('· ${BotMemoryText.memoryToolHitsCount(entry.hitCount)}'),
                          style: meta,
                        ),
                      if (entry.isStale)
                        Text(
                          '· ${context.tr('已过期')}',
                          style: meta.copyWith(
                            color: t.warningForeground,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
        SizedBox.square(
          dimension: 44,
          child: IconButton(
            key: ValueKey('memory-entry-more-${entry.id}'),
            tooltip: context.tr('更多操作'),
            onPressed: () => _actions(context),
            icon: Icon(Icons.more_horiz_rounded, size: 18, color: t.textMuted),
          ),
        ),
        const SizedBox(width: 8),
      ],
    );
  }
}
