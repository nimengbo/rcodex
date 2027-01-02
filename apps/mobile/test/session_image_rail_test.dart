import 'package:flutter/services.dart';
import 'dart:convert';
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/l10n/app_locale_preset.dart';
import 'package:remote_vibecoding_mobile/l10n/app_text.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/chat_message.dart';
import 'package:remote_vibecoding_mobile/models/generated_chat_image.dart';
import 'package:remote_vibecoding_mobile/models/remote_session.dart';
import 'package:remote_vibecoding_mobile/models/session_conversation_render_row.dart';
import 'package:remote_vibecoding_mobile/models/session_plan_snapshot.dart';
import 'package:remote_vibecoding_mobile/services/session_conversation_position_controller.dart';
import 'package:remote_vibecoding_mobile/services/session_image_catalog.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/widgets/chat_image_preview.dart';
import 'package:remote_vibecoding_mobile/widgets/running_mascot_indicator.dart';
import 'package:remote_vibecoding_mobile/widgets/session_detail/session_detail_scaffold.dart';
import 'package:remote_vibecoding_mobile/widgets/session_detail/session_image_rail.dart';
import 'package:remote_vibecoding_mobile/widgets/session_detail/session_image_thumbnail.dart';
import 'support/settings_review.dart';

const _config = AuthConfig(
  baseUrl: 'http://127.0.0.1:8787',
  username: 'test',
  token: 'test',
);
const _rail = ValueKey('session-image-rail');
late List<SessionImageItem> _images;

// 会话页的吉祥物会持续呼吸，不等待全页面停止动画；为路由和吸附留出有限帧。
Future<void> _pumpUi(WidgetTester tester) async {
  for (var i = 0; i < 100; i++) {
    await tester.pump(const Duration(milliseconds: 16));
  }
  final context = tester.element(find.byType(MaterialApp).first);
  await tester.runAsync(
    () => Future.wait([
      for (final image in tester.widgetList<Image>(find.byType(Image)))
        precacheImage(image.image, context),
    ]).timeout(const Duration(seconds: 5)),
  );
  await tester.pump();
}

