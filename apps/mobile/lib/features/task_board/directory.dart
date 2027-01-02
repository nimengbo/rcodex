import '../../theme/app_contrast.dart';
import '../../widgets/app_icon_action.dart';
import '../../theme/app_radius_tokens.dart';
import 'package:flutter/material.dart';
import '../../l10n/app_text.dart';
import '../../models/botgroup.dart';
import '../../theme/app_theme_tokens.dart';
import '../../widgets/mobile_sheet_controls.dart';
import '../../widgets/taskbots/taskbot_avatar.dart';
import '../../widgets/botgroups/botgroup_drawer_tile.dart';
import '../../widgets/app_modal_bottom_sheet.dart';
import '../side_chat/transport.dart';
import 'board.dart';

List<BotGroupModel> searchGroups(List<BotGroupModel> groups, String query) {
  final q = query.trim().toLowerCase();
  bool hit(String name) => name.toLowerCase().contains(q);
  if (q.isEmpty) return groups;
  return groups
      .where(
        (g) =>
            hit(g.name) ||
            g.members.any(
              (m) => hit(m.name) || hit(m.displayName) || hit(m.handle),
            ),
      )
      .toList();
}

List<BotGroupModel> recentGroups(List<BotGroupModel> groups) {
  int rank(BotGroupStatsModel stats) =>
      stats.pendingAsk || stats.pendingAskCount > 0
      ? 0
      : stats.activeWorkerCount > 0
      ? 1
      : 2;
  String time(BotGroupModel group) =>
      group.stats.lastMessageAt ?? group.updatedAt ?? '';
  return [...groups]..sort((a, b) {
    final diff = rank(a.stats) - rank(b.stats);
    return diff != 0 ? diff : time(b).compareTo(time(a));
  });
}

Future<void> switchGroup(
  BuildContext context,
  List<BotGroupModel> groups,
  String current,
  VoidCallback top,
  ValueChanged<BotGroupModel> open,
) async {
  final list = recentGroups(groups);
  final config = TaskBotAvatarScope.of(context);
  final result = await showAppModalBottomSheet<int>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    maxHeightRatio: .78,
    builder: (ctx) {
      final t = ctx.appThemeTokens;
      return TaskBotAvatarScope(
        config: config,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Expanded(child: Text(ctx.tr('切换协作群'), style: sheetTitle)),
                  AppIconAction(
                    onPressed: () => Navigator.pop(ctx, -1),
                    tooltip: context.tr('回到顶部'),
                    icon: Icons.vertical_align_top_rounded,
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Flexible(
                child: softBox(
                  t.surfaceWell,
                  ListView.separated(
                    shrinkWrap: true,
                    itemCount: list.length,
                    separatorBuilder: (_, _) => divided(ctx),
                    itemBuilder: (ctx, i) {
                      final g = list[i],
                          s = g.stats,
                          selected = g.id == current,
                          busy = s.activeWorkerCount > 0,
                          alert = s.pendingAsk || s.pendingAskCount > 0;
                      return SheetRow(
                        height: 60,
                        selected: selected,
                        leading: BotGroupAvatarStackBox(
                          members: g.members,
                          size: 34,
                          attention: alert,
                          busy: busy,
                          cutoutColor: selected ? t.primarySoft : t.surfaceWell,
                        ),
                        title: Text(g.name),
                        subtitle: Text(
                          '${g.members.length} ${ctx.tr('成员')} · ${g.members.map((m) => m.displayName).join('、')}',
                        ),
                        trailing: alert
                            ? tag(t.warningSoft, t.warningText, ctx.tr('待拍板'))
                            : busy
                            ? tag(
                                t.primarySoft,
                                t.primary,
                                '● ${ctx.tr('执勤中')}',
                              )
                            : null,
                        onTap: () => Navigator.pop(ctx, i),
                      );
                    },
                  ),
                ),
              ),
            ],
          ),
        ),
      );
    },
  );
  if (!context.mounted || result == null) return;
  if (result < 0) {
    top();
  } else if (list[result].id != current) {
    open(list[result]);
  }
}

class GroupDirectory extends StatefulWidget {
  const GroupDirectory({
    super.key,
    required this.net,
    required this.groups,
    required this.active,
    required this.open,
    required this.builder,
  });
  final MobileTransport net;
  final List<BotGroupModel> groups;
  final bool active;
  final Future<void> Function() open;
  final Widget Function(List<BotGroupModel>, bool, Future<void> Function())
  builder;
  @override
  State<GroupDirectory> createState() => _GroupDirectoryState();
}

class _GroupDirectoryState extends State<GroupDirectory> {
  final input = TextEditingController();
  bool searching = false, fetching = false;
  Data? badge;
  @override
  void initState() {
    super.initState();
    InterruptedTasks.changed.addListener(refresh);
    if (widget.active) refresh();
  }

  @override
  void didUpdateWidget(GroupDirectory old) {
    super.didUpdateWidget(old);
    if (!widget.active || widget.groups.length < 2) {
      searching = false;
      input.clear();
    }
    if (widget.active && !old.active) refresh();
  }

