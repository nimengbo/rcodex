part of 'desktop_shell.dart';

extension _DesktopShellContent on DesktopShellState {
  Widget _content(double width) {
    final data = widget.data;
    if (data == null) return _otherContent(width);
    final active =
        _extraView == null &&
            _activePluginPageKey == null &&
            const {
              DesktopSection.sessions,
              DesktopSection.bots,
              DesktopSection.groups,
            }.contains(_section)
        ? _section
        : null;
    if (active != null) _visited.add(active);
    return Stack(
      fit: StackFit.expand,
      children: [
        for (final section in _visited)
          Offstage(
            key: ValueKey(section),
            offstage: section != active,
            child: ExcludeFocus(
              excluding: section != active,
              child: TickerMode(
                enabled: section == active,
                child: _directoryPage(width, data, section, section == active),
              ),
            ),
          ),
        if (active == null) _otherContent(width),
      ],
    );
  }

  Widget _otherContent(double width) {
    final data = widget.data;
    final activePageKey = _activePluginPageKey;
    if (activePageKey != null) {
      final matched = _pluginHost.slots.findByKey(activePageKey);
      return DesktopPluginPageView(
        data: data,
        plugin: matched?.plugin,
        panel: matched?.panel,
        onOpenPlugins: () => _selectExtra(DesktopExtraView.plugins),
        onPluginsMutated: () => unawaited(_syncCapabilityBadges()),
      );
    }
    final extraView = _extraView;
    if (extraView != null) {
      return switch (extraView) {
        DesktopExtraView.launcher when data == null => const DesktopEmpty(
          '连接 Gateway 后发起需求',
        ),
        DesktopExtraView.launcher => DesktopUnifiedLauncherView(
          key: ObjectKey(data),
          data: data!,
          draft: _currentLauncherDraft(data),
          prefs: _currentLauncherPrefs(data),
          onDraftChanged: (next) => _saveLauncherDraft(data, next),
          onPrefsChanged: (next) => _saveLauncherPrefs(data, next),
          onOpenedSession: (entry) {
            _newSession = entry;
            _select(DesktopSection.sessions);
          },
          onOpenedTaskBot: (id) {
            _launcherBotId = id;
            _select(DesktopSection.bots);
          },
          onOpenedBotGroup: (id) {
            _boardJump = (id, 0);
            _select(DesktopSection.groups);
          },
          onOpenTaskBots: () => _select(DesktopSection.bots),
          onOpenGroups: () => _select(DesktopSection.groups),
          onOpenMarketplace: () => _selectExtra(DesktopExtraView.templates),
          onOpenProviders: () => _select(DesktopSection.providers),
        ),
        DesktopExtraView.localFiles when data == null => const DesktopEmpty(
          '连接 Gateway 后浏览本地文件',
        ),
        DesktopExtraView.localFiles => DesktopLocalFilesView(
          key: ObjectKey(data),
          data: data!,
          directoryCollapsed: _shellPrefs.isDirectoryCollapsed('localFiles'),
          onToggleDirectory: () => _updateShellPrefs(
            _shellPrefs.withDirectoryCollapsed(
              'localFiles',
              !_shellPrefs.isDirectoryCollapsed('localFiles'),
            ),
          ),
          recentTargets: QuoteToChatBus.shared.recentTargets,
          onQuoteToTarget: (fullPath, target) {
            QuoteToChatBus.shared.enqueueQuote(
              PendingChatQuote(
                path: fullPath,
                targetDomain: target.domain,
                targetId: target.id,
                createdAt: DateTime.now(),
              ),
            );
            switch (target.domain) {
              case QuoteTargetDomain.session:
                _select(DesktopSection.sessions);
              case QuoteTargetDomain.taskbot:
                _select(DesktopSection.bots);
              case QuoteTargetDomain.botgroup:
                _select(DesktopSection.groups);
            }
          },
          onCreateSessionAndQuote: (fullPath) {
            final draft = _currentLauncherDraft(data);
            _saveLauncherDraft(
              data,
              draft.copyWith(
                mode: LauncherMode.direct,
                prompt: appendQuotedPath(draft.prompt, fullPath),
              ),
            );
            _selectExtra(DesktopExtraView.launcher);
          },
        ),
        DesktopExtraView.taskBoard when data == null => const DesktopEmpty(
          '连接 Gateway 后查看任务看板',
        ),
        DesktopExtraView.taskBoard => DesktopTaskBoard(
          data: data!,
          realtime: _activityClient,
          foreground: widget.window?.foreground ?? true,
          initialGroupId: _boardGroup,
          needsInputStore: _needsInputStore,
          onBadgeSync: _queueBoardBadge,
          onJump: (id, seq) {
            _boardJump = (id, seq);
            _select(DesktopSection.groups);
          },
        ),
        DesktopExtraView.automation => DesktopAutomation(data: data),
        DesktopExtraView.memory => DesktopMemory(data: data),
        DesktopExtraView.templates => DesktopTemplatesView(data: data),
        DesktopExtraView.skills => DesktopSkillsView(data: data),
        DesktopExtraView.plugins => DesktopPluginsView(
          data: data,
          onPluginsChanged: (list) {
            _pluginHost.setPlugins(list);
            if (mounted) _updateView(() => _plugins = list);
          },
          onOpenPluginPage: (plugin, panel) =>
              _selectPluginPage(makePluginPanelSlotKey(plugin.id, panel.id)),
          onOpenSkills: () => _selectExtra(DesktopExtraView.skills),
        ),
        DesktopExtraView.usage => DesktopUsage(data: data),
      };
    }
    if (_section == DesktopSection.system) {
      return DesktopSystem(
        worker: widget.worker,
        data: data,
        busy: widget.busy,
        actions: widget.actions,
        theme: widget.theme,
        onTheme: widget.onTheme,
        window: widget.window,
        requestedSection: _systemSection,
        sectionNonce: _systemSectionNonce,
        checkUpdateNonce: _checkUpdateNonce,
        onNavigateExternalView: (view) {
          switch (view) {
            case 'providers':
              _select(DesktopSection.providers);
            case 'usage':
              _selectExtra(DesktopExtraView.usage);
            case 'skills':
              _selectExtra(DesktopExtraView.skills);
            case 'plugins':
              _selectExtra(DesktopExtraView.plugins);
            case 'memory':
              _selectExtra(DesktopExtraView.memory);
          }
        },
      );
    }
    if (data == null) {
      return Column(
        children: [
          DesktopViewHeader(
            _section == DesktopSection.system ? '设置' : _section.label,
          ),
          const Divider(),
          Expanded(
            child: DesktopEmpty(
              widget.worker.busy
                  ? widget.worker.label
                  : (widget.worker.isRemote
                        ? '连接远程 Gateway 后继续'
                        : '激活本机工作区后继续'),
              detail: widget.worker.isRemote
                  ? '会话、智能体与模型服务来自当前连接的远程 Gateway。'
                  : '会话、智能体与模型服务由本机工作区提供。',
              action: DesktopButton(
                kind: DesktopButtonKind.secondary,
                onPressed: openSystem,
                child: const Text('打开设置'),
              ),
            ),
          ),
        ],
      );
    }
    if (_section == DesktopSection.providers) {
      return DesktopProviders(
        key: ObjectKey(data),
        data: data,
        openConsole: widget.actions.console,
      );
    }
    return const SizedBox.shrink();
  }

