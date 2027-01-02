import 'package:remote_vibecoding_mobile/features/style_packs/palette.dart';
import 'package:remote_vibecoding_mobile/di/service_registry.dart';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'package:remote_vibecoding_mobile/models/gateway_namespace.dart';
import 'package:remote_vibecoding_mobile/models/remote_session.dart';
import 'package:remote_vibecoding_mobile/models/taskbot.dart';
import 'package:remote_vibecoding_mobile/screens/sessions_screen.dart';
import 'package:remote_vibecoding_mobile/screens/settings_screen.dart';
import 'package:remote_vibecoding_mobile/screens/token_usage_dashboard_screen.dart';
import 'package:remote_vibecoding_mobile/widgets/session_drawer_floating_header.dart';
import 'package:remote_vibecoding_mobile/services/gateway_namespace_repository.dart';
import 'package:remote_vibecoding_mobile/services/local_storage_service.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/theme/app_window_layout.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_tokens.dart';
import 'package:remote_vibecoding_mobile/widgets/drawer_category_tabs.dart';
import 'package:remote_vibecoding_mobile/widgets/drawer_tab_views.dart';
import 'package:remote_vibecoding_mobile/widgets/gateway_namespace_quick_switch.dart';
import 'package:remote_vibecoding_mobile/widgets/hidden_session_management_controls.dart';
import 'package:remote_vibecoding_mobile/widgets/session_drawer_action_bar.dart';
import 'package:remote_vibecoding_mobile/widgets/taskbots/taskbot_create_sheet.dart';
import 'package:remote_vibecoding_mobile/widgets/token_usage_drawer_summary.dart';

TaskBotModel _makeBot(
  String id, {
  bool enabled = true,
  int awaiting = 0,
  int active = 0,
  String? updatedAt,
}) {
  return TaskBotModel.fromJson({
    'id': id,
    'name': 'Bot-$id',
    'provider': 'codex',
    'enabled': enabled,
    'updatedAt': ?updatedAt,
    'stats': {
      'awaitingConfirmation': awaiting,
      'activeTasks': active,
    },
  });
}

BotGroupModel _makeGroup(
  String id, {
  bool pendingAsk = false,
  int pendingApprovalCount = 0,
  int activeWorkerCount = 0,
  String? lastMessageAt,
}) {
  return BotGroupModel.fromJson({
    'id': id,
    'name': 'Group-$id',
    'stats': {
      'pendingAsk': pendingAsk,
      'pendingApprovalCount': pendingApprovalCount,
      'activeWorkerCount': activeWorkerCount,
      'lastMessageAt': ?lastMessageAt,
    },
  });
}

RemoteSessionModel _makeSession(
  String id, {
  String status = 'completed',
  bool isHidden = false,
}) {
  return RemoteSessionModel.fromJson({
    'id': id,
    'title': 'Session-$id',
    'provider': 'codex',
    'sessionType': 'assistant',
    'workspacePath': '',
    'status': status,
    if (isHidden) 'hiddenAt': '2026-12-13T07:30:00Z',
    'createdAt': '2026-12-13T08:00:00Z',
    'lastUpdatedAt': '2026-12-13T09:00:00Z',
  });
}

Future<void> _waitFor(WidgetTester tester, bool Function() ready) async {
  for (var i = 0; i < 120; i += 1) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 15)),
    );
    await tester.pump(const Duration(milliseconds: 16));
    if (ready()) return;
  }
  expect(ready(), isTrue, reason: 'timed out waiting for expected UI state');
}

class _DrawerTestFixture {
  _DrawerTestFixture._(this.server, this.port);

  final HttpServer server;
  final int port;
  String get baseUrl => 'http://127.0.0.1:$port';

  final List<Map<String, dynamic>> sessions = [
    {
      'id': 'sess-1',
      'title': '会话甲',
      'displayName': '会话甲',
      'prompt': '会话甲',
      'provider': 'codex',
      'sessionType': 'assistant',
      'workspacePath': '',
      'status': 'completed',
      'createdAt': '2026-12-13T08:00:00Z',
      'lastUpdatedAt': '2026-12-13T10:00:00Z',
    },
    {
      'id': 'sess-hidden',
      'title': '隐藏会话',
      'displayName': '隐藏会话',
      'prompt': '隐藏会话',
      'provider': 'codex',
      'sessionType': 'assistant',
      'workspacePath': '',
      'status': 'completed',
      'hiddenAt': '2026-12-13T07:30:00Z',
      'createdAt': '2026-12-13T07:00:00Z',
      'lastUpdatedAt': '2026-12-13T07:30:00Z',
    },
  ];

  // 7 条智能体（超过旧版前 5 条截断限制）
  final List<Map<String, dynamic>> taskBots = [
    for (var i = 1; i <= 7; i += 1)
      {
        'id': 'bot-$i',
        'name': '智能体 $i 号',
        'provider': 'codex',
        'enabled': true,
        'updatedAt': '2026-12-13T10:0$i:00Z',
        'stats': {
          'awaitingConfirmation': i == 1 ? 1 : 0,
          'activeTasks': i == 2 ? 1 : 0,
        },
      },
  ];

