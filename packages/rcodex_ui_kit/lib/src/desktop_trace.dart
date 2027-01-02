import 'dart:async';

import 'package:flutter/material.dart';

import 'desktop_code_block.dart';
import 'desktop_icon.dart';
import 'desktop_motion.dart';
import 'desktop_primitives.dart';
import 'desktop_theme.dart';
import 'desktop_tokens.dart';

enum DesktopTraceStepKind { reasoning, command, tool, file, approval, error }

enum DesktopTraceStepStatus { running, error, done }

/// 单步执行过程模型（CR-03）。
@immutable
final class DesktopTraceStepData {
  const DesktopTraceStepData({
    required this.id,
    required this.kind,
    required this.title,
    this.detail,
    this.status = DesktopTraceStepStatus.done,
    this.timestamp,
  });

  final String id;
  final DesktopTraceStepKind kind;
  final String title;
  final String? detail;
  final DesktopTraceStepStatus status;
  final DateTime? timestamp;
}

String formatTraceClockTime(DateTime? time) {
  if (time == null) return '';
  final local = time.toLocal();
  final hh = local.hour.toString().padLeft(2, '0');
  final mm = local.minute.toString().padLeft(2, '0');
  return '$hh:$mm';
}

String formatTraceStepClockTime(DateTime? time) {
  if (time == null) return '';
  final local = time.toLocal();
  final hh = local.hour.toString().padLeft(2, '0');
  final mm = local.minute.toString().padLeft(2, '0');
  final ss = local.second.toString().padLeft(2, '0');
  return '$hh:$mm:$ss';
}

String formatTraceElapsed(
  DateTime? startedAt,
  DateTime? endedAt, {
  required bool running,
  DateTime? now,
}) {
  if (startedAt == null) return '';
  final end = running ? (now ?? DateTime.now()) : (endedAt ?? startedAt);
  final seconds = end.difference(startedAt).inSeconds;
  if (seconds < 0) return '';
  if (seconds < 60) return '${seconds}s';
  final mins = seconds ~/ 60;
  final rem = seconds % 60;
  if (mins < 60) return '${mins}m ${rem}s';
  final hours = mins ~/ 60;
  final remMins = mins % 60;
  return '${hours}h ${remMins}m';
}

final class DesktopTraceExpansion {
  bool open = false;
  final expandedIds = <String>{};
}

/// 去盒化的执行过程折叠块（对齐 Console `SessionTraceBlock`）：
/// - 单行折叠胶囊（`rounded-full bg-muted/35`）+ 展开态 `1.5px` 左侧时间轴导轨；
/// - 运行状态只控制计时器；外层与步骤仅响应用户操作。
final class DesktopTraceBlock extends StatefulWidget {
  const DesktopTraceBlock({
    super.key,
    required this.steps,
    this.startedAt,
    this.endedAt,
    this.traceFailed = false,
    this.expansion,
    this.codeSpanBuilder,
  });

  final List<DesktopTraceStepData> steps;
  final DateTime? startedAt;
  final DateTime? endedAt;
  final bool traceFailed;
  final DesktopTraceExpansion? expansion;
  final DesktopCodeSpanBuilder? codeSpanBuilder;

  @override
  State<DesktopTraceBlock> createState() => _DesktopTraceBlockState();
}

final class _DesktopTraceBlockState extends State<DesktopTraceBlock> {
  final _local = DesktopTraceExpansion();
  DesktopTraceExpansion get _state => widget.expansion ?? _local;
  bool get _open => _state.open;
  bool _hovered = false;
  Timer? _ticker;
  DateTime _now = DateTime.now();

  bool get _hasRunning =>
      widget.steps.any((step) => step.status == DesktopTraceStepStatus.running);

  @override
  void initState() {
    super.initState();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _syncTicker();
  }

  @override
  void didUpdateWidget(covariant DesktopTraceBlock oldWidget) {
    super.didUpdateWidget(oldWidget);
    _now = DateTime.now();
    _syncTicker();
  }

