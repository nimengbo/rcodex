// ignore_for_file: depend_on_referenced_packages

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_audit.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_header.dart';
import 'package:rcodex_desktop/views/botgroups/botgroup_schedules.dart';
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_http_etag_cache.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

class _Environment extends GatewayApiEnvironment {
  @override
  final etagCache = GatewayHttpEtagCache();
  @override
  final httpClient = MockClient(
    (request) async => http.Response(
      jsonEncode({
        'sessions': [
          {'sessionId': 'first', 'botId': 'dev', 'botName': '开发'},
        ],
        'items': [
          {
            'id': 'task',
            'targetGroupId': 'group',
            'status': 'active',
            'name': '日报',
            'prompt': '汇报',
            'activeRun': {'id': 'run', 'status': 'running'},
          },
        ],
      }),
      200,
      headers: {'content-type': 'application/json; charset=utf-8'},
    ),
  );
}

const _endpoint = AuthConfig(
  baseUrl: 'http://localhost:8787',
  username: 'qa',
  token: 'test',
);
const _group = BotGroupModel(
  id: 'group',
  name: '研发群',
  workspacePath: '/project',
  scheduleSummary: BotGroupScheduleSummaryModel(activeCount: 7),
);

Future<void> _show(
  WidgetTester tester,
  Widget child, {
  double width = 1440,
  Brightness brightness = Brightness.light,
}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = Size(width, 900);
  addTearDown(tester.view.resetDevicePixelRatio);
  addTearDown(tester.view.resetPhysicalSize);
  await tester.pumpWidget(
    MaterialApp(
      theme: rcodexDesktopTheme(brightness, accent: DesktopAccent.graphite),
      home: MediaQuery(
        data: MediaQueryData(size: Size(width, 900), disableAnimations: true),
        child: Scaffold(
          body: Align(alignment: Alignment.centerRight, child: child),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  late GatewayApi api;
  setUp(() {
    final environment = _Environment();
    addTearDown(environment.httpClient.close);
    api = GatewayApi(environment: environment);
  });
  for (final brightness in Brightness.values) {
    testWidgets('S01 审计宽度与阅读底色 $brightness', (tester) async {
      for (final (width, expected) in [
        (1440.0, 1216.0),
        (700.0, 658.0),
        (640.0, 601.6),
        (639.0, 639.0),
      ]) {
        await _show(
          tester,
          DesktopBotGroupSessionsSheet(
            key: ValueKey(width),
            api: api,
            endpoint: _endpoint,
            group: _group,
            liveActivities: const [],
            onClose: () {},
          ),
          width: width,
          brightness: brightness,
        );
        final surface = find
            .descendant(
              of: find.byType(DesktopSheetShell),
              matching: find.byType(DesktopSurface),
            )
            .first;
        expect(tester.getSize(surface).width, closeTo(expected, .01));
        if (width < 768) {
          expect(find.text('Prompt/记忆'), findsNothing);
          await tester.tap(find.text('已完成'));
          await tester.pumpAndSettle();
        }
        final readArea = find
            .ancestor(
              of: find.text('当前筛选条件下暂无事件记录。'),
              matching: find.byType(ColoredBox),
            )
            .first;
        expect(
          tester.widget<ColoredBox>(readArea).color,
          brightness == Brightness.dark
              ? const Color(0xff111113)
              : const Color(0xfff5f4f0),
        );
        if (width >= 768) {
          expect(tester.getSize(readArea).width, expected - 320);
        }
      }
    });
    testWidgets('T01 运行中占位、两组标题、静态标签与单层底栏 $brightness', (tester) async {
      await _show(
        tester,
        DesktopBotGroupSchedulesSheet(
          api: api,
          endpoint: _endpoint,
          group: _group,
          onClose: () {},
        ),
        brightness: brightness,
      );
      final shell = find.byType(DesktopSheetShell);
      final surface = find
          .descendant(of: shell, matching: find.byType(DesktopSurface))
          .first;
      expect(tester.getSize(surface).width, 576);
      expect(find.text('下次执行：—'), findsOneWidget);
      expect(
        tester.getTopLeft(find.byType(DesktopMetaText).first).dx -
            tester.getTopRight(find.text('协作群定时任务')).dx,
        8,
      );
      await tester.tap(find.text('新建定时任务'));
      await tester.pumpAndSettle();
      final fields = find.byType(TextField);
      expect(fields, findsNWidgets(3));
      for (final field in tester.widgetList<TextField>(fields)) {
        expect(field.decoration?.labelText, isNull);
      }
      expect(tester.getSize(fields.first).height, 36);
      expect(tester.getSize(fields.at(1)).height, 36);
      expect(
        tester.getTopLeft(fields.first).dy -
            tester.getBottomLeft(find.text('任务名称')).dy,
        6,
      );
      final submit = find.widgetWithText(DesktopButton, '创建并生效');
      expect(
        tester.getBottomRight(surface) - tester.getBottomRight(submit),
        const Offset(20, 12),
      );
      await tester.tap(find.text('固定间隔'));
      await tester.pumpAndSettle();
      expect(tester.getSize(fields.at(1)).height, 36);
      await tester.enterText(fields.first, '日报');
      await tester.enterText(fields.last, '总结进度');
      await tester.enterText(fields.at(1), '4');
      await tester.pump();
      await tester.tap(submit);
      await tester.pumpAndSettle();
      expect(find.text('间隔须为 5 至 10080 分钟'), findsOneWidget);
      expect(tester.getSize(fields.at(1)).height, 36);
      await tester.enterText(fields.at(1), '5');
      await tester.pump();
      expect(find.text('间隔须为 5 至 10080 分钟'), findsNothing);
    });
  }
  DesktopBotGroupHeader header({
    bool flowOpen = false,
    List<BotGroupLiveActivityModel> activities = const [],
  }) {
    void noop() {}
    return DesktopBotGroupHeader(
      group: _group,
      endpoint: _endpoint,
      liveActivities: activities,
      flowOpen: flowOpen,
      processExpanded: false,
      onToggleFlow: noop,
      onToggleProcessExpanded: noop,
      onOpenSessions: noop,
      onOpenGit: noop,
      onOpenFiles: noop,
      onOpenSchedules: noop,
      onOpenSettings: noop,
      onSelectLiveBot: (_) {},
      onMentionMember: (_) {},
    );
  }

  testWidgets('交互流按钮空闲时无圆点，待审批时显示警示圆点', (tester) async {
    await _show(tester, header());
    final trigger = find.byTooltip('查看最近协作交互流');
    final dot = find.descendant(
      of: trigger,
      matching: find.byType(GroupPulseDot),
    );
    expect(
      find.descendant(of: trigger, matching: find.text('交互流')),
      findsOneWidget,
    );
    expect(dot, findsNothing);
    await _show(
      tester,
      header(
        activities: const [
          BotGroupLiveActivityModel(
            botId: 'dev',
            botName: '开发',
            status: 'waiting_approval',
            label: '待审批',
          ),
        ],
      ),
    );
    expect(find.text('交互流 · 1'), findsOneWidget);
    expect(tester.widget<GroupPulseDot>(dot).tone, DesktopTone.warning);
  });

  testWidgets('极窄顶栏在更多菜单中显示收起交互流', (tester) async {
    await _show(tester, header(flowOpen: true), width: 400);
    await tester.tap(find.byTooltip('更多操作'));
    await tester.pumpAndSettle();
    expect(find.text('收起交互流'), findsOneWidget);
    expect(find.text('对话'), findsNothing);
  });

  testWidgets('H01 窄屏菜单五项图标、顺序与紧凑行高', (tester) async {
    await _show(tester, header(), width: 900);
    await tester.tap(find.byTooltip('更多操作'));
    await tester.pumpAndSettle();
    final items = find.byType(PopupMenuItem<DesktopHeaderAction>);
    expect(items, findsNWidgets(5));
    final icons = tester.widgetList<DesktopIcon>(
      find.descendant(of: items, matching: find.byType(DesktopIcon)),
    );
    expect(icons.map((icon) => icon.glyph), [
      DesktopGlyph.messageSquareText,
      DesktopGlyph.listChevronsUpDown,
      DesktopGlyph.gitBranch,
      DesktopGlyph.calendarClock,
      DesktopGlyph.settings,
    ]);
    expect(icons.every((icon) => icon.size == 14), isTrue);
    for (var index = 0; index < 5; index++) {
      expect(tester.getSize(items.at(index)).height, 32);
    }
    expect(
      find.descendant(of: items.at(3), matching: find.text('7')),
      findsOneWidget,
    );
  });
}
