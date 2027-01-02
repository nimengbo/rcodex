part of 'task_board_view.dart';

// 同 Console：单列扇出、并行收束，多对多按行连接，不生成笛卡尔积。
class _FlowConnector extends CustomPainter {
  const _FlowConnector(this.from, this.to, this.color, this.dashed);
  final int from, to;
  final Color color;
  final bool dashed;

  @override
  void paint(Canvas canvas, Size size) {
    final pen = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.25
      ..color = color;
    final width = size.width;
    for (var index = 0; index < (to == 1 ? from : to); index++) {
      double center(int count) =>
          size.height / 2 + (math.min(index, count - 1) - (count - 1) / 2) * 64;
      final start = center(from), finish = center(to);
      final path = Path()
        ..moveTo(0, start)
        ..cubicTo(width * .45, start, width * .55, finish, width, finish);
      if (!dashed) {
        canvas.drawPath(path, pen);
        continue;
      }
      for (final metric in path.computeMetrics()) {
        for (double offset = 0; offset < metric.length; offset += 7) {
          canvas.drawPath(metric.extractPath(offset, offset + 4), pen);
        }
      }
    }
  }

  @override
  bool shouldRepaint(_FlowConnector old) =>
      old.from != from ||
      old.to != to ||
      old.color != color ||
      old.dashed != dashed;
}

