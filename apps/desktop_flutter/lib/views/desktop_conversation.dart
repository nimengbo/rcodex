import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:rcodex_core/rcodex_core.dart';
import 'package:rcodex_protocol/models/approval_request.dart';
import 'package:rcodex_protocol/models/input_request.dart';
import 'package:rcodex_protocol/models/memory_center.dart';
import 'package:rcodex_protocol/models/message_quote_ref.dart';
import 'package:rcodex_protocol/models/remote_session.dart';
import 'package:rcodex_protocol/models/session_attachment.dart';
import 'package:rcodex_protocol/models/session_returned_attachment.dart';
import 'package:rcodex_protocol/models/session_followup_queue.dart';
import 'package:rcodex_protocol/models/session_plan_snapshot.dart';
import 'package:rcodex_protocol/models/session_subagent_snapshot.dart';
import 'package:rcodex_protocol/models/session_token_usage.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../gateway/desktop_chat_models.dart';
import '../gateway/desktop_data.dart';
import '../gateway/desktop_realtime.dart';
import 'desktop_approval_bar.dart';
import 'desktop_composer.dart';
import 'desktop_conversation_message.dart';
import 'desktop_conversation_support.dart';
import 'desktop_conversation_takeover.dart';
import 'desktop_file_preview.dart';
import 'desktop_memory_widgets.dart';
import 'desktop_plan_checklist.dart';
import 'desktop_session_subagents.dart';
import 'desktop_view_parts.dart';
import 'desktop_workspace_parts.dart';
import 'desktop_workspace_browser.dart';
import 'desktop_inspector.dart';
import 'plugins/plugin_host_overlay.dart';
import 'sessions/session_cold_start_guide.dart';
import 'sessions/session_followup_queue_model.dart';
import 'sessions/session_queue_actions.dart';
import 'shared/message_reedit_controller.dart';

part 'desktop_session_header.dart';
part 'desktop_session_history.dart';

/// 会话工作区 LRU 快照（IF-03）：切换标签时 0ms 还原消息流、滚动位置与审批状态。
@immutable
final class DesktopSessionViewSnapshot {
  const DesktopSessionViewSnapshot({
    required this.messages,
    this.olderCursor,
    this.scrollOffset = 0,
    this.stickToBottom = true,
    this.approvals = const [],
    this.inputRequests = const [],
    this.activePlan,
    this.subagents,
    this.provider = 'codex',
    this.providerConfigId,
    this.modelLabel = 'gpt-5.3-codex',
    this.reasoningEffort = 'medium',
    this.serviceTier,
    this.permissionMode = DesktopPermissionMode.ask,
    this.memoryMode = 'auto',
    this.contextPercent = 0.0,
    this.contextUsedTokens,
    this.contextWindowTokens,
  });

  final List<DesktopRichMessage> messages;
  final String? olderCursor;
  final double scrollOffset;
  final bool stickToBottom;
  final List<ApprovalRequestModel> approvals;
  final List<InputRequestModel> inputRequests;
  final SessionPlanSnapshotModel? activePlan;
  final SessionSubagentSnapshotModel? subagents;
  final String provider;
  final String? providerConfigId;
  final String modelLabel;
  final String reasoningEffort;
  final String? serviceTier;
  final DesktopPermissionMode permissionMode;
  final String memoryMode;
  final double contextPercent;
  final int? contextUsedTokens;
  final int? contextWindowTokens;
}

/// 会话与跨端对话主容器（CR-01~06 / IF-03 / IF-04）：
/// - 接入 `sessionHistoryRich` / `taskBotHistoryRich` 强类型消息流；
/// - 并行接入 `/sessions/:id/events` 增量流与 `/console-ws` 实时失效通知；
/// - 打通运行时配置持久化、记忆模式切换、中途引导与打断等待空闲闭环；
/// - 挂载 Docked Active Plan、子代理状态网格、即时审批条与提问卡片。
final class DesktopConversation extends StatefulWidget {
  const DesktopConversation({
    super.key,
    required this.section,
    required this.data,
    required this.entry,
    required this.foreground,
    required this.onInspect,
    this.showHeader = true,
    this.showHeaderDivider = true,
    this.initialSnapshot,
    this.initialDraft,
    this.onSnapshotChanged,
    this.onDraftChanged,
    this.onApprovalChange,
    this.sharedRealtime,
    this.onOpenProviders,
  });

  final DesktopSection section;
  final DesktopData data;
  final DesktopEntry entry;
  final bool foreground;
  final ValueChanged<DesktopEntry> onInspect;
  final bool showHeader;
  final bool showHeaderDivider;
  final DesktopSessionViewSnapshot? initialSnapshot;
  final String? initialDraft;
  final void Function(String sessionId, DesktopSessionViewSnapshot snapshot)?
  onSnapshotChanged;
  final void Function(String sessionId, String draft)? onDraftChanged;
  final void Function(String sessionId, int count)? onApprovalChange;
  final DesktopRealtimeClient? sharedRealtime;
  final VoidCallback? onOpenProviders;

  @override
  State<DesktopConversation> createState() => _DesktopConversationState();
}

final class _DesktopConversationState extends State<DesktopConversation> {
  static const _maxLiveMessages = 240;
  static const _foregroundPollInterval = Duration(seconds: 4);

  late final DesktopChatScrollCoordinator _scrollCoordinator =
      DesktopChatScrollCoordinator(
        onShowJumpChanged: (show) {
          if (mounted && show != _showJumpBottom) {
            setState(() => _showJumpBottom = show);
          }
        },
      );
  ScrollController get _scroll => _scrollCoordinator.controller;
  late DesktopEntry _entry;
  List<DesktopRichMessage>? _messages;
  String? _olderCursor;
  String? _cursor;
  var _loading = false;
  var _loadGeneration = 0;
  var _failed = false;
  var _mutating = false;
  var _showJumpBottom = false;

  bool get _isActivelyStreaming =>
      _entry.running ||
      (_messages?.any((m) => m.streaming || m.hasRunningTrace) ?? false);

  String _provider = 'codex';
  String? _providerDisplayName;
  String? _providerConfigId;
  String _modelLabel = 'gpt-5.3-codex';
  String _reasoningEffort = 'medium';
  String? _serviceTier;
  DesktopPermissionMode _permissionMode = DesktopPermissionMode.ask;
  String _memoryMode = 'auto';

  double _contextPercent = 0.0;
  bool get _isAgySession =>
      widget.section == DesktopSection.sessions &&
      (_entry.provider ?? _provider) == 'antigravity';

  int? _contextUsedTokens;
  int? _contextWindowTokens;
  double? _activeTurnTps;

  String? _prefillText;
  int _prefillNonce = 0;
  final _queueController = SessionFollowUpQueueController();
  final _reeditController = MessageReeditController();
  MessageQuoteRef? _draftQuote;
  String _currentDraftText = '';
  String? _highlightedMessageId;
  Timer? _highlightTimer;
  bool? _hasEnabledProviders;

  List<ApprovalRequestModel> _approvals = const [];
  List<InputRequestModel> _inputRequests = const [];
  int _inputGeneration = 0;
  Timer? _inputRefreshTimer;
  bool _inputLoading = false;
  bool _inputDirty = false;
  int _inputRevision = 0;
  final _closedInputs = <String>{};
  String? _busyApprovalId;
  var _approvalGeneration = 0;
  Timer? _approvalRefreshTimer;
  String? _busyInputId;

  SessionPlanSnapshotModel? _activePlan;
  var _planExpanded = false;
  SessionSubagentSnapshotModel? _subagents;

  String? _forgetQuery;
  List<MemoryEntrySummaryModel>? _forgetCandidates;

  Timer? _pollTimer;
  GatewaySocket? _liveSocket;
  StreamSubscription<GatewayEvent>? _liveSubscription;
  StreamSubscription<bool>? _liveConnectionSub;
  SessionLiveEventBatcher? _liveBatcher;
  var _liveGeneration = 0;
  var _liveConnected = false;

  DesktopRealtimeClient? _realtimeClient;
  StreamSubscription<DesktopRealtimeEvent>? _realtimeSub;
  StreamSubscription<DesktopRealtimeStatus>? _realtimeStatusSub;
  Timer? _disconnectBannerTimer;
  var _showRealtimeDisconnectedBanner = false;

