import 'dart:async';
import 'dart:io';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';
import 'package:rcodex_protocol/models/task_board.dart';
import 'package:rcodex_protocol/services/gateway_api_exception.dart';
import 'package:rcodex_protocol/services/gateway_api_task_board.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';
import '../../gateway/desktop_data.dart';
import '../../gateway/desktop_realtime.dart';
import '../../gateway/desktop_needs_input_store.dart';
import '../botgroups/botgroup_ui_helpers.dart';
import 'task_board_model.dart';

part 'task_board_cards.dart';
part 'task_board_drawer.dart';
part 'task_board_flow.dart';
part 'task_board_popover.dart';
part 'task_board_resume.dart';

class DesktopTaskBoard extends StatefulWidget {
  const DesktopTaskBoard({
    super.key,
    required this.data,
    required this.foreground,
    required this.onJump,
    this.initialGroupId,
    this.realtime,
    this.realtimeEvents,
    this.onBadgeSync,
    this.onClose,
    this.onGlobal,
    this.needsInputStore,
  });
  final DesktopData data;
  final DesktopRealtimeClient? realtime;
  final Stream<DesktopRealtimeEvent>? realtimeEvents;
  final bool foreground;
  final String? initialGroupId;
  final void Function(String groupId, int seq) onJump;
  final VoidCallback? onBadgeSync, onClose;
  final ValueChanged<String>? onGlobal;
  final DesktopNeedsInputStore? needsInputStore;
  @override
  State<DesktopTaskBoard> createState() => _BoardState();
}

class _BoardState extends State<DesktopTaskBoard> {
  void update(VoidCallback change) => setState(change);
  bool get drawer => widget.onClose != null;
  RcodexDesktopTokens get tokens => RcodexDesktopTokens.of(context);
  Timer? timer, _debounce;
  StreamSubscription<DesktopRealtimeEvent>? _events;
  StreamSubscription<DesktopRealtimeStatus>? _statuses;
  bool _pendingRealtimeReload = false;
  BoardClock _clock = BoardClock();
  final _resuming = <String>{};
  final _landed = <String, Timer>{};
  static const _landingDuration = Duration(milliseconds: 1200);
  void _clearLanding() {
    for (final timer in _landed.values) {
      timer.cancel();
    }
    _landed.clear();
  }

  ({String message, bool missing})? _resumeError;
  VoidCallback? _dismissResume;
  int epoch = 0, limit = 20;
  bool loading = false,
      writing = false,
      flow = false,
      allLanes = false,
      ignored = false,
      picking = false;
  String? group, error, focus;
  TaskBoardRange range = TaskBoardRange.today;
  BoardStatus mobile = BoardStatus.attention;
  final collapsed = <BoardStatus>{};
  final expanded = <String>{};
  TaskBoardSnapshot? snapshot;
  List<BoardTask> tasks = [];
  List<BoardLane> lanes = [];
  BoardTask? selected;
  BoardStep? step;
  Offset anchor = Offset.zero;
  final surface = GlobalKey();
  File? preferences;
  bool preferencesChanged = false;
  int scope = 0;
  static const _undoWindow = Duration(seconds: 6);
  int _undoGeneration = 0;
  Timer? _undoTimer;
  VoidCallback? _dismissUndo;

  @override
  void initState() {
    super.initState();
    _bindRealtime();
    start();
  }

  @override
  void didUpdateWidget(DesktopTaskBoard old) {
    super.didUpdateWidget(old);
    if (old.realtime != widget.realtime ||
        old.realtimeEvents != widget.realtimeEvents) {
      _bindRealtime();
      _poll();
    }
    if (old.data != widget.data ||
        old.initialGroupId != widget.initialGroupId) {
      start();
    } else if (old.foreground != widget.foreground) {
      syncTimer();
    }
  }

  @override
  void dispose() {
    _invalidateUndo();
    _dismissResume?.call();
    _clearLanding();
    unawaited(_events?.cancel());
    unawaited(_statuses?.cancel());
    _debounce?.cancel();
    timer?.cancel();
    epoch++;
    scope++;
    super.dispose();
  }

