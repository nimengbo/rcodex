part of 'botgroup_detail_coordinator.dart';

extension BotGroupDetailSync<T extends BotGroupDetailTarget>
    on BotGroupDetailCoordinator<T> {
  void _publishLiveSheetSnapshot() {
    liveSheetNotifier.value = BotGroupLiveSheetSnapshot(
      activities: liveActivities,
      members: detailChat.group.members,
      tracesBySession: Map<String, BotGroupLiveTrace>.unmodifiable(
        detailTrace.liveTracesBySession,
      ),
    );
  }

  void _checkNewPendingApprovalHaptic() {
    for (final act in liveActivities) {
      if (act.status != 'waiting_approval') continue;
      final approvalId = act.pendingApproval?.id ?? act.liveKey;
      if (_hapticNotifiedApprovalIds.add(approvalId)) {
        AppHaptics.action();
        break;
      }
    }
  }

  void _syncLiveInputRequests() {
    final activeInputs = liveActivities
        .map((a) => a.pendingInput)
        .whereType<InputRequestModel>()
        .toList(growable: false);
    if (activeInputs.isEmpty) return;
    detailAsk.inputRequestController.updateRequests(activeInputs);
    for (final req in activeInputs) {
      if (!req.isPending) continue;
      if (_hapticNotifiedInputIds.add(req.id)) {
        AppHaptics.action();
        break;
      }
    }
  }

  Future<BotGroupTimelineResponse> _requestTimeline({
    int? beforeSeq,
    int? afterSeq,
  }) {
    if (widget.fetchTimeline != null) {
      return widget.fetchTimeline!(beforeSeq: beforeSeq, afterSeq: afterSeq);
    }
    return widget.gatewayApi.fetchBotGroupTimeline(
      widget.config,
      detailChat.group.id,
      beforeSeq: beforeSeq,
      afterSeq: afterSeq,
      limit: afterSeq != null ? _botGroupDeltaLimit : botGroupPageLimit,
    );
  }

  Future<void> loadFull({bool silent = false}) async {
    final epoch = activeGroupEpoch;
    final groupId = detailChat.group.id;
    if (!silent) {
      updateScrollAnchor(autoFollow: true, unread: 0);
      mutate(() {
        detailLoading = true;
        detailError = null;
      });
    }
    try {
      final pauseVersion = detailChat.pauseVersion;
      final resp = await _requestTimeline();
      if (!mounted ||
          epoch != activeGroupEpoch ||
          (resp.group.id.isNotEmpty && resp.group.id != groupId)) {
        return;
      }
      final seenSeqs = <int>{};
      final deduped = <BotGroupMessageModel>[];
      for (final msg in resp.messages) {
        if (msg.seq <= 0 || seenSeqs.add(msg.seq)) {
          deduped.add(msg);
        }
      }
      deduped.sort((a, b) => a.seq.compareTo(b.seq));
      if (!silent) {
        effects.seen.clear();
        // 首屏由消息区整体淡入，仅后续新消息播放单条入场动画。
        for (final m in deduped) {
          effects.seen.add(m.seq > 0 ? 'msg-${m.seq}' : 'msg-id-${m.id}');
        }
      } else {
        // 静默全量回退时仅保留已有历史防重播，新消息尾部 4 条以外同步预填避免大规模动画。
        if (deduped.length > 4) {
          for (var i = 0; i < deduped.length - 4; i += 1) {
            final m = deduped[i];
            effects.seen.add(m.seq > 0 ? 'msg-${m.seq}' : 'msg-id-${m.id}');
          }
        }
      }
      effects.clearKeys();
      if (!_hasLoadedOnce || resp.latestSeq != detailChat.latestSeq) {
        detailTrace.refreshCallbacks();
      }
      final shouldScroll = !silent || _autoFollowBottom;
      mutate(() {
        detailChat.applyTimeline(resp.group, pauseVersion);
        detailChat.messages = deduped;
        detailChat.latestSeq = resp.latestSeq;
        hasMore = resp.hasMore;
        liveActivities = resp.liveActivities;
        detailLoading = false;
        detailError = null;
        detailLastSyncedAt = DateTime.now();
        _hasLoadedOnce = true;
        if (detailOutbound.shouldClearDispatchHandoff(
          deduped,
          resp.liveActivities,
        )) {
          detailOutbound.clearDispatchHandoffTimers();
          detailOutbound.dispatchHandoff = null;
        }
      });
      saveDetailCache(immediate: true);
      _checkNewPendingApprovalHaptic();
      _syncLiveInputRequests();
      _publishLiveSheetSnapshot();
      detailTrace.syncLiveTraceTimer();
      final target = widget.initialMessageSeq;
      if (!_located && target != null && target > 0) {
        _located = true;
        effects.binding.addPostFrameCallback((_) {
          if (mounted && epoch == activeGroupEpoch) {
            unawaited(effects.locate(target));
          }
        });
      } else if (shouldScroll) {
        effects.scroll(immediate: !silent);
      }
    } catch (error) {
      if (!mounted || epoch != activeGroupEpoch) return;
      // 无论静默还是主动拉取失败，均保留现有消息缓存并标记错态供顶条重试。
      mutate(() {
        detailError = error.toString();
        if (!silent) detailLoading = false;
      });
    }
  }

  Future<void> syncIncremental() async {
    if (detailLoading) return;
    if (_syncInFlight) {
      _syncQueued = true;
      return;
    }
    final epoch = activeGroupEpoch;
    final groupId = detailChat.group.id;
    _syncInFlight = true;
    var needSilentFullFallback = false;
    try {
      final pauseVersion = detailChat.pauseVersion;
      final resp = await _requestTimeline(afterSeq: detailChat.latestSeq);
      if (!mounted ||
          epoch != activeGroupEpoch ||
          (resp.group.id.isNotEmpty && resp.group.id != groupId)) {
        return;
      }
      if (resp.hasMore || resp.latestSeq < detailChat.latestSeq) {
        // 后台积压超过增量分页上限或服务端序列重置时，静默全量重拉避免断层与闪屏。
        needSilentFullFallback = true;
        _syncQueued = false;
        return;
      }
      final existingSeqs = detailChat.messages.map((m) => m.seq).toSet();
      final appended = resp.messages
          .where((m) => !existingSeqs.contains(m.seq))
          .toList();
      final mergedPreview = appended.isNotEmpty
          ? ([...detailChat.messages, ...appended]
              ..sort((a, b) => a.seq.compareTo(b.seq)))
          : detailChat.messages;
      final staleAskSeqs = <int>[];
      if (resp.group.stats.hasPendingAsksField &&
          resp.group.stats.pendingAsks.length < 20) {
        final serverPendingSeqs = {
          for (final item in resp.group.stats.pendingAsks) item.seq,
        };
        int? maxUserSeq;
        for (final m in mergedPreview) {
          if (m.senderType == 'user' && m.kind == 'chat') {
            if (maxUserSeq == null || m.seq > maxUserSeq) maxUserSeq = m.seq;
          }
        }
        for (final m in mergedPreview) {
          if (m.senderType == 'user' || !m.askUser) continue;
          final state = resolveBotGroupAskCardState(
            message: m,
            allMessages: mergedPreview,
            lastUserMessageSeq: maxUserSeq,
          );
          if (state.isPending && !serverPendingSeqs.contains(m.seq)) {
            staleAskSeqs.add(m.seq);
          }
        }
        if (staleAskSeqs.isNotEmpty && widget.fetchTimeline != null) {
          needSilentFullFallback = true;
          _syncQueued = false;
          return;
        }
      }
      if (appended.isNotEmpty) detailTrace.refreshCallbacks();
      final shouldScroll = appended.isNotEmpty && _autoFollowBottom;
      mutate(() {
        detailChat.applyTimeline(resp.group, pauseVersion);
        if (appended.isNotEmpty) {
          detailChat.messages = mergedPreview;
          if (!_autoFollowBottom) {
            updateScrollAnchor(unread: _unreadNewCount + appended.length);
          }
        }
        if (resp.latestSeq > detailChat.latestSeq) {
          detailChat.latestSeq = resp.latestSeq;
        }
        detailError = null;
        detailLastSyncedAt = DateTime.now();
        liveActivities = resp.liveActivities;
        if (detailOutbound.shouldClearDispatchHandoff(
          detailChat.messages,
          resp.liveActivities,
        )) {
          detailOutbound.clearDispatchHandoffTimers();
          detailOutbound.dispatchHandoff = null;
        }
      });
      if (staleAskSeqs.isNotEmpty && widget.fetchTimeline == null) {
        unawaited(_refreshSettledAsksBySeq(epoch, groupId, staleAskSeqs));
      }
      if (appended.isNotEmpty || _hasLoadedOnce) {
        saveDetailCache();
      }
      final hasBotFirstReply = appended.any(
        (m) => m.senderType == 'bot' && m.content.trim().isNotEmpty,
      );
      if (_awaitingFirstReplyHaptic) {
        if (hasBotFirstReply) {
          _awaitingFirstReplyHaptic = false;
          final isForeground =
              effects.binding.lifecycleState == null ||
              effects.binding.lifecycleState == AppLifecycleState.resumed;
          if (isForeground) {
            AppHaptics.tick();
          }
        } else if (resp.liveActivities.isEmpty && appended.isEmpty) {
          _awaitingFirstReplyHaptic = false;
        }
      }
      _checkNewPendingApprovalHaptic();
      _syncLiveInputRequests();
      _publishLiveSheetSnapshot();
      detailTrace.syncLiveTraceTimer();
      if (shouldScroll) effects.scroll();
    } catch (_) {
      // 忽略瞬时弱网波动，下个周期继续增量补齐。
    } finally {
      if (epoch == activeGroupEpoch) _syncInFlight = false;
      if (needSilentFullFallback && mounted && epoch == activeGroupEpoch) {
        unawaited(loadFull(silent: true));
      } else if (_syncQueued && mounted && epoch == activeGroupEpoch) {
        _syncQueued = false;
        unawaited(syncIncremental());
      }
    }
  }

  Future<void> loadOlder() async {
    if (!hasMore || loadingOlder || detailChat.messages.isEmpty) return;
    final epoch = activeGroupEpoch;
    final groupId = detailChat.group.id;
    mutate(() => loadingOlder = true);
    try {
      final oldestSeq = detailChat.messages.first.seq;
      final resp = await _requestTimeline(beforeSeq: oldestSeq);
      if (!mounted ||
          epoch != activeGroupEpoch ||
          (resp.group.id.isNotEmpty && resp.group.id != groupId)) {
        return;
      }
      final existingSeqs = detailChat.messages.map((m) => m.seq).toSet();
      final older = resp.messages
          .where((m) => !existingSeqs.contains(m.seq))
          .toList(growable: false);
      if (older.isNotEmpty) {
        // 历史消息翻页严禁重播弹跳入场动画。
        for (final m in older) {
          effects.seen.add(m.seq > 0 ? 'msg-${m.seq}' : 'msg-id-${m.id}');
        }
      }
      mutate(() {
        if (older.isNotEmpty) {
          detailChat.messages = [...older, ...detailChat.messages]
            ..sort((a, b) => a.seq.compareTo(b.seq));
        }
        hasMore = resp.hasMore && older.isNotEmpty;
        loadingOlder = false;
      });
      saveDetailCache();
    } catch (error) {
      if (!mounted || epoch != activeGroupEpoch) return;
      mutate(() => loadingOlder = false);
      effects.error(error.toString());
    }
  }

  Future<void> _refreshSettledAsksBySeq(
    int epoch,
    String groupId,
    List<int> staleSeqs,
  ) async {
    for (final seq in staleSeqs.take(3)) {
      try {
        final resp = await widget.gatewayApi.fetchBotGroupTimeline(
          widget.config,
          groupId,
          aroundSeq: seq,
          limit: 1,
        );
        if (!mounted ||
            epoch != activeGroupEpoch ||
            detailChat.group.id != groupId) {
          return;
        }
        if (resp.messages.isEmpty) continue;
        final bySeq = {for (final m in resp.messages) m.seq: m};
        mutate(() {
          detailChat.messages = detailChat.messages
              .map((m) => bySeq[m.seq] ?? m)
              .toList(growable: false);
        });
        saveDetailCache();
      } catch (_) {
        // 忽略单条补拉失败
      }
    }
  }
}
