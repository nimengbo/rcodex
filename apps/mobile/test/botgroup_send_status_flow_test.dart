import 'package:rcodex_protocol/services/gateway_api_exception.dart';
import 'dart:async';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_mention_draft.dart';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_composer_bar.dart';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/models/auth_config.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'package:remote_vibecoding_mobile/screens/botgroup_detail_screen.dart';
import 'package:remote_vibecoding_mobile/services/gateway_connection_path_tracker.dart';
import 'package:remote_vibecoding_mobile/services/p2p_tunnel_service.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_factory.dart';
import 'package:remote_vibecoding_mobile/theme/app_theme_tokens.dart';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_mention_widgets.dart';
import 'package:remote_vibecoding_mobile/widgets/botgroups/botgroup_workflow_cards.dart';
import 'package:remote_vibecoding_mobile/widgets/gateway_connection_path_status.dart';

void main() {
  const auth = AuthConfig(
    baseUrl: 'http://127.0.0.1:8787',
    username: 'admin',
    token: 'tok',
    connectionMode: GatewayConnectionMode.primaryOnly,
  );

  final groupJson = <String, dynamic>{
    'id': 'group-send-test',
    'name': '发送体验验证群',
    'description': '验证乐观发送与胶囊状态机',
    'members': [
      {
        'botId': 'bot-pm',
        'role': 'lead',
        'handle': 'pm',
        'name': '产品经理 · PM',
        'avatar': {'mascot': 'orca', 'accessory': 'glasses', 'palette': 'ocean'},
      },
      {
        'botId': 'bot-dev',
        'role': 'dev',
        'handle': 'dev',
        'name': '资深前端 · Frontend',
        'avatar': {'mascot': 'fox', 'accessory': 'headphones', 'palette': 'sunset'},
      },
    ],
    'stats': {'messageCount': 0, 'latestSeq': 0},
  };

  final group = BotGroupModel.fromJson(groupJson);

  testWidgets('320dp 浅色句中快捷插入、高亮、空格退格整删', (tester) async {
    tester.view.physicalSize = const Size(320, 700);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final draft = BotGroupMentionDraft(() => group.members);
    addTearDown(draft.dispose);
    draft.restore('@pm @dev @全体成员 继续');
    await tester.pumpWidget(MaterialApp(
      theme: AppThemeFactory.warmPaper(),
      home: Scaffold(body: BotGroupComposerBar(
        controller: draft,
        members: group.members,
        hintText: '输入',
        submitting: false,
        onSubmit: () {},
      )),
    ));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(draft.handles, ['pm', 'dev', 'all']);
    expect(draft.text, '@pm @dev @全体成员 继续');
    draft.restore('先让出方案，再让 @dev 细化');
    draft.selection = const TextSelection.collapsed(offset: 2);
    draft.add(group.members.first);
    expect(draft.text, '先让 @产品经理 · PM 出方案，再让 @dev 细化');
    final span = draft.buildTextSpan(context: tester.element(find.byType(TextField)), withComposing: true);
    expect(span.children!.where((s) => s.style?.backgroundColor != null), hasLength(2));
    final cursor = draft.selection.extentOffset;
    draft.value = draft.value.replaced(TextRange(start: cursor-1,end:cursor),'');
    await tester.pumpAndSettle();
    expect(draft.handles, ['dev']);
    expect(draft.body, '先让 出方案，再让 @dev 细化');
    expect(draft.selection.extentOffset, 3);
    expect(find.byKey(const ValueKey('botgroup-mention-popup')), findsNothing);
  });

  testWidgets('路由去重、行内选人、整块删除、发送失败还原与切群隔离', (tester) async {
    String? sent;
    List<String>? routed;
    Widget screen(BotGroupModel current) => MaterialApp(
      theme: AppThemeFactory.warmCharcoal(),
      home: BotGroupDetailScreen(
        config: auth,
        initialGroup: current,
        fetchTimeline: ({beforeSeq, afterSeq}) async => BotGroupTimelineResponse(
          group: current, messages: const [], latestSeq: 0, hasMore: false,
        ),
        sendMessage: ({required content, mentions, attachments, preferQueue = false}) async {
          sent = content;
          routed = mentions;
          throw const GatewayApiException(message: '拒绝', statusCode: 403);
        },
      ),
    );
    await tester.pumpWidget(screen(group));
    await tester.pumpAndSettle();
    final field = find.byKey(const ValueKey('botgroup-composer-text-field'));
    final draft = tester.widget<TextField>(field).controller! as BotGroupMentionDraft;
    final popup = find.byKey(const ValueKey('botgroup-mention-popup'));
    final close = find.byKey(const ValueKey('remove-mention-pm'));
    Future<void> pick() async {
      await tester.enterText(field, '${draft.text}@');
      await tester.pumpAndSettle();
      await tester.tap(find.text('@pm'));
      await tester.pumpAndSettle();
      expect(close, findsNothing);
      expect(popup, findsNothing);
    }
    await pick();
    await pick();
    expect(draft.handles, ['pm']);
    expect(draft.body, '@产品经理 · PM @产品经理 · PM ');
    draft.clear();
    await tester.pumpAndSettle();
    expect(draft.text, isEmpty);
    await pick();
    await tester.enterText(field, '');
    await tester.pumpAndSettle();
    expect(close, findsNothing);
    await tester.enterText(field, '请 @产品经理 · PM');
    await tester.enterText(field, '请 @产品经理 · P');
    await tester.pumpAndSettle();
    expect(draft.text, '请 ');
    await tester.enterText(field, '@x');
    await tester.enterText(field, '@');
    await tester.pumpAndSettle();
    expect(popup, findsNothing);
    draft.value = const TextEditingValue(text: '@pm', selection: TextSelection.collapsed(offset: 3), composing: TextRange(start: 1, end: 3));
    draft.value = const TextEditingValue(text: '@p', selection: TextSelection.collapsed(offset: 2), composing: TextRange(start: 1, end: 2));
    expect(draft.text, '@p');
    draft.clear();
    await pick();
    await tester.enterText(field, '${draft.text}请联系 @dev');
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('botgroup-send-button')));
    await tester.pumpAndSettle();
    expect(sent, '@产品经理 · PM 请联系 @dev');
    expect(routed, ['pm', 'dev']);
    await tester.tap(find.text('编辑'));
    await tester.pumpAndSettle();
    expect(close, findsNothing);
    expect(draft.body, sent);
    await tester.pumpWidget(screen(BotGroupModel.fromJson({...groupJson, 'id': 'other'})));
    await tester.pumpAndSettle();
    expect(close, findsNothing);
    expect(draft.content, isEmpty);
  });

  testWidgets('点击发送 0ms 乐观上屏 + 180ms 延迟单点 loading + 唤醒回执 + live 衔接 + 13s 防假转圈兜底', (
    tester,
  ) async {
    Completer<BotGroupSendResult>? pendingSendCompleter;
    var liveActivities = <BotGroupLiveActivityModel>[];
    var timelineMessages = <BotGroupMessageModel>[];
    var latestSeq = 0;

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: BotGroupDetailScreen(
          config: auth,
          initialGroup: group,
          fetchTimeline: ({beforeSeq, afterSeq}) async =>
              BotGroupTimelineResponse(
                group: group,
                messages: timelineMessages,
                latestSeq: latestSeq,
                hasMore: false,
                liveActivities: liveActivities,
              ),
          sendMessage: ({
            required content,
            mentions,
            attachments,
            preferQueue = false,
          }) {
            return pendingSendCompleter!.future;
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    // 1. 输入并点击发送 -> 0ms 乐观气泡上屏；发送按钮保持禁用静态箭头；无过渡胶囊；纯文本 0ms 暂不显圈
    pendingSendCompleter = Completer<BotGroupSendResult>();
    await tester.enterText(
      find.byKey(const ValueKey('botgroup-composer-text-field')),
      '请 @pm 跟进发送反馈体验',
    );
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('botgroup-send-button')));
    await tester.pump();

    expect(
      find.textContaining('跟进发送反馈体验', findRichText: true),
      findsOneWidget,
    );
    final disabledBtn = tester.widget<FilledButton>(
      find.byKey(const ValueKey('botgroup-send-button')),
    );
    expect(disabledBtn.onPressed, isNull);
    expect(find.byKey(const ValueKey('botgroup-send-spinner')), findsNothing);
    expect(find.byKey(const ValueKey('botgroup-dispatch-capsule')), findsNothing);
    expect(find.text('正在发送并路由给群成员…'), findsNothing);
    expect(find.text('发送中…'), findsNothing);
    expect(find.byType(CircularProgressIndicator), findsNothing);

    // 超过 180ms 仍未落盘 -> 仅气泡下方显现 1 个 loading
    await tester.pump(const Duration(milliseconds: 180));
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.text('发送中…'), findsOneWidget);
    expect(find.byKey(const ValueKey('botgroup-pending-spinner')), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    expect(find.byKey(const ValueKey('botgroup-send-spinner')), findsNothing);
    expect(find.byKey(const ValueKey('botgroup-dispatch-capsule')), findsNothing);

    // 2. 服务端返回落盘消息与 routedBotIds -> 切为“已派发，正在唤醒 产品经理 · PM…”
    final persistedMsg = BotGroupMessageModel.fromJson({
      'seq': 1,
      'id': 'msg-1',
      'groupId': 'group-send-test',
      'senderType': 'user',
      'senderName': '管理员',
      'kind': 'chat',
      'mentions': ['pm'],
      'content': '请 @pm 跟进发送反馈体验',
      'createdAt': '2026-12-07T08:00:00.000Z',
    });
    timelineMessages = [persistedMsg];
    latestSeq = 1;
    pendingSendCompleter.complete(
      BotGroupSendResult(
        userMessage: persistedMsg,
        routedBotIds: const ['bot-pm'],
        routeReason: 'mention',
      ),
    );
    await tester.pump();
    await tester.pump();

    expect(find.text('发送中…'), findsNothing);
    expect(find.byKey(const ValueKey('botgroup-dispatch-capsule')), findsOneWidget);
    expect(find.text('已派发，正在唤醒 产品经理 · PM…'), findsOneWidget);
    expect(find.byKey(const ValueKey('botgroup-dispatch-spinner')), findsOneWidget);

    // 3. 超过 13s 仍无 live 状态 -> 自动止转并展示“点此刷新”防假转圈兜底
    await tester.pump(const Duration(seconds: 13));
    expect(find.byKey(const ValueKey('botgroup-dispatch-spinner')), findsNothing);
    expect(find.textContaining('点此刷新'), findsOneWidget);
    expect(find.text('刷新'), findsOneWidget);

    // 4. 点击刷新并收到 liveActivities -> 自动消隐过渡胶囊并平滑切为 BotGroupLiveCapsuleBar
    liveActivities = [
      BotGroupLiveActivityModel.fromJson({
        'botId': 'bot-pm',
        'botName': '产品经理 · PM',
        'status': 'running',
        'label': '正在整理方案',
      }),
    ];
    await tester.tap(find.text('刷新'));
    await tester.pump();
    await tester.pump();

    expect(find.byKey(const ValueKey('botgroup-dispatch-capsule')), findsNothing);
    expect(find.byKey(const ValueKey('botgroup-live-capsule')), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
  });

  testWidgets('超时先确认再支持原地重试成功上屏', (tester) async {
    Completer<BotGroupSendResult>? pendingSendCompleter;
    var sendCallCount = 0;
    var timelineMessages = <BotGroupMessageModel>[];
    var latestSeq = 0;

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: BotGroupDetailScreen(
          config: auth,
          initialGroup: group,
          fetchTimeline: ({beforeSeq, afterSeq}) async =>
              BotGroupTimelineResponse(
                group: group,
                messages: timelineMessages,
                latestSeq: latestSeq,
                hasMore: false,
              ),
          sendMessage: ({
            required content,
            mentions,
            attachments,
            preferQueue = false,
          }) {
            sendCallCount += 1;
            return pendingSendCompleter!.future;
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    // 首次发送失败
    pendingSendCompleter = Completer<BotGroupSendResult>();
    await tester.enterText(
      find.byKey(const ValueKey('botgroup-composer-text-field')),
      '重试验证需求文本',
    );
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('botgroup-send-button')));
    await tester.pump();

    pendingSendCompleter.completeError(TimeoutException('网络连接超时'));
    await tester.pump();
    await tester.pump();

    expect(find.textContaining('发送失败'), findsNothing);
    expect(find.text('发送结果确认中…'), findsOneWidget);
    await tester.pump(const Duration(seconds: 2));
    await tester.pump(const Duration(seconds: 3));
    await tester.pump();
    expect(find.text('暂未确认送达，点此重试'), findsOneWidget);
    expect(find.text('重试验证需求文本'), findsOneWidget);

    // 点击“重试”成功上屏
    final persisted = BotGroupMessageModel.fromJson({
      'seq': 2,
      'id': 'msg-2',
      'groupId': 'group-send-test',
      'senderType': 'user',
      'senderName': '管理员',
      'kind': 'chat',
      'content': '重试验证需求文本',
      'createdAt': '2026-12-07T08:01:00.000Z',
    });
    timelineMessages = [persisted];
    latestSeq = 2;
    pendingSendCompleter = Completer<BotGroupSendResult>();
    await tester.tap(find.text('暂未确认送达，点此重试'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 180));
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.text('发送中…'), findsOneWidget);
    expect(find.byKey(const ValueKey('botgroup-pending-spinner')), findsOneWidget);

    pendingSendCompleter.complete(
      BotGroupSendResult(userMessage: persisted),
    );
    await tester.pump();
    await tester.pump();

    expect(sendCallCount, 2);
    expect(find.textContaining('发送失败'), findsNothing);
    expect(find.text('重试验证需求文本'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
  });

  testWidgets('BotGroupMentionPill 行内胶囊严格维持 19dp 紧凑高度', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: Scaffold(
          body: Center(
            child: BotGroupMentionPill(
              member: group.members.first,
            ),
          ),
        ),
      ),
    );

    final size = tester.getSize(find.byType(BotGroupMentionPill));
    expect(size.height, 19.0);
  });

  testWidgets('暗色主题下群输入有内容时发送按钮前景色与主色保持高对比度，且群更多操作显示连接状态徽标', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmCharcoal(),
        home: BotGroupDetailScreen(
          config: auth,
          initialGroup: group,
          titleAccessory: const GatewayConnectionPathBadge(
            snapshot: GatewayConnectionPathSnapshot(
              kind: GatewayConnectionPathKind.p2pDirect,
              baseUrl: 'http://127.0.0.1:54321',
            ),
            p2pTunnel: P2pTunnelSnapshot(
              state: P2pTunnelState.connected,
              localProxyBaseUrl: 'http://127.0.0.1:54321',
              localPort: 54321,
            ),
            namespaceName: '测试空间',
            onOpenDiagnostics: _noop,
            iconOnly: true,
          ),
          fetchTimeline: ({beforeSeq, afterSeq}) async =>
              BotGroupTimelineResponse(
                group: group,
                messages: const [],
                latestSeq: 0,
                hasMore: false,
                liveActivities: const [],
              ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const ValueKey('botgroup-composer-text-field')),
      '检查暗色发送按钮对比度',
    );
    await tester.pump();

    final btn = tester.widget<FilledButton>(
      find.byKey(const ValueKey('botgroup-send-button')),
    );
    final tokens = AppThemeFactory.warmCharcoal().extension<AppThemeTokens>()!;
    expect(
      btn.style?.backgroundColor?.resolve(<WidgetState>{}),
      tokens.primary,
    );
    expect(
      btn.style?.foregroundColor?.resolve(<WidgetState>{}),
      tokens.onDarkAction,
    );
    expect(
      btn.style?.foregroundColor?.resolve(<WidgetState>{}),
      isNot(Colors.white),
    );

    await tester.tap(find.byKey(const ValueKey('botgroup-more-button')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('gateway-p2p-path-badge')), findsOneWidget);
    expect(find.text('P2P'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
  });

  testWidgets('并发 live 活动期间发送纯文本仅显静态「发送中…」且保持底部 live 胶囊不闪跳', (
    tester,
  ) async {
    Completer<BotGroupSendResult>? pendingSendCompleter;
    final liveActivities = <BotGroupLiveActivityModel>[
      BotGroupLiveActivityModel.fromJson({
        'botId': 'bot-pm',
        'botName': '产品经理 · PM',
        'status': 'running',
        'label': '正在评审交互方案',
      }),
    ];
    var timelineMessages = <BotGroupMessageModel>[];
    var latestSeq = 0;

    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: BotGroupDetailScreen(
          config: auth,
          initialGroup: group,
          fetchTimeline: ({beforeSeq, afterSeq}) async =>
              BotGroupTimelineResponse(
                group: group,
                messages: timelineMessages,
                latestSeq: latestSeq,
                hasMore: false,
                liveActivities: liveActivities,
              ),
          sendMessage: ({
            required content,
            mentions,
            attachments,
            preferQueue = false,
          }) {
            return pendingSendCompleter!.future;
          },
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('botgroup-live-capsule')), findsOneWidget);

    pendingSendCompleter = Completer<BotGroupSendResult>();
    await tester.enterText(
      find.byKey(const ValueKey('botgroup-composer-text-field')),
      '并发期间插话追问',
    );
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('botgroup-send-button')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 220));

    expect(find.byKey(const ValueKey('botgroup-live-capsule')), findsOneWidget);
    expect(find.byKey(const ValueKey('botgroup-dispatch-capsule')), findsNothing);
    expect(find.byKey(const ValueKey('botgroup-send-spinner')), findsNothing);
    expect(find.text('发送中…'), findsOneWidget);
    expect(find.byKey(const ValueKey('botgroup-pending-spinner')), findsNothing);

    final persisted = BotGroupMessageModel.fromJson({
      'seq': 3,
      'id': 'msg-3',
      'groupId': 'group-send-test',
      'senderType': 'user',
      'senderName': '管理员',
      'kind': 'chat',
      'content': '并发期间插话追问',
      'createdAt': '2026-12-07T08:02:00.000Z',
    });
    timelineMessages = [persisted];
    latestSeq = 3;
    pendingSendCompleter.complete(
      BotGroupSendResult(
        userMessage: persisted,
        routedBotIds: const ['bot-pm'],
      ),
    );
    await tester.pump();
    await tester.pump();

    expect(find.text('发送中…'), findsNothing);
    expect(find.byKey(const ValueKey('botgroup-live-capsule')), findsOneWidget);
    expect(find.byKey(const ValueKey('botgroup-dispatch-capsule')), findsNothing);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
  });

  testWidgets('BotGroupPendingUserMessageCard 附件上传 0ms 立即显圈（含并发 live 场景）', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: AppThemeFactory.warmPaper(),
        home: Scaffold(
          body: BotGroupPendingUserMessageCard(
            localId: 'att-1',
            senderName: '管理员',
            content: '附带截图',
            createdAt: '2026-12-07T08:03:00.000Z',
            members: group.members,
            attachmentNames: const ['screenshot.png'],
            uploadingAttachments: true,
            hasLiveActivities: true,
          ),
        ),
      ),
    );

    expect(find.text('正在上传附件…'), findsOneWidget);
    expect(find.byKey(const ValueKey('botgroup-pending-spinner')), findsOneWidget);
  });
}

void _noop() {}