extension _BoardFlow on _BoardState {
  Widget flowBody() {
    final visible = visibleLanes(lanes, focus: focus, showAll: allLanes);
    final reduce =
        shouldShedFlowGpuLoad(visible) ||
        MediaQuery.disableAnimationsOf(context) ||
        !TickerMode.valuesOf(context).enabled;
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 10, 14, 2),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.start,
            children: [
              Text('需求流向', style: DesktopType.ui),
              const Spacer(),
              for (final item in [
                (DesktopTone.success, '已交棒'),
                (DesktopTone.info, '进行中'),
                (DesktopTone.warning, '待拍板'),
                (DesktopTone.neutral, '合并分支'),
              ])
                Padding(
                  padding: const EdgeInsets.only(left: 10),
                  child: Row(
                    spacing: 4,
                    children: [
                      DecoratedBox(
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: tokens.semantic(item.$1).base,
                        ),
                        child: const SizedBox.square(dimension: 6),
                      ),
                      Text(item.$2, style: DesktopType.caption),
                    ],
                  ),
                ),
            ],
          ),
        ),
        if (snapshot!.members.isNotEmpty)
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.all(8),
            child: Row(
              spacing: 6,
              children: [
                for (final member in snapshot!.members)
                  DesktopButton(
                    selected: focus == member.botId,
                    onPressed: () => update(
                      () => focus = focus == member.botId ? null : member.botId,
                    ),
                    child: Row(
                      spacing: 4,
                      children: [
                        avatar(member),
                        Text(formatShortBotLabel(member.name)),
                        DesktopBadge(
                          '${member.laneCount}',
                          tone: member.busy
                              ? DesktopTone.info
                              : DesktopTone.neutral,
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        if (lanes.isEmpty)
          const Expanded(child: Center(child: Text('暂无协作任务')))
        else
          Expanded(
            child: ListView.builder(
              itemCount: visible.length,
              itemBuilder: (_, index) {
                final lane = visible[index];
                final merge = lane.merge;
                final terminal = lane.urgent;
                final failed =
                    terminal.status == BoardStatus.attention &&
                    terminal.reason == 'error_interrupted';
                return Opacity(
                  opacity: focus == null || lane.participants.contains(focus)
                      ? 1
                      : .42,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 5,
                    ),
                    child: landing(
                      terminal,
                      DesktopSurface(
                        elevation: DesktopElevation.l2,
                        padding: const EdgeInsets.all(10),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          spacing: 8,
                          children: [
                            Row(
                              spacing: 8,
                              children: [
                                DecoratedBox(
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    color: tokens
                                        .semantic(_tone(lane.urgent.status))
                                        .base,
                                  ),
                                  child: const SizedBox.square(dimension: 6),
                                ),
                                Expanded(
                                  child: Text(
                                    lane.primary.groupName,
                                    style: DesktopType.caption,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                                Text(
                                  relativeTime(
                                    lane.time > 0
                                        ? DateTime.fromMillisecondsSinceEpoch(
                                            lane.time,
                                          )
                                        : null,
                                  ),
                                  style: DesktopType.caption.copyWith(
                                    color: tokens.textMuted,
                                  ),
                                ),
                              ],
                            ),
                            SingleChildScrollView(
                              scrollDirection: Axis.horizontal,
                              child: Row(
                                children: [
                                  Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    spacing: 8,
                                    children: [
                                      for (final task in lane.tasks)
                                        Row(
                                          children: [
                                            SizedBox(
                                              width: 180,
                                              child: InkWell(
                                                onTapUp: (event) => select(
                                                  task,
                                                  event.globalPosition,
                                                ),
                                                child: Padding(
                                                  padding: const EdgeInsets.all(
                                                    8,
                                                  ),
                                                  child: Text(
                                                    task.title,
                                                    maxLines: 2,
                                                    overflow:
                                                        TextOverflow.ellipsis,
                                                    style: DesktopType.ui,
                                                  ),
                                                ),
                                              ),
                                            ),
                                            track(
                                              task,
                                              lane.before(task),
                                              reduce,
                                              'before',
                                              end: merge == null
                                                  ? terminal
                                                  : null,
                                            ),
                                          ],
                                        ),
                                    ],
                                  ),
                                  if (merge != null) ...[
                                    const DesktopIcon(DesktopGlyph.arrowRight),
                                    InkWell(
                                      onTapUp: (event) => select(
                                        lane.primary,
                                        event.globalPosition,
                                      ),
                                      child: DesktopBadge(
                                        merge.label.isEmpty
                                            ? '合并推进'
                                            : merge.label,
                                        leading: const DesktopIcon(
                                          DesktopGlyph.gitBranch,
                                          size: 12,
                                        ),
                                      ),
                                    ),
                                    track(
                                      lane.primary,
                                      lane.shared,
                                      reduce,
                                      'after',
                                      end: terminal,
                                    ),
                                  ],
                                  if (terminal.canResume)
                                    resumeButton(terminal, compact: true),
                                  DesktopBadge(
                                    terminal.status == BoardStatus.attention
                                        ? attentionLabel(terminal.reason)
                                        : terminal.status.label,
                                    tone: failed
                                        ? DesktopTone.danger
                                        : _tone(terminal.status),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        if (lanes.length > visible.length || allLanes)
          button(
            allLanes ? '收起较早需求' : '展开较早需求 ${lanes.length - visible.length}',
            () => update(() => allLanes = !allLanes),
          ),
      ],
    );
  }

  Widget track(
    BoardTask task,
    Iterable<BoardStep> steps,
    bool reduce,
    String phase, {
    BoardTask? end,
  }) {
    final key = '${task.groupId}:${task.id}:$phase';
    final columns = packBoardTaskSteps(steps, expanded: expanded.contains(key));
    Widget connector(int index) {
      final previous = index == 0 ? null : columns[index - 1];
      final next = index == columns.length ? null : columns[index];
      final state = next == null
          ? (end?.status == BoardStatus.attention
                ? (end?.reason == 'error_interrupted' ? 'error' : 'waiting')
                : end?.status.name)
          : next.collapsed
          ? 'done'
          : next.steps.first.state;
      final color = switch (state) {
        'error' => tokens.semantic(DesktopTone.danger).base,
        'waiting' || 'unclaimed' => tokens.semantic(DesktopTone.warning).base,
        'running' => tokens.semantic(DesktopTone.info).base,
        _ => tokens.borderStrong,
      };
      int count(StepColumn? column) =>
          column == null || column.collapsed ? 1 : column.visible.length;
      return CustomPaint(
        size: const Size(30, 1),
        painter: _FlowConnector(
          count(previous),
          count(next),
          color,
          state == 'error' || state == 'waiting' || state == 'unclaimed',
        ),
      );
    }

    return Row(
      children: [
        for (final (index, column) in columns.indexed) ...[
          connector(index),
          if (column.collapsed)
            button(
              '+${column.steps.length} 步',
              () => update(() => expanded.add(key)),
            )
          else
            Column(
              spacing: 4,
              children: [
                for (final step in column.visible) stepNode(task, step, reduce),
                if (column.overflow.isNotEmpty)
                  PopupMenuButton<BoardStep>(
                    onSelected: (item) => select(
                      task,
                      (surface.currentContext!.findRenderObject()! as RenderBox)
                          .localToGlobal(const Offset(32, 100)),
                      item,
                    ),
                    itemBuilder: (_) => [
                      for (final step in column.overflow)
                        PopupMenuItem(
                          value: step,
                          child: Text(
                            '${step.name} · ${step.summary}',
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                    ],
                    child: DesktopBadge('+${column.overflow.length} 并行'),
                  ),
              ],
            ),
        ],
        connector(columns.length),
        if (expanded.contains(key))
          button('收起', () => update(() => expanded.remove(key))),
      ],
    );
  }

  Widget stepNode(BoardTask task, BoardStep item, bool reduce) {
    final (label, tone) = switch (item.state) {
      'running' => ('进行中', DesktopTone.info),
      'done' => ('已完成', DesktopTone.success),
      'waiting' => ('等待中', DesktopTone.warning),
      'error' => ('已中断', DesktopTone.danger),
      'unclaimed' => ('待认领', DesktopTone.warning),
      _ => ('排队中', DesktopTone.neutral),
    };
    final colors = tokens.semantic(tone);
    return InkWell(
      onTapUp: (event) => select(task, event.globalPosition, item),
      child: SizedBox(
        width: 124,
        child: DesktopSurface(
          elevation: DesktopElevation.l2,
          padding: const EdgeInsets.all(8),
          radius: DesktopRadius.md,
          color: focus == item.botId
              ? tokens.sidebarActive
              : item.state == 'running'
              ? colors.soft
              : null,
          child: Row(
            mainAxisSize: MainAxisSize.min,
            spacing: 5,
            children: [
              if (item.botId.isNotEmpty) avatar(item),
              Flexible(
                child: Text(
                  formatShortBotLabel(
                    item.name.isEmpty ? item.role : item.name,
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: DesktopType.caption,
                ),
              ),
              DesktopIcon(
                switch (item.state) {
                  'running' => DesktopGlyph.activity,
                  'done' => DesktopGlyph.checkCircle2,
                  'error' => DesktopGlyph.alertCircle,
                  _ => DesktopGlyph.clock,
                },
                size: 12,
                color: colors.foreground,
              ),
              if (!reduce && widget.foreground && item.state == 'running')
                const DesktopSpinner(size: 11),
            ],
          ),
        ),
      ),
    );
  }
}
