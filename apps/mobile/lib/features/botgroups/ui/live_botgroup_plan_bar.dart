import '../../../widgets/compact_tap_target.dart';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../../l10n/app_text.dart';
import '../../../l10n/domains/bot_memory_text.dart';
import '../../../models/botgroup.dart';
import '../../../di/app_scope.dart';
import '../../../theme/app_floating_style.dart';
import '../../../theme/app_radius_tokens.dart';
import '../../../utils/app_haptics.dart';
import '../../../theme/app_motion.dart';
import '../../../theme/app_theme_tokens.dart';
import '../../../widgets/live_capsule_shell.dart';
import '../../../widgets/taskbots/taskbot_avatar.dart';
import '../../../widgets/plan/botgroup_plans_sheet.dart';
import '../../../widgets/plan/plan_sheet_section.dart';
import '../../../widgets/plan/plan_step_row.dart';
part 'botgroup_plan_card.dart';
part 'botgroup_plan_facepile.dart';

/// 协作群底部单槽位实时任务清单浮条（Facepile 叠放头像 + 单焦点切换 + 聚焦锁定 + 全量 Sheet）。
class LiveBotGroupPlanBar extends StatefulWidget {
  const LiveBotGroupPlanBar({
    super.key,
    required this.activities,
    required this.members,
    required this.keyboardOpen,
    required this.mentionPopupVisible,
    required this.onOpenLiveSheet,
  });

  final List<BotGroupLiveActivityModel> activities;
  final List<BotGroupMemberModel> members;
  final bool keyboardOpen;
  final bool mentionPopupVisible;
  final void Function(String? botId) onOpenLiveSheet;

  @override
  State<LiveBotGroupPlanBar> createState() => _LiveBotGroupPlanBarState();
}

class _LiveBotGroupPlanBarState extends State<LiveBotGroupPlanBar> {
  void _update(VoidCallback change) => setState(change);
  bool _expanded = false;
  String? _pinnedFocusBotId;
  late final ValueNotifier<List<BotGroupLiveActivityModel>> _activitiesNotifier;

  List<BotGroupLiveActivityModel> _extractPlanActivities(
    List<BotGroupLiveActivityModel> source,
  ) {
    return source
        .where((a) => a.plan != null && !a.plan!.isEmpty)
        .toList(growable: false);
  }

  @override
  void initState() {
    super.initState();
    _activitiesNotifier = ValueNotifier<List<BotGroupLiveActivityModel>>(
      widget.activities,
    );
  }

  @override
  void didUpdateWidget(covariant LiveBotGroupPlanBar oldWidget) {
    super.didUpdateWidget(oldWidget);
    _activitiesNotifier.value = widget.activities;

    final planActivities = _extractPlanActivities(widget.activities);
    if (_pinnedFocusBotId != null &&
        !planActivities.any((a) => a.botId == _pinnedFocusBotId)) {
      _pinnedFocusBotId = null;
    }

    if ((widget.keyboardOpen && !oldWidget.keyboardOpen) ||
        (widget.mentionPopupVisible && !oldWidget.mentionPopupVisible)) {
      _expanded = false;
    }
  }

  @override
  void dispose() {
    _activitiesNotifier.dispose();
    super.dispose();
  }

  BotGroupLiveActivityModel _resolveFocused(
    List<BotGroupLiveActivityModel> planActivities,
  ) {
    if (_pinnedFocusBotId != null) {
      for (final act in planActivities) {
        if (act.botId == _pinnedFocusBotId) {
          return act;
        }
      }
    }
    for (final act in planActivities) {
      if (act.plan!.steps.any((s) => s.isInProgress)) {
        return act;
      }
    }
    return planActivities.first;
  }

  void _handleCollapsedTap() {
    if (widget.keyboardOpen) {
      AppScope.read(context).binding.focusManager.primaryFocus?.unfocus();
    }
    setState(() => _expanded = true);
  }

  Future<void> _openAllPlansSheet() async {
    await showBotGroupPlansSheet(
      context,
      activitiesListenable: _activitiesNotifier,
      members: widget.members,
      onFocusMember: (botId) {
        if (!mounted) return;
        setState(() {
          _pinnedFocusBotId = botId;
          _expanded = true;
        });
      },
    );
  }

