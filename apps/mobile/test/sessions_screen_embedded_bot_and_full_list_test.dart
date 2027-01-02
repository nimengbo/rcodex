import 'dart:io';
import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'package:remote_vibecoding_mobile/models/runtime_model_catalog.dart';
import 'package:remote_vibecoding_mobile/models/taskbot.dart';
import 'package:remote_vibecoding_mobile/screens/botgroup_detail_screen.dart';
import 'package:remote_vibecoding_mobile/screens/taskbot_detail_screen.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_tokens.dart';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_drawer_tile.dart';
import 'package:remote_vibecoding_mobile/widgets/drawer_category_tabs.dart';
import 'package:remote_vibecoding_mobile/widgets/taskbots/taskbot_drawer_tile.dart';
import 'session_screen_sources.dart';

void main() {
  const config = AuthConfig(
    baseUrl: 'http://127.0.0.1:8787',
    username: 'tester',
    token: 'test-token',
  );

  TaskBotModel buildBot(String id, String name) => TaskBotModel.fromJson({
    'id': id,
    'name': name,
    'description': '助手描述',
    'avatar': {'mascot': 'orca', 'accessory': 'hardhat', 'palette': 'ocean'},
    'provider': 'codex',
    'model': 'gpt-5.4',
    'stats': {'totalTasks': 0, 'activeTasks': 0, 'awaitingConfirmation': 0},
  });

  BotGroupModel buildGroup(String id, String name) => BotGroupModel.fromJson({
    'id': id,
    'name': name,
    'description': '协作群',
    'members': const [],
    'stats': {'messageCount': 0, 'latestSeq': 0},
  });

  testWidgets('TaskBotDetailScreen 内嵌态显示菜单按钮并支持切换 bot 重载', (tester) async {
    final fetchedBotIds = <String>[];
    var openedDrawerCount = 0;
    var activeBot = buildBot('bot-a', '小助手 A');
    VoidCallback? openListCallback = () => openedDrawerCount += 1;

    Future<TaskBotPrimaryChatView> fakeFetch(String botId) async {
      fetchedBotIds.add(botId);
      return TaskBotPrimaryChatView.fromJson({
        'bot': {'id': botId, 'name': botId == 'bot-a' ? '小助手 A' : '小助手 B'},
        'thread': {
          'id': 'primary',
          'botId': botId,
          'title': botId,
          'status': 'idle',
          'messages': const [],
        },
        'messagePage': {'hasMore': false},
        'tasks': const [],
        'shouldPoll': false,
      });
    }

    late StateSetter refresh;
    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: StatefulBuilder(
          builder: (context, setState) {
            refresh = setState;
            return TaskBotDetailScreen(
              config: config,
              bot: activeBot,
              fetchChat: fakeFetch,
              loadModelCatalog: ({bool forceRefresh = false}) async =>
                  const RuntimeModelCatalogModel(providers: []),
              onOpenSessionList: openListCallback,
            );
          },
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(fetchedBotIds, ['bot-a']);
    final menuBtn = find.byKey(const ValueKey('taskbot-open-drawer-button'));
    expect(menuBtn, findsOneWidget);
    await tester.tap(menuBtn);
    expect(openedDrawerCount, 1);

    refresh(() {
      activeBot = buildBot('bot-b', '小助手 B');
    });
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(fetchedBotIds, ['bot-a', 'bot-b']);

    refresh(() {
      openListCallback = null;
    });
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(menuBtn, findsNothing);
  });

  testWidgets('BotGroupDetailScreen 内嵌态显示菜单按钮并支持切换群聊重载', (tester) async {
    final loadedGroupIds = <String>[];
    var openedDrawerCount = 0;
    var activeGroup = buildGroup('group-a', '协作群 A');
    VoidCallback? openListCallback = () => openedDrawerCount += 1;

    late StateSetter refresh;
    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: StatefulBuilder(
          builder: (context, setState) {
            refresh = setState;
            final currentGroup = activeGroup;
            return BotGroupDetailScreen(
              config: config,
              initialGroup: currentGroup,
              fetchTimeline: ({int? beforeSeq, int? afterSeq}) async {
                loadedGroupIds.add(currentGroup.id);
                return BotGroupTimelineResponse(
                  group: currentGroup,
                  messages: const [],
                  liveActivities: const [],
                  latestSeq: 0,
                  hasMore: false,
                );
              },
              onOpenSessionList: openListCallback,
            );
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(loadedGroupIds, contains('group-a'));
    final menuBtn = find.byKey(const ValueKey('botgroup-open-drawer-button'));
    expect(menuBtn, findsOneWidget);
    await tester.tap(menuBtn);
    expect(openedDrawerCount, 1);

    refresh(() {
      activeGroup = buildGroup('group-b', '协作群 B');
    });
    await tester.pumpAndSettle();
    expect(loadedGroupIds, contains('group-b'));

    refresh(() {
      openListCallback = null;
    });
    await tester.pumpAndSettle();
    expect(menuBtn, findsNothing);
  });

  testWidgets('侧栏 TaskBotDrawerTile 与 BotGroupDrawerTile 支持选中高亮语义', (
    tester,
  ) async {
    final bot = buildBot('bot-1', '测试助手');
    final group = buildGroup('group-1', '测试群');

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: Scaffold(
          body: Column(
            children: [
              TaskBotDrawerTile(bot: bot, selected: true, onOpen: () {}),
              BotGroupDrawerTile(group: group, selected: true, onOpen: () {}),
            ],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    final botSemantics = tester.getSemantics(
      find.byKey(const ValueKey('drawer-taskbot-tile-bot-1')),
    );
    final groupSemantics = tester.getSemantics(
      find.byKey(const ValueKey('drawer-botgroup-tile-group-1')),
    );
    expect(botSemantics.flagsCollection.isSelected, Tristate.isTrue);
    expect(groupSemantics.flagsCollection.isSelected, Tristate.isTrue);
  });

  testWidgets('304dp 窄抽屉下侧栏 Tab 高度 44dp、群列表行高 >=55dp 且亮暗主题角标切边无溢出', (
    tester,
  ) async {
    final twoMemberBusyGroup = BotGroupModel.fromJson({
      'id': 'group-busy',
      'name': '超长名字的移动端设计协作群验证行高与窄屏不溢出',
      'members': [
        {'botId': 'm1', 'name': 'PM', 'role': 'lead'},
        {'botId': 'm2', 'name': 'UI', 'role': 'specialist'},
      ],
      'stats': {
        'activeWorkerCount': 1,
        'activeWorkerSummary': '正在整理设计规范并核对详情布局间距',
      },
    });
    final attentionGroup = BotGroupModel.fromJson({
      'id': 'group-att',
      'name': '待拍板群',
      'members': [
        {'botId': 'm1', 'name': 'PM', 'role': 'lead'},
      ],
      'stats': {'pendingAsk': true, 'pendingAskQuestion': '确认侧栏高度定稿？'},
    });

    for (final theme in [
      AppThemeFactory.warmPaper(),
      AppThemeFactory.warmCharcoal(),
    ]) {
      await tester.pumpWidget(
        MaterialApp(
          theme: theme,
          home: Scaffold(
            body: SizedBox(
              width: 304,
              child: Builder(
                builder: (context) {
                  final tokens = context.appThemeTokens;
                  return Column(
                    children: [
                      Padding(
                        padding: const EdgeInsets.fromLTRB(14, 2, 14, 10),
                        child: DrawerCategoryTabs(
                          activeTab: DrawerCategoryTab.botgroups,
                          sessionsTone: DrawerTabAlertTone.unread,
                          taskBotsTone: DrawerTabAlertTone.running,
                          botGroupsTone: DrawerTabAlertTone.warning,
                          onSelectTab: (_) {},
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                        child: Column(
                          children: [
                            BotGroupDrawerTile(
                              group: twoMemberBusyGroup,
                              selected: true,
                              onOpen: () {},
                            ),
                            BotGroupDrawerTile(
                              group: attentionGroup,
                              selected: false,
                              onOpen: () {},
                            ),
                          ],
                        ),
                      ),
                      Text(
                        '${tokens.primarySoft.toARGB32()}',
                        style: const TextStyle(fontSize: 1),
                      ),
                    ],
                  );
                },
              ),
            ),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 100));

      final trackRect = tester.getRect(
        find.byKey(const ValueKey('drawer-category-tab-track')),
      );
      final thumbRect = tester.getRect(
        find.byKey(const ValueKey('drawer-category-tab-thumb')),
      );
      expect(tester.getSize(find.byType(DrawerCategoryTabs)).height, 44);
      expect(trackRect.height, .5);
      expect(thumbRect.height, 2);
      expect(thumbRect.width, 36);
      expect(thumbRect.bottom, trackRect.bottom);

      final busyTileRect = tester.getRect(
        find.byKey(const ValueKey('drawer-botgroup-tile-group-busy')),
      );
      expect(busyTileRect.height, greaterThanOrEqualTo(55));

      final avatars = tester
          .widgetList<BotGroupAvatarStackBox>(
            find.byType(BotGroupAvatarStackBox),
          )
          .toList(growable: false);
      expect(avatars, hasLength(2));
      expect(avatars[0].size, 38);
      expect(avatars[1].size, 38);
      expect(avatars[0].cutoutColor, isNotNull);
      expect(avatars[1].cutoutColor, isNotNull);
      expect(avatars[0].cutoutColor, isNot(equals(avatars[1].cutoutColor)));
      expect(tester.takeException(), isNull);
    }
  });

  test('SessionsScreen 主壳内嵌 Bot/BotGroup 且侧栏无分页加载按钮', () {
    final source = sessionsSourceCode();

    expect(source, isNot(contains('_SessionPageLoadMoreTrigger')));
    expect(source, isNot(contains('active-session-page-trigger')));
    expect(source, isNot(contains('hidden-session-page-trigger')));
    expect(
      File(
        'lib/features/sessions/state/session_home_selection.dart',
      ).readAsStringSync(),
      contains('TaskBotModel? selectedTaskBot;'),
    );
    expect(
      File(
        'lib/features/sessions/state/session_home_selection.dart',
      ).readAsStringSync(),
      contains('BotGroupModel? selectedBotGroup;'),
    );
    expect(source, contains('activeTaskBot == null'));
    expect(source, contains('activeBotGroup == null'));
    expect(source, contains('onGroupDeleted:'));
  });
}
