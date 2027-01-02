part of 'app_theme_tokens.dart';

enum AppAccentPreset {
  vermilion(
    '山径朱砂',
    0xFFB04E35, // light swatch
    0xFFDC785A, // dark swatch
    0xFF9E422B, // light text
    0xFFB04E35, // light solid
    0xFF171210, // dark ink on solid
    .11,
    .15,
  ),
  blue(
    '品牌蓝',
    0xFF2563EB,
    0xFF5398FF,
    0xFF1D4ED8,
    0xFF2563EB,
    0xFF0E1726,
    .15,
    .20,
  ),
  emerald(
    '翡翠绿',
    0xFF008754,
    0xFF24BA82,
    0xFF007347,
    0xFF007F4E,
    0xFF072117,
    .15,
    .19,
  ),
  violet(
    '星云紫',
    0xFF6F4DDE,
    0xFF9E8CFF,
    0xFF5E3CC9,
    0xFF6F4DDE,
    0xFF18132B,
    .14,
    .20,
  ),
  amber(
    '暖琥珀',
    0xFFBD5B00,
    0xFFEF9D32,
    0xFF9E4B00,
    0xFFB45309,
    0xFF1F160A,
    .15,
    .19,
  ),
  graphite(
    '极简石墨',
    0xFF32312E,
    0xFF8D94A1,
    0xFF9E422B,
    0xFF232220,
    0xFF141413,
    .13,
    .16,
  );

  const AppAccentPreset(
    this.label,
    this.light,
    this.dark,
    this.text,
    this.solid,
    this.ink,
    this.glow,
    this.nightGlow,
  );
  final String label;
  final int light, dark, text, solid, ink;
  final double glow, nightGlow;
  Color swatch(bool night) => Color(night ? dark : light);

  ThemeData apply(ThemeData theme) {
    final night = theme.brightness == Brightness.dark;
    final isGraphite = this == AppAccentPreset.graphite;
    final nextPrimary = isGraphite
        ? Color(night ? 0xFFECECE8 : 0xFF20201E)
        : Color(night ? dark : solid);
    final nextOnPrimary = isGraphite
        ? Color(night ? 0xFF141413 : 0xFFFFFFFF)
        : (night ? Color(ink) : Colors.white);
    final nextPrimarySoft = isGraphite
        ? Color(night ? 0xFF2C2C29 : 0xFFEEEDE8)
        : nextPrimary.withValues(alpha: night ? 0.16 : 0.11);
    final baseTokens = theme.extension<AppThemeTokens>();

    // 同步主题令牌、输入框聚焦描边与 ColorScheme，保证切色即时生效。
    // 显式使用 map<ThemeExtension<dynamic>> 避免 Dart CFE 将分支公共超类型误推为 ThemeExtension<ThemeExtension<dynamic>>。
    final nextExtensions = theme.extensions.values.map<ThemeExtension<dynamic>>(
      (e) {
        if (e is AppThemeTokens) {
          return e.copyWith(
            accentPreset: this,
            primary: nextPrimary,
            primarySoft: nextPrimarySoft,
            onDarkAction: nextOnPrimary,
          );
        }
        if (e is AppComposerTheme) {
          return e.copyWith(
            focused: e.focused.copyWith(
              border: Border.all(
                width: 1.0,
                color: nextPrimary.withValues(alpha: night ? 0.36 : 0.24),
              ),
            ),
          );
        }
        return e;
      },
    ).toList();

    final nextScheme = theme.colorScheme.copyWith(
      primary: nextPrimary,
      onPrimary: nextOnPrimary,
      primaryContainer: nextPrimarySoft,
      onPrimaryContainer: nextPrimary,
    );

    return theme.copyWith(
      colorScheme: nextScheme,
      extensions: nextExtensions,
      filledButtonTheme: FilledButtonThemeData(
        style: theme.filledButtonTheme.style?.copyWith(
          backgroundColor: WidgetStatePropertyAll(nextPrimary),
          foregroundColor: WidgetStatePropertyAll(nextOnPrimary),
        ),
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.disabled)) {
            return baseTokens != null
                ? (night
                      ? baseTokens.textMuted.withValues(alpha: 0.5)
                      : baseTokens.surfaceRaised.withValues(alpha: 0.72))
                : theme.colorScheme.onSurfaceVariant;
          }
          if (states.contains(WidgetState.selected)) {
            return nextOnPrimary;
          }
          return baseTokens != null
              ? (night ? baseTokens.textSecondary : baseTokens.surface)
              : theme.colorScheme.onSurfaceVariant;
        }),
        trackColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return nextPrimary;
          }
          return baseTokens?.neutralSoft ??
              theme.colorScheme.surfaceContainerHighest;
        }),
        trackOutlineColor: WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.selected)) {
            return nextPrimary.withValues(alpha: night ? 0.22 : 0.16);
          }
          return baseTokens != null
              ? (night
                    ? baseTokens.border
                    : baseTokens.border.withValues(alpha: 0.82))
              : theme.colorScheme.outline;
        }),
      ),
      textSelectionTheme: theme.textSelectionTheme.copyWith(
        cursorColor: nextPrimary,
        selectionColor: nextPrimary.withValues(alpha: night ? 0.20 : 0.12),
        selectionHandleColor: nextPrimary,
      ),
      navigationBarTheme: theme.navigationBarTheme.copyWith(
        indicatorColor: nextPrimarySoft,
      ),
    );
  }
}

extension DrawerPalette on AppThemeTokens {
  bool get night =>
      ThemeData.estimateBrightnessForColor(pageBackground) == Brightness.dark;
  bool get _graphite => accentPreset == AppAccentPreset.graphite;
  Color get brandAccent => packActive
      ? primary
      : _graphite
      ? Color(night ? 0xFFDC785A : 0xFFB04E35)
      : accentPreset.swatch(night);
  Color get brandAccentText => packActive
      ? primary
      : night
      ? brandAccent
      : Color(accentPreset.text);
  Color get brandAccentSoft => brandAccent.withValues(
    alpha: night
        ? .16
        : accentPreset == AppAccentPreset.violet
        ? .10
        : .11,
  );
  Color get fabSolid => packActive
      ? primary
      : night
      ? (_graphite ? const Color(0xFFECEAE4) : brandAccent)
      : Color(accentPreset.solid);
  Color get onBrandAccent => packActive
      ? onDarkAction
      : night
      ? Color(accentPreset.ink)
      : Colors.white;
  Color get drawerEnd => pageBackgroundAlt;
  Color get drawerGlass => night ? surfaceRaised : surface;
  Color get paper {
    // 部分浅色风格包的侧栏与卡片同色，微调明度以保留选中反馈。
    if (!night && surface != drawerEnd) return surface;
    return Color.lerp(drawerEnd, textPrimary, night ? .08 : .06)!;
  }

  BorderRadius get drawerTileRadius => BorderRadius.circular(12);
  BoxDecoration drawerTile(bool selected, Color background) => BoxDecoration(
    color: selected ? paper : background,
    borderRadius: drawerTileRadius,
    boxShadow: selected && !night
        ? [
            BoxShadow(
              color: shadow.withValues(alpha: .04),
              blurRadius: 4,
              offset: const Offset(0, 1),
            ),
          ]
        : null,
  );
  Widget drawerCanvas(Widget child) =>
      ColoredBox(color: drawerEnd, child: child);
}
