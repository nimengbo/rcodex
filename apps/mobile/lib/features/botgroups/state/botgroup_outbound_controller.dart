import 'package:rcodex_protocol/models/message_quote_ref.dart';
import 'dart:async';
import 'dart:math';
import 'package:rcodex_protocol/services/gateway_api_exception.dart';
import 'package:flutter/foundation.dart';
import '../../../models/botgroup.dart';
import 'botgroup_conversation.dart';
import '../../../models/session_attachment.dart';
import '../../../services/app_media_picker_service.dart';

import 'botgroup_outbound_models.dart';
export 'botgroup_outbound_models.dart';

part 'botgroup_outbound_confirmation.dart';

class BotGroupOutboundController extends ChangeNotifier {
  BotGroupOutboundController({
    required this.chat,
    required this.pick,
    required this.limitToast,
    required this.errorToast,
    required this.hasActivities,
    required this.socketConnected,
    required this.sync,
    required this.scroll,
    required this.follow,
    required this.onSent,
    required this.saveCache,
    required this.readDraft,
    required this.clearDraft,
    required this.restore,
    required this.upload,
    required this.send,
  }) {
    chat.onMessages = _reconcile;
  }
  final _checks = <String, Timer>{};

  final BotGroupConversation chat;
  final Future<List<PickedFileItem>> Function(int, SessionAddAction) pick;
  final ValueChanged<int> limitToast;
  final ValueChanged<String> errorToast;
  final bool Function() hasActivities;
  final bool Function() socketConnected;
  final Future<void> Function() sync;
  final VoidCallback scroll;
  final VoidCallback follow;
  final VoidCallback onSent;
  final VoidCallback saveCache;
  final ({String content, List<String> handles, bool composing, bool canSteer})
  Function()
  readDraft;
  final VoidCallback clearDraft;
  final ValueChanged<String> restore;
  final Future<List<SessionAttachmentModel>> Function(
    List<PendingSessionAttachmentModel>,
  )
  upload;
  final Future<BotGroupSendResult> Function(
    PendingOutboundMessage,
    List<SessionAttachmentModel>,
  )
  send;

  bool _disposed = false;
  bool get _active => !_disposed && chat.isCurrent();
  void _change(VoidCallback update) {
    if (!_active) return;
    final previous = pendingOutbound;
    final busy = sending;
    update();
    if (!identical(previous, pendingOutbound) || busy != sending) {
      feedRevision.value++;
    }
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    chat.onMessages = null;
    for (final timer in _checks.values) {
      timer.cancel();
    }
    _checks.clear();
    clearDispatchHandoffTimers();
    feedRevision.dispose();
    super.dispose();
  }

  final feedRevision = ValueNotifier<int>(0);
  bool sending = false;
  bool pickingAttachment = false;
  bool preferQueue = false;
  PendingAskReplyTarget? pendingAskReply;
  MessageQuoteRef? activeQuote;
  bool _pendingAskHadNonEmptyDraft = false;
  List<PendingSessionAttachmentModel> pendingAttachments = const [];
  List<PendingOutboundMessage> pendingOutbound = const [];
  DispatchHandoffState? dispatchHandoff;
  Timer? _dispatchTimeoutTimer;
  Timer? _dispatchCatchUpTimer;

  final _retrying = <String>{};
  void setPreferQueue(bool value) => _change(() => preferQueue = value);

  void setActiveQuote(MessageQuoteRef quote) {
    _change(() => activeQuote = quote);
  }

  void clearActiveQuote() {
    if (activeQuote == null) return;
    _change(() => activeQuote = null);
  }

  /// 绑定或覆盖待补充回复的拍板卡片目标；空模板回填时延迟到用户清空非空文本后再解绑。
  void bindPendingAskReply(
    PendingAskReplyTarget target, {
    required bool draftHasText,
  }) {
    _change(() {
      pendingAskReply = target;
      _pendingAskHadNonEmptyDraft = draftHasText;
    });
  }

