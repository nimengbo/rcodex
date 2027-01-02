/// 底部「灵动协作胶囊」、发送过渡胶囊与群内敏感操作审批条（BG-05）。
library;

import 'dart:async';
import 'dart:collection';

import 'package:flutter/material.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../desktop_plan_checklist.dart';
import 'botgroup_plan_tray.dart';
import 'botgroup_ui_helpers.dart';

const int _maxLiveStepClockEntries = 400;
final LinkedHashMap<String, DateTime> _liveStepClockCache =
    LinkedHashMap<String, DateTime>();

/// 归一化各端步骤状态（Session 用 done/error，BotGroup Live 用 completed/failed）。
DesktopTraceStepStatus _normalizeLiveStepStatus(String status) {
  final normalized = status.trim().toLowerCase();
  if (normalized == 'running' || normalized == 'in_progress') {
    return DesktopTraceStepStatus.running;
  }
  if (normalized == 'error' ||
      normalized == 'failed' ||
      normalized == 'declined' ||
      normalized == 'cancelled') {
    return DesktopTraceStepStatus.error;
  }
  return DesktopTraceStepStatus.done;
}

/// 为缺少单步时间戳的实时步骤缓存稳定的首次出现时间（LRU 上限 400 条）。
DateTime _resolveLiveStepTimestamp(
  String cacheKey,
  String? explicitAt,
  String? fallbackIso,
) {
  final direct = DateTime.tryParse(explicitAt?.trim() ?? '');
  if (direct != null) return direct.toLocal();

  final cached = _liveStepClockCache.remove(cacheKey);
  if (cached != null) {
    _liveStepClockCache[cacheKey] = cached;
    return cached;
  }

  final resolved =
      DateTime.tryParse(fallbackIso?.trim() ?? '')?.toLocal() ?? DateTime.now();
  if (_liveStepClockCache.length >= _maxLiveStepClockEntries) {
    _liveStepClockCache.remove(_liveStepClockCache.keys.first);
  }
  _liveStepClockCache[cacheKey] = resolved;
  return resolved;
}

final class DesktopBotGroupLiveWorkDock extends StatefulWidget {
  const DesktopBotGroupLiveWorkDock({
    super.key,
    required this.liveActivities,
    required this.endpoint,
    required this.expanded,
    required this.focusedBotId,
    required this.onToggleExpanded,
    required this.onSelectBot,
    required this.onInterruptBot,
    required this.onInterruptAll,
  });

  final List<BotGroupLiveActivityModel> liveActivities;
  final AuthConfig endpoint;
  final bool expanded;
  final String? focusedBotId;
  final VoidCallback onToggleExpanded;
  final ValueChanged<String> onSelectBot;
  final ValueChanged<String> onInterruptBot;
  final VoidCallback onInterruptAll;

  @override
  State<DesktopBotGroupLiveWorkDock> createState() =>
      _DesktopBotGroupLiveWorkDockState();
}

