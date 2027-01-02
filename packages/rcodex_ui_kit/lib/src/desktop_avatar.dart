import 'dart:math' as math;

import 'package:flutter/material.dart';

import 'desktop_icon.dart';
import 'desktop_motion.dart';
import 'desktop_tokens.dart';

/// 头像尺寸梯度：对齐 Console `xs=20(r6) / sm=24(r6) / md=32(r8) / lg=40(r12) / xl=64(r16)`。
enum DesktopAvatarSize {
  xs(20, 6),
  sm(24, 6),
  md(32, 8),
  lg(40, 12),
  xl(64, 16);

  const DesktopAvatarSize(this.dimension, this.radius);

  final double dimension;
  final double radius;
}

/// 轻量不可变头像配置（与协议层解耦，供 UI Kit 独立渲染）。
@immutable
final class DesktopAvatarConfig {
  const DesktopAvatarConfig({
    this.mascot,
    this.accessory,
    this.palette,
    this.mediaUrl,
    this.posterUrl,
    this.mediaKind,
  });

  final String? mascot;
  final String? accessory;
  final String? palette;
  final String? mediaUrl;
  final String? posterUrl;
  final String? mediaKind;
}

final class _BotPalette {
  const _BotPalette({
    required this.id,
    required this.bgStart,
    required this.bgEnd,
    required this.primary,
    required this.accent,
    required this.cheek,
  });

  final String id;
  final Color bgStart;
  final Color bgEnd;
  final Color primary;
  final Color accent;
  final Color cheek;
}

const _palettes = <_BotPalette>[
  _BotPalette(
    id: 'coral',
    bgStart: Color(0xFFFFF1EB),
    bgEnd: Color(0xFFFFD8C9),
    primary: Color(0xFFF06543),
    accent: Color(0xFFC94326),
    cheek: Color(0xFFFF9F87),
  ),
  _BotPalette(
    id: 'ocean',
    bgStart: Color(0xFFEAF4FF),
    bgEnd: Color(0xFFC8E2FF),
    primary: Color(0xFF2563EB),
    accent: Color(0xFF1D4ED8),
    cheek: Color(0xFF7DB3FF),
  ),
  _BotPalette(
    id: 'iris',
    bgStart: Color(0xFFF3EEFF),
    bgEnd: Color(0xFFDFD1FF),
    primary: Color(0xFF7C3AED),
    accent: Color(0xFF5B21B6),
    cheek: Color(0xFFC4A7FF),
  ),
  _BotPalette(
    id: 'moss',
    bgStart: Color(0xFFEBF9F0),
    bgEnd: Color(0xFFC6F0D5),
    primary: Color(0xFF16A34A),
    accent: Color(0xFF15803D),
    cheek: Color(0xFF7CE0A0),
  ),
  _BotPalette(
    id: 'amber',
    bgStart: Color(0xFFFFF8E6),
    bgEnd: Color(0xFFFDE4A6),
    primary: Color(0xFFD97706),
    accent: Color(0xFFB45309),
    cheek: Color(0xFFFBBF24),
  ),
  _BotPalette(
    id: 'rose',
    bgStart: Color(0xFFFFF0F5),
    bgEnd: Color(0xFFFFD0E0),
    primary: Color(0xFFE11D48),
    accent: Color(0xFFBE123C),
    cheek: Color(0xFFFB7185),
  ),
  _BotPalette(
    id: 'cyan',
    bgStart: Color(0xFFE9FAFD),
    bgEnd: Color(0xFFC2F0F8),
    primary: Color(0xFF0891B2),
    accent: Color(0xFF0E7490),
    cheek: Color(0xFF67E8F9),
  ),
  _BotPalette(
    id: 'slate',
    bgStart: Color(0xFFF1F5F9),
    bgEnd: Color(0xFFCBD5E1),
    primary: Color(0xFF475569),
    accent: Color(0xFF334155),
    cheek: Color(0xFF94A3B8),
  ),
];

const _mascots = <String>[
  'coral',
  'orca',
  'fox',
  'owl',
  'octo',
  'cat',
  'bot',
  'sprout',
];

const _accessories = <String>[
  'hardhat',
  'headset',
  'visor',
  'spark',
  'antenna',
  'none',
];