  void _syncTicker() {
    if (_hasRunning && DesktopMotion.shouldRunAmbientLoop(context)) {
      _ticker ??= Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() => _now = DateTime.now());
      });
    } else {
      _ticker?.cancel();
      _ticker = null;
    }
  }

  @override
  void dispose() {
    _ticker?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (widget.steps.isEmpty) return const SizedBox.shrink();
    final tokens = RcodexDesktopTokens.of(context);
    final success = tokens.semantic(DesktopTone.success);
    final danger = tokens.semantic(DesktopTone.danger);
    final hasRunning = _hasRunning;
    final lastStep = widget.steps.last;
    final hasError =
        widget.traceFailed ||
        (!hasRunning && lastStep.status == DesktopTraceStepStatus.error);
    final timeLabel = formatTraceClockTime(widget.startedAt ?? widget.endedAt);
    final elapsedLabel = formatTraceElapsed(
      widget.startedAt,
      widget.endedAt,
      running: hasRunning,
      now: _now,
    );
    final prefix = hasRunning
        ? '执行中（${widget.steps.length} 步）'
        : '已处理 ${widget.steps.length} 步';
    final cleanTitle = lastStep.title.trim();
    final shortTitle = cleanTitle.length > 48
        ? cleanTitle.substring(0, 48)
        : cleanTitle;
    final summaryText = shortTitle.isEmpty ? prefix : '$prefix · $shortTitle';

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          MouseRegion(
            cursor: SystemMouseCursors.click,
            onEnter: (_) => setState(() => _hovered = true),
            onExit: (_) => setState(() => _hovered = false),
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => setState(() => _state.open = !_open),
              child: Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  color: _hovered
                      ? Color.alphaBlend(tokens.hover, tokens.surfaceWell)
                      : tokens.surfaceWell,
                  borderRadius: BorderRadius.circular(DesktopRadius.pill),
                ),
                child: Row(
                  children: [
                    _TraceStatusIcon(
                      status: hasRunning
                          ? DesktopTraceStepStatus.running
                          : hasError
                          ? DesktopTraceStepStatus.error
                          : DesktopTraceStepStatus.done,
                    ),
                    if (timeLabel.isNotEmpty) ...[
                      const SizedBox(width: 8),
                      Text(
                        timeLabel,
                        style: DesktopType.code.copyWith(
                          fontSize: 11,
                          color: tokens.textMuted.withValues(alpha: 0.78),
                          fontFeatures: DesktopType.figures,
                        ),
                      ),
                    ],
                    if (!hasRunning) ...[
                      const SizedBox(width: 8),
                      Text(
                        hasError ? '失败' : '已完成',
                        style: DesktopType.caption.copyWith(
                          fontSize: 12,
                          fontWeight: FontWeight.w500,
                          color: hasError
                              ? danger.foreground
                              : success.foreground,
                        ),
                      ),
                    ],
                    const SizedBox(width: 8),
                    Expanded(
                      child: _TraceShimmerText(
                        text: summaryText,
                        active: hasRunning,
                        style: DesktopType.caption.copyWith(
                          fontSize: 12,
                          fontWeight: FontWeight.w500,
                          color: tokens.textPrimary.withValues(alpha: 0.86),
                        ),
                      ),
                    ),
                    if (elapsedLabel.isNotEmpty) ...[
                      const SizedBox(width: 8),
                      Text(
                        elapsedLabel,
                        style: DesktopType.code.copyWith(
                          fontSize: 11,
                          color: tokens.textMuted.withValues(alpha: 0.78),
                          fontFeatures: DesktopType.figures,
                        ),
                      ),
                    ],
                    const SizedBox(width: 6),
                    AnimatedRotation(
                      turns: _open ? 0.25 : 0,
                      duration: DesktopMotion.resolve(
                        context,
                        DesktopMotion.standard,
                      ),
                      child: DesktopIcon(
                        DesktopGlyph.chevronRight,
                        size: 13,
                        color: tokens.textMuted,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          if (_open)
            Container(
              margin: const EdgeInsets.only(left: 14, top: 8, bottom: 4),
              padding: const EdgeInsets.only(left: 16, right: 4),
              decoration: BoxDecoration(
                border: Border(
                  left: BorderSide(color: tokens.drawerHairline, width: 1.5),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (var i = 0; i < widget.steps.length; i++)
                    Padding(
                      padding: EdgeInsets.only(
                        bottom: i + 1 < widget.steps.length ? 6 : 0,
                      ),
                      child: DesktopTraceStepItem(
                        key: ValueKey(widget.steps[i].id),
                        step: widget.steps[i],
                        expansion: _state,
                        codeSpanBuilder: widget.codeSpanBuilder,
                      ),
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

/// 单条执行流水步骤：支持无详情纯单行、思考过程柔和段落与命令紧凑可复制代码块。
final class DesktopTraceStepItem extends StatefulWidget {
  const DesktopTraceStepItem({
    super.key,
    required this.step,
    this.compact = false,
    this.expansion,
    this.codeSpanBuilder,
  });

  final DesktopTraceStepData step;
  final bool compact;
  final DesktopTraceExpansion? expansion;
  final DesktopCodeSpanBuilder? codeSpanBuilder;

  @override
  State<DesktopTraceStepItem> createState() => _DesktopTraceStepItemState();
}

final class _DesktopTraceStepItemState extends State<DesktopTraceStepItem> {
  final _local = DesktopTraceExpansion();
  Set<String> get _ids => (widget.expansion ?? _local).expandedIds;
  bool get _expanded => _ids.contains(widget.step.id);

  bool get _isError =>
      widget.step.status == DesktopTraceStepStatus.error ||
      widget.step.kind == DesktopTraceStepKind.error;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final isReasoning = widget.step.kind == DesktopTraceStepKind.reasoning;
    final detailText = widget.step.detail?.trim() ?? '';
    final hasDetail = detailText.isNotEmpty;
    final normalizedStatus =
        _isError && widget.step.status != DesktopTraceStepStatus.running
        ? DesktopTraceStepStatus.error
        : widget.step.status;
    final clock = formatTraceStepClockTime(widget.step.timestamp);

    final row = Row(
      children: [
        _TraceStatusIcon(status: normalizedStatus),
        if (clock.isNotEmpty) ...[
          const SizedBox(width: 6),
          Text(
            clock,
            style: DesktopType.code.copyWith(
              fontSize: 11,
              color: tokens.textMuted.withValues(alpha: 0.78),
              fontFeatures: DesktopType.figures,
            ),
          ),
        ],
        const SizedBox(width: 6),
        Expanded(
          child: Text(
            widget.step.title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: DesktopType.caption.copyWith(
              fontSize: 12,
              fontWeight: FontWeight.w500,
              color: normalizedStatus == DesktopTraceStepStatus.error
                  ? danger.foreground
                  : tokens.textPrimary.withValues(
                      alpha: isReasoning ? 0.90 : 0.80,
                    ),
            ),
          ),
        ),
        if (hasDetail) ...[
          const SizedBox(width: 4),
          AnimatedRotation(
            turns: _expanded ? 0.25 : 0,
            duration: DesktopMotion.resolve(context, DesktopMotion.fast),
            child: DesktopIcon(
              DesktopGlyph.chevronRight,
              size: 12,
              color: tokens.textMuted,
            ),
          ),
        ],
      ],
    );

    if (!hasDetail) return row;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        MouseRegion(
          cursor: SystemMouseCursors.click,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => setState(() {
              if (!_ids.remove(widget.step.id)) _ids.add(widget.step.id);
            }),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 2),
              child: row,
            ),
          ),
        ),
        if (_expanded)
          Container(
            margin: const EdgeInsets.only(left: 7, top: 4, bottom: 2),
            padding: const EdgeInsets.only(left: 12),
            decoration: BoxDecoration(
              border: Border(
                left: BorderSide(color: tokens.drawerHairline, width: 1.5),
              ),
            ),
            child: isReasoning
                ? ConstrainedBox(
                    constraints: BoxConstraints(
                      maxHeight: widget.compact ? 160 : 224,
                    ),
                    child: SingleChildScrollView(
                      child: SelectionArea(
                        child: Text(
                          detailText,
                          style: DesktopType.caption.copyWith(
                            fontSize: 12,
                            height: 1.6,
                            color: tokens.textMuted,
                          ),
                        ),
                      ),
                    ),
                  )
                : DesktopCodeBlock(
                    code: detailText,
                    size: DesktopCodeBlockSize.sm,
                    variant: _isError
                        ? DesktopCodeBlockVariant.destructive
                        : DesktopCodeBlockVariant.standard,
                    showHeader: false,
                    wrapLines: true,
                    showLineNumbers: false,
                    maxHeight: widget.compact ? 160 : 256,
                    spanBuilder: widget.codeSpanBuilder,
                  ),
          ),
      ],
    );
  }
}

/// 实时工作灵动胶囊与智能体活动卡片内的紧凑步骤行。
final class DesktopTraceLiveStepRow extends StatelessWidget {
  const DesktopTraceLiveStepRow({
    super.key,
    required this.title,
    this.status = DesktopTraceStepStatus.running,
    this.timestamp,
  });

  final String title;
  final DesktopTraceStepStatus status;
  final DateTime? timestamp;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final clock = formatTraceStepClockTime(timestamp);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Row(
        children: [
          _TraceStatusIcon(status: status),
          if (clock.isNotEmpty) ...[
            const SizedBox(width: 6),
            Text(
              clock,
              style: DesktopType.code.copyWith(
                fontSize: 11,
                color: tokens.textMuted.withValues(alpha: 0.78),
                fontFeatures: DesktopType.figures,
              ),
            ),
          ],
          const SizedBox(width: 6),
          Expanded(
            child: Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: DesktopType.caption.copyWith(
                fontSize: 12,
                color: tokens.textSecondary,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

final class _TraceStatusIcon extends StatelessWidget {
  const _TraceStatusIcon({required this.status});

  final DesktopTraceStepStatus status;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return switch (status) {
      DesktopTraceStepStatus.running => DesktopSpinner(
        size: 13,
        color: tokens.primary,
      ),
      DesktopTraceStepStatus.error => DesktopIcon(
        DesktopGlyph.alertCircle,
        size: 14,
        color: tokens.semantic(DesktopTone.danger).base,
      ),
      DesktopTraceStepStatus.done => DesktopIcon(
        DesktopGlyph.checkCircle2,
        size: 14,
        color: tokens.semantic(DesktopTone.success).base,
      ),
    };
  }
}

final class _TraceShimmerText extends StatefulWidget {
  const _TraceShimmerText({
    required this.text,
    required this.active,
    required this.style,
  });

  final String text;
  final bool active;
  final TextStyle style;

  @override
  State<_TraceShimmerText> createState() => _TraceShimmerTextState();
}

final class _TraceShimmerTextState extends State<_TraceShimmerText>
    with SingleTickerProviderStateMixin {
  AnimationController? _controller;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _syncAnimation();
  }

  @override
  void didUpdateWidget(covariant _TraceShimmerText oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active != widget.active) _syncAnimation();
  }

  void _syncAnimation() {
    if (!widget.active || !DesktopMotion.shouldRunAmbientLoop(context)) {
      _controller?.dispose();
      _controller = null;
      return;
    }
    _controller ??= AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1600),
    )..repeat();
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
      return Text(
        widget.text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: widget.style,
      );
    }
    return AnimatedBuilder(
      animation: controller,
      builder: (context, _) {
        final baseColor = widget.style.color ?? Colors.grey;
        final highlight = Color.lerp(baseColor, Colors.white, 0.55) ?? baseColor;
        final t = controller.value * 2 - 0.5;
        return ShaderMask(
          blendMode: BlendMode.srcIn,
          shaderCallback: (bounds) => LinearGradient(
            begin: Alignment(t - 0.4, 0),
            end: Alignment(t + 0.4, 0),
            colors: [baseColor, highlight, baseColor],
          ).createShader(bounds),
          child: Text(
            widget.text,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: widget.style,
          ),
        );
      },
    );
  }
}