  // 6 个协作群（超过旧版前 4 条截断限制）
  final List<Map<String, dynamic>> botGroups = [
    for (var i = 1; i <= 6; i += 1)
      {
        'id': 'group-$i',
        'name': '协作群 $i 组',
        'enabled': true,
        'stats': {
          'pendingAsk': i == 1,
          'pendingApprovalCount': 0,
          'activeWorkerCount': i == 2 ? 2 : 0,
          'lastMessageAt': '2026-12-13T10:0$i:00Z',
        },
      },
  ];

  static Future<_DrawerTestFixture> start() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final fixture = _DrawerTestFixture._(server, server.port);
    server.listen(fixture._handle);
    return fixture;
  }

  Future<void> close() async {
    await server.close(force: true);
  }

  Future<void> _handle(HttpRequest request) async {
    final path = request.uri.path;
    final visibility = request.uri.queryParameters['visibility'];
    dynamic body = <String, dynamic>{};

    if (path == '/sessions') {
      final list = visibility == 'hidden'
          ? sessions.where((s) => s['hiddenAt'] != null).toList()
          : sessions.where((s) => s['hiddenAt'] == null).toList();
      body = {
        'items': list,
        'hasMore': false,
        'nextCursor': null,
      };
    } else if (path == '/taskbots/bot-7/pin') {
      body = {'ok': true, 'bot': {...taskBots.last, 'pinned': true}};
    } else if (path == '/taskbots/bot-7/unpin') {
      body = {'error': 'failed'};
    } else if (path == '/taskbots') {
      body = {'bots': taskBots};
    } else if (path == '/botgroups') {
      body = {'groups': botGroups};
    } else if (path.startsWith('/taskbots/') && path.endsWith('/chat')) {
      body = {'bot': taskBots.first, 'messages': [], 'tasks': []};
    } else if (path.startsWith('/botgroups/') && path.endsWith('/timeline')) {
      body = {
        'group': botGroups.first,
        'messages': [],
        'latestSeq': 0,
        'hasMore': false,
        'liveActivities': [],
      };
    } else if (path == '/usage/today' || path.startsWith('/usage')) {
      body = {
        'period': 'today',
        'totalTokens': 1230000,
        'comparisonPercent': -5.0,
        'estimatedCost': {
          'currency': 'USD',
          'amount': 0.85,
          'cacheSavedAmount': 0.1,
          'pricingSource': 'builtin',
          'matchedTokenPercent': 100.0,
        },
        'breakdown': <String, dynamic>{},
      };
    } else if (path == '/providers') {
      body = {
        'providers': [
          {
            'id': 'provider-a',
            'type': 'openai-compatible',
            'sessionProvider': 'codex',
            'displayName': 'Fixture Provider',
            'enabled': true,
            'hasApiKey': true,
            'models': ['model-a'],
            'defaultModel': 'model-a',
            'modelsSource': 'manual',
          },
        ],
      };
    } else if (path == '/models') {
      body = {
        'providers': [
          {
            'provider': 'codex',
            'providerConfigId': 'provider-a',
            'label': 'Fixture Provider',
            'defaultModel': 'model-a',
            'models': [
              {'id': 'model-a', 'label': 'Model A', 'source': 'codex'},
            ],
          },
        ],
      };
    } else if (path == '/filesystem/roots') {
      body = {
        'roots': ['/fixture'],
        'defaultRoot': '/fixture',
      };
    } else if (RegExp(r'^/sessions/[^/]+$').hasMatch(path)) {
      final id = path.split('/').last;
      final match = sessions.firstWhere(
        (s) => s['id'] == id,
        orElse: () => sessions.first,
      );
      body = {'session': match};
    } else if (path.endsWith('/events')) {
      body = {'events': [], 'hasMore': false, 'nextBefore': null};
    } else if (path.endsWith('/timeline')) {
      body = {'items': [], 'hasMore': false, 'nextBefore': null};
    } else if (path.endsWith('/agent-presets')) {
      body = {'presets': []};
    }

    request.response.persistentConnection = false;
    request.response.statusCode = path == '/taskbots/bot-7/unpin' ? 500 : 200;
    request.response.headers.contentType = ContentType.json;
    request.response.write(jsonEncode(body));
    await request.response.close();
  }
}

