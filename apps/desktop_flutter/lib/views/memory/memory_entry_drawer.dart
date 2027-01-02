/// 右侧记忆详情抽屉（宽 520px 三段式，1:1 对齐 Console memory-entry-drawer.tsx）。
/// - 默认读取 L1 概览，支持 L0/L1/L2 按需读取与 token 估算显示；
/// - 元信息面板（记忆路径复制、关联代码路径、来源引用、基线提交）；
/// - 内联「晋升规范」流、编辑态跨域迁移、过期态刷新基线勾选与 409 版本冲突提示；
/// - 移除多余的「标记过期」按钮，置顶条遗忘强制二次确认。
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import 'memory_create_dialog.dart';
import 'memory_domain_badge.dart';
import 'memory_entry_list_view.dart';
import 'memory_v2_models.dart';
part 'memory_entry_panels.dart';

final class MemoryEntryDrawer extends StatefulWidget {
  const MemoryEntryDrawer({
    super.key,
    required this.entry,
    required this.client,
    required this.projects,
    required this.groups,
    required this.bots,
    required this.onClose,
    required this.onChanged,
    required this.onForget,
    required this.onJumpToProposal,
  });

  final MemoryV2Entry entry;
  final MemoryV2Client client;
  final List<({String id, String name})> projects;
  final List<({String id, String name})> groups;
  final List<({String id, String name})> bots;
  final VoidCallback onClose;
  final VoidCallback onChanged;
  final Future<void> Function(MemoryV2Entry entry) onForget;
  final ValueChanged<String> onJumpToProposal;

  @override
  State<MemoryEntryDrawer> createState() => _MemoryEntryDrawerState();
}

class _MemoryEntryDrawerState extends State<MemoryEntryDrawer> {
  late MemoryV2Entry _entry;
  String _level = 'overview'; // 默认 L1 概览
  bool _loadingContent = false;
  MemoryEntryContentResult? _contentResult;
  String _fullBodyCache = '';
  bool _copiedUri = false;

  bool _editing = false;
  bool _saving = false;
  bool _conflict409 = false;
  String? _error;

  late TextEditingController _titleController;
  late TextEditingController _bodyController;
  late TextEditingController _pathsController;
  late String _editScope;
  late String _editKind;
  String? _editProjectId;
  String? _editGroupId;
  String? _editBotId;
  bool _refreshBaseline = false;

  bool _promoting = false;
  bool _submittingProposal = false;
  late String _promoteTargetType;
  final _promoteRationaleController = TextEditingController();
  String? _createdProposalId;

  bool get _editDirty {
    if (!_editing) return false;
    return _titleController.text.trim() != _entry.title ||
        _bodyController.text.trim() != _fullBodyCache.trim() ||
        _editScope != _entry.scope ||
        _pathsController.text.trim() != _entry.relatedPaths.join('\n').trim();
  }

  @override
  void initState() {
    super.initState();
    _entry = widget.entry;
    _titleController = TextEditingController(text: _entry.title);
    _bodyController = TextEditingController(text: _entry.summary);
    _pathsController = TextEditingController(
      text: _entry.relatedPaths.join('\n'),
    );
    _editScope = _entry.scope;
    _editKind = _entry.kind;
    _editProjectId = _entry.projectId ?? widget.projects.firstOrNull?.id;
    _editGroupId = _entry.groupId ?? widget.groups.firstOrNull?.id;
    _editBotId = _entry.botId ?? widget.bots.firstOrNull?.id;
    _refreshBaseline = _entry.status == 'stale';
    _promoteTargetType = _defaultPromoteTarget(_entry.scope);
    _loadContent('overview');
  }