  @override
  void initState() {
    super.initState();
    _entry = widget.entry;
    _currentDraftText = widget.initialDraft ?? '';
    _queueController.addListener(_onRound3StateChanged);
    _reeditController.addListener(_onRound3StateChanged);
    _restoreSnapshot(widget.initialSnapshot);
    _scrollCoordinator.attach();
    _syncForegroundPolling();
    _syncRealtimeClient();
    unawaited(_bootstrap());
    unawaited(_checkEnabledProviders());
  }

  void _onRound3StateChanged() {
    if (mounted) setState(() {});
  }

  void _reeditMessage(DesktopRichMessage msg) {
    unawaited(
      _reeditController.beginReedit(
        messageId: msg.id,
        targetText: msg.text,
        currentDraft: _currentDraftText,
        running: _entry.running,
        onConfirmReplace: (isRunning) =>
            showConfirmReplaceDraftDialog(context, running: isRunning),
        onStop: () => widget.data.interruptSession(_entry.id),
        onApplyText: (text) {
          if (!mounted) return;
          setState(() {
            _prefillText = text;
            _prefillNonce += 1;
          });
        },
      ),
    );
  }

  void _jumpToQuotedMessage(DesktopRichMessage msg) {
    final targetId = resolveQuotedMessageTargetId(_messages, msg.quote);
    if (targetId == null) {
      showQuoteTargetMissingSnack(context);
      return;
    }
    _highlightTimer?.cancel();
    setState(() => _highlightedMessageId = targetId);
    final duration = MediaQuery.disableAnimationsOf(context)
        ? const Duration(milliseconds: 600)
        : const Duration(milliseconds: 1200);
    _highlightTimer = Timer(duration, () {
      if (mounted && _highlightedMessageId == targetId) {
        setState(() => _highlightedMessageId = null);
      }
    });
  }

  Future<void> _checkEnabledProviders() async {
    if (widget.section != DesktopSection.sessions) return;
    try {
      final providers = await desktopSharedApi(widget.data)
          .fetchProviders(widget.data.endpoint);
      if (!mounted) return;
      final hasEnabled = providers.any((p) => p.enabled);
      if (_hasEnabledProviders != hasEnabled) {
        setState(() => _hasEnabledProviders = hasEnabled);
      }
    } catch (_) {}
  }

  void _restoreSnapshot(DesktopSessionViewSnapshot? snapshot) {
    if (snapshot == null) return;
    _messages = snapshot.messages;
    _olderCursor = snapshot.olderCursor;
    _scrollCoordinator.reset(stickToBottom: snapshot.stickToBottom);
    _showJumpBottom = false;
    _approvals =
        widget.onApprovalChange != null && widget.entry.pendingApprovals == 0
        ? const []
        : snapshot.approvals;
    _inputRequests = snapshot.inputRequests;
    _activePlan = snapshot.activePlan;
    _subagents = snapshot.subagents;
    _provider = snapshot.provider;
    _providerConfigId = snapshot.providerConfigId;
    _modelLabel = snapshot.modelLabel;
    _reasoningEffort = snapshot.reasoningEffort;
    _serviceTier = snapshot.serviceTier;
    _permissionMode = snapshot.permissionMode;
    _memoryMode = snapshot.memoryMode;
    _contextPercent = snapshot.contextPercent;
    _contextUsedTokens = snapshot.contextUsedTokens;
    _contextWindowTokens = snapshot.contextWindowTokens;
    if (!snapshot.stickToBottom && snapshot.scrollOffset > 0) {
      _scrollCoordinator.restoreOffset(() => mounted, snapshot.scrollOffset);
    }
  }

  DesktopSessionViewSnapshot? _captureSnapshot() {
    final messages = _messages;
    if (messages == null || _cursor != null) return null;
    final offset = _scroll.hasClients ? _scroll.position.pixels : 0.0;
    return DesktopSessionViewSnapshot(
      messages: messages,
      olderCursor: _olderCursor,
      scrollOffset: offset,
      stickToBottom: _scrollCoordinator.stickToBottom,
      approvals: _approvals,
      inputRequests: _inputRequests,
      activePlan: _activePlan,
      subagents: _subagents,
      provider: _provider,
      providerConfigId: _providerConfigId,
      modelLabel: _modelLabel,
      reasoningEffort: _reasoningEffort,
      serviceTier: _serviceTier,
      permissionMode: _permissionMode,
      memoryMode: _memoryMode,
      contextPercent: _contextPercent,
      contextUsedTokens: _contextUsedTokens,
      contextWindowTokens: _contextWindowTokens,
    );
  }

  void _emitSnapshot() {
    if (widget.section != DesktopSection.sessions) return;
    final snap = _captureSnapshot();
    if (snap != null) widget.onSnapshotChanged?.call(_entry.id, snap);
  }

  void _resetInputSync() {
    _inputGeneration++;
    _inputRefreshTimer?.cancel();
    _inputLoading = _inputDirty = false;
    _closedInputs.clear();
    _busyInputId = null;
  }

  Future<void> _bootstrap() async {
    await _load(silent: _messages != null, includeMetadata: true);
    if (!mounted) return;
    if (widget.section == DesktopSection.sessions) {
      unawaited(_loadApprovals());
      unawaited(_loadInputRequests());
      if (widget.foreground) unawaited(_connectLive());
    }
  }

  void _detachRealtime(DesktopRealtimeClient? shared) {
    _realtimeSub?.cancel();
    _realtimeSub = null;
    _realtimeStatusSub?.cancel();
    _realtimeStatusSub = null;
    _disconnectBannerTimer?.cancel();
    _disconnectBannerTimer = null;
    _showRealtimeDisconnectedBanner = false;
    if (_realtimeClient != shared) unawaited(_realtimeClient?.dispose());
    _realtimeClient = null;
  }

  void _syncRealtimeClient() {
    if (!widget.foreground || widget.section != DesktopSection.sessions) {
      _detachRealtime(widget.sharedRealtime);
      return;
    }
    if (_realtimeClient != null) return;
    final client =
        widget.sharedRealtime ?? DesktopRealtimeClient(widget.data.endpoint);
    _realtimeClient = client;
    _realtimeSub = client.events.listen(_onRealtimeEvent);
    _realtimeStatusSub = client.statuses.listen(_onRealtimeStatusChanged);
    if (widget.sharedRealtime == null) client.connect();
  }

  void _onRealtimeStatusChanged(DesktopRealtimeStatus status) {
    if (!mounted) return;
    if (status == DesktopRealtimeStatus.connected) {
      _disconnectBannerTimer?.cancel();
      _disconnectBannerTimer = null;
      if (_showRealtimeDisconnectedBanner) {
        setState(() => _showRealtimeDisconnectedBanner = false);
      }
      return;
    }
    if (status == DesktopRealtimeStatus.reconnecting ||
        status == DesktopRealtimeStatus.disconnected) {
      _disconnectBannerTimer ??= Timer(const Duration(seconds: 3), () {
        if (mounted &&
            (_realtimeClient?.status == DesktopRealtimeStatus.reconnecting ||
                _realtimeClient?.status == DesktopRealtimeStatus.disconnected)) {
          setState(() => _showRealtimeDisconnectedBanner = true);
        }
      });
    }
  }

  void _onRealtimeEvent(DesktopRealtimeEvent event) {
    if (!mounted || widget.section != DesktopSection.sessions) return;
    if (event is ConsoleSnapshotEvent) {
      _scheduleInputRefresh();
      _scheduleApprovalRefresh();
    }
    if (event is ConsoleSessionsUpdateEvent) {
      if (event.requiresReconcile ||
          event.approvalNotices.contains(_entry.id)) {
        _scheduleApprovalRefresh();
      }
      if (event.sessionIds.isEmpty || event.sessionIds.contains(_entry.id)) {
        _scheduleInputRefresh();
      }
      return;
    }
    if (event is SessionUsageUpdatedEvent && event.sessionId == _entry.id) {
      // AGY usage.updated 是累计消耗，不能当作当前上下文。
      final total = _isAgySession ? null : event.totalTokens;
      final tps = event.avgTps ?? event.currentTps;
      if (((total != null && total > 0) || (tps != null && tps > 0)) &&
          mounted) {
        final window = _contextWindowTokens ?? 200000;
        setState(() {
          if (total != null && total > 0) {
            _contextUsedTokens = total;
            _contextWindowTokens = window;
            _contextPercent = (total / window).clamp(0.0, 1.0);
          }
          if (tps != null && tps > 0) {
            _activeTurnTps = tps;
          }
        });
      }
    }
  }

