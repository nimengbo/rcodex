import 'dart:async';

import '../../../models/taskbot.dart';

/// 单智能体对话页居中悬浮头像四阶形态。
enum TaskBotHeaderMode { emptyHero, stage, compact, spotlight }

/// 9 态紧急切换集合（0ms 立即生效，跳过防抖）。
const Set<String> taskBotUrgentAvatarStates = {
  'waiting',
  'error',
  'warming',
  'patrolling',
};

/// 9 态中文展示名（用于 `context.tr(...)` 国际化）。
const Map<String, String> taskBotAvatarStateLabels = {
  'idle': '待机中',
  'warming': '预热就位',
  'thinking': '思考推理',
  'working': '专注干活',
  'patrolling': '主动巡检',
  'waiting': '等你确认',
  'celebrating': '刚刚完工',
  'resting': '休息打盹',
  'error': '执行异常',
};

/// 活跃态集合（贴底微胶囊 / 紧凑胶囊上的状态点启用轻微脉冲）。
bool isTaskBotAvatarStatePulsing(String stateKey) => const {
  'warming',
  'thinking',
  'working',
  'patrolling',
  'waiting',
}.contains(stateKey);

/// 推导 9 态本地头像状态键：
/// `waiting > patrolling > working > warming > thinking > error > celebrating > resting > idle`
String resolveTaskBotAvatarStateKey({
  required TaskBotPrimaryChatView? view,
  required TaskBotHeartbeatState? fallbackHeartbeatState,
  required TaskBotScheduleSummary? fallbackScheduleSummary,
  bool isBusy = false,
  int pendingInputCount = 0,
  DateTime? justSentAt,
  DateTime? lastCompletedAt,
  DateTime? lastInteractionAt,
  DateTime? now,
}) {
  final effectiveNow = now ?? DateTime.now();
  final thread = view?.thread;
  final liveActivity = view?.liveActivity;
  final heartbeatState = view?.heartbeatState ?? fallbackHeartbeatState;
  final scheduleSummary = view?.scheduleSummary ?? fallbackScheduleSummary;

  final hasWaiting =
      pendingInputCount > 0 ||
      thread?.status == 'waiting_approval' ||
      thread?.status == 'waiting_input' ||
      thread?.pendingApproval != null ||
      thread?.pendingInput?.isPending == true ||
      (view?.activeTasks.any(
            (t) =>
                t.pendingApproval != null ||
                t.pendingInput?.isPending == true ||
                t.status == 'waiting_approval' ||
                t.status == 'waiting_input' ||
                t.status == 'awaiting_confirmation',
          ) ??
          false);
  if (hasWaiting) {
    return 'waiting';
  }

  if (heartbeatState?.running == true || liveActivity?.kind == 'heartbeat') {
    return 'patrolling';
  }

  if (liveActivity != null) {
    if (liveActivity.kind == 'schedule') {
      return 'working';
    }
    if (liveActivity.status == 'queued' ||
        liveActivity.status == 'queued_execute') {
      return 'warming';
    }
    if (justSentAt != null &&
        effectiveNow.difference(justSentAt).inMilliseconds < 2500 &&
        liveActivity.steps.isEmpty) {
      return 'warming';
    }
    final hasActivePlanStep =
        liveActivity.plan?.steps.any(
          (s) => s.status == 'inProgress' || s.status == 'in_progress',
        ) ??
        false;
    final latestStep = liveActivity.steps.isNotEmpty
        ? liveActivity.steps.last
        : null;
    if (hasActivePlanStep ||
        latestStep?.kind == 'command' ||
        latestStep?.kind == 'file' ||
        latestStep?.kind == 'tool' ||
        liveActivity.kind == 'task') {
      return 'working';
    }
    return 'thinking';
  }

  if ((scheduleSummary?.runningCount ?? 0) > 0) {
    return 'working';
  }

  if (isBusy || thread?.status == 'running') {
    if (justSentAt != null &&
        effectiveNow.difference(justSentAt).inMilliseconds < 2500) {
      return 'warming';
    }
    return 'thinking';
  }

  final normalizedStatus = thread?.status.trim().toLowerCase() ?? '';
  if (normalizedStatus == 'error' || normalizedStatus == 'failed') {
    return 'error';
  }
  if (const {
    'interrupted',
    'cancelled',
    'canceled',
    'stopped',
    'aborted',
  }.contains(normalizedStatus)) {
    return 'idle';
  }

  if (lastCompletedAt != null &&
      effectiveNow.difference(lastCompletedAt).inMilliseconds < 6000) {
    return 'celebrating';
  }

  if (lastInteractionAt != null &&
      effectiveNow.difference(lastInteractionAt) >= const Duration(minutes: 5)) {
    return 'resting';
  }

  return 'idle';
}

