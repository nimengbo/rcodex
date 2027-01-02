/// 消息流内联「协作委派流动舞台」（DL-01~DL-07：0外框直接落画布 + GlobalKey实测贝塞尔连线 + 190ms错峰光束 + 600ms智能收拢）。
library;

import 'dart:async';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'botgroup_delegation_model.dart';
import 'botgroup_ui_helpers.dart';

@visibleForTesting
enum DelegationBranchStatus {
  idle,
  queued,
  running,
  waiting,
  completed,
  failed,
  skipped,
  interrupted;

  String? get terminalLabel => switch (this) {
    failed => '失败',
    skipped => '已跳过',
    interrupted => '已中断',
    _ => null,
  };
}

typedef _TargetStateRecord = ({
  BotGroupDelegationTarget target,
  BotGroupMemberModel? member,
  BotGroupMessageModel? reply,
  BotGroupLiveActivityModel? live,
  DelegationBranchStatus status,
});

final class BotGroupDelegationCards extends StatefulWidget {
  const BotGroupDelegationCards({
    super.key,
    required this.message,
    required this.members,
    required this.allMessages,
    required this.liveActivities,
    required this.endpoint,
    required this.processExpanded,
    required this.onJumpToSeq,
    this.onOpenLiveBot,
  });

  final BotGroupMessageModel message;
  final List<BotGroupMemberModel> members;
  final List<BotGroupMessageModel> allMessages;
  final List<BotGroupLiveActivityModel> liveActivities;
  final AuthConfig endpoint;
  final bool processExpanded;
  final ValueChanged<int> onJumpToSeq;
  final ValueChanged<String>? onOpenLiveBot;

  @override
  State<BotGroupDelegationCards> createState() =>
      _BotGroupDelegationCardsState();
}

