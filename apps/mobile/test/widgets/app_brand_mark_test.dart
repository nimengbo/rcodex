import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:remote_vibecoding_mobile/models/app_icon_preset.dart';
import 'package:remote_vibecoding_mobile/models/gateway_namespace.dart';
import 'package:remote_vibecoding_mobile/screens/app_shell.dart';
import 'package:remote_vibecoding_mobile/services/gateway_namespace_repository.dart';
import 'package:remote_vibecoding_mobile/services/local_storage_service.dart';
import 'package:remote_vibecoding_mobile/services/session_open_request_service.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_tokens.dart';
import 'package:remote_vibecoding_mobile/theme/warm_charcoal_theme.dart';
import 'package:remote_vibecoding_mobile/theme/warm_paper_theme.dart';
import 'package:remote_vibecoding_mobile/widgets/app_brand_artwork.dart';
import 'package:remote_vibecoding_mobile/widgets/app_brand_mark.dart';

void main() {
  testWidgets(
    'brand mark exposes one image semantic and paints in light theme',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.professionalLight(),
          home: const Scaffold(body: AppBrandMark(size: 72)),
        ),
      );

      expect(find.bySemanticsLabel('rCodex'), findsOneWidget);
      expect(find.byType(CustomPaint), findsWidgets);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'brand mark paints in dark theme without changing its footprint',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.developerDark(),
          home: const Scaffold(body: AppBrandMark(size: 56)),
        ),
      );

      final box = tester.getSize(find.byType(AppBrandMark));
      expect(box, const Size.square(56));
      expect(tester.takeException(), isNull);
    },
  );

  test('dot color follows chromatic primary and falls back on neutral themes', () {
    expect(
      AppBrandMark.resolveDotColor(
        AppThemeTokens.professionalLight,
        Brightness.light,
      ),
      AppThemeTokens.professionalLight.primary,
    );
    expect(
      AppBrandMark.resolveDotColor(
        AppThemeTokens.developerDark,
        Brightness.dark,
      ),
      AppThemeTokens.developerDark.primary,
    );
    expect(
      AppBrandMark.resolveDotColor(
        WarmPaperTheme.tokens,
        Brightness.light,
      ),
      WarmPaperTheme.tokens.primary,
    );
    expect(
      AppBrandMark.resolveDotColor(
        WarmCharcoalTheme.tokens,
        Brightness.dark,
      ),
      WarmCharcoalTheme.tokens.primary,
    );
    expect(
      AppBrandMark.resolveDotColor(
        WarmCharcoalTheme.tokens,
        Brightness.dark,
        accentColorOverride: const Color(0xFF10B981),
      ),
      const Color(0xFF10B981),
    );
    expect(
      AppBrandMark.resolveDotColor(
        AppThemeTokens.professionalLight,
        Brightness.light,
        iconPreset: AppIconPreset.emeraldDark,
      ),
      AppIconPreset.emeraldDark.dotColorLight,
    );
    expect(
      AppBrandMark.resolveDotColor(
        AppThemeTokens.developerDark,
        Brightness.dark,
        iconPreset: AppIconPreset.irisDark,
      ),
      AppIconPreset.irisDark.dotColorDark,
    );
  });

  testWidgets('shared brand artwork is a local decorative svg', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.professionalLight(),
        home: const Scaffold(body: AppBrandOrbitArtwork()),
      ),
    );

    expect(find.byType(SvgPicture), findsOneWidget);
    expect(
      find.byKey(const ValueKey('rcodex-brand-orbit-artwork')),
      findsOneWidget,
    );
    expect(find.bySemanticsLabel('rCodex'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('AppShell 冷启动加载态展示同构亮暗品牌页而非裸转圈', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final completer = Completer<void>();
    final repo = _PendingNamespaceRepository(completer.future);
    final openService = SessionOpenRequestService();
    addTearDown(openService.dispose);

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        darkTheme: AppThemeFactory.warmCharcoal(),
        themeMode: ThemeMode.dark,
        home: AppShell(
          namespaceRepository: repo,
          sessionOpenRequestService: openService,
        ),
      ),
    );

    final loadingScaffold = tester.widget<ColoredBox>(
      find.byKey(const ValueKey('app-shell-loading')),
    );
    expect(loadingScaffold.color, const Color(0xFF141413));
    expect(find.byType(AppBrandMark), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsNothing);

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        darkTheme: AppThemeFactory.warmCharcoal(),
        themeMode: ThemeMode.light,
        home: AppShell(
          namespaceRepository: repo,
          sessionOpenRequestService: openService,
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 300));
    final lightScaffold = tester.widget<ColoredBox>(
      find.byKey(const ValueKey('app-shell-loading')),
    );
    expect(lightScaffold.color, const Color(0xFFF7F7F5));
    completer.complete();
    await tester.pumpAndSettle();
  });
}

class _PendingNamespaceRepository extends GatewayNamespaceRepository {
  _PendingNamespaceRepository(this._gate)
    : super(localStorageService: LocalStorageService());

  final Future<void> _gate;

  @override
  Future<GatewayNamespaceState> load() async {
    await _gate;
    return super.load();
  }
}
