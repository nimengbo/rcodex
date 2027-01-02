/// 冲突与过期统一视图（同屏上下两区，1:1 对齐 Console memory-stale-conflict-view.tsx）。
/// - 上区冲突裁决：并排对比 + 内联「手动合并」编辑器 + 置顶覆盖二次确认 + 保留旧版防复燃；
/// - 下区过期校验：勾选控制 + 变更路径 + 悬浮批量操作条（批量遗忘强制二次确认 + 8s 撤销）。
library;

import 'package:flutter/material.dart';
import 'package:rcodex_ui_kit/rcodex_ui_kit.dart';

import '../desktop_view_parts.dart';

import 'memory_domain_badge.dart';
import 'memory_entry_list_view.dart';
import 'memory_v2_models.dart';

final class MemoryStaleConflictView extends StatefulWidget {
  const MemoryStaleConflictView({
    super.key,
    required this.client,
    required this.onChanged,
    required this.onOpenEntry,
    this.onBatchForgotWithUndo,
  });

  final MemoryV2Client client;
  final VoidCallback onChanged;
  final ValueChanged<MemoryV2Entry> onOpenEntry;
  final void Function(List<MemoryV2Entry> entries)? onBatchForgotWithUndo;

  @override
  State<MemoryStaleConflictView> createState() =>
      _MemoryStaleConflictViewState();
}

class _MemoryStaleConflictViewState extends State<MemoryStaleConflictView> {
  List<MemoryConflictItem> _conflicts = const [];
  List<MemoryV2Entry> _staleItems = const [];
  final Set<String> _selectedStaleIds = {};
  bool _loading = true;
  String? _busyId;
  String? _error;

