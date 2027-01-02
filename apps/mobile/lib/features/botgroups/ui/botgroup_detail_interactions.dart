part of '../../../screens/botgroup_detail_screen.dart';

extension _BotGroupDetailInteractions on _BotGroupDetailPresentation {
  Future<void> _openSource(BotGroupDispatchedFromMeta source) async {
    final epoch = activeGroupEpoch;
    try {
      final bot = await widget.gatewayApi.fetchTaskBot(
        widget.config,
        source.sourceBotId,
      );
      if (!mounted || !context.mounted || epoch != activeGroupEpoch) return;
      await AppRouter.openTaskBotDetail<void>(
        context,
        (_) => TaskBotDetailScreen(
          config: widget.config,
          bot: bot,
          namespaceId: widget.namespaceId,
          gatewayApi: widget.gatewayApi,
          gatewaySocket: widget.gatewaySocket,
        ),
      );
    } catch (_) {
      if (mounted && context.mounted && epoch == activeGroupEpoch) {
        AppToast.showError(context, context.tr('无法打开智能体'));
      }
    }
  }

  Future<void> _returnReply(
    BotGroupCallbackTaskSummary task,
    BotGroupMessageModel msg,
  ) async {
    final epoch = activeGroupEpoch;
    final name = task.dispatchedFrom!.sourceBotName;
    final saved = await showCallbackSheet(context, name, msg.content, (
      summary,
      wake,
    ) async {
      if (!mounted || epoch != activeGroupEpoch) throw StateError('changed');
      await detailTrace.returnReply(task, msg.seq, summary, wake);
    });
    if (saved && mounted && context.mounted && epoch == activeGroupEpoch) {
      AppToast.showSuccess(context, '${context.tr('已回传给')} $name');
    }
  }

