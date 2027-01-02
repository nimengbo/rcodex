import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_protocol/models/needs_input.dart';
import 'package:rcodex_protocol/models/remote_node.dart';
import 'package:rcodex_protocol/models/task_board.dart';
import 'package:rcodex_protocol/models/user_plugin.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../gateway/desktop_data.dart';
import '../gateway/desktop_gateway.dart';
import '../gateway/desktop_needs_input_store.dart';
import '../gateway/desktop_realtime.dart';
import '../gateway/desktop_session_approvals.dart';
import '../platform/desktop_window.dart';
import '../views/desktop_automation.dart';
import '../views/desktop_avatar_resolver.dart';
import '../views/desktop_botgroups_view.dart';
import '../views/desktop_conversation_activity.dart';
import '../views/desktop_inspector.dart';
import '../views/desktop_memory.dart';
import '../views/desktop_providers.dart';
import '../views/desktop_sessions_view.dart';
import '../views/desktop_system.dart';
import '../views/desktop_taskbots_view.dart';
import '../views/desktop_usage.dart';
import '../views/desktop_view_parts.dart';
import '../views/launcher/unified_launcher_model.dart';
import '../views/launcher/unified_launcher_view.dart';
import '../views/local_files/local_files_view.dart';
import '../views/local_files/quote_to_chat_store.dart';
import '../views/memory/memory_v2_models.dart';
import '../views/needs_input/needs_input_drawer.dart';
import '../views/plugins/plugin_helpers.dart';
import '../views/plugins/plugin_host_controller.dart';
import '../views/plugins/plugin_host_overlay.dart';
import '../views/plugins/plugin_page_view.dart';
import '../views/plugins/plugin_slot_registry.dart';
import '../views/plugins/plugins_view.dart';
import '../views/skills/skills_view.dart';
import '../views/system/desktop_gateway_scope.dart';
import '../views/task_board/task_board_view.dart';
import '../views/templates/templates_view.dart';
import 'desktop_quota_status_bar.dart';
import 'desktop_shell_nav.dart';
import 'desktop_shell_prefs.dart';
import 'desktop_titlebar.dart';

part 'desktop_shell_groups.dart';
part 'desktop_shell_chrome.dart';

enum DesktopExtraView {
  launcher('发起需求', DesktopGlyph.plus),
  taskBoard('任务看板', DesktopGlyph.listChecks),
  localFiles('本地文件', DesktopGlyph.folderOpen),
  templates('人才市场', DesktopGlyph.store),
  skills('技能', DesktopGlyph.wrench),
  plugins('插件', DesktopGlyph.puzzle),
  automation('定时任务', DesktopGlyph.calendarClock),
  memory('记忆', DesktopGlyph.brainCircuit),
  usage('用量', DesktopGlyph.barChart3);

  const DesktopExtraView(this.label, this.icon);

  final String label;
  final DesktopGlyph icon;
}

final class DesktopShell extends StatefulWidget {
  const DesktopShell({
    super.key,
    required this.data,
    required this.worker,
    required this.busy,
    required this.history,
    required this.actions,
    required this.closeWindow,
    required this.quit,
    required this.theme,
    required this.onTheme,
    required this.onApprovalsChanged,
    this.appVersion = '1.0.0',
    this.window,
  });

  final DesktopData? data;
  final DesktopWorkerState worker;
  final List<DesktopConnectionRecord> history;
  final bool busy;
  final DesktopGatewayActions actions;
  final VoidCallback closeWindow;
  final VoidCallback quit;
  final ThemeMode theme;
  final ValueChanged<ThemeMode> onTheme;
  final ValueChanged<int> onApprovalsChanged;
  final String appVersion;
  final DesktopWindow? window;

  @override
  State<DesktopShell> createState() => DesktopShellState();
}

final class DesktopShellState extends State<DesktopShell> {
  DesktopSection _section = DesktopSection.sessions;
  DesktopExtraView? _extraView;
  DesktopShellPrefs _shellPrefs = const DesktopShellPrefs();
  TaskBoardBadge? _boardBadge;
  Timer? _boardTimer, _badgeDebounce;
  bool _badgePending = false;
  int _boardEpoch = 0;
  bool _readingBadge = false;
  bool _boardForeground = false;
  String? _boardGroup;
  (String, int)? _boardJump;
  String? _launcherBotId;