  void start() {
    _invalidateUndo();
    _dismissResume?.call();
    _resuming.clear();
    _clearLanding();
    _clock = BoardClock();
    scope++;
    epoch++;
    writing = false;
    loading = false;
    group = widget.initialGroupId;
    reset();
    syncTimer();
    if (!drawer) unawaited(readPreferences(scope, epoch));
  }

  Future<void> readPreferences(int generation, int request) async {
    try {
      final dir = await getApplicationSupportDirectory();
      if (!mounted || generation != scope) return;
      final file = preferences = File('${dir.path}/task-board-prefs');
      if (!await file.exists()) return;
      final saved = await file.readAsLines();
      if (!mounted ||
          generation != scope ||
          preferencesChanged ||
          request != epoch ||
          saved.length != 2 ||
          writing) {
        return;
      }
      final next = TaskBoardRange.values
          .where((item) => item.value == saved.first)
          .firstOrNull;
      setState(() => flow = saved.last == 'flow');
      if (next != null && next != range) {
        range = next;
        reset();
        load();
      }
    } on Exception {
      return;
    }
  }

  Future<void> savePreferences() async {
    if (drawer) return;
    preferencesChanged = true;
    try {
      await preferences?.writeAsString(
        '${range.value}\n${flow ? 'flow' : 'board'}',
      );
    } on FileSystemException {
      return;
    }
  }

  void _bindRealtime() {
    unawaited(_events?.cancel());
    unawaited(_statuses?.cancel());
    _statuses = widget.realtime?.statuses.listen((_) => _poll());
    _events = (widget.realtimeEvents ?? widget.realtime?.events)?.listen((
      event,
    ) {
      if (!mounted || !widget.foreground) return;
      switch (event) {
        case BotGroupUpdateEvent() when event.affectsBoard:
          if (group != null &&
              event.groupId != null &&
              group != event.groupId) {
            return;
          }
          _clock.accept(event.boardVersion);
        case BotGroupTaskBoardChangedEvent():
          if (group != null && group != event.groupId) return;
          _clock.accept(event.version);
        default:
          return;
      }
      if (_debounce?.isActive == true) return;
      _debounce = Timer(const Duration(milliseconds: 250), _refreshRealtime);
    });
  }

  void _refreshRealtime() {
    if (!mounted || !widget.foreground) return;
    if (loading || writing) {
      _pendingRealtimeReload = true;
    } else {
      unawaited(load(silent: true));
    }
  }

  void _poll() {
    timer?.cancel();
    if (!mounted || !widget.foreground) return;
    final connected =
        widget.realtime?.status == DesktopRealtimeStatus.connected;
    timer = Timer.periodic(Duration(seconds: connected ? 30 : 10), (_) {
      if (!loading && !writing) load(silent: true);
    });
  }

  void syncTimer() {
    _debounce?.cancel();
    _pendingRealtimeReload = false;
    _poll();
    if (!widget.foreground) {
      _clearLanding();
      epoch++;
      loading = false;
      return;
    }
    load();
  }

  void reset() {
    limit = drawer ? 30 : 20;
    snapshot = null;
    tasks = [];
    lanes = [];
    focus = null;
    allLanes = false;
    expanded.clear();
    collapsed.clear();
    closeDetails();
    error = null;
  }

  void closeDetails() {
    _resumeError = null;
    selected = null;
    step = null;
    picking = false;
    ignored = false;
  }

  void select(BoardTask task, Offset position, [BoardStep? target]) {
    final box = surface.currentContext!.findRenderObject()! as RenderBox;
    setState(() {
      closeDetails();
      selected = task;
      step = target;
      anchor = box.globalToLocal(position);
    });
  }

  void jump(BoardTask task, [BoardStep? target]) {
    final seq = target?.seq ?? 0;
    setState(closeDetails);
    widget.onJump(task.groupId, seq > 0 ? seq : task.rootSeq);
  }

  void filter(String? id, TaskBoardRange next) {
    if (writing) return;
    _invalidateUndo();
    setState(() {
      group = id;
      range = next;
      reset();
    });
    savePreferences();
    load();
  }