void main() {
  test('抽屉选中项在亮暗主题下均使用独立纸面色', () {
    for (final theme in [
      AppThemeFactory.warmPaper(),
      AppThemeFactory.developerDark(),
      AppThemeFactory.warmCharcoal(),
      AppThemeFactory.professionalLight(),
      for (final pack in officialPacks)
        for (final base in [
          AppThemeFactory.warmPaper(),
          AppThemeFactory.warmCharcoal(),
        ])
          applyPack(base, pack),
    ]) {
      final tokens = theme.extension<AppThemeTokens>()!;
      final active = tokens.drawerTile(true, tokens.drawerEnd);
      final idle = tokens.drawerTile(false, tokens.drawerEnd);
      expect(tokens.drawerEnd, tokens.pageBackgroundAlt);
      expect(
        (tokens.drawerCanvas(const SizedBox()) as ColoredBox).color,
        tokens.pageBackgroundAlt,
      );
      expect(
        tokens.drawerGlass,
        tokens.night ? tokens.surfaceRaised : tokens.surface,
      );
      expect(active.border, isNull);
      expect(idle.border, isNull);
      expect(
        contrast(tokens.textPrimary, tokens.paper),
        greaterThanOrEqualTo(4.5),
      );
      expect(active.color, tokens.paper);
      expect(active.color, isNot(idle.color));
      expect(active.boxShadow, tokens.night ? isNull : isNotEmpty);
    }
  });

  group('抽屉三段 Tab 落位、互斥提醒点与排序纯逻辑', () {
    test('resolveContextDrawerTab 跟随当前主视图自动落位', () {
      expect(resolveContextDrawerTab(), DrawerCategoryTab.sessions);
      expect(
        resolveContextDrawerTab(selectedTaskBot: _makeBot('b1')),
        DrawerCategoryTab.taskbots,
      );
      expect(
        resolveContextDrawerTab(selectedBotGroup: _makeGroup('g1')),
        DrawerCategoryTab.botgroups,
      );
    });

    test('跨 Tab 互斥提醒点遵循 warning > running > unread 优先级', () {
      expect(
        resolveSessionsTabAlertTone(
          [
            _makeSession('s-hidden', status: 'waiting-approval', isHidden: true),
            _makeSession('s-1', status: 'completed'),
          ],
          {'s-1'},
        ),
        DrawerTabAlertTone.unread,
      );
      expect(
        resolveSessionsTabAlertTone(
          [
            _makeSession('s-1', status: 'running'),
            _makeSession('s-2', status: 'waiting-approval'),
          ],
          {'s-1'},
        ),
        DrawerTabAlertTone.warning,
      );

      expect(
        resolveTaskBotsTabAlertTone([
          _makeBot('b1', active: 1),
          _makeBot('b2', awaiting: 1),
        ]),
        DrawerTabAlertTone.warning,
      );
      expect(
        resolveTaskBotsTabAlertTone([_makeBot('b1', active: 1)]),
        DrawerTabAlertTone.running,
      );
      expect(
        resolveTaskBotsTabAlertTone([_makeBot('b1')]),
        DrawerTabAlertTone.none,
      );

      expect(
        resolveBotGroupsTabAlertTone([
          _makeGroup('g1', activeWorkerCount: 2),
          _makeGroup('g2', pendingAsk: true),
        ]),
        DrawerTabAlertTone.warning,
      );
      expect(
        resolveBotGroupsTabAlertTone([_makeGroup('g1', activeWorkerCount: 1)]),
        DrawerTabAlertTone.running,
      );
      expect(
        resolveBotGroupsTabAlertTone([_makeGroup('g1')]),
        DrawerTabAlertTone.none,
      );
    });

    test('智能体抽屉按活跃，协作群仍按待办 > 运行 > 活跃排序', () {
      final bots = sortDrawerTaskBotsForTab([
        _makeBot('recent', updatedAt: '2026-12-13T12:00:00Z'),
        _makeBot('running', active: 1, updatedAt: '2026-12-13T10:00:00Z'),
        _makeBot('waiting', awaiting: 1, updatedAt: '2026-12-13T09:00:00Z'),
      ]);
      expect(bots.map((b) => b.id).toList(), ['recent', 'running', 'waiting']);

      final groups = sortDrawerBotGroupsForTab([
        _makeGroup('recent', lastMessageAt: '2026-12-13T12:00:00Z'),
        _makeGroup(
          'running',
          activeWorkerCount: 1,
          lastMessageAt: '2026-12-13T10:00:00Z',
        ),
        _makeGroup(
          'waiting',
          pendingApprovalCount: 1,
          lastMessageAt: '2026-12-13T09:00:00Z',
        ),
      ]);
      expect(groups.map((g) => g.id).toList(), ['waiting', 'running', 'recent']);
    });
  });

  group('DrawerCategoryTabs 与 SessionDrawerActionBar 控件契约', () {
    testWidgets('300dp 极窄宽与放大字号下纯中文零折行、双主题零报错、选中隐藏外置点', (tester) async {
      var active = DrawerCategoryTab.sessions;
      late StateSetter updateState;

      Widget buildTabs({required ThemeData theme, double textScale = 1.0}) {
        return MediaQuery(
          data: MediaQueryData(
            size: const Size(360, 780),
            textScaler: TextScaler.linear(textScale),
            disableAnimations: true,
          ),
          child: MaterialApp(
            theme: theme,
            home: Scaffold(
              body: Center(
                child: SizedBox(
                  width: 300,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 14),
                    child: StatefulBuilder(
                      builder: (context, setState) {
                        updateState = setState;
                        return DrawerCategoryTabs(
                          activeTab: active,
                          sessionsTone: DrawerTabAlertTone.unread,
                          taskBotsTone: DrawerTabAlertTone.running,
                          botGroupsTone: DrawerTabAlertTone.warning,
                          onSelectTab: (tab) => setState(() => active = tab),
                        );
                      },
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
      }

      await tester.pumpWidget(
        buildTabs(theme: AppThemeFactory.warmPaper(), textScale: 1.2),
      );

      final tabSessions = tester.getRect(
        find.byKey(const ValueKey('drawer-tab-sessions')),
      );
      final tabTaskBots = tester.getRect(
        find.byKey(const ValueKey('drawer-tab-taskbots')),
      );
      final tabBotGroups = tester.getRect(
        find.byKey(const ValueKey('drawer-tab-botgroups')),
      );
      // 顺序固定：会话 | 智能体 | 协作群，0.5dp 通线与 2dp 指示条，触控高度 ≥ 44dp
      expect(tabSessions.left, lessThan(tabTaskBots.left));
      expect(tabTaskBots.left, lessThan(tabBotGroups.left));
      expect(tabSessions.height, greaterThanOrEqualTo(44));
      final trackContainer = tester.widget<Container>(
        find.byKey(const ValueKey('drawer-category-tab-track')),
      );
      final thumbContainer = tester.widget<Container>(
        find.byKey(const ValueKey('drawer-category-tab-thumb')),
      );
      expect(
        tester
            .getSize(find.byKey(const ValueKey('drawer-category-tab-track')))
            .height,
        .5,
      );
      expect(
        tester
            .getSize(find.byKey(const ValueKey('drawer-category-tab-thumb')))
            .height,
        2.0,
      );
      final thumbDeco = thumbContainer.decoration! as BoxDecoration;
      expect(
        thumbDeco.color,
        AppThemeFactory.warmPaper().extension<AppThemeTokens>()!.primary,
      );
      expect(
        tester
            .getRect(find.byKey(const ValueKey('drawer-category-tab-thumb')))
            .center
            .dx,
        closeTo(tabSessions.center.dx, .01),
      );
      expect((trackContainer.decoration! as BoxDecoration).border, isNull);
      expect(find.byIcon(Icons.chat_bubble_outline_rounded), findsOneWidget);
      expect(find.byIcon(Icons.smart_toy_outlined), findsOneWidget);
      expect(find.byIcon(Icons.groups_outlined), findsOneWidget);
      expect(tester.takeException(), isNull);

      // 当前选中「会话」隐藏外置提醒点；未选中「智能体」与「协作群」显示各自语义点
      expect(
        find.byKey(const ValueKey('drawer-tab-dot-sessions')),
        findsNothing,
      );
      expect(
        find.byKey(const ValueKey('drawer-tab-dot-taskbots')),
        findsOneWidget,
      );
      expect(
        find.byKey(const ValueKey('drawer-tab-dot-botgroups')),
        findsOneWidget,
      );

      // 切换至「协作群」，检查暗色主题 + 主题色选中图标+ 协作群降噪 + 会话恢复未读点
      final darkTheme = AppThemeFactory.warmCharcoal();
      await tester.pumpWidget(buildTabs(theme: darkTheme));
      updateState(() => active = DrawerCategoryTab.botgroups);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(
        tester.getCenter(find.byKey(const ValueKey('drawer-category-tab-thumb'))).dx,
        closeTo(tabBotGroups.center.dx, .01),
      );
      final selectedIcon = tester.widget<Icon>(
        find.byIcon(Icons.groups_outlined),
      );
      expect(
        selectedIcon.color,
        darkTheme.extension<AppThemeTokens>()!.primary,
      );
      expect(
        find.byKey(const ValueKey('drawer-tab-dot-botgroups')),
        findsNothing,
      );
      expect(
        find.byKey(const ValueKey('drawer-tab-dot-sessions')),
        findsOneWidget,
      );
      expect(tester.takeException(), isNull);
    });

    testWidgets('SessionDrawerActionBar 语境切换 CTA 且锚定设置按钮', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: Scaffold(
            body: SizedBox(
              width: 300,
              child: SessionDrawerActionBar(
                primaryLabel: '新建协作群',
                primaryButtonKey: const ValueKey(
                  'session-drawer-create-botgroup',
                ),
                onCreate: () {},
                showImportButton: false,
                onSettings: () {},
              ),
            ),
          ),
        ),
      );
      expect(
        find.byKey(const ValueKey('session-drawer-create-botgroup')),
        findsOneWidget,
      );
      expect(find.text('新建协作群'), findsOneWidget);
      expect(find.byKey(const ValueKey('session-drawer-import')), findsNothing);
      expect(
        find.byKey(const ValueKey('session-drawer-settings')),
        findsOneWidget,
      );

      // 智能体 Tab 隐藏主按钮并仅保留右侧设置图标，坐标稳居右缘。
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: Scaffold(
            body: SizedBox(
              width: 300,
              child: SessionDrawerActionBar(
                onCreate: () {},
                showPrimaryButton: false,
                showImportButton: false,
                onSettings: () {},
              ),
            ),
          ),
        ),
      );
      expect(
        find.byKey(const ValueKey('session-drawer-create-session')),
        findsNothing,
      );
      expect(find.byKey(const ValueKey('session-drawer-import')), findsNothing);
      expect(
        find.byKey(const ValueKey('session-drawer-settings')),
        findsOneWidget,
      );

      // 暗色主题下 SessionDrawerActionBar 主按钮采用克制暗玻璃胶囊，避免刺眼亮白块抢焦。
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmCharcoal(),
          home: Scaffold(
            body: SizedBox(
              width: 300,
              child: SessionDrawerActionBar(
                primaryLabel: '新会话',
                primaryButtonKey: const ValueKey('session-drawer-create-session'),
                onCreate: () {},
                showImportButton: true,
                onImport: () {},
                onSettings: () {},
              ),
            ),
          ),
        ),
      );
      final darkCreateBtn = tester.widget<FilledButton>(
        find.byKey(const ValueKey('session-drawer-create-session')),
      );
      final darkBg = darkCreateBtn.style?.backgroundColor?.resolve({});
      expect(darkBg, isNotNull);
      expect(darkBg!.computeLuminance(), lessThan(0.15));

      // 空态部件渲染验证
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: Scaffold(
            body: DrawerTabEmptyView(
              icon: Icons.smart_toy_outlined,
              message: '暂无智能体',
            ),
          ),
        ),
      );
      expect(find.text('暂无智能体'), findsOneWidget);
    });
  });

  group('SessionsScreen 左侧抽屉全链路端到端验证', () {
    testWidgets('双栏与矮屏极简左栏保留三类新建和导航，普通手机抽屉不变', (tester) async {
      SharedPreferences.setMockInitialValues({});
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'),(call)async=>null);
      final appearance=ServiceRegistry.appAppearanceSettings;
      await appearance.saveWideSplitSidebarEnabled(true);
      addTearDown(()=>appearance.saveWideSplitSidebarEnabled(false));
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 1.15;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMessageHandler(
            'dev.flutter.pigeon.wakelock_plus_platform_interface.WakelockPlusApi.toggle',
            (_) async =>
                const StandardMessageCodec().encodeMessage(<Object?>[null]),
          );
      Finder key(String name) => find.byKey(ValueKey(name));
      Future<void> frame() async {
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        await tester.pump();
      }

      Future<void> tap(String name) async {
        await tester.tap(key(name));
        await frame();
      }

      final previousOverrides = HttpOverrides.current;
      HttpOverrides.global = null;
      final fixture = await tester.runAsync(_DrawerTestFixture.start);

      try {
        final namespace = GatewayNamespace(
          id: 'drawer-tabs-fixture',
          name: '我的家庭开发空间超长名称',
          config: AuthConfig(
            baseUrl: fixture!.baseUrl,
            username: 'tester',
            token: 'fixture-token',
            connectionMode: GatewayConnectionMode.primaryOnly,
          ),
        );
        final storage = LocalStorageService();
        await tester.pumpWidget(
          MaterialApp(
            theme: AppThemeFactory.warmPaper(),
            builder: (_, child) => AppWindowLayoutScope(child: child!),
            home: SessionsScreen(
              namespace: namespace,
              namespaceRepository: GatewayNamespaceRepository(
                localStorageService: storage,
              ),
              storageService: storage,
              onNamespaceChanged: (_) {},
            ),
          ),
        );

        // 等待基础界面就绪，拉开左侧抽屉
        await _waitFor(
          tester,
          () => find.byTooltip('会话列表').evaluate().isNotEmpty,
        );
        await tester.tap(find.byTooltip('会话列表').first);
        await frame();
        final header = find.byType(SessionDrawerFloatingHeader);
        final card = find.byType(TokenUsageDrawerSummary);
        final create = key('session-drawer-create-session');
        for (final height in [844.0, 560.0, 559.0]) {
          tester.view.physicalSize = Size(390, height);
          await frame();
          if (height == 844) {
            await tester.longPress(create);
            await frame();
            expect(key('request-extra-0'), findsOneWidget);
            expect(key('request-0').hitTestable(), findsOneWidget);
            await tester.tapAt(const Offset(10, 10));
            await frame();
          }
          if (height >= 560) {
            expect(card, findsOneWidget);
            expect(key('drawer-quota-button'), findsOneWidget);
            expect(tester.getSize(header).height, greaterThan(48));
            expect(
              tester.getRect(create).top,
              greaterThan(tester.getRect(card).bottom),
            );
          } else {
            expect(card, findsNothing);
            expect(tester.getSize(header).height, 48);
          }
          expect(tester.takeException(), isNull);
        }
        for (final size in const [Size(760, 780), Size(840, 420)]) {
          tester.view.physicalSize = size;
          await frame();
          expect(find.byType(Drawer), findsNothing);
          expect(card, findsNothing);
          expect(tester.getSize(header).height, 48);
          expect(
            tester.getSize(find.text(namespace.name).first).width,
            greaterThanOrEqualTo(72),
          );
          for (final action in [
            key('gateway-namespace-quick-switch'),
            key('session-drawer-usage'),
            key('session-drawer-settings'),
            create,
          ]) {
            expect(
              tester.getSize(action).shortestSide,
              greaterThanOrEqualTo(44),
            );
            expect(
              tester.getRect(header).contains(tester.getCenter(action)),
              isTrue,
            );
            expect(action.hitTestable(), findsOneWidget);
          }
          expect(tester.takeException(), isNull);
        }
        await tap('drawer-tab-taskbots');
        // 分组和放大字号下，第五项可能尚未进入矮屏的懒加载窗口。
        await _waitFor(tester,()=>find.bySemanticsLabel(RegExp('全部 · 7')).evaluate().isNotEmpty);
        await tester.drag(key('drawer-tab-view-taskbots'),const Offset(0,-160));
        await frame();
        await _waitFor(
          tester,
          () => find.text('智能体 5 号').evaluate().isNotEmpty,
        );
        expect(
          tester.getSize(key('drawer-tab-view-taskbots')).height,
          greaterThanOrEqualTo(300),
        );
        expect(find.text('智能体 5 号').hitTestable(), findsOneWidget);
        await tap('session-drawer-create-taskbot');
        await tester.ensureVisible(key('request-extra-1'));
        await frame();
        await tap('request-extra-1');
        expect(find.byType(TaskBotCreateSheet), findsOneWidget);
        await tap('taskbot-create-close');
        await tap('drawer-tab-botgroups');
        await tap('session-drawer-create-botgroup');
        await tester.ensureVisible(key('request-extra-2'));
        await frame();
        await tap('request-extra-2');
        expect(key('botgroup-create-close'), findsOneWidget);
        await tap('botgroup-create-close');
        await tap('drawer-tab-sessions');
        await tester.longPress(create);
        await frame();
        expect(key('request-extra-0'), findsOneWidget);
        expect(key('request-0'), findsOneWidget);
        await tester.tapAt(const Offset(10, 10));
        await frame();
        await tap('session-drawer-create-session');
        await tap('request-0');
        expect(key('session-create-prompt'), findsOneWidget);
        await tap('gateway-namespace-quick-switch');
        await _waitFor(
          tester,
          () =>
              key('gateway-namespace-quick-switch-menu').evaluate().isNotEmpty,
        );
        await tester.tapAt(const Offset(800, 30));
        await frame();
        await tap('session-drawer-settings');
        expect(find.byType(SettingsScreen), findsOneWidget);
        Navigator.of(tester.element(find.byType(SettingsScreen))).pop();
        await frame();
        await tap('session-drawer-usage');
        await _waitFor(
          tester,
          () => find.byType(TokenUsageDashboardScreen).evaluate().isNotEmpty,
        );
        expect(tester.takeException(), isNull);
      } finally {
        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(milliseconds: 500));
        await tester.runAsync(fixture!.close);
        for (var i = 0; i < 3; i += 1) {
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 40)),
          );
          await tester.pump(const Duration(seconds: 11));
        }
        HttpOverrides.global = previousOverrides;
      }
    });

    testWidgets('公共区用量跨Tab常驻、全量直出、上下文落位、退出批量删除与左滑关抽屉', (tester) async {
      SharedPreferences.setMockInitialValues({});
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'),(call)async=>null);
      tester.view.physicalSize = const Size(360, 780);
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
      final fixture = await tester.runAsync(_DrawerTestFixture.start);

      try {
        final namespace = GatewayNamespace(
          id: 'drawer-tabs-fixture',
          name: 'Fixture',
          config: AuthConfig(
            baseUrl: fixture!.baseUrl,
            username: 'tester',
            token: 'fixture-token',
            connectionMode: GatewayConnectionMode.primaryOnly,
          ),
        );
        final storage = LocalStorageService();
        await tester.runAsync(
          () => storage.saveCachedSessionList(
            namespace.config,
            namespaceId: namespace.id,
            sessions: [
              _makeSession('sess-1'),
              _makeSession('sess-hidden', isHidden: true),
            ],
            selectedSessionId: 'sess-1',
            lastInteractionAt: DateTime.utc(2026, 12, 13, 10, 0),
          ),
        );

        await tester.pumpWidget(
          MaterialApp(
            theme: AppThemeFactory.warmPaper(),
            home: SessionsScreen(
              namespace: namespace,
              namespaceRepository: GatewayNamespaceRepository(
                localStorageService: storage,
              ),
              storageService: storage,
              onNamespaceChanged: (_) {},
            ),
          ),
        );

        // 等待基础界面就绪，拉开左侧抽屉
        await _waitFor(
          tester,
          () => find.byTooltip('会话列表').evaluate().isNotEmpty,
        );
        await tester.tap(find.byTooltip('会话列表').first);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));

        await _waitFor(
          tester,
          () =>
              find.byKey(const ValueKey('drawer-category-tabs')).evaluate().isNotEmpty &&
              find.byKey(const ValueKey('drawer-tab-dot-taskbots')).evaluate().isNotEmpty &&
              find.byKey(const ValueKey('drawer-tab-dot-botgroups')).evaluate().isNotEmpty &&
              find.byKey(const ValueKey('hidden-session-management-open')).evaluate().isNotEmpty,
        );

        // 1. V2 方案 A 默认态：融合单顶栏（含节点快切+配额+设置）、无独立空间行、无框一行轻数据条、右下角悬浮+轻钮、分组行内导入
        expect(find.byType(GatewayNamespaceQuickSwitchButton), findsNothing);
        expect(find.byType(SessionDrawerActionBar), findsNothing);
        expect(
          find.byKey(const ValueKey('gateway-namespace-quick-switch')),
          findsOneWidget,
        );
        expect(
          find.byKey(const ValueKey('drawer-quota-button')),
          findsOneWidget,
        );
        expect(
          find.byKey(const ValueKey('session-drawer-settings')),
          findsOneWidget,
        );
        final namespaceRect = tester.getRect(
          find.byKey(const ValueKey('gateway-namespace-quick-switch')),
        );
        final tokenRect = tester.getRect(find.byType(TokenUsageDrawerSummary));
        final tabsRect = tester.getRect(
          find.byKey(const ValueKey('drawer-category-tabs')),
        );
        expect(tokenRect.bottom, lessThanOrEqualTo(tabsRect.top));
        // 没有待办时，入口不占用垂直空间或分类栏宽度。
        expect(find.text('待我处理'), findsNothing);
        expect(tokenRect.top - namespaceRect.bottom, closeTo(8, 0.5));
        expect(tabsRect.top - tokenRect.bottom, closeTo(10, 0.5));
        expect(tokenRect.left, closeTo(tabsRect.left, 0.5));
        expect(tokenRect.right, closeTo(tabsRect.right, 0.5));
        // Clean-First：全新空间尚未探测到匿名统计开放前，首帧仅渲染单区用量卡（76dp）防闪现。
        expect(tokenRect.height, closeTo(76, 0.5));
        expect(
          find.byKey(const ValueKey('drawer-leaderboard-entry')),
          findsNothing,
        );
        expect(
          find.byKey(const ValueKey('drawer-list-bottom-fade')),
          findsOneWidget,
        );
        expect(find.text('今日用量'), findsOneWidget);
        expect(
          find.descendant(
            of: find.byKey(const ValueKey('drawer-tab-view-sessions')),
            matching: find.text('会话甲'),
          ),
          findsOneWidget,
        );
        expect(
          find.byKey(const ValueKey('session-drawer-create-session')),
          findsOneWidget,
        );
        expect(
          find.byKey(const ValueKey('session-drawer-import')),
          findsOneWidget,
        );

        // 进入「已隐藏会话」批量删除模式：瞬态底栏滑入并隐藏右下角浮钮；切到「智能体」Tab 后自动退出批量管理模式
        await tester.tap(
          find.byKey(const ValueKey('hidden-session-management-open')),
        );
        await tester.pump();
        expect(
          find.byKey(const ValueKey('hidden-session-management-close')),
          findsOneWidget,
        );
        expect(find.byType(HiddenSessionBatchDeleteBar), findsOneWidget);
        expect(
          find.byKey(const ValueKey('session-drawer-create-session')),
          findsNothing,
        );

        // 2. 切至「智能体」Tab：无框轻数据条依然可见，全量直出 7 条，右下角切为「+ 新建智能体」悬浮轻钮，顶栏保留设置按钮
        await tester.tap(find.byKey(const ValueKey('drawer-tab-taskbots')));
        await tester.pump(const Duration(milliseconds: 250));
        expect(
          find.byKey(const ValueKey('hidden-session-management-close')),
          findsNothing,
        );
        expect(find.byType(HiddenSessionBatchDeleteBar), findsNothing);
        expect(
          find.byKey(const ValueKey('drawer-list-bottom-fade')),
          findsOneWidget,
        );
        expect(find.byType(TokenUsageDrawerSummary), findsOneWidget);
        expect(find.text('智能体 1 号'), findsOneWidget);
        expect(find.text('智能体 6 号'), findsOneWidget);
        expect(find.text('智能体 7 号'), findsOneWidget);
        expect(
          find.byKey(const ValueKey('session-drawer-create-session')),
          findsNothing,
        );
        expect(
          find.byKey(const ValueKey('session-drawer-create-taskbot')),
          findsOneWidget,
        );
        expect(
          find.byKey(const ValueKey('session-drawer-settings')),
          findsOneWidget,
        );
        // 长按置顶越过待确认项，取消失败仍保留已确认顺序。
        final target = find.text('智能体 7 号');
        final attention = find.text('智能体 1 号');
        void expectBareTile(String key) {
          final row = find.byKey(ValueKey(key));
          final tile = tester.widget<AnimatedContainer>(
            find.ancestor(of: row, matching: find.byType(AnimatedContainer)).first,
          );
          final style = tile.decoration! as BoxDecoration;
          expect(style.color, Colors.transparent);
          expect(style.border, isNull);
          expect(tester.getSize(row).height, greaterThanOrEqualTo(44));
        }
        expectBareTile('drawer-taskbot-tile-bot-1');
        expect(find.byKey(const ValueKey('taskbot-avatar-attention-bot-1')), findsOneWidget);
        for (final label in ['置顶智能体', '取消置顶']) {
          await tester.longPress(target);
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 400));
          final pin = tester.getRect(find.byKey(const ValueKey('taskbot-pin-menu')));
          expect(pin.width, inInclusiveRange(168, 208));
          expect(pin.height, lessThan(80));
          expect(pin.overlaps(tester.getRect(target)), isFalse);
          await tester.tap(find.text(label));
          await tester.pump();
          final feedback = label == '置顶智能体' ? '已置顶智能体' : '更新置顶状态失败';
          await _waitFor(tester, () => find.text(feedback).evaluate().isNotEmpty);
          await tester.pump(const Duration(milliseconds: 400));
          expect(tester.getTopLeft(target).dy, lessThan(tester.getTopLeft(attention).dy));
        }
        await tester.pump(const Duration(seconds: 5));
        await tester.pump(const Duration(milliseconds: 400));

        // 点击「+ 新建智能体」悬浮轻钮可正常唤起 TaskBotCreateSheet，并支持直接关闭
        await tester.tap(
          find.byKey(const ValueKey('session-drawer-create-taskbot')),
        );
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 350));
        await tester.pump();
        await tester.tap(find.byKey(const ValueKey('request-extra-1')));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        await tester.pump();
        expect(find.byType(TaskBotCreateSheet), findsOneWidget);
        await tester.tap(find.byKey(const ValueKey('taskbot-create-close')));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 350));
        await tester.pump();
        expect(find.byType(TaskBotCreateSheet), findsNothing);

        // 3. 切至「协作群」Tab：TokenUsageDrawerSummary 依然可见！全量直出 6 群 + 右下角切为「+ 新建协作群」悬浮轻钮
        await tester.tap(find.byKey(const ValueKey('drawer-tab-botgroups')));
        await tester.pump(const Duration(milliseconds: 250));
        expect(
          find.byKey(const ValueKey('drawer-list-bottom-fade')),
          findsOneWidget,
        );
        expect(find.byType(TokenUsageDrawerSummary), findsOneWidget);
        expect(find.text('协作群 1 组'), findsOneWidget);
        expect(find.text('协作群 5 组'), findsOneWidget);
        expect(find.text('协作群 6 组'), findsOneWidget);
        expectBareTile('drawer-botgroup-tile-group-1');
        expect(find.byKey(const ValueKey('drawer-botgroup-pending-ask-group-1')), findsOneWidget);
        final group1DyBeforeRefresh = tester
            .getTopLeft(find.byKey(const ValueKey('drawer-botgroup-tile-group-1')))
            .dy;
        // 下拉触发后台刷新进度条时，列表项纵向坐标保持 0px 位移、不发生上下抖动
        await tester.fling(
          find.byKey(const ValueKey('drawer-tab-view-botgroups')),
          const Offset(0, 120),
          800,
        );
        await tester.pump();
        final group1DyDuringRefresh = tester
            .getTopLeft(find.byKey(const ValueKey('drawer-botgroup-tile-group-1')))
            .dy;
        expect(group1DyDuringRefresh, greaterThanOrEqualTo(group1DyBeforeRefresh));
        await tester.pump(const Duration(milliseconds: 400));
        final group1DySettled = tester
            .getTopLeft(find.byKey(const ValueKey('drawer-botgroup-tile-group-1')))
            .dy;
        expect(group1DySettled, closeTo(group1DyBeforeRefresh, 0.1));
        expect(
          find.byKey(const ValueKey('session-drawer-create-botgroup')),
          findsOneWidget,
        );
        expect(find.text('发起需求'), findsOneWidget);

        // 4. 点进某个「智能体」再重开抽屉 -> 自动落位到「智能体」Tab
        await tester.tap(find.byKey(const ValueKey('drawer-tab-taskbots')));
        await tester.pump(const Duration(milliseconds: 250));
        await tester.tap(find.text('智能体 1 号'));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));

        await _waitFor(
          tester,
          () => find.byTooltip('会话列表').evaluate().isNotEmpty,
        );
        await tester.tap(find.byTooltip('会话列表').first);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(
          find.byKey(const ValueKey('drawer-tab-dot-taskbots')),
          findsNothing,
        );
        expect(
          find.byKey(const ValueKey('drawer-tab-dot-botgroups')),
          findsOneWidget,
        );

        // 5. 原生左滑手势关闭抽屉丝滑无冲突
        await tester.drag(find.byType(Drawer), const Offset(-220, 0));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(find.byType(Drawer), findsNothing);
      } finally {
        await tester.pumpWidget(const SizedBox());
        await tester.pump(const Duration(milliseconds: 500));
        await tester.runAsync(fixture!.close);
        for (var i = 0; i < 3; i += 1) {
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 40)),
          );
          await tester.pump(const Duration(seconds: 11));
        }
        HttpOverrides.global = previousOverrides;
      }
    });
  });
}
