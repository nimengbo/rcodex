part of 'task_board_view.dart';

extension _BoardPopover on _BoardState {
  Widget details(BoxConstraints bounds) {
    final width = math.min(376.0, bounds.maxWidth - 16);
    final height = math.min(500.0, bounds.maxHeight - 16);
    final task = selected;
    final item = step;
    final failure = _resumeError;
    final unavailable =
        task != null && (failure?.missing == true || !tasks.contains(task));
    return Positioned(
      left: anchor.dx.clamp(8, bounds.maxWidth - width - 8),
      top: anchor.dy.clamp(8, bounds.maxHeight - height - 8),
      width: width,
      child: TapRegion(
        onTapOutside: (_) => update(closeDetails),
        child: DesktopSurface(
          elevation: DesktopElevation.l4,
          radius: DesktopRadius.xl,
          clipBehavior: Clip.antiAlias,
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: height),
            child: ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.all(14),
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        ignored
                            ? '已忽略'
                            : unavailable
                            ? task.title
                            : item != null
                            ? '步骤详情'
                            : task?.groupName ?? '',
                        style: DesktopType.ui,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    if (task != null && item == null && !unavailable)
                      DesktopBadge(
                        task.status == BoardStatus.attention
                            ? attentionLabel(task.reason)
                            : task.status.label,
                        tone: _tone(task.status),
                      ),
                    icon(
                      DesktopGlyph.close,
                      '关闭详情',
                      () => update(closeDetails),
                    ),
                  ],
                ),
                if (ignored)
                  for (final row in tasks.where(
                    (row) => row.status == BoardStatus.ignored,
                  ))
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            row.title,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        icon(DesktopGlyph.open, '跳至原消息', () => jump(row)),
                        button('恢复', () => mutate(row, TaskAction.restore)),
                      ],
                    ),
                if (task != null) ...[
                  if (unavailable)
                    if (failure != null)
                      resumeAlert(failure.message)
                    else
                      const Text('正在确认任务状态…')
                  else if (item != null) ...[
                    Row(
                      spacing: 6,
                      children: [
                        avatar(item),
                        Expanded(
                          child: Text(
                            '${item.name} · ${item.role}',
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        Text(durationLabel(item.durationMs)),
                      ],
                    ),
                    SelectableText(item.summary),
                    if (item.artifact.isNotEmpty) SelectableText(item.artifact),
                    button(
                      item.seq > 0 ? '跳至该步发言' : '跳至原消息',
                      () => jump(task, item),
                    ),
                  ] else
                    ...taskDetails(task),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget resumeAlert(String message, {BoardTask? task}) {
    final danger = tokens.semantic(DesktopTone.danger);
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: danger.soft,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Wrap(
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Text(
            message,
            style: DesktopType.caption.copyWith(color: danger.foreground),
          ),
          if (task != null) button('打开会话 ↗', () => _openConversation(task)),
        ],
      ),
    );
  }

  List<Widget> taskDetails(BoardTask task) {
    final merge = snapshot!.merges
        .where((row) => row.groupId == task.groupId && row.id == task.mergeId)
        .firstOrNull;
    final targets = mergeTargets(task, tasks);
    final busy = _resuming.contains(task.id);
    final failure = _resumeError;
    final height = MediaQuery.sizeOf(context).width < 400 ? 28.0 : 32.0;
    return [
      SelectableText(
        task.fullTitle.isEmpty ? task.title : task.fullTitle,
        style: DesktopType.title,
      ),
      if (task.source.isNotEmpty)
        Text('来自 ${task.source}', style: DesktopType.caption),
      if (task.summary.isNotEmpty) SelectableText(task.summary),
      if (task.artifact.isNotEmpty) SelectableText(task.artifact),
      const SizedBox(height: 8),
      if (failure != null) resumeAlert(failure.message, task: task),
      if (task.canResume) ...[
        Wrap(
          spacing: 8,
          runSpacing: 6,
          children: [
            resumeButton(task, detail: true),
            if (failure == null)
              DesktopButton(
                height: height,
                kind: DesktopButtonKind.secondary,
                onPressed: () => _openConversation(task),
                child: const Text('查看会话 ↗'),
              ),
          ],
        ),
        const SizedBox(height: 6),
      ],
      Wrap(
        spacing: 4,
        runSpacing: 4,
        children: [
          if (task.status != BoardStatus.done)
            button(
              task.canResume ? '仅标看板完成' : '标为完成',
              busy ? null : () => mutate(task, TaskAction.markDone),
            )
          else
            button('重新打开', () => mutate(task, TaskAction.reopen)),
          button('忽略', busy ? null : () => mutate(task, TaskAction.ignore)),
          if (targets.isNotEmpty)
            button(
              '合并',
              busy ? null : () => update(() => picking = !picking),
              active: picking,
            ),
          if (!task.canResume && failure == null)
            button('跳至原消息', () => jump(task)),
        ],
      ),
      if (picking) ...[
        Divider(height: 16, color: tokens.drawerHairline),
        const Text('选择要并入的主线需求'),
        for (final target in targets)
          DesktopButton(
            onPressed: writing || busy || _resuming.contains(target.id)
                ? null
                : () => write(
                    () => widget.data.api.createTaskBoardMerge(
                      widget.data.endpoint,
                      primary: target,
                      secondary: task,
                    ),
                  ),
            child: Text(
              target.title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ),
      ],
      if (merge != null) ...[
        Divider(height: 16, color: tokens.drawerHairline),
        Text(merge.label.isEmpty ? '合并推进' : merge.label, style: DesktopType.ui),
        if (merge.summary.isNotEmpty) Text(merge.summary),
        for (final row in tasks.where(
          (row) => row.mergeId == merge.id && row.groupId == merge.groupId,
        ))
          Row(
            children: [
              Expanded(
                child: Text(
                  row.title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              icon(DesktopGlyph.open, '跳至原消息', () => jump(row)),
              if (row.id != merge.primary)
                button(
                  '移出分支',
                  busy || _resuming.contains(row.id)
                      ? null
                      : () => write(
                          () => widget.data.api.deleteTaskBoardMerge(
                            widget.data.endpoint,
                            merge,
                            taskId: row.id,
                          ),
                        ),
                )
              else
                const DesktopBadge('主线'),
            ],
          ),
        button(
          '解除合并',
          busy
              ? null
              : () => write(
                  () => widget.data.api.deleteTaskBoardMerge(
                    widget.data.endpoint,
                    merge,
                  ),
                ),
        ),
      ],
      if (task.steps.isNotEmpty) ...[
        Divider(height: 16, color: tokens.drawerHairline),
        const Text('需求过程链', style: DesktopType.ui),
        const SizedBox(height: 4),
        for (final node in task.steps)
          InkWell(
            borderRadius: BorderRadius.circular(DesktopRadius.md),
            onTap: () => update(() => step = node),
            child: Container(
              margin: const EdgeInsets.only(bottom: 4),
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
              decoration: BoxDecoration(
                color: tokens.surfaceWell,
                borderRadius: BorderRadius.circular(DesktopRadius.md),
              ),
              child: Row(
                spacing: 6,
                children: [
                  avatar(node),
                  Expanded(
                    child: Text(
                      '${node.name} · ${node.summary}',
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  const DesktopIcon(DesktopGlyph.chevronRight, size: 13),
                ],
              ),
            ),
          ),
      ],
    ];
  }
}
