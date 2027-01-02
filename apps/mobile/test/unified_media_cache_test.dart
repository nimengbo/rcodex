import 'package:remote_vibecoding_mobile/services/attachment_file_cache_service.dart';
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:remote_vibecoding_mobile/models/app_cache_usage.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'package:remote_vibecoding_mobile/models/chat_image.dart';
import 'package:remote_vibecoding_mobile/models/gateway_namespace.dart';
import 'package:remote_vibecoding_mobile/models/session_attachment.dart';
import 'package:remote_vibecoding_mobile/screens/settings_screen.dart';
import 'package:remote_vibecoding_mobile/services/app_cache_management_service.dart';
import 'package:remote_vibecoding_mobile/services/bot_avatar_cache_service.dart';
import 'package:remote_vibecoding_mobile/services/chat_image_disk_index.dart';
import 'package:remote_vibecoding_mobile/services/chat_image_loader.dart';
import 'package:remote_vibecoding_mobile/services/external_favicon_cache_service.dart';
import 'package:remote_vibecoding_mobile/services/gateway_namespace_repository.dart';
import 'package:remote_vibecoding_mobile/services/generated_image_cache_service.dart';
import 'package:remote_vibecoding_mobile/services/local_storage_service.dart';
import 'package:remote_vibecoding_mobile/widgets/app_toast.dart';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_file_actions.dart';
import 'package:shared_preferences/shared_preferences.dart';

final Uint8List _pngA = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
);

final Uint8List _pngB = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

