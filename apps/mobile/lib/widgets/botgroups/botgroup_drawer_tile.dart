import '../../features/botgroups/state/group_decision_status.dart';
import '../session_window_shell.dart';
import 'package:flutter/material.dart';

import '../../l10n/app_text.dart';
import '../../models/botgroup.dart';
import '../../models/taskbot.dart';
import '../../theme/app_contrast.dart';
import '../../theme/app_motion.dart';
import '../../theme/app_theme_tokens.dart';
import '../motion/agent_avatar_badge.dart';
import '../taskbots/taskbot_avatar.dart';
import 'botgroup_drawer_formatters.dart';

export 'botgroup_drawer_formatters.dart'
    show buildBotGroupListSubtitle, formatBotGroupListClock;

/// 移动端通用的协作群成员头像堆叠（支持 1~4 人 2×2 拼格与实时运行/待关注角标）。
class BotGroupAvatarStackBox extends StatelessWidget {
  const BotGroupAvatarStackBox({
    super.key,
    required this.members,
    this.size = 38,
    this.busy = false,
    this.attention = false,
    this.cutoutColor,
  });

  final List<BotGroupMemberModel> members;
  final double size;
  final bool busy;
  final bool attention;
  final Color? cutoutColor;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final resolvedCutoutColor = cutoutColor ?? tokens.surface;
    final shown = members.take(4).toList(growable: false);

