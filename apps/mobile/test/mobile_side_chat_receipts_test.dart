import 'package:remote_vibecoding_mobile/widgets/side_chat_icon.dart';
import 'package:remote_vibecoding_mobile/theme/app_modal_style.dart';
import 'dart:async';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:remote_vibecoding_mobile/features/side_chat/session.dart';
import 'package:remote_vibecoding_mobile/features/side_chat/transport.dart';
import 'package:remote_vibecoding_mobile/features/side_chat/sheet.dart';
import 'package:remote_vibecoding_mobile/features/botgroups/state/input_receipts.dart';
import 'package:remote_vibecoding_mobile/features/botgroups/ui/input_receipt_strip.dart';
import 'package:remote_vibecoding_mobile/services/gateway_api.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';

class _Environment extends GatewayApiEnvironment {
  _Environment(this.httpClient);
  @override
  final http.Client httpClient;
}

MobileTransport network(MockClientHandler handler, {bool relay = false}) =>
    MobileTransport(
      AuthConfig(
        baseUrl: 'https://example.test${relay ? '/gw-1234567890abcdef' : ''}',
        username: 'u',
        token: 't',
        connectionMode: GatewayConnectionMode.primaryOnly,
      ),
      GatewayApi(environment: _Environment(MockClient(handler))),
    );
http.Response response(Data data) => http.Response.bytes(
  utf8.encode(jsonEncode(data)),
  200,
  headers: {'content-type': 'application/json'},
);
const scope = {'scopeType': 'botgroup', 'scopeId': 'g', 'targetBotId': 'b+2'};

class _Streams extends MobileTransport {
  _Streams()
    : super(
        const AuthConfig(
          baseUrl: 'https://example.test',
          username: 'u',
          token: 'token',
        ),
        const GatewayApi(),
      );
  int snapshots = 0, connections = 0;
  bool fail = false, missing = false;
  Data? frame;
  Future<void>? stopped;
  @override
  Future<Data> json(
    String path, {
    Map<String, String> query = const {},
    String method = 'GET',
    Data? body,
  }) async {
    snapshots++;
    return {
      'thread': {
        'sideChatId': 'a',
        'activeTurnId': 't',
        'lastEventId': 1,
        'turns': [
          if (!missing) {'turnId': 't'},
        ],
      },
    };
  }

