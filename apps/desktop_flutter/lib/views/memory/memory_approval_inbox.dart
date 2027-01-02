/// 待审晋升收件箱（1:1 对齐 Console memory-approval-inbox.tsx）。
/// - 支持 J/K 切换 · A 批准 · E 编辑后批准 · R 驳回 键盘快审流；
/// - 逐行绿增/红删 Diff 对比、内联「编辑后批准」、内联「驳回 + 7 天防复燃指纹」；
/// - 支持状态筛选与 8 秒撤销批准 Toast 回调。
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../desktop_view_parts.dart';

import 'memory_domain_badge.dart';
import 'memory_v2_models.dart';

final class MemoryApprovalInbox extends StatefulWidget {
  const MemoryApprovalInbox({
    super.key,
    required this.client,
    this.highlightProposalId,
    required this.onChanged,
    this.onApprovedWithRollback,
  });

  final MemoryV2Client client;
  final String? highlightProposalId;
  final VoidCallback onChanged;
  final void Function(MemoryProposalItem proposal)? onApprovedWithRollback;

  @override
  State<MemoryApprovalInbox> createState() => _MemoryApprovalInboxState();
}

class _MemoryApprovalInboxState extends State<MemoryApprovalInbox> {
  String _statusFilter = 'pending_approval';
  List<MemoryProposalItem> _items = const [];
  String? _nextCursor;
  bool _loading = true;
  bool _loadingMore = false;
  String? _error;

