import 'package:flutter/material.dart';

enum DesktopAccent { graphite, blue, emerald, violet, amber, custom }

enum DesktopTone { neutral, info, success, warning, danger }

/// Trail UI 五阶光学海拔 + S-Well 凹槽与明暗不对称输入底。
enum DesktopElevation {
  l0,
  l1,
  l1Rail,
  l2,
  l2Hover,
  l3,
  l4,
  well,
  input,
  inputFocus,
}

/// 与 Console `--radius` 梯度对齐的基础圆角常量（--radius = 10px）。
abstract final class DesktopRadius {
  static const sm = 6.0;
  static const md = 8.0;
  static const lg = 10.0;
  static const xl = 14.0;
  static const xxl = 18.0;
  static const pill = 999.0;
}

typedef DesktopSemantic = ({
  Color base,
  Color foreground,
  Color soft,
  Color border,
});

typedef DesktopDomainPalette = ({Color bg, Color fg, Color border});

@immutable
final class RcodexDesktopTokens extends ThemeExtension<RcodexDesktopTokens> {
  const RcodexDesktopTokens({
    required this.brightness,
    this.accent = DesktopAccent.graphite,
    this.customColor,
  }) : _lerpFrom = null,
       _lerpTo = null,
       _lerpT = null;

  const RcodexDesktopTokens._lerped({
    required this.brightness,
    required this.accent,
    required this.customColor,
    required RcodexDesktopTokens from,
    required RcodexDesktopTokens to,
    required double t,
  }) : _lerpFrom = from,
       _lerpTo = to,
       _lerpT = t;

  final Brightness brightness;
  final DesktopAccent accent;
  final Color? customColor;
  final RcodexDesktopTokens? _lerpFrom;
  final RcodexDesktopTokens? _lerpTo;
  final double? _lerpT;

  static RcodexDesktopTokens of(BuildContext context) =>
      Theme.of(context).extension<RcodexDesktopTokens>() ??
      RcodexDesktopTokens(brightness: Theme.of(context).brightness);

  bool get dark => brightness == Brightness.dark;

  Color _color(int light, int darkValue) {
    final t = _lerpT;
    final from = _lerpFrom;
    final to = _lerpTo;
    if (t != null && from != null && to != null) {
      final a = Color(from.dark ? darkValue : light);
      final b = Color(to.dark ? darkValue : light);
      return Color.lerp(a, b, t)!;
    }
    return Color(dark ? darkValue : light);
  }

  // Trail UI 暖纸（晨光山径）/ 暖炭（暮色山径）精确光学海拔色阶
  Color get surfaceL0 => _color(0xFFF5F4F0, 0xFF111113);
  Color get surfaceL1 => _color(0xFFECEBE5, 0xFF161619);
  Color get surfaceL1Rail => _color(0xFFF0EFEA, 0xFF1A1A1E);
  Color get surfaceL2 => _color(0xFFFFFFFF, 0xFF212126);
  Color get surfaceL3 => _color(0xFFFFFFFF, 0xFF27272D);
  Color get surfaceL3GradientEnd => _color(0xFFF7F6F2, 0xFF27272D);
  Color get surfaceL4 => _color(0xFFFFFFFF, 0xFF2A2A31);
  Color get surfaceWell => _color(0xFFE8E6DF, 0xFF141417);
  Color get inputBg => _color(0xFFFFFFFF, 0xFF141417);
  Color get composerBg => surfaceL3;

  // 向后兼容语义别名（全部指向 Trail UI 单一真源）
  Color get userBubble => _color(0xFFE8E4DB, 0xFF262420);
  Color get userBubbleBorder => _color(0x131B1917, 0xFF3B3832);
  Color get mutedMeta => _color(0xFF5E5950, 0xFF938F86);
  Color get dangerSolid => _color(0xFFC23B32, 0xFFDC2626);
  Color get canvas => surfaceL0;
  Color get listRail => surfaceL1Rail;
  Color get sidebar => surfaceL1;
  Color get card => surfaceL2;
  Color get popover => surfaceL4;
  Color get muted => _color(0xFFE3DFD6, 0xFF242320);
  Color get secondary => _color(0xFFE3DFD6, 0xFF2B2926);
  Color get hover => _color(0x0C141311, 0x0EFFFFFF);
  Color get sidebarActive => surfaceL2;

  Color get textPrimary => _color(0xFF1B1917, 0xFFF3F2EE);
  Color get textSecondary => _color(0xFF3E3B36, 0xFFD4D2DC);
  Color get textMuted => _color(0xFF514C45, 0xFFB2AEA6);