  String? _activePluginPageKey;
  List<UserPluginModel> _plugins = const [];
  int _memoryPendingCount = 0;
  DesktopActivityCount _botActivity = (pending: 0, running: false);
  DesktopActivityCount _groupActivity = (pending: 0, running: false);
  DesktopRealtimeClient? _activityClient;
  DesktopSessionApprovals? _sessionApprovals;
  DesktopNeedsInputStore? _needsInputStore;
  Timer? _activityTimer;
  Timer? _activityFallback;
  final _dirtyActivity = <DesktopSection>{};
  final _loadingActivity = <DesktopSection>{};
  final _unreadActivity = <DesktopSection>{};
  DesktopEntry? _newSession;
  DesktopEntry? _inspection;
  var _log = false;
  var _collapsed = false;
  var _needsInputOpen = false;
  var _approvals = 0;
  var _dialogOpen = false;
  double? _inspectorWidth;
  final _visited = <DesktopSection>{};
  var _reloadNonce = 0;
  var _systemSection = DesktopSystemSection.overview;
  var _systemSectionNonce = 0;
  var _checkUpdateNonce = 0;
  late final PluginHostController _pluginHost;

  bool get _hasDrawer => _log || _inspection != null;
  void _updateView(VoidCallback change) => setState(change);
  @override
  void initState() {
    super.initState();
    _shellPrefs = DesktopShellPrefs.loadFromWindow(widget.window);
    _pluginHost = PluginHostController(
      onOpenPagePanel: (pluginId, panelId) =>
          _selectPluginPage(makePluginPanelSlotKey(pluginId, panelId)),
    );
    _pluginHost.addListener(_onPluginHostChanged);
    _pluginHost.attachData(widget.data);
    widget.window?.addListener(_windowChanged);
    _syncBoardTimer();
    _bindActivity();
    _syncPluginWorkspaceState();
    _syncAccountProfileCache();
    unawaited(_syncCapabilityBadges());
  }

  @override
  void dispose() {
    widget.window?.removeListener(_windowChanged);
    _boardTimer?.cancel();
    _badgeDebounce?.cancel();
    _badgePending = false;
    _boardEpoch++;
    _sessionApprovals?.dispose();
    _needsInputStore?.dispose();
    _activityTimer?.cancel();
    _activityFallback?.cancel();
    unawaited(_activityClient?.dispose());
    _pluginHost.removeListener(_onPluginHostChanged);
    _pluginHost.dispose();
    super.dispose();
  }

  void _windowChanged() {
    final fg = widget.window?.foreground ?? true;
    if (!mounted || _boardForeground == fg) return;
    _syncBoardTimer();
    _needsInputStore?.onForegroundChanged(fg);
    _syncPluginWorkspaceState();
    setState(() {});
  }

  void _syncBoardTimer() {
    _boardTimer?.cancel();
    _badgeDebounce?.cancel();
    _badgePending = false;
    _boardEpoch++;
    _readingBadge = false;
    _boardForeground = widget.window?.foreground ?? true;
    if (widget.data == null || !_boardForeground) return;
    _readBadge();
    _scheduleBadgePoll();
  }

  void _queueBoardBadge() {
    if (!_boardForeground || _badgeDebounce?.isActive == true) return;
    _badgeDebounce = Timer(const Duration(milliseconds: 250), _readBadge);
  }

  void _scheduleBadgePoll() {
    _boardTimer?.cancel();
    if (!_boardForeground || widget.data == null) return;
    _boardTimer = Timer.periodic(
      Duration(
        seconds: _activityClient?.status == DesktopRealtimeStatus.connected
            ? 30
            : 10,
      ),
      (_) => _readBadge(),
    );
  }

  Future<void> _readBadge() async {
    final data = widget.data;
    if (!mounted || data == null || !_boardForeground) return;
    if (_readingBadge) {
      _badgePending = true;
      return;
    }
    _readingBadge = true;
    final ticket = _boardEpoch;
    try {
      final badge = await data.taskBoardBadge();
      if (!mounted || ticket != _boardEpoch) return;
      final old = _boardBadge;
      if (old != null &&
          old.attention == badge.attention &&
          old.running == badge.running &&
          old.todayDone == badge.todayDone &&
          old.todayTotal == badge.todayTotal &&
          old.byGroup.length == badge.byGroup.length &&
          badge.byGroup.entries.every(
            (entry) =>
                old.byGroup[entry.key]?.attention == entry.value.attention &&
                old.byGroup[entry.key]?.running == entry.value.running,
          )) {
        return;
      }
      setState(() => _boardBadge = badge);
    } on Exception {
      return;
    } finally {
      if (mounted && ticket == _boardEpoch) {
        _readingBadge = false;
        if (_badgePending) {
          _badgePending = false;
          unawaited(_readBadge());
        }
      }
    }
  }

