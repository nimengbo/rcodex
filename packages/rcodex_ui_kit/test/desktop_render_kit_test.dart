import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

void main() {
  test('DesktopBotAvatar 按 FNV-1a 确定性解析 8 吉祥物、6 配饰与 8 色板', () {
    final a1 = resolveDesktopAvatarIdentity(seed: 'bot-alpha');
    final a2 = resolveDesktopAvatarIdentity(seed: 'bot-alpha');
    final b = resolveDesktopAvatarIdentity(seed: 'bot-beta');

    expect(a1, equals(a2));
    expect(a1.mascot, isNotEmpty);
    expect(a1.accessory, isNotEmpty);
    expect(a1.palette, isNotEmpty);
    expect(b == a1, isFalse);

    final override = resolveDesktopAvatarIdentity(
      seed: 'bot-alpha',
      avatar: const DesktopAvatarConfig(
        mascot: 'orca',
        accessory: 'visor',
        palette: 'ocean',
      ),
    );
    expect(override.mascot, 'orca');
    expect(override.accessory, 'visor');
    expect(override.palette, 'ocean');
  });

  testWidgets('DesktopBotGroupAvatarStack 覆盖 0/1/2/4 成员与角标、减动效模式', (
    tester,
  ) async {
    final members4 = [
      for (var i = 0; i < 4; i++) DesktopGroupAvatarMember(botId: 'bot-$i'),
    ];
    await tester.pumpWidget(
      MediaQuery(
        data: const MediaQueryData(disableAnimations: true),
        child: MaterialApp(
          theme: rcodexDesktopTheme(Brightness.light),
          home: Scaffold(
            body: Column(
              children: [
                const DesktopBotGroupAvatarStack(members: []),
                DesktopBotGroupAvatarStack(members: members4.sublist(0, 1)),
                DesktopBotGroupAvatarStack(members: members4.sublist(0, 2)),
                DesktopBotGroupAvatarStack(
                  members: members4,
                  busy: true,
                  waitingCount: 12,
                  frameless: true,
                ),
                const DesktopAccountAvatar(size: DesktopAvatarSize.md),
              ],
            ),
          ),
        ),
      ),
    );

    expect(find.byType(DesktopBotAvatar), findsNWidgets(7));
    expect(find.text('9+'), findsOneWidget);
    expect(find.text('rC'), findsOneWidget);
  });

  test('DesktopMarkdownPolicy 与 DesktopMentionMatcher 安全净化及最长前缀匹配', () {
    expect(
      DesktopMarkdownPolicy.safeMarkdownUrlTransform('javascript:alert(1)'),
      '',
    );
    expect(
      DesktopMarkdownPolicy.safeMarkdownUrlTransform('vbscript:msgbox(1)'),
      '',
    );
    expect(
      DesktopMarkdownPolicy.safeMarkdownUrlTransform('data:text/html,hi'),
      '',
    );
    expect(
      DesktopMarkdownPolicy.safeMarkdownUrlTransform('https://rcodex.org'),
      'https://rcodex.org',
    );
    expect(
      DesktopMarkdownPolicy.safeMarkdownUrlTransform('apps/app.dart:42:8'),
      'apps/app.dart:42:8',
    );

    final target = DesktopMarkdownPolicy.parseFileLinkTarget(
      'file:///tmp/demo.dart:18:4',
    );
    expect(target.path, '/tmp/demo.dart');
    expect(target.line, 18);
    expect(target.column, 4);

    final urls = DesktopMarkdownPolicy.extractHttpUrls(
      '看 https://a.dev/1. ，和 https://b.dev/2 和 https://a.dev/1',
    );
    expect(urls, ['https://a.dev/1', 'https://b.dev/2']);

    final links = DesktopMarkdownPolicy.extractMarkdownLinks(
      '详见 [设计稿](preview/index.html) 和 [源码](lib/main.dart:10)',
    );
    expect(links.htmlLinks.single.href, 'preview/index.html');
    expect(links.fileLinks.single.href, 'lib/main.dart:10');

    final matcher = DesktopMentionMatcher.fromTargets(const [
      DesktopMentionTarget(botId: 'b1', name: '水牛', handle: 'shuiniu'),
      DesktopMentionTarget(
        botId: 'b2',
        name: '水牛架构师',
        handle: 'shuiniu-arch',
      ),
    ]);
    final matches = matcher.findMatches(
      '请 @水牛架构师 和 @全体成员 核对 foo@bar.com',
    );
    expect(matches.map((m) => m.token), ['水牛架构师', '全体成员']);

    final trigger = DesktopMentionMatcher.extractTriggerAtCaret(
      '你好 @shui',
      8,
    );
    expect(trigger?.query, 'shui');
    final applied = DesktopMentionMatcher.applySelectionAtCaret(
      '你好 @shui 请看',
      8,
      '水牛',
    );
    expect(applied.nextDraft, '你好 @水牛  请看');
  });

  testWidgets('DesktopCodeBlock 支持 2000ms 复制绿勾反馈与换行切换', (tester) async {
    final copied = <String>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            copied.add((call.arguments as Map)['text'] as String);
          }
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null),
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: rcodexDesktopTheme(Brightness.light),
        home: const Scaffold(
          body: DesktopCodeBlock(
            code: 'print("hello");',
            language: 'dart',
            allowWrapToggle: true,
          ),
        ),
      ),
    );

    expect(find.text('dart'), findsOneWidget);
    expect(find.text('单行'), findsOneWidget);
    await tester.tap(find.text('单行'));
    await tester.pump();
    expect(find.text('换行'), findsOneWidget);

    Finder glyphFinder(DesktopGlyph glyph) => find.byWidgetPredicate(
      (w) => w is DesktopIcon && w.glyph == glyph,
    );

    await tester.tap(glyphFinder(DesktopGlyph.copy));
    await tester.pump();
    expect(copied, ['print("hello");']);
    expect(glyphFinder(DesktopGlyph.check), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    expect(glyphFinder(DesktopGlyph.copy), findsOneWidget);
  });

  testWidgets('DesktopTraceBlock 默认双层折叠，手动展开后结束不收起', (tester) async {
    final start = DateTime(2026, 12, 11, 15, 0, 0);
    final runningSteps = [
      DesktopTraceStepData(
        id: 's1',
        kind: DesktopTraceStepKind.reasoning,
        title: '分析需求',
        detail: '先定位渲染模块',
        status: DesktopTraceStepStatus.done,
        timestamp: start,
      ),
      DesktopTraceStepData(
        id: 's2',
        kind: DesktopTraceStepKind.command,
        title: '运行测试',
        detail: 'flutter test',
        status: DesktopTraceStepStatus.running,
        timestamp: start.add(const Duration(seconds: 3)),
      ),
    ];

    await tester.pumpWidget(
      MaterialApp(
        theme: rcodexDesktopTheme(Brightness.light),
        home: Scaffold(
          body: DesktopTraceBlock(steps: runningSteps, startedAt: start),
        ),
      ),
    );

    expect(find.textContaining('执行中（2 步）'), findsOneWidget);
    expect(find.byType(DesktopTraceStepItem), findsNothing);
    await tester.tap(find.textContaining('执行中（2 步）'));
    await tester.pump();
    expect(find.text('flutter test'), findsNothing);
    await tester.tap(find.text('运行测试'));
    await tester.pump();
    expect(find.text('flutter test'), findsOneWidget);

    final doneSteps = [
      runningSteps[0],
      DesktopTraceStepData(
        id: 's2',
        kind: DesktopTraceStepKind.command,
        title: '运行测试',
        detail: 'All tests passed',
        status: DesktopTraceStepStatus.done,
        timestamp: start.add(const Duration(seconds: 5)),
      ),
    ];
    await tester.pumpWidget(
      MaterialApp(
        theme: rcodexDesktopTheme(Brightness.light),
        home: Scaffold(
          body: DesktopTraceBlock(
            steps: doneSteps,
            startedAt: start,
            endedAt: start.add(const Duration(seconds: 8)),
          ),
        ),
      ),
    );
    await tester.pump();

    expect(find.text('已完成'), findsOneWidget);
    expect(find.text('8s'), findsOneWidget);
    expect(find.text('All tests passed'), findsOneWidget);
  });

  testWidgets('DesktopTraceBlock 尊重运行中手动折叠与完成后手动展开状态', (tester) async {
    final start = DateTime(2026, 12, 11, 15, 0, 0);
    final runningStep1 = [
      DesktopTraceStepData(
        id: 's1',
        kind: DesktopTraceStepKind.command,
        title: '编译模块',
        detail: 'flutter build macos',
        status: DesktopTraceStepStatus.running,
        timestamp: start,
      ),
    ];
    final runningStep2 = [
      ...runningStep1,
      DesktopTraceStepData(
        id: 's2',
        kind: DesktopTraceStepKind.tool,
        title: '扫描产物',
        detail: 'verify artifacts',
        status: DesktopTraceStepStatus.running,
        timestamp: start.add(const Duration(seconds: 2)),
      ),
    ];
    final doneSteps = [
      DesktopTraceStepData(
        id: 's1',
        kind: DesktopTraceStepKind.command,
        title: '编译模块',
        detail: 'flutter build macos',
        status: DesktopTraceStepStatus.done,
        timestamp: start,
      ),
      DesktopTraceStepData(
        id: 's2',
        kind: DesktopTraceStepKind.tool,
        title: '扫描产物',
        detail: 'verify artifacts',
        status: DesktopTraceStepStatus.done,
        timestamp: start.add(const Duration(seconds: 2)),
      ),
    ];

    Widget buildHost(List<DesktopTraceStepData> steps, {DateTime? endedAt}) {
      return MaterialApp(
        theme: rcodexDesktopTheme(Brightness.light),
        home: Scaffold(
          body: DesktopTraceBlock(
            steps: steps,
            startedAt: start,
            endedAt: endedAt,
          ),
        ),
      );
    }

    await tester.pumpWidget(buildHost(runningStep1));
    await tester.tap(find.textContaining('执行中（1 步）'));
    await tester.pump();
    await tester.tap(find.text('编译模块'));
    await tester.pump();
    expect(find.text('flutter build macos'), findsOneWidget);

    // 运行中用户手动收起后，后续追加新步骤仍保持折叠
    await tester.tap(find.textContaining('执行中（1 步）'));
    await tester.pump();
    expect(find.text('flutter build macos'), findsNothing);

    await tester.pumpWidget(buildHost(runningStep2));
    await tester.pump();
    expect(find.textContaining('执行中（2 步）'), findsOneWidget);
    expect(find.text('verify artifacts'), findsNothing);

    // 完成后支持用户手动展开，并在父级重渲染时保持展开
    await tester.pumpWidget(
      buildHost(doneSteps, endedAt: start.add(const Duration(seconds: 6))),
    );
    await tester.pump();
    expect(find.text('已完成'), findsOneWidget);
    expect(find.text('verify artifacts'), findsNothing);

    await tester.tap(find.text('已完成'));
    await tester.pump();
    expect(find.text('扫描产物'), findsOneWidget);

    await tester.pumpWidget(
      buildHost(doneSteps, endedAt: start.add(const Duration(seconds: 7))),
    );
    await tester.pump();
    expect(find.text('扫描产物'), findsOneWidget);
  });

  testWidgets('回合改动卡、错误重试卡与星光滑轨交互正常', (tester) async {
    var reviewedAll = false;
    String? retriedPrompt;
    var committedEffort = -1;

    final files = [
      for (var i = 0; i < 14; i++)
        DesktopSessionTurnFileItem(
          path: 'lib/file_$i.dart',
          status: i == 0 ? 'added' : 'modified',
          insertions: 10,
          deletions: 2,
        ),
    ];

    await tester.pumpWidget(
      MediaQuery(
        data: const MediaQueryData(disableAnimations: true),
        child: MaterialApp(
          theme: rcodexDesktopTheme(Brightness.light),
          home: Scaffold(
            body: SingleChildScrollView(
              child: Column(
                children: [
                  DesktopSessionTurnFilesCard(
                    files: files,
                    onOpenFile: (_) {},
                    onReviewAll: () => reviewedAll = true,
                  ),
                  DesktopSessionErrorCard(
                    message: '执行命令失败\n退出码 1',
                    code: 'exec_failed',
                    promptText: '重试刚才的命令',
                    onRetry: (prompt) => retriedPrompt = prompt,
                  ),
                  SizedBox(
                    width: 300,
                    child: DesktopReasoningEffortSlider(
                      options: const [
                        DesktopReasoningOption(value: 'low', label: 'Low'),
                        DesktopReasoningOption(
                          value: 'medium',
                          label: 'Medium',
                        ),
                        DesktopReasoningOption(
                          value: 'xhigh',
                          label: 'Extra High',
                        ),
                      ],
                      currentIndex: 1,
                      fastEnabled: true,
                      onCommitIndex: (idx) => committedEffort = idx,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );

    expect(find.text('本轮改动 · 14'), findsOneWidget);
    expect(find.text('展开其余 2 个文件'), findsOneWidget);
    await tester.tap(find.text('展开其余 2 个文件'));
    await tester.pump();
    expect(find.text('收起文件列表'), findsOneWidget);

    await tester.tap(find.text('审阅全部'));
    await tester.pump();
    expect(reviewedAll, isTrue);

    expect(find.text('exec_failed'), findsOneWidget);
    await tester.tap(find.text('查看详情'));
    await tester.pump();
    expect(find.text('收起详情'), findsOneWidget);

    await tester.tap(find.text('重试'));
    await tester.pump();
    expect(retriedPrompt, '重试刚才的命令');

    await tester.ensureVisible(find.byType(DesktopReasoningEffortSlider));
    await tester.pump();
    await tester.tapAt(
      tester.getTopRight(find.byType(DesktopReasoningEffortSlider)) -
          const Offset(18, -18),
    );
    await tester.pump();
    expect(committedEffort, 2);
  });

  testWidgets('LN-03/LN-05/4.4/AV-04 弱线、去框徽章、Lucide 全枚举与 15 品牌图标正常渲染', (
    tester,
  ) async {
    const light = RcodexDesktopTokens(brightness: Brightness.light);
    const dark = RcodexDesktopTokens(brightness: Brightness.dark);
    expect(light.divider, light.borderSubtle);
    expect(dark.divider, dark.borderSubtle);
    expect(light.borderSubtle.a, closeTo(light.border.a * 0.65, 0.02));
    expect(dark.borderSubtle.a, closeTo(dark.border.a * 0.60, 0.02));

    expect(
      resolveDesktopModelBrandKey(
        modelId: 'claude-sonnet-4-5',
        provider: 'antigravity',
      ),
      'anthropic',
    );
    expect(
      resolveDesktopModelBrandKey(
        modelId: 'custom-model',
        provider: 'openai-compatible',
        providerLabel: 'TokenZ Pro',
      ),
      'openai',
    );
    expect(
      resolveDesktopModelBrandKey(modelId: 'deepseek-r1'),
      'deepseek',
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: rcodexDesktopTheme(Brightness.dark),
        home: Scaffold(
          body: SingleChildScrollView(
            child: Column(
              children: [
                const DesktopBadge('无框徽章'),
                const DesktopBadge('有框徽章', outlined: true),
                const DesktopModelBrandIcon(modelId: 'gpt-5.4'),
                const DesktopModelBrandIcon(modelId: 'claude-opus-4-6'),
                const DesktopModelBrandIcon(modelId: 'gemini-2.5-pro'),
                const DesktopModelBrandIcon(modelId: 'qwen-max'),
                const DesktopModelBrandIcon(modelId: 'unknown-xyz'),
                const DesktopBotAvatar(
                  seed: 'static-media-check',
                  avatar: DesktopAvatarConfig(
                    mediaUrl: 'https://example.com/preset.webp',
                    mediaKind: 'video',
                  ),
                ),
                Wrap(
                  spacing: 4,
                  children: [
                    for (final g in DesktopGlyph.values)
                      DesktopIcon(g, size: 16),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
    await tester.pump();

    expect(find.byType(DesktopModelBrandIcon), findsNWidgets(5));
    expect(find.byType(DesktopIcon), findsWidgets);

    final badgeBox = tester.widget<DecoratedBox>(
      find
          .ancestor(
            of: find.text('无框徽章'),
            matching: find.byType(DecoratedBox),
          )
          .first,
    );
    final dec = badgeBox.decoration as BoxDecoration;
    expect(dec.border, isNull);
  });
}