  Widget _directoryPage(
    double width,
    DesktopData data,
    DesktopSection section,
    bool active,
  ) {
    return switch (section) {
      DesktopSection.sessions => DesktopSessionsView(
        key: ObjectKey(data),
        data: data,
        windowWidth: width,
        foreground: active && (widget.window?.foreground ?? true),
        newSession: _newSession,
        directoryCollapsed: _shellPrefs.isDirectoryCollapsed('sessions'),
        onToggleDirectory: () => _updateShellPrefs(
          _shellPrefs.withDirectoryCollapsed(
            'sessions',
            !_shellPrefs.isDirectoryCollapsed('sessions'),
          ),
        ),
        onSelect: (entry) {
          if (active && _inspection != null && _inspection?.id != entry?.id) {
            _closeDrawer();
          }
        },
        approvals: _sessionApprovals!,
        onOpenProviders: () => _select(DesktopSection.providers),
        onInspect: (entry) => _updateView(() {
          _log = false;
          _inspection = entry;
        }),
      ),
      DesktopSection.bots => DesktopTaskBotsView(
        launcherBotId: _launcherBotId,
        onLauncherBotOpened: () => _launcherBotId = null,
        onOpenMarketplace: () => _selectExtra(DesktopExtraView.templates),
        key: ObjectKey(data),
        data: data,
        foreground: active && (widget.window?.foreground ?? true),
        directoryCollapsed: _shellPrefs.isDirectoryCollapsed('bots'),
        onToggleDirectory: () => _updateShellPrefs(
          _shellPrefs.withDirectoryCollapsed(
            'bots',
            !_shellPrefs.isDirectoryCollapsed('bots'),
          ),
        ),
        onSelect: (entry) {
          if (active && _inspection != null && _inspection?.id != entry?.id) {
            _closeDrawer();
          }
        },
        onOpenBotGroup: (groupId) {
          _boardJump = (groupId, 0);
          _select(DesktopSection.groups);
        },
        onInspect: (entry) => _updateView(() {
          _log = false;
          _inspection = entry;
        }),
      ),
      DesktopSection.groups => DesktopBotGroupsView(
        key: ObjectKey(data),
        needsInputStore: _needsInputStore,
        boardJump: _boardJump,
        onBoardJumpConsumed: () => _boardJump = null,
        boardCounts: _boardBadge?.byGroup ?? const {},
        onBadgeSync: _queueBoardBadge,
        onGlobalBoard: (id) =>
            _selectExtra(DesktopExtraView.taskBoard, groupId: id),
        data: data,
        foreground: active && (widget.window?.foreground ?? true),
        directoryCollapsed: _shellPrefs.isDirectoryCollapsed('botgroups'),
        onToggleDirectory: () => _updateShellPrefs(
          _shellPrefs.withDirectoryCollapsed(
            'botgroups',
            !_shellPrefs.isDirectoryCollapsed('botgroups'),
          ),
        ),
        onOpenMarketplace: () => _selectExtra(DesktopExtraView.templates),
        onSelect: (entry) {
          if (active && _inspection != null && _inspection?.id != entry?.id) {
            _closeDrawer();
          }
        },
        onInspect: (entry) => _updateView(() {
          _log = false;
          _inspection = entry;
        }),
      ),
      DesktopSection.providers ||
      DesktopSection.system => const SizedBox.shrink(),
    };
  }

