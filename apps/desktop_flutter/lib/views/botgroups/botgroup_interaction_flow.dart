/// 协作群成员交互流发散树看板（IF-01：最近 5 轮切换、点阵画布、三次贝塞尔连线与流光、因果高亮、锁卡与双击跳转）。
library;

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'botgroup_interaction_flow_graph.dart';
import 'botgroup_ui_helpers.dart';

final class BotGroupInteractionFlowPanel extends StatefulWidget {
  const BotGroupInteractionFlowPanel({
    super.key,
    required this.messages,
    required this.members,
    required this.liveActivities,
    required this.endpoint,
    required this.onClose,
    required this.onJumpToSeq,
    required this.onOpenLiveBot,
  });

  final List<BotGroupMessageModel> messages;
  final List<BotGroupMemberModel> members;
  final List<BotGroupLiveActivityModel> liveActivities;
  final AuthConfig endpoint;
  final VoidCallback onClose;
  final ValueChanged<int> onJumpToSeq;
  final ValueChanged<String> onOpenLiveBot;

  @override
  State<BotGroupInteractionFlowPanel> createState() =>
      _BotGroupInteractionFlowPanelState();
}

class _BotGroupInteractionFlowPanelState
    extends State<BotGroupInteractionFlowPanel>
    with SingleTickerProviderStateMixin {
  final _panelFocus = FocusNode();
  final _hScroll = ScrollController();
  final _vScroll = ScrollController();
  late final AnimationController _beamController;

  String? _selectedRoundId;
  String? _hoveredNodeId;
  String? _lockedNodeId;
  bool _fitToViewport = false;
  Timer? _hoverTimer;
  String? _previewNodeId;

  List<InteractionFlowRound> _cachedRounds = const [];
  InteractionFlowRound? _cachedActiveRound;
  InteractionFlowLayout? _cachedLayout;

  @override
  void initState() {
    super.initState();
    // 即使输入框已聚焦，也让刚展开的看板接收 Esc。
    _panelFocus.requestFocus();
    _beamController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1550),
    );
    _rebuildGraph();
    WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToLatest());
  }

  @override
  void didUpdateWidget(covariant BotGroupInteractionFlowPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.messages, widget.messages) ||
        !identical(oldWidget.members, widget.members) ||
        !identical(oldWidget.liveActivities, widget.liveActivities)) {
      _rebuildGraph();
    }
  }

  void _rebuildGraph() {
    final rounds = buildInteractionFlowRounds(
      messages: widget.messages,
      members: widget.members,
      liveActivities: widget.liveActivities,
      nowMs: DateTime.now().millisecondsSinceEpoch,
    );
    _cachedRounds = rounds;
    _selectActiveRoundAndLayout();
  }

  void _selectActiveRoundAndLayout() {
    if (_cachedRounds.isEmpty) {
      _cachedActiveRound = null;
      _cachedLayout = null;
      return;
    }
    final active =
        _cachedRounds.where((r) => r.id == _selectedRoundId).firstOrNull ??
        _cachedRounds.first;
    _cachedActiveRound = active;
    _cachedLayout = computeInteractionFlowLayout(active);
  }

  @override
  void dispose() {
    _hoverTimer?.cancel();
    _panelFocus.dispose();
    _hScroll.dispose();
    _vScroll.dispose();
    _beamController.dispose();
    super.dispose();
  }

  void _scrollToLatest() {
    if (!_hScroll.hasClients) return;
    final maxExtent = _hScroll.position.maxScrollExtent;
    if (maxExtent > 0) {
      _hScroll.animateTo(
        maxExtent,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOut,
      );
    }
  }

  void _scrollHorizontalBy(double delta) {
    if (!_hScroll.hasClients) return;
    final target = (_hScroll.offset + delta).clamp(
      0.0,
      _hScroll.position.maxScrollExtent,
    );
    _hScroll.animateTo(
      target,
      duration: const Duration(milliseconds: 180),
      curve: Curves.easeOut,
    );
  }

  void _setHover(String? nodeId) {
    _hoverTimer?.cancel();
    if (nodeId == null) {
      if (_hoveredNodeId != null || _previewNodeId != null) {
        setState(() {
          _hoveredNodeId = null;
          _previewNodeId = null;
        });
      }
      return;
    }
    setState(() => _hoveredNodeId = nodeId);
    _hoverTimer = Timer(const Duration(milliseconds: 180), () {
      if (mounted && _hoveredNodeId == nodeId) {
        setState(() => _previewNodeId = nodeId);
      }
    });
  }

  Widget _withPanelFocus({required Widget child, int? focusedSeq}) {
    return Focus(
      focusNode: _panelFocus,
      onKeyEvent: (_, event) {
        if (event is! KeyDownEvent) return KeyEventResult.ignored;
        if (event.logicalKey == LogicalKeyboardKey.escape) {
          if (_lockedNodeId != null) {
            setState(() => _lockedNodeId = null);
          } else {
            widget.onClose();
          }
          return KeyEventResult.handled;
        }
        if (event.logicalKey == LogicalKeyboardKey.space &&
            focusedSeq != null) {
          widget.onClose();
          widget.onJumpToSeq(focusedSeq);
          return KeyEventResult.handled;
        }
        return KeyEventResult.ignored;
      },
      child: child,
    );
  }

  @override
  Widget build(BuildContext context) {
    final rounds = _cachedRounds;
    final tokens = RcodexDesktopTokens.of(context);
    final disableAnimations = !DesktopMotion.shouldRunAmbientLoop(context);

    if (rounds.isEmpty || _cachedActiveRound == null || _cachedLayout == null) {
      return _withPanelFocus(child: _buildEmptyPanel(tokens));
    }

    final activeRound = _cachedActiveRound!;
    final layout = _cachedLayout!;
    final hasRunningEdge = activeRound.edges.any(
      (e) => e.state == InteractionFlowNodeStatus.running,
    );

    if (hasRunningEdge && !disableAnimations) {
      if (!_beamController.isAnimating) _beamController.repeat();
    } else {
      if (_beamController.isAnimating) _beamController.stop();
    }

    final focusId = _lockedNodeId ?? _hoveredNodeId;
    final related = focusId != null
        ? collectInteractionFlowRelatedPath(activeRound.edges, focusId)
        : null;
    final focusedNode = focusId != null
        ? activeRound.nodes.where((n) => n.id == focusId).firstOrNull
        : null;
    final lockedNode = _lockedNodeId != null
        ? activeRound.nodes.where((n) => n.id == _lockedNodeId).firstOrNull
        : null;
    final previewNode = lockedNode == null && _previewNodeId != null
        ? activeRound.nodes.where((n) => n.id == _previewNodeId).firstOrNull
        : null;

    return _withPanelFocus(
      focusedSeq: focusedNode?.seq,
      child: Material(
        color: Colors.transparent,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(context).height * 0.58,
          ),
          child: DesktopSurface(
            elevation: DesktopElevation.l4,
            radius: DesktopRadius.xl,
            clipBehavior: Clip.antiAlias,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                _buildTopControlBar(tokens, rounds, activeRound),
                Flexible(
                  child: LayoutBuilder(
                    builder: (context, constraints) {
                      final viewportW = constraints.maxWidth;
                      final zoom = _fitToViewport && layout.width > viewportW
                          ? (viewportW / layout.width).clamp(0.55, 1.0)
                          : 1.0;
                      final scaledW = layout.width * zoom;
                      final scaledH = (layout.height * zoom).clamp(182.0, 344.0);

                      return SizedBox(
                        height: scaledH,
                        child: Stack(
                          children: [
                            GestureDetector(
                              onPanUpdate: (details) {
                                if (_hScroll.hasClients) {
                                  final nextX =
                                      (_hScroll.offset - details.delta.dx)
                                          .clamp(
                                            0.0,
                                            _hScroll.position.maxScrollExtent,
                                          );
                                  _hScroll.jumpTo(nextX);
                                }
                                if (_vScroll.hasClients) {
                                  final nextY =
                                      (_vScroll.offset - details.delta.dy)
                                          .clamp(
                                            0.0,
                                            _vScroll.position.maxScrollExtent,
                                          );
                                  _vScroll.jumpTo(nextY);
                                }
                              },
                              child: Scrollbar(
                                controller: _hScroll,
                                child: SingleChildScrollView(
                                  controller: _hScroll,
                                  scrollDirection: Axis.horizontal,
                                  child: SingleChildScrollView(
                                    controller: _vScroll,
                                    child: SizedBox(
                                      width: math.max(viewportW, scaledW),
                                      height: math.max(scaledH, layout.height * zoom),
                                      child: Transform.scale(
                                        scale: zoom,
                                        alignment: Alignment.topLeft,
                                        child: SizedBox(
                                          width: layout.width,
                                          height: layout.height,
                                          child: _buildCanvasContent(
                                            tokens,
                                            activeRound,
                                            layout,
                                            related,
                                            focusedNode,
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                            if (!_fitToViewport && layout.width > viewportW) ...[
                              Positioned(
                                left: 8,
                                top: scaledH / 2 - 14,
                                child: _PanNavButton(
                                  glyph: DesktopGlyph.chevronLeft,
                                  onTap: () => _scrollHorizontalBy(-260),
                                ),
                              ),
                              Positioned(
                                right: 8,
                                top: scaledH / 2 - 14,
                                child: _PanNavButton(
                                  glyph: DesktopGlyph.chevronRight,
                                  onTap: () => _scrollHorizontalBy(260),
                                ),
                              ),
                            ],
                            if (lockedNode != null)
                              Positioned(
                                right: 12,
                                bottom: 12,
                                child: _NodeDetailCard(
                                  node: lockedNode,
                                  locked: true,
                                  onUnlock: () =>
                                      setState(() => _lockedNodeId = null),
                                  onJumpToSeq: (seq) {
                                    widget.onClose();
                                    widget.onJumpToSeq(seq);
                                  },
                                  onOpenLiveBot: widget.onOpenLiveBot,
                                ),
                              )
                            else if (previewNode != null)
                              Positioned(
                                right: 12,
                                bottom: 12,
                                child: IgnorePointer(
                                  child: _NodeDetailCard(
                                    node: previewNode,
                                    locked: false,
                                    onUnlock: () {},
                                    onJumpToSeq: (_) {},
                                    onOpenLiveBot: (_) {},
                                  ),
                                ),
                              ),
                          ],
                        ),
                      );
                    },
                  ),
                ),
                _buildLegendFooter(tokens),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildEmptyPanel(RcodexDesktopTokens tokens) {
    return DesktopSurface(
      elevation: DesktopElevation.l2,
      radius: DesktopRadius.xl,
      padding: const EdgeInsets.all(20),
      child: Row(
        children: [
          DesktopIcon(DesktopGlyph.gitBranch, size: 18, color: tokens.textMuted),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              '暂无可展示的群协作交互流，发送消息后将自动生成发散树。',
              style: DesktopType.body.copyWith(color: tokens.textMuted),
            ),
          ),
          DesktopButton(
            kind: DesktopButtonKind.ghost,
            onPressed: widget.onClose,
            child: const Text('收起'),
          ),
        ],
      ),
    );
  }

  Widget _buildTopControlBar(
    RcodexDesktopTokens tokens,
    List<InteractionFlowRound> rounds,
    InteractionFlowRound activeRound,
  ) {
    return Container(
      constraints: const BoxConstraints(minHeight: 40),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: tokens.surfaceL1,
        border: Border(bottom: BorderSide(color: tokens.drawerHairline)),
      ),
      child: Row(
        children: [
          Expanded(
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  DesktopSegmentedControl<String>(
                    value: activeRound.id,
                    onChanged: (roundId) => setState(() {
                      _selectedRoundId = roundId;
                      _lockedNodeId = null;
                      _hoveredNodeId = null;
                      _selectActiveRoundAndLayout();
                    }),
                    options: [
                      for (final round in rounds)
                        (
                          value: round.id,
                          label: round.tabLabel,
                          icon: Container(
                            width: 6,
                            height: 6,
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              color: switch (round.badgeState) {
                                InteractionFlowRoundBadgeState.running =>
                                  tokens.semantic(DesktopTone.info).base,
                                InteractionFlowRoundBadgeState.waiting =>
                                  tokens.semantic(DesktopTone.warning).base,
                                InteractionFlowRoundBadgeState.queued =>
                                  tokens.textMuted,
                                InteractionFlowRoundBadgeState.done =>
                                  tokens.semantic(DesktopTone.success).base,
                              },
                            ),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(width: 10),
                  DesktopMetaText(
                    '共 ${activeRound.totalSteps} 步 · ${activeRound.durationLabel}',
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(width: 8),
          DesktopButton(
            kind: DesktopButtonKind.ghost,
            onPressed: () => setState(() => _fitToViewport = !_fitToViewport),
            child: Text(_fitToViewport ? '还原比例' : '适应画布'),
          ),
          DesktopButton(
            kind: DesktopButtonKind.ghost,
            onPressed: _scrollToLatest,
            child: const Text('定位最新'),
          ),
          DesktopButton(
            kind: DesktopButtonKind.ghost,
            onPressed: widget.onClose,
            child: const Text('收起 (Esc)'),
          ),
        ],
      ),
    );
  }

  Widget _buildCanvasContent(
    RcodexDesktopTokens tokens,
    InteractionFlowRound round,
    InteractionFlowLayout layout,
    ({Set<String> nodeIds, Set<String> edgeIds})? related,
    InteractionFlowNode? focusedNode,
  ) {
    final headers = buildGatewayImageHeaders(widget.endpoint);

    return Stack(
      children: [
        Positioned.fill(
          child: CustomPaint(
            painter: _DotGridPainter(
              dotColor: tokens.textPrimary.withValues(alpha: 0.08),
              bgColor: tokens.muted.withValues(alpha: 0.28),
            ),
          ),
        ),
        for (var c = 0; c < round.colTitles.length && c < layout.colXs.length; c++)
          Positioned(
            left: layout.colXs[c],
            top: 14,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 5,
                    vertical: 1,
                  ),
                  decoration: BoxDecoration(
                    color: tokens.muted,
                    borderRadius: BorderRadius.circular(4),
                  ),
                  child: Text(
                    '${c + 1}'.padLeft(2, '0'),
                    style: DesktopType.code.copyWith(
                      fontSize: 10,
                      color: tokens.textMuted,
                    ),
                  ),
                ),
                const SizedBox(width: 5),
                Text(
                  round.colTitles[c],
                  style: DesktopType.caption.copyWith(
                    fontSize: 11,
                    fontWeight: FontWeight.w600,
                    color: tokens.textSecondary,
                  ),
                ),
              ],
            ),
          ),
        Positioned.fill(
          child: AnimatedBuilder(
            animation: _beamController,
            builder: (context, _) => CustomPaint(
              painter: _FlowEdgesPainter(
                edges: round.edges,
                positions: layout.positions,
                tokens: tokens,
                relatedEdgeIds: related?.edgeIds,
                beamProgress: _beamController.isAnimating
                    ? _beamController.value
                    : null,
              ),
            ),
          ),
        ),
        for (final node in round.nodes)
          if (layout.positions[node.id] case final pos?)
            Positioned(
              left: pos.x,
              top: pos.y,
              child: _FlowNodeCard(
                node: node,
                endpoint: widget.endpoint,
                headers: headers,
                dimmed: related != null && !related.nodeIds.contains(node.id),
                highlighted:
                    _lockedNodeId == node.id ||
                    _hoveredNodeId == node.id ||
                    (focusedNode?.botId != null &&
                        focusedNode?.botId == node.botId &&
                        node.id != focusedNode?.id),
                onHoverChanged: (hovering) =>
                    _setHover(hovering ? node.id : null),
                onTap: () => setState(() {
                  _lockedNodeId = _lockedNodeId == node.id ? null : node.id;
                }),
                onDoubleTap: () {
                  if (node.seq != null) {
                    widget.onClose();
                    widget.onJumpToSeq(node.seq!);
                  }
                },
              ),
            ),
      ],
    );
  }

  Widget _buildLegendFooter(RcodexDesktopTokens tokens) {
    Widget item(Color color, String label) => Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 12,
          height: 2.5,
          decoration: BoxDecoration(
            color: color,
            borderRadius: BorderRadius.circular(2),
          ),
        ),
        const SizedBox(width: 4),
        Text(
          label,
          style: DesktopType.caption.copyWith(
            fontSize: 11,
            color: tokens.textMuted,
          ),
        ),
      ],
    );

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: tokens.surfaceL1,
        border: Border(top: BorderSide(color: tokens.drawerHairline)),
      ),
      child: Wrap(
        spacing: 12,
        runSpacing: 6,
        crossAxisAlignment: WrapCrossAlignment.center,
        alignment: WrapAlignment.spaceBetween,
        children: [
          Wrap(
            spacing: 12,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              item(tokens.semantic(DesktopTone.info).base, '进行中'),
              item(tokens.textMuted, '排队'),
              item(tokens.semantic(DesktopTone.success).base, '已完成接力'),
              item(tokens.semantic(DesktopTone.warning).base, '待管理员拍板'),
            ],
          ),
          Text(
            '悬浮预览 · 点击锁卡 · 双击直达消息',
            style: DesktopType.caption.copyWith(
              fontSize: 11,
              color: tokens.textMuted,
            ),
          ),
        ],
      ),
    );
  }
}

class _FlowNodeCard extends StatelessWidget {
  const _FlowNodeCard({
    required this.node,
    required this.endpoint,
    required this.headers,
    required this.dimmed,
    required this.highlighted,
    required this.onHoverChanged,
    required this.onTap,
    required this.onDoubleTap,
  });

  final InteractionFlowNode node;
  final AuthConfig endpoint;
  final Map<String, String>? headers;
  final bool dimmed;
  final bool highlighted;
  final ValueChanged<bool> onHoverChanged;
  final VoidCallback onTap;
  final VoidCallback onDoubleTap;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final (statusText, statusTone) = switch (node.status) {
      InteractionFlowNodeStatus.running => ('进行中', DesktopTone.info),
      InteractionFlowNodeStatus.queued => ('排队', DesktopTone.neutral),
      InteractionFlowNodeStatus.waiting => ('待拍板', DesktopTone.warning),
      InteractionFlowNodeStatus.skipped => ('跳过', DesktopTone.neutral),
      InteractionFlowNodeStatus.completed => ('已完成', DesktopTone.success),
    };
    final statusBg = statusTone == DesktopTone.neutral
        ? tokens.muted
        : tokens.semantic(statusTone).soft;
    final statusFg = statusTone == DesktopTone.neutral
        ? tokens.textMuted
        : tokens.semantic(statusTone).foreground;

    final isWellNode =
        node.kind == InteractionFlowNodeKind.folded ||
        node.status == InteractionFlowNodeStatus.skipped;
    final elevation = isWellNode
        ? DesktopElevation.well
        : (highlighted ? DesktopElevation.l3 : DesktopElevation.l2);
    final ringColor = highlighted
        ? tokens.brandDot.withValues(alpha: 0.6)
        : switch (node.status) {
            InteractionFlowNodeStatus.running =>
              tokens.semantic(DesktopTone.info).base.withValues(alpha: 0.55),
            InteractionFlowNodeStatus.waiting =>
              tokens.semantic(DesktopTone.warning).base.withValues(alpha: 0.55),
            _ => null,
          };
    final bgColor = switch (node.kind) {
      InteractionFlowNodeKind.decision => Color.alphaBlend(
        tokens.primary.withValues(alpha: 0.05),
        tokens.surfaceL2,
      ),
      InteractionFlowNodeKind.folded => tokens.surfaceWell,
      _ => switch (node.status) {
        InteractionFlowNodeStatus.running => Color.alphaBlend(
          tokens.semantic(DesktopTone.info).soft,
          tokens.surfaceL2,
        ),
        InteractionFlowNodeStatus.waiting => Color.alphaBlend(
          tokens.semantic(DesktopTone.warning).soft,
          tokens.surfaceL2,
        ),
        InteractionFlowNodeStatus.skipped => tokens.surfaceWell,
        _ => null,
      },
    };

    return MouseRegion(
      onEnter: (_) => onHoverChanged(true),
      onExit: (_) => onHoverChanged(false),
      child: Opacity(
        opacity: dimmed
            ? 0.35
            : (node.status == InteractionFlowNodeStatus.skipped ? 0.75 : 1.0),
        child: GestureDetector(
          onTap: onTap,
          onDoubleTap: onDoubleTap,
          child: SizedBox(
            width: FlowLayoutMetrics.nodeW,
            height: FlowLayoutMetrics.nodeH,
            child: DesktopSurface(
              elevation: elevation,
              radius: DesktopRadius.xl,
              color: bgColor,
              borderColor: ringColor,
              padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
              child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    if (node.kind == InteractionFlowNodeKind.root ||
                        node.kind == InteractionFlowNodeKind.decision)
                      ValueListenableBuilder<int>(
                        valueListenable: DesktopAccountProfileCache.revision,
                        builder: (context, _, _) {
                          final cached = DesktopAccountProfileCache.peek(
                            endpoint,
                          );
                          return DesktopAccountAvatar(
                            imageUrl: cached?.imageUrl,
                            presetAvatar: cached?.presetAvatar,
                            presetSeed: cached?.presetSeed ?? node.name,
                            size: DesktopAvatarSize.xs,
                            imageHeaders: cached?.imageHeaders ?? headers,
                          );
                        },
                      )
                    else if (node.kind == InteractionFlowNodeKind.folded)
                      DesktopIcon(
                        DesktopGlyph.layers,
                        size: 16,
                        color: tokens.textMuted,
                      )
                    else
                      DesktopBotAvatar(
                        seed: node.botId ?? node.name,
                        avatar: toDesktopAvatarConfig(node.avatar, endpoint),
                        size: DesktopAvatarSize.xs,
                        preferStatic: true,
                        imageHeaders: headers,
                      ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        node.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: DesktopType.body.copyWith(
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 5,
                        vertical: 1,
                      ),
                      decoration: BoxDecoration(
                        color: statusBg,
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text(
                        statusText,
                        style: DesktopType.caption.copyWith(
                          fontSize: 10,
                          fontWeight: FontWeight.w600,
                          color: statusFg,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Expanded(
                  child: Text(
                    node.summary,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopType.caption.copyWith(
                      fontSize: 11.5,
                      color: tokens.textSecondary,
                    ),
                  ),
                ),
                Row(
                  children: [
                    if (node.seq != null)
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 4,
                          vertical: 1,
                        ),
                        decoration: BoxDecoration(
                          color: tokens.muted,
                          borderRadius: BorderRadius.circular(4),
                        ),
                        child: Text(
                          '#${node.seq}',
                          style: DesktopType.code.copyWith(
                            fontSize: 10,
                            color: tokens.textMuted,
                          ),
                        ),
                      ),
                    if (node.kind == InteractionFlowNodeKind.decision) ...[
                      const SizedBox(width: 4),
                      const DesktopBadge(
                        '拍板',
                        tone: DesktopTone.info,
                      ),
                    ] else if (node.isSynthesis) ...[
                      const SizedBox(width: 4),
                      const DesktopBadge('汇总'),
                    ] else if (node.occurrenceIndex > 1) ...[
                      const SizedBox(width: 4),
                      Text(
                        '第 ${node.occurrenceIndex} 次',
                        style: DesktopType.caption.copyWith(
                          fontSize: 10,
                          color: tokens.textMuted,
                        ),
                      ),
                    ],
                    const Spacer(),
                    Text(
                      node.elapsedLabel.isNotEmpty
                          ? node.elapsedLabel
                          : node.timeLabel,
                      style: DesktopType.code.copyWith(
                        fontSize: 10,
                        color: tokens.textMuted,
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
          ),
        ),
      ),
    );
  }
}

class _NodeDetailCard extends StatelessWidget {
  const _NodeDetailCard({
    required this.node,
    required this.locked,
    required this.onUnlock,
    required this.onJumpToSeq,
    required this.onOpenLiveBot,
  });

  final InteractionFlowNode node;
  final bool locked;
  final VoidCallback onUnlock;
  final ValueChanged<int> onJumpToSeq;
  final ValueChanged<String> onOpenLiveBot;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return SizedBox(
      width: 296,
      child: DesktopSurface(
        elevation: DesktopElevation.l4,
        radius: DesktopRadius.xl,
        padding: const EdgeInsets.all(12),
        child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  '${node.name}${node.role != null ? ' · ${node.role}' : ''}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: DesktopType.body.copyWith(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              if (locked)
                InkWell(
                  onTap: onUnlock,
                  child: DesktopIcon(
                    DesktopGlyph.close,
                    size: 15,
                    color: tokens.textMuted,
                  ),
                ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            '接手任务：${node.task}',
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: DesktopType.caption.copyWith(color: tokens.textMuted),
          ),
          const SizedBox(height: 4),
          Text(
            '产出要点：${node.output}',
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: DesktopType.caption.copyWith(color: tokens.textPrimary),
          ),
          if (node.kind == InteractionFlowNodeKind.folded &&
              (node.foldedItems?.isNotEmpty ?? false)) ...[
            const SizedBox(height: 6),
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 110),
              child: SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    for (final item in node.foldedItems!.take(8))
                      InkWell(
                        onTap: item.seq != null
                            ? () => onJumpToSeq(item.seq!)
                            : null,
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 2),
                          child: Text(
                            '${item.seq != null ? '#${item.seq} ' : ''}${item.name}：${item.summary}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: DesktopType.caption.copyWith(
                              fontSize: 11,
                              color: item.seq != null
                                  ? tokens.primary
                                  : tokens.textMuted,
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ],
          if (locked) ...[
            const SizedBox(height: 8),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                if (node.seq != null)
                  DesktopButton(
                    onPressed: () => onJumpToSeq(node.seq!),
                    child: Text(
                      node.status == InteractionFlowNodeStatus.waiting
                          ? '前往拍板 #${node.seq}'
                          : '定位到消息 #${node.seq}',
                    ),
                  )
                else ...[
                  if (node.dispatchSeq != null)
                    DesktopButton(
                      kind: DesktopButtonKind.ghost,
                      onPressed: () => onJumpToSeq(node.dispatchSeq!),
                      child: Text('定位派发 #${node.dispatchSeq}'),
                    ),
                  if (node.dispatchSeq != null &&
                      node.botId != null &&
                      node.status == InteractionFlowNodeStatus.running)
                    const SizedBox(width: 6),
                  if (node.botId != null &&
                      node.status == InteractionFlowNodeStatus.running)
                    DesktopButton(
                      onPressed: () => onOpenLiveBot(node.botId!),
                      child: const Text('查看实时进度'),
                    ),
                ],
              ],
            ),
          ],
        ],
        ),
      ),
    );
  }
}

class _PanNavButton extends StatelessWidget {
  const _PanNavButton({required this.glyph, required this.onTap});

  final DesktopGlyph glyph;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return DesktopSurface(
      elevation: DesktopElevation.l4,
      radius: 14,
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        customBorder: const CircleBorder(),
        child: SizedBox(
          width: 28,
          height: 28,
          child: Center(
            child: DesktopIcon(glyph, size: 18, color: tokens.textPrimary),
          ),
        ),
      ),
    );
  }
}

class _DotGridPainter extends CustomPainter {
  const _DotGridPainter({required this.dotColor, required this.bgColor});

  final Color dotColor;
  final Color bgColor;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawRect(Offset.zero & size, Paint()..color = bgColor);
    final paint = Paint()..color = dotColor;
    for (var x = 10.0; x < size.width; x += 20.0) {
      for (var y = 10.0; y < size.height; y += 20.0) {
        canvas.drawCircle(Offset(x, y), 1.0, paint);
      }
    }
  }

  @override
  bool shouldRepaint(covariant _DotGridPainter oldDelegate) =>
      oldDelegate.dotColor != dotColor || oldDelegate.bgColor != bgColor;
}

