import 'package:flutter/semantics.dart' show OrdinalSortKey;
import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/leaderboard_board.dart';
import '../../../../theme/app_theme_tokens.dart';
import '../../../../l10n/domains/leaderboard_translations.dart';
import '../../../../l10n/app_text.dart';
import 'badge_sculpture.dart';

class HonorPodium extends StatelessWidget {
  const HonorPodium({
    super.key,
    required this.rows,
    required this.onTap,
    required this.meKey,
    required this.highlighted,
    this.catalog,
  });
  final List<LeaderboardRowModel> rows;
  final ValueChanged<LeaderboardRowModel> onTap;
  final GlobalKey meKey;
  final bool highlighted;
  final LeaderboardBadgeCatalog? catalog;

  @override
  Widget build(BuildContext context) {
    final byRank = {for (final r in rows) r.rank: r};
    return LayoutBuilder(
      builder: (_, box) => Row(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          for (final rank in [2, 1, 3])
            if (byRank[rank] case final row?)
              SizedBox(
                key: row.isMe ? meKey : null,
                width: box.maxWidth / 3,
                child: _seat(context, row),
              ),
        ],
      ),
    );
  }

  Widget _seat(BuildContext context, LeaderboardRowModel row) {
    final tokens = context.appThemeTokens;
    final dark = Theme.of(context).brightness == Brightness.dark;
    final small = MediaQuery.sizeOf(context).width <= 320;
    final first = row.rank == 1;
    final color = switch (row.rank) {
      1 => dark ? const Color(0xFFE5B449) : const Color(0xFFC89328),
      2 => dark ? const Color(0xFFA5B0C0) : const Color(0xFF8A94A3),
      _ => dark ? const Color(0xFFCB8E62) : const Color(0xFFB07449),
    };
    final tier = LeaderboardText.tierName(
      row.rankTierId,
      fallback: row.rankTierName,
    );
    final honors = [
      for (final id in row.heldCrownIds)
        LeaderboardBadgeSculpture(id: id, size: 26, catalog: catalog),
      for (final b in row.equippedBadges)
        LeaderboardBadgeSculpture(
          id: b.id,
          name: b.name,
          size: 26,
          stage: b.stage ?? 1,
          catalog: catalog,
        ),
    ];
    return Semantics(
      container: true,
      sortKey: OrdinalSortKey(row.rank.toDouble()),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 3),
        child: Material(
          color: row.isMe && highlighted
              ? tokens.surfaceRaised
              : tokens.surface,
          borderRadius: BorderRadius.circular(16),
          child: InkWell(
            key: ValueKey('leaderboard-row-${row.rank}'),
            borderRadius: BorderRadius.circular(16),
            onTap: () => onTap(row),
            child: Column(
              children: [
                FractionallySizedBox(
                  widthFactor: .36,
                  child: Container(
                    height: 2.5,
                    decoration: BoxDecoration(
                      color: color,
                      borderRadius: BorderRadius.circular(2),
                    ),
                  ),
                ),
                const SizedBox(height: 8),
                SizedBox(
                  height: (small ? 42.0 : 50.0) + (first ? 10 : 0),
                  child: Center(
                    child: LeaderboardBadgeSculpture(
                      id: row.rankTierId,
                      name: row.rankWarning
                          ? '$tier · ${context.tr('保级预警')}'
                          : tier,
                      warning: row.rankWarning,
                      size: first ? (small ? 52 : 60) : (small ? 42 : 46),
                      catalog: catalog,
                    ),
                  ),
                ),
                const SizedBox(height: 6),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  child: Text(
                    context.tr('#${row.rank} · \u2068${row.identity.displayName}\u2069'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12,
                      color: tokens.textSecondary,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ),
                SizedBox(
                  height: 30,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 5),
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: Text(
                        LeaderboardText.formatTokens(row.totalTokens),
                        style: const TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.bold,
                          fontFeatures: [FontFeature.tabularFigures()],
                        ),
                      ),
                    ),
                  ),
                ),
                SizedBox(
                  height: 32,
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      if (row.isMe)
                        Flexible(
                          child: FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Container(
                              key: const ValueKey('leaderboard-me-badge'),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 5,
                                vertical: 2,
                              ),
                              decoration: BoxDecoration(
                                color: tokens.textPrimary,
                                borderRadius: BorderRadius.circular(5),
                              ),
                              child: Text(
                                context.tr('我'),
                                style: TextStyle(
                                  fontSize: 10,
                                  color: tokens.surface,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ),
                          ),
                        ),
                      ...honors.take(row.isMe ? 1 : 2),
                    ],
                  ),
                ),
                const SizedBox(height: 6),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
