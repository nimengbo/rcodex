part of 'needs_sheet.dart';

class _Card extends StatefulWidget {
  const _Card({
    super.key,
    required this.item,
    required this.state,
    required this.expanded,
    required this.expand,
  });
  final Need item;
  final NeedsInput state;
  final bool expanded;
  final VoidCallback expand;
  @override
  State<_Card> createState() => _CardState();
}

class _CardState extends State<_Card> {
  int index = -1;
  bool full = false;
  @override
  void didUpdateWidget(_Card oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.expanded ||
        "${oldWidget.item['inlinePayload']}" !=
            "${widget.item['inlinePayload']}") {
      index = -1;
    }
  }

  @override
  Widget build(BuildContext context) {
    final n = widget.item, s = widget.state, t = context.appThemeTokens;
    final kind = n['kind'],
        p = n['inlinePayload'] as Need?,
        r = p?['review'] as Need?;
    final options = (p?['options'] as List?) ?? [];
    final selected = (s.reviews[n['id']]?.data['options'] as List?)
        ?.cast<Need>()
        .where((o) => o['optionIndex'] == index)
        .firstOrNull;
    final label = n['riskLevel'] == 'L3' ? '高危操作确认' : needKinds[kind] ?? '待处理';
    final can = s.online && !s.failed;
    final jump = kind == 'computer_use_takeover'
        ? '前往接管'
        : n['domain'] == 'botgroup'
        ? '查看群聊'
        : '查看会话';
    void go() => Navigator.pop(context, n);
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.symmetric(horizontal: 14),
      decoration: BoxDecoration(
        color: t.surface,
        borderRadius: BorderRadius.circular(18),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            onTap: widget.expand,
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          context.tr(label),
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 12,
                            color: t.textSecondary,
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          n['sourceTitle'],
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: t.textMuted, fontSize: 12),
                        ),
                      ),
                      _Age(n),
                      Icon(
                        widget.expanded ? Icons.expand_less : Icons.expand_more,
                        size: 18,
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Text(
                    n['title'],
                    maxLines: widget.expanded ? null : 1,
                    overflow: widget.expanded ? null : TextOverflow.ellipsis,
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                ],
              ),
            ),
          ),
          if (widget.expanded) ...[
            if (n['summary'] != null && n['summary'] != n['title'])
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: t.surfaceSoft,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      n['summary'],
                      maxLines: full ? null : 4,
                      overflow: full ? null : TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontFamily: 'monospace',
                        fontSize: 13,
                      ),
                    ),
                    Wrap(
                      children: [
                        TextButton(
                          onPressed: () => setState(() => full = !full),
                          child: Text(context.tr(full ? '收起' : '展开全部')),
                        ),
                        IconButton(
                          tooltip: context.tr('复制'),
                          onPressed: () => Clipboard.setData(
                            ClipboardData(text: n['summary']),
                          ),
                          icon: const Icon(Icons.copy, size: 16),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            if (s.busy == n['id'])
              Center(
                child: s.done
                    ? Text('✓ ${context.tr('已处理')}')
                    : const SizedBox.square(
                        dimension: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      ),
              )
            else if (s.canSubmit(n)) ...[
              if (kind == 'approval' && p?['allowAlways'] == true)
                Align(
                  alignment: Alignment.centerRight,
                  child: IconButton(
                    icon: const Icon(Icons.more_horiz),
                    onPressed: can
                        ? () async {
                            final ok = await showAppModalBottomSheet<bool>(
                              context: context,
                              showDragHandle: true,
                              builder: (ctx) => SafeArea(
                                child: Padding(
                                  padding: const EdgeInsets.fromLTRB(
                                    16,
                                    4,
                                    16,
                                    16,
                                  ),
                                  child: ClipRRect(
                                    borderRadius: BorderRadius.circular(16),
                                    child: SheetRow(
                                      height: 50,
                                      leading: const Icon(
                                        Icons.verified_user_outlined,
                                        size: 20,
                                      ),
                                      onTap: () => Navigator.pop(ctx, true),
                                      title: Text(ctx.tr('同类始终允许')),
                                    ),
                                  ),
                                ),
                              ),
                            );
                            if (ok != true ||
                                !context.mounted ||
                                !s.canSubmit(n)) {
                              return;
                            }
                            final confirmed = await confirmSheet(
                              context,
                              title: context.tr('确认同类始终允许？'),
                              detail: context.tr('后续本会话同类操作将自动放行，可在审批规则中撤销'),
                              confirm: context.tr('确认始终允许'),
                            );
                            if (confirmed == true &&
                                mounted &&
                                s.canSubmit(n)) {
                              await s.submit(n, -1, 'always');
                            }
                          }
                        : null,
                  ),
                ),
              if (kind == 'approval')
                Row(
                  children: [
                    Expanded(
                      flex: 58,
                      child: FilledButton(
                        onPressed: can
                            ? () => s.submit(n, -1, 'approved')
                            : null,
                        child: FittedBox(child: Text(context.tr('允许一次'))),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      flex: 42,
                      child: TextButton(
                        style: TextButton.styleFrom(
                          backgroundColor: t.dangerSoft,
                          foregroundColor: Theme.of(context).colorScheme.error,
                        ),
                        onPressed: can
                            ? () => s.submit(n, -1, 'rejected')
                            : null,
                        child: FittedBox(child: Text(context.tr('拒绝'))),
                      ),
                    ),
                  ],
                )
              else ...[
                for (var i = 0; i < options.length; i++)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 6),
                    child: TextButton(
                      style: TextButton.styleFrom(
                        backgroundColor: index == i
                            ? t.primarySoft
                            : t.surfaceSoft,
                        foregroundColor: t.textPrimary,
                        alignment: Alignment.centerLeft,
                        minimumSize: const Size(44, 44),
                      ),
                      onPressed: () => setState(() => index = i),
                      child: Row(
                        children: [
                          Icon(
                            index == i
                                ? Icons.radio_button_checked
                                : Icons.radio_button_unchecked,
                            size: 18,
                          ),
                          const SizedBox(width: 8),
                          Expanded(child: Text(options[i])),
                        ],
                      ),
                    ),
                  ),
                if (r != null &&
                    selected != null &&
                    selected['optionId'] == r['optionId'])
                  Text(context.tr("→ ${r['nextTargetName']} · ${r['nextTaskPreview']}")),
                FilledButton(
                  onPressed: can && index >= 0
                      ? () => s.submit(n, index)
                      : null,
                  child: Text(context.tr('确认提交')),
                ),
              ],
              TextButton(onPressed: go, child: Text(context.tr(jump))),
            ] else
              FilledButton.tonal(onPressed: go, child: Text(context.tr(jump))),
            const SizedBox(height: 10),
          ],
        ],
      ),
    );
  }
}

class _Age extends StatelessWidget {
  const _Age(this.item);
  final Need item;
  @override
  Widget build(BuildContext context) {
    final expiry = item['expiresAt'] != null;
    final date = DateTime.tryParse(
      item['expiresAt'] ?? item['createdAt'] ?? '',
    );
    if (date == null) return const SizedBox.shrink();
    return StreamBuilder<int>(
      stream: Stream.periodic(Duration(seconds: expiry ? 1 : 60), (i) => i),
      builder: (context, _) {
        final diff = DateTime.now().difference(date).inSeconds;
        final sec = (expiry ? -diff : diff).clamp(0, 99999999);
        return Text(
          '${sec ~/ 60}:${(sec % 60).toString().padLeft(2, '0')}',
          style: _digits.copyWith(fontSize: 12),
        );
      },
    );
  }
}
