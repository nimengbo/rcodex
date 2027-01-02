/// 「发起需求」统一启动台纯函数模型与草稿/防重入状态（对齐 Console `unified-launcher.ts`）。
library;

import 'dart:async';

import 'package:rcodex_protocol/models/auth_config.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_protocol/models/taskbot.dart';

import '../desktop_file_preview.dart';

const int kLauncherMaxRecentItems = 8;
const int kLauncherQuickRecentCount = 3;

enum LauncherMode {
  direct('direct', '直接对话'),
  taskbot('taskbot', '智能体'),
  botgroup('botgroup', '协作群');

  const LauncherMode(this.wireValue, this.label);
  final String wireValue;
  final String label;

  static LauncherMode fromWire(String? raw) => switch (raw?.trim()) {
    'taskbot' => LauncherMode.taskbot,
    'botgroup' => LauncherMode.botgroup,
    _ => LauncherMode.direct,
  };
}

enum LauncherSessionKind {
  development('development', '研发会话'),
  assistant('assistant', '日常助手');

  const LauncherSessionKind(this.wireValue, this.label);
  final String wireValue;
  final String label;
}

/// 同步防重入提交锁：按 Enter 或点击发送的同步代码路径即时加锁，杜绝连击双发。
final class LauncherSubmitGuard {
  bool _locked = false;

  bool get locked => _locked;

  bool tryAcquire() {
    if (_locked) return false;
    _locked = true;
    return true;
  }

  void release() {
    _locked = false;
  }
}

/// 按空间隔离持久化键（本机环回为 `local`，远程节点按规范化 origin 隔离）。
String launcherSpaceKey(AuthConfig? endpoint) {
  if (endpoint == null || isDesktopLocalEndpoint(endpoint)) return 'local';
  final uri = Uri.tryParse(endpoint.baseUrl.trim());
  if (uri == null || uri.host.isEmpty) return 'remote';
  final portPart = uri.hasPort ? ':${uri.port}' : '';
  return '${uri.scheme}://${uri.host}$portPart'.toLowerCase();
}

/// 去重并截断最近历史列表（新项置顶，上限 `kLauncherMaxRecentItems = 8`）。
List<String> recordRecentLauncherEntry(
  List<String> existing,
  String value, {
  int maxItems = kLauncherMaxRecentItems,
}) {
  final trimmed = value.trim();
  if (trimmed.isEmpty) return existing;
  final next = <String>[
    trimmed,
    for (final item in existing)
      if (item.trim().isNotEmpty && item.trim() != trimmed) item.trim(),
  ];
  return List.unmodifiable(next.take(maxItems));
}

final class LauncherPrefs {
  const LauncherPrefs({
    this.mode = LauncherMode.direct,
    this.lastBotId = '',
    this.lastGroupId = '',
    this.recentBotIds = const [],
    this.recentGroupIds = const [],
    this.recentWorkspaces = const [],
  });

  final LauncherMode mode;
  final String lastBotId;
  final String lastGroupId;
  final List<String> recentBotIds;
  final List<String> recentGroupIds;
  final List<String> recentWorkspaces;

  LauncherPrefs copyWith({
    LauncherMode? mode,
    String? lastBotId,
    String? lastGroupId,
    List<String>? recentBotIds,
    List<String>? recentGroupIds,
    List<String>? recentWorkspaces,
  }) => LauncherPrefs(
    mode: mode ?? this.mode,
    lastBotId: lastBotId ?? this.lastBotId,
    lastGroupId: lastGroupId ?? this.lastGroupId,
    recentBotIds: recentBotIds ?? this.recentBotIds,
    recentGroupIds: recentGroupIds ?? this.recentGroupIds,
    recentWorkspaces: recentWorkspaces ?? this.recentWorkspaces,
  );

  factory LauncherPrefs.fromJson(Map<String, dynamic>? json) {
    if (json == null) return const LauncherPrefs();
    List<String> readList(String key) {
      final raw = json[key];
      if (raw is! List) return const [];
      return raw
          .whereType<String>()
          .map((e) => e.trim())
          .where((e) => e.isNotEmpty)
          .take(kLauncherMaxRecentItems)
          .toList(growable: false);
    }

    return LauncherPrefs(
      mode: LauncherMode.fromWire(json['mode']?.toString()),
      lastBotId: json['lastBotId']?.toString().trim() ?? '',
      lastGroupId: json['lastGroupId']?.toString().trim() ?? '',
      recentBotIds: readList('recentBotIds'),
      recentGroupIds: readList('recentGroupIds'),
      recentWorkspaces: readList('recentWorkspaces'),
    );
  }