  /// 手动解除待回复拍板卡片绑定（保留输入框草稿内容）。
  void clearPendingAskReply() {
    if (pendingAskReply == null && !_pendingAskHadNonEmptyDraft) return;
    _change(() {
      pendingAskReply = null;
      _pendingAskHadNonEmptyDraft = false;
    });
  }

  /// 随草稿变化同步绑定状态：仅当草稿由非空被清空时自动解绑。
  void syncPendingAskReplyWithDraft(String text) {
    if (pendingAskReply == null) return;
    if (text.trim().isNotEmpty) {
      _pendingAskHadNonEmptyDraft = true;
    } else if (_pendingAskHadNonEmptyDraft) {
      clearPendingAskReply();
    }
  }
  void removeAttachment(int index) {
    if (index < 0 || index >= pendingAttachments.length) return;
    _change(
      () => pendingAttachments = [...pendingAttachments]..removeAt(index),
    );
  }

  Future<void> pickAttachments(SessionAddAction action) async {
    if (!_active || pickingAttachment || sending) return;
    final remaining = kMaxSessionAttachments - pendingAttachments.length;
    if (remaining <= 0) {
      limitToast(0);
      return;
    }
    _change(() => pickingAttachment = true);
    try {
      final files = await pick(remaining, action);
      if (!_active || files.isEmpty) return;
      final slots = kMaxSessionAttachments - pendingAttachments.length;
      final next = [...pendingAttachments];
      var totalBytes = next.fold<int>(0, (sum, item) => sum + item.size);
      for (final file in files.take(slots)) {
        if (file.sizeBytes > kMaxSingleAttachmentBytes) {
          errorToast('附件不能超过 20 MB');
          continue;
        }
        if (totalBytes + file.sizeBytes > kMaxTotalTurnAttachmentBytes) {
          errorToast('单轮附件总大小不能超过 100 MB');
          continue;
        }
        final path = file.path;
        if (path == null || path.isEmpty) {
          errorToast('无法读取所选文件');
          continue;
        }
        totalBytes += file.sizeBytes;
        next.add(
          PendingSessionAttachmentModel(
            name: file.fileName,
            path: path,
            size: file.sizeBytes,
          ),
        );
      }
      _change(() => pendingAttachments = next);
      if (files.length > slots) {
        limitToast(slots);
      }
    } catch (error) {
      if (!_active) return;
      errorToast(error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (_active) _change(() => pickingAttachment = false);
    }
  }

  void clearDispatchHandoffTimers() {
    _dispatchTimeoutTimer?.cancel();
    _dispatchTimeoutTimer = null;
    _dispatchCatchUpTimer?.cancel();
    _dispatchCatchUpTimer = null;
  }

  bool shouldClearDispatchHandoff(
    List<BotGroupMessageModel> messages,
    List<BotGroupLiveActivityModel> liveActivities,
  ) {
    final handoff = dispatchHandoff;
    if (handoff == null) return false;
    if (liveActivities.isNotEmpty) return true;
    for (var i = messages.length - 1; i >= 0; i -= 1) {
      final msg = messages[i];
      if (msg.seq <= handoff.sourceSeq) break;
      if (msg.senderType == 'bot') {
        return true;
      }
    }
    return false;
  }

  List<String> _resolveBotDisplayNames(List<String> botIds) {
    if (botIds.isEmpty) return const [];
    final byId = {for (final m in chat.group.members) m.botId: m.displayName};
    return [
      for (final id in botIds)
        if ((byId[id] ?? '').trim().isNotEmpty) byId[id]!.trim(),
    ];
  }

  void startDispatchHandoff(BotGroupSendResult sendRes) {
    if (!_active) return;
    clearDispatchHandoffTimers();
    if (hasActivities() || sendRes.routedBotIds.isEmpty) {
      dispatchHandoff = null;
      return;
    }
    final userMsg = sendRes.userMessage;
    final sourceSeq = userMsg?.seq ?? chat.latestSeq;
    final deferredSet = {
      ...?userMsg?.busyDeferredBotIds,
      ...?userMsg?.steerFallbackBotIds,
    };
    final allDeferred =
        sendRes.routedBotIds.isNotEmpty &&
        sendRes.routedBotIds.every(deferredSet.contains) &&
        sendRes.steeredBotIds.isEmpty;

    dispatchHandoff = DispatchHandoffState(
      sourceSeq: sourceSeq,
      targetNames: _resolveBotDisplayNames(sendRes.routedBotIds),
      allDeferred: allDeferred,
    );

    if (allDeferred) {
      // 全部目标已排入队列且无在途胶囊时，短时提示后自收起，不空转。
      _dispatchTimeoutTimer = Timer(const Duration(seconds: 4), () {
        if (!_active || dispatchHandoff == null) return;
        _change(() => dispatchHandoff = null);
      });
      return;
    }

    // 13s 防假转圈兜底：若路由/唤醒期超过阈值仍无 live 状态，停止转圈并给出可刷新提示。
    _dispatchTimeoutTimer = Timer(const Duration(seconds: 13), () {
      if (!_active) return;
      final cur = dispatchHandoff;
      if (cur == null || cur.timedOut) return;
      _change(() => dispatchHandoff = cur.copyWith(timedOut: true));
    });

    if (!socketConnected()) {
      _dispatchCatchUpTimer = Timer(const Duration(milliseconds: 1200), () {
        if (!_active || dispatchHandoff == null) return;
        unawaited(sync());
      });
    }
  }

  void _updatePendingOutbound(
    String localId,
    PendingOutboundMessage Function(PendingOutboundMessage current) transform,
  ) {
    final idx = pendingOutbound.indexWhere((e) => e.localId == localId);
    if (idx < 0) return;
    final next = [...pendingOutbound];
    next[idx] = transform(next[idx]);
    pendingOutbound = next;
  }

  Future<void> sendMessage() async {
    if (!_active || sending || pickingAttachment) return;
    final draft = readDraft();
    final text = draft.content;
    final pending = [...pendingAttachments];
    if ((text.isEmpty && pending.isEmpty) || draft.composing) return;
    final sendPreferQueue = draft.canSteer && preferQueue;
    final boundAsk = pendingAskReply;
    final boundQuote = activeQuote;
    final localId = _newMessageId();
    final outbound = PendingOutboundMessage(
      localId: localId,
      content: text,
      mentions: draft.handles,
      createdAt: DateTime.now().toIso8601String(),
      pendingAttachments: pending,
      preferQueue: sendPreferQueue,
      replyTarget: boundAsk,
      quote: boundQuote,
      uploadingAttachments: pending.isNotEmpty,
    );

    follow();
    clearDispatchHandoffTimers();
    _change(() {
      sending = true;
      pendingAttachments = const [];
      pendingAskReply = null;
      activeQuote = null;
      _pendingAskHadNonEmptyDraft = false;
      pendingOutbound = [...pendingOutbound, outbound];
      dispatchHandoff = null;
    });
    clearDraft();
    scroll();
    await _performSendOutbound(localId);
  }

  Future<void> retryPendingOutbound(String localId) async {
    if (!_active || sending) return;
    final idx = pendingOutbound.indexWhere((e) => e.localId == localId);
    if (idx < 0) return;
    final current = pendingOutbound[idx];
    if (!current.canRetry || !_retrying.add(localId)) return;
    clearDispatchHandoffTimers();
    _change(() {
      sending = true;
      dispatchHandoff = null;
      _updatePendingOutbound(
        localId,
        (item) => item.copyWith(
          status: OutboundStatus.sending,
          clearError: true,
          uploadingAttachments:
              current.pendingAttachments.isNotEmpty &&
              current.uploadedAttachments.isEmpty,
        ),
      );
    });
    try {
      await _performSendOutbound(localId);
    } finally {
      _retrying.remove(localId);
    }
  }

  void editFailedOutbound(String localId) {
    final idx = pendingOutbound.indexWhere((e) => e.localId == localId);
    if (idx < 0) return;
    final item = pendingOutbound[idx];
    if (!_active || sending || !item.failed) return;
    if (item.pendingAttachments.isNotEmpty && pendingAttachments.isNotEmpty) {
      errorToast('请先处理输入框中的附件');
      return;
    }
    _change(() {
      pendingOutbound = pendingOutbound
          .where((e) => e.localId != localId)
          .toList(growable: false);
      if (pendingAttachments.isEmpty && item.pendingAttachments.isNotEmpty) {
        pendingAttachments = item.pendingAttachments;
      }
      if (item.preferQueue) {
        preferQueue = true;
      }
    });
    final current = readDraft().content;
    final nextDraft = current.isEmpty ? item.content : '${item.content}\n$current';
    restore(nextDraft);
    if (pendingAskReply == null && item.replyTarget != null) {
      bindPendingAskReply(
        item.replyTarget!,
        draftHasText: nextDraft.trim().isNotEmpty,
      );
    }
  }

  void dismissFailedOutbound(String localId) {
    if (!_active) return;
    if (sending ||
        !pendingOutbound.any((e) => e.localId == localId && e.failed)) {
      return;
    }
    _change(() {
      pendingOutbound = pendingOutbound
          .where((e) => e.localId != localId)
          .toList(growable: false);
    });
  }

  Future<void> _performSendOutbound(String localId) async {
    final idx = pendingOutbound.indexWhere((e) => e.localId == localId);
    if (idx < 0) {
      if (_active) _change(() => sending = false);
      return;
    }
    final initialItem = pendingOutbound[idx];
    var submitted = false;
    try {
      var uploaded = initialItem.uploadedAttachments;
      if (uploaded.isEmpty && initialItem.pendingAttachments.isNotEmpty) {
        uploaded = await upload(initialItem.pendingAttachments);
        if (!_active) return;
        _change(() {
          _updatePendingOutbound(
            localId,
            (item) => item.copyWith(
              uploadedAttachments: uploaded,
              uploadingAttachments: false,
            ),
          );
        });
      }

      submitted = true;
      final sendRes = await send(initialItem, uploaded);
      if (!_active) return;

      final acknowledged = !pendingOutbound.any((e) => e.localId == localId);
      _change(() {
        pendingOutbound = pendingOutbound
            .where((e) => e.localId != localId)
            .toList(growable: false);
        if (initialItem.preferQueue && preferQueue) {
          preferQueue = false;
        }
        chat.append(sendRes.userMessage);
        chat.applyAskReceipt(
          sendRes,
          targetSeq: initialItem.replyTarget?.seq,
        );
        startDispatchHandoff(sendRes);
        if (!acknowledged) onSent();
      });
      saveCache();
      if (!acknowledged) scroll();
      unawaited(sync());
    } catch (error) {
      if (!_active) return;
      if (!pendingOutbound.any((e) => e.localId == localId)) return;
      final status = error is GatewayApiException ? error.statusCode : null;
      // 上传失败尚未提交消息。超时、断网和服务端异常都可能发生在落盘后。
      if (submitted && (status == null || status == 408 || status < 400 || status >= 500)) {
        _confirm(localId);
        return;
      }
      final message = error.toString().replaceFirst('Exception: ', '');
      _change(() {
        _updatePendingOutbound(
          localId,
          (item) => item.copyWith(
            status: OutboundStatus.failed,
            uploadingAttachments: false,
            errorMessage: message,
          ),
        );
      });
    } finally {
      if (_active) _change(() => sending = false);
    }
  }
}
