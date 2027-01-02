// 当前桌面 app 通过 rcodex_protocol 间接提供测试 HTTP 客户端，根 pubspec 已冻结。
// ignore_for_file: depend_on_referenced_packages

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rcodex_desktop/gateway/desktop_data.dart';
import 'package:rcodex_desktop/views/desktop_conversation.dart';
import 'package:rcodex_desktop/views/desktop_conversation_activity.dart';
import 'package:rcodex_desktop/views/desktop_taskbots_view.dart';
import 'package:rcodex_desktop/views/desktop_workspace_parts.dart';
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_http_etag_cache.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

const _config = AuthConfig(
  baseUrl: 'http://127.0.0.1:8787',
  username: 'tester',
  token: 'token',
);

Map<String, dynamic> _inputJson({
  required String id,
  required String sessionId,
  required String questionText,
  required String optionId,
  required String optionLabel,
}) {
  return {
    'id': id,
    'sessionId': sessionId,
    'status': 'pending',
    'summary': '请确认下一步策略',
    'createdAt': '2026-12-14T10:00:00Z',
    'questions': [
      {
        'id': 'q1',
        'header': '选择策略',
        'question': questionText,
        'isOther': false,
        'isSecret': false,
        'options': [
          {'id': optionId, 'label': optionLabel, 'description': '按既定方案继续执行'},
        ],
      },
    ],
  };
}

