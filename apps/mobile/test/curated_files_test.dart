import 'dart:async';
import 'dart:io';
import 'package:flutter/services.dart';
import 'package:remote_vibecoding_mobile/widgets/app_floating_surface.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_tokens.dart';
import 'package:remote_vibecoding_mobile/features/botgroups/ui/file_shortcuts.dart';
import 'package:remote_vibecoding_mobile/features/botgroups/ui/file_bar.dart';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:remote_vibecoding_mobile/features/botgroups/state/curated_files.dart';
import 'package:remote_vibecoding_mobile/features/botgroups/ui/file_timeline.dart';
import 'package:remote_vibecoding_mobile/features/botgroups/ui/file_thumbnail.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/services/gateway_api.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/l10n/app_text.dart';
import 'package:remote_vibecoding_mobile/l10n/app_locale_preset.dart';

Map<String, dynamic> row(int i) => {
  'id': '$i',
  'source': 'deliverables',
  'relativePath': 'dir/$i.md',
  'category': 'doc',
  'fileName': '$i.md',
  'updatedAt': DateUtils.dateOnly(
    DateTime.now(),
  ).add(const Duration(hours: 12, minutes: 30)).toIso8601String(),
};
const configValue = AuthConfig(
  baseUrl: 'http://localhost:8787',
  username: 'test',
  token: 'test',
);

class FakeApi extends CuratedFilesApi {
  FakeApi() : super(const GatewayApi(), configValue, 'g');
  @override
  Future<Map> page(
    FileQuery query,
    http.Client client, {
    int limit = 50,
  }) async => {
    'items': List.generate(
      18,
      (i) => i == 2
          ? {...row(i), 'category': 'web', 'fileName': 'demo.html'}
          : row(i),
    ),
    'counts': {'all': 18, 'other': 1, 'doc': 17, 'image': 0},
    'sourceCounts': {'all': 1234, 'deliverables': 18, 'attachments': 1216},
    'total': 18,
  };
  @override
  Future<Uint8List> preview(
    CuratedFile file,
    http.Client client, {
    bool thumb = false,
  }) async => utf8.encode('# Hello ${file.id}');
}

