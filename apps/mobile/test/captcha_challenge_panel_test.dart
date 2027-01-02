import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/services/auth_service.dart';
import 'package:remote_vibecoding_mobile/widgets/captcha_challenge_panel.dart';
import 'package:remote_vibecoding_mobile/widgets/settings_scaffold.dart';

const _captchaSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="56" viewBox="0 0 180 56"><text x="20" y="36">3 + 4 = ?</text></svg>';

void main() {
  testWidgets('窄屏验证码图片位于输入框上方', (tester) async {
    await _pumpPanel(tester, width: 260);

    final imageTop = tester.getTopLeft(
      find.byKey(const Key('captcha-image-box')),
    );
    final inputTop = tester.getTopLeft(
      find.byKey(const Key('captcha-answer-field')),
    );

    expect(imageTop.dy, lessThan(inputTop.dy));
  });

  testWidgets('宽屏验证码保持横向布局', (tester) async {
    await _pumpPanel(tester, width: 460);

    final imageTop = tester.getTopLeft(
      find.byKey(const Key('captcha-image-box')),
    );
    final inputTop = tester.getTopLeft(
      find.byKey(const Key('captcha-answer-field')),
    );

    expect(inputTop.dx, lessThan(imageTop.dx));
    expect((inputTop.dy - imageTop.dy).abs(), lessThan(24));
  });

  testWidgets('验证码与登录表单共享圆角输入样式和52dp图像区', (tester) async {
    await _pumpPanel(tester, width: 460);

    expect(
      tester.getSize(find.byKey(const Key('captcha-image-box'))).height,
      52,
    );
    final captchaField = tester.widget<TextField>(
      find.descendant(
        of: find.byKey(const Key('captcha-answer-field')),
        matching: find.byType(TextField),
      ),
    );
    expect(captchaField.decoration?.enabledBorder, isA<OutlineInputBorder>());
    final side = captchaField.decoration!.enabledBorder!.borderSide;
    expect(side.style, BorderStyle.solid);
    expect(side.width, .5);
    expect(side.color.a, closeTo(.78, .001));
  });

  testWidgets('算术验证码只接受一个数字并使用数字键盘', (tester) async {
    final controller = TextEditingController();
    addTearDown(controller.dispose);
    await _pumpPanel(tester, width: 460, controller: controller);

    final captchaField = tester.widget<TextField>(
      find.descendant(
        of: find.byKey(const Key('captcha-answer-field')),
        matching: find.byType(TextField),
      ),
    );
    expect(captchaField.keyboardType, TextInputType.number);
    expect(captchaField.maxLength, 1);

    await tester.enterText(find.byKey(const Key('captcha-answer-field')), 'a7');
    expect(controller.text, '7');

    await tester.enterText(find.byKey(const Key('captcha-answer-field')), '12');
    expect(controller.text, '7');
  });
}

Future<void> _pumpPanel(
  WidgetTester tester, {
  required double width,
  TextEditingController? controller,
}) async {
  await tester.pumpWidget(
    MaterialApp(
      home: SettingsScaffold(
        body: Center(
          child: SizedBox(
            width: width,
            child: CaptchaChallengePanel(
              challenge: const AuthCaptchaChallenge(
                captchaId: 'captcha-1',
                imageSvg: _captchaSvg,
                expiresInSeconds: 120,
              ),
              controller: controller ?? TextEditingController(),
              loading: false,
              onRefresh: () {},
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}
