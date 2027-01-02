import '../../../models/botgroup.dart';
import 'botgroup_ask_user_state.dart';

/// 每次切群重新创建。增量同步、普通发送和拍板共用同一份消息与游标。
class BotGroupConversation {
  BotGroupConversation(this.group, this.isCurrent);
  final bool Function() isCurrent;
  BotGroupModel mergeInitialGroup(BotGroupModel initial, BotGroupModel cached) {
    if (initial.members.isNotEmpty) {
      return initial;
    }
    return BotGroupModel(
      id: initial.id,
      name: initial.name,
      description: initial.description,
      workspacePath: initial.workspacePath ?? cached.workspacePath,
      worktreeMode: initial.worktreeMode,
      enabled: initial.enabled,
      members: cached.members,
      orchestration: initial.orchestration,
      stats: initial.stats.latestSeq >= cached.stats.latestSeq
          ? initial.stats
          : cached.stats,
      scheduleSummary: initial.scheduleSummary ?? cached.scheduleSummary,
      diversityHint: initial.diversityHint ?? cached.diversityHint,
      createdAt: initial.createdAt ?? cached.createdAt,
      updatedAt: initial.updatedAt ?? cached.updatedAt,
    );
  }

  BotGroupModel group;
  int pauseVersion = 0;
  bool pauseConflict = false;
  String? dismissedPauseId, resumingId, failedId;
  BotGroupPauseState? visiblePause({
    required bool live,
    required bool pending,
  }) {
    final stats = group.stats, p = stats.pauseState;
    if (live ||
        pending ||
        stats.pendingAskCount > 0 ||
        stats.pendingAsk ||
        p == null ||
        p.id == dismissedPauseId) {
      return null;
    }
    return p;
  }

  void applyPause(Object? value) {
    pauseVersion++;
    final next = BotGroupPauseState.parse(value);
    group = group.copyWithStats(
      group.stats.copyWith(pauseState: next, clearPause: next == null),
    );
  }

  // 请求发出后收到实时停摆事件时，仅合并快照的其他字段。
  void applyTimeline(BotGroupModel next, int version) {
    final pause = group.stats.pauseState;
    group = version == pauseVersion
        ? next
        : next.copyWithStats(
            next.stats.copyWith(pauseState: pause, clearPause: pause == null),
          );
  }

  List<BotGroupMessageModel> _messages = const [];
  List<BotGroupMessageModel> get messages => _messages;
  void Function(List<BotGroupMessageModel>)? onMessages;
  set messages(List<BotGroupMessageModel> value) {
    _messages = value;
    onMessages?.call(value);
  }

  int latestSeq = 0;
  int? focusedPendingAskSeq;
  void append(BotGroupMessageModel? persisted) {
    if (persisted != null) {
      final exists = messages.any((m) => m.seq == persisted.seq);
      if (!exists) {
        messages = [...messages, persisted]
          ..sort((a, b) => a.seq.compareTo(b.seq));
      }
      if (persisted.seq > latestSeq) {
        latestSeq = persisted.seq;
      }
    }
  }

  int? lastUserMessageSeq() {
    int? maxSeq;
    for (final msg in messages) {
      if (msg.senderType == 'user' && msg.kind == 'chat') {
        if (maxSeq == null || msg.seq > maxSeq) maxSeq = msg.seq;
      }
    }
    return maxSeq;
  }

  List<BotGroupPendingAskItem> resolvePendingAsks() {
    return mergeBotGroupPendingAsks(
      statsPendingAsks: group.stats.hasPendingAsksField
          ? group.stats.pendingAsks
          : null,
      statsLatestSeq: group.stats.latestSeq,
      messages: messages,
      lastUserMessageSeq: lastUserMessageSeq(),
    );
  }

  // 普通发送、回填和快捷回复共用回执，避免等下一次轮询才能更新定位条。
  void applyAskReceipt(BotGroupSendResult result, {int? targetSeq}) {
    final reply = result.userMessage;
    final targets = <int>{
      ?targetSeq,
      if (reply != null) ...botGroupReplyTargets(reply),
    };
    if (reply != null && targets.isNotEmpty) {
      messages = settleBotGroupAskCards(messages, reply);
    }
    if (result.pendingAsks == null && targets.isEmpty) return;
    final items =
        result.pendingAsks ??
        resolvePendingAsks()
            .where((item) => !targets.contains(item.seq))
            .toList();
    final question =
        result.pendingAskQuestion ??
        (items.isEmpty ? null : items.last.question);
    group = group.copyWithStats(
      group.stats.copyWith(
        pendingAsk: result.pendingAsk ?? items.isNotEmpty,
        pendingAskCount: result.pendingAskCount ?? items.length,
        pendingAskQuestion: question,
        clearPendingAskQuestion: question == null,
        pendingAsks: items,
        hasPendingAsksField:
            result.pendingAsks != null || group.stats.hasPendingAsksField,
      ),
    );
    focusedPendingAskSeq = resolveNextFocusedPendingAskSeq(
      items: resolvePendingAsks(),
      currentFocusedSeq: focusedPendingAskSeq,
    );
  }
}