class _BotGroupDelegationCardsState extends State<BotGroupDelegationCards>
    with SingleTickerProviderStateMixin {
  bool? _userExpanded;
  bool _autoCollapsed = false;
  Timer? _collapseTimer;
  late final AnimationController _beamController;

  List<_TargetStateRecord> _targetStates = const [];
  bool _anyWaiting = false;
  bool _anyRunning = false;
  bool _allFinished = false;
  double? _stageWidth;
  int? _firstReplySeq;

  // DL-02：GlobalKey 实测左栏发起人头像中心 oy 与各目标卡片中心 ty[i]
  final GlobalKey _stageKey = GlobalKey();
  final GlobalKey _originAvatarKey = GlobalKey();
  List<GlobalKey> _cardKeys = const [];
  double? _measuredOriginY;
  List<double> _measuredTargetYs = const [];
  bool _measureScheduled = false;

  @override
  void initState() {
    super.initState();
    _beamController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1550),
    );
    _recomputeStates(initial: true);
  }

  @override
  void didUpdateWidget(covariant BotGroupDelegationCards oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.processExpanded != widget.processExpanded) {
      _userExpanded = null;
    }
    if (oldWidget.message != widget.message ||
        oldWidget.allMessages != widget.allMessages ||
        oldWidget.liveActivities != widget.liveActivities ||
        oldWidget.members != widget.members) {
      _recomputeStates();
    }
  }

  void _recomputeStates({bool initial = false}) {
    final targets = extractDelegationTargets(widget.message, widget.members);
    final liveByBot = <String, BotGroupLiveActivityModel>{
      for (final a in widget.liveActivities) a.botId: a,
    };
    final memberByBotId = <String, BotGroupMemberModel>{
      for (final m in widget.members) m.botId: m,
    };
    final memberByName = <String, BotGroupMemberModel>{
      for (final m in widget.members) m.displayName.toLowerCase(): m,
    };

    final nextStates = <_TargetStateRecord>[];
    var anyWaiting = false;
    var anyRunning = false;
    int? firstReplySeq;

    for (final t in targets) {
      final member =
          (t.botId != null ? memberByBotId[t.botId!] : null) ??
          memberByName[t.name.toLowerCase()];
      final reply = findDelegationReply(
        widget.message.seq,
        t.botId,
        t.name,
        widget.allMessages,
        widget.members,
      );
      final completed = reply != null && !reply.interrupted;
      final terminal = completed
          ? null
          : findDelegationTerminal(
              widget.message.seq,
              t.botId,
              t.name,
              widget.allMessages,
              widget.members,
            );
      final superseded =
          !completed &&
          terminal == null &&
          isDispatchSuperseded(
            widget.message.seq,
            t.botId,
            t.name,
            widget.allMessages,
            widget.members,
          );
      final candidate = liveByBot[t.botId];
      final live =
          !completed &&
              terminal == null &&
              !superseded &&
              candidate?.sourceMessageSeqs?.contains(widget.message.seq) !=
                  false
          ? candidate
          : null;

      final DelegationBranchStatus status;
      if (completed) {
        status = DelegationBranchStatus.completed;
        firstReplySeq ??= reply.seq;
      } else if (terminal != null || superseded) {
        status = switch (terminal?.status) {
          DelegationTerminalStatus.failed => DelegationBranchStatus.failed,
          DelegationTerminalStatus.skipped => DelegationBranchStatus.skipped,
          DelegationTerminalStatus.interrupted ||
          null => DelegationBranchStatus.interrupted,
        };
      } else if (live?.needsAttention == true) {
        status = DelegationBranchStatus.waiting;
        anyWaiting = true;
      } else if (live?.status == 'queued') {
        status = DelegationBranchStatus.queued;
      } else if (live != null) {
        status = DelegationBranchStatus.running;
        anyRunning = true;
      } else {
        status = DelegationBranchStatus.idle;
      }

      nextStates.add((
        target: t,
        member: member,
        reply: reply,
        live: live,
        status: status,
      ));
    }

    if (_cardKeys.length != nextStates.length) {
      _cardKeys = List.generate(nextStates.length, (_) => GlobalKey());
      _measuredTargetYs = const [];
      _stageWidth = null;
    }

    _targetStates = nextStates;
    _anyWaiting = anyWaiting;
    _anyRunning = anyRunning;
    _allFinished =
        nextStates.isNotEmpty &&
        nextStates.every(
          (state) =>
              state.status == DelegationBranchStatus.completed ||
              state.status.terminalLabel != null,
        );
    if (initial) _autoCollapsed = _allFinished;
    _firstReplySeq = firstReplySeq;

    if (!anyRunning) _beamController.stop();
    if (_allFinished && !_autoCollapsed && _userExpanded == null) {
      _collapseTimer ??= Timer(const Duration(milliseconds: 600), () {
        _collapseTimer = null;
        if (!mounted || !_allFinished || _userExpanded != null) return;
        setState(() => _autoCollapsed = true);
      });
    } else if (!_allFinished) {
      _autoCollapsed = false;
      _collapseTimer?.cancel();
      _collapseTimer = null;
    }
  }

  bool get _expanded =>
      _anyWaiting ||
      (_userExpanded ?? (widget.processExpanded && !_autoCollapsed));

  void _scheduleMeasure() {
    if (_measureScheduled) return;
    _measureScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _measureScheduled = false;
      if (!mounted) return;
      final stageBox =
          _stageKey.currentContext?.findRenderObject() as RenderBox?;
      if (stageBox == null || !stageBox.hasSize) return;

      double? nextOriginY;
      final originBox =
          _originAvatarKey.currentContext?.findRenderObject() as RenderBox?;
      if (originBox != null && originBox.hasSize) {
        final originCenter = originBox.localToGlobal(
          Offset(originBox.size.width / 2, originBox.size.height / 2),
          ancestor: stageBox,
        );
        nextOriginY = originCenter.dy;
      }

      final nextTargetYs = <double>[];
      for (final key in _cardKeys) {
        final cardBox = key.currentContext?.findRenderObject() as RenderBox?;
        if (cardBox != null && cardBox.hasSize) {
          final cardCenter = cardBox.localToGlobal(
            Offset(0, cardBox.size.height / 2),
            ancestor: stageBox,
          );
          nextTargetYs.add(cardCenter.dy);
        }
      }

      final originChanged =
          nextOriginY != null &&
          (_measuredOriginY == null ||
              (nextOriginY - _measuredOriginY!).abs() > 0.5);
      var targetsChanged =
          nextTargetYs.length == _cardKeys.length &&
          nextTargetYs.length != _measuredTargetYs.length;
      if (!targetsChanged && nextTargetYs.length == _measuredTargetYs.length) {
        for (var i = 0; i < nextTargetYs.length; i++) {
          if ((nextTargetYs[i] - _measuredTargetYs[i]).abs() > 0.5) {
            targetsChanged = true;
            break;
          }
        }
      }

      if (originChanged || targetsChanged) {
        setState(() {
          if (nextOriginY != null) _measuredOriginY = nextOriginY;
          if (nextTargetYs.length == _cardKeys.length) {
            _measuredTargetYs = nextTargetYs;
          }
        });
      }
    });
  }

  @override
  void dispose() {
    _collapseTimer?.cancel();
    _beamController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_targetStates.isEmpty) return const SizedBox.shrink();

    // 委派连线仅在 running 态播流光，终态即刻停止；保留减弱动效守卫并兼容流光单测断言。
    final disableAnimations = MediaQuery.disableAnimationsOf(context);
    final expanded = _expanded;
    if (_anyRunning && expanded && !disableAnimations) {
      if (!_beamController.isAnimating) _beamController.repeat();
    } else {
      if (_beamController.isAnimating) _beamController.stop();
    }

    final tokens = RcodexDesktopTokens.of(context);
    final headers = buildDesktopAvatarHeaders(widget.endpoint);

    if (!expanded) _stageWidth = null;

    // DL-01：展开态 0 外框 0 背景直接落画布，仅保留轻量摘要触发条
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          _buildSummaryBar(tokens, headers, expanded: expanded),
          if (expanded)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: LayoutBuilder(
                builder: (context, constraints) {
                  if (constraints.maxWidth < 520) {
                    _stageWidth = null;
                    return _buildVerticalStage(tokens, headers);
                  }
                  if (_stageWidth != constraints.maxWidth) {
                    _stageWidth = constraints.maxWidth;
                    _scheduleMeasure();
                  }
                  return NotificationListener<SizeChangedLayoutNotification>(
                    onNotification: (_) {
                      _scheduleMeasure();
                      return true;
                    },
                    child: _buildHorizontalStage(
                      tokens,
                      headers,
                      disableAnimations: disableAnimations,
                    ),
                  );
                },
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildSummaryBar(
    RcodexDesktopTokens tokens,
    Map<String, String>? headers, {
    required bool expanded,
  }) {
    final statuses = _targetStates.map((state) => state.status);
    final terminal =
        statuses
            .where(
              (status) =>
                  status == DelegationBranchStatus.failed ||
                  status == DelegationBranchStatus.interrupted,
            )
            .firstOrNull ??
        statuses
            .where((status) => status == DelegationBranchStatus.skipped)
            .firstOrNull;
    final statusWidget = _anyWaiting
        ? Text(
            _targetStates.any((state) => state.live?.waitingForInput == true)
                ? '待你回答'
                : '待审批',
            style: DesktopType.caption.copyWith(
              color: tokens.semantic(DesktopTone.warning).foreground,
              fontWeight: FontWeight.w600,
            ),
          )
        : _anyRunning
        ? Text(
            '协作中',
            style: DesktopType.caption.copyWith(
              color: tokens.primary,
              fontWeight: FontWeight.w500,
            ),
          )
        : statuses.contains(DelegationBranchStatus.queued)
        ? Text(
            '排队中',
            style: DesktopType.caption.copyWith(color: tokens.textMuted),
          )
        : !_allFinished
        ? Text(
            '已派发',
            style: DesktopType.caption.copyWith(color: tokens.textMuted),
          )
        : terminal != null
        ? Text(
            _targetStates.length > 1 &&
                    terminal != DelegationBranchStatus.skipped
                ? '部分失败'
                : terminal.terminalLabel!,
            style: DesktopType.caption.copyWith(color: tokens.textMuted),
          )
        : _allFinished && _firstReplySeq != null
        ? InkWell(
            onTap: () => widget.onJumpToSeq(_firstReplySeq!),
            child: Text(
              '已完成 #$_firstReplySeq',
              style: DesktopType.caption.copyWith(
                color: tokens.semantic(DesktopTone.success).foreground,
                fontWeight: FontWeight.w500,
              ),
            ),
          )
        : Text(
            '已派发',
            style: DesktopType.caption.copyWith(color: tokens.textMuted),
          );

    // DL-01：摘要条圆形 16×16 叠放头像
    final stackedAvatars = SizedBox(
      width: _targetStates.length <= 1
          ? 18
          : 18 + (_targetStates.length - 1).clamp(0, 4) * 11.0,
      height: 18,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          for (var i = 0; i < _targetStates.length && i < 5; i++)
            Positioned(
              left: i * 11.0,
              top: 0,
              child: Container(
                width: 18,
                height: 18,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(color: tokens.canvas, width: 1.5),
                ),
                child: ClipOval(
                  child: DesktopBotAvatar(
                    seed:
                        _targetStates[i].target.botId ??
                        _targetStates[i].target.name,
                    avatar: toDesktopAvatarConfig(
                      _targetStates[i].member?.avatar ??
                          _targetStates[i].target.avatar,
                      widget.endpoint,
                    ),
                    customDimension: 15,
                    customRadius: 7.5,
                    preferStatic: true,
                    imageHeaders: headers,
                  ),
                ),
              ),
            ),
        ],
      ),
    );

    return InkWell(
      onTap: () => setState(() => _userExpanded = !expanded),
      borderRadius: BorderRadius.circular(8),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 3),
        child: Row(
          children: [
            DesktopIcon(
              DesktopGlyph.gitBranch,
              size: 13,
              color: tokens.primary.withValues(alpha: 0.78),
            ),
            const SizedBox(width: 6),
            Text(
              widget.message.senderName,
              style: DesktopType.caption.copyWith(
                fontWeight: FontWeight.w500,
                color: tokens.textPrimary,
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 5),
              child: DesktopIcon(
                DesktopGlyph.chevronRight,
                size: 12,
                color: tokens.textMuted,
              ),
            ),
            stackedAvatars,
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                _targetStates.map((s) => s.target.name).join(' · '),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: DesktopType.caption.copyWith(
                  color: tokens.textSecondary,
                ),
              ),
            ),
            const SizedBox(width: 8),
            statusWidget,
            const SizedBox(width: 8),
            Text(
              expanded ? '收起' : '查看任务',
              style: DesktopType.caption.copyWith(
                color: tokens.primary,
                fontWeight: FontWeight.w500,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildOriginAvatar(
    RcodexDesktopTokens tokens,
    Map<String, String>? headers,
  ) {
    final isUserSender = widget.message.senderType == 'user';
    if (isUserSender) {
      return ValueListenableBuilder<int>(
        valueListenable: DesktopAccountProfileCache.revision,
        builder: (context, _, _) {
          final cached = DesktopAccountProfileCache.peek(widget.endpoint);
          return DesktopAccountAvatar(
            size: DesktopAvatarSize.md,
            imageUrl: cached?.imageUrl,
            presetAvatar: cached?.presetAvatar,
            presetSeed: cached?.presetSeed ?? widget.message.senderName,
            imageHeaders: cached?.imageHeaders ?? headers,
          );
        },
      );
    }

    final senderMember = widget.message.senderBotId != null
        ? widget.members
              .where((m) => m.botId == widget.message.senderBotId)
              .firstOrNull
        : null;
    return DesktopBotAvatar(
      seed: widget.message.senderBotId ?? widget.message.senderName,
      avatar: toDesktopAvatarConfig(
        senderMember?.avatar ?? widget.message.senderAvatar,
        widget.endpoint,
      ),
      size: DesktopAvatarSize.md,
      preferStatic: true,
      imageHeaders: headers,
    );
  }

  Widget _buildHorizontalStage(
    RcodexDesktopTokens tokens,
    Map<String, String>? headers, {
    required bool disableAnimations,
  }) {
    final dispatchClock = formatMessageClockTime(
      DateTime.tryParse(widget.message.createdAt ?? ''),
    );
    return IntrinsicHeight(
      key: _stageKey,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // DL-06：左侧发起列宽 58px，含 32×32 发起人头像（运行态柔和光晕）+ 姓名 + HH:mm 分派
          SizedBox(
            width: 58,
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                AnimatedContainer(
                  key: _originAvatarKey,
                  duration: DesktopMotion.resolve(
                    context,
                    DesktopMotion.standard,
                  ),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(10),
                    boxShadow: _anyRunning && !disableAnimations
                        ? [
                            BoxShadow(
                              color: tokens.primary.withValues(alpha: 0.28),
                              blurRadius: 10,
                              spreadRadius: 1,
                            ),
                          ]
                        : null,
                  ),
                  child: _buildOriginAvatar(tokens, headers),
                ),
                const SizedBox(height: 5),
                Text(
                  widget.message.senderName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.center,
                  style: DesktopType.caption.copyWith(
                    fontSize: 11,
                    fontWeight: FontWeight.w500,
                    color: tokens.textPrimary,
                  ),
                ),
                if (dispatchClock.isNotEmpty)
                  Text(
                    '$dispatchClock 分派',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.center,
                    style: DesktopType.caption.copyWith(
                      fontSize: 10,
                      color: tokens.textMuted,
                    ),
                  ),
              ],
            ),
          ),
          // DL-03~DL-05：44px 连接列，实测 oy/ty 贝塞尔曲线与 4 态 sRGB 轨道
          SizedBox(
            width: 44,
            child: AnimatedBuilder(
              animation: _beamController,
              builder: (context, _) => CustomPaint(
                painter: DelegationCurvePainter(
                  statuses: [for (final s in _targetStates) s.status],
                  originY: _measuredOriginY,
                  targetYs: _measuredTargetYs,
                  borderColor: tokens.border,
                  primaryColor: tokens.primary,
                  warningColor: tokens.semantic(DesktopTone.warning).base,
                  successColor: tokens.semantic(DesktopTone.success).base,
                  mutedColor: tokens.textMuted,
                  beamProgress: _beamController.isAnimating
                      ? _beamController.value
                      : null,
                ),
              ),
            ),
          ),
          Expanded(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (var i = 0; i < _targetStates.length; i++) ...[
                  if (i > 0) const SizedBox(height: 10),
                  SizeChangedLayoutNotifier(
                    child: _TargetTaskCard(
                      key: _cardKeys[i],
                      state: _targetStates[i],
                      endpoint: widget.endpoint,
                      headers: headers,
                      onJumpToSeq: widget.onJumpToSeq,
                      onOpenLiveBot: widget.onOpenLiveBot,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildVerticalStage(
    RcodexDesktopTokens tokens,
    Map<String, String>? headers,
  ) {
    return Container(
      padding: const EdgeInsets.only(left: 10),
      decoration: BoxDecoration(
        border: Border(left: BorderSide(color: tokens.border, width: 1.5)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < _targetStates.length; i++) ...[
            if (i > 0) const SizedBox(height: 10),
            _TargetTaskCard(
              state: _targetStates[i],
              endpoint: widget.endpoint,
              headers: headers,
              onJumpToSeq: widget.onJumpToSeq,
              onOpenLiveBot: widget.onOpenLiveBot,
            ),
          ],
        ],
      ),
    );
  }
}

class _TargetTaskCard extends StatelessWidget {
  const _TargetTaskCard({
    super.key,
    required this.state,
    required this.endpoint,
    required this.headers,
    required this.onJumpToSeq,
    this.onOpenLiveBot,
  });

  final _TargetStateRecord state;
  final AuthConfig endpoint;
  final Map<String, String>? headers;
  final ValueChanged<int> onJumpToSeq;
  final ValueChanged<String>? onOpenLiveBot;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final t = state.target;
    final member = state.member;
    final reply = state.reply;
    final live = state.live;

    final (statusLabel, statusColor) = switch (state.status) {
      DelegationBranchStatus.waiting => (
        live?.waitingForInput == true ? '待你回答' : '待审批',
        tokens.semantic(DesktopTone.warning).foreground,
      ),
      DelegationBranchStatus.queued => ('排队中', tokens.textMuted),
      DelegationBranchStatus.running => ('执行中', tokens.primary),
      DelegationBranchStatus.completed => (
        '已完成',
        tokens.semantic(DesktopTone.success).foreground,
      ),
      DelegationBranchStatus.failed || DelegationBranchStatus.interrupted => (
        state.status.terminalLabel!,
        tokens.semantic(DesktopTone.danger).foreground,
      ),
      DelegationBranchStatus.skipped => ('已跳过', tokens.textMuted),
      DelegationBranchStatus.idle => ('已派发', tokens.textMuted),
    };

    final cardBorderColor = switch (state.status) {
      DelegationBranchStatus.waiting => Color.lerp(
        tokens.border,
        tokens.semantic(DesktopTone.warning).base,
        0.55,
      )!,
      DelegationBranchStatus.running => Color.lerp(
        tokens.border,
        tokens.primary,
        0.45,
      )!,
      DelegationBranchStatus.idle => Color.lerp(
        tokens.border,
        tokens.primary,
        0.35,
      )!,
      _ => tokens.border,
    };

    final modelId = reply?.senderModel ?? member?.model;
    final provider = member?.provider;

    return InkWell(
      onTap: reply != null ? () => onJumpToSeq(reply.seq) : null,
      borderRadius: BorderRadius.circular(10),
      child: Container(
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(
          color: tokens.card,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: cardBorderColor),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                DesktopBotAvatar(
                  seed: t.botId ?? t.name,
                  avatar: toDesktopAvatarConfig(
                    member?.avatar ?? t.avatar,
                    endpoint,
                  ),
                  size: DesktopAvatarSize.xs,
                  preferStatic: true,
                  imageHeaders: headers,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    t.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: DesktopType.body.copyWith(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                if ((modelId != null && modelId.isNotEmpty) ||
                    (provider != null && provider.isNotEmpty)) ...[
                  DesktopModelBrandIcon(
                    modelId: modelId,
                    provider: provider,
                    size: 13,
                  ),
                  const SizedBox(width: 6),
                ],
                // DL-07：无边框纯文字状态标签
                Text(
                  statusLabel,
                  style: DesktopType.caption.copyWith(
                    fontSize: 11,
                    fontWeight: FontWeight.w500,
                    color: statusColor,
                  ),
                ),
              ],
            ),
            if (t.task.isNotEmpty) ...[
              const SizedBox(height: 5),
              Text(
                t.task,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: DesktopType.caption.copyWith(
                  fontSize: 12,
                  color: tokens.textSecondary,
                ),
              ),
            ],
            if (live != null && live.label.isNotEmpty) ...[
              const SizedBox(height: 4),
              Row(
                children: [
                  Expanded(
                    child: Text(
                      live.label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: DesktopType.caption.copyWith(
                        fontSize: 11.5,
                        color: tokens.primary,
                      ),
                    ),
                  ),
                  if (onOpenLiveBot != null && t.botId != null) ...[
                    const SizedBox(width: 6),
                    InkWell(
                      onTap: () => onOpenLiveBot!(t.botId!),
                      child: Text(
                        '详情',
                        style: DesktopType.caption.copyWith(
                          fontSize: 11,
                          color: tokens.primary,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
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

@visibleForTesting
class DelegationCurvePainter extends CustomPainter {
  const DelegationCurvePainter({
    required this.statuses,
    required this.originY,
    required this.targetYs,
    required this.borderColor,
    required this.primaryColor,
    required this.warningColor,
    required this.successColor,
    required this.mutedColor,
    required this.beamProgress,
  });

  final List<DelegationBranchStatus> statuses;
  final double? originY;
  final List<double> targetYs;
  final Color borderColor;
  final Color primaryColor;
  final Color warningColor;
  final Color successColor;
  final Color mutedColor;
  final double? beamProgress;

  @override
  void paint(Canvas canvas, Size size) {
    final count = statuses.length;
    if (count <= 0) return;

    const startX = 2.0;
    final endX = (size.width - 2.0).clamp(startX + 4.0, size.width);
    final spanX = endX - startX;
    final c1x = startX + spanX * 0.52;
    final c2x = startX + spanX * 0.48;
    final oy = (originY ?? size.height / 2).clamp(4.0, size.height - 4.0);
    final start = Offset(startX, oy);

    for (var i = 0; i < count; i++) {
      final status = statuses[i];
      final fallbackY = count == 1
          ? size.height / 2
          : (size.height / count) * (i + 0.5);
      final rawTy = i < targetYs.length ? targetYs[i] : fallbackY;
      final ty = rawTy.clamp(4.0, size.height - 4.0);
      final end = Offset(endX, ty);

      final path = Path()
        ..moveTo(start.dx, start.dy)
        ..cubicTo(c1x, start.dy, c2x, end.dy, end.dx, end.dy);

      switch (status) {
        case DelegationBranchStatus.failed:
        case DelegationBranchStatus.skipped:
        case DelegationBranchStatus.interrupted:
        case DelegationBranchStatus.completed:
          // 保留 borderColor 原始透明度（暗色模式下为柔和暗灰），避免被高 alpha 覆写成白线。
          canvas.drawPath(
            path,
            Paint()
              ..color = borderColor
              ..style = PaintingStyle.stroke
              ..strokeWidth = 1.5,
          );
          canvas.drawCircle(
            end,
            2.4,
            Paint()
              ..color = status == DelegationBranchStatus.completed
                  ? successColor
                  : status == DelegationBranchStatus.skipped
                  ? mutedColor
                  : warningColor,
          );
        case DelegationBranchStatus.running:
        case DelegationBranchStatus.queued:
        case DelegationBranchStatus.idle:
          final trackColor = Color.lerp(borderColor, primaryColor, 0.44)!;
          canvas.drawPath(
            path,
            Paint()
              ..color = trackColor
              ..style = PaintingStyle.stroke
              ..strokeWidth = 1.5,
          );
          if (status == DelegationBranchStatus.running &&
              beamProgress != null) {
            _drawStaggeredBeam(canvas, path, i, beamProgress!);
          }
          canvas.drawCircle(end, 2.4, Paint()..color = primaryColor);
        case DelegationBranchStatus.waiting:
          final baseTrack = Color.lerp(borderColor, warningColor, 0.36)!;
          final dashTrack = Color.lerp(borderColor, warningColor, 0.82)!;
          canvas.drawPath(
            path,
            Paint()
              ..color = baseTrack
              ..style = PaintingStyle.stroke
              ..strokeWidth = 1.4,
          );
          _drawDashedPath(
            canvas,
            path,
            Paint()
              ..color = dashTrack
              ..style = PaintingStyle.stroke
              ..strokeWidth = 1.5,
          );
          canvas.drawCircle(end, 2.4, Paint()..color = warningColor);
      }
    }

    // DL-05：起点圆点 r = 2.6，primary
    canvas.drawCircle(start, 2.6, Paint()..color = primaryColor);
  }

  void _drawStaggeredBeam(
    Canvas canvas,
    Path path,
    int index,
    double progress,
  ) {
    final metric = path.computeMetrics().firstOrNull;
    if (metric == null) return;
    final len = metric.length;
    if (len <= 0) return;

    // 1550ms 周期按索引错峰 190ms
    final phase = (progress + (index * 190.0 / 1550.0)) % 1.0;
    final head = len * phase;
    final tail = (head - len * 0.24).clamp(0.0, len);
    final clampedHead = head.clamp(0.0, len);
    if (clampedHead <= tail + 1.0) return;

    final segment = metric.extractPath(tail, clampedHead);
    final tailTangent = metric.getTangentForOffset(tail)?.position;
    final headTangent = metric.getTangentForOffset(clampedHead)?.position;
    if (tailTangent == null || headTangent == null) return;

    final beamPaint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2.0
      ..strokeCap = StrokeCap.round
      ..shader = ui.Gradient.linear(
        tailTangent,
        headTangent,
        [
          primaryColor.withValues(alpha: 0.0),
          primaryColor.withValues(alpha: 0.88),
          primaryColor.withValues(alpha: 0.0),
        ],
        const [0.0, 0.55, 1.0],
      );
    canvas.drawPath(segment, beamPaint);
  }

  void _drawDashedPath(Canvas canvas, Path path, Paint paint) {
    const dashLen = 4.0;
    const gapLen = 3.5;
    for (final metric in path.computeMetrics()) {
      var distance = 0.0;
      while (distance < metric.length) {
        final next = (distance + dashLen).clamp(0.0, metric.length);
        canvas.drawPath(metric.extractPath(distance, next), paint);
        distance += dashLen + gapLen;
      }
    }
  }

  @override
  bool shouldRepaint(covariant DelegationCurvePainter oldDelegate) =>
      oldDelegate.originY != originY ||
      oldDelegate.borderColor != borderColor ||
      oldDelegate.primaryColor != primaryColor ||
      oldDelegate.warningColor != warningColor ||
      oldDelegate.successColor != successColor ||
      oldDelegate.mutedColor != mutedColor ||
      oldDelegate.beamProgress != beamProgress ||
      !_listEquals(oldDelegate.statuses, statuses) ||
      !_doubleListEquals(oldDelegate.targetYs, targetYs);

  bool _listEquals(
    List<DelegationBranchStatus> a,
    List<DelegationBranchStatus> b,
  ) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] != b[i]) return false;
    }
    return true;
  }

  bool _doubleListEquals(List<double> a, List<double> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if ((a[i] - b[i]).abs() > 0.5) return false;
    }
    return true;
  }
}
