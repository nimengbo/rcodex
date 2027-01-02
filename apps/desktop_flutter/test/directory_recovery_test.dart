// 当前桌面 app 通过 rcodex_protocol 间接提供测试 HTTP 客户端，根 pubspec 已冻结。
// ignore_for_file: depend_on_referenced_packages

import 'dart:async';
import 'package:rcodex_desktop/views/botgroups/botgroup_settings.dart';
import 'package:rcodex_desktop/gateway/desktop_realtime.dart';
import 'package:rcodex_desktop/gateway/desktop_session_approvals.dart';
import 'package:rcodex_desktop/views/desktop_sessions_view.dart';
import 'package:rcodex_desktop/views/sessions/session_create_draft.dart';
import 'package:rcodex_desktop/views/desktop_botgroups_view.dart';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rcodex_desktop/gateway/desktop_data.dart';
import 'package:rcodex_desktop/views/desktop_taskbots_view.dart';
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_http_etag_cache.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

const _config = AuthConfig(
  baseUrl: 'http://127.0.0.1:8787',
  username: 'tester',
  token: 'token',
);

final class _TestEnvironment extends GatewayApiEnvironment {
  _TestEnvironment(this.httpClient);

  @override
  final http.Client httpClient;

  @override
  final etagCache = GatewayHttpEtagCache();
}

