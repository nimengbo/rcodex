// ignore_for_file: depend_on_referenced_packages
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:rcodex_desktop/gateway/desktop_data.dart';
import 'package:rcodex_desktop/views/desktop_avatar_resolver.dart';
import 'package:rcodex_desktop/views/desktop_model_picker.dart';
import 'package:rcodex_desktop/views/launcher/unified_launcher_model.dart';
import 'package:rcodex_desktop/views/launcher/unified_launcher_view.dart';
import 'package:rcodex_desktop/views/sessions/session_create_draft.dart';
import 'package:rcodex_desktop/views/sessions/session_first_turn.dart';
import 'package:rcodex_protocol/contracts/gateway_api_environment.dart';
import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_protocol/models/taskbot.dart';
import 'package:rcodex_protocol/models/session_attachment.dart';
import 'package:rcodex_protocol/models/session_type.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_protocol/services/gateway_http_etag_cache.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

class _Env extends GatewayApiEnvironment {
  _Env(this.httpClient);
  @override
  final http.Client httpClient;
  @override
  final etagCache = GatewayHttpEtagCache();
}

const _ep = AuthConfig(
  baseUrl: 'http://localhost:45677',
  username: 'tester',
  token: 'test',
);
const _sources = [
  {
    'provider': 'claude-code',
    'label': '研发专用',
    'providerConfigId': 'dev',
    'capabilities': {
      'sessionTypes': ['development'],
      'runtimeConfig': {
        'permissionModes': ['ask', 'auto', 'full'],
      },
    },
    'models': [
      {
        'id': 'opus',
        'label': 'Claude Opus 5.5',
        'supportedReasoningEfforts': ['low', 'high'],
      },
    ],
  },
  {
    'provider': 'openai-compatible',
    'providerConfigId': 'assistant-2',
    'models': [
      {'id': 'custom'},
    ],
  },
];
DesktopData _data(http.Response Function(http.Request) respond) {
  final client = MockClient((r) async => respond(r));
  addTearDown(client.close);
  return DesktopData(_ep, api: GatewayApi(environment: _Env(client)));
}

http.Response _json(Object body, [int status = 200]) => http.Response.bytes(
  utf8.encode(jsonEncode(body)),
  status,
  headers: {'content-type': 'application/json'},
);

