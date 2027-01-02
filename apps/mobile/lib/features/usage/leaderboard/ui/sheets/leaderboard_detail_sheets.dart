import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/leaderboard_board.dart';
import 'package:rcodex_protocol/models/leaderboard_honors.dart';

import '../../../../../l10n/app_text.dart';
import '../../../../../l10n/domains/leaderboard_translations.dart';
import '../../../../../theme/app_theme_tokens.dart';
import '../../../../../widgets/app_modal_bottom_sheet.dart';
import '../../data/leaderboard_avatar_service.dart';
import '../badge_sculpture.dart';
import '../leaderboard_avatar.dart';

/// 王冠席位与永久碑文 Sheet（0.72 封顶）。
Future<void> showLeaderboardCrownSheet(
  BuildContext context, {
  required LeaderboardCrownItemModel crown,
  required AuthConfig config,
  required LeaderboardAvatarService avatarService,
  LeaderboardBadgeCatalog? catalog,
}) {
  return showAppModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    maxHeightRatio: 0.72,
    showDragHandle: true,
    builder: (sheetCtx) {
      final tokens = sheetCtx.appThemeTokens;
      final title = LeaderboardText.crownName(crown.id, fallback: crown.name);
      return SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            Center(
              child: LeaderboardBadgeSculpture(
                id: crown.id,
                name: title,
                size: 116,
                catalog: catalog,
              ),
            ),
            const SizedBox(height: 10),
            Text(
              title,
              textAlign: TextAlign.center,
              style: Theme.of(sheetCtx).textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w700,
                color: tokens.textPrimary,
              ),
            ),
            if (crown.ruleText.isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(
                crown.ruleText,
                textAlign: TextAlign.center,
                style: Theme.of(
                  sheetCtx,
                ).textTheme.bodySmall?.copyWith(color: tokens.textSecondary),
              ),
            ],
            const SizedBox(height: 16),
            Text(
              sheetCtx.tr('当前席位'),
              style: Theme.of(sheetCtx).textTheme.labelMedium?.copyWith(
                color: tokens.textMuted,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 8),
            if (crown.holders.isEmpty)
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: tokens.surfaceSoft,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Text(
                  sheetCtx.tr('暂无席位持有者'),
                  textAlign: TextAlign.center,
                  style: TextStyle(color: tokens.textMuted),
                ),
              )
            else
              Container(
                decoration: BoxDecoration(
                  color: tokens.surfaceSoft,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Column(
                  children: <Widget>[
                    for (var i = 0; i < crown.holders.length; i += 1) ...[
                      if (i > 0)
                        Divider(
                          height: 0.5,
                          thickness: 0.5,
                          color: tokens.border,
                        ),
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 10,
                        ),
                        child: Row(
                          children: <Widget>[
                            LeaderboardDeveloperAvatar(
                              identity: crown.holders[i].identity,
                              config: config,
                              avatarService: avatarService,
                              size: 34,
                              rank: crown.holders[i].slot,
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Text(
                                crown.holders[i].identity.displayName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontWeight: FontWeight.w600,
                                  color: tokens.textPrimary,
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Flexible(
                              flex: 0,
                              child: Text(
                                crown.holders[i].metricLabel,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontWeight: FontWeight.w700,
                                  color: tokens.textPrimary,
                                  fontFeatures: const [
                                    FontFeature.tabularFigures(),
                                  ],
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            if (crown.myHistory != null) ...[
              const SizedBox(height: 16),
              Text(
                sheetCtx.tr('永久碑文'),
                style: Theme.of(sheetCtx).textTheme.labelMedium?.copyWith(
                  color: tokens.textMuted,
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(height: 8),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: tokens.surfaceSoft,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Column(
                  children: <Widget>[
                    _InfoRow(
                      label: sheetCtx.tr('历史持有次数'),
                      value: '${crown.myHistory!.heldCount}',
                    ),
                    const SizedBox(height: 6),
                    _InfoRow(
                      label: sheetCtx.tr('最长连续天数'),
                      value: LeaderboardText.daysCount(
                        crown.myHistory!.bestDays,
                      ),
                    ),
                    if (!crown.myHistory!.holding &&
                        crown.myHistory!.gapToSeatLabel != null) ...[
                      const SizedBox(height: 6),
                      _InfoRow(
                        label: sheetCtx.tr('距入席差额'),
                        value: crown.myHistory!.gapToSeatLabel!,
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ],
        ),
      );
    },
  );
}

/// 开发者荣誉名片 Sheet（0.72 封顶，完整展示无截断昵称、全部王冠与 3 枚佩戴雕塑）。
Future<void> showLeaderboardDeveloperSheet(
  BuildContext context, {
  required LeaderboardRowModel row,
  required List<LeaderboardCrownItemModel> crowns,
  required AuthConfig config,
  required LeaderboardAvatarService avatarService,
  LeaderboardBadgeCatalog? catalog,
}) {
  // 名片只携带王冠 ID，名称与当前榜单的王冠栏保持一致。
  final crownNames = {for (final crown in crowns) crown.id: crown.name};
  return showAppModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    maxHeightRatio: 0.72,
    showDragHandle: true,
    builder: (sheetCtx) {
      final tokens = sheetCtx.appThemeTokens;
      final tierTitle = LeaderboardText.tierName(
        row.rankTierId,
        fallback: row.rankTierName,
      );
      return SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            Center(
              child: LeaderboardDeveloperAvatar(
                identity: row.identity,
                config: config,
                avatarService: avatarService,
                size: 56,
                rank: row.rank,
              ),
            ),
            const SizedBox(height: 10),
            Text(
              row.identity.displayName,
              textAlign: TextAlign.center,
              style: Theme.of(sheetCtx).textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w700,
                color: tokens.textPrimary,
              ),
            ),
            const SizedBox(height: 6),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: <Widget>[
                LeaderboardBadgeSculpture(
                  id: row.rankTierId,
                  name: tierTitle,
                  size: 28,
                  warning: row.rankWarning,
                  catalog: catalog,
                ),
                const SizedBox(width: 6),
                Flexible(
                  child: Text(
                    context.tr('#${row.rank} · $tierTitle'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontWeight: FontWeight.w600,
                      color: tokens.textSecondary,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: tokens.surfaceSoft,
                borderRadius: BorderRadius.circular(14),
              ),
              child: Column(
                children: <Widget>[
                  _InfoRow(
                    label: sheetCtx.tr('总消耗'),
                    value: LeaderboardText.formatTokens(row.totalTokens),
                  ),
                  const SizedBox(height: 8),
                  _InfoRow(
                    label: sheetCtx.tr('缓存命中'),
                    value: row.cacheHitPercent == null
                        ? '--'
                        : '${row.cacheHitPercent}%',
                  ),
                  const SizedBox(height: 8),
                  _InfoRow(
                    label: sheetCtx.tr('连胜天数'),
                    value: LeaderboardText.daysCount(row.streakDays),
                  ),
                ],
              ),
            ),
            if (row.heldCrownIds.isNotEmpty ||
                row.equippedBadges.isNotEmpty) ...[
              const SizedBox(height: 16),
              Text(
                sheetCtx.tr('佩戴徽章'),
                style: Theme.of(sheetCtx).textTheme.labelMedium?.copyWith(
                  color: tokens.textMuted,
                  fontWeight: FontWeight.w600,
                ),
              ),
              const SizedBox(height: 10),
              LayoutBuilder(
                builder: (_, box) {
                  final items = <Widget>[
                    for (final crownId in row.heldCrownIds)
                      _HonorMiniItem(
                        id: crownId,
                        label: LeaderboardText.crownName(
                          crownId,
                          fallback: crownNames[crownId],
                        ),
                        catalog: catalog,
                      ),
                    for (final badge in row.equippedBadges)
                      _HonorMiniItem(
                        id: badge.id,
                        label: LeaderboardText.badgeName(
                          badge.id,
                          fallback: badge.name,
                        ),
                        stage: badge.stage ?? 1,
                        catalog: catalog,
                      ),
                  ];
                  final cols = items.length.clamp(1, 3);
                  return Wrap(
                    alignment: WrapAlignment.center,
                    spacing: 12,
                    runSpacing: 14,
                    children: [
                      for (final item in items)
                        SizedBox(
                          width: (box.maxWidth - 12 * (cols - 1)) / cols,
                          child: item,
                        ),
                    ],
                  );
                },
              ),
            ],
          ],
        ),
      );
    },
  );
}

/// 段位标准与赛季履历 Sheet（0.78 封顶）。
Future<void> showLeaderboardTierSheet(
  BuildContext context, {
  required LeaderboardRankStatusModel rankStatus,
  LeaderboardBadgeCatalog? catalog,
}) {
  return showAppModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    maxHeightRatio: 0.78,
    showDragHandle: true,
    builder: (sheetCtx) {
      final tokens = sheetCtx.appThemeTokens;
      final tierTitle = LeaderboardText.tierName(
        rankStatus.tierId,
        fallback: rankStatus.tierName,
      );
      return SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            Center(
              child: LeaderboardBadgeSculpture(
                id: rankStatus.tierId,
                name: tierTitle,
                size: 72,
                warning: rankStatus.warning?.active == true,
                catalog: catalog,
              ),
            ),
            const SizedBox(height: 10),
            Text(
              tierTitle,
              textAlign: TextAlign.center,
              style: Theme.of(sheetCtx).textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w700,
                color: tokens.textPrimary,
              ),
            ),
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: tokens.surfaceSoft,
                borderRadius: BorderRadius.circular(14),
              ),
              child: Column(
                children: <Widget>[
                  _InfoRow(
                    label: sheetCtx.tr('近 7 天'),
                    value: LeaderboardText.formatTokens(
                      rankStatus.rolling7dTokens,
                    ),
                  ),
                  if (rankStatus.percentileTop != null) ...[
                    const SizedBox(height: 8),
                    _InfoRow(
                      label: sheetCtx.tr('我的排名'),
                      value: LeaderboardText.percentileTopLabel(
                        rankStatus.percentileTop!,
                      ),
                    ),
                  ],
                  if (rankStatus.nextTierName != null &&
                      rankStatus.nextTierGapTokens != null) ...[
                    const SizedBox(height: 8),
                    _InfoRow(
                      label: LeaderboardText.tierName(
                        rankStatus.nextTierId ?? '',
                        fallback: rankStatus.nextTierName,
                      ),
                      value: LeaderboardText.formatTokens(
                        rankStatus.nextTierGapTokens!,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 16),
            Text(
              sheetCtx.tr('段位标准'),
              style: Theme.of(sheetCtx).textTheme.labelMedium?.copyWith(
                color: tokens.textMuted,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 8),
            _TierStandardsTable(
              currentTierId: rankStatus.tierId,
              catalog: catalog,
            ),
            const SizedBox(height: 16),
            Text(
              sheetCtx.tr('赛季最高段位'),
              style: Theme.of(sheetCtx).textTheme.labelMedium?.copyWith(
                color: tokens.textMuted,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: 8),
            if (rankStatus.seasonHistory.isEmpty)
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: tokens.surfaceSoft,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Text(
                  sheetCtx.tr('暂无历史赛季记录'),
                  textAlign: TextAlign.center,
                  style: TextStyle(color: tokens.textMuted),
                ),
              )
            else
              Container(
                decoration: BoxDecoration(
                  color: tokens.surfaceSoft,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Column(
                  children: <Widget>[
                    for (
                      var i = 0;
                      i < rankStatus.seasonHistory.length;
                      i += 1
                    ) ...[
                      if (i > 0)
                        Divider(
                          height: 0.5,
                          thickness: 0.5,
                          color: tokens.border,
                        ),
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 10,
                        ),
                        child: Row(
                          children: <Widget>[
                            Text(
                              rankStatus.seasonHistory[i].month,
                              style: TextStyle(
                                color: tokens.textSecondary,
                                fontFeatures: const [
                                  FontFeature.tabularFigures(),
                                ],
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Row(
                                mainAxisAlignment: MainAxisAlignment.end,
                                children: <Widget>[
                                  LeaderboardBadgeSculpture(
                                    id: rankStatus.seasonHistory[i].peakTierId,
                                    size: 28,
                                    catalog: catalog,
                                  ),
                                  const SizedBox(width: 6),
                                  Flexible(
                                    child: Text(
                                      LeaderboardText.tierName(
                                        rankStatus.seasonHistory[i].peakTierId,
                                        fallback: rankStatus
                                            .seasonHistory[i]
                                            .peakTierName,
                                      ),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(
                                        fontWeight: FontWeight.w600,
                                        color: tokens.textPrimary,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ],
                ),
              ),
          ],
        ),
      );
    },
  );
}

/// 徽章详情与 5 阶材料阶梯 Sheet（0.78 封顶，底部支持切换榜单展示）。
Future<void> showLeaderboardBadgeDetailSheet(
  BuildContext context, {
  required String id,
  required String name,
  required String description,
  required String ruleHint,
  required double unlockRate,
  required bool unlocked,
  required int stage,
  required bool equipped,
  required String progressLabel,
  List<LeaderboardMasteryStageModel> stages = const [],
  required Future<bool> Function() onToggleEquip,
  LeaderboardBadgeCatalog? catalog,
}) {
  return showAppModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    maxHeightRatio: 0.78,
    showDragHandle: true,
    builder: (sheetCtx) {
      int? preview;
      var localEquipped = equipped;
      var busy = false;
      return StatefulBuilder(
        builder: (ctx, setModalState) {
          final tokens = ctx.appThemeTokens;
          final title = LeaderboardText.badgeName(id, fallback: name);
          return SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 4, 20, 20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                Center(
                  child: LeaderboardBadgeSculpture(
                    id: id,
                    name: title,
                    key: const ValueKey('badge-stage-preview'),
                    size: 120,
                    stage: preview ?? (stage > 0 ? stage : 1),
                    locked: preview == null && !unlocked,
                    catalog: catalog,
                  ),
                ),
                const SizedBox(height: 10),
                Text(
                  title,
                  textAlign: TextAlign.center,
                  style: Theme.of(ctx).textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w700,
                    color: tokens.textPrimary,
                  ),
                ),
                if (description.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Text(
                    description,
                    textAlign: TextAlign.center,
                    style: Theme.of(ctx).textTheme.bodySmall?.copyWith(
                      color: tokens.textSecondary,
                    ),
                  ),
                ],
                if (ruleHint.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(
                    ruleHint,
                    textAlign: TextAlign.center,
                    style: Theme.of(
                      ctx,
                    ).textTheme.labelSmall?.copyWith(color: tokens.textMuted),
                  ),
                ],
                const SizedBox(height: 14),
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: tokens.surfaceSoft,
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Column(
                    children: <Widget>[
                      _InfoRow(
                        label: ctx.tr('全网达成率'),
                        value: '${unlockRate.toStringAsFixed(1)}%',
                      ),
                      if (progressLabel.isNotEmpty) ...[
                        const SizedBox(height: 8),
                        _InfoRow(label: ctx.tr('阶梯进度'), value: progressLabel),
                      ],
                    ],
                  ),
                ),
                if (stages.isNotEmpty) ...[
                  const SizedBox(height: 14),
                  for (final item in stages)
                    ListTile(
                      key: ValueKey('preview-stage-${item.stage}'),
                      selected: (preview ?? stage) == item.stage,
                      selectedTileColor: tokens.surfaceSoft,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                      onTap: () => setModalState(() => preview = item.stage),
                      leading: LeaderboardBadgeSculpture(
                        id: id,
                        stage: item.stage,
                        size: 38,
                        locked: !item.reached,
                        catalog: catalog,
                      ),
                      title: Text(
                        '${item.numeral} · ${LeaderboardText.materialName(item.materialName)}',
                      ),
                      subtitle: Text(
                        item.targetLabel,
                        style: const TextStyle(
                          fontFeatures: [FontFeature.tabularFigures()],
                        ),
                      ),
                    ),
                ],
                const SizedBox(height: 16),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 6,
                  ),
                  decoration: BoxDecoration(
                    color: tokens.surfaceSoft,
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Row(
                    children: <Widget>[
                      Expanded(
                        child: Text(
                          ctx.tr('在榜单展示'),
                          style: TextStyle(
                            fontWeight: FontWeight.w600,
                            color: unlocked
                                ? tokens.textPrimary
                                : tokens.textMuted,
                          ),
                        ),
                      ),
                      Switch.adaptive(
                        key: ValueKey('badge-detail-switch-$id'),
                        value: localEquipped,
                        onChanged: (!unlocked || busy)
                            ? null
                            : (_) async {
                                setModalState(() => busy = true);
                                final ok = await onToggleEquip();
                                if (!ctx.mounted) return;
                                setModalState(() {
                                  busy = false;
                                  if (ok) localEquipped = !localEquipped;
                                });
                              },
                      ),
                    ],
                  ),
                ),
              ],
            ),
          );
        },
      );
    },
  );
}

class _InfoRow extends StatelessWidget {
  const _InfoRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Flexible(
          flex: 3,
          child: Text(
            label,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 13, color: tokens.textSecondary),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          flex: 4,
          child: Text(
            value,
            textAlign: TextAlign.end,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w700,
              color: tokens.textPrimary,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ),
      ],
    );
  }
}

class _HonorMiniItem extends StatelessWidget {
  const _HonorMiniItem({
    required this.id,
    required this.label,
    this.stage = 1,
    this.catalog,
  });

  final String id;
  final String label;
  final int stage;
  final LeaderboardBadgeCatalog? catalog;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        LeaderboardBadgeSculpture(
          id: id,
          name: label,
          stage: stage,
          size: 56,
          catalog: catalog,
        ),
        const SizedBox(height: 4),
        Text(
          label,
          textAlign: TextAlign.center,
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: tokens.textPrimary,
          ),
        ),
      ],
    );
  }
}

class _TierStandardEntry {
  const _TierStandardEntry(this.id, this.ruleKey);

  final String id;
  final String ruleKey;
}

const List<_TierStandardEntry> _kTierStandards = <_TierStandardEntry>[
  _TierStandardEntry('tier_origin', '初始段位'),
  _TierStandardEntry('tier_craftsman_ti', '≥ 1B'),
  _TierStandardEntry('tier_artisan_bronze', '≥ 5B · 前 45%'),
  _TierStandardEntry('tier_chief_obsidian', '≥ 15B · 前 18%'),
  _TierStandardEntry('tier_grandmaster_vermilion', '≥ 40B · 前 5%'),
  _TierStandardEntry('tier_singularity_gold', '≥ 100B · 前 1% · 前 10 名'),
];

class _TierStandardsTable extends StatelessWidget {
  const _TierStandardsTable({required this.currentTierId, this.catalog});

  final String currentTierId;
  final LeaderboardBadgeCatalog? catalog;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final brandDot = isDark ? const Color(0xFFF06440) : const Color(0xFFC24120);

    return ClipRRect(
      key: const ValueKey('tier-standards-table'),
      borderRadius: BorderRadius.circular(14),
      child: DecoratedBox(
        decoration: BoxDecoration(color: tokens.surfaceSoft),
        child: Column(
          children: <Widget>[
            for (var i = 0; i < _kTierStandards.length; i += 1) ...[
              if (i > 0)
                Divider(height: 0.5, thickness: 0.5, color: tokens.border),
              Builder(
                builder: (context) {
                  final item = _kTierStandards[i];
                  final isCurrent = item.id == currentTierId;
                  final name = LeaderboardText.tierName(item.id);
                  return Container(
                    color: isCurrent
                        ? Color.alphaBlend(
                            brandDot.withValues(alpha: 0.10),
                            tokens.surfaceSoft,
                          )
                        : null,
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 9,
                    ),
                    child: Row(
                      children: <Widget>[
                        LeaderboardBadgeSculpture(
                          id: item.id,
                          name: name,
                          size: 44,
                          catalog: catalog,
                        ),
                        const SizedBox(width: 8),
                        Flexible(
                          child: Text(
                            name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: isCurrent
                                  ? FontWeight.w700
                                  : FontWeight.w600,
                              color: tokens.textPrimary,
                            ),
                          ),
                        ),
                        if (isCurrent) ...[
                          const SizedBox(width: 6),
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 6,
                              vertical: 1.5,
                            ),
                            decoration: BoxDecoration(
                              color: brandDot,
                              borderRadius: BorderRadius.circular(5),
                            ),
                            child: Text(
                              context.tr('当前'),
                              style: TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.w700,
                                color: isDark
                                    ? tokens.onDarkAction
                                    : Colors.white,
                              ),
                            ),
                          ),
                        ],
                        const SizedBox(width: 8),
                        Expanded(
                          flex: 2,
                          child: Text(
                            context.tr(item.ruleKey),
                            textAlign: TextAlign.end,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: isCurrent
                                  ? FontWeight.w600
                                  : FontWeight.w500,
                              color: isCurrent
                                  ? tokens.textPrimary
                                  : tokens.textSecondary,
                              fontFeatures: const [
                                FontFeature.tabularFigures(),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                  );
                },
              ),
            ],
          ],
        ),
      ),
    );
  }
}
