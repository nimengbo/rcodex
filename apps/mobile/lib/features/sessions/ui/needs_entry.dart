part of '../../../screens/sessions_screen.dart';

extension _NeedsEntry on _SessionsScreenState {
  void _clearNeedsToast() {
    if (_needsToast != null) AppToast.dismiss(notificationId: _needsToast);
    _needsToast = null;
  }

  void _syncNeedsToast() {
    if (!mounted) return;
    final state = _shell.needs;
    if (state.alerts.isEmpty ||
        state.opened ||
        _binding.lifecycleState != AppLifecycleState.resumed) {
      _clearNeedsToast();
      return;
    }
    final key = 'needs:${widget.namespaceId}:${state.alerts.join('|')}';
    if (key == _needsToast) return;
    final alert = state.items
        .where((n) => state.alerts.contains(n['id']))
        .firstOrNull;
    if (alert == null) return;
    _needsToast = key;
    AppToast.show(
      context,
      state.alerts.length > 1
          ? '${context.tr('有新的待处理事项')} · ${state.alerts.length}'
          : alert['title'] as String,
      notificationId: key,
      duration: const Duration(milliseconds: 2500),
      actionLabel: context.tr('查看'),
      onAction: () {
        if (mounted && !state.closed) unawaited(_openNeeds(state));
      },
    );
  }

  Future<void> _openNeeds(NeedsInput state) async {
    if (state.opened || state.closed) return;
    state.opened = true;
    state.info = '';
    state.alerts.clear();
    state.emit();
    unawaited(state.refresh());
    final target = await showAppModalBottomSheet<Need>(
      context: context,
      isScrollControlled: true,
      maxHeightRatio: .85,
      enableDrag: false,
      builder: (_) => NeedsSheet(state: state),
    );
    state.opened = false;
    state.emit();
    if (target == null || !mounted || state.closed) return;
    final t = target['target'] as Need;
    closeDrawer();
    if (target['domain'] == 'botgroup' && t['groupId'] != null) {
      if (!_shell.catalog.groups.any((g) => g.id == t['groupId'])) {
        await _shell.catalog.loadGroups();
      }
      if (!mounted || state.closed) return;
      final group = _shell.catalog.groups
          .where((g) => g.id == t['groupId'])
          .firstOrNull;
      if (group != null) {
        final seq = t['seq'] as int?;
        if (seq != null && seq > 0) {
          _locateGroupMessage(group.id, seq);
        }
        await _shell.openBotGroupDetail(group);
        return;
      }
    } else if (target['domain'] == 'taskbot' && t['botId'] != null) {
      if (!_shell.catalog.bots.any((b) => b.id == t['botId'])) {
        await _shell.catalog.loadBots();
      }
      if (!mounted || state.closed) return;
      final bot = _shell.catalog.bots
          .where((b) => b.id == t['botId'])
          .firstOrNull;
      if (bot != null) {
        await _shell.openTaskBotDetail(bot);
        return;
      }
    } else if (t['sessionId'] != null) {
      await _shell.openSessionById(t['sessionId']);
      return;
    }
    if (mounted) {
      AppToast.showError(context, context.tr('无法打开，请重试'));
    }
  }
}
