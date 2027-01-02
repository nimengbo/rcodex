import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:rcodex_desktop/gateway/desktop_realtime.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_desktop/gateway/desktop_data.dart';
import 'package:rcodex_desktop/views/task_board/task_board_view.dart';
import 'package:rcodex_protocol/models/task_board.dart';
import 'package:rcodex_protocol/services/gateway_api_exception.dart';
import 'package:rcodex_protocol/services/gateway_api_task_board.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';
import 'botgroup_workspace_sheets_test.dart' show mock, endpoint;

Map<String, dynamic> row(String title, {String group = 'g'}) => {
  'title': title,
  'id': title,
  'groupId': group,
  'rootSeq': 42,
  'groupName': '研发群',
  'effectiveStatus': 'attention',
  'steps': [
    {'id': 's', 'name': '战牛', 'botId': 'b', 'state': 'done', 'seq': 43},
  ],
};
Map<String, dynamic> board(String title) => {
  'ok': true,
  'tasks': [row(title)],
};
Widget app(
  DesktopData data, {
  bool foreground = true,
  bool drawer = false,
  double width = 800,
  Brightness brightness = Brightness.light,
  bool reduceMotion = false,
  Stream<DesktopRealtimeEvent>? events,
  void Function(String, int)? jump,
}) => MaterialApp(
  theme: rcodexDesktopTheme(brightness),
  builder: (context, child) => MediaQuery(
    data: MediaQuery.of(context).copyWith(disableAnimations: reduceMotion),
    child: child!,
  ),
  home: Scaffold(
    body: SizedBox(
      width: drawer ? 360 : width,
      child: DesktopTaskBoard(
        data: data,
        realtimeEvents: events,
        foreground: foreground,
        initialGroupId: drawer ? 'g' : null,
        onClose: drawer ? () {} : null,
        onJump: jump ?? (_, _) {},
      ),
    ),
  ),
);

DesktopData undoData(List<String> actions) => DesktopData(
  endpoint,
  api: mock((request) {
    if (request.method != 'PATCH') return board('测试需求');
    actions.add(jsonDecode(request.body)['action'] as String);
    return {
      'ok': true,
      'previousOverrides': {'测试需求': null},
    };
  }),
);

Future<VoidCallback> markDone(WidgetTester tester) async {
  await tester.tap(find.byTooltip('标为完成'));
  await tester.pumpAndSettle();
  expect(find.byType(SnackBar), findsNothing);
  return tester
      .widget<TextButton>(find.widgetWithText(TextButton, '撤销'))
      .onPressed!;
}

Map<String, dynamic> resumable(String id, {bool running = false}) => {
  ...row(id),
  'canResume': !running,
  'effectiveStatus': running ? 'running' : 'attention',
  if (!running) 'attentionReason': 'error_interrupted',
  'updatedAt': '2026-12-15T10:05:00.000Z',
};

Map<String, dynamic> snapshot(int version, {bool running = false}) => {
  'ok': true,
  'serverBootId': 'boot',
  'boardVersion': version,
  'tasks': [resumable('a', running: running), resumable('b'), row('old')],
};

