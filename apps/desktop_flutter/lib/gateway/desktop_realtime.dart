/// 桌面端实时双通道客户端：`/console-ws` 全局失效推送 + `/botgroups/:id/stream` 群专用 SSE 流（IF-03）。
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_protocol/models/needs_input.dart';
import 'package:rcodex_protocol/models/remote_session.dart';
import 'package:rcodex_protocol/models/task_board.dart';
import 'package:rcodex_protocol/services/gateway_endpoint.dart';

import 'desktop_botgroup_feed_cache.dart';

enum DesktopRealtimeStatus { disconnected, connecting, connected, reconnecting }

sealed class DesktopRealtimeEvent {
  const DesktopRealtimeEvent(this.timestamp);

  final String timestamp;
}

final class ConsoleReadyEvent extends DesktopRealtimeEvent {
  const ConsoleReadyEvent({
    required String timestamp,
    this.gatewayName,
    this.connectionId,
  }) : super(timestamp);

  final String? gatewayName;
  final String? connectionId;
}

final class ConsoleSnapshotEvent extends DesktopRealtimeEvent {
  const ConsoleSnapshotEvent({
    required String timestamp,
    this.revision,
    this.approvals,
  }) : super(timestamp);

  final int? revision;
  final Map<String, int>? approvals;
}

bool _internalSession(Map item) =>
    item['sessionType'] == 'taskbot' ||
    item['sessionType'] == 'botgroup' ||
    isInternalSessionData(
      internalOrigin: item['internalOrigin'],
      scheduleId: item['scheduleId'],
      scheduleRunId: item['scheduleRunId'],
      approvalDelegationPolicy: item['approvalDelegationPolicy'],
      hiddenAt: item['hiddenAt'],
      title: item['title'],
    );

Map<String, int>? _sessionApprovals(dynamic sessions) {
  final items = sessions is Map ? sessions['items'] : sessions;
  if (items is! List) return null;
  final counts = <String, int>{};
  for (final item in items) {
    if (item is! Map || _internalSession(item)) continue;
    final id = item['id'];
    if (id is! String || id.isEmpty) continue;
    final visible =
        item['visibleInSessionList'] ??
        (item['hidden'] != true &&
            (item['hiddenAt'] ?? '').toString().trim().isEmpty);
    final count = item['pendingApprovalCount'];
    if (visible != true) {
      counts[id] = 0;
    } else if (count is int || item['status'] is String) {
      counts[id] = math.max(
        count is int ? count : 0,
        item['status'] == 'waiting-approval' ? 1 : 0,
      );
    }
  }
  return counts;
}

final class ConsoleSessionsUpdateEvent extends DesktopRealtimeEvent {
  const ConsoleSessionsUpdateEvent({
    required String timestamp,
    required this.revision,
    required this.sessionIds,
    required this.requiresReconcile,
    this.approvals = const {},
    this.approvalNotices = const {},
  }) : super(timestamp);

  final int revision;
  final List<String> sessionIds;
  final bool requiresReconcile;
  final Map<String, int> approvals;
  final Set<String> approvalNotices;
}

final class BotGroupUpdateEvent extends DesktopRealtimeEvent {
  const BotGroupUpdateEvent({
    required String timestamp,
    this.groupId,
    this.latestSeq,
    this.reason,
    this.boardVersion = const TaskBoardVersion(),
  }) : super(timestamp);

  final TaskBoardVersion boardVersion;
  bool get affectsBoard => const {
    null,
    'task_board_changed',
    'task-status',
    'live',
    'ask_updated',
  }.contains(reason);
  final String? groupId;
  final int? latestSeq;
  final String? reason;
}

final class BotGroupTaskBoardChangedEvent extends DesktopRealtimeEvent {
  const BotGroupTaskBoardChangedEvent(
    super.timestamp,
    this.groupId,
    this.version,
  );
  final String groupId;
  final TaskBoardVersion version;
}

final class TaskBotUpdateEvent extends DesktopRealtimeEvent {
  const TaskBotUpdateEvent({required String timestamp, this.botId, this.reason})
    : super(timestamp);

