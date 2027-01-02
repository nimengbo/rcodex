import 'package:rcodex_protocol/models/session_followup_queue.dart';
import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_protocol/models/message_quote_ref.dart';
import 'support/code_reader_test_support.dart';
import 'package:remote_vibecoding_mobile/di/service_registry.dart';
import 'package:remote_vibecoding_mobile/models/agent_provider_config.dart';
import 'package:remote_vibecoding_mobile/models/agent_timeline_item.dart';
import 'package:remote_vibecoding_mobile/models/approval_request.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/chat_message.dart';
import 'package:remote_vibecoding_mobile/models/gateway_event.dart';
import 'package:remote_vibecoding_mobile/models/input_request.dart';
import 'package:remote_vibecoding_mobile/models/remote_session.dart';
import 'package:remote_vibecoding_mobile/models/provider_capabilities.dart';
import 'package:remote_vibecoding_mobile/models/runtime_model_catalog.dart';
import 'package:remote_vibecoding_mobile/models/schedule_draft.dart';
import 'package:remote_vibecoding_mobile/models/session_attachment.dart';
import 'package:remote_vibecoding_mobile/models/session_change.dart';
import 'package:remote_vibecoding_mobile/models/session_conversation_render_row.dart';
import 'package:remote_vibecoding_mobile/models/workspace_file_reference.dart';
import 'package:remote_vibecoding_mobile/screens/session_file_diff_screen.dart';
import 'package:remote_vibecoding_mobile/screens/session_detail_screen.dart';
import 'package:remote_vibecoding_mobile/services/agent_provider_repository.dart';
import 'package:remote_vibecoding_mobile/services/gateway_api.dart';
import 'package:remote_vibecoding_mobile/services/gateway_api_exception.dart';
import 'package:remote_vibecoding_mobile/services/gateway_socket.dart';
import 'package:remote_vibecoding_mobile/services/session_conversation_store.dart';
import 'package:remote_vibecoding_mobile/services/session_conversation_position_controller.dart';
import 'package:remote_vibecoding_mobile/services/session_detail_cache_service.dart';
import 'package:remote_vibecoding_mobile/widgets/session_detail/session_conversation_viewport.dart';
import 'package:remote_vibecoding_mobile/widgets/session_detail/session_detail_scaffold.dart';
import 'package:remote_vibecoding_mobile/widgets/running_mascot_indicator.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues(const {});
    // 进入文件页会让会话释放常亮锁；后台解析让该异步平台回调实际完成。
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMessageHandler(
          'dev.flutter.pigeon.wakelock_plus_platform_interface.WakelockPlusApi.toggle',
          (_) async =>
              const StandardMessageCodec().encodeMessage(<Object?>[null]),
        );
  });

  testWidgets('Pi 运行中点发送按钮直接插话，不弹出排队或方式选择', (tester) async {
    final session = RemoteSessionModel.fromJson({
      ..._session('pi-direct-steer', status: 'running').toJson(),
      'provider': 'pi-agent',
    });
    final api = _ForegroundSyncGatewayApi(
      session: session,
      blockSteerSession: true,
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);
    await tester.enterText(
      find.byKey(const ValueKey('session-composer-text-field')),
      '补充当前要求',
    );
    await tester.pump();
    await tester.tap(find.byTooltip('插话'));
    await _pumpUntil(tester, () => api.steerSessionCount == 1);
    expect(api.lastSteerPrompt, '补充当前要求');
    expect(api.lastSteerDeliveryMode, 'steer');
    expect(api.lastSteerClientMessageId, isNotEmpty);
    expect(find.text('插话引导当前任务'), findsNothing);
    expect(find.text('当前任务完成后处理'), findsNothing);
    expect(find.byType(BottomSheet), findsNothing);
    api.releaseSteerSession();
    await tester.pump();
    expect(api.steerSessionCount, 1);
    expect(tester.takeException(), isNull);
    await _disposeSession(tester, api);
  });

  testWidgets('历史中文及坏链接不让详情白屏且缓存重开仍显示流水', (tester) async {
    final session = _session('malformed-history-link');
    const text = '[服务日志](日志/运行.log) [坏链接](logs/service-%Q0.log)\n\n回复正常显示';
    final page = _eventPage(session.id, text: text, second: 1);
    for (var open = 0; open < 2; open++) {
      final api = _ForegroundSyncGatewayApi(
        session: session,
        initialEventPage: page,
        liveEventPages: [page],
      );
      await _pumpSession(tester, api);
      await _pumpUntil(tester, () => api.sessionRequestCount > 0);
      for (var frame = 0; frame < 10; frame++) {
        await tester.pump(const Duration(milliseconds: 50));
        expect(tester.takeException(), isNull);
        expect(find.byType(ErrorWidget), findsNothing);
        expect(find.byType(SessionDetailScaffold), findsOneWidget);
        expect(_conversationRowsContainText(tester, text), isTrue);
        expect(
          find.byKey(const ValueKey('session-composer-text-field')),
          findsOneWidget,
        );
      }
      await _disposeSession(tester, api);
    }
  });

  testWidgets('失败对话切换无推理模型后再发送不会重新带入旧档位', (tester) async {
    final api = _OptionalReasoningGatewayApi(
      session: RemoteSessionModel.fromJson({
        ..._session('optional-reasoning', status: 'failed').toJson(),
        'sessionType': 'assistant',
        'canResume': true,
        'modelOverride': 'grok-4.7',
        'modelLabel': 'grok-4.7',
        'reasoningEffort': 'low',
      }),
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);
    await tester.tap(find.byTooltip('选择模型、速度和推理强度'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    // 已移除“不指定”档位；通过真实模型切换清空不支持的旧推理参数，保留发送回归覆盖。
    expect(
      find.byKey(const ValueKey('session-runtime-effort-stop-default')),
      findsNothing,
    );
    expect(find.text('不指定'), findsNothing);
    expect(
      find.byKey(const ValueKey('session-runtime-model-panel')),
      findsOneWidget,
    );
    await tester.tap(find.text('Grok Fast'));
    await tester.pump();
    final menu = find.byKey(const ValueKey('session-runtime-menu-background'));
    for (var frame = 0; frame < 80 && menu.evaluate().isNotEmpty; frame++) {
      await tester.pump(const Duration(milliseconds: 16));
    }
    expect(api.runtimeUpdates, 1);
    expect(api.session.reasoningEffort, isNull);
    expect(api.session.modelOverride, 'grok-fast');
    expect(
      find.byKey(const ValueKey('session-runtime-menu-background')),
      findsNothing,
    );
    await tester.tap(find.byKey(const ValueKey('session-composer-text-field')));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.enterText(
      find.byKey(const ValueKey('session-composer-text-field')),
      '再次发送',
    );
    await tester.pump();
    await tester.tap(find.byTooltip('发送'));
    await tester.pump();
    expect(api.continueSessionCount, 1);
    expect(api.lastContinueReasoningEffort, isNull);
    await _disposeSession(tester, api);
  });

  for (final scenario in [
    (
      transport: 'async-message',
      status: 'pending',
      blocking: false,
      waits: false,
    ),
    (
      transport: 'server-request',
      status: 'pending',
      blocking: false,
      waits: false,
    ),
    (
      transport: 'server-request',
      status: 'pending',
      blocking: true,
      waits: true,
    ),
    (
      transport: 'server-request',
      status: 'sending',
      blocking: true,
      waits: true,
    ),
    (
      transport: 'server-request',
      status: 'uncertain',
      blocking: true,
      waits: true,
    ),
    (
      transport: 'server-request',
      status: 'submitted',
      blocking: true,
      waits: false,
    ),
    (
      transport: 'server-request',
      status: 'pending',
      blocking: null,
      waits: true,
    ),
  ]) {
    testWidgets(
      '问答阻塞状态 ${scenario.transport}/${scenario.status}/${scenario.blocking}',
      (tester) async {
        final session = _session('question-$scenario', status: 'running');
        final api = _ForegroundSyncGatewayApi(session: session);
        final socket = _ControlledGatewaySocket();
        await _pumpSession(tester, api, gatewaySocket: socket);
        await _waitForInitialLoad(tester, api);
        socket.emit(
          GatewayEvent(
            type: scenario.status == 'pending'
                ? 'input-requested'
                : 'input-resolved',
            sessionId: session.id,
            timestamp: '2026-10-16T10:00:00Z',
            payload: {
              'request': {
                'id': 'request',
                'sessionId': session.id,
                'itemId': 'question',
                'transport': scenario.transport,
                'status': scenario.status,
                if (scenario.blocking != null) 'isBlocking': scenario.blocking,
                'createdAt': '2026-10-16T10:00:00Z',
                'questions': [
                  {'id': 'q', 'question': '选择哪种方案？', 'options': []},
                ],
              },
            },
          ),
        );
        await tester.pump();
        await tester.pump();
        final scaffold = tester.widget<SessionDetailScaffold>(
          find.byType(SessionDetailScaffold),
        );
        expect(
          scaffold.pendingInputCount,
          scenario.status == 'pending' ? 1 : 0,
        );
        expect(scaffold.canSubmitFollowUp, !scenario.waits);
        expect(scaffold.statusText, scenario.waits ? '待处理' : '执行中');
        expect(
          scaffold.mascotState,
          scenario.waits
              ? SessionMascotState.waiting
              : SessionMascotState.working,
        );
        if (scenario.waits) {
          // 阻塞状态下即使有残留草稿触发提交回调，也不得发出请求。
          scaffold.inputController.text = '补充需求';
          scaffold.onSubmitFollowUp();
        } else {
          // 从真实输入栏提交，确认非阻塞问题出现后仍可插话。
          await tester.enterText(
            find.byKey(const ValueKey('session-composer-text-field')),
            '补充需求',
          );
          await tester.pump();
          await tester.tap(find.byTooltip('插话'));
        }
        await tester.pump();
        expect(api.steerSessionCount, scenario.waits ? 0 : 1);
        await _disposeSession(tester, api);
      },
    );
  }

  testWidgets('被动 Socket 异常不再显示会话信息加载失败横幅', (tester) async {
    final session = _session('silent-socket-error-session');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: _eventPage(session.id, text: '继续保留的正文', second: 1),
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    socket.emitError(Exception('加载会话详情失败'));
    await tester.pump();

    expect(find.textContaining('加载会话详情失败'), findsNothing);
    expect(find.text('继续保留的正文'), findsOneWidget);
    expect(find.byKey(const ValueKey('session-detail-error')), findsNothing);
    await _disposeSession(tester, api);
  });

  testWidgets('首次被动读取失败不替换为会话信息异常页面', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session('silent-initial-error-session'),
      initialEventError: Exception('加载会话详情失败'),
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    expect(find.textContaining('加载会话详情失败'), findsNothing);
    expect(find.byKey(const ValueKey('session-detail-error')), findsNothing);
    expect(
      find.byKey(const ValueKey('session-composer-text-field')),
      findsOneWidget,
    );
    await _disposeSession(tester, api);
  });

  for (final scenario in [
    (
      name: '未确认的插话失败仍显示错误并保留草稿',
      confirmed: false,
      rejected: false,
      editDraft: false,
    ),
    (
      name: '插话权威事件已确认时响应丢失不误报失败或留下重复草稿',
      confirmed: true,
      rejected: false,
      editDraft: false,
    ),
    (
      name: '明确的业务拒绝即使收到同文事件也不隐藏失败',
      confirmed: true,
      rejected: true,
      editDraft: false,
    ),
    (
      name: '确认后响应丢失不清空后来编辑的草稿',
      confirmed: true,
      rejected: false,
      editDraft: true,
    ),
  ]) {
    final confirmed = scenario.confirmed;
    final accepted = confirmed && !scenario.rejected;
    testWidgets(scenario.name, (tester) async {
      final session = _session(
        'submission-confirmation-${scenario.name}',
        status: 'running',
        activeTurnId: 'turn-submission',
      );
      final api = _ForegroundSyncGatewayApi(
        session: session,
        initialEventPage: _eventPage(session.id, text: '原有正文', second: 1),
        blockSteerSession: true,
      );
      final store = SessionConversationStore();
      final socket = _ControlledGatewaySocket();
      await _pumpSession(
        tester,
        api,
        gatewaySocket: socket,
        conversationStore: store,
      );
      await _waitForInitialLoad(tester, api);
      const prompt = '核对这一条新需求';
      final composer = find.byKey(
        const ValueKey('session-composer-text-field'),
      );
      await tester.enterText(composer, prompt);
      await tester.pump();
      await tester.tap(find.byTooltip('插话'));
      await _pumpUntil(tester, () => api.steerSessionCount == 1);
      if (confirmed) {
        socket.emit(
          GatewayEvent(
            type: 'session-user-input',
            sessionId: session.id,
            timestamp: '2026-08-12T08:10:03.000Z',
            payload: const {'prompt': prompt},
          ),
        );
        await tester.pump();
        await tester.pump();
      }
      const editedDraft = '另一条尚未提交的需求';
      if (scenario.editDraft) {
        tester.widget<TextField>(composer).controller!.text = editedDraft;
      }
      api.failSteerSession(
        scenario.rejected
            ? const GatewayApiException(
                message: '本次提交被服务端拒绝',
                statusCode: 409,
                code: 'session_busy',
              )
            : Exception('本次提交响应丢失'),
      );
      await _pumpUntil(tester, () => api.sessionRequestCount >= 2);
      await tester.pump();

      expect(api.steerSessionCount, 1);
      expect(
        tester.widget<TextField>(composer).controller!.text,
        scenario.editDraft ? editedDraft : (accepted ? '' : prompt),
      );
      expect(
        find.textContaining(scenario.rejected ? '本次提交被服务端拒绝' : '本次提交响应丢失'),
        accepted ? findsNothing : findsOneWidget,
      );
      expect(
        store.state.messages.where((m) => m.isUser && m.text == prompt),
        hasLength(confirmed ? 1 : 0),
      );
      await _disposeSession(tester, api);
    });
  }

  for (final scenario in [
    (status: 502, receipt: 'socket', code: null, edited: false),
    (status: 503, receipt: 'socket', code: null, edited: false),
    (
      status: 504,
      receipt: 'socket',
      code: 'relay_request_timeout',
      edited: false,
    ),
    (status: 502, receipt: 'http', code: null, edited: false),
    (status: 502, receipt: 'http', code: null, edited: true),
    (status: 502, receipt: 'old', code: null, edited: false),
    (status: 502, receipt: 'none', code: null, edited: false),
    (
      status: 409,
      receipt: 'socket',
      code: 'session_steer_unavailable',
      edited: false,
    ),
    (
      status: 502,
      receipt: 'socket',
      code: 'session_provider_unavailable',
      edited: false,
    ),
  ]) {
    testWidgets('插话 HTTP ${scenario.status} 接收确认 ${scenario.receipt} '
        '${scenario.code} 编辑=${scenario.edited}', (tester) async {
      final session = _session(
        'http-submission-${scenario.status}-${scenario.receipt}-${scenario.code}-${scenario.edited}',
        status: 'running',
        activeTurnId: 'turn-http-submission',
      );
      final livePages = <SessionEventPage>[];
      final api = _ForegroundSyncGatewayApi(
        session: session,
        initialEventPage: _eventPage(session.id, text: '原有正文', second: 1),
        blockSteerSession: true,
        liveEventPages: livePages,
      );
      final socket = _ControlledGatewaySocket();
      final store = SessionConversationStore();
      await _pumpSession(
        tester,
        api,
        gatewaySocket: socket,
        conversationStore: store,
      );
      await _waitForInitialLoad(tester, api);
      const prompt = '这条插话只提交一次';
      final composer = find.byKey(
        const ValueKey('session-composer-text-field'),
      );
      await tester.enterText(composer, prompt);
      await tester.pump();
      await tester.tap(find.byTooltip('插话'));
      await _pumpUntil(tester, () => api.steerSessionCount == 1);
      final eventReadsBeforeFailure = api.liveEventRequestCount;
      final receipt = GatewayEvent(
        type: 'session-user-input',
        sessionId: session.id,
        timestamp: scenario.receipt == 'old'
            ? '2026-08-12T08:10:00.000Z'
            : '2026-08-12T08:10:03.000Z',
        payload: const {'prompt': prompt},
      );
      if (scenario.receipt == 'socket') {
        socket.emit(receipt);
        await tester.pump();
        await tester.pump();
      } else if (scenario.receipt == 'http' || scenario.receipt == 'old') {
        livePages.add(
          SessionEventPage(events: [receipt], hasMore: false, nextBefore: null),
        );
      }
      const editedDraft = '另一个尚未提交的想法';
      if (scenario.edited) {
        tester.widget<TextField>(composer).controller!.text = editedDraft;
      }
      final message = '插话 HTTP ${scenario.status}';
      api.failSteerSession(
        GatewayApiException(
          message: message,
          statusCode: scenario.status,
          code: scenario.code,
        ),
      );
      await _pumpUntil(tester, () => api.sessionRequestCount >= 2);
      await tester.pump();

      final accepted =
          (scenario.receipt == 'socket' || scenario.receipt == 'http') &&
          scenario.status >= 500 &&
          scenario.code?.startsWith('session_') != true;
      expect(api.steerSessionCount, 1);
      expect(
        tester.widget<TextField>(composer).controller!.text,
        scenario.edited ? editedDraft : (accepted ? '' : prompt),
      );
      expect(find.text(message), accepted ? findsNothing : findsOneWidget);
      if (accepted) {
        expect(
          store.state.messages.where((m) => m.isUser && m.text == prompt),
          hasLength(1),
        );
      }
      if (scenario.receipt == 'socket') {
        expect(api.liveEventRequestCount, eventReadsBeforeFailure);
      } else {
        expect(api.liveEventRequestCount - eventReadsBeforeFailure, 1);
      }
      await _disposeSession(tester, api);
    });
  }

  for (final succeeded in [false, true]) {
    testWidgets('退出详情后迟到的提交${succeeded ? '成功' : '失败'}不恢复计时器或访问输入框', (
      tester,
    ) async {
      final session = _session(
        'submission-disposed-$succeeded',
        status: 'running',
        activeTurnId: 'turn-submission',
      );
      final api = _ForegroundSyncGatewayApi(
        session: session,
        initialEventPage: _eventPage(session.id, text: '原有正文', second: 1),
        blockSteerSession: true,
      );
      await _pumpSession(tester, api);
      await _waitForInitialLoad(tester, api);
      await tester.enterText(
        find.byKey(const ValueKey('session-composer-text-field')),
        '核对退出页面时的提交',
      );
      await tester.pump();
      await tester.tap(find.byTooltip('插话'));
      await _pumpUntil(tester, () => api.steerSessionCount == 1);

      await tester.pumpWidget(const SizedBox.shrink());
      if (succeeded) {
        api.releaseSteerSession();
      } else {
        api.failSteerSession(Exception('迟到的提交失败'));
      }
      await tester.pump();
      await tester.pump(const Duration(seconds: 2));
      expect(tester.takeException(), isNull);
      api.releasePendingRequests();
    });
  }

  testWidgets('会话状态先返回且正文仍在途时保留加载视图', (tester) async {
    final session = _session('metadata-before-history');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      blockInitialEvents: true,
      blockSessionRequestNumber: 1,
      blockInitialTimeline: true,
      initialEventPage: _eventPage(session.id, text: '首条正文', second: 1),
    );
    await _pumpSession(tester, api);
    await _pumpUntil(tester, () => api.initialEventRequestCount == 1);
    api.releaseBlockedSession(_session(session.id, status: 'running'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.byKey(const ValueKey('chat-skeleton')), findsOneWidget);
    expect(find.text('等待会话输出...'), findsNothing);
    api.releaseInitialEvents();
    await _pumpUntil(tester, () => find.text('首条正文').evaluate().isNotEmpty);
    await _disposeSession(tester, api);
  });

  testWidgets('首次旧事件快照晚到时保留已经显示的 WebSocket 消息', (tester) async {
    final session = _session('initial-event-race-session', status: 'running');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      blockInitialEvents: true,
      initialEventPage: _eventPage(session.id, text: '较旧的首次快照', second: 1),
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _pumpUntil(tester, () => api.initialEventRequestCount == 1);

    socket.emit(
      _eventPage(session.id, text: '实时到达的新消息', second: 2).events.single,
    );
    await tester.pump();

    api.releaseInitialEvents();
    await _pumpUntil(tester, () => find.text('较旧的首次快照').evaluate().isNotEmpty);

    expect(find.text('实时到达的新消息'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('初始化同步在途时 WebSocket 就绪只追加一次尾随对账', (tester) async {
    final session = _session('initial-socket-tail-session', status: 'running');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      blockInitialEvents: true,
      initialEventPage: _eventPage(session.id, text: '初始化结果', second: 1),
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _pumpUntil(tester, () => api.initialEventRequestCount == 1);

    socket.emitConnection(true);
    socket.emitConnection(true);
    await tester.pump();
    expect(api.liveEventRequestCount, 0);

    api.releaseInitialEvents();
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    await tester.pump(const Duration(milliseconds: 100));

    expect(api.liveEventRequestCount, 1);
    expect(api.sessionRequestCount, 2);
    expect(api.liveAfterValues.single, '2026-08-12T08:10:00.999Z');
    expect(api.recentSecondRequestCount, 0);
    await _disposeSession(tester, api);
  });

  testWidgets('增量积压回退两页快照并保留历史入口', (tester) async {
    final session = _session('incremental-backlog');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: _eventPage(session.id, text: '初始内容', second: 1),
      liveEventPages: [
        _eventPage(session.id, text: '积压探测', second: 8, hasMore: true),
        _eventPage(session.id, text: '最新内容', second: 9, hasMore: true),
      ],
      recentSecondPage: _eventPage(
        session.id,
        text: '第二页内容',
        second: 7,
        hasMore: true,
      ),
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);
    socket.emitConnection(true);
    await _pumpUntil(
      tester,
      () => api.liveEventRequestCount == 2 && api.recentSecondRequestCount == 1,
    );
    await tester.pump(const Duration(milliseconds: 100));
    expect(api.liveAfterValues, ['2026-08-12T08:10:00.999Z', null]);
    expect(_conversationRowsContainText(tester, '最新内容'), isTrue);
    expect(_conversationRowsContainText(tester, '第二页内容'), isTrue);
    expect(
      find.byKey(const ValueKey('older-events-idle-icon')),
      findsOneWidget,
    );
    await _disposeSession(tester, api);
  });

  testWidgets('首次 Timeline 失败时正常事件仍可独立显示', (tester) async {
    final session = _session('initial-timeline-error-session');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: _eventPage(
        session.id,
        text: 'Timeline 失败也要显示的消息',
        second: 1,
      ),
      timelineErrorRequestNumber: 1,
    );

    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    expect(find.text('Timeline 失败也要显示的消息'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('首次只读两页且第一页不等待慢第二页或 Timeline', (tester) async {
    final session = _session('bounded-two-page-first-paint');
    final store = SessionConversationStore();
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: _eventPage(
        session.id,
        text: '第一页立即可阅读',
        second: 9,
        hasMore: true,
      ),
      recentSecondPage: _eventPage(
        session.id,
        text: '第二页返回后再合并',
        second: 8,
        hasMore: true,
      ),
      blockRecentSecondPage: true,
      blockInitialTimeline: true,
    );
    await _pumpSession(tester, api, conversationStore: store);
    await _pumpUntil(tester, () => api.recentSecondRequestCount == 1);
    expect(find.text('第一页立即可阅读'), findsOneWidget);
    expect(_conversationRowsContainText(tester, '第二页返回后再合并'), isFalse);
    api.releaseRecentSecondPage();
    await _pumpUntil(
      tester,
      () => _conversationRowsContainText(tester, '第二页返回后再合并'),
    );
    expect(_conversationRowsContainText(tester, '第一页立即可阅读'), isTrue);
    await tester.pump(const Duration(seconds: 2));
    expect(api.initialEventRequestCount, 1);
    expect(api.recentSecondRequestCount, 1);
    expect(api.olderEventRequestCount, 0);
    expect(store.state.canLoadOlderEvents, isTrue);
    await _disposeSession(tester, api);
  });

  testWidgets('热快照首帧保留 Timeline 和文件清单', (tester) async {
    final session = _session('hot-snapshot-first-frame-session');
    final fileChanges = _turnFiles(['lib/session_cache.dart']);
    final timeline = AgentTimelinePage(
      items: [
        _timelineItem(
          session.id,
          1,
          text: '缓存中的 Timeline 回复',
          turnId: 'turn-hot-cache',
        ),
      ],
      latestSequence: 1,
      turnFileCounts: const {'turn-hot-cache': 1},
      turnFileChanges: {'turn-hot-cache': fileChanges},
    );
    ServiceRegistry.sessionDetailCache.put(
      'foreground-sync-space',
      session.id,
      SessionDetailCacheEntry(
        session: session,
        approvals: const [],
        inputRequests: const [],
        conversation: SessionConversationStoreSnapshot(
          messages: const [
            ChatMessageModel(
              id: 'hot-user',
              type: 'user',
              text: '缓存需求',
              timestamp: '2026-08-12T08:10:00.000Z',
              isComplete: true,
              turnId: 'turn-hot-cache',
            ),
            ChatMessageModel(
              id: 'hot-assistant',
              type: 'assistant',
              text: '缓存中的 Timeline 回复',
              timestamp: '2026-08-12T08:10:01.000Z',
              isComplete: true,
              turnId: 'turn-hot-cache',
              assistantPhase: 'final_answer',
            ),
          ],
          projectionEvents: const [],
          timeline: timeline,
          hasMoreOlderEvents: false,
          hasLoadedOlder: false,
          turnFileCounts: const {'turn-hot-cache': 1},
          turnFileChanges: {'turn-hot-cache': fileChanges},
        ),
        showRawEvents: false,
      ),
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      blockFirstLiveEvents: true,
    );

    await _pumpSession(tester, api);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    expect(find.text('缓存中的 Timeline 回复'), findsOneWidget);
    expect(find.text('本轮改动 · 1'), findsOneWidget);
    expect(find.text('session_cache.dart'), findsOneWidget);
    expect(find.byKey(const ValueKey('chat-skeleton')), findsNothing);
    await _disposeSession(tester, api);
  });

  testWidgets('Codex 空 Timeline 热快照仍恢复文件清单', (tester) async {
    final session = _session('codex-empty-timeline-file-list-session');
    final fileChanges = _turnFiles(['lib/codex_cache.dart']);
    ServiceRegistry.sessionDetailCache.put(
      'foreground-sync-space',
      session.id,
      SessionDetailCacheEntry(
        session: session,
        approvals: const [],
        inputRequests: const [],
        conversation: SessionConversationStoreSnapshot(
          messages: const [
            ChatMessageModel(
              id: 'codex-user',
              type: 'user',
              text: '缓存需求',
              timestamp: '2026-09-29T08:10:00.000Z',
              isComplete: true,
              turnId: 'turn-codex-cache',
            ),
            ChatMessageModel(
              id: 'codex-assistant',
              type: 'assistant',
              text: '缓存中的 Codex 回复',
              timestamp: '2026-09-29T08:10:01.000Z',
              isComplete: true,
              turnId: 'turn-codex-cache',
              assistantPhase: 'final_answer',
            ),
          ],
          projectionEvents: const [],
          timeline: AgentTimelinePage.empty,
          hasMoreOlderEvents: false,
          hasLoadedOlder: false,
          turnFileCounts: const {'turn-codex-cache': 1},
          turnFileChanges: {'turn-codex-cache': fileChanges},
        ),
        showRawEvents: false,
      ),
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      blockFirstLiveEvents: true,
    );

    await _pumpSession(tester, api);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    expect(find.text('缓存中的 Codex 回复'), findsOneWidget);
    expect(find.text('本轮改动 · 1'), findsOneWidget);
    expect(find.text('codex_cache.dart'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('审批 resolved 先到时旧 pending 初始快照不能复活', (tester) async {
    final session = _session('initial-approval-race-session');
    const pending = ApprovalRequestModel(
      id: 'approval-race',
      sessionId: 'initial-approval-race-session',
      status: 'pending',
      summary: '不应复活的授权',
      reason: '旧快照',
      createdAt: '2026-08-12T08:00:00.000Z',
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialApproval: pending,
      blockInitialApprovals: true,
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _pumpUntil(tester, () => api.approvalRequestCount == 1);

    socket.emit(
      const GatewayEvent(
        type: 'approval-resolved',
        timestamp: '2026-08-12T08:00:01.000Z',
        sessionId: 'initial-approval-race-session',
        payload: {
          'approval': {
            'id': 'approval-race',
            'sessionId': 'initial-approval-race-session',
            'status': 'approved',
            'summary': '已处理',
            'reason': '旧快照',
            'createdAt': '2026-08-12T08:00:00.000Z',
            'resolvedAt': '2026-08-12T08:00:01.000Z',
          },
        },
      ),
    );
    await tester.pump();
    api.releaseInitialApprovals();
    await _pumpUntil(tester, () => api.initialEventRequestCount == 1);
    await tester.pump();

    expect(find.text('1 个授权待处理'), findsNothing);
    expect(find.text('不应复活的授权'), findsNothing);
    await _disposeSession(tester, api);
  });

  testWidgets('单次追赶在途时前台再次恢复不会启动并发请求', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session('foreground-generation-session', status: 'running'),
      blockFirstLiveEvents: true,
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    expect(api.liveEventRequestCount, 1);

    _pauseApp(tester);
    _resumeApp(tester);
    await tester.pump(const Duration(milliseconds: 100));
    expect(api.liveEventRequestCount, 1);

    api.releaseFirstLiveEvents(
      _eventPage(api.session.id, text: '后台旧结果', second: 1),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    await _pumpUntil(tester, () => api.liveEventRequestCount == 2);

    expect(find.text('前台最新结果'), findsOneWidget);
    expect(find.text('后台旧结果'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('完成态会话恢复前台直接校准最近页并保留已读消息', (tester) async {
    final session = _session(
      'completed-resume-catch-up-session',
      status: 'completed',
    );
    final cachedPage = _eventPage(session.id, text: '缓存中的旧消息', second: 1);
    final api = _ForegroundSyncGatewayApi(
      session: session,
      blockFirstLiveEvents: true,
      liveEventPages: [_eventPage(session.id, text: '恢复后的最新消息', second: 9)],
    );

    await _pumpSession(
      tester,
      api,
      gatewaySocket: _IdleGatewaySocket(),
      seed: _ConversationSeed(cachedPage.events),
    );
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    expect(find.text('缓存中的旧消息'), findsOneWidget);
    expect(api.liveAfterValues.single, isNull);
    api.releaseFirstLiveEvents(
      const SessionEventPage(
        events: [],
        hasMore: false,
        nextBefore: null,
        nextAfter: '2026-08-12T08:10:05.000Z',
      ),
    );
    await tester.pump();

    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 2);

    expect(api.liveAfterValues.last, '2026-08-12T08:10:04.999Z');
    expect(find.text('恢复后的最新消息'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('真实握手通知不入历史，重连仍补齐缺失的最终回答', (tester) async {
    final session = _session('ready-cursor-pollution-session');
    final oldPage = _eventPage(session.id, text: '已有旧消息', second: 1);
    final cache = _ConversationSeed(oldPage.events);
    final store = SessionConversationStore();
    final socket = _ControlledGatewaySocket();
    final api = _ForegroundSyncGatewayApi(
      session: session,
      blockFirstLiveEvents: true,
      liveEventPages: [_eventPage(session.id, text: '缺失的最终回答', second: 9)],
    );
    await _pumpSession(
      tester,
      api,
      conversationStore: store,
      gatewaySocket: socket,
      seed: cache,
    );
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    socket.emit(
      const GatewayEvent(
        type: 'gateway-ready',
        timestamp: '2026-08-12T08:10:30.000Z',
        payload: {
          'supportedMessages': ['ping'],
        },
      ),
    );
    socket.emit(
      const GatewayEvent(type: 'pong', timestamp: '2026-08-12T08:10:31.000Z'),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 600));
    expect(store.state.latestEventCursor, oldPage.events.single.timestamp);
    expect(
      store.state.projectionEvents.any(
        (e) => e.type == 'gateway-ready' || e.type == 'pong',
      ),
      isFalse,
    );
    api.releaseFirstLiveEvents(
      const SessionEventPage(
        events: [],
        hasMore: false,
        nextBefore: null,
        nextAfter: '2026-08-12T08:10:01.000Z',
      ),
    );
    await tester.pump();
    socket.emitConnection(true);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 2);
    expect(api.liveAfterValues.last, '2026-08-12T08:10:00.999Z');
    expect(_conversationRowsContainText(tester, '缺失的最终回答'), isTrue);
    await _disposeSession(tester, api);
  });

  testWidgets('内存快照含连接通知时仍校准最近页且保留旧正文', (tester) async {
    final session = _session('legacy-ready-cache-session');
    final oldPage = _eventPage(session.id, text: '旧缓存正文仍在', second: 1);
    final api = _ForegroundSyncGatewayApi(
      session: session,
      liveEventPages: [_eventPage(session.id, text: '离线期间最终回答', second: 9)],
    );
    await _pumpSession(
      tester,
      api,
      seed: _ConversationSeed([
        ...oldPage.events,
        const GatewayEvent(
          type: 'gateway-ready',
          timestamp: '2026-08-12T08:10:30.000Z',
        ),
      ]),
    );
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    expect(api.liveAfterValues.first, isNull);
    expect(_conversationRowsContainText(tester, '旧缓存正文仍在'), isTrue);
    expect(_conversationRowsContainText(tester, '离线期间最终回答'), isTrue);
    await _disposeSession(tester, api);
  });

  testWidgets('缓存恢复首批阻塞时静默补齐且保留旧正文', (tester) async {
    final session = _session('cache-catch-up-feedback-session');
    final old = _eventPage(session.id, text: '缓存正文继续阅读', second: 1);
    final api = _ForegroundSyncGatewayApi(
      session: session,
      blockFirstLiveEvents: true,
    );
    await _pumpSession(tester, api, seed: _ConversationSeed(old.events));
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    expect(_conversationRowsContainText(tester, '缓存正文继续阅读'), isTrue);
    expect(find.text('正在加载消息…'), findsNothing);
    expect(
      find.byKey(const ValueKey('older-events-loading-spinner')),
      findsNothing,
    );
    api.releaseFirstLiveEvents(
      _eventPage(session.id, text: '补齐的新正文', second: 9),
    );
    await _pumpUntil(
      tester,
      () => _conversationRowsContainText(tester, '补齐的新正文'),
    );
    // 最近页校准直接提交正文，不占用顶部的手动历史加载反馈。
    expect(_conversationRowsContainText(tester, '缓存正文继续阅读'), isTrue);
    expect(find.text('正在加载消息…'), findsNothing);
    await _disposeSession(tester, api);
  });

  testWidgets('前台恢复首批阻塞时静默补齐且不等待缺口写回', (tester) async {
    final session = _session('resume-catch-up-feedback-session');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: _eventPage(session.id, text: '恢复前的正文', second: 1),
      blockFirstLiveEvents: true,
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    expect(_conversationRowsContainText(tester, '恢复前的正文'), isTrue);
    expect(find.text('正在加载消息…'), findsNothing);
    expect(
      find.byKey(const ValueKey('older-events-loading-spinner')),
      findsNothing,
    );
    await _disposeSession(tester, api);
  });

  testWidgets('补齐失败保持静默，前台恢复走同一调度器且不清空正文', (tester) async {
    final session = _session('retry-catch-up-feedback-session');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      liveEventErrorRequestNumbers: const {1},
      liveEventPages: [_eventPage(session.id, text: '重试后补齐的正文', second: 9)],
    );
    await _pumpSession(
      tester,
      api,
      seed: _ConversationSeed(
        _eventPage(session.id, text: '失败仍保留的正文', second: 1).events,
      ),
    );
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    await tester.pump(const Duration(milliseconds: 700));
    expect(_conversationRowsContainText(tester, '失败仍保留的正文'), isTrue);
    expect(find.text('加载失败，轻触重试'), findsNothing);
    expect(
      find.byKey(const ValueKey('session-message-sync-retry')),
      findsNothing,
    );
    expect(api.liveEventRequestCount, 1);

    _pauseApp(tester);
    _resumeApp(tester);
    await tester.pump();
    await _pumpUntil(tester, () => api.liveEventRequestCount == 2);
    expect(_conversationRowsContainText(tester, '失败仍保留的正文'), isTrue);
    expect(_conversationRowsContainText(tester, '重试后补齐的正文'), isTrue);
    await tester.pump(const Duration(milliseconds: 700));
    await tester.pump(const Duration(milliseconds: 160));
    expect(find.text('加载失败，轻触重试'), findsNothing);
    expect(find.text('正在加载消息…'), findsNothing);
    await _disposeSession(tester, api);
  });

  testWidgets('授权请求阻塞时最新事件仍可先显示', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session('foreground-independent-session', status: 'running'),
      blockLiveApprovals: true,
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    await tester.pump(const Duration(milliseconds: 5100));
    await _pumpUntil(tester, () => api.liveApprovalRequestCount == 1);

    expect(api.liveApprovalRequestCount, 1);
    expect(find.text('前台最新结果'), findsOneWidget);
    expect(api.liveApprovalsReleased, isFalse);
    await _disposeSession(tester, api);
  });

  testWidgets('进入后台停止轮询且恢复后立即执行一次追赶', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session('foreground-poll-session', status: 'running'),
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    final requestsBeforePause = api.liveEventRequestCount;
    _pauseApp(tester);
    await tester.pump(const Duration(seconds: 4));
    expect(api.liveEventRequestCount, requestsBeforePause);

    _resumeApp(tester);
    await _pumpUntil(
      tester,
      () => api.liveEventRequestCount == requestsBeforePause + 1,
    );

    await tester.pump(const Duration(milliseconds: 4900));
    expect(api.liveEventRequestCount, requestsBeforePause + 1);

    await tester.pump(const Duration(milliseconds: 200));
    await _pumpUntil(
      tester,
      () => api.liveEventRequestCount == requestsBeforePause + 2,
    );
    await _disposeSession(tester, api);
  });

  testWidgets('WebSocket 持续离线时立即追赶后按五十十五秒逐步降频', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session('foreground-backoff-session', status: 'running'),
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    await tester.pump(const Duration(seconds: 5));
    await _pumpUntil(tester, () => api.liveEventRequestCount == 2);

    await tester.pump(const Duration(seconds: 9));
    expect(api.liveEventRequestCount, 2);
    await tester.pump(const Duration(milliseconds: 1500));
    await _pumpUntil(tester, () => api.liveEventRequestCount == 3);

    await tester.pump(const Duration(seconds: 14));
    expect(api.liveEventRequestCount, 3);
    await tester.pump(const Duration(milliseconds: 1500));
    await _pumpUntil(tester, () => api.liveEventRequestCount == 4);
    await _disposeSession(tester, api);
  });

  testWidgets('WebSocket 在宽限期内恢复后停止周期 HTTP 兜底', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session('foreground-socket-first-session', status: 'running'),
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    await tester.pump(const Duration(seconds: 2));
    expect(api.liveEventRequestCount, 1);

    socket.emitConnection(true);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 2);
    await tester.pump(const Duration(seconds: 20));
    expect(api.liveEventRequestCount, 2);
    await _disposeSession(tester, api);
  });

  testWidgets('WebSocket 自动静默对账不显示顶部 Loading', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session('foreground-silent-sync-session', status: 'running'),
      blockFirstLiveEvents: true,
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    socket.emitConnection(true);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    expect(find.byType(LinearProgressIndicator), findsNothing);
    expect(find.text('正在加载消息…'), findsNothing);
    expect(
      find.byKey(const ValueKey('older-events-loading-spinner')),
      findsNothing,
    );
    api.releaseFirstLiveEvents(
      _eventPage(api.session.id, text: '静默补齐结果', second: 2),
    );
    await _disposeSession(tester, api);
  });

  testWidgets('静默对账确认离线积压后仍保持静默', (tester) async {
    final session = _session('socket-backlog-feedback-session');
    final latest = _eventPage(
      session.id,
      text: '积压中的最新回答',
      second: 50,
      hasMore: true,
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: SessionEventPage(
        events: [
          for (var second = 1; second <= 7; second++)
            ..._eventPage(
              session.id,
              text: second == 1 ? '积压前正文' : '已显示的旧回答 $second',
              second: second,
            ).events,
        ],
        hasMore: false,
        nextBefore: '2026-08-12T08:10:01.000Z',
      ),
      liveEventPages: [latest],
      blockRecentSecondPage: true,
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);
    expect(api.olderEventRequestCount, 0);
    expect(find.text('正在加载消息…'), findsNothing);

    socket.emitConnection(true);
    await _pumpUntil(tester, () => api.recentSecondRequestCount == 1);
    expect(find.text('正在加载消息…'), findsNothing);
    expect(
      find.byKey(const ValueKey('older-events-loading-spinner')),
      findsNothing,
    );
    expect(_conversationRowsContainText(tester, '积压前正文'), isTrue);
    api.releaseRecentSecondPage();
    await tester.pump();
    await tester.pump();
    expect(api.liveEventRequestCount, 1);
    expect(_conversationRowsContainText(tester, '积压中的最新回答'), isTrue);
    await _disposeSession(tester, api);
  });

  testWidgets('前台恢复会重新拉取 Timeline 并显示断联期间结果', (tester) async {
    final session = _session('foreground-timeline-session', status: 'running');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      timelineResponses: [
        _timelinePage(session.id, 1, text: '恢复前结果'),
        _timelinePage(session.id, 2, text: '断联期间结果'),
      ],
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    expect(api.timelineRequestCount, 1);
    expect(find.text('恢复前结果'), findsOneWidget);

    _pauseApp(tester);
    _resumeApp(tester);
    await tester.pump(const Duration(milliseconds: 5100));
    await _pumpUntil(tester, () => api.timelineRequestCount >= 2);

    expect(find.text('断联期间结果'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('WebSocket 重连后会主动对账 Timeline', (tester) async {
    final session = _session('socket-timeline-session');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      timelineResponses: [
        _timelinePage(session.id, 1, text: '连接前结果'),
        _timelinePage(session.id, 2, text: '重连补齐结果'),
      ],
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    socket.emitConnection(true);
    await _pumpUntil(tester, () => api.timelineRequestCount >= 2);

    expect(find.text('重连补齐结果'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('WebSocket 重连会补取会话快照并收敛断线期间终态', (tester) async {
    final running = _session(
      'socket-terminal-session',
      status: 'running',
      activeTurnId: 'turn-terminal',
    );
    final api = _ForegroundSyncGatewayApi(session: running);
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    expect(find.text('执行中'), findsOneWidget);
    expect(api.sessionRequestCount, 1);

    api.session = _session(
      running.id,
      status: 'completed',
      updatedAt: '2026-08-12T08:10:04.000Z',
      lastTurnFinishedAt: '2026-08-12T08:10:04.000Z',
    );
    socket.emitConnection(true);
    await _pumpUntil(tester, () => api.sessionRequestCount >= 2);

    expect(find.text('执行中'), findsNothing);
    expect(find.text('回看中'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('消息补齐阻塞时会话快照仍先收敛终态', (tester) async {
    final running = _session(
      'http-session-priority-session',
      status: 'running',
      activeTurnId: 'turn-priority',
    );
    final api = _ForegroundSyncGatewayApi(
      session: running,
      initialEventPage: _eventPage(running.id, text: '终态前正文', second: 1),
      blockFirstLiveEvents: true,
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);
    expect(find.text('执行中'), findsOneWidget);

    api.session = _session(
      running.id,
      status: 'completed',
      updatedAt: '2026-08-12T08:10:04.000Z',
      lastTurnFinishedAt: '2026-08-12T08:10:04.000Z',
    );
    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    expect(find.text('执行中'), findsNothing);
    expect(find.text('回看中'), findsOneWidget);
    expect(api.liveEventsReleased, isFalse);
    await _disposeSession(tester, api);
  });

  testWidgets('HTTP session-finished 快照可在会话接口仍为旧状态时收敛终态', (tester) async {
    final running = _session(
      'http-terminal-event-session',
      status: 'running',
      activeTurnId: 'turn-http-terminal',
    );
    final api = _ForegroundSyncGatewayApi(
      session: running,
      initialEventPage: _eventPage(running.id, text: '终态事件前正文', second: 1),
      liveEventPages: [_terminalFinishedPage(running)],
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);
    expect(find.text('执行中'), findsOneWidget);

    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    expect(find.text('执行中'), findsNothing);
    expect(find.text('回看中'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('Provider 瞬时不可用后 WebSocket 恢复会强制复核', (tester) async {
    final session = _session(
      'provider-recovery-session',
      providerConfigId: 'provider-main',
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      providerFailureRequestNumbers: const {1},
      providers: const [
        AgentProviderConfigModel(
          id: 'provider-main',
          type: AgentProviderType.codex,
          sessionProvider: 'codex',
          displayName: 'Codex',
          enabled: true,
          requiresApiKey: true,
          hasApiKey: true,
          models: [],
          modelsSource: 'manual',
          order: 0,
        ),
      ],
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(
      tester,
      api,
      gatewaySocket: socket,
      agentProviderRepository: AgentProviderRepository(api: api),
    );
    await _pumpUntil(tester, () => api.providerRequestCount == 1);
    await _pumpUntil(tester, () => find.text('局域网连接失败').evaluate().isNotEmpty);

    socket.emitConnection(true);
    await _pumpUntil(tester, () => api.providerRequestCount == 2);

    expect(find.text('配置不可用'), findsNothing);
    await _disposeSession(tester, api);
  });

  testWidgets('详情页会把 WebSocket 会话状态变化回传给列表', (tester) async {
    final session = _session('detail-session-callback', status: 'running');
    final api = _ForegroundSyncGatewayApi(session: session);
    final socket = _ControlledGatewaySocket();
    final changedSessions = <RemoteSessionModel>[];
    await _pumpSession(
      tester,
      api,
      gatewaySocket: socket,
      onSessionChanged: changedSessions.add,
    );
    await _waitForInitialLoad(tester, api);

    socket.emit(_terminalStatusEvent(session));
    await _pumpUntil(
      tester,
      () => changedSessions.any((item) => item.status == 'completed'),
    );

    expect(changedSessions.last.id, session.id);
    expect(changedSessions.last.status, 'completed');
    await _disposeSession(tester, api);
  });

  testWidgets('WebSocket 终态先到时旧初始快照不能覆盖完成态', (tester) async {
    final running = _session(
      'stale-initial-session',
      status: 'running',
      activeTurnId: 'turn-stale',
    );
    final api = _ForegroundSyncGatewayApi(
      session: running,
      blockSessionRequestNumber: 1,
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _pumpUntil(tester, () => api.sessionRequestCount == 1);

    socket.emit(_terminalStatusEvent(running));
    await tester.pump();
    api.releaseBlockedSession(running);
    await _pumpUntil(tester, () => find.text('回看中').evaluate().isNotEmpty);

    expect(find.text('执行中'), findsNothing);
    expect(find.text('回看中'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('中断发现服务端已结束时自动对账并清除误导错误', (tester) async {
    final running = _session(
      'interrupt-terminal-session',
      status: 'running',
      activeTurnId: 'turn-interrupt',
    );
    final api = _ForegroundSyncGatewayApi(
      session: running,
      interruptError: Exception('当前会话没有正在执行或等待处理的任务，无法中断'),
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    api.session = _session(
      running.id,
      status: 'completed',
      updatedAt: '2026-08-12T08:10:04.000Z',
      lastTurnFinishedAt: '2026-08-12T08:10:04.000Z',
    );
    final stopButton = find.ancestor(
      of: find.byIcon(Icons.stop_rounded),
      matching: find.byType(FilledButton),
    );
    await tester.tap(stopButton);
    await _pumpUntil(tester, () => api.sessionRequestCount >= 2);

    expect(find.text('执行中'), findsNothing);
    expect(find.text('回看中'), findsOneWidget);
    expect(find.textContaining('无法中断'), findsNothing);
    await _disposeSession(tester, api);
  });

  testWidgets('Antigravity 待审批时可以保留草稿并中断当前轮', (tester) async {
    final session = _session(
      'antigravity-waiting-stop',
      provider: 'antigravity',
      status: 'waiting-approval',
      activeTurnId: 'turn-approval',
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialApproval: const ApprovalRequestModel(
        id: 'antigravity-approval',
        sessionId: 'antigravity-waiting-stop',
        status: 'pending',
        summary: '测试工具',
        reason: '等待授权',
        createdAt: '2026-08-12T08:10:00.000Z',
      ),
    );
    await _pumpSession(tester, api);
    try {
      await _waitForInitialLoad(tester, api);
      final scaffold = tester.widget<SessionDetailScaffold>(
        find.byType(SessionDetailScaffold),
      );
      expect(scaffold.pendingApprovalCount, 1);
      scaffold.inputController.text = '保留的草稿';
      await tester.pump();
      api.session = _session(
        session.id,
        provider: 'antigravity',
        status: 'cancelled',
        updatedAt: '2026-08-12T08:10:04.000Z',
      );

      final stopButton = find.byTooltip('中断当前轮');
      expect(stopButton, findsOneWidget);
      await tester.tap(stopButton);
      await _pumpUntil(tester, () => api.interruptSessionCount == 1);
      expect(scaffold.inputController.text, '保留的草稿');
      expect(api.continueSessionCount, 0);
      expect(api.steerSessionCount, 0);
    } finally {
      await _disposeSession(tester, api);
    }
  });

  testWidgets('Timeline sequence 缺口会拉取最新窗口对账', (tester) async {
    final session = _session('timeline-gap-session');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      timelineResponses: [
        _timelinePage(session.id, 1, text: '第一条结果'),
        AgentTimelinePage(
          items: [
            _timelineItem(session.id, 1, text: '第一条结果'),
            _timelineItem(session.id, 2, text: '补齐的第二条结果'),
            _timelineItem(session.id, 3, text: '第三条结果'),
          ],
          snapshotSequence: 3,
          latestSequence: 3,
        ),
      ],
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    socket.emit(_timelineEvent(session.id, 3, text: '第三条结果'));
    await _pumpUntil(tester, () => api.timelineRequestCount >= 2);

    expect(find.text('补齐的第二条结果'), findsOneWidget);
    expect(find.text('第三条结果'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('Timeline 实时更新同步刷新对应轮次文件清单', (tester) async {
    final session = _session('timeline-turn-files-session');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      timelineResponses: [
        AgentTimelinePage(
          items: [
            _timelineItem(session.id, 1, text: '首个回答', turnId: 'turn-files'),
          ],
          snapshotSequence: 1,
          latestSequence: 1,
          turnFileCounts: const {'turn-files': 1},
          turnFileChanges: {
            'turn-files': _turnFiles(['lib/first.dart']),
          },
        ),
      ],
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    expect(find.text('本轮改动 · 1'), findsOneWidget);
    expect(find.text('first.dart'), findsOneWidget);

    socket.emit(
      GatewayEvent(
        type: 'session-timeline',
        sessionId: session.id,
        timestamp: '2026-08-12T08:11:02.000Z',
        payload: {
          'sessionId': session.id,
          'sequence': 2,
          'items': [
            {
              'itemId': 'timeline-2',
              'sessionId': session.id,
              'kind': 'assistant-message',
              'createdAt': '2026-08-12T08:11:02.000Z',
              'turnId': 'turn-files',
              'text': '更新后的回答',
              'status': 'completed',
              'firstSequence': 2,
              'lastSequence': 2,
            },
          ],
          'turnFileCounts': {'turn-files': 2},
          'turnFileChanges': {
            'turn-files': {
              'files': [
                {
                  'path': 'lib/first.dart',
                  'status': 'modified',
                  'insertions': 2,
                  'deletions': 1,
                },
                {
                  'path': 'lib/second.dart',
                  'status': 'added',
                  'insertions': 5,
                  'deletions': 0,
                },
              ],
              'totalCount': 2,
            },
          },
        },
      ),
    );
    await _pumpUntil(tester, () => find.text('本轮改动 · 2').evaluate().isNotEmpty);

    expect(find.text('first.dart'), findsOneWidget);
    expect(find.text('second.dart'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('turn-file-row-0')));
    await settleCodeReader(tester);
    expect(find.byType(SessionFileDiffScreen), findsOneWidget);
    expect(api.lastFileDiffPath, 'lib/first.dart');
    await _disposeSession(tester, api);
  });

  testWidgets('Events 首屏文件摘要直接进入对应轮次文件清单', (tester) async {
    final session = _session('event-turn-files-session');
    final eventPage = _eventPage(session.id, text: '带文件摘要的回答', second: 1);
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: SessionEventPage(
        events: eventPage.events,
        hasMore: false,
        nextBefore: eventPage.nextBefore,
        nextAfter: eventPage.nextAfter,
        turnFileCounts: const {'turn-1': 2},
        turnFileChanges: {
          'turn-1': _turnFiles(['lib/first.dart', 'lib/second.dart']),
        },
      ),
    );

    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    expect(find.text('带文件摘要的回答'), findsOneWidget);
    expect(find.text('本轮改动 · 2'), findsOneWidget);
    expect(find.text('first.dart'), findsOneWidget);
    expect(find.text('second.dart'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  for (final liveTail in [false, true]) {
    testWidgets('收尾 Diff ${liveTail ? '实时抵达' : '首屏恢复'}后文件清单仍在最终回答之后', (
      tester,
    ) async {
      final session = _session('tail-diff-files-$liveTail');
      final answerPage = _eventPage(session.id, text: '收尾文件回答', second: 1);
      final tail = [
        GatewayEvent(
          type: 'session-output',
          sessionId: session.id,
          timestamp: '2026-08-12T08:10:01.500Z',
          payload: {
            'sessionId': session.id,
            'eventType': 'turn/diff/updated',
            'jsonPayload': {
              'turnId': 'turn-1',
              'diff':
                  'diff --git a/lib/first.dart b/lib/first.dart\n'
                  '--- a/lib/first.dart\n+++ b/lib/first.dart\n'
                  '@@ -1 +1 @@\n-old\n+next',
            },
          },
        ),
        GatewayEvent(
          type: 'session-finished',
          sessionId: session.id,
          timestamp: '2026-08-12T08:10:01.501Z',
          payload: {'sessionId': session.id, 'status': 'completed'},
        ),
      ];
      final api = _ForegroundSyncGatewayApi(
        session: session,
        initialEventPage: SessionEventPage(
          events: [...answerPage.events, if (!liveTail) ...tail],
          hasMore: false,
          nextBefore: null,
          nextAfter: liveTail ? answerPage.nextAfter : tail.last.timestamp,
          turnFileCounts: const {'turn-1': 4},
          turnFileChanges: {
            'turn-1': _turnFiles([
              'lib/first.dart',
              'lib/second.dart',
              'lib/third.dart',
              'lib/fourth.dart',
            ]),
          },
        ),
      );
      final socket = _ControlledGatewaySocket();
      final store = SessionConversationStore();
      await _pumpSession(
        tester,
        api,
        gatewaySocket: socket,
        conversationStore: store,
      );
      await _waitForInitialLoad(tester, api);
      if (liveTail) {
        expect(find.text('本轮改动 · 4'), findsOneWidget);
        for (final event in tail) {
          socket.emit(event);
        }
        await _pumpUntil(
          tester,
          () => store.state.messages.any(
            (message) => message.eventType == 'turn/diff/updated',
          ),
        );
        await tester.pump(const Duration(milliseconds: 100));
      }

      expect(find.text('收尾文件回答'), findsOneWidget);
      expect(find.text('本轮改动 · 4'), findsOneWidget);
      for (final name in [
        'first.dart',
        'second.dart',
        'third.dart',
        'fourth.dart',
      ]) {
        expect(find.text(name), findsOneWidget);
      }
      expect(
        tester.getTopLeft(find.text('本轮改动 · 4')).dy,
        greaterThan(tester.getBottomLeft(find.text('收尾文件回答')).dy),
      );
      await tester.tap(find.byKey(const ValueKey('turn-file-row-0')));
      await settleCodeReader(tester);
      expect(find.byType(SessionFileDiffScreen), findsOneWidget);
      expect(api.lastFileDiffPath, 'lib/first.dart');
      await _disposeSession(tester, api);
    });
  }

  testWidgets('没有旧事件时最近两页之后仍可按 Timeline cursor 主动加载第三页', (tester) async {
    final session = _session('timeline-pagination-session');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      timelineResponses: [
        AgentTimelinePage(
          items: [_timelineItem(session.id, 3, text: '较新结果')],
          hasMore: true,
          nextCursor: 'timeline-before-3',
          snapshotSequence: 3,
          latestSequence: 3,
        ),
      ],
      timelineCursorResponses: {
        'timeline-before-3': AgentTimelinePage(
          items: [_timelineItem(session.id, 2, text: '中间结果')],
          hasMore: true,
          nextCursor: 'timeline-before-2',
          snapshotSequence: 3,
          latestSequence: 3,
        ),
        'timeline-before-2': AgentTimelinePage(
          items: [_timelineItem(session.id, 1, text: '更早结果')],
          snapshotSequence: 2,
          latestSequence: 2,
        ),
      },
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);
    expect(api.timelineCursors, [null, 'timeline-before-3']);
    expect(find.text('中间结果'), findsOneWidget);

    expect(
      find.byKey(const ValueKey('older-events-idle-icon')),
      findsOneWidget,
    );
    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    await _pullConversationToRefresh(tester, conversationList);
    await _pumpUntil(
      tester,
      () => api.timelineCursors.contains('timeline-before-2'),
    );

    expect(find.text('更早结果'), findsOneWidget);
    expect(find.text('较新结果'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('浏览旧历史时 Timeline 实时追加但不裁剪旧窗口', (tester) async {
    final session = _session('timeline-history-freeze-session');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      timelineResponses: [
        AgentTimelinePage(
          items: [_timelineItem(session.id, 3, text: '当前窗口结果')],
          hasMore: true,
          nextCursor: 'timeline-before-3',
          snapshotSequence: 3,
          latestSequence: 3,
        ),
      ],
      timelineCursorResponses: {
        'timeline-before-3': AgentTimelinePage(
          items: [_timelineItem(session.id, 2, text: '最近第二页结果')],
          hasMore: true,
          nextCursor: 'timeline-before-2',
          snapshotSequence: 3,
          latestSequence: 3,
        ),
        'timeline-before-2': AgentTimelinePage(
          items: [_timelineItem(session.id, 1, text: '正在阅读的旧结果')],
          snapshotSequence: 2,
          latestSequence: 2,
        ),
      },
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    await _pullConversationToRefresh(tester, conversationList);
    await _pumpUntil(
      tester,
      () => api.timelineCursors.contains('timeline-before-2'),
    );
    expect(find.text('正在阅读的旧结果'), findsOneWidget);

    socket.emit(_timelineEvent(session.id, 4, text: '实时新增结果'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));

    expect(find.text('正在阅读的旧结果'), findsOneWidget);
    expect(find.text('当前窗口结果'), findsOneWidget);
    expect(find.text('实时新增结果'), findsOneWidget);
    expect(find.text('回到最新'), findsOneWidget);

    final returnToLatestButton = find.ancestor(
      of: find.text('回到最新'),
      matching: find.byType(FilledButton),
    );
    await tester.tap(returnToLatestButton);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));

    expect(find.text('实时新增结果'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('历史读取失败不显示错误，普通历史入口仍可恢复且不清空正文', (tester) async {
    final session = _session('silent-older-error-session');
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: _eventPage(
        session.id,
        text: '保留的已有正文',
        second: 9,
        hasMore: true,
      ),
      olderEventPage: _olderAnswerPage(session.id, text: '后来加载的历史回答'),
      olderEventErrorRequestNumbers: const {1, 2, 3, 4, 5},
    );
    final store = SessionConversationStore();
    await _pumpSession(tester, api, conversationStore: store);
    await _waitForInitialLoad(tester, api);
    final cursorBeforeFailure = store.state.nextEventsBefore;
    await tester.tap(find.byKey(const ValueKey('older-events-action')));
    await _pumpUntil(tester, () => api.olderEventRequestCount == 5);
    await tester.pump(const Duration(milliseconds: 700));
    await tester.pump(const Duration(milliseconds: 160));
    expect(store.state.loadingOlder, isFalse);
    expect(store.state.olderError, isNotNull);
    expect(store.state.canLoadOlder, isTrue);
    expect(store.state.nextEventsBefore, cursorBeforeFailure);
    expect(_conversationRowsContainText(tester, '保留的已有正文'), isTrue);
    expect(find.text('加载失败，轻触重试'), findsNothing);
    expect(
      find.byKey(const ValueKey('older-events-error-state')),
      findsNothing,
    );
    expect(
      find.byKey(const ValueKey('older-events-loading-spinner')),
      findsNothing,
    );
    expect(
      find.byKey(const ValueKey('older-events-idle-state')),
      findsOneWidget,
    );

    await tester.tap(find.byKey(const ValueKey('older-events-action')));
    await _pumpUntil(tester, () => api.olderEventRequestCount == 6);
    await tester.pump(const Duration(milliseconds: 700));
    await tester.pump(const Duration(milliseconds: 160));
    expect(store.state.olderError, isNull);
    expect(_conversationRowsContainText(tester, '保留的已有正文'), isTrue);
    expect(_conversationRowsContainText(tester, '后来加载的历史回答'), isTrue);
    await _disposeSession(tester, api);
  });

  testWidgets('点击加载历史并与下拉共享单飞且保持最终阅读位置', (tester) async {
    final session = _session('pull-older-single-flight-session');
    final initialEvents = _longRunningTurnEvents(session.id);
    final initialPage = SessionEventPage(
      events: initialEvents,
      hasMore: true,
      nextBefore: initialEvents.first.timestamp,
      nextAfter: initialEvents.last.timestamp,
    );
    final olderPage = _variableHeightOlderAnswerPage(session.id);
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: initialPage,
      olderEventPage: olderPage,
      blockFirstOlderEvents: true,
      timelineResponses: [
        AgentTimelinePage(
          items: [_timelineItem(session.id, 3, text: '当前 Timeline 结果')],
          hasMore: true,
          nextCursor: 'timeline-before-3',
          snapshotSequence: 3,
          latestSequence: 3,
        ),
      ],
      timelineCursorResponses: {
        'timeline-before-3': AgentTimelinePage(
          items: [_timelineItem(session.id, 2, text: '最近 Timeline 结果')],
          hasMore: true,
          nextCursor: 'timeline-before-2',
          snapshotSequence: 3,
          latestSequence: 3,
        ),
        'timeline-before-2': AgentTimelinePage(
          items: [_timelineItem(session.id, 1, text: '更早 Timeline 结果')],
          snapshotSequence: 2,
          latestSequence: 2,
        ),
      },
    );
    await _pumpSession(tester, api);
    tester.view.physicalSize = const Size(390, 500);
    await tester.pump();
    await _waitForInitialLoad(tester, api);

    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    await _pumpUntil(tester, () => conversationList.evaluate().isNotEmpty);
    final listView = tester.widget<CustomScrollView>(conversationList);
    await tester.pump(const Duration(milliseconds: 1100));
    _conversationPosition(tester).scrollToTop();
    await tester.pump(const Duration(milliseconds: 300));
    expect(
      listView.controller!.position.pixels,
      closeTo(listView.controller!.position.minScrollExtent, 1),
    );
    final olderHeaderAction = find.byKey(const ValueKey('older-events-action'));
    expect(olderHeaderAction, findsOneWidget);
    expect(
      tester.getRect(olderHeaderAction).top,
      greaterThanOrEqualTo(tester.getRect(find.byType(AppBar)).bottom),
      reason: '历史入口必须避开悬浮导航栏，确保点击能触发历史读取',
    );
    expect(find.text('轻触或下拉，回看更早消息'), findsOneWidget);
    expect(api.olderEventRequestCount, 0);
    final readingAnchor = find.text('正在处理任务。');
    expect(readingAnchor, findsOneWidget);
    final readingAnchorTopBefore = tester.getTopLeft(readingAnchor).dy;
    expect(listView.controller!.position.maxScrollExtent, greaterThan(0));

    await tester.tap(olderHeaderAction);
    await tester.tap(olderHeaderAction);
    await tester.pump();
    await _pumpUntil(tester, () => api.olderEventRequestCount == 1);
    expect(api.olderEventRequestCount, 1);
    expect(
      find.byKey(const ValueKey('older-events-loading-spinner')),
      findsOneWidget,
    );
    expect(find.text('正在加载更早消息…'), findsOneWidget);

    await _pullConversationToRefresh(tester, conversationList);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(api.liveEventRequestCount, 0);
    expect(api.olderEventRequestCount, 1);
    expect(
      find.text('更早 Timeline 结果'),
      findsNothing,
      reason: '同一加载批次的 Timeline 与事件历史应等待后一次性前插',
    );
    expect(find.byType(RefreshProgressIndicator), findsNothing);
    expect(find.byType(LinearProgressIndicator), findsNothing);

    api.releaseFirstOlderEvents();
    await tester.pump();
    await _pumpUntil(tester, () {
      if (readingAnchor.evaluate().isEmpty) {
        return false;
      }
      return (tester.getTopLeft(readingAnchor).dy - readingAnchorTopBefore)
              .abs() <=
          1;
    });
    expect(
      tester.getTopLeft(readingAnchor).dy,
      closeTo(readingAnchorTopBefore, 1),
      reason: '历史前插在 Loading 结束前应完成真实消息锚点校正',
    );
    await tester.pump(const Duration(milliseconds: 600));

    expect(
      _conversationRowsContainText(tester, '更早 Timeline 结果'),
      isTrue,
      reason: '扁平懒列表可以回收视口外 Widget，但更早 Timeline 消息必须保留在统一渲染投影中',
    );
    expect(find.text('正在处理任务。'), findsOneWidget);
    expect(
      tester.getTopLeft(readingAnchor).dy,
      closeTo(readingAnchorTopBefore, 1),
      reason: 'Loading 退出并完成后续布局后，原阅读消息仍应保持在同一屏幕位置',
    );

    // 历史已经插入当前阅读位置上方，但懒列表不会主动构建屏幕外内容；
    // 模拟用户自行回到顶部后再验证更早消息确实存在。
    _conversationPosition(tester).scrollToTop();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('更早结果'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('历史请求排队时立即显示 Loading，并且不与在途校准并发读取', (tester) async {
    final session = _session('queued-history-loading-session');
    final initialEvents = _historyWindowInitialEvents(session.id);
    final initialPage = SessionEventPage(
      events: initialEvents,
      hasMore: true,
      nextBefore: initialEvents.first.timestamp,
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: initialPage,
      olderEventPage: _olderAnswerPage(session.id, text: '排队后加载的更早回答'),
      blockFirstLiveEvents: true,
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);
    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    _conversationPosition(tester).scrollToTop();
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('older-events-action')));
    await tester.pump();
    expect(api.olderEventRequestCount, 0);
    expect(
      find.byKey(const ValueKey('older-events-loading-spinner')),
      findsOneWidget,
    );

    api.releaseFirstLiveEvents(initialPage);
    await _pumpUntil(tester, () => api.olderEventRequestCount == 1);
    await tester.pump(const Duration(milliseconds: 800));
    expect(_conversationRowsContainText(tester, '排队后加载的更早回答'), isTrue);
    expect(
      tester
          .widget<SessionConversationViewport>(
            find.byType(SessionConversationViewport),
          )
          .loadingOlderEvents,
      isFalse,
    );
    await _disposeSession(tester, api);
  });

  testWidgets('快速历史响应仍保持清晰的顶部加载状态', (tester) async {
    final session = _session('pull-older-minimum-loading-session');
    final initialEvents = _historyWindowInitialEvents(session.id);
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: SessionEventPage(
        events: initialEvents,
        hasMore: true,
        nextBefore: initialEvents.first.timestamp,
      ),
      olderEventPage: _olderAnswerPage(session.id, text: '快速返回的更早回答'),
      blockFirstOlderEvents: true,
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    _conversationPosition(tester).scrollToTop();
    await tester.pump();

    await _pullConversationToRefresh(tester, conversationList);
    await _pumpUntil(tester, () => api.olderEventRequestCount == 1);
    expect(
      find.byKey(const ValueKey('older-events-loading-spinner')),
      findsOneWidget,
    );
    api.releaseFirstOlderEvents();
    await tester.pump();
    expect(find.text('快速返回的更早回答'), findsOneWidget);

    await tester.pump(const Duration(milliseconds: 300));
    expect(
      find.byKey(const ValueKey('older-events-loading-spinner')),
      findsOneWidget,
    );

    await tester.pump(const Duration(milliseconds: 250));
    // 达到最短展示时长后开始淡出，正文没有等待这段提示动画。
    await tester.pump(const Duration(milliseconds: 160));
    await tester.pump();
    expect(
      find.byKey(const ValueKey('older-events-loading-spinner')),
      findsNothing,
    );
    await _disposeSession(tester, api);
  });

  testWidgets('真实下拉会自动跳过只有输出 delta 的历史页', (tester) async {
    final session = _session('pull-older-delta-chain-session');
    final initialEvents = _historyWindowInitialEvents(session.id);
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: SessionEventPage(
        events: initialEvents,
        hasMore: true,
        nextBefore: initialEvents.first.timestamp,
      ),
      olderEventPages: [
        _commandDeltaPage(session.id, pageIndex: 1, count: 12),
        _commandDeltaPage(session.id, pageIndex: 2, count: 12),
        _olderAnswerPage(session.id, text: '自动续页找到的更早回答'),
      ],
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    expect(find.text('当前最新回答'), findsOneWidget);
    expect(api.olderEventRequestCount, 0);
    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    await _pumpUntil(tester, () => conversationList.evaluate().isNotEmpty);
    _conversationPosition(tester).scrollToTop();
    await tester.pump();
    await _pullConversationToRefresh(tester, conversationList);
    await tester.pump();
    await _pumpUntil(tester, () => api.olderEventRequestCount == 3);

    expect(find.text('自动续页找到的更早回答'), findsOneWidget);
    expect(find.text('当前最新回答'), findsOneWidget);
    expect(api.olderBeforeValues.toSet().length, 3);
    await _disposeSession(tester, api);
  });

  testWidgets('连续扫描历史页只提交一次统一 Store', (tester) async {
    final session = _session('pull-older-single-commit-session');
    final initialEvents = _historyWindowInitialEvents(session.id);
    final store = _CountingConversationStore();
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: SessionEventPage(
        events: initialEvents,
        hasMore: true,
        nextBefore: initialEvents.first.timestamp,
      ),
      olderEventPages: [
        for (var pageIndex = 1; pageIndex <= 4; pageIndex += 1)
          _commandDeltaPage(session.id, pageIndex: pageIndex, count: 24),
        _olderAnswerPage(session.id, text: '第五页找到的更早回答'),
      ],
    );
    await _pumpSession(tester, api, conversationStore: store);
    await _waitForInitialLoad(tester, api);

    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    await _pumpUntil(tester, () => conversationList.evaluate().isNotEmpty);
    _conversationPosition(tester).scrollToTop();
    await tester.pump();
    await _pullConversationToRefresh(tester, conversationList);
    await _pumpUntil(tester, () => api.olderEventRequestCount == 5);
    await tester.pump(const Duration(milliseconds: 600));

    expect(store.prependOlderBatchCount, 1);
    expect(_conversationRowsContainText(tester, '第五页找到的更早回答'), isTrue);
    expect(_conversationRowsContainText(tester, '当前最新回答'), isTrue);
    await _disposeSession(tester, api);
  });

  testWidgets('向上加载超过事件窗口后仍保留最新消息', (tester) async {
    final session = _session('pull-older-preserve-latest-session');
    final initialEvents = _historyWindowInitialEvents(session.id);
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: SessionEventPage(
        events: initialEvents,
        hasMore: true,
        nextBefore: initialEvents.first.timestamp,
      ),
      olderEventPages: [
        for (var pageIndex = 1; pageIndex <= 5; pageIndex += 1)
          _commandDeltaPage(session.id, pageIndex: pageIndex, count: 400),
      ],
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    expect(api.olderEventRequestCount, 0);
    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    await _pumpUntil(tester, () => conversationList.evaluate().isNotEmpty);
    _conversationPosition(tester).scrollToTop();
    await tester.pump();
    await _pullConversationToRefresh(tester, conversationList);
    await _pumpUntil(tester, () => api.olderEventRequestCount == 5);
    await tester.pump(const Duration(milliseconds: 100));

    expect(find.text('当前最新回答'), findsOneWidget);
    expect(find.text('当前用户消息'), findsOneWidget);
    expect(api.olderEventRequestCount, 5);
    await _disposeSession(tester, api);
  });

  testWidgets('hasMore 没有有效下一游标时不显示可加载历史', (tester) async {
    final session = _session('older-invalid-cursor-session');
    final latestPage = _eventPage(session.id, text: '只有当前结果', second: 9);
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: SessionEventPage(
        events: latestPage.events,
        hasMore: true,
        nextBefore: null,
      ),
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    expect(find.text('只有当前结果'), findsOneWidget);
    expect(find.byKey(const ValueKey('older-events-idle-icon')), findsNothing);
    expect(api.olderEventRequestCount, 0);
    await _disposeSession(tester, api);
  });

  testWidgets('终态先到且最终事件缺失时自动补拉完整回答', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session(
        'terminal-reconcile-session',
        status: 'running',
        activeTurnId: 'turn-2',
      ),
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    socket.emit(_terminalStatusEvent(api.session));
    await tester.pump();
    expect(api.liveEventRequestCount, 0);

    await tester.pump(const Duration(seconds: 2));
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    expect(find.text('前台最新结果'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('完整最终事件及时到达时取消额外终态补拉', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session(
        'terminal-direct-session',
        status: 'running',
        activeTurnId: 'turn-3',
      ),
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    socket.emit(
      _eventPage(api.session.id, text: '实时完整结果', second: 3).events.single,
    );
    socket.emit(_terminalStatusEvent(api.session));
    await tester.pump();
    await tester.pump(const Duration(seconds: 2));

    expect(find.text('实时完整结果'), findsOneWidget);
    expect(api.liveEventRequestCount, 0);
    await _disposeSession(tester, api);
  });

  testWidgets('上一轮完整事件不能阻止当前轮终态补拉', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session(
        'terminal-turn-isolation-session',
        status: 'running',
        activeTurnId: 'turn-2',
      ),
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);

    socket.emit(
      _eventPage(api.session.id, text: '上一轮结果', second: 1).events.single,
    );
    socket.emit(_terminalStatusEvent(api.session));
    await tester.pump(const Duration(seconds: 2));
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);

    expect(find.text('前台最新结果'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('运行态完成后收起长处理过程不会把消息视口留在空白区域', (tester) async {
    final session = _session(
      'terminal-scroll-session',
      status: 'running',
      activeTurnId: 'turn-scroll',
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEvents: _longRunningTurnEvents(session.id),
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);
    await tester.pump(const Duration(seconds: 2));
    await _expandExecutionProcess(tester);

    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    final listView = tester.widget<CustomScrollView>(conversationList);
    final position = listView.controller!.position;
    final expandedExtent = position.maxScrollExtent - position.minScrollExtent;
    expect(expandedExtent, greaterThan(1200));
    expect(position.pixels, closeTo(position.maxScrollExtent, 1));

    socket.emit(_finalAnswerEvent(session.id));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 60));
    expect(position.maxScrollExtent - position.pixels, lessThanOrEqualTo(120));
    socket.emit(_terminalStatusEvent(session));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pump(const Duration(milliseconds: 400));

    final viewport = tester.widget<SessionConversationViewport>(
      find.byType(SessionConversationViewport),
    );
    viewport.onToggleStageProcess(
      viewport.conversationRows
          .whereType<SessionConversationProcessHeaderRow>()
          .singleWhere((row) => row.expanded),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    expect(
      position.outOfRange,
      isFalse,
      reason:
          'pixels=${position.pixels}, max=${position.maxScrollExtent}, '
          'activity=${position.activity.runtimeType}',
    );
    expect(position.pixels, closeTo(position.maxScrollExtent, 1));
    expect(
      position.maxScrollExtent - position.minScrollExtent,
      lessThan(expandedExtent),
    );
    expect(find.text('最终结果仍应可见'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('运行会话用户上滑后流式消息不再强制回到底部', (tester) async {
    final session = _session(
      'live-auto-follow-session',
      status: 'running',
      activeTurnId: 'turn-scroll',
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEvents: _longRunningTurnEvents(session.id),
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);
    await tester.pump(const Duration(seconds: 2));
    await _expandExecutionProcess(tester);

    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    final listView = tester.widget<CustomScrollView>(conversationList);
    final position = listView.controller!.position;
    expect(
      position.maxScrollExtent - position.minScrollExtent,
      greaterThan(1200),
    );
    expect(position.pixels, closeTo(position.maxScrollExtent, 1));

    await tester.drag(conversationList, const Offset(0, 60));
    await tester.pump(const Duration(milliseconds: 50));
    final distanceToBottomAfterDrag =
        position.maxScrollExtent - position.pixels;
    expect(distanceToBottomAfterDrag, greaterThan(0));
    expect(distanceToBottomAfterDrag, lessThan(120));
    final readingAnchor = _captureReadingAnchor(tester);
    expect(
      tester
          .widget<SessionConversationViewport>(
            find.byType(SessionConversationViewport),
          )
          .positionController
          .showScrollToLatest,
      isTrue,
    );

    socket.emit(_streamingTextDeltaEvent(session.id, 80));
    await tester.pump();
    socket.emit(_streamingTextDeltaEvent(session.id, 81));
    await tester.pump();
    socket.emit(_streamingTextDeltaEvent(session.id, 82));
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pump(const Duration(seconds: 2));

    expect(
      tester.getTopLeft(find.byKey(readingAnchor.key)).dy,
      closeTo(readingAnchor.top, 1),
    );
    expect(
      tester
          .widget<SessionConversationViewport>(
            find.byType(SessionConversationViewport),
          )
          .positionController
          .showScrollToLatest,
      isTrue,
    );
    expect(tester.takeException(), isNull);

    final scrollRangeBeforeResize =
        position.maxScrollExtent - position.minScrollExtent;
    tester.view.physicalSize = const Size(390, 760);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(
      position.maxScrollExtent - position.minScrollExtent,
      greaterThan(scrollRangeBeforeResize),
    );
    expect(
      tester.getTopLeft(find.byKey(readingAnchor.key)).dy,
      closeTo(readingAnchor.top, 1),
    );

    final returnToLatestButton = find.ancestor(
      of: find.text('回到最新'),
      matching: find.byType(FilledButton),
    );
    tester.widget<FilledButton>(returnToLatestButton).onPressed!.call();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 1100));
    expect(position.pixels, closeTo(position.maxScrollExtent, 1));

    socket.emit(_streamingTextDeltaEvent(session.id, 83));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(position.pixels, closeTo(position.maxScrollExtent, 1));
    await _disposeSession(tester, api);
  });

  testWidgets('最近快照中的旧同文记录不能确认本次插话，新权威事件才替换占位', (tester) async {
    final session = _session(
      'recent-repeat-steer-session',
      status: 'running',
      activeTurnId: 'turn-repeat',
    );
    final oldPage = SessionEventPage(
      events: [
        GatewayEvent(
          type: 'session-user-input',
          sessionId: session.id,
          timestamp: '2026-08-12T08:10:01.000Z',
          payload: const {'prompt': '继续'},
        ),
        ..._eventPage(session.id, text: '原来的回答', second: 2).events,
      ],
      hasMore: false,
      nextBefore: null,
    );
    final store = SessionConversationStore();
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEventPage: oldPage,
      liveEventPages: [oldPage],
      blockSteerSession: true,
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(
      tester,
      api,
      conversationStore: store,
      gatewaySocket: socket,
    );
    await _waitForInitialLoad(tester, api);
    await tester.enterText(
      find.byKey(const ValueKey('session-composer-text-field')),
      '继续',
    );
    await tester.pump();
    await tester.tap(find.byTooltip('插话'));
    await _pumpUntil(tester, () => api.steerSessionCount == 1);
    api.releaseSteerSession();
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    expect(
      store.state.messages.where(
        (message) => message.isUser && message.text == '继续',
      ),
      hasLength(2),
    );
    expect(
      store.state.messages.where(
        (message) => message.id.startsWith('pending-user-'),
      ),
      hasLength(1),
    );

    socket.emit(
      GatewayEvent(
        type: 'session-user-input',
        sessionId: session.id,
        timestamp: '2026-08-12T08:10:03.000Z',
        payload: const {'prompt': '继续'},
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(
      store.state.messages.where(
        (message) => message.isUser && message.text == '继续',
      ),
      hasLength(2),
    );
    expect(
      store.state.messages.where(
        (message) => message.id.startsWith('pending-user-'),
      ),
      isEmpty,
    );
    await _disposeSession(tester, api);
  });

  testWidgets('执行过程折叠时仍显示插话发送状态，确认后只保留用户消息', (tester) async {
    final session = _session(
      'follow-up-position-session',
      status: 'running',
      activeTurnId: 'turn-scroll',
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEvents: _longRunningTurnEvents(
        session.id,
        commentary: List.filled(80, '正在处理任务，以下是当前的分析进展。').join('\n\n'),
      ),
      blockSteerSession: true,
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(tester, api, gatewaySocket: socket);
    await _waitForInitialLoad(tester, api);
    await tester.pump(const Duration(seconds: 2));

    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    final position = tester
        .widget<CustomScrollView>(conversationList)
        .controller!
        .position;
    expect(
      position.maxScrollExtent - position.minScrollExtent,
      greaterThan(1200),
    );
    await tester.drag(conversationList, const Offset(0, 280));
    await tester.pump(const Duration(milliseconds: 350));
    expect(position.pixels, lessThan(position.maxScrollExtent));

    await tester.enterText(
      find.byKey(const ValueKey('session-composer-text-field')),
      '刚发送的新需求',
    );
    await tester.pump();
    await tester.tap(find.byTooltip('插话'));
    await _pumpUntil(tester, () => api.steerSessionCount == 1);
    await tester.pump(const Duration(milliseconds: 500));

    final pendingUserMessage = find.descendant(
      of: conversationList,
      matching: find.text('刚发送的新需求'),
    );
    expect(pendingUserMessage, findsOneWidget);
    final processRows = tester
        .widget<SessionConversationViewport>(find.byType(SessionConversationViewport))
        .conversationRows
        .whereType<SessionConversationProcessHeaderRow>();
    expect(processRows, isNotEmpty);
    expect(processRows.every((row) => !row.expanded), isTrue);
    final sendingStatus = find.textContaining('正在把这句补充要求发送给');
    expect(sendingStatus, findsOneWidget);
    expect(
      find.byKey(const ValueKey('session-conversation-list')),
      findsOneWidget,
    );
    expect(
      tester
          .widget<SessionConversationViewport>(
            find.byType(SessionConversationViewport),
          )
          .positionController
          .followingLatest,
      isTrue,
    );
    expect(position.outOfRange, isFalse);
    expect(
      position.pixels,
      inInclusiveRange(position.minScrollExtent, position.maxScrollExtent),
    );
    final messageRect = tester.getRect(pendingUserMessage);
    final viewportRect = tester.getRect(conversationList);
    expect(messageRect.bottom, greaterThan(viewportRect.top));
    expect(messageRect.top, lessThan(viewportRect.bottom));
    expect(tester.getRect(sendingStatus).overlaps(viewportRect), isTrue);

    api.releaseSteerSession();
    await _pumpUntil(
      tester,
      () => sendingStatus.evaluate().isEmpty,
    );
    expect(find.text('刚发送的新需求'), findsOneWidget);

    socket.emit(
      GatewayEvent(
        type: 'session-user-input',
        // Gateway 时间要晚于上方 81 秒的历史尾部，但仍与手机当前时间不同。
        timestamp: '2026-08-12T08:12:00.000Z',
        sessionId: session.id,
        payload: {'sessionId': session.id, 'prompt': '刚发送的新需求'},
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(find.text('刚发送的新需求'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await _disposeSession(tester, api);
  });

  testWidgets('初始化请求晚返回时不会覆盖用户上滑意图', (tester) async {
    final session = _session(
      'initial-auto-follow-race-session',
      status: 'running',
      activeTurnId: 'turn-scroll',
    );
    final initialEvents = _longRunningTurnEvents(session.id);
    final api = _ForegroundSyncGatewayApi(
      session: session,
      initialEvents: initialEvents,
      blockFirstLiveEvents: true,
    );
    final socket = _ControlledGatewaySocket();
    await _pumpSession(
      tester,
      api,
      gatewaySocket: socket,
      seed: _ConversationSeed(initialEvents),
    );
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    await _expandExecutionProcess(tester);

    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    await _pumpUntil(tester, () => conversationList.evaluate().isNotEmpty);
    final listView = tester.widget<CustomScrollView>(conversationList);
    final position = listView.controller!.position;
    await tester.pump(const Duration(seconds: 2));
    expect(
      position.maxScrollExtent - position.minScrollExtent,
      greaterThan(1200),
    );
    expect(position.pixels, closeTo(position.maxScrollExtent, 1));

    await tester.drag(conversationList, const Offset(0, 60));
    await tester.pump(const Duration(milliseconds: 50));
    final distanceToBottomAfterDrag =
        position.maxScrollExtent - position.pixels;
    expect(distanceToBottomAfterDrag, greaterThan(0));
    expect(distanceToBottomAfterDrag, lessThan(120));
    final readingAnchor = _captureReadingAnchor(tester);

    api.releaseFirstLiveEvents(
      const SessionEventPage(events: [], hasMore: false, nextBefore: null),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 1100));

    expect(
      tester.getTopLeft(find.byKey(readingAnchor.key)).dy,
      closeTo(readingAnchor.top, 1),
    );
    expect(
      tester
          .widget<SessionConversationViewport>(
            find.byType(SessionConversationViewport),
          )
          .positionController
          .showScrollToLatest,
      isTrue,
    );
    expect(tester.takeException(), isNull);
    await _disposeSession(tester, api);
  });

  testWidgets('进程死亡恢复期间终态在 inactive 到达仍会在 resumed 后显示最终回答', (tester) async {
    final session = _session(
      'terminal-inactive-restore-session',
      status: 'running',
      activeTurnId: 'turn-scroll',
    );
    final api = _ForegroundSyncGatewayApi(
      session: session,
      blockInitialEvents: true,
    );
    final socket = _ControlledGatewaySocket();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    addTearDown(() {
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    });

    await _pumpSession(
      tester,
      api,
      gatewaySocket: socket,
      seed: _ConversationSeed(_longRunningTurnEvents(session.id)),
    );
    await _expandExecutionProcess(tester);

    final conversationList = find.descendant(
      of: find.byType(SessionConversationViewport),
      matching: find.bySubtype<CustomScrollView>(),
    );
    await _pumpUntil(tester, () => conversationList.evaluate().isNotEmpty);
    final listView = tester.widget<CustomScrollView>(conversationList);
    final position = listView.controller!.position;
    for (var attempt = 0; attempt < 20; attempt++) {
      final reachedStableBottom =
          position.maxScrollExtent - position.minScrollExtent > 1200 &&
          !position.outOfRange &&
          (position.pixels - position.maxScrollExtent).abs() <= 1;
      if (reachedStableBottom) {
        break;
      }
      await tester.pump(const Duration(milliseconds: 80));
    }
    expect(
      position.maxScrollExtent - position.minScrollExtent,
      greaterThan(1200),
    );
    expect(position.outOfRange, isFalse);
    expect(position.pixels, closeTo(position.maxScrollExtent, 1));

    socket.emit(_finalAnswerEvent(session.id));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 60));
    socket.emit(_terminalStatusEvent(session));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    _resumeApp(tester);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    expect(
      position.outOfRange,
      isFalse,
      reason:
          'pixels=${position.pixels}, max=${position.maxScrollExtent}, '
          'activity=${position.activity.runtimeType}',
    );
    expect(position.pixels, closeTo(position.maxScrollExtent, 1));
    expect(find.text('最终结果仍应可见'), findsOneWidget);
    await _disposeSession(tester, api);
  });

  testWidgets('服务器确认无待处理后撤销当前会话授权通知', (tester) async {
    const soundCueChannel = MethodChannel('rcodex/sound_cue');
    final calls = <MethodCall>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(soundCueChannel, (call) async {
          calls.add(call);
          return true;
        });
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(soundCueChannel, null);
    });
    final api = _ForegroundSyncGatewayApi(
      session: _session('foreground-approval-reconcile-session'),
      initialApproval: const ApprovalRequestModel(
        id: 'stale-approval',
        sessionId: 'foreground-approval-reconcile-session',
        status: 'pending',
        summary: '旧授权请求',
        reason: '等待对账',
        createdAt: '2026-08-12T08:00:00.000Z',
      ),
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    await tester.pump(const Duration(milliseconds: 5100));
    await _pumpUntil(tester, () => api.approvalRequestCount == 2);

    final cancelCalls = calls
        .where((call) => call.method == 'cancelCueNotification')
        .toList(growable: false);
    expect(cancelCalls, hasLength(1));
    expect(
      cancelCalls.single.arguments,
      containsPair(
        'notificationKey',
        'pending:foreground-approval-reconcile-session',
      ),
    );
    await _disposeSession(tester, api);
  });

  testWidgets('授权列表对账变化后清除旧授权状态', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session('foreground-approval-sheet-session'),
      initialApproval: const ApprovalRequestModel(
        id: 'sheet-stale-approval',
        sessionId: 'foreground-approval-sheet-session',
        status: 'pending',
        summary: '即将失效的授权',
        reason: '用于验证弹窗关闭',
        createdAt: '2026-08-12T08:00:00.000Z',
      ),
    );
    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    var scaffold = tester.widget<SessionDetailScaffold>(
      find.byType(SessionDetailScaffold),
    );
    expect(scaffold.pendingApprovalCount, 1);

    _pauseApp(tester);
    _resumeApp(tester);
    await _pumpUntil(tester, () => api.liveEventRequestCount == 1);
    await tester.pump(const Duration(milliseconds: 5100));
    await _pumpUntil(tester, () => api.approvalRequestCount == 2);
    await tester.pump(const Duration(milliseconds: 400));

    scaffold = tester.widget<SessionDetailScaffold>(
      find.byType(SessionDetailScaffold),
    );
    expect(scaffold.pendingApprovalCount, 0);
    expect(find.text('即将失效的授权'), findsNothing);
    await _disposeSession(tester, api);
  });

  testWidgets('初始事件窗口没有草稿时仍显示待确认按钮', (tester) async {
    final api = _ForegroundSyncGatewayApi(
      session: _session('foreground-schedule-draft-session'),
      pendingScheduleDrafts: const [
        ScheduleDraftModel(
          id: 'draft-1',
          operation: 'create',
          sourceSessionId: 'foreground-schedule-draft-session',
          status: 'pending',
          confirmationToken: 'hmac-v1.token',
          createdAt: '2026-08-24T08:00:00.000Z',
          expiresAt: '2026-08-24T08:30:00.000Z',
          input: ScheduleDraftInputModel(
            name: '每日新闻',
            description: '',
            executionMode: 'assistant',
            prompt: '整理今日新闻',
            triggerType: 'cron',
            triggerExpression: '0 9 * * *',
            timezone: 'Asia/Shanghai',
          ),
        ),
      ],
    );

    await _pumpSession(tester, api);
    await _waitForInitialLoad(tester, api);

    expect(find.text('每日新闻'), findsOneWidget);
    expect(find.text('确认'), findsOneWidget);
    expect(api.pendingDraftRequestCount, greaterThanOrEqualTo(1));
    await _disposeSession(tester, api);
  });
}

void _pauseApp(WidgetTester tester) {
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
}

void _resumeApp(WidgetTester tester) {
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
}

Future<void> _pumpSession(
  WidgetTester tester,
  _ForegroundSyncGatewayApi api, {
  GatewaySocket? gatewaySocket,
  _ConversationSeed? seed,
  SessionConversationStore? conversationStore,
  AgentProviderRepository? agentProviderRepository,
  ValueChanged<RemoteSessionModel>? onSessionChanged,
}) async {
  tester.view.physicalSize = const Size(390, 844);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  if (seed != null) {
    final store = conversationStore ?? SessionConversationStore();
    store.commitRemoteBatch(
      generation: store.beginRemoteRequest(),
      timeline: AgentTimelinePage.empty,
      session: api.session,
      events: seed.events,
      hasMoreOlderEvents: true,
      nextEventsBefore: seed.events.firstOrNull?.timestamp,
    );
    ServiceRegistry.sessionDetailCache.put(
      'foreground-sync-space',
      api.session.id,
      SessionDetailCacheEntry(
        session: api.session,
        approvals: const [],
        inputRequests: const [],
        conversation: store.snapshotForCache(),
        showRawEvents: false,
      ),
    );
  }
  api.warmStart =
      ServiceRegistry.sessionDetailCache.get(
        'foreground-sync-space',
        api.session.id,
      ) !=
      null;
  await tester.pumpWidget(
    MaterialApp(
      home: SessionDetailScreen(
        namespaceId: 'foreground-sync-space',
        config: const AuthConfig(
          baseUrl: 'https://gateway.example.com',
          username: 'tester',
          token: 'test-token',
          connectionMode: GatewayConnectionMode.primaryOnly,
        ),
        initialSession: api.session,
        gatewayApi: api,
        gatewaySocket: gatewaySocket ?? _IdleGatewaySocket(),
        conversationStore: conversationStore,
        agentProviderRepository: agentProviderRepository,
        onSessionChanged: onSessionChanged,
      ),
    ),
  );
}

class _CountingConversationStore extends SessionConversationStore {
  int prependOlderBatchCount = 0;

  @override
  bool prependOlderBatch({
    required int generation,
    required RemoteSessionModel session,
    required List<GatewayEvent> events,
    required AgentTimelinePage timeline,
    required bool hasMoreOlderEvents,
    String? nextEventsBefore,
    bool updateEventCursor = true,
    bool updateTimelineCursor = true,
    bool keepLoading = false,
    String? error,
    List<ScheduleDraftModel> pendingScheduleDrafts = const [],
    Map<String, int> turnFileCounts = const {},
    Map<String, SessionTurnFileChangesModel> turnFileChanges = const {},
  }) {
    prependOlderBatchCount += 1;
    return super.prependOlderBatch(
      generation: generation,
      session: session,
      events: events,
      timeline: timeline,
      hasMoreOlderEvents: hasMoreOlderEvents,
      nextEventsBefore: nextEventsBefore,
      updateEventCursor: updateEventCursor,
      updateTimelineCursor: updateTimelineCursor,
      keepLoading: keepLoading,
      error: error,
      pendingScheduleDrafts: pendingScheduleDrafts,
      turnFileCounts: turnFileCounts,
      turnFileChanges: turnFileChanges,
    );
  }
}

GatewayEvent _terminalStatusEvent(RemoteSessionModel session) {
  final completed = Map<String, dynamic>.from(session.toJson())
    ..['status'] = 'completed'
    ..['activeTurnId'] = null
    ..['lastUpdatedAt'] = '2026-08-12T08:10:04.000Z'
    ..['lastTurnFinishedAt'] = '2026-08-12T08:10:04.000Z';
  return GatewayEvent(
    type: 'session-status',
    sessionId: session.id,
    timestamp: '2026-08-12T08:10:04.000Z',
    payload: {
      'sessionId': session.id,
      'status': 'completed',
      'session': completed,
    },
  );
}

SessionEventPage _terminalFinishedPage(RemoteSessionModel session) {
  final completed = Map<String, dynamic>.from(session.toJson())
    ..['status'] = 'completed'
    ..['activeTurnId'] = null
    ..['lastUpdatedAt'] = '2026-08-12T08:10:04.000Z'
    ..['lastTurnFinishedAt'] = '2026-08-12T08:10:04.000Z';
  return SessionEventPage(
    events: [
      GatewayEvent(
        type: 'session-finished',
        sessionId: session.id,
        timestamp: '2026-08-12T08:10:04.000Z',
        payload: {
          'sessionId': session.id,
          'status': 'completed',
          'session': completed,
        },
      ),
    ],
    hasMore: false,
    nextBefore: '2026-08-12T08:10:04.000Z',
    nextAfter: '2026-08-12T08:10:04.000Z',
  );
}

Future<void> _waitForInitialLoad(
  WidgetTester tester,
  _ForegroundSyncGatewayApi api,
) async {
  await _pumpUntil(tester, () => api.initialEventRequestCount == 1);
  await tester.pump();
}

Future<void> _expandExecutionProcess(WidgetTester tester) async {
  final header = find.byKey(const ValueKey('thinking-process-toggle'));
  await _pumpUntil(tester, () => header.evaluate().isNotEmpty);
  await tester.tap(header.first);
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
  _conversationPosition(tester).scrollToLatest();
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
}

Future<void> _pumpUntil(WidgetTester tester, bool Function() condition) async {
  for (var attempt = 0; attempt < 30 && !condition(); attempt++) {
    await tester.pump(const Duration(milliseconds: 20));
  }
  expect(condition(), isTrue);
  // 网络 Future 可能在帧末恢复并 setState，第二帧才真正展示提交后的正文。
  // 不把“请求已发起”误当成“响应已绘制”，也不为此推进业务计时器。
  await tester.pump();
  await tester.pump();
}

bool _conversationRowsContainText(WidgetTester tester, String text) {
  final viewportFinder = find.byType(SessionConversationViewport);
  if (viewportFinder.evaluate().isEmpty) {
    return false;
  }
  final viewport = tester.widget<SessionConversationViewport>(viewportFinder);
  return viewport.conversationRows.any(
    (row) => switch (row) {
      SessionConversationMessageRow(:final message) ||
      SessionConversationProcessMessageRow(
        :final message,
      ) => message.text == text,
      SessionConversationProcessHeaderRow() ||
      SessionConversationTurnFilesRow() => false,
    },
  );
}

Future<void> _pullConversationToRefresh(
  WidgetTester tester,
  Finder conversationList,
) async {
  final rect = tester.getRect(conversationList);
  final gesture = await tester.startGesture(
    Offset(rect.center.dx, rect.top + 120),
  );
  for (var step = 0; step < 5; step++) {
    await gesture.moveBy(const Offset(0, 70));
    await tester.pump(const Duration(milliseconds: 16));
  }
  await gesture.up();
}

Future<void> _disposeSession(
  WidgetTester tester,
  _ForegroundSyncGatewayApi api,
) async {
  api.releasePendingRequests();
  await tester.pumpWidget(const SizedBox.shrink());
  await tester.pump(const Duration(seconds: 2));
}

RemoteSessionModel _session(
  String id, {
  String status = 'completed',
  String provider = 'codex',
  String? activeTurnId,
  String updatedAt = '2026-08-12T08:10:00.000Z',
  String? lastTurnStartedAt,
  String? lastTurnFinishedAt,
  String? providerConfigId,
}) {
  return RemoteSessionModel(
    id: id,
    provider: provider,
    providerConfigId: providerConfigId,
    title: '前台同步测试',
    workspacePath: '/data/project',
    status: status,
    command: 'codex',
    args: const [],
    prompt: '初始需求',
    createdAt: '2026-08-12T08:00:00.000Z',
    lastUpdatedAt: updatedAt,
    activeTurnId: activeTurnId ?? (status == 'running' ? 'turn-running' : null),
    lastTurnStartedAt: lastTurnStartedAt,
    lastTurnFinishedAt: lastTurnFinishedAt,
  );
}

SessionEventPage _eventPage(
  String sessionId, {
  required String text,
  required int second,
  bool hasMore = false,
}) {
  final timestamp =
      '2026-08-12T08:10:${second.toString().padLeft(2, '0')}.000Z';
  return SessionEventPage(
    events: [
      GatewayEvent(
        type: 'session-output',
        sessionId: sessionId,
        timestamp: timestamp,
        payload: {
          'sessionId': sessionId,
          'eventType': 'item/completed',
          'jsonPayload': {
            'turnId': 'turn-$second',
            'item': {
              'id': 'assistant-$second',
              'type': 'agentMessage',
              'phase': 'final_answer',
              'text': text,
            },
          },
        },
      ),
    ],
    hasMore: hasMore,
    nextBefore: timestamp,
    nextAfter: timestamp,
  );
}

List<GatewayEvent> _historyWindowInitialEvents(String sessionId) {
  return [
    GatewayEvent(
      type: 'session-user-input',
      sessionId: sessionId,
      timestamp: '2026-08-12T08:10:00.000Z',
      payload: {'sessionId': sessionId, 'prompt': '首屏用户消息一'},
    ),
    GatewayEvent(
      type: 'session-output',
      sessionId: sessionId,
      timestamp: '2026-08-12T08:10:01.000Z',
      payload: {
        'sessionId': sessionId,
        'eventType': 'item/completed',
        'jsonPayload': {
          'turnId': 'turn-initial-1',
          'item': {
            'id': 'answer-initial-1',
            'type': 'agentMessage',
            'phase': 'final_answer',
            'text': '首屏回答一',
          },
        },
      },
    ),
    GatewayEvent(
      type: 'session-user-input',
      sessionId: sessionId,
      timestamp: '2026-08-12T08:10:02.000Z',
      payload: {'sessionId': sessionId, 'prompt': '首屏用户消息二'},
    ),
    GatewayEvent(
      type: 'session-output',
      sessionId: sessionId,
      timestamp: '2026-08-12T08:10:03.000Z',
      payload: {
        'sessionId': sessionId,
        'eventType': 'item/completed',
        'jsonPayload': {
          'turnId': 'turn-initial-2',
          'item': {
            'id': 'answer-initial-2',
            'type': 'agentMessage',
            'phase': 'final_answer',
            'text': '首屏回答二',
          },
        },
      },
    ),
    GatewayEvent(
      type: 'session-user-input',
      sessionId: sessionId,
      timestamp: '2026-08-12T08:10:04.000Z',
      payload: {'sessionId': sessionId, 'prompt': '当前用户消息'},
    ),
    GatewayEvent(
      type: 'session-output',
      sessionId: sessionId,
      timestamp: '2026-08-12T08:10:05.000Z',
      payload: {
        'sessionId': sessionId,
        'eventType': 'item/completed',
        'jsonPayload': {
          'turnId': 'turn-current',
          'item': {
            'id': 'command-long',
            'type': 'commandExecution',
            'command': '长命令',
            'aggregatedOutput': '命令执行完成',
            'exitCode': 0,
          },
        },
      },
    ),
    GatewayEvent(
      type: 'session-output',
      sessionId: sessionId,
      timestamp: '2026-08-12T08:10:06.000Z',
      payload: {
        'sessionId': sessionId,
        'eventType': 'item/completed',
        'jsonPayload': {
          'turnId': 'turn-current',
          'item': {
            'id': 'answer-current',
            'type': 'agentMessage',
            'phase': 'final_answer',
            'text': '当前最新回答',
          },
        },
      },
    ),
  ];
}

SessionEventPage _commandDeltaPage(
  String sessionId, {
  required int pageIndex,
  required int count,
}) {
  final pageStart = DateTime.utc(
    2026,
    8,
    12,
    8,
    9,
    58,
  ).subtract(Duration(seconds: pageIndex * 2));
  final events = List.generate(
    count,
    (index) => GatewayEvent(
      type: 'session-output',
      sessionId: sessionId,
      timestamp: pageStart.add(Duration(microseconds: index)).toIso8601String(),
      payload: {
        'sessionId': sessionId,
        'eventType': 'item/commandExecution/outputDelta',
        'chunk': '输出-$pageIndex-$index\n',
        'jsonPayload': {'turnId': 'turn-current', 'itemId': 'command-long'},
      },
    ),
  );
  return SessionEventPage(
    events: events,
    hasMore: true,
    nextBefore: events.first.timestamp,
  );
}

SessionEventPage _olderAnswerPage(String sessionId, {required String text}) {
  final event = GatewayEvent(
    type: 'session-output',
    sessionId: sessionId,
    timestamp: '2026-08-12T08:09:00.000Z',
    payload: {
      'sessionId': sessionId,
      'eventType': 'item/completed',
      'jsonPayload': {
        'turnId': 'turn-older',
        'item': {
          'id': 'answer-older',
          'type': 'agentMessage',
          'phase': 'final_answer',
          'text': text,
        },
      },
    },
  );
  return SessionEventPage(events: [event], hasMore: false, nextBefore: null);
}

SessionEventPage _variableHeightOlderAnswerPage(String sessionId) {
  final start = DateTime.utc(2026, 8, 12, 7, 50);
  return SessionEventPage(
    events: [
      for (var index = 0; index < 28; index++)
        GatewayEvent(
          type: 'session-output',
          sessionId: sessionId,
          timestamp: start.add(Duration(seconds: index)).toIso8601String(),
          payload: {
            'sessionId': sessionId,
            'eventType': 'item/completed',
            'jsonPayload': {
              'turnId': 'turn-older-$index',
              'item': {
                'id': 'assistant-older-$index',
                'type': 'agentMessage',
                'phase': 'final_answer',
                'text': index == 0
                    ? '更早结果'
                    : List.filled(
                        index.isEven ? 2 : 9,
                        '第 ${index + 1} 条可变高度历史内容，用于覆盖懒列表后续布局。',
                      ).join('\n'),
              },
            },
          },
        ),
    ],
    hasMore: false,
    nextBefore: null,
  );
}

AgentTimelinePage _timelinePage(
  String sessionId,
  int sequence, {
  required String text,
}) {
  return AgentTimelinePage(
    items: [_timelineItem(sessionId, sequence, text: text)],
    snapshotSequence: sequence,
    latestSequence: sequence,
  );
}

AgentTimelineItem _timelineItem(
  String sessionId,
  int sequence, {
  required String text,
  String? turnId,
}) {
  return AgentTimelineItem(
    itemId: 'timeline-$sequence',
    sessionId: sessionId,
    kind: 'assistant-message',
    createdAt: '2026-08-12T08:11:${sequence.toString().padLeft(2, '0')}.000Z',
    turnId: turnId,
    text: text,
    status: 'completed',
    firstSequence: sequence,
    lastSequence: sequence,
  );
}

SessionTurnFileChangesModel _turnFiles(List<String> paths) {
  return SessionTurnFileChangesModel(
    files: [
      for (final path in paths)
        SessionChangedFileModel(
          path: path,
          status: 'modified',
          insertions: 1,
          deletions: 0,
          hasLargeDiff: false,
          summary: '',
          updatedAt: null,
        ),
    ],
    totalCount: paths.length,
    truncated: false,
  );
}

GatewayEvent _timelineEvent(
  String sessionId,
  int sequence, {
  required String text,
}) {
  final item = _timelineItem(sessionId, sequence, text: text);
  return GatewayEvent(
    type: 'session-timeline',
    sessionId: sessionId,
    timestamp: item.createdAt,
    payload: {
      'sessionId': sessionId,
      'sequence': sequence,
      'items': [
        {
          'itemId': item.itemId,
          'sessionId': item.sessionId,
          'kind': item.kind,
          'createdAt': item.createdAt,
          'text': item.text,
          'status': item.status,
          'firstSequence': item.firstSequence,
          'lastSequence': item.lastSequence,
        },
      ],
    },
  );
}

List<GatewayEvent> _longRunningTurnEvents(
  String sessionId, {
  String commentary = '正在处理任务。',
}) {
  final start = DateTime.utc(2026, 8, 12, 8, 10);
  return [
    GatewayEvent(
      type: 'session-user-input',
      sessionId: sessionId,
      timestamp: start.toIso8601String(),
      payload: {'sessionId': sessionId, 'prompt': '执行一个较长任务'},
    ),
    GatewayEvent(
      type: 'session-output',
      sessionId: sessionId,
      timestamp: start.add(const Duration(seconds: 1)).toIso8601String(),
      payload: {
        'sessionId': sessionId,
        'eventType': 'item/completed',
        'jsonPayload': {
          'turnId': 'turn-scroll',
          'item': {
            'id': 'commentary-scroll',
            'type': 'agentMessage',
            'phase': 'commentary',
            'text': commentary,
          },
        },
      },
    ),
    for (var index = 0; index < 80; index++)
      GatewayEvent(
        type: 'session-output',
        sessionId: sessionId,
        timestamp: start.add(Duration(seconds: index + 2)).toIso8601String(),
        payload: {
          'sessionId': sessionId,
          'eventType': 'item/completed',
          'jsonPayload': {
            'turnId': 'turn-scroll',
            'item': {
              'id': 'command-scroll-$index',
              'type': 'commandExecution',
              'command': '检查第 ${index + 1} 个步骤',
              'aggregatedOutput': '步骤 ${index + 1} 已完成',
              'exitCode': 0,
            },
          },
        },
      ),
  ];
}

GatewayEvent _streamingTextDeltaEvent(String sessionId, int index) {
  final timestamp = DateTime.utc(
    2026,
    8,
    12,
    8,
    10,
  ).add(Duration(seconds: index + 2)).toIso8601String();
  return GatewayEvent(
    type: 'session-output',
    sessionId: sessionId,
    timestamp: timestamp,
    payload: {
      'sessionId': sessionId,
      'eventType': 'item/agentMessage/delta',
      'jsonPayload': {
        'turnId': 'turn-scroll',
        'itemId': 'commentary-scroll',
        'delta': '。',
      },
    },
  );
}

GatewayEvent _finalAnswerEvent(String sessionId) {
  return GatewayEvent(
    type: 'session-output',
    sessionId: sessionId,
    timestamp: '2026-08-12T08:12:00.000Z',
    payload: {
      'sessionId': sessionId,
      'eventType': 'item/completed',
      'jsonPayload': {
        'turnId': 'turn-scroll',
        'item': {
          'id': 'final-scroll',
          'type': 'agentMessage',
          'phase': 'final_answer',
          'text': '最终结果仍应可见',
        },
      },
    },
  );
}

class _ForegroundSyncGatewayApi extends GatewayApi {
  bool warmStart = false;
  _ForegroundSyncGatewayApi({
    required this.session,
    this.blockInitialEvents = false,
    this.blockFirstLiveEvents = false,
    this.blockInitialApprovals = false,
    this.blockLiveApprovals = false,
    this.initialApproval,
    this.pendingScheduleDrafts = const [],
    this.initialEvents = const [],
    this.initialEventPage,
    this.initialEventError,
    this.olderEventPage,
    this.olderEventPages = const [],
    this.olderEventErrorRequestNumbers = const {},
    this.blockFirstOlderEvents = false,
    this.recentSecondPage,
    this.blockRecentSecondPage = false,
    this.blockInitialTimeline = false,
    this.liveEventPages = const [],
    this.timelineResponses = const [],
    this.timelineCursorResponses = const {},
    this.timelineErrorRequestNumber,
    this.blockSessionRequestNumber,
    this.blockSteerSession = false,
    this.interruptError,
    this.liveEventErrorRequestNumbers = const {},
    this.providerFailureRequestNumbers = const {},
    this.providers = const [],
  });

  RemoteSessionModel session;
  final bool blockInitialEvents;
  final bool blockFirstLiveEvents;
  final bool blockInitialApprovals;
  final bool blockLiveApprovals;
  final ApprovalRequestModel? initialApproval;
  final List<ScheduleDraftModel> pendingScheduleDrafts;
  final List<GatewayEvent> initialEvents;
  final SessionEventPage? initialEventPage;
  final Object? initialEventError;
  final SessionEventPage? olderEventPage;
  final List<SessionEventPage> olderEventPages;
  final Set<int> olderEventErrorRequestNumbers;
  final bool blockFirstOlderEvents;
  final SessionEventPage? recentSecondPage;
  final bool blockRecentSecondPage;
  final bool blockInitialTimeline;
  bool _recentSecondPending = false;
  final Completer<void> _recentSecondRelease = Completer();
  final Completer<void> _initialTimelineRelease = Completer();
  final List<SessionEventPage> liveEventPages;
  final List<AgentTimelinePage> timelineResponses;
  final Map<String, AgentTimelinePage> timelineCursorResponses;
  final int? timelineErrorRequestNumber;
  final int? blockSessionRequestNumber;
  final bool blockSteerSession;
  final Object? interruptError;
  final Set<int> liveEventErrorRequestNumbers;
  final Set<int> providerFailureRequestNumbers;
  final List<AgentProviderConfigModel> providers;
  final Completer<RemoteSessionModel> _blockedSession = Completer();
  final Completer<SessionEventPage> _initialEvents = Completer();
  final Completer<SessionEventPage> _firstLiveEvents = Completer();
  final Completer<SessionEventPage> _firstOlderEvents = Completer();
  final Completer<List<ApprovalRequestModel>> _initialApprovals = Completer();
  final Completer<List<ApprovalRequestModel>> _liveApprovals = Completer();
  final Completer<RemoteSessionModel> _steeredSession = Completer();
  int initialEventRequestCount = 0;
  int recentSecondRequestCount = 0;
  int olderEventRequestCount = 0;
  int liveEventRequestCount = 0;
  int _approvalRequestCount = 0;
  int pendingDraftRequestCount = 0;
  int timelineRequestCount = 0;
  int fileDiffRequestCount = 0;
  int sessionRequestCount = 0;
  int providerRequestCount = 0;
  int interruptSessionCount = 0;
  int continueSessionCount = 0;
  String? lastContinuePrompt;
  String? lastContinueReasoningEffort;
  int steerSessionCount = 0;
  String? lastSteerPrompt;
  String? lastSteerDeliveryMode;
  String? lastSteerClientMessageId;
  String? lastFileDiffPath;
  final List<String?> liveAfterValues = [];
  final List<String> olderBeforeValues = [];
  final List<String?> timelineCursors = [];

  int get liveApprovalRequestCount =>
      (_approvalRequestCount - 1).clamp(0, 1 << 31);
  int get approvalRequestCount => _approvalRequestCount;
  bool get liveApprovalsReleased => _liveApprovals.isCompleted;
  bool get liveEventsReleased => _firstLiveEvents.isCompleted;

  @override
  Future<RemoteSessionModel> fetchSession(
    AuthConfig config,
    String sessionId,
  ) async {
    sessionRequestCount += 1;
    if (sessionRequestCount == blockSessionRequestNumber) {
      return _blockedSession.future;
    }
    return session;
  }

  @override
  Future<List<AgentProviderConfigModel>> fetchProviders(
    AuthConfig config,
  ) async {
    providerRequestCount += 1;
    if (providerFailureRequestNumbers.contains(providerRequestCount)) {
      throw StateError('Provider 暂时不可用');
    }
    return providers;
  }

  @override
  Future<RemoteSessionModel> interruptSession(
    AuthConfig config, {
    required String sessionId,
  }) async {
    interruptSessionCount += 1;
    final error = interruptError;
    if (error != null) {
      throw error;
    }
    return session;
  }

  @override
  Future<RemoteSessionModel> continueSession(
    AuthConfig config, {
    MessageQuoteRef? quote,
    required String sessionId,
    required String prompt,
    List<SessionAttachmentModel> attachments = const [],
    List<WorkspaceFileReferenceModel> workspaceFileRefs = const [],
    String? model,
    String? reasoningEffort,
    String? serviceTier,
    String? permissionMode,
  }) async {
    continueSessionCount += 1;
    lastContinuePrompt = prompt;
    lastContinueReasoningEffort = reasoningEffort;
    return session;
  }

  @override
  Future<SteerSessionResult> steerSessionWithReceipt(
    AuthConfig config, {
    MessageQuoteRef? quote,
    required String sessionId,
    required String prompt,
    String? clientUserMessageId,
    String? deliveryMode,
    List<SessionAttachmentModel> attachments = const [],
    List<WorkspaceFileReferenceModel> workspaceFileRefs = const [],
  }) async {
    steerSessionCount += 1;
    lastSteerPrompt = prompt;
    lastSteerDeliveryMode = deliveryMode;
    lastSteerClientMessageId = clientUserMessageId;
    return SteerSessionResult(
      session: blockSteerSession ? await _steeredSession.future : session,
    );
  }

  @override
  Future<List<ApprovalRequestModel>> fetchApprovals(
    AuthConfig config,
    String sessionId, {
    bool pendingOnly = false,
  }) async {
    _approvalRequestCount += 1;
    if (blockInitialApprovals && _approvalRequestCount == 1) {
      return _initialApprovals.future;
    }
    if (_approvalRequestCount == 1 && initialApproval != null) {
      return [initialApproval!];
    }
    if (blockLiveApprovals && _approvalRequestCount > 1) {
      return _liveApprovals.future;
    }
    return const [];
  }

  @override
  Future<List<InputRequestModel>> fetchInputRequests(
    AuthConfig config,
    String sessionId, {
    bool pendingOnly = false,
  }) async {
    return const [];
  }

  @override
  Future<List<ScheduleDraftModel>> fetchPendingScheduleDrafts(
    AuthConfig config,
    String sessionId, {
    int limit = 20,
  }) async {
    pendingDraftRequestCount += 1;
    return pendingScheduleDrafts.take(limit).toList(growable: false);
  }

  @override
  Future<AgentTimelinePage> fetchSessionTimeline(
    AuthConfig config,
    String sessionId, {
    int limit = 200,
    String? cursor,
    int? afterSequence,
  }) async {
    timelineRequestCount += 1;
    timelineCursors.add(cursor);
    if (blockInitialTimeline && timelineRequestCount == 1) {
      await _initialTimelineRelease.future;
    }
    if (timelineRequestCount == timelineErrorRequestNumber) {
      throw Exception('timeline unavailable');
    }
    final normalizedCursor = cursor?.trim();
    if (normalizedCursor != null && normalizedCursor.isNotEmpty) {
      return timelineCursorResponses[normalizedCursor] ??
          AgentTimelinePage.empty;
    }
    if (timelineResponses.isEmpty) {
      return AgentTimelinePage.empty;
    }
    final index = (timelineRequestCount - 1)
        .clamp(0, timelineResponses.length - 1)
        .toInt();
    return timelineResponses[index];
  }

  @override
  Future<SessionFileDiffChunkModel> fetchSessionFileDiff(
    AuthConfig config,
    String sessionId, {
    required String path,
    int cursor = 0,
    int maxLines = 300,
  }) async {
    fileDiffRequestCount += 1;
    lastFileDiffPath = path;
    return SessionFileDiffChunkModel(
      path: path,
      diff: '@@ -1 +1 @@\n-old\n+new',
      cursor: cursor,
      nextCursor: null,
      truncated: false,
      maxLines: maxLines,
    );
  }

  @override
  Future<SessionEventPage> fetchSessionEventPage(
    AuthConfig config,
    String sessionId, {
    bool? includeRaw,
    int limit = 1200,
    String? before,
    String? after,
  }) async {
    if (before != null && before.isNotEmpty) {
      if (_recentSecondPending) {
        _recentSecondPending = false;
        recentSecondRequestCount += 1;
        if (blockRecentSecondPage) await _recentSecondRelease.future;
        return recentSecondPage ??
            SessionEventPage(
              events: const [],
              hasMore: true,
              nextBefore: DateTime.parse(
                before,
              ).subtract(const Duration(milliseconds: 1)).toIso8601String(),
            );
      }
      olderEventRequestCount += 1;
      olderBeforeValues.add(before);
      if (olderEventErrorRequestNumbers.contains(olderEventRequestCount)) {
        throw Exception('历史读取暂时失败');
      }
      if (blockFirstOlderEvents && olderEventRequestCount == 1) {
        return _firstOlderEvents.future;
      }
      if (olderEventPages.isNotEmpty) {
        final index = (olderEventRequestCount - 1)
            .clamp(0, olderEventPages.length - 1)
            .toInt();
        return olderEventPages[index];
      }
      return olderEventPage ??
          const SessionEventPage(events: [], hasMore: false, nextBefore: null);
    }
    if (!warmStart && initialEventRequestCount == 0) {
      initialEventRequestCount += 1;
      if (initialEventError case final error?) throw error;
      if (blockInitialEvents && initialEventRequestCount == 1) {
        return _recentPage(await _initialEvents.future);
      }
      final configuredPage = initialEventPage;
      if (configuredPage != null) {
        return _recentPage(configuredPage);
      }
      return _recentPage(
        SessionEventPage(
          events: initialEvents,
          hasMore: false,
          nextBefore: initialEvents.isEmpty
              ? null
              : initialEvents.first.timestamp,
        ),
      );
    }

    liveEventRequestCount += 1;
    liveAfterValues.add(after);
    if (liveEventErrorRequestNumbers.contains(liveEventRequestCount)) {
      throw StateError('补齐反馈测试网络故障');
    }
    if (blockFirstLiveEvents && liveEventRequestCount == 1) {
      return _recentPage(await _firstLiveEvents.future);
    }
    if (liveEventPages.isNotEmpty) {
      final index = (liveEventRequestCount - 1)
          .clamp(0, liveEventPages.length - 1)
          .toInt();
      final page = liveEventPages[index];
      return _recentPage(page);
    }
    return _recentPage(_eventPage(sessionId, text: '前台最新结果', second: 2));
  }

  SessionEventPage _recentPage(SessionEventPage page) {
    _recentSecondPending =
        page.hasMore && DateTime.tryParse(page.nextBefore ?? '') != null;
    return page;
  }

  void releaseRecentSecondPage() {
    if (!_recentSecondRelease.isCompleted) _recentSecondRelease.complete();
  }

  void releaseFirstLiveEvents(SessionEventPage page) {
    if (!_firstLiveEvents.isCompleted) {
      _firstLiveEvents.complete(page);
    }
  }

  void releaseInitialEvents() {
    if (_initialEvents.isCompleted) {
      return;
    }
    _initialEvents.complete(
      initialEventPage ??
          SessionEventPage(
            events: initialEvents,
            hasMore: false,
            nextBefore: initialEvents.isEmpty
                ? null
                : initialEvents.first.timestamp,
          ),
    );
  }

  void releaseInitialApprovals() {
    if (_initialApprovals.isCompleted) {
      return;
    }
    _initialApprovals.complete([?initialApproval]);
  }

  void releaseFirstOlderEvents() {
    if (!_firstOlderEvents.isCompleted) {
      _firstOlderEvents.complete(
        olderEventPage ??
            const SessionEventPage(
              events: [],
              hasMore: false,
              nextBefore: null,
            ),
      );
    }
  }

  void releaseBlockedSession(RemoteSessionModel value) {
    if (!_blockedSession.isCompleted) {
      _blockedSession.complete(value);
    }
  }

  void releaseSteerSession() {
    if (!_steeredSession.isCompleted) {
      _steeredSession.complete(session);
    }
  }

  void failSteerSession(Object error) {
    if (!_steeredSession.isCompleted) {
      _steeredSession.completeError(error);
    }
  }

  void releasePendingRequests() {
    releaseRecentSecondPage();
    if (!_initialTimelineRelease.isCompleted) {
      _initialTimelineRelease.complete();
    }
    releaseBlockedSession(session);
    releaseInitialEvents();
    releaseFirstLiveEvents(_eventPage(session.id, text: '后台旧结果', second: 1));
    releaseFirstOlderEvents();
    releaseInitialApprovals();
    if (!_liveApprovals.isCompleted) {
      _liveApprovals.complete(const []);
    }
    releaseSteerSession();
  }
}

class _ConversationSeed {
  const _ConversationSeed(this.events);
  final List<GatewayEvent> events;
}

class _IdleGatewaySocket extends GatewaySocket {
  @override
  bool get isConnected => false;

  @override
  Stream<bool> get connectionState => const Stream<bool>.empty();

  @override
  Stream<GatewayEvent> connect(
    AuthConfig config, {
    String? sessionId,
    bool? includeRaw,
    bool summaryOnly = false,
    String clientType = 'app',
  }) {
    return const Stream<GatewayEvent>.empty();
  }

  @override
  Future<void> reconnect() async {}

  @override
  Future<void> dispose() async {}
}

class _ControlledGatewaySocket extends GatewaySocket {
  final StreamController<GatewayEvent> _events =
      StreamController<GatewayEvent>.broadcast();
  final StreamController<bool> _connections =
      StreamController<bool>.broadcast();

  @override
  bool get isConnected => true;

  @override
  Stream<bool> get connectionState => _connections.stream;

  @override
  Stream<GatewayEvent> connect(
    AuthConfig config, {
    String? sessionId,
    bool? includeRaw,
    bool summaryOnly = false,
    String clientType = 'app',
  }) {
    return _events.stream;
  }

  void emit(GatewayEvent event) {
    _events.add(event);
  }

  void emitError(Object error) {
    _events.addError(error);
  }

  void emitConnection(bool online) {
    _connections.add(online);
  }

  @override
  Future<void> reconnect() async {}

  @override
  Future<void> dispose() async {
    await _events.close();
    await _connections.close();
  }
}

SessionConversationPositionController _conversationPosition(
  WidgetTester tester,
) => tester
    .widget<SessionConversationViewport>(
      find.byType(SessionConversationViewport),
    )
    .positionController;

({GlobalKey key, double top}) _captureReadingAnchor(WidgetTester tester) {
  final viewportFinder = find.byType(SessionConversationViewport);
  final viewport = tester.widget<SessionConversationViewport>(viewportFinder);
  final bounds = tester.getRect(viewportFinder);
  for (final key in viewport.conversationEntryKeys!.cast<GlobalKey>()) {
    final render = key.currentContext?.findRenderObject();
    if (render is! RenderBox || !render.attached || !render.hasSize) continue;
    final rect = render.localToGlobal(Offset.zero) & render.size;
    if (rect.bottom > bounds.top + 1 && rect.top < bounds.bottom - 1) {
      return (key: key, top: rect.top);
    }
  }
  throw StateError('没有可见阅读锚点');
}

class _OptionalReasoningGatewayApi extends _ForegroundSyncGatewayApi {
  _OptionalReasoningGatewayApi({required super.session});
  int runtimeUpdates = 0;

  @override
  Future<RuntimeModelCatalogModel> fetchRuntimeModels(
    AuthConfig config,
  ) async => RuntimeModelCatalogModel(
    providers: [
      RuntimeModelProviderModel(
        provider: 'codex',
        label: 'Grok',
        defaultModel: 'grok-4.7',
        models: const [
          RuntimeModelOptionModel(
            id: 'grok-4.7',
            label: 'Grok',
            source: 'config',
            supportedReasoningEfforts: ['low', 'high'],
          ),
          RuntimeModelOptionModel(
            id: 'grok-fast',
            label: 'Grok Fast',
            source: 'config',
            supportedReasoningEfforts: [],
          ),
        ],
        capabilities: ProviderCapabilitiesModel.fallback(
          sessionProvider: 'codex',
        ),
      ),
    ],
  );

  @override
  Future<RemoteSessionModel> updateSessionRuntimeConfig(
    AuthConfig config, {
    required String sessionId,
    String? model,
    String? reasoningEffort,
    String? serviceTier,
    String? permissionMode,
  }) async {
    runtimeUpdates++;
    session = RemoteSessionModel.fromJson({
      ...session.toJson(),
      'modelOverride': model,
      'reasoningEffort': reasoningEffort,
      'serviceTier': serviceTier,
      'lastUpdatedAt': '2026-10-21T00:40:00.000Z',
    });
    return session;
  }
}