void main() {
  testWidgets('局部锁防连点，服务端确认后迁列，拒绝旧快照并可直达续跑消息', (tester) async {
    await tester.binding.setSurfaceSize(const Size(1024, 680));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final pending = Completer<Object>();
    var posts = 0;
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        if (request.method == 'GET') return snapshot(1);
        expect(request.method, 'POST');
        expect(request.url.path, '/botgroups/g/task-board/tasks/a/resume');
        final body = jsonDecode(request.body) as Map;
        expect(body['clientRequestId'], matches(RegExp(r'^[a-z0-9]{32}$')));
        expect(body['expectedUpdatedAt'], '2026-12-15T10:05:00.000Z');
        posts++;
        return pending.future;
      }),
    );
    (String, int)? target;
    await tester.pumpWidget(
      app(data, width: 1024, jump: (id, seq) => target = (id, seq)),
    );
    await tester.pumpAndSettle();
    expect(find.text('继续'), findsNWidgets(2));
    final first = find.byTooltip('继续任务：a');
    await tester.tap(first);
    await tester.tap(first);
    await tester.pump();
    expect(posts, 1);
    expect(find.text('继续中…'), findsOneWidget);
    expect(find.text('继续'), findsOneWidget);
    expect(find.text('已中断'), findsNWidgets(2));
    pending.complete({
      'ok': true,
      'resumed': true,
      'messageSeq': 89,
      'rootSeq': 42,
      'boardVersion': 2,
      'serverBootId': 'boot',
      'task': resumable('a', running: true),
    });
    await tester.pumpAndSettle();
    expect(find.text('已在会话中继续'), findsOneWidget);
    expect(find.text('已中断'), findsOneWidget);
    await tester.tap(find.text('查看会话'));
    expect(target, ('g', 89));
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('群抽屉 WS 与 SSE 在途补刷，浮窗跟随续聊隐藏继续，后台停表', (tester) async {
    final events = StreamController<DesktopRealtimeEvent>.broadcast();
    addTearDown(events.close);
    final delayed = Completer<Object>();
    var calls = 0;
    final data = DesktopData(
      endpoint,
      api: mock((_) {
        calls++;
        if (calls == 2) return delayed.future;
        return snapshot(calls, running: calls > 2);
      }),
    );
    await tester.pumpWidget(
      app(
        data,
        drawer: true,
        events: events.stream,
        brightness: Brightness.dark,
        reduceMotion: true,
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('a'));
    await tester.pumpAndSettle();
    expect(find.text('继续'), findsNWidgets(3));
    events.add(
      const BotGroupUpdateEvent(
        timestamp: '',
        groupId: 'g',
        reason: 'task_board_changed',
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 250));
    expect(calls, 2);
    for (var i = 0; i < 3; i++) {
      events.add(
        const BotGroupTaskBoardChangedEvent(
          '',
          'g',
          TaskBoardVersion(serverBootId: 'boot', boardVersion: 3),
        ),
      );
    }
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 250));
    expect(calls, 2);
    delayed.complete(snapshot(2));
    await tester.pumpAndSettle();
    expect(calls, 3);
    expect(find.text('继续'), findsOneWidget);
    expect(find.byTooltip('关闭详情'), findsOneWidget);
    expect(find.text('进行中'), findsWidgets);
    await tester.pumpWidget(
      app(data, drawer: true, events: events.stream, foreground: false),
    );
    events.add(
      const BotGroupUpdateEvent(timestamp: '', groupId: 'g', reason: 'live'),
    );
    await tester.pump(const Duration(seconds: 40));
    expect(calls, 3);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('窄屏流向及详情支持重试，拍板失败原地提示，409 已运行柔和刷新', (tester) async {
    await tester.binding.setSurfaceSize(const Size(390, 680));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    var attempts = 0;
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        if (request.method == 'GET') return snapshot(1);
        attempts++;
        if (attempts == 1) {
          return http.Response('{"error":"botgroup_task_waiting_user"}', 400);
        }
        return http.Response.bytes(
          utf8.encode(
            jsonEncode({
              'error': 'botgroup_task_already_running',
              'serverBootId': 'boot',
              'boardVersion': 2,
              'task': resumable('a', running: true),
            }),
          ),
          409,
        );
      }),
    );
    await tester.pumpWidget(
      app(data, brightness: Brightness.dark, reduceMotion: true),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('流向'));
    await tester.pumpAndSettle();
    expect(find.text('继续'), findsNWidgets(2));
    await tester.tap(find.text('看板'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('a'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('继续').last);
    await tester.pumpAndSettle();
    expect(find.text('还有待拍板事项，请先在会话中确认'), findsOneWidget);
    expect(find.text('打开会话 ↗'), findsOneWidget);
    await tester.tap(find.text('继续').last);
    await tester.pumpAndSettle();
    expect(find.text('该任务已在进行中'), findsOneWidget);
    expect(find.byTooltip('关闭详情'), findsNothing);
    expect(find.text('继续'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('继续失败刷新为待拍板保留行内错误，转为进行中后清除', (tester) async {
    var reads = 0;
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        if (request.method == 'POST') {
          return http.Response('{"error":"botgroup_task_waiting_user"}', 400);
        }
        reads++;
        return {
          'ok': true,
          'tasks': [
            if (reads == 2)
              {
                ...resumable('a'),
                'canResume': false,
                'attentionReason': 'waiting_user',
              }
            else
              resumable('a', running: reads > 2),
          ],
        };
      }),
    );
    await tester.pumpWidget(app(data, drawer: true));
    await tester.pumpAndSettle();
    await tester.tap(find.text('a'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('继续').last);
    await tester.pumpAndSettle();
    expect(reads, 2);
    expect(find.text('还有待拍板事项，请先在会话中确认'), findsOneWidget);
    expect(find.text('打开会话 ↗'), findsOneWidget);
    expect(find.text('跳至原消息'), findsNothing);
    expect(find.text('继续'), findsNothing);
    await tester.pump(const Duration(seconds: 10));
    await tester.pumpAndSettle();
    expect(reads, 3);
    expect(find.byTooltip('关闭详情'), findsOneWidget);
    expect(find.text('进行中'), findsNWidgets(2));
    expect(find.text('还有待拍板事项，请先在会话中确认'), findsNothing);
    expect(find.text('打开会话 ↗'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('权限变化先于 403 响应时，浮窗仍保留权限提示', (tester) async {
    final post = Completer<Object>();
    var blocked = false;
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        if (request.method == 'POST') return post.future;
        return {
          'ok': true,
          'tasks': [
            {...resumable('a'), 'canResume': !blocked},
          ],
        };
      }),
    );
    await tester.pumpWidget(app(data, drawer: true, reduceMotion: true));
    await tester.pumpAndSettle();
    await tester.tap(find.text('a'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('继续').last);
    await tester.pump();
    blocked = true;
    await tester.pump(const Duration(seconds: 10));
    await tester.pumpAndSettle();
    expect(find.text('继续中…'), findsNothing);
    post.complete(
      http.Response('{"error":"botgroup_task_resume_forbidden"}', 403),
    );
    await tester.pumpAndSettle();
    expect(find.text('权限受限，请先在会话中检查权限与工作目录'), findsOneWidget);
    expect(find.text('打开会话 ↗'), findsOneWidget);
    expect(find.text('跳至原消息'), findsNothing);
    expect(find.text('继续'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('原群缺失不显示无效跳转，汇总重试由服务端决定', (tester) async {
    var reads = 0;
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        if (request.method == 'GET') {
          reads++;
          return {
            'ok': true,
            'tasks': [
              if (reads == 1)
                {...resumable('summary'), 'resumeStrategy': 'retry_synthesis'},
            ],
          };
        }
        return http.Response('{"error":"botgroup_not_found"}', 404);
      }),
    );
    await tester.pumpWidget(app(data, drawer: true));
    await tester.pumpAndSettle();
    expect(find.byTooltip('仅重试汇总'), findsOneWidget);
    await tester.tap(find.text('summary'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('继续').last);
    await tester.pumpAndSettle();
    expect(reads, 2);
    expect(find.text('原会话已不存在，无法继续'), findsOneWidget);
    for (final label in ['继续', '跳至原消息', '标为完成', '仅标看板完成', '忽略', '合并']) {
      expect(find.text(label), findsNothing);
    }
    expect(find.text('打开会话 ↗'), findsNothing);
    expect(find.text('查看会话 ↗'), findsNothing);
    expect(find.byTooltip('关闭详情'), findsOneWidget);
    await tester.tap(find.byTooltip('关闭详情'));
    await tester.pumpAndSettle();
    expect(find.text('原会话已不存在，无法继续'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('宽屏顶栏标题与操作组两端对齐', (tester) async {
    await tester.binding.setSurfaceSize(const Size(1200, 700));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final data = DesktopData(endpoint, api: mock((request) => board('对齐')));
    await tester.pumpWidget(app(data, width: 1200));
    await tester.pumpAndSettle();
    final title = tester.getCenter(find.text('任务看板').first);
    final refresh = tester.getCenter(find.byTooltip('刷新任务看板'));
    expect(refresh.dx, greaterThan(title.dx));
    expect(refresh.dx, greaterThan(1000));
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('宽屏单列超过一屏仍可滚动且不产生 Flex 溢出', (tester) async {
    final data = DesktopData(
      endpoint,
      api: mock(
        (request) => {
          'ok': true,
          'tasks': [
            for (var index = 0; index < 25; index++) row('长列表任务$index'),
          ],
        },
      ),
    );
    await tester.pumpWidget(app(data));
    await tester.pumpAndSettle();
    expect(find.text('长列表任务24'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('第 5 秒点击撤销只写一次，重复调用同一回调无效', (tester) async {
    final actions = <String>[];
    await tester.pumpWidget(app(undoData(actions)));
    await tester.pumpAndSettle();
    final stale = await markDone(tester);
    await tester.pump(const Duration(seconds: 5));
    await tester.tap(find.text('撤销'));
    await tester.pumpAndSettle();
    stale();
    await tester.pumpAndSettle();
    expect(actions, ['mark_done', 'reopen']);
    expect(find.text('撤销'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('第 6 秒退场期间即失效，第 7 秒入口消失，第 30 秒无撤销请求', (tester) async {
    final actions = <String>[];
    await tester.pumpWidget(app(undoData(actions)));
    await tester.pumpAndSettle();
    final stale = await markDone(tester);
    for (var second = 1; second <= 30; second++) {
      await tester.pump(const Duration(seconds: 1));
      if (second == 5) expect(find.text('撤销'), findsOneWidget);
      if (second == 6 || second == 30) stale();
      await tester.pump();
      if (second >= 7) expect(find.text('撤销'), findsNothing);
    }
    expect(actions, ['mark_done']);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('切换时间范围立即清条并拒绝旧回调', (tester) async {
    final actions = <String>[];
    await tester.pumpWidget(app(undoData(actions)));
    await tester.pumpAndSettle();
    final stale = await markDone(tester);
    await tester.tap(find.text('近 7 天'));
    stale();
    await tester.pumpAndSettle();
    expect(find.text('撤销'), findsNothing);
    expect(actions, ['mark_done']);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('连续操作只保留最新撤销，上一轮到期不影响新入口', (tester) async {
    final actions = <String>[];
    await tester.pumpWidget(app(undoData(actions)));
    await tester.pumpAndSettle();
    final stale = await markDone(tester);
    await tester.pump(const Duration(seconds: 3));
    await markDone(tester);
    stale();
    await tester.pump(const Duration(seconds: 3));
    expect(actions, ['mark_done', 'mark_done']);
    await tester.tap(find.text('撤销'));
    await tester.pumpAndSettle();
    expect(actions, ['mark_done', 'mark_done', 'reopen']);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('切换数据源与离开看板清除旧提示和写权限', (tester) async {
    final actions = <String>[];
    await tester.pumpWidget(app(undoData(actions)));
    await tester.pumpAndSettle();
    final oldSource = await markDone(tester);
    await tester.pumpWidget(app(undoData(actions)));
    await tester.pumpAndSettle();
    oldSource();
    expect(find.text('撤销'), findsNothing);
    final oldPage = await markDone(tester);
    await tester.pumpWidget(
      const MaterialApp(home: Scaffold(body: SizedBox.shrink())),
    );
    await tester.pumpAndSettle();
    oldPage();
    await tester.pump();
    expect(find.text('撤销'), findsNothing);
    expect(actions, ['mark_done', 'mark_done']);
  });

  testWidgets('窄屏群快筛前三项直出，更多群和全部切换正确', (tester) async {
    await tester.binding.setSurfaceSize(const Size(420, 620));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        final group = request.url.queryParameters['groupId'];
        return {
          'ok': true,
          'tasks': [row('任务${group ?? '所有'}', group: group ?? 'g')],
          'groups': [
            for (var index = 1; index <= 4; index++)
              {'groupId': '$index', 'name': '群$index', 'attentionCount': 1},
          ],
        };
      }),
    );
    await tester.pumpWidget(app(data));
    await tester.pumpAndSettle();
    expect(find.text('群3'), findsOneWidget);
    expect(find.text('群4'), findsNothing);
    await tester.tap(find.text('更多群'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('群4'));
    await tester.pumpAndSettle();
    expect(find.text('任务4'), findsOneWidget);
    await tester.tap(find.text('全部'));
    await tester.pumpAndSettle();
    expect(find.text('任务所有'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('撤销恢复服务端返回的原覆盖状态', (tester) async {
    final actions = <String>[];
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        if (request.method != 'PATCH') return board('a');
        actions.add(jsonDecode(request.body)['action'] as String);
        return {
          'ok': true,
          'previousOverrides': {
            'a': {'status': 'ignored'},
          },
        };
      }),
    );
    await tester.pumpWidget(app(data));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('标为完成'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('撤销'));
    await tester.pumpAndSettle();
    expect(actions, ['mark_done', 'ignore']);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('详情合并分支后刷新，移出分支只传被选任务', (tester) async {
    var merged = false;
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        if (request.method == 'POST') {
          expect(jsonDecode(request.body), {
            'primaryTaskId': '主需求',
            'secondaryTaskId': '分支',
          });
          merged = true;
          return {'ok': true};
        }
        if (request.method == 'DELETE') {
          expect(request.url.queryParameters['taskId'], '分支');
          merged = false;
          return {'ok': true};
        }
        return {
          'ok': true,
          'tasks': [
            for (final title in ['主需求', '分支'])
              {...row(title), if (merged) 'mergeGroupId': 'm'},
          ],
          'mergeGroups': [
            if (merged)
              {
                'id': 'm',
                'groupId': 'g',
                'primaryTaskId': '主需求',
                'secondaryTaskIds': ['分支'],
              },
          ],
        };
      }),
    );
    await tester.pumpWidget(app(data));
    await tester.pumpAndSettle();
    await tester.tap(find.text('分支'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('合并'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('主需求').last);
    await tester.pumpAndSettle();
    expect(merged, isTrue);
    await tester.tap(find.text('主需求'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('移出分支'));
    await tester.pumpAndSettle();
    expect(merged, isFalse);
    await tester.pumpWidget(const SizedBox.shrink());
  });
  test('五条真实路由、上限、状态请求体与跨群拦截', () async {
    final calls = <String>[];
    final api = mock((request) {
      calls.add('${request.method} ${request.url.path}');
      if (request.url.path.endsWith('/badge')) {
        return {
          'ok': true,
          'byGroup': {
            'g': {'attentionCount': 2},
          },
        };
      }
      if (request.method == 'GET') {
        expect(request.url.queryParameters, {
          'range': 'open',
          'groupId': 'g',
          'limitPerColumn': '100',
          'includeIgnored': '1',
        });
        return board('a');
      }
      if (request.method == 'PATCH') {
        expect(jsonDecode(request.body), {
          'action': 'mark_done',
          'applyToMergeGroup': true,
        });
      }
      if (request.method == 'POST') {
        expect(jsonDecode(request.body)['secondaryTaskId'], 'b');
      }
      if (request.method == 'DELETE') {
        expect(request.url.queryParameters['taskId'], 'b');
      }
      return {'ok': true};
    });
    final primary = (await api.getTaskBoard(
      endpoint,
      range: TaskBoardRange.open,
      groupId: 'g',
      limitPerColumn: 500,
      includeIgnored: true,
    )).tasks.single;
    expect((await api.getTaskBoardBadge(endpoint)).byGroup['g']!.attention, 2);
    await api.mutateTaskBoardTask(endpoint, primary, TaskAction.markDone);
    await expectLater(
      api.createTaskBoardMerge(
        endpoint,
        primary: primary,
        secondary: BoardTask.fromJson(row('b', group: 'other')),
      ),
      throwsA(isA<GatewayApiException>()),
    );
    await api.createTaskBoardMerge(
      endpoint,
      primary: primary,
      secondary: BoardTask.fromJson(row('b')),
    );
    await api.deleteTaskBoardMerge(
      endpoint,
      BoardMerge.fromJson({'id': 'm', 'groupId': 'g'}),
      taskId: 'b',
    );
    expect(calls, [
      'GET /botgroups/task-board',
      'GET /botgroups/task-board/badge',
      'PATCH /botgroups/g/task-board/tasks/a',
      'POST /botgroups/g/task-board/merges',
      'DELETE /botgroups/g/task-board/merges/m',
    ]);
  });
  testWidgets('切换范围丢弃迟到请求，后台和离页不轮询', (tester) async {
    final first = Completer<Object>();
    var calls = 0;
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        calls++;
        return calls == 1
            ? first.future
            : board(request.url.queryParameters['range']!);
      }),
    );
    await tester.pumpWidget(app(data));
    await tester.tap(find.text('近 7 天'));
    await tester.pump();
    await tester.pump();
    first.complete(board('旧数据'));
    await tester.pumpAndSettle();
    expect(find.text('7d'), findsOneWidget);
    expect(find.text('旧数据'), findsNothing);
    await tester.pumpWidget(app(data, foreground: false));
    await tester.pump(const Duration(seconds: 30));
    expect(calls, 2);
    await tester.pumpWidget(app(data));
    await tester.pump();
    await tester.pump(const Duration(seconds: 10));
    expect(calls, 4);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(seconds: 20));
    expect(calls, 4);
  });
  testWidgets('单群窄抽屉过滤其他群，折叠后恢复，详情定位原消息', (tester) async {
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        expect(request.url.queryParameters['limitPerColumn'], '30');
        expect(request.url.queryParameters['groupId'], 'g');
        return {
          'ok': true,
          'tasks': [row('需求一'), row('其他群', group: 'other')],
        };
      }),
    );
    (String, int)? target;
    await tester.pumpWidget(
      app(data, drawer: true, jump: (id, seq) => target = (id, seq)),
    );
    await tester.pumpAndSettle();
    expect(find.text('其他群'), findsNothing);
    await tester.tap(find.text('待关注').first);
    await tester.pumpAndSettle();
    expect(find.text('需求一'), findsNothing);
    await tester.tap(find.text('待关注').first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('需求一'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('跳至原消息'));
    await tester.pumpAndSettle();
    expect(target, ('g', 42));
    await tester.pumpWidget(const SizedBox.shrink());
  });
  testWidgets('流向与看板可切换，连续写入只发一次，失败保留原卡片', (tester) async {
    final pending = Completer<Object>();
    var count = 0;
    final data = DesktopData(
      endpoint,
      api: mock((request) {
        if (request.method == 'PATCH') {
          count++;
          return pending.future;
        }
        return board('需求一');
      }),
    );
    await tester.pumpWidget(app(data));
    await tester.pumpAndSettle();
    await tester.tap(find.text('流向'));
    await tester.pumpAndSettle();
    expect(find.text('战牛'), findsOneWidget);
    await tester.tap(find.text('看板'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('标为完成'));
    await tester.pump();
    await tester.tap(find.byTooltip('标为完成'));
    await tester.pump();
    expect(count, 1);
    pending.complete({'ok': false});
    await tester.pumpAndSettle();
    expect(find.text('需求一'), findsOneWidget);
    expect(find.text('重试'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
