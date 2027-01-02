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
  late final glide = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 2800),
  );
  late final opacity = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 320),
    value: widget.busy ? 1 : 0,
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
    motion =
        !MediaQuery.disableAnimationsOf(context) &&
        TickerMode.valuesOf(context).enabled;
    if (!motion) {
      press.reset();
      pointer.value = null;
    }
    _sync();
  }

  void _sync({bool changed = false}) {
    final enabled = motion && DesktopMotion.shouldRunAmbientLoop(context);
    if (enabled && widget.busy) {
      if (!sweep.isAnimating) sweep.repeat();
      if (!glide.isAnimating) glide.repeat();
    } else if (!widget.busy || MediaQuery.disableAnimationsOf(context)) {
      sweep.reset();
      glide.reset();
    } else {
      // 窗口失活时暂停时钟，恢复时从冻结的相位继续。
      sweep.stop();
      glide.stop();
    }
    final target = widget.busy ? 1.0 : 0.0;
    if (!enabled) {
      opacity.value = target;
    } else if (changed) {
      opacity.animateTo(target, curve: Curves.ease);
    }
  }

  @override
  void didUpdateWidget(DesktopComposerShell old) {
    super.didUpdateWidget(old);
    _sync(changed: old.busy != widget.busy);
    if (motion && widget.recoil && !old.recoil) press.forward(from: 0);
  }

  @override
  void dispose() {
    sweep.dispose();
    glide.dispose();
    opacity.dispose();
    press.dispose();
    pointer.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = RcodexDesktopTokens.of(context);
    // Console --radius-2xl = 9px × 1.8。只调整输入框，不修改全局圆角。
    const corner = Radius.circular(16.2);
    final radius = widget.dockJoined || widget.topConnected
        ? const BorderRadius.vertical(bottom: corner)
        : const BorderRadius.all(corner);
    final accent = t.accent == DesktopAccent.graphite
        ? (t.dark ? const Color(0xffdc785a) : const Color(0xffb04e35))
        : t.brandDot;
    return MouseRegion(
      onHover: motion ? (e) => pointer.value = e.localPosition : null,
      onExit: (_) => pointer.value = null,
      child: ScaleTransition(
        scale: TweenSequence<double>([
          TweenSequenceItem(tween: Tween(begin: 1.0, end: .988), weight: 35),
          TweenSequenceItem(tween: Tween(begin: .988, end: 1.0), weight: 65),
        ]).animate(press),
        child: Stack(
          children: [
            DesktopSurface(
              elevation: DesktopElevation.l3,
              borderRadius: radius,
              borderColor: widget.dragging || widget.focused
                  ? t.brandDot.withValues(alpha: widget.dragging ? .55 : .45)
                  : null,
              animate: true,
              child: widget.child,
            ),
            Positioned.fill(
              child: IgnorePointer(
                child: RepaintBoundary(
                  child: CustomPaint(
                    painter: _Sheen(
                      pointer,
                      sweep,
                      glide,
                      opacity,
                      accent,
                      radius,
                      border: t.dark
                          ? const Color(0xff2f2d29)
                          : const Color(0xffdcd7cd),
                      focused: widget.focused,
                      reduced: MediaQuery.disableAnimationsOf(context),
                      running:
                          widget.busy &&
                          DesktopMotion.shouldRunAmbientLoop(context),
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
    );
  }
}

class _Sheen extends CustomPainter {
  final BorderRadius radius;
  _Sheen(
    this.pointer,
    this.sweep,
    this.glide,
    this.opacity,
    this.color,
    this.radius, {
    required this.border,
    required this.focused,
    required this.reduced,
    required this.running,
  }) : highlight = _beamHighlight(color),
       super(repaint: Listenable.merge([pointer, sweep, glide, opacity]));
  final ValueNotifier<Offset?> pointer;
  final Animation<double> sweep, glide, opacity;
  final Color color, highlight, border;
  final bool focused, reduced, running;

  @override
  void paint(Canvas canvas, Size size) {
    if (size.shortestSide <= 3) return;
    final rect = Offset.zero & size;
    final edge = radius.toRRect(rect).scaleRadii();
    // 1px padding 以外均由内层表面遮住，仅顶缘滑光高 1.5px。
    final inner = edge.deflate(1);
    if (opacity.value > 0) {
      final base = Color.lerp(
        border,
        color,
        reduced
            ? .55
            : focused
            ? .42
            : 0,
      )!;
      canvas.drawDRRect(edge, inner, Paint()..color = base);
    }
    if (reduced) return;
    final clear = color.withValues(alpha: 0);
    if (pointer.value case final point?) {
      canvas.drawDRRect(
        edge,
        inner,
        Paint()
          ..shader = RadialGradient(
            colors: [
              color.withValues(alpha: .495),
              color.withValues(alpha: .108),
              clear,
            ],
            stops: const [0, .45, .72],
          ).createShader(Rect.fromCircle(center: point, radius: 240)),
      );
    }
    // 角度 0 本身是有效帧。CSS 从正上方顺时针旋转，Skia 从正右方起算。
    if (opacity.value > 0) {
      final alpha = opacity.value;
      canvas.drawDRRect(
        edge,
        inner,
        Paint()
          ..shader = SweepGradient(
            colors: [
              clear,
              clear,
              color.withValues(alpha: .22 * alpha),
              color.withValues(alpha: alpha),
              highlight.withValues(alpha: alpha),
              highlight.withValues(alpha: 0),
            ],
            stops: const [0, 230 / 360, 270 / 360, 318 / 360, 340 / 360, 1],
            transform: GradientRotation((sweep.value - .25) * 2 * math.pi),
          ).createShader(rect),
      );
    }
    if (!running || size.width <= 32) return;
    // CSS ease-in-out 分别作用于 0→50% 和 50→100%，位移相对滑光自身宽度。
    final phase = 1 - (2 * glide.value - 1).abs();
    final progress = Curves.easeInOut.transform(phase);
    final width = size.width - 32;
    final band = Rect.fromLTWH(
      16 + width * (.96 * progress - .48),
      0,
      width,
      1.5,
    );
    canvas.save();
    canvas.clipRRect(edge);
    canvas.drawRRect(
      RRect.fromRectAndRadius(band, const Radius.circular(.75)),
      Paint()
        ..shader = LinearGradient(
          colors: [
            clear,
            color.withValues(alpha: .72 * (.25 + .65 * progress)),
            clear,
          ],
        ).createShader(band),
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(_Sheen old) =>
      old.color != color ||
      old.radius != radius ||
      old.border != border ||
      old.running != running ||
      old.reduced != reduced ||
      old.focused != focused;
}

// CSS color-mix(in oklch, accent 72%, #ffd7c2)，按最短色相弧插值。
// 默认主题使用 Chromium 的 sRGB 结果，其他强调色仅在创建 painter 时换算。
Color _beamHighlight(Color color) {
  if (color == const Color(0xffb04e35)) return const Color(0xffc77559);
  if (color == const Color(0xffdc785a)) return const Color(0xffe79375);
  double linear(double c) =>
      c <= .04045 ? c / 12.92 : math.pow((c + .055) / 1.055, 2.4).toDouble();
  double root(double c) => math.pow(c, 1 / 3).toDouble();
  double cube(double c) => c * c * c;
  double srgb(double c) =>
      (c <= .0031308 ? 12.92 * c : 1.055 * math.pow(c, 1 / 2.4) - .055).clamp(
        0.0,
        1.0,
      );
  final r = linear(color.r), g = linear(color.g), b = linear(color.b);
  final l = root(.4122214708 * r + .5363325363 * g + .0514459929 * b);
  final m = root(.2119034982 * r + .6806995451 * g + .1073969566 * b);
  final s = root(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  final x = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s;
  final y = .0259040371 * l + .7827717662 * m - .808675766 * s;
  final light =
      .72 * (.2104542553 * l + .793617785 * m - .0040720468 * s) +
      .28 * .907624102;
  final c = math.sqrt(x * x + y * y);
  final chroma = .72 * c + .28 * .053097002;
  const peachHue = .860876868;
  final hue = c < 1e-6 ? peachHue : math.atan2(y, x);
  final h = hue + .28 * ((peachHue - hue + math.pi) % (2 * math.pi) - math.pi);
  final a = chroma * math.cos(h), z = chroma * math.sin(h);
  final ll = cube(light + .3963377774 * a + .2158037573 * z);
  final mm = cube(light - .1055613458 * a - .0638541728 * z);
  final ss = cube(light - .0894841775 * a - 1.291485548 * z);
  return Color.from(
    alpha: 1,
    red: srgb(4.0767416621 * ll - 3.3077115913 * mm + .2309699292 * ss),
    green: srgb(-1.2684380046 * ll + 2.6097574011 * mm - .3413193965 * ss),
    blue: srgb(-.0041960863 * ll - .7034186147 * mm + 1.707614701 * ss),
  );
}