  final String? botId;
  final String? reason;
}

final class PluginsChangedEvent extends DesktopRealtimeEvent {
  const PluginsChangedEvent({
    required String timestamp,
    this.reason,
    this.pluginId,
  }) : super(timestamp);

  final String? reason;
  final String? pluginId;
}

final class SessionUsageUpdatedEvent extends DesktopRealtimeEvent {
  const SessionUsageUpdatedEvent({
    required String timestamp,
    required this.sessionId,
    this.updatedAt,
    this.status,
    this.model,
    this.provider,
    this.currentTps,
    this.peakTps,
    this.avgTps,
    this.deltaOutputTokens,
    this.totalTokens,
    this.inputTokens,
    this.cachedInputTokens,
    this.outputTokens,
    this.reasoningTokens,
  }) : super(timestamp);

  final String sessionId;
  final String? updatedAt;
  final String? status;
  final String? model;
  final String? provider;
  final double? currentTps;
  final double? peakTps;
  final double? avgTps;
  final int? deltaOutputTokens;
  final int? totalTokens;
  final int? inputTokens;
  final int? cachedInputTokens;
  final int? outputTokens;
  final int? reasoningTokens;
}

final class ConsoleErrorEvent extends DesktopRealtimeEvent {
  const ConsoleErrorEvent({required String timestamp, this.message})
    : super(timestamp);

  final String? message;
}

final class BotGroupDeltaEvent extends DesktopRealtimeEvent {
  const BotGroupDeltaEvent(super.timestamp, this.groupId, this.payload);
  final String groupId;
  final Map<String, dynamic> payload;
}

final class BotGroupStreamMessageEvent extends DesktopRealtimeEvent {
  const BotGroupStreamMessageEvent({
    required String timestamp,
    required this.groupId,
    required this.message,
  }) : super(timestamp);

  final String groupId;
  final BotGroupMessageModel message;
}

final class BotGroupStreamActivityEvent extends DesktopRealtimeEvent {
  const BotGroupStreamActivityEvent({
    required String timestamp,
    required this.groupId,
    required this.liveActivities,
  }) : super(timestamp);

  final String groupId;
  final List<BotGroupLiveActivityModel> liveActivities;
}

final class BotGroupStreamResyncEvent extends DesktopRealtimeEvent {
  const BotGroupStreamResyncEvent({
    required String timestamp,
    required this.groupId,
    required this.reason,
  }) : super(timestamp);

  final String groupId;
  final String reason;
}

final class NeedsInputUpdatedEvent extends DesktopRealtimeEvent {
  const NeedsInputUpdatedEvent({
    required String timestamp,
    required this.revision,
    required this.totalPendingCount,
    required this.runningSummary,
    required this.byDomain,
  }) : super(timestamp);

  final int revision;
  final int totalPendingCount;
  final int runningSummary;
  final NeedsInputCountsModel byDomain;
}

final class DesktopRealtimeClient {
  DesktopRealtimeClient(
    this._endpoint, {
    BotGroupFeedCache? feedCache,
    HttpClient Function()? httpClientFactory,
    this.baseBackoff = const Duration(seconds: 1),
    this.maxBackoff = const Duration(seconds: 30),
  }) : _feedCache = feedCache ?? BotGroupFeedCache(),
       _httpClientFactory = httpClientFactory ?? HttpClient.new;

  final AuthConfig _endpoint;
  final BotGroupFeedCache _feedCache;
  final HttpClient Function() _httpClientFactory;
  final Duration baseBackoff;
  final Duration maxBackoff;
  final String _instanceId =
      'desktop-${DateTime.now().microsecondsSinceEpoch.toRadixString(36)}';

  final _events = StreamController<DesktopRealtimeEvent>.broadcast();
  final _statuses = StreamController<DesktopRealtimeStatus>.broadcast();

  DesktopRealtimeStatus _status = DesktopRealtimeStatus.disconnected;
  WebSocket? _socket;
  StreamSubscription<dynamic>? _wsSub;
  Timer? _wsReconnectTimer;
  int _wsReconnectAttempts = 0;
  int _lastRevision = -1;
  bool _wsGenerationDisposed = false;
  int _wsGeneration = 0;

