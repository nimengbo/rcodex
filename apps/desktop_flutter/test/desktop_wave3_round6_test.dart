// ignore_for_file: depend_on_referenced_packages

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_desktop/views/desktop_system.dart';
import 'package:rcodex_desktop/views/settings/network_proxy_panel.dart';
import 'package:rcodex_desktop/views/settings/settings_appearance_panel.dart';
import 'package:rcodex_desktop/views/settings/settings_registry.dart';
import 'package:rcodex_desktop/views/settings/ui_style_pack_validator.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

Widget _wrap(Widget child, {bool disableAnimations = false}) {
  const tokens = RcodexDesktopTokens(brightness: Brightness.dark);
  return MediaQuery(
    data: MediaQueryData(disableAnimations: disableAnimations),
    child: MaterialApp(
      theme: ThemeData(brightness: Brightness.dark, extensions: const [tokens]),
      home: Scaffold(body: SingleChildScrollView(child: child)),
    ),
  );
}

Map<String, dynamic> _validPackJson({String id = 'custom-calm'}) => {
  'schemaVersion': 1,
  'id': id,
  'name': '宁静自定义主题',
  'tokens': {
    'light': {
      'background': '#F5F4F0',
      'surface': '#FFFFFF',
      'surfaceMuted': '#E8E6DF',
      'foreground': '#141413',
      'foregroundMuted': '#514C45',
      'primary': '#1D4ED8',
      'primaryForeground': '#FFFFFF',
      'border': '#D4D2CC',
    },
    'dark': {
      'background': '#111113',
      'surface': '#212126',
      'surfaceMuted': '#141417',
      'foreground': '#F4F4F2',
      'foregroundMuted': '#B2B0B9',
      'primary': '#60A5FA',
      'primaryForeground': '#0B1120',
      'border': '#34343C',
    },
  },
};

void main() {
  group('ui_style_pack_validator', () {
    test('通过合法风格包校验并安全投影至 RcodexDesktopTokens', () {
      final res = validateUiStylePackJson(jsonEncode(_validPackJson()));
      expect(res.isValid, isTrue);
      expect(res.lightContrast, greaterThanOrEqualTo(4.5));
      expect(res.darkContrast, greaterThanOrEqualTo(4.5));

      final projected = projectStylePackToDesktopTokens(
        res.pack,
        Brightness.light,
      );
      expect(projected.accent, DesktopAccent.custom);
      expect(projected.customColor, const Color(0xFF1D4ED8));

      final fallback = projectStylePackToDesktopTokens(null, Brightness.dark);
      expect(fallback.accent, DesktopAccent.graphite);
    });

    test('拦截错误 schema、超 16KB、非法 ID、官方 ID、原型键、注入特征与低对比度', () {
      final badSchema = _validPackJson()..['schemaVersion'] = 2;
      expect(validateUiStylePackJson(jsonEncode(badSchema)).isValid, isFalse);

      final big = _validPackJson()..['description'] = 'x' * (17 * 1024);
      expect(validateUiStylePackJson(jsonEncode(big)).isValid, isFalse);

      expect(
        validateUiStylePackJson(jsonEncode(_validPackJson(id: 'BAD_ID!'))).isValid,
        isFalse,
      );
      expect(
        validateUiStylePackJson(jsonEncode(_validPackJson(id: 'default'))).isValid,
        isFalse,
      );

      final protoRaw = '{"schemaVersion":1,"id":"p-1","name":"a","__proto__":{"x":1},"tokens":{"light":{},"dark":{}}}';
      expect(
        validateUiStylePackJson(protoRaw).errors.any((e) => e.contains('原型键')),
        isTrue,
      );

      final inject = _validPackJson()..['name'] = 'javascript:alert(1)';
      expect(validateUiStylePackJson(jsonEncode(inject)).isValid, isFalse);

      final lowContrast = _validPackJson();
      (lowContrast['tokens'] as Map)['light']['foreground'] = '#CCCCCC';
      (lowContrast['tokens'] as Map)['light']['surface'] = '#FFFFFF';
      expect(
        validateUiStylePackJson(jsonEncode(lowContrast))
            .errors
            .any((e) => e.contains('对比度')),
        isTrue,
      );
    });
  });

  group('validateNetworkProxyDraft', () {
    test('校验地址协议、禁止 URL 内嵌 user:pass@ 与缺失用户名认证', () {
      expect(
        validateNetworkProxyDraft(
          enabled: true,
          httpProxy: 'http://127.0.0.1:7890',
          httpsProxy: '',
          allProxy: 'socks5://127.0.0.1:1080',
          username: 'u',
          password: 'p',
          clearAuth: false,
        ),
        isEmpty,
      );

      final embedded = validateNetworkProxyDraft(
        enabled: true,
        httpProxy: 'http://user:pass@127.0.0.1:7890',
        httpsProxy: '',
        allProxy: '',
        username: '',
        password: '',
        clearAuth: false,
      );
      expect(embedded.any((e) => e.contains('user:pass@')), isTrue);

      final passNoUser = validateNetworkProxyDraft(
        enabled: true,
        httpProxy: 'http://127.0.0.1:7890',
        httpsProxy: '',
        allProxy: '',
        username: '',
        password: 'secret',
        clearAuth: false,
      );
      expect(passNoUser.any((e) => e.contains('用户名')), isTrue);
    });
  });

  group('settings_registry', () {
    test('旧 6 栏平滑映射与中英文关键词搜索分层排序', () {
      expect(
        mapLegacySystemSection(DesktopSystemSection.overview),
        SettingsSectionId.status,
      );
      expect(
        mapLegacySystemSection(DesktopSystemSection.runtime),
        SettingsSectionId.runtime,
      );
      expect(
        mapLegacySystemSection(DesktopSystemSection.security),
        SettingsSectionId.security,
      );
      expect(
        mapLegacySystemSection(DesktopSystemSection.components),
        SettingsSectionId.components,
      );
      expect(
        mapLegacySystemSection(DesktopSystemSection.connection),
        SettingsSectionId.connection,
      );
      expect(
        mapLegacySystemSection(DesktopSystemSection.nodes),
        SettingsSectionId.nodes,
      );

      final zhHits = searchSettingsRegistry('代理');
      expect(zhHits.first.section, SettingsSectionId.proxy);

      final enHits = searchSettingsRegistry('style');
      expect(enHits.any((e) => e.section == SettingsSectionId.appearance), isTrue);

      final extHits = searchSettingsRegistry('模型');
      expect(extHits.any((e) => e.isExternal && e.externalView == 'providers'), isTrue);
    });
  });

  group('Wave 3 Round 6 Widgets', () {
    testWidgets('启用非默认风格包时置顶硬编码高对比逃生条并可一键恢复默认', (tester) async {
      await tester.pumpWidget(
        _wrap(
          SettingsAppearancePanel(
            data: null,
            themeMode: ThemeMode.dark,
            onThemeModeChanged: (_) {},
          ),
          disableAnimations: true,
        ),
      );
      await tester.pumpAndSettle();

      // 点击内置非默认风格包「暖纸阅读」
      await tester.tap(find.text('暖纸阅读'));
      await tester.pumpAndSettle();

      expect(find.text('当前风格：暖纸阅读'), findsOneWidget);
      final escapeText = tester.widget<Text>(find.text('当前风格：暖纸阅读'));
      expect(escapeText.style?.color, const Color(0xFFFFFFFF));

      // 点击逃生条「恢复默认」后逃生条消失
      await tester.tap(find.text('恢复默认').first);
      await tester.pumpAndSettle();
      expect(find.text('当前风格：暖纸阅读'), findsNothing);
    });
  });
}