void main() {
  late Directory root;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    root = await Directory.systemTemp.createTemp('unified-media-cache-test-');
  });

  tearDown(() async {
    AppToast.dismiss();
    if (await root.exists()) {
      await root.delete(recursive: true);
    }
  });

  test('默认 LRU 扩容为 512 MB / 60 天，单图超过 15 MB 不落盘', () async {
    expect(GeneratedImageCacheService.defaultMaxBytes, 512 * 1024 * 1024);
    expect(GeneratedImageCacheService.defaultMaxAge, const Duration(days: 60));

    final cache = GeneratedImageCacheService(
      rootDirectoryProvider: () async => root,
    );
    final hugeBytes = Uint8List(maxChatImageDiskCacheBytes + 128);
    final source = ChatImageSourceModel(
      originalSource: 'huge.png',
      displayLabel: 'huge',
      uri: Uri.parse('https://images.example/huge.png'),
      namespaceId: 'ns-huge',
      sessionId: 'sess-huge',
    );

    await http.runWithClient(
      () async {
        final resolved = await resolveChatImage(source, cache);
        expect(resolved, isNotNull);
        expect(resolved!.provider, isA<MemoryImage>());
        expect((await cache.getUsage()).fileCount, 0);
      },
      () => MockClient((_) async => http.Response.bytes(hugeBytes, 200)),
    );
  });

  test('研发群附件图片按网关与群隔离落盘，命中后零网络请求', () async {
    const configA = AuthConfig(
      baseUrl: 'https://relay.example/gw-aaaa1111bbbb2222',
      username: 'admin',
      token: 'tok-a',
    );
    const configB = AuthConfig(
      baseUrl: 'https://relay.example/gw-cccc3333dddd4444',
      username: 'admin',
      token: 'tok-b',
    );
    const attachment = SessionAttachmentModel(
      id: 'att-1',
      originalName: 'spec.png',
      mimeType: 'image/png',
      size: 68,
      kind: 'image',
      relativePath: '.rcodex/spec.png',
      absolutePath: '/tmp/spec.png',
    );

    final srcA = buildBotGroupAttachmentImageSource(
      config: configA,
      groupId: 'grp-1',
      attachment: attachment,
    );
    final srcB = buildBotGroupAttachmentImageSource(
      config: configB,
      groupId: 'grp-1',
      attachment: attachment,
    );
    expect(srcA.namespaceId, 'gw-aaaa1111bbbb2222');
    expect(srcB.namespaceId, 'gw-cccc3333dddd4444');
    expect(srcA.sessionId, 'botgroup:grp-1');
    expect(srcA.revalidateWithEtag, isFalse);

    const directA = AuthConfig(
      baseUrl: 'https://gw-a.local:8787',
      username: 'admin',
      token: 'tok-a',
    );
    const directB = AuthConfig(
      baseUrl: 'https://gw-b.local:8787',
      username: 'admin',
      token: 'tok-b',
    );
    final directSrcA = buildBotGroupAttachmentImageSource(
      config: directA,
      groupId: 'grp-1',
      attachment: attachment,
    );
    final directSrcB = buildBotGroupAttachmentImageSource(
      config: directB,
      groupId: 'grp-1',
      attachment: attachment,
    );

    var requests = 0;
    await http.runWithClient(
      () async {
        final cache1 = GeneratedImageCacheService(
          rootDirectoryProvider: () async => root,
        );
        final first = await resolveChatImage(directSrcA, cache1);
        expect(first?.provider, isA<FileImage>());
        expect(requests, 1);

        // 模拟冷重启：新缓存实例直接从磁盘读取，零网络请求。
        final cache2 = GeneratedImageCacheService(
          rootDirectoryProvider: () async => root,
        );
        final second = await resolveChatImage(directSrcA, cache2);
        expect(second?.provider, isA<FileImage>());
        expect(requests, 1);

        // 切到不同网关时隔离不串图，必须重新请求网关 B。
        final fromB = await resolveChatImage(directSrcB, cache2);
        expect(fromB?.provider, isA<FileImage>());
        expect(requests, 2);
      },
      () => MockClient((_) async {
        requests += 1;
        return http.Response.bytes(_pngA, 200);
      }),
    );
  });

  test('研发群可覆盖图片先出缓存再后台 ETag/304 弱校验并静默替换', () async {
    const config = AuthConfig(
      baseUrl: 'http://127.0.0.1:8787',
      username: 'admin',
      token: 'tok-files',
    );
    const entry = BotGroupFileEntryModel(
      name: 'preview.png',
      kind: 'file',
      path: 'preview.png',
      size: 68,
    );
    final source = buildBotGroupFileImageSource(
      config: config,
      groupId: 'grp-files',
      scope: BotGroupFileScope.deliverables,
      entry: entry,
      namespaceId: 'ns-1',
    );
    expect(source.revalidateWithEtag, isTrue);

    var serverMode = 'v1';
    final seenIfNoneMatch = <String?>[];
    await http.runWithClient(
      () async {
        final cache1 = GeneratedImageCacheService(
          rootDirectoryProvider: () async => root,
        );
        final initial = await resolveChatImage(source, cache1);
        expect(
          await (initial!.provider as FileImage).file.readAsBytes(),
          _pngA,
        );
        final diskMeta = await findChatImageOnDisk(source, cache1);
        expect(diskMeta?.etag, '"etag-v1"');

        // 阶段 1：服务端返回 304，先出缓存且不触发静默替换。
        serverMode = '304';
        var revalidatedCalls = 0;
        final cache2 = GeneratedImageCacheService(
          rootDirectoryProvider: () async => root,
        );
        final cached = await resolveChatImage(
          source,
          cache2,
          onRevalidated: (_) {
            revalidatedCalls += 1;
          },
        );
        expect(
          await (cached!.provider as FileImage).file.readAsBytes(),
          _pngA,
        );
        await Future<void>.delayed(const Duration(milliseconds: 30));
        expect(seenIfNoneMatch.last, '"etag-v1"');
        expect(revalidatedCalls, 0);

        // 阶段 2：文件被覆盖，服务端返回 200 新图，先出旧图再回调静默替换新图。
        serverMode = 'v2';
        final updatedCompleter = Completer<ResolvedChatImage>();
        final cache3 = GeneratedImageCacheService(
          rootDirectoryProvider: () async => root,
        );
        final beforeUpdate = await resolveChatImage(
          source,
          cache3,
          onRevalidated: updatedCompleter.complete,
        );
        expect(
          await (beforeUpdate!.provider as FileImage).file.readAsBytes(),
          _pngA,
        );
        final updated = await updatedCompleter.future.timeout(
          const Duration(seconds: 2),
        );
        expect(
          await (updated.provider as FileImage).file.readAsBytes(),
          _pngB,
        );
        final nextMeta = await findChatImageOnDisk(source, cache3);
        expect(nextMeta?.etag, '"etag-v2"');
      },
      () => MockClient((request) async {
        seenIfNoneMatch.add(request.headers['If-None-Match']);
        if (serverMode == '304') {
          return http.Response('', 304, headers: {'etag': '"etag-v1"'});
        }
        if (serverMode == 'v2') {
          return http.Response.bytes(
            _pngB,
            200,
            headers: {'etag': '"etag-v2"', 'content-type': 'image/png'},
          );
        }
        return http.Response.bytes(
          _pngA,
          200,
          headers: {'etag': '"etag-v1"', 'content-type': 'image/png'},
        );
      }),
    );
  });

  test('ExternalFaviconCacheService 支持磁盘持久化、占用统计与全量清理', () async {
    var fetches = 0;
    final uri = Uri.parse('https://openai.com/favicon.ico');
    final service1 = ExternalFaviconCacheService(
      rootDirectoryProvider: () async => root,
      fetcher: (_) async {
        fetches += 1;
        return _pngA;
      },
    );
    expect(await service1.loadFaviconBytes(uri), _pngA);
    expect(fetches, 1);

    final service2 = ExternalFaviconCacheService(
      rootDirectoryProvider: () async => root,
      fetcher: (_) async {
        fetches += 1;
        return _pngB;
      },
    );
    expect(await service2.loadFaviconBytes(uri), _pngA);
    expect(fetches, 1);

    final usageBefore = await service2.getUsage();
    expect(usageBefore.fileCount, 1);
    expect(usageBefore.bytes, _pngA.length);

    await service2.clearAll();
    final usageAfter = await service2.getUsage();
    expect(usageAfter.fileCount, 0);
    expect(usageAfter.bytes, 0);
  });

  test('AppCacheManagementService 聚合图片、Bot头像与Favicon占用并统一清理', () async {
    final imageCache = GeneratedImageCacheService(
      rootDirectoryProvider: () async => root,
    );
    final avatarCache = BotAvatarCacheService(
      rootDirectoryProvider: () async => root,
      mediaFetcher: (_, _) async => _pngA,
    );
    final faviconCache = ExternalFaviconCacheService(
      rootDirectoryProvider: () async => root,
      fetcher: (_) async => _pngB,
    );
    final manager = AppCacheManagementService(
      imageCache: imageCache,
      inlineThumbCache: GeneratedImageCacheService(rootDirectoryProvider: () async => root),
      inlineOriginalCache: GeneratedImageCacheService(rootDirectoryProvider: () async => root),
      attachmentCache: AttachmentFileCacheService(rootDirectoryProvider: () async => root),
      avatarCache: avatarCache,
      faviconCache: faviconCache,
    );

    await avatarCache.loadMediaBytes(
      const AuthConfig(
        baseUrl: 'http://127.0.0.1:8787',
        username: 'admin',
        token: 'tok',
      ),
      '/taskbots/avatars/preset-pm.webp',
    );
    await faviconCache.loadFaviconBytes(
      Uri.parse('https://example.com/favicon.ico'),
    );

    final before = await manager.loadUsage(namespaceId: 'ns-1');
    expect(before.avatarFileCount, 1);
    expect(before.faviconFileCount, 1);
    expect(before.totalFileCount, 2);
    expect(before.totalBytes, _pngA.length + _pngB.length);

    await manager.clearAll();
    final after = await manager.loadUsage(namespaceId: 'ns-1');
    expect(after.totalFileCount, 0);
    expect(after.totalBytes, 0);
  });

  testWidgets('设置页展示图片/头像缓存总占用并支持二次确认一键清理刷新', (tester) async {
    final fakeCache = _FakeSettingsCacheManagement();
    final namespace = GatewayNamespace(
      id: 'space-a',
      name: '默认空间',
      config: const AuthConfig(
        baseUrl: 'http://127.0.0.1:8787',
        username: 'admin',
        token: 'tok',
      ),
    );

    await tester.pumpWidget(
      MaterialApp(
        home: SettingsScreen(
          namespace: namespace,
          namespaceRepository: GatewayNamespaceRepository(),
          storageService: LocalStorageService(),
          onNamespaceChanged: (_) {},
          serviceStatusLabel: '已连接',
          lastRefreshAt: DateTime(2026, 12, 5, 18, 0),
          cacheManagement: fakeCache,
        ),
      ),
    );
    await tester.pumpAndSettle();

    final storageRow = find.byKey(
      const ValueKey('settings-storage-cache-action'),
    );
    await tester.scrollUntilVisible(
      storageRow,
      180,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    expect(find.text('2.50 MB'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('settings-quick-clear-cache-action')),
      findsNothing,
    );

    // 点击存储与缓存进入独立管理页完成全部清理，返回后体积自动刷新为 0 B
    await tester.tap(storageRow);
    await tester.pumpAndSettle();
    final clearAllBtn = find.byKey(const ValueKey('cache-clear-all-action'));
    await tester.scrollUntilVisible(
      clearAllBtn,
      180,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    await tester.tap(clearAllBtn);
    await tester.pumpAndSettle();

    expect(find.textContaining('不会删除服务端会话'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, '清理'));
    await tester.pumpAndSettle();

    expect(fakeCache.clearAllCalls, 1);
    expect(find.text('缓存已清理'), findsOneWidget);
    AppToast.dismiss();
    await tester.pump();

    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('0 B'), findsOneWidget);
  });
}

class _FakeSettingsCacheManagement implements AppCacheManagement {
  int clearAllCalls = 0;
  bool _cleared = false;

  @override
  Future<AppCacheUsage> loadUsage({required String namespaceId}) async {
    return AppCacheUsage(
      imageBytes: _cleared ? 0 : 2 * 1024 * 1024,
      imageFileCount: _cleared ? 0 : 3,
      currentNamespaceImageBytes: _cleared ? 0 : 1024 * 1024,
      currentNamespaceImageFileCount: _cleared ? 0 : 2,
      avatarBytes: _cleared ? 0 : 512 * 1024,
      avatarFileCount: _cleared ? 0 : 2,
      faviconBytes: 0,
      faviconFileCount: 0,
      lastClearedAt: _cleared ? DateTime.utc(2026, 12, 5, 18, 15) : null,
    );
  }

  @override
  Future<void> clearNamespace(String namespaceId) async {}

  @override
  Future<void> clearAll() async {
    clearAllCalls += 1;
    _cleared = true;
  }
}
