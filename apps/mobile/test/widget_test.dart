import 'package:remote_vibecoding_mobile/theme/warm_paper_theme.dart';
// This is a basic Flutter widget test.
//
// To perform an interaction with a widget in your test, use the WidgetTester
// utility in the flutter_test package. For example, you can send tap and scroll
// gestures. You can also use WidgetTester to find child widgets in the widget
// tree, read text, and verify that the values of widget properties are correct.

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:remote_vibecoding_mobile/di/service_registry.dart';
import 'package:remote_vibecoding_mobile/app.dart';
import 'package:remote_vibecoding_mobile/services/app_appearance_settings_service.dart';

void main() {
  testWidgets('app shell renders', (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({'app_locale_preset': 'zh'});
    await tester.pumpWidget(const RemoteVibeCodingApp());
    await tester.pumpAndSettle();

    // 冷启动展示扫码和手动登录；“连接网关”标题仅在设置页添加空间时出现。
    expect(find.byKey(const ValueKey('app-shell-loading')), findsNothing);
    expect(find.byKey(const ValueKey('app-shell-login')), findsOneWidget);
    expect(find.text('扫码登录').hitTestable(), findsOneWidget);
    expect(find.text('手动连接服务器'), findsOneWidget);
    await tester.tap(find.text('手动连接服务器'));
    await tester.pumpAndSettle();
    expect(find.text('登录并进入'), findsOneWidget);
    expect(
      tester.widget<MaterialApp>(find.byType(MaterialApp)).themeMode,
      ThemeMode.system,
    );
  });

  testWidgets('暖纸浅色在深色系统下仍为浅色且切换后可恢复', (tester) async {
    SharedPreferences.setMockInitialValues({
      'app_locale_preset': 'zh',
      'app_theme_preset': 'warmPaper',
    });
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
    addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
    await tester.pumpWidget(const RemoteVibeCodingApp());
    await tester.pumpAndSettle();

    MaterialApp app() => tester.widget<MaterialApp>(find.byType(MaterialApp));
    expect(app().themeMode, ThemeMode.light);
    expect(app().theme!.scaffoldBackgroundColor, WarmPaperTheme.tokens.pageBackground);
    expect(app().theme!.colorScheme.primary, WarmPaperTheme.tokens.primary);

    final service = ServiceRegistry.appAppearanceSettings;
    expect(service.themePreset.storageValue, 'warmPaper');
    await service.saveThemePreset(AppThemePreset.developerDark);
    await tester.pumpAndSettle();
    expect(app().themeMode, ThemeMode.dark);

    await service.saveThemePreset(
      AppThemePreset.fromStorageValue('warmPaper'),
    );
    await tester.pumpAndSettle();
    expect(app().theme!.scaffoldBackgroundColor, WarmPaperTheme.tokens.pageBackground);
    expect((await service.loadThemePreset()).storageValue, 'warmPaper');
    expect(tester.takeException(), isNull);
  });
}
