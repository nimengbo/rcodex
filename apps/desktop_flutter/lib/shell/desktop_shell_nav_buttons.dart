part of 'desktop_shell_nav.dart';

final class _LaunchButton extends StatelessWidget {
  const _LaunchButton({
    required this.expanded,
    required this.selected,
    required this.onTap,
  });
  final bool expanded, selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = selected
        ? launcherTokens(context)
        : RcodexDesktopTokens.of(context);
    final child = expanded
        ? DesktopSurface(
            elevation: DesktopElevation.l3,
            color: selected ? tokens.primary : null,
            radius: DesktopRadius.xl,
            onTap: onTap,
            child: SizedBox(
              height: 34,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 10),
                child: Row(
                  children: [
                    DesktopIcon(
                      DesktopGlyph.plus,
                      size: 16,
                      color: selected ? tokens.onPrimary : tokens.brandDot,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        '发起需求',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: DesktopType.ui.copyWith(
                          fontSize: 13,
                          fontWeight: FontWeight.w500,
                          color: selected
                              ? tokens.onPrimary
                              : tokens.textPrimary,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          )
        : Center(
            child: DesktopSurface(
              elevation: DesktopElevation.l3,
              color: selected ? tokens.primary : null,
              radius: DesktopRadius.xl,
              onTap: onTap,
              child: SizedBox.square(
                dimension: 32,
                child: Center(
                  child: DesktopIcon(
                    DesktopGlyph.plus,
                    size: 16,
                    color: selected ? tokens.onPrimary : tokens.brandDot,
                  ),
                ),
              ),
            ),
          );
    return Padding(
      padding: EdgeInsets.symmetric(horizontal: expanded ? 20 : 16),
      child: expanded ? child : Tooltip(message: '发起需求', child: child),
    );
  }
}

final class _NeedsInputNavButton extends StatelessWidget {
  const _NeedsInputNavButton({
    required this.expanded,
    required this.total,
    required this.running,
    required this.selected,
    required this.onTap,
  });

  final bool expanded;
  final int total;
  final int running;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final warning = tokens.semantic(DesktopTone.warning);
    final countText = total > 99 ? '99+' : '$total';
    final tooltip = '待我处理 · $total · 运行中 $running · Alt+I';

    final body = expanded
        ? SizedBox(
            height: 40,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8),
              child: Row(
                children: [
                  DesktopIcon(
                    DesktopGlyph.bell,
                    size: 16,
                    color: selected ? tokens.brandDot : tokens.textSecondary,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      '待我处理',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DesktopType.body.copyWith(
                        fontSize: 14,
                        fontWeight: selected
                            ? FontWeight.w600
                            : FontWeight.w500,
                        color: selected
                            ? tokens.textPrimary
                            : tokens.textSecondary,
                      ),
                    ),
                  ),
                  if (total > 0)
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 7,
                        vertical: 2,
                      ),
                      decoration: BoxDecoration(
                        color: warning.soft,
                        borderRadius: BorderRadius.circular(DesktopRadius.pill),
                      ),
                      child: Text(
                        countText,
                        style: DesktopType.micro.copyWith(
                          fontSize: 11.5,
                          fontFeatures: DesktopType.figures,
                          color: warning.foreground,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          )
        : SizedBox.square(
            dimension: 40,
            child: Stack(
              alignment: Alignment.center,
              children: [
                DesktopIcon(
                  DesktopGlyph.bell,
                  size: 16,
                  color: selected ? tokens.brandDot : tokens.textSecondary,
                ),
                if (total > 0)
                  Positioned(
                    top: 2,
                    right: 2,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 4,
                        vertical: 1,
                      ),
                      decoration: BoxDecoration(
                        color: warning.soft,
                        borderRadius: BorderRadius.circular(DesktopRadius.pill),
                      ),
                      child: Text(
                        countText,
                        style: DesktopType.micro.copyWith(
                          fontSize: 9.5,
                          fontFeatures: DesktopType.figures,
                          color: warning.foreground,
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          );

    return Padding(
      padding: EdgeInsets.symmetric(horizontal: expanded ? 20 : 12),
      child: Tooltip(
        message: tooltip,
        child: selected
            ? DesktopSurface(
                elevation: DesktopElevation.l2,
                radius: DesktopRadius.lg,
                onTap: onTap,
                child: body,
              )
            : InkWell(
                borderRadius: BorderRadius.circular(DesktopRadius.lg),
                onTap: onTap,
                child: body,
              ),
      ),
    );
  }
}

final class _NavRow extends StatelessWidget {
  const _NavRow({
    super.key,
    required this.item,
    required this.expanded,
    required this.height,
  });

  final DesktopShellNavItem item;
  final bool expanded;
  final double height;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final warning = tokens.semantic(DesktopTone.warning);
    final iconColor = item.selected ? tokens.brandDot : tokens.textSecondary;
    final labelColor = item.selected
        ? tokens.textPrimary
        : tokens.textSecondary;

    final inner = SizedBox(
      height: height,
      child: Padding(
        padding: EdgeInsets.symmetric(horizontal: expanded ? 12 : 0),
        child: expanded
            ? Row(
                children: [
                  DesktopIcon(item.icon, size: 16, color: iconColor),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      item.label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DesktopType.body.copyWith(
                        fontSize: 14,
                        fontWeight: item.selected
                            ? FontWeight.w600
                            : FontWeight.w400,
                        color: labelColor,
                      ),
                    ),
                  ),
                  if (item.badgeCount > 0)
                    DesktopBadge(
                      item.badgeCount > 99 ? '99+' : '${item.badgeCount}',
                      tone: DesktopTone.warning,
                    )
                  else if (item.warningDot)
                    Container(
                      width: 6,
                      height: 6,
                      decoration: BoxDecoration(
                        color: warning.base,
                        shape: BoxShape.circle,
                      ),
                    ),
                ],
              )
            : Center(
                child: Stack(
                  clipBehavior: Clip.none,
                  children: [
                    DesktopIcon(item.icon, size: 16, color: iconColor),
                    if (item.badgeCount > 0 || item.warningDot)
                      Positioned(
                        top: -2,
                        right: -4,
                        child: Container(
                          width: 6,
                          height: 6,
                          decoration: BoxDecoration(
                            color: warning.base,
                            shape: BoxShape.circle,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
      ),
    );

    final row = Semantics(
      button: true,
      selected: item.selected,
      label: item.label,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: item.onTap,
        // 激活态 L2 表面由底层 DesktopNavMotionPill 共享承载，行本体透明防双层叠加
        child: MouseRegion(cursor: SystemMouseCursors.click, child: inner),
      ),
    );

    return expanded
        ? row
        : Tooltip(
            message: item.badgeCount > 0
                ? '${item.label}（${item.badgeCount}）'
                : item.label,
            child: row,
          );
  }
}