void main() {
  test('自然日跨年与近七天边界', () {
    final now = DateTime(2026, 12, 28);
    expect(
      [
        28,
        27,
        22,
        21,
        0,
      ].map((day) => filePeriod(DateTime(2026, 12, day), now)),
      ['今天', '昨天', '近 7 天', '本月', '2026-11'],
    );
    expect(filePeriod(DateTime(2025, 12, 31), DateTime(2026, 1, 1)), '昨天');
  });
  test('旧节点来源兼容、快速切换忽略迟到结果、分页单飞和原位重试', () async {
    final queries = <FileQuery>[];
    final tasks = <Completer<Map>>[];
    final c = CuratedFiles((q, client) {
      queries.add(q);
      final t = Completer<Map>();
      tasks.add(t);
      return t.future;
    });
    addTearDown(c.dispose);
    final initial = c.refresh();
    expect(queries.single.source, 'deliverables');
    c.filter(origin: 'attachments', search: ' test ', type: 'doc');
    expect(queries.last.q, 'test');
    expect(queries.last.category, 'doc');
    tasks.last.complete({
      'items': [
        row(2),
        {...row(1), 'source': 'attachments'},
      ],
      'nextCursor': 'c',
    });
    tasks.first.complete({
      'items': [row(0)],
    });
    await initial;
    expect(c.items.single.id, '1');
    final more = c.next();
    await c.next();
    expect(queries.length, 3);
    expect(queries.last.cursor, 'c');
    tasks.last.completeError(Exception());
    await more;
    expect(c.failed, true);
    expect(c.items.single.id, '1');
    final retry = c.next();
    tasks.last.complete({
      'items': [
        {...row(3), 'source': 'attachments'},
      ],
    });
    await retry;
    expect(c.items.length, 2);
    expect(c.failed, false);
  });
  test('缩略图参数、体积护栏、四路并发和排队取消', () async {
    final api = FakeApi();
    final f = CuratedFile({...row(0), 'category': 'image'});
    expect(api.fileUri(configValue, f, thumb: true).queryParameters, {
      'inline': '1',
      'variant': 'thumb',
      'w': '360',
      'path': 'dir/0.md',
      'scope': 'deliverables',
    });
    expect(
      CuratedFile({
        ...row(0),
        'category': 'image',
        'sizeBytes': 26 << 20,
      }).thumbnail,
      false,
    );
    expect(
      CuratedFile({
        ...row(0),
        'category': 'image',
        'tooLargeForPreview': true,
      }).thumbnail,
      false,
    );
    final queue = ThumbnailQueue();
    final tasks = <Completer<void>>[];
    Future<void> start() {
      final c = Completer<void>();
      tasks.add(c);
      return c.future;
    }

    for (var i = 0; i < 5; i++) {
      queue.enqueue(start);
    }
    queue.enqueue(start)();
    expect(tasks.length, 4);
    tasks.first.complete();
    await Future<void>.delayed(Duration.zero);
    expect(tasks.length, 5);
    for (final task in tasks.skip(1)) {
      task.complete();
    }
  });
  test('来源上限和截断数量', () {
    expect(fileCount(999), '999');
    expect(fileCount(1000), '1000+');
    expect(fileCount(1167), '1000+');
    expect(fileCount(42, truncated: true), '42+');
  });
  testWidgets('系统分享使用独立副本、去除目录并保留扩展名', (tester) async {
    const channel = MethodChannel('rcodex/image_gallery');
    final messenger = tester.binding.defaultBinaryMessenger;
    await tester.runAsync(() async {
      final dir = await Directory.systemTemp.createTemp('group-test-');
      try {
        String? shared;
        messenger.setMockMethodCallHandler(channel, (call) async {
          if (call.method == 'getSaveCacheDirectory') return dir.path;
          expect(call.method, 'shareGroupFile');
          shared = (call.arguments as Map)['path'] as String;
          return true;
        });
        final original = await File(
          '${dir.path}/original',
        ).writeAsString('preview');
        await shareGroupFile(original, '../a/b.html');
        await original.delete();
        expect(shared, startsWith('${dir.path}/group-share-'));
        expect(shared, endsWith('/b.html'));
        expect(await File(shared!).readAsString(), 'preview');
      } finally {
        messenger.setMockMethodCallHandler(channel, null);
        await dir.delete(recursive: true);
      }
    });
  });
  for (final en in [false, true]) {
    testWidgets('320px 搜筛保活、亮暗双语与沉浸连看 en=$en', (tester) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
        AppText.setLocalePreset(AppLocalePreset.system);
      });
      AppText.setLocalePreset(en ? AppLocalePreset.en : AppLocalePreset.zh);
      bool tree = false;
      await tester.pumpWidget(
        MaterialApp(
          theme: en
              ? AppThemeFactory.warmCharcoal()
              : AppThemeFactory.warmPaper(),
          home: Scaffold(
            body: StatefulBuilder(
              builder: (_, update) => IndexedStack(
                index: tree ? 1 : 0,
                children: [
                  FileTimeline(
                    api: FakeApi(),
                    onQuote: (_) {},
                    toggle: () => update(() => tree = true),
                  ),
                  TextButton(
                    onPressed: () => update(() => tree = false),
                    child: const Text('restore'),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byType(AppFloatingSurface), findsNWidgets(3));
      expect(find.byType(AppFloatingEdgeFade), findsOneWidget);
      expect(find.text(en ? 'Group files' : '群文件'), findsOneWidget);
      final track = find.byKey(const ValueKey('file-track'));
      final slider = find.byKey(const ValueKey('file-slider'));
      final tokens = tester.element(track).appThemeTokens;
      expect(tester.getTopLeft(track).dx, 16);
      expect(tester.getSize(track).height, 40);
      expect(tester.getSize(slider).height, 34);
      expect(
        (tester.widget<Container>(track).decoration as BoxDecoration).color,
        tokens.surfaceSoft,
      );
      expect(
        (tester.widget<Container>(slider).decoration as BoxDecoration).color,
        tokens.night ? tokens.surfaceRaised : tokens.surface,
      );
      expect(find.text('1000+'), findsNWidgets(2));
      expect(find.byIcon(Icons.chevron_right), findsNothing);
      expect(find.text('MD'), findsWidgets);
      expect(find.text('HTML'), findsOneWidget);
      expect(find.textContaining('12:30 ·'), findsWidgets);
      expect(find.textContaining(RegExp(r'\d\d-\d\d 12:30')), findsNothing);
      await tester.longPress(find.text('0.md'));
      await tester.pumpAndSettle();
      expect(find.text(en ? 'Quote in chat' : '引用到群聊'), findsOneWidget);
      expect(find.text(en ? 'Download' : '下载'), findsOneWidget);
      expect(find.text(en ? 'Share' : '分享'), findsOneWidget);
      await tester.tapAt(const Offset(10, 30));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.search));
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'hello');
      await tester.pump(const Duration(milliseconds: 250));
      await tester.tap(find.byIcon(Icons.tune_rounded));
      await tester.pumpAndSettle();
      expect(find.textContaining(en ? 'Other' : '其他'), findsOneWidget);
      expect(find.textContaining(en ? 'Images' : '图片'), findsNothing);
      await tester.tap(find.textContaining(en ? 'Documents' : '文档'));
      await tester.pumpAndSettle();
      await tester.tap(find.text(en ? 'Done' : '完成'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip(en ? 'Folders' : '目录树'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('restore'));
      await tester.pumpAndSettle();
      expect(find.text('hello'), findsOneWidget);
      expect(find.textContaining('×'), findsOneWidget);
      await tester.tap(find.text('0.md'));
      await tester.pumpAndSettle();
      expect(find.text('1 / 18'), findsOneWidget);
      await tester.tap(find.textContaining(en ? 'Next' : '下一份'));
      await tester.pumpAndSettle();
      expect(find.text('2 / 18'), findsOneWidget);
      await tester.pageBack();
      await tester.pumpAndSettle();
      await tester.pump(const Duration(seconds: 1));
      expect(tester.takeException(), isNull);
    });
  }
}
