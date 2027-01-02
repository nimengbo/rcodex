part of 'unified_launcher_view.dart';

class _TargetLabel extends StatelessWidget {
  const _TargetLabel({
    required this.mode,
    required this.data,
    this.bot,
    this.group,
  });
  final LauncherMode mode;
  final DesktopData data;
  final TaskBotModel? bot;
  final BotGroupModel? group;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final headers = buildDesktopAvatarHeaders(data.endpoint);
    final title = bot?.name ?? group?.name ?? '选择${mode.label}';
    final detail = group == null ? bot?.model : '${group!.members.length} 人';
    return LayoutBuilder(
      builder: (context, box) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (box.maxWidth >= 42) ...[
            if (bot case final b?)
              DesktopBotAvatar(
                seed: b.id,
                avatar: toDesktopAvatarConfig(b.avatar, data.endpoint),
                imageHeaders: headers,
                preferStatic: true,
                customDimension: 18,
                customRadius: 5,
              )
            else if (group case final g?)
              SizedBox.square(
                dimension: 18,
                child: FittedBox(
                  child: DesktopBotGroupAvatarStack(
                    frameless: true,
                    imageHeaders: headers,
                    members: [
                      for (final m in g.members.take(4))
                        DesktopGroupAvatarMember(
                          botId: m.botId,
                          avatar: toDesktopAvatarConfig(
                            m.avatar,
                            data.endpoint,
                          ),
                        ),
                    ],
                  ),
                ),
              )
            else
              DesktopIcon(
                mode == LauncherMode.taskbot
                    ? DesktopGlyph.bot
                    : DesktopGlyph.group,
                size: 14,
              ),
            const SizedBox(width: 6),
          ],
          Flexible(
            child: Text.rich(
              TextSpan(
                text: title,
                children: [
                  if (box.maxWidth >= 165 &&
                      detail != null &&
                      detail.isNotEmpty)
                    TextSpan(
                      text: ' · $detail',
                      style: DesktopType.micro.copyWith(
                        color: tokens.textMuted,
                      ),
                    ),
                ],
              ),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: DesktopType.caption.copyWith(
                fontSize: 12.5,
                fontWeight: FontWeight.w500,
              ),
            ),
          ),
          if (box.maxWidth >= 54 && (group?.stats.activeWorkerCount ?? 0) > 0)
            Padding(
              padding: const EdgeInsets.only(left: 5),
              child: CircleAvatar(
                radius: 3,
                backgroundColor: tokens
                    .semantic(DesktopTone.warning)
                    .foreground,
              ),
            ),
        ],
      ),
    );
  }
}

/// 页签只改变浏览范围。选中具体对象时才切换草稿的发送目标。
class _LauncherExecutorPanel extends StatefulWidget {
  const _LauncherExecutorPanel({
    required this.mode,
    required this.models,
    required this.data,
    required this.bots,
    required this.groups,
    required this.selectedBot,
    required this.selectedGroup,
    required this.busy,
    required this.botsFailed,
    required this.groupsFailed,
    required this.refresh,
    required this.onOpenMarketplace,
    required this.onOpenGroups,
    required this.onOpenTaskBots,
    required this.close,
    required this.select,
  });
  final LauncherMode mode;
  final Widget models;
  final DesktopData data;
  final List<TaskBotModel> bots;
  final List<BotGroupModel> groups;
  final String? selectedBot, selectedGroup;
  final bool busy, botsFailed, groupsFailed;
  final VoidCallback refresh, close;
  final VoidCallback? onOpenMarketplace, onOpenGroups, onOpenTaskBots;
  final void Function(LauncherMode, String) select;

  @override
  State<_LauncherExecutorPanel> createState() => _LauncherExecutorPanelState();
}

class _LauncherExecutorPanelState extends State<_LauncherExecutorPanel> {
  late LauncherMode _tab = widget.mode;
  String _query = '';
  bool get _bots => _tab == LauncherMode.taskbot;

