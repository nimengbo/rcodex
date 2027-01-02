import 'package:flutter/services.dart';
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/models/agent_provider_config.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/runtime_model_catalog.dart';
import 'package:remote_vibecoding_mobile/models/taskbot.dart';
import 'package:remote_vibecoding_mobile/screens/taskbot_detail_screen.dart';
import 'package:remote_vibecoding_mobile/services/agent_provider_repository.dart';
import 'package:remote_vibecoding_mobile/services/gateway_api.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/widgets/taskbots/taskbot_composer_bar.dart';

class _FakeControlProviderApi extends GatewayApi {
  @override
  Future<List<AgentProviderConfigModel>> fetchProviders(
    AuthConfig config, {
    String? providerType,
  }) async {
    return [
      AgentProviderConfigModel.fromJson({
        'id': 'prov-codex',
        'type': 'codex',
        'sessionProvider': 'codex',
        'displayName': 'OpenClaw Codex',
        'enabled': true,
        'defaultModel': 'gpt-5.4',
        'models': ['gpt-5.4'],
      }),
    ];
  }
}

class _TaskBotControlFakeGateway {
  _TaskBotControlFakeGateway(this.server);

  final HttpServer server;
  String threadStatus = 'running';
  bool rejectWithQueueFull = false;
  int queueFullRejectedCount = 0;
  String nextDeliveryMode = 'steered';
  int interruptCount = 0;
  final List<String> sentContents = [];
  final deliveries = <Map<String, dynamic>>[];

  static Future<_TaskBotControlFakeGateway> start() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final gateway = _TaskBotControlFakeGateway(server);
    unawaited(gateway._serve());
    return gateway;
  }

  Future<void> close() => server.close(force: true);

  AuthConfig get config => AuthConfig(
    baseUrl: 'http://${server.address.address}:${server.port}',
    username: 'tester',
    token: 'test-token',
  );

  Future<void> _serve() async {
    await for (final req in server) {
      final path = req.uri.path;
      if (path == '/taskbots/bot-1/chat' && req.method == 'GET') {
        await _json(req, HttpStatus.ok, {
          'ok': true,
          'thread': {
            'id': 'primary',
            'botId': 'bot-1',
            'title': '测试助手',
            'status': threadStatus,
            'messages': [
              {
                'id': 'msg-1',
                'role': 'user',
                'content': '请分析最新日志',
                'createdAt': '2026-12-07T08:00:00.000Z',
              },
              ...deliveries,
            ],
          },
          'activeTasks': const [],
        });
      } else if (path == '/taskbots/bot-1/chat/messages' &&
          req.method == 'POST') {
        final rawBody = await utf8.decodeStream(req);
        final decoded = rawBody.isEmpty
            ? <String, dynamic>{}
            : (jsonDecode(rawBody) as Map<String, dynamic>);
        if (rejectWithQueueFull) {
          queueFullRejectedCount += 1;
          await _json(req, HttpStatus.conflict, {
            'ok': false,
            'error': 'taskbot_chat_queue_full',
            'message': '当前排队已满，请稍后再试',
          });
          continue;
        }
        sentContents.add(decoded['content']?.toString() ?? '');
        deliveries.add({
          'id': 'sent-${sentContents.length}',
          'role': 'user',
          'content': sentContents.last,
          'deliveryMode': nextDeliveryMode,
        });
        await _json(req, HttpStatus.ok, {
          'ok': true,
          'deliveryMode': nextDeliveryMode,
          'queuedCount': nextDeliveryMode.startsWith('queued') ? 1 : 0,
          'thread': {
            'id': 'primary',
            'botId': 'bot-1',
            'title': '测试助手',
            'status': threadStatus,
            'messages': [
              {
                'id': 'msg-1',
                'role': 'user',
                'content': '请分析最新日志',
                'createdAt': '2026-12-07T08:00:00.000Z',
              },
              ...deliveries,
            ],
          },
        });
      } else if (path == '/taskbots/bot-1/chat/interrupt' &&
          req.method == 'POST') {
        interruptCount += 1;
        threadStatus = 'idle';
        await _json(req, HttpStatus.ok, {
          'ok': true,
          'stoppedChat': true,
          'stoppedHeartbeat': true,
          'schedulePreserved': true,
        });
      } else {
        await _json(req, HttpStatus.ok, {'ok': true});
      }
    }
  }

  Future<void> _json(
    HttpRequest req,
    int statusCode,
    Map<String, dynamic> body,
  ) async {
    req.response.statusCode = statusCode;
    req.response.headers.contentType = ContentType.json;
    req.response.write(jsonEncode(body));
    await req.response.close();
  }
}

Future<void> _waitForFinder(WidgetTester tester, Finder finder) async {
  for (var i = 0; i < 60; i++) {
    if (finder.evaluate().isNotEmpty) return;
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 25)),
    );
    await tester.pump(const Duration(milliseconds: 20));
  }
}

