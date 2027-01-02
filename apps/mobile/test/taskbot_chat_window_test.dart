import 'package:flutter/services.dart';
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/l10n/app_locale_preset.dart';
import 'package:remote_vibecoding_mobile/l10n/app_text.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/gateway_event.dart';
import 'package:remote_vibecoding_mobile/models/runtime_model_catalog.dart';
import 'package:remote_vibecoding_mobile/models/taskbot.dart';
import 'package:remote_vibecoding_mobile/models/taskbot_process.dart';
import 'package:remote_vibecoding_mobile/widgets/taskbots/taskbot_process_view.dart';
import 'package:remote_vibecoding_mobile/screens/taskbot_detail_screen.dart';
import 'package:remote_vibecoding_mobile/services/gateway_socket.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/widgets/taskbots/taskbot_chat_cards.dart';
import 'package:remote_vibecoding_mobile/widgets/app_floating_surface.dart';

class _Socket extends GatewaySocket {
  final events = StreamController<GatewayEvent>.broadcast();
  @override
  Stream<GatewayEvent> connect(
    AuthConfig config, {
    String? sessionId,
    bool? includeRaw,
    bool summaryOnly = false,
    String clientType = 'app',
  }) => events.stream;
  void refresh() =>
      events.add(const GatewayEvent(type: 'taskbot-update', timestamp: ''));
}

class _Chat {
  _Chat(this.server) {
    server.listen(_serve);
  }
  final HttpServer server;
  final socket = _Socket();
  final reads = <Uri>[];
  final processReads = <Uri>[];
  final events = <Map<String, dynamic>>[];
  String? automationLabel;
  bool heartbeatRunning = false;
  bool scheduled = false;
  bool chatRunning = false;
  final snapshots = <TaskBotInteractionSnapshot>[];
  bool disconnect = false;
  final sends = <String>[];
  final messages = <Map<String, dynamic>>[];
  Map<String, dynamic>? live;
  Completer<void>? holdOlder;
  Completer<void>? holdTail;
  bool failOlder = false;
  late final config = AuthConfig(
    baseUrl: 'http://127.0.0.1:${server.port}',
    username: 'test',
    token: 'test',
  );

  void add(String content, {String role = 'user'}) {
    messages.add({
      'id': 'm${messages.length + 1}',
      'role': role,
      'content': content,
    });
  }

  Future<void> _serve(HttpRequest request) async {
    final before = request.uri.queryParameters['beforeMessageId'];
    final bot = request.uri.pathSegments[1];
    final response = request.response;
    // 浏览器能力探测独立于聊天分页，不能把它当作一次尾页读取。
    if (request.uri.path == '/computer-use/capabilities' && request.method == 'GET') {
      response.write(jsonEncode({'available': false}));
      await response.close();
      return;
    }
    response.persistentConnection = false;
    response.headers.contentType = ContentType.json;
    if (request.uri.path.endsWith('/chat/process') && request.method == 'GET') {
      processReads.add(request.uri);
      final params = request.uri.queryParameters;
      final after = int.parse(params['after']!);
      if (disconnect && after == 100) {
        response.statusCode = 500;
        response.write('{"message":"disconnected"}');
      } else {
        final end = (after + int.parse(params['limit']!)).clamp(
          0,
          events.length,
        );
        response.write(
          jsonEncode({
            'ok': true,
            'turnId': params['turnId'],
            'events': events.sublist(after, end),
            'hasMore': end < events.length,
            'nextCursor': end,
          }),
        );
      }
      await response.close();
      return;
    }
    if (request.method == 'POST') {
      final data =
          jsonDecode(await utf8.decodeStream(request)) as Map<String, dynamic>;
      sends.add(data['content'] as String);
      add(sends.last);
      live = {'label': '等待首字'};
      if (sends.length == 3) messages.last['deliveryMode'] = 'queued';
    } else {
      reads.add(request.uri);
    }
    final source = bot == 'a'
        ? messages
        : [
            {'id': 'other', 'role': 'user', 'content': '另一个助手'},
          ];
    final end = before == null
        ? source.length
        : source.indexWhere((m) => m['id'] == before);
    final limit = int.parse(request.uri.queryParameters['limit'] ?? '15');
    final start = (end - limit).clamp(0, end);
    final body = {
      'ok': true,
      'thread': {
        'id': bot,
        'botId': bot,
        'title': bot,
        'status': live == null && !chatRunning ? 'idle' : 'running',
        'messages': source.sublist(start, end),
      },
      'heartbeatState': {'running': heartbeatRunning},
      'scheduleSummary': {'runningCount': scheduled ? 1 : 0},
      'messagePage': {
        'hasMore': start > 0,
        'totalCount': source.length,
        if (start > 0) 'nextBeforeMessageId': source[start]['id'],
      },
      if (bot == 'a' && live != null) 'liveActivity': live,
      if (automationLabel != null) 'liveActivity': {'label': automationLabel},
    };
    if (before != null) {
      if (failOlder) {
        response.statusCode = 500;
        response.write('{"message":"加载失败"}');
        await response.close();
        return;
      }
      await holdOlder?.future;
    } else if (request.method == 'GET') {
      final hold = holdTail;
      holdTail = null;
      await hold?.future;
    }
    response.write(jsonEncode(body));
    await response.close();
  }

