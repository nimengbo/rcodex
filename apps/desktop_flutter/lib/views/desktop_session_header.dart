part of 'desktop_conversation.dart';

final class _SessionHeader extends StatelessWidget {
  const _SessionHeader({
    required this.section,
    required this.data,
    required this.hasChanges,
    required this.entry,
    this.provider,
    required this.suggestNewSession,
    required this.modelLabel,
    required this.memoryMode,
    required this.onMemoryModeChanged,
    required this.onInspect,
  });

  final DesktopSection section;
  final DesktopData data;
  final bool hasChanges;
  final DesktopEntry entry;
  final String? provider;
  final bool suggestNewSession;
  final String modelLabel;
  final String memoryMode;
  final ValueChanged<String> onMemoryModeChanged;
  final VoidCallback onInspect;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return DesktopPageHeader(
      title: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Flexible(
                child: Text(
                  entry.title,
                  style: DesktopType.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              if (suggestNewSession) ...[
                const SizedBox(width: 6),
                const Tooltip(
                  message: '上下文已达 200K，建议新建会话以减少重复上传。当前会话仍可继续。',
                  child: DesktopBadge('200K+', tone: DesktopTone.warning),
                ),
              ],
              if (entry.running && entry.pendingApprovals == 0) ...[
                const SizedBox(width: 8),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 2,
                  ),
                  decoration: BoxDecoration(
                    color: tokens.semantic(DesktopTone.info).soft,
                    borderRadius: BorderRadius.circular(DesktopRadius.pill),
                    border: Border.all(
                      color: tokens.semantic(DesktopTone.info).border,
                    ),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const DesktopSpinner(size: 10),
                      const SizedBox(width: 5),
                      Text(
                        '运行中',
                        style: DesktopType.micro.copyWith(
                          color: tokens.semantic(DesktopTone.info).foreground,
                        ),
                      ),
                    ],
                  ),
                ),
              ] else if (entry.badge != null) ...[
                const SizedBox(width: 8),
                DesktopBadge(entry.badge!, tone: entry.tone),
              ],
            ],
          ),
          const SizedBox(height: 3),
          Row(
            children: [
              if (entry.workspace?.isNotEmpty ?? false) ...[
                DesktopIcon(
                  DesktopGlyph.folderGit2,
                  size: 12,
                  color: tokens.textMuted,
                ),
                const SizedBox(width: 4),
                Flexible(
                  child: Text(
                    entry.workspace!,
                    style: DesktopType.caption.copyWith(
                      color: tokens.textMuted,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                const SizedBox(width: 10),
              ],
              DesktopModelBrandIcon(
                modelId: modelLabel,
                provider: provider,
                size: 13,
              ),
              const SizedBox(width: 5),
              Flexible(
                child: Text(
                  modelLabel,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: DesktopType.caption.copyWith(color: tokens.textMuted),
                ),
              ),
            ],
          ),
        ],
      ),
      actions: [
        const PluginWorkspaceHeaderTriggers(),
        if (section == DesktopSection.sessions) ...[
          SizedBox.square(
            dimension: 32,
            child: DesktopIconAction(
              DesktopGlyph.folderOpen,
              '工作区文件',
              () => showWorkspaceBrowser(context, data, entry.workspace),
            ),
          ),
          _marked(
            DesktopGlyph.gitBranch,
            'Git',
            () => showDialog<void>(
              context: context,
              builder: (ctx) => Dialog(
                child: SizedBox(
                  width: 560,
                  height: 600,
                  child: DesktopInspector(
                    data: data,
                    section: section,
                    entry: entry,
                    gitOnly: true,
                    onClose: () => Navigator.pop(ctx),
                  ),
                ),
              ),
            ),
            tokens,
          ),
          DesktopPopover(
            width: 196,
            targetAnchor: Alignment.bottomRight,
            followerAnchor: Alignment.topRight,
            offset: const Offset(0, 6),
            contentBuilder: (context, close) => Padding(
              padding: const EdgeInsets.all(6),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Padding(
                    padding: EdgeInsets.all(8),
                    child: Text('长期记忆模式', style: DesktopType.micro),
                  ),
                  for (final (id, label) in const [
                    ('auto', '自动读写长期记忆'),
                    ('recall', '仅召回相关记忆'),
                    ('off', '已关闭长期记忆'),
                  ])
                    InkWell(
                      onTap: () {
                        onMemoryModeChanged(id);
                        close();
                      },
                      borderRadius: BorderRadius.circular(6),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 7,
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(label, style: DesktopType.caption),
                            ),
                            if (memoryMode == id)
                              DesktopIcon(
                                DesktopGlyph.check,
                                size: 12,
                                color: tokens.brandDot,
                              ),
                          ],
                        ),
                      ),
                    ),
                  DesktopButton(
                    onPressed: () {
                      close();
                      onInspect();
                    },
                    child: const Text('代码改动审阅'),
                  ),
                ],
              ),
            ),
            triggerBuilder: (context, toggle, _) =>
                _marked(DesktopGlyph.moreHorizontal, '更多操作', toggle, tokens),
          ),
        ] else
          DesktopIconAction(DesktopGlyph.panel, '查看详情', onInspect),
      ],
    );
  }

  Widget _marked(
    DesktopGlyph glyph,
    String label,
    VoidCallback action,
    RcodexDesktopTokens tokens,
  ) => SizedBox.square(
    dimension: 32,
    child: Stack(
      fit: StackFit.expand,
      children: [
        DesktopIconAction(glyph, label, action),
        if (hasChanges)
          Positioned(
            right: 3,
            top: 3,
            child: IgnorePointer(
              child: Container(
                width: 6,
                height: 6,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: tokens.brandDot,
                ),
              ),
            ),
          ),
      ],
    ),
  );
}
