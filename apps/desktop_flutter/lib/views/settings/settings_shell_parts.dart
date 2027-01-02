/// 设置中心左导轨条目与搜索浮层原语（从 `settings_shell_view.dart` 拆出保 ≤500 行）。
library;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'settings_registry.dart';

final class SettingsSearchOverlay extends StatelessWidget {
  const SettingsSearchOverlay({
    super.key,
    required this.query,
    this.highlightedIndex = 0,
    required this.onPickSuggestion,
    required this.onPickEntry,
  });

  final String query;
  final int highlightedIndex;
  final ValueChanged<String> onPickSuggestion;
  final ValueChanged<SettingsSearchEntry> onPickEntry;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final hits = searchSettingsRegistry(query);
    return DesktopSurface(
      elevation: DesktopElevation.l4,
      radius: DesktopRadius.xl,
      padding: const EdgeInsets.all(8),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxHeight: 320),
        child: query.trim().isEmpty
            ? Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final s in kSettingsSearchSuggestions)
                    DesktopButton(
                      height: 26,
                      kind: DesktopButtonKind.secondary,
                      onPressed: () => onPickSuggestion(s),
                      child: Text(s, style: DesktopType.micro),
                    ),
                ],
              )
            : hits.isEmpty
            ? Padding(
                padding: const EdgeInsets.all(8),
                child: Text(
                  '未找到匹配设置项',
                  style: DesktopType.caption.copyWith(color: tokens.textMuted),
                ),
              )
            : ListView.builder(
                shrinkWrap: true,
                itemCount: hits.length,
                itemBuilder: (_, i) {
                  final entry = hits[i];
                  final active = i == highlightedIndex.clamp(0, hits.length - 1);
                  return InkWell(
                    borderRadius: BorderRadius.circular(DesktopRadius.md),
                    onTap: () => onPickEntry(entry),
                    child: Container(
                      decoration: BoxDecoration(
                        color: active
                            ? tokens.primary.withValues(alpha: 0.08)
                            : Colors.transparent,
                        borderRadius: BorderRadius.circular(DesktopRadius.md),
                      ),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 7,
                      ),
                      child: Row(
                        children: [
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  entry.title,
                                  style: DesktopType.caption.copyWith(
                                    fontWeight: FontWeight.w600,
                                    color: tokens.textPrimary,
                                  ),
                                ),
                                Text(
                                  entry.pathLabel,
                                  style: DesktopType.micro.copyWith(
                                    color: tokens.textMuted,
                                  ),
                                ),
                              ],
                            ),
                          ),
                          if (entry.isExternal)
                            DesktopIcon(
                              DesktopGlyph.arrowRight,
                              size: 12,
                              color: tokens.textMuted,
                            ),
                        ],
                      ),
                    ),
                  );
                },
              ),
      ),
    );
  }
}

final class SettingsRailItem extends StatelessWidget {
  const SettingsRailItem({
    super.key,
    required this.item,
    required this.selected,
    required this.compact,
    required this.onTap,
  });

  final SettingsSectionId item;
  final bool selected;
  final bool compact;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final row = InkWell(
      borderRadius: BorderRadius.circular(DesktopRadius.lg),
      onTap: onTap,
      child: Container(
        height: compact ? 44 : 34,
        padding: const EdgeInsets.symmetric(horizontal: 10),
        child: Row(
          children: [
            DesktopIcon(
              item.icon,
              size: 14,
              color: selected ? tokens.brandDot : tokens.textMuted,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                item.label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: DesktopType.ui.copyWith(
                  fontSize: 13,
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
                  color: selected ? tokens.textPrimary : tokens.textSecondary,
                ),
              ),
            ),
            if (compact)
              DesktopIcon(
                DesktopGlyph.chevronRight,
                size: 13,
                color: tokens.textMuted,
              ),
          ],
        ),
      ),
    );
    if (compact) return row;
    return DesktopNavMotionSlot(itemKey: item.name, child: row);
  }
}
