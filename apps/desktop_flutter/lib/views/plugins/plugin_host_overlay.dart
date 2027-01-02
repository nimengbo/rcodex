/// 插件全槽位触发条与宿主页签抽屉 / 弹窗 / 轻浮层容器（1:1 对齐 Console）。
library;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'plugin_host_controller.dart';
import 'plugin_panel_sandbox.dart';
import 'plugin_slot_registry.dart';

/// 通用槽位按钮条（供顶栏、输入框工具栏、左导轨底部、状态栏复用）。
final class _PluginSlotTriggerStrip extends StatelessWidget {
  const _PluginSlotTriggerStrip({
    required this.panels,
    required this.maxDirect,
    required this.compact,
    this.iconOnly = false,
  });

  final List<PluginPanelSlot> panels;
  final int maxDirect;
  final bool compact;
  final bool iconOnly;

  @override
  Widget build(BuildContext context) {
    final host = PluginHostScope.maybeOf(context);
    if (host == null || panels.isEmpty) return const SizedBox.shrink();
    final tokens = RcodexDesktopTokens.of(context);
    final direct = panels.take(maxDirect).toList(growable: false);
    final overflow = panels.skip(maxDirect).toList(growable: false);

    return Wrap(
      alignment: iconOnly ? WrapAlignment.center : WrapAlignment.start,
      spacing: 4,
      runSpacing: 4,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        for (final slot in direct)
          Tooltip(
            message: slot.label,
            child: DesktopButton(
              kind: host.isSlotActive(slot.key)
                  ? DesktopButtonKind.secondary
                  : DesktopButtonKind.ghost,
              height: compact ? 24 : 28,
              padding: EdgeInsets.symmetric(
                horizontal: !iconOnly && slot.displayMode == 'icon-label'
                    ? 8
                    : 6,
              ),
              onPressed: () => host.openPanel(
                slot.plugin.id,
                slot.panel.id,
                openMode: slot.openMode,
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  DesktopIcon(
                    DesktopGlyph.puzzle,
                    size: compact ? 12 : 13,
                    color: host.isSlotActive(slot.key)
                        ? tokens.primary
                        : tokens.textMuted,
                  ),
                  if (!iconOnly && slot.displayMode == 'icon-label') ...[
                    const SizedBox(width: 5),
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 112),
                      child: Text(
                        slot.label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: DesktopType.caption.copyWith(
                          fontSize: compact ? 11 : 12,
                          color: host.isSlotActive(slot.key)
                              ? tokens.textPrimary
                              : tokens.textSecondary,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        if (overflow.isNotEmpty)
          PopupMenuButton<PluginPanelSlot>(
            tooltip: '更多插件面板',
            onSelected: (slot) => host.openPanel(
              slot.plugin.id,
              slot.panel.id,
              openMode: slot.openMode,
            ),
            itemBuilder: (_) => [
              for (final slot in overflow)
                PopupMenuItem<PluginPanelSlot>(
                  value: slot,
                  height: 32,
                  child: Text(slot.label, style: DesktopType.caption),
                ),
            ],
            child: SizedBox(
              width: 24,
              height: 24,
              child: Center(
                child: DesktopIcon(
                  DesktopGlyph.moreHorizontal,
                  size: 13,
                  color: tokens.textMuted,
                ),
              ),
            ),
          ),
      ],
    );
  }
}

/// 左导轨工具区（`sidebar.nav`）。
final class PluginSidebarNavTriggers extends StatelessWidget {
  const PluginSidebarNavTriggers({super.key, required this.expanded});

  final bool expanded;

  @override
  Widget build(BuildContext context) {
    final host = PluginHostScope.maybeOf(context);
    if (host == null || host.slots.sidebarNavPanels.isEmpty) {
      return const SizedBox.shrink();
    }
    final tokens = RcodexDesktopTokens.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (expanded)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
            child: Text(
              '扩展工具',
              style: DesktopType.caption.copyWith(
                fontSize: 11,
                color: tokens.textMuted,
              ),
            ),
          ),
        for (final slot in host.slots.sidebarNavPanels)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
            child: Material(
              color: host.isSlotActive(slot.key)
                  ? tokens.sidebarActive
                  : Colors.transparent,
              borderRadius: BorderRadius.circular(DesktopRadius.md),
              child: InkWell(
                onTap: () => host.openPanel(
                  slot.plugin.id,
                  slot.panel.id,
                  openMode: slot.openMode,
                ),
                borderRadius: BorderRadius.circular(DesktopRadius.md),
                child: SizedBox(
                  height: 30,
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    child: Row(
                      mainAxisAlignment: expanded
                          ? MainAxisAlignment.start
                          : MainAxisAlignment.center,
                      children: [
                        DesktopIcon(
                          DesktopGlyph.puzzle,
                          size: 14,
                          color: host.isSlotActive(slot.key)
                              ? tokens.textPrimary
                              : tokens.textMuted,
                        ),
                        if (expanded) ...[
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              slot.label,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: DesktopType.caption.copyWith(
                                fontSize: 12.5,
                                color: tokens.textPrimary,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

/// 左导轨底部插件触发条（`sidebar.footer`）。
final class PluginSidebarFooterTriggers extends StatelessWidget {
  const PluginSidebarFooterTriggers({super.key, this.expanded = true});

  final bool expanded;

  @override
  Widget build(BuildContext context) {
    final host = PluginHostScope.maybeOf(context);
    if (host == null || host.slots.sidebarFooterPanels.isEmpty) {
      return const SizedBox.shrink();
    }
    return Padding(
      padding: EdgeInsets.only(
        left: expanded ? 4 : 0,
        right: expanded ? 4 : 0,
        bottom: 10,
      ),
      child: _PluginSlotTriggerStrip(
        panels: host.slots.sidebarFooterPanels,
        maxDirect: 3,
        compact: false,
        iconOnly: !expanded,
      ),
    );
  }
}

/// 会话与群顶栏插件入口（`workspace.header`）。
final class PluginWorkspaceHeaderTriggers extends StatelessWidget {
  const PluginWorkspaceHeaderTriggers({super.key});

  @override
  Widget build(BuildContext context) {
    final host = PluginHostScope.maybeOf(context);
    if (host == null || host.slots.workspaceHeaderPanels.isEmpty) {
      return const SizedBox.shrink();
    }
    return Padding(
      padding: const EdgeInsets.only(right: 6),
      child: _PluginSlotTriggerStrip(
        panels: host.slots.workspaceHeaderPanels,
        maxDirect: 3,
        compact: true,
      ),
    );
  }
}

/// 输入框工具栏插件入口（`composer.toolbar`）。
final class PluginComposerToolbarTriggers extends StatelessWidget {
  const PluginComposerToolbarTriggers({super.key});

  @override
  Widget build(BuildContext context) {
    final host = PluginHostScope.maybeOf(context);
    if (host == null || host.slots.composerToolbarPanels.isEmpty) {
      return const SizedBox.shrink();
    }
    return _PluginSlotTriggerStrip(
      panels: host.slots.composerToolbarPanels,
      maxDirect: 3,
      compact: true,
    );
  }
}

/// 底部全局轻状态栏（`status.bar`）：无挂载插件时零占位。
final class PluginStatusBarStrip extends StatelessWidget {
  const PluginStatusBarStrip({super.key});

  @override
  Widget build(BuildContext context) {
    final host = PluginHostScope.maybeOf(context);
    if (host == null || host.slots.statusBarPanels.isEmpty) {
      return const SizedBox.shrink();
    }
    final tokens = RcodexDesktopTokens.of(context);
    return Container(
      height: 28,
      padding: const EdgeInsets.symmetric(horizontal: 12),
      decoration: BoxDecoration(
        color: tokens.surfaceL1,
        border: Border(top: BorderSide(color: tokens.drawerHairline)),
      ),
      child: Row(
        children: [
          Expanded(
            child: _PluginSlotTriggerStrip(
              panels: host.slots.statusBarPanels,
              maxDirect: 4,
              compact: true,
            ),
          ),
        ],
      ),
    );
  }
}

/// 插件宿主浮层（右侧 LRU 多页签抽屉 / 居中 Modal / 轻浮层 Popover）。
final class PluginHostOverlay extends StatelessWidget {
  const PluginHostOverlay({super.key});

  @override
  Widget build(BuildContext context) {
    final host = PluginHostScope.maybeOf(context);
    if (host == null) return const SizedBox.shrink();
    final data = host.data;
    if (data == null) return const SizedBox.shrink();

    final tokens = RcodexDesktopTokens.of(context);
    final modalSlot = host.slots.findByKey(host.modalSlotKey);
    final popoverSlot = host.slots.findByKey(host.popoverSlotKey);

    return Stack(
      children: [
        if (host.drawerOpen && host.aliveDrawerKeys.isNotEmpty)
          Positioned.fill(
            child: Align(
              alignment: Alignment.centerRight,
              child: Container(
                width: host.drawerWidth,
                height: double.infinity,
                decoration: BoxDecoration(
                  color: tokens.surfaceL4,
                  border: Border(left: BorderSide(color: tokens.drawerHairline)),
                  boxShadow: tokens.elevationShadows(DesktopElevation.l4),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _buildDrawerHeader(tokens, host),
                    Expanded(
                      child: IndexedStack(
                        index: host.aliveDrawerKeys
                            .indexOf(host.activeDrawerKey ?? '')
                            .clamp(0, host.aliveDrawerKeys.length - 1),
                        children: [
                          for (final key in host.aliveDrawerKeys)
                            _buildSlotSandbox(host, key),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        if (popoverSlot != null)
          Positioned(
            right: 16,
            bottom: 36,
            child: SizedBox(
              width: 400,
              height: 480,
              child: DesktopSurface(
                elevation: DesktopElevation.l4,
                radius: DesktopRadius.xxl,
                clipBehavior: Clip.antiAlias,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _OverlayTitleBar(
                      title: popoverSlot.label,
                      onReload: () => host.reloadSlot(popoverSlot.key),
                      onClose: host.closePopover,
                    ),
                    Expanded(child: _buildSlotSandbox(host, popoverSlot.key)),
                  ],
                ),
              ),
            ),
          ),
        if (modalSlot != null)
          Positioned.fill(
            child: GestureDetector(
              onTap: host.closeModal,
              child: ColoredBox(
                color: Colors.black.withValues(alpha: 0.35),
                child: Center(
                  child: GestureDetector(
                    onTap: () {},
                    child: SizedBox(
                      width: 820,
                      height: 600,
                      child: DesktopSurface(
                        elevation: DesktopElevation.l4,
                        radius: DesktopRadius.xxl,
                        clipBehavior: Clip.antiAlias,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            _OverlayTitleBar(
                              title: modalSlot.label,
                              onReload: () => host.reloadSlot(modalSlot.key),
                              onClose: host.closeModal,
                            ),
                            Expanded(
                              child: _buildSlotSandbox(host, modalSlot.key),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }

  Widget _buildDrawerHeader(
    RcodexDesktopTokens tokens,
    PluginHostController host,
  ) {
    final activeKey = host.activeDrawerKey;
    return Container(
      height: DesktopMetrics.header,
      padding: const EdgeInsets.symmetric(horizontal: 10),
      decoration: BoxDecoration(
        color: tokens.surfaceL1,
        border: Border(bottom: BorderSide(color: tokens.drawerHairline)),
      ),
      child: Row(
        children: [
          Expanded(
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                for (final key in host.aliveDrawerKeys)
                  Builder(
                    builder: (_) {
                      final slot = host.slots.findByKey(key);
                      if (slot == null) return const SizedBox.shrink();
                      final selected = key == activeKey;
                      return Padding(
                        padding: const EdgeInsets.only(right: 4),
                        child: InkWell(
                          onTap: () => host.selectDrawerTab(key),
                          borderRadius: BorderRadius.circular(DesktopRadius.md),
                          child: selected
                              ? DesktopSurface(
                                  elevation: DesktopElevation.l3,
                                  radius: DesktopRadius.md,
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 8,
                                    vertical: 6,
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Text(
                                        slot.label,
                                        style: DesktopType.caption.copyWith(
                                          fontSize: 12,
                                          fontWeight: FontWeight.w500,
                                          color: tokens.textPrimary,
                                        ),
                                      ),
                                      const SizedBox(width: 4),
                                      InkWell(
                                        onTap: () => host.closeDrawerTab(key),
                                        child: DesktopIcon(
                                          DesktopGlyph.close,
                                          size: 11,
                                          color: tokens.textMuted,
                                        ),
                                      ),
                                    ],
                                  ),
                                )
                              : Padding(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 8,
                                    vertical: 6,
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Text(
                                        slot.label,
                                        style: DesktopType.caption.copyWith(
                                          fontSize: 12,
                                          fontWeight: FontWeight.w400,
                                          color: tokens.textSecondary,
                                        ),
                                      ),
                                      const SizedBox(width: 4),
                                      InkWell(
                                        onTap: () => host.closeDrawerTab(key),
                                        child: DesktopIcon(
                                          DesktopGlyph.close,
                                          size: 11,
                                          color: tokens.textMuted,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                        ),
                      );
                    },
                  ),
              ],
            ),
          ),
          if (activeKey != null) ...[
            IconButton(
              tooltip: '刷新面板',
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
              onPressed: () => host.reloadSlot(activeKey),
              icon: DesktopIcon(
                DesktopGlyph.refresh,
                size: 13,
                color: tokens.textMuted,
              ),
            ),
            IconButton(
              tooltip: '切换宽窄',
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
              onPressed: host.toggleDrawerWidth,
              icon: DesktopIcon(
                DesktopGlyph.chevronsLeft,
                size: 13,
                color: tokens.textMuted,
              ),
            ),
            IconButton(
              tooltip: '弹出为居中窗口',
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
              onPressed: () => host.promoteDrawerToModal(activeKey),
              icon: DesktopIcon(
                DesktopGlyph.open,
                size: 13,
                color: tokens.textMuted,
              ),
            ),
          ],
          IconButton(
            tooltip: '关闭抽屉',
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
            onPressed: host.closeDrawer,
            icon: DesktopIcon(
              DesktopGlyph.close,
              size: 13,
              color: tokens.textMuted,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildSlotSandbox(PluginHostController host, String key) {
    final slot = host.slots.findByKey(key);
    final data = host.data;
    if (slot == null || data == null) return const SizedBox.shrink();
    return DesktopPluginPanelSandbox(
      key: ValueKey('host-slot-${slot.key}'),
      data: data,
      plugin: slot.plugin,
      panel: slot.panel,
      initialPayload: host.payloadForSlot(key),
      activeWorkspaceId: host.activeWorkspaceId,
      reloadSignal: host.reloadSignalForSlot(key),
    );
  }
}

final class _OverlayTitleBar extends StatelessWidget {
  const _OverlayTitleBar({
    required this.title,
    required this.onReload,
    required this.onClose,
  });

  final String title;
  final VoidCallback onReload;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Container(
      height: DesktopMetrics.header,
      padding: const EdgeInsets.symmetric(horizontal: 14),
      decoration: BoxDecoration(
        color: tokens.surfaceL1,
        border: Border(bottom: BorderSide(color: tokens.drawerHairline)),
      ),
      child: Row(
        children: [
          DesktopIcon(DesktopGlyph.puzzle, size: 14, color: tokens.primary),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: DesktopType.body.copyWith(
                fontSize: 13,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          IconButton(
            tooltip: '刷新',
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
            onPressed: onReload,
            icon: DesktopIcon(
              DesktopGlyph.refresh,
              size: 13,
              color: tokens.textMuted,
            ),
          ),
          IconButton(
            tooltip: '关闭',
            padding: EdgeInsets.zero,
            constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
            onPressed: onClose,
            icon: DesktopIcon(
              DesktopGlyph.close,
              size: 13,
              color: tokens.textMuted,
            ),
          ),
        ],
      ),
    );
  }
}
