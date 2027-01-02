// ignore_for_file: depend_on_referenced_packages

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rcodex_desktop/gateway/desktop_data.dart';
import 'package:rcodex_desktop/views/desktop_memory.dart';
import 'package:rcodex_desktop/views/desktop_usage.dart';
import 'package:rcodex_desktop/views/memory/memory_v2_models.dart';
import 'package:rcodex_desktop/views/usage/usage_analytics_models.dart';
import 'package:rcodex_desktop/views/usage/usage_tables.dart';
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_http_etag_cache.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

const _localEndpoint = AuthConfig(
  baseUrl: 'http://127.0.0.1:8787',
  username: 'tester',
  token: 'test-token',
);

void main() {
  Widget wrap(Widget child) => MaterialApp(
    theme: rcodexDesktopTheme(Brightness.dark, accent: DesktopAccent.graphite),
    home: Scaffold(body: child),
  );

  testWidgets('DesktopUsage 渲染吸顶顶栏、KPI、2/3+1/3 图表栅格与 5 维排行', (tester) async {
    tester.view.physicalSize = const Size(1440, 960);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    var badgeRequests = 0;
    final requestedPeriods = <String>[];
    final client = MockClient((request) async {
      if (request.url.path.endsWith('/badges')) {
        badgeRequests++;
        return http.Response('{}', 503);
      }
      if (request.url.path == '/console-api/usage-analytics') {
        final period = request.url.queryParameters['period'] ?? '7d';
        requestedPeriods.add(period);
        return http.Response(
          jsonEncode({
            'period': period,
            'generatedAt': '2026-12-11T14:20:00.000Z',
            'lifetimeRawTotalTokens': 12500000,
            'tokenBreakdown': {
              'rawTotalTokens': 2400000,
              'effectiveTotalTokens': 980000,
              'inputTokens': 2000000,
              'cachedInputTokens': 1420000,
              'outputTokens': 400000,
              'reasoningOutputTokens': 120000,
              'cacheHitRate': 71.0,
              'primaryCacheHitRate': 73.5,
              'primaryCachedInputTokens': 1350000,
            },
            'trend': [
              {
                'key': '2026-12-10',
                'label': '12-10',
                'rawTokens': 1100000,
                'effectiveTokens': 420000,
              },
              {
                'key': '2026-12-11',
                'label': '12-11',
                'rawTokens': 1300000,
                'effectiveTokens': 560000,
              },
            ],
            'dailyActivity': [
              {
                'date': '2026-12-11',
                'rawTokens': 1300000,
                'effectiveTokens': 560000,
                'sessionCount': 6,
              },
            ],
            'sourceBreakdown': [
              {
                'id': 'session',
                'label': '对话会话',
                'sessionCount': 6,
                'rawTokens': 2000000,
                'effectiveTokens': 800000,
                'sharePercent': 83.3,
              },
            ],
            'providerBreakdown': [
              {
                'id': 'anthropic',
                'label': 'Anthropic',
                'sessionCount': 6,
                'rawTokens': 2400000,
                'effectiveTokens': 980000,
                'sharePercent': 100.0,
              },
            ],
            'rankings': {
              'models': [
                {
                  'id': 'claude-sonnet-4',
                  'label': 'claude-sonnet-4',
                  'rawTokens': 2400000,
                  'effectiveTokens': 980000,
                },
              ],
            },
            'contextPressure': [
              {
                'sessionId': 's1',
                'title': '架构重构长会话',
                'model': 'claude-sonnet-4',
                'contextTokens': 170000,
                'contextWindow': 200000,
                'pressurePercent': 85,
              },
            ],
            'estimatedCost': {
              'amount': 4.82,
              'tokenBasis': 'tiered_model',
              'pricingSource': 'models.dev',
              'cacheSavedAmount': 3.15,
            },
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });
    addTearDown(client.close);

    final localData = DesktopData(
      _localEndpoint,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );

    await tester.pumpWidget(wrap(DesktopUsage(data: localData)));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.text('用量看板'), findsOneWidget);
    final cards = find.descendant(
      of: find.byType(UsageKpiGrid),
      matching: find.byType(DesktopSurface),
    );
    expect(cards, findsNWidgets(4));
    for (var i = 1; i < 4; i++) {
      expect(tester.getSize(cards.at(i)), tester.getSize(cards.first));
    }
    expect(find.text('用量排行榜'), findsNothing);
    expect(find.text('2.40M'), findsWidgets);
    expect(find.text('12.50M'), findsOneWidget);
    expect(find.text('73.5%'), findsOneWidget);
    expect(find.text(r'$4.82'), findsOneWidget);
    expect(find.text('claude-sonnet-4'), findsWidgets);

    // 切换至「上下文压力」Tab
    await tester.ensureVisible(find.text('上下文压力'));
    await tester.tap(find.text('上下文压力'));
    await tester.pump();
    expect(find.text('架构重构长会话'), findsOneWidget);
    expect(find.text('85%'), findsOneWidget);

    // 切换周期至「30 天」
    await tester.ensureVisible(find.text('30 天'));
    await tester.tap(find.text('30 天'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(requestedPeriods, containsAll(['7d', '30d']));

    await tester.tap(find.text('排行榜'));
    await tester.pumpAndSettle();
    expect(find.text('用量排行榜'), findsOneWidget);
    expect(find.text('同步价格'), findsNothing);
    expect(find.byType(UsageKpiGrid), findsNothing);
    expect(badgeRequests, 0);
    await tester.tap(find.text('成就'));
    await tester.pumpAndSettle();
    expect(find.text('无法加载成就'), findsOneWidget);
    await tester.tap(find.text('重试'));
    await tester.pumpAndSettle();
    expect(badgeRequests, 2);
    await tester.tap(find.text('个人统计'));
    await tester.pumpAndSettle();
    expect(find.byType(UsageKpiGrid), findsOneWidget);
    expect(requestedPeriods, ['7d', '30d']);
  });

  test('UsageAnalyticsController 按发起周期键缓存且 Epoch 防竞态生效', () async {
    final client = MockClient((request) async {
      final period = request.url.queryParameters['period'] ?? '7d';
      if (period == '7d') {
        await Future<void>.delayed(const Duration(milliseconds: 60));
      }
      return http.Response(
        jsonEncode({
          'period': period,
          'trend': [
            {
              'key': 'd1',
              'label': period,
              'rawTokens': period == '7d' ? 100 : 300,
              'effectiveTokens': 50,
            },
          ],
        }),
        200,
        headers: {'content-type': 'application/json'},
      );
    });
    addTearDown(client.close);

    final data = DesktopData(
      _localEndpoint,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );
    final controller = UsageAnalyticsController(data);

    final slow7d = controller.load(UsagePeriod.sevenDays);
    final fast30d = await controller.load(UsagePeriod.thirtyDays);
    final res7d = await slow7d;

    expect(fast30d.fromCurrentEpoch, isTrue);
    expect(res7d.fromCurrentEpoch, isFalse);
    expect(controller.cachedPeriodCount, 2);
    expect(controller.peekCached(UsagePeriod.sevenDays)?.period, '7d');
    expect(controller.peekCached(UsagePeriod.thirtyDays)?.period, '30d');
  });

  testWidgets('DesktopMemory 渲染 5 大治理 Tab、详情抽屉、待审批与梦境整理', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1440, 960);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    var approved = false;
    final client = MockClient((request) async {
      final path = request.url.path;
      if (path == '/memory/v2/status') {
        return http.Response(
          jsonEncode({
            'health': 'healthy',
            'mode': 'hybrid',
            'counts': {
              'active': 1,
              'pendingProposals': approved ? 0 : 1,
              'stale': 1,
              'openConflicts': 0,
              'trash': 0,
              'totalHits': 12,
              'totalReads': 9,
              'adoptionRate': 75,
            },
            'facets': {
              'projects': [
                {'id': 'p1', 'name': 'remote_vibecoding_app'},
              ],
              'groups': [],
            },
            'usageStats': {
              'dayKey': '2026-12-11',
              'findCalls': 8,
              'findAvgLatencyMs': 18,
              'savedRequestsTotal': 4,
              'writeCalls': 2,
              'distillCalls': 1,
              'distillItems': 3,
            },
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (path == '/memory/projects') {
        return http.Response(
          jsonEncode({
            'projects': [
              {'id': 'p1', 'name': 'remote_vibecoding_app'},
            ],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (path == '/memory/v2/entries') {
        return http.Response(
          jsonEncode({
            'totalEstimate': 1,
            'items': [
              {
                'id': 'e1',
                'version': 3,
                'scope': 'project',
                'tier': 'L3_CONSTITUTION',
                'status': 'active',
                'title': '本地 Worker 使用高位环回端口',
                'abstract': '避免占用 8787 固定端口',
                'uri': 'viking://resources/projects/p1/rules/port.md',
                'pinned': true,
                'hitCount': 5,
                'readCount': 4,
              },
            ],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (path == '/memory/v2/entries/e1/content') {
        final level = request.url.queryParameters['level'];
        expect(
          const {'abstract', 'overview', 'full'},
          contains(level),
          reason: '真实 Gateway 仅接受 abstract | overview | full',
        );
        return http.Response(
          jsonEncode({'content': 'L2 完整规则正文：默认使用 ephemeral loopback port。'}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (path == '/memory/v2/proposals') {
        final st = request.url.queryParameters['status'];
        expect(st, isNot('pending'), reason: '真实 Gateway 状态枚举为 pending_approval');
        return http.Response(
          jsonEncode({
            'items': [
              {
                'id': 'prop1',
                'targetType': 'project_constitution',
                'status': approved ? 'approved' : 'pending_approval',
                'title': '新增 1:1 复刻验收规范',
                'rationale': '确保全层级页面对齐 Console',
                'diff': {
                  'beforeText': '',
                  'afterText': '所有二级抽屉与图表均需通过视觉复审。',
                  'beforeHash': 'abc123',
                },
                'evidence': {'sourceBotId': '水牛'},
                'rollbackToken': approved ? 'rbt-1' : null,
              },
            ],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (path == '/memory/v2/proposals/prop1/decision') {
        approved = true;
        return http.Response('{"ok":true}', 200);
      }
      if (path == '/memory/v2/dream/overview') {
        return http.Response(
          jsonEncode({
            'runtime': {'running': false},
            'kpi': {
              'totalRuns': 4,
              'totalMergedClusters': 7,
              'totalWriteTimeDeduped': 5,
              'rollbackCount30d': 0,
            },
            'dailyTrend': [
              {'date': '2026-12-11', 'mergedClusters': 2, 'runs': 15},
            ],
            'recentRuns': [
              {
                'runId': 'run1',
                'trigger': 'manual',
                'status': 'completed',
                'scannedCount': 15,
                'mergedClusters': 2,
                'rolledBack': false,
              },
            ],
          }),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response('{}', 200);
    });
    addTearDown(client.close);

    final data = DesktopData(
      _localEndpoint,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );

    await tester.pumpWidget(wrap(DesktopMemory(data: data)));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.text('记忆共治中心'), findsOneWidget);
    expect(find.text('记忆引擎已连接'), findsOneWidget);
    expect(find.text('全部生效记忆'), findsOneWidget);
    expect(find.text('本地 Worker 使用高位环回端口'), findsOneWidget);
    // 确保彻底移除错误的 L1/L2/L3 列表筛选
    expect(find.text('全部层级'), findsNothing);

    // 点击条目打开 520px 右侧浮层详情抽屉（默认 L1 概览）
    await tester.tap(find.text('本地 Worker 使用高位环回端口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('L1 概览'), findsOneWidget);
    expect(find.text('晋升规范 ↗'), findsOneWidget);
    await tester.tap(find.byTooltip('关闭'));
    await tester.pump();

    // 切换左侧导航栏至「待审晋升」并批准提案
    await tester.tap(find.text('待审晋升').first);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('新增 1:1 复刻验收规范'), findsOneWidget);

    await tester.tap(find.text('批准生效'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(approved, isTrue);

    // 切换左侧导航栏至「记忆整理」Tab
    await tester.tap(find.text('记忆整理'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('整理设置'), findsOneWidget);
    expect(find.text('立即整理'), findsOneWidget);
    await tester.pump(const Duration(seconds: 4));
  });

  test('MemoryV2Client 对齐 L0/L1/L2 级别映射与 Dream 策略边界', () async {
    final requestedLevels = <String?>[];
    Map<String, dynamic>? dreamPayload;
    final client = MockClient((request) async {
      if (request.url.path == '/memory/v2/entries/e1/content') {
        requestedLevels.add(request.url.queryParameters['level']);
        return http.Response('{"content":"ok"}', 200);
      }
      if (request.url.path == '/memory/v2/dream/config') {
        expect(request.method, 'PATCH');
        dreamPayload = jsonDecode(request.body) as Map<String, dynamic>;
        return http.Response('{}', 200);
      }
      return http.Response('{}', 200);
    });
    addTearDown(client.close);

    final data = DesktopData(
      _localEndpoint,
      api: GatewayApi(environment: _TestEnvironment(client)),
    );
    final api = MemoryV2Client(data);
    await api.fetchEntryContent('e1', level: 'L0');
    await api.fetchEntryContent('e1', level: 'L1');
    await api.fetchEntryContent('e1', level: 'L2');
    await api.fetchEntryContent('e1', level: 'L3');
    expect(requestedLevels, ['abstract', 'overview', 'full', 'full']);

    const defaults = DreamConfigModel();
    expect(defaults.cron, '03:00');
    expect(defaults.maxCandidatesPerRun, 12);

    await api.updateDreamConfig(
      enabled: true,
      cron: '0 3 * * *',
      similarityThreshold: 0.50,
      maxCandidatesPerRun: 99,
      autoMergeHighConfidence: true,
    );
    expect(dreamPayload?['scheduleTime'], '03:00');
    expect(dreamPayload?['autoMergeMin'], 0.70);
    expect(dreamPayload?['maxClustersPerRun'], 32);

    final status = MemoryGovernanceStatusModel.fromJson({
      'health': 'healthy',
      'counts': {'active': 4, 'pendingApprovals': 2, 'trash': 1},
      'facets': {
        'bots': [
          {'id': 'b1', 'name': '铁血战马'},
        ],
      },
    });
    expect(status.totalEntries, 4);
    expect(status.pendingProposals, 2);
    expect(status.forgottenEntries, 1);
    expect(status.botFacets.single.id, 'b1');
  });
}

final class _TestEnvironment extends GatewayApiEnvironment {
  _TestEnvironment(this.httpClient);

  @override
  final http.Client httpClient;

  @override
  final etagCache = GatewayHttpEtagCache();
}