/// 仅活跃态返回极简动作摘要；待机/休息返回 null，避免 UI 堆凑灰色废话。
String? resolveTaskBotAvatarStateDetail({
  required String stateKey,
  required TaskBotPrimaryChatView? view,
  int pendingInputCount = 0,
  bool english = false,
}) {
  final label = view?.liveActivity?.label.trim();
  switch (stateKey) {
    case 'waiting':
      if (pendingInputCount > 0) {
        return english
            ? '$pendingInputCount pending confirmation'
            : '$pendingInputCount 项待确认';
      }
      return '等待你的确认';
    case 'patrolling':
      return (label != null && label.isNotEmpty) ? label : (english ? 'Checking the list' : '正在按清单巡检');
    case 'working':
      final activeStep = view?.liveActivity?.plan?.steps
          .where((s) => s.status == 'inProgress' || s.status == 'in_progress')
          .firstOrNull;
      if (activeStep != null && activeStep.step.trim().isNotEmpty) {
        return activeStep.step.trim();
      }
      if (label != null && label.isNotEmpty) return label;
      return null;
    case 'warming':
      return (label != null && label.isNotEmpty) ? label : (english ? 'Preparing context' : '准备上下文中');
    case 'thinking':
      return (label != null && label.isNotEmpty) ? label : (english ? 'Thinking about a reply' : '正在思考回复');
    case 'celebrating':
      return '本轮已完成';
    case 'error':
      return '上轮执行出错';
    default:
      return null;
  }
}

/// 9 态切换防抖器：
/// - 紧急态（`waiting` / `error` / `warming` / `patrolling`）0ms 立即切换；
/// - 普通态最短停留 `minDwell`（默认 1500ms），避免高频工具调用导致头像抽搐；
/// - 切换智能体时调用 [reset] 立即清锁。
class TaskBotAvatarStateDebouncer {
  TaskBotAvatarStateDebouncer({
    this.minDwell = const Duration(milliseconds: 1500),
  });

  final Duration minDwell;
  String _current = 'idle';
  String? _pending;
  DateTime? _lastTransitionAt;
  Timer? _timer;

  String get current => _current;

  void reset({String initial = 'idle'}) {
    _timer?.cancel();
    _timer = null;
    _pending = null;
    _current = initial;
    _lastTransitionAt = null;
  }

  /// 输入候选状态；返回 `true` 表示当前状态立刻变更，否则若需延时切换则触发 [onDelayedChange]。
  bool update(
    String next, {
    required void Function(String applied) onDelayedChange,
    DateTime? now,
  }) {
    final effectiveNow = now ?? DateTime.now();
    if (next == _current) {
      _timer?.cancel();
      _timer = null;
      _pending = null;
      return false;
    }

    if (taskBotUrgentAvatarStates.contains(next) || _lastTransitionAt == null) {
      _apply(next, effectiveNow);
      return true;
    }

    final elapsed = effectiveNow.difference(_lastTransitionAt!);
    if (elapsed >= minDwell) {
      _apply(next, effectiveNow);
      return true;
    }

    _pending = next;
    _timer?.cancel();
    final remaining = minDwell - elapsed;
    _timer = Timer(remaining, () {
      final candidate = _pending;
      _timer = null;
      _pending = null;
      if (candidate != null && candidate != _current) {
        _apply(candidate, DateTime.now());
        onDelayedChange(candidate);
      }
    });
    return false;
  }

  void _apply(String next, DateTime timestamp) {
    _timer?.cancel();
    _timer = null;
    _pending = null;
    _current = next;
    _lastTransitionAt = timestamp;
  }

  void dispose() {
    _timer?.cancel();
    _timer = null;
    _pending = null;
  }
}
