import '../theme/app_contrast.dart';
import '../features/botgroups/state/group_decision_status.dart';
import 'package:flutter/material.dart';

import '../l10n/app_text.dart';
import '../l10n/domains/session_text.dart';
import '../models/botgroup.dart';
import '../models/remote_session.dart';
import '../models/taskbot.dart';
import '../utils/app_haptics.dart';

import '../theme/app_motion.dart';
import '../theme/app_theme_tokens.dart';

import '../models/drawer_category_tab.dart';
export '../models/drawer_category_tab.dart';

/// 跨 Tab 互斥语义提醒点等级（warning > running > unread > none）。
enum DrawerTabAlertTone { none, unread, running, warning }

/// 计算「会话」Tab 互斥语义提醒等级：待审批 > 运行中 > 未读完成。
DrawerTabAlertTone resolveSessionsTabAlertTone(
  List<RemoteSessionModel> sessions,
  Set<String> unreadSessionIds,
) {
  var hasRunning = false;
  var hasUnread = false;
  for (final session in sessions) {
    if (session.isHidden) continue;
    if (session.status == 'waiting-approval') {
      return DrawerTabAlertTone.warning;
    }
    if (session.status == 'running' || session.status == 'starting') {
      hasRunning = true;
    }
    if (unreadSessionIds.contains(session.id)) {
      hasUnread = true;
    }
  }
  if (hasRunning) return DrawerTabAlertTone.running;
  if (hasUnread) return DrawerTabAlertTone.unread;
  return DrawerTabAlertTone.none;
}

/// 计算「智能体」Tab 互斥语义提醒等级：待确认/审批 > 运行中。
DrawerTabAlertTone resolveTaskBotsTabAlertTone(List<TaskBotModel> bots) {
  var hasRunning = false;
  for (final bot in bots) {
    if (bot.needsAttention) {
      return DrawerTabAlertTone.warning;
    }
    if (bot.isRunning) {
      hasRunning = true;
    }
  }
  return hasRunning ? DrawerTabAlertTone.running : DrawerTabAlertTone.none;
}

/// 计算「协作群」Tab 互斥语义提醒等级：待拍板/待审批/待回答 > 协作中。
DrawerTabAlertTone resolveBotGroupsTabAlertTone(List<BotGroupModel> groups) {
  var hasRunning = false;
  for (final group in groups) {
    if (group.stats.hasOpenDecision ||
        group.stats.pendingApprovalCount > 0 ||
        group.stats.pendingInputCount > 0) {
      return DrawerTabAlertTone.warning;
    }
    if (group.stats.activeWorkerCount > 0 ||
        (group.scheduleSummary?.runningCount ?? 0) > 0) {
      hasRunning = true;
    }
  }
  return hasRunning ? DrawerTabAlertTone.running : DrawerTabAlertTone.none;
}

/// 平铺与智能体主页同序，状态优先级只用于标签分组。
List<TaskBotModel> sortDrawerTaskBotsForTab(List<TaskBotModel> bots) =>
    sortTaskBotsLikeConsole(bots);

DateTime _botGroupActivityTime(BotGroupModel group) {
  final raw = group.stats.lastMessageAt?.trim().isNotEmpty == true
      ? group.stats.lastMessageAt!.trim()
      : (group.updatedAt?.trim() ?? '');
  return DateTime.tryParse(raw) ?? DateTime.fromMillisecondsSinceEpoch(0);
}

/// 「协作群」Tab 全量排序：待拍板/待审批/待回答 > 协作中 > 最近活跃倒序。
List<BotGroupModel> sortDrawerBotGroupsForTab(List<BotGroupModel> groups) {
  int tier(BotGroupModel group) {
    if (group.stats.hasOpenDecision ||
        group.stats.pendingApprovalCount > 0 ||
        group.stats.pendingInputCount > 0) {
      return 3;
    }
    if (group.stats.activeWorkerCount > 0 ||
        (group.scheduleSummary?.runningCount ?? 0) > 0) {
      return 2;
    }
    if (group.enabled) return 1;
    return 0;
  }

  final indexed = groups.asMap().entries.toList(growable: false)
    ..sort((left, right) {
      final tierCompare = tier(right.value).compareTo(tier(left.value));
      if (tierCompare != 0) return tierCompare;
      final timeCompare = _botGroupActivityTime(
        right.value,
      ).compareTo(_botGroupActivityTime(left.value));
      if (timeCompare != 0) return timeCompare;
      return left.key.compareTo(right.key);
    });
  return List.unmodifiable(indexed.map((e) => e.value));
}