  Widget _buildMemberAvatar(
    BuildContext context,
    BotGroupLiveActivityModel act,
    Map<String, BotGroupMemberModel> memberById,
    double size,
  ) {
    final tokens = context.appThemeTokens;
    final avatar = TaskBotAvatarScope.resolveAvatar(
      context,
      direct: act.botAvatar,
      member: memberById[act.botId]?.avatar,
      botId: act.botId,
    );
    if (avatar != null) {
      return TaskBotAvatar(avatar: avatar, size: size);
    }
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: tokens.primarySoft,
      ),
      alignment: Alignment.center,
      child: Text(
        act.botName.isNotEmpty ? act.botName.substring(0, 1) : 'B',
        style: TextStyle(
          fontSize: size * 0.48,
          fontWeight: FontWeight.w700,
          color: tokens.primary,
          height: 1.0,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final planActivities = _extractPlanActivities(widget.activities);
    if (planActivities.isEmpty || widget.mentionPopupVisible) {
      return const SizedBox.shrink();
    }

    final effectiveExpanded =
        _expanded && !widget.keyboardOpen && !widget.mentionPopupVisible;
    final focused = _resolveFocused(planActivities);

    return AnimatedSize(
      duration: AppMotion.resolve(context, const Duration(milliseconds: 200)),
      curve: Curves.easeOutCubic,
      alignment: Alignment.bottomLeft,
      child: effectiveExpanded
          ? _buildExpandedCard(context, planActivities, focused)
          : _buildCollapsedPill(context, planActivities, focused),
    );
  }

  Widget _buildCollapsedPill(
    BuildContext context,
    List<BotGroupLiveActivityModel> planActivities,
    BotGroupLiveActivityModel focused,
  ) {
    final tokens = context.appThemeTokens;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final screenWidth = MediaQuery.sizeOf(context).width;
    final maxWidth = math.min(screenWidth - 24, 268.0);
    final visualHeight = widget.keyboardOpen ? 32.0 : 38.0;
    final hitHeight = widget.keyboardOpen ? 40.0 : 44.0;
    final memberById = {for (final m in widget.members) m.botId: m};
    final plan = focused.plan!;
    final primaryStep = resolvePlanPrimaryStep(plan);
    final displayIdx = resolvePlanActiveDisplayIndex(plan);
    final multiMember = planActivities.length >= 2;
    final cutoutColor = resolveFloatingCapsuleCutoutColor(
      tokens,
      isDark: isDark,
    );

    return RepaintBoundary(
      child: Semantics(
        button: true,
        label: context.tr('展开任务清单'),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          excludeFromSemantics: true,
          onTap: _handleCollapsedTap,
          child: SizedBox(
            height: hitHeight,
            child: Center(
              widthFactor: 1,
              child: ConstrainedBox(
                constraints: BoxConstraints(minWidth: 120, maxWidth: maxWidth),
                child: ListenableBuilder(
                  listenable: AppScope.of(context).chatBackgroundSettings,
                  builder: (context, child) => DecoratedBox(
                    decoration: AppFloatingStyle.floatingStrip(
                      tokens,
                      radius: BorderRadius.circular(
                        widget.keyboardOpen ? 999 : 14,
                      ),
                    ),
                    child: Material(
                      key: const ValueKey('botgroup-plan-collapsed-bar'),
                      type: MaterialType.transparency,
                      borderRadius: BorderRadius.circular(
                        widget.keyboardOpen ? 999 : 14,
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: child,
                    ),
                  ),
                  child: InkWell(
                    borderRadius: BorderRadius.circular(
                      widget.keyboardOpen ? 999 : 14,
                    ),
                    onTap: _handleCollapsedTap,
                    child: SizedBox(
                      height: visualHeight,
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Expanded(
                            child: Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 9,
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  _PlanFacepile(
                                    activities: planActivities,
                                    memberById: memberById,
                                    cutoutColor: cutoutColor,
                                    size: widget.keyboardOpen ? 16 : 18,
                                    avatarBuilder: (act, sz) =>
                                        _buildMemberAvatar(
                                          context,
                                          act,
                                          memberById,
                                          sz,
                                        ),
                                  ),
                                  const SizedBox(width: 6),
                                  Flexible(
                                    fit: FlexFit.loose,
                                    child: Text(
                                      multiMember
                                          ? primaryStep.step
                                          : '${focused.botName} · ${primaryStep.step}',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: Theme.of(context)
                                          .textTheme
                                          .labelSmall
                                          ?.copyWith(
                                            fontSize: 12,
                                            color: tokens.textPrimary,
                                            fontWeight: FontWeight.w600,
                                          ),
                                    ),
                                  ),
                                  const SizedBox(width: 6),
                                  if (multiMember)
                                    Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 6,
                                        vertical: 1.5,
                                      ),
                                      decoration: BoxDecoration(
                                        color: tokens.primarySoft,
                                        borderRadius: BorderRadius.circular(
                                          999,
                                        ),
                                      ),
                                      child: Text(
                                        BotMemoryText.botGroupPlanMemberProgress(
                                          planActivities.length,
                                          displayIdx,
                                          plan.totalCount,
                                        ),
                                        style: Theme.of(context)
                                            .textTheme
                                            .labelSmall
                                            ?.copyWith(
                                              fontSize: 10.5,
                                              color: tokens.primary,
                                              fontWeight: FontWeight.w700,
                                              fontFeatures: const [
                                                FontFeature.tabularFigures(),
                                              ],
                                            ),
                                      ),
                                    )
                                  else
                                    Text(
                                      '$displayIdx/${plan.totalCount}',
                                      style: Theme.of(context)
                                          .textTheme
                                          .labelSmall
                                          ?.copyWith(
                                            fontSize: 11,
                                            color: tokens.textMuted,
                                            fontWeight: FontWeight.w600,
                                            fontFeatures: const [
                                              FontFeature.tabularFigures(),
                                            ],
                                          ),
                                    ),
                                  const SizedBox(width: 2),
                                  Icon(
                                    Icons.keyboard_arrow_up_rounded,
                                    size: 18,
                                    color: tokens.textSecondary,
                                  ),
                                ],
                              ),
                            ),
                          ),
                          if (!widget.keyboardOpen)
                            PlanProgressHairline(plan: plan),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
