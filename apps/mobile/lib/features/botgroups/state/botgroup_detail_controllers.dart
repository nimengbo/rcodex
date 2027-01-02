part of 'botgroup_detail_coordinator.dart';

extension BotGroupDetailControllers<T extends BotGroupDetailTarget>
    on BotGroupDetailCoordinator<T> {
  void _disposeControllers() {
    todos.dispose();
    detailOutbound.dispose();
    detailAsk.dispose();
    detailTrace.dispose();
  }

  void _bindControllers() {
    final epoch = activeGroupEpoch;
    final chat = detailChat = BotGroupConversation(
      widget.initialGroup,
      () => mounted && epoch == activeGroupEpoch && !deleted,
    );
    final config = widget.config;
    final namespace = widget.namespaceId;
    final writer = effects.dependencies.attachmentWriteThrough;
    final api = widget.gatewayApi;
    final id = chat.group.id;
    todos = GroupTodos(api, config, id)
      ..addListener(() => mutate(() {}))
      ..start();
    final errorToast = effects.error;
    detailAsk = BotGroupAskActionController(
      chat: chat,
      api: api,
      config: config,
      reply: (text, seq, askId) =>
          widget.sendMessage?.call(content: text) ??
          api.sendBotGroupMessage(
            config,
            id,
            content: text,
            replyToAskSeq: seq,
            replyToAskId: askId,
          ),
      dismiss: (seq) => api.dismissBotGroupAsk(config, id, '$seq'),
      interrupt: (botId) =>
          api.interruptBotGroup(config, id, botId: botId, resetSession: true),
      approve: (session, key, decision) => api.resolveBotGroupApproval(
        config,
        id,
        sessionId: session,
        approvalId: key,
        decision: decision,
      ),
      validApproval: effects.validApproval,
      validInput: effects.validInput,
      stopHaptic: () => _awaitingFirstReplyHaptic = false,
      notice: effects.notice,
      errorToast: errorToast,
      sync: syncIncremental,
      scroll: () => effects.scroll(),
      saveCache: () => saveDetailCache(),
    );
    detailOutbound = BotGroupOutboundController(
      chat: chat,
      pick: effects.pick,
      limitToast: effects.limit,
      errorToast: errorToast,
      hasActivities: () => liveActivities.isNotEmpty,
      socketConnected: () => _socketConnected,
      sync: syncIncremental,
      scroll: () => effects.scroll(),
      follow: () => updateScrollAnchor(autoFollow: true, unread: 0),
      onSent: () => _awaitingFirstReplyHaptic = true,
      saveCache: () => saveDetailCache(),
      readDraft: effects.readDraft,
      clearDraft: effects.clearDraft,
      restore: effects.restore,
      upload: (files) => writer.upload(
        config: config,
        scope: AttachmentCacheScope.botgroup,
        targetId: id,
        namespaceId: namespace,
        pending: files,
        send: () =>
            api.uploadBotGroupAttachments(config, groupId: id, files: files),
      ),
      send: (item, files) {
        final mentions = item.mentions.isEmpty ? null : item.mentions;
        final attachments = files.isEmpty ? null : files;
        final replySeq = item.replyTarget?.seq;
        final replyId = item.replyTarget?.id;
        return widget.sendMessage?.call(
              content: item.content,
              mentions: mentions,
              attachments: attachments,
              preferQueue: item.preferQueue,
            ) ??
            api.sendBotGroupMessage(
              config,
              id,
              clientMessageId: item.clientMessageId,
              content: item.content,
              mentions: mentions,
              attachments: attachments,
              preferQueue: item.preferQueue,
              replyToAskSeq: replySeq,
              replyToAskId: (replyId != null && replyId.trim().isNotEmpty)
                  ? replyId.trim()
                  : null,
              replyToSeq: item.quote?.seq,
              quote: item.quote,
            );
      },
    );
    detailTrace = BotGroupCallbackTraceController(
      chat: chat,
      fetchTasks: () => api.fetchBotGroupCallbackTasks(config, id),
      submit: (key, seq, summary, wake, force) async =>
          (await api.triggerBotGroupTaskCallback(
            config,
            id,
            taskId: key,
            messageSeq: seq,
            summary: summary,
            wakeSourceBot: wake,
            force: force,
          )).state,
      fetchEvents: (sid) =>
          widget.fetchLiveSessionEvents?.call(sid) ??
          api.fetchBotGroupSessionEvents(config, id, sid, limit: 60),
      activities: () => liveActivities,
      visible: () => isLiveSheetOpen && !_isPaused,
      focus: () => liveSheetFocusSessionId,
      publish: _publishLiveSheetSnapshot,
    );
  }
}
