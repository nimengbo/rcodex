import 'package:remote_vibecoding_mobile/widgets/side_chat_icon.dart';
import 'package:flutter/material.dart';
import 'package:remote_vibecoding_mobile/features/side_chat/sheet.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/features/task_board/board_view.dart';
import 'package:remote_vibecoding_mobile/features/task_board/directory.dart';
import 'package:remote_vibecoding_mobile/features/style_packs/store.dart';
import 'package:remote_vibecoding_mobile/features/style_packs/picker.dart';
import 'package:remote_vibecoding_mobile/features/sessions/ui/request_sheet.dart';
import 'package:remote_vibecoding_mobile/widgets/app_floating_app_bar.dart';
import 'package:remote_vibecoding_mobile/widgets/taskbots/taskbot_avatar.dart';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_drawer_tile.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'mobile_side_chat_receipts_test.dart' show network, response;

void main() {
  Future<void> mount(
    WidgetTester t,
    Widget child, {
    bool dark = false,
    double scale = 1,
  }) async {
    t.view.physicalSize = const Size(320, 640);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    await t.pumpWidget(
      MaterialApp(
        theme: dark
            ? AppThemeFactory.warmCharcoal()
            : AppThemeFactory.warmPaper(),
        builder: (ctx, w) => MediaQuery(
          data: MediaQuery.of(ctx).copyWith(
            disableAnimations: true,
            textScaler: TextScaler.linear(scale),
          ),
          child: w!,
        ),
        home: Scaffold(body: child),
      ),
    );
  }

  void expectBareFocus(WidgetTester t) {
    final field = t.widget<InputDecorator>(
      find.descendant(
        of: find.byType(TextField),
        matching: find.byType(InputDecorator),
      ),
    );
    expect(field.isFocused, isTrue);
    final d = field.decoration;
    expect(d.focusedBorder, InputBorder.none);
    expect(d.enabledBorder, InputBorder.none);
    expect(d.filled, isFalse);
    expect(d.constraints, const BoxConstraints());
    expect(t.takeException(), isNull);
  }

  testWidgets('暖纸主题旁聊聚焦时只保留输入舱外框', (t) async {
    final hub = SideHub();
    addTearDown(hub.dispose);
    final net = network(
      (_) async => response({
        'thread': {'sideChatId': 'a', 'turns': []},
      }),
    );
    await mount(
      t,
      Builder(
        builder: (ctx) => SideButton(
          hub,
          () => hub.open(
            ctx,
            net,
            {'scopeType': 'botgroup', 'scopeId': 'g'},
            {'b': '成员'},
            (_) {},
          ),
        ),
      ),
    );
    await t.tap(find.byType(SideChatIcon));
    await t.pumpAndSettle();
    await t.tap(find.byType(TextField));
    await t.pumpAndSettle();
    expectBareFocus(t);
  });

  for (final dark in [false, true]) {
    testWidgets('旁聊成员切换标题与外沿留白，长角色名可切换 dark=$dark', (t) async {
      final hub = SideHub();
      addTearDown(hub.dispose);
      final net = network(
        (_) async => response({
          'thread': {'sideChatId': 'a', 'turns': []},
        }),
      );
      const name = '资深前端研发工程师 · Frontend';
      await mount(
        t,
        Builder(
          builder: (ctx) => SideButton(
            hub,
            () => hub.open(
              ctx,
              net,
              {'scopeType': 'botgroup', 'scopeId': 'g'},
              {'a': name, 'b': '产品经理'},
              (_) {},
              roles: {'a': '移动端工程与组件开发', 'b': '产品规划'},
            ),
          ),
        ),
        dark: dark,
        scale: dark ? 1.6 : 1,
      );
      await t.tap(find.byType(SideChatIcon));
      await t.pumpAndSettle();
      final title = find.text('旁聊');
      final trigger = find
          .ancestor(of: title, matching: find.byType(InkWell))
          .first;
      final box = t.getRect(trigger);
      expect(box.height, greaterThanOrEqualTo(44));
      expect(t.getRect(title).left - box.left, greaterThanOrEqualTo(10));
      final member = find.descendant(
        of: trigger,
        matching: find.textContaining(name),
      );
      expect(box.bottom - t.getRect(member).bottom, greaterThanOrEqualTo(4));
      await t.tap(title);
      await t.pumpAndSettle();
      expect(find.text('选择询问成员'), findsOneWidget);
      await t.tap(find.text('产品规划'));
      await t.pumpAndSettle();
      expect(hub.target, 'b');
      expect(t.takeException(), isNull);
    });
  }

  testWidgets('群检索聚焦描边、非空清除键与清空后列表恢复', (t) async {
    final groups = [
      for (final id in ['a', 'b'])
        BotGroupModel.fromJson({'id': id, 'name': '协作组$id'}),
    ];
    await mount(
      t,
      GroupDirectory(
        net: network((_) async => response({'ok': true})),
        groups: groups,
        active: true,
        open: () async {},
        builder: (list, _, _) => Text('groups=${list.length}'),
      ),
    );
    expect(
      t.getSize(find.byKey(const ValueKey('drawer-task-board'))).height,
      44,
    );
    expect(t.getSize(find.byTooltip('搜索协作群')), const Size.square(44));
    expect(find.byType(TextField), findsNothing);
    await t.tap(find.byTooltip('搜索协作群'));
    await t.pumpAndSettle();
    expect(find.byTooltip('清空'), findsNothing);
    final capsule = find.byWidgetPredicate(
      (w) =>
          w is Container &&
          w.constraints?.maxHeight == 36 &&
          w.decoration is BoxDecoration &&
          (w.decoration as BoxDecoration).border?.top.width == 1.5,
    );
    expect(capsule, findsOneWidget);
    expectBareFocus(t);
    final text = t.getRect(find.byType(EditableText));
    final outer = t.getRect(capsule);
    expect(text.center.dy, closeTo(outer.center.dy, 1));
    expect(text.height, lessThanOrEqualTo(outer.height));
    await t.enterText(find.byType(TextField), 'a');
    await t.pump();
    expect(find.text('groups=1'), findsOneWidget);
    expect(t.getSize(find.byTooltip('清空')), const Size.square(44));
    await t.tap(find.byTooltip('清空'));
    await t.pumpAndSettle();
    expect(find.text('groups=2'), findsOneWidget);
    expect(find.byTooltip('清空'), findsNothing);
    FocusManager.instance.primaryFocus?.unfocus();
    await t.pumpAndSettle();
    expect(capsule, findsNothing);
  });
  for (final single in [false, true]) {
    testWidgets('窄屏任务看板与步骤跳转 single=$single', (t) async {
      final net = network(
        (_) async => response({
          'ok': true,
          'groups': [
            {'groupId': 'g', 'name': '产品组'},
            {'groupId': 'b', 'name': '测试组'},
          ],
          'tasks': [
            {
              'id': 'x',
              'groupId': 'g',
              'groupName': '产品组',
              'title': '验证进度',
              'effectiveStatus': 'running',
              'owner': {'botId': 'a', 'name': '成员'},
              'rootSeq': 1,
              'latestSeq': 4,
              'steps': [
                {
                  'state': 'done',
                  'botId': 'a',
                  'name': '成员',
                  'seq': 3,
                  'artifact': '说明.md',
                  'summary': '已提交',
                },
              ],
            },
          ],
        }),
      );
      int? target;
      await mount(
        t,
        Builder(
          builder: (ctx) => IconButton(
            icon: const Icon(Icons.add),
            onPressed: () async {
              target = (await openBoard(
                ctx,
                net,
                group: single ? 'g' : null,
              ))?.target;
            },
          ),
        ),
        dark: single,
      );
      await t.tap(find.byIcon(Icons.add));
      await t.pumpAndSettle();
      expect(
        find.byType(AppFloatingAppBar),
        single ? findsNothing : findsOneWidget,
      );
      if (single) {
        final global = find.byTooltip('全局看板');
        expect(t.getSize(global), const Size.square(44));
        expect(find.byIcon(Icons.open_in_new_rounded), findsOneWidget);
      }
      expect(find.byType(TaskBotAvatar), findsOneWidget);
      await t.tap(find.text('验证进度'));
      await t.pumpAndSettle();
      expect(find.text('推进记录'), findsOneWidget);
      await t.tap(find.text('说明.md'));
      await t.pumpAndSettle();
      expect(target, 3);
      expect(t.takeException(), isNull);
    });
  }
  testWidgets('窄屏风格包全屏预览与双区网格', (t) async {
    final store = StylePacks();
    store.packs = [
      ...store.packs,
      {'id': 'me', 'name': '我的主题'},
    ];
    await mount(
      t,
      StylePickerRow(store: store, accent: const SizedBox()),
      dark: true,
    );
    await t.tap(find.text('界面风格包'));
    await t.pumpAndSettle();
    expect(find.byType(AppFloatingAppBar), findsOneWidget);
    expect(find.text('帮我看下接口'), findsOneWidget);
    expect(find.text('官方预设'), findsOneWidget);
    await t.drag(find.byType(CustomScrollView).last, const Offset(0, -360));
    await t.pumpAndSettle();
    expect(find.text('已同步自定义'), findsOneWidget);
    expect(t.takeException(), isNull);
  });
  testWidgets('群快切隐藏空闲标签，发起需求展开真实群头像', (t) async {
    final groups = [
      for (final id in ['a', 'b'])
        BotGroupModel.fromJson({
          'id': id,
          'name': '协作组$id',
          'members': [
            {'botId': 'u', 'name': '成员'},
          ],
        }),
    ];
    await mount(
      t,
      Builder(
        builder: (ctx) => Column(
          children: [
            IconButton(
              icon: const Icon(Icons.add),
              onPressed: () => showRequestSheet(ctx, [], groups),
            ),
            IconButton(
              icon: const Icon(Icons.group),
              onPressed: () => switchGroup(ctx, groups, 'a', () {}, (_) {}),
            ),
          ],
        ),
      ),
    );
    await t.tap(find.byIcon(Icons.group));
    await t.pumpAndSettle();
    expect(find.text('空闲'), findsNothing);
    expect(find.byType(BotGroupAvatarStackBox), findsNWidgets(2));
    final top = find.byTooltip('回到顶部');
    expect(t.getSize(top), const Size.square(44));
    expect(find.byIcon(Icons.vertical_align_top_rounded), findsOneWidget);
    await t.tap(top);
    await t.pumpAndSettle();
    await t.tap(find.byIcon(Icons.add));
    await t.pumpAndSettle();
    await t.tap(find.text('拉协作群协同'));
    await t.pumpAndSettle();
    expect(find.byType(BotGroupAvatarStackBox), findsWidgets);
    expect(t.takeException(), isNull);
  });
}