  void _followBottomIfSticking() =>
      _scrollCoordinator.followBottomIfSticking(() => mounted);

  void _scrollToBottom({bool animated = true}) =>
      _scrollCoordinator.scrollToBottom(() => mounted, animated: animated);

  void _openTurnFile(DesktopSessionTurnFileItem file) {
    final data = widget.data;
    final sessionId = _entry.id;
    final path = file.path;
    var cursor = 0;
    var page = data.diff(sessionId, path, cursor);
    showDialog<void>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, update) {
          void load(int offset) => update(() {
            cursor = offset;
            page = data.diff(sessionId, path, offset);
          });
          return AlertDialog(
            title: Text(path, maxLines: 2, overflow: TextOverflow.ellipsis),
            content: SizedBox(
              width: 880,
              height: 560,
              child: FutureBuilder(
                future: page,
                builder: (context, snapshot) {
                  if (snapshot.connectionState != ConnectionState.done) {
                    return const Center(child: DesktopSpinner());
                  }
                  if (snapshot.hasError) {
                    return Center(
                      child: DesktopButton(
                        onPressed: () => load(cursor),
                        child: const Text('无法读取差异，重试'),
                      ),
                    );
                  }
                  final chunk = snapshot.requireData;
                  final next = chunk.nextCursor;
                  final diff = chunk.diff.length > 65536
                      ? '${chunk.diff.substring(0, 65536)}\n…'
                      : chunk.diff;
                  return Column(
                    children: [
                      Expanded(
                        child: SingleChildScrollView(
                          key: ValueKey(cursor),
                          child: chunk.diff.isEmpty
                              ? const Text('没有可预览的文本差异')
                              : DesktopDiffBlock(
                                  title: path,
                                  diff: diff,
                                  split: true,
                                ),
                        ),
                      ),
                      if (next != null && next > cursor)
                        DesktopButton(
                          onPressed: () => load(next),
                          child: const Text('下一段'),
                        ),
                    ],
                  );
                },
              ),
            ),
            actions: [
              DesktopButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('关闭'),
              ),
            ],
          );
        },
      ),
    );
  }

  @override
  void didUpdateWidget(covariant DesktopConversation oldWidget) {
    super.didUpdateWidget(oldWidget);
    final endpointChanged =
        oldWidget.data.endpoint.baseUrl != widget.data.endpoint.baseUrl ||
        oldWidget.data.endpoint.token != widget.data.endpoint.token;
    if (endpointChanged || oldWidget.sharedRealtime != widget.sharedRealtime) {
      _detachRealtime(oldWidget.sharedRealtime);
      _syncRealtimeClient();
    }
    if (endpointChanged ||
        oldWidget.entry.id != widget.entry.id ||
        oldWidget.section != widget.section) {
      if (!endpointChanged) _emitSnapshot();
      _loadGeneration++;
      _loading = false;
      _busyApprovalId = null;
      _entry = widget.entry;
      _messages = null;
      _olderCursor = null;
      _cursor = null;
      _failed = false;
      _approvals = const [];
      _inputRequests = const [];
      _activePlan = null;
      _subagents = null;
      _forgetCandidates = null;
      _forgetQuery = null;
      _contextPercent = 0;
      _contextUsedTokens = null;
      _contextWindowTokens = null;
      _activeTurnTps = null;
      _providerDisplayName = null;
      _draftQuote = null;
      _highlightedMessageId = null;
      _highlightTimer?.cancel();
      _currentDraftText = widget.initialDraft ?? '';
      _reeditController.resetForContextChange();
      _approvalGeneration += 1;
      _approvalRefreshTimer?.cancel();
      _scrollCoordinator.reset(stickToBottom: true);
      _showJumpBottom = false;
      if (!endpointChanged) _restoreSnapshot(widget.initialSnapshot);
      _resetInputSync();
      _syncForegroundPolling();
      _syncRealtimeClient();
      unawaited(_restartConversation());
      return;
    }
    if (oldWidget.entry.pendingApprovals != widget.entry.pendingApprovals) {
      _approvalGeneration++;
      _entry = _entry.withActivity(count: widget.entry.pendingApprovals);
      if (widget.entry.pendingApprovals == 0) {
        _approvalRefreshTimer?.cancel();
        _approvals = const [];
      } else if (_approvals.length != widget.entry.pendingApprovals) {
        _scheduleApprovalRefresh();
      }
    }
    if (oldWidget.foreground != widget.foreground) {
      _syncForegroundPolling();
      _syncRealtimeClient();
      if (widget.foreground &&
          desktopConversationShouldPoll(widget.section, widget.foreground)) {
        unawaited(_load(silent: true));
      }
      if (widget.foreground && widget.section == DesktopSection.sessions) {
        _scheduleApprovalRefresh();
        unawaited(_loadInputRequests());
        unawaited(_connectLive());
      } else {
        unawaited(_disconnectLive());
      }
    }
  }

  void _syncForegroundPolling() {
    _pollTimer?.cancel();
    _pollTimer = null;
    if (!desktopConversationShouldPoll(
      widget.section,
      widget.foreground,
      liveConnected: _liveConnected,
    )) {
      return;
    }
    _pollTimer = Timer.periodic(_foregroundPollInterval, (_) {
      if (!mounted ||
          !desktopConversationShouldPoll(
            widget.section,
            widget.foreground,
            liveConnected: _liveConnected,
          )) {
        _pollTimer?.cancel();
        _pollTimer = null;
        return;
      }
      if (_cursor == null) unawaited(_load(silent: true));
      unawaited(_loadInputRequests());
      unawaited(_loadApprovals());
    });
  }

  Future<void> _restartConversation() async {
    await _disconnectLive();
    await _load(silent: _messages != null, includeMetadata: true);
    if (!mounted) return;
    if (widget.section == DesktopSection.sessions) {
      unawaited(_loadApprovals());
      unawaited(_loadInputRequests());
      if (widget.foreground) unawaited(_connectLive());
    }
  }

  Future<void> _connectLive() async {
    if (!mounted ||
        !widget.foreground ||
        widget.section != DesktopSection.sessions) {
      return;
    }
    await _disconnectLive();
    if (!mounted ||
        !widget.foreground ||
        widget.section != DesktopSection.sessions) {
      return;
    }

    final generation = ++_liveGeneration;
    final batcher = SessionLiveEventBatcher(
      scheduleFlush: (callback) {
        WidgetsBinding.instance.addPostFrameCallback((_) => callback());
        WidgetsBinding.instance.ensureVisualUpdate();
      },
      onFlush: (batch) {
        if (mounted && generation == _liveGeneration) {
          _applyLiveBatch(batch);
        }
      },
    );
    _liveBatcher = batcher;
    final socket = _liveSocket ??= GatewaySocket(
      loadClientInstanceId: _loadClientInstanceId,
    );
    _liveConnectionSub = socket.connectionState.listen((connected) {
      if (!mounted || generation != _liveGeneration) return;
      final wasConnected = _liveConnected;
      _liveConnected = connected;
      _syncForegroundPolling();
      if (connected && !wasConnected) {
        _scheduleInputRefresh();
        _scheduleApprovalRefresh();
      }
      if (connected &&
          !wasConnected &&
          _cursor == null &&
          !_isActivelyStreaming) {
        unawaited(_load(silent: true));
      }
    });
    final stream = socket.connect(
      widget.data.endpoint,
      sessionId: _entry.id,
      includeRaw: false,
      clientType: 'desktop',
    );
    _liveSubscription = stream.listen((event) {
      if (!mounted || generation != _liveGeneration) return;
      final eventSessionId = event.sessionId ?? event.payload?['sessionId'];
      if (eventSessionId != null && eventSessionId != _entry.id) return;
      if (event.type == 'input-requested' || event.type == 'input-resolved') {
        _observeInput(event);
        return;
      }
      final timeline = DesktopConversationProjection.timelinePageFromEvent(
        event,
      );
      if (timeline != null) {
        batcher.addTimeline(timeline);
      } else {
        batcher.addEvent(event);
      }
    }, onError: (_) {});
  }

  Future<void> _disconnectLive() async {
    _liveGeneration += 1;
    _liveConnected = false;
    final connSub = _liveConnectionSub;
    _liveConnectionSub = null;
    await connSub?.cancel();
    final subscription = _liveSubscription;
    _liveSubscription = null;
    await subscription?.cancel();
    _liveBatcher?.dispose();
    _liveBatcher = null;
    await _liveSocket?.disconnect();
    if (mounted) _syncForegroundPolling();
  }

  Future<void> _disposeLive() async {
    await _disconnectLive();
    await _liveSocket?.dispose();
    _liveSocket = null;
  }

  Future<String> _loadClientInstanceId() async {
    final hostname = Platform.localHostname.trim();
    return hostname.isEmpty ? 'desktop' : 'desktop-$hostname';
  }

  void _applyAgyContext(SessionTokenUsageModel usage) {
    final used = usage.lastEventTokens;
    if (used == null || usage.preserveLastEventTokens) return;
    _contextUsedTokens = used;
    if (usage.modelContextWindow > 0) {
      _contextWindowTokens = usage.modelContextWindow;
    }
    final window = _contextWindowTokens;
    _contextPercent = window != null && window > 0
        ? (used / window).clamp(0.0, 1.0)
        : 0.0;
  }

  Future<void> _loadEventSnapshot([SessionEventPage? cached]) async {
    if (!mounted || widget.section != DesktopSection.sessions) return;
    final sessionId = _entry.id;
    try {
      final page = cached ?? await desktopSharedApi(widget.data).fetchSessionEventPage(
        widget.data.endpoint,
        sessionId,
        limit: 160,
        includeRaw: false,
      );
      if (!mounted || sessionId != _entry.id) return;
      final plan = desktopExtractLatestPlan(
        page.events,
        completeIfTerminal: !_entry.running,
      );
      final subagents = desktopExtractSubagents(
        page.events,
        provider: _provider,
      );
      final usage = page.tokenUsage;
      setState(() {
        if (plan != null) _activePlan = plan;
        if (subagents != null) _subagents = subagents;
        if (usage != null && _isAgySession) {
          _applyAgyContext(usage);
        } else if (usage != null && usage.modelContextWindow > 0) {
          final used = usage.lastTokens > 0
              ? usage.lastTokens
              : usage.totalTokens;
          _contextUsedTokens = used;
          _contextWindowTokens = usage.modelContextWindow;
          _contextPercent = (used / usage.modelContextWindow).clamp(0.0, 1.0);
        }
      });
    } catch (_) {}
  }

  void _scheduleApprovalRefresh() {
    if (_approvalRefreshTimer?.isActive == true) return;
    _approvalRefreshTimer = Timer(
      const Duration(milliseconds: 180),
      _loadApprovals,
    );
  }

  Future<void> _loadApprovals() async {
    if (!mounted || widget.section != DesktopSection.sessions) return;
    final sessionId = _entry.id;
    final generation = ++_approvalGeneration;
    try {
      final approvals = await widget.data.pendingApprovals(sessionId);
      if (!mounted ||
          sessionId != _entry.id ||
          generation != _approvalGeneration) {
        return;
      }
      final boundedApprovals = approvals
          .take(desktopConversationMaxApprovals)
          .toList(growable: false);
      if (!listEquals(_approvals, boundedApprovals)) {
        setState(() => _approvals = boundedApprovals);
      }
    } catch (_) {}
  }

  void _closeInput(String id) {
    _inputRevision++;
    _closedInputs.add(id);
    if (_closedInputs.length > 128) _closedInputs.remove(_closedInputs.first);
    setState(
      () => _inputRequests = _inputRequests
          .where((item) => item.id != id)
          .toList(),
    );
  }

  void _observeInput(GatewayEvent event) {
    _scheduleInputRefresh();
    final raw = event.payload?['request'];
    if (raw is! Map) return;
    final request = InputRequestModel.fromJson(raw.cast<String, dynamic>());
    if (request.id.isEmpty ||
        (request.sessionId.isNotEmpty && request.sessionId != _entry.id)) {
      return;
    }
    if (event.type == 'input-resolved') {
      _closeInput(request.id);
    } else if (request.isPending && !_closedInputs.contains(request.id)) {
      _inputRevision++;
      final next = {for (final item in _inputRequests) item.id: item};
      next[request.id] = next[request.id]?.latest(request) ?? request;
      setState(
        () => _inputRequests = next.values.take(8).toList(growable: false),
      );
    }
  }

  void _scheduleInputRefresh() {
    if (_inputRefreshTimer?.isActive == true) return;
    _inputRefreshTimer = Timer(const Duration(milliseconds: 250), () {
      if (mounted && widget.foreground) unawaited(_loadInputRequests());
    });
  }

  Future<void> _loadInputRequests() async {
    if (!mounted || widget.section != DesktopSection.sessions) return;
    final generation = _inputGeneration;
    _inputRefreshTimer?.cancel();
    if (_inputLoading || _busyInputId != null) {
      _inputDirty = true;
      return;
    }
    _inputLoading = true;
    _inputDirty = false;
    final revision = _inputRevision;
    try {
      final rows = await desktopSharedApi(
        widget.data,
      ).fetchInputRequests(widget.data.endpoint, _entry.id, pendingOnly: true);
      // 旧快照不得覆盖切换会话、实时提问或本地提交后的新状态。
      if (!mounted ||
          generation != _inputGeneration ||
          revision != _inputRevision ||
          _busyInputId != null) {
        return;
      }
      final pending = rows
          .where(
            (item) =>
                item.isPending &&
                !_closedInputs.contains(item.id) &&
                (item.sessionId.isEmpty || item.sessionId == _entry.id),
          )
          .take(8)
          .toList(growable: false);
      if (pending.isNotEmpty || _inputRequests.isNotEmpty) {
        setState(() => _inputRequests = pending);
      }
    } catch (_) {
      // 断连时保留最近一次成功快照，等待轮询或重连。
    } finally {
      if (mounted && generation == _inputGeneration) {
        _inputLoading = false;
        if (_inputDirty && _busyInputId == null) _scheduleInputRefresh();
      }
    }
  }

  Future<void> _resolveInput(
    InputRequestModel request,
    Map<String, List<String>> answers, {
    List<String> skippedQuestionIds = const [],
    bool cancel = false,
  }) async {
    final generation = _inputGeneration;
    if (_busyInputId != null) throw StateError('请等待上一项回答提交完成');
    if (request.sessionId.isNotEmpty && request.sessionId != _entry.id) {
      throw StateError('提问不属于当前会话');
    }
    _busyInputId = request.id;
    if (_inputLoading) _inputDirty = true;
    try {
      final result = await desktopSharedApi(widget.data).resolveInputRequest(
        widget.data.endpoint,
        sessionId: _entry.id,
        requestId: request.id,
        answers: answers,
        skippedQuestionIds: skippedQuestionIds,
        cancel: cancel,
        submissionId: request.submissionId,
      );
      if (mounted && generation == _inputGeneration) {
        if (result.isPending || result.id != request.id) {
          throw StateError('提问尚未提交');
        }
        _closeInput(request.id);
        _inputDirty = true;
        if (_cursor == null) unawaited(_load(silent: true));
      }
    } finally {
      if (mounted && generation == _inputGeneration) {
        _busyInputId = null;
        if (_inputDirty) _scheduleInputRefresh();
      }
    }
  }

  Future<void> _load({String? cursor, bool silent = false, bool includeMetadata = false}) async {
    if (_loading) return;
    final requestGeneration = ++_loadGeneration;
    final requestEntry = _entry;
    final requestEntryId = requestEntry.id;
    final requestSection = widget.section;
    final requestData = widget.data;

    final previousMaxExtent = _scroll.hasClients
        ? _scroll.position.maxScrollExtent
        : 0.0;
    final previousPixels = _scroll.hasClients ? _scroll.position.pixels : 0.0;

    _loading = true;
    if (!silent && mounted) setState(() => _failed = false);

    try {
      if (requestSection == DesktopSection.sessions) {
        final (snapshot, events) = await _loadHistory(requestData, requestEntryId, cursor);
        final remoteSession = cursor == null
            ? await desktopSharedApi(requestData).fetchSession(
                requestData.endpoint,
                requestEntryId,
              )
            : null;
        if (!mounted ||
            !desktopConversationLoadIsCurrent(
              requestGeneration: requestGeneration,
              currentGeneration: _loadGeneration,
              requestEntryId: requestEntryId,
              currentEntryId: _entry.id,
            )) {
          return;
        }
        final refreshed = remoteSession != null
            ? DesktopData.sessionEntry(remoteSession)
            : requestEntry;
        var resolvedMessages = snapshot.messages;
        if (cursor == null) {
          resolvedMessages = desktopReconcileRichMessages(
            _messages,
            snapshot.messages,
          );
          if (!refreshed.running && resolvedMessages.isNotEmpty) {
            final mutable = resolvedMessages.toList();
            if (desktopSettleTraceMessages(mutable)) {
              resolvedMessages = List<DesktopRichMessage>.unmodifiable(mutable);
            }
          }
        }
        setState(() {
          if (cursor != null && _messages != null) {
            final existingIds = _messages!.map((m) => m.id).toSet();
            final prepended = resolvedMessages
                .where((m) => !existingIds.contains(m.id))
                .toList(growable: false);
            _messages = [...prepended, ..._messages!];
          } else {
            _messages = resolvedMessages;
          }
          _olderCursor = snapshot.older;
          _cursor = cursor;
          _failed = false;
          _entry = refreshed;
          if (remoteSession != null) {
            _applyRemoteSessionConfig(remoteSession);
          }
        });
        if (includeMetadata) unawaited(_loadEventSnapshot(events));
      } else {
        final page = await requestData.history(
          requestSection,
          requestEntry,
          older: cursor,
        );
        if (!mounted ||
            !desktopConversationLoadIsCurrent(
              requestGeneration: requestGeneration,
              currentGeneration: _loadGeneration,
              requestEntryId: requestEntryId,
              currentEntryId: _entry.id,
            )) {
          return;
        }
        final rich = page.messages
            .map(
              (m) => DesktopRichMessage(
                id: m.id,
                domain: requestSection == DesktopSection.bots
                    ? DesktopChatViewDomain.taskBot
                    : requestSection == DesktopSection.groups
                    ? DesktopChatViewDomain.botGroup
                    : DesktopChatViewDomain.session,
                author: m.author,
                text: m.text,
                isUser: m.user,
                isTrace: m.trace,
              ),
            )
            .toList(growable: false);
        final reconciled = cursor == null
            ? desktopReconcileRichMessages(_messages, rich)
            : rich;
        setState(() {
          _messages = reconciled;
          _olderCursor = page.older;
          _cursor = cursor;
          _failed = false;
        });
      }

      if (cursor != null) {
        _scrollCoordinator.preserveOnPrepend(
          () => mounted,
          previousMaxExtent,
          previousPixels,
        );
      } else if (_scrollCoordinator.stickToBottom) {
        _followBottomIfSticking();
      }
    } catch (_) {
      if (mounted &&
          desktopConversationLoadIsCurrent(
            requestGeneration: requestGeneration,
            currentGeneration: _loadGeneration,
            requestEntryId: requestEntryId,
            currentEntryId: _entry.id,
          )) {
        setState(() => _failed = true);
      }
    } finally {
      if (requestGeneration == _loadGeneration) _loading = false;
    }
  }

  void _applyRemoteSessionConfig(RemoteSessionModel session) {
    _provider = session.modelProvider?.trim().isNotEmpty == true
        ? session.modelProvider!.trim()
        : session.provider;
    final display = session.providerDisplayName?.trim() ?? '';
    if (display.isNotEmpty) {
      _providerDisplayName = display;
    }
    _providerConfigId = session.providerConfigId;
    final model = session.modelOverride?.trim().isNotEmpty == true
        ? session.modelOverride!.trim()
        : (session.modelLabel?.trim() ?? '');
    if (model.isNotEmpty) _modelLabel = model;
    if (session.reasoningEffort?.trim().isNotEmpty == true) {
      _reasoningEffort = session.reasoningEffort!.trim();
    }
    _serviceTier = session.serviceTier;
    _permissionMode = switch (session.permissionMode?.trim().toLowerCase()) {
      'auto' => DesktopPermissionMode.auto,
      'full' => DesktopPermissionMode.full,
      _ => DesktopPermissionMode.ask,
    };
    if (session.memoryMode?.trim().isNotEmpty == true) {
      _memoryMode = session.memoryMode!.trim();
    }
  }

  void _applyLiveBatch(SessionLiveEventBatch batch) {
    if (!mounted) return;
    final nextApprovals = [..._approvals];
    var nextEntry = _entry;
    final messages = _cursor == null
        ? (_messages?.toList() ?? <DesktopRichMessage>[])
        : <DesktopRichMessage>[];
    var messagesChanged = false;
    var approvalsChanged = false;
    int? reportedApprovals;
    var entryChanged = false;
    var finishedSession = false;
    var nextPlan = _activePlan;
    var nextSubagents = _subagents;
    SessionTokenUsageModel? nextAgyContext;

    for (final event in batch.events) {
      if (_isAgySession) {
        final usage = SessionTokenUsageModel.fromEvent(event);
        if (usage != null && !usage.preserveLastEventTokens) {
          nextAgyContext = usage;
        }
      }
      if (event.type == 'session-finished') {
        _scheduleInputRefresh();
      }
      if (_cursor == null && _applyEventToRichMessages(messages, event)) {
        messagesChanged = true;
      }
      final approvalUpdate = _applyApprovalEvent(nextApprovals, event);
      if (event.type == 'approval-requested' ||
          event.type == 'approval-resolved') {
        _approvalGeneration += 1;
        if (approvalUpdate) {
          reportedApprovals = nextApprovals.length;
        } else {
          _scheduleApprovalRefresh();
        }
      }
      if (approvalUpdate) approvalsChanged = true;

      final planUpdate = SessionPlanSnapshotModel.fromEvent(event);
      if (planUpdate != null) {
        nextPlan = nextPlan == null ? planUpdate : nextPlan.latest(planUpdate);
      }
      final subUpdate = SessionSubagentSnapshotModel.fromEvent(event);
      if (subUpdate != null) {
        nextSubagents = nextSubagents == null
            ? subUpdate
            : nextSubagents.merge(subUpdate);
      }
      final queueUpdate = SessionFollowUpQueueSnapshot.fromEvent(event);
      if (queueUpdate != null) {
        _queueController.applySnapshot(
          queueUpdate,
          eventSeq: extractFollowUpEventSeq(event.payload),
          eventCursor: event.timestamp,
        );
      }

      final session = _sessionFromStatusEvent(event);
      if (session != null) {
        final refreshed = DesktopData.sessionEntry(session);
        if (session.pendingApprovalCount != null ||
            session.status == 'waiting-approval') {
          reportedApprovals = refreshed.pendingApprovals;
        }
        if (!_sameEntry(refreshed, nextEntry)) {
          nextEntry = refreshed;
          entryChanged = true;
        }
        if (_cursor == null &&
            !session.hasActiveTurn &&
            session.status != 'running' &&
            session.status != 'starting' &&
            desktopSettleTraceMessages(
              messages,
              markFailed:
                  session.status == 'failed' || session.status == 'error',
            )) {
          messagesChanged = true;
        }
      }
      if (event.type == 'session-finished') {
        if (nextEntry.running) {
          nextEntry = nextEntry.withActivity(
            count: nextEntry.pendingApprovals,
            running: false,
          );
          entryChanged = true;
        }
        if (_cursor == null) finishedSession = true;
      }
    }

    if (_cursor == null) {
      var lastUserPrompt = _latestUserPrompt(messages);
      for (final item in batch.timeline.items) {
        if (item.kind == 'user-message' &&
            (item.text ?? item.message ?? '').trim().isNotEmpty) {
          lastUserPrompt = (item.text ?? item.message)!.trim();
        }
        final rich = desktopRichMessageFromTimelineItem(
          item,
          lastUserPrompt: lastUserPrompt,
        );
        if (rich == null) continue;
        desktopUpsertRichMessage(messages, rich);
        messagesChanged = true;
        final itemPlan = SessionPlanSnapshotModel.fromTimelineItem(item);
        if (itemPlan != null) {
          nextPlan = nextPlan == null ? itemPlan : nextPlan.latest(itemPlan);
        }
      }
      if (batch.timeline.turnFileChanges.isNotEmpty &&
          desktopApplyTurnFileChanges(
            messages,
            batch.timeline.turnFileChanges,
          )) {
        messagesChanged = true;
      }
      for (final messageId in batch.removeMessageIds) {
        final containsMessage = messages.any((item) => item.id == messageId);
        if (containsMessage) {
          messages.removeWhere((item) => item.id == messageId);
          messagesChanged = true;
        }
      }
      if (messages.length > _maxLiveMessages) {
        messages.removeRange(0, messages.length - _maxLiveMessages);
      }
    }

    final planChanged = nextPlan != _activePlan;
    final subChanged = nextSubagents != _subagents;

    if (messagesChanged ||
        approvalsChanged ||
        entryChanged ||
        planChanged ||
        nextAgyContext != null ||
        subChanged) {
      setState(() {
        if (nextAgyContext != null) _applyAgyContext(nextAgyContext);
        if (messagesChanged) _messages = messages;
        if (approvalsChanged) _approvals = nextApprovals;
        if (entryChanged) _entry = nextEntry;
        if (planChanged) _activePlan = nextPlan;
        if (subChanged) _subagents = nextSubagents;
      });
      if (messagesChanged && _scrollCoordinator.stickToBottom) {
        _followBottomIfSticking();
      }
    }
    if (reportedApprovals != null) {
      widget.onApprovalChange?.call(_entry.id, reportedApprovals);
    }
    if (finishedSession) {
      unawaited(_load(silent: true));
      unawaited(_loadEventSnapshot());
    }
  }

  String? _latestUserPrompt(List<DesktopRichMessage> messages) {
    for (var i = messages.length - 1; i >= 0; i--) {
      if (messages[i].isUser && messages[i].text.trim().isNotEmpty) {
        return messages[i].text.trim();
      }
    }
    return null;
  }

  bool _applyApprovalEvent(
    List<ApprovalRequestModel> approvals,
    GatewayEvent event,
  ) {
    if (event.type != 'approval-requested' &&
        event.type != 'approval-resolved') {
      return false;
    }
    final raw = event.payload?['approval'];
    if (raw is! Map) return false;
    final json = Map<String, dynamic>.from(raw);
    if (event.type == 'approval-requested' && json['status'] == null) {
      json['status'] = 'pending';
    }
    final approval = ApprovalRequestModel.fromJson(json);
    if (approval.id.isEmpty) return false;
    final previousLength = approvals.length;
    approvals.removeWhere((item) => item.id == approval.id);
    if (event.type == 'approval-requested' && approval.isPending) {
      approvals.insert(0, approval);
    }
    trimDesktopConversationApprovals(approvals);
    return previousLength != approvals.length ||
        (event.type == 'approval-requested' &&
            approvals.any((item) => item.id == approval.id));
  }

  RemoteSessionModel? _sessionFromStatusEvent(GatewayEvent event) {
    if (event.type != 'session-status') return null;
    final raw = event.payload?['session'];
    if (raw is! Map) return null;
    final session = RemoteSessionModel.fromJson(Map<String, dynamic>.from(raw));
    return session.id == _entry.id ? session : null;
  }

  bool _sameEntry(DesktopEntry left, DesktopEntry right) =>
      left.id == right.id &&
      left.title == right.title &&
      left.subtitle == right.subtitle &&
      left.workspace == right.workspace &&
      left.badge == right.badge &&
      left.tone == right.tone &&
      left.pendingApprovals == right.pendingApprovals &&
      left.canSend == right.canSend &&
      left.running == right.running;

  String _bounded(String text) => text.length > DesktopData.maxMessageLength
      ? '${text.substring(0, DesktopData.maxMessageLength)}\n\n在完整控制台中查看剩余内容。'
      : text;

  Future<void> _interrupt() async {
    if (_mutating) return;
    setState(() => _mutating = true);
    try {
      await widget.data.interruptSession(_entry.id);
      if (mounted) await _load();
    } catch (_) {
      if (mounted) desktopToast(context, '未能停止执行，请刷新状态后重试。');
    } finally {
      if (mounted) setState(() => _mutating = false);
    }
  }

  Future<void> _resolveApproval(
    ApprovalRequestModel approval,
    String decision,
  ) async {
    if (_busyApprovalId != null) return;
    final sessionId = _entry.id;
    final data = widget.data;
    setState(() => _busyApprovalId = approval.id);
    try {
      if (approval.isHumanInput && decision == 'approved') {
        await desktopTakeOverBrowser(
          context,
          data,
          approval,
          sessionId: sessionId,
        );
      } else {
        await data.resolveApproval(sessionId, approval.id, decision);
      }
      if (mounted && sessionId == _entry.id && data == widget.data) {
        _approvalGeneration++;
        setState(() {
          _approvals = _approvals
              .where((item) => item.id != approval.id)
              .toList(growable: false);
        });
        widget.onApprovalChange?.call(sessionId, _approvals.length);
      }
    } catch (error) {
      if (mounted && sessionId == _entry.id && data == widget.data) {
        desktopToast(context, '处理审批失败：${desktopRequestError(error)}');
      }
    } finally {
      if (mounted && _busyApprovalId == approval.id && data == widget.data) {
        setState(() => _busyApprovalId = null);
      }
    }
  }

  Future<void> _persistRuntimeConfig({
    String? model,
    String? reasoningEffort,
    String? serviceTier,
    DesktopPermissionMode? permissionMode,
  }) async {
    if (widget.section != DesktopSection.sessions) return;
    final prevModel = _modelLabel;
    final prevEffort = _reasoningEffort;
    final prevTier = _serviceTier;
    final prevPerm = _permissionMode;
    setState(() {
      if (model != null) _modelLabel = model;
      if (reasoningEffort != null) _reasoningEffort = reasoningEffort;
      if (serviceTier != null) _serviceTier = serviceTier;
      if (permissionMode != null) _permissionMode = permissionMode;
    });
    try {
      final updated = await widget.data.updateSessionRuntimeConfig(
        _entry.id,
        model: model ?? _modelLabel,
        reasoningEffort: reasoningEffort ?? _reasoningEffort,
        serviceTier: serviceTier ?? _serviceTier,
        permissionMode: (permissionMode ?? _permissionMode).name,
      );
      if (mounted) {
        setState(() {
          _applyRemoteSessionConfig(updated);
          _entry = DesktopData.sessionEntry(updated);
        });
      }
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _modelLabel = prevModel;
        _reasoningEffort = prevEffort;
        _serviceTier = prevTier;
        _permissionMode = prevPerm;
      });
      desktopToast(context, '更新会话配置失败：$error');
    }
  }

  Future<void> _persistMemoryMode(String mode) async {
    final prev = _memoryMode;
    setState(() => _memoryMode = mode);
    if (widget.section != DesktopSection.sessions) return;
    try {
      final updated = await widget.data.updateSessionMemoryMode(
        _entry.id,
        enabled: mode != 'off',
      );
      if (mounted) {
        setState(() => _applyRemoteSessionConfig(updated));
        desktopToast(context, '记忆模式已更新');
      }
    } catch (error) {
      if (!mounted) return;
      setState(() => _memoryMode = prev);
      desktopToast(context, '切换记忆模式失败：$error');
    }
  }

  Future<void> _rememberMessage(DesktopRichMessage msg) async {
    final saved = await DesktopChatRememberDialog.show(
      context,
      data: widget.data,
      initialContent: msg.text,
      defaultScope: (_entry.workspace?.isNotEmpty ?? false)
          ? 'project'
          : 'user',
    );
    if (saved != null && mounted) {
      desktopToast(context, '已写入长期记忆：${saved.title}');
    }
  }

  Future<bool> _interceptComposerCommand(String text) async {
    final trimmed = text.trim();
    if (trimmed == '/remember' || trimmed.startsWith('/remember ')) {
      final body = trimmed.length > 9 ? trimmed.substring(9).trim() : '';
      final saved = await DesktopChatRememberDialog.show(
        context,
        data: widget.data,
        initialContent: body,
        defaultScope: (_entry.workspace?.isNotEmpty ?? false)
            ? 'project'
            : 'user',
      );
      if (saved != null && mounted) {
        desktopToast(context, '已写入长期记忆：${saved.title}');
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
        final page = await desktopSharedApi(widget.data).fetchMemoryEntries(
          widget.data.endpoint,
          query: query,
          limit: 8,
        );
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

  Future<void> _sendOrSteer(
    String text,
    List<PendingSessionAttachmentModel> files,
  ) async {
    if (_mutating) throw StateError('operation in progress');
    _mutating = true;
    try {
      final quote = _draftQuote;
      if (widget.section == DesktopSection.sessions && _entry.running) {
        final attachments = files.isEmpty
            ? const <SessionAttachmentModel>[]
            : await desktopSharedApi(widget.data).uploadSessionAttachments(
                widget.data.endpoint,
                sessionId: _entry.id,
                files: files,
              );
        final receipt = await desktopSharedApi(widget.data)
            .steerSessionWithReceipt(
              widget.data.endpoint,
              sessionId: _entry.id,
              prompt: text,
              clientUserMessageId: generateClientUserMessageId(),
              deliveryMode: 'followUp',
              quote: quote,
              attachments: attachments,
            );
        if (receipt.queuedInput != null) {
          _queueController.appendOptimistic(_entry.id, receipt.queuedInput!);
        }
      } else {
        await widget.data.send(widget.section, _entry, text, files, quote: quote);
      }
      if (mounted) {
        setState(() => _draftQuote = null);
        _reeditController.cancel();
        await _load();
      }
    } finally {
      _mutating = false;
    }
  }

  Future<void> _interruptWaitAndSend(
    String text,
    List<PendingSessionAttachmentModel> files,
  ) async {
    if (_mutating) throw StateError('operation in progress');
    _mutating = true;
    try {
      await widget.data.interruptSession(_entry.id);
      await widget.data.waitUntilSessionIdle(
        _entry.id,
        timeout: const Duration(seconds: 6),
        pollInterval: const Duration(milliseconds: 160),
      );
      if (!mounted) return;
      await widget.data.send(widget.section, _entry, text, files);
      if (mounted) await _load();
    } finally {
      _mutating = false;
    }
  }

  Widget _inputCard(InputRequestModel request) => DesktopAskUserCard(
    key: ValueKey((_entry.id, request.id)),
    useOptionLabels: true,
    request: request,
    onSubmit: (answers) => _resolveInput(request, answers),
    onSubmitExtended: (answers, skipped) =>
        _resolveInput(request, answers, skippedQuestionIds: skipped),
    onCancel: () => _resolveInput(request, const {}, cancel: true),
  );

  List<DesktopRichMessage> _mergeTraceMessages(
    List<DesktopRichMessage> source,
  ) {
    // 已由 `desktopUpsertRichMessage` 完成原地聚合，仅保留轮次归并安全兜底（不再覆盖原 `id`）。
    final result = <DesktopRichMessage>[];
    for (final msg in source) {
      desktopUpsertRichMessage(result, msg);
    }
    return result;
  }

  @override
  void dispose() {
    _emitSnapshot();
    _highlightTimer?.cancel();
    _queueController.removeListener(_onRound3StateChanged);
    _reeditController.removeListener(_onRound3StateChanged);
    _queueController.dispose();
    _reeditController.dispose();
    _inputRefreshTimer?.cancel();
    _approvalRefreshTimer?.cancel();
    _scrollCoordinator.dispose();
    _pollTimer?.cancel();
    _pollTimer = null;
    _liveConnectionSub?.cancel();
    _liveConnectionSub = null;
    _detachRealtime(widget.sharedRealtime);
    unawaited(_disposeLive());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    const maximum = 720.0;
    final rawMessages = _messages;
    final items = rawMessages == null
        ? const <DesktopRichMessage>[]
        : _mergeTraceMessages(rawMessages);
    final lastAssistantIndex = items.lastIndexWhere(
      (m) => !m.isUser && !m.isTrace && m.errorCard == null,
    );

    final showActivePlan =
        widget.section == DesktopSection.sessions &&
        _cursor == null &&
        _activePlan != null &&
        _activePlan!.hasUnfinishedSteps;
    final showSubagents =
        widget.section == DesktopSection.sessions &&
        _cursor == null &&
        _subagents != null &&
        _subagents!.agents.isNotEmpty;
    final hasDockedTray =
        widget.section == DesktopSection.sessions &&
        _cursor == null &&
        (_approvals.isNotEmpty ||
            _inputRequests.isNotEmpty ||
            showActivePlan ||
            (_forgetCandidates != null && _forgetCandidates!.isNotEmpty));

    return Column(
      children: [
        if (widget.showHeader)
          _SessionHeader(
            data: widget.data,
            hasChanges: rawMessages?.any((m) => (m.turnFileChanges?.totalCount ?? 0) > 0) ?? false,
            section: widget.section,
            entry: _entry,
            provider: _provider,
            suggestNewSession: _isAgySession && (_contextUsedTokens ?? 0) >= 200000,
            modelLabel: _modelLabel,
            memoryMode: _memoryMode,
            onMemoryModeChanged: (next) => unawaited(_persistMemoryMode(next)),
            onInspect: () => widget.onInspect(_entry),
          ),
        if (widget.showHeader && widget.showHeaderDivider)
          Divider(color: tokens.borderSubtle),
        if (_showRealtimeDisconnectedBanner)
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            color: tokens.semantic(DesktopTone.warning).soft,
            child: Row(
              children: [
                DesktopIcon(
                  DesktopGlyph.alertTriangle,
                  size: 13,
                  color: tokens.semantic(DesktopTone.warning).foreground,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    '实时通道连接中断，正在重连…',
                    style: DesktopType.caption.copyWith(
                      color: tokens.semantic(DesktopTone.warning).foreground,
                    ),
                  ),
                ),
                DesktopButton(
                  height: 24,
                  kind: DesktopButtonKind.secondary,
                  onPressed: () {
                    _realtimeClient?.connect();
                    unawaited(_load(cursor: _cursor, silent: true));
                  },
                  child: const Text('立即刷新'),
                ),
              ],
            ),
          ),
        if (_failed && rawMessages != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: DesktopButton(
              onPressed: () => _load(cursor: _cursor),
              child: const Text('未能更新消息，点击重试'),
            ),
          ),
        if (rawMessages != null && (_olderCursor != null || _cursor != null))
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                if (_olderCursor != null)
                  DesktopButton(
                    height: 26,
                    onPressed: () => _load(cursor: _olderCursor),
                    child: const Text('查看更早消息'),
                  ),
                if (_olderCursor != null && _cursor != null)
                  const SizedBox(width: 8),
                if (_cursor != null)
                  DesktopButton(
                    height: 26,
                    onPressed: () => _load(),
                    child: const Text('回到最新消息'),
                  ),
              ],
            ),
          ),
        Expanded(
          child: Stack(
            children: [
              rawMessages == null
                  ? (_failed
                        ? DesktopEmpty(
                            '无法加载消息',
                            action: DesktopButton(
                              onPressed: () => _load(),
                              child: const Text('重试'),
                            ),
                          )
                        : const Center(child: DesktopLoading(rows: 5)))
                  : items.isEmpty
                  ? (widget.section == DesktopSection.sessions &&
                            _hasEnabledProviders == false &&
                            widget.onOpenProviders != null
                        ? SessionColdStartGuide(
                            onConfigureModels: widget.onOpenProviders!,
                          )
                        : const DesktopTrailEmptyStage(child:Text('发送第一条消息，开始对话')))
                  : NotificationListener<ScrollNotification>(
                      onNotification: _scrollCoordinator.handleNotification,
                      child: ListView.builder(
                        controller: _scroll,
                        padding: const EdgeInsets.fromLTRB(20, 14, 20, 18),
                        itemCount: items.length,
                        itemBuilder: (context, index) {
                          var msg = items[index];
                          if (!msg.isUser &&
                              !msg.isTrace &&
                              msg.domain == DesktopChatViewDomain.session) {
                            final isLatestAssistant = index == lastAssistantIndex;
                            msg = msg.copyWith(
                              author:
                                  (_providerDisplayName?.isNotEmpty == true &&
                                      msg.author == '助手')
                                  ? _providerDisplayName
                                  : msg.author,
                              streaming: isLatestAssistant && _entry.running,
                              tokensPerSecond:
                                  (isLatestAssistant && !_entry.running)
                                  ? (_activeTurnTps ?? msg.tokensPerSecond)
                                  : msg.tokensPerSecond,
                            );
                          }
                          return RepaintBoundary(
                            key: ValueKey(msg.id),
                            child: Center(
                              child: ConstrainedBox(
                                constraints: BoxConstraints(maxWidth: maximum),
                                child: msg.isTrace
                                    ? DesktopTracePillGroup(
                                        steps: msg.traceSteps,
                                        running: msg.hasRunningTrace,
                                        traceFailed: msg.traceFailed,
                                        startedAt: msg.createdAt,
                                        turnFileChanges: msg.turnFileChanges,
                                        onOpenTurnFile: _openTurnFile,
                                        onReviewTurnFiles: () =>
                                            widget.onInspect(_entry),
                                      )
                                    : DesktopConversationMessage(
                                        message: msg,
                                        endpoint: widget.data.endpoint,
                                        data: widget.data,
                                        ownerId: _entry.id,
                                        onOpenFile: (href, label) => unawaited(
                                          desktopOpenTargetFilePreview(
                                            context,
                                            data: widget.data,
                                            section: widget.section,
                                            ownerId: _entry.id,
                                            rawHref: href,
                                            label: label,
                                            workspacePath: _entry.workspace,
                                            onFallbackInspect: () =>
                                                widget.onInspect(_entry),
                                          ),
                                        ),
                                        onOpenTurnFile: _openTurnFile,
                                        onReviewTurnFiles: () =>
                                            widget.onInspect(_entry),
                                        onRetryPrompt: (prompt) => unawaited(
                                          _sendOrSteer(prompt, const []),
                                        ),
                                        onPrefillPrompt: (prompt) =>
                                            setState(() {
                                              _prefillText = prompt;
                                              _prefillNonce += 1;
                                            }),
                                        running: _entry.running,
                                        highlighted:
                                            _highlightedMessageId == msg.id,
                                        onQuoteMessage: _entry.canSend
                                            ? (m) => setState(
                                                () => _draftQuote =
                                                    buildSessionMessageQuote(m),
                                              )
                                            : null,
                                        onReeditMessage:
                                            _entry.canSend &&
                                                msg.isUser &&
                                                msg.text.trim().isNotEmpty
                                            ? _reeditMessage
                                            : null,
                                        onTapQuote: _jumpToQuotedMessage,
                                        onRemember: _entry.canSend
                                            ? (m) => unawaited(
                                                _rememberMessage(m),
                                              )
                                            : null,
                                      ),
                              ),
                            ),
                          );
                        },
                      ),
                    ),
              if (_showJumpBottom)
                Positioned(
                  right: 20,
                  bottom: 12,
                  child: DesktopButton(
                    height: 30,
                    kind: DesktopButtonKind.secondary,
                    onPressed: () => _scrollToBottom(),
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
            ],
          ),
        ),
        if (showSubagents)
          Center(
            child: ConstrainedBox(
              constraints: BoxConstraints(maxWidth: maximum),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(20, 6, 20, 0),
                child: DesktopSessionSubagentsPanel(
                  data: widget.data,
                  sessionId: _entry.id,
                  agents: _subagents!.agents,
                  compactOnly: hasDockedTray,
                  supportsStop: true,
                  onStopped: () => unawaited(_loadEventSnapshot()),
                ),
              ),
            ),
          ),
        if (!_entry.canSend && _inputRequests.isNotEmpty && _cursor == null)
          ConstrainedBox(
            constraints: BoxConstraints(
              maxHeight: MediaQuery.sizeOf(context).height * .45,
            ),
            child: SingleChildScrollView(
              child: Column(children: _inputRequests.map(_inputCard).toList()),
            ),
          ),
        if (_entry.canSend)
          Padding(
            padding: widget.section != DesktopSection.sessions
                ? const EdgeInsets.fromLTRB(20, 6, 20, 14)
                : MediaQuery.sizeOf(context).width < 768
                ? const EdgeInsets.fromLTRB(12, 6, 12, 12)
                : const EdgeInsets.fromLTRB(20, 6, 20, 18),
            child: Center(
              child: ConstrainedBox(
                constraints: BoxConstraints(maxWidth: maximum),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    DesktopComposer(
                      data: widget.data,
                      running: _entry.running,
                      headerBar: buildSessionFollowUpQueueHeader(
                        isSessionSection:
                            widget.section == DesktopSection.sessions,
                        data: widget.data,
                        sessionId: _entry.id,
                        controller: _queueController,
                        onRefillDraft: (text) {
                          if (!mounted) return;
                          setState(() {
                            _prefillText = text;
                            _prefillNonce += 1;
                          });
                        },
                      ),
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
                      dockedTray: hasDockedTray
                          ? ConstrainedBox(
                              constraints: BoxConstraints(
                                maxHeight:
                                    MediaQuery.sizeOf(context).height * .45,
                              ),
                              child: SingleChildScrollView(
                                padding: const EdgeInsets.fromLTRB(0, 6, 0, 8),
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    if (_forgetCandidates != null &&
                                        _forgetCandidates!.isNotEmpty)
                                      Padding(
                                        padding: const EdgeInsets.fromLTRB(
                                          12,
                                          4,
                                          12,
                                          4,
                                        ),
                                        child: DesktopForgetCandidatesCapsule(
                                          data: widget.data,
                                          query: _forgetQuery ?? '',
                                          candidates: _forgetCandidates!,
                                          onDismiss: () => setState(() {
                                            _forgetCandidates = null;
                                            _forgetQuery = null;
                                          }),
                                        ),
                                      ),
                                    if (showActivePlan)
                                      DesktopPlanChecklist(
                                        plan: _activePlan!,
                                        expanded: _planExpanded,
                                        onToggle: () => setState(
                                          () => _planExpanded = !_planExpanded,
                                        ),
                                      ),
                                    if (_approvals.isNotEmpty)
                                      DesktopApprovalBar(
                                        approvals: _approvals,
                                        busyApprovalId: _busyApprovalId,
                                        onResolve: _resolveApproval,
                                      ),
                                    for (final request in _inputRequests)
                                      _inputCard(request),
                                  ],
                                ),
                              ),
                            )
                          : null,
                      showSessionControls:
                          widget.section == DesktopSection.sessions,
                      provider: _provider,
                      providerConfigId: _providerConfigId,
                      modelLabel: _modelLabel,
                      reasoningEffort: _reasoningEffort,
                      serviceTier: _serviceTier,
                      lockedProvider: _provider,
                      lockedProviderConfigId: _providerConfigId,
                      permissionMode: _permissionMode,
                      contextPercent: _contextPercent,
                      contextUsedTokens: _contextUsedTokens,
                      contextWindowTokens: _contextWindowTokens,
                      contextTokensLabel: _contextUsedTokens != null
                          ? '已用 ${formatCompactTokenCount(_contextUsedTokens!)} tokens'
                          : null,
                      prefillText: _prefillText,
                      prefillNonce: _prefillNonce,
                      initialDraft: widget.initialDraft,
                      onDraftChanged: (draft) {
                        _currentDraftText = draft;
                        _reeditController.bumpRevision();
                        _reeditController.clearIfDraftEmpty(draft);
                        widget.onDraftChanged?.call(_entry.id, draft);
                      },
                      onInterceptSubmit: _interceptComposerCommand,
                      onModelValueChanged: (next) => unawaited(
                        _persistRuntimeConfig(
                          model: next.model,
                          reasoningEffort: next.reasoningEffort,
                          serviceTier: next.serviceTier,
                        ),
                      ),
                      onPermissionModeChanged: (mode) => unawaited(
                        _persistRuntimeConfig(permissionMode: mode),
                      ),
                      onInterrupt: _interrupt,
                      onInterruptAndSend: _interruptWaitAndSend,
                      onSend: _sendOrSteer,
                    ),
                  ],
                ),
              ),
            ),
          ),
      ],
    );
  }
}
