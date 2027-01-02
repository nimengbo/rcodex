import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/leaderboard_board.dart';
import 'package:rcodex_protocol/models/leaderboard_honors.dart';
import 'package:rcodex_protocol/models/leaderboard_settings.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_api_exception.dart';
import 'package:rcodex_protocol/services/gateway_http_etag_cache.dart';
import 'package:remote_vibecoding_mobile/di/app_scope.dart';
import 'package:remote_vibecoding_mobile/features/sessions/state/sessions_drawer_catalog_controller.dart';
import 'package:remote_vibecoding_mobile/features/sessions/state/sessions_shell_controller.dart';
import 'package:remote_vibecoding_mobile/features/usage/leaderboard/data/leaderboard_demo.dart';
import 'package:remote_vibecoding_mobile/features/usage/leaderboard/data/leaderboard_repository.dart';
import 'package:remote_vibecoding_mobile/l10n/app_locale_preset.dart';
import 'package:remote_vibecoding_mobile/l10n/app_text.dart';
import 'package:remote_vibecoding_mobile/models/gateway_namespace.dart';
import 'package:remote_vibecoding_mobile/models/last_active_main_target.dart';
import 'package:remote_vibecoding_mobile/models/taskbot.dart';
import 'package:remote_vibecoding_mobile/models/token_usage_dashboard.dart';
import 'package:remote_vibecoding_mobile/routing/app_router.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_tokens.dart';
import 'package:remote_vibecoding_mobile/widgets/token_usage_drawer_summary.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../support/settings_review.dart';

