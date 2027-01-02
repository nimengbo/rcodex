/// 协作群主区顶栏与 8 人实时成员状态头像条（BG-02）。
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../plugins/plugin_host_overlay.dart';
import 'botgroup_ui_helpers.dart';

final class DesktopBotGroupHeader extends StatelessWidget {
  const DesktopBotGroupHeader({
    super.key,
    required this.group,
    required this.endpoint,
    required this.liveActivities,
    required this.flowOpen,
    required this.processExpanded,
    this.activeDrawer,
    this.onOpenBoard,
    this.attentionCount = 0,
    required this.onToggleFlow,
    required this.onToggleProcessExpanded,
    required this.onOpenSessions,
    required this.onOpenGit,
    required this.onOpenFiles,
    required this.onOpenSchedules,
    required this.onOpenSettings,
    required this.onSelectLiveBot,
    required this.onMentionMember,
  });

  final BotGroupModel group;
  final AuthConfig endpoint;
  final List<BotGroupLiveActivityModel> liveActivities;
  final bool flowOpen;
  final bool processExpanded;
  final String? activeDrawer;
  final VoidCallback? onOpenBoard;
  final int attentionCount;
  final VoidCallback onToggleFlow;
  final VoidCallback onToggleProcessExpanded;
  final VoidCallback onOpenSessions;
  final VoidCallback onOpenGit;
  final VoidCallback onOpenFiles;
  final VoidCallback onOpenSchedules;
  final VoidCallback onOpenSettings;
  final ValueChanged<String> onSelectLiveBot;
  final ValueChanged<BotGroupMemberModel> onMentionMember;