  LauncherDraft _currentLauncherDraft(DesktopData data) {
    final space = launcherSpaceKey(data.endpoint);
    return LauncherDraft.fromJson(_shellPrefs.launcherDraftBySpace[space]);
  }

  LauncherPrefs _currentLauncherPrefs(DesktopData data) {
    final space = launcherSpaceKey(data.endpoint);
    return LauncherPrefs.fromJson(_shellPrefs.launcherPrefsBySpace[space]);
  }

  void _saveLauncherDraft(DesktopData data, LauncherDraft draft) {
    final space = launcherSpaceKey(data.endpoint);
    final nextMap = Map<String, Map<String, dynamic>>.from(
      _shellPrefs.launcherDraftBySpace,
    )..[space] = draft.toJson();
    _updateShellPrefs(
      _shellPrefs.copyWith(launcherDraftBySpace: Map.unmodifiable(nextMap)),
    );
  }

  void _saveLauncherPrefs(DesktopData data, LauncherPrefs prefs) {
    final space = launcherSpaceKey(data.endpoint);
    final nextMap = Map<String, Map<String, dynamic>>.from(
      _shellPrefs.launcherPrefsBySpace,
    )..[space] = prefs.toJson();
    _updateShellPrefs(
      _shellPrefs.copyWith(launcherPrefsBySpace: Map.unmodifiable(nextMap)),
    );
  }