class _DesktopBotGroupLiveWorkDockState
    extends State<DesktopBotGroupLiveWorkDock> {
  Timer? _tickTimer;
  DateTime _now = DateTime.now();
  String? _armedInterruptKey;
  Timer? _armResetTimer;

  @override
  void initState() {
    super.initState();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _syncTimer();
  }

  @override
  void didUpdateWidget(covariant DesktopBotGroupLiveWorkDock oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncTimer();
  }

  void _syncTimer() {
    if (widget.liveActivities.isNotEmpty &&
        DesktopMotion.shouldRunAmbientLoop(context)) {
      _tickTimer ??= Timer.periodic(const Duration(seconds: 1), (_) {
        if (mounted) setState(() => _now = DateTime.now());
      });
    } else {
      _tickTimer?.cancel();
      _tickTimer = null;
    }
  }

  @override
  void dispose() {
    _tickTimer?.cancel();
    _armResetTimer?.cancel();
    super.dispose();
  }

  void _handleInterrupt(String key, VoidCallback action) {
    if (_armedInterruptKey == key) {
      _armResetTimer?.cancel();
      setState(() => _armedInterruptKey = null);
      action();
      return;
    }
    _armResetTimer?.cancel();
    setState(() => _armedInterruptKey = key);
    _armResetTimer = Timer(const Duration(seconds: 3), () {
      if (mounted) setState(() => _armedInterruptKey = null);
    });
  }

  @override
  Widget build(BuildContext context) {
    if (widget.liveActivities.isEmpty) return const SizedBox.shrink();

    final tokens = RcodexDesktopTokens.of(context);
    final headers = buildGatewayImageHeaders(widget.endpoint);
    final activeList = widget.liveActivities;
    final waitingList = activeList
        .where((activity) => activity.needsAttention)
        .toList();
    final focus =
        activeList.where((a) => a.botId == widget.focusedBotId).firstOrNull ??
        waitingList.firstOrNull ??
        activeList.first;
    final waitingLabel =
        waitingList.every((activity) => activity.waitingForInput)
        ? '待你回答'
        : waitingList.any((activity) => activity.waitingForInput)
        ? '待你审批或回答'
        : '敏感操作待你审批';

    final startDt = DateTime.tryParse(focus.startedAt ?? '');
    final elapsedSec = startDt != null
        ? _now.difference(startDt).inSeconds.clamp(1, 86400)
        : 1;
    final updatedDt = DateTime.tryParse(
      focus.updatedAt ?? focus.startedAt ?? '',
    );
    final silentSec = updatedDt != null
        ? _now.difference(updatedDt).inSeconds
        : 0;
    final totalSteps = focus.steps.length;
    final namesSummary = activeList.length == 1
        ? activeList.first.botName
        : activeList.length == 2
        ? '${activeList[0].botName} · ${activeList[1].botName}'
        : '${activeList.first.botName} 等 ${activeList.length} 位';
    final latestStepTitle = focus.steps.isNotEmpty
        ? focus.steps.last.title.trim()
        : '';
    final leadStep = latestStepTitle.isNotEmpty
        ? latestStepTitle
        : (focus.preview?.trim().isNotEmpty ?? false)
        ? focus.preview!.trim()
        : focus.label.isNotEmpty
        ? focus.label
        : '正在协作处理…';

    final workDock = Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 760),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 4, 20, 6),
          child: DesktopSurface(
            elevation: DesktopElevation.l3,
            radius: DesktopRadius.xl,
            color: waitingList.isNotEmpty
                ? tokens.semantic(DesktopTone.warning).soft
                : tokens.surfaceL3,
            clipBehavior: Clip.antiAlias,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                InkWell(
                  onTap: widget.onToggleExpanded,
                  borderRadius: BorderRadius.circular(DesktopRadius.xl),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 8,
                    ),
                    child: Row(
                      children: [
                        if (waitingList.isEmpty) ...[
                          DesktopDotMatrixPulse(
                            size: 13,
                            color: tokens.brandDot,
                          ),
                          const SizedBox(width: 8),
                        ],
                        _StackedAvatars(
                        activities: activeList,
                        endpoint: widget.endpoint,
                        headers: headers,
                      ),
                      const SizedBox(width: 10),
                      if (waitingList.isNotEmpty) ...[
                        DesktopIcon(
                          DesktopGlyph.shieldAlert,
                          size: 14,
                          color: tokens
                              .semantic(DesktopTone.warning)
                              .foreground,
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            '$waitingLabel · ${waitingList.map((e) => e.botName).join(' · ')}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: DesktopType.caption.copyWith(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w500,
                              color: tokens
                                  .semantic(DesktopTone.warning)
                                  .foreground,
                            ),
                          ),
                        ),
                      ] else
                        Expanded(
                          child: Row(
                            children: [
                              Flexible(
                                child: Text(
                                  namesSummary,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: DesktopType.caption.copyWith(
                                    fontSize: 12.5,
                                    fontWeight: FontWeight.w600,
                                    color: tokens.textPrimary,
                                  ),
                                ),
                              ),
                              Padding(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 6,
                                ),
                                child: Text(
                                  '·',
                                  style: DesktopType.caption.copyWith(
                                    color: tokens.textMuted.withValues(
                                      alpha: 0.6,
                                    ),
                                  ),
                                ),
                              ),
                              Expanded(
                                child: Text(
                                  silentSec >= 60
                                      ? '等待模型响应（已静默 ${formatCompactSeconds(silentSec)}）'
                                      : leadStep,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: DesktopType.caption.copyWith(
                                    fontSize: 12.5,
                                    color: silentSec >= 60
                                        ? tokens
                                              .semantic(DesktopTone.warning)
                                              .foreground
                                        : tokens.textSecondary,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      if (waitingList.isEmpty && totalSteps > 0) ...[
                        const SizedBox(width: 8),
                        DesktopBadge('$totalSteps 步'),
                      ],
                      const SizedBox(width: 6),
                      Text(
                        formatCompactSeconds(elapsedSec),
                        style: DesktopType.code.copyWith(
                          fontSize: 11,
                          color: tokens.textMuted,
                          fontFeatures: DesktopType.figures,
                        ),
                      ),
                      if (widget.expanded) ...[
                        const SizedBox(width: 6),
                        DesktopButton(
                          kind: _armedInterruptKey == 'all'
                              ? DesktopButtonKind.danger
                              : DesktopButtonKind.ghost,
                          height: 24,
                          padding: const EdgeInsets.symmetric(horizontal: 8),
                          onPressed: () =>
                              _handleInterrupt('all', widget.onInterruptAll),
                          child: Text(
                            _armedInterruptKey == 'all'
                                ? '确认打断？'
                                : activeList.length > 1
                                ? '全部打断'
                                : '打断',
                            style: DesktopType.caption.copyWith(fontSize: 11),
                          ),
                        ),
                      ],
                      const SizedBox(width: 6),
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            widget.expanded ? '收起' : '详情',
                            style: DesktopType.caption.copyWith(
                              color: tokens.primary,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                          const SizedBox(width: 2),
                          DesktopIcon(
                            widget.expanded
                                ? DesktopGlyph.chevronUp
                                : DesktopGlyph.chevronDown,
                            size: 12,
                            color: tokens.primary,
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              if (widget.expanded)
                _buildExpandedBody(
                  tokens,
                  activeList,
                  focus,
                  headers,
                  silentSec: silentSec,
                ),
            ],
            ),
          ),
        ),
      ),
    );
    if (widget.expanded) return workDock;
    final planned = activeList
        .where((activity) => activity.plan?.isEmpty == false)
        .toList(growable: false);
    if (planned.isEmpty) return workDock;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        workDock,
        ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
            child: GroupPlanTray(
              activities: planned,
              waitingApproval: activeList.any(
                (item) => item.status == 'waiting_approval',
              ),
              endpoint: widget.endpoint,
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildExpandedBody(
    RcodexDesktopTokens tokens,
    List<BotGroupLiveActivityModel> activeList,
    BotGroupLiveActivityModel focus,
    Map<String, String>? headers, {
    required int silentSec,
  }) {
    final steps = focus.steps.length > 8
        ? focus.steps.sublist(focus.steps.length - 8)
        : focus.steps;
    final focusIsWaiting = focus.needsAttention;
    final focusPlan = focus.plan != null && focus.plan!.steps.isNotEmpty
        ? focus.plan!
        : null;

    return Container(
      padding: const EdgeInsets.fromLTRB(14, 6, 14, 12),
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: tokens.drawerHairline)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (activeList.length > 1) ...[
            const SizedBox(height: 4),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final act in activeList) ...[
                    DesktopButton(
                      selected: act.botId == focus.botId,
                      kind: DesktopButtonKind.ghost,
                      height: 26,
                      padding: const EdgeInsets.symmetric(horizontal: 8),
                      onPressed: () => widget.onSelectBot(act.botId),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          DesktopBotAvatar(
                            seed: act.botId,
                            avatar: toDesktopAvatarConfig(
                              act.botAvatar,
                              widget.endpoint,
                            ),
                            size: DesktopAvatarSize.xs,
                            preferStatic: true,
                            imageHeaders: headers,
                          ),
                          const SizedBox(width: 6),
                          Text(act.botName),
                          const SizedBox(width: 5),
                          if (act.needsAttention)
                            DesktopIcon(
                              DesktopGlyph.shieldAlert,
                              size: 12,
                              color: tokens.semantic(DesktopTone.warning).base,
                            )
                          else
                            Container(
                              width: 6,
                              height: 6,
                              decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                color: tokens.primary.withValues(alpha: 0.78),
                              ),
                            ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 6),
                  ],
                ],
              ),
            ),
          ],
          const SizedBox(height: 8),
          Row(
            children: [
              DesktopBotAvatar(
                seed: focus.botId,
                avatar: toDesktopAvatarConfig(focus.botAvatar, widget.endpoint),
                size: DesktopAvatarSize.xs,
                preferStatic: true,
                imageHeaders: headers,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Row(
                  children: [
                    Flexible(
                      child: Text(
                        focus.botName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: DesktopType.body.copyWith(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    if (focus.model?.isNotEmpty ?? false) ...[
                      const SizedBox(width: 6),
                      Flexible(
                        child: Text(
                          focus.model!,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: DesktopType.code.copyWith(
                            fontSize: 11,
                            color: tokens.textMuted,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 8),
              if (focusIsWaiting)
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    DesktopIcon(
                      DesktopGlyph.shieldAlert,
                      size: 12,
                      color: tokens.semantic(DesktopTone.warning).foreground,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      focus.waitingForInput ? '待你回答' : '待你审批',
                      style: DesktopType.caption.copyWith(
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        color: tokens.semantic(DesktopTone.warning).foreground,
                      ),
                    ),
                  ],
                )
              else if (silentSec >= 60)
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    DesktopSpinner(
                      size: 11,
                      color: tokens.semantic(DesktopTone.warning).foreground,
                    ),
                    const SizedBox(width: 4),
                    Text(
                      '等待响应 · ${formatCompactSeconds(silentSec)}',
                      style: DesktopType.caption.copyWith(
                        fontSize: 11,
                        fontWeight: FontWeight.w500,
                        color: tokens.semantic(DesktopTone.warning).foreground,
                      ),
                    ),
                  ],
                )
              else
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    DesktopSpinner(size: 11, color: tokens.primary),
                    const SizedBox(width: 4),
                    Text(
                      focus.status == 'queued' ? '排队中' : '工作中',
                      style: DesktopType.caption.copyWith(
                        fontSize: 11,
                        fontWeight: FontWeight.w500,
                        color: tokens.primary,
                      ),
                    ),
                  ],
                ),
              if (activeList.length > 1) ...[
                const SizedBox(width: 6),
                DesktopButton(
                  kind: _armedInterruptKey == 'bot:${focus.botId}'
                      ? DesktopButtonKind.danger
                      : DesktopButtonKind.ghost,
                  height: 22,
                  padding: const EdgeInsets.symmetric(horizontal: 6),
                  onPressed: () => _handleInterrupt(
                    'bot:${focus.botId}',
                    () => widget.onInterruptBot(focus.botId),
                  ),
                  child: Text(
                    _armedInterruptKey == 'bot:${focus.botId}'
                        ? '确认打断？'
                        : '打断此成员',
                    style: DesktopType.caption.copyWith(fontSize: 11),
                  ),
                ),
              ],
            ],
          ),
          if (focusPlan != null) ...[
            const SizedBox(height: 8),
            DesktopPlanChecklist(plan: focusPlan),
            Divider(height: 16, color: tokens.border.withValues(alpha: .45)),
            Text(
              '执行细节',
              style: DesktopType.caption.copyWith(
                fontSize: 11,
                fontWeight: FontWeight.w500,
                color: tokens.textMuted,
              ),
            ),
          ],
          const SizedBox(height: 8),
          ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 176),
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (steps.isNotEmpty)
                    for (var i = 0; i < steps.length; i++)
                      DesktopTraceLiveStepRow(
                        title: steps[i].title,
                        status: _normalizeLiveStepStatus(steps[i].status),
                        timestamp: _resolveLiveStepTimestamp(
                          'bg:${focus.botId}:${focus.sessionId ?? focus.startedAt ?? 'live'}:${steps[i].id.isNotEmpty ? steps[i].id : steps[i].title}:$i',
                          steps[i].at,
                          focus.updatedAt,
                        ),
                      )
                  else
                    Text(
                      focus.label.isNotEmpty ? focus.label : '正在处理任务…',
                      style: DesktopType.caption.copyWith(
                        color: tokens.primary.withValues(alpha: 0.88),
                      ),
                    ),
                  if (focus.reasoning?.trim().isNotEmpty ?? false) ...[
                    const SizedBox(height: 6),
                    Container(
                      padding: const EdgeInsets.only(top: 6),
                      decoration: BoxDecoration(
                        border: Border(
                          top: BorderSide(
                            color: tokens.border.withValues(alpha: 0.45),
                          ),
                        ),
                      ),
                      child: Text(
                        focus.reasoning!.trim(),
                        maxLines: 4,
                        overflow: TextOverflow.ellipsis,
                        style: DesktopType.caption.copyWith(
                          color: tokens.textMuted,
                          height: 1.5,
                        ),
                      ),
                    ),
                  ],
                  if (focus.preview?.trim().isNotEmpty ?? false) ...[
                    const SizedBox(height: 6),
                    Container(
                      padding: const EdgeInsets.only(top: 6),
                      decoration: BoxDecoration(
                        border: Border(
                          top: BorderSide(
                            color: tokens.border.withValues(alpha: 0.45),
                          ),
                        ),
                      ),
                      child: Text(
                        focus.preview!.trim(),
                        maxLines: 4,
                        overflow: TextOverflow.ellipsis,
                        style: DesktopType.body.copyWith(
                          fontSize: 12.5,
                          color: tokens.textPrimary.withValues(alpha: 0.88),
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _StackedAvatars extends StatelessWidget {
  const _StackedAvatars({
    required this.activities,
    required this.endpoint,
    required this.headers,
  });

  final List<BotGroupLiveActivityModel> activities;
  final AuthConfig endpoint;
  final Map<String, String>? headers;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final shown = activities.take(3).toList(growable: false);
    final overflow = activities.length - shown.length;
    const avatarSize = 20.0;
    const step = 14.0;
    final stackWidth = shown.isEmpty
        ? 0.0
        : avatarSize + (shown.length - 1) * step;

    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (shown.isNotEmpty)
          SizedBox(
            width: stackWidth,
            height: avatarSize,
            child: Stack(
              children: [
                for (var i = 0; i < shown.length; i++)
                  Positioned(
                    left: i * step,
                    child: Container(
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(7),
                        boxShadow: [
                          BoxShadow(
                            color: tokens.surfaceL3,
                            spreadRadius: 1.5,
                          ),
                        ],
                      ),
                      child: DesktopBotAvatar(
                        seed: shown[i].botId,
                        avatar: toDesktopAvatarConfig(
                          shown[i].botAvatar,
                          endpoint,
                        ),
                        size: DesktopAvatarSize.xs,
                        preferStatic: true,
                        imageHeaders: headers,
                      ),
                    ),
                  ),
              ],
            ),
          ),
        if (overflow > 0) ...[
          const SizedBox(width: 4),
          DesktopBadge('+$overflow'),
        ],
      ],
    );
  }
}

/// 发送过渡胶囊：消除发送后空白等待感，超过 13 秒未收到实时活动提示刷新。
final class DesktopBotGroupDispatchCapsule extends StatelessWidget {
  const DesktopBotGroupDispatchCapsule({
    super.key,
    required this.label,
    required this.timedOut,
    required this.onRefresh,
    this.spinning = true,
    this.refreshing = false,
  });

  final String label;
  final bool timedOut;
  final VoidCallback onRefresh;
  final bool spinning;
  final bool refreshing;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 760),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 4, 20, 6),
          child: DesktopSurface(
            elevation: DesktopElevation.well,
            radius: DesktopRadius.xl,
            color: timedOut
                ? tokens.semantic(DesktopTone.warning).soft
                : tokens.surfaceWell,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            child: Row(
            children: [
              if (!timedOut && spinning) ...[
                const SizedBox(
                  width: 13,
                  height: 13,
                  child: DesktopSpinner(),
                ),
                const SizedBox(width: 8),
              ],
              Expanded(
                child: Text(
                  timedOut ? '已送达，暂未收到实时状态' : label,
                  style: DesktopType.caption.copyWith(
                    color: timedOut
                        ? tokens.semantic(DesktopTone.warning).foreground
                        : tokens.textPrimary,
                  ),
                ),
              ),
              if (timedOut)
                DesktopButton(
                  kind: DesktopButtonKind.ghost,
                  onPressed: refreshing ? null : onRefresh,
                  child: refreshing
                      ? Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            DesktopSpinner(size: 12, color: tokens.textMuted),
                            const SizedBox(width: 6),
                            const Text('刷新中…'),
                          ],
                        )
                      : const Text('点此刷新'),
                ),
            ],
            ),
          ),
        ),
      ),
    );
  }
}

