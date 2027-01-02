import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_desktop/gateway/desktop_botgroup_feed_cache.dart';
import 'package:rcodex_desktop/gateway/desktop_realtime.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';

void main() {
  test('DesktopRealtimeClient 接收 /console-ws 推送、过滤乱序 revision 并订阅群 SSE', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));

    final wsConnected = Completer<WebSocket>();
    final sseResponse = Completer<HttpResponse>();

    server.listen((request) async {
      if (request.uri.path == '/console-ws') {
        final ws = await WebSocketTransformer.upgrade(request);
        if (!wsConnected.isCompleted) wsConnected.complete(ws);
        ws.add(
          jsonEncode({
            'type': 'console-ready',
            'timestamp': '2026-12-11T07:00:00Z',
            'payload': {'gatewayName': 'local-gw', 'connectionId': 'c1'},
          }),
        );
        ws.add(
          jsonEncode({
            'type': 'console-sessions-update',
            'timestamp': '2026-12-11T07:00:01Z',
            'payload': {
              'revision': 5,
              'sessions': [
                {'id': 's1'},
                {
                  'id': 'private',
                  'internalOrigin': 'botgroup',
                  'pendingApprovalCount': 1,
                },
              ],
              'events': [
                {'sessionId': 'private', 'type': 'approval-requested'},
              ],
              'requiresReconcile': false,
            },
          }),
        );
        // 乱序旧 revision=3 应被丢弃
        ws.add(
          jsonEncode({
            'type': 'console-sessions-update',
            'timestamp': '2026-12-11T07:00:02Z',
            'payload': {
              'revision': 3,
              'sessions': [
                {'id': 'stale'},
              ],
              'events': [],
              'requiresReconcile': false,
            },
          }),
        );
        ws.add(
          jsonEncode({
            'type': 'botgroup-update',
            'timestamp': '2026-12-11T07:00:03Z',
            'payload': {
              'groupId': 'g1',
              'latestSeq': 2,
              'reason': 'task_board_changed',
              'boardVersion': 12,
              'serverBootId': 'boot',
            },
          }),
        );
        ws.add(
          jsonEncode({
            'type': 'session.usage.updated',
            'timestamp': '2026-12-11T07:00:04Z',
            'payload': {
              'sessionId': 's1',
              'updatedAt': '2026-12-11T07:00:04Z',
              'status': 'running',
              'model': 'gpt-5',
              'provider': 'codex',
              'currentTps': 44.6,
              'peakTps': 61.2,
              'avgTps': 39.8,
              'deltaOutputTokens': 24,
              'usage': {
                'total': 1500,
                'input': 1000,
                'cachedInput': 600,
                'output': 450,
                'reasoning': 50,
              },
            },
          }),
        );
      } else if (request.uri.path == '/botgroups/g1/stream') {
        request.response.headers.contentType = ContentType(
          'text',
          'event-stream',
          charset: 'utf-8',
        );
        request.response.bufferOutput = false;
        if (!sseResponse.isCompleted) sseResponse.complete(request.response);
        request.response.write(
          'event: message\n'
          'data: ${jsonEncode({'seq': 2, 'id': 'm2', 'groupId': 'g1', 'senderType': 'bot', 'senderName': '战马', 'kind': 'chat', 'content': '实时回复'})}\n\n',
        );
        request.response.write(
          'event: task_board_changed\n'
          'data: {"payload":{"groupId":"g1","boardVersion":13,"serverBootId":"boot"}}\n\n',
        );
        // 跳号 seq=5 触发 resync
        request.response.write(
          'event: message\n'
          'data: ${jsonEncode({'seq': 5, 'id': 'm5', 'groupId': 'g1', 'senderType': 'bot', 'senderName': '战马', 'kind': 'chat', 'content': '跳号'})}\n\n',
        );
        await request.response.flush();
      }
    });

    final cache = BotGroupFeedCache()
      ..putTimeline(
        BotGroupTimelineResponse(
          group: const BotGroupModel(id: 'g1', name: '测试群'),
          messages: const [
            BotGroupMessageModel(
              seq: 1,
              id: 'm1',
              groupId: 'g1',
              senderType: 'user',
              senderName: '主人',
              kind: 'chat',
              content: 'hello',
            ),
          ],
          latestSeq: 1,
          hasMore: false,
        ),
      );

    final client = DesktopRealtimeClient(
      AuthConfig(
        baseUrl: 'http://127.0.0.1:${server.port}',
        username: '',
        token: 'test-token',
      ),
      feedCache: cache,
      baseBackoff: const Duration(milliseconds: 20),
    );
    addTearDown(client.dispose);

    final events = <DesktopRealtimeEvent>[];
    final sub = client.events.listen(events.add);
    addTearDown(sub.cancel);

    client.connect();
    await wsConnected.future;
    client.subscribeBotGroup('g1');
    final resp = await sseResponse.future;

    await Future<void>.delayed(const Duration(milliseconds: 120));
    await resp.close();
    await client.disconnect();

    expect(events.whereType<ConsoleReadyEvent>(), hasLength(1));
    final sessionUpdates = events
        .whereType<ConsoleSessionsUpdateEvent>()
        .toList();
    expect(sessionUpdates, hasLength(1));
    expect(sessionUpdates.single.revision, 5);
    expect(sessionUpdates.single.sessionIds, ['s1']);
    expect(sessionUpdates.single.approvalNotices, isEmpty);
    expect(sessionUpdates.single.approvals, isNot(contains('private')));
    final update = events.whereType<BotGroupUpdateEvent>().single;
    expect(update.groupId, 'g1');
    expect(update.boardVersion.boardVersion, 12);
    expect(update.affectsBoard, isTrue);
    final board = events.whereType<BotGroupTaskBoardChangedEvent>().single;
    expect(board.groupId, 'g1');
    expect(board.version.serverBootId, 'boot');
    expect(board.version.boardVersion, 13);

    final msgEvents = events.whereType<BotGroupStreamMessageEvent>().toList();
    expect(msgEvents, hasLength(1));
    expect(msgEvents.single.message.seq, 2);
    expect(cache.get('g1')?.latestSeq, 2);

    final resyncEvents = events.whereType<BotGroupStreamResyncEvent>().toList();
    expect(resyncEvents.where((e) => e.reason == 'seq_gap:5'), hasLength(1));

    final usageEvents = events.whereType<SessionUsageUpdatedEvent>().toList();
    expect(usageEvents, hasLength(1));
    expect(usageEvents.single.sessionId, 's1');
    expect(usageEvents.single.updatedAt, '2026-12-11T07:00:04Z');
    expect(usageEvents.single.status, 'running');
    expect(usageEvents.single.currentTps, 44.6);
    expect(usageEvents.single.peakTps, 61.2);
    expect(usageEvents.single.avgTps, 39.8);
    expect(usageEvents.single.deltaOutputTokens, 24);
    expect(usageEvents.single.totalTokens, 1500);
    expect(usageEvents.single.inputTokens, 1000);
    expect(usageEvents.single.cachedInputTokens, 600);
    expect(usageEvents.single.outputTokens, 450);
    expect(usageEvents.single.reasoningTokens, 50);
  });

  test(
    'DesktopRealtimeClient 支持 Gateway 真实 payload 帧格式、afterSeq 续传、live 去重与健康标记',
    () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));

      String? capturedAfterSeq;
      final sseResponse = Completer<HttpResponse>();

      server.listen((request) async {
        if (request.uri.path == '/botgroups/g2/stream') {
          capturedAfterSeq = request.uri.queryParameters['afterSeq'];
          request.response.headers.contentType = ContentType(
            'text',
            'event-stream',
            charset: 'utf-8',
          );
          request.response.bufferOutput = false;

          request.response.write(
            'event: ping\n'
            'data: ${jsonEncode({'type': 'ping', 'groupId': 'g2', 'at': '2026-12-14T08:00:00Z'})}\n\n',
          );
          request.response.write(
            'event: live\n'
            'data: ${jsonEncode({
              'type': 'live',
              'groupId': 'g2',
              'at': '2026-12-14T08:00:01Z',
              'payload': {
                'liveActivities': [
                  {'botId': 'b1', 'botName': '战马', 'status': 'running', 'label': '编码中'},
                ],
              },
            })}\n\n',
          );
          // 完全相同的 live 帧应被结构去重
          request.response.write(
            'event: live\n'
            'data: ${jsonEncode({
              'type': 'live',
              'groupId': 'g2',
              'at': '2026-12-14T08:00:02Z',
              'payload': {
                'liveActivities': [
                  {'botId': 'b1', 'botName': '战马', 'status': 'running', 'label': '编码中'},
                ],
              },
            })}\n\n',
          );
          request.response.write(
            'event: live\n'
            'data: ${jsonEncode({
              'payload': {
                'liveActivities': [
                  {
                    'botId': 'b1',
                    'botName': '战马',
                    'status': 'running',
                    'label': '编码中',
                    'pendingInput': {'id': 'question', 'status': 'pending'},
                    'plan': {
                      'steps': [
                        {'step': '验证回归', 'status': 'in_progress'},
                      ],
                    },
                  },
                ],
              },
            })}\n\n',
          );
          // 真实 Gateway message 帧：数据在 payload 中
          request.response.write(
            'event: message\n'
            'data: ${jsonEncode({
              'type': 'message',
              'groupId': 'g2',
              'seq': 11,
              'at': '2026-12-14T08:00:03Z',
              'payload': {'seq': 11, 'id': 'm11', 'groupId': 'g2', 'senderType': 'bot', 'senderBotId': 'b1', 'senderName': '战马', 'kind': 'chat', 'content': '已对齐 payload'},
            })}\n\n',
          );
          await request.response.flush();
          if (!sseResponse.isCompleted) sseResponse.complete(request.response);
        }
      });

      final cache = BotGroupFeedCache()
        ..putTimeline(
          BotGroupTimelineResponse(
            group: const BotGroupModel(id: 'g2', name: '实时群'),
            messages: const [
              BotGroupMessageModel(
                seq: 10,
                id: 'm10',
                groupId: 'g2',
                senderType: 'user',
                senderName: '主人',
                kind: 'chat',
                content: 'hi',
              ),
            ],
            latestSeq: 10,
            hasMore: false,
          ),
        );

      final client = DesktopRealtimeClient(
        AuthConfig(
          baseUrl: 'http://127.0.0.1:${server.port}',
          username: '',
          token: 'test-token',
        ),
        feedCache: cache,
        baseBackoff: const Duration(milliseconds: 20),
      );
      addTearDown(client.dispose);

      final events = <DesktopRealtimeEvent>[];
      final sub = client.events.listen(events.add);
      addTearDown(sub.cancel);

      expect(client.isBotGroupSseHealthy('g2'), isFalse);
      final delivered = client.events.firstWhere(
        (event) => event is BotGroupStreamMessageEvent,
      );
      client.subscribeBotGroup('g2');
      final resp = await sseResponse.future;
      await delivered.timeout(const Duration(seconds: 5));

      expect(capturedAfterSeq, '10');
      expect(client.isBotGroupSseHealthy('g2'), isTrue);

      final disconnected = client.events.firstWhere(
        (event) =>
            event is BotGroupStreamResyncEvent &&
            event.reason == 'disconnected',
      );
      await resp.close();
      await disconnected.timeout(const Duration(seconds: 5));
      await client.disconnect();
      expect(client.isBotGroupSseHealthy('g2'), isFalse);

      final liveEvents = events
          .whereType<BotGroupStreamActivityEvent>()
          .toList();
      expect(liveEvents, hasLength(2));
      expect(liveEvents.first.liveActivities.single.label, '编码中');
      final updated = liveEvents.last.liveActivities.single;
      expect(updated.pendingInput?.id, 'question');
      expect(updated.plan?.activeStep?.step, '验证回归');

      final msgEvents = events.whereType<BotGroupStreamMessageEvent>().toList();
      expect(msgEvents, hasLength(1));
      expect(msgEvents.single.message.seq, 11);
      expect(msgEvents.single.message.content, '已对齐 payload');
    },
  );
}