class _FlowEdgesPainter extends CustomPainter {
  const _FlowEdgesPainter({
    required this.edges,
    required this.positions,
    required this.tokens,
    required this.relatedEdgeIds,
    required this.beamProgress,
  });

  final List<InteractionFlowEdge> edges;
  final Map<String, InteractionFlowPosition> positions;
  final RcodexDesktopTokens tokens;
  final Set<String>? relatedEdgeIds;
  final double? beamProgress;

  @override
  void paint(Canvas canvas, Size size) {
    for (final edge in edges) {
      final src = positions[edge.from];
      final dst = positions[edge.to];
      if (src == null || dst == null) continue;

      final x1 = src.x + FlowLayoutMetrics.nodeW;
      final y1 = src.y + FlowLayoutMetrics.nodeH / 2;
      final x2 = dst.x;
      final y2 = dst.y + FlowLayoutMetrics.nodeH / 2;
      final dx = math.max(28.0, (x2 - x1) * 0.52);

      final path = Path()
        ..moveTo(x1, y1)
        ..cubicTo(x1 + dx, y1, x2 - dx, y2, x2, y2);

      final isRelated =
          relatedEdgeIds == null || relatedEdgeIds!.contains(edge.id);
      final baseColor = switch (edge.state) {
        InteractionFlowNodeStatus.completed =>
          tokens.semantic(DesktopTone.success).base.withValues(alpha: 0.65),
        InteractionFlowNodeStatus.running =>
          tokens.semantic(DesktopTone.info).base.withValues(alpha: 0.72),
        InteractionFlowNodeStatus.waiting =>
          tokens.semantic(DesktopTone.warning).base.withValues(alpha: 0.65),
        InteractionFlowNodeStatus.queued =>
          tokens.textMuted.withValues(alpha: 0.45),
        InteractionFlowNodeStatus.skipped => tokens.border,
      };
      final color = relatedEdgeIds != null
          ? (isRelated ? tokens.primary : baseColor.withValues(alpha: 0.24))
          : baseColor;
      final strokeWidth =
          (relatedEdgeIds != null && isRelated) ? 2.1 : 1.65;

      final paint = Paint()
        ..color = color
        ..style = PaintingStyle.stroke
        ..strokeWidth = strokeWidth;

      if (edge.isOrphan) {
        _drawDashedPath(canvas, path, paint);
      } else {
        canvas.drawPath(path, paint);
      }

      if (edge.state == InteractionFlowNodeStatus.running &&
          beamProgress != null &&
          isRelated) {
        final metric = path.computeMetrics().firstOrNull;
        if (metric != null) {
          final len = metric.length;
          final s = (len * beamProgress! - len * 0.18).clamp(0.0, len);
          final e = (len * beamProgress!).clamp(0.0, len);
          if (e > s) {
            canvas.drawPath(
              metric.extractPath(s, e),
              Paint()
                ..color = tokens.semantic(DesktopTone.info).base
                ..style = PaintingStyle.stroke
                ..strokeWidth = 2.3
                ..strokeCap = StrokeCap.round,
            );
          }
        }
      }

      canvas.drawCircle(
        Offset(x2, y2),
        3.0,
        Paint()..color = color,
      );
    }
  }

  void _drawDashedPath(Canvas canvas, Path path, Paint paint) {
    for (final metric in path.computeMetrics()) {
      var dist = 0.0;
      while (dist < metric.length) {
        final next = math.min(dist + 4.0, metric.length);
        canvas.drawPath(metric.extractPath(dist, next), paint);
        dist += 7.5;
      }
    }
  }

  @override
  bool shouldRepaint(covariant _FlowEdgesPainter oldDelegate) =>
      oldDelegate.tokens != tokens ||
      oldDelegate.edges != edges ||
      oldDelegate.positions != positions ||
      oldDelegate.relatedEdgeIds != relatedEdgeIds ||
      oldDelegate.beamProgress != beamProgress;
}
