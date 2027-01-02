import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'desktop_motion.dart';
import 'desktop_primitives.dart';
import 'desktop_tokens.dart';

/// 追光只重绘装饰层，输入正文与选区在扫光期间保持原树。
final class DesktopComposerShell extends StatefulWidget {
  const DesktopComposerShell({
    super.key,
    required this.child,
    this.focused = false,
    this.dragging = false,
    this.topConnected = false,
    this.dockJoined = false,
    this.busy = false,
    this.recoil = false,
    this.dragLabel,
  });
  final Widget child;
  final bool focused, dragging, topConnected, dockJoined, busy, recoil;
  final String? dragLabel;
  @override
  State<DesktopComposerShell> createState() => _ComposerState();
}

class _ComposerState extends State<DesktopComposerShell>
    with TickerProviderStateMixin {
  late final sweep = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 3200),
  );
  late final press = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 180),
  );
  final pointer = ValueNotifier<Offset?>(null);
  bool motion = false;
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    motion = !MediaQuery.disableAnimationsOf(context);
    if (!motion) {
      press.reset();
      pointer.value = null;
    }
    _sync();
  }

  void _sync() {
    final run =
        widget.busy &&
        DesktopMotion.shouldRunAmbientLoop(context) &&
        TickerMode.valuesOf(context).enabled;
    if (run && !sweep.isAnimating) sweep.repeat();
    if (!run && sweep.isAnimating) sweep.reset();
  }

  @override
  void didUpdateWidget(DesktopComposerShell old) {
    super.didUpdateWidget(old);
    _sync();
    if (motion && widget.recoil && !old.recoil) press.forward(from: 0);
  }

  @override
  void dispose() {
    sweep.dispose();
    press.dispose();
    pointer.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = RcodexDesktopTokens.of(context);
    final radius = widget.dockJoined || widget.topConnected
        ? const BorderRadius.vertical(
            bottom: Radius.circular(DesktopRadius.xxl),
          )
        : BorderRadius.circular(DesktopRadius.xxl);
    return MouseRegion(
      onHover: motion ? (e) => pointer.value = e.localPosition : null,
      onExit: (_) => pointer.value = null,
      child: ScaleTransition(
        scale: TweenSequence<double>([
          TweenSequenceItem(tween: Tween(begin: 1.0, end: .988), weight: 35),
          TweenSequenceItem(tween: Tween(begin: .988, end: 1.0), weight: 65),
        ]).animate(press),
        child: DesktopSurface(
          elevation: DesktopElevation.l3,
          borderRadius: radius,
          color: t.composerBg,
          borderColor: widget.dragging || widget.focused
              ? t.brandDot.withValues(alpha: widget.dragging ? .55 : .45)
              : null,
          animate: true,
          child: Stack(
            children: [
              widget.child,
              Positioned.fill(
                child: IgnorePointer(
                  child: ClipRRect(
                    borderRadius: radius,
                    child: RepaintBoundary(
                      child: CustomPaint(
                        painter: _Sheen(pointer, sweep, t.brandDot, radius),
                      ),
                    ),
                  ),
                ),
              ),
              if (widget.dragging && widget.dragLabel != null)
                Positioned.fill(
                  child: IgnorePointer(
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        color: t.composerBg.withValues(alpha: .94),
                        borderRadius: radius,
                      ),
                      child: Center(child: Text(widget.dragLabel!)),
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Sheen extends CustomPainter {
  final BorderRadius radius;
  _Sheen(this.pointer, this.sweep, this.color, this.radius)
    : super(repaint: Listenable.merge([pointer, sweep]));
  final ValueNotifier<Offset?> pointer;
  final Animation<double> sweep;
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    if (size.shortestSide <= 3) return;
    final rect = Offset.zero & size;
    final edge = radius.toRRect(rect);
    final inner = edge.deflate(1.5);
    // 只绘制外沿，悬停与忙碌效果均不覆盖文字、光标和选区。
    if (pointer.value case final point?) {
      canvas.drawDRRect(
        edge,
        inner,
        Paint()
          ..shader = RadialGradient(
            colors: [color.withValues(alpha: .6), color.withValues(alpha: 0)],
          ).createShader(Rect.fromCircle(center: point, radius: 130)),
      );
    }
    if (sweep.value <= 0) return;
    final clear = color.withValues(alpha: 0);
    canvas.drawDRRect(
      edge,
      inner,
      Paint()
        ..shader = SweepGradient(
          colors: [clear, color.withValues(alpha: .85), clear, clear],
          stops: const [0, .18, .22, 1],
          transform: GradientRotation(sweep.value * 2 * math.pi),
        ).createShader(rect),
    );
    canvas.drawDRRect(
      edge,
      edge.deflate(1),
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [color.withValues(alpha: .32), clear],
        ).createShader(Rect.fromLTWH(0, 0, size.width, 12)),
    );
  }

  @override
  bool shouldRepaint(_Sheen old) => old.color != color || old.radius != radius;
}