  void _openInputRequest(InputRequestModel request) {
    if (_inputSheetOpen) return;
    final epoch = activeGroupEpoch;
    final ask = detailAsk;
    _inputSheetOpen = true;
    unawaited(
      showAppModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        builder: (_) => InputRequestBottomSheet(
          request: request,
          controller: ask.inputRequestController,
          onSubmit: (request, answers) {
            if (!mounted || epoch != activeGroupEpoch) {
              throw Exception(AppText.current('该事项已失效'));
            }
            return ask.resolveGroupInputRequest(request, answers);
          },
        ),
      ).whenComplete(() => _inputSheetOpen = false),
    );
  }

  /// 点击悬浮顶栏标题胶囊后平滑滚动到当前已加载时间线顶部（reverse 列表的 maxScrollExtent）。
  void _scrollToTop() {
    if (!scrollController.hasClients) return;
    scrollController.animateTo(
      scrollController.position.maxScrollExtent,
      duration: const Duration(milliseconds: 260),
      curve: Curves.easeOutCubic,
    );
  }

  Future<void> _jumpToMessageSeq(int seq, {int? boardRoot}) async {
    final target = detailChat;
    var exists = detailChat.messages.any((m) => m.seq == seq);
    if (seq > 0 && !exists && widget.fetchTimeline == null) {
      final epoch = activeGroupEpoch;
      final groupId = detailChat.group.id;
      try {
        final resp = await widget.gatewayApi.fetchBotGroupTimeline(
          widget.config,
          groupId,
          aroundSeq: seq,
          limit: botGroupPageLimit,
        );
        if (!mounted ||
            epoch != activeGroupEpoch ||
            detailChat.group.id != groupId) {
          return;
        }
        if (resp.messages.isNotEmpty) {
          final bySeq = {for (final m in detailChat.messages) m.seq: m};
          for (final m in resp.messages) {
            if (m.seq > 0) {
              bySeq[m.seq] = m;
              _entrances.seenEntranceKeys.add('msg-${m.seq}');
            }
          }
          mutate(() {
            detailChat.messages = bySeq.values.toList(growable: false)
              ..sort((a, b) => a.seq.compareTo(b.seq));
          });
          exists = detailChat.messages.any((m) => m.seq == seq);
        }
      } catch (_) {
        // 回退提示上滑查看
      }
    }
    if (!target.isCurrent()) return;
    if (!exists) {
      if (!mounted || !context.mounted) return;
      if (boardRoot != null) {
        if (boardRoot > 0 && boardRoot != seq) {
          await _jumpToMessageSeq(boardRoot, boardRoot: boardRoot);
          return;
        }
        if (scrollController.hasClients) scrollController.jumpTo(0);
        AppToast.show(context, context.tr('最新进度暂不可见，已定位至群聊底部'));
        return;
      }
      AppToast.show(context, context.tr('回复在更早消息中，上滑可查看'));
      return;
    }
    if (!mounted) return;

    if (boardRoot != null && boardRoot == seq && context.mounted) {
      AppToast.show(context, context.tr('已定位至原需求'));
    }
    void highlightTarget() {
      if (!target.isCurrent()) return;
      highlightTimer?.cancel();
      mutate(() => highlightedMessageSeq = seq);
      highlightTimer = Timer(const Duration(milliseconds: 1200), () {
        if (mounted) mutate(() => highlightedMessageSeq = null);
      });
    }

    final targetCtx = _messageKeys[seq]?.currentContext;
    if (targetCtx != null && targetCtx.mounted) {
      await Scrollable.ensureVisible(
        targetCtx,
        duration: const Duration(milliseconds: 280),
        curve: Curves.easeOutCubic,
        alignment: 0.45,
      );
      if (mounted) highlightTarget();
      return;
    }

    if (scrollController.hasClients) {
      final entries = buildTimelineEntries(
        detailChat,
        liveActivities,
        detailOutbound.pendingOutbound,
      );
      final idx = entries.indexWhere(
        (e) => e is ChatMessageEntry && e.message.seq == seq,
      );
      if (idx >= 0 && entries.length > 1) {
        final reverseRatio = (entries.length - 1 - idx) / (entries.length - 1);
        final targetOffset =
            scrollController.position.maxScrollExtent * reverseRatio;
        await scrollController.animateTo(
          targetOffset.clamp(0.0, scrollController.position.maxScrollExtent),
          duration: const Duration(milliseconds: 300),
          curve: Curves.easeOutCubic,
        );
        effects.binding.addPostFrameCallback((_) {
          if (!target.isCurrent()) return;
          final ctx = _messageKeys[seq]?.currentContext;
          if (ctx != null) {
            unawaited(
              Scrollable.ensureVisible(
                ctx,
                duration: const Duration(milliseconds: 180),
                curve: Curves.easeOut,
                alignment: 0.45,
              ),
            );
          }
          if (mounted) highlightTarget();
        });
        return;
      }
    }
    if (mounted) highlightTarget();
  }

  void _prefillDraftAndFocus(String draft, {PendingAskReplyTarget? askTarget}) {
    _composerController.restore(draft);
    if (askTarget != null) {
      detailOutbound.bindPendingAskReply(
        askTarget,
        draftHasText: draft.trim().isNotEmpty,
      );
    }
    _composerFocusNode.requestFocus();
  }

  List<BotGroupPendingAction> _pendingActions() =>
      BotGroupPendingAction.collect(
        liveActivities,
        current: detailAsk.inputRequestController.current,
      );

  Future<void> _openCapsule(List<BotGroupPendingAction> displayed) async {
    if (_inputSheetOpen || _choosingPending || isLiveSheetOpen) return;
    if (displayed.isEmpty) return _openLiveSheet();
    final epoch = activeGroupEpoch;
    BotGroupPendingAction? selected;
    if (displayed.length == 1) {
      selected = displayed.first;
    } else {
      _choosingPending = true;
      try {
        selected = await chooseBotGroupPendingAction(context, displayed);
      } finally {
        _choosingPending = false;
      }
    }
    if (!mounted ||
        !context.mounted ||
        epoch != activeGroupEpoch ||
        selected == null) {
      return;
    }
    // 选择期间可能收到已处理回执，禁止转到同成员的另一条新请求。
    final identity = selected.identity;
    final action = _pendingActions()
        .where((a) => a.identity == identity)
        .firstOrNull;
    if (action == null) {
      AppToast.show(context, context.tr('该事项已失效'));
    } else if (action.input != null) {
      _openInputRequest(action.input!);
    } else {
      await _openLiveSheet(
        initialBotId: action.activity.botId,
        initialApprovalId: action.approval!.id,
      );
    }
  }

  Future<void> _openLiveSheet({
    String? initialBotId,
    String? initialApprovalId,
  }) async {
    if (liveActivities.isEmpty || isLiveSheetOpen) return;
    final chat = detailChat;
    final ask = detailAsk;
    isLiveSheetOpen = true;
    detailTrace.syncLiveTraceTimer();
    try {
      await showBotGroupLiveSheet(
        context,
        onSide: (id) => _openSide(bot: id),
        snapshotListenable: liveSheetNotifier,
        initialBotId: initialBotId,
        initialApprovalId: initialApprovalId,
        onFocusSessionChanged: (sid) {
          if (!chat.isCurrent()) return;
          liveSheetFocusSessionId = sid;
          if (isLiveSheetOpen && sid != null && sid.isNotEmpty) {
            unawaited(detailTrace.refreshActiveLiveTraces(forceSessionId: sid));
          }
        },
        onInterrupt: ask.interruptCollaboration,
        onResolveApproval: ask.resolveLiveApproval,
      );
    } finally {
      if (chat.isCurrent()) {
        isLiveSheetOpen = false;
        liveSheetFocusSessionId = null;
        detailTrace.syncLiveTraceTimer();
      }
    }
  }

  Future<void> _resetContext() async {
    final epoch = activeGroupEpoch;
    try {
      await widget.gatewayApi.resetBotGroupContext(
        widget.config,
        detailChat.group.id,
      );
      if (!mounted || !context.mounted || epoch != activeGroupEpoch) return;
      effectiveDetailCache?.remove(
        widget.config.baseUrl,
        widget.namespaceId,
        detailChat.group.id,
      );
      AppToast.showSuccess(context, context.tr('已开启新话题，成员上下文已重置'));
      await loadFull(silent: true);
    } catch (error) {
      if (!mounted || !context.mounted || epoch != activeGroupEpoch) return;
      AppToast.showError(context, error.toString());
    }
  }

  void _insertMemberMention(BotGroupMemberModel member) {
    if (!member.available) {
      AppToast.show(context, member.unavailableReason ?? context.tr('当前不可用'));
      return;
    }
    _composerController.add(member);
    _composerFocusNode.requestFocus();
  }

  void _appendMentionFromMessage(BotGroupMessageModel msg) {
    BotGroupMemberModel? member;
    if (msg.senderBotId != null && msg.senderBotId!.isNotEmpty) {
      for (final m in detailChat.group.members) {
        if (m.botId == msg.senderBotId) {
          member = m;
          break;
        }
      }
    }
    if ((msg.senderBotId ?? '').isEmpty) {
      member = resolveBotGroupMemberByToken(
        msg.senderName,
        detailChat.group.members,
      );
    }
    if (member == null) {
      AppToast.show(context, context.tr('该成员已不在当前群'));
      return;
    }
    if (!member.available) {
      AppToast.show(context, member.unavailableReason ?? context.tr('当前不可用'));
      return;
    }
    _composerController.mentionFromAvatar(member);
    _composerFocusNode.requestFocus();
  }

  Future<void> _showMessageLongPressMenu(BotGroupMessageModel msg) async {
    final chat = detailChat;
    await showMessageLongPressMenu(
      context,
      msg,
      tick: () => AppHaptics.tick(),
      onSide: () => _openSide(bot: msg.senderBotId, msg: msg),
      task: detailTrace.callbacks[msg.seq],
      returnReply: _returnReply,
      current: chat.isCurrent,
      onTransfer: () {
        if (!chat.isCurrent()) return;
        unawaited(_openTransferMessageSheet(msg));
      },
    );
  }

  Future<void> _openTransferMessageSheet(BotGroupMessageModel msg) async {
    final epoch = activeGroupEpoch;
    final sourceGroup = detailChat.group;
    final result = await showBotGroupTransferSheet(
      context,
      config: widget.config,
      gatewayApi: widget.gatewayApi,
      sourceGroup: sourceGroup,
      message: msg,
    );
    if (result == null ||
        !mounted ||
        !context.mounted ||
        epoch != activeGroupEpoch) {
      return;
    }
    final targetName = result.targetGroupName.isNotEmpty
        ? result.targetGroupName
        : context.tr('目标群');
    AppToast.show(
      context,
      '${context.tr('已转交至')} $targetName',
      actionLabel: context.tr('去查看'),
      onAction: () {
        if (mounted) {
          unawaited(_openGroupById(result.targetGroupId, fallbackName: targetName));
        }
      },
    );
  }

  Future<void> _openGroupById(
    String groupId, {
    String fallbackName = '',
  }) async {
    try {
      final groups = await widget.gatewayApi.fetchBotGroups(widget.config);
      if (!mounted || !context.mounted) return;
      final match = groups.where((g) => g.id == groupId).firstOrNull;
      if (match == null) {
        AppToast.showError(context, context.tr('无法打开目标协作群'));
        return;
      }
      await AppRouter.pushPage<void>(
        context,
        (_) => BotGroupDetailScreen(
          config: widget.config,
          initialGroup: match,
          availableBots: widget.availableBots,
          gatewayApi: widget.gatewayApi,
        ),
      );
    } catch (_) {
      if (mounted && context.mounted) {
        AppToast.showError(
          context,
          fallbackName.isNotEmpty
              ? '${context.tr('无法打开')} $fallbackName'
              : context.tr('无法打开目标协作群'),
        );
      }
    }
  }

  Future<void> _openEditGroup() async {
    final epoch = activeGroupEpoch;
    final bots = widget.availableBots.isNotEmpty
        ? widget.availableBots
        : await widget.gatewayApi
              .fetchTaskBots(widget.config)
              .catchError((_) => const <TaskBotModel>[]);
    if (!mounted || !context.mounted || epoch != activeGroupEpoch) return;
    final updated = await showAppModalBottomSheet<BotGroupModel>(
      context: context,
      isScrollControlled: true,
      maxWidth: AppModalStyle.processSheetMaxWidth,
      maxHeightRatio: AppModalStyle.formManagerSheetMaxHeightRatio,
      // 原生下滑直接 pop，会绕过草稿确认，改由编辑器处理下滑。
      enableDrag: false,
      showDragHandle: false,
      builder: (_) => BotGroupEditorSheet(
        availableBots: bots,
        initialGroup: detailChat.group,
        config: widget.config,
        gatewayApi: widget.gatewayApi,
        onSubmitGroup: (payload) async {
          if (!mounted || epoch != activeGroupEpoch) throw StateError('群已切换');
          return widget.gatewayApi.updateBotGroup(
            widget.config,
            detailChat.group.id,
            payload,
          );
        },
      ),
    );
    if (updated == null || !mounted || epoch != activeGroupEpoch) return;
    mutate(() => detailChat.group = updated);
    saveDetailCache();
  }

  Future<void> _confirmDeleteGroup() async {
    final chat = detailChat;
    final confirmed = await confirmDeleteGroup(
      context,
      chat.group.name,
      () async {
        if (!chat.isCurrent()) throw StateError('群已切换');
        await widget.gatewayApi.deleteBotGroup(widget.config, chat.group.id);
      },
    );
    if (!confirmed || !mounted || !context.mounted || !chat.isCurrent()) return;
    deleted = true;
    detailCacheSaveTimer?.cancel();
    detailCacheSaveTimer = null;
    effectiveDetailCache?.remove(
      widget.config.baseUrl,
      widget.namespaceId,
      detailChat.group.id,
    );
    if (widget.onGroupDeleted != null) {
      widget.onGroupDeleted!();
    } else {
      Navigator.of(context).pop();
    }
  }
}
