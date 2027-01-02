import 'package:remote_vibecoding_mobile/di/service_registry.dart';
import 'dart:io';
import 'package:remote_vibecoding_mobile/models/session_attachment.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'group_refresh_fixture.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'package:remote_vibecoding_mobile/models/gateway_namespace.dart';
import 'package:remote_vibecoding_mobile/models/last_active_main_target.dart';
import 'package:remote_vibecoding_mobile/models/remote_session.dart';
import 'package:remote_vibecoding_mobile/models/taskbot.dart';
import 'package:remote_vibecoding_mobile/screens/sessions_screen.dart';
import 'package:remote_vibecoding_mobile/screens/session_detail_screen.dart';
import 'package:remote_vibecoding_mobile/screens/botgroup_detail_screen.dart';
import 'package:remote_vibecoding_mobile/screens/taskbot_detail_screen.dart';
import 'package:remote_vibecoding_mobile/screens/settings_screen.dart';
import 'package:remote_vibecoding_mobile/screens/login_screen.dart';
import 'package:remote_vibecoding_mobile/services/local_storage_service.dart';
import 'package:remote_vibecoding_mobile/services/gateway_namespace_repository.dart';
import 'package:remote_vibecoding_mobile/theme/app_system_ui.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/widgets/session_window_shell.dart';
import 'package:remote_vibecoding_mobile/widgets/app_dialog.dart';
import 'package:remote_vibecoding_mobile/widgets/app_modal_bottom_sheet.dart';
import 'package:remote_vibecoding_mobile/widgets/unified_chat_composer_shell.dart';
import 'dart:ui' show DisplayFeature, DisplayFeatureType, DisplayFeatureState;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/theme/app_window_layout.dart';

const hinge = DisplayFeature(
  bounds: Rect.fromLTWH(370, 0, 20, 800),
  type: DisplayFeatureType.hinge,
  state: DisplayFeatureState.postureFlat,
);