  Map<String, dynamic> toJson() => {
    'mode': mode.wireValue,
    'lastBotId': lastBotId,
    'lastGroupId': lastGroupId,
    'recentBotIds': recentBotIds,
    'recentGroupIds': recentGroupIds,
    'recentWorkspaces': recentWorkspaces,
  };
}

final class LauncherDraft {
  const LauncherDraft({
    this.prompt = '',
    this.mode = LauncherMode.direct,
    this.sessionKind = LauncherSessionKind.development,
    this.selectedBotId = '',
    this.selectedGroupId = '',
    this.workspacePath = '',
  });

  final String prompt;
  final LauncherMode mode;
  final LauncherSessionKind sessionKind;
  final String selectedBotId;
  final String selectedGroupId;
  final String workspacePath;

  LauncherDraft copyWith({
    String? prompt,
    LauncherMode? mode,
    LauncherSessionKind? sessionKind,
    String? selectedBotId,
    String? selectedGroupId,
    String? workspacePath,
  }) => LauncherDraft(
    prompt: prompt ?? this.prompt,
    mode: mode ?? this.mode,
    sessionKind: sessionKind ?? this.sessionKind,
    selectedBotId: selectedBotId ?? this.selectedBotId,
    selectedGroupId: selectedGroupId ?? this.selectedGroupId,
    workspacePath: workspacePath ?? this.workspacePath,
  );

  factory LauncherDraft.fromJson(Map<String, dynamic>? json) {
    if (json == null) return const LauncherDraft();
    return LauncherDraft(
      prompt: json['prompt']?.toString() ?? '',
      mode: LauncherMode.fromWire(json['mode']?.toString()),
      sessionKind: json['sessionKind'] == 'assistant'
          ? LauncherSessionKind.assistant
          : LauncherSessionKind.development,
      selectedBotId: json['selectedBotId']?.toString().trim() ?? '',
      selectedGroupId: json['selectedGroupId']?.toString().trim() ?? '',
      workspacePath: json['workspacePath']?.toString() ?? '',
    );
  }

  Map<String, dynamic> toJson() => {
    'prompt': prompt,
    'mode': mode.wireValue,
    'sessionKind': sessionKind.wireValue,
    'selectedBotId': selectedBotId,
    'selectedGroupId': selectedGroupId,
    'workspacePath': workspacePath,
  };
}

/// 跨视图草稿隔离核心函数：
/// - 从独立启动台发送成功时传 `clearDraft: true`，清空草稿并同步最近目标；
/// - 从会话 / 智能体 / 协作群视图发送消息时必须传 `clearDraft: false`，严禁误清独立启动台草稿！
({LauncherDraft draft, LauncherPrefs prefs}) applySentTargetToLauncherDraft({
  required LauncherDraft currentDraft,
  required LauncherPrefs currentPrefs,
  required LauncherMode mode,
  String? targetId,
  String? workspacePath,
  required bool clearDraft,
}) {
  var nextPrefs = currentPrefs.copyWith(mode: mode);
  final cleanTarget = targetId?.trim() ?? '';
  final cleanWs = workspacePath?.trim() ?? '';
  switch (mode) {
    case LauncherMode.direct:
      if (cleanWs.isNotEmpty) {
        nextPrefs = nextPrefs.copyWith(
          recentWorkspaces: recordRecentLauncherEntry(
            nextPrefs.recentWorkspaces,
            cleanWs,
          ),
        );
      }
    case LauncherMode.taskbot:
      if (cleanTarget.isNotEmpty) {
        nextPrefs = nextPrefs.copyWith(
          lastBotId: cleanTarget,
          recentBotIds: recordRecentLauncherEntry(
            nextPrefs.recentBotIds,
            cleanTarget,
          ),
        );
      }
    case LauncherMode.botgroup:
      if (cleanTarget.isNotEmpty) {
        nextPrefs = nextPrefs.copyWith(
          lastGroupId: cleanTarget,
          recentGroupIds: recordRecentLauncherEntry(
            nextPrefs.recentGroupIds,
            cleanTarget,
          ),
        );
      }
  }

  final nextDraft = clearDraft ? currentDraft.copyWith(prompt: '') : currentDraft;
  return (draft: nextDraft, prefs: nextPrefs);
}