  Future<void> load({bool silent = false}) async {
    if (!widget.foreground || writing) return;
    _pendingRealtimeReload = false;
    final ticket = ++epoch;
    setState(() {
      loading = true;
      if (!silent) error = null;
    });
    try {
      final result = await widget.data.api.getTaskBoard(
        widget.data.endpoint,
        range: range,
        groupId: group,
        limitPerColumn: limit,
        includeIgnored: !drawer,
      );
      if (!mounted || ticket != epoch) return;
      if (!_clock.accept(result.version)) return;
      snapshot = result;
      error = null;
      tasks =
          result.tasks
              .where((task) => group == null || task.groupId == group)
              .toList()
            ..sort(compareBoardTasks);
      lanes = buildTaskBoardLaneUnits(tasks, result.merges);
      final old = selected;
      if (old != null) {
        final next = tasks
            .where((task) => task.groupId == old.groupId && task.id == old.id)
            .firstOrNull;
        // 保留失败浮窗的定位信息，操作权限只看当前快照。
        if (next == null &&
            _resumeError == null &&
            !_resuming.contains(old.id)) {
          closeDetails();
        } else {
          selected = next ?? old;
          if (next?.status == BoardStatus.running) _resumeError = null;
          step = next?.steps.where((item) => item.id == step?.id).firstOrNull;
        }
      }
    } catch (failure) {
      if (mounted && ticket == epoch) error = boardError(failure);
    } finally {
      if (mounted && ticket == epoch) {
        setState(() => loading = false);
        if (_pendingRealtimeReload) _refreshRealtime();
      }
    }
  }

  void _invalidateUndo() {
    _undoGeneration++;
    _undoTimer?.cancel();
    _undoTimer = null;
    _dismissUndo?.call();
    _dismissUndo = null;
  }

  void _showUndo(VoidCallback undo) {
    final generation = _undoGeneration;
    var expired = false;
    var consumed = false;
    // 有效期从写入成功开始，不依赖提示条入场、退场或无障碍模式的时长。
    _undoTimer = Timer(_undoWindow, () {
      expired = true;
      if (generation == _undoGeneration) _invalidateUndo();
    });
    _dismissUndo = DesktopToastHost.show(
      context,
      '任务状态已更新',
      duration: _undoWindow,
      action: (
        label: '撤销',
        onPressed: () {
          if (!mounted ||
              expired ||
              consumed ||
              generation != _undoGeneration) {
            return;
          }
          consumed = true;
          undo();
        },
      ),
    );
  }

  Future<void> write(
    Future<void> Function() action, {
    VoidCallback? undo,
  }) async {
    if (writing || !widget.foreground) return;
    _invalidateUndo();
    final ticket = scope;
    epoch++;
    setState(() {
      writing = true;
      loading = false;
      error = null;
    });
    try {
      await action();
      if (!mounted || ticket != scope) return;
      setState(() {
        writing = false;
        closeDetails();
      });
      widget.onBadgeSync?.call();
      if (undo != null) _showUndo(undo);
      await load(silent: true);
    } catch (failure) {
      if (mounted && ticket == scope) {
        setState(() {
          writing = false;
          error = boardError(failure);
          closeDetails();
        });
        if (_pendingRealtimeReload) _refreshRealtime();
      }
    }
  }

  void mutate(BoardTask task, TaskAction action) {
    if (_resuming.contains(task.id)) return;
    late final TaskAction previous;
    write(
      () async {
        previous = await widget.data.api.mutateTaskBoardTask(
          widget.data.endpoint,
          task,
          action,
        );
      },
      undo: () => write(
        () => widget.data.api.mutateTaskBoardTask(
          widget.data.endpoint,
          task,
          previous,
        ),
      ),
    );
  }

  String boardError(Object failure) {
    if (failure is GatewayApiException) {
      return switch (failure.code) {
        'botgroup_task_merge_conflict' => '请选择同群内未合并、未忽略的其他需求',
        'botgroup_task_merge_invalid' => '合并参数无效，请重新选择目标需求',
        'botgroup_task_not_found' ||
        'botgroup_task_merge_not_found' => '需求或合并分支不存在，请刷新后重试',
        'botgroup_not_found' => '协作群不存在或已移除',
        _ => failure.statusCode == 403 ? '无权访问该协作群' : '任务看板请求失败，请重试',
      };
    }
    return '无法更新任务看板，请检查连接后重试';
  }

