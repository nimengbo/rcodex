import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/di/service_registry.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/taskbot.dart';
import 'package:remote_vibecoding_mobile/models/taskbot_worklog.dart';
import 'package:remote_vibecoding_mobile/services/bot_avatar_cache_service.dart';
import 'package:remote_vibecoding_mobile/services/gateway_api.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/widgets/taskbots/taskbot_avatar.dart';
import 'package:remote_vibecoding_mobile/widgets/taskbots/taskbot_avatar_picker_sheet.dart';
import 'package:shared_preferences/shared_preferences.dart';

// 1x1 透明 PNG 像素字节，确保 Image.memory 可真实完成解码验证。
final Uint8List _samplePngBytes = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
);

final Uint8List _samplePngBytesAlt = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

const _testConfig = AuthConfig(
  baseUrl: 'http://127.0.0.1:8787',
  username: 'admin',
  token: 'tok-avatar-test',
);

void main() {
  final previousOverrides = HttpOverrides.current;
  setUpAll(() {
    TestWidgetsFlutterBinding.ensureInitialized();
    HttpOverrides.global = null;
  });
  tearDownAll(() {
    HttpOverrides.global = previousOverrides;
  });

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    ServiceRegistry.botAvatarCache.resetMemoryCache();
  });

  group('BotAvatarCacheService 媒体缓存', () {
    test('支持内存命中、冷重启磁盘命中与并发请求去重', () async {
      final tempDir = await Directory.systemTemp.createTemp(
        'bot-avatar-cache-test-',
      );
      addTearDown(() async {
        if (await tempDir.exists()) {
          await tempDir.delete(recursive: true);
        }
      });

      var fetchCount = 0;
      final gate = Completer<Uint8List?>();
      final service1 = BotAvatarCacheService(
        rootDirectoryProvider: () async => tempDir,
        mediaFetcher: (config, path) {
          fetchCount += 1;
          return gate.future;
        },
      );

      // 并发发起 3 次同一头像请求，应合并为 1 次网络拉取。
      final f1 = service1.loadMediaBytes(
        _testConfig,
        '/taskbots/avatars/preset-pm.webp',
      );
      final f2 = service1.loadMediaBytes(
        _testConfig,
        '/taskbots/avatars/preset-pm.webp',
      );
      final f3 = service1.loadMediaBytes(
        _testConfig,
        '/taskbots/avatars/preset-pm.webp',
      );
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(fetchCount, 1);

      gate.complete(_samplePngBytes);
      final results = await Future.wait([f1, f2, f3]);
      for (final bytes in results) {
        expect(bytes, _samplePngBytes);
      }

      // 再次从内存命中。
      expect(
        service1.peekMediaBytes('/taskbots/avatars/preset-pm.webp'),
        _samplePngBytes,
      );
      expect(fetchCount, 1);

      // 模拟 App 冷重启：使用同一磁盘目录新建实例，不应再触发网络拉取。
      var coldStartFetchCount = 0;
      final service2 = BotAvatarCacheService(
        rootDirectoryProvider: () async => tempDir,
        mediaFetcher: (config, path) async {
          coldStartFetchCount += 1;
          return _samplePngBytesAlt;
        },
      );
      expect(
        service2.peekMediaBytes('/taskbots/avatars/preset-pm.webp'),
        isNull,
      );
      final diskBytes = await service2.loadMediaBytes(
        _testConfig,
        '/taskbots/avatars/preset-pm.webp',
      );
      expect(diskBytes, _samplePngBytes);
      expect(coldStartFetchCount, 0);
      // 命中磁盘后应回填至内存 LRU。
      expect(
        service2.peekMediaBytes('/taskbots/avatars/preset-pm.webp'),
        _samplePngBytes,
      );
    });

    test('拒绝非法头像路径并按 maxDiskFiles 淘汰旧缓存', () async {
      final tempDir = await Directory.systemTemp.createTemp(
        'bot-avatar-prune-test-',
      );
      addTearDown(() async {
        if (await tempDir.exists()) {
          await tempDir.delete(recursive: true);
        }
      });

      var now = DateTime.utc(2026, 12, 5, 10, 0, 0);
      var fetchCount = 0;
      final service = BotAvatarCacheService(
        rootDirectoryProvider: () async => tempDir,
        clock: () => now,
        maxDiskFiles: 2,
        mediaFetcher: (config, path) async {
          fetchCount += 1;
          return _samplePngBytes;
        },
      );

      expect(
        await service.loadMediaBytes(
          _testConfig,
          '/taskbots/avatars/../etc/passwd.png',
        ),
        isNull,
      );
      expect(
        await service.loadMediaBytes(_testConfig, '/other/avatar.png'),
        isNull,
      );
      expect(
        await service.loadMediaBytes(_testConfig, '/taskbots/avatars/evil.svg'),
        isNull,
      );
      expect(fetchCount, 0);

      await service.loadMediaBytes(_testConfig, '/taskbots/avatars/av-1111.png');
      now = now.add(const Duration(minutes: 6));
      await service.loadMediaBytes(_testConfig, '/taskbots/avatars/av-2222.png');
      now = now.add(const Duration(minutes: 6));
      await service.loadMediaBytes(_testConfig, '/taskbots/avatars/av-3333.png');

      final cacheDir = Directory('${tempDir.path}/taskbot-avatars-v1');
      final files = await cacheDir.list().where((e) => e is File).toList();
      expect(files.length, 2);
    });
  });

  group('BotAvatarCacheService 预设清单与 Bot 头像映射缓存', () {
    test('预设头像列表支持跨实例持久化、TTL 刷新与弱网过期兜底', () async {
      final now = DateTime.utc(2026, 12, 5, 12, 0, 0);
      var loaderCalls = 0;
      final presets = [
        const TaskBotPresetAvatarModel(
          id: 'pm',
          name: '产品经理',
          role: 'PM',
          mediaUrl: '/taskbots/avatars/preset-pm.webp',
        ),
      ];

      final service1 = BotAvatarCacheService(
        clock: () => now,
        presetCacheTtl: const Duration(hours: 24),
      );
      final loaded1 = await service1.getPresetAvatars(
        _testConfig,
        loader: () async {
          loaderCalls += 1;
          return presets;
        },
      );
      expect(loaded1.length, 1);
      expect(loaderCalls, 1);

      // 模拟冷重启：未超过 TTL，应直接命中持久化缓存，不再调用 loader。
      final service2 = BotAvatarCacheService(
        clock: () => now.add(const Duration(hours: 2)),
        presetCacheTtl: const Duration(hours: 24),
      );
      final loaded2 = await service2.getPresetAvatars(
        _testConfig,
        loader: () async {
          loaderCalls += 1;
          return presets;
        },
      );
      expect(loaded2.single.id, 'pm');
      expect(loaderCalls, 1);

      // 超过 TTL 且网络报错时，仍应兜底返回过期缓存，避免弹窗白屏报错。
      final service3 = BotAvatarCacheService(
        clock: () => now.add(const Duration(hours: 25)),
        presetCacheTtl: const Duration(hours: 24),
      );
      final fallback = await service3.getPresetAvatars(
        _testConfig,
        loader: () async {
          loaderCalls += 1;
          throw Exception('offline');
        },
      );
      expect(fallback.single.id, 'pm');
      expect(loaderCalls, 2);
    });

    test('Bot 头像配置映射支持持久化和同步兜底解析', () async {
      final service1 = BotAvatarCacheService();
      await service1.saveBotAvatarsFromBots(_testConfig, const [
        TaskBotModel(
          id: 'bot-pm',
          name: 'PM',
          avatar: TaskBotAvatarConfig(
            mascot: 'orca',
            palette: 'ocean',
            mediaUrl: '/taskbots/avatars/preset-pm.webp',
          ),
        ),
      ]);
      await service1.putBotAvatar(
        _testConfig,
        'bot-fe',
        const TaskBotAvatarConfig(
          mascot: 'fox',
          palette: 'iris',
          mediaUrl: '/taskbots/avatars/preset-frontend.webp',
        ),
      );

      final service2 = BotAvatarCacheService();
      expect(service2.getBotAvatar(_testConfig, 'bot-pm'), isNull);
      await service2.loadBotAvatars(_testConfig);

      expect(
        service2.getBotAvatar(_testConfig, 'bot-pm')?.mediaUrl,
        '/taskbots/avatars/preset-pm.webp',
      );
      expect(
        service2
            .resolveAvatar(_testConfig, direct: null, botId: 'bot-fe')
            ?.mediaUrl,
        '/taskbots/avatars/preset-frontend.webp',
      );
    });
  });

  group('Widget 头像缓存集成验证', () {
    testWidgets('TaskBotAvatar 命中缓存后重建与跨实例不再重复拉取网络', (tester) async {
      final tempDir = await tester.runAsync(
        () => Directory.systemTemp.createTemp('bot-avatar-widget-test-'),
      );
      addTearDown(() => tester.runAsync(() async {
        if (tempDir != null && await tempDir.exists()) {
          await tempDir.delete(recursive: true);
        }
      }));

      var networkHits = 0;
      final cache1 = BotAvatarCacheService(
        rootDirectoryProvider: () async => tempDir!,
        mediaFetcher: (config, path) async {
          networkHits += 1;
          return _samplePngBytes;
        },
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: Scaffold(
            body: TaskBotAvatarScope(
              config: _testConfig,
              child: TaskBotAvatar(
                avatar: const TaskBotAvatarConfig(
                  mediaUrl: '/taskbots/avatars/av-widget1234.png',
                ),
                size: 44,
                cacheService: cache1,
              ),
            ),
          ),
        ),
      );
      for (var i = 0; i < 40; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        await tester.pump(const Duration(milliseconds: 16));
        if (find.byType(Image).evaluate().isNotEmpty) break;
      }
      await tester.pumpAndSettle();
      expect(networkHits, 1);
      expect(find.byType(Image), findsOneWidget);

      // 模拟重启后新缓存服务实例，同一图片应直接走磁盘缓存，networkHits 为 0。
      var restartHits = 0;
      final cache2 = BotAvatarCacheService(
        rootDirectoryProvider: () async => tempDir!,
        mediaFetcher: (config, path) async {
          restartHits += 1;
          return _samplePngBytes;
        },
      );

      // 真实磁盘读取须在非虚拟时钟区完成，随后验证组件命中同一份缓存。
      final restored = await tester.runAsync(
        () => cache2.loadMediaBytes(_testConfig, '/taskbots/avatars/av-widget1234.png'),
      );
      expect(restored, orderedEquals(_samplePngBytes));
      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: Scaffold(
            body: TaskBotAvatarScope(
              config: _testConfig,
              child: TaskBotAvatar(
                avatar: const TaskBotAvatarConfig(
                  mediaUrl: '/taskbots/avatars/av-widget1234.png',
                ),
                size: 44,
                cacheService: cache2,
              ),
            ),
          ),
        ),
      );
      for (var i = 0; i < 40; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        await tester.pump(const Duration(milliseconds: 16));
        if (find.byType(Image).evaluate().isNotEmpty) break;
      }
      await tester.pumpAndSettle();
      expect(restartHits, 0);
      expect(find.byType(Image), findsOneWidget);
    });

    testWidgets('TaskBotAvatarPickerSheet 重复打开仅拉取一次预设头像列表', (tester) async {
      final tempDir = await tester.runAsync(
        () => Directory.systemTemp.createTemp('bot-avatar-picker-cache-test-'),
      );
      addTearDown(() => tester.runAsync(() async {
        if (tempDir != null && await tempDir.exists()) {
          await tempDir.delete(recursive: true);
        }
      }));

      var presetRequests = 0;
      var mediaRequests = 0;
      final server = await tester.runAsync(() async {
        final srv = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
        srv.listen((req) async {
          if (req.uri.path == '/taskbots/preset-avatars') {
            presetRequests += 1;
            req.response.statusCode = 200;
            req.response.headers.contentType = ContentType.json;
            req.response.headers.set(HttpHeaders.connectionHeader, 'close');
            req.response.write(
              jsonEncode({
                'ok': true,
                'avatars': [
                  {
                    'id': 'pm',
                    'name': '产品经理',
                    'role': 'PM',
                    'mediaUrl': '/taskbots/avatars/preset-pm.webp',
                    'mediaKind': 'image',
                    'mascot': 'orca',
                    'accessory': 'spark',
                    'palette': 'ocean',
                  },
                ],
              }),
            );
            await req.response.close();
            return;
          }
          if (req.uri.path == '/taskbots/avatars/preset-pm.webp') {
            mediaRequests += 1;
            req.response.statusCode = 200;
            req.response.headers.set(HttpHeaders.connectionHeader, 'close');
            req.response.add(_samplePngBytes);
            await req.response.close();
            return;
          }
          req.response.statusCode = 404;
          await req.response.close();
        });
        return srv;
      });
      addTearDown(() => tester.runAsync(() => server!.close(force: true)));

      final config = AuthConfig(
        baseUrl: 'http://${server!.address.address}:${server.port}',
        username: 'admin',
        token: 'tok-picker',
      );
      const api = GatewayApi(requestTimeout: Duration(seconds: 2));
      final cache = BotAvatarCacheService(
        rootDirectoryProvider: () async => tempDir!,
        gatewayApi: api,
      );
      const bot = TaskBotModel(id: 'bot-1', name: 'PM');

      await tester.pumpWidget(
        MaterialApp(
          theme: AppThemeFactory.warmPaper(),
          home: Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: FilledButton(
                  onPressed: () {
                    unawaited(
                      showTaskBotAvatarPickerSheet(
                        context,
                        config: config,
                        bot: bot,
                        gatewayApi: api,
                        cacheService: cache,
                      ),
                    );
                  },
                  child: const Text('打开弹窗'),
                ),
              ),
            ),
          ),
        ),
      );

      // 第一次打开弹窗：触发 1 次预设清单请求与 1 次头像媒体请求。
      await tester.tap(find.text('打开弹窗'));
      for (var i = 0; i < 60; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        await tester.pump(const Duration(milliseconds: 16));
        if (find
                .byKey(const ValueKey('taskbot-preset-avatar-pm'))
                .evaluate()
                .isNotEmpty &&
            find.byType(Image).evaluate().isNotEmpty) {
          break;
        }
      }
      await tester.pumpAndSettle();
      expect(presetRequests, 1);
      expect(mediaRequests, 1);

      // 关闭弹窗后第二次打开：预设清单与头像媒体均直接命中缓存，不再增加请求次数。
      Navigator.of(tester.element(find.text('保存头像'))).pop();
      await tester.pumpAndSettle();

      await tester.tap(find.text('打开弹窗'));
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('taskbot-preset-avatar-pm')),
        findsOneWidget,
      );
      expect(presetRequests, 1);
      expect(mediaRequests, 1);

      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 11));
    });
  });
}
