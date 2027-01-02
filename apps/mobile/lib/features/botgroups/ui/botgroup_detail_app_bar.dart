part of 'botgroup_detail_sheets.dart';

/// BOT 群详情页悬浮顶栏：沿用半透明渐变遮罩 + 三段式胶囊结构，次级动作统一收拢到底部面板。
class BotGroupDetailAppBar extends StatelessWidget
    implements PreferredSizeWidget {
  const BotGroupDetailAppBar({
    super.key,
    this.sideButton,
    this.onBoard,
    this.onSwitch,
    required this.group,
    this.titleAccessory,
    this.onOpenSessionList,
    this.onScrollToTop,
    required this.onOpenMembers,
    this.onOpenTodos,
    this.ready = 0,
    this.interrupted = false,
    this.onOpenFiles,
    this.onOpenSchedules,
    required this.onResetContext,
    required this.onEditGroup,
    required this.onDeleteGroup,
  });

  final BotGroupModel group;
  final Widget? titleAccessory;
  final VoidCallback? onOpenSessionList;
  final VoidCallback? onScrollToTop;
  final VoidCallback onOpenMembers;
  final VoidCallback? onOpenTodos;
  final int ready;
  final bool interrupted;
  final VoidCallback? onOpenFiles;
  final VoidCallback? onOpenSchedules;
  final VoidCallback onResetContext;
  final VoidCallback onEditGroup;
  final VoidCallback onDeleteGroup;

  final Widget? sideButton;
  final VoidCallback? onBoard, onSwitch;
  @override
  Size get preferredSize =>
      const Size.fromHeight(AppFloatingStyle.toolbarHeight);

  @override
  Widget build(BuildContext context) {
    final tokens = context.appThemeTokens;
    final workspaceTail = group.workspacePath?.trim().isNotEmpty == true
        ? group.workspacePath!
              .trim()
              .split('/')
              .where((s) => s.isNotEmpty)
              .lastOrNull
        : null;
    final subParts = <String>[
      '${group.members.length} ${context.tr('成员')}',
      if (workspaceTail != null && workspaceTail.isNotEmpty) workspaceTail,
    ];
    final canPop = Navigator.canPop(context);
    final Widget? leadingControl = onOpenSessionList != null
        ? IconButton(
            key: const ValueKey('botgroup-open-drawer-button'),
            tooltip: sessionMenuLabel(context),
            onPressed: onOpenSessionList,
            icon: const SessionMenuIcon(),
          )
        : (canPop ? const BackButton() : null);

    return AppBar(
      automaticallyImplyLeading: false,
      backgroundColor: Colors.transparent,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      toolbarHeight: AppFloatingStyle.toolbarHeight,
      systemOverlayStyle: AppSystemUi.overlayStyleFor(tokens),
      leadingWidth: leadingControl == null
          ? 0
          : AppFloatingStyle.navigationInset +
                AppFloatingStyle.controlHeight +
                AppFloatingStyle.groupGap,
      titleSpacing: leadingControl == null
          ? AppFloatingStyle.navigationInset
          : 0,
      flexibleSpace: const SizedBox.expand(
        child: AppFloatingEdgeFade(key: ValueKey('botgroup-app-bar-fade')),
      ),
      leading: leadingControl == null
          ? null
          : Padding(
              padding: const EdgeInsets.only(
                left: AppFloatingStyle.navigationInset,
              ),
              child: Align(
                alignment: Alignment.centerLeft,
                child: AppFloatingSurface(
                  key: const ValueKey('botgroup-floating-menu-surface'),
                  circular: true,
                  child: SizedBox.square(
                    dimension: AppFloatingStyle.controlHeight,
                    child: Center(child: leadingControl),
                  ),
                ),
              ),
            ),
      title: Align(
        alignment: Alignment.centerLeft,
        child: AppFloatingSurface(
          key: const ValueKey('botgroup-floating-title-surface'),
          child: InkWell(
            key: const ValueKey('botgroup-app-bar-scroll-target'),
            borderRadius: BorderRadius.circular(999),
            onTap: onSwitch ?? onScrollToTop ?? onOpenMembers,
            onDoubleTap: onSwitch == null ? null : onScrollToTop,
            child: ConstrainedBox(
              constraints: const BoxConstraints(
                minHeight: AppFloatingStyle.controlHeight,
              ),
              child: Padding(
                padding: EdgeInsets.fromLTRB(
                  14,
                  5,
                  onSwitch == null ? 14 : 10,
                  5,
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  mainAxisAlignment: MainAxisAlignment.center,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Flexible(
                          child: Text(
                            group.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: Theme.of(context).textTheme.titleSmall
                                ?.copyWith(
                                  fontWeight: FontWeight.w600,
                                  height: 1.15,
                                ),
                          ),
                        ),
                        if (onSwitch != null) ...[
                          const SizedBox(width: 2),
                          Icon(
                            Icons.keyboard_arrow_down_rounded,
                            size: 17,
                            color: tokens.textSecondary,
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 1),
                    Text(
                      subParts.join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.labelSmall?.copyWith(
                        color: tokens.textMuted,
                        height: 1.15,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
      actions: [
        Padding(
          padding: const EdgeInsets.only(
            left: AppFloatingStyle.groupGap,
            right: AppFloatingStyle.navigationInset,
          ),
          child: Center(
            child: AppFloatingSurface(
              key: const ValueKey('botgroup-floating-actions-surface'),
              child: SizedBox(
                height: AppFloatingStyle.controlHeight,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (sideButton == null) ...[?titleAccessory],
                    sideButton ??
                        IconButton(
                          key: const ValueKey('botgroup-members-button'),
                          tooltip: context.tr('群成员'),
                          onPressed: onOpenMembers,
                          icon: const Icon(Icons.groups_outlined),
                        ),
                    IconButton(
                      key: const ValueKey('botgroup-more-button'),
                      tooltip: context.tr('更多操作'),
                      onPressed: () => unawaited(
                        showBotGroupActionsSheet(
                          context,
                          group: group,
                          onBoard: onBoard,
                          connection: sideButton == null
                              ? null
                              : titleAccessory,
                          onOpenTodos: onOpenTodos,
                          ready: ready,
                          onOpenFiles: onOpenFiles,
                          onOpenSchedules: onOpenSchedules,
                          onOpenMembers: onOpenMembers,
                          onResetContext: onResetContext,
                          onEditGroup: onEditGroup,
                          onDeleteGroup: onDeleteGroup,
                        ),
                      ),
                      icon: Stack(
                        clipBehavior: Clip.none,
                        children: [
                          const Icon(Icons.more_vert_rounded),
                          if (interrupted ||
                              (group.scheduleSummary?.runningCount ?? 0) > 0)
                            Positioned(
                              right: -1,
                              top: -1,
                              child: Container(
                                key: const ValueKey(
                                  'botgroup-more-running-dot',
                                ),
                                width: 6,
                                height: 6,
                                decoration: BoxDecoration(
                                  color: interrupted
                                      ? tokens.warning
                                      : tokens.primary,
                                  shape: BoxShape.circle,
                                ),
                              ),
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
      ],
    );
  }
}
