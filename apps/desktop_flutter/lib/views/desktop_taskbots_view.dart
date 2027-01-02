import 'dart:async';

import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/approval_request.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/input_request.dart';
import 'package:rcodex_protocol/models/memory_center.dart';
import 'package:rcodex_protocol/models/message_quote_ref.dart';
import 'package:rcodex_protocol/models/session_attachment.dart';
import 'package:rcodex_protocol/models/taskbot.dart';
import 'package:rcodex_protocol/models/taskbot_worklog.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../gateway/desktop_chat_models.dart';
import '../gateway/desktop_data.dart';
import '../gateway/desktop_realtime.dart';
import 'desktop_approval_bar.dart';
import 'desktop_avatar_resolver.dart';
import 'desktop_composer.dart';
import 'desktop_conversation_activity.dart';
import 'desktop_conversation_takeover.dart';
import 'desktop_conversation_message.dart';
import 'desktop_conversation_support.dart';
import 'desktop_file_preview.dart';
import 'desktop_memory_widgets.dart';
import 'desktop_taskbot_settings.dart';
import 'desktop_taskbot_tags.dart';
import 'desktop_taskbot_companion.dart';
import 'desktop_directory_status.dart';
import 'directory_refresh.dart';
import 'desktop_view_parts.dart';
import 'desktop_workspace_parts.dart'
    show DesktopAskUserCard, desktopRequestError;
import 'local_files/quote_to_chat_store.dart';
import 'shared/message_reedit_controller.dart';
import 'taskbots/model_switch_banner.dart';
import 'taskbots/taskbot_group_dispatch_capsule.dart';
import 'taskbots/taskbot_group_dispatch_dialog.dart';
import 'taskbots/taskbot_group_dispatch_model.dart';
import 'taskbots/taskbot_model_groups_panel.dart';
import 'taskbots/taskbot_project_picker_popover.dart';

import 'desktop_workspace_browser.dart';
import 'templates/save_template_dialog.dart';
part 'desktop_taskbot_header.dart';
part 'desktop_taskbot_row.dart';

enum _TaskBotTab { chat, reports, heartbeat, persona, config }

/// 智能体工作台视图（IF-04）：
/// - 左侧 288px 列表展示 `DesktopBotAvatar` 真实头像与运行/待审状态点；
/// - 右侧提供 Console 对齐的 5 大页签（对话 / 工作日报 / 巡检与定时 / 记忆与人格 / 配置）；
/// - 对话页签集成 9 态伴随头像卡、待确认任务条、实时活动卡、投递回执条与内联审批条；
/// - 接入 `/console-ws` `TaskBotUpdateEvent` 实时刷新，彻底清除占位假日报与假巡检文案。
final class DesktopTaskBotsView extends StatefulWidget {
  const DesktopTaskBotsView({
    super.key,
    required this.data,
    required this.foreground,
    required this.onInspect,
    required this.onSelect,
    this.directoryCollapsed = false,
    this.onToggleDirectory,
    this.onOpenMarketplace,
    this.onOpenBotGroup,
    this.launcherBotId,
    this.onLauncherBotOpened,
  });

  final DesktopData data;
  final bool foreground;
  final ValueChanged<DesktopEntry> onInspect;
  final ValueChanged<DesktopEntry?> onSelect;
  final bool directoryCollapsed;
  final VoidCallback? onToggleDirectory;
  final VoidCallback? onOpenMarketplace;
  final ValueChanged<String>? onOpenBotGroup;
  final String? launcherBotId;
  final VoidCallback? onLauncherBotOpened;

  @override
  State<DesktopTaskBotsView> createState() => _DesktopTaskBotsViewState();
}

class _DesktopTaskBotsViewState extends State<DesktopTaskBotsView> {
  List<TaskBotModel>? _bots;
  TaskBotModel? _selectedBot;
  String? _pendingLauncherBot;
  _TaskBotTab _tab = _TaskBotTab.chat;
  bool _showingModelGroups = false;
  final Map<String, String> _drafts = {};
  int _quoteNonce = 0;
  var _search = '';
  final _searchController = TextEditingController();
  final _searchFocus = FocusNode();
  var _searchFocused = false;
  final _prefs = TaskBotTagPreferences();
  String? _filter;
  final _writers = <String, TaskBotTagWriter>{};

  void _clearWriters() {
    for (final writer in _writers.values) {
      writer.cancelled = true;
    }
    _writers.clear();
  }

  Future<void> _editTags(
    BuildContext anchor,
    TaskBotModel bot,
    List<String> pool,
  ) async {
    final data = widget.data;
    final writer = _writers.putIfAbsent(bot.id, () {
      final editor = TaskBotTagWriter(
        bot.tags,
        (tags) async => (await desktopSharedApi(
          data,
        ).updateTaskBotTags(data.endpoint, bot.id, tags)).tags,
        () {
          if (mounted) {
            desktopToast(context, '保存标签失败，请稍后重试', tone: DesktopTone.danger);
          }
        },
      );
      editor.addListener(() {
        if (!mounted || editor.cancelled) return;
        setState(() {
          _bots = [
            for (final item in _bots!)
              item.id == bot.id ? item.copyWith(tags: editor.value) : item,
          ];
          if (_selectedBot?.id == bot.id) {
            _selectedBot = _selectedBot!.copyWith(tags: editor.value);
          }
        });
      });
      return editor;
    });
    if (!writer.busy) {
      writer.confirmed = bot.tags;
      writer.value = bot.tags;
    }
    await showTaskBotTagPopover(anchor, writer, pool);
  }

  var _loading = false;
  var _reloadPending = false;
  var _failed = false;

  DesktopRealtimeClient? _realtimeClient;
  final _directoryRefresh = DirectoryRefresh<TaskBotUpdateEvent>();
  StreamSubscription<DesktopRealtimeEvent>? _realtimeSub;

  @override
  void initState() {
    super.initState();
    _pendingLauncherBot = widget.launcherBotId;
    _searchFocus.addListener(_onSearchFocusChanged);
    QuoteToChatBus.shared.addListener(_applyPendingQuoteIfReady);
    _prefs.restore().then((_) {
      if (mounted) setState(() {});
    });
    _syncRealtime();
    unawaited(_load());
  }

  void _applyPendingQuoteIfReady() {
    if (!mounted) return;
    final pending = QuoteToChatBus.shared.pending;
    if (pending == null || pending.targetDomain != QuoteTargetDomain.taskbot) {
      return;
    }
    final bot = (_bots ?? const <TaskBotModel>[])
        .where((b) => b.id == pending.targetId)
        .firstOrNull;
    if (bot == null) return;
    final consumed = QuoteToChatBus.shared.consumeFor(
      QuoteTargetDomain.taskbot,
      bot.id,
    );
    if (consumed == null) return;
    setState(() {
      _selectedBot = bot;
      _tab = _TaskBotTab.chat;
      _drafts[bot.id] = appendQuotedPath(_drafts[bot.id] ?? '', consumed.path);
      _quoteNonce += 1;
    });
    QuoteToChatBus.shared.recordTarget(
      RecentChatTarget(
        domain: QuoteTargetDomain.taskbot,
        id: bot.id,
        title: bot.name,
        updatedAt: DateTime.now(),
      ),
    );
    widget.onSelect(_botToEntry(bot));
  }

  void _onSearchFocusChanged() {
    if (mounted && _searchFocused != _searchFocus.hasFocus) {
      setState(() => _searchFocused = _searchFocus.hasFocus);
    }
  }

  @override
  void didUpdateWidget(covariant DesktopTaskBotsView oldWidget) {
    super.didUpdateWidget(oldWidget);
    final endpointChanged =
        oldWidget.data.endpoint.baseUrl != widget.data.endpoint.baseUrl ||
        oldWidget.data.endpoint.token != widget.data.endpoint.token;
    if (endpointChanged ||
        (!oldWidget.foreground &&
            widget.foreground &&
            widget.launcherBotId != null)) {
      _pendingLauncherBot = widget.launcherBotId;
    }
    if (endpointChanged) {
      _clearWriters();
      _bots = null;
      _searchController.clear();
      _search = '';
      _selectedBot = null;
      _filter = null;
      _realtimeSub?.cancel();
      _realtimeSub = null;
      unawaited(_realtimeClient?.dispose());
      _realtimeClient = null;
      _syncRealtime();
      unawaited(_load());
    } else if (oldWidget.foreground != widget.foreground) {
      _syncRealtime();
      if (widget.foreground) {
        _directoryRefresh.schedule(() => _load(silent: true));
      }
    }
  }

  @override
  void dispose() {
    _directoryRefresh.cancel();
    QuoteToChatBus.shared.removeListener(_applyPendingQuoteIfReady);
    _searchFocus.removeListener(_onSearchFocusChanged);
    _searchController.dispose();
    _searchFocus.dispose();
    _clearWriters();
    _realtimeSub?.cancel();
    _realtimeSub = null;
    unawaited(_realtimeClient?.dispose());
    super.dispose();
  }

  void _syncRealtime() {
    _directoryRefresh.cancel();
    if (!widget.foreground) {
      _realtimeSub?.cancel();
      _realtimeSub = null;
      unawaited(_realtimeClient?.dispose());
      _realtimeClient = null;
      return;
    }
    if (_realtimeClient != null) return;
    final client = DesktopRealtimeClient(widget.data.endpoint);
    _realtimeClient = client;
    _realtimeSub = client.events.listen((event) {
      if (!mounted) return;
      if (widget.foreground) {
        _directoryRefresh.schedule(() => _load(silent: true), event);
      }
    });
    client.connect();
  }

