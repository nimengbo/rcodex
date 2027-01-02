/// 协作群主视图：1:1 组装侧栏、顶栏、交互流看板、消息流、灵动协作胶囊、审批条、@ 提及输入栏与五大右侧抽屉。
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:path/path.dart' as path;
import 'package:path_provider/path_provider.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_protocol/models/botgroup_demand_anchor.dart';
import 'package:rcodex_protocol/models/message_quote_ref.dart';
import 'package:rcodex_protocol/models/task_board.dart';
import 'task_board/task_board_view.dart';
import 'package:rcodex_protocol/models/session_attachment.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';
import 'package:url_launcher/url_launcher.dart';

import '../gateway/desktop_data.dart';
import '../gateway/desktop_needs_input_store.dart';
import '../gateway/desktop_realtime.dart';
import 'botgroups/botgroup_demand_rail.dart';
import 'botgroups/botgroup_feed.dart';
import 'botgroups/botgroup_stream_text.dart';
import 'botgroups/botgroup_git.dart';
import 'botgroups/botgroup_header.dart';
import 'botgroups/botgroup_interaction_flow.dart';
import 'botgroups/botgroup_live_dock.dart';
import 'botgroups/botgroup_mention_composer.dart';
import 'botgroups/botgroup_pending_ask_bar.dart';
import 'botgroups/botgroup_pending_asks_drawer.dart';
import 'botgroups/botgroup_sheets.dart';
import 'botgroups/botgroup_sidebar.dart';
import 'botgroups/botgroup_transfer_dialog.dart';
import 'botgroups/botgroup_ui_helpers.dart' show BotGroupActivityState;
import 'desktop_avatar_resolver.dart';
import 'desktop_file_preview.dart';
import 'desktop_media_preview.dart';
import 'desktop_memory_widgets.dart';
import 'desktop_directory_status.dart';
import 'directory_refresh.dart';
import 'desktop_view_parts.dart';
import 'desktop_workspace_parts.dart' show DesktopAskUserCard;
import 'local_files/quote_to_chat_store.dart';
import 'shared/message_reedit_controller.dart';

part 'botgroups/botgroup_html_dialog.dart';

const _maxFollowingMessages = 300;

enum _BotGroupDrawerKind {
  board,
  files,
  sessions,
  git,
  schedules,
  settings,
  create,
}

final class DesktopBotGroupsView extends StatefulWidget {
  const DesktopBotGroupsView({
    super.key,
    required this.data,
    required this.foreground,
    required this.onInspect,
    required this.onSelect,
    this.onOpenMarketplace,
    this.boardCounts = const {},
    this.boardJump,
    this.onBoardJumpConsumed,
    this.onGlobalBoard,
    this.onBadgeSync,
    this.realtimeEvents,
    this.directoryCollapsed,
    this.onToggleDirectory,
    this.needsInputStore,
  });

  final DesktopData data;
  final bool foreground;
  final ValueChanged<DesktopEntry> onInspect;
  final ValueChanged<DesktopEntry?> onSelect;
  final VoidCallback? onOpenMarketplace;
  final Map<String, BoardCounts> boardCounts;
  final (String, int)? boardJump;
  final VoidCallback? onBoardJumpConsumed, onBadgeSync;
  final ValueChanged<String>? onGlobalBoard;
  final Stream<DesktopRealtimeEvent>? realtimeEvents;
  final bool? directoryCollapsed;
  final VoidCallback? onToggleDirectory;
  final DesktopNeedsInputStore? needsInputStore;

  @override
  State<DesktopBotGroupsView> createState() => _DesktopBotGroupsViewState();
}

class _DesktopBotGroupsViewState extends State<DesktopBotGroupsView> {
  final _feedScroll = ScrollController();
  final _composerController = TextEditingController();
  final _composerFocus = FocusNode();
  final _seqKeys = <int, GlobalKey>{};
  final _gitChanges = <int, Map<String, dynamic>>{};
  Timer? _gitRefresh;
  int _selectionRevision = 0;
  final _pendingMessages = <BotGroupPendingUserMessage>[];
  BotGroupPendingUserMessage? _editingPending;
  bool _dispatchQueued = false;

  DesktopRealtimeClient? _realtime;
  final _directoryRefresh = DirectoryRefresh<BotGroupUpdateEvent>();
  StreamSubscription<DesktopRealtimeEvent>? _realtimeSub;

  List<BotGroupModel> _groups = const [];
  BotGroupModel? _selectedGroup;
  List<BotGroupMessageModel> _messages = const [];
  List<BotGroupLiveActivityModel> _liveActivities = const [];
  final _resolvedInputs = <(String, String)>{};
  int _liveRevision = 0;
  int? _beforeSeq;
  Future<void>? _refreshingTimeline;
  bool _refreshAgain = false;
  int _timelineTarget = 0;
  int _retryStep = 0;
  bool _historyExpanded = false;
  int _groupsRequest = 0;
  String? _groupError;
  bool _allPending = false;
  bool _loadingGroups = false;
  bool _loadingOlder = false;
  bool _sidebarCollapsed = false;
  bool _flowOpen = false;
  bool _processExpanded = false;
  bool _processToggled = false;
  static Future<void> _preferenceWrite = Future.value();

  static Future<File> _processPreference() async => File(
    path.join(
      (await getApplicationSupportDirectory()).path,
      'botgroup-process-expanded',
    ),
  );

  Future<void> _restoreProcessPreference() async {
    try {
      await _preferenceWrite;
      final file = await _processPreference();
      final expanded = await file.exists() && await file.readAsString() == '1';
      if (mounted && !_processToggled && expanded) {
        setState(() => _processExpanded = true);
      }
    } catch (_) {}
  }

  void _toggleProcess() {
    _processToggled = true;
    final expanded = !_processExpanded;
    setState(() => _processExpanded = expanded);
    _preferenceWrite = _preferenceWrite.then((_) async {
      try {
        final file = await _processPreference();
        await file.writeAsString(expanded ? '1' : '0');
      } catch (_) {}
    });
  }

  bool _liveDockExpanded = false;
  String? _focusedLiveBotId;
  bool _showJumpToLatest = false;
  bool _stickToBottom = true;
  bool _needsInitialScrollToBottom = true;
  int _scrollGeneration = 0;
  int? _spotlightSeq;
  Timer? _spotlightTimer;

  bool _sending = false;
  final _draftsByGroup = <String, String>{};
  String? _lastFailedPendingId;
  String? _dispatchLabel;
  bool _dispatchTimedOut = false;
  bool _dispatchRefreshing = false;
  int? _dispatchSourceSeq;
  Timer? _dispatchTimer;
  Timer? _dispatchCatchUpTimer;
  Timer? _fallbackPollTimer;

  var _settingsKey = GlobalKey<DesktopBotGroupSettingsDrawerState>();
  _BotGroupDrawerKind? _drawerKind;
  _BotGroupDrawerKind? get _activeDrawer => _drawerKind;
  set _activeDrawer(_BotGroupDrawerKind? next) {
    if (_drawerKind == next) return;
    void change() {
      if (_settingsKey.currentState != null) {
        _settingsKey = GlobalKey<DesktopBotGroupSettingsDrawerState>();
      }
      _drawerKind = next;
    }

    if (_settingsKey.currentState?.interceptClose(() => setState(change)) ==
        true) {
      return;
    }
    change();
  }

  String? _sessionAuditInitialBotId;
  BotGroupFileScope? _filesInitialScope;
  String _filesInitialPath = '';
  String _filesInitialSelectedPath = '';
  (String, int)? _pendingBoardJump;

  // Wave 2C：需求导轨、待拍板抽屉（SSOT）、消息引用与重编辑状态
  final _reeditController = MessageReeditController();
  MessageQuoteRef? _draftQuote;
  bool _pendingAsksDrawerOpen = false;
  List<BotGroupDemandAnchorItemModel> _demandAnchors = const [];
  String? _demandLoadedGroupId;
  int? _demandNextBeforeSeq;
  bool _demandHasMore = false;
  bool _loadingDemandAnchors = false;
  int _demandRequestEpoch = 0;

  void _onWave2cChanged() {
    if (mounted) setState(() {});
  }

  Future<void> _loadDemandAnchors(String groupId, {int? beforeSeq}) async {
    final epoch = beforeSeq == null
        ? ++_demandRequestEpoch
        : _demandRequestEpoch;
    if (beforeSeq != null && _loadingDemandAnchors) return;
    _loadingDemandAnchors = true;
    try {
      final page = await widget.data.api.fetchBotGroupDemandAnchors(
        widget.data.endpoint,
        groupId,
        beforeSeq: beforeSeq,
      );
      if (!mounted ||
          epoch != _demandRequestEpoch ||
          _selectedGroup?.id != groupId) {
        return;
      }
      setState(() {
        _demandAnchors = beforeSeq == null
            ? mergeDemandAnchors(const [], page.items)
            : mergeDemandAnchors(_demandAnchors, page.items);
        _demandHasMore = page.hasMore;
        _demandNextBeforeSeq = page.nextBeforeSeq;
      });
    } catch (_) {
      // 需求导轨加载失败不阻塞主群聊。
    } finally {
      if (epoch == _demandRequestEpoch) _loadingDemandAnchors = false;
    }
  }

  @override
  void initState() {
    super.initState();
    _feedScroll.addListener(_onFeedScroll);
    QuoteToChatBus.shared.addListener(_applyPendingQuoteIfReady);
    _reeditController.addListener(_onWave2cChanged);
    widget.needsInputStore?.addListener(_onWave2cChanged);
    _pendingBoardJump = widget.boardJump;
    if (_pendingBoardJump != null) widget.onBoardJumpConsumed?.call();
    unawaited(_restoreProcessPreference());
    _initRealtime();
    unawaited(_loadGroups());
    unawaited(
      DesktopAccountProfileCache.fetch(
        widget.data.api,
        widget.data.endpoint,
      ).then<void>((_) {}, onError: (_, _) {}),
    );
  }