void main() {
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
  });
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() async {
    await loadSettingsReviewFonts();
    _images = [];
    for (var i = 0; i < 6; i++) {
      final recorder = ui.PictureRecorder();
      final canvas = Canvas(recorder);
      final color = [
        Colors.blue,
        Colors.teal,
        Colors.deepPurple,
        Colors.orange,
        Colors.pink,
        Colors.indigo,
      ][i];
      canvas.drawRect(
        const Rect.fromLTWH(0, 0, 160, 160),
        Paint()..color = color.shade100,
      );
      canvas.drawCircle(
        Offset(110 - i * 4, 45),
        24,
        Paint()..color = Colors.white,
      );
      canvas.drawPath(
        Path()
          ..moveTo(0, 150)
          ..lineTo(65, 60)
          ..lineTo(160, 160)
          ..close(),
        Paint()..color = color.shade700,
      );
      canvas.drawPath(
        Path()
          ..moveTo(30, 160)
          ..lineTo(120, 95)
          ..lineTo(160, 160)
          ..close(),
        Paint()..color = color.shade400,
      );
      final picture = recorder.endRecording();
      final image = await picture.toImage(160, 160);
      final bytes = (await image.toByteData(
        format: ui.ImageByteFormat.png,
      ))!.buffer.asUint8List();
      image.dispose();
      picture.dispose();
      _images.add(
        SessionImageItem(
          key: '$i',
          source: 'sample-$i.png',
          label: '图片 ${i + 1}',
          generatedImage: GeneratedChatImageModel(
            imageId: '$i',
            sha256: '',
            mimeType: 'image/png',
            byteSize: bytes.length,
            relativePath: 'sample-$i.png',
            historyAvailable: false,
            base64: base64Encode(bytes),
          ),
        ),
      );
    }
  });

  for (final theme in {
    'light': AppThemeFactory.professionalLight(),
    'dark': AppThemeFactory.developerDark(),
    'warmPaper': AppThemeFactory.warmPaper(),
  }.entries) {
    for (final size in [const Size(390, 844), const Size(320, 640)]) {
      testWidgets('浮图不改变流水几何、滚轮中间大且吸附 ${theme.key} $size', (tester) async {
        tester.view.physicalSize = size;
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final position = SessionConversationPositionController();
        final input = TextEditingController();
        final boundary = GlobalKey();
        final list = GlobalKey();
        addTearDown(position.dispose);
        addTearDown(input.dispose);
        Future<void> mount(List<SessionImageItem> images) async {
          await tester.pumpWidget(
            MaterialApp(
              theme: theme.value,
              home: RepaintBoundary(
                key: boundary,
                child: _page(position, input, list, images),
              ),
            ),
          );
          await _pumpUi(tester);
        }

        await mount([]);
        final rect = tester.getRect(find.byKey(list));
        final offset = position.scrollController.offset;
        await mount(_images);
        expect(tester.getRect(find.byKey(list)), rect);
        expect(position.scrollController.offset, offset);
        await captureSettingsReview(
          tester,
          boundary,
          'images-${theme.key}-${size.width.toInt()}-initial',
        );
        await _pumpUi(tester);
        expect(tester.getRect(find.byKey(list)), rect);
        expect(position.scrollController.offset, offset);
        final wheel = find.byType(ListWheelScrollView);
        expect(wheel, findsOneWidget);
        await tester.drag(wheel, const Offset(0, -145));
        await _pumpUi(tester);
        final controller =
            tester.widget<ListWheelScrollView>(wheel).controller!
                as FixedExtentScrollController;
        expect(controller.selectedItem, greaterThan(0));
        expect(
          controller.offset,
          // Flutter 的弹簧以一个物理像素作为停止容差。
          closeTo(controller.selectedItem * 92, 1),
        );
        expect(controller.position.isScrollingNotifier.value, isFalse);
        final center = controller.selectedItem;
        final scale = tester
            .widget<Transform>(
              find.byKey(ValueKey('session-image-scale-$center')),
            )
            .transform
            .storage[0];
        final side = tester
            .widget<Transform>(
              find.byKey(ValueKey('session-image-scale-${center - 1}')),
            )
            .transform
            .storage[0];
        expect(scale, greaterThan(side));
        expect(scale, closeTo(1.12, .01));
        expect(position.scrollController.offset, offset);
        await captureSettingsReview(
          tester,
          boundary,
          'images-${theme.key}-${size.width.toInt()}-wheel',
        );
        final railRect = tester.getRect(
          find.byKey(const ValueKey('session-image-rail')),
        );
        expect(railRect.right, closeTo(size.width - 6, 1));
        expect((railRect.center.dy - rect.center.dy).abs(), lessThan(24));
        expect(
          find.byKey(const ValueKey('session-image-rail-toggle')),
          findsNothing,
        );
        final centerImage = find.descendant(
          of: find.byKey(ValueKey('session-image-scale-$center')),
          matching: find.byType(SessionImageThumbnail),
        );
        expect(tester.getRect(centerImage).width, inInclusiveRange(88, 91));
        expect(
          railRect.top,
          greaterThan(tester.getRect(find.byType(AppBar)).bottom),
        );
        expect(
          railRect.top,
          greaterThanOrEqualTo(
            tester
                    .getRect(
                      find.byKey(
                        const ValueKey('session-plan-floating-panel-toggle'),
                      ),
                    )
                    .bottom +
                7,
          ),
        );
        // 点击真正缩略图打开已有查看器，返回后锚点不跳。
        final thumb = find.descendant(
          of: find.byKey(ValueKey('session-image-scale-$center')),
          matching: find.byKey(const ValueKey('chat-image-preview')),
        );
        await tester.tap(thumb);
        await _pumpUi(tester);
        expect(find.byType(ChatImageViewerScreen), findsOneWidget);
        expect(find.text('${center + 1} / ${_images.length}'), findsOneWidget);
        await tester.drag(find.byType(PageView), Offset(-size.width * .75, 0));
        await _pumpUi(tester);
        expect(find.text('${center + 2} / ${_images.length}'), findsOneWidget);
        await tester.pump(const Duration(seconds: 10));
        Navigator.of(tester.element(find.byType(ChatImageViewerScreen))).pop();
        await _pumpUi(tester);
        expect(controller.selectedItem, center + 1);
        expect(position.scrollController.offset, offset);
        expect(
          find.byKey(const ValueKey('session-image-dock-handle')),
          findsNothing,
        );
        final currentPreview = find.descendant(
          of: find.byKey(ValueKey('session-image-scale-${center + 1}')),
          matching: find.byType(ChatImagePreview),
        );
        final source = tester.widget<ChatImagePreview>(currentPreview).source;
        final previewState = tester.state(currentPreview);
        await tester.pump(const Duration(seconds: 4));
        await tester.pump(const Duration(milliseconds: 220));
        await tester.pump();
        final handle = find.byKey(const ValueKey('session-image-dock-handle'));
        expect(handle, findsOneWidget);
        expect(tester.getRect(find.byKey(list)), rect);
        expect(position.scrollController.offset, offset);
        expect(tester.getRect(handle).right, closeTo(size.width, 1));
        expect(find.byType(ListWheelScrollView), findsNothing);
        await captureSettingsReview(
          tester,
          boundary,
          'images-${theme.key}-${size.width.toInt()}-docked',
        );
        await tester.tap(handle);
        await _pumpUi(tester);
        expect(controller.selectedItem, center + 1);
        expect(
          tester.widget<ChatImagePreview>(currentPreview).source,
          same(source),
        );
        expect(tester.state(currentPreview), same(previewState));
        // 正文拖动后保持缩边，停止时不会把图片滚轮重新弹出来。
        await tester.dragFrom(
          Offset(60, rect.center.dy),
          const Offset(0, -120),
        );
        await _pumpUi(tester);
        expect(find.byType(ListWheelScrollView), findsNothing);
        expect(handle.hitTestable(), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
      });
    }
  }

  testWidgets('正文拖动平滑缩边，手势期间入口可见，停止后不自动弹回', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final position = SessionConversationPositionController();
    final input = TextEditingController();
    final list = GlobalKey();
    final boundary = GlobalKey();
    addTearDown(position.dispose);
    addTearDown(input.dispose);
    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.professionalLight(),
        home: RepaintBoundary(
          key: boundary,
          child: _page(position, input, list, _images),
        ),
      ),
    );
    await _pumpUi(tester);
    final rect = tester.getRect(find.byKey(_rail));
    final body = tester.getRect(find.byKey(list));
    final gesture = await tester.startGesture(Offset(60, body.center.dy));
    await gesture.moveBy(const Offset(0, -90));
    await tester.pump();
    final handle = find.byKey(const ValueKey('session-image-dock-handle'));
    expect(handle, findsOneWidget);
    await tester.pump(const Duration(milliseconds: 80));
    final sliding = tester.getRect(find.byKey(_rail));
    expect(sliding.left, greaterThan(rect.left));
    expect(sliding.left, lessThan(rect.left + 118));
    await captureSettingsReview(
      tester,
      boundary,
      'images-body-drag-transition',
    );
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump();
    expect(handle.hitTestable(), findsOneWidget);
    expect(find.byType(ListWheelScrollView), findsNothing);
    await gesture.up();
    await _pumpUi(tester);
    expect(handle.hitTestable(), findsOneWidget);
    expect(find.byType(ListWheelScrollView), findsNothing);
    await captureSettingsReview(tester, boundary, 'images-body-drag-stopped');
    await tester.tap(handle);
    await _pumpUi(tester);
    expect(find.byType(ListWheelScrollView), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('程序跟随滚动不闪隐藏，也不反复延长闲置缩边时间', (tester) async {
    final position = SessionConversationPositionController();
    final input = TextEditingController();
    addTearDown(position.dispose);
    addTearDown(input.dispose);
    await tester.pumpWidget(
      MaterialApp(home: _page(position, input, GlobalKey(), _images)),
    );
    await _pumpUi(tester);
    final controller = position.scrollController;
    for (var i = 0; i < 12; i++) {
      final animation = controller.animateTo(
        i.isEven ? 60 : 120,
        duration: const Duration(milliseconds: 200),
        curve: Curves.linear,
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      if (i == 0) expect(find.byKey(_rail), findsOneWidget);
      await tester.pump(const Duration(milliseconds: 150));
      await tester.pump(const Duration(milliseconds: 10));
      await animation;
      await tester.pump(const Duration(milliseconds: 200));
    }
    expect(
      find.byKey(const ValueKey('session-image-dock-handle')),
      findsOneWidget,
    );
    expect(find.byType(ListWheelScrollView), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('系统无障碍标志开启仍自动缩边，仅图片实际读屏焦点暂停', (tester) async {
    final semantics = tester.ensureSemantics();
    try {
      final position = SessionConversationPositionController();
      final input = TextEditingController();
      addTearDown(position.dispose);
      addTearDown(input.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: MediaQuery(
            data: const MediaQueryData(accessibleNavigation: true),
            child: _page(position, input, GlobalKey(), _images),
          ),
        ),
      );
      await _pumpUi(tester);
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(milliseconds: 220));
      await tester.pump();
      final handle = find.byKey(const ValueKey('session-image-dock-handle'));
      expect(handle, findsOneWidget);
      await tester.tap(handle);
      await _pumpUi(tester);
      final wheel = find.semantics.byLabel('会话图片').first;
      tester.semantics.didGainAccessibilityFocus(wheel);
      await tester.pump();
      await tester.pump(const Duration(seconds: 10));
      expect(find.byType(ListWheelScrollView), findsOneWidget);
      final image = find.semantics.byLabel('图片 1/6').first;
      tester.semantics.didGainAccessibilityFocus(image);
      tester.semantics.didLoseAccessibilityFocus(wheel);
      await tester.pump();
      await tester.pump(const Duration(seconds: 10));
      expect(find.byType(ListWheelScrollView), findsOneWidget);
      expect(handle, findsNothing);
      tester.semantics.didLoseAccessibilityFocus(image);
      await tester.pump();
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(milliseconds: 220));
      await tester.pump();
      expect(handle, findsOneWidget);
      await tester.pumpWidget(const SizedBox.shrink());
    } finally {
      semantics.dispose();
    }
  });

  testWidgets('键盘与搜索避让，正文滚动持续缩边；删除图片及切会话复位', (tester) async {
    final collapseRequests = ValueNotifier(0);
    addTearDown(collapseRequests.dispose);
    Future<void> mount({
      bool suppressed = false,
      String sessionId = 's',
      List<SessionImageItem>? images,
      AuthConfig config = _config,
    }) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Align(
              alignment: Alignment.centerRight,
              child: SessionImageRail(
                images: images ?? _images,
                gatewayConfig: config,
                namespaceId: 'n',
                sessionId: sessionId,
                collapseRequests: collapseRequests,
                suppressed: suppressed,
                maxHeight: 272,
              ),
            ),
          ),
        ),
      );
      await _pumpUi(tester);
    }

    await mount();
    await _pumpUi(tester);
    expect(find.byType(ListWheelScrollView), findsOneWidget);
    await mount(suppressed: true);
    expect(find.byKey(_rail).hitTestable(), findsNothing);
    await mount();
    expect(find.byType(ListWheelScrollView), findsOneWidget);
    await _pumpUi(tester);
    collapseRequests.value++;
    await tester.pump();
    expect(find.byKey(_rail).hitTestable(), findsNothing);
    await tester.pump(const Duration(milliseconds: 220));
    await tester.pump();
    expect(find.byType(ListWheelScrollView), findsNothing);
    expect(
      find.byKey(const ValueKey('session-image-dock-handle')),
      findsOneWidget,
    );
    await mount(sessionId: 'other');
    expect(find.byType(ListWheelScrollView), findsOneWidget);
    await mount(images: []);
    expect(find.byKey(_rail), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('真实键盘与搜索隐藏滚轮，恢复后保持当前图片', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetViewInsets);
    final position = SessionConversationPositionController();
    final input = TextEditingController();
    final list = GlobalKey();
    addTearDown(position.dispose);
    addTearDown(input.dispose);
    Future<void> mount({
      bool searching = false,
      bool planCollapsed = true,
    }) async {
      await tester.pumpWidget(
        MaterialApp(
          home: _page(
            position,
            input,
            list,
            _images,
            searchToolbar: searching ? const Text('搜索') : null,
            planCollapsed: planCollapsed,
          ),
        ),
      );
      await _pumpUi(tester);
    }

    await mount();
    await _pumpUi(tester);
    tester.view.viewInsets = const FakeViewPadding(bottom: 280);
    await _pumpUi(tester);
    expect(find.byKey(_rail).hitTestable(), findsNothing);
    tester.view.viewInsets = const FakeViewPadding();
    await _pumpUi(tester);
    expect(find.byKey(_rail).hitTestable(), findsOneWidget);
    expect(find.byType(ListWheelScrollView), findsOneWidget);
    await _pumpUi(tester);
    await mount(searching: true);
    expect(find.byKey(_rail).hitTestable(), findsNothing);
    await mount();
    expect(find.byType(ListWheelScrollView), findsOneWidget);
    await mount(planCollapsed: false);
    expect(find.byKey(_rail).hitTestable(), findsNothing);
    await mount();
    expect(find.byKey(_rail).hitTestable(), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  for (final size in [const Size(320, 480), const Size(844, 430)]) {
    testWidgets('小屏与横屏直接点开大图且不侵占导航和输入区 $size', (tester) async {
      tester.view.physicalSize = size;
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final position = SessionConversationPositionController();
      final input = TextEditingController();
      final boundary = GlobalKey();
      addTearDown(position.dispose);
      addTearDown(input.dispose);
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.professionalLight(),
          home: RepaintBoundary(
            key: boundary,
            child: _page(position, input, GlobalKey(), _images),
          ),
        ),
      );
      await _pumpUi(tester);
      final rail = tester.widget<SessionImageRail>(
        find.byType(SessionImageRail),
      );
      if (rail.maxHeight < 80) {
        // 横屏正文区不足一张缩略图时隐藏，避免遮住导航和输入。
        expect(find.byKey(_rail), findsNothing);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        return;
      }
      expect(rail.maxHeight, lessThanOrEqualTo(179));
      expect(find.byType(ListWheelScrollView), findsOneWidget);
      final rect = tester.getRect(find.byKey(_rail));
      expect(rect.top, greaterThan(tester.getRect(find.byType(AppBar)).bottom));
      expect(
        rect.bottom,
        lessThan(tester.getRect(find.byType(TextField).first).top),
      );
      await captureSettingsReview(
        tester,
        boundary,
        'images-small-${size.width.toInt()}',
      );
      await tester.tap(find.byKey(const ValueKey('chat-image-preview')).first);
      await _pumpUi(tester);
      expect(find.byType(ChatImageViewerScreen), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }

  testWidgets('新图保留选择，120次无关重建复用图片源，正文缩边后展开不跳选中项', (tester) async {
    final collapseRequests = ValueNotifier(0);
    addTearDown(collapseRequests.dispose);
    Future<void> mount(List<SessionImageItem> images) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SessionImageRail(
                images: images,
                gatewayConfig: _config.copyWith(),
                namespaceId: 'n',
                sessionId: 's',
                collapseRequests: collapseRequests,
                maxHeight: 272,
              ),
            ),
          ),
        ),
      );
      await tester.pump();
    }

    await mount(_images.take(5).toList());
    final preview = tester
        .widget<ChatImagePreview>(find.byType(ChatImagePreview).first)
        .source;
    for (var i = 0; i < 120; i++) {
      await mount(_images.take(5).toList());
      expect(
        tester
            .widget<ChatImagePreview>(find.byType(ChatImagePreview).first)
            .source,
        same(preview),
      );
    }
    await _pumpUi(tester);
    await tester.drag(find.byType(ListWheelScrollView), const Offset(0, -145));
    await _pumpUi(tester);
    FixedExtentScrollController controller() =>
        tester
                .widget<ListWheelScrollView>(
                  find.byType(ListWheelScrollView, skipOffstage: false),
                )
                .controller!
            as FixedExtentScrollController;
    final selected = controller().selectedItem;
    await mount([_images.last, ..._images.take(5)]);
    await _pumpUi(tester);
    expect(controller().selectedItem, selected + 1);
    await _pumpUi(tester);
    await _pumpUi(tester);
    expect(controller().selectedItem, selected + 1);
    await _pumpUi(tester);
    collapseRequests.value++;
    await tester.pump();
    expect(find.byType(ListWheelScrollView), findsNothing);
    await tester.pump();
    expect(
      find.byKey(const ValueKey('session-image-dock-handle')),
      findsOneWidget,
    );
    await tester.tap(find.byKey(const ValueKey('session-image-dock-handle')));
    await _pumpUi(tester);
    expect(controller().selectedItem, selected + 1);
    await mount(_images);
    await _pumpUi(tester);
    expect(controller().selectedItem, selected);
    expect(tester.takeException(), isNull);
  });

  testWidgets('仅一张时直接进入预览，极低高度不遮挡流水', (tester) async {
    final collapseRequests = ValueNotifier(0);
    addTearDown(collapseRequests.dispose);
    Future<void> mount(double height) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SessionImageRail(
                images: [_images.first],
                gatewayConfig: _config,
                namespaceId: 'n',
                sessionId: 's',
                collapseRequests: collapseRequests,
                maxHeight: height,
              ),
            ),
          ),
        ),
      );
      await _pumpUi(tester);
    }

    await mount(272);
    await tester.tap(find.byKey(const ValueKey('chat-image-preview')).first);
    await _pumpUi(tester);
    expect(find.byType(ChatImageViewerScreen), findsOneWidget);
    Navigator.of(tester.element(find.byType(ChatImageViewerScreen))).pop();
    await _pumpUi(tester);
    await mount(40);
    expect(find.byKey(_rail), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('英文双倍字号与减少动画下可访问选择可用', (tester) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    AppText.setLocalePreset(AppLocalePreset.en);
    addTearDown(() => AppText.setLocalePreset(AppLocalePreset.system));
    final position = SessionConversationPositionController();
    final input = TextEditingController();
    addTearDown(position.dispose);
    addTearDown(input.dispose);
    final boundary = GlobalKey();
    final semantics = tester.ensureSemantics();
    try {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.professionalLight(),
          home: MediaQuery(
            data: const MediaQueryData(
              size: Size(320, 640),
              textScaler: TextScaler.linear(2),
              disableAnimations: true,
              accessibleNavigation: true,
            ),
            child: RepaintBoundary(
              key: boundary,
              child: _page(position, input, GlobalKey(), _images),
            ),
          ),
        ),
      );
      await _pumpUi(tester);
      expect(find.bySemanticsLabel('Session images'), findsWidgets);
      await _pumpUi(tester);
      final control = tester
          .widgetList<Semantics>(find.byType(Semantics))
          .firstWhere((w) => w.properties.onIncrease != null);
      control.properties.onIncrease!();
      await _pumpUi(tester);
      final wheel = tester.widget<ListWheelScrollView>(
        find.byType(ListWheelScrollView),
      );
      expect(
        (wheel.controller! as FixedExtentScrollController).selectedItem,
        1,
      );
      expect(
        tester.getRect(find.byKey(const ValueKey('session-image-rail'))).top,
        greaterThanOrEqualTo(
          tester
                  .getRect(
                    find.byKey(
                      const ValueKey('session-plan-floating-panel-toggle'),
                    ),
                  )
                  .bottom +
              7,
        ),
      );
      await captureSettingsReview(
        tester,
        boundary,
        'images-en-large-text-reduced-motion',
      );
      tester.view.physicalSize = const Size(480, 640);
      await _pumpUi(tester);
      expect(
        tester.getRect(find.byKey(const ValueKey('session-image-rail'))).top,
        greaterThanOrEqualTo(
          tester
                  .getRect(
                    find.byKey(
                      const ValueKey('session-plan-floating-panel-toggle'),
                    ),
                  )
                  .bottom +
              7,
        ),
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    } finally {
      semantics.dispose();
    }
  });
}