void main() {
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('com.llfbandit.record/messages'), (_) async => null);
  });
  final previousOverrides = HttpOverrides.current;
  setUpAll(() {
    TestWidgetsFlutterBinding.ensureInitialized();
    HttpOverrides.global = null;
  });
  tearDownAll(() {
    HttpOverrides.global = previousOverrides;
  });

  test('TaskBotChatThread 与 TaskBotInterruptResult 正确解析插话、排队与中断回执', () {
    final steeredThread = TaskBotChatThread.fromJson({
      'id': 'primary',
      'botId': 'bot-1',
      'title': '助手',
      'status': 'running',
      'steered': true,
    });
    final steeredReceipt = resolveTaskBotDeliveryReceipt(steeredThread);
    expect(steeredReceipt?.text, '已实时引导');
    expect(steeredReceipt?.isSteered, isTrue);

    final queuedBusyThread = TaskBotChatThread.fromJson({
      'id': 'primary',
      'botId': 'bot-1',
      'title': '助手',
      'status': 'running',
      'deliveryMode': 'queued',
      'queuedCount': 2,
    });
    final queuedBusyReceipt = resolveTaskBotDeliveryReceipt(queuedBusyThread);
    expect(queuedBusyReceipt?.text, '已排队，当前任务完成后继续');
    expect(queuedBusyReceipt?.isSteered, isFalse);
    expect(queuedBusyReceipt?.queuedCount, 2);

    final queuedApprovalThread = TaskBotChatThread.fromJson({
      'id': 'primary',
      'botId': 'bot-1',
      'title': '助手',
      'status': 'waiting_approval',
      'deliveryMode': 'queued_approval',
    });
    final queuedApprovalReceipt = resolveTaskBotDeliveryReceipt(
      queuedApprovalThread,
    );
    expect(queuedApprovalReceipt?.text, '已排队，处理当前审批后继续');

    expect(
      isTaskBotQueueFullError(Exception('taskbot_chat_queue_full: 排队已满')),
      isTrue,
    );
    expect(isTaskBotQueueFullError(Exception('Connection timed out')), isFalse);

    final interruptResult = TaskBotInterruptResult.fromJson({
      'ok': true,
      'stoppedChat': true,
      'stoppedHeartbeat': true,
      'stoppedSchedules': 1,
      'schedulePreserved': true,
    });
    expect(interruptResult.stoppedAutomationOrTask, isTrue);
  });

  testWidgets('TaskBotComposerBar 运行中输入仍保留停止按钮且不再显示投递横条', (
    tester,
  ) async {
    final controller = TextEditingController();
    addTearDown(controller.dispose);
    var stopTapped = 0;
    var sendTapped = 0;

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomCenter,
            child: TaskBotComposerBar(
              controller: controller,
              hintText: '运行中，可插话或排队',
              enabled: true,
              submitting: false,
              canInterrupt: true,
              onSubmit: () => sendTapped += 1,
              onInterrupt: () => stopTapped += 1,
              providerSelector: const SizedBox.shrink(),
              runtimeSelector: const SizedBox.shrink(),
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('taskbot-delivery-receipt')), findsNothing);

    // 运行期空输入时显示二合一红圆停止按钮；输入文案后切为发送按钮，清空恢复停止按钮。
    expect(
      find.byKey(const ValueKey('taskbot-composer-stop-button')),
      findsOneWidget,
    );
    await tester.tap(
      find.byKey(const ValueKey('taskbot-composer-stop-button')),
    );
    expect(stopTapped, 1);

    await tester.enterText(
      find.byKey(const ValueKey('taskbot-composer-text-field')),
      '先排查登录超时',
    );
    await tester.pump();
    expect(
      find.byKey(const ValueKey('taskbot-composer-stop-button')),
      findsNothing,
    );
    expect(find.byKey(const ValueKey('taskbot-composer-action')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('taskbot-composer-action')));
    expect(sendTapped, 1);

    await tester.enterText(
      find.byKey(const ValueKey('taskbot-composer-text-field')),
      '',
    );
    await tester.pump();
    expect(
      find.byKey(const ValueKey('taskbot-composer-stop-button')),
      findsOneWidget,
    );
  });

  testWidgets('TaskBotDetailScreen 支持运行中插话引导、队列满保留草稿与一键停止', (
    tester,
  ) async {
    final gateway = (await tester.runAsync(_TaskBotControlFakeGateway.start))!;
    addTearDown(() => tester.runAsync(gateway.close));

    const bot = TaskBotModel(
      id: 'bot-1',
      name: '测试助手',
      provider: 'codex',
      providerConfigId: 'prov-codex',
      model: 'gpt-5.4',
    );
    final providerRepo = AgentProviderRepository(api: _FakeControlProviderApi());
    final catalog = RuntimeModelCatalogModel.fromJson({
      'providers': [
        {
          'provider': 'codex',
          'providerConfigId': 'prov-codex',
          'label': 'OpenClaw Codex',
          'defaultModel': 'gpt-5.4',
          'models': [
            {'id': 'gpt-5.4', 'label': 'GPT-5.4', 'source': 'runtime'},
          ],
        },
      ],
    });

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: TaskBotDetailScreen(
          config: gateway.config,
          bot: bot,
          gatewayApi: const GatewayApi(requestTimeout: Duration(seconds: 2)),
          providerRepository: providerRepo,
          loadModelCatalog: ({bool forceRefresh = false}) async => catalog,
        ),
      ),
    );
    await _waitForFinder(
      tester,
      find.byKey(const ValueKey('taskbot-composer-stop-button')),
    );

    // 1. 运行期输入框依然启用且停止按钮常驻。
    final textField = tester.widget<TextField>(
      find.byKey(const ValueKey('taskbot-composer-text-field')),
    );
    expect(textField.enabled, isTrue);
    expect(
      find.byKey(const ValueKey('taskbot-composer-stop-button')),
      findsOneWidget,
    );

    // 2. 运行中发送插话并展示「已实时引导」。
    await tester.enterText(
      find.byKey(const ValueKey('taskbot-composer-text-field')),
      '先看网关错误栈',
    );
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('taskbot-composer-action')));
    await tester.pump();
    await _waitForFinder(tester, find.text('已实时引导'));
    await tester.pump(const Duration(milliseconds: 250));
    await _waitForFinder(
      tester,
      find.byKey(const ValueKey('taskbot-action-send')),
    );
    await tester.pump(const Duration(milliseconds: 250));

    expect(gateway.sentContents, ['先看网关错误栈']);
    expect(find.text('已实时引导'), findsOneWidget);

    final badge = find.byKey(const ValueKey('taskbot-delivery-badges'));
    expect(find.byKey(const ValueKey('taskbot-delivery-receipt')), findsNothing);
    expect(find.descendant(of: find.byKey(const ValueKey('taskbot-msg-sent-1')), matching: badge), findsOneWidget);
    expect(tester.getSize(badge).width, lessThan(160));
    await tester.tap(find.text('已实时引导'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byKey(const ValueKey('taskbot-delivery-details-sheet')), findsOneWidget);
    expect(find.textContaining('已补充到'), findsOneWidget);
    await tester.tapAt(const Offset(10, 10));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    gateway.nextDeliveryMode = 'queued';
    await tester.enterText(find.byKey(const ValueKey('taskbot-composer-text-field')), '然后检查日志');
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('taskbot-composer-action')));
    await _waitForFinder(tester, find.text('已排队'));
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.descendant(of: find.byKey(const ValueKey('taskbot-msg-sent-2')), matching: find.text('已排队')), findsOneWidget);
    expect(find.text('已实时引导'), findsOneWidget);
    await tester.tap(find.text('已排队'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.textContaining('发送时排队消息数 · 1'), findsOneWidget);
    await tester.tapAt(const Offset(10, 10));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    // 3. 队列已满时不丢弃用户草稿，原样回填输入框。
    gateway.rejectWithQueueFull = true;
    await tester.enterText(
      find.byKey(const ValueKey('taskbot-composer-text-field')),
      '这条排队内容不能丢失',
    );
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('taskbot-composer-action')));
    await tester.pump();
    for (var i = 0; i < 60 && gateway.queueFullRejectedCount == 0; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 25)),
      );
      await tester.pump(const Duration(milliseconds: 20));
    }
    await tester.pump(const Duration(milliseconds: 250));
    await _waitForFinder(tester, find.text('排队已满，请稍候再试'));

    expect(gateway.queueFullRejectedCount, 1);
    expect(find.text('排队已满，请稍候再试'), findsOneWidget);

    final restoredController = tester
        .widget<TextField>(
          find.byKey(const ValueKey('taskbot-composer-text-field')),
        )
        .controller!;
    expect(restoredController.text, '这条排队内容不能丢失');

    // 4. 清空未发出草稿后，主圆钮切回停止态；点击请求中断并使运行状态收敛到 idle。
    await tester.enterText(
      find.byKey(const ValueKey('taskbot-composer-text-field')),
      '',
    );
    await tester.pump();
    await tester.tap(
      find.byKey(const ValueKey('taskbot-composer-stop-button')),
    );
    for (
      var i = 0;
      i < 60 &&
          (gateway.interruptCount == 0 ||
              find
                  .byKey(const ValueKey('taskbot-composer-stop-button'))
                  .evaluate()
                  .isNotEmpty);
      i++
    ) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 25)),
      );
      await tester.pump(const Duration(milliseconds: 20));
    }

    expect(gateway.interruptCount, 1);
    expect(
      find.byKey(const ValueKey('taskbot-composer-stop-button')),
      findsNothing,
    );

    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 11));
  });
}
