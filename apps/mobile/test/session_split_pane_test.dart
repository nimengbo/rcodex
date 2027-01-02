import 'package:remote_vibecoding_mobile/di/service_registry.dart';
import 'dart:ui'
    show
        DisplayFeature,
        DisplayFeatureType,
        DisplayFeatureState,
        SemanticsAction;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:remote_vibecoding_mobile/theme/app_window_layout.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/widgets/session_window_shell.dart';

void main() {
  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await ServiceRegistry.appAppearanceSettings.saveWideSplitSidebarEnabled(true);
  });
  const key = 'ui.split_side_pane_width';
  final grip = find.byKey(const ValueKey('session-split-grip'));
  final rail = find.byKey(const ValueKey('session-side-rail'));
  late GlobalKey<SessionWindowShellState> shell;

  Future<void> mount(
    WidgetTester t, {
    double width = 800,
    double? saved,
    bool dark = false,
  }) async {
    SharedPreferences.setMockInitialValues({key: ?saved});
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = Size(width, width == 700 ? 840 : 900);
    t.view.displayFeatures = [
      DisplayFeature(
        bounds: Rect.fromLTWH(width / 2, 0, 0, 900),
        type: DisplayFeatureType.fold,
        state: DisplayFeatureState.postureFlat,
      ),
    ];
    addTearDown(t.view.resetDisplayFeatures);
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    shell = GlobalKey<SessionWindowShellState>();
    await t.pumpWidget(
      MaterialApp(
        theme: dark
            ? AppThemeFactory.warmCharcoal()
            : AppThemeFactory.warmPaper(),
        builder: (_, child) => AppWindowLayoutScope(child: child!),
        home: SessionWindowShell(
          key: shell,
          scaffoldKey: GlobalKey<ScaffoldState>(),
          sidebar: (_) => ListView.builder(
            itemCount: 100,
            itemExtent: 48,
            itemBuilder: (_, i) => Text('列表 $i'),
          ),
          onRailShown: () {},
          onDrawerChanged: (_) {},
          child: const SizedBox.expand(),
        ),
      ),
    );
    await t.pumpAndSettle();
  }

  Future<void> drag(WidgetTester t, double dx) async {
    await t.drag(grip, Offset(dx, 0));
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
  }

  testWidgets('连续屏 700 与 800 默认宽，右栏至少 360，并在折叠后恢复偏好', (t) async {
    await mount(t, width: 700);
    expect(t.getSize(grip).width, 24);
    expect(t.getCenter(grip).dx, 300);
    t.view.physicalSize = const Size(800, 900);
    await t.pumpAndSettle();
    expect(t.getCenter(grip).dx, 300);
    await drag(t, 60);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getDouble(key), 360);
    t.view.physicalSize = const Size(640, 800);
    await t.pumpAndSettle();
    expect(t.getSize(rail).width, 280);
    expect(t.getSize(find.byType(AppReadingPane)).width, 360);
    expect(prefs.getDouble(key), 360);
    t.view.physicalSize = const Size(599, 800);
    await t.pumpAndSettle();
    expect(grip, findsNothing);
    t.view.physicalSize = const Size(800, 900);
    await t.pumpAndSettle();
    expect(t.getSize(rail).width, 360);
    await drag(t, 150);
    expect(t.getSize(rail).width, 440);
  });
  testWidgets('冷启动、阻尼回弹、收起不写宽度、展开与双击清除', (t) async {
    await mount(t, saved: 320, dark: true);
    final prefs = await SharedPreferences.getInstance();
    expect(t.getCenter(grip).dx, 320);
    final finger = await t.startGesture(t.getCenter(grip));
    await finger.moveBy(const Offset(-140, 0));
    await t.pump();
    expect(t.getCenter(grip).dx, 213);
    expect(t.getSize(rail).width, 240);
    await finger.up();
    await t.pumpAndSettle();
    expect(t.getCenter(grip).dx, 240);
    await drag(t, 80);
    await drag(t, -170);
    expect(grip, findsNothing);
    expect(rail, findsNothing);
    expect(prefs.getDouble(key), 320);
    shell.currentState!.toggle();
    await t.pumpAndSettle();
    expect(t.getCenter(grip).dx, 320);
    await t.tap(grip);
    await t.pump(const Duration(milliseconds: 80));
    await t.tap(grip);
    await t.pumpAndSettle();
    expect(t.getCenter(grip).dx, 300);
    expect(prefs.containsKey(key), isFalse);
  });
  testWidgets('纵向滚动穿透热区，读屏步进与拖拽取消', (t) async {
    await mount(t);
    await t.dragFrom(
      t.getCenter(grip) - const Offset(5, 0),
      const Offset(0, -200),
    );
    await t.pumpAndSettle();
    expect(
      t.state<ScrollableState>(find.byType(Scrollable).first).position.pixels,
      greaterThan(0),
    );
    final node = t.getSemantics(find.bySemanticsLabel('调整侧栏宽度'));
    node.owner!.performAction(node.id, SemanticsAction.increase);
    await t.pumpAndSettle();
    expect(t.getCenter(grip).dx, 324);
    final finger = await t.startGesture(t.getCenter(grip));
    await finger.moveBy(const Offset(-160, 0));
    await t.pump();
    await finger.cancel();
    await t.pumpAndSettle();
    expect(t.getCenter(grip).dx, 324);
  });

  testWidgets('越过阈值可反悔，快速左甩收起，减弱动效立即恢复', (t) async {
    t.platformDispatcher.accessibilityFeaturesTestValue =
        const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(t.platformDispatcher.clearAccessibilityFeaturesTestValue);
    await mount(t);
    final finger = await t.startGesture(t.getCenter(grip));
    await finger.moveBy(const Offset(-140, 0));
    await t.pump();
    expect(t.getSize(rail).width, 240);
    await finger.moveBy(const Offset(90, 0));
    await finger.up();
    await t.pumpAndSettle();
    expect(t.getCenter(grip).dx, 250);
    await t.fling(grip, const Offset(-52, 0), 900);
    await t.pumpAndSettle();
    expect(grip, findsNothing);
    shell.currentState!.toggle();
    await t.pump();
    expect(t.getCenter(grip).dx, 250);
  });
}