  String? _activeGroupId;
  String? _sseHealthyGroupId;
  final Map<String, String> _lastLiveSignatureByGroup = {};
  HttpClient? _sseClient;
  StreamSubscription<String>? _sseSub;
  Timer? _sseReconnectTimer;
  int _sseReconnectAttempts = 0;
  int _sseGeneration = 0;

  bool _disposed = false;

  BotGroupFeedCache get feedCache => _feedCache;
  DesktopRealtimeStatus get status => _status;
  String? get activeBotGroupId => _activeGroupId;
  bool isBotGroupSseHealthy(String groupId) =>
      _sseHealthyGroupId == groupId && _sseSub != null;
  Stream<DesktopRealtimeEvent> get events => _events.stream;
  Stream<DesktopRealtimeStatus> get statuses => _statuses.stream;

  void connect() {
    if (_disposed) return;
    _wsGenerationDisposed = false;
    if (_socket != null ||
        _status == DesktopRealtimeStatus.connecting ||
        _status == DesktopRealtimeStatus.connected) {
      return;
    }
    unawaited(_openWebSocket(++_wsGeneration));
  }

  void subscribeBotGroup(String groupId) {
    final trimmed = groupId.trim();
    if (_disposed || trimmed.isEmpty) return;
    if (_activeGroupId == trimmed && _sseSub != null) return;
    unsubscribeBotGroup();
    _activeGroupId = trimmed;
    _sseReconnectAttempts = 0;
    unawaited(_openBotGroupSse(trimmed, ++_sseGeneration));
  }

  void unsubscribeBotGroup() {
    final prevGroupId = _activeGroupId;
    _activeGroupId = null;
    _sseHealthyGroupId = null;
    if (prevGroupId != null) {
      _lastLiveSignatureByGroup.remove(prevGroupId);
    }
    _sseGeneration++;
    _sseReconnectTimer?.cancel();
    _sseReconnectTimer = null;
    unawaited(_sseSub?.cancel());
    _sseSub = null;
    _sseClient?.close(force: true);
    _sseClient = null;
  }

  Future<void> disconnect() async {
    _wsGenerationDisposed = true;
    _wsGeneration++;
    _wsReconnectTimer?.cancel();
    _wsReconnectTimer = null;
    _wsReconnectAttempts = 0;
    _lastRevision = -1;
    // 快速切回时新连接可能已启动，所有共享引用都在等待旧连接关闭前解除。
    final sub = _wsSub;
    _wsSub = null;
    final socket = _socket;
    _socket = null;
    unsubscribeBotGroup();
    _setStatus(DesktopRealtimeStatus.disconnected);
    await sub?.cancel();
    if (socket != null) {
      try {
        await socket.close();
      } catch (_) {}
    }
  }

  Future<void> dispose() async {
    if (_disposed) return;
    _disposed = true;
    await disconnect();
    await _events.close();
    await _statuses.close();
  }

  void _setStatus(DesktopRealtimeStatus next) {
    if (_status == next || _disposed) return;
    _status = next;
    if (!_statuses.isClosed) _statuses.add(next);
  }

  Future<void> _openWebSocket(int generation) async {
    if (_disposed || _wsGenerationDisposed || generation != _wsGeneration) {
      return;
    }
    _setStatus(
      _wsReconnectAttempts > 0
          ? DesktopRealtimeStatus.reconnecting
          : DesktopRealtimeStatus.connecting,
    );

    final httpUri = GatewayEndpoint.buildHttpUri(
      _endpoint,
      '/console-ws',
      queryParameters: {'clientInstanceId': _instanceId},
    );
    final wsUri = httpUri.replace(
      scheme: httpUri.scheme == 'https' ? 'wss' : 'ws',
    );
    final headers = <String, dynamic>{
      if (_endpoint.token.trim().isNotEmpty)
        'Authorization': 'Bearer ${_endpoint.token.trim()}',
    };

    try {
      final socket = await WebSocket.connect(
        wsUri.toString(),
        headers: headers,
      );
      if (_disposed || _wsGenerationDisposed || generation != _wsGeneration) {
        await socket.close();
        return;
      }
      _socket = socket;
      _lastRevision = -1;
      _wsReconnectAttempts = 0;
      _setStatus(DesktopRealtimeStatus.connected);
      _wsSub = socket.listen(
        (raw) {
          if (raw is String) {
            _handleWsFrame(raw);
          }
        },
        onError: (_) => _scheduleWsReconnect(generation),
        onDone: () => _scheduleWsReconnect(generation),
        cancelOnError: true,
      );
    } catch (_) {
      _scheduleWsReconnect(generation);
    }
  }

