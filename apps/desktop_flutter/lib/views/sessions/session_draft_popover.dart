import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

/// 始终以触发器的实际位置计算可用空间，窄窗贴边、矮窗内部滚动。
class SessionDraftPopover extends StatefulWidget {
  const SessionDraftPopover({
    super.key,
    required this.width,
    required this.trigger,
    required this.panel,
    this.alignRight = false,
    this.onClose,
    this.controller,
  });
  final double width;
  final bool alignRight;
  final VoidCallback? onClose;
  final OverlayPortalController? controller;
  final Widget Function(VoidCallback open) trigger;
  final Widget Function(VoidCallback close) panel;

  @override
  State<SessionDraftPopover> createState() => _SessionDraftPopoverState();
}

class _SessionDraftPopoverState extends State<SessionDraftPopover> {
  late final _overlay = widget.controller ?? OverlayPortalController();

  @override
  void initState() {
    super.initState();
    FocusManager.instance.addEarlyKeyEventHandler(_onKey);
  }

  @override
  void dispose() {
    FocusManager.instance.removeEarlyKeyEventHandler(_onKey);
    super.dispose();
  }

  KeyEventResult _onKey(KeyEvent event) {
    if (_overlay.isShowing &&
        event is KeyDownEvent &&
        event.logicalKey == LogicalKeyboardKey.escape) {
      _close();
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  void _close() {
    if (!_overlay.isShowing) return;
    _overlay.hide();
    widget.onClose?.call();
  }

  @override
  Widget build(BuildContext context) {
    return OverlayPortal.overlayChildLayoutBuilder(
      controller: _overlay,
      overlayChildBuilder: (context, info) {
        final bounds = MatrixUtils.transformRect(
          info.childPaintTransform,
          Offset.zero & info.childSize,
        );
        final screen = info.overlaySize;
        final width = math.min(widget.width, screen.width - 32);
        final left = (widget.alignRight ? bounds.right - width : bounds.left)
            .clamp(16.0, screen.width - width - 16);
        final above = bounds.top - 22;
        final below = screen.height - bounds.bottom - 22;
        final up = above >= 156 || above >= below;
        return Stack(
          children: [
            Positioned.fill(
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: _close,
              ),
            ),
            Positioned(
              left: left,
              width: width,
              bottom: up ? screen.height - bounds.top + 10 : null,
              top: up ? null : bounds.bottom + 10,
              child: CallbackShortcuts(
                bindings: {
                  const SingleActivator(LogicalKeyboardKey.escape): _close,
                },
                child: FocusScope(
                  autofocus: true,
                  child: Material(
                    color: Colors.transparent,
                    child: DesktopSurface(
                      elevation: DesktopElevation.l4,
                      radius: 14,
                      clipBehavior: Clip.antiAlias,
                      child: ConstrainedBox(
                        constraints: BoxConstraints(
                          maxHeight: math.max(0, up ? above : below),
                        ),
                        child: SingleChildScrollView(
                          primary: false,
                          child: Material(
                            type: MaterialType.transparency,
                            child: widget.panel(_close),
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
      },
      child: widget.trigger(_overlay.show),
    );
  }
}