  Widget app([String bot = 'a', bool dark = false]) => MaterialApp(
    theme: dark ? AppThemeFactory.warmCharcoal() : AppThemeFactory.warmPaper(),
    home: TaskBotDetailScreen(
      config: config,
      bot: TaskBotModel(id: bot, name: bot, provider: 'codex'),
      gatewaySocket: socket,
      onBotUpdated: snapshots.add,
      loadModelCatalog: ({bool forceRefresh = false}) async =>
          RuntimeModelCatalogModel.fromJson({'providers': []}),
    ),
  );
}

Future<_Chat> _setupChat(WidgetTester tester) async {
  final chat = (await tester.runAsync(
    () async => _Chat(await HttpServer.bind(InternetAddress.loopbackIPv4, 0)),
  ))!;
  addTearDown(
    () => tester.runAsync(() async {
      await chat.socket.events.close();
      await chat.server.close(force: true);
    }),
  );
  return chat;
}

Future<void> waitUntil(WidgetTester tester, bool Function() ready) async {
  for (var i = 0; i < 60; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 12)),
    );
    await tester.pump(const Duration(milliseconds: 16));
    if (ready()) return;
  }
  expect(ready(), isTrue);
}

Finder message(int i) => find.byKey(ValueKey('taskbot-msg-m$i'));

