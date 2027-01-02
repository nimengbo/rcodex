/// 「发起需求」统一启动台视图（1:1 对齐 Wave 1 UX/UI 规范：direct / taskbot / botgroup 三模式、
/// `@` 提及浮层、IME 守卫、同步防重入提交锁、按 spaceKey 隔离草稿与最近目标）。
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_protocol/models/botgroup.dart';
import 'package:rcodex_protocol/models/taskbot.dart';
import 'package:rcodex_protocol/models/session_attachment.dart';
import 'package:rcodex_protocol/services/gateway_api.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../../gateway/desktop_data.dart';
import '../desktop_avatar_resolver.dart';
import '../sessions/session_create_draft.dart';
import 'launcher_theme.dart';
import 'unified_launcher_model.dart';

part 'unified_launcher_parts.dart';
part 'launcher_executor_panel.dart';

final class DesktopUnifiedLauncherView extends StatefulWidget {
  const DesktopUnifiedLauncherView({
    super.key,
    required this.data,
    required this.draft,
    required this.prefs,
    required this.onDraftChanged,
    required this.onPrefsChanged,
    required this.onOpenedSession,
    required this.onOpenedTaskBot,
    required this.onOpenedBotGroup,
    this.onOpenMarketplace,
    this.onOpenTaskBots,
    this.onOpenGroups,
    this.onOpenProviders,
    this.initialBots,
    this.initialGroups,
  });

  final DesktopData data;
  final LauncherDraft draft;
  final LauncherPrefs prefs;
  final ValueChanged<LauncherDraft> onDraftChanged;
  final ValueChanged<LauncherPrefs> onPrefsChanged;
  final ValueChanged<DesktopEntry> onOpenedSession;
  final ValueChanged<String> onOpenedTaskBot;
  final ValueChanged<String> onOpenedBotGroup;
  final VoidCallback? onOpenMarketplace, onOpenTaskBots, onOpenGroups;
  final VoidCallback? onOpenProviders;
  final List<TaskBotModel>? initialBots;
  final List<BotGroupModel>? initialGroups;

  @override
  State<DesktopUnifiedLauncherView> createState() =>
      _DesktopUnifiedLauncherViewState();
}