void main() {
  testWidgets('小助手缺失审批详情时显示同步条，到账后显示人工接管和原始理由', (tester) async {
    tester.view.physicalSize = const Size(1440, 960);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    var ready = false;
    final client = MockClient((request) async {
      final response = switch (request.url.path) {
        '/taskbots' => {
          'bots': [
            {'id': 'bot-1', 'name': '智能体', 'enabled': true},
          ],
        },
        '/taskbots/bot-1/chat' => {
          'thread': {
            'id': 'thread-1',
            'botId': 'bot-1',
            'status': 'waiting_approval',
            'messages': [],
            if (ready)
              'pendingApproval': {
                'approvalId': 'approval-1',
                'sessionId': 'session-1',
                'summary': '浏览器任务需要人工接管',
                'reason': '请完成页面确认',
              },
          },
          'activeTasks': [],
        },
        _ => {},
      };
      return http.Response(
        jsonEncode(response),
        200,
        headers: {'content-type': 'application/json'},
      );
    });
    addTearDown(client.close);
    final data = DesktopData(
      _config,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );
    await tester.pumpWidget(
      MaterialApp(
        theme: rcodexDesktopTheme(Brightness.light),
        home: Scaffold(
          body: DesktopTaskBotsView(
            data: data,
            foreground: true,
            onInspect: (_) {},
            onSelect: (_) {},
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(find.text('正在同步审批详情…'), findsOneWidget);
    ready = true;
    await tester.pump(const Duration(seconds: 5));
    await tester.pump();
    expect(find.text('正在同步审批详情…'), findsNothing);
    expect(find.text('请完成页面确认'), findsOneWidget);
    expect(find.text('同意并接管'), findsOneWidget);
    expect(find.text('本会话始终允许'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('会话停留时轮询收到问题，失败保留标签草稿，切换快照保存并恢复', (tester) async {
    tester.view.physicalSize = const Size(1440, 960);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final question = _inputJson(
      id: 'ask-1',
      sessionId: 'session-1',
      questionText: '如何继续？',
      optionId: 'internal-id',
      optionLabel: '按计划继续',
    );
    var pending = false;
    var failLoad = false;
    var reads = 0;
    final submissions = <dynamic>[];
    final client = MockClient((request) async {
      http.Response reply(Object value, [int status = 200]) => http.Response(
        jsonEncode(value),
        status,
        headers: {'content-type': 'application/json'},
      );
      final path = request.url.path;
      if (path.endsWith('/input-requests')) {
        reads++;
        expect(request.url.queryParameters['status'], 'pending');
        if (failLoad) return reply({'message': '暂不可用'}, 503);
        return reply({
          'requests': [if (pending) question],
        });
      }
      if (path.endsWith('/ask-1/resolve')) {
        submissions.add(jsonDecode(request.body)['answers']);
        if (submissions.length == 1) return reply({'message': '答案已过时'}, 409);
        pending = false;
        return reply({
          'request': {...question, 'status': 'submitted'},
        });
      }
      return reply({
        'session': {
          'id': 'session-1',
          'title': '问答',
          'status': 'running',
          'activeTurnId': 't1',
        },
        'items': [],
        'events': [],
        'approvals': [],
      });
    });
    addTearDown(client.close);
    final data = DesktopData(
      _config,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );
    DesktopSessionViewSnapshot? saved;
    Widget page() => MaterialApp(
      theme: rcodexDesktopTheme(Brightness.light),
      home: Scaffold(
        body: DesktopConversation(
          data: data,
          section: DesktopSection.sessions,
          entry: const DesktopEntry(id: 'session-1', title: '问答'),
          foreground: true,
          onInspect: (_) {},
          initialSnapshot:
              saved ?? const DesktopSessionViewSnapshot(messages: []),
          onSnapshotChanged: (_, snapshot) => saved = snapshot,
        ),
      ),
    );
    await tester.pumpWidget(page());
    await tester.pump();
    expect(find.byType(DesktopAskUserCard), findsNothing);
    pending = true;
    await tester.pump(const Duration(seconds: 5));
    await tester.pump();
    expect(reads, greaterThanOrEqualTo(2));
    expect(find.text('如何继续？'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
    expect(saved!.inputRequests.single.id, 'ask-1');
    failLoad = true;
    await tester.pumpWidget(page());
    await tester.pump();
    expect(find.text('如何继续？'), findsOneWidget);
    await tester.tap(find.text('按计划继续'));
    await tester.pump();
    await tester.tap(find.text('提交回答'));
    await tester.pump();
    await tester.pump();
    expect(find.textContaining('答案已过时'), findsOneWidget);
    failLoad = false;
    await tester.pump(const Duration(seconds: 5));
    await tester.pump();
    await tester.tap(find.text('提交回答'));
    await tester.pump();
    await tester.pump();
    expect(
      submissions,
      List.filled(2, {
        'q1': ['按计划继续'],
      }),
    );
    expect(find.byType(DesktopAskUserCard), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(seconds: 11));
  });

  test('协作群角标合并审批、待答和拍板，兼容仅提供 pendingAsk 的网关', () async {
    final client = MockClient(
      (request) async => http.Response(
        jsonEncode({
          'groups': [
            {
              'stats': {
                'pendingApprovalCount': 1,
                'pendingInputCount': 2,
                'pendingAskCount': 3,
                'pendingAsk': true,
              },
            },
            {
              'stats': {'queuedWorkerCount': 1, 'pendingAsk': true},
            },
          ],
        }),
        200,
      ),
    );
    addTearDown(client.close);
    final data = DesktopData(
      _config,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );
    expect(await desktopGroupActivity(data), (pending: 7, running: true));
  });

  testWidgets(
    'DesktopTaskBotsView 渲染并提交 thread.pendingInput 与 activeTasks[].pendingInput（含去重与取消）',
    (tester) async {
      tester.view.physicalSize = const Size(1440, 900);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      var phase = 1;
      final submittedRequests = <({String path, Map<String, dynamic> body})>[];

      final client = MockClient((request) async {
        final path = request.url.path;
        if (path == '/taskbots' && request.method == 'GET') {
          return http.Response(
            jsonEncode({
              'bots': [
                {
                  'id': 'bot-1',
                  'name': '全栈小助手',
                  'description': '自动执行任务',
                  'enabled': true,
                  'runtimeStatus': 'waiting_input',
                  'stats': {'pendingApprovalCount': 2, 'pendingInputCount': 1},
                },
              ],
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        if (path == '/taskbots/bot-1/chat' && request.method == 'GET') {
          final threadInput = phase == 1
              ? _inputJson(
                  id: 'req-thread',
                  sessionId: 'tb:bot-1',
                  questionText: '主对话需要选择部署策略？',
                  optionId: 'canary',
                  optionLabel: '灰度发布',
                )
              : null;
          // 第一阶段在 activeTasks 同时放入相同 id=req-thread 验证去重，只渲染一张卡片；
          // 第二阶段仅保留 task-9 的 pendingInput。
          final taskInput = phase == 1
              ? threadInput
              : _inputJson(
                  id: 'req-task',
                  sessionId: 'task:task-9',
                  questionText: '任务 9 是否允许写入目标目录？',
                  optionId: 'allow_dir',
                  optionLabel: '允许写入',
                );
          return http.Response(
            jsonEncode({
              'thread': {
                'id': 'thread-1',
                'botId': 'bot-1',
                'status': 'waiting_input',
                'messages': [
                  {
                    'id': 'm-user',
                    'role': 'user',
                    'content': '帮我执行上线检查',
                    'createdAt': '2026-12-14T10:00:00Z',
                  },
                ],
                'pendingApprovals': [],
                'pendingInput': threadInput,
              },
              'activeTasks': [
                {
                  'id': 'task-9',
                  'title': '目录权限检查',
                  'status': 'waiting_input',
                  'stage': 'execute',
                  'pendingInput': taskInput,
                },
              ],
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        if (path == '/taskbots/bot-1/chat/inputs/req-thread/resolve' &&
            request.method == 'POST') {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          submittedRequests.add((path: path, body: body));
          phase = 2;
          return http.Response(
            jsonEncode({
              'request': {
                'id': 'req-thread',
                'sessionId': 'tb:bot-1',
                'status': 'resolved',
                'summary': '已提交',
                'createdAt': '2026-12-14T10:00:00Z',
                'questions': [],
              },
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        if (path == '/taskbots/bot-1/tasks/task-9/inputs/req-task/resolve' &&
            request.method == 'POST') {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          submittedRequests.add((path: path, body: body));
          return http.Response(
            jsonEncode({
              'request': {
                'id': 'req-task',
                'sessionId': 'task:task-9',
                'status': 'cancelled',
                'summary': '已取消',
                'createdAt': '2026-12-14T10:00:00Z',
                'questions': [],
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
        _config,
        api: GatewayApi(environment: _TestEnvironment(client)),
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: rcodexDesktopTheme(Brightness.light),
          home: Scaffold(
            body: DesktopTaskBotsView(
              data: data,
              foreground: true,
              onInspect: (_) {},
              onSelect: (_) {},
            ),
          ),
        ),
      );

      // 等待首次列表 + 对话加载完成
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));

      // thread 与 task 拥有相同 id=req-thread，应去重只展示 1 张 DesktopAskUserCard
      expect(find.byType(DesktopAskUserCard), findsOneWidget);
      expect(find.text('主对话需要选择部署策略？'), findsOneWidget);
      expect(find.text('灰度发布'), findsOneWidget);
      expect(find.text('对话'), findsOneWidget);
      expect(find.text('流水'), findsOneWidget);
      expect(tester.getSize(find.byType(DesktopPageHeader)).height, 52);
      expect(find.text('3'), findsOneWidget);

      await tester.tap(find.text('灰度发布'));
      await tester.pump();
      await tester.tap(find.text('提交回答'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));

      expect(submittedRequests, hasLength(1));
      expect(
        submittedRequests.first.path,
        '/taskbots/bot-1/chat/inputs/req-thread/resolve',
      );
      expect(submittedRequests.first.body['answers'], {
        'q1': ['灰度发布'],
      });
      expect(submittedRequests.first.body.containsKey('cancel'), isFalse);

      // phase=2 刷新后应渲染 task-9 的 pendingInput，测试「暂不回答」走 task input 取消路径
      expect(find.byType(DesktopAskUserCard), findsOneWidget);
      expect(find.text('任务 9 是否允许写入目标目录？'), findsOneWidget);
      expect(find.text('允许写入'), findsOneWidget);

      await tester.tap(find.text('忽略提问'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(submittedRequests, hasLength(2));
      expect(
        submittedRequests.last.path,
        '/taskbots/bot-1/tasks/task-9/inputs/req-task/resolve',
      );
      expect(submittedRequests.last.body['cancel'], isTrue);

      // 卸载页面以清理内置轮询与 WS 重连定时器
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    },
  );
}

final class _TestEnvironment extends GatewayApiEnvironment {
  _TestEnvironment(this.httpClient);

  @override
  final http.Client httpClient;

  @override
  final etagCache = GatewayHttpEtagCache();
}
