import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_desktop/gateway/desktop_data.dart';
import 'package:rcodex_desktop/views/desktop_conversation.dart';
import 'package:rcodex_desktop/views/desktop_conversation_takeover.dart';
import 'package:rcodex_protocol/models/approval_request.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

void main() {
  testWidgets('Loopback：留在会话实时出卡、关闭，接管先连画面再授权并交还', (tester) async {
    final overrides = HttpOverrides.current;
    HttpOverrides.global = null;
    addTearDown(() => HttpOverrides.global = overrides);
    tester.view.physicalSize = const Size(1440, 960);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final sockets = <String, WebSocket>{};
    const streamPath = '/computer-use/sessions/browser-1/stream';
    final inputs = <Map<String, dynamic>>[];
    final paths = <String>[];
    String? diffPath;
    final question = {
      'id': 'question-1',
      'sessionId': 'session-1',
      'status': 'pending',
      'summary': '实时确认',
      'questions': [
        {
          'id': 'q1',
          'question': '是否继续？',
          'options': [
            {'label': '继续'},
          ],
        },
      ],
    };
    final active = {'sessionId': 'browser-1', 'gatewaySessionId': 'session-1'};
    var pending = false;
    late HttpServer server;
    await tester.runAsync(() async {
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      server.listen((request) async {
        final path = request.uri.path;
        paths.add(path);
        if (WebSocketTransformer.isUpgradeRequest(request)) {
          final socket = await WebSocketTransformer.upgrade(request);
          sockets[path] = socket;
          socket.listen((raw) {
            if (path == streamPath) inputs.add(jsonDecode(raw));
          });
          return;
        }
        final body = await utf8.decoder.bind(request).join();
        if (path.endsWith('/changes/diff')) {
          diffPath = request.uri.queryParameters['path'];
        }
        final until = DateTime.now()
            .toUtc()
            .add(const Duration(minutes: 5))
            .toIso8601String();
        final response = switch (path) {
          '/sessions/session-1/events' => {
            'tokenUsage': {
              'totalTokens': 520000,
              'lastTokens': 350000,
              'lastEventTokens': 199999,
              'modelContextWindow': 512000,
            },
            'events': [
              for (final message in [
                {
                  'type': 'session-user-input',
                  'payload': {'clientUserMessageId': 'ask-1', 'prompt': '查看进度'},
                },
                {
                  'type': 'session-output',
                  'payload': {
                    'eventType': 'item/completed',
                    'jsonPayload': {
                      'turnId': 'old-turn',
                      'item': {
                        'id': 'reply-1',
                        'type': 'agentMessage',
                        'text': '历史回复',
                      },
                    },
                  },
                },
                {
                  'type': 'session-returned-attachments',
                  'payload': {
                    'turnId': 'old-turn',
                    'attachments': [
                      {'name': '进度.txt', 'relativePath': 'out/进度.txt'},
                    ],
                  },
                },
              ])
                {
                  'message': {
                    ...message,
                    'sessionId': 'session-1',
                    'timestamp': '2026-12-01T10:00:00Z',
                  },
                },
            ],
            'hasMore': false,
          },
          '/sessions/session-1/input-requests' => {
            'requests': [if (pending) question],
          },
          '/sessions/session-1/changes/diff' => {
            'diff': {'path': diffPath, 'diff': '+ok'},
          },
          '/sessions/session-1' => {
            'session': {
              'id': 'session-1',
              'title': '会话',
              'provider': 'antigravity',
              'activeTurnId': 'turn-1',
              'status': 'running',
            },
          },
          '/computer-use/capabilities' => {'available': true},
          '/computer-use/sessions/active' => {'session': active},
          '/sessions/session-1/approvals/approval-1/resolve'
              when jsonDecode(body)['decision'] == 'approved' =>
            {
              ...active,
              'status': 'user_control',
              'control': 'user',
              'sensitiveInput': true,
              'expiresAt': until,
              'lease': {'leaseId': 'lease-1', 'expiresAt': until},
            },
          '/computer-use/sessions/browser-1/lease/release'
              when jsonDecode(body)['leaseId'] == 'lease-1' =>
            active,
          _ => {'items': [], 'events': [], 'approvals': []},
        };
        request.response.headers.contentType = ContentType.json;
        request.response.write(jsonEncode(response));
        await request.response.close();
      });
    });
    addTearDown(() async {
      for (final socket in sockets.values) {
        unawaited(socket.close());
      }
      await server.close(force: true);
    });
    Future<void> waitFor(bool Function() ready) async {
      for (var attempt = 0; attempt < 100 && !ready(); attempt++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 10)),
        );
        await tester.pump(const Duration(milliseconds: 16));
      }
      expect(ready(), isTrue, reason: paths.join(', '));
    }

    final data = DesktopData(
      AuthConfig(
        baseUrl: 'http://127.0.0.1:${server.port}',
        username: 'mock',
        token: 'mock',
      ),
    );
    await tester.pumpWidget(
      MaterialApp(
        theme: rcodexDesktopTheme(Brightness.light),
        home: Scaffold(
          body: DesktopConversation(
            section: DesktopSection.sessions,
            data: data,
            entry: const DesktopEntry(id: 'session-1', title: '会话'),
            foreground: true,
            onInspect: (_) {},
          ),
        ),
      ),
    );
    await waitFor(() => sockets.containsKey('/ws'));
    await tester.pump(const Duration(milliseconds: 350));
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 40)),
    );
    await tester.pump();
    // 时间线为空的旧会话从事件还原已有消息与制品，首屏复用事件页。
    expect(find.byType(DesktopMessageKit), findsNWidgets(2));
    expect(find.text('进度.txt'), findsOneWidget);
    expect(find.text('200K+'), findsNothing);
    void emitContext(int used) => sockets['/ws']!.add(
      jsonEncode({
        'sessionId': 'session-1',
        'type': 'session-output',
        'timestamp': DateTime.now().toIso8601String(),
        'payload': {
          'eventType': 'thread/contextUsage/updated',
          'jsonPayload': {
            'contextUsage': {'usedTokens': used, 'modelContextWindow': 512000},
          },
        },
      }),
    );
    emitContext(200000);
    await waitFor(() => find.text('200K+').evaluate().isNotEmpty);
    emitContext(12000);
    await waitFor(() => find.text('200K+').evaluate().isEmpty);
    expect(
      paths.where((path) => path == '/sessions/session-1/events'),
      hasLength(1),
    );
    sockets['/ws']!.add(
      jsonEncode({
        'sessionId': 'session-1',
        'type': 'session-output',
        'timestamp': DateTime.now().toIso8601String(),
        'payload': {
          'eventType': 'item/completed',
          'jsonPayload': {
            'turnId': 'turn-1',
            'item': {
              'type': 'fileChange',
              'id': 'file-1',
              'changes': [
                {'path': 'lib/新 文件.dart'},
              ],
            },
          },
        },
      }),
    );
    await waitFor(() => find.text('新 文件.dart').evaluate().isNotEmpty);
    await tester.tap(find.text('新 文件.dart'));
    await waitFor(() => find.byType(DesktopDiffBlock).evaluate().isNotEmpty);
    expect(diffPath, 'lib/新 文件.dart');
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(find.text('关闭'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pump();
    void emit(String type) => sockets['/ws']!.add(
      jsonEncode({
        'sessionId': 'session-1',
        'type': type,
        'timestamp': DateTime.now().toIso8601String(),
        'payload': {
          'request': {...question, 'status': pending ? 'pending' : 'submitted'},
        },
      }),
    );
    pending = true;
    emit('input-requested');
    await waitFor(() => find.text('是否继续？').evaluate().isNotEmpty);
    pending = false;
    emit('input-resolved');
    await waitFor(() => find.text('是否继续？').evaluate().isEmpty);
    await tester.pump(const Duration(milliseconds: 300));
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 40)),
    );
    await tester.pump();
    final beforeList = paths
        .where((path) => path.endsWith('/input-requests'))
        .length;
    for (var revision = 1; revision <= 10; revision++) {
      sockets['/console-ws']!.add(
        jsonEncode({
          'type': 'console-sessions-update',
          'timestamp': DateTime.now().toIso8601String(),
          'payload': {
            'revision': revision,
            'sessions': [
              {'id': 'session-1'},
            ],
          },
        }),
      );
    }
    await waitFor(
      () =>
          paths.where((path) => path.endsWith('/input-requests')).length >
          beforeList,
    );
    await tester.pump(const Duration(milliseconds: 300));
    expect(
      paths.where((path) => path.endsWith('/input-requests')).length,
      beforeList + 1,
    );
    final before = paths
        .where((path) => path.endsWith('/input-requests'))
        .length;
    emit('session-finished');
    await waitFor(
      () =>
          paths.where((path) => path.endsWith('/input-requests')).length >
          before,
    );
    final approval = ApprovalRequestModel.fromJson({
      'id': 'approval-1',
      'itemId': 'browser-1',
      'sessionId': 'session-1',
      'status': 'pending',
      'requestMethod': 'computer-use-human-input',
    });
    Future<void> takeOver() => desktopTakeOverBrowser(
      tester.element(find.byType(DesktopConversation)),
      data,
      approval,
    );
    final done = takeOver();
    await waitFor(() => find.text('交还助手').evaluate().isNotEmpty);
    expect(
      paths,
      containsAllInOrder([
        streamPath,
        '/sessions/session-1/approvals/approval-1/resolve',
      ]),
    );
    await tester.pump(const Duration(milliseconds: 300));
    final stream = sockets[streamPath]!;
    await _verifyBrowserGestures(tester, stream, inputs, waitFor);
    await tester.tap(find.text('交还助手'));
    await waitFor(
      () => paths.contains('/computer-use/sessions/browser-1/lease/release'),
    );
    await waitFor(() => find.text('交还助手').evaluate().isEmpty);
    await done;
    final second = takeOver();
    await waitFor(() => find.text('交还助手').evaluate().isNotEmpty);
    await tester.pump(const Duration(milliseconds: 300));
    final renewed = sockets[streamPath]!;
    final bounds = await _showScreen(tester, renewed, waitFor);
    final held = await tester.startGesture(bounds.center);
    final beforeRevoke = inputs.length;
    renewed.add(
      jsonEncode({
        'sessionId': 'browser-1',
        'seq': 2,
        'type': 'control-event',
        'event': 'lease-revoked',
      }),
    );
    await waitFor(() => find.text('接管已断开，请重新接管').evaluate().isNotEmpty);
    await held.up();
    await tester.tap(find.text('关闭'));
    await waitFor(() => find.text('接管已断开，请重新接管').evaluate().isEmpty);
    await second;
    expect(inputs, hasLength(beforeRevoke));
    await tester.pumpWidget(const SizedBox.shrink());
    for (var attempt = 0; attempt < 4; attempt++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 15)),
      );
      await tester.pump();
    }
    await tester.pump(const Duration(seconds: 25));
  });
}

