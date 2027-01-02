part of 'session_drawer_floating_header_view.dart';

extension _DrawerControls on _SessionDrawerFloatingHeaderState {
  Widget _compactHeader(BuildContext context, Color dotColor) {
    // 横屏安全区会进一步压缩 220dp 侧栏，优先保留空间名和操作热区。
    return LayoutBuilder(
      builder: (context, box) => _compactRow(context, dotColor, box.maxWidth),
    );
  }

  Widget _compactRow(BuildContext context, Color dotColor, double width) {
    final tokens = context.appThemeTokens;
    final name = widget.title?.trim();
    final label = name == null || name.isEmpty ? context.tr('默认空间') : name;
    final action = widget.isDemoMode ? context.tr('退出演示') : context.tr('切换空间');
    return SizedBox(
      height: 48,
      child: Padding(
        padding: width < 204
            ? EdgeInsets.zero
            : const EdgeInsets.only(left: 6, right: 4),
        child: Row(
          children: [
            Expanded(
              child: Builder(
                builder: (anchor) => Tooltip(
                  message: '$action · $label · ${widget.status}',
                  child: InkWell(
                    key: const ValueKey('gateway-namespace-quick-switch'),
                    borderRadius: BorderRadius.circular(12),
                    onTap: widget.isDemoMode
                        ? widget.onExitDemo
                        : widget.onSwitchNamespace == null
                        ? null
                        : () => widget.onSwitchNamespace!(anchor),
                    child: SizedBox(
                      height: 44,
                      child: Row(
                        children: [
                          if (width >= 244) ...[
                            SizedBox.square(dimension: 24, child: widget.brand),
                            const SizedBox(width: 6),
                          ],
                          Flexible(
                            child: Text(
                              label,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: Theme.of(context).textTheme.labelLarge
                                  ?.copyWith(
                                    color: tokens.textPrimary,
                                    fontWeight: FontWeight.w600,
                                  ),
                            ),
                          ),
                          if (width >= 204)
                            Icon(
                              widget.isDemoMode
                                  ? Icons.logout_rounded
                                  : Icons.expand_more_rounded,
                              size: 18,
                              color: tokens.textSecondary,
                            ),
                          const SizedBox(width: 4),
                          SizedBox.square(
                            dimension: 6,
                            child: DecoratedBox(
                              decoration: BoxDecoration(
                                color: dotColor,
                                shape: BoxShape.circle,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
            Builder(
              builder: (anchor) => SizedBox.square(
                dimension: 44,
                child: IconButton(
                  key: const ValueKey('session-drawer-usage'),
                  tooltip: context.tr('今日用量'),
                  onPressed: widget.onOpenUsage,
                  onLongPress: widget.onOpenQuota == null
                      ? null
                      : () => widget.onOpenQuota!(anchor),
                  icon: Icon(
                    Icons.bar_chart_rounded,
                    color: tokens.textSecondary,
                    size: 21,
                  ),
                ),
              ),
            ),
            SizedBox.square(
              dimension: 44,
              child: IconButton(
                key: const ValueKey('session-drawer-settings'),
                tooltip: context.tr('设置'),
                onPressed: widget.onOpenSettings,
                icon: Icon(
                  Icons.settings_outlined,
                  color: tokens.textSecondary,
                  size: 19,
                ),
              ),
            ),
            if (widget.createAction != null) widget.createAction!,
          ],
        ),
      ),
    );
  }

  Widget _status(BuildContext context, Color dotColor) {
    final tokens = context.appThemeTokens;
    final motionTokens = tokens.motion;
    final statusTextColor = switch (widget.statusTone) {
      DrawerConnectionTone.healthy =>
        _recoveringBanner ? motionTokens.ringSuccess : tokens.textMuted,
      DrawerConnectionTone.warning => motionTokens.ringWarning,
      DrawerConnectionTone.error => motionTokens.ringDanger,
    };
    final Color? capsuleColor = switch (widget.statusTone) {
      DrawerConnectionTone.healthy =>
        _recoveringBanner ? tokens.successSoft : null,
      DrawerConnectionTone.warning => tokens.warningSoft,
      DrawerConnectionTone.error => tokens.dangerSoft,
    };
    final Color? capsuleBorder = switch (widget.statusTone) {
      DrawerConnectionTone.healthy =>
        _recoveringBanner ? tokens.successBorder : null,
      DrawerConnectionTone.warning => tokens.warningBorder,
      DrawerConnectionTone.error => tokens.dangerBorder,
    };

    // 扫光与胶囊动效严格收敛在连接状态小区域，绝不铺到品牌 Logo 与标题上方。
    return GatewayReconnectSweep(
      triggerCount: _recoverySweepCount,
      sweepColor: motionTokens.sweepLight,
      child: AnimatedContainer(
        duration: AppMotion.resolveCrossFade(
          context,
          normal: AppMotion.snappyDuration,
        ),
        curve: AppMotion.snappyCurve,
        padding: capsuleColor != null
            ? const EdgeInsets.symmetric(horizontal: 8, vertical: 2)
            : EdgeInsets.zero,
        decoration: BoxDecoration(
          color: capsuleColor ?? Colors.transparent,
          borderRadius: BorderRadius.circular(999),
          border: capsuleBorder != null
              ? Border.all(color: capsuleBorder, width: 0.8)
              : null,
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            GatewayHeartbeatDot(
              color: dotColor,
              pulsing: widget.statusTone == DrawerConnectionTone.healthy,
            ),
            const SizedBox(width: 5),
            Flexible(
              child: Text(
                widget.status,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  fontSize: 11.5,
                  fontWeight: capsuleColor != null
                      ? FontWeight.w600
                      : FontWeight.w500,
                  height: 1.2,
                  color: statusTextColor,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  (Widget, Widget) _namespace(BuildContext context, Widget statusCapsule) {
    final tokens = context.appThemeTokens;
    final isDark =
        ThemeData.estimateBrightnessForColor(tokens.pageBackground) ==
        Brightness.dark;
    final namespaceLabel = (widget.title?.trim().isNotEmpty == true)
        ? widget.title!.trim()
        : context.tr('默认空间');
    final canSwitchNamespace = widget.onSwitchNamespace != null;
    final capsuleBg = tokens.surface.withValues(alpha: isDark ? .65 : .72);
    final namespaceCapsule = Builder(
      builder: (anchorContext) => Semantics(
        button: widget.isDemoMode
            ? widget.onExitDemo != null
            : canSwitchNamespace,
        label: widget.isDemoMode
            ? namespaceLabel
            : '${context.tr('切换空间')}：$namespaceLabel',
        child: CompactTapTarget(
          key: const ValueKey('gateway-namespace-quick-switch'),
          onTap: widget.isDemoMode
              ? widget.onExitDemo
              : (canSwitchNamespace
                    ? () => widget.onSwitchNamespace!(anchorContext)
                    : null),
          child: Material(
            color: capsuleBg,
            shape: const StadiumBorder(),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              customBorder: const StadiumBorder(),
              onTap: widget.isDemoMode
                  ? widget.onExitDemo
                  : (canSwitchNamespace
                        ? () => widget.onSwitchNamespace!(anchorContext)
                        : null),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 30),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 5,
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        Icons.layers_outlined,
                        size: 14.5,
                        color: (widget.isDemoMode || canSwitchNamespace)
                            ? tokens.textSecondary
                            : tokens.textMuted,
                      ),
                      const SizedBox(width: 5),
                      Flexible(
                        child: Text(
                          namespaceLabel,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.labelMedium
                              ?.copyWith(
                                fontSize: 12.5,
                                fontWeight: FontWeight.w600,
                                height: 1.2,
                                color: (widget.isDemoMode || canSwitchNamespace)
                                    ? tokens.textPrimary
                                    : tokens.textMuted,
                              ),
                        ),
                      ),
                      if (widget.isDemoMode) ...[
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 6,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: tokens.primarySoft,
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            context.tr('演示'),
                            style: Theme.of(context).textTheme.labelSmall
                                ?.copyWith(
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.w700,
                                  color: tokens.primary,
                                  height: 1.1,
                                ),
                          ),
                        ),
                      ] else ...[
                        const SizedBox(width: 2),
                        Icon(
                          Icons.keyboard_arrow_down_rounded,
                          size: 16,
                          color: canSwitchNamespace
                              ? tokens.textSecondary
                              : tokens.textMuted,
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );

    final Widget statusWidget;
    if (widget.isDemoMode) {
      statusWidget = CompactTapTarget(
        key: const ValueKey('drawer-demo-connect-gateway-btn'),
        onTap: widget.onExitDemo,
        child: Material(
          color: tokens.primarySoft,
          shape: const StadiumBorder(),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            customBorder: const StadiumBorder(),
            onTap: widget.onExitDemo,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 30),
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 5,
                ),
                child: Text(
                  context.tr('连接网关'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.labelMedium?.copyWith(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: tokens.primary,
                    height: 1.2,
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    } else {
      statusWidget = widget.onTapStatus != null
          ? Semantics(
              button: true,
              child: InkWell(
                key: const ValueKey('drawer-status-tap-target'),
                borderRadius: BorderRadius.circular(999),
                onTap: widget.onTapStatus,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(
                    minWidth: 44,
                    minHeight: 44,
                  ),
                  child: Center(
                    widthFactor: 1,
                    heightFactor: 1,
                    child: statusCapsule,
                  ),
                ),
              ),
            )
          : statusCapsule;
    }
    return (namespaceCapsule, statusWidget);
  }
}