  DesktopEntry _botToEntry(TaskBotModel bot) => DesktopEntry(
    id: bot.id,
    title: bot.name,
    subtitle: bot.description,
    workspace: bot.workspacePath,
    canSend: bot.enabled,
    running: bot.isRunning,
    badge: bot.needsAttention
        ? '待确认'
        : bot.isRunning
        ? '运行中'
        : !bot.enabled
        ? '已停用'
        : null,
    tone: bot.needsAttention
        ? DesktopTone.warning
        : bot.isRunning
        ? DesktopTone.info
        : DesktopTone.neutral,
  );

  Map<String, String>? get _authHeaders {
    final token = widget.data.endpoint.token.trim();
    if (token.isEmpty) return null;
    return {'Authorization': 'Bearer $token'};
  }

  Future<void> _load({bool silent = false}) async {
    if (_loading) {
      _reloadPending = true;
      return;
    }
    if (!silent) {
      setState(() {
        _loading = true;
        _failed = false;
      });
    } else {
      _loading = true;
    }
    try {
      final data = widget.data;
      final revisions = {
        for (final entry in _writers.entries) entry.key: entry.value.revision,
      };
      final loaded = await desktopActivityBots(data);
      if (!mounted || data != widget.data) return;
      final bots = [
        for (final item in loaded)
          if (_writers[item.id] case final writer?
              when writer.busy || revisions[item.id] != writer.revision)
            item.copyWith(tags: writer.value)
          else
            item,
      ];
      final currentId = _pendingLauncherBot ?? _selectedBot?.id;
      final selected =
          bots.where((b) => b.id == currentId).firstOrNull ?? bots.firstOrNull;
      setState(() {
        _bots = bots;
        _selectedBot = selected;
        if (_pendingLauncherBot != null) {
          _pendingLauncherBot = null;
          _tab = _TaskBotTab.chat;
          _showingModelGroups = false;
          widget.onLauncherBotOpened?.call();
        }
        _failed = false;
      });
      widget.onSelect(selected == null ? null : _botToEntry(selected));
      _applyPendingQuoteIfReady();
    } catch (_) {
      if (mounted && (!silent || _bots == null || _bots!.isEmpty)) {
        setState(() => _failed = true);
        if (!silent && _bots?.isNotEmpty == true) {
          desktopToast(context, '智能体刷新失败，已保留原列表', atTop: true);
        }
      }
    } finally {
      if (mounted) {
        setState(() => _loading = false);
        if (_reloadPending) {
          _reloadPending = false;
          unawaited(_load(silent: true));
        }
      } else {
        _loading = false;
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final all = _bots ?? const <TaskBotModel>[];
    final pool = taskBotTagPool(all);
    final filter = pool.contains(_filter) || (_filter == '' && pool.isNotEmpty)
        ? _filter
        : null;
    final bots = all
        .where((bot) => matchesTaskBot(bot, _search, filter))
        .toList();
    final rows = <Object>[];
    if (pool.isEmpty || !_prefs.grouped) {
      rows.addAll(bots);
    } else {
      for (final group in taskBotGroups(bots, pool).entries) {
        final closed = _search.isEmpty && _prefs.collapsed.contains(group.key);
        rows.add(
          TaskBotGroupHeader(
            items: group.value,
            closed: closed,
            toggle: () {
              setState(() {
                if (!_prefs.collapsed.remove(group.key)) {
                  _prefs.collapsed.add(group.key);
                }
              });
              _prefs.save();
            },
          ),
        );
        if (!closed) rows.addAll(group.value);
      }
    }
    final selectedBot = _selectedBot;
    final selectedEntry = selectedBot == null ? null : _botToEntry(selectedBot);

    return Row(
      children: [
        if (widget.directoryCollapsed && widget.onToggleDirectory != null)
          DesktopCollapsedRail(widget.onToggleDirectory!)
        else
          DesktopDirectoryRailShell(
            compactChild: const SizedBox.shrink(),
            searchFocused: _searchFocused,
            header: Row(
              children: [
                const Expanded(
                  child: Text(
                    '智能体',
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
                  ),
                ),
                DesktopIconAction(
                  _prefs.grouped
                      ? DesktopGlyph.listChevronsDownUp
                      : DesktopGlyph.layers,
                  _prefs.grouped ? '切换为按活跃' : '切换为按分组',
                  () {
                    setState(() => _prefs.grouped = !_prefs.grouped);
                    _prefs.save();
                  },
                ),
                if (widget.onToggleDirectory != null)
                  DesktopTrailDirectoryToggle(
                    collapsed: widget.directoryCollapsed,
                    onToggle: widget.onToggleDirectory!,
                  ),
              ],
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(10, 0, 10, 8),
                  child: Row(
                    children: [
                      Expanded(
                        child: DesktopSearchInput(
                          controller: _searchController,
                          suffixIcon: _searchController.text.isEmpty
                              ? null
                              : DesktopIconAction(
                                  DesktopGlyph.close,
                                  '清除搜索',
                                  () {
                                    _searchController.clear();
                                    setState(() => _search = '');
                                    _searchFocus.requestFocus();
                                  },
                                ),
                          focusNode: _searchFocus,
                          hintText: '搜索名称、职责或标签…',
                          onChanged: (value) => setState(
                            () => _search = value.trim().toLowerCase(),
                          ),
                        ),
                      ),
                      DesktopIconAction(
                        DesktopGlyph.slidersHorizontal,
                        '模型组管理',
                        () => setState(
                          () => _showingModelGroups = !_showingModelGroups,
                        ),
                      ),
                      DesktopIconAction(
                        DesktopGlyph.refresh,
                        '刷新',
                        () => unawaited(_load()),
                      ),
                    ],
                  ),
                ),
                if (pool.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(10, 0, 10, 8),
                    child: TaskBotTagFilter(
                      pool: pool,
                      value: filter,
                      onChanged: (tag) => setState(() => _filter = tag),
                    ),
                  ),
                Expanded(
                  child: all.isEmpty && _loading
                      ? const Center(child: DesktopSpinner(size: 18))
                      : all.isEmpty && _failed
                      ? DesktopEmpty(
                          '无法加载智能体',
                          action: DesktopButton(
                            onPressed: () => _load(),
                            child: const Text('重试'),
                          ),
                        )
                      : all.isEmpty
                      ? const DesktopEmpty('暂无智能体')
                      : bots.isEmpty
                      ? DesktopEmpty(
                          '没有匹配的智能体',
                          action: DesktopButton(
                            onPressed: () {
                              setState(() {
                                _searchController.clear();
                                _filter = null;
                                _search = '';
                              });
                              _searchFocus.requestFocus();
                            },
                            child: const Text('清除筛选'),
                          ),
                        )
                      : ListView.builder(
                          primary: false,
                          padding: const EdgeInsets.fromLTRB(8, 0, 8, 12),
                          itemCount: rows.length,
                          itemBuilder: (context, index) {
                            final row = rows[index];
                            if (row is Widget) return row;
                            final item = row as TaskBotModel;
                            final selected = item.id == selectedBot?.id;
                            return _BotListTile(
                              bot: item,
                              selected: selected,
                              endpoint: widget.data.endpoint,
                              headers: _authHeaders,
                              onTap: () {
                                QuoteToChatBus.shared.recordTarget(
                                  RecentChatTarget(
                                    domain: QuoteTargetDomain.taskbot,
                                    id: item.id,
                                    title: item.name,
                                    updatedAt: DateTime.now(),
                                  ),
                                );
                                setState(() {
                                  _showingModelGroups = false;
                                  _selectedBot = item;
                                });
                                widget.onSelect(_botToEntry(item));
                                _applyPendingQuoteIfReady();
                              },
                            );
                          },
                        ),
                ),
              ],
            ),
          ),
        if (!widget.directoryCollapsed)
          VerticalDivider(color: tokens.drawerHairline, width: 1),
        Expanded(
          child: _showingModelGroups
              ? TaskBotModelGroupsPanel(
                  data: widget.data,
                  bots: _bots ?? const [],
                  onBack: () => setState(() => _showingModelGroups = false),
                  onBotsChanged: () => unawaited(_load(silent: true)),
                )
              : selectedBot == null || selectedEntry == null
              ? DesktopDirectoryStatus(
                  loading: all.isEmpty && _loading,
                  failed: _failed,
                  empty: '暂无智能体',
                  action: widget.onOpenMarketplace == null ? '刷新' : '逛人才市场',
                  onAction: widget.onOpenMarketplace ?? () => _load(),
                  onRetry: () => _load(),
                )
              : Column(
                  children: [
                    _TaskBotHeader(
                      bot: selectedBot,
                      tab: _tab,
                      foreground: widget.foreground,
                      data: widget.data,
                      headers: _authHeaders,
                      onTabChanged: (next) => setState(() => _tab = next),

                      onEditTags: (anchor) =>
                          _editTags(anchor, selectedBot, pool),
                      onInspect: () => widget.onInspect(selectedEntry),
                    ),
                    const Divider(),
                    Expanded(
                      child: switch (_tab) {
                        _TaskBotTab.chat => _TaskBotChatPane(
                          key: ValueKey((
                            widget.data,
                            selectedBot.id,
                            _quoteNonce,
                          )),
                          data: widget.data,
                          bot: selectedBot,
                          foreground: widget.foreground,
                          initialDraft: _drafts[selectedBot.id],
                          onOpenBotGroup: widget.onOpenBotGroup,
                          onDraftChanged: (draft) {
                            if (draft.isEmpty) {
                              _drafts.remove(selectedBot.id);
                            } else {
                              _drafts[selectedBot.id] = draft;
                            }
                          },
                          onInspect: () => widget.onInspect(selectedEntry),
                          onBotChanged: () => unawaited(_load(silent: true)),
                        ),
                        _TaskBotTab.reports => _TaskBotWorklogPane(
                          key: ValueKey('bot-reports-${selectedBot.id}'),
                          data: widget.data,
                          bot: selectedBot,
                        ),
                        _TaskBotTab.heartbeat => _TaskBotHeartbeatPane(
                          key: ValueKey('bot-heartbeat-${selectedBot.id}'),
                          data: widget.data,
                          bot: selectedBot,
                          onUpdated: () => unawaited(_load(silent: true)),
                        ),
                        _TaskBotTab.persona => _TaskBotPersonaMemoryPane(
                          key: ValueKey('bot-persona-${selectedBot.id}'),
                          data: widget.data,
                          bot: selectedBot,
                        ),
                        _TaskBotTab.config => DesktopTaskBotSettings(
                          tagPool: pool,
                          key: ValueKey((widget.data.endpoint, selectedBot.id)),
                          data: widget.data,
                          bot: selectedBot,
                          recentWorkspaces: (_bots ?? const <TaskBotModel>[])
                              .map((bot) => bot.workspacePath?.trim())
                              .whereType<String>()
                              .where((path) => path.isNotEmpty)
                              .toSet()
                              .take(8)
                              .toList(),
                          onUpdated: () => unawaited(_load(silent: true)),
                          onDeleted: () {
                            setState(() => _tab = _TaskBotTab.chat);
                            unawaited(_load(silent: true));
                          },
                        ),
                      },
                    ),
                  ],
                ),
        ),
      ],
    );
  }
}

