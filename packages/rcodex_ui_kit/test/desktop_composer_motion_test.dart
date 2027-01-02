import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

const _capture = bool.fromEnvironment('CAPTURE_AMBIENT_MOTION');

void main() {
  final key = GlobalKey();
  Widget shell({
    bool busy = true,
    bool reduced = false,
    bool active = true,
    bool joined = false,
    double width = 720,
    Brightness brightness = Brightness.light,
  }) => MaterialApp(
    theme: rcodexDesktopTheme(brightness),
    home: Center(
      child: TickerMode(
        enabled: active,
        child: MediaQuery(
          data: MediaQueryData(disableAnimations: reduced),
          child: RepaintBoundary(
            key: key,
            child: DesktopComposerShell(
              busy: busy,
              dockJoined: joined,
              child: SizedBox(width: width, height: 120),
            ),
          ),
        ),
      ),
    ),
  );

  Future<Uint8List> pixels(WidgetTester tester) async {
    final boundary =
        key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    return (await tester.runAsync(() async {
      final image = await boundary.toImage();
      final data = await image.toByteData();
      image.dispose();
      return data!.buffer.asUint8List();
    }))!;
  }

  testWidgets('减弱动效固定柔边，窄屏贴合不启动循环', (tester) async {
    await tester.pumpWidget(
      shell(
        reduced: true,
        width: 30,
        joined: true,
        brightness: Brightness.dark,
      ),
    );
    await tester.pumpAndSettle();
    final first = await pixels(tester);
    await tester.pump(const Duration(seconds: 1));
    expect(await pixels(tester), first);
    expect(tester.binding.transientCallbackCount, 0);
  });

  testWidgets('执行中可选中文本，光带不拦截编辑器事件或重建正文', (tester) async {
    final controller = TextEditingController(text: 'input');
    addTearDown(controller.dispose);
    var builds = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Material(
          child: Center(
            child: DesktopComposerShell(
              busy: true,
              child: Builder(
                builder: (context) {
                  builds++;
                  return TextField(controller: controller);
                },
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.byType(TextField));
    await tester.pump();
    expect(tester.testTextInput.isVisible, isTrue);
    const selection = TextSelection(baseOffset: 1, extentOffset: 4);
    controller.selection = selection;
    final count = builds;
    await tester.pump(const Duration(milliseconds: 700));
    await tester.pump(const Duration(milliseconds: 700));
    expect(controller.selection, selection);
    expect(builds, count);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  // 固定帧测试显式打开环境动画，避免常规 widget 用例的 pumpAndSettle 无法结束。
  if (!_capture) return;
  testWidgets('暗色执行态从静止淡入，退出后释放时钟', (tester) async {
    await tester.pumpWidget(shell(busy: false, brightness: Brightness.dark));
    await tester.pumpWidget(shell(brightness: Brightness.dark));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 373));
    final frame = await pixels(tester);
    expect(frame[360 * 4], closeTo(220, 3));
    await tester.pumpWidget(shell(busy: false, brightness: Brightness.dark));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 160));
    expect(tester.binding.transientCallbackCount, greaterThan(0));
    await tester.pump(const Duration(milliseconds: 160));
    // AnimationController 在经过结束时间后的第一帧注销回调。
    await tester.pump(const Duration(milliseconds: 17));
    expect(tester.binding.transientCallbackCount, 0);
  });
  testWidgets('318° 主色绕行，0 与 3200ms 均有光，内层像素稳定', (tester) async {
    await tester.pumpWidget(shell());
    await tester.pump();
    final first = await pixels(tester);
    int green(Uint8List data, int x, int y) => data[4 * (720 * y + x) + 1];
    expect(green(first, 306, 0), lessThan(90));
    var elapsed = 0;
    for (final (ms, x, y) in [
      (373, 360, 0),
      (1173, 719, 60),
      (1973, 360, 119),
      (2773, 0, 60),
      (3200, 306, 0),
    ]) {
      await tester.pump(Duration(milliseconds: ms - elapsed));
      elapsed = ms;
      final frame = await pixels(tester);
      expect(green(frame, x, y), lessThan(90), reason: '主色到达时间 $ms');
      expect(green(frame, 360, 60), green(first, 360, 60));
    }
    await tester.pumpWidget(shell(busy: false));
    await tester.pumpAndSettle();
    expect(tester.binding.transientCallbackCount, 0);
  });
  testWidgets('顶缘 2.8s 往返，按半周期缓动和改变透明度，停表恢复', (tester) async {
    await tester.pumpWidget(shell());
    await tester.pump();
    var elapsed = 0;
    // 采样第二行，避开 1px 的环形光带。位置参考 Chromium 的计算样式。
    for (final (ms, x, opacity) in [
      (0, 30, .25),
      (400, 142, .3603),
      (700, 360, .575),
      (1400, 690, .9),
      (2100, 360, .575),
      (2400, 142, .3603),
      (2800, 30, .25),
    ]) {
      await tester.pump(Duration(milliseconds: ms - elapsed));
      elapsed = ms;
      final frame = await pixels(tester);
      int green(int i) => frame[4 * (720 + i) + 1];
      final peak = [
        for (var i = 20; i < 700; i++) green(i),
      ].reduce((a, b) => a < b ? a : b);
      expect(green(x), closeTo(peak, 2), reason: '顶缘峰值位置 $ms');
      expect(green(x), closeTo(255 - (255 - 78) * .5 * .72 * opacity, 3));
    }
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpWidget(shell(active: false));
    final still = await pixels(tester);
    await tester.pump(const Duration(seconds: 2));
    expect(await pixels(tester), still);
    expect(tester.binding.transientCallbackCount, 0);
    await tester.pumpWidget(shell());
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(await pixels(tester), isNot(still));
    await tester.pumpWidget(shell(reduced: true));
    await tester.pumpAndSettle();
    expect(tester.binding.transientCallbackCount, 0);
  });
}