void main() {
  const output = String.fromEnvironment('DRAFT_PARITY_DIR');
  final boundary = GlobalKey();
  if (output.isNotEmpty) {
    setUpAll(() async {
      for (final pair in {
        DesktopType.uiFamily:
            '../../packages/rcodex_ui_kit/assets/fonts/Geist.ttf',
        'packages/rcodex_ui_kit/JetBrains Mono':
            '../../packages/rcodex_ui_kit/assets/fonts/JetBrainsMono-Regular.ttf',
        'PingFang SC': Platform.environment['CJK_FONT']!,
      }.entries) {
        await (FontLoader(pair.key)..addFont(
              Future.value(
                ByteData.sublistView(File(pair.value).readAsBytesSync()),
              ),
            ))
            .load();
      }
    });
  }
  final input = find.byKey(const ValueKey('message-input'));
  final cockpit = find.byKey(const ValueKey('session-draft-cockpit'));
  final send = find.byKey(const ValueKey('send-button'));
  final requests = <Map<String, dynamic>>[];
  int configured = 0;
  var draft = const LauncherDraft();
  String? opened;
  final executor = find.byKey(const ValueKey('draft-executor'));
  Future<void> show(
    WidgetTester tester, {
    Size size = const Size(1440, 900),
    Brightness brightness = Brightness.light,
    bool global = false,
    bool cold = false,
    bool fail = false,
    String? seed,
    List<String> recent = const [],
  }) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = size;
    addTearDown(tester.view.reset);
    requests.clear();
    draft = LauncherDraft(workspacePath: seed ?? '');
    opened = null;
    DesktopAccountProfileCache.put(
      _ep,
      const DesktopResolvedAccountAvatar(displayName: '小林'),
    );
    addTearDown(DesktopAccountProfileCache.clear);
    addTearDown(DesktopModelCatalogCache.clear);
    final data = _data((r) {
      switch (r.url.path) {
        case '/models':
          return _json({'providers': cold ? [] : _sources});
        case '/botgroups/g1/messages':
        case '/taskbots/b1/chat/messages':
          requests.add(jsonDecode(r.body));
          return _json({}, fail ? 500 : 200);
        case '/sessions':
          requests.add(jsonDecode(r.body));
          return _json({
            'session': {'id': 's'},
          }, fail ? 500 : 201);
        case '/filesystem/roots':
          return _json({
            'roots': ['/work'],
            'defaultRoot': '/work',
          });
        case '/filesystem/list':
          return _json({
            'path': '/work',
            'entries': [
              {'path': '/work/project', 'name': 'project', 'type': 'directory'},
            ],
          });
      }
      return _json({}, 404);
    });
    await tester.pumpWidget(
      RepaintBoundary(
        key: boundary,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: rcodexDesktopTheme(brightness),
          home: Scaffold(
            body: MediaQuery(
              data: MediaQueryData(size: size, disableAnimations: true),
              child: Padding(
                padding: EdgeInsets.fromLTRB(
                  size.width >= 1024 ? (global ? 200 : 488) : 64,
                  global ? 0 : 40,
                  0,
                  28,
                ),
                child: global
                    ? StatefulBuilder(
                        builder: (_, update) => DesktopUnifiedLauncherView(
                          data: data,
                          draft: draft,
                          prefs: const LauncherPrefs(),
                          onDraftChanged: (next) => update(() => draft = next),
                          onPrefsChanged: (_) {},
                          onOpenedTaskBot: (id) => opened = id,
                          onOpenedBotGroup: (id) => opened = id,
                          onOpenedSession: (entry) => opened = entry.id,
                          initialBots: const [
                            TaskBotModel(
                              id: 'b1',
                              name: '助手A',
                              enabled: true,
                              description: '研发',
                            ),
                            TaskBotModel(id: 'b2', name: '禁用', enabled: false),
                          ],
                          initialGroups: const [
                            BotGroupModel(
                              id: 'g1',
                              name: '研发群',
                              stats: BotGroupStatsModel(activeWorkerCount: 2),
                              members: [
                                BotGroupMemberModel(
                                  botId: 'b1',
                                  handle: 'alice',
                                  name: '小林',
                                ),
                              ],
                            ),
                          ],
                          onOpenProviders: () => configured++,
                        ),
                      )
                    : SessionCreateDraft(
                        data: data,
                        active: true,
                        initialWorkspace: seed,
                        recentWorkspaces: recent,
                        onOpenProviders: () => configured++,
                        onCreated: (_) {},
                      ),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> selectTarget(WidgetTester tester, String tab, String id) async {
    await tester.tap(executor);
    await tester.pumpAndSettle();
    await tester.tap(find.text(tab));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(ValueKey('executor-$id')));
    await tester.pumpAndSettle();
  }

  testWidgets('全局入口切换群与模型保持正文，提及确认不误发，执勤中排队', (tester) async {
    await show(tester, global: true, size: const Size(1024, 680));
    await tester.enterText(input, '帮我分析');
    await selectTarget(tester, '协作群', 'g1');
    expect(find.text('2 位成员执勤中 · 自动排队'), findsOneWidget);
    expect(find.text('工作目录'), findsNothing);
    expect(draft.prompt, '帮我分析');
    await tester.enterText(input, '帮我分析 @ali');
    await tester.pumpAndSettle();
    expect(find.text('小林 (@alice)'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(requests, isEmpty);
    expect(tester.widget<TextField>(input).controller!.text, '帮我分析 @alice ');
    await tester.tap(send);
    await tester.pumpAndSettle();
    expect(requests.single['deliveryMode'], 'queue');
    expect(requests.single['mentions'], ['alice']);
    expect(opened, 'g1');
    expect(draft.prompt, isEmpty);
    expect(find.text('同步进度与阻塞点'), findsOneWidget);
    await tester.tap(executor);
    await tester.pumpAndSettle();
    await tester.tap(find.text('模型对话'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Claude Opus 5.5'));
    await tester.pumpAndSettle();
    expect(draft.mode, LauncherMode.direct);
    expect(find.text('工作目录'), findsOneWidget);
  });

  testWidgets('极窄窗口无模型仍能搜索并选择智能体，发送失败保留原稿', (tester) async {
    await show(
      tester,
      global: true,
      cold: true,
      fail: true,
      size: const Size(430, 490),
    );
    await tester.tap(executor);
    await tester.pumpAndSettle();
    await tester.tap(find.text('智能体'));
    await tester.pumpAndSettle();
    final search = find.byKey(const ValueKey(LauncherMode.taskbot));
    await tester.enterText(search, '禁用');
    await tester.pumpAndSettle();
    expect(find.text('未找到匹配的智能体'), findsOneWidget);
    await tester.enterText(search, '研发');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('executor-b1')));
    await tester.pumpAndSettle();
    expect(find.text('汇总待办与下一步'), findsOneWidget);
    await tester.tap(find.text('汇总待办与下一步'));
    await tester.pumpAndSettle();
    await tester.tap(send);
    await tester.pumpAndSettle();
    expect(requests.single['content'], '汇总待办与下一步');
    expect(opened, isNull);
    expect(tester.widget<TextField>(input).controller!.text, '汇总待办与下一步');
    expect(find.textContaining('发送至智能体失败'), findsOneWidget);
  });

  for (final brightness in Brightness.values) {
    testWidgets('发起需求复用双锚点画布与权限，执行对象弹层只在全局显示 $brightness', (tester) async {
      await show(tester, global: true, brightness: brightness, seed: '/demo');
      expect(tester.getRect(cockpit), const Rect.fromLTWH(460, 686, 720, 168));
      expect(find.text('询问授权'), findsOneWidget);
      expect(find.text('智能体'), findsNothing);
      await tester.tap(executor);
      await tester.pumpAndSettle();
      expect(find.text('模型对话'), findsOneWidget);
      expect(find.text('智能体'), findsOneWidget);
      expect(find.text('协作群'), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      await tester.tap(find.text('审阅未提交改动风险'));
      await tester.pumpAndSettle();
      await tester.tap(send);
      await tester.pumpAndSettle();
      expect(requests.single['workspacePath'], '/demo');
      expect(requests.single['permissionMode'], 'ask');
      expect(opened, 's');
    });
    if (output.isNotEmpty) {
      testWidgets('新建会话五帧 ${brightness.name}', (tester) async {
        final shadows = debugDisableShadows;
        debugDisableShadows = false;
        try {
          await show(tester, brightness: brightness);
          Future<void> capture(String name) async {
            await tester.pumpAndSettle();
            final box =
                boundary.currentContext!.findRenderObject()!
                    as RenderRepaintBoundary;
            await tester.runAsync(() async {
              final image = await box.toImage();
              try {
                final png = await image.toByteData(
                  format: ui.ImageByteFormat.png,
                );
                await Directory(output).create(recursive: true);
                await File(
                  '$output/$name-${brightness.name}.png',
                ).writeAsBytes(png!.buffer.asUint8List());
              } finally {
                image.dispose();
              }
            });
          }

          await capture('development');
          for (final entry in {
            'directory': '工作目录',
            'model': 'Claude Opus 5.5',
            'permission': '自动推进',
          }.entries) {
            await tester.tap(find.text(entry.value));
            await capture(entry.key);
            await tester.sendKeyEvent(LogicalKeyboardKey.escape);
            await tester.pumpAndSettle();
          }
          await tester.tap(find.text('日常助手'));
          await capture('assistant');
          await show(tester, brightness: brightness, global: true);
          await capture('global');
          await tester.tap(executor);
          await capture('global-models');
          await tester.tap(find.text('智能体'));
          await capture('global-bots');
          await tester.tap(find.text('协作群'));
          await capture('global-groups');
        } finally {
          debugDisableShadows = shadows;
        }
      });
    }

    testWidgets('双锚点与日常助手联动，缺目录保留草稿 $brightness', (tester) async {
      await show(tester, brightness: brightness);
      expect(find.text('小林，欢迎回来。你想推进什么？'), findsOneWidget);
      expect(tester.getRect(cockpit), const Rect.fromLTWH(604, 686, 720, 168));
      expect(find.text('取消草稿'), findsNothing);
      expect(find.text('自动推进'), findsOneWidget);
      await tester.tap(find.text('梳理目录结构与入口'));
      await tester.pumpAndSettle();
      final field = tester.widget<TextField>(input);
      expect(field.controller!.text, '梳理目录结构与入口');
      expect(field.focusNode!.hasFocus, isTrue);
      expect(find.text('排查最近构建失败'), findsNothing);
      expect(tester.getRect(cockpit).bottom, 854);
      await tester.tap(send);
      await tester.pumpAndSettle();
      expect(requests, isEmpty);
      expect(field.controller!.text, '梳理目录结构与入口');
      await tester.tap(find.text('改用日常助手'));
      await tester.pumpAndSettle();
      expect(find.text('工作目录'), findsNothing);
      expect(find.text('自动推进'), findsNothing);
      await tester.tap(send);
      await tester.pumpAndSettle();
      expect(requests.single, containsPair('sessionType', 'assistant'));
      expect(requests.single['providerConfigId'], 'assistant-2');
      expect(requests.single['model'], 'custom');
      expect(requests.single.containsKey('workspacePath'), isFalse);
      expect(requests.single.containsKey('permissionMode'), isFalse);
      expect(find.text('拆解今日优先级'), findsOneWidget);
    });
  }

  for (final size in [const Size(1024, 680), const Size(430, 490)]) {
    testWidgets('窄窗目录、模型和权限浮窗不越界，Esc 关闭 $size', (tester) async {
      await show(tester, size: size, recent: ['/work/example']);
      for (final trigger in [
        find.text('工作目录'),
        find.text('Claude Opus 5.5'),
        find.byTooltip('自动推进'),
      ]) {
        await tester.tap(trigger);
        await tester.pumpAndSettle();
        final panel = find.byWidgetPredicate(
          (w) => w is DesktopSurface && w.elevation == DesktopElevation.l4,
        );
        expect(panel, findsOneWidget);
        final rect = tester.getRect(panel);
        expect(rect.left, greaterThanOrEqualTo(0));
        expect(rect.right, lessThanOrEqualTo(size.width));
        expect(rect.top, greaterThanOrEqualTo(0));
        expect(rect.bottom, lessThanOrEqualTo(size.height));
        await tester.sendKeyEvent(LogicalKeyboardKey.escape);
        await tester.pumpAndSettle();
        expect(panel, findsNothing);
        expect(tester.takeException(), isNull);
      }
    });
  }

  testWidgets('目录快选、权限、输入法保护和创建失败回焦', (tester) async {
    await show(tester, fail: true, recent: ['/work/project']);
    await tester.tap(find.text('工作目录'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('/work/project'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('自动推进'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('询问授权'));
    await tester.pumpAndSettle();
    final field = tester.widget<TextField>(input);
    field.controller!.value = const TextEditingValue(
      text: 'ni',
      composing: TextRange(start: 0, end: 2),
      selection: TextSelection.collapsed(offset: 2),
    );
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(requests, isEmpty);
    await tester.enterText(input, '任务');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(requests.single['workspacePath'], '/work/project');
    expect(requests.single['permissionMode'], 'ask');
    expect(requests.single.containsKey('reasoningEffort'), isFalse);
    expect(field.controller!.text, '任务');
    expect(field.focusNode!.hasFocus, isTrue);
    expect(find.textContaining('启动会话失败'), findsOneWidget);
  });

  testWidgets('无模型时引导配置，不创建空会话', (tester) async {
    await show(tester, cold: true);
    expect(find.text('梳理目录结构与入口'), findsNothing);
    await tester.tap(find.text('去配置模型'));
    expect(configured, 1);
    expect(requests, isEmpty);
  });

  test('附件首轮按创建、上传、发送顺序执行，响应丢失重试先对账', () async {
    final temp = await Directory.systemTemp.createTemp('draft-');
    addTearDown(() => temp.delete(recursive: true));
    final file = await File('${temp.path}/note.txt').writeAsString('test');
    final paths = <String>[];
    final stages = <String>[];
    final data = _data((r) {
      paths.add(r.url.path);
      if (r.url.path == '/sessions') {
        final body = jsonDecode(r.body);
        expect(body['deferFirstTurn'], true);
        expect(body['clientRequestId'], isNotEmpty);
        expect(body['prompt'], '');
        return _json({
          'session': {'id': 'pending', 'pendingFirstTurn': true},
        }, 201);
      }
      if (r.url.path.endsWith('/attachments')) {
        return _json({
          'attachments': [
            {'id': 'a1', 'originalName': 'note.txt'},
          ],
        }, 201);
      }
      if (r.url.path.endsWith('/turns')) {
        final body = jsonDecode(r.body);
        expect(body['prompt'], '读附件');
        expect(body['attachments'].single['id'], 'a1');
        return _json({}, 503);
      }
      return _json({
        'session': {'id': 'pending', 'pendingFirstTurn': false},
      });
    });
    final attempt = SessionFirstTurn(data);
    addTearDown(attempt.dispose);
    Future<String> submit() async => (await attempt.submit(
      prompt: '读附件',
      files: [
        PendingSessionAttachmentModel(
          name: 'note.txt',
          path: file.path,
          size: 4,
        ),
      ],
      type: SessionType.assistant,
      workspace: null,
      model: const DesktopModelPickerValue(provider: 'codex', model: 'test'),
      permission: null,
      progress: stages.add,
    )).id;
    await expectLater(submit(), throwsException);
    expect(await submit(), 'pending');
    expect(paths, [
      '/sessions',
      '/sessions/pending/attachments',
      '/sessions/pending/turns',
      '/sessions/pending',
    ]);
    expect(stages.take(3), ['正在启动会话…', '正在上传附件…', '正在发送首条消息…']);
  });
}