typedef _WaitFor = Future<void> Function(bool Function() ready);

Future<Rect> _showScreen(
  WidgetTester tester,
  WebSocket stream,
  _WaitFor waitFor, {
  int seq = 1,
}) async {
  final image = find.descendant(
    of: find.byType(AlertDialog),
    matching: find.byType(RawImage),
  );
  final previous = tester.widgetList<RawImage>(image).firstOrNull?.image;
  stream.add(
    jsonEncode({
      'type': 'screen-frame',
      'sessionId': 'browser-1',
      'seq': seq,
      'width': 800,
      'height': 500,
      'format': 'webp',
      'dataBase64': 'UklGRh4AAABXRUJQVlA4TBEAAAAvA8AAAAfQ/va3v/+BiOh/AAA=',
    }),
  );
  await waitFor(
    () => tester.widgetList<RawImage>(image).firstOrNull?.image != previous,
  );
  return tester.getRect(image);
}

Future<void> _verifyBrowserGestures(
  WidgetTester tester,
  WebSocket stream,
  List<Map<String, dynamic>> inputs,
  _WaitFor waitFor,
) async {
  final bounds = await _showScreen(tester, stream, waitFor);
  Offset point(int column, int row) =>
      bounds.topLeft +
      Offset(
        (column + 0.5) * bounds.width / 800,
        (row + 0.5) * bounds.height / 500,
      );
  final start = point(200, 125);
  Future<void> scroll(Offset delta) => tester.sendEventToBinding(
    PointerScrollEvent(position: start, scrollDelta: delta),
  );
  var frame = 1;
  var sequence = 0;
  bool canRelease() => tester
      .widget<FilledButton>(find.widgetWithText(FilledButton, '交还助手'))
      .enabled;
  void acknowledge(int inputSeq) => stream.add(
    jsonEncode({
      'sessionId': 'browser-1',
      'seq': ++frame,
      'type': 'control-event',
      'event': 'input-ack',
      'inputSeq': inputSeq,
    }),
  );
  Future<void> verify(Map<String, dynamic> event) async {
    sequence++;
    await waitFor(() => inputs.length >= sequence);
    expect(inputs, hasLength(sequence));
    expect(inputs.last['seq'], sequence);
    expect(inputs.last['event'], event);
    acknowledge(sequence);
    await waitFor(canRelease);
  }

  await scroll(Offset.zero);
  await scroll(const Offset(0, 250));
  await waitFor(() => inputs.isNotEmpty);
  acknowledge(99);
  await _showScreen(tester, stream, waitFor, seq: ++frame);
  expect(canRelease(), isFalse);
  await scroll(const Offset(100, 0));
  final blocked = await tester.startGesture(
    start,
    kind: PointerDeviceKind.mouse,
  );
  await verify({'type': 'scroll', 'direction': 'down', 'amount': 3});
  await blocked.up();
  for (final (delta, direction, amount) in [
    (const Offset(-3000, 50), 'left', 20),
    (const Offset(1, 0), 'right', 1),
    (const Offset(200, -200), 'up', 2),
  ]) {
    await scroll(delta);
    await verify({'type': 'scroll', 'direction': direction, 'amount': amount});
  }
  await tester.tapAt(
    start,
    kind: PointerDeviceKind.mouse,
    buttons: kSecondaryMouseButton,
  );
  await verify({
    'type': 'right_click',
    'coordinate': [200, 125],
  });
  final cancelled = await tester.startGesture(start);
  await cancelled.cancel();
  Future<void> moveTo(Offset end) async {
    final gesture = await tester.startGesture(
      start,
      kind: PointerDeviceKind.mouse,
    );
    await gesture.moveTo(end);
    await gesture.up();
  }

  await moveTo(bounds.bottomRight + const Offset(1, 1));
  await moveTo(point(203, 125));
  await verify({
    'type': 'left_click',
    'coordinate': [203, 125],
  });
  await moveTo(point(203, 126));
  await verify({
    'type': 'drag',
    'start': [200, 125],
    'end': [203, 126],
  });
}