/// FNV-1a 32 位确定性哈希，与 Console `bot-avatar.tsx` 保持同源映射。
int desktopStableAvatarHash(String seed) {
  var h = 2166136261;
  final effective = seed.isEmpty ? 'taskbot' : seed;
  for (final cp in effective.runes) {
    h ^= cp;
    h = (h * 16777619) & 0xFFFFFFFF;
  }
  return h;
}

({String mascot, String accessory, String palette}) resolveDesktopAvatarIdentity({
  required String seed,
  DesktopAvatarConfig? avatar,
}) {
  final hash = desktopStableAvatarHash(seed);
  final mascot = _mascots.contains(avatar?.mascot)
      ? avatar!.mascot!
      : _mascots[hash % _mascots.length];
  final accessory = _accessories.contains(avatar?.accessory)
      ? avatar!.accessory!
      : _accessories[(hash >> 4) % _accessories.length];
  final matchedPalette = _palettes
      .where((item) => item.id == avatar?.palette)
      .firstOrNull;
  final palette = matchedPalette ?? _palettes[(hash >> 8) % _palettes.length];
  return (mascot: mascot, accessory: accessory, palette: palette.id);
}

/// 统一智能体与协作群成员头像：支持鉴权自定义媒体图与 8 吉祥物 × 6 配饰 × 8 渐变矢量回退。
final class DesktopBotAvatar extends StatelessWidget {
  const DesktopBotAvatar({
    super.key,
    required this.seed,
    this.avatar,
    this.size = DesktopAvatarSize.md,
    this.customDimension,
    this.customRadius,
    this.preferStatic = false,
    this.imageHeaders,
    this.imageProvider,
    this.tooltip,
  });

  final String seed;
  final DesktopAvatarConfig? avatar;
  final DesktopAvatarSize size;
  final double? customDimension;
  final double? customRadius;
  final bool preferStatic;
  final Map<String, String>? imageHeaders;
  final ImageProvider? imageProvider;
  final String? tooltip;

  @override
  Widget build(BuildContext context) {
    final identity = resolveDesktopAvatarIdentity(seed: seed, avatar: avatar);
    final palette = _palettes.firstWhere((item) => item.id == identity.palette);
    final dimension = customDimension ?? size.dimension;
    final radius = customRadius ?? size.radius;

    final rawMedia = avatar?.mediaUrl?.trim() ?? '';
    final rawPoster = avatar?.posterUrl?.trim() ?? '';
    final lowerMedia = rawMedia.toLowerCase().split('?').first;
    final mediaIsVideoFile =
        lowerMedia.endsWith('.mp4') ||
        lowerMedia.endsWith('.webm') ||
        lowerMedia.endsWith('.mov');
    final isStaticImageUrl =
        rawMedia.isNotEmpty &&
        !mediaIsVideoFile &&
        RegExp(
          r'\.(png|jpe?g|webp|gif|bmp|avif|svg)$',
          caseSensitive: false,
        ).hasMatch(lowerMedia);
    final isVideo =
        !isStaticImageUrl && (avatar?.mediaKind == 'video' || mediaIsVideoFile);
    final targetMediaUrl = isVideo ? rawPoster : rawMedia;

    final resolvedProvider =
        imageProvider ??
        (targetMediaUrl.isNotEmpty
            ? NetworkImage(targetMediaUrl, headers: imageHeaders)
            : null);

    final vectorLayer = SizedBox.square(
      dimension: dimension,
      child: DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [palette.bgStart, palette.bgEnd],
          ),
        ),
        child: CustomPaint(
          painter: _BotMascotPainter(
            mascot: identity.mascot,
            accessory: identity.accessory,
            palette: palette,
          ),
        ),
      ),
    );

    final content = ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: SizedBox.square(
        dimension: dimension,
        child: resolvedProvider == null
            ? vectorLayer
            : Stack(
                fit: StackFit.expand,
                children: [
                  vectorLayer,
                  Image(
                    image: resolvedProvider,
                    fit: BoxFit.cover,
                    gaplessPlayback: true,
                    errorBuilder: (context, error, stackTrace) =>
                        const SizedBox.shrink(),
                  ),
                ],
              ),
      ),
    );

    if (tooltip == null || tooltip!.trim().isEmpty) return content;
    return Tooltip(message: tooltip!, child: content);
  }
}

