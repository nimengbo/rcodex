import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'package:remote_vibecoding_mobile/models/session_plan_snapshot.dart';
import 'package:remote_vibecoding_mobile/models/taskbot.dart';
import 'package:remote_vibecoding_mobile/screens/botgroup_detail_screen.dart';
import 'package:remote_vibecoding_mobile/services/gateway_api.dart';
import 'package:remote_vibecoding_mobile/theme/app_system_ui.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_workflow_cards.dart';
import 'package:remote_vibecoding_mobile/widgets/plan/archived_plan_card.dart';
import 'package:remote_vibecoding_mobile/widgets/plan/live_botgroup_plan_bar.dart';
import 'package:remote_vibecoding_mobile/widgets/plan/live_taskbot_plan_bar.dart';
import 'package:remote_vibecoding_mobile/widgets/plan/plan_step_row.dart';

import 'package:shared_preferences/shared_preferences.dart';

import 'support/settings_review.dart';

void main() {
  setUpAll(loadSettingsReviewFonts);
  const members = [
    BotGroupMemberModel(
      botId: 'b1',
      handle: 'fe',
      name: '前端研发',
      available: true,
      avatar: TaskBotAvatarConfig(mascot: 'orca', palette: 'ocean'),
    ),
    BotGroupMemberModel(
      botId: 'b2',
      handle: 'be',
      name: '后端研发',
      available: true,
      avatar: TaskBotAvatarConfig(mascot: 'fox', palette: 'amber'),
    ),
    BotGroupMemberModel(
      botId: 'b3',
      handle: 'qa',
      name: '测试把关',
      available: true,
      avatar: TaskBotAvatarConfig(mascot: 'owl', palette: 'iris'),
    ),
  ];

  Widget wrapPhone(
    Widget child, {
    bool dark = false,
    bool disableAnimations = false,
  }) {
    return MediaQuery(
      data: MediaQueryData(
        size: const Size(390, 844),
        disableAnimations: disableAnimations,
      ),
      child: MaterialApp(
        theme: dark
            ? AppThemeFactory.warmCharcoal()
            : AppThemeFactory.warmPaper(),
        home: AppKeyboardVisibilityProvider(
          child: Scaffold(
            body: SafeArea(
              child: Align(
                alignment: Alignment.bottomLeft,
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: child,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  SessionPlanSnapshotModel makePlan({
    bool interrupted = false,
    List<SessionPlanStepModel>? steps,
  }) {
    return SessionPlanSnapshotModel(
      sessionId: 's1',
      threadId: 't1',
      turnId: 'turn1',
      interrupted: interrupted,
      updatedAt: '2026-12-13T10:00:00.000Z',
      steps:
          steps ??
          const [
            SessionPlanStepModel(
              step: '核对前后端契约',
              status: SessionPlanStepModel.completed,
            ),
            SessionPlanStepModel(
              step: '渲染移动端任务清单浮层',
              status: SessionPlanStepModel.inProgress,
            ),
            SessionPlanStepModel(
              step: '运行分析与单测验收',
              status: SessionPlanStepModel.pending,
            ),
          ],
    );
  }

  group('Model parsing & contract safety', () {
    test('SessionPlanSnapshotModel.tryParse 过滤空步骤、未知状态兜底并保留中断原始状态', () {
      expect(SessionPlanSnapshotModel.tryParse(null), isNull);
      expect(
        SessionPlanSnapshotModel.tryParse({'steps': const []}),
        isNull,
      );

      final parsed = SessionPlanSnapshotModel.tryParse({
        'interrupted': true,
        'updatedAt': '2026-12-13T10:05:00.000Z',
        'steps': [
          {'step': '   ', 'status': 'completed'},
          {'step': '前序待办未被强改', 'status': 'pending'},
          {'step': '正在写入代码时被打断', 'status': 'in_progress'},
          {'step': '未知状态步骤', 'status': 'mystery_status'},
        ],
      });
      expect(parsed, isNotNull);
      expect(parsed!.interrupted, isTrue);
      expect(parsed.updatedAt, '2026-12-13T10:05:00.000Z');
      expect(parsed.steps.length, 3);
      // interrupted=true 时不触发 _alignSteps 改写前序 pending
      expect(parsed.steps[0].isPending, isTrue);
      expect(parsed.steps[1].isInProgress, isTrue);
      expect(parsed.steps[2].isPending, isTrue);
    });

    test('TaskBot 与 BotGroup 消息/实时态兼容含 plan 与不含 plan 旧载荷', () {
      final liveTaskBot = TaskBotLiveActivity.fromJson({
        'kind': 'chat',
        'label': '正在处理',
        'plan': {
          'steps': [
            {'step': '分析接口', 'status': 'completed'},
            {'step': '构建视图', 'status': 'inProgress'},
          ],
        },
      });
      expect(liveTaskBot.plan, isNotNull);
      expect(liveTaskBot.plan!.totalCount, 2);

      final legacyMsg = TaskBotChatMessage.fromJson({
        'id': 'm1',
        'role': 'assistant',
        'content': '完成。',
      });
      expect(legacyMsg.plan, isNull);

      final bgMsg = BotGroupMessageModel.fromJson({
        'seq': 12,
        'id': 'bgm12',
        'groupId': 'g1',
        'senderType': 'bot',
        'senderBotId': 'b1',
        'senderName': '前端研发',
        'kind': 'chat',
        'content': '已交付',
        'meta': {
          'plan': {
            'interrupted': true,
            'steps': [
              {'step': '步骤一', 'status': 'completed'},
              {'step': '步骤二', 'status': 'inProgress'},
            ],
          },
        },
      });
      expect(bgMsg.plan, isNotNull);
      expect(bgMsg.plan!.interrupted, isTrue);

      final bgActivity = BotGroupLiveActivityModel.fromJson({
        'botId': 'b1',
        'botName': '前端研发',
        'status': 'running',
        'label': '编码中',
        'plan': {
          'steps': [
            {'step': '整理组件', 'status': 'inProgress'},
          ],
        },
      });
      expect(bgActivity.plan?.totalCount, 1);
    });
  });

  group('ArchivedPlanCard 方案 A 轻量化与防微标转圈', () {
    testWidgets('完成态无底色左对齐轻行触发，默认折叠且点击展开 1.5dp 左竖线零转圈', (tester) async {
      final completedPlan = makePlan(
        steps: const [
          SessionPlanStepModel(
            step: '对齐接口契约',
            status: SessionPlanStepModel.completed,
          ),
          SessionPlanStepModel(
            step: '完成界面还原',
            status: SessionPlanStepModel.completed,
          ),
        ],
      );

      await tester.pumpWidget(
        wrapPhone(ArchivedPlanCard(plan: completedPlan)),
      );

      expect(find.text('已完成 2 项任务'), findsOneWidget);
      expect(find.text('对齐接口契约'), findsNothing);
      expect(find.byType(CircularProgressIndicator), findsNothing);
      expect(find.byType(SelectionContainer), findsOneWidget);
      expect(
        tester
            .getSize(find.byKey(const ValueKey('archived-plan-card-header')))
            .height,
        greaterThanOrEqualTo(40),
      );
      expect(
        find.descendant(
          of: find.byType(PlanStepStatusIndicator),
          matching: find.byType(RotationTransition),
        ),
        findsNothing,
      );

      await tester.tap(find.byKey(const ValueKey('archived-plan-card-header')));
      await tester.pumpAndSettle();

      expect(
        find.byKey(const ValueKey('archived-plan-rail-body')),
        findsOneWidget,
      );
      expect(find.text('对齐接口契约'), findsOneWidget);
      expect(find.text('完成界面还原'), findsOneWidget);
      expect(find.byIcon(Icons.check_circle_rounded), findsNWidgets(2));
      expect(find.byType(CircularProgressIndicator), findsNothing);
      expect(
        find.descendant(
          of: find.byType(PlanStepStatusIndicator),
          matching: find.byType(RotationTransition),
        ),
        findsNothing,
      );
    });

    testWidgets('中断态去实色药丸噪音并展示静态暂停图标、中断于此高亮与零转圈', (tester) async {
      final interruptedPlan = makePlan(interrupted: true);

      await tester.pumpWidget(
        wrapPhone(ArchivedPlanCard(plan: interruptedPlan), dark: true),
      );

      expect(find.text('任务已中断 · 1/3'), findsOneWidget);
      expect(find.text('已中断'), findsNothing);
      expect(find.byIcon(Icons.pause_circle_outline_rounded), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsNothing);
      expect(
        find.descendant(
          of: find.byType(PlanStepStatusIndicator),
          matching: find.byType(RotationTransition),
        ),
        findsNothing,
      );

      await tester.tap(find.byKey(const ValueKey('archived-plan-card-header')));
      await tester.pumpAndSettle();

      expect(find.text('中断于此'), findsOneWidget);
      expect(find.byIcon(Icons.pause_circle_rounded), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsNothing);
      expect(
        find.descendant(
          of: find.byType(PlanStepStatusIndicator),
          matching: find.byType(RotationTransition),
        ),
        findsNothing,
      );
    });

    testWidgets('超过 8 步保留前 7 步 + 省略提示 + 中断步，查看全部热区 >=40dp 且弹窗可划选', (
      tester,
    ) async {
      final longInterrupted = makePlan(
        interrupted: true,
        steps: [
          for (var i = 1; i <= 8; i += 1)
            SessionPlanStepModel(
              step: '完成阶段步骤 $i',
              status: SessionPlanStepModel.completed,
            ),
          const SessionPlanStepModel(
            step: '第 9 步刚好中断',
            status: SessionPlanStepModel.inProgress,
          ),
          const SessionPlanStepModel(
            step: '收尾第 10 步',
            status: SessionPlanStepModel.pending,
          ),
        ],
      );

      await tester.pumpWidget(
        wrapPhone(
          ArchivedPlanCard(plan: longInterrupted, initiallyExpanded: true),
        ),
      );

      expect(find.text('··· 已省略 1 步'), findsOneWidget);
      expect(find.text('第 9 步刚好中断'), findsOneWidget);
      expect(find.text('中断于此'), findsOneWidget);
      expect(find.text('收尾第 10 步'), findsNothing);
      expect(find.text('查看全部 10 步'), findsOneWidget);
      final viewAllBtn = find.byKey(
        const ValueKey('archived-plan-view-all-btn'),
      );
      expect(tester.getSize(viewAllBtn).height, greaterThanOrEqualTo(40));

      await tester.tap(viewAllBtn);
      await tester.pumpAndSettle();

      final sheet = find.byKey(const ValueKey('archived-plan-full-sheet'));
      expect(sheet, findsOneWidget);
      expect(
        find.descendant(of: sheet, matching: find.byType(SelectionArea)),
        findsOneWidget,
      );
      expect(find.text('收尾第 10 步'), findsOneWidget);
    });

    testWidgets('窄屏 320px + 大字号 + 减弱动效下无溢出且正常展开', (tester) async {
      final partialPlan = makePlan(
        steps: const [
          SessionPlanStepModel(
            step: '验证非常长的任务步骤标题在 320dp 窄屏与大字号下自动换行且不溢出',
            status: SessionPlanStepModel.completed,
          ),
          SessionPlanStepModel(
            step: '剩余待处理步骤',
            status: SessionPlanStepModel.pending,
          ),
        ],
      );

      await tester.pumpWidget(
        MediaQuery(
          data: const MediaQueryData(
            size: Size(320, 640),
            textScaler: TextScaler.linear(1.5),
            disableAnimations: true,
          ),
          child: wrapPhone(
            SizedBox(width: 280, child: ArchivedPlanCard(plan: partialPlan)),
          ),
        ),
      );

      expect(find.text('任务清单 · 1/2'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('archived-plan-card-header')));
      await tester.pump();
      expect(find.text('剩余待处理步骤'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });

  group('LiveTaskBotPlanBar 实时悬浮条与优先级让位', () {
    testWidgets('折叠态上箭头展开为下箭头详情卡，键盘/待审批自动折叠', (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      var openedSheet = 0;
      var keyboardOpen = false;
      var hasPendingApproval = false;
      late StateSetter updateHarness;

      await tester.pumpWidget(
        wrapPhone(
          StatefulBuilder(
            builder: (context, setState) {
              updateHarness = setState;
              return LiveTaskBotPlanBar(
                plan: makePlan(),
                keyboardOpen: keyboardOpen,
                hasPendingApproval: hasPendingApproval,
                onOpenLiveSheet: () => openedSheet += 1,
              );
            },
          ),
        ),
      );

      expect(
        find.byKey(const ValueKey('taskbot-plan-collapsed-bar')),
        findsOneWidget,
      );
      expect(find.byIcon(Icons.keyboard_arrow_up_rounded), findsOneWidget);
      expect(find.text('2/3'), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('taskbot-plan-collapsed-bar')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));

      expect(
        find.byKey(const ValueKey('taskbot-plan-expanded-card')),
        findsOneWidget,
      );
      expect(find.byIcon(Icons.keyboard_arrow_down_rounded), findsOneWidget);
      expect(find.text('任务清单 · 2/3'), findsOneWidget);
      expect(find.text('过程'), findsOneWidget);

      await tester.tap(
        find.byKey(const ValueKey('taskbot-plan-open-process-btn')),
      );
      expect(openedSheet, 1);

      // 键盘弹起自动收起为单行药丸
      updateHarness(() => keyboardOpen = true);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(
        find.byKey(const ValueKey('taskbot-plan-expanded-card')),
        findsNothing,
      );
      expect(
        find.byKey(const ValueKey('taskbot-plan-collapsed-bar')),
        findsOneWidget,
      );

      // 恢复后再次展开，再模拟待审批抢占自动折叠
      updateHarness(() => keyboardOpen = false);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      await tester.tap(find.byKey(const ValueKey('taskbot-plan-collapsed-bar')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(
        find.byKey(const ValueKey('taskbot-plan-expanded-card')),
        findsOneWidget,
      );

      updateHarness(() => hasPendingApproval = true);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(
        find.byKey(const ValueKey('taskbot-plan-expanded-card')),
        findsNothing,
      );
    });
  });

  testWidgets('群详情多人共用实时面板，计划只属于选中成员，增减后同步更新', (tester) async {
    SharedPreferences.setMockInitialValues({});
    await tester.binding.setSurfaceSize(const Size(360, 760));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final review = GlobalKey();
    const group = BotGroupModel(id: 'plans', name: '研发群', members: members);
    BotGroupLiveActivityModel role(int index, {bool plan = false}) {
      final member = members[index];
      return BotGroupLiveActivityModel(
        botId: member.botId,
        botName: member.name,
        botAvatar: member.avatar,
        status: 'running',
        label: '执行步骤${index + 1}',
        plan: plan ? makePlan() : null,
      );
    }

    final first = role(0, plan: true);
    var activities = [first, role(1), role(2)];
    await tester.pumpWidget(RepaintBoundary(
      key: review,
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: AppThemeFactory.warmPaper(),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(disableAnimations: true),
          child: child!,
        ),
        home: BotGroupDetailScreen(
          config: const AuthConfig(baseUrl: 'https://example.invalid', username: 'test', token: 'test'),
          initialGroup: group,
          fetchTimeline: ({beforeSeq, afterSeq}) async => BotGroupTimelineResponse(
            group: group, messages: const [], latestSeq: 0, hasMore: false,
            liveActivities: activities,
          ),
          fetchLiveSessionEvents: (_) async => [],
        ),
      ),
    ));
    Future<void> settle() async {
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pump();
    }
    Future<void> update(List<BotGroupLiveActivityModel> next) async {
      activities = next;
      await tester.pump(const Duration(seconds: 3));
      await settle();
    }
    Finder tab(int n) => find.byKey(ValueKey('botgroup-live-tab-b$n'));
    final section = find.byKey(const ValueKey('plan-sheet-section'));
    await settle();
    expect(find.byType(LiveBotGroupPlanBar), findsNothing);
    final capsule = find.text('3 位协作中 · 1 份计划');
    expect(capsule, findsOneWidget);
    await captureSettingsReview(tester, review, 'group-mixed');
    await tester.tap(capsule);
    await settle();
    expect(section, findsOneWidget);
    await captureSettingsReview(tester, review, 'group-plan');
    for (final n in [2, 3]) {
      await tester.ensureVisible(tab(n));
      await settle();
      await tester.tap(tab(n));
      await settle();
      expect(section, findsNothing);
      expect(find.textContaining('执行步骤$n'), findsWidgets);
    }
    await captureSettingsReview(tester, review, 'group-running');
    await update([first, role(2, plan: true), role(1, plan: true)]);
    expect(section, findsOneWidget);
    expect(tab(3), findsOneWidget);
    await update([first, role(1)]);
    expect(tab(3), findsNothing);
    expect(section, findsOneWidget);
    await update([first, role(1), role(2)]);
    expect(section, findsOneWidget);
    await tester.binding.handlePopRoute();
    await settle();
    await update([first, role(1, plan: true), role(2, plan: true)]);
    expect(find.text('3 位协作中 · 3 份计划'), findsOneWidget);
    await update([first]);
    expect(find.byType(LiveBotGroupPlanBar), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  group('LiveBotGroupPlanBar 多成员并发、聚焦锁定与全量 Sheet', () {
    List<BotGroupLiveActivityModel> makeConcurrentActivities({
      bool includeB2 = true,
    }) {
      return [
        BotGroupLiveActivityModel(
          botId: 'b1',
          botName: '前端研发',
          status: 'running',
          label: '编写组件',
          plan: makePlan(
            steps: const [
              SessionPlanStepModel(
                step: '搭建浮层外壳',
                status: SessionPlanStepModel.completed,
              ),
              SessionPlanStepModel(
                step: '适配窄屏动画',
                status: SessionPlanStepModel.inProgress,
              ),
              SessionPlanStepModel(
                step: '补齐单测',
                status: SessionPlanStepModel.pending,
              ),
            ],
          ),
        ),
        if (includeB2)
          BotGroupLiveActivityModel(
            botId: 'b2',
            botName: '后端研发',
            status: 'running',
            label: '落库同步',
            plan: makePlan(
              steps: const [
                SessionPlanStepModel(
                  step: '持久化 PlanSnapshot',
                  status: SessionPlanStepModel.inProgress,
                ),
                SessionPlanStepModel(
                  step: '回归测试',
                  status: SessionPlanStepModel.pending,
                ),
              ],
            ),
          ),
        BotGroupLiveActivityModel(
          botId: 'b3',
          botName: '测试把关',
          status: 'running',
          label: '核验指标',
          plan: makePlan(
            steps: const [
              SessionPlanStepModel(
                step: '检查零边框规范',
                status: SessionPlanStepModel.inProgress,
              ),
            ],
          ),
        ),
      ];
    }

    testWidgets('单成员左右可收起，详情独立打开当前成员过程', (tester) async {
      final activity = makeConcurrentActivities().first;
      String? opened;
      await tester.pumpWidget(
        wrapPhone(
          LiveBotGroupPlanBar(
            activities: [activity],
            members: members,
            keyboardOpen: false,
            mentionPopupVisible: false,
            onOpenLiveSheet: (id) => opened = id,
          ),
        ),
      );
      final bar = find.byKey(const ValueKey('botgroup-plan-collapsed-bar'));
      final details = find.byKey(
        const ValueKey('botgroup-plan-open-process-btn'),
      );
      for (final key in [
        'botgroup-plan-header-collapse-btn',
        'botgroup-plan-collapse-btn',
      ]) {
        await tester.tap(bar);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 350));
        final close = find.byKey(ValueKey(key));
        expect(tester.getSize(details), const Size.square(44));
        expect(tester.getSize(close).height, greaterThanOrEqualTo(44));
        expect(
          tester.getRect(close).overlaps(tester.getRect(details)),
          isFalse,
        );
        expect(find.byTooltip('查看实时过程'), findsOneWidget);
        await tester.tap(details);
        await tester.pump();
        expect(opened, activity.botId);
        opened = null;
        await tester.tap(close);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 350));
        expect(opened, isNull);
        expect(bar, findsOneWidget);
      }
    });

    testWidgets('390px 多成员折叠 Facepile + 展开聚焦锁定 + 全部 Sheet 切换', (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      var activities = makeConcurrentActivities();
      var mentionOpen = false;
      late StateSetter updateHarness;

      await tester.pumpWidget(
        wrapPhone(
          StatefulBuilder(
            builder: (context, setState) {
              updateHarness = setState;
              return LiveBotGroupPlanBar(
                activities: activities,
                members: members,
                keyboardOpen: false,
                mentionPopupVisible: mentionOpen,
                onOpenLiveSheet: (_) {},
              );
            },
          ),
        ),
      );

      expect(
        find.byKey(const ValueKey('botgroup-plan-collapsed-bar')),
        findsOneWidget,
      );
      expect(find.text('3 位 · 2/3'), findsOneWidget);
      expect(find.byIcon(Icons.keyboard_arrow_up_rounded), findsOneWidget);

      await tester.tap(
        find.byKey(const ValueKey('botgroup-plan-collapsed-bar')),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));

      expect(
        find.byKey(const ValueKey('botgroup-plan-expanded-card')),
        findsOneWidget,
      );
      expect(find.text('任务清单 · 3 位推进中'), findsOneWidget);
      expect(find.byKey(const ValueKey('botgroup-plan-tab-b1')), findsOneWidget);
      expect(find.byKey(const ValueKey('botgroup-plan-tab-b2')), findsOneWidget);
      expect(find.byKey(const ValueKey('botgroup-plan-tab-b3')), findsOneWidget);
      // 严禁把多个成员的大步骤列表同时垂直平铺
      expect(find.text('持久化 PlanSnapshot'), findsNothing);

      // 点选 b2 后锁定焦点
      await tester.tap(find.byKey(const ValueKey('botgroup-plan-tab-b2')));
      await tester.pump();
      expect(find.text('持久化 PlanSnapshot'), findsOneWidget);

      // 即使 b1 推新事件，焦点仍锁定在 b2
      updateHarness(() {
        activities = makeConcurrentActivities();
      });
      await tester.pump();
      expect(find.text('持久化 PlanSnapshot'), findsOneWidget);

      expect(find.byTooltip('查看全部任务清单'), findsOneWidget);
      // 打开「全部」BottomSheet，检查可同时总览 3 名成员计划
      await tester.tap(
        find.byKey(const ValueKey('botgroup-plan-open-all-btn')),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));
      expect(find.byKey(const ValueKey('botgroup-plans-sheet')), findsOneWidget);
      expect(find.text('成员任务清单'), findsOneWidget);
      expect(
        find.descendant(
          of: find.byKey(const ValueKey('botgroup-plans-sheet')),
          matching: find.text('搭建浮层外壳'),
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: find.byKey(const ValueKey('botgroup-plans-sheet')),
          matching: find.text('持久化 PlanSnapshot'),
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: find.byKey(const ValueKey('botgroup-plans-sheet')),
          matching: find.text('检查零边框规范'),
        ),
        findsOneWidget,
      );

      // 点击 b3 卡片聚焦回浮层并自动收起弹层
      await tester.tap(
        find.byKey(const ValueKey('botgroup-plans-sheet-card-b3')),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 350));
      expect(find.byKey(const ValueKey('botgroup-plans-sheet')), findsNothing);
      expect(find.text('检查零边框规范'), findsOneWidget);

      // b2 结束后、或 @ 弹层展开时让位不遮挡
      updateHarness(() {
        activities = makeConcurrentActivities(includeB2: false);
        mentionOpen = true;
      });
      await tester.pump();
      expect(
        find.byKey(const ValueKey('botgroup-plan-expanded-card')),
        findsNothing,
      );
    });
  });

  group('BotGroupMessageCard 严格消息类型过滤', () {
    testWidgets('stage_event 与 [PASS] 消息即使带 plan 也绝不渲染任务清单卡片', (tester) async {
      final config = const AuthConfig(
        baseUrl: 'http://127.0.0.1:8787',
        username: 'tester',
        token: 'test-token',
      );
      const api = GatewayApi();
      final samplePlan = makePlan(interrupted: true);

      final stageMsg = BotGroupMessageModel(
        seq: 1,
        id: 'm-stage',
        groupId: 'g1',
        senderType: 'bot',
        senderBotId: 'b1',
        senderName: '前端研发',
        kind: 'stage_event',
        content: '正在执行下一步',
        plan: samplePlan,
      );
      final passMsg = BotGroupMessageModel(
        seq: 2,
        id: 'm-pass',
        groupId: 'g1',
        senderType: 'bot',
        senderBotId: 'b1',
        senderName: '前端研发',
        kind: 'chat',
        content: '[PASS]',
        plan: samplePlan,
      );
      final normalBotReply = BotGroupMessageModel(
        seq: 3,
        id: 'm-reply',
        groupId: 'g1',
        senderType: 'bot',
        senderBotId: 'b1',
        senderName: '前端研发',
        kind: 'chat',
        content: '功能已完成。',
        plan: samplePlan,
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: Scaffold(
            body: SingleChildScrollView(
              child: Column(
                children: [
                  BotGroupMessageCard(
                    message: stageMsg,
                    gatewayConfig: config,
                    namespaceId: 'default',
                    gatewayApi: api,
                    members: members,
                    allMessages: [stageMsg, passMsg, normalBotReply],
                  ),
                  BotGroupMessageCard(
                    message: passMsg,
                    gatewayConfig: config,
                    namespaceId: 'default',
                    gatewayApi: api,
                    members: members,
                    allMessages: [stageMsg, passMsg, normalBotReply],
                  ),
                  BotGroupMessageCard(
                    message: normalBotReply,
                    gatewayConfig: config,
                    namespaceId: 'default',
                    gatewayApi: api,
                    members: members,
                    allMessages: [stageMsg, passMsg, normalBotReply],
                  ),
                ],
              ),
            ),
          ),
        ),
      );

      // 只有 normalBotReply（kind == chat && senderType == bot && != [PASS]）渲染 1 张卡片
      expect(
        find.byKey(const ValueKey('archived-plan-card')),
        findsOneWidget,
      );
      expect(find.text('功能已完成。'), findsOneWidget);
    });
  });
}
