import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

/// 当前桌面端默认石墨色没有独立的朱砂选项。仅在发起需求入口及画布
/// 使用 Console 的品牌色，其他强调色继续跟随用户设置。
RcodexDesktopTokens launcherTokens(BuildContext context) {
  final t = RcodexDesktopTokens.of(context);
  if (t.accent != DesktopAccent.graphite) return t;
  return t.copyWith(
    accent: DesktopAccent.custom,
    customColor: t.dark ? const Color(0xFFDC785A) : const Color(0xFFB04E35),
  );
}