/// 当前登录账号头像：支持 custom 鉴权头像、preset 吉祥物形象与默认 rC 品牌头像。
final class DesktopAccountAvatar extends StatelessWidget {
  const DesktopAccountAvatar({
    super.key,
    this.size = DesktopAvatarSize.md,
    this.customDimension,
    this.customRadius,
    this.imageUrl,
    this.imageHeaders,
    this.imageProvider,
    this.presetAvatar,
    this.presetSeed,
    this.tooltip,
  });

  final DesktopAvatarSize size;
  final double? customDimension;
  final double? customRadius;
  final String? imageUrl;
  final Map<String, String>? imageHeaders;
  final ImageProvider? imageProvider;
  final DesktopAvatarConfig? presetAvatar;
  final String? presetSeed;
  final String? tooltip;

  @override
  Widget build(BuildContext context) {
    if (presetAvatar != null) {
      return DesktopBotAvatar(
        seed: presetSeed ?? 'account-preset',
        avatar: presetAvatar,
        size: size,
        customDimension: customDimension,
        customRadius: customRadius,
        preferStatic: true,
        imageHeaders: imageHeaders,
        imageProvider: imageProvider,
        tooltip: tooltip,
      );
    }

    final dimension = customDimension ?? size.dimension;
    final radius = customRadius ?? size.radius;
    final tokens = RcodexDesktopTokens.of(context);
    final url = imageUrl?.trim() ?? '';
    final provider =
        imageProvider ??
        (url.isNotEmpty ? NetworkImage(url, headers: imageHeaders) : null);

    final fallback = DecoratedBox(
      decoration: BoxDecoration(
        color: tokens.primary,
        borderRadius: BorderRadius.circular(radius),
      ),
      child: Center(
        child: Text(
          'rC',
          style: TextStyle(
            fontSize: math.max(9.0, dimension * 0.38),
            fontWeight: FontWeight.w700,
            letterSpacing: -0.4,
            color: tokens.onPrimary,
            height: 1,
          ),
        ),
      ),
    );

    final content = ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: SizedBox.square(
        dimension: dimension,
        child: provider == null
            ? fallback
            : Stack(
                fit: StackFit.expand,
                children: [
                  fallback,
                  Image(
                    image: provider,
                    fit: BoxFit.cover,
                    gaplessPlayback: true,
                    errorBuilder: (context, error, stackTrace) =>
                        const SizedBox.shrink(),
                  ),
                ],
              ),
      ),
    );

    if (tooltip == null || tooltip!.trim().isEmpty) return content;
    return Tooltip(message: tooltip!, child: content);
  }
}

/// 群头像成员描述。
@immutable
final class DesktopGroupAvatarMember {
  const DesktopGroupAvatarMember({required this.botId, this.avatar});

  final String botId;
  final DesktopAvatarConfig? avatar;
}

/// 协作群列表 2×2 拼格头像：0人群标 / 1人居中 / 2人对角错位 / 3~4人四宫格 + 状态与待审角标。
final class DesktopBotGroupAvatarStack extends StatelessWidget {
  const DesktopBotGroupAvatarStack({
    super.key,
    required this.members,
    this.busy = false,
    this.queued = false,
    this.waitingCount = 0,
    this.frameless = false,
    this.dotRingColor,
    this.imageHeaders,
  });

  final List<DesktopGroupAvatarMember> members;
  final bool busy;
  final bool queued;
  final int waitingCount;
  final bool frameless;
  final Color? dotRingColor;
  final Map<String, String>? imageHeaders;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final ringColor = dotRingColor ?? tokens.sidebar;
    final shown = members.take(4).toList(growable: false);