  Future<void> refresh() async {
    if (fetching || widget.net.config.isDemo) return;
    fetching = true;
    final version = InterruptedTasks.changed.value;
    try {
      final data = await widget.net.json('/botgroups/task-board/badge');
      if (mounted) setState(() => badge = data);
    } catch (_) {
      /* 角标失败不阻塞目录 */
    } finally {
      fetching = false;
      if (mounted && version != InterruptedTasks.changed.value) refresh();
    }
  }

  @override
  void dispose() {
    InterruptedTasks.changed.removeListener(refresh);
    input.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = context.appThemeTokens;
    // 减弱动效时跳过动画布局，避免零时长控制器在布局期间重新标记自身。
    Widget searchSlot(Widget child) => MediaQuery.disableAnimationsOf(context)
        ? child
        : AnimatedSize(
            duration: const Duration(milliseconds: 180),
            child: child,
          );
    final warningBg = Color.alphaBlend(t.warningSoft, t.drawerEnd);
    final runningBg = Color.alphaBlend(t.primarySoft, t.drawerEnd);
    final filtered = searchGroups(widget.groups, input.text);
    final a = seq(badge?['attentionCount']), r = seq(badge?['runningCount']);
    void toggle() => setState(() {
      searching = !searching;
      input.clear();
    });
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14),
          child: Row(
            children: [
              Expanded(
                child: InkWell(
                  key: const ValueKey('drawer-task-board'),
                  borderRadius: context.appRadiusTokens.mdRadius,
                  onTap: () async {
                    await widget.open();
                    if (mounted) await refresh();
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 9),
                    child: SizedBox(
                      height: 44,
                      child: Row(
                        spacing: 8,
                        children: [
                          Icon(
                            Icons.view_agenda_outlined,
                            color: a > 0 ? t.primary : t.textSecondary,
                            size: 16,
                          ),
                          Expanded(
                            child: Text(
                              context.tr('任务看板'),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                color: t.textPrimary,
                                fontSize: 13.5,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          if (a + r > 0)
                            Flexible(
                              child: FittedBox(
                                fit: BoxFit.scaleDown,
                                child: Row(
                                  spacing: 4,
                                  children: [
                                    if (a > 0)
                                      tag(
                                        warningBg,
                                        readable(
                                          t.warningText,
                                          t.textPrimary,
                                          warningBg,
                                        ),
                                        '$a ${context.tr('待关注')}',
                                      ),
                                    if (r > 0)
                                      tag(
                                        runningBg,
                                        readable(
                                          t.primary,
                                          t.textPrimary,
                                          runningBg,
                                        ),
                                        '$r ${context.tr('进行中')}',
                                      ),
                                  ],
                                ),
                              ),
                            ),
                          Icon(
                            Icons.chevron_right_rounded,
                            size: 16,
                            color: t.textMuted,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
              if (widget.groups.length >= 2)
                AppIconAction(
                  tooltip: context.tr('搜索协作群'),
                  icon: Icons.search_rounded,
                  active: searching,
                  onPressed: toggle,
                ),
            ],
          ),
        ),
        Divider(
          height: .5,
          thickness: .5,
          indent: 14,
          endIndent: 14,
          color: t.border.withValues(alpha: t.night ? .35 : .55),
        ),
        searchSlot(
          !searching
              ? const SizedBox.shrink()
              : Padding(
                  padding: const EdgeInsets.fromLTRB(14, 2, 14, 6),
                  child: Row(
                    children: [
                      Expanded(
                        child: Focus(
                          child: Builder(
                            builder: (ctx) => SizedBox(
                              height: 44,
                              child: Stack(
                                alignment: Alignment.center,
                                children: [
                                  Container(
                                    height: 36,
                                    decoration: BoxDecoration(
                                      color: t.surfaceWell,
                                      borderRadius: BorderRadius.circular(999),
                                      border: Focus.of(ctx).hasFocus
                                          ? Border.all(
                                              color: t.primary,
                                              width: 1.5,
                                            )
                                          : null,
                                    ),
                                  ),
                                  Row(
                                    children: [
                                      const SizedBox(width: 12),
                                      Icon(
                                        Icons.search,
                                        size: 16,
                                        color: t.textMuted,
                                      ),
                                      const SizedBox(width: 6),
                                      Expanded(
                                        child: TextField(
                                          controller: input,
                                          autofocus: true,
                                          onChanged: (_) => setState(() {}),
                                          style: const TextStyle(fontSize: 14),
                                          maxLines: 1,
                                          textAlignVertical:
                                              TextAlignVertical.center,
                                          decoration: bareInputDecoration(
                                            context.tr('搜索群名或成员'),
                                            TextStyle(color: t.textMuted),
                                          ),
                                        ),
                                      ),
                                      if (input.text.isNotEmpty)
                                        roundKey(
                                          context.tr('清空'),
                                          Icons.cancel_outlined,
                                          Colors.transparent,
                                          t.textMuted,
                                          () => setState(input.clear),
                                        ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      SoftPill(
                        onPressed: toggle,
                        child: Text(context.tr('取消')),
                      ),
                    ],
                  ),
                ),
        ),
        Expanded(
          child: widget.builder(
            filtered,
            input.text.trim().isNotEmpty,
            refresh,
          ),
        ),
      ],
    );
  }
}