  void _updateShellPrefs(DesktopShellPrefs next) {
    if (mounted) {
      setState(() => _shellPrefs = next);
    } else {
      _shellPrefs = next;
    }
    next.saveToWindow(widget.window);
  }

  void _toggleNavGroup(String groupId) {
    _updateShellPrefs(
      _shellPrefs.withGroupCollapsed(
        groupId,
        !_shellPrefs.isGroupCollapsed(groupId),
      ),
    );
  }

  void _autoExpandGroupForSection(DesktopSection section) {
    final groupId = switch (section) {
      DesktopSection.providers => 'capabilities',
      DesktopSection.system => 'monitoring',
      _ => null,
    };
    if (groupId != null && _shellPrefs.isGroupCollapsed(groupId)) {
      _updateShellPrefs(_shellPrefs.withGroupCollapsed(groupId, false));
    }
  }

  void _autoExpandGroupForExtra(DesktopExtraView view) {
    final groupId = switch (view) {
      DesktopExtraView.launcher ||
      DesktopExtraView.taskBoard ||
      DesktopExtraView.localFiles => null,
      DesktopExtraView.usage => 'monitoring',
      _ => 'capabilities',
    };
    if (groupId != null && _shellPrefs.isGroupCollapsed(groupId)) {
      _updateShellPrefs(_shellPrefs.withGroupCollapsed(groupId, false));
    }
  }

  String? _currentDirectoryViewKey() {
    if (_activePluginPageKey != null) return null;
    if (_extraView == DesktopExtraView.localFiles) return 'localFiles';
    if (_extraView != null) return null;
    return switch (_section) {
      DesktopSection.sessions => 'sessions',
      DesktopSection.bots => 'bots',
      DesktopSection.groups => 'botgroups',
      _ => null,
    };
  }

  void _toggleCurrentDirectory() {
    final key = _currentDirectoryViewKey();
    if (key == null) return;
    _updateShellPrefs(
      _shellPrefs.withDirectoryCollapsed(
        key,
        !_shellPrefs.isDirectoryCollapsed(key),
      ),
    );
  }

  void _bindActivity() {
    _sessionApprovals?.dispose();
    _sessionApprovals = null;
    _needsInputStore?.dispose();
    _needsInputStore = null;
    _activityTimer?.cancel();
    _activityFallback?.cancel();
    unawaited(_activityClient?.dispose());
    _activityClient = null;
    _dirtyActivity.clear();
    _loadingActivity.clear();
    _unreadActivity.clear();
    _botActivity = _groupActivity = (pending: 0, running: false);
    final data = widget.data;
    if (data == null) return;
    final client = _activityClient = DesktopRealtimeClient(data.endpoint);
    final store = _needsInputStore =
        DesktopNeedsInputStore(
          data: data,
          onCountChanged: (count) {
            if (!mounted || client != _activityClient) return;
            setState(() => _approvals = count);
            widget.onApprovalsChanged(count);
          },
        )..addListener(() {
          if (mounted && client == _activityClient) setState(() {});
        });
    store.bindRealtime(client);
    _sessionApprovals = DesktopSessionApprovals(data, client, (_) {
      if (!mounted || client != _activityClient) return;
      // 同步重绘会话页审批跳转条，避免受 store.refresh() 3s 节流导致旧状态滞留。
      setState(() {});
      unawaited(store.refresh());
    });
    if (_resolvePluginActiveView() != 'sessions') {
      _sessionApprovals!.reconcile();
    }
    client.statuses.listen((_) {
      if (mounted && client == _activityClient) _scheduleBadgePoll();
    });
    client.events.listen((event) {
      if (!mounted || client != _activityClient) return;
      if (event is BotGroupUpdateEvent && event.affectsBoard) {
        _queueBoardBadge();
      }
      final section = switch (event) {
        TaskBotUpdateEvent() => DesktopSection.bots,
        BotGroupUpdateEvent() => DesktopSection.groups,
        _ => null,
      };
      if (section != null) {
        if (_resolvePluginActiveView() !=
                (section == DesktopSection.bots ? 'bots' : 'botgroups') &&
            _unreadActivity.add(section)) {
          setState(() {});
        }
        _queueActivity(section);
      } else if (event is ConsoleSnapshotEvent) {
        _queueActivity();
        unawaited(store.refresh());
      }
    });
    client.connect();
    _queueActivity();
    unawaited(store.refresh(force: true));
    _activityFallback = Timer.periodic(const Duration(seconds: 15), (_) {
      if (client.status != DesktopRealtimeStatus.connected &&
          (widget.window?.foreground ?? true)) {
        _queueActivity();
        _sessionApprovals?.reconcile();
        unawaited(store.refresh());
      }
    });
  }

