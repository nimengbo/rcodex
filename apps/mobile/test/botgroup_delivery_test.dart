import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:remote_vibecoding_mobile/features/botgroups/state/botgroup_conversation.dart';
import 'package:remote_vibecoding_mobile/features/botgroups/state/botgroup_outbound_controller.dart';
import 'package:remote_vibecoding_mobile/models/botgroup.dart';

void main() {
  late BotGroupConversation chat;
  late BotGroupOutboundController controller;
  late Future<BotGroupSendResult> Function() submit;
  late void Function() pull;
  late List<String> ids;
  late int sent, syncs;
  void receive(String? id) {
    chat.messages = [
      ...chat.messages,
      BotGroupMessageModel.fromJson({
        'groupId': 'g',
        'seq': chat.messages.length + 1,
        'senderType': 'user',
        'kind': 'chat',
        'content': '相同',
        'meta': {'clientMessageId': id},
      }),
    ];
  }

  setUp(() {
    sent = syncs = 0;
    ids = [];
    chat = BotGroupConversation(
      BotGroupModel.fromJson({'id': 'g'}),
      () => true,
    );
    submit = () async => throw TimeoutException('timeout');
    pull = () {};
    controller = BotGroupOutboundController(
      chat: chat,
      pick: (_, _) async => [],
      limitToast: (_) {},
      errorToast: fail,
      hasActivities: () => false,
      socketConnected: () => true,
      sync: () async {
        syncs++;
        pull();
      },
      scroll: () {},
      follow: () {},
      onSent: () {
        sent++;
      },
      saveCache: () {},
      readDraft: () => (
        content: '相同',
        handles: <String>[],
        composing: false,
        canSteer: false,
      ),
      clearDraft: () {},
      restore: (_) {},
      upload: (_) async => [],
      send: (item, _) {
        ids.add(item.clientMessageId);
        return submit();
      },
    );
  });

  testWidgets('首次同步只消除精确匹配的用户气泡', (t) async {
    pull = () => receive(ids.single);
    await controller.sendMessage();
    expect(syncs, 1);
    expect(sent, 1);
    expect(controller.pendingOutbound, isEmpty);
    controller.dispose();
  });

  testWidgets('同文不同ID、迟到回执、有界拉取与重试复用', (t) async {
    await controller.sendMessage();
    await controller.sendMessage();
    expect(ids.toSet(), hasLength(2));
    expect(ids.first, matches(RegExp(r'^[A-Za-z0-9._:-]{8,128}$')));
    receive(null);
    expect(controller.pendingOutbound, hasLength(2));
    receive(ids.first);
    expect(controller.pendingOutbound.single.clientMessageId, ids[1]);
    await t.pump(const Duration(seconds: 2));
    await t.pump(const Duration(seconds: 3));
    expect(syncs, 4);
    final pending = controller.pendingOutbound.single;
    expect(pending.status, OutboundStatus.unconfirmed);
    expect(pending.failed, isFalse);
    submit = () async => const BotGroupSendResult();
    await controller.retryPendingOutbound(pending.localId);
    expect(ids.last, ids[1]);
    expect(sent, 2);
    expect(controller.pendingOutbound, isEmpty);
    controller.dispose();
  });

  testWidgets('实时回执先到，迟到超时不能复活气泡，销毁后停止补拉', (t) async {
    final gate = Completer<BotGroupSendResult>();
    submit = () => gate.future;
    final send = controller.sendMessage();
    receive(ids.single);
    expect(controller.pendingOutbound, isEmpty);
    gate.completeError(TimeoutException('timeout'));
    await send;
    expect(sent, 1);
    expect(syncs, 0);
    submit = () async => throw TimeoutException('timeout');
    await controller.sendMessage();
    controller.dispose();
    await t.pump(const Duration(seconds: 20));
    expect(syncs, 1);
    expect(chat.onMessages, isNull);
  });

  testWidgets('14.8秒慢路由后正常送达', (t) async {
    submit = () => Future.delayed(
      const Duration(milliseconds: 14800),
      () => const BotGroupSendResult(),
    );
    final sending = controller.sendMessage();
    await t.pump(const Duration(seconds: 12));
    expect(controller.pendingOutbound.single.status, OutboundStatus.sending);
    await t.pump(const Duration(milliseconds: 2800));
    await sending;
    expect(sent, 1);
    expect(controller.pendingOutbound, isEmpty);
    controller.dispose();
  });
}
