// ignore_for_file: depend_on_referenced_packages

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rcodex_desktop/gateway/desktop_data.dart';
import 'package:rcodex_desktop/gateway/desktop_realtime.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_ask_user_card.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_delegation_cards.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_feed.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_header.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_interaction_flow.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_live_dock.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_mention_composer.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_plan_tray.dart';
import 'package:rcodex_desktop/views/desktop_plan_checklist.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_sheets.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_sidebar.dart';
import 'package:rcodex_desktop/views/desktop_botgroups_view.dart';
import 'package:rcodex_desktop/views/desktop_memory_widgets.dart';
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_protocol/models/session_attachment.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_http_etag_cache.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

const _testEndpoint = AuthConfig(
  baseUrl: 'http://127.0.0.1:8787',
  username: 'tester',
  token: 'test-token',
);

void main() {
  Widget wrap(Widget child) => MaterialApp(
    theme: rcodexDesktopTheme(Brightness.light, accent: DesktopAccent.graphite),
    home: Scaffold(body: child),
  );

  GatewayApi mockApi(
    FutureOr<Map<String, dynamic>> Function(http.Request request) reply,
  ) {
    final client = MockClient(
      (request) async => http.Response(
        jsonEncode(await reply(request)),
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      ),
    );
    addTearDown(client.close);
    return GatewayApi(environment: _TestEnvironment(client));
  }

  const groupJson = {
    'id': 'g1',
    'name': '测试团队',
    'members': [
      {'botId': 'b1', 'name': '战马', 'handle': 'dev', 'role': 'dev'},
    ],
  };
  final group = BotGroupModel.fromJson(groupJson);

  for (final brightness in Brightness.values) {
    testWidgets('用户气泡及列表行内分支名拖选可见，快捷键只复制选区 $brightness', (tester) async {
      tester.view.physicalSize = const Size(1600, 960);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      const first = 'origin/botgroup/desktop-rcodex';
      const second = 'botgroup/desktop-rcodex-z8bs';
      const user = '选择方案 1：先保留 -z8bs 与旧工作树，待基于 8885a1279 切换后再迁移绑定';
      final writes = <String>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') {
            writes.add(call.arguments['text'] as String);
          }
          return null;
        },
      );
      final api = mockApi(
        (_) => {
          'groups': [groupJson],
          'group': groupJson,
          'messages': [
            {
              'id': 'user',
              'seq': 1,
              'groupId': 'g1',
              'senderType': 'user',
              'senderName': '主人',
              'content': user,
            },
            {
              'id': 'reply',
              'seq': 2,
              'groupId': 'g1',
              'senderType': 'bot',
              'senderName': '战马',
              'content': '收到\n\n- `$first` 已对齐。\n- 暂保留 `$second` 与旧工作树。',
            },
          ],
        },
      );
      final key = GlobalKey();
      await tester.pumpWidget(
        MaterialApp(
          theme: rcodexDesktopTheme(brightness, accent: DesktopAccent.graphite),
          home: Scaffold(
            body: RepaintBoundary(
              key: key,
              child: DesktopBotGroupsView(
                data: DesktopData(_testEndpoint, api: api),
                foreground: false,
                onInspect: (_) {},
                onSelect: (_) {},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final boundary =
          key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      Future<List<int>> pixels(Rect rect) async {
        final layer = boundary.debugLayer! as OffsetLayer;
        final capture = layer.toImageSync(rect);
        final bytes = await tester.runAsync(
          () => capture.toByteData(format: ui.ImageByteFormat.rawRgba),
        );
        capture.dispose();
        return bytes!.buffer.asUint8List();
      }

      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer();
      for (final target in ['先保留 -z8bs 与旧工作树', first, second]) {
        final paragraph = tester.renderObject<RenderParagraph>(
          find.byWidgetPredicate(
            (widget) =>
                widget is RichText &&
                widget.text.toPlainText().contains(target),
          ),
        );
        final start = paragraph.text.toPlainText().indexOf(target);
        final range = TextSelection(
          baseOffset: start,
          extentOffset: start + target.length,
        );
        final box = paragraph.getBoxesForSelection(range).first.toRect();
        final bounds = box
            .shift(paragraph.localToGlobal(Offset.zero, ancestor: boundary))
            .deflate(1);
        Offset caret(int offset) => paragraph.localToGlobal(
          paragraph.getOffsetForCaret(TextPosition(offset: offset), Rect.zero) +
              const Offset(0, 7),
        );
        await mouse.moveTo(caret(start));
        await tester.pumpAndSettle();
        final before = await pixels(bounds);
        await mouse.down(caret(start));
        await mouse.moveTo(caret(range.end));
        await mouse.up();
        await tester.pumpAndSettle();
        final after = await pixels(bounds);
        await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
        await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
        await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
        await tester.pump();
        expect(writes.last, target);
        final changed = Iterable<int>.generate(
          before.length,
        ).where((index) => (before[index] - after[index]).abs() > 10).length;
        expect(
          changed,
          greaterThan(before.length * 0.01),
          reason: '$target 的选区必须可见',
        );
      }
      await mouse.removePointer();
      await tester.pumpWidget(const SizedBox.shrink());
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
  }

  testWidgets('群回复鼠标拖选后快捷键和按钮只复制选区，取消选择后复制整条', (tester) async {
    tester.view.physicalSize = const Size(1440, 880);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    final writes = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          writes.add(call.arguments['text'] as String);
        }
        return null;
      },
    );
    const content = '前面**只复制这里**后面\n\n另一段';
    final api = mockApi(
      (request) => {
        'groups': [groupJson],
        'group': groupJson,
        'messages': [
          {
            'id': 'reply',
            'seq': 1,
            'groupId': 'g1',
            'senderType': 'bot',
            'senderName': '战马',
            'content': content,
          },
        ],
      },
    );
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: DesktopData(_testEndpoint, api: api),
          foreground: false,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    final paragraph = tester.renderObject<RenderParagraph>(
      find.text('前面只复制这里后面', findRichText: true),
    );
    Offset caret(int index) => paragraph.localToGlobal(
      paragraph.getOffsetForCaret(TextPosition(offset: index), Rect.zero) +
          const Offset(0, 7),
    );
    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    await mouse.addPointer(location: caret(2));
    await tester.pumpAndSettle();
    await mouse.down(caret(2));
    await mouse.moveTo(caret(7));
    await mouse.up();
    await tester.pumpAndSettle();
    await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
    await tester.pump();
    expect(writes, ['只复制这里']);
    final button = tester.getCenter(find.byTooltip('复制选中'));
    await mouse.moveTo(button);
    await mouse.down(button);
    await tester.pump();
    await mouse.up();
    await tester.pump();
    expect(writes, ['只复制这里', '只复制这里']);
    await mouse.down(caret(0));
    await mouse.up();
    await tester.pump(const Duration(seconds: 3));
    await tester.tap(find.byTooltip('复制全文'));
    await tester.pump();
    expect(writes.last, content);
    await mouse.removePointer();
    await tester.pumpWidget(const SizedBox.shrink());
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  final middle = '自动折行不分段。' * 16;
  for (final (scenario, content, expected) in [
    ('跨段', '前面**只复制这里**后面\n\n$middle\n\n另一段中文结尾', '只复制这里后面\n$middle\n另一段中文'),
    ('纯列表', '- 前面`只复制这里`后面\n- $middle\n- 另一段中文结尾', '只复制这里后面\n•$middle\n•另一段中文'),
    (
      '列表至正文',
      '收到\n\n- 前面`只复制这里`后面\n- $middle\n\n另一段中文结尾',
      '只复制这里后面\n•$middle\n另一段中文',
    ),
  ]) {
    for (final reverse in [false, true]) {
      testWidgets('群回复${reverse ? '反向' : '正向'}$scenario拖选后追加消息，键盘和唯一复制按钮只保留段落换行', (
        tester,
      ) async {
        final writes = <String>[];
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          (call) async {
            if (call.method == 'Clipboard.setData') {
              writes.add(call.arguments['text'] as String);
            }
            return null;
          },
        );
        final scroll = ScrollController();
        addTearDown(scroll.dispose);
        final keys = <int, GlobalKey>{};
        Widget feed({bool append = false}) => wrap(
          DesktopBotGroupFeed(
            scrollController: scroll,
            group: group,
            messages: [
              for (final seq in [1, if (append) 2])
                BotGroupMessageModel.fromJson({
                  'id': 'msg$seq',
                  'seq': seq,
                  'groupId': 'g1',
                  'senderType': 'bot',
                  'senderName': '战马',
                  'content': seq == 1 ? content : '追加消息',
                }),
            ],
            pendingMessages: const [],
            liveActivities: const [],
            endpoint: _testEndpoint,
            processExpanded: true,
            hasMoreOlder: false,
            loadingOlder: false,
            showJumpToLatest: false,
            spotlightSeq: null,
            seqKeys: keys,
            onLoadOlder: () {},
            onJumpToLatest: () {},
            onJumpToSeq: (_) {},
            onOpenSessionsForBot: (_) {},
            onSendDecision: (_) async => true,
            onPrefillInput: (_) {},
            onRetryPending: (_) {},
            onEditPending: (_) {},
            onRemovePending: (_) {},
            onRememberMessage: (_) {},
            onOpenFileLink: (_, _) {},
            onOpenHtmlPreview: (_, _) {},
          ),
        );
        await tester.pumpWidget(feed());
        await tester.pumpAndSettle();
        Offset caret(String label, int index) {
          final paragraph = tester.renderObject<RenderParagraph>(
            find.text(label, findRichText: true),
          );
          return paragraph.localToGlobal(
            paragraph.getOffsetForCaret(
                  TextPosition(offset: index),
                  Rect.zero,
                ) +
                const Offset(0, 7),
          );
        }

        expect(
          caret(middle, middle.length).dy,
          greaterThan(caret(middle, 0).dy),
        );
        final first = caret('前面只复制这里后面', 2);
        final last = caret('另一段中文结尾', 5);
        final start = reverse ? last : first;
        final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
        await mouse.addPointer(location: start);
        await tester.pumpAndSettle();
        await mouse.down(start);
        await mouse.moveTo(caret(middle, 32));
        await mouse.moveTo(reverse ? first : last);
        await mouse.up();
        await tester.pumpAndSettle();
        await tester.pumpWidget(feed(append: true));
        await tester.pumpAndSettle();
        expect(find.text('追加消息', findRichText: true), findsOneWidget);
        await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
        await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
        await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
        await tester.pump();
        for (var repeat = 0; repeat < 2; repeat++) {
          final point = tester.getCenter(find.byTooltip('复制选中'));
          await mouse.moveTo(point);
          await tester.pumpAndSettle();
          await mouse.down(point);
          await mouse.up();
          await tester.pump();
          await tester.pump(const Duration(seconds: 3));
        }
        expect(writes, List.filled(3, expected));
        await mouse.removePointer();
        await tester.pumpWidget(const SizedBox.shrink());
      }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
    }
  }

  test('全体成员及同一成员的不同别名只投递一次', () {
    final mentions = extractGroupMentions('@全体成员 @战马 @dev @all', group.members);
    expect(mentions.all, isTrue);
    expect(mentions.handles, ['all', 'dev']);
    expect(mentions.botIds, {'b1'});
  });

  testWidgets('发送透传提及与排队偏好，排队胶囊四秒消失，失败重编附件不跨群', (tester) async {
    tester.view.physicalSize = const Size(1440, 880);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    const other = {'id': 'g2', 'name': '另一群'};
    final sent = <Map<String, dynamic>>[];
    final api = mockApi((request) {
      if (request.url.path == '/botgroups') {
        return {
          'groups': [groupJson, other],
        };
      }
      if (request.url.path.endsWith('/timeline')) {
        return {
          'group': request.url.path.contains('/g1/') ? groupJson : other,
          'messages': [],
        };
      }
      if (request.url.path.endsWith('/messages')) {
        sent.add(jsonDecode(request.body));
        return {
          'routedBotIds': ['b1'],
          'userMessage': {
            'seq': sent.length,
            'id': 'msg',
            'groupId': 'g1',
            'senderType': 'user',
            'content': '@战马 处理',
            if (sent.length == 1)
              'meta': {
                'busyDeferredBotIds': ['b1'],
                'steerFallbackBotIds': ['b1'],
              },
          },
        };
      }
      return {};
    });
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: DesktopData(_testEndpoint, api: api),
          foreground: false,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    DesktopBotGroupComposer composer() => tester
        .widget<DesktopBotGroupComposer>(find.byType(DesktopBotGroupComposer));
    Future<void> send(bool queue) async {
      await composer().onSend(
        content: '@战马 处理',
        attachments: const [],
        preferQueue: queue,
        forceInterrupt: false,
      );
      await tester.pump();
      await tester.pump();
    }

    await send(true);
    expect(sent.single['mentions'], ['dev']);
    expect(sent.single['deliveryMode'], 'queue');
    expect(find.text('已为 @战马 排队'), findsNothing);
    expect(find.textContaining('未能中途接入'), findsOneWidget);
    expect(
      tester
          .widget<DesktopBotGroupDispatchCapsule>(
            find.byType(DesktopBotGroupDispatchCapsule),
          )
          .spinning,
      isFalse,
    );
    await tester.pump(const Duration(milliseconds: 3999));
    expect(find.byType(DesktopBotGroupDispatchCapsule), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 1));
    expect(find.byType(DesktopBotGroupDispatchCapsule), findsNothing);
    await send(false);
    expect(find.textContaining('正在唤醒 战马'), findsOneWidget);
    final feed = tester.widget<DesktopBotGroupFeed>(
      find.byType(DesktopBotGroupFeed),
    );
    feed.onEditPending(
      BotGroupPendingUserMessage(
        id: 'failed',
        content: '待重发',
        createdAt: DateTime.now(),
        attachments: const [
          PendingSessionAttachmentModel(
            name: 'demo.txt',
            path: 'demo.txt',
            size: 42,
          ),
        ],
      ),
    );
    await tester.pump();
    expect(composer().controller.text, '待重发');
    expect(find.textContaining('demo.txt'), findsWidgets);
    final sidebar = tester.widget<DesktopBotGroupSidebar>(
      find.byType(DesktopBotGroupSidebar),
    );
    sidebar.onSelect(sidebar.groups.firstWhere((item) => item.id == 'g2'));
    await tester.pumpAndSettle();
    expect(composer().controller.text, isEmpty);
    expect(find.textContaining('demo.txt'), findsNothing);
    expect(find.byType(DesktopBotGroupDispatchCapsule), findsNothing);
    composer().controller.text = '第二群草稿';
    sidebar.onSelect(sidebar.groups.firstWhere((item) => item.id == 'g1'));
    await tester.pumpAndSettle();
    expect(composer().controller.text, '待重发');
    sidebar.onSelect(sidebar.groups.firstWhere((item) => item.id == 'g2'));
    await tester.pumpAndSettle();
    expect(composer().controller.text, '第二群草稿');
  });

  testWidgets('自动跟随超过 300 条后可补回首条，翻页在途新增不改变锚点', (tester) async {
    tester.view.physicalSize = const Size(1440, 780);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    final events = StreamController<DesktopRealtimeEvent>.broadcast();
    addTearDown(events.close);
    final page = Completer<void>();
    final cursors = <String>[];
    Map<String, dynamic> message(int seq) => {
      'seq': seq,
      'groupId': 'g1',
      'id': 'm$seq',
      'senderType': 'bot',
      'senderBotId': 'b1',
      'kind': 'chat',
      'content': '实时消息 $seq',
    };
    void append(int seq) => events.add(
      BotGroupStreamMessageEvent(
        timestamp: 'now',
        groupId: 'g1',
        message: BotGroupMessageModel.fromJson(message(seq)),
      ),
    );
    final client = MockClient((request) async {
      final before = request.url.queryParameters['beforeSeq'];
      if (before != null) {
        cursors.add(before);
        await page.future;
      }
      return http.Response(
        jsonEncode(
          request.url.path.endsWith('/timeline')
              ? {
                  'group': groupJson,
                  'latestSeq': 1,
                  'messages': [message(1)],
                  'hasMore': false,
                }
              : {
                  'groups': [groupJson],
                },
        ),
        200,
        headers: {'content-type': 'application/json'},
      );
    });
    addTearDown(client.close);
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: DesktopData(
            _testEndpoint,
            api: GatewayApi(environment: _TestEnvironment(client)),
          ),
          realtimeEvents: events.stream,
          foreground: false,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    DesktopBotGroupFeed feed() =>
        tester.widget<DesktopBotGroupFeed>(find.byType(DesktopBotGroupFeed));
    await tester.pumpAndSettle();
    for (var seq = 2; seq <= 301; seq++) {
      append(seq);
    }
    await tester.pumpAndSettle();
    expect(feed().messages.length, 300);
    expect(feed().messages.first.seq, 2);
    expect(feed().hasMoreOlder, isTrue);
    feed().scrollController.jumpTo(0);
    await tester.pump();
    final anchor = find.byKey(const ValueKey('msg-2'));
    final top = tester.getTopLeft(anchor).dy;
    await tester.tap(find.text('加载更早消息'));
    await tester.pump();
    append(302);
    await tester.pump();
    page.complete();
    await tester.pumpAndSettle();
    expect(cursors, ['2']);
    expect(tester.getTopLeft(anchor).dy, closeTo(top, 1));
    expect(feed().hasMoreOlder, isFalse);
    expect(
      feed().messages.map((item) => item.seq),
      List.generate(302, (index) => index + 1),
    );
    await tester.tap(find.text('回到底部'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('msg-302')), findsOneWidget);
  });

  for (final gap in [48, 49, 60, 149]) {
    testWidgets('同群断线新增 $gap 条，翻页在途补齐后才推进续传游标', (tester) async {
      tester.view.physicalSize = const Size(1440, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final events = StreamController<DesktopRealtimeEvent>.broadcast();
      addTearDown(events.close);
      final history = Completer<void>();
      final bridge = Completer<void>();
      final cursors = <int>[];
      final deltas = <int>[];
      var latest = 385;
      final api = mockApi((request) async {
        if (request.url.path == '/botgroups') {
          return {
            'groups': [groupJson],
          };
        }
        if (!request.url.path.endsWith('/timeline')) return {};
        final query = request.url.queryParameters;
        final before = int.tryParse(query['beforeSeq'] ?? '');
        final after = int.tryParse(query['afterSeq'] ?? '');
        final limit = int.parse(query['limit']!);
        final tail = latest;
        final end = after == null ? (before ?? tail + 1) - 1 : after + limit;
        final start = (end - limit + 1).clamp(1, end);
        if (before != null) {
          cursors.add(before);
          await history.future;
        }
        if (after != null) {
          deltas.add(after);
          await bridge.future;
        }
        return {
          'group': groupJson,
          'latestSeq': tail,
          'hasMore': after == null ? start > 1 : end < tail,
          'messages': [
            for (var seq = start; seq <= end; seq++)
              {
                'id': 'm$seq',
                'groupId': 'g1',
                'seq': seq,
                'content': '消息 $seq',
              },
          ],
        };
      });
      final data = DesktopData(_testEndpoint, api: api);
      await tester.pumpWidget(
        wrap(
          DesktopBotGroupsView(
            data: data,
            realtimeEvents: events.stream,
            foreground: false,
            onInspect: (_) {},
            onSelect: (_) {},
          ),
        ),
      );
      DesktopBotGroupFeed feed() =>
          tester.widget(find.byType(DesktopBotGroupFeed));
      await tester.pumpAndSettle();
      feed().scrollController.jumpTo(0);
      await tester.pumpAndSettle();
      final anchor = find.byKey(const ValueKey('msg-338'));
      final top = tester.getTopLeft(anchor).dy;
      feed().onLoadOlder();
      await tester.pump();
      latest += gap;
      final resync = BotGroupStreamResyncEvent(
        timestamp: 'now',
        groupId: 'g1',
        reason: 'seq_gap:$latest',
      );
      events
        ..add(resync)
        ..add(resync);
      await tester.pump();
      if (gap > 48) {
        expect(deltas, [385]);
        expect(data.botGroupFeedCache.get('g1')!.latestSeq, 385);
        expect(feed().messages.last.seq, 385);
        final replay = BotGroupStreamMessageEvent(
          timestamp: 'now',
          groupId: 'g1',
          message: BotGroupMessageModel.fromJson({
            'id': 'm386',
            'groupId': 'g1',
            'seq': 386,
            'content': '消息 386',
          }),
        );
        events
          ..add(replay)
          ..add(replay);
        // 首拍冲洗广播流微任务并触发 setState，次拍绘制新帧后再读取 Feed。
        await tester.pump();
        await tester.pump();
        expect(feed().messages.last.seq, 386);
      }
      bridge.complete();
      await tester.pump();
      history.complete();
      await tester.pumpAndSettle();
      expect(data.botGroupFeedCache.get('g1')!.latestSeq, latest);
      expect(deltas, [for (var seq = 385; seq < latest - 48; seq += 48) seq]);
      expect(tester.getTopLeft(anchor).dy, closeTo(top, 1));
      for (var index = 0; index < 8 && feed().hasMoreOlder; index++) {
        feed().onLoadOlder();
        await tester.pumpAndSettle();
      }
      expect(cursors, [338, 290, 242, 194, 146, 98, 50, 2]);
      expect(feed().hasMoreOlder, isFalse);
      expect(
        feed().messages.map((item) => item.seq),
        List.generate(latest, (index) => index + 1),
      );
    });
  }

  for (final gap in [101, 149]) {
    testWidgets('补拉第二页一次 503，SSE 仅重放 100 条后静默追齐 $gap 条', (tester) async {
      tester.view.physicalSize = const Size(1440, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final events = StreamController<DesktopRealtimeEvent>.broadcast();
      addTearDown(events.close);
      final deltas = <int>[];
      var latest = 385;
      var tails = 0;
      Map<String, dynamic> row(int seq) => {
        'id': 'm$seq',
        'groupId': 'g1',
        'seq': seq,
        'content': '消息 $seq',
      };
      final client = MockClient((request) async {
        final query = request.url.queryParameters;
        final after = int.tryParse(query['afterSeq'] ?? '');
        Map<String, dynamic> body = {};
        if (request.url.path == '/botgroups') {
          body = {
            'groups': [groupJson],
          };
        } else if (request.url.path.endsWith('/timeline')) {
          if (after == null) {
            tails++;
          } else {
            deltas.add(after);
            if (deltas.length == 2) return http.Response('{}', 503);
          }
          final limit = int.parse(query['limit']!);
          final end = after == null ? latest : after + limit;
          body = {
            'group': groupJson,
            'latestSeq': latest,
            'hasMore': true,
            'messages': [
              for (var seq = end - limit + 1; seq <= end; seq++) row(seq),
            ],
          };
        }
        return http.Response(
          jsonEncode(body),
          200,
          headers: {'content-type': 'application/json'},
        );
      });
      addTearDown(client.close);
      final data = DesktopData(
        _testEndpoint,
        api: GatewayApi(environment: _TestEnvironment(client)),
      );
      await tester.pumpWidget(
        wrap(
          DesktopBotGroupsView(
            data: data,
            realtimeEvents: events.stream,
            foreground: true,
            onInspect: (_) {},
            onSelect: (_) {},
          ),
        ),
      );
      DesktopBotGroupFeed feed() =>
          tester.widget(find.byType(DesktopBotGroupFeed));
      await tester.pumpAndSettle();
      latest += gap;
      events.add(
        const BotGroupStreamResyncEvent(
          timestamp: 'now',
          groupId: 'g1',
          reason: 'disconnected',
        ),
      );
      await tester.pump();
      expect(deltas, [385, 433]);
      expect(data.botGroupFeedCache.get('g1')!.latestSeq, 385);
      for (var seq = 386; seq <= 485; seq++) {
        events.add(
          BotGroupStreamMessageEvent(
            timestamp: 'now',
            groupId: 'g1',
            message: BotGroupMessageModel.fromJson(row(seq)),
          ),
        );
      }
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 1999));
      expect(feed().messages.last.seq, 485);
      expect(tails, 2);
      await tester.pump(const Duration(milliseconds: 1));
      await tester.pump();
      expect(tails, 3);
      expect(deltas, [385, 433, if (gap == 149) 485]);
      expect(data.botGroupFeedCache.get('g1')!.latestSeq, latest);
      expect(feed().messages.map((item) => item.seq), [
        for (var seq = 338; seq <= latest; seq++) seq,
      ]);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }

  testWidgets('断档页跳号时不推进游标，退避重试的迟到响应不污染新群', (tester) async {
    tester.view.physicalSize = const Size(1440, 780);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    const other = {'id': 'g2', 'name': '另一群'};
    final events = StreamController<DesktopRealtimeEvent>.broadcast();
    addTearDown(events.close);
    final retry = Completer<void>();
    var latest = 1;
    final deltas = <String>[];
    final api = mockApi((request) async {
      if (request.url.path == '/botgroups') {
        return {
          'groups': [groupJson, other],
        };
      }
      if (!request.url.path.endsWith('/timeline')) return {};
      final first = request.url.path.contains('/g1/');
      final after = request.url.queryParameters['afterSeq'];
      var seq = first ? latest : 1;
      if (after != null) {
        deltas.add(after);
        if (deltas.length == 7) {
          await retry.future;
          seq = 2;
        }
      }
      return {
        'group': first ? groupJson : other,
        'latestSeq': first ? latest : 1,
        'messages': [
          {'groupId': first ? 'g1' : 'g2', 'seq': seq, 'content': '消息 $seq'},
        ],
      };
    });
    final data = DesktopData(_testEndpoint, api: api);
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: data,
          realtimeEvents: events.stream,
          foreground: true,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    latest = 3;
    const resync = BotGroupStreamResyncEvent(
      timestamp: 'now',
      groupId: 'g1',
      reason: 'disconnected',
    );
    events.add(resync);
    await tester.pump();
    expect(deltas, ['1']);
    for (final seconds in [2, 4, 8, 16, 32, 32]) {
      final count = deltas.length;
      await tester.pump(Duration(milliseconds: seconds * 1000 - 1));
      expect(deltas.length, count);
      await tester.pump(const Duration(milliseconds: 1));
      expect(deltas, List.filled(count + 1, '1'));
      expect(data.botGroupFeedCache.get('g1')!.latestSeq, 1);
    }
    final sidebar = tester.widget<DesktopBotGroupSidebar>(
      find.byType(DesktopBotGroupSidebar),
    );
    sidebar.onSelect(sidebar.groups.firstWhere((item) => item.id == 'g2'));
    await tester.pumpAndSettle();
    retry.complete();
    await tester.pumpAndSettle();
    final feed = tester.widget<DesktopBotGroupFeed>(
      find.byType(DesktopBotGroupFeed),
    );
    expect(feed.messages.single.groupId, 'g2');
    expect(data.botGroupFeedCache.get('g1')!.latestSeq, 1);
  });

  for (final count in [300, 301, 385]) {
    testWidgets('$count 条变高消息翻到首条，上翻锚点稳定，实时追加和切群返回不缺尾部', (tester) async {
      tester.view.physicalSize = const Size(1440, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      const other = {'id': 'g2', 'name': '第二群'};
      final events = StreamController<DesktopRealtimeEvent>.broadcast();
      addTearDown(events.close);
      final cursors = <int>[];
      var latest = count;
      final api = mockApi((request) {
        if (request.url.path == '/botgroups') {
          return {
            'groups': [groupJson, other],
          };
        }
        if (!request.url.path.endsWith('/timeline')) return {};
        final first = request.url.path.contains('/g1/');
        final before = request.url.queryParameters['beforeSeq'];
        if (before != null) cursors.add(int.parse(before));
        final end = before == null ? latest : int.parse(before) - 1;
        final start = (end - 47).clamp(1, end);
        return {
          'group': first ? groupJson : other,
          'latestSeq': latest,
          'hasMore': start > 1,
          'liveActivities': [],
          'messages': [
            for (var seq = start; seq <= end; seq++)
              {
                'id': 'm$seq',
                'seq': seq,
                'groupId': first ? 'g1' : 'g2',
                'kind': 'chat',
                'senderType': 'bot',
                'senderBotId': 'b1',
                'content': '消息 $seq${'\n不同高度' * (seq % 7)}',
                if (seq == count)
                  'meta': {
                    'gitChanges': {
                      'files': ['lib/test.dart'],
                      'commitHash': 'abc1234',
                    },
                  },
              },
          ],
        };
      });
      await tester.pumpWidget(
        wrap(
          DesktopBotGroupsView(
            data: DesktopData(_testEndpoint, api: api),
            realtimeEvents: events.stream,
            foreground: false,
            onInspect: (_) {},
            onSelect: (_) {},
          ),
        ),
      );
      Future<void> frames() async {
        for (var frame = 0; frame < 20; frame++) {
          await tester.pump(const Duration(milliseconds: 16));
        }
      }

      DesktopBotGroupFeed feed() =>
          tester.widget<DesktopBotGroupFeed>(find.byType(DesktopBotGroupFeed));
      await frames();
      expect(
        feed().scrollController.position.extentAfter,
        lessThanOrEqualTo(1),
      );
      expect(find.textContaining('Git ·'), findsOneWidget);
      double top(int seq) =>
          tester.getTopLeft(find.byKey(ValueKey('msg-$seq'))).dy;
      for (var page = 0; page < 10 && feed().hasMoreOlder; page++) {
        feed().scrollController.jumpTo(0);
        await tester.pump();
        final anchor = feed().messages.first.seq;
        final offset = top(anchor);
        await tester.tap(find.text('加载更早消息'));
        await frames();
        expect(
          top(anchor),
          closeTo(offset, 1),
          reason: '第 ${page + 1} 页锚点 $anchor',
        );
        expect(feed().messages.first.seq, lessThan(anchor));
        expect(feed().messages.last.seq, latest);
      }
      expect(cursors, [for (var seq = count - 47; seq > 1; seq -= 48) seq]);
      expect(feed().hasMoreOlder, isFalse);
      feed().scrollController.jumpTo(0);
      await frames();
      final firstTop = top(1);
      latest++;
      final incoming = BotGroupStreamMessageEvent(
        timestamp: 'now',
        groupId: 'g1',
        message: BotGroupMessageModel.fromJson({
          'seq': latest,
          'groupId': 'g1',
          'id': 'm$latest',
          'senderType': 'bot',
          'senderBotId': 'b1',
          'kind': 'chat',
          'content': '实时新增',
        }),
      );
      events
        ..add(incoming)
        ..add(incoming);
      await frames();
      expect(top(1), closeTo(firstTop, 1));
      await tester.tap(find.text('回到底部'));
      await frames();
      expect(
        feed().scrollController.position.extentAfter,
        lessThanOrEqualTo(1),
      );
      expect(find.byKey(ValueKey('msg-$latest')), findsOneWidget);
      expect(
        feed().messages.map((message) => message.seq),
        List.generate(latest, (index) => index + 1),
      );
      for (final target in ['g2', 'g1']) {
        if (target == 'g1' && count == 385) latest += 60;
        final sidebar = tester.widget<DesktopBotGroupSidebar>(
          find.byType(DesktopBotGroupSidebar),
        );
        sidebar.onSelect(
          sidebar.groups.firstWhere((item) => item.id == target),
        );
        await frames();
        expect(
          feed().messages.every((message) => message.groupId == target),
          isTrue,
        );
        expect(feed().hasMoreOlder, isTrue);
        expect(feed().messages.last.seq, latest);
        expect(feed().messages.length, latest - feed().messages.first.seq + 1);
        expect(
          feed().scrollController.position.extentAfter,
          lessThanOrEqualTo(1),
        );
      }
    });
  }

  testWidgets('待回答优先于协作中，审批详情尚未抵达时保留过渡条', (tester) async {
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupSidebar(
          groups: [
            BotGroupModel.fromJson({
              'id': 'g2',
              'name': '运行群',
              'stats': {'activeWorkerCount': 3},
            }),
            BotGroupModel.fromJson({
              ...groupJson,
              'stats': {'activeWorkerCount': 2, 'pendingInputCount': 2},
            }),
          ],
          selectedGroupId: 'g2',
          endpoint: _testEndpoint,
          collapsed: false,
          loading: false,
          onToggleCollapsed: () {},
          onSelect: (_) {},
          onCreateGroup: () {},
        ),
      ),
    );
    expect(find.text('待回答'), findsOneWidget);
    expect(find.text('2 项提问待你回答'), findsOneWidget);
    expect(
      tester.getTopLeft(find.text('测试团队')).dy,
      lessThan(tester.getTopLeft(find.text('运行群')).dy),
    );
    await tester.pumpWidget(
      wrap(
        DesktopChatApprovalBar(
          liveActivities: const [
            BotGroupLiveActivityModel(
              botId: 'b1',
              botName: '战马',
              status: 'waiting_approval',
              label: '审批',
            ),
          ],
          endpoint: _testEndpoint,
          onResolve: (_, _) async {},
        ),
      ),
    );
    expect(find.text('正在同步审批详情…'), findsOneWidget);
  });

  testWidgets('群记忆带来源及助手作用域，冲突不重复写入', (tester) async {
    final requests = <http.Request>[];
    final api = mockApi((request) {
      requests.add(request);
      return {'conflictId': 'conflict'};
    });
    await tester.pumpWidget(
      wrap(
        Builder(
          builder: (context) => TextButton(
            onPressed: () => DesktopChatRememberDialog.show(
              context,
              data: DesktopData(_testEndpoint, api: api),
              initialContent: '发布要求',
              groupId: 'g1',
              messageId: 'm1',
              botId: 'b1',
              defaultScope: 'group',
            ),
            child: const Text('记住'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('记住'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('助手全局'));
    await tester.pump();
    await tester.tap(find.text('保存记忆'));
    await tester.pumpAndSettle();
    final request = requests.single;
    expect(request.url.path, '/memory/v2/chat/remember');
    expect(request.method, 'POST');
    final body = jsonDecode(request.body);
    expect(
      [
        body['channel'],
        body['groupId'],
        body['messageId'],
        body['botId'],
        body['scope'],
        body['rawText'],
      ],
      ['botgroup', 'g1', 'm1', 'b1', 'bot_global', '发布要求'],
    );
    await tester.pump(const Duration(seconds: 4));
  });

  testWidgets('未绑仓库可看交付物', (tester) async {
    final api = mockApi((request) => {});
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupFilesSheet(
          api: api,
          endpoint: _testEndpoint,
          group: group,
          onClose: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('交付目录'), findsOneWidget);
    expect(find.text('工作区'), findsNothing);
  });

  testWidgets('审计可读历史 Prompt、召回、Trace 和缓存趋势', (tester) async {
    final api = mockApi(
      (request) => switch (request.url.path) {
        '/botgroups/g1/sessions' => {
          'sessions': [
            {'sessionId': 's1', 'botId': 'b1', 'botName': '战马'},
          ],
        },
        '/botgroups/g1/sessions/s1/events' => {
          'auditSummary': {
            'cacheHitRate': 82,
            'turnCacheTrend': [
              {'turn': 1, 'hitRate': 82},
            ],
          },
          'events': [
            {
              'seq': 1,
              'message': {
                'payload': {
                  'items': [
                    {
                      'kind': 'user',
                      'text': '任务\n<memory_context>记忆</memory_context>',
                    },
                    {'kind': 'command', 'command': 'flutter analyze'},
                    {'kind': 'command', 'command': 'flutter test'},
                  ],
                },
              },
            },
          ],
        },
        _ => {},
      },
    );
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupSessionsSheet(
          api: api,
          endpoint: _testEndpoint,
          group: group,
          liveActivities: const [],
          onClose: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('群会话审计'), findsOneWidget);
    expect(find.text('缓存命中 82.0%'), findsOneWidget);
    expect(find.text('R1 82%'), findsOneWidget);
    expect(find.text('记忆召回注入内容'), findsOneWidget);
    expect(
      tester
          .widget<DesktopTraceBlock>(find.byType(DesktopTraceBlock))
          .steps
          .map((step) => step.title),
      ['flutter analyze', 'flutter test'],
    );
    await tester.tap(find.text('Prompt/记忆'));
    await tester.pumpAndSettle();
    expect(find.text('Prompt #1'), findsOneWidget);
    expect(find.byType(DesktopTraceBlock), findsNothing);
    await tester.tap(find.text('收起全文'));
    await tester.pumpAndSettle();
    expect(find.text('展开完整 Prompt'), findsOneWidget);
  });

  testWidgets('窄屏排队会话不请求占位 ID，启动后自动切入真实流水并可返回', (tester) async {
    tester.view.physicalSize = const Size(540, 720);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    var pending = true;
    final paths = <String>[];
    final api = mockApi((request) {
      paths.add(request.url.path);
      if (request.url.path.endsWith('/sessions')) {
        return {
          'sessions': [
            {
              'sessionId': pending ? 'queued:b1' : 'real',
              'botId': 'b1',
              'botName': '战马',
              'status': pending ? 'queued' : 'completed',
            },
          ],
        };
      }
      return {
        'events': [
          {
            'message': {
              'type': 'session-user-input',
              'payload': {'prompt': '任务'},
            },
          },
        ],
      };
    });
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupSessionsSheet(
          api: api,
          endpoint: _testEndpoint,
          group: group,
          liveActivities: const [],
          onClose: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('排队中'));
    await tester.pumpAndSettle();
    expect(find.textContaining('任务正在排队'), findsOneWidget);
    expect(paths, ['/botgroups/g1/sessions']);
    pending = false;
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    expect(paths.last, '/botgroups/g1/sessions/real/events');
    expect(find.text('Prompt #1'), findsOneWidget);
    await tester.tap(find.byTooltip('返回'));
    await tester.pumpAndSettle();
    expect(find.text('已完成'), findsOneWidget);
  });

  testWidgets('顶栏过程默认收起，设置遮罩和 Esc 均拦截未保存修改', (tester) async {
    tester.view.physicalSize = const Size(1180, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    final api = mockApi(
      (request) => {
        'groups': [groupJson],
        'group': groupJson,
        'messages': [],
      },
    );
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: DesktopData(_testEndpoint, api: api),
          foreground: true,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('更多操作'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('展开过程消息'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('更多操作'));
    await tester.pumpAndSettle();
    expect(find.text('收起过程消息'), findsOneWidget);
    await tester.tap(find.text('群设置'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, '群名称'), '未保存的群名');
    await tester.tapAt(const Offset(20, 200));
    await tester.pumpAndSettle();
    await tester.tap(find.text('继续编辑'));
    await tester.pumpAndSettle();
    expect(find.text('未保存的群名'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    await tester.tap(find.text('放弃修改'));
    await tester.pumpAndSettle();
    expect(find.byType(DesktopBotGroupSettingsDrawer), findsNothing);
  });

  testWidgets('群 Git 单文件差异沿用工作树、暂存状态与快照游标', (tester) async {
    final queries = <Map<String, String>>[];
    final api = mockApi((request) {
      if (request.url.path == '/botgroups/g1/git/status') {
        return {
          'state': 'repository',
          'entries': [
            {'path': 'app.dart', 'indexStatus': 'M'},
          ],
        };
      }
      if (request.url.path == '/botgroups/g1/git/history') {
        return {'state': 'repository', 'entries': []};
      }
      if (request.url.path == '/botgroups/g1/git/diff') {
        queries.add(request.url.queryParameters);
        return {
          'diff': '+ updated',
          'snapshotId': 'snapshot',
          if (queries.length == 1) 'nextCursor': 200,
        };
      }
      return {};
    });
    await tester.pumpWidget(
      wrap(
        DesktopWorkspaceGitSheet(
          api: api,
          endpoint: _testEndpoint,
          groupId: 'g1',
          workspacePath: '/repo',
          onClose: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('app.dart'));
    await tester.pumpAndSettle();
    expect(find.text('+ updated'), findsOneWidget);
    await tester.tap(find.byTooltip('下一页'));
    await tester.pumpAndSettle();
    expect(queries.last, {
      'path': 'app.dart',
      'group': 'staged',
      'cursor': '200',
      'limit': '300',
      'snapshotId': 'snapshot',
    });
  });

  testWidgets('群定时任务创建、编辑、运行、暂停、恢复、删除携带正确群和版本', (tester) async {
    final mutations = <http.Request>[];
    var paused = false;
    final api = mockApi((request) {
      if (request.url.path == '/notification-channels') {
        return {
          'channels': [
            {
              'id': 'notify',
              'name': '通知群',
              'enabled': true,
              'recipientConfigured': true,
            },
          ],
        };
      }
      if (request.method == 'GET') {
        return {
          'items': [
            if (mutations.isNotEmpty)
              {
                'id': 'task',
                'version': 7,
                'name': '日报',
                'prompt': '汇报进展',
                'status': paused ? 'paused' : 'active',
                'executionMode': 'botgroup',
                'targetGroupId': 'g1',
                'trigger': {'type': 'cron', 'expression': '0 9 * * *'},
              },
          ],
        };
      }
      mutations.add(request);
      paused = request.url.path.endsWith('/pause');
      return {};
    });
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupSchedulesSheet(
          api: api,
          endpoint: _testEndpoint,
          group: group,
          onClose: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    Future<void> tap(String text) async {
      final target = find.text(text).evaluate().isEmpty
          ? find.byTooltip(text)
          : find.text(text).last;
      await tester.ensureVisible(target);
      await tester.tap(target);
      await tester.pumpAndSettle();
    }

    expect(find.text('新建定时任务'), findsOneWidget);
    await tap('新建定时任务');
    await tester.enterText(find.byType(TextFormField).at(0), '日报');
    await tap('固定间隔');
    await tester.enterText(find.byType(TextFormField).at(2), '汇报进展');
    await tap('@dev');
    await tap('通知群');
    await tester.enterText(find.byType(TextFormField).at(1), '4');
    await tap('创建并生效');
    expect(mutations, isEmpty);
    await tester.enterText(find.byType(TextFormField).at(1), '30');
    await tap('创建并生效');
    final input = jsonDecode(mutations.single.body)['input'];
    expect(input['trigger']['intervalSeconds'], 1800);
    expect(input['notificationChannelIds'], ['notify']);
    expect(input['targetGroupId'], 'g1');
    expect(input['targetMentions'], ['b1']);
    for (final label in ['编辑', '保存修改', '立即执行一次', '暂停', '恢复', '删除', '确认删除']) {
      await tap(label);
    }
    expect(
      mutations.map((request) => '${request.method} ${request.url.path}'),
      [
        'POST /schedules',
        'PUT /schedules/task',
        'POST /schedules/task/run-once',
        'POST /schedules/task/pause',
        'POST /schedules/task/resume',
        'DELETE /schedules/task',
      ],
    );
    for (final request in mutations.skip(1)) {
      expect(jsonDecode(request.body)['expectedVersion'], 7);
    }
  });

  testWidgets('AI 建群只生成草稿，编辑成员后拦截关闭，显式保存才提交', (tester) async {
    tester.view.physicalSize = const Size(1200, 1050);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    final mutations = <http.Request>[];
    final api = mockApi((request) {
      if (request.method == 'POST') mutations.add(request);
      if (request.url.path == '/botgroups/ai-draft') {
        return {
          'draft': {
            'name': '测试团队',
            'members': [
              {
                'mode': 'create',
                'role': 'lead',
                'handle': 'newbot',
                'focus': '统筹',
                'newBotDraft': {'name': '组长'},
              },
              {
                'mode': 'reuse',
                'existingBotId': 'b1',
                'role': 'dev',
                'handle': 'dev',
              },
            ],
          },
        };
      }
      return {'group': groupJson};
    });
    BotGroupModel? saved;
    var closed = false;
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupSettingsDrawer(
          api: api,
          endpoint: _testEndpoint,
          onClose: () => closed = true,
          onSaved: (value) => saved = value,
          onResetContext: () {},
          onDeleted: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('AI 建群'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.byType(TextField),
      ),
      '研发团队',
    );
    await tester.tap(find.text('生成草稿'));
    await tester.pumpAndSettle();
    expect(mutations.single.url.path, '/botgroups/ai-draft');
    await tester.tap(find.textContaining('待创建'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextFormField, '提及名'), 'leader');
    await tester.enterText(
      find.widgetWithText(TextFormField, '职责与关注点'),
      '交付验收',
    );
    tester.widget<DesktopFormDrawer>(find.byType(DesktopFormDrawer)).onClose!();
    await tester.pumpAndSettle();
    expect(closed, isFalse);
    expect(find.text('放弃修改'), findsOneWidget);
    await tester.tap(find.text('继续编辑'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(saved?.id, 'g1');
    expect(mutations.last.url.path, '/botgroups/ai-commit');
    final members = jsonDecode(mutations.last.body)['members'];
    expect(members[0]['handle'], 'leader');
    expect(members[0]['focus'], '交付验收');
    expect(members[0]['bot']['name'], '组长');
    expect(members[1]['botId'], 'b1');
  });

  testWidgets('团队蓝图先预检，确认后脱敏保存且不带知识文件', (tester) async {
    final requests = <Map<String, dynamic>>[];
    final api = mockApi((request) {
      if (request.url.path == '/templates/blueprints/from-group') {
        requests.add(jsonDecode(request.body));
        return requests.length == 1
            ? {'dryRun': true}
            : {
                'blueprint': {'id': 'bp'},
              };
      }
      return {};
    });
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupSettingsDrawer(
          api: api,
          endpoint: _testEndpoint,
          initialGroup: group,
          onClose: () {},
          onSaved: (_) {},
          onResetContext: () {},
          onDeleted: () {},
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('存为专家团队蓝图'));
    await tester.pumpAndSettle();
    expect(requests.single['dryRun'], isTrue);
    await tester.tap(find.text('确认保存'));
    await tester.pumpAndSettle();
    expect(requests.last, {
      'groupId': 'g1',
      'dryRun': false,
      'autoRedact': true,
      'includeKnowledge': false,
      'acknowledgeWarnings': true,
    });
    expect(find.text('已保存专家团队蓝图'), findsOneWidget);
  });

  testWidgets('DesktopBotGroupsView 渲染群侧栏、顶栏成员条与消息流并支持打开交互流', (tester) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final client = MockClient((request) async {
      if (request.url.path == '/botgroups') {
        return http.Response(
          jsonEncode({
            'groups': [
              {
                'id': 'g1',
                'name': 'Desktop版Rcodex',
                'workspacePath': '/repo/rcodex',
                'worktreeMode': 'isolated',
                'members': [
                  {
                    'botId': 'b1',
                    'role': 'lead',
                    'handle': 'lead',
                    'name': '水牛',
                  },
                  {'botId': 'b2', 'role': 'dev', 'handle': 'dev', 'name': '战马'},
                ],
                'stats': {
                  'latestSeq': 2,
                  'activeWorkerCount': 1,
                  'activeWorkerSummary': '战马编码中',
                },
              },
            ],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path == '/botgroups/g1/timeline') {
        return http.Response(
          jsonEncode({
            'group': {
              'id': 'g1',
              'name': 'Desktop版Rcodex',
              'workspacePath': '/repo/rcodex',
              'worktreeMode': 'isolated',
              'members': [
                {'botId': 'b1', 'role': 'lead', 'handle': 'lead', 'name': '水牛'},
                {'botId': 'b2', 'role': 'dev', 'handle': 'dev', 'name': '战马'},
              ],
            },
            'latestSeq': 2,
            'hasMore': false,
            'messages': [
              {
                'seq': 1,
                'id': 'm1',
                'groupId': 'g1',
                'senderType': 'user',
                'senderName': '主人',
                'kind': 'chat',
                'mentions': ['b2'],
                'content': '@战马 开始重构',
              },
              {
                'seq': 2,
                'id': 'm2',
                'groupId': 'g1',
                'senderType': 'bot',
                'senderBotId': 'b2',
                'senderName': '战马',
                'senderRole': 'dev',
                'senderModel': 'gpt-5.4',
                'kind': 'chat',
                'content': '已就绪',
              },
            ],
            'liveActivities': [
              {
                'botId': 'b2',
                'botName': '战马',
                'status': 'running',
                'label': '编译测试中',
              },
            ],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });
    addTearDown(client.close);

    final data = DesktopData(
      _testEndpoint,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );

    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: data,
          foreground: true,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.text('Desktop版Rcodex'), findsWidgets);
    expect(find.text('worktree/g1'), findsOneWidget);
    expect(find.textContaining('编译测试中'), findsWidgets);

    final header = find.byType(DesktopBotGroupHeader);
    final trigger = find.descendant(
      of: header,
      matching: find.byTooltip('查看最近协作交互流'),
    );
    final collapse = find.byTooltip('收起交互流看板');
    final panel = find.byType(BotGroupInteractionFlowPanel);
    final dot = find.descendant(
      of: trigger,
      matching: find.byType(GroupPulseDot),
    );
    expect(
      find.descendant(of: header, matching: find.text('对话')),
      findsNothing,
    );
    expect(find.text('交互流 · 1'), findsOneWidget);
    expect(tester.widget<GroupPulseDot>(dot).tone, DesktopTone.info);

    Future<void> expand() async {
      await tester.tap(trigger);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(panel, findsOneWidget);
      expect(collapse, findsOneWidget);
      expect(find.text('交互流 · 1'), findsNothing);
      expect(
        find.descendant(of: collapse, matching: find.text('交互流')),
        findsOneWidget,
      );
    }

    await expand();
    expect(find.text('悬浮预览 · 点击锁卡 · 双击直达消息'), findsOneWidget);
    await tester.tap(collapse);
    await tester.pump();
    expect(panel, findsNothing);
    expect(find.text('交互流 · 1'), findsOneWidget);

    await tester.tap(
      find.descendant(
        of: find.byType(DesktopBotGroupComposer),
        matching: find.byType(TextField),
      ),
    );
    await tester.pump();
    await expand();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pump();
    expect(panel, findsNothing);

    await expand();
    await tester.tap(find.text('收起 (Esc)'));
    await tester.pump();
    expect(panel, findsNothing);
  });

  testWidgets('空交互流看板也能用 Esc 收起', (tester) async {
    var closed = false;
    await tester.pumpWidget(
      wrap(
        BotGroupInteractionFlowPanel(
          messages: const [],
          members: const [],
          liveActivities: const [],
          endpoint: _testEndpoint,
          onClose: () => closed = true,
          onJumpToSeq: (_) {},
          onOpenLiveBot: (_) {},
        ),
      ),
    );
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    expect(closed, isTrue);
  });

  testWidgets('群提问支持多题、失败重试、跳过与取消，实时和归档清单分别展示', (tester) async {
    tester.view.physicalSize = const Size(1440, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    const group = {'id': 'g1', 'name': '测试群'};
    const questions = [
      {
        'id': 'single',
        'question': '选择范围',
        'options': [
          {'id': 'one', 'label': '单机'},
          {'id': 'all', 'label': '全部节点'},
        ],
      },
      {
        'id': 'many',
        'question': '选择系统',
        'multiSelect': true,
        'isOther': true,
        'options': [
          {'label': '安卓'},
          {'label': '苹果'},
        ],
      },
      {'id': 'text', 'question': '备注内容'},
      {'id': 'skip', 'question': '可选补充'},
    ];
    final submissions = <Map<String, dynamic>>[];
    final client = MockClient((request) async {
      http.Response response(Object json, [int status = 200]) => http.Response(
        jsonEncode(json),
        status,
        headers: {'content-type': 'application/json'},
      );
      if (request.url.path == '/botgroups') {
        return response({
          'groups': [group],
        });
      }
      if (request.url.path == '/botgroups/g1/timeline') {
        return response({
          'group': group,
          'latestSeq': 1,
          'hasMore': false,
          'messages': [
            {
              'seq': 1,
              'id': 'archive',
              'groupId': 'g1',
              'senderType': 'bot',
              'senderName': '战马',
              'kind': 'chat',
              'content': '上一轮',
              'meta': {
                'plan': {
                  'interrupted': true,
                  'steps': [
                    {'step': '历史步骤', 'status': 'in_progress'},
                  ],
                },
              },
            },
          ],
          'liveActivities': [
            if (submissions.length < 3)
              {
                'botId': 'b1',
                'botName': '战马',
                'status': submissions.length < 2 ? 'waiting_input' : 'running',
                'plan': {
                  'steps': [
                    {'step': '当前步骤', 'status': 'in_progress'},
                  ],
                },
                'pendingInput': {
                  'id': submissions.length < 2 ? 'r1' : 'r2',
                  if (submissions.length < 2) 'status': 'pending',
                  'questions': questions,
                },
              },
          ],
        });
      }
      if (request.method == 'POST') {
        final id = submissions.length < 2 ? 'r1' : 'r2';
        expect(request.url.path, '/botgroups/g1/inputs/$id/resolve');
        submissions.add(
          jsonDecode(utf8.decode(request.bodyBytes)) as Map<String, dynamic>,
        );
        if (submissions.length == 1) return response({'message': '重试'}, 400);
        return response({
          'request': {
            'id': id,
            'status': id == 'r1' ? 'submitted' : 'cancelled',
          },
        });
      }
      return response({});
    });
    addTearDown(client.close);
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: DesktopData(
            _testEndpoint,
            api: GatewayApi(environment: _TestEnvironment(client)),
          ),
          foreground: true,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    Future<void> tap(Finder finder) async {
      await tester.ensureVisible(finder);
      await tester.pump();
      await tester.tap(finder);
      await tester.pump();
    }

    expect(find.byType(GroupPlanTray), findsOneWidget);
    expect(find.byType(DesktopPlanChecklist), findsOneWidget);
    expect(find.text('待你回答 · 战马'), findsOneWidget);
    expect(find.text('历史步骤'), findsNothing);
    await tap(find.text('任务清单 · 已中断'));
    expect(find.text('历史步骤'), findsOneWidget);
    await tap(find.text('待你回答 · 战马'));
    expect(find.byType(GroupPlanTray), findsNothing);
    expect(find.byType(DesktopPlanChecklist), findsOneWidget);
    expect(find.text('当前步骤'), findsOneWidget);
    expect(find.text('任务清单'), findsOneWidget);
    await tap(find.text('待你回答 · 战马'));
    await tap(find.text('单机'));
    await tap(find.text('全部节点'));
    await tap(find.text('安卓'));
    await tap(find.text('苹果'));
    await tester.enterText(find.widgetWithText(TextField, '其他回答'), ' 其他平台 ');
    await tester.enterText(
      find.widgetWithText(TextField, '输入你的回答…').first,
      ' 备注 ',
    );
    await tap(find.text('暂不回答').last);
    await tap(find.text('提交回答'));
    await tester.pump();
    expect(find.textContaining('提交失败'), findsOneWidget);
    await tap(find.text('提交回答'));
    await tester.pump();
    expect(submissions, hasLength(2));
    expect(submissions.last['answers'], {
      'single': ['全部节点'],
      'many': ['安卓', '苹果', '其他平台'],
      'text': ['备注'],
    });
    expect(submissions.last['skippedQuestionIds'], ['skip']);
    await tap(find.text('忽略提问'));
    await tester.pump();
    expect(submissions.last['cancel'], true);
    expect(submissions.last['answers'], isEmpty);
    expect(find.text('提交回答'), findsNothing);
    await tester.pump(const Duration(seconds: 3));
  });

  testWidgets('DesktopBotGroupsView 空态支持打开新建协作群抽屉', (tester) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final client = MockClient((request) async {
      if (request.url.path == '/botgroups') {
        return http.Response(
          jsonEncode({'groups': []}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });
    addTearDown(client.close);

    final data = DesktopData(
      _testEndpoint,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );

    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: data,
          foreground: false,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    await tester.tap(find.text('新建协作群').last);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.text('群名称'), findsOneWidget);
  });

  testWidgets('BotGroupAskUserCard 支持 1 键拍板发送与已拍板归档态', (tester) async {
    String? sentDecision;
    const msg = BotGroupMessageModel(
      seq: 2,
      id: 'm2',
      groupId: 'g1',
      senderType: 'bot',
      senderBotId: 'b1',
      senderName: '水牛',
      kind: 'chat',
      askUser: true,
      askUserQuestion: '请选择方案？',
      askUserOptions: ['方案A（推荐）', '方案B'],
      content: '请拍板',
    );

    await tester.pumpWidget(
      wrap(
        BotGroupAskUserCard(
          message: msg,
          archived: false,
          onSendDecision: (text) async {
            sentDecision = text;
            return true;
          },
          onPrefillInput: (_) {},
        ),
      ),
    );

    expect(find.text('待你拍板 · 水牛'), findsOneWidget);
    await tester.tap(find.text('方案A'));
    await tester.pumpAndSettle();
    expect(sentDecision, '选择方案 1：方案A（推荐）');

    await tester.pumpWidget(
      wrap(
        BotGroupAskUserCard(
          message: msg,
          archived: true,
          matchedReply: '选择方案 1：方案A（推荐）',
          onSendDecision: (_) async => true,
          onPrefillInput: (_) {},
        ),
      ),
    );
    expect(find.text('已拍板回复'), findsOneWidget);
    expect(find.text('已选'), findsOneWidget);
  });

  testWidgets('DesktopChatApprovalBar 渲染待审批命令并触发允许本次', (tester) async {
    String? resolvedDecision;
    const activity = BotGroupLiveActivityModel(
      botId: 'b2',
      botName: '战马',
      status: 'waiting_approval',
      label: '等待审批',
      pendingApproval: BotGroupPendingApprovalModel(
        id: 'ap1',
        sessionId: 's1',
        summary: 'rm -rf build/',
        reason: '清理构建缓存',
      ),
    );

    await tester.pumpWidget(
      wrap(
        DesktopChatApprovalBar(
          liveActivities: const [activity],
          endpoint: _testEndpoint,
          onResolve: (approval, decision) async {
            resolvedDecision = '${approval.id}:$decision';
          },
        ),
      ),
    );

    expect(find.text('待你审批'), findsOneWidget);
    // 高危 rm -rf 命令需 1.2s 长按防误触：短按不触发，达标后才授权。
    final holdFinder = find.text('长按允许高危操作');
    expect(holdFinder, findsOneWidget);
    final shortTap = await tester.startGesture(tester.getCenter(holdFinder));
    await tester.pump(const Duration(milliseconds: 200));
    await shortTap.up();
    await tester.pumpAndSettle();
    expect(resolvedDecision, isNull);

    final fullHold = await tester.startGesture(tester.getCenter(holdFinder));
    await tester.pump(const Duration(milliseconds: 120));
    await tester.pump(const Duration(milliseconds: 1260));
    await fullHold.up();
    await tester.pumpAndSettle();
    expect(resolvedDecision, 'ap1:approved');
  });

  testWidgets('BotGroupDelegationCards 渲染无外框 1:1 委派舞台与纯文字状态', (tester) async {
    const members = [
      BotGroupMemberModel(
        botId: 'b1',
        name: '水牛',
        handle: 'shuiniu',
        isLead: true,
        provider: 'anthropic',
        model: 'claude-sonnet-4',
      ),
      BotGroupMemberModel(
        botId: 'b2',
        name: '战马',
        handle: 'zhanma',
        canWriteFiles: true,
        provider: 'openai',
        model: 'gpt-5',
      ),
    ];
    const origin = BotGroupMessageModel(
      id: 'm1',
      groupId: 'g1',
      seq: 1,
      senderType: 'bot',
      senderBotId: 'b1',
      senderName: '水牛',
      kind: 'chat',
      content: '派发任务给 @zhanma 完成核心重构。',
      handoffs: [
        BotGroupHandoffItem(
          botId: 'b2',
          handle: 'zhanma',
          name: '战马',
          task: '完成核心重构',
        ),
      ],
      createdAt: '2026-12-11T08:30:00.000Z',
    );
    const live = [
      BotGroupLiveActivityModel(
        botId: 'b2',
        botName: '战马',
        status: 'running',
        label: '正在重构派发舞台',
      ),
    ];

    await tester.pumpWidget(
      wrap(
        const SizedBox(
          width: 720,
          child: BotGroupDelegationCards(
            message: origin,
            members: members,
            allMessages: [origin],
            liveActivities: live,
            endpoint: _testEndpoint,
            processExpanded: true,
            onJumpToSeq: _noopSeq,
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.text('执行中'), findsOneWidget);
    expect(find.textContaining('分派'), findsOneWidget);
    expect(find.byType(DesktopModelBrandIcon), findsOneWidget);
    expect(find.byType(DesktopBadge), findsNothing);
  });

  testWidgets('DesktopBotGroupsView 打开群聊默认定位到底部且手动上滑后不被强行拉回', (tester) async {
    tester.view.physicalSize = const Size(1440, 720);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final messages = [
      for (var i = 1; i <= 30; i++)
        {
          'seq': i,
          'id': 'm$i',
          'groupId': 'g1',
          'senderType': i.isOdd ? 'user' : 'bot',
          'senderBotId': i.isOdd ? null : 'b1',
          'senderName': i.isOdd ? '主人' : '水牛',
          'kind': 'chat',
          'content': '第 $i 条消息内容 ${List.filled(6, '详情').join()}',
        },
    ];

    final client = MockClient((request) async {
      if (request.url.path == '/botgroups') {
        return http.Response(
          jsonEncode({
            'groups': [
              {
                'id': 'g1',
                'name': '测试群',
                'workspacePath': '/repo/rcodex',
                'worktreeMode': 'isolated',
                'members': [
                  {
                    'botId': 'b1',
                    'role': 'lead',
                    'handle': 'lead',
                    'name': '水牛',
                  },
                ],
                'stats': {'latestSeq': 30, 'activeWorkerCount': 0},
              },
            ],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path == '/botgroups/g1/timeline') {
        return http.Response(
          jsonEncode({
            'group': {
              'id': 'g1',
              'name': '测试群',
              'workspacePath': '/repo/rcodex',
              'worktreeMode': 'isolated',
              'members': [
                {'botId': 'b1', 'role': 'lead', 'handle': 'lead', 'name': '水牛'},
              ],
            },
            'latestSeq': 30,
            'hasMore': false,
            'messages': messages,
            'liveActivities': const [],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });

    addTearDown(client.close);

    final data = DesktopData(
      _testEndpoint,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );

    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: data,
          foreground: true,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pump(const Duration(milliseconds: 50));

    final controller = tester
        .widget<DesktopBotGroupFeed>(find.byType(DesktopBotGroupFeed))
        .scrollController;
    expect(controller.hasClients, isTrue);
    expect(controller.position.maxScrollExtent, greaterThan(200));
    expect(
      controller.position.pixels,
      closeTo(controller.position.maxScrollExtent, 2.0),
    );

    // 用户手动上滑看历史消息，切后台再切回前台不应强行拉回底部。
    controller.jumpTo(120);
    await tester.pump();
    expect(find.text('回到底部'), findsOneWidget);

    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: data,
          foreground: false,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pump();

    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: data,
          foreground: true,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(controller.position.pixels, closeTo(120, 2.0));
    expect(find.text('回到底部'), findsOneWidget);
  });

  testWidgets('委派仅运行中播流光，历史完成直接折叠，实时终态延迟收拢', (tester) async {
    const members = [
      BotGroupMemberModel(
        botId: 'b1',
        name: '水牛',
        handle: 'shuiniu',
        isLead: true,
        provider: 'anthropic',
        model: 'claude-sonnet-4',
      ),
    ];
    const origin = BotGroupMessageModel(
      id: 'm1',
      groupId: 'g1',
      seq: 1,
      senderType: 'user',
      senderName: '主人',
      kind: 'chat',
      mentions: ['b1'],
      content: '@水牛 看下这个问题',
      createdAt: '2026-12-11T07:42:00.000Z',
    );
    const reply = BotGroupMessageModel(
      id: 'm2',
      groupId: 'g1',
      seq: 2,
      senderType: 'bot',
      senderBotId: 'b1',
      senderName: '水牛',
      kind: 'chat',
      content: '已处理完成。',
      sourceMessageSeqs: [1],
      createdAt: '2026-12-11T07:43:00.000Z',
    );

    Widget buildDarkStage(
      List<BotGroupMessageModel> allMessages, [
      String? status,
    ]) => MaterialApp(
      theme: rcodexDesktopTheme(
        Brightness.dark,
        accent: DesktopAccent.graphite,
      ),
      home: Scaffold(
        body: SizedBox(
          width: 720,
          child: BotGroupDelegationCards(
            message: origin,
            members: members,
            allMessages: allMessages,
            liveActivities: [
              if (status != null)
                BotGroupLiveActivityModel(
                  botId: 'b1',
                  botName: '水牛',
                  status: status,
                  label: status,
                  sourceMessageSeqs: const [1],
                ),
            ],
            endpoint: _testEndpoint,
            processExpanded: true,
            onJumpToSeq: _noopSeq,
          ),
        ),
      ),
    );

    DelegationCurvePainter findPainter() {
      for (final cp in tester.widgetList<CustomPaint>(
        find.byType(CustomPaint),
      )) {
        if (cp.painter is DelegationCurvePainter) {
          return cp.painter! as DelegationCurvePainter;
        }
      }
      fail('未找到 DelegationCurvePainter');
    }

    await tester.pumpWidget(buildDarkStage(const [origin, reply]));
    expect(
      tester
          .widgetList<CustomPaint>(find.byType(CustomPaint))
          .any((paint) => paint.painter is DelegationCurvePainter),
      isFalse,
    );
    await tester.pumpWidget(buildDarkStage(const [origin]));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 120));

    expect(find.text('已派发'), findsNWidgets(2));
    expect(find.text('协作中'), findsNothing);
    final dispatchedPainter = findPainter();
    expect(dispatchedPainter.statuses, [DelegationBranchStatus.idle]);
    expect(dispatchedPainter.beamProgress, isNull);
    await tester.pumpWidget(buildDarkStage(const [origin], 'queued'));
    expect(findPainter().statuses, [DelegationBranchStatus.queued]);
    expect(findPainter().beamProgress, isNull);
    await tester.pumpWidget(buildDarkStage(const [origin], 'running'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(findPainter().beamProgress, isNotNull);

    // 2) 已完成（收到 reply）：应停止流光动画，并保留暗色 border 原始透明度（非白线）
    await tester.pumpWidget(buildDarkStage(const [origin, reply]));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.text('已完成'), findsOneWidget);
    final completedPainter = findPainter();
    expect(completedPainter.statuses, [DelegationBranchStatus.completed]);
    expect(completedPainter.beamProgress, isNull);
    final darkTokens = const RcodexDesktopTokens(brightness: Brightness.dark);
    expect(completedPainter.borderColor, darkTokens.border);
    expect(completedPainter.borderColor.a, lessThan(0.3));

    for (final status in ['failed', 'skipped', 'interrupted', 'superseded']) {
      await tester.pumpWidget(buildDarkStage(const [origin]));
      final event = BotGroupMessageModel.fromJson({
        'seq': 3,
        'senderType': status == 'superseded' ? 'user' : 'system',
        if (status == 'superseded')
          'mentions': ['b1']
        else
          'meta': {
            'botId': 'b1',
            'handoffTerminal': status,
            'sourceMessageSeqs': [1],
          },
      });
      await tester.pumpWidget(buildDarkStage([origin, event]));
      expect(findPainter().beamProgress, isNull);
      expect(
        findPainter().statuses.single.name,
        status == 'superseded' ? 'interrupted' : status,
      );
      await tester.pump(const Duration(milliseconds: 599));
      expect(findPainter().beamProgress, isNull);
      await tester.pump(const Duration(milliseconds: 1));
      expect(
        tester
            .widgetList<CustomPaint>(find.byType(CustomPaint))
            .any((paint) => paint.painter is DelegationCurvePainter),
        isFalse,
      );
    }
  });

  testWidgets(
    'DesktopBotGroupsView 远程连接模式下群文件链接跳过本机直读并走 resolveBotGroupFileLink',
    (tester) async {
      tester.view.physicalSize = const Size(1440, 900);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);

      final tempDir = Directory.systemTemp.createTempSync(
        'rcodex_remote_link_',
      );
      addTearDown(() => tempDir.deleteSync(recursive: true));
      final localSameNameFile = File('${tempDir.path}/remote_report.md')
        ..writeAsStringSync('# local shadow content');

      var resolveCalled = false;
      String? resolvedHref;
      final client = MockClient((request) async {
        if (request.url.path == '/botgroups') {
          return http.Response(
            jsonEncode({
              'groups': [
                {
                  'id': 'g1',
                  'name': '远程协作群',
                  'workspacePath': tempDir.path,
                  'worktreeMode': 'isolated',
                  'members': [
                    {
                      'botId': 'b1',
                      'role': 'lead',
                      'handle': 'lead',
                      'name': '水牛',
                    },
                  ],
                  'stats': {'latestSeq': 1, 'activeWorkerCount': 0},
                },
              ],
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        if (request.url.path == '/botgroups/g1/timeline') {
          return http.Response(
            jsonEncode({
              'group': {
                'id': 'g1',
                'name': '远程协作群',
                'workspacePath': tempDir.path,
                'worktreeMode': 'isolated',
                'members': [
                  {
                    'botId': 'b1',
                    'role': 'lead',
                    'handle': 'lead',
                    'name': '水牛',
                  },
                ],
              },
              'latestSeq': 1,
              'hasMore': false,
              'messages': [
                {
                  'seq': 1,
                  'id': 'm1',
                  'groupId': 'g1',
                  'senderType': 'bot',
                  'senderBotId': 'b1',
                  'senderName': '水牛',
                  'kind': 'chat',
                  'content': '请查看 [远程报告](${localSameNameFile.path})',
                },
              ],
              'liveActivities': const [],
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        if (request.url.path == '/botgroups/g1/files/resolve') {
          resolveCalled = true;
          resolvedHref = request.url.queryParameters['href'];
          return http.Response(
            jsonEncode({
              'scope': 'group',
              'relativePath': 'remote_report.md',
              'displayName': 'remote_report.md',
              'exists': true,
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        if (request.url.path == '/botgroups/g1/files/content') {
          return http.Response(
            jsonEncode({
              'content': '# remote server content',
              'truncated': false,
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response('{}', 200);
      });
      addTearDown(client.close);

      const remoteEndpoint = AuthConfig(
        baseUrl: 'https://gw.example.com',
        username: 'tester',
        token: 'test-token',
      );
      final data = DesktopData(
        remoteEndpoint,
        api: GatewayApi(environment: _TestEnvironment(client)),
      );

      await tester.pumpWidget(
        wrap(
          DesktopBotGroupsView(
            data: data,
            foreground: true,
            onInspect: (_) {},
            onSelect: (_) {},
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      await tester.tap(find.text('远程报告').first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(resolveCalled, isTrue);
      expect(resolvedHref, localSameNameFile.path);
      await tester.pump(const Duration(seconds: 4));
    },
  );

  testWidgets('DesktopBotGroupComposer 触发发送后立即清空输入框且防止重复提交', (tester) async {
    final controller = TextEditingController(text: '请水牛核对一下');
    final focusNode = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focusNode.dispose);

    final sendCompleter = Completer<bool>();
    var sendCalls = 0;

    await tester.pumpWidget(
      wrap(
        DesktopBotGroupComposer(
          controller: controller,
          focusNode: focusNode,
          endpoint: _testEndpoint,
          members: const [
            BotGroupMemberModel(
              botId: 'b1',
              canWriteFiles: true,
              handle: 'water',
              name: '水牛',
            ),
          ],
          liveActivities: const [],
          enabled: true,
          sending: false,
          onSend:
              ({
                required content,
                required attachments,
                required preferQueue,
                required forceInterrupt,
              }) {
                sendCalls += 1;
                return sendCompleter.future;
              },
          onInterruptAll: () {},
        ),
      ),
    );

    await tester.tap(find.byType(TextField));
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();

    // 异步发送尚未返回时，输入框已立即清空，且连按回车不会重复触发 onSend
    expect(controller.text, isEmpty);
    expect(sendCalls, 1);

    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(sendCalls, 1);

    sendCompleter.complete(true);
    await tester.pumpAndSettle();
    expect(controller.text, isEmpty);
  });

  testWidgets('DesktopBotGroupComposer 发送失败时回填原草稿并提示错误；已有新输入时不覆盖', (
    tester,
  ) async {
    final controller = TextEditingController(text: '原始待发送消息');
    final focusNode = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focusNode.dispose);

    Completer<bool> sendCompleter = Completer<bool>();

    await tester.pumpWidget(
      wrap(
        DesktopBotGroupComposer(
          controller: controller,
          focusNode: focusNode,
          endpoint: _testEndpoint,
          members: const [],
          liveActivities: const [],
          enabled: true,
          sending: false,
          onSend:
              ({
                required content,
                required attachments,
                required preferQueue,
                required forceInterrupt,
              }) => sendCompleter.future,
          onInterruptAll: () {},
        ),
      ),
    );

    await tester.tap(find.byType(TextField));
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(controller.text, isEmpty);

    // 场景 1：发送失败且用户未输入新内容 -> 回填原草稿并展示错误提示
    sendCompleter.complete(false);
    await tester.pumpAndSettle();
    expect(controller.text, '原始待发送消息');
    expect(find.text('发送失败，已恢复原内容，请检查后重试。'), findsOneWidget);

    // 场景 2：再次发送并在等待期间输入新草稿 -> 失败时不覆盖新草稿
    sendCompleter = Completer<bool>();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(controller.text, isEmpty);

    await tester.enterText(find.byType(TextField), '用户继续输入的新内容');
    await tester.pump();

    sendCompleter.complete(false);
    await tester.pumpAndSettle();
    expect(controller.text, '用户继续输入的新内容');
    expect(find.text('上一条消息发送失败，可在消息流中点击重试。'), findsOneWidget);

    // 场景 3：仅移动光标不清除错误提示，实际修改文本才清除
    controller.selection = const TextSelection.collapsed(offset: 2);
    await tester.pump();
    expect(find.text('上一条消息发送失败，可在消息流中点击重试。'), findsOneWidget);

    await tester.enterText(find.byType(TextField), '修改后的新内容');
    await tester.pump();
    expect(find.text('上一条消息发送失败，可在消息流中点击重试。'), findsNothing);
  });

  testWidgets('DesktopBotGroupComposer sending=true 时禁止重复提交', (tester) async {
    final controller = TextEditingController(text: '在途消息');
    final focusNode = FocusNode();
    addTearDown(controller.dispose);
    addTearDown(focusNode.dispose);

    var sendCalls = 0;
    await tester.pumpWidget(
      wrap(
        DesktopBotGroupComposer(
          controller: controller,
          focusNode: focusNode,
          endpoint: _testEndpoint,
          members: const [],
          liveActivities: const [],
          enabled: true,
          sending: true,
          onSend:
              ({
                required content,
                required attachments,
                required preferQueue,
                required forceInterrupt,
              }) async {
                sendCalls += 1;
                return true;
              },
          onInterruptAll: () {},
        ),
      ),
    );

    await tester.tap(find.byType(TextField));
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();

    expect(sendCalls, 0);
    expect(controller.text, '在途消息');
  });

  testWidgets('DesktopBotGroupsView 切群隔离草稿且旧群在途发送返回不串群', (tester) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final sendGate = Completer<void>();
    final client = MockClient((request) async {
      if (request.url.path == '/botgroups') {
        return http.Response(
          jsonEncode({
            'groups': [
              {
                'id': 'g1',
                'name': '群一',
                'members': [
                  {'botId': 'b1', 'role': 'dev', 'handle': 'a', 'name': '铁血战马'},
                ],
                'stats': {'latestSeq': 0, 'activeWorkerCount': 0},
              },
              {
                'id': 'g2',
                'name': '群二',
                'members': [
                  {'botId': 'b2', 'role': 'dev', 'handle': 'b', 'name': '水牛'},
                ],
                'stats': {'latestSeq': 0, 'activeWorkerCount': 0},
              },
            ],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path == '/botgroups/g1/timeline' ||
          request.url.path == '/botgroups/g2/timeline') {
        final gid = request.url.path.contains('/g2/') ? 'g2' : 'g1';
        return http.Response(
          jsonEncode({
            'group': {
              'id': gid,
              'name': gid == 'g1' ? '群一' : '群二',
              'members': const [],
            },
            'latestSeq': 0,
            'hasMore': false,
            'messages': const [],
            'liveActivities': const [],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path == '/botgroups/g1/messages') {
        await sendGate.future;
        return http.Response('{"error":"timeout"}', 500);
      }
      return http.Response('{}', 200);
    });
    addTearDown(client.close);

    final data = DesktopData(
      _testEndpoint,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );

    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: data,
          foreground: true,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    // 在群一发送消息，异步挂起期间切换到群二
    await tester.enterText(find.descendant(of: find.byType(DesktopBotGroupComposer), matching: find.byType(TextField)), '发往群一的消息');
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();

    await tester.tap(find.text('群二').first);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    // 群一发送失败返回，不得污染群二输入框或消息流
    sendGate.complete();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    final composerField = tester.widget<TextField>(find.descendant(of: find.byType(DesktopBotGroupComposer), matching: find.byType(TextField)));
    expect(composerField.controller?.text ?? '', isEmpty);
    expect(find.text('发往群一的消息'), findsNothing);
    await tester.pump(const Duration(seconds: 4));
  });

  testWidgets(
    'DesktopBotGroupLiveWorkDock 归一化 completed/failed/running 步骤并渲染旋转动画',
    (tester) async {
      final nowIso = DateTime.now().toUtc().toIso8601String();
      await tester.pumpWidget(
        wrap(
          DesktopBotGroupLiveWorkDock(
            liveActivities: [
              BotGroupLiveActivityModel(
                botId: 'b1',
                botName: '奶子哥',
                status: 'running',
                label: '正在撰写回复内容...',
                model: 'gemini-4-neon',
                startedAt: nowIso,
                updatedAt: nowIso,
                steps: const [
                  BotGroupLiveStepModel(
                    id: 's1',
                    kind: 'tool',
                    title: '查阅附件1',
                    status: 'completed',
                    at: '2026-12-14T03:00:05.000Z',
                  ),
                  BotGroupLiveStepModel(
                    id: 's2',
                    kind: 'tool',
                    title: '执行失败命令',
                    status: 'failed',
                    at: '2026-12-14T03:00:10.000Z',
                  ),
                  BotGroupLiveStepModel(
                    id: 's3',
                    kind: 'tool',
                    title: '分析日志中',
                    status: 'running',
                    at: '2026-12-14T03:00:15.000Z',
                  ),
                ],
              ),
            ],
            endpoint: _testEndpoint,
            expanded: true,
            focusedBotId: 'b1',
            onToggleExpanded: () {},
            onSelectBot: (_) {},
            onInterruptBot: (_) {},
            onInterruptAll: () {},
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('奶子哥'), findsWidgets);
      expect(find.text('工作中'), findsOneWidget);
      expect(find.text('3 步'), findsOneWidget);
      expect(find.text('打断'), findsOneWidget);

      final rows = tester
          .widgetList<DesktopTraceLiveStepRow>(
            find.byType(DesktopTraceLiveStepRow),
          )
          .toList();
      expect(rows.length, 3);
      expect(rows[0].status, DesktopTraceStepStatus.done);
      expect(rows[1].status, DesktopTraceStepStatus.error);
      expect(rows[2].status, DesktopTraceStepStatus.running);
      // 展开态状态徽标 + 运行中步骤共使用真实旋转 DesktopSpinner
      expect(find.byType(DesktopSpinner), findsNWidgets(2));
    },
  );

  testWidgets('DesktopBotGroupsView 派发超时后点击点此刷新会拉取最新时间线并清除提示条', (tester) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    var timelineCalls = 0;
    var hasBotReply = false;

    final client = MockClient((request) async {
      if (request.url.path == '/botgroups') {
        return http.Response(
          jsonEncode({
            'groups': [
              {
                'id': 'g1',
                'name': 'Desktop版Rcodex',
                'members': [
                  {
                    'botId': 'b1',
                    'role': 'ops',
                    'handle': 'ops',
                    'name': '运维小助手',
                  },
                ],
                'stats': {
                  'latestSeq': hasBotReply ? 3 : 2,
                  'activeWorkerCount': 0,
                },
              },
            ],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path == '/botgroups/g1/timeline') {
        timelineCalls += 1;
        return http.Response(
          jsonEncode({
            'group': {
              'id': 'g1',
              'name': 'Desktop版Rcodex',
              'members': [
                {
                  'botId': 'b1',
                  'role': 'ops',
                  'handle': 'ops',
                  'name': '运维小助手',
                },
              ],
            },
            'latestSeq': hasBotReply ? 3 : 2,
            'hasMore': false,
            'messages': [
              {
                'seq': 1,
                'id': 'm1',
                'groupId': 'g1',
                'senderType': 'user',
                'senderName': '主人',
                'kind': 'chat',
                'content': '初始消息',
              },
              if (timelineCalls >= 2)
                {
                  'seq': 2,
                  'id': 'm2',
                  'groupId': 'g1',
                  'senderType': 'user',
                  'senderName': '主人',
                  'kind': 'chat',
                  'mentions': ['b1'],
                  'content': '@运维小助手 检查状态',
                },
              if (hasBotReply)
                {
                  'seq': 3,
                  'id': 'm3',
                  'groupId': 'g1',
                  'senderType': 'bot',
                  'senderBotId': 'b1',
                  'senderName': '运维小助手',
                  'kind': 'chat',
                  'meta': {
                    'sourceMessageSeqs': [2],
                  },
                  'content': '已完成核验',
                },
            ],
            'liveActivities': const [],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (request.url.path == '/botgroups/g1/messages' &&
          request.method == 'POST') {
        return http.Response(
          jsonEncode({
            'ok': true,
            'routedBotIds': ['b1'],
            'userMessage': {
              'seq': 2,
              'id': 'm2',
              'groupId': 'g1',
              'senderType': 'user',
              'senderName': '主人',
              'kind': 'chat',
              'content': '@运维小助手 检查状态',
            },
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response(
        '{}',
        200,
        headers: {'content-type': 'application/json'},
      );
    });
    addTearDown(client.close);

    final data = DesktopData(
      _testEndpoint,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );

    await tester.pumpWidget(
      wrap(
        DesktopBotGroupsView(
          data: data,
          foreground: false,
          onInspect: (_) {},
          onSelect: (_) {},
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    await tester.enterText(find.descendant(of: find.byType(DesktopBotGroupComposer), matching: find.byType(TextField)), '@运维小助手 检查状态');
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    // 等待 13s 超时进入「已送达，暂未收到实时状态 | 点此刷新」
    await tester.pump(const Duration(seconds: 13));
    expect(find.text('已送达，暂未收到实时状态'), findsOneWidget);
    expect(find.text('点此刷新'), findsOneWidget);

    // 模拟远端已有回复，点击「点此刷新」后应拉取时间线并清除提示条
    hasBotReply = true;
    await tester.tap(find.text('点此刷新'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.text('已送达，暂未收到实时状态'), findsNothing);
    expect(find.text('已完成核验'), findsOneWidget);
  });
}

void _noopSeq(int _) {}

final class _TestEnvironment extends GatewayApiEnvironment {
  _TestEnvironment(this.httpClient);

  @override
  final http.Client httpClient;

  @override
  final etagCache = GatewayHttpEtagCache();
}