SessionDetailScaffold _page(
  SessionConversationPositionController position,
  TextEditingController input,
  GlobalKey list,
  List<SessionImageItem> images, {
  Widget? searchToolbar,
  bool planCollapsed = true,
}) => SessionDetailScaffold(
  showAppBar: true,
  searchToolbar: searchToolbar,
  onOpenSessionList: () {},
  title: '图片与会话记录',
  onScrollToTop: () {},
  canInterruptTurn: false,
  showInterruptProgress: false,
  onInterruptTurn: () {},
  onOpenActions: () {},
  onOpenAddActions: () {},
  onOpenPendingActions: () {},
  pendingApprovalCount: 0,
  pendingInputCount: 0,
  inputController: input,
  canSubmitFollowUp: true,
  submittingPrompt: false,
  statusText: '已完成',
  runtimeConfigControl: null,
  permissionControl: null,
  mascotState: SessionMascotState.idle,
  inputActionLabel: '发送',
  onSubmitFollowUp: () {},
  pendingAttachments: const [],
  pendingWorkspaceFileRefs: const [],
  pickingAttachment: false,
  onRemoveAttachment: (_) {},
  onRemoveWorkspaceFileRef: (_) {},
  loading: false,
  session: RemoteSessionModel.fromJson({
    'id': 's',
    'title': '图片与会话记录',
    'status': 'completed',
    'workspacePath': '/workspace',
    'provider': 'codex',
    'createdAt': '2026-10-21T00:00:00Z',
    'lastUpdatedAt': '2026-10-21T00:00:00Z',
  }),
  errorMessage: null,
  conversationRows: [
    for (var i = 0; i < 35; i++)
      SessionConversationMessageRow(
        id: 'm$i',
        message: ChatMessageModel(
          id: 'm$i',
          type: i.isEven ? 'assistant' : 'user',
          text: i.isEven ? '这里是完整的会话内容，查看图片时，正文仍保持原来的宽度和阅读位置。' : '继续检查图片和处理过程。',
          timestamp: '2026-10-21T00:00:00Z',
          isComplete: true,
        ),
      ),
  ],
  images: images,
  onToggleStageProcess: (_) {},
  isTurnFileListExpanded: (_) => false,
  onToggleTurnFileList: (_) {},
  onOpenTurnFile: (_) {},
  onReviewAllFiles: () {},
  onRetry: () {},
  onBack: () {},
  canLoadOlderEvents: false,
  onTopRefresh: () async {},
  positionController: position,
  conversationListKey: list,
  messageListTopPadding: 56,
  loadingOlderEvents: false,
  hasMoreOlderEvents: false,
  hasLoadedOlderEvents: false,
  onLoadOlderEvents: () async {},
  gatewayConfig: _config,
  namespaceId: 'n',
  sessionId: 's',
  planSnapshot: const SessionPlanSnapshotModel(
    sessionId: 's',
    threadId: 't',
    turnId: 'turn',
    updatedAt: '',
    steps: [
      SessionPlanStepModel(
        step: '检查图片与会话布局',
        status: SessionPlanStepModel.inProgress,
      ),
    ],
  ),
  subagentSnapshot: null,
  planPanelCollapsed: planCollapsed,
  onTogglePlanCollapsed: () {},
);