  @override
  Widget build(BuildContext context) {
    final activityByBot = {for (final a in liveActivities) a.botId: a};
    final sortedMembers = _sortMembers(group.members, activityByBot);
    final groupBusy = liveActivities.isNotEmpty;
    final hasWaiting = liveActivities.any(
      (activity) => activity.needsAttention,
    );
    final headers = buildGatewayImageHeaders(endpoint);

    final workspace = group.workspacePath?.trim().isNotEmpty == true;
    final summary = group.scheduleSummary;
    final toggle = Semantics(
      expanded: flowOpen,
      child: DesktopButton(
        height: 32,
        selected: flowOpen,
        tooltip: flowOpen ? '收起交互流看板' : '查看最近协作交互流',
        onPressed: onToggleFlow,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          spacing: 6,
          children: [
            const DesktopIcon(DesktopGlyph.workflow, size: 14),
            Text(
              groupBusy && !flowOpen ? '交互流 · ${liveActivities.length}' : '交互流',
            ),
            if (groupBusy)
              GroupPulseDot(
                tone: hasWaiting ? DesktopTone.warning : DesktopTone.info,
              ),
          ],
        ),
      ),
    );
    DesktopHeaderAction item(
      String label,
      DesktopGlyph icon,
      VoidCallback onPressed, [
      bool notice = false,
    ]) => (label: label, icon: icon, onPressed: onPressed, notice: notice);
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        LayoutBuilder(
          builder: (context, box) {
            final slots = ((box.maxWidth - 454) / 19).floor().clamp(0, 8);
            final visibleMembers = sortedMembers.take(slots).toList();
            final overflowCount = sortedMembers.length - visibleMembers.length;
            final tiny = box.maxWidth < 430;
            final roster = _RosterPopoverTrigger(
              members: sortedMembers,
              activityByBot: activityByBot,
              overflowCount: overflowCount,
              endpoint: endpoint,
              imageHeaders: headers,
              onMentionMember: onMentionMember,
              onSelectLiveBot: onSelectLiveBot,
              onManageMembers: onOpenSettings,
            );
            final process = item(
              processExpanded ? '收起过程消息' : '展开过程消息',
              processExpanded
                  ? DesktopGlyph.listChevronsDownUp
                  : DesktopGlyph.listChevronsUpDown,
              onToggleProcessExpanded,
            );
            final narrow =
                MediaQuery.sizeOf(context).width < 1024 || box.maxWidth < 640;
            return DesktopPageHeader(
              visibleActionLimit: narrow ? 0 : 2,
              menuCounts: {
                DesktopGlyph.calendarClock: summary?.activeCount ?? 0,
                DesktopGlyph.messageSquareText: activityByBot.length,
                DesktopGlyph.listChecks: attentionCount,
              },
              title: Row(
                children: [
                  Flexible(
                    child: Text(
                      group.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DesktopType.title.copyWith(
                        fontSize: 15,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  if (workspace && box.maxWidth >= 880)
                    _WorkspaceBranchChip(group: group),
                  const SizedBox(width: 10),
                  if (visibleMembers.isNotEmpty)
                    SizedBox(
                      width: 19.0 * visibleMembers.length + 5,
                      height: 32,
                      child: Stack(
                        clipBehavior: Clip.none,
                        children: [
                          for (final (i, m) in visibleMembers.indexed)
                            Positioned(
                              left: 19.0 * i,
                              top: 4,
                              child: _MemberAvatarChip(
                                member: m,
                                activity: activityByBot[m.botId],
                                groupBusy: groupBusy,
                                endpoint: endpoint,
                                imageHeaders: headers,
                                onTap: () => activityByBot.containsKey(m.botId)
                                    ? onSelectLiveBot(m.botId)
                                    : onMentionMember(m),
                              ),
                            ),
                        ],
                      ),
                    ),
                  roster,
                ],
              ),
              actions: [
                if (!tiny) toggle,
                if (!tiny)
                  DesktopButton.icon(
                    size: 32,
                    kind: DesktopButtonKind.ghost,
                    selected: activeDrawer == 'files',
                    tooltip: '查看和下载本群工作区、交付物与附件文件',
                    onPressed: onOpenFiles,
                    child: const DesktopIcon(DesktopGlyph.folderOpen, size: 16),
                  ),
                const PluginWorkspaceHeaderTriggers(),
              ],
              secondary: [
                if (tiny)
                  item(
                    flowOpen ? '收起交互流' : '交互流',
                    DesktopGlyph.workflow,
                    onToggleFlow,
                    hasWaiting,
                  ),
                if (tiny) item('群文件', DesktopGlyph.folderOpen, onOpenFiles),
                item(
                  '关联会话',
                  DesktopGlyph.messageSquareText,
                  onOpenSessions,
                  groupBusy,
                ),
                if (narrow) process,
                if (workspace)
                  item('Git 变更', DesktopGlyph.gitBranch, onOpenGit),
                if (onOpenBoard != null)
                  item(
                    '任务看板',
                    DesktopGlyph.listChecks,
                    onOpenBoard!,
                    attentionCount > 0,
                  ),
                if (!narrow) process,
                item(
                  '定时任务',
                  DesktopGlyph.calendarClock,
                  onOpenSchedules,
                  (summary?.activeCount ?? 0) > 0 ||
                      (summary?.runningCount ?? 0) > 0,
                ),
                item('群设置', DesktopGlyph.settings, onOpenSettings),
              ],
            );
          },
        ),
        if ((group.scheduleSummary?.activeCount ?? 0) > 0 ||
            (group.scheduleSummary?.runningCount ?? 0) > 0)
          _ScheduleStrip(
            summary: group.scheduleSummary!,
            onTap: onOpenSchedules,
          ),
      ],
    );
  }

  static List<BotGroupMemberModel> _sortMembers(
    List<BotGroupMemberModel> members,
    Map<String, BotGroupLiveActivityModel> activityByBot,
  ) {
    int rank(BotGroupMemberModel m) {
      final activity = activityByBot[m.botId];
      if (activity?.needsAttention == true) return 4;
      return switch (activity?.status) {
        'running' => 3,
        'queued' => 2,
        _ => 1,
      };
    }

    return [...members]..sort((a, b) => rank(b).compareTo(rank(a)));
  }
}