    Widget grid;
    if (shown.isEmpty) {
      grid = Center(
        child: DesktopIcon(
          DesktopGlyph.group,
          size: 16,
          color: tokens.textMuted,
        ),
      );
    } else if (shown.length == 1) {
      grid = Center(
        child: DesktopBotAvatar(
          seed: shown.first.botId,
          avatar: shown.first.avatar,
          size: DesktopAvatarSize.md,
          preferStatic: true,
          imageHeaders: imageHeaders,
        ),
      );
    } else if (shown.length == 2) {
      grid = Stack(
        children: [
          Positioned(
            top: 2,
            left: 2,
            child: DecoratedBox(
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(6),
                border: Border.all(color: tokens.canvas, width: 1),
              ),
              child: DesktopBotAvatar(
                seed: shown[0].botId,
                avatar: shown[0].avatar,
                customDimension: 21,
                customRadius: 5,
                preferStatic: true,
                imageHeaders: imageHeaders,
              ),
            ),
          ),
          Positioned(
            right: 2,
            bottom: 2,
            child: DecoratedBox(
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(6),
                border: Border.all(color: tokens.canvas, width: 1),
              ),
              child: DesktopBotAvatar(
                seed: shown[1].botId,
                avatar: shown[1].avatar,
                customDimension: 21,
                customRadius: 5,
                preferStatic: true,
                imageHeaders: imageHeaders,
              ),
            ),
          ),
        ],
      );
    } else {
      grid = Padding(
        padding: const EdgeInsets.all(2),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                _mosaicCell(shown[0]),
                const SizedBox(width: 2),
                _mosaicCell(shown[1]),
              ],
            ),
            const SizedBox(height: 2),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                _mosaicCell(shown[2]),
                const SizedBox(width: 2),
                if (shown.length >= 4)
                  _mosaicCell(shown[3])
                else
                  const SizedBox.square(dimension: 15),
              ],
            ),
          ],
        ),
      );
    }

    final busyColor =
        tokens.dark && tokens.accent == DesktopAccent.graphite
        ? tokens.semantic(DesktopTone.info).base
        : tokens.primary;
    final warning = tokens.semantic(DesktopTone.warning);

    return SizedBox.square(
      dimension: 40,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Container(
            width: 40,
            height: 40,
            decoration: BoxDecoration(
              color: frameless
                  ? Colors.transparent
                  : tokens.muted.withValues(alpha: 0.6),
              borderRadius: BorderRadius.circular(12),
              border: frameless ? null : Border.all(color: tokens.border),
            ),
            child: grid,
          ),
          if (busy || queued)
            Positioned(
              right: -2,
              bottom: -2,
              child: _AvatarStatusDot(
                color: busy ? busyColor : tokens.textMuted,
                ringColor: ringColor,
                pulse: busy,
              ),
            ),
          if (waitingCount > 0)
            Positioned(
              right: -4,
              top: -4,
              child: frameless
                  ? Container(
                      constraints: const BoxConstraints(
                        minWidth: 16,
                        minHeight: 16,
                      ),
                      padding: const EdgeInsets.symmetric(horizontal: 4),
                      decoration: BoxDecoration(
                        color: warning.base,
                        borderRadius: BorderRadius.circular(DesktopRadius.pill),
                        border: Border.all(color: ringColor, width: 1.5),
                      ),
                      alignment: Alignment.center,
                      child: Text(
                        waitingCount > 9 ? '9+' : '$waitingCount',
                        style: TextStyle(
                          fontSize: 9.5,
                          fontWeight: FontWeight.w700,
                          color: tokens.dark
                              ? tokens.canvas
                              : tokens.textPrimary,
                          height: 1,
                        ),
                      ),
                    )
                  : Container(
                      width: 10,
                      height: 10,
                      decoration: BoxDecoration(
                        color: warning.base,
                        shape: BoxShape.circle,
                        border: Border.all(color: ringColor, width: 2),
                      ),
                    ),
            ),
        ],
      ),
    );
  }

  Widget _mosaicCell(DesktopGroupAvatarMember member) => DesktopBotAvatar(
    seed: member.botId,
    avatar: member.avatar,
    customDimension: 15,
    customRadius: 4,
    preferStatic: true,
    imageHeaders: imageHeaders,
  );
}

final class _AvatarStatusDot extends StatefulWidget {
  const _AvatarStatusDot({
    required this.color,
    required this.ringColor,
    required this.pulse,
  });

  final Color color;
  final Color ringColor;
  final bool pulse;

  @override
  State<_AvatarStatusDot> createState() => _AvatarStatusDotState();
}

