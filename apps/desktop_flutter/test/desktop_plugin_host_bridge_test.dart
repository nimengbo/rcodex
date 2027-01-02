// ignore_for_file: depend_on_referenced_packages

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rcodex_desktop/gateway/desktop_data.dart';
import 'package:rcodex_desktop/gateway/desktop_realtime.dart';
import 'package:rcodex_desktop/views/plugins/plugin_host_bridge.dart';
import 'package:rcodex_desktop/views/plugins/plugin_host_controller.dart';
import 'package:rcodex_desktop/views/plugins/plugin_host_overlay.dart';
import 'package:rcodex_desktop/views/plugins/plugin_slot_registry.dart';
import 'package:rcodex_desktop/views/plugins/plugin_theme_tokens.dart';
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/user_plugin.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_api_exception.dart';
import 'package:rcodex_protocol/services/gateway_http_etag_cache.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

const _ep = AuthConfig(
  baseUrl: 'http://127.0.0.1:8787',
  username: 'abner',
  token: 'tok-plugin',
);

final class _Env extends GatewayApiEnvironment {
  _Env(this.httpClient);

  @override
  final http.Client httpClient;

  @override
  final etagCache = GatewayHttpEtagCache();
}

UserPluginModel _tokenPulsePlugin({String placement = 'status.bar'}) =>
    UserPluginModel.fromJson({
      'id': 'liuwei.token-pulse',
      'name': 'Token Pulse',
      'version': '1.0.0',
      'enabled': true,
      'approvedCapabilities': ['telemetry:read'],
      'capabilities': {
        'declaredCapabilities': ['telemetry:read'],
        'panels': [
          {
            'id': 'pulse',
            'title': 'Token Pulse',
            'location': 'workspace-drawer',
            'placement': placement,
            'openMode': 'drawer',
            'displayMode': 'icon-label',
          },
        ],
        'commands': [
          {
            'id': 'open-pulse',
            'title': '打开 Token Pulse',
            'when': 'always',
            'panelId': 'pulse',
          },
        ],
      },
    });