/// 智能体对话主区域（IF-04）。
final class _TaskBotChatPane extends StatefulWidget {
  const _TaskBotChatPane({
    super.key,
    required this.data,
    required this.bot,
    required this.foreground,
    required this.onInspect,
    required this.onBotChanged,
    this.initialDraft,
    this.onDraftChanged,
    this.onOpenBotGroup,
  });

  final DesktopData data;
  final TaskBotModel bot;
  final bool foreground;
  final VoidCallback onInspect;
  final VoidCallback onBotChanged;
  final String? initialDraft;
  final ValueChanged<String>? onDraftChanged;
  final ValueChanged<String>? onOpenBotGroup;

  @override
  State<_TaskBotChatPane> createState() => _TaskBotChatPaneState();
}

class _TaskBotChatPaneState extends State<_TaskBotChatPane> {
  late final _processes = TaskBotProcessBook(
    (id, after) => desktopSharedApi(
      widget.data,
    ).fetchTaskBotProcess(widget.data.endpoint, widget.bot.id, id, after),
  );

  Widget _liveProcess(TaskBotLiveActivity activity) {
    final id = activity.processTurnId;
    final fallback = activity.steps.isEmpty
        ? DesktopTaskBotLiveActivityCard(activity: activity)
        : DesktopTraceBlock(
            steps: [
              for (final step in activity.steps)
                DesktopTraceStepData(
                  id: step.id,
                  title: step.title,
                  kind: DesktopTraceStepKind.tool,
                  status: switch (step.status) {
                    'running' => DesktopTraceStepStatus.running,
                    'error' ||
                    'failed' ||
                    'cancelled' ||
                    'declined' => DesktopTraceStepStatus.error,
                    _ => DesktopTraceStepStatus.done,
                  },
                ),
            ],
            expansion: id == null ? null : _processes.turn(id).expansion,
          );
    if (id == null) return fallback;
    return DesktopTurnProcess(
      key: ValueKey(id),
      turn: _processes.turn(id),
      fallback: fallback,
    );
  }

  late final DesktopChatScrollCoordinator _scrollCoordinator =
      DesktopChatScrollCoordinator(
        onShowJumpChanged: (show) {
          if (mounted && show != _showJumpBottom) {
            setState(() => _showJumpBottom = show);
          }
        },
      );
  ScrollController get _scroll => _scrollCoordinator.controller;
  DesktopTaskBotTimelineSnapshot? _snapshot;
  var _loading = false;
  var _failed = false;
  var _showJumpBottom = false;
  String? _busyTaskId;
  String? _busyApprovalId;
  final _approvalDetails = <String, ApprovalRequestModel>{};
  final _loadingApprovalSessions = <String>{};
  String? _busyInputId;
  final _closedInputs = <String>{};
  var _refreshQueued = false;
  TaskBotDeliveryReceipt? _receipt;
  String? _queueErrorNotice;
  Timer? _pollTimer;

  String? _forgetQuery;
  List<MemoryEntrySummaryModel>? _forgetCandidates;
  final _reeditController = MessageReeditController();
  final _dispatchLock = DispatchLockGuard();
  MessageQuoteRef? _draftQuote;
  String _currentDraftText = '';
  String? _prefillText;
  int _prefillNonce = 0;
  bool _showModelSwitchBanner = false;
  String _observedModelKey = '';
  bool _switchingProject = false;

  String _modelKeyOf(TaskBotModel bot) =>
      '${bot.provider}|${bot.providerConfigId ?? ''}|${bot.model ?? ''}';

  void _onReeditChanged() {
    if (mounted) setState(() {});
  }

  Future<void> _selectProjectPath(String? nextPath) async {
    if (_switchingProject) return;
    setState(() => _switchingProject = true);
    try {
      await desktopSharedApi(
        widget.data,
      ).updateTaskBotSettings(widget.data.endpoint, widget.bot.id, {
        'workspacePath': nextPath?.trim().isNotEmpty == true
            ? nextPath!.trim()
            : null,
      });
      if (mounted) widget.onBotChanged();
    } catch (error) {
      if (mounted) desktopToast(context, '切换关联项目失败：$error');
    } finally {
      if (mounted) setState(() => _switchingProject = false);
    }
  }

  Future<void> _cancelDispatchProposal(
    TaskBotGroupDispatchProposal proposal,
  ) async {
    if (proposal.id.isEmpty || !_dispatchLock.tryAcquire(proposal.id)) return;
    try {
      await desktopSharedApi(widget.data).cancelTaskBotGroupDispatchProposal(
        widget.data.endpoint,
        widget.bot.id,
        proposal.id,
        threadId: proposal.sourceThreadId,
      );
      if (mounted) await _load(silent: true);
    } catch (error) {
      if (mounted) desktopToast(context, formatDispatchError(error));
    } finally {
      _dispatchLock.release(proposal.id);
    }
  }

  DesktopRealtimeClient? _realtimeClient;
  StreamSubscription<DesktopRealtimeEvent>? _realtimeSub;
  StreamSubscription<DesktopRealtimeStatus>? _realtimeStatusSub;
  var _realtimeConnected = false;

  @override
  void initState() {
    super.initState();
    _currentDraftText = widget.initialDraft ?? '';
    _observedModelKey = _modelKeyOf(widget.bot);
    _reeditController.addListener(_onReeditChanged);
    _scrollCoordinator.attach();
    _syncPolling();
    _syncRealtime();
    unawaited(_load());
  }