  @override
  Widget build(BuildContext context) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 10, 10, 0),
          child: DesktopSegmentedControl<LauncherMode>(
            height: 33,
            expand: true,
            value: _tab,
            options: const [
              (value: LauncherMode.direct, label: '模型对话', icon: null),
              (value: LauncherMode.taskbot, label: '智能体', icon: null),
              (value: LauncherMode.botgroup, label: '协作群', icon: null),
            ],
            onChanged: (next) {
              if (next == _tab) return;
              setState(() {
                _tab = next;
                _query = '';
              });
            },
          ),
        ),
        if (_tab == LauncherMode.direct)
          widget.models
        else
          Padding(
            padding: const EdgeInsets.all(10),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              spacing: 8,
              children: [
                SizedBox(
                  height: 32,
                  child: TextField(
                    key: ValueKey(_tab),
                    autofocus: true,
                    style: DesktopType.caption,
                    onChanged: (text) =>
                        setState(() => _query = text.trim().toLowerCase()),
                    decoration: InputDecoration(
                      hintText: _bots ? '搜索智能体名称、职责或模型…' : '搜索群名、简介或成员…',
                      isDense: true,
                      contentPadding: const EdgeInsets.symmetric(vertical: 8),
                      prefixIcon: const Padding(
                        padding: EdgeInsets.symmetric(horizontal: 8),
                        child: DesktopIcon(DesktopGlyph.search, size: 13),
                      ),
                      prefixIconConstraints: const BoxConstraints.tightFor(
                        width: 30,
                        height: 16,
                      ),
                    ),
                  ),
                ),
                _results(context),
              ],
            ),
          ),
      ],
    );
  }

  Widget _results(BuildContext context) {
    if (widget.busy) return const Center(child: DesktopSpinner(size: 16));
    if (_bots ? widget.botsFailed : widget.groupsFailed) {
      return DesktopButton(
        onPressed: widget.refresh,
        child: Text('${_tab.label}加载失败，重新加载'),
      );
    }
    final results = <({String id, TaskBotModel? bot, BotGroupModel? group})>[
      if (_bots)
        for (final bot in widget.bots)
          if ('${bot.name} ${bot.description} ${bot.model ?? ""}'
              .toLowerCase()
              .contains(_query))
            (id: bot.id, bot: bot, group: null),
      if (!_bots)
        for (final group in widget.groups)
          if ('${group.name} ${group.description}'.toLowerCase().contains(
                _query,
              ) ||
              group.members.any(
                (m) => '${m.displayName} @${m.handle}'.toLowerCase().contains(
                  _query,
                ),
              ))
            (id: group.id, bot: null, group: group),
    ];
    final t = RcodexDesktopTokens.of(context);
    if (results.isEmpty) {
      Widget action(String name, VoidCallback open) => DesktopButton(
        height: 26,
        kind: DesktopButtonKind.secondary,
        onPressed: () {
          widget.close();
          open();
        },
        child: Text(name),
      );
      return DesktopSurface(
        color: t.surfaceWell,
        radius: 10,
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          spacing: 8,
          children: [
            Text(
              _query.isNotEmpty
                  ? '未找到匹配的${_tab.label}'
                  : _bots
                  ? '还没有可用智能体，可立即创建或前往人才市场挑选。'
                  : '还没有可用协作群，可先组建团队再发布协作需求。',
              style: DesktopType.caption,
            ),
            if (_query.isEmpty)
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  if (_bots && widget.onOpenTaskBots != null)
                    action('创建智能体', widget.onOpenTaskBots!),
                  if (_bots && widget.onOpenMarketplace != null)
                    action('人才市场', widget.onOpenMarketplace!),
                  if (!_bots && widget.onOpenGroups != null)
                    action('组建协作群', widget.onOpenGroups!),
                ],
              ),
          ],
        ),
      );
    }
    return ConstrainedBox(
      constraints: const BoxConstraints(maxHeight: 240),
      child: ListView.builder(
        shrinkWrap: true,
        primary: false,
        itemCount: results.length,
        itemBuilder: (_, index) {
          final item = results[index];
          final selected =
              item.id == (_bots ? widget.selectedBot : widget.selectedGroup);
          return DesktopSurface(
            key: ValueKey('executor-${item.id}'),
            color: selected ? t.surfaceWell : Colors.transparent,
            radius: 10,
            onTap: () => widget.select(_tab, item.id),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
            child: Row(
              children: [
                Expanded(
                  child: _TargetLabel(
                    mode: _tab,
                    data: widget.data,
                    bot: item.bot,
                    group: item.group,
                  ),
                ),
                if (selected)
                  DesktopIcon(DesktopGlyph.check, size: 13, color: t.brandDot),
              ],
            ),
          );
        },
      ),
    );
  }
}