/// 透明分类栏，仅点击切换，避免与关闭抽屉的滑动手势冲突。
class DrawerCategoryTabs extends StatelessWidget {
  const DrawerCategoryTabs({
    super.key,
    required this.activeTab,
    required this.sessionsTone,
    required this.taskBotsTone,
    required this.botGroupsTone,
    required this.onSelectTab,
  });

  final DrawerCategoryTab activeTab;
  final DrawerTabAlertTone sessionsTone;
  final DrawerTabAlertTone taskBotsTone;
  final DrawerTabAlertTone botGroupsTone;
  final ValueChanged<DrawerCategoryTab> onSelectTab;

  double _thumbAlignmentX(DrawerCategoryTab tab) {
    return switch (tab) {
      DrawerCategoryTab.sessions => -1.0,
      DrawerCategoryTab.taskbots => 0.0,
      DrawerCategoryTab.botgroups => 1.0,
    };
  }

  DrawerTabAlertTone _toneFor(DrawerCategoryTab tab) {
    return switch (tab) {
      DrawerCategoryTab.sessions => sessionsTone,
      DrawerCategoryTab.taskbots => taskBotsTone,
      DrawerCategoryTab.botgroups => botGroupsTone,
    };
  }

  String _labelFor(BuildContext context, DrawerCategoryTab tab) {
    return switch (tab) {
      DrawerCategoryTab.sessions => context.tr('会话'),
      DrawerCategoryTab.taskbots => context.tr('智能体'),
      DrawerCategoryTab.botgroups => context.tr('协作群'),
    };
  }

  IconData _iconFor(DrawerCategoryTab tab) {
    return switch (tab) {
      DrawerCategoryTab.sessions => Icons.chat_bubble_outline_rounded,
      DrawerCategoryTab.taskbots => Icons.smart_toy_outlined,
      DrawerCategoryTab.botgroups => Icons.groups_outlined,
    };
  }

  String _semanticsLabel(
    BuildContext context,
    DrawerCategoryTab tab,
    DrawerTabAlertTone tone,
  ) {
    final base = _labelFor(context, tab);
    return switch (tone) {
      DrawerTabAlertTone.warning => SessionText.drawerTabAttentionSemantics(
        base,
        context.tr('待处理事项'),
      ),
      DrawerTabAlertTone.running => SessionText.drawerTabAttentionSemantics(
        base,
        context.tr('正在运行'),
      ),
      DrawerTabAlertTone.unread => SessionText.drawerTabAttentionSemantics(
        base,
        context.tr('未读更新'),
      ),
      DrawerTabAlertTone.none => base,
    };
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final isDark =
        ThemeData.estimateBrightnessForColor(tokens.pageBackground) ==
        Brightness.dark;
    return SizedBox(
      key: const ValueKey('drawer-category-tabs'),
      height: 44,
      child: LayoutBuilder(
        builder: (context, constraints) {
          final segmentWidth =
              constraints.maxWidth / DrawerCategoryTab.values.length;
          return Stack(
            alignment: Alignment.bottomCenter,
            children: [
              Container(
                key: const ValueKey('drawer-category-tab-track'),
                height: .5,
                decoration: BoxDecoration(
                  color: tokens.border.withValues(alpha: isDark ? .42 : .65),
                ),
              ),
              AnimatedAlign(
                alignment: AlignmentDirectional(_thumbAlignmentX(activeTab), 1),
                duration: AppMotion.resolve(
                  context,
                  const Duration(milliseconds: 200),
                ),
                curve: Curves.easeOutCubic,
                child: SizedBox(
                  width: segmentWidth,
                  height: 2,
                  child: Center(
                    child: Container(
                      key: const ValueKey('drawer-category-tab-thumb'),
                      width: (segmentWidth / 2).clamp(0.0, 36.0),
                      height: 2,
                      decoration: BoxDecoration(
                        color: tokens.primary,
                        borderRadius: BorderRadius.circular(999),
                      ),
                    ),
                  ),
                ),
              ),
              Row(
                children: [
                  for (final tab in DrawerCategoryTab.values)
                    Expanded(
                      child: _DrawerTabSegmentButton(
                        key: ValueKey('drawer-tab-${tab.name}'),
                        tab: tab,
                        icon: _iconFor(tab),
                        label: _labelFor(context, tab),
                        selected: activeTab == tab,
                        tone: _toneFor(tab),
                        semanticsLabel: _semanticsLabel(
                          context,
                          tab,
                          _toneFor(tab),
                        ),
                        isDark: isDark,
                        onTap: () {
                          AppHaptics.tick();
                          onSelectTab(tab);
                        },
                      ),
                    ),
                ],
              ),
            ],
          );
        },
      ),
    );
  }
}