final class _DesktopUnifiedLauncherViewState
    extends State<DesktopUnifiedLauncherView> {
  final _promptController = TextEditingController();
  final _promptFocus = FocusNode();
  final _submitGuard = LauncherSubmitGuard();

  List<TaskBotModel> _bots = const [];
  List<BotGroupModel> _groups = const [];
  bool _loadingTargets = false;
  bool _botsFailed = false, _groupsFailed = false;

  // 协作群 @ 提及候选浮层状态（切群或切模式必须立即关闭，严禁串群误插）
  bool _mentionOpen = false;
  String _mentionQuery = '';
  int _mentionStart = -1;
  int _mentionActiveIndex = 0;

  // Round 2 QA P2 收口：输入草稿落盘 300ms 防抖，切模式/提交/销毁时立即 flush 零丢字。
  late final LauncherDraftDebouncer _draftDebouncer = LauncherDraftDebouncer(
    onCommit: (draft) => widget.onDraftChanged(draft),
  );

  void _scheduleDraftPersist(LauncherDraft nextDraft) =>
      _draftDebouncer.schedule(nextDraft);

  void _flushPendingDraftDeferred(ValueChanged<LauncherDraft> callback) {
    final pending = _draftDebouncer.takePending();
    if (pending == null) return;
    scheduleMicrotask(() => callback(pending));
  }

  void _discardPendingDraft() => _draftDebouncer.discard();

  void _updateView(VoidCallback change) => setState(change);
  @override
  void initState() {
    super.initState();
    _promptController.text = widget.draft.prompt;
    _promptController.addListener(_onPromptEdited);
    if (widget.initialBots != null) _bots = widget.initialBots!;
    if (widget.initialGroups != null) _groups = widget.initialGroups!;
    if (widget.initialBots == null || widget.initialGroups == null) {
      unawaited(_loadTargets());
    }
  }

  LauncherDraft get _effectiveDraft => _draftDebouncer.pending ?? widget.draft;

  void _commitDraftImmediately(LauncherDraft nextDraft) {
    _discardPendingDraft();
    if (nextDraft.mode != widget.draft.mode ||
        nextDraft.selectedGroupId != widget.draft.selectedGroupId) {
      _closeMention();
    }
    widget.onDraftChanged(nextDraft.copyWith(prompt: _promptController.text));
    if (nextDraft.mode != widget.draft.mode) {
      widget.onPrefsChanged(widget.prefs.copyWith(mode: nextDraft.mode));
    }
  }

  @override
  void didUpdateWidget(covariant DesktopUnifiedLauncherView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!_draftDebouncer.hasPending &&
        oldWidget.draft.prompt != widget.draft.prompt &&
        _promptController.text != widget.draft.prompt) {
      _promptController.text = widget.draft.prompt;
    }
    if (!identical(oldWidget.data, widget.data)) {
      _flushPendingDraftDeferred(oldWidget.onDraftChanged);
      _closeMention();
      unawaited(_loadTargets());
    }
  }

  @override
  void dispose() {
    _flushPendingDraftDeferred(widget.onDraftChanged);
    _promptController.removeListener(_onPromptEdited);
    _promptController.dispose();
    _promptFocus.dispose();
    super.dispose();
  }

  Future<void> _loadTargets() async {
    final data = widget.data;
    setState(() => _loadingTargets = true);
    final api = data.api;
    final (bots, groups) = await (
      api
          .fetchTaskBots(data.endpoint)
          .then<List<TaskBotModel>?>((v) => v, onError: (_) => null),
      api
          .fetchBotGroups(data.endpoint)
          .then<List<BotGroupModel>?>((v) => v, onError: (_) => null),
    ).wait;
    if (!mounted || !identical(widget.data, data)) return;
    setState(() {
      _botsFailed = bots == null;
      _groupsFailed = groups == null;
      _bots = bots ?? const [];
      _groups = groups ?? const [];
      _loadingTargets = false;
    });
  }

  BotGroupModel? _selectedGroup() {
    final ranked = rankLauncherBotGroups(_groups, widget.prefs.recentGroupIds);
    if (ranked.isEmpty) return null;
    final desired = widget.draft.selectedGroupId.isNotEmpty
        ? widget.draft.selectedGroupId
        : widget.prefs.lastGroupId;
    return ranked.firstWhere(
      (g) => g.id == desired,
      orElse: () => ranked.first,
    );
  }

  TaskBotModel? _selectedBot() {
    final ranked = rankLauncherTaskBots(_bots, widget.prefs.recentBotIds);
    if (ranked.isEmpty) return null;
    final desired = widget.draft.selectedBotId.isNotEmpty
        ? widget.draft.selectedBotId
        : widget.prefs.lastBotId;
    return ranked.firstWhere(
      (b) => b.id == desired,
      orElse: () => ranked.first,
    );
  }

  void _closeMention() {
    if (!_mentionOpen && _mentionQuery.isEmpty && _mentionStart == -1) return;
    setState(() {
      _mentionOpen = false;
      _mentionQuery = '';
      _mentionStart = -1;
      _mentionActiveIndex = 0;
    });
  }

  void _onPromptEdited() {
    if (_submitGuard.locked) return;
    final text = _promptController.text;
    final currentDraft = _effectiveDraft;
    if (text != currentDraft.prompt) {
      _scheduleDraftPersist(currentDraft.copyWith(prompt: text));
    }
    if (widget.draft.mode != LauncherMode.botgroup ||
        _selectedGroup() == null) {
      _closeMention();
      return;
    }
    final sel = _promptController.selection;
    if (!sel.isValid || !sel.isCollapsed) {
      _closeMention();
      return;
    }
    final before = text.substring(0, sel.baseOffset);
    final atIdx = before.lastIndexOf('@');
    if (atIdx < 0) {
      _closeMention();
      return;
    }
    final tail = before.substring(atIdx + 1);
    if (tail.contains(RegExp(r'\s'))) {
      _closeMention();
      return;
    }
    setState(() {
      _mentionOpen = true;
      _mentionStart = atIdx;
      _mentionQuery = tail.toLowerCase();
      _mentionActiveIndex = 0;
    });
  }

  List<({String handle, String label})> _mentionCandidates() {
    final group = _selectedGroup();
    if (group == null) return const [];
    final all = <({String handle, String label})>[
      (handle: 'all', label: '全体成员'),
      for (final m in group.members)
        if (m.available)
          (handle: m.handle, label: '${m.displayName} (@${m.handle})'),
    ];
    if (_mentionQuery.isEmpty) return all;
    return all
        .where(
          (item) =>
              item.handle.toLowerCase().contains(_mentionQuery) ||
              item.label.toLowerCase().contains(_mentionQuery),
        )
        .toList(growable: false);
  }

  void _insertMention(String handle) {
    final text = _promptController.text;
    final selEnd = _promptController.selection.isValid
        ? _promptController.selection.baseOffset
        : text.length;
    final start = _mentionStart >= 0 && _mentionStart <= selEnd
        ? _mentionStart
        : selEnd;
    final insertText = '@$handle ';
    final updated = text.replaceRange(start, selEnd, insertText);
    _promptController.value = TextEditingValue(
      text: updated,
      selection: TextSelection.collapsed(offset: start + insertText.length),
    );
    _closeMention();
    _promptFocus.requestFocus();
  }

  void _insertAtSign() {
    final value = _promptController.value;
    final selection = value.selection;
    final start = selection.isValid ? selection.start : value.text.length;
    final end = selection.isValid ? selection.end : start;
    _promptController.value = TextEditingValue(
      text: value.text.replaceRange(start, end, '@'),
      selection: TextSelection.collapsed(offset: start + 1),
    );
  }

  void _finish({String? targetId}) {
    final draft = _effectiveDraft;
    _promptController.clear();
    _closeMention();
    _discardPendingDraft();
    final updated = applySentTargetToLauncherDraft(
      currentDraft: draft,
      currentPrefs: widget.prefs,
      mode: draft.mode,
      workspacePath: draft.sessionKind == LauncherSessionKind.development
          ? draft.workspacePath
          : null,
      targetId: targetId,
      clearDraft: true,
    );
    widget.onDraftChanged(updated.draft);
    widget.onPrefsChanged(updated.prefs);
  }

  Future<void> _sendTarget(
    String text,
    List<PendingSessionAttachmentModel> files,
  ) async {
    if (!_submitGuard.tryAcquire()) throw StateError('发送中');
    final data = widget.data;
    try {
      if (widget.draft.mode == LauncherMode.taskbot) {
        final bot = _selectedBot();
        if (bot == null) throw StateError('请选择智能体');
        final attachments = files.isEmpty
            ? const <SessionAttachmentModel>[]
            : await data.api.uploadTaskBotAttachments(
                data.endpoint,
                botId: bot.id,
                files: files,
              );
        if (!mounted || data != widget.data) return;
        await data.api.sendTaskBotChatMessage(
          data.endpoint,
          bot.id,
          content: text,
          attachments: attachments,
        );
        if (!mounted || data != widget.data) return;
        _finish(targetId: bot.id);
        widget.onOpenedTaskBot(bot.id);
      } else {
        final group = _selectedGroup();
        if (group == null) throw StateError('请选择协作群');
        final mentions = extractBotGroupMentionHandles(text, group.members);
        await data.sendBotGroupMessageRich(
          group.id,
          content: text,
          files: files,
          mentions: mentions.isEmpty ? null : mentions,
          preferQueue: group.stats.activeWorkerCount > 0,
        );
        if (!mounted || data != widget.data) return;
        _finish(targetId: group.id);
        widget.onOpenedBotGroup(group.id);
      }
    } finally {
      _submitGuard.release();
    }
  }

  @override
  Widget build(BuildContext context) {
    final mode = widget.draft.mode;
    final bot = mode == LauncherMode.taskbot ? _selectedBot() : null;
    final group = mode == LauncherMode.botgroup ? _selectedGroup() : null;
    final candidates = _mentionOpen && group != null
        ? _mentionCandidates()
        : const <({String handle, String label})>[];
    final theme = Theme.of(context);
    return Theme(
      data: theme.copyWith(
        extensions: [...theme.extensions.values, launcherTokens(context)],
      ),
      child: SessionCreateDraft(
        data: widget.data,
        active: true,
        recentWorkspaces: widget.prefs.recentWorkspaces,
        initialWorkspace: widget.draft.workspacePath,
        onOpenProviders: widget.onOpenProviders,
        onCreated: (session) {
          _finish();
          widget.onOpenedSession(DesktopData.sessionEntry(session));
        },
        launcher: (
          draft: widget.draft,
          input: _promptController,
          focus: _promptFocus,
          onKey: _handleKeyEvent,
          mentions: candidates.isEmpty
              ? null
              : _buildMentionPopup(RcodexDesktopTokens.of(context), candidates),
          insertMention: _insertAtSign,
          ready: mode == LauncherMode.direct || bot != null || group != null,
          busyCount: group?.stats.activeWorkerCount ?? 0,
          label: mode == LauncherMode.direct
              ? null
              : _TargetLabel(
                  bot: bot,
                  group: group,
                  data: widget.data,
                  mode: mode,
                ),
          panel: (close, models) => _LauncherExecutorPanel(
            mode: mode,
            models: models,
            data: widget.data,
            bots: rankLauncherTaskBots(_bots, widget.prefs.recentBotIds),
            groups: rankLauncherBotGroups(_groups, widget.prefs.recentGroupIds),
            selectedBot: bot?.id,
            selectedGroup: group?.id,
            busy: _loadingTargets,
            botsFailed: _botsFailed,
            groupsFailed: _groupsFailed,
            refresh: _loadTargets,
            onOpenMarketplace: widget.onOpenMarketplace,
            onOpenGroups: widget.onOpenGroups,
            onOpenTaskBots: widget.onOpenTaskBots,
            close: close,
            select: (nextMode, id) {
              close();
              _commitDraftImmediately(
                _effectiveDraft.copyWith(
                  mode: nextMode,
                  selectedBotId: nextMode == LauncherMode.taskbot ? id : null,
                  selectedGroupId: nextMode == LauncherMode.botgroup
                      ? id
                      : null,
                ),
              );
            },
          ),
          update: _commitDraftImmediately,
          send: _sendTarget,
        ),
      ),
    );
  }
}
