import 'taskbot.dart';

enum TaskBoardRange {
  today('today', '今日'),
  week('7d', '近 7 天'),
  open('open', '未闭环');

  const TaskBoardRange(this.value, this.label);
  final String value, label;
}

enum BoardStatus {
  attention('待关注'),
  running('进行中'),
  done('已完成'),
  ignored('已忽略');

  const BoardStatus(this.label);
  final String label;
}

enum TaskAction {
  markDone('mark_done', '标记完成'),
  reopen('reopen', '重新打开'),
  ignore('ignore', '忽略'),
  restore('restore', '恢复');

  const TaskAction(this.value, this.label);
  final String value, label;
}

typedef _Json = Map<String, dynamic>;
Iterable<_Json> _items(dynamic value) =>
    value is List ? value.whereType<_Json>() : const [];
_Json _map(dynamic value) => value is _Json ? value : const {};
int _number(dynamic value) => value is num ? value.toInt() : 0;
String _text(dynamic value) => value is String ? value : '';
DateTime? _time(dynamic value) => DateTime.tryParse(_text(value));

class BoardPerson {
  BoardPerson.fromJson(_Json data)
    : botId = _text(data['botId']),
      name = _text(data['name']),
      busy = data['busy'] == true,
      laneCount = _number(data['laneCount']),
      avatar = data['avatar'] is _Json
          ? TaskBotAvatarConfig.fromJson(data['avatar'])
          : null;
  final String botId, name;
  final TaskBotAvatarConfig? avatar;
  final bool busy;
  final int laneCount;
}

class BoardStep extends BoardPerson {
  BoardStep.fromJson(_Json data)
    : id = _text(data['id']),
      col = _number(data['col']),
      seq = _number(data['seq']),
      state = _text(data['state']),
      role = _text(data['roleLabel']),
      summary = _text(data['summary']),
      artifact = _text(data['artifact']),
      at = _time(data['at']),
      startedAt = _time(data['startedAt']),
      durationMs = _number(data['durationMs']),
      super.fromJson(data);
  final String id, state, role, summary, artifact;
  final int col, seq, durationMs;
  final DateTime? at, startedAt;
}

class BoardTask {
  BoardTask.fromJson(_Json data)
    : id = _text(data['id']),
      groupId = _text(data['groupId']),
      groupName = _text(data['groupName']),
      rootSeq = _number(data['rootSeq']),
      latestSeq = _number(data['latestSeq']),
      title = _text(data['title']),
      fullTitle = _text(data['fullTitle']),
      summary = _text(data['summary']),
      artifact = _text(data['artifact']),
      source = _text(_map(data['dispatchedFrom'])['sourceBotName']),
      reason = _text(data['attentionReason']),
      canResume = data['canResume'] == true,
      resumeBlockReason = _text(data['resumeBlockReason']),
      resumeStrategy = _text(data['resumeStrategy']),
      mergeId = _text(data['mergeGroupId']),
      status = BoardStatus.values.firstWhere(
        (value) => value.name == data['effectiveStatus'],
        orElse: () => BoardStatus.attention,
      ),
      owner = BoardPerson.fromJson(_map(data['owner'])),
      createdAt = _time(data['createdAt']),
      updatedAt = _time(data['updatedAt']),
      steps = _items(
        data['steps'],
      ).map(BoardStep.fromJson).toList(growable: false),
      edges = [
        for (final edge in _items(data['edges']))
          (
            from: _text(edge['from']),
            to: _text(edge['to']),
            tone: _text(edge['tone']),
          ),
      ];
  final String id,
      groupId,
      groupName,
      title,
      fullTitle,
      summary,
      artifact,
      source,
      reason,
      mergeId;
  final bool canResume;
  final String resumeBlockReason, resumeStrategy;
  final int rootSeq, latestSeq;
  final BoardStatus status;
  final BoardPerson owner;
  final DateTime? createdAt, updatedAt;
  final List<BoardStep> steps;
  final List<({String from, String to, String tone})> edges;
}

class BoardMerge {
  BoardMerge.fromJson(_Json data)
    : id = _text(data['id']),
      groupId = _text(data['groupId']),
      primary = _text(data['primaryTaskId']),
      secondary = (data['secondaryTaskIds'] as List? ?? const [])
          .whereType<String>()
          .toList(),
      label = _text(data['label']),
      summary = _text(data['summary']),
      mergedAt = _time(data['mergedAt']);
  final String id, groupId, primary, label, summary;
  final List<String> secondary;
  final DateTime? mergedAt;
}

class BoardCounts {
  BoardCounts.fromJson(_Json data)
    : attention = _number(data['attentionCount']),
      running = _number(data['runningCount']),
      done = _number(data['doneCount']),
      todayDone = _number(data['todayDone']),
      todayTotal = _number(data['todayTotal']);
  final int attention, running, done, todayDone, todayTotal;
}

class TaskBoardBadge extends BoardCounts {
  TaskBoardBadge.fromJson(_Json data)
    : byGroup = _map(
        data['byGroup'],
      ).map((key, value) => MapEntry(key, BoardCounts.fromJson(_map(value)))),
      super.fromJson(data);
  final Map<String, BoardCounts> byGroup;
}

class TaskBoardVersion {
  const TaskBoardVersion({
    this.serverBootId,
    this.boardVersion,
    this.generatedAt,
  });
  TaskBoardVersion.fromJson(_Json data)
    : serverBootId = _text(data['serverBootId']),
      boardVersion = (data['boardVersion'] as num?)?.toInt(),
      generatedAt = _time(data['generatedAt']);

  final String? serverBootId;
  final int? boardVersion;
  final DateTime? generatedAt;
}

class TaskResumeResult {
  TaskResumeResult.fromJson(_Json data, {required this.alreadyRunning})
    : task = data['task'] is _Json
          ? BoardTask.fromJson(_map(data['task']))
          : null,
      strategy = _text(data['strategy']),
      messageSeq = _number(data['messageSeq']),
      rootSeq = _number(data['rootSeq']),
      version = TaskBoardVersion.fromJson(data);
  final bool alreadyRunning;
  final BoardTask? task;
  final String strategy;
  final int messageSeq, rootSeq;
  final TaskBoardVersion version;
}

class TaskBoardSnapshot {
  final TaskBoardVersion version;
  TaskBoardSnapshot.fromJson(_Json data)
    : version = TaskBoardVersion.fromJson(data),
      summary = BoardCounts.fromJson(_map(data['summary'])),
      groups = {
        for (final group in _items(data['groups']))
          _text(group['groupId']): (
            name: _text(group['name']),
            attention: _number(group['attentionCount']),
          ),
      },
      members = _items(
        data['activeMembers'],
      ).map(BoardPerson.fromJson).toList(),
      tasks = _items(data['tasks'])
          .map(BoardTask.fromJson)
          .where((task) => task.id.isNotEmpty && task.groupId.isNotEmpty)
          .toList(),
      merges = _items(data['mergeGroups']).map(BoardMerge.fromJson).toList(),
      more = {
        for (final status in BoardStatus.values)
          if (_map(data['hasMoreByColumn'])[status.name] == true) status,
      };
  final BoardCounts summary;
  final Map<String, ({String name, int attention})> groups;
  final List<BoardPerson> members;
  final List<BoardTask> tasks;
  final List<BoardMerge> merges;
  final Set<BoardStatus> more;
}