  // 止锯齿柔边与抽屉发丝线 / 无模糊暗幕
  Color get outline => _color(0xFFDCD7CD, 0xFF2F2D29);
  // 叠加于内容的分隔线和委派轨迹使用 Console 的 office-hairline。
  Color get border => _color(0x12181715, 0x14F3F2EE);
  Color get borderSubtle =>
      border.withValues(alpha: border.a * (dark ? 0.60 : 0.65));
  Color get divider => borderSubtle;
  Color get borderStrong => _color(0x24181715, 0x26F3F2EE);
  Color get inputBorderColor => _color(0xFFCFC9BC, 0x0FFFFFFF);
  Color get sidebarBorder => _color(0xFFD9D6CD, 0x0FFFFFFF);
  Color get drawerHairline => _color(0x10141311, 0x10FFFFFF);
  Color get drawerScrim => _color(0x38141311, 0x8A000000);

  // 顶缘 1px 内高光色（暗色浮面立体核心）
  Color get topHighlight => _color(0xFFFFFFFF, 0x16FFFFFF);
  Color get topHighlightL3 => _color(0xFFFFFFFF, 0x21FFFFFF);
  Color get topHighlightL4 => _color(0xFFFFFFFF, 0x24FFFFFF);

  // 暖金待拍板/提醒徽点
  Color get warmNotice => _color(0xFF9E4B0D, 0xFFFFB861);

  // 图表五色板（对齐 Console --chart-1..5）
  Color get chart1 => _color(0xFF3B82F6, 0xFF60A5FA);
  Color get chart2 => _color(0xFF10B981, 0xFF34D399);
  Color get chart3 => _color(0xFFD97706, 0xFFFBBF24);
  Color get chart4 => _color(0xFF8B5CF6, 0xFFA78BFA);
  Color get chart5 => _color(0xFFEF4444, 0xFFF87171);

  // 记忆 Diff 语义色
  Color get diffAddBg => _color(0xFFECFDF3, 0x2922C55E);
  Color get diffAddFg => _color(0xFF14532D, 0xFF86EFAC);
  Color get diffAddGutter => _color(0xFFDCFCE7, 0x3D22C55E);
  Color get diffDelBg => _color(0xFFFEF2F2, 0x2BEF4444);
  Color get diffDelFg => _color(0xFF991B1B, 0xFFFCA5A5);
  Color get diffDelGutter => _color(0xFFFEE2E2, 0x42EF4444);

  /// 根据光学海拔返回对应实底表面色。
  Color surfaceColor(DesktopElevation elevation) => switch (elevation) {
    DesktopElevation.l0 => surfaceL0,
    DesktopElevation.l1 => surfaceL1,
    DesktopElevation.l1Rail => surfaceL1Rail,
    DesktopElevation.l2 || DesktopElevation.l2Hover => surfaceL2,
    DesktopElevation.l3 => surfaceL3,
    DesktopElevation.l4 => surfaceL4,
    DesktopElevation.well => surfaceWell,
    DesktopElevation.input || DesktopElevation.inputFocus => inputBg,
  };

  /// 暗色 L2/L3/L4 极微 1px 轮廓边（浅色依赖复合柔影环，返回 null）。
  Color? edgeRimColor(DesktopElevation elevation) {
    if (!dark) return null;
    return switch (elevation) {
      DesktopElevation.l2 => const Color(0x11FFFFFF),
      DesktopElevation.l2Hover => const Color(0x16FFFFFF),
      DesktopElevation.l3 => const Color(0x19FFFFFF),
      DesktopElevation.l4 => const Color(0x1CFFFFFF),
      DesktopElevation.input => inputBorderColor,
      DesktopElevation.inputFocus => brandDot.withValues(alpha: 0.45),
      _ => null,
    };
  }

  /// 浮面顶缘 1px `inset` 内高光色。
  Color? topHighlightColor(DesktopElevation elevation) {
    return switch (elevation) {
      DesktopElevation.l2 || DesktopElevation.l2Hover => topHighlight,
      _ when !dark => null,
      DesktopElevation.l3 => topHighlightL3,
      DesktopElevation.l4 => topHighlightL4,
      _ => null,
    };
  }