  @override
  void didUpdateWidget(covariant MemoryEntryDrawer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.entry.id != widget.entry.id) {
      _entry = widget.entry;
      _editing = false;
      _promoting = false;
      _createdProposalId = null;
      _conflict409 = false;
      _error = null;
      _level = 'overview';
      _promoteTargetType = _defaultPromoteTarget(_entry.scope);
      _loadContent('overview');
    }
  }

  @override
  void dispose() {
    _titleController.dispose();
    _bodyController.dispose();
    _pathsController.dispose();
    _promoteRationaleController.dispose();
    super.dispose();
  }

  String _defaultPromoteTarget(String scope) => switch (scope) {
    'bot_project' => 'bot_global_promotion',
    'project' => 'project_constitution',
    _ => 'bot_skill',
  };

  List<({String id, String label})> _promoteTargets() => switch (_entry.scope) {
    'bot_project' => const [
      (id: 'bot_global_promotion', label: '晋升跨项目通用规则'),
      (id: 'bot_skill', label: '更新 Bot 知识规范'),
      (id: 'bot_soul', label: '修改 Bot 人设'),
      (id: 'project_constitution', label: '新增项目规范'),
    ],
    'project' => const [
      (id: 'project_constitution', label: '新增项目规范'),
      (id: 'bot_skill', label: '更新 Bot 知识规范'),
    ],
    _ => const [
      (id: 'project_constitution', label: '新增项目规范'),
      (id: 'bot_global_promotion', label: '晋升跨项目通用规则'),
      (id: 'bot_skill', label: '更新 Bot 知识规范'),
    ],
  };

  Future<void> _loadContent(String level) async {
    setState(() {
      _level = level;
      _loadingContent = true;
      _error = null;
    });
    try {
      final res = await widget.client.fetchEntryContentDetail(
        _entry.id,
        level: level,
      );
      if (!mounted) return;
      setState(() {
        _contentResult = res;
        if (level == 'full' || _fullBodyCache.isEmpty) {
          _fullBodyCache = res.content;
        }
        _loadingContent = false;
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _loadingContent = false;
        _error = '$err';
      });
    }
  }

  Future<void> _enterEdit() async {
    setState(() {
      _editing = true;
      _promoting = false;
      _conflict409 = false;
      _error = null;
      _titleController.text = _entry.title;
      _pathsController.text = _entry.relatedPaths.join('\n');
      _editScope = _entry.scope;
      _editKind = _entry.kind;
      _editProjectId = _entry.projectId ?? widget.projects.firstOrNull?.id;
      _editGroupId = _entry.groupId ?? widget.groups.firstOrNull?.id;
      _editBotId = _entry.botId ?? widget.bots.firstOrNull?.id;
      _refreshBaseline = _entry.status == 'stale';
    });
    try {
      final full = await widget.client.fetchEntryContentDetail(
        _entry.id,
        level: 'full',
      );
      if (!mounted) return;
      setState(() {
        _fullBodyCache = full.content;
        _bodyController.text = full.content;
      });
    } catch (_) {
      if (!mounted) return;
      _bodyController.text = _contentResult?.content ?? _entry.summary;
    }
  }

  Future<void> _cancelEdit() async {
    if (_editDirty) {
      final ok = await showMemoryConfirmDialog(
        context,
        title: '放弃未保存修改？',
        message: '关闭编辑态后，未保存的修改将会丢失。',
        confirmLabel: '放弃',
        cancelLabel: '继续编辑',
        destructive: true,
      );
      if (!ok || !mounted) return;
    }
    setState(() {
      _editing = false;
      _conflict409 = false;
      _error = null;
    });
  }

  Future<void> _saveEdit() async {
    final title = _titleController.text.trim();
    final content = _bodyController.text.trim();
    if (title.isEmpty || content.isEmpty) {
      setState(() => _error = '标题与正文不能为空');
      return;
    }
    final relatedPaths = _pathsController.text
        .split('\n')
        .map((e) => e.trim())
        .where((e) => e.isNotEmpty)
        .toList(growable: false);
    final migrated = _editScope != _entry.scope;
    setState(() {
      _saving = true;
      _error = null;
      _conflict409 = false;
    });
    try {
      final updated = await widget.client.updateEntry(
        _entry.id,
        version: _entry.version,
        title: title,
        content: content,
        relatedPaths: relatedPaths,
        refreshBaseline: _entry.status == 'stale' && _refreshBaseline,
        targetScope: migrated ? _editScope : null,
        targetProjectId:
            migrated && (_editScope == 'project' || _editScope == 'bot_project')
            ? _editProjectId
            : null,
        targetGroupId: migrated && _editScope == 'group' ? _editGroupId : null,
        targetBotId:
            migrated &&
                (_editScope == 'bot_project' || _editScope == 'bot_global')
            ? _editBotId
            : null,
        confirmPinned: _entry.pinned,
      );
      if (!mounted) return;
      setState(() {
        _saving = false;
        _editing = false;
        if (updated != null) _entry = updated;
        _fullBodyCache = content;
      });
      widget.onChanged();
      await _loadContent(_level);
    } on MemoryV2Exception catch (err) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _conflict409 = err.isConflict;
        _error = err.isConflict ? '该记忆已被其他操作更新（版本冲突），请先加载最新版本。' : err.message;
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = '$err';
      });
    }
  }

  Future<void> _reloadLatest() async {
    try {
      final full = await widget.client.fetchEntryContentDetail(
        _entry.id,
        level: 'full',
      );
      if (!mounted) return;
      setState(() {
        _entry = _entry.copyWith(version: full.version);
        _fullBodyCache = full.content;
        _bodyController.text = full.content;
        _conflict409 = false;
        _error = null;
      });
    } catch (err) {
      if (!mounted) return;
      setState(() => _error = '刷新失败：$err');
    }
  }

  Future<void> _togglePin() async {
    try {
      final updated = await widget.client.togglePin(
        _entry.id,
        pinned: !_entry.pinned,
        version: _entry.version,
      );
      if (!mounted) return;
      setState(() {
        _entry =
            updated ??
            _entry.copyWith(
              pinned: !_entry.pinned,
              version: _entry.version + 1,
            );
      });
      widget.onChanged();
    } catch (err) {
      if (!mounted) return;
      setState(() => _error = '置顶切换失败：$err');
    }
  }

  Future<void> _submitPromotion() async {
    setState(() {
      _submittingProposal = true;
      _error = null;
    });
    try {
      final proposal = await widget.client.createProposal(
        targetType: _promoteTargetType,
        title: _entry.title,
        content: _fullBodyCache.isNotEmpty ? _fullBodyCache : _entry.summary,
        sourceEntryId: _entry.id,
        projectId: _entry.projectId,
        groupId: _entry.groupId,
        botId: _entry.botId,
        rationale: _promoteRationaleController.text.trim(),
      );
      if (!mounted) return;
      setState(() {
        _submittingProposal = false;
        _createdProposalId = proposal.id;
      });
      widget.onChanged();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _submittingProposal = false;
        _error = '发起晋升提案失败：$err';
      });
    }
  }

  Future<void> _copyText(String text, {bool isUri = false}) async {
    await Clipboard.setData(ClipboardData(text: text));
    if (!mounted) return;
    if (isUri) {
      setState(() => _copiedUri = true);
      Future<void>.delayed(const Duration(seconds: 2), () {
        if (mounted) setState(() => _copiedUri = false);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final success = tokens.semantic(DesktopTone.success);
    final info = tokens.semantic(DesktopTone.info);
    final rate = computeMemoryAdoptionRate(_entry.hitCount, _entry.readCount);

    void close() {
      if (_saving) return;
      if (_editing) {
        _cancelEdit();
      } else {
        widget.onClose();
      }
    }

    return DesktopSheetOverlay(
      onClose: close,
      dismissible: !_saving,
      child: DesktopSheetShell(
        width: 520,
        onClose: _saving ? null : close,
        showHeaderDivider: true,
        showFooterDivider: true,
        header: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Wrap(
              spacing: 6,
              runSpacing: 4,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                MemoryDomainBadge(scope: _entry.scope),
                MemoryKindBadge(kind: _entry.kind),
                MemoryStatusBadge(status: _entry.status),
                if (_entry.pinned) const MemoryPinnedBadge(),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              _entry.title,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: DesktopType.title.copyWith(
                fontSize: 16,
                fontWeight: FontWeight.w600,
                height: 1.35,
              ),
            ),
            const SizedBox(height: 5),
            Text(
              '版本 v${_entry.version} · 曝光 ${_entry.hitCount} · 采纳 ${_entry.readCount}'
              '${rate != null ? ' · 采纳率 $rate%' : ''} · 更新于 ${formatMemoryRelativeTime(_entry.updatedAt)}',
              style: DesktopType.caption.copyWith(
                fontSize: 11.5,
                color: tokens.textMuted,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ],
        ),
        body: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (_conflict409) ...[
                Container(
                  padding: const EdgeInsets.all(10),
                  margin: const EdgeInsets.only(bottom: 12),
                  decoration: BoxDecoration(
                    color: danger.soft.withValues(alpha: 0.75),
                    borderRadius: BorderRadius.circular(DesktopRadius.md),
                    border: Border.all(color: danger.border),
                  ),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          _error ?? '检测到版本冲突',
                          style: DesktopType.caption.copyWith(
                            color: danger.foreground,
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      DesktopButton(
                        kind: DesktopButtonKind.secondary,
                        height: 26,
                        onPressed: _reloadLatest,
                        child: const Text('加载最新版本'),
                      ),
                    ],
                  ),
                ),
              ] else if (_error != null) ...[
                Container(
                  padding: const EdgeInsets.all(10),
                  margin: const EdgeInsets.only(bottom: 12),
                  decoration: BoxDecoration(
                    color: danger.soft.withValues(alpha: 0.65),
                    borderRadius: BorderRadius.circular(DesktopRadius.md),
                    border: Border.all(color: danger.border),
                  ),
                  child: Text(
                    _error!,
                    style: DesktopType.caption.copyWith(
                      color: danger.foreground,
                    ),
                  ),
                ),
              ],
              if (_editing)
                _buildEditForm(tokens)
              else ...[
                if (_promoting) ...[
                  _buildPromotePanel(tokens, success, info),
                  const SizedBox(height: 16),
                ],
                // 阅读粒度分段条
                Row(
                  children: [
                    DesktopSegmentedControl<String>(
                      height: 30,
                      value: _level,
                      onChanged: _loadContent,
                      options: const [
                        (value: 'abstract', label: 'L0 摘要', icon: null),
                        (value: 'overview', label: 'L1 概览', icon: null),
                        (value: 'full', label: 'L2 全文', icon: null),
                      ],
                    ),
                    const Spacer(),
                    if (_loadingContent)
                      const DesktopSpinner(size: 13)
                    else if (_contentResult != null)
                      Text(
                        '约 ${_contentResult!.estimatedTokens} tokens · '
                        '${_contentResult!.source == 'local_cache' ? '本地缓存' : '引擎实时读取'}',
                        style: DesktopType.caption.copyWith(
                          fontSize: 11,
                          color: tokens.textMuted,
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 12),
                Container(
                  padding: const EdgeInsets.all(16),
                  constraints: const BoxConstraints(minHeight: 120),
                  decoration: BoxDecoration(
                    color: tokens.canvas,
                    borderRadius: BorderRadius.circular(DesktopRadius.xl),
                  ),
                  child: _loadingContent
                      ? const Center(child: DesktopSpinner())
                      : SelectableText(
                          (_contentResult?.content.trim().isNotEmpty == true)
                              ? _contentResult!.content.trim()
                              : (_entry.summary.trim().isNotEmpty
                                    ? _entry.summary.trim()
                                    : '暂无内容'),
                          style: DesktopType.body.copyWith(
                            fontSize: 13,
                            height: 1.6,
                            color: tokens.textPrimary,
                          ),
                        ),
                ),
                const SizedBox(height: 16),
                _buildMetaPanel(tokens),
              ],
            ],
          ),
        ),
        footer: _editing
            ? Row(
                children: [
                  DesktopButton(
                    kind: DesktopButtonKind.secondary,
                    height: 30,
                    onPressed: _saving ? null : _cancelEdit,
                    child: const Text('取消'),
                  ),
                  const Spacer(),
                  DesktopButton(
                    kind: DesktopButtonKind.primary,
                    height: 30,
                    onPressed: _saving ? null : _saveEdit,
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (_saving) ...[
                          const DesktopSpinner(size: 13),
                          const SizedBox(width: 6),
                        ],
                        Text(_saving ? '保存中…' : '保存修改'),
                      ],
                    ),
                  ),
                ],
              )
            : Row(
                children: [
                  DesktopButton(
                    kind: DesktopButtonKind.secondary,
                    height: 30,
                    onPressed: _togglePin,
                    child: Text(_entry.pinned ? '取消置顶' : '设为置顶'),
                  ),
                  const SizedBox(width: 8),
                  DesktopButton(
                    kind: DesktopButtonKind.secondary,
                    height: 30,
                    onPressed: () => setState(() {
                      _promoting = !_promoting;
                      _createdProposalId = null;
                    }),
                    child: const Text('晋升规范 ↗'),
                  ),
                  const Spacer(),
                  DesktopButton(
                    kind: DesktopButtonKind.secondary,
                    height: 30,
                    onPressed: _enterEdit,
                    child: const Text('编辑 / 改域'),
                  ),
                  const SizedBox(width: 6),
                  DesktopButton(
                    kind: DesktopButtonKind.ghost,
                    height: 30,
                    onPressed: () => widget.onForget(_entry),
                    child: Text(
                      '遗忘',
                      style: TextStyle(color: danger.foreground),
                    ),
                  ),
                ],
              ),
      ),
    );
  }

  MemoryEntryDrawer get _drawer => widget;
  void _update(VoidCallback fn) => setState(fn);
}
