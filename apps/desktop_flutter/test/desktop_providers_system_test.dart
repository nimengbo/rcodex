import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_desktop/gateway/desktop_data.dart';
import 'package:rcodex_desktop/gateway/desktop_gateway.dart';
import 'package:rcodex_desktop/shell/desktop_titlebar.dart';
import 'package:rcodex_desktop/views/desktop_providers.dart';
import 'package:rcodex_desktop/views/desktop_system.dart';
import 'package:rcodex_desktop/views/providers/provider_account_and_dsh_panels.dart';
import 'package:rcodex_desktop/views/providers/provider_edit_drawer.dart';
import 'package:rcodex_desktop/views/providers/provider_gateway_extras.dart';
import 'package:rcodex_desktop/views/providers/provider_presets_catalog.dart';
import 'package:rcodex_desktop/views/providers/voucher_redeem_bar.dart';
import 'package:rcodex_desktop/views/system/system_gateway_extras.dart';
import 'package:rcodex_desktop_host/rcodex_desktop_host.dart';
import 'package:rcodex_protocol/models/agent_provider_config.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/extension_center.dart';
import 'package:rcodex_protocol/models/provider_voucher.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_api_exception.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

const _endpoint = AuthConfig(
  baseUrl: 'http://127.0.0.1:45678',
  username: 'abner',
  token: 'test-token',
);

final class _FakeGatewayApi extends GatewayApi {
  const _FakeGatewayApi();

  @override
  Future<List<AgentProviderConfigModel>> fetchProviders(AuthConfig config) async =>
      const [
        AgentProviderConfigModel(
          id: 'p-antigravity',
          type: AgentProviderType.antigravity,
          sessionProvider: 'antigravity',
          displayName: 'Antigravity 官方',
          enabled: true,
          requiresApiKey: false,
          hasApiKey: false,
          models: [],
          modelsSource: 'manual',
          order: 1,
        ),
        AgentProviderConfigModel(
          id: 'p-openai',
          type: AgentProviderType.openAiCompatible,
          sessionProvider: 'codex',
          displayName: 'OpenRouter 聚合',
          baseUrl: 'https://openrouter.ai/api/v1',
          enabled: true,
          requiresApiKey: true,
          hasApiKey: true,
          models: ['anthropic/claude-sonnet-4'],
          defaultModel: 'anthropic/claude-sonnet-4',
          modelsSource: 'remote',
          order: 2,
        ),
      ];

  @override
  Future<VoucherStatusModel> fetchVoucherStatus(AuthConfig config) async =>
      const VoucherStatusModel(
        configured: false,
        mode: 'unactivated',
        providerId: 'rcodex-voucher',
      );

  @override
  Future<List<ExtensionSourceModel>> fetchExtensionSources(
    AuthConfig config,
  ) async => const [];

  @override
  Future<Map<String, dynamic>> fetchAntigravityAccount(
    AuthConfig config,
    String providerId, {
    bool forceRefresh = false,
  }) async => const {'accounts': []};
}

final class _PriorityApi extends GatewayApi {
  int? priority;

  @override
  Future<Map<String, dynamic>> fetchOfficialCodexAccount(
    AuthConfig config,
    String providerId,
  ) async => {
    'accounts': [
      {'id': 'plus', 'isActive': true, 'loggedIn': true, 'priority': priority},
    ],
  };
}

final class _PriorityExtras extends ProviderGatewayExtras {
  _PriorityExtras(this.api);
  final _PriorityApi api;

  @override
  Future<Map<String, dynamic>> mutateCodexAccount(
    AuthConfig endpoint,
    String providerId,
    String action, {
    Map<String, dynamic>? body,
  }) async {
    expect(providerId, 'official');
    expect(action, 'priority');
    expect(body?['accountId'], 'plus');
    expect(body?.containsKey('priority'), isTrue);
    api.priority = body?['priority'] as int?;
    return {'ok': true};
  }
}