  /// 五阶光学海拔投影栈（浅色 4 层暖瓷触感栈；暗色极微环境深影）。
  List<BoxShadow> elevationShadows(DesktopElevation elevation) {
    if (dark) {
      return switch (elevation) {
        DesktopElevation.l2 => const [
          BoxShadow(
            color: Color(0x47000000),
            blurRadius: 2,
            offset: Offset(0, 1),
          ),
        ],
        DesktopElevation.l2Hover => const [
          BoxShadow(
            color: Color(0x52000000),
            blurRadius: 6,
            offset: Offset(0, 2),
          ),
        ],
        DesktopElevation.l3 => const [
          BoxShadow(
            color: Color(0x73000000),
            blurRadius: 24,
            spreadRadius: -8,
            offset: Offset(0, 8),
          ),
        ],
        DesktopElevation.l4 => const [
          BoxShadow(
            color: Color(0x9E000000),
            blurRadius: 48,
            spreadRadius: -12,
            offset: Offset(0, 20),
          ),
        ],
        DesktopElevation.inputFocus => [
          BoxShadow(color: brandDot.withValues(alpha: .68), spreadRadius: 1),
          BoxShadow(color: brandDot.withValues(alpha: .22), spreadRadius: 3.5),
        ],
        _ => const [],
      };
    }

    return switch (elevation) {
      DesktopElevation.l2 => const [
        BoxShadow(color: Color(0x13141311), spreadRadius: 1),
        BoxShadow(
          color: Color(0x0D141311),
          blurRadius: 2,
          offset: Offset(0, 1),
        ),
        BoxShadow(
          color: Color(0x0E141311),
          blurRadius: 16,
          spreadRadius: -4,
          offset: Offset(0, 6),
        ),
      ],
      DesktopElevation.l2Hover => const [
        BoxShadow(color: Color(0x1A141311), spreadRadius: 1),
        BoxShadow(
          color: Color(0x12141311),
          blurRadius: 4,
          offset: Offset(0, 2),
        ),
        BoxShadow(
          color: Color(0x14141311),
          blurRadius: 22,
          spreadRadius: -6,
          offset: Offset(0, 10),
        ),
      ],
      DesktopElevation.l3 => const [
        BoxShadow(color: Color(0x20141311), spreadRadius: 1),
        BoxShadow(
          color: Color(0x0F141311),
          blurRadius: 2,
          offset: Offset(0, 1),
        ),
        BoxShadow(
          color: Color(0x12141311),
          blurRadius: 12,
          spreadRadius: -4,
          offset: Offset(0, 4),
        ),
      ],
      DesktopElevation.l4 => const [
        BoxShadow(color: Color(0x18141311), spreadRadius: 1),
        BoxShadow(
          color: Color(0x12141311),
          blurRadius: 10,
          offset: Offset(0, 4),
        ),
        BoxShadow(
          color: Color(0x29141311),
          blurRadius: 44,
          spreadRadius: -10,
          offset: Offset(0, 20),
        ),
      ],
      DesktopElevation.input => const [
        BoxShadow(color: Color(0x22141311), spreadRadius: 1),
        BoxShadow(
          color: Color(0x0A141311),
          blurRadius: 2,
          offset: Offset(0, 1),
        ),
      ],
      DesktopElevation.inputFocus => [
        BoxShadow(color: brandDot.withValues(alpha: 0.60), spreadRadius: 1),
        BoxShadow(color: brandDot.withValues(alpha: 0.18), spreadRadius: 3.5),
      ],
      _ => const [],
    };
  }

