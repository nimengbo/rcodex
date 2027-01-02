import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

class SessionDraftBackdrop extends StatelessWidget {
  const SessionDraftBackdrop({super.key});

  @override
  Widget build(BuildContext context) {
    final t = RcodexDesktopTokens.of(context);
    return IgnorePointer(
      child: RepaintBoundary(
        child: CustomPaint(
          painter: _Landscape(
            t.brandDot,
            t.textPrimary,
            MediaQuery.sizeOf(context),
          ),
        ),
      ),
    );
  }
}

class _Landscape extends CustomPainter {
  const _Landscape(this.brand, this.ink, this.screen);
  final Color brand, ink;
  final Size screen;

  @override
  void paint(Canvas canvas, Size size) {
    void glow(
      double y,
      double width,
      double height,
      double alpha,
      double blur,
    ) {
      final rect = Rect.fromCenter(
        center: Offset(size.width / 2, y),
        width: width,
        height: height,
      );
      canvas.save();
      canvas.translate(rect.center.dx, rect.center.dy);
      canvas.scale(1, height / width);
      canvas.drawCircle(
        Offset.zero,
        width / 2,
        Paint()
          ..shader = ui.Gradient.radial(Offset.zero, width / 2, [
            brand.withValues(alpha: alpha),
            brand.withValues(alpha: 0),
          ])
          ..maskFilter = MaskFilter.blur(BlurStyle.normal, blur),
      );
      canvas.restore();
    }

    glow(size.height * .31, math.min(560, screen.width * .86), 300, .13, 28);
    glow(
      size.height - 16,
      math.min(940, screen.width * 1.18) * .81,
      218,
      .10,
      26,
    );
    final h = math.max(240.0, screen.height * .4);
    final x = size.width / 1440, y = h / 360;
    canvas.save();
    canvas.clipRect(Offset.zero & size);
    canvas.translate(0, size.height - h);
    final paint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.2
      ..color = ink.withValues(alpha: .065);
    canvas.drawPath(
      Path()
        ..moveTo(-40 * x, 258 * y)
        ..cubicTo(210 * x, 194 * y, 430 * x, 282 * y, 720 * x, 226 * y)
        ..cubicTo(1010 * x, 170 * y, 1210 * x, 248 * y, 1480 * x, 196 * y),
      paint,
    );
    final middle = Path()
      ..moveTo(-40 * x, 302 * y)
      ..cubicTo(260 * x, 238 * y, 490 * x, 318 * y, 760 * x, 262 * y)
      ..cubicTo(1030 * x, 206 * y, 1250 * x, 278 * y, 1480 * x, 236 * y);
    paint.strokeWidth = 1.1;
    for (final metric in middle.computeMetrics()) {
      for (double d = 0; d < metric.length; d += 12) {
        canvas.drawPath(metric.extractPath(d, d + 5), paint);
      }
    }
    canvas.drawPath(
      Path()
        ..moveTo(-40 * x, 336 * y)
        ..cubicTo(300 * x, 284 * y, 560 * x, 338 * y, 820 * x, 296 * y)
        ..cubicTo(1080 * x, 254 * y, 1290 * x, 310 * y, 1480 * x, 280 * y),
      paint..color = brand.withValues(alpha: .18),
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(_Landscape old) =>
      old.brand != brand || old.ink != ink || old.screen != screen;
}

class SessionDraftHero extends StatelessWidget {
  const SessionDraftHero(this.name, {super.key});
  final String name;

  @override
  Widget build(BuildContext context) {
    final t = RcodexDesktopTokens.of(context);
    final fontSize = (MediaQuery.sizeOf(context).width * .023).clamp(
      21.0,
      26.0,
    );
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        CustomPaint(
          size: const Size.square(54),
          painter: _Branch(t.brandDot, t.textPrimary, t.surfaceL0),
        ),
        const SizedBox(height: 18),
        Text(
          name.isEmpty ? '你想推进什么？' : '$name，欢迎回来。你想推进什么？',
          textAlign: TextAlign.center,
          style: DesktopType.display.copyWith(
            fontSize: fontSize,
            height: 1.32,
            letterSpacing: -fontSize * .02,
            fontWeight: FontWeight.w600,
            color: t.textPrimary,
          ),
        ),
      ],
    );
  }
}

class _Branch extends CustomPainter {
  const _Branch(this.brand, this.ink, this.canvasColor);
  final Color brand, ink, canvasColor;
  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 64);
    final stem = Path()
      ..moveTo(20, 49)
      ..lineTo(20, 28)
      ..arcToPoint(const Offset(32, 16), radius: const Radius.circular(12))
      ..lineTo(44, 16);
    final pen = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 8
      ..strokeCap = StrokeCap.round;
    canvas.drawPath(
      stem.shift(const Offset(0, 10)),
      pen
        ..color = brand.withValues(alpha: .18)
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 26),
    );
    canvas.drawPath(
      stem,
      pen
        ..maskFilter = null
        ..color = ink
        ..shader = ui.Gradient.linear(
          const Offset(20, 14),
          const Offset(36, 52),
          [ink.withValues(alpha: .92), ink.withValues(alpha: .34)],
        ),
    );
    canvas.drawCircle(
      const Offset(40, 40),
      7.2,
      Paint()
        ..shader = ui.Gradient.radial(
          const Offset(37.7, 37.12),
          10.5,
          [
            Color.lerp(brand, ink, .32)!,
            brand,
            Color.lerp(brand, canvasColor, .28)!,
          ],
          const [0, .52, 1],
        ),
    );
  }

  @override
  bool shouldRepaint(_Branch old) =>
      old.brand != brand || old.ink != ink || old.canvasColor != canvasColor;
}
