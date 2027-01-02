import 'dart:math' as math;
import 'package:rcodex_protocol/models/task_board.dart';

String formatShortBotLabel(String raw) {
  final label = raw
      .split('·')
      .first
      .trim()
      .replaceFirstMapped(
        RegExp(r'([\u4e00-\u9fff])(?:\s*-\s*|\s+)[A-Za-z][A-Za-z0-9_-]*$'),
        (match) => match[1]!,
      );
  final short = label.replaceFirst(RegExp(r'(研发|开发)工程师$'), '').trim();
  return short.length >= 2 ? short : label;
}

String relativeTime(DateTime? date, {DateTime? now}) {
  if (date == null) return '';
  final age = (now ?? DateTime.now()).difference(date);
  if (age.inMinutes < 1) return '刚刚';
  if (age.inHours < 1) return '${age.inMinutes}m';
  if (age.inDays < 1) return '${age.inHours}h';
  final local = date.toLocal();
  return age.inDays == 1 ? '昨天' : '${local.month}/${local.day}';
}

String durationLabel(int ms) {
  if (ms <= 0) return '';
  final seconds = math.max(1, (ms / 1000).round());
  final minutes = seconds ~/ 60;
  if (minutes == 0) return '${seconds}s';
  if (minutes < 60) return '${minutes}m';
  return '${minutes ~/ 60}h${minutes % 60 == 0 ? '' : '${minutes % 60}m'}';
}

// 一个快照内卡片、排序与合并泳道复用结果；释放任务后不保留历史缓存。
final _lastRun = Expando<DateTime>('lastRun');
DateTime? getTaskLastExecutedAt(BoardTask task) {
  final cached = _lastRun[task];
  if (cached != null) return cached;
  DateTime? latest;
  void include(DateTime? date) {
    if (date != null &&
        date.millisecondsSinceEpoch > 0 &&
        (latest == null || date.isAfter(latest!))) {
      latest = date;
    }
  }

  var running = task.status == BoardStatus.running;
  for (final step in task.steps) {
    include(step.at);
    include(step.startedAt);
    running = running || step.state == 'running';
  }
  if (latest == null) {
    include(task.createdAt);
    include(task.updatedAt);
  } else if (running) {
    include(task.updatedAt);
  }
  return _lastRun[task] = latest;
}

int getTaskLastExecutedTimeMs(BoardTask task) =>
    getTaskLastExecutedAt(task)?.millisecondsSinceEpoch ?? 0;
int _seq(BoardTask task) => math.max(task.rootSeq, task.latestSeq);
int compareBoardTasks(BoardTask first, BoardTask second) {
  final time = getTaskLastExecutedTimeMs(
    second,
  ).compareTo(getTaskLastExecutedTimeMs(first));
  return time != 0 ? time : _seq(second).compareTo(_seq(first));
}

String attentionLabel(String reason) => switch (reason) {
  'waiting_user' => '待拍板',
  'error_interrupted' => '已中断',
  'partial_cancelled' => '部分完成，待核对',
  'unclaimed' => '无人认领',
  _ => '待关注',
};

List<BoardTask> mergeTargets(BoardTask source, Iterable<BoardTask> tasks) {
  bool eligible(BoardTask task) =>
      task.status != BoardStatus.ignored && task.mergeId.isEmpty;
  if (!eligible(source)) return [];
  return tasks
      .where(
        (task) =>
            eligible(task) &&
            task.groupId == source.groupId &&
            task.id != source.id,
      )
      .toList()
    ..sort(compareBoardTasks);
}

class StepColumn {
  StepColumn(this.steps, {this.collapsed = false});
  final List<BoardStep> steps;
  final bool collapsed;
  Iterable<BoardStep> get visible => steps.take(3);
  Iterable<BoardStep> get overflow => steps.skip(3);
}