  Future<void> _showCommands() async {
    if (_dialogOpen) return;
    _dialogOpen = true;
    final commands = <(String, VoidCallback)>[
      ('发起需求', newSession),
      ('待我处理', openApprovals),
      for (final section in DesktopSection.values)
        (
          section == DesktopSection.system ? '设置' : section.label,
          () => _select(section),
        ),
      for (final view in DesktopExtraView.values)
        if (view != DesktopExtraView.launcher)
          (view.label, () => _selectExtra(view)),
      ('查看连接记录', showConnectionLog),
      ('切换浅色外观', () => widget.onTheme(ThemeMode.light)),
      ('切换深色外观', () => widget.onTheme(ThemeMode.dark)),
      if (widget.worker.managed && widget.worker.connected && !widget.busy)
        ('重启本机工作区', widget.actions.restart),
    ];
    VoidCallback? callback;
    try {
      callback = await showDialog<VoidCallback>(
        context: context,
        builder: (context) => _CommandPalette(commands),
      );
    } finally {
      _dialogOpen = false;
    }
    if (mounted) callback?.call();
  }

  Widget _drawer() {
    if (_log) {
      return DesktopConnectionLog(
        records: widget.history,
        onClose: _closeDrawer,
      );
    }
    final entry = _inspection!;
    return DesktopInspector(
      key: ValueKey(entry.id),
      data: widget.data!,
      section: _section,
      entry: entry,
      onClose: _closeDrawer,
    );
  }
}

final class _CommandPalette extends StatefulWidget {
  const _CommandPalette(this.commands);
  final List<(String, VoidCallback)> commands;

  @override
  State<_CommandPalette> createState() => _CommandPaletteState();
}

final class _CommandPaletteState extends State<_CommandPalette> {
  var _search = '';

  @override
  Widget build(BuildContext context) {
    final commands = widget.commands.where(
      (command) => command.$1.toLowerCase().contains(_search),
    );
    return Dialog(
      alignment: const Alignment(0, -0.45),
      child: SizedBox(
        width: 460,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextField(
                autofocus: true,
                decoration: const InputDecoration(hintText: '搜索页面或命令…'),
                onChanged: (query) =>
                    setState(() => _search = query.trim().toLowerCase()),
                onSubmitted: (_) {
                  if (commands.isNotEmpty) {
                    Navigator.pop(context, commands.first.$2);
                  }
                },
              ),
              const SizedBox(height: 8),
              if (commands.isEmpty)
                const Padding(
                  padding: EdgeInsets.all(8),
                  child: Text('没有匹配的命令'),
                ),
              for (final (title, callback) in commands)
                Align(
                  alignment: Alignment.centerLeft,
                  child: DesktopButton(
                    onPressed: () => Navigator.pop(context, callback),
                    child: Text(title),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

final class _ActiveRemoteNodeBanner extends StatelessWidget {
  const _ActiveRemoteNodeBanner({
    required this.nodeName,
    required this.status,
    required this.onReturnLocal,
  });

  final String nodeName;
  final RemoteNodeStatus? status;
  final VoidCallback onReturnLocal;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final disconnected = status != null && status != RemoteNodeStatus.connected;
    final tone = disconnected
        ? tokens.semantic(DesktopTone.warning)
        : tokens.semantic(DesktopTone.info);
    return Container(
      height: 30,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      decoration: BoxDecoration(
        color: tone.soft,
        border: Border(bottom: BorderSide(color: tokens.borderSubtle)),
      ),
      child: Row(
        children: [
          DesktopIcon(
            disconnected ? DesktopGlyph.alertTriangle : DesktopGlyph.server,
            size: 13,
            color: tone.foreground,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              disconnected
                  ? '远程 · $nodeName（连接已断开，请重连或切回本机）'
                  : '远程 · $nodeName',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: DesktopType.caption.copyWith(
                fontWeight: FontWeight.w500,
                color: tone.foreground,
              ),
            ),
          ),
          const SizedBox(width: 8),
          DesktopButton(
            height: 22,
            padding: const EdgeInsets.symmetric(horizontal: 10),
            kind: DesktopButtonKind.ghost,
            onPressed: onReturnLocal,
            child: Text(
              '切回本机',
              style: DesktopType.caption.copyWith(
                fontWeight: FontWeight.w500,
                color: tone.foreground,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