class _MemberAvatarChip extends StatelessWidget {
  const _MemberAvatarChip({
    required this.member,
    required this.activity,
    required this.groupBusy,
    required this.endpoint,
    required this.imageHeaders,
    required this.onTap,
  });

  final BotGroupMemberModel member;
  final BotGroupLiveActivityModel? activity;
  final bool groupBusy;
  final AuthConfig endpoint;
  final Map<String, String>? imageHeaders;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final isActive = activity != null;
    final isWaiting = activity?.needsAttention == true;
    final isQueued = activity?.status == 'queued';
    final ringColor = isWaiting
        ? tokens.semantic(DesktopTone.warning).base
        : isQueued
        ? tokens.textMuted
        : tokens.semantic(DesktopTone.info).base;
    final statusText = activity?.waitingForInput == true
        ? '待你回答（点击查看详情）'
        : isWaiting
        ? '待你审批（点击查看详情）'
        : isQueued
        ? '排队中（点击查看详情）'
        : isActive
        ? '${activity!.label.isNotEmpty ? activity!.label : '执行中'}（点击查看详情）'
        : '空闲（点击 @ 提及）';

    final tooltipParts = [
      '${member.displayName} · ${formatBotGroupMemberRole(isLead: member.isLead, canWriteFiles: member.canWriteFiles)}',
      if (member.focus.trim().isNotEmpty) member.focus.trim(),
      if (member.model?.trim().isNotEmpty ?? false) member.model!.trim(),
      statusText,
    ];