void main() {
  setUpAll(loadSettingsReviewFonts);
  const cost = ValueKey('drawer-token-cost');
  const trend = ValueKey('drawer-token-trend');
  final card = find.byType(TokenUsageDrawerSummary);

  TokenUsageDashboardModel usage({
    int total = 4280000,
    double? amount = 2.46,
    int points = 12,
  }) => TokenUsageDashboardModel.fromJson({
    'period': 'today',
    'totalTokens': total,
    'comparisonPercent': 58.4,
    if (amount != null) 'estimatedCost': {'currency': 'USD', 'amount': amount},
    'trend': [
      for (var i = 0; i < points; i++)
        {'tokens': total == 0 ? 0 : (i * 7) % 13},
    ],
  });

  Future<void> render(
    WidgetTester tester,
    TokenUsageDashboardModel? data, {
    bool loading = false,
    double scale = 1,
    double width = 300,
    bool dark = false,
    VoidCallback? tap,
    int? leaderboardRank,
    bool showLeaderboardEntry = true,
    VoidCallback? onLeaderboardTap,
    Locale? locale,
    GlobalKey? review,
  }) async {
    final theme = dark
        ? AppThemeFactory.warmCharcoal()
        : AppThemeFactory.warmPaper();
    await tester.pumpWidget(
      MaterialApp(
        locale: locale,
        theme: theme,
        home: Scaffold(
          body: MediaQuery(
            data: MediaQueryData(textScaler: TextScaler.linear(scale)),
            child: RepaintBoundary(
              key: review,
              child: ColoredBox(
                color: theme.scaffoldBackgroundColor,
                child: SizedBox(
                  width: width,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(14, 4, 14, 8),
                    child: TokenUsageDrawerSummary(
                      data: data,
                      loading: loading,
                      onTap: tap ?? () {},
                      leaderboardRank: leaderboardRank,
                      showLeaderboardEntry: showLeaderboardEntry,
                      onLeaderboardTap: onLeaderboardTap,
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

  for (final dark in [false, true]) {
    testWidgets('用量卡双行、趋势和整卡点击 dark=$dark', (tester) async {
      final key = GlobalKey();
      var taps = 0;
      await render(tester, usage(), dark: dark, review: key, tap: () => taps++);
      expect(tester.getSize(card).height, 76);
      expect(find.text('今日用量'), findsOneWidget);
      for (final label in ['今日', '昨日', '本周', '本月']) {
        expect(find.text(label), findsNothing);
      }
      expect(find.text('+58.4%'), findsOneWidget);
      expect(tester.getSize(find.byKey(trend)), const Size(68, 22));
      expect(tester.widget<Text>(find.text('4.28M')).style!.fontSize, 19);
      expect(tester.widget<Text>(find.byKey(cost)).style!.fontSize, 15.5);
      expect(
        tester.getRect(find.byKey(cost)).left,
        greaterThan(tester.getRect(find.text('4.28M')).right),
      );
      await tester.tap(find.byKey(cost));
      expect(taps, 1);
      await tester.pumpAndSettle();
      await captureSettingsReview(
        tester,
        key,
        dark ? 'usage-dark' : 'usage-light',
      );
    });
  }

  testWidgets('无定价和无效金额不报零价，单个趋势点隐藏', (tester) async {
    for (final amount in <double?>[null, double.nan]) {
      await render(tester, usage(amount: amount, points: 1));
      expect(find.text('未定价'), findsOneWidget);
      expect(find.byKey(cost), findsNothing);
      expect(find.byKey(trend), findsNothing);
      expect(tester.getSize(card).height, 76);
    }
  });

  testWidgets('零用量保留真实零金额和趋势基线，隐藏环比，可进入看板', (tester) async {
    var taps = 0;
    await render(tester, usage(total: 0, amount: 0), tap: () => taps++);
    expect(find.text('0'), findsOneWidget);
    expect(find.text(r'$0.00'), findsOneWidget);
    expect(find.text('+58.4%'), findsNothing);
    expect(find.byKey(trend), findsOneWidget);
    expect(tester.getSize(card).height, 76);
    await tester.tap(card);
    expect(taps, 1);
  });

  testWidgets('加载、失败重试、恢复与缓存刷新等高，骨架不持续调度', (tester) async {
    var taps = 0;
    await render(tester, null, loading: true, tap: () => taps++);
    await tester.pumpAndSettle();
    expect(tester.getSize(card).height, 76);
    expect(find.bySemanticsLabel('加载中'), findsOneWidget);
    await tester.tap(card);
    expect(taps, 0);
    await render(tester, null, tap: () => taps++);
    expect(tester.getSize(card).height, 76);
    expect(find.text('--'), findsOneWidget);
    await tester.tap(find.text('点击重试'));
    expect(taps, 1);
    await render(tester, usage(), loading: true);
    expect(find.text(r'$2.46'), findsOneWidget);
    expect(tester.getSize(card).height, 76);
  });

  testWidgets('大字或窄屏隐藏趋势，滚动更新长金额不溢出', (tester) async {
    final key = GlobalKey();
    for (final (width, scale) in [(300.0, 1.3), (300.0, 1.5), (240.0, 1.0)]) {
      for (final amount in [1.25, 1234567.89]) {
        await render(
          tester,
          usage(amount: amount),
          width: width,
          scale: scale,
          review: key,
        );
        await tester.pump(const Duration(milliseconds: 80));
        expect(find.byKey(cost), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(find.byKey(trend), findsNothing);
        final pill = tester.renderObject<RenderParagraph>(find.text('+58.4%'));
        expect(pill.didExceedMaxLines, isFalse);
      }
      expect(find.text(r'$1234567.89'), findsOneWidget);
      if (scale == 1.5) await captureSettingsReview(tester, key, 'usage-large');
    }
  });

  group('排行榜轻量附属入口（Split-Zone）', () {
    const usageZone = ValueKey('drawer-token-usage-zone');
    const leaderboardZone = ValueKey('drawer-leaderboard-entry');
    const dividerKey = ValueKey('drawer-summary-zone-divider');
    const rankPillKey = ValueKey('drawer-leaderboard-rank-pill');

    for (final dark in [false, true]) {
      testWidgets('S1 常规入榜与 Top 3 配色、无框套框及双区独立点击 dark=$dark', (
        tester,
      ) async {
        var usageTaps = 0;
        var leaderboardTaps = 0;
        await render(
          tester,
          usage(),
          dark: dark,
          leaderboardRank: 12,
          tap: () => usageTaps++,
          onLeaderboardTap: () => leaderboardTaps++,
        );
        expect(tester.getSize(card).height, closeTo(118.5, 0.5));
        expect(find.byKey(dividerKey), findsOneWidget);
        expect(find.byKey(leaderboardZone), findsOneWidget);
        expect(find.text('排行榜'), findsOneWidget);
        expect(find.text('今日 #12'), findsOneWidget);
        expect(find.bySemanticsLabel('排行榜，今日排名第 12 名'), findsOneWidget);

        final theme = dark
            ? AppThemeFactory.warmCharcoal()
            : AppThemeFactory.warmPaper();
        final tokens = theme.extension<AppThemeTokens>()!;
        final outer = tester.widget<DecoratedBox>(
          find.descendant(of: card, matching: find.byType(DecoratedBox)).first,
        ).decoration as BoxDecoration;
        expect(outer.color, tokens.surface);
        expect(outer.border?.top.width, dark ? .5 : null);
        final regularPill = tester.widget<Container>(find.byKey(rankPillKey));
        final regularDeco = regularPill.decoration! as BoxDecoration;
        expect(regularDeco.border, isNull);
        expect(
          regularDeco.color,
          dark
              ? Color.lerp(tokens.surface, tokens.brandAccentText, 0.13)
              : tokens.brandAccentSoft,
        );

        // 双区物理隔离：点击上区不触发下区，点击下区不触发上区。
        await tester.tap(find.byKey(usageZone));
        expect(usageTaps, 1);
        expect(leaderboardTaps, 0);
        await tester.tap(find.byKey(leaderboardZone));
        expect(usageTaps, 1);
        expect(leaderboardTaps, 1);

        // Top 3 暖琥珀色阶验证（严禁王冠与边框）。
        await render(
          tester,
          usage(),
          dark: dark,
          leaderboardRank: 2,
          onLeaderboardTap: () {},
        );
        await tester.pumpAndSettle();
        expect(find.text('今日 #2'), findsOneWidget);
        final top3Pill = tester.widget<Container>(find.byKey(rankPillKey));
        final top3Deco = top3Pill.decoration! as BoxDecoration;
        expect(top3Deco.border, isNull);
        expect(
          top3Deco.color,
          dark
              ? Color.alphaBlend(
                  tokens.warning.withValues(alpha: 0.16),
                  tokens.surface,
                )
              : tokens.warning.withValues(alpha: 0.12),
        );
      });
    }

    testWidgets('S2~S6 无排名与用量失败态下双区独立可用', (tester) async {
      var usageRetries = 0;
      var leaderboardTaps = 0;
      await render(
        tester,
        null,
        loading: false,
        leaderboardRank: null,
        tap: () => usageRetries++,
        onLeaderboardTap: () => leaderboardTaps++,
      );
      expect(find.byKey(leaderboardZone), findsOneWidget);
      expect(find.byKey(rankPillKey), findsNothing);
      expect(find.bySemanticsLabel('排行榜'), findsOneWidget);

      await tester.tap(find.text('点击重试'));
      expect(usageRetries, 1);
      expect(leaderboardTaps, 0);

      await tester.tap(find.byKey(leaderboardZone));
      expect(usageRetries, 1);
      expect(leaderboardTaps, 1);
    });

    testWidgets('S7 初始命中 404 负缓存隐藏分隔线与 Zone B', (tester) async {
      await render(
        tester,
        usage(),
        showLeaderboardEntry: false,
        onLeaderboardTap: () {},
      );
      expect(find.byKey(dividerKey), findsNothing);
      expect(find.byKey(leaderboardZone), findsNothing);
      expect(tester.getSize(card).height, 76);
    });

    testWidgets('窄宽 (<220dp) 与 1.5x 大字号自动收敛为紧凑 #N 且零溢出', (tester) async {
      for (final (width, scale) in [(220.0, 1.0), (300.0, 1.5)]) {
        await render(
          tester,
          usage(),
          width: width,
          scale: scale,
          leaderboardRank: 128,
          onLeaderboardTap: () {},
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(find.text('#128'), findsOneWidget);
        expect(find.text('今日 #128'), findsNothing);
      }
    });

    testWidgets('英文模式文案与无障碍标签零中文残留', (tester) async {
      AppText.setLocalePreset(AppLocalePreset.en);
      addTearDown(() => AppText.setLocalePreset(AppLocalePreset.zh));

      await render(
        tester,
        usage(),
        locale: const Locale('en'),
        leaderboardRank: 7,
        onLeaderboardTap: () {},
      );
      await tester.pumpAndSettle();
      expect(find.text('Leaderboard'), findsOneWidget);
      expect(find.text('Today #7'), findsOneWidget);
      expect(find.text('排行榜'), findsNothing);
      expect(find.bySemanticsLabel("Leaderboard, today's rank 7"), findsOneWidget);
    });

    test('控制器：严禁外显 simulatedRank、404 滞回防 CLS 与失效广播立即清零', () async {
      var unsupported = false;
      LeaderboardBoardModel? cachedBoard;
      final invalidations =
          StreamController<LeaderboardInvalidationEvent>.broadcast();
      addTearDown(invalidations.close);

      final demoBoard = LeaderboardDemoFixtures.board(
        period: LeaderboardPeriod.today,
      );
      final demoMe = demoBoard.me!;

      LeaderboardBoardModel makeBoard({
        required bool publicOptIn,
        int? rank,
        int? simulatedRank,
      }) => demoBoard.copyWith(
        me: LeaderboardMeModel(
          publicOptIn: publicOptIn,
          rank: rank,
          simulatedRank: simulatedRank,
          rankStatus: demoMe.rankStatus,
          identity: demoMe.identity,
          heldCrownIds: const [],
          totalTokens: 1000,
          streakDays: 1,
          equippedBadges: const [],
        ),
      );

      // 1. simulatedRank 严禁外显
      expect(
        SessionsDrawerCatalogController.extractPublicTodayRank(
          makeBoard(publicOptIn: false, rank: null, simulatedRank: 18),
        ),
        isNull,
      );
      expect(
        SessionsDrawerCatalogController.extractPublicTodayRank(
          makeBoard(publicOptIn: true, rank: 9, simulatedRank: 18),
        ),
        9,
      );

      var shouldThrow404 = false;
      final controller = SessionsDrawerCatalogController(
        namespaceId: 'ns-1',
        fetchBots: () async => const [],
        fetchGroups: () async => const [],
        fetchUsage: (_) async => usage(),
        leaderboardIdentityKey: 'id-1',
        peekLeaderboardToday: () => cachedBoard,
        isLeaderboardUnsupported: () => unsupported,
        leaderboardInvalidations: invalidations.stream,
        fetchLeaderboardToday: ({bool forceRefresh = false}) async {
          if (shouldThrow404) {
            unsupported = true;
            throw const GatewayApiException(
              statusCode: 404,
              code: 'leaderboard_unsupported',
              message: '404',
            );
          }
          final board = makeBoard(publicOptIn: true, rank: 12);
          cachedBoard = board;
          return board;
        },
      );
      addTearDown(controller.dispose);

      // 2. 抽屉展开并加载今日榜 -> 拿到 S1 排名
      controller.syncLeaderboardVisibilityOnOpen();
      expect(controller.hideLeaderboardEntry, isFalse);
      await controller.loadLeaderboardToday();
      expect(controller.leaderboardTodayRank, 12);

      // 3. 收到 telemetryDisabled 失效广播 -> 打破滞回立即清零外显排名并隐藏 Zone B
      invalidations.add(
        const LeaderboardInvalidationEvent(
          identityKey: 'id-1',
          kind: LeaderboardInvalidationKind.telemetryDisabled,
        ),
      );
      await Future<void>.delayed(Duration.zero);
      expect(controller.leaderboardTodayRank, isNull);
      expect(controller.hideLeaderboardEntry, isTrue);

      // 收到 telemetryEnabled 失效广播 -> 打破滞回立即恢复 Zone B
      invalidations.add(
        const LeaderboardInvalidationEvent(
          identityKey: 'id-1',
          kind: LeaderboardInvalidationKind.telemetryEnabled,
        ),
      );
      await Future<void>.delayed(Duration.zero);
      expect(controller.hideLeaderboardEntry, isFalse);

      // 4. 已展开后首次探测到 404 -> 当次不折叠防上跳，下次打开抽屉时隐藏
      shouldThrow404 = true;
      await controller.loadLeaderboardToday();
      expect(controller.hideLeaderboardEntry, isFalse);

      controller.syncLeaderboardVisibilityOnOpen();
      expect(controller.hideLeaderboardEntry, isTrue);
    });

    test('控制器：未开放/锁定不发多余 fetchLeaderboardToday，离线 503 保底不变', () async {
      var boardFetchCount = 0;
      var reportStatus = 200;
      var reportEnabled = false;
      var reportLocked = false;
      bool? savedHint;

      final controller = SessionsDrawerCatalogController(
        namespaceId: 'ns-gate',
        fetchBots: () async => const [],
        fetchGroups: () async => const [],
        fetchUsage: (_) async => usage(),
        leaderboardIdentityKey: 'id-gate',
        resolveLeaderboardVisibilitySync: () => savedHint == null
            ? LeaderboardFeatureVisibility.unknown
            : (savedHint!
                  ? LeaderboardFeatureVisibility.open
                  : LeaderboardFeatureVisibility.hidden),
        saveLeaderboardFeatureOpenHint: (open) async => savedHint = open,
        fetchUsageReport: ({bool forceRefresh = false}) async {
          if (reportStatus != 200) {
            throw GatewayApiException(
              statusCode: reportStatus,
              code: 'server_error',
              message: 'err',
            );
          }
          return UsageReportSettingsModel(
            enabled: reportEnabled,
            lockedByEnv: reportLocked,
            tokenReportIntervalMinutes: 60,
          );
        },
        fetchLeaderboardToday: ({bool forceRefresh = false}) async {
          boardFetchCount += 1;
          return LeaderboardDemoFixtures.board(period: LeaderboardPeriod.today);
        },
      );
      addTearDown(controller.dispose);

      // 1. Clean-First 未知态首帧隐藏；usage-report 返回 enabled=false -> 写 hint=false 且绝不发 fetchLeaderboardToday
      expect(controller.hideLeaderboardEntry, isTrue);
      await controller.loadLeaderboardToday();
      expect(savedHint, isFalse);
      expect(boardFetchCount, 0);
      expect(controller.hideLeaderboardEntry, isTrue);

      // 2. 改为 open 后确认会发 fetchLeaderboardToday 并写 hint=true
      reportEnabled = true;
      await controller.loadLeaderboardToday(forceRefresh: true);
      expect(savedHint, isTrue);
      expect(boardFetchCount, 1);
      expect(controller.hideLeaderboardEntry, isFalse);

      // 3. 离线/503 网络波动 -> 保持 open 不隐藏且不覆写 hint
      reportStatus = 503;
      await controller.loadLeaderboardToday(forceRefresh: true);
      expect(savedHint, isTrue);
      expect(controller.hideLeaderboardEntry, isFalse);
      expect(boardFetchCount, 1);

      // 4. lockedByEnv=true -> 写 hint=false，不发 fetchLeaderboardToday
      reportStatus = 200;
      reportLocked = true;
      await controller.loadLeaderboardToday(forceRefresh: true);
      expect(savedHint, isFalse);
      expect(boardFetchCount, 1);
    });

    test('回归 P1-1：按真实抽屉打开顺序 syncLeaderboardVisibilityOnOpen -> loadLeaderboardToday，冷启动 hint=true/服务端开放首开即展示 Zone B', () async {
      bool? memoryHint;
      final hintCompleter = Completer<bool?>();
      final controller = SessionsDrawerCatalogController(
        namespaceId: 'ns-cold-open',
        fetchBots: () async => const [],
        fetchGroups: () async => const [],
        fetchUsage: (_) async => usage(),
        leaderboardIdentityKey: 'id-cold-open',
        resolveLeaderboardVisibilitySync: () => memoryHint == null
            ? LeaderboardFeatureVisibility.unknown
            : (memoryHint!
                  ? LeaderboardFeatureVisibility.open
                  : LeaderboardFeatureVisibility.hidden),
        loadLeaderboardFeatureOpenHint: () async {
          final value = await hintCompleter.future;
          memoryHint = value;
          return value;
        },
        saveLeaderboardFeatureOpenHint: (open) async {
          memoryHint = open;
        },
        fetchUsageReport: ({bool forceRefresh = false}) async =>
            const UsageReportSettingsModel(
              enabled: true,
              lockedByEnv: false,
              tokenReportIntervalMinutes: 60,
            ),
        fetchLeaderboardToday: ({bool forceRefresh = false}) async =>
            LeaderboardDemoFixtures.board(period: LeaderboardPeriod.today),
      );
      addTearDown(controller.dispose);

      // 真实调用顺序：冷启动磁盘 hint 尚在异步读取中（unknown）即立即开抽屉
      controller.syncLeaderboardVisibilityOnOpen();
      expect(controller.hideLeaderboardEntry, isTrue);

      // 磁盘 hint=true 返回后，loadLeaderboardToday 可正常恢复展示 Zone B，不会被 _leaderboardZoneShown 误锁死。
      hintCompleter.complete(true);
      await controller.loadLeaderboardToday();
      expect(controller.hideLeaderboardEntry, isFalse);
    });

    test('回归：在途 loadLeaderboardToday 晚于 telemetryDisabled/profileChanged 返回不回写旧排名，仓库缓存亦不被污染', () async {
      final demoBoard = LeaderboardDemoFixtures.board(
        period: LeaderboardPeriod.today,
      );
      final demoMe = demoBoard.me!;
      final rankedBoard = demoBoard.copyWith(
        me: LeaderboardMeModel(
          publicOptIn: true,
          rank: 12,
          simulatedRank: 12,
          rankStatus: demoMe.rankStatus,
          identity: demoMe.identity,
          heldCrownIds: const [],
          totalTokens: 1000,
          streakDays: 1,
          equippedBadges: const [],
        ),
      );
      const config = AuthConfig(
        baseUrl: 'https://gw.example.com',
        token: 'tok-1',
        username: 'alice',
      );
      final idKey = LeaderboardRepository.identityKey(
        namespaceId: 'ns-1',
        config: config,
      );

      // 1. 仓库层并发竞态：fetchBoard 在途期间发生 invalidateIdentity，旧响应不得污染缓存。
      final repoCompleter = Completer<http.Response>();
      final repo = LeaderboardRepository(
        gatewayApi: GatewayApi(
          environment: _TestGatewayEnv(
            MockClient((_) => repoCompleter.future),
          ),
        ),
      );
      addTearDown(repo.dispose);

      final inFlightBoard = repo.fetchBoard(
        idKey: idKey,
        config: config,
        period: LeaderboardPeriod.today,
      );
      repo.invalidateIdentity(idKey);
      repoCompleter.complete(_boardHttpResponse(rank: 12));
      await inFlightBoard;
      expect(
        repo.peekBoard(idKey: idKey, period: LeaderboardPeriod.today),
        isNull,
      );

      // 2. 控制器层并发竞态：在途 loadLeaderboardToday 期间分别触发 telemetryDisabled 与 profileChanged，
      // 旧响应返回后均不得回写过期排名。
      for (final kind in [
        LeaderboardInvalidationKind.telemetryDisabled,
        LeaderboardInvalidationKind.profileChanged,
      ]) {
        final invalidations =
            StreamController<LeaderboardInvalidationEvent>.broadcast();
        final completer = Completer<LeaderboardBoardModel>();
        final controller = SessionsDrawerCatalogController(
          namespaceId: 'ns-1',
          fetchBots: () async => const [],
          fetchGroups: () async => const [],
          fetchUsage: (_) async => usage(),
          leaderboardIdentityKey: idKey,
          peekLeaderboardToday: () => null,
          fetchLeaderboardToday: ({bool forceRefresh = false}) =>
              completer.future,
          leaderboardInvalidations: invalidations.stream,
        );

        final loadFuture = controller.loadLeaderboardToday();
        invalidations.add(
          LeaderboardInvalidationEvent(identityKey: idKey, kind: kind),
        );
        await Future<void>.delayed(Duration.zero);
        completer.complete(rankedBoard);
        await loadFuture;
        expect(controller.leaderboardTodayRank, isNull);

        controller.dispose();
        await invalidations.close();
      }
    });

    testWidgets('回归：切空间后（namespaceGeneration > 0）抽屉 identityKey 仍与默认 gen=0 失效广播对齐', (
      tester,
    ) async {
      SharedPreferences.setMockInitialValues({});
      final repo = LeaderboardRepository(
        gatewayApi: GatewayApi(
          environment: _TestGatewayEnv(
            MockClient((req) async {
              if (req.url.path == '/console-api/usage-report') {
                return http.Response.bytes(
                  utf8.encode(
                    jsonEncode(<String, dynamic>{
                      'enabled': true,
                      'lockedByEnv': false,
                      'tokenReportIntervalMinutes': 360,
                    }),
                  ),
                  200,
                  headers: const {
                    'content-type': 'application/json; charset=utf-8',
                  },
                );
              }
              return _boardHttpResponse(rank: 5);
            }),
          ),
        ),
      );
      addTearDown(repo.dispose);

      const cfgA = AuthConfig(
        baseUrl: 'http://127.0.0.1:1',
        token: 'tok-a',
        username: 'alice',
      );
      const cfgB = AuthConfig(
        baseUrl: 'http://127.0.0.1:2',
        token: 'tok-b',
        username: 'bob',
      );
      final nsRepo = GatewayNamespaceRepository();
      final storage = LocalStorageService();
      final inputA = _FakeSessionsInput(
        namespace: GatewayNamespace(id: 'ns-a', name: 'A', config: cfgA),
        namespaceRepository: nsRepo,
        storageService: storage,
      );
      final inputB = _FakeSessionsInput(
        namespace: GatewayNamespace(id: 'ns-b', name: 'B', config: cfgB),
        namespaceRepository: nsRepo,
        storageService: storage,
      );
      final shell = SessionsShellController(
        AppDependencies(leaderboardRepository: repo),
        inputA,
        _FakeSessionsPresentation(),
        tester.binding,
      );
      addTearDown(shell.dispose);

      await tester.runAsync(() async {
        shell.initialize();
        // 切换空间触发 namespaceGeneration 递增（> 0）并重建 catalog。
        shell.update(inputB);
        expect(shell.namespaceGeneration, greaterThan(0));

        final expectedGen0Key = LeaderboardRepository.identityKey(
          namespaceId: 'ns-b',
          config: cfgB,
        );
        expect(shell.catalog.leaderboardIdentityKey, expectedGen0Key);

        await shell.catalog.loadLeaderboardToday();
        expect(shell.catalog.leaderboardTodayRank, 5);

        // 模拟看板/设置用默认 gen=0 发出 clearIdentity / 失效广播 -> 抽屉应立即清零。
        repo.clearIdentity(expectedGen0Key);
        await Future<void>.delayed(Duration.zero);
        expect(shell.catalog.leaderboardTodayRank, isNull);
      });
    });
  });
}

final class _TestGatewayEnv extends GatewayApiEnvironment {
  _TestGatewayEnv(this.httpClient);

  @override
  final http.Client httpClient;

  @override
  final etagCache = GatewayHttpEtagCache();
}

http.Response _boardHttpResponse({required int rank}) => http.Response.bytes(
  utf8.encode(
    jsonEncode(<String, dynamic>{
      'period': 'today',
      'windowLabel': 'today',
      'updatedAt': '2026-12-26T09:00:00.000Z',
      'totalParticipants': 120,
      'publicCount': 40,
      'maxTokensInBoard': 1000000,
      'page': 1,
      'pageSize': 20,
      'telemetryEnabled': true,
      'lockedByEnv': false,
      'tokenReportIntervalMinutes': 360,
      'lastSyncedAt': '2026-12-26T08:50:00.000Z',
      'syncCooldownRemainingSec': 0,
      'crowns': <Object>[],
      'lostCrowns': <Object>[],
      'items': <Object>[],
      'me': <String, dynamic>{
        'publicOptIn': true,
        'rank': rank,
        'simulatedRank': rank,
        'beatPercent': 88.5,
        'gapToAbove': 10000,
        'displayName': 'Alice',
        'avatarMode': 'default',
        'heldCrownIds': <String>[],
        'totalTokens': 500000,
        'cacheHitRate': 0.75,
        'streakDays': 5,
        'equippedBadges': <Object>[],
        'rankStatus': <String, dynamic>{
          'tierId': 'tier_artisan_bronze',
          'tierName': '匠师',
          'rolling7dTokens': 500000,
          'freeze': <String, dynamic>{
            'active': false,
            'remainingMs': 0,
            'quotaRemaining': 2,
            'quotaTotal': 2,
          },
          'seasonHistory': <Object>[],
        },
      },
    }),
  ),
  200,
  headers: const {'content-type': 'application/json; charset=utf-8'},
);

class _FakeSessionsInput implements SessionsInput {
  _FakeSessionsInput({
    required this.namespace,
    required this.namespaceRepository,
    required this.storageService,
  });

  @override
  final GatewayNamespace namespace;
  @override
  final GatewayNamespaceRepository namespaceRepository;
  @override
  final LocalStorageService storageService;
  @override
  ValueChanged<GatewayNamespace?> get onNamespaceChanged => (_) {};
  @override
  String? get requestedSessionId => null;
  @override
  String get requestedTargetKind => 'session';
  @override
  int get requestedSessionRequestId => 0;
  @override
  LastActiveMainTarget? get initialMainTarget => null;
  @override
  CachedSessionListSnapshot? get initialCachedSessionList => null;
  @override
  AuthConfig get config => namespace.config;
  @override
  String get namespaceId => namespace.id;
}

class _FakeSessionsPresentation implements SessionsPresentation {
  @override
  int get pinRevision => 0;
  @override
  void syncPins(List<TaskBotModel> bots, int revision) {}
  @override
  void resetDrawer() {}
  @override
  bool get split => false;
  @override
  void closeDrawer() {}
  @override
  void showRelay() {}
  @override
  void dismissRelay() {}
  @override
  void showUpdate() {}
  @override
  void unavailable(AppRouteKind kind) {}
  @override
  void catalogLoadFailed(AppRouteKind kind) {}
  @override
  bool get routeVisible => true;
  @override
  void locateApproval(String sessionId, String approvalId) {}
  @override
  void showApproval(String message, VoidCallback open) {}
  @override
  void sessionMissing() {}
}
