part of 'desktop_primitives.dart';

/// 复用导航槽位测量，使不等宽选项也能平移。
final class DesktopSegmentedControl<T> extends StatefulWidget {
  const DesktopSegmentedControl({
    super.key,
    required this.value,
    required this.options,
    required this.onChanged,
    this.height = 34,
    this.expand = false,
    this.dots = const {},
  });
  final T value;
  final List<({T value, String label, Widget? icon})> options;
  final ValueChanged<T> onChanged;
  final double height;
  final bool expand;
  final Map<T, Color> dots;
  @override
  State<DesktopSegmentedControl<T>> createState() => _SegmentedState<T>();
}

class _SegmentedState<T> extends State<DesktopSegmentedControl<T>> {
  final nodes = <FocusNode>[];
  @override
  void initState() {
    super.initState();
    _syncNodes();
  }

  @override
  void didUpdateWidget(DesktopSegmentedControl<T> oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncNodes();
  }

  void _syncNodes() {
    while (nodes.length > widget.options.length) {
      nodes.removeLast().dispose();
    }
    while (nodes.length < widget.options.length) {
      nodes.add(FocusNode());
    }
  }

  @override
  void dispose() {
    for (final node in nodes) {
      node.dispose();
    }
    super.dispose();
  }

  void _select(int index) {
    nodes[index].requestFocus();
    final next = widget.options[index].value;
    if (next != widget.value) widget.onChanged(next);
  }

  @override
  Widget build(BuildContext context) {
    final options = widget.options;
    final value = widget.value;
    final expand = widget.expand;
    final height = widget.height;
    final dots = widget.dots;
    final inset = height >= 34 ? 3.0 : 2.0;
    final t = RcodexDesktopTokens.of(context);
    final items = <Widget>[];
    for (final (i, o) in options.indexed) {
      final active = o.value == value;
      final color = active ? t.textPrimary : t.textMuted;
      final item = DesktopNavMotionSlot(
        itemKey: '$i',
        child: CallbackShortcuts(
          bindings: {
            for (final key in [
              LogicalKeyboardKey.arrowLeft,
              LogicalKeyboardKey.arrowUp,
            ])
              SingleActivator(key): () => _select((i - 1) % options.length),
            for (final key in [
              LogicalKeyboardKey.arrowRight,
              LogicalKeyboardKey.arrowDown,
            ])
              SingleActivator(key): () => _select((i + 1) % options.length),
            const SingleActivator(LogicalKeyboardKey.home): () => _select(0),
            const SingleActivator(LogicalKeyboardKey.end): () =>
                _select(options.length - 1),
          },
          child: Semantics(
            selected: active,
            child: TextButton(
              focusNode: nodes[i],
              style: TextButton.styleFrom(
                minimumSize: Size.zero,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                padding: EdgeInsets.symmetric(
                  horizontal: height >= 34 ? 12 : 8,
                ),
                foregroundColor: color,
              ),
              onPressed: () => _select(i),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (o.icon != null) ...[
                    IconTheme.merge(
                      data: IconThemeData(size: 13, color: color),
                      child: o.icon!,
                    ),
                    const SizedBox(width: 5),
                  ],
                  Flexible(
                    child: Text(
                      o.label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DesktopType.caption.copyWith(
                        color: color,
                        fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                      ),
                    ),
                  ),
                  if (dots[o.value] case final dot?)
                    Padding(
                      padding: const EdgeInsets.only(left: 5),
                      child: CircleAvatar(radius: 3, backgroundColor: dot),
                    ),
                ],
              ),
            ),
          ),
        ),
      );
      items.add(expand ? Expanded(child: item) : item);
    }
    return CustomPaint(
      painter: _SegmentWell(t.surfaceWell, t.dark),
      child: SizedBox(
        height: height,
        child: Padding(
          padding: EdgeInsets.all(inset),
          child: DesktopNavMotionPill(
            activeKey: options.indexWhere((o) => o.value == value).toString(),
            elevation: DesktopElevation.l3,
            segmentInset: inset,
            child: Row(
              mainAxisSize: expand ? MainAxisSize.max : MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: items,
            ),
          ),
        ),
      ),
    );
  }
}

/// 裁剪外环的模糊阴影，凹槽内侧带 1px 弱线，不影响文字和滑块。
class _SegmentWell extends CustomPainter {
  const _SegmentWell(this.color, this.dark);
  final Color color;
  final bool dark;
  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    final well = RRect.fromRectAndRadius(
      rect,
      const Radius.circular(DesktopRadius.xl),
    );
    canvas.drawRRect(well, Paint()..color = color);
    canvas.save();
    canvas.clipRRect(well);
    canvas.drawDRRect(
      well.inflate(10),
      well.shift(const Offset(0, 1)),
      Paint()
        ..color = dark ? const Color(0x8c000000) : const Color(0x16141311)
        ..maskFilter = MaskFilter.blur(BlurStyle.normal, dark ? 1.5 : 1),
    );
    canvas.drawDRRect(
      well,
      well.deflate(1),
      Paint()..color = dark ? const Color(0x0dffffff) : const Color(0x0a141311),
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(_SegmentWell old) =>
      color != old.color || dark != old.dark;
}
