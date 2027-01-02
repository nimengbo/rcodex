// ignore_for_file: depend_on_referenced_packages

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_desktop/gateway/desktop_data.dart';
import 'package:rcodex_desktop/views/launcher/unified_launcher_model.dart';
import 'package:rcodex_desktop/views/launcher/unified_launcher_view.dart';
import 'package:rcodex_desktop/views/local_files/local_files_controller.dart';
import 'package:rcodex_desktop/views/local_files/local_files_view.dart';
import 'package:rcodex_desktop/views/local_files/quote_to_chat_popover.dart';
import 'package:rcodex_desktop/views/local_files/quote_to_chat_store.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_protocol/models/directory_entry.dart';
import 'package:rcodex_protocol/models/taskbot.dart';
import 'package:rcodex_protocol/models/workspace_directory_page.dart';
import 'package:rcodex_protocol/models/workspace_file_reference.dart';
import 'package:rcodex_protocol/models/workspace_roots.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

void main() {
  group('WorkspaceRootsModel 解析 items 与兼容旧响应', () {
    test('完整解析 items 与 configuredRoots', () {
      final model = WorkspaceRootsModel.fromJson({
        'roots': ['/repo', '/tmp/shared'],
        'defaultRoot': '/repo',
        'configuredRoots': ['/tmp/shared'],
        'items': [
          {
            'path': '/repo',
            'label': '主仓库',
            'kind': 'builtin',
            'removable': false,
            'writable': true,
          },
          {
            'path': '/tmp/shared',
            'label': '共享目录',
            'kind': 'configured',
            'removable': true,
            'writable': false,
          },
        ],
      });
      expect(model.items.length, 2);
      expect(model.items.first.displayLabel, '主仓库');
      expect(model.items.last.removable, isTrue);
      expect(model.configuredRoots, ['/tmp/shared']);
    });

    test('兼容旧网关仅返回 roots 字符串列表', () {
      final legacy = WorkspaceRootsModel.fromJson({
        'roots': ['/workspace/app'],
      });
      expect(legacy.defaultRoot, '/workspace/app');
      expect(legacy.items.length, 1);
      expect(legacy.items.single.displayLabel, 'app');
      expect(legacy.items.single.removable, isFalse);
    });
  });

  group('LauncherSubmitGuard 与草稿/排序/提及', () {
    test('LauncherSubmitGuard 同步防重入锁杜绝连点双发', () {
      final guard = LauncherSubmitGuard();
      expect(guard.locked, isFalse);
      expect(guard.tryAcquire(), isTrue);
      expect(guard.locked, isTrue);
      expect(guard.tryAcquire(), isFalse);
      guard.release();
      expect(guard.tryAcquire(), isTrue);
    });

    test('applySentTargetToLauncherDraft 跨视图发送不误清独立启动台草稿，去重上限 8', () {
      const initialDraft = LauncherDraft(
        prompt: '尚未发送的独立草稿',
        mode: LauncherMode.direct,
        workspacePath: '/repo',
      );
      var prefs = const LauncherPrefs();
      for (var i = 0; i < 10; i++) {
        final next = applySentTargetToLauncherDraft(
          currentDraft: initialDraft,
          currentPrefs: prefs,
          mode: LauncherMode.botgroup,
          targetId: 'g$i',
          clearDraft: false,
        );
        // 跨视图发送必须保留独立草稿
        expect(next.draft.prompt, '尚未发送的独立草稿');
        prefs = next.prefs;
      }
      expect(prefs.recentGroupIds.length, kLauncherMaxRecentItems);
      expect(prefs.recentGroupIds.first, 'g9');

      // 启动台自身发送成功时才清空草稿
      final cleared = applySentTargetToLauncherDraft(
        currentDraft: initialDraft,
        currentPrefs: prefs,
        mode: LauncherMode.direct,
        workspacePath: '/repo2',
        clearDraft: true,
      );
      expect(cleared.draft.prompt, isEmpty);
      expect(cleared.prefs.recentWorkspaces.first, '/repo2');
    });

    test('spaceKey 隔离本机与远程，@ 提及精准提取有效 handle 与 @all', () {
      expect(
        launcherSpaceKey(
          const AuthConfig(
            baseUrl: 'http://127.0.0.1:49200',
            username: 'u',
            token: 't',
          ),
        ),
        'local',
      );
      expect(
        launcherSpaceKey(
          const AuthConfig(
            baseUrl: 'https://gw.example.com:8443/api',
            username: 'u',
            token: 't',
          ),
        ),
        'https://gw.example.com:8443',
      );

      const members = [
        BotGroupMemberModel(botId: 'b1', handle: 'rd-lead', name: '架构师'),
        BotGroupMemberModel(botId: 'b2', handle: 'qa', name: '测试'),
      ];
      expect(
        extractBotGroupMentionHandles('请 @架构师 和 @qa 看下，顺便 @全体成员', members),
        containsAll(['rd-lead', 'qa', 'all']),
      );
    });

    test('rankLauncherTaskBots 最近使用优先并过滤禁用项', () {
      final bots = [
        const TaskBotModel(id: 'b1', name: 'Alpha', enabled: true),
        const TaskBotModel(id: 'b2', name: 'Beta', enabled: false),
        const TaskBotModel(id: 'b3', name: 'Gamma', enabled: true),
      ];
      final ranked = rankLauncherTaskBots(bots, ['b3']);
      expect(ranked.map((b) => b.id).toList(), ['b3', 'b1']);
    });
  });

  group('LocalFilesController 懒加载分页与 epoch 防竞态', () {
    test('默认不自动展开目录；切根丢弃在途旧响应；分页加载更多累积条目', () async {
      final slowOldRoot = Completer<WorkspaceDirectoryPageModel>();
      var rootAStarted = false;

      final controller = LocalFilesController(
        loadRoots: () async => WorkspaceRootsModel.fromRoots(['/rootA', '/rootB']),
        loadPlaces: () async => const [],
        loadPage: ({
          required rootPath,
          required path,
          required sort,
          required offset,
          required limit,
          required refresh,
        }) async {
          if (rootPath == '/rootA') {
            rootAStarted = true;
            return slowOldRoot.future;
          }
          if (offset == 0) {
            return const WorkspaceDirectoryPageModel(
              path: '',
              total: 2,
              offset: 0,
              limit: 200,
              hasMore: true,
              nextOffset: 1,
              entries: [
                DirectoryEntryModel(
                  name: 'a.dart',
                  path: 'a.dart',
                  type: 'file',
                  size: 10,
                  modifiedAt: null,
                ),
              ],
            );
          }
          return const WorkspaceDirectoryPageModel(
            path: '',
            total: 2,
            offset: 1,
            limit: 200,
            hasMore: false,
            entries: [
              DirectoryEntryModel(
                name: 'b.dart',
                path: 'b.dart',
                type: 'file',
                size: 20,
                modifiedAt: null,
              ),
            ],
          );
        },
        searchFiles: ({required rootPath, required query}) async => const [
          WorkspaceFileReferenceModel(
            name: 'hit.dart',
            path: 'hit.dart',
            size: 12,
            modifiedAt: null,
          ),
        ],
      );
      addTearDown(controller.dispose);

      await controller.initialize();
      // 初始化后默认不自动选中/展开任何目录
      expect(controller.activeRoot, isNull);
      expect(controller.expanded, isEmpty);

      final pendingA = controller.selectRoot('/rootA');
      expect(rootAStarted, isTrue);
      await controller.selectRoot('/rootB');
      slowOldRoot.complete(
        const WorkspaceDirectoryPageModel(
          path: '',
          total: 1,
          offset: 0,
          limit: 200,
          hasMore: false,
          entries: [
            DirectoryEntryModel(
              name: 'stale.dart',
              path: 'stale.dart',
              type: 'file',
              size: 1,
              modifiedAt: null,
            ),
          ],
        ),
      );
      await pendingA;
      expect(controller.activeRoot, '/rootB');
      expect(controller.nodes['']!.entries.map((e) => e.name), ['a.dart']);

      await controller.loadDirectory('', loadMore: true);
      expect(
        controller.nodes['']!.entries.map((e) => e.name),
        ['a.dart', 'b.dart'],
      );
      expect(controller.nodes['']!.hasMore, isFalse);
    });

    test('updateSearchQuery 独立 _searchEpoch 防止旧搜索慢返回覆写清空或新词结果', () async {
      final fooCompleter = Completer<List<WorkspaceFileReferenceModel>>();
      final barCompleter = Completer<List<WorkspaceFileReferenceModel>>();
      final controller = LocalFilesController(
        loadRoots: () async => WorkspaceRootsModel.fromRoots(['/root']),
        loadPlaces: () async => const [],
        loadPage: ({
          required rootPath,
          required path,
          required sort,
          required offset,
          required limit,
          required refresh,
        }) async => const WorkspaceDirectoryPageModel(
          path: '',
          total: 0,
          offset: 0,
          limit: 200,
          hasMore: false,
          entries: [],
        ),
        searchFiles: ({required rootPath, required query}) =>
            query == 'foo' ? fooCompleter.future : barCompleter.future,
      );
      addTearDown(controller.dispose);

      await controller.initialize();
      await controller.selectRoot('/root');

      controller.updateSearchQuery('foo');
      await Future<void>.delayed(
        kLocalFilesSearchDebounce + const Duration(milliseconds: 40),
      );
      controller.updateSearchQuery('bar');
      await Future<void>.delayed(
        kLocalFilesSearchDebounce + const Duration(milliseconds: 40),
      );

      // bar 先返回
      barCompleter.complete(const [
        WorkspaceFileReferenceModel(
          name: 'bar.dart',
          path: 'bar.dart',
          size: 8,
          modifiedAt: null,
        ),
      ]);
      await Future<void>.delayed(const Duration(milliseconds: 10));
      expect(controller.searchResults.map((e) => e.name), ['bar.dart']);
      expect(controller.searching, isFalse);

      // foo 后返回，不得覆写 bar 结果
      fooCompleter.complete(const [
        WorkspaceFileReferenceModel(
          name: 'foo.dart',
          path: 'foo.dart',
          size: 8,
          modifiedAt: null,
        ),
      ]);
      await Future<void>.delayed(const Duration(milliseconds: 10));
      expect(controller.searchResults.map((e) => e.name), ['bar.dart']);

      // 清空搜索也不应被旧状态污染
      controller.updateSearchQuery('');
      expect(controller.searchResults, isEmpty);
      expect(controller.searching, isFalse);
    });

    test('敏感文件识别与路径拼接兼容 Windows/macOS 中文路径', () {
      expect(isSensitiveLocalFileName('.env'), isTrue);
      expect(isSensitiveLocalFileName('server.pem'), isTrue);
      expect(isSensitiveLocalFileName('README.md'), isFalse);

      expect(
        joinLocalFilesystemPath(r'C:\项目\rCodex', 'docs/设计 稿.md'),
        r'C:\项目\rCodex\docs\设计 稿.md',
      );
      expect(
        joinLocalFilesystemPath('/Users/demo/项目', 'docs/设计 稿.md'),
        '/Users/demo/项目/docs/设计 稿.md',
      );
    });
  });

  group('appendQuotedPath 与 QuoteToChatBus', () {
    test('保留原有草稿、含空格中文路径加反引号、重复引用去重', () {
      expect(appendQuotedPath('', '/tmp/readme.md'), '/tmp/readme.md ');
      expect(
        appendQuotedPath('请帮我看下', r'C:\工作区\设计 稿.md'),
        r'请帮我看下 `C:\工作区\设计 稿.md` ',
      );
      expect(
        appendQuotedPath('已引用 /tmp/a.md ', '/tmp/a.md'),
        '已引用 /tmp/a.md ',
      );

      final bus = QuoteToChatBus();
      bus.recordTarget(
        const RecentChatTarget(
          domain: QuoteTargetDomain.botgroup,
          id: 'g1',
          title: '设计群',
        ),
      );
      bus.enqueueQuote(
        PendingChatQuote(
          path: '/tmp/ui.html',
          targetDomain: QuoteTargetDomain.botgroup,
          targetId: 'g1',
          createdAt: DateTime(2026),
        ),
      );
      expect(bus.consumeFor(QuoteTargetDomain.session, 'g1'), isNull);
      expect(bus.consumeFor(QuoteTargetDomain.botgroup, 'g1')?.path, '/tmp/ui.html');
      expect(bus.pending, isNull);
    });
  });

  group('Batch 1B Widget 减弱动效渲染验证', () {
    const endpoint = AuthConfig(
      baseUrl: 'http://127.0.0.1:8787',
      username: 'u',
      token: 't',
    );

    testWidgets('UnifiedLauncherView 三模式切换保留草稿且 pumpAndSettle 零挂起', (
      tester,
    ) async {
      final data = DesktopData(endpoint);
      var draft = const LauncherDraft(prompt: '保留草稿');
      await tester.pumpWidget(
        MaterialApp(
          theme: rcodexDesktopTheme(Brightness.light),
          home: MediaQuery(
            data: const MediaQueryData(
              size: Size(800, 600),
              disableAnimations: true,
            ),
            child: Scaffold(
              body: StatefulBuilder(
                builder: (context, setState) => DesktopUnifiedLauncherView(
                  data: data,
                  draft: draft,
                  prefs: const LauncherPrefs(),
                  initialBots: const [
                    TaskBotModel(id: 'b1', name: '助手A', enabled: true),
                  ],
                  initialGroups: const [BotGroupModel(id: 'g1', name: '研发群')],
                  onDraftChanged: (next) => setState(() => draft = next),
                  onPrefsChanged: (_) {},
                  onOpenedSession: (_) {},
                  onOpenedTaskBot: (_) {},
                  onOpenedBotGroup: (_) {},
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('你想推进什么？'), findsOneWidget);
      final executor = find.byKey(const ValueKey('draft-executor'));
      expect(find.text('智能体'), findsNothing);
      Future<void> openTab(String tab) async {
        await tester.tap(executor);
        await tester.pumpAndSettle();
        await tester.tap(find.text(tab));
        await tester.pumpAndSettle();
      }

      await openTab('智能体');
      expect(draft.mode, LauncherMode.direct);
      await tester.tap(find.byKey(const ValueKey('executor-b1')));
      await tester.pumpAndSettle();
      expect(draft.mode, LauncherMode.taskbot);
      expect(find.text('工作目录'), findsNothing);
      expect(find.text('助手A', findRichText: true), findsOneWidget);
      await openTab('协作群');
      await tester.tap(find.byKey(const ValueKey('executor-g1')));
      await tester.pumpAndSettle();
      expect(draft.mode, LauncherMode.botgroup);
      expect(draft.prompt, '保留草稿');
      expect(find.byTooltip('提及成员'), findsOneWidget);
    });

    testWidgets('LocalFilesView 与 QuoteToChatPopover 渲染正常', (tester) async {
      final data = DesktopData(endpoint);
      final controller = LocalFilesController(
        loadRoots: () async => WorkspaceRootsModel.fromRoots(['/demo']),
        loadPlaces: () async => const [],
        loadPage: ({
          required rootPath,
          required path,
          required sort,
          required offset,
          required limit,
          required refresh,
        }) async => const WorkspaceDirectoryPageModel(
          path: '',
          total: 0,
          offset: 0,
          limit: 200,
          hasMore: false,
          entries: [],
        ),
        searchFiles: ({required rootPath, required query}) async => const [],
      );
      addTearDown(controller.dispose);
      await controller.initialize();

      await tester.pumpWidget(
        MaterialApp(
          theme: rcodexDesktopTheme(Brightness.dark),
          home: MediaQuery(
            data: const MediaQueryData(disableAnimations: true),
            child: Scaffold(
              body: DesktopLocalFilesView(
                data: data,
                controller: controller,
                directoryCollapsed: false,
                onToggleDirectory: () {},
                recentTargets: const [
                  RecentChatTarget(
                    domain: QuoteTargetDomain.session,
                    id: 's1',
                    title: '近期会话',
                  ),
                ],
                onQuoteToTarget: (_, _) {},
                onCreateSessionAndQuote: (_) {},
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('点击上方目录以浏览文件'), findsOneWidget);

      await tester.pumpWidget(
        MaterialApp(
          theme: rcodexDesktopTheme(Brightness.light),
          home: Scaffold(
            body: QuoteToChatPopoverContent(
              quotedPath: '/demo/a.md',
              targets: const [
                RecentChatTarget(
                  domain: QuoteTargetDomain.botgroup,
                  id: 'g1',
                  title: '产品设计群',
                ),
              ],
              onSelectTarget: (_) {},
              onCreateSessionAndQuote: () {},
              onClose: () {},
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('发送到最近对话'), findsOneWidget);
      expect(find.text('＋ 新建会话并引用'), findsOneWidget);
    });
  });
}