void main() {
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
  });
  final overrides = HttpOverrides.current;
  setUpAll(() {
    TestWidgetsFlutterBinding.ensureInitialized();
    HttpOverrides.global = null;
  });
  tearDownAll(() => HttpOverrides.global = overrides);

  testWidgets('巡检和定时任务仅同步运行摘要，写入私聊结果才刷新时间', (tester) async {
    final chat = await _setupChat(tester);
    chat.add('上次私聊');
    await tester.pumpWidget(chat.app());
    await waitUntil(tester, () => message(1).evaluate().isNotEmpty);
    var bot = TaskBotModel.fromJson({
      'id': 'a',
      'lastMessagePreview': '上次私聊',
      'lastMessageAt': '2026-12-01T00:00:00Z',
    });

    Future<void> check({bool result = false}) async {
      final before = chat.snapshots.length;
      chat.socket.refresh();
      await waitUntil(tester, () => chat.snapshots.length > before);
      final snapshot = chat.snapshots.last;
      expect(snapshot.touchedPrivateChat, result);
      bot = snapshot.applyTo(bot);
      expect(bot.stats.activeTasks, chat.chatRunning ? 1 : 0);
      expect(bot.isRunning, chat.chatRunning || chat.heartbeatRunning || chat.scheduled);
      expect(bot.activeSummary, chat.automationLabel);
      expect(bot.lastMessagePreview, result ? '定时结果' : '上次私聊');
      expect(DateTime.parse(bot.lastMessageAt!), DateTime.utc(2026, 12, result ? 2 : 1));
    }

    chat.heartbeatRunning = true;
    chat.automationLabel = '巡检中';
    await check();
    chat.automationLabel = '检查队列';
    await check();
    chat.chatRunning = true;
    await check();
    chat.chatRunning = false;
    await check();
    chat.heartbeatRunning = false;
    chat.automationLabel = null;
    await check();
    chat.scheduled = true;
    await check();
    chat.scheduled = false;
    await check();
    chat.scheduled = true;
    await check();
    chat.scheduled = false;
    chat.add('定时结果', role: 'assistant');
    chat.messages.last['createdAt'] = '2026-12-02T00:00:00Z';
    await check(result: true);
    await waitUntil(tester, () => message(2).evaluate().isNotEmpty);
    await tester.pumpWidget(const SizedBox.shrink());
    // 允许排队的快照请求在回环服务关闭前完成。
    for (var i = 0; i < 6; i++) {
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 15)));
      await tester.pump();
    }
  });

  test('过程页拒收错轮、缺号和停滞，重放只追加一次，步骤只更新自身', () async {
    final responses = <Map<String, dynamic>>[];
    final turn = TaskBotProcess(
      'a',
      (id, after) async => responses.removeAt(0),
    );
    addTearDown(turn.dispose);
    Map<String, dynamic> text(int seq, String text) => {
      'itemId': 'p',
      'seq': seq,
      'kind': 'text',
      'op': 'append',
      'text': text,
    };
    Map<String, dynamic> step(int seq, String status) => {
      'itemId': 's',
      'seq': seq,
      'kind': 'tool',
      'title': '执行',
      'status': status,
    };
    for (final bad in [
      {
        'turnId': 'b',
        'events': [text(1, '旧轮')],
        'nextCursor': 1,
      },
      {
        'turnId': 'a',
        'events': [text(1, '半页'), text(3, '跳号')],
        'nextCursor': 3,
      },
      {'turnId': 'a', 'events': [], 'hasMore': true, 'nextCursor': 0},
    ]) {
      responses.add(bad);
      await turn.refresh();
      expect(turn.failed, isTrue);
      expect(turn.rows(), isEmpty);
    }
    responses.addAll([
      {
        'turnId': 'a',
        'events': [text(1, '开始'), step(2, 'running')],
        'nextCursor': 2,
        'hasMore': true,
      },
      {
        'turnId': 'a',
        'events': [step(2, 'running'), text(3, '结束'), step(4, 'failed')],
        'nextCursor': 4,
      },
    ]);
    await turn.refresh();
    expect(turn.rows().map((r) => r.text), ['开始结束', '执行']);
    expect(turn.rows().last.status, 'failed');
  });

  for (final dark in [false, true]) {
    testWidgets('320dp ${dark ? '暗色' : '亮色'}下过程完整展示、断线续读、终答去重及重进回看', (
      tester,
    ) async {
      await tester.binding.setSurfaceSize(const Size(320, 680));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final chat = await _setupChat(tester);
      chat.add('首轮');
      chat.messages.last['processTurnId'] = 'msg_1';
      chat.live = {
        'processTurnId': 'msg_1',
        'label': '执行中',
        'preview': '截断旧快照',
      };
      final long = '第一条完整说明🙂\n' * 35;
      void event(Map<String, dynamic> e) =>
          chat.events.add({...e, 'seq': chat.events.length + 1});
      event({
        'kind': 'text',
        'itemId': 'p',
        'text': long,
        'phase': 'commentary',
        'op': 'replace',
      });
      for (var i = 0; i < 115; i++) {
        event({
          'kind': 'tool',
          'itemId': 's$i',
          'title': '完整步骤$i ${'长标题' * 12}',
          'status': i == 114 ? 'failed' : 'completed',
        });
      }
      chat.disconnect = true;
      await tester.pumpWidget(chat.app('a', dark));
      await waitUntil(
        tester,
        () => find.text('部分步骤加载失败').evaluate().isNotEmpty,
      );
      expect(find.text('截断旧快照'), findsNothing);
      chat.disconnect = false;
      chat.socket.refresh();
      final last = '完整步骤114 ${'长标题' * 12}';
      await waitUntil(tester, () => find.text(last).evaluate().isNotEmpty);
      expect(tester.widget<Text>(find.text(last)).maxLines, 1);
      await tester.tap(find.text(last));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      final detail = find.byWidgetPredicate((w) => w is SelectableText && w.data == last);
      expect(detail, findsOneWidget);
      expect(tester.widget<SelectableText>(detail).maxLines, isNull);
      await tester.tap(find.text(last).first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      expect(detail, findsNothing);
      expect(tester.widget<Text>(find.text(last)).maxLines, 1);
      expect(chat.processReads.map((r) => r.queryParameters['after']), [
        '0',
        '100',
        '100',
      ]);
      await tester.pump();
      expect(find.byType(TaskBotProcessRow).evaluate().length, lessThan(116));
      final controller = tester
          .widget<CustomScrollView>(find.byType(CustomScrollView).first)
          .controller!;
      controller.jumpTo(controller.position.maxScrollExtent);
      await tester.pump();
      await tester.pump();
      expect(find.text(long), findsOneWidget);
      controller.jumpTo(200);
      await tester.pump();
      await tester.pump();
      final anchor = find.text('完整步骤110 ${'长标题' * 12}');
      final before = tester.getTopLeft(anchor).dy;
      expect(before, inInclusiveRange(0, 680));
      event({
        'kind': 'text',
        'itemId': 'answer',
        'text': '本轮终答',
        'phase': 'final_answer',
        'op': 'replace',
      });
      await tester.pump();
      expect(tester.getTopLeft(anchor).dy, closeTo(before, 1));
      chat.live = null;
      chat.add('本轮终答', role: 'assistant');
      chat.messages.last['processTurnId'] = 'msg_1';
      chat.socket.refresh();
      final processToggle = find.byKey(
        const ValueKey('taskbot-process-toggle-msg_1'),
      );
      await waitUntil(
        tester,
        () =>
            message(2).evaluate().isNotEmpty &&
            processToggle.evaluate().isNotEmpty &&
            chat.processReads.length == 4,
      );
      // 实时切为归档后默认收敛为折叠态。
      expect(find.text(last), findsNothing);
      await tester.tap(processToggle);
      await tester.pumpAndSettle();
      controller.jumpTo(0);
      await tester.pump();
      await tester.pump();
      expect(find.text(last), findsOneWidget);
      expect(
        find.descendant(
          of: find.byType(TaskBotProcessView),
          matching: find.text('本轮终答'),
        ),
        findsNothing,
      );
      await tester.pumpWidget(const SizedBox());
      await tester.pumpWidget(chat.app('a', dark));
      await waitUntil(
        tester,
        () => processToggle.evaluate().isNotEmpty,
      );
      expect(find.text(last), findsNothing);
      await tester.tap(processToggle);
      await tester.pumpAndSettle();
      await waitUntil(tester, () => find.text(last).evaluate().isNotEmpty);
      expect(chat.processReads.last.queryParameters['after'], '100');
      expect(chat.sends, isEmpty);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('上翻三页时保留阅读锚点，历史失败重试、并发尾页与重进均只读', (tester) async {
    final chat = await _setupChat(tester);
    for (var i = 1; i <= 45; i++) {
      chat.add('消息$i');
    }
    await tester.pumpWidget(chat.app());
    await waitUntil(tester, () => message(45).evaluate().isNotEmpty);
    await tester.pump(const Duration(milliseconds: 300));
    ScrollController controller() => tester
        .widget<CustomScrollView>(find.byType(CustomScrollView).first)
        .controller!;
    expect(controller().offset, 0);
    Future<void> top() async {
      controller().jumpTo(controller().position.maxScrollExtent);
      await tester.pump();
    }

    final gate = chat.holdOlder = Completer<void>();
    await top();
    await waitUntil(tester, () => chat.reads.length == 2);
    await top();
    final anchor = message(33);
    final y = tester.getTopLeft(anchor).dy;
    expect(y, inInclusiveRange(0, 600));
    chat.add('新需求');
    chat.add('新回复', role: 'assistant');
    chat.socket.refresh();
    String unread() => tester
        .widget<AppFloatingJumpBottomButton>(
          find.byType(AppFloatingJumpBottomButton),
        )
        .label;
    await waitUntil(tester, () => unread() == '2 条新消息');
    expect(tester.getTopLeft(anchor).dy, closeTo(y, 1));
    gate.complete();
    await waitUntil(
      tester,
      () => controller().position.maxScrollExtent > controller().offset + 500,
    );
    expect(tester.getTopLeft(anchor).dy, closeTo(y, 1));
    chat.failOlder = true;
    await top();
    await waitUntil(tester, () => find.text('重试').evaluate().isNotEmpty);
    chat.failOlder = false;
    // 反向时序：先发尾页，等历史重试完成后才投递尾页。
    final tail = chat.holdTail = Completer<void>();
    chat.add('再一条', role: 'assistant');
    chat.socket.refresh();
    await waitUntil(tester, () => chat.holdTail == null);
    await tester.tap(find.text('重试'));
    await waitUntil(
      tester,
      () => controller().position.maxScrollExtent > controller().offset + 500,
    );
    // 等待跳到估算顶部后的惯性回弹结束，再量取稳定的阅读位置。
    await tester.pump(const Duration(milliseconds: 600));
    await tester.pump();
    expect(controller().position.isScrollingNotifier.value, isFalse);
    final secondAnchor = message(18);
    final secondY = tester.getTopLeft(secondAnchor).dy;
    tail.complete();
    await waitUntil(tester, () => unread() == '3 条新消息');
    expect(tester.getTopLeft(secondAnchor).dy, closeTo(secondY, 1));
    await top();
    expect(message(1), findsOneWidget);
    expect(chat.reads.map((u) => u.queryParameters['beforeMessageId']), [
      null,
      'm31',
      null,
      'm16',
      null,
      'm16',
    ]);
    expect(chat.reads.every((u) => u.queryParameters['limit'] == '15'), isTrue);
    expect(chat.sends, isEmpty);
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(chat.app());
    await waitUntil(tester, () => message(48).evaluate().isNotEmpty);
    expect(controller().offset, 0);
    expect(message(46), findsOneWidget);
  });

  testWidgets('连续到达三批变高消息，阅读锚点跨过未读分页边界保持不变', (tester) async {
    final chat = await _setupChat(tester);
    for (var i = 1; i <= 15; i++) {
      chat.add('历史$i');
    }
    await tester.pumpWidget(chat.app());
    await waitUntil(tester, () => message(15).evaluate().isNotEmpty);
    await tester.pump(const Duration(milliseconds: 300));
    final controller = tester
        .widget<CustomScrollView>(find.byType(CustomScrollView).first)
        .controller!;
    controller.jumpTo(controller.position.maxScrollExtent - 60);
    await tester.pump(const Duration(milliseconds: 300));
    final anchor = message(3);
    final y = tester.getTopLeft(anchor).dy;
    for (final count in [12, 24, 36]) {
      for (var i = 0; i < 12; i++) {
        chat.add(
          '消息$count-$i${'\n详情' * (i % 3)}',
          role: i.isEven ? 'assistant' : 'user',
        );
      }
      chat.socket.refresh();
      await waitUntil(
        tester,
        () =>
            tester
                .widget<AppFloatingJumpBottomButton>(
                  find.byType(AppFloatingJumpBottomButton),
                )
                .label ==
            '$count 条新消息',
      );
      expect(tester.getTopLeft(anchor).dy, closeTo(y, 1), reason: '到达$count条时');
    }
  });

  testWidgets('连续发三条需求，等待首字、同长替换、排队自动执行和切换时迟到回包', (tester) async {
    final chat = await _setupChat(tester);
    await tester.pumpWidget(chat.app());
    await waitUntil(tester, () => chat.reads.isNotEmpty);
    await tester.pump(const Duration(milliseconds: 300));
    final card = find.byType(TaskBotLiveActivityCard);
    TaskBotLiveActivity live() =>
        tester.widget<TaskBotLiveActivityCard>(card).activity;
    Future<void> send(String text) async {
      await tester.enterText(
        find.byKey(const ValueKey('taskbot-composer-text-field')),
        text,
      );
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('taskbot-composer-action')));
      await waitUntil(
        tester,
        () =>
            card.evaluate().isNotEmpty &&
            live().label == '等待首字' &&
            message(chat.messages.length).evaluate().isNotEmpty,
      );
      expect(live().plan, isNull);
      expect(live().steps, isEmpty);
      expect(live().preview, isNull);
      expect(live().reasoning, isNull);
      await tester.pump(const Duration(milliseconds: 300));
    }

    await send('天气如何');
    chat.live = {
      'label': '执行中',
      'preview': '预览甲',
      'reasoning': '推理甲',
      'steps': [
        {'title': '步骤甲', 'status': 'running'},
      ],
      'plan': {
        'steps': [
          {'step': '旧计划', 'status': 'pending'},
        ],
      },
    };
    chat.socket.refresh();
    await waitUntil(tester, () => live().preview == '预览甲');
    expect(live().plan, isNotNull);
    final late = chat.holdTail = Completer<void>();
    await tester.pump(const Duration(milliseconds: 2600));
    await waitUntil(tester, () => chat.holdTail == null);
    chat.add('晴天', role: 'assistant');
    await send('写个脚本');
    late.complete();
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 60)),
    );
    await tester.pump(const Duration(milliseconds: 100));
    expect(live().preview, isNull);
    expect(message(2), findsOneWidget);
    expect(
      tester.getTopLeft(message(2)).dy,
      lessThan(tester.getTopLeft(message(3)).dy),
    );
    for (final suffix in ['乙', '丙']) {
      chat.live = {
        'label': '执行中',
        'preview': '预览$suffix',
        'reasoning': '推理$suffix',
      };
      chat.socket.refresh();
      await waitUntil(tester, () => live().preview == '预览$suffix');
      expect(live().reasoning, '推理$suffix');
    }
    await send('安排日程');
    chat.add('脚本已完成', role: 'assistant');
    chat.live = {'label': '排队转执行', 'preview': '日程预览'};
    chat.socket.refresh();
    await waitUntil(tester, () => live().preview == '日程预览');
    expect(message(5), findsOneWidget);
    chat.add('日程已完成', role: 'assistant');
    chat.live = null;
    chat.socket.refresh();
    await waitUntil(tester, () => card.evaluate().isEmpty);
    expect(message(6), findsOneWidget);
    expect(chat.sends, ['天气如何', '写个脚本', '安排日程']);
    final previous = chat.holdTail = Completer<void>();
    chat.socket.refresh();
    await waitUntil(tester, () => chat.holdTail == null);
    await tester.pumpWidget(chat.app('b'));
    await waitUntil(
      tester,
      () =>
          find.byKey(const ValueKey('taskbot-msg-other')).evaluate().isNotEmpty,
    );
    previous.complete();
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 80)),
    );
    await tester.pump(const Duration(milliseconds: 100));
    expect(message(6), findsNothing);
    expect(card, findsNothing);
  });

  testWidgets('TaskBotProcessView 归档默认折叠并支持点按展开/收起，空步骤不渲染触发条', (
    tester,
  ) async {
    var fail = false;
    var events = <Map<String, dynamic>>[];
    final turn = TaskBotProcess('turn-arch', (id, after) async {
      if (fail) throw StateError('boom');
      return {
        'turnId': id,
        'nextCursor': events.length,
        'hasMore': false,
        'events': events.skip(after).toList(),
      };
    });
    addTearDown(turn.dispose);

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: Scaffold(
          body: SelectionArea(
            child: SingleChildScrollView(
              child: TaskBotProcessView(turn: turn),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final toggle = find.byKey(const ValueKey('taskbot-process-toggle-turn-arch'));
    expect(toggle, findsNothing);

    events = [
      {'seq': 1, 'kind': 'tool', 'itemId': 's1', 'title': '读取配置', 'status': 'completed'},
      {'seq': 2, 'kind': 'command', 'itemId': 's2', 'title': 'flutter test', 'status': 'completed'},
    ];
    await turn.refresh();
    await tester.pumpAndSettle();

    expect(toggle, findsOneWidget);
    expect(find.text('调用工具、执行命令 · 2 步'), findsOneWidget);
    expect(find.text('读取配置'), findsNothing);

    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(find.text('读取配置'), findsOneWidget);
    expect(find.text('flutter test'), findsOneWidget);

    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(find.text('读取配置'), findsNothing);

    fail = true;
    await turn.refresh();
    await tester.pumpAndSettle();
    expect(find.text('部分步骤加载失败'), findsOneWidget);
    expect(find.text('重试'), findsOneWidget);
  });

  testWidgets('TaskBotProcessView 实时态默认展开，手动收起后流式刷新不重弹，转归档默认收敛', (
    tester,
  ) async {
    final events = <Map<String, dynamic>>[
      {'seq': 1, 'kind': 'tool', 'itemId': 's1', 'title': '实时步骤1', 'status': 'running'},
    ];
    final turn = TaskBotProcess('turn-live', (id, after) async {
      return {
        'turnId': id,
        'nextCursor': events.length,
        'hasMore': false,
        'events': events.skip(after).toList(),
      };
    });
    addTearDown(turn.dispose);
    await turn.refreshLive();

    var live = true;
    late StateSetter outerSetState;
    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: StatefulBuilder(
          builder: (context, setState) {
            outerSetState = setState;
            return Scaffold(
              body: SingleChildScrollView(
                child: TaskBotProcessView(turn: turn, live: live),
              ),
            );
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    final toggle = find.byKey(const ValueKey('taskbot-process-toggle-turn-live'));
    expect(find.text('调用工具 · 1 步'), findsOneWidget);
    expect(find.text('实时步骤1'), findsOneWidget);

    // 手动收起
    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(find.text('实时步骤1'), findsNothing);

    // 后续流式步骤刷新与父级重建均不得强行弹开
    events.add({
      'seq': 2,
      'kind': 'tool',
      'itemId': 's2',
      'title': '实时步骤2',
      'status': 'completed',
    });
    await turn.refreshLive();
    outerSetState(() {});
    await tester.pumpAndSettle();
    expect(find.text('调用工具 · 2 步'), findsOneWidget);
    expect(find.text('实时步骤1'), findsNothing);
    expect(find.text('实时步骤2'), findsNothing);

    // 再次展开后切换为归档态，应默认收敛为折叠态
    await tester.tap(toggle);
    await tester.pumpAndSettle();
    expect(find.text('实时步骤2'), findsOneWidget);

    outerSetState(() => live = false);
    await tester.pumpAndSettle();
    expect(find.text('实时步骤2'), findsNothing);
  });

  testWidgets('TaskBotProcessView 在 320dp 窄屏与英文环境下展示步数不溢出', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(320, 640));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    AppText.setLocalePreset(AppLocalePreset.en);
    addTearDown(() => AppText.setLocalePreset(AppLocalePreset.system));

    final events = [
      for (var i = 1; i <= 3; i++)
        {
          'seq': i,
          'kind': 'tool',
          'itemId': 's$i',
          'title': 'Step $i ${'very_long_segment_' * 4}',
          'status': 'completed',
        },
    ];
    final turn = TaskBotProcess('turn-en', (id, after) async {
      return {
        'turnId': id,
        'nextCursor': events.length,
        'hasMore': false,
        'events': events.skip(after).toList(),
      };
    });
    addTearDown(turn.dispose);
    await turn.refresh();

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmCharcoal(),
        home: Scaffold(
          body: SingleChildScrollView(
            child: TaskBotProcessView(turn: turn),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Use tools · 3 steps'), findsOneWidget);
    expect(find.textContaining('Step 1'), findsNothing);

    await tester.tap(find.byKey(const ValueKey('taskbot-process-toggle-turn-en')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Step 1'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
