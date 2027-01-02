import 'package:flutter_test/flutter_test.dart';
import 'package:rcodex_desktop/views/task_board/task_board_model.dart';
import 'package:rcodex_protocol/models/task_board.dart';

BoardTask task(
  String id, {
  String group = 'g',
  String status = 'done',
  int seq = 1,
}) => BoardTask.fromJson({
  'id': id,
  'groupId': group,
  'effectiveStatus': status,
  'latestSeq': seq,
  'updatedAt': '2026-12-15T12:00:00Z',
  'completedAt': '2026-12-16T00:00:00Z',
  'steps': [
    {'at': '2026-12-15T10:00:00Z', 'botId': id},
    {'startedAt': '2026-12-15T11:00:00Z'},
    {'at': 'bad'},
  ],
});

void main() {
  test('仅接受显式可继续，兼容旧响应与重启版本回零', () {
    expect(task('old').canResume, isFalse);
    expect(BoardTask.fromJson({'canResume': 'true'}).canResume, isFalse);
    final row = BoardTask.fromJson({
      'canResume': true,
      'resumeStrategy': 'retry_synthesis',
      'attentionReason': 'partial_cancelled',
    });
    expect(row.canResume, isTrue);
    expect(row.resumeStrategy, 'retry_synthesis');
    expect(attentionLabel(row.reason), '部分完成，待核对');
    final clock = BoardClock();
    bool accept(String boot, int version) => clock.accept(
      TaskBoardVersion(serverBootId: boot, boardVersion: version),
    );
    expect(
      clock.accept(TaskBoardVersion(generatedAt: DateTime.utc(2026))),
      isTrue,
    );
    expect(
      clock.accept(TaskBoardVersion(generatedAt: DateTime.utc(2025))),
      isFalse,
    );
    expect(accept('a', 4), isTrue);
    expect(accept('a', 3), isFalse);
    expect(accept('b', 0), isTrue);
    expect(accept('a', 5), isFalse);
  });

  test('最后执行时间不受手动完成影响，运行中取更新进度，同时间按序号降序', () {
    final rows = [task('a'), task('b', seq: 5), task('c', status: 'running')]
      ..sort(compareBoardTasks);
    expect(rows.map((row) => row.id), ['c', 'b', 'a']);
    expect(getTaskLastExecutedAt(rows.last), DateTime.utc(2026, 12, 15, 11));
    expect(getTaskLastExecutedAt(rows.first), DateTime.utc(2026, 12, 15, 12));
    expect(getTaskLastExecutedTimeMs(BoardTask.fromJson({})), 0);
    expect(
      getTaskLastExecutedAt(
        BoardTask.fromJson({'createdAt': '2026-12-01', 'updatedAt': 'bad'}),
      ),
      DateTime(2026, 12),
    );
    expect(formatShortBotLabel('战牛研发工程师 · 后端'), '战牛');
  });
  test('合并只消费同群任务一次，分段展示主线并保留紧急分支', () {
    final rows = [
      task('a'),
      task('b', status: 'attention'),
      task('b', group: 'other'),
      task('x', status: 'ignored'),
    ];
    final merge = BoardMerge.fromJson({
      'groupId': 'g',
      'primaryTaskId': 'a',
      'secondaryTaskIds': ['b', 'b', 'x'],
      'mergedAt': '2026-12-15T10:30:00Z',
    });
    expect(mergeTargets(rows.first, rows), [rows[1]]);
    final lanes = buildTaskBoardLaneUnits(rows, [merge, merge]);
    expect(lanes, hasLength(2));
    final lane = lanes.singleWhere((item) => item.merge != null);
    expect(lane.urgent, rows[1]);
    expect(lane.shared.length, 1);
    expect(lane.before(rows.first).length, 2);
  });
  test('五列以上折叠，三人以上收纳并行节点，成员反选不丢旧泳道', () {
    final steps = [
      for (var index = 0; index < 24; index++)
        BoardStep.fromJson({'col': index ~/ 4}),
    ];
    final cols = packBoardTaskSteps(steps);
    expect(cols.length, lessThanOrEqualTo(5));
    expect(cols[1].collapsed, isTrue);
    expect(cols.first.visible.length, 3);
    expect(cols.first.overflow.length, 1);
    expect(packBoardTaskSteps(steps, expanded: true).length, 6);
    final lanes = [
      for (var index = 0; index < 15; index++)
        BoardLane([task('$index', status: 'running')]),
    ];
    expect(visibleLanes(lanes).length, 12);
    expect(visibleLanes(lanes, focus: '14').last, lanes.last);
    expect(shouldShedFlowGpuLoad(lanes.take(2).toList()), isFalse);
    expect(shouldShedFlowGpuLoad(lanes.take(3).toList()), isTrue);
  });
}
