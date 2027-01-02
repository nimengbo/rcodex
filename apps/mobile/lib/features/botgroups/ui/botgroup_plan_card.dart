part of 'live_botgroup_plan_bar.dart';

extension on _LiveBotGroupPlanBarState {
  Widget _buildExpandedCard(
    BuildContext context,
    List<BotGroupLiveActivityModel> planActivities,
    BotGroupLiveActivityModel focused,
  ) {
    final tokens = context.appThemeTokens;
    final radii = context.appRadiusTokens;
    final collapseLabel = context.tr('收起任务清单');
    void collapse() {
      AppHaptics.tick();
      _update(() => _expanded = false);
    }

    Widget action(
      String key,
      String label,
      IconData icon,
      double size,
      VoidCallback onTap,
    ) => Tooltip(
      message: label,
      child: Semantics(
        button: true,
        child: InkWell(
          key: ValueKey(key),
          borderRadius: radii.smRadius,
          onTap: onTap,
          child: SizedBox.square(
            dimension: 44,
            child: Icon(icon, size: size, color: tokens.textSecondary),
          ),
        ),
      ),
    );

    final memberById = {for (final m in widget.members) m.botId: m};
    final plan = focused.plan!;
    final displayIdx = resolvePlanActiveDisplayIndex(plan);
    final multiMember = planActivities.length >= 2;
    final maxStepsHeight = math.min(
      MediaQuery.sizeOf(context).height * 0.25,
      200.0,
    );

    return RepaintBoundary(
      child: ListenableBuilder(
        listenable: AppScope.of(context).chatBackgroundSettings,
        builder: (context, child) => Container(
          key: const ValueKey('botgroup-plan-expanded-card'),
          width: double.infinity,
          clipBehavior: Clip.antiAlias,
          decoration: AppFloatingStyle.surface(tokens, radius: radii.lgRadius),
          child: ClipRRect(borderRadius: radii.lgRadius, child: child),
        ),
        child: Material(
          type: MaterialType.transparency,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                child: Row(
                  children: [
                    Expanded(
                      child: Semantics(
                        button: true,
                        label: collapseLabel,
                        child: InkWell(
                          key: const ValueKey(
                            'botgroup-plan-header-collapse-btn',
                          ),
                          borderRadius: radii.smRadius,
                          onTap: collapse,
                          child: Container(
                            constraints: const BoxConstraints(minHeight: 44),
                            padding: const EdgeInsets.symmetric(horizontal: 8),
                            child: Row(
                              children: [
                                Icon(
                                  Icons.checklist_rounded,
                                  size: 16,
                                  color: tokens.primary,
                                ),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: Text(
                                    multiMember
                                        ? '${context.tr('任务清单')} · ${BotMemoryText.botGroupPlanActiveCount(planActivities.length)}'
                                        : BotMemoryText.planHeaderProgress(
                                            displayIdx,
                                            plan.totalCount,
                                          ),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: Theme.of(context)
                                        .textTheme
                                        .labelMedium
                                        ?.copyWith(
                                          color: tokens.textSecondary,
                                          fontWeight: FontWeight.w700,
                                          fontFeatures: const [
                                            FontFeature.tabularFigures(),
                                          ],
                                        ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                    action(
                      multiMember
                          ? 'botgroup-plan-open-all-btn'
                          : 'botgroup-plan-open-process-btn',
                      context.tr(multiMember ? '查看全部任务清单' : '查看实时过程'),
                      Icons.open_in_full_rounded,
                      17,
                      multiMember
                          ? _openAllPlansSheet
                          : () => widget.onOpenLiveSheet(focused.botId),
                    ),
                    action(
                      'botgroup-plan-collapse-btn',
                      collapseLabel,
                      Icons.keyboard_arrow_down_rounded,
                      20,
                      collapse,
                    ),
                  ],
                ),
              ),
              if (multiMember)
                SizedBox(
                  height: 44,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.fromLTRB(12, 0, 12, 0),
                    itemCount: planActivities.length,
                    separatorBuilder: (_, _) => const SizedBox(width: 6),
                    itemBuilder: (ctx, index) {
                      final act = planActivities[index];
                      final actPlan = act.plan!;
                      final selected = act.botId == focused.botId;
                      final actIdx = resolvePlanActiveDisplayIndex(actPlan);

                      return CompactTapTarget(
                        below: true,
                        onTap: () =>
                            _update(() => _pinnedFocusBotId = act.botId),
                        child: Material(
                          key: ValueKey('botgroup-plan-tab-${act.botId}'),
                          color: selected
                              ? Color.alphaBlend(
                                  tokens.primarySoft,
                                  tokens.surface,
                                )
                              : tokens.surfaceWell,
                          shape: const StadiumBorder(),
                          child: InkWell(
                            customBorder: const StadiumBorder(),
                            onTap: () => _update(() {
                              _pinnedFocusBotId = act.botId;
                            }),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 9,
                                vertical: 4,
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  _buildMemberAvatar(ctx, act, memberById, 18),
                                  const SizedBox(width: 5),
                                  Text(
                                    act.botName,
                                    style: Theme.of(ctx).textTheme.labelSmall
                                        ?.copyWith(
                                          color: selected
                                              ? tokens.primary
                                              : tokens.textSecondary,
                                          fontWeight: selected
                                              ? FontWeight.w700
                                              : FontWeight.w500,
                                        ),
                                  ),
                                  const SizedBox(width: 4),
                                  Text(
                                    '$actIdx/${actPlan.totalCount}',
                                    style: Theme.of(ctx).textTheme.labelSmall
                                        ?.copyWith(
                                          fontSize: 10.5,
                                          color: tokens.textMuted,
                                          fontFeatures: const [
                                            FontFeature.tabularFigures(),
                                          ],
                                        ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      );
                    },
                  ),
                ),
              Divider(
                height: 0.5,
                thickness: 0.5,
                color: tokens.border.withValues(alpha: 0.45),
              ),
              ConstrainedBox(
                constraints: BoxConstraints(maxHeight: maxStepsHeight),
                child: ListView.builder(
                  shrinkWrap: true,
                  padding: const EdgeInsets.fromLTRB(12, 6, 12, 8),
                  itemCount: plan.steps.length,
                  itemBuilder: (ctx, index) => PlanStepRow(
                    step: plan.steps[index],
                    isArchived: false,
                    planInterrupted: plan.interrupted,
                  ),
                ),
              ),
              PlanProgressHairline(plan: plan),
            ],
          ),
        ),
      ),
    );
  }
}