final class _AvatarStatusDotState extends State<_AvatarStatusDot>
    with SingleTickerProviderStateMixin {
  AnimationController? _controller;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _syncAnimation();
  }

  @override
  void didUpdateWidget(covariant _AvatarStatusDot oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.pulse != widget.pulse) _syncAnimation();
  }

  void _syncAnimation() {
    if (!widget.pulse || !DesktopMotion.shouldRunAmbientLoop(context)) {
      _controller?.dispose();
      _controller = null;
      return;
    }
    _controller ??= AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1200),
    )..repeat(reverse: true);
  }

  @override
  void dispose() {
    _controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final controller = _controller;
    if (controller == null) {
      return _dot(1.0);
    }
    return AnimatedBuilder(
      animation: controller,
      builder: (context, _) => _dot(0.55 + 0.45 * controller.value),
    );
  }

  Widget _dot(double opacity) => Container(
    width: 10,
    height: 10,
    decoration: BoxDecoration(
      color: widget.color.withValues(alpha: opacity),
      shape: BoxShape.circle,
      border: Border.all(color: widget.ringColor, width: 2),
    ),
  );
}

final class _BotMascotPainter extends CustomPainter {
  const _BotMascotPainter({
    required this.mascot,
    required this.accessory,
    required this.palette,
  });