  void _queueActivity([DesktopSection? section]) {
    if (section == null) {
      _dirtyActivity.addAll([DesktopSection.bots, DesktopSection.groups]);
    } else {
      _dirtyActivity.add(section);
    }
    if (_activityTimer?.isActive == true) return;
    _activityTimer = Timer(const Duration(milliseconds: 350), () {
      for (final target in _dirtyActivity.toList()) {
        if (_loadingActivity.add(target)) {
          _dirtyActivity.remove(target);
          unawaited(_refreshActivity(target));
        }
      }
    });
  }

  Future<void> _refreshActivity(DesktopSection section) async {
    final data = widget.data;
    if (data == null) return;
    try {
      if (section == DesktopSection.bots) {
        final bots = await desktopActivityBots(data);
        final activity = (
          pending: bots.fold<int>(
            0,
            (sum, bot) => sum + desktopBotPending(bot),
          ),
          running: bots.any((bot) => bot.isRunning),
        );
        if (mounted && data == widget.data && activity != _botActivity) {
          setState(() => _botActivity = activity);
        }
      } else {
        final activity = await desktopGroupActivity(data);
        if (mounted && data == widget.data && activity != _groupActivity) {
          setState(() => _groupActivity = activity);
        }
      }
    } catch (_) {
      // 断连时保留上一次计数，避免误清待办。
    } finally {
      if (mounted && data == widget.data) {
        _loadingActivity.remove(section);
        if (_dirtyActivity.contains(section)) _queueActivity(section);
      }
    }
  }

  void _onPluginHostChanged() {
    if (!mounted) return;
    setState(() => _plugins = _pluginHost.plugins);
  }

  String _resolvePluginActiveView() {
    if (_activePluginPageKey != null) return 'plugins';
    final extra = _extraView;
    if (extra != null) return extra.name;
    return switch (_section) {
      DesktopSection.sessions => 'sessions',
      DesktopSection.bots => 'bots',
      DesktopSection.groups => 'botgroups',
      DesktopSection.providers => 'providers',
      DesktopSection.system => 'system',
    };
  }

  void _syncPluginWorkspaceState() {
    _pluginHost.updateWorkspaceState(
      activeView: _resolvePluginActiveView(),
      isVisible: widget.window?.foreground ?? true,
    );
  }

  void _syncAccountProfileCache() {
    final data = widget.data;
    if (data == null) return;
    unawaited(
      DesktopAccountProfileCache.fetch(
        data.api,
        data.endpoint,
      ).then((_) {}, onError: (_) {}),
    );
  }

  Future<void> _syncCapabilityBadges() async {
    final data = widget.data;
    if (data == null) {
      if (mounted && (_plugins.isNotEmpty || _memoryPendingCount != 0)) {
        _pluginHost.setPlugins(const []);
        setState(() {
          _plugins = const [];
          _memoryPendingCount = 0;
          _activePluginPageKey = null;
        });
      }
      return;
    }
    try {
      final results = await Future.wait<Object?>([
        desktopSharedApi(data)
            .fetchUserPlugins(data.endpoint)
            .then<Object?>((r) => r.plugins)
            .catchError((Object _) => null),
        MemoryV2Client(data)
            .listProposals(status: 'pending')
            .then<Object?>((r) => r.length)
            .catchError((Object _) => null),
      ]);
      if (!mounted || !identical(widget.data, data)) return;
      final loadedPlugins = results[0] as List<UserPluginModel>?;
      final pendingCount = results[1] as int?;
      if (loadedPlugins != null) _pluginHost.setPlugins(loadedPlugins);
      setState(() {
        if (loadedPlugins != null) _plugins = loadedPlugins;
        if (pendingCount != null) _memoryPendingCount = pendingCount;
      });
    } catch (_) {}
  }

