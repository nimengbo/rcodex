/// 主侧栏导航与底部 2 行紧凑区（1:1 对齐 Wave 1 Trail UI 规范：
/// 「发起需求」「待我处理」与导航分组共用滚动区、可折叠分组持久化与折叠聚合、DesktopNavMotionPill 滑移胶囊）。
library;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../gateway/desktop_data.dart';
import '../gateway/desktop_gateway.dart';
import '../platform/desktop_window.dart';
import '../views/desktop_avatar_resolver.dart';
import '../views/launcher/launcher_theme.dart';
import '../views/plugins/plugin_host_overlay.dart';
import 'desktop_shell_popovers.dart';
import 'desktop_shell_prefs.dart';

part 'desktop_shell_nav_buttons.dart';
part 'desktop_shell_footer.dart';

typedef DesktopShellNavItem = ({
  String keyName,
  String label,
  DesktopGlyph icon,
  bool selected,
  VoidCallback onTap,
  int badgeCount,
  bool warningDot,
  DesktopGroupBadgeTone tone,
});

typedef DesktopShellNavGroup = ({
  String id,
  String title,
  bool collapsible,
  List<DesktopShellNavItem> items,
});

final class DesktopShellNavigation extends StatefulWidget {
  const DesktopShellNavigation({
    super.key,
    required this.expanded,
    required this.mac,
    required this.groups,
    required this.collapsedGroups,
    required this.onToggleGroup,
    required this.onToggleSidebar,
    required this.needsInputTotal,
    required this.needsInputRunning,
    required this.needsInputOpen,
    required this.onOpenNeedsInput,
    required this.onLaunch,
    this.launcherOpen = false,
    required this.data,
    required this.worker,
    required this.theme,
    required this.window,
    required this.quotaStatusBarVisible,
    required this.onQuotaStatusBarVisibleChanged,
    required this.onCommands,
    required this.onOpenSystem,
    required this.onOpenUsage,
    required this.onTheme,
  });

  final bool expanded;
  final bool mac;
  final List<DesktopShellNavGroup> groups;
  final Set<String> collapsedGroups;
  final ValueChanged<String> onToggleGroup;
  final VoidCallback onToggleSidebar;
  final int needsInputTotal;
  final int needsInputRunning;
  final bool needsInputOpen;
  final VoidCallback onOpenNeedsInput;
  final VoidCallback onLaunch;
  final bool launcherOpen;
  final DesktopData? data;
  final DesktopWorkerState worker;
  final ThemeMode theme;
  final DesktopWindow? window;
  final bool quotaStatusBarVisible;
  final ValueChanged<bool> onQuotaStatusBarVisibleChanged;
  final VoidCallback onCommands;
  final VoidCallback onOpenSystem;
  final VoidCallback onOpenUsage;
  final ValueChanged<ThemeMode> onTheme;

  @override
  State<DesktopShellNavigation> createState() => _DesktopShellNavigationState();
}

final class _DesktopShellNavigationState extends State<DesktopShellNavigation> {
  final _scrollController = ScrollController();

  @override
  void dispose() {
    _scrollController.dispose();
    super.dispose();
  }

