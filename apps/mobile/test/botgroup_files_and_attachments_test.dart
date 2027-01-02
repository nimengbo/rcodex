import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'package:remote_vibecoding_mobile/models/session_attachment.dart';
import 'package:remote_vibecoding_mobile/models/session_file_link.dart';
import 'package:remote_vibecoding_mobile/screens/botgroup_files_screen.dart';
import 'package:remote_vibecoding_mobile/screens/botgroup_html_preview_screen.dart';
import 'package:remote_vibecoding_mobile/services/gateway_api.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_composer_bar.dart';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_detail_sheets.dart';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_workflow_cards.dart';

class _BotGroupFilesTestGateway {
  _BotGroupFilesTestGateway(this.server);

  final HttpServer server;
  final queries = <Map<String, String>>[];
  final List<String> requestedScopes = [];
  String? uploadedMultipartField;
  Map<String, dynamic>? sentBody;
  List<dynamic>? sentAttachmentsPayload;

  static Future<_BotGroupFilesTestGateway> start() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final fixture = _BotGroupFilesTestGateway(server);
    unawaited(fixture._serve());
    return fixture;
  }

  AuthConfig get config => AuthConfig(
    baseUrl: 'http://${server.address.address}:${server.port}',
    username: 'tester',
    token: 'test-token',
  );

  Future<void> _serve() async {
    await for (final req in server) {
      final path = req.uri.path;
      if (path == '/botgroups/core-rd/curated-files' &&
          req.headers.value('Authorization') == 'Bearer test-token') {
        queries.add(req.uri.queryParameters);
        await _json(req, HttpStatus.ok, {
          'groupId': 'core-rd',
          'ok': true,
          'sourceCounts': {'all': 2, 'deliverables': 1, 'attachments': 1},
          'counts': {'all': 1, 'doc': 1},
          'total': 1,
          'items': [
            {
              'fileName': 'focus.md',
              'source': 'deliverables',
              'scope': 'deliverables',
              'category': 'doc',
              'relativePath': 'focus.md',
              'id': 'focus',
              'updatedAt': '2026-12-04T09:00:00Z',
            },
          ],
        });
      } else if (path == '/botgroups/core-rd/files' && req.method == 'GET') {
        final scope = req.uri.queryParameters['scope'] ?? 'deliverables';
        final subPath = req.uri.queryParameters['path'] ?? '';
        requestedScopes.add('$scope:$subPath');
        if (scope == 'deliverables' && subPath.isEmpty) {
          await _json(req, HttpStatus.ok, {
            'ok': true,
            'listing': {
              'groupId': 'core-rd',
              'scope': 'deliverables',
              'workspaceKind': 'deliverables',
              'path': '',
              'parentPath': null,
              'entries': [
                {
                  'name': 'docs',
                  'type': 'directory',
                  'path': 'docs',
                  'modifiedAt': '2026-12-04T09:00:00.000Z',
                },
                {
                  'name': 'summary.md',
                  'type': 'file',
                  'path': 'summary.md',
                  'size': 256,
                  'previewKind': 'text',
                  'modifiedAt': '2026-12-04T09:10:00.000Z',
                },
              ],
              'totalCount': 2,
              'truncated': false,
            },
          });
        } else if (scope == 'deliverables' && subPath == 'docs') {
          await _json(req, HttpStatus.ok, {
            'ok': true,
            'listing': {
              'groupId': 'core-rd',
              'scope': 'deliverables',
              'workspaceKind': 'deliverables',
              'path': 'docs',
              'parentPath': '',
              'entries': [
                {
                  'name': 'spec.md',
                  'type': 'file',
                  'path': 'docs/spec.md',
                  'size': 1024,
                  'previewKind': 'text',
                },
              ],
              'totalCount': 1,
              'truncated': false,
            },
          });
        } else if (scope == 'workspace' && subPath.isEmpty) {
          await _json(req, HttpStatus.ok, {
            'ok': true,
            'listing': {
              'groupId': 'core-rd',
              'scope': 'workspace',
              'workspaceKind': 'workspace',
              'path': '',
              'parentPath': null,
              'entries': [
                {
                  'name': 'apps',
                  'type': 'directory',
                  'path': 'apps',
                  'size': null,
                  'modifiedAt': '2026-12-04T09:00:00.000Z',
                },
                {
                  'name': 'pubspec.yaml',
                  'type': 'file',
                  'path': 'pubspec.yaml',
                  'size': 512,
                  'previewKind': 'text',
                },
              ],
              'totalCount': 2,
              'truncated': false,
            },
          });
        } else if (scope == 'workspace' && subPath == 'apps') {
          await _json(req, HttpStatus.ok, {
            'ok': true,
            'listing': {
              'groupId': 'core-rd',
              'scope': 'workspace',
              'workspaceKind': 'workspace',
              'path': 'apps',
              'parentPath': '',
              'entries': [
                {
                  'name': 'mobile.txt',
                  'type': 'file',
                  'path': 'apps/mobile.txt',
                  'size': 128,
                  'previewKind': 'text',
                },
              ],
              'totalCount': 1,
              'truncated': false,
            },
          });
        } else {
          await _json(req, HttpStatus.ok, {
            'ok': true,
            'listing': {
              'groupId': 'core-rd',
              'scope': 'attachments',
              'workspaceKind': 'attachments',
              'path': '',
              'parentPath': null,
              'entries': [
                {
                  'name': 'att_1234567890abcdef.pdf',
                  'displayName': 'design-brief.pdf',
                  'kind': 'file',
                  'path': 'att_1234567890abcdef',
                  'size': 2048,
                  'previewKind': 'binary',
                },
              ],
              'totalCount': 1,
              'truncated': false,
            },
          });
        }
      } else if (path == '/botgroups/core-rd/files/resolve' &&
          req.method == 'GET') {
        final href = req.uri.queryParameters['href'] ?? '';
        await _json(req, HttpStatus.ok, {
          'ok': true,
          'file': {
            'scope': 'deliverables',
            'relativePath': href.endsWith('.html')
                ? 'prototype.html'
                : 'summary.md',
            'displayName': href.endsWith('.html')
                ? 'prototype.html'
                : 'summary.md',
            'size': 256,
            'modifiedAt': '2026-12-06T09:00:00.000Z',
            'previewKind': 'text',
            'mimeType': 'text/plain; charset=utf-8',
          },
        });
      } else if (path == '/botgroups/core-rd/files/content' &&
          req.method == 'GET') {
        final filePath = req.uri.queryParameters['path'] ?? '';
        if (filePath == 'binary.bin') {
          await _json(req, HttpStatus.unsupportedMediaType, {
            'ok': false,
            'error': 'botgroup_file_binary',
            'message': '该文件包含二进制内容，请直接下载查看',
          });
          continue;
        }
        req.response.statusCode = HttpStatus.ok;
        req.response.headers.contentType = ContentType.text;
        req.response.headers.set(HttpHeaders.connectionHeader, 'close');
        req.response.write('# 交付汇总\n\n已完成第一批实现。');
        await req.response.close();
      } else if (path == '/botgroups/core-rd/attachments' &&
          req.method == 'POST') {
        final rawBody = await utf8.decodeStream(req);
        uploadedMultipartField = rawBody.contains('name="files"')
            ? 'files'
            : rawBody;
        await _json(req, HttpStatus.created, {
          'ok': true,
          'attachments': [
            {
              'id': 'att_abcdef1234567890',
              'originalName': 'notes.txt',
              'mimeType': 'text/plain',
              'size': 12,
              'kind': 'file',
              'relativePath': 'attachments/att_abcdef1234567890.txt',
              'absolutePath': '/tmp/att_abcdef1234567890.txt',
            },
          ],
        });
      } else if (path == '/botgroups/core-rd/messages' &&
          req.method == 'POST') {
        final rawBody = await utf8.decodeStream(req);
        final decoded = jsonDecode(rawBody) as Map<String, dynamic>;
        sentBody = decoded;
        sentAttachmentsPayload = decoded['attachments'] as List<dynamic>?;
        await _json(req, HttpStatus.created, {'ok': true});
      } else {
        await _json(req, HttpStatus.notFound, {'error': 'not_found'});
      }
    }
  }

  Future<void> _json(
    HttpRequest req,
    int status,
    Map<String, dynamic> body,
  ) async {
    req.response.statusCode = status;
    req.response.headers.contentType = ContentType.json;
    req.response.headers.set(HttpHeaders.connectionHeader, 'close');
    req.response.write(jsonEncode(body));
    await req.response.close();
  }

  Future<void> close() => server.close(force: true);
}