    TaskBotAvatarConfig avatarFor(BotGroupMemberModel m) =>
        TaskBotAvatarScope.resolveAvatar(
          context,
          direct: m.avatar,
          botId: m.botId,
        ) ??
        const TaskBotAvatarConfig();
    Widget inner;
    if (shown.isEmpty) {
      inner = Icon(
        Icons.groups_rounded,
        size: size * 0.48,
        color: tokens.primary,
      );
    } else if (shown.length == 1) {
      inner = TaskBotAvatar(avatar: avatarFor(shown.first), size: size - 6);
    } else if (shown.length == 2) {
      final mini = size * 0.58;
      inner = Stack(
        clipBehavior: Clip.none,
        children: [
          Positioned(
            left: 1,
            top: 1,
            child: TaskBotAvatar(avatar: avatarFor(shown[0]), size: mini),
          ),
          Positioned(
            right: 1,
            bottom: 1,
            child: Container(
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(6),
                border: Border.all(color: tokens.surface, width: 1.2),
              ),
              child: TaskBotAvatar(avatar: avatarFor(shown[1]), size: mini - 1),
            ),
          ),
        ],
      );
    } else {
      final cell = (size - 8) / 2;
      inner = Wrap(
        spacing: 2,
        runSpacing: 2,
        alignment: WrapAlignment.center,
        runAlignment: WrapAlignment.center,
        children: [
          for (final m in shown)
            TaskBotAvatar(avatar: avatarFor(m), size: cell),
        ],
      );
    }

    final presenceState = attention
        ? AgentPresenceState.error
        : (busy ? AgentPresenceState.working : AgentPresenceState.idle);

    return SizedBox(
      width: size,
      height: size,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Center(
            child: AgentAvatarBadge(
              size: size,
              state: presenceState,
              cutoutColor: resolvedCutoutColor,
              child: Container(
                width: size,
                height: size,
                padding: const EdgeInsets.all(2.5),
                decoration: BoxDecoration(
                  color: tokens.surfaceSoft,
                  borderRadius: BorderRadius.circular(size * 0.275),
                ),
                alignment: Alignment.center,
                child: inner,
              ),
            ),
          ),
          if (attention)
            Positioned(
              right: -2,
              top: -2,
              child: Container(
                width: 10,
                height: 10,
                decoration: BoxDecoration(
                  color: tokens.warning,
                  shape: BoxShape.circle,
                  border: Border.all(color: resolvedCutoutColor, width: 1.5),
                ),
              ),
            ),
          if (busy && !attention)
            Positioned(
              right: -1,
              bottom: -1,
              child: Container(
                width: 9,
                height: 9,
                decoration: BoxDecoration(
                  color: tokens.primary,
                  shape: BoxShape.circle,
                  border: Border.all(color: resolvedCutoutColor, width: 1.5),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// 侧栏「协作群」一级分区展开后的单行列表项：左侧头像堆叠，右上群名、醒目待拍板标识与时间，右下信息条。
class BotGroupDrawerTile extends StatelessWidget {
  const BotGroupDrawerTile({
    super.key,
    required this.group,
    required this.onOpen,
    this.selected = false,
  });

  final BotGroupModel group;
  final VoidCallback onOpen;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final sub = buildBotGroupListSubtitle(context, group);
    final timeLabel = formatBotGroupListClock(group.stats.lastMessageAt);
    final pendingAsk = group.stats.hasOpenDecision;
    final pendingApproval = group.stats.pendingApprovalCount > 0;
    final pendingInput = group.stats.pendingInputCount > 0;
    final needsAttention = pendingAsk || pendingApproval || pendingInput;
    final busy =
        group.stats.activeWorkerCount > 0 ||
        (group.scheduleSummary?.runningCount ?? 0) > 0;
    final rail = SessionRailStyle.of(context);
    final railBg = rail?.background ?? tokens.drawerEnd;
    final cutoutColor = selected ? tokens.paper : railBg;
    final tile = tokens.drawerTile(selected, Colors.transparent);
    final badgeBackground = Color.alphaBlend(tokens.warningSoft, railBg);
    final badgeInk = readable(
      tokens.warningText,
      tokens.textPrimary,
      badgeBackground,
    );

    return Padding(
      padding: const EdgeInsets.only(bottom: 3),
      child: Semantics(
        selected: selected,
        child: AnimatedContainer(
          duration: AppMotion.resolve(context, AppMotion.standard),
          curve: AppMotion.stateCurve,
          decoration: tile,
          child: Material(
            key: ValueKey('drawer-botgroup-tile-${group.id}'),
            color: Colors.transparent,
            borderRadius: tokens.drawerTileRadius,
            child: InkWell(
              borderRadius: tokens.drawerTileRadius,
              onTap: onOpen,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 48),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 8.5,
                  ),
                  child: Row(
                    children: [
                      BotGroupAvatarStackBox(
                        members: group.members,
                        size: 38,
                        busy: busy,
                        attention: needsAttention,
                        cutoutColor: cutoutColor,
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    group.name,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: Theme.of(context)
                                        .textTheme
                                        .bodyMedium
                                        ?.copyWith(
                                          fontSize: 14,
                                          height: 1.28,
                                          color: tokens.textPrimary,
                                          fontWeight: FontWeight.w600,
                                        ),
                                  ),
                                ),
                                if (pendingAsk) ...[
                                  const SizedBox(width: 6),
                                  Container(
                                    key: ValueKey(
                                      'drawer-botgroup-pending-ask-${group.id}',
                                    ),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 6,
                                      vertical: 1.5,
                                    ),
                                    decoration: BoxDecoration(
                                      color: badgeBackground,
                                      borderRadius: BorderRadius.circular(999),
                                    ),
                                    child: Text(
                                      group.stats.pendingAskCount > 1
                                          ? '${context.tr('待拍板')} (${group.stats.pendingAskCount})'
                                          : context.tr('待拍板'),
                                      style: Theme.of(context)
                                          .textTheme
                                          .labelSmall
                                          ?.copyWith(
                                            color: badgeInk,
                                            fontSize: 10,
                                            height: 1.1,
                                            fontWeight: FontWeight.w700,
                                          ),
                                    ),
                                  ),
                                ] else if (pendingApproval) ...[
                                  const SizedBox(width: 6),
                                  Container(
                                    key: ValueKey(
                                      'drawer-botgroup-pending-approval-${group.id}',
                                    ),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 6,
                                      vertical: 1.5,
                                    ),
                                    decoration: BoxDecoration(
                                      color: badgeBackground,
                                      borderRadius: BorderRadius.circular(999),
                                    ),
                                    child: Text(
                                      context.tr('待审批'),
                                      style: Theme.of(context)
                                          .textTheme
                                          .labelSmall
                                          ?.copyWith(
                                            color: badgeInk,
                                            fontSize: 10,
                                            height: 1.1,
                                            fontWeight: FontWeight.w700,
                                          ),
                                    ),
                                  ),
                                ] else if (pendingInput) ...[
                                  const SizedBox(width: 6),
                                  Container(
                                    key: ValueKey(
                                      'drawer-botgroup-pending-input-${group.id}',
                                    ),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 6,
                                      vertical: 1.5,
                                    ),
                                    decoration: BoxDecoration(
                                      color: badgeBackground,
                                      borderRadius: BorderRadius.circular(999),
                                    ),
                                    child: Text(
                                      context.tr('待回答'),
                                      style: Theme.of(context)
                                          .textTheme
                                          .labelSmall
                                          ?.copyWith(
                                            color: badgeInk,
                                            fontSize: 10,
                                            height: 1.1,
                                            fontWeight: FontWeight.w700,
                                          ),
                                    ),
                                  ),
                                ],
                                if (timeLabel.isNotEmpty) ...[
                                  const SizedBox(width: 6),
                                  Text(
                                    timeLabel,
                                    style: Theme.of(context)
                                        .textTheme
                                        .labelSmall
                                        ?.copyWith(
                                          color: tokens.textMuted,
                                          fontSize: 11,
                                          fontWeight: FontWeight.w500,
                                          fontFeatures: const [
                                            FontFeature.tabularFigures(),
                                          ],
                                        ),
                                  ),
                                ],
                              ],
                            ),
                            const SizedBox(height: 3.5),
                            Row(
                              children: [
                                if (sub.highlight && !sub.attention) ...[
                                  Container(
                                    width: 5,
                                    height: 5,
                                    decoration: BoxDecoration(
                                      color: tokens.success,
                                      shape: BoxShape.circle,
                                    ),
                                  ),
                                  const SizedBox(width: 5),
                                ],
                                Expanded(
                                  child: Text(
                                    sub.text,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: Theme.of(context)
                                        .textTheme
                                        .labelSmall
                                        ?.copyWith(
                                          fontSize: 12.2,
                                          height: 1.28,
                                          color: sub.attention
                                              ? readable(
                                                  tokens.warningText,
                                                  tokens.textPrimary,
                                                  cutoutColor,
                                                )
                                              : sub.highlight
                                              ? tokens.textSecondary
                                              : tokens.textMuted,
                                          fontWeight: sub.attention
                                              ? FontWeight.w600
                                              : sub.highlight
                                              ? FontWeight.w500
                                              : FontWeight.w400,
                                        ),
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