  String? _activeKey() {
    for (final group in widget.groups) {
      if (widget.expanded &&
          group.collapsible &&
          widget.collapsedGroups.contains(group.id)) {
        continue;
      }
      for (final item in group.items) {
        if (item.selected) return item.keyName;
      }
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final expanded = widget.expanded;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: tokens.surfaceL1,
        border: Border(right: BorderSide(color: tokens.sidebarBorder)),
      ),
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (!tokens.dark)
            const Positioned(
              top: 0,
              left: 0,
              right: 0,
              height: 110,
              child: IgnorePointer(
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [Color(0x73FFFDF8), Color(0x00FFFDF8)],
                    ),
                  ),
                ),
              ),
            ),
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (!expanded)
                Padding(
                  padding: const EdgeInsets.only(top: 8, bottom: 4),
                  child: Center(
                    child: DesktopButton.icon(
                      tooltip: '展开侧边栏',
                      size: 32,
                      onPressed: widget.onToggleSidebar,
                      child: const DesktopIcon(DesktopGlyph.sidebar, size: 15),
                    ),
                  ),
                ),
              Expanded(
                child: ScrollConfiguration(
                  behavior: ScrollConfiguration.of(
                    context,
                  ).copyWith(scrollbars: false),
                  child: SingleChildScrollView(
                    controller: _scrollController,
                    padding: EdgeInsets.only(top: expanded ? 16 : 8, bottom: 2),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        _LaunchButton(
                          expanded: expanded,
                          onTap: widget.onLaunch,
                          selected: widget.launcherOpen,
                        ),
                        const SizedBox(height: 4),
                        _NeedsInputNavButton(
                          expanded: expanded,
                          total: widget.needsInputTotal,
                          running: widget.needsInputRunning,
                          selected: widget.needsInputOpen,
                          onTap: widget.onOpenNeedsInput,
                        ),
                        _buildGroups(context, tokens),
                      ],
                    ),
                  ),
                ),
              ),
              _CompactSidebarFooter(
                expanded: expanded,
                mac: widget.mac,
                data: widget.data,
                worker: widget.worker,
                theme: widget.theme,
                window: widget.window,
                quotaStatusBarVisible: widget.quotaStatusBarVisible,
                onQuotaStatusBarVisibleChanged:
                    widget.onQuotaStatusBarVisibleChanged,
                onCommands: widget.onCommands,
                onOpenSystem: widget.onOpenSystem,
                onOpenUsage: widget.onOpenUsage,
                onTheme: widget.onTheme,
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildGroups(BuildContext context, RcodexDesktopTokens tokens) {
    final expanded = widget.expanded;
    final rowHeight = expanded ? 36.0 : 32.0;
    final animDuration = DesktopMotion.resolve(context, DesktopMotion.standard);
    final chevronDuration = DesktopMotion.resolve(context, DesktopMotion.fast);

    return Padding(
      padding: EdgeInsets.symmetric(horizontal: expanded ? 20 : 16),
      child: DesktopNavMotionPill(
        activeKey: _activeKey(),
        scrollController: _scrollController,
        compact: !expanded,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final (g, group) in widget.groups.indexed) ...[
              if (expanded && g > 0) const SizedBox(height: 24),
              _buildGroupHeader(
                context,
                tokens,
                group,
                isFirst: g == 0,
                chevronDuration: chevronDuration,
              ),
              if (expanded) SizedBox(height: g == 0 ? 8 : 4),
              _buildGroupItems(
                tokens,
                group,
                rowHeight: rowHeight,
                animDuration: animDuration,
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildGroupHeader(
    BuildContext context,
    RcodexDesktopTokens tokens,
    DesktopShellNavGroup group, {
    required bool isFirst,
    required Duration chevronDuration,
  }) {
    if (!widget.expanded) {
      if (isFirst) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Divider(height: 1, color: tokens.drawerHairline),
      );
    }

    final collapsed =
        group.collapsible && widget.collapsedGroups.contains(group.id);
    final summary = summarizeCollapsedNavGroup(
      items: group.items.map(
        (item) => (
          badgeCount: item.badgeCount,
          warningDot: item.warningDot,
          tone: item.tone,
        ),
      ),
    );

    Color dotColorFor(DesktopGroupBadgeTone tone) => switch (tone) {
      DesktopGroupBadgeTone.danger => tokens.semantic(DesktopTone.danger).base,
      DesktopGroupBadgeTone.warning =>
        tokens.semantic(DesktopTone.warning).base,
      DesktopGroupBadgeTone.accent => tokens.primary,
      DesktopGroupBadgeTone.info => tokens.semantic(DesktopTone.info).base,
      DesktopGroupBadgeTone.none => tokens.textMuted,
    };

    final labelRow = SizedBox(
      height: 24,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8),
        child: Row(
          children: [
            if (group.collapsible) ...[
              AnimatedRotation(
                duration: chevronDuration,
                curve: DesktopMotion.easeOut,
                turns: collapsed ? 0.0 : 0.25,
                child: DesktopIcon(
                  DesktopGlyph.chevronRight,
                  size: 12,
                  color: tokens.textMuted,
                ),
              ),
              const SizedBox(width: 4),
            ],
            Expanded(
              child: Text(
                group.title,
                style: DesktopType.micro.copyWith(
                  fontSize: 11.5,
                  fontWeight: FontWeight.w500,
                  letterSpacing: 0.3,
                  color: tokens.textMuted,
                ),
              ),
            ),
            if (collapsed) ...[
              if (summary.showDot) ...[
                Container(
                  width: 6,
                  height: 6,
                  decoration: BoxDecoration(
                    color: dotColorFor(summary.dotTone),
                    shape: BoxShape.circle,
                  ),
                ),
                const SizedBox(width: 5),
              ],
              Text(
                '${summary.count}',
                style: DesktopType.micro.copyWith(
                  fontSize: 11.5,
                  fontFeatures: DesktopType.figures,
                  color: tokens.textMuted,
                ),
              ),
            ],
            if (isFirst)
              SizedBox(
                width: 24,
                height: 24,
                child: DesktopButton(
                  tooltip: '收起侧边栏',
                  height: 24,
                  padding: EdgeInsets.zero,
                  onPressed: widget.onToggleSidebar,
                  child: const DesktopIcon(DesktopGlyph.sidebar, size: 14),
                ),
              ),
          ],
        ),
      ),
    );

    if (!group.collapsible) return labelRow;
    return Semantics(
      button: true,
      expanded: !collapsed,
      label: '${group.title}${collapsed ? '（已折叠）' : ''}',
      child: InkWell(
        borderRadius: BorderRadius.circular(DesktopRadius.sm),
        onTap: () => widget.onToggleGroup(group.id),
        child: labelRow,
      ),
    );
  }

  Widget _buildGroupItems(
    RcodexDesktopTokens tokens,
    DesktopShellNavGroup group, {
    required double rowHeight,
    required Duration animDuration,
  }) {
    final collapsed =
        widget.expanded &&
        group.collapsible &&
        widget.collapsedGroups.contains(group.id);
    final list = Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 2,
      children: [
        for (final item in group.items)
          DesktopNavMotionSlot(
            itemKey: item.keyName,
            child: _NavRow(
              key: ValueKey(item.keyName),
              item: item,
              expanded: widget.expanded,
              height: rowHeight,
            ),
          ),
      ],
    );
    if (!group.collapsible) return list;
    return ExcludeSemantics(
      excluding: collapsed,
      child: IgnorePointer(
        ignoring: collapsed,
        child: AnimatedSize(
          duration: animDuration,
          curve: DesktopMotion.easeOut,
          alignment: Alignment.topCenter,
          child: collapsed
              ? const SizedBox.shrink()
              : AnimatedOpacity(
                  duration: animDuration,
                  opacity: collapsed ? 0.0 : 1.0,
                  child: list,
                ),
        ),
      ),
    );
  }
}
