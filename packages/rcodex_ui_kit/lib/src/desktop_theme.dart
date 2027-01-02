import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import 'desktop_tokens.dart';

abstract final class DesktopType {
  static const uiFamily = 'packages/rcodex_ui_kit/Geist';
  static List<String> get sansFallback =>
      defaultTargetPlatform == TargetPlatform.windows
      ? const ['Microsoft YaHei', 'Microsoft YaHei UI', 'Noto Sans CJK SC']
      : _defaultSansFallback;
  static const _defaultSansFallback = [
    'PingFang SC',
    'Hiragino Sans GB',
    'Microsoft YaHei UI',
    'Microsoft YaHei',
    'Noto Sans CJK SC',
  ];
  static const figures = [FontFeature.tabularFigures()];
  static const display = TextStyle(
    fontSize: 20,
    fontWeight: FontWeight.w600,
    height: 1.30,
    letterSpacing: -0.3,
  );
  static const title = TextStyle(
    fontSize: 16,
    fontWeight: FontWeight.w600,
    height: 1.35,
    letterSpacing: -0.2,
  );
  static const body = TextStyle(
    fontSize: 14,
    fontWeight: FontWeight.w400,
    height: 1.58,
  );
  static const ui = TextStyle(
    fontSize: 13,
    fontWeight: FontWeight.w500,
    height: 1.40,
  );
  static const caption = TextStyle(
    fontSize: 12,
    fontWeight: FontWeight.w400,
    height: 1.40,
  );
  static const micro = TextStyle(
    fontSize: 11,
    fontWeight: FontWeight.w600,
    height: 1.30,
    letterSpacing: 0.2,
  );
  static TextStyle get code => defaultTargetPlatform == TargetPlatform.windows
      ? _windowsCode
      : _defaultCode;
  static const _windowsCode = TextStyle(
    fontFamily: 'Consolas',
    fontFamilyFallback: [
      'Liberation Mono',
      'Courier New',
      'Microsoft YaHei',
      'Microsoft YaHei UI',
      'Noto Sans CJK SC',
    ],
    fontFeatures: figures,
    fontSize: 12.5,
    height: 1.55,
  );
  static const _defaultCode = TextStyle(
    fontFamily: 'packages/rcodex_ui_kit/JetBrains Mono',
    fontFamilyFallback: [
      'SF Mono',
      'Menlo',
      'Consolas',
      'PingFang SC',
      'Microsoft YaHei UI',
      'Noto Sans CJK SC',
      'Noto Sans SC',
    ],
    fontFeatures: figures,
    fontSize: 12.5,
    height: 1.55,
  );
}

abstract final class DesktopMetrics {
  static const titlebar = 40.0;
  static const header = 52.0;
  static const navigation = 200.0;
  static const navigationCompact = 64.0;
  static const control = 32.0;
  static const controlCompact = 28.0;
  static const narrow = 1280.0;
  static const wide = 1600.0;
}

ThemeData rcodexDesktopTheme(
  Brightness brightness, {
  DesktopAccent accent = DesktopAccent.graphite,
  Color? customColor,
}) {
  final tokens = RcodexDesktopTokens(
    brightness: brightness,
    accent: accent,
    customColor: customColor,
  );
  final colors =
      ColorScheme.fromSeed(
        seedColor: tokens.primary,
        brightness: brightness,
      ).copyWith(
        primary: tokens.primary,
        onPrimary: tokens.onPrimary,
        secondary: tokens.primary,
        onSecondary: tokens.onPrimary,
        surface: tokens.canvas,
        onSurface: tokens.textPrimary,
        onSurfaceVariant: tokens.textSecondary,
        surfaceContainer: tokens.card,
        surfaceContainerHigh: tokens.popover,
        outline: tokens.borderStrong,
        outlineVariant: tokens.outline,
        error: tokens.semantic(DesktopTone.danger).foreground,
        surfaceTint: Colors.transparent,
      );
  OutlineInputBorder inputBorder(Color color) => OutlineInputBorder(
    borderRadius: BorderRadius.circular(DesktopRadius.lg),
    borderSide: BorderSide(color: color),
  );

  return ThemeData(
    colorScheme: colors,
    extensions: [tokens],
    scaffoldBackgroundColor: tokens.canvas,
    canvasColor: tokens.canvas,
    fontFamily: DesktopType.uiFamily,
    fontFamilyFallback: DesktopType.sansFallback,
    splashFactory: NoSplash.splashFactory,
    highlightColor: Colors.transparent,
    visualDensity: VisualDensity.compact,
    materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
    dividerTheme: DividerThemeData(
      color: tokens.divider,
      space: 1,
      thickness: 1,
    ),
    cardTheme: CardThemeData(
      elevation: 0,
      shadowColor: Colors.transparent,
      surfaceTintColor: Colors.transparent,
      color: tokens.surfaceL2,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
    ),
    textTheme: const TextTheme(
      bodyMedium: DesktopType.ui,
      bodyLarge: DesktopType.body,
      bodySmall: DesktopType.caption,
      titleMedium: DesktopType.title,
      titleLarge: DesktopType.display,
      labelSmall: DesktopType.micro,
    ),
    inputDecorationTheme: InputDecorationThemeData(
      filled: true,
      fillColor: tokens.inputBg,
      hintStyle: DesktopType.ui.copyWith(color: tokens.textMuted),
      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
      border: inputBorder(tokens.inputBorderColor),
      enabledBorder: inputBorder(tokens.inputBorderColor),
      focusedBorder: inputBorder(tokens.brandDot),
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: tokens.surfaceL4,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(DesktopRadius.xxl),
      ),
    ),
    scrollbarTheme: ScrollbarThemeData(
      thickness: const WidgetStatePropertyAll(6),
      radius: const Radius.circular(6),
      thumbColor: WidgetStateProperty.resolveWith(
        (states) => tokens.textPrimary.withValues(
          alpha:
              states.contains(WidgetState.hovered) ||
                  states.contains(WidgetState.dragged)
              ? 0.36
              : 0.20,
        ),
      ),
    ),
  );
}