  String? _mergingConflictId;
  final _mergeTitleCtrl = TextEditingController();
  final _mergeBodyCtrl = TextEditingController();
  bool _blockIncomingSimilar = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _mergeTitleCtrl.dispose();
    _mergeBodyCtrl.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final results = await Future.wait([
        widget.client.listConflicts(status: 'open'),
        widget.client.listStale(),
      ]);
      if (!mounted) return;
      final conflicts = results[0] as List<MemoryConflictItem>;
      final stale = results[1] as List<MemoryV2Entry>;
      final validIds = stale.map((e) => e.id).toSet();
      setState(() {
        _conflicts = conflicts;
        _staleItems = stale;
        _selectedStaleIds.removeWhere((id) => !validIds.contains(id));
        _loading = false;
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = '$err';
      });
    }
  }

  void _openMergeEditor(MemoryConflictItem item) {
    final a = item.entryA;
    final b = item.entryB;
    final mergedTitle = (b?.title.isNotEmpty == true)
        ? b!.title
        : (a?.title ?? '');
    final mergedBody = [
      if (a != null && a.summary.trim().isNotEmpty) a.summary.trim(),
      if (b != null && b.summary.trim().isNotEmpty) b.summary.trim(),
    ].join('\n\n---\n\n');
    setState(() {
      _mergingConflictId = item.id;
      _mergeTitleCtrl.text = mergedTitle;
      _mergeBodyCtrl.text = mergedBody;
    });
  }

  Future<void> _resolveConflict(
    MemoryConflictItem item,
    String strategy,
  ) async {
    final existingPinned = item.entryA?.pinned == true;
    if (existingPinned && (strategy == 'keep_new' || strategy == 'merge')) {
      final ok = await showMemoryConfirmDialog(
        context,
        title: '覆写已置顶记忆？',
        message: '既有记忆「${item.entryA?.title ?? ''}」已设为置顶，确定继续执行此操作吗？',
        confirmLabel: '确认覆写',
        destructive: true,
      );
      if (!ok || !mounted) return;
    }

    setState(() {
      _busyId = item.id;
      _error = null;
    });
    try {
      await widget.client.resolveConflict(
        item.id,
        strategy,
        expectedExistingVersion: item.existingVersion,
        mergedTitle: strategy == 'merge' ? _mergeTitleCtrl.text.trim() : null,
        mergedContent: strategy == 'merge' ? _mergeBodyCtrl.text.trim() : null,
        blockIncomingSimilar:
            strategy == 'keep_old' && _blockIncomingSimilar,
        confirmOverridePinned: existingPinned,
      );
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _mergingConflictId = null;
        _blockIncomingSimilar = false;
      });
      widget.onChanged();
      await _load();
    } on MemoryV2Exception catch (err) {
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _error = err.isConflict ? '既有记忆版本已更新，已为您刷新冲突列表。' : err.message;
      });
      if (err.isConflict) _load();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _error = '$err';
      });
    }
  }

  Future<void> _refreshBaseline(MemoryV2Entry entry) async {
    setState(() => _busyId = entry.id);
    try {
      await widget.client.refreshStaleBaseline(
        entry.id,
        version: entry.version,
      );
      if (!mounted) return;
      setState(() => _busyId = null);
      widget.onChanged();
      await _load();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _error = '刷新基线失败：$err';
      });
    }
  }

  Future<void> _forgetSingleStale(MemoryV2Entry entry) async {
    if (entry.pinned) {
      final ok = await showMemoryConfirmDialog(
        context,
        title: '遗忘已置顶记忆？',
        message: '「${entry.title}」已设为置顶，确定将其移入回收站吗？',
        confirmLabel: '确认遗忘',
        destructive: true,
      );
      if (!ok || !mounted) return;
    }
    setState(() => _busyId = entry.id);
    try {
      await widget.client.forgetEntry(
        entry.id,
        version: entry.version,
        confirmPinned: entry.pinned,
      );
      if (!mounted) return;
      setState(() => _busyId = null);
      widget.onBatchForgotWithUndo?.call([entry]);
      widget.onChanged();
      await _load();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _error = '遗忘失败：$err';
      });
    }
  }

  Future<void> _batchRefreshStale() async {
    if (_selectedStaleIds.isEmpty) return;
    setState(() => _busyId = '__batch__');
    try {
      await widget.client.batchStaleAction(
        _selectedStaleIds.toList(),
        'refresh_baseline',
      );
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _selectedStaleIds.clear();
      });
      widget.onChanged();
      await _load();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _error = '批量刷新失败：$err';
      });
    }
  }

  Future<void> _batchForgetStale() async {
    if (_selectedStaleIds.isEmpty) return;
    final targets = _staleItems
        .where((e) => _selectedStaleIds.contains(e.id))
        .toList(growable: false);
    final pinnedCount = targets.where((e) => e.pinned).length;
    final ok = await showMemoryConfirmDialog(
      context,
      title: '批量遗忘 ${targets.length} 条过期记忆？',
      message: pinnedCount > 0
          ? '其中包含 $pinnedCount 条置顶记忆。确认后将全部移入回收站（30 天内可恢复）。'
          : '确认将选中的 ${targets.length} 条过期记忆移入回收站（30 天内可恢复）？',
      confirmLabel: '确认遗忘',
      destructive: true,
    );
    if (!ok || !mounted) return;

    setState(() => _busyId = '__batch__');
    try {
      await widget.client.batchStaleAction(
        targets.map((e) => e.id).toList(),
        'forget',
        confirmPinned: pinnedCount > 0,
      );
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _selectedStaleIds.clear();
      });
      widget.onBatchForgotWithUndo?.call(targets);
      widget.onChanged();
      await _load();
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _busyId = null;
        _error = '批量遗忘失败：$err';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    final danger = tokens.semantic(DesktopTone.danger);
    final warning = tokens.semantic(DesktopTone.warning);
    final allSelected =
        _staleItems.isNotEmpty &&
        _selectedStaleIds.length == _staleItems.length;
    final selectedPinnedCount = _staleItems
        .where((e) => _selectedStaleIds.contains(e.id) && e.pinned)
        .length;

    if (_loading && _conflicts.isEmpty && _staleItems.isEmpty) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 28),
        child: Center(child: DesktopSpinner()),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_error != null) ...[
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
              style: DesktopType.caption.copyWith(color: danger.foreground),
            ),
          ),
        ],
        // 上区 · 冲突裁决
        _SectionTitleRow(
          title: '待解决冲突',
          count: _conflicts.length,
          tone: _conflicts.isNotEmpty ? DesktopTone.danger : DesktopTone.neutral,
        ),
        const SizedBox(height: 10),
        if (_conflicts.isEmpty)
          Container(
            padding: const EdgeInsets.symmetric(vertical: 24),
            decoration: BoxDecoration(
              color: tokens.card,
              borderRadius: BorderRadius.circular(DesktopRadius.xl),
            ),
            child: const DesktopEmpty('暂无待裁决冲突', detail: '写入相似或矛盾内容时将在此并排对比。'),
          )
        else
          for (var i = 0; i < _conflicts.length; i++) ...[
            _buildConflictCard(tokens, _conflicts[i]),
            if (i + 1 < _conflicts.length) const SizedBox(height: 12),
          ],
        const SizedBox(height: 22),
        // 下区 · 过期校验
        Row(
          children: [
            _SectionTitleRow(
              title: '疑似过期记忆',
              count: _staleItems.length,
              tone: _staleItems.isNotEmpty
                  ? DesktopTone.warning
                  : DesktopTone.neutral,
            ),
            const Spacer(),
            if (_staleItems.isNotEmpty)
              InkWell(
                onTap: () {
                  setState(() {
                    if (allSelected) {
                      _selectedStaleIds.clear();
                    } else {
                      _selectedStaleIds.addAll(_staleItems.map((e) => e.id));
                    }
                  });
                },
                borderRadius: BorderRadius.circular(DesktopRadius.sm),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 6,
                    vertical: 4,
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      SizedBox(
                        width: 16,
                        height: 16,
                        child: Checkbox(
                          value: allSelected,
                          onChanged: (_) {
                            setState(() {
                              if (allSelected) {
                                _selectedStaleIds.clear();
                              } else {
                                _selectedStaleIds.addAll(
                                  _staleItems.map((e) => e.id),
                                );
                              }
                            });
                          },
                        ),
                      ),
                      const SizedBox(width: 6),
                      Text('全选当前页', style: DesktopType.caption),
                    ],
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: 10),
        if (_staleItems.isEmpty)
          Container(
            padding: const EdgeInsets.symmetric(vertical: 24),
            decoration: BoxDecoration(
              color: tokens.card,
              borderRadius: BorderRadius.circular(DesktopRadius.xl),
            ),
            child: const DesktopEmpty(
              '暂无疑似过期记忆',
              detail: '关联代码路径发生较大变动时会自动提示人工复核。',
            ),
          )
        else
          for (var i = 0; i < _staleItems.length; i++) ...[
            _buildStaleCard(tokens, _staleItems[i]),
            if (i + 1 < _staleItems.length) const SizedBox(height: 8),
          ],
        // 底部悬浮批量操作条
        if (_selectedStaleIds.isNotEmpty) ...[
          const SizedBox(height: 14),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            decoration: BoxDecoration(
              color: tokens.card,
              borderRadius: BorderRadius.circular(DesktopRadius.xl),
              border: Border.all(color: tokens.primary.withValues(alpha: 0.45)),
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.12),
                  blurRadius: 16,
                  offset: const Offset(0, 4),
                ),
              ],
            ),
            child: Wrap(
              spacing: 10,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              alignment: WrapAlignment.spaceBetween,
              children: [
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      '已选 ${_selectedStaleIds.length} 条',
                      style: DesktopType.body.copyWith(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    if (selectedPinnedCount > 0) ...[
                      const SizedBox(width: 8),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 7,
                          vertical: 2,
                        ),
                        decoration: BoxDecoration(
                          color: warning.soft,
                          borderRadius: BorderRadius.circular(
                            DesktopRadius.pill,
                          ),
                          border: Border.all(color: warning.border),
                        ),
                        child: Text(
                          '其中含 $selectedPinnedCount 条置顶记忆',
                          style: DesktopType.caption.copyWith(
                            fontSize: 11,
                            color: warning.foreground,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    DesktopButton(
                      kind: DesktopButtonKind.secondary,
                      height: 28,
                      onPressed: _busyId == '__batch__'
                          ? null
                          : _batchRefreshStale,
                      child: const Text('批量标为有效'),
                    ),
                    const SizedBox(width: 8),
                    DesktopButton(
                      kind: DesktopButtonKind.danger,
                      height: 28,
                      onPressed: _busyId == '__batch__'
                          ? null
                          : _batchForgetStale,
                      child: const Text('批量遗忘'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ],
    );
  }

  Widget _buildConflictCard(
    RcodexDesktopTokens tokens,
    MemoryConflictItem item,
  ) {
    final isMerging = _mergingConflictId == item.id;
    final isBusy = _busyId == item.id;

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: tokens.card,
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              const DesktopBadge('内容冲突', tone: DesktopTone.danger),
              MemoryDomainBadge(scope: item.scope, compact: true),
              Text(
                item.reason,
                style: DesktopType.caption.copyWith(
                  color: tokens.textPrimary,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          LayoutBuilder(
            builder: (context, constraints) {
              final existingPane = _ConflictSnapshotBox(
                badge: '既有记忆',
                entry: item.entryA,
                tone: DesktopTone.neutral,
              );
              final incomingPane = _ConflictSnapshotBox(
                badge: '新候选记忆',
                entry: item.entryB,
                tone: DesktopTone.info,
              );
              if (constraints.maxWidth >= 640) {
                return Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(child: existingPane),
                    const SizedBox(width: 12),
                    Expanded(child: incomingPane),
                  ],
                );
              }
              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  existingPane,
                  const SizedBox(height: 10),
                  incomingPane,
                ],
              );
            },
          ),
          if (isMerging) ...[
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: tokens.muted.withValues(alpha: 0.25),
                borderRadius: BorderRadius.circular(DesktopRadius.lg),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  DesktopFormField(
                    label: '合并后标题',
                    child: DesktopTextInput(controller: _mergeTitleCtrl),
                  ),
                  const SizedBox(height: 10),
                  DesktopFormField(
                    label: '合并后正文',
                    child: DesktopTextInput(
                      controller: _mergeBodyCtrl,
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
                            : () => setState(() => _mergingConflictId = null),
                        child: const Text('取消'),
                      ),
                      const SizedBox(width: 8),
                      DesktopButton(
                        kind: DesktopButtonKind.primary,
                        height: 28,
                        onPressed: isBusy
                            ? null
                            : () => _resolveConflict(item, 'merge'),
                        child: const Text('确认合并保存'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ] else ...[
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                DesktopButton(
                  kind: DesktopButtonKind.secondary,
                  height: 29,
                  onPressed: isBusy
                      ? null
                      : () => _resolveConflict(item, 'keep_old'),
                  child: const Text('保留既有'),
                ),
                DesktopButton(
                  kind: DesktopButtonKind.secondary,
                  height: 29,
                  onPressed: isBusy
                      ? null
                      : () => _resolveConflict(item, 'keep_new'),
                  child: const Text('采用新版'),
                ),
                DesktopButton(
                  kind: DesktopButtonKind.primary,
                  height: 29,
                  onPressed: isBusy ? null : () => _openMergeEditor(item),
                  child: const Text('手动合并'),
                ),
                const SizedBox(width: 6),
                InkWell(
                  onTap: () => setState(
                    () => _blockIncomingSimilar = !_blockIncomingSimilar,
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      SizedBox(
                        width: 16,
                        height: 16,
                        child: Checkbox(
                          value: _blockIncomingSimilar,
                          onChanged: (v) => setState(
                            () => _blockIncomingSimilar = v == true,
                          ),
                        ),
                      ),
                      const SizedBox(width: 5),
                      Text(
                        '保留既有并屏蔽相似候选',
                        style: DesktopType.caption.copyWith(
                          fontSize: 11.5,
                          color: tokens.textMuted,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildStaleCard(RcodexDesktopTokens tokens, MemoryV2Entry entry) {
    final danger = tokens.semantic(DesktopTone.danger);
    final selected = _selectedStaleIds.contains(entry.id);
    final isBusy = _busyId == entry.id;

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: selected
            ? Color.alphaBlend(
                tokens.primary.withValues(alpha: 0.04),
                tokens.card,
              )
            : tokens.card,
        borderRadius: BorderRadius.circular(DesktopRadius.xl),
        border: Border.all(
          color: selected ? tokens.primary.withValues(alpha: 0.5) : tokens.border,
        ),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: SizedBox(
              width: 18,
              height: 18,
              child: Checkbox(
                value: selected,
                onChanged: (v) {
                  setState(() {
                    if (v == true) {
                      _selectedStaleIds.add(entry.id);
                    } else {
                      _selectedStaleIds.remove(entry.id);
                    }
                  });
                },
              ),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text(
                      entry.title,
                      style: DesktopType.body.copyWith(
                        fontSize: 13.5,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                    MemoryDomainBadge(scope: entry.scope, compact: true),
                    if (entry.pinned) const MemoryPinnedBadge(),
                  ],
                ),
                if (entry.staleChangedFiles.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 5,
                    runSpacing: 4,
                    children: [
                      for (final file in entry.staleChangedFiles.take(4))
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 6,
                            vertical: 2,
                          ),
                          decoration: BoxDecoration(
                            color: tokens.muted.withValues(alpha: 0.35),
                            borderRadius: BorderRadius.circular(
                              DesktopRadius.sm,
                            ),
                          ),
                          child: Text(
                            file,
                            style: DesktopType.code.copyWith(
                              fontSize: 10.5,
                              color: tokens.textMuted,
                            ),
                          ),
                        ),
                      if (entry.moreFilesCount > 0)
                        Text(
                          '+${entry.moreFilesCount} 个文件',
                          style: DesktopType.caption.copyWith(
                            fontSize: 11,
                            color: tokens.textMuted,
                          ),
                        ),
                    ],
                  ),
                ],
                if (entry.staleReason.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(
                    entry.staleReason,
                    style: DesktopType.caption.copyWith(
                      fontSize: 11.5,
                      color: tokens.textMuted,
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(width: 12),
          Wrap(
            spacing: 6,
            children: [
              DesktopButton(
                kind: DesktopButtonKind.secondary,
                height: 28,
                onPressed: isBusy ? null : () => _refreshBaseline(entry),
                child: const Text('依然有效'),
              ),
              DesktopButton(
                kind: DesktopButtonKind.ghost,
                height: 28,
                onPressed: () => widget.onOpenEntry(entry),
                child: const Text('查看与修改'),
              ),
              DesktopButton(
                kind: DesktopButtonKind.ghost,
                height: 28,
                onPressed: isBusy ? null : () => _forgetSingleStale(entry),
                child: Text(
                  '遗忘',
                  style: TextStyle(color: danger.foreground),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

final class _SectionTitleRow extends StatelessWidget {
  const _SectionTitleRow({
    required this.title,
    required this.count,
    required this.tone,
  });

  final String title;
  final int count;
  final DesktopTone tone;

  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      Text(
        title,
        style: DesktopType.title.copyWith(
          fontSize: 14,
          fontWeight: FontWeight.w600,
        ),
      ),
      const SizedBox(width: 8),
      DesktopBadge('$count', tone: tone),
    ],
  );
}

final class _ConflictSnapshotBox extends StatelessWidget {
  const _ConflictSnapshotBox({
    required this.badge,
    required this.entry,
    required this.tone,
  });

  final String badge;
  final MemoryV2Entry? entry;
  final DesktopTone tone;

  @override
  Widget build(BuildContext context) {
    final tokens = RcodexDesktopTokens.of(context);
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: tokens.canvas,
        borderRadius: BorderRadius.circular(DesktopRadius.lg),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Wrap(
            spacing: 6,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              DesktopBadge(badge, tone: tone, outlined: true),
              if (entry?.pinned == true) const MemoryPinnedBadge(),
              if (entry != null)
                Text(
                  'v${entry!.version} · ${formatMemoryRelativeTime(entry!.updatedAt)}',
                  style: DesktopType.caption.copyWith(
                    fontSize: 11,
                    color: tokens.textMuted,
                  ),
                ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            entry?.title ?? '—',
            style: DesktopType.body.copyWith(
              fontSize: 13,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            entry?.summary ?? '无摘要',
            maxLines: 5,
            overflow: TextOverflow.ellipsis,
            style: DesktopType.caption.copyWith(
              color: tokens.textMuted,
              height: 1.5,
            ),
          ),
        ],
      ),
    );
  }
}