  @override
  void didUpdateWidget(covariant _TaskBotChatPane oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.bot.id != widget.bot.id) {
      _snapshot = null;
      _receipt = null;
      _queueErrorNotice = null;
      _forgetCandidates = null;
      _draftQuote = null;
      _showModelSwitchBanner = false;
      _observedModelKey = _modelKeyOf(widget.bot);
      _currentDraftText = widget.initialDraft ?? '';
      _reeditController.resetForContextChange();
      _scrollCoordinator.reset(stickToBottom: true);
      _showJumpBottom = false;
      unawaited(_load());
    } else {
      final nextModelKey = _modelKeyOf(widget.bot);
      if (nextModelKey != _observedModelKey) {
        _observedModelKey = nextModelKey;
        if (_snapshot?.messages.isNotEmpty == true) {
          _showModelSwitchBanner = true;
        }
      }
      if (oldWidget.foreground != widget.foreground) {
        _syncPolling();
        _syncRealtime();
        if (widget.foreground) unawaited(_load(silent: true));
      }
    }
  }

  @override
  void dispose() {
    _reeditController.removeListener(_onReeditChanged);
    _reeditController.dispose();
    _processes.dispose();
    _scrollCoordinator.dispose();
    _pollTimer?.cancel();
    _realtimeStatusSub?.cancel();
    _realtimeSub?.cancel();
    unawaited(_realtimeClient?.dispose());
    super.dispose();
  }

  void _syncPolling() {
    _pollTimer?.cancel();
    _pollTimer = null;
    // /console-ws 实时通道在线时停止 4s 轮询，仅断连时降级兜底轮询。
    if (!widget.foreground || _realtimeConnected) return;
    _pollTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      if (mounted && widget.foreground && !_realtimeConnected) {
        unawaited(_load(silent: true));
      }
    });
  }

  void _syncRealtime() {
    if (!widget.foreground) {
      _realtimeConnected = false;
      _realtimeStatusSub?.cancel();
      _realtimeStatusSub = null;
      _realtimeSub?.cancel();
      _realtimeSub = null;
      unawaited(_realtimeClient?.dispose());
      _realtimeClient = null;
      return;
    }
    if (_realtimeClient != null) return;
    final client = DesktopRealtimeClient(widget.data.endpoint);
    _realtimeClient = client;
    _realtimeStatusSub = client.statuses.listen((status) {
      if (!mounted) return;
      final nextConnected = status == DesktopRealtimeStatus.connected;
      if (nextConnected == _realtimeConnected) return;
      _realtimeConnected = nextConnected;
      _syncPolling();
      if (nextConnected) {
        unawaited(_load(silent: true));
      }
    });
    _realtimeSub = client.events.listen((event) {
      if (!mounted) return;
      if (event is TaskBotUpdateEvent &&
          (event.botId == null || event.botId == widget.bot.id)) {
        unawaited(_load(silent: true));
      }
    });
    client.connect();
  }

  Future<void> _load({String? older, bool silent = false}) async {
    if (_loading) {
      if (older == null) _refreshQueued = true;
      return;
    }
    _loading = true;
    final previousMaxExtent = _scroll.hasClients
        ? _scroll.position.maxScrollExtent
        : 0.0;
    final previousPixels = _scroll.hasClients ? _scroll.position.pixels : 0.0;
    if (!silent && mounted) setState(() => _failed = false);
    try {
      final snap = await widget.data.taskBotHistoryRich(
        widget.bot.id,
        botName: widget.bot.name,
        botAvatar: widget.bot.avatar,
        older: older,
      );
      if (!mounted) return;
      _syncApprovalDetails(snap.view);
      final liveId = snap.view.liveActivity?.processTurnId;
      if (liveId != null &&
          liveId == _snapshot?.view.liveActivity?.processTurnId) {
        unawaited(_processes.turn(liveId).refresh());
      }
      if (older != null && _snapshot != null) {
        final seen = _snapshot!.messages.map((m) => m.id).toSet();
        final merged = [
          ...snap.messages.where((m) => !seen.contains(m.id)),
          ..._snapshot!.messages,
        ];
        setState(() {
          _snapshot = DesktopTaskBotTimelineSnapshot(
            view: snap.view,
            thread: snap.thread,
            messages: merged,
            older: snap.older,
          );
          _failed = false;
        });
        _scrollCoordinator.preserveOnPrepend(
          () => mounted,
          previousMaxExtent,
          previousPixels,
        );
      } else {
        final prev = _snapshot;
        final reconciled = desktopReconcileRichMessages(prev?.messages, [
          for (final message in snap.messages)
            if (message.taskBotMessage?.processTurnId case final id?)
              message.copyWith(turnId: id)
            else
              message,
        ]);
        final messagesUnchanged =
            prev != null && identical(prev.messages, reconciled);
        final metaUnchanged =
            prev != null &&
            _sameTaskBotViewState(prev.view, snap.view) &&
            prev.older == snap.older;
        if (!messagesUnchanged || !metaUnchanged || _failed) {
          setState(() {
            _snapshot = DesktopTaskBotTimelineSnapshot(
              view: snap.view,
              thread: snap.thread,
              messages: reconciled,
              older: snap.older,
            );
            _failed = false;
          });
        }
        if (!messagesUnchanged && _scrollCoordinator.stickToBottom) {
          _scrollCoordinator.followBottomIfSticking(() => mounted);
        }
      }
    } catch (_) {
      if (mounted && !silent) setState(() => _failed = true);
    } finally {
      _loading = false;
      if (mounted && _refreshQueued) {
        _refreshQueued = false;
        unawaited(_load(silent: true));
      }
    }
  }

  bool _sameTaskBotViewState(
    TaskBotPrimaryChatView left,
    TaskBotPrimaryChatView right,
  ) {
    final la = left.liveActivity;
    final ra = right.liveActivity;
    if (left.thread.status != right.thread.status ||
        !_sameApproval(
          left.thread.pendingApproval,
          right.thread.pendingApproval,
        ) ||
        left.thread.pendingInput?.id != right.thread.pendingInput?.id ||
        left.thread.pendingInput?.status != right.thread.pendingInput?.status ||
        la?.kind != ra?.kind ||
        la?.processTurnId != ra?.processTurnId ||
        la?.taskId != ra?.taskId ||
        la?.status != ra?.status ||
        la?.label != ra?.label ||
        la?.reasoning != ra?.reasoning ||
        la?.preview != ra?.preview ||
        la?.steps.length != ra?.steps.length ||
        (la != null && la.steps.isNotEmpty ? la.steps.last.status : null) !=
            (ra != null && ra.steps.isNotEmpty ? ra.steps.last.status : null) ||
        la?.plan?.completedCount != ra?.plan?.completedCount ||
        la?.plan?.totalCount != ra?.plan?.totalCount ||
        left.activeTasks.length != right.activeTasks.length) {
      return false;
    }
    for (var i = 0; i < left.activeTasks.length; i++) {
      final lt = left.activeTasks[i];
      final rt = right.activeTasks[i];
      if (lt.id != rt.id ||
          lt.status != rt.status ||
          lt.stage != rt.stage ||
          !_sameApproval(lt.pendingApproval, rt.pendingApproval) ||
          lt.pendingInput?.id != rt.pendingInput?.id ||
          lt.pendingInput?.status != rt.pendingInput?.status) {
        return false;
      }
    }
    return true;
  }

  List<
    ({String key, String? taskId, String? taskTitle, InputRequestModel request})
  >
  _collectPendingInputs(TaskBotPrimaryChatView view) {
    final items =
        <
          ({
            String key,
            String? taskId,
            String? taskTitle,
            InputRequestModel request,
          })
        >[];
    final seenIds = <String>{};
    final threadPending = view.thread.pendingInput;
    if (threadPending != null &&
        !_closedInputs.contains(threadPending.id) &&
        (threadPending.status.trim().isEmpty || threadPending.isPending)) {
      seenIds.add(threadPending.id);
      items.add((
        key: 'thread-${threadPending.id}',
        taskId: null,
        taskTitle: null,
        request: threadPending,
      ));
    }
    for (final task in view.activeTasks) {
      final pending = task.pendingInput;
      if (pending == null ||
          _closedInputs.contains(pending.id) ||
          (pending.status.trim().isNotEmpty && !pending.isPending)) {
        continue;
      }
      if (!seenIds.add(pending.id)) continue;
      items.add((
        key: 'task-${task.id}-${pending.id}',
        taskId: task.id,
        taskTitle: task.title,
        request: pending,
      ));
    }
    return items;
  }

  Future<void> _resolveInput(
    ({String key, String? taskId, String? taskTitle, InputRequestModel request})
    item,
    Map<String, List<String>> answers, {
    List<String> skippedQuestionIds = const [],
    bool cancel = false,
  }) async {
    if (_busyInputId != null) throw StateError('请等待上一项回答提交完成');
    setState(() => _busyInputId = item.request.id);
    try {
      final api = desktopSharedApi(widget.data);
      final InputRequestModel result;
      if (item.taskId != null) {
        result = await api.resolveTaskBotTaskInput(
          widget.data.endpoint,
          widget.bot.id,
          item.taskId!,
          item.request.id,
          answers: answers,
          submissionId: item.request.submissionId,
          skippedQuestionIds: skippedQuestionIds,
          cancel: cancel,
        );
      } else {
        result = await api.resolveTaskBotChatInput(
          widget.data.endpoint,
          widget.bot.id,
          item.request.id,
          answers: answers,
          submissionId: item.request.submissionId,
          skippedQuestionIds: skippedQuestionIds,
          cancel: cancel,
        );
      }
      if (!mounted) return;
      if (result.isPending || result.id != item.request.id) {
        throw StateError('提问尚未提交');
      }
      setState(() {
        _closedInputs.add(result.id);
        if (_closedInputs.length > 128) {
          _closedInputs.remove(_closedInputs.first);
        }
      });
      widget.onBotChanged();
      await _load(silent: true);
    } finally {
      if (mounted) setState(() => _busyInputId = null);
    }
  }

  bool _sameApproval(
    TaskBotPendingApproval? left,
    TaskBotPendingApproval? right,
  ) =>
      left?.approvalId == right?.approvalId &&
      left?.reason == right?.reason &&
      left?.requestMethod == right?.requestMethod &&
      left?.riskLevel == right?.riskLevel &&
      left?.summary == right?.summary &&
      left?.command == right?.command &&
      left?.itemId == right?.itemId;

  void _syncApprovalDetails(TaskBotPrimaryChatView view) {
    final pending = [
      view.thread.pendingApproval,
      ...view.activeTasks.map((task) => task.pendingApproval),
    ].whereType<TaskBotPendingApproval>();
    final ids = pending.map((item) => item.approvalId).toSet();
    _approvalDetails.removeWhere((id, _) => !ids.contains(id));
    for (final item in pending.take(8)) {
      if (item.sessionId.isEmpty ||
          item.requestMethod != null ||
          _approvalDetails.containsKey(item.approvalId)) {
        continue;
      }
      if (_loadingApprovalSessions.add(item.sessionId)) {
        unawaited(_fetchApprovalDetails(item.sessionId));
      }
    }
  }

  Future<void> _fetchApprovalDetails(String sessionId) async {
    final data = widget.data;
    try {
      final rows = await data.pendingApprovals(sessionId);
      if (!mounted || data != widget.data) return;
      final view = _snapshot?.view;
      if (view == null) return;
      final ids = {
        view.thread.pendingApproval?.approvalId,
        ...view.activeTasks.map((task) => task.pendingApproval?.approvalId),
      };
      for (final row in rows) {
        if (ids.contains(row.id)) _approvalDetails[row.id] = row;
      }
    } catch (_) {
      // 老网关可能不允许查询关联会话，仍保留对话下发的摘要。
    } finally {
      if (mounted) setState(() => _loadingApprovalSessions.remove(sessionId));
    }
  }

  List<ApprovalRequestModel> _collectPendingApprovals(
    TaskBotPrimaryChatView view,
  ) {
    final list = <String, ApprovalRequestModel>{};
    void add(TaskBotPendingApproval? pending, [String? task]) {
      if (pending == null ||
          pending.approvalId.isEmpty ||
          list.containsKey(pending.approvalId)) {
        return;
      }
      final detail = _approvalDetails[pending.approvalId];
      if (detail == null &&
          _loadingApprovalSessions.contains(pending.sessionId)) {
        return;
      }
      final summary = detail?.summary ?? pending.summary;
      list[pending.approvalId] = ApprovalRequestModel(
        id: pending.approvalId,
        sessionId: pending.sessionId,
        status: 'pending',
        summary: task == null || summary.isEmpty ? summary : '$task · $summary',
        reason: pending.reason ?? detail?.reason ?? '',
        createdAt: pending.createdAt ?? '',
        command: pending.command ?? detail?.command,
        cwd: pending.cwd ?? detail?.cwd,
        requestMethod: pending.requestMethod ?? detail?.requestMethod,
        itemId: pending.itemId ?? detail?.itemId,
        riskLevel: pending.riskLevel ?? detail?.riskLevel,
        rawPermissionMetadata: detail?.permissionMetadata,
      );
    }

    add(view.thread.pendingApproval);
    for (final task in view.activeTasks) {
      add(task.pendingApproval, task.title);
    }
    return list.values.toList(growable: false);
  }

  Future<void> _resolveApproval(
    TaskBotPrimaryChatView view,
    ApprovalRequestModel approval,
    String decision,
  ) async {
    if (_busyApprovalId != null) return;
    setState(() => _busyApprovalId = approval.id);
    try {
      final api = desktopSharedApi(widget.data);
      final task = view.activeTasks
          .where((task) => task.pendingApproval?.approvalId == approval.id)
          .firstOrNull;
      if (approval.isHumanInput) {
        if (decision == 'approved') {
          await desktopTakeOverBrowser(context, widget.data, approval);
        } else {
          await widget.data.resolveApproval(
            approval.sessionId,
            approval.id,
            decision,
          );
        }
      } else if (task != null &&
          view.thread.pendingApproval?.approvalId != approval.id) {
        await api.resolveTaskBotTaskApproval(
          widget.data.endpoint,
          widget.bot.id,
          task.id,
          approval.id,
          decision: decision,
        );
      } else {
        await api.resolveTaskBotChatApproval(
          widget.data.endpoint,
          widget.bot.id,
          approval.id,
          decision: decision,
        );
      }
      if (!mounted) return;
      widget.onBotChanged();
      await _load(silent: true);
    } catch (error) {
      if (mounted) {
        desktopToast(context, '处理审批失败：${desktopRequestError(error)}');
      }
    } finally {
      if (mounted) setState(() => _busyApprovalId = null);
    }
  }

  Future<void> _handleConfirmTask(TaskBotActiveTask task) async {
    setState(() => _busyTaskId = task.id);
    try {
      await desktopSharedApi(
        widget.data,
      ).confirmTaskBotTask(widget.data.endpoint, widget.bot.id, task.id);
      widget.onBotChanged();
      await _load(silent: true);
    } catch (error) {
      if (mounted) desktopToast(context, '确认执行失败：$error');
    } finally {
      if (mounted) setState(() => _busyTaskId = null);
    }
  }

  Future<void> _handleReviseTask(TaskBotActiveTask task) async {
    final controller = TextEditingController();
    final note = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('退回修改方案'),
        content: TextField(
          controller: controller,
          maxLines: 3,
          decoration: const InputDecoration(hintText: '输入希望调整方案的意见…'),
        ),
        actions: [
          DesktopButton(
            kind: DesktopButtonKind.ghost,
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('取消'),
          ),
          DesktopButton(
            kind: DesktopButtonKind.primary,
            onPressed: () => Navigator.of(context).pop(controller.text.trim()),
            child: const Text('提交修改意见'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (note == null || note.isEmpty) return;
    setState(() => _busyTaskId = task.id);
    try {
      await desktopSharedApi(widget.data).reviseTaskBotTask(
        widget.data.endpoint,
        widget.bot.id,
        task.id,
        note: note,
      );
      widget.onBotChanged();
      await _load(silent: true);
    } catch (error) {
      if (mounted) desktopToast(context, '退回修改失败：$error');
    } finally {
      if (mounted) setState(() => _busyTaskId = null);
    }
  }

  Future<void> _handleCancelTask(TaskBotActiveTask task) async {
    setState(() => _busyTaskId = task.id);
    try {
      await desktopSharedApi(
        widget.data,
      ).cancelTaskBotTask(widget.data.endpoint, widget.bot.id, task.id);
      widget.onBotChanged();
      await _load(silent: true);
    } catch (error) {
      if (mounted) desktopToast(context, '取消任务失败：$error');
    } finally {
      if (mounted) setState(() => _busyTaskId = null);
    }
  }

  Future<void> _rememberMessage(DesktopRichMessage m) async {
    final saved = await DesktopChatRememberDialog.show(
      context,
      data: widget.data,
      initialContent: m.text,
      defaultScope: 'bot_global',
    );
    if (saved != null && mounted) {
      desktopToast(context, '已写入智能体长期记忆：${saved.title}');
    }
  }

  Future<bool> _interceptSlashCommand(String text) async {
    final trimmed = text.trim();
    if (trimmed == '/remember' || trimmed.startsWith('/remember ')) {
      final body = trimmed.length > 9 ? trimmed.substring(9).trim() : '';
      final saved = await DesktopChatRememberDialog.show(
        context,
        data: widget.data,
        initialContent: body,
        defaultScope: 'bot_global',
      );
      if (saved != null && mounted) {
        desktopToast(context, '已写入智能体长期记忆：${saved.title}');
      }
      return true;
    }
    if (trimmed == '/forget' || trimmed.startsWith('/forget ')) {
      final query = trimmed.length > 7 ? trimmed.substring(7).trim() : '';
      if (query.isEmpty) {
        desktopToast(context, '请输入关键词，例如：/forget 部署域名');
        return true;
      }
      try {
        final page = await desktopSharedApi(
          widget.data,
        ).fetchMemoryEntries(widget.data.endpoint, query: query, limit: 8);
        if (!mounted) return true;
        setState(() {
          _forgetQuery = query;
          _forgetCandidates = page.items;
        });
      } catch (error) {
        if (mounted) desktopToast(context, '检索记忆失败：$error');
      }
      return true;
    }
    return false;
  }

  Future<void> _sendMessage(
    String text,
    List<PendingSessionAttachmentModel> files,
  ) async {
    setState(() => _queueErrorNotice = null);
    try {
      final api = desktopSharedApi(widget.data);
      final attachments = files.isEmpty
          ? const <SessionAttachmentModel>[]
          : await api.uploadTaskBotAttachments(
              widget.data.endpoint,
              botId: widget.bot.id,
              files: files,
            );
      final quote = _draftQuote;
      final thread = await api.sendTaskBotChatMessage(
        widget.data.endpoint,
        widget.bot.id,
        content: text,
        quote: quote,
        attachments: attachments,
      );
      if (!mounted) return;
      final receipt = resolveTaskBotDeliveryReceipt(
        thread,
        fallbackWaitingApproval: _snapshot?.view.thread.pendingApproval != null,
      );
      setState(() {
        _receipt = receipt;
        _draftQuote = null;
      });
      _reeditController.cancel();
      await _load(silent: true);
    } catch (error) {
      if (!mounted) return;
      if (isTaskBotQueueFullError(error)) {
        setState(() => _queueErrorNotice = '当前排队队列已满，草稿已保留，请等待当前任务完成后重试。');
      } else {
        rethrow;
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final snap = _snapshot;
    final view = snap?.view;
    final turnOwners = <String, String>{};
    for (final msg in snap?.messages ?? const <DesktopRichMessage>[]) {
      final id = msg.taskBotMessage?.processTurnId;
      if (id == null || id == view?.liveActivity?.processTurnId) continue;
      if (msg.taskBotMessage?.role == 'assistant') {
        turnOwners[id] = msg.id;
      } else if (msg.isUser) {
        turnOwners[id] ??= msg.id;
      }
    }
    final mood = resolveTaskBotMood(view);
    final approvals = view == null
        ? const <ApprovalRequestModel>[]
        : _collectPendingApprovals(view);
    final pendingInputs = view == null
        ? const <
            ({
              String key,
              String? taskId,
              String? taskTitle,
              InputRequestModel request,
            })
          >[]
        : _collectPendingInputs(view);
    final awaitingDetails =
        _loadingApprovalSessions.isNotEmpty ||
        (view != null &&
            ((view.thread.status == 'waiting_approval' &&
                    (view.thread.pendingApproval?.approvalId.isEmpty ??
                        true)) ||
                view.activeTasks.any(
                  (task) =>
                      task.status == 'waiting_approval' &&
                      (task.pendingApproval?.approvalId.isEmpty ?? true),
                )));
    final hasDockedTray =
        awaitingDetails ||
        approvals.isNotEmpty ||
        pendingInputs.isNotEmpty ||
        view?.liveActivity != null ||
        _receipt != null ||
        (_forgetCandidates?.isNotEmpty ?? false);

    return LayoutBuilder(
      builder: (context, constraints) {
        final wide = constraints.maxWidth >= 680;
        final headers = widget.data.endpoint.token.trim().isEmpty
            ? null
            : {'Authorization': 'Bearer ${widget.data.endpoint.token.trim()}'};

        return Column(
          children: [
            ModelSwitchBanner(
              visible: _showModelSwitchBanner,
              running: view?.thread.status == 'running' || widget.bot.isRunning,
              onDismiss: () => setState(() => _showModelSwitchBanner = false),
              onStartNewConversation: () => unawaited(() async {
                final ok = await showConfirmNewConversationForModelDialog(
                  context,
                );
                if (!ok || !mounted) return;
                final currentRunning =
                    _snapshot?.view.thread.status == 'running' ||
                    widget.bot.isRunning;
                if (currentRunning) {
                  desktopToast(this.context, '任务运行中，请等待完成后再新开对话');
                  return;
                }
                try {
                  await desktopSharedApi(
                    widget.data,
                  ).clearTaskBotChat(widget.data.endpoint, widget.bot.id);
                  if (!mounted) return;
                  setState(() {
                    _showModelSwitchBanner = false;
                    _snapshot = null;
                    _receipt = null;
                    _draftQuote = null;
                  });
                  _reeditController.resetForContextChange();
                  await _load(silent: true);
                } catch (error) {
                  if (mounted) {
                    desktopToast(
                      this.context,
                      '新开对话失败：${desktopRequestError(error)}',
                    );
                  }
                }
              }()),
            ),
            if (view != null && view.activeTasks.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 8, 20, 0),
                child: DesktopTaskBotPendingTasksBar(
                  tasks: view.activeTasks,
                  busyTaskId: _busyTaskId,
                  onConfirm: (t) => unawaited(_handleConfirmTask(t)),
                  onRevise: (t) => unawaited(_handleReviseTask(t)),
                  onCancel: (t) => unawaited(_handleCancelTask(t)),
                ),
              ),
            Expanded(
              child: Stack(
                children: [
                  snap == null
                      ? (_failed
                            ? DesktopEmpty(
                                '无法加载智能体对话',
                                action: DesktopButton(
                                  onPressed: () => unawaited(_load()),
                                  child: const Text('重试'),
                                ),
                              )
                            : const Center(
                                child: SingleChildScrollView(
                                  primary: false,
                                  child: DesktopLoading(rows: 5),
                                ),
                              ))
                      : Column(
                          children: [
                            if (snap.older != null)
                              Padding(
                                padding: const EdgeInsets.only(top: 8),
                                child: DesktopButton(
                                  height: 26,
                                  onPressed: () =>
                                      unawaited(_load(older: snap.older)),
                                  child: const Text('查看更早消息'),
                                ),
                              ),
                            Expanded(
                              child: snap.messages.isEmpty
                                  ? const DesktopTrailEmptyStage(
                                      child: Text('向智能体发送第一条指令'),
                                    )
                                  : NotificationListener<ScrollNotification>(
                                      onNotification:
                                          _scrollCoordinator.handleNotification,
                                      child: ListView.builder(
                                        controller: _scroll,
                                        padding: EdgeInsets.fromLTRB(
                                          20,
                                          14,
                                          wide ? 176 : 20,
                                          18,
                                        ),
                                        itemCount: snap.messages.length,
                                        itemBuilder: (context, index) {
                                          final msg = snap.messages[index];
                                          final turnId =
                                              msg.taskBotMessage?.processTurnId;
                                          return RepaintBoundary(
                                            key: ValueKey(msg.id),
                                            child: Center(
                                              child: ConstrainedBox(
                                                constraints:
                                                    const BoxConstraints(
                                                      maxWidth: 768,
                                                    ),
                                                child: Column(
                                                  crossAxisAlignment: msg.isUser
                                                      ? CrossAxisAlignment.end
                                                      : CrossAxisAlignment
                                                            .start,
                                                  children: [
                                                    DesktopConversationMessage(
                                                      turnProcess:
                                                          turnId != null &&
                                                              turnOwners[turnId] ==
                                                                  msg.id
                                                          ? DesktopTurnProcess(
                                                              key: ValueKey(
                                                                turnId,
                                                              ),
                                                              turn: _processes
                                                                  .turn(turnId),
                                                              answer: msg.isUser
                                                                  ? null
                                                                  : msg.text,
                                                            )
                                                          : null,
                                                      message:
                                                          msg.quote != null ||
                                                              msg
                                                                      .taskBotMessage
                                                                      ?.quote ==
                                                                  null
                                                          ? msg
                                                          : msg.copyWith(
                                                              quote: msg
                                                                  .taskBotMessage!
                                                                  .quote,
                                                            ),
                                                      endpoint:
                                                          widget.data.endpoint,
                                                      data: widget.data,
                                                      ownerId: widget.bot.id,
                                                      running:
                                                          view?.thread.status ==
                                                              'running' ||
                                                          widget.bot.isRunning,
                                                      onQuoteMessage: (m) => setState(
                                                        () => _draftQuote =
                                                            MessageQuoteRef(
                                                              messageId: m.id,
                                                              senderRole:
                                                                  m.isUser
                                                                  ? 'user'
                                                                  : 'assistant',
                                                              senderName:
                                                                  m.author,
                                                              excerpt:
                                                                  MessageQuoteRef.normalizeExcerpt(
                                                                    m.text,
                                                                  ),
                                                            ),
                                                      ),
                                                      onReeditMessage:
                                                          msg.isUser &&
                                                              msg.text
                                                                  .trim()
                                                                  .isNotEmpty
                                                          ? (m) => unawaited(
                                                              _reeditController.beginReedit(
                                                                messageId: m.id,
                                                                targetText:
                                                                    m.text,
                                                                currentDraft:
                                                                    _currentDraftText,
                                                                running:
                                                                    view?.thread.status ==
                                                                        'running' ||
                                                                    widget
                                                                        .bot
                                                                        .isRunning,
                                                                onConfirmReplace:
                                                                    (
                                                                      r,
                                                                    ) => showConfirmReplaceDraftDialog(
                                                                      context,
                                                                      running:
                                                                          r,
                                                                    ),
                                                                onStop: () =>
                                                                    desktopSharedApi(
                                                                      widget
                                                                          .data,
                                                                    ).interruptTaskBotChat(
                                                                      widget
                                                                          .data
                                                                          .endpoint,
                                                                      widget
                                                                          .bot
                                                                          .id,
                                                                    ),
                                                                onApplyText: (t) {
                                                                  if (!mounted) {
                                                                    return;
                                                                  }
                                                                  setState(() {
                                                                    _prefillText =
                                                                        t;
                                                                    _prefillNonce +=
                                                                        1;
                                                                  });
                                                                },
                                                              ),
                                                            )
                                                          : null,
                                                      onOpenFile:
                                                          (
                                                            href,
                                                            label,
                                                          ) => unawaited(
                                                            desktopOpenTargetFilePreview(
                                                              context,
                                                              data: widget.data,
                                                              section:
                                                                  DesktopSection
                                                                      .bots,
                                                              ownerId:
                                                                  widget.bot.id,
                                                              rawHref: href,
                                                              label: label,
                                                              workspacePath: widget
                                                                  .bot
                                                                  .workspacePath,
                                                              onFallbackInspect:
                                                                  widget
                                                                      .onInspect,
                                                            ),
                                                          ),
                                                      onRemember: (m) =>
                                                          unawaited(
                                                            _rememberMessage(m),
                                                          ),
                                                    ),
                                                    for (final p
                                                        in msg
                                                                .taskBotMessage
                                                                ?.groupDispatches ??
                                                            const <
                                                              TaskBotGroupDispatchProposal
                                                            >[])
                                                      TaskBotGroupDispatchCapsule(
                                                        proposal: p,
                                                        busy: _dispatchLock
                                                            .isLocked(p.id),
                                                        onOpenGroup: widget
                                                            .onOpenBotGroup,
                                                        onCancel: () => unawaited(
                                                          _cancelDispatchProposal(
                                                            p,
                                                          ),
                                                        ),
                                                        onTapSelectGroup: () =>
                                                            unawaited(
                                                              TaskBotGroupDispatchDialog.show(
                                                                context,
                                                                data:
                                                                    widget.data,
                                                                botId: widget
                                                                    .bot
                                                                    .id,
                                                                sourceMessageId:
                                                                    msg.id,
                                                                proposal: p,
                                                                onDispatched: () =>
                                                                    unawaited(
                                                                      _load(
                                                                        silent:
                                                                            true,
                                                                      ),
                                                                    ),
                                                              ),
                                                            ),
                                                      ),
                                                  ],
                                                ),
                                              ),
                                            ),
                                          );
                                        },
                                      ),
                                    ),
                            ),
                          ],
                        ),
                  if (_showJumpBottom)
                    Positioned(
                      right: wide ? 176 : 20,
                      bottom: 12,
                      child: DesktopButton(
                        height: 30,
                        kind: DesktopButtonKind.secondary,
                        onPressed: () =>
                            _scrollCoordinator.scrollToBottom(() => mounted),
                        child: const Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            DesktopIcon(DesktopGlyph.arrowDown, size: 13),
                            SizedBox(width: 4),
                            Text('回到底部'),
                          ],
                        ),
                      ),
                    ),
                  if (wide)
                    Positioned(
                      top: 12,
                      right: 16,
                      child: DesktopTaskBotCompanionCard(
                        botId: widget.bot.id,
                        botName: widget.bot.name,
                        mood: mood,
                        avatar: widget.bot.avatar,
                        endpoint: widget.data.endpoint,
                        imageHeaders: headers,
                        baseUrl: widget.data.endpoint.baseUrl,
                      ),
                    ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 6, 20, 14),
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 768),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (_queueErrorNotice != null)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 6),
                          child: Text(
                            _queueErrorNotice!,
                            style: DesktopType.caption.copyWith(
                              color: tokens
                                  .semantic(DesktopTone.warning)
                                  .foreground,
                            ),
                          ),
                        ),
                      Padding(
                        padding: const EdgeInsets.only(bottom: 6),
                        child: Align(
                          alignment: Alignment.centerLeft,
                          child: TaskBotProjectPickerCapsule(
                            data: widget.data,
                            currentPath: widget.bot.workspacePath,
                            switching: _switchingProject,
                            onSelectPath: _selectProjectPath,
                          ),
                        ),
                      ),
                      DesktopComposer(
                        data: widget.data,
                        initialDraft: widget.initialDraft,
                        prefillText: _prefillText,
                        prefillNonce: _prefillNonce,
                        quote: _draftQuote,
                        onCancelQuote: () => setState(() => _draftQuote = null),
                        reeditActive: _reeditController.isActive,
                        reeditBusy: _reeditController.busy,
                        reeditError: _reeditController.errorMessage,
                        onCancelReedit: () => _reeditController.cancel(
                          onClearText: _reeditController.isActive
                              ? () => setState(() {
                                  _prefillText = '';
                                  _prefillNonce += 1;
                                })
                              : null,
                        ),
                        onDraftChanged: (draft) {
                          _currentDraftText = draft;
                          _reeditController.bumpRevision();
                          _reeditController.clearIfDraftEmpty(draft);
                          widget.onDraftChanged?.call(draft);
                        },
                        running:
                            view?.thread.status == 'running' ||
                            widget.bot.isRunning,
                        dockedTray: hasDockedTray
                            ? ConstrainedBox(
                                constraints: BoxConstraints(
                                  maxHeight: constraints.maxHeight * .45,
                                ),
                                child: SingleChildScrollView(
                                  padding: const EdgeInsets.fromLTRB(
                                    12,
                                    8,
                                    12,
                                    8,
                                  ),
                                  child: Column(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      if (_forgetCandidates != null &&
                                          _forgetCandidates!.isNotEmpty)
                                        DesktopForgetCandidatesCapsule(
                                          data: widget.data,
                                          query: _forgetQuery ?? '',
                                          candidates: _forgetCandidates!,
                                          onDismiss: () => setState(() {
                                            _forgetCandidates = null;
                                            _forgetQuery = null;
                                          }),
                                        ),
                                      if (view?.liveActivity != null)
                                        _liveProcess(view!.liveActivity!),
                                      if (_receipt != null)
                                        DesktopTaskBotDeliveryReceiptBar(
                                          receipt: _receipt!,
                                          onDismiss: () =>
                                              setState(() => _receipt = null),
                                        ),
                                      if (awaitingDetails)
                                        const Padding(
                                          padding: EdgeInsets.all(8),
                                          child: Text('正在同步审批详情…'),
                                        ),
                                      if (approvals.isNotEmpty)
                                        DesktopApprovalBar(
                                          approvals: approvals,
                                          busyApprovalId: _busyApprovalId,
                                          allowAlways: false,
                                          onResolve: (a, d) =>
                                              _resolveApproval(view!, a, d),
                                        ),
                                      for (final input in pendingInputs) ...[
                                        if (input.taskTitle != null &&
                                            input.taskTitle!.isNotEmpty)
                                          Padding(
                                            padding: const EdgeInsets.only(
                                              top: 6,
                                              bottom: 2,
                                            ),
                                            child: Align(
                                              alignment: Alignment.centerLeft,
                                              child: Text(
                                                '任务「${input.taskTitle}」待你回答',
                                                style: DesktopType.micro
                                                    .copyWith(
                                                      color: tokens.textMuted,
                                                    ),
                                              ),
                                            ),
                                          ),
                                        DesktopAskUserCard(
                                          useOptionLabels: true,
                                          key: ValueKey(input.key),
                                          request: input.request,
                                          onSubmit: (answers) =>
                                              _resolveInput(input, answers),
                                          onSubmitExtended:
                                              (answers, skipped) =>
                                                  _resolveInput(
                                                    input,
                                                    answers,
                                                    skippedQuestionIds: skipped,
                                                  ),
                                          onCancel: () => _resolveInput(
                                            input,
                                            const {},
                                            cancel: true,
                                          ),
                                        ),
                                      ],
                                    ],
                                  ),
                                ),
                              )
                            : null,
                        showSessionControls: false,
                        showModelPicker: true,
                        showPermissionPicker: false,
                        hintText: '给 ${widget.bot.name} 发送消息、任务或 /remember…',
                        onInterceptSubmit: _interceptSlashCommand,
                        onInterrupt: () async {
                          await desktopSharedApi(
                            widget.data,
                          ).interruptTaskBotChat(
                            widget.data.endpoint,
                            widget.bot.id,
                          );
                          await _load(silent: true);
                        },
                        onSend: _sendMessage,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
        );
      },
    );
  }
}

/// 智能体工作日报与执行流水页签（真实 `/taskbots/:id/worklogs` 接口）。
final class _TaskBotWorklogPane extends StatefulWidget {
  const _TaskBotWorklogPane({super.key, required this.data, required this.bot});

  final DesktopData data;
  final TaskBotModel bot;

  @override
  State<_TaskBotWorklogPane> createState() => _TaskBotWorklogPaneState();
}

class _TaskBotWorklogPaneState extends State<_TaskBotWorklogPane> {
  TaskBotWorklogsQueryResultModel? _result;
  String? _selectedDate;
  var _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load({String? date}) async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await desktopSharedApi(widget.data).fetchTaskBotWorklogs(
        widget.data.endpoint,
        widget.bot.id,
        date: date ?? _selectedDate,
        limit: 100,
      );
      if (!mounted) return;
      setState(() {
        _result = res;
        _selectedDate = res.date;
      });
    } catch (error) {
      if (mounted) setState(() => _error = '加载工作日报失败：$error');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    if (_loading && _result == null) {
      return const Center(child: DesktopLoading(rows: 5));
    }
    if (_error != null && _result == null) {
      return DesktopEmpty(
        _error!,
        action: DesktopButton(
          onPressed: () => unawaited(_load()),
          child: const Text('重试'),
        ),
      );
    }
    final res = _result!;

    return SingleChildScrollView(
      padding: const EdgeInsets.all(20),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 820),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Text('工作流水 · ${res.date}', style: DesktopType.title),
                  const SizedBox(width: 10),
                  DesktopBadge(
                    '共 ${res.totalCount} 条活动',
                    tone: DesktopTone.neutral,
                  ),
                  const Spacer(),
                  if (res.availableDates.isNotEmpty)
                    Wrap(
                      spacing: 4,
                      children: [
                        for (final d in res.availableDates.take(4))
                          DesktopButton(
                            height: 26,
                            kind: DesktopButtonKind.secondary,
                            selected: d == _selectedDate,
                            onPressed: () => unawaited(_load(date: d)),
                            child: Text(d),
                          ),
                      ],
                    ),
                  const SizedBox(width: 8),
                  DesktopButton(
                    height: 28,
                    kind: DesktopButtonKind.secondary,
                    onPressed: _loading
                        ? null
                        : () => unawaited(_load(date: _selectedDate)),
                    child: const Text('刷新'),
                  ),
                ],
              ),
              const SizedBox(height: 16),
              Text(
                '当日执行流水',
                style: DesktopType.ui.copyWith(fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 8),
              if (res.entries.isEmpty)
                const DesktopCard(
                  padding: EdgeInsets.all(14),
                  child: Text('当天暂无执行记录'),
                )
              else
                DesktopCard(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    children: [
                      for (var i = 0; i < res.entries.length; i++) ...[
                        if (i > 0) Divider(color: tokens.borderSubtle),
                        _WorklogEntryRow(entry: res.entries[i]),
                      ],
                    ],
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

final class _WorklogEntryRow extends StatelessWidget {
  const _WorklogEntryRow({required this.entry});

  final TaskBotWorklogEntryModel entry;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final failed = entry.status == 'failed' || entry.status == 'error';
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          DesktopBadge(
            entry.source,
            tone: failed ? DesktopTone.danger : DesktopTone.neutral,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(entry.summary, style: DesktopType.body),
                if (entry.sourceTitle?.isNotEmpty == true)
                  Text(
                    entry.sourceTitle!,
                    style: DesktopType.micro.copyWith(color: tokens.textMuted),
                  ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Text(
            entry.durationMs != null ? '${entry.durationMs}ms' : entry.status,
            style: DesktopType.micro.copyWith(color: tokens.textMuted),
          ),
        ],
      ),
    );
  }
}

/// 巡检与定时任务页签（真实 `/taskbots/:id/heartbeat` 接口）。
final class _TaskBotHeartbeatPane extends StatefulWidget {
  const _TaskBotHeartbeatPane({
    super.key,
    required this.data,
    required this.bot,
    required this.onUpdated,
  });

  final DesktopData data;
  final TaskBotModel bot;
  final VoidCallback onUpdated;

  @override
  State<_TaskBotHeartbeatPane> createState() => _TaskBotHeartbeatPaneState();
}

class _TaskBotHeartbeatPaneState extends State<_TaskBotHeartbeatPane> {
  TaskBotHeartbeatView? _view;
  late TaskBotHeartbeatConfig _draft;
  var _loading = true;
  var _saving = false;
  var _runningNow = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _draft = widget.bot.heartbeat ?? const TaskBotHeartbeatConfig();
    unawaited(_load());
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final view = await desktopSharedApi(
        widget.data,
      ).fetchTaskBotHeartbeat(widget.data.endpoint, widget.bot.id);
      if (!mounted) return;
      setState(() {
        _view = view;
        _draft = view.heartbeat;
      });
    } catch (error) {
      if (mounted) setState(() => _error = '加载巡检状态失败：$error');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _save() async {
    if (_saving) return;
    setState(() => _saving = true);
    try {
      await desktopSharedApi(
        widget.data,
      ).updateTaskBotHeartbeat(widget.data.endpoint, widget.bot.id, _draft);
      widget.onUpdated();
      await _load();
      if (mounted) desktopToast(context, '巡检配置已保存');
    } catch (error) {
      if (mounted) desktopToast(context, '保存巡检配置失败：$error');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _runNow() async {
    if (_runningNow) return;
    setState(() => _runningNow = true);
    try {
      final view = await desktopSharedApi(
        widget.data,
      ).runTaskBotHeartbeatNow(widget.data.endpoint, widget.bot.id);
      if (!mounted) return;
      setState(() => _view = view);
      widget.onUpdated();
      desktopToast(context, '已触发一次主动巡检');
    } catch (error) {
      if (mounted) desktopToast(context, '触发巡检失败：$error');
    } finally {
      if (mounted) setState(() => _runningNow = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    if (_loading && _view == null) {
      return const Center(child: DesktopLoading(rows: 4));
    }
    if (_error != null && _view == null) {
      return DesktopEmpty(
        _error!,
        action: DesktopButton(
          onPressed: () => unawaited(_load()),
          child: const Text('重试'),
        ),
      );
    }
    final state = _view?.state ?? const TaskBotHeartbeatState();

    return SingleChildScrollView(
      padding: const EdgeInsets.all(20),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 780),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              DesktopCard(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text(
                                '自动巡检（Heartbeat）',
                                style: DesktopType.title,
                              ),
                              const SizedBox(height: 2),
                              Text(
                                state.lastRunAt != null
                                    ? '最近运行：${state.lastRunAt} · 结果：${state.lastOutcome ?? '正常'}'
                                    : '尚未执行巡检',
                                style: DesktopType.caption.copyWith(
                                  color: tokens.textMuted,
                                ),
                              ),
                            ],
                          ),
                        ),
                        DesktopSwitch(
                          value: _draft.enabled,
                          onChanged: (next) => setState(
                            () => _draft = TaskBotHeartbeatConfig(
                              enabled: next,
                              everyMinutes: _draft.everyMinutes,
                              activeHours: _draft.activeHours,
                              suppressOk: _draft.suppressOk,
                              skipWhenBusy: _draft.skipWhenBusy,
                              notifyOnAlert: _draft.notifyOnAlert,
                              model: _draft.model,
                              maxConsecutiveFailures:
                                  _draft.maxConsecutiveFailures,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        const Text('巡检周期：', style: DesktopType.caption),
                        for (final mins in const [15, 30, 60, 120])
                          DesktopButton(
                            height: 26,
                            kind: DesktopButtonKind.secondary,
                            selected: _draft.everyMinutes == mins,
                            onPressed: () => setState(
                              () => _draft = TaskBotHeartbeatConfig(
                                enabled: _draft.enabled,
                                everyMinutes: mins,
                                activeHours: _draft.activeHours,
                                suppressOk: _draft.suppressOk,
                                skipWhenBusy: _draft.skipWhenBusy,
                                notifyOnAlert: _draft.notifyOnAlert,
                                model: _draft.model,
                                maxConsecutiveFailures:
                                    _draft.maxConsecutiveFailures,
                              ),
                            ),
                            child: Text('$mins 分钟'),
                          ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.end,
                      children: [
                        DesktopButton(
                          kind: DesktopButtonKind.secondary,
                          onPressed: _runningNow ? null : _runNow,
                          child: Text(_runningNow ? '执行中…' : '立即巡检一次'),
                        ),
                        const SizedBox(width: 8),
                        DesktopButton(
                          kind: DesktopButtonKind.primary,
                          onPressed: _saving ? null : _save,
                          child: Text(_saving ? '保存中…' : '保存配置'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              if (state.recentRuns.isNotEmpty) ...[
                const SizedBox(height: 16),
                Text(
                  '最近巡检记录',
                  style: DesktopType.ui.copyWith(fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 8),
                DesktopCard(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    children: [
                      for (var i = 0; i < state.recentRuns.length; i++) ...[
                        if (i > 0) Divider(color: tokens.borderSubtle),
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 6),
                          child: Row(
                            children: [
                              DesktopBadge(
                                state.recentRuns[i].outcome,
                                tone: state.recentRuns[i].outcome == 'alert'
                                    ? DesktopTone.warning
                                    : DesktopTone.neutral,
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  state.recentRuns[i].summary ?? '巡检完成',
                                  style: DesktopType.body,
                                ),
                              ),
                              Text(
                                state.recentRuns[i].startedAt,
                                style: DesktopType.micro.copyWith(
                                  color: tokens.textMuted,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// 记忆与人格页签（真实 `/taskbots/:id/files` 接口）。
final class _TaskBotPersonaMemoryPane extends StatefulWidget {
  const _TaskBotPersonaMemoryPane({
    super.key,
    required this.data,
    required this.bot,
  });

  final DesktopData data;
  final TaskBotModel bot;

  @override
  State<_TaskBotPersonaMemoryPane> createState() =>
      _TaskBotPersonaMemoryPaneState();
}

class _TaskBotPersonaMemoryPaneState extends State<_TaskBotPersonaMemoryPane> {
  final _identity = TextEditingController();
  final _soul = TextEditingController();
  final _memory = TextEditingController();
  final _heartbeat = TextEditingController();
  String _selectedFile = 'identity';
  TaskBotCoreFiles? _files;
  var _loading = true;
  var _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _identity.dispose();
    _soul.dispose();
    _memory.dispose();
    _heartbeat.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final files = await desktopSharedApi(
        widget.data,
      ).fetchTaskBotCoreFiles(widget.data.endpoint, widget.bot.id);
      if (!mounted) return;
      _identity.text = files.identity;
      _soul.text = files.soul;
      _memory.text = files.memory;
      _heartbeat.text = files.heartbeat;
      setState(() => _files = files);
    } catch (error) {
      if (mounted) setState(() => _error = '加载人格与记忆档案失败：$error');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _save() async {
    if (_saving) return;
    setState(() => _saving = true);
    try {
      await desktopSharedApi(widget.data).saveTaskBotCoreFiles(
        widget.data.endpoint,
        widget.bot.id,
        identity: _identity.text,
        soul: _soul.text,
        memory: _memory.text,
        heartbeat: _heartbeat.text,
      );
      if (mounted) desktopToast(context, '已保存核心档案');
    } catch (error) {
      if (mounted) desktopToast(context, '保存失败：$error');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading && _files == null) {
      return const Center(child: DesktopLoading(rows: 5));
    }
    if (_error != null && _files == null) {
      return DesktopEmpty(
        _error!,
        action: DesktopButton(
          onPressed: () => unawaited(_load()),
          child: const Text('重试'),
        ),
      );
    }
    final activeController = switch (_selectedFile) {
      'soul' => _soul,
      'memory' => _memory,
      'heartbeat' => _heartbeat,
      _ => _identity,
    };

    return Padding(
      padding: const EdgeInsets.all(20),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 820),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  DesktopSegmentedControl<String>(
                    value: _selectedFile,
                    onChanged: (next) => setState(() => _selectedFile = next),
                    options: const [
                      (value: 'identity', label: 'IDENTITY.md', icon: null),
                      (value: 'soul', label: 'SOUL.md', icon: null),
                      (value: 'memory', label: 'MEMORY.md', icon: null),
                      (value: 'heartbeat', label: 'HEARTBEAT.md', icon: null),
                    ],
                  ),
                  const Spacer(),
                  if (_files?.personaState != null) ...[
                    DesktopBadge(
                      '人格完整度 ${_files!.personaState!.completeness}%',
                      tone: DesktopTone.info,
                    ),
                    const SizedBox(width: 8),
                  ],
                  DesktopButton(
                    kind: DesktopButtonKind.primary,
                    onPressed: _saving ? null : _save,
                    child: Text(_saving ? '保存中…' : '保存更改'),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              Expanded(
                child: DesktopCard(
                  padding: const EdgeInsets.all(12),
                  child: TextField(
                    controller: activeController,
                    maxLines: null,
                    expands: true,
                    style: DesktopType.code,
                    decoration: const InputDecoration(
                      border: InputBorder.none,
                      enabledBorder: InputBorder.none,
                      focusedBorder: InputBorder.none,
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