class _DrawerTabSegmentButton extends StatelessWidget {
  const _DrawerTabSegmentButton({
    super.key,
    required this.tab,
    required this.icon,
    required this.label,
    required this.selected,
    required this.tone,
    required this.semanticsLabel,
    required this.isDark,
    required this.onTap,
  });

  final DrawerCategoryTab tab;
  final IconData icon;
  final String label;
  final bool selected;
  final DrawerTabAlertTone tone;
  final String semanticsLabel;
  final bool isDark;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    // 当前已选中 Tab 隐藏外置提醒点降噪，突出未选中 Tab 的待处理提醒。
    final showAlertDot = !selected && tone != DrawerTabAlertTone.none;
    final iconColor = selected ? tokens.primary : tokens.textMuted;
    final labelColor = selected
        ? tokens.textPrimary
        : readable(tokens.textMuted, tokens.textPrimary, tokens.drawerEnd);

    return Semantics(
      selected: selected,
      button: true,
      label: semanticsLabel,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        excludeFromSemantics: true,
        onTap: onTap,
        child: SizedBox(
          height: 44,
          child: Center(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 6),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(icon, size: 15, color: iconColor),
                  const SizedBox(width: 5),
                  Flexible(
                    child: Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      softWrap: false,
                      style: Theme.of(context).textTheme.labelMedium?.copyWith(
                        fontSize: selected ? 13.5 : 13,
                        height: 1.2,
                        fontWeight: selected
                            ? FontWeight.w700
                            : FontWeight.w500,
                        color: labelColor,
                      ),
                    ),
                  ),
                  if (showAlertDot) ...[
                    const SizedBox(width: 4),
                    _TabStatusDot(
                      key: ValueKey('drawer-tab-dot-${tab.name}'),
                      tone: tone,
                      isDark: isDark,
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _TabStatusDot extends StatefulWidget {
  const _TabStatusDot({super.key, required this.tone, required this.isDark});

  final DrawerTabAlertTone tone;
  final bool isDark;

  @override
  State<_TabStatusDot> createState() => _TabStatusDotState();
}

class _TabStatusDotState extends State<_TabStatusDot>
    with SingleTickerProviderStateMixin {
  AnimationController? _pulseController;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _syncPulse();
  }

  @override
  void didUpdateWidget(covariant _TabStatusDot oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.tone != widget.tone) {
      _syncPulse();
    }
  }

  void _syncPulse() {
    final reduced =
        AppMotion.isReduced(context) ||
        MediaQuery.maybeDisableAnimationsOf(context) == true;
    if (widget.tone == DrawerTabAlertTone.running && !reduced) {
      _pulseController ??= AnimationController(
        vsync: this,
        duration: const Duration(milliseconds: 1400),
      );
      if (!_pulseController!.isAnimating) {
        _pulseController!.repeat(reverse: true);
      }
    } else {
      _pulseController?.stop();
    }
  }

  @override
  void dispose() {
    _pulseController?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    const size = 5.0;
    final color = switch (widget.tone) {
      DrawerTabAlertTone.warning => tokens.warning,
      DrawerTabAlertTone.running => tokens.brandAccent,
      DrawerTabAlertTone.unread => tokens.info,
      DrawerTabAlertTone.none => Colors.transparent,
    };

    final dot = Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: color, shape: BoxShape.circle),
    );

    final controller = _pulseController;
    if (widget.tone != DrawerTabAlertTone.running ||
        controller == null ||
        !controller.isAnimating) {
      return dot;
    }

    return FadeTransition(
      opacity: Tween<double>(begin: 0.52, end: 1.0).animate(controller),
      child: dot,
    );
  }
}