void main() {
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await ServiceRegistry.appAppearanceSettings.saveWideSplitSidebarEnabled(true);
  });
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
  });
  test('连续窗口断点与默认侧栏宽', () {
    AppWindowLayout window(double width) => AppWindowLayout(Size(width, 800));
    expect(window(320).isUltraCompact, isTrue);
    expect(window(600).sizeClass, AppWindowSizeClass.medium);
    expect(window(639).useSplitPane, isFalse);
    expect(window(640).sidePaneWidth, 256);
    expect(window(759).sidePaneWidth, 256);
    expect(window(760).sidePaneWidth, 272);
    expect(window(959).sidePaneWidth, 272);
    expect(window(960).sidePaneWidth, 300);
  });

  testWidgets('键盘动画不触发窗口分级重建', (tester) async {
    var builds = 0;
    final sentinel = Builder(
      builder: (context) {
        builds++;
        AppWindowLayout.sizeClassOf(context);
        return const SizedBox();
      },
    );
    for (final inset in [0.0, 160.0, 320.0]) {
      await tester.pumpWidget(
        MediaQuery(
          data: MediaQueryData(
            size: const Size(780, 800),
            viewInsets: EdgeInsets.only(bottom: inset),
          ),
          child: AppWindowLayoutScope(child: sentinel),
        ),
      );
    }
    expect(builds, 1);
  });
  const sizes = [
    Size(320, 640),
    Size(390, 844),
    Size(760, 780),
    Size(840, 680),
  ];
  void prepare(WidgetTester t) {
    SharedPreferences.setMockInitialValues({});
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = sizes[1];
    addTearDown(t.view.resetDevicePixelRatio);
    addTearDown(t.view.resetPhysicalSize);
    t.platformDispatcher.textScaleFactorTestValue = 1.15;
    addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
  }

  Widget app(Widget home) => MaterialApp(
    theme: AppThemeFactory.warmPaper(),
    builder: (_, child) => AppWindowLayoutScope(child: child!),
    home: home,
  );
  Future<void> resize(WidgetTester t, Size size) async {
    t.view.physicalSize = size;
    await t.pump();
    await t.pump(const Duration(milliseconds: 350));
    expect(t.takeException(), isNull);
  }

  for (final kind in LastActiveMainTargetKind.values) {
    testWidgets('$kind 真实主壳折展保留详情、草稿选区且回环 WS 无重连', (t) async {
      prepare(t);
      t.binding.defaultBinaryMessenger.setMockMessageHandler(
        'dev.flutter.pigeon.wakelock_plus_platform_interface.WakelockPlusApi.toggle',
        (_) async =>
            const StandardMessageCodec().encodeMessage(<Object?>[null]),
      );
      final previous = HttpOverrides.current;
      HttpOverrides.global = null;
      final group = BotGroupModel.fromJson({
        'id': 'group-a',
        'name': '协作群',
        'members': [],
        'stats': <String, dynamic>{},
      });
      final fixture = (await t.runAsync(
        () => GroupRefreshFixture.start(group),
      ))!;
      try {
        final namespace = GatewayNamespace(
          id: 'fold',
          name: '主机',
          config: AuthConfig(
            baseUrl: 'http://127.0.0.1:${fixture.server.port}',
            username: 'tester',
            token: 'fixture',
            connectionMode: GatewayConnectionMode.primaryOnly,
          ),
        );
        final (target, type) = switch (kind) {
          LastActiveMainTargetKind.session => (
            LastActiveMainTarget.session('running-session'),
            SessionDetailScreen,
          ),
          LastActiveMainTargetKind.taskbot => (
            LastActiveMainTarget.taskbot(TaskBotModel.fromJson(fixture.bot)),
            TaskBotDetailScreen,
          ),
          LastActiveMainTargetKind.botgroup => (
            LastActiveMainTarget.botgroup(group),
            BotGroupDetailScreen,
          ),
        };
        final storage = LocalStorageService();
        await t.pumpWidget(
          app(
            SessionsScreen(
              namespace: namespace,
              namespaceRepository: GatewayNamespaceRepository(
                localStorageService: storage,
              ),
              storageService: storage,
              onNamespaceChanged: (_) {},
              initialMainTarget: target,
              initialCachedSessionList: CachedSessionListSnapshot(
                sessions: [RemoteSessionModel.fromJson(fixture.session)],
              ),
            ),
          ),
        );
        final detail = find.byType(type);
        final editor = find
            .descendant(of: detail, matching: find.byType(EditableText))
            .first;
        for (var i = 0; i < 70; i++) {
          await t.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 20)),
          );
          await t.pump(const Duration(milliseconds: 40));
          if (i > 8 &&
              fixture.connections >= 2 &&
              editor.evaluate().isNotEmpty) {
            break;
          }
        }
        final before = t.state(detail);
        final connections = fixture.connections;
        expect(connections, greaterThanOrEqualTo(2));
        final controller = t.widget<EditableText>(editor).controller;
        const draft = TextEditingValue(
          text: '保留草稿',
          selection: TextSelection(baseOffset: 1, extentOffset: 3),
        );
        controller.value = draft;
        await t.pump();
        // 从打开的真实抽屉切宽，确保不会把原来的 Tab 切回默认页。
        if (kind == LastActiveMainTargetKind.session) {
          await t.tap(find.byTooltip('会话列表').hitTestable().first);
          await t.pump();
          await t.pump(const Duration(milliseconds: 400));
          await t.tap(find.byKey(const ValueKey('drawer-tab-botgroups')));
          await t.pump(const Duration(milliseconds: 250));
        }
        for (final size in [const Size(780, 800), sizes[1], ...sizes]) {
          await resize(t, size);
          if (size.width == 780 && kind == LastActiveMainTargetKind.session) {
            expect(find.byType(Drawer), findsNothing);
            expect(
              find.byKey(const ValueKey('drawer-tab-view-botgroups')),
              findsOneWidget,
            );
            expect(find.byTooltip('收起侧栏').hitTestable(), findsOneWidget);
          }
          if (size.width == 780) {
            t.view.padding = const FakeViewPadding(left: 44);
            addTearDown(t.view.resetPadding);
            await t.pump();
            final grip = find.byKey(const ValueKey('session-split-grip'));
            for (final dx in [-52.0, 200.0]) {
              await t.drag(grip, Offset(dx, 0));
              await t.pump();
              await t.pump(const Duration(milliseconds: 350));
              expect(t.takeException(), isNull);
              expect(
                t
                    .getSize(find.byKey(const ValueKey('session-side-rail')))
                    .width,
                dx < 0 ? 248 : 420,
              );
            }
            t.view.resetPadding();
          }
          expect(t.state(detail), same(before));
          expect(t.widget<EditableText>(editor).controller.value, draft);
          expect(
            find.byKey(const ValueKey('session-side-rail')),
            size.width >= 640 ? findsOneWidget : findsNothing,
          );
        }
        await t.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 100)),
        );
        await t.pump();
        expect(fixture.connections, connections);
        expect(fixture.sockets.length, connections);
      } finally {
        await t.pumpWidget(const SizedBox());
        await t.pump(const Duration(milliseconds: 500));
        await t.runAsync(fixture.close);
        for (var i = 0; i < 3; i++) {
          await t.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 40)),
          );
          await t.pump(const Duration(seconds: 11));
        }
        HttpOverrides.global = previous;
      }
    });
  }
  testWidgets('抽屉展开中切宽静默关闭，右栏可点击，重展重置侧栏', (t) async {
    prepare(t);
    final shell = GlobalKey<SessionWindowShellState>();
    final scaffold = GlobalKey<ScaffoldState>();
    var taps = 0;
    await t.pumpWidget(
      app(
        SessionWindowShell(
          key: shell,
          scaffoldKey: scaffold,
          sidebar: (_) => const Text('列表'),
          onRailShown: () {},
          onDrawerChanged: (_) {},
          child: Center(
            child: IconButton(
              onPressed: () {
                taps++;
                shell.currentState!.toggle();
              },
              icon: const SessionMenuIcon(),
            ),
          ),
        ),
      ),
    );
    scaffold.currentState!.openDrawer();
    await t.pumpAndSettle();
    expect(scaffold.currentState!.isDrawerOpen, isTrue);
    await resize(t, const Size(780, 800));
    expect(scaffold.currentState!.isDrawerOpen, isFalse);
    expect(find.byType(Drawer), findsNothing);
    expect(find.text('列表'), findsOneWidget);
    final button = find.byType(IconButton);
    expect(t.getSize(button).shortestSide, greaterThanOrEqualTo(44));
    await t.tap(button);
    await t.pumpAndSettle();
    expect(taps, 1);
    await resize(t, sizes.last);
    expect(find.text('列表'), findsNothing);
    await resize(t, sizes[1]);
    await resize(t, sizes[2]);
    expect(find.text('列表'), findsOneWidget);
  });
  testWidgets('忽略铰链，双侧弹窗和底部表单均全屏居中', (t) async {
    prepare(t);
    t.view.physicalSize = const Size(780, 800);
    t.view.displayFeatures = const [hinge];
    addTearDown(t.view.resetDisplayFeatures);
    await t.pumpWidget(
      app(
        SessionWindowShell(
          scaffoldKey: GlobalKey<ScaffoldState>(),
          onDrawerChanged: (_) {},
          onRailShown: () {},
          sidebar: (_) => const Text('列表'),
          child: const Text('正文'),
        ),
      ),
    );
    expect(t.getRect(find.text('列表')).right, equals(300));
    expect(t.getRect(find.byType(AppReadingPane)).left, equals(300));
    for (final left in [false, true]) {
      final source = t.element(find.text(left ? '列表' : '正文'));
      for (final sheet in [false, true]) {
        if (sheet) {
          showAppModalBottomSheet<void>(
            context: source,
            builder: (_) => const SizedBox(width: 500, height: 160),
          );
        } else {
          showAppDialog<void>(
            context: source,
            builder: (_) => const AppDialog(title: Text('确认')),
          );
        }
        await t.pumpAndSettle();
        final surface = sheet
            ? find.byKey(const ValueKey('app-modal-sheet-surface'))
            : find
                  .descendant(
                    of: find.byType(Dialog),
                    matching: find.byType(Material),
                  )
                  .first;
        final rect = t.getRect(surface);
        expect(rect.center.dx, closeTo(390, 1));
        Navigator.of(source).pop();
        await t.pumpAndSettle();
      }
    }
  });
  testWidgets('弹窗编辑中切宽并出现平铺折痕，表单保活且居中', (t) async {
    prepare(t);
    addTearDown(t.view.resetDisplayFeatures);
    await t.pumpWidget(app(const Scaffold(body: Text('入口'))));
    final source = t.element(find.text('入口'));
    showAppDialog<void>(
      context: source,
      builder: (_) => const AppDialog(title: Text('编辑'), content: TextField()),
    );
    await t.pumpAndSettle();
    final editor = find.byType(EditableText);
    await t.enterText(editor, '尚未保存');
    final before = t.state(editor);
    t.view.displayFeatures = const [
      DisplayFeature(
        bounds: Rect.fromLTWH(380, 0, 0, 800),
        type: DisplayFeatureType.fold,
        state: DisplayFeatureState.postureFlat,
      ),
    ];
    await resize(t, const Size(780, 800));
    expect(t.state(editor), same(before));
    expect(t.widget<EditableText>(editor).controller.text, '尚未保存');
    expect(t.getRect(editor).center.dx, closeTo(390, 1));
    Navigator.of(source).pop();
    await t.pumpAndSettle();
  });
  testWidgets('键盘被 Scaffold 消费后输入卡仍按可用高度限制行数', (t) async {
    prepare(t);
    t.view.physicalSize = const Size(780, 800);
    addTearDown(t.view.resetViewInsets);
    final controller = TextEditingController();
    final focus = FocusNode();
    final hasText = ValueNotifier(false);
    addTearDown(controller.dispose);
    addTearDown(focus.dispose);
    addTearDown(hasText.dispose);
    await t.pumpWidget(
      app(
        AppKeyboardVisibilityProvider(
          child: Scaffold(
            body: Align(
              alignment: Alignment.bottomCenter,
              child: UnifiedChatComposerShell(
                controller: controller,
                focusNode: focus,
                hasTextListenable: hasText,
                hintText: '消息',
                headerWidgets: const [SizedBox(height: 52)],
                pendingAttachments: const [
                  PendingSessionAttachmentModel(
                    name: 'notes.txt',
                    path: 'notes.txt',
                    size: 2,
                  ),
                ],
                enabled: true,
                submitting: false,
                onSubmit: () {},
              ),
            ),
          ),
        ),
      ),
    );
    for (final (inset, lines) in [
      (0.0, 4),
      (160.0, 4),
      (320.0, 4),
      (360.0, 2),
      (480.0, 2),
    ]) {
      t.view.viewInsets = FakeViewPadding(bottom: inset);
      await t.pumpAndSettle();
      expect(t.widget<TextField>(find.byType(TextField)).maxLines, lines);
      if (inset == 480) {
        expect(
          t.getSize(find.byType(FloatingDockMeasurer)).height,
          lessThanOrEqualTo(110),
        );
        expect(find.byType(TextField).hitTestable(), findsOneWidget);
      }
      expect(t.takeException(), isNull);
    }
  });
  testWidgets('登录和设置在四档宽度及大字号可用', (t) async {
    prepare(t);
    final storage = LocalStorageService();
    const namespace = GatewayNamespace(
      id: 'test',
      name: '测试',
      config: AuthConfig(
        baseUrl: 'http://127.0.0.1',
        username: 'test',
        token: 'test',
      ),
    );
    for (final page in [
      LoginScreen(storageService: storage, onLoginSuccess: (_) {}),
      SettingsScreen(
        namespace: namespace,
        namespaceRepository: GatewayNamespaceRepository(),
        storageService: storage,
        onNamespaceChanged: (_) {},
        serviceStatusLabel: '已连接',
        lastRefreshAt: null,
      ),
    ]) {
      await t.pumpWidget(app(page));
      for (final size in sizes) {
        await resize(t, size);
        if (page is LoginScreen && size.width >= 720) {
          expect(
            t.getRect(find.byKey(const ValueKey('login-hero'))).right,
            lessThanOrEqualTo(
              t.getRect(find.byKey(const ValueKey('login-actions'))).left,
            ),
          );
        }
      }
    }
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 11));
  });
}