List<StepColumn> packBoardTaskSteps(
  Iterable<BoardStep> steps, {
  bool expanded = false,
}) {
  final groups = <int, List<BoardStep>>{};
  for (final step in steps) {
    (groups[step.col] ??= []).add(step);
  }
  final keys = groups.keys.toList()..sort();
  final columns = [for (final key in keys) StepColumn(groups[key]!)];
  if (expanded || columns.length <= 5) return columns;
  return [
    columns.first,
    StepColumn(
      columns
          .sublist(1, columns.length - 2)
          .expand((col) => col.steps)
          .toList(),
      collapsed: true,
    ),
    ...columns.skip(columns.length - 2),
  ];
}

class BoardLane {
  BoardLane(this.tasks, [this.merge]);
  final List<BoardTask> tasks;
  final BoardMerge? merge;
  BoardTask get primary => tasks.first;
  late final int seq = tasks.map(_seq).reduce(math.max);
  late final int time = tasks.map(getTaskLastExecutedTimeMs).reduce(math.max);
  late final Set<String> participants = {
    for (final task in tasks) ...[
      task.owner.botId,
      ...task.steps.map((step) => step.botId),
    ],
  }..remove('');
  late final BoardTask urgent =
      (tasks.toList()..sort((first, second) {
            final status = first.status.index.compareTo(second.status.index);
            if (status != 0) return status;
            if (first.status != BoardStatus.attention) {
              return compareBoardTasks(first, second);
            }
            const reasons = {
              'waiting_user': 0,
              'error_interrupted': 1,
              'partial_cancelled': 1,
              'unclaimed': 2,
            };
            final reason = (reasons[first.reason] ?? 9).compareTo(
              reasons[second.reason] ?? 9,
            );
            return reason == 0 ? compareBoardTasks(first, second) : reason;
          }))
          .first;
  bool _after(BoardStep step) =>
      merge?.mergedAt != null &&
      (step.startedAt ?? step.at)?.isAfter(merge!.mergedAt!) == true;
  Iterable<BoardStep> before(BoardTask task) =>
      task.steps.where((step) => !_after(step));
  Iterable<BoardStep> get shared => primary.steps.where(_after);
}

List<BoardLane> buildTaskBoardLaneUnits(
  List<BoardTask> tasks,
  List<BoardMerge> merges,
) {
  final remaining = {
    for (final task in tasks)
      if (task.status != BoardStatus.ignored) (task.groupId, task.id): task,
  };
  final lanes = <BoardLane>[];
  for (final merge in merges) {
    final primary = remaining[(merge.groupId, merge.primary)];
    if (primary == null) continue;
    final others = [
      for (final id in merge.secondary.toSet())
        if (id != merge.primary) ?remaining[(merge.groupId, id)],
    ]..sort(compareBoardTasks);
    if (others.isEmpty) continue;
    final members = [primary, ...others];
    for (final task in members) {
      remaining.remove((task.groupId, task.id));
    }
    lanes.add(BoardLane(members, merge));
  }
  lanes.addAll(remaining.values.map((task) => BoardLane([task])));
  return lanes..sort(
    (first, second) => second.time == first.time
        ? second.seq.compareTo(first.seq)
        : second.time.compareTo(first.time),
  );
}

List<BoardLane> visibleLanes(
  List<BoardLane> lanes, {
  String? focus,
  bool showAll = false,
}) => [
  for (final (index, lane) in lanes.indexed)
    if (showAll || index < 12 || lane.participants.contains(focus)) lane,
];
bool shouldShedFlowGpuLoad(List<BoardLane> lanes) =>
    lanes
        .where((lane) => lane.urgent.status == BoardStatus.running)
        .take(3)
        .length >=
    3;

class BoardClock {
  String? _boot;
  int _version = -1;
  DateTime? _generated;
  final _retired = <String>{};

  bool accept(TaskBoardVersion value) {
    final boot = value.serverBootId;
    final version = value.boardVersion;
    final generated = value.generatedAt;
    if (boot != null && boot.isNotEmpty && version != null) {
      if (_retired.contains(boot)) return false;
      if (boot != _boot) {
        if (_boot != null) _retired.add(_boot!);
        _boot = boot;
        _version = -1;
        _generated = null;
      }
      if (version < _version) return false;
      _version = version;
    } else if (generated != null) {
      if (_generated != null && generated.isBefore(_generated!)) return false;
      _generated = generated;
    }
    return true;
  }
}