  @override
  void didUpdateWidget(covariant DesktopBotGroupsView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.boardJump != null && oldWidget.boardJump != widget.boardJump) {
      _pendingBoardJump = widget.boardJump;
      widget.onBoardJumpConsumed?.call();
      unawaited(_loadGroups(silent: true));
    }
    if (!identical(oldWidget.needsInputStore, widget.needsInputStore)) {
      oldWidget.needsInputStore?.removeListener(_onWave2cChanged);
      widget.needsInputStore?.addListener(_onWave2cChanged);
    }
    if (!identical(oldWidget.data, widget.data)) {
      _draftsByGroup.clear();
      _resetFeed();
      _selectedGroup = null;
      _groupError = null;
      _pendingAsksDrawerOpen = false;
      _allPending = false;
      _groups = const [];
      _resolvedInputs.clear();
      _liveRevision++;
      _needsInitialScrollToBottom = true;
      _stickToBottom = true;
      _showJumpToLatest = false;
      _disposeRealtime();
      _initRealtime();
      unawaited(_loadGroups());
      unawaited(
        DesktopAccountProfileCache.fetch(
          widget.data.api,
          widget.data.endpoint,
        ).then<void>((_) {}, onError: (_, _) {}),
      );
      return;
    }
    if (oldWidget.realtimeEvents != widget.realtimeEvents) {
      unawaited(_realtimeSub?.cancel());
      _realtimeSub = (widget.realtimeEvents ?? _realtime!.events).listen(
        _onRealtimeEvent,
      );
    }
    if (oldWidget.foreground != widget.foreground) {
      if (widget.foreground) {
        if (_needsInitialScrollToBottom && _messages.isNotEmpty) {
          WidgetsBinding.instance.addPostFrameCallback(
            (_) => _scrollToBottom(initial: true),
          );
        }
        _realtime?.connect();
        _directoryRefresh.schedule(
          () => _loadGroups(silent: true, directoryOnly: true),
        );
        final gid = _selectedGroup?.id;
        if (gid != null) {
          _realtime?.subscribeBotGroup(gid);
          unawaited(_loadTimeline(gid));
        }
      } else {
        _directoryRefresh.cancel();
        _cancelFallbackPoll();
        unawaited(_realtime?.disconnect());
      }
    }
  }

  void _applyPendingQuoteIfReady() {
    if (!mounted) return;
    final pending = QuoteToChatBus.shared.pending;
    if (pending == null || pending.targetDomain != QuoteTargetDomain.botgroup) {
      return;
    }
    final target = _groups.where((g) => g.id == pending.targetId).firstOrNull;
    if (target == null) return;
    if (_selectedGroup?.id == target.id) {
      final consumed = QuoteToChatBus.shared.consumeFor(
        QuoteTargetDomain.botgroup,
        target.id,
      );
      if (consumed == null) return;
      final nextText = appendQuotedPath(
        _composerController.text,
        consumed.path,
      );
      _composerController.value = TextEditingValue(
        text: nextText,
        selection: TextSelection.collapsed(offset: nextText.length),
      );
      _composerFocus.requestFocus();
      QuoteToChatBus.shared.recordTarget(
        RecentChatTarget(
          domain: QuoteTargetDomain.botgroup,
          id: target.id,
          title: target.name,
          updatedAt: DateTime.now(),
        ),
      );
      return;
    }
    _selectGroup(target);
  }

  @override
  void dispose() {
    _directoryRefresh.cancel();
    QuoteToChatBus.shared.removeListener(_applyPendingQuoteIfReady);
    _reeditController.removeListener(_onWave2cChanged);
    widget.needsInputStore?.removeListener(_onWave2cChanged);
    _reeditController.dispose();
    _gitRefresh?.cancel();
    _spotlightTimer?.cancel();
    _dispatchTimer?.cancel();
    _dispatchCatchUpTimer?.cancel();
    _cancelFallbackPoll();
    _feedScroll.removeListener(_onFeedScroll);
    _feedScroll.dispose();
    _composerController.dispose();
    _composerFocus.dispose();
    _disposeRealtime();
    super.dispose();
  }

  void _initRealtime() {
    final rt = DesktopRealtimeClient(
      widget.data.endpoint,
      feedCache: widget.data.botGroupFeedCache,
    );
    _realtime = rt;
    _realtimeSub = (widget.realtimeEvents ?? rt.events).listen(
      _onRealtimeEvent,
    );
    if (widget.foreground) {
      rt.connect();
    }
  }

  void _disposeRealtime() {
    unawaited(_realtimeSub?.cancel());
    _realtimeSub = null;
    unawaited(_realtime?.dispose());
    _realtime = null;
  }

  void _cancelFallbackPoll() {
    _fallbackPollTimer?.cancel();
    _fallbackPollTimer = null;
  }

  void _syncFallbackPollTimer() {
    final gid = _selectedGroup?.id;
    if (!widget.foreground ||
        gid == null ||
        _refreshingTimeline != null ||
        (_timelineTarget == 0 &&
            (_realtime?.isBotGroupSseHealthy(gid) ?? false))) {
      _cancelFallbackPoll();
      return;
    }
    // SSE 重连最多补发 100 条。未追齐时复用同一个定时器，按 2/4/8/16/32 秒退避。
    final selection = _selectionRevision;
    final seconds = _timelineTarget == 0 ? 4 : 2 << _retryStep;
    _fallbackPollTimer ??= Timer(Duration(seconds: seconds), () {
      _fallbackPollTimer = null;
      if (!mounted || !widget.foreground || selection != _selectionRevision) {
        return;
      }
      if (_timelineTarget != 0) {
        if (_retryStep < 4) _retryStep++;
      } else if (_realtime?.isBotGroupSseHealthy(gid) ?? false) {
        return;
      }
      unawaited(_loadTimeline(gid, useCache: false));
    });
  }

  void _noteTimelineTarget(int seq) {
    if (seq > _timelineTarget && seq > (_messages.lastOrNull?.seq ?? 0)) {
      _timelineTarget = seq;
    }
  }

  // 同群对账中的旧快照不能重新激活已确认结算的卡片。
  final _settlements = <int, BotGroupMessageModel>{};
  void _settleAsk(
    BotGroupMessageModel msg,
    BotGroupAskUserStatus status, {
    String? reply,
    int? by,
    String? at,
  }) {
    final settled = msg.copyWithAskSettlement(
      askUserStatus: status,
      askResolvedReply: reply,
      askResolvedBySeq: by,
      askResolvedAt: at,
    );
    _settlements[msg.seq] = settled;
    if (_settlements.length > 128) _settlements.remove(_settlements.keys.first);
    _messages = [
      for (final m in _messages)
        if (m.seq == msg.seq) settled else m,
    ];
    widget.data.botGroupFeedCache.mergeIncremental(
      _selectedGroup!.id,
      messages: [settled],
    );
    _syncRail();
    unawaited(widget.needsInputStore?.refresh(force: true));
  }

  final _streams = GroupStreamBuffer();
  bool _frameQueued = false;
  void _mergeFeed(List<BotGroupMessageModel> incoming) {
    if (incoming.isEmpty) return;
    _streams.settle(incoming);
    if (_settlements.isNotEmpty) {
      incoming = [
        for (final m in incoming)
          if (m.askUser &&
              (m.askUserStatus == null ||
                  m.askUserStatus == BotGroupAskUserStatus.pending))
            _settlements[m.seq] ?? m
          else
            m,
      ];
    }
    if (_messages.isEmpty || incoming.first.seq > _messages.last.seq) {
      _messages = [..._messages, ...incoming];
    } else if (incoming.last.seq < _messages.first.seq) {
      _messages = [...incoming, ..._messages];
    } else {
      final bySeq = {
        for (final message in _messages) message.seq: message,
        for (final message in incoming) message.seq: message,
      };
      _messages = bySeq.values.toList()
        ..sort((left, right) => left.seq.compareTo(right.seq));
    }
    // 仅自动跟随时淘汰旧行；主动翻阅的历史必须保留到切群，不能让新帧挤走阅读锚点。
    final overflow = _messages.length - _maxFollowingMessages;
    if (overflow > 0 && _stickToBottom && !_historyExpanded && !_loadingOlder) {
      for (final message in _messages.take(overflow)) {
        _seqKeys.remove(message.seq);
        _gitChanges.remove(message.seq);
      }
      _messages = _messages.sublist(overflow);
      _beforeSeq = _messages.first.seq;
    }
    if (_timelineTarget != 0 && _messages.last.seq >= _timelineTarget) {
      _timelineTarget = 0;
      _retryStep = 0;
      _cancelFallbackPoll();
      _syncFallbackPollTimer();
    }
  }

  bool _hasBotReplyAfter(int? sourceSeq, [List<BotGroupMessageModel>? list]) {
    final targetList = list ?? _messages;
    for (final m in targetList) {
      if ((m.senderType == 'bot' || m.handoffTerminal != null) &&
          (sourceSeq == null || m.seq > sourceSeq)) {
        return true;
      }
    }
    return false;
  }

  void _onRealtimeEvent(DesktopRealtimeEvent event) {
    if (!mounted || (!widget.foreground && widget.realtimeEvents == null)) {
      return;
    }
    _directoryRefresh.schedule(
      () => _loadGroups(silent: true, directoryOnly: true),
      event,
    );
    final groupId = _selectedGroup?.id;
    switch (event) {
      case BotGroupTaskBoardChangedEvent():
        widget.onBadgeSync?.call();
      case BotGroupUpdateEvent(:final groupId, :final latestSeq):
        if (groupId != null && groupId == _selectedGroup?.id) {
          final sseHealthy = _realtime?.isBotGroupSseHealthy(groupId) ?? false;
          final hasGap =
              latestSeq != null &&
              _messages.isNotEmpty &&
              latestSeq > _messages.last.seq + 1;
          if (!sseHealthy || hasGap) {
            if (latestSeq != null) _noteTimelineTarget(latestSeq);
            unawaited(_loadTimeline(groupId));
          }
        }
      case BotGroupDeltaEvent(groupId: final gid, :final payload):
        if (gid == groupId && _streams.apply(payload) && !_frameQueued) {
          // 多个增量合并到同一帧，用户上翻时不抢滚动位置。
          _frameQueued = true;
          WidgetsBinding.instance.scheduleFrameCallback((_) {
            _frameQueued = false;
            if (!mounted || _selectedGroup?.id != gid) return;
            setState(() {});
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (mounted &&
                  _selectedGroup?.id == gid &&
                  _stickToBottom &&
                  !_showJumpToLatest) {
                _scrollToBottom();
              }
            });
          });
        }
      case BotGroupStreamMessageEvent(groupId: final gid, message: final msg):
        if (gid == groupId) {
          _syncFallbackPollTimer();
          if (_messages.isNotEmpty && msg.seq > _messages.last.seq + 1) {
            _noteTimelineTarget(msg.seq);
            unawaited(_loadTimeline(gid, useCache: false));
            return;
          }
          if ((msg.senderType == 'bot' || msg.handoffTerminal != null) &&
              (_dispatchSourceSeq == null || msg.seq > _dispatchSourceSeq!)) {
            _clearDispatchCapsule();
          }
          setState(() {
            _mergeFeed([msg]);
            _syncRail();
          });
          // 实时模型不携带 Git 元数据，仅在有工作区的正式回复后合并对账。
          if (msg.senderType == 'bot' &&
              msg.kind == 'chat' &&
              _selectedGroup?.workspacePath?.isNotEmpty == true) {
            _gitRefresh?.cancel();
            _gitRefresh = Timer(const Duration(milliseconds: 600), () {
              if (mounted && gid == _selectedGroup?.id) {
                unawaited(_loadTimeline(gid, useCache: false));
              }
            });
          }
          if (_stickToBottom && !_showJumpToLatest) {
            WidgetsBinding.instance.addPostFrameCallback(
              (_) => _scrollToBottom(),
            );
          }
        }
      case BotGroupStreamActivityEvent(
        groupId: final gid,
        liveActivities: final acts,
      ):
        if (gid == groupId) {
          _syncFallbackPollTimer();
          if (acts.isNotEmpty) {
            _clearDispatchCapsule();
          }
          _liveRevision++;
          setState(() {
            _liveActivities = acts;
            _syncRail();
          });
        }
      case BotGroupStreamResyncEvent(groupId: final gid):
        if (gid == groupId) {
          unawaited(_loadTimeline(gid, useCache: false));
        }
      default:
        break;
    }
  }

  void _syncRail() {
    final group = _selectedGroup;
    if (group == null) return;
    final latest = _messages.lastOrNull;
    final waiting = _liveActivities.where((item) => item.waitingForInput);
    final question = waiting.firstOrNull;
    final summary = question?.pendingInput?.summary.trim() ?? '';
    final pending = group.stats.pendingAsks
        .where((a) => !_settlements.containsKey(a.seq))
        .toList();
    final decision = _messages.reversed
        .where(
          (m) => m.askUser && m.askUserStatus == BotGroupAskUserStatus.pending,
        )
        .firstOrNull;
    final latestAction = _messages.reversed
        .where(
          (m) =>
              m.askUser ||
              m.senderType == 'user' ||
              m.metaAction == 'reset_context',
        )
        .firstOrNull;
    final open =
        decision ??
        (latestAction?.askUser == true && latestAction?.askUserStatus == null
            ? latestAction
            : null);
    final stats = BotGroupStatsModel(
      messageCount: group.stats.messageCount,
      latestSeq: latest?.seq ?? group.stats.latestSeq,
      lastMessagePreview: latest?.content ?? group.stats.lastMessagePreview,
      lastMessageSenderName:
          latest?.senderName ?? group.stats.lastMessageSenderName,
      lastMessageAt: latest?.createdAt ?? group.stats.lastMessageAt,
      pendingAsk:
          open != null ||
          pending.isNotEmpty ||
          (latestAction == null && group.stats.pendingAsk),
      pendingAskCount: pending.isNotEmpty
          ? pending.length
          : open != null
          ? 1
          : 0,
      pendingAsks: pending,
      hasPendingAsksField: group.stats.hasPendingAsksField,
      pendingAskQuestion:
          open?.askUserQuestion ??
          pending.firstOrNull?.question ??
          (latestAction == null ? group.stats.pendingAskQuestion : null),
      activeWorkerCount: _liveActivities.length,
      pendingInputCount: waiting.length,
      pendingApprovalCount: _liveActivities
          .where((item) => item.status == 'waiting_approval')
          .length,
      activeWorkerSummary: question != null
          ? '等待你回答：${summary.isEmpty ? question.botName : summary}'
          : _liveActivities
                .take(2)
                .map((item) => '${item.botName} · ${item.label}')
                .join('、'),
    );
    final updated = group.copyWithStats(stats);
    _selectedGroup = updated;
    _groups = [
      for (final item in _groups) item.id == group.id ? updated : item,
    ];
  }

  void _onFeedScroll() {
    if (!_feedScroll.hasClients) return;
    if (_needsInitialScrollToBottom) return;
    final pos = _feedScroll.position;
    final distance = pos.maxScrollExtent - pos.pixels;
    final away = distance > 160;
    // 仅在滚到极近底部时恢复粘底；显著离底(>160)或用户主动上滑时解除粘底。
    if (distance <= 24) {
      _stickToBottom = true;
    } else if (away) {
      _stickToBottom = false;
    }
    if (away != _showJumpToLatest) {
      setState(() => _showJumpToLatest = away);
    }
  }

  bool _onUserScrollNotification(UserScrollNotification notification) {
    if (!_feedScroll.hasClients || notification.depth != 0) return false;
    if (notification.direction == ScrollDirection.forward) {
      _scrollGeneration++;
      _needsInitialScrollToBottom = false;
      // 用户主动向上滚动查看历史，立即解除粘底。
      _stickToBottom = false;
    } else if (notification.direction == ScrollDirection.reverse ||
        notification.direction == ScrollDirection.idle) {
      final pos = _feedScroll.position;
      if (pos.maxScrollExtent - pos.pixels <= 48) {
        _stickToBottom = true;
      }
    }
    return false;
  }

  Future<void> _loadGroups({
    bool silent = false,
    bool directoryOnly = false,
  }) async {
    final data = widget.data;
    final request = ++_groupsRequest;
    if (!silent || _groups.isEmpty) {
      setState(() {
        _loadingGroups = true;
        _groupError = null;
      });
    }
    try {
      final groups = await widget.data.api.fetchBotGroups(widget.data.endpoint);
      if (!mounted || !identical(data, widget.data)) return;
      if (request != _groupsRequest) return;
      _groupError = null;
      final prevId = _selectedGroup?.id;
      final jump = _pendingBoardJump;
      _pendingBoardJump = null;
      final next =
          groups.where((g) => g.id == (jump?.$1 ?? prevId)).firstOrNull ??
          groups.firstOrNull;
      if (jump != null && next?.id != jump.$1) {
        DesktopToastHost.show(context, '原协作群已移除或无权访问', tone: DesktopTone.warning);
      }
      setState(() {
        if (prevId != next?.id) _resetFeed();
        _groups = groups;
        if (_draftsByGroup.isNotEmpty) {
          final ids = groups.map((item) => item.id).toSet();
          _draftsByGroup.removeWhere((id, _) => !ids.contains(id));
        }
        _selectedGroup = next;
      });
      _notifySelection(next);
      _applyPendingQuoteIfReady();
      if (next != null &&
          (!directoryOnly || prevId != next.id || jump != null)) {
        if (widget.foreground) _realtime?.subscribeBotGroup(next.id);
        await _loadTimeline(next.id);
        if (mounted &&
            jump != null &&
            next.id == jump.$1 &&
            _selectedGroup?.id == next.id) {
          await _jumpFromBoard(next.id, jump.$2);
        }
      }
    } catch (_) {
      if (mounted &&
          request == _groupsRequest &&
          identical(data, widget.data)) {
        setState(() => _groupError = '协作群加载失败');
      }
    } finally {
      if (mounted && request == _groupsRequest && _loadingGroups) {
        setState(() => _loadingGroups = false);
      }
    }
  }

  Future<void> _loadOlder() async {
    final cursor = _beforeSeq;
    final group = _selectedGroup;
    if (group == null || cursor == null || _loadingOlder) return;
    final selection = _selectionRevision;
    setState(() => _loadingOlder = true);
    try {
      await _loadTimeline(group.id, older: cursor);
    } finally {
      if (mounted && selection == _selectionRevision) {
        setState(() => _loadingOlder = false);
      }
    }
  }

  Future<void> _loadTimeline(
    String groupId, {
    int? older,
    bool useCache = true,
  }) {
    if (older != null) return _readTimeline(groupId, older: older);
    if (_demandLoadedGroupId != groupId) {
      _demandLoadedGroupId = groupId;
      unawaited(_loadDemandAnchors(groupId));
    }
    // 历史上翻独立进行；同群重复对账只排一次尾页复查，避免漏掉补拉期间的新通知。
    final running = _refreshingTimeline;
    if (running != null) {
      _refreshAgain = true;
      return running;
    }
    _cancelFallbackPoll();
    final selection = _selectionRevision;
    Future<void> refresh() async {
      try {
        do {
          _refreshAgain = false;
          await _readTimeline(groupId, useCache: useCache);
        } while (mounted && selection == _selectionRevision && _refreshAgain);
      } finally {
        if (mounted && selection == _selectionRevision) {
          _refreshingTimeline = null;
          _syncFallbackPollTimer();
        }
      }
    }

    return _refreshingTimeline = refresh();
  }

  Future<void> _readTimeline(
    String groupId, {
    int? older,
    bool useCache = false,
  }) async {
    final revision = _liveRevision;
    final selection = _selectionRevision;
    final data = widget.data;
    int? cachedTail;
    if (older == null && useCache && _messages.isEmpty) {
      final cached = widget.data.botGroupFeedCache.get(groupId);
      if (cached != null && mounted && _selectedGroup?.id == groupId) {
        cachedTail = cached.messages.lastOrNull?.seq;
        setState(() {
          final excess = cached.messages.length - DesktopData.historySize;
          _messages = excess > 0
              ? cached.messages.sublist(excess)
              : cached.messages;
          _streams.settle(_messages);
          _liveActivities = cached.liveActivities;
          _beforeSeq = cached.hasMore || excess > 0
              ? _messages.firstOrNull?.seq
              : null;
        });
        if (cached.messages.isNotEmpty &&
            (_needsInitialScrollToBottom ||
                (_stickToBottom && !_showJumpToLatest))) {
          WidgetsBinding.instance.addPostFrameCallback(
            (_) => _scrollToBottom(initial: _needsInitialScrollToBottom),
          );
        }
      }
    }
    try {
      final gitChanges = <int, Map<String, dynamic>>{};
      var hasLiveActivities = false;
      bool current() =>
          mounted &&
          selection == _selectionRevision &&
          (older == null || older == _beforeSeq) &&
          _selectedGroup?.id == groupId &&
          identical(data, widget.data);

      Future<BotGroupTimelineResponse?> readPage({
        int? after,
        int limit = DesktopData.historySize,
      }) async {
        final json = await data.api.scheduleRequest(
          data.endpoint,
          '/botgroups/${Uri.encodeComponent(groupId)}/timeline',
          query: {
            'limit': '$limit',
            'beforeSeq': ?older?.toString(),
            'afterSeq': ?after?.toString(),
          },
        );
        if (!current()) return null;
        final page = BotGroupTimelineResponse.fromJson(json);
        if (page.group.id != groupId) return null;
        if (older == null) {
          // 目标不是续传游标：即使下一页抛错或跳号，也要记住尚未追齐的尾序号。
          _noteTimelineTarget(page.latestSeq);
          _noteTimelineTarget(page.messages.lastOrNull?.seq ?? 0);
          for (var index = 1; index < page.messages.length; index++) {
            if (page.messages[index].seq != page.messages[index - 1].seq + 1) {
              return null;
            }
          }
        }
        if (after == null) hasLiveActivities = json['liveActivities'] is List;
        // 协议模型未映射的 Git 信息与消息一起暂存，补拉失败或切群时一并丢弃。
        final rows = json['messages'];
        if (rows is List) {
          for (final row in rows.whereType<Map>()) {
            final meta = row['meta'];
            final changes = meta is Map ? meta['gitChanges'] : null;
            final seq = row['seq'];
            if (seq is int && changes is Map<String, dynamic>) {
              gitChanges[seq] = changes;
            }
          }
        }
        return page;
      }

      final page = await readPage();
      if (!current() || page == null) return;
      final first = page.messages.firstOrNull?.seq;
      // 离群期间若新增超过一页，不能将不连续的缓存与最新页直接拼接。
      final cacheGap =
          cachedTail != null && first != null && first > cachedTail + 1;
      var snapshot = page;
      if (older == null) {
        // 固定本轮尾页边界，不能用中间页的全群 latestSeq 提前推进 SSE 续传游标。
        final missing = <BotGroupMessageModel>[];
        if (!cacheGap && _messages.isNotEmpty && first != null) {
          var cursor = _messages.last.seq;
          while (cursor + 1 < first) {
            final limit = (first - cursor - 1).clamp(
              1,
              DesktopData.historySize,
            );
            final delta = await readPage(after: cursor, limit: limit);
            if (!current() ||
                delta == null ||
                delta.messages.isEmpty ||
                delta.messages.first.seq != cursor + 1 ||
                delta.messages.last.seq >= first) {
              return;
            }
            missing.addAll(delta.messages);
            cursor = delta.messages.last.seq;
          }
        }
        snapshot = BotGroupTimelineResponse(
          group: page.group,
          messages: missing.isEmpty
              ? page.messages
              : [...missing, ...page.messages],
          latestSeq: page.messages.lastOrNull?.seq ?? 0,
          hasMore: page.hasMore,
          liveActivities: page.liveActivities,
        );
        data.botGroupFeedCache.putTimeline(snapshot, mergeExisting: !cacheGap);
      }
      _gitChanges.addAll(gitChanges);
      setState(() {
        if (older == null) _selectedGroup = snapshot.group;
        if (cacheGap) {
          _messages = _messages
              .where((message) => message.seq >= first)
              .toList();
          _seqKeys.removeWhere((seq, _) => seq < first);
          _gitChanges.removeWhere((seq, _) => seq < first);
          _historyExpanded = false;
        }
        if (older != null) {
          if (first != null && first < older) _historyExpanded = true;
          _beforeSeq = snapshot.hasMore && first != null && first < older
              ? first
              : null;
        } else if (first != null &&
            (_messages.isEmpty || first <= _messages.first.seq)) {
          _beforeSeq = snapshot.hasMore ? first : null;
        }
        _mergeFeed(snapshot.messages);
        // HTTP 对账期间到达的实时提问或任务清单不可被旧快照覆盖。
        if (older == null && revision == _liveRevision) {
          _liveActivities = snapshot.liveActivities;
        } else {
          widget.data.botGroupFeedCache.mergeIncremental(
            groupId,
            liveActivities: _liveActivities,
          );
        }
        if (hasLiveActivities ||
            _liveActivities.isNotEmpty ||
            _settlements.isNotEmpty) {
          _syncRail();
        }
      });
      if (older == null &&
          _dispatchLabel != null &&
          (snapshot.liveActivities.isNotEmpty ||
              _hasBotReplyAfter(_dispatchSourceSeq, snapshot.messages))) {
        _clearDispatchCapsule();
      }
      if (older == null &&
          (_needsInitialScrollToBottom ||
              (_stickToBottom && !_showJumpToLatest))) {
        WidgetsBinding.instance.addPostFrameCallback(
          (_) => _scrollToBottom(initial: _needsInitialScrollToBottom),
        );
      }
    } catch (_) {
      // 保留已显示的连续区间；对账结束后由统一计时器按未完成目标重试。
    }
  }

  void _resetFeed() {
    _streams.reset();
    _settlements.clear();
    _selectionRevision++;
    _demandRequestEpoch++;
    _demandAnchors = const [];
    _demandLoadedGroupId = null;
    _demandHasMore = false;
    _demandNextBeforeSeq = null;
    _draftQuote = null;
    _reeditController.resetForContextChange();
    _cancelFallbackPoll();
    _timelineTarget = 0;
    _retryStep = 0;
    _refreshingTimeline = null;
    _refreshAgain = false;
    _sending = false;
    _spotlightTimer?.cancel();
    _spotlightSeq = null;
    _gitRefresh?.cancel();
    _gitChanges.clear();
    _liveRevision++;
    _scrollGeneration++;
    _composerController.clear();
    _seqKeys.clear();
    _pendingMessages.clear();
    _lastFailedPendingId = null;
    _editingPending = null;
    _dispatchSourceSeq = null;
    _clearDispatchCapsule();
    _needsInitialScrollToBottom = true;
    _stickToBottom = true;
    _messages = const [];
    _liveActivities = const [];
    _loadingOlder = false;
    _beforeSeq = null;
    _historyExpanded = false;
    _showJumpToLatest = false;
    _flowOpen = false;
    _drawerKind = null;
    _liveDockExpanded = false;
    _focusedLiveBotId = null;
  }

  void _selectGroup(BotGroupModel group, {int? jumpSeq}) {
    if (_selectedGroup?.id == group.id) {
      if (jumpSeq != null && jumpSeq > 0) _jumpToSeq(jumpSeq);
      return;
    }
    if (_settingsKey.currentState?.interceptClose(
          () => _selectGroup(group, jumpSeq: jumpSeq),
        ) ==
        true) {
      return;
    }
    final previousId = _selectedGroup?.id;
    final draft = _composerController.text;
    if (previousId != null && draft.trim().isNotEmpty) {
      _draftsByGroup[previousId] = draft;
    }
    var nextDraft = _draftsByGroup.remove(group.id) ?? '';
    final quote = QuoteToChatBus.shared.consumeFor(
      QuoteTargetDomain.botgroup,
      group.id,
    );
    if (quote != null) {
      nextDraft = appendQuotedPath(nextDraft, quote.path);
    }
    QuoteToChatBus.shared.recordTarget(
      RecentChatTarget(
        domain: QuoteTargetDomain.botgroup,
        id: group.id,
        title: group.name,
        updatedAt: DateTime.now(),
      ),
    );
    setState(() {
      _resetFeed();
      _selectedGroup = group;
      _composerController.value = TextEditingValue(
        text: nextDraft,
        selection: TextSelection.collapsed(offset: nextDraft.length),
      );
    });
    _notifySelection(group);
    _realtime?.subscribeBotGroup(group.id);
    if (jumpSeq != null && jumpSeq > 0) {
      unawaited(() async {
        await _loadTimeline(group.id);
        if (mounted && _selectedGroup?.id == group.id) {
          await _jumpFromBoard(group.id, jumpSeq);
        }
      }());
    } else {
      unawaited(_loadTimeline(group.id));
    }
  }

  void _notifySelection(BotGroupModel? group) {
    widget.onSelect(
      group == null
          ? null
          : DesktopEntry(
              id: group.id,
              title: group.name,
              subtitle: group.description,
              workspace: group.workspacePath,
              canSend: group.enabled,
            ),
    );
  }

  void _scrollToBottom({bool initial = false}) {
    if (!_feedScroll.hasClients) return;
    _feedScroll.jumpTo(_feedScroll.position.maxScrollExtent);
    if (initial) {
      _needsInitialScrollToBottom = false;
    }
    _stickToBottom = true;
    if (_showJumpToLatest) {
      setState(() => _showJumpToLatest = false);
    }
    // 变高列表的末端随新条目布局多次修正；每帧最多纠正一次，上滑或切群立即退出。
    final generation = ++_scrollGeneration;
    var remaining = 16;
    void converge(Duration _) {
      if (!mounted ||
          generation != _scrollGeneration ||
          !_feedScroll.hasClients ||
          !_stickToBottom) {
        return;
      }
      final position = _feedScroll.position;
      if ((position.maxScrollExtent - position.pixels).abs() <= 1) return;
      _feedScroll.jumpTo(position.maxScrollExtent);
      if (--remaining > 0) {
        WidgetsBinding.instance.addPostFrameCallback(converge);
      }
    }

    WidgetsBinding.instance.addPostFrameCallback(converge);
  }

  Future<void> _jumpFromBoard(String groupId, int seq) async {
    final selection = _selectionRevision;
    bool current() =>
        mounted &&
        selection == _selectionRevision &&
        _selectedGroup?.id == groupId;
    if (!current()) return;
    if (MediaQuery.sizeOf(context).width < 1280 &&
        _activeDrawer == _BotGroupDrawerKind.board) {
      setState(() => _activeDrawer = null);
    }
    await WidgetsBinding.instance.endOfFrame;
    if (!current()) return;
    _scrollGeneration++;
    _stickToBottom = false;
    _needsInitialScrollToBottom = false;
    for (
      var page = 0;
      page < 12 && _beforeSeq != null && seq < _beforeSeq!;
      page++
    ) {
      final cursor = _beforeSeq;
      await _loadOlder();
      if (!current()) return;
      if (cursor == _beforeSeq) break;
    }
    if (!mounted) return;
    if (!_messages.any((item) => item.seq == seq)) {
      DesktopToastHost.show(context, '未找到原消息，请加载更早的记录后重试', tone: DesktopTone.warning);
      return;
    }
    await WidgetsBinding.instance.endOfFrame;
    if (current()) _jumpToSeq(seq);
  }

  void _jumpToSeq(int seq) {
    final key = _seqKeys[seq];
    final targetContext = key?.currentContext;
    if (targetContext != null) {
      Scrollable.ensureVisible(
        targetContext,
        duration: const Duration(milliseconds: 240),
        alignment: 0.35,
      );
    } else if (_feedScroll.hasClients && _messages.isNotEmpty) {
      // 虚拟化列表下视口外节点尚未构建，先按序号比例跳到估算位置，下一帧再精确定位。
      final idx = _messages.indexWhere((m) => m.seq == seq);
      if (idx >= 0) {
        final ratio = _messages.length <= 1
            ? 0.0
            : idx / (_messages.length - 1);
        final estimated = (_feedScroll.position.maxScrollExtent * ratio).clamp(
          0.0,
          _feedScroll.position.maxScrollExtent,
        );
        _feedScroll.jumpTo(estimated);
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted) return;
          final ctx = _seqKeys[seq]?.currentContext;
          if (ctx != null) {
            Scrollable.ensureVisible(
              ctx,
              duration: const Duration(milliseconds: 180),
              alignment: 0.35,
            );
          }
        });
      }
    }
    _spotlightTimer?.cancel();
    setState(() => _spotlightSeq = seq);
    _spotlightTimer = Timer(const Duration(milliseconds: 1500), () {
      if (mounted) setState(() => _spotlightSeq = null);
    });
  }

  void _startDispatchCapsule(String label, {bool queued = false}) {
    _dispatchTimer?.cancel();
    _dispatchCatchUpTimer?.cancel();
    setState(() {
      _dispatchRefreshing = false;
      _dispatchLabel = label;
      _dispatchQueued = queued;
      _dispatchTimedOut = false;
    });
    _dispatchTimer = Timer(Duration(seconds: queued ? 4 : 13), () {
      if (mounted && _dispatchLabel != null) {
        if (queued) return _clearDispatchCapsule();
        setState(() => _dispatchTimedOut = true);
      }
    });
  }

  void _clearDispatchCapsule() {
    _dispatchTimer?.cancel();
    _dispatchCatchUpTimer?.cancel();
    _dispatchSourceSeq = null;
    if (_dispatchLabel != null || _dispatchTimedOut) {
      setState(() {
        _dispatchLabel = null;
        _dispatchRefreshing = false;
        _dispatchTimedOut = false;
      });
    }
  }

  Future<void> _refreshFromDispatchCapsule() async {
    if (_dispatchRefreshing) return;
    final selection = _selectionRevision;
    setState(() => _dispatchRefreshing = true);
    try {
      // 刷新群列表时已串行对账当前时间线，无需再发第二次尾页请求。
      await _loadGroups(silent: true);
    } finally {
      if (mounted && selection == _selectionRevision && _dispatchRefreshing) {
        setState(() => _dispatchRefreshing = false);
      }
    }
  }

  Future<bool> _sendMessage({
    BotGroupMessageModel? ask,
    required String targetGroupId,
    required String content,
    required List<PendingSessionAttachmentModel> attachments,
    required bool preferQueue,
    required bool forceInterrupt,
  }) async {
    final group = _selectedGroup;
    if (ask != null && _sending) {
      desktopToast(context, '消息发送中，请稍后重试');
      return false;
    }
    if (group == null || group.id != targetGroupId || _sending) return false;
    final selection = _selectionRevision;
    final pendingId = 'pending-${DateTime.now().microsecondsSinceEpoch}';
    final fallbackSourceSeq = _messages.isNotEmpty ? _messages.last.seq : 0;
    final pending = BotGroupPendingUserMessage(
      id: pendingId,
      content: content,
      createdAt: DateTime.now(),
      attachments: attachments,
      uploading: attachments.isNotEmpty,
    );
    setState(() {
      _sending = true;
      _lastFailedPendingId = null;
      _dispatchSourceSeq = fallbackSourceSeq;
      _pendingMessages.add(pending);
    });
    _startDispatchCapsule(
      attachments.isNotEmpty ? '正在上传附件并发送…' : '正在发送并路由给群成员…',
    );
    WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom());

    try {
      final handles = extractGroupMentions(content, group.members).handles;
      final resp = ask != null
          ? await widget.data.api.sendBotGroupMessage(
              widget.data.endpoint,
              group.id,
              content: content,
              replyToAskSeq: ask.seq,
              replyToAskId: ask.id,
            )
          : await widget.data.sendBotGroupMessageRich(
              group.id,
              content: content,
              mentions: handles.isEmpty ? null : handles,
              files: attachments,
              preferQueue: preferQueue,
              forceInterrupt: forceInterrupt,
              quote: _draftQuote,
            );
      if (!mounted ||
          selection != _selectionRevision ||
          _selectedGroup?.id != group.id) {
        return true;
      }
      final userMsg = resp.userMessage;
      if (ask != null &&
          userMsg == null &&
          !resp.alreadyResolved &&
          (resp.askStatus == null ||
              resp.askStatus == BotGroupAskUserStatus.pending)) {
        throw StateError('拍板尚未确认');
      }
      setState(() {
        if (ask == null) _draftQuote = null;
        if (userMsg != null &&
            userMsg.seq > 0 &&
            userMsg.content.trim().isNotEmpty) {
          _demandAnchors = mergeDemandAnchors(_demandAnchors, [
            BotGroupDemandAnchorItemModel(
              seq: userMsg.seq,
              createdAt: userMsg.createdAt ?? '',
              senderName: userMsg.senderName,
              preview: userMsg.content.trim(),
              attachmentCount: userMsg.attachments.length,
            ),
          ]);
        }
      });
      if (ask == null) {
        _reeditController.cancel();
      } else {
        final status =
            resp.askStatus ??
            (userMsg != null ? BotGroupAskUserStatus.resolved : null);
        if (status != null && status != BotGroupAskUserStatus.pending) {
          setState(
            () => _settleAsk(
              ask,
              status,
              by: resp.resolvedBySeq ?? userMsg?.seq,
              reply: resp.alreadyResolved ? null : content,
            ),
          );
        }
        unawaited(_loadGroups(silent: true));
      }
      final sourceSeq = userMsg?.seq ?? fallbackSourceSeq;
      final needsSync =
          userMsg == null ||
          (_messages.isNotEmpty && userMsg.seq > _messages.last.seq + 1);
      if (!needsSync) {
        widget.data.botGroupFeedCache.mergeIncremental(
          group.id,
          messages: [userMsg],
          latestSeq: userMsg.seq,
        );
      }
      setState(() {
        _pendingMessages.removeWhere((p) => p.id == pendingId);
        if (!needsSync) {
          _mergeFeed([userMsg]);
          _syncRail();
        }
        _dispatchSourceSeq = sourceSeq;
      });
      final routed = resp.routedBotIds;
      if (routed.isEmpty ||
          _liveActivities.isNotEmpty ||
          _hasBotReplyAfter(sourceSeq)) {
        _clearDispatchCapsule();
      } else {
        final deferred = {
          ...?userMsg?.busyDeferredBotIds,
          ...?userMsg?.steerFallbackBotIds,
        };
        final queued =
            resp.steeredBotIds.isEmpty && routed.every(deferred.contains);
        final names = {
          for (final member in group.members) member.botId: member.displayName,
        };
        final targets = routed
            .map((id) => names[id])
            .whereType<String>()
            .toList();
        final summary = targets.isEmpty
            ? '成员'
            : targets.length > 2
            ? '${targets.first} 等 ${targets.length} 位'
            : targets.join(' · ');
        _startDispatchCapsule(
          queued ? '已为 $summary 排入本轮之后处理' : '已派发，正在唤醒 $summary…',
          queued: queued,
        );
        if (!queued) {
          _dispatchCatchUpTimer = Timer(const Duration(milliseconds: 1200), () {
            if (mounted && selection == _selectionRevision) {
              unawaited(_loadTimeline(group.id, useCache: false));
            }
          });
        }
      }
      if (_stickToBottom) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom());
      }
      if (needsSync) {
        if (userMsg != null) _noteTimelineTarget(userMsg.seq);
        await _loadTimeline(group.id);
      }
      return true;
    } catch (e) {
      if (!mounted ||
          selection != _selectionRevision ||
          _selectedGroup?.id != group.id) {
        return false;
      }
      _clearDispatchCapsule();
      setState(() {
        final idx = _pendingMessages.indexWhere((p) => p.id == pendingId);
        if (idx >= 0) {
          if (ask != null) {
            _pendingMessages.removeAt(idx);
            desktopToast(
              context,
              '拍板回复发送失败，请重试',
              tone: DesktopTone.danger,
              atTop: true,
            );
            return;
          }
          _lastFailedPendingId = pendingId;
          _pendingMessages[idx] = BotGroupPendingUserMessage(
            id: pending.id,
            content: pending.content,
            createdAt: pending.createdAt,
            attachments: pending.attachments,
            errorMessage: e.toString(),
          );
        }
      });
      return false;
    } finally {
      if (mounted && selection == _selectionRevision) {
        setState(() => _sending = false);
      }
    }
  }

  Future<void> _resolveGroupInput(
    String groupId,
    String requestId,
    Map<String, List<String>> answers, {
    List<String> skipped = const [],
    bool cancel = false,
  }) async {
    final data = widget.data;
    final result = await data.api.resolveBotGroupInput(
      data.endpoint,
      groupId,
      requestId,
      answers: answers,
      skippedQuestionIds: skipped,
      cancel: cancel,
    );
    if (result.isPending) throw StateError('提问尚未提交');
    if (!mounted || !identical(data, widget.data)) return;
    // 缓存快照或迟到的旧帧不能重新激活已回答的表单。
    _resolvedInputs.add((groupId, requestId));
    if (_resolvedInputs.length > 128) {
      _resolvedInputs.remove(_resolvedInputs.first);
    }
    if (_selectedGroup?.id != groupId) return;
    setState(() => _liveRevision++);
    desktopToast(context, cancel ? '已跳过本次提问' : '回答已提交，助手将继续推进');
    await _loadTimeline(groupId, useCache: false);
  }

  void _mention(BotGroupMemberModel member) {
    final cur = _composerController.text;
    final sep = cur.isNotEmpty && !cur.endsWith(' ') ? ' ' : '';
    _composerController.text = '$cur$sep@${member.displayName} ';
    _composerController.selection = TextSelection.collapsed(
      offset: _composerController.text.length,
    );
    _composerFocus.requestFocus();
  }

  Future<void> _dismissAsk(BotGroupMessageModel msg) async {
    final data = widget.data;
    final group = _selectedGroup;
    if (group == null || (msg.groupId.isNotEmpty && group.id != msg.groupId)) {
      throw StateError('群已切换');
    }
    final selection = _selectionRevision;
    final response = await data.api.dismissBotGroupAsk(
      data.endpoint,
      group.id,
      msg.seq.toString(),
    );
    if (!mounted || !identical(data, widget.data)) return;
    if (!response.ok ||
        response.askUserStatus == BotGroupAskUserStatus.pending) {
      throw StateError('未确认忽略');
    }
    if (_selectedGroup?.id != group.id || selection != _selectionRevision) {
      return;
    }
    setState(
      () => _settleAsk(msg, response.askUserStatus, at: response.askResolvedAt),
    );
    unawaited(_loadGroups(silent: true));
  }

  Widget _buildActivityTray(BotGroupModel group, double height) {
    final questions = {
      for (final activity in _liveActivities)
        if (activity.hasPendingQuestion &&
            activity.pendingInput!.id.isNotEmpty &&
            !_resolvedInputs.contains((group.id, activity.pendingInput!.id)))
          activity.pendingInput!.id: activity,
    };
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: height * .55),
      child: SingleChildScrollView(
        key: ValueKey(group.id),
        primary: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            DesktopBotGroupLiveWorkDock(
              liveActivities: _liveActivities,
              endpoint: widget.data.endpoint,
              expanded: _liveDockExpanded,
              focusedBotId: _focusedLiveBotId,
              onToggleExpanded: () =>
                  setState(() => _liveDockExpanded = !_liveDockExpanded),
              onSelectBot: (id) => setState(() => _focusedLiveBotId = id),
              onInterruptBot: (botId) => unawaited(
                widget.data.interruptBotGroup(
                  group.id,
                  botId: botId,
                  resetSession: true,
                ),
              ),
              onInterruptAll: () =>
                  unawaited(widget.data.interruptBotGroup(group.id)),
            ),
            for (final entry in questions.entries)
              ConstrainedBox(
                key: ValueKey(entry.key),
                constraints: const BoxConstraints(maxWidth: 720),
                child: DesktopAskUserCard(
                  request: entry.value.pendingInput!,
                  actorName: entry.value.botName,
                  useOptionLabels: true,
                  onSubmit: (answers) =>
                      _resolveGroupInput(group.id, entry.key, answers),
                  onSubmitExtended: (answers, skipped) => _resolveGroupInput(
                    group.id,
                    entry.key,
                    answers,
                    skipped: skipped,
                  ),
                  onCancel: () => _resolveGroupInput(
                    group.id,
                    entry.key,
                    const {},
                    cancel: true,
                  ),
                ),
              ),
            DesktopChatApprovalBar(
              liveActivities: _liveActivities,
              endpoint: widget.data.endpoint,
              onResolve: (approval, decision) async {
                try {
                  await widget.data.resolveBotGroupApproval(
                    group.id,
                    approval.sessionId,
                    approval.id,
                    decision,
                  );
                  if (mounted && _selectedGroup?.id == group.id) {
                    await _loadTimeline(group.id, useCache: false);
                  }
                } catch (error) {
                  if (mounted) desktopToast(context, '审批提交失败：$error');
                }
              },
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final group = _selectedGroup;
    return Row(
      children: [
        DesktopBotGroupSidebar(
          groups: _groups,
          selectedGroupId: group?.id,
          endpoint: widget.data.endpoint,
          collapsed: widget.directoryCollapsed ?? _sidebarCollapsed,
          loading: _loadingGroups,
          error: _groupError,
          onRetry: () => _loadGroups(),
          onPending: widget.needsInputStore == null
              ? null
              : () => setState(() {
                  _allPending = true;
                  _pendingAsksDrawerOpen = true;
                }),
          onToggleCollapsed: () {
            if (widget.onToggleDirectory != null) {
              widget.onToggleDirectory!();
            } else {
              setState(() => _sidebarCollapsed = !_sidebarCollapsed);
            }
          },
          onSelect: _selectGroup,
          onCreateGroup: () =>
              setState(() => _activeDrawer = _BotGroupDrawerKind.create),
          onOpenMarketplace: widget.onOpenMarketplace,
        ),
        Expanded(
          child: LayoutBuilder(
            builder: (_, constraints) {
              final isSettingsOrCreate =
                  _activeDrawer == _BotGroupDrawerKind.settings ||
                  _activeDrawer == _BotGroupDrawerKind.create;
              final boardOpen = _activeDrawer == _BotGroupDrawerKind.board;
              final dockSettingsInline =
                  (isSettingsOrCreate && constraints.maxWidth >= 1280) ||
                  (boardOpen &&
                      MediaQuery.sizeOf(context).width >= 1280 &&
                      constraints.maxWidth >= 830);
              final showOverlayDrawer =
                  _activeDrawer != null && !dockSettingsInline;

              return Stack(
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: group == null
                            ? _buildNoGroupEmpty(context)
                            : Column(
                                children: [
                                  DesktopBotGroupHeader(
                                    attentionCount:
                                        widget
                                            .boardCounts[group.id]
                                            ?.attention ??
                                        0,
                                    onOpenBoard: () => setState(
                                      () => _activeDrawer = boardOpen
                                          ? null
                                          : _BotGroupDrawerKind.board,
                                    ),
                                    group: group,
                                    endpoint: widget.data.endpoint,
                                    liveActivities: _liveActivities,
                                    flowOpen: _flowOpen,
                                    processExpanded: _processExpanded,
                                    activeDrawer: _activeDrawer?.name,
                                    onToggleFlow: () =>
                                        setState(() => _flowOpen = !_flowOpen),
                                    onToggleProcessExpanded: _toggleProcess,
                                    onOpenSessions: () => setState(() {
                                      _sessionAuditInitialBotId = null;
                                      _activeDrawer =
                                          _BotGroupDrawerKind.sessions;
                                    }),
                                    onOpenGit: () => setState(
                                      () => _activeDrawer =
                                          _BotGroupDrawerKind.git,
                                    ),
                                    onOpenFiles: () => setState(() {
                                      _filesInitialScope = null;
                                      _filesInitialPath = '';
                                      _filesInitialSelectedPath = '';
                                      _activeDrawer = _BotGroupDrawerKind.files;
                                    }),
                                    onOpenSchedules: () => setState(
                                      () => _activeDrawer =
                                          _BotGroupDrawerKind.schedules,
                                    ),
                                    onOpenSettings: () => setState(
                                      () => _activeDrawer =
                                          _BotGroupDrawerKind.settings,
                                    ),
                                    onSelectLiveBot: (botId) => setState(() {
                                      _focusedLiveBotId = botId;
                                      _liveDockExpanded = true;
                                    }),
                                    onMentionMember: _mention,
                                  ),
                                  Expanded(
                                    child: Stack(
                                      children: [
                                        Positioned.fill(
                                          child: NotificationListener<UserScrollNotification>(
                                            onNotification:
                                                _onUserScrollNotification,
                                            child: DesktopBotGroupFeed(
                                              streams: _streams.rows,
                                              onMention: _mention,
                                              onDismissAsk: _dismissAsk,
                                              onDecision: (msg, text) =>
                                                  _sendMessage(
                                                    targetGroupId: group.id,
                                                    content: text,
                                                    attachments: const [],
                                                    preferQueue: false,
                                                    forceInterrupt: false,
                                                    ask: msg,
                                                  ),
                                              scrollController: _feedScroll,
                                              group: group,
                                              messages: _messages,
                                              pendingMessages: _pendingMessages,
                                              liveActivities: _liveActivities,
                                              endpoint: widget.data.endpoint,
                                              processExpanded: _processExpanded,
                                              hasMoreOlder: _beforeSeq != null,
                                              loadingOlder: _loadingOlder,
                                              showJumpToLatest:
                                                  _showJumpToLatest,
                                              spotlightSeq: _spotlightSeq,
                                              seqKeys: _seqKeys,
                                              gitCapsule: (seq) {
                                                final changes =
                                                    _gitChanges[seq];
                                                if (changes == null) {
                                                  return null;
                                                }
                                                return BotGroupGitChangesCapsule(
                                                  api: widget.data.api,
                                                  endpoint:
                                                      widget.data.endpoint,
                                                  groupId: group.id,
                                                  changes: changes,
                                                );
                                              },
                                              onLoadOlder: _loadOlder,
                                              onJumpToLatest: _scrollToBottom,
                                              onJumpToSeq: _jumpToSeq,
                                              onOpenSessionsForBot: (botId) =>
                                                  setState(() {
                                                    _sessionAuditInitialBotId =
                                                        botId;
                                                    _activeDrawer =
                                                        _BotGroupDrawerKind
                                                            .sessions;
                                                  }),
                                              onSendDecision: (text) =>
                                                  _sendMessage(
                                                    targetGroupId: group.id,
                                                    content: text,
                                                    attachments: const [],
                                                    preferQueue: false,
                                                    forceInterrupt: false,
                                                  ),
                                              onPrefillInput: (text) {
                                                _composerController.text = text;
                                                _composerFocus.requestFocus();
                                              },
                                              onRetryPending: (pending) {
                                                setState(
                                                  () => _pendingMessages
                                                      .removeWhere(
                                                        (p) =>
                                                            p.id == pending.id,
                                                      ),
                                                );
                                                unawaited(
                                                  _sendMessage(
                                                    targetGroupId: group.id,
                                                    content: pending.content,
                                                    attachments:
                                                        pending.attachments,
                                                    preferQueue: false,
                                                    forceInterrupt: false,
                                                  ),
                                                );
                                              },
                                              onEditPending: (pending) {
                                                _editingPending = pending;
                                                setState(
                                                  () => _pendingMessages
                                                      .removeWhere(
                                                        (p) =>
                                                            p.id == pending.id,
                                                      ),
                                                );
                                                _composerController.text =
                                                    pending.content;
                                                _composerFocus.requestFocus();
                                              },
                                              onRemovePending: (id) => setState(
                                                () => _pendingMessages
                                                    .removeWhere(
                                                      (p) => p.id == id,
                                                    ),
                                              ),
                                              onRememberMessage: (msg) async {
                                                await DesktopChatRememberDialog.show(
                                                  context,
                                                  data: widget.data,
                                                  initialContent: msg.content,
                                                  defaultScope: 'group',
                                                  groupId: group.id,
                                                  messageId: msg.id,
                                                  botId: msg.senderBotId,
                                                );
                                              },
                                              onOpenFileLink: (href, label) {
                                                unawaited(
                                                  _openGroupFileLink(
                                                    group,
                                                    href,
                                                    label,
                                                  ),
                                                );
                                              },
                                              onOpenHtmlPreview: (url, title) {
                                                unawaited(
                                                  _openGroupHtmlPreview(
                                                    group,
                                                    url,
                                                    title,
                                                  ),
                                                );
                                              },
                                              onOpenHtmlAttachment: (att) {
                                                unawaited(
                                                  _openGroupHtmlAttachment(
                                                    group,
                                                    att,
                                                  ),
                                                );
                                              },
                                              onDownloadAttachment: (att) =>
                                                  _downloadGroupAttachment(
                                                    group,
                                                    att,
                                                  ),
                                              onOpenLiveBot: (botId) =>
                                                  setState(() {
                                                    _focusedLiveBotId = botId;
                                                    _liveDockExpanded = true;
                                                  }),
                                              onQuoteMessage: (msg) => setState(
                                                () => _draftQuote = MessageQuoteRef(
                                                  messageId: msg.id,
                                                  seq: msg.seq,
                                                  senderRole:
                                                      msg.senderType == 'user'
                                                      ? 'user'
                                                      : 'bot',
                                                  senderName: msg.senderName,
                                                  excerpt:
                                                      MessageQuoteRef.normalizeExcerpt(
                                                        msg.content,
                                                      ),
                                                ),
                                              ),
                                              onReeditMessage: (msg) => unawaited(
                                                _reeditController.beginReedit(
                                                  messageId: msg.id,
                                                  targetText: msg.content,
                                                  currentDraft:
                                                      _composerController.text,
                                                  running: _liveActivities
                                                      .isNotEmpty,
                                                  onConfirmReplace: (r) =>
                                                      showConfirmReplaceDraftDialog(
                                                        context,
                                                        running: r,
                                                      ),
                                                  onStop: () => widget.data
                                                      .interruptBotGroup(
                                                        group.id,
                                                      ),
                                                  onApplyText: (t) {
                                                    _composerController
                                                        .value = TextEditingValue(
                                                      text: t,
                                                      selection:
                                                          TextSelection.collapsed(
                                                            offset: t.length,
                                                          ),
                                                    );
                                                    _composerFocus
                                                        .requestFocus();
                                                  },
                                                ),
                                              ),
                                              onTransferMessage: (msg) => unawaited(
                                                BotGroupTransferDialog.show(
                                                  context,
                                                  data: widget.data,
                                                  sourceGroup: group,
                                                  sourceMessage: msg,
                                                  allGroups: _groups,
                                                  onTransferred: (res) =>
                                                      desktopToast(
                                                        context,
                                                        '已转交至 ${res.targetGroupName.isNotEmpty ? res.targetGroupName : res.targetGroupId}',
                                                      ),
                                                ),
                                              ),
                                            ),
                                          ),
                                        ),
                                        if (constraints.maxWidth >= 720 &&
                                            (_demandAnchors.isNotEmpty ||
                                                _demandHasMore))
                                          Positioned(
                                            left: 0,
                                            top: 0,
                                            bottom: 0,
                                            child: BotGroupDemandRail(
                                              anchors: _demandAnchors,
                                              activeSeq:
                                                  resolveActiveDemandAnchorSeq(
                                                    _demandAnchors,
                                                    _messages.isNotEmpty
                                                        ? _messages.last.seq
                                                        : 0,
                                                  ),
                                              hasMore: _demandHasMore,
                                              loadingMore:
                                                  _loadingDemandAnchors,
                                              onLoadOlder:
                                                  _demandNextBeforeSeq != null
                                                  ? () => unawaited(
                                                      _loadDemandAnchors(
                                                        group.id,
                                                        beforeSeq:
                                                            _demandNextBeforeSeq,
                                                      ),
                                                    )
                                                  : null,
                                              onJumpToSeq: _jumpToSeq,
                                            ),
                                          ),
                                        if (_flowOpen)
                                          Positioned(
                                            left: 12,
                                            right: 12,
                                            top: 8,
                                            child: BotGroupInteractionFlowPanel(
                                              messages: _messages,
                                              members: group.members,
                                              liveActivities: _liveActivities,
                                              endpoint: widget.data.endpoint,
                                              onClose: () => setState(
                                                () => _flowOpen = false,
                                              ),
                                              onJumpToSeq: _jumpToSeq,
                                              onOpenLiveBot: (botId) =>
                                                  setState(() {
                                                    _flowOpen = false;
                                                    _focusedLiveBotId = botId;
                                                    _liveDockExpanded = true;
                                                  }),
                                            ),
                                          ),
                                      ],
                                    ),
                                  ),
                                  if (_liveActivities.isNotEmpty)
                                    _buildActivityTray(
                                      group,
                                      constraints.maxHeight,
                                    )
                                  else if (_dispatchLabel != null)
                                    DesktopBotGroupDispatchCapsule(
                                      label: _dispatchLabel!,
                                      timedOut: _dispatchTimedOut,
                                      spinning: !_dispatchQueued,
                                      refreshing: _dispatchRefreshing,
                                      onRefresh: _refreshFromDispatchCapsule,
                                    ),
                                  DesktopBotGroupComposer(
                                    key: ValueKey((
                                      group.id,
                                      _editingPending?.id,
                                    )),
                                    headerBar: widget.needsInputStore == null
                                        ? null
                                        : BotGroupPendingAskBar(
                                            items: selectGroupPendingAskItems(
                                              widget.needsInputStore!.items,
                                              group.id,
                                            ),
                                            onJumpToSeq: _jumpToSeq,
                                            onOpenDrawer: () => setState(
                                              () =>
                                                  _pendingAsksDrawerOpen = true,
                                            ),
                                          ),
                                    quote: _draftQuote,
                                    onCancelQuote: () =>
                                        setState(() => _draftQuote = null),
                                    reeditActive: _reeditController.isActive,
                                    reeditBusy: _reeditController.busy,
                                    reeditError: _reeditController.errorMessage,
                                    onCancelReedit: () =>
                                        _reeditController.cancel(
                                          onClearText:
                                              _reeditController.isActive
                                              ? () =>
                                                    _composerController.clear()
                                              : null,
                                        ),
                                    initialAttachments:
                                        _editingPending?.attachments ??
                                        const [],
                                    controller: _composerController,
                                    focusNode: _composerFocus,
                                    members: group.members,
                                    liveActivities: _liveActivities,
                                    endpoint: widget.data.endpoint,
                                    enabled: group.enabled,
                                    sending: _sending,
                                    onSend:
                                        ({
                                          required content,
                                          required attachments,
                                          required preferQueue,
                                          required forceInterrupt,
                                        }) => _sendMessage(
                                          targetGroupId: group.id,
                                          content: content,
                                          attachments: attachments,
                                          preferQueue: preferQueue,
                                          forceInterrupt: forceInterrupt,
                                        ),
                                    onRestoreDraftFromFailure: () {
                                      final failedId = _lastFailedPendingId;
                                      if (failedId == null ||
                                          _selectedGroup?.id != group.id) {
                                        return;
                                      }
                                      setState(() {
                                        _pendingMessages.removeWhere(
                                          (item) => item.id == failedId,
                                        );
                                        _lastFailedPendingId = null;
                                      });
                                    },
                                    onInterruptAll: () => unawaited(
                                      widget.data.interruptBotGroup(group.id),
                                    ),
                                  ),
                                ],
                              ),
                      ),
                      if (dockSettingsInline) _buildDrawer(group),
                    ],
                  ),
                  if (showOverlayDrawer)
                    DesktopSheetOverlay(
                      onClose: () => setState(() => _activeDrawer = null),
                      child: _buildDrawer(group),
                    ),
                  if (_pendingAsksDrawerOpen && widget.needsInputStore != null)
                    Builder(
                      builder: (context) {
                        final activeGroupId = group?.id;
                        return BotGroupPendingAsksDrawer(
                          store: widget.needsInputStore!,
                          initialGroupId: _allPending ? null : activeGroupId,
                          onClose: () => setState(() {
                            _allPending = false;
                            _pendingAsksDrawerOpen = false;
                          }),
                          onJumpToGroupSeq: (gid, seq) {
                            setState(() {
                              _allPending = false;
                              _pendingAsksDrawerOpen = false;
                            });
                            if (gid == activeGroupId && seq > 0) {
                              _jumpToSeq(seq);
                            } else {
                              final matched = _groups
                                  .where((g) => g.id == gid)
                                  .firstOrNull;
                              if (matched != null) {
                                _selectGroup(
                                  matched,
                                  jumpSeq: seq > 0 ? seq : null,
                                );
                              }
                            }
                          },
                        );
                      },
                    ),
                ],
              );
            },
          ),
        ),
      ],
    );
  }

  Future<void> _openGroupFileLink(
    BotGroupModel group,
    String href,
    String label,
  ) async {
    final candidateRoots = <String?>[
      if (group.workspacePath?.trim().isNotEmpty == true) group.workspacePath,
    ];
    // 仅本机环回连接允许本机全路径直达；远程连接跳过本机实体探测，直接交由远端 resolveBotGroupFileLink 解析。
    final localEntity = shouldAllowDesktopLocalDirectRead(widget.data.endpoint)
        ? resolveDesktopLocalEntity(href, candidateRoots: candidateRoots)
        : null;
    if (localEntity != null) {
      await desktopOpenTargetFilePreview(
        context,
        data: widget.data,
        section: DesktopSection.groups,
        ownerId: group.id,
        rawHref: href,
        label: label,
        workspacePath: group.workspacePath,
        candidateRoots: candidateRoots,
      );
      return;
    }

    try {
      final resolved = await widget.data.api.resolveBotGroupFileLink(
        widget.data.endpoint,
        groupId: group.id,
        href: href,
      );
      if (!mounted) return;
      final lower = resolved.relativePath.toLowerCase();
      if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        await _showResolvedHtmlDialog(
          groupId: group.id,
          scope: resolved.scope,
          relativePath: resolved.relativePath,
          fileName: resolved.displayName,
        );
        return;
      }
      final parts = resolved.relativePath.replaceAll('\\', '/').split('/');
      final parentDir = parts.length > 1
          ? parts.sublist(0, parts.length - 1).join('/')
          : '';
      setState(() {
        _filesInitialScope = resolved.scope;
        _filesInitialPath = parentDir;
        _filesInitialSelectedPath = resolved.relativePath;
        _activeDrawer = _BotGroupDrawerKind.files;
      });
    } catch (_) {
      if (!mounted) return;
      final parsed = parseDesktopFileTarget(
        href,
        workspacePath: group.workspacePath,
      );
      if (parsed.filePath.isNotEmpty && path.isAbsolute(parsed.filePath)) {
        desktopToast(context, '未找到本机文件，且不在当前群目录内：${parsed.filePath}');
        return;
      }
      setState(() {
        _filesInitialScope = null;
        _filesInitialPath = '';
        _filesInitialSelectedPath = '';
        _activeDrawer = _BotGroupDrawerKind.files;
      });
    }
  }

  Widget _buildNoGroupEmpty(BuildContext context) => DesktopDirectoryStatus(
    loading: _loadingGroups,
    failed: _groupError != null,
    empty: '选择或新建一个协作群开始协作',
    action: '新建协作群',
    onRetry: () => _loadGroups(),
    onAction: () => setState(() => _activeDrawer = _BotGroupDrawerKind.create),
  );
  Widget _buildDrawer(BotGroupModel? group) {
    void close() => setState(() => _drawerKind = null);
    if (_activeDrawer == _BotGroupDrawerKind.create || group == null) {
      return DesktopBotGroupSettingsDrawer(
        key: _settingsKey,
        api: widget.data.api,
        endpoint: widget.data.endpoint,
        onSaved: (saved) {
          close();
          _resetFeed();
          _selectedGroup = saved;
          unawaited(_loadGroups());
        },
        onResetContext: close,
        onDeleted: close,
        onClose: close,
      );
    }
    return switch (_activeDrawer!) {
      _BotGroupDrawerKind.board => SizedBox(
        width: 380,
        child: DesktopTaskBoard(
          realtime: _realtime,
          realtimeEvents: widget.realtimeEvents,
          data: widget.data,
          foreground: widget.foreground,
          initialGroupId: group.id,
          onJump: _jumpFromBoard,
          onClose: close,
          onGlobal: widget.onGlobalBoard,
          onBadgeSync: widget.onBadgeSync,
        ),
      ),
      _BotGroupDrawerKind.files => DesktopBotGroupFilesSheet(
        api: widget.data.api,
        endpoint: widget.data.endpoint,
        group: group,
        initialScope: _filesInitialScope,
        initialPath: _filesInitialPath,
        initialSelectedPath: _filesInitialSelectedPath,
        onClose: close,
      ),
      _BotGroupDrawerKind.sessions => DesktopBotGroupSessionsSheet(
        api: widget.data.api,
        endpoint: widget.data.endpoint,
        group: group,
        liveActivities: _liveActivities,
        initialBotId: _sessionAuditInitialBotId,
        onClose: close,
      ),
      _BotGroupDrawerKind.git => DesktopWorkspaceGitSheet(
        groupId: group.id,
        api: widget.data.api,
        endpoint: widget.data.endpoint,
        workspacePath: group.workspacePath ?? '',
        onClose: close,
      ),
      _BotGroupDrawerKind.schedules => DesktopBotGroupSchedulesSheet(
        onChanged: () => unawaited(_loadGroups(silent: true)),
        api: widget.data.api,
        endpoint: widget.data.endpoint,
        group: group,
        onClose: close,
      ),
      _BotGroupDrawerKind.settings => DesktopBotGroupSettingsDrawer(
        key: _settingsKey,
        api: widget.data.api,
        endpoint: widget.data.endpoint,
        initialGroup: group,
        onSaved: (saved) {
          close();
          _selectedGroup = saved;
          unawaited(_loadGroups(silent: true));
        },
        onResetContext: () async {
          await widget.data.resetBotGroupContext(group.id);
          close();
          await _loadTimeline(group.id);
        },
        onDeleted: () {
          close();
          _resetFeed();
          _selectedGroup = null;
          unawaited(_loadGroups());
        },
        onClose: close,
      ),
      _BotGroupDrawerKind.create => const SizedBox.shrink(),
    };
  }
}