/// 智能体排序：最近使用优先 → 运行中 → 名称字典序。
List<TaskBotModel> rankLauncherTaskBots(
  List<TaskBotModel> bots,
  List<String> recentIds,
) {
  final rank = <String, int>{
    for (var i = 0; i < recentIds.length; i++) recentIds[i]: i,
  };
  final copy = bots.where((b) => b.enabled).toList();
  copy.sort((a, b) {
    final ra = rank[a.id];
    final rb = rank[b.id];
    if (ra != null && rb != null) return ra.compareTo(rb);
    if (ra != null) return -1;
    if (rb != null) return 1;
    if (a.isRunning != b.isRunning) return a.isRunning ? -1 : 1;
    return a.name.compareTo(b.name);
  });
  return List.unmodifiable(copy);
}

/// 协作群排序：最近使用优先 → 名称字典序。
List<BotGroupModel> rankLauncherBotGroups(
  List<BotGroupModel> groups,
  List<String> recentIds,
) {
  final rank = <String, int>{
    for (var i = 0; i < recentIds.length; i++) recentIds[i]: i,
  };
  final copy = groups.where((g) => g.enabled).toList();
  copy.sort((a, b) {
    final ra = rank[a.id];
    final rb = rank[b.id];
    if (ra != null && rb != null) return ra.compareTo(rb);
    if (ra != null) return -1;
    if (rb != null) return 1;
    return a.name.compareTo(b.name);
  });
  return List.unmodifiable(copy);
}

/// 从输入文本提取有效协作群 `@handle` 列表（对齐 `@all`/`@全体成员` 与成员句柄/显示名）。
List<String> extractBotGroupMentionHandles(
  String text,
  List<BotGroupMemberModel> members,
) {
  if (text.isEmpty || members.isEmpty) return const [];
  final handles = <String>{};
  final matches = RegExp(r'@([^\s@,，、；;：:。！？!?]+)').allMatches(text);
  for (final match in matches) {
    final token = (match.group(1) ?? '').trim();
    if (token.isEmpty) continue;
    final lower = token.toLowerCase();
    if (lower == 'all' || token == '全体成员' || token == '所有人') {
      handles.add('all');
      continue;
    }
    for (final member in members) {
      if (member.handle.toLowerCase() == lower ||
          member.displayName.toLowerCase() == lower) {
        handles.add(member.handle);
        break;
      }
    }
  }
  return List.unmodifiable(handles);
}

/// 独立启动台草稿落盘防抖器（默认 300ms，支持切模式/提交/销毁时立即 flush 或丢弃）。
final class LauncherDraftDebouncer {
  LauncherDraftDebouncer({
    required this.onCommit,
    this.delay = const Duration(milliseconds: 300),
  });

  final void Function(LauncherDraft draft) onCommit;
  final Duration delay;

  Timer? _timer;
  LauncherDraft? _pending;

  LauncherDraft? get pending => _pending;
  bool get hasPending => _pending != null;

  void schedule(LauncherDraft nextDraft) {
    _pending = nextDraft;
    _timer?.cancel();
    _timer = Timer(delay, flush);
  }

  void flush() {
    _timer?.cancel();
    _timer = null;
    final current = _pending;
    _pending = null;
    if (current != null) onCommit(current);
  }

  void discard() {
    _timer?.cancel();
    _timer = null;
    _pending = null;
  }

  /// 取出并清空当前待落盘草稿（供 `dispose` / `didUpdateWidget` 延迟异步提交，避免构建/卸载阶段同步触发父级 `setState`）。
  LauncherDraft? takePending() {
    _timer?.cancel();
    _timer = null;
    final current = _pending;
    _pending = null;
    return current;
  }

  void dispose() => flush();
}
