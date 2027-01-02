import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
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
  void Function(String, int)? jump,
}) => MaterialApp(
  theme: rcodexDesktopTheme(Brightness.light),
  home: Scaffold(
    body: SizedBox(
      width: drawer ? 360 : width,
      child: DesktopTaskBoard(
        data: data,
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

void main() {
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
