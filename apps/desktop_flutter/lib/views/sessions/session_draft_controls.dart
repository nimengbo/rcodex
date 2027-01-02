part of 'session_create_draft.dart';

extension _DraftControls on _SessionCreateDraftState {
  Widget _buildCockpit(BuildContext context, DraftComposerParts parts) {
    final t = RcodexDesktopTokens.of(context);
    final duration = DesktopMotion.resolve(context, DesktopMotion.fast);
    final launcher = widget.launcher;
    final prompts = switch (_mode) {
      LauncherMode.taskbot => const ['汇总待办与下一步', '复盘最近执行结果', '按职责给出执行方案'],
      LauncherMode.botgroup => const ['同步进度与阻塞点', '拆解新需求并出方案', '并行分析问题并汇总'],
      LauncherMode.direct =>
        _development
            ? const ['梳理目录结构与入口', '排查最近构建失败', '审阅未提交改动风险']
            : const ['拆解今日优先级', '解读这段报错日志', '起草方案评审提纲'],
    };
    final danger = t.semantic(DesktopTone.danger);
    return IgnorePointer(
      ignoring: parts.sending,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TweenAnimationBuilder<double>(
            tween: Tween(end: _cold || parts.hasDraft ? 0.0 : 1.0),
            duration: duration,
            curve: DesktopMotion.easeOut,
            builder: (context, value, child) => value == 0
                ? const SizedBox.shrink()
                : ClipRect(
                    child: Align(
                      heightFactor: value,
                      alignment: Alignment.bottomCenter,
                      child: IgnorePointer(
                        ignoring: parts.hasDraft || _cold,
                        child: Opacity(opacity: value, child: child),
                      ),
                    ),
                  ),
            child: Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Column(
                spacing: 2,
                children: [
                  for (final text in prompts)
                    _Prompt(text, () {
                      _update(() {
                        _sample = text;
                        _nonce++;
                      });
                    }),
                ],
              ),
            ),
          ),
          ?launcher?.mentions,
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: DesktopSurface(
                color: danger.soft,
                radius: 10,
                padding: const EdgeInsets.all(10),
                child: Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text(
                      _error!,
                      style: DesktopType.caption.copyWith(
                        color: danger.foreground,
                      ),
                    ),
                    if (_missing) ...[
                      DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        onPressed: _directory.show,
                        child: const Text('选择目录'),
                      ),
                      DesktopButton(
                        onPressed: () {
                          _changeType(SessionType.assistant);
                          _refocus();
                        },
                        child: const Text('改用日常助手'),
                      ),
                    ],
                    if (_loadFailed)
                      DesktopButton(
                        onPressed: _load,
                        child: const Text('重新加载'),
                      ),
                  ],
                ),
              ),
            ),
          DesktopSurface(
            key: const ValueKey('session-draft-cockpit'),
            elevation: DesktopElevation.l3,
            color: t.surfaceL1Rail,
            radius: 18,
            child: DecoratedBox(
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(18),
                gradient: RadialGradient(
                  center: const Alignment(-.8, -1),
                  radius: .68,
                  colors: [
                    t.brandDot.withValues(alpha: .11),
                    t.brandDot.withValues(alpha: 0),
                  ],
                ),
              ),
              child: Padding(
                padding: const EdgeInsets.all(6),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (_direct) ...[
                      Padding(
                        padding: const EdgeInsets.fromLTRB(6, 0, 6, 2),
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(minHeight: 28),
                          child: Wrap(
                            spacing: 6,
                            runSpacing: 6,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              FittedBox(
                                fit: BoxFit.scaleDown,
                                child: DesktopSegmentedControl<SessionType>(
                                  height: 26,
                                  value: _type,
                                  onChanged: parts.sending
                                      ? (_) {}
                                      : _changeType,
                                  options: const [
                                    (
                                      value: SessionType.development,
                                      label: '研发会话',
                                      icon: DesktopIcon(
                                        DesktopGlyph.folderGit2,
                                        size: 12,
                                      ),
                                    ),
                                    (
                                      value: SessionType.assistant,
                                      label: '日常助手',
                                      icon: DesktopIcon(
                                        DesktopGlyph.messageSquareText,
                                        size: 12,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              if (_development)
                                SessionWorkspacePicker(
                                  controller: _directory,
                                  data: widget.data,
                                  selected: _workspace,
                                  recent: widget.recentWorkspaces,
                                  missing: _missing,
                                  onClose: _refocus,
                                  onSelect: (next) => _update(() {
                                    _resetAttempt();
                                    _workspace = next;
                                    launcher?.update(
                                      launcher.draft.copyWith(
                                        workspacePath: next,
                                      ),
                                    );
                                  }),
                                  onAssistant: () =>
                                      _changeType(SessionType.assistant),
                                ),
                            ],
                          ),
                        ),
                      ),
                      const SizedBox(height: 4),
                    ] else if ((launcher?.busyCount ?? 0) > 0)
                      Padding(
                        padding: const EdgeInsets.only(left: 6, bottom: 6),
                        child: Align(
                          alignment: Alignment.centerLeft,
                          child: DesktopSurface(
                            color: t.semantic(DesktopTone.warning).soft,
                            radius: 12,
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 3,
                            ),
                            child: Text(
                              '${launcher!.busyCount} 位成员执勤中 · 自动排队',
                              style: DesktopType.micro.copyWith(
                                color: t
                                    .semantic(DesktopTone.warning)
                                    .foreground,
                              ),
                            ),
                          ),
                        ),
                      ),
                    DesktopSurface(
                      elevation: parts.focused
                          ? DesktopElevation.inputFocus
                          : DesktopElevation.l2,
                      radius: 12,
                      color: t.surfaceL2,
                      animate: true,
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(12),
                          border: parts.dragging
                              ? Border.fromBorderSide(
                                  BorderSide(
                                    width: 2,
                                    color: t.primary.withValues(alpha: .4),
                                  ),
                                )
                              : null,
                        ),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            parts.editor,
                            Padding(
                              padding: const EdgeInsets.fromLTRB(10, 4, 10, 10),
                              child: _toolbar(parts),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _toolbar(DraftComposerParts parts) {
    final t = RcodexDesktopTokens.of(context);
    final selected = _direct ? _permission : null;
    final launcher = widget.launcher;
    final model = _model;
    return LayoutBuilder(
      builder: (context, box) {
        final compact = box.maxWidth < 488;
        return Row(
          spacing: 6,
          children: [
            parts.attach,
            Expanded(
              child: Align(
                alignment: Alignment.centerLeft,
                child: model == null && launcher == null
                    ? Text(
                        _catalog == null && !_loadFailed ? '正在加载模型…' : '暂无可用模型',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: DesktopType.caption,
                      )
                    : DesktopModelPickerPopover(
                        data: null,
                        draftCatalog: RuntimeModelCatalogModel(
                          providers: _providers,
                        ),
                        key: const ValueKey('draft-executor'),
                        value:
                            model ??
                            const DesktopModelPickerValue(
                              provider: '',
                              model: '',
                            ),
                        placeholder: _catalog == null && !_loadFailed
                            ? '正在加载模型…'
                            : '暂无可用模型',
                        executorPanel: launcher?.panel,
                        executorLabel: launcher?.label,
                        triggerVariant:
                            DesktopModelPickerTriggerVariant.launcherPill,
                        disabled: parts.sending,
                        onDismiss: _refocus,
                        onChanged: (next) => _update(() {
                          _resetAttempt();
                          _model = next;
                        }),
                        onModelChosen: _direct
                            ? null
                            : () => launcher!.update(
                                launcher.draft.copyWith(
                                  mode: LauncherMode.direct,
                                ),
                              ),
                      ),
              ),
            ),
            if (_mode == LauncherMode.botgroup &&
                launcher!.ready &&
                box.maxWidth > 150)
              DesktopButton(
                tooltip: '提及成员',
                height: 26,
                padding: const EdgeInsets.symmetric(horizontal: 6),
                onPressed: () {
                  launcher.insertMention();
                  _refocus();
                },
                child: Text(
                  compact ? '@' : '@  提及成员',
                  style: DesktopType.caption.copyWith(color: t.textMuted),
                ),
              ),
            if (_stage != null && !compact)
              Text(
                _stage!,
                style: DesktopType.caption.copyWith(color: t.textMuted),
              ),
            if (selected != null && box.maxWidth > 144)
              SessionDraftPopover(
                width: 240,
                alignRight: true,
                onClose: _refocus,
                trigger: (open) => DesktopButton(
                  height: 26,
                  tooltip: compact ? selected.label : null,
                  onPressed: open,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    spacing: 5,
                    children: [
                      DesktopIcon(
                        DesktopGlyph.shieldCheck,
                        size: 14,
                        color: t.textMuted,
                      ),
                      if (!compact)
                        Text(
                          selected.label,
                          style: DesktopType.caption.copyWith(
                            color: t.textMuted,
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                    ],
                  ),
                ),
                panel: (close) => Padding(
                  padding: const EdgeInsets.all(6),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      for (final mode in _permissions)
                        ListTile(
                          dense: true,
                          visualDensity: VisualDensity.compact,
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(10),
                          ),
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: 10,
                          ),
                          selected: mode == selected,
                          selectedTileColor: t.surfaceWell,
                          selectedColor: t.textPrimary,
                          title: Text(
                            mode.label,
                            style: DesktopType.caption.copyWith(
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          subtitle: Text(
                            switch (mode) {
                              DesktopPermissionMode.ask => '关键命令与写操作需人工确认',
                              DesktopPermissionMode.auto => '工作区内常规读写自动放行',
                              DesktopPermissionMode.full => '自动允许命令与工具执行',
                            },
                            style: DesktopType.micro.copyWith(
                              color: t.textMuted,
                            ),
                          ),
                          trailing: mode == selected
                              ? const DesktopIcon(DesktopGlyph.check, size: 13)
                              : null,
                          onTap: () {
                            close();
                            _update(() {
                              _resetAttempt();
                              _preferred = mode;
                            });
                          },
                        ),
                    ],
                  ),
                ),
              ),
            parts.send,
          ],
        );
      },
    );
  }
}

class _Prompt extends StatefulWidget {
  const _Prompt(this.text, this.onTap);
  final String text;
  final VoidCallback onTap;
  @override
  State<_Prompt> createState() => _PromptState();
}

class _PromptState extends State<_Prompt> {
  bool _hover = false;
  @override
  Widget build(BuildContext context) {
    final t = RcodexDesktopTokens.of(context);
    final duration = DesktopMotion.resolve(context, DesktopMotion.micro);
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: widget.onTap,
        onHover: (v) => setState(() => _hover = v),
        hoverColor: t.dark
            ? Colors.white.withValues(alpha: .045)
            : t.textPrimary.withValues(alpha: .04),
        borderRadius: BorderRadius.circular(10),
        child: SizedBox(
          height: 34,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 10),
            child: Row(
              spacing: 10,
              children: [
                AnimatedScale(
                  scale: _hover ? 1.25 : 1,
                  duration: duration,
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: t.brandDot.withValues(alpha: _hover ? 1 : .55),
                    ),
                    child: const SizedBox.square(dimension: 5),
                  ),
                ),
                Expanded(
                  child: Text(
                    widget.text,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopType.body.copyWith(
                      fontSize: 13.5,
                      color: _hover ? t.textPrimary : t.textMuted,
                    ),
                  ),
                ),
                AnimatedOpacity(
                  duration: duration,
                  opacity: _hover ? .75 : 0,
                  child: const DesktopIcon(DesktopGlyph.arrowRight, size: 12),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
