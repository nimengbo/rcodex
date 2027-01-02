part of 'botgroup_outbound_controller.dart';

String _newMessageId() {
  final random = Random.secure();
  final suffix = List.generate(
    16,
    (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
  ).join();
  return 'cmsg_$suffix';
}

extension on BotGroupOutboundController {
  // WS 增量和全量刷新都走会话消息入口。仅核对当前群的用户消息，不比较正文。
  void _reconcile(List<BotGroupMessageModel> messages) {
    if (!_active || pendingOutbound.isEmpty) return;
    final pending = {for (final item in pendingOutbound) item.clientMessageId};
    final matched = <String>{};
    for (final message in messages.reversed) {
      final id = message.clientMessageId;
      if (id == null || !pending.contains(id) || message.senderType != 'user') {
        continue;
      }
      if (message.groupId.isNotEmpty && message.groupId != chat.group.id) {
        continue;
      }
      matched.add(id);
      if (matched.length == pending.length) break;
    }
    if (matched.isEmpty) return;
    _change(() {
      pendingOutbound = pendingOutbound
          .where((e) => !matched.contains(e.clientMessageId))
          .toList(growable: false);
      for (final id in matched) {
        _checks.remove(id)?.cancel();
        onSent();
      }
    });
    scroll();
  }

  void _confirm(String id) {
    void status(OutboundStatus next) => _change(
      () => _updatePendingOutbound(
        id,
        (item) => item.copyWith(status: next, uploadingAttachments: false),
      ),
    );
    status(OutboundStatus.confirming);

    // 只读补拉，不自动重发。最后一次请求挂起时也要释放手动重试入口。
    void check(int attempt) {
      if (!_active) return;
      void finish() {
        _checks.remove(id)?.cancel();
        status(OutboundStatus.unconfirmed);
      }

      final last = attempt == 2;
      final timer = Timer(
        Duration(seconds: const [2, 3, 12][attempt]),
        last ? finish : () => check(attempt + 1),
      );
      _checks[id] = timer;
      unawaited(() async {
        try {
          await sync();
        } catch (_) {
          // 拉取失败不能证明消息被拒绝，继续等待下一次同步或用户重试。
        }
        if (!_active || !identical(timer, _checks[id])) return;
        _reconcile(chat.messages);
        if (last && identical(timer, _checks[id])) finish();
      }());
    }

    check(0);
  }
}