void main() {
  testWidgets('侧栏收起时底部插件仅显示居中图标并保留名称提示', (tester) async {
    final host = PluginHostController();
    addTearDown(host.dispose);
    host.setPlugins([_tokenPulsePlugin(placement: 'sidebar.footer')]);
    for (final expanded in [true, false]) {
      await tester.pumpWidget(
        MaterialApp(
          theme: rcodexDesktopTheme(Brightness.light),
          home: PluginHostScope(
            controller: host,
            child: Scaffold(
              body: Center(
                child: SizedBox(
                  width: expanded ? 160 : 32,
                  child: PluginSidebarFooterTriggers(expanded: expanded),
                ),
              ),
            ),
          ),
        ),
      );
      expect(find.text('Token Pulse'), expanded ? findsOneWidget : findsNothing);
      final trigger = find.byTooltip('Token Pulse');
      expect(trigger.hitTestable(), findsOneWidget);
      if (!expanded) {
        expect(
          tester.getCenter(trigger).dx,
          tester.getCenter(find.byType(PluginSidebarFooterTriggers)).dx,
        );
      }
      expect(tester.takeException(), isNull);
    }
  });

  test('PluginHostBridge 256-bit nonce、hello/init 握手、500 reqId 去重与 ui.*/RPC 分发', () async {
    final nonce = generatePluginSessionNonce();
    expect(nonce.length, 64);
    expect(RegExp(r'^[0-9a-f]{64}$').hasMatch(nonce), isTrue);

    final sent = <Map<String, dynamic>>[];
    final rpcCalls = <String>[];
    String? notified;
    String? openedPanel;
    var ready = false;
    var denied = false;

    final bridge = PluginHostBridge(
      context: const BridgeInitContext(
        pluginId: 'liuwei.token-pulse',
        slotId: 'pulse',
        theme: 'dark',
        grantedCapabilities: ['telemetry:read'],
      ),
      handshakeTimeout: Duration.zero,
      sessionNonce: nonce,
      uiHandlers: BridgeUiHandlers(
        getContext: () => {'theme': 'dark', 'locale': 'zh-CN'},
        notify: (level, msg) => notified = '$level:$msg',
        confirm: ({required title, description, confirmText}) async => true,
        openFile: (_, {viewerId}) {},
        openPanel: (panelId, _) => openedPanel = panelId,
        runCommand: (_, _) {},
      ),
      invokeRpc: (method, params) async {
        rpcCalls.add(method);
        if (method == 'forbidden.call') {
          throw const GatewayApiException(
            message: 'denied',
            statusCode: 403,
            code: 'PERMISSION_DENIED',
          );
        }
        return {'liveTps': 48.5};
      },
      postToSandbox: sent.add,
      onReady: () => ready = true,
      onPermissionDenied: (_, _) => denied = true,
    );

    // 1. 握手前 req 应被忽略
    await bridge.handleIncomingFrame({
      'protocol': kPluginHostProtocol,
      'sessionNonce': nonce,
      'type': 'bridge:req',
      'reqId': 'r0',
      'method': 'ui.getTheme',
    });
    expect(sent, isEmpty);

    // 2. hello -> init
    await bridge.handleIncomingFrame({
      'protocol': kPluginHostProtocol,
      'type': 'bridge:hello',
    });
    expect(ready, isTrue);
    expect(sent.last['type'], 'bridge:init');
    expect(sent.last['sessionNonce'], nonce);

    // 3. 本地 ui.notify 与 ui.openPanel
    await bridge.handleIncomingFrame({
      'protocol': kPluginHostProtocol,
      'sessionNonce': nonce,
      'type': 'bridge:req',
      'reqId': 'r1',
      'method': 'ui.notify',
      'params': {'level': 'success', 'message': '已刷新'},
    });
    expect(notified, 'success:已刷新');
    expect(sent.last['ok'], isTrue);

    await bridge.handleIncomingFrame({
      'protocol': kPluginHostProtocol,
      'sessionNonce': nonce,
      'type': 'bridge:req',
      'reqId': 'r2',
      'method': 'ui.openPanel',
      'params': {'panelId': 'pulse'},
    });
    expect(openedPanel, 'pulse');

    // 4. 重复 reqId 去重（r2 不应再次执行）
    openedPanel = null;
    await bridge.handleIncomingFrame({
      'protocol': kPluginHostProtocol,
      'sessionNonce': nonce,
      'type': 'bridge:req',
      'reqId': 'r2',
      'method': 'ui.openPanel',
      'params': {'panelId': 'pulse'},
    });
    expect(openedPanel, isNull);

    // 5. RPC 转发与 403 错误映射
    await bridge.handleIncomingFrame({
      'protocol': kPluginHostProtocol,
      'sessionNonce': nonce,
      'type': 'bridge:req',
      'reqId': 'r3',
      'method': 'telemetry.getLive',
    });
    expect(rpcCalls, ['telemetry.getLive']);
    expect(sent.last['data'], {'liveTps': 48.5});

    await bridge.handleIncomingFrame({
      'protocol': kPluginHostProtocol,
      'sessionNonce': nonce,
      'type': 'bridge:req',
      'reqId': 'r4',
      'method': 'forbidden.call',
    });
    expect(denied, isTrue);
    expect(sent.last['ok'], isFalse);
    expect((sent.last['error'] as Map)['code'], 'PERMISSION_DENIED');

    // 6. pushEvent
    bridge.pushEvent('session.usage.updated', {'currentTps': 52.0});
    expect(sent.last['type'], 'bridge:event');
    expect(sent.last['event'], 'session.usage.updated');

    bridge.destroy();
  });

  test('injectHostThemeIntoBundleHtml 注入亮/暗宿主主题并构建沙箱薄壳', () {
    final tokens = RcodexDesktopTokens(
      brightness: Brightness.dark,
      accent: DesktopAccent.graphite,
    );
    final cssMap = collectDesktopThemeTokens(tokens);
    expect(cssMap['--background'], isNotNull);
    expect(cssMap['--primary'], isNotNull);

    final themed = injectHostThemeIntoBundleHtml(
      '<html><head><title>x</title></head><body>hi</body></html>',
      'dark',
      cssMap,
    );
    expect(themed, contains('id="rcodex-host-theme"'));
    expect(themed, contains('color-scheme: dark;'));

    final shell = buildPluginHostShellHtml(
      themedBundleHtml: themed,
      title: 'Token Pulse',
    );
    expect(shell, contains('sandbox="allow-scripts allow-forms"'));
    expect(shell, contains('ev.source !== frame.contentWindow'));
    expect(shell, contains('rcodexPluginBridge'));
  });

  test('PluginSlotRegistry 6 大槽位提取、LRU 淘汰与遥测轮询节流', () {
    final slots = extractActivePluginSlots([
      _tokenPulsePlugin(placement: 'status.bar'),
    ]);
    expect(slots.statusBarPanels.length, 1);
    expect(slots.drawerPanels.length, 1);
    expect(slots.commands.length, 1);

    final lru = touchPluginLruSlotKeys(['a', 'b', 'c'], 'd', maxAlive: 3);
    expect(lru, ['b', 'c', 'd']);

    expect(
      resolveTelemetryPollInterval(
        hasActiveTelemetryPanels: true,
        isVisible: true,
        hasRunningSession: true,
      ),
      const Duration(seconds: 2),
    );
    expect(
      resolveTelemetryPollInterval(
        hasActiveTelemetryPanels: true,
        isVisible: true,
        hasRunningSession: false,
      ),
      const Duration(seconds: 8),
    );
    expect(
      resolveTelemetryPollInterval(
        hasActiveTelemetryPanels: false,
        isVisible: true,
        hasRunningSession: true,
      ),
      isNull,
    );
  });

  testWidgets('PluginStatusBarStrip 渲染 Token Pulse 胶囊并实时转发遥测事件', (
    tester,
  ) async {
    final client = MockClient((req) async {
      if (req.url.path == '/user-plugins/liuwei.token-pulse/panels/pulse/bundle') {
        return http.Response('<html><body>ok</body></html>', 200);
      }
      return http.Response('{}', 200);
    });
    addTearDown(client.close);

    final controller = PluginHostController();
    addTearDown(controller.dispose);
    controller.setPlugins([_tokenPulsePlugin(placement: 'status.bar')]);

    final receivedTelemetry = <Object?>[];
    final unsub = controller.registerTelemetryListener(
      'liuwei.token-pulse',
      (eventName, payload) {
        if (eventName == 'session.usage.updated') {
          receivedTelemetry.add(payload);
        }
      },
    );
    addTearDown(unsub);

    controller.handleRealtimeEvent(
      SessionUsageUpdatedEvent(
        timestamp: DateTime.now().toIso8601String(),
        sessionId: 'sess-1',
        currentTps: 66.2,
        totalTokens: 1200,
      ),
    );
    expect(receivedTelemetry.length, 1);
    expect((receivedTelemetry.first as Map)['currentTps'], 66.2);

    await tester.pumpWidget(
      MaterialApp(
        theme: rcodexDesktopTheme(Brightness.light),
        home: PluginHostScope(
          controller: controller,
          child: const Scaffold(
            body: Column(
              children: [
                Expanded(child: SizedBox()),
                PluginStatusBarStrip(),
              ],
            ),
          ),
        ),
      ),
    );
    expect(find.text('Token Pulse'), findsOneWidget);

    // 确认 DesktopData 构造兼容
    final data = DesktopData(_ep, api: GatewayApi(environment: _Env(client)));
    expect(data.endpoint.token, 'tok-plugin');
  });

  test(
    'buildPluginHostShellHtml 转义 </script> 与行分隔符并内置 pendingOutbox 兜底缓冲',
    () {
      final shell = buildPluginHostShellHtml(
        themedBundleHtml:
            '<html><body><script>var x = "\u2028\u2029";</script><script>alert(1)</script></body></html>',
        title: 'Token <Pulse>',
      );
      final scriptStart = shell.indexOf('<script>');
      final scriptEnd = shell.lastIndexOf('</script>');
      expect(scriptStart, greaterThan(0));
      expect(scriptEnd, greaterThan(scriptStart));
      final innerScript = shell.substring(scriptStart + '<script>'.length, scriptEnd);
      expect(innerScript.contains('</script>'), isFalse);
      expect(innerScript.contains(r'\u003c/script\u003e'), isTrue);
      expect(innerScript.contains('\u2028'), isFalse);
      expect(innerScript.contains('\u2029'), isFalse);
      expect(innerScript.contains(r'\u2028'), isTrue);
      expect(innerScript.contains(r'\u2029'), isTrue);
      expect(innerScript, contains('pendingOutbox'));
      expect(innerScript, contains('flutterInAppWebViewPlatformReady'));
      expect(innerScript, contains('setInterval'));
    },
  );

  test(
    'PluginHostController 完整透传 session.usage.updated 字段并在注册后立即拉取 telemetry.getLive 快照',
    () async {
      var liveRpcCount = 0;
      var currentLiveTps = 48.5;
      final client = MockClient((req) async {
        if (req.url.path == '/user-plugins/liuwei.token-pulse/rpc') {
          liveRpcCount += 1;
          return http.Response(
            jsonEncode({
              'ok': true,
              'data': {
                'generatedAt': DateTime.now().toIso8601String(),
                'liveTps': currentLiveTps,
                'peakTps': 62.0,
                'avgTps': 40.0,
                'sessions': [
                  {
                    'id': 'sess-1',
                    'status': currentLiveTps > 0 ? 'running' : 'completed',
                    'currentTps': currentLiveTps,
                  },
                ],
              },
            }),
            200,
          );
        }
        return http.Response('{}', 404);
      });
      addTearDown(client.close);

      final controller = PluginHostController();
      addTearDown(controller.dispose);
      controller.setPlugins([_tokenPulsePlugin(placement: 'status.bar')]);
      controller.attachData(
        DesktopData(_ep, api: GatewayApi(environment: _Env(client))),
      );

      final received = <Map<String, dynamic>>[];
      final unsub = controller.registerTelemetryListener(
        'liuwei.token-pulse',
        (eventName, payload) {
          if (eventName == 'session.usage.updated' && payload is Map) {
            received.add(payload.cast<String, dynamic>());
          }
        },
      );
      addTearDown(unsub);

      // 注册监听后无需等 8s 慢轮询，应立即拉取一次 liveSnapshot
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(liveRpcCount, greaterThanOrEqualTo(1));
      final snapEvent = received.firstWhere(
        (m) => m.containsKey('liveSnapshot'),
      );
      expect((snapEvent['liveSnapshot'] as Map)['liveTps'], 48.5);

      // 实时 WS 增量事件应保留 peakTps、deltaOutputTokens 与完整 usage 明细
      controller.handleRealtimeEvent(
        SessionUsageUpdatedEvent(
          timestamp: '2026-12-14T02:40:00Z',
          updatedAt: '2026-12-14T02:40:00Z',
          sessionId: 'sess-1',
          model: 'gpt-5',
          provider: 'codex',
          currentTps: 53.4,
          peakTps: 68.1,
          avgTps: 44.2,
          deltaOutputTokens: 19,
          totalTokens: 2048,
          inputTokens: 1500,
          cachedInputTokens: 900,
          outputTokens: 500,
          reasoningTokens: 48,
        ),
      );
      final wsEvent = received.last;
      expect(wsEvent['updatedAt'], '2026-12-14T02:40:00Z');
      expect(wsEvent['currentTps'], 53.4);
      expect(wsEvent['peakTps'], 68.1);
      expect(wsEvent['avgTps'], 44.2);
      expect(wsEvent['deltaOutputTokens'], 19);
      expect((wsEvent['usage'] as Map)['output'], 500);
      expect((wsEvent['usage'] as Map)['reasoning'], 48);

      // 终态 session.usage.updated 应透传 status 且归零触发合并快照刷新
      currentLiveTps = 0;
      await Future<void>.delayed(const Duration(milliseconds: 550));
      final countBeforeTerminal = liveRpcCount;
      controller.handleRealtimeEvent(
        SessionUsageUpdatedEvent(
          timestamp: '2026-12-14T02:40:02Z',
          updatedAt: '2026-12-14T02:40:02Z',
          status: 'completed',
          sessionId: 'sess-1',
          currentTps: 0,
        ),
      );
      await Future<void>.delayed(const Duration(milliseconds: 60));
      expect(
        received.any((m) => m['status'] == 'completed' && m['currentTps'] == 0),
        isTrue,
      );
      expect(liveRpcCount, greaterThan(countBeforeTerminal));

      // 无产出时轮询返回 0 速率快照，应正常透传回落为 0
      await Future<void>.delayed(const Duration(milliseconds: 2200));
      final decayed = received.lastWhere((m) => m.containsKey('liveSnapshot'));
      expect((decayed['liveSnapshot'] as Map)['liveTps'], 0);
    },
  );
}
