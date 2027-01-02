import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/gateway_namespace.dart';
import 'package:remote_vibecoding_mobile/models/last_active_main_target.dart';
import 'package:remote_vibecoding_mobile/models/remote_session.dart';
import 'package:remote_vibecoding_mobile/screens/app_shell.dart';
import 'package:remote_vibecoding_mobile/screens/botgroup_detail_screen.dart';
import 'package:remote_vibecoding_mobile/screens/sessions_screen.dart';
import 'package:remote_vibecoding_mobile/screens/taskbot_detail_screen.dart';
import 'package:remote_vibecoding_mobile/services/gateway_namespace_repository.dart';
import 'package:remote_vibecoding_mobile/services/local_storage_service.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/widgets/session_conversation_pane.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'last_active_main_target_fixture.dart';

RemoteSessionModel _buildSession(String id, String title) => RemoteSessionModel(
  id: id,
  provider: 'codex',
  title: title,
  workspacePath: '/data/project',
  status: 'completed',
  command: 'codex',
  args: const [],
  prompt: title,
  createdAt: '2026-12-06T08:00:00.000Z',
  lastUpdatedAt: '2026-12-06T08:00:00.000Z',
);

Future<void> _waitFor(WidgetTester tester, bool Function() ready) async {
  for (var i = 0; i < 120; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 15)),
    );
    await tester.pump(const Duration(milliseconds: 16));
    if (ready()) {
      // 详情首帧之后还会发起回环 HTTP 请求，切换空间前让请求完成握手。
      for (var i = 0; i < 5; i++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 15)));
        await tester.pump(const Duration(milliseconds: 16));
      }
      return;
    }
  }
  expect(ready(), isTrue, reason: '页面未在预期时间内收敛到目标状态');
}

class _MainTargetFixture {
  _MainTargetFixture(this._server);

  final HttpServer _server;
  List<Map<String, dynamic>> sessions = [
    {
      'id': 'session-1',
      'provider': 'codex',
      'title': '会话一',
      'workspacePath': '/data/project',
      'status': 'completed',
      'command': 'codex',
      'args': <String>[],
      'prompt': '会话一',
      'createdAt': '2026-12-06T08:00:00.000Z',
      'lastUpdatedAt': '2026-12-06T08:00:00.000Z',
    },
  ];
  List<Map<String, dynamic>> bots = [
    {
      'id': 'bot-1',
      'name': '智能体 Alpha',
      'description': '研发助手',
      'avatar': {'mascot': 'orca', 'accessory': 'hardhat', 'palette': 'ocean'},
      'provider': 'codex',
      'model': 'gpt-5.4',
      'stats': {'totalTasks': 0, 'activeTasks': 0, 'awaitingConfirmation': 0},
    },
  ];
  List<Map<String, dynamic>> groups = [
    {
      'id': 'group-1',
      'name': '核心设计群',
      'description': '多 Agent 协作',
      'members': <Map<String, dynamic>>[],
      'stats': {'messageCount': 0, 'latestSeq': 0},
    },
  ];

  String get baseUrl => 'http://127.0.0.1:${_server.port}';

  static Future<_MainTargetFixture> start() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final fixture = _MainTargetFixture(server);
    server.listen((req) async {
      final path = req.uri.path;
      if (path.endsWith('/stream')) {
        req.response.statusCode = HttpStatus.noContent;
        await req.response.close();
        return;
      }
      req.response.headers.contentType = ContentType.json;
      if (path == '/sessions') {
        req.response.write(
          jsonEncode({
            'items': fixture.sessions,
            'hasMore': false,
            'nextCursor': null,
          }),
        );
      } else if (path == '/sessions/session-1') {
        final found = fixture.sessions
            .where((s) => s['id'] == 'session-1')
            .firstOrNull;
        if (found == null) {
          req.response.statusCode = 404;
          req.response.write(jsonEncode({'error': 'not found'}));
        } else {
          req.response.write(
            jsonEncode({'session': found, 'events': const []}),
          );
        }
      } else if (path == '/taskbots') {
        req.response.write(jsonEncode({'bots': fixture.bots}));
      } else if (path == '/taskbots/bot-1/chat') {
        req.response.write(
          jsonEncode({
            'bot':
                fixture.bots.firstOrNull ??
                {'id': 'bot-1', 'name': '智能体 Alpha'},
            'thread': {
              'id': 'primary',
              'botId': 'bot-1',
              'title': 'bot-1',
              'status': 'idle',
              'messages': const [],
            },
            'messagePage': {'hasMore': false},
            'tasks': const [],
            'shouldPoll': false,
          }),
        );
      } else if (path == '/botgroups') {
        req.response.write(jsonEncode({'groups': fixture.groups}));
      } else if (path == '/botgroups/group-1/messages' || path == '/botgroups/group-1/timeline') {
        req.response.write(
          jsonEncode({
            'group':
                fixture.groups.firstOrNull ??
                {'id': 'group-1', 'name': '核心设计群'},
            'messages': const [],
            'hasMore': false,
          }),
        );
      } else if (path == '/botgroups/group-1/activity') {
        req.response.write(jsonEncode({'activities': const []}));
      } else if (path == '/botgroups/group-1/schedules') {
        req.response.write(jsonEncode({'schedules': const []}));
      } else if (path == '/workspace-roots') {
        req.response.write(
          jsonEncode({
            'roots': ['/data/project'],
          }),
        );
      } else if (path == '/runtime-models') {
        req.response.write(jsonEncode({'providers': const []}));
      } else if (path == '/sessions/assistant/capabilities') {
        req.response.write(jsonEncode({'supported': false}));
      } else if (path == '/usage/dashboard') {
        req.response.write(
          jsonEncode({
            'period': 'today',
            'totalTokens': 0,
            'sessionCount': 0,
            'breakdown': const [],
            'series': const [],
          }),
        );
      } else {
        req.response.write(jsonEncode({}));
      }
      await req.response.close();
    });
    return fixture;
  }

  Future<void> close() => _server.close(force: true);
}