    return Tooltip(
      message: tooltipParts.join(' · '),
      child: Transform.translate(
        offset: isActive ? const Offset(0, -2) : Offset.zero,
        child: Opacity(
          opacity: (groupBusy && !isActive) ? 0.6 : 1.0,
          child: InkWell(
            onTap: onTap,
            borderRadius: BorderRadius.circular(8),
            child: Stack(
              clipBehavior: Clip.none,
              children: [
                Container(
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    boxShadow: [
                      BoxShadow(color: tokens.surfaceL1Rail, spreadRadius: 2),
                      if (isActive)
                        BoxShadow(color: ringColor, spreadRadius: 1.5),
                    ],
                  ),
                  child: ClipOval(
                    child: DesktopBotAvatar(
                      seed: member.botId,
                      avatar: toDesktopAvatarConfig(member.avatar, endpoint),
                      size: DesktopAvatarSize.sm,
                      preferStatic: true,
                      imageHeaders: imageHeaders,
                    ),
                  ),
                ),
                if (isActive)
                  Positioned(
                    right: -2,
                    bottom: -2,
                    child: Container(
                      width: 8,
                      height: 8,
                      decoration: BoxDecoration(
                        color: ringColor,
                        shape: BoxShape.circle,
                        boxShadow: [
                          BoxShadow(color: tokens.surfaceL1, spreadRadius: 1.5),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _RosterPopoverTrigger extends StatelessWidget {
  const _RosterPopoverTrigger({
    required this.members,
    required this.activityByBot,
    required this.overflowCount,
    required this.endpoint,
    required this.imageHeaders,
    required this.onMentionMember,
    required this.onSelectLiveBot,
    required this.onManageMembers,
  });

  final List<BotGroupMemberModel> members;
  final Map<String, BotGroupLiveActivityModel> activityByBot;
  final int overflowCount;
  final AuthConfig endpoint;
  final Map<String, String>? imageHeaders;
  final ValueChanged<BotGroupMemberModel> onMentionMember;
  final ValueChanged<String> onSelectLiveBot;
  final VoidCallback onManageMembers;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return InkWell(
      onTap: () => _showRosterMenu(context),
      borderRadius: BorderRadius.circular(999),
      child: Container(
        height: 24,
        padding: const EdgeInsets.symmetric(horizontal: 8),
        decoration: BoxDecoration(
          color: tokens.surfaceWell,
          borderRadius: BorderRadius.circular(999),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (overflowCount > 0)
              DesktopMetaText('+$overflowCount')
            else ...[
              DesktopIcon(
                DesktopGlyph.group,
                size: 12,
                color: tokens.textMuted,
              ),
              const SizedBox(width: 4),
              DesktopMetaText('${members.length}'),
            ],
          ],
        ),
      ),
    );
  }

  void _showRosterMenu(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    showDialog<void>(
      context: context,
      barrierColor: tokens.drawerScrim,
      builder: (dialogContext) => Dialog(
        backgroundColor: Colors.transparent,
        elevation: 0,
        child: DesktopSurface(
          elevation: DesktopElevation.l4,
          radius: DesktopRadius.xl,
          clipBehavior: Clip.antiAlias,
          child: SizedBox(
            width: 320,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 14, 16, 10),
                  child: Row(
                    children: [
                      Text(
                        '群成员花名册',
                        style: DesktopType.body.copyWith(
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(width: 6),
                      DesktopMetaText('${members.length}'),
                    ],
                  ),
                ),
                Divider(height: 1, color: tokens.drawerHairline),
                ConstrainedBox(
                  constraints: const BoxConstraints(maxHeight: 280),
                  child: ListView.builder(
                    shrinkWrap: true,
                    itemCount: members.length,
                    itemBuilder: (context, index) {
                      final m = members[index];
                      final act = activityByBot[m.botId];
                      return ListTile(
                        dense: true,
                        leading: DesktopBotAvatar(
                          seed: m.botId,
                          avatar: toDesktopAvatarConfig(m.avatar, endpoint),
                          size: DesktopAvatarSize.sm,
                          preferStatic: true,
                          imageHeaders: imageHeaders,
                        ),
                        title: Row(
                          children: [
                            Flexible(
                              child: Text(
                                m.displayName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: DesktopType.body.copyWith(fontSize: 13),
                              ),
                            ),
                            const SizedBox(width: 6),
                            DesktopBadge(
                              formatBotGroupMemberRole(
                                isLead: m.isLead,
                                canWriteFiles: m.canWriteFiles,
                              ),
                            ),
                          ],
                        ),
                        subtitle: Text(
                          [
                            if (m.model?.isNotEmpty ?? false) m.model!,
                            act?.label ?? '空闲',
                          ].join(' · '),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: DesktopType.caption.copyWith(fontSize: 11),
                        ),
                        onTap: () {
                          Navigator.of(dialogContext).pop();
                          if (act != null) {
                            onSelectLiveBot(m.botId);
                          } else {
                            onMentionMember(m);
                          }
                        },
                      );
                    },
                  ),
                ),
                Divider(height: 1, color: tokens.drawerHairline),
                Padding(
                  padding: const EdgeInsets.all(8),
                  child: DesktopButton(
                    kind: DesktopButtonKind.ghost,
                    onPressed: () {
                      Navigator.of(dialogContext).pop();
                      onManageMembers();
                    },
                    child: const Text('管理成员与群设置'),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _WorkspaceBranchChip extends StatelessWidget {
  const _WorkspaceBranchChip({required this.group});

  final BotGroupModel group;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final isWorktree = group.worktreeMode != 'direct';
    final wsPath = group.workspacePath?.trim() ?? '';
    final branchLabel = isWorktree ? 'worktree/${group.id}' : '直改主目录';

    return DesktopPopover(
      width: 340,
      targetAnchor: Alignment.bottomLeft,
      followerAnchor: Alignment.topLeft,
      offset: const Offset(0, 6),
      triggerBuilder: (context, toggle, open) => Tooltip(
        message: wsPath,
        child: InkWell(
          onTap: toggle,
          borderRadius: BorderRadius.circular(DesktopRadius.pill),
          child: Container(
            height: 22,
            padding: const EdgeInsets.symmetric(horizontal: 8),
            decoration: BoxDecoration(
              color: open ? tokens.surfaceL2 : tokens.surfaceWell,
              borderRadius: BorderRadius.circular(DesktopRadius.pill),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                DesktopIcon(
                  isWorktree ? DesktopGlyph.gitBranch : DesktopGlyph.folder,
                  size: 11,
                  color: isWorktree
                      ? tokens.semantic(DesktopTone.success).foreground
                      : tokens.textMuted,
                ),
                const SizedBox(width: 4),
                ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 120),
                  child: Text(
                    branchLabel,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopType.code.copyWith(
                      fontSize: 10.5,
                      color: tokens.textSecondary,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
      contentBuilder: (popoverCtx, close) => Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                DesktopIcon(
                  isWorktree ? DesktopGlyph.gitBranch : DesktopGlyph.folder,
                  size: 13,
                  color: tokens.textSecondary,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    isWorktree ? '隔离工作树' : '主工作目录',
                    style: DesktopType.caption.copyWith(
                      fontWeight: FontWeight.w600,
                      color: tokens.textPrimary,
                    ),
                  ),
                ),
                DesktopButton(
                  height: 24,
                  kind: DesktopButtonKind.ghost,
                  onPressed: () {
                    Clipboard.setData(ClipboardData(text: wsPath));
                    close();
                  },
                  child: const Text('复制路径'),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: tokens.surfaceWell,
                borderRadius: BorderRadius.circular(DesktopRadius.md),
              ),
              child: SelectableText(
                wsPath,
                style: DesktopType.code.copyWith(
                  fontSize: 11.5,
                  color: tokens.textPrimary,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class GroupPulseDot extends StatefulWidget {
  const GroupPulseDot({super.key, this.tone = DesktopTone.success});
  final DesktopTone tone;
  @override
  State<GroupPulseDot> createState() => _GroupPulseDotState();
}

class _GroupPulseDotState extends State<GroupPulseDot>
    with SingleTickerProviderStateMixin {
  late final animation = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 900),
    lowerBound: .4,
    upperBound: 1,
  );
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!DesktopMotion.shouldRunAmbientLoop(context)) {
      if (animation.isAnimating) animation.stop();
      animation.value = 1;
    } else if (!animation.isAnimating) {
      animation.repeat(reverse: true);
    }
  }

  @override
  void dispose() {
    animation.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return FadeTransition(
      opacity: animation,
      child: Container(
        width: 6,
        height: 6,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: tokens.semantic(widget.tone).base,
          boxShadow: [BoxShadow(color: tokens.canvas, spreadRadius: 2)],
        ),
      ),
    );
  }
}

String groupScheduleTime(String? raw) {
  final date = DateTime.tryParse(raw ?? '')?.toLocal();
  if (date == null) return '—';
  return date.toString().substring(5, 16);
}

class _ScheduleStrip extends StatelessWidget {
  const _ScheduleStrip({required this.summary, required this.onTap});
  final BotGroupScheduleSummaryModel summary;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
      decoration: BoxDecoration(
        color: tokens.muted.withValues(alpha: .25),
        border: Border(
          bottom: BorderSide(color: tokens.border.withValues(alpha: .5)),
        ),
      ),
      child: Row(
        children: [
          Expanded(
            child: Wrap(
              spacing: 8,
              runSpacing: 4,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                if (summary.runningCount > 0)
                  DesktopBadge(
                    '定时运行中 (${summary.runningCount})',
                    tone: DesktopTone.success,
                    leading: const GroupPulseDot(),
                  ),
                if (summary.activeCount > 0)
                  DesktopButton(
                    height: 24,
                    onPressed: onTap,
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const DesktopIcon(DesktopGlyph.calendarClock, size: 14),
                        const SizedBox(width: 4),
                        Flexible(
                          child: Text(
                            '调度中 ${summary.activeCount} 项${summary.nextRunAt == null ? '' : ' · 下次 ${groupScheduleTime(summary.nextRunAt)}'}',
                            style: DesktopType.caption,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          ),
          DesktopButton(
            height: 24,
            onPressed: onTap,
            child: const Text('管理调度', style: DesktopType.caption),
          ),
        ],
      ),
    );
  }
}