Future<void> _waitForFinder(WidgetTester tester, Finder finder) async {
  for (var i = 0; i < 60; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 20)),
    );
    await tester.pump(const Duration(milliseconds: 16));
    if (finder.evaluate().isNotEmpty) return;
  }
}

void main() {
  final previousOverrides = HttpOverrides.current;
  setUpAll(() {
    TestWidgetsFlutterBinding.ensureInitialized();
    HttpOverrides.global = null;
  });
  tearDownAll(() {
    HttpOverrides.global = previousOverrides;
  });

  for (final multi in [true, false]) {
    testWidgets('窄屏长群名箭头与切换回顶手势 multi=$multi', (tester) async {
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      const name = '长群名协作群研发交互设计与系统测试团队';
      var switches = 0, tops = 0;
      await tester.pumpWidget(
        MaterialApp(
          theme: multi
              ? AppThemeFactory.warmCharcoal()
              : AppThemeFactory.warmPaper(),
          home: Scaffold(
            appBar: BotGroupDetailAppBar(
              group: BotGroupModel.fromJson({'id': 'g', 'name': name}),
              onOpenMembers: () {},
              onResetContext: () {},
              onEditGroup: () {},
              onDeleteGroup: () {},
              onSwitch: multi ? () => switches++ : null,
              onScrollToTop: () => tops++,
            ),
          ),
        ),
      );
      final title = find.byKey(
        const ValueKey('botgroup-app-bar-scroll-target'),
      );
      final arrow = find.descendant(
        of: title,
        matching: find.byIcon(Icons.keyboard_arrow_down_rounded),
      );
      expect(arrow, multi ? findsOneWidget : findsNothing);
      expect(tester.getSize(title).height, greaterThanOrEqualTo(48));
      if (multi) {
        expect(
          tester.getRect(arrow).right,
          lessThan(tester.getRect(title).right),
        );
        expect(
          tester.getRect(arrow).left,
          greaterThan(tester.getRect(find.text(name)).right),
        );
      }
      await tester.tap(title);
      await tester.pump(const Duration(milliseconds: 400));
      expect(switches, multi ? 1 : 0);
      if (multi) {
        await tester.tap(title);
        await tester.pump(const Duration(milliseconds: 80));
        await tester.tap(title);
        await tester.pump(const Duration(milliseconds: 400));
        expect(switches, 1);
      }
      expect(tops, 1);
      expect(tester.takeException(), isNull);
    });
  }

  test('BotGroupMessageModel 与 BotGroupDirectoryListingModel 反序列化', () {
    final msg = BotGroupMessageModel.fromJson({
      'seq': 7,
      'id': 'msg-7',
      'groupId': 'core-rd',
      'senderType': 'user',
      'senderName': '管理员',
      'kind': 'chat',
      'content': '请查看附件',
      'attachments': [
        {
          'id': 'att_1111222233334444',
          'originalName': 'report.pdf',
          'mimeType': 'application/pdf',
          'size': 2048,
          'kind': 'file',
          'relativePath': 'attachments/report.pdf',
          'absolutePath': '/tmp/report.pdf',
        },
      ],
    });
    expect(msg.attachments.length, 1);
    expect(msg.attachments.first.originalName, 'report.pdf');
    expect(msg.attachments.first.readableSize, '2 KB');

    final listing = BotGroupDirectoryListingModel.fromJson({
      'groupId': 'core-rd',
      'scope': 'attachments',
      'workspaceKind': 'attachments',
      'path': '',
      'entries': [
        {
          'name': 'att_1.png',
          'displayName': 'ui.png',
          'kind': 'file',
          'path': 'att_1',
          'size': 1024,
          'previewKind': 'image',
        },
      ],
      'totalCount': 1,
      'truncated': false,
    });
    expect(listing.scope, BotGroupFileScope.attachments);
    expect(listing.entries.single.effectiveLabel, 'ui.png');
    expect(listing.entries.single.isImage, isTrue);
  });

  test('直达点击在 HTTP 层仅发送六字段，保持选项原文', () async {
    final gateway = await _BotGroupFilesTestGateway.start();
    addTearDown(gateway.close);
    final item = BotGroupCrossGroupPendingAskItem.fromJson({
      'askId': 'ask',
      'seq': 7,
      'options': ['A', '@B。'],
      'review': {
        'enabled': true,
        'revision': 3,
        'options': [
          {'optionIndex': 1, 'optionId': 'b', 'to': 'private'},
        ],
      },
    });
    await const GatewayApi(
      requestTimeout: Duration(seconds: 2),
    ).sendBotGroupMessage(
      gateway.config,
      'core-rd',
      content: 'ignored',
      mentions: ['B'],
      preferQueue: true,
      replyToAskId: item.askId,
      replyToAskSeq: item.seq,
      selection: item.review?.select(1, item.options),
    );
    expect(gateway.sentBody, {
      'content': '@B。',
      'replyToAskId': 'ask',
      'replyToAskSeq': 7,
      'optionId': 'b',
      'reviewRevision': 3,
      'clientRequestId': matches(r'^[a-f0-9]{32}$'),
    });
  });

  test('BotGroupsGatewayApi 支持上传群附件并发消息携带 attachments', () async {
    final gateway = await _BotGroupFilesTestGateway.start();
    addTearDown(gateway.close);

    final tempDir = await Directory.systemTemp.createTemp('botgroup-att-test-');
    addTearDown(() => tempDir.delete(recursive: true));
    final file = File('${tempDir.path}/notes.txt');
    await file.writeAsString('hello world!');

    const api = GatewayApi(requestTimeout: Duration(seconds: 2));
    final uploaded = await api.uploadBotGroupAttachments(
      gateway.config,
      groupId: 'core-rd',
      files: [
        PendingSessionAttachmentModel(
          name: 'notes.txt',
          path: file.path,
          size: 12,
        ),
      ],
    );
    expect(gateway.uploadedMultipartField, 'files');
    expect(uploaded.single.id, 'att_abcdef1234567890');

    await api.sendBotGroupMessage(
      gateway.config,
      'core-rd',
      content: '',
      attachments: uploaded,
    );
    expect(gateway.sentAttachmentsPayload?.length, 1);
  });

  testWidgets('BotGroupFilesScreen 支持目录钻取、作用域切换与 Markdown 预览', (tester) async {
    final gateway = await tester.runAsync(_BotGroupFilesTestGateway.start);
    addTearDown(() => tester.runAsync(gateway!.close));

    final group = BotGroupModel.fromJson({
      'id': 'core-rd',
      'name': '核心研发群',
      'members': const [],
    });

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: BotGroupFilesScreen(
          config: gateway!.config,
          group: group,
          gatewayApi: const GatewayApi(requestTimeout: Duration(seconds: 2)),
        ),
      ),
    );
    await _waitForFinder(tester, find.text('focus.md'));
    expect(find.text('focus.md'), findsOneWidget);
    expect(gateway.queries.single, {
      'limit': '50',
      'source': 'deliverables',
      'category': 'all',
    });
    expect(gateway.requestedScopes, isEmpty);
    await tester.tap(find.byTooltip('目录树'));
    await _waitForFinder(tester, find.text('docs'));
    await tester.pumpAndSettle();

    expect(find.text('docs'), findsOneWidget);
    expect(find.byTooltip('上传文件'), findsOneWidget);
    expect(find.text('summary.md'), findsOneWidget);
    // 目录仅展示进入箭头，不展示下载按钮
    expect(
      find.byKey(const ValueKey('botgroup-file-download-docs')),
      findsNothing,
    );
    expect(
      find.byKey(const ValueKey('botgroup-file-download-summary.md')),
      findsOneWidget,
    );

    // 进入子目录后返回上级
    await tester.tap(find.text('docs'));
    await _waitForFinder(tester, find.text('spec.md'));
    await tester.pumpAndSettle();
    expect(find.text('spec.md'), findsOneWidget);
    await tester.tap(find.byTooltip('自动整理'));
    await tester.pumpAndSettle();
    expect(find.text('focus.md'), findsOneWidget);
    await tester.tap(find.byTooltip('目录树'));
    await tester.pumpAndSettle();
    expect(find.text('spec.md'), findsOneWidget);
    expect(gateway.queries, hasLength(1));
    expect(
      find.byKey(const ValueKey('botgroup-files-up-button')),
      findsOneWidget,
    );

    await tester.tap(find.byKey(const ValueKey('botgroup-files-up-button')));
    await _waitForFinder(tester, find.text('summary.md'));
    await tester.pumpAndSettle();
    expect(find.text('summary.md'), findsOneWidget);

    // 切换作用域至工作区：验证 Gateway 返回 type=directory 的目录可点击进入且无下载按钮
    await tester.tap(find.text('工作区'));
    await _waitForFinder(tester, find.text('pubspec.yaml'));
    await tester.pumpAndSettle();
    expect(find.text('apps'), findsOneWidget);
    expect(
      find.byKey(const ValueKey('botgroup-file-download-apps')),
      findsNothing,
    );
    expect(
      find.byKey(const ValueKey('botgroup-file-download-pubspec.yaml')),
      findsOneWidget,
    );
    await tester.tap(find.text('apps'));
    await _waitForFinder(tester, find.text('mobile.txt'));
    await tester.pumpAndSettle();
    expect(find.text('mobile.txt'), findsOneWidget);

    await tester.tap(find.text('群附件'));
    await _waitForFinder(tester, find.text('design-brief.pdf'));
    await tester.pumpAndSettle();
    expect(find.text('design-brief.pdf'), findsOneWidget);
    expect(find.byTooltip('上传文件'), findsNothing);
    expect(find.text('当前目录只读'), findsOneWidget);

    // 切回交付物并打开 Markdown 预览
    await tester.tap(find.text('交付物'));
    await _waitForFinder(tester, find.text('summary.md'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('summary.md'));
    await _waitForFinder(tester, find.textContaining('已完成第一批实现'));
    await tester.pumpAndSettle();
    expect(find.textContaining('已完成第一批实现'), findsOneWidget);

    // 释放空闲 HTTP keep-alive 计时器
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 11));
  });

  testWidgets('BotGroup 顶栏文件入口、输入栏附件胶囊与消息附件卡片渲染正常', (tester) async {
    var openFilesTapped = false;
    var attachTapped = false;
    var submitted = false;
    var removedIndex = -1;
    final controller = TextEditingController();
    addTearDown(controller.dispose);

    final group = BotGroupModel.fromJson({
      'id': 'core-rd',
      'name': '核心研发群',
      'members': const [],
    });
    final msg = BotGroupMessageModel.fromJson({
      'seq': 1,
      'id': 'm-1',
      'groupId': 'core-rd',
      'senderType': 'user',
      'senderName': '管理员',
      'kind': 'chat',
      'content': '',
      'attachments': [
        {
          'id': 'att_1234567890abcdef',
          'originalName': 'report.pdf',
          'mimeType': 'application/pdf',
          'size': 2048,
          'kind': 'file',
          'relativePath': 'attachments/report.pdf',
          'absolutePath': '/tmp/report.pdf',
        },
      ],
    });

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: Scaffold(
          appBar: BotGroupDetailAppBar(
            group: group,
            onOpenMembers: () {},
            onOpenFiles: () => openFilesTapped = true,
            onResetContext: () {},
            onEditGroup: () {},
            onDeleteGroup: () {},
          ),
          body: Column(
            children: [
              Expanded(
                child: ListView(children: [BotGroupMessageCard(message: msg)]),
              ),
              BotGroupComposerBar(
                controller: controller,
                members: const [],
                hintText: '输入消息…',
                submitting: false,
                pendingAttachments: const [
                  PendingSessionAttachmentModel(
                    name: 'spec.docx',
                    path: '/tmp/spec.docx',
                    size: 4096,
                  ),
                ],
                onPickAttachments: () => attachTapped = true,
                onRemoveAttachment: (index) => removedIndex = index,
                onSubmit: () => submitted = true,
              ),
            ],
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('botgroup-app-bar-fade')), findsOneWidget);
    final actionSurface = find.byKey(
      const ValueKey('botgroup-floating-actions-surface'),
    );
    expect(actionSurface, findsOneWidget);
    // 悬浮顶栏右侧最多保留 2 个高频按钮（群成员 + 更多），其余收拢进底部操作面板。
    expect(
      find.descendant(of: actionSurface, matching: find.byType(IconButton)),
      findsNWidgets(2),
    );
    expect(find.byType(PopupMenuButton<String>), findsNothing);

    await tester.tap(find.byKey(const ValueKey('botgroup-more-button')));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('botgroup-files-button')));
    await tester.pumpAndSettle();
    expect(openFilesTapped, isTrue);

    expect(
      find.byKey(
        const ValueKey('botgroup-msg-attachment-att_1234567890abcdef'),
      ),
      findsOneWidget,
    );
    expect(find.text('report.pdf · 2 KB'), findsOneWidget);

    expect(
      find.byKey(const ValueKey('botgroup-pending-attachments-strip')),
      findsOneWidget,
    );
    expect(find.text('spec.docx · 4 KB'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('botgroup-attach-button')));
    expect(attachTapped, isTrue);

    // 仅存在待传附件且文本为空时仍可直接发送
    await tester.tap(find.byIcon(Icons.arrow_upward_rounded));
    expect(submitted, isTrue);

    // 删除待传附件胶囊
    await tester.tap(
      find
          .descendant(
            of: find.byKey(const ValueKey('botgroup-pending-attachment-0')),
            matching: find.byType(Icon),
          )
          .last,
    );
    expect(removedIndex, 0);
  });

  test(
    'GatewayApi.resolveBotGroupFileLink 正确解析群文件链接且 415 降级为预览不可用异常',
    () async {
      final gateway = await _BotGroupFilesTestGateway.start();
      addTearDown(() async => gateway.server.close(force: true));
      const api = GatewayApi();

      final resolved = await api.resolveBotGroupFileLink(
        gateway.config,
        groupId: 'core-rd',
        href: 'file:///tmp/prototype.html',
      );
      expect(resolved.scope, BotGroupFileScope.deliverables);
      expect(resolved.relativePath, 'prototype.html');
      expect(resolved.isTextPreviewable, isTrue);

      await expectLater(
        api.fetchBotGroupTextFile(
          gateway.config,
          groupId: 'core-rd',
          scope: BotGroupFileScope.deliverables,
          path: 'binary.bin',
        ),
        throwsA(isA<SessionFilePreviewUnavailableException>()),
      );
    },
  );

  testWidgets('BotGroupMessageCard 内点击群消息文件链接会走 /botgroups/:id/files/resolve', (
    tester,
  ) async {
    final gateway = await tester.runAsync(_BotGroupFilesTestGateway.start);
    addTearDown(() => tester.runAsync(gateway!.close));

    final msg = BotGroupMessageModel(
      seq: 20,
      id: 'm20',
      groupId: 'core-rd',
      senderType: 'bot',
      senderBotId: 'ui',
      senderName: 'UI 专家',
      kind: 'chat',
      content: '[总结文档](file:///tmp/summary.md)',
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: Scaffold(
          body: BotGroupMessageCard(
            message: msg,
            gatewayConfig: gateway!.config,
            onLongPressMessage: () {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('总结文档'));
    await _waitForFinder(tester, find.textContaining('已完成第一批实现。'));
    await tester.pumpAndSettle();

    expect(find.text('当前消息缺少会话连接信息，无法打开本地文件。'), findsNothing);
    expect(find.textContaining('已完成第一批实现。'), findsOneWidget);
    expect(find.byType(BotGroupHtmlPreviewScreen), findsNothing);

    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 11));
  });
}