  Widget button(String label, VoidCallback? action, {bool active = false}) =>
      DesktopButton(
        height: 28,
        selected: active,
        onPressed: writing ? null : action,
        child: Text(label, style: DesktopType.caption),
      );
  Widget icon(DesktopGlyph glyph, String label, VoidCallback? action) =>
      DesktopButton.icon(
        tooltip: label,
        onPressed: writing ? null : action,
        child: DesktopIcon(glyph, size: 15),
      );
  Widget header([double? availableWidth]) {
    final counts = snapshot?.summary;
    final groups = snapshot?.groups ?? const {};
    final inline = groups.entries.take(3);
    final overflow = groups.entries.skip(3);
    final activeOverflow = overflow
        .where((entry) => entry.key == group)
        .firstOrNull;
    final hidden = tasks
        .where((task) => task.status == BoardStatus.ignored)
        .length;
    final width = availableWidth ?? MediaQuery.sizeOf(context).width;
    final compact = width < 768;

    Widget segmentButton(
      String label,
      VoidCallback action, {
      bool active = false,
      DesktopGlyph? glyph,
    }) => DesktopButton(
      height: 28,
      selected: active,
      onPressed: writing ? null : action,
      padding: const EdgeInsets.symmetric(horizontal: 8),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        spacing: 4,
        children: [
          if (glyph != null) DesktopIcon(glyph, size: 13),
          Text(label, style: DesktopType.caption),
        ],
      ),
    );
    final title = Row(
      mainAxisSize: MainAxisSize.min,
      spacing: 8,
      children: [
        if (!compact) const DesktopIcon(DesktopGlyph.listChecks),
        Flexible(
          child: Text(
            '任务看板',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: DesktopType.title,
          ),
        ),
        if (widget.needsInputStore != null)
          ListenableBuilder(
            listenable: widget.needsInputStore!,
            builder: (context, _) {
              final count = widget.needsInputStore!.totalPendingCount;
              if (count <= 0) return const SizedBox.shrink();
              return DesktopBadge('待我处理 ($count)', tone: DesktopTone.warning);
            },
          ),
        if (!drawer && !compact && width >= 1240 && counts != null) ...[
          Text(
            counts.todayTotal == 0
                ? '今日暂无任务'
                : '今日 ${counts.todayDone}/${counts.todayTotal} 完成',
            style: DesktopType.caption.copyWith(color: tokens.textMuted),
          ),
          if (counts.todayTotal > 0)
            SizedBox(
              width: 80,
              child: LinearProgressIndicator(
                value: (counts.todayDone / counts.todayTotal).clamp(0, 1),
                color: tokens.semantic(DesktopTone.success).base,
                backgroundColor: tokens.muted,
                minHeight: 6,
                borderRadius: BorderRadius.circular(4),
              ),
            ),
        ],
      ],
    );
    final rangeSegment = DesktopSegmentedControl<TaskBoardRange>(
      value: range,
      onChanged: (next) {
        if (!writing) filter(group, next);
      },
      options: [
        for (final item in TaskBoardRange.values)
          if (!drawer || item != TaskBoardRange.open)
            (value: item, label: item.label, icon: null),
      ],
    );
    if (drawer) {
      return Container(
        width: double.infinity,
        height: DesktopMetrics.header,
        padding: const EdgeInsets.symmetric(horizontal: 14),
        child: Row(
          children: [
            Expanded(child: title),
            rangeSegment,
            const SizedBox(width: 4),
            if (widget.onGlobal != null)
              icon(
                DesktopGlyph.open,
                '打开全局任务看板',
                () => widget.onGlobal!(group!),
              ),
            icon(DesktopGlyph.refresh, '刷新任务看板', loading ? null : load),
            const SizedBox(width: 2),
          ],
        ),
      );
    }
    final groupSegment = groups.length > 1 || group != null
        ? Wrap(
            spacing: 4,
            children: [
              segmentButton(
                '全部',
                () => filter(null, range),
                active: group == null,
              ),
              for (final entry in inline)
                segmentButton(
                  entry.value.name,
                  () => filter(group == entry.key ? null : entry.key, range),
                  active: group == entry.key,
                ),
              if (overflow.isNotEmpty)
                MenuAnchor(
                  menuChildren: [
                    for (final entry in overflow)
                      MenuItemButton(
                        onPressed: writing
                            ? null
                            : () => filter(entry.key, range),
                        child: Text(entry.value.name),
                      ),
                  ],
                  builder: (context, controller, child) => DesktopButton(
                    kind: DesktopButtonKind.secondary,
                    tooltip: '筛选协作群',
                    height: 28,
                    onPressed: writing
                        ? null
                        : () => controller.isOpen
                              ? controller.close()
                              : controller.open(),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Flexible(
                          child: Text(
                            activeOverflow?.value.name ?? '更多群',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: DesktopType.caption,
                          ),
                        ),
                        const DesktopIcon(DesktopGlyph.chevronDown, size: 13),
                      ],
                    ),
                  ),
                ),
            ],
          )
        : const SizedBox.shrink();
    final modeSegment = DesktopSegmentedControl<bool>(
      height: 32,
      value: flow,
      onChanged: (next) {
        if (writing) return;
        setState(() {
          flow = next;
          closeDetails();
        });
        savePreferences();
      },
      options: const [
        (value: false, label: '看板', icon: null),
        (value: true, label: '流向', icon: null),
      ],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        DesktopPageHeader(
          title: title,
          actions: [
            if (!compact) rangeSegment,
            modeSegment,
            icon(DesktopGlyph.refresh, '刷新任务看板', loading ? null : load),
            if (hidden > 0)
              button(
                '已忽略 $hidden',
                () => setState(() {
                  closeDetails();
                  ignored = true;
                  anchor = Offset.zero;
                }),
              ),
          ],
        ),
        if (compact || groups.length > 1 || group != null)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
            child: Wrap(
              spacing: 6,
              runSpacing: 4,
              children: [groupSegment, if (compact) rangeSegment],
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) => drawer
      ? DesktopSheetShell(
          width: 380,
          header: header(),
          headerPadding: const EdgeInsets.only(right: 42),
          body: _content(),
          onClose: widget.onClose,
        )
      : _content();
  Widget _content() => ColoredBox(
    color: drawer ? tokens.surfaceL4 : tokens.surfaceL0,
    child: LayoutBuilder(
      builder: (context, box) => Shortcuts(
        shortcuts: const {
          SingleActivator(LogicalKeyboardKey.escape): DismissIntent(),
        },
        child: Actions(
          actions: {
            DismissIntent: CallbackAction<DismissIntent>(
              onInvoke: (_) {
                if (selected != null || ignored) {
                  setState(closeDetails);
                } else {
                  widget.onClose?.call();
                }
                return null;
              },
            ),
          },
          child: Focus(
            autofocus: true,
            child: Stack(
              key: surface,
              children: [
                Column(
                  children: [
                    if (!drawer) header(box.maxWidth),
                    if (loading && !writing && snapshot == null || writing)
                      const LinearProgressIndicator(minHeight: 2),
                    if (error != null)
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              error!,
                              style: DesktopType.caption.copyWith(
                                color: tokens
                                    .semantic(DesktopTone.danger)
                                    .foreground,
                              ),
                            ),
                          ),
                          button('重试', load),
                        ],
                      ),
                    Expanded(
                      child: snapshot == null
                          ? const SizedBox.shrink()
                          : drawer
                          ? drawerBody()
                          : flow
                          ? flowBody()
                          : cards(box.maxWidth),
                    ),
                    if (!drawer &&
                        snapshot?.more.isNotEmpty == true &&
                        limit < 100)
                      button(
                        '加载更多',
                        loading
                            ? null
                            : () {
                                limit += 20;
                                load();
                              },
                      ),
                  ],
                ),
                if (selected != null || ignored) details(box),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}