  int _focusedIndex = 0;
  String? _busyId;
  String? _editingId;
  String? _rejectingId;
  final _editTitleCtrl = TextEditingController();
  final _editBodyCtrl = TextEditingController();
  final _rejectReasonCtrl = TextEditingController();
  bool _blockSimilar = true;
  final _focusNode = FocusNode();

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(covariant MemoryApprovalInbox oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.highlightProposalId != null &&
        widget.highlightProposalId != oldWidget.highlightProposalId) {
      final idx = _items.indexWhere((e) => e.id == widget.highlightProposalId);
      if (idx >= 0) {
        setState(() => _focusedIndex = idx);
      } else {
        _load();
      }
    }
  }

  @override
  void dispose() {
    _editTitleCtrl.dispose();
    _editBodyCtrl.dispose();
    _rejectReasonCtrl.dispose();
    _focusNode.dispose();
    super.dispose();
  }

  Future<void> _load({bool append = false}) async {
    setState(() {
      if (append) {
        _loadingMore = true;
      } else {
        _loading = true;
      }
      _error = null;
    });
    try {
      final page = await widget.client.listProposalsPage(
        status: _statusFilter,
        cursor: append ? _nextCursor : null,
        limit: 30,
      );
      if (!mounted) return;
      final merged = append ? [..._items, ...page.items] : page.items;
      var nextFocus = _focusedIndex;
      if (widget.highlightProposalId != null) {
        final idx = merged.indexWhere(
          (e) => e.id == widget.highlightProposalId,
        );
        if (idx >= 0) nextFocus = idx;
      }
      setState(() {
        _items = merged;
        _nextCursor = page.nextCursor;
        _loading = false;
        _loadingMore = false;
        _focusedIndex = merged.isEmpty
            ? 0
            : nextFocus.clamp(0, merged.length - 1);
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _loadingMore = false;
        _error = '$err';
      });
    }
  }

  void _openInlineEdit(MemoryProposalItem item) {
    setState(() {
      _rejectingId = null;
      _editingId = item.id;
      _editTitleCtrl.text = item.title;
      _editBodyCtrl.text = item.content;
    });
  }

  void _openInlineReject(MemoryProposalItem item) {
    setState(() {
      _editingId = null;
      _rejectingId = item.id;
      _rejectReasonCtrl.clear();
      _blockSimilar = true;
    });
  }

  Future<void> _approve(
    MemoryProposalItem item, {
    bool withEdit = false,
  }) async {
    setState(() => _busyId = item.id);
    try {
      final decided = await widget.client.decideProposal(
        item.id,
        decision: withEdit ? 'edit_approve' : 'approve',
        editedTitle: withEdit ? _editTitleCtrl.text.trim() : null,
        editedContent: withEdit ? _editBodyCtrl.text.trim() : null,
        expectedBeforeHash: item.beforeHash.isNotEmpty ? item.beforeHash : null,
      );
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _editingId = null;
      });
      if (decided != null && decided.rollbackToken.isNotEmpty) {
        widget.onApprovedWithRollback?.call(decided);
      }
      widget.onChanged();
      await _load();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _error = '批准失败：$err';
      });
    }
  }

  Future<void> _reject(MemoryProposalItem item) async {
    setState(() => _busyId = item.id);
    try {
      await widget.client.decideProposal(
        item.id,
        decision: 'reject',
        note: _rejectReasonCtrl.text.trim(),
        blockSimilar: _blockSimilar,
      );
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _rejectingId = null;
      });
      widget.onChanged();
      await _load();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _error = '驳回失败：$err';
      });
    }
  }

  Future<void> _revert(MemoryProposalItem item) async {
    if (item.rollbackToken.isEmpty) return;
    setState(() => _busyId = item.id);
    try {
      await widget.client.revertProposal(
        item.id,
        rollbackToken: item.rollbackToken,
      );
      if (!mounted) return;
      setState(() => _busyId = null);
      widget.onChanged();
      await _load();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _error = '撤销失败：$err';
      });
    }
  }

  KeyEventResult _handleKey(FocusNode _, KeyEvent event) {
    if (event is! KeyDownEvent) return KeyEventResult.ignored;
    if (_editingId != null || _rejectingId != null) {
      return KeyEventResult.ignored;
    }
    if (_items.isEmpty || _statusFilter != 'pending_approval') {
      return KeyEventResult.ignored;
    }
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.keyJ) {
      setState(() => _focusedIndex = (_focusedIndex + 1) % _items.length);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.keyK) {
      setState(
        () => _focusedIndex = (_focusedIndex - 1 + _items.length) % _items.length,
      );
      return KeyEventResult.handled;
    }
    final current = _items[_focusedIndex.clamp(0, _items.length - 1)];
    if (key == LogicalKeyboardKey.keyA) {
      _approve(current);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.keyE) {
      _openInlineEdit(current);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.keyR) {
      _openInlineReject(current);
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);

    return Focus(
      focusNode: _focusNode,
      onKeyEvent: _handleKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 12,
            runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            alignment: WrapAlignment.spaceBetween,
            children: [
              DesktopSegmentedControl<String>(
                height: 30,
                value: _statusFilter,
                onChanged: (next) {
                  setState(() {
                    _statusFilter = next;
                    _editingId = null;
                    _rejectingId = null;
                  });
                  _load();
                },
                options: const [
                  (value: 'pending_approval', label: '待审批', icon: null),
                  (value: 'approved', label: '已批准', icon: null),
                  (value: 'rejected', label: '已拒绝', icon: null),
                  (value: 'reverted', label: '已撤销', icon: null),
                ],
              ),
              if (_statusFilter == 'pending_approval')
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 5,
                  ),
                  decoration: BoxDecoration(
                    color: tokens.muted.withValues(alpha: 0.3),
                    borderRadius: BorderRadius.circular(DesktopRadius.md),
                  ),
                  child: Text(
                    'J/K 切换 · A 批准 · E 编辑后批准 · R 驳回',
                    style: DesktopType.caption.copyWith(
                      fontSize: 11,
                      color: tokens.textMuted,
                    ),
                  ),
                ),
            ],
          ),
          if (_error != null) ...[
            const SizedBox(height: 10),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: danger.soft.withValues(alpha: 0.65),
                borderRadius: BorderRadius.circular(DesktopRadius.md),
                border: Border.all(color: danger.border),
              ),
              child: Text(
                _error!,
                style: DesktopType.caption.copyWith(color: danger.foreground),
              ),
            ),
          ],
          const SizedBox(height: 12),
          if (_loading && _items.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 28),
              child: Center(child: DesktopSpinner()),
            )
          else if (_items.isEmpty)
            Container(
              padding: const EdgeInsets.symmetric(vertical: 42),
              decoration: BoxDecoration(
                color: tokens.card,
                borderRadius: BorderRadius.circular(DesktopRadius.xl),
              ),
              child: DesktopEmpty(
                _statusFilter == 'pending_approval'
                    ? '当前没有待审批提案'
                    : '暂无该状态的提案记录',
                detail: '高影响规范（人设、项目规范、跨项目晋升与置顶覆盖）会进入此处等待人工把关。',
              ),
            )
          else ...[
            for (var i = 0; i < _items.length; i++) ...[
              _buildProposalCard(tokens, _items[i], i == _focusedIndex, i),
              if (i + 1 < _items.length) const SizedBox(height: 12),
            ],
            if (_nextCursor != null) ...[
              const SizedBox(height: 14),
              Center(
                child: DesktopButton(
                  kind: DesktopButtonKind.secondary,
                  height: 32,
                  onPressed: _loadingMore ? null : () => _load(append: true),
                  child: Text(_loadingMore ? '加载中…' : '加载更多提案'),
                ),
              ),
            ],
          ],
        ],
      ),
    );
  }

  Widget _buildProposalCard(
    RcodexDesktopTokens tokens,
    MemoryProposalItem item,
    bool focused,
    int index,
  ) {
    final danger = tokens.semantic(DesktopTone.danger);
    final isPending = item.status == 'pending_approval';
    final isEditing = _editingId == item.id;
    final isRejecting = _rejectingId == item.id;
    final isBusy = _busyId == item.id;
    final isHighlighted =
        focused && isPending || item.id == widget.highlightProposalId;

    return GestureDetector(
      onTap: () => setState(() => _focusedIndex = index),
      child: Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: isHighlighted
              ? Color.alphaBlend(
                  tokens.sidebarActive.withValues(alpha: 0.2),
                  tokens.card,
                )
              : tokens.card,
          borderRadius: BorderRadius.circular(DesktopRadius.xl),
          border: Border.all(
            color: isHighlighted
                ? tokens.primary.withValues(alpha: 0.55)
                : tokens.border,
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Wrap(
              spacing: 6,
              runSpacing: 4,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                MemoryProposalTypeBadge(
                  operation: item.operation,
                  targetType: item.targetType,
                ),
                Text(
                  item.title,
                  style: DesktopType.body.copyWith(
                    fontSize: 14,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                MemoryDomainBadge(scope: item.scope, compact: true),
                MemoryKindBadge(kind: item.kind),
                if (item.targetType.isNotEmpty)
                  DesktopBadge(
                    memoryConstitutionTypeLabel(item.targetType),
                    outlined: true,
                  ),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              [
                if (item.proposedBy.isNotEmpty) '来源：${item.proposedBy}',
                if (item.sourceRef.isNotEmpty) item.sourceRef,
                formatMemoryRelativeTime(item.createdAt),
              ].join(' · '),
              style: DesktopType.caption.copyWith(
                fontSize: 11.5,
                color: tokens.textMuted,
              ),
            ),
            if (item.reason.trim().isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(
                item.reason.trim(),
                style: DesktopType.caption.copyWith(
                  color: tokens.textPrimary,
                  height: 1.5,
                ),
              ),
            ],
            const SizedBox(height: 10),
            _DiffBlock(
              beforeText: item.beforeText,
              afterText: item.content,
            ),
            if (item.relatedPaths.isNotEmpty) ...[
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 4,
                children: [
                  for (final p in item.relatedPaths)
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 6,
                        vertical: 2,
                      ),
                      decoration: BoxDecoration(
                        color: tokens.muted.withValues(alpha: 0.3),
                        borderRadius: BorderRadius.circular(DesktopRadius.sm),
                      ),
                      child: Text(
                        p,
                        style: DesktopType.code.copyWith(
                          fontSize: 10.5,
                          color: tokens.textMuted,
                        ),
                      ),
                    ),
                ],
              ),
            ],
            if (isEditing) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: tokens.muted.withValues(alpha: 0.2),
                  borderRadius: BorderRadius.circular(DesktopRadius.lg),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    DesktopFormField(
                      label: '调整标题',
                      child: DesktopTextInput(controller: _editTitleCtrl),
                    ),
                    const SizedBox(height: 10),
                    DesktopFormField(
                      label: '调整拟生效内容',
                      child: DesktopTextInput(
                        controller: _editBodyCtrl,
                        minLines: 4,
                        maxLines: 8,
                      ),
                    ),
                    const SizedBox(height: 10),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.end,
                      children: [
                        DesktopButton(
                          kind: DesktopButtonKind.secondary,
                          height: 28,
                          onPressed: isBusy
                              ? null
                              : () => setState(() => _editingId = null),
                          child: const Text('取消'),
                        ),
                        const SizedBox(width: 8),
                        DesktopButton(
                          kind: DesktopButtonKind.primary,
                          height: 28,
                          onPressed: isBusy
                              ? null
                              : () => _approve(item, withEdit: true),
                          child: const Text('确认修改并批准'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ] else if (isRejecting) ...[
              const SizedBox(height: 12),
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: danger.soft.withValues(alpha: 0.35),
                  borderRadius: BorderRadius.circular(DesktopRadius.lg),
                  border: Border.all(color: danger.border),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    DesktopFormField(
                      label: '驳回理由',
                      child: DesktopTextInput(
                        controller: _rejectReasonCtrl,
                        minLines: 2,
                        maxLines: 3,
                        hintText: '可选，说明为何不采纳该提案…',
                      ),
                    ),
                    const SizedBox(height: 8),
                    InkWell(
                      onTap: () =>
                          setState(() => _blockSimilar = !_blockSimilar),
                      child: Row(
                        children: [
                          SizedBox(
                            width: 18,
                            height: 18,
                            child: Checkbox(
                              value: _blockSimilar,
                              onChanged: (v) =>
                                  setState(() => _blockSimilar = v == true),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              '记录 7 天防复燃指纹（避免短期内重复提出相同提案）',
                              style: DesktopType.caption.copyWith(
                                color: tokens.textPrimary,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 10),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.end,
                      children: [
                        DesktopButton(
                          kind: DesktopButtonKind.secondary,
                          height: 28,
                          onPressed: isBusy
                              ? null
                              : () => setState(() => _rejectingId = null),
                          child: const Text('取消'),
                        ),
                        const SizedBox(width: 8),
                        DesktopButton(
                          kind: DesktopButtonKind.danger,
                          height: 28,
                          onPressed: isBusy ? null : () => _reject(item),
                          child: const Text('确认驳回'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ] else if (isPending) ...[
              const SizedBox(height: 12),
              Row(
                children: [
                  DesktopButton(
                    kind: DesktopButtonKind.primary,
                    height: 29,
                    onPressed: isBusy ? null : () => _approve(item),
                    child: const Text('批准生效'),
                  ),
                  const SizedBox(width: 8),
                  DesktopButton(
                    kind: DesktopButtonKind.secondary,
                    height: 29,
                    onPressed: isBusy ? null : () => _openInlineEdit(item),
                    child: const Text('编辑后批准'),
                  ),
                  const SizedBox(width: 6),
                  DesktopButton(
                    kind: DesktopButtonKind.ghost,
                    height: 29,
                    onPressed: isBusy ? null : () => _openInlineReject(item),
                    child: Text(
                      '驳回',
                      style: TextStyle(color: danger.foreground),
                    ),
                  ),
                ],
              ),
            ] else if (item.status == 'approved' &&
                item.rollbackToken.isNotEmpty) ...[
              const SizedBox(height: 10),
              Row(
                mainAxisAlignment: MainAxisAlignment.end,
                children: [
                  DesktopButton(
                    kind: DesktopButtonKind.secondary,
                    height: 28,
                    onPressed: isBusy ? null : () => _revert(item),
                    child: const Text('撤销批准'),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// 逐行 Diff 对比块（绿增 / 红删 / 行号槽）。
final class _DiffBlock extends StatelessWidget {
  const _DiffBlock({required this.beforeText, required this.afterText});

  final String beforeText;
  final String afterText;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final success = tokens.semantic(DesktopTone.success);
    final danger = tokens.semantic(DesktopTone.danger);
    final hasBefore = beforeText.trim().isNotEmpty;
    final beforeLines = hasBefore ? beforeText.trim().split('\n') : <String>[];
    final afterLines = afterText.trim().split('\n');

    return Container(
      decoration: BoxDecoration(
        color: tokens.canvas,
        borderRadius: BorderRadius.circular(DesktopRadius.lg),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (hasBefore)
            for (var i = 0; i < beforeLines.length && i < 12; i++)
              Container(
                color: danger.soft.withValues(alpha: 0.45),
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 3,
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(
                      width: 24,
                      child: Text(
                        '${i + 1}',
                        style: DesktopType.code.copyWith(
                          fontSize: 10.5,
                          color: danger.foreground.withValues(alpha: 0.7),
                        ),
                      ),
                    ),
                    Text(
                      '- ',
                      style: DesktopType.code.copyWith(
                        fontSize: 11.5,
                        color: danger.foreground,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    Expanded(
                      child: Text(
                        beforeLines[i],
                        style: DesktopType.code.copyWith(
                          fontSize: 11.5,
                          color: danger.foreground,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
          for (var i = 0; i < afterLines.length && i < 16; i++)
            Container(
              color: hasBefore
                  ? success.soft.withValues(alpha: 0.45)
                  : Colors.transparent,
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SizedBox(
                    width: 24,
                    child: Text(
                      '${i + 1}',
                      style: DesktopType.code.copyWith(
                        fontSize: 10.5,
                        color: hasBefore
                            ? success.foreground.withValues(alpha: 0.7)
                            : tokens.textMuted,
                      ),
                    ),
                  ),
                  if (hasBefore)
                    Text(
                      '+ ',
                      style: DesktopType.code.copyWith(
                        fontSize: 11.5,
                        color: success.foreground,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  Expanded(
                    child: Text(
                      afterLines[i],
                      style: DesktopType.code.copyWith(
                        fontSize: 11.5,
                        color: hasBefore
                            ? success.foreground
                            : tokens.textPrimary,
                      ),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