void main() {
  for (final path in ['/sessions', '/taskbots', '/botgroups']) {
    for (final populated in [true, false]) {
      testWidgets('$path 有记录=$populated 收起仍可恢复，加载失败重试后才显示空态并可操作', (
        tester,
      ) async {
        tester.view.physicalSize = const Size(1024, 768);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final gate = Completer<void>();
        var attempts = 0;
        var market = false;
        var launcherConsumed = 0;
        String? selected;
        final rows = [
          if (populated)
            for (final id in ['a', 'b'])
              {
                'id': id,
                'title': '条目$id',
                'name': '条目$id',
                'enabled': true,
                'status': 'idle',
                'canResume': true,
                'visibleInSessionList': true,
                'createdAt': '2026-12-31T02:00:00Z',
                'updatedAt': '2026-12-31T02:00:00Z',
              },
        ];
        final client = MockClient((req) async {
          final list = req.url.path == path;
          if (list) {
            attempts++;
            await gate.future;
          }
          final response = switch (req.url.path) {
            '/sessions' => {
              'items': rows,
              'hasMore': populated,
              if (populated) 'nextCursor': 'next',
            },
            '/botgroups' => {'groups': rows},
            '/taskbots' => {'bots': rows},
            _ => {},
          };
          return http.Response(
            jsonEncode(response),
            list &&
                    (attempts == 1 ||
                        req.url.queryParameters.containsKey("cursor"))
                ? 503
                : 200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        });
        addTearDown(client.close);
        final data = DesktopData(
          _config,
          api: GatewayApi(environment: _TestEnvironment(client)),
        );
        final realtime = DesktopRealtimeClient(_config);
        addTearDown(realtime.dispose);
        final approvals = DesktopSessionApprovals(data, realtime, (_) {});
        addTearDown(approvals.dispose);
        var collapsed = true;
        await tester.pumpWidget(
          MaterialApp(
            theme: rcodexDesktopTheme(Brightness.light),
            home: Scaffold(
              body: StatefulBuilder(
                builder: (_, update) {
                  void toggle() => update(() => collapsed = !collapsed);
                  return switch (path) {
                    '/sessions' => DesktopSessionsView(
                      data: data,
                      foreground: false,
                      onInspect: (_) {},
                      onSelect: (e) {
                        selected = e?.id;
                      },
                      approvals: approvals,
                      windowWidth: 1024,
                      directoryCollapsed: collapsed,
                      onToggleDirectory: toggle,
                    ),
                    '/taskbots' => DesktopTaskBotsView(
                      data: data,
                      launcherBotId: populated ? 'b' : null,
                      onLauncherBotOpened: () => launcherConsumed++,
                      foreground: false,
                      onInspect: (_) {},
                      onSelect: (e) {
                        selected = e?.id;
                      },
                      onOpenMarketplace: () => market = true,
                      directoryCollapsed: collapsed,
                      onToggleDirectory: toggle,
                    ),
                    _ => DesktopBotGroupsView(
                      data: data,
                      foreground: false,
                      onInspect: (_) {},
                      onSelect: (e) {
                        selected = e?.id;
                      },
                      directoryCollapsed: collapsed,
                      onToggleDirectory: toggle,
                    ),
                  };
                },
              ),
            ),
          ),
        );
        await tester.pump();
        expect(find.byType(DesktopTrailEmptyStage), findsNothing);
        await tester.tap(
          path == '/botgroups'
              ? find.byTooltip('展开协作群列表')
              : find.byType(DesktopTrailDirectoryToggle),
        );
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(collapsed, isFalse);
        gate.complete();
        await tester.pump();
        await tester.pump();
        expect(find.byType(DesktopTrailEmptyStage), findsNothing);
        await tester.tap(find.text('重新加载'));
        await tester.pumpAndSettle();
        expect(attempts, 2);
        if (populated) {
          if (path == '/taskbots') {
            expect(selected, 'b');
            expect(launcherConsumed, 1);
          }
          final rail = find.byType(DesktopTrailDirectory);
          final search = find.descendant(
            of: rail,
            matching: find.byType(TextField),
          );
          await tester.enterText(search, 'missing');
          await tester.pump();
          await tester.tap(find.text('清除筛选'));
          await tester.pump();
          final target = selected == 'a' ? 'b' : 'a';
          final tile = find.descendant(
            of: rail,
            matching: find.text('条目$target', findRichText: true),
          );
          await tester.tap(tile);
          await tester.pump();
          expect(selected, target);
          if (path == '/sessions') {
            await tester.tap(find.text('下一页'));
            await tester.pump();
            await tester.pump();
            expect(attempts, 3);
            expect(find.text('上一页'), findsNothing);
            expect(tile, findsOneWidget);
            expect(selected, target);
            await tester.pump(const Duration(seconds: 4));
          }
          await tester.pumpWidget(const SizedBox.shrink());
          return;
        }
        if (path == '/sessions') {
          expect(find.byType(DesktopTrailEmptyStage), findsNothing);
          expect(find.byType(SessionCreateDraft), findsOneWidget);
          await tester.tap(find.text('新建会话'));
          await tester.pumpAndSettle();
          expect(
            tester
                .widget<DesktopTabBar>(find.byType(DesktopTabBar))
                .tabs
                .single
                .draft,
            isTrue,
          );
          await tester.enterText(
            find.byKey(const ValueKey('message-input')),
            '关闭后丢弃',
          );
          await tester.tap(
            find.descendant(
              of: find.byType(DesktopTabBar),
              matching: find.byWidgetPredicate(
                (w) => w is DesktopIcon && w.glyph == DesktopGlyph.close,
              ),
            ),
          );
          await tester.pumpAndSettle();
          expect(find.text('关闭后丢弃'), findsNothing);
          await tester.enterText(
            find.byKey(const ValueKey('message-input')),
            '空闲时开始编辑',
          );
          await tester.pumpAndSettle();
          expect(
            tester
                .widget<DesktopTabBar>(find.byType(DesktopTabBar))
                .tabs
                .single
                .draft,
            isTrue,
          );
          expect(find.text('空闲时开始编辑'), findsOneWidget);
          expect(find.byType(SessionCreateDraft), findsOneWidget);
          await tester.pumpWidget(const SizedBox.shrink());
          return;
        }
        expect(find.byType(DesktopTrailEmptyStage), findsOneWidget);
        await tester.tap(
          find.descendant(
            of: find.byType(DesktopTrailEmptyStage),
            matching: find.byType(DesktopButton),
          ),
        );
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        if (path == '/taskbots') {
          expect(market, isTrue);
        } else {
          expect(find.byType(DesktopBotGroupSettingsDrawer), findsOneWidget);
        }
        await tester.pumpWidget(const SizedBox.shrink());
      });
    }
  }
}
