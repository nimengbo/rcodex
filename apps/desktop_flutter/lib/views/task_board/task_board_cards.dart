part of 'task_board_view.dart';

const _columns = [BoardStatus.attention, BoardStatus.running, BoardStatus.done];
DesktopTone _tone(BoardStatus status) => switch (status) {
  BoardStatus.running => DesktopTone.info,
  BoardStatus.attention => DesktopTone.warning,
  BoardStatus.done => DesktopTone.success,
  _ => DesktopTone.neutral,
};

extension _BoardCards on _BoardState {
  Widget avatar(BoardPerson person) => DesktopBotAvatar(
    seed: person.botId,
    avatar: toDesktopAvatarConfig(person.avatar, widget.data.endpoint),
    imageHeaders: buildGatewayImageHeaders(widget.data.endpoint),
    size: DesktopAvatarSize.xs,
    preferStatic: true,
  );
  Widget cards(double width) {
    if (tasks.every((task) => task.status == BoardStatus.ignored)) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const DesktopIcon(DesktopGlyph.listChecks, size: 28),
            Text(range == TaskBoardRange.today ? '今日暂无协作任务' : '暂无协作任务'),
            if (range == TaskBoardRange.today)
              button('查看近 7 天', () => filter(group, TaskBoardRange.week)),
          ],
        ),
      );
    }
    if (width < 768) {
      return Column(
        children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (final status in _columns)
                  button(
                    '${status.label} ${tasks.where((task) => task.status == status).length}',
                    () => update(() => mobile = status),
                    active: mobile == status,
                  ),
              ],
            ),
          ),
          Expanded(child: SingleChildScrollView(child: column(mobile))),
        ],
      );
    }
    return SingleChildScrollView(
      padding: const EdgeInsets.all(16),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        spacing: 12,
        children: [
          for (final status in _columns) Expanded(child: column(status)),
        ],
      ),
    );
  }

  Widget column(BoardStatus status) {
    final items = tasks.where((task) => task.status == status).toList();
    return DesktopSurface(
      elevation: DesktopElevation.well,
      radius: DesktopRadius.xl,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.all(12),
            child: Row(
              spacing: 8,
              children: [
                DecoratedBox(
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: tokens.semantic(_tone(status)).base,
                  ),
                  child: const SizedBox.square(dimension: 6),
                ),
                Expanded(child: Text(status.label, style: DesktopType.ui)),
                status == BoardStatus.attention && items.isNotEmpty
                    ? DesktopBadge('${items.length}', tone: DesktopTone.warning)
                    : DesktopMetaText('${items.length}'),
              ],
            ),
          ),
          items.isEmpty
              ? Padding(
                  padding: const EdgeInsets.symmetric(vertical: 24),
                  child: Center(
                    child: Text(
                      '暂无任务',
                      style: DesktopType.caption.copyWith(
                        color: tokens.textMuted,
                      ),
                    ),
                  ),
                )
              : ListView.builder(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  key: PageStorageKey((group, range, status)),
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  itemCount: items.length,
                  itemBuilder: (_, index) => card(items[index]),
                ),
        ],
      ),
    );
  }

  Widget card(BoardTask task) {
    final attention = task.status == BoardStatus.attention;
    final owner = formatShortBotLabel(task.owner.name);
    final date = getTaskLastExecutedAt(task);
    final isSelected = selected == task;
    return Padding(
      key: ValueKey((task.groupId, task.id)),
      padding: const EdgeInsets.only(bottom: 8),
      child: landing(
        task,
        DesktopSurface(
          elevation: isSelected ? DesktopElevation.l3 : DesktopElevation.l2,
          radius: DesktopRadius.lg,
          borderColor: isSelected
              ? tokens.brandDot.withValues(alpha: 0.45)
              : null,
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            borderRadius: BorderRadius.circular(DesktopRadius.lg),
            onTapUp: (event) => select(task, event.globalPosition),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 8,
                children: [
                  Text(
                    task.title,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopType.ui,
                  ),
                  if (group == null ||
                      attention ||
                      task.mergeId.isNotEmpty ||
                      task.canResume)
                    Wrap(
                      spacing: 6,
                      runSpacing: 4,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        if (group == null)
                          ConstrainedBox(
                            constraints: const BoxConstraints(maxWidth: 140),
                            child: DesktopBadge(task.groupName),
                          ),
                        if (attention)
                          DesktopBadge(
                            attentionLabel(task.reason),
                            tone: task.reason == 'error_interrupted'
                                ? DesktopTone.danger
                                : DesktopTone.warning,
                          ),
                        if (task.mergeId.isNotEmpty)
                          const DesktopBadge(
                            '已合并',
                            leading: DesktopIcon(
                              DesktopGlyph.gitBranch,
                              size: 12,
                            ),
                          ),
                        if (task.canResume) resumeButton(task),
                      ],
                    ),
                  Row(
                    spacing: 4,
                    children: [
                      if (owner.isNotEmpty) avatar(task.owner),
                      Expanded(
                        child: Text(
                          owner.isEmpty ? (attention ? '待认领' : '处理中') : owner,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: DesktopType.caption,
                        ),
                      ),
                      Tooltip(
                        message: date?.toLocal().toString() ?? '',
                        child: DesktopMetaText(relativeTime(date)),
                      ),
                      if (task.status != BoardStatus.done)
                        icon(
                          DesktopGlyph.check,
                          '标为完成',
                          _resuming.contains(task.id)
                              ? null
                              : () => mutate(task, TaskAction.markDone),
                        ),
                      icon(DesktopGlyph.open, '跳至原消息', () => jump(task)),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
