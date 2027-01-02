import 'dart:async';
import 'group_refresh_fixture.dart';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'package:remote_vibecoding_mobile/models/gateway_namespace.dart';
import 'package:remote_vibecoding_mobile/models/last_active_main_target.dart';
import 'package:remote_vibecoding_mobile/models/remote_session.dart';
import 'package:remote_vibecoding_mobile/screens/botgroup_detail_screen.dart';
import 'package:remote_vibecoding_mobile/screens/sessions_screen.dart';
import 'package:remote_vibecoding_mobile/services/gateway_namespace_repository.dart';
import 'package:remote_vibecoding_mobile/services/local_storage_service.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
  });
  BotGroupModel buildGroup(String id, String name) => BotGroupModel.fromJson({
    'id': id,
    'name': name,
    'description': '协作群',
    'members': const [],
    'stats': {'messageCount': 0, 'latestSeq': 0},
  });

  testWidgets('后台群摘要缺项和会话状态更新保留群页，主动切换和明确删除仍生效', (tester) async {
    SharedPreferences.setMockInitialValues({});
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMessageHandler(
          'dev.flutter.pigeon.wakelock_plus_platform_interface.WakelockPlusApi.toggle',
          (_) async =>
              const StandardMessageCodec().encodeMessage(<Object?>[null]),
        );
    final group = buildGroup('group-a', '当前协作群');
    final previousOverrides = HttpOverrides.current;
    HttpOverrides.global = null;
    final fixture = (await tester.runAsync(
      () => GroupRefreshFixture.start(group),
    ))!;
    final storage = LocalStorageService();
    final namespace = GatewayNamespace(
      id: 'group-refresh-fixture',
      name: '群刷新测试',
      config: AuthConfig(
        baseUrl: 'http://127.0.0.1:${fixture.server.port}',
        username: 'tester',
        token: 'fixture',
        connectionMode: GatewayConnectionMode.primaryOnly,
      ),
    );
    final detail = find.byType(BotGroupDetailScreen);
    final timelineMessage = find.textContaining('群时间线测试消息', findRichText: true);
    final menu = find.byKey(const ValueKey('botgroup-open-drawer-button'));
    final sessionTile = find.byKey(
      const ValueKey('session-drawer-session-running-session'),
    );
    final groupTile = find.byKey(
      const ValueKey('drawer-botgroup-tile-group-a'),
    );
    Future<LastActiveMainTarget?> savedTarget() =>
        storage.loadLastActiveMainTarget(namespace.id);
    try {
      await storage.saveLastActiveMainTarget(
        namespace.id,
        LastActiveMainTarget.botgroup(group),
      );
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: SessionsScreen(
            namespace: namespace,
            namespaceRepository: GatewayNamespaceRepository(
              localStorageService: storage,
            ),
            storageService: storage,
            onNamespaceChanged: (_) {},
            initialMainTarget: LastActiveMainTarget.botgroup(group),
            initialCachedSessionList: CachedSessionListSnapshot(
              sessions: [RemoteSessionModel.fromJson(fixture.session)],
            ),
          ),
        ),
      );
      await _waitForGroupRefresh(
        tester,
        () =>
            fixture.sockets.isNotEmpty &&
            fixture.groupListRequests > 0 &&
            timelineMessage.evaluate().isNotEmpty,
      );
      final detailState = tester.state(detail);
      expect(find.text(group.name), findsOneWidget);

      final groupListRequests = fixture.groupListRequests;
      fixture.groups = [];
      fixture.send('botgroup-update', {'groupId': group.id, 'reason': 'group'});
      await _waitForGroupRefresh(
        tester,
        () => fixture.groupListRequests > groupListRequests,
      );
      // 两名成员并发执行，后续普通更新作为同一 WebSocket 的顺序屏障。
      for (final status in ['running', 'completed']) {
        for (final id in ['private-a', 'private-b']) {
          fixture.send(
            status == 'running' ? 'session-status' : 'session-finished',
            {
              'session': {
                ...fixture.session,
                'id': id,
                'title': '群内部任务',
                'internalOrigin': 'botgroup',
                'status': status,
              },
            },
          );
        }
      }
      fixture.session['title'] = '更新后的运行中会话';
      fixture.send('session-status', {'session': fixture.session});
      await _waitForGroupRefresh(tester, () async {
        final snapshot = await storage.loadCachedSessionList(
          namespace.config,
          namespaceId: namespace.id,
        );
        return snapshot?.sessions.any(
              (session) => session.title == '更新后的运行中会话',
            ) ??
            false;
      });
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text(group.name), findsOneWidget);
      expect(timelineMessage, findsOneWidget);
      expect(tester.state(detail), same(detailState));
      expect((await savedTarget())?.targetId, group.id);

      final renamed = buildGroup(group.id, '刷新后的群名');
      fixture.groups = [renamed];
      fixture.send('botgroup-update', {'groupId': group.id, 'reason': 'group'});
      await _waitForGroupRefresh(
        tester,
        () async => (await savedTarget())?.botGroup?.name == renamed.name,
      );
      expect(find.text(renamed.name), findsOneWidget);
      expect(timelineMessage, findsOneWidget);

      await tester.tap(menu);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.tap(find.byKey(const ValueKey('drawer-tab-sessions')));
      await tester.pump(const Duration(milliseconds: 250));
      expect(find.text('群内部任务'), findsNothing);
      await tester.ensureVisible(sessionTile);
      await tester.tap(sessionTile);
      await _waitForGroupRefresh(
        tester,
        () async =>
            detail.evaluate().isEmpty &&
            (await savedTarget())?.targetId == fixture.session['id'],
      );
      expect(detail, findsNothing);

      await tester.pump(const Duration(milliseconds: 400));
      await tester.tap(find.byTooltip('会话列表').hitTestable().first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      await tester.tap(find.byKey(const ValueKey('drawer-tab-botgroups')));
      await tester.pump(const Duration(milliseconds: 250));
      await tester.ensureVisible(groupTile);
      await tester.tap(groupTile);
      await _waitForGroupRefresh(
        tester,
        () async =>
            detail.evaluate().isNotEmpty &&
            (await savedTarget())?.targetId == group.id,
      );

      fixture.groups = [];
      fixture.send('botgroup-update', {
        'groupId': group.id,
        'reason': 'deleted',
      });
      await _waitForGroupRefresh(
        tester,
        () async =>
            detail.evaluate().isEmpty &&
            (await savedTarget())?.targetId == fixture.session['id'],
      );
    } finally {
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(milliseconds: 500));
      await tester.runAsync(fixture.close);
      for (var attempt = 0; attempt < 3; attempt++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 40)),
        );
        await tester.pump(const Duration(seconds: 11));
      }
      HttpOverrides.global = previousOverrides;
    }
  });
}

Future<void> _waitForGroupRefresh(
  WidgetTester tester,
  FutureOr<bool> Function() ready,
) async {
  for (var attempt = 0; attempt < 100; attempt++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 15)),
    );
    await tester.pump(const Duration(milliseconds: 16));
    if (await ready()) {
      // 详情首帧之后还会发起回环 HTTP 请求，切换空间前让请求完成握手。
      for (var i = 0; i < 5; i++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 15)));
        await tester.pump(const Duration(milliseconds: 16));
      }
      return;
    }
  }
  expect(await ready(), isTrue, reason: '群刷新测试未到达预期状态');
}