  void _scheduleWsReconnect(int generation) {
    if (_disposed || _wsGenerationDisposed || generation != _wsGeneration) {
      return;
    }
    _wsSub = null;
    _socket = null;
    _setStatus(DesktopRealtimeStatus.reconnecting);
    _wsReconnectTimer?.cancel();
    final delay = _computeBackoff(_wsReconnectAttempts++);
    _wsReconnectTimer = Timer(delay, () {
      if (_disposed || _wsGenerationDisposed || generation != _wsGeneration) {
        return;
      }
      unawaited(_openWebSocket(generation));
    });
  }

  void _handleWsFrame(String raw) {
    if (_disposed || _events.isClosed) return;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return;
      final envelope = decoded.cast<String, dynamic>();
      final type = envelope['type']?.toString() ?? '';
      final timestamp = envelope['timestamp']?.toString() ?? '';
      final payload = envelope['payload'] is Map
          ? (envelope['payload'] as Map).cast<String, dynamic>()
          : const <String, dynamic>{};

      switch (type) {
        case 'console-ready':
          _events.add(
            ConsoleReadyEvent(
              timestamp: timestamp,
              gatewayName: payload['gatewayName']?.toString(),
              connectionId: payload['connectionId']?.toString(),
            ),
          );
        case 'console-snapshot':
          final revision = (payload['revision'] as num?)?.toInt();
          if (revision != null && revision < _lastRevision) return;
          final approvals = _sessionApprovals(payload['sessions']);
          if (revision != null && approvals != null) _lastRevision = revision;
          _events.add(
            ConsoleSnapshotEvent(
              timestamp: timestamp,
              revision: revision,
              approvals: approvals,
            ),
          );
        case 'console-sessions-update':
          final revision = (payload['revision'] as num?)?.toInt() ?? 0;
          // 丢弃服务端乱序/过期 revision，保持与 Console 一致。
          if (payload['revision'] is num && revision <= _lastRevision) return;
          final gap = _lastRevision >= 0 && revision > _lastRevision + 1;
          if (revision > _lastRevision) _lastRevision = revision;
          final sessionsRaw = payload['sessions'];
          final eventsRaw = payload['events'];
          // 同帧的审批通知可能只有 ID，先收集内部 ID 再处理通知。
          final internalIds = <String>{
            if (sessionsRaw is List)
              for (final s in sessionsRaw)
                if (s is Map && s['id'] is String && _internalSession(s))
                  s['id'] as String,
          };
          final sessionIds =
              <String>{
                    if (sessionsRaw is List)
                      for (final s in sessionsRaw)
                        if (s is Map && s['id'] != null) s['id'].toString(),
                    if (eventsRaw is List)
                      for (final e in eventsRaw)
                        if (e is Map && e['sessionId'] != null)
                          e['sessionId'].toString(),
                  }
                  .where((id) => id.isNotEmpty && !internalIds.contains(id))
                  .toList(growable: false);
          _events.add(
            ConsoleSessionsUpdateEvent(
              timestamp: timestamp,
              revision: revision,
              sessionIds: sessionIds,
              requiresReconcile: gap || payload['requiresReconcile'] == true,
              approvals: _sessionApprovals(sessionsRaw) ?? const {},
              approvalNotices: {
                if (eventsRaw is List)
                  for (final notice in eventsRaw)
                    if (notice is Map &&
                        notice['sessionId'] is String &&
                        !internalIds.contains(notice['sessionId']) &&
                        (notice['type'] == 'approval-requested' ||
                            notice['type'] == 'approval-resolved'))
                      notice['sessionId'] as String,
              },
            ),
          );
        case 'botgroup-update':
          _events.add(
            BotGroupUpdateEvent(
              timestamp: timestamp,
              groupId: payload['groupId']?.toString(),
              boardVersion: TaskBoardVersion.fromJson(payload),
              latestSeq: (payload['latestSeq'] as num?)?.toInt(),
              reason: payload['reason']?.toString(),
            ),
          );
        case 'taskbot-update':
          _events.add(
            TaskBotUpdateEvent(
              timestamp: timestamp,
              botId: payload['botId']?.toString(),
              reason: payload['reason']?.toString(),
            ),
          );
        case 'plugins.changed':
          _events.add(
            PluginsChangedEvent(
              timestamp: timestamp,
              reason: payload['reason']?.toString(),
              pluginId: payload['pluginId']?.toString(),
            ),
          );
        case 'session.usage.updated':
          final sessionId = payload['sessionId']?.toString() ?? '';
          if (sessionId.isEmpty) return;
          final usage = payload['usage'] is Map
              ? (payload['usage'] as Map).cast<String, dynamic>()
              : const <String, dynamic>{};
          _events.add(
            SessionUsageUpdatedEvent(
              timestamp: timestamp,
              sessionId: sessionId,
              updatedAt: payload['updatedAt']?.toString(),
              status: payload['status']?.toString(),
              model: payload['model']?.toString(),
              provider: payload['provider']?.toString(),
              currentTps: (payload['currentTps'] as num?)?.toDouble(),
              peakTps: (payload['peakTps'] as num?)?.toDouble(),
              avgTps: (payload['avgTps'] as num?)?.toDouble(),
              deltaOutputTokens: (payload['deltaOutputTokens'] as num?)
                  ?.toInt(),
              totalTokens: (usage['total'] as num?)?.toInt(),
              inputTokens: (usage['input'] as num?)?.toInt(),
              cachedInputTokens: (usage['cachedInput'] as num?)?.toInt(),
              outputTokens: (usage['output'] as num?)?.toInt(),
              reasoningTokens: (usage['reasoning'] as num?)?.toInt(),
            ),
          );
        case 'needs-input-updated':
          final revision = (payload['revision'] as num?)?.toInt() ?? 0;
          final rawCounts = payload['byDomain'] is Map
              ? (payload['byDomain'] as Map).cast<String, dynamic>()
              : (payload['counts'] is Map
                    ? (payload['counts'] as Map).cast<String, dynamic>()
                    : null);
          final byDomain = NeedsInputCountsModel.fromJson(rawCounts);
          final total =
              (payload['totalPendingCount'] as num?)?.toInt() ??
              (payload['total'] as num?)?.toInt() ??
              byDomain.total;
          final runningRaw =
              payload['runningSummary'] ??
              payload['runningCount'] ??
              payload['running'];
          final running = runningRaw is num
              ? runningRaw.toInt()
              : (runningRaw is Map
                    ? ((runningRaw['total'] as num?)?.toInt() ?? 0)
                    : 0);
          _events.add(
            NeedsInputUpdatedEvent(
              timestamp: timestamp,
              revision: revision,
              totalPendingCount: total,
              runningSummary: running,
              byDomain: byDomain,
            ),
          );
        case 'console-error':
          _events.add(
            ConsoleErrorEvent(
              timestamp: timestamp,
              message: payload['message']?.toString(),
            ),
          );
      }
    } catch (_) {
      // 忽略单条损坏 JSON 帧
    }
  }

  Future<void> _openBotGroupSse(String groupId, int generation) async {
    if (_disposed ||
        _activeGroupId != groupId ||
        generation != _sseGeneration) {
      return;
    }
    final client = _httpClientFactory();
    _sseClient = client;
    try {
      final cached = _feedCache.get(groupId);
      final afterSeq = (cached != null && cached.latestSeq > 0)
          ? cached.latestSeq
          : null;
      final uri = GatewayEndpoint.buildHttpUri(
        _endpoint,
        '/botgroups/$groupId/stream',
        queryParameters: afterSeq != null ? {'afterSeq': '$afterSeq'} : null,
      );
      final req = await client.getUrl(uri);
      req.headers.set(HttpHeaders.acceptHeader, 'text/event-stream');
      req.headers.set(HttpHeaders.cacheControlHeader, 'no-cache');
      if (_endpoint.token.trim().isNotEmpty) {
        req.headers.set(
          HttpHeaders.authorizationHeader,
          'Bearer ${_endpoint.token.trim()}',
        );
      }
      final resp = await req.close();
      if (_disposed ||
          _activeGroupId != groupId ||
          generation != _sseGeneration) {
        client.close(force: true);
        return;
      }
      if (resp.statusCode != 200) {
        _scheduleSseReconnect(groupId, generation);
        return;
      }
      _sseReconnectAttempts = 0;
      _sseHealthyGroupId = groupId;

      var currentEvent = 'message';
      final dataLines = <String>[];

      void flushSseEvent() {
        if (dataLines.isEmpty) {
          currentEvent = 'message';
          return;
        }
        final data = dataLines.join('\n');
        dataLines.clear();
        final eventName = currentEvent;
        currentEvent = 'message';
        _handleSseEvent(groupId, eventName, data);
      }

      _sseSub = resp
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .listen(
            (line) {
              if (line.isEmpty) {
                flushSseEvent();
                return;
              }
              if (line.startsWith(':')) return;
              if (line.startsWith('event:')) {
                currentEvent = line.substring(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.add(line.substring(5).trimLeft());
              }
            },
            onError: (_) => _scheduleSseReconnect(groupId, generation),
            onDone: () {
              flushSseEvent();
              _scheduleSseReconnect(groupId, generation);
            },
            cancelOnError: true,
          );
    } catch (_) {
      _scheduleSseReconnect(groupId, generation);
    }
  }

  void _scheduleSseReconnect(String groupId, int generation) {
    if (_disposed ||
        _activeGroupId != groupId ||
        generation != _sseGeneration) {
      return;
    }
    final wasHealthy = _sseHealthyGroupId == groupId;
    _sseHealthyGroupId = null;
    _sseSub = null;
    _lastLiveSignatureByGroup.remove(groupId);
    if (wasHealthy) {
      _events.add(
        BotGroupStreamResyncEvent(
          timestamp: DateTime.now().toIso8601String(),
          groupId: groupId,
          reason: 'disconnected',
        ),
      );
    }
    _sseClient?.close(force: true);
    _sseClient = null;
    _sseReconnectTimer?.cancel();
    final delay = _computeBackoff(_sseReconnectAttempts++);
    _sseReconnectTimer = Timer(delay, () {
      if (_disposed ||
          _activeGroupId != groupId ||
          generation != _sseGeneration) {
        return;
      }
      unawaited(_openBotGroupSse(groupId, generation));
    });
  }

  void _handleSseEvent(String groupId, String eventName, String rawData) {
    if (_disposed || _events.isClosed || rawData.trim().isEmpty) return;
    if (eventName == 'ping') return;
    try {
      final decoded = jsonDecode(rawData);
      if (decoded is! Map) return;
      final json = decoded.cast<String, dynamic>();
      final payload = json['payload'] is Map
          ? (json['payload'] as Map).cast<String, dynamic>()
          : null;
      final ts =
          json['timestamp']?.toString() ??
          json['at']?.toString() ??
          DateTime.now().toIso8601String();

      if (eventName == 'resync' || json['requiresReconcile'] == true) {
        _events.add(
          BotGroupStreamResyncEvent(
            timestamp: ts,
            groupId: groupId,
            reason: json['reason']?.toString() ?? eventName,
          ),
        );
        return;
      }

      if (eventName == 'task_board_changed') {
        _events.add(
          BotGroupTaskBoardChangedEvent(
            ts,
            groupId,
            TaskBoardVersion.fromJson(payload ?? json),
          ),
        );
        return;
      }
      if (eventName == 'live_delta' && payload != null) {
        _events.add(BotGroupDeltaEvent(ts, groupId, payload));
        return;
      }
      if (eventName == 'live' ||
          eventName == 'live_activity' ||
          eventName == 'activity' ||
          (payload != null && payload.containsKey('liveActivities')) ||
          json.containsKey('liveActivities')) {
        final rawSource = payload?['liveActivities'] ?? json['liveActivities'];
        final rawList = rawSource is List ? rawSource : const <dynamic>[];
        // 对 liveActivities 做结构去重，避免服务端心跳推送相同状态引发整页重建。
        final signature = jsonEncode(rawList);
        if (_lastLiveSignatureByGroup[groupId] == signature) {
          return;
        }
        final activities = rawList
            .whereType<Map>()
            .map(
              (e) =>
                  BotGroupLiveActivityModel.fromJson(e.cast<String, dynamic>()),
            )
            .toList(growable: false);
        _lastLiveSignatureByGroup[groupId] = signature;
        _feedCache.mergeIncremental(groupId, liveActivities: activities);
        _events.add(
          BotGroupStreamActivityEvent(
            timestamp: ts,
            groupId: groupId,
            liveActivities: activities,
          ),
        );
        return;
      }

      if (eventName == 'snapshot' || eventName == 'timeline') {
        _lastLiveSignatureByGroup.remove(groupId);
        final timeline = BotGroupTimelineResponse.fromJson(json);
        _feedCache.putTimeline(timeline);
        _events.add(
          BotGroupStreamActivityEvent(
            timestamp: ts,
            groupId: groupId,
            liveActivities: timeline.liveActivities,
          ),
        );
        return;
      }

      final Map<String, dynamic> msgJson;
      if (payload != null &&
          (payload.containsKey('seq') || payload.containsKey('content'))) {
        msgJson = payload;
      } else if (json['message'] is Map) {
        msgJson = (json['message'] as Map).cast<String, dynamic>();
      } else {
        msgJson = json;
      }
      if (msgJson.containsKey('seq') &&
          (msgJson.containsKey('content') || msgJson.containsKey('kind'))) {
        final msg = BotGroupMessageModel.fromJson(msgJson);
        if (_feedCache.hasSeqGap(groupId, msg.seq)) {
          _events.add(
            BotGroupStreamResyncEvent(
              timestamp: ts,
              groupId: groupId,
              reason: 'seq_gap:${msg.seq}',
            ),
          );
          return;
        }
        final cached = _feedCache.get(groupId);
        final existingMsg = cached?.messages
            .where((m) => m.seq == msg.seq)
            .firstOrNull;
        if (existingMsg != null &&
            existingMsg.plan == null &&
            msg.plan == null &&
            existingMsg.askUserStatus == msg.askUserStatus &&
            existingMsg.liveTurnId == msg.liveTurnId &&
            existingMsg.interrupted == msg.interrupted &&
            existingMsg.handoffTerminal == msg.handoffTerminal &&
            existingMsg.metaBotId == msg.metaBotId &&
            existingMsg.content == msg.content &&
            existingMsg.kind == msg.kind &&
            existingMsg.attachments.length == msg.attachments.length) {
          return;
        }
        _feedCache.mergeIncremental(
          groupId,
          messages: [msg],
          latestSeq: msg.seq,
        );
        _events.add(
          BotGroupStreamMessageEvent(
            timestamp: ts,
            groupId: groupId,
            message: msg,
          ),
        );
      }
    } catch (_) {
      // 忽略单条损坏 SSE 数据
    }
  }

  Duration _computeBackoff(int attempt) {
    final factor = math.pow(2, math.min(attempt, 6)).toInt();
    final ms = baseBackoff.inMilliseconds * factor;
    return Duration(milliseconds: math.min(ms, maxBackoff.inMilliseconds));
  }
}
