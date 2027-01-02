part of 'board_view.dart';

String elapsed(String date) {
  final at = DateTime.tryParse(date);
  if (at == null) return '';
  final d = DateTime.now().difference(at);
  return d.inDays > 0
      ? AppText.current('{n}天前').replaceFirst('{n}', d.inDays.toString())
      : d.inHours > 0
      ? AppText.current('{n}小时前').replaceFirst('{n}', d.inHours.toString())
      : d.inMinutes > 0
      ? AppText.current('{n}分钟前').replaceFirst('{n}', d.inMinutes.toString())
      : AppText.current('刚刚');
}

(Color, Color) _tone(AppThemeTokens t, String status) => switch (status) {
  'attention' => (t.warningSoft, t.warningText),
  'running' => (t.primarySoft, t.primary),
  'done' => (t.successSoft, t.success),
  _ => (t.surfaceSoft, t.textMuted),
};
Widget _status(BuildContext c, BoardTask task) {
  final (bg, fg) = _tone(c.appThemeTokens, task.status);
  return tag(bg, fg, c.tr(columns[task.status]!));
}

Widget _face(BuildContext ctx, Data value, double size) {
  final avatar = value['avatar'];
  return botFace(
    ctx,
    label(value['botId']),
    size,
    direct: avatar is Data ? TaskBotAvatarConfig.fromJson(avatar) : null,
  );
}

Widget _owner(
  BuildContext ctx,
  BoardTask task, {
  bool group = false,
  VoidCallback? jump,
}) {
  final t = ctx.appThemeTokens, raw = task.data['owner'], steps = task.steps;
  return Row(
    spacing: 6,
    children: [
      if (raw is Data) _face(ctx, raw, 20),
      Expanded(
        child: Text(
          [
            if (raw is Data) label(raw['name']),
            if (group) label(task.data['groupName']),
          ].join(' · '),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(fontSize: 12.5, color: t.textSecondary),
        ),
      ),
      if (steps.isNotEmpty)
        tag(
          t.surfaceSoft,
          t.textSecondary,
          "${steps.where((s) => s['state'] == 'done').length}/${steps.length}",
        ),
      if (jump != null)
        roundKey(
          ctx.tr('跳至最新进度'),
          Icons.north_east_rounded,
          t.surfaceSoft,
          t.textSecondary,
          jump,
        ),
    ],
  );
}

class _TaskCard extends StatelessWidget {
  const _TaskCard(this.task, this.single, this.open, this.jump);
  final BoardTask task;
  final bool single;
  final VoidCallback? open;
  final VoidCallback jump;
  @override
  Widget build(BuildContext context) {
    final t = context.appThemeTokens,
        d = task.data,
        summary = label(d['summary']);
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: AppSurfaceBox(
        onTap: open == null
            ? null
            : () {
                AppHaptics.tick();
                open!();
              },
        padding: const EdgeInsets.fromLTRB(14, 13, 14, 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              spacing: 6,
              children: [
                _status(context, task),
                Expanded(
                  child: Text(
                    context.tr("#${task.root} ${single ? '' : label(d['groupName'])}"),
                    style: TextStyle(
                      fontSize: 11.5,
                      color: t.textMuted,
                      fontFeatures: figures,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                Text(
                  elapsed(label(d['updatedAt'])),
                  style: TextStyle(
                    fontFeatures: figures,
                    color: t.textMuted,
                    fontSize: 11.5,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              task.title,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 15,
                height: 1.38,
                fontWeight: FontWeight.w600,
                color: t.textPrimary,
              ),
            ),
            if (summary.isNotEmpty || task.reason.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  [
                    if (task.reason.isNotEmpty) context.tr(task.reason),
                    if (summary.isNotEmpty) summary,
                  ].join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 13,
                    height: 1.4,
                    color: t.textSecondary,
                  ),
                ),
              ),
            const SizedBox(height: 10),
            _owner(context, task, jump: jump),
          ],
        ),
      ),
    );
  }
}

class _Step extends StatelessWidget {
  const _Step(this.step, this.first, this.last, this.tap);
  final Data step;
  final bool first, last;
  final VoidCallback? tap;
  @override
  Widget build(BuildContext context) {
    final t = context.appThemeTokens,
        ms = seq(step['durationMs']),
        file = label(step['artifact']);
    const states = {
      'queued': '排队中',
      'running': '进行中',
      'waiting': '等待中',
      'done': '完成',
      'error': '异常',
      'unclaimed': '无人认领',
    };
    final color = switch (step['state']) {
      'running' => t.primary,
      'done' => t.success,
      'error' => t.danger,
      'waiting' => t.warning,
      _ => t.border,
    };
    Widget line() =>
        Container(width: 1.5, color: t.border.withValues(alpha: .65));
    return softBox(
      t.surface,
      IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(
              width: 20,
              child: Column(
                children: [
                  SizedBox(
                    height: 8,
                    child: first ? null : Center(child: line()),
                  ),
                  dot(color, 8),
                  if (!last) Expanded(child: line()),
                ],
              ),
            ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.only(left: 10, bottom: 14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 5,
                  children: [
                    Row(
                      spacing: 8,
                      children: [
                        _face(context, step, 22),
                        Expanded(
                          child: Text(
                            [
                              label(step['name']),
                              label(step['roleLabel']),
                              context.tr(states[step['state']] ?? '等待中'),
                            ].where((s) => s.isNotEmpty).join(' · '),
                            style: const TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        Text(
                          ms > 0
                              ? '${(ms / 1000).toStringAsFixed(1)}s'
                              : elapsed(label(step['at'])),
                          style: TextStyle(
                            fontFeatures: figures,
                            fontSize: 11.5,
                            color: t.textMuted,
                          ),
                        ),
                      ],
                    ),
                    Text(
                      label(step['summary']),
                      style: TextStyle(
                        fontSize: 13.5,
                        height: 1.45,
                        color: t.textSecondary,
                      ),
                    ),
                    if (file.isNotEmpty)
                      softBox(
                        t.surfaceSoft,
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          spacing: 5,
                          children: [
                            Icon(
                              Icons.description_outlined,
                              size: 13,
                              color: t.textMuted,
                            ),
                            Flexible(
                              child: Text(
                                file,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(fontSize: 12),
                              ),
                            ),
                          ],
                        ),
                        radius: 8,
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
      tap: tap,
      radius: 12,
    );
  }
}
