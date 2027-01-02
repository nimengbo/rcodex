part of 'task_board_view.dart';

({String message, bool missing}) _resumeFailure(Object error) {
  final api = error is GatewayApiException ? error : null;
  final missing =
      api?.code == 'botgroup_not_found' ||
      api?.code == 'botgroup_task_not_found';
  final message = switch (api?.busyReason ?? api?.code) {
    'botgroup_not_found' || 'botgroup_task_not_found' => '原会话已不存在，无法继续',
    'waiting_user' || 'botgroup_task_waiting_user' => '还有待拍板事项，请先在会话中确认',
    'group_disabled' || 'botgroup_group_disabled' => '协作群已禁用，无法继续',
    'permission_denied' ||
    'botgroup_task_resume_forbidden' => '权限受限，请先在会话中检查权限与工作目录',
    'no_available_member' => '暂无可用成员，请检查群成员设置',
    'extension_limit_reached' => '已达到顺延上限，请在会话中补充具体指令',
    'uncertain_handoff' => '交棒状态待核对，请打开会话确认',
    'botgroup_task_resume_unavailable' ||
    'botgroup_busy' ||
    'botgroup_ledger_unavailable' => '当前服务繁忙，请稍后重试',
    _ =>
      api?.code == 'botgroup_task_not_resumable'
          ? '任务状态已变化，请打开会话核对'
          : '未能继续任务，请重试或打开会话查看',
  };
  return (message: message, missing: missing);
}

extension _BoardResume on _BoardState {
  void _openConversation(BoardTask task, [int? seq]) {
    if (!mounted) return;
    update(closeDetails);
    final target = seq ?? task.latestSeq;
    widget.onJump(task.groupId, target > 0 ? target : task.rootSeq);
  }

  Future<void> resume(BoardTask task, {required bool inline}) async {
    if (!task.canResume ||
        !widget.foreground ||
        writing ||
        !_resuming.add(task.id)) {
      return;
    }
    final ticket = scope;
    final random = math.Random.secure();
    final requestId = List.generate(
      16,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    update(() {
      if (selected?.id == task.id) _resumeError = null;
    });
    try {
      final result = await widget.data.api.resumeTaskBoardTask(
        widget.data.endpoint,
        task,
        clientRequestId: requestId,
      );
      if (!mounted || ticket != scope) return;
      final next = result.task;
      update(() {
        if (selected?.id == task.id) closeDetails();
        final index = tasks.indexWhere(
          (t) => t.id == task.id && t.groupId == task.groupId,
        );
        if (index < 0 || next == null || !_clock.accept(result.version)) return;
        tasks[index] = next;
        tasks.sort(compareBoardTasks);
        lanes = buildTaskBoardLaneUnits(tasks, snapshot!.merges);
        if (!result.alreadyRunning &&
            next.status == BoardStatus.running &&
            widget.foreground &&
            TickerMode.valuesOf(context).enabled &&
            !MediaQuery.disableAnimationsOf(context)) {
          _landed.remove(task.id)?.cancel();
          _landed[task.id] = Timer(
            _BoardState._landingDuration,
            () => _landed.remove(task.id),
          );
        }
      });
      widget.onBadgeSync?.call();
      if (!widget.foreground) return;
      _dismissResume = DesktopToastHost.show(
        context,
        result.alreadyRunning ? '该任务已在进行中' : '已在会话中继续',
        tone: result.alreadyRunning ? DesktopTone.info : DesktopTone.success,
        duration: const Duration(milliseconds: 3500),
        action: result.alreadyRunning
            ? null
            : (
                label: '查看会话',
                onPressed: () => _openConversation(task, result.messageSeq),
              ),
      );
    } catch (error) {
      if (!mounted || ticket != scope || !widget.foreground) return;
      final failure = _resumeFailure(error);
      if (inline && selected?.id == task.id && step == null) {
        if (selected?.status != BoardStatus.running) {
          update(() => _resumeError = failure);
        }
      } else {
        _dismissResume = DesktopToastHost.show(
          context,
          failure.message,
          tone: DesktopTone.danger,
          action: failure.missing
              ? null
              : (label: '打开会话', onPressed: () => _openConversation(task)),
        );
      }
    } finally {
      if (mounted && ticket == scope) {
        update(() => _resuming.remove(task.id));
        _refreshRealtime();
      }
    }
  }

  Widget resumeButton(
    BoardTask task, {
    bool detail = false,
    bool compact = false,
  }) {
    final pending = _resuming.contains(task.id);
    final narrow = MediaQuery.sizeOf(context).width < 400;
    final foreground = detail
        ? tokens.onPrimary
        : tokens.dark
        ? Color.lerp(tokens.brandDot, tokens.textPrimary, .28)!
        : tokens.primary;
    final motion =
        widget.foreground &&
        TickerMode.valuesOf(context).enabled &&
        !MediaQuery.disableAnimationsOf(context);
    final control = DesktopButton(
      height: detail ? (narrow ? 28 : 32) : (compact ? 24 : 26),
      padding: EdgeInsets.symmetric(
        horizontal: detail ? (narrow ? 10 : 12) : 8,
      ),
      kind: detail ? DesktopButtonKind.primary : DesktopButtonKind.ghost,
      tooltip: task.resumeStrategy == 'retry_synthesis'
          ? '仅重试汇总'
          : '继续任务：${task.title}',
      onPressed: pending || writing || !widget.foreground
          ? null
          : () => resume(task, inline: detail),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        spacing: detail ? 6 : 4,
        children: [
          if (pending && motion)
            DesktopSpinner(size: detail ? 13 : 12, color: foreground)
          else
            DesktopIcon(
              pending ? DesktopGlyph.clock : DesktopGlyph.play,
              size: detail ? 13.5 : 12,
              color: foreground,
            ),
          Text(
            pending ? '继续中…' : '继续',
            style: DesktopType.caption.copyWith(
              fontSize: detail ? (narrow ? 12.5 : 13) : 12,
              fontWeight: FontWeight.w600,
              color: foreground,
            ),
          ),
        ],
      ),
    );
    return ConstrainedBox(
      constraints: BoxConstraints(minWidth: detail ? 88 : 66),
      child: detail
          ? control
          : DecoratedBox(
              decoration: BoxDecoration(
                color: Color.lerp(
                  tokens.surfaceL2,
                  tokens.brandDot,
                  tokens.dark ? .18 : .11,
                ),
                borderRadius: BorderRadius.circular(8),
              ),
              child: control,
            ),
    );
  }

  Widget landing(BoardTask task, Widget child) {
    if (!_landed.containsKey(task.id) ||
        task.status != BoardStatus.running ||
        !widget.foreground ||
        !TickerMode.valuesOf(context).enabled ||
        MediaQuery.disableAnimationsOf(context)) {
      return child;
    }
    return TweenAnimationBuilder<double>(
      key: ValueKey(task.id),
      tween: Tween(begin: .32, end: 0),
      duration: _BoardState._landingDuration,
      builder: (_, opacity, content) => DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(DesktopRadius.lg),
          boxShadow: [
            BoxShadow(
              color: tokens.brandDot.withValues(alpha: opacity),
              spreadRadius: 2,
            ),
          ],
        ),
        child: content,
      ),
      child: child,
    );
  }
}