  @override
  Stream<Data> events(
    String path,
    Map<String, String> query,
    Future<void> cancel,
  ) async* {
    connections++;
    stopped = cancel;
    if (fail) throw const FormatException('offline');
    if (frame != null) {
      yield frame!;
    } else {
      await cancel;
    }
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('同成员跨任务、乱序活动和缺时间戳不误抑制', () {
    final r = InputReceipts(_Streams(), 'g');
    addTearDown(r.dispose);
    const old = {
      'taskId': 'old',
      'intentId': 'i',
      'botId': 'b',
      'startedAt': '2027-01-01T01:00:00Z',
    };
    final next = {...old, 'taskId': 'new', 'startedAt': '2027-01-01T01:01:00Z'};
    const stamp = '2027-01-01T01:01:01Z';
    const item = {
      'inputId': 'a',
      'taskId': 'old',
      'intentId': 'i',
      'version': 1,
      'status': 'accepted',
      'createdAt': stamp,
    };
    r.receive(item);
    r.bindActivities([next, old]);
    expect(r.replaces('b', stamp), false);
    r.bindActivities([next]);
    expect(r.replaces('b', stamp), false);
    r.receive({...item, 'inputId': 'c', 'taskId': 'new'});
    expect(r.replaces('b', stamp), true);
    for (final time in [
      null,
      'invalid',
      '2027-01-01T01:00:59Z',
      '2027-01-01T01:02:00Z',
    ]) {
      expect(r.replaces('b', time), false);
    }
    for (final time in [null, 'invalid']) {
      r.bindActivities([
        {...next, 'startedAt': time},
      ]);
      expect(r.replaces('b', stamp), false);
    }
    r.bindActivities([]);
    expect(r.replaces('b', stamp), false);
  });
  test('两次连续插话不共用一条回执，缺登记时间保留原徽标', () {
    final r = InputReceipts(_Streams(), 'g');
    addTearDown(r.dispose);
    r.bindActivities([
      {
        'taskId': 't',
        'intentId': 'i',
        'botId': 'b',
        'startedAt': '2027-01-01T00:00:00Z',
      },
    ]);
    const first = '2027-01-01T00:01:01Z', second = '2027-01-01T00:01:02Z';
    r.indexMessages([
      for (final (i, date) in [first, second].indexed)
        BotGroupMessageModel(
          seq: i + 1,
          id: 'm$i',
          groupId: 'g',
          senderType: 'user',
          senderName: 'u',
          kind: 'chat',
          content: 'msg',
          steeredBotIds: const ['b'],
          createdAt: date,
        ),
    ]);
    const input = {
      'inputId': 'a',
      'taskId': 't',
      'intentId': 'i',
      'version': 1,
      'status': 'sending',
      'updatedAt': second,
    };
    r.receive(input);
    expect(r.replaces('b', second, seq: 2), false);
    r.receive({...input, 'createdAt': first});
    expect(r.replaces('b', first, seq: 1), true);
    expect(r.replaces('b', second, seq: 2), false);
    r.receive({...input, 'inputId': 'b', 'createdAt': second});
    expect(r.replaces('b', second, seq: 2), true);
  });
  test('等价配置保留旁聊及草稿，切换凭据或提供方隔离', () {
    final hub = SideHub();
    addTearDown(hub.dispose);
    final net = _Streams();
    Object key(AuthConfig c) => (c.connectionIdentity('p'), 'namespace', 'g');
    hub.bind(key(net.config));
    final s = hub.sessions['b'] = SideSession(net, scope);
    s.draft.text = '未发';
    final other = net.config.copyWith();
    expect(identical(net.config, other), false);
    hub.bind(key(other));
    expect(hub.sessions['b'], same(s));
    expect(s.draft.text, '未发');
    expect(other.connectionIdentity('q'), isNot(other.connectionIdentity('p')));
    hub.bind(key(other.copyWith(token: 'new')));
    expect(s.closed, true);
  });
  testWidgets('异常游标或活跃轮次缺失仅补拉一次快照', (tester) async {
    for (final missing in [true, false]) {
      final api = _Streams()
        ..missing = missing
        ..frame = {
          'id': missing ? 2 : 'bad',
          'turnId': 't',
          'sideChatId': 'a',
          'type': 'side_chat.delta',
          'delta': 'x',
        };
      final s = SideSession(api, scope);
      await s.load();
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      await tester.pump(const Duration(seconds: 30));
      expect(api.snapshots, 2);
      expect(api.connections, 2);
      expect(s.thread['lastEventId'], 1);
      expect(s.error, isNotNull);
      s.dispose();
    }
  });
  testWidgets('后台取消订阅，前台快照后仅重连一次', (tester) async {
    final api = _Streams();
    final s = SideSession(api, scope);
    await s.load();
    await tester.pump();
    var cancelled = false;
    unawaited(
      api.stopped!.then((_) {
        cancelled = true;
      }),
    );
    s.didChangeAppLifecycleState(AppLifecycleState.paused);
    await tester.pump(const Duration(seconds: 15));
    expect(cancelled, true);
    expect(api.connections, 1);
    s.didChangeAppLifecycleState(AppLifecycleState.resumed);
    await tester.pump();
    expect(api.snapshots, 2);
    expect(api.connections, 2);
    s.dispose();
  });
  testWidgets('连续断流按一二四秒退避，三次后停止', (tester) async {
    final api = _Streams()..fail = true;
    final s = SideSession(api, scope);
    await s.load();
    await tester.pump();
    for (final delay in [1, 2, 4, 30]) {
      await tester.pump(Duration(seconds: delay));
    }
    expect(api.connections, 4);
    expect(api.snapshots, 4);
    expect(s.error, contains('重试'));
    s.dispose();
  });

  test('首屏按任务读取并绑定成员，实时回执优先于较旧快照，拒绝跨群', () async {
    final net = network((req) async {
      if (req.url.path.endsWith('/timeline')) {
        return response({
          'liveActivities': [
            {'taskId': 'task', 'botId': 'bot', 'intentId': 'intent'},
          ],
        });
      }
      expect(req.url.path.endsWith('/botgroups/g/tasks/task/inputs'), true);
      return response({
        'items': [
          {
            'inputId': 'one',
            'intentId': 'intent',
            'taskId': 'task',
            'status': 'recorded',
            'version': 1,
          },
        ],
      });
    });
    final r = InputReceipts(net, 'g');
    addTearDown(r.dispose);
    await r.refresh();
    final row = r.book.entries.single;
    expect(r.bot(row), 'bot');
    r.receive({...row, 'groupId': 'other', 'version': 4, 'status': 'accepted'});
    r.receive({...row, 'groupId': 'g', 'version': 2, 'status': 'uncertain'});
    await r.refresh();
    expect(r.book.entries.single['status'], 'uncertain');
  });
  test('弱网重试复用请求号，删除未生效保留本地历史', () async {
    final ids = <String>[];
    final s = SideSession(
      network((req) async {
        if (req.method == 'POST') {
          final body = jsonDecode(utf8.decode(req.bodyBytes)) as Data;
          ids.add(body['clientRequestId'] as String);
          return http.Response('', 503);
        }
        return response({'deleted': false});
      }),
      scope,
    );
    addTearDown(s.dispose);
    s.draft.text = '保留';
    await s.send();
    await s.send();
    expect(ids.length, 2);
    expect(ids.first, ids.last);
    expect(s.draft.text, '保留');
    s.history = [
      {'sideChatId': 'cold'},
    ];
    await s.remove('cold');
    expect(s.history.length, 1);
    expect(s.error, isNotNull);
  });
  test('直连 SSE 与中继 JSON 共用递增游标', () async {
    for (final relay in [false, true]) {
      final net = network((req) async {
        expect(req.url.queryParameters['afterEventId'], '3');
        expect(
          req.headers['Accept'],
          relay ? 'application/json' : 'text/event-stream',
        );
        return relay
            ? response({
                'events': [
                  {'id': 4},
                ],
              })
            : http.Response(
                ': ping\n\ndata: {"id":4}\n\n',
                200,
                headers: {'content-type': 'text/event-stream'},
              );
      }, relay: relay);
      expect(
        (await net.events('/side-chats/a/stream', {
          'afterEventId': '3',
        }, Completer<void>().future).single)['id'],
        4,
      );
    }
  });
  test('懒新建、消息引用、切模、冷热删除携带完整作用域', () async {
    for (final params in [
      scope,
      {'scopeType': 'taskbot', 'scopeId': 'a', 'threadId': 't/2'},
    ]) {
      final calls = <http.Request>[];
      final s = SideSession(
        network((req) async {
          calls.add(req);
          if (req.method == 'POST') return response({'sideChatId': 'sc'});
          if (req.method == 'DELETE') return response({'deleted': true});
          return response({
            'thread': {'sideChatId': 'sc', 'turns': []},
          });
        }),
        params,
      );
      addTearDown(s.dispose);
      s.create();
      expect(calls, isEmpty);
      s.draft.text = '继续';
      s.model = {'model': 'm'};
      s.quote = params == scope ? {'quoteSeq': 3} : {'quoteMessageId': 'm1'};
      await s.send();
      final data = jsonDecode(utf8.decode(calls.first.bodyBytes)) as Data;
      expect(data['prompt'], '继续');
      expect(data['createNew'], true);
      expect(data['model'], 'm');
      expect(data.containsKey('sideChatId'), false);
      expect(
        data[params == scope ? 'quoteSeq' : 'quoteMessageId'],
        params == scope ? 3 : 'm1',
      );
      await s.remove('cold');
      await s.remove('sc');
      expect(
        calls
            .where((r) => r.method == 'DELETE')
            .map((r) => r.url.queryParameters),
        [params, params],
      );
    }
  });
  test('旧项目禁止续发、重复增量丢弃、中止保留推理和部分正文', () async {
    final s = SideSession(
      network((req) async => throw StateError('unexpected')),
      scope,
    );
    addTearDown(s.dispose);
    s.change({'sideChatId': 'a', 'isCurrentProject': false});
    s.draft.text = '禁止';
    await s.send();
    expect(s.error, isNull);
    s.change({
      'sideChatId': 'b',
      'activeTurnId': 't',
      'turns': [
        {'turnId': 't'},
      ],
    });
    final event = {
      'id': 1,
      'sideChatId': 'b',
      'turnId': 't',
      'type': 'side_chat.reasoning_delta',
      'delta': '思考',
    };
    expect(s.apply(event), true);
    expect(s.apply(event), false);
    expect(s.apply({...event, 'sideChatId': 'c', 'id': 3}), false);
    s.apply({...event, 'id': 2, 'type': 'side_chat.delta', 'delta': '部分'});
    s.apply({...event, 'id': 3, 'type': 'side_chat.aborted'});
    expect(s.active, isNull);
    expect(s.turns.single['reasoningText'], '思考');
    expect(s.turns.single['text'], '部分');
  });
  test('六态按两种 ID 去重，旧版本和同版本冲突不得回滚，警示优先', () {
    final b = ReceiptBook();
    const statuses = [
      'recorded',
      'sending',
      'accepted',
      'rejected_not_applied',
      'uncertain',
      'revoked',
    ];
    for (final code in statuses) {
      expect(
        b.merge({'clientInputId': code, 'version': 1, 'status': 'recorded'}),
        true,
      );
      expect(
        b.merge({
          'clientInputId': code,
          'inputId': 'i$code',
          'version': 2,
          'status': code,
        }),
        true,
      );
      expect(
        b.merge({'inputId': 'i$code', 'version': 1, 'status': 'accepted'}),
        false,
      );
      b.merge({
        'inputId': 'i$code',
        'version': 2,
        'status': 'accepted',
        'reasonCode': 'test',
      });
    }
    expect(b.sorted.map((i) => i['status']), [
      'rejected_not_applied',
      'uncertain',
      'sending',
      'recorded',
      'accepted',
      'revoked',
    ]);
    expect(b.entries.every((e) => e['reasonCode'] == 'test'), true);
  });
  testWidgets('1.15 倍字号下，等待和注入中无绿勾，六态折叠为两项加四', (tester) async {
    final r = InputReceipts(network((_) async => response({})), 'g');
    addTearDown(r.dispose);
    void add(String code) => r.receive({
      'taskId': 't',
      'intentId': 'i',
      'inputId': code,
      'version': 1,
      'status': code,
    });
    add('recorded');
    add('sending');
    Widget view() => MaterialApp(
      home: Scaffold(
        body: MediaQuery(
          data: const MediaQueryData(textScaler: TextScaler.linear(1.15)),
          child: InputReceiptStrip(r, const {}),
        ),
      ),
    );
    await tester.pumpWidget(view());
    expect(find.byIcon(Icons.check_circle_outline_rounded), findsNothing);
    expect(find.byIcon(Icons.schedule_rounded), findsOneWidget);
    for (final status in InputStatus.values) {
      add(status.code);
    }
    await tester.pumpWidget(view());
    expect(find.text('+4'), findsOneWidget);
    expect(find.byIcon(Icons.error_outline_rounded), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
  testWidgets('旁聊只将回复带入草稿，不触发主线发送', (tester) async {
    final hub = SideHub();
    addTearDown(hub.dispose);
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    var draft = '原文';
    final calls = <String>[];
    final net = network((req) async {
      calls.add(req.method);
      return response({
        'thread': {
          'sideChatId': 'a',
          'turns': [
            {
              'turnId': 't',
              'status': 'completed',
              'prompt': '问题',
              'text': '答复',
            },
          ],
        },
      });
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (ctx) => SideButton(
              hub,
              () => hub.open(ctx, net, scope, {
                'b': '成员',
              }, (text) => draft += '\n$text'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.byType(SideChatIcon));
    await tester.pumpAndSettle();
    final panel = find.byKey(const ValueKey('app-modal-sheet-surface'));
    const available = 640 - AppModalStyle.sheetHorizontalInset;
    expect(
      tester.getSize(panel).height,
      closeTo(available * .74, 1),
    );
    tester.view.viewInsets = const FakeViewPadding(bottom: 300);
    await tester.pumpAndSettle();
    expect(
      tester.getSize(panel).height,
      closeTo((available - 300) * .92, 1),
    );
    expect(tester.takeException(), isNull);
    expect(tester.getBottomLeft(panel).dy, lessThanOrEqualTo(340));
    tester.view.resetViewInsets();
    await tester.pumpAndSettle();
    await tester.tap(find.text('带入主输入框'));
    await tester.pumpAndSettle();
    expect(draft, '原文\n答复');
    expect(calls, ['GET']);
    await tester.pump(const Duration(seconds: 4));
  });
}