  final String mascot;
  final String accessory;
  final _BotPalette palette;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 64, size.height / 64);
    _paintMascot(canvas);
    _paintAccessory(canvas);
    canvas.restore();
  }

  void _paintMascot(Canvas canvas) {
    final primary = Paint()..color = palette.primary;
    final accent = Paint()..color = palette.accent;
    final cheek = Paint()..color = palette.cheek;
    final white = Paint()..color = Colors.white;
    final darkInk = Paint()..color = const Color(0xFF1E293B);
    final deepInk = Paint()..color = const Color(0xFF0F172A);

    switch (mascot) {
      case 'orca':
        canvas.drawPath(
          Path()
            ..moveTo(14, 38)
            ..cubicTo(14, 23, 23, 16, 33, 16)
            ..cubicTo(44, 16, 51, 24, 51, 37)
            ..cubicTo(51, 47, 44, 52, 32, 52)
            ..cubicTo(20, 52, 14, 47, 14, 38)
            ..close(),
          darkInk,
        );
        canvas.drawPath(
          Path()
            ..moveTo(18, 42)
            ..cubicTo(22, 36, 28, 34, 33, 34)
            ..cubicTo(40, 34, 45, 37, 47, 43)
            ..cubicTo(44, 49, 39, 51, 32, 51)
            ..cubicTo(24, 51, 19, 48, 18, 42)
            ..close(),
          white,
        );
        _drawRotatedOval(canvas, const Offset(22, 30), 4.2, 2.4, -18, white);
        _drawRotatedOval(canvas, const Offset(42, 30), 4.2, 2.4, 18, white);
        canvas.drawCircle(const Offset(25.5, 34.5), 2.1, deepInk);
        canvas.drawCircle(const Offset(38.5, 34.5), 2.1, deepInk);
        canvas.drawCircle(const Offset(26.2, 33.8), 0.7, white);
        canvas.drawCircle(const Offset(39.2, 33.8), 0.7, white);
        _smile(canvas, 29, 40, 32, 42.8, 35, 40, const Color(0xFF1E293B));
      case 'fox':
        canvas.drawPath(
          Path()
            ..moveTo(16, 18)
            ..lineTo(26, 24)
            ..lineTo(18, 32)
            ..close(),
          primary,
        );
        canvas.drawPath(
          Path()
            ..moveTo(48, 18)
            ..lineTo(38, 24)
            ..lineTo(46, 32)
            ..close(),
          primary,
        );
        final earInner = Paint()..color = const Color(0xFFFFF7ED);
        canvas.drawPath(
          Path()
            ..moveTo(18, 21)
            ..lineTo(24, 25)
            ..lineTo(19.5, 29)
            ..close(),
          earInner,
        );
        canvas.drawPath(
          Path()
            ..moveTo(46, 21)
            ..lineTo(40, 25)
            ..lineTo(44.5, 29)
            ..close(),
          earInner,
        );
        canvas.drawPath(
          Path()
            ..moveTo(16, 36)
            ..cubicTo(16, 25, 23, 21, 32, 21)
            ..cubicTo(41, 21, 48, 25, 48, 36)
            ..cubicTo(48, 46, 40, 52, 32, 52)
            ..cubicTo(24, 52, 16, 46, 16, 36)
            ..close(),
          primary,
        );
        canvas.drawPath(
          Path()
            ..moveTo(19, 41)
            ..cubicTo(22, 36, 27, 35, 32, 39)
            ..cubicTo(37, 35, 42, 36, 45, 41)
            ..cubicTo(42, 48, 37, 51, 32, 51)
            ..cubicTo(27, 51, 22, 48, 19, 41)
            ..close(),
          white,
        );
        canvas.drawCircle(const Offset(25.5, 35), 2.2, darkInk);
        canvas.drawCircle(const Offset(38.5, 35), 2.2, darkInk);
        canvas.drawPath(
          Path()
            ..moveTo(30, 40)
            ..lineTo(34, 40)
            ..lineTo(32, 42.5)
            ..close(),
          darkInk,
        );
      case 'owl':
        canvas.drawPath(
          Path()
            ..moveTo(18, 22)
            ..lineTo(24, 26)
            ..lineTo(20, 30)
            ..close(),
          accent,
        );
        canvas.drawPath(
          Path()
            ..moveTo(46, 22)
            ..lineTo(40, 26)
            ..lineTo(44, 30)
            ..close(),
          accent,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(16, 21, 32, 31),
            const Radius.circular(15),
          ),
          primary,
        );
        canvas.drawCircle(const Offset(25.5, 34), 6.2, white);
        canvas.drawCircle(const Offset(38.5, 34), 6.2, white);
        canvas.drawCircle(const Offset(25.5, 34), 2.8, darkInk);
        canvas.drawCircle(const Offset(38.5, 34), 2.8, darkInk);
        canvas.drawCircle(const Offset(26.5, 33), 0.9, white);
        canvas.drawCircle(const Offset(39.5, 33), 0.9, white);
        canvas.drawPath(
          Path()
            ..moveTo(29.5, 39)
            ..lineTo(34.5, 39)
            ..lineTo(32, 43.5)
            ..close(),
          Paint()..color = const Color(0xFFF59E0B),
        );
      case 'octo':
        canvas.drawPath(
          Path()
            ..moveTo(17, 34)
            ..cubicTo(17, 22, 23, 18, 32, 18)
            ..cubicTo(41, 18, 47, 22, 47, 34)
            ..cubicTo(47, 41, 44, 45, 40, 46)
            ..lineTo(42, 52)
            ..cubicTo(38, 52, 36, 49, 35, 47)
            ..lineTo(32, 52)
            ..lineTo(29, 47)
            ..cubicTo(28, 49, 26, 52, 22, 52)
            ..lineTo(24, 46)
            ..cubicTo(20, 45, 17, 41, 17, 34)
            ..close(),
          primary,
        );
        canvas.drawCircle(const Offset(25.5, 33), 2.4, darkInk);
        canvas.drawCircle(const Offset(38.5, 33), 2.4, darkInk);
        canvas.drawCircle(const Offset(26.3, 32.2), 0.8, white);
        canvas.drawCircle(const Offset(39.3, 32.2), 0.8, white);
        canvas.drawOval(
          Rect.fromCenter(
            center: const Offset(21, 37.5),
            width: 5.2,
            height: 3.0,
          ),
          cheek,
        );
        canvas.drawOval(
          Rect.fromCenter(
            center: const Offset(43, 37.5),
            width: 5.2,
            height: 3.0,
          ),
          cheek,
        );
        _smile(canvas, 29, 38.5, 32, 41.5, 35, 38.5, const Color(0xFF1E293B));
      case 'cat':
        canvas.drawPath(
          Path()
            ..moveTo(18, 19)
            ..lineTo(26, 24)
            ..lineTo(18, 30)
            ..close(),
          primary,
        );
        canvas.drawPath(
          Path()
            ..moveTo(46, 19)
            ..lineTo(38, 24)
            ..lineTo(46, 30)
            ..close(),
          primary,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(16, 23, 32, 28),
            const Radius.circular(13),
          ),
          primary,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(21, 29, 22, 13),
            const Radius.circular(6.5),
          ),
          darkInk,
        );
        final sky = Paint()..color = const Color(0xFF38BDF8);
        canvas.drawCircle(const Offset(27, 35.5), 2.2, sky);
        canvas.drawCircle(const Offset(37, 35.5), 2.2, sky);
        _smile(canvas, 30, 44.5, 32, 46.5, 34, 44.5, Colors.white);
      case 'bot':
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(15, 22, 34, 28),
            const Radius.circular(10),
          ),
          primary,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(11, 31, 4, 10),
            const Radius.circular(2),
          ),
          accent,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(49, 31, 4, 10),
            const Radius.circular(2),
          ),
          accent,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(20, 28, 24, 14),
            const Radius.circular(5),
          ),
          deepInk,
        );
        final cyanGlow = Paint()..color = const Color(0xFF7DD3FC);
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(24, 33, 5, 4),
            const Radius.circular(1.5),
          ),
          cyanGlow,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(35, 33, 5, 4),
            const Radius.circular(1.5),
          ),
          cyanGlow,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(27, 45, 10, 2.2),
            const Radius.circular(1.1),
          ),
          Paint()..color = Colors.white.withValues(alpha: 0.85),
        );
      case 'sprout':
        canvas.drawPath(
          Path()
            ..moveTo(32, 22)
            ..cubicTo(32, 14, 25, 11, 21, 15)
            ..cubicTo(24, 19, 28, 21, 32, 22)
            ..close(),
          Paint()..color = const Color(0xFF16A34A),
        );
        canvas.drawPath(
          Path()
            ..moveTo(32, 22)
            ..cubicTo(33, 13, 40, 11, 43, 15)
            ..cubicTo(40, 19, 36, 21, 32, 22)
            ..close(),
          Paint()..color = const Color(0xFF22C55E),
        );
        canvas.drawCircle(const Offset(32, 37), 15, primary);
        canvas.drawCircle(const Offset(26.5, 35.5), 2.2, darkInk);
        canvas.drawCircle(const Offset(37.5, 35.5), 2.2, darkInk);
        canvas.drawOval(
          Rect.fromCenter(
            center: const Offset(22, 39.5),
            width: 5.0,
            height: 3.0,
          ),
          cheek,
        );
        canvas.drawOval(
          Rect.fromCenter(
            center: const Offset(42, 39.5),
            width: 5.0,
            height: 3.0,
          ),
          cheek,
        );
        _smile(canvas, 29, 40.5, 32, 43.2, 35, 40.5, const Color(0xFF1E293B));
      default: // coral
        canvas.drawPath(
          Path()
            ..moveTo(18, 35)
            ..cubicTo(18, 24, 23, 19, 32, 19)
            ..cubicTo(41, 19, 46, 24, 46, 35)
            ..cubicTo(46, 46, 41, 51, 32, 51)
            ..cubicTo(23, 51, 18, 46, 18, 35)
            ..close(),
          primary,
        );
        canvas.drawCircle(const Offset(17.5, 32), 4.2, primary);
        canvas.drawCircle(const Offset(46.5, 32), 4.2, primary);
        canvas.drawCircle(const Offset(26, 35), 2.3, darkInk);
        canvas.drawCircle(const Offset(38, 35), 2.3, darkInk);
        canvas.drawCircle(const Offset(26.8, 34.2), 0.8, white);
        canvas.drawCircle(const Offset(38.8, 34.2), 0.8, white);
        canvas.drawOval(
          Rect.fromCenter(
            center: const Offset(22, 39),
            width: 5.4,
            height: 3.0,
          ),
          cheek,
        );
        canvas.drawOval(
          Rect.fromCenter(
            center: const Offset(42, 39),
            width: 5.4,
            height: 3.0,
          ),
          cheek,
        );
        _smile(canvas, 29, 40.2, 32, 43.2, 35, 40.2, const Color(0xFF1E293B));
    }
  }

  void _paintAccessory(Canvas canvas) {
    switch (accessory) {
      case 'hardhat':
        final hatPath = Path()
          ..moveTo(18, 22)
          ..cubicTo(18, 13.5, 24, 9.5, 32, 9.5)
          ..cubicTo(40, 9.5, 46, 13.5, 46, 22)
          ..close();
        canvas.drawPath(hatPath, Paint()..color = const Color(0xFFFACC15));
        canvas.drawPath(
          hatPath,
          Paint()
            ..color = const Color(0xFFCA8A04)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.4,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(29.5, 9.5, 5, 11.5),
            const Radius.circular(2),
          ),
          Paint()..color = const Color(0xFFFEF08A),
        );
        final brim = RRect.fromRectAndRadius(
          const Rect.fromLTWH(15, 20.5, 34, 3.6),
          const Radius.circular(1.8),
        );
        canvas.drawRRect(brim, Paint()..color = const Color(0xFFEAB308));
        canvas.drawRRect(
          brim,
          Paint()
            ..color = const Color(0xFFCA8A04)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.1,
        );
      case 'headset':
        canvas.drawPath(
          Path()
            ..moveTo(15, 33)
            ..cubicTo(15, 17, 22, 12, 32, 12)
            ..cubicTo(42, 12, 49, 17, 49, 33),
          Paint()
            ..color = const Color(0xFF334155)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 3
            ..strokeCap = StrokeCap.round,
        );
        final cup = Paint()..color = const Color(0xFF0F172A);
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(11.5, 29, 5, 10),
            const Radius.circular(2.5),
          ),
          cup,
        );
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(47.5, 29, 5, 10),
            const Radius.circular(2.5),
          ),
          cup,
        );
        canvas.drawPath(
          Path()
            ..moveTo(49, 38)
            ..quadraticBezierTo(48, 45, 38, 45),
          Paint()
            ..color = const Color(0xFF334155)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.8
            ..strokeCap = StrokeCap.round,
        );
        canvas.drawCircle(
          const Offset(37, 45),
          2,
          Paint()..color = const Color(0xFF38BDF8),
        );
      case 'visor':
        final lens = RRect.fromRectAndRadius(
          const Rect.fromLTWH(18, 30, 28, 9),
          const Radius.circular(4.5),
        );
        canvas.drawRRect(
          lens,
          Paint()..color = const Color(0xFF0EA5E9).withValues(alpha: 0.32),
        );
        canvas.drawRRect(
          lens,
          Paint()
            ..color = const Color(0xFF0284C7)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.6,
        );
        canvas.drawLine(
          const Offset(22, 33),
          const Offset(29, 33),
          Paint()
            ..color = Colors.white.withValues(alpha: 0.8)
            ..strokeWidth = 1.4
            ..strokeCap = StrokeCap.round,
        );
      case 'spark':
        canvas.drawPath(
          Path()
            ..moveTo(48, 9)
            ..lineTo(49.8, 13.2)
            ..lineTo(54, 15)
            ..lineTo(49.8, 16.8)
            ..lineTo(48, 21)
            ..lineTo(46.2, 16.8)
            ..lineTo(42, 15)
            ..lineTo(46.2, 13.2)
            ..close(),
          Paint()..color = const Color(0xFFF59E0B),
        );
        canvas.drawCircle(
          const Offset(15, 14),
          2.2,
          Paint()..color = const Color(0xFFF59E0B).withValues(alpha: 0.85),
        );
      case 'antenna':
        canvas.drawLine(
          const Offset(32, 19),
          const Offset(32, 10),
          Paint()
            ..color = const Color(0xFF475569)
            ..strokeWidth = 2.2
            ..strokeCap = StrokeCap.round,
        );
        canvas.drawCircle(
          const Offset(32, 9),
          3.4,
          Paint()..color = const Color(0xFF38BDF8),
        );
        canvas.drawCircle(
          const Offset(32, 9),
          3.4,
          Paint()
            ..color = const Color(0xFF0284C7)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.2,
        );
      default:
        break;
    }
  }

  void _drawRotatedOval(
    Canvas canvas,
    Offset center,
    double rx,
    double ry,
    double deg,
    Paint paint,
  ) {
    canvas.save();
    canvas.translate(center.dx, center.dy);
    canvas.rotate(deg * math.pi / 180);
    canvas.drawOval(
      Rect.fromCenter(center: Offset.zero, width: rx * 2, height: ry * 2),
      paint,
    );
    canvas.restore();
  }

  void _smile(
    Canvas canvas,
    double x1,
    double y1,
    double cx,
    double cy,
    double x2,
    double y2,
    Color color,
  ) {
    canvas.drawPath(
      Path()
        ..moveTo(x1, y1)
        ..quadraticBezierTo(cx, cy, x2, y2),
      Paint()
        ..color = color
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.8
        ..strokeCap = StrokeCap.round,
    );
  }

  @override
  bool shouldRepaint(_BotMascotPainter oldDelegate) =>
      mascot != oldDelegate.mascot ||
      accessory != oldDelegate.accessory ||
      palette.id != oldDelegate.palette.id;
}