/// 群内底部审批条（直接提交，不弹阻塞确认弹窗，内置单条防连点锁）。
final class DesktopChatApprovalBar extends StatefulWidget {
  const DesktopChatApprovalBar({
    super.key,
    required this.liveActivities,
    required this.endpoint,
    required this.onResolve,
  });

  final List<BotGroupLiveActivityModel> liveActivities;
  final AuthConfig endpoint;
  final Future<void> Function(
    BotGroupPendingApprovalModel approval,
    String decision,
  )
  onResolve;

  @override
  State<DesktopChatApprovalBar> createState() => _DesktopChatApprovalBarState();
}

class _DesktopChatApprovalBarState extends State<DesktopChatApprovalBar> {
  final _submittingIds = <String>{};

  Future<void> _submit(
    BotGroupPendingApprovalModel approval,
    String decision,
  ) async {
    if (_submittingIds.contains(approval.id)) return;
    setState(() => _submittingIds.add(approval.id));
    try {
      await widget.onResolve(approval, decision);
    } finally {
      if (mounted) setState(() => _submittingIds.remove(approval.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final waiting = widget.liveActivities
        .where((a) => a.status == 'waiting_approval')
        .toList(growable: false);
    if (waiting.isEmpty) return const SizedBox.shrink();

    final tokens = RcodexDesktopTokens.of(context);
    final headers = buildGatewayImageHeaders(widget.endpoint);

    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 760),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 4, 20, 6),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              for (final act in waiting) ...[
                if (act.pendingApproval case final approval?)
                  _buildApprovalCard(tokens, act, approval, headers)
                else
                  const DesktopBadge('正在同步审批详情…', tone: DesktopTone.warning),
                const SizedBox(height: 6),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildApprovalCard(
    RcodexDesktopTokens tokens,
    BotGroupLiveActivityModel act,
    BotGroupPendingApprovalModel approval,
    Map<String, String>? headers,
  ) {
    final busy = _submittingIds.contains(approval.id);
    final isHighRisk = RegExp(
      r'(?:^|\s)(?:rm\s+-rf|sudo\s+|mkfs|dd\s+if=|git\s+push\s+--force|git\s+reset\s+--hard|drop\s+)',
      caseSensitive: false,
    ).hasMatch(approval.summary) ||
        (approval.reason?.contains('高风险') ?? false);
    return DesktopSurface(
      elevation: DesktopElevation.l3,
      radius: DesktopRadius.xl,
      color: tokens.semantic(DesktopTone.warning).soft,
      clipBehavior: Clip.antiAlias,
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              width: 3,
              decoration: BoxDecoration(
                color: tokens.semantic(DesktopTone.warning).base,
                borderRadius: const BorderRadius.horizontal(
                  left: Radius.circular(12),
                ),
              ),
            ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.all(10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        DesktopBotAvatar(
                          seed: act.botId,
                          avatar: toDesktopAvatarConfig(
                            act.botAvatar,
                            widget.endpoint,
                          ),
                          size: DesktopAvatarSize.sm,
                          preferStatic: true,
                          imageHeaders: headers,
                        ),
                        const SizedBox(width: 8),
                        const DesktopBadge('待你审批', tone: DesktopTone.warning),
                        const SizedBox(width: 6),
                        Text(
                          act.botName,
                          style: DesktopType.body.copyWith(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                        if (approval.reason != null) ...[
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              approval.reason!,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: DesktopType.caption.copyWith(
                                color: tokens.textMuted,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 6),
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxHeight: 96),
                      child: SingleChildScrollView(
                        child: DesktopCodeBlock(
                          code: approval.summary,
                          language: 'shell',
                          size: DesktopCodeBlockSize.sm,
                        ),
                      ),
                    ),
                    const SizedBox(height: 8),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.end,
                      children: [
                        DesktopButton(
                          kind: DesktopButtonKind.ghost,
                          onPressed: busy
                              ? null
                              : () => _submit(approval, 'rejected'),
                          child: Text(
                            '拒绝',
                            style: TextStyle(
                              color: tokens
                                  .semantic(DesktopTone.danger)
                                  .foreground,
                            ),
                          ),
                        ),
                        if (approval.allowsAlways ||
                            (approval.allowedDecisions?.contains(
                                  'approved_for_session',
                                ) ??
                                false)) ...[
                          const SizedBox(width: 6),
                          Tooltip(
                            message: '本会话内同类操作自动放行',
                            child: DesktopButton(
                              kind: DesktopButtonKind.secondary,
                              onPressed: busy
                                  ? null
                                  : () => _submit(approval, 'always'),
                              child: const Text('本会话始终允许'),
                            ),
                          ),
                        ],
                        const SizedBox(width: 6),
                        isHighRisk
                            ? DesktopHoldConfirmButton(
                                key: ValueKey('hold-group-${approval.id}'),
                                label: busy ? '提交中…' : '长按允许高危操作',
                                height: 28,
                                enabled: !busy,
                                onConfirmed: () =>
                                    unawaited(_submit(approval, 'approved')),
                              )
                            : DesktopButton(
                                kind: DesktopButtonKind.primary,
                                onPressed: busy
                                    ? null
                                    : () => _submit(approval, 'approved'),
                                child: Text(busy ? '提交中…' : '允许本次'),
                              ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
