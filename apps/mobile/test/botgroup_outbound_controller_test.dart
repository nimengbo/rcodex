import 'package:rcodex_protocol/services/gateway_api_exception.dart';
import 'dart:async';
import 'package:remote_vibecoding_mobile/models/session_attachment.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/features/botgroups/state/botgroup_conversation.dart';
import 'package:remote_vibecoding_mobile/features/botgroups/state/botgroup_outbound_controller.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';
import 'package:remote_vibecoding_mobile/services/app_media_picker_service.dart';

void main() {
  testWidgets('失败可编辑或丢弃，重试只发一次，派发超时可恢复，切群丢弃迟到回执', (tester) async {
    var active = true;
    final chat = BotGroupConversation(
      BotGroupModel.fromJson({'id': 'g'}),
      () => active,
    );
    var draft = 'old';
    var sent = 0;
    var syncs = 0;
    var reject = true;
    var gate = Completer<BotGroupSendResult>();
    final c = BotGroupOutboundController(
      chat: chat,
      pick: (_, _) async => [
        const PickedFileItem(fileName: 'x', sizeBytes: 2, path: '/x'),
      ],
      limitToast: (_) {},
      errorToast: fail,
      hasActivities: () => false,
      socketConnected: () => false,
      sync: () async {
        syncs++;
      },
      scroll: () {},
      follow: () {},
      onSent: () {},
      saveCache: () {},
      readDraft: () => (
        content: draft,
        handles: <String>[],
        composing: false,
        canSteer: false,
      ),
      clearDraft: () => draft = '',
      restore: (v) => draft = v,
      upload: (_) async => [],
      send: (item, files) async {
        sent++;
        if (reject) throw const GatewayApiException(message: '拒绝',statusCode: 403);
        return gate.future;
      },
    );
    await c.pickAttachments(SessionAddAction.files);
    expect(c.pendingAttachments, hasLength(1));
    await c.sendMessage();
    expect(c.pendingOutbound.single.failed, isTrue);
    draft = 'next';
    c.editFailedOutbound(c.pendingOutbound.single.localId);
    expect(draft, 'old\nnext');
    expect(c.pendingAttachments, hasLength(1));
    c.removeAttachment(0);
    await c.sendMessage();
    active = false;
    c.dismissFailedOutbound(c.pendingOutbound.single.localId);
    expect(c.pendingOutbound.single.failed, isTrue);
    active = true;
    c.dismissFailedOutbound(c.pendingOutbound.single.localId);
    expect(c.pendingOutbound, isEmpty);
    draft = 'retry';
    await c.sendMessage();
    reject = false;
    final id = c.pendingOutbound.single.localId;
    final retry = c.retryPendingOutbound(id);
    await c.retryPendingOutbound(id);
    expect(sent, 4);
    gate.complete(const BotGroupSendResult(routedBotIds: ['bot']));
    await retry;
    expect(c.pendingOutbound, isEmpty);
    expect(c.dispatchHandoff?.timedOut, isFalse);
    await tester.pump(const Duration(seconds: 13));
    expect(c.dispatchHandoff?.timedOut, isTrue);
    expect(syncs, 2);
    gate = Completer<BotGroupSendResult>();
    draft = 'late';
    final lateSend = c.sendMessage();
    active = false;
    gate.complete(
      BotGroupSendResult.fromJson({
        'userMessage': {'seq': 10},
      }),
    );
    await lateSend;
    expect(chat.latestSeq, 0);
    c.dispose();
    await tester.pump(const Duration(seconds: 14));
    expect(syncs, 2);
  });

  test('待拍板补充回复绑定支持覆盖、空模板延迟解绑、手动取消、发送携带与失败重编恢复', () async {
    final chat = BotGroupConversation(
      BotGroupModel.fromJson({'id': 'g-ask'}),
      () => true,
    );
    var draft = '';
    final capturedTargets = <PendingAskReplyTarget?>[];
    var shouldFail = true;
    final c = BotGroupOutboundController(
      chat: chat,
      pick: (_, _) async => const [],
      limitToast: (_) {},
      errorToast: fail,
      hasActivities: () => false,
      socketConnected: () => true,
      sync: () async {},
      scroll: () {},
      follow: () {},
      onSent: () {},
      saveCache: () {},
      readDraft: () => (
        content: draft,
        handles: const [],
        composing: false,
        canSteer: false,
      ),
      clearDraft: () => draft = '',
      restore: (v) => draft = v,
      upload: (_) async => const [],
      send: (item, _) async {
        capturedTargets.add(item.replyTarget);
        if (shouldFail) throw const GatewayApiException(message: '拒绝',statusCode: 400);
        return BotGroupSendResult.fromJson({
          'userMessage': {
            'seq': 20,
            'groupId': 'g-ask',
            'senderType': 'user',
            'kind': 'chat',
            'content': item.content,
            'meta': {
              if (item.replyTarget != null)
                'replyToAskSeq': item.replyTarget!.seq,
            },
          },
        });
      },
    );

    const askA = PendingAskReplyTarget(seq: 10, id: 'm-10', senderName: '前端');
    const askB = PendingAskReplyTarget(seq: 12, id: 'm-12', senderName: '后端');

    // 空模板绑定不会立刻被空草稿解绑，输入后再清空才会自动解绑
    c.bindPendingAskReply(askA, draftHasText: false);
    c.syncPendingAskReplyWithDraft('');
    expect(c.pendingAskReply?.seq, 10);
    c.syncPendingAskReplyWithDraft('补充 A');
    c.syncPendingAskReplyWithDraft('   ');
    expect(c.pendingAskReply, isNull);

    // 切换卡片 B 覆盖卡片 A，手动取消解绑保留草稿
    draft = '选择方案 1：A\n';
    c.bindPendingAskReply(askA, draftHasText: true);
    draft = '选择方案 2：B\n';
    c.bindPendingAskReply(askB, draftHasText: true);
    expect(c.pendingAskReply?.seq, 12);
    c.clearPendingAskReply();
    expect(c.pendingAskReply, isNull);
    expect(draft, '选择方案 2：B\n');

    // 重新绑定后发送失败 -> 重编恢复绑定 -> 再次发送成功并携带 target 且清除绑定
    c.bindPendingAskReply(askB, draftHasText: true);
    await c.sendMessage();
    expect(c.pendingAskReply, isNull);
    expect(capturedTargets.last?.seq, 12);
    expect(capturedTargets.last?.id, 'm-12');
    expect(c.pendingOutbound.single.failed, isTrue);

    c.editFailedOutbound(c.pendingOutbound.single.localId);
    expect(c.pendingAskReply?.seq, 12);
    expect(c.pendingAskReply?.id, 'm-12');

    shouldFail = false;
    await c.sendMessage();
    expect(c.pendingAskReply, isNull);
    expect(capturedTargets.last?.seq, 12);
    expect(capturedTargets.last?.id, 'm-12');
    c.dispose();
  });
}