void main() {
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
  });
  testWidgets('冷启动直达上次停留的智能体或协作群且不闪烁会话页，多空间互不串扰', (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMessageHandler(
          'dev.flutter.pigeon.wakelock_plus_platform_interface.WakelockPlusApi.toggle',
          (_) async =>
              const StandardMessageCodec().encodeMessage(<Object?>[null]),
        );

    final previousOverrides = HttpOverrides.current;
    HttpOverrides.global = null;
    final fixture = await tester.runAsync(_MainTargetFixture.start);
    try {
      final storage = LocalStorageService();
      final repo = GatewayNamespaceRepository(
        localStorageService: storage,
        clearNamespaceImageCache: (_) async {},
      );
      final nsBot = GatewayNamespace(
        id: 'ns-bot',
        name: '智能体空间',
        config: AuthConfig(
          baseUrl: fixture!.baseUrl,
          username: 'tester',
          token: 'tk',
          connectionMode: GatewayConnectionMode.primaryOnly,
        ),
      );
      final nsGroup = GatewayNamespace(
        id: 'ns-group',
        name: '协作群空间',
        config: AuthConfig(
          baseUrl: fixture.baseUrl,
          username: 'tester',
          token: 'tk',
          connectionMode: GatewayConnectionMode.primaryOnly,
        ),
      );
      final nsSession = GatewayNamespace(
        id: 'ns-session',
        name: '会话空间',
        config: AuthConfig(
          baseUrl: fixture.baseUrl,
          username: 'tester',
          token: 'tk',
          connectionMode: GatewayConnectionMode.primaryOnly,
        ),
      );

      await storage.saveLastActiveMainTarget(
        nsBot.id,
        LastActiveMainTarget.taskbot(buildTargetBot('bot-1', '智能体 Alpha')),
      );
      await storage.saveLastActiveMainTarget(
        nsGroup.id,
        LastActiveMainTarget.botgroup(buildTargetGroup('group-1', '核心设计群')),
      );
      // 模拟超过 2 小时前的历史会话记忆（不设超时失效）
      await storage.saveCachedSessionList(
        nsSession.config,
        namespaceId: nsSession.id,
        sessions: [_buildSession('session-1', '历史会话')],
        selectedSessionId: 'session-1',
        lastInteractionAt: DateTime.now().subtract(const Duration(days: 3)),
      );
      await storage.saveLastActiveMainTarget(
        nsSession.id,
        LastActiveMainTarget.session('session-1'),
      );

      var sawConversationPaneBeforeBot = false;
      var activeNs = nsBot;
      String? reqSessionId;
      String reqKind = 'session';
      var reqSeq = 0;
      late StateSetter refresh;

      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: StatefulBuilder(
            builder: (context, setState) {
              refresh = setState;
              return SessionsScreen(
                namespace: activeNs,
                namespaceRepository: repo,
                storageService: storage,
                onNamespaceChanged: (_) {},
                requestedSessionId: reqSessionId,
                requestedTargetKind: reqKind,
                requestedSessionRequestId: reqSeq,
              );
            },
          ),
        ),
      );

      await _waitFor(tester, () {
        if (find.byType(SessionConversationPane).evaluate().isNotEmpty) {
          sawConversationPaneBeforeBot = true;
        }
        return find.byType(TaskBotDetailScreen).evaluate().isNotEmpty;
      });
      expect(sawConversationPaneBeforeBot, isFalse);
      expect(find.text('智能体 Alpha'), findsWidgets);

      // 切换到协作群空间 -> 恢复协作群视图
      refresh(() {
        activeNs = nsGroup;
      });
      await _waitFor(
        tester,
        () => find.byType(BotGroupDetailScreen).evaluate().isNotEmpty,
      );
      expect(find.text('核心设计群'), findsWidgets);

      // 切换到会话空间 -> 超过 2 小时仍恢复历史会话
      refresh(() {
        activeNs = nsSession;
      });
      await _waitFor(
        tester,
        () => find.byType(SessionConversationPane).evaluate().isNotEmpty,
      );

      // 显式深链请求优先覆盖记忆的协作群视图
      refresh(() {
        activeNs = nsGroup;
        reqSessionId = 'session-1';
        reqKind = 'session';
        reqSeq = 1;
      });
      await _waitFor(
        tester,
        () => find.byType(SessionConversationPane).evaluate().isNotEmpty,
      );

      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(milliseconds: 300));
    } finally {
      await tester.runAsync(fixture!.close);
      for (var i = 0; i < 3; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 30)),
        );
        await tester.pump(const Duration(seconds: 11));
      }
      HttpOverrides.global = previousOverrides;
    }
  });

  testWidgets('记住的智能体或协作群被服务端删除后静默回退默认会话并清理失效记录', (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMessageHandler(
          'dev.flutter.pigeon.wakelock_plus_platform_interface.WakelockPlusApi.toggle',
          (_) async =>
              const StandardMessageCodec().encodeMessage(<Object?>[null]),
        );

    final previousOverrides = HttpOverrides.current;
    HttpOverrides.global = null;
    final fixture = await tester.runAsync(_MainTargetFixture.start);
    fixture!.bots = const [];
    fixture.sessions = [
      {...fixture.sessions.first, 'status': 'running'},
    ];
    try {
      final storage = LocalStorageService();
      final repo = GatewayNamespaceRepository(
        localStorageService: storage,
        clearNamespaceImageCache: (_) async {},
      );
      final ns = GatewayNamespace(
        id: 'ns-deleted-bot',
        name: '回退空间',
        config: AuthConfig(
          baseUrl: fixture.baseUrl,
          username: 'tester',
          token: 'tk',
          connectionMode: GatewayConnectionMode.primaryOnly,
        ),
      );
      await storage.saveLastActiveMainTarget(
        ns.id,
        LastActiveMainTarget.taskbot(buildTargetBot('bot-deleted', '已删除助手')),
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: SessionsScreen(
            namespace: ns,
            namespaceRepository: repo,
            storageService: storage,
            onNamespaceChanged: (_) {},
          ),
        ),
      );

      await _waitFor(
        tester,
        () => find.byType(SessionConversationPane).evaluate().isNotEmpty,
      );
      final afterFallback = await storage.loadLastActiveMainTarget(ns.id);
      expect(afterFallback?.kind, isNot(LastActiveMainTargetKind.taskbot));

      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(milliseconds: 300));
    } finally {
      await tester.runAsync(fixture.close);
      for (var i = 0; i < 3; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 30)),
        );
        await tester.pump(const Duration(seconds: 11));
      }
      HttpOverrides.global = previousOverrides;
    }
  });

  testWidgets('AppShell 冷启动直达记忆的协作群，全过程零 sessions-home-loading 闪烁', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMessageHandler(
          'dev.flutter.pigeon.wakelock_plus_platform_interface.WakelockPlusApi.toggle',
          (_) async =>
              const StandardMessageCodec().encodeMessage(<Object?>[null]),
        );

    final previousOverrides = HttpOverrides.current;
    HttpOverrides.global = null;
    final fixture = await tester.runAsync(_MainTargetFixture.start);
    try {
      final storage = LocalStorageService();
      final repo = GatewayNamespaceRepository(
        localStorageService: storage,
        clearNamespaceImageCache: (_) async {},
      );
      // 空间初始化会触发平台小组件刷新，在真实异步环境中等待回执。
      final ns = (await tester.runAsync(
        () => repo.createInitial(
          AuthConfig(
            baseUrl: fixture!.baseUrl,
            username: 'tester',
            token: 'tk',
            connectionMode: GatewayConnectionMode.primaryOnly,
          ),
          name: '直达群空间',
        ),
      ))!;
      await storage.saveLastActiveMainTarget(
        ns.id,
        LastActiveMainTarget.botgroup(buildTargetGroup('group-1', '核心设计群')),
      );

      var sawSessionsLoading = false;
      var sawConversationPane = false;
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: AppShell(storageService: storage, namespaceRepository: repo),
        ),
      );

      await _waitFor(tester, () {
        if (find
            .byKey(const ValueKey('sessions-home-loading'))
            .evaluate()
            .isNotEmpty) {
          sawSessionsLoading = true;
        }
        if (find.byType(SessionConversationPane).evaluate().isNotEmpty) {
          sawConversationPane = true;
        }
        return find.byType(BotGroupDetailScreen).evaluate().isNotEmpty;
      });

      expect(sawSessionsLoading, isFalse);
      expect(sawConversationPane, isFalse);
      expect(find.text('核心设计群'), findsWidgets);

      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(milliseconds: 300));
    } finally {
      await tester.runAsync(fixture!.close);
      for (var i = 0; i < 3; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 30)),
        );
        await tester.pump(const Duration(seconds: 11));
      }
      HttpOverrides.global = previousOverrides;
    }
  });
}
