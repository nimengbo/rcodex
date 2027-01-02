import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_mention_composer.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

void main() {
  for (final width in [1000.0, 360.0]) {
    testWidgets('群输入栏附件、打断、提及定位与选人 $width', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = Size(width, 760);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetPhysicalSize);
      final controller = TextEditingController();
      final focus = FocusNode();
      addTearDown(controller.dispose);
      addTearDown(focus.dispose);
      await tester.pumpWidget(
        MaterialApp(
          theme: rcodexDesktopTheme(
            width >= 640 ? Brightness.dark : Brightness.light,
          ),
          home: Scaffold(
            body: Align(
              alignment: Alignment.bottomCenter,
              child: DesktopBotGroupComposer(
                controller: controller,
                focusNode: focus,
                members: [
                  for (var index = 0; index < 10; index++)
                    BotGroupMemberModel(
                      botId: 'bot$index',
                      canWriteFiles: true,
                      handle: 'dev$index',
                      name: '成员$index',
                      model: 'gpt-6.3-astra',
                      canSteer: true,
                    ),
                ],
                liveActivities: const [
                  BotGroupLiveActivityModel(
                    botId: 'bot0',
                    botName: '成员0',
                    status: 'running',
                    label: '执行中',
                  ),
                ],
                endpoint: const AuthConfig(
                  baseUrl: 'http://localhost',
                  username: 'test',
                  token: 'test',
                ),
                enabled: true,
                sending: false,
                onInterruptAll: () {},
                onSend:
                    ({
                      required content,
                      required attachments,
                      required preferQueue,
                      required forceInterrupt,
                    }) async => true,
              ),
            ),
          ),
        ),
      );
      Finder icon(DesktopGlyph glyph) => find.byWidgetPredicate(
        (widget) => widget is DesktopIcon && widget.glyph == glyph,
      );
      expect(
        tester.getSize(icon(DesktopGlyph.paperclip)),
        const Size.square(12),
      );
      final clip = icon(DesktopGlyph.paperclip);
      expect(
        tester.widget<DesktopIcon>(clip).color,
        RcodexDesktopTokens.of(tester.element(clip)).textMuted,
      );
      expect(
        tester.getSize(
          find.ancestor(of: clip, matching: find.byType(InkWell)).first,
        ),
        const Size.square(24),
      );
      final shellFinder = find.byType(DesktopComposerShell);
      final outer = find
          .ancestor(of: shellFinder, matching: find.byType(Padding))
          .first;
      expect(
        tester.getBottomLeft(outer).dy - tester.getBottomLeft(shellFinder).dy,
        16,
      );
      expect(tester.getSize(icon(DesktopGlyph.square)), const Size.square(16));
      await tester.enterText(find.byType(EditableText), '@');
      await tester.pumpAndSettle();
      expect(
        tester.getSize(icon(DesktopGlyph.squareFilled)),
        const Size.square(12),
      );
      final popup = find.byKey(const ValueKey('group-mention-popup'));
      final rect = tester.getRect(popup);
      final shell = tester.getRect(find.byType(DesktopComposerShell));
      expect(rect.bottom, shell.top - 6);
      expect(rect.left, shell.left);
      expect(rect.width, lessThanOrEqualTo(shell.width));
      expect(rect.height, 208);
      expect(
        find.byType(DesktopModelBrandIcon),
        width >= 640 ? findsWidgets : findsNothing,
      );
      if (width >= 640) {
        expect(rect.width, inInclusiveRange(260, 420));
        final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
        await mouse.addPointer();
        addTearDown(mouse.removePointer);
        final start = tester.getCenter(find.text('成员0'));
        await mouse.moveTo(start);
        await tester.pump();
        for (var step = 0; step < 8; step++) {
          await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
          await tester.pump();
        }
        expect(tester.getRect(find.text('成员8')).bottom, lessThan(rect.bottom));
        await mouse.moveTo(start + const Offset(1, 0));
        await tester.pump();
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        expect(controller.text, contains('@成员8'));
      } else {
        tester.view.physicalSize = const Size(340, 760);
        await tester.pumpAndSettle();
        expect(tester.getSize(popup).width, 260);
        await tester.tap(find.text('成员1'));
        expect(controller.text, contains('@成员1'));
      }
      await tester.pumpAndSettle();
      expect(popup, findsNothing);
    });
  }
}