void main() {
  testWidgets('官方 Codex 账号调整优先级后刷新，支持恢复默认', (tester) async {
    final api = _PriorityApi();
    await tester.pumpWidget(
      MaterialApp(
        theme: rcodexDesktopTheme(Brightness.light),
        home: Scaffold(
          body: OfficialCodexAccountPanel(
            api: api,
            extras: _PriorityExtras(api),
            endpoint: _endpoint,
            providerId: 'official',
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final dropdown = find.byType(DropdownButton<String>);
    for (final entry in {'置底': 1000, '优先': 0, '默认': null}.entries) {
      await tester.tap(dropdown);
      await tester.pumpAndSettle();
      await tester.tap(find.text(entry.key).last);
      await tester.pumpAndSettle();
      expect(api.priority, entry.value);
      expect(
        tester.widget<DropdownButton<String>>(dropdown).value,
        entry.value?.toString() ?? '',
      );
    }
  });

  group('TokenZ 体验码校验与 VoucherRedeemBar', () {
    test('normalizeVoucherKey / isVoucherKeyValid / 错误映射契约正确', () {
      expect(normalizeVoucherKey('  RCX1.abc_123 \n '), 'RCX1.abc_123');
      expect(isVoucherKeyValid('RCX1.valid_token-1'), isTrue);
      expect(isVoucherKeyValid('sk-valid-key-123'), isTrue);
      expect(isVoucherKeyValid('sk-masked***123'), isFalse);
      expect(isVoucherKeyValid('invalid-prefix'), isFalse);

      expect(
        mapVoucherErrorMessage(
          const GatewayApiException(
            statusCode: 409,
            code: 'VOUCHER_EXPIRED',
            message: 'raw',
          ),
        ),
        contains('已过期'),
      );
      expect(
        mapVoucherErrorMessage(
          const GatewayApiException(
            statusCode: 429,
            code: 'RATE_LIMITED',
            message: 'raw',
          ),
        ),
        contains('频繁'),
      );
    });

    testWidgets('VoucherRedeemBar 未激活态提交有效体验码后切换为体验态并触发回调', (
      tester,
    ) async {
      String? changedId;
      const api = GatewayApi();

      await tester.pumpWidget(
        MaterialApp(
          theme: rcodexDesktopTheme(Brightness.light),
          home: Scaffold(
            body: VoucherRedeemBar(
              api: api,
              endpoint: _endpoint,
              onProviderChanged: (id) => changedId = id,
              onLoadStatusOverride: () async => const VoucherStatusModel(
                configured: false,
                mode: 'unactivated',
                providerId: 'rcodex-voucher',
              ),
              onUpgradeOverride: (key) async => const VoucherUpgradeResultModel(
                ok: true,
                status: VoucherStatusModel(
                  configured: true,
                  mode: 'trial_encrypted',
                  providerId: 'rcodex-voucher',
                  modelCount: 12,
                  trial: VoucherTrialInfoModel(
                    label: '7 天体验卡',
                    expiresAt: '2026-12-18T00:00:00Z',
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('rCodex 算力'), findsOneWidget);
      await tester.enterText(find.byType(TextField), 'RCX1.demo_voucher_99');
      await tester.tap(find.text('一键启用'));
      await tester.pumpAndSettle();

      expect(changedId, 'rcodex-voucher');
      expect(find.text('体验中'), findsOneWidget);
      expect(find.text('12 个模型'), findsOneWidget);
      expect(find.text('替换 Key'), findsOneWidget);
      // 排空 DesktopToastHost 3 秒自动关闭定时器。
      await tester.pump(const Duration(seconds: 4));
    });
  });

  group('DesktopProviders 1:1 全层级', () {
    testWidgets('展示我的模型源、9 大精选预设与编辑抽屉 4 Tab / 添加弹窗单例锁定', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1400, 920);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);

      final data = DesktopData(_endpoint, api: const _FakeGatewayApi());

      await tester.pumpWidget(
        MaterialApp(
          theme: rcodexDesktopTheme(Brightness.light),
          home: Scaffold(
            body: DesktopProviders(data: data, openConsole: () {}),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('我的模型源 (2)'), findsOneWidget);
      expect(find.text('OpenRouter 聚合'), findsOneWidget);

      await tester.tap(find.text('未启用'));
      await tester.pumpAndSettle();
      expect(find.text('OpenRouter 聚合'), findsNothing);
      await tester.tap(find.text('全部'));
      await tester.pumpAndSettle();
      expect(find.text('OpenRouter 聚合'), findsOneWidget);

      await tester.tap(find.text('展开推荐'));
      await tester.pumpAndSettle();
      expect(find.text('火山引擎方舟'), findsOneWidget);
      expect(find.text('阿里云百炼'), findsOneWidget);
      expect(find.text('TokenZ'), findsOneWidget);
      expect(find.text('FastAIToken'), findsNothing);

      await tester.tap(find.text('添加模型源'));
      await tester.pumpAndSettle();
      expect(find.text('添加 Agent'), findsOneWidget);
      expect(find.text('已添加，多账号请在现有卡片内切换'), findsOneWidget);
      await tester.tap(find.text('取消'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('OpenRouter 聚合'));
      await tester.pumpAndSettle();
      expect(find.text('连接配置'), findsWidgets);
      expect(find.text('模型 (1)'), findsOneWidget);
      await tester.tap(find.text('模型 (1)'));
      await tester.pumpAndSettle();
      expect(find.text('anthropic/claude-sonnet-4'), findsWidgets);

      // W2A-P1-1：脏改后按 Esc 与点遮罩均触发「放弃未保存的更改？」确认拦截
      await tester.tap(find.text('连接配置').first);
      await tester.pumpAndSettle();
      final nameField = find
          .descendant(
            of: find.byType(ProviderEditDrawer),
            matching: find.byType(TextField),
          )
          .first;
      await tester.enterText(nameField, 'OpenRouter 已改名称');
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.text('放弃未保存的更改？'), findsOneWidget);
      await tester.tap(find.text('取消').last);
      await tester.pumpAndSettle();
      expect(find.text('放弃未保存的更改？'), findsNothing);

      await tester.tapAt(const Offset(40, 200));
      await tester.pumpAndSettle();
      expect(find.text('放弃未保存的更改？'), findsOneWidget);
      await tester.tap(find.text('放弃更改'));
      await tester.pumpAndSettle();
      expect(find.byType(ProviderEditDrawer), findsNothing);
    });
  });

  group('方案 1 顶栏收口、系统管理与 SVG 净化', () {
    test('sanitizeSystemSvg 阻断 script 与超 64KB 载荷', () {
      expect(sanitizeSystemSvg('<svg><rect width="10"/></svg>'), isNotNull);
      expect(sanitizeSystemSvg('<svg><script>alert(1)</script></svg>'), isNull);
      expect(
        sanitizeSystemSvg('<svg onload="alert(1)"></svg>'),
        isNull,
      );
      final oversized = '<svg>${'a' * (65 * 1024)}</svg>';
      expect(sanitizeSystemSvg(oversized), isNull);
    });

    testWidgets(
      'DesktopTitlebar 本地模式隐藏 Gateway/127.0.0.1 并展示本机工作区 · 就绪，远程态展示主机地址',
      (tester) async {
        final actions = (
          startStop: () {},
          restart: () {},
          attach: () {},
          log: () {},
          copy: () {},
          console: () {},
        );
        final localWorker = DesktopWorkerState(
          GatewayWorkerSnapshot(
            GatewayWorkerStatus.running,
            mode: GatewayWorkerMode.managed,
            address: Uri.parse('http://127.0.0.1:59123'),
          ),
        );
        await tester.pumpWidget(
          MaterialApp(
            theme: rcodexDesktopTheme(Brightness.light),
            home: Scaffold(
              body: DesktopTitlebar(
                window: null,
                worker: localWorker,
                approvals: 0,
                busy: false,
                openSystem: () {},
                close: () {},
                gatewayActions: actions,
              ),
            ),
          ),
        );
        expect(find.text('本机工作区'), findsOneWidget);
        expect(find.text('· 本机'), findsOneWidget);
        expect(find.textContaining('59123'), findsNothing);

        final remoteWorker = DesktopWorkerState(
          GatewayWorkerSnapshot(
            GatewayWorkerStatus.running,
            mode: GatewayWorkerMode.attached,
            address: Uri.parse('https://studio.example.com:8787'),
            isRemote: true,
          ),
        );
        await tester.pumpWidget(
          MaterialApp(
            theme: rcodexDesktopTheme(Brightness.dark),
            home: Scaffold(
              body: DesktopTitlebar(
                window: null,
                worker: remoteWorker,
                approvals: 0,
                busy: false,
                openSystem: () {},
                close: () {},
                gatewayActions: actions,
              ),
            ),
          ),
        );
        expect(find.text('远程 Gateway'), findsOneWidget);
        expect(find.text('· 远程'), findsOneWidget);
        expect(
          find.byWidgetPredicate(
            (w) =>
                w is Tooltip &&
                (w.message ?? '').contains('studio.example.com:8787'),
          ),
          findsOneWidget,
        );
      },
    );

    testWidgets('DesktopSystem 展示移动端共享开关与方案 1 远程节点管理列表', (tester) async {
      tester.view.physicalSize = const Size(1280, 800);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);

      late Directory tempDir;
      late DesktopGateway gateway;
      await tester.runAsync(() async {
        tempDir = await Directory.systemTemp.createTemp('rcodex-sys-test-');
        final supervisor = GatewaySupervisor(
          paths: GatewayWorkerPaths(
            Directory('${tempDir.path}/gw'),
            reuseLegacyData: false,
          ),
          distribution: GatewayWorkerDistribution(
            nodeExecutable: '${tempDir.path}/node',
            gatewayDirectory: '${tempDir.path}/dist',
          ),
        );
        gateway = DesktopGateway(
          supervisor,
          connectionStorage: File('${tempDir.path}/conn.json'),
        );
        await gateway.saveRemoteProfile(
          id: 'mac-mini',
          name: 'Mac mini 节点',
          baseUrl: 'https://mac-mini.example.com:8787',
          token: 'tok-123',
        );
      });
      addTearDown(() async {
        await tester.runAsync(() async {
          await gateway.shutdown();
          if (await tempDir.exists()) {
            await tempDir.delete(recursive: true);
          }
        });
      });

      final actions = (
        startStop: () {},
        restart: () {},
        attach: () {},
        log: () {},
        copy: () {},
        console: () {},
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: rcodexDesktopTheme(Brightness.light),
          home: Scaffold(
            body: DesktopSystem(
              worker: DesktopWorkerState(
                const GatewayWorkerSnapshot(GatewayWorkerStatus.stopped),
              ),
              data: null,
              busy: false,
              actions: actions,
              theme: ThemeMode.light,
              onTheme: (_) {},
              gateway: gateway,
            ),
          ),
        ),
      );
      await tester.pump();

      await tester.tap(find.text('连接与终端'));
      await tester.pump();
      expect(find.text('允许移动端 / 局域网访问本机'), findsOneWidget);
      expect(find.text('固定端口与持久化凭据（frp / 外部穿透）'), findsOneWidget);
      expect(find.text('保存并应用'), findsOneWidget);
      expect(find.text('连接已有服务'), findsOneWidget);
      expect(find.text('管理空间…'), findsOneWidget);

      // 非法端口号校拦截：不得落盘并直接展示中文错误提示
      final portField = find.widgetWithText(TextField, '留空/0 自动，如 18787');
      await tester.enterText(portField, '70000');
      await tester.tap(find.text('保存并应用'));
      await tester.pump();
      expect(
        find.text('固定端口须为 1~65535 之间的整数（留空或填 0 表示自动分配）'),
        findsWidgets,
      );

      // 合法固定端口 + 随机生成 Token 保存成功（真实文件持久化须在 runAsync 内完成）
      await tester.enterText(portField, '18787');
      await tester.tap(find.text('随机生成'));
      await tester.pump();
      await tester.runAsync(() async {
        await tester.tap(find.text('保存并应用'));
        while (gateway.busy) {
          await Future<void>.delayed(const Duration(milliseconds: 20));
        }
        await Future<void>.delayed(const Duration(milliseconds: 50));
      });
      await tester.pump(const Duration(seconds: 4));
      expect(gateway.fixedPort, 18787);
      expect(gateway.localSharedToken, isNotEmpty);
      expect(find.text('复制 frpc 配置'), findsOneWidget);

      await tester.tap(find.text('管理空间…'));
      await tester.pumpAndSettle();
      expect(find.text('管理空间'), findsOneWidget);
      expect(find.text('1 / 20'), findsOneWidget);
      expect(find.text('Mac mini 节点'), findsOneWidget);
      expect(find.text('https://mac-mini.example.com:8787'), findsOneWidget);
      await tester.tap(find.byTooltip('关闭'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('远程主机'));
      await tester.pump();
      expect(find.text('尚未连接到工作区'), findsOneWidget);

      // W2A-P1-4：本机模式不展示 Gateway 在线更新卡片
      await tester.tap(find.text('运行策略'));
      await tester.pump();
      expect(find.text('Gateway 在线更新'), findsNothing);

      // W2A-P1-3：窄屏 (< 768px) 自动切换为顶部横向导航条
      await tester.binding.setSurfaceSize(const Size(640, 800));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pump(const Duration(seconds: 4));
      expect(find.text('系统管理'), findsNothing);
      expect(find.text('运行策略'), findsOneWidget);
    });
  });
}