  /// 生成统一光学海拔 `BoxDecoration`（含亮色 L3 微光坡度与阴影）。
  BoxDecoration surfaceDecoration(
    DesktopElevation elevation, {
    double radius = DesktopRadius.xl,
    Color? color,
    BorderRadius? borderRadius,
  }) {
    final resolvedRadius = borderRadius ?? BorderRadius.circular(radius);
    final useLightL3Gradient =
        !dark && elevation == DesktopElevation.l3 && color == null;
    return BoxDecoration(
      color: useLightL3Gradient ? null : (color ?? surfaceColor(elevation)),
      gradient: useLightL3Gradient
          ? LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [surfaceL3, surfaceL3GradientEnd],
            )
          : null,
      borderRadius: resolvedRadius,
      boxShadow: elevationShadows(elevation),
    );
  }

  /// 四域记忆语义色（project / group / bot / user）。
  DesktopDomainPalette memoryDomain(String domain) => switch (domain) {
    'project' => (
      bg: semantic(DesktopTone.info).soft,
      fg: semantic(DesktopTone.info).foreground,
      border: semantic(DesktopTone.info).border,
    ),
    'group' => (
      bg: _color(0xFFF3F0FF, 0x2EA78BFA),
      fg: _color(0xFF5B21B6, 0xFFD0C4FF),
      border: _color(0xFFDDD6FE, 0x61A78BFA),
    ),
    'bot' => (
      bg: _color(0xFFECFDF5, 0x2B34D399),
      fg: _color(0xFF047857, 0xFF7AEFB5),
      border: _color(0xFFA7F3D0, 0x5C34D399),
    ),
    _ => (
      bg: _color(0xFFF4F4F5, 0x1FE8EDF5),
      fg: _color(0xFF3F3F46, 0xFFE2E6EC),
      border: _color(0xFFE4E4E7, 0x3DE8EDF5),
    ),
  };

  bool get _graphite =>
      accent == DesktopAccent.graphite ||
      (accent == DesktopAccent.custom && customColor == null);

  Color get primary {
    final t = _lerpT;
    final from = _lerpFrom;
    final to = _lerpTo;
    if (t != null && from != null && to != null) {
      return Color.lerp(from.primary, to.primary, t)!;
    }
    return switch (accent) {
      DesktopAccent.graphite => _color(0xFF201F1C, 0xFFF1EFEA),
      DesktopAccent.blue => _color(0xFF2563EB, 0xFF5398FF),
      DesktopAccent.emerald => _color(0xFF008754, 0xFF24BA82),
      DesktopAccent.violet => _color(0xFF6F4DDE, 0xFF9E8CFF),
      DesktopAccent.amber => _color(0xFFBD5B00, 0xFFEF9D32),
      DesktopAccent.custom => _customPrimary(),
    };
  }

  Color get onPrimary {
    if (_graphite) return _color(0xFFFFFDF6, 0xFF141311);
    if (!dark || accent == DesktopAccent.custom) {
      return primary.computeLuminance() >= 0.179 ? Colors.black : Colors.white;
    }
    return switch (accent) {
      DesktopAccent.blue => const Color(0xFF0C1424),
      DesktopAccent.emerald => const Color(0xFF081C14),
      DesktopAccent.violet => const Color(0xFF150E26),
      DesktopAccent.amber => const Color(0xFF211408),
      _ => Colors.black,
    };
  }

  Color get brandDot => _graphite ? _color(0xFFD94E2A, 0xFFF06440) : primary;
  Color get focusRing => _graphite ? _color(0xFF857F74, 0xFF858077) : primary;

  Color _customPrimary() {
    final seed = customColor?.withAlpha(255);
    if (seed == null) return _color(0xFF201F1C, 0xFFF1EFEA);
    bool withinRange(Color color) => dark
        ? color.computeLuminance() >= 0.23
        : color.computeLuminance() <= 0.30;
    if (withinRange(seed)) return seed;
    final target = dark ? Colors.white : Colors.black;
    var low = 0.0;
    var high = 1.0;
    for (var step = 0; step < 12; step++) {
      final blend = (low + high) / 2;
      if (withinRange(Color.lerp(seed, target, blend)!)) {
        high = blend;
      } else {
        low = blend;
      }
    }
    return Color.lerp(seed, target, high)!;
  }

  DesktopSemantic semantic(DesktopTone tone) => switch (tone) {
    DesktopTone.neutral => (
      base: textMuted,
      foreground: textSecondary,
      soft: muted,
      border: border,
    ),
    DesktopTone.info => (
      base: _color(0xFF1D4ED8, 0xFF60ADFF),
      foreground: _color(0xFF1D4ED8, 0xFFA8D4FF),
      soft: _color(0xFFEFF6FF, 0x3060ADFF),
      border: _color(0xFFBFDBFE, 0x7060ADFF),
    ),
    DesktopTone.success => (
      base: _color(0xFF217358, 0xFF70D6A2),
      foreground: _color(0xFF1F7A4D, 0xFF7AEFB5),
      soft: _color(0xFFECFDF3, 0x2E40DD8E),
      border: _color(0xFFBBF7D0, 0x6640DD8E),
    ),
    DesktopTone.warning => (
      base: warmNotice,
      foreground: _color(0xFF974508, 0xFFFCD34D),
      soft: _color(0xFFFFFBEB, 0x33FBBF24),
      border: _color(0xFFFDE68A, 0x7AFBBF24),
    ),
    DesktopTone.danger => (
      base: _color(0xFFB12132, 0xFFFF9494),
      foreground: _color(0xFFC23B32, 0xFFFFB3B3),
      soft: _color(0xFFFEF2F2, 0x33FB7474),
      border: _color(0xFFFECACA, 0x75FB7474),
    ),
  };

  @override
  RcodexDesktopTokens copyWith({
    Brightness? brightness,
    DesktopAccent? accent,
    Color? customColor,
  }) => RcodexDesktopTokens(
    brightness: brightness ?? this.brightness,
    accent: accent ?? this.accent,
    customColor: customColor ?? this.customColor,
  );

  @override
  RcodexDesktopTokens lerp(RcodexDesktopTokens? other, double t) {
    if (other == null) return this;
    if (t <= 0) return this;
    if (t >= 1) return other;
    final resolved = t < 0.5 ? this : other;
    return RcodexDesktopTokens._lerped(
      brightness: resolved.brightness,
      accent: resolved.accent,
      customColor: Color.lerp(customColor, other.customColor, t),
      from: this,
      to: other,
      t: t,
    );
  }
}
