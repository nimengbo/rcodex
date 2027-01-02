/// 插件沙箱宿主主题 CSS 变量收集与注入（1:1 对齐 Console plugin-theme-tokens.ts）。
library;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

String _hexRgb(Color c) {
  final r = (c.r * 255).round().clamp(0, 255).toRadixString(16).padLeft(2, '0');
  final g = (c.g * 255).round().clamp(0, 255).toRadixString(16).padLeft(2, '0');
  final b = (c.b * 255).round().clamp(0, 255).toRadixString(16).padLeft(2, '0');
  final a = c.a;
  if (a < 0.999) {
    final ri = (c.r * 255).round().clamp(0, 255);
    final gi = (c.g * 255).round().clamp(0, 255);
    final bi = (c.b * 255).round().clamp(0, 255);
    return 'rgba($ri, $gi, $bi, ${a.toStringAsFixed(2)})';
  }
  return '#$r$g$b';
}

String _sanitizeCssValue(String raw) =>
    raw.replaceAll(RegExp(r'[;{}<>]'), '').trim();

/// 从 `RcodexDesktopTokens` 收集与 Console 1:1 对应的 27 项 CSS 变量。
Map<String, String> collectDesktopThemeTokens(RcodexDesktopTokens tokens) {
  final danger = tokens.semantic(DesktopTone.danger);
  final warning = tokens.semantic(DesktopTone.warning);
  final success = tokens.semantic(DesktopTone.success);
  final info = tokens.semantic(DesktopTone.info);
  return <String, String>{
    '--background': _hexRgb(tokens.canvas),
    '--foreground': _hexRgb(tokens.textPrimary),
    '--card': _hexRgb(tokens.card),
    '--card-foreground': _hexRgb(tokens.textPrimary),
    '--popover': _hexRgb(tokens.popover),
    '--popover-foreground': _hexRgb(tokens.textPrimary),
    '--primary': _hexRgb(tokens.primary),
    '--primary-foreground': _hexRgb(tokens.onPrimary),
    '--secondary': _hexRgb(tokens.secondary),
    '--secondary-foreground': _hexRgb(tokens.textPrimary),
    '--muted': _hexRgb(tokens.muted),
    '--muted-foreground': _hexRgb(tokens.textMuted),
    '--accent': _hexRgb(tokens.sidebarActive),
    '--accent-foreground': _hexRgb(tokens.textPrimary),
    '--destructive': _hexRgb(danger.base),
    '--destructive-foreground': '#ffffff',
    '--warning': _hexRgb(warning.base),
    '--warning-foreground': _hexRgb(warning.foreground),
    '--success': _hexRgb(success.base),
    '--success-foreground': _hexRgb(success.foreground),
    '--info': _hexRgb(info.base),
    '--border': _hexRgb(tokens.border),
    '--input': _hexRgb(tokens.borderStrong),
    '--ring': _hexRgb(tokens.focusRing),
    '--radius': '0.625rem',
    '--font-sans':
        '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
    '--font-mono':
        'ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", monospace',
  };
}

/// 构造注入插件沙箱的 `:root` 主题变量与 `@layer rcodex-host` 基础样式。
String buildPluginHostThemeCss(
  String themeMode,
  Map<String, String> themeTokens,
) {
  final declarations = themeTokens.entries
      .map((e) => '  ${e.key}: ${_sanitizeCssValue(e.value)};')
      .join('\n');
  return [
    ':root {',
    '  color-scheme: ${themeMode == 'dark' ? 'dark' : 'light'};',
    declarations,
    '  --rcodex-bg: var(--background);',
    '  --rcodex-card: var(--card);',
    '  --rcodex-text: var(--foreground);',
    '  --rcodex-muted: var(--muted-foreground);',
    '  --rcodex-border: var(--border);',
    '  --rcodex-primary: var(--primary);',
    '  --rcodex-primary-fg: var(--primary-foreground);',
    '  --rcodex-accent: var(--accent);',
    '  --rcodex-radius: var(--radius);',
    '}',
    '@layer rcodex-host {',
    '  html, body {',
    '    background: var(--background);',
    '    color: var(--foreground);',
    '    font-family: var(--font-sans);',
    '    -webkit-font-smoothing: antialiased;',
    '  }',
    '  button, input, textarea, select {',
    '    font-family: inherit;',
    '  }',
    '}',
  ].join('\n');
}

/// 将 `<style id="rcodex-host-theme">` 注入到 HTML `<head>` 中，不覆盖插件自有样式。
String injectHostThemeIntoBundleHtml(
  String bundleHtml,
  String themeMode,
  Map<String, String> themeTokens,
) {
  final cleaned = bundleHtml.replaceAll(
    RegExp(
      r'''<style\b[^>]*\bid=(?:"rcodex-host-theme"|'rcodex-host-theme'|rcodex-host-theme)[^>]*>[\s\S]*?</style>\s*''',
      caseSensitive: false,
    ),
    '',
  );
  final safeCss = buildPluginHostThemeCss(
    themeMode,
    themeTokens,
  ).replaceAll(RegExp(r'</style', caseSensitive: false), r'<\/style');
  final styleTag = '<style id="rcodex-host-theme">\n$safeCss\n</style>';

  final headClose = RegExp(r'</head>', caseSensitive: false).firstMatch(cleaned);
  if (headClose != null) {
    return '${cleaned.substring(0, headClose.start)}$styleTag\n${cleaned.substring(headClose.start)}';
  }
  final headOpen = RegExp(r'<head[^>]*>', caseSensitive: false).firstMatch(cleaned);
  if (headOpen != null) {
    return '${cleaned.substring(0, headOpen.end)}\n$styleTag${cleaned.substring(headOpen.end)}';
  }
  return '$styleTag\n$cleaned';
}