  @override
  void didUpdateWidget(covariant DesktopShell oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.data != widget.data) _visited.clear();
    if (oldWidget.window != widget.window) {
      oldWidget.window?.removeListener(_windowChanged);
      widget.window?.addListener(_windowChanged);
      _shellPrefs = DesktopShellPrefs.loadFromWindow(widget.window);
    }
    if (oldWidget.window != widget.window || oldWidget.data != widget.data) {
      _boardGroup = null;
      _boardJump = null;
      _launcherBotId = null;
      _boardBadge = null;
      _syncBoardTimer();
    }
    if (!identical(oldWidget.data, widget.data)) {
      _needsInputOpen = false;
      _bindActivity();
      _pluginHost.attachData(widget.data);
      _syncPluginWorkspaceState();
      _syncAccountProfileCache();
      unawaited(_syncCapabilityBadges());
      final hadApprovals = _approvals != 0;
      _newSession = null;
      _inspection = null;
      _approvals = 0;
      if (hadApprovals) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && _approvals == 0) widget.onApprovalsChanged(0);
        });
      }
    }
  }

  void openSystem() => _select(DesktopSection.system);

  void openSystemRuntimeUpdate() {
    _autoExpandGroupForSection(DesktopSection.system);
    setState(() {
      _section = DesktopSection.system;
      _extraView = null;
      _activePluginPageKey = null;
      _systemSection = DesktopSystemSection.runtime;
      _systemSectionNonce++;
      _checkUpdateNonce++;
    });
    _syncPluginWorkspaceState();
  }

  void _reloadWorkspace() {
    setState(() {
      _visited.clear();
      _reloadNonce++;
    });
    unawaited(_syncCapabilityBadges());
    unawaited(_needsInputStore?.refresh(force: true));
    final gateway = DesktopGatewayScope.maybeOf(context);
    if (gateway != null) unawaited(gateway.probeLatencyOnce());
  }

  void _setNeedsInputOpen(bool open) {
    final store = _needsInputStore;
    if (store == null) return;
    if (!open && store.hasResolving) return;
    if (_needsInputOpen == open) return;
    setState(() => _needsInputOpen = open);
    store.setDrawerOpen(open);
  }

  void _toggleNeedsInput() => _setNeedsInputOpen(!_needsInputOpen);

  void openApprovals() {
    if (_needsInputStore != null) {
      _setNeedsInputOpen(true);
      return;
    }
    _select(DesktopSection.sessions);
  }

  void _jumpFromNeedsInput(NeedsInputItemModel item) {
    if (item.domain == 'botgroup' || item.target.groupId != null) {
      final gid = item.target.groupId;
      final seq = item.target.seq;
      if (gid != null && seq != null) _boardJump = (gid, seq);
      _select(DesktopSection.groups);
    } else if (item.domain == 'taskbot' || item.target.botId != null) {
      _select(DesktopSection.bots);
    } else {
      _select(DesktopSection.sessions);
    }
  }

  void showConnectionLog() => setState(() {
    _inspection = null;
    _log = true;
  });

  void _select(DesktopSection section) {
    _autoExpandGroupForSection(section);
    if (_section == section &&
        _extraView == null &&
        _activePluginPageKey == null) {
      return;
    }
    setState(() {
      _section = section;
      _unreadActivity.remove(section);
      _extraView = null;
      _activePluginPageKey = null;
      _inspection = null;
    });
    _syncPluginWorkspaceState();
  }

  void _selectExtra(DesktopExtraView view, {String? groupId}) {
    _autoExpandGroupForExtra(view);
    if (_extraView == view && _activePluginPageKey == null) return;
    setState(() {
      _extraView = view;
      _boardGroup = groupId;
      _activePluginPageKey = null;
      _inspection = null;
      _log = false;
    });
    if (view == DesktopExtraView.memory || view == DesktopExtraView.plugins) {
      unawaited(_syncCapabilityBadges());
    }
    _syncPluginWorkspaceState();
  }

  void _selectPluginPage(String slotKey) {
    if (_activePluginPageKey == slotKey) return;
    setState(() {
      _extraView = null;
      _activePluginPageKey = slotKey;
      _inspection = null;
      _log = false;
    });
    _syncPluginWorkspaceState();
  }

  void _closeDrawer() => setState(() {
    _inspection = null;
    _log = false;
  });

  Future<void> newSession() async {
    final data = widget.data;
    if (data == null) {
      openSystem();
      return;
    }
    setState(() {
      _extraView = DesktopExtraView.launcher;
      _activePluginPageKey = null;
      _inspection = null;
      _log = false;
    });
    _syncPluginWorkspaceState();
  }

  // 状态栏跨越导航、内容和停靠检查器，仍在抽屉与插件遮罩下方。
  Widget _workspaceWithStatusBar({required List<Widget> columns}) {
    return Column(
      children: [
        Expanded(child: Row(children: columns)),
        DesktopQuotaStatusBar(
          data: widget.data,
          connected: widget.data != null && widget.worker.connected,
          foreground: widget.window?.foreground ?? true,
          visible: _shellPrefs.quotaStatusBarVisible,
          onOpenUsage: () => _selectExtra(DesktopExtraView.usage),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final mac = Theme.of(context).platform == TargetPlatform.macOS;
    final tokens = RcodexDesktopTokens.of(context);
    SingleActivator shortcut(LogicalKeyboardKey key) =>
        SingleActivator(key, meta: mac, control: !mac);
    final contents = PluginHostScope(
      controller: _pluginHost,
      child: CallbackShortcuts(
        bindings: {
          shortcut(LogicalKeyboardKey.keyB): () =>
              setState(() => _collapsed = !_collapsed),
          shortcut(LogicalKeyboardKey.backslash): _toggleCurrentDirectory,
          const SingleActivator(LogicalKeyboardKey.keyI, alt: true):
              _toggleNeedsInput,
          shortcut(LogicalKeyboardKey.keyK): _showCommands,
          shortcut(LogicalKeyboardKey.keyN): newSession,
          shortcut(LogicalKeyboardKey.keyR): _reloadWorkspace,
          shortcut(LogicalKeyboardKey.keyW): widget.closeWindow,
          shortcut(LogicalKeyboardKey.keyQ): widget.quit,
          shortcut(LogicalKeyboardKey.comma): openSystem,
          if (_hasDrawer && !_needsInputOpen)
            const SingleActivator(LogicalKeyboardKey.escape): _closeDrawer,
        },
        child: Focus(
          autofocus: true,
          child: Scaffold(
            body: LayoutBuilder(
              builder: (context, constraints) {
                final width = constraints.maxWidth;
                final docked = _hasDrawer && width >= 1440;
                final inspectorWidth =
                    (_inspectorWidth ??
                            (width >= DesktopMetrics.wide ? 420.0 : 400.0))
                        .clamp(
                          360.0,
                          math.max(
                            400.0,
                            width - DesktopMetrics.navigationCompact - 920.0,
                          ),
                        )
                        .toDouble();
                final expanded =
                    !_collapsed &&
                    width >= 1024 &&
                    (!docked ||
                        width - inspectorWidth - DesktopMetrics.navigation >=
                            900);
                final content = _content(width);
                final inspector = _hasDrawer
                    ? DesktopDrawerFocus(
                        onClose: _closeDrawer,
                        child: _drawer(),
                      )
                    : null;
                final gateway = DesktopGatewayScope.maybeOf(context);
                return Column(
                  children: [
                    DesktopTitlebar(
                      window: widget.window,
                      worker: widget.worker,
                      approvals: _approvals,
                      busy: widget.busy,
                      appVersion: widget.appVersion,
                      openSystem: openSystem,
                      onReload: _reloadWorkspace,
                      onCheckUpdates: openSystemRuntimeUpdate,
                      onQuit: widget.quit,
                      close: widget.closeWindow,
                      gatewayActions: widget.actions,
                    ),
                    Expanded(
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          _workspaceWithStatusBar(
                            columns: [
                              SizedBox(
                                width: expanded
                                    ? DesktopMetrics.navigation
                                    : DesktopMetrics.navigationCompact,
                                child: DesktopShellNavigation(
                                  expanded: expanded,
                                  mac: mac,
                                  groups: _buildNavGroups(),
                                  collapsedGroups:
                                      _shellPrefs.sidebarCollapsedGroups,
                                  onToggleGroup: _toggleNavGroup,
                                  onToggleSidebar: () =>
                                      setState(() => _collapsed = !_collapsed),
                                  needsInputTotal:
                                      _needsInputStore?.totalPendingCount ??
                                      _approvals,
                                  needsInputRunning:
                                      _needsInputStore?.runningSummary ?? 0,
                                  needsInputOpen: _needsInputOpen,
                                  onOpenNeedsInput: _toggleNeedsInput,
                                  onLaunch: newSession,
                                  launcherOpen:
                                      _extraView == DesktopExtraView.launcher &&
                                      _activePluginPageKey == null,
                                  data: widget.data,
                                  worker: widget.worker,
                                  theme: widget.theme,
                                  window: widget.window,
                                  quotaStatusBarVisible:
                                      _shellPrefs.quotaStatusBarVisible,
                                  onQuotaStatusBarVisibleChanged: (visible) =>
                                      _updateShellPrefs(
                                        _shellPrefs.withQuotaStatusBarVisible(
                                          visible,
                                        ),
                                      ),
                                  onCommands: _showCommands,
                                  onOpenSystem: openSystem,
                                  onOpenUsage: () =>
                                      _selectExtra(DesktopExtraView.usage),
                                  onTheme: widget.onTheme,
                                ),
                              ),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment:
                                      CrossAxisAlignment.stretch,
                                  children: [
                                    if (gateway != null &&
                                        gateway.isUsingRemoteNode)
                                      _ActiveRemoteNodeBanner(
                                        nodeName: gateway.activeRemoteNodeName,
                                        status: gateway.activeRemoteNodeStatus,
                                        onReturnLocal: () =>
                                            gateway.setActiveRemoteNode(null),
                                      ),
                                    Expanded(
                                      child: KeyedSubtree(
                                        key: ValueKey('content-$_reloadNonce'),
                                        child: content,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              if (docked && inspector != null) ...[
                                DesktopResizeHandle(
                                  onReset: () =>
                                      setState(() => _inspectorWidth = null),
                                  onDelta: (delta) => setState(
                                    () => _inspectorWidth =
                                        (inspectorWidth - delta)
                                            .clamp(
                                              360.0,
                                              math.max(400.0, width - 972),
                                            )
                                            .toDouble(),
                                  ),
                                ),
                                SizedBox(
                                  width: inspectorWidth,
                                  child: inspector,
                                ),
                              ],
                            ],
                          ),
                          if (!docked && inspector != null) ...[
                            ModalBarrier(
                              color: tokens.drawerScrim,
                              dismissible: true,
                              onDismiss: _closeDrawer,
                            ),
                            Align(
                              alignment: Alignment.centerRight,
                              child: SizedBox(
                                width: math.min(400, width),
                                child: inspector,
                              ),
                            ),
                          ],
                          if (_needsInputOpen && _needsInputStore != null)
                            DesktopNeedsInputDrawer(
                              store: _needsInputStore!,
                              onClose: () => _setNeedsInputOpen(false),
                              onJumpToItem: _jumpFromNeedsInput,
                              onOpenTaskBoard: () =>
                                  _selectExtra(DesktopExtraView.taskBoard),
                            ),
                          const PluginHostOverlay(),
                        ],
                      ),
                    ),
                  ],
                );
              },
            ),
          ),
        ),
      ),
    );
    if (!mac || widget.window == null) return contents;
    return PlatformMenuBar(
      menus: [
        PlatformMenu(
          label: 'rCodex-f',
          menus: [
            PlatformMenuItem(
              label: '设置…',
              shortcut: shortcut(LogicalKeyboardKey.comma),
              onSelected: openSystem,
            ),
            PlatformMenuItem(
              label: '退出 rCodex-f',
              shortcut: shortcut(LogicalKeyboardKey.keyQ),
              onSelected: widget.quit,
            ),
          ],
        ),
        PlatformMenu(
          label: '工作区',
          menus: [
            PlatformMenuItem(
              label: '发起需求…',
              shortcut: shortcut(LogicalKeyboardKey.keyN),
              onSelected: newSession,
            ),
            PlatformMenuItem(
              label: '关闭窗口',
              shortcut: shortcut(LogicalKeyboardKey.keyW),
              onSelected: widget.closeWindow,
            ),
          ],
        ),
      ],
      child: contents,
    );
  }
}
